/**
 * @fileoverview Deterministic trimmed video frame and audio PCM extractor.
 * Supports non-destructive middle cuts, post-recording zoom keyframes, speed scaling,
 * OfflineAudioContext audio stitching with 5ms cut-boundary micro-fades,
 * max-3 in-flight frame backpressure, and Transferable zero-copy handoff.
 */

import {
  buildKeptIntervals,
  computeClampedZoomDrawRect,
  evaluatePostTransform,
  mapKeptTimeToSourceTime,
  normalizeSpeed,
} from '../compositor/post-transform.js';

/**
 * Wait for a detached <video> element to load metadata.
 * @param {HTMLVideoElement} video
 * @param {AbortSignal} signal
 */
function waitForMetadata(video, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Export cancelled.', 'AbortError'));
      return;
    }
    if (video.readyState >= 1) {
      resolve();
      return;
    }

    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Failed to load recorded video for frame extraction.'));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Export cancelled.', 'AbortError'));
    };
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };

    video.addEventListener('loadedmetadata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Deterministically seek a detached <video> element to `timeSec` and wait for `seeked`.
 * @param {HTMLVideoElement} video
 * @param {number} timeSec
 * @param {AbortSignal} signal
 */
function seekVideoTo(video, timeSec, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Export cancelled.', 'AbortError'));
      return;
    }

    if (Math.abs(video.currentTime - timeSec) < 0.002 && video.readyState >= 2) {
      resolve();
      return;
    }

    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Video seek failed during frame extraction.'));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Export cancelled.', 'AbortError'));
    };
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };

    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
    video.currentTime = timeSec;
  });
}

/**
 * Compute even-aligned output dimensions scaled proportionally to `targetWidth`
 * (or matching source video dimensions when `targetWidth` is omitted).
 * @param {number} srcW
 * @param {number} srcH
 * @param {number | undefined} targetWidth
 * @returns {{ width: number, height: number }}
 */
export function computeExportDimensions(srcW, srcH, targetWidth) {
  const safeSrcW = Math.max(2, srcW || 1280);
  const safeSrcH = Math.max(2, srcH || 720);
  const baseW = targetWidth ? Math.min(targetWidth, safeSrcW) : safeSrcW;
  const baseH = Math.round((baseW / safeSrcW) * safeSrcH);

  // H.264 requires dimensions divisible by 2
  const width = Math.max(2, baseW & ~1);
  const height = Math.max(2, baseH & ~1);
  return { width, height };
}

/**
 * Probe intrinsic video dimensions from a Blob ObjectURL.
 * @param {string} videoUrl
 * @param {AbortSignal} signal
 * @returns {Promise<{ width: number, height: number, duration: number }>}
 */
export async function probeVideoMetadata(videoUrl, signal) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = videoUrl;

  try {
    await waitForMetadata(video, signal);
    return {
      width: video.videoWidth || 1280,
      height: video.videoHeight || 720,
      duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

/**
 * Draw the current video/composited source frame with optional post-zoom transform
 * onto the extraction canvas and emit a Transferable VideoFrame or RGBA buffer.
 */
function drawAndEmitFrame({
  video,
  canvas,
  ctx,
  width,
  height,
  frameMode,
  composeFrameFn,
  hasZoom,
  zoomKeyframes,
  sourceTimeSec,
  index,
  totalFrames,
  frameDurationUs,
  onFrame,
}) {
  const frameSource = composeFrameFn ? composeFrameFn(video) : video;

  if (hasZoom) {
    const tf = evaluatePostTransform(sourceTimeSec, zoomKeyframes);
    const rect = computeClampedZoomDrawRect(width, height, tf.scale, tf.focusX, tf.focusY);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(frameSource, rect.drawX, rect.drawY, rect.drawW, rect.drawH);
  } else {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(frameSource, 0, 0, width, height);
  }

  const timestampUs = index * frameDurationUs;

  if (frameMode === 'videoframe' && typeof VideoFrame === 'function') {
    const videoFrame = new VideoFrame(canvas, {
      timestamp: timestampUs,
      duration: frameDurationUs,
    });
    try {
      onFrame({
        index,
        totalFrames,
        timestampUs,
        durationUs: frameDurationUs,
        videoFrame,
      });
    } catch (err) {
      videoFrame.close();
      throw err;
    }
  } else {
    const imageData = ctx.getImageData(0, 0, width, height);
    const rgbaBuffer = imageData.data.buffer;
    onFrame({
      index,
      totalFrames,
      timestampUs,
      durationUs: frameDurationUs,
      rgbaBuffer,
    });
  }
}

/**
 * Fast sequential playback extractor using requestVideoFrameCallback for > 30s 1x clips
 * with low cut density. Falls back automatically if playback fails.
 * Returns the next un-emitted frame index (`totalFrames` when completed).
 */
async function extractSequentialRvfc({
  video,
  canvas,
  ctx,
  width,
  height,
  frameMode,
  composeFrameFn,
  hasZoom,
  zoomKeyframes,
  keptIntervals,
  mediaDur,
  fps,
  totalFrames,
  frameDurationUs,
  signal,
  waitForSlot,
  onFrame,
}) {
  let nextIndex = 0;
  let intervalIdx = 0;

  // Precompute frame counts owned by each interval cleanly
  while (intervalIdx < keptIntervals.length && nextIndex < totalFrames) {
    if (signal.aborted) {
      throw new DOMException('Export cancelled.', 'AbortError');
    }

    const interval = keptIntervals[intervalIdx];
    const startSeek = Math.min(interval.start, Math.max(0, mediaDur - 0.015));
    await seekVideoTo(video, startSeek, signal);

    try {
      await video.play();
    } catch {
      // Autoplay blocked -> caller falls back to deterministic seeked stepping from nextIndex
      return nextIndex;
    }

    await new Promise((resolve, reject) => {
      /** @type {number | null} */
      let rvfcId = null;
      let finished = false;
      let processing = false;

      const cancelPending = () => {
        if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
          try {
            video.cancelVideoFrameCallback(rvfcId);
          } catch {}
          rvfcId = null;
        }
      };

      const finish = (err) => {
        if (finished) return;
        finished = true;
        cancelPending();
        signal.removeEventListener('abort', onAbort);
        video.removeEventListener('ended', onEnded);
        video.removeEventListener('error', onError);
        try {
          video.pause();
        } catch {}
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => finish(new DOMException('Export cancelled.', 'AbortError'));
      const onError = () => finish(new Error('Playback error during fast frame extraction.'));
      const onEnded = () => finish();

      signal.addEventListener('abort', onAbort, { once: true });
      video.addEventListener('ended', onEnded, { once: true });
      video.addEventListener('error', onError, { once: true });

      const scheduleNext = () => {
        if (finished || signal.aborted) return;
        rvfcId = video.requestVideoFrameCallback(handleFrame);
      };

      const handleFrame = async (_now, metadata) => {
        if (finished || processing) return;
        processing = true;
        try {
          const presentedTime =
            typeof metadata?.mediaTime === 'number' ? metadata.mediaTime : video.currentTime;
          const halfStep = 0.5 / fps;

          while (nextIndex < totalFrames && !signal.aborted) {
            const targetSrcSec = mapKeptTimeToSourceTime(nextIndex / fps, keptIntervals);
            if (targetSrcSec > interval.end + halfStep) {
              break;
            }
            if (targetSrcSec > presentedTime + halfStep) {
              break;
            }

            if (!video.paused) {
              video.pause();
            }
            await waitForSlot();
            if (signal.aborted) {
              throw new DOMException('Export cancelled.', 'AbortError');
            }

            drawAndEmitFrame({
              video,
              canvas,
              ctx,
              width,
              height,
              frameMode,
              composeFrameFn,
              hasZoom,
              zoomKeyframes,
              sourceTimeSec: Math.min(targetSrcSec, Math.max(0, mediaDur - 0.015)),
              index: nextIndex,
              totalFrames,
              frameDurationUs,
              onFrame,
            });
            nextIndex += 1;
          }

          if (signal.aborted) {
            finish(new DOMException('Export cancelled.', 'AbortError'));
            return;
          }

          if (nextIndex >= totalFrames) {
            finish();
            return;
          }

          const nextTarget = mapKeptTimeToSourceTime(nextIndex / fps, keptIntervals);
          if (nextTarget > interval.end + halfStep || presentedTime >= interval.end - 0.01) {
            finish();
            return;
          }

          if (video.paused && !video.ended) {
            await video.play().catch(() => {});
          }
          processing = false;
          scheduleNext();
        } catch (err) {
          finish(err);
        }
      };

      scheduleNext();
    });

    intervalIdx += 1;
  }

  return nextIndex;
}

/**
 * Deterministically extract trimmed frames at `fps` across kept intervals,
 * applying post-recording zoom keyframes and playback speed with max-3 backpressure.
 * Uses fast sequential requestVideoFrameCallback for >30s 1x clips with low cut density,
 * falling back seamlessly to deterministic `seeked` stepping otherwise.
 * @param {Object} params
 * @param {string} params.videoUrl
 * @param {number} params.durationFallbackSec
 * @param {number} params.trimStart
 * @param {number} params.trimEnd
 * @param {readonly import('../compositor/post-transform.js').CutSegment[]} [params.cutSegments]
 * @param {readonly import('../compositor/post-transform.js').ZoomKeyframe[]} [params.zoomKeyframes]
 * @param {number} [params.speed=1]
 * @param {number} params.fps
 * @param {number} params.width
 * @param {number} params.height
 * @param {'videoframe' | 'rgba'} params.frameMode
 * @param {((videoEl: HTMLVideoElement) => HTMLCanvasElement) | null} [params.composeFrameFn=null]
 * @param {number} [params.maxInFlight=3]
 * @param {AbortSignal} params.signal
 * @param {() => Promise<void>} params.waitForSlot
 * @param {(payload: {
 *   index: number,
 *   totalFrames: number,
 *   timestampUs: number,
 *   durationUs: number,
 *   videoFrame?: VideoFrame,
 *   rgbaBuffer?: ArrayBuffer
 * }) => void} params.onFrame
 */
export async function extractVideoFrames({
  videoUrl,
  durationFallbackSec,
  trimStart,
  trimEnd,
  cutSegments = [],
  zoomKeyframes = [],
  speed = 1,
  fps,
  width,
  height,
  frameMode,
  composeFrameFn = null,
  signal,
  waitForSlot,
  onFrame,
}) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: frameMode === 'rgba', alpha: false });
  if (!ctx) {
    throw new Error('Could not create 2D extraction canvas context.');
  }

  try {
    await waitForMetadata(video, signal);

    const mediaDur =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : durationFallbackSec;
    const safeStart = Math.max(0, Math.min(trimStart, Math.max(0, mediaDur - 0.1)));
    const safeEnd = Math.max(safeStart + 0.1, Math.min(trimEnd, mediaDur));

    const kept = buildKeptIntervals(safeStart, safeEnd, cutSegments);
    if (kept.intervals.length === 0 || kept.totalDurationSec < 0.05) {
      throw new Error('No kept video sections remain after cuts.');
    }

    const safeSpeed = normalizeSpeed(speed);
    const outputDurationSec = kept.totalDurationSec / safeSpeed;
    const totalFrames = Math.max(2, Math.round(outputDurationSec * fps));
    const frameDurationUs = Math.round(1_000_000 / fps);
    const hasZoom = Array.isArray(zoomKeyframes) && zoomKeyframes.length > 0;

    let startIndex = 0;
    const canUseFastRvfc =
      kept.totalDurationSec > 30 &&
      Math.abs(safeSpeed - 1) < 0.001 &&
      kept.intervals.length <= 2 &&
      typeof video.requestVideoFrameCallback === 'function';

    if (canUseFastRvfc) {
      startIndex = await extractSequentialRvfc({
        video,
        canvas,
        ctx,
        width,
        height,
        frameMode,
        composeFrameFn,
        hasZoom,
        zoomKeyframes,
        keptIntervals: kept.intervals,
        mediaDur,
        fps,
        totalFrames,
        frameDurationUs,
        signal,
        waitForSlot,
        onFrame,
      });
    }

    for (let i = startIndex; i < totalFrames; i += 1) {
      if (signal.aborted) {
        throw new DOMException('Export cancelled.', 'AbortError');
      }

      // Enforce backpressure: max 3 frames in flight inside worker
      await waitForSlot();

      if (signal.aborted) {
        throw new DOMException('Export cancelled.', 'AbortError');
      }

      const rawKeptSec = (i * safeSpeed) / fps;
      const rawSourceSec = mapKeptTimeToSourceTime(rawKeptSec, kept.intervals);
      const seekSec = Math.min(rawSourceSec, Math.max(0, mediaDur - 0.015));
      await seekVideoTo(video, seekSec, signal);

      if (signal.aborted) {
        throw new DOMException('Export cancelled.', 'AbortError');
      }

      drawAndEmitFrame({
        video,
        canvas,
        ctx,
        width,
        height,
        frameMode,
        composeFrameFn,
        hasZoom,
        zoomKeyframes,
        sourceTimeSec: seekSec,
        index: i,
        totalFrames,
        frameDurationUs,
        onFrame,
      });
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Render speed-adjusted, cut-stitched PCM audio via OfflineAudioContext with 5ms micro-fades
 * at cut boundaries to prevent waveform clicks/pops.
 * @param {AudioBuffer} audioBuffer
 * @param {readonly import('../compositor/post-transform.js').KeptInterval[]} intervals
 * @param {number} totalDurationSec
 * @param {number} speed
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<{
 *   sampleRate: number,
 *   numberOfChannels: number,
 *   numberOfFrames: number,
 *   planarBuffer: ArrayBuffer
 * } | null>}
 */
async function renderStitchedAudioOffline(audioBuffer, intervals, totalDurationSec, speed, signal) {
  const OfflineCtx =
    typeof window !== 'undefined'
      ? window.OfflineAudioContext || /** @type {any} */ (window).webkitOfflineAudioContext
      : null;
  if (!OfflineCtx) {
    throw new Error('OfflineAudioContext is unavailable for cut/speed audio export.');
  }

  const sampleRate = audioBuffer.sampleRate;
  const numberOfChannels = Math.min(2, audioBuffer.numberOfChannels);
  const outDurationSec = Math.max(0.02, totalDurationSec / speed);
  const totalOutFrames = Math.max(1, Math.ceil(outDurationSec * sampleRate));

  const offlineCtx = new OfflineCtx(numberOfChannels, totalOutFrames, sampleRate);
  /** @type {AudioBufferSourceNode[]} */
  const sourceNodes = [];
  /** @type {GainNode[]} */
  const gainNodes = [];

  const cleanupOfflineNodes = () => {
    for (const src of sourceNodes) {
      try {
        src.stop();
      } catch {
        // Ignore if not started or already finished
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect error
      }
    }
    for (const g of gainNodes) {
      try {
        g.disconnect();
      } catch {
        // Ignore disconnect error
      }
    }
    sourceNodes.length = 0;
    gainNodes.length = 0;
  };

  let outCursor = 0;
  for (let i = 0; i < intervals.length; i += 1) {
    const seg = intervals[i];
    const startSample = Math.max(0, Math.floor(seg.start * sampleRate));
    const endSample = Math.min(audioBuffer.length, Math.ceil(seg.end * sampleRate));
    const segFrames = endSample - startSample;
    if (segFrames <= 0) continue;

    const segBuffer = offlineCtx.createBuffer(numberOfChannels, segFrames, sampleRate);
    for (let ch = 0; ch < numberOfChannels; ch += 1) {
      const slice = audioBuffer.getChannelData(ch).subarray(startSample, endSample);
      segBuffer.copyToChannel(slice, ch);
    }

    const srcNode = offlineCtx.createBufferSource();
    srcNode.buffer = segBuffer;
    srcNode.playbackRate.value = speed;

    const gainNode = offlineCtx.createGain();
    const segOutDur = (segFrames / sampleRate) / speed;
    const fadeSec = Math.min(0.005, segOutDur * 0.25);

    if (intervals.length > 1 && fadeSec > 0.0002) {
      if (i > 0) {
        gainNode.gain.setValueAtTime(0, outCursor);
        gainNode.gain.linearRampToValueAtTime(1, outCursor + fadeSec);
      } else {
        gainNode.gain.setValueAtTime(1, outCursor);
      }
      if (i < intervals.length - 1) {
        const fadeOutStart = Math.max(outCursor + fadeSec, outCursor + segOutDur - fadeSec);
        gainNode.gain.setValueAtTime(1, fadeOutStart);
        gainNode.gain.linearRampToValueAtTime(0, outCursor + segOutDur);
      }
    } else {
      gainNode.gain.setValueAtTime(1, outCursor);
    }

    srcNode.connect(gainNode);
    gainNode.connect(offlineCtx.destination);
    srcNode.start(outCursor);

    sourceNodes.push(srcNode);
    gainNodes.push(gainNode);
    outCursor += segOutDur;
  }

  if (sourceNodes.length === 0) {
    return null;
  }

  let abortHandler = null;
  try {
    const renderPromise = offlineCtx.startRendering();
    /** @type {AudioBuffer} */
    const rendered = await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        cleanupOfflineNodes();
        reject(new DOMException('Export cancelled.', 'AbortError'));
        return;
      }
      abortHandler = () => {
        cleanupOfflineNodes();
        reject(new DOMException('Export cancelled.', 'AbortError'));
      };
      signal?.addEventListener('abort', abortHandler, { once: true });

      renderPromise.then(resolve, reject);
    });

    if (signal?.aborted) {
      throw new DOMException('Export cancelled.', 'AbortError');
    }

    const outFrames = rendered.length;
    if (outFrames <= 0) return null;

    const planar = new Float32Array(outFrames * numberOfChannels);
    for (let ch = 0; ch < numberOfChannels; ch += 1) {
      planar.set(rendered.getChannelData(ch), ch * outFrames);
    }

    return {
      sampleRate: rendered.sampleRate,
      numberOfChannels,
      numberOfFrames: outFrames,
      planarBuffer: planar.buffer,
    };
  } finally {
    if (abortHandler) {
      signal?.removeEventListener('abort', abortHandler);
    }
    cleanupOfflineNodes();
  }
}

/**
 * Decode and slice trimmed/cut/speed-adjusted PCM audio samples from the recording Blob.
 * Returns null cleanly when the recording has no audio track.
 * @param {Object} params
 * @param {Blob} params.blob
 * @param {number} params.trimStart
 * @param {number} params.trimEnd
 * @param {readonly import('../compositor/post-transform.js').CutSegment[]} [params.cutSegments]
 * @param {number} [params.speed=1]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{
 *   sampleRate: number,
 *   numberOfChannels: number,
 *   numberOfFrames: number,
 *   planarBuffer: ArrayBuffer
 * } | null>}
 */
export async function extractTrimmedAudioPcm({
  blob,
  trimStart,
  trimEnd,
  cutSegments = [],
  speed = 1,
  signal,
}) {
  if (signal?.aborted) {
    throw new DOMException('Export cancelled.', 'AbortError');
  }
  const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
  if (!AudioCtx) return null;

  const ctx = new AudioCtx();
  /** @type {AudioBuffer | null} */
  let audioBuffer = null;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    if (signal?.aborted) {
      throw new DOMException('Export cancelled.', 'AbortError');
    }
    try {
      audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    } catch {
      // Recording contains no audio track (silent capture)
      return null;
    }
  } finally {
    if (ctx.state !== 'closed') {
      await ctx.close().catch(() => {});
    }
  }

  if (signal?.aborted) {
    throw new DOMException('Export cancelled.', 'AbortError');
  }
  if (!audioBuffer || audioBuffer.length === 0 || audioBuffer.numberOfChannels === 0) {
    return null;
  }

  const safeStart = Math.max(0, Math.min(trimStart, audioBuffer.duration));
  const safeEnd = Math.max(safeStart, Math.min(trimEnd, audioBuffer.duration));
  const kept = buildKeptIntervals(safeStart, safeEnd, cutSegments);
  if (kept.intervals.length === 0 || kept.totalDurationSec <= 0.02) {
    return null;
  }

  const safeSpeed = normalizeSpeed(speed);
  const needsOfflineResample =
    kept.intervals.length > 1 || Math.abs(safeSpeed - 1) >= 0.001;

  if (needsOfflineResample) {
    return renderStitchedAudioOffline(
      audioBuffer,
      kept.intervals,
      kept.totalDurationSec,
      safeSpeed,
      signal
    );
  }

  // Fast direct slice when untrimmed of middle cuts and speed === 1x
  const seg = kept.intervals[0];
  const sampleRate = audioBuffer.sampleRate;
  const numberOfChannels = Math.min(2, audioBuffer.numberOfChannels);
  const startSample = Math.max(0, Math.floor(seg.start * sampleRate));
  const endSample = Math.min(audioBuffer.length, Math.ceil(seg.end * sampleRate));
  const numberOfFrames = Math.max(0, endSample - startSample);

  if (numberOfFrames === 0) {
    return null;
  }

  const planar = new Float32Array(numberOfFrames * numberOfChannels);
  for (let ch = 0; ch < numberOfChannels; ch += 1) {
    const slice = audioBuffer.getChannelData(ch).subarray(startSample, endSample);
    planar.set(slice, ch * numberOfFrames);
  }

  return {
    sampleRate,
    numberOfChannels,
    numberOfFrames,
    planarBuffer: planar.buffer,
  };
}
