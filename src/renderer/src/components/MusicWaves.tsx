import { useEffect, useRef } from 'react';
import { cancelFrame, frame, type MotionValue } from 'motion/react';

interface MusicWavesProps {
  /** 0..1 beat of the music. */
  beat: MotionValue<number>;
  /** The artwork's accent, as rgb() or rgba(). */
  color: string;
  strength: number;
  /** False hides the glow at once, as fast as the tabs switch. */
  visible: boolean;
  /** False lets the glow sink away, then nothing is scheduled any more. */
  on: boolean;
}

// Drawn tiny and stretched by the browser, which is what makes it soft without any blur filter.
const COLS = 96;
const ROWS = 40;
const FRAME_MS = 15; // at most about 60 a second
const TRAVEL_S = 0.55; // a beat's way from the middle to the edges
const HISTORY = 64;
// A beat starts instantly, which would show as a hard pillar; spreading it sideways makes it a hump.
const SPREAD = Array.from({ length: 37 }, (_, i) => Math.exp(-(((i - 18) / 7.5) ** 2) / 2));
const SPREAD_GAIN = 1.7 / SPREAD.reduce((a, b) => a + b); // and gives back the height that costs

/** A glow in the artwork's colour along the bottom edge. Every beat rises in the middle and rolls outwards. */
export function MusicWaves(props: MusicWavesProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const wakeRef = useRef<() => void>(() => {});

  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(COLS, ROWS);
    const { data } = image;
    const beats = new Float32Array(HISTORY); // newest first, one per step of TRAVEL_S
    const raw = new Float32Array(COLS);
    const rgb = [0, 0, 0];
    let shown = 0; // fades the whole glow in and out
    let swell = 0; // how lively the last second was
    let time = 0;
    let last = 0;
    let carry = 0;

    const draw = ({ timestamp }: { timestamp: number }) => {
      if (last && timestamp - last < FRAME_MS) return;
      const dt = last ? Math.min((timestamp - last) / 1000, 0.1) : 0;
      last = timestamp;
      const { beat, color, strength, on } = propsRef.current;
      const level = beat.get();
      time += dt;
      swell += (level - swell) * (1 - Math.exp(-dt / 0.6));
      shown += ((on ? 1 : 0) - shown) * (1 - Math.exp(-dt / 0.35));

      carry += dt;
      const step = TRAVEL_S / (HISTORY - 1);
      while (carry >= step) {
        carry -= step;
        beats.copyWithin(1, 0);
        beats[0] = level;
      }

      const target = color.match(/[\d.]+/g)?.map(Number) ?? [255, 255, 255];
      const blend = shown < 0.02 ? 1 : 1 - Math.exp(-dt / 0.4);
      // White and yellow covers are dimmed, so the white controls on top stay readable.
      const luma = 0.2126 * target[0] + 0.7152 * target[1] + 0.0722 * target[2];
      const dim = Math.min(1, 135 / luma);
      for (let c = 0; c < 3; c += 1) rgb[c] += (target[c] * dim - rgb[c]) * blend;

      for (let x = 0; x < COLS; x += 1) {
        const at = Math.abs(x / (COLS - 1) - 0.5) * 2 * (HISTORY - 1);
        const i = Math.floor(at);
        raw[x] = beats[i] + ((beats[i + 1] ?? beats[i]) - beats[i]) * (at - i);
      }

      for (let x = 0; x < COLS; x += 1) {
        const u = x / (COLS - 1);
        const away = Math.abs(u - 0.5) * 2;
        let hit = 0;
        for (let k = 0; k < SPREAD.length; k += 1) {
          hit += raw[Math.max(0, Math.min(COLS - 1, x + k - 18))] * SPREAD[k];
        }
        hit = Math.min(1, hit * SPREAD_GAIN);
        const hills =
          0.5 +
          0.3 * Math.sin(u * 9.5 + time * 0.9) +
          0.2 * Math.sin(u * 17 - time * 1.35 + 1.7);
        const power = strength * (0.55 * swell + 0.62 * hit * (1 - 0.3 * away));
        const height = Math.min(0.98, 0.2 + 0.24 * hills + power * (0.55 + 0.45 * hills));
        const light = 0.5 + 0.28 * hills + 0.4 * hit;
        for (let y = 0; y < ROWS; y += 1) {
          const up = (ROWS - 0.5 - y) / ROWS;
          const s = Math.max(0, 1 - up / height);
          const p = (y * COLS + x) * 4;
          // The brightest beats lean towards white at the very bottom.
          const white = 0.22 * hit * s * s;
          data[p] = rgb[0] + (255 - rgb[0]) * white;
          data[p + 1] = rgb[1] + (255 - rgb[1]) * white;
          data[p + 2] = rgb[2] + (255 - rgb[2]) * white;
          data[p + 3] = 255 * shown * Math.min(1, light) * s * s * (3 - 2 * s);
        }
      }
      ctx.putImageData(image, 0, 0);

      if (!on && shown < 0.004) {
        ctx.clearRect(0, 0, COLS, ROWS);
        shown = 0;
        last = 0;
        cancelFrame(draw);
      }
    };

    wakeRef.current = () => frame.update(draw, true);
    return () => {
      wakeRef.current = () => {};
      cancelFrame(draw);
    };
  }, []);

  useEffect(() => {
    if (props.on) wakeRef.current();
  }, [props.on]);

  return (
    <canvas
      ref={canvasRef}
      width={COLS}
      height={ROWS}
      aria-hidden="true"
      className="music-waves"
      style={{ opacity: props.visible ? 1 : 0 }}
    />
  );
}
