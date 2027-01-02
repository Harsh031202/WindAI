import { useEffect, useState } from 'react';
import { Lightning } from '@phosphor-icons/react';
import type { PcStats } from '@shared/types';
import { getPcStats } from '../../tauriBridge';
import type { BigLook } from './tileList';

const SIZE = 68;
const STROKE = 9;
const ROUND = Math.PI * (SIZE - STROKE);

// Kept while the island is closed, so the rings start from the last look.
let last: PcStats | null = null;

export function StatsTile({ active, look }: { active: boolean; look: BigLook }) {
  const [stats, setStats] = useState(last);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      last = await getPcStats().catch(() => last);
      if (!live) return;
      setStats(last);
      timer = setTimeout(() => void read(), 1000);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active]);

  const battery = stats?.battery ?? null;
  const low = battery !== null && battery <= 20 && !stats?.charging;
  if (look !== 'l') {
    return (
      <div role="group" aria-label="PC status" className="flex h-full items-center justify-evenly">
        <Gauge name="CPU" value={stats?.cpu} color="#FFB340" large />
        {look === 'm' && <Gauge name="Memory" value={stats?.memory} color="#0A84FF" />}
      </div>
    );
  }
  return (
    <div role="group" aria-label="PC status" className="grid h-full grid-cols-2 grid-rows-2 px-1.5 py-2 long:py-1">
      <Gauge name="Battery" value={battery} color={low ? '#FF453A' : '#34C759'} charging={stats?.charging} />
      <Gauge name="Memory" value={stats?.memory} color="#0A84FF" />
      <Gauge name="CPU" value={stats?.cpu} color="#FFB340" />
      <Gauge name="GPU" value={stats?.gpu} color="#BF6BFF" title={stats?.gpuName ?? undefined} />
    </div>
  );
}

function Gauge({
  name,
  value,
  color,
  charging,
  title,
  large,
}: {
  name: string;
  value: number | null | undefined;
  color: string;
  charging?: boolean;
  title?: string;
  /** Alone in the tile, so it needs no smaller size in the low island. */
  large?: boolean;
}) {
  const known = value ?? null;
  return (
    <div
      role="meter"
      aria-label={charging ? `${name}, charging` : name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ?? undefined}
      aria-valuetext={known === null ? 'Not available' : `${known}%`}
      title={title}
      className="flex flex-col items-center justify-center gap-1 long:gap-px"
    >
      <div className="relative">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" className={`h-[68px] w-[68px] -rotate-90 ${large ? '' : 'long:h-12 long:w-12'}`}>
          <circle cx={SIZE / 2} cy={SIZE / 2} r={(SIZE - STROKE) / 2} fill="none" strokeWidth={STROKE} stroke="rgba(255,255,255,0.13)" />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={(SIZE - STROKE) / 2}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            stroke={color}
            strokeDasharray={ROUND}
            strokeDashoffset={ROUND * (1 - (known ?? 0) / 100)}
            className="stats-ring"
            // A round cap would leave a dot at 0.
            opacity={known ? 1 : 0}
          />
        </svg>
        <span className={`tabular-nums-tight absolute inset-0 flex items-center justify-center text-[14px] ${large ? '' : 'long:text-[11.5px]'} font-semibold tracking-[-0.02em] text-white/95`}>
          {known === null ? '–' : `${known}%`}
        </span>
      </div>
      <span className="flex items-center gap-0.5 text-[11.5px] font-medium leading-4 text-white/80 long:text-[11px] long:leading-[14px]">
        {charging && <Lightning size={12} weight="fill" color="#34C759" aria-hidden="true" />}
        {name}
      </span>
    </div>
  );
}
