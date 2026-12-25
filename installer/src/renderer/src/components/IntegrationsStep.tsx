import { motion, useReducedMotion } from 'motion/react';
import antigravityLogoUrl from '../assets/antigravity-official.png';
import chromeLogoUrl from '../assets/chrome-official.png';
import claudeLogoUrl from '../assets/claude-code.svg';
import { APPLE_EASE } from '../motion';
import { ToggleSwitch } from './ToggleSwitch';

interface IntegrationsStepProps {
  enableChrome: boolean;
  enableAntigravity: boolean;
  antigravityDetected: boolean;
  enableClaude: boolean;
  claudeDetected: boolean;
  onToggleChrome: (next: boolean) => void;
  onToggleAntigravity: (next: boolean) => void;
  onToggleClaude: (next: boolean) => void;
  onBack: () => void;
  onInstall: () => void;
}

export function IntegrationsStep({
  enableChrome,
  enableAntigravity,
  antigravityDetected,
  enableClaude,
  claudeDetected,
  onToggleChrome,
  onToggleAntigravity,
  onToggleClaude,
  onBack,
  onInstall,
}: IntegrationsStepProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="pt-1 text-center">
        <motion.h1
          initial={prefersReducedMotion ? false : { opacity: 0, y: 10, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ duration: 0.44, ease: APPLE_EASE }}
          className="font-display m-0 text-[24px] font-extrabold leading-[1.12] tracking-[-0.03em] text-white/95"
        >
          Integrations
        </motion.h1>
        <motion.p
          initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38, delay: 0.08, ease: APPLE_EASE }}
          className="m-0 mt-1 text-[12.5px] font-medium tracking-[-0.01em] text-white/50"
        >
          Connect WindAI with Chrome, Antigravity and Claude
        </motion.p>
      </div>

      {/* Card A — Chrome Features */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.14, ease: APPLE_EASE }}
        className="mt-5 rounded-[18px] bg-[#0E0E11] px-4 py-2.5"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-white/[0.04]">
            <img
              src={chromeLogoUrl}
              alt="Google Chrome"
              draggable={false}
              className="h-[28px] w-[28px] object-contain select-none"
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="toggle-chrome"
                className="cursor-pointer truncate text-[13.5px] font-semibold tracking-[-0.015em] text-white/95"
              >
                Enable Chrome Features
              </label>
              <ToggleSwitch
                id="toggle-chrome"
                label="Enable Chrome Features"
                checked={enableChrome}
                onChange={onToggleChrome}
                activeColor="#0A84FF"
                hideLabel
              />
            </div>
            <p className="m-0 mt-0.5 truncate text-[11.5px] font-medium text-white/48">
              Multi-tab media controls &amp; live download tracking
            </p>
          </div>
        </div>
      </motion.div>

      {/* Card B — Antigravity Integration */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.21, ease: APPLE_EASE }}
        className="mt-2.5 rounded-[18px] bg-[#0E0E11] px-4 py-2.5"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-white/[0.04]">
            <img
              src={antigravityLogoUrl}
              alt="Google Antigravity"
              draggable={false}
              className="h-[28px] w-[28px] object-contain select-none"
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <label
                  htmlFor="toggle-antigravity"
                  className="cursor-pointer truncate text-[13.5px] font-semibold tracking-[-0.015em] text-white/95"
                >
                  Allow Antigravity Integration
                </label>
                {antigravityDetected ? (
                  <span className="shrink-0 rounded-full bg-[#30D158]/[0.15] px-2 py-0.5 text-[10px] font-semibold tracking-[0.01em] text-[#30D158]">
                    Detected
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold tracking-[0.01em] text-white/45">
                    Not found
                  </span>
                )}
              </div>
              <ToggleSwitch
                id="toggle-antigravity"
                label="Allow Antigravity Integration"
                checked={enableAntigravity}
                onChange={onToggleAntigravity}
                activeColor="#30D158"
                hideLabel
              />
            </div>
            <p className="m-0 mt-0.5 truncate text-[11.5px] font-medium text-white/48">
              Auto-connects MCP server &amp; live build progress rules
            </p>
          </div>
        </div>
      </motion.div>

      {/* Card C — Claude Code */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.28, ease: APPLE_EASE }}
        className="mt-2.5 rounded-[18px] bg-[#0E0E11] px-4 py-2.5"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-white/[0.04]">
            <img
              src={claudeLogoUrl}
              alt="Claude Code"
              draggable={false}
              className="h-[28px] w-[28px] object-contain select-none"
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <label
                  htmlFor="toggle-claude"
                  className="cursor-pointer truncate text-[13.5px] font-semibold tracking-[-0.015em] text-white/95"
                >
                  Connect Claude Code
                </label>
                {claudeDetected ? (
                  <span className="shrink-0 rounded-full bg-[#30D158]/[0.15] px-2 py-0.5 text-[10px] font-semibold tracking-[0.01em] text-[#30D158]">
                    Detected
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold tracking-[0.01em] text-white/45">
                    Not found
                  </span>
                )}
              </div>
              <ToggleSwitch
                id="toggle-claude"
                label="Connect Claude Code"
                checked={enableClaude}
                onChange={onToggleClaude}
                activeColor="#D97757"
                hideLabel
              />
            </div>
            <p className="m-0 mt-0.5 truncate text-[11.5px] font-medium text-white/48">
              Adds hooks to its settings to show live build progress
            </p>
          </div>
        </div>
      </motion.div>

      {/* Bottom Row */}
      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.36, delay: 0.35, ease: APPLE_EASE }}
        className="mt-auto flex items-center justify-between pt-3"
      >
        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={onBack}
          className="cursor-pointer rounded-full border-0 bg-white/[0.06] px-5 py-2 text-[12.5px] font-semibold text-white/70 transition-colors hover:bg-white/[0.12] hover:text-white/95 outline-none"
        >
          Back
        </motion.button>

        <motion.button
          type="button"
          whileHover={prefersReducedMotion ? undefined : { scale: 1.025 }}
          whileTap={{ scale: 0.96 }}
          onClick={onInstall}
          className="font-display cursor-pointer rounded-full border-0 bg-[#0A84FF] px-7 py-2 text-[13.5px] font-bold tracking-[-0.02em] text-white transition-colors hover:bg-[#1a8eff] outline-none"
        >
          Install
        </motion.button>
      </motion.div>
    </div>
  );
}
