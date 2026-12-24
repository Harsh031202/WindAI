import {
  Globe,
  MusicNotes,
  Play,
  PlayCircle,
  Television,
  Waveform,
} from '@phosphor-icons/react';
import type { MediaSourceType } from '@shared/types';

interface MediaSourceBadgeProps {
  sourceType?: MediaSourceType;
  sourceLabel?: string;
  thumbUrl?: string | null;
  appIconDataUrl?: string | null;
  size: 'sm' | 'md' | 'lg';
  pulseYtMusic?: boolean;
}

function resolveKind(
  sourceType?: MediaSourceType,
  sourceLabel?: string,
): 'youtube' | 'ytmusic' | 'spotify' | 'vlc' | 'twitch' | 'web' | 'other' {
  const lower = (sourceLabel ?? '').toLowerCase();
  if (sourceType === 'ytmusic' || lower.includes('yt music') || lower.includes('youtube music')) {
    return 'ytmusic';
  }
  if (sourceType === 'youtube' || lower.includes('youtube')) {
    return 'youtube';
  }
  if (sourceType === 'spotify' || lower.includes('spotify')) {
    return 'spotify';
  }
  if (sourceType === 'vlc' || lower.includes('vlc')) {
    return 'vlc';
  }
  if (sourceType === 'twitch' || lower.includes('twitch')) {
    return 'twitch';
  }
  if (sourceType === 'web' || sourceType === 'edge' || lower === 'edge') {
    return 'web';
  }
  return 'other';
}

export function MediaSourceBadge({
  sourceType,
  sourceLabel,
  thumbUrl,
  appIconDataUrl,
  size,
  pulseYtMusic = false,
}: MediaSourceBadgeProps) {
  const kind = resolveKind(sourceType, sourceLabel);

  const dimClass =
    size === 'sm' ? 'h-[16px] w-[16px]' : size === 'md' ? 'h-[20px] w-[20px]' : 'h-[24px] w-[24px]';
  const radiusClass =
    size === 'sm' ? 'rounded-[4px]' : size === 'md' ? 'rounded-[6px]' : 'rounded-[8px]';

  if (appIconDataUrl) {
    return (
      <img
        src={appIconDataUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={`shrink-0 object-contain select-none ${dimClass} ${
          pulseYtMusic && kind === 'ytmusic' ? 'glimpse-ytmusic-pulse' : ''
        }`}
      />
    );
  }
  const iconPx = size === 'sm' ? 10 : size === 'md' ? 12 : 14;
  const playPx = size === 'sm' ? 7 : size === 'md' ? 9 : 12;
  const ytBadgeDim =
    size === 'sm' ? 'h-[8px] w-[8px]' : size === 'md' ? 'h-[10px] w-[10px]' : 'h-[12px] w-[12px]';
  const ytBadgePlay = size === 'sm' ? 4 : size === 'md' ? 5 : 6;
  const vinylInnerDim =
    size === 'sm' ? 'h-[11px] w-[11px]' : size === 'md' ? 'h-[14px] w-[14px]' : 'h-[18px] w-[18px]';
  const vinylPlay = size === 'sm' ? 5 : size === 'md' ? 6 : 8;

  if (kind === 'youtube') {
    if (thumbUrl) {
      return (
        <span className={`relative shrink-0 ${dimClass}`}>
          <img
            src={thumbUrl}
            alt=""
            className={`h-full w-full object-cover ${radiusClass}`}
          />
          <span
            aria-hidden="true"
            className={`absolute -right-[2px] -bottom-[2px] flex items-center justify-center rounded-full bg-[#FF453A] ring-[1.5px] ring-black ${ytBadgeDim}`}
          >
            <Play size={ytBadgePlay} weight="fill" color="#FFFFFF" className="translate-x-[0.3px]" />
          </span>
        </span>
      );
    }
    return (
      <span
        aria-hidden="true"
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#FF453A] ${dimClass}`}
      >
        <Play size={playPx} weight="fill" color="#FFFFFF" className="translate-x-[0.4px]" />
      </span>
    );
  }

  if (kind === 'ytmusic') {
    return (
      <span
        aria-hidden="true"
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#FF375F] ${
          pulseYtMusic ? 'glimpse-ytmusic-pulse' : ''
        } ${dimClass}`}
      >
        <span
          className={`flex items-center justify-center rounded-full border-[1.2px] border-white/85 ${vinylInnerDim}`}
        >
          <Play size={vinylPlay} weight="fill" color="#FFFFFF" className="translate-x-[0.4px]" />
        </span>
      </span>
    );
  }

  if (kind === 'spotify') {
    return (
      <span
        aria-hidden="true"
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#30D158]/20 ${dimClass}`}
      >
        <MusicNotes size={iconPx} weight="fill" color="#30D158" />
      </span>
    );
  }

  if (kind === 'vlc') {
    return (
      <span
        aria-hidden="true"
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#FF9F0A]/20 ${dimClass}`}
      >
        <PlayCircle size={iconPx + 1} weight="fill" color="#FF9F0A" />
      </span>
    );
  }

  if (kind === 'twitch') {
    return (
      <span
        aria-hidden="true"
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/20 ${dimClass}`}
      >
        <Television size={iconPx} weight="fill" color="#0A84FF" />
      </span>
    );
  }

  if (kind === 'web') {
    return (
      <span
        aria-hidden="true"
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/20 ${dimClass}`}
      >
        <Globe size={iconPx} weight="fill" color="#0A84FF" />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-[#1C1C1E] ${dimClass}`}
    >
      <Waveform size={iconPx} weight="fill" color="rgba(255,255,255,0.82)" />
    </span>
  );
}
