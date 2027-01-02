import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  PictureInPicture,
  Check,
  Copy,
  FolderOpen,
  GearSix,
  Minus,
  MusicNotes,
  Play,
  Plugs,
  SlidersHorizontal,
  Sparkle,
  X,
} from '@phosphor-icons/react';
import type { AppSettings, Graphics, IntegrationsStatus, QualityPreset, VoiceStatus } from '@shared/types';
import {
  getAppSettings,
  getIntegrationsStatus,
  getVoiceModel,
  getVoiceStatus,
  onSettingsUpdated,
  onVoiceStatus,
  openPathInExplorer,
  previewSettings,
  previewStartupGreeting,
  setClaudeConnected,
  syncAntigravityMcp,
  updateAppSettings,
} from '../../tauriBridge';
import { AgentLogo } from '../components/AgentLogo';
import { AntigravityLogo } from '../components/AntigravityLogo';
import { PRESETS } from '../graphics';
import { hasChanges, rebase } from './draft';
import { UpdateButton, useUpdate } from './UpdateRow';

type SettingsSection =
  'general' | 'island' | 'appearance' | 'music' | 'notifications' | 'connections';

const DEFAULT_SETTINGS: AppSettings = {
  userName: '',
  launchAtStartup: false,
  startupGreetingEnabled: true,
  smartRecencyExpand: true,
  qualityPreset: 'balanced',
  clockFormat: '24h',
  showClockSeconds: true,
  hoverPeekEnabled: true,
  glimpseDurationPreset: 'default',
  windaiOnlyNotifications: true,
  quietInFullscreen: false,
  quietPhoneChats: false,
  inlineRepliesEnabled: true,
  interactiveExtraHold: true,
  collapseOnOutsideClick: true,
  nativeProgressAlerts: true,
  detectDesktopPlayersFallback: true,
  ignoreFeedAutoplay: true,
  breatheWithYoutube: false,
  musicEffect: 'thump',
  showLyrics: true,
  customGraphics: PRESETS.extreme,
  saveOnBattery: false,
  idleHide: '3',
  stayForMusic: false,
  islandSize: 100,
  islandShape: 'height',
  bigTile: 'weather',
  temperatureUnit: 'celsius',
  weatherCity: null,
  voiceEnabled: false,
};

const NAV_ITEMS: Array<{
  id: SettingsSection;
  label: string;
  icon: typeof GearSix;
}> = [
  { id: 'general', label: 'General', icon: GearSix },
  { id: 'island', label: 'Island', icon: PictureInPicture },
  { id: 'appearance', label: 'Appearance', icon: Sparkle },
  { id: 'music', label: 'Music', icon: MusicNotes },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'connections', label: 'Connections', icon: Plugs },
];

const QUALITY_COPY: Record<QualityPreset, string> = {
  lite: 'Calm movements that need the least power',
  balanced: 'Smooth, springy movements',
  extreme: 'See-through Liquid Glass that moves like a drop. Not visible in screenshots',
  custom: 'Your own mix. The choices are below, and in Music',
};

const TOGGLE_SPRING = { type: 'spring' as const, stiffness: 520, damping: 32 };
const NAV_SPRING = { type: 'spring' as const, stiffness: 460, damping: 34 };

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative flex h-[24px] w-[42px] shrink-0 cursor-pointer items-center rounded-full border-0 p-[2px] transition-colors duration-200 ${
        checked ? 'bg-[#30D158]' : 'bg-[#26262C]'
      }`}
    >
      <motion.span
        layout
        transition={TOGGLE_SPRING}
        className={`block h-[20px] w-[20px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45)] ${
          checked ? 'ml-auto' : 'mr-auto'
        }`}
      />
    </button>
  );
}

function SettingRow({
  icon,
  title,
  subtitle,
  right,
}: {
  icon?: ReactNode;
  title: string;
  subtitle: ReactNode;
  right: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      {icon && (
        <span aria-hidden="true" className="-mr-1 shrink-0">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[13px] font-medium leading-tight text-white/95">{title}</p>
        <p className="m-0 mt-0.5 text-[11.5px] leading-snug wrap-anywhere text-white/45">
          {subtitle}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{right}</div>
    </div>
  );
}

/** Settings that belong together, under a heading. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="m-0 px-4 pb-1.5 text-[12px] font-semibold text-white/60">
        {title}
      </h2>
      <div className="divide-y divide-white/[0.06] overflow-hidden rounded-[18px] bg-[#0E0E11]">
        {children}
      </div>
    </section>
  );
}

function SmallButton(button: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...button}
      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#1B1B22] px-3 text-[11.5px] font-medium text-white/85 transition-[color,background-color,scale] hover:bg-[#262630] hover:text-white active:scale-[0.95] disabled:cursor-default disabled:opacity-50"
    />
  );
}

/** "Connected", or what connecting does. */
function Connection({ on, children }: { on: boolean | undefined; children: string }) {
  return on ? (
    <span className="font-medium text-[#30D158]">
      <span
        aria-hidden="true"
        className="mr-1.5 inline-block h-[6px] w-[6px] rounded-full bg-[#30D158] align-middle"
      />
      Connected
    </span>
  ) : (
    <>Not connected. {children}</>
  );
}

function SegmentedPill<T extends string>({
  layoutId,
  value,
  options,
  onChange,
}: {
  layoutId: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex w-full items-center rounded-[14px] bg-[#16161B] p-1">
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className="relative flex-1 cursor-pointer rounded-[10px] border-0 bg-transparent px-3 py-1.5 text-[12px] font-semibold transition-[color,scale] active:scale-[0.96]"
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={NAV_SPRING}
                aria-hidden="true"
                className="absolute inset-0 rounded-[10px] bg-[#282830]"
              />
            )}
            <span
              className={`relative z-10 ${
                active ? 'text-white/95' : 'text-white/50 hover:text-white/80'
              }`}
            >
              {opt.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A segmented control beside its title, or under it if there are more than two choices. */
function ChoiceRow<T extends string>({
  title,
  subtitle,
  ...pill
}: {
  title: string;
  subtitle: string;
  layoutId: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  const beside = pill.options.length === 2;
  return (
    <div
      role="group"
      aria-label={title}
      className={beside ? 'flex items-center gap-4 px-4 py-2.5' : 'flex flex-col gap-2.5 px-4 py-3'}
    >
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[13px] font-medium leading-tight text-white/95">{title}</p>
        <p aria-live="polite" className="m-0 mt-0.5 text-[11.5px] leading-snug text-white/45">
          {subtitle}
        </p>
      </div>
      <div className={beside ? 'w-[176px] shrink-0' : ''}>
        <SegmentedPill {...pill} />
      </div>
    </div>
  );
}

/** The screen's refresh rate, or null until about 40 frames have been timed. */
function useScreenHz(): number | null {
  const [hz, setHz] = useState<number | null>(null);
  useEffect(() => {
    const times: number[] = [];
    let id = requestAnimationFrame(function tick(now) {
      times.push(now);
      if (times.length <= 40) {
        id = requestAnimationFrame(tick);
        return;
      }
      const gaps = times.slice(1).map((t, i) => t - times[i]);
      const measured = 1000 / gaps.sort((a, b) => a - b)[20];
      const usual = [60, 75, 90, 100, 120, 144, 165, 180, 240, 360];
      setHz(usual.find((rate) => Math.abs(rate - measured) < rate * 0.03) ?? Math.round(measured));
    });
    return () => cancelAnimationFrame(id);
  }, []);
  return hz;
}

/** What Custom adds to Appearance. Its music part is in Music. */
function CustomLook({ value, set }: { value: Graphics; set: (part: Partial<Graphics>) => void }) {
  const hz = useScreenHz();
  const rate = (name: string, divider: number) =>
    hz ? `${name}, ${Math.round(hz / divider)} Hz` : name;

  return (
    <>
      <Group title="Motion">
        <ChoiceRow
          title="Style"
          subtitle="Calm glides, Springy bounces, Liquid also stretches like a drop"
          layoutId="motionPill"
          value={value.motion}
          options={[
            { value: 'calm', label: 'Calm' },
            { value: 'springy', label: 'Springy' },
            { value: 'liquid', label: 'Liquid' },
          ]}
          onChange={(motion) => set({ motion })}
        />
        <ChoiceRow
          title="Refresh rate"
          subtitle="Lower needs less power, higher looks smoother"
          layoutId="frameRatePill"
          value={value.frameRate}
          options={[
            { value: 'third', label: rate('Third', 3) },
            { value: 'half', label: rate('Half', 2) },
            { value: 'full', label: rate('Full', 1) },
          ]}
          onChange={(frameRate) => set({ frameRate })}
        />
      </Group>

      <Group title="Glass">
        <SettingRow
          title="Liquid Glass"
          subtitle="See through the island. Not visible in screenshots while on"
          right={
            <ToggleSwitch
              checked={value.glass}
              onChange={(glass) => set({ glass })}
              label="Liquid Glass"
            />
          }
        />
        {value.glass && (
          <ChoiceRow
            title="Tint"
            subtitle="Dark is easiest to read over white pages"
            layoutId="glassTintPill"
            value={value.glassTint}
            options={[
              { value: 'clear', label: 'Clear' },
              { value: 'normal', label: 'Normal' },
              { value: 'dark', label: 'Dark' },
            ]}
            onChange={(glassTint) => set({ glassTint })}
          />
        )}
        {value.glass && (
          <ChoiceRow
            title="Background refresh"
            subtitle="How often the picture behind the open island updates"
            layoutId="glassFpsPill"
            value={value.glassFps}
            options={[
              { value: '15', label: '15 fps' },
              { value: '30', label: '30 fps' },
              { value: '60', label: '60 fps' },
            ]}
            onChange={(glassFps) => set({ glassFps })}
          />
        )}
      </Group>
    </>
  );
}

function VoiceGroup({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  useEffect(() => {
    void getVoiceStatus().then(setStatus).catch(() => {});
    return onVoiceStatus(setStatus);
  }, []);
  if (!status) return null;
  const { supported, taken, model } = status;
  return (
    <Group title="Voice">
      <SettingRow
        title="Voice commands"
        subtitle={
          !supported
            ? 'Not on this PC: its processor lacks AVX2'
            : on && taken
              ? 'Another app already uses Ctrl + Shift + Space. Close it, then turn this off and on'
              : 'Hold Ctrl + Shift + Space, say “open Spotify” or “volume 40”, then let go. Tap the keys instead to keep listening until the next tap. English only. The microphone is on only while the pill listens'
        }
        right={supported && <ToggleSwitch checked={on} onChange={onChange} label="Voice commands" />}
      />
      {supported && on && model.state !== 'ready' && model.state !== 'missing' && (
        <SettingRow
          title="More ways to say it"
          subtitle={
            model.state === 'failed'
              ? 'The download didn’t work. Voice commands still work, but fewer wordings do'
              : `${model.state === 'waiting' ? 'No connection, goes on by itself.' : 'Downloading.'} You can already use voice commands`
          }
          right={
            model.state === 'failed' ? (
              <SmallButton onClick={getVoiceModel}>Try again</SmallButton>
            ) : (
              <>
                <div
                  role="progressbar"
                  aria-label="Download"
                  aria-valuenow={model.percent}
                  className="h-1.5 w-24 overflow-hidden rounded-full bg-[#1B1B22]"
                >
                  <div className="h-full rounded-full bg-[#0A84FF]" style={{ width: `${model.percent}%` }} />
                </div>
                <span className="w-[92px] text-right text-[11.5px] tabular-nums text-white/60">{model.percent}% of 292 MB</span>
              </>
            )
          }
        />
      )}
    </Group>
  );
}

function DraftButton({
  primary = false,
  ...button
}: { primary?: boolean } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...button}
      className={`h-8 min-w-[84px] cursor-pointer rounded-full border-0 px-4 text-[12px] font-semibold transition-colors disabled:cursor-default disabled:opacity-40 ${
        primary
          ? 'bg-[#0A84FF] text-white enabled:hover:bg-[#3395FF]'
          : 'bg-[#1B1B22] text-white/85 enabled:hover:bg-[#262630] enabled:hover:text-white'
      }`}
    />
  );
}

/** Asked when Settings is closed with unsaved changes. Esc goes back to them. */
function UnsavedDialog({
  leaving,
  onStay,
  onDiscard,
  onSave,
}: {
  /** Fades out with the window. It has to by itself: a modal dialog lies above the rest of the page. */
  leaving: boolean;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    // Otherwise the first button, Cancel, would answer to Enter.
    saveRef.current?.focus();
  }, []);
  return (
    <>
      <div aria-hidden="true" className="absolute inset-0 bg-black/65" />
      <dialog
        ref={ref}
        aria-labelledby="unsaved-title"
        onClose={onStay}
        className="m-auto w-[320px] rounded-[20px] border-0 bg-[#16161B] p-5 text-white/95 shadow-[0_12px_32px_rgba(0,0,0,0.5)] transition-opacity duration-200 ease-out backdrop:bg-transparent"
        style={{ opacity: leaving ? 0 : 1 }}
      >
        <h2 id="unsaved-title" className="m-0 text-[14px] font-semibold">
          You have some unsaved changes
        </h2>
        <p className="m-0 mt-1.5 text-[12px] leading-snug text-white/50">
          Save them before closing Settings?
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <DraftButton onClick={onStay}>Cancel</DraftButton>
          <DraftButton onClick={onDiscard}>Don't save</DraftButton>
          <DraftButton primary ref={saveRef} onClick={onSave}>
            Save
          </DraftButton>
        </div>
      </dialog>
    </>
  );
}

export function SettingsApp() {
  const [section, setSection] = useState<SettingsSection>('general');
  const page = useRef<HTMLElement>(null);
  // `draft` is what the page shows. The island only tries it out until it is saved.
  const [{ saved, draft: settings }, setSettings] = useState({
    saved: DEFAULT_SETTINGS,
    draft: DEFAULT_SETTINGS,
  });
  const unsaved = hasChanges(settings, saved);
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  const [loaded, setLoaded] = useState(false);
  /** The size slider is being dragged. */
  const [held, setHeld] = useState(false);
  /** The user is in this window and not in another program. */
  const [front, setFront] = useState(true);
  /** Fades the window in once there is something to show, and out before it closes. */
  const [visible, setVisible] = useState(false);
  const leaving = useRef(false);
  useEffect(() => {
    if (loaded && !leaving.current) previewSettings({ settings, held, front });
  }, [front, held, loaded, settings]);
  useEffect(() => {
    if (!held) return;
    const letGo = () => setHeld(false);
    const ends = ['pointerup', 'pointercancel', 'blur'];
    ends.forEach((name) => window.addEventListener(name, letGo));
    return () => ends.forEach((name) => window.removeEventListener(name, letGo));
  }, [held]);
  const [saveFailed, setSaveFailed] = useState(false);
  const [askBeforeClose, setAskBeforeClose] = useState(false);
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  /** 2.0.0 is called 2.0. */
  const version = status?.appVersion.replace(/\.0$/, '');
  const [chromeIcon, setChromeIcon] = useState<string | null>(null);
  const [copiedExt, setCopiedExt] = useState(false);
  const [syncState, setSyncState] = useState<'idle' | 'ok' | 'err'>('idle');
  const [claudeFailed, setClaudeFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const update = useUpdate();

  useEffect(() => {
    const accept = (next: AppSettings) => {
      setSettings((s) => ({ saved: next, draft: rebase(s.draft, s.saved, next) }));
      setLoaded(true);
    };
    void getAppSettings()
      .then(accept)
      .catch(() => {})
      .finally(() => setVisible(true));
    void getIntegrationsStatus()
      .then(setStatus)
      .catch(() => {});
    void window.islandAPI
      .getInitialState()
      .then((init) => setChromeIcon(init.chromeIconDataUrl ?? null))
      .catch(() => {});

    const unsub = onSettingsUpdated(accept);
    // Also covers Alt+F4 and closing from the taskbar.
    const win = getCurrentWindow();
    const unlisten = win.onCloseRequested((event) => {
      event.preventDefault();
      if (!unsavedRef.current) {
        void closeNow();
        return;
      }
      setAskBeforeClose(true);
      void win.unminimize().catch(() => {});
      void win.setFocus().catch(() => {});
    });
    const unfocus = win.onFocusChanged(({ payload }) => setFront(payload));
    const interval = setInterval(() => {
      void getIntegrationsStatus()
        .then(setStatus)
        .catch(() => {});
    }, 3000);

    return () => {
      unsub();
      void unlisten.then((off) => off());
      void unfocus.then((off) => off());
      clearInterval(interval);
    };
  }, []);

  const patch = <K extends keyof AppSettings>(key: K, val: AppSettings[K]) =>
    setSettings((s) => ({ ...s, draft: { ...s.draft, [key]: val } }));
  const toggle = (
    key: {
      [K in keyof AppSettings]: AppSettings[K] extends boolean ? K : never;
    }[keyof AppSettings],
    title: string,
    subtitle: string,
    extra?: ReactNode,
  ) => (
    <SettingRow
      title={title}
      subtitle={subtitle}
      right={
        <>
          {extra}
          <ToggleSwitch checked={settings[key]} onChange={(v) => patch(key, v)} label={title} />
        </>
      }
    />
  );
  const custom = settings.qualityPreset === 'custom';
  const graphics = settings.customGraphics;
  const setGraphics = (part: Partial<Graphics>) =>
    patch('customGraphics', { ...graphics, ...part });
  const effectOn = !custom || graphics.thump;
  const handleReset = () =>
    setSettings((s) => ({
      ...s,
      draft: {
        ...DEFAULT_SETTINGS,
        userName: s.draft.userName,
        launchAtStartup: s.draft.launchAtStartup,
      },
    }));
  const discard = () => setSettings((s) => ({ ...s, draft: s.saved }));
  // An empty name would bring back the first-launch welcome.
  const name = settings.userName.trim() || saved.userName;
  const save = async (): Promise<boolean> => {
    try {
      const next = await updateAppSettings({ ...settings, userName: name });
      setSettings((s) => ({ saved: next, draft: rebase(s.draft, settings, next) }));
      setSaveFailed(false);
      return true;
    } catch {
      setSaveFailed(true);
      return false;
    }
  };

  const handleClose = () => {
    void getCurrentWindow()
      .close()
      .catch(() => {});
  };

  /** The island beside this window fades out along with it. */
  const closeNow = async () => {
    leaving.current = true;
    setVisible(false);
    previewSettings(null);
    await new Promise((resolve) => setTimeout(resolve, 220));
    await getCurrentWindow()
      .destroy()
      .catch(() => {});
  };

  const handleMinimize = () => {
    void getCurrentWindow()
      .minimize()
      .catch(() => {});
  };

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, a')) return;
    void getCurrentWindow()
      .startDragging()
      .catch(() => {});
  };

  const handleCopyExtPath = () => {
    if (!status?.chromeExtensionPath) return;
    void navigator.clipboard.writeText(status.chromeExtensionPath).then(() => {
      setCopiedExt(true);
      setTimeout(() => setCopiedExt(false), 1600);
    });
  };

  const handleSyncMcp = () => {
    void syncAntigravityMcp().then((ok) => {
      setSyncState(ok ? 'ok' : 'err');
      void getIntegrationsStatus()
        .then(setStatus)
        .catch(() => {});
      setTimeout(() => setSyncState('idle'), 1800);
    });
  };

  const handleClaude = () => {
    void setClaudeConnected(!status?.claudeConfigured)
      .catch(() => false)
      .then((ok) => {
        setClaudeFailed(!ok);
        void getIntegrationsStatus()
          .then(setStatus)
          .catch(() => {});
      });
  };

  const handlePreviewGreeting = () => {
    setPreviewing(true);
    void previewStartupGreeting(name).finally(() => {
      setTimeout(() => setPreviewing(false), 600);
    });
  };

  return (
    <div
      className="flex h-screen w-screen items-center justify-center bg-transparent p-[28px] transition-opacity ease-out select-none"
      style={{ opacity: visible ? 1 : 0, transitionDuration: visible ? '400ms' : '200ms' }}
    >
      <div
        className="relative flex h-full w-full flex-col overflow-hidden rounded-[24px] bg-[#000000] text-white/95"
        style={{
          boxShadow: '0 8px 16px rgba(0, 0, 0, 0.40)',
          fontFamily: "'Inter Variable', 'Inter', system-ui, sans-serif",
        }}
      >
        {/* Draggable Header Bar */}
        <header
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          className="flex h-[48px] shrink-0 cursor-default items-center justify-between px-4"
        >
          <div className="pointer-events-none flex items-center gap-2">
            <SlidersHorizontal
              size={15}
              weight="fill"
              className="text-[#0A84FF]"
              aria-hidden="true"
            />
            <span
              className="text-[14px] font-bold tracking-[-0.02em] text-white/95"
              style={{
                fontFamily: "'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', sans-serif",
              }}
            >
              WindAI
            </span>
            <span className="rounded-full bg-[#16161B] px-2 py-0.5 text-[10.5px] font-medium text-white/50">
              Settings
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleMinimize}
              aria-label="Minimize settings"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#141418] text-white/60 transition-colors hover:bg-[#1E1E24] hover:text-white/95"
            >
              <Minus size={13} weight="bold" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close settings"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#141418] text-white/60 transition-colors hover:bg-[#FF453A]/20 hover:text-[#FF453A]"
            >
              <X size={13} weight="bold" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Two-Column Body */}
        <div className="flex min-h-0 flex-1 gap-3 px-4 pb-4">
          {/* Left Navigation Sidebar */}
          <nav
            aria-label="Settings sections"
            className="flex w-[168px] shrink-0 flex-col gap-1 rounded-[18px] bg-[#0E0E11] p-2"
          >
            {NAV_ITEMS.map((item) => {
              const active = section === item.id;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    page.current?.scrollTo(0, 0);
                  }}
                  className="relative flex w-full cursor-pointer items-center gap-2.5 rounded-[12px] border-0 bg-transparent px-3 py-2 text-left text-[12.5px] font-medium transition-colors"
                >
                  {active && (
                    <motion.span
                      layoutId="settings-nav-pill"
                      transition={NAV_SPRING}
                      aria-hidden="true"
                      className="absolute inset-0 rounded-[12px] bg-[#1C1C22]"
                    />
                  )}
                  <Icon
                    size={15}
                    weight={active ? 'fill' : 'regular'}
                    className={`relative z-10 shrink-0 ${active ? 'text-[#0A84FF]' : 'text-white/45'}`}
                    aria-hidden="true"
                  />
                  <span
                    className={`relative z-10 truncate ${
                      active ? 'text-white/95' : 'text-white/55 hover:text-white/85'
                    }`}
                  >
                    {item.label}
                  </span>
                </button>
              );
            })}

            <div className="mt-auto flex flex-col items-start gap-2 px-2 pb-1">
              {'version' in update.state && <UpdateButton {...update} />}
              <p
                className="m-0 text-[10.5px] text-white/30"
                style={{ fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', monospace" }}
              >
                {version && `WindAI ${version}`}
              </p>
            </div>
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            {/* Right Scrollable Content */}
            <main ref={page} className="island-scroll min-h-0 flex-1 overflow-y-auto pr-0.5">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={section}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  className="flex flex-col gap-4"
                >
                  {section === 'general' && (
                    <>
                      <Group title="You">
                        <SettingRow
                          title="Your name"
                          subtitle="WindAI greets you with it"
                          right={
                            <input
                              type="text"
                              value={settings.userName}
                              maxLength={24}
                              aria-label="Your name"
                              onChange={(e) => patch('userName', e.currentTarget.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                              }}
                              onBlur={() => patch('userName', name)}
                              className="h-7 w-[170px] rounded-full border-0 bg-[#1B1B22] px-3 text-[12px] font-medium text-white/90 select-text"
                            />
                          }
                        />
                      </Group>

                      <Group title="Starting up">
                        {toggle(
                          'launchAtStartup',
                          'Start with Windows',
                          'Opens WindAI when you sign in',
                        )}
                        {toggle(
                          'startupGreetingEnabled',
                          'Greeting',
                          'A short hello when WindAI starts',
                          <SmallButton onClick={handlePreviewGreeting} disabled={previewing}>
                            <Play size={11} weight="fill" aria-hidden="true" />
                            Preview
                          </SmallButton>,
                        )}
                      </Group>

                      <VoiceGroup
                        on={settings.voiceEnabled}
                        onChange={(on) => patch('voiceEnabled', on)}
                      />

                      <Group title="WindAI">
                        <SettingRow
                          title={version ? `WindAI ${version}` : 'Version'}
                          subtitle={update.text}
                          right={<UpdateButton {...update} />}
                        />
                        <SettingRow
                          title="Your data"
                          subtitle={status?.dataDir ?? 'AppData\\Roaming\\WindAI'}
                          right={
                            <SmallButton onClick={() => void openPathInExplorer('data')}>
                              <FolderOpen size={12} weight="fill" aria-hidden="true" />
                              Open folder
                            </SmallButton>
                          }
                        />
                        <SettingRow
                          title="Reset all settings"
                          subtitle="Keeps your name, your tasks and Start with Windows"
                          right={
                            <button
                              type="button"
                              onClick={() => {
                                if (confirmReset) handleReset();
                                setConfirmReset(!confirmReset);
                              }}
                              onBlur={() => setConfirmReset(false)}
                              className={`h-7 cursor-pointer rounded-full border-0 px-3 text-[11.5px] font-medium transition-colors ${
                                confirmReset
                                  ? 'bg-[#FF453A]/20 text-[#FF6961]'
                                  : 'bg-[#1B1B22] text-white/85 hover:bg-[#262630] hover:text-white'
                              }`}
                            >
                              {confirmReset ? 'Click again to reset' : 'Reset'}
                            </button>
                          }
                        />
                      </Group>
                    </>
                  )}

                  {section === 'island' && (
                    <>
                      <Group title="Size and shape">
                        <SettingRow
                          title="Shape"
                          subtitle="Length is lower and wider"
                          right={(['height', 'length'] as const).map((shape) => (
                            <button
                              key={shape}
                              type="button"
                              aria-pressed={settings.islandShape === shape}
                              onClick={() => patch('islandShape', shape)}
                              className="group flex h-[76px] w-[118px] cursor-pointer flex-col items-center justify-center gap-[9px] rounded-[14px] border-0 bg-[#16161B] text-[12px] font-semibold capitalize text-white/50 transition-colors hover:text-white/80 aria-pressed:bg-[#282830] aria-pressed:text-white/95 aria-pressed:shadow-[inset_0_0_0_1.5px_#0A84FF]"
                            >
                              <span aria-hidden="true" className="flex h-[30px] items-center">
                                <span
                                  className={`rounded-[6px] bg-white/45 group-aria-pressed:bg-[#F6F6F7] ${
                                    shape === 'height' ? 'h-7 w-[38px]' : 'h-[21px] w-[66px]'
                                  }`}
                                />
                              </span>
                              {shape}
                            </button>
                          ))}
                        />
                        <SettingRow
                          title="Size"
                          subtitle="The whole island, small pill included"
                          right={
                            <>
                              <input
                                type="range"
                                min={80}
                                max={130}
                                step={5}
                                value={settings.islandSize}
                                aria-label="Size of the island in percent"
                                onChange={(e) => patch('islandSize', Number(e.target.value))}
                                onPointerDown={() => setHeld(true)}
                                style={{ '--v': (settings.islandSize - 80) / 50 } as CSSProperties}
                                className="size-slider w-[200px]"
                              />
                              <span className="tabular-nums-tight w-9 text-right text-[12.5px] font-semibold text-white/95">
                                {settings.islandSize}%
                              </span>
                            </>
                          }
                        />
                      </Group>

                      <Group title="Opening and closing">
                        <SettingRow
                          title="Keyboard shortcut"
                          subtitle="Opens and closes the island from anywhere"
                          right={
                            <span
                              className="rounded-[8px] bg-[#1A1A20] px-2.5 py-1 text-[11px] font-medium text-white/80"
                              style={{
                                fontFamily:
                                  "'JetBrains Mono Variable', 'JetBrains Mono', monospace",
                              }}
                            >
                              Alt + Space
                            </span>
                          }
                        />
                        {toggle(
                          'hoverPeekEnabled',
                          'Peek on hover',
                          'The pill grows a little when the mouse is on it',
                        )}
                        {toggle(
                          'smartRecencyExpand',
                          'Open what just happened',
                          'Off: it always opens the control center',
                        )}
                        {toggle(
                          'collapseOnOutsideClick',
                          'Close on a click elsewhere',
                          'Also closes alerts that are showing',
                        )}
                      </Group>

                      <Group title="Small pill">
                        <ChoiceRow
                          title="Hide after"
                          subtitle="Move the mouse to the top centre of the screen to bring it back"
                          layoutId="idleHidePill"
                          value={settings.idleHide}
                          options={[
                            { value: '3', label: '3 sec' },
                            { value: '10', label: '10 sec' },
                            { value: '30', label: '30 sec' },
                            { value: 'never', label: 'Never' },
                          ]}
                          onChange={(v) => patch('idleHide', v)}
                        />
                        {settings.idleHide !== 'never' &&
                          toggle(
                            'stayForMusic',
                            'Stay while music plays',
                            'With YT Music, Spotify and other music services',
                          )}
                      </Group>

                      <Group title="Clock">
                        <ChoiceRow
                          title="Format"
                          subtitle={settings.clockFormat === '12h' ? 'Like 1:15 PM' : 'Like 13:15'}
                          layoutId="clockFormatPill"
                          value={settings.clockFormat}
                          options={[
                            { value: '12h', label: '12-hour' },
                            { value: '24h', label: '24-hour' },
                          ]}
                          onChange={(v) => patch('clockFormat', v)}
                        />
                        {toggle(
                          'showClockSeconds',
                          'Show seconds',
                          'On the pill and in the open island',
                        )}
                      </Group>

                      <Group title="Control center">
                        <ChoiceRow
                          title="Temperature"
                          subtitle="Weather data by Open-Meteo.com"
                          layoutId="temperatureUnitPill"
                          value={settings.temperatureUnit}
                          options={[
                            { value: 'celsius', label: 'Celsius' },
                            { value: 'fahrenheit', label: 'Fahrenheit' },
                          ]}
                          onChange={(v) => patch('temperatureUnit', v)}
                        />
                      </Group>
                    </>
                  )}

                  {section === 'appearance' && (
                    <>
                      <Group title="Visual quality">
                        <ChoiceRow
                          title="Preset"
                          subtitle={QUALITY_COPY[settings.qualityPreset]}
                          layoutId="qualityPresetPill"
                          value={settings.qualityPreset}
                          options={[
                            { value: 'lite', label: 'Lite' },
                            { value: 'balanced', label: 'Balanced' },
                            { value: 'extreme', label: 'Extreme' },
                            { value: 'custom', label: 'Custom' },
                          ]}
                          onChange={(v) => patch('qualityPreset', v)}
                        />
                        {custom && (
                          <SettingRow
                            title="Start Custom from"
                            subtitle="Replaces your own choices, here and in Music"
                            right={(['lite', 'balanced', 'extreme'] as const).map((preset) => (
                              <SmallButton
                                key={preset}
                                onClick={() => patch('customGraphics', PRESETS[preset])}
                              >
                                <span className="capitalize">{preset}</span>
                              </SmallButton>
                            ))}
                          />
                        )}
                      </Group>

                      {custom && <CustomLook value={graphics} set={setGraphics} />}

                      <Group title="Battery">
                        {toggle(
                          'saveOnBattery',
                          'Save power while unplugged',
                          'Half the refresh rate, slower glass and no music effect',
                        )}
                      </Group>
                    </>
                  )}

                  {section === 'music' && (
                    <>
                      <Group title="Music effect">
                        {custom && (
                          <SettingRow
                            title="Move with music"
                            subtitle="Part of your Custom look"
                            right={
                              <ToggleSwitch
                                checked={graphics.thump}
                                onChange={(thump) => setGraphics({ thump })}
                                label="Move with music"
                              />
                            }
                          />
                        )}
                        {effectOn && (
                          <ChoiceRow
                            title="Effect"
                            subtitle={
                              settings.musicEffect === 'waves'
                                ? "A glow in the cover's colour rolls along the small pill and the Media tab"
                                : settings.qualityPreset === 'lite' ||
                                    settings.qualityPreset === 'balanced'
                                  ? 'Thump needs the Extreme or Custom look. Waves always works'
                                  : settings.musicEffect === 'both'
                                    ? 'The island pushes out on every beat while the glow rolls along the bottom'
                                    : 'The whole island pushes out on every beat'
                            }
                            layoutId="musicEffectPill"
                            value={settings.musicEffect}
                            options={[
                              { value: 'thump', label: 'Thump' },
                              { value: 'waves', label: 'Waves' },
                              { value: 'both', label: 'Both' },
                            ]}
                            onChange={(v) => patch('musicEffect', v)}
                          />
                        )}
                        {custom && effectOn && (
                          <ChoiceRow
                            title="Strength"
                            subtitle="How far each beat pushes the island or lifts the waves"
                            layoutId="thumpStrengthPill"
                            value={graphics.thumpStrength}
                            options={[
                              { value: 'soft', label: 'Soft' },
                              { value: 'normal', label: 'Normal' },
                              { value: 'strong', label: 'Strong' },
                            ]}
                            onChange={(thumpStrength) => setGraphics({ thumpStrength })}
                          />
                        )}
                        {custom && effectOn && settings.musicEffect !== 'waves' && (
                          <SettingRow
                            title="Cover punch"
                            subtitle="The album cover jumps along"
                            right={
                              <ToggleSwitch
                                checked={graphics.thumpCover}
                                onChange={(thumpCover) => setGraphics({ thumpCover })}
                                label="Cover punch"
                              />
                            }
                          />
                        )}
                        {custom &&
                          effectOn &&
                          settings.musicEffect !== 'waves' &&
                          graphics.glass && (
                            <SettingRow
                              title="Beat light"
                              subtitle="The rim of the glass lights up on each beat"
                              right={
                                <ToggleSwitch
                                  checked={graphics.thumpLight}
                                  onChange={(thumpLight) => setGraphics({ thumpLight })}
                                  label="Beat light"
                                />
                              }
                            />
                          )}
                        {effectOn &&
                          toggle(
                            'breatheWithYoutube',
                            'Also with YouTube videos',
                            'Music services like YT Music and Spotify always count',
                          )}
                      </Group>

                      <Group title="Media tab">
                        {toggle(
                          'showLyrics',
                          'Lyrics',
                          "For music services. Sends the song's title, artist and length to lrclib.net",
                        )}
                        {custom && (
                          <ChoiceRow
                            title="Album cover"
                            subtitle="Beside the title, or blurred behind it"
                            layoutId="mediaArtPill"
                            value={graphics.mediaArt}
                            options={[
                              { value: 'card', label: 'Beside' },
                              { value: 'background', label: 'Blurred' },
                            ]}
                            onChange={(mediaArt) => setGraphics({ mediaArt })}
                          />
                        )}
                      </Group>

                      <Group title="What shows up">
                        {toggle(
                          'detectDesktopPlayersFallback',
                          'VLC and other desktop players',
                          'Also mpv, MPC and PotPlayer',
                        )}
                        {toggle(
                          'ignoreFeedAutoplay',
                          'Skip videos that play by themselves',
                          'In YouTube and Instagram feeds. What you open still shows',
                        )}
                      </Group>
                    </>
                  )}

                  {section === 'notifications' && (
                    <>
                      <Group title="Where they show">
                        {toggle(
                          'windaiOnlyNotifications',
                          'Only in WindAI',
                          "Hides Windows' own banners while WindAI runs",
                        )}
                        {toggle(
                          'quietInFullscreen',
                          'No interruptions in fullscreen',
                          'For games and movies: the pill hides, and messages wait in the Inbox',
                        )}
                        {toggle(
                          'quietPhoneChats',
                          'Quiet while I chat on my phone',
                          'WhatsApp and Instagram, when open in Chrome: messages you read there do not pop up. What you leave unread shows after 10 seconds',
                        )}
                      </Group>

                      <Group title="Alerts">
                        <ChoiceRow
                          title="How long they stay"
                          subtitle="For everything that pops up in the island"
                          layoutId="glimpsePresetPill"
                          value={settings.glimpseDurationPreset}
                          options={[
                            { value: 'snappy', label: 'Shorter' },
                            { value: 'default', label: 'Normal' },
                            { value: 'relaxed', label: 'Longer' },
                          ]}
                          onChange={(v) => patch('glimpseDurationPreset', v)}
                        />
                        {toggle(
                          'nativeProgressAlerts',
                          'File progress',
                          'Copies in File Explorer, 7-Zip and WinRAR',
                        )}
                      </Group>

                      <Group title="Messages">
                        {toggle(
                          'inlineRepliesEnabled',
                          'Quick replies',
                          'Answer WhatsApp, Instagram and Telegram in the island',
                        )}
                        {toggle(
                          'interactiveExtraHold',
                          'More time to reply',
                          'Messages you can answer stay 2 seconds longer',
                        )}
                      </Group>
                    </>
                  )}

                  {section === 'connections' && (
                    <>
                      <Group title="Browser">
                        <SettingRow
                          icon={
                            chromeIcon ? (
                              <img
                                src={chromeIcon}
                                alt=""
                                draggable={false}
                                className="h-7 w-7 object-contain"
                              />
                            ) : (
                              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#1C1C22] text-[12px] font-bold text-white/80">
                                C
                              </span>
                            )
                          }
                          title="Chrome extension"
                          subtitle={
                            <Connection on={status?.chromeBridgeConnected}>
                              Downloads, media and messages
                            </Connection>
                          }
                          right={
                            <>
                              <SmallButton
                                onClick={handleCopyExtPath}
                                title={status?.chromeExtensionPath}
                              >
                                {copiedExt ? (
                                  <Check
                                    size={11}
                                    weight="bold"
                                    className="text-[#30D158]"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Copy size={11} weight="bold" aria-hidden="true" />
                                )}
                                {copiedExt ? 'Copied' : 'Copy path'}
                              </SmallButton>
                              <SmallButton onClick={() => void openPathInExplorer('chrome-ext')}>
                                <FolderOpen size={12} weight="fill" aria-hidden="true" />
                                Open folder
                              </SmallButton>
                            </>
                          }
                        />
                      </Group>

                      <Group title="Coding agents, shown in the Build tab">
                        <SettingRow
                          icon={<AgentLogo agent="claude" size={28} />}
                          title="Claude Code"
                          subtitle={
                            claudeFailed ? (
                              <span role="alert" className="text-[#FF6961]">
                                Could not change ~/.claude/settings.json
                              </span>
                            ) : (
                              <Connection on={status?.claudeConfigured}>
                                Adds hooks to ~/.claude/settings.json
                              </Connection>
                            )
                          }
                          right={
                            <SmallButton disabled={!status} onClick={handleClaude}>
                              {status?.claudeConfigured ? 'Disconnect' : 'Connect'}
                            </SmallButton>
                          }
                        />
                        <SettingRow
                          icon={<AntigravityLogo size={28} />}
                          title="Google Antigravity"
                          subtitle={
                            syncState === 'err' ? (
                              <span role="alert" className="text-[#FF6961]">
                                Could not change its settings
                              </span>
                            ) : (
                              <Connection on={status?.antigravityConfigured}>
                                Adds WindAI to its MCP servers
                              </Connection>
                            )
                          }
                          right={
                            <SmallButton onClick={handleSyncMcp}>
                              {syncState === 'ok' && (
                                <Check
                                  size={11}
                                  weight="bold"
                                  className="text-[#30D158]"
                                  aria-hidden="true"
                                />
                              )}
                              {syncState === 'ok'
                                ? 'Done'
                                : status?.antigravityConfigured
                                  ? 'Connect again'
                                  : 'Connect'}
                            </SmallButton>
                          }
                        />
                      </Group>
                    </>
                  )}
                </motion.div>
              </AnimatePresence>
            </main>
            <footer className="flex shrink-0 items-center gap-2 pt-3">
              <p role="status" className="m-0 flex-1 px-1 text-[11.5px] text-white/45">
                {unsaved && (saveFailed ? 'Could not save. Try again' : 'Unsaved changes')}
              </p>
              <DraftButton disabled={!unsaved} onClick={discard}>
                Cancel
              </DraftButton>
              <DraftButton primary disabled={!unsaved} onClick={() => void save()}>
                Save
              </DraftButton>
            </footer>
          </div>
        </div>

        {askBeforeClose && (
          <UnsavedDialog
            leaving={!visible}
            onStay={() => setAskBeforeClose(false)}
            onDiscard={() => void closeNow()}
            onSave={() => void save().then((ok) => (ok ? void closeNow() : setAskBeforeClose(false)))}
          />
        )}
      </div>
    </div>
  );
}
