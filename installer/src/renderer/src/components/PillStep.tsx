import { motion } from 'motion/react';
import type { InstallProgress } from '@shared/types';
import { AppIcon } from './Parts';

/** The island while it works. */
export function PillStep({ title, color, progress }: { title: string; color: string; progress: InstallProgress }) {
  const percent = Math.min(100, Math.max(0, Math.round(progress.percent)));
  return (
    <div
      role="progressbar"
      aria-label={title}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="flex h-16 items-center gap-3 pl-3.5 pr-4"
    >
      <AppIcon size={38} />
      <h1 className="font-display m-0 flex-1 text-[16px] font-bold tracking-[-0.01em] text-white">{title}</h1>
      <span className="tabular-nums-clean text-[14px] font-medium text-[#C4C4CC]">{percent}%</span>
      <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32" fill="none" strokeWidth="3.5" strokeLinecap="round">
        <circle cx="16" cy="16" r="13" stroke="#2A2A31" />
        <motion.circle
          cx="16"
          cy="16"
          r="13"
          stroke={color}
          transform="rotate(-90 16 16)"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: Math.max(percent, 3) / 100 }}
          transition={{ type: 'spring', stiffness: 120, damping: 24 }}
        />
      </svg>
    </div>
  );
}
