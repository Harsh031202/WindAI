import type { CSSProperties, ReactNode } from 'react';

interface FillSliderProps {
  label: string;
  /** 0 to 100. */
  value: number;
  /** Left out for a picture of the slider that cannot be used. */
  onChange?: (value: number) => void;
  className?: string;
  /** Drawn light on the empty part and dark on the filled part. */
  children?: ReactNode;
}

/** A thick slider without a handle: the fill itself follows the pointer. */
export function FillSlider({
  label,
  value,
  onChange,
  className = '',
  children,
}: FillSliderProps) {
  return (
    <div
      style={{ '--v': value } as CSSProperties}
      className={`fill-slider relative overflow-hidden bg-[#1A1A1E] ${className}`}
    >
      <div aria-hidden="true" className="absolute inset-0 text-white/90">
        {children}
      </div>
      <div aria-hidden="true" className="fill absolute inset-0 bg-white/[0.96] text-[#1B1B1F]">
        {children}
      </div>
      {onChange && (
        <input
          type="range"
          min={0}
          max={100}
          value={value}
          aria-label={label}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none opacity-0"
        />
      )}
    </div>
  );
}
