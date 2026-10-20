import { autoUpdater } from 'electron-updater';
import { getLocalSdkAuthorizationHeaders } from '../sdk/local-sdk-authorization';
import { PathManager } from '../../utils/path-manager';
import {tryPublicDesktopZipDelta} from './public-desktop-delta';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, dialog, shell, BrowserWindow, session } from 'electron';
import { EventEmitter } from 'events';
import { execFileSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import log from 'electron-log/main';
import { createPublicApiClient, type PublicApiRouteOutput } from '@aglit-ai/public-api-client';
import { NodeHttpExecutor } from './node-http-executor';
import { desktopReleaseRepository, desktopReleaseAssetUrl, publicDesktopRelease, assertInspectedDesktopUpdate } from './public-desktop-release';
import type { ReleaseReceipt } from '../../../../../../scripts/deploy/github-package-contract.cjs';
import { FileStorageManager } from './file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from './oauth-storage-schema';
import { getUpdaterCacheDir, hasCachedUpdateZip } from './updater-cache-utils';
import { UserOAuthRouter } from '../../routers/user-oauth-router';

const VERSION_FILE = 'last-version.txt';
const UPDATE_READY_DELAY_MS = 5000; // 5 seconds delay to allow file system to sync
const MAX_SIGNATURE_WAIT_MS = 30000; // 30 seconds max wait for signature verification
const SIGNATURE_CHECK_INTERVAL_MS = 1000; // Check every second
const DEFAULT_MAX_UPDATE_DOWNLOAD_BYTES = 3 * 1024 * 1024 * 1024; // 3 GB safety guard
const DEFAULT_MAX_MAC_FULL_UPDATE_BYTES = 1536 * 1024 * 1024; // 1.5 GB safety guard for full mac downloads
const MAX_UPDATE_METADATA_BYTES = 5 * 1024 * 1024; // 5 MB for update YAML/JSON
const UPDATE_CHECK_RETRY_DELAY_MS = 2000;
const DEFAULT_PUBLIC_API_BASE_URL = 'https://console.aglit.ai';
const SIGNATURE_VERSION = 'v1';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';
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

interface UpdateCheckAttempt {
  useNodeExecutor: boolean;
  modeLabel: 'electron' | 'node';
}

type DesktopUpdatePlatform = 'mac' | 'win' | 'linux';
type DesktopReleaseMetadata = PublicApiRouteOutput<'/users/me/desktop/releases/:platform'>;

export class AutoUpdaterService extends EventEmitter {
  private mainWindow: BrowserWindow | null = null;
  private readonly storageManager?: FileStorageManager;
  private updateDownloaded = false;
  private isChecking = false;
  private autoUpdaterEnabled = false;
  private autoUpdaterEventsRegistered = false;
  private autoInstallAfterDownload = false;
  private customFeedActive = false;
  private publicGithubFeedActive = false;
  private publicReleaseReceipt: ReleaseReceipt | null = null;
  private publicCheckReceipt: ReleaseReceipt | null = null;
  private publicAvailableReceipt: ReleaseReceipt | null = null;
  private publicDownloadReceipt: ReleaseReceipt | null = null;
  private publicVerifiedDownload: {file:string;receipt:ReleaseReceipt} | null = null;
  private updateCheckTimer: NodeJS.Timeout | null = null;
  private availableVersion: string | null = null;
  private availableUpdateInfo: UpdateInfo | null = null;
  private availableUpdateSizeBytes: number | null = null;
  private customFeedBaseUrl: string | null = null;
  private customFeedChannel: string | null = null;
  private customFeedRequestHeaders: Record<string, string> | null = null;
  private customFeedRequiresAuth = false;
  private customFeedPreflightAuthFailed = false;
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
  private managedStagedAppPath: string | null = null;
  private managedPublicUpdate: {archivePath:string;receipt:ReleaseReceipt} | null = null;
  private managedPromotionGenerationId: string | null = null;
  private managedPromotionSent = false;
  private automaticInstallInFlight = false;

  constructor(storageManager?: FileStorageManager) {
    super();
    this.storageManager = storageManager;
    this.nodeHttpExecutor.setRequestHeaderProvider(({ url, method }) =>
      this.resolveCustomFeedRequestHeaders(url, method)
    );
    this.setupAutoUpdater();
  }

  public setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window;
  }

  private isManagedDeviceRuntime(): boolean {
    return process.env.AGLIT_MANAGED_DEVICE === '1';
  }

  private isManagedSupervisedRuntimeUpdate(): boolean {
    return (
      (this.isManagedDeviceRuntime() || process.env.AGLIT_LOCAL_GUEST === '1') &&
      process.env.AGLIT_SUPERVISED_GENERATION === '1' &&
      ['darwin','win32'].includes(process.platform)
    );
  }

  private isWindowsGenerationRuntimeUpdate(): boolean {
    return process.platform === 'win32' && (this.isManagedDeviceRuntime() || process.env.AGLIT_LOCAL_GUEST === '1');
  }

  private shouldDisableAutoUpdaterForCurrentBuild(): boolean {
    const version = app.getVersion();
    if (version.includes('-local.')) {
      console.log(`🔧 Auto-updater disabled for local build ${version}`);
      return true;
    }
    if (this.isManagedDeviceRuntime() && process.platform !== 'win32' && !this.isManagedSupervisedRuntimeUpdate()) {
      console.log('🔧 Auto-updater disabled for unmanaged generation runtime');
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
    // NSIS owns ordinary installations. A copied/supervised Windows generation
    // needs its native owner to activate the verified download in its exact path.
    autoUpdater.autoInstallOnAppQuit = !this.isWindowsGenerationRuntimeUpdate();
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

    if (process.platform === 'darwin' && process.arch === 'arm64' || process.platform === 'win32' && process.arch === 'x64') {
      this.publicGithubFeedActive = true;
      this.autoUpdaterEnabled = true;
      this.registerAutoUpdaterEvents();
      return;
    }
    autoUpdater.updateConfigPath = null;
    console.warn('Auto-updater disabled: no published desktop package for this platform.');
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

      const headers = this.resolveCustomFeedRequestHeaders(normalizedUrl);
      (autoUpdater as { requestHeaders?: Record<string, string> | null }).requestHeaders =
        headers ?? null;
      autoUpdater.setFeedURL({
        provider: 'generic',
        url: normalizedUrl,
        channel,
        ...(headers ? { requestHeaders: headers } : {}),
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

    if (this.shouldUseSignedUpdateRequestHeaders()) {
      return [
        { useNodeExecutor: true, modeLabel: 'node' },
        { useNodeExecutor: true, modeLabel: 'node' },
      ];
    }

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
    const receipt = this.publicCheckReceipt;
    const attempts = this.getUpdateCheckAttempts();
    let lastError: Error | null = null;

    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
      const attempt = attempts[attemptIndex];
      try {
        const result = await this.runWithHttpExecutor(attempt.useNodeExecutor ? this.nodeHttpExecutor : null, () =>
          autoUpdater.checkForUpdates()
        );
        if (this.publicGithubFeedActive) assertInspectedDesktopUpdate(result?.updateInfo, receipt);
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

  private verifyMacAppBundle(appBundlePath: string): boolean {
    if (!appBundlePath.endsWith('.app')) {
      return false;
    }
    const executablePath = path.join(appBundlePath, 'Contents', 'MacOS', 'Aglit AI');
    if (!fs.existsSync(executablePath)) {
      return false;
    }
    try {
      execFileSync('codesign', ['--verify', '--deep', '--strict', appBundlePath], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      return true;
    } catch {
      return false;
    }
  }

  private async findReadyMacUpdateBundle(): Promise<string | null> {
    if (process.platform !== 'darwin') {
      return null;
    }

    const bundleId = app.isPackaged ? 'ai.aglit.desktop' : 'ai.aglit.desktop';
    const shipItCacheDir = path.join(os.homedir(), 'Library', 'Caches', `${bundleId}.ShipIt`);

    console.log(`🔍 Checking ShipIt cache at: ${shipItCacheDir}`);
    if (!fs.existsSync(shipItCacheDir)) {
      console.log('⏭️ ShipIt cache directory not found, skipping signature check');
      return null;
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
          if (!fs.existsSync(appBundlePath)) {
            continue;
          }
          if (this.verifyMacAppBundle(appBundlePath)) {
            console.log(`✅ Update bundle signature verified: ${appBundlePath}`);
            return appBundlePath;
          }
          console.log(
            `⏳ Waiting for signature to be valid (${Math.round((Date.now() - startTime) / 1000)}s)...`
          );
        }
      } catch (error) {
        console.warn('⚠️ Error checking update directory:', error);
      }

      await new Promise(resolve => setTimeout(resolve, SIGNATURE_CHECK_INTERVAL_MS));
    }

    console.warn(`⚠️ Signature verification timed out after ${MAX_SIGNATURE_WAIT_MS}ms`);
    return null;
  }

  private verifyInspectedDesktopFile(file:unknown, receipt:ReleaseReceipt|null):string {
    const asset = receipt?.assets[receipt.platform === 'mac' ? 1 : 0];
    const canonical = (value:string) => process.platform === 'win32' ? value.toLowerCase() : value;
    if (!asset || typeof file !== 'string' || !path.isAbsolute(file) || canonical(fs.realpathSync(file)) !== canonical(file)) throw new Error('Actual inspected update file required.');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const same = (a:fs.Stats,b:fs.Stats) => ['dev','ino','size','mtimeMs','ctimeMs'].every(key => a[key as keyof fs.Stats] === b[key as keyof fs.Stats]);
    try {
      const before = fs.fstatSync(fd), named = fs.lstatSync(file), sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
      if (!before.isFile() || named.isSymbolicLink() || before.nlink !== 1 || before.size !== asset.size || !same(before,named)) throw new Error('Actual update size/custody differs from its receipt.');
      const buffer = Buffer.alloc(128 * 1024); let count, total = 0;
      while ((count = fs.readSync(fd,buffer,0,buffer.length,null))) { total += count; if (total > asset.size) throw new Error('Actual update exceeds its inspected size.'); sha256.update(buffer.subarray(0,count)); sha512.update(buffer.subarray(0,count)); }
      if (!same(before,fs.fstatSync(fd)) || !same(before,fs.lstatSync(file)) || canonical(fs.realpathSync(file)) !== canonical(file) || total !== asset.size || sha256.digest('hex') !== asset.sha256 || sha512.digest('base64') !== asset.sha512) throw new Error('Actual downloaded update differs from its inspection receipt.');
      return file;
    } finally { fs.closeSync(fd); }
  }

  private registerAutoUpdaterEvents(): void {
    if (this.autoUpdaterEventsRegistered) {
      return;
    }
    this.autoUpdaterEventsRegistered = true;

    // Events
    autoUpdater.on('checking-for-update', () => {
      this.emitCheckingForUpdate();
    });

    autoUpdater.on('update-available', info => {
      if (this.publicGithubFeedActive) {
        try { assertInspectedDesktopUpdate(info, this.publicCheckReceipt); }
        catch (error) { autoUpdater.autoInstallOnAppQuit = false; this.emitUpdateError(this.toError(error)); return; }
        this.publicAvailableReceipt = this.publicCheckReceipt;
        this.publicVerifiedDownload = null;
        autoUpdater.autoInstallOnAppQuit = false;
      }
      this.availableUpdateInfo = info;
      this.availableUpdateSizeBytes = this.extractUpdateSizeBytes(info);
      this.emitUpdateAvailable(info);

      if (process.env.AGLIT_AUTOUPDATE_DEBUG_AUTO_DOWNLOAD === '1' && (!this.publicGithubFeedActive || !this.isDownloadingUpdate)) {
        console.log('🧪 [AutoUpdater] Auto-downloading update for debug verification');
        void this.downloadUpdate();
      }
    });

    autoUpdater.on('update-not-available', info => {
      if (this.publicGithubFeedActive) {
        try { assertInspectedDesktopUpdate(info, this.publicCheckReceipt); }
        catch (error) { this.emitUpdateError(this.toError(error)); return; }
      }
      this.availableUpdateInfo = null;
      this.availableUpdateSizeBytes = null;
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
      if (this.publicGithubFeedActive) {
        // This listener must finish verification synchronously: the native
        // updater can register/install-on-quit immediately after emit returns.
        try {
          const receipt = this.publicDownloadReceipt;
          assertInspectedDesktopUpdate(info, receipt);
          const file = this.verifyInspectedDesktopFile((info as {downloadedFile?:unknown}).downloadedFile, receipt);
          this.publicVerifiedDownload = {file,receipt:receipt!};
          autoUpdater.autoInstallOnAppQuit = !this.isWindowsGenerationRuntimeUpdate();
        } catch (error) {
          this.publicVerifiedDownload = null;
          autoUpdater.autoInstallOnAppQuit = false;
          this.updateDownloaded = false;
          this.emitUpdateError(this.toError(error));
          return;
        }
      }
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
        this.autoInstallTimer = setTimeout(() => {
          this.autoInstallTimer=null;
          void this.tryAutomaticInstall().catch(error=>this.emitUpdateError(this.toError(error)));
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

  private emitUpdateAvailable(info: UpdateInfo): void {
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

  private resolveDesktopUpdatePlatform(): DesktopUpdatePlatform {
    return process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
  }

  private resolveSecurePublicApiBaseUrl(): string | null {
    return this.normalizePublicApiBaseUrl(
      process.env.AGLIT_UPDATE_PUBLIC_API_BASE_URL ||
        process.env.AGLIT_PUBLIC_API_BASE_URL ||
        process.env.AGLIT_PUBLIC_API_URL ||
        process.env.PUBLIC_API_URL ||
        DEFAULT_PUBLIC_API_BASE_URL
    );
  }

  private createSecurePublicApiClient(): ReturnType<typeof createPublicApiClient> | null {
    const baseUrl = this.resolveSecurePublicApiBaseUrl();
    if (!baseUrl) {
      return null;
    }
    return createPublicApiClient({ baseUrl });
  }

  private resolveSecurePublicApiUrl(rawUrl: string | null | undefined): string | null {
    const trimmed = rawUrl?.trim() || '';
    if (!trimmed) {
      return null;
    }

    const baseUrl = this.resolveSecurePublicApiBaseUrl();
    if (!baseUrl) {
      return null;
    }

    try {
      const url = new URL(trimmed, baseUrl);
      if (this.isGithubUrl(url.toString())) {
        return null;
      }
      if (!url.pathname.startsWith('/api/users/me/desktop/releases/')) {
        return null;
      }
      return url.toString();
    } catch {
      return null;
    }
  }

  private resolveReleaseAssetUrl(rawUrl: string | null | undefined): string | null {
    if (!this.publicGithubFeedActive) return this.resolveSecurePublicApiUrl(rawUrl);
    const receipt = this.publicReleaseReceipt;
    const asset = receipt?.assets.find(row => desktopReleaseAssetUrl(receipt.version, row.name) === rawUrl);
    return asset && receipt ? desktopReleaseAssetUrl(receipt.version, asset.name) : null;
  }

  private isGithubUrl(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl);
      return url.hostname === 'github.com' || url.hostname.endsWith('.github.com');
    } catch {
      return false;
    }
  }

  private async fetchSecureReleaseMetadata(): Promise<DesktopReleaseMetadata | null> {
    if (this.publicGithubFeedActive) {
      const platform = process.platform === 'darwin' ? 'mac' : 'win';
      const release = await publicDesktopRelease(platform);
      this.publicReleaseReceipt = release.receipt;
      if (!this.configureCustomFeed(release.feedUrl, false, { requiresAuth: false })) throw new Error('Public desktop update feed is unavailable.');
      return release.metadata as DesktopReleaseMetadata;
    }
    const client = this.createSecurePublicApiClient();
    if (!client) {
      throw new Error('Secure desktop update metadata is unavailable.');
    }

    await this.refreshPublicApiAuthIfNeeded();
    const metadataUrl = client.resolveUrl('/users/me/desktop/releases/:platform', {
      platform: this.resolveDesktopUpdatePlatform(),
    });
    const headers = this.resolveCustomFeedRequestHeaders(metadataUrl, 'GET');
    if (!headers || Object.keys(headers).length === 0) {
      throw new Error('Sign in is required to access secure desktop update metadata.');
    }

    return await client.invoke(
      '/users/me/desktop/releases/:platform',
      { platform: this.resolveDesktopUpdatePlatform() },
      { headers }
    );
  }

  private async openSecureReleaseMetadataPage(): Promise<boolean> {
    try {
      if (this.publicGithubFeedActive) {
        await shell.openExternal(`${desktopReleaseRepository()}/releases`);
        return true;
      }
      const client = this.createSecurePublicApiClient();
      if (!client) {
        throw new Error('Secure desktop update metadata is unavailable.');
      }

      await this.refreshPublicApiAuthIfNeeded();
      const metadataUrl = client.resolveUrl('/users/me/desktop/releases/:platform', {
        platform: this.resolveDesktopUpdatePlatform(),
      });
      const headers = this.resolveCustomFeedRequestHeaders(metadataUrl, 'GET');
      if (!headers || Object.keys(headers).length === 0) {
        throw new Error('Sign in is required to view secure desktop update metadata.');
      }

      await this.fetchSecureReleaseMetadata();
      await shell.openExternal(
        client.resolveUrl('/users/me/desktop/releases/:platform', {
          platform: this.resolveDesktopUpdatePlatform(),
        })
      );
      return true;
    } catch (error) {
      const normalizedError = this.toError(error);
      this.emitUpdateError(normalizedError);
      return false;
    }
  }

  private async openSecureManualDownload(): Promise<boolean> {
    try {
      const metadata = await this.fetchSecureReleaseMetadata();
      const downloadUrl = this.resolveReleaseAssetUrl(metadata?.downloadUrl);
      if (!downloadUrl) {
        throw new Error('Secure desktop update download metadata is unavailable.');
      }

      await shell.openExternal(downloadUrl);
      return true;
    } catch (error) {
      const normalizedError = this.toError(error);
      this.emitUpdateError(normalizedError);
      return false;
    }
  }

  private resolveManagedUpdateVersion(metadata: DesktopReleaseMetadata): string {
    return (
      metadata.tagName?.replace(/^v/i, '') ||
      metadata.releaseName?.replace(/^v/i, '') ||
      this.availableVersion ||
      app.getVersion()
    );
  }

  private pickManagedZipAsset(
    metadata: DesktopReleaseMetadata
  ): { name: string; url: string; size: number | null } | null {
    const assets = Array.isArray(metadata.assets) ? metadata.assets : [];
    const zipAsset = assets.find(asset => asset.name?.toLowerCase().endsWith('.zip'));
    const fallback =
      metadata.assetName?.toLowerCase().endsWith('.zip') && metadata.downloadUrl
        ? {
            name: metadata.assetName,
            url: metadata.downloadUrl,
            size: metadata.assetSizeBytes ?? null,
          }
        : null;
    const asset = zipAsset
      ? { name: zipAsset.name, url: zipAsset.url, size: zipAsset.size ?? null }
      : fallback;
    if (!asset?.name || !asset.url) {
      return null;
    }
    return asset;
  }

  private async performManagedUpdateCheck(publicMetadata?: DesktopReleaseMetadata | null): Promise<void> {
    if (!(await this.ensureCustomFeedAuthHeaders())) {
      return;
    }

    try {
      this.emitCheckingForUpdate();
      const metadata = publicMetadata ?? await this.fetchSecureReleaseMetadata();
      if (!metadata) {
        throw new Error('Secure desktop update metadata is unavailable.');
      }
      const version = this.resolveManagedUpdateVersion(metadata);
      const asset = this.pickManagedZipAsset(metadata);
      if (!this.isNewerThanCurrentVersion(version) || !asset) {
        this.emitUpdateNotAvailable({ version });
        return;
      }

      this.availableUpdateInfo = {
        version,
        releaseName: metadata.releaseName,
        releaseDate: metadata.publishedAt,
        files: [{ url: asset.url, size: asset.size ?? undefined }],
      };
      this.availableUpdateSizeBytes = asset.size ?? null;
      this.emitUpdateAvailable(this.availableUpdateInfo);
    } catch (error) {
      this.emitUpdateError(this.toError(error));
    }
  }

  private findAppBundle(root: string): string | null {
    const entries = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
    for (const entry of entries) {
      const fullPath = path.join(root, entry.name);
      if (entry.isDirectory() && entry.name.endsWith('.app')) {
        return fullPath;
      }
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.endsWith('.app')) {
        continue;
      }
      const found = this.findAppBundle(path.join(root, entry.name));
      if (found) {
        return found;
      }
    }
    return null;
  }

  private sanityCheckManagedStagedApp(appPath: string): void {
    const executablePath = path.join(appPath, 'Contents', 'MacOS', 'Aglit AI');
    if (!fs.existsSync(executablePath)) {
      throw new Error(`Managed update staged app is missing executable: ${executablePath}`);
    }

    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], {
      stdio: 'pipe',
    });

    const buildInfoPath = path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'build-info.json'
    );
    if (this.publicGithubFeedActive && !fs.existsSync(buildInfoPath)) throw new Error('Managed staged update is missing build identity.');
    if (fs.existsSync(buildInfoPath)) {
      const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8')) as {
        buildId?: string;
        fingerprint?: string;
        gitCommit?: string;
        dirty?: boolean;
      };
      if (this.publicGithubFeedActive && (buildInfo.gitCommit !== this.publicReleaseReceipt?.sourceCommit || buildInfo.dirty !== false || !/^[a-f0-9]{64}$/.test(buildInfo.fingerprint || ''))) throw new Error('Managed staged build does not match the inspected public source.');
      console.log('[AutoUpdater] Managed update staged build:', {
        buildId: buildInfo.buildId ?? null,
        fingerprint: buildInfo.fingerprint ?? null,
      });
    }
  }

  private async downloadManagedStagedUpdate(): Promise<void> {
    const metadata = await this.fetchSecureReleaseMetadata();
    if (!metadata) {
      throw new Error('Secure desktop update metadata is unavailable.');
    }
    const nativeReceipt = this.publicReleaseReceipt;
    const version = this.resolveManagedUpdateVersion(metadata);
    const asset = this.pickManagedZipAsset(metadata);
    if (!asset) {
      throw new Error('Managed macOS safe update requires a .zip release asset.');
    }

    const downloadUrl = this.resolveReleaseAssetUrl(asset.url);
    if (!downloadUrl) {
      throw new Error('Managed macOS safe update download URL is unavailable.');
    }
    if (asset.size && asset.size > this.maxUpdateDownloadBytes) {
      throw new Error(
        `Managed update ${this.formatBytes(asset.size)} exceeds download limit ${this.formatBytes(
          this.maxUpdateDownloadBytes
        )}.`
      );
    }

    const headers = this.resolveCustomFeedRequestHeaders(downloadUrl, 'GET');
    if (!this.publicGithubFeedActive && (!headers || Object.keys(headers).length === 0)) {
      throw new Error('Sign in is required to download secure desktop updates.');
    }

    // Generations use a separate Chromium profile. The stable supervisor admits
    // updates only in the shared Aglit profile, which survives worker promotion.
    const updateRoot = path.join(
      PathManager.getUserDataPath(),
      'deploy',
      'managed-updates',
      `${version}-${Date.now()}`
    );
    const downloadDir = path.join(updateRoot, 'download');
    const extractDir = path.join(updateRoot, 'extracted');
    fs.mkdirSync(downloadDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(extractDir, { recursive: true, mode: 0o700 });
    const zipPath = path.join(downloadDir, asset.name);

    console.log('[AutoUpdater] Downloading managed staged update:', {
      version,
      assetName: asset.name,
      size: this.formatBytes(asset.size),
    });
    const inspectedAsset = nativeReceipt?.assets.find(row => row.name === asset.name);
    if (this.publicGithubFeedActive && (!inspectedAsset || inspectedAsset.size !== asset.size)) throw new Error('Managed update is missing its exact inspected ZIP.');
    let deltaDownloaded=false;
    if(this.publicGithubFeedActive&&nativeReceipt&&this.storageManager){
      const baseline=await this.storageManager.get('deploy','public-desktop-zip-baseline').catch(()=>null);
      deltaDownloaded=await tryPublicDesktopZipDelta({baseline,receipt:nativeReceipt,repository:desktopReleaseRepository(),
        profileRoot:PathManager.getUserDataPath(),destination:zipPath,executor:this.nodeHttpExecutor});
    }
    if(!deltaDownloaded){
      const response = await fetch(downloadUrl, { headers: headers ?? undefined, signal:AbortSignal.timeout(15*60*1000) });
      if (!response.ok || !response.body) {
        throw new Error(`Managed update download failed: HTTP ${response.status}`);
      }
      let downloadedBytes = 0;
      const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
      const verify = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          downloadedBytes += chunk.length;
          if (downloadedBytes > this.maxUpdateDownloadBytes || inspectedAsset && downloadedBytes > inspectedAsset.size) {
            callback(new Error('Managed update exceeds its admitted size.'));
            return;
          }
          sha256.update(chunk); sha512.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body as any), verify, fs.createWriteStream(zipPath,{flags:'wx',mode:0o600}));
      if (inspectedAsset && (downloadedBytes !== inspectedAsset.size || sha256.digest('hex') !== inspectedAsset.sha256 || sha512.digest('base64') !== inspectedAsset.sha512)) throw new Error('Managed update ZIP does not match its public inspection receipt.');
    }

    if (this.publicGithubFeedActive) {
      if (!nativeReceipt) throw new Error('Exact public ZIP receipt required.');
      if(this.storageManager)await this.storageManager.put('deploy','public-desktop-zip-baseline',{
        archivePath:zipPath,receipt:nativeReceipt,
      }).catch(()=>console.warn('[AutoUpdater] Verified ZIP retained without a persistent delta cache pointer.'));
      console.log('[AutoUpdater] Verified public ZIP download mode:',deltaDownloaded?'differential':'full');
      this.managedPublicUpdate = {archivePath:zipPath,receipt:nativeReceipt};
      this.managedPromotionGenerationId = null;
      this.managedPromotionSent = false;
      this.availableVersion = version;
      this.updateDownloaded = true;
      this.isDownloadingUpdate = false;
      this.emit('update-downloaded', {version});
      this.sendToRenderer('update-downloaded', {version});
      return; // Native supervisor verifies/extracts/activates these exact bytes.
    }

    execFileSync('ditto', ['-x', '-k', zipPath, extractDir], { stdio: 'pipe' });
    const stagedApp = this.findAppBundle(extractDir);
    if (!stagedApp) {
      throw new Error('Managed update zip did not contain a macOS app bundle.');
    }
    this.sanityCheckManagedStagedApp(stagedApp);

    this.managedStagedAppPath = stagedApp;
    this.availableVersion = version;
    this.updateDownloaded = true;
    this.isDownloadingUpdate = false;
    this.emit('update-downloaded', { version });
    this.sendToRenderer('update-downloaded', { version });
  }

  private async promoteManagedStagedUpdate(automatic = false): Promise<void> {
    if (!this.managedStagedAppPath && !this.managedPublicUpdate) throw new Error('No verified native update is pending.');
    const port = Number(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT);
    const host = (process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1').trim();
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !['127.0.0.1','localhost','::1'].includes(host)) throw new Error('Original loopback supervisor required.');
    const base = `http://${host === '::1' ? '[::1]' : host}:${port}`;
    const headers = {...getLocalSdkAuthorizationHeaders(),'Content-Type':'application/json'};
    const read = async (route:string) => {
      const response=await fetch(base+route,{headers,signal:AbortSignal.timeout(15000),redirect:'error'});
      if(!response.ok)throw new Error('Native update observation unavailable.');
      return response.json() as Promise<any>;
    };
    const status=await read('/__aglit/deploy/status'),supervisor=status.supervisor;
    if(!status.success || !supervisor?.activeGenerationId)throw new Error('Original active native owner unavailable.');
    const receipt=this.managedPublicUpdate?.receipt;
    const receiptSha256=receipt?crypto.createHash('sha256').update(JSON.stringify(receipt)).digest('hex'):null;
    if(receipt && !this.storageManager)throw new Error('Original durable native update storage unavailable.');
    this.managedPromotionGenerationId ??= 'public-update-'+(receiptSha256?.slice(0,32)??crypto.randomUUID());
    const generationId=this.managedPromotionGenerationId,attemptKey='public-update-'+receiptSha256;
    const previous=receipt?await this.storageManager!.get<{generationId:string;receiptSha256:string;sent:boolean}>('deploy',attemptKey):null;
    if(previous){if(previous.generationId!==generationId || previous.receiptSha256!==receiptSha256 || typeof previous.sent!=='boolean')throw new Error('Original native update attempt differs.');this.managedPromotionSent ||= previous.sent;}
    const recordAttempt=async(sent:boolean,proof?:unknown)=>{if(receipt)await this.storageManager!.put('deploy',attemptKey,{generationId,receiptSha256,sent,...(proof?{proof}:{} )});};

    const observe = async (state:any):Promise<boolean> => {
      const g=state?.generations?.[generationId],proof=g?.publicUpdateBuild;
      if(!receipt || state?.activeGenerationId!==generationId || g?.status!=='ready')return false;
      const asset=receipt.assets[receipt.platform==='mac'?1:2];
      if(proof?.sourceCommit!==receipt.sourceCommit || proof.version!==receipt.version || proof.archiveSha256!==asset.sha256 || !/^[a-f0-9]{64}$/.test(proof.fingerprint))throw new Error('Native applied update provenance differs.');
      if(!Number.isInteger(g.mainPort) || g.mainPort<=0 || g.mainPort>65535)throw new Error('Native applied runtime port unavailable.');
      const response=await fetch(`http://127.0.0.1:${g.mainPort}/health`,{headers,signal:AbortSignal.timeout(15000),redirect:'error'});
      const health=await response.json();
      if(!response.ok || health.status!=='ok' || health.generationId!==generationId || health.buildInfo?.gitCommit!==receipt.sourceCommit || health.buildInfo.version!==receipt.version || health.buildInfo.fingerprint!==proof.fingerprint || health.buildInfo.dirty!==false)throw new Error('New native runtime source/version is not serving.');
      const current=await read('/__aglit/deploy/status');
      if(current.supervisor?.activeGenerationId!==generationId || current.supervisor.generations?.[generationId]?.pid!==g.pid)throw new Error('Applied runtime owner changed during observation.');
      this.appendUpdaterInstallTrace('Verified native public update is serving',{generationId,sourceCommit:receipt.sourceCommit,version:receipt.version,fingerprint:proof.fingerprint});
      await recordAttempt(true,{sourceCommit:receipt.sourceCommit,version:receipt.version,fingerprint:proof.fingerprint,generationId,pid:g.pid,verifiedAt:Date.now()});
      this.updateDownloaded=false;this.managedPublicUpdate=null;this.managedStagedAppPath=null;
      if(process.env.AGLIT_DEPLOY_GENERATION_ID!==generationId && this.updateCheckTimer){clearInterval(this.updateCheckTimer);this.updateCheckTimer=null;}
      return true;
    };
    if(await observe(supervisor))return;
    if(this.managedPromotionSent || supervisor.generations?.[generationId])return; // Unknown outcome: inspect the same occurrence, never replay.
    await recordAttempt(true);this.managedPromotionSent=true;
    const response=await fetch(base+'/__aglit/deploy/promote',{method:'POST',headers,signal:AbortSignal.timeout(180000),redirect:'error',body:JSON.stringify({generationId,expectedActiveGenerationId:supervisor.activeGenerationId,completion:'serving',...(this.managedPublicUpdate?{publicUpdate:this.managedPublicUpdate,idleOnly:automatic}:{appPath:this.managedStagedAppPath})})});
    const body=await response.json();
    if(response.status===409 && body.error==='automatic_update_busy'){await recordAttempt(false);this.managedPromotionSent=false;return;}
    if(!response.ok || body.success!==true)throw new Error('Native update activation is unconfirmed; original pending bytes retained.');
    if(receipt){if(!await observe((await read('/__aglit/deploy/status')).supervisor))throw new Error('Expected public update is not the active native runtime.');}
    else {this.updateDownloaded=false;this.managedStagedAppPath=null;}
  }

  private async tryAutomaticInstall(): Promise<void> {
    if(!this.updateDownloaded || !this.autoInstallAfterDownload || this.automaticInstallInFlight)return;
    this.automaticInstallInFlight=true;
    try {
      if(this.isManagedSupervisedRuntimeUpdate()){await this.promoteManagedStagedUpdate(true);return;}
      const {getActiveProviderInvocations}=await import('../chat/chat-orchestrator-service');
      if(getActiveProviderInvocations(true).some(owner=>owner.status!=='ended'))return;
      if(this.isWindowsGenerationRuntimeUpdate())return;
      if(await this.waitForUpdateSignature())this.installUpdate();
    } finally {this.automaticInstallInFlight=false;}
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

  private normalizeHeaderUrl(rawUrl: string | null | undefined): URL | null {
    const trimmed = rawUrl?.trim() || '';
    if (!trimmed) {
      return null;
    }
    try {
      return new URL(trimmed);
    } catch {
      return null;
    }
  }

  private isSecurePublicApiUpdateUrl(rawUrl: string | null | undefined): boolean {
    const url = this.normalizeHeaderUrl(rawUrl);
    if (!url) {
      return false;
    }
    const publicApiBaseUrl = this.resolveSecurePublicApiBaseUrl();
    if (!publicApiBaseUrl) {
      return false;
    }
    try {
      const baseUrl = new URL(publicApiBaseUrl);
      return (
        url.origin === baseUrl.origin &&
        /^\/api\/users\/me\/desktop\/releases\/(?:mac|win|linux)(?:\/|$)/.test(url.pathname)
      );
    } catch {
      return false;
    }
  }

  private readStoredRemoteAccessDeviceId(): string | null {
    if (!this.storageManager) {
      return null;
    }
    try {
      const settingsPath = this.storageManager.getFullFilePath(['system-settings.json']);
      if (!fs.existsSync(settingsPath)) {
        return null;
      }
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
        settings?: { remoteAccessDeviceId?: unknown };
      };
      const deviceId = parsed.settings?.remoteAccessDeviceId;
      return typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : null;
    } catch {
      return null;
    }
  }

  private resolveSignedUpdateDeviceId(): string {
    const explicitDeviceId =
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
      process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
      '';
    if (explicitDeviceId) {
      return explicitDeviceId;
    }
    const storedDeviceId = this.readStoredRemoteAccessDeviceId();
    if (storedDeviceId) {
      return storedDeviceId;
    }
    const parts = [os.hostname(), os.platform(), os.arch()];
    return crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 16);
  }

  private readAppPrivateKey(): string | null {
    if (!this.storageManager) {
      return null;
    }
    try {
      const keyPath = this.storageManager.getFullFilePath(['app-rsa-key.pem']);
      if (!fs.existsSync(keyPath)) {
        return null;
      }
      const privateKey = fs.readFileSync(keyPath, 'utf8').trim();
      return privateKey || null;
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to read app RSA key for signed update request:', error);
      return null;
    }
  }

  private buildCanonicalDeviceRequest(params: {
    method: string;
    path: string;
    timestamp: string;
    nonce: string;
    deviceId: string;
    bodySha256: string;
  }): string {
    return [
      `method=${params.method.toUpperCase()}`,
      `path=${params.path}`,
      `timestamp=${params.timestamp}`,
      `nonce=${params.nonce}`,
      `deviceId=${params.deviceId}`,
      `bodySha256=${params.bodySha256}`,
    ].join('\n');
  }

  private createSignedUpdateRequestHeaders(
    rawUrl: string | null | undefined,
    method = 'GET'
  ): Record<string, string> | null {
    if (!this.isSecurePublicApiUpdateUrl(rawUrl)) {
      return null;
    }
    const url = this.normalizeHeaderUrl(rawUrl);
    const privateKey = this.readAppPrivateKey();
    if (!url || !privateKey) {
      return null;
    }

    try {
      const signedPath = `${url.pathname}${url.search}`;
      const deviceId = this.resolveSignedUpdateDeviceId();
      const timestamp = new Date().toISOString();
      const nonce = crypto.randomUUID();
      const bodySha256 = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
      const canonical = this.buildCanonicalDeviceRequest({
        method,
        path: signedPath,
        timestamp,
        nonce,
        deviceId,
        bodySha256,
      });
      const signature = crypto
        .sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
          key: privateKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        })
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');

      return {
        'x-aglit-device-id': deviceId,
        'x-aglit-request-timestamp': timestamp,
        'x-aglit-request-nonce': nonce,
        'x-aglit-signed-path': signedPath,
        'x-aglit-body-sha256': bodySha256,
        'x-aglit-signature-version': SIGNATURE_VERSION,
        'x-aglit-signature-algorithm': SIGNATURE_ALGORITHM,
        'x-aglit-request-signature': signature,
      };
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to sign update feed request:', error);
      return null;
    }
  }

  private resolveCustomFeedRequestHeaders(
    rawUrl?: string | null,
    method = 'GET'
  ): Record<string, string> | null {
    const targetUrl = rawUrl || this.customFeedBaseUrl;
    if (!this.isSecurePublicApiUpdateUrl(targetUrl)) return null;
    const signedUpdateHeaders = this.createSignedUpdateRequestHeaders(targetUrl, method);
    if (!this.storageManager) {
      return signedUpdateHeaders;
    }

    try {
      const oauthStoragePath = path.join(this.storageManager.userDataPath, 'oauth.json');
      if (!fs.existsSync(oauthStoragePath)) {
        return signedUpdateHeaders;
      }

      const raw = fs.readFileSync(oauthStoragePath, 'utf8');
      const parsed = JSON.parse(raw) as { sessions?: UnifiedOAuthStorage | null };
      const sessions = parsed.sessions;
      if (!sessions) {
        return signedUpdateHeaders;
      }

      const activeSession =
        OAuthStorageHelper.getExplicitCurrentSession(sessions) ??
        OAuthStorageHelper.getMostRecentSession(sessions);
      if (!activeSession) {
        return signedUpdateHeaders;
      }

      const headers: Record<string, string> = {};
      const publicApiSession = activeSession.publicApiSession;
      const publicApiSessionId = publicApiSession?.sessionId?.trim() || '';
      if (publicApiSessionId) {
        headers.Cookie = `aglit_session_id=${encodeURIComponent(publicApiSessionId)}`;
        const csrfToken = publicApiSession?.csrfToken?.trim() || '';
        if (csrfToken) {
          headers['X-AGLIT-CSRF'] = csrfToken;
        }
      }

      const accessToken = activeSession.tokens?.accessToken?.trim() || '';
      if (!publicApiSessionId && accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
        headers['X-Aglit-Authorization'] = `Bearer ${accessToken}`;
      }

      if (Object.keys(headers).length > 0) {
        return headers;
      }
    } catch (error) {
      console.warn('⚠️ [AutoUpdater] Failed to resolve public API auth headers:', error);
    }

    return signedUpdateHeaders;
  }

  private refreshCustomFeedRequestHeaders(): void {
    if (!this.customFeedActive || !this.customFeedBaseUrl) {
      return;
    }

    this.customFeedRequestHeaders = this.resolveCustomFeedRequestHeaders(this.customFeedBaseUrl);
    (autoUpdater as { requestHeaders?: Record<string, string> | null }).requestHeaders =
      this.customFeedRequestHeaders ?? null;
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: this.customFeedBaseUrl,
      channel: this.customFeedChannel || 'latest',
      ...(this.customFeedRequestHeaders ? { requestHeaders: this.customFeedRequestHeaders } : {}),
    } as never);
  }

  private shouldUseSignedUpdateRequestHeaders(): boolean {
    if (!this.customFeedRequiresAuth || !this.customFeedBaseUrl) {
      return false;
    }
    if (this.customFeedRequestHeaders && Object.keys(this.customFeedRequestHeaders).length > 0) {
      return false;
    }
    const channel = this.customFeedChannel || 'latest';
    return this.buildGenericMetadataUrls(this.customFeedBaseUrl, channel).some(url =>
      Boolean(this.createSignedUpdateRequestHeaders(url, 'GET'))
    );
  }

  private async refreshPublicApiAuthIfNeeded(): Promise<void> {
    if (!this.storageManager) {
      return;
    }
    try {
      await UserOAuthRouter.refreshAccessToken(this.storageManager);
    } catch (error) {
      console.warn(
        '⚠️ [AutoUpdater] Failed to refresh public API auth before update check:',
        error
      );
    }
  }

  private async ensureCustomFeedAuthHeaders(): Promise<boolean> {
    if (!this.customFeedActive || !this.customFeedRequiresAuth) {
      return true;
    }

    await this.refreshPublicApiAuthIfNeeded();
    this.refreshCustomFeedRequestHeaders();
    if (this.customFeedRequestHeaders && Object.keys(this.customFeedRequestHeaders).length > 0) {
      return true;
    }
    if (this.shouldUseSignedUpdateRequestHeaders()) {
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

    if (this.customFeedRequiresAuth) await this.refreshPublicApiAuthIfNeeded();
    this.refreshCustomFeedRequestHeaders();
    this.customFeedPreflightAuthFailed = false;
    const channel = this.customFeedChannel || 'latest';
    const urls = this.buildGenericMetadataUrls(this.customFeedBaseUrl, channel);

    for (const url of urls) {
      const ok = await this.preflightMetadataUrl(url, this.customFeedRequestHeaders ?? undefined);
      if (ok) {
        return true;
      }
    }

    const error = this.customFeedPreflightAuthFailed
      ? new Error('Sign in is required before checking for secure desktop updates.')
      : new Error(
          `Update feed preflight failed: no valid metadata found under ${this.customFeedBaseUrl}`
        );
    this.emitUpdateError(error);
    return false;
  }

  private async preflightMetadataUrl(
    url: string,
    headers?: Record<string, string>
  ): Promise<boolean> {
    const headHeaders = this.resolveCustomFeedRequestHeaders(url, 'HEAD') ?? headers;
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        ...(headHeaders ? { headers: headHeaders } : {}),
      });
      if (!response.ok) {
        if (this.customFeedRequiresAuth && (response.status === 401 || response.status === 403)) {
          this.customFeedPreflightAuthFailed = true;
        }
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

    const getHeaders = this.resolveCustomFeedRequestHeaders(url, 'GET') ?? headers;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Range: `bytes=0-${Math.min(1024 * 16 - 1, MAX_UPDATE_METADATA_BYTES - 1)}`,
          ...(getHeaders ?? {}),
        },
      });
      if (!response.ok) {
        if (this.customFeedRequiresAuth && (response.status === 401 || response.status === 403)) {
          this.customFeedPreflightAuthFailed = true;
        }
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
    return Boolean(await this.findReadyMacUpdateBundle());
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

    if (this.publicGithubFeedActive && this.publicDownloadReceipt && this.isDownloadingUpdate) return;
    if (this.isChecking) {
      console.log('⏳ Already checking for updates...');
      return;
    }

    let publicMetadata: DesktopReleaseMetadata | null | undefined;
    if (this.publicGithubFeedActive) {
      try {
        publicMetadata = await this.fetchSecureReleaseMetadata();
        this.publicCheckReceipt = this.publicReleaseReceipt;
        // Continue polling while an update waits to install. Keep that staged
        // version intact unless the public receipt offers a newer version.
        if (this.updateDownloaded && this.availableVersion && publicMetadata &&
            this.compareVersions(this.resolveManagedUpdateVersion(publicMetadata), this.availableVersion) <= 0) return;
      } catch (error) {
        this.emitUpdateError(this.toError(error));
        return;
      }
    }

    if (this.isManagedSupervisedRuntimeUpdate()) {
      await this.performManagedUpdateCheck(publicMetadata);
      return;
    }

    if (this.customFeedActive) {
      if (!(await this.ensureCustomFeedAuthHeaders())) {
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

    this.emitUpdateError(
      new Error('Desktop update feed is unavailable.')
    );
  }

  public async downloadUpdate(options?: { isRetry?: boolean }): Promise<void> {
    if (this.publicGithubFeedActive && !options?.isRetry) {
      if (this.publicDownloadReceipt && this.isDownloadingUpdate) return;
      this.publicDownloadReceipt = null;
    }
    if (!this.autoUpdaterEnabled) {
      console.log('🔧 Auto-updater not enabled; skipping download.');
      return;
    }

    if (!options?.isRetry) {
      this.resetDownloadRetryState();
    }
    this.isDownloadingUpdate = true;

    if (this.isManagedSupervisedRuntimeUpdate()) {
      try {
        await this.downloadManagedStagedUpdate();
        if (this.autoInstallAfterDownload) {
          await this.tryAutomaticInstall();
        }
      } catch (error) {
        const normalizedError = error instanceof Error ? error : new Error(String(error));
        this.isDownloadingUpdate = false;
        this.emitUpdateError(normalizedError);
      }
      return;
    }

    this.logUpdaterCacheState();
    if (this.customFeedActive) {
      if (!(await this.ensureCustomFeedAuthHeaders())) {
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

    if (this.publicGithubFeedActive) {
      try { assertInspectedDesktopUpdate(this.availableUpdateInfo, this.publicAvailableReceipt); }
      catch (error) { this.emitUpdateError(this.toError(error)); return; }
    }
    this.configureWindowsDifferentialDownload();

    if (!this.shouldAllowAutoDownload()) {
      this.isDownloadingUpdate = false;
      await this.showManualDownloadDialog();
      return;
    }

    if (this.publicGithubFeedActive) {
      this.publicDownloadReceipt = this.publicAvailableReceipt;
      this.publicVerifiedDownload = null;
      autoUpdater.autoInstallOnAppQuit = false;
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

    if (this.publicGithubFeedActive && !this.isManagedSupervisedRuntimeUpdate()) {
      try {
        const verified = this.publicVerifiedDownload;
        if (!verified) throw new Error('Actual inspected update download is not ready.');
        this.verifyInspectedDesktopFile(verified.file, verified.receipt);
      } catch (error) { autoUpdater.autoInstallOnAppQuit = false; this.updateDownloaded = false; this.emitUpdateError(this.toError(error)); return false; }
    }
    if (this.isWindowsGenerationRuntimeUpdate() && !this.isManagedSupervisedRuntimeUpdate()) {
      this.emitUpdateError(new Error('Verified update is downloaded. This Windows guest generation requires activation by its native installation owner.'));
      return false;
    }

    if (this.isManagedSupervisedRuntimeUpdate()) {
      void this.promoteManagedStagedUpdate().catch(error => {
        this.emitUpdateError(error instanceof Error ? error : new Error(String(error)));
      });
      return true;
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
      await this.openSecureReleaseMetadataPage();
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
      const sizeLabel = this.formatBytes(this.availableUpdateSizeBytes);
      const macLimit =
        process.platform === 'darwin' && this.maxMacFullUpdateBytes < this.maxUpdateDownloadBytes
          ? this.maxMacFullUpdateBytes
          : null;
      const limitLabel = this.formatBytes(macLimit ?? this.maxUpdateDownloadBytes);
      const detail =
        this.availableUpdateSizeBytes && this.availableUpdateSizeBytes > 0
          ? `This update is ${sizeLabel}, which exceeds the in-app auto-download limit (${limitLabel}).\n\nPlease download the update from the secure public API release metadata.`
          : 'This update is too large to auto-download. Please download it from the secure public API release metadata.';

      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        const { response } = await dialog.showMessageBox(this.mainWindow, {
          type: 'warning',
          title: 'Manual Update Required',
          message: 'Manual download required for this update.',
          detail,
          buttons: ['Open Secure Download', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          await this.openSecureManualDownload();
        }
      } else {
        console.warn(`⚠️ [AutoUpdater] ${detail}`);
        await this.openSecureManualDownload();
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
    this.autoInstallAfterDownload = this.shouldAutoInstallAfterDownload(false);
    console.log(
      `🚀 [AutoUpdater] Fresh-open auto-update enabled; downloading v${this.availableUpdateInfo.version} (auto-install: ${this.autoInstallAfterDownload}).`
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

    if (!this.updateCheckTimer) {
      this.updateCheckTimer = setInterval(() => {
        if (this.isDownloadingUpdate) return;
        this.autoInstallAfterDownload=this.shouldAutoInstallAfterDownload(false,true);
        if(this.updateDownloaded){void this.tryAutomaticInstall().catch(error=>this.emitUpdateError(this.toError(error)));return;}
        void this.checkForUpdates().then(async () => {
          if (this.publicGithubFeedActive && this.availableUpdateInfo && !this.updateDownloaded && !this.isDownloadingUpdate && this.shouldAllowAutoDownload()) {
            this.autoInstallAfterDownload = this.shouldAutoInstallAfterDownload(false, true);
            await this.downloadUpdate();
          }
        }).catch(error => this.emitUpdateError(this.toError(error)));
      }, 5 * 60 * 1000);
      this.updateCheckTimer.unref?.();
    }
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

  private shouldAutoInstallAfterDownload(runningInDev: boolean, _periodic = false): boolean {
    if(runningInDev)return false;
    const raw=(process.env.AGLIT_AUTO_INSTALL_UPDATES||'').trim().toLowerCase();
    if(['0','false','no'].includes(raw))return false;
    if(this.isWindowsGenerationRuntimeUpdate()&&!this.isManagedSupervisedRuntimeUpdate())return false;
    return this.publicGithubFeedActive || this.isManagedSupervisedRuntimeUpdate() || ['1','true','yes'].includes(raw);
  }
}
