import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowCircleDown,
  CaretLeft,
  CheckCircle,
  ClockCounterClockwise,
  FolderOpen,
  Pause,
  Play,
  Tray,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { CARD_EXIT_TRANSITION, CARD_TRANSITION } from '@renderer/motion';
import { notifButtons } from '@renderer/utils/notifButtons';
import {
  formatBytes,
  formatEta,
  formatRelativeTime,
  formatSpeedBps,
} from '@renderer/utils/time';
import type {
  AppSettings,
  ChromeDownloadItem,
  ChromeDownloadsState,
  DownloadCommand,
  NativeProgressItem,
  NotificationItem,
  NotificationReplyResult,
} from '@shared/types';
import { InlineReplyComposer } from './InlineReplyComposer';
import { NotifButtons } from './NotifButtons';
import { NotifHistory, useNotifHistory } from './NotifHistory';
import { SiteBadge } from './SiteBadge';
import { TopButton, useEscape } from './TileParts';

interface InboxPanelProps {
  /** Whether its tab is the one on screen. */
  active: boolean;
  notifications: NotificationItem[];
  downloads: ChromeDownloadsState;
  nativeProgress: NativeProgressItem[];
  chromeIconDataUrl?: string | null;
  inlineRepliesEnabled?: boolean;
  now: number;
  clock: AppSettings['clockFormat'];
  onDismiss: (id: string) => Promise<void>;
  onActivateNotification: (id: string) => void;
  onReplyNotification: (id: string, text: string) => Promise<NotificationReplyResult>;
  onClearAll: () => Promise<void>;
  onDownloadCommand: (command: DownloadCommand) => void;
  onFocusNativeProgress: (hwnd: number) => void;
  onDismissNativeProgress: (id: string) => void;
}

function NativeProgressRow({
  item,
  onFocus,
  onDismiss,
}: {
  item: NativeProgressItem;
  onFocus: (hwnd: number) => void;
  onDismiss: (id: string) => void;
}) {
  const prefersReducedMotion = useReducedMotion();
  const isComplete = item.state === 'complete';
  const isPaused = item.state === 'paused';
  const isIndeterminate = !isComplete && item.percent < 0;
  const pct = isComplete ? 100 : isIndeterminate ? 0 : Math.min(100, Math.max(0, Math.round(item.percent)));

  if (isComplete) {
    return (
      <motion.div
        layout="position"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.14 }}
        className="flex items-center justify-between gap-2 px-4 py-2 long:px-[9px]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {item.appIconDataUrl ? (
            <img
              src={item.appIconDataUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-[18px] w-[18px] shrink-0 object-contain select-none"
            />
          ) : (
            <CheckCircle size={15} weight="fill" className="shrink-0 text-[#30D158]" aria-hidden="true" />
          )}
          <span className="truncate text-[12.5px] font-medium text-white/95">{item.title}</span>
          <CheckCircle size={13} weight="fill" className="shrink-0 text-[#30D158]" aria-hidden="true" />
        </div>

        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          aria-label={`Dismiss ${item.title}`}
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white/90"
        >
          <X size={12} weight="bold" aria-hidden="true" />
        </button>
      </motion.div>
    );
  }

  return (
    <motion.div
      layout="position"
      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
      whileTap={{ scale: 0.985 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onClick={() => onFocus(item.hwnd)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onFocus(item.hwnd);
        }
      }}
      className="cursor-pointer px-4 py-2.5 long:px-[9px] transition-colors hover:bg-white/[0.04]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {item.appIconDataUrl ? (
            <img
              src={item.appIconDataUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-[18px] w-[18px] shrink-0 object-contain select-none"
            />
          ) : (
            <ArrowCircleDown
              size={16}
              weight="fill"
              className={`shrink-0 ${isPaused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'}`}
              aria-hidden="true"
            />
          )}
          <span className="truncate text-[13px] font-medium text-white/95">{item.title}</span>
        </div>

        {!isIndeterminate && (
          <span
            className={`tabular-nums-tight shrink-0 text-[11.5px] font-semibold ${
              isPaused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'
            }`}
          >
            {pct}%
          </span>
        )}
      </div>

      <div className="dl-indeterminate-track relative mt-2 h-[5px] w-full overflow-hidden rounded-full bg-white/12">
        <progress
          className="visually-hidden"
          max={100}
          value={isIndeterminate ? undefined : pct}
          aria-label={`${item.title} progress`}
        />
        {isIndeterminate ? (
          <div
            aria-hidden="true"
            className={`dl-indeterminate-bar h-full rounded-full ${
              isPaused ? 'bg-[#FF9F0A]/75' : 'bg-[#0A84FF]'
            }`}
          />
        ) : (
          <motion.div
            aria-hidden="true"
            initial={false}
            animate={{ width: `${pct}%` }}
            transition={prefersReducedMotion ? { duration: 0.05 } : { duration: 0.25, ease: 'easeOut' }}
            className={`h-full rounded-full ${isPaused ? 'bg-[#FF9F0A]/75' : 'bg-[#0A84FF]'}`}
          />
        )}
      </div>

      <p className="tabular-nums-tight m-0 mt-1.5 truncate text-[11px] font-normal text-white/45">
        {item.subtitle || item.appName}
      </p>
    </motion.div>
  );
}

function ActiveDownloadRow({
  item,
  chromeIconDataUrl,
  onCommand,
}: {
  item: ChromeDownloadItem;
  chromeIconDataUrl?: string | null;
  onCommand: (command: DownloadCommand) => void;
}) {
  const prefersReducedMotion = useReducedMotion();
  const isIndeterminate = item.totalBytes <= 0 || item.progress < 0;
  const pct = isIndeterminate ? 0 : Math.min(100, Math.max(0, item.progress));
  const iconUrl = item.appIconDataUrl ?? chromeIconDataUrl ?? null;

  const metaLine = item.paused
    ? `Paused · ${formatBytes(item.bytesReceived)}${
        item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)}` : ''
      }`
    : item.totalBytes > 0
      ? `${formatBytes(item.bytesReceived)} / ${formatBytes(item.totalBytes)} · ${formatSpeedBps(
          item.speedBps,
        )}${item.etaSec ? ` · ${formatEta(item.etaSec)}` : ''}`
      : `${formatBytes(item.bytesReceived)} · ${formatSpeedBps(item.speedBps)}`;

  return (
    <motion.div
      layout="position"
      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      className="px-4 py-2.5 long:px-[9px]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {iconUrl ? (
            <img
              src={iconUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-[18px] w-[18px] shrink-0 object-contain select-none"
            />
          ) : (
            <ArrowCircleDown
              size={16}
              weight="fill"
              className={`shrink-0 ${item.paused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'}`}
              aria-hidden="true"
            />
          )}
          <span className="truncate text-[13px] font-medium text-white/95">{item.filename}</span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!isIndeterminate && (
            <span
              className={`tabular-nums-tight mr-0.5 text-[11.5px] font-semibold ${
                item.paused ? 'text-[#FF9F0A]' : 'text-[#0A84FF]'
              }`}
            >
              {pct}%
            </span>
          )}

          <button
            type="button"
            onClick={() =>
              onCommand({
                action: item.paused ? 'resume' : 'pause',
                downloadId: item.id,
              })
            }
            aria-label={item.paused ? `Resume ${item.filename}` : `Pause ${item.filename}`}
            title={item.paused ? 'Resume' : 'Pause'}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.08] text-white/85 transition-colors hover:bg-white/[0.15] hover:text-white"
          >
            {item.paused ? (
              <Play size={11} weight="fill" aria-hidden="true" />
            ) : (
              <Pause size={11} weight="fill" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onCommand({ action: 'cancel', downloadId: item.id })}
            aria-label={`Cancel ${item.filename}`}
            title="Cancel download"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.08] text-white/60 transition-colors hover:bg-[#FF453A]/20 hover:text-[#FF453A]"
          >
            <X size={11} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Progress Track */}
      <div className="dl-indeterminate-track relative mt-2 h-[5px] w-full overflow-hidden rounded-full bg-white/12">
        <progress
          className="visually-hidden"
          max={100}
          value={isIndeterminate ? undefined : pct}
          aria-label={`${item.filename} download progress`}
        />
        {isIndeterminate ? (
          <div
            aria-hidden="true"
            className={`dl-indeterminate-bar h-full rounded-full ${
              item.paused ? 'bg-[#FF9F0A]/75' : 'bg-[#0A84FF]'
            }`}
          />
        ) : (
          <motion.div
            aria-hidden="true"
            initial={false}
            animate={{ width: `${pct}%` }}
            transition={prefersReducedMotion ? { duration: 0.05 } : { duration: 0.25, ease: 'easeOut' }}
            className={`h-full rounded-full ${item.paused ? 'bg-[#FF9F0A]/75' : 'bg-[#0A84FF]'}`}
          />
        )}
      </div>

      <p className="tabular-nums-tight m-0 mt-1.5 truncate text-[11px] font-normal text-white/45">
        {metaLine}
      </p>
    </motion.div>
  );
}

function FinishedDownloadRow({
  item,
  chromeIconDataUrl,
  onCommand,
}: {
  item: ChromeDownloadItem;
  chromeIconDataUrl?: string | null;
  onCommand: (command: DownloadCommand) => void;
}) {
  const isComplete = item.state === 'complete';
  const sizeBytes = item.totalBytes > 0 ? item.totalBytes : item.bytesReceived;
  const iconUrl = item.appIconDataUrl ?? chromeIconDataUrl ?? null;

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14 }}
      className="flex items-center justify-between gap-2 px-4 py-2 long:px-[9px]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {iconUrl ? (
          <img
            src={iconUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-[18px] w-[18px] shrink-0 object-contain select-none"
          />
        ) : isComplete ? (
          <CheckCircle size={15} weight="fill" className="shrink-0 text-[#30D158]" aria-hidden="true" />
        ) : (
          <WarningCircle size={15} weight="fill" className="shrink-0 text-[#FF453A]" aria-hidden="true" />
        )}
        <span className="truncate text-[12.5px] font-medium text-white/95">{item.filename}</span>
        {sizeBytes > 0 && (
          <span className="tabular-nums-tight shrink-0 text-[11px] font-normal text-white/40 long:hidden">
            {formatBytes(sizeBytes)}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {isComplete && (
          <>
            <button
              type="button"
              onClick={() => onCommand({ action: 'open', downloadId: item.id })}
              className="h-6 cursor-pointer rounded-full border-0 bg-white/12 px-2 text-[11px] font-medium text-white/90 transition-colors hover:bg-white/20"
            >
              Open
            </button>
            <button
              type="button"
              onClick={() => onCommand({ action: 'showInFolder', downloadId: item.id })}
              aria-label={`Show ${item.filename} in folder`}
              title="Show in folder"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.08] text-white/75 transition-colors hover:bg-white/[0.16] hover:text-white"
            >
              <FolderOpen size={12} weight="fill" aria-hidden="true" />
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => onCommand({ action: 'dismiss', downloadId: item.id })}
          aria-label={`Dismiss ${item.filename}`}
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white/90"
        >
          <X size={12} weight="bold" aria-hidden="true" />
        </button>
      </div>
    </motion.div>
  );
}

function HistoryPage({
  active,
  notifications,
  now,
  clock,
  clearClass,
  header,
  onOpen,
  onBack,
}: Pick<InboxPanelProps, 'active' | 'notifications' | 'now' | 'clock'> & {
  clearClass: string;
  header: (title: string, count: string, buttons: ReactNode, back: ReactNode) => ReactNode;
  onOpen: (id: string) => void;
  onBack: () => void;
}) {
  const { history, clear } = useNotifHistory(notifications);
  useEscape(active, onBack);
  const count = history?.items.length ?? 0;
  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-[20px] bg-[#0E0E11] long:h-full long:flex-row">
      {header(
        'Past 48 hours',
        count ? `${count} ${count === 1 ? 'notification' : 'notifications'}` : '',
        count > 0 && (
          <button type="button" onClick={clear} className={clearClass}>
            Clear<span className="hidden long:inline"> history</span>
          </button>
        ),
        <span className="-ml-2 flex long:-my-1">
          <TopButton label="Back to the inbox" onClick={onBack}>
            <CaretLeft size={15} weight="bold" aria-hidden="true" />
          </TopButton>
        </span>,
      )}
      <NotifHistory history={history} now={now} clock={clock} onOpen={onOpen} />
    </div>
  );
}

export function InboxPanel({
  active,
  notifications,
  downloads,
  nativeProgress,
  chromeIconDataUrl,
  inlineRepliesEnabled = true,
  now,
  clock,
  onDismiss,
  onActivateNotification,
  onReplyNotification,
  onClearAll,
  onDownloadCommand,
  onFocusNativeProgress,
  onDismissNativeProgress,
}: InboxPanelProps) {
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const clearCascadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearCascadeTimerRef.current !== null) {
        clearTimeout(clearCascadeTimerRef.current);
      }
    };
  }, []);
  const activeDownloads = useMemo(
    () => downloads.items.filter((d) => d.state === 'in_progress'),
    [downloads.items],
  );
  const finishedDownloads = useMemo(
    () => downloads.items.filter((d) => d.state !== 'in_progress'),
    [downloads.items],
  );
  const activeNative = useMemo(
    () => nativeProgress.filter((p) => p.state !== 'complete'),
    [nativeProgress],
  );
  const finishedNative = useMemo(
    () => nativeProgress.filter((p) => p.state === 'complete'),
    [nativeProgress],
  );
  const visibleDownloads = useMemo(
    () => [...activeDownloads, ...finishedDownloads],
    [activeDownloads, finishedDownloads],
  );
  const visibleTransfersCount = visibleDownloads.length + nativeProgress.length;

  const totalInboxItems = visibleTransfersCount + notifications.length;
  const canClear =
    notifications.length > 0 || finishedDownloads.length > 0 || finishedNative.length > 0;

  const handleClear = () => {
    if (clearingAll) return;
    const commitClear = () => {
      if (notifications.length > 0) {
        void onClearAll();
      }
      for (const item of finishedDownloads) {
        onDownloadCommand({ action: 'dismiss', downloadId: item.id });
      }
      for (const item of finishedNative) {
        onDismissNativeProgress(item.id);
      }
    };
    if (notifications.length === 0) {
      commitClear();
      return;
    }
    setReplyingId(null);
    setClearingAll(true);
    const totalMs = Math.max(0, notifications.length - 1) * 85 + 290;
    clearCascadeTimerRef.current = setTimeout(() => {
      clearCascadeTimerRef.current = null;
      commitClear();
      setClearingAll(false);
    }, totalMs);
  };

  const header = (title: string, count: string, buttons: ReactNode, back?: ReactNode) => (
    <div className="flex shrink-0 items-center justify-between gap-2 py-1.5 pl-4 pr-2.5 long:w-[158px] long:flex-col long:items-start long:pt-3.5 long:pr-0 long:pb-3">
      <span className="block min-w-0">
        <span className="flex items-center gap-1">
          {back}
          <span
            className={`whitespace-nowrap text-[13px] font-semibold leading-tight tracking-[-0.015em] text-white/95 long:tracking-[-0.025em] ${back ? 'long:text-[15px]' : 'long:text-[17px]'}`}
          >
            {title}
          </span>
        </span>
        <span className="mt-1 hidden text-[11.5px] font-medium text-white/60 long:block">{count}</span>
      </span>
      <span className="flex min-h-7 items-center gap-1 long:-ml-0.5">{buttons}</span>
    </div>
  );
  const clearClass =
    'cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] font-medium text-white/55 transition-colors hover:bg-[#1A1A1E] hover:text-white/95 disabled:cursor-default disabled:opacity-40 long:h-7 long:bg-white/[0.08] long:px-3 long:text-[11.5px] long:text-white/95';

  if (showHistory) {
    return (
      <HistoryPage
        active={active}
        notifications={notifications}
        now={now}
        clock={clock}
        clearClass={clearClass}
        header={header}
        onOpen={onActivateNotification}
        onBack={() => setShowHistory(false)}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-[20px] bg-[#0E0E11] long:h-full long:flex-row">
      {header(
        'Inbox',
        totalInboxItems ? `${totalInboxItems} ${totalInboxItems === 1 ? 'item' : 'items'}` : '',
        <>
          {canClear && (
            <button type="button" disabled={clearingAll} onClick={handleClear} className={clearClass}>
              Clear<span className="hidden long:inline"> all</span>
            </button>
          )}
          <TopButton label="History of the past 48 hours" onClick={() => setShowHistory(true)}>
            <ClockCounterClockwise size={16} weight="bold" aria-hidden="true" />
          </TopButton>
        </>,
      )}

      {totalInboxItems === 0 ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="flex flex-col items-center justify-center gap-1.5 pt-3 pb-8 text-center long:flex-1 long:py-6"
        >
          <Tray size={24} weight="duotone" className="text-white/32" aria-hidden="true" />
          <p className="m-0 text-[12px] font-medium text-white/32">All caught up</p>
        </motion.div>
      ) : (
        <div className="island-scroll flex min-h-0 flex-1 flex-col overflow-y-auto long:pr-[7px]">
          {/* Pinned Active & Recent Chrome Downloads + Native File Operations */}
          <AnimatePresence initial={false}>
            {visibleTransfersCount > 0 && (
              <motion.div
                key="downloads-section"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className={`shrink-0 overflow-hidden ${
                  notifications.length > 0 ? 'border-b border-white/[0.05]' : ''
                }`}
              >
                <div className="divide-y divide-white/[0.05] long:grid long:grid-cols-2">
                  <AnimatePresence initial={false}>
                    {activeNative.map((item) => (
                      <NativeProgressRow
                        key={item.id}
                        item={item}
                        onFocus={onFocusNativeProgress}
                        onDismiss={onDismissNativeProgress}
                      />
                    ))}
                    {activeDownloads.map((item) => (
                      <ActiveDownloadRow
                        key={item.id}
                        item={item}
                        chromeIconDataUrl={chromeIconDataUrl}
                        onCommand={onDownloadCommand}
                      />
                    ))}
                    {finishedNative.map((item) => (
                      <NativeProgressRow
                        key={item.id}
                        item={item}
                        onFocus={onFocusNativeProgress}
                        onDismiss={onDismissNativeProgress}
                      />
                    ))}
                    {finishedDownloads.map((item) => (
                      <FinishedDownloadRow
                        key={item.id}
                        item={item}
                        chromeIconDataUrl={chromeIconDataUrl}
                        onCommand={onDownloadCommand}
                      />
                    ))}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Unified iOS-Style Clickable Notification Feed */}
          {notifications.length > 0 && (
            <ul className="m-0 list-none p-0 long:grid long:grid-cols-2">
              <AnimatePresence initial={false}>
                {notifications.map((item, idx) => {
                  const isGmail =
                    item.siteCategory === 'gmail' ||
                    item.appName.trim().toLowerCase() === 'gmail';
                  const gmailSender = isGmail
                    ? (item.title && item.title.trim().toLowerCase() !== 'gmail' ? item.title.trim() : 'Gmail')
                    : '';
                  const gmailSubject = isGmail ? (item.emailSubject || '').trim() : '';
                  const gmailRawSnippet = isGmail ? (item.emailSnippet || '').trim() : '';
                  let gmailCleanedSnippet = gmailRawSnippet;
                  if (isGmail && gmailSubject && gmailCleanedSnippet) {
                    if (gmailCleanedSnippet.toLowerCase().startsWith(gmailSubject.toLowerCase())) {
                      gmailCleanedSnippet = gmailCleanedSnippet
                        .slice(gmailSubject.length)
                        .replace(/^[\s\-–—:]+/, '')
                        .trim();
                    }
                  } else if (isGmail && gmailCleanedSnippet) {
                    gmailCleanedSnippet = gmailCleanedSnippet.replace(/^[\s\-–—:]+/, '').trim();
                  }
                  const gmailSnippet = isGmail
                    ? gmailCleanedSnippet &&
                      gmailCleanedSnippet.toLowerCase() !== gmailSubject.toLowerCase()
                      ? gmailCleanedSnippet
                      : !gmailSubject && item.body && item.body.trim().toLowerCase() !== gmailSender.toLowerCase()
                        ? item.body.trim()
                        : ''
                    : '';
                  const gmailMonogramSrc = (gmailSender || 'M').trim();
                  const gmailMonogram = (
                    gmailMonogramSrc.toLowerCase() === 'gmail' ? 'M' : gmailMonogramSrc.charAt(0)
                  ).toUpperCase();
                  const useSiteIcon = Boolean(
                    item.appIconDataUrl || (item.isChrome && !item.siteDomain && chromeIconDataUrl),
                  );
                  const resolvedIcon =
                    item.appIconDataUrl ?? (item.isChrome && !item.siteDomain ? chromeIconDataUrl : null) ?? '';
                  const rightThumb = item.imageDataUrl ?? item.thumbnailBase64 ?? null;
                  const buttons = notifButtons(item, inlineRepliesEnabled);
                  const isMessaging =
                    !isGmail &&
                    (Boolean(item.canReply) ||
                      item.siteCategory === 'whatsapp' ||
                      item.siteCategory === 'instagram' ||
                      item.siteCategory === 'telegram' ||
                      item.siteCategory === 'snapchat');
                  const titleLower = item.title.trim().toLowerCase();
                  const isGenericTitle =
                    titleLower.length === 0 ||
                    titleLower === item.appName.trim().toLowerCase() ||
                    titleLower === 'instagram' ||
                    titleLower === 'messages' ||
                    titleLower === 'notifications' ||
                    titleLower === 'whatsapp' ||
                    titleLower === 'telegram';
                  const isRealSender = !isGenericTitle;
                  const showAvatarBadgeLayout =
                    isRealSender && (Boolean(item.avatarDataUrl) || isMessaging);
                  const monogramInitial = (item.title.trim().charAt(0) || item.appName.charAt(0) || '?').toUpperCase();
                  const cascadeDelaySec = (notifications.length - 1 - idx) * 0.085;

                  return (
                    <motion.li
                      key={item.id}
                      layout="position"
                      initial={{ opacity: 0, y: -4 }}
                      animate={
                        clearingAll
                          ? { opacity: 0, y: 8, scale: 0.97 }
                          : { opacity: 1, y: 0, scale: 1 }
                      }
                      exit={{
                        opacity: 0,
                        scale: 0.96,
                        y: -4,
                        transition: CARD_EXIT_TRANSITION,
                      }}
                      transition={
                        clearingAll
                          ? { duration: 0.28, delay: cascadeDelaySec, ease: [0.22, 1, 0.36, 1] }
                          : CARD_TRANSITION
                      }
                      whileTap={clearingAll ? undefined : { scale: 0.985 }}
                      onClick={() => {
                        if (!clearingAll) onActivateNotification(item.id);
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (!clearingAll && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onActivateNotification(item.id);
                        }
                      }}
                      className={`group flex cursor-pointer ${
                        isGmail ? 'items-center' : 'items-start'
                      } gap-3 px-4 py-3 transition-colors hover:bg-white/[0.04] long:min-h-[72px] long:items-center long:gap-2.5 long:px-[9px] long:py-2 ${
                        idx === notifications.length - 1 ? '' : 'border-b border-white/[0.05]'
                      }`}
                    >
                      <div className={`${isGmail ? '' : 'mt-0.5 '}shrink-0`}>
                        {isGmail ? (
                          resolvedIcon ? (
                            <img
                              src={resolvedIcon}
                              alt=""
                              aria-hidden="true"
                              draggable={false}
                              className="h-[32px] w-[32px] rounded-[8px] object-contain select-none"
                            />
                          ) : (
                            <SiteBadge
                              size="lg"
                              category="gmail"
                              badgeRingColor="#0E0E11"
                            />
                          )
                        ) : showAvatarBadgeLayout ? (
                          <div className="relative h-[38px] w-[38px]">
                            {item.avatarDataUrl ? (
                              <img
                                src={item.avatarDataUrl}
                                alt=""
                                aria-hidden="true"
                                draggable={false}
                                className="h-[38px] w-[38px] rounded-full object-cover select-none"
                              />
                            ) : (
                              <div
                                aria-hidden="true"
                                className="flex h-[38px] w-[38px] items-center justify-center rounded-full bg-[#1E1E22] text-[15px] font-semibold text-white/85 select-none"
                              >
                                {monogramInitial}
                              </div>
                            )}
                            {resolvedIcon && (
                              <span
                                aria-hidden="true"
                                className="absolute -right-0.5 -bottom-0.5 flex h-[16px] w-[16px] items-center justify-center overflow-hidden rounded-[4.5px] bg-[#0E0E11]"
                                style={{ boxShadow: '0 0 0 2px #0E0E11' }}
                              >
                                <img
                                  src={resolvedIcon}
                                  alt=""
                                  draggable={false}
                                  className="h-[16px] w-[16px] rounded-[4px] object-contain select-none"
                                />
                              </span>
                            )}
                          </div>
                        ) : useSiteIcon && resolvedIcon ? (
                          <img
                            src={resolvedIcon}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="h-[36px] w-[36px] rounded-[10px] object-contain select-none"
                          />
                        ) : (
                          <SiteBadge
                            size="lg"
                            category={item.siteCategory}
                            thumbnailBase64={item.thumbnailBase64}
                            badgeRingColor="#0E0E11"
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1 long:grid long:grid-cols-[minmax(0,1fr)_auto] long:items-center long:gap-x-2">
                        <div className="flex items-center justify-between gap-2 long:col-span-2">
                          <p
                            className={`m-0 truncate leading-tight ${
                              isGmail
                                ? 'text-[13.5px] font-bold tracking-[-0.01em] text-white'
                                : 'text-[13.5px] font-semibold tracking-[-0.015em] text-white/95'
                            }`}
                          >
                            {isGmail ? gmailSender : item.title}
                          </p>
                          <div className="flex shrink-0 items-center gap-1">
                            <span className="tabular-nums-tight text-[11px] font-medium leading-none text-white/40">
                              {formatRelativeTime(item.timestamp, now)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onDismiss(item.id);
                              }}
                              aria-label={`Dismiss "${isGmail ? gmailSender : item.title}"`}
                              className="flex h-5 w-5 shrink-0 long:hidden long:group-focus-within:flex long:group-hover:flex cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/32 opacity-0 transition-all hover:bg-[#1A1A1E] hover:text-white/95 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                            >
                              <X size={12} weight="bold" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {isGmail ? (
                          <>
                            {gmailSubject && (
                              <p className="m-0 mt-0.5 truncate text-[12.5px] font-medium leading-snug text-white/82 long:col-span-2">
                                {gmailSubject}
                              </p>
                            )}
                            {gmailSnippet && (
                              <p className="m-0 mt-[1px] truncate text-[12px] font-normal leading-snug text-white/55 long:col-span-2">
                                {gmailSnippet}
                              </p>
                            )}
                          </>
                        ) : (
                          <p className="m-0 mt-0.5 line-clamp-2 text-[12.5px] leading-snug text-white/75">
                            {item.body}
                          </p>
                        )}

                        {buttons.any && replyingId !== item.id && (
                          <NotifButtons
                            id={item.id}
                            buttons={buttons}
                            onReply={() => setReplyingId(item.id)}
                            className="flex-wrap long:col-span-2 long:mt-1"
                          />
                        )}

                        {inlineRepliesEnabled && item.canReply && item.replyMeta && (
                          <div className="long:col-span-2">
                            <InlineReplyComposer
                              notificationId={item.id}
                              senderName={item.replyMeta.senderName}
                              isOpen={replyingId === item.id}
                              onReply={onReplyNotification}
                              onOpenChat={() => onActivateNotification(item.id)}
                              onClose={() => setReplyingId((cur) => (cur === item.id ? null : cur))}
                            />
                          </div>
                        )}
                      </div>

                      {isGmail ? (
                        item.senderIconDataUrl ? (
                          <span
                            aria-hidden="true"
                            className="flex h-[36px] w-[36px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/[0.08]"
                          >
                            <img
                              src={item.senderIconDataUrl}
                              alt=""
                              draggable={false}
                              className="h-full w-full rounded-full object-cover select-none"
                            />
                          </span>
                        ) : (
                          <div
                            aria-hidden="true"
                            className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full bg-white/[0.10] text-[13px] font-semibold text-white/90 select-none"
                          >
                            {gmailMonogram}
                          </div>
                        )
                      ) : (
                        rightThumb && !item.avatarDataUrl && (showAvatarBadgeLayout || useSiteIcon) && (
                          <img
                            src={rightThumb}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="mt-1 h-[38px] w-[38px] shrink-0 rounded-[8px] object-cover"
                          />
                        )
                      )}
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
