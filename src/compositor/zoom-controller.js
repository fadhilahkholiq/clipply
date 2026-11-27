/**
 * @fileoverview Critically damped spring-interpolated Zoom & Pan focus controller.
 * Ensures smooth, jitter-free zoom transitions with strict viewport edge clamping.
 */

/**
 * Clamp a number to [min, max].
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
 * Closed-form critically damped spring step (zeta = 1).
 * Unconditionally stable with zero overshoot or oscillation.
 * @param {number} current
 * @param {number} target
 * @param {number} velocity
 * @param {number} omega Angular frequency (rad/s)
 * @param {number} dt Seconds elapsed
 * @returns {{ value: number, velocity: number, settled: boolean }}
 */
function stepCriticallyDampedSpring(current, target, velocity, omega, dt) {
  const delta = current - target;
  if (Math.abs(delta) < 1e-4 && Math.abs(velocity) < 1e-4) {
    return { value: target, velocity: 0, settled: true };
  }

  const temp = (velocity + omega * delta) * dt;
  const exp = Math.exp(-omega * dt);
  const nextValue = target + (delta + temp) * exp;
  const nextVelocity = (velocity - omega * temp) * exp;

  if (Math.abs(nextValue - target) < 1e-4 && Math.abs(nextVelocity) < 1e-4) {
    return { value: target, velocity: 0, settled: true };
  }

  return { value: nextValue, velocity: nextVelocity, settled: false };
}

export class ZoomController {
  /**
   * @param {Object} [options]
   * @param {number} [options.defaultZoomScale=1.85]
   * @param {number} [options.maxScale=2.5]
   * @param {number} [options.omega=12]
   */
  constructor({ defaultZoomScale = 1.85, maxScale = 2.5, omega = 12 } = {}) {
    this.defaultZoomScale = defaultZoomScale;
    this.maxScale = maxScale;
    this.omega = omega;

    // Current interpolated state
    this.scale = 1.0;
    this.focusX = 0.5;
    this.focusY = 0.5;

    // Spring velocities
    this.velScale = 0;
    this.velX = 0;
    this.velY = 0;

    // Target state
    this.targetScale = 1.0;
    this.targetX = 0.5;
    this.targetY = 0.5;

    /** @type {number | null} */
    this.lastTimestamp = null;
    /** @type {boolean} */
    this.animating = false;

    /** @type {Set<(zoomed: boolean) => void>} */
    this.listeners = new Set();
  }

  /**
   * Subscribe to target zoom state changes (zoomed vs unzoomed).
   * @param {(zoomed: boolean) => void} listener
   * @returns {() => void}
   */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  #notify() {
    const zoomed = this.isZoomed();
    for (const listener of this.listeners) {
      listener(zoomed);
    }
  }

  /**
   * Whether the target zoom is currently zoomed in (> 1.05x).
   * @returns {boolean}
   */
  isZoomed() {
    return this.targetScale > 1.05;
  }

  /**
   * Whether any spring axis is still actively interpolating.
   * @returns {boolean}
   */
  isAnimating() {
    return this.animating;
  }

  /**
   * Focus and zoom onto normalized screen coordinates [0..1, 0..1].
   * @param {number} normX
   * @param {number} normY
   * @param {number} [scale]
   */
  focusAt(normX, normY, scale = this.defaultZoomScale) {
    this.targetX = clamp(normX, 0, 1);
    this.targetY = clamp(normY, 0, 1);
    this.targetScale = clamp(scale, 1.0, this.maxScale);
    this.animating = true;
    this.lastTimestamp = null;
    this.#notify();
  }

  /**
   * Toggle zoom in at (normX, normY) or back out to 1.0x.
   * @param {number} [normX=0.5]
   * @param {number} [normY=0.5]
   */
  toggleZoom(normX = 0.5, normY = 0.5) {
    if (this.isZoomed()) {
      this.reset();
    } else {
      this.focusAt(normX, normY, this.defaultZoomScale);
    }
  }

  /**
   * Focus a preset quadrant (1: TL, 2: TR, 3: BL, 4: BR, 5: Center, 0: Reset).
   * @param {0 | 1 | 2 | 3 | 4 | 5} quadrant
   */
  focusQuadrant(quadrant) {
    switch (quadrant) {
      case 1:
        this.focusAt(0.22, 0.22);
        break;
      case 2:
        this.focusAt(0.78, 0.22);
        break;
      case 3:
        this.focusAt(0.22, 0.78);
        break;
      case 4:
        this.focusAt(0.78, 0.78);
        break;
      case 5:
        this.focusAt(0.5, 0.5);
        break;
      case 0:
      default:
        this.reset();
        break;
    }
  }

  /**
   * Smoothly return zoom to 1.0x centered.
   */
  reset() {
    this.targetScale = 1.0;
    this.targetX = 0.5;
    this.targetY = 0.5;
    this.animating = true;
    this.lastTimestamp = null;
    this.#notify();
  }

  /**
   * Advance spring simulation to `timestampMs`. Returns true while still animating.
   * @param {number} timestampMs
   * @returns {boolean}
   */
  step(timestampMs) {
    if (!Number.isFinite(timestampMs)) {
      return this.animating;
    }
    if (!this.animating) {
      this.lastTimestamp = timestampMs;
      return false;
    }

    const prevTs = this.lastTimestamp;
    this.lastTimestamp = timestampMs;

    // On first tick after trigger, advance by a standard 16.6ms step for immediate response
    const rawDt = prevTs === null ? 1 / 60 : (timestampMs - prevTs) / 1000;
    const dt = clamp(rawDt, 0.001, 0.05);

    const sStep = stepCriticallyDampedSpring(
      this.scale,
      this.targetScale,
      this.velScale,
      this.omega,
      dt
    );
    const xStep = stepCriticallyDampedSpring(
      this.focusX,
      this.targetX,
      this.velX,
      this.omega,
      dt
    );
    const yStep = stepCriticallyDampedSpring(
      this.focusY,
      this.targetY,
      this.velY,
      this.omega,
      dt
    );

    this.scale = sStep.value;
    this.velScale = sStep.velocity;
    this.focusX = xStep.value;
    this.velX = xStep.velocity;
    this.focusY = yStep.value;
    this.velY = yStep.velocity;

    this.animating = !(sStep.settled && xStep.settled && yStep.settled);
    return this.animating;
  }

  /**
   * Compute the edge-clamped source draw rectangle inside a mockup viewport (vx, vy, vw, vh).
   * Guarantees the zoomed frame never pulls away from any edge of the mockup viewport.
   * @param {number} vx
   * @param {number} vy
   * @param {number} vw
   * @param {number} vh
   * @returns {{ drawX: number, drawY: number, drawW: number, drawH: number, scale: number }}
   */
  computeViewportRect(vx, vy, vw, vh) {
    const safeScale = Math.max(1.0, this.scale);
    if (safeScale <= 1.0005) {
      return { drawX: vx, drawY: vy, drawW: vw, drawH: vh, scale: 1.0 };
    }

    const drawW = vw * safeScale;
    const drawH = vh * safeScale;

    const rawOffsetX = vw / 2 - this.focusX * drawW;
    const rawOffsetY = vh / 2 - this.focusY * drawH;

    // Strictly clamp offsets to [vw - drawW, 0] and [vh - drawH, 0] so no border gaps ever appear
    const clampedOffsetX = clamp(rawOffsetX, vw - drawW, 0);
    const clampedOffsetY = clamp(rawOffsetY, vh - drawH, 0);

    return {
      drawX: vx + clampedOffsetX,
      drawY: vy + clampedOffsetY,
      drawW,
      drawH,
      scale: safeScale,
    };
  }
}
