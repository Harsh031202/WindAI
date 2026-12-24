interface AntigravityLogoProps {
  active?: boolean;
  size?: number;
  color?: string;
  iconDataUrl?: string | null;
  className?: string;
}

/**
 * Renders the real extracted official Google Antigravity app logo when available,
 * falling back silently to a minimalist geometric SVG mark.
 * Uses pure-CSS opacity/scale breathing (.ag-logo-breath) only while active.
 */
export function AntigravityLogo({
  active = false,
  size = 18,
  color = '#0A84FF',
  iconDataUrl,
  className = '',
}: AntigravityLogoProps) {
  if (iconDataUrl) {
    return (
      <img
        src={iconDataUrl}
        alt=""
        width={size}
        height={size}
        aria-hidden="true"
        draggable={false}
        style={{ width: size, height: size }}
        className={`shrink-0 object-contain select-none ${active ? 'ag-logo-breath' : ''} ${className}`}
      />
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${active ? 'ag-logo-breath' : ''} ${className}`}
    >
      <path
        d="M12 3.1c.68 0 1.28.38 1.58.99l6.75 13.78c.46.94-.06 2.07-1.08 2.31a1.72 1.72 0 0 1-1.91-.78L13.1 12.2a1.28 1.28 0 0 0-2.2 0l-4.24 7.2a1.72 1.72 0 0 1-1.91.78c-1.02-.24-1.54-1.37-1.08-2.31L10.42 4.09c.3-.61.9-.99 1.58-.99Z"
        fill={color}
      />
      <path
        d="M12 13.25a1.55 1.55 0 1 1 0 3.1 1.55 1.55 0 0 1 0-3.1Z"
        fill={color}
        fillOpacity="0.62"
      />
    </svg>
  );
}
