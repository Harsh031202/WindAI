import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type WheelEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  Bluetooth,
  CaretLeft,
  CaretRight,
  Check,
  DeviceMobile,
  Faders,
  Headphones,
  Laptop,
  LockSimple,
  MagnifyingGlass,
  Minus,
  MouseScroll,
  PencilSimple,
  Plus,
  SpeakerHigh,
  SpeakerLow,
  SpeakerNone,
  SpeakerX,
  Sun,
  Television,
  WifiHigh,
  WifiLow,
  WifiMedium,
  WifiNone,
  X,
  type Icon,
} from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'motion/react';
import { newestOnly } from '@renderer/utils/newestOnly';
import { trial } from '@renderer/utils/page';
import { overlap, type Placed } from '@renderer/utils/tileGrid';
import type {
  AppSettings,
  BluetoothItem,
  ControlState,
  MediaCommand,
  WifiNetwork,
  WifiNetworks,
} from '@shared/types';
import {
  answerBluetooth,
  connectBluetooth,
  connectWifi,
  disconnectBluetooth,
  getControlState,
  getWifiNetworks,
  onBluetoothCode,
  onBluetoothDevices,
  openWindowsWifi,
  setBrightness,
  setRadio,
  setVolume,
  watchBluetooth,
} from '../../tauriBridge';
import { AddTiles } from './AddTiles';
import { CardButton, ControlCard, type CardStep, type Rect } from './ControlCard';
import { ControlTile, type TileLook } from './ControlTile';
import { FillSlider } from './FillSlider';
import { FocusTile } from './FocusTile';
import { CalendarTile } from './CalendarTile';
import { MusicTile } from './MusicTile';
import { SmallTile } from './SmallTile';
import { StatsTile } from './StatsTile';
import { bigLook, boxOf, gridOf, infoOf } from './tileList';
import { TopButton, useEscape } from './TileParts';
import { useMoreControls } from './useMoreControls';
import { useTileLayout } from './useTileLayout';
import { readSound } from './VolumeMixer';
import { WeatherTile } from './WeatherTile';

interface ControlPanelProps {
  active: boolean;
  settings: AppSettings;
  mixerOpen: boolean;
  onMixerOpen: (open: boolean) => void;
  /** While brightness slides the island steps aside, so the screen itself can be judged. */
  onDim: (dim: boolean) => void;
  /** The panel uses the island's header too: for a network or device, or while it is edited. */
  onCard: (open: boolean) => void;
  onInputFocusChange: (focused: boolean) => void;
  onMediaCommand: (command: MediaCommand) => void;
}

type Radio = 'wifi' | 'bluetooth';

/** The network or device that grew out of its row. */
interface Card {
  radio: Radio;
  id: string;
  name: string;
  icon: ReactNode;
  row: Rect;
  tile: Rect;
  step: CardStep;
  leaving: 'row' | 'tile' | null;
}

/** For this long after a change made here, Windows may still report the old value. */
const SETTLE_MS = 1000;
const DIM_TAIL_MS = 550;
const DONE_MS = 1300;
const PROBLEM_MS = 4000;

/** How often the second page has shown itself. It stops as soon as that page was opened once. */
const PEEKS_STORAGE_KEY = 'windai.controlPeeks';
const PEEKS = 3;
const PEEK_AFTER_MS = 900;
const PEEK_MS = 2600;
/** The next page is the page's width and this far away, as wide as the island's edge. */
const APART = 12;
/** One turn of the wheel sends many events, but turns one page. */
const WHEEL_MS = 450;

const WIFI_ICONS = [WifiNone, WifiLow, WifiMedium, WifiHigh];
const DEVICE_ICONS: Record<BluetoothItem['kind'], Icon> = {
  audio: Headphones,
  phone: DeviceMobile,
  computer: Laptop,
  tv: Television,
  other: Bluetooth,
};

// Kept while the island is closed, so it never opens empty.
let lastState: ControlState | null = null;
let changedAt = -SETTLE_MS;

/** A fresh look at everything, unless something was just changed here. */
export async function readControls(): Promise<ControlState | null> {
  const began = performance.now();
  const next = await getControlState().catch(() => null);
  if (next && began > changedAt + SETTLE_MS) lastState = next;
  return lastState;
}

const sendBrightness = newestOnly(setBrightness);
const sendVolume = newestOnly(setVolume);
const switchRadio = (radio: Radio) =>
  newestOnly(async (on: boolean) => {
    changedAt = Infinity; // until Windows is done switching
    await setRadio(radio, on).catch(() => {});
    changedAt = performance.now();
  });
const sendRadio = { wifi: switchRadio('wifi'), bluetooth: switchRadio('bluetooth') };
/** Ends once the radio last switched here is really on or off. */
let radioSwitched = Promise.resolve();

/** The press effect only shrinks things around their middle, so it is left out. */
function rectIn(panel: HTMLElement, el: HTMLElement): Rect {
  const from = panel.getBoundingClientRect();
  const now = el.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = el;
  const size = trial.get();
  return {
    left: (now.left + now.width / 2 - from.left) / size - width / 2,
    top: (now.top + now.height / 2 - from.top) / size - height / 2,
    width,
    height,
  };
}

export function ControlPanel({
  active,
  settings,
  mixerOpen,
  onMixerOpen,
  onDim,
  onCard,
  onInputFocusChange,
  onMediaCommand,
}: ControlPanelProps) {
  const [state, setState] = useState(lastState);
  const [list, setList] = useState<Radio | null>(null);
  /** The same, but it stays drawn while it fades out. */
  const [drawn, setDrawn] = useState<Radio>('wifi');
  if (list && list !== drawn) setDrawn(list);
  const [networks, setNetworks] = useState<WifiNetworks | null>(null);
  const [devices, setDevices] = useState<BluetoothItem[]>([]);
  const [searching, setSearching] = useState<Radio | null>(null);
  /** The row Windows is busy with. */
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tileRefs = {
    wifi: useRef<HTMLDivElement | null>(null),
    bluetooth: useRef<HTMLDivElement | null>(null),
  };
  /** The weather or the calendar over the whole page. */
  const [wide, setWide] = useState<string | null>(null);
  const long = settings.islandShape === 'length';
  const layout = useTileLayout(long, settings.bigTile, state, active);
  const { tiles, shown, page, pages, size, hold, note } = layout;
  /** Beside using it: changing the tiles, and picking a new one or an app for one. */
  const [mode, setMode] = useState<'use' | 'edit' | 'add' | 'apps'>('use');
  const [find, setFind] = useState('');
  const [peek, setPeek] = useState(false);
  const openWide = (next: string | null) => {
    setWide(next);
    if (next) onMixerOpen(false);
  };
  /** Raised by every attempt to connect and by leaving it, so a late answer is ignored. */
  const attempt = useRef(0);

  const read = useCallback(async () => setState(await readControls()), []);
  useEffect(() => {
    if (!active) return;
    void read();
    void readSound();
    const timer = setInterval(() => void read(), 1000);
    return () => clearInterval(timer);
  }, [active, read]);

  const patch = (change: Partial<ControlState>) => {
    changedAt = Math.max(changedAt, performance.now());
    if (lastState) lastState = { ...lastState, ...change };
    setState(lastState);
  };

  const toggle = (radio: Radio) => {
    const on = !state?.[radio]?.on;
    patch({ [radio]: { on, name: null } });
    radioSwitched = sendRadio[radio](on);
  };

  // ---------- Lists ----------

  const wifiOn = state?.wifi?.on;
  const bluetoothOn = state?.bluetooth?.on;

  const loadNetworks = useCallback(async (search: boolean) => {
    setSearching('wifi');
    await radioSwitched;
    setNetworks(
      await getWifiNetworks(search).catch(() => ({ source: 'saved' as const, networks: [] })),
    );
    setSearching((now) => (now === 'wifi' ? null : now));
  }, []);

  const wasOff = useRef(false);
  useEffect(() => {
    if (wifiOn === false) wasOff.current = true;
    if (!active || list !== 'wifi' || !wifiOn) return;
    void loadNetworks(wasOff.current); // just switched on: Windows has to look around first
    wasOff.current = false;
  }, [active, list, loadNetworks, wifiOn]);

  useEffect(() => {
    if (!active || list !== 'bluetooth' || !bluetoothOn) return;
    let open = true;
    setSearching('bluetooth');
    void radioSwitched.then(() => open && watchBluetooth(true));
    return () => {
      open = false;
      watchBluetooth(false);
    };
  }, [active, bluetoothOn, list]);

  useEffect(
    () =>
      onBluetoothDevices((around) => {
        setSearching((now) => (around.searching ? 'bluetooth' : now === 'bluetooth' ? null : now));
        // A new search finds the devices one by one: keep the known ones until it is over.
        setDevices((known) => {
          if (!around.searching) return around.devices;
          const found = new Map(around.devices.map((d) => [d.id, d]));
          const kept = known
            // An extra signal of a device that has shown up itself by now.
            .filter(
              (d) => found.has(d.id) || !around.devices.some((n) => d.name.startsWith(n.name)),
            )
            .map((d) => found.get(d.id) ?? d);
          const added = around.devices.filter((d) => !known.some((k) => k.id === d.id));
          const rank = (d: BluetoothItem) => (d.connected ? 0 : d.paired ? 1 : 2);
          return [...kept, ...added].sort((a, b) => rank(a) - rank(b));
        });
      }),
    [],
  );

  useEffect(() => {
    if (!problem) return;
    const timer = setTimeout(() => setProblem(null), PROBLEM_MS);
    return () => clearTimeout(timer);
  }, [problem]);

  const show = (next: Radio | null) => {
    attempt.current += 1;
    setProblem(null);
    setList(next);
    if (next) onMixerOpen(false);
  };

  // Another tab was picked or the island closed: start from the beginning the next time.
  useEffect(() => {
    if (!active) return;
    return () => {
      attempt.current += 1;
      answerBluetooth(false);
      setList(null);
      setCard(null);
      setWide(null);
      setMode('use');
    };
  }, [active]);

  // ---------- Connecting ----------

  const filled = card !== null && !card.leaving;
  const adding = mode === 'add' || mode === 'apps';
  const ownHeader = filled || mode !== 'use';
  useEffect(() => onCard(ownHeader), [ownHeader, onCard]);

  // ---------- Pages ----------

  const goTo = (next: number) => {
    setPeek(false);
    if (next === page || next < 0 || next >= pages) return;
    layout.setPage(next);
    localStorage.setItem(PEEKS_STORAGE_KEY, String(PEEKS));
    if (list) show(null);
    openWide(null);
    onMixerOpen(false);
  };

  const turnedAt = useRef(0);
  const onWheel = (e: WheelEvent) => {
    const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (filled || list || wide || adding || hold || Math.abs(by) < 4) return;
    if (performance.now() - turnedAt.current < WHEEL_MS) return;
    turnedAt.current = performance.now();
    goTo(page + Math.sign(by));
  };

  const inUse = useRef(false);
  inUse.current =
    pages < 2 || page > 0 || filled || list !== null || wide !== null || mixerOpen || mode !== 'use';
  useEffect(() => {
    if (!active) return;
    const start = setTimeout(() => {
      const before = Number(localStorage.getItem(PEEKS_STORAGE_KEY));
      if (inUse.current || before >= PEEKS) return;
      localStorage.setItem(PEEKS_STORAGE_KEY, String(before + 1));
      setPeek(true);
    }, PEEK_AFTER_MS);
    const end = setTimeout(() => setPeek(false), PEEK_AFTER_MS + PEEK_MS);
    return () => {
      clearTimeout(start);
      clearTimeout(end);
      setPeek(false);
    };
  }, [active]);

  // ---------- Editing ----------

  const edit = () => {
    setPeek(false);
    if (list) show(null);
    openWide(null);
    onMixerOpen(false);
    setMode('edit');
  };
  const leave = () => {
    layout.clearNote();
    setFind('');
    onInputFocusChange(false); // the search goes away without a blur
    setMode(mode === 'apps' ? 'add' : mode === 'add' ? 'edit' : 'use');
  };
  useEscape(mode !== 'use', leave);

  /** The switches in sight, which have to be asked for their state. */
  const kinds = tiles
    .filter((tile) => tile.page === page || (peek && tile.page === page + 1))
    .flatMap((tile) => infoOf(tile.id)?.kind ?? []);
  const [switches, toggleSwitch] = useMoreControls(kinds, active);

  const setStep = (step: CardStep) => setCard((c) => c && { ...c, step });

  useEffect(
    () =>
      onBluetoothCode(({ code, compare }) =>
        setCard((c) => (c && !c.leaving ? { ...c, step: { kind: 'code', code, compare } } : c)),
      ),
    [],
  );

  const grow = (
    what: Pick<Card, 'radio' | 'id' | 'name' | 'icon'>,
    row: HTMLElement,
    step: CardStep,
  ) => {
    const panel = panelRef.current;
    const tile = tileRefs[what.radio].current;
    if (!panel || !tile) return;
    onMixerOpen(false);
    setCard({ ...what, row: rectIn(panel, row), tile: rectIn(panel, tile), step, leaving: null });
  };

  const finish = async (text: string) => {
    const me = attempt.current;
    setStep({ kind: 'done', text });
    void read();
    await new Promise((resolve) => setTimeout(resolve, DONE_MS));
    if (me !== attempt.current) return;
    setList(null);
    setCard((c) => c && { ...c, leaving: 'tile' });
  };

  const back = () => {
    attempt.current += 1;
    if (card?.radio === 'bluetooth') {
      answerBluetooth(false);
      watchBluetooth(true); // connecting had ended the search
    }
    setCard((c) => c && { ...c, leaving: 'row' });
  };

  const gone = useCallback(() => setCard(null), []);

  const askPassword = (network: WifiNetwork, wrong: boolean): CardStep => ({
    kind: 'password',
    wrong,
    send: (password) => void joinWifi(network, password),
  });

  const joinWifi = async (network: WifiNetwork, password: string | null) => {
    const me = ++attempt.current;
    setStep({ kind: 'busy', text: 'Connecting…' });
    const result = await connectWifi(network.name, password).catch(() => 'failed' as const);
    if (me !== attempt.current) return;
    if (result === 'connected') {
      void finish('Connected');
    } else if (result === 'password') {
      setStep(askPassword(network, true));
    } else {
      setStep({
        kind: 'failed',
        text: 'Could not connect. Is it still in range?',
        retry: () => void joinWifi(network, password),
      });
    }
  };

  const pickNetwork = async (network: WifiNetwork, row: HTMLElement) => {
    if (busyRow || network.name === state?.wifi?.name) return;
    const what = {
      radio: 'wifi' as const,
      id: network.name,
      name: network.name,
      icon: <WifiIcon bars={network.bars} />,
    };
    if (network.saved) {
      const me = ++attempt.current;
      setBusyRow(network.name);
      const result = await connectWifi(network.name, null).catch(() => 'failed' as const);
      await read();
      setBusyRow(null);
      if (me !== attempt.current) return;
      if (result === 'password') grow(what, row, askPassword(network, false));
      else if (result === 'failed') setProblem('Could not connect');
    } else if (network.secured) {
      grow(what, row, askPassword(network, false));
    } else {
      grow(what, row, { kind: 'busy', text: '' });
      void joinWifi(network, null);
    }
  };

  const joinDevice = async (device: BluetoothItem) => {
    const me = ++attempt.current;
    const text = !device.paired
      ? 'Pairing…'
      : device.kind === 'audio'
        ? 'Connecting…'
        : 'Switch it on. It connects by itself.';
    setStep({ kind: 'busy', text });
    const result = await connectBluetooth(device.id).catch(() => 'failed' as const);
    if (me !== attempt.current) return;
    if (result === 'failed') {
      setStep({
        kind: 'failed',
        text: 'Could not connect. Is it switched on and close by?',
        retry: () => void joinDevice(device),
      });
    } else {
      void finish(result === 'connected' ? 'Connected' : 'Paired');
    }
  };

  const pickDevice = async (device: BluetoothItem, row: HTMLElement) => {
    if (busyRow) return;
    if (!device.connected) {
      const { id, name, kind } = device;
      const what = { radio: 'bluetooth' as const, id, name, icon: <DeviceIcon kind={kind} /> };
      grow(what, row, { kind: 'busy', text: '' });
      void joinDevice(device);
    } else if (device.kind === 'audio') {
      // Only sound devices can be let go from this side.
      setBusyRow(device.id);
      const done = await disconnectBluetooth(device.id).catch(() => false);
      setBusyRow(null);
      if (!done) setProblem('Could not disconnect');
    }
  };

  // ---------- Brightness ----------

  const sunRef = useRef<HTMLDivElement | null>(null);
  const held = useRef(false);
  const undim = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Where the slider stays while the island around it is faded out. */
  const [aside, setAside] = useState<DOMRect | null>(null);

  const stepAside = () => {
    clearTimeout(undim.current);
    if (!aside && sunRef.current) {
      setAside(sunRef.current.getBoundingClientRect());
      onDim(true);
    }
    if (!held.current) {
      undim.current = setTimeout(() => {
        setAside(null);
        onDim(false);
      }, DIM_TAIL_MS);
    }
  };
  const release = useRef(stepAside);
  release.current = stepAside;
  useEffect(() => {
    const letGo = () => {
      if (!held.current) return;
      held.current = false;
      release.current();
    };
    // Without a button down it was let go somewhere we could not see.
    const move = (e: PointerEvent) => e.buttons === 0 && letGo();
    window.addEventListener('pointerup', letGo);
    window.addEventListener('pointercancel', letGo);
    window.addEventListener('pointermove', move);
    return () => {
      window.removeEventListener('pointerup', letGo);
      window.removeEventListener('pointercancel', letGo);
      window.removeEventListener('pointermove', move);
      clearTimeout(undim.current);
      onDim(false);
    };
  }, [onDim]);

  const brightness = state?.brightness ?? null;
  const volume = state?.volume ?? null;
  const sun = (
    <Sun size={26} weight="fill" className="control-sun absolute left-3.5 top-1/2 -mt-[13px]" />
  );

  // ---------- Drawing ----------

  const deviceRow = (device: BluetoothItem) => (
    <Row
      key={device.id}
      name={device.name}
      icon={<DeviceIcon kind={device.kind} />}
      inUse={device.connected}
      busy={busyRow === device.id}
      locked={false}
      hidden={card?.id === device.id}
      onPick={(row) => void pickDevice(device, row)}
    />
  );

  // The list covers the two columns on the side its tile is not on.
  const { cols, rows } = gridOf(long);
  const owner = tiles.find((tile) => tile.id === drawn);
  const listLeft = Boolean(owner && owner.col >= 2 && owner.col + owner.w > cols - 2);
  const listAt = { id: '', page, col: listLeft ? 0 : cols - 2, row: 0, w: 2, h: rows };
  const makesRoom = (tile: Placed) =>
    tile.page === page && (wide ? tile.id !== wide : list !== null && overlap(tile, listAt));

  const radioTile = (radio: Radio, look: TileLook) => {
    const { name, Icon: OnIcon, OffIcon = OnIcon } = infoOf(radio)!;
    const now = state?.[radio];
    const status = now
      ? now.on
        ? (now.name ?? (radio === 'wifi' ? 'Not connected' : 'On'))
        : 'Off'
      : state
        ? 'Not available'
        : ' ';
    return (
      <ControlTile
        look={look}
        name={name}
        on={now?.on ?? false}
        status={status}
        disabled={!now}
        OnIcon={OnIcon}
        OffIcon={OffIcon}
        listOpen={list === radio}
        onClick={() => toggle(radio)}
        onList={now ? () => show(list === radio ? null : radio) : undefined}
      />
    );
  };

  const brightnessTile = (
    <div
      ref={sunRef}
      onPointerDown={() => {
        if (brightness === null) return;
        held.current = true;
        stepAside();
      }}
      className={`h-full ${brightness === null ? 'opacity-45' : ''}`}
      title={brightness === null && state ? 'Brightness: not available' : undefined}
    >
      <FillSlider
        label="Brightness"
        value={brightness ?? 0}
        onChange={
          brightness === null
            ? undefined
            : (value) => {
                patch({ brightness: value });
                sendBrightness(value);
                stepAside();
              }
        }
        className="h-full rounded-[20px]"
      >
        {sun}
      </FillSlider>
    </div>
  );

  const soundTile = (
    <div
      className={`h-full ${volume === null ? 'opacity-45' : ''}`}
      title={volume === null && state ? 'Sound: no speakers' : undefined}
    >
      <FillSlider
        label="Sound"
        value={volume ?? 0}
        onChange={
          volume === null
            ? undefined
            : (value) => {
                patch({ volume: value });
                sendVolume(value);
              }
        }
        className="h-full rounded-[20px]"
      >
        <SpeakerIcon volume={volume ?? 0} className="absolute left-3.5 top-1/2 -mt-[13px]" />
        <Faders size={20} weight="fill" className="absolute right-[15px] top-1/2 -mt-2.5" />
      </FillSlider>
      <button
        type="button"
        aria-label="Sound output and app volumes"
        title="Sound output and app volumes"
        aria-expanded={mixerOpen}
        onClick={() => onMixerOpen(!mixerOpen)}
        className={`absolute right-[5px] top-1/2 -mt-5 h-10 w-10 cursor-pointer rounded-full border-0 hover:bg-[#80808657] ${
          mixerOpen ? 'bg-[#80808657]' : 'bg-transparent'
        }`}
      />
    </div>
  );

  const face = (tile: Placed) => {
    const info = infoOf(tile.id);
    if (!info) return null;
    const look = tile.w > 1 ? 'bar' : tile.h > 1 ? 'square' : 'mini';
    if (tile.id === 'wifi' || tile.id === 'bluetooth') return radioTile(tile.id, look);
    if (tile.id === 'brightness') return brightnessTile;
    if (tile.id === 'sound') return soundTile;
    if (info.shape !== 'big') {
      return (
        <SmallTile
          id={tile.id}
          name={tile.name}
          info={info}
          look={look}
          now={info.kind && switches[info.kind]}
          onToggle={toggleSwitch}
          onMediaCommand={onMediaCommand}
        />
      );
    }
    const { width, height } = boxOf(tile, long);
    const opens = {
      active,
      settings,
      look: bigLook(tile, long),
      // It opens away from the edges it touches, so what it showed stays where it was.
      place: {
        width,
        height,
        [tile.col + tile.w === cols ? 'right' : 'left']: 0,
        [tile.row + tile.h === rows && tile.row > 0 ? 'bottom' : 'top']: 0,
      } as CSSProperties,
      wide: wide === tile.id,
      onWide: (next: boolean) => openWide(next ? tile.id : null),
      onInputFocusChange,
    };
    return (
      <div className="big-tile absolute inset-0 overflow-hidden rounded-[20px] bg-[#1A1A1E]">
        {tile.id === 'weather' ? (
          <WeatherTile {...opens} />
        ) : tile.id === 'calendar' ? (
          <CalendarTile {...opens} />
        ) : tile.id === 'timer' ? (
          <FocusTile look={opens.look} />
        ) : tile.id === 'stats' ? (
          <StatsTile active={active && tile.page === page} look={opens.look} />
        ) : (
          <MusicTile look={opens.look} onCommand={onMediaCommand} />
        )}
      </div>
    );
  };

  /** Where a box is on the long strip of all pages. */
  const onStrip = (tile: Placed) => {
    const box = boxOf(tile, long);
    return { ...box, left: box.left + tile.page * (size.width + APART) };
  };

  const spot = (tile: Placed) => {
    const mine = hold?.id === tile.id ? hold : null;
    const lifted = mine?.kind === 'move';
    const name = tile.name ?? infoOf(tile.id)?.name;
    let at = onStrip(wide === tile.id ? { ...tile, col: 0, row: 0, w: cols, h: rows } : tile);
    if (lifted) {
      const from = onStrip({ ...tiles.find((one) => one.id === tile.id)!, page });
      at = { ...from, left: from.left + mine.dx, top: from.top + mine.dy };
    }
    return (
      <div
        key={tile.id}
        className="control-spot"
        data-tile={tile.id}
        data-held={lifted || undefined}
        data-sizing={mine?.kind === 'size' || undefined}
        data-wide={wide === tile.id || undefined}
        inert={tile.page !== page && !lifted}
        style={at}
      >
        <div
          ref={tile.id === 'wifi' || tile.id === 'bluetooth' ? tileRefs[tile.id] : undefined}
          className="control-part absolute inset-0"
          data-gone={makesRoom(tile) || undefined}
          inert={makesRoom(tile) || mode !== 'use'}
        >
          {face(tile)}
        </div>
        {mode === 'edit' && tile.page === page && !lifted && (
          <>
            <div
              role="button"
              tabIndex={0}
              aria-label={`${name}. The arrow keys move it, with Shift they resize it, Delete removes it`}
              onPointerDown={layout.grab('move', tile.id)}
              onKeyDown={layout.onKeyDown(tile)}
              className="control-hold"
            />
            <button
              type="button"
              aria-label={`Remove ${name}`}
              title="Remove"
              onClick={() => layout.remove(tile)}
              className="control-mark absolute -left-[5px] -top-[5px] flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F6F6F7] p-0 text-[#17171B] shadow-[0_0_0_2.5px_#000] after:absolute after:-inset-1.5 hover:bg-[#FF453A] hover:text-white"
            >
              <Minus size={12} weight="bold" aria-hidden="true" />
            </button>
            <span
              title="Drag to resize"
              onPointerDown={layout.grab('size', tile.id)}
              className="control-mark absolute -bottom-[3px] -right-[3px] cursor-nwse-resize touch-none pl-2 pt-2"
            >
              <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" className="block">
                {[
                  { color: '#000', width: 8 },
                  { color: mine ? '#4C9BFF' : '#F6F6F7', width: 3.5 },
                ].map(({ color, width }) => (
                  <path
                    key={color}
                    d="M18.5 4.5v1.5a12.5 12.5 0 0 1-12.5 12.5h-1.5"
                    fill="none"
                    stroke={color}
                    strokeWidth={width}
                    strokeLinecap="round"
                  />
                ))}
              </svg>
            </span>
          </>
        )}
      </div>
    );
  };

  const slot = hold?.kind === 'move' && shown.find((tile) => tile.id === hold.id);

  return (
    <div
      ref={panelRef}
      onWheel={onWheel}
      onPointerDownCapture={() => setPeek(false)}
      // The dots take the last 20px (PAGER_HEIGHT) and the island's own edge below.
      className="relative h-[calc(100%-20px)]"
    >
      <div
        ref={layout.pageRef}
        style={size}
        // A tile in the user's hand passes over the dots.
        className={`control-part relative ${card ? 'control-under' : hold ? 'z-10' : ''}`}
        data-gone={filled || adding || undefined}
        inert={filled || adding}
      >
        <div
          className="control-pages absolute inset-0"
          data-page={peek ? 'peek' : page}
          style={{ translate: `${-page * (size.width + APART) - (peek ? (long ? 162 : 104) : 0)}px` }}
        >
          {slot && <div aria-hidden="true" className="control-spot control-slot" style={onStrip(slot)} />}
          {/* Always in the same order, as one that moves in the page would slip out of the hand. */}
          {[...shown].sort((a, b) => (a.id < b.id ? -1 : 1)).map(spot)}
        </div>
        {tiles.length === 0 && (
          <p className="absolute inset-0 m-0 flex items-center justify-center text-[12.5px] font-medium text-white/60">
            {mode === 'edit' ? 'Nothing here. Add a tile to start.' : 'Nothing here. Add tiles with the pencil.'}
          </p>
        )}
        <div
          className="control-part absolute flex flex-col"
          style={boxOf(listAt, long)}
          data-gone={list === null || undefined}
          inert={list === null}
        >
          {drawn === 'wifi' ? (
            <List
              title={networks?.source === 'saved' ? 'Saved networks' : 'Networks'}
              problem={problem}
              off={!wifiOn && 'Turn on Wi-Fi to see networks.'}
              searching={searching === 'wifi'}
              onSearch={() => void loadNetworks(true)}
              onClose={owner && overlap(owner, listAt) ? () => show(null) : undefined}
              empty={!networks?.networks.length && 'No networks found.'}
              foot={
                networks?.source === 'saved' && (
                  <CardButton onClick={openWindowsWifi}>Show Windows’ list</CardButton>
                )
              }
            >
              {networks?.networks.map((network) => (
                <Row
                  key={network.name}
                  name={network.name}
                  icon={<WifiIcon bars={network.bars} />}
                  inUse={network.name === state?.wifi?.name}
                  busy={busyRow === network.name}
                  locked={network.secured && !network.saved}
                  hidden={card?.id === network.name}
                  onPick={(row) => void pickNetwork(network, row)}
                />
              ))}
            </List>
          ) : (
            <List
              title={devices.some((d) => d.paired) ? 'Paired devices' : 'Available devices'}
              problem={problem}
              off={!bluetoothOn && 'Turn on Bluetooth to see devices.'}
              searching={searching === 'bluetooth'}
              onSearch={() => {
                setSearching('bluetooth');
                watchBluetooth(true);
              }}
              onClose={owner && overlap(owner, listAt) ? () => show(null) : undefined}
              empty={!devices.length && 'No devices found. Put yours in pairing mode.'}
            >
              {devices.filter((d) => d.paired).map(deviceRow)}
              {devices.some((d) => d.paired) && (
                <p className="m-0 px-2.5 pb-1 pt-3 text-[11.5px] font-medium text-white/55">
                  Available devices
                </p>
              )}
              {devices.filter((d) => !d.paired).map(deviceRow)}
              {devices.every((d) => d.paired) && (
                <p className="m-0 px-2.5 py-1.5 text-[12px] font-medium leading-[1.4] text-white/60">
                  {searching === 'bluetooth'
                    ? 'Searching…'
                    : 'None found. Put yours in pairing mode.'}
                </p>
              )}
            </List>
          )}
        </div>
      </div>

      {mode !== 'use' && (
        <div className="tile-editing absolute -top-11 inset-x-0.5 flex h-[34px] items-center gap-1.5 text-white/95">
          <span role="status" className="flex min-w-0 flex-1 items-center gap-2 pl-0.5 text-[14px] font-semibold tracking-[-0.01em]">
            <span className="truncate">
              {note?.text ?? (mode === 'edit' ? 'Edit controls' : mode === 'add' ? 'Add a tile' : 'Pick an app')}
            </span>
            {note?.undo !== undefined && (
              <button
                type="button"
                onClick={layout.undo}
                className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[12.5px] font-semibold text-[#6FB1FF] hover:text-white"
              >
                Undo
              </button>
            )}
          </span>
          {mode === 'edit' ? (
            <>
              <TopButton label="Back to the original layout" onClick={layout.reset}>
                <ArrowCounterClockwise size={16} weight="bold" aria-hidden="true" />
              </TopButton>
              <button
                type="button"
                onClick={() => {
                  layout.clearNote();
                  setMode('add');
                }}
                className="flex h-[30px] shrink-0 cursor-pointer items-center gap-[5px] rounded-full border-0 bg-[#26262B] pl-2.5 pr-[13px] text-[12.5px] font-semibold text-white/95 hover:bg-[#34343A]"
              >
                <Plus size={14} weight="bold" aria-hidden="true" />
                Add
              </button>
            </>
          ) : (
            <label className="flex h-[30px] w-[118px] shrink-0 items-center gap-[7px] rounded-full bg-[#1A1A1E] px-[11px] text-white/60">
              <MagnifyingGlass size={14} weight="bold" className="shrink-0" aria-hidden="true" />
              <input
                value={find}
                placeholder="Find"
                aria-label={mode === 'apps' ? 'Find an app' : 'Find a tile'}
                spellCheck={false}
                maxLength={60}
                onChange={(e) => setFind(e.target.value)}
                onFocus={() => onInputFocusChange(true)}
                onBlur={() => onInputFocusChange(false)}
                className="w-full min-w-0 border-0 bg-transparent p-0 text-[12.5px] font-medium text-white/95 outline-none placeholder:text-white/55"
              />
            </label>
          )}
          <button
            type="button"
            onClick={leave}
            className="h-[30px] shrink-0 cursor-pointer rounded-full border-0 bg-[#F6F6F7] px-[13px] text-[12.5px] font-semibold text-[#17171B] hover:bg-white"
          >
            {mode === 'apps' ? 'Back' : 'Done'}
          </button>
        </div>
      )}
      {adding && (
        // Down to the island's lower edge, as there are no dots.
        <div className="tile-editing absolute inset-x-0 -bottom-8 top-0">
          <AddTiles
            long={long}
            apps={mode === 'apps'}
            onApps={() => {
              layout.clearNote();
              setFind('');
              setMode('apps');
            }}
            find={find}
            have={new Set(tiles.map((tile) => tile.id))}
            state={state}
            onAdd={layout.add}
          />
        </div>
      )}

      <div
        className={`control-part ${card ? 'control-under' : ''} absolute inset-x-0 top-full flex h-8 items-center justify-center text-white/75`}
        data-gone={filled || adding || undefined}
        inert={filled || adding}
      >
        <Turn label="Page before" gone={page === 0} onClick={() => goTo(page - 1)}>
          <CaretLeft size={15} weight="bold" aria-hidden="true" />
        </Turn>
        {Array.from({ length: pages }, (_, i) => (
          <button
            key={i}
            type="button"
            aria-label={`Page ${i + 1}`}
            aria-current={i === page || undefined}
            onClick={() => goTo(i)}
            className="flex h-8 cursor-pointer items-center border-0 bg-transparent px-1"
          >
            <i
              className={`h-[7px] rounded-full transition-[width,background-color] duration-300 ${
                i === page ? 'w-[18px] bg-white/95' : 'w-[7px] bg-white/[0.42]'
              }`}
            />
          </button>
        ))}
        <Turn label="More controls" gone={page >= pages - 1} onClick={() => goTo(page + 1)}>
          <CaretRight size={15} weight="bold" aria-hidden="true" />
        </Turn>
        {/* Keeps its place while editing, or the dots would move. */}
        <button
          type="button"
          aria-label="Edit controls"
          title="Edit controls"
          onClick={edit}
          className={`relative ml-1.5 flex h-8 w-11 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-white/80 before:absolute before:left-0 before:top-[9px] before:h-3.5 before:w-[1.5px] before:bg-white/20 hover:text-white ${
            mode === 'use' ? '' : 'invisible'
          }`}
        >
          <PencilSimple size={16} weight="bold" aria-hidden="true" />
        </button>
      </div>

      <AnimatePresence>
        {peek && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.3, delay: 0.2 } }}
            exit={{ opacity: 0, y: 8, transition: { duration: 0.18 } }}
            className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center"
          >
            <span className="flex h-8 items-center gap-[7px] rounded-full bg-[#F6F6F7] pl-[11px] pr-3.5 text-[12.5px] font-semibold text-[#17171B] shadow-[0_8px_20px_rgba(0,0,0,0.55)]">
              <MouseScroll size={17} weight="bold" aria-hidden="true" />
              Scroll for more controls
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {card && (
          <ControlCard
            key={card.id}
            long={long}
            name={card.name}
            icon={card.icon}
            step={card.step}
            row={card.row}
            tile={card.tile}
            leaving={card.leaving}
            onGone={gone}
            onBack={back}
            onAnswer={(yes) => {
              if (!yes) return back();
              answerBluetooth(true);
              setStep({ kind: 'busy', text: 'Pairing…' });
            }}
            onInputFocusChange={onInputFocusChange}
          />
        )}
      </AnimatePresence>

      {createPortal(
        <AnimatePresence>
          {aside && brightness !== null && (
            <motion.div
              initial={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.16, delay: 0.22 } }}
              style={{
                left: aside.left,
                top: aside.top,
                width: aside.width / trial.get(),
                height: aside.height / trial.get(),
                scale: trial.get(),
                transformOrigin: '0 0',
              }}
              className="control-aside pointer-events-none fixed"
            >
              <FillSlider label="" value={brightness} className="h-full rounded-[20px]">
                {sun}
              </FillSlider>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

function Turn({ label, gone, ...button }: { label: string; gone: boolean } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...button}
      className={`flex h-8 w-8 cursor-pointer items-center justify-center border-0 bg-transparent p-0 hover:text-white ${
        gone ? 'invisible' : ''
      }`}
    />
  );
}

function List({
  title,
  problem,
  off,
  empty,
  searching,
  onSearch,
  onClose,
  foot,
  children,
}: {
  title: string;
  problem: string | null;
  /** What to say while the switch is off. */
  off: string | false;
  /** What to say if the search found nothing. */
  empty: string | false;
  searching: boolean;
  onSearch: () => void;
  /** Only where the list covers the tile that would close it. */
  onClose?: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const close = onClose && (
    <TopButton label="Close" onClick={onClose}>
      <X size={14} weight="bold" aria-hidden="true" />
    </TopButton>
  );
  if (off) {
    return (
      <>
        <div className="flex shrink-0 justify-end">{close}</div>
        <Note>{off}</Note>
      </>
    );
  }
  return (
    <>
      <div className="flex h-7 shrink-0 items-center pl-2.5 text-[11.5px] font-medium text-white/55">
        <span role={problem ? 'alert' : undefined} className="min-w-0 flex-1 truncate">
          {problem ?? title}
        </span>
        <button
          type="button"
          aria-label="Search again"
          title="Search again"
          disabled={searching}
          onClick={onSearch}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/70 enabled:hover:bg-white/[0.08] enabled:hover:text-white disabled:cursor-default"
        >
          <ArrowClockwise
            size={15}
            weight="bold"
            className={searching ? 'dl-ring-indeterminate' : ''}
            aria-hidden="true"
          />
        </button>
        {close}
      </div>
      {empty ? (
        <Note>
          {searching ? 'Searching…' : empty}
          {!searching && foot}
        </Note>
      ) : (
        <div className="island-scroll control-rows mt-1 min-h-0 flex-1 overflow-y-auto pb-3">
          {children}
        </div>
      )}
      {!empty && foot && <div className="flex shrink-0 justify-center pt-1.5">{foot}</div>}
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-3 pb-3.5 text-center text-[12px] font-medium leading-[1.45] text-white/60">
      {children}
    </div>
  );
}

function Row({
  name,
  icon,
  inUse,
  busy,
  locked,
  hidden,
  onPick,
}: {
  name: string;
  icon: ReactNode;
  inUse: boolean;
  busy: boolean;
  locked: boolean;
  hidden: boolean;
  onPick: (row: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => onPick(e.currentTarget)}
      aria-busy={busy}
      style={{ visibility: hidden ? 'hidden' : undefined }}
      className="flex h-9 w-full cursor-pointer items-center gap-[9px] rounded-[12px] border-0 bg-transparent px-2.5 text-left text-[12.5px] font-medium text-white/90 hover:bg-white/[0.08]"
    >
      <span
        className={`h-[17px] w-[17px] shrink-0 [&>svg]:h-full [&>svg]:w-full ${inUse ? 'control-in-use' : ''}`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {busy ? (
        <span className="control-arc" />
      ) : inUse ? (
        <Check size={14} weight="bold" className="control-in-use" aria-label="Connected" />
      ) : locked ? (
        <LockSimple
          size={12}
          weight="fill"
          className="text-white/45"
          aria-label="Needs a password"
        />
      ) : null}
    </button>
  );
}

function WifiIcon({ bars }: { bars: number | null }) {
  const Bars = WIFI_ICONS[(bars ?? 4) - 1] ?? WifiHigh;
  return <Bars weight="bold" aria-hidden="true" className={bars === null ? 'opacity-45' : ''} />;
}

function DeviceIcon({ kind }: { kind: BluetoothItem['kind'] }) {
  const Kind = DEVICE_ICONS[kind];
  return <Kind weight={kind === 'other' ? 'bold' : 'fill'} aria-hidden="true" />;
}

function SpeakerIcon({ volume, className }: { volume: number; className?: string }) {
  const Speaker =
    volume === 0 ? SpeakerX : volume < 34 ? SpeakerNone : volume < 67 ? SpeakerLow : SpeakerHigh;
  return <Speaker size={26} weight="fill" className={className} />;
}
