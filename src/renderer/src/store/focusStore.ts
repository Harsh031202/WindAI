import { create } from 'zustand';

export const MINUTE = 60_000;
const SIZES = { hours: 60 * MINUTE, minutes: MINUTE, seconds: 1000 };
const COUNTS = { hours: 100, minutes: 60, seconds: 60 };
const LONGEST = 100 * SIZES.hours - 1000;

export type TimeUnit = keyof typeof SIZES;

/** The focus timer. It lives outside its tile, so it goes on while the island is closed. */
interface FocusState {
  /** Epoch milliseconds, only while it runs. */
  endsAt: number | null;
  paused: boolean;
  /** What is set, or what was left when it was paused. Milliseconds, like `total`. */
  rest: number;
  /** What a full ring stands for. */
  total: number;
  /** Turns one wheel; it goes round at both ends. */
  turn: (unit: TimeUnit, by: number) => void;
  /** Also while it runs. Does nothing if no time would be left then. */
  add: (ms: number) => void;
  start: () => void;
  pause: () => void;
  stop: () => void;
}

const EMPTY = { endsAt: null, paused: false, rest: 0, total: 0 };

export const timeLeft = ({ endsAt, rest }: Pick<FocusState, 'endsAt' | 'rest'>) =>
  endsAt === null ? rest : Math.max(0, endsAt - Date.now());

/** Set, running or paused: from the first press on play until it ends or is stopped. */
export const isFocusing = ({ endsAt, paused }: Pick<FocusState, 'endsAt' | 'paused'>) =>
  endsAt !== null || paused;

/** Hours, minutes and seconds, counting a started second as a whole one. */
export function splitTime(ms: number): Record<TimeUnit, number> {
  const seconds = Math.ceil(ms / 1000);
  return {
    hours: Math.floor(seconds / 3600),
    minutes: Math.floor(seconds / 60) % 60,
    seconds: seconds % 60,
  };
}

export const useFocusStore = create<FocusState>((set, get) => ({
  ...EMPTY,
  turn: (unit, by) => {
    const { rest } = get();
    const now = splitTime(rest)[unit];
    const count = COUNTS[unit];
    const next = (((now + by) % count) + count) % count;
    set({ rest: rest + (next - now) * SIZES[unit] });
  },
  add: (ms) => {
    const state = get();
    const left = timeLeft(state);
    const next = Math.min(LONGEST, left + ms);
    if (!isFocusing(state)) set({ rest: Math.max(0, next) });
    else if (next > 0) {
      const total = Math.max(state.total, next);
      set(state.endsAt === null ? { rest: next, total } : { endsAt: Date.now() + next, total });
    }
  },
  start: () => {
    const { paused, rest, total } = get();
    if (rest <= 0) return;
    set({ endsAt: Date.now() + rest, paused: false, total: paused ? total : rest });
  },
  pause: () => {
    const rest = timeLeft(get());
    if (rest > 0) set({ endsAt: null, paused: true, rest });
  },
  stop: () => set(EMPTY),
}));
