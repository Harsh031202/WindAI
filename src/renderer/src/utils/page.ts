import { animate, motionValue } from 'motion/react';

/** Everything on the island's page is placed for this width, in the middle of the larger window. */
export const PAGE_WIDTH = 720;

/** The size being tried out in the settings against the one the window is zoomed to; 1 once saved. */
export const trial = motionValue(1);
/** Where `trial` is going. */
export let trialGoal = 1;

export function resizeTrial(goal: number, jump: boolean): void {
  const same = goal === trialGoal;
  trialGoal = goal;
  if (jump) trial.jump(goal);
  else if (!same) animate(trial, goal, { type: 'spring', stiffness: 240, damping: 26 });
}

type Box = { x: number; y: number; w: number; h: number };

/** Where something on the page will be in the window. */
export function toWindow({ x, y, w, h }: Box): Box {
  const s = trialGoal;
  return { x: window.innerWidth / 2 + (x - PAGE_WIDTH / 2) * s, y: y * s, w: w * s, h: h * s };
}

/** The place on the page at this place in the window. */
export function toPage(x: number, y: number): [x: number, y: number] {
  const s = trial.get();
  return [(x - window.innerWidth / 2) / s + PAGE_WIDTH / 2, y / s];
}
