/**
 * @fileoverview Manages getDisplayMedia (screen/tab + system audio),
 * optional getUserMedia (webcam + microphone), hidden <video> readiness,
 * native "Stop sharing" track-ended handling, and idempotent stream release.
 */

/**
 * Wait for a <video> element attached to a MediaStream to load metadata,
 * start playback, and expose non-zero videoWidth / videoHeight.
 * @param {MediaStream} stream
 * @param {number} [timeoutMs=8000]
 * @returns {Promise<HTMLVideoElement>}
 */
async function createReadyHiddenVideo(stream, timeoutMs = 8000) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  video.srcObject = stream;

  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Timed out waiting for video stream metadata.'));
    }, timeoutMs);

    const onLoaded = async () => {
      if (settled) return;
      try {
        await video.play();
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          settled = true;
          cleanup();
          resolve();
        } else {
          // Wait briefly for first decoded dimensions if metadata reported 0
          const checkDims = () => {
            if (settled) return;
            if (video.videoWidth > 0 && video.videoHeight > 0) {
              settled = true;
              cleanup();
              resolve();
            } else {
              window.requestAnimationFrame(checkDims);
            }
          };
          window.requestAnimationFrame(checkDims);
        }
      } catch (err) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('Failed to start video element playback.'));
      }
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Video element failed to load capture stream.'));
    };

    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
    };

    if (video.readyState >= 1) {
      void onLoaded();
    } else {
      video.addEventListener('loadedmetadata', onLoaded, { once: true });
      video.addEventListener('error', onError, { once: true });
    }
  });

  return video;
}

/**
 * Stop all tracks on a MediaStream safely.
 * @param {MediaStream | null} stream
 */
function stopMediaStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}

/**
 * Detach and pause a hidden <video> element safely.
 * @param {HTMLVideoElement | null} video
 */
function releaseVideoElement(video) {
  if (!video) return;
  try {
    video.pause();
  } catch {
    // Ignore pause errors
  }
  video.srcObject = null;
}

export class CaptureManager {
  constructor() {
    /** @type {MediaStream | null} */
    this.screenStream = null;
    /** @type {MediaStream | null} */
    this.webcamStream = null;
    /** @type {MediaStream | null} */
    this.micStream = null;

    /** @type {HTMLVideoElement | null} */
    this.screenVideoEl = null;
    /** @type {HTMLVideoElement | null} */
    this.webcamVideoEl = null;

    /** @type {MediaStreamTrack | null} */
    this.screenVideoTrack = null;
    /** @type {(() => void) | null} */
    this.boundTrackEndedHandler = null;
  }

  /**
   * Acquire standalone microphone stream for live pre-recording VU metering in IDLE state.
   * @returns {Promise<MediaStreamTrack | null>}
   */
  async ensureMicPreview() {
    const existing = this.micStream?.getAudioTracks()[0] ?? null;
    if (existing && existing.readyState === 'live') {
      return existing;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return null;
    }
    stopMediaStream(this.micStream);
    this.micStream = null;
    const micStream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.micStream = micStream;
    return micStream.getAudioTracks()[0] ?? null;
  }

  /**
   * Release standalone microphone preview stream cleanly.
   */
  releaseMicPreview() {
    stopMediaStream(this.micStream);
    this.micStream = null;
  }

  /**
   * Return the captured displaySurface ('monitor' | 'window' | 'browser' | null).
   * @returns {string | null}
   */
  getDisplaySurface() {
    return this.screenVideoTrack?.getSettings?.().displaySurface ?? null;
  }

  /**
   * Acquire screen capture (and optional webcam + microphone streams).
   * Guarantees idempotent cleanup if getDisplayMedia fails or is cancelled.
   * @param {Object} options
   * @param {boolean} options.includeSystemAudio
   * @param {boolean} options.includeWebcam
   * @param {boolean} options.includeMic
   * @param {() => void} [options.onScreenEnded]
   * @param {(warning: string) => void} [options.onWarning]
   * @returns {Promise<{
   *   screenVideoEl: HTMLVideoElement,
   *   webcamVideoEl: HTMLVideoElement | null,
   *   systemAudioTrack: MediaStreamTrack | null,
   *   micAudioTrack: MediaStreamTrack | null,
   *   displaySurface: string | null
   * }>}
   */
  async startCapture({
    includeSystemAudio,
    includeWebcam,
    includeMic,
    onScreenEnded,
    onWarning,
  }) {
    // Reuse an already-live IDLE mic preview stream if mic remains enabled
    const reusableMicStream =
      includeMic && this.micStream?.getAudioTracks()[0]?.readyState === 'live'
        ? this.micStream
        : null;
    if (reusableMicStream) {
      this.micStream = null;
    }

    // Clean up any leftover streams from prior sessions first
    this.releaseAllStreams();

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      throw new Error('Screen Capture API (getDisplayMedia) is not supported in this browser.');
    }

    try {
      /** @type {any} */
      const displayConstraints = {
        video: {
          frameRate: { ideal: 60 },
          displaySurface: 'browser',
        },
        audio: Boolean(includeSystemAudio),
        selfBrowserSurface: 'exclude',
      };

      /** @type {any} */
      let captureController = null;
      if (typeof window !== 'undefined' && 'CaptureController' in window) {
        try {
          captureController = new window.CaptureController();
          displayConstraints.controller = captureController;
        } catch {
          captureController = null;
        }
      }

      try {
        this.screenStream = await navigator.mediaDevices.getDisplayMedia(displayConstraints);
      } catch (constraintErr) {
        // Retry with minimal constraints if a browser rejects optional hints (audio / selfBrowserSurface / controller)
        if (
          (constraintErr instanceof DOMException &&
            (constraintErr.name === 'NotSupportedError' ||
              constraintErr.name === 'OverconstrainedError')) ||
          constraintErr instanceof TypeError
        ) {
          captureController = null;
          this.screenStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
        } else {
          throw constraintErr;
        }
      }

      // Must run synchronously after getDisplayMedia resolves (before awaiting metadata/play)
      if (captureController && typeof captureController.setFocusBehavior === 'function') {
        const displaySurface = this.screenStream.getVideoTracks()[0]?.getSettings?.().displaySurface;
        if (displaySurface === 'window' || displaySurface === 'browser') {
          try {
            captureController.setFocusBehavior('no-focus-change');
          } catch {
            // Ignore InvalidStateError if the browser/surface disallows focus control
          }
        }
      }

      this.screenVideoEl = await createReadyHiddenVideo(this.screenStream);

      const videoTrack = this.screenStream.getVideoTracks()[0] ?? null;
      this.screenVideoTrack = videoTrack;

      if (videoTrack && typeof onScreenEnded === 'function') {
        this.boundTrackEndedHandler = () => {
          onScreenEnded();
        };
        videoTrack.addEventListener('ended', this.boundTrackEndedHandler, { once: true });
      }
      if (!this.screenStream || this.screenVideoTrack?.readyState === 'ended') {
        this.releaseAllStreams();
        throw new Error('Screen capture ended before setup completed.');
      }
    } catch (err) {
      stopMediaStream(reusableMicStream);
      this.releaseAllStreams();
      if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
        throw new Error('Screen capture permission was cancelled.');
      }
      if (
        (err instanceof DOMException &&
          (err.name === 'NotSupportedError' || err.name === 'SecurityError')) ||
        err instanceof TypeError
      ) {
        const unsupportedErr = /** @type {Error & { code?: string }} */ (
          new Error(
            'Screen capture (getDisplayMedia) is unsupported or blocked in this browser. Open Clipply in desktop Chrome, Edge, Firefox, or macOS Safari to record.'
          )
        );
        unsupportedErr.code = 'DISPLAY_CAPTURE_UNSUPPORTED';
        throw unsupportedErr;
      }
      throw err instanceof Error ? err : new Error('Failed to start screen capture.');
    }

    // Optional webcam capture (non-fatal if denied/unavailable)
    if (includeWebcam && navigator.mediaDevices?.getUserMedia) {
      try {
        const webcamStream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 480 },
            height: { ideal: 480 },
            facingMode: 'user',
          },
          audio: false,
        });
        // Guard against screen share ending while user responded to camera permission
        if (!this.screenStream || this.screenVideoTrack?.readyState === 'ended') {
          stopMediaStream(webcamStream);
          this.releaseAllStreams();
          throw new Error('Screen capture ended before setup completed.');
        }
        this.webcamStream = webcamStream;
        this.webcamVideoEl = await createReadyHiddenVideo(this.webcamStream);
      } catch (err) {
        if (!this.screenStream) {
          throw err;
        }
        stopMediaStream(this.webcamStream);
        this.webcamStream = null;
        this.webcamVideoEl = null;
        onWarning?.('Webcam access was denied or unavailable. Recording without camera overlay.');
      }
    }

    // Optional microphone capture (non-fatal if denied/unavailable)
    if (includeMic && reusableMicStream) {
      this.micStream = reusableMicStream;
    } else if (includeMic && navigator.mediaDevices?.getUserMedia) {
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (!this.screenStream || this.screenVideoTrack?.readyState === 'ended') {
          stopMediaStream(micStream);
          this.releaseAllStreams();
          throw new Error('Screen capture ended before setup completed.');
        }
        this.micStream = micStream;
      } catch (err) {
        if (!this.screenStream) {
          throw err;
        }
        stopMediaStream(this.micStream);
        this.micStream = null;
        onWarning?.('Microphone access was denied or unavailable. Recording without mic audio.');
      }
    }

    if (!this.screenStream || !this.screenVideoEl) {
      this.releaseAllStreams();
      throw new Error('Screen capture ended before setup completed.');
    }

    const systemAudioTrack = this.screenStream.getAudioTracks()[0] ?? null;
    if (includeSystemAudio && !systemAudioTrack) {
      onWarning?.(
        'No system/tab audio track was shared. Chrome/Edge tab sharing supports audio; Firefox, Safari, or window shares may record video only.'
      );
    }
    const micAudioTrack = this.micStream?.getAudioTracks()[0] ?? null;

    return {
      screenVideoEl: this.screenVideoEl,
      webcamVideoEl: this.webcamVideoEl,
      systemAudioTrack,
      micAudioTrack,
      displaySurface: this.getDisplaySurface(),
    };
  }

  /**
   * Idempotently stop every MediaStreamTrack and clear hidden <video> elements.
   */
  releaseAllStreams() {
    if (this.screenVideoTrack && this.boundTrackEndedHandler) {
      this.screenVideoTrack.removeEventListener('ended', this.boundTrackEndedHandler);
    }
    this.boundTrackEndedHandler = null;
    this.screenVideoTrack = null;

    releaseVideoElement(this.screenVideoEl);
    releaseVideoElement(this.webcamVideoEl);
    this.screenVideoEl = null;
    this.webcamVideoEl = null;

    stopMediaStream(this.screenStream);
    stopMediaStream(this.webcamStream);
    stopMediaStream(this.micStream);

    this.screenStream = null;
    this.webcamStream = null;
    this.micStream = null;
  }
}
