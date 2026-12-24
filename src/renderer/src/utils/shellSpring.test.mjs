// Run: node --test src/renderer/src/utils/shellSpring.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepSpring } from './shellSpring.ts';

function run(hz, seconds) {
  let [x, v, min] = [-284, 0, 0];
  for (let i = 0; i < hz * seconds; i++) {
    [x, v] = stepSpring(x, v, 1 / hz);
    min = Math.max(min, x);
  }
  return { x, v, overshoot: min / 284 };
}

test('same curve at every refresh rate', () => {
  const ref = run(60, 0.1).x;
  for (const hz of [120, 240, 480]) assert.ok(Math.abs(run(hz, 0.1).x - ref) < 1e-6, `${hz} Hz`);
});

test('subtle overshoot, then below the rest thresholds within 0.7 s', () => {
  const { x, v, overshoot } = run(144, 0.7);
  assert.ok(overshoot > 0.015 && overshoot < 0.05, `overshoot ${overshoot}`);
  assert.ok(Math.abs(x) < 0.05 && Math.abs(v) < 1, `x=${x} v=${v}`);
});
