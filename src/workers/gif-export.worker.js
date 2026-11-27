/**
 * @fileoverview Off-main-thread Animated GIF export Web Worker powered by gifski-wasm.
 * Performs cross-frame palette quantization for crisp UI text.
 */

import gifskiEncode, { init as initGifski } from 'gifski-wasm';
import { MAX_GIF_FRAMES, MAX_GIF_RAW_BYTES } from '../state/presets.js';

/** @type {Uint8Array[]} */
let frames = [];
let totalRawBytes = 0;
let gifWidth = 960;
let gifHeight = 540;
let gifFps = 15;
let gifQuality = 85;

const MAX_GIF_PIXELS_PER_FRAME = 1280 * 1920;

self.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  try {
    if (msg.type === 'init') {
      frames = [];
      totalRawBytes = 0;
      const reqW = Math.max(2, (msg.width || 960) & ~1);
      const reqH = Math.max(2, (msg.height || 540) & ~1);
      if (reqW * reqH > MAX_GIF_PIXELS_PER_FRAME) {
        throw new Error(
          `GIF resolution (${reqW}×${reqH}) exceeds safe WASM memory limits. Pick 720px or 960px width.`
        );
      }
      if (
        typeof msg.expectedTotalFrames === 'number' &&
        (msg.expectedTotalFrames > MAX_GIF_FRAMES ||
          msg.expectedTotalFrames * reqW * reqH * 4 > MAX_GIF_RAW_BYTES)
      ) {
        throw new Error(
          'GIF clip duration/resolution exceeds safe WASM heap budget. Trim shorter, lower GIF FPS, or choose 720px.'
        );
      }
      gifWidth = reqW;
      gifHeight = reqH;
      gifFps = Math.min(30, Math.max(1, msg.fps || 15));
      gifQuality = Math.min(100, Math.max(10, msg.quality || 85));

      await initGifski();
      self.postMessage({ type: 'ready', frameMode: 'rgba' });
      return;
    }

    if (msg.type === 'frame') {
      const { index, totalFrames, rgbaBuffer } = msg;
      const frameBytes = new Uint8Array(rgbaBuffer);
      totalRawBytes += frameBytes.byteLength;

      if (frames.length + 1 > MAX_GIF_FRAMES || totalRawBytes > MAX_GIF_RAW_BYTES) {
        throw new Error(
          'GIF export exceeded safe WASM memory budget. Please trim shorter, lower GIF FPS, or choose a smaller width.'
        );
      }

      frames.push(frameBytes);

      self.postMessage({ type: 'ack' });
      const pct = Math.min(68, Math.round(((index + 1) / Math.max(1, totalFrames)) * 68));
      self.postMessage({
        type: 'progress',
        percent: pct,
        stage: `Sampling GIF frame ${index + 1} of ${totalFrames}…`,
      });
      return;
    }

    if (msg.type === 'finalize') {
      if (frames.length < 2) {
        throw new Error('At least 2 frames are required to encode an animated GIF.');
      }

      self.postMessage({
        type: 'progress',
        percent: 76,
        stage: 'Quantizing cross-frame palette (WASM)…',
      });

      const gifBytes = await gifskiEncode({
        frames,
        width: gifWidth,
        height: gifHeight,
        fps: gifFps,
        quality: gifQuality,
        repeat: 0,
      });

      frames = [];
      totalRawBytes = 0;
      const buffer = gifBytes.buffer.slice(
        gifBytes.byteOffset,
        gifBytes.byteOffset + gifBytes.byteLength
      );
      self.postMessage({ type: 'done', buffer }, [buffer]);
    }
  } catch (err) {
    frames = [];
    totalRawBytes = 0;
    const message = err instanceof Error ? err.message : 'GIF worker export failed.';
    self.postMessage({ type: 'error', message });
  }
});
