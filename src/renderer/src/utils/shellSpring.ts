import { cancelFrame, frame, type MotionValue } from 'motion/react';

export type ShellKey = 'w' | 'h' | 'r' | 'y';
export type ShellRect = Record<ShellKey, number>;

export const SPRING = { stiffness: 380, damping: 27, mass: 0.85 };

const OMEGA = Math.sqrt(SPRING.stiffness / SPRING.mass);
const DECAY = SPRING.damping / (2 * SPRING.mass); // damping ratio 0.75
const OMEGA_D = Math.sqrt(OMEGA * OMEGA - DECAY * DECAY);

const MAX_DT = 0.032;
const REST_PX = 0.05;
const REST_VELOCITY = 0.001 * 1000; // 0.001 px/ms
const KEYS: ShellKey[] = ['w', 'h', 'r', 'y'];

/** Exact damped-spring step, so 60, 144 and 240 Hz all trace the same curve. `x` is the offset from rest. */
export function stepSpring(x: number, v: number, dt: number): [number, number] {
  const e = Math.exp(-DECAY * dt);
  const c = Math.cos(OMEGA_D * dt);
  const s = Math.sin(OMEGA_D * dt) / OMEGA_D;
  return [
    e * (x * c + (v + DECAY * x) * s),
    e * (v * c - (DECAY * v + OMEGA * OMEGA * x) * s),
  ];
}

/**
 * Drives the island shell from Motion's requestAnimationFrame batch (same frame as the DOM write)
 * and unsubscribes at rest, so nothing is scheduled while the island is idle.
 */
export class ShellSpring {
  /** Extreme only: width velocity squeezes the height a little, like a drop of liquid. */
  liquid = false;
  private readonly values: Record<ShellKey, MotionValue<number>>;
  private target: ShellRect | null = null;
  private pos: ShellRect = { w: 0, h: 0, r: 0, y: 0 };
  private vel: ShellRect = { w: 0, h: 0, r: 0, y: 0 };
  private last = 0;

  constructor(values: Record<ShellKey, MotionValue<number>>) {
    this.values = values;
  }

  to(target: ShellRect): void {
    if (!this.target) {
      for (const k of KEYS) {
        // Read the speed before stop() clears it, so a live Lite -> Balanced switch keeps its momentum.
        this.vel[k] = this.values[k].getVelocity();
        this.values[k].stop();
        this.pos[k] = this.values[k].get();
      }
      this.last = 0;
      frame.update(this.tick, true);
    }
    this.target = target;
  }

  stop(): void {
    cancelFrame(this.tick);
    this.target = null;
  }

  private tick = ({ timestamp }: { timestamp: number }): void => {
    const target = this.target;
    if (!target) return;
    const dt = this.last ? Math.min((timestamp - this.last) / 1000, MAX_DT) : 0;
    this.last = timestamp;

    let resting = dt > 0;
    for (const k of KEYS) {
      const [x, v] = stepSpring(this.pos[k] - target[k], this.vel[k], dt);
      this.pos[k] = target[k] + x;
      this.vel[k] = v;
      if (Math.abs(x) >= REST_PX || Math.abs(v) >= REST_VELOCITY) resting = false;
    }
    if (resting) {
      this.stop();
      for (const k of KEYS) this.values[k].set(target[k]);
      return;
    }
    const squeeze = this.liquid ? Math.max(-3, Math.min(3, this.vel.w * 0.00125)) : 0;
    this.values.w.set(this.pos.w);
    this.values.h.set(this.pos.h - squeeze);
    this.values.r.set(Math.max(0, this.pos.r));
    this.values.y.set(this.pos.y);
  };
}
