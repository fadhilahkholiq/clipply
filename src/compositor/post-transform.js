/**
 * @fileoverview Deterministic post-recording transform & non-destructive timeline helpers.
 * Shared between ReviewStudio canvas preview and ExportManager/FrameExtractor so
 * live preview playback and MP4/GIF exports match frame-for-frame.
 */

/**
 * @typedef {Object} ZoomKeyframe
 * @property {string} id
 * @property {number} start Source timestamp (seconds)
 * @property {number} end Source timestamp (seconds)
 * @property {number} scale Target zoom factor (1.25 .. 2.5)
 * @property {number} focusX Normalized horizontal focal point (0 .. 1)
 * @property {number} focusY Normalized vertical focal point (0 .. 1)
 */

/**
 * @typedef {Object} CutSegment
 * @property {string} id
 * @property {number} start Source timestamp (seconds)
 * @property {number} end Source timestamp (seconds)
 */

/**
 * @typedef {Object} KeptInterval
 * @property {number} start
 * @property {number} end
 * @property {number} duration
 */

/**
 * Clamp a number within [min, max].
 * @param {number} val
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(val, min, max) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

/**
 * Smooth C2 quintic easing curve in [0..1] for studio-grade zoom transitions.
 * @param {number} u
 * @returns {number}
 */
function smootherstep(u) {
  const t = clamp(u, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Compute normalized envelope weight [0..1] for a zoom keyframe at `timeSec`.
 * Deterministic pure function independent of frame rate.
 * @param {number} timeSec
 * @param {ZoomKeyframe} kf
 * @returns {number}
 */
function computeKeyframeEnvelope(timeSec, kf) {
  if (!kf || !Number.isFinite(kf.start) || !Number.isFinite(kf.end)) return 0;
  const span = kf.end - kf.start;
  if (span <= 0.05) return 0;
  if (timeSec <= kf.start || timeSec >= kf.end) return 0;

  const easeDur = Math.min(0.38, Math.max(0.05, span * 0.25));
  if (timeSec < kf.start + easeDur) {
    return smootherstep((timeSec - kf.start) / easeDur);
  }
  if (timeSec > kf.end - easeDur) {
    return smootherstep((kf.end - timeSec) / easeDur);
  }
  return 1;
}

/**
 * Deterministically evaluate post-recording zoom transform `{ scale, focusX, focusY }`
 * at source timestamp `timeSec`.
 * @param {number} timeSec
 * @param {readonly ZoomKeyframe[]} [zoomKeyframes=[]]
 * @returns {{ scale: number, focusX: number, focusY: number }}
 */
export function evaluatePostTransform(timeSec, zoomKeyframes = []) {
  if (!Array.isArray(zoomKeyframes) || zoomKeyframes.length === 0) {
    return { scale: 1, focusX: 0.5, focusY: 0.5 };
  }

  let totalWeight = 0;
  let weightedScale = 0;
  let weightedX = 0;
  let weightedY = 0;
  let maxWeight = 0;
  /** @type {ZoomKeyframe | null} */
  let dominant = null;

  for (const kf of zoomKeyframes) {
    const w = computeKeyframeEnvelope(timeSec, kf);
    if (w <= 0) continue;
    const clampedScale = clamp(kf.scale, 1, 2.5);
    const fx = clamp(kf.focusX, 0, 1);
    const fy = clamp(kf.focusY, 0, 1);

    totalWeight += w;
    weightedScale += w * (1 + (clampedScale - 1) * w);
    weightedX += w * fx;
    weightedY += w * fy;

    if (w > maxWeight) {
      maxWeight = w;
      dominant = kf;
    }
  }

  if (totalWeight <= 0 || !dominant) {
    return { scale: 1, focusX: 0.5, focusY: 0.5 };
  }

  // Single active keyframe (typical non-overlapping case) avoids blending ambiguity
  if (Math.abs(totalWeight - maxWeight) < 1e-5) {
    const targetScale = clamp(dominant.scale, 1, 2.5);
    return {
      scale: 1 + (targetScale - 1) * maxWeight,
      focusX: clamp(dominant.focusX, 0, 1),
      focusY: clamp(dominant.focusY, 0, 1),
    };
  }

  return {
    scale: clamp(weightedScale / totalWeight, 1, 2.5),
    focusX: clamp(weightedX / totalWeight, 0, 1),
    focusY: clamp(weightedY / totalWeight, 0, 1),
  };
}

/**
 * Compute edge-clamped draw rectangle inside `(width, height)` canvas for zoom transform.
 * Guarantees zoomed frames never expose blank canvas borders.
 * @param {number} width
 * @param {number} height
 * @param {number} scale
 * @param {number} focusX
 * @param {number} focusY
 * @returns {{ drawX: number, drawY: number, drawW: number, drawH: number, scale: number }}
 */
export function computeClampedZoomDrawRect(width, height, scale, focusX, focusY) {
  const safeScale = clamp(scale, 1, 2.5);
  if (safeScale <= 1.0005) {
    return { drawX: 0, drawY: 0, drawW: width, drawH: height, scale: 1 };
  }

  const drawW = width * safeScale;
  const drawH = height * safeScale;

  const rawOffsetX = width / 2 - clamp(focusX, 0, 1) * drawW;
  const rawOffsetY = height / 2 - clamp(focusY, 0, 1) * drawH;

  return {
    drawX: clamp(rawOffsetX, width - drawW, 0),
    drawY: clamp(rawOffsetY, height - drawH, 0),
    drawW,
    drawH,
    scale: safeScale,
  };
}

/**
 * Build sorted, non-overlapping kept intervals after subtracting `cutSegments`
 * from `[trimStart, trimEnd]`, along with total kept source duration.
 * @param {number} trimStart
 * @param {number} trimEnd
 * @param {readonly CutSegment[]} [cutSegments=[]]
 * @returns {{ intervals: KeptInterval[], cuts: CutSegment[], totalDurationSec: number }}
 */
export function buildKeptIntervals(trimStart, trimEnd, cutSegments = []) {
  const safeStart = Math.max(0, Number.isFinite(trimStart) ? trimStart : 0);
  const safeEnd = Math.max(safeStart, Number.isFinite(trimEnd) ? trimEnd : safeStart);

  if (safeEnd - safeStart <= 0.005) {
    return { intervals: [], cuts: [], totalDurationSec: 0 };
  }

  /** @type {CutSegment[]} */
  const clampedCuts = [];
  if (Array.isArray(cutSegments)) {
    for (const seg of cutSegments) {
      if (!seg) continue;
      const cStart = clamp(seg.start, safeStart, safeEnd);
      const cEnd = clamp(seg.end, safeStart, safeEnd);
      if (cEnd - cStart > 0.01) {
        clampedCuts.push({
          id: String(seg.id || ''),
          start: cStart,
          end: cEnd,
        });
      }
    }
  }

  clampedCuts.sort((a, b) => a.start - b.start);

  /** @type {CutSegment[]} */
  const mergedCuts = [];
  for (const cut of clampedCuts) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && cut.start <= prev.end + 0.001) {
      prev.end = Math.max(prev.end, cut.end);
    } else {
      mergedCuts.push({ ...cut });
    }
  }

  /** @type {KeptInterval[]} */
  const intervals = [];
  let cursor = safeStart;

  for (const cut of mergedCuts) {
    if (cut.start - cursor > 0.015) {
      intervals.push({
        start: cursor,
        end: cut.start,
        duration: cut.start - cursor,
      });
    }
    cursor = Math.max(cursor, cut.end);
  }

  if (safeEnd - cursor > 0.015) {
    intervals.push({
      start: cursor,
      end: safeEnd,
      duration: safeEnd - cursor,
    });
  }

  const totalDurationSec = intervals.reduce((sum, seg) => sum + seg.duration, 0);
  return { intervals, cuts: mergedCuts, totalDurationSec };
}

/**
 * Map a position `keptTimeSec` (in [0 .. totalDurationSec]) onto the corresponding
 * original recording timestamp across `keptIntervals`.
 * @param {number} keptTimeSec
 * @param {readonly KeptInterval[]} keptIntervals
 * @returns {number}
 */
export function mapKeptTimeToSourceTime(keptTimeSec, keptIntervals) {
  if (!keptIntervals || keptIntervals.length === 0) return 0;
  let remaining = Math.max(0, keptTimeSec);
  for (const seg of keptIntervals) {
    if (remaining <= seg.duration) {
      return seg.start + remaining;
    }
    remaining -= seg.duration;
  }
  const last = keptIntervals[keptIntervals.length - 1];
  return last.end;
}

/**
 * Clamp and validate playback/export speed multiplier.
 * @param {number} speed
 * @returns {number}
 */
export function normalizeSpeed(speed) {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return 1;
  return clamp(speed, 0.5, 4);
}
