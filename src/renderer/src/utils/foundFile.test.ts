import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastFolder, markMatches, whenChanged } from './foundFile.ts';

test('says when a file was changed', () => {
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
  const now = at(2026, 12, 25, 1);
  assert.equal(whenChanged(at(2026, 12, 25, 0), now), 'today');
  assert.equal(whenChanged(at(2026, 12, 24, 23), now), 'yesterday');
  assert.equal(whenChanged(at(2026, 12, 21), now), 'Monday');
  assert.equal(whenChanged(at(2026, 12, 2), now), '2 December');
  assert.equal(whenChanged(at(2025, 12, 25), now), '25 December 2025');
});

test('marks what was typed', () => {
  assert.deepEqual(markMatches('Goa Trip (1).jpg', 'trip (1)'), ['Goa ', 'Trip', ' ', '(1)', '.jpg']);
  assert.deepEqual(markMatches('invoice.pdf', 'in invoice'), ['', 'invoice', '.pdf']);
  assert.deepEqual(markMatches('a.txt', ' '), ['a.txt']);
});

test('names the folder', () => {
  assert.equal(lastFolder({ folder: 'Documents\\Trips' }), 'Trips');
  assert.equal(lastFolder({ folder: 'C:\\' }), 'C:');
  assert.equal(lastFolder({ folder: '' }), 'Your folder');
});
