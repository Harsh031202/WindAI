import { useId } from 'react';

/** A tear-off page with some depth, like the weather pictures. */
export function CalendarPage({ weekday, day, size }: { weekday: string; day: number; size: number }) {
  const id = useId();
  const fill = (name: string) => `url(#${id}${name})`;
  const blend = (name: string, x2: number, y2: number, ...stops: Array<[number, string]>) => (
    <linearGradient id={id + name} x1="0" y1="0" x2={x2} y2={y2}>
      {stops.map(([offset, color]) => (
        <stop key={offset} offset={offset} stopColor={color} />
      ))}
    </linearGradient>
  );
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" className="block overflow-visible">
      <defs>
        {blend('paper', 0.7, 1, [0, '#FFFFFF'], [0.62, '#EEF0F5'], [1, '#C9CFDB'])}
        {blend('red', 0, 1, [0, '#FF7D6B'], [0.45, '#F4402F'], [1, '#C8200F'])}
        {blend('metal', 1, 0, [0, '#7F8797'], [0.35, '#FFFFFF'], [1, '#6B7282'])}
        {blend('curl', 1, 1, [0, '#FFFFFF'], [0.55, '#DFE3EB'], [1, '#A5ADBD'])}
        {blend('ink', 0, 1, [0, '#3A3F4C'], [1, '#14161C'])}
        {[5, 2.2].map((blur) => (
          <filter key={blur} id={`${id}blur${blur}`} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation={blur} />
          </filter>
        ))}
      </defs>
      <g transform="rotate(-5 60 62)">
        <rect x="20" y="30" width="86" height="82" rx="16" fill="#000" opacity="0.62" filter={fill('blur5')} />
        {/* The pages below. */}
        <rect x="19" y="26" width="84" height="84" rx="15" fill="#8D95A5" />
        <rect x="17.5" y="23" width="84.5" height="84" rx="15" fill="#B9C0CD" />
        <rect x="16" y="20.5" width="85" height="84" rx="15" fill="#D7DCE5" />
        <path d="M30 16H86a15 15 0 0 1 15 15V80L79 102H30a15 15 0 0 1-15-15V31A15 15 0 0 1 30 16Z" fill={fill('paper')} />
        <path d="M30 16H86a15 15 0 0 1 15 15V42H15V31A15 15 0 0 1 30 16Z" fill={fill('red')} />
        <path d="M30 17.5H86a13.5 13.5 0 0 1 12.5 9H17.5A13.5 13.5 0 0 1 30 17.5Z" fill="#FFF" opacity="0.22" />
        <rect x="15" y="42" width="86" height="3.5" fill="#000" opacity="0.12" />
        <path d="M101 80 79 102C82 95 82 88 80.5 82 88 83.5 95 83 101 80Z" fill="#000" opacity="0.3" filter={fill('blur2.2')} />
        <path d="M101 79.5 78.5 102C80.5 95 80.5 88 79 81.5 87 83 95 82.5 101 79.5Z" fill={fill('curl')} />
        {[37, 72].map((x) => (
          <g key={x}>
            <ellipse cx={x + 3.5} cy="26" rx="4.6" ry="3.6" fill="#7C1208" />
            <rect x={x} y="8" width="7" height="19" rx="3.5" fill={fill('metal')} />
          </g>
        ))}
        <text x="58" y="38.5" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#FFF">
          {weekday}
        </text>
        <text x="57" y="85" textAnchor="middle" fontSize="42" fontWeight="750" letterSpacing="-2.2" fill={fill('ink')}>
          {day}
        </text>
      </g>
    </svg>
  );
}
