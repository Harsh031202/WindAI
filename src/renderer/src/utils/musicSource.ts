import type { MediaSessionItem } from '@shared/types';

const BROWSERS = ['chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'firefox'];

/** Desktop music apps: how the session names itself, then the programs that make the sound. */
const MUSIC_APPS: Array<[RegExp, string[]]> = [
  [/spotify/, ['spotify']],
  [/ytmusic|youtubemusic/, ['youtubemusic', 'ytmusic']],
  [/applemusic/, ['applemusic', 'amplibraryagent']],
  [/amazonmusic/, ['amazonmusic']],
  [/tidal/, ['tidal', 'tidalplayer']],
  [/deezer/, ['deezer']],
];

// The bridge names other sites after the first part of their address:
// "Music" is music.apple.com or music.amazon.com, "Listen" is listen.tidal.com.
const MUSIC_SITES = /^(soundcloud|music|listen|tidal|deezer|pandora|qobuz|jiosaavn|gaana)$/i;

/** Programs whose sound the island may breathe with now, or none if no music service is playing. */
export function musicPlayers(sessions: MediaSessionItem[], withYoutube: boolean): string[] {
  const playing = sessions.filter((s) => s.status === 'playing' && !s.isMuted);

  for (const s of playing) {
    if (s.origin === 'chrome-ext') continue;
    const name = `${s.id} ${s.sourceLabel}`.toLowerCase().replace(/[\s._-]/g, '');
    const app = MUSIC_APPS.find(([pattern]) => pattern.test(name));
    if (app) return app[1];
  }

  const tabs = playing.filter((s) => s.origin === 'chrome-ext');
  const allowed = (s: MediaSessionItem) =>
    s.sourceType === 'ytmusic' ||
    s.sourceType === 'spotify' ||
    (s.sourceType === 'youtube' && withYoutube) ||
    (s.sourceType === 'web' && MUSIC_SITES.test(s.sourceLabel));
  // Windows mixes all tabs of a browser into one sound, so one tab that is not music rules it out.
  return tabs.length > 0 && tabs.every(allowed) ? BROWSERS : [];
}
