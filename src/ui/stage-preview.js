/**
 * @fileoverview Designer artboard canvas preview stage with architectural dot-grid,
 * click-to-zoom interaction, capability notice banner, and Floating Studio Dock.
 * Strictly avoids innerHTML; uses safe DOM creation and textContent.
 */

import { APP_STATES } from '../state/store.js';
import { createSvgIcon, el } from './dom.js';

/**
 * Format milliseconds into MM:SS.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export class StagePreview {
  /**
   * @param {Object} params
   * @param {import('../state/store.js').Store} params.store
   * @param {import('../compositor/compositor-engine.js').CompositorEngine} params.compositor
   * @param {import('./toast.js').ToastManager} params.toast
   * @param {import('../core/audio-mixer.js').AudioMixer} [params.audioMixer]
   * @param {() => void} [params.onStartCapture]
   * @param {() => void} [params.onSelectScreen]
   * @param {() => void} [params.onReleasePreview]
   * @param {(file: File) => void} [params.onImportVideoFile]
   * @param {() => void} [params.onClearImportedVideo]
   * @param {() => void} [params.onEnterImportedReview]
   */
  constructor({
    store,
    compositor,
    toast,
    audioMixer,
    onStartCapture,
    onSelectScreen,
    onReleasePreview,
    onImportVideoFile,
    onClearImportedVideo,
    onEnterImportedReview,
  }) {
    this.store = store;
    this.compositor = compositor;
    this.toast = toast;
    this.audioMixer = audioMixer;
    this.onStartCapture = onStartCapture;
    this.onSelectScreen = onSelectScreen;
    this.onReleasePreview = onReleasePreview;
    this.onImportVideoFile = onImportVideoFile;
    this.onClearImportedVideo = onClearImportedVideo;
    this.onEnterImportedReview = onEnterImportedReview;
    /** @type {number | null} */
    this.dockMeterRafId = null;

    this.root = this.#buildDom();
    this.#bindDragAndDrop();
    this.#syncUi(this.store.getState());
    this.#syncZoomCursor(this.compositor.getZoomController().isZoomed());
    this.unsubscribe = this.store.subscribe((nextState) => this.#syncUi(nextState));
    this.unsubscribeZoom = this.compositor
      .getZoomController()
      .subscribe((zoomed) => this.#syncZoomCursor(zoomed));
  }

  /**
   * Return the stage root element.
   * @returns {HTMLElement}
   */
  getElement() {
    return this.root;
  }

  /**
   * Mount overlay elements (countdown + live recording status bar) inside the stage pane.
   * @param {...HTMLElement} overlays
   */
  attachOverlays(...overlays) {
    for (const node of overlays) {
      this.root.appendChild(node);
    }
  }

  /**
   * Build the artboard stage and floating bottom studio dock cleanly without innerHTML.
   * @returns {HTMLElement}
   */
  #buildDom() {
    this.previewCanvas = this.compositor.getCanvas();
    this.previewCanvas.className = 'clipply-preview-canvas';
    this.previewCanvas.setAttribute('aria-label', 'Live studio compositor canvas — click to zoom');
    this.previewCanvas.addEventListener('click', (event) => this.#handleCanvasClick(event));

    this.capabilityBannerTitle = el('strong', {
      style: { fontSize: '13px', color: 'var(--color-ink)', fontWeight: '600' },
    });
    this.capabilityBannerBody = el('span', {
      style: { fontSize: '12px', color: 'var(--color-ink-mute)' },
    });
    this.capabilityBanner = el(
      'div',
      {
        role: 'status',
        style: {
          display: 'none',
          flexDirection: 'column',
          gap: '2px',
          padding: '10px 14px',
          backgroundColor: 'var(--color-canvas)',
          border: '1px solid var(--color-hairline)',
          borderLeft: '3px solid var(--color-primary)',
          borderRadius: 'var(--radius-md)',
          boxShadow: '0 4px 12px rgba(14, 12, 31, 0.06)',
          maxWidth: '720px',
          margin: '0 auto',
          width: '100%',
        },
      },
      this.capabilityBannerTitle,
      this.capabilityBannerBody
    );

    this.stageSurface = el(
      'div',
      { className: 'clipply-stage-surface' },
      this.previewCanvas
    );

    // Floating Bottom Studio Dock
    this.screenActiveDot = el('span', { className: 'clipply-dock-dot', style: { display: 'none' } });
    this.dockScreenBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-icon-btn',
        title: 'Select Screen Source',
        'aria-label': 'Select screen source',
        onClick: () => {
          if (this.store.getState().hasLiveScreen) {
            this.onReleasePreview?.();
          } else {
            this.onSelectScreen?.();
          }
        },
      },
      createSvgIcon('0 0 24 24', 16, [
        'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5z',
        'M8 21h8',
        'M12 17v4',
      ]),
      this.screenActiveDot
    );

    this.dockImportInput = el('input', {
      type: 'file',
      accept: '.mp4,.webm,video/mp4,video/webm',
      style: { display: 'none' },
      onChange: (e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const file = input.files?.[0];
        input.value = '';
        if (file) {
          this.onImportVideoFile?.(file);
        }
      },
    });

    this.dockImportBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-icon-btn',
        title: 'Import Local Video (.mp4 / .webm)',
        'aria-label': 'Import local video file',
        onClick: () => {
          if (this.store.getState().hasImportedVideo) {
            this.onClearImportedVideo?.();
          } else {
            this.dockImportInput.click();
          }
        },
      },
      createSvgIcon('0 0 24 24', 16, [
        'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4',
        'M17 8l-5-5-5 5',
        'M12 3v12',
      ])
    );

    this.dockCameraBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-icon-btn',
        title: 'Toggle Camera PiP Overlay',
        'aria-label': 'Toggle camera PiP overlay',
        onClick: () => {
          const cur = this.store.getState().webcam.enabled;
          this.store.updateGroup('webcam', { enabled: !cur });
        },
      },
      createSvgIcon('0 0 24 24', 16, [
        'M23 7l-7 5 7 5V7z',
        'M1 5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V5z',
      ])
    );

    this.dockMicBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-icon-btn',
        title: 'Toggle Microphone Voiceover',
        'aria-label': 'Toggle microphone voiceover',
        onClick: () => {
          const cur = this.store.getState().audio.micEnabled;
          this.store.updateGroup('audio', { micEnabled: !cur });
        },
      },
      createSvgIcon('0 0 24 24', 16, [
        'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z',
        'M19 10v2a7 7 0 0 1-14 0v-2',
        'M12 19v4',
        'M8 23h8',
      ])
    );

    this.dockMicMeterFill = el('div', { className: 'clipply-dock-vu-fill' });
    this.dockMicMeter = el(
      'div',
      {
        className: 'clipply-dock-vu-pill',
        title: 'Live microphone input level',
        'aria-hidden': 'true',
      },
      this.dockMicMeterFill
    );

    this.dockSystemAudioBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-icon-btn',
        title: 'Toggle System / Tab Audio',
        'aria-label': 'Toggle system or tab audio',
        onClick: () => {
          const cur = this.store.getState().audio.systemEnabled;
          this.store.updateGroup('audio', { systemEnabled: !cur });
        },
      },
      createSvgIcon('0 0 24 24', 16, [
        'M11 5L6 9H2v6h4l5 4V5z',
        'M15.54 8.46a5 5 0 0 1 0 7.07',
        'M19.07 4.93a10 10 0 0 1 0 14.14',
      ])
    );

    this.dockZoomBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-icon-btn',
        title: 'Spring Zoom (Z) · Quadrants (1–4) · Center (5) · Reset (0)',
        'aria-label': 'Toggle spring zoom (Z)',
        onClick: () => this.compositor.getZoomController().toggleZoom(),
      },
      createSvgIcon('0 0 24 24', 16, [
        'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z',
        'M21 21l-4.35-4.35',
        'M11 8v6',
        'M8 11h6',
      ])
    );

    this.dockRecordLabel = el('span', { textContent: 'Start Recording' });
    this.dockRecordBtn = el(
      'button',
      {
        type: 'button',
        className: 'clipply-dock-record-btn',
        onClick: () => {
          if (this.store.getState().hasImportedVideo) {
            this.onEnterImportedReview?.();
          } else {
            this.onStartCapture?.();
          }
        },
      },
      el('span', { className: 'clipply-dock-rec-dot' }),
      this.dockRecordLabel
    );

    this.studioDock = el(
      'div',
      {
        className: 'clipply-studio-dock',
        role: 'toolbar',
        'aria-label': 'Studio quick capture dock',
      },
      this.dockImportInput,
      this.dockScreenBtn,
      this.dockImportBtn,
      this.dockCameraBtn,
      this.dockMicBtn,
      this.dockMicMeter,
      this.dockSystemAudioBtn,
      this.dockZoomBtn,
      el('span', { className: 'clipply-dock-divider', 'aria-hidden': 'true' }),
      this.dockRecordBtn
    );

    return el(
      'section',
      { className: 'clipply-stage-pane', 'aria-label': 'Canvas preview stage' },
      this.capabilityBanner,
      this.stageSurface,
      this.studioDock
    );
  }

  #bindDragAndDrop() {
    this.root.addEventListener('dragover', (event) => {
      const state = this.store.getState();
      if (state.appState !== APP_STATES.IDLE || state.hasLiveScreen) return;
      event.preventDefault();
      this.root.classList.add('is-dragover');
    });

    this.root.addEventListener('dragleave', (event) => {
      if (!this.root.contains(/** @type {Node | null} */ (event.relatedTarget))) {
        this.root.classList.remove('is-dragover');
      }
    });

    this.root.addEventListener('drop', (event) => {
      event.preventDefault();
      this.root.classList.remove('is-dragover');
      const state = this.store.getState();
      if (state.appState !== APP_STATES.IDLE || state.hasLiveScreen) return;
      const file = event.dataTransfer?.files?.[0];
      if (file) {
        this.onImportVideoFile?.(file);
      }
    });
  }

  /**
   * Handle click-to-zoom directly on the preview canvas.
   * @param {MouseEvent} event
   */
  #handleCanvasClick(event) {
    const state = this.store.getState();
    if (
      state.appState !== APP_STATES.IDLE &&
      state.appState !== APP_STATES.RECORDING &&
      state.appState !== APP_STATES.PAUSED
    ) {
      return;
    }

    const rect = this.previewCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const canvasX = ((event.clientX - rect.left) / rect.width) * this.previewCanvas.width;
    const canvasY = ((event.clientY - rect.top) / rect.height) * this.previewCanvas.height;
    const { normX, normY } = this.compositor.mapCanvasPointToScreenNorm(canvasX, canvasY);
    this.compositor.getZoomController().toggleZoom(normX, normY);
  }

  /**
   * Update zoom cursor and dock zoom button state.
   * @param {boolean} zoomed
   */
  #syncZoomCursor(zoomed) {
    this.previewCanvas.style.cursor = zoomed ? 'zoom-out' : 'zoom-in';
    this.dockZoomBtn.classList.toggle('is-active', zoomed);
    this.dockZoomBtn.setAttribute('aria-pressed', String(zoomed));
  }

  /**
   * Synchronize capability banner and floating dock with state.
   * @param {import('../state/store.js').AppState} state
   */
  #syncUi(state) {
    const isIdle = state.appState === APP_STATES.IDLE;
    const isReview =
      state.appState === APP_STATES.REVIEW || state.appState === APP_STATES.EXPORTING;

    this.root.style.display = isReview ? 'none' : 'flex';
    this.studioDock.style.display = isIdle ? 'flex' : 'none';
    this.studioDock.classList.toggle(
      'is-elevated',
      state.appState === APP_STATES.RECORDING || state.hasLiveScreen
    );
    this.dockMicMeter.style.display = state.audio.micEnabled ? 'flex' : 'none';
    this.#syncDockMicMeterLoop(state);

    const { capabilities } = state;
    const captureSupported =
      capabilities.displayMedia && capabilities.mediaRecorder && capabilities.canvasCapture;

    if (!captureSupported) {
      this.capabilityBanner.style.display = 'flex';
      this.capabilityBannerTitle.textContent = capabilities.isMobile
        ? 'Mobile Viewport / Screen Capture Unavailable'
        : 'Browser Screen Capture Unavailable';
      this.capabilityBannerBody.textContent = !capabilities.displayMedia
        ? 'Your browser or embedded webview cannot open a screen picker (getDisplayMedia unavailable/blocked). Open Clipply in a standalone desktop Chrome, Edge, Firefox, or macOS Safari 17+ browser to record. Studio framing preview remains active.'
        : 'MediaRecorder or Canvas captureStream() is missing in this browser. Studio framing preview remains active.';
    } else if (capabilities.isMobile) {
      this.capabilityBanner.style.display = 'flex';
      this.capabilityBannerTitle.textContent = 'Compact / Mobile Viewport Detected';
      this.capabilityBannerBody.textContent =
        'Screen recording works best on a desktop browser window with full multi-track capture support.';
    } else {
      this.capabilityBanner.style.display = 'none';
    }

    // Dock quick-access toggle states
    this.dockScreenBtn.disabled = !captureSupported || state.hasImportedVideo;
    this.dockScreenBtn.classList.toggle('is-active', state.hasLiveScreen);
    this.dockScreenBtn.title = state.hasLiveScreen
      ? 'Stop Screen Preview'
      : 'Select Screen Source';
    this.screenActiveDot.style.display = state.hasLiveScreen ? 'block' : 'none';

    this.dockImportBtn.disabled = state.hasLiveScreen;
    this.dockImportBtn.classList.toggle('is-active', state.hasImportedVideo);
    this.dockImportBtn.title = state.hasImportedVideo
      ? `Clear Imported Video (${state.importedVideoName})`
      : 'Import Local Video (.mp4 / .webm)';

    this.dockCameraBtn.classList.toggle('is-active', state.webcam.enabled);
    this.dockCameraBtn.setAttribute('aria-pressed', String(state.webcam.enabled));

    this.dockMicBtn.classList.toggle('is-active', state.audio.micEnabled);
    this.dockMicBtn.setAttribute('aria-pressed', String(state.audio.micEnabled));

    this.dockSystemAudioBtn.classList.toggle('is-active', state.audio.systemEnabled);
    this.dockSystemAudioBtn.setAttribute('aria-pressed', String(state.audio.systemEnabled));

    this.dockRecordBtn.disabled = !captureSupported && !state.hasImportedVideo;
    this.dockRecordLabel.textContent = state.hasImportedVideo
      ? 'Edit & Export'
      : !captureSupported
        ? 'Capture Unavailable'
        : state.hasLiveScreen
          ? 'Start Recording (3-2-1)'
          : 'Start Recording';
  }

  #stopDockMicMeterLoop() {
    if (this.dockMeterRafId !== null) {
      window.cancelAnimationFrame(this.dockMeterRafId);
      this.dockMeterRafId = null;
    }
    if (this.dockMicMeterFill) {
      this.dockMicMeterFill.style.width = '0%';
    }
  }

  /**
   * Drive the minimal dock VU meter bar only while IDLE & unmuted mic analyser is active.
   * @param {import('../state/store.js').AppState} state
   */
  #syncDockMicMeterLoop(state) {
    const canSample =
      state.appState === APP_STATES.IDLE &&
      state.audio.micEnabled &&
      !state.audioLiveState.micMuted &&
      Boolean(this.audioMixer?.hasActiveMicAnalyser());

    if (!canSample) {
      this.#stopDockMicMeterLoop();
      return;
    }
    if (this.dockMeterRafId !== null) return;

    const tick = () => {
      const cur = this.store.getState();
      if (
        cur.appState !== APP_STATES.IDLE ||
        !cur.audio.micEnabled ||
        cur.audioLiveState.micMuted ||
        !this.audioMixer?.hasActiveMicAnalyser()
      ) {
        this.#stopDockMicMeterLoop();
        return;
      }
      const level = this.audioMixer.getMicLevel();
      const pct = Math.min(100, Math.max(0, Math.round(level * 100)));
      this.dockMicMeterFill.style.width = `${pct}%`;
      this.dockMeterRafId = window.requestAnimationFrame(tick);
    };

    this.dockMeterRafId = window.requestAnimationFrame(tick);
  }

  /**
   * Clean up subscriptions.
   */
  destroy() {
    this.#stopDockMicMeterLoop();
    this.unsubscribe();
    this.unsubscribeZoom();
  }
}
