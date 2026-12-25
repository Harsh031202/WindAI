import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Broom,
  LinkBreak,
  Power,
  ShieldCheck,
  Trash,
} from '@phosphor-icons/react';
import type { InstallProgress } from '@shared/types';
import { APPLE_EASE, CONTROL_SPRING } from '../motion';

interface UninstallingStepProps {
  progress: InstallProgress;
}

function StageEmblem({ stage }: { stage: InstallProgress['stage'] }) {
  switch (stage) {
    case 'closing':
      return <Power size={26} weight="fill" className="text-[#FF453A]" aria-hidden="true" />;
    case 'antigravity':
    case 'claude':
      return <Broom size={26} weight="fill" className="text-[#FF453A]" aria-hidden="true" />;
    case 'shortcuts':
      return <LinkBreak size={26} weight="fill" className="text-[#FF453A]" aria-hidden="true" />;
    case 'finishing':
      return <ShieldCheck size={26} weight="fill" className="text-[#30D158]" aria-hidden="true" />;
    default:
      return <Trash size={26} weight="fill" className="text-[#FF453A]" aria-hidden="true" />;
  }
}

export function UninstallingStep({ progress }: UninstallingStepProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const clamped = Math.min(100, Math.max(0, Math.round(progress.percent)));

  return (
    <div className="flex h-full flex-col items-center justify-center px-2 text-center">
      {/* Pulsing Status Emblem */}
      <div className="relative mb-5 flex h-16 w-16 items-center justify-center">
        {!prefersReducedMotion && (
          <motion.span
            aria-hidden="true"
            animate={{ scale: [1, 1.24, 1], opacity: [0.3, 0.08, 0.3] }}
            transition={{ duration: 1.9, repeat: Infinity, ease: 'easeInOut' }}
            className="absolute inset-0 rounded-full bg-[#FF453A]"
          />
        )}
        <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-[#0E0E11]">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={progress.stage}
              initial={{ opacity: 0, scale: 0.78 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.78 }}
              transition={{ duration: 0.18, ease: APPLE_EASE }}
              className="flex items-center justify-center"
            >
              <StageEmblem stage={progress.stage} />
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* Live Percentage */}
      <p className="font-display tabular-nums-clean m-0 text-[32px] font-extrabold leading-none tracking-[-0.035em] text-white/95">
        {clamped}%
      </p>

      {/* Spring Progress Bar */}
      <div className="mt-5 h-[6px] w-full max-w-[360px] overflow-hidden rounded-full bg-[#1A1A1E]">
        <motion.div
          animate={{ width: `${Math.max(clamped, 3)}%` }}
          transition={CONTROL_SPRING}
          className="h-full rounded-full bg-[#FF453A]"
        />
      </div>

      {/* Crossfading Phase Caption */}
      <div className="mt-4 flex min-h-[38px] max-w-[380px] flex-col items-center">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={progress.caption}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: APPLE_EASE }}
            className="m-0 text-[13px] font-semibold tracking-[-0.01em] text-white/85"
          >
            {progress.caption}
          </motion.p>
        </AnimatePresence>
        <p className="font-mono-path m-0 mt-1 h-[15px] max-w-full truncate text-[11px] font-medium text-white/35">
          {progress.detail ?? ''}
        </p>
      </div>
    </div>
  );
}
