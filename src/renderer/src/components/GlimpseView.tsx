import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BatteryMedium,
  BellRinging,
  ChatCircle,
  CheckCircle,
  ClockCountdown,
  EnvelopeSimple,
  Folder,
  GearSix,
  Lightning,
  Pause,
  Play,
  Scissors,
  ShieldCheck,
  SpeakerSimpleSlash,
  Timer,
  X,
} from '@phosphor-icons/react';
import { useResolvedThumbnail } from '@renderer/utils/softBackdrop';
import { formatSpeedBps } from '@renderer/utils/time';
import type {
  ChromeDownloadItem,
  GlimpseEvent,
  NativeProgressItem,
  NotificationReplyResult,
} from '@shared/types';
import { AgentLogo } from './AgentLogo';
import { AudioWaveform } from './AudioWaveform';
import { InlineReplyComposer } from './InlineReplyComposer';
import { MediaSourceBadge } from './MediaSourceBadge';

interface GlimpseViewProps {
  event: GlimpseEvent;
  activeDownload: ChromeDownloadItem | null;
  activeNativeProgress: NativeProgressItem | null;
  chromeIconDataUrl?: string | null;
  antigravityIconDataUrl?: string | null;
  inlineRepliesEnabled?: boolean;
  onClick: () => void;
  onReply?: (id: string, text: string) => Promise<NotificationReplyResult>;
  onOpenChat?: (id: string) => void;
  onComposingChange?: (composing: boolean) => void;
  onReplySent?: () => void;
}

function DownloadMiniRing({ progress }: { progress: number }) {
  const size = 18;
  const stroke = 2.2;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const indeterminate = progress < 0;
  const clamped = Math.min(100, Math.max(0, progress));
  const offset = circumference * (1 - clamped / 100);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      className={indeterminate ? 'dl-ring-indeterminate shrink-0' : 'shrink-0 -rotate-90'}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="rgba(255,255,255,0.16)"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="#0A84FF"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={indeterminate ? circumference * 0.72 : offset}
      />
    </svg>
  );
}

function GlimpseBadge({
  event,
  thumbDataUrl,
  chromeIconDataUrl,
  antigravityIconDataUrl,
  reducedMotion,
}: {
  event: GlimpseEvent;
  thumbDataUrl: string | null;
  chromeIconDataUrl?: string | null;
  antigravityIconDataUrl?: string | null;
  reducedMotion: boolean;
}) {
  switch (event.kind) {
    case 'download_start':
    case 'native_progress': {
      const iconUrl =
        event.appIconDataUrl ?? (event.kind === 'download_start' ? chromeIconDataUrl : null) ?? null;
      if (iconUrl) {
        return (
          <img
            src={iconUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-[24px] w-[24px] shrink-0 object-contain select-none"
          />
        );
      }
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/[0.16]">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <g className="glimpse-dl-arrow">
              <path
                d="M7 2.2v6.1M4.4 6.1 7 8.7l2.6-2.6"
                stroke="#0A84FF"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
            <path
              d="M2.6 11.4h8.8"
              stroke="#0A84FF"
              strokeWidth="1.6"
              strokeLinecap="round"
              opacity="0.72"
            />
          </svg>
        </span>
      );
    }

    case 'download_paused':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF9F0A]/[0.16]">
          <Pause size={13} weight="fill" color="#FF9F0A" aria-hidden="true" />
        </span>
      );

    case 'download_cancelled':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF453A]/[0.16]">
          <X size={12} weight="bold" color="#FF453A" aria-hidden="true" />
        </span>
      );

    case 'media_youtube':
      return (
        <MediaSourceBadge
          sourceType="youtube"
          sourceLabel="YouTube"
          thumbUrl={thumbDataUrl}
          appIconDataUrl={event.appIconDataUrl}
          size="lg"
        />
      );

    case 'media_ytmusic':
      return (
        <MediaSourceBadge
          sourceType="ytmusic"
          sourceLabel="YT Music"
          appIconDataUrl={event.appIconDataUrl}
          size="lg"
          pulseYtMusic
        />
      );

    case 'media_other':
      return (
        <MediaSourceBadge
          sourceLabel={event.subtitle}
          appIconDataUrl={event.appIconDataUrl}
          size="lg"
        />
      );

    case 'media_solo':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-white/[0.12]">
          <SpeakerSimpleSlash size={14} weight="fill" color="rgba(255,255,255,0.92)" aria-hidden="true" />
        </span>
      );

    case 'build_active': {
      const iconUrl = event.appIconDataUrl ?? antigravityIconDataUrl ?? null;
      return <AgentLogo agent={event.agent} active size={24} iconDataUrl={iconUrl} />;
    }

    case 'task_upcoming':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF9F0A]/[0.16]">
          <span className="glimpse-clock-tilt flex items-center justify-center">
            <ClockCountdown size={15} weight="fill" color="#FF9F0A" aria-hidden="true" />
          </span>
        </span>
      );

    case 'task_completed':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#30D158]/[0.16]">
          <CheckCircle size={15} weight="fill" color="#30D158" aria-hidden="true" />
        </span>
      );

    case 'focus_over':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF9F0A]/[0.18]">
          <Timer size={15} weight="fill" color="#FF9F0A" aria-hidden="true" />
        </span>
      );

    case 'power_battery':
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF9F0A]/[0.18]">
          <BatteryMedium size={15} weight="fill" color="#FF9F0A" aria-hidden="true" />
        </span>
      );

    case 'notification': {
      const isGmail =
        event.siteCategory === 'gmail' ||
        (event.appName ?? '').trim().toLowerCase() === 'gmail';
      if (isGmail) {
        if (event.appIconDataUrl) {
          return (
            <img
              src={event.appIconDataUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-[32px] w-[32px] long:h-7 long:w-7 shrink-0 rounded-[8px] object-contain select-none"
            />
          );
        }
        return (
          <span className="flex h-[32px] w-[32px] long:h-7 long:w-7 shrink-0 items-center justify-center rounded-[8px] bg-[#0A84FF]/[0.18]">
            <EnvelopeSimple size={16} weight="fill" color="#0A84FF" aria-hidden="true" />
          </span>
        );
      }
      const isMessaging =
        Boolean(event.canReply) ||
        event.siteCategory === 'whatsapp' ||
        event.siteCategory === 'instagram' ||
        event.siteCategory === 'telegram' ||
        event.siteCategory === 'snapchat';
      const titleLower = event.title.trim().toLowerCase();
      const isGenericTitle =
        titleLower.length === 0 ||
        titleLower === (event.appName ?? '').trim().toLowerCase() ||
        titleLower === 'instagram' ||
        titleLower === 'messages' ||
        titleLower === 'notifications' ||
        titleLower === 'whatsapp' ||
        titleLower === 'telegram';
      const isRealSender = !isGenericTitle;
      if (isRealSender && (event.avatarDataUrl || isMessaging)) {
        const monogramInitial = (event.title.trim().charAt(0) || (event.appName ?? '').charAt(0) || '?').toUpperCase();
        return (
          <div className="relative h-[38px] w-[38px] long:h-7 long:w-7 shrink-0">
            {event.avatarDataUrl ? (
              <img
                src={event.avatarDataUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="h-[38px] w-[38px] long:h-7 long:w-7 rounded-full object-cover select-none"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-[38px] w-[38px] long:h-7 long:w-7 items-center justify-center rounded-full bg-[#1E1E22] text-[15px] font-semibold text-white/85 select-none"
              >
                {monogramInitial}
              </div>
            )}
            {event.appIconDataUrl && (
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 flex h-[16px] w-[16px] items-center justify-center overflow-hidden rounded-[4.5px] bg-[#000000]"
                style={{ boxShadow: '0 0 0 2px #000000' }}
              >
                <img
                  src={event.appIconDataUrl}
                  alt=""
                  draggable={false}
                  className="h-[16px] w-[16px] rounded-[4px] object-contain select-none"
                />
              </span>
            )}
          </div>
        );
      }
      if (event.appIconDataUrl) {
        return (
          <img
            src={event.appIconDataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-[32px] w-[32px] long:h-7 long:w-7 shrink-0 rounded-[8px] object-contain select-none"
          />
        );
      }
      const appLower = (event.appName ?? event.subtitle ?? '').toLowerCase();
      if (thumbDataUrl) {
        return (
          <img
            src={thumbDataUrl}
            alt=""
            className="h-[26px] w-[26px] shrink-0 rounded-[8px] object-cover"
          />
        );
      }
      if (appLower.includes('snipping')) {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/[0.18]">
            <Scissors size={14} weight="fill" color="#0A84FF" aria-hidden="true" />
          </span>
        );
      }
      if (appLower.includes('security') || appLower.includes('defender')) {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#30D158]/[0.18]">
            <ShieldCheck size={14} weight="fill" color="#30D158" aria-hidden="true" />
          </span>
        );
      }
      if (appLower.includes('explorer')) {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF9F0A]/[0.18]">
            <Folder size={14} weight="fill" color="#FF9F0A" aria-hidden="true" />
          </span>
        );
      }
      if (appLower.includes('settings') || appLower === 'system') {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-white/[0.14]">
            <GearSix size={14} weight="fill" color="rgba(255,255,255,0.9)" aria-hidden="true" />
          </span>
        );
      }
      if (event.siteCategory === 'youtube' || appLower.includes('youtube')) {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#FF453A]">
            <Play size={11} weight="fill" color="#FFFFFF" className="translate-x-[0.4px]" aria-hidden="true" />
          </span>
        );
      }
      if (event.siteCategory === 'gmail' || appLower.includes('gmail')) {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/[0.18]">
            <EnvelopeSimple size={14} weight="fill" color="#0A84FF" aria-hidden="true" />
          </span>
        );
      }
      if (
        event.siteCategory === 'whatsapp' ||
        event.siteCategory === 'telegram' ||
        event.siteCategory === 'snapchat' ||
        appLower.includes('whatsapp')
      ) {
        return (
          <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#30D158]/[0.18]">
            <ChatCircle size={14} weight="fill" color="#30D158" aria-hidden="true" />
          </span>
        );
      }
      return (
        <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/[0.16]">
          <BellRinging size={14} weight="fill" color="#0A84FF" aria-hidden="true" />
        </span>
      );
    }
  }
}

const thumbValidityCache = new Map<string, boolean>();

function useNonBlankThumbnail(url: string | null): string | null {
  const [valid, setValid] = useState<boolean>(() => {
    if (!url) return false;
    return thumbValidityCache.get(url) ?? true;
  });

  useEffect(() => {
    if (!url) {
      setValid(false);
      return;
    }
    const cached = thumbValidityCache.get(url);
    if (cached !== undefined) {
      setValid(cached);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        thumbValidityCache.set(url, false);
        setValid(false);
        return;
      }
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          thumbValidityCache.set(url, true);
          setValid(true);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        let darkCount = 0;
        const total = size * size;
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3];
          const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (alpha < 20 || luma < 14) darkCount += 1;
        }
        // Reject blank / mostly-black placeholder squares
        const ok = darkCount / total < 0.85;
        thumbValidityCache.set(url, ok);
        setValid(ok);
      } catch {
        // Cross-origin tainted canvas: trust loaded image
        thumbValidityCache.set(url, true);
        setValid(true);
      }
    };
    img.onerror = () => {
      if (cancelled) return;
      thumbValidityCache.set(url, false);
      setValid(false);
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);

  return url && valid ? url : null;
}

export function GlimpseView({
  event,
  activeDownload,
  activeNativeProgress,
  chromeIconDataUrl,
  antigravityIconDataUrl,
  inlineRepliesEnabled = true,
  onClick,
  onReply,
  onOpenChat,
  onComposingChange,
  onReplySent,
}: GlimpseViewProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const rawThumbDataUrl = useResolvedThumbnail(event.imageDataUrl ?? event.thumbnailUrl);
  const thumbDataUrl = useNonBlankThumbnail(rawThumbDataUrl);
  const [replyOpen, setReplyOpen] = useState(false);

  useEffect(() => {
    setReplyOpen(false);
    onComposingChange?.(false);
  }, [event.id, onComposingChange]);

  const setReplyExpanded = (next: boolean) => {
    setReplyOpen(next);
    onComposingChange?.(next);
  };

  const isMedia =
    event.kind === 'media_youtube' ||
    event.kind === 'media_ytmusic' ||
    event.kind === 'media_other';

  const titleColor =
    event.kind === 'download_start' || event.kind === 'native_progress'
      ? '#0A84FF'
      : event.kind === 'task_upcoming' || event.kind === 'focus_over'
        ? '#FF9F0A'
        : event.kind === 'task_completed'
          ? '#30D158'
          : event.kind === 'power_battery' || event.kind === 'download_paused'
            ? '#FF9F0A'
            : event.kind === 'download_cancelled'
              ? '#FF453A'
              : 'rgba(255,255,255,0.95)';

  const isNotification = event.kind === 'notification';
  const isCharging = event.kind === 'power_ac';
  const isGmailNotif =
    isNotification &&
    (event.siteCategory === 'gmail' ||
      (event.appName ?? '').trim().toLowerCase() === 'gmail');
  const gmailSender = isGmailNotif
    ? (event.title && event.title.trim().toLowerCase() !== 'gmail' ? event.title.trim() : 'Gmail')
    : '';
  const gmailSubject = isGmailNotif ? (event.emailSubject || '').trim() : '';
  const gmailRawSnippet = isGmailNotif ? (event.emailSnippet || '').trim() : '';
  let gmailCleanedSnippet = gmailRawSnippet;
  if (isGmailNotif && gmailSubject && gmailCleanedSnippet) {
    if (gmailCleanedSnippet.toLowerCase().startsWith(gmailSubject.toLowerCase())) {
      gmailCleanedSnippet = gmailCleanedSnippet
        .slice(gmailSubject.length)
        .replace(/^[\s\-–—:]+/, '')
        .trim();
    }
  } else if (isGmailNotif && gmailCleanedSnippet) {
    gmailCleanedSnippet = gmailCleanedSnippet.replace(/^[\s\-–—:]+/, '').trim();
  }
  const gmailSnippet = isGmailNotif
    ? gmailCleanedSnippet &&
      gmailCleanedSnippet.toLowerCase() !== gmailSubject.toLowerCase()
      ? gmailCleanedSnippet
      : !gmailSubject && event.subtitle && event.subtitle.trim().toLowerCase() !== gmailSender.toLowerCase()
        ? event.subtitle.trim()
        : ''
    : '';
  const gmailMonogramSource = (gmailSender || 'M').trim();
  const gmailMonogram = (
    gmailMonogramSource.toLowerCase() === 'gmail' ? 'M' : gmailMonogramSource.charAt(0)
  ).toUpperCase();
  const canShowReply = Boolean(
    inlineRepliesEnabled &&
      isNotification &&
      event.canReply &&
      event.replyMeta &&
      event.notificationId &&
      onReply,
  );
  const isMessagingNotif =
    isNotification &&
    (Boolean(event.avatarDataUrl) ||
      Boolean(event.canReply) ||
      event.siteCategory === 'whatsapp' ||
      event.siteCategory === 'instagram' ||
      event.siteCategory === 'telegram' ||
      event.siteCategory === 'snapchat');
  const showRightThumb = Boolean(
    !event.avatarDataUrl && thumbDataUrl && event.appIconDataUrl,
  );
  const widthClass = isNotification
    ? 'w-full'
    : isCharging
      ? 'w-[190px]'
      : 'w-[320px]';
  const radiusClass = isNotification && (replyOpen || canShowReply) ? 'rounded-[26px]' : 'rounded-full';

  return (
    <motion.div
      role="button"
      tabIndex={0}
      whileTap={prefersReducedMotion || replyOpen ? undefined : { scale: 0.985 }}
      data-glimpse-kind={event.kind}
      onClick={() => {
        if (!replyOpen) onClick();
      }}
      onKeyDown={(e) => {
        if (!replyOpen && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick();
        }
      }}
      aria-label={`${event.title}${event.subtitle ? ` — ${event.subtitle}` : ''}`}
      className={`flex ${isNotification ? 'min-h-[54px] py-2.5 pl-3 pr-4 long:min-h-11 long:py-2 long:pl-2 long:pr-3.5' : isCharging ? 'h-[42px] px-3.5' : 'h-[48px] px-3.5'} ${widthClass} cursor-pointer flex-col justify-center ${radiusClass} text-left transition-colors ${
        replyOpen ? '' : 'hover:bg-white/[0.04]'
      } focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0A84FF]`}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={event.id}
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
          animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className={`flex w-full min-w-0 ${isNotification ? 'long:gap-2.5' : ''} ${isCharging ? 'justify-center gap-[7px]' : 'gap-3'} ${canShowReply ? 'items-start' : 'items-center'}`}
        >
          {isCharging ? (
            <Lightning size={14} weight="fill" color="#30D158" aria-hidden="true" className="shrink-0" />
          ) : (
            <GlimpseBadge
              event={event}
              thumbDataUrl={thumbDataUrl}
              chromeIconDataUrl={chromeIconDataUrl}
              antigravityIconDataUrl={antigravityIconDataUrl}
              reducedMotion={prefersReducedMotion}
            />
          )}

          <div className={`min-w-0 leading-tight ${isCharging ? '' : 'flex-1'} ${isNotification ? 'long:flex long:items-center long:gap-2.5' : ''}`}>
            {isNotification && isGmailNotif ? (
              <div className="flex items-center justify-between gap-2.5 long:min-w-0 long:flex-1">
                <div className="min-w-0 flex-1 long:flex long:items-baseline long:gap-2">
                  <div className="flex items-baseline justify-between gap-2 long:contents">
                    <p className="m-0 truncate long:max-w-[40%] long:shrink-0 text-[13.5px] font-bold leading-tight tracking-[-0.01em] text-white">
                      {gmailSender}
                    </p>
                    <span className="shrink-0 text-[11px] font-medium leading-none text-white/40 long:order-last long:ml-auto">
                      Now
                    </span>
                  </div>
                  {gmailSubject && (
                    <p className="m-0 mt-[2px] truncate long:max-w-[50%] long:shrink-0 text-[12.5px] font-medium leading-tight text-white/82">
                      {gmailSubject}
                    </p>
                  )}
                  {gmailSnippet && (
                    <p className="m-0 mt-[1px] truncate text-[12px] font-normal leading-tight text-white/55">
                      {gmailSnippet}
                    </p>
                  )}
                </div>
                {event.senderIconDataUrl ? (
                  <span
                    aria-hidden="true"
                    className="flex h-[36px] w-[36px] long:h-7 long:w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/[0.08]"
                  >
                    <img
                      src={event.senderIconDataUrl}
                      alt=""
                      draggable={false}
                      className="h-full w-full rounded-full object-cover select-none"
                    />
                  </span>
                ) : (
                  <div
                    aria-hidden="true"
                    className="flex h-[36px] w-[36px] long:h-7 long:w-7 shrink-0 items-center justify-center rounded-full bg-white/[0.10] text-[13px] font-semibold text-white/90 select-none"
                  >
                    {gmailMonogram}
                  </div>
                )}
              </div>
            ) : isNotification ? (
              <>
                <div className="flex items-start justify-between gap-2.5 long:h-7 long:min-w-0 long:flex-1 long:items-center">
                  <div className="min-w-0 flex-1 long:flex long:items-baseline long:gap-2">
                    <p className="m-0 truncate long:max-w-[50%] long:shrink-0 text-[13px] font-semibold leading-tight tracking-[-0.015em] text-white/95">
                      {event.title}
                    </p>
                    {(event.subtitle || (!isMessagingNotif && event.appName)) && (
                      <p className="m-0 mt-0.5 line-clamp-2 long:line-clamp-1 text-[12px] font-normal leading-snug text-white/60">
                        {event.subtitle || event.appName}
                      </p>
                    )}
                  </div>
                  <div
                    className={`flex shrink-0 items-center gap-2 ${canShowReply ? 'pt-0.5 long:pt-0' : 'self-center'}`}
                  >
                    {showRightThumb && thumbDataUrl && (
                      <img
                        src={thumbDataUrl}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                        className="h-[28px] w-[42px] shrink-0 rounded-[6px] object-cover"
                      />
                    )}
                    <span className="shrink-0 text-[11px] font-medium leading-none text-white/45">
                      Now
                    </span>
                  </div>
                </div>
                {canShowReply && !replyOpen && (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setReplyExpanded(true);
                    }}
                    className="mt-2 inline-flex long:-mr-1.5 long:mt-0 long:h-7 long:shrink-0 cursor-pointer items-center rounded-full border border-white/30 bg-white/[0.03] px-3.5 py-1 text-[12px] font-medium leading-none text-white/92 transition-colors hover:border-white/55 hover:bg-white/[0.09]"
                  >
                    Reply
                  </motion.button>
                )}
              </>
            ) : isCharging ? (
              <p className="tabular-nums-tight m-0 whitespace-nowrap text-[13px] font-semibold text-white/95">
                {event.title} <span className="text-[#30D158]">{event.subtitle}</span>
              </p>
            ) : (
              <>
                <p
                  className="truncate text-[13px] font-semibold tracking-[-0.015em]"
                  style={{ color: titleColor }}
                >
                  {event.title}
                </p>
                {event.subtitle ? (
                  <p className="mt-[1px] truncate text-[11px] font-medium text-white/50">
                    {event.subtitle}
                  </p>
                ) : null}
              </>
            )}
          </div>

          {event.kind === 'download_start' && (
            <div className="flex shrink-0 items-center gap-1.5">
              {activeDownload && activeDownload.speedBps > 0 ? (
                <span className="tabular-nums-tight text-[11px] font-medium text-white/55">
                  {formatSpeedBps(activeDownload.speedBps)}
                </span>
              ) : null}
              <DownloadMiniRing progress={activeDownload ? activeDownload.progress : -1} />
            </div>
          )}

          {event.kind === 'native_progress' && (
            <div className="flex shrink-0 items-center gap-1.5">
              {activeNativeProgress && activeNativeProgress.percent >= 0 ? (
                <span className="tabular-nums-tight text-[11px] font-semibold text-[#0A84FF]">
                  {Math.round(activeNativeProgress.percent)}%
                </span>
              ) : null}
              <DownloadMiniRing
                progress={activeNativeProgress ? activeNativeProgress.percent : -1}
              />
            </div>
          )}

          {event.kind === 'build_active' && event.buildStepLabel && (
            <span
              className="tabular-nums-tight shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-none"
              style={{ backgroundColor: `${event.accentColor}29`, color: event.accentColor }}
            >
              {event.buildStepLabel}
            </span>
          )}

          {isMedia && (
            <div className="flex shrink-0 items-center pr-0.5">
              <AudioWaveform
                bars={4}
                size="sm"
                playing={event.playing ?? true}
                color={event.accentColor || '#FFFFFF'}
              />
            </div>
          )}
        </motion.div>
      </AnimatePresence>
      {canShowReply && event.replyMeta && event.notificationId && onReply && (
        <InlineReplyComposer
          notificationId={event.notificationId}
          senderName={event.replyMeta.senderName}
          isOpen={replyOpen}
          manageWindowFocus
          onReply={onReply}
          onOpenChat={() => onOpenChat?.(event.notificationId!)}
          onClose={() => setReplyExpanded(false)}
          onSent={onReplySent}
        />
      )}
    </motion.div>
  );
}
