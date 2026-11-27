/**
 * @fileoverview Lightweight reactive pub/sub store and localStorage persistence.
 */

import {
  ASPECT_RATIOS,
  FPS_OPTIONS,
  GRADIENT_PRESETS,
  MOCKUP_STYLES,
  RESOLUTIONS,
} from './presets.js';

/**
 * Application state machine constants matching architecture.md §3.
 * @readonly
 * @enum {string}
 */
export const APP_STATES = Object.freeze({
  IDLE: 'IDLE',
  COUNTDOWN: 'COUNTDOWN',
  RECORDING: 'RECORDING',
  PAUSED: 'PAUSED',
  REVIEW: 'REVIEW',
  EXPORTING: 'EXPORTING',
});

export const PREFS_STORAGE_KEY = 'clipply_prefs_v1';

/**
 * @typedef {Object} BackgroundSettings
 * @property {'gradient' | 'solid' | 'image'} type
 * @property {string} presetId
 * @property {string} solidColor
 * @property {number} grain
 */

/**
 * @typedef {Object} MockupSettings
 * @property {'macos-dark' | 'macos-light' | 'minimal-glass' | 'borderless' | 'phone-minimal'} style
 * @property {number} padding
 * @property {number} borderRadius
 * @property {number} shadowIntensity
 * @property {boolean} showUrlBar
 * @property {string} customUrl
 * @property {number} cropTop
 * @property {number} cropBottom
 * @property {number} cropLeft
 * @property {number} cropRight
 */

/**
 * @typedef {Object} WebcamSettings
 * @property {boolean} enabled
 * @property {'circle' | 'squircle'} shape
 * @property {'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'} corner
 * @property {number} size
 */

/**
 * @typedef {Object} AudioSettings
 * @property {boolean} systemEnabled
 * @property {boolean} micEnabled
 * @property {boolean} voiceCleanup
 */

/**
 * @typedef {Object} WatermarkSettings
 * @property {'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'} corner
 * @property {number} size
 * @property {number} opacity
 */

/**
 * @typedef {Object} StudioPreferences
 * @property {'16:9' | '1:1' | '9:16' | '4:3'} aspectRatio
 * @property {'1080p' | '720p'} resolution
 * @property {number} fps
 * @property {BackgroundSettings} background
 * @property {MockupSettings} mockup
 * @property {WebcamSettings} webcam
 * @property {AudioSettings} audio
 * @property {WatermarkSettings} watermark
 */

/**
 * @typedef {Object} BrowserCapabilities
 * @property {boolean} displayMedia
 * @property {boolean} webCodecs
 * @property {boolean} webCodecsH264
 * @property {boolean} documentPiP
 * @property {boolean} mediaRecorder
 * @property {boolean} canvasCapture
 * @property {boolean} isMobile
 */

/**
 * @typedef {Object} ReviewSession
 * @property {string} sessionId
 * @property {Blob} blob
 * @property {string} mimeType
 * @property {string} url
 * @property {number} totalBytes
 * @property {number} chunkCount
 * @property {number} durationMs
 * @property {boolean} [isWrappedImport]
 */

/**
 * @typedef {Object} LiveAudioState
 * @property {number} systemGain
 * @property {number} micGain
 * @property {boolean} systemMuted
 * @property {boolean} micMuted
 * @property {boolean} hasSystemAudio
 * @property {boolean} hasMicAudio
 */

/**
 * @typedef {StudioPreferences & {
 *   appState: string,
 *   hasLiveScreen: boolean,
 *   recordingElapsedMs: number,
 *   audioLiveState: LiveAudioState,
 *   reviewSession: ReviewSession | null,
 *   customImageBitmap: ImageBitmap | null,
 *   customImageName: string,
 *   customImageVersion: number,
 *   watermarkBitmap: ImageBitmap | null,
 *   watermarkName: string,
 *   watermarkVersion: number,
 *   capabilities: BrowserCapabilities
 * }} AppState
 */

/**
 * Return a fresh copy of the default persisted preferences.
 * Schema aligns strictly with architecture.md §8 (`clipply_prefs_v1`).
 * @returns {StudioPreferences}
 */
export function createDefaultPreferences() {
  return {
    aspectRatio: '16:9',
    resolution: '1080p',
    fps: 30,
    background: {
      type: 'gradient',
      presetId: 'sunset-mesh',
      solidColor: '#1b1938',
      grain: 0.08,
    },
    mockup: {
      style: 'macos-dark',
      padding: 64,
      borderRadius: 16,
      shadowIntensity: 0.45,
      showUrlBar: true,
      customUrl: 'app.yourproduct.com',
      cropTop: 0,
      cropBottom: 0,
      cropLeft: 0,
      cropRight: 0,
    },
    webcam: {
      enabled: false,
      shape: 'circle',
      corner: 'bottom-right',
      size: 160,
    },
    audio: {
      systemEnabled: true,
      micEnabled: false,
      voiceCleanup: true,
    },
    watermark: {
      corner: 'bottom-right',
      size: 48,
      opacity: 0.85,
    },
  };
}

/**
 * Clamp a numeric value within [min, max].
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function clampNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * Validate and sanitize persisted preferences loaded from localStorage or imported profiles.
 * Never restores transient 'image' type without an active ImageBitmap.
 * @param {unknown} raw
 * @returns {StudioPreferences}
 */
export function sanitizePreferences(raw) {
  const defaults = createDefaultPreferences();
  if (!raw || typeof raw !== 'object') return defaults;

  const data = /** @type {Record<string, any>} */ (raw);

  const validAspect = ASPECT_RATIOS.some((a) => a.id === data.aspectRatio)
    ? data.aspectRatio
    : defaults.aspectRatio;
  const validRes = RESOLUTIONS.some((r) => r.id === data.resolution)
    ? data.resolution
    : defaults.resolution;
  const validFps = FPS_OPTIONS.includes(data.fps) ? data.fps : defaults.fps;

  const rawBg = data.background && typeof data.background === 'object' ? data.background : {};
  const validBgType =
    rawBg.type === 'gradient' || rawBg.type === 'solid' ? rawBg.type : defaults.background.type;
  const validPresetId = GRADIENT_PRESETS.some((p) => p.id === rawBg.presetId)
    ? rawBg.presetId
    : defaults.background.presetId;
  const validSolidColor =
    typeof rawBg.solidColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawBg.solidColor)
      ? rawBg.solidColor
      : defaults.background.solidColor;
  const validGrain = clampNumber(rawBg.grain, 0, 0.25, defaults.background.grain);

  const rawMockup = data.mockup && typeof data.mockup === 'object' ? data.mockup : {};
  const validStyle = MOCKUP_STYLES.some((s) => s.id === rawMockup.style)
    ? rawMockup.style
    : defaults.mockup.style;
  const validCustomUrl =
    typeof rawMockup.customUrl === 'string'
      ? rawMockup.customUrl.slice(0, 120)
      : defaults.mockup.customUrl;

  const rawWebcam = data.webcam && typeof data.webcam === 'object' ? data.webcam : {};
  const validShape =
    rawWebcam.shape === 'circle' || rawWebcam.shape === 'squircle'
      ? rawWebcam.shape
      : defaults.webcam.shape;
  const validCorner = ['bottom-right', 'bottom-left', 'top-right', 'top-left'].includes(
    rawWebcam.corner
  )
    ? rawWebcam.corner
    : defaults.webcam.corner;

  const rawAudio = data.audio && typeof data.audio === 'object' ? data.audio : {};
  const rawWatermark = data.watermark && typeof data.watermark === 'object' ? data.watermark : {};
  const validWmCorner = ['bottom-right', 'bottom-left', 'top-right', 'top-left'].includes(
    rawWatermark.corner
  )
    ? rawWatermark.corner
    : defaults.watermark.corner;

  return {
    aspectRatio: validAspect,
    resolution: validRes,
    fps: validFps,
    background: {
      type: validBgType,
      presetId: validPresetId,
      solidColor: validSolidColor,
      grain: validGrain,
    },
    mockup: {
      style: validStyle,
      padding: clampNumber(rawMockup.padding, 0, 140, defaults.mockup.padding),
      borderRadius: clampNumber(rawMockup.borderRadius, 0, 36, defaults.mockup.borderRadius),
      shadowIntensity: clampNumber(
        rawMockup.shadowIntensity,
        0,
        1,
        defaults.mockup.shadowIntensity
      ),
      showUrlBar:
        typeof rawMockup.showUrlBar === 'boolean'
          ? rawMockup.showUrlBar
          : defaults.mockup.showUrlBar,
      customUrl: validCustomUrl,
      cropTop: clampNumber(rawMockup.cropTop, 0, 600, defaults.mockup.cropTop),
      cropBottom: clampNumber(rawMockup.cropBottom, 0, 600, defaults.mockup.cropBottom),
      cropLeft: clampNumber(rawMockup.cropLeft, 0, 600, defaults.mockup.cropLeft),
      cropRight: clampNumber(rawMockup.cropRight, 0, 600, defaults.mockup.cropRight),
    },
    webcam: {
      enabled:
        typeof rawWebcam.enabled === 'boolean' ? rawWebcam.enabled : defaults.webcam.enabled,
      shape: validShape,
      corner: validCorner,
      size: clampNumber(rawWebcam.size, 96, 260, defaults.webcam.size),
    },
    audio: {
      systemEnabled:
        typeof rawAudio.systemEnabled === 'boolean'
          ? rawAudio.systemEnabled
          : defaults.audio.systemEnabled,
      micEnabled:
        typeof rawAudio.micEnabled === 'boolean' ? rawAudio.micEnabled : defaults.audio.micEnabled,
      voiceCleanup:
        typeof rawAudio.voiceCleanup === 'boolean'
          ? rawAudio.voiceCleanup
          : defaults.audio.voiceCleanup,
    },
    watermark: {
      corner: validWmCorner,
      size: clampNumber(rawWatermark.size, 24, 120, defaults.watermark.size),
      opacity: clampNumber(rawWatermark.opacity, 0.15, 1, defaults.watermark.opacity),
    },
  };
}

/**
 * Safely load preferences from localStorage.
 * @returns {StudioPreferences}
 */
function loadPreferences() {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return createDefaultPreferences();
    return sanitizePreferences(JSON.parse(raw));
  } catch {
    return createDefaultPreferences();
  }
}

/**
 * Extract clean JSON-serializable preferences from the active AppState.
 * @param {AppState | StudioPreferences} state
 * @returns {StudioPreferences}
 */
export function extractPersistablePreferences(state) {
  return {
    aspectRatio: state.aspectRatio,
    resolution: state.resolution,
    fps: state.fps,
    background: {
      type: state.background.type === 'image' ? 'gradient' : state.background.type,
      presetId: state.background.presetId,
      solidColor: state.background.solidColor,
      grain: state.background.grain,
    },
    mockup: { ...state.mockup },
    webcam: { ...state.webcam },
    audio: { ...state.audio },
    watermark: { ...state.watermark },
  };
}

/**
 * Safely persist non-sensitive preferences under `clipply_prefs_v1`.
 * @param {AppState} state
 */
function persistPreferences(state) {
  try {
    const payload = extractPersistablePreferences(state);
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode errors cleanly
  }
}

/**
 * Create a reactive pub/sub store instance.
 * @param {Partial<BrowserCapabilities>} [initialCapabilities]
 */
export function createStore(initialCapabilities = {}) {
  const prefs = loadPreferences();

  /** @type {AppState} */
  let state = {
    ...prefs,
    appState: APP_STATES.IDLE,
    hasLiveScreen: false,
    hasImportedVideo: false,
    importedVideoName: '',
    recordingElapsedMs: 0,
    audioLiveState: {
      systemGain: 1,
      micGain: 1,
      systemMuted: false,
      micMuted: false,
      hasSystemAudio: false,
      hasMicAudio: false,
    },
    reviewSession: null,
    customImageBitmap: null,
    customImageName: '',
    customImageVersion: 0,
    watermarkBitmap: null,
    watermarkName: '',
    watermarkVersion: 0,
    capabilities: {
      displayMedia: Boolean(initialCapabilities.displayMedia),
      webCodecs: Boolean(initialCapabilities.webCodecs),
      webCodecsH264: Boolean(initialCapabilities.webCodecsH264),
      documentPiP: Boolean(initialCapabilities.documentPiP),
      mediaRecorder: Boolean(initialCapabilities.mediaRecorder),
      canvasCapture: Boolean(initialCapabilities.canvasCapture),
      isMobile: Boolean(initialCapabilities.isMobile),
    },
  };

  /** @type {Set<(nextState: AppState, prevState: AppState) => void>} */
  const listeners = new Set();

  /**
   * Read the current immutable-convention snapshot.
   * @returns {AppState}
   */
  function getState() {
    return state;
  }

  /**
   * Commit next state, persist preferences if changed, and notify listeners.
   * @param {Partial<AppState> | ((prev: AppState) => Partial<AppState>)} patchOrFn
   * @param {{ persist?: boolean }} [options]
   */
  function setState(patchOrFn, options = { persist: true }) {
    const prevState = state;
    const patch = typeof patchOrFn === 'function' ? patchOrFn(prevState) : patchOrFn;
    if (!patch || typeof patch !== 'object') return;

    state = { ...prevState, ...patch };

    if (options.persist !== false) {
      persistPreferences(state);
    }

    for (const listener of listeners) {
      listener(state, prevState);
    }
  }

  /**
   * Helper to update a nested preference group (`background`, `mockup`, `webcam`, `audio`, `watermark`).
   * @template {'background' | 'mockup' | 'webcam' | 'audio' | 'watermark'} K
   * @param {K} group
   * @param {Partial<AppState[K]>} patch
   */
  function updateGroup(group, patch) {
    setState((prev) => ({
      [group]: {
        ...prev[group],
        ...patch,
      },
    }));
  }

  /**
   * Set or replace the custom uploaded background ImageBitmap, closing the prior bitmap cleanly.
   * @param {ImageBitmap | null} bitmap
   * @param {string} [fileName]
   */
  function setCustomBackgroundImage(bitmap, fileName = '') {
    const prevBitmap = state.customImageBitmap;
    if (prevBitmap && prevBitmap !== bitmap) {
      try {
        prevBitmap.close();
      } catch {
        // Already closed
      }
    }

    setState(
      (prev) => ({
        customImageBitmap: bitmap,
        customImageName: bitmap ? fileName : '',
        customImageVersion: prev.customImageVersion + 1,
        background: {
          ...prev.background,
          type: bitmap ? 'image' : prev.background.type === 'image' ? 'gradient' : prev.background.type,
        },
      }),
      { persist: true }
    );
  }

  /**
   * Set or replace the brand watermark ImageBitmap, closing the prior bitmap cleanly.
   * @param {ImageBitmap | null} bitmap
   * @param {string} [fileName]
   */
  function setWatermarkImage(bitmap, fileName = '') {
    const prevBitmap = state.watermarkBitmap;
    if (prevBitmap && prevBitmap !== bitmap) {
      try {
        prevBitmap.close();
      } catch {
        // Already closed
      }
    }

    setState(
      (prev) => ({
        watermarkBitmap: bitmap,
        watermarkName: bitmap ? fileName : '',
        watermarkVersion: prev.watermarkVersion + 1,
      }),
      { persist: false }
    );
  }

  /**
   * Set or clear the review session, revoking any previous ObjectURL cleanly.
   * @param {ReviewSession | null} session
   */
  function setReviewSession(session) {
    const prevUrl = state.reviewSession?.url;
    if (prevUrl && prevUrl !== session?.url) {
      try {
        URL.revokeObjectURL(prevUrl);
      } catch {
        // Ignore already-revoked URL
      }
    }
    setState({ reviewSession: session }, { persist: false });
  }

  /**
   * Reset all studio preferences back to defaults while closing any uploaded bitmaps.
   */
  function resetPreferences() {
    const prevBitmap = state.customImageBitmap;
    if (prevBitmap) {
      try {
        prevBitmap.close();
      } catch {
        // Already closed
      }
    }
    const prevWm = state.watermarkBitmap;
    if (prevWm) {
      try {
        prevWm.close();
      } catch {
        // Already closed
      }
    }
    const defaults = createDefaultPreferences();
    setState(
      {
        ...defaults,
        customImageBitmap: null,
        customImageName: '',
        customImageVersion: state.customImageVersion + 1,
        watermarkBitmap: null,
        watermarkName: '',
        watermarkVersion: state.watermarkVersion + 1,
      },
      { persist: true }
    );
  }

  /**
   * Subscribe to store updates. Returns an unsubscribe function.
   * @param {(nextState: AppState, prevState: AppState) => void} listener
   * @returns {() => void}
   */
  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /**
   * Release in-memory ImageBitmap and ObjectURL resources without modifying localStorage.
   */
  function dispose() {
    if (state.customImageBitmap) {
      try {
        state.customImageBitmap.close();
      } catch {
        // Already closed
      }
    }
    if (state.watermarkBitmap) {
      try {
        state.watermarkBitmap.close();
      } catch {
        // Already closed
      }
    }
    if (state.reviewSession?.url) {
      try {
        URL.revokeObjectURL(state.reviewSession.url);
      } catch {
        // Already revoked
      }
    }
    listeners.clear();
  }

  return {
    getState,
    setState,
    updateGroup,
    setCustomBackgroundImage,
    setWatermarkImage,
    setReviewSession,
    resetPreferences,
    dispose,
    subscribe,
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
