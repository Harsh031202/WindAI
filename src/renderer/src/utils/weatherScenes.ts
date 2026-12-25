/** The pictures in `public/weather`. `glow` is drawn by the style sheet. */
export type WeatherPart =
  | 'bolt'
  | 'cloud'
  | 'dark'
  | 'drop'
  | 'flake'
  | 'fog'
  | 'hail'
  | 'moon'
  | 'rays'
  | 'star'
  | 'sun'
  | 'glow';

/** One picture. The middle and the width are in percent of the icon. */
export interface Layer {
  part: WeatherPart;
  x: number;
  y: number;
  width: number;
  move?: 'spin' | 'drift' | 'sway' | 'rock' | 'pulse' | 'twinkle' | 'flash' | 'fall' | 'snow';
  /** Seconds for one round, where it is not the usual one. */
  time?: number;
  /** Seconds into its round at the start, so not all of them move as one. */
  ahead?: number;
}

type Spot = [x: number, y: number, width: number, ahead: number];

const sun = (x: number, y: number, width: number): Layer[] => [
  { part: 'glow', x, y, width: width * 2.1, move: 'pulse' },
  { part: 'rays', x, y, width: width * 1.6, move: 'spin' },
  { part: 'sun', x, y, width },
];
const moon = (x: number, y: number, width: number): Layer[] => [
  { part: 'glow', x, y, width: width * 1.7, move: 'pulse' },
  { part: 'moon', x, y, width, move: 'rock' },
];
const stars = (...spots: Spot[]): Layer[] =>
  spots.map(([x, y, width, ahead]) => ({ part: 'star', x, y, width, ahead, move: 'twinkle' }));
const cloud = (x: number, y: number, width: number, part: WeatherPart = 'cloud'): Layer => ({
  part,
  x,
  y,
  width,
  move: 'drift',
});
const falling = (part: 'drop' | 'hail' | 'flake', time: number, ...spots: Spot[]): Layer[] =>
  spots.map(([x, y, width, ahead]) => ({
    part,
    x,
    y,
    width,
    ahead,
    time,
    move: part === 'flake' ? 'snow' : 'fall',
  }));

const behind: Layer = { part: 'dark', x: 66, y: 35, width: 54, move: 'sway' };
const showers = falling('drop', 1.5, [38, 77, 9, 0], [54, 82, 9, 0.6], [70, 77, 9, 1.1]);
const flurry = falling('flake', 3.4, [37, 78, 16, 0], [55, 84, 18, 1.3], [72, 78, 16, 2.4]);
const highSun = sun(33, 32, 37);
const highMoon = [...moon(33, 32, 38), ...stars([70, 17, 11, 0], [55, 9, 7, 1.3])];

export const SCENES: Record<string, Layer[]> = {
  'clear-day': sun(50, 50, 56),
  'clear-night': [...moon(46, 51, 60), ...stars([79, 27, 17, 0], [86, 56, 9, 1.2], [63, 14, 8, 2])],
  'mostly-clear-day': [...sun(46, 45, 52), cloud(69, 72, 46)],
  'mostly-clear-night': [
    ...moon(44, 44, 56),
    ...stars([78, 24, 15, 0], [62, 11, 8, 1.3]),
    cloud(66, 73, 48),
  ],
  'partly-cloudy-day': [...sun(36, 38, 43), cloud(57, 63, 74)],
  'partly-cloudy-night': [
    ...moon(35, 37, 44),
    ...stars([75, 23, 12, 0], [58, 14, 7, 1.3]),
    cloud(57, 63, 74),
  ],
  cloudy: [{ ...behind, y: 37 }, cloud(45, 58, 80)],
  fog: [
    cloud(50, 39, 74),
    { part: 'fog', x: 46, y: 74, width: 74, move: 'drift' },
    { part: 'fog', x: 58, y: 87, width: 54, move: 'sway' },
  ],
  drizzle: [...falling('drop', 2, [33, 76, 7, 0], [50, 80, 7, 0.7], [67, 76, 7, 1.4]), cloud(50, 42, 80)],
  rain: [
    ...falling('drop', 1.5, [28, 77, 9, 0], [43, 81, 9, 0.55], [58, 77, 9, 1], [73, 81, 9, 0.3]),
    cloud(50, 42, 82),
  ],
  'heavy-rain': [
    ...falling(
      'drop',
      1,
      [22, 76, 10, 0],
      [35, 83, 10, 0.4],
      [48, 77, 10, 0.75],
      [61, 83, 10, 0.2],
      [74, 77, 10, 0.55],
    ),
    behind,
    cloud(47, 45, 82, 'dark'),
  ],
  'showers-day': [...highSun, ...showers, cloud(56, 52, 74)],
  'showers-night': [...highMoon, ...showers, cloud(56, 52, 74)],
  sleet: [
    ...falling('drop', 1.5, [29, 77, 9, 0], [60, 78, 9, 0.8]),
    ...falling('flake', 3.4, [44, 82, 16, 0.4], [75, 82, 16, 1.9]),
    cloud(50, 42, 82),
  ],
  snow: [
    ...falling('flake', 3.4, [27, 79, 18, 0], [50, 84, 20, 1.3], [73, 79, 18, 2.4]),
    cloud(50, 42, 82),
  ],
  'heavy-snow': [
    ...falling('flake', 2.4, [20, 77, 15, 0], [35, 85, 16, 1], [50, 78, 16, 1.7], [65, 85, 16, 0.5], [80, 77, 15, 2]),
    behind,
    cloud(47, 45, 82, 'dark'),
  ],
  'snow-showers-day': [...highSun, ...flurry, cloud(56, 52, 74)],
  'snow-showers-night': [...highMoon, ...flurry, cloud(56, 52, 74)],
  thunderstorm: [
    ...falling('drop', 1.5, [25, 78, 9, 0], [76, 79, 9, 0.7]),
    cloud(50, 41, 82, 'dark'),
    { part: 'bolt', x: 50, y: 70, width: 25, move: 'flash' },
  ],
  hail: [
    ...falling('hail', 1.3, [27, 77, 10, 0], [43, 83, 12, 0.5], [59, 77, 10, 0.9], [75, 82, 12, 0.3]),
    cloud(50, 42, 82, 'dark'),
  ],
};
