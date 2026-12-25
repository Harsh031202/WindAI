import { useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { FolderSimple } from '@phosphor-icons/react';
import type { InstallDefaults } from '@shared/types';
import { APPLE_EASE } from '../motion';
import { ToggleSwitch } from './ToggleSwitch';

export type IntroPhase = 'blank' | 'hero-in' | 'hero-move' | 'reveal';

interface WelcomeStepProps {
  defaults: InstallDefaults;
  installDir: string;
  createSubfolder: boolean;
  launchAtStartup: boolean;
  createDesktopShortcut: boolean;
  createStartMenuShortcut: boolean;
  introPhase: IntroPhase;
  onChangeDir: () => void;
  onToggleCreateSubfolder: (next: boolean) => void;
  onToggleStartup: (next: boolean) => void;
  onToggleDesktopShortcut: (next: boolean) => void;
  onToggleStartMenuShortcut: (next: boolean) => void;
  onInstall: () => void;
}

const REST_HERO_SCALE = 0.72;
const FADE_TRANSITION = { duration: 0.95, ease: APPLE_EASE };

export function WelcomeStep({
  defaults,
  installDir,
  createSubfolder,
  launchAtStartup,
  createDesktopShortcut,
  createStartMenuShortcut,
  introPhase,
  onChangeDir,
  onToggleCreateSubfolder,
  onToggleStartup,
  onToggleDesktopShortcut,
  onToggleStartMenuShortcut,
  onInstall,
}: WelcomeStepProps) {
  const heroSlotRef = useRef<HTMLDivElement | null>(null);
  const [centerOffsetY, setCenterOffsetY] = useState(92);

  useLayoutEffect(() => {
    const slot = heroSlotRef.current;
    const shell = slot?.closest('[data-installer-shell="true"]') as HTMLElement | null;
    if (!slot || !shell) return;

    const shellRect = shell.getBoundingClientRect();
    const slotRect = slot.getBoundingClientRect();
    const scaleY = shell.offsetHeight > 0 ? shellRect.height / shell.offsetHeight : 1;
    const shellCenterY = shellRect.top + shellRect.height / 2;
    const slotCenterY = slotRect.top + slotRect.height / 2;
    const unscaledDelta = (shellCenterY - slotCenterY) / (scaleY || 1);
    setCenterOffsetY(Math.round(unscaledDelta));
  }, []);

  const isCentered = introPhase === 'blank' || introPhase === 'hero-in';
  const isHeroVisible = introPhase !== 'blank';
  const isRestVisible = introPhase === 'reveal';

  return (
    <div className="flex h-full flex-col">
      {/* Hero */}
      <div className="flex flex-col items-center text-center">
        <motion.div
          initial={false}
          animate={{ opacity: isRestVisible ? 1 : 0 }}
          transition={FADE_TRANSITION}
          className={`mb-2.5 flex h-[26px] items-center justify-center gap-1.5 rounded-full bg-[#0E0E11] px-3 text-[11px] font-semibold tracking-[-0.01em] text-white/75 ${isRestVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[#30D158]" aria-hidden="true" />
          <span className="tabular-nums-clean">v{defaults.appVersion}</span>
        </motion.div>

        {/* Fixed resting slot so the scaled splash hero never shifts surrounding layout */}
        <div
          ref={heroSlotRef}
          className="relative flex h-[53px] w-full items-center justify-center"
        >
          <motion.div
            initial={false}
            animate={{
              opacity: isHeroVisible ? 1 : 0,
              y: isCentered ? centerOffsetY : 0,
              scale: isCentered ? 1 : REST_HERO_SCALE,
              filter: isHeroVisible ? 'blur(0px)' : 'blur(7px)',
            }}
            transition={{
              opacity: { duration: 1.15, ease: APPLE_EASE },
              filter: { duration: 1.15, ease: APPLE_EASE },
              y: { duration: 1.45, ease: APPLE_EASE },
              scale: { duration: 1.45, ease: APPLE_EASE },
            }}
            style={{ transformOrigin: 'center center', willChange: 'transform, opacity, filter' }}
            className="flex flex-col items-center whitespace-nowrap"
          >
            <h1 className="font-display m-0 text-[39px] font-extrabold leading-[1.08] tracking-[-0.035em] text-white/95">
              {defaults.appName}
            </h1>
            <p className="m-0 mt-1.5 text-[17.5px] font-medium leading-[1.35] tracking-[-0.01em] text-white/50">
              Minimal live utility for Windows 11
            </p>
          </motion.div>
        </div>
      </div>

      {/* Everything else fades in altogether once the hero settles at top */}
      <motion.div
        initial={false}
        animate={{ opacity: isRestVisible ? 1 : 0 }}
        transition={FADE_TRANSITION}
        className={`flex min-h-0 flex-1 flex-col ${isRestVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
      >
        {/* Install Location Card */}
        <div className="mt-3 rounded-[18px] bg-[#0E0E11] px-4 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.06] text-[#0A84FF]">
                <FolderSimple size={16} weight="fill" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="m-0 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-white/40">
                  Install Location
                </p>
                <p
                  title={installDir}
                  className="font-mono-path m-0 mt-0.5 truncate text-[11.5px] font-medium text-white/75"
                >
                  {installDir}
                </p>
              </div>
            </div>

            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={onChangeDir}
              className="shrink-0 cursor-pointer rounded-full border-0 bg-white/[0.08] px-3 py-1.5 text-[11.5px] font-semibold text-white/90 transition-colors hover:bg-white/[0.14] outline-none"
            >
              Change
            </motion.button>
          </div>

          <div className="mt-2 pt-1.5">
            <ToggleSwitch
              id="toggle-create-subfolder"
              label="Create a new folder"
              checked={createSubfolder}
              onChange={onToggleCreateSubfolder}
              activeColor="#0A84FF"
            />
          </div>
        </div>

        {/* Option Toggles Card */}
        <div className="mt-2 flex flex-col gap-2 rounded-[18px] bg-[#0E0E11] px-4 py-2.5">
          <ToggleSwitch
            id="toggle-startup"
            label="Launch at Windows startup"
            checked={launchAtStartup}
            onChange={onToggleStartup}
            activeColor="#30D158"
          />
          <div className="grid grid-cols-2 gap-8">
            <ToggleSwitch
              id="toggle-desktop"
              label="Desktop shortcut"
              checked={createDesktopShortcut}
              onChange={onToggleDesktopShortcut}
              activeColor="#0A84FF"
            />
            <ToggleSwitch
              id="toggle-start-menu"
              label="Start menu shortcut"
              checked={createStartMenuShortcut}
              onChange={onToggleStartMenuShortcut}
              activeColor="#0A84FF"
            />
          </div>
        </div>

        {/* Bottom Action */}
        <div className="mt-auto flex items-center justify-end pt-3">
          <motion.button
            type="button"
            whileHover={{ scale: 1.025 }}
            whileTap={{ scale: 0.96 }}
            onClick={onInstall}
            className="font-display cursor-pointer rounded-full border-0 bg-[#0A84FF] px-7 py-2 text-[13.5px] font-bold tracking-[-0.02em] text-white transition-colors hover:bg-[#1a8eff] outline-none"
          >
            Continue
          </motion.button>
        </div>
      </motion.div>
    </div>
  );
}
