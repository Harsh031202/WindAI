import type { CSSProperties } from 'react';
import { weatherLook } from '@renderer/utils/weather';
import { SCENES } from '@renderer/utils/weatherScenes';

/** Small rendered 3D parts put together, so each can move on its own. */
export function WeatherIcon({
  code,
  day,
  moving,
  size,
}: {
  code: number;
  day: boolean;
  moving: boolean;
  size: number;
}) {
  const { icon, text } = weatherLook(code, day);
  return (
    <span
      role="img"
      aria-label={text}
      title={text}
      className="weather-icon"
      data-moving={moving || undefined}
      style={{ width: size, height: size }}
    >
      {SCENES[icon].map(({ part, x, y, width, move, time, ahead = 0 }, i) => (
        <span
          key={i}
          data-move={move}
          data-part={part}
          style={
            {
              left: `${x}%`,
              top: `${y}%`,
              width: `${width}%`,
              '--time': time && `${time}s`,
              '--ahead': `${-ahead}s`,
            } as CSSProperties
          }
        >
          {part === 'glow' ? <i /> : <img src={`./weather/${part}.png`} alt="" draggable={false} />}
        </span>
      ))}
    </span>
  );
}
