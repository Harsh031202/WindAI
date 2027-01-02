/** One tile in the control center, measured in cells. */
export interface Placed {
  id: string;
  page: number;
  col: number;
  row: number;
  w: number;
  h: number;
  /** Only for an app the user picked. */
  name?: string;
}

export interface Grid {
  cols: number;
  rows: number;
}

export type Size = readonly [w: number, h: number];

/** How many arrangements are tried before a tile has to leave the page. */
const TRIES = 4000;

export const pageCount = (tiles: Placed[]): number =>
  Math.max(1, ...tiles.map((tile) => tile.page + 1));

export const overlap = (a: Placed, b: Placed): boolean =>
  a.page === b.page &&
  a.col < b.col + b.w &&
  b.col < a.col + a.w &&
  a.row < b.row + b.h &&
  b.row < a.row + a.h;

const isFree = (tile: Placed, others: Placed[]) => !others.some((other) => overlap(tile, other));

/** Every spot on a page the tile fits on, the closest to where it is first. */
function spots(tile: Placed, page: number, grid: Grid): Placed[] {
  const found: Placed[] = [];
  for (let row = 0; row + tile.h <= grid.rows; row++) {
    for (let col = 0; col + tile.w <= grid.cols; col++) found.push({ ...tile, page, col, row });
  }
  const far = (spot: Placed) => (spot.col - tile.col) ** 2 + (spot.row - tile.row) ** 2;
  return found.sort((a, b) => far(a) - far(b)); // equal ones stay in reading order
}

/** Finds a spot for all of `rest` on the page of `fixed`, or null. */
function arrange(fixed: Placed[], rest: Placed[], page: number, grid: Grid): Placed[] | null {
  let tries = TRIES;
  // The largest first, as they have the fewest spots.
  const order = [...rest].sort((a, b) => b.w * b.h - a.w * a.h);
  const next = (done: Placed[], i: number): Placed[] | null => {
    if (i === order.length) return done;
    for (const spot of spots(order[i], page, grid)) {
      if (tries-- <= 0) return null;
      if (!isFree(spot, done)) continue;
      const all = next([...done, spot], i + 1);
      if (all) return all;
    }
    return null;
  };
  return next(fixed, 0);
}

/** The first page with room, looking in this order: `from`, the ones after it, the ones before. */
export function settle(tiles: Placed[], tile: Placed, from: number, grid: Grid): Placed {
  const pages = pageCount(tiles);
  const order = Array.from({ length: pages }, (_, i) => (from + i) % pages);
  for (const page of [...order, pages]) {
    // From the top left, as it has no place of its own yet.
    const spot = spots({ ...tile, col: 0, row: 0 }, page, grid).find((s) => isFree(s, tiles));
    if (spot) return spot;
  }
  return tile; // cannot happen: a new page has room for every size
}

/** Puts one tile where it is wanted, in its new size, and has the others make room. */
export function putTile(tiles: Placed[], wanted: Placed, grid: Grid): Placed[] {
  const before = tiles.find((tile) => tile.id === wanted.id);
  const clamp = (n: number, last: number) => Math.min(Math.max(n, 0), last);
  const moved = {
    ...wanted,
    col: clamp(wanted.col, grid.cols - wanted.w),
    row: clamp(wanted.row, grid.rows - wanted.h),
  };
  const others = tiles.filter((tile) => tile.id !== moved.id);
  const elsewhere = others.filter((tile) => tile.page !== moved.page);
  const here = others.filter((tile) => tile.page === moved.page);
  const stay = here.filter((tile) => !overlap(tile, moved));
  const pushed = here.filter((tile) => overlap(tile, moved));

  const all =
    arrange([moved, ...stay], pushed, moved.page, grid) ??
    arrange([moved], here, moved.page, grid);
  if (all) return [...elsewhere, ...all];

  // Too full: tiles in the way go to another page, best the one the moved tile came from.
  let placed = [...elsewhere, moved, ...stay];
  for (const tile of pushed) {
    const spot = spots(tile, moved.page, grid).find((s) => isFree(s, placed));
    placed = [...placed, spot ?? settle(placed, tile, before?.page ?? moved.page, grid)];
  }
  return placed;
}

/** Leaves out pages nothing is on. */
export function closeGaps(tiles: Placed[]): Placed[] {
  const pages = [...new Set(tiles.map((tile) => tile.page))].sort((a, b) => a - b);
  return tiles.map((tile) => ({ ...tile, page: pages.indexOf(tile.page) }));
}

const inOrder = (a: Placed, b: Placed) => a.row - b.row || a.col - b.col;

/** Fills the holes on a page: its own tiles move up, then those of the next page move in. */
export function fillHoles(tiles: Placed[], page: number, grid: Grid): Placed[] {
  let placed = tiles;
  const on = (at: number) => placed.filter((tile) => tile.page === at).sort(inOrder);
  /** Moves the tile to the first free spot of `page`, if that is further ahead. */
  const pull = (tile: Placed): boolean => {
    const others = placed.filter((other) => other.id !== tile.id);
    const [spot] = spots(tile, page, grid).filter((s) => isFree(s, others)).sort(inOrder);
    if (!spot || (tile.page === page && inOrder(spot, tile) >= 0)) return false;
    placed = [...others, spot];
    return true;
  };
  for (; on(page).length > 0; page++) {
    while (on(page).filter(pull).length > 0); // one that moved can make room for another
    if (on(page + 1).filter(pull).length === 0) break;
  }
  return closeGaps(placed);
}

/** The saved layout as far as it makes sense, or null. */
export function readTiles(
  saved: string | null,
  grid: Grid,
  sizesOf: (id: string) => readonly Size[] | null,
): Placed[] | null {
  let list: unknown;
  try {
    list = JSON.parse(saved ?? '');
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const good: Placed[] = [];
  for (const tile of list as Placed[]) {
    const whole = [tile?.page, tile?.col, tile?.row].every((n) => Number.isInteger(n) && n >= 0);
    if (!whole || typeof tile.id !== 'string' || good.some((t) => t.id === tile.id)) continue;
    const { id, page, col, row, w, h, name } = tile;
    const size = sizesOf(id)?.some(([sw, sh]) => sw === w && sh === h);
    const inside = col + w <= grid.cols && row + h <= grid.rows;
    if (!size || !inside || !isFree(tile, good)) continue;
    good.push({ id, page, col, row, w, h, ...(typeof name === 'string' && { name }) });
  }
  return closeGaps(good);
}
