import type { InstallerAPI } from '@shared/types';

interface WebView2Bridge {
  postMessage: (message: unknown) => void;
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
}

declare global {
  interface Window {
    installerAPI: InstallerAPI;
    __WINDAI_INIT_MODE__?: 'install' | 'uninstall';
    chrome?: {
      webview?: WebView2Bridge;
    };
  }
}

export {};
