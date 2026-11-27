/**
 * @fileoverview MediaRecorder engine with MIME type negotiation,
 * adaptive bitrates, and ordered IndexedDB chunk flushing.
 */

import { RECORDING_SIZE_WARNING_BYTES } from './chunk-storage.js';

/**
 * MIME type negotiation priority order (architecture.md §4.4).
 * Separated by audio presence so video-only streams never request an audio codec.
 * @type {readonly string[]}
 */
export const MIME_TYPE_PRIORITY = Object.freeze([
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/webm',
]);

/** @type {readonly string[]} */
export const VIDEO_ONLY_MIME_PRIORITY = Object.freeze([
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/mp4;codecs=avc1.42E01E',
  'video/webm',
]);

/**
 * Negotiate the best supported MediaRecorder MIME type.
 * @param {boolean} [hasAudio=true]
 * @returns {string}
 */
export function negotiateMimeType(hasAudio = true) {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return '';
  }
  const priorityList = hasAudio ? MIME_TYPE_PRIORITY : VIDEO_ONLY_MIME_PRIORITY;
  if (typeof window.MediaRecorder.isTypeSupported !== 'function') {
    return 'video/webm';
  }
  for (const candidate of priorityList) {
    if (window.MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

/**
 * Compute adaptive video bitrate from resolution and FPS.
 * @param {'1080p' | '720p'} resolution
 * @param {number} fps
 * @returns {number}
 */
export function getAdaptiveVideoBitrate(resolution, fps) {
  if (resolution === '1080p') {
    return fps >= 60 ? 8_000_000 : 5_000_000;
  }
  return fps >= 60 ? 5_000_000 : 3_000_000;
}

export class RecorderEngine {
  /**
   * @param {import('./chunk-storage.js').ChunkStorage} chunkStorage
   */
  constructor(chunkStorage) {
    this.chunkStorage = chunkStorage;

    /** @type {MediaRecorder | null} */
    this.mediaRecorder = null;
    /** @type {MediaStream | null} */
    this.canvasStream = null;
    /** @type {MediaStream | null} */
    this.compositeStream = null;

    /** @type {string} */
    this.sessionId = '';
    /** @type {string} */
    this.mimeType = 'video/webm';
    /** @type {number} */
    this.sequenceIndex = 0;
    /** @type {number} */
    this.totalBytes = 0;
    /** @type {boolean} */
    this.warnedSizeLimit = false;
    /** @type {boolean} */
    this.writeErrorNotified = false;

    /** @type {Promise<void>} */
    this.writeQueue = Promise.resolve();
    /** @type {Promise<void> | null} */
    this.stopPromise = null;
  }

  /**
   * Create MediaRecorder combining canvas.captureStream(fps) and optional mixed audio track.
   * @param {MediaStream} stream
   * @param {string} preferredMime
   * @param {number} videoBitsPerSecond
   * @param {boolean} hasAudio
   * @returns {MediaRecorder}
   */
  #createRecorder(stream, preferredMime, videoBitsPerSecond, hasAudio) {
    const baseOptions = {
      videoBitsPerSecond,
      ...(hasAudio ? { audioBitsPerSecond: 128_000 } : {}),
    };

    const priorityList = hasAudio ? MIME_TYPE_PRIORITY : VIDEO_ONLY_MIME_PRIORITY;
    const candidates = preferredMime
      ? [preferredMime, ...priorityList.filter((m) => m !== preferredMime)]
      : [...priorityList];

    for (const candidate of candidates) {
      if (
        typeof MediaRecorder.isTypeSupported === 'function' &&
        !MediaRecorder.isTypeSupported(candidate)
      ) {
        continue;
      }
      try {
        return new MediaRecorder(stream, { ...baseOptions, mimeType: candidate });
      } catch {
        // Try next candidate
      }
    }

    return new MediaRecorder(stream, baseOptions);
  }

  /**
   * Start chunked recording to IndexedDB (`timeslice: 1000ms`).
   * @param {Object} params
   * @param {HTMLCanvasElement} params.canvas
   * @param {MediaStreamTrack | null} [params.audioTrack]
   * @param {number} params.fps
   * @param {'1080p' | '720p'} params.resolution
   * @param {string} params.sessionId
   * @param {(totalBytes: number) => void} [params.onSizeWarning]
   * @param {(err: Error) => void} [params.onError]
   */
  start({
    canvas,
    audioTrack = null,
    fps,
    resolution,
    sessionId,
    onSizeWarning,
    onError,
  }) {
    if (typeof window.MediaRecorder !== 'function') {
      throw new Error('MediaRecorder API is unavailable in this browser.');
    }
    if (!canvas || typeof canvas.captureStream !== 'function') {
      throw new Error('Canvas captureStream() API is unavailable in this browser.');
    }

    this.sessionId = sessionId;
    this.sequenceIndex = 0;
    this.totalBytes = 0;
    this.warnedSizeLimit = false;
    this.writeErrorNotified = false;
    this.writeQueue = Promise.resolve();

    const canvasStream = canvas.captureStream(fps);
    this.canvasStream = canvasStream;

    const compositeStream = new MediaStream(canvasStream.getVideoTracks());
    const hasAudio = Boolean(audioTrack && audioTrack.readyState === 'live');
    if (hasAudio && audioTrack) {
      compositeStream.addTrack(audioTrack);
    }
    this.compositeStream = compositeStream;

    const preferredMime = negotiateMimeType(hasAudio);
    const videoBitrate = getAdaptiveVideoBitrate(resolution, fps);
    const recorder = this.#createRecorder(compositeStream, preferredMime, videoBitrate, hasAudio);

    this.mediaRecorder = recorder;
    this.mimeType = recorder.mimeType || preferredMime || 'video/webm';

    let resolveStop;
    this.stopPromise = new Promise((resolve) => {
      resolveStop = resolve;
    });

    recorder.addEventListener('dataavailable', (event) => {
      if (!event.data || event.data.size <= 0) return;

      const chunk = event.data;
      const seq = this.sequenceIndex;
      this.sequenceIndex += 1;
      this.totalBytes += chunk.size;

      if (!this.warnedSizeLimit && this.totalBytes >= RECORDING_SIZE_WARNING_BYTES) {
        this.warnedSizeLimit = true;
        onSizeWarning?.(this.totalBytes);
      }

      const targetSession = this.sessionId;
      this.writeQueue = this.writeQueue.then(() =>
        this.chunkStorage.saveChunk(targetSession, seq, chunk).catch((err) => {
          if (!this.writeErrorNotified) {
            this.writeErrorNotified = true;
            onError?.(err instanceof Error ? err : new Error('Failed to buffer chunk in IndexedDB.'));
          }
          throw err;
        })
      );
    });

    recorder.addEventListener('error', (event) => {
      const err =
        /** @type {any} */ (event).error instanceof Error
          ? /** @type {any} */ (event).error
          : new Error('MediaRecorder encountered an encoding error.');
      onError?.(err);
    });

    recorder.addEventListener(
      'stop',
      () => {
        resolveStop();
      },
      { once: true }
    );

    recorder.start(1000);
  }

  /**
   * Pause active MediaRecorder if currently recording.
   */
  pause() {
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      this.mediaRecorder.pause();
    }
  }

  /**
   * Resume paused MediaRecorder.
   */
  resume() {
    if (this.mediaRecorder && this.mediaRecorder.state === 'paused') {
      this.mediaRecorder.resume();
    }
  }

  /**
   * Stop recording, flush the final chunk to IndexedDB, and assemble the master Blob.
   * @returns {Promise<{
   *   sessionId: string,
   *   blob: Blob,
   *   mimeType: string,
   *   totalBytes: number,
   *   chunkCount: number
   * }>}
   */
  async stop() {
    const recorder = this.mediaRecorder;
    const activeSessionId = this.sessionId;
    const activeMimeType = this.mimeType;

    try {
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
        if (this.stopPromise) {
          await this.stopPromise;
        }
      }

      // Ensure final chunk write to IndexedDB finishes before assembly
      await this.writeQueue;

      const assembled = await this.chunkStorage.assembleSessionBlob(
        activeSessionId,
        activeMimeType
      );
      return {
        sessionId: activeSessionId,
        mimeType: activeMimeType,
        ...assembled,
      };
    } finally {
      this.#cleanupStreams();
    }
  }

  /**
   * Cancel recording and purge its IndexedDB chunks without assembling a review Blob.
   */
  async cancel() {
    const recorder = this.mediaRecorder;
    const activeSessionId = this.sessionId;

    try {
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
        if (this.stopPromise) {
          await this.stopPromise;
        }
      }
      await this.writeQueue.catch(() => {});
      if (activeSessionId) {
        await this.chunkStorage.deleteSession(activeSessionId).catch(() => {});
      }
    } finally {
      this.#cleanupStreams();
    }
  }

  /**
   * Stop internally created canvas capture stream tracks and clear references.
   */
  #cleanupStreams() {
    if (this.canvasStream) {
      for (const track of this.canvasStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
    }
    this.canvasStream = null;
    this.compositeStream = null;
    this.mediaRecorder = null;
    this.stopPromise = null;
  }
}
