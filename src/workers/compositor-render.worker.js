/**
 * @fileoverview OffscreenCanvas Compositor Web Worker.
 * Offloads background caching, multi-pass shadows, mockup chrome/phone frame,
 * input crop, zoom framing, webcam PiP, and watermark compositing off the main thread.
 * Every transferred ImageBitmap is deterministically closed inside try/finally blocks.
 */

import { BackgroundLayer } from '../compositor/layers/background-layer.js';
import { MockupLayer } from '../compositor/layers/mockup-layer.js';
import { WatermarkLayer } from '../compositor/layers/watermark-layer.js';
import { WebcamLayer } from '../compositor/layers/webcam-layer.js';

const backgroundLayer = new BackgroundLayer();
const mockupLayer = new MockupLayer();
const webcamLayer = new WebcamLayer();
const watermarkLayer = new WatermarkLayer();

/** @type {OffscreenCanvas | null} */
let offscreen = null;
/** @type {OffscreenCanvasRenderingContext2D | null} */
let ctx = null;

/** @type {ImageBitmap | null} */
let customBgBitmap = null;
/** @type {ImageBitmap | null} */
let watermarkBitmap = null;
/** @type {ImageBitmap | null} */
let placeholderBitmap = null;

/**
 * Safely close an ImageBitmap without throwing.
 * @param {ImageBitmap | null | undefined} bitmap
 */
function closeBitmapSafely(bitmap) {
  if (!bitmap) return;
  try {
    bitmap.close();
  } catch {
    // Already closed or neutered
  }
}

/**
 * Mirror ZoomController.computeViewportRect math purely inside worker.
 * @param {number} vx
 * @param {number} vy
 * @param {number} vw
 * @param {number} vh
 * @param {{ scale: number, focusX: number, focusY: number }} zoomState
 */
function computeZoomDrawRect(vx, vy, vw, vh, zoomState) {
  const safeScale = Math.max(1.0, zoomState?.scale || 1.0);
  if (safeScale <= 1.0005) {
    return { drawX: vx, drawY: vy, drawW: vw, drawH: vh };
  }
  const drawW = vw * safeScale;
  const drawH = vh * safeScale;
  const rawX = vw / 2 - (zoomState?.focusX ?? 0.5) * drawW;
  const rawY = vh / 2 - (zoomState?.focusY ?? 0.5) * drawH;
  return {
    drawX: vx + Math.min(0, Math.max(vw - drawW, rawX)),
    drawY: vy + Math.min(0, Math.max(vh - drawH, rawY)),
    drawW,
    drawH,
  };
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    try {
      if (typeof OffscreenCanvas === 'undefined') {
        throw new Error('OffscreenCanvas is unavailable in worker.');
      }
      const w = Math.max(2, msg.width || 1920);
      const h = Math.max(2, msg.height || 1080);
      offscreen = new OffscreenCanvas(w, h);
      ctx = offscreen.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('Failed to create OffscreenCanvas 2D context.');
      }
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : 'Worker init failed.',
      });
    }
    return;
  }

  if (msg.type === 'asset') {
    const incoming = /** @type {ImageBitmap | null} */ (msg.bitmap ?? null);
    if (msg.kind === 'background') {
      closeBitmapSafely(customBgBitmap);
      customBgBitmap = incoming;
    } else if (msg.kind === 'watermark') {
      closeBitmapSafely(watermarkBitmap);
      watermarkBitmap = incoming;
    } else if (msg.kind === 'placeholder') {
      closeBitmapSafely(placeholderBitmap);
      placeholderBitmap = incoming;
    } else {
      closeBitmapSafely(incoming);
    }
    return;
  }

  if (msg.type === 'render') {
    const screenBitmap = /** @type {ImageBitmap | null} */ (msg.screenBitmap ?? null);
    const webcamBitmap = /** @type {ImageBitmap | null} */ (msg.webcamBitmap ?? null);

    try {
      if (!offscreen || !ctx) {
        self.postMessage({
          type: 'error',
          message: 'OffscreenCanvas render context not initialized.',
        });
        return;
      }

      const width = Math.max(2, msg.width || 1920);
      const height = Math.max(2, msg.height || 1080);
      if (offscreen.width !== width || offscreen.height !== height) {
        offscreen.width = width;
        offscreen.height = height;
        backgroundLayer.invalidate();
      }

      const state = msg.stateSnapshot;
      const renderState = {
        ...state,
        customImageBitmap: customBgBitmap,
        watermarkBitmap,
      };

      backgroundLayer.draw(/** @type {any} */ (ctx), width, height, renderState);

      const sourceBitmap = screenBitmap || placeholderBitmap;
      const srcW = sourceBitmap ? sourceBitmap.width : 1600;
      const srcH = sourceBitmap ? sourceBitmap.height : 1000;
      const crop = mockupLayer.computeSourceCrop(srcW, srcH, state.mockup);

      mockupLayer.draw(
        /** @type {any} */ (ctx),
        width,
        height,
        crop.sw,
        crop.sh,
        state.mockup,
        (viewport) => {
          if (sourceBitmap) {
            const rect = computeZoomDrawRect(
              viewport.x,
              viewport.y,
              viewport.w,
              viewport.h,
              msg.zoomState
            );
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(
              sourceBitmap,
              crop.sx,
              crop.sy,
              crop.sw,
              crop.sh,
              rect.drawX,
              rect.drawY,
              rect.drawW,
              rect.drawH
            );
          }
        }
      );

      webcamLayer.draw(/** @type {any} */ (ctx), width, height, webcamBitmap, state.webcam);
      watermarkLayer.draw(/** @type {any} */ (ctx), width, height, watermarkBitmap, state.watermark);

      const outputBitmap = offscreen.transferToImageBitmap();
      try {
        self.postMessage({ type: 'frame', requestId: msg.requestId, bitmap: outputBitmap }, [
          outputBitmap,
        ]);
      } catch (postErr) {
        closeBitmapSafely(outputBitmap);
        throw postErr;
      }
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : 'OffscreenCanvas render failed.',
      });
    } finally {
      closeBitmapSafely(screenBitmap);
      closeBitmapSafely(webcamBitmap);
    }
    return;
  }

  if (msg.type === 'dispose') {
    closeBitmapSafely(customBgBitmap);
    closeBitmapSafely(watermarkBitmap);
    closeBitmapSafely(placeholderBitmap);
    customBgBitmap = null;
    watermarkBitmap = null;
    placeholderBitmap = null;
    backgroundLayer.dispose();
    if (offscreen) {
      offscreen.width = 0;
      offscreen.height = 0;
      offscreen = null;
    }
    ctx = null;
  }
});
