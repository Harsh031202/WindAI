import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MediaSessionItem } from '@shared/types';
import { cueAt, lyricSize, readLyrics, songOffset } from './lyrics.ts';
import { isMusicService, musicPlayersOn } from './musicSource.ts';

const cues = (synced: string) =>
  readLyrics({ synced, plain: null })?.cues?.map((c) => [Number(c.at.toFixed(2)), c.text]);

test('reads timed lines in order, a little early', () => {
  assert.deepEqual(cues('[ar:Somebody]\n[00:09.50]<00:09.50>two <00:10.00>words\n[00:05.90][01:00:50] again '), [
    [0, ''],
    [5, 'again'],
    [8.6, 'two words'],
    [14.4, ''], // nothing follows for long, so the line makes room
    [59.6, 'again'],
    [65, ''],
  ]);
});

test('keeps long breaks and leaves out short ones', () => {
  assert.deepEqual(cues('[00:01.90]a\n[00:03.00]\n[00:05.90]b\n[00:08.00]♪\n[00:14.90]c\n[00:16.00]'), [
    [0, ''],
    [1, 'a'],
    [5, 'b'],
    [8, ''],
    [14, 'c'],
    [16, ''],
  ]);
});

test('joins two voices, and never starts before the song', () => {
  assert.deepEqual(cues('[00:00.10]a\n[00:00.10]b\n[00:02.90]c\n[00:04.00]'), [
    [0, ''],
    [0, 'a b'],
    [2, 'c'],
    [4, ''],
  ]);
});

test('falls back to the words without times', () => {
  assert.deepEqual(readLyrics({ synced: null, plain: 'a\n\nb\n' }), { cues: null, plain: 'a\n\nb' });
  assert.deepEqual(readLyrics({ synced: '[by:x]\n[00:99:x]a', plain: null }), { cues: null, plain: 'a' });
  assert.equal(readLyrics({ synced: '[00:01.00]\n[00:09.00] ♪', plain: null }), null);
  assert.equal(readLyrics({ synced: null, plain: ' \n' }), null);
});

test('finds the line, and does not flicker back at its edge', () => {
  const lines = [0, 5, 9].map((at) => ({ at, text: 'x' }));
  assert.deepEqual([-1, 0, 4.9, 5, 99].map((s) => cueAt(lines, s, 0)), [0, 0, 0, 1, 2]);
  assert.equal(cueAt(lines, 4.8, 1), 1);
  assert.equal(cueAt(lines, 4.5, 1), 0);
  assert.equal(cueAt(lines, 1, 2), 0);
});

const session = (part: Partial<MediaSessionItem>) =>
  ({ id: 'chrome-tab:1', origin: 'chrome-ext', sourceType: 'spotify', sourceLabel: 'Spotify Web', ...part }) as MediaSessionItem;

test('smooths whole seconds, and follows jumps and pauses', () => {
  // The song really is at clock + 10.0; the page says so only in whole seconds.
  const told = (clock: number, song = clock + 10) =>
    session({ positionSec: Math.floor(song), lastUpdatedMs: clock * 1000 });
  let offset: number | null = null;
  for (const clock of [0.7, 1.7, 2.05, 3.05, 3.9, 4.6]) offset = songOffset(offset, told(clock));
  assert.ok(Math.abs(offset! - 9.95) < 0.001, String(offset));
  assert.equal(songOffset(offset, told(5, 60)), 55);
  assert.equal(songOffset(offset, told(5, 13)), 8);
  // Exact players are taken at their word.
  assert.equal(songOffset(9.9, session({ sourceType: 'ytmusic', positionSec: 12.5, lastUpdatedMs: 3000 })), 9.5);
});

test('lyrics are for music services only', () => {
  const is = (part: Partial<MediaSessionItem>) => isMusicService(session(part));
  assert.equal(is({}), true);
  assert.equal(is({ sourceType: 'ytmusic', sourceLabel: 'YT Music' }), true);
  assert.equal(is({ sourceType: 'youtube', sourceLabel: 'YouTube' }), false);
  assert.equal(is({ sourceType: 'web', sourceLabel: 'Netflix' }), false);
  assert.equal(is({ id: 'gsmtc:spotify.exe', origin: 'gsmtc', sourceLabel: 'Spotify' }), true);
  assert.equal(is({ id: 'gsmtc:chrome', origin: 'gsmtc', sourceType: 'other', sourceLabel: 'Chrome' }), false);
});

test('longer lines get smaller letters', () => {
  assert.deepEqual([10, 40, 80, 130].map((n) => lyricSize('a'.repeat(n))), ['l', 'm', 's', 'xs']);
  assert.equal(lyricSize('あ'.repeat(20)), 'm');
});

test('the music effect stays on the page of the song that plays', () => {
  const song = session({ sourceType: 'ytmusic', status: 'playing' });
  const video = session({ id: 'chrome-tab:2', sourceType: 'youtube', status: 'paused' });
  const app = session({ id: 'gsmtc:spotify.exe', origin: 'gsmtc', status: 'playing' });
  assert.ok(musicPlayersOn(song, [song, video], true).includes('chrome'));
  assert.deepEqual(musicPlayersOn(video, [song, video], true), []);
  assert.deepEqual(musicPlayersOn(null, [song], true), []);
  // With two songs at once only the one that is listened to counts.
  assert.deepEqual(musicPlayersOn(app, [song, app], true), ['spotify']);
  assert.deepEqual(musicPlayersOn(song, [song, app], true), []);
});
