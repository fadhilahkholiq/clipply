/**
 * @fileoverview Local video file validator and hidden <video> loader for Wrap Mode.
 * Strictly validates local .mp4/.webm files (<= 500 MB), never uploads anywhere,
 * and ensures deterministic ObjectURL cleanup.
 */

export const MAX_IMPORT_VIDEO_BYTES = 500 * 1024 * 1024;
const ALLOWED_VIDEO_MIME_PREFIXES = ['video/mp4', 'video/webm'];
const ALLOWED_VIDEO_EXTENSIONS = ['.mp4', '.webm'];

/**
 * Validate whether a File is a supported local MP4 or WebM video within 500 MB.
 * @param {File} file
 */
export function validateImportedVideoFile(file) {
  if (!file) {
    throw new Error('No video file selected.');
  }
  if (file.size <= 0) {
    throw new Error('Selected video file is empty.');
  }
  if (file.size > MAX_IMPORT_VIDEO_BYTES) {
    throw new Error('Video exceeds the 500 MB local import limit.');
  }

  const lowerName = (file.name || '').toLowerCase();
  const hasAllowedExt = ALLOWED_VIDEO_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  const rawType = (file.type || '').toLowerCase().split(';')[0].trim();

  if (rawType) {
    if (!ALLOWED_VIDEO_MIME_PREFIXES.includes(rawType)) {
      throw new Error('Unsupported video format. Please choose an MP4 or WebM file.');
    }
  } else if (!hasAllowedExt) {
    throw new Error('Unsupported file extension. Please choose a .mp4 or .webm file.');
  }
}

/**
 * Load a validated local .mp4/.webm File into a muted looping <video> element.
 * Revokes the ObjectURL cleanly if decoding fails or times out.
 * @param {File} file
 * @param {number} [timeoutMs=10000]
 * @returns {Promise<{
 *   file: File,
 *   fileName: string,
 *   sizeBytes: number,
 *   mimeType: string,
 *   url: string,
 *   videoEl: HTMLVideoElement,
 *   width: number,
 *   height: number,
 *   durationSec: number
 * }>}
 */
export async function importLocalVideoFile(file, timeoutMs = 10000) {
  validateImportedVideoFile(file);

  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.autoplay = true;
  video.preload = 'auto';
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  video.src = url;

  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Timed out loading imported video metadata.'));
      }, timeoutMs);

      const onReady = async () => {
        if (settled) return;
        try {
          // Attempt muted autoplay for live preview; ignore promise rejection if browser blocks it
          await video.play().catch(() => {});
          if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) {
            settled = true;
            cleanup();
            resolve();
            return;
          }
          // Wait briefly for first decoded frame
          video.addEventListener(
            'canplay',
            () => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve();
            },
            { once: true }
          );
        } catch (err) {
          settled = true;
          cleanup();
          reject(err instanceof Error ? err : new Error('Unable to decode imported video.'));
        }
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('This video file could not be decoded by your browser.'));
      };

      const cleanup = () => {
        window.clearTimeout(timer);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('error', onError);
      };

      if (video.readyState >= 2) {
        void onReady();
      } else {
        video.addEventListener('loadeddata', onReady, { once: true });
        video.addEventListener('error', onError, { once: true });
      }
    });

    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      throw new Error('Imported file has no readable video track.');
    }

    const durationSec =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const lowerName = (file.name || '').toLowerCase();
    const fallbackMime = lowerName.endsWith('.webm') ? 'video/webm' : 'video/mp4';

    return {
      file,
      fileName: file.name || 'imported-video.mp4',
      sizeBytes: file.size,
      mimeType: file.type || fallbackMime,
      url,
      videoEl: video,
      width: video.videoWidth,
      height: video.videoHeight,
      durationSec,
    };
  } catch (err) {
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // Ignore cleanup errors
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
    throw err;
  }
}

/**
 * Release an imported video session and revoke its Blob ObjectURL cleanly.
 * @param {{ videoEl?: HTMLVideoElement | null, url?: string | null } | null | undefined} imported
 */
export function releaseImportedVideo(imported) {
  if (!imported) return;
  if (imported.videoEl) {
    try {
      imported.videoEl.pause();
      imported.videoEl.removeAttribute('src');
      imported.videoEl.load();
    } catch {
      // Ignore cleanup errors
    }
  }
  if (imported.url) {
    try {
      URL.revokeObjectURL(imported.url);
    } catch {
      // Ignore already-revoked URL
    }
  }
}
