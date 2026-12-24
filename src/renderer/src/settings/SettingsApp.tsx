import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  Check,
  Copy,
  FolderOpen,
  GearSix,
  Minus,
  Play,
  SlidersHorizontal,
  Sparkle,
  Waveform,
  X,
} from '@phosphor-icons/react';
import type { AppSettings, Graphics, IntegrationsStatus, QualityPreset } from '@shared/types';
import {
  getAppSettings,
  getIntegrationsStatus,
  onSettingsUpdated,
  openPathInExplorer,
  previewStartupGreeting,
  syncAntigravityMcp,
  updateAppSettings,
} from '../../tauriBridge';
import { AntigravityLogo } from '../components/AntigravityLogo';
import { PRESETS } from '../graphics';
import { hasChanges, rebase } from './draft';
import { UpdateButton, useUpdate } from './UpdateRow';

type SettingsSection = 'general' | 'appearance' | 'notifications' | 'integrations';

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
  inlineRepliesEnabled: true,
  interactiveExtraHold: true,
  collapseOnOutsideClick: true,
  nativeProgressAlerts: true,
  detectDesktopPlayersFallback: true,
  ignoreFeedAutoplay: true,
  breatheWithYoutube: false,
  musicEffect: 'thump',
  customGraphics: PRESETS.extreme,
  saveOnBattery: false,
  idleHide: '3',
  stayForMusic: false,
};

const NAV_ITEMS: Array<{
  id: SettingsSection;
  label: string;
  icon: typeof GearSix;
}> = [
  { id: 'general', label: 'General', icon: GearSix },
  { id: 'appearance', label: 'Appearance', icon: Sparkle },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'integrations', label: 'Media & Links', icon: Waveform },
];

const QUALITY_COPY: Record<QualityPreset, string> = {
  lite: 'Current animations (60fps), lowest resource usage',
  balanced: 'Matches screen refresh rate with fluid spring bounce',
  extreme:
    'Balanced physics + Apple-inspired Liquid Glass optics. Live behind-window Liquid Glass refraction (hidden from Windows screenshots while active)',
  custom: 'Your own mix. Choose every effect below',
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
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[13px] font-medium leading-tight text-white/95">{title}</p>
        {subtitle ? (
          <p className="m-0 mt-0.5 text-[11.5px] leading-snug wrap-anywhere text-white/45">{subtitle}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{right}</div>
    </div>
  );
}

function SectionCard({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-white/[0.06] overflow-hidden rounded-[18px] bg-[#0E0E11]">
      {children}
    </div>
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

/** A segmented control under its own title, for choices too wide to sit beside it. */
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
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2.5 px-4 py-3">
      <div>
        <p className="m-0 text-[13px] font-medium leading-tight text-white/95">{title}</p>
        <p className="m-0 mt-0.5 text-[11.5px] leading-snug text-white/45">{subtitle}</p>
      </div>
      <SegmentedPill {...pill} />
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

function CustomGraphics({
  value,
  musicEffect,
  onChange,
}: {
  value: Graphics;
  musicEffect: AppSettings['musicEffect'];
  onChange: (next: Graphics) => void;
}) {
  const hz = useScreenHz();
  const set = (part: Partial<Graphics>) => onChange({ ...value, ...part });
  const rate = (name: string, divider: number) =>
    hz ? `${name} \u00b7 ${Math.round(hz / divider)} Hz` : name;

  return (
    <>
      <SectionCard>
        <SettingRow
          title="Start from a preset"
          subtitle="Replaces every choice below"
          right={(['lite', 'balanced', 'extreme'] as const).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => onChange(PRESETS[preset])}
              className="h-7 cursor-pointer rounded-full border-0 bg-[#1B1B22] px-2.5 text-[11.5px] font-medium text-white/85 capitalize transition-colors hover:bg-[#262630] hover:text-white"
            >
              {preset}
            </button>
          ))}
        />
      </SectionCard>

      <SectionCard>
        <ChoiceRow
          title="Motion"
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
          title="Animation refresh rate"
          subtitle="Lower uses less CPU, higher looks smoother"
          layoutId="frameRatePill"
          value={value.frameRate}
          options={[
            { value: 'third', label: rate('Third', 3) },
            { value: 'half', label: rate('Half', 2) },
            { value: 'full', label: rate('Full', 1) },
          ]}
          onChange={(frameRate) => set({ frameRate })}
        />
      </SectionCard>

      <SectionCard>
        <SettingRow
          title="Liquid Glass"
          subtitle="See through the island. Hides it from screenshots while on"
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
            title="Glass tint"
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
            title="Glass background refresh"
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
      </SectionCard>

      <SectionCard>
        <SettingRow
          title="Move with music"
          subtitle="Uses the music effect you picked above"
          right={
            <ToggleSwitch
              checked={value.thump}
              onChange={(thump) => set({ thump })}
              label="Move with music"
            />
          }
        />
        {value.thump && (
          <ChoiceRow
            title="Music effect strength"
            subtitle="How far each beat pushes the island or lifts the waves"
            layoutId="thumpStrengthPill"
            value={value.thumpStrength}
            options={[
              { value: 'soft', label: 'Soft' },
              { value: 'normal', label: 'Normal' },
              { value: 'strong', label: 'Strong' },
            ]}
            onChange={(thumpStrength) => set({ thumpStrength })}
          />
        )}
        {value.thump && musicEffect !== 'waves' && (
          <SettingRow
            title="Cover punch"
            subtitle="Album art and the collapsed pill's content jump along"
            right={
              <ToggleSwitch
                checked={value.thumpCover}
                onChange={(thumpCover) => set({ thumpCover })}
                label="Cover punch"
              />
            }
          />
        )}
        {value.thump && musicEffect !== 'waves' && value.glass && (
          <SettingRow
            title="Beat light"
            subtitle="The rim of the glass lights up on each beat"
            right={
              <ToggleSwitch
                checked={value.thumpLight}
                onChange={(thumpLight) => set({ thumpLight })}
                label="Beat light"
              />
            }
          />
        )}
        <ChoiceRow
          title="Media artwork"
          subtitle="A sharp cover beside the title, or blurred behind the player"
          layoutId="mediaArtPill"
          value={value.mediaArt}
          options={[
            { value: 'card', label: 'Cover card' },
            { value: 'background', label: 'Blurred background' },
          ]}
          onChange={(mediaArt) => set({ mediaArt })}
        />
      </SectionCard>
    </>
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
  onStay,
  onDiscard,
  onSave,
}: {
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
        className="m-auto w-[320px] rounded-[20px] border-0 bg-[#16161B] p-5 text-white/95 shadow-[0_12px_32px_rgba(0,0,0,0.5)] backdrop:bg-transparent"
      >
        <h2 id="unsaved-title" className="m-0 text-[14px] font-semibold">
          You have some unsaved changes
        </h2>
        <p className="m-0 mt-1.5 text-[12px] leading-snug text-white/50">
          Save them, or cancel them and close Settings.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <DraftButton onClick={onDiscard}>Cancel</DraftButton>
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
  // `draft` is what the page shows; nothing applies until it is saved.
  const [{ saved, draft: settings }, setSettings] = useState({
    saved: DEFAULT_SETTINGS,
    draft: DEFAULT_SETTINGS,
  });
  const unsaved = hasChanges(settings, saved);
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  const [saveFailed, setSaveFailed] = useState(false);
  const [askBeforeClose, setAskBeforeClose] = useState(false);
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  const [chromeIcon, setChromeIcon] = useState<string | null>(null);
  const [agIcon, setAgIcon] = useState<string | null>(null);
  const [copiedExt, setCopiedExt] = useState(false);
  const [syncState, setSyncState] = useState<'idle' | 'ok' | 'err'>('idle');
  const [previewing, setPreviewing] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const update = useUpdate();

  useEffect(() => {
    const accept = (next: AppSettings) =>
      setSettings((s) => ({ saved: next, draft: rebase(s.draft, s.saved, next) }));
    void getAppSettings().then(accept).catch(() => {});
    void getIntegrationsStatus().then(setStatus).catch(() => {});
    void window.islandAPI
      .getInitialState()
      .then((init) => {
        setChromeIcon(init.chromeIconDataUrl ?? null);
        setAgIcon(init.antigravityIconDataUrl ?? null);
      })
      .catch(() => {});

    const unsub = onSettingsUpdated(accept);
    // Also covers Alt+F4 and closing from the taskbar.
    const win = getCurrentWindow();
    const unlisten = win.onCloseRequested((event) => {
      if (!unsavedRef.current) return;
      event.preventDefault();
      setAskBeforeClose(true);
      void win.unminimize().catch(() => {});
      void win.setFocus().catch(() => {});
    });
    const interval = setInterval(() => {
      void getIntegrationsStatus().then(setStatus).catch(() => {});
    }, 3000);

    return () => {
      unsub();
      void unlisten.then((off) => off());
      clearInterval(interval);
    };
  }, []);

  const patch = <K extends keyof AppSettings>(key: K, val: AppSettings[K]) =>
    setSettings((s) => ({ ...s, draft: { ...s.draft, [key]: val } }));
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
    void getCurrentWindow().close().catch(() => {});
  };

  const closeNow = () => {
    void getCurrentWindow().destroy().catch(() => {});
  };

  const handleMinimize = () => {
    void getCurrentWindow().minimize().catch(() => {});
  };

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, a')) return;
    void getCurrentWindow().startDragging().catch(() => {});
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
      void getIntegrationsStatus().then(setStatus).catch(() => {});
      setTimeout(() => setSyncState('idle'), 1800);
    });
  };

  const handlePreviewGreeting = () => {
    setPreviewing(true);
    void previewStartupGreeting(name).finally(() => {
      setTimeout(() => setPreviewing(false), 600);
    });
  };

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-transparent p-[28px] select-none">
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
            <SlidersHorizontal size={15} weight="fill" className="text-[#0A84FF]" aria-hidden="true" />
            <span
              className="text-[14px] font-bold tracking-[-0.02em] text-white/95"
              style={{ fontFamily: "'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', sans-serif" }}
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
                  onClick={() => setSection(item.id)}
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
                {status && `v${status.appVersion}`}
              </p>
            </div>
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            {/* Right Scrollable Content */}
            <main className="island-scroll min-h-0 flex-1 overflow-y-auto pr-0.5">
              <AnimatePresence mode="wait" initial={false}>
                {section === 'general' && (
                  <motion.div
                    key="general"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="flex flex-col gap-3"
                  >
                    <SectionCard>
                      <SettingRow
                        title="Your name"
                        subtitle="Used in the startup greetings"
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
                      <SettingRow
                        title="Launch at Windows startup"
                        subtitle="Start WindAI automatically when you sign in"
                        right={
                          <ToggleSwitch
                            checked={settings.launchAtStartup}
                            onChange={(v) => patch('launchAtStartup', v)}
                            label="Launch at Windows startup"
                          />
                        }
                      />
                      <SettingRow
                        title="Startup greeting"
                        subtitle="Play a brief animated greeting on cold launch"
                        right={
                          <>
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.94 }}
                              onClick={handlePreviewGreeting}
                              disabled={previewing}
                              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#1B1B22] px-2.5 text-[11.5px] font-medium text-white/85 transition-colors hover:bg-[#262630] hover:text-white disabled:opacity-50"
                            >
                              <Play size={11} weight="fill" aria-hidden="true" />
                              <span>Preview</span>
                            </motion.button>
                            <ToggleSwitch
                              checked={settings.startupGreetingEnabled}
                              onChange={(v) => patch('startupGreetingEnabled', v)}
                              label="Startup greeting"
                            />
                          </>
                        }
                      />
                      <SettingRow
                        title="Smart recency auto-expand"
                        subtitle="Open straight to your most recent activity"
                        right={
                          <ToggleSwitch
                            checked={settings.smartRecencyExpand}
                            onChange={(v) => patch('smartRecencyExpand', v)}
                            label="Smart recency auto-expand"
                          />
                        }
                      />
                      <SettingRow
                        title="Global shortcut"
                        subtitle="Toggle the Dynamic Island from anywhere"
                        right={
                          <span
                            className="rounded-[8px] bg-[#1A1A20] px-2.5 py-1 text-[11px] font-medium text-white/80"
                            style={{
                              fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', monospace",
                            }}
                          >
                            Alt + Space
                          </span>
                        }
                      />
                    </SectionCard>

                    <SectionCard>
                      <SettingRow
                        title="Your data"
                        subtitle={status?.dataDir ?? 'AppData\\Roaming\\WindAI'}
                        right={
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.95 }}
                            onClick={() => void openPathInExplorer('data')}
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#1B1B22] px-3 text-[11.5px] font-medium text-white/85 transition-colors hover:bg-[#262630] hover:text-white"
                          >
                            <FolderOpen size={12} weight="fill" aria-hidden="true" />
                            <span>Open Data Folder</span>
                          </motion.button>
                        }
                      />
                      <SettingRow
                        title="Reset all settings"
                        subtitle="Back to defaults. Keeps your name, tasks and the startup choice"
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
                    </SectionCard>

                    <SectionCard>
                      <SettingRow
                        title={status ? `WindAI v${status.appVersion}` : 'WindAI'}
                        subtitle={update.text}
                        right={<UpdateButton {...update} />}
                      />
                    </SectionCard>
                  </motion.div>
                )}

                {section === 'appearance' && (
                  <motion.div
                    key="appearance"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="flex flex-col gap-3"
                  >
                    <div className="flex flex-col gap-3 rounded-[18px] bg-[#0E0E11] p-4">
                      <div>
                        <p className="m-0 text-[13px] font-semibold text-white/95">
                          Visual Quality
                        </p>
                        <p aria-live="polite" className="m-0 mt-0.5 text-[11.5px] text-white/45">
                          {QUALITY_COPY[settings.qualityPreset]}
                        </p>
                      </div>
                      <SegmentedPill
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
                    </div>

                    <SectionCard>
                      <ChoiceRow
                        title="Music effect"
                        subtitle={
                          settings.musicEffect === 'waves'
                            ? "A glow in the cover's colour rolls along the small pill and the Media tab"
                            : settings.qualityPreset === 'lite' || settings.qualityPreset === 'balanced'
                              ? 'Thump plays in Extreme and Custom only. Waves works in every preset'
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
                    </SectionCard>

                    {settings.qualityPreset === 'custom' && (
                      <CustomGraphics
                        musicEffect={settings.musicEffect}
                        value={settings.customGraphics}
                        onChange={(v) => patch('customGraphics', v)}
                      />
                    )}

                    <SectionCard>
                      <SettingRow
                        title="Save power on battery"
                        subtitle="Half the refresh rate, slower glass and no music effect while unplugged"
                        right={
                          <ToggleSwitch
                            checked={settings.saveOnBattery}
                            onChange={(v) => patch('saveOnBattery', v)}
                            label="Save power on battery"
                          />
                        }
                      />
                      <ChoiceRow
                        title="Hide the collapsed pill after"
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
                      {settings.idleHide !== 'never' && (
                        <SettingRow
                          title="Stay visible while music plays"
                          subtitle="Keeps the collapsed pill on screen with YT Music, Spotify and similar"
                          right={
                            <ToggleSwitch
                              checked={settings.stayForMusic}
                              onChange={(v) => patch('stayForMusic', v)}
                              label="Stay visible while music plays"
                            />
                          }
                        />
                      )}
                    </SectionCard>

                    <SectionCard>
                      <div className="flex flex-col gap-2.5 px-4 py-3">
                        <div>
                          <p className="m-0 text-[13px] font-medium leading-tight text-white/95">
                            Clock format
                          </p>
                          <p className="m-0 mt-0.5 text-[11.5px] leading-snug text-white/45">
                            {settings.clockFormat === '12h' ? 'Example: 1:15 PM' : 'Example: 13:15'}
                          </p>
                        </div>
                        <SegmentedPill
                          layoutId="clockFormatPill"
                          value={settings.clockFormat}
                          options={[
                            { value: '12h', label: '12-Hour' },
                            { value: '24h', label: '24-Hour' },
                          ]}
                          onChange={(v) => patch('clockFormat', v)}
                        />
                      </div>
                      <SettingRow
                        title="Show seconds"
                        subtitle="Display live seconds on the pill and header"
                        right={
                          <ToggleSwitch
                            checked={settings.showClockSeconds}
                            onChange={(v) => patch('showClockSeconds', v)}
                            label="Show seconds"
                          />
                        }
                      />
                      <SettingRow
                        title="Hover to peek"
                        subtitle="Expand softly when moving over the idle pill"
                        right={
                          <ToggleSwitch
                            checked={settings.hoverPeekEnabled}
                            onChange={(v) => patch('hoverPeekEnabled', v)}
                            label="Hover to peek"
                          />
                        }
                      />
                    </SectionCard>

                    <div className="flex flex-col gap-2.5 rounded-[18px] bg-[#0E0E11] p-4">
                      <div>
                        <p className="m-0 text-[13px] font-medium text-white/95">Glimpse duration</p>
                        <p className="m-0 mt-0.5 text-[11.5px] text-white/45">
                          Control how long transient live glimpses stay visible
                        </p>
                      </div>
                      <SegmentedPill
                        layoutId="glimpsePresetPill"
                        value={settings.glimpseDurationPreset}
                        options={[
                          { value: 'snappy', label: 'Snappy' },
                          { value: 'default', label: 'Default' },
                          { value: 'relaxed', label: 'Relaxed' },
                        ]}
                        onChange={(v) => patch('glimpseDurationPreset', v)}
                      />
                    </div>
                  </motion.div>
                )}

                {section === 'notifications' && (
                  <motion.div
                    key="notifications"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="flex flex-col gap-3"
                  >
                    <SectionCard>
                      <SettingRow
                        title="WindAI-Only notifications"
                        subtitle="Suppress duplicate Windows corner banners while running"
                        right={
                          <ToggleSwitch
                            checked={settings.windaiOnlyNotifications}
                            onChange={(v) => patch('windaiOnlyNotifications', v)}
                            label="WindAI-Only notifications"
                          />
                        }
                      />
                      <SettingRow
                        title="Inline quick replies"
                        subtitle="Reply directly to WhatsApp, Instagram, and Telegram"
                        right={
                          <ToggleSwitch
                            checked={settings.inlineRepliesEnabled}
                            onChange={(v) => patch('inlineRepliesEnabled', v)}
                            label="Inline quick replies"
                          />
                        }
                      />
                      <SettingRow
                        title="Extra hold for interactive alerts (+2s)"
                        subtitle="Keep reply-capable notification glimpses up longer"
                        right={
                          <ToggleSwitch
                            checked={settings.interactiveExtraHold}
                            onChange={(v) => patch('interactiveExtraHold', v)}
                            label="Extra hold for interactive alerts"
                          />
                        }
                      />
                      <SettingRow
                        title="Collapse glimpse on outside click"
                        subtitle="Dismiss live glimpses or expanded panel when clicking away"
                        right={
                          <ToggleSwitch
                            checked={settings.collapseOnOutsideClick}
                            onChange={(v) => patch('collapseOnOutsideClick', v)}
                            label="Collapse glimpse on outside click"
                          />
                        }
                      />
                      <SettingRow
                        title="Native file & archive progress"
                        subtitle="Track File Explorer, 7-Zip, and WinRAR operations"
                        right={
                          <ToggleSwitch
                            checked={settings.nativeProgressAlerts}
                            onChange={(v) => patch('nativeProgressAlerts', v)}
                            label="Native file and archive progress"
                          />
                        }
                      />
                    </SectionCard>
                  </motion.div>
                )}

                {section === 'integrations' && (
                  <motion.div
                    key="integrations"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="flex flex-col gap-3"
                  >
                    <SectionCard>
                      <SettingRow
                        title="VLC & desktop players (WASAPI)"
                        subtitle="Detect non-GSMTC players like VLC, mpv, MPC, and PotPlayer"
                        right={
                          <ToggleSwitch
                            checked={settings.detectDesktopPlayersFallback}
                            onChange={(v) => patch('detectDesktopPlayersFallback', v)}
                            label="VLC and desktop players fallback"
                          />
                        }
                      />
                      <SettingRow
                        title="Ignore YouTube & Instagram feed autoplay"
                        subtitle="Only surface dedicated videos, Shorts, Reels, and posts"
                        right={
                          <ToggleSwitch
                            checked={settings.ignoreFeedAutoplay}
                            onChange={(v) => patch('ignoreFeedAutoplay', v)}
                            label="Ignore YouTube and Instagram feed autoplay"
                          />
                        }
                      />
                      <SettingRow
                        title="Music effect with YouTube videos"
                        subtitle="YT Music, Spotify and other music services always count. Turn on to include YouTube."
                        right={
                          <ToggleSwitch
                            checked={settings.breatheWithYoutube}
                            onChange={(v) => patch('breatheWithYoutube', v)}
                            label="Music effect with YouTube videos"
                          />
                        }
                      />
                    </SectionCard>

                    {/* Chrome Extension Card */}
                    <div className="flex flex-col gap-3 rounded-[18px] bg-[#0E0E11] p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {chromeIcon ? (
                            <img
                              src={chromeIcon}
                              alt=""
                              aria-hidden="true"
                              draggable={false}
                              className="h-8 w-8 shrink-0 object-contain"
                            />
                          ) : (
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#1C1C22] text-[12px] font-bold text-white/80">
                              C
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="m-0 text-[13px] font-semibold text-white/95">
                              Chrome Extension
                            </p>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <span
                                className={`h-[6px] w-[6px] rounded-full ${
                                  status?.chromeBridgeConnected ? 'bg-[#30D158]' : 'bg-white/30'
                                }`}
                              />
                              <span
                                className={`text-[11.5px] font-medium ${
                                  status?.chromeBridgeConnected ? 'text-[#30D158]' : 'text-white/45'
                                }`}
                              >
                                {status?.chromeBridgeConnected ? 'Connected' : 'Disconnected'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.94 }}
                            onClick={handleCopyExtPath}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#1B1B22] px-2.5 text-[11.5px] font-medium text-white/85 transition-colors hover:bg-[#262630]"
                          >
                            {copiedExt ? (
                              <>
                                <Check size={11} weight="bold" className="text-[#30D158]" />
                                <span className="text-[#30D158]">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={11} weight="bold" />
                                <span>Copy Path</span>
                              </>
                            )}
                          </motion.button>
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.94 }}
                            onClick={() => void openPathInExplorer('chrome-ext')}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#1B1B22] px-2.5 text-[11.5px] font-medium text-white/85 transition-colors hover:bg-[#262630]"
                          >
                            <FolderOpen size={11} weight="fill" />
                            <span>Open Folder</span>
                          </motion.button>
                        </div>
                      </div>
                      {status?.chromeExtensionPath && (
                        <p
                          className="m-0 truncate rounded-[10px] bg-[#16161B] px-2.5 py-1.5 text-[10.5px] text-white/45"
                          style={{
                            fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', monospace",
                          }}
                        >
                          {status.chromeExtensionPath}
                        </p>
                      )}
                    </div>

                    {/* Antigravity MCP Card */}
                    <div className="flex items-center justify-between gap-3 rounded-[18px] bg-[#0E0E11] p-4">
                      <div className="flex min-w-0 items-center gap-3">
                        <AntigravityLogo size={28} iconDataUrl={agIcon} />
                        <div className="min-w-0">
                          <p className="m-0 text-[13px] font-semibold text-white/95">
                            Antigravity MCP
                          </p>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span
                              className={`h-[6px] w-[6px] rounded-full ${
                                status?.antigravityConfigured ? 'bg-[#30D158]' : 'bg-[#FF9F0A]'
                              }`}
                            />
                            <span
                              className={`text-[11.5px] font-medium ${
                                status?.antigravityConfigured ? 'text-[#30D158]' : 'text-[#FF9F0A]'
                              }`}
                            >
                              {status?.antigravityConfigured ? 'Configured' : 'Not Configured'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        onClick={handleSyncMcp}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#1B1B22] px-3 text-[11.5px] font-medium text-white/90 transition-colors hover:bg-[#262630]"
                      >
                        {syncState === 'ok' ? (
                          <>
                            <Check size={11} weight="bold" className="text-[#30D158]" />
                            <span className="text-[#30D158]">Synced</span>
                          </>
                        ) : syncState === 'err' ? (
                          <span className="text-[#FF453A]">Sync Failed</span>
                        ) : (
                          <span>Check / Sync Config</span>
                        )}
                      </motion.button>
                    </div>
                  </motion.div>
                )}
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
            onStay={() => setAskBeforeClose(false)}
            onDiscard={closeNow}
            onSave={() =>
              void save().then((ok) => (ok ? closeNow() : setAskBeforeClose(false)))
            }
          />
        )}
      </div>
    </div>
  );
}
