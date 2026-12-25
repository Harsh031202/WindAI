import type { GlimpseEvent } from '@shared/types';

/** The pill's size and distance from the top of the screen while it says "Charging...". */
export const CHARGE_PILL = { w: 190, h: 42, top: 16 };

/** What the pill says when the charger goes in. `level` is null when Windows does not know it. */
export function chargingGlimpse(id: string, level: number | null, charging: boolean): GlimpseEvent {
  return {
    id,
    kind: 'power_ac',
    title: charging ? 'Charging...' : 'Plugged in',
    ...(level === null ? {} : { subtitle: `${level}%` }),
    accentColor: '#30D158',
    targetTab: 'control',
    durationMs: 2800,
  };
}
