import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppSettings, MediaSessionItem } from '@shared/types';
import { changedLooks, exampleFor, fadeFor, fitBeside, sceneFor, withLooks } from './tryOut.ts';

const base = {
  userName: 'Sam',
  islandSize: 100,
  islandShape: 'height',
  qualityPreset: 'custom',
  customGraphics: { glass: true, thump: true, mediaArt: 'card' },
  temperatureUnit: 'celsius',
  musicEffect: 'thump',
  glimpseDurationPreset: 'default',
  clockFormat: '24h',
  weatherCity: { name: 'Lisbon' },
} as AppSettings;
const scene = (part: object) => sceneFor(base, { ...base, ...part });
const look = (part: object) => ({ ...base.customGraphics, ...part });

test('each setting turns to the view that shows it', () => {
  assert.equal(scene({ islandSize: 120 }), null);
  assert.equal(scene({ islandSize: 120, temperatureUnit: 'fahrenheit' }), 'control');
  assert.equal(scene({ customGraphics: look({ glass: false }) }), null);
  assert.equal(scene({ customGraphics: look({ thump: false }) }), 'media');
  assert.equal(scene({ musicEffect: 'waves' }), 'media');
  assert.equal(scene({ glimpseDurationPreset: 'relaxed' }), 'popup');
  assert.equal(scene({ clockFormat: '12h' }), null);
  assert.equal(scene({ userName: 'Mara' }), null);
  assert.equal(scene({ weatherCity: { name: 'Lisbon' }, customGraphics: look({}) }), null);
});

test('an example plays when no real music can show the change', () => {
  const tab = (sourceType: string, status = 'playing') =>
    [{ id: '1', origin: 'chrome-ext', sourceType, sourceLabel: '', status }] as MediaSessionItem[];
  assert.equal(exampleFor(['musicEffect'], [], false), 'song');
  assert.equal(exampleFor(['musicEffect'], tab('ytmusic', 'paused'), false), 'song');
  assert.equal(exampleFor(['musicEffect'], tab('ytmusic'), false), null);
  assert.equal(exampleFor(['musicEffect'], tab('youtube'), false), 'song');
  assert.equal(exampleFor(['breatheWithYoutube'], tab('youtube'), false), null);
  assert.equal(exampleFor(['breatheWithYoutube'], tab('ytmusic'), true), 'video');
  assert.equal(exampleFor(['showLyrics'], tab('ytmusic'), false), 'song');
});

test('only looks are shown before Save', () => {
  const draft = { ...base, islandSize: 130, userName: 'Mara' };
  assert.deepEqual(changedLooks(base, draft), ['islandSize']);
  assert.equal(withLooks(base, draft).islandSize, 130);
  assert.equal(withLooks(base, draft).userName, 'Sam');
  assert.equal(fadeFor(['islandSize']), null);
  assert.equal(fadeFor(['islandShape', 'qualityPreset']), 'island');
  assert.equal(fadeFor(['islandShape']), 'content');
});

test('the island only shrinks where it would cover the settings', () => {
  const long = { ...base, islandShape: 'length', islandSize: 130 } as AppSettings;
  assert.equal(fitBeside(1536, long), 1);
  assert.equal(fitBeside(1280, base), 1);
  assert.ok(Math.abs(fitBeside(1280, long) * 664 * 1.3 - 616) < 1);
});
