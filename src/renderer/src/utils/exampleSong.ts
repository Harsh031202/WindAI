import type { MediaSessionItem } from '@shared/types';
import type { Lyrics } from './lyrics.ts';

/** A silent song or video for the Media tab, so music settings can be seen while nothing plays. */
export const EXAMPLE_ID = 'example';

const COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><defs>' +
    '<linearGradient id="a" x2="0" y2="1"><stop stop-color="#3a1c8c"/><stop offset=".55" stop-color="#d63a86"/><stop offset="1" stop-color="#ff9a4d"/></linearGradient>' +
    '<linearGradient id="b" x2="0" y2="1"><stop stop-color="#ffe3a1"/><stop offset="1" stop-color="#ff7a59"/></linearGradient></defs>' +
    '<path fill="url(#a)" d="M0 0h320v320H0z"/><circle cx="160" cy="168" r="72" fill="url(#b)"/>' +
    '<path fill="#5b1f86" d="M0 222q80-44 160-8t160-14v120H0z"/><path fill="#2c1159" d="M0 262q90-34 170-4t150-12v74H0z"/></svg>',
)}`;

export function exampleSession(kind: 'song' | 'video'): MediaSessionItem {
  return {
    id: EXAMPLE_ID,
    origin: 'chrome-ext',
    sourceType: kind === 'song' ? 'ytmusic' : 'youtube',
    sourceLabel: 'Example',
    title: kind === 'song' ? 'Example song' : 'Example YouTube video',
    artist: 'WindAI',
    status: 'playing',
    positionSec: 0,
    durationSec: 240,
    lastUpdatedMs: Date.now(),
    thumbnailUrl: COVER,
  };
}

const LINES = [
  'This is how lyrics look',
  'One line at a time',
  'Right when it is sung',
  'Your own songs bring their own words',
];
export const EXAMPLE_LYRICS: Lyrics = {
  cues: Array.from({ length: 66 }, (_, i) => ({ at: i * 3.6, text: LINES[i % LINES.length] })),
  plain: '',
};

/** 0..1 like the levels of real music: 105 beats a minute, every second one softer. */
export function exampleBeat(seconds: number): number {
  const beat = (seconds * 105) / 60;
  return (Math.floor(beat) % 2 ? 0.7 : 1) * Math.exp(-(beat % 1) * 5);
}
