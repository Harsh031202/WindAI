import { motion, useReducedMotion } from 'motion/react';

interface GreetingViewProps {
  greeting: string;
  phase: 'enter' | 'exit';
  onClick: () => void;
}

export function GreetingView({ greeting, phase, onClick }: GreetingViewProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  return (
    <button
      type="button"
      data-greeting-pill="true"
      onClick={onClick}
      aria-label={`${greeting}. Activate to expand Dynamic Island`}
      className="flex h-[54px] min-w-[230px] max-w-[540px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent px-7 outline-none"
    >
      <motion.span
        initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: 3 }}
        animate={
          phase === 'exit'
            ? prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.97, y: -1 }
            : prefersReducedMotion
              ? { opacity: 1 }
              : { opacity: 1, scale: 1, y: 0 }
        }
        transition={
          phase === 'exit'
            ? { duration: 0.32, ease: [0.4, 0, 1, 1] }
            : { duration: 0.34, ease: [0.22, 1, 0.36, 1] }
        }
        className="block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-[16px] font-bold leading-none tracking-[-0.022em] text-white"
      >
        {greeting}
      </motion.span>
    </button>
  );
}
