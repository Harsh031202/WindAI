import { useRef, type MouseEvent, type ReactNode } from 'react';
import { CaretRight, type Icon } from '@phosphor-icons/react';
import { trial } from '@renderer/utils/page';

/** One cell with only the icon, two beside each other, or two above each other. */
export type TileLook = 'mini' | 'bar' | 'square';

interface ControlTileProps {
  look: TileLook;
  name: string;
  /** Left out for a tile that does something instead of switching. */
  on?: boolean;
  status: string;
  OnIcon: Icon;
  OffIcon: Icon;
  /** The app's own picture instead of an icon. */
  picture?: ReactNode;
  disabled?: boolean;
  /** Waits for the second click. */
  armed?: boolean;
  onClick: () => void;
  /** Adds the arrow in the corner. */
  onList?: () => void;
  listOpen?: boolean;
}

const LOOKS: Record<TileLook, string> = {
  mini: 'flex-col items-center justify-center p-1 text-center long:gap-[3px]',
  bar: 'items-center gap-[9px] py-0 pl-[7px] pr-2.5 text-left long:gap-2.5 long:pl-3',
  square: 'flex-col justify-between p-2.5 text-left',
};

const ARROWS: Record<TileLook, string> = {
  mini: 'inset-y-0 right-0 w-7 rounded-r-[20px]',
  bar: 'inset-y-0 right-0 w-10 rounded-r-[20px]',
  square: 'right-0 top-0 h-14 w-[42px] rounded-tr-[20px]',
};

export function ControlTile({
  look,
  name,
  on,
  status,
  OnIcon,
  OffIcon,
  picture,
  disabled,
  armed,
  onClick,
  onList,
  listOpen,
}: ControlTileProps) {
  const StateIcon = on ? OnIcon : OffIcon;
  const fillRef = useRef<HTMLElement | null>(null);
  const mini = look === 'mini';

  /** The colour flows out of, or back into, the place that was clicked. */
  const press = (e: MouseEvent<HTMLElement>) => {
    const { left, top } = e.currentTarget.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = e.currentTarget;
    const byKey = e.detail === 0; // no place then, so the middle
    const x = byKey ? width / 2 : (e.clientX - left) / trial.get();
    const y = byKey ? height / 2 : (e.clientY - top) / trial.get();
    const farthest = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
    if (fillRef.current) {
      Object.assign(fillRef.current.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${farthest * 2.4}px`, // the outer sixth is its soft edge
      });
    }
    onClick();
  };

  const icon = picture ?? (
    <StateIcon
      size={mini ? 22 : 20}
      weight={on && OnIcon === OffIcon ? 'fill' : 'bold'}
      aria-hidden="true"
    />
  );

  return (
    <div
      data-armed={armed || undefined}
      className={`control-tile absolute inset-0 rounded-[20px] bg-[#1A1A1E] ${
        disabled ? 'opacity-45' : ''
      }`}
    >
      <button
        type="button"
        role={on === undefined ? undefined : 'switch'}
        aria-checked={on}
        aria-label={mini ? `${name}, ${status}` : undefined}
        title={mini ? `${name}: ${status}` : undefined}
        disabled={disabled}
        onClick={press}
        // The whole tile gives way under a press, so the button itself must not.
        style={{ transform: 'none' }}
        className={`flip absolute inset-0 flex w-full cursor-pointer rounded-[inherit] border-0 bg-transparent disabled:cursor-default ${LOOKS[look]}`}
      >
        <span aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-[inherit]">
          <i ref={fillRef} className="control-fill" />
        </span>
        <span
          className={`relative flex shrink-0 items-center justify-center rounded-full transition-colors duration-300 ${
            mini
              ? on
                ? 'text-white'
                : 'text-white/85'
              : `${look === 'bar' ? 'h-[34px] w-[34px]' : 'h-9 w-9'} ${
                  on ? 'bg-white/[0.22] text-white' : 'bg-white/[0.12] text-white/60'
                }`
          }`}
        >
          {icon}
        </span>
        {/* The wider cells of the Length shape have room for the name. */}
        {mini ? (
          <span
            className={`relative hidden w-full truncate text-[11px] font-semibold leading-[14px] tracking-[-0.01em] long:block ${
              on || armed ? 'text-white' : 'text-white/80'
            }`}
          >
            {armed ? status : name}
          </span>
        ) : (
          <span className={`relative min-w-0 ${look === 'bar' ? (onList ? 'flex-1 pr-7' : 'flex-1') : 'w-full pl-0.5'}`}>
            <span className="block truncate text-[13px] font-semibold leading-tight tracking-[-0.01em] text-white/95">
              {name}
            </span>
            <span
              className={`block truncate text-[11.5px] font-medium leading-[1.35] transition-colors duration-300 ${
                on || armed ? 'text-white/90' : 'text-white/55'
              }`}
            >
              {status}
            </span>
          </span>
        )}
      </button>
      {onList && (
        <button
          type="button"
          aria-label={`${name} list`}
          aria-expanded={listOpen}
          onClick={onList}
          className={`absolute flex cursor-pointer items-center justify-center border-0 bg-transparent text-white/70 hover:text-white ${ARROWS[look]}`}
        >
          <CaretRight size={mini ? 12 : 14} weight="bold" className="control-caret" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
