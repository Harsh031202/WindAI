import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { MediaSessionItem } from '@shared/types';
import { BREAK_S, cueAt, lyricSize, songOffset, type Cue, type Lyrics } from '@renderer/utils/lyrics';

interface LyricsViewProps {
  lyrics: Lyrics;
  session: MediaSessionItem;
  accentColor: string;
}

export function LyricsView({ lyrics, session, accentColor }: LyricsViewProps) {
  return (
    <div
      className="lyrics"
      data-paused={session.status !== 'playing' || undefined}
      style={{ '--accent': accentColor } as CSSProperties}
    >
      {lyrics.cues ? (
        <TimedLines cues={lyrics.cues} session={session} />
      ) : (
        lyrics.plain && (
          <div
            key={lyrics.plain}
            className="lyrics-words"
            tabIndex={0}
            role="region"
            aria-label="Lyrics"
            // The wheel switches players everywhere else in this tab.
            onWheel={(e) => e.stopPropagation()}
          >
            {lyrics.plain}
          </div>
        )
      )}
    </div>
  );
}

interface Place {
  cues: Cue[];
  index: number;
  /** Counts the changes: coming back to a line has to bring it in anew. */
  turn: number;
  /** The line on its way out, or -1. */
  leaving: number;
  /** Second of the song when this was worked out. */
  second: number;
}

function TimedLines({ cues, session }: { cues: Cue[]; session: MediaSessionItem }) {
  const offset = useRef<number | null>(null);
  const [place, setPlace] = useState<Place>({ cues, turn: 0, index: -1, leaving: -1, second: 0 });

  // Sleeps until the next line is due. Every report of the player, about one a second, sets it right.
  useEffect(() => {
    const playing = session.status === 'playing';
    offset.current = playing ? songOffset(offset.current, session) : null;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const second =
        offset.current === null ? session.positionSec : Date.now() / 1000 + offset.current;
      setPlace((was) => {
        const fresh = was.cues !== cues;
        const index = cueAt(cues, second, fresh ? -1 : was.index);
        if (!fresh && index === was.index) return { ...was, second };
        return { cues, turn: was.turn + 1, index, leaving: fresh ? -1 : was.index, second };
      });
      const next = cues.find((cue) => cue.at > second);
      if (playing && next) timer = setTimeout(update, (next.at - second) * 1000 + 5);
    };
    update();
    return () => clearTimeout(timer);
  }, [cues, session]);

  // For one frame after a song change the place is still that of the song before.
  if (place.cues !== cues || place.index < 0) return null;
  const { turn, index, leaving, second } = place;
  // The slow fade needs a line of about three seconds; quicker lines fade quicker, to be readable.
  const pace = Math.min(1, ((cues[index + 1]?.at ?? Infinity) - cues[index].at) / 3);
  return [leaving, index].map(
    (i, now) =>
      i >= 0 && (
        <div
          key={turn + now}
          className="lyrics-slot"
          aria-hidden={!now}
          data-leaving={!now || undefined}
          style={{ '--pace': pace } as CSSProperties}
        >
          {cues[i].text ? (
            <p dir="auto" data-size={lyricSize(cues[i].text)} className="lyrics-line">
              {cues[i].text}
            </p>
          ) : (
            cues[i + 1] &&
            cues[i + 1].at - cues[i].at >= BREAK_S && (
              <BreakDots seconds={cues[i + 1].at - cues[i].at} passed={second - cues[i].at} />
            )
          )}
        </div>
      ),
  );
}

/** Three dots that fill one after another until the singing goes on. */
function BreakDots({ seconds, passed }: { seconds: number; passed: number }) {
  // A jump inside the break moves its start, and new keys set the dots right.
  const start = Math.round((Date.now() / 1000 - passed) * 2);
  return (
    <span className="lyrics-dots" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={`${start} ${i}`}
          style={{ animationDuration: `${seconds / 3}s`, animationDelay: `${(i * seconds) / 3 - passed}s` }}
        />
      ))}
    </span>
  );
}
