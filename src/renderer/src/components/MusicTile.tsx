import { MusicNotes, Pause, Play, SkipBack, SkipForward } from '@phosphor-icons/react';
import { useMediaStore } from '@renderer/store/mediaStore';
import { useResolvedThumbnail } from '@renderer/utils/softBackdrop';
import type { MediaAction, MediaCommand } from '@shared/types';
import type { BigLook } from './tileList';

const TITLE = 'm-0 truncate text-[13px] font-semibold leading-[17px] tracking-[-0.01em] text-white/95';
const ARTIST = 'm-0 truncate text-[11.5px] font-medium leading-4 text-white/75';

/** What plays, with its buttons. */
export function MusicTile({
  look,
  onCommand,
}: {
  look: BigLook;
  onCommand: (command: MediaCommand) => void;
}) {
  const session = useMediaStore(
    (s) => s.sessions.find((one) => one.id === s.selectedSessionId) ?? s.sessions[0] ?? null,
  );
  const cover = useResolvedThumbnail(session?.thumbnailUrl);
  if (!session) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 text-white/60">
        <MusicNotes size={look === 'l' ? 40 : 28} weight="duotone" aria-hidden="true" />
        <p className="m-0 text-[11.5px] font-medium leading-4">Nothing plays</p>
      </div>
    );
  }

  const playing = session.status === 'playing';
  const button = (action: MediaAction, label: string, Look: typeof Play, off?: boolean) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={off}
      onClick={() => onCommand({ sessionId: session.id, action })}
      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-white enabled:hover:bg-white/[0.14] disabled:cursor-default disabled:opacity-40"
    >
      <Look size={action === 'toggle' ? 22 : 19} weight="fill" aria-hidden="true" />
    </button>
  );
  const toggle = button('toggle', playing ? 'Pause' : 'Play', playing ? Pause : Play);
  const picture = (css: string) => (
    <span className={`relative flex shrink-0 items-center justify-center overflow-hidden bg-white/[0.1] text-white/60 ${css}`}>
      <MusicNotes size={22} weight="duotone" aria-hidden="true" />
      {cover && (
        <img src={cover} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
      )}
    </span>
  );

  if (look === 's') {
    return (
      <div role="group" aria-label={`${session.title}, ${session.artist}`} title={session.title} className="h-full">
        {picture('h-full w-full')}
        <span className="absolute inset-x-0 bottom-0 flex h-16 items-end justify-center bg-gradient-to-t from-black/75 to-transparent pb-1">
          {toggle}
        </span>
      </div>
    );
  }
  const buttons = (
    <div className="flex shrink-0 items-center justify-center gap-2">
      {button('previous', 'Previous', SkipBack, session.canPrev === false)}
      {toggle}
      {button('next', 'Next', SkipForward, session.canNext === false)}
    </div>
  );
  return (
    <div role="group" aria-label="Now playing" className="relative h-full overflow-hidden">
      {/* The cover's own colours, dark enough for white text on any of them. */}
      {cover && (
        <img
          src={cover}
          alt=""
          draggable={false}
          className="absolute -inset-6 h-[calc(100%+48px)] w-[calc(100%+48px)] max-w-none object-cover blur-2xl brightness-[0.5] saturate-150"
        />
      )}
      {look === 'm' ? (
        <div className="relative flex h-full flex-col justify-between px-[11px] pb-1.5 pt-[11px]">
          <div className="flex items-center gap-2.5">
            {picture('h-11 w-11 rounded-[11px]')}
            <div className="min-w-0">
              <p className={TITLE}>{session.title}</p>
              <p className={ARTIST}>{session.artist}</p>
            </div>
          </div>
          {buttons}
        </div>
      ) : (
        <div className="relative flex h-full flex-col items-center px-3.5 pb-2 pt-3.5 text-center long:pb-1.5 long:pt-2.5">
          {picture('h-[104px] w-[104px] rounded-[18px] long:h-[52px] long:w-[52px] long:rounded-[13px]')}
          <p className={`mt-2 w-full long:mt-1 ${TITLE}`}>{session.title}</p>
          <p className={`w-full ${ARTIST}`}>{session.artist}</p>
          <div className="mt-auto">{buttons}</div>
        </div>
      )}
    </div>
  );
}
