import { create } from 'zustand';
import type { ShelfHover, ShelfItem } from '@shared/types';

/** Long enough to see it land. */
const LANDED_MS = 1300;
/** A big picture from a web page is still being read after the button was let go. */
const READING_MS = 15_000;

/** Letting go of something it cannot keep first counts as leaving; the square should close, not start over. */
const LEFT_MS = 90;

/** The square the island opens for a drag; null while it is closed. */
export type DropSquareState = 'open' | 'kept' | 'failed' | null;

interface ShelfState {
  items: ShelfItem[];
  square: DropSquareState;
  /** What is above the island right now, or has just landed. */
  over: ShelfHover | null;
  dragging: boolean;
  /** A text being typed in the Clipboard tab. It lives here, so closing the island does not lose it. */
  draft: string;
  drag: (on: boolean) => void;
  hover: (over: ShelfHover | null) => void;
  dropped: (kept: boolean) => void;
  close: () => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;
let leaving: ReturnType<typeof setTimeout> | undefined;

export const useShelfStore = create<ShelfState>((set, get) => {
  const closeIn = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => get().close(), ms);
  };
  return {
    items: [],
    square: null,
    over: null,
    dragging: false,
    draft: '',
    drag: (dragging) => {
      if (dragging) {
        clearTimeout(timer);
        clearTimeout(leaving);
        leaving = undefined;
        set({ dragging, square: 'open', over: null });
        return;
      }
      set({ dragging });
      const { square, over } = get();
      if (square !== 'open') return;
      // Let go above the island: the drop itself is about to arrive.
      if (over && over.kind !== 'none' && !leaving) closeIn(READING_MS);
      else get().close();
    },
    hover: (over) => {
      clearTimeout(leaving);
      leaving = undefined;
      if (over) {
        clearTimeout(timer);
        set({ square: 'open', over });
        return;
      }
      if (get().square !== 'open') return;
      if (!get().dragging) {
        get().close();
        return;
      }
      leaving = setTimeout(() => {
        leaving = undefined;
        set({ over });
      }, LEFT_MS);
    },
    dropped: (kept) => {
      set({ square: kept ? 'kept' : 'failed' });
      closeIn(LANDED_MS);
    },
    close: () => {
      clearTimeout(timer);
      clearTimeout(leaving);
      leaving = undefined;
      set({ square: null, over: null });
    },
  };
});
