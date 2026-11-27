/**
 * @fileoverview Anti-throttling drift-compensated frame ticker Web Worker.
 * Drives CompositorEngine.renderFrame() during RECORDING so frame rates stay
 * steady even when the user switches away from the Clipply browser tab.
 */

let running = false;
let intervalMs = 1000 / 30;
/** @type {number | null} */
let timerId = null;
let nextTickAt = 0;

function clearScheduledTick() {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

function scheduleNextTick() {
  if (!running) return;
  const now = performance.now();
  const delay = Math.max(0, nextTickAt - now);

  timerId = setTimeout(() => {
    timerId = null;
    if (!running) return;

    const tickTime = performance.now();
    self.postMessage({ type: 'tick', timestamp: tickTime });

    nextTickAt += intervalMs;
    // Prevent burst catch-up if main thread or device slept for multiple intervals
    if (tickTime - nextTickAt > intervalMs * 3) {
      nextTickAt = tickTime + intervalMs;
    }

    scheduleNextTick();
  }, delay);
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'start') {
    const fps = typeof data.fps === 'number' && data.fps > 0 ? data.fps : 30;
    intervalMs = 1000 / Math.min(120, Math.max(1, fps));
    clearScheduledTick();
    running = true;
    nextTickAt = performance.now();
    // Emit initial frame pulse immediately
    self.postMessage({ type: 'tick', timestamp: nextTickAt });
    nextTickAt += intervalMs;
    scheduleNextTick();
  } else if (data.type === 'setFps') {
    const fps = typeof data.fps === 'number' && data.fps > 0 ? data.fps : 30;
    intervalMs = 1000 / Math.min(120, Math.max(1, fps));
    nextTickAt = performance.now() + intervalMs;
  } else if (data.type === 'pause') {
    running = false;
    clearScheduledTick();
  } else if (data.type === 'resume') {
    if (!running) {
      running = true;
      nextTickAt = performance.now();
      self.postMessage({ type: 'tick', timestamp: nextTickAt });
      nextTickAt += intervalMs;
      scheduleNextTick();
    }
  } else if (data.type === 'stop') {
    running = false;
    clearScheduledTick();
  }
});
