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
  pickDirectory: (currentPath: string) => Promise<string | null>;
  startInstall: (options: InstallOptions) => Promise<InstallResult>;
  startUninstall: (options: UninstallOptions) => Promise<UninstallResult>;
  onProgress: (cb: (progress: InstallProgress) => void) => () => void;
  onChromeExtensionDetected: (cb: () => void) => () => void;
  skipChromeExtension: () => void;
  openChromeExtensions: (extDir: string) => void;
  openFolder: (targetPath: string) => Promise<void>;
  copyPath: (targetPath: string) => Promise<boolean>;
  launchApp: (exePath: string, installDir: string) => Promise<void>;
  minimize: () => void;
  close: () => void;
  startDrag: () => void;
}
