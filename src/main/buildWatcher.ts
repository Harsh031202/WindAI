import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AlertPayload,
  BuildSession,
  BuildSessionSource,
  BuildSessionState,
  BuildTaskItem,
  TaskItemStatus,
} from '@shared/types';

const BRIDGE_PORT = 48921;
const BRIDGE_HOST = '127.0.0.1';
const MAX_HTTP_BODY_BYTES = 128 * 1024;
const TASK_SCAN_INTERVAL_MS = 2500;
const MCP_PRIORITY_WINDOW_MS = 5 * 60_000;

interface BuildWatcherCallbacks {
  onBuildUpdated: (session: BuildSession | null) => void;
  onAlert: (alert: AlertPayload) => void;
}

const SIMULATOR_FRAMES: Array<{
  tasks: BuildTaskItem[];
  liveActivity: string;
  state: BuildSessionState;
  summary?: string;
}> = [
  {
    tasks: [
      { id: 'sim-1', label: 'Audit borderless shell styles', status: 'in_progress' },
      { id: 'sim-2', label: 'Update BuildTab blue theme', status: 'pending' },
      { id: 'sim-3', label: 'Verify TypeScript & Vite build', status: 'pending' },
    ],
    liveActivity: 'Thinking...',
    state: 'running',
  },
  {
    tasks: [
      { id: 'sim-1', label: 'Audit borderless shell styles', status: 'in_progress' },
      { id: 'sim-2', label: 'Update BuildTab blue theme', status: 'pending' },
      { id: 'sim-3', label: 'Verify TypeScript & Vite build', status: 'pending' },
    ],
    liveActivity: 'Calling tool: grep_search',
    state: 'running',
  },
  {
    tasks: [
      { id: 'sim-1', label: 'Audit borderless shell styles', status: 'done' },
      { id: 'sim-2', label: 'Update BuildTab blue theme', status: 'in_progress' },
      { id: 'sim-3', label: 'Verify TypeScript & Vite build', status: 'pending' },
    ],
    liveActivity: 'Editing BuildTab.tsx',
    state: 'running',
  },
  {
    tasks: [
      { id: 'sim-1', label: 'Audit borderless shell styles', status: 'done' },
      { id: 'sim-2', label: 'Update BuildTab blue theme', status: 'done' },
      { id: 'sim-3', label: 'Verify TypeScript & Vite build', status: 'in_progress' },
    ],
    liveActivity: 'Running tsc --noEmit',
    state: 'running',
  },
  {
    tasks: [
      { id: 'sim-1', label: 'Audit borderless shell styles', status: 'done' },
      { id: 'sim-2', label: 'Update BuildTab blue theme', status: 'done' },
      { id: 'sim-3', label: 'Verify TypeScript & Vite build', status: 'in_progress' },
    ],
    liveActivity: 'Verifying build...',
    state: 'running',
  },
  {
    tasks: [
      { id: 'sim-1', label: 'Audit borderless shell styles', status: 'done' },
      { id: 'sim-2', label: 'Update BuildTab blue theme', status: 'done' },
      { id: 'sim-3', label: 'Verify TypeScript & Vite build', status: 'done' },
    ],
    liveActivity: '',
    state: 'done',
    summary: '3 tasks completed',
  },
];

function cloneSession(session: BuildSession | null): BuildSession | null {
  if (!session) return null;
  return {
    ...session,
    tasks: session.tasks.map((t) => ({ ...t })),
  };
}

function makeIdleSession(source: BuildSessionSource = 'http'): BuildSession {
  return {
    active: false,
    sessionTitle: '',
    tasks: [],
    state: 'idle',
    startedAt: 0,
    source,
  };
}

export class BuildWatcher {
  private readonly islandDir: string;
  private readonly statusFilePath: string;
  private readonly brainDir: string;
  private readonly callbacks: BuildWatcherCallbacks;

  private explicitWatcher: FSWatcher | null = null;
  private brainWatcher: FSWatcher | null = null;
  private taskScanTimer: NodeJS.Timeout | null = null;
  private server: http.Server | null = null;
  private explicitDebounce: NodeJS.Timeout | null = null;
  private taskDebounce: NodeJS.Timeout | null = null;
  private simulatorTimer: NodeJS.Timeout | null = null;

  private readonly appStartedAt = Date.now();
  private isClosing = false;
  private ignoreExplicitWatchUntil = 0;
  private simulatorSession: BuildSession | null = null;
  private explicitSession: BuildSession | null = null;
  private explicitUpdatedAtMs = 0;
  private taskSession: BuildSession | null = null;
  private activeTaskFile: { path: string; startedAt: number; mtimeMs: number } | null = null;
  private effectiveSession: BuildSession | null = null;
  private lastNotifiedCompletionKey = '';

  constructor(callbacks: BuildWatcherCallbacks) {
    this.callbacks = callbacks;
    const home = os.homedir();
    this.islandDir = path.join(home, '.dynamic-island');
    this.statusFilePath = path.join(this.islandDir, 'build-status.json');
    this.brainDir = path.join(home, '.gemini', 'antigravity', 'brain');
  }

  start(): void {
    this.setupExplicitBridge();
    this.setupTaskMdWatcher();
    this.recomputeEffective();
  }

  getStatus(): BuildSession | null {
    return cloneSession(this.effectiveSession);
  }

  dismiss(): BuildSession | null {
    return this.resetState();
  }

  private resetState(): BuildSession | null {
    this.stopSimulator();
    this.simulatorSession = null;
    this.explicitSession = null;
    this.explicitUpdatedAtMs = 0;
    this.taskSession = null;
    this.lastNotifiedCompletionKey = '';
    this.mirrorToFile(makeIdleSession('http'));
    this.recomputeEffective();
    return this.getStatus();
  }

  simulateBuild(): void {
    this.stopSimulator();
    const startedAt = Date.now();
    let frameIndex = 0;

    const advance = () => {
      const frame = SIMULATOR_FRAMES[frameIndex];
      if (!frame) {
        this.simulatorTimer = null;
        return;
      }

      const finished = frame.state === 'done' || frame.state === 'error';
      this.simulatorSession = {
        active: true,
        sessionTitle: 'Dynamic Island Polish',
        tasks: frame.tasks.map((t) => ({ ...t })),
        liveActivity: frame.liveActivity,
        state: frame.state,
        startedAt,
        ...(finished ? { finishedAt: Date.now() } : {}),
        ...(frame.summary ? { summary: frame.summary } : {}),
        source: 'simulator',
      };
      this.recomputeEffective(finished);

      frameIndex += 1;
      if (frameIndex < SIMULATOR_FRAMES.length) {
        this.simulatorTimer = setTimeout(advance, 2200);
      } else {
        this.simulatorTimer = null;
      }
    };

    advance();
  }

  private stopSimulator(): void {
    if (this.simulatorTimer) {
      clearTimeout(this.simulatorTimer);
      this.simulatorTimer = null;
    }
  }

  private mirrorToFile(session: BuildSession): void {
    try {
      mkdirSync(this.islandDir, { recursive: true });
      this.ignoreExplicitWatchUntil = Date.now() + 600;
      writeFileSync(this.statusFilePath, JSON.stringify(session, null, 2), 'utf8');
    } catch {
      // Ignore mirror write failure
    }
  }

  private setupExplicitBridge(): void {
    try {
      mkdirSync(this.islandDir, { recursive: true });
    } catch {
      // Ignore if directory cannot be created
    }

    // Always start with a clean empty slate on app/PC launch — never hydrate build-status.json
    this.mirrorToFile(makeIdleSession('http'));

    try {
      if (existsSync(this.islandDir)) {
        this.explicitWatcher = watch(
          this.islandDir,
          { persistent: false },
          (_eventType, filename) => {
            if (this.isClosing || Date.now() < this.ignoreExplicitWatchUntil) return;
            if (!filename || filename.toLowerCase() === 'build-status.json') {
              if (this.explicitDebounce) clearTimeout(this.explicitDebounce);
              this.explicitDebounce = setTimeout(() => {
                this.explicitDebounce = null;
                if (this.isClosing || Date.now() < this.ignoreExplicitWatchUntil) return;
                this.readExplicitFile();
              }, 150);
            }
          },
        );
        this.explicitWatcher.on('error', () => {
          // ignore transient watch error
        });
      }
    } catch {
      // ignore watch error
    }

    this.server = http.createServer((req, res) => {
      if (this.isClosing) {
        res.destroy();
        return;
      }
      const url = (req.url ?? '/').split('?')[0];
      const sourceHeader = String(req.headers['x-island-source'] ?? '').toLowerCase();

      if (req.method === 'GET' && (url === '/build' || url === '/health')) {
        this.sendJson(res, 200, { ok: true, status: this.effectiveSession });
        return;
      }

      if ((req.method === 'DELETE' && url === '/build') || (req.method === 'POST' && url === '/build/reset')) {
        this.resetState();
        this.sendJson(res, 200, { ok: true, status: makeIdleSession('http') });
        return;
      }

      const validPostPaths = new Set([
        '/build',
        '/build/plan',
        '/build/step',
        '/build/activity',
        '/build/complete',
      ]);

      if (!validPostPaths.has(url)) {
        this.sendJson(res, 404, { error: 'Not Found' });
        return;
      }

      if (req.method !== 'POST') {
        this.sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      this.readJsonBody(req, res, (body) => {
        const payload = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
        const source: BuildSessionSource =
          sourceHeader === 'mcp' || payload.source === 'mcp' ? 'mcp' : 'http';

        if (url === '/build/plan') {
          this.applyPlanUpdate(payload, source);
        } else if (url === '/build/step') {
          this.applyStepUpdate(payload, source);
        } else if (url === '/build/activity') {
          this.applyActivityUpdate(payload, source);
        } else if (url === '/build/complete') {
          this.applyCompleteUpdate(payload, source);
        } else {
          // Legacy /build endpoint
          const normalized = normalizeBuildSession(payload, source, this.explicitSession);
          this.stopSimulator();
          this.simulatorSession = null;
          this.explicitSession = normalized && normalized.active ? normalized : null;
          this.explicitUpdatedAtMs = this.explicitSession ? Date.now() : 0;
          this.mirrorToFile(this.explicitSession ?? makeIdleSession(source));
          this.recomputeEffective(
            Boolean(
              this.explicitSession &&
                (this.explicitSession.state === 'done' || this.explicitSession.state === 'error'),
            ),
          );
        }

        this.sendJson(res, 200, { ok: true, status: this.effectiveSession });
      });
    });

    this.server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.warn(
          `Build watcher bridge port ${BRIDGE_PORT} already in use; using file watcher only.`,
        );
      }
    });

    try {
      this.server.listen(BRIDGE_PORT, BRIDGE_HOST);
    } catch {
      // ignore listen errors
    }
  }

  private applyPlanUpdate(payload: Record<string, unknown>, source: BuildSessionSource): void {
    const now = Date.now();
    const sessionTitle =
      typeof payload.sessionTitle === 'string' && payload.sessionTitle.trim()
        ? payload.sessionTitle.trim()
        : 'Antigravity Session';

    const tasks = normalizeTaskArray(payload.tasks);
    const liveActivity =
      typeof payload.liveActivity === 'string' && payload.liveActivity.trim()
        ? payload.liveActivity.trim()
        : undefined;

    const allDone = tasks.length > 0 && tasks.every((t) => t.status === 'done');
    const hasError = tasks.some((t) => t.status === 'error');
    const state: BuildSessionState = hasError ? 'error' : allDone ? 'done' : 'running';

    this.stopSimulator();
    this.simulatorSession = null;
    this.explicitSession = {
      active: true,
      sessionTitle,
      tasks,
      ...(liveActivity ? { liveActivity } : {}),
      state,
      startedAt: now,
      ...(state !== 'running' ? { finishedAt: now } : {}),
      source,
    };
    this.explicitUpdatedAtMs = now;
    this.mirrorToFile(this.explicitSession);
    this.recomputeEffective(state === 'done' || state === 'error');
  }

  private applyStepUpdate(payload: Record<string, unknown>, source: BuildSessionSource): void {
    const now = Date.now();
    const base = this.explicitSession
      ? cloneSession(this.explicitSession)!
      : {
          active: true,
          sessionTitle:
            typeof payload.sessionTitle === 'string' && payload.sessionTitle.trim()
              ? payload.sessionTitle.trim()
              : 'Antigravity Session',
          tasks: [],
          state: 'running' as BuildSessionState,
          startedAt: now,
          source,
        };

    const status = normalizeTaskStatus(payload.status);
    const targetId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : null;
    const targetIndex =
      typeof payload.index === 'number' && Number.isFinite(payload.index)
        ? Math.floor(payload.index)
        : -1;

    let updated = false;
    if (targetId) {
      const idx = base.tasks.findIndex((t) => t.id === targetId);
      if (idx !== -1) {
        base.tasks[idx] = { ...base.tasks[idx], status };
        updated = true;
      }
    }
    if (!updated && targetIndex >= 0 && targetIndex < base.tasks.length) {
      base.tasks[targetIndex] = { ...base.tasks[targetIndex], status };
    }

    if (typeof payload.liveActivity === 'string') {
      const trimmed = payload.liveActivity.trim();
      base.liveActivity = trimmed || undefined;
    }

    const allDone = base.tasks.length > 0 && base.tasks.every((t) => t.status === 'done');
    const hasError = status === 'error';
    const prevState = base.state;

    if (hasError) {
      base.state = 'error';
      base.finishedAt = now;
    } else if (allDone) {
      base.state = 'done';
      base.finishedAt = now;
      if (!base.summary) {
        base.summary = `${base.tasks.length} ${base.tasks.length === 1 ? 'task' : 'tasks'} completed`;
      }
    } else {
      base.state = 'running';
      delete base.finishedAt;
    }

    base.active = true;
    base.source = source;

    this.stopSimulator();
    this.simulatorSession = null;
    this.explicitSession = base;
    this.explicitUpdatedAtMs = now;
    this.mirrorToFile(base);
    const becameFinished =
      prevState === 'running' && (base.state === 'done' || base.state === 'error');
    this.recomputeEffective(becameFinished);
  }

  private applyActivityUpdate(payload: Record<string, unknown>, source: BuildSessionSource): void {
    const now = Date.now();
    const liveActivity =
      typeof payload.liveActivity === 'string' ? payload.liveActivity.trim() : '';

    const base = this.explicitSession
      ? cloneSession(this.explicitSession)!
      : {
          active: true,
          sessionTitle: 'Antigravity Session',
          tasks: [],
          state: 'running' as BuildSessionState,
          startedAt: now,
          source,
        };

    base.active = true;
    base.liveActivity = liveActivity || undefined;
    base.source = source;

    this.stopSimulator();
    this.simulatorSession = null;
    this.explicitSession = base;
    this.explicitUpdatedAtMs = now;
    this.mirrorToFile(base);
    this.recomputeEffective(false);
  }

  private applyCompleteUpdate(payload: Record<string, unknown>, source: BuildSessionSource): void {
    const now = Date.now();
    const finalState: BuildSessionState = payload.state === 'error' ? 'error' : 'done';
    const incomingTitle =
      typeof payload.sessionTitle === 'string' && payload.sessionTitle.trim()
        ? payload.sessionTitle.trim()
        : '';
    const summary =
      typeof payload.summary === 'string' && payload.summary.trim()
        ? payload.summary.trim()
        : undefined;

    const existing = this.explicitSession ? cloneSession(this.explicitSession) : null;
    const isStandalone = !existing || (incomingTitle && incomingTitle !== existing.sessionTitle && existing.state !== 'running');

    const next: BuildSession = isStandalone
      ? {
          active: true,
          sessionTitle: incomingTitle || 'Task Complete',
          tasks: [],
          state: finalState,
          startedAt: now,
          finishedAt: now,
          ...(summary ? { summary } : {}),
          ...(summary ? { liveActivity: summary } : {}),
          source,
        }
      : {
          ...existing,
          active: true,
          sessionTitle: incomingTitle || existing.sessionTitle,
          tasks:
            finalState === 'done'
              ? existing.tasks.map((t) => ({ ...t, status: 'done' as TaskItemStatus }))
              : existing.tasks,
          state: finalState,
          finishedAt: now,
          ...(summary ? { summary } : {}),
          source,
        };

    this.stopSimulator();
    this.simulatorSession = null;
    this.explicitSession = next;
    this.explicitUpdatedAtMs = now;
    this.mirrorToFile(next);
    // Always trigger the "Task Finished — What's next?" banner for explicit completions
    this.recomputeEffective(true);
  }

  private readJsonBody(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    onParsed: (body: unknown) => void,
  ): void {
    let bytes = 0;
    const chunks: Buffer[] = [];
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_HTTP_BODY_BYTES) {
        aborted = true;
        this.sendJson(res, 413, { error: 'Payload too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        onParsed(parsed);
      } catch {
        this.sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
    });
  }

  private sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  private readExplicitFile(): void {
    if (this.isClosing) return;
    if (!existsSync(this.statusFilePath)) {
      this.explicitSession = null;
      this.explicitUpdatedAtMs = 0;
      this.recomputeEffective();
      return;
    }

    try {
      const raw = readFileSync(this.statusFilePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      const normalized = normalizeBuildSession(parsed, 'http', this.explicitSession);
      if (normalized && normalized.active) {
        this.explicitSession = normalized;
        this.explicitUpdatedAtMs = Date.now();
        const finished = normalized.state === 'done' || normalized.state === 'error';
        this.recomputeEffective(finished);
      } else {
        this.explicitSession = null;
        this.explicitUpdatedAtMs = 0;
        this.recomputeEffective();
      }
    } catch {
      // Ignore half-written JSON during atomic updates
    }
  }

  private setupTaskMdWatcher(): void {
    if (!existsSync(this.brainDir)) return;

    this.scanRecentTaskMd(true);

    try {
      this.brainWatcher = watch(
        this.brainDir,
        { recursive: true, persistent: false },
        (_eventType, filename) => {
          if (!filename) return;
          const normalizedName = filename.replace(/\//g, '\\').toLowerCase();
          if (normalizedName === 'task.md' || normalizedName.endsWith('\\task.md')) {
            const fullPath = path.join(this.brainDir, filename);
            if (this.taskDebounce) clearTimeout(this.taskDebounce);
            this.taskDebounce = setTimeout(() => {
              this.taskDebounce = null;
              this.readTaskMdFile(fullPath);
            }, 150);
          }
        },
      );
      this.brainWatcher.on('error', () => {
        // ignore transient errors
      });
    } catch {
      // ignore recursive watch failure
    }

    // Periodic immediate-subdirectory mtime scan so newly created <uuid>/task.md folders are always caught
    this.taskScanTimer = setInterval(() => {
      this.scanRecentTaskMd(false);
    }, TASK_SCAN_INTERVAL_MS);
  }

  private scanRecentTaskMd(isStartup: boolean): void {
    if (this.isClosing || !existsSync(this.brainDir)) return;
    try {
      const entries = readdirSync(this.brainDir, { withFileTypes: true });
      let latestFile: string | null = null;
      let latestMtime = 0;
      const cutoff = this.appStartedAt;

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(this.brainDir, entry.name, 'task.md');
        if (!existsSync(candidate)) continue;
        const st = statSync(candidate);
        if (st.mtimeMs >= cutoff && st.mtimeMs > latestMtime) {
          latestMtime = st.mtimeMs;
          latestFile = candidate;
        }
      }

      if (!latestFile) return;

      if (
        !isStartup &&
        this.activeTaskFile &&
        this.activeTaskFile.path === latestFile &&
        Math.abs(latestMtime - this.activeTaskFile.mtimeMs) < 1
      ) {
        return;
      }

      this.readTaskMdFile(latestFile, latestMtime);
    } catch {
      // ignore scan errors
    }
  }

  private readTaskMdFile(filePath: string, knownMtimeMs?: number): void {
    if (this.isClosing || !existsSync(filePath)) return;
    try {
      const st = statSync(filePath);
      const mtimeMs = knownMtimeMs ?? st.mtimeMs;
      if (mtimeMs < this.appStartedAt) return;
      const content = readFileSync(filePath, 'utf8');
      const parsed = parseTaskMarkdown(content, filePath, this.activeTaskFile, this.taskSession);
      if (!parsed) return;
      this.activeTaskFile = { path: filePath, startedAt: parsed.startedAt, mtimeMs };
      this.taskSession = parsed;
      this.recomputeEffective();
    } catch {
      // ignore read error
    }
  }

  private recomputeEffective(forceNotifyCompletion = false): void {
    if (this.isClosing) return;
    const prev = this.effectiveSession;
    const now = Date.now();
    const explicitHasPriority =
      this.explicitSession !== null &&
      this.explicitSession.active &&
      now - this.explicitUpdatedAtMs <= MCP_PRIORITY_WINDOW_MS;

    const next = this.simulatorSession ?? (explicitHasPriority ? this.explicitSession : this.taskSession);
    this.effectiveSession = cloneSession(next);

    const transitionedToFinal =
      prev &&
      prev.state === 'running' &&
      next &&
      (next.state === 'done' || next.state === 'error');

    const finalState: 'done' | 'error' | null =
      next && (next.state === 'done' || next.state === 'error') ? next.state : null;

    if (finalState && next && (transitionedToFinal || forceNotifyCompletion)) {
      const key = `${next.sessionTitle}|${finalState}|${next.finishedAt ?? 0}|${next.summary ?? ''}`;
      if (key !== this.lastNotifiedCompletionKey) {
        this.lastNotifiedCompletionKey = key;
        this.callbacks.onAlert({
          kind: 'build',
          id: `build:${Date.now()}`,
          title: finalState === 'done' ? 'Task Finished' : 'Task Failed',
          sessionTitle: next.sessionTitle,
          ...(next.summary ? { summary: next.summary } : {}),
          state: finalState,
          timestamp: Date.now(),
        });
      }
    }

    this.callbacks.onBuildUpdated(this.getStatus());
  }

  stop(): void {
    if (this.isClosing) return;
    this.isClosing = true;
    this.stopSimulator();
    if (this.taskScanTimer) {
      clearInterval(this.taskScanTimer);
      this.taskScanTimer = null;
    }
    if (this.explicitDebounce) {
      clearTimeout(this.explicitDebounce);
      this.explicitDebounce = null;
    }
    if (this.taskDebounce) {
      clearTimeout(this.taskDebounce);
      this.taskDebounce = null;
    }
    try {
      this.explicitWatcher?.close();
    } catch {
      // ignore
    }
    try {
      this.brainWatcher?.close();
    } catch {
      // ignore
    }
    try {
      this.server?.removeAllListeners();
      this.server?.close();
    } catch {
      // ignore
    }
    this.explicitWatcher = null;
    this.brainWatcher = null;
    this.server = null;
  }

  dispose(): void {
    this.stop();
  }
}

function normalizeTaskStatus(raw: unknown): TaskItemStatus {
  if (raw === 'done' || raw === 'in_progress' || raw === 'error' || raw === 'pending') {
    return raw;
  }
  return 'pending';
}

function normalizeTaskArray(raw: unknown): BuildTaskItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BuildTaskItem[] = [];
  raw.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as Record<string, unknown>;
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (!label) return;
    const id =
      typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `task-${idx + 1}`;
    out.push({
      id,
      label,
      status: normalizeTaskStatus(item.status),
    });
  });
  return out;
}

function normalizeBuildSession(
  raw: unknown,
  defaultSource: BuildSessionSource,
  previous: BuildSession | null,
): BuildSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const active = v.active === undefined ? true : Boolean(v.active);
  if (!active) return null;

  const state: BuildSessionState =
    v.state === 'done' || v.state === 'error' || v.state === 'running' || v.state === 'idle'
      ? v.state
      : 'running';
  if (state === 'idle') return null;

  const sessionTitle =
    typeof v.sessionTitle === 'string' && v.sessionTitle.trim()
      ? v.sessionTitle.trim()
      : typeof v.title === 'string' && v.title.trim()
        ? v.title.trim()
        : 'Antigravity Session';

  const tasks = normalizeTaskArray(v.tasks);
  const liveActivity =
    typeof v.liveActivity === 'string' && v.liveActivity.trim()
      ? v.liveActivity.trim()
      : typeof v.description === 'string' && v.description.trim()
        ? v.description.trim()
        : undefined;

  const summary =
    typeof v.summary === 'string' && v.summary.trim() ? v.summary.trim() : undefined;

  const source: BuildSessionSource =
    v.source === 'mcp' || v.source === 'http' || v.source === 'task_md' || v.source === 'simulator'
      ? v.source
      : defaultSource;

  const now = Date.now();
  const startedAt =
    typeof v.startedAt === 'number' && Number.isFinite(v.startedAt) && v.startedAt > 0
      ? v.startedAt
      : previous && previous.state === 'running'
        ? previous.startedAt
        : now;

  const finishedAt =
    state === 'running'
      ? undefined
      : typeof v.finishedAt === 'number' && Number.isFinite(v.finishedAt)
        ? v.finishedAt
        : previous?.finishedAt ?? now;

  return {
    active: true,
    sessionTitle,
    tasks,
    ...(liveActivity ? { liveActivity } : {}),
    state,
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(summary ? { summary } : {}),
    source,
  };
}

function parseTaskMarkdown(
  markdown: string,
  filePath: string,
  activeTaskFile: { path: string; startedAt: number; mtimeMs: number } | null,
  previousSession: BuildSession | null,
): BuildSession | null {
  const lines = markdown.split(/\r?\n/);
  let heading = 'Antigravity Task';
  for (const line of lines) {
    const h = line.match(/^#{1,3}\s+(.+)$/);
    if (h) {
      heading = h[1].replace(/[`*_]/g, '').trim() || heading;
      break;
    }
  }

  const tasks: BuildTaskItem[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*[-*]\s+\[([ xX/])\]\s+(.+)$/);
    if (!m) continue;
    const rawMark = m[1];
    const cleanText = m[2].replace(/<!--[\s\S]*?-->/g, '').replace(/[`*_]/g, '').trim();
    if (!cleanText) continue;

    const status: TaskItemStatus =
      rawMark === 'x' || rawMark === 'X'
        ? 'done'
        : rawMark === '/'
          ? 'in_progress'
          : 'pending';

    tasks.push({
      id: `md-${tasks.length + 1}`,
      label: cleanText,
      status,
    });
  }

  if (tasks.length === 0) return null;

  const completedCount = tasks.filter((t) => t.status === 'done').length;
  const inProgress = tasks.find((t) => t.status === 'in_progress');
  const nextPending = tasks.find((t) => t.status === 'pending');

  const isDone = completedCount === tasks.length;
  const state: BuildSessionState = isDone ? 'done' : 'running';
  const liveActivity = isDone
    ? `${completedCount}/${tasks.length} tasks completed`
    : (inProgress ?? nextPending ?? tasks[0]).label;

  const now = Date.now();
  const sameFile = activeTaskFile && activeTaskFile.path === filePath;
  const startedAt =
    sameFile && (previousSession?.state === 'running' || state === 'done')
      ? activeTaskFile.startedAt
      : now;

  return {
    active: true,
    sessionTitle: heading,
    tasks,
    liveActivity,
    state,
    startedAt,
    ...(isDone
      ? {
          finishedAt: previousSession?.finishedAt ?? now,
          summary: `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} completed`,
        }
      : {}),
    source: 'task_md',
  };
}
