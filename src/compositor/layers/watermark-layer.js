/**
 * @fileoverview Validated brand watermark / logo overlay layer for the Canvas 2D compositor.
 * Supports local PNG, WebP, and sanitized image-mode SVG logos (<= 2 MB) decoded to ImageBitmap.
 */

import {
  ALLOWED_WATERMARK_MIME_TYPES,
  MAX_IMAGE_PIXELS,
  MAX_WATERMARK_DIMENSION,
  MAX_WATERMARK_FILE_BYTES,
} from '../../state/presets.js';

/**
 * Rasterize an SVG File safely via an isolated <img> + Blob URL into a bounded ImageBitmap.
 * Revokes the temporary ObjectURL and clears temporary canvas memory deterministically.
 * @param {File} file
 * @returns {Promise<ImageBitmap>}
 */
async function decodeSvgToBitmap(file) {
  const objectUrl = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode SVG logo file.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth > 0 ? img.naturalWidth : 256;
    const natH = img.naturalHeight > 0 ? img.naturalHeight : 256;
    if (natW > MAX_WATERMARK_DIMENSION || natH > MAX_WATERMARK_DIMENSION) {
      throw new Error(`SVG dimensions exceed the ${MAX_WATERMARK_DIMENSION}px limit.`);
    }

    const targetMax = 512;
    const scale = targetMax / Math.max(natW, natH);
    const outW = Math.max(1, Math.round(natW * scale));
    const outH = Math.max(1, Math.round(natH * scale));

    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable for SVG watermark rasterization.');
    }
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);
    return await createImageBitmap(canvas);
  } finally {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke error
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Validate a local watermark logo upload (PNG, SVG, or WebP, max 2 MB) and decode to ImageBitmap.
 * @param {File} file
 * @returns {Promise<ImageBitmap>}
 */
export async function validateAndDecodeWatermarkImage(file) {
  if (!file) {
    throw new Error('No watermark file selected.');
  }
  if (!ALLOWED_WATERMARK_MIME_TYPES.includes(file.type)) {
    throw new Error('Unsupported logo format. Please choose a PNG, SVG, or WebP file.');
  }
  if (file.size <= 0) {
    throw new Error('Selected watermark file is empty.');
  }
  if (file.size > MAX_WATERMARK_FILE_BYTES) {
    throw new Error('Logo exceeds the 2 MB limit. Please choose a smaller file.');
  }
  if (typeof createImageBitmap !== 'function') {
    throw new Error('Image decoding (createImageBitmap) is unavailable in this browser.');
  }

  if (file.type === 'image/svg+xml') {
    return decodeSvgToBitmap(file);
  }

  /** @type {ImageBitmap} */
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Could not decode logo image. The file may be corrupted.');
  }

  const totalPixels = bitmap.width * bitmap.height;
  if (
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    bitmap.width > MAX_WATERMARK_DIMENSION ||
    bitmap.height > MAX_WATERMARK_DIMENSION ||
    totalPixels > MAX_IMAGE_PIXELS
  ) {
    try {
      bitmap.close();
    } catch {
      // Ignore close error
    }
    throw new Error(
      `Logo dimensions (${bitmap.width}×${bitmap.height}) exceed the safe ${MAX_WATERMARK_DIMENSION}px limit.`
    );
  }

  return bitmap;
}

export class WatermarkLayer {
  /**
   * Draw the uploaded logo watermark in the chosen corner on top of the compositor stack.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} canvasW
   * @param {number} canvasH
   * @param {ImageBitmap | null} watermarkBitmap
   * @param {import('../../state/store.js').WatermarkSettings} watermark
   */
  draw(ctx, canvasW, canvasH, watermarkBitmap, watermark) {
    if (!watermarkBitmap || watermarkBitmap.width <= 0 || watermarkBitmap.height <= 0) {
      return;
    }

    const scaleFactor = Math.min(canvasW, canvasH) / 1080;
    const rawSize = typeof watermark?.size === 'number' ? watermark.size : 48;
    const targetMaxEdge = Math.max(16, Math.min(240, rawSize * scaleFactor));
    const fitScale = targetMaxEdge / Math.max(watermarkBitmap.width, watermarkBitmap.height);

    const drawW = Math.max(1, watermarkBitmap.width * fitScale);
    const drawH = Math.max(1, watermarkBitmap.height * fitScale);
    const margin = Math.round(28 * scaleFactor);

    let x = canvasW - margin - drawW;
    let y = canvasH - margin - drawH;

    switch (watermark?.corner) {
      case 'top-left':
        x = margin;
        y = margin;
        break;
      case 'top-right':
        x = canvasW - margin - drawW;
        y = margin;
        break;
      case 'bottom-left':
        x = margin;
        y = canvasH - margin - drawH;
        break;
      case 'bottom-right':
      default:
        x = canvasW - margin - drawW;
        y = canvasH - margin - drawH;
        break;
    }

    const rawOpacity = typeof watermark?.opacity === 'number' ? watermark.opacity : 0.85;
    const alpha = Math.min(1, Math.max(0.15, rawOpacity));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.shadowColor = 'rgba(14, 12, 31, 0.22)';
    ctx.shadowBlur = Math.max(2, 10 * scaleFactor);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, 3 * scaleFactor);
    ctx.drawImage(watermarkBitmap, x, y, drawW, drawH);
    ctx.restore();
  }
}
