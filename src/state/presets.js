/**
 * @fileoverview Curated presets, dimensions, and mockup styles for Clipply.
 */

/**
 * @typedef {'16:9' | '1:1' | '9:16' | '4:3'} AspectRatioId
 * @typedef {'1080p' | '720p'} ResolutionId
 * @typedef {'macos-dark' | 'macos-light' | 'minimal-glass' | 'borderless' | 'phone-minimal'} MockupStyleId
 * @typedef {'gradient' | 'solid' | 'image'} BackgroundType
 */

/**
 * @typedef {Object} AspectRatioOption
 * @property {AspectRatioId} id
 * @property {string} label
 * @property {string} subtitle
 */

/** @type {readonly AspectRatioOption[]} */
export const ASPECT_RATIOS = Object.freeze([
  { id: '16:9', label: '16:9', subtitle: 'Widescreen' },
  { id: '1:1', label: '1:1', subtitle: 'Square' },
  { id: '9:16', label: '9:16', subtitle: 'Vertical' },
  { id: '4:3', label: '4:3', subtitle: 'Classic' },
]);

/**
 * @typedef {Object} ResolutionOption
 * @property {ResolutionId} id
 * @property {string} label
 */

/** @type {readonly ResolutionOption[]} */
export const RESOLUTIONS = Object.freeze([
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
]);

/** @type {readonly number[]} */
export const FPS_OPTIONS = Object.freeze([30, 60]);

/**
 * Pixel dimension lookup table indexed by aspect ratio and resolution.
 * @type {Record<AspectRatioId, Record<ResolutionId, { width: number, height: number }>>}
 */
const DIMENSION_MAP = {
  '16:9': {
    '1080p': { width: 1920, height: 1080 },
    '720p': { width: 1280, height: 720 },
  },
  '1:1': {
    '1080p': { width: 1080, height: 1080 },
    '720p': { width: 720, height: 720 },
  },
  '9:16': {
    '1080p': { width: 1080, height: 1920 },
    '720p': { width: 720, height: 1280 },
  },
  '4:3': {
    '1080p': { width: 1440, height: 1080 },
    '720p': { width: 960, height: 720 },
  },
};

/**
 * Resolve exact export canvas pixel dimensions for an aspect ratio and resolution.
 * @param {AspectRatioId} aspectRatio
 * @param {ResolutionId} resolution
 * @returns {{ width: number, height: number }}
 */
export function getCanvasDimensions(aspectRatio, resolution) {
  const byRatio = DIMENSION_MAP[aspectRatio] ?? DIMENSION_MAP['16:9'];
  return byRatio[resolution] ?? byRatio['1080p'];
}

/**
 * @typedef {Object} MockupStyleOption
 * @property {MockupStyleId} id
 * @property {string} label
 * @property {string} description
 */

/** @type {readonly MockupStyleOption[]} */
export const MOCKUP_STYLES = Object.freeze([
  { id: 'macos-dark', label: 'macOS Dark', description: 'Dark title bar & traffic lights' },
  { id: 'macos-light', label: 'macOS Light', description: 'Light title bar & traffic lights' },
  { id: 'minimal-glass', label: 'Minimal Glass', description: 'Translucent inner bezel' },
  { id: 'borderless', label: 'Borderless', description: 'Rounded frame & shadow only' },
  { id: 'phone-minimal', label: 'Phone Frame', description: 'Dark bezel, top pill notch & home bar' },
]);

/**
 * @typedef {Object} MeshOrb
 * @property {number} x Normalized X coordinate (0..1)
 * @property {number} y Normalized Y coordinate (0..1)
 * @property {number} r Normalized radius relative to max(width, height)
 * @property {string} color CSS rgba/hex color
 */

/**
 * @typedef {Object} GradientPreset
 * @property {string} id
 * @property {string} label
 * @property {'linear' | 'radial' | 'mesh'} kind
 * @property {number} angleDegrees
 * @property {readonly { offset: number, color: string }[]} stops
 * @property {readonly MeshOrb[]} [orbs]
 * @property {string} previewCss
 */

/** @type {readonly GradientPreset[]} */
export const GRADIENT_PRESETS = Object.freeze([
  {
    id: 'sunset-mesh',
    label: 'Sunset Mesh',
    kind: 'mesh',
    angleDegrees: 135,
    stops: [
      { offset: 0, color: '#1b1938' },
      { offset: 0.52, color: '#53356d' },
      { offset: 1, color: '#d47c78' },
    ],
    orbs: [
      { x: 0.18, y: 0.22, r: 0.58, color: 'rgba(201, 180, 250, 0.52)' },
      { x: 0.84, y: 0.24, r: 0.55, color: 'rgba(244, 152, 134, 0.58)' },
      { x: 0.56, y: 0.88, r: 0.62, color: 'rgba(94, 71, 168, 0.55)' },
    ],
    previewCss:
      'radial-gradient(circle at 20% 20%, rgba(201,180,250,0.85), transparent 55%), radial-gradient(circle at 82% 24%, rgba(244,152,134,0.85), transparent 55%), linear-gradient(135deg, #1b1938 0%, #53356d 55%, #d47c78 100%)',
  },
  {
    id: 'indigo-violet',
    label: 'Indigo Dusk',
    kind: 'mesh',
    angleDegrees: 145,
    stops: [
      { offset: 0, color: '#0e0c1f' },
      { offset: 0.55, color: '#1b1938' },
      { offset: 1, color: '#453b7b' },
    ],
    orbs: [
      { x: 0.25, y: 0.18, r: 0.52, color: 'rgba(201, 180, 250, 0.48)' },
      { x: 0.78, y: 0.82, r: 0.56, color: 'rgba(116, 98, 212, 0.42)' },
    ],
    previewCss:
      'radial-gradient(circle at 25% 20%, rgba(201,180,250,0.65), transparent 52%), linear-gradient(145deg, #0e0c1f 0%, #1b1938 55%, #453b7b 100%)',
  },
  {
    id: 'teal-depth',
    label: 'Deep Teal',
    kind: 'mesh',
    angleDegrees: 135,
    stops: [
      { offset: 0, color: '#092020' },
      { offset: 0.5, color: '#0e3030' },
      { offset: 1, color: '#155555' },
    ],
    orbs: [
      { x: 0.22, y: 0.78, r: 0.55, color: 'rgba(56, 178, 172, 0.34)' },
      { x: 0.82, y: 0.2, r: 0.48, color: 'rgba(162, 232, 224, 0.28)' },
    ],
    previewCss:
      'radial-gradient(circle at 80% 20%, rgba(162,232,224,0.38), transparent 50%), linear-gradient(135deg, #092020 0%, #0e3030 50%, #155555 100%)',
  },
  {
    id: 'violet-mist',
    label: 'Violet Mist',
    kind: 'linear',
    angleDegrees: 128,
    stops: [
      { offset: 0, color: '#eae3ff' },
      { offset: 0.52, color: '#c9b4fa' },
      { offset: 1, color: '#8f7ae6' },
    ],
    previewCss: 'linear-gradient(128deg, #eae3ff 0%, #c9b4fa 52%, #8f7ae6 100%)',
  },
  {
    id: 'warm-alabaster',
    label: 'Warm Ivory',
    kind: 'radial',
    angleDegrees: 0,
    stops: [
      { offset: 0, color: '#ffffff' },
      { offset: 0.58, color: '#fafaf8' },
      { offset: 1, color: '#e8e4dd' },
    ],
    previewCss: 'radial-gradient(circle at 50% 45%, #ffffff 0%, #fafaf8 58%, #e8e4dd 100%)',
  },
  {
    id: 'obsidian-studio',
    label: 'Obsidian',
    kind: 'radial',
    angleDegrees: 0,
    stops: [
      { offset: 0, color: '#2b2847' },
      { offset: 0.55, color: '#18162c' },
      { offset: 1, color: '#0b0a14' },
    ],
    previewCss: 'radial-gradient(circle at 50% 35%, #2b2847 0%, #18162c 55%, #0b0a14 100%)',
  },
  {
    id: 'cobalt-bloom',
    label: 'Cobalt Bloom',
    kind: 'mesh',
    angleDegrees: 140,
    stops: [
      { offset: 0, color: '#172554' },
      { offset: 0.55, color: '#1e40af' },
      { offset: 1, color: '#3b82f6' },
    ],
    orbs: [
      { x: 0.16, y: 0.2, r: 0.5, color: 'rgba(147, 197, 253, 0.45)' },
      { x: 0.85, y: 0.78, r: 0.54, color: 'rgba(196, 181, 253, 0.35)' },
    ],
    previewCss:
      'radial-gradient(circle at 20% 20%, rgba(147,197,253,0.55), transparent 50%), linear-gradient(140deg, #172554 0%, #1e40af 55%, #3b82f6 100%)',
  },
  {
    id: 'aurora-slate',
    label: 'Aurora Slate',
    kind: 'mesh',
    angleDegrees: 130,
    stops: [
      { offset: 0, color: '#111827' },
      { offset: 0.5, color: '#134e4a' },
      { offset: 1, color: '#312e81' },
    ],
    orbs: [
      { x: 0.3, y: 0.25, r: 0.5, color: 'rgba(45, 212, 191, 0.36)' },
      { x: 0.75, y: 0.75, r: 0.55, color: 'rgba(167, 139, 250, 0.38)' },
    ],
    previewCss:
      'radial-gradient(circle at 30% 25%, rgba(45,212,191,0.45), transparent 50%), linear-gradient(130deg, #111827 0%, #134e4a 50%, #312e81 100%)',
  },
]);

/**
 * Look up a gradient preset by id with fallback to the default preset.
 * @param {string} id
 * @returns {GradientPreset}
 */
export function getGradientPreset(id) {
  return GRADIENT_PRESETS.find((preset) => preset.id === id) ?? GRADIENT_PRESETS[0];
}

/**
 * @typedef {Object} SolidColorOption
 * @property {string} hex
 * @property {string} label
 */

/** @type {readonly SolidColorOption[]} */
export const SOLID_COLORS = Object.freeze([
  { hex: '#1b1938', label: 'Primary Indigo' },
  { hex: '#0e0c1f', label: 'Deep Indigo' },
  { hex: '#0e3030', label: 'Deep Teal' },
  { hex: '#155555', label: 'Mid Teal' },
  { hex: '#c9b4fa', label: 'Soft Violet' },
  { hex: '#292827', label: 'Editorial Ink' },
  { hex: '#fafaf8', label: 'Soft Canvas' },
  { hex: '#e8e4dd', label: 'Warm Hairline' },
]);

/** Accepted custom background image MIME types (AGENTS.md §3.5) */
export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

/** Maximum custom background image file size in bytes (15 MB) */
export const MAX_IMAGE_FILE_BYTES = 15 * 1024 * 1024;

/** Maximum decoded custom background image dimension and total pixels (anti-decompression-bomb) */
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 36_000_000;

/** Accepted watermark / brand badge MIME types & size budget (2 MB) */
export const ALLOWED_WATERMARK_MIME_TYPES = Object.freeze([
  'image/png',
  'image/svg+xml',
  'image/webp',
]);
export const MAX_WATERMARK_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_WATERMARK_DIMENSION = 4096;

/** Shared corner placement options for Webcam PiP and Brand Watermark */
export const CORNER_OPTIONS = Object.freeze([
  { id: 'top-left', label: 'Top Left' },
  { id: 'top-right', label: 'Top Right' },
  { id: 'bottom-left', label: 'Bottom Left' },
  { id: 'bottom-right', label: 'Bottom Right' },
]);

/** Safe GIF WASM linear-memory ceilings (uncompressed RGBA frames) */
export const MAX_GIF_FRAMES = 300;
export const MAX_GIF_RAW_BYTES = 280 * 1024 * 1024;
