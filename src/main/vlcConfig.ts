import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface VlcHttpConfig {
  host: string;
  port: number;
  password: string;
}

const DEFAULT_VLC_HOST = '127.0.0.1';
const DEFAULT_VLC_PORT = 48924;

function getVlcRcPath(): string | null {
  const appData = process.env['APPDATA'];
  if (!appData) return null;
  return path.join(appData, 'vlc', 'vlcrc');
}

function generateLocalPassword(): string {
  return crypto.randomBytes(18).toString('base64url');
}

function parseActiveVlcValue(lines: string[], key: string): string | null {
  const prefix = `${key}=`;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) continue;
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length).trim();
    }
  }
  return null;
}

function setVlcKeyInLines(lines: string[], key: string, value: string, targetSection: string): string[] {
  const activePrefix = `${key}=`;
  const commentedPrefix = `#${key}=`;
  const next = [...lines];

  // Replace active uncommented occurrence first
  const activeIdx = next.findIndex((line) => line.trim().startsWith(activePrefix));
  if (activeIdx !== -1) {
    next[activeIdx] = `${key}=${value}`;
    return next;
  }

  // Uncomment and set commented default line (prefer within target section if multiple exist)
  let inTargetSection = false;
  let commentedFallbackIdx = -1;
  for (let i = 0; i < next.length; i++) {
    const trimmed = next[i].trim();
    if (trimmed.startsWith('[') && trimmed.includes(']')) {
      inTargetSection = trimmed.toLowerCase().startsWith(`[${targetSection.toLowerCase()}]`);
      continue;
    }
    if (trimmed.startsWith(commentedPrefix)) {
      if (inTargetSection) {
        next[i] = `${key}=${value}`;
        return next;
      }
      if (commentedFallbackIdx === -1) {
        commentedFallbackIdx = i;
      }
    }
  }

  if (commentedFallbackIdx !== -1) {
    next[commentedFallbackIdx] = `${key}=${value}`;
    return next;
  }

  // Insert under matching [section] header or append a new section
  const secHeaderIdx = next.findIndex((line) =>
    line.trim().toLowerCase().startsWith(`[${targetSection.toLowerCase()}]`),
  );
  if (secHeaderIdx !== -1) {
    next.splice(secHeaderIdx + 1, 0, `${key}=${value}`);
    return next;
  }

  next.push('', `[${targetSection}]`, `${key}=${value}`);
  return next;
}

/**
 * Ensures VLC's loopback-only HTTP interface is enabled in %APPDATA%\vlc\vlcrc
 * without overwriting an existing user HTTP configuration.
 */
export function ensureVlcHttpConfig(): VlcHttpConfig | null {
  const vlcrcPath = getVlcRcPath();
  if (!vlcrcPath) return null;

  try {
    const vlcDir = path.dirname(vlcrcPath);
    if (!existsSync(vlcDir)) {
      mkdirSync(vlcDir, { recursive: true });
    }

    const exists = existsSync(vlcrcPath);
    const raw = exists ? readFileSync(vlcrcPath, 'utf8') : '';
    const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
    let lines = exists ? raw.split(/\r?\n/) : [];

    const existingIntf = parseActiveVlcValue(lines, 'extraintf') ?? '';
    const intfParts = existingIntf
      .split(':')
      .map((s) => s.trim())
      .filter(Boolean);
    const hasHttpIntf = intfParts.some((part) => part.toLowerCase() === 'http');

    const existingHost = parseActiveVlcValue(lines, 'http-host') || '';
    const existingPortRaw = parseActiveVlcValue(lines, 'http-port') || '';
    const parsedPort = Number.parseInt(existingPortRaw, 10);
    const existingPassword = parseActiveVlcValue(lines, 'http-password') || '';

    // Migrate prior WindAI VLC port 48923 (now reserved for Chrome DownloadBridge WS)
    if (hasHttpIntf && existingPassword.length > 0 && parsedPort !== 48923) {
      return {
        host: existingHost || DEFAULT_VLC_HOST,
        port: Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 8080,
        password: existingPassword,
      };
    }

    const targetHost = existingHost || DEFAULT_VLC_HOST;
    const targetPort =
      Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 && parsedPort !== 48923
        ? parsedPort
        : DEFAULT_VLC_PORT;
    const targetPassword = existingPassword || generateLocalPassword();
    const nextIntf = hasHttpIntf ? existingIntf : [...intfParts, 'http'].join(':');

    lines = setVlcKeyInLines(lines, 'extraintf', nextIntf, 'core');
    lines = setVlcKeyInLines(lines, 'http-host', targetHost, 'core');
    lines = setVlcKeyInLines(lines, 'http-port', String(targetPort), 'core');
    lines = setVlcKeyInLines(lines, 'http-password', targetPassword, 'lua');

    writeFileSync(vlcrcPath, lines.join(lineEnding), 'utf8');

    return {
      host: targetHost,
      port: targetPort,
      password: targetPassword,
    };
  } catch {
    return null;
  }
}
