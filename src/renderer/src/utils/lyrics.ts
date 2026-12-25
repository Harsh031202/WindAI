import type { LyricsText, MediaSessionItem } from '@shared/types';

export interface Cue {
  /** Second of the song at which it appears. */
  at: number;
  /** Empty during a break. */
  text: string;
}

export interface Lyrics {
  /** Timed lines, or null when only the words are known. */
  cues: Cue[] | null;
  plain: string;
}

/** Lines come this much early, so the old one is gone and the new one readable when it is sung. */
const LEAD_S = 0.9;
/** A shorter break is not worth its own picture: the line before it stays. */
export const BREAK_S = 4;

/** A line of music notes alone has no words. */
const hasWords = (text: string) => /[^\s♪♫♬♩]/.test(text);

/** About how long a line takes to sing, for the many files that do not say where one ends. */
const singSeconds = (text: string) => 4 + text.length * 0.1;

export function readLyrics({ synced, plain }: LyricsText): Lyrics | null {
  const cues = synced ? readCues(synced) : null;
  // Without timed lines, the words of a file whose times cannot be read are still worth showing.
  const words = (plain ?? synced ?? '').replace(/^(\[[^\]\n]*\])+\s*/gm, '').trim();
  return cues || hasWords(words) ? { cues, plain: words } : null;
}

function readCues(lrc: string): Cue[] | null {
  const lines: Cue[] = [];
  for (const line of lrc.split(/\r?\n/)) {
    const [stamps] = line.match(/^(\s*\[\d+:\d+(?:[.:]\d+)?\])+/) ?? [''];
    // Some files also time each word, as <01:02.30>.
    const text = line.slice(stamps.length).replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').replace(/\s+/g, ' ').trim();
    for (const [, min, sec, part = '0'] of stamps.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
      lines.push({ at: Number(min) * 60 + Number(`${sec}.${part}`), text: hasWords(text) ? text : '' });
    }
  }
  lines.sort((a, b) => a.at - b.at);
  if (!lines.some((line) => line.text)) return null;

  const cues: Cue[] = [{ at: 0, text: '' }];
  lines.forEach(({ at, text }, i) => {
    const next = lines[i + 1]?.at ?? Infinity;
    const last = cues[cues.length - 1];
    if (!text) {
      if (last.text && next - at >= BREAK_S) cues.push({ at, text });
      return;
    }
    const start = Math.max(0, at - LEAD_S);
    if (last.text && start - last.at < 0.05) {
      last.text += ` ${text}`; // two voices at once
    } else {
      cues.push({ at: start, text });
    }
    if (next - at > singSeconds(text) + BREAK_S) cues.push({ at: at + singSeconds(text), text: '' });
  });
  return cues;
}

/** Which cue shows at this second. `current` is kept when the time only wavers around its start. */
export function cueAt(cues: Cue[], second: number, current: number): number {
  let index = 0;
  while (index + 1 < cues.length && cues[index + 1].at <= second) index += 1;
  return index === current - 1 && cues[current].at - second < 0.4 ? current : index;
}

/** How far the song is ahead of the clock, in seconds: song = clock + offset. */
export function songOffset(previous: number | null, session: MediaSessionItem): number {
  const offset = session.positionSec - session.lastUpdatedMs / 1000;
  // Spotify's web player tells whole seconds only, so the song is up to one second further than
  // it says. The furthest report so far is the closest, until a jump or a pause proves it wrong.
  const whole = session.origin === 'chrome-ext' && session.sourceType === 'spotify';
  return whole && previous !== null && previous >= offset && previous < offset + 1 ? previous : offset;
}

/** Type size for a line, so that up to about 180 letters fit the space without being cut. */
export function lyricSize(text: string): 'l' | 'm' | 's' | 'xs' {
  // Chinese, Japanese and Korean letters are twice as wide.
  const width = [...text].reduce((sum, c) => sum + (c >= '\u2e80' ? 2 : 1), 0);
  return width <= 30 ? 'l' : width <= 56 ? 'm' : width <= 96 ? 's' : 'xs';
}
