/**
 * @fileoverview Lightweight pre-boot environment detector.
 * Distinguishes mobile / unsupported capture environments (skipping heavy studio boot)
 * from narrow desktop browser windows (< 900px, recoverable on resize).
 */

export const MIN_DESKTOP_STUDIO_WIDTH = 900;

/**
 * @typedef {'ready' | 'narrow-desktop' | 'mobile-or-unsupported'} EnvironmentMode
 */

/**
 * @typedef {Object} EnvironmentReport
 * @property {EnvironmentMode} mode
 * @property {boolean} hasDisplayMedia
 * @property {boolean} hasMediaRecorder
 * @property {boolean} hasCanvasCapture
 * @property {boolean} isMobileDevice
 * @property {number} viewportWidth
 */

/**
 * Inspect browser APIs, pointer type, UA, and viewport width without allocating
 * any canvas, worker, or IndexedDB resources.
 * @returns {EnvironmentReport}
 */
export function evaluateEnvironment() {
  const hasDisplayMedia = Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );
  const hasMediaRecorder =
    typeof window !== 'undefined' && typeof window.MediaRecorder === 'function';
  const hasCanvasCapture =
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;

  const isMobileUa =
    typeof navigator !== 'undefined' &&
    /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

  const isCoarseNarrow =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    viewportWidth < 768;

  const isMobileDevice = isMobileUa || isCoarseNarrow;

  if (!hasDisplayMedia || !hasMediaRecorder || !hasCanvasCapture || isMobileDevice) {
    return {
      mode: 'mobile-or-unsupported',
      hasDisplayMedia,
      hasMediaRecorder,
      hasCanvasCapture,
      isMobileDevice,
      viewportWidth,
    };
  }

  if (viewportWidth < MIN_DESKTOP_STUDIO_WIDTH) {
    return {
      mode: 'narrow-desktop',
      hasDisplayMedia,
      hasMediaRecorder,
      hasCanvasCapture,
      isMobileDevice: false,
      viewportWidth,
    };
  }

  return {
    mode: 'ready',
    hasDisplayMedia,
    hasMediaRecorder,
    hasCanvasCapture,
    isMobileDevice: false,
    viewportWidth,
  };
}
