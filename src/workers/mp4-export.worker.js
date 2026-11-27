/**
 * @fileoverview Off-main-thread MP4 export Web Worker.
 * Primary path: WebCodecs VideoEncoder (H.264) + AudioEncoder (AAC) + mp4-muxer.
 * Fallback path: Self-hosted WASM H.264 encoder (h264-mp4-encoder) when WebCodecs H.264 is unavailable.
 */

import { ArrayBufferTarget, Muxer } from 'mp4-muxer';

const H264_CODEC_CANDIDATES = ['avc1.4d002a', 'avc1.420028', 'avc1.42001f'];

/** @type {'webcodecs' | 'wasm' | null} */
let activeEngine = null;

/** @type {Muxer<ArrayBufferTarget> | null} */
let muxer = null;
/** @type {VideoEncoder | null} */
let videoEncoder = null;
/** @type {AudioEncoder | null} */
let audioEncoder = null;
/** @type {any} */
let wasmEncoder = null;

let targetFps = 30;
let encoderError = null;

/**
 * Find the first supported WebCodecs H.264 VideoEncoderConfig.
 * @param {number} width
 * @param {number} height
 * @param {number} fps
 * @param {number} bitrate
 * @returns {Promise<VideoEncoderConfig | null>}
 */
async function negotiateWebCodecsVideoConfig(width, height, fps, bitrate) {
  if (typeof VideoEncoder !== 'function' || typeof VideoEncoder.isConfigSupported !== 'function') {
    return null;
  }

  for (const codec of H264_CODEC_CANDIDATES) {
    /** @type {VideoEncoderConfig} */
    const config = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: 'avc' },
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support?.supported) {
        return support.config ?? config;
      }
    } catch {
      // Try next codec profile
    }
  }
  return null;
}

/**
 * Check if WebCodecs AAC AudioEncoder is supported.
 * @param {number} sampleRate
 * @param {number} numberOfChannels
 * @returns {Promise<AudioEncoderConfig | null>}
 */
async function negotiateWebCodecsAudioConfig(sampleRate, numberOfChannels) {
  if (typeof AudioEncoder !== 'function' || typeof AudioEncoder.isConfigSupported !== 'function') {
    return null;
  }
  /** @type {AudioEncoderConfig} */
  const config = {
    codec: 'mp4a.40.2',
    sampleRate,
    numberOfChannels,
    bitrate: 128_000,
  };
  try {
    const support = await AudioEncoder.isConfigSupported(config);
    return support?.supported ? support.config ?? config : null;
  } catch {
    return null;
  }
}

/**
 * Wait briefly when VideoEncoder queue builds up.
 * @param {VideoEncoder} enc
 */
async function waitForEncoderQueue(enc) {
  while (enc.encodeQueueSize > 4 && !encoderError) {
    await new Promise((r) => setTimeout(r, 8));
  }
}

function cleanupResources() {
  if (videoEncoder) {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // Ignore
    }
    videoEncoder = null;
  }
  if (audioEncoder) {
    try {
      if (audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // Ignore
    }
    audioEncoder = null;
  }
  if (wasmEncoder) {
    try {
      wasmEncoder.delete();
    } catch {
      // Ignore
    }
    wasmEncoder = null;
  }
  muxer = null;
}

self.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  try {
    if (msg.type === 'init') {
      cleanupResources();
      encoderError = null;
      const { width, height, fps, bitrate, hasAudio, sampleRate, numberOfChannels } = msg;
      targetFps = fps || 30;

      const videoConfig = await negotiateWebCodecsVideoConfig(width, height, targetFps, bitrate);

      if (videoConfig) {
        activeEngine = 'webcodecs';
        const audioConfig = hasAudio
          ? await negotiateWebCodecsAudioConfig(sampleRate, numberOfChannels)
          : null;

        muxer = new Muxer({
          target: new ArrayBufferTarget(),
          video: {
            codec: 'avc',
            width,
            height,
            frameRate: targetFps,
          },
          ...(audioConfig
            ? {
                audio: {
                  codec: 'aac',
                  numberOfChannels: audioConfig.numberOfChannels,
                  sampleRate: audioConfig.sampleRate,
                },
              }
            : {}),
          fastStart: 'in-memory',
          firstTimestampBehavior: 'offset',
        });

        videoEncoder = new VideoEncoder({
          output: (chunk, meta) => {
            muxer?.addVideoChunk(chunk, meta);
          },
          error: (err) => {
            encoderError = err;
          },
        });
        videoEncoder.configure(videoConfig);

        if (audioConfig) {
          audioEncoder = new AudioEncoder({
            output: (chunk, meta) => {
              muxer?.addAudioChunk(chunk, meta);
            },
            error: (err) => {
              encoderError = err;
            },
          });
          audioEncoder.configure(audioConfig);
        }

        self.postMessage({
          type: 'ready',
          engine: 'webcodecs',
          frameMode: 'videoframe',
          supportsAudio: Boolean(audioEncoder),
        });
        return;
      }

      // Automatic WASM H.264 fallback when WebCodecs H.264 is unavailable
      activeEngine = 'wasm';
      const hmeModule = await import('h264-mp4-encoder/embuild/dist/h264-mp4-encoder.web.js');
      const createH264MP4Encoder =
        hmeModule.createH264MP4Encoder || hmeModule.default?.createH264MP4Encoder;
      if (typeof createH264MP4Encoder !== 'function') {
        throw new Error('WASM H.264 fallback encoder failed to initialize.');
      }

      wasmEncoder = await createH264MP4Encoder();
      wasmEncoder.width = width;
      wasmEncoder.height = height;
      wasmEncoder.frameRate = targetFps;
      wasmEncoder.kbps = Math.max(500, Math.round(bitrate / 1000));
      wasmEncoder.quantizationParameter = 20;
      wasmEncoder.speed = 5;
      wasmEncoder.groupOfPictures = targetFps * 2;
      wasmEncoder.initialize();

      self.postMessage({
        type: 'ready',
        engine: 'wasm',
        frameMode: 'rgba',
        supportsAudio: false,
      });
      return;
    }

    if (msg.type === 'frame') {
      const { index, totalFrames, videoFrame, rgbaBuffer } = msg;

      if (encoderError) {
        videoFrame?.close();
        throw encoderError;
      }

      if (activeEngine === 'webcodecs' && videoEncoder) {
        try {
          const isKeyFrame = index % (targetFps * 2) === 0;
          videoEncoder.encode(videoFrame, { keyFrame: isKeyFrame });
          await waitForEncoderQueue(videoEncoder);
        } finally {
          videoFrame?.close();
        }
      } else if (activeEngine === 'wasm' && wasmEncoder && rgbaBuffer) {
        videoFrame?.close();
        wasmEncoder.addFrameRgba(new Uint8Array(rgbaBuffer));
      } else {
        videoFrame?.close();
      }

      self.postMessage({ type: 'ack' });
      const pct = Math.min(88, Math.round(((index + 1) / Math.max(1, totalFrames)) * 88));
      self.postMessage({
        type: 'progress',
        percent: pct,
        stage:
          activeEngine === 'webcodecs'
            ? 'Encoding H.264 via WebCodecs…'
            : 'Encoding H.264 via WASM fallback…',
      });
      return;
    }

    if (msg.type === 'audio') {
      if (activeEngine !== 'webcodecs' || !audioEncoder) return;
      const { planarBuffer, sampleRate, numberOfChannels, numberOfFrames } = msg;
      const allChannels = new Float32Array(planarBuffer);
      const chunkFrames = 1024;

      for (let offset = 0; offset < numberOfFrames; offset += chunkFrames) {
        if (encoderError) throw encoderError;
        const count = Math.min(chunkFrames, numberOfFrames - offset);
        const chunkData = new Float32Array(count * numberOfChannels);
        for (let ch = 0; ch < numberOfChannels; ch += 1) {
          const srcStart = ch * numberOfFrames + offset;
          chunkData.set(allChannels.subarray(srcStart, srcStart + count), ch * count);
        }

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: count,
          numberOfChannels,
          timestamp: Math.round((offset / sampleRate) * 1_000_000),
          data: chunkData,
        });
        try {
          audioEncoder.encode(audioData);
        } finally {
          audioData.close();
        }
      }
      return;
    }

    if (msg.type === 'finalize') {
      if (encoderError) throw encoderError;

      self.postMessage({ type: 'progress', percent: 94, stage: 'Muxing MP4 container…' });

      if (activeEngine === 'webcodecs' && videoEncoder && muxer) {
        await videoEncoder.flush();
        videoEncoder.close();
        videoEncoder = null;

        if (audioEncoder) {
          await audioEncoder.flush();
          audioEncoder.close();
          audioEncoder = null;
        }

        muxer.finalize();
        const buffer = muxer.target.buffer;
        cleanupResources();
        self.postMessage({ type: 'done', buffer, engine: 'webcodecs' }, [buffer]);
        return;
      }

      if (activeEngine === 'wasm' && wasmEncoder) {
        wasmEncoder.finalize();
        const bytes = wasmEncoder.FS.readFile(wasmEncoder.outputFilename);
        const buffer = bytes.slice().buffer;
        cleanupResources();
        self.postMessage({ type: 'done', buffer, engine: 'wasm' }, [buffer]);
      }
    }
  } catch (err) {
    cleanupResources();
    const message = err instanceof Error ? err.message : 'MP4 worker export failed.';
    self.postMessage({ type: 'error', message });
  }
});
