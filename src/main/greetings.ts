import { app } from 'electron';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

interface GreetingStateFile {
  lastGreetingIndex?: number;
}

const STATE_FILE_NAME = 'greeting-state.json';

let selectedGreeting: string | null = null;
let greetingServed = false;
let initialized = false;

function resolveGreetingsPath(): string | null {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, 'greetings.txt'),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'greetings.txt'),
      ]
    : [
        path.join(app.getAppPath(), 'resources', 'greetings.txt'),
        path.join(__dirname, '../../resources/greetings.txt'),
      ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function getStateFilePath(): string {
  return path.join(app.getPath('userData'), STATE_FILE_NAME);
}

function readLastGreetingIndex(): number {
  try {
    const raw = readFileSync(getStateFilePath(), 'utf-8');
    const parsed = JSON.parse(raw) as GreetingStateFile;
    if (typeof parsed.lastGreetingIndex === 'number' && Number.isInteger(parsed.lastGreetingIndex)) {
      return parsed.lastGreetingIndex;
    }
  } catch {
    // First launch or missing/invalid state file
  }
  return -1;
}

function saveLastGreetingIndex(index: number): void {
  try {
    const filePath = getStateFilePath();
    mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({ lastGreetingIndex: index }), 'utf-8');
    renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal; greeting will still display normally
  }
}

export function initStartupGreeting(): void {
  if (initialized) return;
  initialized = true;
  greetingServed = false;

  const filePath = resolveGreetingsPath();
  if (!filePath) {
    console.warn('Startup greetings file (resources/greetings.txt) not found.');
    selectedGreeting = null;
    return;
  }

  let lines: string[];
  try {
    const raw = readFileSync(filePath, 'utf-8');
    lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      // This build has no user name to fill in.
      .filter((line) => line.length > 0 && !line.includes('{name}'));
  } catch (err) {
    console.warn('Failed to read startup greetings file:', err);
    selectedGreeting = null;
    return;
  }

  if (lines.length === 0) {
    selectedGreeting = null;
    return;
  }

  const lastIndex = readLastGreetingIndex();
  let nextIndex = 0;

  if (lines.length > 1) {
    nextIndex = randomInt(lines.length);
    if (nextIndex === lastIndex) {
      nextIndex = (nextIndex + 1 + randomInt(lines.length - 1)) % lines.length;
    }
  }

  saveLastGreetingIndex(nextIndex);
  selectedGreeting = lines[nextIndex];
}

export function consumeStartupGreeting(): string | null {
  if (!initialized) {
    initStartupGreeting();
  }
  if (greetingServed) {
    return null;
  }
  greetingServed = true;
  return selectedGreeting;
}
