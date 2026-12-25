import type { AppSettings } from '@shared/types';

// WMO weather codes. A * stands for "day" or "night".
const LOOKS: Record<number, [icon: string, text: string]> = {
  0: ['clear-*', 'Clear'],
  1: ['mostly-clear-*', 'Mostly clear'],
  2: ['partly-cloudy-*', 'Partly cloudy'],
  3: ['cloudy', 'Cloudy'],
  45: ['fog', 'Fog'],
  48: ['fog', 'Freezing fog'],
  51: ['drizzle', 'Light drizzle'],
  53: ['drizzle', 'Drizzle'],
  55: ['drizzle', 'Heavy drizzle'],
  56: ['sleet', 'Freezing drizzle'],
  57: ['sleet', 'Freezing drizzle'],
  61: ['rain', 'Light rain'],
  63: ['rain', 'Rain'],
  65: ['heavy-rain', 'Heavy rain'],
  66: ['sleet', 'Freezing rain'],
  67: ['sleet', 'Freezing rain'],
  71: ['snow', 'Light snow'],
  73: ['snow', 'Snow'],
  75: ['heavy-snow', 'Heavy snow'],
  77: ['snow', 'Snow grains'],
  80: ['showers-*', 'Light showers'],
  81: ['showers-*', 'Showers'],
  82: ['heavy-rain', 'Heavy showers'],
  85: ['snow-showers-*', 'Snow showers'],
  86: ['heavy-snow', 'Heavy snow showers'],
  95: ['thunderstorm', 'Thunderstorm'],
  96: ['hail', 'Thunderstorm with hail'],
  99: ['hail', 'Thunderstorm with hail'],
};
export const WEATHER_CODES = Object.keys(LOOKS).map(Number);

/** The picture (one of `SCENES`) and the words for a weather code. */
export function weatherLook(code: number, day: boolean): { icon: string; text: string } {
  const [icon, text] = LOOKS[code] ?? LOOKS[3];
  return { icon: icon.replace('*', day ? 'day' : 'night'), text };
}

export function formatTemperature(celsius: number, unit: AppSettings['temperatureUnit']): string {
  const degrees = Math.round(unit === 'fahrenheit' ? celsius * 1.8 + 32 : celsius);
  return `${degrees + 0}°${unit === 'fahrenheit' ? 'F' : 'C'}`; // + 0 turns -0 into 0
}

/** "2026-12-24T18:00" is 18:00 or 6 PM. */
export function formatHour(time: string, clock: AppSettings['clockFormat']): string {
  if (clock === '24h') return time.slice(11, 16);
  const hour = Number(time.slice(11, 13));
  return `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The US scale. */
export function airQuality(aqi: number): { text: string; color: string } {
  if (aqi <= 50) return { text: 'Good', color: '#30D158' };
  if (aqi <= 100) return { text: 'Moderate', color: '#FFD60A' };
  if (aqi <= 150) return { text: 'Poor for some', color: '#FF9F0A' };
  if (aqi <= 200) return { text: 'Unhealthy', color: '#FF6961' };
  if (aqi <= 300) return { text: 'Very unhealthy', color: '#DA8FFF' };
  return { text: 'Hazardous', color: '#FF375F' };
}
