import { File, Files, LinkSimple, TextAa, type Icon } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion, type MotionStyle } from 'motion/react';
import type { ShelfHover } from '@shared/types';

const SETTLE = { type: 'spring' as const, stiffness: 420, damping: 24, mass: 0.8 };
const FALL = { type: 'spring' as const, stiffness: 520, damping: 34, mass: 0.7 };

const SHEET_ICONS: Record<ShelfHover['kind'], Icon> = {
  text: TextAa,
  link: LinkSimple,
  files: File,
  none: File,
};

interface ShelfTrayProps {
  /** The thing held above the tray, or already in it. */
  over?: ShelfHover | null;
  state?: 'rest' | 'open' | 'kept' | 'failed';
  style?: MotionStyle;
}

/** A small tray: a back wall, whatever is dropped, and a glass front it slides behind. */
export function ShelfTray({ over = null, state = 'rest', style }: ShelfTrayProps) {
  const still = useReducedMotion();
  const sheet = over && over.kind !== 'none' ? over : null;
  const SheetIcon = sheet && sheet.count > 1 ? Files : SHEET_ICONS[sheet?.kind ?? 'text'];
  const kept = state === 'kept';
  const open = state === 'open' && sheet !== null;

  return (
    <motion.div aria-hidden="true" style={style}>
      <motion.div
        animate={{ x: state === 'failed' && !still ? [0, -7, 6, -4, 2, 0] : 0 }}
        transition={{ duration: 0.42 }}
        className="relative h-[104px] w-[116px]"
      >
        <span className="absolute -bottom-1 left-3 right-3 h-3 rounded-[50%] bg-black/55 blur-[6px]" />

        {/* Back wall */}
        <motion.span
          animate={{ scaleY: open ? 1.06 : 1 }}
          transition={SETTLE}
          className="shelf-tray-back absolute inset-x-1 bottom-1 h-[62px] origin-bottom rounded-[17px]"
        />

        {/* An arrow shows the way in until there is something above the tray. */}
        <AnimatePresence>
          {state === 'open' && !over && (
            <motion.svg
              key="arrow"
              width="24"
              height="34"
              viewBox="0 0 24 34"
              initial={{ opacity: 0, y: -10 }}
              animate={still ? { opacity: 0.85 } : { opacity: [0, 0.9, 0.9, 0], y: [-12, 0, 6, 18] }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={still ? { duration: 0.2 } : { duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
              className="absolute left-[46px] top-1"
            >
              <path
                d="M12 3v26M3.5 20.5 12 29l8.5-8.5"
                fill="none"
                stroke="#fff"
                strokeWidth="3.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </motion.svg>
          )}
        </AnimatePresence>

        {/* What is being dragged */}
        <AnimatePresence>
          {sheet && (
            <motion.span
              key="sheet"
              initial={still ? { opacity: 0 } : { opacity: 0, y: -26, scale: 0.7, rotate: -7 }}
              animate={{
                opacity: 1,
                y: kept ? 39 : 0,
                scale: kept ? 0.94 : 1,
                rotate: kept || still ? 0 : -3,
              }}
              exit={{ opacity: 0, y: still ? 0 : -18, scale: 0.8, transition: { duration: 0.16 } }}
              transition={still ? { duration: 0.15 } : kept ? FALL : SETTLE}
              className="absolute left-[29px] top-0 h-[64px] w-[58px]"
            >
              {sheet.count > 1 && (
                <span className="shelf-sheet absolute inset-0 origin-bottom rotate-[9deg] rounded-[11px] brightness-75" />
              )}
              <span className="shelf-sheet absolute inset-0 flex items-start justify-center rounded-[11px] pt-3">
                <SheetIcon
                  size={27}
                  weight={sheet.kind === 'files' ? 'fill' : 'bold'}
                  className="text-[#33363f]"
                />
              </span>
            </motion.span>
          )}
        </AnimatePresence>

        {/* Front: leans out to let the sheet in, and gives a little when it lands. */}
        <motion.span
          initial={false}
          animate={{
            rotateX: open && !still ? -24 : 0,
            scaleY: kept && !still ? [1, 0.86, 1.05, 1] : 1,
          }}
          transition={kept ? { duration: 0.42, delay: 0.06 } : SETTLE}
          style={{ transformPerspective: 300 }}
          className="shelf-tray-front absolute inset-x-0 bottom-0 flex h-[48px] origin-bottom items-center justify-center rounded-[17px]"
        >
          <AnimatePresence>
            {kept && (
              <motion.svg
                key="check"
                width="26"
                height="26"
                viewBox="0 0 26 26"
                initial={{ opacity: 0, scale: still ? 1 : 0.5 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ ...SETTLE, delay: 0.14 }}
              >
                <motion.path
                  d="M5.5 13.8 10.8 19 20.5 7.5"
                  fill="none"
                  stroke="#30D158"
                  strokeWidth="3.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={{ pathLength: still ? 1 : 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.26, delay: 0.18, ease: 'easeOut' }}
                />
              </motion.svg>
            )}
          </AnimatePresence>
        </motion.span>
      </motion.div>
    </motion.div>
  );
}
