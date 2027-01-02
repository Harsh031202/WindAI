import { useEffect, useRef, useState } from 'react';
import { CalendarDots, CaretLeft, CaretRight, LinkSimple, Plus, Rows, Trash, X } from '@phosphor-icons/react';
import type { Agenda, AppSettings, CalendarEvent, CalendarProblem } from '@shared/types';
import {
  dayName,
  DAYS,
  dayStart,
  eventsOn,
  formatTime,
  monthDays,
  monthStart,
  newEventTime,
  nextEvent,
  PROBLEMS,
  timeOn,
  whenLabel,
  whenShort,
} from '@renderer/utils/calendar';
import {
  addCalendar,
  getCalendar,
  getCalendarDays,
  openGoogleCalendar,
  removeCalendar,
  syncCalendar,
} from '../../tauriBridge';
import { CalendarPage } from './CalendarPage';
import { CardButton } from './ControlCard';
import { TopButton, useEscape } from './TileParts';
import type { BigLook } from './tileList';

const FRESH_MS = 5 * 60_000;
/** A new event was started in the browser, so it can come in any moment. */
const HURRY_MS = 10 * 60_000;
const HURRIED_MS = 30_000;
const MONTHLY_STORAGE_KEY = 'windai.calendarMonthly';
const COLORS = ['#4C9BFF', '#FF9F45', '#C07BFF', '#3DD169', '#FF6B8B'];

/** Where weeks start for the language of the PC, 0 is Sunday. */
const WEEK_START = (() => {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number } };
  return (locale.getWeekInfo?.().firstDay ?? 7) % 7;
})();

// Kept while the island is closed, so it never opens empty.
let last: Agenda | null = null;
let lastDay = 0;
let askedAt = 0;
let hurryUntil = 0;

/** Reads what is saved, then asks the calendars unless that was just done. */
export async function readCalendar(onStep?: () => void): Promise<void> {
  const today = dayStart(Date.now());
  if (!last || lastDay !== today) {
    last = await getCalendar().catch(() => last);
    lastDay = today;
    onStep?.();
  }
  const fresh = Date.now() < hurryUntil ? HURRIED_MS : FRESH_MS;
  if (!last?.calendars.length || Date.now() - askedAt < fresh) return;
  askedAt = Date.now();
  last = await syncCalendar().catch(() => last);
  onStep?.();
}

interface CalendarTileProps {
  active: boolean;
  settings: AppSettings;
  look: BigLook;
  /** Where the tile is while it is not open, as the open one is larger. */
  place: React.CSSProperties;
  /** Over the whole control center. */
  wide: boolean;
  onWide: (wide: boolean) => void;
  onInputFocusChange: (focused: boolean) => void;
}

export function CalendarTile({ active, settings, look, place, wide, onWide, onInputFocusChange }: CalendarTileProps) {
  const long = settings.islandShape === 'length';
  const clock = settings.clockFormat;
  const [, draw] = useState(0);
  const [linking, setLinking] = useState(false);
  const [monthly, setMonthly] = useState(() => localStorage.getItem(MONTHLY_STORAGE_KEY) === 'true');
  /** Null is today. */
  const [picked, setPicked] = useState<number | null>(null);
  /** What the month on screen holds, once it is read. */
  const [monthEvents, setMonthEvents] = useState<CalendarEvent[] | null>(null);
  if (!wide && linking) setLinking(false);
  if (!wide && picked !== null) setPicked(null);
  const daysRef = useRef<HTMLDivElement | null>(null);
  const moveFocus = useRef(false);

  useEffect(() => {
    if (!active) return;
    const load = () => {
      draw((n) => n + 1); // the minutes until the next event
      void readCalendar(() => draw((n) => n + 1));
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [active]);

  const close = () => onWide(false);
  useEscape(wide, close);

  const now = Date.now();
  const { calendars, events, updatedAt } = last ?? { calendars: [], events: [], updatedAt: null };
  const connected = calendars.length > 0;
  const next = nextEvent(events, now);
  const today = new Date(now);
  const weekday = (ms: number) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short' });
  const colorOf = (id: string) => COLORS[Math.max(0, calendars.findIndex((c) => c.id === id)) % COLORS.length];

  const day = picked ?? dayStart(now);
  const month = monthDays(day, WEEK_START);
  const [from, to] = [month[0], dayStart(month[month.length - 1], 1)];
  useEffect(() => {
    if (!wide || !monthly) return setMonthEvents(null);
    let live = true;
    void getCalendarDays(from, to)
      .then((found) => live && setMonthEvents(found))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wide, monthly, from, to, last]);

  /** A day page or a day of the month got chosen with the keys. */
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    daysRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }, [day]);

  /** How many day pages fit, and how wide one is with its gap. */
  const perView = 7;
  const PAGE = 55;
  useEffect(() => {
    const row = daysRef.current;
    if (!row || monthly) return;
    const at = Math.round((day - dayStart(now)) / 86_400_000);
    const first = Math.round(row.scrollLeft / PAGE);
    if (at < first || at >= first + perView) {
      row.scrollTo({ left: Math.floor(at / perView) * perView * PAGE, behavior: 'smooth' });
    }
  }, [wide, linking, monthly, day, perView]);

  const shown = monthly ? (monthEvents ?? events) : events;
  const listed = eventsOn(shown, day);
  const later = events.find((e) => e.start >= dayStart(day, 1));
  const problem = calendars.find((c) => c.problem)?.problem;
  const trouble =
    problem === 'offline'
      ? `Offline${updatedAt ? `, from ${dayStart(updatedAt) === dayStart(now) ? formatTime(updatedAt, clock) : dayName(updatedAt, now)}` : ''}`
      : 'A link stopped working';

  const inRow = (at: number) => at >= dayStart(now) && at < dayStart(now, DAYS);
  const onArrows = (e: React.KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ...(monthly && { ArrowUp: -7, ArrowDown: 7 }) }[e.key];
    if (!by) return;
    e.preventDefault();
    const at = dayStart(day, by);
    if (!monthly && !inRow(at)) return;
    moveFocus.current = true;
    setPicked(at);
  };
  const turn = (by: number) => {
    if (!monthly) {
      const at = Math.min(dayStart(now, DAYS - 1), Math.max(dayStart(now), dayStart(day, by * perView)));
      return setPicked(at);
    }
    const first = monthStart(day, by);
    setPicked(first === monthStart(now) ? null : first);
  };
  const show = (month: boolean) => {
    localStorage.setItem(MONTHLY_STORAGE_KEY, String(month));
    setMonthly(month);
    if (!month && !inRow(day)) setPicked(null);
  };
  const goToday = () => {
    setPicked(null);
    if (!monthly) daysRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
  };
  /** The colours of the calendars with something on that day. */
  const dots = (at: number) => (
    <i>
      {[...new Set(eventsOn(shown, at).map((e) => colorOf(e.calendar)))].slice(0, 4).map((color) => (
        <u key={color} style={{ backgroundColor: color }} />
      ))}
    </i>
  );
  const addEvent = () => {
    hurryUntil = Date.now() + HURRY_MS;
    openGoogleCalendar(newEventTime(day, Date.now()));
  };

  return (
    <>
      <div
        className="control-part absolute"
        style={place}
        data-gone={wide || undefined}
        inert={wide}
      >
        <button
          type="button"
          aria-label={`${today.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}. ${
            next ? `${next.title}, ${whenLabel(next, now, clock)}. ` : ''
          }Show the coming days`}
          onClick={() => {
            onWide(true);
            setLinking(false);
          }}
          style={{ transform: 'none' }}
          className="absolute inset-0 w-full cursor-pointer rounded-[inherit] border-0 bg-transparent p-0"
        />
        {look !== 'l' ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0">
            <span className={look === 's' ? 'absolute inset-x-0 top-1.5 flex justify-center' : 'absolute right-2 top-2'}>
              <CalendarPage weekday={weekday(now)} day={today.getDate()} size={look === 'm' ? 84 : long ? 92 : 68} />
            </span>
            {look === 'm' && (
              <p className="absolute left-3.5 top-3 m-0 text-[13px] font-semibold leading-4 tracking-[-0.01em] text-white/95">
                {today.toLocaleDateString('en-US', { month: 'long' })}
              </p>
            )}
            <div className={`absolute bottom-2 ${look === 's' ? 'inset-x-1.5 text-center' : 'bottom-[11px] left-3.5 w-[90px]'}`}>
              {look === 'm' && next && (
                <p className="m-0 truncate text-[13px] font-semibold leading-[17px] text-white/95">{next.title}</p>
              )}
              <p className="tabular-nums-tight m-0 truncate text-[11.5px] font-medium leading-4 text-white/65">
                {next ? whenShort(next, now, clock) : connected ? (look === 's' ? 'Free' : 'Nothing planned') : last && 'Connect'}
              </p>
            </div>
          </div>
        ) : (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <p className="absolute left-3.5 top-3 m-0 text-[13px] font-semibold leading-4 tracking-[-0.01em] text-white/95">
            {today.toLocaleDateString('en-US', { month: 'long' })}
          </p>
          <span className="absolute left-[33px] top-[22px] long:-top-0.5 long:left-auto long:right-0.5">
            <CalendarPage weekday={weekday(now)} day={today.getDate()} size={long ? 112 : 134} />
          </span>
          <div className="absolute inset-x-3.5 bottom-3 text-center long:bottom-[11px] long:text-left">
            {next ? (
              <>
                <p className="m-0 truncate text-[13px] font-semibold leading-[17px] text-white/95">{next.title}</p>
                <p className="tabular-nums-tight m-0 truncate text-[11.5px] font-medium leading-4 text-white/65">
                  {whenLabel(next, now, clock)}
                </p>
              </>
            ) : connected ? (
              <p className="m-0 text-[12px] font-medium leading-4 text-white/65">Nothing planned</p>
            ) : (
              last && (
                <p className="m-0 flex items-center justify-center gap-1.5 text-[12.5px] font-semibold leading-4 text-white/95 long:justify-start">
                  <LinkSimple size={14} weight="bold" />
                  Connect Google
                </p>
              )
            )}
          </div>
        </div>
        )}
      </div>

      <div
        className="control-part absolute right-0 top-0 h-[216px] w-[408px] long:h-[144px] long:w-[640px]"
        data-gone={!wide || undefined}
        inert={!wide}
      >
        {wide && linking ? (
          <Links
            calendars={calendars}
            colorOf={colorOf}
            onChange={(agenda) => {
              last = agenda;
              askedAt = Date.now();
              draw((n) => n + 1);
            }}
            onDone={() => setLinking(false)}
            onInputFocusChange={onInputFocusChange}
          />
        ) : (
          <>
            <div
              className={`absolute inset-x-0 top-2 flex h-7 items-center pl-2 pr-2 long:top-1.5 ${monthly ? 'long:left-[246px]' : ''}`}
            >
              <TopButton label="Earlier" disabled={!monthly && day === dayStart(now)} onClick={() => turn(-1)}>
                <CaretLeft size={13} weight="bold" aria-hidden="true" />
              </TopButton>
              <TopButton label="Later" disabled={!monthly && day === dayStart(now, DAYS - 1)} onClick={() => turn(1)} style={{ marginLeft: -4 }}>
                <CaretRight size={13} weight="bold" aria-hidden="true" />
              </TopButton>
              <button
                type="button"
                title="Back to today"
                onClick={goToday}
                className="h-7 min-w-0 cursor-pointer truncate border-0 bg-transparent px-1 text-[14.5px] font-semibold tracking-[-0.02em] text-white/95"
              >
                {monthly
                  ? new Date(day).toLocaleDateString('en-US', { month: long ? 'short' : 'long', year: 'numeric' })
                  : dayName(day, now)}
              </button>
              {!monthly && listed.length > 0 && (
                <span className="shrink-0 pl-1 text-[12px] font-medium text-white/60">
                  {listed.length} {listed.length === 1 ? 'event' : 'events'}
                </span>
              )}
              <div role="group" aria-label="View" className="ml-auto mr-1 flex shrink-0 rounded-full bg-white/[0.08] p-0.5">
                {[false, true].map((month) => {
                  const Icon = month ? CalendarDots : Rows;
                  return (
                    <button
                      key={String(month)}
                      type="button"
                      aria-label={month ? 'Month' : 'Days'}
                      title={month ? 'Month' : 'Days'}
                      aria-pressed={monthly === month}
                      onClick={() => show(month)}
                      className="flex h-[22px] cursor-pointer items-center rounded-full border-0 bg-transparent px-2.5 text-[11.5px] font-semibold text-white/65 hover:text-white aria-pressed:bg-white/[0.18] aria-pressed:text-white long:px-[7px]"
                    >
                      <span className="long:hidden">{month ? 'Month' : 'Days'}</span>
                      <Icon size={14} weight="bold" aria-hidden="true" className="hidden long:block" />
                    </button>
                  );
                })}
              </div>
              <TopButton label={connected ? 'Connected calendars' : 'Connect Google'} onClick={() => setLinking(true)}>
                <LinkSimple size={15} weight="bold" aria-hidden="true" />
              </TopButton>
              <TopButton label="New event in Google Calendar" onClick={addEvent}>
                <Plus size={15} weight="bold" aria-hidden="true" />
              </TopButton>
              <TopButton label="Close" onClick={close}>
                <X size={15} weight="bold" aria-hidden="true" />
              </TopButton>
            </div>

            {wide && monthly && (
              <div
                key={month[0]}
                ref={daysRef}
                role="group"
                aria-label="Days of the month"
                data-six={month.length > 35 || undefined}
                onKeyDown={onArrows}
                className="calendar-month calendar-in absolute bottom-2 left-2.5 top-[42px] w-[236px] long:bottom-2 long:top-2.5"
              >
                {month.slice(0, 7).map((at) => (
                  <span key={weekday(at)} aria-hidden="true">
                    {weekday(at)[0]}
                  </span>
                ))}
                {month.map((at) => (
                  <button
                    key={at}
                    type="button"
                    aria-label={dayName(at, now)}
                    aria-pressed={at === day}
                    aria-current={at === dayStart(now) ? 'date' : undefined}
                    data-other={monthStart(at) !== monthStart(day) || undefined}
                    tabIndex={at === day ? 0 : -1}
                    onClick={() => setPicked(at)}
                  >
                    <b>{new Date(at).getDate()}</b>
                    {dots(at)}
                  </button>
                ))}
              </div>
            )}

            {wide && !monthly && (
              <div
                ref={daysRef}
                role="group"
                aria-label="Days"
                onKeyDown={onArrows}
                className="calendar-days absolute left-2.5 top-[37px] h-[72px] w-[387px] long:top-[35px] long:h-[98px]"
              >
                {Array.from({ length: DAYS }, (_, i) => {
                  const start = dayStart(now, i);
                  const first = i > 0 && start === monthStart(start);
                  return (
                    <button
                      key={start}
                      type="button"
                      aria-label={dayName(start, now)}
                      aria-pressed={start === day}
                      aria-current={i === 0 ? 'date' : undefined}
                      data-first={first || undefined}
                      tabIndex={start === day ? 0 : -1}
                      onClick={() => setPicked(start)}
                      className="calendar-day"
                    >
                      <span>{first ? new Date(start).toLocaleDateString('en-US', { month: 'short' }) : weekday(start)}</span>
                      <b>{new Date(start).getDate()}</b>
                      {dots(start)}
                    </button>
                  );
                })}
              </div>
            )}

            <div
              key={`${monthly} ${day}`}
              className={`calendar-list calendar-in island-scroll absolute bottom-0 right-0 overflow-y-auto pb-2 pr-3.5 long:top-[40px] ${
                monthly ? 'left-[258px] top-[42px] long:left-[264px]' : 'left-0 top-[113px] pl-3.5 long:left-[409px] long:pl-0'
              }`}
            >
              {monthly && (
                <p className="m-0 truncate pb-1.5 text-[12px] font-semibold leading-[15px] text-white/95 long:hidden">{dayName(day, now)}</p>
              )}
              {problem && <p className="m-0 pb-1.5 text-[11.5px] font-medium leading-[15px] text-[#FFB340]">{trouble}</p>}
              {listed.map((event) => (
                <div
                  key={event.id}
                  title={event.title}
                  className="calendar-event"
                  data-all-day={event.allDay || undefined}
                  data-past={(!event.allDay && event.end <= now && event.start < now) || undefined}
                  data-stacked={(monthly && !long) || undefined}
                  style={{ '--event': colorOf(event.calendar) } as React.CSSProperties}
                >
                  <b>{event.title}</b>
                  <span>{timeOn(event, day, clock, !long)}</span>
                </div>
              ))}
              {connected && listed.length === 0 && (
                <p className="m-0 pb-2 pt-1 text-[12px] font-medium leading-4 text-white/60">
                  Nothing planned{!monthly && later && '. Next up:'}
                </p>
              )}
              {listed.length === 0 && !monthly && later && (
                <button
                  type="button"
                  title={later.title}
                  className="calendar-event"
                  style={{ '--event': colorOf(later.calendar) } as React.CSSProperties}
                  onClick={() => setPicked(dayStart(later.start))}
                >
                  <b>{later.title}</b>
                  <span>{dayName(later.start, now)}</span>
                </button>
              )}
              {last && !connected && (
                <div className="pt-1">
                  <p className="m-0 pb-2.5 text-[12px] font-medium leading-4 text-white/65">See your events from Google Calendar here.</p>
                  <CardButton primary onClick={() => setLinking(true)}>
                    Connect Google
                  </CardButton>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}

/** Pasting a calendar's link, and the calendars that are connected. */
function Links({
  calendars,
  colorOf,
  onChange,
  onDone,
  onInputFocusChange,
}: {
  calendars: Agenda['calendars'];
  colorOf: (id: string) => string;
  onChange: (agenda: Agenda) => void;
  onDone: () => void;
  onInputFocusChange: (focused: boolean) => void;
}) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CalendarProblem | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      onInputFocusChange(false);
    };
  }, []);

  const add = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await addCalendar(link));
      if (live.current) onDone();
    } catch (e) {
      const known = typeof e === 'string' && e in PROBLEMS ? (e as CalendarProblem) : 'offline';
      if (live.current) setProblem(known);
    } finally {
      if (live.current) setBusy(false);
    }
  };
  const remove = (id: string) =>
    void removeCalendar(id)
      .then(onChange)
      .catch(() => live.current && setProblem('notSaved'));

  return (
    <div className="absolute inset-0 flex flex-col p-3 long:py-2.5">
      <form
        className="flex shrink-0 items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (link.trim() && !busy) void add();
        }}
      >
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full bg-white/[0.1] px-3 text-white/70">
          <LinkSimple size={15} weight="bold" aria-hidden="true" />
          <input
            autoFocus
            value={link}
            placeholder="Paste the secret address in iCal format"
            aria-label="Calendar link"
            spellCheck={false}
            autoComplete="off"
            maxLength={2000}
            onChange={(e) => {
              setLink(e.target.value);
              setProblem(null);
            }}
            onFocus={() => onInputFocusChange(true)}
            onBlur={() => onInputFocusChange(false)}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] font-medium text-white/95 outline-none"
          />
        </label>
        <CardButton primary submit disabled={busy || !link.trim()}>
          {busy ? 'Adding…' : 'Add'}
        </CardButton>
        <TopButton label="Back" onClick={onDone}>
          <X size={15} weight="bold" aria-hidden="true" />
        </TopButton>
      </form>
      {problem && (
        <p role="alert" className="m-0 px-3 pt-2 text-[12px] font-medium leading-4 text-[#FFB340]">
          {PROBLEMS[problem]}
        </p>
      )}
      <div className="island-scroll control-rows mt-1.5 min-h-0 flex-1 overflow-y-auto pb-3">
        {calendars.map((calendar) => (
          <div key={calendar.id} className="flex h-9 items-center gap-2.5 pl-3">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: colorOf(calendar.id) }}
            />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-white/95">
              {calendar.name}
              {calendar.problem && (
                <span className="ml-2 text-white/60">
                  {calendar.problem === 'offline' ? 'Offline' : 'Link stopped working'}
                </span>
              )}
            </span>
            <TopButton label={`Disconnect ${calendar.name}`} onClick={() => remove(calendar.id)}>
              <Trash size={15} weight="bold" aria-hidden="true" />
            </TopButton>
          </div>
        ))}
        <div className="flex items-center gap-3 px-3 pt-2 text-[12px] font-medium leading-[1.45] text-white/65">
          <p className="m-0 min-w-0 flex-1">
            In Google Calendar’s settings, click your calendar, then <b className="font-semibold text-white/95">Integrate calendar</b>,
            and copy the <b className="font-semibold text-white/95">secret address in iCal format</b>.
          </p>
          <CardButton onClick={() => openGoogleCalendar(null)}>Open settings</CardButton>
        </div>
      </div>
    </div>
  );
}
