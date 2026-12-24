import type { Transition } from 'motion/react';

export const APPLE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const STEP_SPRING: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 34,
  mass: 0.88,
};

export const PILL_SPRING: Transition = {
  type: 'spring',
  stiffness: 320,
  damping: 28,
  mass: 0.9,
};

export const CONTROL_SPRING: Transition = {
  type: 'spring',
  stiffness: 500,
  damping: 34,
};

export const STEP_VARIANTS = {
  initial: { opacity: 0, x: 24 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -24 },
};
