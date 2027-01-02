import { useEffect, useState } from 'react';
import { newestOnly } from '@renderer/utils/newestOnly';
import type { MoreControl, MoreControls } from '@shared/types';
import { getMoreControls, setMoreControl } from '../../tauriBridge';

/** For this long after a change made here, Windows may still report the old value. */
const SETTLE_MS = 1000;

// Kept while the island is closed, so a tile never opens empty.
let last: MoreControls = {};
let changing = 0;
let changedAt = -SETTLE_MS;

const senders = new Map<MoreControl, (on: boolean) => Promise<void>>();
function send(kind: MoreControl, on: boolean): void {
  if (!senders.has(kind)) {
    senders.set(
      kind,
      newestOnly(async (now: boolean) => {
        changing += 1;
        await setMoreControl(kind, now).catch(() => {});
        changing -= 1;
        changedAt = performance.now();
      }),
    );
  }
  void senders.get(kind)?.(on);
}

/** The switches of Windows that are on screen, looked at once a second. */
export function useMoreControls(kinds: MoreControl[], active: boolean) {
  const [state, setState] = useState(last);
  const wanted = kinds.join();
  useEffect(() => {
    if (!active || !wanted) return;
    let live = true;
    const read = async () => {
      const began = performance.now();
      const next = await getMoreControls(wanted.split(',') as MoreControl[]).catch(() => null);
      // Unless something was just changed here.
      if (next && !changing && began > changedAt + SETTLE_MS) last = { ...last, ...next };
      if (live) setState(last);
    };
    void read();
    const timer = setInterval(() => void read(), 1000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active, wanted]);

  const toggle = (kind: MoreControl) => {
    const now = last[kind];
    if (!now) return;
    changedAt = performance.now();
    last = { ...last, [kind]: { on: !now.on, name: null } };
    setState(last);
    send(kind, !now.on);
  };
  return [state, toggle] as const;
}
