import { useEffect, useState } from 'react';
import { checkForUpdate, installUpdate, onUpdateProgress } from '../../tauriBridge';

type UpdateState =
  | { step: 'checking' | 'latest' | 'offline' }
  | { step: 'ready' | 'failed'; version: string }
  | { step: 'installing'; version: string; percent: number };

/** Says whether a newer release exists and installs it. Looks once each time Settings opens. */
export function useUpdate() {
  const [state, setState] = useState<UpdateState>({ step: 'checking' });

  const check = () => {
    setState({ step: 'checking' });
    void checkForUpdate()
      .then((version) => setState(version ? { step: 'ready', version } : { step: 'latest' }))
      .catch(() => setState({ step: 'offline' }));
  };
  useEffect(check, []);
  useEffect(
    () =>
      onUpdateProgress((percent) =>
        setState((s) => (s.step === 'installing' ? { ...s, percent } : s)),
      ),
    [],
  );

  // A successful install closes WindAI, so coming back at all means it did not work.
  const install = (version: string) => {
    setState({ step: 'installing', version, percent: 0 });
    void installUpdate().catch(() => setState({ step: 'failed', version }));
  };

  const text = {
    checking: 'Looking for updates…',
    latest: 'You have the latest version',
    offline: 'Could not look for updates. Check your connection',
    ready: `Version ${'version' in state ? state.version : ''} is ready. WindAI will restart`,
    failed: 'The update was not installed. You can try again',
    installing:
      state.step === 'installing' && state.percent < 100
        ? 'Downloading…'
        : 'Installing. Allow it if Windows asks',
  }[state.step];

  return { state, text, check, install };
}

export function UpdateButton({ state, check, install }: ReturnType<typeof useUpdate>) {
  const canInstall = state.step === 'ready' || state.step === 'failed';
  return (
    <button
      type="button"
      disabled={state.step === 'checking' || state.step === 'installing'}
      onClick={() => (canInstall ? install(state.version) : check())}
      className={`tabular-nums-tight h-7 cursor-pointer rounded-full border-0 px-3 text-[11.5px] font-medium transition-colors disabled:cursor-default disabled:opacity-60 ${
        canInstall
          ? 'bg-[#0A84FF] text-white hover:bg-[#3395FF]'
          : 'bg-[#1B1B22] text-white/85 hover:bg-[#262630] hover:text-white'
      }`}
    >
      {canInstall
        ? 'Update now'
        : state.step === 'installing'
          ? `${state.percent}%`
          : state.step === 'checking'
            ? 'Checking…'
            : 'Check for updates'}
    </button>
  );
}
