import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useShelfStore } from './shelfStore.ts';

const text = { kind: 'text', title: 'hello', count: 1 } as const;
const square = () => useShelfStore.getState().square;

test('the square opens with a drag and closes when it ends anywhere', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { drag, hover, dropped } = useShelfStore.getState();

  drag(true);
  assert.equal(square(), 'open');
  drag(false); // let go somewhere else
  assert.equal(square(), null);

  drag(true);
  hover(text);
  hover(null); // over it and away again
  assert.equal(square(), 'open');
  mock.timers.tick(100);
  assert.equal(useShelfStore.getState().over, null);
  drag(false);
  assert.equal(square(), null);

  // The button goes up a moment before the drop is reported.
  drag(true);
  hover(text);
  drag(false);
  assert.equal(square(), 'open');
  dropped(true);
  assert.equal(square(), 'kept');
  hover(null);
  assert.equal(square(), 'kept');
  mock.timers.tick(1300);
  assert.equal(square(), null);

  // Escape above the island: no drop follows, only the pointer leaving.
  drag(true);
  hover(text);
  drag(false);
  hover(null);
  assert.equal(square(), null);

  // The same, noticed the other way round.
  drag(true);
  hover(text);
  hover(null);
  drag(false);
  assert.equal(square(), null);

  // Something that cannot be kept.
  drag(true);
  hover({ kind: 'none', title: '', count: 0 });
  drag(false);
  assert.equal(square(), null);

  // The next drag starts while the last thing is still landing.
  dropped(true);
  drag(true);
  mock.timers.tick(5000);
  assert.equal(square(), 'open');
  drag(false);

  // A drop that never reports back does not leave the square open.
  drag(true);
  hover(text);
  drag(false);
  mock.timers.tick(15_000);
  assert.equal(square(), null);
  mock.timers.reset();
});
