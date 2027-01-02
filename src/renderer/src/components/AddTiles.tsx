import { useEffect, useState, type ReactNode } from 'react';
import { CaretRight, Plus } from '@phosphor-icons/react';
import type { ControlState, InstalledApp } from '@shared/types';
import { getInstalledApps } from '../../tauriBridge';
import { AppIcon } from './SmallTile';
import { APP, gridOf, GROUPS, infoOf, TILES } from './tileList';

interface AddTilesProps {
  long: boolean;
  /** Instead of the tiles, the apps of this PC. */
  apps: boolean;
  onApps: () => void;
  /** What is typed in the search. */
  find: string;
  /** Tiles that are in the control center already. */
  have: Set<string>;
  state: ControlState | null;
  onAdd: (id: string, name?: string) => void;
}

/** The parts of the PC a tile cannot do without. */
const NEEDS: Record<string, keyof ControlState> = {
  wifi: 'wifi',
  bluetooth: 'bluetooth',
  brightness: 'brightness',
  sound: 'volume',
};

// Kept, so the list is there at once the next time.
let lastApps: InstalledApp[] | null = null;

/** Everything that can still be added to the control center. */
export function AddTiles({ long, apps, onApps, find, have, state, onAdd }: AddTilesProps) {
  const [group, setGroup] = useState<string>('All');
  const [installed, setInstalled] = useState(lastApps);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!apps) return;
    let live = true;
    void getInstalledApps()
      .then((list) => {
        lastApps = list;
        if (live) setInstalled(list);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [apps]);

  const typed = find.trim().toLowerCase();
  const fits = (name: string) => name.toLowerCase().includes(typed);
  // A search looks through every group.
  const inGroup = (name: string) => group === 'All' || typed !== '' || group === name;
  const anyApp = infoOf(APP)!;

  const offer = (id: string, name: string, about: string, picture: ReactNode, onClick: () => void, more?: boolean) => (
    <button
      key={id}
      type="button"
      title={name}
      onClick={onClick}
      className="relative flex h-[92px] cursor-pointer flex-col justify-between rounded-[20px] border-0 bg-[#1A1A1E] p-2.5 text-left hover:bg-[#26262B]"
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.12] text-white/90">
        {picture}
      </span>
      <span className="block w-full pl-0.5">
        <span className="block truncate text-[12.5px] font-semibold leading-tight tracking-[-0.025em] text-white/95">
          {name}
        </span>
        <span className="block truncate text-[11.5px] font-medium leading-[1.35] text-white/60">{about}</span>
      </span>
      <span
        aria-hidden="true"
        className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-white/[0.16] text-white"
      >
        {more ? <CaretRight size={11} weight="bold" /> : <Plus size={12} weight="bold" />}
      </span>
    </button>
  );

  const offers = apps
    ? (installed ?? [])
        .filter(({ id, name }) => !have.has(APP + id) && fits(name))
        .map(({ id, name }) => offer(id, name, 'App', <AppIcon id={id} size={24} />, () => onAdd(APP + id, name)))
    : [
        ...Object.entries(TILES)
          .filter(([id, info]) => !have.has(id) && inGroup(info.group) && fits(info.name))
          .filter(([id]) => !state || !NEEDS[id] || state[NEEDS[id]] !== null)
          .map(([id, { name, about, Icon }]) =>
            offer(id, name, about, <Icon size={20} weight="bold" aria-hidden="true" />, () => onAdd(id)),
          ),
        inGroup(anyApp.group) &&
          fits(anyApp.name) &&
          offer(APP, anyApp.name, anyApp.about, <anyApp.Icon size={20} weight="bold" aria-hidden="true" />, onApps, true),
      ].filter(Boolean);
  const known = (apps ? (installed ?? []) : Object.values(TILES)).some(({ name }) => fits(name));
  const nothing = apps && !installed
    ? failed
      ? 'Windows did not hand over the list of apps.'
      : 'Looking for your apps…'
    : typed && !known
      ? 'Nothing with that name.'
      : 'Already in your control center.';

  return (
    <div className="flex h-full flex-col gap-2.5">
      {!apps && (
        <div role="group" aria-label="Kind of tile" className="flex shrink-0 gap-[5px]">
          {['All', ...GROUPS].map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={group === name}
              onClick={() => setGroup(name)}
              className="h-[26px] cursor-pointer rounded-full border-0 bg-[#1A1A1E] px-[10px] text-[12px] font-semibold text-white/80 hover:bg-[#2A2A30] aria-pressed:bg-[#F6F6F7] aria-pressed:text-[#17171B]"
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <div key={`${apps} ${group}`} className="tile-offers island-scroll min-h-0 flex-1 overflow-y-auto pb-8">
        {offers.length ? (
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${gridOf(long).cols}, minmax(0, 1fr))` }}>
            {offers}
          </div>
        ) : (
          <p role="status" className="m-0 pt-7 text-center text-[12.5px] font-medium text-white/60">
            {nothing}
          </p>
        )}
      </div>
    </div>
  );
}
