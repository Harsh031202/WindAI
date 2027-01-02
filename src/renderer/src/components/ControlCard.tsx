import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CaretLeft, Check, Eye, EyeSlash } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type CardStep =
  | { kind: 'password'; wrong: boolean; send: (password: string) => void }
  | { kind: 'busy'; text: string }
  | { kind: 'code'; code: string; compare: boolean }
  | { kind: 'done'; text: string }
  | { kind: 'failed'; text: string; retry: () => void };

/** The whole open island, seen from the panel inside it. */
const ISLAND: Rect = { left: -12, top: -56, width: 432, height: 304 };
/** From the top: the icon over a form, the icon over a line of text, the name, the form, the code. */
const PLACES = { icon: 46, iconLow: 70, name: 100, form: 147, code: 134 };
const LONG_ISLAND: Rect = { ...ISLAND, width: 664, height: 232 };
const LONG_PLACES: typeof PLACES = { icon: 14, iconLow: 34, name: 60, form: 104, code: 95 };
const MOVE = { duration: 0.66, ease: [0.32, 0.72, 0, 1] as const };
/** Drawn at the size they have when grown, so they are sharp where they stay. */
const ICON = 42;
const NAME = 24;
const NAME_ROOM = 352;
/** Windows and routers accept no shorter password. */
const SHORTEST_PASSWORD = 8;

interface ControlCardProps {
  /** In the low, wide island. */
  long: boolean;
  name: string;
  /** Fills a square box of any size. */
  icon: ReactNode;
  step: CardStep;
  /** Where it grows from and where it ends up, inside the panel. */
  row: Rect;
  tile: Rect;
  /** Set to send it away; `onGone` follows on arrival and must be a stable function. */
  leaving: 'row' | 'tile' | null;
  onGone: () => void;
  onBack: () => void;
  onAnswer: (yes: boolean) => void;
  onInputFocusChange: (focused: boolean) => void;
}

/** Where icon and name are on a tile: a square one, a flat one, or one with only the icon. */
function onTile({ width, height }: Rect) {
  const square = height > 90;
  const flat = !square && width > 120;
  return {
    icon: { x: square ? 18 : flat ? 16 : width / 2 - 10, y: square ? 18 : height / 2 - 10, scale: 20 / ICON },
    name: {
      x: square ? 12 : 52,
      y: square ? height - 25 : height / 2 + 1,
      scale: 11.5 / NAME,
      opacity: square || flat ? 1 : 0,
    },
  };
}

/** A network or device that grows out of its row until its name fills the island. */
export function ControlCard({
  long,
  name,
  icon,
  step,
  row,
  tile,
  leaving,
  onGone,
  onBack,
  onAnswer,
  onInputFocusChange,
}: ControlCardProps) {
  const still = useReducedMotion();
  const [island, at] = long ? [LONG_ISLAND, LONG_PLACES] : [ISLAND, PLACES];
  const nameRef = useRef<HTMLSpanElement | null>(null);
  const [nameWidth, setNameWidth] = useState(0);
  const [grown, setGrown] = useState(false);

  useLayoutEffect(() => setNameWidth(nameRef.current?.offsetWidth ?? 0), [name]);

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(onGone, still ? 0 : 560);
    return () => clearTimeout(timer);
  }, [leaving, onGone, still]);

  const stays = leaving === null && step.kind !== 'done';
  useEffect(() => {
    if (!stays) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // otherwise the island itself closes
      onBack();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onBack, stays]);

  // With only a line of text below them, icon and name move to the middle.
  const lower = step.kind === 'password' || step.kind === 'code' ? 0 : 38;
  const fit = Math.min(1, NAME_ROOM / Math.max(1, nameWidth));
  const place =
    leaving === 'row'
      ? {
          frame: { ...row, borderRadius: 12 },
          icon: { x: 10, y: 9.5, scale: 17 / ICON },
          name: { x: 36, y: 10.5, scale: 12.5 / NAME },
        }
      : leaving === 'tile'
        ? {
            frame: { ...tile, borderRadius: 20 },
            ...onTile(tile),
          }
        : {
            frame: { ...island, borderRadius: 32 },
            icon: { x: (island.width - ICON) / 2, y: lower ? at.iconLow : at.icon, scale: 1 },
            name: { x: (island.width - nameWidth * fit) / 2, y: at.name + lower, scale: fit },
          };
  const move = still ? { duration: 0 } : MOVE;

  return (
    <motion.div
      role="dialog"
      aria-label={name}
      initial={{ ...row, borderRadius: 12 }}
      animate={place.frame}
      exit={{ opacity: 0, transition: { duration: 0.22 } }}
      transition={move}
      onAnimationComplete={() => setGrown(true)}
      className="absolute z-20 overflow-hidden"
    >
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 1 }}
        animate={{ opacity: leaving ? 1 : 0 }}
        transition={{ duration: move.duration }}
        // The tile it ends on is switched on, so it has that colour.
        className={`absolute inset-0 ${leaving === 'tile' ? 'bg-[#0A74EE]' : 'bg-[#1A1A1E]'}`}
      />
      <motion.span
        aria-hidden="true"
        initial={{ x: 10, y: 9.5, scale: 17 / ICON }}
        animate={place.icon}
        // Ahead of the name on the way back, or the two would cross.
        transition={leaving && !still ? { ...MOVE, duration: 0.4 } : move}
        style={{ width: ICON, height: ICON, originX: 0, originY: 0 }}
        className="absolute left-0 top-0 text-white/95 [&>svg]:relative [&>svg]:h-full [&>svg]:w-full"
      >
        <AnimatePresence>
          {lower > 0 && leaving !== 'row' && (
            <motion.span
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: 0.4, delay: grown ? 0 : 0.2 } }}
              exit={{ opacity: 0, transition: { duration: 0.2 } }}
              data-on={(step.kind === 'done' && !leaving) || undefined}
              className="control-badge"
            >
              <i className="control-fill" />
              <AnimatePresence>
                {step.kind === 'busy' && !leaving && (
                  <motion.span exit={{ opacity: 0 }} transition={{ duration: 0.3 }} className="control-arc" />
                )}
              </AnimatePresence>
            </motion.span>
          )}
        </AnimatePresence>
        {icon}
      </motion.span>
      <motion.span
        ref={nameRef}
        initial={{ x: 36, y: 10.5, scale: 12.5 / NAME }}
        animate={place.name}
        transition={move}
        style={{ fontSize: NAME, originX: 0, originY: 0 }}
        className="absolute left-0 top-0 whitespace-nowrap font-semibold leading-[1.2] tracking-[-0.015em] text-white/95"
      >
        {name}
      </motion.span>

      {!leaving && (
        <motion.div
          key={step.kind}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3, delay: grown || still ? 0 : 0.47 }}
          style={{ top: step.kind === 'code' ? at.code : at.form + lower, width: island.width }}
          className="absolute left-0 flex flex-col items-center gap-3"
        >
          {step.kind === 'password' && (
            <PasswordForm
              name={name}
              wrong={step.wrong}
              onSubmit={step.send}
              onInputFocusChange={onInputFocusChange}
            />
          )}
          {step.kind === 'busy' && <Status>{step.text}</Status>}
          {step.kind === 'done' && (
            <span
              role="status"
              className="flex items-center gap-1.5 text-[13px] font-medium text-[#30D158]"
            >
              <Check size={15} weight="bold" aria-hidden="true" />
              {step.text}
            </span>
          )}
          {step.kind === 'failed' && (
            <>
              <Status>{step.text}</Status>
              <CardButton onClick={step.retry}>Try again</CardButton>
            </>
          )}
          {step.kind === 'code' && (
            <>
              <Status>{step.compare ? `Does ${name} show this number?` : `Type this on ${name}`}</Status>
              <span className="tabular-nums-tight text-[26px] font-semibold leading-[1.2] tracking-[0.1em] text-white/95">
                {step.code.replace(/^(\d{3})(\d{3})$/, '$1 $2')}
              </span>
              <div className="flex gap-2">
                {step.compare && (
                  <CardButton primary onClick={() => onAnswer(true)}>
                    Yes, pair
                  </CardButton>
                )}
                <CardButton onClick={() => onAnswer(false)}>Cancel</CardButton>
              </div>
            </>
          )}
        </motion.div>
      )}

      {stays && (
        <motion.button
          type="button"
          onClick={onBack}
          aria-label="Back"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, delay: still ? 0 : 0.55 }}
          className="absolute left-3.5 top-3.5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/60 hover:bg-white/10 hover:text-white"
        >
          <CaretLeft size={15} weight="bold" aria-hidden="true" />
        </motion.button>
      )}
    </motion.div>
  );
}

function Status({ children }: { children: ReactNode }) {
  return (
    <span role="status" className="px-6 text-center text-[13px] font-medium text-white/65">
      {children}
    </span>
  );
}

export function CardButton({
  primary = false,
  disabled = false,
  submit = false,
  onClick,
  children,
}: {
  primary?: boolean;
  disabled?: boolean;
  submit?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type={submit ? 'submit' : 'button'}
      disabled={disabled}
      onClick={onClick}
      className={`h-[30px] shrink-0 cursor-pointer rounded-[15px] border-0 px-3.5 text-[12px] font-semibold text-white disabled:cursor-default disabled:opacity-35 ${
        primary ? 'bg-[#0A84FF] enabled:hover:bg-[#2492FF]' : 'bg-white/[0.14] hover:bg-white/[0.22]'
      }`}
    >
      {children}
    </button>
  );
}

function PasswordForm({
  name,
  wrong,
  onSubmit,
  onInputFocusChange,
}: {
  name: string;
  wrong: boolean;
  onSubmit: (password: string) => void;
  onInputFocusChange: (focused: boolean) => void;
}) {
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    return () => onInputFocusChange(false); // a field that goes away sends no blur
  }, []);

  const EyeIcon = shown ? EyeSlash : Eye;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (password.length >= SHORTEST_PASSWORD) onSubmit(password);
      }}
      className="flex flex-col items-center gap-3"
    >
      <div
        className={`flex h-11 w-[300px] items-center rounded-[22px] bg-white/10 pl-4 pr-[5px] transition-colors duration-150 focus-within:bg-white/15 ${
          wrong ? 'control-shake' : ''
        }`}
      >
        <input
          ref={inputRef}
          type={shown ? 'text' : 'password'}
          value={password}
          maxLength={63}
          autoComplete="off"
          spellCheck={false}
          aria-label={wrong ? `Wrong password for ${name}, try again` : `Password for ${name}`}
          placeholder={wrong ? 'Wrong password, try again' : 'Password'}
          onChange={(e) => setPassword(e.target.value)}
          onFocus={() => onInputFocusChange(true)}
          onBlur={() => onInputFocusChange(false)}
          className="control-password min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] text-white/95 outline-none placeholder:text-white/45"
        />
        <button
          type="button"
          aria-label={shown ? 'Hide password' : 'Show password'}
          onClick={() => {
            setShown(!shown);
            inputRef.current?.focus({ preventScroll: true });
          }}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/60 hover:bg-white/10 hover:text-white"
        >
          <EyeIcon size={18} aria-hidden="true" />
        </button>
      </div>
      <CardButton primary submit disabled={password.length < SHORTEST_PASSWORD}>
        Connect
      </CardButton>
    </form>
  );
}
