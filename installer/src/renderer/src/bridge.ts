import type {
  InstallDefaults,
  InstallOptions,
  InstallProgress,
  InstallResult,
  InstallerAPI,
  UninstallOptions,
  UninstallResult,
} from '@shared/types';

interface RpcResponseEnvelope {
  type: 'response';
  reqId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

interface ProgressEnvelope {
  type: 'progress';
  payload: InstallProgress;
}

interface ChromeDetectedEnvelope {
  type: 'chrome-extension-detected';
}

type HostEnvelope = RpcResponseEnvelope | ProgressEnvelope | ChromeDetectedEnvelope;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

const pending = new Map<string, PendingRequest>();
const progressListeners = new Set<(progress: InstallProgress) => void>();
const chromeDetectedListeners = new Set<() => void>();
let requestCounter = 0;

function getWebView() {
  return window.chrome?.webview;
}

function parseEnvelope(raw: unknown): HostEnvelope | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as HostEnvelope;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') {
    return raw as HostEnvelope;
  }
  return null;
}

function installMessageListener(): void {
  const webview = getWebView();
  if (!webview) return;

  webview.addEventListener('message', (event: MessageEvent) => {
    const msg = parseEnvelope(event.data);
    if (!msg) return;

    if (msg.type === 'progress' && msg.payload) {
      for (const listener of progressListeners) {
        listener(msg.payload);
      }
      return;
    }

    if (msg.type === 'chrome-extension-detected') {
      for (const listener of chromeDetectedListeners) {
        listener();
      }
      return;
    }

    if (msg.type === 'response' && msg.reqId) {
      const entry = pending.get(msg.reqId);
      if (!entry) return;
      pending.delete(msg.reqId);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.error || 'Installer host error'));
      }
    }
  });
}

function post(message: Record<string, unknown>): void {
  const webview = getWebView();
  if (!webview) return;
  webview.postMessage(message);
}

function invoke<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const webview = getWebView();
  if (!webview) {
    return Promise.reject(new Error('WebView2 bridge is unavailable'));
  }

  requestCounter += 1;
  const reqId = `req_${requestCounter}`;

  return new Promise<T>((resolve, reject) => {
    pending.set(reqId, {
      resolve: (val) => resolve(val as T),
      reject,
    });
    webview.postMessage({ type, reqId, ...payload });
  });
}

const FALLBACK_DEFAULTS: InstallDefaults = {
  installDir: 'C:\\Users\\User\\AppData\\Local\\Programs\\WindAI',
  appName: 'WindAI',
  appVersion: '1.0.0',
  exeName: 'WindAI-Island.exe',
  publisher: 'WindAI',
  launchAtStartup: true,
  createDesktopShortcut: true,
  createStartMenuShortcut: true,
  antigravityDetected: false,
};

const api: InstallerAPI = {
  getDefaults: () => {
    if (!getWebView()) return Promise.resolve(FALLBACK_DEFAULTS);
    return invoke<InstallDefaults>('get-defaults');
  },
  pickDirectory: (currentPath: string) => {
    if (!getWebView()) return Promise.resolve(null);
    return invoke<string | null>('pick-folder', { currentPath });
  },
  startInstall: (options: InstallOptions) => {
    if (!getWebView()) {
      return Promise.resolve<InstallResult>({
        ok: false,
        installDir: options.installDir,
        exePath: '',
        chromeBridgePath: '',
        error: 'Native installer host is unavailable.',
      });
    }
    return invoke<InstallResult>('start-install', { options });
  },
  startUninstall: (options: UninstallOptions) => {
    if (!getWebView()) {
      return Promise.resolve<UninstallResult>({
        ok: false,
        removedFilesCount: 0,
        preservedOtherFiles: false,
        error: 'Native uninstaller host is unavailable.',
      });
    }
    return invoke<UninstallResult>('start-uninstall', { options });
  },
  onProgress: (cb: (progress: InstallProgress) => void) => {
    progressListeners.add(cb);
    return () => {
      progressListeners.delete(cb);
    };
  },
  onChromeExtensionDetected: (cb: () => void) => {
    chromeDetectedListeners.add(cb);
    return () => {
      chromeDetectedListeners.delete(cb);
    };
  },
  skipChromeExtension: () => {
    post({ type: 'skip-chrome-extension' });
  },
  openChromeExtensions: (extDir: string) => {
    post({ type: 'open-chrome-extensions', extDir });
  },
  openFolder: async (targetPath: string) => {
    post({ type: 'open-folder', targetPath });
  },
  copyPath: (targetPath: string) => {
    if (!getWebView()) return Promise.resolve(false);
    return invoke<boolean>('copy-path', { targetPath });
  },
  launchApp: async (exePath: string, installDir: string) => {
    post({ type: 'launch-app', exePath, installDir });
  },
  minimize: () => {
    post({ type: 'minimize' });
  },
  close: () => {
    post({ type: 'close' });
  },
  startDrag: () => {
    post({ type: 'drag-window' });
  },
};

installMessageListener();
window.installerAPI = api;
