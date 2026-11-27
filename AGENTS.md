# AGENTS.md — Clipply (Browser Screen & Mockup Recorder)

## 1. Project Identity & Mission
**Clipply** is a 100% client-side, zero-server **Browser Screen & Mockup Recorder** built for rapid product demo video creation. Users capture their screen, window, or browser tab, wrap it in a live minimalist device/browser mockup frame over customizable gradient backgrounds, optionally add microphone voiceover and webcam Picture-in-Picture (PiP), trim the recording, and export locally as **WebM**, **MP4**, or **high-quality GIF**.

- **Hosting Target:** Cloudflare Pages (Free Tier, static output in `dist/`).
- **Privacy Guarantee:** Zero backend, zero cloud upload, zero telemetry. All video frames, audio streams, and exported files stay strictly in the user's browser memory/storage.

---

## 2. Tech Stack & Hard Constraints
- **Build Tool:** Vite 6+ (ES Modules, static SPA build).
- **Language:** Modern Vanilla JavaScript (ES2022+) with strict JSDoc type annotations (no heavy UI framework unless explicitly requested).
- **Styling:** Tailwind CSS (compiled statically via Vite) + CSS custom properties for studio theming.
- **Core Browser APIs:**
  - `Screen Capture API` (`navigator.mediaDevices.getDisplayMedia`)
  - `Media Capture & Streams API` (`getUserMedia` for mic/webcam)
  - `Canvas 2D API` + `canvas.captureStream(fps)`
  - `Web Audio API` (`AudioContext`, `MediaStreamAudioDestinationNode`, `DynamicsCompressorNode`)
  - `MediaRecorder API`
  - `WebCodecs API` (`VideoEncoder`, `AudioEncoder`, `VideoFrame`) — primary fast MP4 export path
  - `IndexedDB` — chunked local recording buffer
  - `Document Picture-in-Picture API` — progressive enhancement for floating recording controls
- **WebAssembly (WASM) Modules (Self-Hosted & Lean):**
  - **WASM GIF Encoder** (e.g., `gifski-wasm` or lightweight Rust/C WASM quantizer + encoder) for crisp, cross-frame palette-optimized GIF demos.
  - **WASM H.264/MP4 Encoder Fallback** (e.g., `h264-mp4-encoder` WASM) paired with `mp4-muxer` when WebCodecs H.264 hardware encoding is unavailable.
  - **STRICT CLOUDFLARE PAGES RULE:** Every single generated asset in `dist/` MUST be **strictly under 25 MiB** (target total WASM footprint `< 5 MiB`). **DO NOT** bundle monolithic `@ffmpeg/core` (~31 MiB) into `public/` or `dist/`.
- **Zero External Runtime Dependencies:** Never load scripts, fonts, or `.wasm` binaries from third-party CDNs at runtime. Bundle all dependencies locally.

---

## 3. Non-Negotiable Engineering Invariants
AI agents MUST enforce these rules across every feature and refactor:

1. **Background-Tab Anti-Throttling Loop (CRITICAL):**
   - Never drive the recording compositor solely with `window.requestAnimationFrame`. Browsers throttle `rAF` to 1fps or suspend it entirely when the user switches to the tab/app they are recording.
   - During `recording` state, frame ticks MUST be driven by a dedicated Web Worker timer (`src/workers/compositor-ticker.worker.js`). Use `requestAnimationFrame` only for idle UI preview when the tab is visible.

2. **Graceful Native "Stop Sharing" Handling:**
   - Users frequently click the browser's built-in "Stop sharing" banner instead of Clipply's Stop button.
   - Always attach `track.addEventListener('ended', ...)` on the captured video track to cleanly finalize `MediaRecorder`, flush the final chunk, and transition into the `review` state without losing recorded footage.

3. **Strict Resource & Memory Hygiene:**
   - Explicitly call `.stop()` on all `MediaStreamTrack`s, `.close()` on `AudioContext`, `URL.revokeObjectURL()` on old preview URLs, and `.close()` on every `VideoFrame` / `ImageBitmap` immediately after consumption.
   - Never hold unbounded uncompressed frames in JS arrays. Stream `MediaRecorder` chunks (`timeslice: 1000ms`) to IndexedDB (`src/core/chunk-storage.js`) and purge orphaned sessions on startup.

4. **Off-Main-Thread Export & Cancellation:**
   - All WASM encoding and WebCodecs transcoding MUST execute inside dedicated Web Workers (`new Worker(new URL('...', import.meta.url), { type: 'module' })`).
   - Every export job must emit granular progress (`0..100%`) and support immediate cancellation via worker termination + clean state reset.

5. **Security & Safe DOM Manipulation:**
   - Never inject user-controlled strings (e.g., custom browser mockup URL bar text, uploaded wallpaper filenames) via `innerHTML`. Use `textContent` for DOM and `ctx.fillText()` for Canvas rendering.
   - Validate all user-uploaded background images (MIME type allowlist: `image/png`, `image/jpeg`, `image/webp`; size limit <= 15 MB) before decoding via `createImageBitmap`.

6. **Progressive Feature Detection:**
   - Guard all browser-specific APIs (`navigator.mediaDevices?.getDisplayMedia`, `window.VideoEncoder`, `window.documentPictureInPicture`). Never crash on Firefox, Safari, or mobile viewports; show clear, actionable capability notices instead.

---

## 4. Repository Structure Contract
Maintain strict separation between capture, canvas rendering, worker processing, state, and UI:

```text
clipply/
├── AGENTS.md
├── architecture.md
├── index.html
├── package.json
├── vite.config.js
├── public/
│   ├── _headers                     # Cloudflare Pages security & CSP headers
│   └── favicon.svg
└── src/
    ├── main.js                      # App bootstrap, feature checks, orphan DB cleanup
    ├── styles/
    │   └── main.css                 # Tailwind directives & custom studio tokens
    ├── state/
    │   ├── store.js                 # Lightweight reactive pub/sub store
    │   └── presets.js               # Gradient, mockup chrome, resolution & aspect presets
    ├── core/
    │   ├── capture-manager.js       # getDisplayMedia, webcam, mic lifecycle & track guards
    │   ├── audio-mixer.js           # Web Audio API graph (system + mic + limiter)
    │   ├── recorder-engine.js       # MediaRecorder MIME negotiation & lifecycle
    │   └── chunk-storage.js         # IndexedDB chunk buffering & cleanup
    ├── compositor/
    │   ├── compositor-engine.js     # Master Canvas 2D pipeline & ticker coordination
    │   ├── layers/
    │   │   ├── background-layer.js  # Mesh/linear gradients, solid colors, noise, custom image
    │   │   ├── mockup-layer.js      # Browser chrome (macOS/minimal/glass), shadow, radius
    │   │   └── webcam-layer.js      # Circular/squircle PiP bubble & positioning
    │   └── zoom-controller.js       # Smooth spring-eased zoom/pan focus transforms
    ├── export/
    │   ├── export-manager.js        # Strategy router: WebM direct | WebCodecs MP4 | WASM
    │   └── frame-extractor.js       # Deterministic trimmed video frame/audio sampler
    ├── workers/
    │   ├── compositor-ticker.worker.js  # Anti-throttling frame pulse generator
    │   ├── mp4-export.worker.js         # WebCodecs + mp4-muxer & WASM H.264 fallback
    │   └── gif-export.worker.js         # WASM palette quantization & GIF encoder
    └── ui/
        ├── stage-preview.js         # Live canvas preview & zoom click target
        ├── controls-sidebar.js      # Background, frame, padding, resolution, audio/cam UI
        ├── recording-overlay.js     # 3-2-1 countdown, status bar & Document PiP controller
        ├── review-studio.js         # Playback preview, In/Out trim handles & export modal
        └── toast.js                 # Non-blocking status & error notifications
```

---

## 5. Phased Implementation Plan
Execute sequentially. Do not proceed to the next phase until the current phase builds cleanly (`npm run build`) and passes manual/automated verification:

- **Phase 1 — Foundation, State & Static Compositor Preview:**
  - Scaffold Vite + Tailwind + `public/_headers` + reactive `store.js`.
  - Build `CompositorEngine` with placeholder mockup screen, gradient/image backgrounds, browser chrome presets (macOS Light/Dark, Minimal, Borderless), padding, corner radius, shadow, and aspect ratios (`16:9`, `1:1`, `9:16`, `4:3`).
- **Phase 2 — Live Capture, Audio Mixing & Anti-Throttled Recording:**
  - Implement `CaptureManager`, `AudioMixer`, `WebcamLayer`, `compositor-ticker.worker.js`, `ChunkStorage` (IndexedDB), and `RecorderEngine`.
  - Verify steady FPS while recording a different active browser tab and verify native "Stop sharing" transitions cleanly to `review`.
- **Phase 3 — Recording Ergonomics & Dynamic Polish:**
  - Add 3-2-1 countdown overlay, smooth spring-eased `ZoomController` (keyboard shortcuts + quadrant/cursor focus), Pause/Resume, and progressive `Document Picture-in-Picture` floating mini-bar.
- **Phase 4 — Review Studio, Trimming & WebCodecs/WASM Export:**
  - Build non-destructive In/Out trim timeline and playback scrubber.
  - Implement `ExportManager` with WebM download, `mp4-export.worker.js` (WebCodecs + `mp4-muxer` with WASM H.264 fallback), and `gif-export.worker.js` (WASM GIF encoder) with progress bars and cancel support.
- **Phase 5 — Hardening, Compatibility & Cloudflare Pages Verification:**
  - Audit memory cleanup (tracks, `VideoFrame`, `ObjectURL`, IndexedDB), enforce CSP headers, add unsupported-browser fallbacks, verify `npm run build` produces zero files > 25 MiB, and test static preview via `npm run preview`.

---

## 6. Agent Execution & Verification Checklist
Before marking any task complete, the agent MUST verify:
- [ ] `npm run build` succeeds with zero errors or unresolved worker/WASM asset paths.
- [ ] No single file in `dist/` exceeds 25 MiB (Cloudflare Pages hard limit).
- [ ] All `MediaStreamTrack`s stop cleanly when recording ends or errors occur.
- [ ] No third-party CDN network requests occur at runtime (check DevTools Network tab / CSP compliance).
- [ ] Worker termination cleans up cleanly when cancelling an active MP4/GIF export.