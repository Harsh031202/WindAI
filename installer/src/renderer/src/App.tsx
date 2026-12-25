import type { MouseEvent } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react';
import { Minus, X } from '@phosphor-icons/react';
import type {
  InstallDefaults,
  InstallProgress,
  InstallResult,
  UninstallResult,
} from '@shared/types';
import { CompleteStep } from './components/CompleteStep';
import type { ChromeSetupStatus } from './components/CompleteStep';
import { ConnectChromeStep } from './components/ConnectChromeStep';
import { ErrorStep } from './components/ErrorStep';
import { InstallingStep } from './components/InstallingStep';
import { IntegrationsStep } from './components/IntegrationsStep';
import { RemovedStep } from './components/RemovedStep';
import { UninstallConfirmStep } from './components/UninstallConfirmStep';
import { UninstallingStep } from './components/UninstallingStep';
import { WelcomeStep } from './components/WelcomeStep';
import type { IntroPhase } from './components/WelcomeStep';
import { APPLE_EASE, PILL_SPRING, STEP_SPRING, STEP_VARIANTS } from './motion';

type WizardStep =
  | 'welcome'
  | 'integrations'
  | 'installing'
  | 'connect-chrome'
  | 'complete'
  | 'error'
  | 'uninstall-confirm'
  | 'uninstalling'
  | 'removed'
  | 'uninstall-error';

const FALLBACK_DEFAULTS: InstallDefaults = {
  mode: 'install',
  installDir: '',
  appName: 'WindAI',
  appVersion: '1.0.0',
  exeName: 'windai.exe',
  publisher: 'WindAI',
  launchAtStartup: true,
  createDesktopShortcut: true,
  createStartMenuShortcut: true,
  antigravityDetected: false,
  antigravityConfigured: false,
  chromeEnabled: false,
  hasAppData: false,
};

function stripWindAiSubfolder(raw: string): string {
  const cleaned = (raw || '').trim().replace(/[\\/]+$/, '');
  if (/\\windai$/i.test(cleaned)) {
    const parent = cleaned.replace(/[\\/]windai$/i, '').trim();
    if (parent.length > 0 && !/^[a-zA-Z]:$/.test(parent)) {
      return parent;
    }
    if (/^[a-zA-Z]:$/.test(parent)) {
      return `${parent}\\`;
    }
  }
  return cleaned;
}

function computeEffectiveInstallDir(baseDir: string, createSubfolder: boolean): string {
  const trimmed = (baseDir || '').trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  if (!createSubfolder) return trimmed;
  if (/[\\/]windai$/i.test(trimmed)) return trimmed;
  return `${trimmed}\\WindAI`;
}

function SetupShell() {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const initialMode = window.__WINDAI_INIT_MODE__ === 'uninstall' ? 'uninstall' : 'install';
  const [mode, setMode] = useState<'install' | 'uninstall'>(initialMode);
  const [step, setStep] = useState<WizardStep>(
    initialMode === 'uninstall' ? 'uninstall-confirm' : 'welcome',
  );
  const [introPhase, setIntroPhase] = useState<IntroPhase>(
    prefersReducedMotion || initialMode === 'uninstall' ? 'reveal' : 'blank',
  );
  const [defaults, setDefaults] = useState<InstallDefaults>(FALLBACK_DEFAULTS);
  const [baseDir, setBaseDir] = useState('');
  const [createSubfolder, setCreateSubfolder] = useState(true);
  const [launchAtStartup, setLaunchAtStartup] = useState(true);
  const [createDesktopShortcut, setCreateDesktopShortcut] = useState(true);
  const [createStartMenuShortcut, setCreateStartMenuShortcut] = useState(true);
  const [enableChrome, setEnableChrome] = useState(true);
  const [enableAntigravity, setEnableAntigravity] = useState(false);
  const [enableClaude, setEnableClaude] = useState(false);
  const [removeAntigravity, setRemoveAntigravity] = useState(true);
  const [removeAppData, setRemoveAppData] = useState(false);
  const [chromeDetected, setChromeDetected] = useState(false);
  const [chromeStatus, setChromeStatus] = useState<ChromeSetupStatus>('disabled');
  const [progress, setProgress] = useState<InstallProgress>({
    stage: initialMode === 'uninstall' ? 'closing' : 'preparing',
    percent: 0,
    caption: initialMode === 'uninstall' ? 'Closing WindAI...' : 'Preparing WindAI...',
  });
  const [result, setResult] = useState<InstallResult | null>(null);
  const [uninstallResult, setUninstallResult] = useState<UninstallResult | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    if (prefersReducedMotion || mode === 'uninstall') {
      setIntroPhase('reveal');
      return;
    }

    const tHeroIn = window.setTimeout(() => setIntroPhase('hero-in'), 450);
    const tHeroMove = window.setTimeout(() => setIntroPhase('hero-move'), 2050);
    const tReveal = window.setTimeout(() => setIntroPhase('reveal'), 3300);

    return () => {
      window.clearTimeout(tHeroIn);
      window.clearTimeout(tHeroMove);
      window.clearTimeout(tReveal);
    };
  }, [prefersReducedMotion, mode]);

  useEffect(() => {
    let mounted = true;
    void window.installerAPI
      .getDefaults()
      .then((data) => {
        if (!mounted) return;
        setDefaults(data);
        if (data.mode === 'uninstall') {
          setBaseDir(data.installDir);
          setMode('uninstall');
          setIntroPhase('reveal');
          setStep((prev) => (prev === 'welcome' ? 'uninstall-confirm' : prev));
          setRemoveAntigravity(Boolean(data.antigravityConfigured));
          setRemoveAppData(false);
        } else {
          setBaseDir(stripWindAiSubfolder(data.installDir));
          setLaunchAtStartup(data.launchAtStartup);
          setCreateDesktopShortcut(data.createDesktopShortcut);
          setCreateStartMenuShortcut(data.createStartMenuShortcut);
          setEnableAntigravity(Boolean(data.antigravityDetected));
          setEnableClaude(Boolean(data.claudeDetected));
        }
      })
      .catch(() => {
        // Fallback defaults remain active if host query fails.
      });

    const unsubProgress = window.installerAPI.onProgress((next) => {
      if (!mounted) return;
      setProgress(next);
    });

    const unsubDetected = window.installerAPI.onChromeExtensionDetected(() => {
      if (!mounted) return;
      setChromeDetected(true);
    });

    return () => {
      mounted = false;
      unsubProgress();
      unsubDetected();
    };
  }, []);

  const handleHeaderMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag="true"]')) return;
    window.installerAPI.startDrag();
  };

  const effectiveInstallDir =
    mode === 'uninstall' ? baseDir : computeEffectiveInstallDir(baseDir, createSubfolder);

  const handleChangeDir = async () => {
    const picked = await window.installerAPI.pickDirectory(baseDir || effectiveInstallDir);
    if (picked) {
      setBaseDir(picked);
    }
  };

  const handleStartInstall = async () => {
    setErrorMessage('');
    setChromeDetected(false);
    setChromeStatus(enableChrome ? 'skipped' : 'disabled');
    setProgress({
      stage: 'preparing',
      percent: 4,
      caption: 'Preparing WindAI...',
    });
    setStep('installing');

    try {
      const res = await window.installerAPI.startInstall({
        installDir: effectiveInstallDir,
        launchAtStartup,
        createDesktopShortcut,
        createStartMenuShortcut,
        enableChrome,
        enableAntigravity,
        enableClaude,
      });
      if (res.ok) {
        setResult(res);
        if (enableChrome && res.chromeEnabled !== false) {
          setStep('connect-chrome');
        } else {
          setChromeStatus('disabled');
          setStep('complete');
        }
      } else {
        setErrorMessage(res.error || 'Installation failed.');
        setStep('error');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Installation failed.');
      setStep('error');
    }
  };

  const handleStartUninstall = async () => {
    setErrorMessage('');
    setProgress({
      stage: 'closing',
      percent: 4,
      caption: 'Closing WindAI...',
      detail: 'Stopping active instances',
    });
    setStep('uninstalling');

    try {
      const res = await window.installerAPI.startUninstall({
        removeAntigravity: Boolean(defaults.antigravityConfigured) && removeAntigravity,
        removeAppData,
      });
      if (res.ok) {
        setUninstallResult(res);
        setStep('removed');
      } else {
        setErrorMessage(res.error || 'Uninstall failed.');
        setStep('uninstall-error');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Uninstall failed.');
      setStep('uninstall-error');
    }
  };

  const handleSkipChrome = () => {
    window.installerAPI.skipChromeExtension();
    setChromeStatus('skipped');
    setStep('complete');
  };

  const handleChromeAutoAdvance = useCallback(() => {
    setChromeStatus('connected');
    setStep('complete');
  }, []);

  const isUninstall = mode === 'uninstall';
  const totalDots = isUninstall ? 3 : enableChrome ? 5 : 4;
  const activeDotIndex = isUninstall
    ? step === 'uninstall-confirm'
      ? 0
      : step === 'uninstalling' || step === 'uninstall-error'
        ? 1
        : 2
    : step === 'welcome'
      ? 0
      : step === 'integrations'
        ? 1
        : step === 'installing' || step === 'error'
          ? 2
          : step === 'connect-chrome'
            ? 3
            : totalDots - 1;

  const isBusy = step === 'installing' || step === 'uninstalling';
  const showChrome = isUninstall || introPhase === 'reveal' || step !== 'welcome';

  return (
    <div className="flex h-full w-full items-center justify-center bg-transparent p-7">
      <motion.div
        data-installer-shell="true"
        initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.975 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: APPLE_EASE }}
        className="installer-shell flex h-[396px] w-[524px] flex-col overflow-hidden rounded-[28px]"
      >
        {/* Minimal Draggable Titlebar */}
        <header
          onMouseDown={handleHeaderMouseDown}
          className="flex h-[42px] shrink-0 cursor-default items-center justify-between px-5 pt-1"
        >
          <motion.div
            initial={false}
            animate={{ opacity: showChrome ? 1 : 0 }}
            transition={{ duration: 0.95, ease: APPLE_EASE }}
            className={`flex w-full items-center justify-between ${showChrome ? 'pointer-events-auto' : 'pointer-events-none'}`}
          >
            <div className="flex items-center gap-1.5" aria-label="Setup progress">
              {Array.from({ length: totalDots }, (_, idx) => {
                const isActive = idx === activeDotIndex;
                const dotColor =
                  (step === 'complete' || step === 'removed') && isActive
                    ? '#30D158'
                    : (isUninstall || step === 'error') && isActive
                      ? '#FF453A'
                      : isActive
                        ? '#0A84FF'
                        : 'rgba(255, 255, 255, 0.18)';

                return (
                  <motion.span
                    key={idx}
                    layout
                    transition={PILL_SPRING}
                    style={{ backgroundColor: dotColor }}
                    className={`block h-[6px] rounded-full ${isActive ? 'w-[20px]' : 'w-[6px]'}`}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-1.5" data-no-drag="true">
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => window.installerAPI.minimize()}
                aria-label={isUninstall ? 'Minimize uninstaller' : 'Minimize installer'}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.06] text-white/70 transition-colors hover:bg-white/[0.12] hover:text-white/95 outline-none"
              >
                <Minus size={13} weight="bold" aria-hidden="true" />
              </motion.button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                disabled={isBusy}
                onClick={() => window.installerAPI.close()}
                aria-label={isUninstall ? 'Close uninstaller' : 'Close installer'}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.06] text-white/70 transition-colors hover:bg-white/[0.12] hover:text-white/95 disabled:cursor-default disabled:opacity-35 outline-none"
              >
                <X size={13} weight="bold" aria-hidden="true" />
              </motion.button>
            </div>
          </motion.div>
        </header>

        {/* Animated Step Stage */}
        <main className="relative min-h-0 flex-1 overflow-hidden px-6 pb-5 pt-0.5">
          <AnimatePresence mode="wait" initial={false}>
            {step === 'welcome' && (
              <motion.div
                key="welcome"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <WelcomeStep
                  defaults={defaults}
                  installDir={effectiveInstallDir}
                  createSubfolder={createSubfolder}
                  launchAtStartup={launchAtStartup}
                  createDesktopShortcut={createDesktopShortcut}
                  createStartMenuShortcut={createStartMenuShortcut}
                  introPhase={introPhase}
                  onChangeDir={() => void handleChangeDir()}
                  onToggleCreateSubfolder={setCreateSubfolder}
                  onToggleStartup={setLaunchAtStartup}
                  onToggleDesktopShortcut={setCreateDesktopShortcut}
                  onToggleStartMenuShortcut={setCreateStartMenuShortcut}
                  onInstall={() => setStep('integrations')}
                />
              </motion.div>
            )}

            {step === 'integrations' && (
              <motion.div
                key="integrations"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <IntegrationsStep
                  enableChrome={enableChrome}
                  enableAntigravity={enableAntigravity}
                  antigravityDetected={defaults.antigravityDetected}
                  onToggleChrome={setEnableChrome}
                  onToggleAntigravity={setEnableAntigravity}
                  enableClaude={enableClaude}
                  claudeDetected={Boolean(defaults.claudeDetected)}
                  onToggleClaude={setEnableClaude}
                  onBack={() => setStep('welcome')}
                  onInstall={() => void handleStartInstall()}
                />
              </motion.div>
            )}

            {step === 'installing' && (
              <motion.div
                key="installing"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <InstallingStep progress={progress} />
              </motion.div>
            )}

            {step === 'connect-chrome' && result && (
              <motion.div
                key="connect-chrome"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <ConnectChromeStep
                  chromeBridgePath={result.chromeBridgePath}
                  detected={chromeDetected}
                  onSkip={handleSkipChrome}
                  onOpenChromeExtensions={() =>
                    window.installerAPI.openChromeExtensions(result.chromeBridgePath)
                  }
                  onCopyPath={(p) => window.installerAPI.copyPath(p)}
                  onAutoAdvance={handleChromeAutoAdvance}
                />
              </motion.div>
            )}

            {step === 'complete' && result && (
              <motion.div
                key="complete"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <CompleteStep
                  result={result}
                  chromeStatus={chromeStatus}
                  claudeWanted={enableClaude}
                  onOpenFolder={(p) => void window.installerAPI.openFolder(p)}
                  onClose={() => window.installerAPI.close()}
                  onLaunch={() =>
                    void window.installerAPI.launchApp(result.exePath, result.installDir)
                  }
                />
              </motion.div>
            )}

            {step === 'error' && (
              <motion.div
                key="error"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <ErrorStep
                  message={errorMessage}
                  onBack={() => setStep('integrations')}
                  onRetry={() => void handleStartInstall()}
                />
              </motion.div>
            )}

            {step === 'uninstall-confirm' && (
              <motion.div
                key="uninstall-confirm"
                variants={STEP_VARIANTS}
                initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <UninstallConfirmStep
                  installDir={effectiveInstallDir}
                  antigravityConfigured={Boolean(defaults.antigravityConfigured)}
                  chromeEnabled={Boolean(defaults.chromeEnabled)}
                  removeAntigravity={removeAntigravity}
                  removeAppData={removeAppData}
                  onToggleRemoveAntigravity={setRemoveAntigravity}
                  onToggleRemoveAppData={setRemoveAppData}
                  onCancel={() => window.installerAPI.close()}
                  onUninstall={() => void handleStartUninstall()}
                />
              </motion.div>
            )}

            {step === 'uninstalling' && (
              <motion.div
                key="uninstalling"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <UninstallingStep progress={progress} />
              </motion.div>
            )}

            {step === 'removed' && uninstallResult && (
              <motion.div
                key="removed"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <RemovedStep
                  result={uninstallResult}
                  onClose={() => window.installerAPI.close()}
                />
              </motion.div>
            )}

            {step === 'uninstall-error' && (
              <motion.div
                key="uninstall-error"
                variants={STEP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={STEP_SPRING}
                className="h-full"
              >
                <ErrorStep
                  title="Uninstall Failed"
                  message={errorMessage}
                  onBack={() => setStep('uninstall-confirm')}
                  onRetry={() => void handleStartUninstall()}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </motion.div>
    </div>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <SetupShell />
    </MotionConfig>
  );
}
