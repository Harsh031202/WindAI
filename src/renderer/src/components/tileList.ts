import {
  AirplaneTilt,
  AppWindow,
  ArrowClockwise,
  BellSlash,
  Bluetooth,
  BluetoothSlash,
  Broadcast,
  Calculator,
  CalendarBlank,
  CircleHalf,
  ClosedCaptioning,
  CloudSun,
  Coffee,
  Desktop,
  Eyedropper,
  FolderSimple,
  Gauge,
  Keyboard,
  ListMagnifyingGlass,
  LockSimple,
  MagnifyingGlassPlus,
  Microphone,
  MicrophoneSlash,
  Monitor,
  MonitorArrowUp,
  Moon,
  MoonStars,
  MusicNotes,
  PlayPause,
  Power,
  Record,
  Scan,
  Screencast,
  SkipForward,
  Smiley,
  SpeakerHigh,
  SpeakerX,
  SquareHalfBottom,
  Sun,
  TextT,
  Timer,
  Trash,
  Waveform,
  WifiHigh,
  WifiSlash,
  type Icon,
} from '@phosphor-icons/react';
import { readTiles, type Grid, type Placed, type Size } from '@renderer/utils/tileGrid';
import type { BigTile, ControlState, MoreControl, TileAction } from '@shared/types';

export const GROUPS = ['Connect', 'Screen', 'Sound', 'Power', 'Tools', 'Big'] as const;

export interface TileInfo {
  name: string;
  group: (typeof GROUPS)[number];
  Icon: Icon;
  OffIcon?: Icon;
  /** Under the name where there is no state to show. */
  about: string;
  /** Sliders and big tiles have sizes of their own. */
  shape?: 'slider' | 'big';
  /** A switch of Windows. */
  kind?: MoreControl;
  on?: string;
  off?: string;
  /** Said when this PC cannot do it right now. */
  gone?: string;
  /** Something that happens once. */
  action?: TileAction;
  /** Only does it on a second click. */
  twice?: boolean;
}

export const TILES: Record<string, TileInfo> = {
  wifi: { name: 'Wi-Fi', group: 'Connect', Icon: WifiHigh, OffIcon: WifiSlash, about: 'Networks' },
  bluetooth: {
    name: 'Bluetooth',
    group: 'Connect',
    Icon: Bluetooth,
    OffIcon: BluetoothSlash,
    about: 'Devices',
  },
  airplane: { name: 'Airplane', group: 'Connect', Icon: AirplaneTilt, about: 'Off', kind: 'airplane' },
  cast: { name: 'Cast', group: 'Connect', Icon: Screencast, about: 'To a TV', action: 'cast' },
  project: { name: 'Project', group: 'Connect', Icon: Monitor, about: '2nd screen', action: 'project' },
  hotspot: {
    name: 'Hotspot',
    group: 'Connect',
    Icon: Broadcast,
    about: 'Off',
    kind: 'hotspot',
    gone: 'No internet',
  },
  nightLight: { name: 'Night light', group: 'Screen', Icon: MoonStars, about: 'Off', kind: 'nightLight' },
  darkMode: { name: 'Dark mode', group: 'Screen', Icon: CircleHalf, about: 'Off', kind: 'darkMode' },
  screenOff: {
    name: 'Screen off',
    group: 'Screen',
    Icon: MonitorArrowUp,
    about: 'Turn it dark',
    action: 'screenOff',
  },
  colour: { name: 'Colour', group: 'Screen', Icon: Eyedropper, about: 'Pick a colour', action: 'colour' },
  magnifier: {
    name: 'Magnifier',
    group: 'Screen',
    Icon: MagnifyingGlassPlus,
    about: 'Off',
    kind: 'magnifier',
  },
  hideTaskbar: {
    name: 'Hide taskbar',
    group: 'Screen',
    Icon: SquareHalfBottom,
    about: 'Off',
    kind: 'hideTaskbar',
  },
  desktop: { name: 'Desktop', group: 'Screen', Icon: Desktop, about: 'Show it', action: 'desktop' },
  mic: {
    name: 'Mic',
    group: 'Sound',
    Icon: Microphone,
    OffIcon: MicrophoneSlash,
    about: 'On or muted',
    kind: 'mic',
    off: 'Muted',
    gone: 'None found',
  },
  mute: { name: 'Mute', group: 'Sound', Icon: SpeakerX, about: 'Off', kind: 'mute', gone: 'No speakers' },
  play: { name: 'Play', group: 'Sound', Icon: PlayPause, about: 'Or pause' },
  nextSong: { name: 'Next song', group: 'Sound', Icon: SkipForward, about: 'Skip this one' },
  captions: { name: 'Captions', group: 'Sound', Icon: ClosedCaptioning, about: 'Off', kind: 'captions' },
  stayAwake: { name: 'Stay awake', group: 'Power', Icon: Coffee, about: 'Off', kind: 'stayAwake' },
  lock: { name: 'Lock', group: 'Power', Icon: LockSimple, about: 'Lock the PC', action: 'lock' },
  sleep: { name: 'Sleep', group: 'Power', Icon: Moon, about: 'Now', action: 'sleep' },
  restart: {
    name: 'Restart',
    group: 'Power',
    Icon: ArrowClockwise,
    about: 'Click twice',
    action: 'restart',
    twice: true,
  },
  shutDown: {
    name: 'Shut down',
    group: 'Power',
    Icon: Power,
    about: 'Click twice',
    action: 'shutDown',
    twice: true,
  },
  quiet: {
    name: 'Quiet',
    group: 'Tools',
    Icon: BellSlash,
    about: 'Off',
    kind: 'quiet',
    on: 'No pop-ups',
  },
  screenshot: { name: 'Screenshot', group: 'Tools', Icon: Scan, about: 'Pick an area', action: 'screenshot' },
  record: { name: 'Record', group: 'Tools', Icon: Record, about: 'Screen video', action: 'record' },
  copyText: { name: 'Copy text', group: 'Tools', Icon: TextT, about: 'From screen', action: 'copyText' },
  dictate: { name: 'Dictate', group: 'Tools', Icon: Waveform, about: 'Type by voice', action: 'dictate' },
  emoji: { name: 'Emoji', group: 'Tools', Icon: Smiley, about: 'And symbols', action: 'emoji' },
  keyboard: { name: 'Keyboard', group: 'Tools', Icon: Keyboard, about: 'On screen', kind: 'keyboard' },
  calculator: { name: 'Calculator', group: 'Tools', Icon: Calculator, about: 'Open', action: 'calculator' },
  taskManager: {
    name: 'Task Manager',
    group: 'Tools',
    Icon: ListMagnifyingGlass,
    about: 'Open',
    action: 'taskManager',
  },
  files: { name: 'Files', group: 'Tools', Icon: FolderSimple, about: 'Open', action: 'files' },
  emptyBin: {
    name: 'Empty bin',
    group: 'Tools',
    Icon: Trash,
    about: 'Click twice',
    kind: 'emptyBin',
    twice: true,
  },
  weather: { name: 'Weather', group: 'Big', Icon: CloudSun, about: 'In your city', shape: 'big' },
  calendar: { name: 'Calendar', group: 'Big', Icon: CalendarBlank, about: 'Next event', shape: 'big' },
  timer: { name: 'Focus timer', group: 'Big', Icon: Timer, about: 'Quiet time', shape: 'big' },
  stats: { name: 'PC status', group: 'Big', Icon: Gauge, about: 'CPU, memory', shape: 'big' },
  music: { name: 'Now playing', group: 'Big', Icon: MusicNotes, about: 'With buttons', shape: 'big' },
  brightness: { name: 'Brightness', group: 'Big', Icon: Sun, about: 'Slider', shape: 'slider' },
  sound: { name: 'Sound', group: 'Big', Icon: SpeakerHigh, about: 'Slider', shape: 'slider' },
};

/** Tiles that open an app of the user's choice are called this and the app's own name in Windows. */
export const APP = 'app:';
const ANY_APP: TileInfo = { name: 'Any app', group: 'Tools', Icon: AppWindow, about: 'You pick it' };

export const infoOf = (id: string): TileInfo | null =>
  id.startsWith(APP) ? ANY_APP : Object.hasOwn(TILES, id) ? TILES[id] : null;

// ---------- Sizes ----------

export const GAP = 8;
/** One cell, and how many are on a page. */
export const cellOf = (long: boolean) => (long ? { w: 100, h: 68 } : { w: 96, h: 48 });
export const gridOf = (long: boolean): Grid => (long ? { cols: 6, rows: 2 } : { cols: 4, rows: 4 });

export function boxOf({ col, row, w, h }: Pick<Placed, 'col' | 'row' | 'w' | 'h'>, long: boolean) {
  const cell = cellOf(long);
  return {
    left: col * (cell.w + GAP),
    top: row * (cell.h + GAP),
    width: w * (cell.w + GAP) - GAP,
    height: h * (cell.h + GAP) - GAP,
  };
}

/** A whole page. */
export const pageOf = (long: boolean) => {
  const { cols, rows } = gridOf(long);
  return boxOf({ col: 0, row: 0, w: cols, h: rows }, long);
};

/** Smallest first. */
export function sizesOf(id: string, long: boolean): readonly Size[] | null {
  const info = infoOf(id);
  if (!info) return null;
  if (info.shape === 'slider') return [[2, 1], [3, 1], [4, 1]];
  if (info.shape === 'big') return long ? [[1, 2], [2, 2]] : [[1, 2], [2, 2], [2, 4]];
  return [[1, 1], [2, 1], [1, 2]];
}

/** How much a big tile has room for: one cell wide, half as high as the page, or all of it. */
export type BigLook = 's' | 'm' | 'l';
export const bigLook = ({ w, h }: Pick<Placed, 'w' | 'h'>, long: boolean): BigLook =>
  w === 1 ? 's' : long || h === 4 ? 'l' : 'm';

/** The size a tile is added in. */
export function firstSize(id: string, long: boolean): Size {
  const shape = infoOf(id)?.shape;
  return shape === 'big' ? [2, 2] : shape === 'slider' || long ? [2, 1] : [1, 2];
}

// ---------- Layouts ----------

/** What stands in for a part this PC does not have. */
const INSTEAD: Partial<Record<keyof ControlState, string>> = {
  wifi: 'cast',
  bluetooth: 'mute',
  brightness: 'lock',
};

type Spot = [id: string, col: number, row: number, w: number, h: number];

export function firstTiles(long: boolean, bigTile: BigTile, state: ControlState | null): Placed[] {
  const have = (part: keyof ControlState) =>
    state && state[part] === null ? (INSTEAD[part] ?? part) : part;
  const pages: Spot[][] = long
    ? [
        [
          [have('wifi'), 0, 0, 1, 2],
          [have('bluetooth'), 1, 0, 1, 2],
          [have('brightness'), 2, 0, 2, 1],
          [state && state.volume === null ? 'files' : 'sound', 2, 1, 2, 1],
          [bigTile, 4, 0, 2, 2],
        ],
        [
          ['nightLight', 0, 0, 2, 1],
          ['darkMode', 2, 0, 2, 1],
          ['quiet', 4, 0, 1, 1],
          ['mic', 5, 0, 1, 1],
          ['stayAwake', 0, 1, 2, 1],
          ['hotspot', 2, 1, 2, 1],
          ['screenshot', 4, 1, 1, 1],
          ['record', 5, 1, 1, 1],
        ],
      ]
    : [
        [
          [have('wifi'), 0, 0, 1, 2],
          [have('bluetooth'), 1, 0, 1, 2],
          [have('brightness'), 0, 2, 2, 1],
          [state && state.volume === null ? 'files' : 'sound', 0, 3, 2, 1],
          [bigTile, 2, 0, 2, 4],
        ],
        [
          ['nightLight', 0, 0, 1, 2],
          ['darkMode', 1, 0, 1, 2],
          ['quiet', 2, 0, 1, 2],
          ['mic', 3, 0, 1, 2],
          ['stayAwake', 0, 2, 1, 2],
          ['hotspot', 1, 2, 1, 2],
          ['screenshot', 2, 2, 1, 2],
          ['record', 3, 2, 1, 2],
        ],
      ];
  return pages.flatMap((spots, page) =>
    spots.map(([id, col, row, w, h]) => ({ id, page, col, row, w, h })),
  );
}

/** The two shapes of the island are arranged apart. */
const keyOf = (long: boolean) => `windai.controlTiles.${long ? 'length' : 'height'}`;

/** Null while the user has not changed anything. */
export const savedTiles = (long: boolean): Placed[] | null =>
  readTiles(localStorage.getItem(keyOf(long)), gridOf(long), (id) => sizesOf(id, long));

export function saveTiles(long: boolean, tiles: Placed[] | null): void {
  if (tiles) localStorage.setItem(keyOf(long), JSON.stringify(tiles));
  else localStorage.removeItem(keyOf(long));
}
