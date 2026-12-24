import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen } from 'electron';
import path from 'node:path';
import type {
  AddTodoInput,
  AlertPayload,
  BuildSession,
  ChromeDownloadsState,
  DownloadCommand,
  GlimpseEvent,
  MediaCommand,
  MediaSessionItem,
  NotificationItem,
  UpdateTodoInput,
} from '@shared/types';
import { BuildWatcher } from './buildWatcher';
import { DownloadBridge } from './downloadBridge';
import { consumeStartupGreeting, initStartupGreeting } from './greetings';
import { IconResolver } from './iconResolver';
import { MediaHub } from './mediaHub';
import { MediaWatcher } from './mediaWatcher';
import { WindowsNotificationWatcher } from './notifications';
import { ReminderScheduler } from './reminders';
import { TodoStore } from './store';
import { fetchThumbnailDataUrl } from './thumbnailCache';
import { AppTray } from './tray';

const WINDOW_WIDTH = 560;
const WINDOW_HEIGHT = 440;
const TOP_OFFSET = 0;
const MAX_NOTIFICATIONS = 50;
const TOP_WAKE_STRIP_PX = 6;
const TOP_WAKE_HALF_WIDTH = 110;
const EDGE_POLL_MS = 70;

let mainWindow: BrowserWindow | null = null;
let tray: AppTray | null = null;
let todoStore: TodoStore | null = null;
let reminderScheduler: ReminderScheduler | null = null;
let notificationWatcher: WindowsNotificationWatcher | null = null;
let downloadBridge: DownloadBridge | null = null;
let mediaWatcher: MediaWatcher | null = null;
let mediaHub: MediaHub | null = null;
let buildWatcher: BuildWatcher | null = null;
let iconResolver: IconResolver | null = null;
let iconRefreshTimer: NodeJS.Timeout | null = null;
let notifications: NotificationItem[] = [];
let isIslandVisible = true;
let isQuitting = false;
let hasCleanedUp = false;
let isIdleSleeping = false;
let edgeMonitorTimer: NodeJS.Timeout | null = null;
let glimpsePreviewTimers: NodeJS.Timeout[] = [];
let wasCursorInWakeZone = false;
let lastSleepCursor = { x: -1, y: -1 };

function safeSend(channel: string, ...args: unknown[]): void {
  if (isQuitting) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(channel, ...args);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) {
      mainWindow.showInactive();
      isIslandVisible = true;
      safeSend('island:visibility-changed', true);
      tray?.updateMenu();
    }
    safeSend('island:toggle-expand');
  });
}

function getIslandPosition(): { x: number; y: number } {
  const primary = screen.getPrimaryDisplay();
  return {
    x: Math.round(primary.bounds.x + (primary.bounds.width - WINDOW_WIDTH) / 2),
    y: primary.bounds.y + TOP_OFFSET,
  };
}

function positionMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { x, y } = getIslandPosition();
  mainWindow.setBounds({ x, y, width: WINDOW_WIDTH, height: WINDOW_HEIGHT });
}

function createMainWindow(): BrowserWindow {
  const { x, y } = getIslandPosition();

  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    focusable: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, '../preload/index.js'),
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const csp = rendererUrl
      ? "default-src 'self' http://localhost:* ws://localhost:*; script-src 'self' 'unsafe-inline' http://localhost:*; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:;"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:;";

    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (rendererUrl && targetUrl.startsWith(rendererUrl)) return;
    event.preventDefault();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('blur', () => {
    if (isQuitting || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.setFocusable(false);
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.send('island:collapse');
  });

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideIsland();
    }
  });

  win.once('ready-to-show', () => {
    if (isIslandVisible) {
      win.showInactive();
    }
    tray?.refreshMenu();
  });

  if (rendererUrl) {
    void win.loadURL(rendererUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

function isCursorInTopCenterZone(pt: Electron.Point): boolean {
  const primary = screen.getPrimaryDisplay();
  const centerX = primary.bounds.x + primary.bounds.width / 2;
  const topY = primary.bounds.y;
  return (
    pt.y >= topY &&
    pt.y <= topY + TOP_WAKE_STRIP_PX &&
    Math.abs(pt.x - centerX) <= TOP_WAKE_HALF_WIDTH
  );
}

function stopEdgeMonitor(): void {
  if (edgeMonitorTimer) {
    clearInterval(edgeMonitorTimer);
    edgeMonitorTimer = null;
  }
  isIdleSleeping = false;
}

function wakeFromIdleSleep(): void {
  if (!isIdleSleeping && !edgeMonitorTimer) return;
  stopEdgeMonitor();
  if (isIslandVisible) {
    safeSend('island:wake');
  }
}

function startEdgeMonitor(): void {
  stopEdgeMonitor();
  if (!isIslandVisible || !mainWindow || mainWindow.isDestroyed()) return;

  isIdleSleeping = true;
  lastSleepCursor = screen.getCursorScreenPoint();
  wasCursorInWakeZone = isCursorInTopCenterZone(lastSleepCursor);

  edgeMonitorTimer = setInterval(() => {
    if (!isIdleSleeping || !isIslandVisible || !mainWindow || mainWindow.isDestroyed()) {
      stopEdgeMonitor();
      return;
    }

    const pt = screen.getCursorScreenPoint();
    const inZone = isCursorInTopCenterZone(pt);
    const movedIntoOrInsideZone =
      !wasCursorInWakeZone ||
      Math.abs(pt.x - lastSleepCursor.x) > 1 ||
      Math.abs(pt.y - lastSleepCursor.y) > 1;

    if (inZone && movedIntoOrInsideZone) {
      wakeFromIdleSleep();
      return;
    }

    wasCursorInWakeZone = inZone;
    lastSleepCursor = pt;
  }, EDGE_POLL_MS);
}

function showIsland(): void {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  stopEdgeMonitor();
  isIslandVisible = true;
  if (!mainWindow.isVisible()) {
    mainWindow.showInactive();
  }
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  safeSend('island:wake');
  safeSend('island:visibility-changed', true);
  tray?.updateMenu();
}

function hideIsland(): void {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  stopEdgeMonitor();
  isIslandVisible = false;
  if (mainWindow.isFocused()) {
    mainWindow.blur();
  }
  mainWindow.setFocusable(false);
  mainWindow.setIgnoreMouseEvents(true, { forward: true });
  safeSend('island:collapse');
  mainWindow.hide();
  safeSend('island:visibility-changed', false);
  tray?.updateMenu();
}

function toggleVisibility(): void {
  if (isIslandVisible && mainWindow?.isVisible()) {
    hideIsland();
  } else {
    showIsland();
  }
}

function enrichDownloadState(state: ChromeDownloadsState): ChromeDownloadsState {
  const chromeIcon = iconResolver?.getCachedAppIcon('chrome') ?? null;
  if (!chromeIcon) return state;
  return {
    ...state,
    items: state.items.map((item) => ({
      ...item,
      appIconDataUrl: item.appIconDataUrl ?? chromeIcon,
    })),
  };
}

function enrichNotification(item: NotificationItem): NotificationItem {
  if (!iconResolver) return item;
  const lookupKey = item.isChrome ? 'chrome' : item.appName;
  const cached = iconResolver.getCachedAppIcon(lookupKey);
  if (!cached) {
    void iconResolver.resolveAppIcon(lookupKey);
  }
  return {
    ...item,
    appIconDataUrl: cached ?? item.appIconDataUrl ?? null,
  };
}

function enrichMediaSession(session: MediaSessionItem): MediaSessionItem {
  if (!iconResolver) return session;
  if (session.origin === 'chrome-ext') {
    if (session.tabIconUrl) {
      const cachedTab = iconResolver.getCachedTabIcon(session.tabIconUrl);
      if (cachedTab) {
        return { ...session, appIconDataUrl: cachedTab };
      }
      void iconResolver.resolveTabIcon(session.tabIconUrl);
    }
    const chromeIcon = iconResolver.getCachedAppIcon('chrome');
    return { ...session, appIconDataUrl: chromeIcon ?? session.appIconDataUrl ?? null };
  }
  const cachedApp = iconResolver.getCachedAppIcon(session.sourceLabel);
  if (!cachedApp) {
    void iconResolver.resolveAppIcon(session.sourceLabel);
  }
  return { ...session, appIconDataUrl: cachedApp ?? session.appIconDataUrl ?? null };
}

function enrichBuildSession(status: BuildSession | null): BuildSession | null {
  if (!status || !iconResolver) return status;
  const cached = iconResolver.getCachedAppIcon('antigravity');
  if (!cached) {
    void iconResolver.resolveAppIcon('antigravity');
  }
  return {
    ...status,
    antigravityIconDataUrl: cached ?? status.antigravityIconDataUrl ?? null,
  };
}

function scheduleIconRefreshBroadcast(): void {
  if (isQuitting || iconRefreshTimer) return;
  iconRefreshTimer = setTimeout(() => {
    iconRefreshTimer = null;
    if (isQuitting) return;
    if (downloadBridge) {
      safeSend('downloads:updated', enrichDownloadState(downloadBridge.getState()));
    }
    if (notifications.length > 0) {
      notifications = notifications.map(enrichNotification);
      safeSend('notifications:updated', notifications);
    }
    const currentMedia = mediaHub?.getSessions();
    if (currentMedia && currentMedia.length > 0) {
      safeSend('media:sessions-updated', currentMedia.map(enrichMediaSession));
    }
    const currentBuild = buildWatcher?.getStatus() ?? null;
    if (currentBuild) {
      safeSend('build:updated', enrichBuildSession(currentBuild));
    }
  }, 150);
}

function pushNotificationsAndAlert(items: NotificationItem[]): void {
  if (isQuitting || items.length === 0) return;

  const existingIds = new Set(notifications.map((n) => n.id));
  const fresh = items.filter((item) => !existingIds.has(item.id)).map(enrichNotification);
  if (fresh.length === 0) return;

  notifications = [...[...fresh].reverse(), ...notifications].slice(0, MAX_NOTIFICATIONS);
  safeSend('notifications:updated', notifications);

  const latest = fresh[fresh.length - 1];
  dispatchAlert({
    kind: 'notification',
    id: `notif:${latest.id}`,
    notificationId: latest.id,
    appName: latest.appName,
    title: latest.title,
    body: latest.body,
    timestamp: latest.timestamp,
    isChrome: latest.isChrome,
    siteDomain: latest.siteDomain,
    siteCategory: latest.siteCategory,
    thumbnailBase64: latest.thumbnailBase64,
    appIconDataUrl: latest.appIconDataUrl ?? null,
  });
}

function dispatchAlert(alert: AlertPayload): void {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  stopEdgeMonitor();
  if (!isIslandVisible || !mainWindow.isVisible()) {
    showIsland();
  }
  safeSend('island:alert', alert);
}

function clearGlimpsePreviewTimers(): void {
  for (const timer of glimpsePreviewTimers) {
    clearTimeout(timer);
  }
  glimpsePreviewTimers = [];
}

function sendGlimpsePreview(event: GlimpseEvent): void {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  stopEdgeMonitor();
  if (!isIslandVisible || !mainWindow.isVisible()) {
    showIsland();
  }
  safeSend('glimpse:preview', event);
}

function previewLiveGlimpses(): void {
  clearGlimpsePreviewTimers();
  const baseId = Date.now();
  const samples: GlimpseEvent[] = [
    {
      id: `preview:download:${baseId}`,
      kind: 'download_start',
      title: 'Downloading',
      subtitle: 'WindAI-Installer-v2.exe',
      accentColor: '#0A84FF',
      targetTab: 'inbox',
      durationMs: 3000,
    },
    {
      id: `preview:youtube:${baseId}`,
      kind: 'media_youtube',
      title: 'Building a Minimal Dynamic Island',
      subtitle: 'Apple Design Lab',
      accentColor: '#FF453A',
      targetTab: 'media',
      durationMs: 3000,
      playing: true,
    },
    {
      id: `preview:ytmusic:${baseId}`,
      kind: 'media_ytmusic',
      title: 'Midnight City (Instrumental)',
      subtitle: 'M83 · YT Music',
      accentColor: '#FF375F',
      targetTab: 'media',
      durationMs: 3000,
      playing: true,
    },
  ];

  samples.forEach((sample, idx) => {
    if (idx === 0) {
      sendGlimpsePreview(sample);
    } else {
      const timer = setTimeout(() => {
        sendGlimpsePreview(sample);
      }, idx * 3500);
      glimpsePreviewTimers.push(timer);
    }
  });
}

function handlePowerAc(): void {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  stopEdgeMonitor();
  if (!isIslandVisible || !mainWindow.isVisible()) {
    showIsland();
  }
  safeSend('system:power-change', 'ac');
}

function handlePowerBattery(): void {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  stopEdgeMonitor();
  if (!isIslandVisible || !mainWindow.isVisible()) {
    showIsland();
  }
  safeSend('system:power-change', 'battery');
}

function assertTrustedSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Window unavailable');
  }
  if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted IPC sender');
  }
}

function isValidMediaCommand(value: unknown): value is MediaCommand {
  if (!value || typeof value !== 'object') return false;
  const cmd = value as Record<string, unknown>;
  if (cmd.action === 'pauseOthers') {
    return typeof cmd.keepSessionId === 'string' && cmd.keepSessionId.length > 0;
  }
  if (typeof cmd.sessionId !== 'string' || !cmd.sessionId) return false;
  if (
    cmd.action === 'toggle' ||
    cmd.action === 'next' ||
    cmd.action === 'previous' ||
    cmd.action === 'pause' ||
    cmd.action === 'play'
  ) {
    return true;
  }
  if (
    cmd.action === 'seek' &&
    typeof cmd.seekSec === 'number' &&
    Number.isFinite(cmd.seekSec) &&
    cmd.seekSec >= 0
  ) {
    return true;
  }
  return false;
}

function isValidDownloadCommand(value: unknown): value is DownloadCommand {
  if (!value || typeof value !== 'object') return false;
  const cmd = value as Record<string, unknown>;
  if (typeof cmd.downloadId !== 'number' || !Number.isFinite(cmd.downloadId)) return false;
  return (
    cmd.action === 'pause' ||
    cmd.action === 'resume' ||
    cmd.action === 'cancel' ||
    cmd.action === 'open' ||
    cmd.action === 'showInFolder' ||
    cmd.action === 'dismiss'
  );
}

function registerIpc(): void {
  ipcMain.on('island:set-ignore-mouse-events', (event, ignore: unknown) => {
    try {
      assertTrustedSender(event);
      if (typeof ignore !== 'boolean' || !mainWindow || mainWindow.isDestroyed()) return;
      if (ignore) {
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
      } else if (isIslandVisible) {
        mainWindow.setIgnoreMouseEvents(false);
      }
    } catch {
      // ignore untrusted event
    }
  });

  ipcMain.on('island:set-focusable', (event, focusable: unknown) => {
    try {
      assertTrustedSender(event);
      if (typeof focusable !== 'boolean' || !mainWindow || mainWindow.isDestroyed()) return;
      if (focusable) {
        if (!isIslandVisible) showIsland();
        mainWindow.setFocusable(true);
        mainWindow.focus();
      } else {
        if (mainWindow.isFocused()) {
          mainWindow.blur();
        }
        mainWindow.setFocusable(false);
      }
    } catch {
      // ignore untrusted event
    }
  });

  ipcMain.on('island:set-idle-sleep', (event, sleeping: unknown) => {
    try {
      assertTrustedSender(event);
      if (typeof sleeping !== 'boolean' || !mainWindow || mainWindow.isDestroyed()) return;
      if (sleeping) {
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
        startEdgeMonitor();
      } else {
        stopEdgeMonitor();
      }
    } catch {
      // ignore untrusted event
    }
  });

  ipcMain.handle('island:get-initial-state', (event) => {
    assertTrustedSender(event);
    return {
      todos: todoStore?.getAll() ?? [],
      notifications: notifications.map(enrichNotification),
      downloads: enrichDownloadState(
        downloadBridge?.getState() ?? {
          items: [],
          bridgeConnected: false,
          chromeMediaCount: 0,
        },
      ),
      mediaSessions: (mediaHub?.getSessions() ?? mediaWatcher?.getSessions() ?? []).map(
        enrichMediaSession,
      ),
      build: enrichBuildSession(buildWatcher?.getStatus() ?? null),
      visible: isIslandVisible,
      chromeIconDataUrl: iconResolver?.getCachedAppIcon('chrome') ?? null,
      antigravityIconDataUrl: iconResolver?.getCachedAppIcon('antigravity') ?? null,
    };
  });

  ipcMain.handle('app:getStartupGreeting', (event) => {
    assertTrustedSender(event);
    return consumeStartupGreeting();
  });

  ipcMain.on('app:getStartupGreetingSync', (event) => {
    try {
      assertTrustedSender(event);
      event.returnValue = consumeStartupGreeting();
    } catch {
      event.returnValue = null;
    }
  });

  ipcMain.handle('todos:add', (event, input: unknown) => {
    assertTrustedSender(event);
    if (!todoStore || !input || typeof input !== 'object') {
      throw new Error('Invalid todo payload');
    }
    const { title, remindAt } = input as AddTodoInput;
    if (typeof title !== 'string' || (remindAt !== null && typeof remindAt !== 'number')) {
      throw new Error('Invalid todo fields');
    }
    const next = todoStore.add(title, remindAt);
    reminderScheduler?.evaluateAndSchedule();
    return next;
  });

  ipcMain.handle('todos:toggle', (event, id: unknown) => {
    assertTrustedSender(event);
    if (!todoStore || typeof id !== 'string') {
      throw new Error('Invalid todo id');
    }
    const next = todoStore.toggle(id);
    reminderScheduler?.evaluateAndSchedule();
    return next;
  });

  ipcMain.handle('todos:delete', (event, id: unknown) => {
    assertTrustedSender(event);
    if (!todoStore || typeof id !== 'string') {
      throw new Error('Invalid todo id');
    }
    const next = todoStore.delete(id);
    reminderScheduler?.evaluateAndSchedule();
    return next;
  });

  ipcMain.handle('todos:update', (event, input: unknown) => {
    assertTrustedSender(event);
    if (!todoStore || !input || typeof input !== 'object') {
      throw new Error('Invalid todo update payload');
    }
    const { id, title, remindAt } = input as UpdateTodoInput;
    if (typeof id !== 'string') {
      throw new Error('Invalid todo id');
    }
    if (title !== undefined && typeof title !== 'string') {
      throw new Error('Invalid todo title');
    }
    if (remindAt !== undefined && remindAt !== null && typeof remindAt !== 'number') {
      throw new Error('Invalid todo reminder timestamp');
    }
    const next = todoStore.update(id, { title, remindAt });
    reminderScheduler?.evaluateAndSchedule();
    return next;
  });

  ipcMain.handle('todos:clear-completed', (event) => {
    assertTrustedSender(event);
    if (!todoStore) return [];
    const next = todoStore.clearCompleted();
    reminderScheduler?.evaluateAndSchedule();
    return next;
  });

  ipcMain.handle('todos:sort-by-time', (event) => {
    assertTrustedSender(event);
    if (!todoStore) return [];
    return todoStore.sortByTime();
  });

  ipcMain.handle('todos:snooze', (event, id: unknown, minutes: unknown) => {
    assertTrustedSender(event);
    if (!todoStore || typeof id !== 'string') {
      throw new Error('Invalid todo id');
    }
    const mins = typeof minutes === 'number' && Number.isFinite(minutes) ? minutes : 5;
    const next = todoStore.snooze(id, mins);
    reminderScheduler?.evaluateAndSchedule();
    return next;
  });

  ipcMain.handle('notifications:dismiss', (event, id: unknown) => {
    assertTrustedSender(event);
    if (typeof id !== 'string') throw new Error('Invalid notification id');
    notifications = notifications.filter((n) => n.id !== id);
    return [...notifications];
  });

  ipcMain.handle('notifications:clear', (event) => {
    assertTrustedSender(event);
    notifications = [];
    return [];
  });

  ipcMain.handle('notifications:mark-read', (event) => {
    assertTrustedSender(event);
    notifications = notifications.map((n) => (n.read ? n : { ...n, read: true }));
    return [...notifications];
  });

  ipcMain.handle('media:command', (event, command: unknown) => {
    assertTrustedSender(event);
    if (!isValidMediaCommand(command)) {
      throw new Error('Invalid media command');
    }
    if (mediaHub) {
      mediaHub.sendCommand(command);
    } else {
      mediaWatcher?.sendCommand(command);
    }
  });

  ipcMain.handle('media:fetch-thumbnail-data-url', async (event, url: unknown) => {
    assertTrustedSender(event);
    if (typeof url !== 'string' || !url.trim()) return null;
    return fetchThumbnailDataUrl(url);
  });

  ipcMain.handle('downloads:command', (event, command: unknown) => {
    assertTrustedSender(event);
    if (!isValidDownloadCommand(command)) {
      throw new Error('Invalid download command');
    }
    downloadBridge?.sendCommand(command);
  });

  ipcMain.handle('build:dismiss', (event) => {
    assertTrustedSender(event);
    return buildWatcher?.dismiss() ?? null;
  });
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (e) => {
    e.preventDefault();
  });
});

app.whenReady().then(async () => {
  initStartupGreeting();
  todoStore = new TodoStore();
  iconResolver = new IconResolver();
  iconResolver.onIconReady(() => scheduleIconRefreshBroadcast());
  iconResolver.prewarm();

  mainWindow = createMainWindow();
  registerIpc();

  reminderScheduler = new ReminderScheduler(todoStore, (alert, todos) => {
    if (isQuitting) return;
    safeSend('todos:updated', todos);
    dispatchAlert(alert);
  });
  reminderScheduler.evaluateAndSchedule();

  notificationWatcher = new WindowsNotificationWatcher((incoming) => {
    if (isQuitting) return;
    pushNotificationsAndAlert(incoming);
  });
  await notificationWatcher.start();

  downloadBridge = new DownloadBridge({
    onUpdated: (downloadsState) => {
      if (isQuitting) return;
      tray?.setBridgeStatus(downloadsState.bridgeConnected, downloadsState.chromeMediaCount);
      safeSend('downloads:updated', enrichDownloadState(downloadsState));
    },
    onAlert: (alert) => {
      if (isQuitting) return;
      if (alert.kind === 'download') {
        dispatchAlert({
          ...alert,
          appIconDataUrl: iconResolver?.getCachedAppIcon('chrome') ?? null,
        });
      } else {
        dispatchAlert(alert);
      }
    },
    onChromeMediaUpdated: (sessions) => {
      if (isQuitting) return;
      mediaHub?.updateChromeSessions(sessions);
    },
  });

  mediaWatcher = new MediaWatcher(
    (sessions) => {
      if (isQuitting) return;
      mediaHub?.updateNativeSessions(sessions);
    },
    (sessionId) => {
      if (isQuitting) return;
      mediaHub?.pruneSession(sessionId);
    },
  );

  mediaHub = new MediaHub(mediaWatcher, downloadBridge, (sessions) => {
    safeSend('media:sessions-updated', sessions.map(enrichMediaSession));
  });

  downloadBridge.start();
  mediaWatcher.start();

  buildWatcher = new BuildWatcher({
    onBuildUpdated: (buildStatus) => {
      safeSend('build:updated', enrichBuildSession(buildStatus));
    },
    onAlert: (alert) => {
      if (isQuitting) return;
      if (alert.kind === 'build') {
        dispatchAlert({
          ...alert,
          antigravityIconDataUrl: iconResolver?.getCachedAppIcon('antigravity') ?? null,
        });
      } else {
        dispatchAlert(alert);
      }
    },
  });
  buildWatcher.start();

  tray = new AppTray({
    isVisible: () => isIslandVisible,
    onToggleVisibility: () => toggleVisibility(),
    onSendTestNotification: () => {
      if (!notificationWatcher) return;
      const mock = notificationWatcher.createMockNotification();
      pushNotificationsAndAlert([mock]);
    },
    onSimulateChromeAlert: () => {
      if (!notificationWatcher) return;
      const mock = notificationWatcher.createMockChromeNotification();
      pushNotificationsAndAlert([mock]);
    },
    onSimulateDownload: () => {
      downloadBridge?.simulateDownload();
    },
    onSimulateBuild: () => {
      buildWatcher?.simulateBuild();
    },
    onPreviewGlimpses: () => {
      previewLiveGlimpses();
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });

  const registered = globalShortcut.register('Alt+Space', () => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    stopEdgeMonitor();
    if (!isIslandVisible || !mainWindow.isVisible()) {
      showIsland();
    }
    safeSend('island:toggle-expand');
  });
  if (!registered) {
    console.warn('Global shortcut Alt+Space could not be registered (already claimed by OS or another app).');
  }

  powerMonitor.on('on-ac', handlePowerAc);
  powerMonitor.on('on-battery', handlePowerBattery);

  screen.on('display-metrics-changed', positionMainWindow);
  screen.on('display-added', positionMainWindow);
  screen.on('display-removed', positionMainWindow);
});

function teardownForQuit(): void {
  if (hasCleanedUp) return;
  hasCleanedUp = true;

  // 1. Mark quitting immediately so no callbacks/IPC sends fire during teardown
  isQuitting = true;
  if (iconRefreshTimer) {
    clearTimeout(iconRefreshTimer);
    iconRefreshTimer = null;
  }
  clearGlimpsePreviewTimers();
  stopEdgeMonitor();
  powerMonitor.off('on-ac', handlePowerAc);
  powerMonitor.off('on-battery', handlePowerBattery);
  screen.off('display-metrics-changed', positionMainWindow);
  screen.off('display-added', positionMainWindow);
  screen.off('display-removed', positionMainWindow);
  globalShortcut.unregisterAll();

  // 2. Stop all bridges, hubs, schedulers, and watchers (killing PowerShell sidecars)
  reminderScheduler?.dispose();
  mediaHub?.stop();
  downloadBridge?.stop();
  mediaWatcher?.stop();
  buildWatcher?.stop();
  notificationWatcher?.stop();

  // 3. Destroy system tray strictly LAST
  tray?.destroy();
  tray = null;
}

app.on('before-quit', () => {
  teardownForQuit();
});

app.on('will-quit', () => {
  teardownForQuit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
