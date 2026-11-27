import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIST_DIR = new URL('../dist', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB (26,214,400 bytes) Cloudflare Pages limit
const MAX_WASM_BUDGET_BYTES = 5 * 1024 * 1024; // 5 MiB target total WASM footprint

/**
 * Recursively collect all files inside a directory.
 * @param {string} dir
 * @returns {string[]}
 */
function walkFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

if (!existsSync(DIST_DIR)) {
  console.error('[verify-dist] ERROR: dist/ directory does not exist. Run `npm run build` first.');
  process.exit(1);
}

// 1. Verify mandatory Cloudflare Pages entry & headers
const indexPath = join(DIST_DIR, 'index.html');
if (!existsSync(indexPath)) {
  console.error('[verify-dist] ERROR: dist/index.html is missing.');
  process.exit(1);
}

const headersPath = join(DIST_DIR, '_headers');
if (!existsSync(headersPath)) {
  console.error('[verify-dist] ERROR: dist/_headers is missing (required for Cloudflare Pages CSP).');
  process.exit(1);
}

const headersContent = readFileSync(headersPath, 'utf8');
for (const requiredDirective of [
  'Content-Security-Policy:',
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  'Permissions-Policy:',
]) {
  if (!headersContent.includes(requiredDirective)) {
    console.error(`[verify-dist] ERROR: dist/_headers missing required directive: ${requiredDirective}`);
    process.exit(1);
  }
}

// 2. Scan all files in dist/ for 25 MiB hard cap & WASM footprint budget
const files = walkFiles(DIST_DIR);
if (files.length === 0) {
  console.error('[verify-dist] ERROR: dist/ contains no files.');
  process.exit(1);
}

let maxObserved = 0;
let maxRel = '';
let wasmFootprintBytes = 0;

for (const file of files) {
  const { size } = statSync(file);
  const rel = relative(DIST_DIR, file).replace(/\\/g, '/');

  if (size > maxObserved) {
    maxObserved = size;
    maxRel = rel;
  }

  if (size > MAX_FILE_BYTES) {
    const mib = (size / (1024 * 1024)).toFixed(2);
    console.error(
      `[verify-dist] ERROR: ${rel} is ${mib} MiB (${size} bytes), exceeding 25 MiB limit.`
    );
    process.exit(1);
  }

  if (rel.endsWith('.wasm') || rel.includes('h264-mp4-encoder')) {
    wasmFootprintBytes += size;
  }

  // Ensure monolithic @ffmpeg/core was never bundled
  if (rel.includes('ffmpeg')) {
    console.error(`[verify-dist] ERROR: Forbidden ffmpeg asset detected in dist/: ${rel}`);
    process.exit(1);
  }
}

if (wasmFootprintBytes > MAX_WASM_BUDGET_BYTES) {
  const wasmMib = (wasmFootprintBytes / (1024 * 1024)).toFixed(2);
  console.error(
    `[verify-dist] ERROR: Combined WASM encoder footprint is ${wasmMib} MiB (exceeds 5 MiB target).`
  );
  process.exit(1);
}

console.log(
  `[verify-dist] OK: ${files.length} files in dist/, dist/_headers verified, largest ${maxRel} (${(
    maxObserved / 1024
  ).toFixed(1)} KiB < 25 MiB), WASM footprint ${(wasmFootprintBytes / 1024).toFixed(1)} KiB (< 5 MiB).`
);
