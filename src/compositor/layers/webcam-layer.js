/**
 * @fileoverview Webcam Picture-in-Picture (PiP) overlay layer.
 * Renders a horizontally mirrored circular or squircle webcam bubble
 * with drop shadow and ring border in the chosen canvas corner.
 */

import { roundedRectPath } from './mockup-layer.js';

export class WebcamLayer {
  /**
   * Draw the webcam PiP bubble onto the compositor canvas if enabled & live.
   * Supports both live HTMLVideoElement (main thread) and transferred ImageBitmap (worker).
   * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
   * @param {number} canvasW
   * @param {number} canvasH
   * @param {HTMLVideoElement | ImageBitmap | null} webcamSource
   * @param {import('../../state/store.js').WebcamSettings} webcam
   */
  draw(ctx, canvasW, canvasH, webcamSource, webcam) {
    if (!webcam.enabled || !webcamSource) return;

    const isBitmap = typeof ImageBitmap !== 'undefined' && webcamSource instanceof ImageBitmap;
    const vw = isBitmap ? webcamSource.width : webcamSource.videoWidth;
    const vh = isBitmap ? webcamSource.height : webcamSource.videoHeight;
    if (!isBitmap && webcamSource.readyState < 2) return;
    if (vw <= 0 || vh <= 0) return;

    const scaleFactor = Math.min(canvasW, canvasH) / 1080;
    const size = Math.round(Math.max(72, webcam.size * scaleFactor));
    const margin = Math.round(32 * scaleFactor);

    let x = canvasW - margin - size;
    let y = canvasH - margin - size;

    switch (webcam.corner) {
      case 'bottom-left':
        x = margin;
        y = canvasH - margin - size;
        break;
      case 'top-right':
        x = canvasW - margin - size;
        y = margin;
        break;
      case 'top-left':
        x = margin;
        y = margin;
        break;
      case 'bottom-right':
      default:
        x = canvasW - margin - size;
        y = canvasH - margin - size;
        break;
    }

    const radius = webcam.shape === 'squircle' ? size * 0.26 : size / 2;

    // 1. Soft drop shadow beneath the bubble
    ctx.save();
    ctx.shadowColor = 'rgba(14, 12, 31, 0.36)';
    ctx.shadowBlur = 24 * scaleFactor;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 10 * scaleFactor;
    ctx.fillStyle = '#0e0c1f';
    roundedRectPath(ctx, x, y, size, size, radius);
    ctx.fill();
    ctx.restore();

    // 2. Clipped, horizontally mirrored cover-fit webcam feed
    ctx.save();
    roundedRectPath(ctx, x, y, size, size, radius);
    ctx.clip();

    const coverScale = Math.max(size / vw, size / vh);
    const drawW = vw * coverScale;
    const drawH = vh * coverScale;

    const cx = x + size / 2;
    const cy = y + size / 2;
    ctx.translate(cx, cy);
    ctx.scale(-1, 1); // Mirror horizontally so camera behaves naturally
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(webcamSource, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    // 3. Crisp ring border + subtle outer contrast stroke
    ctx.save();
    roundedRectPath(ctx, x, y, size, size, radius);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = Math.max(2, 3 * scaleFactor);
    ctx.stroke();

    roundedRectPath(ctx, x, y, size, size, radius);
    ctx.strokeStyle = 'rgba(14, 12, 31, 0.22)';
    ctx.lineWidth = Math.max(1, scaleFactor);
    ctx.stroke();
    ctx.restore();
  }
}
