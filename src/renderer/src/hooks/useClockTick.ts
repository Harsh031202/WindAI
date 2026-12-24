import { useEffect, useState } from 'react';

/**
 * Emits the current epoch timestamp cleanly at 1 Hz aligned to second boundaries,
 * avoiding any continuous requestAnimationFrame loops when idle.
 */
export function useClockTick(): number {
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const scheduleNext = () => {
      if (disposed) return;
      const current = Date.now();
      const delay = 1000 - (current % 1000) + 8;
      timeoutId = setTimeout(() => {
        if (disposed) return;
        setNow(Date.now());
        scheduleNext();
      }, delay);
    };

    scheduleNext();
    return () => {
      disposed = true;
      if (timeoutId !== null) clearTimeout(timeoutId);
    };
  }, []);

  return now;
}
