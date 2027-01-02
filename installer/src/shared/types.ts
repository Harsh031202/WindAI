export interface PayloadManifest {
  appName: string;
  appVersion: string;
  exeName: string;
  publisher: string;
  totalUncompressedBytes: number;
  entryCount: number;
}

export interface InstallDefaults {
  mode?: 'install' | 'uninstall';
  installDir: string;
  appName: string;
  appVersion: string;
  exeName: string;
  publisher: string;
  launchAtStartup: boolean;
  createDesktopShortcut: boolean;
  createStartMenuShortcut: boolean;
  antigravityDetected: boolean;
  claudeDetected?: boolean;
  /** Not on PCs with an older processor. */
  voiceSupported?: boolean;
  manifestFileCount?: number;
  antigravityConfigured?: boolean;
  chromeEnabled?: boolean;
  hasAppData?: boolean;
}

export interface InstallOptions {
  installDir: string;
  launchAtStartup: boolean;
  createDesktopShortcut: boolean;
  createStartMenuShortcut: boolean;
  enableChrome: boolean;
  enableAntigravity: boolean;
  enableClaude: boolean;
}

export interface PickedFolder {
  path: string;
  hasWindAI: boolean;
}

export interface UninstallOptions {
  removeAntigravity: boolean;
  removeAppData: boolean;
}

export interface UninstallResult {
  ok: boolean;
  removedFilesCount: number;
  preservedOtherFiles: boolean;
  installDir?: string;
  error?: string;
}

export type InstallStage =
  | 'preparing'
  | 'extracting'
  | 'closing'
  | 'files'
  | 'antigravity'
  | 'claude'
  | 'chrome-bridge'
  | 'shortcuts'
  | 'finishing'
  | 'complete'
  | 'error';

export interface InstallProgress {
  stage: InstallStage;
  percent: number;
  caption: string;
  detail?: string;
}

export interface InstallResult {
  ok: boolean;
  installDir: string;
  exePath: string;
  chromeBridgePath: string;
  antigravityConfigured?: boolean;
  claudeConfigured?: boolean;
  chromeEnabled?: boolean;
  error?: string;
}

export interface InstallerAPI {
  getDefaults: () => Promise<InstallDefaults>;
  pickDirectory: (currentPath: string) => Promise<PickedFolder | null>;
  startInstall: (options: InstallOptions) => Promise<InstallResult>;
  startUninstall: (options: UninstallOptions) => Promise<UninstallResult>;
  onProgress: (cb: (progress: InstallProgress) => void) => () => void;
  onChromeExtensionDetected: (cb: () => void) => () => void;
  openChrome: () => void;
  /** Null leaves voice commands as they are. */
  launchApp: (exePath: string, installDir: string, voice: boolean | null) => Promise<void>;
  minimize: () => void;
  close: () => void;
  startDrag: () => void;
  /** The part of the window that takes clicks: this wide in the middle, this high from the top. */
  setArea: (width: number, height: number) => void;
}
