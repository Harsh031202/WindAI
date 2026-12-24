import { useEffect, useRef } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'motion/react';
import type { QualityPreset } from '@shared/types';

export type WelcomeStep = 'ask' | 'name' | 'nice' | 'effects' | 'done';

interface WelcomeViewProps {
  step: WelcomeStep;
  name: string;
  onNameChange: (name: string) => void;
  onStep: (step: WelcomeStep | null) => void;
  onPickEffects: (preset: QualityPreset) => void;
}

// The steps that move on by themselves.
const AUTO_NEXT: Partial<Record<WelcomeStep, { next: WelcomeStep | null; ms: number }>> = {
  ask: { next: 'name', ms: 1700 },
  nice: { next: 'effects', ms: 4200 },
  done: { next: null, ms: 2200 },
};

const EFFECTS: Array<{ preset: QualityPreset; label: string; hint: string }> = [
  { preset: 'lite', label: 'Lite', hint: 'Easy on your PC' },
  { preset: 'balanced', label: 'Balanced', hint: 'Smooth and springy' },
  { preset: 'extreme', label: 'Extreme', hint: 'Glass and music' },
];

const TITLE =
  'm-0 whitespace-nowrap text-center text-[16px] font-bold leading-tight tracking-[-0.022em] text-white';

export function WelcomeView({ step, name, onNameChange, onStep, onPickEffects }: WelcomeViewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (step === 'name') inputRef.current?.focus();
    const auto = AUTO_NEXT[step];
    if (!auto) return;
    const timer = setTimeout(() => onStep(auto.next), auto.ms);
    return () => clearTimeout(timer);
  }, [onStep, step]);

  const submitName = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onNameChange(trimmed);
    onStep('nice');
  };

  return (
    <AnimatePresence mode="wait">
      <motion.div
        // The name field opens under the question, so both steps are one scene.
        key={step === 'ask' ? 'name' : step}
        aria-live="polite"
        initial={{ opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0, transition: { duration: 0.5, ease: [0.22, 1, 0.36, 1] } }}
        exit={{ opacity: 0, y: -2, transition: { duration: 0.3, ease: 'easeIn' } }}
        className="flex flex-col items-center justify-center"
      >
        {(step === 'ask' || step === 'name') && (
          <>
            <p className={TITLE}>Hey... ummm you are?</p>
            {step === 'name' && (
              <motion.form
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
                onSubmit={(e) => {
                  e.preventDefault();
                  submitName();
                }}
              >
                <div className="flex w-[260px] items-center gap-1.5 px-1 pt-3 pb-1">
                  <input
                    ref={inputRef}
                    type="text"
                    value={name}
                    maxLength={24}
                    onChange={(e) => onNameChange(e.target.value)}
                    // Clicking back in after the window lost focus has to make it typable again.
                    onPointerDown={() => window.islandAPI.setFocusable(true)}
                    placeholder="Your name"
                    aria-label="Your name"
                    className="h-8 min-w-0 flex-1 rounded-full border-0 bg-white/[0.09] px-3.5 text-[13px] text-white/95 outline-none select-text placeholder:text-white/38 focus:bg-white/[0.13]"
                  />
                  <button
                    type="submit"
                    disabled={!name.trim()}
                    aria-label="Continue"
                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[#0A84FF] text-white transition-[opacity,scale] active:scale-[0.94] disabled:cursor-default disabled:opacity-35"
                  >
                    <ArrowRight size={14} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </motion.form>
            )}
          </>
        )}

        {step === 'nice' && (
          <>
            <p className={TITLE}>Nice meeting you {name}!!</p>
            <p className="m-0 mt-1.5 text-center text-[11.5px] leading-tight whitespace-nowrap text-white/45">
              ( You can change this name through settings anytime )
            </p>
          </>
        )}

        {step === 'effects' && (
          <>
            <p className={TITLE}>How will you like the effects?</p>
            <div className="mt-3 flex gap-2">
              {EFFECTS.map(({ preset, label, hint }) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onPickEffects(preset)}
                  className="w-[126px] cursor-pointer rounded-[16px] border-0 bg-white/[0.09] px-2 py-2.5 text-center transition-[background-color,scale] hover:bg-white/[0.17] active:scale-[0.96]"
                >
                  <span className="block text-[13px] font-semibold text-white/95">{label}</span>
                  <span className="mt-0.5 block text-[10.5px] text-white/50">{hint}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {step === 'done' && <p className={TITLE}>Alright. All set!!</p>}
      </motion.div>
    </AnimatePresence>
  );
}
