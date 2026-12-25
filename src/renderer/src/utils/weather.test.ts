import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { formatHour, formatTemperature, WEATHER_CODES, weatherLook } from './weather.ts';
import { SCENES } from './weatherScenes.ts';

test('every weather has a picture, by day and by night', () => {
  for (const code of [...WEATHER_CODES, 12345]) {
    for (const day of [true, false]) {
      const { icon } = weatherLook(code, day);
      assert.ok(SCENES[icon], `${code}: ${icon}`);
      for (const { part } of SCENES[icon]) {
        const file = new URL(`../../public/weather/${part}.png`, import.meta.url);
        assert.ok(part === 'glow' || existsSync(file), `${icon}: ${part}`);
      }
    }
  }
});

test('temperatures and hours follow the settings', () => {
  assert.equal(formatTemperature(-0.4, 'celsius'), '0°C');
  assert.equal(formatTemperature(21.4, 'fahrenheit'), '71°F');
  assert.equal(formatHour('2026-12-24T00:00', '12h'), '12 AM');
  assert.equal(formatHour('2026-12-24T13:00', '12h'), '1 PM');
  assert.equal(formatHour('2026-12-24T09:00', '24h'), '09:00');
});
