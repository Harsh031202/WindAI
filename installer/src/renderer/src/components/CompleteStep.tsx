import { motion, useReducedMotion } from 'motion/react';
import { CheckCircle, FolderOpen, PuzzlePiece, WarningCircle } from '@phosphor-icons/react';
import type { InstallResult } from '@shared/types';
import { APPLE_EASE } from '../motion';

export type ChromeSetupStatus = 'disabled' | 'connected' | 'skipped';

interface CompleteStepProps {
  result: InstallResult;
  chromeStatus: ChromeSetupStatus;
  claudeWanted: boolean;
  onOpenFolder: (targetPath: string) => void;
  onClose: () => void;
  onLaunch: () => void;
}

export function CompleteStep({
  result,
  chromeStatus,
  claudeWanted,
  onOpenFolder,
  onClose,
  onLaunch,
}: CompleteStepProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  return (
    <div className="flex h-full flex-col">
      {/* Animated Success Badge */}
      <div className="flex flex-col items-center pt-1 text-center">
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
          className="font-display m-0 text-[26px] font-extrabold leading-tight tracking-[-0.035em] text-white/95"
        >
          All Set
        </motion.h1>
      </div>

      {/* Compact Summary Card */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.24, ease: APPLE_EASE }}
        className="mt-4 flex flex-col gap-2.5 rounded-[18px] bg-[#0E0E11] px-4 py-3.5"
      >
        {/* Row: WindAI installed */}
        <div className="flex items-start gap-2.5">
          <CheckCircle
            size={16}
            weight="fill"
            className="mt-0.5 shrink-0 text-[#30D158]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[12.5px] font-semibold leading-tight text-white/95">
              WindAI installed
            </p>
            <p
              title={result.installDir}
              className="font-mono-path m-0 mt-0.5 truncate text-[10.5px] font-medium text-white/45"
            >
              {result.installDir}
            </p>
          </div>
        </div>

        {/* Row: Antigravity */}
        {result.antigravityConfigured && (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <CheckCircle
                size={16}
                weight="fill"
                className="shrink-0 text-[#30D158]"
                aria-hidden="true"
              />
              <p className="m-0 truncate text-[12.5px] font-semibold text-white/92">
                Antigravity MCP &amp; rules connected
              </p>
            </div>
            <span className="shrink-0 text-[10.5px] font-medium text-white/42">
              Restart once
            </span>
          </div>
        )}

        {/* Row: Claude Code */}
        {claudeWanted && (
          <div className="flex items-center gap-2.5 pt-0.5">
            {result.claudeConfigured ? (
              <CheckCircle
                size={16}
                weight="fill"
                className="shrink-0 text-[#30D158]"
                aria-hidden="true"
              />
            ) : (
              <WarningCircle
                size={16}
                weight="fill"
                className="shrink-0 text-[#FF9F0A]"
                aria-hidden="true"
              />
            )}
            <p className="m-0 truncate text-[12.5px] font-semibold text-white/92">
              {result.claudeConfigured
                ? 'Claude Code connected'
                : 'Claude Code not connected. Try it in WindAI Settings'}
            </p>
          </div>
        )}

        {/* Row: Chrome connected */}
        {chromeStatus === 'connected' && (
          <div className="flex items-center gap-2.5 pt-0.5">
            <CheckCircle
              size={16}
              weight="fill"
              className="shrink-0 text-[#30D158]"
              aria-hidden="true"
            />
            <p className="m-0 truncate text-[12.5px] font-semibold text-white/92">
              Chrome extension connected
            </p>
          </div>
        )}

        {/* Row: Chrome skipped */}
        {chromeStatus === 'skipped' && (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <PuzzlePiece
                size={16}
                weight="duotone"
                className="shrink-0 text-white/45"
                aria-hidden="true"
              />
              <p className="m-0 truncate text-[12.5px] font-medium text-white/55">
                Chrome extension skipped
              </p>
            </div>
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() => onOpenFolder(result.chromeBridgePath)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-white/[0.07] px-2.5 py-1 text-[11px] font-semibold text-white/80 transition-colors hover:bg-white/[0.13] hover:text-white/95 outline-none"
            >
              <FolderOpen size={12} weight="fill" aria-hidden="true" />
              <span>Folder</span>
            </motion.button>
          </div>
        )}
      </motion.div>

      {/* Bottom Actions */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.36, delay: 0.32, ease: APPLE_EASE }}
        className="mt-auto flex items-center justify-between pt-3"
      >
        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={onClose}
          className="cursor-pointer rounded-full border-0 bg-white/[0.06] px-5 py-2 text-[12.5px] font-semibold text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white/95 outline-none"
        >
          Close
        </motion.button>

        <motion.button
          type="button"
          whileHover={prefersReducedMotion ? undefined : { scale: 1.025 }}
          whileTap={{ scale: 0.96 }}
          onClick={onLaunch}
          className="font-display cursor-pointer rounded-full border-0 bg-[#0A84FF] px-6 py-2 text-[13.5px] font-bold tracking-[-0.02em] text-white transition-colors hover:bg-[#1a8eff] outline-none"
        >
          Launch WindAI
        </motion.button>
      </motion.div>
    </div>
  );
}
