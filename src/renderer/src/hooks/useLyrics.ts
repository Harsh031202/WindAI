import { useEffect, useRef, useState } from 'react';
import type { MediaSessionItem } from '@shared/types';
import { EXAMPLE_ID, EXAMPLE_LYRICS } from '@renderer/utils/exampleSong';
import { readLyrics, type Lyrics } from '@renderer/utils/lyrics';
import { isMusicService } from '@renderer/utils/musicSource';
import { getLyrics } from '../../tauriBridge';

const CACHE_SIZE = 40;
/** Null is a song without lyrics. */
const cache = new Map<string, Lyrics | null>();

/** Holds the place while the next song's lyrics load, so the cover does not grow and shrink again. */
const LOADING: Lyrics = { cues: null, plain: '' };

function songKey(s: MediaSessionItem): string | null {
  const known = s.title && s.artist && s.artist !== s.sourceLabel && s.durationSec > 0;
  if (!known || s.id === EXAMPLE_ID || s.isLive || s.hasTimeline === false || !isMusicService(s)) return null;
  return JSON.stringify([s.title, s.artist, Math.round(s.durationSec)]);
}

/** The lyrics of the song this session plays, or null to show none. Asks only while `on`. */
export function useLyrics(session: MediaSessionItem | null, on: boolean): Lyrics | null {
  const key = on && session ? songKey(session) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const [, setLoaded] = useState<string | null>(null);
  const shown = useRef<Lyrics | null>(null);

  useEffect(() => {
    if (!key || cache.has(key)) return;
    let live = true;
    // A player changes title, artist and length one after another.
    const timer = setTimeout(() => {
      const [title, artist, duration] = JSON.parse(key) as [string, string, number];
      getLyrics(title, artist, duration).then(
        (found) => {
          if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value as string);
          cache.set(key, found && readLyrics(found));
          if (live) setLoaded(key);
        },
        () => live && setFailed(key), // asked again when the tab opens the next time
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key]);

  const loading = key !== null && !cache.has(key) && failed !== key;
  if (!loading) shown.current = (key && cache.get(key)) || null;
  if (on && session?.id === EXAMPLE_ID && isMusicService(session)) return EXAMPLE_LYRICS;
  return loading && shown.current ? LOADING : shown.current;
}
