import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { CaretLeft } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { trial } from '@renderer/utils/page';
import { computeSecondPrecisionTimestamp } from '@renderer/utils/time';
import { ScrollWheelClock, type TimeWheelValue } from './ScrollWheelClock';

const WIZARD_SLIDE_SPRING = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 34,
  mass: 0.85,
};

function getCurrentPeriod(): 'AM' | 'PM' {
  return new Date().getHours() >= 12 ? 'PM' : 'AM';
}

interface AddTaskWizardProps {
  /** Everything on one screen, for the low, wide island. */
  long: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onCancel: () => void;
  onSave: (title: string, remindAt: number | null) => Promise<void>;
}

export function AddTaskWizard({ long, inputRef, onCancel, onSave }: AddTaskWizardProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const titleInputId = useId();

  const [step, setStep] = useState<1 | 2>(1);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [title, setTitle] = useState('');
  const [timeValue, setTimeValue] = useState<TimeWheelValue>(() => ({
    hours: null,
    minutes: null,
    seconds: null,
    period: getCurrentPeriod(),
  }));

  // Custom smooth breathing caret state
  const mirrorRef = useRef<HTMLSpanElement | null>(null);
  const [caretIndex, setCaretIndex] = useState(0);
  const [caretX, setCaretX] = useState(0);
  const [inputFocused, setInputFocused] = useState(true);
  const [caretSolid, setCaretSolid] = useState(false);
  const caretSolidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saving, setSaving] = useState(false);

  const hasText = title.trim().length > 0;
  const hasTime =
    timeValue.hours !== null || timeValue.minutes !== null || timeValue.seconds !== null;

  const syncCaretPosition = useCallback((el: HTMLInputElement | null) => {
    if (!el) return;
    const pos = el.selectionStart ?? el.value.length;
    setCaretIndex(pos);
  }, []);

  const flashCaretSolid = useCallback(() => {
    setCaretSolid(true);
    if (caretSolidTimerRef.current) clearTimeout(caretSolidTimerRef.current);
    caretSolidTimerRef.current = setTimeout(() => {
      setCaretSolid(false);
      caretSolidTimerRef.current = null;
    }, 250);
  }, []);

  useEffect(() => {
    return () => {
      if (caretSolidTimerRef.current) clearTimeout(caretSolidTimerRef.current);
    };
  }, []);

  // Measure exact caret pixel offset from synchronized invisible mirror span
  useLayoutEffect(() => {
    if (step !== 1) return;
    const el = inputRef.current;
    const mirror = mirrorRef.current;
    if (!el || !mirror) return;
    const measured = mirror.getBoundingClientRect().width / trial.get();
    const maxOffset = Math.max(0, el.clientWidth - 2);
    const nextX = Math.max(0, Math.min(measured - el.scrollLeft, maxOffset));
    setCaretX(nextX);
  }, [caretIndex, inputRef, step, title]);

  // Auto-focus Step 1 writing input on mount and when returning from Step 2
  useEffect(() => {
    if (step !== 1) return;
    const t = setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        try {
          el.setSelectionRange(end, end);
        } catch {
          // ignore
        }
        setCaretIndex(end);
        setInputFocused(true);
      }
    }, 45);
    return () => clearTimeout(t);
  }, [inputRef, step]);

  const goToStep2 = () => {
    if (!hasText) return;
    setDirection(1);
    setStep(2);
  };

  const goBackToStep1 = () => {
    setDirection(-1);
    setStep(1);
  };

  const handleResetTime = () => {
    setTimeValue({
      hours: null,
      minutes: null,
      seconds: null,
      period: getCurrentPeriod(),
    });
  };

  const handleSave = async (withTime = true) => {
    if (saving || !hasText) return;
    setSaving(true);
    try {
      const remindAt =
        withTime && hasTime && timeValue.hours !== null && timeValue.minutes !== null && timeValue.seconds !== null
          ? computeSecondPrecisionTimestamp(
              timeValue.hours,
              timeValue.minutes,
              timeValue.seconds,
              timeValue.period,
              Date.now(),
            )
          : null;
      await onSave(title.trim(), remindAt);
    } finally {
      setSaving(false);
    }
  };

  const handleContainerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }

    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      if (step === 1 && !long) {
        e.preventDefault();
        goToStep2();
      } else {
        // Ignore Enter if user is focused directly on a button with its own answer
        const tag = (e.target as HTMLElement | null)?.tagName;
        const label = (e.target as HTMLElement | null)?.textContent?.trim();
        if (tag === 'BUTTON' && (label === 'Cancel' || label === 'Back' || label === 'Reset' || label === 'No time')) {
          return;
        }
        e.preventDefault();
        void handleSave();
      }
    }
  };

  const handleSelectSync = (e: SyntheticEvent<HTMLInputElement>) => {
    syncCaretPosition(e.currentTarget);
  };

  const question = (
    <div>
      <label
        htmlFor={titleInputId}
        className="block text-[15px] font-semibold leading-tight tracking-[-0.02em] text-white/92"
      >
        What should I remind you about?
      </label>

      <div
        onClick={() => inputRef.current?.focus()}
        className="relative mt-6 min-h-[68px] cursor-text long:mt-3.5"
      >
        {/* Synchronized invisible mirror span for exact caret positioning */}
        <span
          ref={mirrorRef}
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 left-0 text-[18px] font-medium leading-[26px] tracking-[-0.015em] whitespace-pre"
        >
          {title.slice(0, caretIndex)}
        </span>

        <input
          ref={inputRef}
          id={titleInputId}
          type="text"
          value={title}
          maxLength={240}
          autoComplete="off"
          placeholder="e.g. Call Alex, Finish report..."
          onChange={(e) => {
            setTitle(e.target.value);
            syncCaretPosition(e.currentTarget);
            flashCaretSolid();
          }}
          onSelect={handleSelectSync}
          onKeyUp={(e) => {
            syncCaretPosition(e.currentTarget);
            if (
              e.key === 'ArrowLeft' ||
              e.key === 'ArrowRight' ||
              e.key === 'Home' ||
              e.key === 'End'
            ) {
              flashCaretSolid();
            }
          }}
          onClick={handleSelectSync}
          onScroll={handleSelectSync}
          onFocus={(e) => {
            setInputFocused(true);
            syncCaretPosition(e.currentTarget);
          }}
          onBlur={() => setInputFocused(false)}
          className="w-full border-0 bg-transparent p-0 text-[18px] font-medium leading-[26px] tracking-[-0.015em] text-white/95 caret-transparent placeholder:text-white/24 focus:outline-none focus-visible:outline-none"
        />

        {/* Custom smoothly breathing caret */}
        {inputFocused && (
          <span
            aria-hidden="true"
            data-custom-caret="true"
            className={`pointer-events-none absolute top-[2px] h-[22px] w-[2px] rounded-full bg-[#0A84FF] ${
              caretSolid ? '' : 'caret-breath'
            }`}
            style={{
              left: `${caretX}px`,
              opacity: caretSolid ? 1 : undefined,
            }}
          />
        )}
      </div>
    </div>
  );

  if (long) {
    const button =
      'h-8 cursor-pointer rounded-full border-0 text-[12.5px] transition-colors disabled:cursor-default disabled:opacity-40';
    return (
      <div
        onKeyDown={handleContainerKeyDown}
        className="flex h-full gap-4 overflow-hidden rounded-[20px] bg-[#0E0E11] pr-3.5 pl-[18px]"
      >
        <div className="w-[230px] shrink-0 pt-4">{question}</div>
        <div aria-hidden="true" className="my-4 w-px shrink-0 bg-white/[0.08]" />
        <div className="flex min-w-0 flex-1 items-center">
          <ScrollWheelClock value={timeValue} onChange={setTimeValue} />
        </div>
        <div className="flex w-[74px] shrink-0 flex-col justify-center gap-2">
          <button
            type="button"
            disabled={!hasText || saving}
            onClick={() => void handleSave()}
            className={`${button} bg-[#0A84FF] font-semibold text-white enabled:hover:bg-[#2492FF]`}
          >
            Add
          </button>
          <button
            type="button"
            disabled={!hasText || saving}
            onClick={() => void handleSave(false)}
            className={`${button} bg-[#1A1A1E] font-medium text-white/95 enabled:hover:bg-white/[0.14]`}
          >
            No time
          </button>
          <button
            type="button"
            onClick={onCancel}
            className={`${button} bg-transparent font-medium text-white/60 hover:bg-white/[0.06] hover:text-white/95`}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      onKeyDown={handleContainerKeyDown}
      className="flex h-full min-h-0 flex-col justify-between overflow-hidden rounded-[20px] bg-[#0E0E11] pt-3.5 pb-3.5"
    >
      {/* Subtle 2-Pill Step Progress Indicator */}
      <div className="flex shrink-0 items-center justify-between px-4">
        <div
          aria-label={`Step ${step} of 2`}
          className="flex items-center gap-1.5"
        >
          <motion.span
            layout
            transition={ISLAND_SPRING}
            className={`block h-1 rounded-full transition-colors ${
              step === 1 ? 'w-4 bg-white/85' : 'w-1.5 bg-white/20'
            }`}
          />
          <motion.span
            layout
            transition={ISLAND_SPRING}
            className={`block h-1 rounded-full transition-colors ${
              step === 2 ? 'w-4 bg-white/85' : 'w-1.5 bg-white/20'
            }`}
          />
        </div>

        <AnimatePresence initial={false}>
          {step === 2 && hasTime && (
            <motion.button
              key="reset-time"
              type="button"
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.92 }}
              transition={{ duration: 0.14 }}
              whileTap={{ scale: 0.94 }}
              onClick={handleResetTime}
              className="cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] font-medium text-white/40 transition-colors hover:bg-white/[0.06] hover:text-white/80"
            >
              Reset
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* Directional Step Body */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <AnimatePresence mode="wait" custom={direction} initial={false}>
          {step === 1 ? (
            <motion.div
              key="wizard-step-1"
              custom={direction}
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: direction * 24 }
              }
              animate={{ opacity: 1, x: 0 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: direction * -24 }
              }
              transition={{
                x: WIZARD_SLIDE_SPRING,
                opacity: { duration: 0.14 },
              }}
              className="flex h-full flex-col justify-between px-4 pt-4 pb-2"
            >
              {question}

              {/* Bottom Action Row — Step 1 */}
              <div className="flex shrink-0 items-center justify-between pt-2">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  transition={ISLAND_SPRING}
                  onClick={onCancel}
                  className="h-8 cursor-pointer rounded-full border-0 bg-transparent px-3.5 text-[12.5px] font-medium text-white/55 transition-colors hover:bg-white/[0.06] hover:text-white/90"
                >
                  Cancel
                </motion.button>

                <motion.button
                  type="button"
                  disabled={!hasText}
                  whileTap={hasText ? { scale: 0.95 } : undefined}
                  transition={ISLAND_SPRING}
                  onClick={goToStep2}
                  className={`h-8 rounded-full border-0 px-4 text-[12.5px] font-semibold transition-colors ${
                    hasText
                      ? 'cursor-pointer bg-[#0A84FF] text-white hover:opacity-92'
                      : 'cursor-default bg-white/[0.06] text-white/30'
                  }`}
                >
                  Next
                </motion.button>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="wizard-step-2"
              custom={direction}
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: direction * 24 }
              }
              animate={{ opacity: 1, x: 0 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: direction * -24 }
              }
              transition={{
                x: WIZARD_SLIDE_SPRING,
                opacity: { duration: 0.14 },
              }}
              className="flex h-full flex-col justify-between px-4 pt-3 pb-2"
            >
              {/* Header */}
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 text-[15px] font-semibold leading-tight tracking-[-0.02em] text-white/92">
                  and when?
                </span>
                <span className="truncate text-[11.5px] font-medium text-white/38">
                  {title.trim()}
                </span>
              </div>

              {/* Infinite Circular Scroll Wheel Clock */}
              <div className="flex min-h-0 flex-1 items-center justify-center">
                <ScrollWheelClock value={timeValue} onChange={setTimeValue} />
              </div>

              {/* Bottom Action Row — Step 2 (Back, Cancel, morphing Skip / Add) */}
              <div className="flex shrink-0 items-center justify-between pt-1">
                <div className="flex items-center gap-1.5">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    transition={ISLAND_SPRING}
                    onClick={goBackToStep1}
                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#1A1A1E] px-3 text-[12.5px] font-medium text-white/80 transition-colors hover:bg-white/[0.12] hover:text-white/95"
                  >
                    <CaretLeft size={12} weight="bold" aria-hidden="true" />
                    <span>Back</span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    transition={ISLAND_SPRING}
                    onClick={onCancel}
                    className="h-8 cursor-pointer rounded-full border-0 bg-transparent px-3 text-[12.5px] font-medium text-white/55 transition-colors hover:bg-white/[0.06] hover:text-white/90"
                  >
                    Cancel
                  </motion.button>
                </div>

                <motion.button
                  layout
                  type="button"
                  disabled={saving}
                  whileTap={{ scale: 0.94 }}
                  transition={ISLAND_SPRING}
                  onClick={() => void handleSave()}
                  className={`relative flex h-8 min-w-[68px] cursor-pointer items-center justify-center overflow-hidden rounded-full border-0 px-4 text-[12.5px] font-semibold transition-colors ${
                    hasTime
                      ? 'bg-[#0A84FF] text-white hover:opacity-92'
                      : 'bg-[#1E1E22] text-white/85 hover:bg-white/[0.14]'
                  }`}
                >
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={hasTime ? 'add' : 'skip'}
                      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -5 }}
                      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                      className="whitespace-nowrap"
                    >
                      {hasTime ? 'Add' : 'Skip'}
                    </motion.span>
                  </AnimatePresence>
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
