/**
 * @fileoverview Master Canvas 2D CompositorEngine.
 * Sized internally to exact export pixel dimensions while CSS handles stage scaling.
 * Renders a crisp realistic placeholder product UI when no live screen stream is active.
 */

import { getCanvasDimensions } from '../state/presets.js';
import { BackgroundLayer } from './layers/background-layer.js';
import { MockupLayer, roundedRectPath } from './layers/mockup-layer.js';
import { WatermarkLayer } from './layers/watermark-layer.js';
import { WebcamLayer } from './layers/webcam-layer.js';
import { ZoomController } from './zoom-controller.js';

/**
 * Build a sharp offscreen placeholder product demo screen (1600x1000)
 * drawn purely with Canvas 2D primitives.
 * @returns {HTMLCanvasElement}
 */
function createPlaceholderMockupScreen() {
  const w = 1600;
  const h = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (!c) return canvas;

  const fontSans = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  // Background canvas
  c.fillStyle = '#fafaf8';
  c.fillRect(0, 0, w, h);

  // Left editorial sidebar
  const sidebarW = 280;
  c.fillStyle = '#1b1938';
  c.fillRect(0, 0, sidebarW, h);

  // Brand mark in sidebar
  c.fillStyle = '#c9b4fa';
  roundedRectPath(c, 32, 36, 34, 34, 9);
  c.fill();
  c.fillStyle = '#1b1938';
  c.beginPath();
  c.arc(49, 53, 7, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = '#ffffff';
  c.font = `600 22px ${fontSans}`;
  c.textBaseline = 'middle';
  c.fillText('Acme Studio', 80, 53);

  // Sidebar nav items
  const navItems = [
    { label: 'Overview', active: true },
    { label: 'Product Demos', active: false },
    { label: 'Release Notes', active: false },
    { label: 'Conversions', active: false },
    { label: 'Team Workspace', active: false },
  ];

  navItems.forEach((item, idx) => {
    const ny = 124 + idx * 54;
    if (item.active) {
      c.fillStyle = 'rgba(201, 180, 250, 0.16)';
      roundedRectPath(c, 20, ny - 20, sidebarW - 40, 42, 8);
      c.fill();
      c.fillStyle = '#c9b4fa';
      c.fillRect(20, ny - 10, 3, 22);
    }
    c.fillStyle = item.active ? '#ffffff' : '#bcbac9';
    c.font = `${item.active ? 600 : 500} 16px ${fontSans}`;
    c.fillText(item.label, 42, ny + 1);
  });

  // Sidebar bottom privacy badge
  c.fillStyle = 'rgba(255, 255, 255, 0.06)';
  roundedRectPath(c, 22, h - 106, sidebarW - 44, 72, 10);
  c.fill();
  c.fillStyle = '#c9b4fa';
  c.font = `600 13px ${fontSans}`;
  c.fillText('LOCAL-FIRST WORKSPACE', 38, h - 80);
  c.fillStyle = '#bcbac9';
  c.font = `400 14px ${fontSans}`;
  c.fillText('Synced across 12 demos', 38, h - 55);

  // Main content header
  const mainX = sidebarW + 52;
  const mainW = w - mainX - 52;

  c.fillStyle = '#292827';
  c.font = `700 32px ${fontSans}`;
  c.fillText('Q4 Product Launch Velocity', mainX, 62);

  c.fillStyle = '#73706d';
  c.font = `400 16px ${fontSans}`;
  c.fillText('Real-time onboarding walkthroughs · Updated 2m ago', mainX, 98);

  // Top-right action pill
  c.fillStyle = '#1b1938';
  roundedRectPath(c, w - 220, 42, 168, 44, 8);
  c.fill();
  c.fillStyle = '#ffffff';
  c.font = `600 15px ${fontSans}`;
  c.textAlign = 'center';
  c.fillText('Publish Demo', w - 136, 65);
  c.textAlign = 'left';

  // 3 KPI cards
  const cardGap = 24;
  const cardW = (mainW - cardGap * 2) / 3;
  const cardY = 140;
  const cardH = 148;

  const kpis = [
    { title: 'Completion Rate', value: '84.6%', delta: '+12.4% vs last sprint', accent: '#0e3030' },
    { title: 'Median Watch Time', value: '1m 42s', delta: '+18s engagement lift', accent: '#1b1938' },
    { title: 'Exported Clips', value: '1,284', delta: '100% browser-rendered', accent: '#155555' },
  ];

  kpis.forEach((kpi, i) => {
    const cx = mainX + i * (cardW + cardGap);
    c.fillStyle = '#ffffff';
    roundedRectPath(c, cx, cardY, cardW, cardH, 12);
    c.fill();
    c.strokeStyle = '#e8e4dd';
    c.lineWidth = 1.5;
    c.stroke();

    c.fillStyle = '#73706d';
    c.font = `500 14px ${fontSans}`;
    c.fillText(kpi.title, cx + 24, cardY + 34);

    c.fillStyle = '#292827';
    c.font = `700 36px ${fontSans}`;
    c.fillText(kpi.value, cx + 24, cardY + 82);

    c.fillStyle = kpi.accent;
    c.font = `600 13px ${fontSans}`;
    c.fillText(kpi.delta, cx + 24, cardY + 120);
  });

  // Main Analytics Chart Card
  const chartY = 320;
  const chartH = 340;
  c.fillStyle = '#ffffff';
  roundedRectPath(c, mainX, chartY, mainW, chartH, 12);
  c.fill();
  c.strokeStyle = '#e8e4dd';
  c.lineWidth = 1.5;
  c.stroke();

  c.fillStyle = '#292827';
  c.font = `600 18px ${fontSans}`;
  c.fillText('Interactive Demo Conversions', mainX + 28, chartY + 38);

  c.fillStyle = '#73706d';
  c.font = `400 14px ${fontSans}`;
  c.fillText('Daily sign-ups attributed to embedded walkthroughs', mainX + 28, chartY + 64);

  // Subtle horizontal chart gridlines
  const plotX = mainX + 28;
  const plotW = mainW - 56;
  const plotTop = chartY + 105;
  const plotBottom = chartY + chartH - 42;

  for (let row = 0; row <= 4; row += 1) {
    const gy = plotTop + ((plotBottom - plotTop) / 4) * row;
    c.strokeStyle = '#e8e4dd';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(plotX, gy);
    c.lineTo(plotX + plotW, gy);
    c.stroke();
  }

  // Smooth curve + soft violet/indigo area fill
  const points = [0.22, 0.34, 0.31, 0.48, 0.54, 0.49, 0.68, 0.74, 0.71, 0.88, 0.94];
  const coords = points.map((p, idx) => ({
    x: plotX + (plotW / (points.length - 1)) * idx,
    y: plotBottom - p * (plotBottom - plotTop),
  }));

  c.save();
  c.beginPath();
  c.moveTo(coords[0].x, plotBottom);
  c.lineTo(coords[0].x, coords[0].y);
  for (let i = 1; i < coords.length; i += 1) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const midX = (prev.x + curr.x) / 2;
    c.bezierCurveTo(midX, prev.y, midX, curr.y, curr.x, curr.y);
  }
  c.lineTo(coords[coords.length - 1].x, plotBottom);
  c.closePath();

  const areaGrad = c.createLinearGradient(0, plotTop, 0, plotBottom);
  areaGrad.addColorStop(0, 'rgba(201, 180, 250, 0.45)');
  areaGrad.addColorStop(1, 'rgba(201, 180, 250, 0.02)');
  c.fillStyle = areaGrad;
  c.fill();
  c.restore();

  // Stroke line
  c.beginPath();
  c.moveTo(coords[0].x, coords[0].y);
  for (let i = 1; i < coords.length; i += 1) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const midX = (prev.x + curr.x) / 2;
    c.bezierCurveTo(midX, prev.y, midX, curr.y, curr.x, curr.y);
  }
  c.strokeStyle = '#1b1938';
  c.lineWidth = 3.5;
  c.stroke();

  // Highlight active data point
  const highlight = coords[coords.length - 2];
  c.beginPath();
  c.arc(highlight.x, highlight.y, 7, 0, Math.PI * 2);
  c.fillStyle = '#c9b4fa';
  c.fill();
  c.strokeStyle = '#1b1938';
  c.lineWidth = 3;
  c.stroke();

  // Bottom Recent Clips Table Card
  const tableY = 690;
  const tableH = 264;
  c.fillStyle = '#ffffff';
  roundedRectPath(c, mainX, tableY, mainW, tableH, 12);
  c.fill();
  c.strokeStyle = '#e8e4dd';
  c.lineWidth = 1.5;
  c.stroke();

  c.fillStyle = '#292827';
  c.font = `600 18px ${fontSans}`;
  c.fillText('Recent Captures', mainX + 28, tableY + 38);

  const rows = [
    { name: 'Checkout Flow v2.4 — Mobile & Desktop', format: 'MP4 · 1080p', duration: '00:48', badge: 'Ready' },
    { name: 'AI Command Palette Walkthrough', format: 'GIF · 15 fps', duration: '00:19', badge: 'Exported' },
    { name: 'Billing & Seat Management Tour', format: 'WebM · VP9', duration: '01:12', badge: 'Ready' },
  ];

  rows.forEach((r, idx) => {
    const ry = tableY + 86 + idx * 56;
    if (idx > 0) {
      c.fillStyle = '#e8e4dd';
      c.fillRect(mainX + 28, ry - 26, mainW - 56, 1);
    }

    c.fillStyle = '#292827';
    c.font = `600 15px ${fontSans}`;
    c.fillText(r.name, mainX + 28, ry + 2);

    c.fillStyle = '#73706d';
    c.font = `400 14px ${fontSans}`;
    c.fillText(r.format, mainX + mainW * 0.56, ry + 2);
    c.fillText(r.duration, mainX + mainW * 0.74, ry + 2);

    c.fillStyle = '#0e3030';
    roundedRectPath(c, mainX + mainW - 122, ry - 14, 94, 28, 999);
    c.fill();
    c.fillStyle = '#ffffff';
    c.font = `600 12px ${fontSans}`;
    c.textAlign = 'center';
    c.fillText(r.badge, mainX + mainW - 75, ry + 1);
    c.textAlign = 'left';
  });

  return canvas;
}

export class CompositorEngine {
  /**
   * @param {import('../state/store.js').Store} store
   */
  constructor(store) {
    this.store = store;

    /** @type {HTMLCanvasElement} */
    this.canvas = document.createElement('canvas');
    /** @type {CanvasRenderingContext2D | null} */
    this.ctx = this.canvas.getContext('2d', { alpha: false });

    this.backgroundLayer = new BackgroundLayer();
    this.mockupLayer = new MockupLayer();
    this.webcamLayer = new WebcamLayer();
    this.watermarkLayer = new WatermarkLayer();
    this.zoomController = new ZoomController();
    /** @type {HTMLCanvasElement} */
    this.placeholderCanvas = createPlaceholderMockupScreen();

    /** @type {HTMLVideoElement | null} */
    this.screenVideoEl = null;
    /** @type {HTMLVideoElement | null} */
    this.importedVideoEl = null;
    /** @type {HTMLVideoElement | null} */
    this.webcamVideoEl = null;

    /** @type {number | null} */
    this.rafId = null;
    /** @type {Worker | null} */
    this.tickerWorker = null;
    /** @type {Worker | null} */
    this.renderWorker = null;
    this.renderWorkerReady = false;
    this.renderWorkerBusy = false;
    this.renderWorkerFailed = false;
    this.renderRequestSeq = 0;
    this.syncedPlaceholder = false;
    this.syncedBgVersion = -1;
    this.syncedWmVersion = -1;
    /** @type {boolean} */
    this.dirty = true;

    this.#syncDimensions(store.getState());
    this.unsubscribeZoom = this.zoomController.subscribe(() => {
      this.dirty = true;
      if (!this.tickerWorker) {
        this.renderFrame();
      }
    });
    this.unsubscribe = store.subscribe((nextState, prevState) => {
      const visualChanged =
        nextState.aspectRatio !== prevState.aspectRatio ||
        nextState.resolution !== prevState.resolution ||
        nextState.background !== prevState.background ||
        nextState.mockup !== prevState.mockup ||
        nextState.webcam !== prevState.webcam ||
        nextState.watermark !== prevState.watermark ||
        nextState.watermarkVersion !== prevState.watermarkVersion ||
        nextState.customImageVersion !== prevState.customImageVersion ||
        nextState.hasLiveScreen !== prevState.hasLiveScreen ||
        nextState.hasImportedVideo !== prevState.hasImportedVideo;

      if (!visualChanged) return;

      this.#syncDimensions(nextState);
      this.dirty = true;
      if (!this.tickerWorker) {
        this.renderFrame();
      }
    });
  }

  /**
   * Return the spring-eased ZoomController instance.
   * @returns {ZoomController}
   */
  getZoomController() {
    return this.zoomController;
  }

  /**
   * Map a canvas pixel coordinate (canvasX, canvasY) to normalized [0..1]
   * coordinates inside the mockup content viewport.
   * @param {number} canvasX
   * @param {number} canvasY
   * @returns {{ normX: number, normY: number, insideViewport: boolean }}
   */
  mapCanvasPointToScreenNorm(canvasX, canvasY) {
    const state = this.store.getState();
    const { width, height } = this.canvas;
    const { sourceW, sourceH } = this.#getActiveSourceInfo();
    const crop = this.mockupLayer.computeSourceCrop(sourceW, sourceH, state.mockup);
    const geom = this.mockupLayer.computeGeometry(width, height, crop.sw, crop.sh, state.mockup);

    const insideViewport =
      canvasX >= geom.contentX &&
      canvasX <= geom.contentX + geom.contentW &&
      canvasY >= geom.contentY &&
      canvasY <= geom.contentY + geom.contentH;

    const normX = Math.min(1, Math.max(0, (canvasX - geom.contentX) / Math.max(1, geom.contentW)));
    const normY = Math.min(1, Math.max(0, (canvasY - geom.contentY) / Math.max(1, geom.contentH)));
    return { normX, normY, insideViewport };
  }

  /**
   * Resolve active screen or imported source element and intrinsic dimensions.
   * @param {HTMLVideoElement | null} [overrideVideoEl=null]
   * @returns {{ sourceEl: HTMLVideoElement | HTMLCanvasElement, sourceW: number, sourceH: number }}
   */
  #getActiveSourceInfo(overrideVideoEl = null) {
    const activeVideo =
      overrideVideoEl && overrideVideoEl.readyState >= 2 && overrideVideoEl.videoWidth > 0
        ? overrideVideoEl
        : this.screenVideoEl &&
            this.screenVideoEl.readyState >= 2 &&
            this.screenVideoEl.videoWidth > 0 &&
            this.screenVideoEl.videoHeight > 0
          ? this.screenVideoEl
          : this.importedVideoEl &&
              this.importedVideoEl.readyState >= 2 &&
              this.importedVideoEl.videoWidth > 0 &&
              this.importedVideoEl.videoHeight > 0
            ? this.importedVideoEl
            : null;

    return {
      sourceEl: activeVideo ? activeVideo : this.placeholderCanvas,
      sourceW: activeVideo ? activeVideo.videoWidth : this.placeholderCanvas.width,
      sourceH: activeVideo ? activeVideo.videoHeight : this.placeholderCanvas.height,
    };
  }

  /**
   * Return the master rendering canvas element.
   * @returns {HTMLCanvasElement}
   */
  getCanvas() {
    return this.canvas;
  }

  /**
   * Attach or clear a live screen capture <video> element.
   * @param {HTMLVideoElement | null} videoEl
   */
  setScreenSource(videoEl) {
    this.screenVideoEl = videoEl;
    this.dirty = true;
    this.renderFrame();
  }

  /**
   * Attach or clear an imported local video <video> element for Wrap Mode.
   * @param {HTMLVideoElement | null} videoEl
   */
  setImportedSource(videoEl) {
    this.importedVideoEl = videoEl;
    this.dirty = true;
    this.renderFrame();
  }

  /**
   * Attach or clear a live webcam <video> element.
   * @param {HTMLVideoElement | null} videoEl
   */
  setWebcamSource(videoEl) {
    this.webcamVideoEl = videoEl;
    this.dirty = true;
    this.renderFrame();
  }

  /**
   * Ensure internal canvas pixel dimensions match the chosen aspectRatio + resolution.
   * @param {import('../state/store.js').AppState} state
   */
  #syncDimensions(state) {
    const { width, height } = getCanvasDimensions(state.aspectRatio, state.resolution);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.backgroundLayer.invalidate();
    }
  }

  /**
   * Composite an external <video> element (e.g., scrubbed Review / FrameExtractor import)
   * synchronously through the current studio backdrop, mockup/phone frame, crop, and watermark.
   * @param {HTMLVideoElement} sourceVideoEl
   * @returns {HTMLCanvasElement}
   */
  renderSourceFrame(sourceVideoEl) {
    const ctx = this.ctx;
    if (!ctx) return this.canvas;

    const state = this.store.getState();
    this.#syncDimensions(state);
    const { width, height } = this.canvas;

    this.backgroundLayer.draw(ctx, width, height, state);

    const { sourceEl, sourceW, sourceH } = this.#getActiveSourceInfo(sourceVideoEl);
    const crop = this.mockupLayer.computeSourceCrop(sourceW, sourceH, state.mockup);

    this.mockupLayer.draw(ctx, width, height, crop.sw, crop.sh, state.mockup, (viewport) => {
      if (sourceEl) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          sourceEl,
          crop.sx,
          crop.sy,
          crop.sw,
          crop.sh,
          viewport.x,
          viewport.y,
          viewport.w,
          viewport.h
        );
      }
    });

    this.watermarkLayer.draw(ctx, width, height, state.watermarkBitmap, state.watermark);
    return this.canvas;
  }

  /**
   * Render using OffscreenCanvas worker when active & ready; otherwise fall back synchronously
   * to main-thread Canvas 2D compositing with zero frame drops.
   * @param {number} [timestamp]
   */
  renderFrame(timestamp = performance.now()) {
    if (
      this.tickerWorker &&
      this.renderWorker &&
      this.renderWorkerReady &&
      !this.renderWorkerFailed
    ) {
      if (this.renderWorkerBusy) return;
      this.renderWorkerBusy = true;
      void this.#dispatchWorkerFrame(timestamp);
      return;
    }

    this.#renderFrameSync(timestamp);
  }

  /**
   * Synchronous main-thread Canvas 2D compositor pass (used in IDLE and fallback mode).
   * @param {number} [timestamp]
   */
  #renderFrameSync(timestamp = performance.now()) {
    const ctx = this.ctx;
    if (!ctx) return;

    const state = this.store.getState();
    const { width, height } = this.canvas;

    // Advance critically damped zoom/pan springs
    const zoomAnimating = this.zoomController.step(timestamp);

    // Layer 1: Cached Background (gradient / solid / image + grain)
    this.backgroundLayer.draw(ctx, width, height, state);

    const { sourceEl, sourceW, sourceH } = this.#getActiveSourceInfo();
    const crop = this.mockupLayer.computeSourceCrop(sourceW, sourceH, state.mockup);

    // Layer 2 & 3: Soft Drop Shadow + Mockup Chrome + Cropped & Zoomed Screen Content
    this.mockupLayer.draw(ctx, width, height, crop.sw, crop.sh, state.mockup, (viewport) => {
      if (sourceEl) {
        const rect = this.zoomController.computeViewportRect(
          viewport.x,
          viewport.y,
          viewport.w,
          viewport.h
        );
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          sourceEl,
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
    });

    // Layer 4: Webcam PiP Bubble Overlay
    this.webcamLayer.draw(ctx, width, height, this.webcamVideoEl, state.webcam);

    // Layer 5: Brand Watermark Overlay
    this.watermarkLayer.draw(ctx, width, height, state.watermarkBitmap, state.watermark);

    this.dirty = zoomAnimating;
  }

  /**
   * Start the OffscreenCanvas compositor render worker when supported.
   */
  #startOffscreenRenderWorker() {
    this.#stopOffscreenRenderWorker();
    const supported =
      typeof OffscreenCanvas !== 'undefined' &&
      typeof createImageBitmap === 'function' &&
      typeof Worker !== 'undefined';
    if (!supported || this.renderWorkerFailed) return;

    try {
      const worker = new Worker(
        new URL('../workers/compositor-render.worker.js', import.meta.url),
        { type: 'module' }
      );

      worker.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ready') {
          this.renderWorkerReady = true;
          this.renderWorkerBusy = false;
          void this.#syncWorkerAssets();
          return;
        }

        if (msg.type === 'frame') {
          const bitmap = /** @type {ImageBitmap | null} */ (msg.bitmap ?? null);
          try {
            if (bitmap && this.ctx && this.canvas.width > 0 && this.canvas.height > 0) {
              this.ctx.drawImage(bitmap, 0, 0, this.canvas.width, this.canvas.height);
            }
          } finally {
            if (bitmap) {
              try {
                bitmap.close();
              } catch {
                // Already closed
              }
            }
            this.renderWorkerBusy = false;
          }
          return;
        }

        if (msg.type === 'error') {
          this.renderWorkerFailed = true;
          this.#stopOffscreenRenderWorker();
        }
      });

      worker.addEventListener('error', () => {
        this.renderWorkerFailed = true;
        this.#stopOffscreenRenderWorker();
      });

      this.renderWorker = worker;
      this.renderWorkerReady = false;
      this.renderWorkerBusy = false;
      worker.postMessage({
        type: 'init',
        width: this.canvas.width,
        height: this.canvas.height,
      });
    } catch {
      this.renderWorkerFailed = true;
      this.#stopOffscreenRenderWorker();
    }
  }

  /**
   * Transfer cloned ImageBitmaps for placeholder, background image, and watermark into render worker.
   */
  async #syncWorkerAssets() {
    const worker = this.renderWorker;
    if (!worker || !this.renderWorkerReady) return;
    const state = this.store.getState();

    if (!this.syncedPlaceholder && this.placeholderCanvas.width > 0) {
      let phBitmap = null;
      try {
        phBitmap = await createImageBitmap(this.placeholderCanvas);
        if (this.renderWorker === worker && this.renderWorkerReady) {
          worker.postMessage({ type: 'asset', kind: 'placeholder', bitmap: phBitmap }, [phBitmap]);
          phBitmap = null;
          this.syncedPlaceholder = true;
        }
      } catch {
        // Ignore; fallback will still work
      } finally {
        if (phBitmap) {
          try {
            phBitmap.close();
          } catch {}
        }
      }
    }

    if (this.syncedBgVersion !== state.customImageVersion) {
      let bgBitmap = null;
      try {
        if (state.customImageBitmap) {
          bgBitmap = await createImageBitmap(state.customImageBitmap);
        }
        if (this.renderWorker === worker && this.renderWorkerReady) {
          worker.postMessage(
            { type: 'asset', kind: 'background', bitmap: bgBitmap },
            bgBitmap ? [bgBitmap] : []
          );
          bgBitmap = null;
          this.syncedBgVersion = state.customImageVersion;
        }
      } catch {
        // Ignore
      } finally {
        if (bgBitmap) {
          try {
            bgBitmap.close();
          } catch {}
        }
      }
    }

    if (this.syncedWmVersion !== state.watermarkVersion) {
      let wmBitmap = null;
      try {
        if (state.watermarkBitmap) {
          wmBitmap = await createImageBitmap(state.watermarkBitmap);
        }
        if (this.renderWorker === worker && this.renderWorkerReady) {
          worker.postMessage(
            { type: 'asset', kind: 'watermark', bitmap: wmBitmap },
            wmBitmap ? [wmBitmap] : []
          );
          wmBitmap = null;
          this.syncedWmVersion = state.watermarkVersion;
        }
      } catch {
        // Ignore
      } finally {
        if (wmBitmap) {
          try {
            wmBitmap.close();
          } catch {}
        }
      }
    }
  }

  /**
   * Snapshot active video frames into zero-copy Transferable ImageBitmaps and offload compositing.
   * @param {number} timestamp
   */
  async #dispatchWorkerFrame(timestamp) {
    const worker = this.renderWorker;
    if (!worker || !this.renderWorkerReady) {
      this.renderWorkerBusy = false;
      return;
    }

    /** @type {ImageBitmap | null} */
    let screenBitmap = null;
    /** @type {ImageBitmap | null} */
    let webcamBitmap = null;

    try {
      const state = this.store.getState();
      if (
        this.syncedBgVersion !== state.customImageVersion ||
        this.syncedWmVersion !== state.watermarkVersion
      ) {
        await this.#syncWorkerAssets();
      }

      const activeVideo =
        this.screenVideoEl &&
        this.screenVideoEl.readyState >= 2 &&
        this.screenVideoEl.videoWidth > 0
          ? this.screenVideoEl
          : this.importedVideoEl &&
              this.importedVideoEl.readyState >= 2 &&
              this.importedVideoEl.videoWidth > 0
            ? this.importedVideoEl
            : null;

      if (activeVideo) {
        screenBitmap = await createImageBitmap(activeVideo);
      }

      if (
        state.webcam.enabled &&
        this.webcamVideoEl &&
        this.webcamVideoEl.readyState >= 2 &&
        this.webcamVideoEl.videoWidth > 0
      ) {
        webcamBitmap = await createImageBitmap(this.webcamVideoEl);
      }

      if (this.renderWorker !== worker || !this.renderWorkerReady || this.renderWorkerFailed) {
        return;
      }

      const zoomAnimating = this.zoomController.step(timestamp);
      this.dirty = zoomAnimating;

      const requestId = ++this.renderRequestSeq;
      /** @type {Transferable[]} */
      const transferList = [];
      if (screenBitmap) transferList.push(screenBitmap);
      if (webcamBitmap) transferList.push(webcamBitmap);

      worker.postMessage(
        {
          type: 'render',
          requestId,
          width: this.canvas.width,
          height: this.canvas.height,
          stateSnapshot: {
            background: { ...state.background },
            mockup: { ...state.mockup },
            webcam: { ...state.webcam },
            watermark: { ...state.watermark },
            customImageVersion: state.customImageVersion,
          },
          zoomState: {
            scale: this.zoomController.scale,
            focusX: this.zoomController.focusX,
            focusY: this.zoomController.focusY,
          },
          screenBitmap,
          webcamBitmap,
        },
        transferList
      );
      screenBitmap = null;
      webcamBitmap = null;
    } catch {
      this.renderWorkerBusy = false;
    } finally {
      if (screenBitmap) {
        try {
          screenBitmap.close();
        } catch {}
      }
      if (webcamBitmap) {
        try {
          webcamBitmap.close();
        } catch {}
      }
    }
  }

  #stopOffscreenRenderWorker() {
    this.renderWorkerReady = false;
    this.renderWorkerBusy = false;
    this.syncedPlaceholder = false;
    this.syncedBgVersion = -1;
    this.syncedWmVersion = -1;
    if (this.renderWorker) {
      try {
        this.renderWorker.postMessage({ type: 'dispose' });
      } catch {
        // Ignore
      }
      this.renderWorker.terminate();
      this.renderWorker = null;
    }
  }

  /**
   * Start lightweight idle preview loop (uses rAF only when tab is visible).
   * Ignored while the anti-throttled recording worker is active.
   */
  startPreviewLoop() {
    if (this.tickerWorker) return;
    this.stopPreviewLoop();
    this.renderFrame();

    const tick = (ts) => {
      if (this.tickerWorker) return;
      if (
        !document.hidden &&
        (this.dirty ||
          this.screenVideoEl ||
          this.importedVideoEl ||
          this.webcamVideoEl ||
          this.zoomController.isAnimating())
      ) {
        this.renderFrame(ts);
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  /**
   * Stop the idle rAF preview loop.
   */
  stopPreviewLoop() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * Start the dedicated Web Worker frame ticker for anti-throttled recording.
   * Stops idle rAF preview so recording frames are strictly worker-driven.
   * @param {number} fps
   */
  startRecordingTicker(fps) {
    this.stopPreviewLoop();
    this.stopRecordingTicker();
    this.#startOffscreenRenderWorker();

    const worker = new Worker(
      new URL('../workers/compositor-ticker.worker.js', import.meta.url),
      { type: 'module' }
    );

    worker.addEventListener('message', (event) => {
      if (event.data?.type === 'tick') {
        this.renderFrame(event.data.timestamp);
      }
    });

    this.tickerWorker = worker;
    this.#renderFrameSync();
    worker.postMessage({ type: 'start', fps });
  }

  /**
   * Pause the recording ticker worker without destroying it.
   */
  pauseRecordingTicker() {
    this.tickerWorker?.postMessage({ type: 'pause' });
  }

  /**
   * Resume the paused recording ticker worker.
   */
  resumeRecordingTicker() {
    this.tickerWorker?.postMessage({ type: 'resume' });
  }

  /**
   * Stop and terminate the recording ticker Web Worker.
   */
  stopRecordingTicker() {
    if (this.tickerWorker) {
      try {
        this.tickerWorker.postMessage({ type: 'stop' });
      } catch {
        // Ignore postMessage errors if worker already closing
      }
      this.tickerWorker.terminate();
      this.tickerWorker = null;
    }
    this.#stopOffscreenRenderWorker();
  }

  /**
   * Clean up subscriptions, ticker worker, offscreen canvases, and preview loops.
   */
  dispose() {
    this.stopRecordingTicker();
    this.stopPreviewLoop();
    this.unsubscribeZoom();
    this.unsubscribe();
    this.screenVideoEl = null;
    this.importedVideoEl = null;
    this.webcamVideoEl = null;
    this.backgroundLayer.dispose();
    this.placeholderCanvas.width = 0;
    this.placeholderCanvas.height = 0;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
