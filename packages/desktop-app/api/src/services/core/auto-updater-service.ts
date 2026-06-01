import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, dialog, shell, BrowserWindow, session } from 'electron';
import { EventEmitter } from 'events';
import { execSync } from 'node:child_process';
import log from 'electron-log/main';
import { NodeHttpExecutor } from './node-http-executor';
import { FileStorageManager } from './file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from './oauth-storage-schema';
import { getUpdaterCacheDir, hasCachedUpdateZip } from './updater-cache-utils';

const VERSION_FILE = 'last-version.txt';
const UPDATE_READY_DELAY_MS = 5000; // 5 seconds delay to allow file system to sync
const MAX_SIGNATURE_WAIT_MS = 30000; // 30 seconds max wait for signature verification
const SIGNATURE_CHECK_INTERVAL_MS = 1000; // Check every second
const DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES = 3 * 1024 * 1024 * 1024; // 3 GB safety guard
const DEFAULT_MAX_MAC_FULL_UPDATE_BYTES = 1536 * 1024 * 1024; // 1.5 GB safety guard for full mac downloads
const MAX_UPDATE_METADATA_BYTES = 5 * 1024 * 1024; // 5 MB for update YAML/JSON
const UPDATE_CHECK_RETRY_DELAY_MS = 2000;
const DEFAULT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
const FALLBACK_WINDOWS_UPDATER_CACHE_DIR_NAMES = [
  '@aglit-ai-updater',
  '@aglit-aidesktop-app-updater',
];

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

interface UpdateCheckAttempt {
  useNodeExecutor: boolean;
  modeLabel: 'electron' | 'node';
}

export class AutoUpdaterService extends EventEmitter {
  private mainWindow: BrowserWindow | null = null;
  private readonly storageManager?: FileStorageManager;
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
  private customFeedRequestHeaders: Record<string, string> | null = null;
  private customFeedRequiresAuth = false;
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
  private startupAutoUpdateTriggered = false;
  private readonly installAttemptCooldownMs = 10 * 60 * 1000;
  private lastInstallAttemptAt = 0;
  private lastInstallAttemptVersion: string | null = null;

  constructor(storageManager?: FileStorageManager) {
    super();
    this.storageManager = storageManager;
    this.setupAutoUpdater();
  }

  public setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window;
  }

  private shouldDisableAutoUpdaterForCurrentBuild(): boolean {
    const version = app.getVersion();
    if (version.includes('-local.')) {
      console.log(`🔧 Auto-updater disabled for local build ${version}`);
      return true;
    }
    if (
      (process.env.AGLIT_MANAGED_DEVICE === '1' ||
        process.argv.includes('--aglit-managed-start-hidden')) &&
      process.env.AGLIT_MANAGED_ENABLE_AUTO_UPDATER !== '1'
    ) {
      console.log('🔧 Auto-updater disabled for managed device runtime');
      return true;
    }
    if (process.env.AGLIT_DISABLE_AUTO_UPDATER === '1') {
      console.log('🔧 Auto-updater disabled via AGLIT_DISABLE_AUTO_UPDATER=1');
      return true;
    }
    return false;
  }

  private setupAutoUpdater(): void {
    if (this.shouldDisableAutoUpdaterForCurrentBuild()) {
      autoUpdater.updateConfigPath = null;
      return;
    }

    // Configure auto-updater
    autoUpdater.autoDownload = false; // Don't auto-download by default, let user control via settings
    autoUpdater.autoInstallOnAppQuit = true;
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

    const secureFeedUrl = this.resolveSecurePublicApiFeedUrl();
    if (
      secureFeedUrl &&
      this.configureCustomFeed(secureFeedUrl, runningInDev, { requiresAuth: true })
    ) {
      this.customFeedActive = true;
      this.registerAutoUpdaterEvents();
      return;
    }

    if (process.env.AGLIT_ENABLE_LEGACY_GITHUB_UPDATER !== '1') {
      autoUpdater.updateConfigPath = null;
      console.warn(
        '⚠️ Auto-updater disabled: secure public API update feed could not be configured. Set AGLIT_ENABLE_LEGACY_GITHUB_UPDATER=1 only for emergency legacy GitHub updater fallback.'
      );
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

  private configureCustomFeed(
    feedUrl: string,
    runningInDev: boolean,
    options?: { requiresAuth?: boolean }
  ): boolean {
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

      const headers = this.resolveCustomFeedRequestHeaders();
      autoUpdater.setFeedURL({
        provider: 'generic',
        url: normalizedUrl,
        channel,
        ...(headers ? { headers } : {}),
      } as never);

      this.autoUpdaterEnabled = true;
      this.customFeedActive = true;
      this.customFeedBaseUrl = normalizedUrl;
      this.customFeedChannel = channel;
      this.customFeedRequiresAuth = Boolean(options?.requiresAuth);
      this.customFeedRequestHeaders = headers;
      console.log(
        `🔧 Auto-updater using custom feed ${normalizedUrl} (channel: ${channel}, auth: ${this.customFeedRequiresAuth ? 'required' : 'optional'})`
      );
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

  private syncWindowsInstallerCacheFromPendingCurrentVersion(): void {
    if (process.platform !== 'win32') {
      return;
    }

    const cacheDir = this.getWindowsInstallerCacheDir();
    if (!cacheDir) {
      return;
    }

    const currentVersion = app.getVersion();
    const pendingDir = path.join(cacheDir, 'pending');
    const pendingInstallerPath = path.join(pendingDir, `Aglit.AI-${currentVersion}-win-x64.exe`);
    if (!fs.existsSync(pendingInstallerPath)) {
      return;
    }

    const installerPath = path.join(cacheDir, 'installer.exe');
    const versionPath = path.join(cacheDir, 'installer-version.json');
    const cacheBlockmapPath = path.join(cacheDir, 'current.blockmap');
    const pendingBlockmapPath = path.join(pendingDir, 'current.blockmap');

    try {
      fs.mkdirSync(cacheDir, { recursive: true });

      const pendingStat = fs.statSync(pendingInstallerPath);
      const installerExists = fs.existsSync(installerPath);
      const installerSize = installerExists ? fs.statSync(installerPath).size : -1;
      if (!installerExists || installerSize !== pendingStat.size) {
        fs.copyFileSync(pendingInstallerPath, installerPath);
      }

      if (fs.existsSync(pendingBlockmapPath)) {
        fs.copyFileSync(pendingBlockmapPath, cacheBlockmapPath);
      }

      const cachedVersion = this.readInstallerVersionFromPath(versionPath);
      if (cachedVersion !== currentVersion) {
        fs.writeFileSync(
          versionPath,
          JSON.stringify({ version: currentVersion, source: 'pending-sync' }),
          'utf8'
        );
      }
    } catch (error) {
      console.warn(
        '⚠️ [AutoUpdater] Failed to sync installer cache from pending current-version installer:',
        error
      );
      log.warn(
        '[AutoUpdater] Failed to sync installer cache from pending current-version installer',
        error
      );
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
    this.syncWindowsInstallerCacheFromPendingCurrentVersion();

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
      message.includes('net::err_http2_server_refused_stream') ||
      message.includes('net::err_http2_protocol_error') ||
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

  private toError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  private getUpdateCheckAttempts(): UpdateCheckAttempt[] {
    const rawMode = (process.env.AGLIT_UPDATER_HTTP_EXECUTOR || '').trim().toLowerCase();

    if (process.platform !== 'darwin') {
      return [
        { useNodeExecutor: false, modeLabel: 'electron' },
        { useNodeExecutor: false, modeLabel: 'electron' },
      ];
    }

    if (rawMode === 'node') {
      return [
        { useNodeExecutor: true, modeLabel: 'node' },
        { useNodeExecutor: true, modeLabel: 'node' },
      ];
    }

    if (rawMode === 'electron') {
      return [
        { useNodeExecutor: false, modeLabel: 'electron' },
        { useNodeExecutor: false, modeLabel: 'electron' },
      ];
    }

    return [
      { useNodeExecutor: false, modeLabel: 'electron' },
      { useNodeExecutor: true, modeLabel: 'node' },
    ];
  }

  private async checkForUpdatesWithRetry(contextLabel: string): Promise<void> {
    const attempts = this.getUpdateCheckAttempts();
    let lastError: Error | null = null;

    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
      const attempt = attempts[attemptIndex];
      try {
        await this.runWithHttpExecutor(attempt.useNodeExecutor ? this.nodeHttpExecutor : null, () =>
          autoUpdater.checkForUpdates()
        );
        return;
      } catch (error) {
        const normalizedError = this.toError(error);
        lastError = normalizedError;
        const canRetry = attemptIndex < attempts.length - 1 && this.isNetworkError(normalizedError);

        if (!canRetry) {
          throw normalizedError;
        }

        const nextAttempt = attempts[attemptIndex + 1];
        console.warn(
          `⚠️ [AutoUpdater] ${contextLabel} failed via ${attempt.modeLabel} transport (${normalizedError.message}). Retrying via ${nextAttempt.modeLabel} transport...`
        );
        await new Promise(resolve => setTimeout(resolve, UPDATE_CHECK_RETRY_DELAY_MS));
      }
    }

    if (lastError) {
      throw lastError;
    }
  }

  private async checkForUpdatesForRepoWithRetry(repoSlug: string): Promise<UpdateCheckResult> {
    const attempts = this.getUpdateCheckAttempts();
    let lastResult: UpdateCheckResult = {
      status: 'error',
      error: new Error(`Update check failed for ${repoSlug}`),
    };

    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
      const attempt = attempts[attemptIndex];
      const result = await new Promise<UpdateCheckResult>(resolve => {
        this.currentCheckResolve = resolve;

        void this.runWithHttpExecutor(attempt.useNodeExecutor ? this.nodeHttpExecutor : null, () =>
          autoUpdater.checkForUpdates()
        ).catch(error => {
          const normalizedError = this.toError(error);
          if (this.currentCheckResolve) {
            const resolver = this.currentCheckResolve;
            this.currentCheckResolve = null;
            resolver({ status: 'error', error: normalizedError });
          } else {
            resolve({ status: 'error', error: normalizedError });
          }
        });
      });

      if (result.status !== 'error') {
        return result;
      }

      lastResult = result;
      const canRetry =
        attemptIndex < attempts.length - 1 &&
        Boolean(result.error && this.isNetworkError(result.error));
      if (!canRetry) {
        return result;
      }

      const nextAttempt = attempts[attemptIndex + 1];
      console.warn(
        `⚠️ [AutoUpdater] Repo update check failed for ${repoSlug} via ${attempt.modeLabel} transport (${result.error?.message ?? 'unknown error'}). Retrying via ${nextAttempt.modeLabel} transport...`
      );
      await new Promise(resolve => setTimeout(resolve, UPDATE_CHECK_RETRY_DELAY_MS));
    }

    return lastResult;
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

  private getUpdaterInstallTraceLogPath(): string | null {
    if (process.platform !== 'win32') {
      return null;
    }

    try {
      const logDir = path.join(app.getPath('userData'), 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      return path.join(logDir, 'updater-install.log');
    } catch {
      return null;
    }
  }

  private appendUpdaterInstallTrace(message: string, details?: Record<string, unknown>): void {
    const suffix = details && Object.keys(details).length > 0 ? ` ${JSON.stringify(details)}` : '';
    const line = `[${new Date().toISOString()}] ${message}${suffix}`;
    console.log(`🧾 [AutoUpdaterTrace] ${message}${suffix}`);

    const tracePath = this.getUpdaterInstallTraceLogPath();
    if (!tracePath) {
      return;
    }

    try {
      fs.appendFileSync(tracePath, `${line}\n`, 'utf8');
    } catch {
      // Best-effort trace logging only.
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

  private resolveUpdateConfigPath(): string | null {
    return (
      autoUpdater.updateConfigPath ||
      (app.isPackaged
        ? path.join(process.resourcesPath, 'app-update.yml')
        : path.join(app.getAppPath(), 'dev-app-update.yml'))
    );
  }

  private normalizePublicApiBaseUrl(rawBaseUrl: string): string | null {
    const trimmed = rawBaseUrl.trim();
    if (!trimmed) {
      return null;
    }

    try {
      const url = new URL(trimmed);
      url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/api$/i, '');
      url.search = '';
      url.hash = '';
      return url.toString().replace(/\/+$/, '');
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Invalid public API base URL for secure updater:', error);
      return null;
    }
  }

  private resolveSecurePublicApiFeedUrl(): string | null {
    const platform =
      process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
    const baseUrl = this.normalizePublicApiBaseUrl(
      process.env.AGLIT_UPDATE_PUBLIC_API_BASE_URL ||
        process.env.AGLIT_PUBLIC_API_BASE_URL ||
        process.env.AGLIT_PUBLIC_API_URL ||
        process.env.PUBLIC_API_URL ||
        DEFAULT_PUBLIC_API_BASE_URL
    );

    if (!baseUrl) {
      return null;
    }

    return `${baseUrl}/api/users/me/desktop/releases/${platform}`;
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

  private resolveCustomFeedRequestHeaders(): Record<string, string> | null {
    if (!this.storageManager) {
      return null;
    }

    try {
      const oauthStoragePath = path.join(this.storageManager.userDataPath, 'oauth.json');
      if (!fs.existsSync(oauthStoragePath)) {
        return null;
      }

      const raw = fs.readFileSync(oauthStoragePath, 'utf8');
      const parsed = JSON.parse(raw) as { sessions?: UnifiedOAuthStorage | null };
      const sessions = parsed.sessions;
      if (!sessions) {
        return null;
      }

      const activeSession =
        OAuthStorageHelper.getExplicitCurrentSession(sessions) ??
        OAuthStorageHelper.getMostRecentSession(sessions);
      if (!activeSession) {
        return null;
      }

      const publicApiSession = activeSession.publicApiSession;
      const publicApiSessionId = publicApiSession?.sessionId?.trim() || '';
      if (publicApiSessionId) {
        const headers: Record<string, string> = {
          Cookie: `aglit_session_id=${encodeURIComponent(publicApiSessionId)}`,
        };
        const csrfToken = publicApiSession?.csrfToken?.trim() || '';
        if (csrfToken) {
          headers['X-AGLIT-CSRF'] = csrfToken;
        }
        return headers;
      }

      const accessToken = activeSession.tokens?.accessToken?.trim() || '';
      if (accessToken) {
        return {
          Authorization: `Bearer ${accessToken}`,
          'X-Aglit-Authorization': `Bearer ${accessToken}`,
        };
      }
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to resolve public API auth headers:', error);
    }

    return null;
  }

  private refreshCustomFeedRequestHeaders(): void {
    if (!this.customFeedActive || !this.customFeedBaseUrl) {
      return;
    }

    this.customFeedRequestHeaders = this.resolveCustomFeedRequestHeaders();
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: this.customFeedBaseUrl,
      channel: this.customFeedChannel || 'latest',
      ...(this.customFeedRequestHeaders ? { headers: this.customFeedRequestHeaders } : {}),
    } as never);
  }

  private ensureCustomFeedAuthHeaders(): boolean {
    if (!this.customFeedActive || !this.customFeedRequiresAuth) {
      return true;
    }

    this.refreshCustomFeedRequestHeaders();
    if (this.customFeedRequestHeaders && Object.keys(this.customFeedRequestHeaders).length > 0) {
      return true;
    }

    this.emitUpdateError(
      new Error('Sign in is required before checking for secure desktop updates.')
    );
    return false;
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

    this.refreshCustomFeedRequestHeaders();
    const channel = this.customFeedChannel || 'latest';
    const urls = this.buildGenericMetadataUrls(this.customFeedBaseUrl, channel);

    for (const url of urls) {
      const ok = await this.preflightMetadataUrl(url, this.customFeedRequestHeaders ?? undefined);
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

  private async preflightMetadataUrl(
    url: string,
    headers?: Record<string, string>
  ): Promise<boolean> {
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        ...(headers ? { headers } : {}),
      });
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
          ...(headers ?? {}),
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
    return await this.checkForUpdatesForRepoWithRetry(repoSlug);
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

    if (this.customFeedActive) {
      if (!this.ensureCustomFeedAuthHeaders()) {
        return;
      }
      const preflightOk = await this.preflightCustomFeed();
      if (!preflightOk) {
        return;
      }
      try {
        await this.checkForUpdatesWithRetry('Custom-feed update check');
      } catch (error) {
        this.emitUpdateError(this.toError(error));
      }
      return;
    }

    const repoCandidates = this.resolveUpdateRepoCandidates();

    if (repoCandidates.length <= 1) {
      if (repoCandidates.length === 1) {
        this.setGithubFeedForRepo(repoCandidates[0]);
      }

      try {
        await this.checkForUpdatesWithRetry('GitHub update check');
      } catch (error) {
        this.emitUpdateError(this.toError(error));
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

    if (!options?.isRetry) {
      this.resetDownloadRetryState();
    }
    this.isDownloadingUpdate = true;

    this.logUpdaterCacheState();
    if (this.customFeedActive) {
      if (!this.ensureCustomFeedAuthHeaders()) {
        return;
      }
    }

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
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      this.isDownloadingUpdate = false;
      console.error('❌ Failed to download update:', normalizedError);
      this.emitUpdateError(normalizedError);
    }
  }

  public installUpdate(): boolean {
    if (!this.autoUpdaterEnabled) {
      console.log('[AutoUpdater] Auto-updater not enabled; skipping install.');
      return false;
    }

    // If user manually clicked install, cancel any pending auto-install timer to avoid double launch.
    if (this.autoInstallTimer) {
      clearTimeout(this.autoInstallTimer);
      this.autoInstallTimer = null;
    }

    if (!this.updateDownloaded) {
      this.emitUpdateError(
        new Error('No downloaded update is ready to install. Please download the update first.')
      );
      return false;
    }

    const targetVersion =
      this.availableVersion || this.availableUpdateInfo?.version || app.getVersion();
    const now = Date.now();
    if (
      this.lastInstallAttemptVersion === targetVersion &&
      now - this.lastInstallAttemptAt < this.installAttemptCooldownMs
    ) {
      const waitSeconds = Math.ceil(
        (this.installAttemptCooldownMs - (now - this.lastInstallAttemptAt)) / 1000
      );
      console.warn(
        `[AutoUpdater] Skipping repeated install attempt for v${targetVersion}; cooldown active (${waitSeconds}s remaining).`
      );
      this.appendUpdaterInstallTrace('Skipped repeated install attempt due cooldown', {
        targetVersion,
        waitSeconds,
      });
      return false;
    }
    this.lastInstallAttemptVersion = targetVersion;
    this.lastInstallAttemptAt = now;

    console.log('[AutoUpdater] Installing update and restarting via electron-updater...');
    this.appendUpdaterInstallTrace('installUpdate() invoking autoUpdater.quitAndInstall', {
      platform: process.platform,
      availableVersion: this.availableVersion,
      updateDownloaded: this.updateDownloaded,
    });

    // Mark quit intent up-front so close handlers don't treat update shutdown as hide-to-tray.
    (app as any).isQuitting = true;
    this.appendUpdaterInstallTrace('Marked app quitting flag before quitAndInstall', {
      isQuitting: Boolean((app as any).isQuitting),
    });
    (app as any).isInstallingUpdate = true;
    this.appendUpdaterInstallTrace('Marked app update-install intent flag', {
      isInstallingUpdate: Boolean((app as any).isInstallingUpdate),
      platform: process.platform,
    });

    // Let electron-updater own process shutdown + relaunch behavior.
    setImmediate(() => {
      try {
        if (process.platform === 'win32') {
          // Explicitly force a relaunch for explicit install on Windows where default mode can
          // fail to resume the app after the updater handoff in some environments.
          autoUpdater.quitAndInstall(true, true);
          this.appendUpdaterInstallTrace('Invoked quitAndInstall(true, true) for Windows');
        } else {
          autoUpdater.quitAndInstall();
          this.appendUpdaterInstallTrace('Invoked quitAndInstall() for non-Windows');
        }
      } catch (error) {
        console.error('[AutoUpdater] Error while invoking quitAndInstall:', error);
        this.emitUpdateError(error instanceof Error ? error : new Error(String(error)));
      }
    });

    return true;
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

    // Wait a bit after startup to check for updates.
    setTimeout(() => {
      void this.runStartupUpdateFlow();
    }, 10000); // Check after 10 seconds
  }

  private shouldAutoUpdateOnFreshOpen(): boolean {
    const raw = (process.env.AGLIT_AUTO_UPDATE_ON_FRESH_OPEN || '').trim().toLowerCase();
    if (raw === '0' || raw === 'false' || raw === 'no') {
      return false;
    }
    return true;
  }

  private async runStartupUpdateFlow(): Promise<void> {
    if (this.startupAutoUpdateTriggered) {
      return;
    }
    this.startupAutoUpdateTriggered = true;

    await this.checkForUpdates();

    if (!this.shouldAutoUpdateOnFreshOpen()) {
      return;
    }

    if (!this.availableUpdateInfo || this.updateDownloaded || this.isDownloadingUpdate) {
      return;
    }

    // Fresh-open policy: auto-apply available update on launch.
    this.autoInstallAfterDownload = true;
    console.log(
      `🚀 [AutoUpdater] Fresh-open auto-update enabled; downloading v${this.availableUpdateInfo.version} for automatic install.`
    );
    await this.downloadUpdate();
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
    // Default: do NOT auto-install after download.
    // This avoids unexpected app exits on unstable update channels and lets users
    // explicitly restart when ready.
    return false;
  }
}
