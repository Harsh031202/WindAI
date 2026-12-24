import type { MediaCommand, MediaSessionItem, MediaSourceType } from '@shared/types';
import type { DownloadBridge } from './downloadBridge';
import type { MediaWatcher } from './mediaWatcher';

function inferDesktopSourceType(session: MediaSessionItem): MediaSourceType {
  const lowerId = session.id.toLowerCase();
  const lowerLabel = session.sourceLabel.toLowerCase();
  if (lowerLabel.includes('spotify') || lowerId.includes('spotify')) return 'spotify';
  if (lowerLabel.includes('vlc') || lowerId.includes('vlc')) return 'vlc';
  if (lowerLabel.includes('edge') || lowerId.includes('msedge')) return 'edge';
  if (lowerLabel.includes('yt music') || lowerLabel.includes('youtube music')) return 'ytmusic';
  if (lowerLabel.includes('youtube')) return 'youtube';
  if (lowerLabel.includes('twitch')) return 'twitch';
  return 'other';
}

function isGenericChromeGsmtc(session: MediaSessionItem): boolean {
  if (session.id.startsWith('chrome-tab:')) return false;
  const lowerId = session.id.toLowerCase();
  const lowerLabel = session.sourceLabel.toLowerCase();
  return /chrome|google\.chrome|chromium|chrome\.exe/i.test(lowerId) ||
    /chrome|google\.chrome|chromium|chrome\.exe/i.test(lowerLabel);
}

function parseChromeTabId(sessionId: string): number | null {
  if (!sessionId.startsWith('chrome-tab:')) return null;
  const num = Number.parseInt(sessionId.slice('chrome-tab:'.length), 10);
  return Number.isFinite(num) ? num : null;
}

export class MediaHub {
  private readonly mediaWatcher: MediaWatcher;
  private readonly downloadBridge: DownloadBridge;
  private readonly onUpdate: (sessions: MediaSessionItem[]) => void;

  private nativeSessions: MediaSessionItem[] = [];
  private chromeSessions: MediaSessionItem[] = [];
  private mergedSessions: MediaSessionItem[] = [];
  private sessionOrder: string[] = [];
  private sessionLastSeen = new Map<string, number>();
  private isClosing = false;

  constructor(
    mediaWatcher: MediaWatcher,
    downloadBridge: DownloadBridge,
    onUpdate: (sessions: MediaSessionItem[]) => void,
  ) {
    this.mediaWatcher = mediaWatcher;
    this.downloadBridge = downloadBridge;
    this.onUpdate = onUpdate;
  }

  getSessions(): MediaSessionItem[] {
    return this.mergedSessions.map((s) => ({ ...s }));
  }

  updateNativeSessions(sessions: MediaSessionItem[]): void {
    if (this.isClosing) return;
    this.nativeSessions = sessions.map((s) => ({
      ...s,
      origin: s.id.startsWith('win32:') ? 'win32' : 'gsmtc',
      sourceType: inferDesktopSourceType(s),
    }));
    this.recompute();
  }

  updateChromeSessions(sessions: MediaSessionItem[]): void {
    if (this.isClosing) return;
    this.chromeSessions = sessions.map((s) => ({
      ...s,
      origin: 'chrome-ext',
    }));
    this.recompute();
  }

  pruneSession(sessionId: string): void {
    if (this.isClosing) return;
    this.sessionLastSeen.delete(sessionId);
    this.sessionOrder = this.sessionOrder.filter((id) => id !== sessionId);
    this.nativeSessions = this.nativeSessions.filter((s) => s.id !== sessionId);
    this.chromeSessions = this.chromeSessions.filter((s) => s.id !== sessionId);
    this.recompute();
  }

  sendCommand(command: MediaCommand): void {
    if (command.action === 'pauseOthers') {
      const keepId = command.keepSessionId;
      const keepTabId = parseChromeTabId(keepId);
      // Pause all other Chrome extension tabs
      this.downloadBridge.pauseAllChromeMediaExcept(keepTabId);
      // Pause all other native desktop GSMTC / Win32 players
      this.mediaWatcher.sendCommand({ action: 'pauseOthers', keepSessionId: keepId });
      return;
    }

    const tabId = parseChromeTabId(command.sessionId);
    if (tabId !== null) {
      this.downloadBridge.sendMediaCommand(tabId, command.action, command.seekSec);
      return;
    }

    this.mediaWatcher.sendCommand(command);
  }

  private recompute(): void {
    if (this.isClosing) return;
    const hasChromeTabs = this.chromeSessions.length > 0;
    const filteredNative = hasChromeTabs
      ? this.nativeSessions.filter((s) => !isGenericChromeGsmtc(s))
      : this.nativeSessions;

    const combined = [...this.chromeSessions, ...filteredNative];
    const incomingIds = new Set(combined.map((s) => s.id));
    const now = Date.now();

    for (const s of combined) {
      this.sessionLastSeen.set(s.id, now);
      if (!this.sessionOrder.includes(s.id)) {
        this.sessionOrder.push(s.id);
      }
    }

    // Retain departed IDs briefly (5s) so transient blips restore their exact carousel slot
    this.sessionOrder = this.sessionOrder.filter((id) => {
      if (incomingIds.has(id)) return true;
      const lastSeen = this.sessionLastSeen.get(id) ?? 0;
      if (now - lastSeen <= 5000) return true;
      this.sessionLastSeen.delete(id);
      return false;
    });

    const byId = new Map(combined.map((s) => [s.id, s]));
    const ordered: MediaSessionItem[] = [];
    for (const id of this.sessionOrder) {
      const found = byId.get(id);
      if (found) ordered.push(found);
    }

    this.mergedSessions = ordered;
    if (!this.isClosing) {
      this.onUpdate(this.getSessions());
    }
  }

  stop(): void {
    this.isClosing = true;
  }

  dispose(): void {
    this.stop();
  }
}
