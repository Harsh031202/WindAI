import { flushSync } from 'react-dom';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react';
import { useClockTick } from '@renderer/hooks/useClockTick';
import { useStartupAnimationWarmup } from '@renderer/hooks/useStartupAnimationWarmup';
import {
  applyMotionPreset,
  CONTENT_SWAP_ANIMATE,
  CONTENT_SWAP_EXIT,
  CONTENT_SWAP_INITIAL,
  CONTENT_SWAP_TRANSITION,
  FLUID_SWAP_EXIT,
  FLUID_SWAP_INITIAL,
  FLUID_SWAP_TRANSITION,
  GLIMPSE_SPRING,
  GREETING_SPRING,
  ISLAND_SPRING,
} from '@renderer/motion';
import { useActivityStore } from '@renderer/store/activityStore';
import { isFocusing, useFocusStore } from '@renderer/store/focusStore';
import { useShelfStore } from '@renderer/store/shelfStore';
import { useGlimpseStore } from '@renderer/store/glimpseStore';
import { useMediaStore } from '@renderer/store/mediaStore';
import { CHARGE_PILL, chargingGlimpse } from '@renderer/utils/charging';
import { playChime } from '@renderer/utils/chime';
import { newestOnly } from '@renderer/utils/newestOnly';
import { notifButtons } from '@renderer/utils/notifButtons';
import { playPixelRipple } from '@renderer/utils/pixelRipple';
import { ShellSpring, type ShellKey } from '@renderer/utils/shellSpring';
import { PAGE_WIDTH, resizeTrial, toPage, toWindow, trial } from '@renderer/utils/page';
import { useSoftBackdrop } from '@renderer/utils/softBackdrop';
import { formatClockParts } from '@renderer/utils/time';
import { changedLooks, exampleFor, fadeFor, fitBeside, sceneFor, withLooks } from '@renderer/utils/tryOut';
import type {
  AlertPayload,
  AppSettings,
  BuildSession,
  ChromeDownloadItem,
  ChromeDownloadsState,
  DownloadCommand,
  GlimpseEvent,
  MediaCommand,
  MediaSessionItem,
  NativeProgressItem,
  NotificationItem,
  TodoItem,
  UpdateTodoInput,
  VoiceShown,
} from '@shared/types';
import {
  getAppSettings,
  getBattery,
  getShelf,
  isWelcomePending,
  logPerfMetric,
  onFocusOver,
  onFullscreenQuiet,
  onIslandHoverState,
  onIslandOutsideClick,
  onNotificationEnriched,
  onReadElsewhere,
  onPreviewGreeting,
  onSettingsPreview,
  onSettingsUpdated,
  onVoiceFind,
  onVoiceShow,
  onVoiceTimer,
  onVoiceState,
  openMicrophoneSettings,
  onShelfDrag,
  onShelfDropped,
  onShelfHover,
  onShelfUpdated,
  openSettings,
  placeIsland,
  resizeIsland,
  type SettingsDraft,
  playScreenRipple,
  reportIslandBounds,
  runFocusTimer,
  updateAppSettings,
  waitUntilSignedIn,
} from '../../tauriBridge';
import { useMusicBreath } from '@renderer/hooks/useMusicBreath';
import { useVoice } from '@renderer/hooks/useVoice';
import { EXAMPLE_ID, exampleSession } from '@renderer/utils/exampleSong';
import { isMusicService, musicPlayers, musicPlayersOn } from '@renderer/utils/musicSource';
import { PRESETS, resolveGraphics, useOnBattery } from '@renderer/graphics';
import { setFrameRate } from '@renderer/frameRate';
import { agentAccent } from './AgentLogo';
import { AlertView } from './AlertView';
import { readControls } from './ControlPanel';
import {
  ExpandedView,
  LONG_SIZE,
  PAGER_HEIGHT,
  PANEL_HEIGHT,
  type FitHeights,
  type IslandTab,
} from './ExpandedView';
import { DROP_LONG, DROP_SQUARE, DropSquare } from './DropSquare';
import { GlimpseView } from './GlimpseView';
import { GreetingView } from './GreetingView';
import { HoverView } from './HoverView';
import { IdleView } from './IdleView';
import { LiquidGlass } from './LiquidGlass';
import { VoiceView, voiceSize } from './VoiceView';
import { MusicWaves } from './MusicWaves';
import { SEARCH_SIZE, SearchPanel } from './SearchPanel';
import { savedTiles } from './tileList';
import { VolumeMixer } from './VolumeMixer';
import { readCalendar } from './CalendarTile';
import { readWeather } from './WeatherTile';
import { WelcomeView, type WelcomeStep } from './WelcomeView';

type IslandViewMode =
  | 'welcome'
  | 'idle'
  | 'hover'
  | 'greeting'
  | 'glimpse'
  | 'alert'
  | 'expanded'
  | 'search'
  | 'drop'
  | 'voice';

const TOP_PAD = 12;
const LISTENING: VoiceShown = { kind: 'listening' };
const STAGE_WIDTH = 540;

const SHELL_RADIUS: Record<IslandViewMode, number> = {
  welcome: 27,
  idle: 19,
  hover: 20,
  greeting: 27,
  glimpse: 27,
  alert: 26,
  expanded: 32,
  search: 32,
  drop: 38,
  voice: 29,
};

const ALERT_DURATION_MS = 5000;
const DOWNLOAD_ALERT_DURATION_MS = 7000;
const NOTIFICATION_GLIMPSE_MS = 4500;
const NOTIFICATION_INTERACTIVE_BONUS_MS = 2000;
const MEDIA_GLIMPSE_DEBOUNCE_MS = 450;
/** The other tab is there by then, so a new look can be seen coming in. */
const TAB_MS = 350;
const FADE_OUT_MS = 200;
const FADE_IN_MS = 400;
/** Long enough for a panel that was opened over a game to shrink before the pill goes. */
const HUSH_MS = 400;
const SAMPLE_POPUP_MS = 2600;
const THUMP_STRENGTH = { soft: 0.55, normal: 1, strong: 1.5 };
const TOP_WAKE_MAX_Y = 6;
const TOP_WAKE_HALF_WIDTH = 110;
const GREETING_MIN_TOTAL_MS = 4000;
const GREETING_FADE_IN_MS = 340;
const GREETING_MS_PER_WORD = 400;
const GREETING_FADE_OUT_MS = 320;
const WELCOME_SIZE: Record<WelcomeStep, { w: number; h: number }> = {
  ask: { w: 260, h: 54 },
  name: { w: 320, h: 112 },
  nice: { w: 248, h: 54 },
  effects: { w: 440, h: 134 },
  play: { w: 392, h: 80 },
  done: { w: 248, h: 54 },
};
const WELCOME_EASE = { duration: 0.9, ease: [0.22, 1, 0.36, 1] as const };

let initialGreetingLoaded = false;
let initialGreetingText: string | null = null;

function readInitialStartupGreeting(): string | null {
  if (!initialGreetingLoaded) {
    initialGreetingLoaded = true;
    try {
      const raw = window.islandAPI.getStartupGreetingSync();
      initialGreetingText = raw && raw.trim() ? raw.trim() : null;
    } catch {
      initialGreetingText = null;
    }
  }
  return initialGreetingText;
}

function buildMediaGlimpseEvent(session: MediaSessionItem): GlimpseEvent {
  const baseId = `media:${session.id}:${session.title}:${Date.now()}`;
  const lowerLabel = session.sourceLabel.toLowerCase();
  const isYtMusic =
    session.sourceType === 'ytmusic' ||
    lowerLabel.includes('yt music') ||
    lowerLabel.includes('youtube music');
  const isYouTube =
    !isYtMusic &&
    (session.sourceType === 'youtube' || lowerLabel.includes('youtube'));

  if (isYtMusic) {
    return {
      id: baseId,
      kind: 'media_ytmusic',
      title: session.title,
      subtitle: session.artist || 'YT Music',
      accentColor: '#FF375F',
      thumbnailUrl: session.thumbnailUrl,
      targetTab: 'media',
      durationMs: 2800,
      mediaSessionId: session.id,
      playing: true,
      appIconDataUrl: session.appIconDataUrl ?? null,
    };
  }

  if (isYouTube) {
    return {
      id: baseId,
      kind: 'media_youtube',
      title: session.title,
      subtitle: session.artist || 'YouTube',
      accentColor: '#FF453A',
      thumbnailUrl: session.thumbnailUrl,
      targetTab: 'media',
      durationMs: 2800,
      mediaSessionId: session.id,
      playing: true,
      appIconDataUrl: session.appIconDataUrl ?? null,
    };
  }

  const labelLower = session.sourceLabel.toLowerCase();
  const accentColor =
    session.sourceType === 'spotify' || labelLower.includes('spotify')
      ? '#30D158'
      : session.sourceType === 'vlc' || labelLower.includes('vlc')
        ? '#FF9F0A'
        : '#0A84FF';

  return {
    id: baseId,
    kind: 'media_other',
    title: session.title,
    subtitle: session.sourceLabel,
    accentColor,
    thumbnailUrl: session.thumbnailUrl,
    targetTab: 'media',
    durationMs: 2600,
    mediaSessionId: session.id,
    playing: true,
    appIconDataUrl: session.appIconDataUrl ?? null,
  };
}

const MESSAGING_SOURCE_LABELS = new Set([
  'whatsapp',
  'telegram',
  'gmail',
  'slack',
  'web.whatsapp.com',
  'web.telegram.org',
  'mail.google.com',
  'slack.com',
]);

function isMessagingSourceSession(session: MediaSessionItem): boolean {
  const label = (session.sourceLabel || '').trim().toLowerCase();
  const id = (session.id || '').trim().toLowerCase();
  if (MESSAGING_SOURCE_LABELS.has(label)) return true;
  return (
    label.includes('whatsapp') ||
    label.includes('telegram') ||
    label.includes('gmail') ||
    label.includes('slack') ||
    id.includes('whatsapp')
  );
}

const DEFAULT_APP_SETTINGS: AppSettings = {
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

function glimpseScaleForPreset(preset: AppSettings['glimpseDurationPreset']): number {
  if (preset === 'snappy') return 0.72;
  if (preset === 'relaxed') return 1.45;
  return 1.0;
}

export function DynamicIsland() {
  const prefersReducedMotion = useReducedMotion();
  const now = useClockTick();
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const appSettingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  appSettingsRef.current = appSettings;
  /** The size the window is zoomed to. Another one is only being tried out, or about to be saved. */
  const [windowSize, setWindowSize] = useState(DEFAULT_APP_SETTINGS.islandSize);
  /** Open beside the settings to show what is being changed there. */
  const [trying, setTrying] = useState(false);
  /** Out of sight above the screen for a moment, on its way back from beside the settings. */
  const [offstage, setOffstage] = useState(false);
  const onBattery = useOnBattery();
  const graphics = resolveGraphics(appSettings, onBattery);
  const { glass } = graphics;
  const sprung = graphics.motion !== 'calm';
  applyMotionPreset(sprung);
  useLayoutEffect(() => setFrameRate(graphics.frameRate), [graphics.frameRate]);
  const clock = useMemo(
    () =>
      formatClockParts(now, {
        clockFormat: appSettings.clockFormat,
        showSeconds: appSettings.showClockSeconds,
      }),
    [appSettings.clockFormat, appSettings.showClockSeconds, now],
  );

  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [downloads, setDownloads] = useState<ChromeDownloadsState>({
    items: [],
    bridgeConnected: false,
    chromeMediaCount: 0,
  });
  const [nativeProgress, setNativeProgress] = useState<NativeProgressItem[]>([]);
  const [build, setBuild] = useState<BuildSession | null>(null);
  const [chromeIconDataUrl, setChromeIconDataUrl] = useState<string | null>(null);
  const [antigravityIconDataUrl, setAntigravityIconDataUrl] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** The search takes the place of the tabs, and starts with these words. */
  const [searching, setSearching] = useState<string | null>(null);
  if (searching !== null && !expanded) setSearching(null);
  const [voiceState, voiceWave] = useVoice();
  /** An open microphone always shows: in the search, or else as the pill. */
  const voice = voiceState?.kind !== 'behind' ? voiceState : searching === null ? LISTENING : null;
  const spokenSearchRef = useRef(false);
  const [activeTab, setActiveTab] = useState<IslandTab>('control');
  const [activeAlert, setActiveAlert] = useState<AlertPayload | null>(null);
  const [greetingText, setGreetingText] = useState<string | null>(() =>
    useActivityStore.getState().hasPlayedStartupGreeting ? null : readInitialStartupGreeting(),
  );
  const [welcome, setWelcome] = useState<WelcomeStep | null>(() =>
    isWelcomePending() ? 'ask' : null,
  );
  const [welcomeName, setWelcomeName] = useState('');
  const [startedWithGreeting] = useState<boolean>(() => greetingText !== null || welcome !== null);
  const [greetingPhase, setGreetingPhase] = useState<'enter' | 'exit'>('enter');
  /** Everything is loaded, but the user is still at the lock screen or has only just come in. */
  const [greetingHeld, setGreetingHeld] = useState(greetingText !== null);
  const [isSleeping, setIsSleeping] = useState(false);
  const [windowVisible, setWindowVisible] = useState(true);
  const [wakeNonce, setWakeNonce] = useState(0);

  const sessions = useMediaStore((s) => s.sessions);
  const selectedSessionId = useMediaStore((s) => s.selectedSessionId);
  const pendingFallbackSession = useMediaStore((s) => s.pendingFallbackSession);
  const activePlayingCount = useMediaStore((s) => s.activePlayingCount);
  const setSessions = useMediaStore((s) => s.setSessions);
  const selectSession = useMediaStore((s) => s.selectSession);
  const playExample = useMediaStore((s) => s.playExample);

  const activeGlimpse = useGlimpseStore((s) => s.activeGlimpse);
  const showGlimpse = useGlimpseStore((s) => s.showGlimpse);
  const clearGlimpse = useGlimpseStore((s) => s.clearGlimpse);

  const selectedSession = useMemo(
    () =>
      sessions.find((s) => s.id === selectedSessionId) ??
      (pendingFallbackSession && pendingFallbackSession.id === selectedSessionId
        ? pendingFallbackSession
        : null) ??
      sessions[0] ??
      null,
    [pendingFallbackSession, selectedSessionId, sessions],
  );
  const idleMedia = useMemo(() => {
    if (selectedSession && selectedSession.status === 'playing') return selectedSession;
    return sessions.find((s) => s.status === 'playing') ?? null;
  }, [selectedSession, sessions]);

  const backdropSource = expanded && activeTab === 'media' ? selectedSession : idleMedia;
  const {
    backdropUrl: mediaBackdropUrl,
    orbitalEdgeUrl: mediaOrbitalEdgeUrl,
    sharpThumbUrl,
    accentColor: mediaAccent,
  } = useSoftBackdrop(backdropSource?.thumbnailUrl);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const todoInputRef = useRef<HTMLInputElement | null>(null);
  const isPointerInsideRef = useRef(false);
  const isInputFocusedRef = useRef(false);
  const isReplyingRef = useRef(false);
  const [isReplyingInGlimpse, setIsReplyingInGlimpse] = useState(false);
  const expandedRef = useRef(false);
  const alertActiveRef = useRef(false);
  const greetingTextRef = useRef<string | null>(null);
  const welcomeRef = useRef(false);
  const tryingRef = useRef(false);
  /** Takes its new shape at once, while it cannot be seen. */
  const shellJumpsRef = useRef(false);
  const sessionsRef = useRef<MediaSessionItem[]>([]);
  const todosRef = useRef<TodoItem[]>([]);
  const notificationsRef = useRef<NotificationItem[]>([]);
  const downloadsRef = useRef<ChromeDownloadsState>({
    items: [],
    bridgeConnected: false,
    chromeMediaCount: 0,
  });
  const buildRef = useRef<BuildSession | null>(null);
  const alertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alertRemainingMsRef = useRef(ALERT_DURATION_MS);
  const alertStartedAtRef = useRef(0);
  const glimpseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glimpseRemainingMsRef = useRef(2600);
  const glimpseStartedAtRef = useRef(0);
  const greetingHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const greetingEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSleepingRef = useRef(false);
  /** Something is in fullscreen and wants no interruptions: the pill is gone and nothing pops up. */
  const [hushed, setHushed] = useState(false);
  const hushedRef = useRef(false);
  const prevViewModeRef = useRef<IslandViewMode>('idle');

  const mediaInitializedRef = useRef(false);
  const lastGlimpsedMediaRef = useRef<Map<string, string>>(new Map());
  const prevMediaStateRef = useRef<
    Map<string, { status: MediaSessionItem['status']; title: string }>
  >(new Map());
  const mediaDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const notificationsInitializedRef = useRef(false);
  const prevNotificationIdsRef = useRef<Set<string>>(new Set());

  const downloadsInitializedRef = useRef(false);
  const prevDownloadsRef = useRef<Map<number, ChromeDownloadItem>>(new Map());
  const nativeProgressInitializedRef = useRef(false);
  const prevNativeProgressRef = useRef<Map<string, NativeProgressItem>>(new Map());
  const prevBuildRef = useRef<BuildSession | null>(null);

  const upcomingGlimpsedRef = useRef<Set<string>>(new Set());
  const dueAlertedRef = useRef<Set<string>>(new Set());
  const recentNotifOriginsRef = useRef<Map<string, number>>(new Map());

  expandedRef.current = expanded;
  alertActiveRef.current = activeAlert !== null;
  greetingTextRef.current = greetingText;
  welcomeRef.current = welcome !== null;
  sessionsRef.current = sessions;
  todosRef.current = todos;
  notificationsRef.current = notifications;
  downloadsRef.current = downloads;
  buildRef.current = build;
  isSleepingRef.current = isSleeping;

  /** Something is being dragged, or has just landed. */
  const dropping = useShelfStore((s) => s.square !== null);
  const viewMode: IslandViewMode = welcome
    ? 'welcome'
    : dropping
      ? 'drop'
      : voice
        ? 'voice'
      : trying && activeGlimpse // the example for how long pop-ups stay
        ? 'glimpse'
        : trying && greetingText !== null
          ? 'greeting'
          : expanded
            ? searching !== null
              ? 'search'
              : 'expanded'
            : activeAlert
              ? 'alert'
              : activeGlimpse
                ? 'glimpse'
                : greetingText !== null
                  ? 'greeting'
                  : hovered
                    ? 'hover'
                    : 'idle';

  const outOfSight = greetingHeld && viewMode === 'greeting';

  const warmupPhase = useStartupAnimationWarmup(viewMode === 'greeting' || viewMode === 'welcome');
  const firstExpandLoggedRef = useRef(false);
  const firstCollapseLoggedRef = useRef(false);
  const perfRafIdRef = useRef<number | null>(null);
  const targetRectRef = useRef<{ x: number; y: number; w: number; h: number; r: number }>({
    x: (PAGE_WIDTH - 150) / 2,
    y: TOP_PAD,
    w: 150,
    h: 34,
    r: 17,
  });

  const measureTransitionRafGap = useCallback((label: 'first-expand' | 'first-collapse', detail: string) => {
    if (perfRafIdRef.current !== null) {
      cancelAnimationFrame(perfRafIdRef.current);
      perfRafIdRef.current = null;
    }
    const startTs = performance.now();
    let prevTs = startTs;
    let maxGapMs = 0;
    let frames = 0;

    const tick = (nowTs: number) => {
      const gap = nowTs - prevTs;
      if (frames > 0 && gap > maxGapMs) {
        maxGapMs = gap;
      }
      prevTs = nowTs;
      frames += 1;
      if (nowTs - startTs < 450) {
        perfRafIdRef.current = requestAnimationFrame(tick);
      } else {
        perfRafIdRef.current = null;
        const msg = `${label} maxGapMs=${maxGapMs.toFixed(1)} frames=${frames} ${detail}`;
        console.info(`[WindAI Perf] ${msg}`);
        logPerfMetric(msg);
      }
    };
    perfRafIdRef.current = requestAnimationFrame(tick);
  }, []);

  const clearGreetingTimers = useCallback(() => {
    if (greetingHoldTimerRef.current !== null) {
      clearTimeout(greetingHoldTimerRef.current);
      greetingHoldTimerRef.current = null;
    }
    if (greetingEndTimerRef.current !== null) {
      clearTimeout(greetingEndTimerRef.current);
      greetingEndTimerRef.current = null;
    }
  }, []);

  const cancelGreeting = useCallback(() => {
    clearGreetingTimers();
    greetingTextRef.current = null;
    setGreetingText(null);
    setGreetingPhase('enter');
    useActivityStore.getState().markStartupGreetingPlayed();
  }, [clearGreetingTimers]);

  const clearAlertTimer = useCallback(() => {
    if (alertTimerRef.current !== null) {
      clearTimeout(alertTimerRef.current);
      alertTimerRef.current = null;
    }
  }, []);

  const clearGlimpseTimer = useCallback(() => {
    if (glimpseTimerRef.current !== null) {
      clearTimeout(glimpseTimerRef.current);
      glimpseTimerRef.current = null;
    }
  }, []);

  const clearSleepTimer = useCallback(() => {
    if (sleepTimerRef.current !== null) {
      clearTimeout(sleepTimerRef.current);
      sleepTimerRef.current = null;
    }
  }, []);

  const clearMediaDebounceTimers = useCallback(() => {
    for (const timer of mediaDebounceTimersRef.current.values()) {
      clearTimeout(timer);
    }
    mediaDebounceTimersRef.current.clear();
  }, []);

  const wakeFromSleep = useCallback(() => {
    clearSleepTimer();
    if (isSleepingRef.current) {
      isSleepingRef.current = false;
      setIsSleeping(false);
      window.islandAPI.setIdleSleep(false);
    }
    setWakeNonce((n) => n + 1);
  }, [clearSleepTimer]);

  const dismissGlimpse = useCallback(() => {
    clearGlimpseTimer();
    clearGlimpse();
    if (!expandedRef.current && !alertActiveRef.current && !isPointerInsideRef.current) {
      setHovered(false);
      window.islandAPI.setIgnoreMouseEvents(true);
    }
  }, [clearGlimpse, clearGlimpseTimer]);

  const startGlimpseTimer = useCallback(
    (durationMs: number) => {
      clearGlimpseTimer();
      glimpseRemainingMsRef.current = durationMs;
      glimpseStartedAtRef.current = Date.now();
      glimpseTimerRef.current = setTimeout(() => {
        glimpseTimerRef.current = null;
        dismissGlimpse();
      }, durationMs);
    },
    [clearGlimpseTimer, dismissGlimpse],
  );

  const triggerGlimpse = useCallback(
    (event: GlimpseEvent) => {
      if (hushedRef.current || isFocusing(useFocusStore.getState())) return;
      if (expandedRef.current || alertActiveRef.current) return;
      if (welcomeRef.current || greetingTextRef.current !== null) {
        // Protect cold-launch greeting: never interrupt; queue for direct post-greeting morph.
        useGlimpseStore.getState().queuePostGreetingEvent({ kind: 'glimpse', event });
        return;
      }
      wakeFromSleep();
      const scaledDuration = Math.max(
        1200,
        Math.round(event.durationMs * glimpseScaleForPreset(appSettingsRef.current.glimpseDurationPreset)),
      );
      const scaledEvent =
        scaledDuration === event.durationMs ? event : { ...event, durationMs: scaledDuration };
      showGlimpse(scaledEvent);
      if (!isPointerInsideRef.current && !isReplyingRef.current) {
        startGlimpseTimer(scaledEvent.durationMs);
      } else {
        glimpseRemainingMsRef.current = scaledEvent.durationMs;
      }
    },
    [showGlimpse, startGlimpseTimer, wakeFromSleep],
  );

  const dismissAlert = useCallback(() => {
    clearAlertTimer();
    isPointerInsideRef.current = false;
    setActiveAlert(null);
    if (!expandedRef.current) {
      setHovered(false);
      window.islandAPI.setIgnoreMouseEvents(true);
    }
  }, [clearAlertTimer]);

  const startAlertTimer = useCallback(
    (durationMs: number) => {
      clearAlertTimer();
      alertRemainingMsRef.current = durationMs;
      alertStartedAtRef.current = Date.now();
      alertTimerRef.current = setTimeout(() => {
        alertTimerRef.current = null;
        dismissAlert();
      }, durationMs);
    },
    [clearAlertTimer, dismissAlert],
  );

  const contractToIdle = useCallback(() => {
    if (tryingRef.current) return; // stays open beside the settings
    const wasExpanded = expandedRef.current;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    clearGlimpseTimer();
    clearGlimpse();
    isReplyingRef.current = false;
    setIsReplyingInGlimpse(false);
    isInputFocusedRef.current = false;
    isPointerInsideRef.current = false;
    setExpanded(false);
    setHovered(false);
    window.islandAPI.setFocusable(false);
    window.islandAPI.setIgnoreMouseEvents(true);
    if (wasExpanded && !firstCollapseLoggedRef.current) {
      firstCollapseLoggedRef.current = true;
      measureTransitionRafGap('first-collapse', 'reason=contract');
    }
  }, [clearGlimpse, clearGlimpseTimer, measureTransitionRafGap]);

  const openExpanded = useCallback(
    (targetTab?: IslandTab, focusTodoInput = false, takeFocus = true) => {
      if (welcomeRef.current) return;
      const wasExpanded = expandedRef.current;
      cancelGreeting();
      wakeFromSleep();
      clearAlertTimer();
      clearGlimpseTimer();
      clearGlimpse();
      setActiveAlert(null);

      let resolvedTab: IslandTab;
      if (targetTab) {
        resolvedTab = targetTab;
      } else if (!appSettingsRef.current.smartRecencyExpand) {
        resolvedTab = 'control';
      } else {
        const resolved = useActivityStore.getState().resolveExpandTarget({
          build: buildRef.current,
          sessions: sessionsRef.current,
          notificationCount: notificationsRef.current.length,
          downloadCount: downloadsRef.current.items.length,
        });
        resolvedTab = resolved.tab;
        if (resolvedTab === 'media' && resolved.mediaSessionId) {
          selectSession(resolved.mediaSessionId);
        }
      }

      setActiveTab(resolvedTab);
      setSearching(null);
      if (resolvedTab === 'inbox') {
        void window.islandAPI.markNotificationsRead().then((next) => {
          notificationsRef.current = next;
          setNotifications(next);
        });
      }
      setExpanded(true);
      if (takeFocus) window.islandAPI.setFocusable(true);
      if (!wasExpanded && !firstExpandLoggedRef.current) {
        firstExpandLoggedRef.current = true;
        measureTransitionRafGap('first-expand', `tab=${resolvedTab}`);
      }
      if (focusTodoInput && resolvedTab === 'todos') {
        setTimeout(() => {
          todoInputRef.current?.focus();
        }, 60);
      }
    },
    [cancelGreeting, clearAlertTimer, clearGlimpse, clearGlimpseTimer, measureTransitionRafGap, selectSession, wakeFromSleep],
  );

  const handleDownloadsTransition = useCallback(
    (nextItems: ChromeDownloadItem[]) => {
      const nextMap = new Map(nextItems.map((d) => [d.id, d]));

      if (!downloadsInitializedRef.current) {
        downloadsInitializedRef.current = true;
        prevDownloadsRef.current = nextMap;
        return;
      }

      const prevMap = prevDownloadsRef.current;
      prevDownloadsRef.current = nextMap;

      for (const item of nextItems) {
        const prev = prevMap.get(item.id);
        if (item.state === 'in_progress') {
          if (!prev || prev.state !== 'in_progress') {
            useActivityStore.getState().recordActivity({ tab: 'inbox' });
            triggerGlimpse({
              id: `dl-start:${item.id}:${Date.now()}`,
              kind: 'download_start',
              title: 'Downloading',
              subtitle: item.filename,
              accentColor: '#0A84FF',
              targetTab: 'inbox',
              durationMs: 2800,
              appIconDataUrl: item.appIconDataUrl ?? chromeIconDataUrl ?? null,
            });
          } else if (!prev.paused && item.paused) {
            triggerGlimpse({
              id: `dl-pause:${item.id}:${Date.now()}`,
              kind: 'download_paused',
              title: 'Download Paused',
              subtitle: item.filename,
              accentColor: '#FF9F0A',
              targetTab: 'inbox',
              durationMs: 2400,
            });
          }
        } else if (item.state === 'complete' && (!prev || prev.state !== 'complete')) {
          useActivityStore.getState().recordActivity({ tab: 'inbox' });
        }
      }

      for (const [prevId, prevItem] of prevMap.entries()) {
        if (prevItem.state === 'in_progress' && !nextMap.has(prevId)) {
          triggerGlimpse({
            id: `dl-cancel:${prevId}:${Date.now()}`,
            kind: 'download_cancelled',
            title: 'Download Cancelled',
            subtitle: prevItem.filename,
            accentColor: '#FF453A',
            targetTab: 'inbox',
            durationMs: 2400,
          });
        }
      }
    },
    [chromeIconDataUrl, triggerGlimpse],
  );

  const handleNativeProgressTransition = useCallback(
    (nextItems: NativeProgressItem[]) => {
      const nextMap = new Map(nextItems.map((p) => [p.id, p]));
      if (!nativeProgressInitializedRef.current) {
        nativeProgressInitializedRef.current = true;
        prevNativeProgressRef.current = nextMap;
        return;
      }
      const prevMap = prevNativeProgressRef.current;
      prevNativeProgressRef.current = nextMap;

      for (const item of nextItems) {
        const prev = prevMap.get(item.id);
        if (item.state === 'in_progress' && (!prev || prev.state === 'complete')) {
          useActivityStore.getState().recordActivity({ tab: 'inbox' });
          if (appSettingsRef.current.nativeProgressAlerts) {
            triggerGlimpse({
              id: `native-start:${item.id}:${Date.now()}`,
              kind: 'native_progress',
              title: item.title,
              subtitle: item.subtitle || item.appName,
              accentColor: '#0A84FF',
              targetTab: 'inbox',
              durationMs: 3000,
              nativeProgressId: item.id,
              appIconDataUrl: item.appIconDataUrl ?? null,
            });
          }
        } else if (item.state === 'complete' && (!prev || prev.state !== 'complete')) {
          useActivityStore.getState().recordActivity({ tab: 'inbox' });
        }
      }
    },
    [triggerGlimpse],
  );

  const handleMediaTransition = useCallback(
    (nextSessions: MediaSessionItem[]) => {
      sessionsRef.current = nextSessions;

      if (!mediaInitializedRef.current) {
        mediaInitializedRef.current = true;
        prevMediaStateRef.current = new Map(
          nextSessions.map((s) => [s.id, { status: s.status, title: s.title }]),
        );
        lastGlimpsedMediaRef.current = new Map(
          nextSessions
            .filter((s) => s.status === 'playing' && s.title)
            .map((s) => [s.id, `${s.id}|${s.title}`]),
        );
        return;
      }

      const activeIds = new Set(nextSessions.map((s) => s.id));
      for (const trackedId of Array.from(prevMediaStateRef.current.keys())) {
        if (!activeIds.has(trackedId)) {
          prevMediaStateRef.current.delete(trackedId);
        }
      }
      for (const trackedId of Array.from(lastGlimpsedMediaRef.current.keys())) {
        if (!activeIds.has(trackedId)) {
          lastGlimpsedMediaRef.current.delete(trackedId);
        }
      }
      for (const [timerId, timer] of Array.from(mediaDebounceTimersRef.current.entries())) {
        if (!activeIds.has(timerId)) {
          clearTimeout(timer);
          mediaDebounceTimersRef.current.delete(timerId);
        }
      }

      for (const session of nextSessions) {
        if (isMessagingSourceSession(session)) {
          prevMediaStateRef.current.set(session.id, {
            status: session.status,
            title: session.title,
          });
          continue;
        }
        const prev = prevMediaStateRef.current.get(session.id);
        const becamePlaying = session.status === 'playing' && (!prev || prev.status !== 'playing');
        const titleChangedWhilePlaying =
          session.status === 'playing' &&
          Boolean(prev && prev.status === 'playing' && session.title && session.title !== prev.title);
        if (becamePlaying || titleChangedWhilePlaying) {
          const tsNow = Date.now();
          const labelLower = (session.sourceLabel || '').toLowerCase();
          let suppressedByRecentNotif = false;
          for (const [token, notifTs] of Array.from(recentNotifOriginsRef.current.entries())) {
            if (tsNow - notifTs > 4000) {
              recentNotifOriginsRef.current.delete(token);
              continue;
            }
            if (token && labelLower && (labelLower.includes(token) || token.includes(labelLower))) {
              suppressedByRecentNotif = true;
              break;
            }
          }
          if (!suppressedByRecentNotif) {
            useActivityStore.getState().recordActivity({
              tab: 'media',
              mediaSessionId: session.id,
            });
          } else {
            prevMediaStateRef.current.set(session.id, {
              status: session.status,
              title: session.title,
            });
            continue;
          }
        }
        prevMediaStateRef.current.set(session.id, {
          status: session.status,
          title: session.title,
        });

        if (session.status !== 'playing' || !session.title) continue;
        const sig = `${session.id}|${session.title}`;
        if (lastGlimpsedMediaRef.current.get(session.id) === sig) continue;

        const existingTimer = mediaDebounceTimersRef.current.get(session.id);
        if (existingTimer) {
          clearTimeout(existingTimer);
        }

        const sessionId = session.id;
        const timer = setTimeout(() => {
          mediaDebounceTimersRef.current.delete(sessionId);
          const latest = sessionsRef.current.find((s) => s.id === sessionId);
          if (!latest || latest.status !== 'playing' || !latest.title) return;
          const latestSig = `${latest.id}|${latest.title}`;
          if (lastGlimpsedMediaRef.current.get(sessionId) === latestSig) return;
          lastGlimpsedMediaRef.current.set(sessionId, latestSig);
          triggerGlimpse(buildMediaGlimpseEvent(latest));
        }, MEDIA_GLIMPSE_DEBOUNCE_MS);

        mediaDebounceTimersRef.current.set(sessionId, timer);
      }
    },
    [chromeIconDataUrl, triggerGlimpse],
  );

  useEffect(() => {
    let mounted = true;
    void window.islandAPI.getInitialState().then((state) => {
      if (!mounted) return;
      setTodos(state.todos);
      notificationsInitializedRef.current = true;
      prevNotificationIdsRef.current = new Set(state.notifications.map((n) => n.id));
      notificationsRef.current = state.notifications;
      setNotifications(state.notifications);
      downloadsInitializedRef.current = true;
      prevDownloadsRef.current = new Map(state.downloads.items.map((d) => [d.id, d]));
      downloadsRef.current = state.downloads;
      setDownloads(state.downloads);
      const initNative = state.nativeProgress ?? [];
      nativeProgressInitializedRef.current = true;
      prevNativeProgressRef.current = new Map(initNative.map((p) => [p.id, p]));
      setNativeProgress(initNative);
      mediaInitializedRef.current = true;
      prevMediaStateRef.current = new Map(
        state.mediaSessions.map((s) => [s.id, { status: s.status, title: s.title }]),
      );
      lastGlimpsedMediaRef.current = new Map(
        state.mediaSessions
          .filter((s) => s.status === 'playing' && s.title)
          .map((s) => [s.id, `${s.id}|${s.title}`]),
      );
      setSessions(state.mediaSessions);
      prevBuildRef.current = state.build;
      buildRef.current = state.build;
      setBuild(state.build);
      if (state.chromeIconDataUrl) setChromeIconDataUrl(state.chromeIconDataUrl);
      if (state.antigravityIconDataUrl) setAntigravityIconDataUrl(state.antigravityIconDataUrl);
    });

    const unsubToggle = window.islandAPI.onToggleExpand(() => {
      if (expandedRef.current) {
        contractToIdle();
      } else {
        openExpanded(undefined, false);
      }
    });

    const unsubCollapse = window.islandAPI.onCollapse(() => {
      if (tryingRef.current) {
        leaveIfAwayRef.current();
        return;
      }
      const wasExpanded = expandedRef.current;
      clearGlimpseTimer();
      clearGlimpse();
      isInputFocusedRef.current = false;
      setExpanded(false);
      setHovered(false);
      if (wasExpanded && !firstCollapseLoggedRef.current) {
        firstCollapseLoggedRef.current = true;
        measureTransitionRafGap('first-collapse', 'reason=event');
      }
    });

    const unsubAlert = window.islandAPI.onAlert((alert) => {
      if (alert.kind === 'reminder') {
        useActivityStore.getState().recordActivity({ tab: 'tasks' });
      }
      if (isFocusing(useFocusStore.getState())) return;
      if (hushedRef.current) {
        // What the user asked to be reminded of comes afterwards, the rest is in its tab.
        if (alert.kind === 'reminder') {
          useGlimpseStore.getState().queuePostGreetingEvent({ kind: 'alert', alert });
        }
        return;
      }
      wakeFromSleep();
      if (expandedRef.current) return;

      // Present incoming system & Chrome push notifications as sleek iOS-style Live Glimpses
      if (alert.kind === 'notification') {
        const tsNow = Date.now();
        const appLower = alert.appName.toLowerCase();
        recentNotifOriginsRef.current.set(appLower, tsNow);
        if (alert.siteDomain) {
          recentNotifOriginsRef.current.set(alert.siteDomain.toLowerCase(), tsNow);
        }
        if (alert.siteCategory && alert.siteCategory !== 'chrome' && alert.siteCategory !== 'system') {
          recentNotifOriginsRef.current.set(alert.siteCategory.toLowerCase(), tsNow);
        }
        const accentColor =
          alert.siteCategory === 'youtube' || appLower.includes('youtube')
            ? '#FF453A'
            : alert.siteCategory === 'whatsapp' || appLower.includes('security') || appLower.includes('defender')
              ? '#30D158'
              : appLower.includes('explorer')
                ? '#FF9F0A'
                : '#0A84FF';

        triggerGlimpse({
          id: alert.id,
          kind: 'notification',
          title: alert.title,
          subtitle: alert.body || alert.appName,
          appName: alert.appName,
          notificationId: alert.notificationId,
          siteCategory: alert.siteCategory,
          thumbnailUrl: alert.thumbnailBase64,
          imageDataUrl: alert.imageDataUrl ?? alert.thumbnailBase64 ?? null,
          avatarDataUrl: alert.avatarDataUrl ?? null,
          appIconDataUrl: alert.appIconDataUrl ?? null,
          senderIconDataUrl: alert.senderIconDataUrl ?? null,
          emailSubject: alert.emailSubject ?? null,
          emailSnippet: alert.emailSnippet ?? null,
          mailCode: alert.mailCode,
          mailLink: alert.mailLink,
          canReply: alert.canReply,
          replyMeta: alert.replyMeta,
          accentColor,
          targetTab: 'inbox',
          durationMs:
            notifButtons(alert, appSettingsRef.current.inlineRepliesEnabled).any &&
            appSettingsRef.current.interactiveExtraHold
              ? NOTIFICATION_GLIMPSE_MS + NOTIFICATION_INTERACTIVE_BONUS_MS
              : NOTIFICATION_GLIMPSE_MS,
        });
        return;
      }

      if (alert.kind === 'reminder') {
        dueAlertedRef.current.add(
          `${alert.todoId}:${todosRef.current.find((t) => t.id === alert.todoId)?.remindAt ?? ''}`,
        );
      }

      if (welcomeRef.current || greetingTextRef.current !== null) {
        // Protect cold-launch greeting: queue alert for seamless post-greeting handoff.
        useGlimpseStore.getState().queuePostGreetingEvent({ kind: 'alert', alert });
        return;
      }

      clearGlimpseTimer();
      clearGlimpse();
      const durationMs =
        alert.kind === 'download' || alert.kind === 'build' || alert.kind === 'native_progress'
          ? DOWNLOAD_ALERT_DURATION_MS
          : ALERT_DURATION_MS;
      setActiveAlert(alert);
      if (!isPointerInsideRef.current) {
        startAlertTimer(durationMs);
      } else {
        alertRemainingMsRef.current = durationMs;
      }
    });

    const unsubWake = window.islandAPI.onWake(() => {
      wakeFromSleep();
    });

    const unsubVisibility = window.islandAPI.onVisibilityChanged((visible) => {
      setWindowVisible(visible);
      if (visible) {
        wakeFromSleep();
      } else {
        clearSleepTimer();
      }
    });

    const unsubTodos = window.islandAPI.onTodosUpdated((nextTodos) => {
      setTodos(nextTodos);
    });

    const unsubNotifications = window.islandAPI.onNotificationsUpdated((nextNotifications) => {
      notificationsRef.current = nextNotifications;
      setNotifications(nextNotifications);
      if (!notificationsInitializedRef.current) {
        notificationsInitializedRef.current = true;
        prevNotificationIdsRef.current = new Set(nextNotifications.map((n) => n.id));
        return;
      }
      const hasFresh = nextNotifications.some((n) => !prevNotificationIdsRef.current.has(n.id));
      prevNotificationIdsRef.current = new Set(nextNotifications.map((n) => n.id));
      if (hasFresh) {
        useActivityStore.getState().recordActivity({ tab: 'inbox' });
      }
    });

    const unsubDownloads = window.islandAPI.onDownloadsUpdated((nextDownloads) => {
      downloadsRef.current = nextDownloads;
      setDownloads(nextDownloads);
      const itemIcon = nextDownloads.items.find((i) => i.appIconDataUrl)?.appIconDataUrl;
      if (itemIcon) setChromeIconDataUrl(itemIcon);
      handleDownloadsTransition(nextDownloads.items);
    });

    const unsubNativeProgress = window.islandAPI.onNativeProgressUpdated((nextItems) => {
      setNativeProgress(nextItems);
      handleNativeProgressTransition(nextItems);
    });

    const unsubMediaSessions = window.islandAPI.onMediaSessionsUpdated((nextSessions) => {
      setSessions(nextSessions);
      handleMediaTransition(nextSessions);
    });

    const unsubBuild = window.islandAPI.onBuildUpdated((nextBuild) => {
      const prev = prevBuildRef.current;
      prevBuildRef.current = nextBuild;
      buildRef.current = nextBuild;
      setBuild(nextBuild);
      if (nextBuild?.antigravityIconDataUrl) {
        setAntigravityIconDataUrl(nextBuild.antigravityIconDataUrl);
      }

      if (nextBuild && nextBuild.active && nextBuild.state === 'running') {
        const wasRunning = Boolean(prev && prev.active && prev.state === 'running');
        const totalCount = nextBuild.tasks.length;
        const doneCount = nextBuild.tasks.filter((t) => t.status === 'done').length;
        const prevDoneCount = prev
          ? prev.tasks.filter((t) => t.status === 'done').length
          : 0;
        const activeIdx = nextBuild.tasks.findIndex((t) => t.status === 'in_progress');
        const prevActiveIdx = prev
          ? prev.tasks.filter((t) => t.status === 'in_progress').length > 0
            ? prev.tasks.findIndex((t) => t.status === 'in_progress')
            : -1
          : -1;
        const titleChanged = !prev || prev.sessionTitle !== nextBuild.sessionTitle;
        const stepAdvanced = doneCount > prevDoneCount || activeIdx !== prevActiveIdx;

        const nowWaiting = Boolean(nextBuild.waiting && !prev?.waiting);

        if (!wasRunning || titleChanged || stepAdvanced || nowWaiting) {
          useActivityStore.getState().recordActivity({ tab: 'build' });
          triggerGlimpse({
            id: `build-active:${nextBuild.sessionTitle}:${doneCount}:${activeIdx}:${Date.now()}`,
            kind: 'build_active',
            title: nextBuild.sessionTitle,
            subtitle: nextBuild.liveActivity?.trim() || 'Thinking...',
            accentColor: agentAccent(nextBuild.agent),
            targetTab: 'build',
            durationMs: 2800,
            agent: nextBuild.agent,
            appIconDataUrl: nextBuild.antigravityIconDataUrl ?? antigravityIconDataUrl ?? null,
            ...(totalCount > 0 ? { buildStepLabel: `${doneCount}/${totalCount}` } : {}),
          });
        }
      } else if (
        nextBuild &&
        nextBuild.active &&
        (nextBuild.state === 'done' || nextBuild.state === 'error')
      ) {
        const completedChanged =
          !prev ||
          prev.state !== nextBuild.state ||
          prev.finishedAt !== nextBuild.finishedAt ||
          prev.sessionTitle !== nextBuild.sessionTitle;
        if (completedChanged) {
          useActivityStore.getState().recordActivity({ tab: 'build' });
        }
      }
    });

    const showCharging = async () => {
      const id = `power:ac:${Date.now()}`;
      const shown = () => {
        const active = useGlimpseStore.getState().activeGlimpse;
        return mounted && active?.id === id ? active : null;
      };
      const [level, charging] = await getBattery().catch(() => [null, true] as const);
      // Windows needs a moment to notice that the battery takes charge, so only a full one counts yet.
      triggerGlimpse(chargingGlimpse(id, level, charging || level !== 100));
      if (!shown()) return; // busy with something else
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const { motion: feel } = resolveGraphics(appSettingsRef.current, false);
        if (feel === 'springy') playPixelRipple(150, 0.85);
        else if (feel === 'liquid') playScreenRipple(appSettingsRef.current.islandSize);
      }
      if (charging) return;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const [levelNow, chargingNow] = await getBattery().catch(() => [level, true] as const);
      const active = shown();
      if (active && !chargingNow) {
        const { title, subtitle } = chargingGlimpse(id, levelNow, false);
        showGlimpse({ ...active, title, subtitle });
      }
    };
    const unsubPower = window.islandAPI.onPowerChange((powerState) => {
      if (powerState !== 'battery') {
        void showCharging();
        return;
      }
      triggerGlimpse({
        id: `power:battery:${Date.now()}`,
        kind: 'power_battery',
        title: 'On Battery',
        subtitle: 'Unplugged',
        accentColor: '#FF9F0A',
        targetTab: 'control',
        durationMs: 2400,
      });
    });

    return () => {
      mounted = false;
      clearAlertTimer();
      clearGlimpseTimer();
      clearSleepTimer();
      clearMediaDebounceTimers();
      if (perfRafIdRef.current !== null) {
        cancelAnimationFrame(perfRafIdRef.current);
        perfRafIdRef.current = null;
      }
      unsubToggle();
      unsubCollapse();
      unsubAlert();
      unsubWake();
      unsubVisibility();
      unsubTodos();
      unsubNotifications();
      unsubDownloads();
      unsubNativeProgress();
      unsubMediaSessions();
      unsubBuild();
      unsubPower();
    };
  }, [
    cancelGreeting,
    clearAlertTimer,
    clearGlimpse,
    clearGlimpseTimer,
    clearMediaDebounceTimers,
    clearSleepTimer,
    contractToIdle,
    handleDownloadsTransition,
    handleNativeProgressTransition,
    handleMediaTransition,
    measureTransitionRafGap,
    openExpanded,
    setSessions,
    showGlimpse,
    startAlertTimer,
    triggerGlimpse,
    wakeFromSleep,
  ]);

  // Seamless direct morph from the greeting or welcome to queued activity (never flashing through Idle).
  const playQueuedEvent = useCallback(() => {
    const queued = useGlimpseStore.getState().consumePostGreetingEvent();
    if (!queued || expandedRef.current) return;
    if (queued.kind === 'glimpse') {
      showGlimpse(queued.event);
      if (!isPointerInsideRef.current && !isReplyingRef.current) {
        startGlimpseTimer(queued.event.durationMs);
      } else {
        glimpseRemainingMsRef.current = queued.event.durationMs;
      }
      return;
    }
    const durationMs =
      queued.alert.kind === 'download' ||
      queued.alert.kind === 'build' ||
      queued.alert.kind === 'native_progress'
        ? DOWNLOAD_ALERT_DURATION_MS
        : ALERT_DURATION_MS;
    setActiveAlert(queued.alert);
    if (!isPointerInsideRef.current) {
      startAlertTimer(durationMs);
    } else {
      alertRemainingMsRef.current = durationMs;
    }
  }, [showGlimpse, startAlertTimer, startGlimpseTimer]);

  const handleWelcomeStep = useCallback(
    (step: WelcomeStep | null) => {
      if (step === 'name') window.islandAPI.setFocusable(true);
      setWelcome(step);
      if (step === null) {
        window.islandAPI.setFocusable(false);
        playQueuedEvent();
      }
    },
    [playQueuedEvent],
  );

  // The name is saved only here, so closing WindAI halfway starts the welcome over next time.
  const handleWelcomeEffects = (qualityPreset: AppSettings['qualityPreset']) => {
    setWelcome('play');
    void getAppSettings()
      .then((current) => updateAppSettings({ ...current, userName: welcomeName, qualityPreset }))
      .catch(() => {});
  };

  // Cold-launch-only startup greeting choreography (starts once the user is in, >= 4s total)
  useEffect(() => {
    const activeGreeting = greetingTextRef.current;
    if (!activeGreeting || useActivityStore.getState().hasPlayedStartupGreeting) {
      useActivityStore.getState().markStartupGreetingPlayed();
      return;
    }

    let cancelled = false;
    const wordCount = activeGreeting.split(/\s+/).filter(Boolean).length;
    const minHoldMs = GREETING_MIN_TOTAL_MS - GREETING_FADE_IN_MS - GREETING_FADE_OUT_MS;
    const holdMs = Math.max(Math.round(wordCount * GREETING_MS_PER_WORD), minHoldMs);

    clearGreetingTimers();
    const play = () => {
      if (cancelled) return;
      setGreetingHeld(false);
      // Opened or replaced by the user in the meantime.
      if (greetingTextRef.current !== activeGreeting) return;
      greetingHoldTimerRef.current = setTimeout(() => {
        greetingHoldTimerRef.current = null;
        if (cancelled || greetingTextRef.current === null) return;
        setGreetingPhase('exit');

        greetingEndTimerRef.current = setTimeout(() => {
          greetingEndTimerRef.current = null;
          greetingTextRef.current = null;
          useActivityStore.getState().markStartupGreetingPlayed();
          setGreetingPhase('enter');
          setGreetingText(null);
          playQueuedEvent();
        }, GREETING_FADE_OUT_MS);
      }, GREETING_FADE_IN_MS + holdMs);
    };
    waitUntilSignedIn().then(play, play);

    return () => {
      cancelled = true;
      clearGreetingTimers();
    };
  }, [clearGreetingTimers, playQueuedEvent]);

  useEffect(() => {
    prevViewModeRef.current = viewMode;
  }, [viewMode]);

  const lastBoundsAreaRef = useRef(0);
  const shrinkBoundsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [fitHeights, setFitHeights] = useState<FitHeights>({});
  const handleFit = useCallback((next: FitHeights) => {
    setFitHeights((prev) =>
      prev.todos === next.todos && prev.inbox === next.inbox && prev.clipboard === next.clipboard
        ? prev
        : next,
    );
  }, []);
  const long = appSettings.islandShape === 'length';
  const expandedHeight =
    (activeTab === 'control' ? PAGER_HEIGHT : 0) +
    (long
      ? LONG_SIZE.h
      : ((activeTab === 'todos' || activeTab === 'inbox' || activeTab === 'clipboard'
          ? fitHeights[activeTab]
          : undefined) ?? PANEL_HEIGHT));

  // The volume box hangs below the control center, clear of the outline that music pushes out.
  // Steps of 4 are whole pixels at 125 % too; between two pixels, glass makes the text soft.
  const [mixerOpen, setMixerOpen] = useState(false);
  const [mixerHeight, setMixerHeight] = useState(0);
  const mixerTop = expandedHeight + (graphics.thump ? 20 : 12);
  if (mixerOpen && !(viewMode === 'expanded' && activeTab === 'control')) setMixerOpen(false);
  /** While brightness slides, only its slider stays on the screen. */
  const [dimmed, setDimmed] = useState(false);
  useEffect(() => void readControls(), []); // so the control center never opens empty

  const visualTarget = useMemo<{ x: number; y: number; w: number; h: number; r: number }>(() => {
    if (welcome) {
      const { w: base, h } = WELCOME_SIZE[welcome];
      const w = welcome === 'nice' ? Math.max(base, Math.round((welcomeName.length + 19) * 9.5 + 80)) : base;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: SHELL_RADIUS.welcome };
    }
    if (viewMode === 'drop') {
      const { w, h } = long ? DROP_LONG : DROP_SQUARE;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: long ? 32 : SHELL_RADIUS.drop };
    }
    if (voice) {
      const { w, h } = voiceSize(voice);
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: h / 2 };
    }
    if (viewMode === 'expanded') {
      const w = long ? LONG_SIZE.w : 432;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h: expandedHeight, r: SHELL_RADIUS.expanded };
    }
    if (viewMode === 'search') {
      const { w, h } = long ? LONG_SIZE : SEARCH_SIZE;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: SHELL_RADIUS.search };
    }
    const isNotif = activeGlimpse?.kind === 'notification';
    if (long && (viewMode === 'alert' || (viewMode === 'glimpse' && isNotif))) {
      const replying = viewMode === 'glimpse' && isReplyingInGlimpse;
      const w = 560;
      const h = replying ? 86 : 44;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: replying ? 26 : h / 2 };
    }
    if (viewMode === 'alert') {
      const isTransferAlert =
        activeAlert?.kind === 'download' || activeAlert?.kind === 'native_progress';
      const isChromeNotif = activeAlert?.kind === 'notification' && activeAlert.isChrome;
      const w = isTransferAlert ? 384 : isChromeNotif ? 372 : 364;
      const h = isTransferAlert ? 80 : isChromeNotif ? 78 : 74;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: SHELL_RADIUS.alert };
    }
    if (viewMode === 'glimpse') {
      if (!isNotif) {
        const [w, h] =
          activeGlimpse?.kind === 'power_ac' ? [CHARGE_PILL.w, CHARGE_PILL.h] : [320, 48];
        return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r: h / 2 };
      }
      const hasButtons = notifButtons(activeGlimpse, appSettings.inlineRepliesEnabled).any;
      const subLen = (activeGlimpse?.subtitle || '').trim().length;
      const hasThumb = Boolean(activeGlimpse?.imageDataUrl || activeGlimpse?.thumbnailUrl);
      // Wide capsule for clean breathing room on non-interactive app glimpses (e.g., Snipping Tool)
      const w = isReplyingInGlimpse || hasButtons ? 376 : hasThumb ? 416 : subLen > 42 ? 424 : 388;
      const approxCharsPerLine = hasThumb ? 38 : 44;
      const isTwoLines =
        subLen > approxCharsPerLine ||
        (hasButtons && Boolean(activeGlimpse.emailSubject && activeGlimpse.emailSnippet));
      const h = isReplyingInGlimpse
        ? 142
        : hasButtons
          ? isTwoLines
            ? 106
            : 90
          : isTwoLines
            ? 70
            : 56;
      const r = isReplyingInGlimpse || hasButtons ? 26 : Math.round(h / 2);
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h, r };
    }
    if (viewMode === 'greeting') {
      const len = greetingText?.length ?? 20;
      const w = Math.min(STAGE_WIDTH, Math.max(248, Math.round(len * 9.5 + 80)));
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h: 54, r: 27 };
    }
    if (viewMode === 'hover') {
      const w = 256;
      return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h: 40, r: 20 };
    }
    const isDl = downloads.items.some((d) => d.state === 'in_progress');
    const isNat = nativeProgress.some((p) => p.state !== 'complete');
    const hasLeft = isDl || isNat;
    const isMediaPlaying = Boolean(idleMedia && idleMedia.status === 'playing');
    const isBuildRunning = Boolean(build?.active && build.state === 'running');
    const w =
      isMediaPlaying && isBuildRunning
        ? 272
        : hasLeft && isBuildRunning
          ? 262
          : hasLeft || isMediaPlaying || isBuildRunning
            ? appSettings.clockFormat === '12h'
              ? 236
              : 220
            : appSettings.clockFormat === '12h'
              ? appSettings.showClockSeconds
                ? 172
                : 152
              : appSettings.showClockSeconds
                ? 154
                : 138;
    return { x: (PAGE_WIDTH - w) / 2, y: TOP_PAD, w, h: 38, r: 19 };
  }, [
    activeAlert,
    activeGlimpse,
    appSettings.clockFormat,
    appSettings.inlineRepliesEnabled,
    appSettings.showClockSeconds,
    build,
    downloads.items,
    expandedHeight,
    greetingText,
    idleMedia,
    isReplyingInGlimpse,
    long,
    nativeProgress,
    viewMode,
    voice,
    welcome,
    welcomeName,
  ]);

  /** Down to the lower edge of the volume box while that is open. */
  const reach = mixerOpen ? mixerTop + mixerHeight : visualTarget.h;
  targetRectRef.current = { ...visualTarget, h: reach };

  // The zoom arrives a little after it was asked for, and moves everything in the window.
  const [pageWidth, setPageWidth] = useState(window.innerWidth);
  useEffect(() => {
    const read = () => setPageWidth(window.innerWidth);
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);

  // Deterministic state-driven bounds — zero ResizeObserver loops or per-frame layout IPC!
  useEffect(() => {
    if (shrinkBoundsTimerRef.current !== null) {
      clearTimeout(shrinkBoundsTimerRef.current);
      shrinkBoundsTimerRef.current = null;
    }

    const hitboxTarget = isSleeping
      ? { x: 0, y: 0, w: 0, h: 0 }
      : toWindow({
          x: visualTarget.x - 4,
          y: visualTarget.y,
          w: visualTarget.w + 8,
          h: reach + 4,
        });
    const nextArea = hitboxTarget.w * hitboxTarget.h;
    const prevArea = lastBoundsAreaRef.current;

    if (nextArea >= prevArea || isSleeping) {
      lastBoundsAreaRef.current = nextArea;
      reportIslandBounds(hitboxTarget.x, hitboxTarget.y, hitboxTarget.w, hitboxTarget.h);
    } else {
      shrinkBoundsTimerRef.current = setTimeout(() => {
        shrinkBoundsTimerRef.current = null;
        lastBoundsAreaRef.current = nextArea;
        reportIslandBounds(hitboxTarget.x, hitboxTarget.y, hitboxTarget.w, hitboxTarget.h);
      }, sprung ? 200 : 320); // the livelier spring reaches the smaller size sooner
    }

    return () => {
      if (shrinkBoundsTimerRef.current !== null) {
        clearTimeout(shrinkBoundsTimerRef.current);
        shrinkBoundsTimerRef.current = null;
      }
    };
  }, [appSettings.islandSize, isSleeping, pageWidth, reach, sprung, visualTarget]);

  // ---------- Trying out settings before they are saved ----------

  const savedRef = useRef(DEFAULT_APP_SETTINGS);
  /** The saved settings with the looks the island should have now. */
  const wantedRef = useRef(DEFAULT_APP_SETTINGS);
  const windowSizeRef = useRef(DEFAULT_APP_SETTINGS.islandSize);
  /** When the tab that shows the change is open. */
  const sceneReadyRef = useRef(0);
  /** Where the island should be. `trying` follows once it has faded out. */
  const besideRef = useRef(false);
  const settingsFrontRef = useRef(false);
  const samplePopupRef = useRef(false);
  const awayTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** How large to draw it in a window zoomed to `zoom`. */
  const drawnSize = (settings: AppSettings, zoom: number, beside: boolean) =>
    (settings.islandSize / zoom) * (beside ? fitBeside(window.screen.width, settings) : 1);
  useLayoutEffect(
    () => resizeTrial(drawnSize(appSettings, windowSize, trying), prefersReducedMotion === true),
    [appSettings.islandShape, appSettings.islandSize, prefersReducedMotion, trying, windowSize],
  );

  /** Fades over to the wanted looks and, when the settings open or close, to the other place. */
  const [showLooks] = useState(() => {
    const next = newestOnly(async () => {
      // Timers, not animation events: those never come while the island is hidden.
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      await wait(sceneReadyRef.current - performance.now());
      const moves = () => besideRef.current !== tryingRef.current;
      // A saved size is already drawn beside the settings, so the window can take it once they close.
      const zooms = () =>
        !besideRef.current && savedRef.current.islandSize !== windowSizeRef.current;
      const looks = changedLooks(appSettingsRef.current, wantedRef.current).filter(
        (look) => look !== 'islandSize', // grows and shrinks by itself
      );
      const fade = moves() || zooms() ? 'island' : fadeFor(looks);
      const parts = () => [
        ...document.querySelectorAll(fade === 'island' ? '[data-island-sleep-wrapper]' : '[data-swap]'),
      ];
      const out = !fade
        ? []
        : parts().map((el) =>
            el.animate([{}, { opacity: 0 }], {
              duration: FADE_OUT_MS,
              easing: 'ease-out',
              fill: 'forwards',
            }),
          );
      if (fade) await wait(FADE_OUT_MS);

      // Read again: Save and closing come right after each other and should make one fade.
      const moving = fade === 'island' && moves();
      const beside = moving ? besideRef.current : tryingRef.current;
      const wanted = wantedRef.current;
      if (fade === 'island') {
        if (zooms()) {
          windowSizeRef.current = savedRef.current.islandSize;
          await resizeIsland(windowSizeRef.current);
        }
        if (moving) {
          const height = wanted.islandShape === 'length' ? LONG_SIZE.h : PANEL_HEIGHT;
          await placeIsland(beside ? ((TOP_PAD + height / 2) * wanted.islandSize) / 100 : null);
        }
        resizeTrial(drawnSize(wanted, windowSizeRef.current, beside), true);
      }
      if (fade || looks.length > 0) {
        flushSync(() => {
          setWindowSize(windowSizeRef.current);
          setAppSettings((shown) => ({
            ...withLooks(shown, wanted),
            islandSize: moving ? wanted.islandSize : shown.islandSize,
          }));
          if (!wanted.hoverPeekEnabled) setHovered(false);
          if (!moving) return;
          tryingRef.current = beside;
          shellJumpsRef.current = true;
          setTrying(beside);
          setOffstage(!beside);
          if (beside) {
            openExpandedRef.current('control', false, false);
          } else {
            playExample(null);
            contractToIdleRef.current();
          }
        });
      }
      if (fade === 'island') await wait(120); // for the zoom and the first picture behind the glass
      shellJumpsRef.current = false;
      if (moving && !beside) {
        out.forEach((animation) => animation.cancel());
        setOffstage(false); // comes in from the top, like after sleeping
        await wait(FADE_IN_MS);
      } else if (fade) {
        parts().forEach((el) =>
          el.animate([{ opacity: 0 }, {}], { duration: FADE_IN_MS, easing: 'ease-out' }),
        );
        out.forEach((animation) => animation.cancel());
        await wait(FADE_IN_MS);
      }
      if (samplePopupRef.current && tryingRef.current) {
        const durationMs = SAMPLE_POPUP_MS * glimpseScaleForPreset(wanted.glimpseDurationPreset);
        showGlimpse({
          id: `sample:${Date.now()}`,
          kind: 'focus_over',
          title: 'Pop-ups stay this long',
          subtitle: 'Just an example',
          accentColor: '#FF9F0A',
          targetTab: 'control',
          durationMs,
        });
        startGlimpseTimer(durationMs);
      }
      samplePopupRef.current = false;
    });
    return () => next(undefined);
  });
  const openExpandedRef = useRef(openExpanded);
  openExpandedRef.current = openExpanded;
  const contractToIdleRef = useRef(contractToIdle);
  contractToIdleRef.current = contractToIdle;

  /** Back to the top once the user goes on to another program, so nothing lies over that. */
  const leaveIfAway = () => {
    clearTimeout(awayTimerRef.current);
    awayTimerRef.current = setTimeout(() => {
      if (settingsFrontRef.current || document.hasFocus()) return;
      besideRef.current = false;
      void showLooks();
    }, 250);
  };
  const leaveIfAwayRef = useRef(leaveIfAway);
  leaveIfAwayRef.current = leaveIfAway;

  const tryOutRef = useRef<(draft: SettingsDraft | null) => void>(() => {});
  tryOutRef.current = (draft) => {
    if (welcomeRef.current) return;
    const before = wantedRef.current;
    const wanted = draft ? withLooks(savedRef.current, draft.settings) : savedRef.current;
    wantedRef.current = wanted;
    settingsFrontRef.current = draft?.front === true;
    if (!draft) besideRef.current = false;
    else if (!draft.front) leaveIfAway();
    else if (windowVisible) besideRef.current = true;

    if (draft && tryingRef.current) {
      const scene = sceneFor(before, wanted);
      if (scene === 'media') {
        const { behindExample } = useMediaStore.getState();
        const real = behindExample ? [] : sessions; // once there is an example, it stays
        const kind = exampleFor(changedLooks(before, wanted), real, wanted.breatheWithYoutube);
        const heard = real.find((s) => musicPlayersOn(s, real, true).length > 0);
        // A new song would start over, so the one that already plays goes on.
        const same =
          behindExample &&
          sessions[0].status === 'playing' &&
          isMusicService(sessions[0]) === (kind === 'song');
        if (kind && !same) playExample(exampleSession(kind));
        else if (!kind && heard) selectSession(heard.id);
      }
      if (scene === 'popup') {
        samplePopupRef.current = true;
      } else if (scene && (activeTab !== scene || searching !== null || !expanded)) {
        openExpanded(scene, false, false);
        sceneReadyRef.current = performance.now() + TAB_MS;
      }
      resizeTrial(drawnSize(wanted, windowSizeRef.current, true), prefersReducedMotion === true);
      // Rendering the page on every step of the slider would make it stutter, so that waits for the end.
      if (!draft.held) setAppSettings((shown) => ({ ...shown, islandSize: wanted.islandSize }));
    }
    void showLooks();
  };

  // Sync live AppSettings and greeting preview requests from the Settings window
  useEffect(() => {
    void getAppSettings()
      .then((next) => {
        savedRef.current = next;
        wantedRef.current = next;
        windowSizeRef.current = next.islandSize;
        appSettingsRef.current = next;
        setAppSettings(next);
        setWindowSize(next.islandSize);
        const placed = savedTiles(next.islandShape === 'length');
        const has = (id: string) => (placed ? placed.some((tile) => tile.id === id) : next.bigTile === id);
        if (has('weather') && next.weatherCity) void readWeather(next.weatherCity);
        if (has('calendar')) void readCalendar();
      })
      .catch(() => {});

    const unsubSettings = onSettingsUpdated((next) => {
      savedRef.current = next;
      wantedRef.current = next;
      setAppSettings((shown) => ({
        ...(welcomeRef.current ? next : withLooks(next, shown)),
        islandSize: next.islandSize,
      }));
      void showLooks();
    });
    const unsubPreview = onSettingsPreview((draft) => tryOutRef.current(draft));

    const unsubNotifEnriched = onNotificationEnriched((item) => {
      const nextList = notificationsRef.current.map((n) => (n.id === item.id ? item : n));
      notificationsRef.current = nextList;
      setNotifications(nextList);

      const active = useGlimpseStore.getState().activeGlimpse;
      if (active && active.kind === 'notification' && active.notificationId === item.id) {
        showGlimpse({
          ...active,
          title: item.title,
          subtitle: item.body || item.appName,
          avatarDataUrl: item.avatarDataUrl ?? active.avatarDataUrl ?? null,
          appIconDataUrl: item.appIconDataUrl ?? active.appIconDataUrl ?? null,
          senderIconDataUrl: item.senderIconDataUrl ?? active.senderIconDataUrl ?? null,
          emailSubject: item.emailSubject ?? active.emailSubject ?? null,
          emailSnippet: item.emailSnippet ?? active.emailSnippet ?? null,
          mailCode: item.mailCode,
          mailLink: item.mailLink,
          canReply: item.canReply,
          replyMeta: item.replyMeta,
        });
      }
    });

    const unsubPreviewGreeting = onPreviewGreeting((line) => {
      const text = (line || '').trim();
      if (!text || welcomeRef.current) return;
      contractToIdle();
      wakeFromSleep();
      clearGreetingTimers();
      setGreetingPhase('enter');
      setGreetingHeld(false);
      greetingTextRef.current = text;
      setGreetingText(text);
      const wordCount = text.split(/\s+/).filter(Boolean).length;
      const minHoldMs = GREETING_MIN_TOTAL_MS - GREETING_FADE_IN_MS - GREETING_FADE_OUT_MS;
      const holdMs = Math.max(Math.round(wordCount * GREETING_MS_PER_WORD), minHoldMs);
      greetingHoldTimerRef.current = setTimeout(() => {
        greetingHoldTimerRef.current = null;
        setGreetingPhase('exit');
        greetingEndTimerRef.current = setTimeout(() => {
          greetingEndTimerRef.current = null;
          greetingTextRef.current = null;
          setGreetingPhase('enter');
          setGreetingText(null);
        }, GREETING_FADE_OUT_MS);
      }, GREETING_FADE_IN_MS + holdMs);
    });

    return () => {
      clearTimeout(awayTimerRef.current);
      unsubSettings();
      unsubPreview();
      unsubNotifEnriched();
      unsubPreviewGreeting();
    };
  }, [clearGreetingTimers, contractToIdle, showGlimpse, showLooks, wakeFromSleep]);

  // The Clipboard tab, and the square the island opens while something is dragged.
  useEffect(() => {
    const { drag, hover, dropped } = useShelfStore.getState();
    void getShelf()
      .then((items) => useShelfStore.setState({ items }))
      .catch(() => {});
    const stop = [
      onShelfUpdated((items) => useShelfStore.setState({ items })),
      onShelfDrag(drag),
      onShelfHover(hover),
      onShelfDropped((kept) => {
        dropped(kept);
        if (kept) useActivityStore.getState().recordActivity({ tab: 'clipboard' });
      }),
    ];
    return () => stop.forEach((off) => off());
  }, []);

  // The focus timer: quiet from its start until it ends or is stopped, also while it is paused.
  const focusEndsAt = useFocusStore((s) => s.endsAt);
  const focusing = useFocusStore(isFocusing);
  useEffect(() => runFocusTimer(focusing, focusEndsAt), [focusEndsAt, focusing]);
  useEffect(
    () =>
      onFocusOver(() => {
        useFocusStore.getState().stop();
        const event: GlimpseEvent = {
          id: `focus-over:${Date.now()}`,
          kind: 'focus_over',
          title: 'Time is up',
          subtitle: 'Notifications are back on',
          accentColor: '#FF9F0A',
          targetTab: 'control',
          durationMs: 5000,
        };
        if (hushedRef.current) {
          useGlimpseStore.getState().queuePostGreetingEvent({ kind: 'glimpse', event });
          return;
        }
        playChime();
        triggerGlimpse(event);
      }),
    [triggerGlimpse],
  );

  useEffect(
    () =>
      onFullscreenQuiet((quiet) => {
        if (quiet === hushedRef.current) return;
        hushedRef.current = quiet;
        setHushed(quiet);
        if (!quiet) {
          if (!isFocusing(useFocusStore.getState())) playQueuedEvent();
        } else if (!isReplyingRef.current) {
          setHovered(false);
          dismissAlert();
          dismissGlimpse();
        }
      }),
    [dismissAlert, dismissGlimpse, playQueuedEvent],
  );

  useEffect(
    () =>
      onReadElsewhere((ids) => {
        const active = useGlimpseStore.getState().activeGlimpse;
        if (active?.kind !== 'notification' || !ids.includes(active.notificationId ?? '')) return;
        if (!isPointerInsideRef.current && !isReplyingRef.current) dismissGlimpse();
      }),
    [dismissGlimpse],
  );

  // Commands go to the app the user was in, so the island lets go of the keyboard.
  useEffect(
    () =>
      onVoiceState(({ kind }) => {
        if (kind !== 'listening') return;
        wakeFromSleep();
        cancelGreeting();
        contractToIdle();
      }),
    [cancelGreeting, contractToIdle, wakeFromSleep],
  );
  useEffect(
    () =>
      onVoiceFind((words) => {
        openExpanded('control');
        setSearching(words);
        spokenSearchRef.current = true;
      }),
    [openExpanded],
  );
  useEffect(() => onVoiceShow((tab) => openExpanded(tab)), [openExpanded]);
  useEffect(
    () =>
      onVoiceTimer((order) => {
        const timer = useFocusStore.getState();
        if (order.do === 'pause') timer.pause();
        else if (order.do === 'resume') {
          // Starting one that runs would begin again.
          if (timer.paused) timer.start();
        } else timer.stop();
        if (order.do !== 'start') return;
        timer.add(order.ms);
        timer.start();
      }),
    [],
  );
  // The next command is done with it.
  useEffect(() => {
    if (voiceState?.kind !== 'listening' || !spokenSearchRef.current) return;
    spokenSearchRef.current = false;
    contractToIdle();
  }, [voiceState, contractToIdle]);
  const voiceClick = voice?.icon === 'microphone' ? openMicrophoneSettings : undefined;

  // Receive authoritative hover transitions from Rust's 60 Hz cursor poller
  useEffect(() => {
    return onIslandHoverState((isInside) => {
      if (isInside) {
        if (isSleepingRef.current) return;
        isPointerInsideRef.current = true;
        if (appSettingsRef.current.hoverPeekEnabled) {
          setHovered(true);
        }
      } else {
        isPointerInsideRef.current = false;
        setHovered(false);
      }
    });
  }, []);

  // Collapse active Live Glimpse (including open Reply composer) or Expanded panel on click outside
  useEffect(() => {
    return onIslandOutsideClick(() => {
      if (!appSettingsRef.current.collapseOnOutsideClick || tryingRef.current) return;
      if (expandedRef.current) {
        contractToIdle();
        return;
      }
      if (useGlimpseStore.getState().activeGlimpse) {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        isReplyingRef.current = false;
        setIsReplyingInGlimpse(false);
        window.islandAPI.setFocusable(false);
        dismissGlimpse();
      }
    });
  }, [contractToIdle, dismissGlimpse]);

  // Smoothly auto-hide the idle island after a few seconds of inactivity
  const { idleHide } = appSettings;
  const players = musicPlayers(sessions, appSettings.breatheWithYoutube);
  const stays =
    trying ||
    (!hushed && (idleHide === 'never' || (appSettings.stayForMusic && players.length > 0)));
  useEffect(() => {
    clearSleepTimer();

    if (viewMode !== 'idle' || stays) {
      if (isSleepingRef.current) {
        isSleepingRef.current = false;
        setIsSleeping(false);
        window.islandAPI.setIdleSleep(false);
      }
      return;
    }

    if (isSleeping) return;

    sleepTimerRef.current = setTimeout(() => {
      sleepTimerRef.current = null;
      isPointerInsideRef.current = false;
      isSleepingRef.current = true;
      setIsSleeping(true);
      window.islandAPI.setIgnoreMouseEvents(true);
      window.islandAPI.setIdleSleep(true);
    }, hushed ? HUSH_MS : Number(idleHide) * 1000);

    return () => {
      clearSleepTimer();
    };
  }, [clearSleepTimer, hushed, idleHide, isSleeping, stays, viewMode, wakeNonce]);

  // Pause/resume transient alert countdown on hover
  useEffect(() => {
    if (!activeAlert || expanded) return;
    if (hovered) {
      if (alertTimerRef.current !== null) {
        const elapsed = Date.now() - alertStartedAtRef.current;
        alertRemainingMsRef.current = Math.max(1200, alertRemainingMsRef.current - elapsed);
        clearAlertTimer();
      }
    } else if (alertTimerRef.current === null) {
      startAlertTimer(Math.max(1200, alertRemainingMsRef.current));
    }
  }, [activeAlert, clearAlertTimer, expanded, hovered, startAlertTimer]);

  // Pause/resume live glimpse countdown on hover or while composing an inline reply
  useEffect(() => {
    if (!activeGlimpse || activeAlert || expanded) return;
    if (hovered || isReplyingInGlimpse) {
      if (glimpseTimerRef.current !== null) {
        const elapsed = Date.now() - glimpseStartedAtRef.current;
        glimpseRemainingMsRef.current = Math.max(900, glimpseRemainingMsRef.current - elapsed);
        clearGlimpseTimer();
      }
    } else if (glimpseTimerRef.current === null) {
      startGlimpseTimer(Math.max(900, glimpseRemainingMsRef.current));
    }
  }, [activeAlert, activeGlimpse, clearGlimpseTimer, expanded, hovered, isReplyingInGlimpse, startGlimpseTimer]);

  // 5-minute upcoming heads-up glimpse + exact 1 Hz due-reminder fallback check
  useEffect(() => {
    if (welcome) return;
    for (const todo of todos) {
      if (todo.completed || todo.remindAt === null) continue;
      const diffMs = todo.remindAt - now;
      if (diffMs <= 0 && !todo.reminded) {
        const dueKey = `${todo.id}:${todo.remindAt}`;
        if (!dueAlertedRef.current.has(dueKey)) {
          dueAlertedRef.current.add(dueKey);
          useActivityStore.getState().recordActivity({ tab: 'tasks' });
          if (!expandedRef.current && !hushedRef.current && !isFocusing(useFocusStore.getState())) {
            cancelGreeting();
            wakeFromSleep();
            clearGlimpseTimer();
            clearGlimpse();
            setActiveAlert({
              kind: 'reminder',
              id: `rem-tick:${dueKey}`,
              todoId: todo.id,
              title: todo.title,
              subtitle: 'Reminder due now',
              timestamp: now,
            });
            if (!isPointerInsideRef.current) {
              startAlertTimer(ALERT_DURATION_MS);
            } else {
              alertRemainingMsRef.current = ALERT_DURATION_MS;
            }
          }
        }
        continue;
      }
      if (diffMs <= 5 * 60_000 && diffMs > 4 * 60_000) {
        const key = `${todo.id}:${todo.remindAt}`;
        if (!upcomingGlimpsedRef.current.has(key)) {
          upcomingGlimpsedRef.current.add(key);
          triggerGlimpse({
            id: `task-5m:${key}`,
            kind: 'task_upcoming',
            title: 'In 5 mins',
            subtitle: todo.title,
            accentColor: '#FF9F0A',
            targetTab: 'tasks',
            durationMs: 2800,
          });
        }
      }
    }
  }, [cancelGreeting, clearGlimpse, clearGlimpseTimer, now, startAlertTimer, todos, triggerGlimpse, wakeFromSleep, welcome]);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape' && expandedRef.current) {
        e.preventDefault();
        contractToIdle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [contractToIdle]);

  const handleMouseEnter = () => {
    if (isSleepingRef.current) return;
    isPointerInsideRef.current = true;
    if (appSettingsRef.current.hoverPeekEnabled) {
      setHovered(true);
    }
    window.islandAPI.setIgnoreMouseEvents(false);
  };

  const handleMouseLeave = () => {
    isPointerInsideRef.current = false;
    setHovered(false);
    if (!(expanded && isInputFocusedRef.current)) {
      window.islandAPI.setIgnoreMouseEvents(true);
    }
  };

  const handleCanvasMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!isSleepingRef.current) return;
    const centerX = e.currentTarget.clientWidth / 2;
    if (e.clientY <= TOP_WAKE_MAX_Y && Math.abs(e.clientX - centerX) <= TOP_WAKE_HALF_WIDTH) {
      wakeFromSleep();
    }
  };

  const handleInputFocusChange = (focused: boolean) => {
    isInputFocusedRef.current = focused;
    if (focused) {
      window.islandAPI.setIgnoreMouseEvents(false);
      window.islandAPI.setFocusable(true);
    } else if (!isPointerInsideRef.current) {
      window.islandAPI.setIgnoreMouseEvents(true);
    }
  };

  const handleBackdropMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!expanded) return;
    const r = targetRectRef.current;
    const [x, y] = toPage(e.clientX, e.clientY);
    const inside = x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    if (!inside) {
      contractToIdle();
    }
  };

  // Media has a tab while there is anything to control, playing or paused. Build has one only while a
  // build runs, but once shown it stays until the island closes, so finishing does not pull it away.
  const [keepBuildTab, setKeepBuildTab] = useState(false);
  const showMediaTab = sessions.length > 0 || pendingFallbackSession !== null;
  const showBuildTab =
    Boolean(build?.active && build.state !== 'idle') &&
    (build?.state === 'running' || (expanded && (keepBuildTab || activeTab === 'build')));
  if (keepBuildTab !== (expanded && showBuildTab)) setKeepBuildTab(expanded && showBuildTab);
  const tabs: IslandTab[] = ['control', 'todos', 'inbox'];
  if (showMediaTab) tabs.push('media');
  tabs.push('clipboard');
  if (showBuildTab) tabs.push('build');
  if (expanded && !tabs.includes(activeTab)) setActiveTab('control');

  const handleOpenSettings = () => {
    contractToIdle();
    openSettings();
  };

  const handleSelectTab = (tab: IslandTab) => {
    setActiveTab(tab);
    if (tab === 'inbox') {
      void window.islandAPI.markNotificationsRead().then((next) => {
        notificationsRef.current = next;
        setNotifications(next);
      });
    }
  };

  const handleAddTodo = async (title: string, remindAt: number | null) => {
    const next = await window.islandAPI.addTodo({ title, remindAt });
    setTodos(next);
  };

  const handleUpdateTodo = async (input: UpdateTodoInput) => {
    const next = await window.islandAPI.updateTodo(input);
    setTodos(next);
  };

  const handleToggleTodo = async (id: string) => {
    const prev = todosRef.current.find((t) => t.id === id);
    const next = await window.islandAPI.toggleTodo(id);
    setTodos(next);
    if (prev && !prev.completed && !expandedRef.current) {
      triggerGlimpse({
        id: `task-done:${id}:${Date.now()}`,
        kind: 'task_completed',
        title: 'Task Completed',
        subtitle: prev.title,
        accentColor: '#30D158',
        targetTab: 'tasks',
        durationMs: 2200,
      });
    }
  };

  const handleDeleteTodo = async (id: string) => {
    const next = await window.islandAPI.deleteTodo(id);
    setTodos(next);
  };

  const handleClearCompletedTodos = async () => {
    const next = await window.islandAPI.clearCompletedTodos();
    setTodos(next);
  };

  const handleSortTodosByTime = async () => {
    const next = await window.islandAPI.sortTodosByTime();
    setTodos(next);
  };

  const handleCompleteReminderAlert = async (todoId: string) => {
    const target = todos.find((t) => t.id === todoId);
    if (!target || !target.completed) {
      const next = await window.islandAPI.toggleTodo(todoId);
      setTodos(next);
    }
    dismissAlert();
  };

  const handleSnoozeReminderAlert = async (todoId: string) => {
    const next = await window.islandAPI.snoozeTodo(todoId, 5);
    setTodos(next);
    dismissAlert();
  };

  const handleDismissNotification = async (id: string) => {
    const next = await window.islandAPI.dismissNotification(id);
    prevNotificationIdsRef.current = new Set(next.map((n) => n.id));
    notificationsRef.current = next;
    setNotifications(next);
  };

  const handleClearNotifications = async () => {
    const next = await window.islandAPI.clearNotifications();
    prevNotificationIdsRef.current = new Set();
    notificationsRef.current = next;
    setNotifications(next);
  };

  const handleActivateNotification = useCallback(
    (id: string) => {
      const item = notificationsRef.current.find((n) => n.id === id);
      void window.islandAPI.activateNotification(
        id,
        item
          ? {
              app: item.appName,
              domain: item.siteDomain ?? null,
              launchUrl: item.actionTarget?.url ?? item.clickUrl ?? null,
              clickUrl: item.clickUrl ?? item.actionTarget?.url ?? null,
              threadId: item.threadId ?? item.replyMeta?.threadId ?? null,
              accountIndex: item.accountIndex ?? null,
              senderName: item.senderName || item.replyMeta?.senderName || item.title || null,
              emailSubject: item.emailSubject ?? null,
            }
          : undefined,
      );
      contractToIdle();
    },
    [contractToIdle],
  );

  const handleFocusNativeProgress = useCallback(
    (hwnd: number) => {
      void window.islandAPI.focusWindow(hwnd);
      contractToIdle();
    },
    [contractToIdle],
  );

  const handleDismissNativeProgress = useCallback((id: string) => {
    void window.islandAPI.dismissNativeProgress(id).then((next) => {
      prevNativeProgressRef.current = new Map(next.map((p) => [p.id, p]));
      setNativeProgress(next);
    });
  }, []);

  const handleMediaCommand = useCallback(
    (command: MediaCommand) => {
      if (
        command.action === 'toggle' ||
        command.action === 'pause' ||
        command.action === 'play'
      ) {
        useMediaStore.getState().applyOptimisticStatus(command.sessionId, command.action);
      }
      if (useMediaStore.getState().behindExample) return; // no player to send it to
      void window.islandAPI.sendMediaCommand(command);
      if (command.action === 'pauseOthers') {
        const pausedCount = sessionsRef.current.filter(
          (s) => s.id !== command.keepSessionId && s.status === 'playing',
        ).length;
        if (pausedCount > 0) {
          triggerGlimpse({
            id: `solo:${command.keepSessionId}:${Date.now()}`,
            kind: 'media_solo',
            title: 'Solo Active',
            subtitle: `Paused ${pausedCount} other ${pausedCount === 1 ? 'source' : 'sources'}`,
            accentColor: '#FFFFFF',
            targetTab: 'media',
            durationMs: 2400,
            mediaSessionId: command.keepSessionId,
          });
        }
      }
    },
    [chromeIconDataUrl, triggerGlimpse],
  );

  const handleGlimpseComposingChange = useCallback((composing: boolean) => {
    isReplyingRef.current = composing;
    setIsReplyingInGlimpse(composing);
  }, []);

  const handleReplyNotification = useCallback(
    (id: string, text: string) => window.islandAPI.replyToNotification(id, text),
    [],
  );

  const handleGlimpseClick = useCallback(() => {
    const glimpse = useGlimpseStore.getState().activeGlimpse;
    if (!glimpse) return;
    dismissGlimpse();
    if (glimpse.kind === 'notification' && glimpse.notificationId) {
      handleActivateNotification(glimpse.notificationId);
      return;
    }
    if (glimpse.mediaSessionId) {
      selectSession(glimpse.mediaSessionId);
    }
    const targetTab: IslandTab = glimpse.targetTab === 'tasks' ? 'todos' : glimpse.targetTab;
    openExpanded(targetTab, false);
  }, [dismissGlimpse, handleActivateNotification, openExpanded, selectSession]);

  const handleDownloadCommand = useCallback((command: DownloadCommand) => {
    void window.islandAPI.sendDownloadCommand(command);
  }, []);

  const handleDismissBuild = async () => {
    const next = await window.islandAPI.dismissBuild();
    prevBuildRef.current = next;
    buildRef.current = next;
    setBuild(next);
  };

  const pendingTodos = useMemo(() => todos.filter((t) => !t.completed), [todos]);
  const nextTodo = useMemo(() => {
    const withTime = pendingTodos
      .filter((t) => t.remindAt !== null)
      .sort((a, b) => (a.remindAt ?? 0) - (b.remindAt ?? 0));
    return withTime[0] ?? pendingTodos[0] ?? null;
  }, [pendingTodos]);
  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications],
  );
  const activeDownload = useMemo(() => {
    const active = downloads.items.filter((d) => d.state === 'in_progress');
    return active.find((d) => !d.paused) ?? active[0] ?? null;
  }, [downloads.items]);

  const activeNativeProgress = useMemo(() => {
    const active = nativeProgress.filter((p) => p.state !== 'complete');
    return active.find((p) => p.state === 'in_progress') ?? active[0] ?? null;
  }, [nativeProgress]);

  const imminentReminder = useMemo(
    () =>
      pendingTodos.some(
        (t) => t.remindAt !== null && t.remindAt - now <= 30 * 60_000,
      ),
    [now, pendingTodos],
  );

  const indicator: 'reminder' | 'notification' | null = imminentReminder
    ? 'reminder'
    : unreadCount > 0
      ? 'notification'
      : null;

  const sleepTransition = trying || offstage
    ? { duration: 0 }
    : prefersReducedMotion
      ? { duration: 0.15, ease: 'easeOut' as const }
      : isSleeping
        ? { duration: 0.65, ease: [0.4, 0, 0.2, 1] as const }
        : { duration: 0.42, ease: [0.22, 1, 0.36, 1] as const };

  const shellTransition =
    viewMode === 'welcome'
      ? WELCOME_EASE
      : viewMode === 'greeting' ||
          (viewMode === 'idle' && prevViewModeRef.current === 'greeting')
        ? GREETING_SPRING
        : viewMode === 'glimpse'
          ? GLIMPSE_SPRING
          : { type: 'spring' as const, stiffness: 380, damping: 32, mass: 0.85 };

  const contentSwap = sprung
    ? {
        initial: FLUID_SWAP_INITIAL,
        animate: CONTENT_SWAP_ANIMATE,
        exit: FLUID_SWAP_EXIT,
        transition: FLUID_SWAP_TRANSITION,
      }
    : {
        initial: CONTENT_SWAP_INITIAL,
        animate: CONTENT_SWAP_ANIMATE,
        exit: CONTENT_SWAP_EXIT,
        transition: CONTENT_SWAP_TRANSITION,
      };

  const targetY =
    viewMode === 'glimpse' && !prefersReducedMotion
      ? 4
      : (viewMode === 'greeting' || viewMode === 'welcome') && !prefersReducedMotion
        ? 3
        : 0;

  const shellW = useMotionValue(visualTarget.w);
  const shellH = useMotionValue(visualTarget.h);
  const shellR = useMotionValue(visualTarget.r);
  const shellY = useMotionValue(startedWithGreeting && !prefersReducedMotion ? -16 : targetY);
  const [shellMorph] = useState(() => [shellW, shellH]);
  const [shellSpring] = useState(
    () => new ShellSpring({ w: shellW, h: shellH, r: shellR, y: shellY }),
  );

  // Lite keeps Motion's original springs; Balanced and Extreme hand the same values to ShellSpring.
  // The welcome opens slowly in every preset.
  useLayoutEffect(() => {
    const target = { w: visualTarget.w, h: visualTarget.h, r: visualTarget.r, y: outOfSight && !prefersReducedMotion ? -16 : targetY };
    if (shellJumpsRef.current) {
      shellSpring.stop();
      const values = { w: shellW, h: shellH, r: shellR, y: shellY };
      for (const key of Object.keys(values) as ShellKey[]) values[key].jump(target[key]);
      return;
    }
    if (sprung && !prefersReducedMotion && !welcome) {
      shellSpring.liquid = graphics.motion === 'liquid';
      shellSpring.to(target);
      return;
    }
    shellSpring.stop();
    const values = { w: shellW, h: shellH, r: shellR, y: shellY };
    for (const key of Object.keys(values) as ShellKey[]) {
      if (prefersReducedMotion) values[key].jump(target[key]);
      else animate(values[key], target[key], shellTransition);
    }
  }, [graphics.motion, outOfSight, prefersReducedMotion, targetY, visualTarget.h, visualTarget.r, visualTarget.w]);

  useEffect(() => () => shellSpring.stop(), [shellSpring]);

  // Music thump: the whole outline moves out by the same distance on every side, like a speaker cone.
  // Padding takes up the extra room, so the content keeps its size and its place on screen.
  const strength = THUMP_STRENGTH[graphics.thumpStrength];
  const listening = !prefersReducedMotion && !isSleeping && windowVisible;
  // Waves belong to the small pill (hovered or not) and the Media tab, nowhere else.
  const wavesVisible =
    graphics.waves &&
    (viewMode === 'idle' || viewMode === 'hover' || (viewMode === 'expanded' && activeTab === 'media'));
  // The Media tab shows one player at a time, and only the page of the song itself moves with it.
  const heard =
    viewMode === 'voice'
      ? [] // the outline moves with the voice instead
      : viewMode === 'expanded' && activeTab === 'media'
        ? musicPlayersOn(selectedSession, sessions, appSettings.breatheWithYoutube)
        : players;
  const breath = useMusicBreath((graphics.thump || wavesVisible) && listening ? heard : [], selectedSession?.id === EXAMPLE_ID);
  const wavesOn = wavesVisible && listening && heard.length > 0;
  const push = graphics.thump ? strength : 0;
  // 8px on the compact pill, 11px open; more would leave the window, which starts 12px above.
  const outset = useTransform(
    () =>
      breath.get() * Math.min(11.5, push * (7.5 + shellH.get() / 80)) +
      (prefersReducedMotion ? 0 : 4 * voiceWave.loud.get()),
  );
  const outerW = useTransform(() => shellW.get() + 2 * outset.get());
  const outerH = useTransform(() => shellH.get() + 2 * outset.get());
  const outerR = useTransform(() => shellR.get() + outset.get());
  const outerY = useTransform(() => shellY.get() - outset.get());
  const light = useTransform(() => (graphics.thumpLight ? push * breath.get() : 0) + 0.4 * voiceWave.loud.get());
  const punch = graphics.thumpCover ? 0.1 * push : 0;
  // The cover and the compact pill's content punch along. Set directly: a CSS variable on the shell
  // would restyle everything inside it on every step.
  useEffect(
    () =>
      breath.on('change', (beat) => {
        shellRef.current
          ?.querySelectorAll<HTMLElement>('.media-cover, .idle-content')
          .forEach((el) => (el.style.scale = String(1 + punch * beat)));
        // The sung line glows along with the rim of the glass.
        shellRef.current
          ?.querySelectorAll<HTMLElement>('.lyrics-line')
          .forEach((el) => el.style.setProperty('--beat', String(light.get())));
      }),
    [breath, light, punch],
  );

  return (
    <motion.div
      style={{ scale: trial, transformOrigin: 'top' }}
      data-springs={sprung || undefined}
      data-glass={glass || undefined}
      data-cover-card={graphics.mediaArt === 'card' || undefined}
      data-waves={graphics.waves || undefined}
      data-long={long || undefined}
      onMouseDown={handleBackdropMouseDown}
      onMouseMove={handleCanvasMouseMove}
      className="flex h-full w-full items-start justify-center pt-[12px]"
    >
      <motion.div
        data-island-sleep-wrapper="true"
        animate={{
          opacity: isSleeping || dimmed || offstage ? 0 : 1,
          y: (isSleeping || offstage) && !prefersReducedMotion ? -46 : 0,
        }}
        transition={dimmed ? { duration: 0.24, ease: 'easeOut' } : sleepTransition}
        style={{ pointerEvents: isSleeping ? 'none' : 'auto' }}
        className="relative will-change-[transform,opacity]"
      >
        {/* True circular-capsule shell — NO clip-path inset slicing, NO distorted scaleX/scaleY shadow rectangle! */}
        <motion.div
          ref={shellRef}
          initial={
            startedWithGreeting && !prefersReducedMotion
              ? {
                  opacity: 0,
                  scale: 0.92,
                }
              : false
          }
          animate={{
            opacity: outOfSight ? 0 : 1,
            scale: outOfSight && !prefersReducedMotion ? 0.92 : 1,
          }}
          transition={shellTransition}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          style={{
            width: outerW,
            height: outerH,
            padding: outset,
            borderRadius: outerR,
            y: outerY,
            backgroundColor: glass ? 'transparent' : '#000000',
            boxShadow:
              glass
                ? '0 12px 32px rgba(0, 0, 0, 0.42)'
                : '0 14px 36px rgba(0, 0, 0, 0.68)',
            overflow: 'hidden',
            transformOrigin: 'top center',
            pointerEvents: isSleeping ? 'none' : 'auto',
            willChange: 'transform, opacity',
          }}
          className="island-surface relative flex items-center justify-center"
        >
        {glass && (
          <LiquidGlass
            surface={0}
            shellRef={shellRef}
            morph={shellMorph}
            radius={outerR}
            outset={outset}
            beat={light}
            voice={prefersReducedMotion ? undefined : voiceWave}
            tint={graphics.glassTint}
            fps={Number(graphics.glassFps)}
            target={visualTarget}
            active={!isSleeping && windowVisible}
            busy={viewMode !== 'idle'}
          />
        )}
        {graphics.waves && (
          <MusicWaves
            beat={breath}
            color={mediaAccent}
            strength={strength}
            visible={wavesVisible}
            on={wavesOn}
          />
        )}
        <AnimatePresence mode="popLayout" initial={false}>
          {welcome && (
            <motion.div key="welcome" exit={{ opacity: 0, transition: { duration: 0.2 } }}>
              <WelcomeView
                step={welcome}
                name={welcomeName}
                onNameChange={setWelcomeName}
                onStep={handleWelcomeStep}
                onPickEffects={handleWelcomeEffects}
              />
            </motion.div>
          )}

          {viewMode === 'idle' && (
            <motion.div
              key="idle"
              data-swap="view"
              {...contentSwap}
            >
              <IdleView
                clock={clock}
                indicator={indicator}
                activeDownload={activeDownload}
                activeNativeProgress={activeNativeProgress}
                idleMedia={idleMedia}
                sharpThumbUrl={sharpThumbUrl}
                playingCount={activePlayingCount}
                showWaveform={!wavesOn}
                mediaAccent={mediaAccent}
                build={build}
                antigravityIconDataUrl={antigravityIconDataUrl}
                onExpand={() => openExpanded()}
              />
            </motion.div>
          )}

          {viewMode === 'hover' && (
            <motion.div
              key="hover"
              data-swap="view"
              {...contentSwap}
            >
              <HoverView
                clock={clock}
                nextTodo={nextTodo}
                pendingCount={pendingTodos.length}
                unreadCount={unreadCount}
                activeDownload={activeDownload}
                activeNativeProgress={activeNativeProgress}
                idleMedia={idleMedia}
                sharpThumbUrl={sharpThumbUrl}
                playingCount={activePlayingCount}
                build={build}
                chromeIconDataUrl={chromeIconDataUrl}
                antigravityIconDataUrl={antigravityIconDataUrl}
                onExpand={() => openExpanded()}
              />
            </motion.div>
          )}

          {viewMode === 'greeting' && !outOfSight && greetingText !== null && (
            <motion.div
              key="greeting"
              initial={{ opacity: 1 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.08, ease: 'easeIn' } }}
            >
              <GreetingView
                greeting={greetingText}
                phase={greetingPhase}
                onClick={() => openExpanded()}
              />
            </motion.div>
          )}

          {viewMode === 'glimpse' && activeGlimpse && (
            <motion.div
              key="glimpse"
              data-swap="glimpse"
              {...(sprung
                ? contentSwap
                : {
                    initial: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 },
                    animate: prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 },
                    exit: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 },
                    transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] },
                  })}
              // Laid out at the final width when springing, so text never reflows mid-morph.
              style={sprung ? { width: visualTarget.w, flexShrink: 0 } : undefined}
              className={
                activeGlimpse.kind === 'notification'
                  ? 'w-full will-change-[transform,opacity]'
                  : 'will-change-[transform,opacity]'
              }
            >
              <GlimpseView
                event={activeGlimpse}
                activeDownload={activeDownload}
                activeNativeProgress={activeNativeProgress}
                chromeIconDataUrl={chromeIconDataUrl}
                antigravityIconDataUrl={antigravityIconDataUrl}
                inlineRepliesEnabled={appSettings.inlineRepliesEnabled}
                onClick={handleGlimpseClick}
                onReply={handleReplyNotification}
                onOpenChat={handleActivateNotification}
                onComposingChange={handleGlimpseComposingChange}
                onReplySent={dismissGlimpse}
              />
            </motion.div>
          )}

          {viewMode === 'alert' && activeAlert && (
            <motion.div
              key={`alert:${activeAlert.id}`}
              data-swap="alert"
              {...contentSwap}
            >
              <AlertView
                alert={activeAlert}
                chromeIconDataUrl={chromeIconDataUrl}
                antigravityIconDataUrl={antigravityIconDataUrl}
                onCompleteReminder={(todoId) => void handleCompleteReminderAlert(todoId)}
                onSnoozeReminder={(todoId) => void handleSnoozeReminderAlert(todoId)}
                onDownloadCommand={handleDownloadCommand}
                onDismiss={() => {
                  if (activeAlert.kind === 'notification') {
                    void handleDismissNotification(activeAlert.notificationId);
                  }
                  dismissAlert();
                }}
                onOpenContext={() => {
                  if (activeAlert.kind === 'notification') {
                    handleActivateNotification(activeAlert.notificationId);
                    dismissAlert();
                    return;
                  }
                  if (activeAlert.kind === 'native_progress') {
                    handleFocusNativeProgress(activeAlert.hwnd);
                    dismissAlert();
                    return;
                  }
                  openExpanded(
                    activeAlert.kind === 'reminder'
                      ? 'todos'
                      : activeAlert.kind === 'build'
                        ? 'build'
                        : 'inbox',
                  );
                }}
              />
            </motion.div>
          )}

          {viewMode === 'drop' && (
            <motion.div key="drop" data-swap="view" {...contentSwap}>
              <DropSquare
                {...visualTarget}
                onOpen={() => {
                  useShelfStore.getState().close();
                  openExpanded('clipboard');
                }}
              />
            </motion.div>
          )}

          {viewMode === 'voice' && voice && (
            <motion.div key={`voice:${voice.kind}`} data-swap="view" {...contentSwap} style={{ width: visualTarget.w }}>
              <VoiceView shown={voice} loud={voiceWave.loud} wave={glass && !prefersReducedMotion} onClick={voiceClick} />
            </motion.div>
          )}

          {viewMode === 'expanded' && (
            <motion.div
              key="expanded"
              data-swap="view"
              // Pinned to the top, so the header holds still while the height follows the content.
              className="self-start"
              {...contentSwap}
            >
              <ExpandedView
                clock={clock}
                now={now}
                tabs={tabs}
                activeTab={activeTab}
                height={expandedHeight}
                onFit={handleFit}
                onOpenSearch={() => setSearching('')}
                onOpenSettings={handleOpenSettings}
                onSelectTab={handleSelectTab}
                todos={todos}
                notifications={notifications}
                downloads={downloads}
                nativeProgress={nativeProgress}
                mediaBackdropUrl={mediaBackdropUrl}
                mediaOrbitalEdgeUrl={mediaOrbitalEdgeUrl}
                mediaAccent={mediaAccent}
                mediaCoverCard={graphics.mediaArt === 'card'}
                build={build}
                chromeIconDataUrl={chromeIconDataUrl}
                antigravityIconDataUrl={antigravityIconDataUrl}
                inlineRepliesEnabled={appSettings.inlineRepliesEnabled}
                todoInputRef={todoInputRef}
                settings={appSettings}
                mixerOpen={mixerOpen}
                onMixerOpen={setMixerOpen}
                onDim={setDimmed}
                onInputFocusChange={handleInputFocusChange}
                onAddTodo={handleAddTodo}
                onUpdateTodo={handleUpdateTodo}
                onToggleTodo={handleToggleTodo}
                onDeleteTodo={handleDeleteTodo}
                onClearCompletedTodos={handleClearCompletedTodos}
                onSortTodosByTime={handleSortTodosByTime}
                onDismissNotification={handleDismissNotification}
                onActivateNotification={handleActivateNotification}
                onReplyNotification={handleReplyNotification}
                onClearNotifications={handleClearNotifications}
                onDownloadCommand={handleDownloadCommand}
                onFocusNativeProgress={handleFocusNativeProgress}
                onDismissNativeProgress={handleDismissNativeProgress}
                onMediaCommand={handleMediaCommand}
                onDismissBuild={handleDismissBuild}
              />
            </motion.div>
          )}

          {viewMode === 'search' && (
            <motion.div key="search" data-swap="view" className="self-start" {...contentSwap}>
              <SearchPanel
                key={searching} // said again with other words
                words={searching ?? ''}
                listening={voiceState?.kind === 'behind'}
                now={now}
                onClose={() => setSearching(null)}
                onDone={contractToIdle}
                onInputFocusChange={handleInputFocusChange}
              />
            </motion.div>
          )}
        </AnimatePresence>
        </motion.div>

        <AnimatePresence>
          {mixerOpen && (
            <VolumeMixer
              x={(PAGE_WIDTH - 432) / 2}
              y={TOP_PAD + mixerTop}
              top={mixerTop}
              glass={
                glass
                  ? {
                      beat: light,
                      tint: graphics.glassTint,
                      fps: Number(graphics.glassFps),
                      active: !isSleeping && windowVisible,
                    }
                  : null
              }
              onHeight={setMixerHeight}
            />
          )}
        </AnimatePresence>
      </motion.div>

      {/* In-Viewport Full-Size (432x356) Cold-Launch GPU & DirectComposition Surface Warmup */}
      {warmupPhase !== 'off' && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            top: TOP_PAD,
            left: '50%',
            transform: 'translate3d(-50%, 0, 0)',
            opacity: warmupPhase === 'expanded' ? 0.004 : 0,
            transition: 'opacity 16ms linear',
            zIndex: -1,
            width: long ? LONG_SIZE.w : 432,
            height: long ? LONG_SIZE.h : 356,
            borderRadius: 32,
            overflow: 'hidden',
            pointerEvents: 'none',
            backgroundColor: '#000000',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.68)',
            willChange: 'transform, opacity',
          }}
        >
          <div className="flex h-full w-full flex-col gap-2.5 p-3">
            <div className="flex items-center justify-between px-0.5">
              <span className="tabular-clock text-[14px] font-semibold text-white/95">12:34</span>
              <div className="flex items-center gap-1 rounded-[20px] bg-[#0E0E11] p-1">
                <div className="rounded-[16px] bg-[#1A1A1E] px-2.5 py-1 text-[11.5px] font-medium text-white/95">
                  Tasks
                </div>
                <div className="px-2.5 py-1 text-[11.5px] font-medium text-white/55">Inbox</div>
                <div className="px-2.5 py-1 text-[11.5px] font-medium text-white/55">Media</div>
                <div className="px-2.5 py-1 text-[11.5px] font-medium text-white/55">Build</div>
              </div>
            </div>
            <div className="flex-1 rounded-[20px] bg-[#0E0E11] p-3" />
          </div>
        </div>
      )}
    </motion.div>
  );
}
