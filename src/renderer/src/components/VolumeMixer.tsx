import { useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  CaretRight,
  Check,
  Headphones,
  Monitor,
  SpeakerHifi,
  SpeakerHigh,
} from '@phosphor-icons/react';
import { AnimatePresence, animate, motion, useMotionValue, type MotionValue } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { newestOnly } from '@renderer/utils/newestOnly';
import type { AppVolume, SoundOutput } from '@shared/types';
import { getAppVolumes, getSoundOutputs, setAppVolume, setSoundOutput } from '../../tauriBridge';
import { FillSlider } from './FillSlider';
import { LiquidGlass } from './LiquidGlass';

const WIDTH = 432;
const RADIUS = 28;
const ROW = 36;
const GAP = 8;
const PAD = 12;
/** More than this scroll. */
const MAX_ROWS = 3;
/** For this long after a change made here, Windows may still report the old value. */
const SETTLE_MS = 700;
const OUTPUT_ICONS = { speakers: SpeakerHifi, headphones: Headphones, screen: Monitor };

interface VolumeMixerProps {
  /** Its place in the window. */
  x: number;
  y: number;
  /** Below the top of the island. */
  top: number;
  glass: {
    beat: MotionValue<number>;
    tint: 'clear' | 'normal' | 'dark';
    fps: number;
    active: boolean;
  } | null;
  /** Must be a stable function. */
  onHeight: (height: number) => void;
}

// Kept while the box is closed, so it opens at its full size.
let last: { apps: AppVolume[]; outputs: SoundOutput[] } = { apps: [], outputs: [] };

/** Ahead of time, so the box opens with its rows instead of growing into them. */
export async function readSound() {
  last = await askWindows();
}

async function askWindows() {
  const [apps, outputs] = await Promise.all([
    getAppVolumes().catch(() => last.apps),
    getSoundOutputs().catch(() => last.outputs),
  ]);
  return { apps, outputs };
}

const send = newestOnly(({ id, volume }: AppVolume) => setAppVolume(id, volume));

/** Where the sound goes, and a volume slider for every program that has sound open. */
export function VolumeMixer({ x, y, top, glass, onHeight }: VolumeMixerProps) {
  const [{ apps, outputs }, setSound] = useState(last);
  /** The outputs take the place of the sliders. */
  const [choosing, setChoosing] = useState(false);
  const changedAt = useRef(-SETTLE_MS);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let open = true;
    const read = async () => {
      const began = performance.now();
      const next = await askWindows();
      if (!open || began < changedAt.current + SETTLE_MS) return;
      last = next;
      setSound(next);
    };
    void read();
    const timer = setInterval(() => void read(), 1000);
    return () => {
      open = false;
      clearInterval(timer);
    };
  }, []);

  const show = (next: typeof last) => {
    changedAt.current = performance.now();
    last = next;
    setSound(next);
  };

  const change = (app: AppVolume, volume: number) => {
    show({ apps: apps.map((a) => (a.id === app.id ? { ...a, volume } : a)), outputs });
    void send({ ...app, volume });
  };

  const choose = ({ id }: SoundOutput) => {
    show({ apps, outputs: outputs.map((o) => ({ ...o, inUse: o.id === id })) });
    setChoosing(false);
    // If Windows refuses, the next reading shows the old one again.
    void setSoundOutput(id).catch(() => {});
  };

  const output = outputs.find((o) => o.inUse);
  const rows = Math.max(1, choosing ? outputs.length : apps.length);
  const height =
    PAD +
    (ROW + GAP) + // the output in use
    (rows > MAX_ROWS
      ? MAX_ROWS * (ROW + GAP) + ROW / 2 // half of the next row, as a sign that it scrolls
      : rows * ROW + (rows - 1) * GAP + PAD);
  useEffect(() => onHeight(height), [height, onHeight]);
  const boxHeight = useMotionValue(height);
  useEffect(() => {
    animate(boxHeight, height, ISLAND_SPRING);
  }, [boxHeight, height]);

  const slide = useMotionValue(-18);
  const radius = useMotionValue(RADIUS);
  const outset = useMotionValue(0);
  const [morph] = useState(() => [slide, boxHeight]);

  return (
    <motion.div
      ref={boxRef}
      role="group"
      aria-label="Sound output and app volumes"
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.95, y: -18 }}
      transition={{ ...ISLAND_SPRING, opacity: { duration: 0.2 } }}
      style={{
        y: slide,
        top,
        width: WIDTH,
        height: boxHeight,
        marginLeft: -WIDTH / 2,
        borderRadius: RADIUS,
        transformOrigin: 'top center',
        backgroundColor: glass ? 'transparent' : '#000000',
        boxShadow: glass ? '0 12px 32px rgba(0, 0, 0, 0.42)' : '0 14px 36px rgba(0, 0, 0, 0.68)',
        zIndex: 0, // above the island, whose shadow would otherwise grey the first slider
      }}
      className="island-surface absolute left-1/2 overflow-hidden"
    >
      {glass && (
        <LiquidGlass
          surface={1}
          shellRef={boxRef}
          morph={morph}
          radius={radius}
          outset={outset}
          beat={glass.beat}
          tint={glass.tint}
          fps={glass.fps}
          target={{ x, y, w: WIDTH, h: height }}
          active={glass.active}
          busy
        />
      )}
      <div style={{ height, paddingTop: PAD, gap: GAP }} className="flex flex-col">
        <button
          type="button"
          aria-label={`Sound output: ${output?.name ?? 'none'}`}
          aria-expanded={choosing}
          onClick={() => setChoosing(!choosing)}
          className="mx-3.5 flex h-9 shrink-0 cursor-pointer items-center gap-[11px] rounded-[12px] border-0 bg-[#1A1A1E] pl-1 pr-3 text-left text-[12.5px] font-medium text-white/95"
        >
          <OutputIcon kind={output?.kind ?? 'speakers'} />
          <span className="min-w-0 flex-1 truncate">
            {choosing ? 'Sound output' : (output?.name ?? 'No output')}
          </span>
          <span className="control-caret flex text-white/70">
            <CaretRight size={13} weight="bold" className="rotate-90" aria-hidden="true" />
          </span>
        </button>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={choosing ? 'outputs' : 'apps'}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ duration: 0.2 }}
            style={{ padding: `0 14px ${PAD}px`, gap: GAP }}
            className="island-scroll flex min-h-0 flex-1 flex-col overflow-y-auto"
          >
            {choosing
              ? outputs.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={o.inUse}
                    onClick={() => choose(o)}
                    className="flex h-9 w-full shrink-0 cursor-pointer items-center gap-[11px] rounded-[12px] border-0 bg-transparent pl-1 pr-3 text-left text-[12.5px] font-medium text-white/95 hover:bg-white/[0.08]"
                  >
                    <OutputIcon kind={o.kind} />
                    <span className="min-w-0 flex-1 truncate">{o.name}</span>
                    {o.inUse && (
                      <Check size={14} weight="bold" className="control-in-use" aria-hidden="true" />
                    )}
                  </button>
                ))
              : apps.map((app) => <AppRow key={app.id} app={app} onChange={change} />)}
          </motion.div>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

function OutputIcon({ kind }: { kind: SoundOutput['kind'] }) {
  const Kind = OUTPUT_ICONS[kind];
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center text-white/90">
      <Kind size={18} weight="fill" aria-hidden="true" />
    </span>
  );
}

function AppRow({
  app,
  onChange,
}: {
  app: AppVolume;
  onChange: (app: AppVolume, volume: number) => void;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-[11px]">
      {app.iconDataUrl ? (
        <img
          src={app.iconDataUrl}
          alt=""
          draggable={false}
          className="h-7 w-7 shrink-0 object-contain select-none"
        />
      ) : (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-white/[0.12] text-white/90">
          {app.id === 'system-sounds' ? (
            <SpeakerHigh size={16} weight="fill" aria-hidden="true" />
          ) : (
            <AppWindow size={16} weight="fill" aria-hidden="true" />
          )}
        </span>
      )}
      <span className="w-[94px] shrink-0 truncate text-[12.5px] font-medium text-white/95">
        {app.name}
      </span>
      <FillSlider
        label={app.name}
        value={app.volume}
        onChange={(volume) => onChange(app, volume)}
        className="h-[30px] flex-1 rounded-[12px]"
      />
    </div>
  );
}
