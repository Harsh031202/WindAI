import { useEffect, useId, useRef, useState, type WheelEvent } from 'react';
import {
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  FastForward,
  Heart,
  Pause,
  Play,
  Rewind,
  SpeakerSimpleSlash,
  Waveform,
} from '@phosphor-icons/react';
import { AnimatePresence, motion, type PanInfo } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { useLyrics } from '@renderer/hooks/useLyrics';
import { useMediaStore } from '@renderer/store/mediaStore';
import type { MediaCommand, MediaSessionItem } from '@shared/types';
import { useResolvedThumbnail } from '@renderer/utils/softBackdrop';
import { AudioWaveform } from './AudioWaveform';
import { LyricsView } from './LyricsView';
import { MediaProgressBar } from './MediaProgressBar';

interface MediaPanelProps {
  now: number;
  isActive?: boolean;
  backdropUrl: string | null;
  orbitalEdgeUrl: string | null;
  accentColor: string;
  /** Sharp cover beside the title instead of the blurred full-panel artwork. */
  coverCard: boolean;
  showLyrics: boolean;
  bridgeConnected: boolean;
  chromeMediaCount: number;
  onCommand: (command: MediaCommand) => void;
}

const TRACK_SPRING = {
  type: 'spring' as const,
  stiffness: 440,
  damping: 34,
};

function MediaCover({ thumbnailUrl, small }: { thumbnailUrl: string; small: boolean }) {
  const src = useResolvedThumbnail(thumbnailUrl);
  const [wide, setWide] = useState(() => thumbnailUrl.includes('ytimg.com'));
  return (
    <div
      className={`media-cover relative flex shrink-0 items-center justify-center overflow-hidden bg-white/[0.08] ${
        small ? 'h-9 rounded-[9px]' : 'h-[104px] rounded-[14px]'
      } ${wide ? 'aspect-video long:h-[100px]' : 'aspect-square long:h-[124px]'} long:row-span-3 long:self-center long:rounded-[16px]`}
    >
      <Waveform size={26} weight="duotone" className="text-white/55" aria-hidden="true" />
      {src && (
        <img
          src={src}
          alt=""
          draggable={false}
          // YouTube sends 16:9 frames padded to 4:3 with black bars; the wide box crops them off.
          onLoad={(e) => setWide(e.currentTarget.naturalWidth > e.currentTarget.naturalHeight * 1.2)}
          onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
          key={src}
          className="absolute inset-0 h-full w-full object-cover select-none"
        />
      )}
      <div
        aria-hidden="true"
        className="absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)]"
      />
    </div>
  );
}

export function MediaPanel({
  now: _now,
  isActive = true,
  backdropUrl,
  orbitalEdgeUrl,
  accentColor,
  coverCard,
  showLyrics,
  bridgeConnected,
  chromeMediaCount,
  onCommand,
}: MediaPanelProps) {
  const sliderId = useId();
  const {
    sessions,
    selectedSessionId,
    pendingFallbackSession,
    activePlayingCount,
    selectSession,
    stepSession,
    cycleNext,
  } = useMediaStore();

  const rawIndex = sessions.findIndex((s) => s.id === selectedSessionId);
  const effectiveSessions: MediaSessionItem[] =
    rawIndex >= 0
      ? sessions
      : pendingFallbackSession && pendingFallbackSession.id === selectedSessionId
        ? [pendingFallbackSession, ...sessions.filter((s) => s.id !== pendingFallbackSession.id)]
        : sessions;
  const activeIndex = rawIndex >= 0 ? rawIndex : 0;
  const activeSession: MediaSessionItem | null = effectiveSessions[activeIndex] ?? null;
  const isActivePlaying = isActive && Boolean(activeSession && activeSession.status === 'playing');

  const lyrics = useLyrics(activeSession, isActive && showLyrics);

  const [heartPopMap, setHeartPopMap] = useState<Record<string, number>>({});

  const lastWheelAtRef = useRef(0);
  const panIgnoredRef = useRef(false);

  useEffect(() => {
    if (sessions.length <= 1) return;
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const focused = document.activeElement as HTMLElement | null;
      if (
        focused &&
        (focused.tagName === 'INPUT' ||
          focused.tagName === 'TEXTAREA' ||
          focused.getAttribute('role') === 'tab')
      ) {
        return;
      }
      e.preventDefault();
      stepSession(e.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sessions.length, stepSession]);

  if (!activeSession) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 rounded-[20px] bg-[#0E0E11] py-6 text-center">
        <Waveform size={26} weight="duotone" className="text-white/32" aria-hidden="true" />
        <p className="m-0 text-[12px] font-medium text-white/32">No Media Playing</p>
        <p className="tabular-nums-tight m-0 text-[10.5px] text-white/25">
          {bridgeConnected
            ? `Chrome Bridge: ${chromeMediaCount} ${chromeMediaCount === 1 ? 'tab' : 'tabs'}`
            : 'Chrome Bridge: Offline'}
        </p>
      </div>
    );
  }

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (sessions.length <= 1) return;
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(delta) < 12) return;
    const ts = Date.now();
    if (ts - lastWheelAtRef.current < 220) return;
    lastWheelAtRef.current = ts;
    stepSession(delta > 0 ? 1 : -1);
  };

  const handlePanStart = (event: PointerEvent | MouseEvent | TouchEvent) => {
    const target = event.target as HTMLElement | null;
    panIgnoredRef.current = Boolean(target?.closest('[data-scrubber="true"]'));
  };

  const handlePanEnd = (_event: PointerEvent | MouseEvent | TouchEvent, info: PanInfo) => {
    if (panIgnoredRef.current) {
      panIgnoredRef.current = false;
      return;
    }
    if (sessions.length <= 1) return;
    if (info.offset.x <= -40) {
      stepSession(1);
    } else if (info.offset.x >= 40) {
      stepSession(-1);
    }
  };

  return (
    <motion.div
      onWheel={handleWheel}
      onPanStart={handlePanStart}
      onPanEnd={handlePanEnd}
      style={{ touchAction: 'pan-y' }}
      className={`group relative flex h-full flex-col overflow-hidden rounded-[20px] ${
        backdropUrl ? 'bg-[#000000]' : 'bg-[#0E0E11]'
      }`}
    >
      {/* Static pre-blurred readability backdrop */}
      <div className="media-inset pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]">
        <AnimatePresence initial={false}>
          {backdropUrl && (
            <motion.img
              key={backdropUrl}
              src={backdropUrl}
              alt=""
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25, ease: 'easeOut' }}
              className="absolute inset-0 h-full w-full object-cover will-change-[opacity]"
            />
          )}
        </AnimatePresence>

        {/* Uniform subtle readability wash (no heavy top/bottom black slabs) */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{ background: 'rgba(6, 6, 8, 0.34)' }}
        />
      </div>

      {/* Uniform 24px 4-edge pixel-masked square orbital & undulating blur (0% live CSS blur) */}
      <div
        aria-hidden="true"
        className="media-inset orbital-edge-mask pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]"
        style={{ opacity: isActivePlaying ? 0.48 : 0 }}
      >
        <div
          className="orbital-square orbital-layer-rotate"
          style={{ animationPlayState: isActivePlaying ? 'running' : 'paused' }}
        >
          <div
            className="orbital-layer-undulate h-full w-full"
            style={{ animationPlayState: isActivePlaying ? 'running' : 'paused' }}
          >
            {orbitalEdgeUrl ? (
              <img
                src={orbitalEdgeUrl}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <div
                className="h-full w-full"
                style={{
                  background:
                    'radial-gradient(ellipse 64% 54% at 32% 30%, rgba(0,0,0,0.88) 0%, transparent 70%), radial-gradient(ellipse 60% 52% at 72% 70%, rgba(0,0,0,0.82) 0%, transparent 70%)',
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Uniform thin 4-edge dark feather (borderless) */}
      <div
        aria-hidden="true"
        className="media-inset pointer-events-none absolute inset-0 z-20 rounded-[20px]"
        style={{ boxShadow: 'inset 0 0 14px 3px rgba(0, 0, 0, 0.72)' }}
      />

      {/* Top-Left One-Tap Solo Button (Only when 2+ sources are actively playing) */}
      <AnimatePresence initial={false}>
        {activePlayingCount >= 2 && (
          <motion.button
            key="solo-btn"
            type="button"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            whileTap={{ scale: 0.92 }}
            transition={ISLAND_SPRING}
            onClick={() =>
              onCommand({ action: 'pauseOthers', keepSessionId: activeSession.id })
            }
            aria-label="Pause all other playing media sources"
            title="Pause background players"
            className={`absolute top-3 ${coverCard || lyrics ? 'right-14' : 'left-4'} long:top-auto long:right-[68px] long:bottom-1.5 long:left-auto z-20 inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/12 px-2 py-0.5 text-[11px] font-medium text-white/95 transition-colors hover:bg-white/20`}
          >
            <SpeakerSimpleSlash size={12} weight="fill" aria-hidden="true" />
            <span>Solo</span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* Top-Right Equalizer */}
      <div className="pointer-events-none absolute top-3.5 right-4 z-20 long:hidden">
        <AudioWaveform
          bars={5}
          playing={isActivePlaying}
          color={accentColor}
          size="md"
        />
      </div>

      {/* Hover Horizontal Scroll Chevrons when multiple sources are active */}
      {sessions.length > 1 && activeIndex > 0 && (
        <button
          type="button"
          onClick={() => stepSession(-1)}
          aria-label="Scroll to previous media player"
          className="absolute top-[50px] left-2 long:top-[60px] long:left-0 z-20 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/45 text-white/80 opacity-0 transition-opacity hover:bg-black/70 hover:text-white/95 focus-visible:opacity-100 group-hover:opacity-100"
        >
          <CaretLeft size={13} weight="fill" aria-hidden="true" />
        </button>
      )}
      {sessions.length > 1 && activeIndex < sessions.length - 1 && (
        <button
          type="button"
          onClick={() => stepSession(1)}
          aria-label="Scroll to next media player"
          className="absolute top-[50px] right-2 long:top-[60px] long:right-0 z-20 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/45 text-white/80 opacity-0 transition-opacity hover:bg-black/70 hover:text-white/95 focus-visible:opacity-100 group-hover:opacity-100"
        >
          <CaretRight size={13} weight="fill" aria-hidden="true" />
        </button>
      )}

      {/* Horizontal Sliding Carousel Track */}
      <div className="relative z-10 min-h-0 flex-1 overflow-hidden">
        <motion.div
          animate={{ x: `${-activeIndex * 100}%` }}
          transition={TRACK_SPRING}
          className="flex h-full w-full will-change-transform"
        >
          {effectiveSessions.map((session, slideIdx) => {
            const isSelected = session.id === activeSession.id;
            const isPlaying = session.status === 'playing';
            const coverUrl = coverCard ? session.thumbnailUrl : null;
            const words = isSelected ? lyrics : null;

            return (
              <div
                key={session.id}
                aria-hidden={!isSelected}
                className="flex h-full w-full shrink-0 flex-col justify-between px-5 pt-4 pb-2 long:grid long:grid-cols-[auto_minmax(0,1fr)_148px] long:grid-rows-[auto_minmax(0,1fr)_auto] long:gap-x-5 long:px-2.5 long:pt-2.5 long:pb-2.5 long:pr-6"
              >
                {/* Metadata Block: beside the cover, or centered without one. Lyrics take its lower part. */}
                <div className={coverUrl || words ? 'relative h-[104px] shrink-0 long:contents' : 'long:col-start-2 long:row-span-2 long:self-center'}>
                  <div
                    className={
                      coverUrl
                        ? `flex items-center long:contents ${words ? 'gap-[11px] pr-8' : 'gap-4'}`
                        : `mx-auto pt-0.5 text-center ${words ? 'long:col-start-2 long:mx-0 long:max-w-full long:pt-0 long:text-left' : ''} ${
                            activePlayingCount >= 2 ? 'max-w-[64%]' : 'max-w-[78%]'
                          }`
                    }
                  >
                    {coverUrl && <MediaCover thumbnailUrl={coverUrl} small={words !== null} />}
                    {!backdropUrl && session.hasTimeline === false && session.appIconDataUrl && (
                      <img
                        src={session.appIconDataUrl}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        className="mx-auto mb-2 h-[46px] w-[46px] rounded-[12px] object-contain select-none"
                      />
                    )}
                    <div className="min-w-0 long:col-start-2">
                      <p className={`m-0 ${coverUrl && !words ? 'line-clamp-2' : 'truncate'} ${words ? 'text-[13.5px] long:text-[15px]' : 'text-[15px]'} font-semibold leading-tight tracking-[-0.02em] text-white/95 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]`}>
                        {session.title || session.sourceLabel}
                      </p>
                      <p className={`m-0 mt-0.5 truncate ${words ? 'text-[12px]' : 'text-[12.5px]'} font-medium leading-tight text-white/85 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]`}>
                        {session.artist || session.sourceLabel}
                        {session.statusNote ? ` · ${session.statusNote}` : ''}
                      </p>
                    </div>
                  </div>
                  {words && <LyricsView lyrics={words} session={session} accentColor={accentColor} />}
                </div>

                {/* Middle Row: Isolated 1 Hz Memoized Scrubber */}
                <div className="contents long:col-start-2 long:row-start-3 long:block">
                  <MediaProgressBar
                    session={session}
                    sliderId={sliderId}
                    isSelected={isSelected}
                    onCommand={onCommand}
                  />
                </div>

                {/* Bottom Row: Optional Heart + Transport Controls + Clickable Per-Card Source Pill */}
                <div className="grid grid-cols-[1fr_auto_1fr] items-center long:col-start-3 long:row-span-3 long:row-start-1 long:grid-cols-[auto_minmax(0,1fr)] long:grid-rows-[32px_1fr]">
                  <div className="flex justify-start">
                    {session.canLike ? (
                      (() => {
                        const isLiked = Boolean(session.isLiked);
                        const popNonce = heartPopMap[session.id] ?? 0;
                        return (
                          <motion.button
                            type="button"
                            tabIndex={isSelected ? 0 : -1}
                            whileTap={{ scale: 0.86 }}
                            transition={ISLAND_SPRING}
                            onClick={() => {
                              const willLike = !isLiked;
                              if (willLike) {
                                setHeartPopMap((prev) => ({
                                  ...prev,
                                  [session.id]: (prev[session.id] ?? 0) + 1,
                                }));
                              }
                              useMediaStore.getState().applyOptimisticToggleLike(session.id);
                              onCommand({ sessionId: session.id, action: 'toggle-like' });
                            }}
                            aria-label={isLiked ? 'Unlike' : 'Like'}
                            aria-pressed={isLiked}
                            title={isLiked ? 'Remove Like' : 'Like'}
                            className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent transition-colors hover:bg-white/[0.1] drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]"
                          >
                            {popNonce > 0 && isLiked && (
                              <motion.span
                                key={`glow-${popNonce}`}
                                aria-hidden="true"
                                initial={{ opacity: 0.65, scale: 0.65 }}
                                animate={{ opacity: 0, scale: 1.65 }}
                                transition={{ duration: 0.42, ease: 'easeOut' }}
                                className="pointer-events-none absolute inset-0 rounded-full bg-[#FF2D55]/35"
                              />
                            )}
                            <motion.span
                              key={`heart-${isLiked ? popNonce : 0}`}
                              animate={
                                isLiked && popNonce > 0
                                  ? { scale: [1, 1.32, 0.94, 1] }
                                  : { scale: 1 }
                              }
                              transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
                              className="relative flex items-center justify-center"
                            >
                              <Heart
                                size={18}
                                weight={isLiked ? 'fill' : 'regular'}
                                className={
                                  isLiked
                                    ? 'text-[#FF2D55]'
                                    : 'text-white/55 transition-colors hover:text-white/90'
                                }
                                aria-hidden="true"
                              />
                            </motion.span>
                          </motion.button>
                        );
                      })()
                    ) : null}
                  </div>

                  <div className="flex items-center justify-center gap-4 long:col-span-2 long:row-start-2 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
                    <motion.button
                      type="button"
                      tabIndex={isSelected ? 0 : -1}
                      disabled={session.canPrev === false}
                      whileTap={
                        session.isShortForm ? { y: -2.5, scale: 0.9 } : { scale: 0.88 }
                      }
                      transition={ISLAND_SPRING}
                      onClick={() => onCommand({ sessionId: session.id, action: 'previous' })}
                      aria-label={session.isShortForm ? 'Previous Short/Reel' : 'Previous track'}
                      title={session.isShortForm ? 'Previous Short/Reel' : 'Previous'}
                      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/95 transition-colors hover:bg-white/[0.1] disabled:cursor-default disabled:opacity-35"
                    >
                      {session.isShortForm ? (
                        <CaretUp size={20} weight="bold" aria-hidden="true" />
                      ) : (
                        <Rewind size={21} weight="fill" aria-hidden="true" />
                      )}
                    </motion.button>

                    <motion.button
                      type="button"
                      tabIndex={isSelected ? 0 : -1}
                      whileTap={{ scale: 0.88 }}
                      transition={ISLAND_SPRING}
                      onClick={() => onCommand({ sessionId: session.id, action: 'toggle' })}
                      aria-label={isPlaying ? 'Pause' : 'Play'}
                      className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/95 transition-colors hover:bg-white/[0.1]"
                    >
                      <AnimatePresence mode="popLayout" initial={false}>
                        <motion.span
                          key={isPlaying ? 'pause' : 'play'}
                          initial={{ scale: 0.72, opacity: 0, rotate: -18 }}
                          animate={{ scale: 1, opacity: 1, rotate: 0 }}
                          exit={{ scale: 0.72, opacity: 0, rotate: 18 }}
                          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                          className="flex items-center justify-center will-change-transform"
                        >
                          {isPlaying ? (
                            <Pause size={26} weight="fill" aria-hidden="true" />
                          ) : (
                            <Play size={26} weight="fill" aria-hidden="true" />
                          )}
                        </motion.span>
                      </AnimatePresence>
                    </motion.button>

                    <motion.button
                      type="button"
                      tabIndex={isSelected ? 0 : -1}
                      disabled={session.canNext === false}
                      whileTap={
                        session.isShortForm ? { y: 2.5, scale: 0.9 } : { scale: 0.88 }
                      }
                      transition={ISLAND_SPRING}
                      onClick={() => onCommand({ sessionId: session.id, action: 'next' })}
                      aria-label={session.isShortForm ? 'Next Short/Reel' : 'Next track'}
                      title={session.isShortForm ? 'Next Short/Reel' : 'Next'}
                      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/95 transition-colors hover:bg-white/[0.1] disabled:cursor-default disabled:opacity-35"
                    >
                      {session.isShortForm ? (
                        <CaretDown size={20} weight="bold" aria-hidden="true" />
                      ) : (
                        <FastForward size={21} weight="fill" aria-hidden="true" />
                      )}
                    </motion.button>
                  </div>

                  <div className="flex min-w-0 justify-end">
                    {effectiveSessions.length > 1 ? (
                      <button
                        type="button"
                        tabIndex={isSelected ? 0 : -1}
                        onClick={cycleNext}
                        title="Switch media source"
                        aria-label={`${session.sourceLabel}, source ${slideIdx + 1} of ${effectiveSessions.length}. Activate to switch`}
                        className="inline-flex max-w-[158px] long:max-w-full cursor-pointer items-center gap-1.5 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white/85 transition-colors hover:bg-black/65 hover:text-white/95"
                      >
                        {session.appIconDataUrl && (
                          <img
                            src={session.appIconDataUrl}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="h-[14px] w-[14px] shrink-0 object-contain"
                          />
                        )}
                        <span className="truncate">{session.sourceLabel}</span>
                        <span className="tabular-nums-tight shrink-0 text-white/50">
                          · {slideIdx + 1}/{effectiveSessions.length}
                        </span>
                      </button>
                    ) : (
                      <span className="inline-flex max-w-[140px] long:max-w-full items-center gap-1.5 rounded-full bg-black/45 px-2.5 py-0.5 text-[11px] font-medium text-white/80">
                        {session.appIconDataUrl && (
                          <img
                            src={session.appIconDataUrl}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="h-[14px] w-[14px] shrink-0 object-contain"
                          />
                        )}
                        <span className="truncate">{session.sourceLabel}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </motion.div>
      </div>

      {/* Apple Pagination Dots (Only when 2+ sources exist) */}
      {effectiveSessions.length > 1 && (
        <div
          role="tablist"
          aria-label="Active media players"
          className="relative z-20 flex shrink-0 items-center justify-center gap-1.5 pb-2.5 pt-0.5 long:absolute long:inset-x-0 long:bottom-0 long:pb-0"
        >
          {effectiveSessions.map((session) => {
            const isSelected = session.id === activeSession.id;
            const bgPlaying = !isSelected && session.status === 'playing';
            return (
              <button
                key={session.id}
                type="button"
                role="tab"
                title={session.sourceLabel}
                aria-selected={isSelected}
                aria-label={`${session.sourceLabel}: ${session.title}`}
                onClick={() => selectSession(session.id)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    stepSession(1);
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    stepSession(-1);
                  }
                }}
                className="flex h-3 cursor-pointer items-center justify-center border-0 bg-transparent p-0.5 outline-none"
              >
                <motion.span
                  layout
                  transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                  className={`block h-1.5 rounded-full transition-colors ${
                    isSelected
                      ? 'w-4 bg-white/95'
                      : bgPlaying
                        ? 'build-dot-active w-1.5 bg-[#30D158]'
                        : 'w-1.5 bg-white/30 hover:bg-white/60'
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}
    </motion.div>
  );
}
