import { app } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  watch,
  type FSWatcher,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type { ChromeSiteCategory, NotificationItem } from '@shared/types';

const require = createRequire(import.meta.url);

const FILETIME_EPOCH_DIFF_MS = 11644473600000;
const DEDUP_WINDOW_MS = 6000;

const MOCK_SAMPLES = [
  {
    appName: 'Snipping Tool',
    title: 'Screenshot copied to clipboard',
    body: 'Select here to mark up and share the image.',
  },
  {
    appName: 'Windows Security',
    title: 'No threats found',
    body: 'Quick scan finished · Your device is protected.',
  },
  {
    appName: 'File Explorer',
    title: 'Files copied successfully',
    body: 'Copied 12 items to WindAI/dist.',
  },
];

const MOCK_CHROME_THUMB =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FF453A"/><stop offset="100%" stop-color="#FF9F0A"/></linearGradient></defs><rect width="96" height="96" rx="18" fill="url(#g)"/><polygon points="39,30 39,66 67,48" fill="#ffffff" fill-opacity="0.95"/></svg>',
  ).toString('base64');

const MOCK_CHROME_SAMPLES: Array<{
  appName: string;
  siteDomain: string;
  siteCategory: ChromeSiteCategory;
  title: string;
  body: string;
  thumbnailBase64?: string | null;
}> = [
  {
    appName: 'YouTube',
    siteDomain: 'youtube.com',
    siteCategory: 'youtube',
    title: 'MKBHD: Smartphone Awards 2026!',
    body: 'Uploaded a new video · Best Camera, Battery & Overall Pick',
    thumbnailBase64: MOCK_CHROME_THUMB,
  },
  {
    appName: 'Gmail',
    siteDomain: 'mail.google.com',
    siteCategory: 'gmail',
    title: 'Design Review Feedback Ready',
    body: 'Alex Chen · "The new notification glimpse feels super snappy."',
    thumbnailBase64: null,
  },
];

const KNOWN_AUMID_MAP: Array<{ match: RegExp; name: string }> = [
  { match: /Microsoft\.ScreenSketch|ScreenSketch/i, name: 'Snipping Tool' },
  { match: /SecurityAndMaintenance|WindowsDefender|SecHealthUI/i, name: 'Windows Security' },
  { match: /Microsoft\.Windows\.Explorer/i, name: 'File Explorer' },
  { match: /Windows\.SystemToast\.WiFi|Windows\.ImmersiveControlPanel|SystemSettings/i, name: 'Settings' },
  { match: /Microsoft\.WindowsStore/i, name: 'Microsoft Store' },
  { match: /Microsoft\.Windows\.ShellExperienceHost/i, name: 'Windows' },
  { match: /Discord/i, name: 'Discord' },
  { match: /WhatsApp/i, name: 'WhatsApp' },
  { match: /Spotify/i, name: 'Spotify' },
  { match: /msedge/i, name: 'Edge' },
  { match: /Chrome/i, name: 'Chrome' },
];

type NodeSqliteSync = {
  DatabaseSync: new (filePath: string, opts?: { readOnly?: boolean }) => {
    prepare: (sql: string) => { all: () => Array<Record<string, unknown>> };
    close: () => void;
  };
};

function tryLoadNodeSqlite(): NodeSqliteSync | null {
  try {
    const mod = require('node:sqlite') as Partial<NodeSqliteSync>;
    if (mod && typeof mod.DatabaseSync === 'function') {
      return mod as NodeSqliteSync;
    }
  } catch {
    // Fallback to sql.js + raw WAL XML scan when Electron's Node lacks node:sqlite
  }
  return null;
}

export class WindowsNotificationWatcher {
  private sqlPromise: Promise<SqlJsStatic> | null = null;
  private walWatcher: FSWatcher | null = null;
  private dirWatcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private uiaChild: ChildProcessWithoutNullStreams | null = null;
  private uiaRestartTimer: NodeJS.Timeout | null = null;
  private uiaStdoutBuffer = '';
  private uiaBackoffMs = 1500;
  private isClosing = false;

  private readonly seenWpnIds = new Set<number>();
  private readonly seenWalXmlHashes = new Set<string>();
  private readonly recentToastHashes = new Map<string, number>();

  private readonly notifDir: string;
  private readonly dbPath: string;
  private readonly walPath: string;
  private readonly shmPath: string;
  private readonly tempWpnDir: string;
  private readonly onNewNotifications: (items: NotificationItem[]) => void;

  private readonly appStartedAt = Date.now();
  private initializedSnapshot = false;
  private lastWalByteSize = 0;
  private mockIndex = 0;
  private mockChromeIndex = 0;

  constructor(onNewNotifications: (items: NotificationItem[]) => void) {
    this.onNewNotifications = onNewNotifications;
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    this.notifDir = path.join(localAppData, 'Microsoft', 'Windows', 'Notifications');
    this.dbPath = path.join(this.notifDir, 'wpndatabase.db');
    this.walPath = path.join(this.notifDir, 'wpndatabase.db-wal');
    this.shmPath = path.join(this.notifDir, 'wpndatabase.db-shm');
    this.tempWpnDir = path.join(os.tmpdir(), 'dynamic-island-wpn');
  }

  async start(): Promise<void> {
    if (process.platform !== 'win32' || this.isClosing) return;

    // Seed baseline WAL size & DB IDs first so startup never replays old toasts
    try {
      if (existsSync(this.walPath)) {
        this.lastWalByteSize = statSync(this.walPath).size;
      }
    } catch {
      this.lastWalByteSize = 0;
    }

    await this.pollDatabase(true);
    this.attachWatchers();
    this.spawnUiaWatcher();
  }

  private resolveUiaScriptPath(): string | null {
    const candidates = app.isPackaged
      ? [
          path.join(process.resourcesPath, 'notif-watcher.ps1'),
          path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'notif-watcher.ps1'),
        ]
      : [
          path.join(app.getAppPath(), 'resources', 'notif-watcher.ps1'),
          path.join(__dirname, '../../resources/notif-watcher.ps1'),
        ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  private spawnUiaWatcher(): void {
    if (this.isClosing) return;
    const scriptPath = this.resolveUiaScriptPath();
    if (!scriptPath) {
      console.warn('UIA toast watcher script not found; relying on WAL database watcher.');
      return;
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
      },
    );

    this.uiaChild = child;
    this.uiaStdoutBuffer = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.isClosing) return;
      this.uiaBackoffMs = 1500;
      this.uiaStdoutBuffer += chunk;
      let newlineIdx = this.uiaStdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.uiaStdoutBuffer.slice(0, newlineIdx).trim();
        this.uiaStdoutBuffer = this.uiaStdoutBuffer.slice(newlineIdx + 1);
        if (line && !this.isClosing) {
          this.handleUiaLine(line);
        }
        newlineIdx = this.uiaStdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.on('data', () => {
      // Suppress transient PowerShell/UIA chatter
    });

    child.on('error', () => {
      if (!this.isClosing) {
        this.scheduleUiaRestart();
      }
    });

    child.on('exit', () => {
      if (this.uiaChild === child) {
        this.uiaChild = null;
      }
      if (!this.isClosing) {
        this.scheduleUiaRestart();
      }
    });
  }

  private scheduleUiaRestart(): void {
    if (this.isClosing || this.uiaRestartTimer) return;
    const delay = this.uiaBackoffMs;
    this.uiaBackoffMs = Math.min(20_000, this.uiaBackoffMs * 2);
    this.uiaRestartTimer = setTimeout(() => {
      this.uiaRestartTimer = null;
      this.spawnUiaWatcher();
    }, delay);
  }

  private handleUiaLine(line: string): void {
    if (this.isClosing) return;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') return;
      const obj = parsed as Record<string, unknown>;
      if (obj.type !== 'toast') return;

      const rawApp = typeof obj.appName === 'string' ? obj.appName.trim() : 'Windows';
      const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
      const rawBody = typeof obj.body === 'string' ? obj.body.trim() : '';
      const ts =
        typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
          ? obj.timestamp
          : Date.now();

      if (!rawTitle && !rawBody) return;
      if (ts < this.appStartedAt - 2000) return;

      const isChrome = isChromeHandler(rawApp, rawApp);
      const siteInfo = isChrome ? classifyChromeDomain(rawBody || rawApp) : null;
      const appName = siteInfo
        ? siteInfo.displayName
        : formatAppName(rawApp || 'Windows');
      const title = rawTitle || appName;
      const body = rawBody || 'New notification';

      this.emitDeduplicated([
        {
          id: `uia:${crypto.randomUUID()}`,
          appName,
          title,
          body,
          timestamp: ts,
          read: false,
          source: 'windows',
          isChrome,
          ...(siteInfo?.siteDomain ? { siteDomain: siteInfo.siteDomain } : {}),
          siteCategory: siteInfo ? siteInfo.siteCategory : 'system',
        },
      ]);
    } catch {
      // Ignore malformed line
    }
  }

  private emitDeduplicated(candidates: NotificationItem[]): void {
    if (this.isClosing) return;
    const now = Date.now();
    // Prune expired dedup entries
    for (const [k, ts] of Array.from(this.recentToastHashes.entries())) {
      if (now - ts > DEDUP_WINDOW_MS * 2) {
        this.recentToastHashes.delete(k);
      }
    }

    const accepted: NotificationItem[] = [];
    for (const item of candidates) {
      const key = `${item.appName}|${item.title}`.trim().toLowerCase();
      const prev = this.recentToastHashes.get(key);
      if (prev !== undefined && now - prev <= DEDUP_WINDOW_MS) {
        continue;
      }
      this.recentToastHashes.set(key, now);
      accepted.push(item);
    }

    if (accepted.length > 0) {
      this.onNewNotifications(accepted);
    }
  }

  private attachWatchers(): void {
    try {
      if (existsSync(this.walPath)) {
        this.walWatcher = watch(this.walPath, { persistent: false }, (eventType) => {
          this.scheduleRead();
          if (eventType === 'rename') {
            this.reattachWalWatcher();
          }
        });
        this.walWatcher.on('error', () => {
          this.reattachWalWatcher();
        });
      }
    } catch {
      // Directory watcher below catches creation/updates
    }

    try {
      if (existsSync(this.notifDir)) {
        this.dirWatcher = watch(this.notifDir, { persistent: false }, (_eventType, filename) => {
          if (!filename || filename.toLowerCase().startsWith('wpndatabase.db')) {
            if (!this.walWatcher && existsSync(this.walPath)) {
              this.reattachWalWatcher();
            }
            this.scheduleRead();
          }
        });
        this.dirWatcher.on('error', () => {
          // ignore transient watch errors
        });
      }
    } catch {
      // Notification directory inaccessible
    }
  }

  private reattachWalWatcher(): void {
    try {
      this.walWatcher?.close();
    } catch {
      // ignore
    }
    this.walWatcher = null;
    setTimeout(() => {
      try {
        if (!this.isClosing && existsSync(this.walPath)) {
          this.walWatcher = watch(this.walPath, { persistent: false }, () => {
            this.scheduleRead();
          });
          this.walWatcher.on('error', () => {
            this.walWatcher?.close();
            this.walWatcher = null;
          });
        }
      } catch {
        // ignore
      }
    }, 350);
  }

  private scheduleRead(): void {
    if (this.isClosing) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.pollDatabase(false);
    }, 250);
  }

  private copyTripleToTemp(): { dbCopy: string; walCopy: string } | null {
    if (!existsSync(this.dbPath)) return null;
    try {
      mkdirSync(this.tempWpnDir, { recursive: true });
      const dbCopy = path.join(this.tempWpnDir, 'wpndatabase.db');
      const walCopy = path.join(this.tempWpnDir, 'wpndatabase.db-wal');
      const shmCopy = path.join(this.tempWpnDir, 'wpndatabase.db-shm');

      copyFileSync(this.dbPath, dbCopy);
      if (existsSync(this.walPath)) {
        copyFileSync(this.walPath, walCopy);
      }
      if (existsSync(this.shmPath)) {
        copyFileSync(this.shmPath, shmCopy);
      }
      return { dbCopy, walCopy };
    } catch {
      return null;
    }
  }

  private async getSql(): Promise<SqlJsStatic> {
    if (!this.sqlPromise) {
      this.sqlPromise = (async () => {
        const wasmPath = resolveSqlWasmPath();
        const wasmBinary = readFileSync(wasmPath);
        return initSqlJs({
          wasmBinary: wasmBinary.buffer.slice(
            wasmBinary.byteOffset,
            wasmBinary.byteOffset + wasmBinary.byteLength,
          ),
        });
      })();
    }
    return this.sqlPromise;
  }

  private async pollDatabase(seedOnly: boolean): Promise<void> {
    if (this.isClosing) return;
    if (!existsSync(this.dbPath)) {
      this.initializedSnapshot = true;
      return;
    }

    const copied = this.copyTripleToTemp();
    if (!copied) {
      this.initializedSnapshot = true;
      return;
    }

    // Attempt 1: Native Node `node:sqlite` (replays WAL cleanly on copied triplet)
    const nodeSqlite = tryLoadNodeSqlite();
    if (nodeSqlite) {
      let db: ReturnType<NodeSqliteSync['DatabaseSync']['prototype']['prepare']> | null = null;
      let conn: InstanceType<NodeSqliteSync['DatabaseSync']> | null = null;
      try {
        conn = new nodeSqlite.DatabaseSync(copied.dbCopy, { readOnly: true });
        db = conn.prepare(`
          SELECT
            n.Id,
            n.Payload,
            n.ArrivalTime,
            h.PrimaryId,
            a.AssetValue AS DisplayName
          FROM Notification n
          LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId
          LEFT JOIN HandlerAssets a ON n.HandlerId = a.HandlerId AND a.AssetKey = 'DisplayName'
          WHERE n.Type = 'toast'
          ORDER BY n.ArrivalTime ASC, n.Id ASC
        `);
        const rows = db.all();
        const incoming = this.processSqlRows(rows, seedOnly);
        this.initializedSnapshot = true;
        if (incoming.length > 0) {
          this.emitDeduplicated(incoming);
        }
        return;
      } catch {
        // Fall through to sql.js + raw WAL XML byte scanner
      } finally {
        try {
          conn?.close();
        } catch {
          // ignore
        }
      }
    }

    // Attempt 2: Fallback via sql.js + newly appended WAL XML byte scan
    let sqlDb: Database | null = null;
    try {
      const dbBytes = readFileSync(copied.dbCopy);
      const SQL = await this.getSql();
      const copy = new Uint8Array(dbBytes);
      if (copy.length >= 20 && copy[18] === 2 && copy[19] === 2) {
        copy[18] = 1;
        copy[19] = 1;
      }
      sqlDb = new SQL.Database(copy);
      const result = sqlDb.exec(`
        SELECT
          n.Id,
          n.Payload,
          n.ArrivalTime,
          h.PrimaryId,
          a.AssetValue AS DisplayName
        FROM Notification n
        LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId
        LEFT JOIN HandlerAssets a ON n.HandlerId = a.HandlerId AND a.AssetKey = 'DisplayName'
        WHERE n.Type = 'toast'
        ORDER BY n.ArrivalTime ASC, n.Id ASC
      `);
      const incoming: NotificationItem[] = [];
      if (result && result.length > 0) {
        const mapped = result[0].values.map((r) => ({
          Id: r[0],
          Payload: r[1],
          ArrivalTime: r[2],
          PrimaryId: r[3],
          DisplayName: r[4],
        }));
        incoming.push(...this.processSqlRows(mapped, seedOnly));
      }

      if (!seedOnly) {
        incoming.push(...this.scanAppendedWalXml(copied.walCopy));
      }

      this.initializedSnapshot = true;
      if (incoming.length > 0) {
        this.emitDeduplicated(incoming);
      }
    } catch {
      // Transient lock; safely retry on next watch event
    } finally {
      try {
        sqlDb?.close();
      } catch {
        // ignore
      }
    }
  }

  private processSqlRows(
    rows: Array<Record<string, unknown>>,
    seedOnly: boolean,
  ): NotificationItem[] {
    const incoming: NotificationItem[] = [];

    for (const row of rows) {
      const rawId = row.Id;
      const wpnId = typeof rawId === 'number' ? rawId : Number(rawId);
      if (!Number.isFinite(wpnId)) continue;

      if (this.seenWpnIds.has(wpnId)) continue;
      this.seenWpnIds.add(wpnId);

      if (seedOnly || !this.initializedSnapshot) {
        continue;
      }

      const xml = decodePayloadXml(row.Payload);
      const arrivalMs = fileTimeToEpochMs(row.ArrivalTime);
      if (arrivalMs < this.appStartedAt - 2000) {
        continue;
      }
      const primaryId = typeof row.PrimaryId === 'string' ? row.PrimaryId : '';
      const displayName = typeof row.DisplayName === 'string' ? row.DisplayName : '';
      const parsed = parseToastXml(xml);

      const isChrome = isChromeHandler(primaryId, displayName);
      const siteInfo = isChrome ? classifyChromeDomain(parsed.domain || parsed.headerTitle) : null;
      const appName = siteInfo
        ? siteInfo.displayName
        : formatAppName(displayName || parsed.headerTitle || primaryId);
      const title = parsed.title || appName;
      const body =
        parsed.body || (siteInfo?.siteDomain ? `From ${siteInfo.siteDomain}` : 'New notification');

      incoming.push({
        id: `win:${wpnId}`,
        wpnId,
        appName,
        title,
        body,
        timestamp: arrivalMs,
        read: false,
        source: 'windows',
        isChrome,
        ...(siteInfo?.siteDomain ? { siteDomain: siteInfo.siteDomain } : {}),
        siteCategory: siteInfo ? siteInfo.siteCategory : 'system',
        ...(parsed.thumbnailBase64 ? { thumbnailBase64: parsed.thumbnailBase64 } : {}),
      });
    }

    return incoming;
  }

  private scanAppendedWalXml(walCopyPath: string): NotificationItem[] {
    if (!existsSync(walCopyPath)) return [];
    const results: NotificationItem[] = [];
    try {
      const st = statSync(walCopyPath);
      if (st.size <= 0) return [];
      const startOffset =
        st.size >= this.lastWalByteSize && this.lastWalByteSize > 0 ? this.lastWalByteSize : 0;
      this.lastWalByteSize = st.size;
      if (startOffset >= st.size) return [];

      const walBuf = readFileSync(walCopyPath).subarray(startOffset);
      const utf8Text = walBuf.toString('utf8');
      const toastRegex = /<toast\b[\s\S]*?<\/toast>/gi;
      let match: RegExpExecArray | null;
      while ((match = toastRegex.exec(utf8Text)) !== null) {
        const xml = match[0];
        const hash = crypto.createHash('sha1').update(xml).digest('hex').slice(0, 16);
        if (this.seenWalXmlHashes.has(hash)) continue;
        this.seenWalXmlHashes.add(hash);

        const parsed = parseToastXml(xml);
        if (!parsed.title && !parsed.body) continue;

        const isChrome = Boolean(parsed.domain);
        const siteInfo = isChrome ? classifyChromeDomain(parsed.domain) : null;
        const appName = siteInfo
          ? siteInfo.displayName
          : formatAppName(parsed.headerTitle || 'Windows');

        results.push({
          id: `wal:${hash}`,
          appName,
          title: parsed.title || appName,
          body: parsed.body || 'New notification',
          timestamp: Date.now(),
          read: false,
          source: 'windows',
          isChrome,
          ...(siteInfo?.siteDomain ? { siteDomain: siteInfo.siteDomain } : {}),
          siteCategory: siteInfo ? siteInfo.siteCategory : 'system',
          ...(parsed.thumbnailBase64 ? { thumbnailBase64: parsed.thumbnailBase64 } : {}),
        });
      }
    } catch {
      // ignore WAL read failure
    }
    return results;
  }

  createMockNotification(): NotificationItem {
    const sample = MOCK_SAMPLES[this.mockIndex % MOCK_SAMPLES.length];
    this.mockIndex += 1;
    return {
      id: `mock:${crypto.randomUUID()}`,
      appName: sample.appName,
      title: sample.title,
      body: sample.body,
      timestamp: Date.now(),
      read: false,
      source: 'mock',
      isChrome: false,
      siteCategory: 'system',
    };
  }

  createMockChromeNotification(): NotificationItem {
    const sample = MOCK_CHROME_SAMPLES[this.mockChromeIndex % MOCK_CHROME_SAMPLES.length];
    this.mockChromeIndex += 1;
    return {
      id: `mock:${crypto.randomUUID()}`,
      appName: sample.appName,
      title: sample.title,
      body: sample.body,
      timestamp: Date.now(),
      read: false,
      source: 'mock',
      isChrome: true,
      siteDomain: sample.siteDomain,
      siteCategory: sample.siteCategory,
      thumbnailBase64: sample.thumbnailBase64 ?? null,
    };
  }

  stop(): void {
    if (this.isClosing) return;
    this.isClosing = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.uiaRestartTimer) {
      clearTimeout(this.uiaRestartTimer);
      this.uiaRestartTimer = null;
    }
    try {
      this.walWatcher?.close();
    } catch {
      // ignore
    }
    try {
      this.dirWatcher?.close();
    } catch {
      // ignore
    }
    if (this.uiaChild) {
      const child = this.uiaChild;
      this.uiaChild = null;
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
    this.walWatcher = null;
    this.dirWatcher = null;
  }

  dispose(): void {
    this.stop();
  }
}

function resolveSqlWasmPath(): string {
  const localBundled = path.join(__dirname, 'sql-wasm.wasm');
  if (existsSync(localBundled)) {
    return localBundled;
  }
  return require.resolve('sql.js/dist/sql-wasm.wasm');
}

function decodePayloadXml(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw instanceof Uint8Array) {
    const buf = Buffer.from(raw);
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      return buf.subarray(2).toString('utf16le');
    }
    if (buf.length >= 4 && buf[1] === 0 && buf[3] === 0) {
      return buf.toString('utf16le');
    }
    return buf.toString('utf8');
  }
  return '';
}

interface ParsedToastXml {
  title: string;
  body: string;
  headerTitle: string;
  domain: string;
  thumbnailBase64: string | null;
}

function parseToastXml(xml: string): ParsedToastXml {
  if (!xml) {
    return { title: '', body: '', headerTitle: '', domain: '', thumbnailBase64: null };
  }

  const headerMatch = xml.match(/<header\b[^>]*\btitle=["']([^"']*)["']/i);
  const headerTitle = headerMatch ? decodeXmlEntities(headerMatch[1]).trim() : '';

  const contentTexts: string[] = [];
  let attributionDomain = '';
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;
  while ((match = textRegex.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const cleaned = decodeXmlEntities(match[2].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;

    if (/\bplacement\s*=\s*["']attribution["']/i.test(attrs)) {
      const candidate = extractCleanDomain(cleaned);
      if (candidate) attributionDomain = candidate;
      continue;
    }

    contentTexts.push(cleaned);
  }

  if (!attributionDomain && contentTexts.length >= 2) {
    const trailingCandidate = extractCleanDomain(contentTexts[contentTexts.length - 1]);
    if (trailingCandidate) {
      attributionDomain = trailingCandidate;
      contentTexts.pop();
    }
  }

  const thumbnailBase64 = extractToastThumbnail(xml);

  return {
    title: contentTexts[0] ?? '',
    body: contentTexts.slice(1).join(' · '),
    headerTitle,
    domain: attributionDomain,
    thumbnailBase64,
  };
}

function isChromeHandler(primaryId: string, displayName: string): boolean {
  const pid = primaryId.trim();
  if (pid.startsWith('Chrome._crx_')) return true;
  if (/(^|[.\\/\s_-])chrom(e|ium)($|[.\\/\s_-])/i.test(pid)) return true;
  if (/google chrome|chromium/i.test(displayName)) return true;
  return false;
}

function extractCleanDomain(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^(?:via|from)\s+/i, '')
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split('?')[0]
    .split(':')[0]
    .replace(/^www\./i, '')
    .toLowerCase();

  if (!trimmed || trimmed.includes(' ') || !trimmed.includes('.')) return '';
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(trimmed)) return '';
  return trimmed;
}

function classifyChromeDomain(rawDomain: string): {
  siteDomain?: string;
  siteCategory: ChromeSiteCategory;
  displayName: string;
} {
  const domain = extractCleanDomain(rawDomain);
  if (!domain) return { siteCategory: 'chrome', displayName: 'Chrome' };
  if (domain === 'youtube.com' || domain === 'music.youtube.com' || domain.endsWith('.youtube.com')) {
    return { siteDomain: domain, siteCategory: 'youtube', displayName: 'YouTube' };
  }
  if (domain === 'mail.google.com') {
    return { siteDomain: domain, siteCategory: 'gmail', displayName: 'Gmail' };
  }
  if (domain === 'calendar.google.com') {
    return { siteDomain: domain, siteCategory: 'calendar', displayName: 'Calendar' };
  }
  if (domain === 'github.com' || domain.endsWith('.github.com')) {
    return { siteDomain: domain, siteCategory: 'github', displayName: 'GitHub' };
  }
  if (domain === 'web.whatsapp.com' || domain === 'whatsapp.com') {
    return { siteDomain: domain, siteCategory: 'whatsapp', displayName: 'WhatsApp' };
  }
  if (domain === 'discord.com' || domain === 'ptb.discord.com' || domain === 'canary.discord.com') {
    return { siteDomain: domain, siteCategory: 'discord', displayName: 'Discord' };
  }
  if (domain === 'x.com' || domain === 'twitter.com') {
    return { siteDomain: domain, siteCategory: 'x', displayName: 'X' };
  }
  return { siteDomain: domain, siteCategory: 'chrome', displayName: domain };
}

function extractToastThumbnail(xml: string): string | null {
  const candidates: Array<{ src: string; priority: number }> = [];
  const imgRegex = /<image\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;

  while ((match = imgRegex.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (!srcMatch?.[1]) continue;

    const src = decodeXmlEntities(srcMatch[1]).trim();
    if (!src || src.length > 420) continue;

    const placementMatch = attrs.match(/\bplacement\s*=\s*["']([^"']+)["']/i);
    const placement = (placementMatch?.[1] ?? '').toLowerCase();
    const priority =
      placement === 'hero' ? 0 : placement === '' ? 1 : placement === 'applogooverride' ? 2 : 3;
    candidates.push({ src, priority });
  }

  candidates.sort((a, b) => a.priority - b.priority);

  for (const c of candidates) {
    const localPath = resolveLocalToastImagePath(c.src);
    if (!localPath) continue;
    const dataUrl = readSmallImageAsDataUrl(localPath);
    if (dataUrl) return dataUrl;
  }

  return null;
}

function resolveLocalToastImagePath(rawSrc: string): string | null {
  try {
    if (/^https?:\/\//i.test(rawSrc) || rawSrc.startsWith('ms-appx:') || rawSrc.startsWith('data:')) {
      return null;
    }
    let resolved = rawSrc;
    if (/^file:\/\//i.test(resolved)) {
      resolved = resolved.replace(/^file:\/\/localhost\//i, '').replace(/^file:\/\/\//i, '');
      try {
        resolved = decodeURIComponent(resolved);
      } catch {
        // use raw path
      }
    }
    resolved = resolved.replace(/\//g, '\\').trim();
    if (!resolved || (!/^[a-zA-Z]:\\/.test(resolved) && !resolved.startsWith('\\\\'))) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

function readSmallImageAsDataUrl(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const st = statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size >= 512 * 1024) return null;
    const buf = readFileSync(filePath);
    const mime = detectImageMime(buf, filePath);
    if (!mime) return null;
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function detectImageMime(buf: Buffer, filePath: string): string | null {
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) {
    return 'image/webp';
  }
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
    return 'image/x-icon';
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return null;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function formatAppName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Windows';

  for (const entry of KNOWN_AUMID_MAP) {
    if (entry.match.test(trimmed)) return entry.name;
  }

  if (trimmed.includes('!')) {
    const [pkg] = trimmed.split('!');
    const base = pkg.split('_')[0];
    const parts = base.split('.');
    const candidate = parts[parts.length - 1] || base;
    return candidate.replace(/([a-z])([A-Z])/g, '$1 $2').trim() || 'Windows';
  }

  if (trimmed.includes('\\') || trimmed.includes('/')) {
    const file = trimmed.split(/[\\/]/).pop() ?? trimmed;
    return file.replace(/\.exe$/i, '').trim() || 'Windows';
  }

  if (trimmed.includes('.')) {
    const parts = trimmed.split('.');
    return parts[parts.length - 1] || trimmed;
  }

  return trimmed;
}

function fileTimeToEpochMs(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return Date.now();
  const epochMs = Math.floor(num / 10_000 - FILETIME_EPOCH_DIFF_MS);
  if (epochMs < 946_684_800_000 || epochMs > 4_102_444_800_000) {
    return Date.now();
  }
  return epochMs;
}
