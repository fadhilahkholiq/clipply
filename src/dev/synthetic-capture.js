/**
 * @fileoverview Strictly DEV-only synthetic MediaStream harness (`?mockCapture=1`).
 * Generates genuine canvas-backed screen/webcam video tracks and Web Audio
 * OscillatorNode tracks without OS permissions, and exposes `window.__clipplyTest`.
 * Completely tree-shaken out of production `dist/` builds via `import.meta.env.DEV`.
 */

/**
 * Create a low-gain Web Audio OscillatorNode routed to a MediaStreamTrack.
 * @param {number} frequencyHz
 * @param {number} [gainValue=0.02]
 * @returns {{ track: MediaStreamTrack | null, cleanup: () => void }}
 */
function createSyntheticAudioTrack(frequencyHz, gainValue = 0.02) {
  const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
  if (!AudioCtx) {
    return { track: null, cleanup: () => {} };
  }

  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = frequencyHz;

  const gain = ctx.createGain();
  gain.gain.value = gainValue;

  const dest = ctx.createMediaStreamDestination();
  osc.connect(gain);
  gain.connect(dest);
  osc.start();

  const track = dest.stream.getAudioTracks()[0] ?? null;
  const cleanup = () => {
    try {
      osc.stop();
      osc.disconnect();
      gain.disconnect();
      dest.disconnect();
    } catch {
      // Ignore already stopped
    }
    if (ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  };

  return { track, cleanup };
}

/**
 * Create an animated 1280x720 synthetic screen capture stream (moving grid + timestamp + frame counter).
 * @param {boolean} includeAudio
 */
function createSyntheticScreenStream(includeAudio) {
  const width = 1280;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  let frame = 0;
  const drawFrame = () => {
    if (!ctx) return;
    frame += 1;

    ctx.fillStyle = '#14122b';
    ctx.fillRect(0, 0, width, height);

    // Moving grid
    const gridSpacing = 48;
    const offset = (frame * 2) % gridSpacing;
    ctx.strokeStyle = 'rgba(201, 180, 250, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = offset; x < width; x += gridSpacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = offset; y < height; y += gridSpacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    // Animated accent sweep bar
    const barX = ((frame * 8) % (width + 240)) - 240;
    ctx.fillStyle = 'rgba(21, 85, 85, 0.45)';
    ctx.fillRect(barX, 260, 240, 200);

    // Header & live telemetry text
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 42px system-ui, sans-serif';
    ctx.fillText('Clipply Synthetic Screen Source', 64, 140);

    ctx.fillStyle = '#c9b4fa';
    ctx.font = '600 28px monospace';
    ctx.fillText(`Frame #${String(frame).padStart(5, '0')}`, 64, 210);
    ctx.fillText(`UTC ${new Date().toISOString()}`, 64, 255);
  };

  drawFrame();
  const timerId = window.setInterval(drawFrame, 33);

  const stream = canvas.captureStream(30);
  const videoTrack = stream.getVideoTracks()[0] ?? null;

  let audioCleanup = () => {};
  if (includeAudio) {
    const sysAudio = createSyntheticAudioTrack(220, 0.02);
    if (sysAudio.track) {
      stream.addTrack(sysAudio.track);
    }
    audioCleanup = sysAudio.cleanup;
  }

  let cleaned = false;
  const cleanupAll = () => {
    if (cleaned) return;
    cleaned = true;
    window.clearInterval(timerId);
    audioCleanup();
    canvas.width = 0;
    canvas.height = 0;
  };

  if (videoTrack) {
    const origStop = videoTrack.stop.bind(videoTrack);
    videoTrack.stop = () => {
      cleanupAll();
      origStop();
    };
  }

  return { stream, videoTrack, cleanupAll };
}

/**
 * Create an animated 480x480 synthetic webcam avatar stream.
 */
function createSyntheticWebcamStream() {
  const size = 480;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { alpha: false });

  let tick = 0;
  const drawAvatar = () => {
    if (!ctx) return;
    tick += 1;

    ctx.fillStyle = '#0e3030';
    ctx.fillRect(0, 0, size, size);

    const pulse = 18 + Math.sin(tick * 0.15) * 10;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 130 + pulse, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(201, 180, 250, 0.24)';
    ctx.fill();

    // Head
    ctx.beginPath();
    ctx.arc(size / 2, 185, 64, 0, Math.PI * 2);
    ctx.fillStyle = '#c9b4fa';
    ctx.fill();

    // Shoulders
    ctx.beginPath();
    ctx.arc(size / 2, 370, 118, Math.PI, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  };

  drawAvatar();
  const timerId = window.setInterval(drawAvatar, 33);

  const stream = canvas.captureStream(30);
  const videoTrack = stream.getVideoTracks()[0] ?? null;
  if (videoTrack) {
    const origStop = videoTrack.stop.bind(videoTrack);
    videoTrack.stop = () => {
      window.clearInterval(timerId);
      canvas.width = 0;
      canvas.height = 0;
      origStop();
    };
  }
  return stream;
}

/**
 * Install synthetic capture mocks onto `navigator.mediaDevices` and expose `window.__clipplyTest`.
 */
export function installSyntheticCaptureHarness() {
  /** @type {{ stream: MediaStream, videoTrack: MediaStreamTrack | null, cleanupAll: () => void } | null} */
  let activeScreenMock = null;

  const mediaDevicesTarget = navigator.mediaDevices || {};
  if (!navigator.mediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: mediaDevicesTarget,
      configurable: true,
    });
  }

  mediaDevicesTarget.getDisplayMedia = async (constraints = {}) => {
    activeScreenMock?.cleanupAll();
    const includeAudio = Boolean(/** @type {any} */ (constraints).audio);
    activeScreenMock = createSyntheticScreenStream(includeAudio);
    return activeScreenMock.stream;
  };

  mediaDevicesTarget.getUserMedia = async (constraints = {}) => {
    const outStream = new MediaStream();
    const wantVideo = Boolean(/** @type {any} */ (constraints).video);
    const wantAudio = Boolean(/** @type {any} */ (constraints).audio);

    if (wantVideo) {
      const camStream = createSyntheticWebcamStream();
      for (const track of camStream.getVideoTracks()) {
        outStream.addTrack(track);
      }
    }

    if (wantAudio) {
      const micAudio = createSyntheticAudioTrack(330, 0.02);
      if (micAudio.track) {
        const origStop = micAudio.track.stop.bind(micAudio.track);
        micAudio.track.stop = () => {
          micAudio.cleanup();
          origStop();
        };
        outStream.addTrack(micAudio.track);
      }
    }

    return outStream;
  };

  /** @type {any} */ (window).__clipplyTest = {
    isMockCaptureActive: true,
    simulateNativeStop() {
      if (!activeScreenMock || !activeScreenMock.videoTrack) {
        return false;
      }
      const track = activeScreenMock.videoTrack;
      activeScreenMock = null;
      track.stop();
      // Programmatic .stop() does not dispatch 'ended' per W3C Media Capture spec
      track.dispatchEvent(new Event('ended'));
      return true;
    },
  };
}
