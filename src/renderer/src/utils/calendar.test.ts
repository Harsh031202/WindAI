import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CalendarEvent } from '@shared/types';
import { dayName, dayStart, eventsOn, monthDays, monthStart, newEventTime, nextEvent, timeOn, whenLabel, whenShort } from './calendar.ts';

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const event = (title: string, start: number, end: number, allDay = false): CalendarEvent => ({
  id: title,
  calendar: 'c',
  title,
  start,
  end,
  allDay,
});
const now = at(29, 15, 52);
const trip = event('Trip', at(28), at(31), true);
const lunch = event('Lunch', at(29, 12), at(29, 13));
const review = event('Review', at(29, 16, 30), at(29, 17, 15));
const party = event('Party', at(31, 22), at(32, 3));
const all = [trip, lunch, review, party];
const titles = (events: CalendarEvent[]) => events.map((e) => e.title);

test('every day lists what happens on it, also what began before', () => {
  assert.deepEqual(titles(eventsOn([lunch, trip, review], at(29))), ['Trip', 'Lunch', 'Review']);
  assert.deepEqual(titles(eventsOn(all, at(30))), ['Trip']);
  assert.deepEqual(titles(eventsOn(all, at(31))), ['Party']);
  assert.deepEqual(titles(eventsOn(all, at(32))), ['Party']);
  // One without a length still counts on its day, also at midnight.
  assert.deepEqual(titles(eventsOn([event('Dot', at(30), at(30))], at(30))), ['Dot']);
});

test('the tile shows the next event with a time today before anything else', () => {
  assert.equal(nextEvent(all, now), review);
  assert.equal(nextEvent([trip, lunch, party], now), trip);
  assert.equal(nextEvent([lunch], now), null);
  // It stays while it goes on.
  assert.equal(nextEvent(all, at(29, 17)), review);
});

test('says when an event is, on both clocks', () => {
  assert.equal(whenLabel(review, now, '12h'), '4:30 PM, in 38 min');
  assert.equal(whenLabel(review, at(29, 9), '24h'), '16:30, in 8 h');
  assert.equal(whenLabel(review, at(29, 17), '12h'), 'Now, until 5:15 PM');
  assert.equal(whenLabel(party, at(31, 23), '12h'), 'Now');
  assert.equal(whenLabel(trip, now, '12h'), 'Today, all day');
  assert.equal(whenLabel(party, at(30, 9), '12h'), 'Tomorrow, 10:00 PM');
  assert.equal(whenLabel(party, now, '24h'), 'Thu, Dec 31, 22:00');
  assert.equal(timeOn(party, at(31), '24h'), '22:00');
  assert.equal(timeOn(party, at(32), '24h'), 'Until 03:00');
  assert.equal(timeOn(review, at(29), '12h'), '4:30 – 5:15 PM');
  assert.equal(timeOn(review, at(29), '24h'), '16:30 – 17:15');
  assert.equal(timeOn(review, at(29), '12h', false), '4:30 PM');
  assert.equal(timeOn(event('Call', at(29, 11), at(29, 12)), at(29), '12h'), '11:00 AM – 12:00 PM');
  assert.equal(timeOn(event('Dot', at(29, 11), at(29, 11)), at(29), '12h'), '11:00 AM');
  assert.equal(timeOn(trip, at(29), '24h'), 'All day');
});

test('days go on over the end of the year', () => {
  assert.equal(dayStart(now, 3), new Date(2027, 0, 1).getTime());
  assert.equal(dayName(dayStart(now, 3), now), 'Fri, Jan 1');
  assert.equal(dayName(dayStart(now, 1), now), 'Tomorrow');
});

test('a month shows whole weeks, from the day weeks start on', () => {
  const span = (ms: number, weekStart: number) => {
    const days = monthDays(ms, weekStart);
    return [days.length, new Date(days[0]).toDateString(), new Date(days.at(-1)!).toDateString()];
  };
  assert.deepEqual(span(now, 0), [35, 'Sun Nov 29 2026', 'Sat Jan 02 2027']);
  assert.deepEqual(span(now, 1), [35, 'Mon Nov 30 2026', 'Sun Jan 03 2027']);
  // February 2026 fills four weeks, May 2027 needs six.
  assert.deepEqual(span(new Date(2026, 1, 28).getTime(), 0), [28, 'Sun Feb 01 2026', 'Sat Feb 28 2026']);
  assert.deepEqual(span(new Date(2027, 4, 9).getTime(), 0), [42, 'Sun Apr 25 2027', 'Sat Jun 05 2027']);
});

test('months change from any day, also from the 31st', () => {
  assert.equal(monthStart(at(31), 2), new Date(2027, 1, 1).getTime());
  assert.equal(monthStart(at(31), -1), new Date(2026, 10, 1).getTime());
});

test('a new event stays on the day it was asked for', () => {
  assert.equal(newEventTime(at(29), now), at(29, 16));
  assert.equal(newEventTime(at(29), at(29, 23, 40)), at(29, 23));
  assert.equal(newEventTime(at(30), now), at(30, 9));
});

test('a small tile says when in a word or two', () => {
  assert.equal(whenShort(review, now, '12h'), '4:30 PM');
  assert.equal(whenShort(review, at(29, 17), '12h'), 'Now');
  assert.equal(whenShort(trip, now, '12h'), 'Today');
  assert.equal(whenShort(party, now, '12h'), 'Thu');
  assert.equal(whenShort(event('Later', at(45), at(45)), now, '12h'), 'Jan 14');
});
