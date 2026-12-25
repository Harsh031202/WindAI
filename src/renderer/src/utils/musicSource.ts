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

/** The programs that make a desktop music app's sound; undefined for anything else. */
function musicApp(s: MediaSessionItem): string[] | undefined {
  const name = `${s.id} ${s.sourceLabel}`.toLowerCase().replace(/[\s._-]/g, '');
  return MUSIC_APPS.find(([pattern]) => pattern.test(name))?.[1];
}

function isMusicTab(s: MediaSessionItem): boolean {
  return (
    s.sourceType === 'ytmusic' ||
    s.sourceType === 'spotify' ||
    (s.sourceType === 'web' && MUSIC_SITES.test(s.sourceLabel))
  );
}

/** Whether a music service plays this, in its own app or in a browser tab. */
export function isMusicService(s: MediaSessionItem): boolean {
  return s.origin === 'chrome-ext' ? isMusicTab(s) : musicApp(s) !== undefined;
}

/** Programs whose sound the island may breathe with now, or none if no music service is playing. */
export function musicPlayers(sessions: MediaSessionItem[], withYoutube: boolean): string[] {
  const playing = sessions.filter((s) => s.status === 'playing' && !s.isMuted);

  for (const s of playing) {
    if (s.origin === 'chrome-ext') continue;
    const app = musicApp(s);
    if (app) return app;
  }

  const tabs = playing.filter((s) => s.origin === 'chrome-ext');
  const allowed = (s: MediaSessionItem) =>
    isMusicTab(s) || (s.sourceType === 'youtube' && withYoutube);
  // Windows mixes all tabs of a browser into one sound, so one tab that is not music rules it out.
  return tabs.length > 0 && tabs.every(allowed) ? BROWSERS : [];
}

/** The same for the page of one session: none unless the sound is its own. */
export function musicPlayersOn(
  page: MediaSessionItem | null,
  sessions: MediaSessionItem[],
  withYoutube: boolean,
): string[] {
  const players = musicPlayers(sessions, withYoutube);
  const own = page ? musicPlayers([page], withYoutube) : [];
  return own[0] === players[0] ? players : [];
}
