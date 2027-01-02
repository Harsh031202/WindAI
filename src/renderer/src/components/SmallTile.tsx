import { useEffect, useState } from 'react';
import { AppWindow } from '@phosphor-icons/react';
import { useMediaStore } from '@renderer/store/mediaStore';
import { useFileThumb } from '@renderer/utils/fileThumbs';
import { formatBytes } from '@renderer/utils/time';
import type { ControlSwitch, MediaCommand, MoreControl } from '@shared/types';
import { openInstalledApp, runTileAction } from '../../tauriBridge';
import { ControlTile, type TileLook } from './ControlTile';
import { APP, type TileInfo } from './tileList';

/** How long the first of two clicks counts. */
const ARMED_MS = 3000;

/** For what should not happen by accident: true once the first click was made. */
export function useTwoClicks(run: () => void): [armed: boolean, click: () => void] {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return [
    armed,
    () => {
      setArmed(!armed);
      if (armed) run();
    },
  ];
}

/** The picture Windows shows for an installed app. */
export function AppIcon({ id, size }: { id: string; size: number }) {
  const path = `shell:AppsFolder\\${id}`;
  // "cloud" asks for the icon without a look into a file.
  const thumb = useFileThumb({ path, name: '', folder: '', dir: false, size: 0, changedAt: 0, cloud: true });
  return thumb ? (
    <img src={thumb[0]} alt="" draggable={false} width={size} height={size} className="object-contain" />
  ) : (
    <AppWindow size={size} weight="duotone" className="text-white/60" aria-hidden="true" />
  );
}

interface SmallTileProps {
  id: string;
  /** Of an app the user picked. */
  name?: string;
  info: TileInfo;
  look: TileLook;
  /** What Windows says about a switch; undefined until the first answer. */
  now: ControlSwitch | null | undefined;
  onToggle: (kind: MoreControl) => void;
  onMediaCommand: (command: MediaCommand) => void;
}

/** Every tile without a part of its own: switches, buttons, apps and the two for music. */
export function SmallTile({ id, name, info, look, now, onToggle, onMediaCommand }: SmallTileProps) {
  const { Icon, OffIcon = Icon, about, kind, action, twice } = info;
  const session = useMediaStore(
    (s) => s.sessions.find((one) => one.id === s.selectedSessionId) ?? s.sessions[0] ?? null,
  );
  const [armed, sure] = useTwoClicks(() => {
    if (kind) onToggle(kind);
    else if (action) runTileAction(action);
  });
  const tile = { look, name: info.name, OnIcon: Icon, OffIcon };

  if (id.startsWith(APP)) {
    const app = id.slice(APP.length);
    return (
      <ControlTile
        {...tile}
        name={name ?? 'App'}
        status="Open"
        picture={<AppIcon id={app} size={look === 'mini' ? 26 : 24} />}
        onClick={() => openInstalledApp(app)}
      />
    );
  }
  if (id === 'play' || id === 'nextSong') {
    const next = id === 'nextSong';
    const playing = session?.status === 'playing';
    return (
      <ControlTile
        {...tile}
        name={!next && playing ? 'Pause' : info.name}
        status={!session ? 'Nothing plays' : next ? 'Skip' : session.title}
        disabled={!session || (next && session.canNext === false)}
        onClick={() =>
          session && onMediaCommand({ sessionId: session.id, action: next ? 'next' : 'toggle' })
        }
      />
    );
  }
  if (id === 'emptyBin') {
    return (
      <ControlTile
        {...tile}
        armed={armed}
        disabled={!now?.on}
        status={armed ? 'Click again' : now?.on ? formatBytes(Number(now.name ?? 0)) : 'It is empty'}
        onClick={sure}
      />
    );
  }
  if (kind) {
    const status = now
      ? now.on
        ? (now.name ?? info.on ?? 'On')
        : (info.off ?? 'Off')
      : now === null
        ? (info.gone ?? 'Not available')
        : ' ';
    return (
      <ControlTile
        {...tile}
        on={now?.on ?? false}
        status={status}
        disabled={!now}
        onClick={() => onToggle(kind)}
      />
    );
  }
  return (
    <ControlTile
      {...tile}
      armed={armed}
      status={armed ? 'Click again' : about}
      onClick={() => (twice ? sure() : action && runTileAction(action))}
    />
  );
}
