export interface TodoItem {
  id: string;
  title: string;
  completed: boolean;
  createdAt: number;
  completedAt: number | null;
  remindAt: number | null;
  reminded: boolean;
}

export type ChromeSiteCategory =
  | 'youtube'
  | 'gmail'
  | 'github'
  | 'whatsapp'
  | 'telegram'
  | 'instagram'
  | 'snapchat'
  | 'discord'
  | 'x'
  | 'calendar'
  | 'chrome'
  | 'system';

export type NotificationActionKind = 'chrome-web' | 'desktop-app' | 'uwp-app' | 'url';

export interface NotificationActionTarget {
  kind: NotificationActionKind;
  tabId?: number;
  url?: string;
  origin?: string;
  aumid?: string;
  processName?: string;
  exePath?: string;
}

export type ReplyPlatform = 'whatsapp' | 'instagram' | 'telegram';

export interface NotificationReplyMeta {
  platform: ReplyPlatform;
  senderName: string;
  origin: string;
  tabId?: number;
  threadId?: string;
  tag?: string;
}

export interface NotificationReplyResult {
  ok: boolean;
  error?: string;
  reason?: string;
}

export interface NotificationItem {
  id: string;
  wpnId?: number;
  appName: string;
  title: string;
  body: string;
  timestamp: number;
  read: boolean;
  source: 'windows' | 'mock' | 'chrome-ext';
  isChrome: boolean;
  siteDomain?: string;
  siteIconUrl?: string | null;
  siteCategory: ChromeSiteCategory;
  thumbnailBase64?: string | null;
  imageDataUrl?: string | null;
  avatarDataUrl?: string | null;
  appIconDataUrl?: string | null;
  senderIconDataUrl?: string | null;
  emailSubject?: string | null;
  emailSnippet?: string | null;
  /** The one-time code in the email. */
  mailCode?: string | null;
  /** The page the email's main button leads to. */
  mailLink?: string | null;
  clickUrl?: string | null;
  threadId?: string | null;
  accountIndex?: number | null;
  senderName?: string | null;
  canReply?: boolean;
  replyMeta?: NotificationReplyMeta;
  actionTarget?: NotificationActionTarget;
}

/** Everything of the past 48 hours, newest first. */
export interface NotificationHistory {
  items: NotificationItem[];
  /** By app name. */
  icons: Record<string, string>;
}

export type NativeProgressState = 'in_progress' | 'paused' | 'complete';

export interface NativeProgressItem {
  id: string; // e.g. "native:<hwnd>"
  hwnd: number;
  appName: string;
  appIconDataUrl?: string | null;
  title: string;
  subtitle: string;
  percent: number; // 0..100 or -1 for indeterminate
  state: NativeProgressState;
  startedAt: number;
  finishedAt?: number;
}

export interface ChromeDownloadItem {
  id: number;
  filename: string;
  fullPath: string;
  url: string;
  state: 'in_progress' | 'complete' | 'interrupted';
  paused: boolean;
  bytesReceived: number;
  totalBytes: number;
  progress: number;
  speedBps: number;
  etaSec: number | null;
  startedAt: number;
  finishedAt?: number;
  appIconDataUrl?: string | null;
}

export interface ChromeDownloadsState {
  items: ChromeDownloadItem[];
  bridgeConnected: boolean;
  chromeMediaCount: number;
}

export type DownloadCommandAction =
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'open'
  | 'showInFolder'
  | 'dismiss';

export interface DownloadCommand {
  action: DownloadCommandAction;
  downloadId: number;
}

export type MediaPlaybackStatus = 'playing' | 'paused' | 'stopped';

export type MediaSourceType =
  | 'youtube'
  | 'ytmusic'
  | 'spotify'
  | 'twitch'
  | 'vlc'
  | 'edge'
  | 'web'
  | 'other';

export interface MediaSessionItem {
  id: string; // e.g. "gsmtc:<aumid>", "win32:vlc", or "chrome-tab:<tabId>"
  origin?: 'gsmtc' | 'win32' | 'chrome-ext';
  sourceType?: MediaSourceType;
  sourceLabel: string; // "YouTube", "YT Music", "Chrome", "Spotify", "VLC", "Edge"
  title: string;
  artist: string;
  status: MediaPlaybackStatus;
  positionSec: number;
  durationSec: number;
  lastUpdatedMs: number;
  thumbnailUrl?: string | null; // Base64 data URL (GSMTC/VLC) or HTTPS URL (Chrome ext)
  tabIconUrl?: string | null; // Live Chrome tab favicon URL
  appIconDataUrl?: string | null; // Cached official app/tab icon data URL
  canNext?: boolean;
  canPrev?: boolean;
  canSeek?: boolean;
  hasTimeline?: boolean;
  isLive?: boolean;
  isAtLiveEdge?: boolean;
  liveEdgeSec?: number;
  isShortForm?: boolean;
  canLike?: boolean;
  isLiked?: boolean;
  isMuted?: boolean;
  statusNote?: string;
}

export type GlimpseKind =
  | 'download_start'
  | 'download_paused'
  | 'download_cancelled'
  | 'native_progress'
  | 'media_youtube'
  | 'media_ytmusic'
  | 'media_other'
  | 'media_solo'
  | 'build_active'
  | 'task_upcoming'
  | 'task_completed'
  | 'power_ac'
  | 'power_battery'
  | 'focus_over'
  | 'notification';

export interface GlimpseEvent {
  id: string;
  kind: GlimpseKind;
  title: string;
  subtitle?: string;
  accentColor: string;
  thumbnailUrl?: string | null;
  targetTab: 'control' | 'tasks' | 'inbox' | 'media' | 'build';
  durationMs: number;
  mediaSessionId?: string;
  notificationId?: string;
  nativeProgressId?: string;
  playing?: boolean;
  appName?: string;
  siteCategory?: ChromeSiteCategory;
  buildStepLabel?: string;
  agent?: BuildAgent;
  avatarDataUrl?: string | null;
  imageDataUrl?: string | null;
  appIconDataUrl?: string | null;
  senderIconDataUrl?: string | null;
  emailSubject?: string | null;
  emailSnippet?: string | null;
  mailCode?: string | null;
  mailLink?: string | null;
  canReply?: boolean;
  replyMeta?: NotificationReplyMeta;
}

export type PowerState = 'ac' | 'battery';

export type MediaAction =
  | 'toggle'
  | 'next'
  | 'previous'
  | 'seek'
  | 'pause'
  | 'play'
  | 'jump-to-live'
  | 'toggle-like';

export type MediaCommand =
  | {
      sessionId: string;
      action: MediaAction;
      seekSec?: number;
    }
  | {
      action: 'pauseOthers';
      keepSessionId: string;
    };

export type TaskItemStatus = 'pending' | 'in_progress' | 'done' | 'error';

export interface BuildTaskItem {
  id: string;
  label: string;
  status: TaskItemStatus;
}

export type BuildSessionState = 'running' | 'done' | 'error' | 'idle';
export type BuildSessionSource = 'mcp' | 'http' | 'task_md' | 'simulator';

export type BuildAgent = 'antigravity' | 'claude';

export interface BuildSession {
  active: boolean;
  sessionTitle: string;
  tasks: BuildTaskItem[];
  liveActivity?: string;
  state: BuildSessionState;
  startedAt: number;
  finishedAt?: number;
  summary?: string;
  source: BuildSessionSource;
  antigravityIconDataUrl?: string | null;
  agent?: BuildAgent;
  /** Needs an answer or an OK before it can go on. */
  waiting?: boolean;
  /** How many more sessions run besides this one. */
  others?: number;
}

export type AlertPayload =
  | {
      kind: 'reminder';
      id: string;
      todoId: string;
      title: string;
      subtitle: string;
      timestamp: number;
    }
  | {
      kind: 'notification';
      id: string;
      notificationId: string;
      appName: string;
      title: string;
      body: string;
      timestamp: number;
      isChrome: boolean;
      siteDomain?: string;
      siteCategory: ChromeSiteCategory;
      thumbnailBase64?: string | null;
      imageDataUrl?: string | null;
      avatarDataUrl?: string | null;
      appIconDataUrl?: string | null;
      senderIconDataUrl?: string | null;
      emailSubject?: string | null;
      emailSnippet?: string | null;
      mailCode?: string | null;
      mailLink?: string | null;
      canReply?: boolean;
      replyMeta?: NotificationReplyMeta;
    }
  | {
      kind: 'download';
      id: string;
      downloadId: number;
      filename: string;
      fullPath: string;
      totalBytes: number;
      state: 'complete' | 'interrupted';
      timestamp: number;
      appIconDataUrl?: string | null;
    }
  | {
      kind: 'build';
      id: string;
      title: string;
      sessionTitle: string;
      summary?: string;
      state: 'done' | 'error';
      timestamp: number;
      antigravityIconDataUrl?: string | null;
      agent?: BuildAgent;
    }
  | {
      kind: 'native_progress';
      id: string;
      progressId: string;
      hwnd: number;
      appName: string;
      title: string;
      subtitle?: string;
      timestamp: number;
      appIconDataUrl?: string | null;
    };

export interface InitialIslandState {
  todos: TodoItem[];
  notifications: NotificationItem[];
  downloads: ChromeDownloadsState;
  nativeProgress: NativeProgressItem[];
  mediaSessions: MediaSessionItem[];
  build: BuildSession | null;
  visible: boolean;
  chromeIconDataUrl: string | null;
  antigravityIconDataUrl: string | null;
}

export interface AddTodoInput {
  title: string;
  remindAt: number | null;
}

export interface UpdateTodoInput {
  id: string;
  title?: string;
  remindAt?: number | null;
}

export interface ControlSwitch {
  on: boolean;
  /** The network or device in use. */
  name: string | null;
}

/** Anything this PC does not have is null. Brightness and volume run from 0 to 100. */
export interface ControlState {
  wifi: ControlSwitch | null;
  bluetooth: ControlSwitch | null;
  brightness: number | null;
  volume: number | null;
}

/** Switches of the control center beyond its sliders, Wi-Fi and Bluetooth. */
export type MoreControl =
  | 'nightLight'
  | 'darkMode'
  | 'quiet'
  | 'mic'
  | 'stayAwake'
  | 'hotspot'
  | 'airplane'
  | 'hideTaskbar'
  | 'mute'
  | 'captions'
  | 'magnifier'
  | 'keyboard'
  /** Not a switch: on while something is in it, and its name is the size in bytes. */
  | 'emptyBin';

/** Only what was asked for. Anything this PC cannot do right now is null. */
export type MoreControls = Partial<Record<MoreControl, ControlSwitch | null>>;

/** What a tile can do once. */
export type TileAction =
  | 'screenshot'
  | 'record'
  | 'colour'
  | 'copyText'
  | 'cast'
  | 'project'
  | 'desktop'
  | 'dictate'
  | 'emoji'
  | 'calculator'
  | 'taskManager'
  | 'files'
  | 'screenOff'
  | 'lock'
  | 'sleep'
  | 'restart'
  | 'shutDown';

export interface InstalledApp {
  id: string;
  name: string;
}

export interface SoundOutput {
  id: string;
  name: string;
  kind: 'speakers' | 'headphones' | 'screen';
  inUse: boolean;
}

export interface AppVolume {
  id: string;
  name: string;
  iconDataUrl: string | null;
  volume: number;
}

export interface WifiNetwork {
  name: string;
  /** 1 to 4, or null if unknown. */
  bars: number | null;
  secured: boolean;
  saved: boolean;
}

export interface WifiNetworks {
  /** 'saved': the list could not be read, so these are only the networks this PC remembers. */
  source: 'windows' | 'panel' | 'saved';
  networks: WifiNetwork[];
}

export interface BluetoothItem {
  id: string;
  name: string;
  kind: 'audio' | 'phone' | 'computer' | 'tv' | 'other';
  paired: boolean;
  connected: boolean;
}

export interface BluetoothAround {
  devices: BluetoothItem[];
  searching: boolean;
}

export interface BluetoothCode {
  code: string;
  /** Ask whether the device shows the same code. Otherwise the user types it there. */
  compare: boolean;
}

export interface IslandAPI {
  setIgnoreMouseEvents: (ignore: boolean) => void;
  setFocusable: (focusable: boolean) => void;
  setIdleSleep: (sleeping: boolean) => void;
  getInitialState: () => Promise<InitialIslandState>;
  getStartupGreeting: () => Promise<string | null>;
  getStartupGreetingSync: () => string | null;
  addTodo: (input: AddTodoInput) => Promise<TodoItem[]>;
  updateTodo: (input: UpdateTodoInput) => Promise<TodoItem[]>;
  toggleTodo: (id: string) => Promise<TodoItem[]>;
  deleteTodo: (id: string) => Promise<TodoItem[]>;
  clearCompletedTodos: () => Promise<TodoItem[]>;
  sortTodosByTime: () => Promise<TodoItem[]>;
  snoozeTodo: (id: string, minutes?: number) => Promise<TodoItem[]>;
  dismissNotification: (id: string) => Promise<NotificationItem[]>;
  clearNotifications: () => Promise<NotificationItem[]>;
  markNotificationsRead: () => Promise<NotificationItem[]>;
  activateNotification: (
    id: string,
    meta?: {
      app?: string | null;
      domain?: string | null;
      launchUrl?: string | null;
      clickUrl?: string | null;
      threadId?: string | null;
      accountIndex?: number | null;
      senderName?: string | null;
      emailSubject?: string | null;
    },
  ) => Promise<void>;
  replyToNotification: (id: string, text: string) => Promise<NotificationReplyResult>;
  markChatRead: (id: string) => Promise<NotificationReplyResult>;
  copyMailCode: (id: string) => Promise<boolean>;
  openMailLink: (id: string) => Promise<boolean>;
  getNotificationHistory: () => Promise<NotificationHistory>;
  clearNotificationHistory: () => Promise<void>;
  dismissNativeProgress: (id: string) => Promise<NativeProgressItem[]>;
  focusWindow: (hwnd: number) => Promise<void>;
  sendMediaCommand: (command: MediaCommand) => Promise<void>;
  fetchThumbnailDataUrl: (url: string) => Promise<string | null>;
  sendDownloadCommand: (command: DownloadCommand) => Promise<void>;
  dismissBuild: () => Promise<BuildSession | null>;
  onToggleExpand: (cb: () => void) => () => void;
  onCollapse: (cb: () => void) => () => void;
  onAlert: (cb: (alert: AlertPayload) => void) => () => void;
  onTodosUpdated: (cb: (todos: TodoItem[]) => void) => () => void;
  onNotificationsUpdated: (cb: (notifications: NotificationItem[]) => void) => () => void;
  onDownloadsUpdated: (cb: (downloads: ChromeDownloadsState) => void) => () => void;
  onNativeProgressUpdated: (cb: (items: NativeProgressItem[]) => void) => () => void;
  onMediaSessionsUpdated: (cb: (sessions: MediaSessionItem[]) => void) => () => void;
  onBuildUpdated: (cb: (build: BuildSession | null) => void) => () => void;
  onVisibilityChanged: (cb: (visible: boolean) => void) => () => void;
  onWake: (cb: () => void) => () => void;
  onPowerChange: (cb: (state: PowerState) => void) => () => void;
}

export type QualityPreset = 'lite' | 'balanced' | 'extreme' | 'custom';

/** Everything a graphics preset decides. "custom" lets the user pick each one. */
export interface Graphics {
  motion: 'calm' | 'springy' | 'liquid';
  /** Share of the screen's own refresh rate. */
  frameRate: 'full' | 'half' | 'third';
  glass: boolean;
  glassTint: 'clear' | 'normal' | 'dark';
  /** How often the picture behind the glass refreshes, per second. */
  glassFps: '15' | '30' | '60';
  mediaArt: 'card' | 'background';
  /** Move with music at all; AppSettings.musicEffect says how. */
  thump: boolean;
  thumpStrength: 'soft' | 'normal' | 'strong';
  thumpCover: boolean;
  thumpLight: boolean;
}

export interface AppSettings {
  /** Empty until the first-launch welcome is finished. */
  userName: string;
  launchAtStartup: boolean;
  startupGreetingEnabled: boolean;
  smartRecencyExpand: boolean;
  qualityPreset: QualityPreset;
  clockFormat: '24h' | '12h';
  showClockSeconds: boolean;
  hoverPeekEnabled: boolean;
  glimpseDurationPreset: 'snappy' | 'default' | 'relaxed';
  windaiOnlyNotifications: boolean;
  /** Nothing shows while a game, a film or anything else fills the screen. */
  quietInFullscreen: boolean;
  /** WhatsApp and Instagram chats that are being read on the phone do not pop up. */
  quietPhoneChats: boolean;
  inlineRepliesEnabled: boolean;
  interactiveExtraHold: boolean;
  collapseOnOutsideClick: boolean;
  nativeProgressAlerts: boolean;
  detectDesktopPlayersFallback: boolean;
  ignoreFeedAutoplay: boolean;
  /** Let YouTube videos move the island too, not only music services. */
  breatheWithYoutube: boolean;
  /** Thump needs Extreme or Custom, waves work in every preset. */
  musicEffect: 'thump' | 'waves' | 'both';
  /** Lyrics in the Media tab, looked up at lrclib.net. */
  showLyrics: boolean;
  customGraphics: Graphics;
  /** On battery: half the frame rate, a slower glass background and no music effect. */
  saveOnBattery: boolean;
  /** Seconds before the collapsed pill hides. */
  idleHide: '3' | '10' | '30' | 'never';
  stayForMusic: boolean;
  /** In percent, 80 to 130. Scales the whole island. */
  islandSize: number;
  /** "length" lays everything that opens out lower and wider. */
  islandShape: 'height' | 'length';
  /** What fills the right half of the control center. */
  /** Which big tile the original layout of the control center has. */
  bigTile: BigTile;
  temperatureUnit: 'celsius' | 'fahrenheit';
  weatherCity: City | null;
  voiceEnabled: boolean;
}

/** What the voice pill shows. */
export interface VoiceShown {
  /** `behind`: still listening, while the island shows what was found. */
  kind: 'listening' | 'behind' | 'working' | 'typing' | 'done' | 'answer' | 'ask' | 'unsure' | 'problem';
  icon?: string;
  text?: string;
  value?: string;
}

export type VoiceTimer = { do: 'start'; ms: number } | { do: 'pause' | 'resume' | 'stop' };

export interface VoiceStatus {
  /** False on processors without AVX2. */
  supported: boolean;
  /** Another program has the shortcut. */
  taken: boolean;
  /** For commands in free wording. `waiting`: goes on when the internet is back. */
  model: { state: 'missing' | 'loading' | 'waiting' | 'ready' | 'failed'; percent: number };
}

export type BigTile = 'weather' | 'calendar' | 'timer' | 'stats';

export interface City {
  name: string;
  /** State or province; empty where there is none. */
  region: string;
  country: string;
  latitude: number;
  longitude: number;
}

export type CalendarProblem = 'badLink' | 'offline' | 'gone' | 'notCalendar' | 'notSaved';

/** Times are in milliseconds. */
export interface CalendarEvent {
  id: string;
  /** The id of its calendar. */
  calendar: string;
  title: string;
  start: number;
  /** Not part of the event any more. For whole days this is a midnight. */
  end: number;
  allDay: boolean;
}

/** Everything from today on that the connected calendars hold, in order. */
export interface Agenda {
  calendars: Array<{ id: string; name: string; problem: CalendarProblem | null }>;
  events: CalendarEvent[];
  updatedAt: number | null;
}

/** Temperatures are in °C. */
export interface Weather {
  temperature: number;
  /** WMO weather code. */
  code: number;
  day: boolean;
  /** Local time in the city, like "2026-12-24T18:00". */
  hours: Array<{ time: string; temperature: number; code: number; day: boolean }>;
  /** Chance of rain today in percent. */
  rain: number | null;
  /** US air quality index. */
  aqi: number | null;
}

/** What LRCLIB has for a song: lines like "[01:02.30] words", or only the words. */
export interface LyricsText {
  synced: string | null;
  plain: string | null;
}

/** In percent; null is something this PC does not have. */
export interface PcStats {
  battery: number | null;
  charging: boolean;
  memory: number | null;
  cpu: number | null;
  gpu: number | null;
  gpuName: string | null;
}

/** One thing in the Clipboard tab. A long text comes shortened. */
export interface ShelfItem {
  id: string;
  kind: 'text' | 'link' | 'files';
  /** Name of the page or of the first file; empty for a text. */
  title: string;
  text: string;
  paths: string[];
  size: number;
  /** Stays after a restart of Windows. */
  pinned: boolean;
  addedAt: number;
  thumb: string | null;
  /** The thumbnail shows the file itself, not the icon of its type. */
  picture: boolean;
  /** Its files are gone. */
  missing: boolean;
}

/** A file or folder the search found. */
export interface FoundFile {
  path: string;
  name: string;
  /** Where it is; inside the user's own folder without the way there. */
  folder: string;
  dir: boolean;
  size: number;
  changedAt: number;
  /** Reading it would download it first. */
  cloud: boolean;
}

export interface SearchResults {
  files: FoundFile[];
  /** The names of all files are still being read, so asking again can find more. */
  listing: boolean;
}

/** What a file looks like inside. */
export type FilePreview =
  | { kind: 'picture'; src: string }
  | { kind: 'pdf'; pages: number }
  | { kind: 'page'; blocks: { look: 'heading' | 'bullet' | 'text' | 'row'; cells: string[] }[] }
  | { kind: 'sheet'; rows: string[][] }
  | { kind: 'text'; text: string }
  | { kind: 'list'; names: { name: string; dir: boolean }[]; total: number }
  | { kind: 'nothing' };

/** What is being held above the island; "none" is something it cannot keep. */
export interface ShelfHover {
  kind: ShelfItem['kind'] | 'none';
  title: string;
  count: number;
}

export interface IntegrationsStatus {
  appVersion: string;
  dataDir: string;
  chromeBridgeConnected: boolean;
  chromeMediaCount: number;
  chromeExtensionPath: string;
  antigravityConfigured: boolean;
  claudeConfigured: boolean;
  mcpServerPath: string;
}
