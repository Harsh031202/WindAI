import { useEffect, useRef, useState, type RefObject } from 'react';
import { animate, cancelFrame, frame, motionValue, type MotionValue } from 'motion/react';
import { GlassRenderer, type PxRect } from '@renderer/utils/glassRenderer';
import { toWindow, trial } from '@renderer/utils/page';
import type { VoiceWave } from '@renderer/hooks/useVoice';
import {
  capturePillBackdrop,
  onIslandHoverState,
  setExtremeGlassCapture,
  trackWindowOrigin,
} from '../../tauriBridge';

interface LiquidGlassProps {
  /** 0 for the island, 1 for the volume box below it. */
  surface: 0 | 1;
  shellRef: RefObject<HTMLDivElement | null>;
  /** Everything that changes while the surface moves or changes shape; must be a stable array. */
  morph: MotionValue<number>[];
  radius: MotionValue<number>;
  /** How far music pushes the outline past its own size, on every side. */
  outset: MotionValue<number>;
  /** 0..1, lights the glass from its rim inwards. */
  beat: MotionValue<number>;
  /** The voice melts the black away. */
  voice?: VoiceWave;
  target: { x: number; y: number; w: number; h: number };
  tint: 'clear' | 'normal' | 'dark';
  /** Background refreshes a second while something moves behind the open pill. */
  fps: number;
  /** False while the island is asleep or hidden: no captures at all. */
  active: boolean;
  /** Anything but the compact idle pill. */
  busy: boolean;
}

const MORPH_MS = 24; // ~40 fps while the pill changes shape
const SHEEN_MS = 32;
const SMOKE = { clear: -0.14, normal: 0, dark: 0.22 };
const IDLE_MS = 72; // ~14 fps for the compact pill, or once nothing behind it changes
const STILL_FRAMES = 8;
const RETRY_MS = 500;
const MORPH_TAIL_MS = 200;
// Spare pixels around the pill for the blur, the spring overshoot and one frame of movement.
const PAD = 16;

/** Capturing goes on until the last surface is gone. */
let surfaces = 0;

/** Extreme-only glass behind the content. It never filters text or controls. */
export function LiquidGlass(props: LiquidGlassProps) {
  const { surface, shellRef, morph, radius, outset, beat, voice, tint, active, busy } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const wakeRef = useRef<() => void>(() => {});
  const [contextEpoch, setContextEpoch] = useState(0);

  useEffect(() => {
    wakeRef.current();
  }, [active, busy, tint]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const shell = shellRef.current;
    if (!canvas || !shell) return;

    // A GPU reset (sleep, driver update) drops the context; rebuild once it is back.
    const lost = (e: Event) => e.preventDefault();
    const restored = () => setContextEpoch((n) => n + 1);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    const offContext = () => {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
    };

    const renderer = GlassRenderer.create(canvas);
    if (!renderer) return offContext;

    let live = true;
    let ready = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let nextAt = 0;
    let lastMorph = -MORPH_TAIL_MS;
    let still = 0;
    let sheen: ReturnType<typeof setTimeout> | undefined;
    let origin: { x: number; y: number } | null = null;
    let area: PxRect | null = null;
    const pointer: [number, number] = [0, 0];
    const hover = motionValue(0);

    const draw = () => {
      const dpr = window.devicePixelRatio;
      const size = trial.get();
      canvas.style.scale = String(1 / size); // stays the size of the window
      const w = Math.round(window.innerWidth * dpr);
      const h = Math.round(window.innerHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const pill = shell.getBoundingClientRect();
      const own = canvas.getBoundingClientRect();
      renderer.draw({
        pill: [pill.left * dpr, pill.top * dpr, pill.width * dpr, pill.height * dpr],
        radius: radius.get() * size * dpr,
        dpr: size * dpr,
        canvasX: own.left * dpr,
        canvasY: own.top * dpr,
        pointer: [pointer[0] * dpr, pointer[1] * dpr, hover.get()],
        beat: beat.get(),
        smoke: SMOKE[propsRef.current.tint],
        voice: voice?.curve.some((height) => height > 0) ? voice.curve : null,
        rainbow: voice?.rainbow ?? [0, 0],
      });
    };
    // After Motion has written this frame's size, and at most once per frame.
    const requestDraw = () => frame.postRender(draw);

    /** Whole physical pixels covering the pill now and where it is heading, inside our window. */
    const captureArea = (): PxRect => {
      const dpr = window.devicePixelRatio;
      const now = shell.getBoundingClientRect();
      const target = toWindow(propsRef.current.target);
      // The beat stays inside PAD. Left out here (0.05 absorbs rounding), so the area holds still
      // and unchanged frames can still be skipped.
      const pad = PAD - 0.05;
      const out = outset.get() * trial.get();
      const left = Math.floor((Math.min(now.left + out, target.x) - pad) * dpr);
      const top = Math.floor((Math.min(now.top + out, target.y) - pad) * dpr);
      const right = Math.ceil((Math.max(now.right - out, target.x + target.w) + pad) * dpr);
      const bottom = Math.ceil((Math.max(now.bottom - out, target.y + target.h) + pad) * dpr);
      const x = Math.max(0, left);
      const y = Math.max(0, top);
      const next: PxRect = [
        x,
        y,
        // Even sizes, because Rust halves the frame.
        (Math.min(Math.round(window.innerWidth * dpr), right) - x) & ~1,
        (Math.min(Math.round(window.innerHeight * dpr), bottom) - y) & ~1,
      ];
      // Keep the larger area while shrinking, so the buffers are not rebuilt on every frame.
      const morphing = performance.now() - lastMorph < MORPH_TAIL_MS;
      if (
        morphing &&
        area &&
        area[0] <= next[0] &&
        area[1] <= next[1] &&
        area[0] + area[2] >= next[0] + next[2] &&
        area[1] + area[3] >= next[1] + next[3]
      ) {
        return area;
      }
      return next;
    };

    const tick = async () => {
      if (!live || !ready || inFlight || !origin || !propsRef.current.active) return;
      inFlight = true;
      const started = performance.now();
      let ok = false;
      try {
        area = captureArea();
        const shot = area;
        const buffer = await capturePillBackdrop(
          surface,
          origin.x + shot[0],
          origin.y + shot[1],
          shot[2],
          shot[3],
        );
        if (!live) return;
        // Header only: nothing behind the pill changed, so there is nothing to upload or redraw.
        if (buffer.byteLength > 8) {
          renderer.upload(buffer, shot);
          requestDraw();
          still = 0;
        } else {
          still += 1;
        }
        ok = true;
      } catch {
        // Locked desktop, UAC prompt or display change: keep the last frame and try again shortly.
      } finally {
        inFlight = false;
      }
      let interval = IDLE_MS;
      if (!ok) interval = RETRY_MS;
      else if (performance.now() - lastMorph < MORPH_TAIL_MS) interval = MORPH_MS;
      else if (propsRef.current.busy && still < STILL_FRAMES) {
        interval = 1000 / propsRef.current.fps - 1; // a hair early, so timer rounding does not cost a frame
      }
      schedule(Math.max(0, interval - (performance.now() - started)));
    };
    const schedule = (delay: number) => {
      clearTimeout(timer);
      nextAt = performance.now() + delay;
      timer = setTimeout(() => void tick(), delay);
    };
    const wake = () => {
      if (!inFlight && nextAt - performance.now() > MORPH_MS) schedule(0);
      else if (!inFlight && nextAt <= performance.now()) schedule(0);
    };
    wakeRef.current = () => {
      requestDraw();
      wake();
    };

    const onMorph = () => {
      lastMorph = performance.now();
      requestDraw();
      if (nextAt - lastMorph > MORPH_MS) wake();
    };
    const offMorph = [...morph, trial].map((value) => value.on('change', onMorph));
    const offBeat = outset.on('change', requestDraw);
    const offVoice = voice?.moved.on('change', requestDraw);

    const offOrigin = trackWindowOrigin((next) => {
      origin = next;
      wake();
    });
    surfaces += 1;
    void setExtremeGlassCapture(true).then((enabled) => {
      if (!live) return;
      ready = enabled;
      wake();
    });

    const offHoverDraw = hover.on('change', requestDraw);
    const move = (e: PointerEvent) => {
      pointer[0] = e.clientX;
      pointer[1] = e.clientY;
      // A mouse can report far more often than the soft sheen needs redrawing.
      sheen ??= setTimeout(() => {
        sheen = undefined;
        requestDraw();
      }, SHEEN_MS);
    };
    const enter = () => animate(hover, 1, { duration: 0.2 });
    const leave = () => animate(hover, 0, { duration: 0.32 });
    shell.addEventListener('pointerenter', enter);
    shell.addEventListener('pointermove', move);
    shell.addEventListener('pointerleave', leave);
    // Click-through can switch on before the webview sees a leave, so also follow Rust's hover state.
    const offHover = onIslandHoverState((inside) => {
      if (!inside) leave();
    });

    return () => {
      live = false;
      wakeRef.current = () => {};
      clearTimeout(timer);
      clearTimeout(sheen);
      cancelFrame(draw);
      hover.stop();
      offMorph.forEach((off) => off());
      offBeat();
      offVoice?.();
      offHoverDraw();
      offOrigin();
      offHover();
      offContext();
      shell.removeEventListener('pointerenter', enter);
      shell.removeEventListener('pointermove', move);
      shell.removeEventListener('pointerleave', leave);
      renderer.dispose();
      surfaces -= 1;
      if (surfaces === 0) void setExtremeGlassCapture(false);
    };
  }, [surface, shellRef, morph, radius, outset, beat, voice, contextEpoch]);

  return (
    <div aria-hidden="true" className="island-glass">
      <canvas ref={canvasRef} />
    </div>
  );
}
