import type { MouseEvent, ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react';
import type { InstallDefaults, InstallOptions, InstallProgress, InstallResult, UninstallResult } from '@shared/types';
import { ConnectChromeStep } from './components/ConnectChromeStep';
import { ConnectionsStep } from './components/ConnectionsStep';
import { ErrorStep } from './components/ErrorStep';
import { OptionsStep } from './components/OptionsStep';
import { PillStep } from './components/PillStep';
import { ReadyStep } from './components/ReadyStep';
import { RemovedStep } from './components/RemovedStep';
import { StartStep } from './components/StartStep';
import { UninstallConfirmStep } from './components/UninstallConfirmStep';
import { VoiceStep } from './components/VoiceStep';
import { version } from '../../../../package.json';
import { ISLAND_SPRING, STEP_VARIANTS } from './motion';

type Step =
  | 'start'
  | 'options'
  | 'connections'
  | 'installing'
  | 'connect-chrome'
  | 'voice'
  | 'ready'
  | 'error'
  | 'uninstall-confirm'
  | 'uninstalling'
  | 'removed'
  | 'uninstall-error';

const PILL = { width: 330, radius: 32 };
const CARD = { width: 460, radius: 40 };
/** The height follows from what is inside. */
const SHAPES: Partial<Record<Step, typeof CARD>> = {
  installing: PILL,
  uninstalling: PILL,
  ready: { width: 420, radius: 44 },
  removed: { width: 460, radius: 36 },
};
/** Room for the shadow. */
const AROUND = { x: 60, y: 52 };
/** What it opens from: the island at rest. */
const AT_REST = { width: 150, height: 36, borderRadius: 18, opacity: 0 };

const FALLBACK_DEFAULTS: InstallDefaults = {
  installDir: '',
  appName: 'WindAI',
  appVersion: '1.0.0',
  exeName: 'windai.exe',
  publisher: 'WindAI',
  launchAtStartup: true,
  createDesktopShortcut: true,
  createStartMenuShortcut: true,
  antigravityDetected: false,
};

/** 2.0.0 is called 2.0. */
const VERSION = version.replace(/\.0$/, '');

const NOT_STARTED: InstallProgress = { stage: 'preparing', percent: 0, caption: '' };

function SetupShell() {
  const still = Boolean(useReducedMotion());
  const [step, setStep] = useState<Step>(window.__WINDAI_INIT_MODE__ === 'uninstall' ? 'uninstall-confirm' : 'start');
  const [height, setHeight] = useState(0);
  const [warm, setWarm] = useState(false);
  const area = useRef({ width: 0, height: 0 });
  const [defaults, setDefaults] = useState<InstallDefaults>(FALLBACK_DEFAULTS);
  const [folder, setFolder] = useState('');
  const [newFolder, setNewFolder] = useState(true);
  const [voice, setVoice] = useState<boolean | null>(null);
  const [choices, setChoices] = useState<InstallOptions>({
    installDir: '',
    launchAtStartup: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    enableChrome: true,
    enableAntigravity: false,
    enableClaude: false,
  });
  // Without a folder the host takes its own default.
  const installDir = newFolder && folder ? `${folder.replace(/\\$/, '')}\\WindAI` : folder;
  const options = { ...choices, installDir };
  const [removeAntigravity, setRemoveAntigravity] = useState(true);
  const [removeAppData, setRemoveAppData] = useState(false);
  const [chromeDetected, setChromeDetected] = useState(false);
  const [progress, setProgress] = useState(NOT_STARTED);
  const [result, setResult] = useState<InstallResult | null>(null);
  const [uninstallResult, setUninstallResult] = useState<UninstallResult | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    void window.installerAPI
      .getDefaults()
      .then((data) => {
        setDefaults(data);
        setRemoveAntigravity(Boolean(data.antigravityConfigured));
        setFolder(data.installDir.replace(/\\WindAI$/, ''));
        setChoices((before) => ({
          ...before,
          launchAtStartup: data.launchAtStartup,
          createDesktopShortcut: data.createDesktopShortcut,
          createStartMenuShortcut: data.createStartMenuShortcut,
          enableAntigravity: data.antigravityDetected,
          enableClaude: Boolean(data.claudeDetected),
        }));
      })
      .catch(() => {
        // Without a folder the host takes its own default.
      });
    const stopProgress = window.installerAPI.onProgress(setProgress);
    const stopDetected = window.installerAPI.onChromeExtensionDetected(() => setChromeDetected(true));
    return () => {
      stopProgress();
      stopDetected();
    };
  }, []);

  const afterChrome: Step = defaults.voiceSupported ? 'voice' : 'ready';
  const askVoice = () => setStep(afterChrome);

  useEffect(() => {
    if (step !== 'connect-chrome' || !chromeDetected) return;
    const timer = setTimeout(askVoice, 1300);
    return () => clearTimeout(timer);
  }, [step, chromeDetected]);

  const claudeFailed = options.enableClaude && Boolean(result) && !result?.claudeConfigured;
  const readySeconds = claudeFailed ? 8 : 4;
  useEffect(() => {
    if (step !== 'ready' || !result) return;
    const timer = setTimeout(
      () => void window.installerAPI.launchApp(result.exePath, result.installDir, voice),
      readySeconds * 1000,
    );
    return () => clearTimeout(timer);
  }, [step]);

  const measure = useCallback((content: HTMLDivElement | null) => {
    if (!content) return;
    setHeight(content.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(content.offsetHeight));
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const handleMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, label, [role="alert"]')) return;
    window.installerAPI.startDrag();
  };

  const change = (part: Partial<InstallOptions>) => setChoices((before) => ({ ...before, ...part }));

  const changeDir = async () => {
    const picked = await window.installerAPI.pickDirectory(folder);
    if (!picked) return;
    setFolder(picked.path);
    // Into the one that is there already, not beside it.
    setNewFolder(!picked.hasWindAI);
  };

  /** Both work the same way: a pill while it runs, then the result or the error. */
  const work = async <T extends { ok: boolean; error?: string }>(
    steps: { busy: Step; done: Step; failed: Step },
    run: () => Promise<T>,
    keep: (value: T) => void,
  ) => {
    setChromeDetected(false);
    setProgress(NOT_STARTED);
    setStep(steps.busy);
    try {
      const answer = await run();
      if (!answer.ok) throw new Error(answer.error);
      keep(answer);
      setStep(steps.done);
    } catch (err) {
      setErrorMessage((err instanceof Error && err.message) || 'Close WindAI if it is open, then try again.');
      setStep(steps.failed);
    }
  };

  const install = () =>
    void work(
      { busy: 'installing', done: options.enableChrome ? 'connect-chrome' : afterChrome, failed: 'error' },
      () => window.installerAPI.startInstall(options),
      setResult,
    );
  const uninstall = () =>
    void work(
      { busy: 'uninstalling', done: 'removed', failed: 'uninstall-error' },
      () =>
        window.installerAPI.startUninstall({
          removeAntigravity: Boolean(defaults.antigravityConfigured) && removeAntigravity,
          removeAppData,
        }),
      setUninstallResult,
    );

  const readyLines: string[] = [];
  if (voice === true) readyLines.push('Voice is on. The download starts now.');
  if (voice === false) readyLines.push('You can always change that in Settings.');
  if (claudeFailed) readyLines.push('Claude Code could not be connected. Try it again in Settings.');

  const screens: Record<Step, () => ReactNode> = {
    start: () => (
      <StartStep version={VERSION} onCancel={() => window.installerAPI.close()} onInstall={() => setStep('options')} />
    ),
    options: () => (
      <OptionsStep
        options={options}
        newFolder={newFolder}
        onChange={change}
        onNewFolder={setNewFolder}
        onChangeDir={() => void changeDir()}
        onBack={() => setStep('start')}
        onNext={() => setStep('connections')}
      />
    ),
    connections: () => (
      <ConnectionsStep
        options={options}
        defaults={defaults}
        onChange={change}
        onBack={() => setStep('options')}
        onInstall={install}
      />
    ),
    installing: () => <PillStep title="Installing WindAI" color="#3B9BFF" progress={progress} />,
    'connect-chrome': () => (
      <ConnectChromeStep
        folder={result?.chromeBridgePath ?? ''}
        connected={chromeDetected}
        onLater={askVoice}
        onOpenChrome={() => window.installerAPI.openChrome()}
      />
    ),
    voice: () => (
      <VoiceStep
        onAnswer={(yes) => {
          setVoice(yes);
          setStep('ready');
        }}
      />
    ),
    ready: () => <ReadyStep lines={readyLines} seconds={readySeconds} />,
    error: () => (
      <ErrorStep title="WindAI could not be installed" message={errorMessage} onBack={() => setStep('options')} onRetry={install} />
    ),
    'uninstall-confirm': () => (
      <UninstallConfirmStep
        installDir={defaults.installDir}
        antigravityConfigured={Boolean(defaults.antigravityConfigured)}
        removeAntigravity={removeAntigravity}
        removeAppData={removeAppData}
        onToggleRemoveAntigravity={setRemoveAntigravity}
        onToggleRemoveAppData={setRemoveAppData}
        onCancel={() => window.installerAPI.close()}
        onUninstall={uninstall}
      />
    ),
    uninstalling: () => <PillStep title="Removing WindAI" color="#FF453A" progress={progress} />,
    removed: () => (
      <RemovedStep keptOtherFiles={Boolean(uninstallResult?.preservedOtherFiles)} onClose={() => window.installerAPI.close()} />
    ),
    'uninstall-error': () => (
      <ErrorStep
        title="WindAI could not be removed"
        message={errorMessage}
        onBack={() => setStep('uninstall-confirm')}
        onRetry={uninstall}
      />
    ),
  };

  const { width, radius } = SHAPES[step] ?? CARD;

  // The first drawing of anything takes long. Done before the island opens, no animation waits for it.
  useEffect(() => {
    let left = 16;
    let frame = 0;
    const next = () => {
      left -= 1;
      if (left) frame = requestAnimationFrame(next);
      else setWarm(true);
    };
    void document.fonts.ready.then(() => {
      frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!warm || !height) return;
    const before = area.current;
    const now = { width: width + AROUND.x, height: height + AROUND.y };
    area.current = now;
    window.installerAPI.setArea(Math.max(before.width, now.width), Math.max(before.height, now.height));
    const timer = setTimeout(() => window.installerAPI.setArea(now.width, now.height), 700);
    return () => clearTimeout(timer);
  }, [warm, width, height]);

  return (
    <>
      {!warm && (
        <div aria-hidden="true" inert className="absolute inset-x-5 top-3 h-[500px] overflow-hidden rounded-[40px] opacity-[0.004]">
          {Object.entries(screens).map(([name, screen]) => (
            <motion.div
              key={name}
              initial={{ opacity: 0.3, scale: 0.96 }}
              animate={{ opacity: 0.6, scale: 0.98 }}
              style={{ width: (SHAPES[name as Step] ?? CARD).width }}
              className="absolute left-0 top-0 will-change-[transform,opacity]"
            >
              {screen()}
            </motion.div>
          ))}
        </div>
      )}
      <motion.main
        onMouseDown={handleMouseDown}
        initial={still ? false : AT_REST}
        animate={warm && height ? { width, height, borderRadius: radius, opacity: 1 } : AT_REST}
        transition={still ? { duration: 0 } : { ...ISLAND_SPRING, opacity: { duration: 0.15 } }}
        className="installer-shell relative mx-auto mt-3 overflow-hidden"
      >
        <AnimatePresence initial={false}>
          <motion.div
            key={step}
            variants={STEP_VARIANTS}
            initial="initial"
            animate="animate"
            exit="exit"
            style={{ width, marginLeft: -width / 2 }}
            className="absolute left-1/2 top-0 origin-top will-change-[transform,opacity]"
          >
            {/* Only a very small screen has to scroll. */}
            <div ref={measure} className="relative max-h-[calc(100vh-24px)] overflow-y-auto">
              {screens[step]()}
            </div>
          </motion.div>
        </AnimatePresence>
      </motion.main>
    </>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <SetupShell />
    </MotionConfig>
  );
}
