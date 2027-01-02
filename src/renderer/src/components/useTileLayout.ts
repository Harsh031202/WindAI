import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as Press } from 'react';
import { trial } from '@renderer/utils/page';
import { closeGaps, fillHoles, pageCount, putTile, settle, type Placed } from '@renderer/utils/tileGrid';
import type { BigTile, ControlState } from '@shared/types';
import { boxOf, cellOf, firstSize, firstTiles, GAP, gridOf, infoOf, pageOf, savedTiles, saveTiles, sizesOf } from './tileList';

const NOTE_MS = 6000;
/** How long a tile is held at the edge before the page turns. */
const TURN_MS = 650;
/** Within this many pixels of the edge. */
const EDGE = 6;

/** A tile in the user's hand, or one that is being resized. */
export interface Hold {
  id: string;
  kind: 'move' | 'size';
  /** Where the pointer went down, and how far it is from there in the island's pixels. */
  x: number;
  y: number;
  dx: number;
  dy: number;
  page: number;
  /** Only once it really moved. */
  on: boolean;
}

interface Note {
  text: string;
  undo?: Placed[] | null;
  /** Where undoing it leads back to. */
  from?: number;
}

const nameOf = (tile: Placed) => tile.name ?? infoOf(tile.id)?.name ?? '';

/** Which tiles are where, and everything that changes it. */
export function useTileLayout(long: boolean, bigTile: BigTile, state: ControlState | null, active: boolean) {
  const [both, setBoth] = useState(() => ({ height: savedTiles(false), length: savedTiles(true) }));
  const shape = long ? 'length' : 'height';
  /** Null while nothing was changed, so that undoing the first change gets back there. */
  const saved = both[shape];
  const tiles = saved ?? firstTiles(long, bigTile, state);
  const grid = gridOf(long);
  const [page, setPage] = useState(0);
  const [hold, setHold] = useState<Hold | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  /** The page of tiles as it is on screen. */
  const pageRef = useRef<HTMLDivElement | null>(null);

  // The island closed or got its other shape.
  useEffect(
    () => () => {
      setPage(0);
      setHold(null);
      setNote(null);
    },
    [active, long],
  );
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  const save = (next: Placed[] | null) => {
    saveTiles(long, next);
    setBoth((now) => ({ ...now, [shape]: next }));
  };

  /** The arrangement as it would be if the tile was let go now. */
  const after = (held: Hold): Placed[] => {
    const tile = tiles.find((one) => one.id === held.id);
    if (!tile || !held.on) return tiles;
    const box = boxOf(tile, long);
    if (held.kind === 'move') {
      const cell = cellOf(long);
      const col = Math.round((box.left + held.dx) / (cell.w + GAP));
      const row = Math.round((box.top + held.dy) / (cell.h + GAP));
      return putTile(tiles, { ...tile, page: held.page, col, row }, grid);
    }
    const far = ([w, h]: readonly [number, number]) => {
      const { width, height } = boxOf({ ...tile, w, h }, long);
      return Math.hypot(width - box.width - held.dx, height - box.height - held.dy);
    };
    const [w, h] = [...(sizesOf(tile.id, long) ?? [])].sort((a, b) => far(a) - far(b))[0];
    return putTile(tiles, { ...tile, w, h }, grid);
  };

  /** Keeps a change, and says so if another tile had to leave its page for it. */
  const keep = (next: Placed[], id: string) => {
    const closed = closeGaps(next);
    const from = tiles.find((tile) => tile.id === id)?.page;
    save(closed);
    const pageOfTile = (one: string) => closed.find((tile) => tile.id === one)?.page ?? 0;
    setPage(pageOfTile(id));
    const left = next.find(
      (tile) => tile.id !== id && tiles.find((old) => old.id === tile.id)?.page !== tile.page,
    );
    setNote(left ? { text: `${nameOf(left)} moved to page ${pageOfTile(left.id) + 1}`, undo: saved, from } : null);
  };

  // ---------- By pointer ----------

  const holdRef = useRef(hold);
  holdRef.current = hold;
  const drop = () => {
    const held = holdRef.current;
    if (held?.on) keep(after(held), held.id);
    setHold(null);
  };
  const latest = useRef({ drop, pages: 1 });
  latest.current = { drop, pages: pageCount(tiles) };

  const holding = hold !== null;
  useEffect(() => {
    if (!holding) return;
    let turning: ReturnType<typeof setInterval> | undefined;
    let side = 0;
    const letGo = () => latest.current.drop();
    const move = (e: PointerEvent) => {
      const held = holdRef.current;
      const area = pageRef.current?.getBoundingClientRect();
      if (!held || !area) return;
      if (e.buttons === 0) return letGo(); // let go somewhere we could not see
      const scale = trial.get();
      const [dx, dy] = [(e.clientX - held.x) / scale, (e.clientY - held.y) / scale];
      setHold({ ...held, dx, dy, on: held.on || Math.hypot(dx, dy) > 4 });
      if (held.kind !== 'move') return;
      const now = e.clientX < area.left + EDGE ? -1 : e.clientX > area.right - EDGE ? 1 : 0;
      if (now === side) return;
      side = now;
      clearInterval(turning);
      if (!now) return;
      turning = setInterval(() => {
        const next = (holdRef.current?.page ?? 0) + now;
        if (next < 0 || next > latest.current.pages) return; // one new page after the last
        setPage(next);
        setHold((old) => old && { ...old, page: next });
      }, TURN_MS);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', letGo);
    window.addEventListener('pointercancel', letGo);
    return () => {
      clearInterval(turning);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', letGo);
      window.removeEventListener('pointercancel', letGo);
    };
  }, [holding]);

  const grab = (kind: Hold['kind'], id: string) => (e: Press<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setHold({ id, kind, x: e.clientX, y: e.clientY, dx: 0, dy: 0, page, on: false });
  };

  // ---------- Everything else ----------

  const remove = (tile: Placed) => {
    const next = fillHoles(tiles.filter((one) => one.id !== tile.id), tile.page, grid);
    save(next);
    setPage(Math.min(page, pageCount(next) - 1));
    setNote({ text: `${nameOf(tile)} removed`, undo: saved, from: page });
  };

  const add = (id: string, name?: string) => {
    const [w, h] = firstSize(id, long);
    const wanted = { id, page: 0, col: 0, row: 0, w, h, ...(name && { name }) };
    const tile = settle(tiles, wanted, page, grid);
    save([...tiles, tile]);
    setPage(tile.page);
    setNote({ text: `Added to page ${tile.page + 1}`, undo: saved, from: page });
  };

  const reset = () => {
    save(null);
    setPage(0);
    setNote({ text: 'Original layout is back', undo: saved, from: page });
  };

  const undo = () => {
    if (note?.undo === undefined) return;
    save(note.undo);
    setPage(Math.min(note.from ?? page, pageCount(note.undo ?? firstTiles(long, bigTile, state)) - 1));
    setNote(null);
  };

  /** The arrow keys move a tile, with Shift they resize it. */
  const onKeyDown = (tile: Placed) => (e: KeyboardEvent) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (e.key === 'Delete') remove(tile);
    else if (!step) return;
    else if (e.shiftKey) {
      const sizes = sizesOf(tile.id, long) ?? [];
      const now = sizes.findIndex(([w, h]) => w === tile.w && h === tile.h);
      const [w, h] = sizes[Math.min(sizes.length - 1, Math.max(0, now + step[0] + step[1]))];
      keep(putTile(tiles, { ...tile, w, h }, grid), tile.id);
    } else {
      // Past the side of a page is the next one.
      const col = tile.col + step[0];
      const over = col < 0 ? -1 : col + tile.w > grid.cols ? 1 : 0;
      const next = Math.min(pageCount(tiles), Math.max(0, tile.page + over));
      const at = next === tile.page ? { col } : { page: next, col: over > 0 ? 0 : grid.cols - tile.w };
      keep(putTile(tiles, { ...tile, ...at, row: tile.row + step[1] }, grid), tile.id);
    }
    e.preventDefault();
  };

  const shown = hold ? after(hold) : tiles;
  return {
    tiles,
    /** With the tile in the user's hand already in its new place. */
    shown,
    page,
    setPage,
    /** Also the new page a tile is held over. */
    pages: Math.max(pageCount(shown), page + 1),
    size: pageOf(long),
    pageRef,
    hold: hold?.on ? hold : null,
    grab,
    onKeyDown,
    add,
    remove,
    reset,
    note,
    undo,
    clearNote: () => setNote(null),
  };
}
