import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  Agenda,
  AddTodoInput,
  AlertPayload,
  AppSettings,
  AppVolume,
  BluetoothAround,
  BluetoothCode,
  BuildSession,
  ChromeDownloadsState,
  City,
  ControlState,
  MoreControl,
  MoreControls,
  DownloadCommand,
  InitialIslandState,
  InstalledApp,
  IntegrationsStatus,
  IslandAPI,
  LyricsText,
  MediaCommand,
  MediaSessionItem,
  NativeProgressItem,
  NotificationHistory,
  NotificationItem,
  NotificationReplyResult,
  PcStats,
  PowerState,
  FilePreview,
  FoundFile,
  SearchResults,
  ShelfHover,
  ShelfItem,
  SoundOutput,
  TileAction,
  TodoItem,
  UpdateTodoInput,
  VoiceShown,
  VoiceStatus,
  VoiceTimer,
  Weather,
  WifiNetworks,
  CalendarEvent,
} from '@shared/types';

function subscribe<T>(eventName: string, callback: (payload: T) => void): () => void {
  let disposed = false;
  let unlisten: UnlistenFn | null = null;

  void listen<T>(eventName, (event) => {
    if (!disposed) {
      callback(event.payload);
    }
  })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => {
      // Ignore event registration failure outside Tauri runtime
    });

  return () => {
    disposed = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}

function subscribeVoid(eventName: string, callback: () => void): () => void {
  return subscribe<unknown>(eventName, () => {
    callback();
  });
}

let cachedGreeting: string | null = null;
let greetingConsumed = false;
let welcomePending = false;
let initialized = false;
let lastBounds: { x: number; y: number; w: number; h: number } | null = null;

export function reportIslandBounds(x: number, y: number, width: number, height: number): void {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const rw = Math.round(Math.max(0, width));
  const rh = Math.round(Math.max(0, height));
  const isZero = rw === 0 && rh === 0;
  if (lastBounds) {
    const wasZero = lastBounds.w === 0 && lastBounds.h === 0;
    if (
      isZero === wasZero &&
      Math.abs(rx - lastBounds.x) <= 1 &&
      Math.abs(ry - lastBounds.y) <= 1 &&
      Math.abs(rw - lastBounds.w) <= 1 &&
      Math.abs(rh - lastBounds.h) <= 1
    ) {
      return;
    }
  }
  lastBounds = { x: rx, y: ry, w: rw, h: rh };
  void invoke('set_island_bounds', { x: rx, y: ry, width: rw, height: rh }).catch(() => {});
}

export function onIslandHoverState(callback: (isInside: boolean) => void): () => void {
  return subscribe<boolean>('island:hover-state', callback);
}

export function onNotificationEnriched(callback: (item: NotificationItem) => void): () => void {
  return subscribe<NotificationItem>('notification:enriched', callback);
}

export function onIslandOutsideClick(callback: () => void): () => void {
  return subscribeVoid('island:outside-click', callback);
}

export function getAppSettings(): Promise<AppSettings> {
  return invoke<AppSettings>('get_app_settings');
}

/** True until the user has gone through the first-launch welcome. */
export function isWelcomePending(): boolean {
  return welcomePending;
}

export function updateAppSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>('update_app_settings', { settings });
}

/** What the settings show right now. `held` while a slider is being dragged, `front` while the user is in them. */
export interface SettingsDraft {
  settings: AppSettings;
  held: boolean;
  front: boolean;
}

/** Shows a draft on the island before it is saved. Null when the settings close. */
export function previewSettings(draft: SettingsDraft | null): void {
  void emit('settings:preview', draft).catch(() => {});
}

export function onSettingsPreview(callback: (draft: SettingsDraft | null) => void): () => void {
  return subscribe('settings:preview', callback);
}

/** Beside the settings with this point of the page halfway down the screen, or back at the top (null). */
export function placeIsland(beside: number | null): Promise<void> {
  return invoke<void>('place_island', { beside }).catch(() => {});
}

/** Zooms the window to a saved size. */
export function resizeIsland(percent: number): Promise<void> {
  return invoke<void>('resize_island', { percent }).catch(() => {});
}

export function onSettingsUpdated(callback: (settings: AppSettings) => void): () => void {
  return subscribe<AppSettings>('settings:updated', callback);
}

/** Resolves when it is time for the greeting. */
export function waitUntilSignedIn(): Promise<void> {
  return invoke<void>('wait_until_signed_in');
}

export function previewStartupGreeting(userName: string): Promise<string | null> {
  return invoke<string | null>('preview_startup_greeting', { userName });
}

export function onPreviewGreeting(callback: (greeting: string) => void): () => void {
  return subscribe<string>('island:preview-greeting', callback);
}

export function getIntegrationsStatus(): Promise<IntegrationsStatus> {
  return invoke<IntegrationsStatus>('get_integrations_status');
}

export function openPathInExplorer(kind: 'data' | 'chrome-ext'): Promise<boolean> {
  return invoke<boolean>('open_path_in_explorer', { kind });
}

export function syncAntigravityMcp(): Promise<boolean> {
  return invoke<boolean>('sync_antigravity_mcp');
}

/** Adds WindAI's hooks to Claude Code's settings, or takes them out. False means nothing changed. */
export function setClaudeConnected(enabled: boolean): Promise<boolean> {
  return invoke<boolean>('set_claude_connected', { enabled });
}

export function showNextBuild(): Promise<void> {
  return invoke('show_next_build');
}

/** Turns live capture on or off. False means Windows refused, so nothing may be captured. */
export function setExtremeGlassCapture(enabled: boolean): Promise<boolean> {
  return invoke<boolean>('set_extreme_glass_capture', { enabled }).catch(() => false);
}

/** Half-size BGRA pixels of a physical-pixel screen rect, after an 8-byte `[w, h]` header (alone if unchanged). */
export function capturePillBackdrop(
  surface: number,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('capture_pill_backdrop', { surface, x, y, w, h });
}

/** Follows the sound of these programs (exe names without ".exe"); an empty list stops listening. */
export function setMusicPulse(players: string[]): Promise<void> {
  return invoke<void>('set_music_pulse', { players }).catch(() => {});
}

/** The version of a newer release, or null when this is the latest one. */
export function checkForUpdate(): Promise<string | null> {
  return invoke<string | null>('check_for_update');
}

/** Installs the release `checkForUpdate` found. Settles only if that failed. */
export function installUpdate(): Promise<void> {
  return invoke<void>('install_update');
}

export function onUpdateProgress(callback: (percent: number) => void): () => void {
  return subscribe<number>('update:progress', callback);
}

export function openSettings(): void {
  void invoke('open_settings_window').catch(() => {});
}

export function onMusicLevel(callback: (level: number) => void): () => void {
  return subscribe<number>('music:level', callback);
}

/** Physical screen position of our page's top-left corner, now and after every window move. */
export function trackWindowOrigin(callback: (origin: { x: number; y: number }) => void): () => void {
  let live = true;
  const read = () => {
    void getCurrentWindow()
      .innerPosition()
      .then((p) => {
        if (live) callback({ x: p.x, y: p.y });
      })
      .catch(() => {});
  };
  read();
  const offs = [subscribeVoid('tauri://move', read), subscribeVoid('tauri://scale-change', read)];
  return () => {
    live = false;
    offs.forEach((off) => off());
  };
}

export function getControlState(): Promise<ControlState> {
  return invoke<ControlState>('get_control_state');
}

export function getMoreControls(kinds: MoreControl[]): Promise<MoreControls> {
  return invoke<MoreControls>('get_more_controls', { kinds });
}

export function setMoreControl(kind: MoreControl, on: boolean): Promise<void> {
  return invoke<void>('set_more_control', { kind, on });
}

/** Closes the island first. */
export function runTileAction(action: TileAction): void {
  void invoke('run_tile_action', { action }).catch(() => {});
}

export function getInstalledApps(): Promise<InstalledApp[]> {
  return invoke<InstalledApp[]>('get_installed_apps');
}

/** Closes the island too. */
export function openInstalledApp(id: string): void {
  void invoke('open_installed_app', { id }).catch(() => {});
}

export function setRadio(kind: 'wifi' | 'bluetooth', on: boolean): Promise<void> {
  return invoke<void>('set_radio', { kind, on });
}

export function setBrightness(percent: number): Promise<void> {
  return invoke<void>('set_brightness', { percent });
}

export function setVolume(percent: number): Promise<void> {
  return invoke<void>('set_volume', { percent });
}

/** Everything that can play sound right now. */
export function getSoundOutputs(): Promise<SoundOutput[]> {
  return invoke<SoundOutput[]>('get_sound_outputs');
}

export function setSoundOutput(id: string): Promise<void> {
  return invoke<void>('set_sound_output', { id });
}

/** Every program with an open sound stream, system sounds first. */
export function getAppVolumes(): Promise<AppVolume[]> {
  return invoke<AppVolume[]>('get_app_volumes');
}

export function setAppVolume(id: string, percent: number): Promise<void> {
  return invoke<void>('set_app_volume', { id, percent });
}

/** `search` looks around again instead of using what Windows already knows. */
export function getWifiNetworks(search: boolean): Promise<WifiNetworks> {
  return invoke<WifiNetworks>('get_wifi_networks', { search });
}

export function connectWifi(
  name: string,
  password: string | null,
): Promise<'connected' | 'password' | 'failed'> {
  return invoke('connect_wifi', { name, password });
}

export function openWindowsWifi(): void {
  void invoke('open_windows_wifi').catch(() => {});
}

let bluetoothWatch: Promise<unknown> = Promise.resolve();

/** Starts (or restarts) looking for devices, or stops. One after the other, so a stop never overtakes a start. */
export function watchBluetooth(on: boolean): void {
  bluetoothWatch = bluetoothWatch
    .then(() => invoke('watch_bluetooth', { on }))
    .catch(() => {});
}

export function onBluetoothDevices(callback: (around: BluetoothAround) => void): () => void {
  return subscribe<BluetoothAround>('bluetooth:devices', callback);
}

/** Pairs first if needed. Ends the search. */
export function connectBluetooth(id: string): Promise<'connected' | 'paired' | 'failed'> {
  return invoke('connect_bluetooth', { id });
}

export function disconnectBluetooth(id: string): Promise<boolean> {
  return invoke<boolean>('disconnect_bluetooth', { id });
}

export function onBluetoothCode(callback: (code: BluetoothCode) => void): () => void {
  return subscribe<BluetoothCode>('bluetooth:code', callback);
}

/** "No" also ends whatever `connectBluetooth` is doing. */
export function answerBluetooth(yes: boolean): void {
  void invoke('answer_bluetooth', { yes }).catch(() => {});
}

/** Hides all notifications while `quiet`; `onFocusOver` follows at `endsAt` (epoch milliseconds). */
export function runFocusTimer(quiet: boolean, endsAt: number | null): void {
  void invoke('run_focus_timer', { quiet, endsAt }).catch(() => {});
}

export function onFocusOver(callback: () => void): () => void {
  return subscribeVoid('focus:over', callback);
}

/** True while something is in fullscreen and the user wants no interruptions then. */
export function onVoiceState(callback: (shown: Omit<VoiceShown, 'kind'> & { kind: VoiceShown['kind'] | 'closed' }) => void): () => void {
  return subscribe('voice:state', callback);
}

/** 0..1, about 30 times a second while the keys are held. */
export function onVoiceLevel(callback: (level: number) => void): () => void {
  return subscribe('voice:level', callback);
}

/** Someone said "find" and these words. */
export function onVoiceFind(callback: (words: string) => void): () => void {
  return subscribe('voice:find', callback);
}

/** Someone asked to see this tab of the island. */
export function onVoiceShow(callback: (tab: 'todos' | 'inbox') => void): () => void {
  return subscribe('voice:show', callback);
}

/** "Set a timer for ten minutes", "stop the timer". */
export function onVoiceTimer(callback: (order: VoiceTimer) => void): () => void {
  return subscribe('voice:timer', callback);
}

export function getVoiceStatus(): Promise<VoiceStatus> {
  return invoke<VoiceStatus>('get_voice_status');
}

export function onVoiceStatus(callback: (status: VoiceStatus) => void): () => void {
  return subscribe('voice:status', callback);
}

export function getVoiceModel(): void {
  void invoke('get_voice_model').catch(() => {});
}

export function openMicrophoneSettings(): void {
  void invoke('open_microphone_settings').catch(() => {});
}

export function onFullscreenQuiet(callback: (quiet: boolean) => void): () => void {
  void invoke<boolean>('is_fullscreen_quiet').then(callback).catch(() => {});
  return subscribe<boolean>('island:fullscreen', callback);
}

/** Messages (ids) that were read on the phone, so their pop-up can go. */
export function onReadElsewhere(callback: (ids: string[]) => void): () => void {
  return subscribe<string[]>('notifications:read-elsewhere', callback);
}

export function getPcStats(): Promise<PcStats> {
  return invoke<PcStats>('get_pc_stats');
}

/** Level in percent, null when unknown, and whether it is taking charge. */
export function getBattery(): Promise<[level: number | null, charging: boolean]> {
  return invoke('get_battery');
}

/** Extreme's charging ripple, over the whole screen. */
export function playScreenRipple(islandSize: number): void {
  void invoke('play_screen_ripple', { islandSize }).catch(() => undefined);
}

export function searchCities(name: string): Promise<City[]> {
  return invoke<City[]>('search_cities', { name });
}

export function getWeather({ latitude, longitude }: City): Promise<Weather> {
  return invoke<Weather>('get_weather', { latitude, longitude });
}

/** What was saved last, without going online. */
export function getCalendar(): Promise<Agenda> {
  return invoke<Agenda>('get_calendar');
}

/** The saved events between two times, such as those of another month. */
export function getCalendarDays(from: number, to: number): Promise<CalendarEvent[]> {
  return invoke<CalendarEvent[]>('get_calendar_days', { from, to });
}

export function syncCalendar(): Promise<Agenda> {
  return invoke<Agenda>('sync_calendar');
}

/** Rejects with a CalendarProblem. */
export function addCalendar(link: string): Promise<Agenda> {
  return invoke<Agenda>('add_calendar', { link });
}

export function removeCalendar(id: string): Promise<Agenda> {
  return invoke<Agenda>('remove_calendar', { id });
}

/** Google's page for a new event at that time, or without one its settings. */
export function openGoogleCalendar(at: number | null): void {
  void invoke('open_google_calendar', { at }).catch(() => undefined);
}

/** Null when there are no lyrics; rejects when LRCLIB could not be asked. */
export function getLyrics(title: string, artist: string, duration: number): Promise<LyricsText | null> {
  return invoke<LyricsText | null>('get_lyrics', { title, artist, duration });
}

export function getShelf(): Promise<ShelfItem[]> {
  return invoke<ShelfItem[]>('get_shelf');
}

export function addShelfText(text: string): Promise<ShelfItem[]> {
  return invoke<ShelfItem[]>('add_shelf_text', { text });
}

export function pinShelfItem(id: string, pinned: boolean): Promise<ShelfItem[]> {
  return invoke<ShelfItem[]>('pin_shelf_item', { id, pinned });
}

export function removeShelfItem(id: string): Promise<ShelfItem[]> {
  return invoke<ShelfItem[]>('remove_shelf_item', { id });
}

/** Puts it back on the Windows clipboard; false if that did not work. */
export function copyShelfItem(id: string): Promise<boolean> {
  return invoke<boolean>('copy_shelf_item', { id });
}

export function onShelfUpdated(callback: (items: ShelfItem[]) => void): () => void {
  return subscribe<ShelfItem[]>('shelf:updated', callback);
}

/** Something is being dragged anywhere on the screen, or not any more. */
export function onShelfDrag(callback: (dragging: boolean) => void): () => void {
  return subscribe<boolean>('shelf:drag', callback);
}

/** It is above the island now; null when it left. */
export function onShelfHover(callback: (over: ShelfHover | null) => void): () => void {
  return subscribe<ShelfHover | null>('shelf:over', callback);
}

/** Where above the window it is. */
export function onShelfMove(callback: (point: [x: number, y: number]) => void): () => void {
  return subscribe<[number, number]>('shelf:move', callback);
}

export function onShelfDropped(callback: (kept: boolean) => void): () => void {
  return subscribe<boolean>('shelf:dropped', callback);
}

/** The best matches first. Without words: the newest files. */
export function searchFiles(query: string): Promise<SearchResults> {
  return invoke<SearchResults>('search_files', { query });
}

/** So that "open it" can be about them. */
export function tellVoiceFiles(paths: string[], selected: number): void {
  void invoke('voice_files_shown', { paths, selected }).catch(() => {});
}

export function openFoundFile(path: string): Promise<boolean> {
  return invoke<boolean>('open_found_file', { path });
}

/** Opens its folder in File Explorer, with the file selected. */
export function showFoundFile(path: string): Promise<boolean> {
  return invoke<boolean>('show_found_file', { path });
}

/** Puts the file on the Windows clipboard. */
export function copyFoundFile(path: string): Promise<boolean> {
  return invoke<boolean>('copy_file', { path });
}

export function getFileThumb({ path, cloud }: FoundFile): Promise<[string, boolean] | null> {
  return invoke<[string, boolean] | null>('get_file_thumb', { path, cloud });
}

export function getFilePreview(path: string): Promise<FilePreview> {
  return invoke<FilePreview>('get_file_preview', { path });
}

export function getPdfPage(path: string, page: number): Promise<string | null> {
  return invoke<string | null>('get_pdf_page', { path, page });
}

export function logPerfMetric(line: string): void {
  void invoke('log_perf_metric', { line }).catch(() => {});
}

const tauriIslandAPI: IslandAPI = {
  setIgnoreMouseEvents: (ignore: boolean) => {
    void invoke('set_ignore_mouse_events', { ignore }).catch(() => {});
  },
  setFocusable: (focusable: boolean) => {
    void invoke('set_window_focusable', { focusable }).catch(() => {});
  },
  setIdleSleep: (sleeping: boolean) => {
    void invoke('set_idle_sleep', { sleeping }).catch(() => {});
  },
  getInitialState: () => invoke<InitialIslandState>('get_initial_state'),
  getStartupGreeting: async () => {
    if (!initialized) {
      const greeting = await invoke<string | null>('get_startup_greeting').catch(() => null);
      cachedGreeting = greeting;
    }
    if (greetingConsumed) return null;
    greetingConsumed = true;
    return cachedGreeting;
  },
  getStartupGreetingSync: () => {
    if (greetingConsumed) return null;
    greetingConsumed = true;
    return cachedGreeting;
  },
  addTodo: (input: AddTodoInput) => invoke<TodoItem[]>('add_todo', { input }),
  updateTodo: (input: UpdateTodoInput) => invoke<TodoItem[]>('update_todo', { input }),
  toggleTodo: (id: string) => invoke<TodoItem[]>('toggle_todo', { id }),
  deleteTodo: (id: string) => invoke<TodoItem[]>('delete_todo', { id }),
  clearCompletedTodos: () => invoke<TodoItem[]>('clear_completed_todos'),
  sortTodosByTime: () => invoke<TodoItem[]>('sort_todos_by_time'),
  snoozeTodo: (id: string, minutes = 5) => invoke<TodoItem[]>('snooze_todo', { id, minutes }),
  dismissNotification: (id: string) => invoke<NotificationItem[]>('dismiss_notification', { id }),
  clearNotifications: () => invoke<NotificationItem[]>('clear_notifications'),
  markNotificationsRead: () => invoke<NotificationItem[]>('mark_notifications_read'),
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
  ) =>
    invoke<void>('activate_notification', {
      id,
      appName: meta?.app ?? null,
      domain: meta?.domain ?? null,
      launchUrl: meta?.launchUrl ?? null,
      clickUrl: meta?.clickUrl ?? null,
      threadId: meta?.threadId ?? null,
      accountIndex: meta?.accountIndex ?? null,
      senderName: meta?.senderName ?? null,
      emailSubject: meta?.emailSubject ?? null,
    }),
  replyToNotification: (id: string, text: string) =>
    invoke<NotificationReplyResult>('reply_to_notification', { id, text }),
  markChatRead: (id: string) => invoke<NotificationReplyResult>('mark_chat_read', { id }),
  copyMailCode: (id: string) => invoke<boolean>('copy_mail_code', { id }),
  openMailLink: (id: string) => invoke<boolean>('open_mail_link', { id }),
  getNotificationHistory: () => invoke<NotificationHistory>('get_notification_history'),
  clearNotificationHistory: () => invoke<void>('clear_notification_history'),
  dismissNativeProgress: (id: string) =>
    invoke<NativeProgressItem[]>('dismiss_native_progress', { id }),
  focusWindow: (hwnd: number) => invoke<void>('focus_window', { hwnd }),
  sendMediaCommand: (command: MediaCommand) => invoke<void>('send_media_command', { command }),
  fetchThumbnailDataUrl: (url: string) =>
    invoke<string | null>('fetch_thumbnail_data_url', { url }),
  sendDownloadCommand: (command: DownloadCommand) =>
    invoke<void>('send_download_command', { command }),
  dismissBuild: () => invoke<BuildSession | null>('dismiss_build'),
  onToggleExpand: (cb: () => void) => subscribeVoid('island:toggle-expand', cb),
  onCollapse: (cb: () => void) => subscribeVoid('island:collapse', cb),
  onAlert: (cb: (alert: AlertPayload) => void) => subscribe<AlertPayload>('island:alert', cb),
  onTodosUpdated: (cb: (todos: TodoItem[]) => void) => subscribe<TodoItem[]>('todos:updated', cb),
  onNotificationsUpdated: (cb: (notifications: NotificationItem[]) => void) =>
    subscribe<NotificationItem[]>('notifications:updated', cb),
  onDownloadsUpdated: (cb: (downloads: ChromeDownloadsState) => void) =>
    subscribe<ChromeDownloadsState>('downloads:updated', cb),
  onNativeProgressUpdated: (cb: (items: NativeProgressItem[]) => void) =>
    subscribe<NativeProgressItem[]>('system:progress-update', cb),
  onMediaSessionsUpdated: (cb: (sessions: MediaSessionItem[]) => void) =>
    subscribe<MediaSessionItem[]>('media:sessions-updated', cb),
  onBuildUpdated: (cb: (build: BuildSession | null) => void) =>
    subscribe<BuildSession | null>('build:updated', cb),
  onVisibilityChanged: (cb: (visible: boolean) => void) =>
    subscribe<boolean>('island:visibility-changed', cb),
  onWake: (cb: () => void) => subscribeVoid('island:wake', cb),
  onPowerChange: (cb: (state: PowerState) => void) =>
    subscribe<PowerState>('system:power-change', cb),
};

export async function initTauriBridge(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!('islandAPI' in window) || !window.islandAPI) {
    window.islandAPI = tauriIslandAPI;
  }
  if (!initialized) {
    initialized = true;
    try {
      cachedGreeting = await invoke<string | null>('get_startup_greeting');
      welcomePending = (await getAppSettings()).userName === '';
    } catch {
      cachedGreeting = null;
    }
  }
}
