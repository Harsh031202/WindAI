import { useEffect, useRef } from 'react';

/** What the big tiles share when they are open over the whole control center. */
export function useEscape(on: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!on) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // otherwise the island itself closes
      closeRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [on]);
}

export function TopButton({ label, ...button }: { label: string } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...button}
      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/70 hover:bg-white/[0.1] hover:text-white disabled:pointer-events-none disabled:opacity-35"
    />
  );
}
