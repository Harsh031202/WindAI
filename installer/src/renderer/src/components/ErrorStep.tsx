import { motion } from 'motion/react';
import { WarningCircle } from '@phosphor-icons/react';

interface ErrorStepProps {
  title?: string;
  message: string;
  onBack: () => void;
  onRetry: () => void;
}

export function ErrorStep({
  title = 'Installation Failed',
  message,
  onBack,
  onRetry,
}: ErrorStepProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[#FF453A]/[0.16]">
          <WarningCircle size={28} weight="fill" className="text-[#FF453A]" aria-hidden="true" />
        </div>

        <h1 className="font-display m-0 text-[22px] font-extrabold leading-tight tracking-[-0.03em] text-white/95">
          {title}
        </h1>

        <div className="mt-4 w-full rounded-[18px] bg-[#0E0E11] px-4 py-3 text-left">
          <p className="m-0 max-h-[84px] overflow-y-auto break-words text-[12px] font-medium leading-relaxed text-white/75">
            {message || 'An unexpected error prevented WindAI from finishing setup.'}
          </p>
        </div>
      </div>

      <div className="mt-auto flex items-center justify-between pt-3">
        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={onBack}
          className="cursor-pointer rounded-full border-0 bg-white/[0.06] px-5 py-2 text-[12.5px] font-semibold text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white/95 outline-none"
        >
          Back
        </motion.button>

        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={onRetry}
          className="font-display cursor-pointer rounded-full border-0 bg-[#0A84FF] px-6 py-2 text-[13.5px] font-bold tracking-[-0.02em] text-white transition-colors hover:bg-[#1a8eff] outline-none"
        >
          Retry
        </motion.button>
      </div>
    </div>
  );
}
