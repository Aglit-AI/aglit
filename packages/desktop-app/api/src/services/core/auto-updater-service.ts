import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, dialog, shell, BrowserWindow, session } from 'electron';
import { EventEmitter } from 'events';
import { execSync } from 'node:child_process';

const VERSION_FILE = 'last-version.txt';
const UPDATE_READY_DELAY_MS = 5000; // 5 seconds delay to allow file system to sync
const MAX_SIGNATURE_WAIT_MS = 30000; // 30 seconds max wait for signature verification
const SIGNATURE_CHECK_INTERVAL_MS = 1000; // Check every second

export interface UpdateInfo {
  version: string;
  releaseNotes?: string | Array<{ note: string | null }> | null;
  releaseName?: string | null;
  releaseDate?: string | null;
  isRequired?: boolean;
}

export interface UpdateProgress {
  bytesPerSecond: number;
  percent: number;
  transferred: number;
  total: number;
}

type UpdateCheckStatus = 'available' | 'not-available' | 'error';

interface UpdateCheckResult {
  status: UpdateCheckStatus;
  info?: UpdateInfo;
  error?: Error;
  repoSlug?: string;
}

export class AutoUpdaterService extends EventEmitter {
  private mainWindow: BrowserWindow | null = null;
  private updateDownloaded = false;
  private isChecking = false;
  private autoUpdaterEnabled = false;
  private autoUpdaterEventsRegistered = false;
  private autoInstallAfterDownload = false;
  private customFeedActive = false;
  private availableVersion: string | null = null;
  private currentCheckResolve: ((result: UpdateCheckResult) => void) | null = null;
  private multiRepoCheckActive = false;
  private multiRepoCheckNotified = false;
  private activeRepoSlug: string | null = null;
  private lastSuccessfulRepoSlug: string | null = null;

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
    this.autoInstallAfterDownload = this.shouldAutoInstallAfterDownload(runningInDev);
    console.log(
      `📋 [AutoUpdater] Auto-install after download: ${this.autoInstallAfterDownload} (runningInDev: ${runningInDev})`
    );
    const customFeedUrl =
      process.env.AGLIT_UPDATE_FEED_URL ||
      process.env.AGLIT_DEV_UPDATE_FEED_URL ||
      process.env.AGLIT_LOCAL_UPDATE_URL;

    if (customFeedUrl && this.configureCustomFeed(customFeedUrl, runningInDev)) {
      this.customFeedActive = true;
      this.registerAutoUpdaterEvents();
      return;
    }
    this.customFeedActive = false;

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
    this.registerAutoUpdaterEvents();
  }

  private configureCustomFeed(feedUrl: string, runningInDev: boolean): boolean {
    const trimmedUrl = feedUrl.trim();
    if (!trimmedUrl) {
      console.warn('⚠️ Custom auto-update feed URL is empty, skipping override.');
      return false;
    }

    try {
      // Validate URL - throws if invalid
      new URL(trimmedUrl);
    } catch (error) {
      console.error('⚠️ Invalid custom auto-update feed URL:', error);
      return false;
    }

    const normalizedUrl = trimmedUrl.replace(/\/+$/, '');
    const channel = process.env.AGLIT_UPDATE_CHANNEL || 'latest';

    try {
      if (runningInDev) {
        const devConfigPath = this.writeDevUpdateConfig(normalizedUrl, channel);
        if (devConfigPath) {
          autoUpdater.forceDevUpdateConfig = true;
          autoUpdater.updateConfigPath = devConfigPath;
        } else {
          autoUpdater.forceDevUpdateConfig = false;
          autoUpdater.updateConfigPath = null;
        }
        this.autoInstallAfterDownload = this.shouldAutoInstallAfterDownload(runningInDev);
      } else {
        autoUpdater.forceDevUpdateConfig = false;
        autoUpdater.updateConfigPath = null;
      }

      autoUpdater.setFeedURL({
        provider: 'generic',
        url: normalizedUrl,
        channel,
      });

      this.autoUpdaterEnabled = true;
      this.customFeedActive = true;
      console.log(`🔧 Auto-updater using custom feed ${normalizedUrl} (channel: ${channel})`);
      return true;
    } catch (error) {
      console.error('❌ Failed to configure custom auto-update feed:', error);
      return false;
    }
  }

  private resolveUpdaterCacheDirName(): string | null {
    const configPaths = new Set<string>();
    if (autoUpdater.updateConfigPath) {
      configPaths.add(autoUpdater.updateConfigPath);
    }

    const defaultConfigPath = path.join(process.resourcesPath, 'app-update.yml');
    configPaths.add(defaultConfigPath);

    for (const configPath of configPaths) {
      try {
        if (!fs.existsSync(configPath)) {
          continue;
        }

        const contents = fs.readFileSync(configPath, 'utf8');
        const match = contents.match(/^updaterCacheDirName:\s*['"]?(.+?)['"]?\s*$/m);
        if (match?.[1]) {
          return match[1].trim();
        }
      } catch (error) {
        console.warn('⚠️ Failed reading updater cache dir name from config:', error);
      }
    }

    return null;
  }

  private seedWindowsInstallerCache(downloadedFile?: string): void {
    if (process.platform !== 'win32' || !downloadedFile) {
      return;
    }

    const cacheDirName = this.resolveUpdaterCacheDirName();
    if (!cacheDirName) {
      return;
    }

    const sourcePath = downloadedFile.trim();
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      return;
    }

    const localAppData = process.env.LOCALAPPDATA || app.getPath('appData');
    const cacheDir = path.join(localAppData, cacheDirName);
    const installerPath = path.join(cacheDir, 'installer.exe');

    try {
      if (fs.existsSync(installerPath)) {
        return;
      }

      fs.mkdirSync(cacheDir, { recursive: true });
      fs.copyFileSync(sourcePath, installerPath);
      console.log(`✅ Seeded updater cache installer at ${installerPath}`);
    } catch (error) {
      console.warn('⚠️ Failed to seed updater cache installer:', error);
    }
  }

  private registerAutoUpdaterEvents(): void {
    if (this.autoUpdaterEventsRegistered) {
      return;
    }
    this.autoUpdaterEventsRegistered = true;

    // Events
    autoUpdater.on('checking-for-update', () => {
      if (this.multiRepoCheckActive) {
        if (!this.multiRepoCheckNotified) {
          this.multiRepoCheckNotified = true;
          this.emitCheckingForUpdate();
        }
        return;
      }

      this.emitCheckingForUpdate();
    });

    autoUpdater.on('update-available', info => {
      const repoSlug =
        this.activeRepoSlug || this.resolveRepoFromUpdateConfig() || this.resolveDefaultRepoSlug();

      if (this.currentCheckResolve) {
        const resolve = this.currentCheckResolve;
        this.currentCheckResolve = null;
        resolve({ status: 'available', info, repoSlug });
      }

      if (this.multiRepoCheckActive) {
        return;
      }

      this.emitUpdateAvailable(info, repoSlug);
    });

    autoUpdater.on('update-not-available', info => {
      if (this.currentCheckResolve) {
        const resolve = this.currentCheckResolve;
        this.currentCheckResolve = null;
        resolve({ status: 'not-available', info });
      }

      if (this.multiRepoCheckActive) {
        return;
      }

      this.emitUpdateNotAvailable(info);
    });

    autoUpdater.on('error', error => {
      if (this.currentCheckResolve) {
        const resolve = this.currentCheckResolve;
        this.currentCheckResolve = null;
        resolve({ status: 'error', error });
      }

      if (this.multiRepoCheckActive) {
        return;
      }

      this.emitUpdateError(error);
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
      console.log(`📋 Auto-install setting: ${this.autoInstallAfterDownload}`);
      this.seedWindowsInstallerCache((info as { downloadedFile?: string }).downloadedFile);
      this.updateDownloaded = true;
      this.availableVersion = info.version ?? this.availableVersion;
      this.emit('update-downloaded', info);
      this.sendToRenderer('update-downloaded', {
        version: info.version,
        releaseNotes: info.releaseNotes,
      });

      if (this.autoInstallAfterDownload) {
        console.log(
          `⚡ Auto-install enabled; waiting ${UPDATE_READY_DELAY_MS}ms for file system sync...`
        );
        setTimeout(async () => {
          try {
            // Wait for the extracted update to be properly signed before installing
            // This helps mitigate race conditions with Squirrel.Mac's ShipIt
            const updateReady = await this.waitForUpdateSignature();
            if (updateReady) {
              console.log('🚀 Auto-install: calling installUpdate()...');
              this.installUpdate();
            } else {
              console.warn('⚠️ Update signature not verified, proceeding anyway...');
              this.installUpdate();
            }
          } catch (error) {
            console.error('❌ Auto-install after download failed:', error);
            // Still try to install even if verification failed
            this.installUpdate();
          }
        }, UPDATE_READY_DELAY_MS);
      } else {
        console.log('⏸️ Auto-install disabled; waiting for user to click Restart & Install');
      }
    });
  }

  private emitCheckingForUpdate(): void {
    console.log('🔍 Checking for updates...');
    this.isChecking = true;
    // Clear stale state so callers don't see old availability results during a fresh check
    this.availableVersion = null;
    this.updateDownloaded = false;
    this.emit('checking-for-update');
    this.sendToRenderer('update-checking');
  }

  private emitUpdateAvailable(info: UpdateInfo, repoSlug?: string): void {
    console.log('✅ Update available:', info.version);
    this.isChecking = false;
    this.availableVersion = info.version;
    this.updateDownloaded = false;
    const isRequired = this.isRequiredUpdate(info.releaseNotes);
    if (isRequired) {
      console.log('🔴 This is a REQUIRED update');
    }
    if (repoSlug) {
      this.lastSuccessfulRepoSlug = repoSlug;
    }
    this.emit('update-available', info);
    this.sendToRenderer('update-available', {
      version: info.version,
      releaseNotes: info.releaseNotes,
      releaseName: info.releaseName,
      releaseDate: info.releaseDate,
      isRequired,
    });
  }

  private emitUpdateNotAvailable(info?: UpdateInfo): void {
    const version = info?.version ?? app.getVersion();
    console.log('✅ App is up to date:', version);
    this.isChecking = false;
    this.availableVersion = null;
    this.updateDownloaded = false;
    this.emit('update-not-available', info ?? { version });
    this.sendToRenderer('update-not-available');
  }

  private emitUpdateError(error: Error): void {
    console.error('❌ Auto-updater error:', error);
    this.isChecking = false;
    this.emit('error', error);
    this.sendToRenderer('update-error', { message: error.message });
  }

  private async checkForUpdatesForRepo(repoSlug: string): Promise<UpdateCheckResult> {
    this.setGithubFeedForRepo(repoSlug);

    return new Promise(resolve => {
      this.currentCheckResolve = resolve;

      autoUpdater.checkForUpdates().catch(error => {
        if (this.currentCheckResolve) {
          const resolver = this.currentCheckResolve;
          this.currentCheckResolve = null;
          resolver({ status: 'error', error });
        } else {
          resolve({ status: 'error', error });
        }
      });
    });
  }

  private getGithubRepoUrl(): string {
    const envUrl = process.env.GITHUB_REPO_URL?.trim();
    if (envUrl) {
      const repoSlug = this.parseRepoSlug(envUrl);
      if (repoSlug) {
        return `https://github.com/${repoSlug}/releases`;
      }
      return envUrl.replace(/\/+$/, '');
    }

    const preferredRepo = this.getPreferredRepoSlug();
    if (preferredRepo) {
      return `https://github.com/${preferredRepo}/releases`;
    }

    return `https://github.com/${this.resolveDefaultRepoSlug()}/releases`;
  }

  private resolveRepoFromUpdateConfig(): string | null {
    const configPath =
      autoUpdater.updateConfigPath || path.join(process.resourcesPath, 'app-update.yml');

    if (!configPath || !fs.existsSync(configPath)) {
      return null;
    }

    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const providerMatch = raw.match(/^provider:\s*(.+)$/m);
      const provider = providerMatch ? providerMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';
      if (provider && provider !== 'github') {
        return null;
      }

      const ownerMatch = raw.match(/^owner:\s*(.+)$/m);
      const repoMatch = raw.match(/^repo:\s*(.+)$/m);
      const owner = ownerMatch ? ownerMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';
      const repo = repoMatch ? repoMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';

      if (owner && repo) {
        return `${owner}/${repo}`;
      }
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to read app-update.yml for release URL:', error);
    }

    return null;
  }

  private getPreferredRepoSlug(): string | null {
    return (
      this.lastSuccessfulRepoSlug ||
      this.activeRepoSlug ||
      this.resolveRepoFromUpdateConfig() ||
      this.resolveDefaultRepoSlug()
    );
  }

  private parseRepoSlug(input: string): string | null {
    const trimmed = input.trim();
    if (!trimmed) return null;

    try {
      const url = new URL(trimmed);
      if (url.hostname.endsWith('github.com')) {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length >= 2) {
          return `${parts[0]}/${parts[1]}`;
        }
      }
    } catch {
      // Not a URL, fall through to slug parsing.
    }

    const match = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (!match) {
      return null;
    }

    return `${match[1]}/${match[2]}`;
  }

  private parseRepoList(raw?: string): string[] {
    if (!raw) return [];
    const entries = raw
      .split(/[,\s]+/)
      .map(entry => entry.trim())
      .filter(Boolean);

    const parsed = entries.map(entry => this.parseRepoSlug(entry)).filter(Boolean) as string[];
    return this.dedupeRepoSlugs(parsed);
  }

  private dedupeRepoSlugs(repos: string[]): string[] {
    const seen = new Set<string>();
    return repos.filter(repo => {
      const key = repo.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private resolveUpdateRepoCandidates(): string[] {
    const explicitRepos = this.parseRepoList(process.env.AGLIT_UPDATE_REPOS);
    const legacyRepos = this.parseRepoList(
      process.env.AGLIT_LEGACY_UPDATE_REPO || process.env.AGLIT_LEGACY_UPDATE_REPOS
    );
    const repoFromConfig = this.resolveRepoFromUpdateConfig();

    const candidates: string[] = [];

    if (explicitRepos.length > 0) {
      candidates.push(...explicitRepos);
    }

    if (repoFromConfig) {
      candidates.push(repoFromConfig);
    }

    if (legacyRepos.length > 0) {
      candidates.push(...legacyRepos);
    }

    candidates.push(this.resolveDefaultRepoSlug());
    if (process.env.AGLIT_INCLUDE_LEGACY_UPDATE_REPO === '1') {
      candidates.push(this.resolveLegacyDefaultRepoSlug());
    }
    return this.dedupeRepoSlugs(candidates);
  }

  private setGithubFeedForRepo(repoSlug: string): void {
    if (this.customFeedActive) {
      return;
    }
    const [owner, repo] = repoSlug.split('/');
    if (!owner || !repo) {
      console.warn(`⚠️ Invalid GitHub repo slug: ${repoSlug}`);
      return;
    }

    autoUpdater.setFeedURL({
      provider: 'github',
      owner,
      repo,
    });

    this.activeRepoSlug = repoSlug;
    console.log(`🔧 Auto-updater using GitHub repo ${repoSlug}`);
  }

  private resolveDefaultRepoSlug(): string {
    if (process.platform === 'darwin') {
      return 'Aglit-AI/desktop-app-release-mac';
    }
    if (process.platform === 'win32') {
      return 'Aglit-AI/desktop-app-release-win';
    }
    if (process.platform === 'linux') {
      return 'Aglit-AI/desktop-app-release-linux';
    }
    return 'Aglit-AI/desktop-app-release';
  }

  private resolveLegacyDefaultRepoSlug(): string {
    return 'Aglit-AI/desktop-app-release';
  }

  /**
   * Waits for the extracted update bundle to be ready and properly signed.
   * This helps mitigate the race condition where ShipIt tries to verify signatures
   * before extraction is complete, causing -67068 (errSecCSBadResource) or
   * -67062 (errSecCSSignatureInvalid) errors.
   */
  private async waitForUpdateSignature(): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return true; // Only relevant for macOS
    }

    const bundleId = app.isPackaged ? 'ai.aglit.desktop' : 'ai.aglit.desktop';
    const shipItCacheDir = path.join(os.homedir(), 'Library', 'Caches', `${bundleId}.ShipIt`);

    console.log(`🔍 Checking ShipIt cache at: ${shipItCacheDir}`);

    // Find update directories (they have random suffixes like update.schrJnU)
    if (!fs.existsSync(shipItCacheDir)) {
      console.log('⏭️ ShipIt cache directory not found, skipping signature check');
      return true;
    }

    const startTime = Date.now();

    while (Date.now() - startTime < MAX_SIGNATURE_WAIT_MS) {
      try {
        const entries = fs.readdirSync(shipItCacheDir);
        const updateDirs = entries.filter(
          e => e.startsWith('update.') && fs.statSync(path.join(shipItCacheDir, e)).isDirectory()
        );

        for (const updateDir of updateDirs) {
          const appBundlePath = path.join(shipItCacheDir, updateDir, 'Aglit AI.app');

          if (fs.existsSync(appBundlePath)) {
            // Try to verify the code signature
            try {
              execSync(`codesign --verify --deep --strict "${appBundlePath}"`, {
                encoding: 'utf8',
                stdio: 'pipe',
              });
              console.log(`✅ Update bundle signature verified: ${appBundlePath}`);
              return true;
            } catch (signError) {
              // Signature check failed, wait and retry
              console.log(
                `⏳ Waiting for signature to be valid (${Math.round((Date.now() - startTime) / 1000)}s)...`
              );
            }
          }
        }
      } catch (error) {
        console.warn('⚠️ Error checking update directory:', error);
      }

      // Wait before next check
      await new Promise(resolve => setTimeout(resolve, SIGNATURE_CHECK_INTERVAL_MS));
    }

    console.warn(`⚠️ Signature verification timed out after ${MAX_SIGNATURE_WAIT_MS}ms`);
    return false;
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

    if (this.customFeedActive) {
      try {
        await autoUpdater.checkForUpdates();
      } catch (error) {
        this.emitUpdateError(error as Error);
      }
      return;
    }

    const repoCandidates = this.resolveUpdateRepoCandidates();

    if (repoCandidates.length <= 1) {
      if (repoCandidates.length === 1) {
        this.setGithubFeedForRepo(repoCandidates[0]);
      }

      try {
        await autoUpdater.checkForUpdates();
      } catch (error) {
        this.emitUpdateError(error as Error);
      }
      return;
    }

    this.multiRepoCheckActive = true;
    this.multiRepoCheckNotified = false;

    let lastError: Error | null = null;
    let lastNotAvailableInfo: UpdateInfo | undefined;

    for (const repoSlug of repoCandidates) {
      const result = await this.checkForUpdatesForRepo(repoSlug);

      if (result.status === 'available' && result.info) {
        this.multiRepoCheckActive = false;
        this.multiRepoCheckNotified = false;
        this.emitUpdateAvailable(result.info, result.repoSlug || repoSlug);
        return;
      }

      if (result.status === 'not-available') {
        lastNotAvailableInfo = result.info ?? lastNotAvailableInfo;
        continue;
      }

      if (result.status === 'error') {
        if (result.error) {
          console.warn(`⚠️ Update check failed for ${repoSlug}:`, result.error);
        }
        lastError = result.error ?? lastError;
      }
    }

    this.multiRepoCheckActive = false;
    this.multiRepoCheckNotified = false;

    if (lastError) {
      this.emitUpdateError(lastError);
      return;
    }

    this.emitUpdateNotAvailable(lastNotAvailableInfo);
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

    // Force file system sync on macOS before installing
    // This helps prevent the race condition where ShipIt tries to verify
    // the extracted app before file system operations are complete
    if (process.platform === 'darwin') {
      try {
        console.log('🔄 Syncing file system before update install...');
        execSync('sync', { encoding: 'utf8', stdio: 'pipe' });
        console.log('✅ File system sync complete');
      } catch (error) {
        console.warn('⚠️ File system sync failed, continuing anyway:', error);
      }
    }

    // Use setImmediate to allow IPC response to complete before quitting
    // IMPORTANT: On macOS (especially Apple Silicon), we must properly close all windows
    // and remove the window-all-closed listener before calling quitAndInstall.
    // See: https://github.com/electron/electron/issues/41888
    // See: https://github.com/electron-userland/electron-builder/issues/1604
    setImmediate(() => {
      try {
        // Remove window-all-closed listener to prevent it from blocking quit
        app.removeAllListeners('window-all-closed');

        // Close all browser windows properly
        const browserWindows = BrowserWindow.getAllWindows();
        console.log(
          `🪟 Closing ${browserWindows.length} browser window(s) before update install...`
        );
        for (const browserWindow of browserWindows) {
          browserWindow.removeAllListeners('close');
          browserWindow.close();
        }

        // Small delay to ensure windows are closed before calling quitAndInstall
        setTimeout(() => {
          console.log('📦 Calling autoUpdater.quitAndInstall...');
          // isSilent=false shows installer UI, isForceRunAfter=true restarts app after install
          autoUpdater.quitAndInstall(false, true);

          // On macOS, quitAndInstall may not actually quit the app.
          // Squirrel.Mac's ShipIt helper will fail if the app is still running.
          // We MUST force exit the app so ShipIt can replace the bundle.
          // Using app.exit() instead of app.quit() to force immediate termination.
          setTimeout(() => {
            console.log('🔄 Force exiting app to let Squirrel complete installation...');
            app.exit(0);
          }, 500);
        }, 500);
      } catch (error) {
        console.error('❌ Error during quitAndInstall preparation:', error);
        // Fallback: try quitAndInstall anyway
        autoUpdater.quitAndInstall(false, true);
      }
    });

    // Note: We intentionally do NOT have a fallback force-quit here.
    // On macOS, Squirrel.Mac needs time to extract and install the update.
    // A forced quit would interrupt this process and leave the app un-updated.
    // If quitAndInstall truly fails, the user can manually quit and reopen.
  }

  /**
   * Clears Electron's cache directories (Cache, Code Cache, GPU Cache, etc.)
   * Called before installing updates and on startup after version change
   */
  private clearCache(): void {
    const userDataPath = app.getPath('userData');
    const cacheDirs = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache'];

    for (const dir of cacheDirs) {
      const cachePath = path.join(userDataPath, dir);
      try {
        if (fs.existsSync(cachePath)) {
          fs.rmSync(cachePath, { recursive: true, force: true });
          console.log(`🧹 Cleared cache: ${dir}`);
        }
      } catch (error) {
        console.warn(`⚠️ Failed to clear cache ${dir}:`, error);
      }
    }

    // Also clear session storage cache
    try {
      const defaultSession = session.defaultSession;
      defaultSession
        .clearCache()
        .then(() => {
          console.log('🧹 Cleared session cache');
        })
        .catch(err => {
          console.warn('⚠️ Failed to clear session cache:', err);
        });
    } catch (error) {
      console.warn('⚠️ Failed to clear session cache:', error);
    }
  }

  /**
   * Checks if the app version has changed since last run
   * If so, clears the cache to prevent stale asset issues
   */
  public checkAndClearCacheOnVersionChange(): void {
    const userDataPath = app.getPath('userData');
    const versionFilePath = path.join(userDataPath, VERSION_FILE);
    const currentVersion = app.getVersion();

    try {
      let lastVersion: string | null = null;
      if (fs.existsSync(versionFilePath)) {
        lastVersion = fs.readFileSync(versionFilePath, 'utf-8').trim();
      }

      if (lastVersion !== currentVersion) {
        console.log(
          `🔄 Version changed from ${lastVersion || 'unknown'} to ${currentVersion}, clearing cache...`
        );
        this.clearCache();
      }

      // Update the version file
      fs.writeFileSync(versionFilePath, currentVersion, 'utf-8');
    } catch (error) {
      console.warn('⚠️ Failed to check/update version file:', error);
    }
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
      const releaseUrl = `${this.getGithubRepoUrl()}/tag/v${updateInfo.version}`;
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
      version: this.availableVersion ?? undefined,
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

  private writeDevUpdateConfig(url: string, channel: string): string | null {
    try {
      const baseDir =
        app?.getPath('userData') || path.join(os.tmpdir(), '@aglit-ai', 'desktop-app');
      fs.mkdirSync(baseDir, { recursive: true });
      const configPath = path.join(baseDir, 'dev-app-update.yml');
      const yaml = `provider: generic\nurl: ${url}\nchannel: ${channel}\n`;
      fs.writeFileSync(configPath, yaml, 'utf8');
      return configPath;
    } catch (error) {
      console.warn('⚠️ Failed to write dev auto-update config file:', error);
      return null;
    }
  }

  private isRequiredUpdate(releaseNotes?: string | Array<{ note: string | null }> | null): boolean {
    if (!releaseNotes) return false;
    // electron-updater may return releaseNotes as a string or as an array of ReleaseNoteInfo
    const text =
      typeof releaseNotes === 'string'
        ? releaseNotes
        : Array.isArray(releaseNotes)
          ? releaseNotes.map(n => n?.note ?? '').join('\n')
          : '';
    return text.includes('<!-- REQUIRED_UPDATE -->');
  }

  private shouldAutoInstallAfterDownload(_runningInDev: boolean): boolean {
    const raw = (process.env.AGLIT_AUTO_INSTALL_UPDATES || '').trim().toLowerCase();
    if (raw === '1' || raw === 'true' || raw === 'yes') {
      return true;
    }
    if (raw === '0' || raw === 'false' || raw === 'no') {
      return false;
    }
    // Default: always auto-install after download
    // This ensures consistent behavior between dev (with spoofed updates) and production
    // Users can disable via AGLIT_AUTO_INSTALL_UPDATES=0 if needed
    return true;
  }
}
