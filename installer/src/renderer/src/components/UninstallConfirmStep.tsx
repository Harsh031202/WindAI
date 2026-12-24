import { motion, useReducedMotion } from 'motion/react';
import { APPLE_EASE } from '../motion';
import { ToggleSwitch } from './ToggleSwitch';

interface UninstallConfirmStepProps {
  installDir: string;
  antigravityConfigured: boolean;
  chromeEnabled: boolean;
  removeAntigravity: boolean;
  removeAppData: boolean;
  onToggleRemoveAntigravity: (next: boolean) => void;
  onToggleRemoveAppData: (next: boolean) => void;
  onCancel: () => void;
  onUninstall: () => void;
}

export function UninstallConfirmStep({
  installDir,
  antigravityConfigured,
  removeAntigravity,
  removeAppData,
  onToggleRemoveAntigravity,
  onToggleRemoveAppData,
  onCancel,
  onUninstall,
}: UninstallConfirmStepProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex flex-col items-center pt-1 text-center">
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, ease: APPLE_EASE }}
          className="mb-2.5 flex h-[26px] items-center justify-center gap-1.5 rounded-full bg-[#0E0E11] px-3 text-[11px] font-semibold tracking-[-0.01em] text-white/75"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[#FF453A]" aria-hidden="true" />
          <span>Uninstall</span>
        </motion.div>

        <motion.h1
          initial={prefersReducedMotion ? false : { opacity: 0, y: 10, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ duration: 0.44, delay: 0.04, ease: APPLE_EASE }}
          className="font-display m-0 text-[22px] font-bold leading-tight tracking-[-0.03em] text-white/95"
        >
          Remove WindAI
        </motion.h1>

        <motion.p
          initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38, delay: 0.1, ease: APPLE_EASE }}
          title={installDir}
          className="font-mono-path m-0 mt-1.5 max-w-[420px] truncate text-[11px] font-medium text-white/45"
        >
          {installDir}
        </motion.p>
      </div>

      {/* Options Card */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.16, ease: APPLE_EASE }}
        className="mt-6 flex flex-col gap-3 rounded-[18px] bg-[#0E0E11] px-4 py-4"
      >
        {antigravityConfigured && (
          <ToggleSwitch
            id="toggle-remove-antigravity"
            label="Remove Antigravity MCP & rules"
            checked={removeAntigravity}
            onChange={onToggleRemoveAntigravity}
            activeColor="#FF453A"
          />
        )}
        <ToggleSwitch
          id="toggle-remove-appdata"
          label="Delete saved tasks & preferences"
          checked={removeAppData}
          onChange={onToggleRemoveAppData}
          activeColor="#FF453A"
        />
      </motion.div>

      {/* Bottom Action Row */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.36, delay: 0.24, ease: APPLE_EASE }}
        className="mt-auto flex items-center justify-between pt-3"
      >
        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={onCancel}
          className="cursor-pointer rounded-full border-0 bg-white/[0.06] px-5 py-2 text-[12.5px] font-semibold text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white/95 outline-none"
        >
          Cancel
        </motion.button>

        <motion.button
          type="button"
          whileHover={prefersReducedMotion ? undefined : { scale: 1.025 }}
          whileTap={{ scale: 0.96 }}
          onClick={onUninstall}
          className="cursor-pointer rounded-full border-0 bg-[#FF453A] px-6 py-2 text-[13.5px] font-semibold tracking-[-0.015em] text-white transition-colors hover:bg-[#ff5a50] outline-none"
        >
          Uninstall
        </motion.button>
      </motion.div>
    </div>
  );
}
