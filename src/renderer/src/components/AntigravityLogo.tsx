import officialLogo from '../assets/antigravity-official.png';

interface AntigravityLogoProps {
  active?: boolean;
  size?: number;
  /** The icon of the installed app, if WindAI could read it. */
  iconDataUrl?: string | null;
  className?: string;
}

/** The Google Antigravity logo. It breathes (.ag-logo-breath) only while active. */
export function AntigravityLogo({
  active = false,
  size = 18,
  iconDataUrl,
  className = '',
}: AntigravityLogoProps) {
  return (
    <img
      src={iconDataUrl || officialLogo}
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
