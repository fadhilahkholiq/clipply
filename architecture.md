# architecture.md — Clipply Technical Architecture

## 1. Architectural Overview
Clipply is a **local-first, static web application** engineered to run entirely inside the user's browser with zero server infrastructure. It transforms raw screen captures into polished, framed product demos in real time via a Canvas 2D compositing pipeline, buffers encoded media locally in IndexedDB, and performs post-capture trimming and format conversion using **WebCodecs** and **lightweight WebAssembly (WASM) workers**.

### Core Design Goals
1. **Zero-Server Economics:** Deployable to Cloudflare Pages free tier (`dist/` static bundle) with unlimited bandwidth and zero backend compute.
2. **Steady Background Recording:** Immune to browser `requestAnimationFrame` throttling when the user switches away from the Clipply tab.
3. **Strict Memory Safety:** Chunked IndexedDB storage and deterministic disposal of `VideoFrame`, `ImageBitmap`, `MediaStream`, and `ObjectURL` instances.
4. **Cloudflare Pages Asset Budget:** Every static file strictly `< 25 MiB` (total WASM assets `< 5 MiB`).

---

## 2. End-to-End Data Flow

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                              1. CAPTURE LAYER                                │
│  getDisplayMedia (Screen/Tab + System Audio)   getUserMedia (Webcam + Mic)   │
└──────────────────┬──────────────────────────────────────────┬────────────────┘
                   │ Video Tracks                             │ Audio Tracks
                   ▼                                          ▼
┌──────────────────────────────────────────┐   ┌───────────────────────────────┐
│     2. REAL-TIME COMPOSITOR ENGINE       │   │     3. WEB AUDIO MIXER        │
│  Driven by compositor-ticker.worker.js   │   │  System Gain + Mic Gain       │
│  [1] Background (Gradient / Noise / Img) │   │  -> DynamicsCompressorNode    │
│  [2] Soft Multi-Layer Drop Shadow        │   │  -> MediaStreamDestination    │
│  [3] Device/Browser Mockup Chrome        │   └──────────────┬────────────────┘
│  [4] Clipped Screen Video + Zoom Matrix  │                  │
│  [5] Webcam PiP Overlay                  │                  │
└──────────────────┬───────────────────────┘                  │
                   │ canvas.captureStream(fps)                │ Mixed AudioTrack
                   └────────────────────┬─────────────────────┘
                                        ▼
                       ┌─────────────────────────────────┐
                       │     4. MEDIARECORDER ENGINE     │
                       │  VP9/VP8/H.264 + Opus (1s slice)│
                       └────────────────┬────────────────┘
                                        │ Blob Chunks (every 1000ms)
                                        ▼
                       ┌─────────────────────────────────┐
                       │    5. INDEXEDDB CHUNK STORE     │
                       │  Session-scoped binary chunks   │
                       └────────────────┬────────────────┘
                                        │ Assembled Master Blob
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     6. REVIEW, TRIM & EXPORT STUDIO                          │
│  HTML5 Video Preview + Non-Destructive Trim [startTime, endTime]             │
│                                                                              │
│  ├──► Fast Path: WebM Direct Download (zero re-encode when untrimmed)        │
│  ├──► MP4 Worker: WebCodecs (H.264/AAC) + mp4-muxer                          │
│  │       └── Fallback: WASM H.264 Encoder (when WebCodecs H.264 unavailable) │
│  └──► GIF Worker: Lightweight WASM Quantizer + GIF Encoder (10-20 FPS)       │
└───────────────────────────────────────┬──────────────────────────────────────┘
                                        │ Local Blob Download
                                        ▼
                                [ User's Disk ]
```

---

## 3. Application State Machine

```text
   ┌────────┐   Start Capture    ┌─────────────┐   3-2-1 Done    ┌───────────┐
   │  IDLE  │ ─────────────────► │  COUNTDOWN  │ ──────────────► │ RECORDING │
   └────▲───┘                    └──────┬──────┘                 └─────┬─────┘
        │                               │ Cancel                       │ ▲
        │ Discard / New                 ▼                       Pause  │ │ Resume
        │                        ┌─────────────┐                       ▼ │
        │                        │    IDLE     │                 ┌───────────┐
        │                        └─────────────┘                 │  PAUSED   │
        │                                                        └─────┬─────┘
        │                                                              │
        │                                      Stop / Track Ended      │
        │                    ┌─────────────────────────────────────────┘
        │                    ▼
        │               ┌────────┐   Export Click    ┌───────────┐
        └───────────────┤ REVIEW │ ────────────────► │ EXPORTING │
                        └────▲───┘                   └─────┬─────┘
                             │   Done / Cancel / Error     │
                             └─────────────────────────────┘
```

### Critical State Transition Rules
- **`RECORDING` / `PAUSED` → `REVIEW`:** Triggered by either the UI Stop button, Floating PiP Stop button, or the browser's native `screenVideoTrack.onended` event. The recorder MUST flush its final chunk (`mediaRecorder.stop()` → await `stop` event) before transitioning.
- **Orphan Recovery:** On page boot (`main.js`), clear incomplete IndexedDB chunk stores older than the current session (or optionally offer recovery if a completed session exists).

---

## 4. Core Subsystem Design

### 4.1 Capture Manager (`src/core/capture-manager.js`)
- Invokes `navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 }, displaySurface: 'browser' }, audio: includeSystemAudio, selfBrowserSurface: 'exclude' })`.
- Feeds `screenStream` into a hidden muted `<video playsinline muted>` element (`screenVideoEl`) and awaits `loadedmetadata` + `video.play()` so `videoWidth` and `videoHeight` are guaranteed non-zero before compositing starts.
- Manages optional `webcamStream` (`getUserMedia({ video: { width: 480, height: 480, facingMode: 'user' } })`) and `micStream` (`getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`).
- Exposes a single idempotent `releaseAllStreams()` method that stops every track and detaches `srcObject` from hidden `<video>` elements.

### 4.2 Web Audio Mixer (`src/core/audio-mixer.js`)
- Browsers cannot simply append two audio tracks into `MediaRecorder` reliably; `MediaRecorder` typically records only the first audio track.
- `AudioMixer` creates a single `AudioContext`, routes `systemAudioTrack` and `micAudioTrack` through independent `GainNode`s (for live volume/mute sliders), merges them through a `DynamicsCompressorNode` (prevents digital clipping when both play simultaneously), and outputs a unified track via `MediaStreamAudioDestinationNode`.
- If neither system audio nor microphone is enabled, no audio track is attached to the recorded `MediaStream` (saving bitrate and avoiding empty audio track muxing bugs).

### 4.3 Real-Time Compositor Engine (`src/compositor/compositor-engine.js`)
- Maintains an internal rendering `<canvas>` sized to the chosen output preset (`1920x1080`, `1280x720`, `1080x1080`, `1080x1920`). The visible preview canvas scales via CSS (`object-fit: contain`) without mutating export pixel dimensions.
- **Anti-Throttling Architecture:**
  - `src/workers/compositor-ticker.worker.js` runs a drift-compensated timer at `1000 / targetFps` (e.g., 33.33ms for 30fps, 16.67ms for 60fps).
  - On each worker tick, `CompositorEngine.renderFrame(timestamp)` draws the full layer stack synchronously onto the recording canvas.
  - Even when the user switches to another tab or app, the Web Worker continues firing reliably, keeping `canvas.captureStream(fps)` smooth and preventing frozen video segments.
- **Layer Pipeline (Back-to-Front):**
  1. **Background Layer (`background-layer.js`):** Cached onto an offscreen canvas (`bgCacheCanvas`) and only redrawn when background settings change (major CPU savings per frame!). Supports linear/radial/mesh gradients, subtle procedural film grain, and custom uploaded images (`cover` fit).
  2. **Mockup Frame & Shadow Layer (`mockup-layer.js`):**
     - Calculates centered content rect respecting user `padding`, `aspectRatio`, and `videoWidth / videoHeight`.
     - Renders multi-pass soft drop shadow + rounded clipping path (`ctx.roundRect`).
     - Renders optional chrome bar:
       - `macos-dark` / `macos-light`: Traffic light dots + optional custom URL pill.
       - `minimal-glass`: Translucent border bezel with subtle inner highlight.
       - `borderless`: Rounded corners + shadow only.
  3. **Screen Video Layer:** Draws `screenVideoEl` inside the clipped mockup viewport. Applies `ZoomController` transform matrix (`scale`, `translateX`, `translateY`) smoothly interpolated with critically damped spring physics so zoom-in transitions feel studio-grade.
  4. **Webcam PiP Layer (`webcam-layer.js`):** Renders mirrored circular or squircle webcam video in the selected corner (`bottom-right`, `bottom-left`, `top-right`, `top-left`) with border ring and subtle shadow.

### 4.4 Recorder Engine & IndexedDB Buffer (`src/core/recorder-engine.js`, `chunk-storage.js`)
- **MIME Type Negotiation Priority:**
  1. `video/webm;codecs=vp9,opus`
  2. `video/webm;codecs=vp8,opus`
  3. `video/mp4;codecs=avc1.42E01E,mp4a.40.2` (native Safari/newer Chromium fallback)
  4. `video/webm`
- Uses adaptive video bitrate based on resolution/FPS (e.g., `8_000_000` bps for 1080p60, `5_000_000` bps for 1080p30, `3_000_000` bps for 720p30).
- Calls `mediaRecorder.start(1000)`. Each `ondataavailable` Blob (`size > 0`) is queued asynchronously into IndexedDB (`clipply_recordings` DB, `chunks` object store keyed by `[sessionId, sequenceIndex]`).
- Tracks cumulative byte size and surfaces a gentle UI warning if a recording exceeds `400 MB` to protect low-RAM devices.

### 4.5 Post-Capture Export Pipeline: WebCodecs + WebAssembly (`src/export/`)
After recording stops, chunks are assembled into a single local `Blob` for instant `<video>` playback and non-destructive trimming (`trimStart`, `trimEnd`).

| Export Format | Engine Path | Execution Thread | Notes |
| :--- | :--- | :--- | :--- |
| **WebM (Untrimmed)** | Direct Blob assembly | Main thread (instant) | Zero re-encoding, preserves exact capture quality. |
| **MP4 (Primary)** | `WebCodecs` (`VideoEncoder` H.264 + `AudioEncoder` AAC) + `mp4-muxer` | `mp4-export.worker.js` | Hardware-accelerated, fast, tiny JS bundle (~40 KB), supports exact trim cuts. |
| **MP4 (Fallback)** | **WASM H.264 Encoder** (`h264-mp4-encoder` WASM) + `mp4-muxer` | `mp4-export.worker.js` | Automatically engaged if `VideoEncoder.isConfigSupported` returns `false` (e.g., Firefox / Linux builds without H.264 WebCodecs). Asset size ~2 MiB. |
| **Animated GIF** | **WASM GIF Encoder** (e.g., `gifski-wasm` / Rust WASM quantizer) | `gif-export.worker.js` | Cross-frame color palette quantization for crisp UI text. Configurable FPS (`10`, `15`, `20`) and width (`720px`, `960px`, `1280px`). Asset size ~1–2 MiB. |

#### Frame Extraction & Memory Safety for Export
- `frame-extractor.js` seeks a detached `<video>` element across `[trimStart, trimEnd]` at deterministic step intervals (`1 / exportFps`), captures each frame as an `ImageBitmap` or `VideoFrame` (or RGBA `Uint8ClampedArray` transferred as a **Transferable** `ArrayBuffer` to avoid cloning overhead), and sends it to the active export worker with backpressure acknowledgment (never buffer > 3 frames in flight).
- Every `VideoFrame` and `ImageBitmap` is closed immediately after encoding (`frame.close()`).
- For MP4 audio trimming, `AudioContext.decodeAudioData()` slices PCM samples cleanly between `[trimStart, trimEnd]` and feeds `AudioData` chunks into `AudioEncoder` (or skips audio track cleanly if recording is silent).

---

## 5. Progressive Enhancement: Document Picture-in-Picture
When recording another browser tab, users lose sight of Clipply's controls.
- If `'documentPictureInPicture' in window`: Clipply offers a compact floating always-on-top controller (`280x64px`) displaying recording duration, Pause/Resume, Zoom toggle, and Stop button.
- Fallback (Firefox/Safari): Updates `document.title` (`● 00:42 — Clipply`) and binds global/page keyboard shortcuts when focused.

---

## 6. Browser Compatibility & Degradation Matrix

| Feature | Chrome / Edge (Desktop) | Firefox (Desktop) | Safari (macOS 17+) | Mobile Browsers |
| :--- | :--- | :--- | :--- | :--- |
| Screen Capture (`getDisplayMedia`) | Full (Tab/Window/Screen + Audio) | Full (Video; limited tab audio) | Full (Video; limited audio) | Unsupported -> Friendly notice |
| Compositor + Worker Ticker | Full | Full | Full | N/A |
| WebM Direct Export | Full (VP9) | Full (VP8/VP9) | Native MP4 capture fallback | N/A |
| MP4 Export | WebCodecs (Fast) | WASM H.264 Fallback | WebCodecs / Native MP4 | N/A |
| GIF Export (WASM) | Full | Full | Full | N/A |
| Document PiP Mini-Bar | Full | Graceful fallback (Title timer) | Graceful fallback (Title timer) | N/A |

---

## 7. Vite Build & Cloudflare Pages Deployment Configuration

### 7.1 `vite.config.js` Requirements
- Set `worker: { format: 'es' }` so ES module workers bundle cleanly for production.
- Exclude WASM-loading packages from Vite pre-bundling (`optimizeDeps: { exclude: [...] }`) so relative `.wasm` URLs resolve properly via `import.meta.url`.
- Ensure build output goes to `dist/` with standard Cloudflare Pages build command `npm run build`.
- **Single-File Limit Verification:** Add a post-build script or check verifying every file in `dist/` is `< 25 MiB` (Cloudflare Pages static asset cap).

### 7.2 Security & Privacy Headers (`public/_headers`)
Clipply ships with strict static headers compatible with WebAssembly, Web Workers, and local Blob media while blocking any unauthorized outbound data exfiltration:

```text
/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()
```

> **Note on `SharedArrayBuffer` / COOP-COEP:** Clipply intentionally uses single-threaded WebAssembly modules inside dedicated Web Workers so it works seamlessly across all browsers without requiring restrictive `Cross-Origin-Embedder-Policy: require-corp` headers. If multi-threaded WASM (`pthreads`) is introduced later, add `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` to `public/_headers`.

---

## 8. Persistence Schema (`localStorage`)
Only non-sensitive studio UI preferences are persisted under key `clipply_prefs_v1`:

```json
{
  "aspectRatio": "16:9",
  "resolution": "1080p",
  "fps": 30,
  "background": {
    "type": "gradient",
    "presetId": "sunset-mesh"
  },
  "mockup": {
    "style": "macos-dark",
    "padding": 64,
    "borderRadius": 16,
    "shadowIntensity": 0.45,
    "showUrlBar": true,
    "customUrl": "app.yourproduct.com"
  },
  "webcam": {
    "enabled": false,
    "shape": "circle",
    "corner": "bottom-right",
    "size": 160
  },
  "audio": {
    "systemEnabled": true,
    "micEnabled": false
  }
}
```