import { useEffect, useState } from 'react';
import { dayName, dayStart, formatTime } from '@renderer/utils/calendar';
import type { AppSettings, NotificationHistory, NotificationItem } from '@shared/types';
import { SiteBadge } from './SiteBadge';

const PAGE = 40;

/** What there is to list, kept up to date while it is on screen. */
export function useNotifHistory(inbox: NotificationItem[]) {
  const [history, setHistory] = useState<NotificationHistory | null>(null);
  const load = () => window.islandAPI.getNotificationHistory().then(setHistory, () => {});
  useEffect(() => void load(), [inbox]);
  return { history, clear: () => void window.islandAPI.clearNotificationHistory().then(load) };
}

interface NotifHistoryProps {
  history: NotificationHistory | null;
  now: number;
  clock: AppSettings['clockFormat'];
  onOpen: (id: string) => void;
}

export function NotifHistory({ history, now, clock, onOpen }: NotifHistoryProps) {
  const [shown, setShown] = useState(PAGE);
  if (!history) return <div className="h-24" />;
  if (history.items.length === 0) {
    return (
      <p className="m-0 py-8 text-center text-[12px] font-medium text-white/50 long:m-auto">
        Nothing in the past 48 hours
      </p>
    );
  }
  const items = history.items.slice(0, shown);
  return (
    <div
      className="island-scroll min-h-0 flex-1 overflow-y-auto pb-2.5 long:pt-1.5 long:pr-[7px]"
      onScroll={({ currentTarget: el }) => {
        const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 200;
        if (atEnd && shown < history.items.length) setShown(shown + PAGE);
      }}
    >
      <ul className="m-0 list-none p-0 px-2 long:grid long:grid-cols-2 long:px-0">
        {items.flatMap((item, i) => {
          const icon = history.icons[item.appName];
          const day = dayStart(item.timestamp);
          const row = (
            <li key={item.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onOpen(item.id)}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[12px] border-0 bg-transparent px-2 py-[6px] text-left transition-colors hover:bg-white/[0.06]"
              >
                {icon ? (
                  <img
                    src={icon}
                    alt={item.appName}
                    title={item.appName}
                    draggable={false}
                    className="h-[28px] w-[28px] shrink-0 rounded-[7px] object-contain select-none"
                  />
                ) : (
                  <SiteBadge category={item.siteCategory} badgeRingColor="#0E0E11" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold leading-[17px] tracking-[-0.01em] text-white/95">
                      {item.title}
                    </span>
                    <span className="tabular-nums-tight shrink-0 text-[11px] font-medium text-white/50">
                      {formatTime(item.timestamp, clock)}
                    </span>
                  </span>
                  <span className="block truncate text-[12px] leading-[16px] text-white/60">
                    {item.emailSubject || item.body}
                  </span>
                </span>
              </button>
            </li>
          );
          if (i > 0 && day === dayStart(items[i - 1].timestamp)) return row;
          return [
            <li
              key={day}
              className={`px-2 pb-1 text-[11px] font-semibold text-white/50 long:col-span-2 ${i ? 'pt-2.5' : 'pt-0.5'}`}
            >
              {dayName(day, now)}
            </li>,
            row,
          ];
        })}
      </ul>
    </div>
  );
}
