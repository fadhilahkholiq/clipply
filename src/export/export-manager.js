/**
 * @fileoverview Export strategy router & off-main-thread Worker coordinator.
 * Supports instant WebM direct download, WebCodecs/WASM MP4, and WASM GIF export
 * with max-3 frame backpressure, granular progress, and immediate cancellation.
 */

import { buildKeptIntervals, normalizeSpeed } from '../compositor/post-transform.js';
import { getAdaptiveVideoBitrate } from '../core/recorder-engine.js';
import { MAX_GIF_FRAMES, MAX_GIF_RAW_BYTES } from '../state/presets.js';
import {
  computeExportDimensions,
  extractTrimmedAudioPcm,
  extractVideoFrames,
  probeVideoMetadata,
} from './frame-extractor.js';

export const GIF_SIZE_TARGET_BYTES = 10 * 1024 * 1024;

/**
 * Estimate output byte size for MP4, GIF, or direct capture downloads.
 * @param {Object} params
 * @param {'webm' | 'mp4' | 'gif'} params.format
 * @param {number} params.durationSec
 * @param {'1080p' | '720p'} params.resolution
 * @param {number} params.fps
 * @param {number} params.gifFps
 * @param {number} params.gifWidth
 * @param {number} params.srcW
 * @param {number} params.srcH
 * @param {number} [params.originalBytes=0]
 * @returns {{ estimatedBytes: number, width: number, height: number }}
 */
export function estimateExportSize({
  format,
  durationSec,
  resolution,
  fps,
  gifFps,
  gifWidth,
  srcW,
  srcH,
  originalBytes = 0,
}) {
  const safeDur = Math.max(0.25, Number.isFinite(durationSec) ? durationSec : 1);
  if (format === 'webm') {
    return {
      estimatedBytes: Math.max(0, originalBytes),
      width: srcW,
      height: srcH,
    };
  }
  if (format === 'mp4') {
    const bitrate = getAdaptiveVideoBitrate(resolution, fps) + 128_000;
    const { width, height } = computeExportDimensions(srcW, srcH, undefined);
    return {
      estimatedBytes: Math.round((bitrate * safeDur) / 8),
      width,
      height,
    };
  }

  const { width, height } = computeExportDimensions(srcW, srcH, gifWidth);
  const frames = Math.max(2, Math.round(safeDur * Math.max(1, gifFps)));
  // Typical LZW-quantized UI screen GIF averages ~0.25 bytes per pixel per frame
  const estimatedBytes = Math.round(frames * width * height * 0.25);
  return { estimatedBytes, width, height };
}

/**
 * Automatically select the highest-quality GIF preset (10–15 fps, 720–960px)
 * estimated to stay comfortably under 10 MB for `effectiveDurationSec`.
 * @param {Object} params
 * @param {number} params.effectiveDurationSec
 * @param {number} params.srcW
 * @param {number} params.srcH
 * @param {number} [params.maxBytes=GIF_SIZE_TARGET_BYTES]
 * @returns {{ gifFps: number, gifWidth: number, estimatedBytes: number, fitsUnderLimit: boolean }}
 */
export function chooseBestGifUnderSize({
  effectiveDurationSec,
  srcW,
  srcH,
  maxBytes = GIF_SIZE_TARGET_BYTES,
}) {
  const safeBudgetLimit = maxBytes * 0.94;
  const candidates = [
    { gifFps: 15, gifWidth: 960 },
    { gifFps: 12, gifWidth: 960 },
    { gifFps: 15, gifWidth: 720 },
    { gifFps: 12, gifWidth: 720 },
    { gifFps: 10, gifWidth: 720 },
  ];

  for (const cand of candidates) {
    const est = estimateExportSize({
      format: 'gif',
      durationSec: effectiveDurationSec,
      resolution: '1080p',
      fps: 30,
      gifFps: cand.gifFps,
      gifWidth: cand.gifWidth,
      srcW,
      srcH,
    });
    const budget = estimateGifBudget({
      clipDurationSec: effectiveDurationSec,
      gifFps: cand.gifFps,
      width: est.width,
      height: est.height,
    });
    if (est.estimatedBytes <= safeBudgetLimit && !budget.exceedsBudget) {
      return {
        gifFps: cand.gifFps,
        gifWidth: cand.gifWidth,
        estimatedBytes: est.estimatedBytes,
        fitsUnderLimit: true,
      };
    }
  }

  const fallback = estimateExportSize({
    format: 'gif',
    durationSec: effectiveDurationSec,
    resolution: '1080p',
    fps: 30,
    gifFps: 10,
    gifWidth: 720,
    srcW,
    srcH,
  });
  return {
    gifFps: 10,
    gifWidth: 720,
    estimatedBytes: fallback.estimatedBytes,
    fitsUnderLimit: fallback.estimatedBytes <= maxBytes,
  };
}

/**
 * Compute estimated uncompressed GIF RGBA buffer usage and safe duration budget.
 * @param {Object} params
 * @param {number} params.clipDurationSec
 * @param {number} params.gifFps
 * @param {number} params.width
 * @param {number} params.height
 * @returns {{
 *   totalFrames: number,
 *   estimatedRawBytes: number,
 *   exceedsBudget: boolean,
 *   maxSafeDurationSec: number
 * }}
 */
export function estimateGifBudget({ clipDurationSec, gifFps, width, height }) {
  const safeFps = Math.max(1, gifFps || 15);
  const frameBytes = Math.max(1, width * height * 4);
  const totalFrames = Math.max(2, Math.round(Math.max(0.1, clipDurationSec) * safeFps));
  const estimatedRawBytes = totalFrames * frameBytes;
  const maxFramesByBytes = Math.max(2, Math.floor(MAX_GIF_RAW_BYTES / frameBytes));
  const maxAllowedFrames = Math.min(MAX_GIF_FRAMES, maxFramesByBytes);
  const maxSafeDurationSec = maxAllowedFrames / safeFps;

  return {
    totalFrames,
    estimatedRawBytes,
    exceedsBudget: totalFrames > maxAllowedFrames,
    maxSafeDurationSec,
  };
}

/**
 * Trigger a browser download for a local Blob without leaking ObjectURLs.
 * @param {Blob} blob
 * @param {string} filename
 * @param {string | null} [existingUrl=null]
 */
function triggerBlobDownload(blob, filename, existingUrl = null) {
  const url = existingUrl || URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  if (!existingUrl) {
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }, 4000);
  }
}

/**
 * Create a timestamped export filename.
 * @param {'webm' | 'mp4' | 'gif'} ext
 * @returns {string}
 */
function buildFilename(ext) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `clipply-demo-${stamp}.${ext}`;
}

export class ExportManager {
  constructor() {
    /** @type {{ worker: Worker | null, abortController: AbortController } | null} */
    this.activeJob = null;
  }

  /**
   * Whether an export job is currently running.
   * @returns {boolean}
   */
  isExporting() {
    return this.activeJob !== null;
  }

  /**
   * Immediately cancel any active export by aborting frame extraction and terminating the worker.
   */
  cancel() {
    if (!this.activeJob) return;
    const job = this.activeJob;
    this.activeJob = null;

    job.abortController.abort();
    if (job.worker) {
      try {
        job.worker.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
  }

  /**
   * Execute an export job for the given review session and options.
   * @param {Object} params
   * @param {import('../state/store.js').ReviewSession} params.session
   * @param {'1080p' | '720p'} params.resolution
   * @param {number} params.fps
   * @param {'webm' | 'mp4' | 'gif'} params.format
   * @param {number} params.trimStart
   * @param {number} params.trimEnd
   * @param {readonly import('../compositor/post-transform.js').CutSegment[]} [params.cutSegments]
   * @param {readonly import('../compositor/post-transform.js').ZoomKeyframe[]} [params.zoomKeyframes]
   * @param {number} [params.speed=1]
   * @param {number} [params.gifFps=15]
   * @param {number} [params.gifWidth=960]
   * @param {{ width: number, height: number } | null} [params.outputDimensions=null]
   * @param {((videoEl: HTMLVideoElement) => HTMLCanvasElement) | null} [params.composeFrameFn=null]
   * @param {(percent: number, stage: string) => void} [params.onProgress]
   * @returns {Promise<{
   *   cancelled: boolean,
   *   filename?: string,
   *   sizeBytes?: number,
   *   engine?: string,
   *   audioDropped?: boolean
   * }>}
   */
  async runExport({
    session,
    resolution,
    fps,
    format,
    trimStart,
    trimEnd,
    cutSegments = [],
    zoomKeyframes = [],
    speed = 1,
    gifFps = 15,
    gifWidth = 960,
    outputDimensions = null,
    composeFrameFn = null,
    onProgress,
  }) {
    if (this.activeJob) {
      throw new Error('An export is already in progress.');
    }

    // Fast Path: Untrimmed WebM Direct Download (zero re-encoding)
    if (format === 'webm') {
      const ext = session.mimeType?.includes('mp4') ? 'mp4' : 'webm';
      const filename = buildFilename(ext);
      onProgress?.(100, 'Downloading original capture…');
      triggerBlobDownload(session.blob, filename, session.url);
      return {
        cancelled: false,
        filename,
        sizeBytes: session.blob.size,
        engine: 'direct',
      };
    }

    const abortController = new AbortController();
    const { signal } = abortController;

    const worker =
      format === 'mp4'
        ? new Worker(new URL('../workers/mp4-export.worker.js', import.meta.url), {
            type: 'module',
          })
        : new Worker(new URL('../workers/gif-export.worker.js', import.meta.url), {
            type: 'module',
          });

    this.activeJob = {
      worker,
      abortController,
    };

    try {
      onProgress?.(2, 'Inspecting video metadata…');
      const meta = await probeVideoMetadata(session.url, signal);
      const baseW = outputDimensions?.width || meta.width;
      const baseH = outputDimensions?.height || meta.height;
      const { width, height } = computeExportDimensions(
        baseW,
        baseH,
        format === 'gif' ? gifWidth : undefined
      );

      const durationFallbackSec =
        meta.duration > 0 ? meta.duration : Math.max(0.25, session.durationMs / 1000);
      const safeStart = Math.max(0, Math.min(trimStart, Math.max(0, durationFallbackSec - 0.1)));
      const safeEnd = Math.max(safeStart + 0.1, Math.min(trimEnd, durationFallbackSec));
      const kept = buildKeptIntervals(safeStart, safeEnd, cutSegments);
      if (kept.intervals.length === 0 || kept.totalDurationSec < 0.05) {
        throw new Error('Cannot export when all sections are cut. Keep at least 0.25s of video.');
      }
      const safeSpeed = normalizeSpeed(speed);

      if (format === 'gif') {
        const budget = estimateGifBudget({
          clipDurationSec: kept.totalDurationSec / safeSpeed,
          gifFps,
          width,
          height,
        });
        if (budget.exceedsBudget) {
          const estMb = Math.round(budget.estimatedRawBytes / (1024 * 1024));
          const maxSec = budget.maxSafeDurationSec.toFixed(1);
          throw new Error(
            `GIF export requires ~${estMb} MB of WASM memory (${budget.totalFrames} frames at ${width}×${height}). Trim/cut to ≤ ${maxSec}s, lower GIF FPS, or choose a smaller width.`
          );
        }
      }

      let audioPcm = null;
      if (format === 'mp4') {
        onProgress?.(5, 'Decoding audio track…');
        audioPcm = await extractTrimmedAudioPcm({
          blob: session.blob,
          trimStart,
          trimEnd,
          cutSegments,
          speed: safeSpeed,
          signal,
        });
      }

      if (signal.aborted) {
        throw new DOMException('Export cancelled.', 'AbortError');
      }

      let inFlight = 0;
      const maxInFlight = 3;
      /** @type {(() => void) | null} */
      let slotNotify = null;

      const waitForSlot = () => {
        if (signal.aborted) {
          return Promise.reject(new DOMException('Export cancelled.', 'AbortError'));
        }
        if (inFlight < maxInFlight) {
          return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            slotNotify = null;
            reject(new DOMException('Export cancelled.', 'AbortError'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          slotNotify = () => {
            signal.removeEventListener('abort', onAbort);
            slotNotify = null;
            if (signal.aborted) {
              reject(new DOMException('Export cancelled.', 'AbortError'));
            } else {
              resolve();
            }
          };
        });
      };

      // Wire worker message promise lifecycle with clean abort support
      let resolveReady;
      let rejectReady;
      let resolveDone;
      let rejectDone;

      const readyPromise = new Promise((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });
      const donePromise = new Promise((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
      });
      // Prevent unhandled rejection if aborted while awaiting an earlier phase
      donePromise.catch(() => {});
      readyPromise.catch(() => {});

      const onAbortWorker = () => {
        const abortErr = new DOMException('Export cancelled.', 'AbortError');
        slotNotify?.();
        rejectReady(abortErr);
        rejectDone(abortErr);
      };
      signal.addEventListener('abort', onAbortWorker, { once: true });

      worker.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ready') {
          resolveReady(msg);
        } else if (msg.type === 'ack') {
          inFlight = Math.max(0, inFlight - 1);
          if (inFlight < maxInFlight) {
            slotNotify?.();
          }
        } else if (msg.type === 'progress') {
          onProgress?.(msg.percent, msg.stage || 'Encoding…');
        } else if (msg.type === 'done') {
          resolveDone(msg);
        } else if (msg.type === 'error') {
          const err = new Error(msg.message || 'Export worker failed.');
          rejectReady(err);
          rejectDone(err);
        }
      });

      worker.addEventListener('error', (event) => {
        const err = new Error(event.message || 'Export worker crashed.');
        rejectReady(err);
        rejectDone(err);
      });

      const exportFps = format === 'gif' ? gifFps : fps;
      const bitrate = getAdaptiveVideoBitrate(resolution, exportFps);
      const expectedTotalFrames = Math.max(2, Math.round((kept.totalDurationSec / safeSpeed) * exportFps));

      worker.postMessage({
        type: 'init',
        width,
        height,
        fps: exportFps,
        expectedTotalFrames,
        bitrate,
        quality: 85,
        hasAudio: Boolean(audioPcm),
        sampleRate: audioPcm?.sampleRate ?? 48000,
        numberOfChannels: audioPcm?.numberOfChannels ?? 2,
      });

      const readyInfo = await readyPromise;
      const frameMode = readyInfo.frameMode === 'videoframe' ? 'videoframe' : 'rgba';
      const audioDropped = Boolean(format === 'mp4' && audioPcm && !readyInfo.supportsAudio);

      if (format === 'mp4' && audioPcm && readyInfo.supportsAudio) {
        worker.postMessage(
          {
            type: 'audio',
            planarBuffer: audioPcm.planarBuffer,
            sampleRate: audioPcm.sampleRate,
            numberOfChannels: audioPcm.numberOfChannels,
            numberOfFrames: audioPcm.numberOfFrames,
          },
          [audioPcm.planarBuffer]
        );
      } else if (format === 'mp4' && readyInfo.engine === 'wasm') {
        onProgress?.(
          8,
          audioDropped
            ? 'WebCodecs H.264 unavailable — encoding video-only MP4 via WASM fallback…'
            : 'WebCodecs H.264 unavailable — encoding MP4 via WASM fallback…'
        );
      }

      await extractVideoFrames({
        videoUrl: session.url,
        durationFallbackSec,
        trimStart,
        trimEnd,
        cutSegments,
        zoomKeyframes,
        speed: safeSpeed,
        fps: exportFps,
        width,
        height,
        frameMode,
        composeFrameFn,
        maxInFlight,
        signal,
        waitForSlot,
        onFrame: (payload) => {
          if (signal.aborted) {
            throw new DOMException('Export cancelled.', 'AbortError');
          }
          inFlight += 1;
          if (payload.videoFrame) {
            worker.postMessage(
              {
                type: 'frame',
                index: payload.index,
                totalFrames: payload.totalFrames,
                timestampUs: payload.timestampUs,
                durationUs: payload.durationUs,
                videoFrame: payload.videoFrame,
              },
              [payload.videoFrame]
            );
          } else if (payload.rgbaBuffer) {
            worker.postMessage(
              {
                type: 'frame',
                index: payload.index,
                totalFrames: payload.totalFrames,
                timestampUs: payload.timestampUs,
                durationUs: payload.durationUs,
                rgbaBuffer: payload.rgbaBuffer,
              },
              [payload.rgbaBuffer]
            );
          }
        },
      });

      if (signal.aborted) {
        throw new DOMException('Export cancelled.', 'AbortError');
      }

      worker.postMessage({ type: 'finalize' });
      const doneResult = await donePromise;

      const mimeType = format === 'mp4' ? 'video/mp4' : 'image/gif';
      const outBlob = new Blob([doneResult.buffer], { type: mimeType });
      const filename = buildFilename(format);

      onProgress?.(100, 'Download ready!');
      triggerBlobDownload(outBlob, filename);

      return {
        cancelled: false,
        filename,
        sizeBytes: outBlob.size,
        engine: doneResult.engine || 'wasm',
        audioDropped,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { cancelled: true };
      }
      throw err;
    } finally {
      if (this.activeJob?.worker === worker) {
        this.activeJob = null;
      }
      try {
        worker.terminate();
      } catch {
        // Ignore
      }
    }
  }
}
