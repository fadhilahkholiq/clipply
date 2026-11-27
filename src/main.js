/**
 * @fileoverview Clipply Studio entrypoint: feature detection, orphan DB cleanup,
 * live capture & countdown flow, spring zoom shortcuts, Document PiP, and UI mounting.
 */

import '@fontsource-variable/inter';
import './styles/main.css';
import { CompositorEngine } from './compositor/compositor-engine.js';
import { AudioMixer } from './core/audio-mixer.js';
import { CaptureManager } from './core/capture-manager.js';
import { ChunkStorage } from './core/chunk-storage.js';
import { evaluateEnvironment } from './core/environment-guard.js';
import { RecorderEngine } from './core/recorder-engine.js';
import { importLocalVideoFile, releaseImportedVideo } from './core/video-importer.js';
import { ExportManager } from './export/export-manager.js';
import {
  ASPECT_RATIOS,
  FPS_OPTIONS,
  RESOLUTIONS,
  getCanvasDimensions,
} from './state/presets.js';
import { APP_STATES, createStore } from './state/store.js';
import { ControlsSidebar } from './ui/controls-sidebar.js';
import { createDesktopOnlyScreen, createNarrowDesktopPrompt } from './ui/desktop-only-screen.js';
import { createSvgIcon, el } from './ui/dom.js';
import { RecordingOverlay } from './ui/recording-overlay.js';
import { ReviewStudio } from './ui/review-studio.js';
import { StagePreview, formatDuration } from './ui/stage-preview.js';
import { ToastManager } from './ui/toast.js';

const DEFAULT_DOCUMENT_TITLE = 'Clipply — Browser Screen & Mockup Recorder';

/**
 * Progressive feature detection (AGENTS.md §3.6).
 * @returns {import('./state/store.js').BrowserCapabilities}
 */
function detectCapabilities() {
  const env = evaluateEnvironment();
  const hasWebCodecs =
    typeof window !== 'undefined' && typeof window.VideoEncoder === 'function';
  return {
    displayMedia: env.hasDisplayMedia,
    webCodecs: hasWebCodecs,
    webCodecsH264: hasWebCodecs,
    documentPiP: typeof window !== 'undefined' && 'documentPictureInPicture' in window,
    mediaRecorder: env.hasMediaRecorder,
    canvasCapture: env.hasCanvasCapture,
    isMobile: env.isMobileDevice,
  };
}

/**
 * Asynchronously probe actual WebCodecs H.264 encoding support so Firefox/Linux
 * builds without H.264 hardware/software codecs report WASM fallback accurately.
 * @returns {Promise<boolean>}
 */
async function probeWebCodecsH264() {
  if (
    typeof window === 'undefined' ||
    typeof window.VideoEncoder !== 'function' ||
    typeof window.VideoEncoder.isConfigSupported !== 'function'
  ) {
    return false;
  }
  const candidates = ['avc1.4d002a', 'avc1.420028', 'avc1.42001f'];
  for (const codec of candidates) {
    try {
      const res = await window.VideoEncoder.isConfigSupported({
        codec,
        width: 1280,
        height: 720,
        bitrate: 3_000_000,
        framerate: 30,
        avc: { format: 'avc' },
      });
      if (res?.supported) return true;
    } catch {
      // Try next profile
    }
  }
  return false;
}

/**
 * Generate a unique local session identifier.
 * @returns {string}
 */
function createSessionId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rec_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

async function bootstrap() {
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mockCapture') === '1') {
      const { installSyntheticCaptureHarness } = await import('./dev/synthetic-capture.js');
      installSyntheticCaptureHarness();
    }
  }

  const mount = document.getElementById('app');
  if (!mount) return;

  const initialEnv = evaluateEnvironment();
  if (initialEnv.mode === 'mobile-or-unsupported') {
    // Skip heavy studio subsystems (CompositorEngine, canvas loops, workers, IndexedDB)
    mount.replaceChildren(createDesktopOnlyScreen());
    return;
  }

  if (initialEnv.mode === 'narrow-desktop') {
    const preBootPrompt = createNarrowDesktopPrompt();
    preBootPrompt.updateWidth(initialEnv.viewportWidth);
    preBootPrompt.setVisible(true);
    mount.replaceChildren(preBootPrompt.element);

    const onPreBootResize = () => {
      const nextEnv = evaluateEnvironment();
      if (nextEnv.mode === 'ready') {
        window.removeEventListener('resize', onPreBootResize);
        mountStudio(mount, preBootPrompt);
      } else if (nextEnv.mode === 'mobile-or-unsupported') {
        window.removeEventListener('resize', onPreBootResize);
        mount.replaceChildren(createDesktopOnlyScreen());
      } else {
        preBootPrompt.updateWidth(nextEnv.viewportWidth);
      }
    };
    window.addEventListener('resize', onPreBootResize);
    return;
  }

  mountStudio(mount, createNarrowDesktopPrompt());
}

/**
 * Initialize full studio subsystems (CompositorEngine, capture, audio mixer,
 * IndexedDB storage, workers, and UI) on capable desktop viewports.
 * @param {HTMLElement} mount
 * @param {ReturnType<typeof createNarrowDesktopPrompt>} narrowPrompt
 */
function mountStudio(mount, narrowPrompt) {
  const capabilities = detectCapabilities();
  const store = createStore(capabilities);
  const toast = new ToastManager(document.body);
  const compositor = new CompositorEngine(store);
  const captureManager = new CaptureManager();
  const audioMixer = new AudioMixer();
  const chunkStorage = new ChunkStorage();
  const recorderEngine = new RecorderEngine(chunkStorage);
  const exportManager = new ExportManager();

  // Purge any orphaned IndexedDB chunks left by closed/crashed tabs
  void chunkStorage.purgeOrphanedSessions().catch(() => {});

  // Asynchronously confirm WebCodecs H.264 encoding support
  void probeWebCodecsH264().then((supported) => {
    const cur = store.getState().capabilities;
    if (cur.webCodecsH264 !== supported) {
      store.setState(
        { capabilities: { ...cur, webCodecsH264: supported } },
        { persist: false }
      );
    }
  });

  /** @type {number | null} */
  let durationTimerId = null;
  let lastTickAt = 0;
  let isStopping = false;
  let exportRunToken = 0;

  /** @type {{ systemAudioTrack: MediaStreamTrack | null, micAudioTrack: MediaStreamTrack | null } | null} */
  let activeAudioTracks = null;
  /** @type {Awaited<ReturnType<typeof importLocalVideoFile>> | null} */
  let activeImportSession = null;

  function clearImportedVideoFlow() {
    if (activeImportSession) {
      compositor.setImportedSource(null);
      releaseImportedVideo(activeImportSession);
      activeImportSession = null;
    }
    if (store.getState().hasImportedVideo) {
      store.setState(
        { hasImportedVideo: false, importedVideoName: '' },
        { persist: false }
      );
    }
  }

  /**
   * Import a local MP4/WebM file into Wrap Mode IDLE preview cleanly.
   * @param {File} file
   */
  async function importVideoFileFlow(file) {
    if (store.getState().appState !== APP_STATES.IDLE) return;
    if (store.getState().hasLiveScreen) {
      await releaseLivePreviewFlow();
    }
    try {
      const imported = await importLocalVideoFile(file);
      if (activeImportSession) {
        releaseImportedVideo(activeImportSession);
      }
      activeImportSession = imported;
      compositor.setImportedSource(imported.videoEl);
      store.setState(
        { hasImportedVideo: true, importedVideoName: imported.fileName },
        { persist: false }
      );
      toast.show(
        `Loaded "${imported.fileName}" (${imported.width}×${imported.height}). Customize frame & click Edit & Export.`,
        { tone: 'info', durationMs: 5500 }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to import video file.';
      toast.show(msg, { tone: 'error' });
    }
  }

  /**
   * Transition an active imported video from Wrap Mode IDLE into Review Studio.
   */
  function enterImportedReviewFlow() {
    if (!activeImportSession || store.getState().appState !== APP_STATES.IDLE) return;
    const imported = activeImportSession;
    compositor.setImportedSource(null);
    const reviewUrl = URL.createObjectURL(imported.file);
    releaseImportedVideo(imported);
    activeImportSession = null;

    store.setReviewSession({
      sessionId: createSessionId(),
      blob: imported.file,
      mimeType: imported.mimeType,
      url: reviewUrl,
      totalBytes: imported.sizeBytes,
      chunkCount: 0,
      durationMs: imported.durationSec * 1000,
      isWrappedImport: true,
    });
    store.setState(
      {
        appState: APP_STATES.REVIEW,
        hasImportedVideo: false,
        importedVideoName: '',
        hasLiveScreen: false,
      },
      { persist: false }
    );
  }

  /**
   * Start lightweight mic monitor in IDLE when user enables mic, so VU meters respond before recording.
   * @param {MediaStreamTrack | null} [providedTrack]
   */
  async function syncIdleMicMonitor(providedTrack = null) {
    const current = store.getState();
    if (!current.audio.micEnabled) {
      await audioMixer.stopMicMonitor();
      if (!current.hasLiveScreen) {
        captureManager.releaseMicPreview();
      }
      if (current.audioLiveState.hasMicAudio) {
        store.setState(
          (prev) => ({ audioLiveState: { ...prev.audioLiveState, hasMicAudio: false } }),
          { persist: false }
        );
      }
      return;
    }

    try {
      audioMixer.warmUp();
      const track = providedTrack || (await captureManager.ensureMicPreview());
      if (!store.getState().audio.micEnabled) {
        if (!store.getState().hasLiveScreen) {
          captureManager.releaseMicPreview();
        }
        await audioMixer.stopMicMonitor();
        return;
      }
      const ok = await audioMixer.startMicMonitor({
        micAudioTrack: track,
        voiceCleanup: store.getState().audio.voiceCleanup,
      });
      if (activeAudioTracks) {
        activeAudioTracks.micAudioTrack = track;
      }
      store.setState(
        (prev) => ({ audioLiveState: { ...prev.audioLiveState, hasMicAudio: Boolean(ok && track) } }),
        { persist: false }
      );
    } catch {
      store.setState(
        (prev) => ({ audioLiveState: { ...prev.audioLiveState, hasMicAudio: false } }),
        { persist: false }
      );
    }
  }

  /**
   * Surface a helpful sharing-bar tip if user selected Entire Screen ('monitor').
   * @param {string | null | undefined} displaySurface
   */
  function notifyIfMonitorSurface(displaySurface) {
    if (displaySurface === 'monitor') {
      toast.show(
        "Tip: Click 'Hide' on your browser's bottom sharing bar so it won't appear in the video.",
        { tone: 'info', durationMs: 7500 }
      );
    }
  }

  function stopDurationTimer() {
    if (durationTimerId !== null) {
      window.clearInterval(durationTimerId);
      durationTimerId = null;
    }
    document.title = DEFAULT_DOCUMENT_TITLE;
  }

  function startDurationTimer() {
    stopDurationTimer();
    lastTickAt = performance.now();
    durationTimerId = window.setInterval(() => {
      const now = performance.now();
      const state = store.getState();
      if (state.appState === APP_STATES.RECORDING) {
        const nextElapsed = state.recordingElapsedMs + (now - lastTickAt);
        store.setState({ recordingElapsedMs: nextElapsed }, { persist: false });
        document.title = `● ${formatDuration(nextElapsed)} — Clipply`;
      }
      lastTickAt = now;
    }, 250);
  }

  /**
   * Release active capture, audio, and worker resources safely.
   */
  async function cleanupActiveCapture() {
    stopDurationTimer();
    overlay.closeDocumentPiP();
    compositor.stopRecordingTicker();
    compositor.setScreenSource(null);
    compositor.setWebcamSource(null);
    activeAudioTracks = null;
    await audioMixer.dispose();
    captureManager.releaseAllStreams();
  }

  /**
   * Finalize active recording, flush final IndexedDB chunk, and enter REVIEW state.
   */
  async function stopRecordingFlow() {
    const currentState = store.getState().appState;
    if (
      isStopping ||
      (currentState !== APP_STATES.RECORDING && currentState !== APP_STATES.PAUSED)
    ) {
      return;
    }

    isStopping = true;
    const finalElapsedMs = store.getState().recordingElapsedMs;

    try {
      stopDurationTimer();
      overlay.closeDocumentPiP();
      const result = await recorderEngine.stop();
      await cleanupActiveCapture();
      compositor.getZoomController().reset();

      if (result.totalBytes <= 0) {
        await chunkStorage.deleteSession(result.sessionId).catch(() => {});
        store.setState(
          {
            appState: APP_STATES.IDLE,
            hasLiveScreen: false,
            recordingElapsedMs: 0,
          },
          { persist: false }
        );
        compositor.startPreviewLoop();
        toast.show('Recording stopped before any video frames were captured.', { tone: 'warning' });
        return;
      }

      const url = URL.createObjectURL(result.blob);
      store.setReviewSession({
        ...result,
        url,
        durationMs: finalElapsedMs,
      });
      store.setState(
        {
          appState: APP_STATES.REVIEW,
          hasLiveScreen: false,
          recordingElapsedMs: 0,
        },
        { persist: false }
      );
    } catch (err) {
      await recorderEngine.cancel().catch(() => {});
      await cleanupActiveCapture();
      store.setState(
        {
          appState: APP_STATES.IDLE,
          hasLiveScreen: false,
          recordingElapsedMs: 0,
        },
        { persist: false }
      );
      compositor.startPreviewLoop();
      const msg = err instanceof Error ? err.message : 'Failed to finalize recording.';
      toast.show(msg, { tone: 'error' });
    } finally {
      isStopping = false;
    }
  }

  /**
   * Release live screen/webcam preview streams while in IDLE or if native "Stop sharing" fires before recording.
   */
  async function releaseLivePreviewFlow() {
    overlay.cancelCountdown();
    await cleanupActiveCapture();
    compositor.getZoomController().reset();
    store.setState(
      {
        appState: APP_STATES.IDLE,
        hasLiveScreen: false,
        recordingElapsedMs: 0,
      },
      { persist: false }
    );
    compositor.startPreviewLoop();
  }

  /**
   * Select a screen/tab source into live IDLE preview without immediately starting the countdown.
   */
  async function previewScreenOnlyFlow() {
    const state = store.getState();
    if (state.appState !== APP_STATES.IDLE) return;
    clearImportedVideoFlow();
    if (!state.capabilities.displayMedia) {
      toast.show('Screen Capture API is unavailable in this browser.', { tone: 'warning' });
      return;
    }

    try {
      const captured = await captureManager.startCapture({
        includeSystemAudio: state.audio.systemEnabled,
        includeWebcam: state.webcam.enabled,
        includeMic: state.audio.micEnabled,
        onScreenEnded: () => {
          const appState = store.getState().appState;
          if (appState === APP_STATES.RECORDING || appState === APP_STATES.PAUSED) {
            void stopRecordingFlow();
          } else {
            void releaseLivePreviewFlow();
          }
        },
        onWarning: (warning) => {
          toast.show(warning, { tone: 'warning' });
        },
      });

      activeAudioTracks = {
        systemAudioTrack: captured.systemAudioTrack,
        micAudioTrack: captured.micAudioTrack,
      };

      compositor.setScreenSource(captured.screenVideoEl);
      compositor.setWebcamSource(captured.webcamVideoEl);
      store.setState({ hasLiveScreen: true }, { persist: false });
      if (captured.micAudioTrack) {
        void syncIdleMicMonitor(captured.micAudioTrack);
      }
      notifyIfMonitorSurface(captured.displaySurface);
      toast.show('Live screen preview active. Adjust framing or press Record.', { tone: 'info' });
    } catch (err) {
      const isUnsupportedContext =
        /** @type {{ code?: string } | null} */ (err)?.code === 'DISPLAY_CAPTURE_UNSUPPORTED';
      if (isUnsupportedContext) {
        const curCaps = store.getState().capabilities;
        store.setState(
          { capabilities: { ...curCaps, displayMedia: false } },
          { persist: false }
        );
      }
      const msg = err instanceof Error ? err.message : 'Unable to preview screen source.';
      toast.show(msg, { tone: 'warning', durationMs: isUnsupportedContext ? 8000 : 4200 });
    }
  }

  /**
   * Acquire streams (if not already previewing), run 3-2-1 countdown, and begin recording.
   */
  async function startCaptureFlow() {
    const state = store.getState();
    if (state.appState !== APP_STATES.IDLE) return;
    clearImportedVideoFlow();
    if (!state.capabilities.displayMedia) {
      toast.show('Screen Capture API is unavailable in this browser.', { tone: 'warning' });
      return;
    }
    if (!state.capabilities.mediaRecorder || !state.capabilities.canvasCapture) {
      toast.show(
        'MediaRecorder or Canvas captureStream() is unavailable in this browser.',
        { tone: 'warning' }
      );
      return;
    }

    // Warm up AudioContext inside the active user click gesture before picker/countdown delays
    if (state.audio.systemEnabled || state.audio.micEnabled) {
      audioMixer.warmUp();
    }

    try {
      // Reuse active live screen preview if user cancelled a prior countdown
      if (!state.hasLiveScreen || !activeAudioTracks) {
        const captured = await captureManager.startCapture({
          includeSystemAudio: state.audio.systemEnabled,
          includeWebcam: state.webcam.enabled,
          includeMic: state.audio.micEnabled,
          onScreenEnded: () => {
            const appState = store.getState().appState;
            if (appState === APP_STATES.RECORDING || appState === APP_STATES.PAUSED) {
              void stopRecordingFlow();
            } else {
              void releaseLivePreviewFlow();
            }
          },
          onWarning: (warning) => {
            toast.show(warning, { tone: 'warning' });
          },
        });

        activeAudioTracks = {
          systemAudioTrack: captured.systemAudioTrack,
          micAudioTrack: captured.micAudioTrack,
        };

        compositor.setScreenSource(captured.screenVideoEl);
        compositor.setWebcamSource(captured.webcamVideoEl);
        store.setState({ hasLiveScreen: true }, { persist: false });
        notifyIfMonitorSurface(captured.displaySurface);
      }

      // Enter COUNTDOWN state (3-2-1) while keeping live screen preview visible
      store.setState({ appState: APP_STATES.COUNTDOWN }, { persist: false });
      const completed = await overlay.startCountdown();

      // Countdown cancelled or screen track ended during countdown
      if (!completed || !store.getState().hasLiveScreen) {
        if (store.getState().appState === APP_STATES.COUNTDOWN) {
          store.setState({ appState: APP_STATES.IDLE }, { persist: false });
          compositor.startPreviewLoop();
          toast.show('Countdown cancelled. Live preview remains active.', { tone: 'info' });
        }
        return;
      }

      const latestState = store.getState();
      const sessionId = createSessionId();
      const mixedAudioTrack = await audioMixer.buildMixedTrack({
        systemAudioTrack: activeAudioTracks?.systemAudioTrack ?? null,
        micAudioTrack: activeAudioTracks?.micAudioTrack ?? null,
        voiceCleanup: latestState.audio.voiceCleanup,
      });

      compositor.startRecordingTicker(latestState.fps);

      recorderEngine.start({
        canvas: compositor.getCanvas(),
        audioTrack: mixedAudioTrack,
        fps: latestState.fps,
        resolution: latestState.resolution,
        sessionId,
        onSizeWarning: () => {
          toast.show(
            'Recording size exceeded 400 MB. Consider stopping soon on low-RAM devices.',
            { tone: 'warning', durationMs: 7000 }
          );
        },
        onError: (err) => {
          toast.show(err.message, { tone: 'error' });
          void stopRecordingFlow();
        },
      });

      store.setState(
        {
          appState: APP_STATES.RECORDING,
          hasLiveScreen: true,
          recordingElapsedMs: 0,
          audioLiveState: {
            systemGain: 1,
            micGain: 1,
            systemMuted: false,
            micMuted: false,
            hasSystemAudio: Boolean(activeAudioTracks?.systemAudioTrack),
            hasMicAudio: Boolean(activeAudioTracks?.micAudioTrack),
          },
        },
        { persist: false }
      );

      startDurationTimer();
    } catch (err) {
      await recorderEngine.cancel().catch(() => {});
      await cleanupActiveCapture();
      const isUnsupportedContext =
        /** @type {{ code?: string } | null} */ (err)?.code === 'DISPLAY_CAPTURE_UNSUPPORTED';
      const curCaps = store.getState().capabilities;
      store.setState(
        {
          appState: APP_STATES.IDLE,
          hasLiveScreen: false,
          recordingElapsedMs: 0,
          ...(isUnsupportedContext
            ? { capabilities: { ...curCaps, displayMedia: false } }
            : {}),
        },
        { persist: false }
      );
      compositor.startPreviewLoop();
      const msg = err instanceof Error ? err.message : 'Unable to start screen capture.';
      toast.show(msg, { tone: 'warning', durationMs: isUnsupportedContext ? 8000 : 4200 });
    }
  }

  /**
   * Toggle between RECORDING and PAUSED states cleanly.
   */
  function togglePauseResume() {
    const state = store.getState();
    if (state.appState === APP_STATES.RECORDING) {
      recorderEngine.pause();
      compositor.pauseRecordingTicker();
      store.setState({ appState: APP_STATES.PAUSED }, { persist: false });
      document.title = `❚❚ ${formatDuration(state.recordingElapsedMs)} — Clipply`;
    } else if (state.appState === APP_STATES.PAUSED) {
      recorderEngine.resume();
      lastTickAt = performance.now();
      compositor.resumeRecordingTicker();
      store.setState({ appState: APP_STATES.RECORDING }, { persist: false });
    }
  }

  /**
   * Discard the review recording, revoke ObjectURL, purge IndexedDB session, and return to IDLE.
   */
  function discardReviewFlow() {
    const session = store.getState().reviewSession;
    store.setReviewSession(null);
    if (session?.sessionId) {
      void chunkStorage.deleteSession(session.sessionId).catch(() => {});
    }
    store.setState({ appState: APP_STATES.IDLE }, { persist: false });
    compositor.startPreviewLoop();
  }

  /**
   * Trigger instant local Blob download of the captured WebM/MP4 file.
   */
  function downloadReviewFlow() {
    const session = store.getState().reviewSession;
    if (!session) return;

    const ext = session.mimeType?.includes('mp4') ? 'mp4' : 'webm';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const a = document.createElement('a');
    a.href = session.url;
    a.download = `clipply-demo-${stamp}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast.show(`Saved clipply-demo-${stamp}.${ext} locally.`, { tone: 'info' });
  }

  const overlay = new RecordingOverlay({
    store,
    zoomController: compositor.getZoomController(),
    toast,
    onCancelCountdown: () => {
      // Keeps active screen preview intact in IDLE
      store.setState({ appState: APP_STATES.IDLE }, { persist: false });
      compositor.startPreviewLoop();
      toast.show('Countdown cancelled. Live preview remains active.', { tone: 'info' });
    },
    onPauseResume: () => togglePauseResume(),
    onStopRecording: () => void stopRecordingFlow(),
  });

  const stage = new StagePreview({
    store,
    compositor,
    toast,
    audioMixer,
    onStartCapture: () => void startCaptureFlow(),
    onSelectScreen: () => void previewScreenOnlyFlow(),
    onReleasePreview: () => void releaseLivePreviewFlow(),
    onImportVideoFile: (file) => void importVideoFileFlow(file),
    onClearImportedVideo: () => {
      clearImportedVideoFlow();
      toast.show('Cleared imported video.', { tone: 'info' });
    },
    onEnterImportedReview: () => enterImportedReviewFlow(),
  });

  const unsubscribeAudioSync = store.subscribe((nextState, prevState) => {
    if (nextState.audio.voiceCleanup !== prevState.audio.voiceCleanup) {
      audioMixer.setVoiceCleanup(nextState.audio.voiceCleanup);
    }
    if (
      nextState.appState === APP_STATES.IDLE &&
      nextState.audio.micEnabled !== prevState.audio.micEnabled
    ) {
      void syncIdleMicMonitor();
    }
  });

  stage.attachOverlays(overlay.getCountdownElement(), overlay.getStatusBarElement());

  const sidebar = new ControlsSidebar({
    store,
    toast,
    audioMixer,
  });

  const reviewStudio = new ReviewStudio({
    store,
    compositor,
    toast,
    onDiscard: () => discardReviewFlow(),
    onCancelExport: () => {
      exportRunToken += 1;
      exportManager.cancel();
      if (store.getState().appState === APP_STATES.EXPORTING) {
        store.setState({ appState: APP_STATES.REVIEW }, { persist: false });
      }
      toast.show('Export cancelled.', { tone: 'info' });
    },
    onStartExport: async (opts) => {
      const state = store.getState();
      if (!state.reviewSession || state.appState !== APP_STATES.REVIEW) return;

      if (opts.format === 'webm') {
        try {
          const res = await exportManager.runExport({
            session: state.reviewSession,
            resolution: state.resolution,
            fps: state.fps,
            ...opts,
          });
          if (!res.cancelled && res.filename) {
            toast.show(`Saved ${res.filename} locally.`, { tone: 'info' });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'WebM download failed.';
          toast.show(msg, { tone: 'error' });
        }
        return;
      }

      exportRunToken += 1;
      const runToken = exportRunToken;

      reviewStudio.setExportProgress(0, 'Preparing export worker…');
      store.setState({ appState: APP_STATES.EXPORTING }, { persist: false });

      try {
        const isWrapped = Boolean(state.reviewSession.isWrappedImport);
        const res = await exportManager.runExport({
          session: state.reviewSession,
          resolution: state.resolution,
          fps: state.fps,
          ...(isWrapped
            ? {
                outputDimensions: getCanvasDimensions(state.aspectRatio, state.resolution),
                composeFrameFn: (videoEl) => compositor.renderSourceFrame(videoEl),
              }
            : {}),
          ...opts,
          onProgress: (percent, stageText) => {
            if (runToken === exportRunToken) {
              reviewStudio.setExportProgress(percent, stageText);
            }
          },
        });

        if (runToken !== exportRunToken) return;

        if (store.getState().appState === APP_STATES.EXPORTING) {
          store.setState({ appState: APP_STATES.REVIEW }, { persist: false });
        }

        if (!res.cancelled && res.filename) {
          if (res.engine === 'wasm' && opts.format === 'mp4') {
            toast.show(
              res.audioDropped
                ? `Exported ${res.filename} via WASM H.264 fallback (video-only; use WebM Direct to keep audio).`
                : `Exported ${res.filename} locally via WASM H.264 fallback.`,
              { tone: 'warning', durationMs: 6500 }
            );
          } else {
            toast.show(`Exported ${res.filename} locally.`, { tone: 'info' });
          }
        }
      } catch (err) {
        if (runToken !== exportRunToken) return;
        if (store.getState().appState === APP_STATES.EXPORTING) {
          store.setState({ appState: APP_STATES.REVIEW }, { persist: false });
        }
        const msg = err instanceof Error ? err.message : 'Export failed.';
        toast.show(msg, { tone: 'error' });
      }
    },
  });

  // Global keyboard shortcuts (Z zoom, 1-4 quadrants, 5 center, 0 reset, P pause, Esc cancel/reset)
  const handleKeyDown = (/** @type {KeyboardEvent} */ event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = /** @type {HTMLElement | null} */ (event.target);
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    const appState = store.getState().appState;
    if (appState === APP_STATES.REVIEW || appState === APP_STATES.EXPORTING) return;

    const zoom = compositor.getZoomController();
    const key = event.key;

    if (key === 'Escape') {
      if (appState === APP_STATES.COUNTDOWN) {
        event.preventDefault();
        overlay.cancelCountdown();
      } else if (zoom.isZoomed()) {
        event.preventDefault();
        zoom.reset();
      }
      return;
    }

    if (key === 'z' || key === 'Z') {
      event.preventDefault();
      zoom.toggleZoom();
    } else if (key === '1' || key === '2' || key === '3' || key === '4' || key === '5' || key === '0') {
      event.preventDefault();
      zoom.focusQuadrant(/** @type {0 | 1 | 2 | 3 | 4 | 5} */ (Number(key)));
    } else if (
      (key === 'p' || key === 'P') &&
      (appState === APP_STATES.RECORDING || appState === APP_STATES.PAUSED)
    ) {
      event.preventDefault();
      togglePauseResume();
    }
  };
  window.addEventListener('keydown', handleKeyDown);

  // Slim Minimal Top Bar (52px)
  const logoIcon = createSvgIcon('0 0 24 24', 16, [
    'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6z',
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  ]);

  const lockIcon = createSvgIcon('0 0 24 24', 11, [
    'M7 11V7a5 5 0 0 1 10 0v4',
    'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z',
  ]);

  // Center Segmented Controls (Aspect Ratio + Resolution/FPS Popover)
  /** @type {Map<string, HTMLButtonElement>} */
  const topAspectBtns = new Map();
  const aspectTrack = el('div', {
    className: 'clipply-segmented',
    role: 'group',
    'aria-label': 'Aspect ratio presets',
  });
  for (const ratio of ASPECT_RATIOS) {
    const btn = el('button', {
      type: 'button',
      className: 'clipply-seg-btn',
      textContent: ratio.label,
      title: ratio.subtitle,
      onClick: () => store.setState({ aspectRatio: ratio.id }),
    });
    topAspectBtns.set(ratio.id, btn);
    aspectTrack.appendChild(btn);
  }

  /** @type {Map<string, HTMLButtonElement>} */
  const topResBtns = new Map();
  const resTrack = el('div', {
    className: 'clipply-segmented',
    style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  });
  for (const resOpt of RESOLUTIONS) {
    const btn = el('button', {
      type: 'button',
      className: 'clipply-seg-btn',
      textContent: resOpt.label,
      onClick: () => store.setState({ resolution: resOpt.id }),
    });
    topResBtns.set(resOpt.id, btn);
    resTrack.appendChild(btn);
  }

  /** @type {Map<number, HTMLButtonElement>} */
  const topFpsBtns = new Map();
  const fpsTrack = el('div', {
    className: 'clipply-segmented',
    style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  });
  for (const fpsOpt of FPS_OPTIONS) {
    const btn = el('button', {
      type: 'button',
      className: 'clipply-seg-btn',
      textContent: `${fpsOpt} fps`,
      onClick: () => store.setState({ fps: fpsOpt }),
    });
    topFpsBtns.set(fpsOpt, btn);
    fpsTrack.appendChild(btn);
  }

  const resSummaryText = el('span', { className: 'tabular-nums' });
  const resPopoverBtn = el(
    'button',
    {
      type: 'button',
      className: 'clipply-res-trigger',
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      onClick: (e) => {
        e.stopPropagation();
        const isOpen = resPopover.classList.toggle('is-open');
        resPopoverBtn.setAttribute('aria-expanded', String(isOpen));
      },
    },
    resSummaryText,
    createSvgIcon('0 0 24 24', 12, ['M6 9l6 6 6-6'])
  );

  const resPopover = el(
    'div',
    {
      className: 'clipply-res-popover',
      role: 'dialog',
      'aria-label': 'Output resolution and frame rate',
      onClick: (e) => e.stopPropagation(),
    },
    el('div', { className: 'clipply-section-label', textContent: 'Resolution' }),
    resTrack,
    el('div', { className: 'clipply-section-label', textContent: 'Frame Rate' }),
    fpsTrack
  );

  const closeResPopover = () => {
    resPopover.classList.remove('is-open');
    resPopoverBtn.setAttribute('aria-expanded', 'false');
  };
  document.addEventListener('click', closeResPopover);

  const resDropdownWrap = el(
    'div',
    { style: { position: 'relative' } },
    resPopoverBtn,
    resPopover
  );

  const topbarCenter = el(
    'div',
    { className: 'clipply-topbar-center' },
    aspectTrack,
    resDropdownWrap
  );

  // Right Actions (Secondary Select Screen + Primary Record)
  const canRecordInBrowser =
    capabilities.displayMedia && capabilities.mediaRecorder && capabilities.canvasCapture;

  const navImportInput = el('input', {
    type: 'file',
    accept: '.mp4,.webm,video/mp4,video/webm',
    style: { display: 'none' },
    onChange: (e) => {
      const input = /** @type {HTMLInputElement} */ (e.target);
      const file = input.files?.[0];
      input.value = '';
      if (file) {
        void importVideoFileFlow(file);
      }
    },
  });

  const navImportVideoBtn = el('button', {
    type: 'button',
    className: 'btn-secondary-outline',
    textContent: 'Import Video',
    onClick: () => {
      if (store.getState().hasImportedVideo) {
        clearImportedVideoFlow();
        toast.show('Cleared imported video.', { tone: 'info' });
      } else {
        navImportInput.click();
      }
    },
  });

  const navSelectScreenBtn = el('button', {
    type: 'button',
    className: 'btn-secondary-outline',
    textContent: 'Select Screen',
    disabled: !canRecordInBrowser,
    onClick: () => {
      if (store.getState().hasLiveScreen) {
        void releaseLivePreviewFlow();
      } else {
        void previewScreenOnlyFlow();
      }
    },
  });

  const navActionBtn = el('button', {
    type: 'button',
    className: 'btn-primary-dark',
    textContent: canRecordInBrowser ? 'Record' : 'Capture Unsupported',
    disabled: !canRecordInBrowser,
    onClick: () => {
      const state = store.getState();
      const current = state.appState;
      if (current === APP_STATES.IDLE && state.hasImportedVideo) {
        enterImportedReviewFlow();
      } else if (current === APP_STATES.IDLE) {
        void startCaptureFlow();
      } else if (current === APP_STATES.COUNTDOWN) {
        overlay.cancelCountdown();
      } else if (current === APP_STATES.RECORDING || current === APP_STATES.PAUSED) {
        void stopRecordingFlow();
      } else if (current === APP_STATES.REVIEW) {
        downloadReviewFlow();
      }
    },
  });

  const navbar = el(
    'header',
    { className: 'clipply-topbar' },
    navImportInput,
    el(
      'div',
      { className: 'flex items-center gap-2.5' },
      el('div', { className: 'clipply-brand-mark' }, logoIcon),
      el('span', { className: 'clipply-brand-title', textContent: 'Clipply' }),
      el('span', { className: 'clipply-local-badge' }, lockIcon, 'Local-Only')
    ),
    topbarCenter,
    el(
      'div',
      { className: 'flex items-center gap-2' },
      navImportVideoBtn,
      navSelectScreenBtn,
      navActionBtn
    )
  );

  // Sync top bar controls with current state
  const syncTopbar = (nextState) => {
    const isIdle = nextState.appState === APP_STATES.IDLE;
    const isWrappedReview =
      nextState.appState === APP_STATES.REVIEW && Boolean(nextState.reviewSession?.isWrappedImport);
    const isReviewOrExporting =
      nextState.appState === APP_STATES.REVIEW || nextState.appState === APP_STATES.EXPORTING;
    const allowFormatChanges = isIdle || isWrappedReview;

    topbarCenter.style.visibility =
      isReviewOrExporting && !isWrappedReview ? 'hidden' : 'visible';

    for (const [id, btn] of topAspectBtns.entries()) {
      btn.classList.toggle('is-active', nextState.aspectRatio === id);
      btn.setAttribute('aria-pressed', String(nextState.aspectRatio === id));
      btn.disabled = !allowFormatChanges;
    }

    for (const [id, btn] of topResBtns.entries()) {
      btn.classList.toggle('is-active', nextState.resolution === id);
      btn.disabled = !allowFormatChanges;
    }

    for (const [fps, btn] of topFpsBtns.entries()) {
      btn.classList.toggle('is-active', nextState.fps === fps);
      btn.disabled = !allowFormatChanges;
    }

    const { width, height } = getCanvasDimensions(nextState.aspectRatio, nextState.resolution);
    resSummaryText.textContent = `${nextState.resolution} · ${nextState.fps}fps · ${width}×${height}`;
    resPopoverBtn.disabled = !allowFormatChanges;
    if (!allowFormatChanges) closeResPopover();

    const captureReady =
      nextState.capabilities.displayMedia &&
      nextState.capabilities.mediaRecorder &&
      nextState.capabilities.canvasCapture;

    navImportVideoBtn.style.display = isIdle && !nextState.hasLiveScreen ? 'inline-flex' : 'none';
    navImportVideoBtn.textContent = nextState.hasImportedVideo ? 'Clear Video' : 'Import Video';

    navSelectScreenBtn.style.display = isIdle && !nextState.hasImportedVideo ? 'inline-flex' : 'none';
    navSelectScreenBtn.disabled = !captureReady;
    navSelectScreenBtn.textContent = nextState.hasLiveScreen ? 'Stop Preview' : 'Select Screen';

    if (!captureReady && !nextState.hasImportedVideo && !isReviewOrExporting) {
      navActionBtn.textContent = 'Capture Unsupported';
      navActionBtn.disabled = true;
      return;
    }
    navActionBtn.disabled = false;
    if (nextState.appState === APP_STATES.COUNTDOWN) {
      navActionBtn.textContent = 'Cancel Countdown';
    } else if (
      nextState.appState === APP_STATES.RECORDING ||
      nextState.appState === APP_STATES.PAUSED
    ) {
      navActionBtn.textContent = `Stop (${formatDuration(nextState.recordingElapsedMs)})`;
    } else if (nextState.appState === APP_STATES.REVIEW) {
      navActionBtn.textContent = 'Download Clip';
    } else if (nextState.appState === APP_STATES.EXPORTING) {
      navActionBtn.textContent = 'Exporting…';
      navActionBtn.disabled = true;
    } else if (nextState.hasImportedVideo) {
      navActionBtn.textContent = 'Edit & Export';
    } else {
      navActionBtn.textContent = nextState.hasLiveScreen ? 'Start (3-2-1)' : 'Record';
    }
  };

  syncTopbar(store.getState());
  const unsubscribeNav = store.subscribe(syncTopbar);

  const mainStageColumn = el(
    'div',
    { className: 'flex flex-col min-w-0 min-h-0 flex-1' },
    stage.getElement(),
    reviewStudio.getElement()
  );

  const workspace = el(
    'main',
    { className: 'clipply-workspace' },
    mainStageColumn,
    sidebar.getElement()
  );

  narrowPrompt.setVisible(false);
  const shell = el('div', { className: 'clipply-shell' }, navbar, workspace, narrowPrompt.element);
  mount.replaceChildren(shell);

  compositor.startPreviewLoop();

  const handleResize = () => {
    const env = evaluateEnvironment();
    const cur = store.getState().capabilities;
    const isMobile = env.mode === 'mobile-or-unsupported';
    if (cur.isMobile !== isMobile) {
      store.setState({ capabilities: { ...cur, isMobile } }, { persist: false });
    }

    const appState = store.getState().appState;
    if (env.mode === 'narrow-desktop' && appState === APP_STATES.IDLE) {
      narrowPrompt.updateWidth(env.viewportWidth);
      narrowPrompt.setVisible(true);
      compositor.stopPreviewLoop();
    } else if (env.mode === 'ready') {
      narrowPrompt.setVisible(false);
      if (appState === APP_STATES.IDLE) {
        compositor.startPreviewLoop();
      }
    }
  };
  window.addEventListener('resize', handleResize);

  if (!capabilities.displayMedia) {
    toast.show(
      'Screen Capture API (getDisplayMedia) is unavailable in this browser. Live preview remains active.',
      { tone: 'warning', durationMs: 6500 }
    );
  } else if (!capabilities.mediaRecorder || !capabilities.canvasCapture) {
    toast.show(
      'MediaRecorder or Canvas captureStream() is unavailable in this browser. Live preview remains active.',
      { tone: 'warning', durationMs: 6500 }
    );
  }

  window.addEventListener('beforeunload', () => {
    document.removeEventListener('click', closeResPopover);
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('resize', handleResize);
    unsubscribeAudioSync();
    unsubscribeNav();
    stopDurationTimer();
    exportManager.cancel();
    overlay.destroy();
    void recorderEngine.cancel();
    clearImportedVideoFlow();
    compositor.dispose();
    void audioMixer.dispose();
    captureManager.releaseAllStreams();
    store.dispose();
    stage.destroy();
    reviewStudio.destroy();
    sidebar.destroy();
    toast.destroy();
  });
}

void bootstrap();
