import { memo, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { useMediaStore } from '@renderer/store/mediaStore';
import { formatMediaDuration } from '@renderer/utils/time';
import type { MediaCommand, MediaSessionItem } from '@shared/types';

interface MediaProgressBarProps {
  session: MediaSessionItem;
  sliderId: string;
  isSelected: boolean;
  onCommand: (command: MediaCommand) => void;
}

export const MediaProgressBar = memo(function MediaProgressBar({
  session,
  sliderId,
  isSelected,
  onCommand,
}: MediaProgressBarProps) {
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isHoveringTrack, setIsHoveringTrack] = useState(false);

  const isPlaying = session.status === 'playing';

  useEffect(() => {
    setScrubSec(null);
    setIsDragging(false);
  }, [session.id]);

  // Isolated 1 Hz ticker — ONLY re-renders MediaProgressBar, never Play/Pause or background blur.
  useEffect(() => {
    if (!isPlaying || !isSelected) return;
    setTickNow(Date.now());
    const timer = setInterval(() => setTickNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isPlaying, isSelected, session.lastUpdatedMs]);

  const isLive = Boolean(session.isLive);
  const rawElapsed =
    isPlaying && session.lastUpdatedMs > 0
      ? Math.max(0, (tickNow - session.lastUpdatedMs) / 1000)
      : 0;
  const baseEdge = isLive
    ? Math.max(session.liveEdgeSec ?? 0, session.durationSec)
    : Math.max(0, session.durationSec);
  const isAtLiveEdge = isLive && Boolean(session.isAtLiveEdge);
  const duration = isLive
    ? isPlaying && isAtLiveEdge
      ? baseEdge + rawElapsed
      : baseEdge
    : baseEdge;
  const interpolatedPos =
    isPlaying && session.lastUpdatedMs > 0
      ? session.positionSec + rawElapsed
      : session.positionSec;

  const livePos =
    duration > 0
      ? Math.min(duration, Math.max(0, interpolatedPos))
      : Math.max(0, interpolatedPos);
  const isScrubbing = isSelected && scrubSec !== null;
  const displayPos = isScrubbing ? scrubSec : livePos;
  const remainingSec = duration > 0 ? Math.max(0, duration - displayPos) : 0;
  const showFullLiveBar = isLive && isAtLiveEdge && !isScrubbing;
  const progressPct = showFullLiveBar
    ? 100
    : duration > 0
      ? Math.min(100, Math.max(0, (displayPos / duration) * 100))
      : 0;
  const canSeek = session.canSeek !== false && duration > 0;
  if (session.hasTimeline === false) {
    return null;
  }

  const commitSeek = (target: number) => {
    setIsDragging(false);
    setScrubSec(null);
    useMediaStore.getState().applyOptimisticSeek(session.id, target);
    onCommand({
      sessionId: session.id,
      action: 'seek',
      seekSec: target,
    });
  };

  return (
    <div className="flex items-center gap-2.5">
      <span className="tabular-nums-tight min-w-[44px] shrink-0 text-left text-[11px] font-medium text-white/80 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
        {isLive
          ? formatMediaDuration(displayPos)
          : duration > 0
            ? formatMediaDuration(displayPos)
            : session.statusNote
              ? '--:--'
              : isPlaying
                ? 'Live'
                : '0:00'}
      </span>

      <div
        data-scrubber="true"
        onMouseEnter={() => setIsHoveringTrack(true)}
        onMouseLeave={() => setIsHoveringTrack(false)}
        className="relative flex h-5 flex-1 items-center"
      >
        <label htmlFor={`${sliderId}-${session.id}`} className="visually-hidden">
          Playback position
        </label>
        <input
          id={`${sliderId}-${session.id}`}
          type="range"
          min={0}
          max={Math.max(1, Math.floor(duration))}
          step={1}
          tabIndex={isSelected ? 0 : -1}
          disabled={!canSeek}
          value={canSeek ? Math.round(displayPos) : 0}
          aria-valuetext={
            isLive && isAtLiveEdge
              ? `Live at ${formatMediaDuration(displayPos)}`
              : canSeek
                ? `${formatMediaDuration(displayPos)} of ${formatMediaDuration(duration)}`
                : (session.statusNote ?? 'Live playback')
          }
          onPointerDown={() => {
            if (canSeek) setIsDragging(true);
          }}
          onChange={(e) => {
            if (!canSeek) return;
            const nextVal = Number(e.target.value);
            if (isDragging) {
              setScrubSec(nextVal);
            } else {
              useMediaStore.getState().applyOptimisticSeek(session.id, nextVal);
              onCommand({
                sessionId: session.id,
                action: 'seek',
                seekSec: nextVal,
              });
            }
          }}
          onPointerUp={(e) => {
            if (isDragging && canSeek) {
              commitSeek(Number((e.currentTarget as HTMLInputElement).value));
            }
          }}
          onPointerCancel={() => {
            setIsDragging(false);
            setScrubSec(null);
          }}
          onKeyUp={(e) => {
            if (
              canSeek &&
              (e.key === 'ArrowLeft' ||
                e.key === 'ArrowRight' ||
                e.key === 'Home' ||
                e.key === 'End')
            ) {
              commitSeek(Number((e.currentTarget as HTMLInputElement).value));
            }
          }}
          className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
        />
        <div
          className={`w-full overflow-hidden rounded-full bg-white/25 transition-[height] duration-150 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-[#0A84FF] peer-focus-visible:outline-offset-2 ${
            canSeek && (isHoveringTrack || isDragging) ? 'h-[7px]' : 'h-[5px]'
          }`}
        >
          <div
            className={`h-full rounded-full ${showFullLiveBar ? 'bg-[#FF453A]' : 'bg-white'}`}
            style={{
              width: `${
                showFullLiveBar
                  ? 100
                  : canSeek
                    ? progressPct
                    : session.statusNote
                      ? 0
                      : isPlaying
                        ? 100
                        : 0
              }%`,
            }}
          />
        </div>
      </div>

      {isLive ? (
        <motion.button
          type="button"
          tabIndex={isSelected ? 0 : -1}
          whileTap={{ scale: 0.92 }}
          transition={ISLAND_SPRING}
          onClick={() => {
            setIsDragging(false);
            setScrubSec(null);
            useMediaStore.getState().applyOptimisticJumpToLive(session.id);
            onCommand({ sessionId: session.id, action: 'jump-to-live' });
          }}
          aria-label={isAtLiveEdge ? 'Playing live' : 'Jump to live edge'}
          title={isAtLiveEdge ? 'Synced to Live' : 'Jump to Live'}
          className={`inline-flex min-w-[44px] shrink-0 cursor-pointer items-center justify-end gap-1.5 rounded-full border-0 px-1.5 py-0.5 text-[11.5px] font-semibold leading-none transition-colors drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)] ${
            isAtLiveEdge
              ? 'bg-transparent text-white/95'
              : 'bg-transparent text-white/55 hover:bg-white/[0.08] hover:text-white/95'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-[6px] w-[6px] shrink-0 rounded-full ${
              isAtLiveEdge ? 'bg-[#FF453A]' : 'bg-white/35'
            }`}
          />
          <span>Live</span>
        </motion.button>
      ) : (
        <span className="tabular-nums-tight min-w-[44px] shrink-0 text-right text-[11px] font-medium text-white/80 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
          {duration > 0 ? `-${formatMediaDuration(remainingSec)}` : '--:--'}
        </span>
      )}
    </div>
  );
});
