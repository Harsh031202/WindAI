// The page of the see-through window that Extreme lays over the whole screen (screen_ripple.rs).
import { CHARGE_PILL } from './utils/charging';
import { playPixelRipple } from './utils/pixelRipple';

const { w, h, top } = CHARGE_PILL;
// This window is not zoomed like the island, so its page has to draw the pill's size itself.
const size = Number(new URLSearchParams(window.location.search).get('size')) / 100 || 1;
// As far as the bottom corners.
playPixelRipple(
  Math.hypot((window.innerWidth / size - w) / 2, window.innerHeight / size - top - h),
  1.25,
  size,
);
