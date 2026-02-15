import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, dialog, shell, BrowserWindow, session } from 'electron';
import { EventEmitter } from 'events';
import { execSync, spawn } from 'node:child_process';
import log from 'electron-log/main';
import { NodeHttpExecutor } from './node-http-executor';
import { getUpdaterCacheDir, hasCachedUpdateZip } from './updater-cache-utils';
import { SparkleCli, type SparkleCliResult } from './sparkle-cli';

const VERSION_FILE = 'last-version.txt';
const UPDATE_READY_DELAY_MS = 5000; // 5 seconds delay to allow file system to sync
const MAX_SIGNATURE_WAIT_MS = 30000; // 30 seconds max wait for signature verification
const SIGNATURE_CHECK_INTERVAL_MS = 1000; // Check every second
const DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES = 3 * 1024 * 1024 * 1024; // 3 GB safety guard
const DEFAULT_MAX_MAC_FULL_UPDATE_BYTES = 1 * 1024 * 1024 * 1024; // 1 GB safety guard for full mac downloads
const MAX_UPDATE_METADATA_BYTES = 5 * 1024 * 1024; // 5 MB for update YAML/JSON
const DEFAULT_DEV_SPARKLE_FEED_URL =
  'https://github.com/Aglit-AI/desktop-app-release-mac/releases/latest/download/appcast.xml';
const FALLBACK_WINDOWS_UPDATER_CACHE_DIR_NAMES = [
  '@aglit-ai-updater',
  '@aglit-aidesktop-app-updater',
];
let windowsInstallerLaunchGlobalInProgress = false;

export interface UpdateInfo {
  version: string;
  releaseNotes?: string | Array<{ note: string | null }> | null;
  releaseName?: string | null;
  releaseDate?: string | null;
  isRequired?: boolean;
  files?: Array<{ url?: string; size?: number; path?: string }>;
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
  private availableUpdateInfo: UpdateInfo | null = null;
  private availableUpdateSizeBytes: number | null = null;
  private currentCheckResolve: ((result: UpdateCheckResult) => void) | null = null;
  private multiRepoCheckActive = false;
  private multiRepoCheckNotified = false;
  private activeRepoSlug: string | null = null;
  private lastSuccessfulRepoSlug: string | null = null;
  private customFeedBaseUrl: string | null = null;
  private customFeedChannel: string | null = null;
  private sparkleCli = new SparkleCli();
  private sparkleEnabled = false;
  private sparkleFeedUrl: string | null = null;
  private sparkleAllowMajorUpgrades = false;
  private sparkleDeferredInstallPending = false;
  private sparkleProgressTimer: NodeJS.Timeout | null = null;
  private sparkleProgressLastBytes: number | null = null;
  private sparkleProgressLastTs: number | null = null;
  private maxUpdateDownloadBytes = this.resolveMaxUpdateDownloadBytes();
  private maxMacFullUpdateBytes = this.resolveMaxMacFullUpdateBytes();
  private nodeHttpExecutor = new NodeHttpExecutor();
  private defaultHttpExecutor: unknown | null = null;
  private currentCheckPromise: Promise<void> | null = null;
  private lastUpdaterError: Error | null = null;
  private isDownloadingUpdate = false;
  private hasRetriedFullDownload = false;
  private hasRetriedNetworkDownload = false;
  private autoInstallTimer: NodeJS.Timeout | null = null;
  private windowsInstallerLaunchInProgress = false;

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
    autoUpdater.autoInstallOnAppQuit = process.platform !== 'win32';
    this.defaultHttpExecutor = (autoUpdater as { httpExecutor?: unknown }).httpExecutor ?? null;

    const runningInDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
    this.autoInstallAfterDownload = this.shouldAutoInstallAfterDownload(runningInDev);
    console.log(
      `📋 [AutoUpdater] Auto-install after download: ${this.autoInstallAfterDownload} (runningInDev: ${runningInDev})`
    );

    if (process.env.AGLIT_AUTOUPDATE_DEBUG === '1') {
      autoUpdater.logger = log;
      log.transports.file.level = 'debug';
      log.transports.console.level = 'debug';
      log.debug('🧪 [AutoUpdater] Debug logging enabled');
    }

    if (this.shouldEnableSparkle(runningInDev)) {
      this.sparkleEnabled = true;
      this.autoUpdaterEnabled = true;
      this.sparkleAllowMajorUpgrades = this.resolveSparkleAllowMajorUpgrades();
      this.sparkleFeedUrl = this.resolveSparkleFeedUrl();
      console.log(
        `✨ [AutoUpdater] Sparkle enabled (feed: ${this.sparkleFeedUrl ?? 'Info.plist'})`
      );
      return;
    }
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
    const channel = (process.env.AGLIT_UPDATE_CHANNEL || 'latest').trim() || 'latest';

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
      this.customFeedBaseUrl = normalizedUrl;
      this.customFeedChannel = channel;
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

  private getWindowsUpdaterCacheDirNames(): string[] {
    if (process.platform !== 'win32') {
      return [];
    }

    const names = new Set<string>();
    const configName = this.resolveUpdaterCacheDirName();
    if (configName) {
      names.add(configName);
    }

    for (const fallback of FALLBACK_WINDOWS_UPDATER_CACHE_DIR_NAMES) {
      if (fallback) {
        names.add(fallback);
      }
    }

    return Array.from(names);
  }

  private getWindowsUpdaterCacheDirs(): string[] {
    if (process.platform !== 'win32') {
      return [];
    }

    const localAppData = process.env.LOCALAPPDATA || app.getPath('appData');
    const dirs = this.getWindowsUpdaterCacheDirNames()
      .map(name => path.join(localAppData, name))
      .filter(dir => fs.existsSync(dir));
    return dirs;
  }

  private getWindowsInstallerCacheDir(): string | null {
    if (process.platform !== 'win32') {
      return null;
    }

    const cacheDirName = this.resolveUpdaterCacheDirName();
    if (!cacheDirName) {
      return null;
    }

    const localAppData = process.env.LOCALAPPDATA || app.getPath('appData');
    return path.join(localAppData, cacheDirName);
  }

  private getWindowsInstallerCachePath(): string | null {
    const cacheDir = this.getWindowsInstallerCacheDir();
    if (!cacheDir) {
      return null;
    }
    return path.join(cacheDir, 'installer.exe');
  }

  private getWindowsInstallerVersionPath(): string | null {
    const cacheDir = this.getWindowsInstallerCacheDir();
    if (!cacheDir) {
      return null;
    }
    return path.join(cacheDir, 'installer-version.json');
  }

  private readCachedInstallerVersion(): string | null {
    const versionPath = this.getWindowsInstallerVersionPath();
    if (!versionPath || !fs.existsSync(versionPath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(versionPath, 'utf8');
      const parsed = JSON.parse(raw) as { version?: string };
      return typeof parsed?.version === 'string' ? parsed.version : null;
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to read cached installer version:', error);
      log.warn('[AutoUpdater] Failed to read cached installer version', error);
      return null;
    }
  }

  private readInstallerVersionFromPath(versionPath: string): string | null {
    if (!versionPath || !fs.existsSync(versionPath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(versionPath, 'utf8');
      const parsed = JSON.parse(raw) as { version?: string };
      return typeof parsed?.version === 'string' ? parsed.version : null;
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to read installer version:', error);
      log.warn('[AutoUpdater] Failed to read installer version', error);
      return null;
    }
  }

  private ensureWindowsInstallerCache(): void {
    if (process.platform !== 'win32') {
      return;
    }

    const cacheDir = this.getWindowsInstallerCacheDir();
    if (!cacheDir) {
      return;
    }

    const installerPath = path.join(cacheDir, 'installer.exe');
    const versionPath = path.join(cacheDir, 'installer-version.json');
    const currentVersion = app.getVersion();

    if (fs.existsSync(installerPath) && fs.existsSync(versionPath)) {
      return;
    }

    const fallbackDirs = this.getWindowsUpdaterCacheDirs().filter(dir => dir !== cacheDir);
    for (const dir of fallbackDirs) {
      const candidateInstaller = path.join(dir, 'installer.exe');
      if (!fs.existsSync(candidateInstaller)) {
        continue;
      }

      const candidateVersionPath = path.join(dir, 'installer-version.json');
      const candidateVersion = this.readInstallerVersionFromPath(candidateVersionPath);
      if (candidateVersion && candidateVersion !== currentVersion) {
        continue;
      }

      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.copyFileSync(candidateInstaller, installerPath);
        const versionToWrite = candidateVersion ?? currentVersion;
        fs.writeFileSync(
          versionPath,
          JSON.stringify({ version: versionToWrite, source: 'migrated' }),
          'utf8'
        );
        const message = `🔁 [AutoUpdater] Migrated cached installer from ${dir} → ${cacheDir}`;
        console.log(message);
        log.info(message);
        break;
      } catch (error) {
        console.warn('⚠️ [AutoUpdater] Failed to migrate cached installer:', error);
        log.warn('[AutoUpdater] Failed to migrate cached installer', error);
      }
    }

    if (fs.existsSync(installerPath) && !fs.existsSync(versionPath)) {
      try {
        fs.writeFileSync(
          versionPath,
          JSON.stringify({ version: currentVersion, source: 'backfilled' }),
          'utf8'
        );
        console.warn(`⚠️ [AutoUpdater] Backfilled cached installer version for ${currentVersion}.`);
        log.warn('[AutoUpdater] Backfilled cached installer version', currentVersion);
      } catch (error) {
        console.warn('⚠️ [AutoUpdater] Failed to backfill installer version:', error);
        log.warn('[AutoUpdater] Failed to backfill installer version', error);
      }
    }
  }

  private configureWindowsDifferentialDownload(): void {
    if (process.platform !== 'win32') {
      return;
    }

    const cacheDirName = this.resolveUpdaterCacheDirName();
    if (!cacheDirName) {
      (autoUpdater as { disableDifferentialDownload?: boolean }).disableDifferentialDownload = true;
      console.warn(
        '⚠️ [AutoUpdater] updaterCacheDirName missing; disabling differential download.'
      );
      log.warn('[AutoUpdater] updaterCacheDirName missing; disabling differential download.');
      return;
    }

    this.ensureWindowsInstallerCache();

    const installerPath = this.getWindowsInstallerCachePath();
    if (!installerPath) {
      return;
    }

    const hasInstaller = fs.existsSync(installerPath);
    const cachedVersion = this.readCachedInstallerVersion();
    const currentVersion = app.getVersion();
    const versionMatches = cachedVersion ? cachedVersion === currentVersion : false;

    const disableDifferential = !hasInstaller || !versionMatches;
    (autoUpdater as { disableDifferentialDownload?: boolean }).disableDifferentialDownload =
      disableDifferential;
    if (disableDifferential) {
      if (!hasInstaller) {
        console.warn(
          `⚠️ [AutoUpdater] Missing cached installer; disabling differential download (${installerPath}).`
        );
        log.warn(
          `[AutoUpdater] Missing cached installer; disabling differential download (${installerPath}).`
        );
      } else if (!versionMatches) {
        console.warn(
          `⚠️ [AutoUpdater] Cached installer version mismatch (cached=${cachedVersion ?? 'unknown'}, current=${currentVersion}); disabling differential download.`
        );
        log.warn(
          `[AutoUpdater] Cached installer version mismatch (cached=${cachedVersion ?? 'unknown'}, current=${currentVersion}); disabling differential download.`
        );
      }
    }
    if (hasInstaller && !versionMatches) {
      console.warn(
        `🧹 [AutoUpdater] Clearing stale installer cache at ${installerPath} to avoid checksum mismatch.`
      );
      this.clearWindowsInstallerCache('stale cached installer');
    }
  }

  private seedWindowsInstallerCache(downloadedFile?: string, version?: string): void {
    if (process.platform !== 'win32' || !downloadedFile) {
      return;
    }

    const sourcePath = downloadedFile.trim();
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      return;
    }

    const cacheDir = this.getWindowsInstallerCacheDir();
    if (!cacheDir) {
      return;
    }
    const installerPath = path.join(cacheDir, 'installer.exe');
    const versionPath = path.join(cacheDir, 'installer-version.json');
    const blockmapPath = path.join(cacheDir, 'current.blockmap');

    try {
      const existingVersion = fs.existsSync(versionPath)
        ? (JSON.parse(fs.readFileSync(versionPath, 'utf8')) as { version?: string }).version
        : null;
      const installerExists = fs.existsSync(installerPath);

      if (installerExists && existingVersion && version && existingVersion === version) {
        return;
      }

      if (installerExists) {
        try {
          fs.rmSync(installerPath, { force: true });
        } catch {
          // Ignore and attempt overwrite below.
        }
      }
      if (fs.existsSync(blockmapPath)) {
        try {
          fs.rmSync(blockmapPath, { force: true });
        } catch {
          // Ignore blockmap cleanup failures.
        }
      }

      fs.mkdirSync(cacheDir, { recursive: true });
      fs.copyFileSync(sourcePath, installerPath);
      if (version) {
        fs.writeFileSync(versionPath, JSON.stringify({ version }), 'utf8');
      }
      console.log(
        `✅ Seeded updater cache installer at ${installerPath}${version ? ` (v${version})` : ''}`
      );
    } catch (error) {
      console.warn('⚠️ Failed to seed updater cache installer:', error);
    }
  }

  private resetDownloadRetryState(): void {
    this.hasRetriedFullDownload = false;
    this.hasRetriedNetworkDownload = false;
  }

  private isChecksumMismatchError(error: Error): boolean {
    const message = (error?.message || '').toLowerCase();
    return (
      message.includes('sha512') ||
      message.includes('checksum') ||
      message.includes('hashsum') ||
      message.includes('hash mismatch')
    );
  }

  private isNetworkError(error: Error): boolean {
    const message = (error?.message || '').toLowerCase();
    return (
      message.includes('net::err_failed') ||
      message.includes('net::err_connection') ||
      message.includes('net::err_internet_disconnected') ||
      message.includes('net::err_timed_out') ||
      message.includes('econnreset') ||
      message.includes('etimedout') ||
      message.includes('enotfound') ||
      message.includes('econnrefused') ||
      message.includes('socket hang up')
    );
  }

  private clearWindowsInstallerCache(reason: string): void {
    if (process.platform !== 'win32') {
      return;
    }

    const cacheDirs = this.getWindowsUpdaterCacheDirs();
    for (const cacheDir of cacheDirs) {
      const installerPath = path.join(cacheDir, 'installer.exe');
      const versionPath = path.join(cacheDir, 'installer-version.json');
      const blockmapPath = path.join(cacheDir, 'current.blockmap');
      try {
        if (fs.existsSync(installerPath)) {
          fs.rmSync(installerPath, { force: true });
          console.warn(`🧹 [AutoUpdater] Cleared cached installer (${reason}) at ${installerPath}`);
        }
        if (fs.existsSync(versionPath)) {
          fs.rmSync(versionPath, { force: true });
        }
        if (fs.existsSync(blockmapPath)) {
          fs.rmSync(blockmapPath, { force: true });
        }
      } catch (error) {
        console.warn('⚠️ [AutoUpdater] Failed to clear cached installer:', error);
      }

      this.clearPendingWindowsUpdate(reason, path.join(cacheDir, 'pending'));
    }
  }

  private async handleDownloadError(error: Error): Promise<boolean> {
    if (!this.isDownloadingUpdate) {
      return false;
    }

    if (process.platform === 'win32' && this.isChecksumMismatchError(error)) {
      if (this.hasRetriedFullDownload) {
        return false;
      }
      this.hasRetriedFullDownload = true;
      console.warn(
        '⚠️ [AutoUpdater] Checksum mismatch detected. Retrying full download with differential disabled.'
      );
      this.clearWindowsInstallerCache('checksum mismatch');
      (autoUpdater as { disableDifferentialDownload?: boolean }).disableDifferentialDownload = true;
      try {
        await this.downloadUpdate({ isRetry: true });
        return true;
      } catch (retryError) {
        console.error('❌ [AutoUpdater] Full download retry failed:', retryError);
        return false;
      }
    }

    if (this.isNetworkError(error) && !this.hasRetriedNetworkDownload) {
      this.hasRetriedNetworkDownload = true;
      console.warn('⚠️ [AutoUpdater] Network error detected. Retrying download.');
      await new Promise(resolve => setTimeout(resolve, 3000));
      try {
        await this.downloadUpdate({ isRetry: true });
        return true;
      } catch (retryError) {
        console.error('❌ [AutoUpdater] Network retry failed:', retryError);
        return false;
      }
    }

    return false;
  }

  private getPendingWindowsUpdate(): {
    installerPath: string;
    fileName: string;
    version: string | null;
    sha512?: string;
    isAdminRightsRequired?: boolean;
    pendingDir?: string;
  } | null {
    if (process.platform !== 'win32') {
      return null;
    }

    const pendingCandidates: Array<{
      installerPath: string;
      fileName: string;
      version: string | null;
      sha512?: string;
      isAdminRightsRequired?: boolean;
      pendingDir: string;
    }> = [];

    const cacheDirs = this.getWindowsUpdaterCacheDirs();
    if (cacheDirs.length === 0) {
      return null;
    }

    for (const cacheDir of cacheDirs) {
      const pendingDir = path.join(cacheDir, 'pending');
      const infoPath = path.join(pendingDir, 'update-info.json');
      if (!fs.existsSync(infoPath)) {
        continue;
      }

      try {
        const info = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as {
          fileName?: string;
          sha512?: string;
          isAdminRightsRequired?: boolean;
        };
        const fileName = info?.fileName?.trim();
        if (!fileName) {
          continue;
        }
        const installerPath = path.join(pendingDir, fileName);
        if (!fs.existsSync(installerPath)) {
          continue;
        }
        pendingCandidates.push({
          installerPath,
          fileName,
          version: this.extractVersionFromFileName(fileName),
          sha512: info?.sha512,
          isAdminRightsRequired: info?.isAdminRightsRequired,
          pendingDir,
        });
      } catch (error) {
        console.warn('⚠️ Failed to parse pending update info:', error);
      }
    }

    if (pendingCandidates.length === 0) {
      return null;
    }

    pendingCandidates.sort((a, b) => {
      if (!a.version && !b.version) return 0;
      if (!a.version) return 1;
      if (!b.version) return -1;
      return this.compareVersions(b.version, a.version);
    });

    const best = pendingCandidates[0];
    return {
      installerPath: best.installerPath,
      fileName: best.fileName,
      version: best.version,
      sha512: best.sha512,
      isAdminRightsRequired: best.isAdminRightsRequired,
      pendingDir: best.pendingDir,
    };
  }

  private clearPendingWindowsUpdate(reason: string, pendingDir?: string): void {
    if (process.platform !== 'win32') {
      return;
    }
    const localAppData = process.env.LOCALAPPDATA || app.getPath('appData');
    const cacheDirName =
      this.resolveUpdaterCacheDirName() || this.getWindowsUpdaterCacheDirNames()[0];
    if (!cacheDirName && !pendingDir) {
      return;
    }
    const resolvedPendingDir =
      pendingDir || (cacheDirName ? path.join(localAppData, cacheDirName, 'pending') : '');
    try {
      if (fs.existsSync(resolvedPendingDir)) {
        fs.rmSync(resolvedPendingDir, { recursive: true, force: true });
        console.log(`🧹 Cleared pending update (${reason}) at ${resolvedPendingDir}`);
      }
    } catch (error) {
      console.warn('⚠️ Failed to clear pending update:', error);
    }
  }

  private terminateWindowsInstallerProcess(imageName: string): void {
    if (process.platform !== 'win32') {
      return;
    }

    if (!imageName) {
      return;
    }

    try {
      execSync(`taskkill /F /IM "${imageName}"`, { stdio: 'ignore' });
    } catch {
      // Ignore if process isn't running.
    }
  }

  private cleanupStalePendingWindowsUpdates(currentVersion: string): void {
    if (process.platform !== 'win32') {
      return;
    }

    const cacheDirs = this.getWindowsUpdaterCacheDirs();
    if (cacheDirs.length === 0) {
      return;
    }

    for (const cacheDir of cacheDirs) {
      const pendingDir = path.join(cacheDir, 'pending');
      const infoPath = path.join(pendingDir, 'update-info.json');
      if (!fs.existsSync(infoPath)) {
        continue;
      }

      try {
        const info = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as {
          fileName?: string;
        };
        const fileName = info?.fileName?.trim();
        if (!fileName) {
          continue;
        }
        const installerPath = path.join(pendingDir, fileName);
        if (!fs.existsSync(installerPath)) {
          continue;
        }

        const pendingVersion = this.extractVersionFromFileName(fileName);
        if (pendingVersion && this.compareVersions(pendingVersion, currentVersion) <= 0) {
          this.terminateWindowsInstallerProcess(path.basename(installerPath));
          this.clearPendingWindowsUpdate('stale', pendingDir);
        }
      } catch (error) {
        console.warn('⚠️ Failed to inspect pending update for cleanup:', error);
      }
    }
  }

  private extractVersionFromFileName(fileName: string): string | null {
    const match = fileName.match(/Aglit\.AI-(\d+\.\d+\.\d+)-/i);
    return match?.[1] ?? null;
  }

  private compareVersions(a: string, b: string): number {
    const aParts = a.split('.').map(part => Number.parseInt(part, 10));
    const bParts = b.split('.').map(part => Number.parseInt(part, 10));
    const maxLen = Math.max(aParts.length, bParts.length);
    for (let i = 0; i < maxLen; i += 1) {
      const diff = (aParts[i] || 0) - (bParts[i] || 0);
      if (diff !== 0) {
        return diff;
      }
    }
    return 0;
  }

  private normalizeVersionForCompare(version: string): string {
    return version.trim().replace(/^v/i, '');
  }

  private isNewerThanCurrentVersion(version: string | null | undefined): boolean {
    if (!version) {
      return false;
    }
    const normalizedCandidate = this.normalizeVersionForCompare(version);
    const normalizedCurrent = this.normalizeVersionForCompare(app.getVersion());
    return this.compareVersions(normalizedCandidate, normalizedCurrent) > 0;
  }

  private getPendingInstallStatePath(): string {
    return path.join(app.getPath('userData'), 'pending-update-install.json');
  }

  private readPendingInstallState(): {
    version?: string;
    attempts?: number;
    lastAttemptAt?: string;
  } {
    const statePath = this.getPendingInstallStatePath();
    try {
      if (!fs.existsSync(statePath)) {
        return {};
      }
      const raw = fs.readFileSync(statePath, 'utf8');
      return JSON.parse(raw) as { version?: string; attempts?: number; lastAttemptAt?: string };
    } catch (error) {
      console.warn('⚠️ Failed to read pending install state:', error);
      return {};
    }
  }

  private writePendingInstallState(state: {
    version?: string;
    attempts?: number;
    lastAttemptAt?: string;
  }): void {
    const statePath = this.getPendingInstallStatePath();
    try {
      fs.writeFileSync(statePath, JSON.stringify(state), 'utf8');
    } catch (error) {
      console.warn('⚠️ Failed to write pending install state:', error);
    }
  }

  private async showPendingInstallDialog(
    versionLabel: string,
    installerPath: string
  ): Promise<void> {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      console.warn('⚠️ No main window available for pending update dialog');
      return;
    }

    const { response } = await dialog.showMessageBox(this.mainWindow, {
      type: 'warning',
      title: 'Update Ready',
      message: `Aglit AI ${versionLabel} is ready to install.`,
      detail:
        'We attempted to install this update recently, but the app stayed open. You can retry now or open the installer folder.',
      buttons: ['Install Now', 'Open Installer Folder', 'Later'],
      defaultId: 0,
      cancelId: 2,
    });

    if (response === 0) {
      if (!this.runPendingWindowsInstaller(installerPath, { silent: false })) {
        this.updateDownloaded = true;
        this.installUpdate();
      }
      return;
    }

    if (response === 1) {
      await shell.openPath(path.dirname(installerPath));
    }
  }

  public maybeInstallPendingUpdateOnStartup(): void {
    if (!this.autoUpdaterEnabled || this.sparkleEnabled || process.platform !== 'win32') {
      return;
    }

    if ((process.env.AGLIT_DISABLE_PENDING_UPDATE_INSTALL || '').trim() === '1') {
      return;
    }

    const currentVersion = app.getVersion();
    this.cleanupStalePendingWindowsUpdates(currentVersion);

    const pending = this.getPendingWindowsUpdate();
    if (!pending) {
      return;
    }

    if (pending.version && this.compareVersions(pending.version, currentVersion) <= 0) {
      this.clearPendingWindowsUpdate('stale', pending.pendingDir);
      return;
    }

    const state = this.readPendingInstallState();
    if (pending.version && state.version === pending.version) {
      const lastAttemptAt = state.lastAttemptAt ? Date.parse(state.lastAttemptAt) : 0;
      const attempts = state.attempts ?? 0;
      const withinCooldown = lastAttemptAt && Date.now() - lastAttemptAt < 10 * 60 * 1000;
      if (attempts >= 1 && withinCooldown) {
        void this.showPendingInstallDialog(pending.version, pending.installerPath);
        return;
      }
    }

    this.writePendingInstallState({
      version: pending.version ?? undefined,
      attempts: (state.attempts ?? 0) + 1,
      lastAttemptAt: new Date().toISOString(),
    });

    console.log(
      `🧩 [AutoUpdater] Pending update found${pending.version ? ` (v${pending.version})` : ''}; installing...`
    );
    if (
      !this.runPendingWindowsInstaller(pending.installerPath, {
        silent: true,
        relaunchExePath: process.execPath,
      })
    ) {
      this.updateDownloaded = true;
      this.availableVersion = pending.version ?? this.availableVersion;
      this.installUpdate();
    }
  }

  private runPendingWindowsInstaller(
    installerPath: string,
    { silent, relaunchExePath }: { silent: boolean; relaunchExePath?: string | null }
  ): boolean {
    if (process.platform !== 'win32') {
      return false;
    }

    try {
      if (this.windowsInstallerLaunchInProgress || windowsInstallerLaunchGlobalInProgress) {
        console.log('⏸️ [AutoUpdater] Windows installer launch already in progress; skipping.');
        return true;
      }
      this.windowsInstallerLaunchInProgress = true;
      windowsInstallerLaunchGlobalInProgress = true;
      console.log(
        `🚀 [AutoUpdater] Launching pending installer (${silent ? 'silent' : 'interactive'}).`
      );
      const launched = this.launchWindowsInstallerWithPreKill(installerPath, {
        silent,
        relaunchExePath,
      });
      if (!launched) {
        this.windowsInstallerLaunchInProgress = false;
        windowsInstallerLaunchGlobalInProgress = false;
      }
      return launched;
    } catch (error) {
      this.windowsInstallerLaunchInProgress = false;
      windowsInstallerLaunchGlobalInProgress = false;
      console.warn('⚠️ Failed to launch pending installer:', error);
      return false;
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
      this.availableUpdateInfo = info;
      this.availableUpdateSizeBytes = this.extractUpdateSizeBytes(info);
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

      if (process.env.AGLIT_AUTOUPDATE_DEBUG_AUTO_DOWNLOAD === '1') {
        console.log('🧪 [AutoUpdater] Auto-downloading update for debug verification');
        void this.downloadUpdate();
      }
    });

    autoUpdater.on('update-not-available', info => {
      this.availableUpdateInfo = null;
      this.availableUpdateSizeBytes = null;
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

    autoUpdater.on('error', async error => {
      const handled = await this.handleDownloadError(error as Error);
      if (handled) {
        return;
      }

      this.isDownloadingUpdate = false;
      this.availableUpdateInfo = null;
      this.availableUpdateSizeBytes = null;
      if (this.currentCheckResolve) {
        const resolve = this.currentCheckResolve;
        this.currentCheckResolve = null;
        resolve({ status: 'error', error: error as Error });
      }

      if (this.multiRepoCheckActive) {
        return;
      }

      this.emitUpdateError(error as Error);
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
      // Keep installer cache pinned to the currently installed app version.
      // If install fails and app stays on the old version, seeding cache with the
      // newly-downloaded version poisons differential baseline and forces full downloads.
      if (process.platform === 'win32') {
        const downloadedVersion = info.version ?? null;
        const currentVersion = app.getVersion();
        if (!downloadedVersion || this.compareVersions(downloadedVersion, currentVersion) <= 0) {
          this.seedWindowsInstallerCache(
            (info as { downloadedFile?: string }).downloadedFile,
            downloadedVersion ?? undefined
          );
        } else {
          console.log(
            `⏭️ [AutoUpdater] Skipping cache reseed for downloaded v${downloadedVersion} while running v${currentVersion}.`
          );
        }
      }
      this.isDownloadingUpdate = false;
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
        if (this.autoInstallTimer) {
          clearTimeout(this.autoInstallTimer);
          this.autoInstallTimer = null;
        }
        this.autoInstallTimer = setTimeout(async () => {
          this.autoInstallTimer = null;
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
    this.lastUpdaterError = null;
    this.emit('checking-for-update');
    this.sendToRenderer('update-checking');
  }

  private emitUpdateAvailable(info: UpdateInfo, repoSlug?: string): void {
    console.log('✅ Update available:', info.version);
    this.isChecking = false;
    this.availableVersion = info.version;
    this.updateDownloaded = false;
    this.availableUpdateInfo = info;
    this.availableUpdateSizeBytes = this.extractUpdateSizeBytes(info);
    this.lastUpdaterError = null;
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
    this.availableUpdateInfo = null;
    this.availableUpdateSizeBytes = null;
    this.lastUpdaterError = null;
    this.emit('update-not-available', info ?? { version });
    this.sendToRenderer('update-not-available');
  }

  private emitUpdateError(error: Error): void {
    console.error('❌ Auto-updater error:', error);
    console.error('🧾 [AutoUpdater] Error context:', {
      availableVersion: this.availableVersion,
      updateInfoVersion: this.availableUpdateInfo?.version ?? null,
      autoInstallAfterDownload: this.autoInstallAfterDownload,
      customFeedBaseUrl: this.customFeedBaseUrl,
      customFeedChannel: this.customFeedChannel,
      repoSlug: this.activeRepoSlug ?? this.lastSuccessfulRepoSlug,
      sparkleEnabled: this.sparkleEnabled,
      sparkleFeedUrl: this.sparkleFeedUrl,
      sparkleCliPath: this.sparkleCli.resolvePath(),
      disableDifferentialDownload: (autoUpdater as { disableDifferentialDownload?: boolean })
        .disableDifferentialDownload,
    });
    this.isChecking = false;
    this.isDownloadingUpdate = false;
    this.availableUpdateInfo = null;
    this.availableUpdateSizeBytes = null;
    this.lastUpdaterError = error;
    if (this.listenerCount('error') > 0) {
      this.emit('error', error);
    }
    this.sendToRenderer('update-error', { message: error.message });
  }

  private resolveMaxUpdateDownloadBytes(): number {
    const raw = (process.env.AGLIT_MAX_UPDATE_DOWNLOAD_BYTES || '').trim();
    if (!raw) return DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES;
    }
    return parsed;
  }

  private resolveMaxMacFullUpdateBytes(): number {
    const raw = (process.env.AGLIT_MAX_MAC_FULL_UPDATE_BYTES || '').trim();
    if (!raw) return DEFAULT_MAX_MAC_FULL_UPDATE_BYTES;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_MAX_MAC_FULL_UPDATE_BYTES;
    }
    return parsed;
  }

  private shouldEnableSparkle(runningInDev: boolean): boolean {
    if (process.platform !== 'darwin') {
      return false;
    }

    // In local dev, always exercise the Sparkle path to mirror production behavior.
    if (!runningInDev && process.env.AGLIT_DISABLE_SPARKLE === '1') {
      return false;
    }

    if (!this.sparkleCli.isAvailable()) {
      return false;
    }

    const appBundlePath = this.resolveSparkleAppBundlePath();
    if (!appBundlePath) {
      console.warn('⚠️ [AutoUpdater] Sparkle app bundle path not found');
      return false;
    }

    return true;
  }

  private resolveSparkleAllowMajorUpgrades(): boolean {
    return (process.env.AGLIT_SPARKLE_ALLOW_MAJOR_UPGRADES || '').trim() === '1';
  }

  private resolveSparkleFeedUrl(): string | null {
    const runningInDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
    const raw = (
      process.env.AGLIT_SPARKLE_FEED_URL ||
      process.env.AGLIT_SPARKLE_UPDATE_URL ||
      ''
    ).trim();
    if (!runningInDev && raw) {
      try {
        return new URL(raw).toString();
      } catch (error) {
        console.warn('⚠️ [AutoUpdater] Invalid Sparkle feed URL override:', error);
      }
    }

    const appBundlePath = this.resolveSparkleAppBundlePath();
    if (!appBundlePath) {
      return runningInDev ? DEFAULT_DEV_SPARKLE_FEED_URL : null;
    }
    const infoPlistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
    if (!fs.existsSync(infoPlistPath)) {
      return runningInDev ? DEFAULT_DEV_SPARKLE_FEED_URL : null;
    }
    const infoPlistFeedUrl = this.readInfoPlistValue(infoPlistPath, 'SUFeedURL');
    if (infoPlistFeedUrl) {
      return infoPlistFeedUrl;
    }
    return runningInDev ? DEFAULT_DEV_SPARKLE_FEED_URL : null;
  }

  private resolveSparkleAppBundlePath(): string | null {
    const override = (process.env.AGLIT_SPARKLE_APP_BUNDLE_PATH || '').trim();
    if (override && fs.existsSync(override)) {
      return override;
    }

    const execPath = app.getPath('exe');
    const marker = '.app/Contents/';
    if (execPath.includes(marker)) {
      return `${execPath.split(marker)[0]}.app`;
    }

    return null;
  }

  private readInfoPlistValue(infoPlistPath: string, key: string): string | null {
    try {
      const contents = fs.readFileSync(infoPlistPath, 'utf8');
      const keyRegex = new RegExp(`<key>\\s*${key}\\s*<\\/key>\\s*<string>([^<]*)<\\/string>`);
      const match = contents.match(keyRegex);
      if (match && match[1]) {
        return match[1].trim();
      }
    } catch (error) {
      console.warn(`⚠️ [AutoUpdater] Failed to read Info.plist (${key}):`, error);
    }
    return null;
  }

  private resolveUpdateConfigPath(): string | null {
    return (
      autoUpdater.updateConfigPath ||
      (app.isPackaged
        ? path.join(process.resourcesPath, 'app-update.yml')
        : path.join(app.getAppPath(), 'dev-app-update.yml'))
    );
  }

  private hasCachedMacUpdateZip(): boolean {
    if (process.platform !== 'darwin') return false;
    const configPath = this.resolveUpdateConfigPath();
    return hasCachedUpdateZip(app.getName(), configPath);
  }

  private logUpdaterCacheState(): void {
    if (process.platform !== 'darwin') return;
    const configPath = this.resolveUpdateConfigPath();
    const cacheDir = getUpdaterCacheDir(app.getName(), configPath);
    const hasCache = this.hasCachedMacUpdateZip();
    console.log(`🗂️ [AutoUpdater] macOS cache dir: ${cacheDir} (update.zip cached: ${hasCache})`);
  }

  private shouldUseNodeHttpExecutor(): boolean {
    if (process.platform !== 'darwin') {
      return false;
    }
    const raw = (process.env.AGLIT_UPDATER_HTTP_EXECUTOR || '').trim().toLowerCase();
    if (raw === 'node') {
      return true;
    }
    if (raw === 'electron') {
      return false;
    }
    return (
      typeof this.availableUpdateSizeBytes === 'number' &&
      this.availableUpdateSizeBytes >= 512 * 1024 * 1024
    );
  }

  private async runWithHttpExecutor<T>(
    executor: unknown | null,
    task: () => Promise<T>
  ): Promise<T> {
    if (!executor) {
      return task();
    }
    const previousExecutor = (autoUpdater as { httpExecutor?: unknown }).httpExecutor ?? null;
    (autoUpdater as { httpExecutor?: unknown }).httpExecutor = executor;
    try {
      return await task();
    } finally {
      (autoUpdater as { httpExecutor?: unknown }).httpExecutor =
        previousExecutor ?? this.defaultHttpExecutor ?? null;
    }
  }

  private applyBlockmapBaseUrlOverride(): void {
    const updater = autoUpdater as { previousBlockmapBaseUrlOverride?: string | null };
    if (this.customFeedActive && this.customFeedBaseUrl) {
      updater.previousBlockmapBaseUrlOverride = this.customFeedBaseUrl;
      return;
    }
    updater.previousBlockmapBaseUrlOverride = null;
  }

  private extractUpdateSizeBytes(info?: UpdateInfo | null): number | null {
    if (!info) return null;
    const files = (info.files || []).filter(Boolean);
    if (files.length === 0) {
      return null;
    }

    const pathHint =
      typeof (info as { path?: unknown }).path === 'string'
        ? (((info as { path?: string }).path ?? '') || '').trim()
        : '';

    const matchesPathHint = (file: (typeof files)[number]) => {
      const url = typeof file?.url === 'string' ? file.url : '';
      if (!pathHint || !url) return false;
      return url === pathHint || url.endsWith(`/${pathHint}`) || url.endsWith(pathHint);
    };

    const pickByExtensions = (exts: string[]) =>
      files.find(file => {
        const url = typeof file?.url === 'string' ? file.url : '';
        return exts.some(ext => url.toLowerCase().endsWith(ext));
      });

    const platformPreferredExts: string[] =
      process.platform === 'darwin'
        ? ['.zip']
        : process.platform === 'win32'
          ? ['.exe', '.msi']
          : ['.appimage', '.deb', '.rpm', '.tar.gz', '.tar.bz2'];

    const ignoreExts = ['.blockmap', '.dmg', '.pkg', '.yml', '.yaml'];

    const preferredByPath = files.find(matchesPathHint);
    const preferredByExt = pickByExtensions(platformPreferredExts);
    const preferred = preferredByPath || preferredByExt;
    if (preferred && typeof preferred.size === 'number' && preferred.size > 0) {
      return preferred.size;
    }

    const candidateFiles = files.filter(file => {
      const url = typeof file?.url === 'string' ? file.url : '';
      return !ignoreExts.some(ext => url.toLowerCase().endsWith(ext));
    });

    const candidateSizes = candidateFiles
      .map(file => (typeof file?.size === 'number' ? file.size : null))
      .filter((size): size is number => typeof size === 'number' && size > 0);
    if (candidateSizes.length > 0) {
      return Math.max(...candidateSizes);
    }

    const fallbackSizes = files
      .map(file => (typeof file?.size === 'number' ? file.size : null))
      .filter((size): size is number => typeof size === 'number' && size > 0);
    if (fallbackSizes.length > 0) {
      return Math.max(...fallbackSizes);
    }

    return null;
  }

  private formatBytes(bytes?: number | null): string {
    if (!bytes || !Number.isFinite(bytes)) return 'unknown size';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
  }

  private buildGenericMetadataUrls(baseUrl: string, channel: string): string[] {
    const normalizedBase = baseUrl.replace(/\/+$/, '');
    const trimmedChannel = channel.trim() || 'latest';
    const candidates: string[] = [];

    if (trimmedChannel === 'latest') {
      candidates.push('latest-mac.yml', 'latest.yml');
    } else {
      candidates.push(`latest-mac-${trimmedChannel}.yml`);
      candidates.push(`latest-${trimmedChannel}-mac.yml`);
      candidates.push(`latest-${trimmedChannel}.yml`);
      candidates.push('latest-mac.yml');
      candidates.push('latest.yml');
    }

    return candidates.map(file => `${normalizedBase}/${file}`);
  }

  private async preflightCustomFeed(): Promise<boolean> {
    if (!this.customFeedBaseUrl) {
      return true;
    }

    const channel = this.customFeedChannel || 'latest';
    const urls = this.buildGenericMetadataUrls(this.customFeedBaseUrl, channel);

    for (const url of urls) {
      const ok = await this.preflightMetadataUrl(url);
      if (ok) {
        return true;
      }
    }

    const error = new Error(
      `Update feed preflight failed: no valid metadata found under ${this.customFeedBaseUrl}`
    );
    this.emitUpdateError(error);
    return false;
  }

  private async preflightMetadataUrl(url: string): Promise<boolean> {
    try {
      const response = await fetch(url, { method: 'HEAD' });
      if (!response.ok) {
        return false;
      }
      const contentLength = response.headers.get('content-length');
      const contentType = response.headers.get('content-type') || '';
      const length = contentLength ? Number(contentLength) : null;

      if (length && length > MAX_UPDATE_METADATA_BYTES) {
        console.warn(
          `⚠️ [AutoUpdater] Metadata at ${url} is too large (${this.formatBytes(length)}).`
        );
        return false;
      }

      if (!this.isLikelyMetadataContentType(contentType)) {
        console.warn(
          `⚠️ [AutoUpdater] Metadata at ${url} has unexpected content-type (${contentType}).`
        );
        return false;
      }

      return true;
    } catch (error) {
      console.warn(`⚠️ [AutoUpdater] HEAD preflight failed for ${url}:`, error);
    }

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Range: `bytes=0-${Math.min(1024 * 16 - 1, MAX_UPDATE_METADATA_BYTES - 1)}`,
        },
      });
      if (!response.ok) {
        response.body?.cancel();
        return false;
      }
      const contentRange = response.headers.get('content-range');
      const contentLength = response.headers.get('content-length');
      const contentType = response.headers.get('content-type') || '';

      let totalSize: number | null = null;
      if (contentRange) {
        const match = contentRange.match(/\/(\d+)$/);
        if (match) {
          totalSize = Number(match[1]);
        }
      } else if (contentLength) {
        totalSize = Number(contentLength);
      }

      response.body?.cancel();

      if (totalSize && totalSize > MAX_UPDATE_METADATA_BYTES) {
        console.warn(
          `⚠️ [AutoUpdater] Metadata at ${url} is too large (${this.formatBytes(totalSize)}).`
        );
        return false;
      }

      if (!this.isLikelyMetadataContentType(contentType)) {
        console.warn(
          `⚠️ [AutoUpdater] Metadata at ${url} has unexpected content-type (${contentType}).`
        );
        return false;
      }

      return true;
    } catch (error) {
      console.warn(`⚠️ [AutoUpdater] GET preflight failed for ${url}:`, error);
      return false;
    }
  }

  private async checkForUpdatesWithSparkle(): Promise<void> {
    const appBundlePath = this.resolveSparkleAppBundlePath();
    if (!appBundlePath) {
      this.emitUpdateError(new Error('Sparkle app bundle path not found'));
      return;
    }

    this.emitCheckingForUpdate();

    let parsedInfo: UpdateInfo | null = null;
    try {
      const appcastXml = await this.fetchSparkleAppcast();
      if (appcastXml) {
        parsedInfo = this.parseSparkleAppcast(appcastXml);
      }
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to parse Sparkle appcast:', error);
    }

    try {
      const args = this.buildSparkleArgs({
        appBundlePath,
        probe: true,
        interactive: false,
      });
      const result = await this.sparkleCli.run(args);

      if (result.status === 'update-available') {
        if (parsedInfo?.version && this.isNewerThanCurrentVersion(parsedInfo.version)) {
          this.emitUpdateAvailable(parsedInfo);
          return;
        }

        if (parsedInfo?.version) {
          console.log(
            `⏭️ [AutoUpdater] Ignoring Sparkle update marker because appcast version (${parsedInfo.version}) is not newer than current (${app.getVersion()}).`
          );
          this.emitUpdateNotAvailable({ version: app.getVersion() });
          return;
        }

        this.emitUpdateError(
          new Error(
            'Sparkle reported an available update, but appcast metadata did not include a valid newer version.'
          )
        );
        return;
      }

      if (result.status === 'major-upgrade') {
        if (this.sparkleAllowMajorUpgrades) {
          if (parsedInfo?.version && this.isNewerThanCurrentVersion(parsedInfo.version)) {
            this.emitUpdateAvailable(parsedInfo);
            return;
          }

          if (parsedInfo?.version) {
            this.emitUpdateNotAvailable({ version: app.getVersion() });
            return;
          }

          this.emitUpdateError(
            new Error(
              'Sparkle reported a major upgrade, but appcast metadata did not include a valid newer version.'
            )
          );
          return;
        }
        console.log('⚠️ [AutoUpdater] Major upgrade available but not allowed');
        this.emitUpdateNotAvailable(parsedInfo ?? { version: app.getVersion() });
        return;
      }

      if (this.shouldTreatSparkleCheckAsNonFatal(result.status)) {
        console.warn(
          `⚠️ [AutoUpdater] Sparkle check is non-fatal during background probe (status=${result.status}).`
        );
        this.emitUpdateNotAvailable(parsedInfo ?? { version: app.getVersion() });
        return;
      }

      if (result.status === 'error') {
        if (parsedInfo?.version && this.isNewerThanCurrentVersion(parsedInfo.version)) {
          console.warn(
            '⚠️ [AutoUpdater] Sparkle CLI check failed; falling back to parsed appcast update metadata.'
          );
          this.emitUpdateAvailable(parsedInfo);
          return;
        }
        this.emitUpdateError(new Error(this.formatSparkleFailureMessage('check', result)));
        return;
      }

      this.emitUpdateNotAvailable(parsedInfo ?? { version: app.getVersion() });
    } catch (error) {
      this.emitUpdateError(error as Error);
    }
  }

  private shouldTreatSparkleCheckAsNonFatal(status: SparkleCliResult['status']): boolean {
    return (
      status === 'interaction-required' ||
      status === 'permission-required' ||
      status === 'permission-denied' ||
      status === 'cancelled'
    );
  }

  private formatSparkleFailureMessage(
    action: 'check' | 'download' | 'install',
    result: Pick<SparkleCliResult, 'status' | 'code' | 'stderr' | 'stdout'>
  ): string {
    const stderr = (result.stderr || '').trim();
    const stdout = (result.stdout || '').trim();
    const compact = (value: string): string =>
      value.length > 320 ? `${value.slice(0, 320)}...` : value;

    const fragments = [
      `Sparkle ${action} failed`,
      `status=${result.status}`,
      `code=${result.code ?? 'null'}`,
      `feed=${this.sparkleFeedUrl || 'Info.plist'}`,
      `cli=${this.sparkleCli.resolvePath() || 'missing'}`,
    ];

    if (stderr) {
      fragments.push(`stderr=${compact(stderr.replace(/\s+/g, ' '))}`);
    } else if (stdout) {
      fragments.push(`stdout=${compact(stdout.replace(/\s+/g, ' '))}`);
    }

    return fragments.join(' | ');
  }

  private readMacBundleIdentifier(appBundlePath: string): string | null {
    if (process.platform !== 'darwin') {
      return null;
    }
    try {
      const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
      if (!fs.existsSync(plistPath)) {
        return null;
      }
      const raw = fs.readFileSync(plistPath, 'utf8');
      const match = raw.match(
        /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<\n]+)\s*<\/string>/i
      );
      return match?.[1]?.trim() || null;
    } catch {
      return null;
    }
  }

  private stopSparkleProgressMonitor(): void {
    if (this.sparkleProgressTimer) {
      clearInterval(this.sparkleProgressTimer);
      this.sparkleProgressTimer = null;
    }
    this.sparkleProgressLastBytes = null;
    this.sparkleProgressLastTs = null;
  }

  private startSparkleProgressMonitor(options: {
    appBundlePath: string;
    totalBytes: number | null;
  }): void {
    this.stopSparkleProgressMonitor();

    const total = options.totalBytes && options.totalBytes > 0 ? options.totalBytes : 0;
    // Prefer Electron's cache path, which already resolves to:
    // macOS: ~/Library/Caches/<bundleId>
    // This avoids parsing Info.plist (can be binary plist and not UTF-8).
    let appCacheRoot: string | null = null;
    try {
      // Electron supports app.getPath('cache') in practice, but some @types/electron versions
      // don't include it in the PathName union.
      const candidate = app.getPath('cache' as any);
      appCacheRoot =
        typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : null;
    } catch {
      appCacheRoot = null;
    }

    // Fallback to bundle identifier parsing if needed (best-effort).
    if (!appCacheRoot) {
      const bundleId = this.readMacBundleIdentifier(options.appBundlePath);
      if (bundleId) {
        appCacheRoot = path.join(os.homedir(), 'Library', 'Caches', bundleId);
      }
    }

    if (!appCacheRoot) {
      // Still send a 0% progress event so the UI flips into a downloading state.
      this.sendToRenderer('update-download-progress', {
        bytesPerSecond: 0,
        percent: 0,
        transferred: 0,
        total,
      });
      return;
    }

    const sparkleRoot = path.join(appCacheRoot, 'org.sparkle-project.Sparkle');
    // Sparkle commonly writes downloads somewhere under:
    //   ~/Library/Caches/<bundleId>/org.sparkle-project.Sparkle/...
    // but the exact subdirectory can vary (and may include nested folders). Monitor the
    // whole subtree so we don't miss in-progress downloads.
    const candidateDirs = [sparkleRoot];

    const findLargestRecentFile = (
      dir: string,
      maxDepth: number
    ): { size: number; mtime: number } => {
      let bestSize = 0;
      let bestMtime = 0;

      const walk = (current: string, depth: number) => {
        if (depth > maxDepth) {
          return;
        }
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const filePath = path.join(current, entry.name);
          try {
            if (entry.isDirectory()) {
              walk(filePath, depth + 1);
              continue;
            }
            if (!entry.isFile()) {
              continue;
            }
            const stat = fs.statSync(filePath);
            const size = stat.size || 0;
            const mtime = stat.mtimeMs || 0;
            // Prefer the most recently modified sizable file.
            if (mtime > bestMtime || (mtime === bestMtime && size > bestSize)) {
              bestMtime = mtime;
              bestSize = size;
            }
          } catch {
            // ignore
          }
        }
      };

      walk(dir, 0);
      return { size: bestSize, mtime: bestMtime };
    };

    const emitProgress = (transferred: number, now: number) => {
      const lastBytes = this.sparkleProgressLastBytes;
      const lastTs = this.sparkleProgressLastTs;
      let bytesPerSecond = 0;
      if (lastBytes != null && lastTs != null && now > lastTs) {
        const deltaBytes = transferred - lastBytes;
        const deltaS = (now - lastTs) / 1000;
        if (deltaBytes > 0 && deltaS > 0) {
          bytesPerSecond = deltaBytes / deltaS;
        }
      }
      this.sparkleProgressLastBytes = transferred;
      this.sparkleProgressLastTs = now;

      const percent = (() => {
        if (transferred <= 0) return 0;
        if (total <= 0) return 1;
        // Keep the UI from appearing "stuck" at 0% while bytes are flowing.
        return Math.min(99, Math.max(1, (transferred / total) * 100));
      })();
      const progress = {
        bytesPerSecond,
        percent,
        transferred,
        total,
      };
      this.emit('download-progress', progress);
      this.sendToRenderer('update-download-progress', progress);
    };

    // Kick an initial signal to flip UI state immediately.
    emitProgress(0, Date.now());

    this.sparkleProgressTimer = setInterval(() => {
      try {
        let bestSize = 0;
        let bestMtime = 0;
        for (const dir of candidateDirs) {
          if (!fs.existsSync(dir)) continue;
          const candidate = findLargestRecentFile(dir, 5);
          if (
            candidate.mtime > bestMtime ||
            (candidate.mtime === bestMtime && candidate.size > bestSize)
          ) {
            bestMtime = candidate.mtime;
            bestSize = candidate.size;
          }
        }

        // Only emit if we have movement or at least know total to keep UI live.
        const now = Date.now();
        emitProgress(bestSize, now);
      } catch {
        // Ignore monitor failures; Sparkle download may still complete.
      }
    }, 500);
    this.sparkleProgressTimer.unref?.();
  }

  private async downloadUpdateWithSparkle(): Promise<void> {
    const appBundlePath = this.resolveSparkleAppBundlePath();
    if (!appBundlePath) {
      this.emitUpdateError(new Error('Sparkle app bundle path not found'));
      return;
    }

    this.sparkleDeferredInstallPending = false;
    this.isDownloadingUpdate = true;
    console.log('📥 [AutoUpdater] Starting Sparkle update download...');

    try {
      // Sparkle doesn't provide native progress callbacks to Node here; we approximate by
      // monitoring Sparkle's on-disk cache so the UI can show download feedback.
      this.startSparkleProgressMonitor({
        appBundlePath,
        totalBytes: this.availableUpdateSizeBytes,
      });

      const args = this.buildSparkleArgs({
        appBundlePath,
        probe: false,
        interactive: true,
        deferInstall: true,
      });
      const result = await this.sparkleCli.run(args, 15 * 60 * 1000);
      this.stopSparkleProgressMonitor();

      if (result.status === 'update-available' || result.status === 'interaction-required') {
        const appcastXml = await this.fetchSparkleAppcast();
        const parsedInfo = appcastXml ? this.parseSparkleAppcast(appcastXml) : null;
        const candidateInfo = parsedInfo ?? this.availableUpdateInfo;
        if (!candidateInfo?.version || !this.isNewerThanCurrentVersion(candidateInfo.version)) {
          this.emitUpdateError(
            new Error(
              'Sparkle did not provide a newer downloadable update. Please check for updates again.'
            )
          );
          return;
        }

        this.availableUpdateInfo = candidateInfo;
        this.availableUpdateSizeBytes = this.extractUpdateSizeBytes(this.availableUpdateInfo);
        this.updateDownloaded = true;
        this.sparkleDeferredInstallPending = true;
        this.isDownloadingUpdate = false;
        this.emit('update-downloaded', this.availableUpdateInfo);
        this.sendToRenderer('update-downloaded', {
          version: this.availableUpdateInfo.version,
          releaseNotes: this.availableUpdateInfo?.releaseNotes,
        });

        if (this.autoInstallAfterDownload) {
          setTimeout(() => {
            this.installUpdate();
          }, UPDATE_READY_DELAY_MS);
        }

        return;
      }

      if (result.status === 'major-upgrade') {
        if (this.sparkleAllowMajorUpgrades) {
          this.updateDownloaded = true;
          this.isDownloadingUpdate = false;
          this.emit('update-downloaded', this.availableUpdateInfo ?? { version: app.getVersion() });
          this.sendToRenderer('update-downloaded', {
            version: this.availableUpdateInfo?.version ?? app.getVersion(),
          });
          return;
        }
        this.emitUpdateError(new Error('Major update requires manual approval.'));
        return;
      }

      if (result.status === 'permission-required') {
        this.isDownloadingUpdate = false;
        this.emitUpdateError(
          new Error(result.stderr || 'Sparkle requires permission to download the update.')
        );
        return;
      }

      if (result.status === 'permission-denied') {
        this.isDownloadingUpdate = false;
        this.emitUpdateError(new Error(result.stderr || 'Sparkle permission denied for update.'));
        return;
      }

      if (result.status === 'cancelled') {
        this.isDownloadingUpdate = false;
        const reason = result.stderr?.trim() || 'Sparkle update download was cancelled.';
        this.emitUpdateError(new Error(reason));
        return;
      }

      if (result.status === 'no-update') {
        this.isDownloadingUpdate = false;
        this.emitUpdateError(
          new Error(
            'Sparkle reported no downloadable update. Please check for updates again and retry.'
          )
        );
        return;
      }

      if (result.status === 'error') {
        this.isDownloadingUpdate = false;
        this.emitUpdateError(new Error(result.stderr || 'Sparkle update download failed'));
        return;
      }

      this.isDownloadingUpdate = false;
      this.emitUpdateError(new Error(this.formatSparkleFailureMessage('download', result)));
    } catch (error) {
      this.stopSparkleProgressMonitor();
      this.isDownloadingUpdate = false;
      this.emitUpdateError(error as Error);
    }
  }

  private installUpdateWithSparkle(): boolean {
    if (!this.updateDownloaded) {
      this.emitUpdateError(
        new Error('No downloaded update is ready to install. Please download the update first.')
      );
      return false;
    }

    const appBundlePath = this.resolveSparkleAppBundlePath();
    if (!appBundlePath) {
      this.emitUpdateError(new Error('Sparkle app bundle path not found'));
      return false;
    }

    console.log('🚀 [AutoUpdater] Installing update via Sparkle...');

    if (process.platform === 'darwin') {
      try {
        console.log('🔄 Syncing file system before Sparkle install...');
        execSync('sync', { encoding: 'utf8', stdio: 'pipe' });
        console.log('✅ File system sync complete');
      } catch (error) {
        console.warn('⚠️ File system sync failed, continuing anyway:', error);
      }
    }

    setImmediate(() => {
      if (!this.sparkleDeferredInstallPending) {
        const args = this.buildSparkleArgs({
          appBundlePath,
          probe: false,
          interactive: true,
          deferInstall: false,
          installNow: true,
        });

        void this.sparkleCli.run(args, 15 * 60 * 1000).catch(error => {
          this.emitUpdateError(error as Error);
        });
      }

      try {
        app.removeAllListeners('window-all-closed');
        const browserWindows = BrowserWindow.getAllWindows();
        console.log(
          `🪟 Closing ${browserWindows.length} browser window(s) before Sparkle install...`
        );
        for (const browserWindow of browserWindows) {
          browserWindow.removeAllListeners('close');
          browserWindow.close();
        }
      } catch (error) {
        console.warn('⚠️ Failed to close windows before Sparkle install:', error);
      }

      setTimeout(() => {
        console.log('📦 Quitting app to allow Sparkle to install...');
        app.quit();
      }, 250);
    });
    return true;
  }

  private buildSparkleArgs({
    appBundlePath,
    probe,
    interactive,
    deferInstall,
    installNow,
  }: {
    appBundlePath: string;
    probe: boolean;
    interactive: boolean;
    deferInstall?: boolean;
    installNow?: boolean;
  }): string[] {
    const args: string[] = [];

    if (probe) {
      args.push('--probe');
    }

    if (installNow) {
      args.push('--install');
    }

    if (!probe) {
      args.push('--check-immediately');
    }
    args.push('--user-agent-name', 'Aglit AI');

    if (this.sparkleAllowMajorUpgrades) {
      args.push('--allow-major-upgrades');
    }

    const channels = (process.env.AGLIT_SPARKLE_CHANNELS || process.env.AGLIT_UPDATE_CHANNEL || '')
      .trim()
      .toLowerCase();
    if (channels && channels !== 'latest') {
      args.push('--channels', channels);
    }

    if (this.sparkleFeedUrl) {
      args.push('--feed-url', this.sparkleFeedUrl);
    }

    if (interactive) {
      args.push('--interactive');
    }

    if (deferInstall) {
      args.push('--defer-install');
    }

    args.push(appBundlePath);
    return args;
  }

  private async fetchSparkleAppcast(): Promise<string | null> {
    const feedUrl = this.sparkleFeedUrl;
    if (!feedUrl) {
      return null;
    }

    try {
      const response = await fetch(feedUrl, {
        headers: {
          Accept: 'application/rss+xml, application/xml, text/xml',
        },
      });
      if (!response.ok) {
        console.warn(`⚠️ [AutoUpdater] Sparkle appcast fetch failed: ${response.status}`);
        return null;
      }
      const lengthHeader = response.headers.get('content-length');
      const length = lengthHeader ? Number(lengthHeader) : null;
      if (length && length > MAX_UPDATE_METADATA_BYTES) {
        console.warn(`⚠️ [AutoUpdater] Sparkle appcast too large (${this.formatBytes(length)}).`);
        return null;
      }
      return await response.text();
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Sparkle appcast fetch error:', error);
      return null;
    }
  }

  private parseSparkleAppcast(xml: string): UpdateInfo | null {
    const itemMatch = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/i);
    if (!itemMatch) {
      return null;
    }
    const item = itemMatch[0];
    const enclosureMatch = item.match(/<enclosure\b[^>]*>/i);
    const enclosureTag = enclosureMatch?.[0] ?? '';

    const version =
      this.extractSparkleAttr(enclosureTag, 'sparkle:shortVersionString') ||
      this.extractSparkleTag(item, 'sparkle:shortVersionString') ||
      this.extractSparkleAttr(enclosureTag, 'sparkle:version') ||
      this.extractSparkleTag(item, 'sparkle:version');

    if (!version) {
      return null;
    }

    const size = Number(this.extractSparkleAttr(enclosureTag, 'length') || '0') || undefined;
    const url = this.extractSparkleAttr(enclosureTag, 'url') || undefined;

    const releaseNotesLink = this.extractSparkleTag(item, 'sparkle:releaseNotesLink');
    const description = this.extractSparkleTag(item, 'description');
    const releaseNotes = releaseNotesLink || description;

    const releaseName = this.extractSparkleTag(item, 'title');
    const releaseDate = this.extractSparkleTag(item, 'pubDate');

    const info: UpdateInfo = {
      version,
      releaseNotes,
      releaseName,
      releaseDate,
      files: [
        {
          url,
          size,
        },
      ],
    };

    return info;
  }

  private extractSparkleAttr(tag: string, attr: string): string | null {
    if (!tag) return null;
    const regex = new RegExp(`${attr}=\"([^\"]+)\"`, 'i');
    const match = tag.match(regex);
    return match?.[1]?.trim() ?? null;
  }

  private extractSparkleTag(source: string, tag: string): string | null {
    const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const match = source.match(regex);
    if (!match || !match[1]) return null;
    const value = match[1].replace(/<!\\[CDATA\\[|\\]\\]>/g, '').trim();
    return value.length > 0 ? value : null;
  }

  private isLikelyMetadataContentType(contentType: string): boolean {
    const normalized = contentType.toLowerCase();
    if (!normalized) return true;
    return (
      normalized.includes('text/plain') ||
      normalized.includes('text/yaml') ||
      normalized.includes('text/x-yaml') ||
      normalized.includes('application/x-yaml') ||
      normalized.includes('application/yaml') ||
      normalized.includes('application/octet-stream') ||
      normalized.includes('application/json')
    );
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
    if (this.currentCheckPromise) {
      await this.currentCheckPromise;
      return;
    }

    this.currentCheckPromise = this.performUpdateCheck();
    try {
      await this.currentCheckPromise;
    } finally {
      this.currentCheckPromise = null;
    }
  }

  private async performUpdateCheck(): Promise<void> {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping check.');
      return;
    }

    if (this.isChecking) {
      console.log('⏳ Already checking for updates...');
      return;
    }

    if (this.sparkleEnabled) {
      await this.checkForUpdatesWithSparkle();
      return;
    }

    if (this.customFeedActive) {
      const preflightOk = await this.preflightCustomFeed();
      if (!preflightOk) {
        return;
      }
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

  public async downloadUpdate(options?: { isRetry?: boolean }): Promise<void> {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping download.');
      return;
    }

    if (this.sparkleEnabled) {
      await this.downloadUpdateWithSparkle();
      return;
    }

    if (!options?.isRetry) {
      this.resetDownloadRetryState();
    }
    this.isDownloadingUpdate = true;

    this.logUpdaterCacheState();

    if (!this.availableUpdateInfo) {
      await this.checkForUpdates();
      if (!this.availableUpdateInfo) {
        if (this.lastUpdaterError) {
          // checkForUpdates already emitted a specific failure; avoid masking it with generic copy
          return;
        }
        const error = new Error('No update available. Please check for updates first.');
        this.emitUpdateError(error);
        return;
      }
    }

    this.configureWindowsDifferentialDownload();

    if (!this.shouldAllowAutoDownload()) {
      await this.showManualDownloadDialog();
      return;
    }

    try {
      this.applyBlockmapBaseUrlOverride();
      const useNodeExecutor = this.shouldUseNodeHttpExecutor();
      if (useNodeExecutor) {
        console.log('🌐 [AutoUpdater] Using Node HTTP executor for update download.');
      }
      console.log('📥 Starting update download...');
      await this.runWithHttpExecutor(useNodeExecutor ? this.nodeHttpExecutor : null, () =>
        autoUpdater.downloadUpdate()
      );
    } catch (error) {
      this.isDownloadingUpdate = false;
      console.error('❌ Failed to download update:', error);
      this.emit('error', error);
    }
  }

  public installUpdate(): boolean {
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping install.');
      return false;
    }

    // If user manually clicked install, cancel any pending auto-install timer to avoid double launch.
    if (this.autoInstallTimer) {
      clearTimeout(this.autoInstallTimer);
      this.autoInstallTimer = null;
    }

    if (this.sparkleEnabled) {
      return this.installUpdateWithSparkle();
    }

    if (!this.updateDownloaded) {
      this.emitUpdateError(
        new Error('No downloaded update is ready to install. Please download the update first.')
      );
      return false;
    }

    if (process.platform === 'win32') {
      const pending = this.getPendingWindowsUpdate();
      if (pending?.installerPath) {
        if (this.windowsInstallerLaunchInProgress || windowsInstallerLaunchGlobalInProgress) {
          console.log('⏸️ [AutoUpdater] Windows installer launch already in progress; skipping.');
          return false;
        }
        this.windowsInstallerLaunchInProgress = true;
        windowsInstallerLaunchGlobalInProgress = true;
        console.log('🪟 [AutoUpdater] Launching Windows installer via helper...');
        const launched = this.launchWindowsInstallerWithPreKill(pending.installerPath, {
          // Use silent mode in helper path so install is deterministic when app exits first.
          silent: true,
          relaunchExePath: process.execPath,
        });
        if (!launched) {
          this.windowsInstallerLaunchInProgress = false;
          windowsInstallerLaunchGlobalInProgress = false;
          this.emitUpdateError(new Error('Failed to launch Windows installer helper.'));
        }
        return launched;
      }
    }

    console.log('🚀 Installing update and restarting...');

    const isWindows = process.platform === 'win32';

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
          if (isWindows) {
            browserWindow.destroy();
          } else {
            browserWindow.close();
          }
        }

        // Small delay to ensure windows are closed before calling quitAndInstall
        setTimeout(() => {
          if (isWindows) {
            this.forceTerminateWindowsAppProcesses();
          }

          console.log('📦 Calling autoUpdater.quitAndInstall...');
          // isSilent=false shows installer UI, isForceRunAfter=true restarts app after install
          autoUpdater.quitAndInstall(false, true);

          if (process.platform === 'darwin') {
            // On macOS, quitAndInstall may not actually quit the app.
            // Squirrel.Mac's ShipIt helper will fail if the app is still running.
            // We MUST force exit the app so ShipIt can replace the bundle.
            // Using app.exit() instead of app.quit() to force immediate termination.
            setTimeout(() => {
              console.log('🔄 Force exiting app to let Squirrel complete installation...');
              app.exit(0);
            }, 500);
          } else if (isWindows) {
            // On Windows, NSIS will refuse to proceed if the app is still running.
            setTimeout(() => {
              console.log('🔄 Force exiting app to let NSIS complete installation...');
              app.exit(0);
            }, 1500);
          }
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
    return true;
  }

  private forceTerminateWindowsAppProcesses(): void {
    if (process.platform !== 'win32') {
      return;
    }

    try {
      const child = spawn(
        'powershell.exe',
        [
          '-Command',
          [
            "Get-Process | Where-Object { $_.Path -and ($_.Path -like '*\\\\Aglit AI\\\\*' -or $_.Path -like '*\\\\Aglit.AI\\\\*') } | Stop-Process -Force",
          ].join(' '),
        ],
        { detached: true, stdio: 'ignore' }
      );
      child.unref();
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to trigger Windows app termination:', error);
    }
  }

  private launchWindowsInstallerWithPreKill(
    installerPath: string,
    { silent, relaunchExePath }: { silent: boolean; relaunchExePath?: string | null }
  ): boolean {
    if (process.platform !== 'win32') {
      return false;
    }

    if (!fs.existsSync(installerPath)) {
      this.windowsInstallerLaunchInProgress = false;
      windowsInstallerLaunchGlobalInProgress = false;
      console.warn(`⚠️ [AutoUpdater] Installer not found at ${installerPath}`);
      return false;
    }

    const args = silent ? ['--updated', '/S'] : ['--updated'];
    const argumentListLiteral = args.map(arg => `'${arg.replace(/'/g, "''")}'`).join(', ');
    const currentPid = process.pid;
    const quotedInstaller = `"${installerPath.replace(/"/g, '""')}"`;
    const normalizedRelaunchPath =
      relaunchExePath && relaunchExePath.trim().length > 0 ? relaunchExePath : '';
    const quotedRelaunchPath = `"${normalizedRelaunchPath.replace(/"/g, '""')}"`;
    autoUpdater.autoInstallOnAppQuit = false;
    this.updateDownloaded = false;
    const psCommand = [
      `$targetPid = ${currentPid};`,
      '$deadline = (Get-Date).AddSeconds(30);',
      'while (Get-Process -Id $targetPid -ErrorAction SilentlyContinue) {',
      '  if ((Get-Date) -ge $deadline) { break }',
      '  Start-Sleep -Milliseconds 250',
      '}',
      "Start-Process -FilePath 'taskkill.exe' -ArgumentList '/F','/T','/IM','Aglit AI.exe' -WindowStyle Hidden -ErrorAction SilentlyContinue;",
      "Get-Process | Where-Object { ($_.Path -and ($_.Path -like '*\\\\Aglit AI\\\\*' -or $_.Path -like '*\\\\Aglit.AI\\\\*')) -or ($_.CommandLine -and $_.CommandLine -like '*Aglit AI*') } | Stop-Process -Force -ErrorAction SilentlyContinue;",
      "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -like '*\\\\Aglit AI\\\\chrome-native-host\\\\*' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} };",
      `$installerProc = Start-Process -FilePath ${quotedInstaller} -ArgumentList ${argumentListLiteral} -PassThru -Wait -ErrorAction SilentlyContinue;`,
      `  $relaunchPath = ${quotedRelaunchPath};`,
      "  $candidatePaths = @($relaunchPath, (Join-Path $env:LOCALAPPDATA 'Programs\\Aglit AI\\Aglit AI.exe'), (Join-Path $env:ProgramFiles 'Aglit AI\\Aglit AI.exe'));",
      "  if ($env:'ProgramFiles(x86)') { $candidatePaths += (Join-Path $env:'ProgramFiles(x86)' 'Aglit AI\\Aglit AI.exe') }",
      '  $candidatePaths = $candidatePaths | Where-Object { $_ -and $_.Trim().Length -gt 0 } | Select-Object -Unique;',
      '  $launched = $false;',
      '  for ($attempt = 0; $attempt -lt 24 -and -not $launched; $attempt++) {',
      '    foreach ($candidate in $candidatePaths) {',
      '      if (Test-Path $candidate) {',
      '        try {',
      '          Start-Sleep -Milliseconds 250;',
      '          Start-Process -FilePath $candidate -ErrorAction Stop;',
      '          $launched = $true;',
      '          break;',
      '        } catch {}',
      '      }',
      '    }',
      '    if (-not $launched) { Start-Sleep -Milliseconds 400 }',
      '  }',
    ].join(' ');

    let helperLaunched = false;
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCommand],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      child.unref();
      helperLaunched = true;
    } catch (error) {
      this.windowsInstallerLaunchInProgress = false;
      windowsInstallerLaunchGlobalInProgress = false;
      console.warn('[AutoUpdater] Failed to launch installer helper:', error);
      return false;
    }

    if (helperLaunched) {
      setTimeout(() => {
        console.log('[AutoUpdater] Exiting app for Windows installer...');
        app.exit(0);
      }, 500);
      return true;
    }

    this.windowsInstallerLaunchInProgress = false;
    windowsInstallerLaunchGlobalInProgress = false;
    return false;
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

  private shouldAllowAutoDownload(): boolean {
    if (!this.availableUpdateSizeBytes) {
      return true;
    }

    if (this.availableUpdateSizeBytes > this.maxUpdateDownloadBytes) {
      console.warn(
        `⚠️ [AutoUpdater] Update size ${this.formatBytes(
          this.availableUpdateSizeBytes
        )} exceeds auto-download limit ${this.formatBytes(this.maxUpdateDownloadBytes)}.`
      );
      return false;
    }

    if (
      process.platform === 'darwin' &&
      this.availableUpdateSizeBytes > this.maxMacFullUpdateBytes
    ) {
      console.warn(
        `⚠️ [AutoUpdater] macOS update ${this.formatBytes(
          this.availableUpdateSizeBytes
        )} exceeds safe in-app limit ${this.formatBytes(this.maxMacFullUpdateBytes)}.`
      );
      return false;
    }

    return true;
  }

  private async showManualDownloadDialog(): Promise<void> {
    try {
      const releaseUrl = this.getGithubRepoUrl();
      const sizeLabel = this.formatBytes(this.availableUpdateSizeBytes);
      const macLimit =
        process.platform === 'darwin' && this.maxMacFullUpdateBytes < this.maxUpdateDownloadBytes
          ? this.maxMacFullUpdateBytes
          : null;
      const limitLabel = this.formatBytes(macLimit ?? this.maxUpdateDownloadBytes);
      const detail =
        this.availableUpdateSizeBytes && this.availableUpdateSizeBytes > 0
          ? `This update is ${sizeLabel}, which exceeds the in-app auto-download limit (${limitLabel}).\n\nPlease download the update manually from the release page.`
          : 'This update is too large to auto-download. Please download it manually from the release page.';

      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        const { response } = await dialog.showMessageBox(this.mainWindow, {
          type: 'warning',
          title: 'Manual Update Required',
          message: 'Manual download required for this update.',
          detail,
          buttons: ['Open Release Page', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          await shell.openExternal(releaseUrl);
        }
      } else {
        console.warn(`⚠️ [AutoUpdater] ${detail}`);
        await shell.openExternal(releaseUrl);
      }
    } catch (error) {
      console.error('❌ Failed to open manual update dialog:', error);
    }
  }

  private sendToRenderer(channel: string, data?: any): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, data);
    }
  }

  public getUpdateStatus(): {
    isChecking: boolean;
    updateDownloaded: boolean;
    isDownloading: boolean;
    version?: string;
  } {
    return {
      isChecking: this.isChecking,
      updateDownloaded: this.updateDownloaded,
      isDownloading: this.isDownloadingUpdate,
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

    // If a pending update exists (downloaded but not installed), attempt to finish it.
    this.maybeInstallPendingUpdateOnStartup();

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
