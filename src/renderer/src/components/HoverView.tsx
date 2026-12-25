import {
  Alarm,
  ArrowCircleDown,
  Bell,
  CheckCircle,
  ListChecks,
} from '@phosphor-icons/react';
import { formatSpeedBps, type ClockParts } from '@renderer/utils/time';
import type {
  BuildSession,
  ChromeDownloadItem,
  MediaSessionItem,
  NativeProgressItem,
  TodoItem,
} from '@shared/types';
import { AgentLogo, agentAccent } from './AgentLogo';
import { MediaSourceBadge } from './MediaSourceBadge';

interface HoverViewProps {
  clock: ClockParts;
  nextTodo: TodoItem | null;
  pendingCount: number;
  unreadCount: number;
  activeDownload: ChromeDownloadItem | null;
  activeNativeProgress: NativeProgressItem | null;
  idleMedia: MediaSessionItem | null;
  sharpThumbUrl: string | null;
  playingCount: number;
  build: BuildSession | null;
  chromeIconDataUrl?: string | null;
  antigravityIconDataUrl?: string | null;
  onExpand: () => void;
}

export function HoverView({
  clock,
  nextTodo,
  pendingCount,
  unreadCount,
  activeDownload,
  activeNativeProgress,
  idleMedia,
  sharpThumbUrl,
  playingCount,
  build,
  chromeIconDataUrl,
  antigravityIconDataUrl,
  onExpand,
}: HoverViewProps) {
  const officialAgIcon = build?.antigravityIconDataUrl ?? antigravityIconDataUrl ?? null;
  const officialChromeIcon = activeDownload?.appIconDataUrl ?? chromeIconDataUrl ?? null;
  const isDownloading = Boolean(activeDownload && activeDownload.state === 'in_progress');
  const isNativeActive = Boolean(
    !isDownloading && activeNativeProgress && activeNativeProgress.state !== 'complete',
  );
  const isBuildRunning = Boolean(build?.active && build.state === 'running');
  const isMediaPlaying = Boolean(idleMedia && idleMedia.status === 'playing');

  return (
    <button
      type="button"
      onClick={onExpand}
      aria-label="Expand Dynamic Island"
      className="flex h-[40px] w-[256px] cursor-pointer items-center justify-between gap-2.5 rounded-full border-0 bg-transparent px-4 text-left outline-none"
    >
      <span className="tabular-clock shrink-0 text-[13px] font-semibold leading-none">
        <span className="text-white/95">{clock.hhmm}</span>
        {clock.ss ? <span className="text-white/55">:{clock.ss}</span> : null}
        {clock.ampm ? (
          <span className="ml-1 text-[10.5px] font-semibold tracking-wide text-white/55">
            {clock.ampm}
          </span>
        ) : null}
      </span>

      <span className="flex min-w-0 items-center justify-end gap-1.5">
        {isDownloading && activeDownload ? (
          <>
            {officialChromeIcon ? (
              <img
                src={officialChromeIcon}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="h-[15px] w-[15px] shrink-0 object-contain"
              />
            ) : (
              <ArrowCircleDown
                size={14}
                weight="fill"
                className={`shrink-0 ${activeDownload.paused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'}`}
                aria-hidden="true"
              />
            )}
            <span className="truncate text-[12px] font-medium text-white/95">
              {activeDownload.filename}
            </span>
            <span
              className={`tabular-nums-tight shrink-0 text-[11px] font-medium ${
                activeDownload.paused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'
              }`}
            >
              {activeDownload.paused ? 'Paused' : formatSpeedBps(activeDownload.speedBps)}
            </span>
          </>
        ) : isNativeActive && activeNativeProgress ? (
          <>
            {activeNativeProgress.appIconDataUrl ? (
              <img
                src={activeNativeProgress.appIconDataUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="h-[15px] w-[15px] shrink-0 object-contain"
              />
            ) : (
              <ArrowCircleDown
                size={14}
                weight="fill"
                className={`shrink-0 ${
                  activeNativeProgress.state === 'paused' ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'
                }`}
                aria-hidden="true"
              />
            )}
            <span className="truncate text-[12px] font-medium text-white/95">
              {activeNativeProgress.title}
            </span>
            {activeNativeProgress.percent >= 0 && (
              <span
                className={`tabular-nums-tight shrink-0 text-[11px] font-semibold ${
                  activeNativeProgress.state === 'paused' ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'
                }`}
              >
                {Math.round(activeNativeProgress.percent)}%
              </span>
            )}
          </>
        ) : nextTodo ? (
          <>
            {nextTodo.remindAt !== null ? (
              <Alarm size={14} weight="fill" className="shrink-0 text-[#FF9F0A]" aria-hidden="true" />
            ) : (
              <CheckCircle
                size={14}
                weight="fill"
                className="shrink-0 text-[#0A84FF]"
                aria-hidden="true"
              />
            )}
            <span className="truncate text-[12px] font-medium text-white/95">
              {nextTodo.title}
            </span>
            {pendingCount > 1 && (
              <span className="tabular-nums-tight shrink-0 text-[11px] font-medium text-white/55">
                +{pendingCount - 1}
              </span>
            )}
          </>
        ) : isBuildRunning && build ? (
          <>
            <AgentLogo
              agent={build.agent}
              active={!build.waiting}
              size={14}
              iconDataUrl={officialAgIcon}
            />
            <span className="truncate text-[12px] font-medium text-white/95">
              {build.sessionTitle}
            </span>
            {build.tasks.length > 0 && (
              <span
                className="tabular-nums-tight shrink-0 text-[11px] font-semibold"
                style={{ color: agentAccent(build.agent) }}
              >
                {build.tasks.filter((t) => t.status === 'done').length}/{build.tasks.length}
              </span>
            )}
          </>
        ) : isMediaPlaying && idleMedia ? (
          <>
            <MediaSourceBadge
              sourceType={idleMedia.sourceType}
              sourceLabel={idleMedia.sourceLabel}
              thumbUrl={sharpThumbUrl}
              appIconDataUrl={idleMedia.appIconDataUrl}
              size="sm"
            />
            <span className="truncate text-[12px] font-medium text-white/95">
              {idleMedia.title}
            </span>
            {playingCount > 1 && (
              <span className="tabular-nums-tight shrink-0 text-[11px] font-medium text-white/55">
                +{playingCount - 1}
              </span>
            )}
          </>
        ) : unreadCount > 0 ? (
          <>
            <Bell size={14} weight="fill" className="shrink-0 text-[#0A84FF]" aria-hidden="true" />
            <span className="tabular-nums-tight truncate text-[12px] font-medium text-white/95">
              {unreadCount} unread
            </span>
          </>
        ) : (
          <>
            <ListChecks
              size={14}
              weight="duotone"
              className="shrink-0 text-white/32"
              aria-hidden="true"
            />
            <span className="truncate text-[12px] font-medium text-white/55">All clear</span>
          </>
        )}
      </span>
    </button>
  );
}
