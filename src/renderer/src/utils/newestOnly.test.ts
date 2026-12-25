import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newestOnly } from './newestOnly.ts';

test('skips values that were overtaken, never the last one, and survives a failure', async () => {
  const sent: number[] = [];
  const send = newestOnly(async (value: number) => {
    sent.push(value);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (value === 1) throw new Error('lost');
  });
  void send(1);
  void send(2);
  await send(3);
  assert.deepEqual(sent, [1, 3]);
  await send(4);
  assert.deepEqual(sent, [1, 3, 4]);
});
