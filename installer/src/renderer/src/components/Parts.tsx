import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { Check, Minus, X } from '@phosphor-icons/react';
import iconUrl from '../../../../../resources/icon.svg';
import { CONTROL_SPRING } from '../motion';

export function AppIcon({ size }: { size: number }) {
  return <img src={iconUrl} alt="" draggable={false} style={{ width: size, height: size }} className="shrink-0" />;
}

const LOOKS = {
  main: 'bg-[#0A74E8] hover:bg-[#1F82F0] text-white font-bold',
  remove: 'bg-[#D93830] hover:bg-[#E5453D] text-white font-bold',
  quiet: 'bg-[#1E1E23] hover:bg-[#2A2A31] text-[#F4F4F6] font-semibold',
  bare: 'bg-transparent text-[#C4C4CC] hover:text-white font-medium',
  inRow: '-mr-1.5 bg-[#2A2A31] hover:bg-[#3A3A42] text-[#F4F4F6] font-semibold',
};

export function Button({
  look = 'main',
  className = '',
  onClick,
  children,
}: {
  look?: keyof typeof LOOKS;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className={`font-display flex shrink-0 cursor-pointer items-center justify-center rounded-full border-0 tracking-[-0.01em] transition-colors ${look === 'inRow' ? 'h-[34px] px-4 text-[13px]' : 'h-[44px] px-6 text-[14.5px]'} ${LOOKS[look]} ${className}`}
    >
      {children}
    </motion.button>
  );
}

const ROUND =
  'flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1E1E23] text-[#E4E4EA] transition-colors hover:bg-[#33333B]';

export function WindowButtons() {
  return (
    <div className="absolute right-4 top-4 flex gap-1.5">
      <button type="button" aria-label="Minimize" onClick={() => window.installerAPI.minimize()} className={ROUND}>
        <Minus size={13} weight="bold" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Close" onClick={() => window.installerAPI.close()} className={ROUND}>
        <X size={13} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}

export function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <h1 className="font-display m-0 text-[19px] font-bold leading-tight tracking-[-0.02em] text-white">{children}</h1>
      {sub && <p className="m-0 mt-1 text-[13.5px] leading-snug text-[#B6B6C0]">{sub}</p>}
    </div>
  );
}

export function Group({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col divide-x-0 divide-y divide-solid divide-[#232329] rounded-[20px] bg-[#141417]">{children}</div>
  );
}

export function Row({ icon, label, sub, children }: { icon?: string; label: ReactNode; sub?: string; children?: ReactNode }) {
  return (
    <div className={`flex items-center gap-3 px-4 ${sub ? 'min-h-[50px] py-2' : 'h-[41px]'}`}>
      {icon && <img src={icon} alt="" draggable={false} className="h-[26px] w-[26px] shrink-0 object-contain" />}
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium leading-tight text-[#F4F4F6]">{label}</div>
        {sub && (
          <p title={sub} className="m-0 mt-0.5 truncate text-[12px] leading-tight text-[#9C9CA6]">
            {sub}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

export function ToggleRow({
  id,
  icon,
  label,
  sub,
  checked,
  onChange,
  color = '#30B653',
}: {
  id: string;
  icon?: string;
  label: string;
  sub?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  color?: string;
}) {
  return (
    <Row icon={icon} sub={sub} label={<label htmlFor={id} className="cursor-pointer">{label}</label>}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        style={{ backgroundColor: checked ? color : '#3A3A42' }}
        className="flex h-[24px] w-[40px] shrink-0 cursor-pointer items-center rounded-full border-0 p-[2.5px] transition-colors"
      >
        <motion.span
          layout
          transition={CONTROL_SPRING}
          className={`block h-[19px] w-[19px] rounded-full bg-white ${checked ? 'ml-auto' : 'mr-auto'}`}
        />
      </button>
    </Row>
  );
}

export function Done({ size = 30 }: { size?: number }) {
  return (
    <motion.span
      initial={{ scale: 0.6 }}
      animate={{ scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 20 }}
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full bg-[#30D158] text-[#04260E]"
    >
      <Check size={size * 0.56} weight="bold" aria-hidden="true" />
    </motion.span>
  );
}
