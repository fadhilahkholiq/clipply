/**
 * @fileoverview 3-2-1 Countdown Overlay, live recording floating status bar,
 * and progressive Document Picture-in-Picture (280x64px) mini-bar controller.
 * Strictly avoids innerHTML; uses safe DOM creation and textContent.
 */

import { APP_STATES } from '../state/store.js';
import { el } from './dom.js';
import { formatDuration } from './stage-preview.js';

const PIP_STYLES_CSS = `
  :root {
    --color-primary: #1b1938;
    --color-primary-deep: #0e0c1f;
    --color-on-primary: #ffffff;
    --color-surface-violet-soft: #c9b4fa;
    --color-hairline-dark: #3f3a52;
    --color-on-dark-mute: #bcbac9;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--color-primary);
    color: var(--color-on-primary);
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    user-select: none;
  }
  .pip-bar {
    width: 100%;
    height: 100%;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-top: 2px solid var(--color-surface-violet-soft);
  }
  .pip-timer {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pip-dot {
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    background: var(--color-surface-violet-soft);
  }
  .pip-dot.is-paused {
    background: var(--color-on-dark-mute);
  }
  .pip-actions {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .pip-btn {
    border: 1px solid var(--color-hairline-dark);
    background: rgba(255, 255, 255, 0.08);
    color: var(--color-on-primary);
    border-radius: 6px;
    padding: 6px 9px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    line-height: 1;
  }
  .pip-btn:hover {
    background: rgba(255, 255, 255, 0.16);
  }
  .pip-btn.is-active {
    background: var(--color-surface-violet-soft);
    color: var(--color-primary);
    border-color: var(--color-surface-violet-soft);
  }
  .pip-btn-stop {
    background: var(--color-surface-violet-soft);
    color: var(--color-primary);
    border-color: transparent;
  }
`;

export class RecordingOverlay {
  /**
   * @param {Object} params
   * @param {import('../state/store.js').Store} params.store
   * @param {import('../compositor/zoom-controller.js').ZoomController} params.zoomController
   * @param {import('./toast.js').ToastManager} params.toast
   * @param {() => void} params.onCancelCountdown
   * @param {() => void} params.onPauseResume
   * @param {() => void} params.onStopRecording
   */
  constructor({
    store,
    zoomController,
    toast,
    onCancelCountdown,
    onPauseResume,
    onStopRecording,
  }) {
    this.store = store;
    this.zoomController = zoomController;
    this.toast = toast;
    this.onCancelCountdown = onCancelCountdown;
    this.onPauseResume = onPauseResume;
    this.onStopRecording = onStopRecording;

    /** @type {number | null} */
    this.countdownTimerId = null;
    this.countdownValue = 3;

    /** @type {Window | null} */
    this.pipWindow = null;
    /** @type {{ dotEl: HTMLElement, timeEl: HTMLElement, pauseBtn: HTMLButtonElement, zoomBtn: HTMLButtonElement } | null} */
    this.pipRefs = null;

    this.#buildDom();
    this.#syncUi(this.store.getState());
    this.unsubscribeStore = this.store.subscribe((nextState) => this.#syncUi(nextState));
    this.unsubscribeZoom = this.zoomController.subscribe(() => this.#syncZoomState());
  }

  /**
   * Return the countdown overlay element (mounted inside stage surface).
   * @returns {HTMLElement}
   */
  getCountdownElement() {
    return this.countdownBackdrop;
  }

  /**
   * Return the floating live recording status bar element (mounted inside stage surface).
   * @returns {HTMLElement}
   */
  getStatusBarElement() {
    return this.statusBar;
  }

  #buildDom() {
    // 1. 3-2-1 Countdown Overlay
    this.countdownDigitEl = el('div', {
      textContent: '3',
      style: {
        width: '96px',
        height: '96px',
        borderRadius: 'var(--radius-full)',
        backgroundColor: 'var(--color-primary)',
        color: 'var(--color-surface-violet-soft)',
        border: '3px solid var(--color-surface-violet-soft)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 'var(--text-display-xl)',
        fontWeight: '700',
        lineHeight: '1',
        letterSpacing: '-1.32px',
        boxShadow: '0 16px 40px rgba(14, 12, 31, 0.45)',
      },
    });

    this.countdownBackdrop = el(
      'div',
      {
        role: 'dialog',
        'aria-label': 'Recording countdown',
        style: {
          position: 'absolute',
          inset: '0',
          zIndex: '20',
          display: 'none',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 'var(--spacing-lg)',
          backgroundColor: 'rgba(14, 12, 31, 0.56)',
          backdropFilter: 'blur(6px)',
        },
      },
      this.countdownDigitEl,
      el('div', {
        textContent: 'Starting capture…',
        style: {
          color: 'var(--color-on-primary)',
          fontSize: '15px',
          fontWeight: '600',
          letterSpacing: '-0.01em',
        },
      }),
      el('button', {
        type: 'button',
        className: 'clipply-dock-record-btn',
        textContent: 'Cancel Countdown (Esc)',
        onClick: () => {
          this.cancelCountdown();
        },
      })
    );

    // 2. Floating Live Recording Status Bar (matches Studio Dock geometry)
    this.statusDot = el('span', {
      style: {
        width: '8px',
        height: '8px',
        borderRadius: 'var(--radius-full)',
        backgroundColor: 'var(--color-surface-violet-soft)',
        display: 'inline-block',
      },
    });

    this.statusTimerEl = el('span', {
      textContent: '00:00',
      className: 'tabular-nums',
      style: {
        fontSize: '12px',
        fontWeight: '600',
        padding: '0 4px',
      },
    });

    this.statusZoomBtn = el('button', {
      type: 'button',
      className: 'pill-tab',
      textContent: 'Zoom (Z)',
      title: 'Toggle spring zoom (Z) · Quadrants (1–4) · Center (5) · Reset (0)',
      style: {
        borderColor: 'rgba(255, 255, 255, 0.16)',
        backgroundColor: 'rgba(255, 255, 255, 0.08)',
        color: 'var(--color-on-primary)',
      },
      onClick: () => this.zoomController.toggleZoom(),
    });

    this.statusPauseBtn = el('button', {
      type: 'button',
      className: 'pill-tab',
      textContent: 'Pause',
      title: 'Pause or resume recording (P)',
      style: {
        borderColor: 'rgba(255, 255, 255, 0.16)',
        backgroundColor: 'rgba(255, 255, 255, 0.08)',
        color: 'var(--color-on-primary)',
      },
      onClick: () => this.onPauseResume(),
    });

    this.statusPipBtn = el('button', {
      type: 'button',
      className: 'pill-tab',
      textContent: 'Float PiP',
      title: 'Open 280×64 always-on-top floating mini-bar',
      style: {
        borderColor: 'rgba(255, 255, 255, 0.16)',
        backgroundColor: 'rgba(255, 255, 255, 0.08)',
        color: 'var(--color-on-primary)',
      },
      onClick: () => void this.toggleDocumentPiP(),
    });

    this.statusStopBtn = el('button', {
      type: 'button',
      className: 'clipply-dock-record-btn',
      textContent: 'Stop Recording',
      onClick: () => this.onStopRecording(),
    });

    this.statusBar = el(
      'div',
      {
        className: 'clipply-studio-dock',
        style: {
          display: 'none',
          flexWrap: 'wrap',
        },
      },
      el('div', { className: 'flex items-center gap-2 px-1' }, this.statusDot, this.statusTimerEl),
      this.statusZoomBtn,
      this.statusPauseBtn,
      this.statusPipBtn,
      this.statusStopBtn
    );
  }

  /**
   * Run the 3-2-1 countdown timer. Resolves true if completed, false if cancelled.
   * @returns {Promise<boolean>}
   */
  startCountdown() {
    this.cancelCountdown();
    this.countdownValue = 3;
    this.countdownDigitEl.textContent = '3';

    return new Promise((resolve) => {
      /** @type {(completed: boolean) => void} */
      this.resolveCountdown = resolve;

      this.countdownTimerId = window.setInterval(() => {
        this.countdownValue -= 1;
        if (this.countdownValue <= 0) {
          if (this.countdownTimerId !== null) {
            window.clearInterval(this.countdownTimerId);
            this.countdownTimerId = null;
          }
          const done = this.resolveCountdown;
          this.resolveCountdown = null;
          done?.(true);
        } else {
          this.countdownDigitEl.textContent = String(this.countdownValue);
        }
      }, 1000);
    });
  }

  /**
   * Cancel any active countdown timer cleanly.
   */
  cancelCountdown() {
    if (this.countdownTimerId !== null) {
      window.clearInterval(this.countdownTimerId);
      this.countdownTimerId = null;
    }
    if (this.resolveCountdown) {
      const done = this.resolveCountdown;
      this.resolveCountdown = null;
      done(false);
    }
  }

  /**
   * Toggle the compact 280x64 Document Picture-in-Picture floating controller.
   */
  async toggleDocumentPiP() {
    if (this.pipWindow && !this.pipWindow.closed) {
      this.closeDocumentPiP();
      return;
    }

    const docPiP = /** @type {any} */ (window).documentPictureInPicture;
    if (!docPiP || typeof docPiP.requestWindow !== 'function') {
      this.toast.show('Document Picture-in-Picture is unavailable in this browser.', {
        tone: 'warning',
      });
      return;
    }

    try {
      /** @type {Window} */
      const pipWin = await docPiP.requestWindow({ width: 280, height: 64 });
      this.pipWindow = pipWin;
      this.#mountPipContents(pipWin);

      pipWin.addEventListener(
        'pagehide',
        () => {
          // Closing the PiP window MUST NEVER abort the recording
          this.pipWindow = null;
          this.pipRefs = null;
          this.#syncUi(this.store.getState());
        },
        { once: true }
      );

      this.#syncUi(this.store.getState());
    } catch {
      this.toast.show('Could not open floating PiP mini-bar.', { tone: 'warning' });
    }
  }

  /**
   * Populate the Document PiP window safely using createElement + textContent.
   * @param {Window} pipWin
   */
  #mountPipContents(pipWin) {
    const pipDoc = pipWin.document;
    pipDoc.title = 'Clipply Controls';

    const styleEl = pipDoc.createElement('style');
    styleEl.textContent = PIP_STYLES_CSS;
    pipDoc.head.appendChild(styleEl);

    const dotEl = pipDoc.createElement('span');
    dotEl.className = 'pip-dot';

    const timeEl = pipDoc.createElement('span');
    timeEl.textContent = formatDuration(this.store.getState().recordingElapsedMs);

    const timerGroup = pipDoc.createElement('div');
    timerGroup.className = 'pip-timer';
    timerGroup.append(dotEl, timeEl);

    const zoomBtn = pipDoc.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'pip-btn';
    zoomBtn.textContent = 'Zoom';
    zoomBtn.addEventListener('click', () => this.zoomController.toggleZoom());

    const pauseBtn = pipDoc.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'pip-btn';
    pauseBtn.textContent = 'Pause';
    pauseBtn.addEventListener('click', () => this.onPauseResume());

    const stopBtn = pipDoc.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'pip-btn pip-btn-stop';
    stopBtn.textContent = 'Stop';
    stopBtn.addEventListener('click', () => this.onStopRecording());

    const actions = pipDoc.createElement('div');
    actions.className = 'pip-actions';
    actions.append(zoomBtn, pauseBtn, stopBtn);

    const bar = pipDoc.createElement('div');
    bar.className = 'pip-bar';
    bar.append(timerGroup, actions);

    pipDoc.body.replaceChildren(bar);
    this.pipRefs = { dotEl, timeEl, pauseBtn, zoomBtn };
    this.#syncZoomState();
  }

  /**
   * Automatically close the Document PiP window when recording stops.
   */
  closeDocumentPiP() {
    if (this.pipWindow) {
      const win = this.pipWindow;
      this.pipWindow = null;
      this.pipRefs = null;
      try {
        if (!win.closed) {
          win.close();
        }
      } catch {
        // Ignore close errors
      }
    }
  }

  #syncZoomState() {
    const zoomed = this.zoomController.isZoomed();
    this.statusZoomBtn.style.backgroundColor = zoomed
      ? 'var(--color-surface-violet-soft)'
      : 'rgba(255, 255, 255, 0.08)';
    this.statusZoomBtn.style.color = zoomed ? 'var(--color-primary)' : 'var(--color-on-primary)';
    this.statusZoomBtn.style.borderColor = zoomed
      ? 'var(--color-surface-violet-soft)'
      : 'var(--color-hairline-dark)';
    this.statusZoomBtn.textContent = zoomed ? 'Zoomed (Z)' : 'Zoom (Z)';

    if (this.pipRefs) {
      this.pipRefs.zoomBtn.classList.toggle('is-active', zoomed);
    }
  }

  /**
   * @param {import('../state/store.js').AppState} state
   */
  #syncUi(state) {
    const isCountdown = state.appState === APP_STATES.COUNTDOWN;
    const isRecording = state.appState === APP_STATES.RECORDING;
    const isPaused = state.appState === APP_STATES.PAUSED;
    const isActiveRec = isRecording || isPaused;

    this.countdownBackdrop.style.display = isCountdown ? 'flex' : 'none';
    this.statusBar.style.display = isActiveRec ? 'flex' : 'none';
    this.statusBar.classList.toggle('is-elevated', isActiveRec);

    const elapsedStr = formatDuration(state.recordingElapsedMs);
    this.statusTimerEl.textContent = isPaused ? `PAUSED ${elapsedStr}` : `REC ${elapsedStr}`;
    this.statusDot.style.backgroundColor = isPaused
      ? 'var(--color-on-dark-mute)'
      : 'var(--color-surface-violet-soft)';
    this.statusPauseBtn.textContent = isPaused ? 'Resume (P)' : 'Pause (P)';

    this.statusPipBtn.style.display = state.capabilities.documentPiP ? 'inline-block' : 'none';
    this.statusPipBtn.textContent =
      this.pipWindow && !this.pipWindow.closed ? 'Close PiP' : 'Float PiP';

    if (this.pipRefs) {
      this.pipRefs.timeEl.textContent = elapsedStr;
      this.pipRefs.dotEl.classList.toggle('is-paused', isPaused);
      this.pipRefs.pauseBtn.textContent = isPaused ? 'Resume' : 'Pause';
    }

    if (!isActiveRec && this.pipWindow) {
      this.closeDocumentPiP();
    }
  }

  destroy() {
    this.cancelCountdown();
    this.closeDocumentPiP();
    this.unsubscribeStore();
    this.unsubscribeZoom();
  }
}
