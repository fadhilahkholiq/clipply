/**
 * @fileoverview Cached offscreen BackgroundLayer for the Canvas 2D compositor.
 * Supports linear/radial/mesh gradients, solid colors, procedural film grain,
 * and strictly validated custom uploaded images.
 */

import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_FILE_BYTES,
  MAX_IMAGE_PIXELS,
  getGradientPreset,
} from '../../state/presets.js';

/**
 * Validate a user-uploaded background image, decode it via createImageBitmap,
 * and guard against oversized decompression-bomb pixel dimensions.
 * @param {File} file
 * @returns {Promise<ImageBitmap>}
 */
export async function validateAndDecodeBackgroundImage(file) {
  if (!file) {
    throw new Error('No file selected.');
  }
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.type)) {
    throw new Error('Unsupported image format. Please choose a PNG, JPEG, or WebP file.');
  }
  if (file.size <= 0) {
    throw new Error('Selected image file is empty.');
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new Error('Image exceeds the 15 MB limit. Please choose a smaller file.');
  }
  if (typeof createImageBitmap !== 'function') {
    throw new Error('Image decoding (createImageBitmap) is unavailable in this browser.');
  }

  /** @type {ImageBitmap} */
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Could not decode image file. The file may be corrupted.');
  }

  const totalPixels = bitmap.width * bitmap.height;
  if (
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    bitmap.width > MAX_IMAGE_DIMENSION ||
    bitmap.height > MAX_IMAGE_DIMENSION ||
    totalPixels > MAX_IMAGE_PIXELS
  ) {
    try {
      bitmap.close();
    } catch {
      // Ignore close error
    }
    throw new Error(
      `Image dimensions (${bitmap.width}×${bitmap.height}) exceed the safe ${MAX_IMAGE_DIMENSION}px / 36 MP limit.`
    );
  }

  return bitmap;
}

/**
 * Create a 2D offscreen drawing surface compatible with both Window (HTMLCanvasElement)
 * and Web Worker (OffscreenCanvas) environments.
 * @param {number} [width=1]
 * @param {number} [height=1]
 * @returns {HTMLCanvasElement | OffscreenCanvas}
 */
function createSurfaceCanvas(width = 1, height = 1) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Create a small tileable procedural monochrome film grain canvas once.
 * @returns {HTMLCanvasElement | OffscreenCanvas}
 */
function createGrainTileCanvas() {
  const size = 128;
  const tile = createSurfaceCanvas(size, size);
  const ctx = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */ (
    tile.getContext('2d')
  );
  if (!ctx) return tile;

  const imgData = ctx.createImageData(size, size);
  const data = imgData.data;

  // Deterministic LCG PRNG so grain texture is crisp and reproducible
  let seed = 0x51a7b3c9;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = (seed >>> 24) & 0xff;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return tile;
}

export class BackgroundLayer {
  constructor() {
    /** @type {HTMLCanvasElement | OffscreenCanvas} */
    this.bgCacheCanvas = createSurfaceCanvas(1, 1);
    /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */
    this.bgCacheCtx = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */ (
      this.bgCacheCanvas.getContext('2d', { alpha: false })
    );
    /** @type {HTMLCanvasElement | OffscreenCanvas | null} */
    this.grainTile = null;
    /** @type {string} */
    this.lastCacheKey = '';
  }

  /**
   * Render the background onto the target 2D context, redrawing the offscreen
   * cache only when dimensions or background settings change.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} width
   * @param {number} height
   * @param {import('../../state/store.js').AppState} state
   */
  draw(ctx, width, height, state) {
    const { background, customImageBitmap, customImageVersion } = state;
    const cacheKey = [
      width,
      height,
      background.type,
      background.presetId,
      background.solidColor,
      background.grain.toFixed(3),
      customImageBitmap ? customImageVersion : 0,
    ].join('|');

    if (cacheKey !== this.lastCacheKey) {
      this.#rebuildCache(width, height, state);
      this.lastCacheKey = cacheKey;
    }

    ctx.drawImage(this.bgCacheCanvas, 0, 0, width, height);
  }

  /**
   * Rebuild the offscreen background cache canvas.
   * @param {number} width
   * @param {number} height
   * @param {import('../../state/store.js').AppState} state
   */
  #rebuildCache(width, height, state) {
    this.bgCacheCanvas.width = width;
    this.bgCacheCanvas.height = height;
    const c = this.bgCacheCtx;
    if (!c) return;

    const { background, customImageBitmap } = state;

    if (background.type === 'image' && customImageBitmap) {
      this.#drawCoverImage(c, width, height, customImageBitmap);
    } else if (background.type === 'solid') {
      c.fillStyle = background.solidColor || '#1b1938';
      c.fillRect(0, 0, width, height);
    } else {
      this.#drawGradientPreset(c, width, height, background.presetId);
    }

    if (background.grain > 0.005) {
      this.#applyFilmGrain(c, width, height, background.grain);
    }
  }

  /**
   * Draw an ImageBitmap using CSS `background-size: cover` semantics.
   * @param {CanvasRenderingContext2D} c
   * @param {number} width
   * @param {number} height
   * @param {ImageBitmap} bitmap
   */
  #drawCoverImage(c, width, height, bitmap) {
    c.fillStyle = '#0e0c1f';
    c.fillRect(0, 0, width, height);

    const imgW = bitmap.width;
    const imgH = bitmap.height;
    if (!imgW || !imgH) return;

    const scale = Math.max(width / imgW, height / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const drawX = (width - drawW) / 2;
    const drawY = (height - drawH) / 2;

    c.drawImage(bitmap, drawX, drawY, drawW, drawH);
  }

  /**
   * Draw linear, radial, or multi-orb mesh gradient preset.
   * @param {CanvasRenderingContext2D} c
   * @param {number} width
   * @param {number} height
   * @param {string} presetId
   */
  #drawGradientPreset(c, width, height, presetId) {
    const preset = getGradientPreset(presetId);

    if (preset.kind === 'radial') {
      const cx = width * 0.5;
      const cy = height * 0.42;
      const radius = Math.hypot(width, height) * 0.62;
      const grad = c.createRadialGradient(cx, cy, 0, cx, cy, radius);
      for (const stop of preset.stops) {
        grad.addColorStop(stop.offset, stop.color);
      }
      c.fillStyle = grad;
      c.fillRect(0, 0, width, height);
      return;
    }

    const rad = ((preset.angleDegrees - 90) * Math.PI) / 180;
    const halfDiag = Math.hypot(width, height) / 2;
    const cx = width / 2;
    const cy = height / 2;
    const dx = Math.cos(rad) * halfDiag;
    const dy = Math.sin(rad) * halfDiag;

    const linear = c.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
    for (const stop of preset.stops) {
      linear.addColorStop(stop.offset, stop.color);
    }
    c.fillStyle = linear;
    c.fillRect(0, 0, width, height);

    if (preset.kind === 'mesh' && preset.orbs) {
      const maxDim = Math.max(width, height);
      c.save();
      c.globalCompositeOperation = 'screen';
      for (const orb of preset.orbs) {
        const ox = orb.x * width;
        const oy = orb.y * height;
        const r = orb.r * maxDim;
        const radial = c.createRadialGradient(ox, oy, 0, ox, oy, r);
        radial.addColorStop(0, orb.color);
        radial.addColorStop(1, 'rgba(0, 0, 0, 0)');
        c.fillStyle = radial;
        c.fillRect(0, 0, width, height);
      }
      c.restore();
    }
  }

  /**
   * Stamp subtle tileable procedural film grain over the cached background.
   * @param {CanvasRenderingContext2D} c
   * @param {number} width
   * @param {number} height
   * @param {number} intensity
   */
  #applyFilmGrain(c, width, height, intensity) {
    if (!this.grainTile) {
      this.grainTile = createGrainTileCanvas();
    }
    const pattern = c.createPattern(this.grainTile, 'repeat');
    if (!pattern) return;

    c.save();
    c.globalAlpha = Math.min(0.25, Math.max(0, intensity)) * 0.45;
    c.globalCompositeOperation = 'overlay';
    c.fillStyle = pattern;
    c.fillRect(0, 0, width, height);
    c.restore();
  }

  /**
   * Invalidate offscreen cache.
   */
  invalidate() {
    this.lastCacheKey = '';
  }

  /**
   * Release offscreen backing canvas memory.
   */
  dispose() {
    this.lastCacheKey = '';
    this.bgCacheCanvas.width = 0;
    this.bgCacheCanvas.height = 0;
    if (this.grainTile) {
      this.grainTile.width = 0;
      this.grainTile.height = 0;
      this.grainTile = null;
    }
  }
}
