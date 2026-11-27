/**
 * @fileoverview Mockup frame, soft multi-layer drop shadow, rounded clipping,
 * and browser chrome renderer for the Canvas 2D compositor.
 */

/**
 * Draw a rounded rectangle path using native ctx.roundRect with a fallback path.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
export function roundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }
}

/**
 * Truncate text with an ellipsis so it fits cleanly inside maxWidth pixels.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @returns {string}
 */
function truncateText(ctx, text, maxWidth) {
  if (maxWidth <= 12) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;

  const ellipsis = '…';
  let end = text.length;
  while (end > 0) {
    const candidate = text.slice(0, end) + ellipsis;
    if (ctx.measureText(candidate).width <= maxWidth) {
      return candidate;
    }
    end -= 1;
  }
  return ellipsis;
}

/**
 * @typedef {Object} MockupGeometry
 * @property {number} frameX
 * @property {number} frameY
 * @property {number} frameW
 * @property {number} frameH
 * @property {number} contentX
 * @property {number} contentY
 * @property {number} contentW
 * @property {number} contentH
 * @property {number} chromeHeight
 * @property {number} borderRadius
 * @property {number} scaleFactor
 */

export class MockupLayer {
  /**
   * Compute safe clamped source crop rectangle (sx, sy, sw, sh) guaranteeing
   * sw and sh remain at least 100px (or full source dimension if smaller).
   * @param {number} sourceW
   * @param {number} sourceH
   * @param {import('../../state/store.js').MockupSettings} mockup
   * @returns {{ sx: number, sy: number, sw: number, sh: number }}
   */
  computeSourceCrop(sourceW, sourceH, mockup) {
    const safeW = Math.max(1, Math.round(sourceW));
    const safeH = Math.max(1, Math.round(sourceH));
    const minSpanW = Math.min(100, safeW);
    const minSpanH = Math.min(100, safeH);

    const maxCropX = Math.max(0, safeW - minSpanW);
    const sx = Math.min(maxCropX, Math.max(0, Math.round(mockup?.cropLeft || 0)));
    const cropR = Math.min(maxCropX - sx, Math.max(0, Math.round(mockup?.cropRight || 0)));
    const sw = Math.max(1, safeW - sx - cropR);

    const maxCropY = Math.max(0, safeH - minSpanH);
    const sy = Math.min(maxCropY, Math.max(0, Math.round(mockup?.cropTop || 0)));
    const cropB = Math.min(maxCropY - sy, Math.max(0, Math.round(mockup?.cropBottom || 0)));
    const sh = Math.max(1, safeH - sy - cropB);

    return { sx, sy, sw, sh };
  }

  /**
   * Compute centered aspect-fit geometry for the mockup window and inner viewport.
   * @param {number} canvasW
   * @param {number} canvasH
   * @param {number} sourceW
   * @param {number} sourceH
   * @param {import('../../state/store.js').MockupSettings} mockup
   * @returns {MockupGeometry}
   */
  computeGeometry(canvasW, canvasH, sourceW, sourceH, mockup) {
    const scaleFactor = Math.min(canvasW, canvasH) / 1080;
    const pad = Math.max(0, mockup.padding) * scaleFactor;
    const hasChrome = mockup.style === 'macos-dark' || mockup.style === 'macos-light';
    const isPhone = mockup.style === 'phone-minimal';
    const chromeHeight = hasChrome ? Math.round(44 * scaleFactor) : 0;
    const bezelX = isPhone ? Math.max(8, Math.round(14 * scaleFactor)) : 0;
    const bezelY = isPhone ? Math.max(10, Math.round(16 * scaleFactor)) : 0;

    const availW = Math.max(120, canvasW - pad * 2 - bezelX * 2);
    const availH = Math.max(120, canvasH - pad * 2 - bezelY * 2);
    const maxContentH = Math.max(80, availH - chromeHeight);

    const safeSrcW = Math.max(1, sourceW);
    const safeSrcH = Math.max(1, sourceH);
    const fitScale = Math.min(availW / safeSrcW, maxContentH / safeSrcH);

    const contentW = Math.round(safeSrcW * fitScale);
    const contentH = Math.round(safeSrcH * fitScale);
    const frameW = contentW + bezelX * 2;
    const frameH = contentH + chromeHeight + bezelY * 2;
    const frameX = Math.round((canvasW - frameW) / 2);
    const frameY = Math.round((canvasH - frameH) / 2);

    const computedRadius = isPhone
      ? Math.max(Math.round(22 * scaleFactor), mockup.borderRadius * 1.45 * scaleFactor)
      : Math.max(0, mockup.borderRadius * scaleFactor);

    return {
      frameX,
      frameY,
      frameW,
      frameH,
      contentX: frameX + bezelX,
      contentY: frameY + bezelY + chromeHeight,
      contentW,
      contentH,
      chromeHeight,
      borderRadius: Math.min(computedRadius, frameW / 2, frameH / 2),
      scaleFactor,
    };
  }

  /**
   * Render shadow, clipped window container, chrome header, and invoke drawContent
   * inside the clipped content viewport.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} canvasW
   * @param {number} canvasH
   * @param {number} sourceW
   * @param {number} sourceH
   * @param {import('../../state/store.js').MockupSettings} mockup
   * @param {(viewport: { x: number, y: number, w: number, h: number }) => void} drawContent
   */
  draw(ctx, canvasW, canvasH, sourceW, sourceH, mockup, drawContent) {
    const geom = this.computeGeometry(canvasW, canvasH, sourceW, sourceH, mockup);

    // 1. Multi-layer soft drop shadow
    if (mockup.shadowIntensity > 0.01) {
      this.#drawSoftShadow(ctx, geom, mockup.shadowIntensity);
    }

    // 2. Clipped outer frame (chrome + content viewport)
    ctx.save();
    roundedRectPath(ctx, geom.frameX, geom.frameY, geom.frameW, geom.frameH, geom.borderRadius);
    ctx.clip();

    // Base fill prevents edge bleed on subpixel transforms
    ctx.fillStyle =
      mockup.style === 'macos-light'
        ? '#ffffff'
        : mockup.style === 'phone-minimal'
          ? '#0e0c1f'
          : '#121122';
    ctx.fillRect(geom.frameX, geom.frameY, geom.frameW, geom.frameH);

    // 3. Draw browser chrome bar if macOS style
    if (mockup.style === 'macos-dark' || mockup.style === 'macos-light') {
      this.#drawMacosChrome(ctx, geom, mockup);
    }

    // 4. Draw clipped inner screen viewport
    ctx.save();
    if (mockup.style === 'phone-minimal') {
      const innerR = Math.max(6, geom.borderRadius - (geom.contentX - geom.frameX) * 0.75);
      roundedRectPath(ctx, geom.contentX, geom.contentY, geom.contentW, geom.contentH, innerR);
    } else {
      ctx.beginPath();
      ctx.rect(geom.contentX, geom.contentY, geom.contentW, geom.contentH);
    }
    ctx.clip();
    drawContent({
      x: geom.contentX,
      y: geom.contentY,
      w: geom.contentW,
      h: geom.contentH,
    });
    if (mockup.style === 'phone-minimal') {
      this.#drawPhoneOverlay(ctx, geom);
    }
    ctx.restore();

    ctx.restore();

    // 5. Crisp outer rim / glass bezel highlight
    this.#drawOuterBezel(ctx, geom, mockup.style);
  }

  /**
   * Render a realistic 2-pass ambient + key drop shadow behind the mockup frame.
   * @param {CanvasRenderingContext2D} ctx
   * @param {MockupGeometry} geom
   * @param {number} intensity
   */
  #drawSoftShadow(ctx, geom, intensity) {
    const clamped = Math.min(1, Math.max(0, intensity));
    const s = geom.scaleFactor;

    const passes = [
      {
        blur: 64 * s * (0.65 + clamped * 0.6),
        offsetY: 28 * s,
        alpha: 0.42 * clamped,
      },
      {
        blur: 18 * s,
        offsetY: 8 * s,
        alpha: 0.24 * clamped,
      },
    ];

    for (const pass of passes) {
      ctx.save();
      ctx.shadowColor = `rgba(14, 12, 31, ${pass.alpha.toFixed(3)})`;
      ctx.shadowBlur = pass.blur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = pass.offsetY;
      ctx.fillStyle = 'rgba(14, 12, 31, 1)';
      roundedRectPath(ctx, geom.frameX, geom.frameY, geom.frameW, geom.frameH, geom.borderRadius);
      ctx.fill();
      ctx.restore();
    }
  }

  /**
   * Render macOS dark or light browser title bar with traffic lights & safe URL pill.
   * @param {CanvasRenderingContext2D} ctx
   * @param {MockupGeometry} geom
   * @param {import('../../state/store.js').MockupSettings} mockup
   */
  #drawMacosChrome(ctx, geom, mockup) {
    const isDark = mockup.style === 'macos-dark';
    const { frameX, frameY, frameW, chromeHeight, scaleFactor } = geom;

    // Title bar background
    ctx.fillStyle = isDark ? '#1a182d' : '#f7f6f3';
    ctx.fillRect(frameX, frameY, frameW, chromeHeight);

    // Subtle divider hairline
    ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : '#e8e4dd';
    ctx.fillRect(frameX, frameY + chromeHeight - Math.max(1, scaleFactor), frameW, Math.max(1, scaleFactor));

    // Traffic light dots
    const dotRadius = Math.max(3, 5.5 * scaleFactor);
    const dotGap = 18 * scaleFactor;
    const dotsStartX = frameX + 20 * scaleFactor;
    const dotY = frameY + chromeHeight / 2;
    const dotColors = ['#ff5f57', '#febc2e', '#28c840'];

    for (let i = 0; i < dotColors.length; i += 1) {
      ctx.beginPath();
      ctx.arc(dotsStartX + i * dotGap, dotY, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = dotColors[i];
      ctx.fill();
    }

    // Optional centered URL pill (strictly ctx.fillText, never DOM innerHTML)
    const rawUrl = (mockup.customUrl || '').trim();
    if (mockup.showUrlBar && rawUrl.length > 0 && frameW > 260 * scaleFactor) {
      const pillW = Math.min(frameW * 0.48, Math.max(220 * scaleFactor, 340 * scaleFactor));
      const pillH = Math.round(chromeHeight * 0.62);
      const pillX = Math.round(frameX + (frameW - pillW) / 2);
      const pillY = Math.round(frameY + (chromeHeight - pillH) / 2);
      const pillRadius = pillH / 2;

      ctx.save();
      roundedRectPath(ctx, pillX, pillY, pillW, pillH, pillRadius);
      ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(27, 25, 56, 0.05)';
      ctx.fill();

      ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(27, 25, 56, 0.08)';
      ctx.lineWidth = Math.max(1, scaleFactor);
      ctx.stroke();

      // Tiny lock icon vector
      const fontSize = Math.max(10, Math.round(13 * scaleFactor));
      ctx.font = `500 ${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      const iconSize = Math.max(8, 10 * scaleFactor);
      const iconGap = 7 * scaleFactor;
      const maxTextW = pillW - 28 * scaleFactor - iconSize - iconGap;
      const displayUrl = truncateText(ctx, rawUrl, maxTextW);
      const textW = ctx.measureText(displayUrl).width;
      const groupW = iconSize + iconGap + textW;
      const startX = pillX + (pillW - groupW) / 2;
      const centerY = pillY + pillH / 2;

      // Lock body + shackle
      const lockColor = isDark ? 'rgba(188, 186, 201, 0.65)' : 'rgba(115, 112, 109, 0.8)';
      ctx.strokeStyle = lockColor;
      ctx.fillStyle = lockColor;
      ctx.lineWidth = Math.max(1, 1.3 * scaleFactor);

      const lockBodyH = iconSize * 0.58;
      const lockBodyY = centerY - lockBodyH * 0.25;
      roundedRectPath(ctx, startX, lockBodyY, iconSize, lockBodyH, 1.5 * scaleFactor);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(
        startX + iconSize / 2,
        lockBodyY,
        iconSize * 0.3,
        Math.PI,
        0,
        false
      );
      ctx.stroke();

      ctx.fillStyle = isDark ? '#bcbac9' : '#292827';
      ctx.fillText(displayUrl, startX + iconSize + iconGap, centerY + 0.5 * scaleFactor);
      ctx.restore();
    }
  }

  /**
   * Draw sleek Dynamic Island pill notch and home indicator bar inside phone-minimal screen.
   * @param {CanvasRenderingContext2D} ctx
   * @param {MockupGeometry} geom
   */
  #drawPhoneOverlay(ctx, geom) {
    const s = geom.scaleFactor;
    const { contentX, contentY, contentW, contentH } = geom;

    // Top Dynamic-Pill Notch
    const pillW = Math.min(contentW * 0.3, Math.max(36 * s, Math.round(88 * s)));
    const pillH = Math.max(6, Math.round(12 * s));
    const pillX = Math.round(contentX + (contentW - pillW) / 2);
    const pillY = Math.round(contentY + Math.max(5, 9 * s));

    ctx.save();
    roundedRectPath(ctx, pillX, pillY, pillW, pillH, pillH / 2);
    ctx.fillStyle = '#0e0c1f';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = Math.max(0.8, 1 * s);
    ctx.stroke();

    // Subtle front lens dot inside notch
    ctx.beginPath();
    ctx.arc(pillX + pillW - pillH * 0.55, pillY + pillH / 2, Math.max(1.5, pillH * 0.22), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(201, 180, 250, 0.35)';
    ctx.fill();

    // Bottom Home Indicator Bar
    const homeW = Math.min(contentW * 0.38, Math.max(46 * s, Math.round(112 * s)));
    const homeH = Math.max(2, Math.round(4 * s));
    const homeX = Math.round(contentX + (contentW - homeW) / 2);
    const homeY = Math.round(contentY + contentH - Math.max(6, 9 * s) - homeH);

    roundedRectPath(ctx, homeX, homeY, homeW, homeH, homeH / 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(14, 12, 31, 0.28)';
    ctx.lineWidth = Math.max(0.6, 0.8 * s);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw outer rim highlight / bezel depending on style.
   * @param {CanvasRenderingContext2D} ctx
   * @param {MockupGeometry} geom
   * @param {import('../../state/presets.js').MockupStyleId} style
   */
  #drawOuterBezel(ctx, geom, style) {
    const s = geom.scaleFactor;
    ctx.save();

    if (style === 'minimal-glass') {
      const bezelWidth = Math.max(2, 6 * s);
      roundedRectPath(
        ctx,
        geom.frameX + bezelWidth / 2,
        geom.frameY + bezelWidth / 2,
        geom.frameW - bezelWidth,
        geom.frameH - bezelWidth,
        Math.max(0, geom.borderRadius - bezelWidth / 2)
      );
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = bezelWidth;
      ctx.stroke();

      roundedRectPath(ctx, geom.frameX, geom.frameY, geom.frameW, geom.frameH, geom.borderRadius);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.lineWidth = Math.max(1, 1.5 * s);
      ctx.stroke();
    } else if (style === 'phone-minimal') {
      roundedRectPath(ctx, geom.frameX, geom.frameY, geom.frameW, geom.frameH, geom.borderRadius);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = Math.max(1.2, 2 * s);
      ctx.stroke();

      const innerOffset = Math.max(2, (geom.contentX - geom.frameX) * 0.65);
      roundedRectPath(
        ctx,
        geom.frameX + innerOffset,
        geom.frameY + innerOffset,
        geom.frameW - innerOffset * 2,
        geom.frameH - innerOffset * 2,
        Math.max(4, geom.borderRadius - innerOffset)
      );
      ctx.strokeStyle = 'rgba(201, 180, 250, 0.16)';
      ctx.lineWidth = Math.max(0.8, 1 * s);
      ctx.stroke();
    } else if (style === 'macos-light') {
      roundedRectPath(ctx, geom.frameX, geom.frameY, geom.frameW, geom.frameH, geom.borderRadius);
      ctx.strokeStyle = 'rgba(27, 25, 56, 0.1)';
      ctx.lineWidth = Math.max(1, 1.2 * s);
      ctx.stroke();
    } else {
      roundedRectPath(ctx, geom.frameX, geom.frameY, geom.frameW, geom.frameH, geom.borderRadius);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = Math.max(1, 1.2 * s);
      ctx.stroke();
    }

    ctx.restore();
  }
}
