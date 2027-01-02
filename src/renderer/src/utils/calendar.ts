import type { AppSettings, CalendarEvent, CalendarProblem } from '@shared/types';
import { formatClockParts } from './time.ts';

/** Today and the days after it. `DAYS` in calendar.rs is the same number. */
export const DAYS = 60;
const MINUTE = 60_000;
type Clock = AppSettings['clockFormat'];

/** Midnight at the start of that day, or of one some days later. */
export function dayStart(ms: number, later = 0): number {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + later);
  return day.getTime();
}

/** The 1st of that month, or of one some months later. */
export function monthStart(ms: number, later = 0): number {
  const day = new Date(ms);
  return new Date(day.getFullYear(), day.getMonth() + later, 1).getTime();
}

/** Every day in the weeks of that month. Weeks start on Sunday (0) to Saturday (6). */
export function monthDays(ms: number, weekStart: number): number[] {
  const first = monthStart(ms);
  const before = (new Date(first).getDay() - weekStart + 7) % 7;
  const length = new Date(new Date(monthStart(ms, 1)).setDate(0)).getDate();
  const cells = Math.ceil((before + length) / 7) * 7;
  return Array.from({ length: cells }, (_, i) => dayStart(first, i - before));
}

export function formatTime(ms: number, clock: Clock): string {
  const { hhmm, ampm } = formatClockParts(ms, { clockFormat: clock });
  return ampm ? `${hhmm} ${ampm}` : hhmm;
}

export function dayName(ms: number, now: number): string {
  const day = dayStart(ms);
  if (day === dayStart(now)) return 'Today';
  if (day === dayStart(now, 1)) return 'Tomorrow';
  if (day === dayStart(now, -1)) return 'Yesterday';
  return formatClockParts(day).dateLabel;
}

/** What happens on that day, whole days first. */
export function eventsOn(events: CalendarEvent[], day: number): CalendarEvent[] {
  const next = dayStart(day, 1);
  return events
    .filter((e) => e.start < next && (e.end > day || e.start >= day))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
}

/** The next one with a time today; without one, whatever comes first. */
export function nextEvent(events: CalendarEvent[], now: number): CalendarEvent | null {
  const coming = events.filter((e) => e.end > now || e.start >= now);
  const today = coming.find((e) => !e.allDay && e.start >= dayStart(now) && e.start < dayStart(now, 1));
  return today ?? coming[0] ?? null;
}

/** Like "4:30 PM, in 38 min". */
export function whenLabel({ start, end, allDay }: CalendarEvent, now: number, clock: Clock): string {
  if (allDay) return `${dayName(Math.max(start, now), now)}, all day`;
  if (start <= now) return end <= dayStart(now, 1) ? `Now, until ${formatTime(end, clock)}` : 'Now';
  const time = formatTime(start, clock);
  if (start >= dayStart(now, 1)) return `${dayName(start, now)}, ${time}`;
  const minutes = Math.ceil((start - now) / MINUTE);
  return `${time}, in ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}`;
}

/** The same for a tile with room for one word or two, like "4:30 PM", "Fri" or "Jan 14". */
export function whenShort({ start, allDay }: CalendarEvent, now: number, clock: Clock): string {
  if (start <= now) return allDay ? 'Today' : 'Now';
  if (start < dayStart(now, 1)) return formatTime(start, clock);
  const date: Intl.DateTimeFormatOptions =
    start < dayStart(now, 7) ? { weekday: 'short' } : { month: 'short', day: 'numeric' };
  return new Date(start).toLocaleDateString('en-US', date);
}

/** When an event is on that one day, like "5:30 – 6:15 PM". Without its end it is shorter. */
export function timeOn({ start, end, allDay }: CalendarEvent, day: number, clock: Clock, withEnd = true): string {
  const next = dayStart(day, 1);
  if (allDay || (start < day && end >= next)) return 'All day';
  if (start < day) return `Until ${formatTime(end, clock)}`;
  const [from, to] = [formatTime(start, clock), formatTime(end, clock)];
  if (!withEnd || end > next || end === start) return from;
  const sameHalf = from.slice(-3) === to.slice(-3) && clock === '12h';
  return `${sameHalf ? from.slice(0, -3) : from} – ${to}`;
}

/** Where a new event starts: the next full hour today, 9:00 on any other day. */
export function newEventTime(day: number, now: number): number {
  const at = new Date(day);
  at.setHours(day === dayStart(now) ? Math.min(new Date(now).getHours() + 1, 23) : 9);
  return at.getTime();
}

export const PROBLEMS: Record<CalendarProblem, string> = {
  badLink: 'That is not a link to a calendar. It starts with https://',
  offline: 'No connection. Try again in a moment.',
  gone: 'This link does not work. Copy the secret address again.',
  notCalendar: 'That page is not a calendar. Copy the secret address in iCal format.',
  notSaved: 'It could not be saved on this PC.',
};
