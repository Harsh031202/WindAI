// The page of the see-through window that Extreme lays over the whole screen (screen_ripple.rs).
import { CHARGE_PILL } from './utils/charging';
import { playPixelRipple } from './utils/pixelRipple';

const { w, h, top } = CHARGE_PILL;
// As far as the bottom corners.
playPixelRipple(Math.hypot((window.innerWidth - w) / 2, window.innerHeight - top - h), 1.25);
