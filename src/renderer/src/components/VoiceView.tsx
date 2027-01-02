import { motion, useTransform, type MotionValue } from 'motion/react';
import {
  AppWindow,
  ArrowsOut,
  BatteryHigh,
  Bluetooth,
  BookmarkSimple,
  CalendarBlank,
  CheckCircle,
  ClockCounterClockwise,
  Clock,
  ClosedCaptioning,
  CloudRain,
  CloudSun,
  CursorClick,
  DownloadSimple,
  FastForward,
  Folder,
  GearSix,
  Keyboard,
  ListNumbers,
  Lock,
  MagnifyingGlass,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Microphone,
  MicrophoneSlash,
  Moon,
  MouseScroll,
  MusicNote,
  Pause,
  Play,
  Power,
  Printer,
  Question,
  Rewind,
  Scissors,
  SkipBack,
  SkipForward,
  SpeakerHigh,
  SpeakerSlash,
  Sun,
  Tabs,
  Timer,
  WarningCircle,
  WifiHigh,
  type Icon,
} from '@phosphor-icons/react';
import type { VoiceShown } from '@shared/types';

const ICONS: Record<string, Icon> = {
  app: AppWindow,
  folder: Folder,
  play: Play,
  pause: Pause,
  next: SkipForward,
  previous: SkipBack,
  volume: SpeakerHigh,
  mute: SpeakerSlash,
  sun: Sun,
  wifi: WifiHigh,
  bluetooth: Bluetooth,
  scroll: MouseScroll,
  tab: Tabs,
  window: AppWindow,
  camera: Scissors,
  lock: Lock,
  search: MagnifyingGlass,
  click: CursorClick,
  keyboard: Keyboard,
  numbers: ListNumbers,
  ask: Question,
  microphone: MicrophoneSlash,
  download: DownloadSimple,
  ahead: FastForward,
  back: Rewind,
  battery: BatteryHigh,
  bookmark: BookmarkSimple,
  calendar: CalendarBlank,
  captions: ClosedCaptioning,
  clock: Clock,
  expand: ArrowsOut,
  history: ClockCounterClockwise,
  'microphone-on': Microphone,
  moon: Moon,
  music: MusicNote,
  power: Power,
  print: Printer,
  rain: CloudRain,
  settings: GearSix,
  task: CheckCircle,
  timer: Timer,
  weather: CloudSun,
  'zoom-in': MagnifyingGlassPlus,
  'zoom-out': MagnifyingGlassMinus,
};

export function voiceSize({ kind, text = '', value = '' }: VoiceShown): { w: number; h: number } {
  if (kind === 'listening' || kind === 'working') return { w: 268, h: 58 };
  if (kind === 'answer') {
    const longest = Math.max(text.length * 6.2, value.length * 7.4);
    // About 60 letters fit in one line.
    return { w: Math.min(460, Math.max(200, Math.round(longest + 48))), h: value.length > 58 ? 80 : 60 };
  }
  const letters = text.length + value.length;
  return { w: Math.min(460, Math.max(172, Math.round(letters * 7.2 + 72))), h: 42 };
}

interface VoiceViewProps {
  shown: VoiceShown;
  loud: MotionValue<number>;
  /** The glass shows the coloured wave, so no words are needed. */
  wave: boolean;
  /** Set when a click leads somewhere. */
  onClick?: () => void;
}

export function VoiceView({ shown, loud, wave, onClick }: VoiceViewProps) {
  const scale = useTransform(loud, [0, 1], [1, 1.16]);
  const { kind, icon, text, value } = shown;
  if (kind === 'listening') {
    return (
      <div role="status" className="flex items-center justify-center text-white">
        <motion.span style={{ scale }} className="flex">
          <Microphone size={18} weight="fill" aria-hidden="true" />
        </motion.span>
        <span className="sr-only">Listening</span>
      </div>
    );
  }
  if (kind === 'working') {
    return (
      <div role="status" className="flex items-center justify-center text-[13px] font-semibold text-white/72">
        <span className={wave ? 'sr-only' : undefined}>Working…</span>
      </div>
    );
  }
  if (kind === 'answer') {
    return (
      <div role="status" className="flex w-full flex-col items-center justify-center gap-0.5 px-5 text-center text-white">
        <span className="max-w-full truncate text-[11px] font-medium text-white/60">{text}</span>
        <span className="line-clamp-2 text-[14px] leading-[18px] font-semibold text-balance text-white/95">{value}</span>
      </div>
    );
  }
  const Sign = ICONS[icon ?? ''] ?? WarningCircle;
  const line = (
    <>
      {kind !== 'unsure' && <Sign size={15} weight="fill" className="shrink-0" aria-hidden="true" />}
      <span className={`truncate ${kind === 'unsure' ? 'text-white/72' : ''}`}>
        {kind === 'unsure' ? `“${text}”` : text}
        {value && kind !== 'ask' && <b className="font-bold"> {value}</b>}
      </span>
      {/* What to answer has to stay, however long the question is. */}
      {value && kind === 'ask' && <b className="shrink-0 font-bold">{value}</b>}
    </>
  );
  const look = 'flex h-[42px] w-full items-center justify-center gap-2 px-4 text-[13px] font-semibold text-white/95';
  return onClick ? (
    <button type="button" onClick={onClick} className={`${look} cursor-pointer border-0 bg-transparent`}>
      {line}
    </button>
  ) : (
    <div role="status" className={look}>
      {line}
    </div>
  );
}
