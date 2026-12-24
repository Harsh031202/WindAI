import type { Graphics } from '@shared/types';

// Imported before anything else, because Motion keeps the requestAnimationFrame it finds at startup.
// Skipping whole screen frames keeps the pace even, which a fixed 60 on a 144 Hz screen would not.
const native = window.requestAnimationFrame.bind(window);
const nativeCancel = window.cancelAnimationFrame.bind(window);
const waiting = new Map<number, FrameRequestCallback>();
let every = 1;
let skipped = 0;
let scheduled = false;
let nextId = 1e9; // clear of the browser's own ids

function onFrame(now: number): void {
  skipped += 1;
  if (skipped < every) {
    native(onFrame);
    return;
  }
  skipped = 0;
  scheduled = false;
  const due = [...waiting.values()];
  waiting.clear();
  for (const callback of due) {
    try {
      callback(now);
    } catch (error) {
      reportError(error); // like the browser: one failing callback does not stop the others
    }
  }
}

window.requestAnimationFrame = (callback) => {
  if (every === 1) return native(callback);
  nextId += 1;
  waiting.set(nextId, callback);
  if (!scheduled) {
    scheduled = true;
    native(onFrame);
  }
  return nextId;
};

window.cancelAnimationFrame = (id) => {
  if (!waiting.delete(id)) nativeCancel(id);
};

/** Runs all scripted animation on every screen frame, every second one or every third one. */
export function setFrameRate(rate: Graphics['frameRate']): void {
  every = { full: 1, half: 2, third: 3 }[rate];
}
