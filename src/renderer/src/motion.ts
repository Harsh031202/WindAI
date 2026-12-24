import type { Transition } from 'motion/react';
import { SPRING } from '@renderer/utils/shellSpring';

const LITE_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 33,
  mass: 0.85,
};
const LITE_CARD: Transition = {
  layout: { type: 'spring', stiffness: 380, damping: 32 },
  duration: 0.2,
};
const LITE_CARD_EXIT: Transition = { duration: 0.24, ease: [0.22, 1, 0.36, 1] };

const FLUID_SPRING = { type: 'spring' as const, ...SPRING };
const FLUID_CARD: Transition = { ...FLUID_SPRING, opacity: { duration: 0.2 } };

// Live bindings: components read them while rendering, so a preset change reaches all of them.
export let ISLAND_SPRING: Transition = LITE_SPRING;
export let CARD_TRANSITION: Transition = LITE_CARD;
export let CARD_EXIT_TRANSITION: Transition = LITE_CARD_EXIT;

export function applyMotionPreset(sprung: boolean): void {
  const lite = !sprung;
  ISLAND_SPRING = lite ? LITE_SPRING : FLUID_SPRING;
  CARD_TRANSITION = lite ? LITE_CARD : FLUID_CARD;
  CARD_EXIT_TRANSITION = lite ? LITE_CARD_EXIT : FLUID_CARD;
}

export const GLIMPSE_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 33,
  mass: 0.85,
};

export const GREETING_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 33,
  mass: 0.85,
};

export const CONTENT_SWAP_INITIAL = {
  opacity: 0,
  scale: 0.96,
};

export const CONTENT_SWAP_ANIMATE = {
  opacity: 1,
  scale: 1,
};

export const CONTENT_SWAP_EXIT = {
  opacity: 0,
  scale: 0.96,
};

export const CONTENT_SWAP_TRANSITION: Transition = {
  duration: 0.14,
  ease: [0.22, 1, 0.36, 1],
};

// Balanced and Extreme: opacity only, because the content glides in block by block (see index.css).
export const FLUID_SWAP_INITIAL = { opacity: 0 };

export const FLUID_SWAP_EXIT = { opacity: 0, y: -4 };

export const FLUID_SWAP_TRANSITION: Transition = {
  duration: 0.12,
  ease: 'easeOut',
};
