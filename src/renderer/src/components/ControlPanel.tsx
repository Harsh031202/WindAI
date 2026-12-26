import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowClockwise,
  Bluetooth,
  BluetoothSlash,
  CaretRight,
  Check,
  DeviceMobile,
  Faders,
  Headphones,
  Laptop,
  LockSimple,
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
  WifiSlash,
  type Icon,
} from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'motion/react';
import { newestOnly } from '@renderer/utils/newestOnly';
import { trial } from '@renderer/utils/page';
import type {
  AppSettings,
  BigTile,
  BluetoothItem,
  ControlState,
  ControlSwitch,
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
import { CardButton, ControlCard, type CardStep, type Rect } from './ControlCard';
import { FillSlider } from './FillSlider';
import { FocusTile } from './FocusTile';
import { StatsTile } from './StatsTile';
import { readSound } from './VolumeMixer';
import { WeatherTile } from './WeatherTile';

interface ControlPanelProps {
  active: boolean;
  settings: AppSettings;
  bigTile: BigTile;
  mixerOpen: boolean;
  onMixerOpen: (open: boolean) => void;
  /** While brightness slides the island steps aside, so the screen itself can be judged. */
  onDim: (dim: boolean) => void;
  /** A network or device fills the whole island, so everything else has to make room. */
  onCard: (open: boolean) => void;
  onInputFocusChange: (focused: boolean) => void;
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
  bigTile,
  mixerOpen,
  onMixerOpen,
  onDim,
  onCard,
  onInputFocusChange,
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
  /** The weather over the whole panel. */
  const [wide, setWide] = useState(false);
  if (wide && bigTile !== 'weather') setWide(false);
  const long = settings.islandShape === 'length';
  const openWide = (next: boolean) => {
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
            .filter((d) => found.has(d.id) || !around.devices.some((n) => d.name.startsWith(n.name)))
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
      setWide(false);
    };
  }, [active]);

  // ---------- Connecting ----------

  const filled = card !== null && !card.leaving;
  useEffect(() => onCard(filled), [filled, onCard]);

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
  /** With all three beside it the Wi-Fi tile has the width that the open weather leaves free. */
  const wifiStays = Boolean(
    long && state?.wifi && state.bluetooth && (brightness !== null || volume !== null),
  );
  const sun = (
    <Sun
      size={26}
      weight="fill"
      className="control-sun absolute left-3.5 top-1/2 -mt-[13px]"
    />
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

  return (
    <div ref={panelRef} className="relative h-full">
      <div className="control-part control-under flex h-full gap-2" data-gone={filled || undefined} inert={filled}>
        <div
          className="control-side flex w-[200px] shrink-0 flex-col gap-2 long:w-[420px] long:flex-row"
          data-gone={wide ? (wifiStays ? 'most' : true) : undefined}
          inert={wide && !wifiStays}
        >
          {(state?.wifi || state?.bluetooth) && (
            <div className="flex min-h-0 flex-1 gap-2">
              {state.wifi && (
                <Tile
                  name="Wi-Fi"
                  state={state.wifi}
                  status={state.wifi.name ?? 'Not connected'}
                  OnIcon={WifiHigh}
                  OffIcon={WifiSlash}
                  tileRef={tileRefs.wifi}
                  listOpen={list === 'wifi'}
                  onToggle={() => toggle('wifi')}
                  onList={() => show(list === 'wifi' ? null : 'wifi')}
                />
              )}
              {state.bluetooth && (
                <Tile
                  name="Bluetooth"
                  gone={wide}
                  state={state.bluetooth}
                  status={state.bluetooth.name ?? 'On'}
                  OnIcon={Bluetooth}
                  OffIcon={BluetoothSlash}
                  tileRef={tileRefs.bluetooth}
                  listOpen={list === 'bluetooth'}
                  onToggle={() => toggle('bluetooth')}
                  onList={() => show(list === 'bluetooth' ? null : 'bluetooth')}
                />
              )}
            </div>
          )}
          {(brightness !== null || volume !== null) && (
            <div
              data-gone={wide || undefined}
              inert={wide}
              className="contents long:flex long:min-w-0 long:flex-1 long:flex-col long:gap-2 long:transition-opacity long:data-gone:opacity-0"
            >
              {brightness !== null && (
                <div
                  ref={sunRef}
                  onPointerDown={() => {
                    held.current = true;
                    stepAside();
                  }}
                  className="h-[50px] shrink-0 long:min-h-0 long:flex-1"
                >
                  <FillSlider
                    label="Brightness"
                    value={brightness}
                    onChange={(value) => {
                      patch({ brightness: value });
                      sendBrightness(value);
                      stepAside();
                    }}
                    className="h-full rounded-[20px]"
                  >
                    {sun}
                  </FillSlider>
                </div>
              )}
              {volume !== null && (
                <div className="relative h-[50px] shrink-0 long:min-h-0 long:flex-1">
                  <FillSlider
                    label="Sound"
                    value={volume}
                    onChange={(value) => {
                      patch({ volume: value });
                      sendVolume(value);
                    }}
                    className="h-full rounded-[20px]"
                  >
                    <SpeakerIcon volume={volume} className="absolute left-3.5 top-1/2 -mt-[13px]" />
                    <Faders size={20} weight="fill" className="absolute right-[15px] top-1/2 -mt-2.5" />
                  </FillSlider>
                  <button
                    type="button"
                    aria-label="Sound output and app volumes"
                    title="Sound output and app volumes"
                    aria-expanded={mixerOpen}
                    onClick={() => onMixerOpen(!mixerOpen)}
                    className={`absolute right-[5px] top-[5px] h-10 w-10 long:top-1/2 long:-mt-5 cursor-pointer rounded-full border-0 hover:bg-[#80808657] ${
                      mixerOpen ? 'bg-[#80808657]' : 'bg-transparent'
                    }`}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="relative min-w-0 flex-1">
          <div
            className="big-tile control-part absolute inset-0 overflow-hidden rounded-[20px] bg-[#1A1A1E]"
            data-gone={list !== null || undefined}
            inert={list !== null}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={bigTile}
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.28 } }}
                transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                className="absolute inset-0"
              >
                {bigTile === 'timer' ? (
                  <FocusTile />
                ) : bigTile === 'stats' ? (
                  <StatsTile active={active} />
                ) : (
                  <WeatherTile
                    active={active}
                    settings={settings}
                    wide={wide}
                    onWide={openWide}
                    onInputFocusChange={onInputFocusChange}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          <div
            className="control-part absolute inset-0 flex flex-col"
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
                    {searching === 'bluetooth' ? 'Searching…' : 'None found. Put yours in pairing mode.'}
                  </p>
                )}
              </List>
            )}
          </div>
        </div>
      </div>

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

function Tile({
  name,
  state,
  status,
  OnIcon,
  OffIcon,
  tileRef,
  listOpen,
  gone,
  onToggle,
  onList,
}: {
  name: string;
  state: ControlSwitch;
  status: string;
  OnIcon: Icon;
  OffIcon: Icon;
  tileRef: RefObject<HTMLDivElement | null>;
  listOpen: boolean;
  gone?: boolean;
  onToggle: () => void;
  onList: () => void;
}) {
  const StateIcon = state.on ? OnIcon : OffIcon;
  const fillRef = useRef<HTMLElement | null>(null);

  /** The colour flows out of, or back into, the place that was clicked. */
  const toggle = (e: MouseEvent<HTMLElement>) => {
    const { left, top } = e.currentTarget.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = e.currentTarget;
    const byKey = e.detail === 0; // no place then, so the middle
    const x = byKey ? width / 2 : (e.clientX - left) / trial.get();
    const y = byKey ? height / 2 : (e.clientY - top) / trial.get();
    const farthest = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
    if (fillRef.current) {
      Object.assign(fillRef.current.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${farthest * 2.4}px`, // the outer sixth is its soft edge
      });
    }
    onToggle();
  };

  return (
    <div
      ref={tileRef}
      data-gone={gone || undefined}
      inert={gone}
      className="control-tile relative min-w-0 flex-1 rounded-[20px] bg-[#1A1A1E] long:transition-opacity long:data-gone:opacity-0"
    >
      <button
        type="button"
        role="switch"
        aria-checked={state.on}
        onClick={toggle}
        // The whole tile gives way under a press, so the button itself must not.
        style={{ transform: 'none' }}
        className="flip absolute inset-0 flex w-full cursor-pointer flex-col justify-between rounded-[inherit] border-0 bg-transparent p-2.5 text-left"
      >
        <span aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-[inherit]">
          <i ref={fillRef} className="control-fill" />
        </span>
        <span
          className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors duration-300 ${
            state.on ? 'bg-white/[0.22] text-white' : 'bg-white/[0.12] text-white/60'
          }`}
        >
          <StateIcon size={20} weight="bold" aria-hidden="true" />
        </span>
        <span className="relative w-full pl-0.5">
          <span className="block text-[13px] font-semibold leading-tight tracking-[-0.01em] text-white/95">
            {name}
          </span>
          <span
            className={`block truncate text-[11.5px] font-medium leading-[1.35] transition-colors duration-300 ${
              state.on ? 'text-white/90' : 'text-white/55'
            }`}
          >
            {state.on ? status : 'Off'}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={`${name} list`}
        aria-expanded={listOpen}
        onClick={onList}
        className="absolute right-0 top-0 flex h-14 w-[42px] cursor-pointer items-center justify-center rounded-tr-[20px] border-0 bg-transparent text-white/70 hover:text-white"
      >
        <CaretRight size={14} weight="bold" className="control-caret" aria-hidden="true" />
      </button>
    </div>
  );
}

function List({
  title,
  problem,
  off,
  empty,
  searching,
  onSearch,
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
  foot?: ReactNode;
  children: ReactNode;
}) {
  if (off) return <Note>{off}</Note>;
  return (
    <>
      <div className="flex h-7 shrink-0 items-center justify-between pl-2.5 text-[11.5px] font-medium text-white/55">
        <span role={problem ? 'alert' : undefined}>{problem ?? title}</span>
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
        <LockSimple size={12} weight="fill" className="text-white/45" aria-label="Needs a password" />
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
