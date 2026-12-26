import { contextBridge, ipcRenderer } from 'electron';
import type {
  AddTodoInput,
  AlertPayload,
  BuildSession,
  ChromeDownloadsState,
  DownloadCommand,
  IslandAPI,
  MediaCommand,
  MediaSessionItem,
  NotificationItem,
  PowerState,
  TodoItem,
  UpdateTodoInput,
} from '@shared/types';

function subscribe<T extends unknown[]>(
  channel: string,
  callback: (...args: T) => void,
): () => void {
  const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
    callback(...(args as T));
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const islandAPI: IslandAPI = {
  setIgnoreMouseEvents: (ignore: boolean) => {
    ipcRenderer.send('island:set-ignore-mouse-events', ignore);
  },
  setFocusable: (focusable: boolean) => {
    ipcRenderer.send('island:set-focusable', focusable);
  },
  setIdleSleep: (sleeping: boolean) => {
    ipcRenderer.send('island:set-idle-sleep', sleeping);
  },
  getInitialState: () => ipcRenderer.invoke('island:get-initial-state'),
  getStartupGreeting: () => ipcRenderer.invoke('app:getStartupGreeting'),
  getStartupGreetingSync: () => ipcRenderer.sendSync('app:getStartupGreetingSync') as string | null,
  addTodo: (input: AddTodoInput) => ipcRenderer.invoke('todos:add', input),
  updateTodo: (input: UpdateTodoInput) => ipcRenderer.invoke('todos:update', input),
  toggleTodo: (id: string) => ipcRenderer.invoke('todos:toggle', id),
  deleteTodo: (id: string) => ipcRenderer.invoke('todos:delete', id),
  clearCompletedTodos: () => ipcRenderer.invoke('todos:clear-completed'),
  sortTodosByTime: () => ipcRenderer.invoke('todos:sort-by-time'),
  snoozeTodo: (id: string, minutes = 5) => ipcRenderer.invoke('todos:snooze', id, minutes),
  dismissNotification: (id: string) => ipcRenderer.invoke('notifications:dismiss', id),
  clearNotifications: () => ipcRenderer.invoke('notifications:clear'),
  markNotificationsRead: () => ipcRenderer.invoke('notifications:mark-read'),
  activateNotification: async () => {},
  replyToNotification: async () => ({ ok: false, error: 'unsupported' }),
  markChatRead: async () => ({ ok: false, error: 'unsupported' }),
  copyMailCode: async () => false,
  openMailLink: async () => false,
  dismissNativeProgress: async () => [],
  focusWindow: async () => {},
  sendMediaCommand: (command: MediaCommand) => ipcRenderer.invoke('media:command', command),
  fetchThumbnailDataUrl: (url: string) =>
    ipcRenderer.invoke('media:fetch-thumbnail-data-url', url),
  sendDownloadCommand: (command: DownloadCommand) => ipcRenderer.invoke('downloads:command', command),
  dismissBuild: () => ipcRenderer.invoke('build:dismiss'),
  onToggleExpand: (cb: () => void) => subscribe('island:toggle-expand', cb),
  onCollapse: (cb: () => void) => subscribe('island:collapse', cb),
  onAlert: (cb: (alert: AlertPayload) => void) => subscribe<[AlertPayload]>('island:alert', cb),
  onTodosUpdated: (cb: (todos: TodoItem[]) => void) => subscribe<[TodoItem[]]>('todos:updated', cb),
  onNotificationsUpdated: (cb: (notifications: NotificationItem[]) => void) =>
    subscribe<[NotificationItem[]]>('notifications:updated', cb),
  onDownloadsUpdated: (cb: (downloads: ChromeDownloadsState) => void) =>
    subscribe<[ChromeDownloadsState]>('downloads:updated', cb),
  onNativeProgressUpdated: () => () => {},
  onMediaSessionsUpdated: (cb: (sessions: MediaSessionItem[]) => void) =>
    subscribe<[MediaSessionItem[]]>('media:sessions-updated', cb),
  onBuildUpdated: (cb: (build: BuildSession | null) => void) =>
    subscribe<[BuildSession | null]>('build:updated', cb),
  onVisibilityChanged: (cb: (visible: boolean) => void) =>
    subscribe<[boolean]>('island:visibility-changed', cb),
  onWake: (cb: () => void) => subscribe('island:wake', cb),
  onPowerChange: (cb: (state: PowerState) => void) =>
    subscribe<[PowerState]>('system:power-change', cb),
};

contextBridge.exposeInMainWorld('islandAPI', islandAPI);
