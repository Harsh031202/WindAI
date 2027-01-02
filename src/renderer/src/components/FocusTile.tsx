import { useEffect, useRef, useState } from 'react';
import { BellSlash, Minus, Pause, Play, Plus, Stop } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  isFocusing,
  MINUTE,
  splitTime,
  timeLeft,
  useFocusStore,
  type TimeUnit,
} from '@renderer/store/focusStore';
import type { BigLook } from './tileList';

const RING = 116;
const STROKE = 10;
const ROUND = Math.PI * (RING - STROKE);
const SPLIT = { type: 'spring', stiffness: 340, damping: 26 } as const;
const two = (n: number) => String(n).padStart(2, '0');

const WHEELS: Array<{ unit: TimeUnit; label: string; last: number }> = [
  { unit: 'hours', label: 'hr', last: 99 },
  { unit: 'minutes', label: 'min', last: 59 },
  { unit: 'seconds', label: 'sec', last: 59 },
];

/** Draws again whenever a second is over. */
function useSecondTick(endsAt: number | null): void {
  const [, draw] = useState(0);
  useEffect(() => {
    if (endsAt === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const left = endsAt - Date.now();
      if (left <= 0) return;
      timer = setTimeout(() => {
        draw((n) => n + 1);
        wait();
      }, (left % 1000) + 8);
    };
    wait();
    return () => clearTimeout(timer);
  }, [endsAt]);
}

export function FocusTile({ look }: { look: BigLook }) {
  const timer = useFocusStore();
  const { endsAt, paused, total, turn, add, start, pause, stop } = timer;
  useSecondTick(endsAt);
  const left = timeLeft(timer);
  const time = splitTime(left);
  const on = isFocusing(timer);
  // Where the ring is when this second is over. Whole seconds, or every redraw would slow it down.
  const ring = total ? Math.max(0, Math.ceil(left / 1000) - 1) / (total / 1000) : 0;

  if (look !== 'l') {
    const running = endsAt !== null;
    const size = look === 's' ? 'h-[84px] w-[84px]' : 'h-[78px] w-[78px]';
    const label = running ? 'Pause' : 'Start';
    const face = (
      <span className={`relative block ${size}`}>
        <Ring value={ring} />
        <span role="timer" className="tabular-nums-tight absolute inset-0 flex items-center justify-center text-[17px] font-semibold tracking-[-0.03em] text-white/95">
          {time.hours > 0 ? `${time.hours}:${two(time.minutes)} h` : `${two(time.minutes)}:${two(time.seconds)}`}
        </span>
      </span>
    );
    const PlayIcon = running ? Pause : Play;
    return look === 's' ? (
      <button
        type="button"
        aria-label={left > 0 ? `Focus timer, ${label.toLowerCase()}` : 'Focus timer, set 25 minutes'}
        title={left > 0 ? label : 'Set 25 minutes'}
        onClick={left <= 0 ? () => add(25 * MINUTE) : running ? pause : start}
        style={{ transform: 'none' }}
        className="flex h-full w-full cursor-pointer items-center justify-center border-0 bg-transparent p-0"
      >
        {face}
      </button>
    ) : (
      <div role="group" aria-label="Focus timer" className="flex h-full items-center justify-center gap-2.5">
        {face}
        <button
          type="button"
          aria-label={label}
          title={label}
          disabled={left <= 0}
          onClick={running ? pause : start}
          className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F6F6F7] p-0 text-[#17171B] disabled:cursor-default disabled:bg-white/[0.22] disabled:text-white/60"
        >
          <PlayIcon size={19} weight="fill" aria-hidden="true" />
        </button>
        {paused ? (
          <Round label="Stop" onClick={stop}>
            <Stop size={15} weight="fill" color="#FF6961" aria-hidden="true" />
          </Round>
        ) : (
          <Round label="Five minutes more" onClick={() => add(5 * MINUTE)}>
            <Plus size={16} weight="bold" aria-hidden="true" />
          </Round>
        )}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Focus timer" className="relative h-full">
      <p className="absolute left-3.5 top-3 m-0 long:sr-only text-[13px] font-semibold leading-4 tracking-[-0.01em] text-white/95">
        Focus timer
      </p>
      {on && (
        <span
          title="Notifications are off until the timer ends"
          className="absolute right-3.5 top-3 text-white/60"
        >
          <BellSlash size={16} weight="fill" aria-label="Notifications are off until the timer ends" />
        </span>
      )}

      <div
        className="control-part absolute inset-x-0 top-[44px] flex items-start justify-center long:top-0.5"
        data-gone={on || undefined}
        inert={on}
      >
        {WHEELS.map(({ unit, label, last }, i) => (
          <div key={unit} className="flex">
            {i > 0 && (
              <span aria-hidden="true" className="w-2 pt-5 long:pt-[18px] text-center text-[26px] font-semibold leading-9 text-white/45">
                :
              </span>
            )}
            <Wheel label={label} last={last} value={time[unit]} onTurn={(by) => turn(unit, by)} />
          </div>
        ))}
      </div>

      <div
        className="control-part absolute left-1/2 top-[34px] -ml-[58px] h-[116px] w-[116px] long:top-[5px] long:origin-top long:[transform:scale(0.74)]"
        data-gone={!on || undefined}
        aria-hidden={!on}
      >
        <Ring value={ring} />
        <span
          role="timer"
          className={`tabular-nums-tight absolute inset-0 flex items-center justify-center font-semibold tracking-[-0.02em] text-white/95 ${
            time.hours > 9 ? 'text-[18px]' : time.hours > 0 ? 'text-[21px]' : 'text-[27px]'
          }`}
        >
          {time.hours > 0 && `${time.hours}:`}
          {two(time.minutes)}:{two(time.seconds)}
        </span>
      </div>

      <div className="absolute inset-x-0 bottom-2 flex items-center justify-center gap-2 long:bottom-1 long:origin-bottom long:scale-90">
        <Round label="One minute less" disabled={on ? left <= MINUTE : left <= 0} onClick={() => add(-MINUTE)}>
          <Minus size={16} weight="bold" aria-hidden="true" />
        </Round>
        <PlayAndStop
          state={paused ? 'paused' : on ? 'running' : 'set'}
          disabled={left <= 0}
          onPlay={paused || !on ? start : pause}
          onStop={stop}
        />
        <Round label="One minute more" onClick={() => add(MINUTE)}>
          <Plus size={16} weight="bold" aria-hidden="true" />
        </Round>
      </div>
    </div>
  );
}

/** How much of the time is left, as big as what it is in. */
function Ring({ value }: { value: number }) {
  return (
    <svg viewBox={`0 0 ${RING} ${RING}`} aria-hidden="true" className="block h-full w-full -rotate-90">
      {[false, true].map((filled) => (
        <circle
          key={String(filled)}
          cx={RING / 2}
          cy={RING / 2}
          r={(RING - STROKE) / 2}
          fill="none"
          strokeWidth={STROKE}
          strokeLinecap="round"
          stroke={filled ? '#FF9F45' : 'rgba(255,255,255,0.13)'}
          strokeDasharray={ROUND}
          strokeDashoffset={filled ? ROUND * (1 - value) : 0}
          className={filled ? 'focus-ring' : undefined}
        />
      ))}
    </svg>
  );
}

function Round({ label, ...button }: { label: string } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...button}
      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.14] text-white/95 enabled:hover:bg-white/[0.24] disabled:cursor-default disabled:opacity-40"
    />
  );
}

/** One big button that splits into play and stop when it is paused, and closes again. */
function PlayAndStop({
  state,
  disabled,
  onPlay,
  onStop,
}: {
  state: 'set' | 'running' | 'paused';
  disabled: boolean;
  onPlay: () => void;
  onStop: () => void;
}) {
  const still = useReducedMotion();
  const move = still ? { duration: 0 } : SPLIT;
  const paused = state === 'paused';
  const whole = { left: 45, width: 52, height: 52 };
  const label = state === 'running' ? 'Pause' : 'Start';
  return (
    <div className="relative h-[52px] w-[90px] shrink-0">
      <AnimatePresence initial={false}>
        {paused && (
          <motion.button
            key="stop"
            type="button"
            aria-label="Stop"
            title="Stop"
            onClick={onStop}
            initial={{ ...whole, backgroundColor: '#F6F6F7' }}
            animate={{ left: 69, width: 42, height: 42, backgroundColor: '#FF453A' }}
            exit={{ ...whole, backgroundColor: '#F6F6F7' }}
            transition={move}
            style={{ x: '-50%', y: '-50%' }}
            className="absolute top-1/2 flex cursor-pointer items-center justify-center rounded-full border-0 p-0 text-white"
          >
            <Stop size={18} weight="fill" aria-hidden="true" />
          </motion.button>
        )}
      </AnimatePresence>
      <motion.button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={onPlay}
        initial={false}
        animate={paused ? { left: 21, width: 42, height: 42 } : whole}
        transition={move}
        style={{ x: '-50%', y: '-50%' }}
        className="focus-play absolute top-1/2 flex cursor-pointer items-center justify-center rounded-full border-0 bg-[#F6F6F7] p-0 text-[#17171B] disabled:cursor-default disabled:bg-white/[0.22] disabled:text-white/60"
      >
        {state === 'running' ? (
          <Pause size={24} weight="fill" aria-hidden="true" />
        ) : (
          <Play size={paused ? 19 : 24} weight="fill" aria-hidden="true" />
        )}
      </motion.button>
    </div>
  );
}

/** Two digits that turn under the mouse wheel: up is more, down is less, round at both ends. */
function Wheel({
  label,
  value,
  last,
  onTurn,
}: {
  label: string;
  value: number;
  last: number;
  onTurn: (by: number) => void;
}) {
  const still = useReducedMotion();
  const gathered = useRef(0);
  /** Where the next number comes from. */
  const [from, setFrom] = useState(1);
  const go = (by: number) => {
    if (by === 0) return;
    setFrom(by > 0 ? -1 : 1);
    onTurn(by);
  };
  const names = { hr: 'Hours', min: 'Minutes', sec: 'Seconds' } as Record<string, string>;
  const slide = {
    enter: (side: number) => ({ y: still ? 0 : side * 20, opacity: 0 }),
    rest: { y: 0, opacity: 1 },
    leave: (side: number) => ({ y: still ? 0 : side * -20, opacity: 0 }),
  };

  return (
    <div className="flex flex-col items-center">
      <div
        role="spinbutton"
        tabIndex={0}
        aria-label={names[label]}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={value}
        onWheel={(e) => {
          e.stopPropagation(); // the wheel turns the control center's pages everywhere else
          // A mouse wheel jumps by about 100 for each notch, a touchpad glides in small steps.
          if (Math.abs(e.deltaY) >= 50) {
            gathered.current = 0;
            go(-Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 120)));
            return;
          }
          gathered.current += e.deltaY;
          const steps = Math.trunc(gathered.current / 30);
          gathered.current -= steps * 30;
          go(-steps);
        }}
        onKeyDown={(e) => {
          const by = { ArrowUp: 1, ArrowDown: -1 }[e.key];
          if (!by) return;
          e.preventDefault();
          go(by);
        }}
        className="group relative flex h-[76px] w-[52px] long:h-[72px] cursor-ns-resize items-center justify-center overflow-hidden rounded-[14px] hover:bg-white/[0.09] focus-visible:bg-white/[0.09]"
      >
        {([1, -1] as const).map((by) => (
          <button
            key={by}
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={() => go(by)}
            className={`tabular-nums-tight absolute inset-x-0 h-[21px] cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-white/60 opacity-0 transition-opacity group-hover:opacity-100 ${
              by > 0 ? 'top-0' : 'bottom-0'
            }`}
          >
            {two((value + by + last + 1) % (last + 1))}
          </button>
        ))}
        <AnimatePresence initial={false} mode="popLayout" custom={from}>
          <motion.span
            key={value}
            custom={from}
            variants={slide}
            initial="enter"
            animate="rest"
            exit="leave"
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="tabular-nums-tight pointer-events-none text-[32px] font-semibold leading-9 tracking-[-0.03em] text-white/95"
          >
            {two(value)}
          </motion.span>
        </AnimatePresence>
      </div>
      <span aria-hidden="true" className="mt-0.5 long:mt-0 text-[10.5px] font-medium leading-4 text-white/55">
        {label}
      </span>
    </div>
  );
}
