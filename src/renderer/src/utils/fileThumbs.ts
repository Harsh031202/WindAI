import { useEffect, useState } from 'react';
import type { FoundFile } from '@shared/types';
import { getFileThumb } from '../../tauriBridge';

/** The picture for a file, and whether it shows the file itself. */
export type FileThumb = [src: string, picture: boolean];

const MAX_KEPT = 300;
const AT_ONCE = 3;

const kept = new Map<string, FileThumb | null>();
const waiting: { key: string; file: FoundFile; done: () => void }[] = [];
let running = 0;

const keyOf = (file: FoundFile) => `${file.path}|${file.changedAt}`;

/** A few at a time. Rows that are gone after the next letter have left the queue by then. */
function work(): void {
  while (running < AT_ONCE) {
    const next = waiting.shift();
    if (!next) return;
    if (kept.has(next.key)) {
      next.done();
      continue;
    }
    running += 1;
    void getFileThumb(next.file)
      .catch(() => null)
      .then((thumb) => {
        kept.set(next.key, thumb);
        if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
        running -= 1;
        next.done();
        work();
      });
  }
}

export function useFileThumb(file: FoundFile): FileThumb | null {
  const key = keyOf(file);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (kept.has(key)) return;
    let shown = true;
    const job = { key, file, done: () => shown && redraw((n) => n + 1) };
    waiting.push(job);
    work();
    return () => {
      shown = false;
      const at = waiting.indexOf(job);
      if (at >= 0) waiting.splice(at, 1);
    };
    // The key says everything that matters about the file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return kept.get(key) ?? null;
}
