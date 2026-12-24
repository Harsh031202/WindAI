import { app } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { MediaCommand, MediaSessionItem } from '@shared/types';
import { ensureVlcHttpConfig, type VlcHttpConfig } from './vlcConfig';

export class MediaWatcher {
  private child: ChildProcessWithoutNullStreams | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private isClosing = false;
  private backoffMs = 1000;
  private stdoutBuffer = '';
  private sessionOrder: string[] = [];
  private sessionLastSeen = new Map<string, number>();
  private currentSessions: MediaSessionItem[] = [];
  private vlcConfig: VlcHttpConfig | null = null;
  private readonly onUpdate: (sessions: MediaSessionItem[]) => void;
  private readonly onPrune?: (sessionId: string) => void;

  constructor(
    onUpdate: (sessions: MediaSessionItem[]) => void,
    onPrune?: (sessionId: string) => void,
  ) {
    this.onUpdate = onUpdate;
    this.onPrune = onPrune;
  }

  start(): void {
    if (process.platform !== 'win32' || this.isClosing) return;
    this.vlcConfig = ensureVlcHttpConfig();
    this.spawnWorker();
  }

  getSessions(): MediaSessionItem[] {
    return this.currentSessions.map((s) => ({ ...s }));
  }

  sendCommand(command: MediaCommand): void {
    if (!this.child || !this.child.stdin.writable) return;
    try {
      this.child.stdin.write(`${JSON.stringify(command)}\n`, 'utf8');
    } catch {
      // Ignore transient pipe write error; exit handler restarts cleanly
    }
  }

  private resolveScriptPath(): string | null {
    const candidates = app.isPackaged
      ? [
          path.join(process.resourcesPath, 'gsmtc-worker.ps1'),
          path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'gsmtc-worker.ps1'),
        ]
      : [
          path.join(app.getAppPath(), 'resources', 'gsmtc-worker.ps1'),
          path.join(__dirname, '../../resources/gsmtc-worker.ps1'),
        ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  private spawnWorker(): void {
    if (this.isClosing) return;
    const scriptPath = this.resolveScriptPath();
    if (!scriptPath) {
      console.warn('GSMTC PowerShell helper script not found.');
      return;
    }

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (this.vlcConfig) {
      env['WINDAI_VLC_HOST'] = this.vlcConfig.host;
      env['WINDAI_VLC_PORT'] = String(this.vlcConfig.port);
      env['WINDAI_VLC_PASS'] = this.vlcConfig.password;
    }

    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env,
      },
    );

    this.child = child;
    this.stdoutBuffer = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.isClosing) return;
      this.backoffMs = 1000;
      this.stdoutBuffer += chunk;
      let newlineIdx = this.stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
        if (line && !this.isClosing) {
          this.handleWorkerLine(line);
        }
        newlineIdx = this.stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.on('data', () => {
      // Suppress noisy WinRT/PowerShell stderr chatter
    });

    child.on('error', () => {
      if (!this.isClosing) {
        this.scheduleRestart();
      }
    });

    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
      }
      if (!this.isClosing) {
        this.scheduleRestart();
      }
    });
  }

  private handleWorkerLine(line: string): void {
    if (this.isClosing) return;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') return;
      const obj = parsed as Record<string, unknown>;
      if (obj.type === 'prune' && typeof obj.sessionId === 'string' && obj.sessionId) {
        const pruneId = obj.sessionId;
        this.sessionLastSeen.delete(pruneId);
        this.sessionOrder = this.sessionOrder.filter((id) => id !== pruneId);
        this.currentSessions = this.currentSessions.filter((s) => s.id !== pruneId);
        if (!this.isClosing) {
          this.onPrune?.(pruneId);
          this.onUpdate(this.getSessions());
        }
        return;
      }
      if (obj.type !== 'sessions' || !Array.isArray(obj.sessions)) return;

      const normalized: MediaSessionItem[] = [];
      for (const rawItem of obj.sessions) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const id = typeof item.id === 'string' ? item.id : '';
        if (!id) continue;

        normalized.push({
          id,
          sourceLabel:
            typeof item.sourceLabel === 'string' && item.sourceLabel ? item.sourceLabel : 'Media',
          title: typeof item.title === 'string' ? item.title : '',
          artist: typeof item.artist === 'string' ? item.artist : '',
          status:
            item.status === 'playing' || item.status === 'paused' || item.status === 'stopped'
              ? item.status
              : 'stopped',
          positionSec:
            typeof item.positionSec === 'number' && Number.isFinite(item.positionSec)
              ? Math.max(0, item.positionSec)
              : 0,
          durationSec:
            typeof item.durationSec === 'number' && Number.isFinite(item.durationSec)
              ? Math.max(0, item.durationSec)
              : 0,
          lastUpdatedMs:
            typeof item.lastUpdatedMs === 'number' && Number.isFinite(item.lastUpdatedMs)
              ? item.lastUpdatedMs
              : Date.now(),
          thumbnailUrl: typeof item.thumbnailUrl === 'string' ? item.thumbnailUrl : null,
          canNext: typeof item.canNext === 'boolean' ? item.canNext : true,
          canPrev: typeof item.canPrev === 'boolean' ? item.canPrev : true,
          canSeek: typeof item.canSeek === 'boolean' ? item.canSeek : true,
          statusNote:
            typeof item.statusNote === 'string' && item.statusNote.trim().length > 0
              ? item.statusNote.trim()
              : undefined,
        });
      }

      // Preserve first-seen order permanently across transient blips (5s slot retention)
      const incomingIds = new Set(normalized.map((s) => s.id));
      const now = Date.now();
      for (const s of normalized) {
        this.sessionLastSeen.set(s.id, now);
        if (!this.sessionOrder.includes(s.id)) {
          this.sessionOrder.push(s.id);
        }
      }
      this.sessionOrder = this.sessionOrder.filter((id) => {
        if (incomingIds.has(id)) return true;
        const lastSeen = this.sessionLastSeen.get(id) ?? 0;
        if (now - lastSeen <= 5000) return true;
        this.sessionLastSeen.delete(id);
        return false;
      });
      const orderIndex = new Map(this.sessionOrder.map((id, idx) => [id, idx]));
      normalized.sort((a, b) => (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0));

      this.currentSessions = normalized;
      if (!this.isClosing) {
        this.onUpdate(this.getSessions());
      }
    } catch {
      // Ignore malformed partial line
    }
  }

  private scheduleRestart(): void {
    if (this.isClosing || this.restartTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(15_000, this.backoffMs * 2);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.spawnWorker();
    }, delay);
  }

  stop(): void {
    if (this.isClosing) return;
    this.isClosing = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child) {
      const child = this.child;
      this.child = null;
      try {
        child.stdout.removeAllListeners();
        child.stderr.removeAllListeners();
        child.removeAllListeners();
      } catch {
        // ignore
      }
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  }

  dispose(): void {
    this.stop();
  }
}
