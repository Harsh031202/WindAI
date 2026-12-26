import { useEffect, useState } from 'react';
import { cancelFrame, frame, motionValue, type MotionValue } from 'motion/react';
import { exampleBeat } from '@renderer/utils/exampleSong';
import { onMusicLevel, setMusicPulse } from '../../tauriBridge';

const FOLLOW_S = 0.018;

/** Eases a value toward the latest level, and schedules nothing once it is there. */
function createFollower() {
  const value = motionValue(0);
  let target = 0;
  let last = 0;
  const step = ({ timestamp }: { timestamp: number }) => {
    const dt = last ? Math.min((timestamp - last) / 1000, 0.05) : 0;
    last = timestamp;
    const gap = target - value.get();
    if (Math.abs(gap) < 0.004) {
      value.set(target);
      last = 0;
      cancelFrame(step);
    } else {
      value.set(value.get() + gap * (1 - Math.exp(-dt / FOLLOW_S)));
    }
  };
  const follow = (level: number) => {
    target = level;
    frame.update(step, true);
  };
  return { value, follow };
}

/** 0..1 beat of the given programs' sound, smoothed between the 50 levels a second that Rust sends. An example has a made-up beat. */
export function useMusicBreath(players: string[], example: boolean): MotionValue<number> {
  const [{ value, follow }] = useState(createFollower);
  const key = players.join();

  useEffect(() => {
    if (!key) return;
    if (example) {
      const timer = setInterval(() => follow(exampleBeat(performance.now() / 1000)), 20);
      return () => {
        clearInterval(timer);
        follow(0);
      };
    }
    const off = onMusicLevel(follow);
    void setMusicPulse(key.split(','));
    return () => {
      off();
      void setMusicPulse([]);
      follow(0); // settle instead of snapping back
    };
  }, [example, follow, key]);

  return value;
}
