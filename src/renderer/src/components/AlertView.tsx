import {
  Alarm,
  Check,
  CheckCircle,
  ClockClockwise,
  FolderOpen,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { formatBytes } from '@renderer/utils/time';
import type { AlertPayload, DownloadCommand } from '@shared/types';
import { AgentLogo } from './AgentLogo';
import { SiteBadge } from './SiteBadge';

interface AlertViewProps {
  alert: AlertPayload;
  chromeIconDataUrl?: string | null;
  antigravityIconDataUrl?: string | null;
  onCompleteReminder: (todoId: string) => void;
  onSnoozeReminder: (todoId: string) => void;
  onDownloadCommand: (command: DownloadCommand) => void;
  onDismiss: () => void;
  onOpenContext: () => void;
}

export function AlertView({
  alert,
  chromeIconDataUrl,
  antigravityIconDataUrl,
  onCompleteReminder,
  onSnoozeReminder,
  onDownloadCommand,
  onDismiss,
  onOpenContext,
}: AlertViewProps) {
  const isReminder = alert.kind === 'reminder';
  const isBuild = alert.kind === 'build';
  const isDownload = alert.kind === 'download';
  const isNativeProgress = alert.kind === 'native_progress';
  const isChromeNotification = alert.kind === 'notification' && alert.isChrome;

  if (isNativeProgress) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex h-[80px] w-[384px] items-center gap-2.5 px-3 py-2.5 long:h-11 long:w-[560px] long:gap-2.5 long:px-2 long:py-0"
      >
        <button
          type="button"
          onClick={onOpenContext}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
        >
          {alert.appIconDataUrl ? (
            <img
              src={alert.appIconDataUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-[28px] w-[28px] shrink-0 object-contain select-none"
            />
          ) : (
            <span className="flex h-[40px] w-[40px] long:h-7 long:w-7 shrink-0 items-center justify-center rounded-full bg-[#30D158]/15">
              <CheckCircle size={20} weight="fill" className="text-[#30D158]" aria-hidden="true" />
            </span>
          )}

          <span className="flex min-w-0 flex-1 flex-col justify-center long:flex-row long:items-baseline long:justify-start long:gap-2">
            <span className="truncate text-[13.5px] long:max-w-[60%] long:shrink-0 font-semibold leading-tight tracking-[-0.015em] text-[#30D158]">
              {alert.appName} Complete
            </span>
            <span className="mt-0.5 truncate text-[11.5px] font-normal leading-tight text-white/60">
              {alert.title}
            </span>
          </span>
        </button>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss alert"
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1C1C1E] text-white/55 transition-colors hover:bg-[#2C2C2E] hover:text-white/95"
        >
          <X size={13} weight="bold" aria-hidden="true" />
        </button>
      </div>
    );
  }

  if (isDownload) {
    const isComplete = alert.state === 'complete';
    const sizeLabel = alert.totalBytes > 0 ? formatBytes(alert.totalBytes) : '';
    const dlIcon = alert.appIconDataUrl ?? chromeIconDataUrl ?? null;

    return (
      <div
        role="status"
        aria-live="polite"
        className="flex h-[80px] w-[384px] items-center gap-2.5 px-3 py-2.5 long:h-11 long:w-[560px] long:gap-2.5 long:px-2 long:py-0"
      >
        <button
          type="button"
          onClick={onOpenContext}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
        >
          {dlIcon ? (
            <img
              src={dlIcon}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-[28px] w-[28px] shrink-0 object-contain select-none"
            />
          ) : (
            <span
              className={`flex h-[40px] w-[40px] long:h-7 long:w-7 shrink-0 items-center justify-center rounded-full ${
                isComplete ? 'bg-[#30D158]/15' : 'bg-[#FF453A]/15'
              }`}
            >
              {isComplete ? (
                <CheckCircle size={20} weight="fill" className="text-[#30D158]" aria-hidden="true" />
              ) : (
                <WarningCircle size={20} weight="fill" className="text-[#FF453A]" aria-hidden="true" />
              )}
            </span>
          )}

          <span className="flex min-w-0 flex-1 flex-col justify-center long:flex-row long:items-baseline long:justify-start long:gap-2">
            <span className="truncate text-[13.5px] long:max-w-[60%] long:shrink-0 font-semibold leading-tight tracking-[-0.015em] text-white/95">
              {isComplete ? 'Download Complete' : 'Download Interrupted'}
            </span>
            <span className="tabular-nums-tight mt-0.5 flex min-w-0 items-center text-[11.5px] font-normal leading-tight text-white/55">
              <span className="truncate">{alert.filename}</span>
              {sizeLabel && <span className="shrink-0 whitespace-pre">{` · ${sizeLabel}`}</span>}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {isComplete && (
            <>
              <button
                type="button"
                onClick={() => {
                  onDownloadCommand({ action: 'open', downloadId: alert.downloadId });
                  onDismiss();
                }}
                className="h-7 cursor-pointer rounded-full border-0 bg-white/14 px-2.5 text-[11.5px] font-semibold text-white/95 transition-colors hover:bg-white/22"
              >
                Open
              </button>
              <button
                type="button"
                onClick={() => {
                  onDownloadCommand({ action: 'showInFolder', downloadId: alert.downloadId });
                  onDismiss();
                }}
                aria-label="Show file in folder"
                title="Show in folder"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1C1C1E] text-white/80 transition-colors hover:bg-[#2C2C2E] hover:text-white"
              >
                <FolderOpen size={14} weight="fill" aria-hidden="true" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss alert"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1C1C1E] text-white/55 transition-colors hover:bg-[#2C2C2E] hover:text-white/95"
          >
            <X size={13} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  if (isBuild) {
    const isError = alert.state === 'error';
    const secondaryLine = alert.summary ? `${alert.summary} · What's next?` : "What's next?";
    const agIcon = alert.antigravityIconDataUrl ?? antigravityIconDataUrl ?? null;

    return (
      <div
        role="status"
        aria-live="polite"
        className="flex h-[84px] w-[392px] items-center gap-3 px-3.5 py-2.5 long:h-11 long:w-[560px] long:gap-2.5 long:px-2 long:py-0"
      >
        <button
          type="button"
          onClick={onOpenContext}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left outline-none"
        >
          {agIcon || alert.agent === 'claude' ? (
            <AgentLogo agent={alert.agent} iconDataUrl={agIcon} size={28} />
          ) : (
            <span
              className={`flex h-[38px] w-[38px] long:h-7 long:w-7 shrink-0 items-center justify-center rounded-full ${
                isError ? 'bg-[#FF453A]/15' : 'bg-[#30D158]/15'
              }`}
            >
              {isError ? (
                <WarningCircle size={20} weight="fill" className="text-[#FF453A]" aria-hidden="true" />
              ) : (
                <CheckCircle size={20} weight="fill" className="text-[#30D158]" aria-hidden="true" />
              )}
            </span>
          )}

          <span className="flex min-w-0 flex-1 flex-col justify-center long:flex-row long:items-baseline long:justify-start long:gap-2">
            <span className="truncate text-[14px] long:max-w-[60%] long:shrink-0 font-semibold leading-tight tracking-[-0.015em] text-white/95">
              {alert.title}
            </span>
            <span className="mt-0.5 truncate text-[12px] font-normal leading-tight text-white/58">
              {secondaryLine}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenContext}
            className="h-7 cursor-pointer rounded-full border-0 bg-white/14 px-3 text-[11.5px] font-semibold text-white/95 transition-colors hover:bg-white/22"
          >
            Open
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss alert"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1C1C1E] text-white/55 transition-colors hover:bg-[#2C2C2E] hover:text-white/95"
          >
            <X size={13} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  const sizeClass = isChromeNotification ? 'h-[78px] w-[372px]' : 'h-[74px] w-[364px]';

  const chromeEyebrow = isChromeNotification
    ? alert.siteDomain && alert.siteDomain !== alert.appName.toLowerCase()
      ? `${alert.appName} · ${alert.siteDomain}`
      : alert.appName
    : '';

  const subtitle = isReminder
    ? alert.subtitle
    : isChromeNotification
      ? alert.body
      : alert.appName && alert.appName !== alert.title
        ? `${alert.appName} · ${alert.body}`
        : alert.body;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center gap-3 p-3 long:h-11 long:w-[560px] long:gap-2.5 long:px-2 long:py-0 ${sizeClass}`}
    >
      <button
        type="button"
        onClick={onOpenContext}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left outline-none"
      >
        {isReminder ? (
          <span className="flex h-[44px] w-[44px] long:h-7 long:w-7 shrink-0 items-center justify-center rounded-full bg-[#1C1C1E]">
            <Alarm size={19} weight="fill" className="text-[#FF9F0A]" aria-hidden="true" />
          </span>
        ) : alert.avatarDataUrl ||
          (alert.kind === 'notification' &&
            (alert.siteCategory === 'whatsapp' ||
              alert.siteCategory === 'instagram' ||
              alert.siteCategory === 'telegram' ||
              alert.siteCategory === 'snapchat') &&
            !['instagram', 'messages', 'notifications', 'whatsapp', 'telegram'].includes(
              alert.title.trim().toLowerCase(),
            ) &&
            alert.title.trim().toLowerCase() !== alert.appName.trim().toLowerCase()) ? (
          <span className="relative h-[38px] w-[38px] long:h-7 long:w-7 shrink-0">
            {alert.avatarDataUrl ? (
              <img
                src={alert.avatarDataUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="h-[38px] w-[38px] long:h-7 long:w-7 rounded-full object-cover select-none"
              />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-[38px] w-[38px] long:h-7 long:w-7 items-center justify-center rounded-full bg-[#1E1E22] text-[15px] font-semibold text-white/85 select-none"
              >
                {(alert.title.trim().charAt(0) || alert.appName.charAt(0) || '?').toUpperCase()}
              </span>
            )}
            {(alert.appIconDataUrl ?? (isChromeNotification && !alert.siteDomain ? chromeIconDataUrl : null)) && (
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 flex h-[16px] w-[16px] items-center justify-center overflow-hidden rounded-[4.5px] bg-[#000000]"
                style={{ boxShadow: '0 0 0 2px #000000' }}
              >
                <img
                  src={alert.appIconDataUrl ?? chromeIconDataUrl ?? ''}
                  alt=""
                  draggable={false}
                  className="h-[16px] w-[16px] rounded-[4px] object-contain select-none"
                />
              </span>
            )}
          </span>
        ) : alert.appIconDataUrl || (isChromeNotification && !alert.siteDomain && chromeIconDataUrl) ? (
          <img
            src={alert.appIconDataUrl ?? chromeIconDataUrl ?? ''}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-[32px] w-[32px] long:h-7 long:w-7 shrink-0 rounded-[6px] object-contain select-none"
          />
        ) : (
          <SiteBadge
            size="lg"
            category={alert.siteCategory}
            thumbnailBase64={alert.thumbnailBase64}
            isAlert
            badgeRingColor="#000000"
          />
        )}

        <span className="flex min-w-0 flex-1 flex-col justify-center long:flex-row long:items-baseline long:justify-start long:gap-2">
          {isChromeNotification && chromeEyebrow && (
            <span className="truncate text-[10.5px] long:hidden font-medium leading-none tracking-[0.015em] text-white/48">
              {chromeEyebrow}
            </span>
          )}
          <span
            className={`${isChromeNotification ? 'mt-0.5' : ''} long:max-w-[60%] long:shrink-0 truncate text-[13px] font-semibold leading-tight tracking-[-0.015em] text-white/95`}
          >
            {alert.title}
          </span>
          <span
            className={`mt-0.5 truncate text-[12px] font-normal leading-tight ${
              isReminder ? 'text-[#FF9F0A]' : 'text-white/60'
            }`}
          >
            {subtitle}
          </span>
        </span>
      </button>

      {!isReminder &&
        (alert.imageDataUrl ?? alert.thumbnailBase64) &&
        (alert.avatarDataUrl || alert.appIconDataUrl || (isChromeNotification && chromeIconDataUrl)) && (
          <img
            src={alert.imageDataUrl ?? alert.thumbnailBase64 ?? ''}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-[36px] w-[36px] long:h-7 long:w-7 shrink-0 rounded-[8px] object-cover"
          />
        )}

      <div className="flex shrink-0 items-center gap-1.5">
        {isReminder ? (
          <>
            <button
              type="button"
              onClick={() => onCompleteReminder(alert.todoId)}
              aria-label="Complete reminder"
              className="flex h-8 w-8 long:h-7 long:w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#30D158]/20 text-[#30D158] transition-colors hover:bg-[#30D158]/30"
            >
              <Check size={15} weight="fill" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onSnoozeReminder(alert.todoId)}
              aria-label="Snooze reminder for 5 minutes"
              className="tabular-nums-tight flex h-8 long:h-7 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#1C1C1E] px-2.5 text-[11px] font-semibold text-[#FF9F0A] transition-colors hover:bg-[#2C2C2E]"
            >
              <ClockClockwise size={14} weight="fill" aria-hidden="true" />
              <span>5m</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss alert"
            className="flex h-8 w-8 long:h-7 long:w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1C1C1E] text-white/55 transition-colors hover:bg-[#2C2C2E] hover:text-white/95"
          >
            <X size={14} weight="bold" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
