import { useEffect, useState } from 'react';
import { cancelFrame, frame, motionValue, type MotionValue } from 'motion/react';
import { SLOTS, shapeVoice } from '@renderer/utils/voiceCurve';
import type { VoiceShown } from '@shared/types';
import { onVoiceLevel, onVoiceState } from '../../tauriBridge';

const RISE_S = 0.025;
const FALL_S = 0.07;
const SLOT_S = 0.013;
const NOTHING = 0.004;
/** The coloured wave while a command is worked on. */
const COLOUR_S = 0.09;
const swell = (seconds: number) => 0.62 + 0.38 * Math.sin(seconds * 7.5);
/** Every second frame of a 144 Hz screen: the glass moves too softly to show more. */
const PAUSE_MS = 12;

export interface VoiceWave {
  /** 0..1, how loud the voice is right now. */
  loud: MotionValue<number>;
  curve: Float32Array;
  /** Strength and flow of the colours, only while a command is worked on. */
  rainbow: [number, number];
  /** Changes with every new `curve`. */
  moved: MotionValue<number>;
}

/** Follows the voice or runs by itself while working, and schedules nothing the rest of the time. */
function createWave() {
  const history = new Float32Array(SLOTS);
  const wave: VoiceWave = { loud: motionValue(0), curve: new Float32Array(SLOTS), rainbow: [0, 0], moved: motionValue(0) };
  let target = 0;
  let working = false;
  let last = 0;
  let carry = 0;
  const step = ({ timestamp }: { timestamp: number }) => {
    if (last && timestamp - last < PAUSE_MS) return;
    const dt = last ? Math.min((timestamp - last) / 1000, 0.05) : 0;
    last = timestamp;
    if (working) target = swell(timestamp / 1000);
    const { rainbow } = wave;
    rainbow[0] += (Number(working) - rainbow[0]) * (1 - Math.exp(-dt / COLOUR_S));
    rainbow[1] += dt * 0.22;
    const now = wave.loud.get();
    let next = now + (target - now) * (1 - Math.exp(-dt / (target > now ? RISE_S : FALL_S)));
    if (target < NOTHING && next < NOTHING) next = 0;
    for (carry += dt; carry > SLOT_S; carry -= SLOT_S) {
      history.copyWithin(1, 0);
      history[0] = next;
    }
    if (target < NOTHING && history.every((h) => h === 0)) {
      last = 0;
      carry = 0;
      rainbow[0] = 0;
      cancelFrame(step);
    }
    shapeVoice(history, wave.curve);
    wave.loud.set(next);
    wave.moved.set(wave.moved.get() + 1);
  };
  const follow = (level: number) => {
    target = level;
    // A quiet room does not start anything.
    if (level >= NOTHING) frame.update(step, true);
  };
  const work = (on: boolean) => {
    working = on;
    follow(on ? swell(performance.now() / 1000) : 0);
  };
  return { wave, follow, work };
}

/** What the voice pill shows (null when closed), and the voice that moves it. */
export function useVoice(): [VoiceShown | null, VoiceWave] {
  const [{ wave, follow, work }] = useState(createWave);
  const [shown, setShown] = useState<VoiceShown | null>(null);
  useEffect(() => {
    let listening = false;
    const offState = onVoiceState((next) => {
      listening = next.kind === 'listening' || next.kind === 'behind';
      work(next.kind === 'working');
      setShown(next.kind === 'closed' ? null : { ...next, kind: next.kind });
    });
    const offLevel = onVoiceLevel((level) => {
      if (listening) follow(level);
    });
    return () => {
      offState();
      offLevel();
      work(false);
    };
  }, [follow, work]);
  return [shown, wave];
}
