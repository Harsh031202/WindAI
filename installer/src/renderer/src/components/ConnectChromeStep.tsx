import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, CheckCircle, Copy } from '@phosphor-icons/react';
import { APPLE_EASE } from '../motion';

interface ConnectChromeStepProps {
  chromeBridgePath: string;
  detected: boolean;
  onSkip: () => void;
  onOpenChromeExtensions: () => void;
  onCopyPath: (targetPath: string) => Promise<boolean>;
  onAutoAdvance: () => void;
}

function formatCompactPath(fullPath: string): string {
  const parts = fullPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 3) return fullPath;
  return `...\\${parts.slice(-2).join('\\')}`;
}

export function ConnectChromeStep({
  chromeBridgePath,
  detected,
  onSkip,
  onOpenChromeExtensions,
  onCopyPath,
  onAutoAdvance,
}: ConnectChromeStepProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [copiedRecently, setCopiedRecently] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!detected) return;
    const timer = window.setTimeout(() => {
      onAutoAdvance();
    }, 950);
    return () => window.clearTimeout(timer);
  }, [detected, onAutoAdvance]);

  const handleCopy = async () => {
    const ok = await onCopyPath(chromeBridgePath);
    if (!ok) return;
    setCopiedRecently(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedRecently(false);
    }, 1800);
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <motion.h1
          initial={prefersReducedMotion ? false : { opacity: 0, y: 8, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ duration: 0.44, ease: APPLE_EASE }}
          className="font-display m-0 truncate text-[19px] font-extrabold leading-tight tracking-[-0.03em] text-white/95"
        >
          Add Chrome Extension
        </motion.h1>

        <div className="flex h-[26px] shrink-0 items-center rounded-full bg-[#0E0E11] px-2.5 text-[11.5px] font-medium">
          <AnimatePresence mode="wait" initial={false}>
            {detected ? (
              <motion.span
                key="connected"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={{ duration: 0.18, ease: APPLE_EASE }}
                className="inline-flex items-center gap-1.5 font-semibold text-[#30D158]"
              >
                <CheckCircle size={13} weight="fill" aria-hidden="true" />
                <span>Connected</span>
              </motion.span>
            ) : (
              <motion.span
                key="waiting"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={{ duration: 0.18, ease: APPLE_EASE }}
                className="inline-flex items-center gap-1.5 text-white/55"
              >
                <motion.span
                  aria-hidden="true"
                  animate={
                    prefersReducedMotion ? undefined : { opacity: [1, 0.3, 1], scale: [1, 0.9, 1] }
                  }
                  transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
                  className="h-1.5 w-1.5 rounded-full bg-[#0A84FF]"
                />
                <span>Waiting...</span>
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Body switches smoothly into celebratory confirmation on detection */}
      <AnimatePresence mode="wait" initial={false}>
        {detected ? (
          <motion.div
            key="celebrate"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.28, ease: APPLE_EASE }}
            className="flex flex-1 flex-col items-center justify-center text-center"
          >
            <div className="relative mb-4 flex h-16 w-16 items-center justify-center">
              {!prefersReducedMotion && (
                <motion.span
                  aria-hidden="true"
                  initial={{ scale: 0.85, opacity: 0.55 }}
                  animate={{ scale: 1.65, opacity: 0 }}
                  transition={{ duration: 0.72, ease: APPLE_EASE }}
                  className="absolute inset-0 rounded-full bg-[#30D158]"
                />
              )}
              <motion.div
                initial={prefersReducedMotion ? false : { scale: 0.72, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 420, damping: 24 }}
                className="relative flex h-16 w-16 items-center justify-center rounded-full bg-[#30D158]/[0.16]"
              >
                <svg width="28" height="28" viewBox="0 0 26 26" fill="none" aria-hidden="true">
                  <motion.path
                    d="M6.5 13.5 11 18l8.8-9.5"
                    stroke="#30D158"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.4, delay: 0.06, ease: APPLE_EASE }}
                  />
                </svg>
              </motion.div>
            </div>

            <motion.p
              initial={prefersReducedMotion ? false : { opacity: 0, y: 8, filter: 'blur(5px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              transition={{ duration: 0.36, delay: 0.1, ease: APPLE_EASE }}
              className="font-display m-0 text-[20px] font-extrabold tracking-[-0.03em] text-white/95"
            >
              Chrome Extension Connected
            </motion.p>
            <p className="m-0 mt-1 text-[12px] font-medium text-white/48">
              Finishing setup...
            </p>
          </motion.div>
        ) : (
          <motion.div
            key="guide"
            initial={false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="flex min-h-0 flex-1 flex-col"
          >
            {/* Auto-Copied Path Strip */}
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.36, delay: 0.1, ease: APPLE_EASE }}
              className="mt-3.5 flex items-center justify-between gap-2.5 rounded-[14px] bg-[#0E0E11] px-3.5 py-2.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#30D158]/[0.15] text-[#30D158]">
                  <Check size={12} weight="bold" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-[11.5px] font-semibold leading-tight text-white/90">
                    Path copied to clipboard
                  </p>
                  <p
                    title={chromeBridgePath}
                    className="font-mono-path m-0 mt-0.5 truncate text-[11px] font-medium text-white/48"
                  >
                    {formatCompactPath(chromeBridgePath)}
                  </p>
                </div>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => void handleCopy()}
                aria-label="Copy extension path"
                title="Copy extension path"
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.06] text-white/70 transition-colors hover:bg-white/[0.12] hover:text-white/95 outline-none"
              >
                <AnimatePresence mode="wait" initial={false}>
                  {copiedRecently ? (
                    <motion.span
                      key="ok"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ duration: 0.14 }}
                      className="flex items-center justify-center text-[#30D158]"
                    >
                      <Check size={13} weight="bold" aria-hidden="true" />
                    </motion.span>
                  ) : (
                    <motion.span
                      key="cp"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ duration: 0.14 }}
                      className="flex items-center justify-center"
                    >
                      <Copy size={13} weight="fill" aria-hidden="true" />
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>
            </motion.div>

            {/* Clean 3-Step Visual Guide */}
            <motion.ol
              initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.18, ease: APPLE_EASE }}
              className="m-0 mt-2.5 flex list-none flex-col gap-3 rounded-[18px] bg-[#0E0E11] px-4 py-3.5"
            >
              <li className="flex items-center gap-3 text-[12.5px] font-medium text-white/82">
                <span className="tabular-nums-clean flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[11px] font-bold text-white/85">
                  1
                </span>
                <span className="leading-snug">
                  Open{' '}
                  <code className="font-mono-path rounded-[6px] bg-white/[0.07] px-1.5 py-0.5 text-[11px] font-medium text-white/90">
                    chrome://extensions
                  </code>{' '}
                  in Chrome
                </span>
              </li>

              <li className="flex items-center gap-3 text-[12.5px] font-medium text-white/82">
                <span className="tabular-nums-clean flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[11px] font-bold text-white/85">
                  2
                </span>
                <span className="leading-snug">
                  Turn on <strong className="font-semibold text-white/95">Developer mode</strong>{' '}
                  <span className="text-white/48">(top right)</span>
                </span>
              </li>

              <li className="flex items-center gap-3 text-[12.5px] font-medium text-white/82">
                <span className="tabular-nums-clean flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[11px] font-bold text-white/85">
                  3
                </span>
                <span className="leading-snug">
                  Click <strong className="font-semibold text-white/95">Load unpacked</strong>,
                  press{' '}
                  <kbd className="font-mono-path rounded-[6px] bg-white/[0.07] px-1.5 py-0.5 text-[11px] font-medium text-white/90">
                    Ctrl + V
                  </kbd>
                  , and hit <strong className="font-semibold text-white/95">Select Folder</strong>
                </span>
              </li>
            </motion.ol>

            {/* Bottom Row */}
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.36, delay: 0.24, ease: APPLE_EASE }}
              className="mt-auto flex items-center justify-between pt-3"
            >
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                onClick={onSkip}
                className="cursor-pointer rounded-full border-0 bg-transparent px-4 py-2 text-[12.5px] font-semibold text-white/50 transition-colors hover:bg-white/[0.06] hover:text-white/90 outline-none"
              >
                Skip
              </motion.button>

              <motion.button
                type="button"
                whileHover={prefersReducedMotion ? undefined : { scale: 1.02 }}
                whileTap={{ scale: 0.96 }}
                onClick={onOpenChromeExtensions}
                className="font-display cursor-pointer rounded-full border-0 bg-[#0A84FF] px-5 py-2 text-[12.5px] font-bold tracking-[-0.015em] text-white transition-colors hover:bg-[#1a8eff] outline-none"
              >
                Open Chrome Extensions
              </motion.button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
