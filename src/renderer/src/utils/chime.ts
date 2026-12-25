/** Seconds after the start, and the note in Hz: a soft rising chord, then once more, quieter. */
const NOTES = [
  [0, 392, 1],
  [0.16, 523.25, 1],
  [0.32, 659.25, 1],
  [0.48, 783.99, 0.9],
  [1.9, 523.25, 0.55],
  [2.06, 659.25, 0.55],
  [2.22, 1046.5, 0.4],
] as const;
/** A struck wooden bar: a pure tone with a little of two higher ones that fade sooner. */
const TONES = [
  [1, 1, 1.9],
  [2, 0.16, 0.8],
  [3.93, 0.07, 0.25],
] as const;
export const CHIME_SECONDS = 4.6;

export function scheduleChime(audio: BaseAudioContext, at = audio.currentTime): void {
  const out = audio.createGain();
  out.gain.value = 0.16;
  const soft = audio.createBiquadFilter();
  soft.type = 'lowpass';
  soft.frequency.value = 3200;
  out.connect(soft).connect(audio.destination);
  for (const [delay, pitch, loud] of NOTES) {
    for (const [times, share, length] of TONES) {
      const tone = audio.createOscillator();
      const level = audio.createGain();
      const from = at + delay;
      tone.frequency.value = pitch * times;
      level.gain.setValueAtTime(0, from);
      level.gain.linearRampToValueAtTime(loud * share, from + 0.012);
      level.gain.exponentialRampToValueAtTime(0.0001, from + length);
      tone.connect(level).connect(out);
      tone.start(from);
      tone.stop(from + length);
    }
  }
}

export function playChime(): void {
  const audio = new AudioContext();
  scheduleChime(audio, audio.currentTime + 0.05);
  setTimeout(() => void audio.close(), (CHIME_SECONDS + 0.5) * 1000);
}
