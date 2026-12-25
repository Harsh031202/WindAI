import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { isFocusing, MINUTE, splitTime, timeLeft, useFocusStore } from './focusStore.ts';

const timer = () => useFocusStore.getState();
const shown = () => Object.values(splitTime(timeLeft(timer()))).join(':');

test('the wheels go round in both directions without touching each other', () => {
  timer().stop();
  timer().turn('seconds', -1);
  timer().turn('minutes', -1);
  timer().turn('hours', -1);
  assert.equal(shown(), '99:59:59');
  timer().turn('seconds', 1);
  assert.equal(shown(), '99:59:0');
  timer().turn('hours', 1);
  timer().turn('minutes', 26);
  assert.equal(shown(), '0:25:0');
});

test('it runs, pauses, takes more or less time and stops', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  timer().stop();
  timer().start();
  assert.equal(isFocusing(timer()), false); // nothing set
  timer().add(-MINUTE);
  assert.equal(shown(), '0:0:0');
  timer().add(2 * MINUTE);
  timer().start();
  mock.timers.tick(30_500);
  assert.equal(shown(), '0:1:30');

  timer().add(MINUTE);
  assert.equal(shown(), '0:2:30');
  assert.equal(timer().total, 2 * MINUTE + 29_500);
  timer().add(-5 * MINUTE); // would leave nothing
  assert.equal(shown(), '0:2:30');

  timer().pause();
  mock.timers.tick(10 * MINUTE);
  assert.equal(shown(), '0:2:30');
  assert.equal(isFocusing(timer()), true);
  timer().start();
  mock.timers.tick(10 * MINUTE);
  assert.equal(shown(), '0:0:0');

  timer().stop();
  assert.deepEqual([isFocusing(timer()), timer().total], [false, 0]);
  mock.timers.reset();
});
