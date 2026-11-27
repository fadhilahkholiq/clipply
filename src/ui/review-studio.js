/**
 * @fileoverview Review Studio UI with non-destructive In/Out trim timeline,
 * middle Cut Segments, Zoom Keyframe track with preview-click aiming, playback/export
 * speed control, 1-click PNG snapshot, and cancellable export progress modal.
 * Strictly avoids innerHTML; uses safe DOM creation and textContent.
 */

import {
  buildKeptIntervals,
  computeClampedZoomDrawRect,
  evaluatePostTransform,
} from '../compositor/post-transform.js';
import {
  GIF_SIZE_TARGET_BYTES,
  chooseBestGifUnderSize,
  estimateExportSize,
  estimateGifBudget,
} from '../export/export-manager.js';
import { getCanvasDimensions } from '../state/presets.js';
import { createSvgIcon, el } from './dom.js';

const MIN_TRIM_SPAN_SEC = 0.25;
const MIN_CUT_SPAN_SEC = 0.25;
const MIN_ZOOM_SPAN_SEC = 0.4;
const SPEED_OPTIONS = Object.freeze([1, 1.25, 1.5, 2]);

/**
 * Clamp a number within [min, max].
 * @param {number} val
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(val, min, max) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

/**
 * Format seconds as MM:SS.d (tenths of a second).
 * @param {number} sec
 * @returns {string}
 */
function formatTimeSec(sec) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

/**
 * Format bytes cleanly.
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Update custom slider filled-track CSS variable (`--range-progress`).
 * @param {HTMLInputElement} input
 * @param {number} val
 */
function syncSliderProgress(input, val) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--range-progress', `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
}

export class ReviewStudio {
  /**
   * @param {Object} params
   * @param {import('../state/store.js').Store} params.store
   * @param {import('../compositor/compositor-engine.js').CompositorEngine} [params.compositor]
   * @param {import('./toast.js').ToastManager} params.toast
   * @param {(opts: {
   *   format: 'webm' | 'mp4' | 'gif',
   *   trimStart: number,
   *   trimEnd: number,
   *   cutSegments: import('../compositor/post-transform.js').CutSegment[],
   *   zoomKeyframes: import('../compositor/post-transform.js').ZoomKeyframe[],
   *   speed: number,
   *   gifFps: number,
   *   gifWidth: number
   * }) => void} params.onStartExport
   * @param {() => void} params.onCancelExport
   * @param {() => void} params.onDiscard
   */
  constructor({ store, compositor, toast, onStartExport, onCancelExport, onDiscard }) {
    this.store = store;
    this.compositor = compositor ?? null;
    this.toast = toast;
    this.onStartExport = onStartExport;
    this.onCancelExport = onCancelExport;
    this.onDiscard = onDiscard;
    this.isWrappedImport = false;

    this.totalDurationSec = 1;
    this.trimStart = 0;
    this.trimEnd = 1;
    this.currentTimeSec = 0;

    /** @type {import('../compositor/post-transform.js').CutSegment[]} */
    this.cutSegments = [];
    /** @type {import('../compositor/post-transform.js').ZoomKeyframe[]} */
    this.zoomKeyframes = [];
    /** @type {string | null} */
    this.selectedCutId = null;
    /** @type {string | null} */
    this.selectedZoomId = null;
    this.playbackSpeed = 1;
    this.nextSegmentCounter = 1;

    /** @type {'webm' | 'mp4' | 'gif'} */
    this.selectedFormat = 'mp4';
    this.gifFps = 15;
    this.gifWidth = 960;

    /** @type {string} */
    this.activeSessionId = '';
    /**
     * @type {{
     *   kind: 'in' | 'out' | 'playhead' | 'cut' | 'zoom',
     *   id?: string,
     *   edge?: 'start' | 'end' | 'body',
     *   pointerOffsetSec?: number,
     *   origSpanSec?: number
     * } | null}
     */
    this.dragState = null;

    /** @type {Map<string, HTMLButtonElement>} */
    this.formatBtns = new Map();
    /** @type {Map<number, HTMLButtonElement>} */
    this.speedBtns = new Map();
    /** @type {Map<number, HTMLButtonElement>} */
    this.gifFpsBtns = new Map();
    /** @type {Map<number, HTMLButtonElement>} */
    this.gifWidthBtns = new Map();
    /** @type {Set<string>} */
    this.pendingSnapshotUrls = new Set();
    /** @type {number | null} */
    this.playbackRafId = null;

    this.root = this.#buildDom();
    this.#bindTimelineEvents();
    this.#syncUi(this.store.getState());
    this.unsubscribe = this.store.subscribe((nextState) => this.#syncUi(nextState));
  }

  /**
   * @returns {HTMLElement}
   */
  getElement() {
    return this.root;
  }

  #buildDom() {
    this.previewCanvas = el('canvas', {
      className: 'clipply-preview-canvas',
      style: { display: 'none', cursor: 'pointer' },
      'aria-label': 'Review studio zoomed preview canvas',
      onClick: (event) => this.#handlePreviewClick(event, this.previewCanvas, true),
    });
    this.previewCtx = this.previewCanvas.getContext('2d', { alpha: false });

    this.videoEl = el('video', {
      playsInline: true,
      preload: 'auto',
      className: 'clipply-preview-canvas',
      onClick: (event) => this.#handlePreviewClick(event, this.videoEl, false),
      onLoadedmetadata: () => {
        const dur = this.videoEl.duration;
        if (Number.isFinite(dur) && dur > 0) {
          this.totalDurationSec = dur;
          if (this.trimEnd <= 0 || this.trimEnd > dur || Math.abs(this.trimEnd - 1) < 0.01) {
            this.trimEnd = dur;
          }
          this.trimStart = Math.min(this.trimStart, Math.max(0, this.trimEnd - MIN_TRIM_SPAN_SEC));
          this.videoEl.playbackRate = this.playbackSpeed;
          this.#renderTimeline();
          this.#renderExportOptions();
        }
      },
      onLoadeddata: () => {
        if (this.zoomKeyframes.length > 0 || this.isWrappedImport) {
          this.#renderPreviewCanvas();
        }
      },
      onSeeked: () => {
        if (this.zoomKeyframes.length > 0 || this.isWrappedImport) {
          this.#renderPreviewCanvas();
        }
      },
      onTimeupdate: () => {
        if (this.dragState) return;
        this.#handlePlaybackTimeSync();
      },
      onPlay: () => {
        this.videoEl.playbackRate = this.playbackSpeed;
        const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
        const firstStart = kept.intervals[0]?.start ?? this.trimStart;
        if (this.videoEl.currentTime < firstStart || this.videoEl.currentTime >= this.trimEnd) {
          this.videoEl.currentTime = firstStart;
        }
        this.playPauseBtn.textContent = 'Pause';
        this.#startPlaybackLoop();
      },
      onPause: () => {
        this.playPauseBtn.textContent = 'Play Loop';
        this.#stopPlaybackLoop();
        if (this.zoomKeyframes.length > 0 || this.isWrappedImport) {
          this.#renderPreviewCanvas();
        }
      },
    });

    this.focusHintBadge = el('div', {
      textContent: 'Click frame to set zoom focus',
      style: {
        position: 'absolute',
        top: '12px',
        left: '50%',
        transform: 'translateX(-50%)',
        padding: '4px 10px',
        borderRadius: 'var(--radius-full)',
        backgroundColor: 'rgba(27, 25, 56, 0.86)',
        color: 'var(--color-on-primary)',
        fontSize: '11px',
        fontWeight: '500',
        pointerEvents: 'none',
        display: 'none',
        zIndex: '5',
      },
    });

    const videoStage = el(
      'div',
      { className: 'clipply-stage-surface', style: { position: 'relative' } },
      this.videoEl,
      this.previewCanvas,
      this.focusHintBadge
    );

    // Timeline Toolbar Controls
    this.playPauseBtn = el('button', {
      type: 'button',
      className: 'btn-primary-dark',
      textContent: 'Play Loop',
      style: { padding: '8px 14px', fontSize: 'var(--text-micro)' },
      onClick: () => this.#togglePlayPause(),
    });

    this.addZoomBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn-secondary-outline',
        title: 'Add a zoom keyframe at the current playhead',
        style: { padding: '7px 11px', fontSize: 'var(--text-micro)' },
        onClick: () => this.#addZoomKeyframeAtPlayhead(),
      },
      '+ Add Zoom'
    );

    this.cutSectionBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn-secondary-outline',
        title: 'Mark a middle cut section to remove pauses or mistakes',
        style: { padding: '7px 11px', fontSize: 'var(--text-micro)' },
        onClick: () => this.#addCutSegmentAtPlayhead(),
      },
      createSvgIcon('0 0 24 24', 13, [
        'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
        'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
        'M20 4L8.12 15.88',
        'M14.47 14.48L20 20',
        'M8.12 8.12L12 12',
      ]),
      'Cut Section'
    );

    this.deleteCutBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline',
      textContent: 'Delete Cut',
      style: {
        display: 'none',
        padding: '7px 10px',
        fontSize: 'var(--text-micro)',
        borderColor: 'var(--color-primary)',
        color: 'var(--color-primary)',
      },
      onClick: () => {
        if (!this.selectedCutId) return;
        this.cutSegments = this.cutSegments.filter((c) => c.id !== this.selectedCutId);
        this.selectedCutId = null;
        this.#renderTimeline();
        this.#renderExportOptions();
      },
    });

    // Segmented Speed Control (1x, 1.25x, 1.5x, 2x)
    const speedTrack = el('div', {
      className: 'clipply-segmented',
      role: 'group',
      'aria-label': 'Playback and export speed',
    });
    for (const spd of SPEED_OPTIONS) {
      const btn = el('button', {
        type: 'button',
        className: 'clipply-seg-btn',
        textContent: `${spd}×`,
        onClick: () => {
          this.playbackSpeed = spd;
          this.videoEl.playbackRate = spd;
          this.#renderSpeedButtons();
          this.#renderTimeline();
          this.#renderExportOptions();
        },
      });
      this.speedBtns.set(spd, btn);
      speedTrack.appendChild(btn);
    }

    this.trimReadout = el('span', {
      className: 'clipply-value-pill',
      style: {
        fontSize: '12px',
        padding: '4px 8px',
      },
    });

    this.clipMetaBadge = el('span', {
      className: 'clipply-value-pill',
      style: {
        fontSize: '12px',
        padding: '4px 8px',
      },
    });

    // Main Trim & Cut Scrubber Track
    this.timelineTrack = el('div', {
      style: {
        position: 'relative',
        height: '40px',
        backgroundColor: 'var(--color-canvas-soft)',
        border: '1px solid var(--color-hairline)',
        borderRadius: 'var(--radius-md)',
        cursor: 'pointer',
        touchAction: 'none',
        userSelect: 'none',
      },
    });

    this.selectedRangeEl = el('div', {
      style: {
        position: 'absolute',
        top: '0',
        bottom: '0',
        backgroundColor: 'rgba(201, 180, 250, 0.28)',
        borderTop: '2px solid var(--color-primary)',
        borderBottom: '2px solid var(--color-primary)',
        pointerEvents: 'none',
      },
    });

    this.cutLayerEl = el('div', {
      style: {
        position: 'absolute',
        inset: '0',
      },
    });

    this.playheadEl = el('div', {
      style: {
        position: 'absolute',
        top: '-3px',
        bottom: '-3px',
        width: '2px',
        backgroundColor: 'var(--color-surface-teal-deep)',
        pointerEvents: 'none',
        zIndex: '5',
      },
    });

    const makeHandle = (label, role) =>
      el(
        'div',
        {
          role: 'slider',
          tabIndex: 0,
          'aria-label': label,
          dataset: { handle: role },
          style: {
            position: 'absolute',
            top: '2px',
            bottom: '2px',
            width: '14px',
            transform: 'translateX(-50%)',
            backgroundColor: 'var(--color-primary)',
            color: 'var(--color-on-primary)',
            borderRadius: 'var(--radius-xs)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '10px',
            fontWeight: '700',
            cursor: 'ew-resize',
            zIndex: '6',
            boxShadow: '0 2px 6px rgba(14, 12, 31, 0.25)',
          },
        },
        role === 'in' ? '‹' : '›'
      );

    this.inHandle = makeHandle('Trim start handle', 'in');
    this.outHandle = makeHandle('Trim end handle', 'out');

    this.timelineTrack.append(
      this.selectedRangeEl,
      this.cutLayerEl,
      this.playheadEl,
      this.inHandle,
      this.outHandle
    );

    // Dedicated Zoom Keyframe Track directly beneath main timeline scrubber
    this.zoomTrackPlaceholder = el('span', {
      textContent: 'Zoom Track · Click "+ Add Zoom" to spotlight an area during playback & export',
      style: {
        position: 'absolute',
        inset: '0',
        display: 'flex',
        alignItems: 'center',
        padding: '0 10px',
        fontSize: '11px',
        color: 'var(--color-ink-faint)',
        pointerEvents: 'none',
      },
    });

    this.zoomTrack = el(
      'div',
      { className: 'clipply-zoom-track', 'aria-label': 'Zoom keyframes track' },
      this.zoomTrackPlaceholder
    );

    // Selected Zoom Keyframe Inspector Row
    this.zoomScaleValueEl = el('span', { className: 'clipply-value-pill' });
    this.zoomScaleSlider = el('input', {
      type: 'range',
      className: 'clipply-range',
      min: '1.25',
      max: '2.5',
      step: '0.05',
      style: { width: '120px' },
      onInput: (e) => {
        const val = Number(/** @type {HTMLInputElement} */ (e.target).value);
        syncSliderProgress(this.zoomScaleSlider, val);
        const kf = this.zoomKeyframes.find((z) => z.id === this.selectedZoomId);
        if (kf) {
          kf.scale = clamp(val, 1.25, 2.5);
          this.#renderZoomInspector();
          this.#renderTimeline();
          this.#renderPreviewCanvas();
        }
      },
    });

    this.zoomFocusLabel = el('span', {
      className: 'clipply-value-pill',
      style: { fontSize: '11px' },
    });

    const deleteZoomBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline',
      textContent: 'Delete Zoom',
      style: { padding: '5px 10px', fontSize: '11px' },
      onClick: () => {
        if (!this.selectedZoomId) return;
        this.zoomKeyframes = this.zoomKeyframes.filter((z) => z.id !== this.selectedZoomId);
        this.selectedZoomId = null;
        this.#syncCanvasVideoVisibility();
        this.#renderTimeline();
        this.#renderZoomInspector();
      },
    });

    this.zoomInspectorBar = el(
      'div',
      {
        className: 'flex items-center justify-between gap-3 flex-wrap px-3 py-2',
        style: {
          display: 'none',
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      el(
        'div',
        { className: 'flex items-center gap-2.5 flex-wrap' },
        el('span', { className: 'clipply-field-label', textContent: 'Zoom Scale' }),
        this.zoomScaleSlider,
        this.zoomScaleValueEl,
        this.zoomFocusLabel
      ),
      deleteZoomBtn
    );

    const savePngBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn-secondary-outline',
        title: 'Save current scrubbed frame as a crisp PNG image',
        style: { padding: '7px 12px', fontSize: 'var(--text-micro)' },
        onClick: () => this.#handleSavePng(),
      },
      createSvgIcon('0 0 24 24', 13, [
        'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z',
        'M12 13a4 4 0 1 0 0-0.01',
      ]),
      'Save PNG'
    );

    const resetTrimBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline',
      textContent: 'Reset Edits',
      style: { padding: '7px 12px', fontSize: 'var(--text-micro)' },
      onClick: () => {
        this.trimStart = 0;
        this.trimEnd = this.totalDurationSec;
        this.cutSegments = [];
        this.zoomKeyframes = [];
        this.selectedCutId = null;
        this.selectedZoomId = null;
        this.playbackSpeed = 1;
        this.videoEl.playbackRate = 1;
        this.videoEl.currentTime = 0;
        this.currentTimeSec = 0;
        this.#syncCanvasVideoVisibility();
        this.#renderSpeedButtons();
        this.#renderTimeline();
        this.#renderZoomInspector();
        this.#renderExportOptions();
      },
    });

    const timelineCard = el(
      'div',
      {
        className: 'flex flex-col gap-2.5 p-3.5',
        style: {
          backgroundColor: 'var(--color-canvas)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: '0 4px 14px rgba(14, 12, 31, 0.04)',
        },
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-2.5 flex-wrap' },
        el(
          'div',
          { className: 'flex items-center gap-2 flex-wrap' },
          this.playPauseBtn,
          this.addZoomBtn,
          this.cutSectionBtn,
          this.deleteCutBtn,
          speedTrack,
          this.trimReadout
        ),
        el(
          'div',
          { className: 'flex items-center gap-2 flex-wrap' },
          this.clipMetaBadge,
          savePngBtn,
          resetTrimBtn
        )
      ),
      this.timelineTrack,
      this.zoomTrack,
      this.zoomInspectorBar
    );

    // Export Options Bar (clean recessed segmented studio bar)
    const formatGroup = el('div', { className: 'clipply-segmented' });
    for (const fmt of [
      { id: 'mp4', label: 'MP4 (H.264)' },
      { id: 'gif', label: 'GIF (WASM)' },
      { id: 'webm', label: 'WebM (Direct)' },
    ]) {
      const btn = el('button', {
        type: 'button',
        className: 'clipply-seg-btn',
        textContent: fmt.label,
        onClick: () => {
          this.selectedFormat = /** @type {'webm' | 'mp4' | 'gif'} */ (fmt.id);
          this.#renderExportOptions();
        },
      });
      this.formatBtns.set(fmt.id, btn);
      formatGroup.appendChild(btn);
    }

    const gifFpsGroup = el('div', { className: 'clipply-segmented' });
    for (const fps of [10, 15, 20]) {
      const btn = el('button', {
        type: 'button',
        className: 'clipply-seg-btn',
        textContent: `${fps} fps`,
        onClick: () => {
          this.gifFps = fps;
          this.#renderExportOptions();
        },
      });
      this.gifFpsBtns.set(fps, btn);
      gifFpsGroup.appendChild(btn);
    }

    const gifWidthGroup = el('div', { className: 'clipply-segmented' });
    for (const w of [720, 960, 1280]) {
      const btn = el('button', {
        type: 'button',
        className: 'clipply-seg-btn',
        textContent: `${w}px`,
        onClick: () => {
          this.gifWidth = w;
          this.#renderExportOptions();
        },
      });
      this.gifWidthBtns.set(w, btn);
      gifWidthGroup.appendChild(btn);
    }

    this.gifOptionsRow = el(
      'div',
      { className: 'flex items-center gap-2 flex-wrap' },
      el('span', {
        textContent: 'GIF:',
        style: { fontSize: '12px', fontWeight: '500', color: 'var(--color-ink-mute)' },
      }),
      gifFpsGroup,
      gifWidthGroup
    );

    this.formatNote = el('div', {
      style: {
        fontSize: '12px',
        color: 'var(--color-ink-mute)',
      },
    });

    // Export Platform Presets + Live Size Estimator
    this.estSizePill = el('span', {
      className: 'clipply-value-pill',
      style: { fontSize: '12px', padding: '4px 8px' },
    });

    this.fitGifBtn = el('button', {
      type: 'button',
      className: 'pill-tab',
      textContent: 'Fit under 10 MB',
      style: {
        display: 'none',
        padding: '5px 10px',
        fontSize: '11px',
        borderColor: 'var(--color-primary)',
        color: 'var(--color-primary)',
        fontWeight: '600',
      },
      onClick: () => this.#fitGifUnder10Mb(),
    });

    const presetDefs = [
      {
        id: 'github-gif',
        label: 'GitHub README / Docs (GIF < 10 MB)',
        onApply: () => this.#applyGitHubGifPreset(),
      },
      {
        id: 'x-linkedin',
        label: 'X / LinkedIn (16:9 MP4 · 1080p)',
        onApply: () => {
          this.selectedFormat = 'mp4';
          this.store.setState({ aspectRatio: '16:9', resolution: '1080p' });
          this.#renderExportOptions();
          this.toast.show('Applied X / LinkedIn preset (16:9 MP4 · 1080p).', { tone: 'info' });
        },
      },
      {
        id: 'shorts-reels',
        label: 'Shorts / Reels (9:16 MP4 · 1080×1920)',
        onApply: () => {
          this.selectedFormat = 'mp4';
          this.store.setState({ aspectRatio: '9:16', resolution: '1080p' });
          this.#renderExportOptions();
          this.toast.show('Applied Shorts / Reels preset (9:16 MP4 · 1080×1920).', { tone: 'info' });
        },
      },
    ];

    const presetsRow = el(
      'div',
      { className: 'flex items-center gap-1.5 flex-wrap' },
      el('span', {
        textContent: 'Presets:',
        style: { fontSize: '11px', fontWeight: '600', color: 'var(--color-ink-mute)', textTransform: 'uppercase', letterSpacing: '0.03em' },
      }),
      ...presetDefs.map((p) =>
        el('button', {
          type: 'button',
          className: 'pill-tab',
          textContent: p.label,
          style: { padding: '5px 10px', fontSize: '11px' },
          onClick: p.onApply,
        })
      )
    );

    this.discardBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline',
      textContent: 'New Recording / Discard',
      onClick: () => {
        this.videoEl.pause();
        this.onDiscard();
      },
    });

    this.exportBtn = el('button', {
      type: 'button',
      className: 'btn-primary-dark',
      textContent: 'Export Video',
      onClick: () => {
        this.videoEl.pause();
        this.onStartExport({
          format: this.selectedFormat,
          trimStart: this.trimStart,
          trimEnd: this.trimEnd,
          cutSegments: this.cutSegments.map((c) => ({ ...c })),
          zoomKeyframes: this.zoomKeyframes.map((z) => ({ ...z })),
          speed: this.playbackSpeed,
          gifFps: this.gifFps,
          gifWidth: this.gifWidth,
        });
      },
    });

    const exportBand = el(
      'div',
      { className: 'clipply-review-bar' },
      el(
        'div',
        { className: 'flex flex-col gap-2' },
        presetsRow,
        el(
          'div',
          { className: 'flex items-center gap-2.5 flex-wrap' },
          formatGroup,
          this.gifOptionsRow,
          this.estSizePill,
          this.fitGifBtn
        ),
        this.formatNote
      ),
      el('div', { className: 'flex items-center gap-2 flex-wrap' }, this.discardBtn, this.exportBtn)
    );

    // Export Progress Modal Overlay
    this.progressTitle = el('h3', {
      textContent: 'Exporting Locally…',
      style: {
        margin: '0',
        fontSize: '16px',
        letterSpacing: '-0.02em',
        fontWeight: '600',
        color: 'var(--color-ink)',
      },
    });

    this.progressStatus = el('p', {
      textContent: 'Preparing frames…',
      style: {
        margin: '0',
        fontSize: '12px',
        color: 'var(--color-ink-mute)',
      },
    });

    this.progressFill = el('div', {
      style: {
        height: '100%',
        width: '0%',
        backgroundColor: 'var(--color-primary)',
        borderRadius: 'var(--radius-full)',
        transition: 'width 120ms linear',
      },
    });

    this.progressPercent = el('span', {
      textContent: '0%',
      className: 'clipply-value-pill',
      style: {
        fontSize: '12px',
        fontWeight: '600',
        color: 'var(--color-primary)',
      },
    });

    this.exportModal = el(
      'div',
      {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Export progress',
        style: {
          position: 'fixed',
          inset: '0',
          zIndex: '50',
          display: 'none',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(14, 12, 31, 0.56)',
          backdropFilter: 'blur(4px)',
          padding: 'var(--spacing-lg)',
        },
      },
      el(
        'div',
        {
          className: 'flex flex-col gap-4',
          style: {
            width: '100%',
            maxWidth: '420px',
            backgroundColor: 'var(--color-canvas)',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--color-hairline)',
            padding: 'var(--spacing-xl)',
            boxShadow: '0 24px 60px rgba(14, 12, 31, 0.35)',
          },
        },
        el(
          'div',
          { className: 'flex items-center justify-between gap-3' },
          this.progressTitle,
          this.progressPercent
        ),
        el(
          'div',
          {
            style: {
              width: '100%',
              height: '8px',
              backgroundColor: 'var(--color-hairline)',
              borderRadius: 'var(--radius-full)',
              overflow: 'hidden',
            },
          },
          this.progressFill
        ),
        this.progressStatus,
        el(
          'div',
          { className: 'flex justify-end' },
          el('button', {
            type: 'button',
            className: 'btn-secondary-outline',
            textContent: 'Cancel Export',
            onClick: () => this.onCancelExport(),
          })
        )
      )
    );

    this.#renderSpeedButtons();
    this.#renderExportOptions();

    return el(
      'section',
      {
        className: 'clipply-stage-pane',
        style: { display: 'none', paddingBottom: '20px' },
        'aria-label': 'Review and export studio',
      },
      videoStage,
      timelineCard,
      exportBand,
      this.exportModal
    );
  }

  #addZoomKeyframeAtPlayhead() {
    const dur = Math.max(MIN_TRIM_SPAN_SEC, this.totalDurationSec);
    const start = clamp(this.currentTimeSec, 0, Math.max(0, dur - MIN_ZOOM_SPAN_SEC));
    const end = clamp(start + 2.5, start + MIN_ZOOM_SPAN_SEC, dur);
    const id = `zoom_${this.nextSegmentCounter++}`;
    this.zoomKeyframes.push({
      id,
      start,
      end,
      scale: 1.8,
      focusX: 0.5,
      focusY: 0.5,
    });
    this.selectedZoomId = id;
    this.selectedCutId = null;
    this.#syncCanvasVideoVisibility();
    this.#renderTimeline();
    this.#renderZoomInspector();
    this.#renderPreviewCanvas();
    this.#renderExportOptions();
  }

  #addCutSegmentAtPlayhead() {
    const spanBudget = this.trimEnd - this.trimStart;
    if (spanBudget < MIN_CUT_SPAN_SEC + 0.3) {
      this.toast.show('Clip is too short to insert a middle cut.', { tone: 'warning' });
      return;
    }

    const start = clamp(
      this.currentTimeSec,
      this.trimStart + 0.05,
      Math.max(this.trimStart + 0.05, this.trimEnd - MIN_CUT_SPAN_SEC - 0.05)
    );
    const end = clamp(start + 1.5, start + MIN_CUT_SPAN_SEC, this.trimEnd - 0.05);

    const candidate = [...this.cutSegments, { id: 'probe', start, end }];
    const kept = buildKeptIntervals(this.trimStart, this.trimEnd, candidate);
    if (kept.totalDurationSec < 0.25) {
      this.toast.show('Keep at least 0.25s of un-cut video.', { tone: 'warning' });
      return;
    }

    const id = `cut_${this.nextSegmentCounter++}`;
    this.cutSegments.push({ id, start, end });
    this.selectedCutId = id;
    this.selectedZoomId = null;
    this.#renderTimeline();
    this.#renderZoomInspector();
    this.#renderExportOptions();
  }

  /**
   * Handle click on preview video or preview canvas: set focus point if a zoom keyframe is selected,
   * otherwise toggle play/pause cleanly.
   * @param {MouseEvent} event
   * @param {HTMLElement} targetEl
   * @param {boolean} isCanvas
   */
  #handlePreviewClick(event, targetEl, isCanvas) {
    const kf = this.selectedZoomId
      ? this.zoomKeyframes.find((z) => z.id === this.selectedZoomId)
      : null;
    if (!kf) {
      this.#togglePlayPause();
      return;
    }

    const rect = targetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const rx = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const ry = clamp((event.clientY - rect.top) / rect.height, 0, 1);

    if (isCanvas && this.previewCanvas.width > 0 && this.previewCanvas.height > 0) {
      const tf = evaluatePostTransform(this.videoEl.currentTime, this.zoomKeyframes);
      const drawRect = computeClampedZoomDrawRect(
        this.previewCanvas.width,
        this.previewCanvas.height,
        tf.scale,
        tf.focusX,
        tf.focusY
      );
      kf.focusX = clamp((rx * this.previewCanvas.width - drawRect.drawX) / drawRect.drawW, 0, 1);
      kf.focusY = clamp((ry * this.previewCanvas.height - drawRect.drawY) / drawRect.drawH, 0, 1);
    } else {
      kf.focusX = rx;
      kf.focusY = ry;
    }

    if (this.videoEl.currentTime < kf.start || this.videoEl.currentTime > kf.end) {
      const targetTime = clamp((kf.start + kf.end) / 2, kf.start, kf.end);
      this.currentTimeSec = targetTime;
      this.videoEl.currentTime = targetTime;
    }

    this.#renderZoomInspector();
    this.#renderPreviewCanvas();
  }

  #syncCanvasVideoVisibility() {
    const useCanvas = this.zoomKeyframes.length > 0 || this.isWrappedImport;
    this.previewCanvas.style.display = useCanvas ? 'block' : 'none';
    if (useCanvas) {
      this.videoEl.style.position = 'absolute';
      this.videoEl.style.width = '1px';
      this.videoEl.style.height = '1px';
      this.videoEl.style.opacity = '0';
      this.videoEl.style.pointerEvents = 'none';
    } else {
      this.videoEl.style.position = '';
      this.videoEl.style.width = '';
      this.videoEl.style.height = '';
      this.videoEl.style.opacity = '';
      this.videoEl.style.pointerEvents = '';
    }
    this.#renderZoomInspector();
  }

  #renderPreviewCanvas() {
    const useCanvas = this.zoomKeyframes.length > 0 || this.isWrappedImport;
    if (!this.previewCtx || !useCanvas) return;
    if (!this.videoEl || this.videoEl.readyState < 2 || this.videoEl.videoWidth <= 0) return;

    const frameSource =
      this.isWrappedImport && this.compositor
        ? this.compositor.renderSourceFrame(this.videoEl)
        : this.videoEl;
    const vw =
      frameSource instanceof HTMLCanvasElement ? frameSource.width : frameSource.videoWidth;
    const vh =
      frameSource instanceof HTMLCanvasElement ? frameSource.height : frameSource.videoHeight;
    if (vw <= 0 || vh <= 0) return;

    if (this.previewCanvas.width !== vw || this.previewCanvas.height !== vh) {
      this.previewCanvas.width = vw;
      this.previewCanvas.height = vh;
    }

    const tf = evaluatePostTransform(this.videoEl.currentTime, this.zoomKeyframes);
    const rect = computeClampedZoomDrawRect(vw, vh, tf.scale, tf.focusX, tf.focusY);

    this.previewCtx.imageSmoothingEnabled = true;
    this.previewCtx.imageSmoothingQuality = 'high';
    this.previewCtx.drawImage(frameSource, rect.drawX, rect.drawY, rect.drawW, rect.drawH);
  }

  #handlePlaybackTimeSync() {
    const t = this.videoEl.currentTime;
    if (!this.videoEl.paused) {
      const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
      const intervals = kept.intervals;

      if (intervals.length > 0) {
        const firstStart = intervals[0].start;
        const lastEnd = intervals[intervals.length - 1].end;

        if (t >= lastEnd - 0.015 || t < firstStart - 0.05) {
          this.videoEl.currentTime = firstStart;
        } else {
          for (const cut of kept.cuts) {
            if (t >= cut.start && t < cut.end - 0.015) {
              const nextSeg = intervals.find((seg) => seg.start >= cut.end - 0.02);
              this.videoEl.currentTime = nextSeg ? nextSeg.start : firstStart;
              break;
            }
          }
        }
      } else if (t >= this.trimEnd) {
        this.videoEl.currentTime = this.trimStart;
      }
    }

    this.currentTimeSec = Math.min(this.totalDurationSec, Math.max(0, this.videoEl.currentTime));
    this.#renderPlayheadOnly();
    if (this.zoomKeyframes.length > 0 || this.isWrappedImport) {
      this.#renderPreviewCanvas();
    }
  }

  #startPlaybackLoop() {
    if (this.playbackRafId !== null) return;
    const step = () => {
      if (this.videoEl.paused || !this.activeSessionId) {
        this.playbackRafId = null;
        return;
      }
      this.#handlePlaybackTimeSync();
      this.playbackRafId = window.requestAnimationFrame(step);
    };
    this.playbackRafId = window.requestAnimationFrame(step);
  }

  #stopPlaybackLoop() {
    if (this.playbackRafId !== null) {
      window.cancelAnimationFrame(this.playbackRafId);
      this.playbackRafId = null;
    }
  }

  #handleSavePng() {
    if (
      !this.videoEl ||
      this.videoEl.readyState < 2 ||
      this.videoEl.videoWidth <= 0 ||
      this.videoEl.videoHeight <= 0
    ) {
      this.toast.show('Wait for the video frame to finish loading before saving PNG.', {
        tone: 'warning',
      });
      return;
    }

    const frameSource =
      this.isWrappedImport && this.compositor
        ? this.compositor.renderSourceFrame(this.videoEl)
        : this.videoEl;
    const srcW =
      frameSource instanceof HTMLCanvasElement ? frameSource.width : frameSource.videoWidth;
    const srcH =
      frameSource instanceof HTMLCanvasElement ? frameSource.height : frameSource.videoHeight;

    const canvas = document.createElement('canvas');
    canvas.width = srcW;
    canvas.height = srcH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      this.toast.show('Could not initialize canvas for PNG snapshot.', { tone: 'error' });
      return;
    }

    if (this.zoomKeyframes.length > 0) {
      const tf = evaluatePostTransform(this.videoEl.currentTime, this.zoomKeyframes);
      const rect = computeClampedZoomDrawRect(
        canvas.width,
        canvas.height,
        tf.scale,
        tf.focusX,
        tf.focusY
      );
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frameSource, rect.drawX, rect.drawY, rect.drawW, rect.drawH);
    } else {
      ctx.drawImage(frameSource, 0, 0, canvas.width, canvas.height);
    }

    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) {
        this.toast.show('Could not encode PNG snapshot.', { tone: 'error' });
        return;
      }

      const url = URL.createObjectURL(blob);
      this.pendingSnapshotUrls.add(url);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const filename = `clipply-snapshot-${stamp}.png`;
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      window.setTimeout(() => {
        if (this.pendingSnapshotUrls.delete(url)) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore already-revoked URL
          }
        }
      }, 1000);

      this.toast.show(`Saved ${filename} locally.`, { tone: 'info' });
    }, 'image/png');
  }

  #togglePlayPause() {
    if (this.videoEl.paused) {
      const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
      const firstStart = kept.intervals[0]?.start ?? this.trimStart;
      if (this.videoEl.currentTime < firstStart || this.videoEl.currentTime >= this.trimEnd) {
        this.videoEl.currentTime = firstStart;
      }
      this.videoEl.playbackRate = this.playbackSpeed;
      void this.videoEl.play();
    } else {
      this.videoEl.pause();
    }
  }

  #bindTimelineEvents() {
    const pointerToTime = (clientX, trackEl) => {
      const rect = trackEl.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return ratio * this.totalDurationSec;
    };

    // Main timeline pointerdown (trim In/Out, cut segment drag/resize, playhead scrub)
    this.timelineTrack.addEventListener('pointerdown', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      const handleRole = target.dataset?.handle;
      const cutEdge = target.dataset?.cutEdge;
      const cutHolder = target.closest('[data-cut-id]');
      const cutId = cutHolder ? /** @type {HTMLElement} */ (cutHolder).dataset.cutId : null;
      const t = pointerToTime(event.clientX, this.timelineTrack);

      if (handleRole === 'in' || handleRole === 'out') {
        this.dragState = { kind: handleRole };
      } else if (cutId) {
        const cut = this.cutSegments.find((c) => c.id === cutId);
        if (cut) {
          this.selectedCutId = cutId;
          this.selectedZoomId = null;
          this.dragState = {
            kind: 'cut',
            id: cutId,
            edge: cutEdge === 'start' || cutEdge === 'end' ? cutEdge : 'body',
            pointerOffsetSec: t - cut.start,
            origSpanSec: cut.end - cut.start,
          };
          this.#renderTimeline();
          this.#renderZoomInspector();
        }
      } else {
        this.selectedCutId = null;
        this.dragState = { kind: 'playhead' };
        this.currentTimeSec = clamp(t, this.trimStart, this.trimEnd);
        this.videoEl.currentTime = this.currentTimeSec;
        this.#renderTimeline();
      }
      this.timelineTrack.setPointerCapture(event.pointerId);
    });

    this.timelineTrack.addEventListener('pointermove', (event) => {
      if (!this.dragState) return;
      const t = pointerToTime(event.clientX, this.timelineTrack);

      if (this.dragState.kind === 'in') {
        this.trimStart = Math.min(t, Math.max(0, this.trimEnd - MIN_TRIM_SPAN_SEC));
        this.currentTimeSec = this.trimStart;
        this.videoEl.currentTime = this.trimStart;
      } else if (this.dragState.kind === 'out') {
        this.trimEnd = Math.max(
          t,
          Math.min(this.totalDurationSec, this.trimStart + MIN_TRIM_SPAN_SEC)
        );
        this.currentTimeSec = this.trimEnd;
        this.videoEl.currentTime = this.trimEnd;
      } else if (this.dragState.kind === 'cut' && this.dragState.id) {
        const cut = this.cutSegments.find((c) => c.id === this.dragState?.id);
        if (cut) {
          const prevStart = cut.start;
          const prevEnd = cut.end;
          if (this.dragState.edge === 'start') {
            cut.start = clamp(t, this.trimStart, cut.end - MIN_CUT_SPAN_SEC);
          } else if (this.dragState.edge === 'end') {
            cut.end = clamp(t, cut.start + MIN_CUT_SPAN_SEC, this.trimEnd);
          } else {
            const span = this.dragState.origSpanSec || MIN_CUT_SPAN_SEC;
            const nextStart = clamp(
              t - (this.dragState.pointerOffsetSec || 0),
              this.trimStart,
              Math.max(this.trimStart, this.trimEnd - span)
            );
            cut.start = nextStart;
            cut.end = Math.min(this.trimEnd, nextStart + span);
          }
          const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
          if (kept.totalDurationSec < 0.25) {
            cut.start = prevStart;
            cut.end = prevEnd;
          }
        }
      } else if (this.dragState.kind === 'playhead') {
        this.currentTimeSec = clamp(t, this.trimStart, this.trimEnd);
        this.videoEl.currentTime = this.currentTimeSec;
      }

      this.#renderTimeline();
      this.#renderExportOptions();
    });

    const endMainDrag = (event) => {
      if (!this.dragState || this.dragState.kind === 'zoom') return;
      this.dragState = null;
      if (this.timelineTrack.hasPointerCapture(event.pointerId)) {
        this.timelineTrack.releasePointerCapture(event.pointerId);
      }
    };
    this.timelineTrack.addEventListener('pointerup', endMainDrag);
    this.timelineTrack.addEventListener('pointercancel', endMainDrag);

    // Zoom track pointerdown (select, resize edges, drag body)
    this.zoomTrack.addEventListener('pointerdown', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      const zoomHolder = target.closest('[data-zoom-id]');
      const zoomId = zoomHolder ? /** @type {HTMLElement} */ (zoomHolder).dataset.zoomId : null;
      const zoomEdge = target.dataset?.zoomEdge;
      const t = pointerToTime(event.clientX, this.zoomTrack);

      if (!zoomId) {
        this.selectedZoomId = null;
        this.#renderTimeline();
        this.#renderZoomInspector();
        return;
      }

      const kf = this.zoomKeyframes.find((z) => z.id === zoomId);
      if (!kf) return;

      this.selectedZoomId = zoomId;
      this.selectedCutId = null;
      this.dragState = {
        kind: 'zoom',
        id: zoomId,
        edge: zoomEdge === 'start' || zoomEdge === 'end' ? zoomEdge : 'body',
        pointerOffsetSec: t - kf.start,
        origSpanSec: kf.end - kf.start,
      };

      if (this.currentTimeSec < kf.start || this.currentTimeSec > kf.end) {
        const previewAt = clamp((kf.start + kf.end) / 2, kf.start, kf.end);
        this.currentTimeSec = previewAt;
        this.videoEl.currentTime = previewAt;
      }

      this.#renderTimeline();
      this.#renderZoomInspector();
      this.#renderPreviewCanvas();
      this.zoomTrack.setPointerCapture(event.pointerId);
    });

    this.zoomTrack.addEventListener('pointermove', (event) => {
      if (!this.dragState || this.dragState.kind !== 'zoom' || !this.dragState.id) return;
      const kf = this.zoomKeyframes.find((z) => z.id === this.dragState?.id);
      if (!kf) return;

      const t = pointerToTime(event.clientX, this.zoomTrack);
      if (this.dragState.edge === 'start') {
        kf.start = clamp(t, 0, Math.max(0, kf.end - MIN_ZOOM_SPAN_SEC));
      } else if (this.dragState.edge === 'end') {
        kf.end = clamp(t, Math.min(this.totalDurationSec, kf.start + MIN_ZOOM_SPAN_SEC), this.totalDurationSec);
      } else {
        const span = this.dragState.origSpanSec || MIN_ZOOM_SPAN_SEC;
        const nextStart = clamp(
          t - (this.dragState.pointerOffsetSec || 0),
          0,
          Math.max(0, this.totalDurationSec - span)
        );
        kf.start = nextStart;
        kf.end = Math.min(this.totalDurationSec, nextStart + span);
      }

      this.#renderTimeline();
      this.#renderPreviewCanvas();
    });

    const endZoomDrag = (event) => {
      if (!this.dragState || this.dragState.kind !== 'zoom') return;
      this.dragState = null;
      if (this.zoomTrack.hasPointerCapture(event.pointerId)) {
        this.zoomTrack.releasePointerCapture(event.pointerId);
      }
    };
    this.zoomTrack.addEventListener('pointerup', endZoomDrag);
    this.zoomTrack.addEventListener('pointercancel', endZoomDrag);
  }

  #renderSpeedButtons() {
    for (const [spd, btn] of this.speedBtns.entries()) {
      const active = this.playbackSpeed === spd;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  #renderZoomInspector() {
    const kf = this.selectedZoomId
      ? this.zoomKeyframes.find((z) => z.id === this.selectedZoomId)
      : null;
    this.zoomInspectorBar.style.display = kf ? 'flex' : 'none';
    this.focusHintBadge.style.display = kf ? 'block' : 'none';
    this.previewCanvas.style.cursor = kf ? 'crosshair' : 'pointer';
    this.videoEl.style.cursor = kf ? 'crosshair' : 'pointer';

    if (!kf) return;
    this.zoomScaleSlider.value = String(kf.scale);
    syncSliderProgress(this.zoomScaleSlider, kf.scale);
    this.zoomScaleValueEl.textContent = `${kf.scale.toFixed(2)}×`;
    this.zoomFocusLabel.textContent = `Focus ${Math.round(kf.focusX * 100)}% × ${Math.round(
      kf.focusY * 100
    )}%`;
  }

  #renderPlayheadOnly() {
    const dur = Math.max(0.25, this.totalDurationSec);
    const playPct = (Math.min(dur, Math.max(0, this.currentTimeSec)) / dur) * 100;
    this.playheadEl.style.left = `${playPct}%`;
  }

  #renderTimeline() {
    const dur = Math.max(0.25, this.totalDurationSec);
    const startPct = (this.trimStart / dur) * 100;
    const endPct = (this.trimEnd / dur) * 100;

    this.inHandle.style.left = `${startPct}%`;
    this.outHandle.style.left = `${endPct}%`;
    this.selectedRangeEl.style.left = `${startPct}%`;
    this.selectedRangeEl.style.width = `${Math.max(0, endPct - startPct)}%`;
    this.#renderPlayheadOnly();

    // Render Cut Segments inside timeline
    const cutNodes = this.cutSegments.map((cut) => {
      const leftPct = (clamp(cut.start, 0, dur) / dur) * 100;
      const rightPct = (clamp(cut.end, 0, dur) / dur) * 100;
      const isSelected = cut.id === this.selectedCutId;
      return el(
        'div',
        {
          className: `clipply-cut-segment${isSelected ? ' is-selected' : ''}`,
          dataset: { cutId: cut.id },
          title: `Cut ${formatTimeSec(cut.start)} – ${formatTimeSec(cut.end)}`,
          style: {
            left: `${leftPct}%`,
            width: `${Math.max(1.2, rightPct - leftPct)}%`,
          },
        },
        el('span', { className: 'clipply-seg-edge clipply-seg-edge-left', dataset: { cutEdge: 'start' } }),
        el('span', {
          textContent: 'Cut',
          style: {
            fontSize: '10px',
            fontWeight: '600',
            color: 'var(--color-ink)',
            pointerEvents: 'none',
          },
        }),
        el('span', { className: 'clipply-seg-edge clipply-seg-edge-right', dataset: { cutEdge: 'end' } })
      );
    });
    this.cutLayerEl.replaceChildren(...cutNodes);
    this.deleteCutBtn.style.display = this.selectedCutId ? 'inline-flex' : 'none';

    // Render Zoom Track segments
    this.zoomTrackPlaceholder.style.display = this.zoomKeyframes.length === 0 ? 'flex' : 'none';
    const zoomNodes = this.zoomKeyframes.map((kf) => {
      const leftPct = (clamp(kf.start, 0, dur) / dur) * 100;
      const rightPct = (clamp(kf.end, 0, dur) / dur) * 100;
      const isSelected = kf.id === this.selectedZoomId;
      return el(
        'div',
        {
          className: `clipply-zoom-segment${isSelected ? ' is-selected' : ''}`,
          dataset: { zoomId: kf.id },
          title: `Zoom ${kf.scale.toFixed(2)}× (${formatTimeSec(kf.start)} – ${formatTimeSec(kf.end)})`,
          style: {
            left: `${leftPct}%`,
            width: `${Math.max(1.6, rightPct - leftPct)}%`,
          },
        },
        el('span', { className: 'clipply-seg-edge clipply-seg-edge-left', dataset: { zoomEdge: 'start' } }),
        el('span', {
          textContent: `${kf.scale.toFixed(1)}×`,
          style: { pointerEvents: 'none' },
        }),
        el('span', { className: 'clipply-seg-edge clipply-seg-edge-right', dataset: { zoomEdge: 'end' } })
      );
    });
    this.zoomTrack.replaceChildren(this.zoomTrackPlaceholder, ...zoomNodes);

    const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
    const outDuration = kept.totalDurationSec / this.playbackSpeed;
    const cutsSuffix = kept.cuts.length > 0 ? ` · ${kept.cuts.length} cut` : '';
    const speedSuffix = this.playbackSpeed !== 1 ? ` · ${this.playbackSpeed}×` : '';
    this.trimReadout.textContent = `Out ${formatTimeSec(outDuration)}${cutsSuffix}${speedSuffix}`;
  }

  #getActiveExportBaseDimensions() {
    const { aspectRatio, resolution } = this.store.getState();
    const dims = getCanvasDimensions(aspectRatio, resolution);
    if (this.isWrappedImport) {
      return dims;
    }
    return {
      width: this.videoEl.videoWidth || dims.width,
      height: this.videoEl.videoHeight || dims.height,
    };
  }

  #applyGitHubGifPreset() {
    const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
    const effectiveDur = Math.max(0.25, kept.totalDurationSec / this.playbackSpeed);
    const { width: srcW, height: srcH } = this.#getActiveExportBaseDimensions();
    const pick = chooseBestGifUnderSize({ effectiveDurationSec: effectiveDur, srcW, srcH });
    this.selectedFormat = 'gif';
    this.gifFps = pick.gifFps;
    this.gifWidth = pick.gifWidth;
    this.#renderExportOptions();
    this.toast.show(
      pick.fitsUnderLimit
        ? `GitHub Docs preset: ${pick.gifFps} fps · ${pick.gifWidth}px (est. ~${formatBytes(pick.estimatedBytes)}).`
        : `Set minimum GIF preset (${pick.gifFps} fps · ${pick.gifWidth}px). Trim or raise speed to fit < 10 MB.`,
      { tone: pick.fitsUnderLimit ? 'info' : 'warning' }
    );
  }

  #fitGifUnder10Mb() {
    const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
    const { width: srcW, height: srcH } = this.#getActiveExportBaseDimensions();
    const speedsToTry = [this.playbackSpeed, 1.25, 1.5, 2].filter(
      (s, i, arr) => s >= this.playbackSpeed && arr.indexOf(s) === i
    );

    for (const spd of speedsToTry) {
      const dur = Math.max(0.25, kept.totalDurationSec / spd);
      const pick = chooseBestGifUnderSize({ effectiveDurationSec: dur, srcW, srcH });
      if (pick.fitsUnderLimit) {
        this.selectedFormat = 'gif';
        this.gifFps = pick.gifFps;
        this.gifWidth = pick.gifWidth;
        if (spd !== this.playbackSpeed) {
          this.playbackSpeed = spd;
          this.videoEl.playbackRate = spd;
          this.#renderSpeedButtons();
          this.#renderTimeline();
        }
        this.#renderExportOptions();
        this.toast.show(
          `Adjusted to ${pick.gifFps} fps · ${pick.gifWidth}px${spd !== 1 ? ` · ${spd}×` : ''} (est. ~${formatBytes(pick.estimatedBytes)}).`,
          { tone: 'info' }
        );
        return;
      }
    }

    this.gifFps = 10;
    this.gifWidth = 720;
    this.playbackSpeed = 2;
    this.videoEl.playbackRate = 2;
    this.#renderSpeedButtons();
    this.#renderTimeline();
    this.#renderExportOptions();
    this.toast.show('Set lowest GIF preset (10 fps · 720px · 2×). Trim clip shorter to fit under 10 MB.', {
      tone: 'warning',
    });
  }

  #renderExportOptions() {
    for (const [id, btn] of this.formatBtns.entries()) {
      const active = this.selectedFormat === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    for (const [fps, btn] of this.gifFpsBtns.entries()) {
      const active = this.gifFps === fps;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    for (const [w, btn] of this.gifWidthBtns.entries()) {
      const active = this.gifWidth === w;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    this.gifOptionsRow.style.display = this.selectedFormat === 'gif' ? 'flex' : 'none';

    const kept = buildKeptIntervals(this.trimStart, this.trimEnd, this.cutSegments);
    const effectiveDur = Math.max(0.25, kept.totalDurationSec / this.playbackSpeed);
    const hasPostEdits =
      this.isWrappedImport ||
      this.trimStart > 0.05 ||
      this.trimEnd < this.totalDurationSec - 0.05 ||
      kept.cuts.length > 0 ||
      this.zoomKeyframes.length > 0 ||
      this.playbackSpeed !== 1;
    const { capabilities, resolution, fps, reviewSession } = this.store.getState();
    const { width: baseW, height: baseH } = this.#getActiveExportBaseDimensions();

    const est = estimateExportSize({
      format: this.selectedFormat,
      durationSec: effectiveDur,
      resolution,
      fps,
      gifFps: this.gifFps,
      gifWidth: this.gifWidth,
      srcW: baseW,
      srcH: baseH,
      originalBytes: reviewSession?.totalBytes || 0,
    });
    this.estSizePill.textContent = `Est. ~${formatBytes(est.estimatedBytes)} (${est.width}×${est.height})`;

    const gifTooLarge = this.selectedFormat === 'gif' && est.estimatedBytes > GIF_SIZE_TARGET_BYTES;
    this.fitGifBtn.style.display = gifTooLarge ? 'inline-flex' : 'none';

    if (this.selectedFormat === 'webm') {
      this.formatNote.textContent = this.isWrappedImport
        ? 'Direct saves your original raw file. Select MP4 or GIF to render the wrapped frame, backdrop, and zoom edits.'
        : hasPostEdits
          ? 'Direct WebM downloads the original unedited capture. Select MP4 or GIF to apply trims, cuts, zooms, and speed.'
          : 'Zero re-encoding — instant local WebM download preserving exact capture quality.';
      this.exportBtn.textContent = this.isWrappedImport ? 'Download Original' : 'Download WebM';
    } else if (this.selectedFormat === 'mp4') {
      this.formatNote.textContent = capabilities.webCodecsH264
        ? 'Off-main-thread H.264/AAC export via WebCodecs (with WASM fallback) applying framing, cuts, zooms & speed.'
        : 'WebCodecs H.264 unavailable — MP4 export will use the local WASM encoder fallback (video-only; use Direct to keep audio).';
      this.exportBtn.textContent = 'Export MP4';
    } else {
      const budget = estimateGifBudget({
        clipDurationSec: effectiveDur,
        gifFps: this.gifFps,
        width: est.width,
        height: est.height,
      });

      this.formatNote.textContent = budget.exceedsBudget
        ? `Clip exceeds safe GIF memory budget (~${Math.round(
            budget.estimatedRawBytes / (1024 * 1024)
          )} MB raw). Trim/cut to ≤ ${budget.maxSafeDurationSec.toFixed(1)}s, lower FPS, or pick 720px.`
        : `Cross-frame palette-optimized WASM GIF at ${this.gifFps} fps · ${est.width}×${est.height}.`;
      this.exportBtn.textContent = 'Export GIF';
    }
  }

  /**
   * Update the export progress modal UI.
   * @param {number} percent
   * @param {string} statusText
   */
  setExportProgress(percent, statusText) {
    const clamped = Math.min(100, Math.max(0, Math.round(percent)));
    this.progressFill.style.width = `${clamped}%`;
    this.progressPercent.textContent = `${clamped}%`;
    if (statusText) {
      this.progressStatus.textContent = statusText;
    }
  }

  /**
   * @param {import('../state/store.js').AppState} state
   */
  #syncUi(state) {
    const isReviewOrExporting =
      state.appState === 'REVIEW' || state.appState === 'EXPORTING';
    const isExporting = state.appState === 'EXPORTING';

    this.root.style.display = isReviewOrExporting ? 'flex' : 'none';
    this.exportModal.style.display = isExporting ? 'flex' : 'none';

    if (isReviewOrExporting && state.reviewSession) {
      if (this.activeSessionId !== state.reviewSession.sessionId) {
        this.activeSessionId = state.reviewSession.sessionId;
        this.isWrappedImport = Boolean(state.reviewSession.isWrappedImport);
        this.totalDurationSec = Math.max(0.25, state.reviewSession.durationMs / 1000);
        this.trimStart = 0;
        this.trimEnd = this.totalDurationSec;
        this.currentTimeSec = 0;
        this.cutSegments = [];
        this.zoomKeyframes = [];
        this.selectedCutId = null;
        this.selectedZoomId = null;
        this.playbackSpeed = 1;
        this.videoEl.src = state.reviewSession.url;
        this.videoEl.playbackRate = 1;
        this.clipMetaBadge.textContent = `${formatBytes(state.reviewSession.totalBytes)} · ${formatTimeSec(
          this.totalDurationSec
        )}`;
        this.#syncCanvasVideoVisibility();
        this.#renderSpeedButtons();
        this.#renderTimeline();
        this.#renderExportOptions();
      } else if (this.isWrappedImport) {
        this.#renderPreviewCanvas();
      }
    } else if (this.activeSessionId) {
      this.activeSessionId = '';
      this.isWrappedImport = false;
      this.#stopPlaybackLoop();
      this.cutSegments = [];
      this.zoomKeyframes = [];
      this.selectedCutId = null;
      this.selectedZoomId = null;
      this.videoEl.pause();
      this.videoEl.removeAttribute('src');
      this.videoEl.load();
      this.previewCanvas.width = 0;
      this.previewCanvas.height = 0;
      this.#syncCanvasVideoVisibility();
    }

    if (isReviewOrExporting) {
      this.#renderExportOptions();
    }
  }

  destroy() {
    this.#stopPlaybackLoop();
    this.unsubscribe();
    for (const url of this.pendingSnapshotUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked URL
      }
    }
    this.pendingSnapshotUrls.clear();
    this.videoEl.pause();
    this.videoEl.removeAttribute('src');
    this.videoEl.load();
    this.previewCanvas.width = 0;
    this.previewCanvas.height = 0;
  }
}
