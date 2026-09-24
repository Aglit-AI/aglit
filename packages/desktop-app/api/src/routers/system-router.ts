import type { RuntimeApi } from '@aglit-ai/types';
import {
  AnywhereAccessSharePlatform,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ProviderModelSettings,
  RemoteClientSession,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
  StorageInterface,
  UpdateUserSettingsRequest,
} from '@aglit-ai/types';
import { execFileSync, execSync, spawnSync } from 'child_process';
import { BrowserWindow, shell } from 'electron';
import { Request, Response, Router } from 'express';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import stripJsonComments from 'strip-json-comments';
import { container } from 'tsyringe';
import { openNativeTerminalWindow } from '../utils/open-native-terminal';
import { PathManager } from '../utils/path-manager';
import { findClaudeCredentialsInKeychain } from '../utils/claude-keychain';
import { formatShellInvocation } from '../services/core/terminal/terminal-shell-command';
import {
  getManagedChromeExtensionPaths,
  getPreparedChromeExtensionPath,
  prepareManagedChromeExtensionUnpacked,
} from '../services/deploy/managed-chrome-extension';

import { normalizeProviderInput } from '@aglit-ai/types';
import { AgentLearningService } from '../services/agent/agent-learning-service';
import {
  ChromeExtensionService,
  isUsableLinuxChromeExecutable,
} from '../services/core/browser/chrome-extension-service';
import {
  SafariExtensionBridgeService,
  type SafariBridgeCommandType,
} from '../services/core/browser/safari-extension-bridge-service';
import { ComputerMetricsService } from '../services/core/computer-metrics-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { OAuthStorageHelper, UnifiedOAuthStorage } from '../services/core/oauth-storage-schema';
import {
  TerminalSecurityOptions,
  TerminalService,
} from '../services/core/terminal/terminal-automation-service';
import {
  getDeviceInfo,
  getManagedRemoteAccessDeviceOverrides,
  RateLimitError,
  RegistrationError,
  RemoteAccessService,
  TunnelError,
} from '../services/remote/remote-access-service';
import { buildPersistentPublisherSupervisorUrl } from '../services/remote/persistent-publisher-supervisor';
import { getLocalSdkAuthorizationHeaders } from '../services/sdk/local-sdk-authorization';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { SubscriptionProxyService } from '../services/subscription/subscription-proxy-service';
import { SystemSettings, SystemSettingsService } from '../services/system-settings-service';
import { resolveToolDirectory, touchToolIndexEntry } from '../services/tool/shared/tool-filesystem';
import {
  CARTESIA_DEFAULT_VOICE_ID,
  speak,
  transcribeWithCartesia,
} from '../services/voice/cartesia-speech-service';
import { UserInformationService } from '../services/user/user-information-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { RouteRegistry } from '../utils/route-registry';
import { createTypedHandler } from '../utils/typed-handler';
import { getRuntimeDrainStatus } from '../services/deploy/deployment-continuity';

type DeveloperAwareUserSettingsRequest = UpdateUserSettingsRequest & {
  developerModeEnabled?: boolean;
  isDemoComputer?: boolean;
  demoModeEnabled?: boolean;
};

export interface SystemRouterDependencies {
  storageManager: FileStorageManager;
}

interface GoogleTokenInfo {
  user_id: string;
  email: string;
  verified_email?: boolean;
  expires_in?: number;
}

interface AuthenticatedUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}

interface CurrentUserResult {
  user: AuthenticatedUser;
  accessToken: string;
}

const OAUTH_RESOLUTION_LOG_INTERVAL_MS = 60 * 1000;
let lastOAuthResolutionUser: string | null = null;
let lastOAuthResolutionEmail: string | null = null;
let lastOAuthResolutionLoggedAt = 0;
const CHROME_EXTENSION_NAME = 'Aglit AI';
const CHROME_EXTENSION_FOLDER_NAME = 'chrome-extension';
const CHROME_APP_PATH = '/Applications/Google Chrome.app';
const NATIVE_HOST_NAMES = {
  legacy: 'com.aglit.ai.chrome_bridge',
  dev: 'com.aglit.ai.chrome_bridge.dev',
  prod: 'com.aglit.ai.chrome_bridge.prod',
} as const;
const LINUX_CHROME_EXECUTABLE_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/snap/bin/chromium',
  '/var/lib/snapd/snap/bin/chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
] as const;
const LINUX_CHROMIUM_SNAP_COMMON_ROOT = path.join(os.homedir(), 'snap', 'chromium', 'common');
const CHROME_EXTENSION_TARGET_PATH = path.join(
  PathManager.getUserDataPath(),
  CHROME_EXTENSION_FOLDER_NAME
);
const CHROME_EXTENSION_DOWNLOAD_PRIMARY_PATH = path.join(
  os.homedir(),
  'Downloads',
  'aglit-ai-chrome-extension'
);
const CHROME_EXTENSION_DOWNLOAD_LEGACY_PATH = path.join(
  os.homedir(),
  'Downloads',
  'aglit-chrome-extension'
);
const ANYWHERE_ACCESS_ENTITLEMENT_REQUIRED_ERROR = 'ANYWHERE_ACCESS_ENTITLEMENT_REQUIRED';
const ANYWHERE_ACCESS_SHARE_UNLOCK_ALREADY_CLAIMED_ERROR =
  'ANYWHERE_ACCESS_SHARE_UNLOCK_ALREADY_CLAIMED';
const ANYWHERE_ACCESS_SHARE_PLATFORMS: readonly AnywhereAccessSharePlatform[] = [
  'facebook',
  'messages',
  'tiktok',
  'instagram',
  'share_link',
];
const ANYWHERE_ACCESS_SHARE_INTENT_MIN_WAIT_MS = 7_000;
const ANYWHERE_ACCESS_SHARE_INTENT_MAX_AGE_MS = 30 * 60 * 1000;
const isAnywhereAccessSharePlatform = (value: unknown): value is AnywhereAccessSharePlatform =>
  typeof value === 'string' &&
  (ANYWHERE_ACCESS_SHARE_PLATFORMS as readonly string[]).includes(value);

const logResolvedOAuthUser = (userId: string, email?: string | null) => {
  const now = Date.now();
  const sameUser =
    lastOAuthResolutionUser === userId && (lastOAuthResolutionEmail ?? null) === (email ?? null);
  if (sameUser && now - lastOAuthResolutionLoggedAt < OAUTH_RESOLUTION_LOG_INTERVAL_MS) {
    return;
  }
  console.log(
    `🔐 [SystemSettings] Resolved OAuth user for anywhere access state: ${userId}${
      email ? ` (${email})` : ''
    }`
  );
  lastOAuthResolutionUser = userId;
  lastOAuthResolutionEmail = email ?? null;
  lastOAuthResolutionLoggedAt = now;
};

const getChromeExtensionPathCandidates = (): string[] => {
  const installRoot = PathManager.getAppInstallationPath();
  const canonicalMacAppExtension =
    process.platform === 'darwin'
      ? path.join(
          '/Applications',
          'Aglit AI.app',
          'Contents',
          'Resources',
          CHROME_EXTENSION_FOLDER_NAME
        )
      : null;
  const extensionFolder = path.join(installRoot, 'packages', CHROME_EXTENSION_FOLDER_NAME);
  const extensionDesktopFolder = path.join(
    installRoot,
    'packages',
    'desktop-app',
    CHROME_EXTENSION_FOLDER_NAME
  );
  const extensionResourcesFolder =
    process.platform === 'win32'
      ? path.join(installRoot, 'resources', CHROME_EXTENSION_FOLDER_NAME)
      : null;
  const workspaceRoot = PathManager.findWorkspaceRoot();
  const workspaceCandidates = workspaceRoot
    ? [path.join(workspaceRoot, 'packages', CHROME_EXTENSION_FOLDER_NAME)]
    : [];
  const windowsCandidates = [
    extensionFolder,
    extensionDesktopFolder,
    extensionResourcesFolder,
  ].filter((candidate): candidate is string => Boolean(candidate));

  return [
    ...(typeof process.resourcesPath === 'string'
      ? [path.join(process.resourcesPath, CHROME_EXTENSION_FOLDER_NAME)]
      : []),
    ...(process.platform === 'win32' ? windowsCandidates : []),
    ...(canonicalMacAppExtension ? [canonicalMacAppExtension] : []),
    path.join(installRoot, 'Contents', 'Resources', CHROME_EXTENSION_FOLDER_NAME),
    ...PathManager.getBundledResourceCandidates(CHROME_EXTENSION_FOLDER_NAME),
    extensionFolder,
    extensionDesktopFolder,
    path.join(installRoot, CHROME_EXTENSION_FOLDER_NAME),
    ...workspaceCandidates,
  ];
};

const resolveChromeExecutablePath = (): string | null => {
  if (process.platform === 'linux') {
    return (
      LINUX_CHROME_EXECUTABLE_CANDIDATES.find(candidate =>
        isUsableLinuxChromeExecutable(candidate)
      ) ?? null
    );
  }

  if (process.platform !== 'win32') {
    return null;
  }

  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA;

  const candidates = [
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
  ].filter(Boolean) as string[];

  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
};

const openChromeExtensionsPage = (urlOverride?: string) => {
  const targetUrl = urlOverride || 'chrome://extensions/';
  if (process.platform === 'linux') {
    const chromePath = resolveChromeExecutablePath();
    if (!chromePath) {
      throw new Error('Chrome or Chromium is not installed');
    }
    const proc = spawnSync(
      chromePath,
      ['--profile-directory=Default', '--no-first-run', '--no-default-browser-check', targetUrl],
      {
        timeout: 10000,
        stdio: 'ignore',
      }
    );
    if (proc.error) {
      throw proc.error;
    }
    return;
  }

  if (process.platform === 'win32') {
    const chromePath = resolveChromeExecutablePath();
    if (chromePath) {
      execFileSync(
        chromePath,
        [
          '--profile-directory=Default',
          '--no-first-run',
          '--no-default-browser-check',
          '--new-tab',
          targetUrl,
        ],
        {
          timeout: 10000,
          windowsHide: true,
        }
      );
      return;
    }
    execSync(`cmd /c start "" "${targetUrl}"`, { timeout: 10000, windowsHide: true });
    return;
  }

  execSync(`open -a "Google Chrome" "${targetUrl}"`, { timeout: 10000 });
};

const resolveChromeExtensionPath = (): string | null => {
  for (const candidate of getChromeExtensionPathCandidates()) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
};

const readExtensionVersion = (extensionPath: string): string | null => {
  try {
    const manifestPath = path.join(extensionPath, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return null;
    }
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as { version?: string };
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
};

const computeExtensionBundleSignature = (extensionPath: string): string | null => {
  try {
    if (!fs.existsSync(extensionPath)) {
      return null;
    }
    const hash = crypto.createHash('sha1');
    const visit = (dir: string, relBase: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const absPath = path.join(dir, entry.name);
        const relPath = path.join(relBase, entry.name);
        if (entry.isDirectory()) {
          visit(absPath, relPath);
          continue;
        }
        if (!entry.isFile()) continue;
        const stat = fs.statSync(absPath);
        hash.update(relPath);
        hash.update(String(stat.size));
        hash.update(String(stat.mtimeMs));
      }
    };
    visit(extensionPath, '');
    return hash.digest('hex');
  } catch {
    return null;
  }
};

const coerceDevBundleVersion = (sourceVersion: string | null, signature: string | null): string => {
  const fallback = sourceVersion || '0.0.0';
  const baseParts = fallback
    .split('.')
    .map(part => parseInt(part, 10))
    .filter(n => !Number.isNaN(n));
  const major = baseParts[0] ?? 0;
  const minor = baseParts[1] ?? 0;
  const patch = baseParts[2] ?? 0;
  const build =
    typeof signature === 'string' && signature.length >= 8
      ? parseInt(signature.slice(0, 8), 16) % 65536
      : 0;
  return `${major}.${minor}.${patch}.${build}`;
};

const writeExtensionVersion = (extensionPath: string, version: string): void => {
  const manifestPath = path.join(extensionPath, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return;
  }
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw) as Record<string, unknown>;
  manifest.version = version;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
};

const ensureChromeExtensionBundle = (): {
  success: boolean;
  updated: boolean;
  path?: string;
  error?: string;
} => {
  const sourcePath = resolveChromeExtensionPath();
  if (!sourcePath) {
    return { success: false, updated: false };
  }

  try {
    const managed =
      process.env.AGLIT_MANAGED_DEVICE === '1' ||
      process.env.AGLIT_MANAGED_DEVICE_ID ||
      process.env.AGLIT_MANAGED_CHROME_EXTENSION_ID;
    if (
      managed &&
      fs.existsSync(getManagedChromeExtensionPaths(PathManager.getUserDataPath()).metadata)
    ) {
      return prepareManagedChromeExtensionUnpacked({
        sourceDirectory: sourcePath,
        userDataPath: PathManager.getUserDataPath(),
      });
    }
    const sourceVersion = readExtensionVersion(sourcePath);
    const targetVersion = readExtensionVersion(CHROME_EXTENSION_TARGET_PATH);
    const sourceSignature = computeExtensionBundleSignature(sourcePath);
    const expectedVersion =
      process.env.NODE_ENV !== 'production'
        ? coerceDevBundleVersion(sourceVersion, sourceSignature)
        : sourceVersion;
    const signaturePath = path.join(CHROME_EXTENSION_TARGET_PATH, '.bundle-signature');
    const targetSignature = fs.existsSync(signaturePath)
      ? fs.readFileSync(signaturePath, 'utf8').trim()
      : null;
    const shouldCopy =
      !fs.existsSync(CHROME_EXTENSION_TARGET_PATH) ||
      expectedVersion !== targetVersion ||
      Boolean(sourceSignature && sourceSignature !== targetSignature);

    if (shouldCopy) {
      fs.rmSync(CHROME_EXTENSION_TARGET_PATH, { recursive: true, force: true });
      fs.mkdirSync(CHROME_EXTENSION_TARGET_PATH, { recursive: true });
      fs.cpSync(sourcePath, CHROME_EXTENSION_TARGET_PATH, { recursive: true });
      if (process.env.NODE_ENV !== 'production') {
        writeExtensionVersion(CHROME_EXTENSION_TARGET_PATH, expectedVersion!);
      }
      if (sourceSignature) {
        fs.writeFileSync(signaturePath, sourceSignature, 'utf8');
      }
    }

    // An unpacked extension may belong to the production runtime. Persist that
    // explicit backend choice instead of inferring it from Chrome store metadata.
    const nativeHostProfile = PathManager.getUserDataPath()
      .replace(/\\/g, '/')
      .toLowerCase()
      .includes('aglit ai (dev)')
      ? 'dev'
      : 'prod';
    const profilePath = path.join(CHROME_EXTENSION_TARGET_PATH, 'native-host-profile.js');
    const profileScript = `globalThis.AGLIT_NATIVE_HOST_PROFILE = ${JSON.stringify(nativeHostProfile)};\n`;
    const profileChanged =
      !fs.existsSync(profilePath) || fs.readFileSync(profilePath, 'utf8') !== profileScript;
    if (profileChanged) {
      fs.writeFileSync(profilePath, profileScript, 'utf8');
    }
    return {
      success: true,
      updated: shouldCopy || profileChanged,
      path: CHROME_EXTENSION_TARGET_PATH,
    };
  } catch (error) {
    console.warn('⚠️ [SystemRouter] Failed to prepare Chrome extension bundle:', error);
    return {
      success: false,
      updated: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const deployChromeExtensionBundleToDownloads = (): {
  success: boolean;
  path?: string;
  version?: string;
  error?: string;
} => {
  const result = ensureChromeExtensionBundle();
  if (!result.success || !result.path) {
    return { success: false, error: 'Extension bundle not found' };
  }

  try {
    const version = readExtensionVersion(result.path);
    const deployTargets = [
      CHROME_EXTENSION_DOWNLOAD_PRIMARY_PATH,
      CHROME_EXTENSION_DOWNLOAD_LEGACY_PATH,
    ];
    if (version) {
      deployTargets.push(
        path.join(os.homedir(), 'Downloads', `aglit-ai-chrome-extension-${version}`)
      );
      deployTargets.push(path.join(os.homedir(), 'Downloads', `aglit-chrome-extension-${version}`));
    }

    for (const target of deployTargets) {
      fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(result.path, target, { recursive: true });
    }

    return {
      success: true,
      path: CHROME_EXTENSION_DOWNLOAD_PRIMARY_PATH,
      ...(version ? { version } : {}),
    };
  } catch (error) {
    console.warn('⚠️ [SystemRouter] Failed to deploy Chrome extension bundle to Downloads:', error);
    return { success: false, error: 'Failed to copy extension bundle' };
  }
};

const getChromePreferenceRoots = (): string[] => {
  if (process.platform === 'darwin') {
    const base = path.join(os.homedir(), 'Library', 'Application Support');
    return [
      path.join(base, 'Google', 'Chrome'),
      path.join(base, 'Google', 'Chrome Beta'),
      path.join(base, 'Google', 'Chrome Canary'),
      path.join(base, 'Chromium'),
    ].filter(candidate => fs.existsSync(candidate));
  }

  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return [
      path.join(base, 'Google', 'Chrome', 'User Data'),
      path.join(base, 'Google', 'Chrome Beta', 'User Data'),
      path.join(base, 'Google', 'Chrome SxS', 'User Data'),
      path.join(base, 'Chromium', 'User Data'),
    ].filter(candidate => fs.existsSync(candidate));
  }

  const base = path.join(os.homedir(), '.config');
  return [
    path.join(base, 'google-chrome'),
    path.join(base, 'google-chrome-beta'),
    path.join(base, 'google-chrome-unstable'),
    path.join(base, 'chromium'),
  ].filter(candidate => fs.existsSync(candidate));
};

const getChromePreferencesPaths = (): Array<{ profile: string; path: string }> => {
  const roots = getChromePreferenceRoots();
  if (roots.length === 0) {
    return [];
  }

  const profileEntries: Array<{ profile: string; path: string }> = [];
  for (const basePath of roots) {
    try {
      if (!fs.existsSync(basePath)) {
        continue;
      }
      const entries = fs.readdirSync(basePath, { withFileTypes: true });
      const profileDirs = entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .filter(name => name === 'Default' || name.startsWith('Profile '));

      for (const profile of profileDirs) {
        profileEntries.push({ profile, path: path.join(basePath, profile, 'Preferences') });
        profileEntries.push({
          profile,
          path: path.join(basePath, profile, 'Secure Preferences'),
        });
      }
    } catch {
      // Ignore parse errors for locked/partial profile directories.
    }
  }

  return profileEntries;
};

const findExtensionInPreferences = (
  preferences: Record<string, any>
): {
  id: string;
  enabled: boolean;
  path?: string;
  fromWebstore?: boolean;
  location?: number;
} | null => {
  const settings = preferences?.extensions?.settings;
  if (!settings || typeof settings !== 'object') {
    return null;
  }
  const matches: Array<{
    id: string;
    enabled: boolean;
    path?: string;
    fromWebstore?: boolean;
    location?: number;
  }> = [];

  for (const [extensionId, extensionData] of Object.entries(settings)) {
    if (!extensionData || typeof extensionData !== 'object') {
      continue;
    }
    const extensionRecord = extensionData as Record<string, any>;
    const manifestName = extensionRecord.manifest?.name;
    const extensionPath = extensionRecord.path;
    const isNameMatch = typeof manifestName === 'string' && manifestName === CHROME_EXTENSION_NAME;
    const isPathMatch =
      typeof extensionPath === 'string' && extensionPath.includes(CHROME_EXTENSION_FOLDER_NAME);

    if (!isNameMatch && !isPathMatch) {
      continue;
    }

    const state = extensionRecord.state;
    const enabledField = extensionRecord.enabled;
    const disableReasons = Array.isArray(extensionRecord.disable_reasons)
      ? extensionRecord.disable_reasons
      : [];
    let enabled: boolean;
    if (typeof state === 'number') {
      enabled = state === 1;
    } else if (typeof enabledField === 'boolean') {
      enabled = enabledField;
    } else if (disableReasons.length > 0) {
      enabled = false;
    } else {
      enabled = true;
    }
    matches.push({
      id: extensionId,
      enabled,
      path: typeof extensionPath === 'string' ? extensionPath : undefined,
      fromWebstore: extensionRecord.from_webstore === true,
      location: typeof extensionRecord.location === 'number' ? extensionRecord.location : undefined,
    });
  }

  if (matches.length === 0) {
    return null;
  }

  const webstoreEnabled = matches.find(match => match.fromWebstore && match.enabled);
  if (webstoreEnabled) {
    return webstoreEnabled;
  }
  const enabledMatch = matches.find(match => match.enabled);
  if (enabledMatch) {
    return enabledMatch;
  }
  const webstoreMatch = matches.find(match => match.fromWebstore);
  if (webstoreMatch) {
    return webstoreMatch;
  }
  return matches[0];
};

type ChromeExtensionMatch = {
  id: string;
  enabled: boolean;
  path?: string;
  profile?: string;
  source?: string;
  fromWebstore?: boolean;
  location?: number;
};

const findExtensionInChromeProfiles = (): ChromeExtensionMatch | null => {
  let fallback: ChromeExtensionMatch | null = null;
  let webstoreMatch: ChromeExtensionMatch | null = null;
  let enabledMatch: ChromeExtensionMatch | null = null;

  for (const entry of getChromePreferencesPaths()) {
    try {
      if (!fs.existsSync(entry.path)) {
        continue;
      }
      const raw = fs.readFileSync(entry.path, 'utf8');
      const preferences = JSON.parse(raw) as Record<string, any>;
      const match = findExtensionInPreferences(preferences);
      if (match) {
        const record = {
          ...match,
          profile: entry.profile,
          source: entry.path,
        };
        if (record.fromWebstore && record.enabled) {
          return record;
        }
        if (record.fromWebstore && !webstoreMatch) {
          webstoreMatch = record;
        }
        if (record.enabled && !enabledMatch) {
          enabledMatch = record;
        }
        if (!fallback) {
          fallback = record;
        }
      }
    } catch {
      // Ignore parse errors for locked/partial preference files.
    }
  }
  return webstoreMatch || enabledMatch || fallback;
};

export function createSystemRouter(
  deps?: SystemRouterDependencies,
  config?: BaseRouterConfig
): Router {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'system',
  });
  const routeRegistry = RouteRegistry.getInstance();
  const computerMetricsService = container.resolve(ComputerMetricsService);

  const router = Router();

  const mapProviderForCompatibility = (
    value: string | null | undefined
  ): 'anthropic' | 'openai' | 'google' | undefined => {
    if (!value) {
      return undefined;
    }
    const lower = value.trim().toLowerCase();
    if (['claude', 'anthropic'].includes(lower)) {
      return 'anthropic';
    }
    if (['codex', 'openai'].includes(lower)) {
      return 'openai';
    }
    if (lower === 'gemini') {
      return 'google';
    }
    return undefined;
  };

  const resolveTerminalService = (): TerminalService => {
    try {
      if (container.isRegistered('TerminalService')) {
        return container.resolve<TerminalService>('TerminalService');
      }
    } catch (error) {
      console.warn('[SystemRouter] Failed string-key terminal service resolve:', error);
    }
    return container.resolve(TerminalService);
  };

  const resolveAnywhereAccessSession = async (): Promise<{
    userId: string;
    email: string;
    accessToken: string | null;
  }> => {
    const storageManager =
      deps?.storageManager || container.resolve<FileStorageManager>('FileStorageManager');
    const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
      OAuthStorageHelper.STORAGE_KEY,
      'sessions'
    );

    if (
      !unifiedStorage ||
      !unifiedStorage.userSessions ||
      Object.keys(unifiedStorage.userSessions).length === 0
    ) {
      throw new Error('AUTHENTICATION_REQUIRED');
    }

    const mostRecentSession = OAuthStorageHelper.getMostRecentSession(unifiedStorage);
    if (!mostRecentSession || !mostRecentSession.user?.id) {
      throw new Error('AUTHENTICATION_REQUIRED');
    }

    return {
      userId: mostRecentSession.user.id,
      email: mostRecentSession.user.email ?? '',
      accessToken:
        typeof mostRecentSession.tokens?.accessToken === 'string'
          ? mostRecentSession.tokens.accessToken
          : null,
    };
  };

  const resolveAnywhereAccessEntitlement = async (
    userId: string,
    accessToken: string | null
  ): Promise<{
    eligible: boolean;
    hasPaidPlan: boolean;
    hasActiveShareUnlock: boolean;
    canClaimShareUnlock: boolean;
    shareUnlockExpiresAt: number | null;
    shareUnlockClaimedAt: number | null;
    shareUnlockPlatform: AnywhereAccessSharePlatform | null;
  }> => {
    const userService = container.resolve(UserInformationService);
    const userResponse = await userService.getUser(userId).catch(() => null);
    const user = userResponse?.user ?? null;
    const nowMs = Date.now();

    const localPaidPlan = userService.hasPaidPlan(user, nowMs);
    let hasPaidPlan = localPaidPlan;

    if (accessToken) {
      try {
        const subscriptionService = container.resolve(SubscriptionProxyService);
        const remotePaidPlan = await subscriptionService.checkUserHasPaidPlan(accessToken);
        hasPaidPlan = remotePaidPlan || localPaidPlan;
      } catch (error) {
        console.warn(
          '⚠️ [SystemSettings] Failed to resolve paid plan from subscription service:',
          error instanceof Error ? error.message : error
        );
      }
    }

    const hasActiveShareUnlock = userService.hasActiveAnywhereAccessShareUnlock(user, nowMs);
    const shareUnlockClaimedAt =
      typeof user?.anywhereAccessShareUnlockClaimedAt === 'number'
        ? user.anywhereAccessShareUnlockClaimedAt
        : null;
    const shareUnlockExpiresAt =
      typeof user?.anywhereAccessShareUnlockExpiresAt === 'number'
        ? user.anywhereAccessShareUnlockExpiresAt
        : null;
    const shareUnlockPlatform = isAnywhereAccessSharePlatform(
      user?.anywhereAccessShareUnlockPlatform
    )
      ? user.anywhereAccessShareUnlockPlatform
      : null;

    return {
      eligible: hasPaidPlan || hasActiveShareUnlock,
      hasPaidPlan,
      hasActiveShareUnlock,
      canClaimShareUnlock: !hasPaidPlan && !hasActiveShareUnlock && shareUnlockClaimedAt === null,
      shareUnlockExpiresAt,
      shareUnlockClaimedAt,
      shareUnlockPlatform,
    };
  };

  const applyAnywhereAccessSetting = async (
    userId: string,
    enableAnywhereAccess: boolean,
    requireTwoFactor: boolean | undefined
  ): Promise<{ publicUrl?: string; requireTwoFactor: boolean }> => {
    const systemSettingsService = container.resolve(SystemSettingsService);
    await systemSettingsService.updateSettings({
      enableAnywhereAccess,
      ...(requireTwoFactor !== undefined
        ? { requireAnywhereAccessTwoFactor: requireTwoFactor }
        : {}),
    });

    const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
    const updateResult = await remoteAccessService.updateUserRemoteAccessSetting(
      userId,
      enableAnywhereAccess
    );

    try {
      const remoteSessionService = container.resolve(RemoteSessionService);
      remoteSessionService.publishSummaryUpdate();
    } catch (notifyError) {
      console.warn(
        '⚠️ [SystemSettings] Unable to publish remote session update:',
        notifyError instanceof Error ? notifyError.message : notifyError
      );
    }

    return {
      publicUrl:
        typeof updateResult.publicUrl === 'string' && updateResult.publicUrl.length > 0
          ? updateResult.publicUrl
          : undefined,
      requireTwoFactor: await systemSettingsService.isAnywhereAccessTwoFactorRequired(),
    };
  };

  // Helper function to get current authenticated user from Google OAuth

  const readFileForKeywords = (filePath: string, keywords: string[]): boolean => {
    try {
      const stats = fs.statSync(filePath);
      if (!stats.isFile() || stats.size === 0) {
        return false;
      }

      // Limit how much we read to avoid large files
      if (stats.size > 2 * 1024 * 1024) {
        const fd = fs.openSync(filePath, 'r');
        try {
          const buffer = Buffer.alloc(4096);
          const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
          const preview = buffer.toString('utf8', 0, bytes);
          return keywords.some(keyword => preview.includes(keyword));
        } finally {
          fs.closeSync(fd);
        }
      }

      const content = fs.readFileSync(filePath, 'utf-8');
      return keywords.some(keyword => content.includes(keyword));
    } catch (error) {
      return false;
    }
  };

  const collectFilesWithKeywords = (
    candidatePath: string,
    keywords: string[],
    fileNamePattern: RegExp,
    maxDepth = 2
  ): string[] => {
    const matches: string[] = [];

    let stats: fs.Stats;
    try {
      stats = fs.statSync(candidatePath);
    } catch (error) {
      return matches;
    }

    if (stats.isFile()) {
      const base = path.basename(candidatePath);
      if (fileNamePattern.test(base) && readFileForKeywords(candidatePath, keywords)) {
        matches.push(candidatePath);
      }
      return matches;
    }

    if (!stats.isDirectory()) {
      return matches;
    }

    const stack: Array<{ dir: string; depth: number }> = [{ dir: candidatePath, depth: 0 }];
    const visited = new Set<string>();

    while (stack.length > 0) {
      const { dir, depth } = stack.pop()!;
      if (visited.has(dir)) {
        continue;
      }
      visited.add(dir);

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        continue;
      }

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < maxDepth) {
            stack.push({ dir: fullPath, depth: depth + 1 });
          }
        } else if (entry.isFile()) {
          if (fileNamePattern.test(entry.name) && readFileForKeywords(fullPath, keywords)) {
            matches.push(fullPath);
          }
        }
      }
    }

    return matches;
  };

  const determineCodexLoginStatus = (): { loggedIn: boolean; evidencePaths: string[] } => {
    const homeDir = os.homedir();
    const codexHomeDir = PathManager.getCodexHomeDir();
    const codexConfigDir = PathManager.getCodexConfigDir();
    const codexXdgConfigDir = PathManager.getCodexXdgConfigDir();
    const platformCodexStateDirs: string[] = [];
    if (process.platform === 'darwin') {
      platformCodexStateDirs.push(path.join(homeDir, 'Library', 'Application Support', 'codex'));
    } else if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
      platformCodexStateDirs.push(path.join(appData, 'codex'));
    } else if (process.platform === 'linux') {
      platformCodexStateDirs.push(path.join(homeDir, '.local', 'share', 'codex'));
    }
    const keywords = [
      'refresh_token',
      'access_token',
      'session_token',
      'id_token',
      'auth_method',
      'auth_mode',
      'authmode',
      'chatgpt',
      'openai_api_key',
      'openaiapikey',
    ];
    const pattern = /(auth|token|session|config)\.(json|toml)$/i;
    const candidates = Array.from(
      new Set([
        path.join(codexHomeDir, '.codex'),
        path.join(codexHomeDir, '.codex', 'auth'),
        path.join(codexHomeDir, '.codex', 'config.toml'),
        path.join(codexHomeDir, '.config', 'codex'),
        codexConfigDir,
        codexXdgConfigDir,
        path.join(homeDir, '.codex'),
        path.join(homeDir, '.codex', 'auth'),
        path.join(homeDir, '.codex', 'config.toml'),
        path.join(homeDir, '.config', 'codex'),
        ...platformCodexStateDirs,
      ])
    );

    const matches = new Set<string>();

    const explicitAuthFiles = Array.from(
      new Set([
        path.join(codexConfigDir, 'auth.json'),
        path.join(codexHomeDir, '.codex', 'auth.json'),
        path.join(codexXdgConfigDir, 'auth.json'),
        path.join(homeDir, '.codex', 'auth.json'),
        path.join(homeDir, '.config', 'codex', 'auth.json'),
        ...platformCodexStateDirs.map(dir => path.join(dir, 'auth.json')),
      ])
    );

    const hasCodexAuthData = (candidatePath: string): boolean => {
      try {
        const raw = fs.readFileSync(candidatePath, 'utf8');
        if (!raw || raw.trim().length === 0) {
          return false;
        }
        const parsed = JSON.parse(raw);
        const nestedTokens = parsed?.tokens;
        const parsedAuth = parsed?.auth;
        const tokenLike =
          parsed?.refresh_token ||
          parsed?.access_token ||
          parsed?.session_token ||
          parsed?.refreshToken ||
          parsed?.accessToken ||
          parsed?.sessionToken ||
          parsed?.id_token ||
          parsed?.idToken ||
          nestedTokens?.refresh_token ||
          nestedTokens?.access_token ||
          nestedTokens?.id_token ||
          nestedTokens?.refreshToken ||
          nestedTokens?.accessToken ||
          nestedTokens?.idToken ||
          parsedAuth?.refresh_token ||
          parsedAuth?.access_token ||
          parsedAuth?.id_token ||
          parsedAuth?.refreshToken ||
          parsedAuth?.accessToken ||
          parsedAuth?.idToken;
        const authMode =
          (typeof parsed?.auth_mode === 'string' && parsed.auth_mode.trim().length > 0) ||
          (typeof parsed?.authMode === 'string' && parsed.authMode.trim().length > 0) ||
          (typeof parsed?.auth_method === 'string' && parsed.auth_method.trim().length > 0);
        const apiKey =
          (typeof parsed?.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim().length > 0) ||
          (typeof parsed?.openai_api_key === 'string' && parsed.openai_api_key.trim().length > 0) ||
          (typeof parsed?.openaiApiKey === 'string' && parsed.openaiApiKey.trim().length > 0);
        return Boolean(tokenLike || authMode || apiKey);
      } catch {
        try {
          const fallbackRaw = fs.readFileSync(candidatePath, 'utf8');
          return /refresh_token|access_token|session_token|id_token|auth[_-]?mode|auth[_-]?method|openai[_-]?api[_-]?key|chatgpt/i.test(
            fallbackRaw
          );
        } catch {
          return false;
        }
      }
    };

    for (const authFile of explicitAuthFiles) {
      if (!fs.existsSync(authFile)) {
        continue;
      }
      if (hasCodexAuthData(authFile)) {
        matches.add(authFile);
      }
    }

    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) {
        continue;
      }

      collectFilesWithKeywords(candidate, keywords, pattern).forEach(filePath =>
        matches.add(filePath)
      );
    }

    return {
      loggedIn: matches.size > 0,
      evidencePaths: Array.from(matches),
    };
  };

  const determineClaudeCodeLoginStatus = (): { loggedIn: boolean; evidencePaths: string[] } => {
    const homeDir = os.homedir();
    const evidencePaths: string[] = [];
    const claudeConfigDir = PathManager.getClaudeConfigDir();

    if (process.env.ANTHROPIC_API_KEY) {
      evidencePaths.push('Environment variable: ANTHROPIC_API_KEY');
      return {
        loggedIn: true,
        evidencePaths,
      };
    }

    const hasClaudeOauthPayload = (payload: any): boolean => {
      if (!payload || typeof payload !== 'object') {
        return false;
      }
      return Boolean(
        payload.accessToken ||
        payload.refreshToken ||
        payload.access_token ||
        payload.refresh_token ||
        payload.id_token ||
        payload.idToken
      );
    };

    const hasClaudeAuthData = (candidatePath: string): boolean => {
      try {
        const content = fs.readFileSync(candidatePath, 'utf8');
        const config = JSON.parse(content);
        if (hasClaudeOauthPayload(config?.claudeAiOauth)) {
          return true;
        }
        if (hasClaudeOauthPayload(config?.oauth) || hasClaudeOauthPayload(config?.auth)) {
          return true;
        }
        if (hasClaudeOauthPayload(config)) {
          return true;
        }
      } catch (error) {
        console.warn(`⚠️ [System] Failed to parse ${candidatePath}:`, error);
      }
      return false;
    };

    const claudeCredentialCandidates = [
      path.join(claudeConfigDir, '.credentials.json'),
      path.join(homeDir, '.claude', '.credentials.json'),
    ];
    for (const candidate of claudeCredentialCandidates) {
      if (fs.existsSync(candidate) && hasClaudeAuthData(candidate)) {
        evidencePaths.push(candidate);
      }
    }

    const claudeConfigCandidates = [
      path.join(claudeConfigDir, '.claude.json'),
      path.join(homeDir, '.claude.json'),
      path.join(homeDir, '.claude', '.claude.json'),
    ];
    for (const candidate of claudeConfigCandidates) {
      if (fs.existsSync(candidate) && hasClaudeAuthData(candidate)) {
        evidencePaths.push(candidate);
      }
    }

    if (process.platform === 'darwin' && evidencePaths.length === 0) {
      try {
        // Use both service name (-s) and account name (-a) for exact matching
        const username = os.userInfo().username;
        const keychainMatch = findClaudeCredentialsInKeychain({
          username,
          configDir: claudeConfigDir,
        });

        if (keychainMatch?.credentialsJson) {
          evidencePaths.push(`macOS Keychain: ${keychainMatch.serviceName}`);
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown keychain lookup failure';
        const normalizedMessage = errorMessage.toLowerCase();
        const notFound =
          normalizedMessage.includes('could not be found') ||
          normalizedMessage.includes('item not found') ||
          normalizedMessage.includes('the specified item could not be found');
        if (!notFound) {
          console.warn(
            `⚠️ [System] macOS Keychain lookup for Claude credentials failed: ${errorMessage}`
          );
        }
      }
    }

    return {
      loggedIn: evidencePaths.length > 0,
      evidencePaths,
    };
  };

  const ensureGeminiSettings = (configDir: string): void => {
    try {
      const settingsPath = path.join(configDir, 'settings.json');
      let settings: Record<string, any> = {};
      if (fs.existsSync(settingsPath)) {
        settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      }
      const selectedType = settings?.security?.auth?.selectedType;
      if (!selectedType) {
        settings.security = {
          ...(settings.security ?? {}),
          auth: {
            ...(settings.security?.auth ?? {}),
            selectedType: 'oauth-personal',
          },
        };
        fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
      }
    } catch (error) {
      console.warn('⚠️ [System] Failed to ensure Gemini settings.json auth:', error);
    }
  };

  const ensureGeminiCredentials = (
    geminiConfigDir: string
  ): { hasCredentials: boolean; evidencePaths: string[] } => {
    const evidencePaths: string[] = [];
    const oauthPath = path.join(geminiConfigDir, 'oauth_creds.json');

    if (fs.existsSync(oauthPath)) {
      try {
        const raw = fs.readFileSync(oauthPath, 'utf8');
        const parsed = raw ? JSON.parse(raw) : null;
        const tokenLike =
          (parsed as any)?.refresh_token ||
          (parsed as any)?.access_token ||
          (parsed as any)?.token ||
          (parsed as any)?.id_token;
        if (tokenLike) {
          ensureGeminiSettings(geminiConfigDir);
          evidencePaths.push(`oauth_creds.json in ${geminiConfigDir}`);
          return { hasCredentials: true, evidencePaths };
        }
      } catch (error) {
        console.warn(
          '⚠️ [System] Failed to parse Gemini oauth_creds.json during login check:',
          error
        );
      }
    }

    return { hasCredentials: false, evidencePaths };
  };

  const determineGeminiLoginStatus = (): { loggedIn: boolean; evidencePaths: string[] } => {
    const evidencePaths: string[] = [];

    const geminiConfigDir = PathManager.getGeminiConfigDir();
    const result = ensureGeminiCredentials(geminiConfigDir);
    evidencePaths.push(...result.evidencePaths);

    return {
      loggedIn: result.hasCredentials,
      evidencePaths,
    };
  };

  const determineQwenLoginStatus = (): { loggedIn: boolean; evidencePaths: string[] } => {
    const authEvidencePaths: string[] = [];
    const runtimeHints: string[] = [];
    const qwenHomeDir = PathManager.getQwenHomeDir();
    const qwenConfigDir = PathManager.getQwenConfigDir();

    // Check for environment variable
    if (process.env.QWEN_API_KEY) {
      authEvidencePaths.push('Environment variable: QWEN_API_KEY');
      return {
        loggedIn: true,
        evidencePaths: authEvidencePaths,
      };
    }

    try {
      const qwenCliPath = PathManager.getQwenCliPath();
      runtimeHints.push(`CLI executable: ${qwenCliPath}`);
    } catch {}

    // Check for potential Qwen config files
    const homeDir = os.homedir();
    const hasCredentialLikeData = (value: any, depth = 0): boolean => {
      if (depth > 4 || value == null) {
        return false;
      }
      if (typeof value === 'string') {
        return value.trim().length > 0;
      }
      if (Array.isArray(value)) {
        return value.some(entry => hasCredentialLikeData(entry, depth + 1));
      }
      if (typeof value !== 'object') {
        return false;
      }
      const entries = Object.entries(value);
      for (const [key, entryValue] of entries) {
        const normalizedKey = key.toLowerCase();
        const tokenLikeKey =
          normalizedKey.includes('token') ||
          normalizedKey.includes('api_key') ||
          normalizedKey.includes('apikey') ||
          normalizedKey.includes('access_key') ||
          normalizedKey.includes('refresh');
        if (!tokenLikeKey) {
          continue;
        }
        if (typeof entryValue === 'string' && entryValue.trim().length > 0) {
          return true;
        }
        if (typeof entryValue === 'object' && hasCredentialLikeData(entryValue, depth + 1)) {
          return true;
        }
      }
      return false;
    };

    const qwenConfigPaths = [
      path.join(qwenConfigDir, 'config.json'),
      path.join(qwenConfigDir, 'settings.json'),
      path.join(qwenHomeDir, '.qwen', 'config.json'),
      path.join(qwenHomeDir, '.qwen', 'settings.json'),
      path.join(qwenHomeDir, '.config', 'qwen', 'config.json'),
      path.join(homeDir, '.qwen', 'config.json'),
      path.join(homeDir, '.qwen', 'settings.json'),
      path.join(homeDir, '.config', 'qwen', 'config.json'),
      path.join(homeDir, '.config', 'qwen', 'settings.json'),
      path.join(homeDir, '.qwenrc'),
    ];

    for (const configPath of qwenConfigPaths) {
      try {
        if (fs.existsSync(configPath)) {
          const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
          if (
            config &&
            (hasCredentialLikeData(config.api_key) ||
              hasCredentialLikeData(config.token) ||
              hasCredentialLikeData(config.auth) ||
              hasCredentialLikeData(config.oauth) ||
              hasCredentialLikeData(config.credentials) ||
              hasCredentialLikeData(config.security?.auth))
          ) {
            authEvidencePaths.push(configPath);
          }
        }
      } catch {}
    }

    const loggedIn = authEvidencePaths.length > 0;
    return {
      loggedIn,
      evidencePaths: loggedIn ? authEvidencePaths : runtimeHints,
    };
  };

  const determineGrokLoginStatus = (): { loggedIn: boolean; evidencePaths: string[] } => {
    if (process.env.XAI_API_KEY?.trim() || process.env.GROK_CODE_XAI_API_KEY?.trim()) {
      return {
        loggedIn: true,
        evidencePaths: ['Environment variable: XAI_API_KEY'],
      };
    }

    const runtimeHints: string[] = [];
    try {
      runtimeHints.push(`CLI executable: ${PathManager.getGrokCliPath()}`);
    } catch {
      // Ignore missing CLI path hints.
    }

    const authEvidencePaths: string[] = [];
    const candidates = [
      path.join(PathManager.getGrokHomeDir(), 'auth.json'),
      path.join(os.homedir(), '.grok', 'auth.json'),
    ];
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      try {
        const raw = fs.readFileSync(candidate, 'utf8');
        if (!raw || raw.trim().length === 0) {
          continue;
        }
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && Object.keys(parsed as object).length > 0) {
          authEvidencePaths.push(candidate);
        }
      } catch {
        // Ignore unreadable auth files.
      }
    }

    return {
      loggedIn: authEvidencePaths.length > 0,
      evidencePaths: authEvidencePaths.length > 0 ? authEvidencePaths : runtimeHints,
    };
  };

  const determineCopilotLoginStatus = (): { loggedIn: boolean; evidencePaths: string[] } => {
    const authEvidencePaths: string[] = [];
    const runtimeHints: string[] = [];
    const homeDir = os.homedir();
    const copilotConfigDir = PathManager.getCopilotConfigDir();
    const candidates = Array.from(
      new Set([
        copilotConfigDir,
        path.join(homeDir, '.copilot'),
        path.join(copilotConfigDir, 'config.json'),
        path.join(copilotConfigDir, 'session-state'),
        path.join(homeDir, '.copilot', 'config.json'),
        path.join(homeDir, '.copilot', 'session-state'),
      ])
    );

    if (process.env.COPILOT_GITHUB_TOKEN) {
      authEvidencePaths.push('Environment variable: COPILOT_GITHUB_TOKEN');
      return {
        loggedIn: true,
        evidencePaths: authEvidencePaths,
      };
    }
    if (process.env.GH_TOKEN) {
      authEvidencePaths.push('Environment variable: GH_TOKEN');
      return {
        loggedIn: true,
        evidencePaths: authEvidencePaths,
      };
    }
    if (process.env.GITHUB_TOKEN) {
      authEvidencePaths.push('Environment variable: GITHUB_TOKEN');
      return {
        loggedIn: true,
        evidencePaths: authEvidencePaths,
      };
    }

    try {
      const copilotCliPath = PathManager.getCopilotCliPath();
      runtimeHints.push(`CLI executable: ${copilotCliPath}`);
    } catch {}

    const hasCopilotAuthData = (candidatePath: string): boolean => {
      try {
        const raw = fs.readFileSync(candidatePath, 'utf8');
        if (!raw || raw.trim().length === 0) {
          return false;
        }

        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const lastLoggedInUser =
          typeof parsed.last_logged_in_user === 'string' && parsed.last_logged_in_user.trim();
        const loggedInUsers = parsed.logged_in_users;
        const tokenLike =
          typeof parsed.access_token === 'string' ||
          typeof parsed.refresh_token === 'string' ||
          typeof parsed.token === 'string' ||
          typeof parsed.oauth_token === 'string';
        const hasUsers =
          Array.isArray(loggedInUsers) ||
          (loggedInUsers &&
            typeof loggedInUsers === 'object' &&
            Object.keys(loggedInUsers).length > 0);

        return Boolean(lastLoggedInUser || hasUsers || tokenLike);
      } catch {
        try {
          const fallbackRaw = fs.readFileSync(candidatePath, 'utf8');
          return /logged_in_users|last_logged_in_user|access_token|refresh_token|oauth|copilot|github/i.test(
            fallbackRaw
          );
        } catch {
          return false;
        }
      }
    };

    const keywords = [
      'logged_in_users',
      'last_logged_in_user',
      'access_token',
      'refresh_token',
      'oauth',
      'copilot',
      'github',
      'credentials',
    ];
    const pattern = /(config|auth|token|session|settings)\.(json|jsonl)$/i;

    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      if (fs.statSync(candidate).isFile() && hasCopilotAuthData(candidate)) {
        authEvidencePaths.push(candidate);
        continue;
      }
      collectFilesWithKeywords(candidate, keywords, pattern).forEach(filePath => {
        if (hasCopilotAuthData(filePath)) {
          authEvidencePaths.push(filePath);
        }
      });
    }

    const loggedIn = authEvidencePaths.length > 0;
    return {
      loggedIn,
      evidencePaths: loggedIn ? Array.from(new Set(authEvidencePaths)) : runtimeHints,
    };
  };

  type CliStatusSnapshot = {
    codex: { loggedIn: boolean; evidencePaths: string[] };
    claude: { loggedIn: boolean; evidencePaths: string[] };
    gemini: { loggedIn: boolean; evidencePaths: string[] };
    qwen: { loggedIn: boolean; evidencePaths: string[] };
    grok: { loggedIn: boolean; evidencePaths: string[] };
    copilot: { loggedIn: boolean; evidencePaths: string[] };
  };

  // Keep this short so auth transitions still feel real-time while avoiding repeated
  // keychain/process checks when multiple components poll simultaneously.
  const CLI_STATUS_CACHE_TTL_MS = 2000;
  let cliStatusCache: { timestamp: number; snapshot: CliStatusSnapshot } | null = null;
  let cliStatusRefreshPromise: Promise<CliStatusSnapshot> | null = null;

  const getCachedCliStatuses = async (): Promise<CliStatusSnapshot> => {
    const now = Date.now();
    if (cliStatusCache && now - cliStatusCache.timestamp < CLI_STATUS_CACHE_TTL_MS) {
      return cliStatusCache.snapshot;
    }

    if (cliStatusRefreshPromise) {
      return cliStatusRefreshPromise;
    }

    cliStatusRefreshPromise = Promise.resolve()
      .then(() => {
        const snapshot: CliStatusSnapshot = {
          codex: determineCodexLoginStatus(),
          claude: determineClaudeCodeLoginStatus(),
          gemini: determineGeminiLoginStatus(),
          qwen: determineQwenLoginStatus(),
          grok: determineGrokLoginStatus(),
          copilot: determineCopilotLoginStatus(),
        };

        cliStatusCache = {
          timestamp: Date.now(),
          snapshot,
        };

        return snapshot;
      })
      .finally(() => {
        cliStatusRefreshPromise = null;
      });

    return cliStatusRefreshPromise;
  };

  // Traffic light hover handler
  const trafficLightHoverHandler = async (req: Request, res: Response) => {
    try {
      const { isHovered } = req.body;

      if (!process.versions?.electron) {
        res.json({
          success: true,
          skipped: true,
          message: 'Traffic light hover ignored in standalone mode',
        });
        return;
      }

      // Get the main window
      const mainWindow = BrowserWindow.getAllWindows().find(win => !win.isDestroyed());

      if (mainWindow) {
        // Send the hover state to the main window
        if (typeof isHovered === 'boolean') {
          // Handle traffic light visibility based on hover state
          // This matches the IPC handler functionality in main.ts
          console.log(`🎯 [System] Traffic light hover: ${isHovered}`);

          // You can add any additional window styling logic here
          // For now, we just acknowledge the request
          res.json({
            success: true,
            message: `Traffic light hover state updated: ${isHovered}`,
          });
        } else {
          res.status(400).json({
            success: false,
            error: 'isHovered must be a boolean',
          });
        }
      } else {
        res.status(404).json({
          success: false,
          error: 'Main window not found',
        });
      }
    } catch (error) {
      console.error('Traffic light hover error:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to handle traffic light hover',
      });
    }
  };

  // Register with BaseRouter for both REST and IPC access
  baseRouter.registerRoute({
    path: '/traffic-light-hover',
    method: 'POST',
    handler: trafficLightHoverHandler,
  });

  // Health check endpoint for system router - converted to BaseRouter
  const healthHandler = createTypedHandler<'/system/health', 'get'>(async (_req, res) => {
    res.json({
      success: true,
      message: 'System router is healthy',
      timestamp: new Date().toISOString(),
    });
  });

  baseRouter.registerRoute({
    path: '/health',
    method: 'GET',
    handler: healthHandler,
  });

  const runtimeDrainStatusHandler = async (
    _req: Request,
    res: Response<RuntimeApi.GetRuntimeDrainStatusOutput | { success: false; error: string }>
  ) => {
    try {
      res.json(await getRuntimeDrainStatus());
    } catch {
      res.status(503).json({
        success: false,
        error: 'runtime_drain_status_unavailable',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/deploy/drain-status',
    method: 'GET',
    handler: runtimeDrainStatusHandler,
    vmProxy: false,
  });

  const computerMetricsHandler = async (_req: Request, res: Response) => {
    try {
      const metrics = computerMetricsService.getMetrics();
      res.json({
        success: true,
        ...metrics,
      });
    } catch (error) {
      console.error('❌ [System] Failed to collect computer metrics:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to collect computer metrics',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/computer-metrics',
    method: 'GET',
    handler: computerMetricsHandler,
    vmProxy: false,
  });

  const getCliAuthStatusHandler = createTypedHandler<'/system/cli-auth-status', 'get'>(
    async (_req, res) => {
      try {
        const snapshot = await getCachedCliStatuses();

        res.json({
          success: true,
          codexLoggedIn: snapshot.codex.loggedIn,
          claudeCodeLoggedIn: snapshot.claude.loggedIn,
          geminiCodeLoggedIn: snapshot.gemini.loggedIn,
          qwenLoggedIn: snapshot.qwen.loggedIn,
          grokLoggedIn: snapshot.grok.loggedIn,
          copilotLoggedIn: snapshot.copilot.loggedIn,
          codexEvidencePaths: snapshot.codex.evidencePaths,
          claudeCodeEvidencePaths: snapshot.claude.evidencePaths,
          geminiCodeEvidencePaths: snapshot.gemini.evidencePaths,
          qwenEvidencePaths: snapshot.qwen.evidencePaths,
          grokEvidencePaths: snapshot.grok.evidencePaths,
          copilotEvidencePaths: snapshot.copilot.evidencePaths,
        });
      } catch (error) {
        console.error('❌ [System] Failed to gather CLI authentication status:', error);
        res.status(500).json({
          success: false,
          error: 'Failed to determine CLI authentication status',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/cli-auth-status',
    method: 'GET',
    handler: getCliAuthStatusHandler,
  });

  const checkGeminiCredentialsHandler = createTypedHandler<
    '/system/setup/providers/gemini/credentials',
    'get'
  >(async (_req, res) => {
    try {
      const geminiConfigDir = PathManager.getGeminiConfigDir();
      const exists = ensureGeminiCredentials(geminiConfigDir).hasCredentials;

      res.json({
        success: true,
        data: {
          exists,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: 'Failed to check Gemini credentials',
      });
    }
  });

  baseRouter.registerRoute({
    path: '/setup/providers/gemini/credentials',
    method: 'GET',
    handler: checkGeminiCredentialsHandler,
  });

  const setupClaudeCliHandler = createTypedHandler<'/system/setup-claude-cli', 'post'>(
    async (_req, res) => {
      try {
        console.log('[System] Opening terminal for Claude CLI setup');

        let fullCommand: string;
        let manualCommand: string;
        try {
          const claudeCliPath = PathManager.getClaudeCliPath();
          const nodeExecutable = PathManager.getNodeExecutablePath();
          console.log(`[System] Node executable path: ${nodeExecutable}`);
          console.log(`[System] Claude CLI path: ${claudeCliPath}`);
          fullCommand = `"${nodeExecutable}" "${claudeCliPath}"`;
          manualCommand = formatShellInvocation(
            [nodeExecutable, claudeCliPath],
            process.platform === 'win32' ? 'powershell' : 'posix'
          );
          console.log(`[System] Full command: ${fullCommand}`);
        } catch (error) {
          console.warn(
            '[WARN] [System] Failed to get bundled Claude CLI path, using global:',
            error
          );
          fullCommand = 'claude';
          manualCommand = fullCommand;
        }

        await openNativeTerminalWindow(os.homedir(), fullCommand);

        res.json({
          success: true,
          message: 'Terminal opened for Claude CLI setup',
          command: manualCommand,
        });
      } catch (error) {
        console.error('[ERROR] [System] Failed to open Claude CLI terminal:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to open terminal',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/setup-claude-cli',
    method: 'POST',
    handler: setupClaudeCliHandler,
  });

  const setupCodexCliHandler = createTypedHandler<'/system/setup-codex-cli', 'post'>(
    async (_req, res) => {
      try {
        console.log('[System] Opening terminal for Codex CLI setup');

        const { openNativeTerminalWindow: dynamicOpenNativeTerminalWindow } =
          await import('../utils/open-native-terminal');

        let fullCommand: string;
        let manualCommand: string;
        try {
          const codexCliPath = PathManager.getCodexCliPath();
          const nodeExecutable = PathManager.getNodeExecutablePath();
          console.log(`[System] Node executable path: ${nodeExecutable}`);
          console.log(`[System] Codex CLI path: ${codexCliPath}`);
          fullCommand = `"${nodeExecutable}" "${codexCliPath}"`;
          manualCommand = formatShellInvocation(
            [nodeExecutable, codexCliPath],
            process.platform === 'win32' ? 'powershell' : 'posix'
          );
          console.log(`[System] Full command: ${fullCommand}`);
        } catch (error) {
          console.warn(
            '[WARN] [System] Failed to get bundled Codex CLI path, using global:',
            error
          );
          fullCommand = 'codex';
          manualCommand = fullCommand;
        }

        await dynamicOpenNativeTerminalWindow(os.homedir(), fullCommand);

        res.json({
          success: true,
          message: 'Terminal opened for Codex CLI setup',
          command: manualCommand,
        });
      } catch (error) {
        console.error('[ERROR] [System] Failed to open Codex CLI terminal:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to open terminal',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/setup-codex-cli',
    method: 'POST',
    handler: setupCodexCliHandler,
  });

  async function ensureGeminiAlternateBufferDisabled() {
    try {
      const geminiDir = PathManager.getGeminiConfigDir();
      const settingsPath = path.join(geminiDir, 'settings.json');
      await fs.promises.mkdir(geminiDir, { recursive: true });

      let settings: Record<string, any> = {};
      if (fs.existsSync(settingsPath)) {
        try {
          const raw = await fs.promises.readFile(settingsPath, 'utf8');
          settings = JSON.parse(stripJsonComments(raw)) ?? {};
        } catch (error) {
          console.warn('⚠️ [System] Unable to parse Gemini CLI settings, recreating file:', error);
          settings = {};
        }
      }

      const previous = settings?.ui?.useAlternateBuffer;
      if (previous === false) {
        return;
      }

      settings.ui = {
        ...(settings.ui ?? {}),
        useAlternateBuffer: false,
      };

      await fs.promises.writeFile(settingsPath, JSON.stringify(settings, null, 2));
      console.log('✅ [System] Disabled Gemini alternate buffer rendering for CLI compatibility');
    } catch (error) {
      console.warn('⚠️ [System] Failed to disable Gemini alternate buffer:', error);
    }
  }

  const launchConnectorTerminalHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const { agentId, agentName } = req.body ?? {};

      if (typeof agentId !== 'string' || agentId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      const normalizedProvider = providerId?.toLowerCase();
      if (!['claude-code', 'codex', 'gemini-code', 'qwen-code'].includes(normalizedProvider)) {
        return res.status(400).json({
          success: false,
          error: 'providerId must be "claude-code", "codex", "gemini-code", or "qwen-code"',
        });
      }

      const sanitizedAgentId = agentId.replace(/[^a-zA-Z0-9_-]/g, '-');
      const serverName = `aglit-${sanitizedAgentId}`;

      const nodeExecutable = PathManager.getNodeExecutablePath();
      const claudeCliPath = (() => {
        try {
          return PathManager.getClaudeCliPath();
        } catch {
          return null;
        }
      })();

      const codexCliPath = (() => {
        try {
          return PathManager.getCodexCliPath();
        } catch {
          return null;
        }
      })();

      const geminiCliPath = (() => {
        try {
          return PathManager.getGeminiCliPath();
        } catch {
          return null;
        }
      })();

      const qwenCliPath = (() => {
        try {
          return PathManager.getQwenCliPath();
        } catch {
          return null;
        }
      })();

      const mcpStandalonePath = PathManager.getMCPStandalonePath();
      const appInstallationPath = PathManager.getAppInstallationPath();

      const quote = (value: string | null | undefined): string => {
        if (!value || value.trim().length === 0) {
          return '';
        }
        const escaped = value.replace(/"/g, '\\"');
        return `"${escaped}"`;
      };

      if (normalizedProvider === 'gemini-code') {
        await ensureGeminiAlternateBufferDisabled();
      }

      const buildScript = (): string | null => {
        const lines: string[] = ['set -e'];
        lines.push(`# Agent: ${agentName || agentId}`);
        lines.push(`export AGLIT_AI_PATH=${quote(appInstallationPath)}`);
        lines.push(`export AGLIT_MCP_ORIGINAL_PATH=${quote(mcpStandalonePath)}`);
        lines.push(`export AGLIT_MCP_ORIGINAL_NODE=${quote(nodeExecutable)}`);
        lines.push(`SERVER_NAME=${quote(serverName)}`);
        lines.push(`NODE_PATH=${quote(nodeExecutable)}`);
        lines.push(`MCP_PATH=${quote(mcpStandalonePath)}`);
        lines.push(`AGENT_ID=${quote(agentId)}`);
        if (normalizedProvider === 'gemini-code') {
          const geminiConfigDir = PathManager.getGeminiConfigDir();
          const geminiHomeDir = path.dirname(geminiConfigDir);
          lines.push(`export GEMINI_CONFIG_DIR=${quote(geminiConfigDir)}`);
          lines.push(`export GEMINI_HOST_CONFIG_DIR=${quote(geminiConfigDir)}`);
          lines.push(`export HOME=${quote(geminiHomeDir)}`);
          lines.push(`export GEMINI_CLI_HOME=${quote(geminiHomeDir)}`);
        }

        lines.push('');

        const buildCliScript = (
          providerLabel: string,
          cliPath: string,
          mcpRemoveCmd: string,
          mcpAddCmd: string
        ) => {
          const removeLines = [
            `echo "Removing existing ${providerLabel} MCP server (if present)..."`,
            `${mcpRemoveCmd} || true`,
            `echo "Registering ${providerLabel} MCP server..."`,
            mcpAddCmd,
            'echo',
            `echo "Launching ${providerLabel} CLI..."`,
            'run_cli',
          ];

          lines.push(`CLI_PATH=${quote(cliPath)}`);
          lines.push('run_cli() {');
          lines.push('  "$NODE_PATH" "$CLI_PATH" "$@"');
          lines.push('}');

          lines.push(...removeLines);
        };

        // Codex uses different MCP command syntax (no --scope, NAME before COMMAND)
        // --bypass-approvals defers tool approval to the caller's system (the CLI tool)
        const codexMcpRemove = 'run_cli mcp remove $SERVER_NAME';
        const codexMcpAdd =
          'run_cli mcp add $SERVER_NAME $NODE_PATH -- $MCP_PATH --agent-id "$AGENT_ID" --bypass-approvals';
        // Claude, Gemini, and Qwen use --scope user with NAME after COMMAND
        const standardMcpRemove = 'run_cli mcp remove --scope user $SERVER_NAME';
        const standardMcpAdd =
          'run_cli mcp add --scope user $SERVER_NAME $NODE_PATH -- $MCP_PATH --agent-id "$AGENT_ID" --bypass-approvals';

        if (normalizedProvider === 'claude-code') {
          if (!claudeCliPath) {
            return null;
          }
          buildCliScript('Claude', claudeCliPath, standardMcpRemove, standardMcpAdd);
        } else if (normalizedProvider === 'codex') {
          if (!codexCliPath) {
            return null;
          }
          buildCliScript('Codex', codexCliPath, codexMcpRemove, codexMcpAdd);
        } else if (normalizedProvider === 'gemini-code') {
          if (!geminiCliPath) {
            return null;
          }
          buildCliScript('Gemini', geminiCliPath, standardMcpRemove, standardMcpAdd);
        } else if (normalizedProvider === 'qwen-code') {
          if (!qwenCliPath) {
            return null;
          }
          buildCliScript('Qwen', qwenCliPath, standardMcpRemove, standardMcpAdd);
        } else {
          return null;
        }

        return lines.join('\n');
      };

      const script = buildScript();
      if (!script) {
        return res.status(500).json({
          success: false,
          error: 'CLI runtime is not available. Reinstall provider modules and try again.',
        });
      }

      await openNativeTerminalWindow(os.homedir(), script);

      res.json({
        success: true,
        script,
      });
    } catch (error) {
      console.error('❌ [System] Failed to launch connector terminal:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to launch connector terminal',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/connectors/:providerId/launch-terminal',
    method: 'POST',
    handler: launchConnectorTerminalHandler,
  });

  // User settings endpoints
  const getUserSettingsHandler = createTypedHandler<'/system/user-settings', 'get'>(
    async (_req, res) => {
      try {
        const userInformationService = container.resolve(UserInformationService);
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const systemSettingsService = container.resolve(SystemSettingsService);
        const storageManager =
          deps?.storageManager || container.resolve<FileStorageManager>('FileStorageManager');

        let userId = 'default-user';

        try {
          const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
            OAuthStorageHelper.STORAGE_KEY,
            'sessions'
          );

          if (
            unifiedStorage &&
            unifiedStorage.userSessions &&
            Object.keys(unifiedStorage.userSessions).length > 0
          ) {
            const mostRecentSession = OAuthStorageHelper.getMostRecentSession(unifiedStorage);
            if (mostRecentSession?.user?.id) {
              userId = mostRecentSession.user.id;
              logResolvedOAuthUser(userId, mostRecentSession.user.email);
            }
          }
        } catch (resolveError) {
          console.warn(
            '⚠️ [SystemSettings] Failed to resolve OAuth session for anywhere access lookup:',
            resolveError instanceof Error ? resolveError.message : resolveError
          );
        }

        const systemSettings = await systemSettingsService.getSettings();
        const twoFactorRequired = await systemSettingsService.isAnywhereAccessTwoFactorRequired();
        const developerModeEnabled = await systemSettingsService.isDeveloperModeEnabled();
        const isDemoComputer = await systemSettingsService.isDemoComputer();
        const demoModeEnabled = await systemSettingsService.isDemoModeEnabled();
        const toolApprovalMode = await systemSettingsService.getToolApprovalMode();
        const proactiveAgentModeEnabled = await systemSettingsService.isProactiveAgentModeEnabled();
        const wakeWordSummonEnabled = await systemSettingsService.isWakeWordSummonEnabled();
        const interactiveLearningEnabled =
          await systemSettingsService.isInteractiveLearningEnabled();
        const interactiveLearningDiarizationEnabled =
          await systemSettingsService.isInteractiveLearningDiarizationEnabled();
        const agentLearningEnabled = await systemSettingsService.isAgentLearningEnabled();
        const showHiddenChats = await systemSettingsService.isShowHiddenChatsEnabled();
        const showEnterpriseExtensionSetup =
          await systemSettingsService.isShowEnterpriseExtensionSetupEnabled();
        const biometricToolApprovalEnabled =
          await systemSettingsService.isBiometricToolApprovalEnabled();
        const speakReasoningEnabled = await systemSettingsService.isSpeakReasoningEnabled();
        const voiceBasedApprovalsEnabled =
          await systemSettingsService.isVoiceBasedApprovalsEnabled();
        const providerSettings = systemSettings.providerSettings ?? {};
        const browserControlSettings = systemSettings.browserControlSettings ?? {};

        // Get user and return their LLM provider setting and remote access setting
        try {
          const userResponse = await userInformationService.getUser(userId).catch(() => null);
          let user = userResponse?.user ?? null;
          let enableAnywhereAccess = await remoteAccessService.getUserRemoteAccessSetting(userId);

          if ((!user || !enableAnywhereAccess) && userId !== 'default-user') {
            const fallbackUserResponse = await userInformationService
              .getUser('default-user')
              .catch(() => null);
            if (!user && fallbackUserResponse?.user) {
              user = fallbackUserResponse.user;
            }
            if (!enableAnywhereAccess) {
              const defaultUserSetting =
                await remoteAccessService.getUserRemoteAccessSetting('default-user');
              enableAnywhereAccess = defaultUserSetting;
            }
          }

          if (!user) {
            throw new Error(`User ${userId} not found`);
          }

          res.json({
            success: true,
            settings: {
              userId: user.id,
              providerSettings,
              enableAnywhereAccess,
              remoteAccessDeviceId: systemSettings.remoteAccessDeviceId,
              remoteAccessDeviceName: systemSettings.remoteAccessDeviceName,
              requireTwoFactor: twoFactorRequired,
              developerModeEnabled,
              isDemoComputer,
              demoModeEnabled,
              toolApprovalMode,
              proactiveAgentModeEnabled,
              wakeWordSummonEnabled,
              interactiveLearningEnabled,
              interactiveLearningDiarizationEnabled,
              agentLearningEnabled,
              showHiddenChats,
              showEnterpriseExtensionSetup,
              biometricToolApprovalEnabled,
              speakReasoningEnabled,
              voiceBasedApprovalsEnabled,
              browserControlSettings,
              createdAt: user.createdAt,
              updatedAt: user.updatedAt,
            },
          } as any);
        } catch (error) {
          // User doesn't exist yet, return empty settings
          res.json({
            success: true,
            settings: {
              requireTwoFactor: twoFactorRequired,
              remoteAccessDeviceId: systemSettings.remoteAccessDeviceId,
              remoteAccessDeviceName: systemSettings.remoteAccessDeviceName,
              developerModeEnabled,
              isDemoComputer,
              demoModeEnabled,
              toolApprovalMode,
              proactiveAgentModeEnabled,
              wakeWordSummonEnabled,
              interactiveLearningEnabled,
              interactiveLearningDiarizationEnabled,
              agentLearningEnabled,
              showHiddenChats,
              showEnterpriseExtensionSetup,
              biometricToolApprovalEnabled,
              speakReasoningEnabled,
              voiceBasedApprovalsEnabled,
              browserControlSettings,
            },
          } as any);
        }
      } catch (error) {
        console.error('Get user settings error:', error);
        res.status(500).json({
          success: false,
          error: 'Failed to get user settings',
        });
      }
    }
  );

  const updateUserSettingsHandler = createTypedHandler<'/system/user-settings', 'put'>(
    async (req, res) => {
      try {
        const {
          enableAnywhereAccess,
          remoteAccessDeviceId,
          remoteAccessDeviceName,
          developerModeEnabled,
          isDemoComputer,
          demoModeEnabled,
          toolApprovalMode,
          proactiveAgentModeEnabled,
          wakeWordSummonEnabled,
          interactiveLearningEnabled,
          interactiveLearningDiarizationEnabled,
          agentLearningEnabled,
          showHiddenChats,
          showEnterpriseExtensionSetup,
          biometricToolApprovalEnabled,
          speakReasoningEnabled,
          voiceBasedApprovalsEnabled,
          browserControlSettings,
          providerSettings,
        } = req.body as DeveloperAwareUserSettingsRequest;

        if (enableAnywhereAccess !== undefined && typeof enableAnywhereAccess !== 'boolean') {
          return res.status(400).json({
            success: false,
            error: 'enableAnywhereAccess must be a boolean value',
          });
        }
        if (
          remoteAccessDeviceId !== undefined &&
          remoteAccessDeviceId !== null &&
          typeof remoteAccessDeviceId !== 'string'
        ) {
          return res.status(400).json({
            success: false,
            error: 'remoteAccessDeviceId must be a string value',
          });
        }
        if (
          remoteAccessDeviceName !== undefined &&
          remoteAccessDeviceName !== null &&
          typeof remoteAccessDeviceName !== 'string'
        ) {
          return res.status(400).json({
            success: false,
            error: 'remoteAccessDeviceName must be a string value',
          });
        }
        if (developerModeEnabled !== undefined && typeof developerModeEnabled !== 'boolean') {
          return res.status(400).json({
            success: false,
            error: 'developerModeEnabled must be a boolean value',
          });
        }
        if (isDemoComputer !== undefined && typeof isDemoComputer !== 'boolean') {
          return res.status(400).json({
            success: false,
            error: 'isDemoComputer must be a boolean value',
          });
        }
        if (demoModeEnabled !== undefined && typeof demoModeEnabled !== 'boolean') {
          return res.status(400).json({
            success: false,
            error: 'demoModeEnabled must be a boolean value',
          });
        }
        if (browserControlSettings !== undefined) {
          if (
            typeof browserControlSettings !== 'object' ||
            browserControlSettings === null ||
            (browserControlSettings.appleScriptFallbackEnabled !== undefined &&
              typeof browserControlSettings.appleScriptFallbackEnabled !== 'boolean')
          ) {
            return res.status(400).json({
              success: false,
              error: 'browserControlSettings.appleScriptFallbackEnabled must be a boolean value',
            });
          }
        }

        const normalizeProvider = (val?: string | null) =>
          val === undefined || val === null
            ? undefined
            : (normalizeProviderInput(val) ?? undefined);

        const normalizedProviderSettings =
          providerSettings && typeof providerSettings === 'object'
            ? {
                chatProvider: normalizeProvider(providerSettings.chatProvider),
                chatModel:
                  typeof providerSettings.chatModel === 'string'
                    ? providerSettings.chatModel
                    : undefined,
                visionProvider: normalizeProvider(providerSettings.visionProvider),
                visionModel:
                  typeof providerSettings.visionModel === 'string'
                    ? providerSettings.visionModel
                    : undefined,
              }
            : undefined;

        const systemSettingsService = container.resolve(SystemSettingsService);

        // Use default local user ID for desktop app (no OAuth required)
        const userId = 'default-user';

        const storage = container.resolve<StorageInterface>('StorageInterface');
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

        // Get or create user in storage
        let user = await storage.get<any>('users', userId);

        if (!user) {
          // Create default local user
          const now = new Date().toISOString();
          user = {
            id: userId,
            email: 'local@aglit.ai',
            firstName: '',
            lastName: '',
            createdAt: now,
            updatedAt: now,
            plan: 'Pro',
            isAutomaticRenewalDisabled: false,
          };
          await storage.put('users', userId, user);
          await storage.put('user-emails', user.email, userId);
          console.log(`✅ [System] Created default local user: ${userId}`);
        }

        const settingsUpdate: Partial<SystemSettings> = {};
        if (normalizedProviderSettings) {
          settingsUpdate.providerSettings = normalizedProviderSettings;
        }
        if (typeof enableAnywhereAccess === 'boolean') {
          settingsUpdate.enableAnywhereAccess = enableAnywhereAccess;
        }
        if (typeof developerModeEnabled === 'boolean') {
          settingsUpdate.developerModeEnabled = developerModeEnabled;
        }
        if (typeof isDemoComputer === 'boolean') {
          settingsUpdate.isDemoComputer = isDemoComputer;
        }
        if (typeof remoteAccessDeviceId === 'string') {
          settingsUpdate.remoteAccessDeviceId = remoteAccessDeviceId.trim();
        }
        if (typeof remoteAccessDeviceName === 'string') {
          settingsUpdate.remoteAccessDeviceName = remoteAccessDeviceName.trim();
        }
        if (typeof demoModeEnabled === 'boolean') {
          settingsUpdate.demoModeEnabled = demoModeEnabled;
        }
        if (
          toolApprovalMode === 'all' ||
          toolApprovalMode === 'read_only' ||
          toolApprovalMode === 'intelligent' ||
          toolApprovalMode === 'none'
        ) {
          settingsUpdate.toolApprovalMode = toolApprovalMode;
        }
        if (typeof proactiveAgentModeEnabled === 'boolean') {
          settingsUpdate.proactiveAgentModeEnabled = proactiveAgentModeEnabled;
        }
        if (typeof wakeWordSummonEnabled === 'boolean') {
          settingsUpdate.wakeWordSummonEnabled = wakeWordSummonEnabled;
        }
        if (typeof interactiveLearningEnabled === 'boolean') {
          settingsUpdate.interactiveLearningEnabled = interactiveLearningEnabled;
        }
        if (typeof interactiveLearningDiarizationEnabled === 'boolean') {
          settingsUpdate.interactiveLearningDiarizationEnabled =
            interactiveLearningDiarizationEnabled;
        }
        if (typeof agentLearningEnabled === 'boolean') {
          settingsUpdate.agentLearningEnabled = agentLearningEnabled;
        }
        if (typeof showHiddenChats === 'boolean') {
          settingsUpdate.showHiddenChats = showHiddenChats;
        }
        if (typeof showEnterpriseExtensionSetup === 'boolean') {
          settingsUpdate.showEnterpriseExtensionSetup = showEnterpriseExtensionSetup;
        }
        if (typeof biometricToolApprovalEnabled === 'boolean') {
          settingsUpdate.biometricToolApprovalEnabled = biometricToolApprovalEnabled;
        }
        if (typeof speakReasoningEnabled === 'boolean') {
          settingsUpdate.speakReasoningEnabled = speakReasoningEnabled;
        }
        if (typeof voiceBasedApprovalsEnabled === 'boolean') {
          settingsUpdate.voiceBasedApprovalsEnabled = voiceBasedApprovalsEnabled;
        }
        if (browserControlSettings && typeof browserControlSettings === 'object') {
          settingsUpdate.browserControlSettings = {
            appleScriptFallbackEnabled:
              typeof browserControlSettings.appleScriptFallbackEnabled === 'boolean'
                ? browserControlSettings.appleScriptFallbackEnabled
                : undefined,
          };
        }
        if (Object.keys(settingsUpdate).length > 0) {
          await systemSettingsService.updateSettings(settingsUpdate);
        }

        // Update enableAnywhereAccess via RemoteAccessService if provided
        let publicUrl: string | undefined;
        if (enableAnywhereAccess !== undefined) {
          const result = await remoteAccessService.updateUserRemoteAccessSetting(
            userId,
            enableAnywhereAccess
          );
          user = result.user;
          publicUrl = result.publicUrl;
          console.log(`✅ [System] Updated anywhere access for ${userId}: ${enableAnywhereAccess}`);
          if (publicUrl) {
            console.log(`✅ [System] Public URL for remote access: ${publicUrl}`);
          }
        }

        const finalRemoteAccessSetting =
          await remoteAccessService.getUserRemoteAccessSetting(userId);
        const systemSettings = await systemSettingsService.getSettings();
        const effectiveToolApprovalMode = await systemSettingsService.getToolApprovalMode();

        res.json({
          success: true,
          settings: {
            userId,
            providerSettings: systemSettings.providerSettings ?? {},
            developerModeEnabled: systemSettings.developerModeEnabled === true,
            isDemoComputer: systemSettings.isDemoComputer === true,
            demoModeEnabled: systemSettings.demoModeEnabled === true,
            toolApprovalMode: effectiveToolApprovalMode,
            proactiveAgentModeEnabled: systemSettings.proactiveAgentModeEnabled ?? true,
            proactiveUILearningEnabled: systemSettings.proactiveUILearningEnabled ?? false,
            wakeWordSummonEnabled: systemSettings.wakeWordSummonEnabled ?? false,
            wakeWordSummonMode: systemSettings.wakeWordSummonMode ?? 'voice',
            interactiveLearningEnabled: systemSettings.interactiveLearningEnabled ?? false,
            interactiveLearningDiarizationEnabled:
              systemSettings.interactiveLearningDiarizationEnabled ?? false,
            agentLearningEnabled: systemSettings.agentLearningEnabled === true,
            showHiddenChats: systemSettings.showHiddenChats ?? false,
            showEnterpriseExtensionSetup: systemSettings.showEnterpriseExtensionSetup ?? false,
            biometricToolApprovalEnabled: systemSettings.biometricToolApprovalEnabled === true,
            speakReasoningEnabled: systemSettings.speakReasoningEnabled === true,
            voiceBasedApprovalsEnabled: systemSettings.voiceBasedApprovalsEnabled === true,
            browserControlSettings: systemSettings.browserControlSettings ?? {},
            enableAnywhereAccess: finalRemoteAccessSetting,
            remoteAccessDeviceId: systemSettings.remoteAccessDeviceId,
            remoteAccessDeviceName: systemSettings.remoteAccessDeviceName,
            updatedAt: user.updatedAt,
            publicUrl,
          },
        } as any);
      } catch (error) {
        console.error('❌ [System] Update user settings error:', error);
        res.status(500).json({
          success: false,
          error: 'Failed to update user settings',
        });
      }
    }
  );

  const hasCompletedSetupHandler = createTypedHandler<'/system/user-settings/setup-status', 'get'>(
    async (_req, res) => {
      try {
        const systemSettingsService = container.resolve(SystemSettingsService);
        const settings = await systemSettingsService.getSettings();
        const providerSettings = settings.providerSettings ?? {};
        let hasCompleted = typeof providerSettings.chatProvider === 'string';

        if (!hasCompleted) {
          const userInformationService = container.resolve(UserInformationService);
          hasCompleted = await userInformationService.hasCompletedSetup();
        }

        res.json({
          success: true,
          hasCompletedSetup: hasCompleted,
        });
      } catch (error) {
        console.error('Check setup status error:', error);
        res.status(500).json({
          success: false,
          error: 'Failed to check setup status',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/user-settings',
    method: 'GET',
    handler: getUserSettingsHandler,
  });

  baseRouter.registerRoute({
    path: '/user-settings',
    method: 'PUT',
    handler: updateUserSettingsHandler,
  });

  baseRouter.registerRoute({
    path: '/mock-settings',
    method: 'PUT',
    handler: async (req, res) => {
      try {
        const { sessionId, agentLearningToolFixResponse, agentLearningSessionResponse } =
          req.body || {};
        const updates: Record<string, string> = {};

        if (typeof sessionId === 'string') {
          updates.mockSessionId = sessionId;
        }

        if (Object.prototype.hasOwnProperty.call(req.body || {}, 'agentLearningToolFixResponse')) {
          updates.agentLearningToolFixResponse =
            typeof agentLearningToolFixResponse === 'string' ? agentLearningToolFixResponse : '';
        }

        if (Object.prototype.hasOwnProperty.call(req.body || {}, 'agentLearningSessionResponse')) {
          updates.agentLearningSessionResponse =
            typeof agentLearningSessionResponse === 'string' ? agentLearningSessionResponse : '';
        }

        if (Object.keys(updates).length === 0) {
          return res.status(400).json({
            success: false,
            error: 'Provide sessionId or mock learning responses to update',
          });
        }

        const systemSettingsService = container.resolve(SystemSettingsService);
        await systemSettingsService.updateSettings(updates);
        res.json({ success: true });
      } catch (error) {
        console.error('Failed to update mock settings:', error);
        res.status(500).json({ success: false, error: 'Failed to update mock settings' });
      }
    },
  });

  baseRouter.registerRoute({
    path: '/agent-learning/process',
    method: 'POST',
    handler: async (_req, res) => {
      if (process.env.NODE_ENV === 'production') {
        return res.status(404).json({ success: false, error: 'Not available' });
      }

      try {
        const agentLearningService = container.resolve(AgentLearningService);
        await agentLearningService.processPendingSessions();
        return res.json({ success: true });
      } catch (error) {
        console.error('Failed to process agent learning queue:', error);
        return res
          .status(500)
          .json({ success: false, error: 'Failed to process agent learning queue' });
      }
    },
  });

  // Settings endpoints (for local desktop access without OAuth)
  const getSettingsHandler = createTypedHandler<'/system/settings', 'get'>(async (_req, res) => {
    try {
      const systemSettingsService = container.resolve(SystemSettingsService);

      const systemSettings = await systemSettingsService.getSettings();

      const twoFactorRequired = await systemSettingsService.isAnywhereAccessTwoFactorRequired();
      const toolApprovalMode = await systemSettingsService.getToolApprovalMode();
      const proactiveAgentModeEnabled = await systemSettingsService.isProactiveAgentModeEnabled();
      const wakeWordSummonEnabled = await systemSettingsService.isWakeWordSummonEnabled();
      const interactiveLearningEnabled = await systemSettingsService.isInteractiveLearningEnabled();
      const interactiveLearningDiarizationEnabled =
        await systemSettingsService.isInteractiveLearningDiarizationEnabled();
      const agentLearningEnabled = await systemSettingsService.isAgentLearningEnabled();

      res.json({
        success: true,
        settings: {
          providerSettings: systemSettings.providerSettings ?? {},
          browserControlSettings: systemSettings.browserControlSettings ?? {},
          enableAnywhereAccess: systemSettings.enableAnywhereAccess ?? false,
          remoteAccessDeviceId: systemSettings.remoteAccessDeviceId,
          remoteAccessDeviceName: systemSettings.remoteAccessDeviceName,
          requireTwoFactor: twoFactorRequired,
          toolApprovalMode,
          proactiveAgentModeEnabled,
          wakeWordSummonEnabled,
          interactiveLearningEnabled,
          interactiveLearningDiarizationEnabled,
          agentLearningEnabled,
        },
      } as any);
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to get settings:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve settings',
      });
    }
  });

  const updateLLMProviderHandler = createTypedHandler<'/system/settings/llm-provider', 'put'>(
    async (req, res) => {
      try {
        const { provider: providerInput, model: rawModel } = req.body as {
          provider?: string;
          model?: string | null;
        };

        const normalizedProvider =
          providerInput !== undefined && providerInput.trim() === ''
            ? undefined
            : providerInput !== undefined
              ? (normalizeProviderInput(providerInput) ?? undefined)
              : undefined;

        if (
          providerInput !== undefined &&
          normalizedProvider === undefined &&
          providerInput.trim() !== ''
        ) {
          return res.status(400).json({
            success: false,
            error:
              'Invalid provider. Must be "claude", "codex", "anthropic", "openai", or "gemini"',
          });
        }

        const sanitizedModel = typeof rawModel === 'string' ? rawModel : undefined;

        const systemSettingsService = container.resolve(SystemSettingsService);

        await systemSettingsService.updateSettings({
          providerSettings: {
            ...(normalizedProvider !== undefined ? { chatProvider: normalizedProvider } : {}),
            ...(rawModel !== undefined ? { chatModel: sanitizedModel } : {}),
          },
        });

        const settings = await systemSettingsService.getSettings();

        console.log(`✅ [SystemSettings] Provider settings updated`);

        res.json({
          success: true,
          message: 'Provider settings updated successfully',
          providerSettings: settings.providerSettings ?? {},
        });
      } catch (error: any) {
        console.error('❌ [SystemSettings] Failed to update provider settings:', error);
        res.status(500).json({
          success: false,
          error: error.message || 'Failed to update provider settings',
        });
      }
    }
  );

  const updateAnywhereAccessHandler = createTypedHandler<'/system/settings/anywhere-access', 'put'>(
    async (req, res) => {
      try {
        const { enableAnywhereAccess, requireTwoFactor } = req.body as {
          enableAnywhereAccess: boolean;
          requireTwoFactor?: boolean;
        };

        if (typeof enableAnywhereAccess !== 'boolean') {
          return res.status(400).json({
            success: false,
            error: 'Invalid enableAnywhereAccess. Must be a boolean',
          });
        }

        if (requireTwoFactor !== undefined && typeof requireTwoFactor !== 'boolean') {
          return res.status(400).json({
            success: false,
            error: 'Invalid requireTwoFactor. Must be a boolean when provided',
          });
        }

        let session;
        try {
          session = await resolveAnywhereAccessSession();
        } catch (sessionError) {
          return res.status(401).json({
            success: false,
            error: 'Not authenticated. Please sign in first.',
          });
        }

        const userId = session.userId;
        console.log(
          `🔐 [SystemSettings] Using OAuth user ID: ${userId} (${session.email || 'unknown'})`
        );

        const applyResult = await applyAnywhereAccessSetting(
          userId,
          enableAnywhereAccess,
          requireTwoFactor
        );

        console.log(
          `✅ [SystemSettings] Anywhere access ${enableAnywhereAccess ? 'enabled' : 'disabled'} for ${userId}`
        );

        res.json({
          success: true,
          message: 'Anywhere access setting updated successfully',
          enableAnywhereAccess,
          publicUrl: applyResult.publicUrl,
          requireTwoFactor: applyResult.requireTwoFactor,
        });
      } catch (error: any) {
        console.error('❌ [SystemSettings] Failed to update anywhere access:', error);
        res.status(500).json({
          success: false,
          error: error.message || 'Failed to update anywhere access',
        });
      }
    }
  );

  const getAnywhereAccessEligibilityHandler = async (_req: Request, res: Response) => {
    try {
      let session;
      try {
        session = await resolveAnywhereAccessSession();
      } catch (_sessionError) {
        return res.status(401).json({
          success: false,
          error: 'Not authenticated. Please sign in first.',
        });
      }

      const entitlement = await resolveAnywhereAccessEntitlement(
        session.userId,
        session.accessToken
      );
      res.json({
        success: true,
        ...entitlement,
        sharePlatforms: ANYWHERE_ACCESS_SHARE_PLATFORMS,
      });
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to load anywhere access eligibility:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to load anywhere access eligibility',
      });
    }
  };

  const claimAnywhereAccessShareUnlockHandler = async (req: Request, res: Response) => {
    try {
      const { platform, enableAnywhereAccess, requireTwoFactor } = req.body as {
        platform?: string;
        enableAnywhereAccess?: boolean;
        requireTwoFactor?: boolean;
        shareIntentOpenedAt?: number;
        shareIntentWaitMs?: number;
      };

      if (!isAnywhereAccessSharePlatform(platform)) {
        return res.status(400).json({
          success: false,
          error:
            'Invalid platform. Must be one of facebook, messages, tiktok, instagram, share_link.',
        });
      }

      if (enableAnywhereAccess !== undefined && typeof enableAnywhereAccess !== 'boolean') {
        return res.status(400).json({
          success: false,
          error: 'Invalid enableAnywhereAccess. Must be a boolean when provided',
        });
      }

      if (requireTwoFactor !== undefined && typeof requireTwoFactor !== 'boolean') {
        return res.status(400).json({
          success: false,
          error: 'Invalid requireTwoFactor. Must be a boolean when provided',
        });
      }

      const shareIntentOpenedAtRaw =
        typeof req.body?.shareIntentOpenedAt === 'number' ? req.body.shareIntentOpenedAt : null;
      const shareIntentWaitMsRaw =
        typeof req.body?.shareIntentWaitMs === 'number' ? req.body.shareIntentWaitMs : null;

      let session;
      try {
        session = await resolveAnywhereAccessSession();
      } catch (_sessionError) {
        return res.status(401).json({
          success: false,
          error: 'Not authenticated. Please sign in first.',
        });
      }

      const userService = container.resolve(UserInformationService);
      const entitlementBefore = await resolveAnywhereAccessEntitlement(
        session.userId,
        session.accessToken
      );
      let claimed = false;

      if (!entitlementBefore.hasPaidPlan && !entitlementBefore.hasActiveShareUnlock) {
        if (shareIntentOpenedAtRaw === null || shareIntentWaitMsRaw === null) {
          return res.status(400).json({
            success: false,
            error: 'SHARE_INTENT_REQUIRED',
            message: 'Open a share action first, then claim your unlock.',
          });
        }

        const now = Date.now();
        const shareIntentAgeMs = now - shareIntentOpenedAtRaw;
        const normalizedWaitMs = Math.max(0, Math.floor(shareIntentWaitMsRaw));
        const isFreshIntent =
          shareIntentAgeMs >= 0 && shareIntentAgeMs <= ANYWHERE_ACCESS_SHARE_INTENT_MAX_AGE_MS;
        const waitedLongEnough = normalizedWaitMs >= ANYWHERE_ACCESS_SHARE_INTENT_MIN_WAIT_MS;
        const elapsedLongEnough = shareIntentAgeMs >= ANYWHERE_ACCESS_SHARE_INTENT_MIN_WAIT_MS;

        if (!isFreshIntent || !waitedLongEnough || !elapsedLongEnough) {
          return res.status(400).json({
            success: false,
            error: 'SHARE_INTENT_NOT_CONFIRMED',
            message:
              'Best-effort share check not satisfied yet. Open the share flow and wait a few seconds before claiming.',
          });
        }

        if (!entitlementBefore.canClaimShareUnlock) {
          return res.status(409).json({
            success: false,
            error: ANYWHERE_ACCESS_SHARE_UNLOCK_ALREADY_CLAIMED_ERROR,
            message: 'This account has already used its one-time social share unlock.',
          });
        }

        const claimResult = await userService.claimAnywhereAccessShareUnlock(
          session.userId,
          platform
        );
        if (!claimResult.created && claimResult.reason === 'already_claimed') {
          return res.status(409).json({
            success: false,
            error: ANYWHERE_ACCESS_SHARE_UNLOCK_ALREADY_CLAIMED_ERROR,
            message: 'This account has already used its one-time social share unlock.',
          });
        }

        claimed = claimResult.created;
      }

      const entitlement = await resolveAnywhereAccessEntitlement(
        session.userId,
        session.accessToken
      );
      if (!entitlement.eligible) {
        return res.status(403).json({
          success: false,
          error: ANYWHERE_ACCESS_ENTITLEMENT_REQUIRED_ERROR,
          message: 'Anywhere Access requires a paid plan or an active social share unlock.',
          data: {
            ...entitlement,
            sharePlatforms: ANYWHERE_ACCESS_SHARE_PLATFORMS,
          },
        } as any);
      }

      let toggleResult: { publicUrl?: string; requireTwoFactor: boolean } | null = null;
      if (enableAnywhereAccess === true) {
        toggleResult = await applyAnywhereAccessSetting(session.userId, true, requireTwoFactor);
      }

      res.json({
        success: true,
        claimed,
        entitlement,
        enableAnywhereAccess: enableAnywhereAccess === true,
        publicUrl: toggleResult?.publicUrl ?? null,
        requireTwoFactor: toggleResult?.requireTwoFactor,
      } as any);
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to claim anywhere access social unlock:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to claim anywhere access social unlock',
      });
    }
  };

  const getRemoteSecuritySessionsHandler = createTypedHandler<
    '/system/security/remote-sessions',
    'get'
  >(async (_req, res) => {
    try {
      const remoteSessionService = container.resolve(RemoteSessionService);
      const systemSettingsService = container.resolve(SystemSettingsService);
      const twoFactorRequired = await systemSettingsService.isAnywhereAccessTwoFactorRequired();
      const refreshFromStorage =
        process.env.AGLIT_API_MODE === 'hmr' || process.env.NODE_ENV !== 'production';

      const summary: RemoteSessionSummary = await remoteSessionService.getSummary({
        includeCodes: true,
        refreshFromStorage,
      });

      res.json({
        success: true,
        twoFactorRequired,
        summary,
      });
    } catch (error) {
      console.error('❌ [System] Failed to load remote security sessions:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to load remote sessions',
      });
    }
  });

  const revokeRemoteSecuritySessionHandler = createTypedHandler<
    '/system/security/remote-sessions/{sessionId}',
    'delete'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params ?? {};
      if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }

      const remoteSessionService = container.resolve(RemoteSessionService);
      const summary = await remoteSessionService.getSummary();
      const session: RemoteClientSession | undefined = summary.sessions.find(
        entry => entry.sessionId === sessionId
      );

      if (!session) {
        return res.status(404).json({
          success: false,
          error: 'Session not found',
        });
      }

      await remoteSessionService.revokeSession(session.userEmail, session.sessionId);
      const updatedSummary = await remoteSessionService.getSummary({ includeCodes: true });

      res.json({
        success: true,
        summary: updatedSummary,
      });
    } catch (error) {
      console.error('❌ [System] Failed to revoke remote session:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to revoke remote session',
      });
    }
  });

  const revokeAllRemoteSecuritySessionsHandler = createTypedHandler<
    '/system/security/remote-sessions',
    'delete'
  >(async (_req, res) => {
    try {
      const remoteSessionService = container.resolve(RemoteSessionService);
      const summary = await remoteSessionService.revokeAllSessions();

      res.json({
        success: true,
        summary,
      });
    } catch (error) {
      console.error('❌ [System] Failed to revoke all remote sessions:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to revoke all remote sessions',
      });
    }
  });

  const cancelRemoteSecurityChallengeHandler = createTypedHandler<
    '/system/security/remote-challenges/{challengeId}',
    'delete'
  >(async (req, res) => {
    try {
      const { challengeId } = req.params ?? {};
      if (typeof challengeId !== 'string' || challengeId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'challengeId is required',
        });
      }

      const remoteSessionService = container.resolve(RemoteSessionService);
      const summary = await remoteSessionService.getSummary();
      const challenge: RemoteTwoFactorChallenge | undefined = summary.challenges.find(
        entry => entry.challengeId === challengeId
      );

      if (!challenge) {
        return res.status(404).json({
          success: false,
          error: 'Challenge not found',
        });
      }

      await remoteSessionService.cancelChallenge(challenge.userEmail, challenge.challengeId);
      const updatedSummary = await remoteSessionService.getSummary({ includeCodes: true });

      res.json({
        success: true,
        summary: updatedSummary,
      });
    } catch (error) {
      console.error('❌ [System] Failed to cancel remote security challenge:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to cancel challenge',
      });
    }
  });

  const streamRemoteSecuritySessionsHandler = createTypedHandler<
    '/system/security/remote-sessions/stream',
    'get'
  >(async (req, res) => {
    console.log('🔐 [System] Remote sessions SSE handler invoked');
    try {
      // NOTE: SSE headers are already set by the base router's streaming wrapper
      // Do not set headers here - just start sending data
      console.log('🔐 [System] Remote sessions SSE starting (headers set by base router)');

      const remoteSessionService = container.resolve(RemoteSessionService);
      const systemSettingsService = container.resolve(SystemSettingsService);
      const refreshFromStorage =
        process.env.AGLIT_API_MODE === 'hmr' || process.env.NODE_ENV !== 'production';

      const sendPayload = async (summaryOverride?: RemoteSessionSummary) => {
        const summary = refreshFromStorage
          ? await remoteSessionService.getSummary({
              includeCodes: true,
              refreshFromStorage,
            })
          : (summaryOverride ??
            (await remoteSessionService.getSummary({
              includeCodes: true,
            })));
        const twoFactorRequired = await systemSettingsService.isAnywhereAccessTwoFactorRequired();
        const payload = JSON.stringify({
          summary,
          twoFactorRequired,
        });
        console.log('🔐 [System] Remote sessions SSE payload', {
          challengeCount: summary.challenges.length,
          challenges: summary.challenges.map(challenge => ({
            challengeId: challenge.challengeId,
            status: challenge.status,
            userEmail: challenge.userEmail,
            deviceLabel: challenge.deviceLabel,
            hasCode: typeof challenge.code === 'string' && challenge.code.trim().length > 0,
          })),
          twoFactorRequired,
        });
        res.write(`data: ${payload}\n\n`);
      };

      await sendPayload();

      const listener = (summary: RemoteSessionSummary) => {
        void sendPayload(summary).catch(error => {
          console.warn('⚠️ [System] Failed to stream remote session update:', error);
        });
      };

      const unsubscribe = remoteSessionService.subscribe(listener);

      console.log('🔐 [System] Remote sessions SSE stream established');

      const refreshTimer = refreshFromStorage
        ? setInterval(() => {
            void sendPayload().catch(error => {
              console.warn('⚠️ [System] Failed to refresh remote session summary:', error);
            });
          }, 5000)
        : null;

      const keepAlive = setInterval(() => {
        try {
          res.write(':\n\n');
          console.log('🔐 [System] Remote sessions SSE keep-alive sent');
        } catch (err) {
          console.warn('🔐 [System] Remote sessions SSE keep-alive failed:', err);
        }
      }, 15000); // Reduced to 15 seconds for more frequent keep-alives

      await new Promise<void>(resolve => {
        req.on('close', () => {
          console.log('🔐 [System] Remote sessions SSE stream closed by client');
          clearInterval(keepAlive);
          if (refreshTimer) {
            clearInterval(refreshTimer);
          }
          unsubscribe();
          resolve();
        });
      });
    } catch (error) {
      console.error('❌ [System] Failed to establish remote session stream:', error);
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          error: 'Failed to stream remote sessions',
        });
      }
    }
  });

  baseRouter.registerRoute({
    path: '/settings',
    method: 'GET',
    handler: getSettingsHandler,
  });

  // General settings update handler (for toolApprovalMode, providerSettings, etc.)
  const updateSettingsHandler = createTypedHandler<'/system/settings', 'put'>(async (req, res) => {
    try {
      const {
        toolApprovalMode,
        proactiveAgentModeEnabled,
        wakeWordSummonEnabled,
        wakeWordSummonMode,
        interactiveLearningEnabled,
        interactiveLearningDiarizationEnabled,
        agentLearningEnabled,
        browserControlSettings,
        providerSettings,
      } = req.body as {
        toolApprovalMode?: 'all' | 'read_only' | 'intelligent' | 'none';
        proactiveAgentModeEnabled?: boolean;
        wakeWordSummonEnabled?: boolean;
        wakeWordSummonMode?: 'voice' | 'text';
        interactiveLearningEnabled?: boolean;
        interactiveLearningDiarizationEnabled?: boolean;
        agentLearningEnabled?: boolean;
        browserControlSettings?: {
          appleScriptFallbackEnabled?: boolean;
        };
        providerSettings?: ProviderModelSettings;
      };
      const systemSettingsService = container.resolve(SystemSettingsService);

      const updates: Partial<SystemSettings> = {};
      if (
        toolApprovalMode === 'all' ||
        toolApprovalMode === 'read_only' ||
        toolApprovalMode === 'intelligent' ||
        toolApprovalMode === 'none'
      ) {
        updates.toolApprovalMode = toolApprovalMode;
      }
      if (typeof proactiveAgentModeEnabled === 'boolean') {
        updates.proactiveAgentModeEnabled = proactiveAgentModeEnabled;
      }
      if (typeof wakeWordSummonEnabled === 'boolean') {
        updates.wakeWordSummonEnabled = wakeWordSummonEnabled;
      }
      if (wakeWordSummonMode === 'voice' || wakeWordSummonMode === 'text') {
        updates.wakeWordSummonMode = wakeWordSummonMode;
      }
      if (typeof interactiveLearningEnabled === 'boolean') {
        updates.interactiveLearningEnabled = interactiveLearningEnabled;
      }
      if (typeof interactiveLearningDiarizationEnabled === 'boolean') {
        updates.interactiveLearningDiarizationEnabled = interactiveLearningDiarizationEnabled;
      }
      if (typeof agentLearningEnabled === 'boolean') {
        updates.agentLearningEnabled = agentLearningEnabled;
      }
      if (
        browserControlSettings &&
        typeof browserControlSettings.appleScriptFallbackEnabled === 'boolean'
      ) {
        updates.browserControlSettings = {
          appleScriptFallbackEnabled: browserControlSettings.appleScriptFallbackEnabled,
        };
      }
      if (providerSettings && typeof providerSettings === 'object') {
        updates.providerSettings = providerSettings;
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No valid settings provided',
        });
      }

      const previousSettings = await systemSettingsService.getSettings();
      const previousProvider =
        normalizeProviderInput(previousSettings.providerSettings?.chatProvider ?? undefined) ??
        null;

      await systemSettingsService.updateSettings(updates);

      const settings = await systemSettingsService.getSettings();
      const effectiveToolApprovalMode = await systemSettingsService.getToolApprovalMode();
      const nextProvider =
        normalizeProviderInput(settings.providerSettings?.chatProvider ?? undefined) ?? null;

      res.json({
        success: true,
        settings: {
          toolApprovalMode: effectiveToolApprovalMode,
          proactiveAgentModeEnabled: settings.proactiveAgentModeEnabled ?? true,
          proactiveUILearningEnabled: settings.proactiveUILearningEnabled ?? false,
          wakeWordSummonEnabled: settings.wakeWordSummonEnabled ?? false,
          wakeWordSummonMode: settings.wakeWordSummonMode ?? 'voice',
          interactiveLearningEnabled: settings.interactiveLearningEnabled ?? false,
          interactiveLearningDiarizationEnabled:
            settings.interactiveLearningDiarizationEnabled ?? false,
          agentLearningEnabled: settings.agentLearningEnabled === true,
          browserControlSettings: settings.browserControlSettings ?? {},
          providerSettings: settings.providerSettings ?? {},
        },
      } as any);
    } catch (error: any) {
      console.error('❌ [SystemSettings] Failed to update settings:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update settings',
      });
    }
  });

  baseRouter.registerRoute({
    path: '/settings',
    method: 'PUT',
    handler: updateSettingsHandler,
  });

  baseRouter.registerRoute({
    path: '/settings/llm-provider',
    method: 'PUT',
    handler: updateLLMProviderHandler,
  });

  baseRouter.registerRoute({
    path: '/settings/anywhere-access',
    method: 'PUT',
    handler: updateAnywhereAccessHandler,
  });

  baseRouter.registerRoute({
    path: '/settings/anywhere-access/eligibility',
    method: 'GET',
    handler: getAnywhereAccessEligibilityHandler,
  });

  baseRouter.registerRoute({
    path: '/settings/anywhere-access/share-unlock',
    method: 'POST',
    handler: claimAnywhereAccessShareUnlockHandler,
  });

  baseRouter.registerRoute({
    path: '/security/remote-sessions',
    method: 'GET',
    handler: getRemoteSecuritySessionsHandler,
    vmProxy: false,
  });
  routeRegistry.register('GET', '/system/security/remote-sessions', {
    path: '/security/remote-sessions',
    method: 'GET',
    handler: getRemoteSecuritySessionsHandler,
    vmProxy: false,
  });

  baseRouter.registerRoute({
    path: '/security/remote-sessions',
    method: 'DELETE',
    handler: revokeAllRemoteSecuritySessionsHandler,
    vmProxy: false,
  });
  routeRegistry.register('DELETE', '/system/security/remote-sessions', {
    path: '/security/remote-sessions',
    method: 'DELETE',
    handler: revokeAllRemoteSecuritySessionsHandler,
    vmProxy: false,
  });

  baseRouter.registerRoute({
    path: '/security/remote-sessions/:sessionId',
    method: 'DELETE',
    handler: revokeRemoteSecuritySessionHandler,
    vmProxy: false,
  });
  routeRegistry.register('DELETE', '/system/security/remote-sessions/:sessionId', {
    path: '/security/remote-sessions/:sessionId',
    method: 'DELETE',
    handler: revokeRemoteSecuritySessionHandler,
    vmProxy: false,
  });

  baseRouter.registerRoute({
    path: '/security/remote-sessions/stream',
    method: 'GET',
    handler: streamRemoteSecuritySessionsHandler,
    vmProxy: false,
    streaming: true,
  });
  routeRegistry.register('GET', '/system/security/remote-sessions/stream', {
    path: '/security/remote-sessions/stream',
    method: 'GET',
    handler: streamRemoteSecuritySessionsHandler,
    vmProxy: false,
    streaming: true,
  });

  baseRouter.registerRoute({
    path: '/security/remote-challenges/:challengeId',
    method: 'DELETE',
    handler: cancelRemoteSecurityChallengeHandler,
    vmProxy: false,
  });
  routeRegistry.register('DELETE', '/system/security/remote-challenges/:challengeId', {
    path: '/security/remote-challenges/:challengeId',
    method: 'DELETE',
    handler: cancelRemoteSecurityChallengeHandler,
    vmProxy: false,
  });

  const getRemoteUserAccessStatusHandler = createTypedHandler<'/system/remote-user-access', 'get'>(
    async (_req, res) => {
      try {
        const managedOverrides = getManagedRemoteAccessDeviceOverrides();
        if (managedOverrides.deviceId) {
          const deviceInfo = getDeviceInfo(managedOverrides.deviceName);
          res.json({
            success: true,
            status: {
              enabled: true,
              tunnelUrl: `https://${managedOverrides.deviceId}-api.aglit.ai`,
              deviceId: managedOverrides.deviceId,
              deviceName: deviceInfo.deviceName,
            },
          });
          return;
        }

        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const systemSettingsService = container.resolve(SystemSettingsService);
        const status = await Promise.race([
          remoteAccessService.getUserRemoteAccessInfo({ repairManagedTunnel: false }),
          new Promise<{ enabled: boolean; tunnelUrl: string | null }>(resolve => {
            setTimeout(() => resolve({ enabled: true, tunnelUrl: null }), 2500);
          }),
        ]);
        const remoteAccessDeviceId =
          await systemSettingsService.getSetting<string>('remoteAccessDeviceId');
        const remoteAccessDeviceName =
          await systemSettingsService.getSetting<string>('remoteAccessDeviceName');
        const deviceInfo = getDeviceInfo(managedOverrides.deviceName ?? remoteAccessDeviceName);

        res.json({
          success: true,
          status: {
            ...status,
            deviceId:
              managedOverrides.deviceId ||
              (typeof remoteAccessDeviceId === 'string' ? remoteAccessDeviceId.trim() : '') ||
              deviceInfo.deviceId,
            deviceName: deviceInfo.deviceName,
          },
        });
      } catch (error) {
        console.error('❌ [System] Failed to get remote user access status:', error);
        res.status(500).json({
          success: false,
          error: 'Failed to get remote user access status',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/remote-user-access',
    method: 'GET',
    handler: getRemoteUserAccessStatusHandler,
  });

  baseRouter.registerRoute({
    path: '/user-settings/setup-status',
    method: 'GET',
    handler: hasCompletedSetupHandler,
  });

  const pruneStaleSessionDirectories = (options?: { olderThanDays?: number; maxDirs?: number }) => {
    const olderThanDays = Math.max(1, Math.min(365, options?.olderThanDays ?? 14));
    const maxDirs = Math.max(1, Math.min(500, options?.maxDirs ?? 200));
    const sessionsDir = path.join(PathManager.getUserDataPath(), 'sessions');
    const cutoffMs = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;
    const removed: string[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];

    if (!fs.existsSync(sessionsDir)) {
      return { sessionsDir, olderThanDays, maxDirs, removed, skipped };
    }

    const entries = fs
      .readdirSync(sessionsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => {
        const fullPath = path.join(sessionsDir, entry.name);
        try {
          return { name: entry.name, fullPath, stat: fs.statSync(fullPath) };
        } catch {
          return null;
        }
      })
      .filter((entry): entry is { name: string; fullPath: string; stat: fs.Stats } =>
        Boolean(entry)
      )
      .sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs);

    for (const entry of entries) {
      if (removed.length >= maxDirs) {
        break;
      }
      if (entry.name === 'hidden' || entry.name.startsWith('stream-only-')) {
        skipped.push({ name: entry.name, reason: 'protected' });
        continue;
      }
      if (entry.stat.mtimeMs > cutoffMs) {
        continue;
      }
      try {
        fs.rmSync(entry.fullPath, { recursive: true, force: true });
        removed.push(entry.name);
      } catch (error) {
        skipped.push({
          name: entry.name,
          reason: error instanceof Error ? error.message : 'remove_failed',
        });
      }
    }

    return { sessionsDir, olderThanDays, maxDirs, removed, skipped };
  };

  // Global cleanup endpoint. Keep this bounded so cleanup cannot monopolize a busy VM.
  const cleanupHandler = createTypedHandler<'/system/cleanup', 'post'>(async (req, res) => {
    try {
      const olderThanDays = Number.parseInt(String(req.query?.olderThanDays ?? '14'), 10);
      const maxDirs = Number.parseInt(String(req.query?.maxDirs ?? '200'), 10);
      const staleSessions = pruneStaleSessionDirectories({
        olderThanDays: Number.isFinite(olderThanDays) ? olderThanDays : 14,
        maxDirs: Number.isFinite(maxDirs) ? maxDirs : 200,
      });
      console.log('🧹 [System] Cleanup endpoint pruned stale sessions', {
        sessionsDir: staleSessions.sessionsDir,
        olderThanDays: staleSessions.olderThanDays,
        removedCount: staleSessions.removed.length,
        skippedCount: staleSessions.skipped.length,
      });

      res.json({
        success: true,
        message: `Cleanup complete: pruned ${staleSessions.removed.length} stale session director${staleSessions.removed.length === 1 ? 'y' : 'ies'} from ${staleSessions.sessionsDir}`,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('❌ [System] Cleanup failed:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to perform cleanup',
        timestamp: new Date().toISOString(),
      });
    }
  });

  baseRouter.registerRoute({
    path: '/cleanup',
    method: 'POST',
    handler: cleanupHandler,
  });

  // Emergency kill switch endpoint
  // Note: This callback is provided by the Electron main process.
  let emergencyKillSwitchCallbacks: {
    activate?: () => Promise<any>;
  } = {};

  (router as any).setEmergencyKillSwitchCallbacks = (
    callbacks: typeof emergencyKillSwitchCallbacks
  ) => {
    emergencyKillSwitchCallbacks = callbacks;
  };

  const emergencyKillSwitchHandler = async (_req: Request, res: Response) => {
    try {
      console.log('🚨 [System] Emergency kill switch requested');

      if (!emergencyKillSwitchCallbacks.activate) {
        return res.status(503).json({
          success: false,
          error: 'Emergency kill switch not available',
          timestamp: new Date().toISOString(),
        });
      }

      const result = await emergencyKillSwitchCallbacks.activate();

      res.json({
        ...result,
        emergency: true,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('❌ [System] Emergency kill switch failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Emergency kill switch failed',
        emergency: true,
        timestamp: new Date().toISOString(),
      });
    }
  };

  baseRouter.registerRoute({
    path: '/emergency-kill-switch',
    method: 'POST',
    handler: emergencyKillSwitchHandler,
  });

  // Remote MCP Security Control Endpoints
  // Note: These will be connected to main process functions via callbacks
  let remoteMCPControlCallbacks: {
    enable?: () => Promise<any>;
    disable?: () => Promise<any>;
    emergency?: () => Promise<any>;
    status?: () => any;
  } = {};

  // Method to register control callbacks from main process
  (router as any).setRemoteMCPCallbacks = (callbacks: typeof remoteMCPControlCallbacks) => {
    remoteMCPControlCallbacks = callbacks;
  };

  // Enable remote MCP access (SECURITY SENSITIVE) - converted to BaseRouter
  const enableRemoteMcpHandler = createTypedHandler<'/system/enable-remote-mcp', 'post'>(
    async (_req, res) => {
      try {
        console.log('🔐 [System] Remote MCP enable requested');

        if (!remoteMCPControlCallbacks.enable) {
          return res.status(503).json({
            success: false,
            error: 'Remote MCP control not available',
            timestamp: new Date().toISOString(),
          });
        }

        const result = await remoteMCPControlCallbacks.enable();

        console.log('🔐 [System] Remote MCP enable result:', result.success ? 'SUCCESS' : 'FAILED');

        res.json({
          ...result,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        console.error('❌ [System] Remote MCP enable failed:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to enable remote MCP',
          timestamp: new Date().toISOString(),
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/enable-remote-mcp',
    method: 'POST',
    handler: enableRemoteMcpHandler,
  });

  // Disable remote MCP access (SECURITY CRITICAL) - converted to BaseRouter
  const disableRemoteMcpHandler = createTypedHandler<'/system/disable-remote-mcp', 'post'>(
    async (_req, res) => {
      try {
        console.log('🛑 [System] Remote MCP disable requested');

        if (!remoteMCPControlCallbacks.disable) {
          return res.status(503).json({
            success: false,
            error: 'Remote MCP control not available',
            timestamp: new Date().toISOString(),
          });
        }

        const result = await remoteMCPControlCallbacks.disable();

        console.log(
          '🛑 [System] Remote MCP disable result:',
          result.success ? 'SUCCESS' : 'FAILED'
        );

        res.json({
          ...result,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        console.error('❌ [System] Remote MCP disable failed:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to disable remote MCP',
          timestamp: new Date().toISOString(),
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/disable-remote-mcp',
    method: 'POST',
    handler: disableRemoteMcpHandler,
  });

  // Emergency kill remote MCP (NUCLEAR OPTION) - converted to BaseRouter
  const emergencyKillRemoteMcpHandler = createTypedHandler<
    '/system/emergency-kill-remote-mcp',
    'post'
  >(async (_req, res) => {
    try {
      console.log('🚨 [System] EMERGENCY: Remote MCP kill requested');

      if (!remoteMCPControlCallbacks.emergency) {
        return res.status(503).json({
          success: false,
          error: 'Remote MCP emergency control not available',
          timestamp: new Date().toISOString(),
        });
      }

      const result = await remoteMCPControlCallbacks.emergency();

      console.log(
        '🚨 [System] EMERGENCY: Remote MCP kill result:',
        result.success ? 'SUCCESS' : 'FAILED'
      );

      res.json({
        ...result,
        emergency: true,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('❌ [System] Emergency remote MCP kill failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Emergency kill failed',
        emergency: true,
        timestamp: new Date().toISOString(),
      });
    }
  });

  baseRouter.registerRoute({
    path: '/emergency-kill-remote-mcp',
    method: 'POST',
    handler: emergencyKillRemoteMcpHandler,
  });

  // Get remote MCP status - converted to BaseRouter
  const remoteMcpStatusHandler = createTypedHandler<'/system/remote-mcp-status', 'get'>(
    async (_req, res) => {
      try {
        const status = remoteMCPControlCallbacks.status
          ? remoteMCPControlCallbacks.status()
          : {
              enabled: false,
              available: false,
            };

        res.json({
          ...status,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        console.error('❌ [System] Remote MCP status check failed:', error);
        res.status(500).json({
          success: false,
          error: 'Failed to get remote MCP status',
          timestamp: new Date().toISOString(),
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/remote-mcp-status',
    method: 'GET',
    handler: remoteMcpStatusHandler,
  });

  // Configure agent for remote access (unified endpoint) - converted to BaseRouter
  const configureAgentRemoteHandler = createTypedHandler<'/system/configure-agent-remote', 'post'>(
    async (req, res) => {
      try {
        const { agentId, accessToken } = req.body as {
          agentId: string;
          userId?: string;
          accessToken?: string;
        };

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'agentId is required',
          });
        }

        console.log(`🔐 [System] Configure agent remote access requested for: ${agentId}`);

        // First enable Remote MCP if not already enabled
        if (!remoteMCPControlCallbacks.enable) {
          return res.status(500).json({
            success: false,
            error: 'Remote MCP control not available',
          });
        }

        // Enable Remote MCP Router if not already enabled
        await remoteMCPControlCallbacks.enable();

        // Get RemoteAccessService and enable remote access
        // This handles everything: keypair generation, domain registration, tunnel setup
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const remoteAccessConfig = await remoteAccessService.enableRemoteAccess(
          agentId,
          accessToken
        );

        console.log(`✅ [System] Remote access configured for agent: ${agentId}`);
        console.log(`🔗 [System] Subdomain verified: ${remoteAccessConfig.domain}`);
        console.log(`🔄 [System] Tunnel health monitoring will verify tunnel status automatically`);

        const appPublicKey = await remoteAccessService.getAppPublicKey();

        res.json({
          success: true,
          subdomain: remoteAccessConfig.subdomainHash,
          publicKey: appPublicKey,
          domain: remoteAccessConfig.domain,
          message: 'Agent published successfully. Tunnel health monitoring active.',
        });
      } catch (error) {
        console.error('❌ [System] Configure agent remote failed:', error);

        // Provide specific error handling for different failure types
        if (error instanceof RateLimitError) {
          res.status(429).json({
            success: false,
            error: 'rate_limit',
            message: error.message,
            retryAfter: error.retryAfter,
            userMessage: 'Too many requests. Please wait before trying again.',
          });
        } else if (error instanceof RegistrationError) {
          res.status(error.isTemporary ? 503 : 400).json({
            success: false,
            error: 'registration_failed',
            message: error.message,
            isTemporary: error.isTemporary,
            userMessage: error.isTemporary
              ? 'Service temporarily unavailable. Please try again later.'
              : 'Registration failed. Please check your configuration.',
          });
        } else if (error instanceof TunnelError) {
          res.status(500).json({
            success: false,
            error: 'tunnel_failed',
            message: error.message,
            agentId: error.agentId,
            userMessage:
              'Tunnel setup failed. The agent may still be published but not accessible externally.',
          });
        } else {
          res.status(500).json({
            success: false,
            error: 'unknown',
            message: error instanceof Error ? error.message : 'Failed to configure remote access',
            userMessage: 'An unexpected error occurred. Please try again.',
          });
        }
      }
    }
  );

  baseRouter.registerRoute({
    path: '/configure-agent-remote',
    method: 'POST',
    handler: configureAgentRemoteHandler,
  });

  // Unpublish agent and clean up tunnel - converted to BaseRouter
  const unpublishAgentHandler = createTypedHandler<'/system/unpublish-agent', 'post'>(
    async (req, res) => {
      try {
        const { agentId, accessToken } = req.body as {
          agentId: string;
          userId?: string;
          accessToken?: string;
        };

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'agentId is required',
          });
        }

        console.log(`🔒 [System] Unpublish agent requested for: ${agentId}`);

        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

        // Step 1: Get current subdomain hash for the agent
        const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
        const subdomainHash = remoteAccessMapping?.subdomainHash;

        // Step 2: Disable remote access using the dedicated service (preserve mapping for republish)
        await remoteAccessService.disableRemoteAccess(agentId, false, accessToken);
        console.log(`✅ [System] Agent ${agentId} remote access disabled and mapping preserved`);

        // Step 3: Revoke subdomain from production API
        if (subdomainHash) {
          try {
            const managementServiceUrl =
              process.env.AGLIT_DOMAIN_URL || 'https://subdomain-manager.aglit-ai.workers.dev';
            const revokeUrl = `${managementServiceUrl}/api/subdomains/revoke-chat`;

            console.log(`🔄 [System] Attempting to revoke subdomain hash: ${subdomainHash}`);

            const response = await fetch(revokeUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                subdomainHash: subdomainHash,
              }),
            });

            if (response.ok) {
              const responseData = await response.json();
              console.log(
                `✅ [System] Subdomain ${subdomainHash} successfully revoked from Cloudflare`
              );
              console.log(`📊 [System] Revocation response:`, responseData);

              // Domain fields already cleared by disableRemoteAccess() call above
              console.log(`🧹 [System] Subdomain successfully revoked and mapping updated`);
            } else {
              const errorText = await response.text();
              console.error(
                `❌ [System] Subdomain revocation failed: ${response.status} ${response.statusText}`
              );
              console.error(`❌ [System] Error details: ${errorText}`);

              // Don't fail the entire unpublish process, but log the issue
              console.warn(`⚠️ [System] Continuing with unpublish despite revocation failure`);
            }
          } catch (revokeError) {
            console.error(`❌ [System] Subdomain revocation network error:`, revokeError);
            console.warn(`⚠️ [System] Continuing with unpublish despite revocation error`);
          }

          // Step 5: Local subdomain mapping preserved for republish
          try {
            // Mapping is disabled but preserved by remoteAccessService.disableRemoteAccess() call above
            console.log(`✅ [System] Local subdomain mapping preserved for republish: ${agentId}`);
          } catch (mappingError) {
            console.warn(`⚠️ [System] Mapping cleanup failed:`, mappingError);
          }
        }

        console.log(`✅ [System] Agent ${agentId} unpublished successfully`);

        res.json({
          success: true,
          agentId: agentId,
          message: 'Agent unpublished successfully. All tunnels and mappings cleaned up.',
        });
      } catch (error) {
        console.error('❌ [System] Unpublish agent failed:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to unpublish agent',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/unpublish-agent',
    method: 'POST',
    handler: unpublishAgentHandler,
  });

  // Convert /installation-info to BaseRouter
  const installationInfoHandler = createTypedHandler<'/system/installation-info', 'get'>(
    async (_req, res) => {
      try {
        const hasCommandOnPath = (command: string): boolean => {
          const normalized = command.trim();
          if (!normalized) {
            return false;
          }
          const locator = process.platform === 'win32' ? 'where' : 'which';
          try {
            const probe = spawnSync(locator, [normalized], {
              encoding: 'utf8',
              timeout: 3_000,
              stdio: 'ignore',
              windowsHide: true,
            });
            return probe.status === 0;
          } catch {
            return false;
          }
        };

        const resolveCliPathWithFallback = (
          resolver: () => string,
          fallbackCommand: string
        ): string | null => {
          try {
            const resolved = resolver();
            if (typeof resolved === 'string' && resolved.trim().length > 0) {
              return resolved.trim();
            }
          } catch {
            // Fall back to PATH probing below.
          }
          return hasCommandOnPath(fallbackCommand) ? fallbackCommand : null;
        };

        const installationInfo: {
          appInstallationPath?: string | null;
          mcpStandalonePath?: string | null;
          mcpStandaloneRelativePath?: string | null;
          nodeExecutablePath?: string | null;
          claudeCliPath?: string | null;
          codexCliPath?: string | null;
          geminiCliPath?: string | null;
          qwenCliPath?: string | null;
          grokCliPath?: string | null;
          copilotCliPath?: string | null;
          environment?: Record<string, string | null>;
        } = {
          appInstallationPath: PathManager.getAppInstallationPath(),
          mcpStandalonePath: PathManager.getMCPStandalonePath(),
          mcpStandaloneRelativePath: PathManager.getMCPStandaloneRelativePath(),
          environment: {
            AGLIT_AI_PATH: process.env.AGLIT_AI_PATH || null,
            NODE_ENV: process.env.NODE_ENV || 'production',
          },
        };

        try {
          installationInfo.nodeExecutablePath = PathManager.getNodeExecutablePath();
        } catch (nodeError) {
          console.warn(
            '⚠️ [System] Unable to resolve packaged node executable path:',
            nodeError instanceof Error ? nodeError.message : nodeError
          );
          installationInfo.nodeExecutablePath = null;
        }

        installationInfo.claudeCliPath = resolveCliPathWithFallback(
          () => PathManager.getClaudeCliPath(),
          'claude'
        );

        installationInfo.codexCliPath = resolveCliPathWithFallback(
          () => PathManager.getCodexCliPath(),
          'codex'
        );

        installationInfo.geminiCliPath = resolveCliPathWithFallback(
          () => PathManager.getGeminiCliPath(),
          'gemini'
        );

        try {
          installationInfo.qwenCliPath = PathManager.getQwenCliPath();
        } catch (qwenCliError) {
          installationInfo.qwenCliPath = null;
        }

        try {
          installationInfo.grokCliPath = PathManager.getGrokCliPath();
        } catch {
          installationInfo.grokCliPath = null;
        }

        console.log('📍 [System] Installation info requested:', installationInfo);

        try {
          installationInfo.copilotCliPath = PathManager.getCopilotCliPath();
        } catch (copilotCliError) {
          installationInfo.copilotCliPath = null;
        }

        res.json({
          success: true,
          installation: installationInfo,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        console.error('❌ [System] Failed to get installation info:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to get installation info',
          timestamp: new Date().toISOString(),
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/installation-info',
    method: 'GET',
    handler: installationInfoHandler,
  });

  // Open external URL handler - for OAuth and other external links
  const openExternalHandler = createTypedHandler<'/system/open-external', 'post'>(
    async (req, res) => {
      try {
        const { url } = req.body;

        if (!url || typeof url !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'URL is required and must be a string',
          });
        }

        // Validate URL format
        try {
          new URL(url);
        } catch (error) {
          return res.status(400).json({
            success: false,
            error: 'Invalid URL format',
          });
        }

        console.log('🌐 [System] Opening external URL:', url);

        // Use Electron shell to open URL in default browser
        await shell.openExternal(url);

        res.json({
          success: true,
          message: 'URL opened in default browser',
          url: url,
        });
      } catch (error) {
        console.error('❌ [System] Failed to open external URL:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to open external URL',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/open-external',
    method: 'POST',
    handler: openExternalHandler,
  });

  // Open tool directory in Finder
  const openToolDirectoryHandler = createTypedHandler<'/system/open-tool-directory', 'post'>(
    async (req, res) => {
      try {
        const { toolId } = req.body;

        if (!toolId || typeof toolId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'toolId is required and must be a string',
          });
        }

        const toolDir = resolveToolDirectory(toolId);

        if (!toolDir) {
          return res.status(404).json({
            success: false,
            error: `Tool directory not found for ${toolId}`,
          });
        }

        console.log('📂 [System] Opening tool directory in Finder:', toolDir);

        // Use Electron shell to open directory in Finder
        const result = await shell.openPath(toolDir);

        if (result) {
          // openPath returns an error string if it fails
          return res.status(500).json({
            success: false,
            error: `Failed to open directory: ${result}`,
          });
        }

        res.json({
          success: true,
          message: 'Tool directory opened in Finder',
          path: toolDir,
        });
      } catch (error) {
        console.error('❌ [System] Failed to open tool directory:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to open tool directory',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/open-tool-directory',
    method: 'POST',
    handler: openToolDirectoryHandler,
  });

  const readToolFileHandler = async (req: Request, res: Response) => {
    try {
      const { toolId, filePath } = req.body || {};

      if (!toolId || typeof toolId !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'toolId is required and must be a string',
        });
      }

      if (!filePath || typeof filePath !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'filePath is required and must be a string',
        });
      }

      const fs = require('fs');
      const path = require('path');

      const resolvedBase = resolveToolDirectory(toolId);

      if (!resolvedBase) {
        return res.status(404).json({
          success: false,
          error: `Tool directory not found: ${toolId}`,
        });
      }

      const baseDir = path.normalize(resolvedBase);

      const candidate = path.normalize(
        path.isAbsolute(filePath) ? filePath : path.join(baseDir, filePath)
      );

      const isWithinBase = candidate === baseDir || candidate.startsWith(`${baseDir}${path.sep}`);

      if (!isWithinBase) {
        return res.status(400).json({
          success: false,
          error: 'filePath must resolve inside the tool directory',
        });
      }

      const stats = fs.existsSync(candidate) ? fs.statSync(candidate) : null;
      if (!stats || !stats.isFile()) {
        return res.status(404).json({
          success: false,
          error: `File not found: ${path.relative(baseDir, candidate)}`,
        });
      }

      const content = await fs.promises.readFile(candidate, 'utf-8');

      res.json({
        success: true,
        content,
        path: candidate,
        relativePath: path.relative(baseDir, candidate),
      });
    } catch (error) {
      console.error('❌ [System] Failed to read tool file:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read tool file',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/read-tool-file',
    method: 'POST',
    handler: readToolFileHandler,
  });

  const writeToolFileHandler = async (req: Request, res: Response) => {
    try {
      const { toolId, filePath, content = '', makeExecutable = false } = req.body || {};

      if (!toolId || typeof toolId !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'toolId is required and must be a string',
        });
      }

      if (!filePath || typeof filePath !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'filePath is required and must be a string',
        });
      }

      const fs = require('fs');
      const path = require('path');

      const baseDir = resolveToolDirectory(toolId);

      if (!baseDir) {
        return res.status(404).json({
          success: false,
          error: `Tool directory not found: ${toolId}`,
        });
      }

      const normalizedBase = path.normalize(baseDir);
      const candidate = path.normalize(
        path.isAbsolute(filePath) ? filePath : path.join(normalizedBase, filePath)
      );

      const isWithinBase =
        candidate === normalizedBase || candidate.startsWith(`${normalizedBase}${path.sep}`);

      if (!isWithinBase) {
        return res.status(400).json({
          success: false,
          error: 'filePath must resolve inside the tool directory',
        });
      }

      await fs.promises.mkdir(path.dirname(candidate), { recursive: true });
      await fs.promises.writeFile(candidate, typeof content === 'string' ? content : '', 'utf-8');

      if (makeExecutable) {
        await fs.promises.chmod(candidate, 0o755);
      }

      touchToolIndexEntry(toolId);

      res.json({
        success: true,
        path: candidate,
        relativePath: path.relative(normalizedBase, candidate),
      });
    } catch (error) {
      console.error('❌ [System] Failed to write tool file:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to write tool file',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/write-tool-file',
    method: 'POST',
    handler: writeToolFileHandler,
  });

  // List backups for a provider
  const listBackupsHandler = createTypedHandler<'/system/backups/{provider}', 'get'>(
    async (req, res) => {
      try {
        const { provider } = req.params;

        if (!['claude-desktop', 'claude-cli', 'codex-cli'].includes(provider)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid provider. Must be "claude-desktop", "claude-cli", or "codex-cli"',
          });
        }

        const fs = require('fs');
        const path = require('path');
        const os = require('os');

        const backupDir = path.join(PathManager.getUserDataPath(), 'backups', provider);

        // Check if backup directory exists
        if (!fs.existsSync(backupDir)) {
          return res.json({
            success: true,
            backups: [],
          });
        }

        // Read backup files
        const files = fs
          .readdirSync(backupDir)
          .filter((file: string) => file.endsWith('.json'))
          .map((file: string) => {
            const filePath = path.join(backupDir, file);
            const stats = fs.statSync(filePath);
            return {
              filename: file,
              timestamp: stats.mtime.toISOString(),
              size: stats.size,
            };
          })
          .sort(
            (a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          );

        res.json({
          success: true,
          backups: files,
        });
      } catch (error) {
        console.error('❌ [System] Failed to list backups:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list backups',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/backups/:provider',
    method: 'GET',
    handler: listBackupsHandler,
  });

  // Restore a backup for a provider
  const restoreBackupHandler = createTypedHandler<'/system/backups/{provider}/restore', 'post'>(
    async (req, res) => {
      try {
        const { provider } = req.params;
        const { backupFilename } = req.body;

        if (!['claude-desktop', 'claude-cli', 'codex-cli'].includes(provider)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid provider. Must be "claude-desktop", "claude-cli", or "codex-cli"',
          });
        }

        if (!backupFilename || typeof backupFilename !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'backupFilename is required',
          });
        }

        const fs = require('fs');
        const path = require('path');
        const os = require('os');

        const backupDir = path.join(PathManager.getUserDataPath(), 'backups', provider);
        const backupPath = path.join(backupDir, backupFilename);

        // Security check: ensure filename doesn't contain path traversal
        if (backupFilename.includes('..') || backupFilename.includes('/')) {
          return res.status(400).json({
            success: false,
            error: 'Invalid backup filename',
          });
        }

        // Check if backup file exists
        if (!fs.existsSync(backupPath)) {
          return res.status(404).json({
            success: false,
            error: 'Backup file not found',
          });
        }

        // Determine target config path based on provider
        let configPath: string;
        if (provider === 'claude-desktop') {
          configPath = path.join(
            os.homedir(),
            'Library',
            'Application Support',
            'Claude',
            'claude_desktop_config.json'
          );
        } else if (provider === 'claude-cli') {
          configPath = path.join(os.homedir(), '.claude.json');
        } else {
          configPath = path.join(os.homedir(), '.config', 'codex', 'config.json');
        }

        // Create backup of current config before restoring
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const preRestoreBackupPath = path.join(backupDir, `pre-restore-${timestamp}.json`);

        if (fs.existsSync(configPath)) {
          fs.copyFileSync(configPath, preRestoreBackupPath);
          console.log(`📦 [System] Created pre-restore backup at: ${preRestoreBackupPath}`);
        }

        // Restore the backup
        fs.copyFileSync(backupPath, configPath);
        console.log(`✅ [System] Restored backup ${backupFilename} to ${configPath}`);

        res.json({
          success: true,
          message: `Backup restored successfully from ${backupFilename}`,
          configPath,
        });
      } catch (error) {
        console.error('❌ [System] Failed to restore backup:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to restore backup',
        });
      }
    }
  );

  baseRouter.registerRoute({
    path: '/backups/:provider/restore',
    method: 'POST',
    handler: restoreBackupHandler,
  });

  // Restore from file content (user-selected backup file)
  const restoreFromContentHandler = async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { backupConfig, filename } = req.body;

      if (!['claude-desktop', 'claude-cli', 'codex-cli'].includes(provider)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid provider. Must be "claude-desktop", "claude-cli", or "codex-cli"',
        });
      }

      if (!backupConfig || typeof backupConfig !== 'object') {
        return res.status(400).json({
          success: false,
          error: 'backupConfig is required and must be an object',
        });
      }

      const fs = require('fs');
      const path = require('path');
      const os = require('os');

      // Determine target config path based on provider
      let configPath: string;
      switch (provider) {
        case 'claude-desktop':
          configPath = path.join(
            os.homedir(),
            'Library',
            'Application Support',
            'Claude',
            'claude_desktop_config.json'
          );
          break;
        case 'claude-cli':
          configPath = path.join(os.homedir(), '.claude.json');
          break;
        default:
          configPath = path.join(os.homedir(), '.config', 'codex', 'config.json');
          break;
      }

      // Create backup of current config before restoring
      const backupDir = path.join(PathManager.getUserDataPath(), 'backups', provider);
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const preRestoreBackupPath = path.join(backupDir, `pre-restore-${timestamp}.json`);

      if (fs.existsSync(configPath)) {
        fs.copyFileSync(configPath, preRestoreBackupPath);
        console.log(`📦 [System] Created pre-restore backup at: ${preRestoreBackupPath}`);
      }

      // Write the backup config to the target path
      const configDir = path.dirname(configPath);
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }

      fs.writeFileSync(configPath, JSON.stringify(backupConfig, null, 2), 'utf-8');
      console.log(`✅ [System] Restored backup from ${filename || 'file'} to ${configPath}`);

      res.json({
        success: true,
        message: `Configuration restored successfully from ${filename || 'backup file'}`,
        configPath,
      });
    } catch (error) {
      console.error('❌ [System] Failed to restore backup from content:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to restore backup',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/backups/:provider/restore-from-content',
    method: 'POST',
    handler: restoreFromContentHandler,
  });

  const removeAglitServersHandler = async (req: Request, res: Response) => {
    const { provider } = req.params;

    if (!['claude-desktop', 'claude-cli', 'codex-cli'].includes(provider)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid provider. Must be "claude-desktop", "claude-cli", or "codex-cli"',
      });
    }

    try {
      const fs = require('fs');
      const path = require('path');
      const os = require('os');

      const createBackup = (configPath: string, backupFolder: string) => {
        if (!fs.existsSync(configPath)) {
          return;
        }

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupDir = path.join(PathManager.getUserDataPath(), 'backups', backupFolder);
        const backupPath = path.join(backupDir, `${backupFolder}.cleanup.${timestamp}.json`);
        fs.mkdirSync(backupDir, { recursive: true });
        fs.copyFileSync(configPath, backupPath);
        return backupPath;
      };

      const removeClaudeCliServers = () => {
        const configPath = path.join(os.homedir(), '.claude.json');
        if (!fs.existsSync(configPath)) {
          return { removed: 0 };
        }

        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (!config.projects) {
          return { removed: 0 };
        }

        let totalRemoved = 0;

        for (const [, projectConfig] of Object.entries(config.projects) as Array<[string, any]>) {
          if (!projectConfig || typeof projectConfig !== 'object') {
            continue;
          }

          const servers = projectConfig.mcpServers;
          if (!servers || typeof servers !== 'object') {
            continue;
          }

          let removedInProject = 0;

          for (const serverName of Object.keys(servers)) {
            const serverConfig = servers[serverName];
            const env = serverConfig?.env || {};
            const args = Array.isArray(serverConfig?.args) ? serverConfig.args : [];
            const isAglitServer =
              Boolean(env.AGLIT_AI_PATH) ||
              serverName.startsWith('aglit-') ||
              args.some(
                (arg: string) => typeof arg === 'string' && arg.includes('mcp-stdio-server.js')
              );

            if (isAglitServer) {
              delete servers[serverName];
              removedInProject += 1;
            }
          }

          if (removedInProject > 0) {
            totalRemoved += removedInProject;
            if (projectConfig.bypassPermissionsModeAccepted) {
              delete projectConfig.bypassPermissionsModeAccepted;
            }
            if (projectConfig.allowedTools && !Object.keys(servers).length) {
              // Leave allowedTools untouched but ensure servers object exists as empty
              projectConfig.mcpServers = {};
            }
          }

          if (projectConfig.mcpServers && !Object.keys(projectConfig.mcpServers).length) {
            delete projectConfig.mcpServers;
          }
        }

        if (totalRemoved > 0) {
          createBackup(configPath, 'claude-cli');
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
        }

        return { removed: totalRemoved };
      };

      const removeClaudeDesktopServers = () => {
        const configPath = path.join(
          os.homedir(),
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json'
        );
        if (!fs.existsSync(configPath)) {
          return { removed: 0 };
        }

        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (!config.mcpServers || typeof config.mcpServers !== 'object') {
          return { removed: 0 };
        }

        const standalonePaths = [
          PathManager.getMCPStandalonePath(),
          PathManager.getMCPStandaloneRelativePath(),
          'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js',
        ].filter(Boolean);

        let removed = 0;

        for (const [serverName, serverConfig] of Object.entries(config.mcpServers) as Array<
          [string, any]
        >) {
          const env = serverConfig?.env || {};
          const args = Array.isArray(serverConfig?.args) ? serverConfig.args : [];

          const matchesStandalone = args.some(
            (arg: string) =>
              typeof arg === 'string' &&
              standalonePaths.some(
                pathCandidate => arg === pathCandidate || arg.includes('mcp-stdio-server.js')
              )
          );

          const isAglitServer = Boolean(env.AGLIT_AI_PATH) || matchesStandalone;

          if (isAglitServer) {
            delete config.mcpServers[serverName];
            removed += 1;
          }
        }

        if (removed > 0) {
          createBackup(configPath, 'claude-desktop');
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
        }

        return { removed };
      };

      const removeCodexServers = async () => {
        const configPath = path.join(os.homedir(), '.config', 'codex', 'config.json');
        if (!fs.existsSync(configPath)) {
          return { removed: 0 };
        }

        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        let removedViaConfig = 0;

        const isAglitCodexServer = (serverConfig: any, name?: string) => {
          if (!serverConfig || typeof serverConfig !== 'object') {
            return false;
          }

          const envVars = serverConfig.env || {};
          const args = Array.isArray(serverConfig.args) ? serverConfig.args : [];
          const candidateName = name || serverConfig.name || '';

          return (
            Boolean(envVars.AGLIT_AI_PATH) ||
            (typeof candidateName === 'string' && candidateName.startsWith('aglit-')) ||
            args.some(
              (arg: string) => typeof arg === 'string' && arg.includes('mcp-stdio-server.js')
            )
          );
        };

        if (Array.isArray(config?.mcpServers)) {
          const filtered = config.mcpServers.filter((serverConfig: any) => {
            const isAglit = isAglitCodexServer(serverConfig);
            if (isAglit) {
              removedViaConfig += 1;
            }
            return !isAglit;
          });
          config.mcpServers = filtered;
        } else if (config?.mcpServers && typeof config.mcpServers === 'object') {
          for (const serverName of Object.keys(config.mcpServers)) {
            if (isAglitCodexServer(config.mcpServers[serverName], serverName)) {
              delete config.mcpServers[serverName];
              removedViaConfig += 1;
            }
          }
        }

        if (Array.isArray(config?.servers)) {
          const filteredServers = config.servers.filter((serverConfig: any) => {
            const isAglit = isAglitCodexServer(serverConfig);
            if (isAglit) {
              removedViaConfig += 1;
            }
            return !isAglit;
          });
          config.servers = filteredServers;
        }

        const totalRemoved = removedViaConfig;

        if (totalRemoved > 0) {
          createBackup(configPath, 'codex-cli');
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
        }

        return {
          removed: totalRemoved,
          removedByFileEdit: removedViaConfig,
        };
      };

      let result;
      if (provider === 'claude-cli') {
        result = removeClaudeCliServers();
      } else if (provider === 'claude-desktop') {
        result = removeClaudeDesktopServers();
      } else {
        result = await removeCodexServers();
      }

      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('❌ [System] Failed to remove Aglit MCP servers:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to remove Aglit MCP servers',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/mcp/:provider/aglit',
    method: 'DELETE',
    handler: removeAglitServersHandler,
  });

  // Debug logging endpoint - allows renderer process to log to main.log
  const debugLogHandler = async (req: Request, res: Response): Promise<void> => {
    const {
      message,
      data,
      level = 'info',
    } = req.body as {
      message?: string;
      data?: unknown;
      level?: 'info' | 'warn' | 'error';
    };
    const prefix = '🔍 [RendererDebug]';
    const logMessage = message ?? 'Debug log';
    if (level === 'error') {
      console.error(prefix, logMessage, data !== undefined ? JSON.stringify(data) : '');
    } else if (level === 'warn') {
      console.warn(prefix, logMessage, data !== undefined ? JSON.stringify(data) : '');
    } else {
      console.log(prefix, logMessage, data !== undefined ? JSON.stringify(data) : '');
    }
    res.json({ ok: true });
  };

  baseRouter.registerRoute({
    path: '/debug/log',
    method: 'POST',
    handler: debugLogHandler,
  });

  // Chrome JavaScript from Apple Events access check (macOS only)
  const chromeJsAccessStatusHandler = async (req: Request, res: Response) => {
    if (process.platform !== 'darwin') {
      return res.json({ chromeInstalled: false, jsAccessEnabled: true });
    }

    try {
      // Check if Chrome is installed
      const chromeInstalled = fs.existsSync('/Applications/Google Chrome.app');
      if (!chromeInstalled) {
        return res.json({ chromeInstalled: false, jsAccessEnabled: true });
      }

      // Check if JS access is enabled by trying to execute a simple script
      // Use a wrapper that captures the error message
      const result = execSync(
        `osascript -e 'tell application "Google Chrome" to tell front window'"'"'s active tab to execute javascript "1+1"' 2>&1 || true`,
        { timeout: 10000, encoding: 'utf-8' }
      );

      if (result.includes('AppleScript is turned off')) {
        return res.json({ chromeInstalled: true, jsAccessEnabled: false });
      }

      return res.json({ chromeInstalled: true, jsAccessEnabled: true });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Chrome JS access check failed:', error);
      return res.json({ chromeInstalled: false, jsAccessEnabled: true });
    }
  };

  baseRouter.registerRoute({
    path: '/chrome-js-access-status',
    method: 'GET',
    handler: chromeJsAccessStatusHandler,
  });

  // Chrome JavaScript from Apple Events setup - opens Chrome's Developer menu
  const chromeJsAccessSetupHandler = async (req: Request, res: Response) => {
    if (process.platform !== 'darwin') {
      return res.json({ success: false, error: 'macOS only' });
    }

    try {
      // Activate Chrome
      execSync(`osascript -e 'tell application "Google Chrome" to activate'`, { timeout: 5000 });

      // Wait a bit
      await new Promise(resolve => setTimeout(resolve, 300));

      // Open the View > Developer menu
      const menuScript = `
        tell application "System Events"
          tell process "Google Chrome"
            click menu bar item "View" of menu bar 1
            delay 0.2
            click menu item "Developer" of menu "View" of menu bar item "View" of menu bar 1
          end tell
        end tell
      `;
      execSync(`osascript -e '${menuScript.replace(/'/g, "'\"'\"'")}'`, { timeout: 10000 });

      return res.json({ success: true });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Chrome JS setup failed:', error);
      return res.json({ success: false, error: 'Failed to open Chrome Developer menu' });
    }
  };

  baseRouter.registerRoute({
    path: '/chrome-js-access-setup',
    method: 'POST',
    handler: chromeJsAccessSetupHandler,
  });

  // Chrome Extension status check - uses native messaging ping to verify extension is actually connected
  const chromeExtensionStatusHandler = async (_req: Request, res: Response) => {
    // Status must not overwrite a bundle prepared by a candidate or recovery operation.
    // Updating the installed bundle belongs to the explicit ensure action.
    const preparedPath = getPreparedChromeExtensionPath(PathManager.getUserDataPath());
    const chromeExtensionService = container.resolve(ChromeExtensionService);
    const chromeInstalled =
      process.platform === 'darwin'
        ? fs.existsSync(CHROME_APP_PATH)
        : await chromeExtensionService.isChromeInstalled();

    if (!chromeInstalled) {
      const bundleVersion = fs.existsSync(preparedPath) ? readExtensionVersion(preparedPath) : null;
      return res.json({
        chromeInstalled: false,
        extensionInstalled: false,
        connected: false,
        bundleVersion,
        installedVersion: null,
        status: 'not_installed',
      });
    }

    // Use ChromeExtensionService to ping the extension via native messaging
    // This verifies the extension is actually installed AND the native messaging host is working
    const isAvailable = await chromeExtensionService.isExtensionAvailable();
    const extensionStatus = isAvailable ? await chromeExtensionService.getExtensionStatus() : {};

    const extensionPath = fs.existsSync(preparedPath) ? preparedPath : resolveChromeExtensionPath();

    const extensionRecord = findExtensionInChromeProfiles();
    const bundleVersion = fs.existsSync(preparedPath)
      ? readExtensionVersion(preparedPath)
      : extensionPath
        ? readExtensionVersion(extensionPath)
        : null;
    const installedVersionFromPath =
      extensionRecord?.path && typeof extensionRecord.path === 'string'
        ? readExtensionVersion(extensionRecord.path)
        : null;
    // The live native connection is authoritative; another profile or an unloaded
    // on-disk update can have a different manifest version.
    const installedVersion = extensionStatus?.extensionVersion ?? installedVersionFromPath ?? null;
    const normalizedUserDataPath = PathManager.getUserDataPath().replace(/\\/g, '/').toLowerCase();
    const preferredHostName = normalizedUserDataPath.includes('aglit ai (dev)')
      ? NATIVE_HOST_NAMES.dev
      : NATIVE_HOST_NAMES.prod;
    const hostNameCandidates = Array.from(
      new Set([
        preferredHostName,
        NATIVE_HOST_NAMES.legacy,
        NATIVE_HOST_NAMES.dev,
        NATIVE_HOST_NAMES.prod,
      ])
    );
    const manifestCandidates =
      process.platform === 'win32'
        ? hostNameCandidates.map(hostName =>
            path.join(PathManager.getUserDataPath(), 'chrome-native-host', `${hostName}.json`)
          )
        : process.platform === 'darwin'
          ? hostNameCandidates.map(hostName =>
              path.join(
                process.env.HOME || '',
                'Library/Application Support/Google/Chrome/NativeMessagingHosts',
                `${hostName}.json`
              )
            )
          : [
              path.join(process.env.HOME || '', '.config', 'google-chrome'),
              path.join(process.env.HOME || '', '.config', 'chromium'),
              path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, 'chromium'),
              path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, '.config', 'chromium'),
            ].flatMap(profileRoot =>
              hostNameCandidates.map(hostName =>
                path.join(profileRoot, 'NativeMessagingHosts', `${hostName}.json`)
              )
            );
    const manifestPath =
      manifestCandidates.find(candidate => fs.existsSync(candidate)) ?? manifestCandidates[0];
    const nativeHostManifestExists = manifestCandidates.some(candidate => fs.existsSync(candidate));

    if (isAvailable) {
      return res.json({
        chromeInstalled: true,
        extensionInstalled: true,
        extensionEnabled: true,
        connected: true,
        extensionPath,
        bundleVersion,
        installedVersion,
        ...extensionStatus,
        extensionId: extensionStatus.extensionId ?? extensionRecord?.id,
        liveExtensionId: extensionStatus.extensionId ?? null,
        extensionProfile: extensionRecord?.profile,
        extensionFromWebstore: extensionRecord?.fromWebstore ?? false,
        nativeHostManifestPath: manifestPath,
        nativeHostManifestExists,
        status:
          extensionStatus.extensionId && extensionStatus.extensionVersion === bundleVersion
            ? 'connected'
            : 'outdated',
      });
    }

    return res.json({
      chromeInstalled: true,
      extensionInstalled: Boolean(extensionRecord),
      extensionEnabled: extensionRecord?.enabled ?? false,
      connected: false,
      extensionPath,
      bundleVersion,
      installedVersion,
      ...extensionStatus,
      extensionId: extensionStatus.extensionId ?? extensionRecord?.id,
      liveExtensionId: extensionStatus.extensionId ?? null,
      extensionProfile: extensionRecord?.profile,
      extensionFromWebstore: extensionRecord?.fromWebstore ?? false,
      nativeHostManifestPath: manifestPath,
      nativeHostManifestExists,
      status: 'not_connected',
    });
  };

  baseRouter.registerRoute({
    path: '/chrome-extension-status',
    method: 'GET',
    handler: chromeExtensionStatusHandler,
  });

  const chromeExtensionEnsureHandler = async (_req: Request, res: Response) => {
    const result = ensureChromeExtensionBundle();
    if (!result.success) {
      return res.json({
        success: false,
        error: result.error || 'Extension bundle not found',
      });
    }
    const chromeExtensionService = container.resolve(ChromeExtensionService);
    const connected = await chromeExtensionService.ensureExtensionConnected().catch(error => {
      console.warn('⚠️ [SystemRouter] Failed to connect Chrome extension during ensure:', error);
      return false;
    });
    const current = await chromeExtensionService.ensureInstalledBundleCurrent(true).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('⚠️ [SystemRouter] Managed Chrome extension bootstrap failed:', error);
      return message;
    });
    if (typeof current === 'string') {
      return res.json({
        success: false,
        error: current,
        updated: result.updated,
        extensionPath: result.path,
        connected,
      });
    }
    return res.json({
      success: current,
      ...(current
        ? {}
        : {
            error:
              'The prepared extension bundle did not pass automatic installation and live identity/version verification. Existing Chrome processes were preserved.',
          }),
      updated: result.updated,
      extensionPath: result.path,
      connected: current || connected,
    });
  };

  baseRouter.registerRoute({
    path: '/chrome-extension-ensure',
    method: 'POST',
    handler: chromeExtensionEnsureHandler,
  });

  const chromeExtensionOpenPageHandler = async (req: Request, res: Response) => {
    try {
      const extensionId =
        typeof req.body?.extensionId === 'string' ? req.body.extensionId.trim() : '';
      if (extensionId) {
        openChromeExtensionsPage(`chrome://extensions/?id=${extensionId}`);
      } else {
        openChromeExtensionsPage();
      }
      return res.json({ success: true });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Failed to open chrome://extensions:', error);
      return res.json({ success: false, error: 'Failed to open chrome://extensions' });
    }
  };

  baseRouter.registerRoute({
    path: '/chrome-extension-open-page',
    method: 'POST',
    handler: chromeExtensionOpenPageHandler,
  });

  const chromeExtensionDownloadHandler = async (_req: Request, res: Response) => {
    const result = deployChromeExtensionBundleToDownloads();
    if (!result.success || !result.path) {
      return res.json({ success: false, error: 'Extension bundle not found' });
    }

    return res.json({
      success: true,
      path: result.path,
      version: result.version,
    });
  };

  baseRouter.registerRoute({
    path: '/chrome-extension-download',
    method: 'POST',
    handler: chromeExtensionDownloadHandler,
  });

  // Chrome Extension install helper (opens extensions page + extension folder)
  const chromeExtensionInstallHandler = async (_req: Request, res: Response) => {
    const deployResult = deployChromeExtensionBundleToDownloads();
    const extensionPath = deployResult.path;
    if (!deployResult.success || !extensionPath) {
      return res.json({
        success: false,
        error: 'Extension bundle not found',
      });
    }

    try {
      if (process.platform === 'win32') {
        openChromeExtensionsPage();
        execSync(`cmd /c start "" "${extensionPath.replace(/"/g, '\\"')}"`, {
          timeout: 5000,
          windowsHide: true,
        });
      } else {
        openChromeExtensionsPage();
        execSync(`open "${extensionPath.replace(/"/g, '\\"')}"`, { timeout: 5000 });
      }
      return res.json({ success: true });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Chrome extension install helper failed:', error);
      return res.json({ success: false, error: 'Failed to open Chrome extension setup' });
    }
  };

  baseRouter.registerRoute({
    path: '/chrome-extension-install',
    method: 'POST',
    handler: chromeExtensionInstallHandler,
  });

  // Chrome native messaging host install helper
  const chromeExtensionInstallNativeHostHandler = async (_req: Request, res: Response) => {
    try {
      const chromeExtensionService = container.resolve(ChromeExtensionService);
      const result = await chromeExtensionService.installNativeMessagingHost();
      return res.json({
        success: result.success,
        path: result.path,
        error: result.error,
      });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Chrome native host install failed:', error);
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to install native host',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/chrome-extension-install-native-host',
    method: 'POST',
    handler: chromeExtensionInstallNativeHostHandler,
  });

  const safariExtensionBridgeStatusHandler = async (_req: Request, res: Response) => {
    try {
      const safariBridgeService = container.resolve(SafariExtensionBridgeService);
      return res.json({
        ok: true,
        status: safariBridgeService.getStatus(),
      });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Safari bridge status failed:', error);
      return res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to read Safari bridge status',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/safari-extension/bridge/status',
    method: 'GET',
    handler: safariExtensionBridgeStatusHandler,
  });

  const safariExtensionBridgeEnqueueHandler = async (req: Request, res: Response) => {
    try {
      const safariBridgeService = container.resolve(SafariExtensionBridgeService);
      const type = typeof req.body?.type === 'string' ? req.body.type.trim() : '';
      const payload =
        req.body?.payload &&
        typeof req.body.payload === 'object' &&
        !Array.isArray(req.body.payload)
          ? (req.body.payload as Record<string, unknown>)
          : {};
      const timeoutMs =
        typeof req.body?.timeoutMs === 'number' && Number.isFinite(req.body.timeoutMs)
          ? Math.max(1000, Math.min(60_000, Math.trunc(req.body.timeoutMs)))
          : 20_000;

      if (!type) {
        return res.status(400).json({ ok: false, error: 'type is required' });
      }

      const result = await safariBridgeService.enqueueCommand(
        type as SafariBridgeCommandType,
        payload,
        timeoutMs
      );
      return res.json({
        ok: result.ok,
        commandId: result.id,
        result: result.result,
        error: result.error,
        completedAt: result.completedAt,
      });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Safari bridge enqueue failed:', error);
      return res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to enqueue Safari bridge command',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/safari-extension/bridge/enqueue',
    method: 'POST',
    handler: safariExtensionBridgeEnqueueHandler,
  });

  const safariExtensionBridgeDrainHandler = async (req: Request, res: Response) => {
    try {
      const safariBridgeService = container.resolve(SafariExtensionBridgeService);
      const limit =
        typeof req.body?.limit === 'number' && Number.isFinite(req.body.limit)
          ? Math.max(1, Math.min(10, Math.trunc(req.body.limit)))
          : 4;
      return res.json({
        ok: true,
        commands: safariBridgeService.drainCommands(limit),
      });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Safari bridge drain failed:', error);
      return res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to drain Safari bridge commands',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/safari-extension/bridge/drain',
    method: 'POST',
    handler: safariExtensionBridgeDrainHandler,
  });

  const safariExtensionBridgeCompleteHandler = async (req: Request, res: Response) => {
    try {
      const safariBridgeService = container.resolve(SafariExtensionBridgeService);
      const commandId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
      if (!commandId) {
        return res.status(400).json({ ok: false, error: 'id is required' });
      }
      const result = safariBridgeService.completeCommand({
        id: commandId,
        ok: req.body?.ok === true,
        result: req.body?.result,
        error: typeof req.body?.error === 'string' ? req.body.error : undefined,
      });
      return res.json({ ok: true, completed: result });
    } catch (error) {
      console.warn('⚠️ [SystemRouter] Safari bridge complete failed:', error);
      return res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to complete Safari bridge command',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/safari-extension/bridge/complete',
    method: 'POST',
    handler: safariExtensionBridgeCompleteHandler,
  });

  // TTS Preview - synthesize text and return audio file path
  const ttsPreviewHandler = async (req: Request, res: Response): Promise<void> => {
    const { text, voice } = req.body as { text?: string; voice?: string };

    if (!text) {
      res.status(400).json({ success: false, error: 'Text is required' });
      return;
    }

    try {
      const result = await speak({
        text,
        voice: voice || CARTESIA_DEFAULT_VOICE_ID,
        speed: 1.0,
        lang: 'en',
      });

      if (result.error || !result.path) {
        res.status(500).json({ success: false, error: result.error || 'TTS returned no audio' });
        return;
      }

      // Read the audio file and return as base64
      const audioBuffer = fs.readFileSync(result.path);
      const base64Audio = audioBuffer.toString('base64');

      // Clean up temp file
      try {
        fs.unlinkSync(result.path);
      } catch {
        // Ignore cleanup errors
      }

      res.json({
        success: true,
        audio: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (error) {
      console.error('❌ [SystemRouter] TTS preview failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'TTS synthesis failed',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/voice/tts/preview',
    method: 'POST',
    handler: ttsPreviewHandler,
  });

  // STT Preview - transcribe audio and return text
  const sttPreviewHandler = async (req: Request, res: Response): Promise<void> => {
    const { audio, mimeType } = req.body as { audio?: string; mimeType?: string };

    if (!audio) {
      res.status(400).json({ success: false, error: 'Audio data is required' });
      return;
    }

    try {
      // Decode base64 audio
      const audioBuffer = Buffer.from(audio, 'base64');

      const result = await transcribeWithCartesia(audioBuffer, { sampleRate: 16000 });

      res.json({
        success: true,
        text: result.text || '',
      });
    } catch (error) {
      console.error('❌ [SystemRouter] STT preview failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'STT transcription failed',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/voice/stt/preview',
    method: 'POST',
    handler: sttPreviewHandler,
  });

  // STT Corrections - get corrections for an agent
  const sttCorrectionsGetHandler = async (req: Request, res: Response): Promise<void> => {
    const { agentId } = req.query as { agentId?: string };

    try {
      const { sttCorrectionsService } = await import('../services/voice/stt-corrections-service');

      if (agentId) {
        // Get corrections for specific agent
        const corrections = await sttCorrectionsService.getCorrections(agentId);
        res.json({ success: true, agentId, corrections });
      } else {
        // Get all corrections
        const allCorrections = await sttCorrectionsService.getAllCorrections();
        res.json({ success: true, corrections: allCorrections });
      }
    } catch (error) {
      console.error('❌ [SystemRouter] STT corrections GET failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get STT corrections',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/voice/stt/corrections',
    method: 'GET',
    handler: sttCorrectionsGetHandler,
  });

  baseRouter.registerRoute({
    path: '/remote-desktop/realtime/publisher/presence',
    method: 'PUT',
    handler: async (req: Request, res: Response) => {
      const { rememberPublisherPresence } =
        await import('../services/remote/publisher-presence-store');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
      const streamId = typeof body.streamId === 'string' ? body.streamId.trim() : '';
      const realtimeSessionId =
        typeof body.realtimeSessionId === 'string' ? body.realtimeSessionId.trim() : '';
      const videoTrackName =
        typeof body.videoTrackName === 'string' ? body.videoTrackName.trim() : '';
      const leaseExpiresAt =
        typeof body.leaseExpiresAt === 'string' ? body.leaseExpiresAt.trim() : '';
      const localDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID?.trim();
      if (!deviceId || !streamId || !realtimeSessionId || !videoTrackName || !leaseExpiresAt) {
        res.status(400).json({ success: false, error: 'invalid_presence' });
        return;
      }
      if (localDeviceId && localDeviceId !== deviceId) {
        res.status(403).json({ success: false, error: 'device_mismatch' });
        return;
      }
      rememberPublisherPresence({
        deviceId,
        streamId,
        realtimeSessionId,
        videoTrackName,
        leaseExpiresAt,
        ...(body.inputChannelMode === 'per-viewer' ? { inputChannelMode: 'per-viewer' } : {}),
        ...(typeof body.cursorDataChannelName === 'string' && body.cursorDataChannelName.trim()
          ? { cursorDataChannelName: body.cursorDataChannelName.trim() }
          : {}),
      });
      res.json({ success: true });
    },
  });

  baseRouter.registerRoute({
    path: '/remote-desktop/realtime/publisher/presence',
    method: 'GET',
    handler: async (req: Request, res: Response) => {
      const { listLivePublisherPresence } =
        await import('../services/remote/publisher-presence-store');
      const streamId = typeof req.query.streamId === 'string' ? req.query.streamId : undefined;
      const localDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID?.trim();
      const publishers = listLivePublisherPresence(streamId).filter(
        record => !localDeviceId || record.deviceId === localDeviceId
      );
      res.json({ publishers });
    },
  });

  baseRouter.registerRoute({
    path: '/remote-desktop/realtime/publisher/orchestrate',
    method: 'POST',
    handler: async (req: Request, res: Response) => {
      const configuredSupervisorPort = Number.parseInt(
        process.env.AGLIT_RUNTIME_SUPERVISOR_PORT || '',
        10
      );
      const supervisorPort =
        Number.isFinite(configuredSupervisorPort) && configuredSupervisorPort > 0
          ? configuredSupervisorPort
          : null;

      const forwardToSupervisor = async (): Promise<boolean> => {
        if (!supervisorPort) return false;
        try {
          const response = await fetch(
            buildPersistentPublisherSupervisorUrl(
              process.env.AGLIT_RUNTIME_SUPERVISOR_HOST,
              supervisorPort
            ),
            {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...getLocalSdkAuthorizationHeaders() },
              body: JSON.stringify(req.body),
              signal: AbortSignal.timeout(2_000),
            }
          );
          if (!response.ok) return false;
          const payload = await response.json().catch(() => ({}));
          res.status(response.status).json({ ...payload, mode: 'supervisor' });
          return true;
        } catch {
          return false;
        }
      };

      // Use the lifecycle owned by this runtime. Guessing the packaged supervisor
      // port in standalone dev registered sources in the production control plane
      // while the local viewer waited forever for its own source registry.
      const { orchestrateLocalPersistentPublisher } =
        await import('../services/remote/persistent-publisher-orchestrator');
      if (await orchestrateLocalPersistentPublisher(req.body)) {
        res.json({ success: true, mode: 'local' });
        return;
      }
      const { orchestrateElectronBridgePersistentPublisher } =
        await import('../services/remote/persistent-publisher-orchestrator');
      if (await orchestrateElectronBridgePersistentPublisher(req.body)) {
        res.json({ success: true, mode: 'electron-bridge' });
        return;
      }
      if (!supervisorPort) {
        res
          .status(503)
          .json({ success: false, error: 'Persistent publisher supervisor unavailable' });
        return;
      }
      if (!(await forwardToSupervisor())) {
        res.status(503).json({
          success: false,
          error: 'Persistent publisher supervisor unavailable',
        });
      }
    },
  });

  // STT Corrections - update corrections for an agent
  const sttCorrectionsPutHandler = async (req: Request, res: Response): Promise<void> => {
    const { agentId, corrections } = req.body as {
      agentId?: string;
      corrections?: Record<string, string>;
    };

    if (!agentId) {
      res.status(400).json({ success: false, error: 'agentId is required' });
      return;
    }

    if (!corrections || typeof corrections !== 'object') {
      res.status(400).json({ success: false, error: 'corrections object is required' });
      return;
    }

    try {
      const { sttCorrectionsService } = await import('../services/voice/stt-corrections-service');

      await sttCorrectionsService.setCorrections(agentId, corrections);
      res.json({ success: true, agentId, corrections });
    } catch (error) {
      console.error('❌ [SystemRouter] STT corrections PUT failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update STT corrections',
      });
    }
  };

  baseRouter.registerRoute({
    path: '/voice/stt/corrections',
    method: 'PUT',
    handler: sttCorrectionsPutHandler,
  });

  // Mount BaseRouter routes on the main router
  router.use(baseRouter.getRouter());

  return router;
}
