import { motion, useReducedMotion } from 'motion/react';
import { CheckCircle, ShieldCheck } from '@phosphor-icons/react';
import type { UninstallResult } from '@shared/types';
import { APPLE_EASE } from '../motion';

interface RemovedStepProps {
  result: UninstallResult;
  onClose: () => void;
}

export function RemovedStep({ result, onClose }: RemovedStepProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const fileLabel = result.removedFilesCount === 1 ? 'file' : 'files';

  return (
    <div className="flex h-full flex-col">
      {/* Animated Success Badge */}
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <div className="relative mb-3 flex h-14 w-14 items-center justify-center">
          {!prefersReducedMotion && (
            <motion.span
              aria-hidden="true"
              initial={{ scale: 0.85, opacity: 0.55 }}
              animate={{ scale: 1.58, opacity: 0 }}
              transition={{ duration: 0.72, ease: APPLE_EASE }}
              className="absolute inset-0 rounded-full bg-[#30D158]"
            />
          )}
          <motion.div
            initial={prefersReducedMotion ? false : { scale: 0.72, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 420, damping: 24 }}
            className="relative flex h-14 w-14 items-center justify-center rounded-full bg-[#30D158]/[0.16]"
          >
            <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">
              <motion.path
                d="M6.5 13.5 11 18l8.8-9.5"
                stroke="#30D158"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.42, delay: 0.08, ease: APPLE_EASE }}
              />
            </svg>
          </motion.div>
        </div>

        <motion.h1
          initial={prefersReducedMotion ? false : { opacity: 0, y: 12, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ duration: 0.48, delay: 0.14, ease: APPLE_EASE }}
          className="font-display m-0 text-[24px] font-extrabold leading-tight tracking-[-0.035em] text-white/95"
        >
          WindAI Removed
        </motion.h1>

        {/* Compact Summary Card */}
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.24, ease: APPLE_EASE }}
          className="mt-5 flex w-full flex-col gap-2.5 rounded-[18px] bg-[#0E0E11] px-4 py-3.5 text-left"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle
              size={16}
              weight="fill"
              className="shrink-0 text-[#30D158]"
              aria-hidden="true"
            />
            <p className="m-0 text-[12.5px] font-semibold text-white/92">
              Removed {result.removedFilesCount} WindAI {fileLabel} &amp; system shortcuts
            </p>
          </div>

          {result.preservedOtherFiles && (
            <div className="flex items-center gap-2.5 pt-0.5">
              <ShieldCheck
                size={16}
                weight="fill"
                className="shrink-0 text-[#30D158]"
                aria-hidden="true"
              />
              <p className="m-0 text-[12.5px] font-semibold text-[#30D158]">
                Your other files in that folder were kept safe
              </p>
            </div>
          )}
        </motion.div>
      </div>

      {/* Bottom Action */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.36, delay: 0.32, ease: APPLE_EASE }}
        className="mt-auto flex items-center justify-end pt-3"
      >
        <motion.button
          type="button"
          whileHover={prefersReducedMotion ? undefined : { scale: 1.025 }}
          whileTap={{ scale: 0.96 }}
          onClick={onClose}
          className="cursor-pointer rounded-full border-0 bg-white/[0.08] px-6 py-2 text-[13px] font-semibold text-white/92 transition-colors hover:bg-white/[0.14] outline-none"
        >
          Close
        </motion.button>
      </motion.div>
    </div>
  );
}
