export const same = (a: unknown, b: unknown): boolean =>
  a === b ||
  (typeof a === 'object' &&
    typeof b === 'object' &&
    a !== null &&
    b !== null &&
    Object.entries(a).every(([key, value]) => value === (b as Record<string, unknown>)[key]));

export function hasChanges<T extends object>(draft: T, saved: T): boolean {
  return (Object.keys(saved) as Array<keyof T>).some((key) => !same(draft[key], saved[key]));
}

/** `next` with the user's unsaved edits (whatever differs from `base`) kept on top. */
export function rebase<T extends object>(draft: T, base: T, next: T): T {
  const result = { ...next };
  for (const key of Object.keys(next) as Array<keyof T>) {
    if (!same(draft[key], base[key])) result[key] = draft[key];
  }
  return result;
}
