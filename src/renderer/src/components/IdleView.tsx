import type { ClockParts } from '@renderer/utils/time';
import type {
  BuildSession,
  ChromeDownloadItem,
  MediaSessionItem,
  NativeProgressItem,
} from '@shared/types';
import { AgentLogo, agentAccent } from './AgentLogo';
import { AudioWaveform } from './AudioWaveform';
import { MediaSourceBadge } from './MediaSourceBadge';

interface IdleViewProps {
  clock: ClockParts;
  indicator: 'reminder' | 'notification' | null;
  activeDownload: ChromeDownloadItem | null;
  activeNativeProgress: NativeProgressItem | null;
  idleMedia: MediaSessionItem | null;
  sharpThumbUrl: string | null;
  playingCount: number;
  /** Off while the waves effect already shows that music plays. */
  showWaveform: boolean;
  mediaAccent: string;
  build: BuildSession | null;
  antigravityIconDataUrl?: string | null;
  onExpand: () => void;
}

const RING_RADIUS = 6.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function IdleView({
  clock,
  indicator,
  activeDownload,
  activeNativeProgress,
  idleMedia,
  sharpThumbUrl,
  playingCount,
  showWaveform,
  mediaAccent,
  build,
  antigravityIconDataUrl,
  onExpand,
}: IdleViewProps) {
  const officialAgIcon = build?.antigravityIconDataUrl ?? antigravityIconDataUrl ?? null;
  const buildAccent = agentAccent(build?.agent);
  const isBuildBusy = !build?.waiting;
  const isDownloading = Boolean(activeDownload && activeDownload.state === 'in_progress');
  const isNativeActive = Boolean(
    !isDownloading && activeNativeProgress && activeNativeProgress.state !== 'complete',
  );
  const hasLeftProgress = isDownloading || isNativeActive;
  const progressValue = isDownloading
    ? (activeDownload?.progress ?? -1)
    : (activeNativeProgress?.percent ?? -1);
  const progressPaused = isDownloading
    ? Boolean(activeDownload?.paused)
    : activeNativeProgress?.state === 'paused';
  const isMediaPlaying = Boolean(idleMedia && idleMedia.status === 'playing');
  const isBuildRunning = Boolean(build?.active && build.state === 'running');
  const buildTotal = build ? build.tasks.length : 0;
  const buildDone = build ? build.tasks.filter((t) => t.status === 'done').length : 0;
  const isWideIdle = hasLeftProgress || isMediaPlaying || isBuildRunning;

  const isIndeterminate = hasLeftProgress && progressValue < 0;
  const clampedPct = hasLeftProgress
    ? Math.min(100, Math.max(0, Math.round(progressValue)))
    : 0;
  const strokeDashoffset = isIndeterminate
    ? RING_CIRCUMFERENCE * 0.72
    : RING_CIRCUMFERENCE * (1 - clampedPct / 100);
  const ringStrokeColor = progressPaused ? '#FF9F0A' : '#0A84FF';

  return (
    <button
      type="button"
      onClick={onExpand}
      aria-label={`Dynamic Island ${clock.ss ? `${clock.hhmm}:${clock.ss}` : clock.hhmm}${clock.ampm ? ` ${clock.ampm}` : ''}${
        isDownloading && activeDownload
          ? `, downloading ${activeDownload.filename}${
              activeDownload.progress >= 0 ? ` ${activeDownload.progress}%` : ''
            }`
          : isNativeActive && activeNativeProgress
            ? `, ${activeNativeProgress.title}${
                activeNativeProgress.percent >= 0 ? ` ${Math.round(activeNativeProgress.percent)}%` : ''
              }`
            : ''
      }${
        isBuildRunning && build && buildTotal > 0 ? `, build ${buildDone} of ${buildTotal}` : ''
      }${isMediaPlaying && idleMedia ? `, playing ${idleMedia.title}` : ''}. Activate to expand`}
      className={`idle-content flex h-[38px] w-full cursor-pointer items-center justify-center rounded-full border-0 bg-transparent outline-none ${
        isWideIdle ? 'justify-between gap-2.5 px-3.5' : 'gap-2 px-4'
      }`}
    >
      {/* Left Slot */}
      {hasLeftProgress ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            aria-hidden="true"
            className={isIndeterminate ? 'dl-ring-indeterminate shrink-0' : 'shrink-0 -rotate-90'}
          >
            <circle
              cx="9"
              cy="9"
              r={RING_RADIUS}
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="2.2"
            />
            <circle
              cx="9"
              cy="9"
              r={RING_RADIUS}
              fill="none"
              stroke={ringStrokeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeDashoffset}
              style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.2s ease' }}
            />
          </svg>
          {progressValue >= 0 && (
            <span
              className={`tabular-nums-tight text-[11.5px] font-semibold leading-none ${
                progressPaused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'
              }`}
            >
              {clampedPct}%
            </span>
          )}
        </span>
      ) : isMediaPlaying && idleMedia ? (
        <MediaSourceBadge
          sourceType={idleMedia.sourceType}
          sourceLabel={idleMedia.sourceLabel}
          thumbUrl={sharpThumbUrl}
          appIconDataUrl={idleMedia.appIconDataUrl}
          size="md"
        />
      ) : isBuildRunning ? (
        <AgentLogo
          agent={build?.agent}
          active={isBuildBusy}
          size={16}
          iconDataUrl={officialAgIcon}
        />
      ) : indicator ? (
        <span
          aria-hidden="true"
          className="h-[6px] w-[6px] shrink-0 rounded-full"
          style={{
            backgroundColor: indicator === 'reminder' ? '#FF9F0A' : '#0A84FF',
          }}
        />
      ) : null}

      {/* Center Clock */}
      <span className="tabular-clock shrink-0 text-[13px] font-semibold leading-none">
        <span className="text-white/95">{clock.hhmm}</span>
        {clock.ss ? <span className="text-white/55">:{clock.ss}</span> : null}
        {clock.ampm ? (
          <span className="ml-1 text-[10.5px] font-semibold tracking-wide text-white/55">
            {clock.ampm}
          </span>
        ) : null}
      </span>

      {/* Right Slot */}
      {(isBuildRunning || (isMediaPlaying && (showWaveform || playingCount >= 2))) && (
        <span className="flex shrink-0 items-center gap-1.5">
          {isBuildRunning && build && (
            <span
              className="tabular-nums-tight inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none"
              style={{ backgroundColor: `${buildAccent}29`, color: buildAccent }}
            >
              {(isMediaPlaying || isDownloading) && (
                <AgentLogo
                  agent={build.agent}
                  active={isBuildBusy}
                  size={12}
                  iconDataUrl={officialAgIcon}
                />
              )}
              <span>{buildTotal > 0 ? `${buildDone}/${buildTotal}` : 'Live'}</span>
            </span>
          )}
          {isMediaPlaying && (
            <span className="inline-flex items-center gap-1">
              {playingCount >= 2 && (
                <span
                  aria-label={`${playingCount} media sources playing`}
                  className="tabular-nums-tight rounded-full bg-white/15 px-1.5 py-0.5 text-[9.5px] font-semibold leading-none text-white/90"
                >
                  +{playingCount - 1}
                </span>
              )}
              {showWaveform && <AudioWaveform bars={4} playing color={mediaAccent} size="sm" />}
            </span>
          )}
        </span>
      )}
    </button>
  );
}
