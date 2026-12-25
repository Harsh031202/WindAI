import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chargingGlimpse } from './charging.ts';

test('says whether the battery takes charge, and leaves an unknown level out', () => {
  const words = (level: number | null, charging: boolean) => {
    const { title, subtitle } = chargingGlimpse('a', level, charging);
    return [title, subtitle];
  };
  assert.deepEqual(words(64, true), ['Charging...', '64%']);
  assert.deepEqual(words(0, false), ['Plugged in', '0%']);
  assert.deepEqual(words(null, true), ['Charging...', undefined]);
});
