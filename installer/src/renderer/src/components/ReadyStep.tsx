import { motion } from 'motion/react';
import { Check } from '@phosphor-icons/react';

/** WindAI opens when the ring is full. */
export function ReadyStep({ lines, seconds }: { lines: string[]; seconds: number }) {
  return (
    <div role="status" className="flex items-center gap-4 p-5 pr-7">
      <span className="relative flex h-14 w-14 shrink-0 items-center justify-center text-[#30D158]">
        <Check size={26} weight="bold" aria-hidden="true" />
        <svg aria-hidden="true" viewBox="0 0 56 56" fill="none" strokeWidth="4" strokeLinecap="round" className="absolute inset-0">
          <circle cx="28" cy="28" r="25" stroke="#2A2A31" />
          <motion.circle
            cx="28"
            cy="28"
            r="25"
            stroke="currentColor"
            transform="rotate(-90 28 28)"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: seconds, ease: 'linear' }}
          />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="font-display m-0 text-[19px] font-bold leading-tight tracking-[-0.02em] text-white">WindAI is ready</h1>
        {lines.map((line) => (
          <p key={line} className="m-0 mt-1 text-[13.5px] leading-snug text-[#B6B6C0]">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
