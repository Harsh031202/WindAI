import { shell } from 'electron';
import { existsSync } from 'node:fs';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AlertPayload,
  ChromeDownloadItem,
  ChromeDownloadsState,
  DownloadCommand,
  MediaPlaybackStatus,
  MediaSessionItem,
  MediaSourceType,
} from '@shared/types';

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 48923;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const SIM_DOWNLOAD_ID = -9001;
const SIM_TOTAL_BYTES = Math.round(48.5 * 1024 * 1024);
const SIM_DURATION_MS = 6000;
const SIM_TICK_MS = 250;
const DISCONNECT_CLEAR_MS = 3000;

interface DownloadBridgeCallbacks {
  onUpdated: (state: ChromeDownloadsState) => void;
  onAlert: (alert: AlertPayload) => void;
  onChromeMediaUpdated?: (sessions: MediaSessionItem[]) => void;
}

export class DownloadBridge {
  private wss: WebSocketServer | null = null;
  private readonly clients = new Set<WebSocket>();
  private readonly callbacks: DownloadBridgeCallbacks;
  private readonly bridgeStartedAt = Date.now();
  private readonly prevStates = new Map<number, ChromeDownloadItem['state']>();
  private readonly seenActiveIds = new Set<number>();
  private readonly dismissedIds = new Set<number>();

  private chromeItems: ChromeDownloadItem[] = [];
  private chromeMediaSessions: MediaSessionItem[] = [];
  private simItem: ChromeDownloadItem | null = null;
  private simTimer: NodeJS.Timeout | null = null;
  private disconnectClearTimer: NodeJS.Timeout | null = null;
  private simElapsedMs = 0;
  private isClosing = false;

  constructor(callbacks: DownloadBridgeCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.wss || this.isClosing) return;

    const wss = new WebSocketServer({
      host: BRIDGE_HOST,
      port: BRIDGE_PORT,
      maxPayload: MAX_WS_PAYLOAD_BYTES,
    });

    this.wss = wss;

    wss.on('connection', (socket, req) => {
      const remote = req.socket.remoteAddress ?? '';
      if (remote && remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
        socket.close(1008, 'Loopback only');
        return;
      }

      if (this.isClosing) {
        socket.terminate();
        return;
      }

      if (this.disconnectClearTimer) {
        clearTimeout(this.disconnectClearTimer);
        this.disconnectClearTimer = null;
      }

      this.clients.add(socket);
      try {
        socket.send(JSON.stringify({ type: 'bridge-init', sinceMs: this.bridgeStartedAt }));
        socket.send(JSON.stringify({ type: 'request-sync' }));
      } catch {
        // ignore transient send failure
      }
      this.emitState();

      socket.on('message', (data) => {
        if (this.isClosing) return;
        this.handleWsMessage(typeof data === 'string' ? data : data.toString('utf8'));
      });

      socket.on('close', () => {
        this.clients.delete(socket);
        if (this.isClosing) return;
        this.handleClientDisconnect();
        this.emitState();
      });

      socket.on('error', () => {
        this.clients.delete(socket);
        if (this.isClosing) return;
        this.handleClientDisconnect();
        this.emitState();
      });
    });

    wss.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.warn(`Chrome DownloadBridge port ${BRIDGE_PORT} already in use.`);
      }
    });
  }

  getState(): ChromeDownloadsState {
    const items = this.getVisibleItems();
    return {
      items,
      bridgeConnected: this.clients.size > 0,
      chromeMediaCount: this.chromeMediaSessions.length,
    };
  }

  getChromeMediaSessions(): MediaSessionItem[] {
    return this.chromeMediaSessions.map((s) => ({ ...s }));
  }

  sendMediaCommand(tabId: number, action: string, seekSec?: number): void {
    this.broadcast({
      type: 'media-command',
      tabId,
      action,
      ...(typeof seekSec === 'number' && Number.isFinite(seekSec) ? { seekSec } : {}),
    });
  }

  pauseAllChromeMediaExcept(keepTabId: number | null): void {
    this.broadcast({
      type: 'media-pause-all-except',
      keepTabId: keepTabId ?? -1,
    });
  }

  sendCommand(command: DownloadCommand): void {
    const { action, downloadId } = command;

    if (action === 'dismiss') {
      if (downloadId === SIM_DOWNLOAD_ID) {
        this.stopSimulator();
        this.simItem = null;
      } else {
        this.dismissedIds.add(downloadId);
      }
      this.emitState();
      return;
    }

    if (downloadId === SIM_DOWNLOAD_ID && this.simItem) {
      this.handleSimCommand(action);
      return;
    }

    const target = this.chromeItems.find((item) => item.id === downloadId);

    if (action === 'open') {
      if (target?.fullPath && existsSync(target.fullPath)) {
        void shell.openPath(target.fullPath);
        return;
      }
      this.forwardToChrome({ action: 'open', downloadId });
      return;
    }

    if (action === 'showInFolder') {
      if (target?.fullPath && existsSync(target.fullPath)) {
        shell.showItemInFolder(target.fullPath);
        return;
      }
      this.forwardToChrome({ action: 'show', downloadId });
      return;
    }

    if (action === 'pause' || action === 'resume' || action === 'cancel') {
      this.forwardToChrome({ action, downloadId });
    }
  }

  simulateDownload(): void {
    this.stopSimulator();
    const now = Date.now();
    this.simElapsedMs = 0;

    this.simItem = {
      id: SIM_DOWNLOAD_ID,
      filename: 'WindAI-Installer-v2.exe',
      fullPath: '',
      url: 'https://releases.windai.app/WindAI-Installer-v2.exe',
      state: 'in_progress',
      paused: false,
      bytesReceived: 0,
      totalBytes: SIM_TOTAL_BYTES,
      progress: 0,
      speedBps: Math.round(5.4 * 1024 * 1024),
      etaSec: 6,
      startedAt: now,
    };
    this.prevStates.set(SIM_DOWNLOAD_ID, 'in_progress');
    this.emitState();

    this.simTimer = setInterval(() => {
      if (!this.simItem || this.simItem.state !== 'in_progress') {
        this.stopSimulator();
        return;
      }
      if (this.simItem.paused) {
        return;
      }

      this.simElapsedMs = Math.min(SIM_DURATION_MS, this.simElapsedMs + SIM_TICK_MS);
      const t = this.simElapsedMs / SIM_DURATION_MS;
      // Smooth ease curve peaking mid-transfer for realistic speed readout
      const fraction = t < 1 ? Math.min(0.99, Math.pow(t, 0.92)) : 1;
      const bytesReceived = Math.round(fraction * SIM_TOTAL_BYTES);
      const speedWave = 1 + 0.35 * Math.sin(t * Math.PI);
      const speedBps = t >= 1 ? 0 : Math.round(8.2 * 1024 * 1024 * speedWave);
      const remainingBytes = Math.max(0, SIM_TOTAL_BYTES - bytesReceived);
      const etaSec = t >= 1 ? 0 : Math.max(1, Math.ceil(remainingBytes / Math.max(1, speedBps)));

      if (t >= 1) {
        this.stopSimulator();
        const completed: ChromeDownloadItem = {
          ...this.simItem,
          state: 'complete',
          paused: false,
          bytesReceived: SIM_TOTAL_BYTES,
          progress: 100,
          speedBps: 0,
          etaSec: 0,
          finishedAt: Date.now(),
        };
        this.simItem = completed;
        this.prevStates.set(SIM_DOWNLOAD_ID, 'complete');
        this.emitState();
        this.callbacks.onAlert({
          kind: 'download',
          id: `dl:${completed.id}:${completed.finishedAt}`,
          downloadId: completed.id,
          filename: completed.filename,
          fullPath: completed.fullPath,
          totalBytes: completed.totalBytes,
          state: 'complete',
          timestamp: completed.finishedAt ?? Date.now(),
        });
      } else {
        this.simItem = {
          ...this.simItem,
          bytesReceived,
          progress: Math.round(fraction * 100),
          speedBps,
          etaSec,
        };
        this.emitState();
      }
    }, SIM_TICK_MS);
  }

  private handleSimCommand(action: DownloadCommand['action']): void {
    if (!this.simItem) return;
    if (action === 'pause' && this.simItem.state === 'in_progress') {
      this.simItem = { ...this.simItem, paused: true, speedBps: 0 };
      this.emitState();
    } else if (action === 'resume' && this.simItem.state === 'in_progress') {
      this.simItem = {
        ...this.simItem,
        paused: false,
        speedBps: Math.round(8.4 * 1024 * 1024),
      };
      this.emitState();
    } else if (action === 'cancel') {
      this.stopSimulator();
      this.simItem = null;
      this.prevStates.delete(SIM_DOWNLOAD_ID);
      this.emitState();
    }
  }

  private stopSimulator(): void {
    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
  }

  private handleClientDisconnect(): void {
    if (this.isClosing) return;
    if (this.clients.size === 0 && this.chromeMediaSessions.length > 0 && !this.disconnectClearTimer) {
      // Clear all chrome-tab:* sessions if extension stays disconnected > 3000ms
      this.disconnectClearTimer = setTimeout(() => {
        this.disconnectClearTimer = null;
        if (!this.isClosing && this.clients.size === 0 && this.chromeMediaSessions.length > 0) {
          this.chromeMediaSessions = [];
          this.callbacks.onChromeMediaUpdated?.([]);
          this.emitState();
        }
      }, DISCONNECT_CLEAR_MS);
    }
  }

  private broadcast(payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(serialized);
        } catch {
          // ignore send error on closing socket
        }
      }
    }
  }

  private forwardToChrome(payload: { action: string; downloadId: number }): void {
    this.broadcast(payload);
  }

  private handleWsMessage(raw: string): void {
    if (this.isClosing) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      const msg = parsed as Record<string, unknown>;

      if (msg.type === 'bridge-hello') {
        return;
      }

      if (msg.type === 'chrome-media' && Array.isArray(msg.sessions)) {
        const sanitizedMedia: MediaSessionItem[] = [];
        for (const rawSession of msg.sessions) {
          const item = sanitizeChromeMediaSession(rawSession);
          if (item) sanitizedMedia.push(item);
        }
        const prevCount = this.chromeMediaSessions.length;
        this.chromeMediaSessions = sanitizedMedia;
        this.callbacks.onChromeMediaUpdated?.(this.getChromeMediaSessions());
        if (sanitizedMedia.length !== prevCount) {
          this.emitState();
        }
        return;
      }

      if (msg.type !== 'downloads' || !Array.isArray(msg.items)) return;

      const sanitized: ChromeDownloadItem[] = [];
      const incomingIds = new Set<number>();

      for (const rawItem of msg.items) {
        const item = sanitizeDownloadItem(rawItem);
        if (!item) continue;

        if (item.state === 'in_progress') {
          this.seenActiveIds.add(item.id);
        } else if (item.state === 'interrupted') {
          // Ignore historical interrupted downloads that were never seen in_progress in this session
          if (!this.seenActiveIds.has(item.id)) {
            continue;
          }
        } else if (!this.seenActiveIds.has(item.id) && item.startedAt < this.bridgeStartedAt) {
          // Ignore pre-existing completed downloads created before Dynamic Island started
          continue;
        }

        incomingIds.add(item.id);

        if (item.state === 'in_progress' && this.dismissedIds.has(item.id)) {
          this.dismissedIds.delete(item.id);
        }

        const prev = this.prevStates.get(item.id);
        this.prevStates.set(item.id, item.state);

        if (prev === 'in_progress' && (item.state === 'complete' || item.state === 'interrupted')) {
          this.dismissedIds.delete(item.id);
          this.callbacks.onAlert({
            kind: 'download',
            id: `dl:${item.id}:${item.finishedAt ?? Date.now()}`,
            downloadId: item.id,
            filename: item.filename,
            fullPath: item.fullPath,
            totalBytes: item.totalBytes > 0 ? item.totalBytes : item.bytesReceived,
            state: item.state,
            timestamp: item.finishedAt ?? Date.now(),
          });
        }

        sanitized.push(item);
      }

      for (const oldId of Array.from(this.prevStates.keys())) {
        if (oldId !== SIM_DOWNLOAD_ID && !incomingIds.has(oldId)) {
          this.prevStates.delete(oldId);
          this.seenActiveIds.delete(oldId);
          this.dismissedIds.delete(oldId);
        }
      }

      this.chromeItems = sanitized;
      this.emitState();
    } catch {
      // ignore invalid WS payloads
    }
  }

  private getVisibleItems(): ChromeDownloadItem[] {
    const visibleChrome = this.chromeItems.filter((item) => !this.dismissedIds.has(item.id));
    if (this.simItem) {
      return [this.simItem, ...visibleChrome];
    }
    return visibleChrome;
  }

  private emitState(): void {
    if (this.isClosing) return;
    this.callbacks.onUpdated(this.getState());
  }

  stop(): void {
    if (this.isClosing) return;
    this.isClosing = true;
    this.stopSimulator();
    if (this.disconnectClearTimer) {
      clearTimeout(this.disconnectClearTimer);
      this.disconnectClearTimer = null;
    }
    for (const client of this.clients) {
      try {
        client.removeAllListeners();
        client.terminate();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.chromeMediaSessions = [];
    if (this.wss) {
      try {
        this.wss.removeAllListeners();
        this.wss.close();
      } catch {
        // ignore
      }
      this.wss = null;
    }
  }

  close(): void {
    this.stop();
  }

  dispose(): void {
    this.stop();
  }
}

function sanitizeDownloadItem(raw: unknown): ChromeDownloadItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'number' || !Number.isFinite(r.id)) return null;

  const state =
    r.state === 'complete' || r.state === 'interrupted' ? r.state : 'in_progress';
  const filename =
    typeof r.filename === 'string' && r.filename.trim() ? r.filename.trim() : 'Download';
  const fullPath = typeof r.fullPath === 'string' ? r.fullPath : '';
  const url = typeof r.url === 'string' ? r.url : '';
  const paused = Boolean(r.paused);
  const bytesReceived =
    typeof r.bytesReceived === 'number' && Number.isFinite(r.bytesReceived)
      ? Math.max(0, r.bytesReceived)
      : 0;
  const totalBytes =
    typeof r.totalBytes === 'number' && Number.isFinite(r.totalBytes) ? r.totalBytes : -1;

  let progress =
    typeof r.progress === 'number' && Number.isFinite(r.progress) ? r.progress : -1;
  if (state === 'complete') progress = 100;
  else if (totalBytes > 0 && progress < 0) {
    progress = Math.min(100, Math.max(0, Math.round((bytesReceived / totalBytes) * 100)));
  }

  const speedBps =
    typeof r.speedBps === 'number' && Number.isFinite(r.speedBps)
      ? Math.max(0, r.speedBps)
      : 0;
  const etaSec =
    typeof r.etaSec === 'number' && Number.isFinite(r.etaSec) && r.etaSec >= 0
      ? Math.round(r.etaSec)
      : null;
  const startedAt =
    typeof r.startedAt === 'number' && Number.isFinite(r.startedAt) ? r.startedAt : Date.now();
  const finishedAt =
    typeof r.finishedAt === 'number' && Number.isFinite(r.finishedAt) ? r.finishedAt : undefined;

  return {
    id: r.id,
    filename,
    fullPath,
    url,
    state,
    paused,
    bytesReceived,
    totalBytes,
    progress,
    speedBps,
    etaSec,
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
  };
}

const VALID_MEDIA_SOURCE_TYPES = new Set<MediaSourceType>([
  'youtube',
  'ytmusic',
  'spotify',
  'twitch',
  'vlc',
  'edge',
  'web',
  'other',
]);

function sanitizeChromeMediaSession(raw: unknown): MediaSessionItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.startsWith('chrome-tab:')) return null;

  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (!title) return null;

  const status: MediaPlaybackStatus =
    r.status === 'playing' || r.status === 'paused' ? r.status : 'stopped';
  const sourceType: MediaSourceType =
    typeof r.sourceType === 'string' && VALID_MEDIA_SOURCE_TYPES.has(r.sourceType as MediaSourceType)
      ? (r.sourceType as MediaSourceType)
      : 'web';
  const sourceLabel =
    typeof r.sourceLabel === 'string' && r.sourceLabel.trim() ? r.sourceLabel.trim() : 'Chrome';
  const artist = typeof r.artist === 'string' ? r.artist.trim() : '';
  const positionSec =
    typeof r.positionSec === 'number' && Number.isFinite(r.positionSec)
      ? Math.max(0, r.positionSec)
      : 0;
  const durationSec =
    typeof r.durationSec === 'number' && Number.isFinite(r.durationSec)
      ? Math.max(0, r.durationSec)
      : 0;
  const lastUpdatedMs =
    typeof r.lastUpdatedMs === 'number' && Number.isFinite(r.lastUpdatedMs)
      ? r.lastUpdatedMs
      : Date.now();

  let thumbnailUrl: string | null = null;
  if (typeof r.thumbnailUrl === 'string') {
    const trimmed = r.thumbnailUrl.trim();
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('data:image/')
    ) {
      thumbnailUrl = trimmed;
    }
  }

  let tabIconUrl: string | null = null;
  if (typeof r.tabIconUrl === 'string') {
    const trimmed = r.tabIconUrl.trim();
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('data:image/')
    ) {
      tabIconUrl = trimmed;
    }
  }

  return {
    id: r.id,
    origin: 'chrome-ext',
    sourceType,
    sourceLabel,
    title,
    artist,
    status,
    positionSec,
    durationSec,
    lastUpdatedMs,
    thumbnailUrl,
    tabIconUrl,
    canNext: typeof r.canNext === 'boolean' ? r.canNext : true,
    canPrev: typeof r.canPrev === 'boolean' ? r.canPrev : true,
    canSeek: typeof r.canSeek === 'boolean' ? r.canSeek : durationSec > 0,
  };
}
