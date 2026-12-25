import type { FoundFile } from '../../../shared/types.ts';

const DAY = 86_400_000;

/** "today", "yesterday", the day of the week, then the date. */
export function whenChanged(ms: number, now: number): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(ms)) / DAY);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  const date = new Date(ms);
  if (days > 1 && days < 7) return date.toLocaleDateString('en', { weekday: 'long' });
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year });
}

/** The folder it is in, without the way there. */
export function lastFolder({ folder }: Pick<FoundFile, 'folder'>): string {
  return folder.split('\\').filter(Boolean).pop() ?? 'Your folder';
}

/** The name cut into pieces, with every second one being what was typed. */
export function markMatches(name: string, query: string): string[] {
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length) // or "in" would win over "invoice"
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return words.length ? name.split(new RegExp(`(${words.join('|')})`, 'gi')) : [name];
}

export function isVideo(name: string): boolean {
  return /\.(mp4|mkv|mov|avi|webm|wmv|m4v)$/i.test(name);
}
