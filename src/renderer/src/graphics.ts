import { useEffect, useState } from 'react';
import type { AppSettings, Graphics } from '@shared/types';

const EXTREME: Graphics = {
  motion: 'liquid',
  frameRate: 'full',
  glass: true,
  glassTint: 'normal',
  glassFps: '30',
  mediaArt: 'card',
  thump: true,
  thumpStrength: 'normal',
  thumpCover: true,
  thumpLight: true,
};

export const PRESETS: Record<'lite' | 'balanced' | 'extreme', Graphics> = {
  lite: { ...EXTREME, motion: 'calm', glass: false, thump: false },
  balanced: { ...EXTREME, motion: 'springy', glass: false, thump: false },
  extreme: EXTREME,
};

/** What the island should draw now, for any preset. */
export function resolveGraphics(
  settings: AppSettings,
  onBattery: boolean,
): Graphics & { waves: boolean } {
  const { qualityPreset, customGraphics } = settings;
  const custom = qualityPreset === 'custom';
  const preset = custom ? customGraphics : PRESETS[qualityPreset];
  const chosen = {
    ...preset,
    thump: preset.thump && settings.musicEffect !== 'waves',
    waves: settings.musicEffect !== 'thump' && (preset.thump || !custom),
  };
  if (!settings.saveOnBattery || !onBattery) return chosen;
  return {
    ...chosen,
    frameRate: chosen.frameRate === 'full' ? 'half' : chosen.frameRate,
    glassFps: '15',
    thump: false,
    waves: false,
  };
}

interface Battery extends EventTarget {
  charging: boolean;
}

export function useOnBattery(): boolean {
  const [onBattery, setOnBattery] = useState(false);
  useEffect(() => {
    let battery: Battery | undefined;
    let live = true;
    const read = () => setOnBattery(battery?.charging === false);
    void (navigator as { getBattery?: () => Promise<Battery> })
      .getBattery?.()
      .then((found) => {
        if (!live) return;
        battery = found;
        read();
        battery.addEventListener('chargingchange', read);
      })
      .catch(() => {});
    return () => {
      live = false;
      battery?.removeEventListener('chargingchange', read);
    };
  }, []);
  return onBattery;
}
