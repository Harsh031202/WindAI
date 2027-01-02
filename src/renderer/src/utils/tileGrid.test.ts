import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeGaps, fillHoles, overlap, pageCount, putTile, readTiles, settle, type Placed } from './tileGrid.ts';

const GRID = { cols: 4, rows: 4 };
const tile = (id: string, page: number, col: number, row: number, w: number, h: number): Placed => ({
  id,
  page,
  col,
  row,
  w,
  h,
});
/** How page 1 starts. */
const HOME = [
  tile('wifi', 0, 0, 0, 1, 2),
  tile('bluetooth', 0, 1, 0, 1, 2),
  tile('brightness', 0, 0, 2, 2, 1),
  tile('sound', 0, 0, 3, 2, 1),
  tile('big', 0, 2, 0, 2, 4),
];
const at = (tiles: Placed[], id: string) => {
  const { page, col, row } = tiles.find((t) => t.id === id)!;
  return [page, col, row];
};
const check = (tiles: Placed[], count: number) => {
  assert.equal(tiles.length, count);
  for (const a of tiles) {
    assert.ok(a.col >= 0 && a.row >= 0 && a.col + a.w <= GRID.cols && a.row + a.h <= GRID.rows);
    assert.ok(!tiles.some((b) => a !== b && overlap(a, b)), `${a.id} lies on another tile`);
  }
};

test('two tiles of one size change places', () => {
  const next = putTile(HOME, { ...HOME[0], col: 1 }, GRID);
  check(next, 5);
  assert.deepEqual([at(next, 'wifi'), at(next, 'bluetooth')], [[0, 1, 0], [0, 0, 0]]);
  assert.deepEqual(at(next, 'big'), [0, 2, 0]);
});

test('a full page turns round before a tile has to leave it', () => {
  const next = putTile(HOME, { ...HOME[4], col: 0 }, GRID);
  check(next, 5);
  assert.equal(pageCount(next), 1);
  const small = putTile(HOME, { ...HOME[0], col: 3 }, GRID);
  check(small, 5);
  assert.deepEqual([at(small, 'wifi'), at(small, 'big')], [[0, 3, 0], [0, 0, 0]]);
});

test('without room one tile goes to another page', () => {
  const bigger = putTile(HOME, { ...HOME[0], w: 2, h: 4 }, GRID);
  check(bigger, 5);
  assert.deepEqual(at(bigger, 'wifi'), [0, 0, 0]);
  assert.equal(pageCount(bigger), 2);
  // Coming from page 2, the tile in the way takes its place there.
  const two = [...HOME, tile('mic', 1, 3, 2, 1, 2)];
  const swapped = putTile(two, { ...two[5], page: 0, col: 0, row: 0 }, GRID);
  check(swapped, 6);
  assert.deepEqual([at(swapped, 'mic'), at(swapped, 'wifi')], [[0, 0, 0], [1, 0, 0]]);
});

test('a tile at the edge moves back until it fits', () => {
  const next = putTile([tile('mic', 0, 3, 3, 1, 1)], tile('mic', 0, 3, 3, 1, 2), GRID);
  assert.deepEqual(at(next, 'mic'), [0, 3, 2]);
});

test('a new tile takes the first free spot, else a new page', () => {
  assert.deepEqual(at([settle(HOME, tile('mic', 0, 0, 0, 1, 2), 0, GRID)], 'mic'), [1, 0, 0]);
  const gap = HOME.filter((t) => t.id !== 'bluetooth');
  assert.deepEqual(at([settle(gap, tile('mic', 0, 0, 0, 1, 2), 0, GRID)], 'mic'), [0, 1, 0]);
  // From page 2 on, but back on page 1 before opening a third one.
  const two = [...gap, tile('stats', 1, 0, 0, 4, 4)];
  assert.deepEqual(at([settle(two, tile('mic', 0, 0, 0, 1, 2), 1, GRID)], 'mic'), [0, 1, 0]);
});

test('the others close up when a tile is removed', () => {
  const names = ['night', 'dark', 'quiet', 'mic', 'awake', 'hotspot', 'shot', 'record'];
  const page = names.map((id, i) => tile(id, 0, i % 4, i < 4 ? 0 : 2, 1, 2));
  const left = page.filter(({ id }) => id !== 'dark' && id !== 'awake');
  const next = fillHoles(left, 0, GRID);
  check(next, 6);
  const order = ['night', 'quiet', 'mic', 'hotspot', 'shot', 'record'];
  assert.deepEqual(order.map((id) => at(next, id)), [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [0, 0, 2], [0, 1, 2]]);
});

test('a hole its own page cannot fill is filled from the next one', () => {
  const two = [...HOME.slice(1), tile('night', 1, 0, 0, 1, 2), tile('dark', 1, 1, 0, 1, 2)];
  const next = fillHoles(two, 0, GRID);
  check(next, 6);
  assert.deepEqual(
    ['bluetooth', 'night', 'dark', 'big'].map((id) => at(next, id)),
    [[0, 0, 0], [0, 1, 0], [1, 0, 0], [0, 2, 0]],
  );
  // Nothing fits, so the next page is left as it is.
  const wide = [...HOME.slice(1), tile('stats', 1, 1, 1, 2, 2)];
  assert.deepEqual(at(fillHoles(wide, 0, GRID), 'stats'), [1, 1, 1]);
  assert.deepEqual(at(fillHoles([tile('mic', 1, 2, 2, 1, 1)], 0, GRID), 'mic'), [0, 2, 2]);
});

test('an empty page closes', () => {
  assert.deepEqual(at(closeGaps([HOME[0], tile('mic', 2, 0, 0, 1, 1)]), 'mic'), [1, 0, 0]);
});

test('a saved layout is only taken as far as it makes sense', () => {
  const sizes = (id: string) => (id === 'gone' ? null : ([[1, 2], [2, 1], [2, 4]] as const));
  assert.equal(readTiles(null, GRID, sizes), null);
  assert.equal(readTiles('{"a":1}', GRID, sizes), null);
  assert.deepEqual(readTiles(JSON.stringify(HOME), GRID, sizes), HOME);
  assert.deepEqual(readTiles('[]', GRID, sizes), []);
  const odd = [
    HOME[0],
    null,
    { ...HOME[0], id: 'on top of it' },
    { ...HOME[0], id: 'gone', col: 2 },
    { ...HOME[0], id: 'outside', col: 4 },
    { ...HOME[0], id: 'odd size', col: 3, w: 1, h: 1 },
    { ...HOME[0], id: 'text', col: '3' },
  ];
  assert.deepEqual(readTiles(JSON.stringify(odd), GRID, sizes), [HOME[0]]);
});
