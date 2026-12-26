import type { AppSettings, Graphics, MediaSessionItem } from '@shared/types';
import { same } from '../settings/draft.ts';
import { musicPlayers } from './musicSource.ts';

/** The settings the island shows before they are saved. All others wait for Save. */
const LOOKS = [
  'islandSize',
  'islandShape',
  'qualityPreset',
  'customGraphics',
  'bigTile',
  'temperatureUnit',
  'weatherCity',
  'musicEffect',
  'showLyrics',
  'breatheWithYoutube',
  'glimpseDurationPreset',
  'clockFormat',
  'showClockSeconds',
  'hoverPeekEnabled',
] as const satisfies ReadonlyArray<keyof AppSettings>;
export type Look = (typeof LOOKS)[number];

/** What the open island turns to for a change: one of two tabs or a pop-up. */
export type Scene = 'control' | 'media' | 'popup';

export function changedLooks(from: AppSettings, to: AppSettings): Look[] {
  return LOOKS.filter((key) => !same(from[key], to[key]));
}

/** `settings` with the looks of `other`. */
export function withLooks(settings: AppSettings, other: AppSettings): AppSettings {
  return { ...settings, ...Object.fromEntries(LOOKS.map((key) => [key, other[key]])) };
}

const ofMusic = (key: string) => key === 'mediaArt' || key.startsWith('thump');

/** Null when every view shows it. */
export function sceneFor(from: AppSettings, to: AppSettings): Scene | null {
  const looks = new Set<Look>(changedLooks(from, to));
  const has = (...keys: Look[]) => keys.some((key) => looks.has(key));
  const graphics = (Object.keys(to.customGraphics) as Array<keyof Graphics>).filter(
    (key) => from.customGraphics[key] !== to.customGraphics[key],
  );
  if (has('bigTile', 'temperatureUnit', 'weatherCity')) return 'control';
  if (has('islandSize', 'islandShape', 'qualityPreset') || !graphics.every(ofMusic)) return null;
  if (graphics.length > 0 || has('musicEffect', 'showLyrics', 'breatheWithYoutube')) {
    return 'media';
  }
  return has('glimpseDurationPreset') ? 'popup' : null;
}

/** The example that shows a changed music setting, or null when what really plays shows it. */
export function exampleFor(
  looks: Look[],
  sessions: MediaSessionItem[],
  withYoutube: boolean,
): 'song' | 'video' | null {
  if (looks.includes('showLyrics')) return 'song'; // not every real song has lyrics
  const moves = (youtube: boolean) => musicPlayers(sessions, youtube).length > 0;
  if (looks.includes('breatheWithYoutube')) return moves(true) && !moves(false) ? null : 'video';
  return moves(withYoutube) ? null : 'song';
}

/** What fades out and back in around the change: the whole island, or only what is inside it. */
export function fadeFor(looks: Look[]): 'island' | 'content' | null {
  if (looks.includes('qualityPreset') || looks.includes('customGraphics')) return 'island';
  const inside: Look[] = ['islandShape', 'temperatureUnit', 'showLyrics', 'clockFormat', 'showClockSeconds'];
  return looks.some((key) => inside.includes(key)) ? 'content' : null; // the others move by themselves
}

/** Shrinks what would not fit beside the settings on a small screen, so it never covers them. */
export function fitBeside(screenWidth: number, { islandShape, islandSize }: AppSettings): number {
  const width = ((islandShape === 'length' ? 664 : 432) * islandSize) / 100;
  const room = screenWidth - 8 - 640 - 16; // the settings (window_physics.rs) and a little air
  return Math.min(1, Math.max(0.5, room / width));
}
