/** Moments of the voice, from the middle of the pill outwards. Also in the shader (`u_voice`). */
export const SLOTS = 32;

const REACH = 11;
const WEIGHTS = Array.from({ length: 2 * REACH + 1 }, (_, i) => Math.exp(-((i - REACH) ** 2) / 42));
const TOTAL = WEIGHTS.reduce((a, b) => a + b);

/** Writes the height of the melting edge into `curve`. `history` is the loudness, newest first. */
export function shapeVoice(history: Float32Array, curve: Float32Array): void {
  for (let i = 0; i < SLOTS; i += 1) {
    let sum = 0;
    // Smoothed, because a step from one moment to the next would be a hard edge in the glass.
    for (let k = -REACH; k <= REACH; k += 1) {
      sum += history[Math.min(SLOTS - 1, Math.abs(i + k))] * WEIGHTS[k + REACH];
    }
    curve[i] = Math.min(1, (sum / TOTAL) * 1.25) * (1 - 0.55 * (i / (SLOTS - 1)) ** 2);
  }
}
