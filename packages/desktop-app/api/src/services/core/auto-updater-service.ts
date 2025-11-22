import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, shell, BrowserWindow } from 'electron';
import { EventEmitter } from 'events';

export interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseName?: string;
  releaseDate?: string;
}

export interface UpdateProgress {
  bytesPerSecond: number;
  percent: number;
  transferred: number;
  total: number;
}

export class AutoUpdaterService extends EventEmitter {
  private mainWindow: BrowserWindow | null = null;
  private updateDownloaded = false;
  private isChecking = false;
  private autoUpdaterEnabled = false;
  private readonly GITHUB_REPO_URL =
    process.env.GITHUB_REPO_URL || 'https://github.com/Aglit-AI/desktop-app-release/releases';

  constructor() {
    super();
    this.setupAutoUpdater();
  }

  public setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window;
  }

  private setupAutoUpdater(): void {
    // Configure auto-updater
    autoUpdater.autoDownload = false; // Don't auto-download by default, let user control via settings
    autoUpdater.autoInstallOnAppQuit = true;

    const runningInDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
    if (runningInDev) {
      autoUpdater.updateConfigPath = null;
      console.log('🔧 Auto-updater disabled in development / unpacked mode');
      return;
    }

    const updateConfigPath = path.join(process.resourcesPath, 'app-update.yml');
    if (!fs.existsSync(updateConfigPath)) {
      console.warn(
        `⚠️ Auto-updater disabled: missing update config at ${updateConfigPath}. Skipping update checks.`
      );
      return;
    }

    autoUpdater.updateConfigPath = updateConfigPath;
    this.autoUpdaterEnabled = true;

    // Events
    autoUpdater.on('checking-for-update', () => {
      console.log('🔍 Checking for updates...');
      this.isChecking = true;
      this.emit('checking-for-update');
      this.sendToRenderer('update-checking');
    });

    autoUpdater.on('update-available', info => {
      console.log('✅ Update available:', info.version);
      this.isChecking = false;
      this.emit('update-available', info);
      this.sendToRenderer('update-available', {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      });
    });

    autoUpdater.on('update-not-available', info => {
      console.log('✅ App is up to date:', info.version);
      this.isChecking = false;
      this.emit('update-not-available', info);
      this.sendToRenderer('update-not-available');
    });

    autoUpdater.on('error', error => {
      console.error('❌ Auto-updater error:', error);
      this.isChecking = false;
      this.emit('error', error);
      this.sendToRenderer('update-error', { message: error.message });
    });

    autoUpdater.on('download-progress', progress => {
      console.log(`📥 Download progress: ${Math.round(progress.percent)}%`);
      this.emit('download-progress', progress);
      this.sendToRenderer('update-download-progress', {
        bytesPerSecond: progress.bytesPerSecond,
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
      });
    });

    autoUpdater.on('update-downloaded', info => {
      console.log('✅ Update downloaded, ready to install:', info.version);
      this.updateDownloaded = true;
      this.emit('update-downloaded', info);
      this.sendToRenderer('update-downloaded', {
        version: info.version,
        releaseNotes: info.releaseNotes,
      });
    });
  }

  public async checkForUpdates(): Promise<void> {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping check.');
      return;
    }

    if (this.isChecking) {
      console.log('⏳ Already checking for updates...');
      return;
    }

    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      console.error('❌ Failed to check for updates:', error);
      this.emit('error', error);
    }
  }

  public async downloadUpdate(): Promise<void> {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping download.');
      return;
    }

    try {
      console.log('📥 Starting update download...');
      await autoUpdater.downloadUpdate();
    } catch (error) {
      console.error('❌ Failed to download update:', error);
      this.emit('error', error);
    }
  }

  public installUpdate(): void {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping install.');
      return;
    }

    if (!this.updateDownloaded) {
      console.warn('⚠️ No update downloaded to install');
      return;
    }

    console.log('🚀 Installing update and restarting...');
    setImmediate(() => autoUpdater.quitAndInstall());
  }

  public async showUpdateDialog(updateInfo: UpdateInfo): Promise<boolean> {
    if (!this.mainWindow) {
      console.warn('⚠️ No main window available for update dialog');
      return false;
    }

    const { response } = await dialog.showMessageBox(this.mainWindow, {
      type: 'info',
      title: 'Update Available',
      message: `Aglit AI ${updateInfo.version} is now available.`,
      detail: updateInfo.releaseNotes
        ? `Release Notes:\n${updateInfo.releaseNotes}`
        : 'A new version is available for download.',
      buttons: ['Download Update', 'View Release Notes', 'Later'],
      defaultId: 0,
      cancelId: 2,
    });

    if (response === 0) {
      // Download update
      await this.downloadUpdate();
      return true;
    } else if (response === 1) {
      // View release notes
      const releaseUrl = `${this.GITHUB_REPO_URL}/tag/v${updateInfo.version}`;
      await shell.openExternal(releaseUrl);
      return false;
    }

    return false;
  }

  public async showRestartDialog(): Promise<boolean> {
    if (!this.mainWindow) {
      console.warn('⚠️ No main window available for restart dialog');
      return false;
    }

    const { response } = await dialog.showMessageBox(this.mainWindow, {
      type: 'info',
      title: 'Update Ready',
      message: 'Update downloaded successfully!',
      detail:
        'The update has been downloaded and is ready to install. Would you like to restart Aglit AI now to complete the update?',
      buttons: ['Restart Now', 'Restart Later'],
      defaultId: 0,
      cancelId: 1,
    });

    if (response === 0) {
      this.installUpdate();
      return true;
    }

    return false;
  }

  private sendToRenderer(channel: string, data?: any): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, data);
    }
  }

  public getUpdateStatus(): {
    isChecking: boolean;
    updateDownloaded: boolean;
    version?: string;
  } {
    return {
      isChecking: this.isChecking,
      updateDownloaded: this.updateDownloaded,
    };
  }

  public async checkForUpdatesOnStartup(): Promise<void> {
    if (!this.autoUpdaterEnabled) {
      return;
    }

    // Wait a bit after startup to check for updates
    setTimeout(() => {
      void this.checkForUpdates();
    }, 10000); // Check after 10 seconds
  }

  public enableAutoUpdater(): void {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping scheduling.');
      return;
    }

    // Check for updates on startup
    this.checkForUpdatesOnStartup();

    // Check for updates every 4 hours
    setInterval(
      () => {
        void this.checkForUpdates();
      },
      4 * 60 * 60 * 1000
    );
  }
}
