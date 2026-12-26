import { useEffect, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from 'motion/react';
import { useShelfStore } from '@renderer/store/shelfStore';
import type { ShelfHover } from '@shared/types';
import { toPage } from '@renderer/utils/page';
import { onShelfMove } from '../../tauriBridge';
import { ShelfTray } from './ShelfTray';

/** As long on every side as the pill under the pointer is wide. */
export const DROP_SQUARE = { w: 256, h: 256 };
/** For the low, wide shape. */
export const DROP_LONG = { w: 420, h: 104 };

const FOLLOW = { stiffness: 260, damping: 26, mass: 0.6 };
const NOUNS = { text: 'text', link: 'link', files: 'file', none: '' };
const PICTURE = /^picture$|\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i;

function words(square: 'open' | 'kept' | 'failed', over: ShelfHover | null): [string, string] {
  if (square === 'kept') return ['Kept in Clipboard', 'Until you restart, or pin it'];
  if (square === 'failed') return ["That didn't work", 'It may be too big, or already gone'];
  if (!over) return ['Drop it here', 'Stays until you restart'];
  if (over.kind === 'none') return ["Can't keep this", 'Text, links, pictures and files work'];
  if (over.count > 1) return [`Drop ${over.count} files`, `${over.title} and ${over.count - 1} more`];
  const picture = over.kind === 'files' && PICTURE.test(over.title);
  return [`Drop the ${picture ? 'picture' : NOUNS[over.kind]}`, over.title];
}

interface DropSquareProps {
  /** Its place in the window. */
  x: number;
  y: number;
  w: number;
  h: number;
  onOpen: () => void;
}

/** What the island turns into while something is being dragged. */
export function DropSquare({ x, y, w, h, onOpen }: DropSquareProps) {
  const still = useReducedMotion();
  const live = useShelfStore((s) => s.square);
  const heldOver = useShelfStore((s) => s.over);
  // Closing empties the store, but the words have to stay until the square has faded out.
  const [shown, setShown] = useState({ square: live ?? 'open', over: heldOver });
  if (live && (live !== shown.square || heldOver !== shown.over)) {
    setShown({ square: live, over: heldOver });
  }
  const { square, over } = shown;
  const [title, detail] = words(square, over);
  const ready = square === 'open' && over !== null && over.kind !== 'none';

  // The mouse belongs to the other program during a drag, so its place comes from Windows.
  const pointerX = useMotionValue(w / 2);
  const pointerY = useMotionValue(h / 2);
  useEffect(
    () =>
      onShelfMove((point) => {
        const [px, py] = toPage(...point);
        pointerX.set(px - x);
        pointerY.set(py - y);
      }),
    [pointerX, pointerY, x, y],
  );
  useEffect(() => {
    if (over && square === 'open') return;
    pointerX.set(w / 2);
    pointerY.set(h / 2);
  }, [h, over, pointerX, pointerY, square, w]);

  const glowX = useSpring(pointerX, FOLLOW);
  const glowY = useSpring(pointerY, FOLLOW);
  const rotateY = useTransform(glowX, [0, w / 2, w], still ? [0, 0, 0] : [-16, 0, 16]);
  const rotateX = useTransform(glowY, [0, h / 2, h], still ? [0, 0, 0] : [12, 0, -12]);
  const trayX = useTransform(glowX, [0, w / 2, w], still ? [0, 0, 0] : [-6, 0, 6]);
  const glow = useMotionTemplate`radial-gradient(130px circle at ${glowX}px ${glowY}px, rgba(255,255,255,0.17), transparent)`;

  return (
    <button
      type="button"
      onClick={onOpen}
      style={{ width: w, height: h }}
      className="relative flex shrink-0 cursor-pointer flex-col items-center justify-center border-0 bg-transparent p-0 text-center long:flex-row long:text-left"
    >
      <motion.span
        aria-hidden="true"
        style={{ background: glow }}
        animate={{ opacity: ready ? 1 : 0 }}
        transition={{ duration: 0.2 }}
        className="absolute inset-0"
      />

      <motion.svg
        aria-hidden="true"
        initial={false}
        animate={{ scale: ready && !still ? 1.025 : 1 }}
        transition={{ type: 'spring', stiffness: 420, damping: 22 }}
        className="drop-frame absolute inset-0"
        data-ready={ready || undefined}
        data-kept={square === 'kept' || undefined}
        width={w}
        height={h}
      >
        <rect x="13" y="13" width={w - 26} height={h - 26} rx={h > 200 ? 25 : 19} pathLength="96" />
      </motion.svg>

      <span className="relative -mt-2 block long:-mx-3 long:mt-0 long:scale-[0.56]">
        <ShelfTray
          over={over}
          state={square}
          style={{ rotateX, rotateY, x: trayX, transformPerspective: 500 }}
        />
      </span>

      <span role="status" className="relative mt-5 block h-[38px] w-[206px] long:mt-0">
        <AnimatePresence initial={false}>
          <motion.span
            key={title}
            initial={still ? { opacity: 0 } : { opacity: 0, y: 7 }}
            animate={{ opacity: 1, y: 0 }}
            exit={still ? { opacity: 0 } : { opacity: 0, y: -7 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="absolute inset-x-0 top-0 block"
          >
            <span className="block text-[14px] font-semibold leading-[19px] tracking-[-0.01em] text-white/95">
              {title}
            </span>
            <span className="block truncate text-[11.5px] font-medium leading-[17px] text-white/55">
              {detail}
            </span>
          </motion.span>
        </AnimatePresence>
      </span>
    </button>
  );
}
