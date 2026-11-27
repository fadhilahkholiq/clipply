# Clipply — Browser Screen & Mockup Recorder

Clipply is a **100% client-side, zero-server browser screen and video mockup studio** built for creating polished product demo videos and social clips entirely inside your browser.

No accounts, no cloud uploads, and no telemetry—every video frame, microphone stream, watermark, and exported file stays strictly on your device.

---

## Screenshots

**Studio Workspace**

<kbd><img src="./docs/screenshots/01-studio-workspace.png" alt="Clipply desktop studio workspace with gradient backdrop, macOS dark browser frame, Floating Studio Dock, and inspector sidebar" width="100%"></kbd>

**Phone Frame & 9:16 Aspect Ratio**

<kbd><img src="./docs/screenshots/02-frame-and-phone-mockup.png" alt="Clipply Frame inspector tab with 9:16 vertical aspect ratio and Phone Frame mockup" width="100%"></kbd>

**Review Studio — Zoom Keyframes & Cut Segments**

<kbd><img src="./docs/screenshots/03-review-studio.png" alt="Clipply Review Studio with zoom keyframes track, cut segments, speed selector, and trimmed timeline" width="100%"></kbd>

**Export Presets & GIF Size Estimator**

<kbd><img src="./docs/screenshots/04-export-modal.png" alt="Clipply Export modal showing MP4 and GIF under 10 MB platform presets with estimated output size" width="100%"></kbd>

**Mobile Desktop-Only Notice (390×844)**

<kbd><img src="./docs/screenshots/05-mobile-desktop-only.png" alt="Clipply mobile viewport showing the clean desktop-only browser notice" width="390"></kbd>

---

## Features

### Capture & Wrap Mode
- **Screen, Window & Tab Capture:** Record via `getDisplayMedia` with optional system/tab audio, microphone voiceover, and mirrored **Webcam Picture-in-Picture** (`circle` or `squircle`, configurable corner & size).
- **Focus Protection (`CaptureController`):** Prevents Chromium browsers from pulling focus away from Clipply when starting Window or Browser Tab captures (`setFocusBehavior('no-focus-change')`).
- **Import Local Video (Wrap Mode):** Drag and drop or import local `.mp4` / `.webm` clips (up to `500 MB`) from OBS, QuickTime, or mobile screen recordings and wrap them in studio backdrops, bezels, and zoom keyframes before exporting.
- **Anti-Throttled Recording Loop:** Background frame ticks are driven by a dedicated Web Worker (`compositor-ticker.worker.js`), keeping frame pacing steady even when recording another tab or application.
- **OffscreenCanvas Compositor:** Offloads background caching, multi-pass drop shadows, mockup chrome, crop, zoom, webcam PiP, and watermarks to `compositor-render.worker.js` using transferable `ImageBitmap`s, with seamless main-thread fallback.
- **Progressive Floating Controls:** Supports Chrome/Edge **Document Picture-in-Picture** (`280×64` always-on-top mini-bar) alongside browser-native **"Stop sharing"** detection and live tab-title timer fallback.

### Visual Framing & Brand Styling
- **Device & Browser Mockups:** `macOS Dark`, `macOS Light` (with customizable URL bar pill), `Minimal Glass`, `Borderless`, and `Phone Frame` (dark chassis with dynamic pill notch and home indicator bar).
- **Backdrops & Aspect Ratios:** Switch between `16:9`, `1:1`, `9:16`, and `4:3` at `1080p` or `720p` (`30` / `60` fps). Customize mesh gradients, solid colors, custom uploaded wallpapers (`PNG`, `JPEG`, `WebP` up to `15 MB`), and procedural film grain.
- **Per-Edge Input Crop:** Trim unwanted browser tabs/toolbars during Window captures using per-edge sliders (`Top`, `Bottom`, `Left`, `Right`) or the one-click **Quick Top Crop (72px)** toggle.
- **Brand Watermark Layer:** Upload a local logo (`PNG`, `SVG`, or `WebP` up to `2 MB`) with corner positioning, pixel size (`24px–120px`), and opacity (`15%–100%`) controls.
- **Brand Profiles:** Save, apply, and delete named studio configurations in `localStorage` (`clipply_profiles_v1`), or export and import profiles as schema-validated JSON.

### Audio Processing
- **Web Audio Mixing & Limiting:** Combines system/tab audio and microphone input through independent gain stages into a `DynamicsCompressorNode` limiter to prevent clipping.
- **Voice Cleanup (80Hz Filter):** Built-in `highpass` `BiquadFilterNode` (`80 Hz`, `Q: 0.7`) on the microphone branch to reduce fan and room rumble.
- **Real-Time VU Meter:** Live `AnalyserNode` input metering in both the **Devices** inspector tab and the Floating Studio Dock before and during capture.

### Review Studio & Local Export
- **Non-Destructive Timeline Editing:** Adjust **In / Out** trim handles, mark multiple **Cut Sections** (automatically skipped during playback), and add **Zoom Keyframes** on a dedicated zoom track with click-to-aim focal points and smooth easing (`1.25×–2.5×`).
- **Playback & Export Speed:** Preview and export at `1×`, `1.25×`, `1.5×`, or `2×`. Multi-segment cuts and speed changes stitch audio cleanly via `OfflineAudioContext` with `5ms` linear micro-fades to eliminate boundary clicks.
- **Accelerated Frame Extraction:** Uses `requestVideoFrameCallback` sequential playback capture for `1×` recordings longer than 30 seconds on supported browsers, with deterministic `seeked` fallback and max-3 frame backpressure.
- **Export Formats & Platform Presets:**
  - **MP4 (H.264/AAC):** Fast hardware-accelerated **WebCodecs** + `mp4-muxer`, with automatic **WASM H.264** (`h264-mp4-encoder`) fallback when WebCodecs H.264 is unavailable.
  - **Animated GIF (WASM):** Cross-frame palette-quantized GIFs via `gifski-wasm` (`10` / `15` / `20` fps, `720px` / `960px` / `1280px` wide) with memory safety guards.
  - **WebM / Direct & PNG Snapshot:** Instant zero-reencode download of the original capture, plus 1-click **Save PNG** frame snapshots.
  - **One-Click Presets & Size Estimator:** **GitHub README / Docs (`GIF < 10 MB`)**, **X / LinkedIn (`16:9 MP4 · 1080p`)**, and **Shorts / Reels (`9:16 MP4 · 1080×1920`)** with live size estimation and an automatic **Fit under 10 MB** helper.

---

## Tech Stack

- **Build & Styling:** [Vite 6](https://vitejs.dev/), Vanilla JavaScript (ES2022+ with JSDoc type annotations), [Tailwind CSS v4](https://tailwindcss.com/), and self-hosted [`@fontsource-variable/inter`](https://fontsource.org/).
- **Browser APIs:** Screen Capture (`getDisplayMedia`), `CaptureController`, Media Capture (`getUserMedia`), Canvas 2D & `OffscreenCanvas`, Web Audio (`AudioContext`, `OfflineAudioContext`, `AnalyserNode`, `BiquadFilterNode`, `DynamicsCompressorNode`), `MediaRecorder`, `WebCodecs`, `IndexedDB`, and `Document Picture-in-Picture`.
- **Self-Hosted WASM / Muxing:** `mp4-muxer`, `h264-mp4-encoder`, and `gifski-wasm` (zero CDN requests at runtime).

---

## Getting Started

### Prerequisites
- Node.js `18+` (Node `20+` recommended)
- A modern desktop browser (**Chrome**, **Edge**, **Firefox**, or **macOS Safari 17+**). Mobile browsers and viewports narrower than `900px` display a responsive capability notice instead of booting capture subsystems.

### Local Development

```bash
npm install
npm run dev
```

Vite starts a local development server (typically at `http://localhost:5173/`).

### Production Build & Verification

```bash
npm run build
npm run preview
```

`npm run build` outputs the static bundle to `dist/` and runs `scripts/verify-dist.mjs` (`npm run verify:cf`), verifying:
- `dist/index.html` and `dist/_headers` exist with required CSP and Permissions-Policy directives.
- Every generated asset in `dist/` is strictly **under 25 MiB** (Cloudflare Pages single-file limit).
- Combined WASM encoder assets remain compact (**under 5 MiB**).
- No forbidden monolithic binaries (such as `@ffmpeg/core`) or external runtime dependencies are bundled.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Z` | Toggle spring zoom in / out during preview or recording |
| `1` – `4` | Focus zoom on Top-Left (`1`), Top-Right (`2`), Bottom-Left (`3`), or Bottom-Right (`4`) |
| `5` | Focus zoom on center |
| `0` | Reset zoom to `1×` |
| `P` | Pause or resume active recording |
| `Esc` | Cancel 3-2-1 countdown or reset active zoom |

---

## Security, Privacy & Cloudflare Pages Deployment

- **Deployment:** Point Cloudflare Pages to build with `npm run build` and publish `dist/`.
- **Strict Headers (`public/_headers`):**
  - Enforces `Content-Security-Policy` restricting scripts, styles, fonts (`'self'`), workers (`'self' blob:`), and WASM (`'wasm-unsafe-eval'`), with no outbound third-party connections.
  - Disables framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), suppresses referrer leaks (`Referrer-Policy: no-referrer`), and scopes device permissions (`camera=(self), microphone=(self), display-capture=(self)`).
- **Storage:** Only non-sensitive studio UI preferences (`clipply_prefs_v1`) and user-saved brand profiles (`clipply_profiles_v1`) are stored in `localStorage`. In-progress recording chunks are buffered in `IndexedDB` and automatically purged on discard or orphaned-session cleanup at startup.

---

## Project Structure

```text
clipply/
├── index.html                           # Entry HTML, SEO metadata, Open Graph & WebApplication JSON-LD
├── package.json                         # Dependencies and Vite/Cloudflare verification scripts
├── vite.config.js                       # Vite SPA + ES Worker bundling configuration
├── public/
│   ├── _headers                         # Cloudflare Pages CSP, Permissions-Policy & security headers
│   ├── favicon.svg                      # Vector favicon
│   ├── icon-192.png / icon-512.png      # App manifest icons
│   ├── og-card.png                      # 1200×630 Open Graph / social preview image
│   ├── robots.txt                       # Search engine crawler directives
│   └── site.webmanifest                 # Web App Manifest
├── scripts/
│   └── verify-dist.mjs                  # Post-build 25 MiB asset cap, WASM budget & header verifier
└── src/
    ├── main.js                          # Bootstrap, environment gate, capture flow & lifecycle cleanup
    ├── styles/
    │   └── main.css                     # Tailwind CSS v4 & studio design tokens
    ├── state/
    │   ├── presets.js                   # Aspect ratios, resolutions, gradients, mockup styles & limits
    │   ├── profile-manager.js           # Brand Profiles persistence & strict JSON import/export
    │   └── store.js                     # Reactive pub/sub store & localStorage sanitization
    ├── core/
    │   ├── audio-mixer.js               # Web Audio graph (80Hz filter, compressor, AnalyserNode VU)
    │   ├── capture-manager.js           # getDisplayMedia, CaptureController, cam/mic track lifecycle
    │   ├── chunk-storage.js             # Session-scoped IndexedDB chunk buffer & orphan cleanup
    │   ├── environment-guard.js         # Desktop capability & viewport width detector
    │   ├── recorder-engine.js           # MediaRecorder MIME negotiation & chunk queuing
    │   └── video-importer.js            # Client-side MP4/WebM Wrap Mode validator & loader
    ├── compositor/
    │   ├── compositor-engine.js         # Master Canvas 2D + OffscreenCanvas worker coordinator
    │   ├── post-transform.js            # Deterministic zoom keyframe easing & cut-interval mapper
    │   ├── zoom-controller.js           # Critically damped spring live zoom/pan controller
    │   └── layers/
    │       ├── background-layer.js      # Cached gradients, solid fills, film grain & custom image
    │       ├── mockup-layer.js          # macOS/glass/borderless/phone frames & source cropper
    │       ├── watermark-layer.js       # Validated PNG/SVG/WebP logo overlay renderer
    │       └── webcam-layer.js          # Mirrored circular/squircle camera PiP layer
    ├── export/
    │   ├── export-manager.js            # WebM/MP4/GIF router, size estimator & worker cancellation
    │   └── frame-extractor.js           # rVFC/seeked video sampler & OfflineAudioContext stitcher
    ├── workers/
    │   ├── compositor-render.worker.js  # OffscreenCanvas multi-layer compositor worker
    │   ├── compositor-ticker.worker.js  # Anti-throttling background frame pulse worker
    │   ├── gif-export.worker.js         # gifski-wasm palette quantizer & GIF encoder
    │   └── mp4-export.worker.js         # WebCodecs H.264/AAC + WASM H.264 fallback encoder
    └── ui/
        ├── controls-sidebar.js          # Tabbed inspector (Backdrop, Frame, Devices, Profiles)
        ├── desktop-only-screen.js       # Mobile capability gate & narrow-window resize prompt
        ├── dom.js                       # Safe DOM/SVG helpers (zero innerHTML)
        ├── recording-overlay.js         # 3-2-1 countdown, elevated bar & Document PiP mini-bar
        ├── review-studio.js             # Scrubber, trims, cuts, zoom track, speed, PNG & export UI
        ├── stage-preview.js             # Artboard stage, drag-and-drop Wrap Mode & Floating Dock
        └── toast.js                     # Non-blocking status & error notifications
```
