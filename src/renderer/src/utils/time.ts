const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});

const FULL_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const SCHEDULED_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

const SCHEDULED_TIME_SECONDS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

export interface ClockParts {
  hhmm: string;
  ss: string;
  ampm: string;
  dateLabel: string;
}

export function formatClockParts(
  nowMs: number,
  options?: { clockFormat?: '24h' | '12h'; showSeconds?: boolean },
): ClockParts {
  const d = new Date(nowMs);
  const rawHours = d.getHours();
  const is12h = options?.clockFormat === '12h';
  const showSeconds = options?.showSeconds !== false;
  const displayHours = is12h ? rawHours % 12 || 12 : rawHours;
  const hh = is12h ? String(displayHours) : String(displayHours).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = showSeconds ? String(d.getSeconds()).padStart(2, '0') : '';
  const ampm = is12h ? (rawHours >= 12 ? 'PM' : 'AM') : '';

  return {
    hhmm: `${hh}:${mm}`,
    ss,
    ampm,
    dateLabel: DATE_FORMATTER.format(d),
  };
}

export function formatCountdown(remindAt: number, nowMs: number): { label: string; overdue: boolean } {
  const diffMs = remindAt - nowMs;
  if (diffMs <= 0) {
    const overdueMin = Math.floor(Math.abs(diffMs) / 60_000);
    if (overdueMin < 1) return { label: 'Due now', overdue: true };
    if (overdueMin < 60) return { label: `-${overdueMin}m`, overdue: true };
    const overdueHr = Math.floor(overdueMin / 60);
    return { label: `-${overdueHr}h`, overdue: true };
  }

  const totalSec = Math.ceil(diffMs / 1000);
  if (totalSec < 60) {
    return { label: `${totalSec}s`, overdue: false };
  }

  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin < 60) {
    return { label: `${totalMin}m`, overdue: false };
  }

  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return {
    label: remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`,
    overdue: false,
  };
}

export function formatRelativeTime(timestamp: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestamp) / 1000));
  if (diffSec < 45) return 'Now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

export function parseCustomTimeToTimestamp(raw: string, nowMs: number): number | null {
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;

  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }

  const target = new Date(nowMs);
  target.setHours(hours, minutes, 0, 0);
  if (target.getTime() <= nowMs) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

export function formatMediaDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatFullDateLabel(nowMs: number): string {
  return FULL_DATE_FORMATTER.format(new Date(nowMs));
}

export function formatScheduledTime(timestamp: number): string {
  const d = new Date(timestamp);
  if (d.getSeconds() > 0) {
    return SCHEDULED_TIME_SECONDS_FORMATTER.format(d);
  }
  return SCHEDULED_TIME_FORMATTER.format(d);
}

export function computeSecondPrecisionTimestamp(
  hours12: number,
  minutes: number,
  seconds: number,
  period: 'AM' | 'PM',
  nowMs: number,
): number {
  let hour24 = hours12 % 12;
  if (period === 'PM') hour24 += 12;
  const target = new Date(nowMs);
  target.setHours(hour24, minutes, seconds, 0);
  if (target.getTime() <= nowMs) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

export function to24HourTimeValue(timestamp: number): string {
  const d = new Date(timestamp);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatElapsedMMSS(startedAt: number, endMs: number): string {
  const totalSec = Math.max(0, Math.floor((endMs - startedAt) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatSpeedBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  return `${formatBytes(bps)}/s`;
}

export function formatEta(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return `${Math.ceil(sec)}s left`;
  const mins = Math.floor(sec / 60);
  const rem = Math.ceil(sec % 60);
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s left` : `${mins}m left`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m left`;
}

