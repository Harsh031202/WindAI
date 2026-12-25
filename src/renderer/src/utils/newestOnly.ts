/**
 * For values that change faster than they can be sent: only the newest one goes out, once the one
 * before has arrived. The promise ends when nothing is left to send.
 */
export function newestOnly<T>(send: (value: T) => Promise<unknown>): (value: T) => Promise<void> {
  let next: { value: T } | null = null;
  let running: Promise<void> | null = null;
  const run = async () => {
    while (next) {
      const { value } = next;
      next = null;
      await send(value).catch(() => {});
    }
    running = null;
  };
  return (value) => {
    next = { value };
    return (running ??= run());
  };
}
