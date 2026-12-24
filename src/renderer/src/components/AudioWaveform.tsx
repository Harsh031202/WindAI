interface AudioWaveformProps {
  bars?: 4 | 5 | 6;
  playing: boolean;
  color: string;
  size?: 'sm' | 'md';
}

const DURATIONS_6 = ['0.72s', '0.58s', '0.84s', '0.64s', '0.78s', '0.61s'];
const DELAYS_6 = ['0s', '0.14s', '0.28s', '0.08s', '0.22s', '0.34s'];
const BASE_HEIGHTS_6 = [0.46, 0.78, 1, 0.88, 0.68, 0.42];

const DURATIONS_5 = ['0.70s', '0.56s', '0.82s', '0.62s', '0.74s'];
const DELAYS_5 = ['0s', '0.15s', '0.28s', '0.10s', '0.22s'];
const BASE_HEIGHTS_5 = [0.5, 0.82, 1, 0.78, 0.46];

const DURATIONS_4 = ['0.68s', '0.54s', '0.80s', '0.62s'];
const DELAYS_4 = ['0s', '0.16s', '0.08s', '0.24s'];
const BASE_HEIGHTS_4 = [0.55, 0.95, 0.78, 0.48];

export function AudioWaveform({
  bars = 5,
  playing,
  color,
  size = 'md',
}: AudioWaveformProps) {
  const durations = bars === 4 ? DURATIONS_4 : bars === 5 ? DURATIONS_5 : DURATIONS_6;
  const delays = bars === 4 ? DELAYS_4 : bars === 5 ? DELAYS_5 : DELAYS_6;
  const weights = bars === 4 ? BASE_HEIGHTS_4 : bars === 5 ? BASE_HEIGHTS_5 : BASE_HEIGHTS_6;
  const maxHeight = size === 'sm' ? 12 : 16;
  const barWidth = size === 'sm' ? 2 : 2.5;

  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center gap-[2px]"
      style={{ height: maxHeight }}
    >
      {weights.map((weight, idx) => (
        <span
          key={idx}
          className={`block rounded-full transition-transform duration-200 ${
            playing ? 'eq-bar-active' : ''
          }`}
          style={{
            width: barWidth,
            height: Math.max(4, Math.round(maxHeight * weight)),
            backgroundColor: color,
            opacity: playing ? 0.95 : 0.45,
            transform: playing ? undefined : 'scaleY(0.28)',
            animationDuration: playing ? durations[idx] : undefined,
            animationDelay: playing ? delays[idx] : undefined,
          }}
        />
      ))}
    </span>
  );
}
