import { motion } from 'motion/react';
import { CONTROL_SPRING } from '../motion';

interface ToggleSwitchProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  activeColor?: string;
  hideLabel?: boolean;
}

export function ToggleSwitch({
  id,
  label,
  checked,
  onChange,
  activeColor = '#30D158',
  hideLabel = false,
}: ToggleSwitchProps) {
  const buttonEl = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      onClick={() => onChange(!checked)}
      style={{ backgroundColor: checked ? activeColor : 'rgba(255, 255, 255, 0.14)' }}
      className="relative flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full border-0 p-[2px] transition-colors outline-none"
    >
      <motion.span
        layout
        transition={CONTROL_SPRING}
        className={`block h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45)] ${
          checked ? 'ml-auto' : 'mr-auto'
        }`}
      />
    </button>
  );

  if (hideLabel) {
    return buttonEl;
  }

  return (
    <div className="flex items-center justify-between gap-3 py-0.5">
      <label
        htmlFor={id}
        className="cursor-pointer text-[13px] font-medium tracking-[-0.01em] text-white/90"
      >
        {label}
      </label>
      {buttonEl}
    </div>
  );
}
