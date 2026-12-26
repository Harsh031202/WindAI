import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export interface TimeWheelValue {
  hours: number | null; // 1..12 or null (unset "--")
  minutes: number | null; // 0..59 or null (unset "--")
  seconds: number | null; // 0..59 or null (unset "--")
  period: 'AM' | 'PM';
}

export type DrumKey = 'hours' | 'minutes' | 'seconds';

const WHEEL_STEP_PX = 26;
const DRAG_STEP_PX = 26;

function formatTwoDigits(val: number): string {
  return String(val).padStart(2, '0');
}

function wrapCyclic(val: number, min: number, max: number, delta: number): number {
  const span = max - min + 1;
  return ((((val - min + delta) % span) + span) % span) + min;
}

function getNeighborLabels(
  value: number | null,
  min: number,
  max: number,
): { prev: string; current: string; next: string } {
  if (value === null) {
    return {
      prev: formatTwoDigits(max),
      current: '--',
      next: formatTwoDigits(min),
    };
  }
  return {
    prev: formatTwoDigits(wrapCyclic(value, min, max, -1)),
    current: formatTwoDigits(value),
    next: formatTwoDigits(wrapCyclic(value, min, max, 1)),
  };
}

interface NumericDrumProps {
  drumKey: DrumKey;
  label: string;
  ariaLabel: string;
  value: number | null;
  min: number;
  max: number;
  hasTime: boolean;
  onStep: (delta: number) => void;
}

function NumericDrum({
  drumKey,
  label,
  ariaLabel,
  value,
  min,
  max,
  hasTime,
  onStep,
}: NumericDrumProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef(0);
  const wheelResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragStateRef = useRef<{ active: boolean; startY: number; lastSteps: number }>({
    active: false,
    startY: 0,
    lastSteps: 0,
  });
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;

  const [lastDir, setLastDir] = useState<1 | -1>(1);
  const [tickNonce, setTickNonce] = useState(0);

  const emitStep = (delta: number) => {
    if (delta === 0) return;
    setLastDir(delta > 0 ? 1 : -1);
    setTickNonce((n) => n + 1);
    onStepRef.current(delta);
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (Math.abs(e.deltaY) < 0.5) return;
      wheelAccumRef.current += e.deltaY;

      if (wheelResetTimerRef.current) clearTimeout(wheelResetTimerRef.current);
      wheelResetTimerRef.current = setTimeout(() => {
        wheelAccumRef.current = 0;
      }, 140);

      let steps = 0;
      while (Math.abs(wheelAccumRef.current) >= WHEEL_STEP_PX && steps < 3) {
        const dir = wheelAccumRef.current > 0 ? 1 : -1;
        wheelAccumRef.current -= dir * WHEEL_STEP_PX;
        emitStep(dir);
        steps += 1;
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
      if (wheelResetTimerRef.current) clearTimeout(wheelResetTimerRef.current);
    };
  }, []);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Allow direct ghost-row button clicks without hijacking pointer capture
    if ((e.target as HTMLElement).closest('button[data-ghost-step]')) return;
    dragStateRef.current = { active: true, startY: e.clientY, lastSteps: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag.active) return;
    const totalSteps = Math.trunc((drag.startY - e.clientY) / DRAG_STEP_PX);
    if (totalSteps !== drag.lastSteps) {
      const diff = totalSteps - drag.lastSteps;
      drag.lastSteps = totalSteps;
      const clamped = Math.max(-3, Math.min(3, diff));
      emitStep(clamped);
    }
  };

  const handlePointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      emitStep(-1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      emitStep(1);
    }
  };

  const { prev, current, next } = getNeighborLabels(value, min, max);
  const currentKey = `${current}-${tickNonce}`;

  return (
    <div className="flex flex-col items-center">
      <span className="mb-1.5 long:mb-0 text-[9.5px] font-medium tracking-[0.08em] uppercase text-white/28">
        {label}
      </span>

      <div
        ref={containerRef}
        role="spinbutton"
        tabIndex={0}
        data-wheel-drum={drumKey}
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? 'Not set' : current}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onKeyDown={handleKeyDown}
        className="wheel-fade-mask relative h-[calc(3*var(--row))] w-[54px] long:w-12 cursor-ns-resize touch-none overflow-hidden rounded-[12px] select-none"
      >
        {/* Top ghost value (click to step -1) */}
        <button
          type="button"
          data-ghost-step="-1"
          tabIndex={-1}
          onClick={() => emitStep(-1)}
          aria-label={`Decrease ${label}`}
          className="tabular-nums-tight absolute top-0 left-0 z-10 flex h-(--row) w-full cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[18px] font-medium text-white/30 transition-colors hover:text-white/55"
          style={{ transform: 'scale(0.84)' }}
        >
          {prev}
        </button>

        {/* Active centered value */}
        <div
          className="pointer-events-none absolute top-(--row) left-0 z-10 flex h-(--row) w-full items-center justify-center overflow-hidden"
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={currentKey}
              initial={
                prefersReducedMotion
                  ? { opacity: 0.4 }
                  : { y: lastDir * 18, opacity: 0.2, scale: 0.9 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { y: 0, opacity: 1, scale: [1.04, 1] }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { y: -lastDir * 18, opacity: 0, scale: 0.88 }
              }
              transition={{
                y: { type: 'spring', stiffness: 460, damping: 34, mass: 0.7 },
                opacity: { duration: 0.14 },
                scale: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
              }}
              className={`tabular-nums-tight block text-[22px] font-semibold leading-none tracking-[-0.02em] ${
                value !== null || hasTime ? 'text-white/95' : 'text-white/50'
              }`}
            >
              {current}
            </motion.span>
          </AnimatePresence>
        </div>

        {/* Bottom ghost value (click to step +1) */}
        <button
          type="button"
          data-ghost-step="1"
          tabIndex={-1}
          onClick={() => emitStep(1)}
          aria-label={`Increase ${label}`}
          className="tabular-nums-tight absolute top-[calc(2*var(--row))] left-0 z-10 flex h-(--row) w-full cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[18px] font-medium text-white/30 transition-colors hover:text-white/55"
          style={{ transform: 'scale(0.84)' }}
        >
          {next}
        </button>
      </div>
    </div>
  );
}

interface PeriodDrumProps {
  period: 'AM' | 'PM';
  hasTime: boolean;
  onToggle: (next?: 'AM' | 'PM') => void;
}

function PeriodDrum({ period, hasTime, onToggle }: PeriodDrumProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wheelLockRef = useRef(0);
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const ts = Date.now();
      if (ts - wheelLockRef.current < 160 || Math.abs(e.deltaY) < 6) return;
      wheelLockRef.current = ts;
      onToggleRef.current(e.deltaY > 0 ? 'PM' : 'AM');
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      onToggle(e.key === 'ArrowUp' ? 'AM' : e.key === 'ArrowDown' ? 'PM' : undefined);
    }
  };

  return (
    <div className="flex flex-col items-center">
      <span
        aria-hidden="true"
        className="mb-1.5 long:mb-0 text-[9.5px] font-medium tracking-[0.08em] uppercase text-transparent select-none"
      >
        AP
      </span>

      <div
        ref={containerRef}
        role="button"
        tabIndex={0}
        data-wheel-drum="period"
        aria-label={`Meridiem ${period}. Press Arrow keys or click to switch AM and PM`}
        onClick={() => onToggle()}
        onKeyDown={handleKeyDown}
        className="wheel-fade-mask relative h-[calc(3*var(--row))] w-[54px] long:w-12 cursor-pointer overflow-hidden rounded-[12px] select-none"
      >
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            onToggle('AM');
          }}
          className="absolute top-0 left-0 z-10 flex h-(--row) w-full cursor-pointer items-center justify-center border-0 bg-transparent p-0"
          style={{
            transform: `translateY(calc(${period === 'AM' ? 1 : 0} * var(--row)))`,
            transition: prefersReducedMotion
              ? 'none'
              : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <span
            className={`transition-all duration-150 ${
              period === 'AM'
                ? hasTime
                  ? 'scale-100 text-[16px] font-semibold text-[#0A84FF] opacity-100'
                  : 'scale-100 text-[16px] font-semibold text-white/50 opacity-100'
                : 'scale-[0.84] text-[15px] font-medium text-white/30 hover:text-white/55'
            }`}
          >
            AM
          </span>
        </button>

        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            onToggle('PM');
          }}
          className="absolute top-0 left-0 z-10 flex h-(--row) w-full cursor-pointer items-center justify-center border-0 bg-transparent p-0"
          style={{
            transform: `translateY(calc(${period === 'PM' ? 1 : 2} * var(--row)))`,
            transition: prefersReducedMotion
              ? 'none'
              : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <span
            className={`transition-all duration-150 ${
              period === 'PM'
                ? hasTime
                  ? 'scale-100 text-[16px] font-semibold text-[#0A84FF] opacity-100'
                  : 'scale-100 text-[16px] font-semibold text-white/50 opacity-100'
                : 'scale-[0.84] text-[15px] font-medium text-white/30 hover:text-white/55'
            }`}
          >
            PM
          </span>
        </button>
      </div>
    </div>
  );
}

interface ScrollWheelClockProps {
  value: TimeWheelValue;
  onChange: (next: TimeWheelValue) => void;
}

export function ScrollWheelClock({ value, onChange }: ScrollWheelClockProps) {
  const hasTime =
    value.hours !== null || value.minutes !== null || value.seconds !== null;

  const currentLocalHour12 = () => new Date().getHours() % 12 || 12;

  const handleStep = (drum: DrumKey, delta: number) => {
    let nextHours = value.hours;
    let nextMinutes = value.minutes;
    let nextSeconds = value.seconds;

    if (drum === 'hours') {
      if (nextHours === null) {
        nextHours = delta > 0 ? 1 : 12;
      } else {
        nextHours = wrapCyclic(nextHours, 1, 12, delta);
      }
      if (nextMinutes === null) nextMinutes = 0;
      if (nextSeconds === null) nextSeconds = 0;
    } else if (drum === 'minutes') {
      if (nextMinutes === null) {
        nextMinutes = delta > 0 ? 0 : 59;
      } else {
        nextMinutes = wrapCyclic(nextMinutes, 0, 59, delta);
      }
      if (nextHours === null) nextHours = currentLocalHour12();
      if (nextSeconds === null) nextSeconds = 0;
    } else {
      if (nextSeconds === null) {
        nextSeconds = delta > 0 ? 0 : 59;
      } else {
        nextSeconds = wrapCyclic(nextSeconds, 0, 59, delta);
      }
      if (nextHours === null) nextHours = currentLocalHour12();
      if (nextMinutes === null) nextMinutes = 0;
    }

    onChange({
      hours: nextHours,
      minutes: nextMinutes,
      seconds: nextSeconds,
      period: value.period,
    });
  };

  const handlePeriodToggle = (forced?: 'AM' | 'PM') => {
    const nextPeriod: 'AM' | 'PM' = forced ?? (value.period === 'AM' ? 'PM' : 'AM');
    onChange({
      hours: value.hours === null ? currentLocalHour12() : value.hours,
      minutes: value.minutes === null ? 0 : value.minutes,
      seconds: value.seconds === null ? 0 : value.seconds,
      period: nextPeriod,
    });
  };

  return (
    <div className="relative mx-auto flex w-full max-w-[300px] items-center justify-center py-2 [--row:40px] long:py-0 long:[--row:34px]">
      {/* Seamless horizontal borderless selection band across all 4 drums */}
      <div
        aria-hidden="true"
        // Lower than the middle by half of the labels above the drums.
        className="pointer-events-none absolute top-[calc(50%-10px)] right-2 left-2 h-[40px] rounded-[14px] bg-[#1A1A1E] long:top-[calc(50%-13px)]"
      />

      <div className="relative z-10 flex items-center justify-center gap-1.5">
        <NumericDrum
          drumKey="hours"
          label="HRS"
          ariaLabel="Hours"
          value={value.hours}
          min={1}
          max={12}
          hasTime={hasTime}
          onStep={(d) => handleStep('hours', d)}
        />

        <div aria-hidden="true" className="flex flex-col items-center select-none">
          <span className="mb-1.5 long:mb-0 text-[9.5px] font-medium tracking-[0.08em] uppercase text-transparent">
            :
          </span>
          <span className="flex h-[calc(3*var(--row))] items-center justify-center text-[19px] font-semibold leading-none text-white/25">
            :
          </span>
        </div>

        <NumericDrum
          drumKey="minutes"
          label="MIN"
          ariaLabel="Minutes"
          value={value.minutes}
          min={0}
          max={59}
          hasTime={hasTime}
          onStep={(d) => handleStep('minutes', d)}
        />

        <div aria-hidden="true" className="flex flex-col items-center select-none">
          <span className="mb-1.5 long:mb-0 text-[9.5px] font-medium tracking-[0.08em] uppercase text-transparent">
            :
          </span>
          <span className="flex h-[calc(3*var(--row))] items-center justify-center text-[19px] font-semibold leading-none text-white/25">
            :
          </span>
        </div>

        <NumericDrum
          drumKey="seconds"
          label="SEC"
          ariaLabel="Seconds"
          value={value.seconds}
          min={0}
          max={59}
          hasTime={hasTime}
          onStep={(d) => handleStep('seconds', d)}
        />

        <div className="ml-1.5">
          <PeriodDrum
            period={value.period}
            hasTime={hasTime}
            onToggle={handlePeriodToggle}
          />
        </div>
      </div>
    </div>
  );
}
