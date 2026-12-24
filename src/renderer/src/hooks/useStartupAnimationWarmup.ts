import { useEffect, useRef, useState } from 'react';

export type WarmupPhase = 'off' | 'expanded' | 'collapsed';

/**
 * Cold-launch GPU & DirectComposition surface pre-warmer executed strictly INSIDE the
 * visible viewport at full expanded size (432 x 356, opacity 0.004, pointer-events: none)
 * so Chromium/Skia allocates the full backing surface, rasterizes fonts/cards/tabs, and
 * warms the clip-path collapse frame before the greeting finishes.
 */
export function useStartupAnimationWarmup(isGreetingActive: boolean): WarmupPhase {
  const startedRef = useRef(false);
  const [phase, setPhase] = useState<WarmupPhase>('off');

  useEffect(() => {
    if (!isGreetingActive || startedRef.current) return;
    startedRef.current = true;

    let cancelled = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const rafIds: number[] = [];
    let fontProbeEl: HTMLDivElement | null = null;

    const cleanupFontProbe = () => {
      if (fontProbeEl && fontProbeEl.parentNode) {
        fontProbeEl.parentNode.removeChild(fontProbeEl);
        fontProbeEl = null;
      }
    };

    void (async () => {
      try {
        if (document.fonts && typeof document.fonts.ready !== 'undefined') {
          await document.fonts.ready;
        }
      } catch {
        // ignore
      }
      if (cancelled) return;

      const probe = document.createElement('div');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText =
        'position:fixed;top:12px;left:50%;transform:translate3d(-50%,0,0);opacity:0.004;z-index:-1;width:432px;height:356px;overflow:hidden;pointer-events:none;font-variant-numeric:tabular-nums;';
      probe.innerHTML = [
        '<span style="font-family:\'Plus Jakarta Sans Variable\',\'Plus Jakarta Sans\',sans-serif;font-weight:700">WindAI 12:34</span>',
        '<span style="font-family:\'Inter Variable\',\'Inter\',sans-serif;font-weight:600"> Tasks Inbox Media Build AM PM</span>',
      ].join('');
      document.body.appendChild(probe);
      fontProbeEl = probe;

      // Mount full 432x356 surface in-viewport for 2 rAF ticks
      setPhase('expanded');

      const raf1 = requestAnimationFrame(() => {
        if (cancelled) return;
        const raf2 = requestAnimationFrame(() => {
          if (cancelled) return;
          // Prime 2D canvas 4-edge blur shader pipeline
          try {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 64;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.clearRect(0, 0, 64, 64);
              ctx.filter = 'blur(12px)';
              ctx.fillStyle = 'rgba(10, 132, 255, 0.5)';
              ctx.beginPath();
              ctx.ellipse(22, 22, 18, 14, -0.3, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = 'rgba(255, 45, 85, 0.5)';
              ctx.beginPath();
              ctx.ellipse(44, 42, 16, 14, 0.25, 0, Math.PI * 2);
              ctx.fill();
              ctx.getImageData(0, 0, 1, 1);
            }
            canvas.width = 0;
            canvas.height = 0;
          } catch {
            // ignore
          }

          // Transition clip-path/opacity across 1 frame back to collapsed idle bounds
          setPhase('collapsed');
          const raf3 = requestAnimationFrame(() => {
            if (cancelled) return;
            const unmountTimer = setTimeout(() => {
              if (!cancelled) {
                setPhase('off');
              }
              cleanupFontProbe();
            }, 60);
            timers.push(unmountTimer);
          });
          rafIds.push(raf3);
        });
        rafIds.push(raf2);
      });
      rafIds.push(raf1);
    })();

    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
      for (const id of rafIds) cancelAnimationFrame(id);
      cleanupFontProbe();
    };
  }, [isGreetingActive]);

  return phase;
}
