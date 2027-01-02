import type { Transition } from 'motion/react';

export const APPLE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/** The island changing its size. */
export const ISLAND_SPRING: Transition = { type: 'spring', visualDuration: 0.38, bounce: 0.12 };

export const CONTROL_SPRING: Transition = { type: 'spring', stiffness: 500, damping: 34 };

/** Only what the graphics card does alone: no blur. */
export const STEP_VARIANTS = {
  initial: { opacity: 0, scale: 0.96 },
  animate: { opacity: 1, scale: 1, transition: { duration: 0.36, delay: 0.06, ease: APPLE_EASE } },
  exit: { opacity: 0, scale: 0.98, pointerEvents: 'none' as const, transition: { duration: 0.14 } },
};
