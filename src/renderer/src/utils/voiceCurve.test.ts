import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLOTS, shapeVoice } from './voiceCurve.ts';

const shaped = (history: Float32Array) => {
  const curve = new Float32Array(SLOTS);
  shapeVoice(history, curve);
  return [...curve];
};

test('silence is flat, and a loud voice stays inside the pill', () => {
  assert.ok(shaped(new Float32Array(SLOTS)).every((h) => h === 0));
  const loud = shaped(new Float32Array(SLOTS).fill(1));
  assert.ok(loud.every((h, i) => h > 0 && h <= 1 && (i === 0 || h <= loud[i - 1])));
});

test('a sudden sound has no hard edge', () => {
  const history = new Float32Array(SLOTS);
  history.fill(1, 0, 8);
  const curve = shaped(history);
  assert.ok(curve.every((h, i) => i === 0 || Math.abs(h - curve[i - 1]) < 0.12));
});
