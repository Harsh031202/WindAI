import { app, Menu, nativeImage, Tray } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';

export interface TrayHandlers {
  isVisible: () => boolean;
  onToggleVisibility: () => void;
  onSendTestNotification: () => void;
  onSimulateChromeAlert: () => void;
  onSimulateDownload: () => void;
  onSimulateBuild: () => void;
  onPreviewGlimpses: () => void;
  onQuit: () => void;
}

export class AppTray {
  private tray: Tray | null = null;
  private readonly handlers: TrayHandlers;

  constructor(handlers: TrayHandlers) {
    this.handlers = handlers;
    const icon = this.loadTrayIcon();
    this.tray = new Tray(icon);
    this.setTooltip('Dynamic Island · Chrome Bridge: Offline');

    this.tray.on('click', () => {
      if (!this.tray || this.tray.isDestroyed()) return;
      this.handlers.onToggleVisibility();
      this.updateMenu();
    });

    this.updateMenu();
  }

  private loadTrayIcon(): Electron.NativeImage {
    const candidates = [
      path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'tray@2x.png'),
      path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'tray.png'),
      path.join(__dirname, '../../resources/tray@2x.png'),
      path.join(__dirname, '../../resources/tray.png'),
      path.join(app.getAppPath(), 'resources/tray@2x.png'),
      path.join(app.getAppPath(), 'resources/tray.png'),
    ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        const img = nativeImage.createFromPath(candidate);
        if (!img.isEmpty()) {
          return img.resize({ width: 16, height: 16, quality: 'best' });
        }
      }
    }

    return nativeImage.createEmpty();
  }

  setTooltip(tip: string): void {
    if (!this.tray || this.tray.isDestroyed()) return;
    this.tray.setToolTip(tip);
  }

  setBridgeStatus(connected: boolean, chromeMediaCount: number): void {
    if (!this.tray || this.tray.isDestroyed()) return;
    const tip = connected
      ? `Dynamic Island · Chrome Bridge: ${chromeMediaCount} ${chromeMediaCount === 1 ? 'tab' : 'tabs'}`
      : 'Dynamic Island · Chrome Bridge: Offline';
    this.setTooltip(tip);
  }

  refreshMenu(): void {
    this.updateMenu();
  }

  updateMenu(): void {
    if (!this.tray || this.tray.isDestroyed()) return;
    const loginSettings = app.getLoginItemSettings();
    const visible = this.handlers.isVisible();

    const menu = Menu.buildFromTemplate([
      {
        label: 'Show / Hide Island',
        type: 'checkbox',
        checked: visible,
        click: () => {
          this.handlers.onToggleVisibility();
          this.updateMenu();
        },
      },
      {
        label: 'Send Test Notification',
        click: () => {
          this.handlers.onSendTestNotification();
        },
      },
      {
        label: 'Simulate YouTube / Gmail Alert',
        click: () => {
          this.handlers.onSimulateChromeAlert();
        },
      },
      {
        label: 'Simulate Chrome Download',
        click: () => {
          this.handlers.onSimulateDownload();
        },
      },
      {
        label: 'Simulate Antigravity Build',
        click: () => {
          this.handlers.onSimulateBuild();
        },
      },
      {
        label: 'Preview Live Glimpses',
        click: () => {
          this.handlers.onPreviewGlimpses();
        },
      },
      {
        label: 'Launch at Startup',
        type: 'checkbox',
        checked: loginSettings.openAtLogin,
        click: (menuItem) => {
          app.setLoginItemSettings({ openAtLogin: menuItem.checked });
          this.updateMenu();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          this.handlers.onQuit();
        },
      },
    ]);

    if (!this.tray || this.tray.isDestroyed()) return;
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
    }
    this.tray = null;
  }

  dispose(): void {
    this.destroy();
  }
}
