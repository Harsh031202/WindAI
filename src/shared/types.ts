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
  clickUrl?: string | null;
  threadId?: string | null;
  accountIndex?: number | null;
  senderName?: string | null;
  canReply?: boolean;
  replyMeta?: NotificationReplyMeta;
  actionTarget?: NotificationActionTarget;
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
  | 'notification';

export interface GlimpseEvent {
  id: string;
  kind: GlimpseKind;
  title: string;
  subtitle?: string;
  accentColor: string;
  thumbnailUrl?: string | null;
  targetTab: 'tasks' | 'inbox' | 'media' | 'build';
  durationMs: number;
  mediaSessionId?: string;
  notificationId?: string;
  nativeProgressId?: string;
  playing?: boolean;
  appName?: string;
  siteCategory?: ChromeSiteCategory;
  buildStepLabel?: string;
  avatarDataUrl?: string | null;
  imageDataUrl?: string | null;
  appIconDataUrl?: string | null;
  senderIconDataUrl?: string | null;
  emailSubject?: string | null;
  emailSnippet?: string | null;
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
  onGlimpsePreview: (cb: (event: GlimpseEvent) => void) => () => void;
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
  customGraphics: Graphics;
  /** On battery: half the frame rate, a slower glass background and no music effect. */
  saveOnBattery: boolean;
  /** Seconds before the collapsed pill hides. */
  idleHide: '3' | '10' | '30' | 'never';
  stayForMusic: boolean;
}

export interface IntegrationsStatus {
  appVersion: string;
  dataDir: string;
  chromeBridgeConnected: boolean;
  chromeMediaCount: number;
  chromeExtensionPath: string;
  antigravityConfigured: boolean;
  mcpServerPath: string;
}
