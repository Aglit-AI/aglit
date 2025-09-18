"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AutoUpdaterService = void 0;
const electron_updater_1 = require("electron-updater");
const electron_1 = require("electron");
const events_1 = require("events");
class AutoUpdaterService extends events_1.EventEmitter {
    constructor() {
        super();
        this.mainWindow = null;
        this.updateDownloaded = false;
        this.isChecking = false;
        this.setupAutoUpdater();
    }
    setMainWindow(window) {
        this.mainWindow = window;
    }
    setupAutoUpdater() {
        // Configure auto-updater
        electron_updater_1.autoUpdater.autoDownload = false; // Don't auto-download, ask user first
        electron_updater_1.autoUpdater.autoInstallOnAppQuit = true;
        // Set update server (GitHub releases)
        if (process.env.NODE_ENV === 'development') {
            // In development, use a local update server or disable updates
            electron_updater_1.autoUpdater.updateConfigPath = null;
            console.log('🔧 Auto-updater disabled in development mode');
            return;
        }
        // Events
        electron_updater_1.autoUpdater.on('checking-for-update', () => {
            console.log('🔍 Checking for updates...');
            this.isChecking = true;
            this.emit('checking-for-update');
            this.sendToRenderer('update-checking');
        });
        electron_updater_1.autoUpdater.on('update-available', (info) => {
            console.log('✅ Update available:', info.version);
            this.isChecking = false;
            this.emit('update-available', info);
            this.sendToRenderer('update-available', {
                version: info.version,
                releaseNotes: info.releaseNotes,
                releaseName: info.releaseName,
                releaseDate: info.releaseDate
            });
        });
        electron_updater_1.autoUpdater.on('update-not-available', (info) => {
            console.log('✅ App is up to date:', info.version);
            this.isChecking = false;
            this.emit('update-not-available', info);
            this.sendToRenderer('update-not-available');
        });
        electron_updater_1.autoUpdater.on('error', (error) => {
            console.error('❌ Auto-updater error:', error);
            this.isChecking = false;
            this.emit('error', error);
            this.sendToRenderer('update-error', { message: error.message });
        });
        electron_updater_1.autoUpdater.on('download-progress', (progress) => {
            console.log(`📥 Download progress: ${Math.round(progress.percent)}%`);
            this.emit('download-progress', progress);
            this.sendToRenderer('update-download-progress', {
                bytesPerSecond: progress.bytesPerSecond,
                percent: progress.percent,
                transferred: progress.transferred,
                total: progress.total
            });
        });
        electron_updater_1.autoUpdater.on('update-downloaded', (info) => {
            console.log('✅ Update downloaded, ready to install:', info.version);
            this.updateDownloaded = true;
            this.emit('update-downloaded', info);
            this.sendToRenderer('update-downloaded', {
                version: info.version,
                releaseNotes: info.releaseNotes
            });
        });
    }
    async checkForUpdates() {
        if (process.env.NODE_ENV === 'development') {
            console.log('🔧 Auto-updater disabled in development mode');
            return;
        }
        if (this.isChecking) {
            console.log('⏳ Already checking for updates...');
            return;
        }
        try {
            await electron_updater_1.autoUpdater.checkForUpdates();
        }
        catch (error) {
            console.error('❌ Failed to check for updates:', error);
            this.emit('error', error);
        }
    }
    async downloadUpdate() {
        if (process.env.NODE_ENV === 'development') {
            console.log('🔧 Auto-updater disabled in development mode');
            return;
        }
        try {
            console.log('📥 Starting update download...');
            await electron_updater_1.autoUpdater.downloadUpdate();
        }
        catch (error) {
            console.error('❌ Failed to download update:', error);
            this.emit('error', error);
        }
    }
    installUpdate() {
        if (process.env.NODE_ENV === 'development') {
            console.log('🔧 Auto-updater disabled in development mode');
            return;
        }
        if (!this.updateDownloaded) {
            console.warn('⚠️ No update downloaded to install');
            return;
        }
        console.log('🚀 Installing update and restarting...');
        setImmediate(() => electron_updater_1.autoUpdater.quitAndInstall());
    }
    async showUpdateDialog(updateInfo) {
        if (!this.mainWindow) {
            console.warn('⚠️ No main window available for update dialog');
            return false;
        }
        const { response } = await electron_1.dialog.showMessageBox(this.mainWindow, {
            type: 'info',
            title: 'Update Available',
            message: `Aglit AI ${updateInfo.version} is now available.`,
            detail: updateInfo.releaseNotes ?
                `Release Notes:\n${updateInfo.releaseNotes}` :
                'A new version is available for download.',
            buttons: ['Download Update', 'View Release Notes', 'Later'],
            defaultId: 0,
            cancelId: 2
        });
        if (response === 0) {
            // Download update
            await this.downloadUpdate();
            return true;
        }
        else if (response === 1) {
            // View release notes
            const releaseUrl = `https://github.com/anthropics/enterprise-desktop/releases/tag/v${updateInfo.version}`;
            await electron_1.shell.openExternal(releaseUrl);
            return false;
        }
        return false;
    }
    async showRestartDialog() {
        if (!this.mainWindow) {
            console.warn('⚠️ No main window available for restart dialog');
            return false;
        }
        const { response } = await electron_1.dialog.showMessageBox(this.mainWindow, {
            type: 'info',
            title: 'Update Ready',
            message: 'Update downloaded successfully!',
            detail: 'The update has been downloaded and is ready to install. Would you like to restart Aglit AI now to complete the update?',
            buttons: ['Restart Now', 'Restart Later'],
            defaultId: 0,
            cancelId: 1
        });
        if (response === 0) {
            this.installUpdate();
            return true;
        }
        return false;
    }
    sendToRenderer(channel, data) {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send(channel, data);
        }
    }
    getUpdateStatus() {
        return {
            isChecking: this.isChecking,
            updateDownloaded: this.updateDownloaded
        };
    }
    async checkForUpdatesOnStartup() {
        // Wait a bit after startup to check for updates
        setTimeout(() => {
            this.checkForUpdates();
        }, 10000); // Check after 10 seconds
    }
    enableAutoUpdater() {
        if (process.env.NODE_ENV === 'development') {
            console.log('🔧 Auto-updater disabled in development mode');
            return;
        }
        // Check for updates on startup
        this.checkForUpdatesOnStartup();
        // Check for updates every 4 hours
        setInterval(() => {
            this.checkForUpdates();
        }, 4 * 60 * 60 * 1000);
    }
}
exports.AutoUpdaterService = AutoUpdaterService;
