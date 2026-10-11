/**
 * ChromeExtensionService
 *
 * Service for detecting and communicating with the Aglit AI Chrome extension.
 * Provides methods to execute JavaScript through the Chrome extension.
 */

import { exec, execFile, execFileSync, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { singleton } from 'tsyringe';
import { decodeRuntimeEvaluation } from './runtime-evaluation-result';
import { FileStorageManager } from '../file-storage-manager';
import { PathManager } from '../../../utils/path-manager';
import { getPreparedChromeExtensionPath } from '../../deploy/managed-chrome-extension';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

// Chrome Web Store extension ID
const EXTENSION_ID_WEBSTORE = 'bbobmchijgohbkajmidhccpdgmdfinno';
// Dev unpacked extension ID (changes each time it's loaded)
const EXTENSION_ID_DEV = 'eachkimkigjndnpfnaonddkfhpmahpkf';
const EXTENSION_ID_MANAGED_UNPACKED = 'iofbnhmcehcinljmjnjgmneadmpjchag';
const KNOWN_EXTENSION_IDS = [
  EXTENSION_ID_WEBSTORE,
  EXTENSION_ID_DEV,
  EXTENSION_ID_MANAGED_UNPACKED,
] as const;
const MANAGED_EXTENSION_METADATA_RELATIVE_PATH = path.join(
  'deploy',
  'chrome-extension-managed',
  'metadata.json'
);
const NATIVE_HOST_NAMES = {
  dev: 'com.aglit.ai.chrome_bridge.dev',
  prod: 'com.aglit.ai.chrome_bridge.prod',
} as const;
const LEGACY_NATIVE_HOST_NAME = 'com.aglit.ai.chrome_bridge';
const SECRET_FILE_NAME = '.extension-secret';
const NATIVE_HOST_HTTP_AUTH_HEADER = 'X-Aglit-Extension-Secret';
const EXTENSION_NAMES = ['Aglit AI', 'Aglit AI (Dev)'];
const NATIVE_HOST_PORT_RANGE = {
  dev: { start: 49300, end: 49304 },
  prod: { start: 49305, end: 49310 },
  smokeRelease: { start: 49311, end: 49314 },
  smokeCanary: { start: 49315, end: 49319 },
} as const;
const LEGACY_NATIVE_HOST_PORT_RANGE = { start: 49300, end: 49310 } as const;
const PREFERRED_CHROME_PROFILE_EMAIL_ENV = 'AGLIT_PREFERRED_CHROME_PROFILE_EMAIL';
const PREFERRED_CHROME_PROFILE_DIRECTORY_ENV = 'AGLIT_CHROME_PROFILE_DIRECTORY';
const LINUX_CHROME_EXECUTABLE_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/snap/bin/chromium',
  '/var/lib/snapd/snap/bin/chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
] as const;
const LINUX_CHROMIUM_SNAP_COMMON_ROOT = path.join(os.homedir(), 'snap', 'chromium', 'common');
const OWNED_CHROME_PROFILE_RELATIVE_PATH = path.join('browser', 'controlled-chrome');

export const buildChromeProfileBootstrapArgs = (options: {
  profileDirectory: string;
  preferredUrl?: string;
}): string[] => [
  `--profile-directory=${options.profileDirectory}`,
  options.preferredUrl || 'about:blank',
];

export const shouldBootstrapChromeWindow = (options: {
  chromeRunning: boolean;
  preferredUrl?: string;
}): boolean => !options.chromeRunning;

type OwnedChromeCdpTarget = {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
};

const shellSingleQuote = (value: string): string => `'${value.replace(/'/g, `'"'"'`)}'`;

export const buildDarwinNativeHostWrapper = (options: {
  fallbackNodePath: string;
  hostScriptPath: string;
  userDataPath: string;
  mode: 'dev' | 'prod';
}): string => {
  const managedDeployRoot = path.join(path.sep, 'Applications', '.aglit-deploys');
  const managedRuntimeRelativePath = path.join(
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'dist-electron',
    'runtime',
    'node'
  );

  const resolveManagedRuntime =
    options.mode === 'prod'
      ? `for marker in "$managed_deploy_root"/current/*.app-path; do\n` +
        `  [ -f "$marker" ] || continue\n` +
        `  app_path="$(/usr/bin/sed -n '1p' "$marker" 2>/dev/null || true)"\n` +
        `  case "$app_path" in\n` +
        `    "$managed_deploy_root"/generations/*/Aglit\\ AI.app) ;;\n` +
        `    *) continue ;;\n` +
        `  esac\n` +
        `  candidate="$app_path/${managedRuntimeRelativePath}"\n` +
        `  [ -x "$candidate" ] || continue\n` +
        `  marker_mtime="$(/usr/bin/stat -f '%m' "$marker" 2>/dev/null || echo 0)"\n` +
        `  case "$marker_mtime" in ''|*[!0-9]*) marker_mtime=0 ;; esac\n` +
        `  if [ "$marker_mtime" -gt "$latest_mtime" ]; then\n` +
        `    runtime_node="$candidate"\n` +
        `    latest_mtime="$marker_mtime"\n` +
        `  fi\n` +
        `done\n`
      : '';

  return (
    `#!/bin/bash\n` +
    `set -euo pipefail\n` +
    `export AGLIT_ENV="production"\n` +
    `export NODE_ENV="production"\n` +
    `export AGLIT_USER_DATA_PATH=${shellSingleQuote(options.userDataPath)}\n` +
    `managed_deploy_root=${shellSingleQuote(managedDeployRoot)}\n` +
    `fallback_node=${shellSingleQuote(options.fallbackNodePath)}\n` +
    `host_script=${shellSingleQuote(options.hostScriptPath)}\n` +
    `runtime_node=''\n` +
    `latest_mtime=-1\n` +
    resolveManagedRuntime +
    `if [ -z "$runtime_node" ] && [ -x "$fallback_node" ]; then\n` +
    `  runtime_node="$fallback_node"\n` +
    `fi\n` +
    `if [ -z "$runtime_node" ]; then\n` +
    `  echo "Aglit native host runtime is unavailable" >&2\n` +
    `  exit 1\n` +
    `fi\n` +
    `cd "$AGLIT_USER_DATA_PATH"\n` +
    `exec "$runtime_node" "$host_script"\n`
  );
};

const isExecutableFile = (candidatePath: string): boolean => {
  try {
    const stats = fs.statSync(candidatePath);
    return stats.isFile() && (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

const isPlaywrightManagedBrowserPath = (candidatePath: string): boolean => {
  const normalized = candidatePath.replace(/\\/g, '/').toLowerCase();
  return normalized.includes('/.cache/ms-playwright/') || normalized.includes('/ms-playwright/');
};

export const isUsableLinuxChromeExecutable = (candidatePath: string): boolean => {
  try {
    if (!isExecutableFile(candidatePath)) {
      return false;
    }

    const resolvedPath = fs.realpathSync.native(candidatePath);
    if (
      isPlaywrightManagedBrowserPath(candidatePath) ||
      isPlaywrightManagedBrowserPath(resolvedPath)
    ) {
      return false;
    }

    const versionOutput = execFileSync(candidatePath, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
    if (!/(google chrome|chromium)/i.test(versionOutput)) {
      return false;
    }
    if (/requires the chromium snap|cannot communicate with server/i.test(versionOutput)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

const resolveLinuxChromeExecutablePath = (): string | null =>
  LINUX_CHROME_EXECUTABLE_CANDIDATES.find(candidate => isUsableLinuxChromeExecutable(candidate)) ??
  null;

type NativeHostPortRange = { start: number; end: number };
type NativeHostPortRangeKey = keyof typeof NATIVE_HOST_PORT_RANGE;
type NativeHostOwnerMode = 'dev' | 'prod';

interface NativeHostProbeResult {
  ok: boolean;
  userDataPath?: string | null;
  runtimeNodePath?: string | null;
}

interface NativeHostConnectedMatch {
  port: number;
  probe: NativeHostProbeResult;
}

interface ExtensionExecuteResult {
  success: boolean;
  result?: any;
  tabId?: number;
  error?: string;
}

interface ExtensionAddScriptResult {
  success: boolean;
  scriptId?: string;
  userScriptCount?: number;
  activeTabMatches?: boolean;
  error?: string;
}

interface ExtensionUpdateScriptResult {
  success: boolean;
  scriptId?: string;
  userScriptCount?: number;
  activeTabMatches?: boolean;
  error?: string;
}

interface ExtensionNavigateResult {
  success: boolean;
  tabId?: number;
  url?: string;
  title?: string;
  error?: string;
}

interface ExtensionSetFileInputFilesResult {
  success: boolean;
  tabId?: number;
  selector?: string;
  fileCount?: number;
  error?: string;
}

interface ExtensionSetTabNetworkPolicyResult {
  success: boolean;
  tabId?: number;
  allowedOrigins?: string[];
  active?: boolean;
  error?: string;
}

interface ExtensionActionRecordingEvent {
  sequence: number;
  timestamp: number;
  timestampIso: string;
  eventType: string;
  tabId: number;
  url?: string;
  title?: string;
  details?: Record<string, unknown>;
}

interface ExtensionStartActionRecordingResult {
  success: boolean;
  recordingId?: string;
  recordingName?: string;
  startedAt?: string;
  maxEvents?: number;
  trackedTabIds?: number[];
  error?: string;
}

interface ExtensionStopActionRecordingResult {
  success: boolean;
  recordingId?: string;
  recordingName?: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  trackedTabIds?: number[];
  events?: ExtensionActionRecordingEvent[];
  error?: string;
}

interface ExtensionAvailabilityOptions {
  skipAvailabilityCheck?: boolean;
}

interface ExtensionControllerMetadataOptions {
  agentId?: string;
  agentName?: string;
  agentDisplayName?: string;
  controllerName?: string;
  focusWindow?: boolean;
}

@singleton()
export class ChromeExtensionService {
  private storageManager: FileStorageManager;
  private extensionAvailable: boolean | null = null;
  private lastCheckTime: number = 0;
  private readonly checkCacheDurationMs = 5000; // Cache extension availability for 5 seconds
  private sharedSecret: string | null = null;
  private lastNativeHostInstallAttempt = 0;
  private readonly nativeHostInstallCooldownMs = 60000;
  private lastAvailabilityLog = 0;
  private readonly availabilityLogThrottleMs = 30000;
  private lastNativeHostPortCanonicalizationCheckMs = 0;
  private readonly nativeHostPortCanonicalizationIntervalMs = 5000;
  private chromeWindowBootstrapInFlight: Promise<boolean> | null = null;
  private readonly ownedChromeTargetIdByTabId = new Map<number, string>();
  private readonly ownedChromeTabIdByTargetId = new Map<string, number>();
  private readonly nativeMessageMaxAttempts = 2;
  private readonly nativeMessageRetryBaseBackoffMs = 250;
  // Keep the default below the tool soft-timeout. Title/href probes after every
  // screenshot used the 45s ceiling and serialized behind the next browser action.
  static readonly DEFAULT_EXECUTE_JAVASCRIPT_TIMEOUT_MS = 8_000;
  static readonly PROBE_EXECUTE_JAVASCRIPT_TIMEOUT_MS = 2_000;
  private lastChromeWindowBootstrapAttemptMs = 0;
  private readonly chromeWindowBootstrapCooldownMs = 60000;
  private readonly serializedTabOperations = new Map<string, Promise<void>>();

  constructor() {
    this.storageManager = new FileStorageManager();
    console.log('🔌 [ChromeExtensionService] Initialized');
    // Load or generate shared secret on initialization
    this.ensureSharedSecret();
  }

  /**
   * Get the path to the shared secret file
   */
  private getSecretFilePath(): string {
    return path.join(this.getNativeHostUserDataPath(), SECRET_FILE_NAME);
  }

  private getNativeHostDebugInfo(): {
    portFilePath: string;
    portFileExists: boolean;
    portFilePort: number | null;
    manifestPath: string;
    manifestExists: boolean;
  } {
    const portFilePath = this.getNativeHostPortFilePath();
    const portFileExists = fs.existsSync(portFilePath);
    let portFilePort: number | null = null;
    if (portFileExists) {
      const raw = fs.readFileSync(portFilePath, 'utf-8').trim();
      const parsed = parseInt(raw, 10);
      portFilePort = Number.isNaN(parsed) ? null : parsed;
    }
    const preferredHostName = this.getPreferredNativeHostName();
    const manifestPath =
      process.platform === 'win32'
        ? path.join(
            PathManager.getUserDataPath(),
            'chrome-native-host',
            `${preferredHostName}.json`
          )
        : process.platform === 'darwin'
          ? path.join(
              process.env.HOME || '',
              'Library/Application Support/Google/Chrome/NativeMessagingHosts',
              `${preferredHostName}.json`
            )
          : path.join(
              process.env.HOME || '',
              '.config',
              'chromium',
              'NativeMessagingHosts',
              `${preferredHostName}.json`
            );
    const manifestExists = fs.existsSync(manifestPath);
    return { portFilePath, portFileExists, portFilePort, manifestPath, manifestExists };
  }

  private logAvailabilityFailure(reason: string, details?: Record<string, any>): void {
    const now = Date.now();
    if (now - this.lastAvailabilityLog < this.availabilityLogThrottleMs) {
      return;
    }
    this.lastAvailabilityLog = now;
    console.warn('⚠️ [ChromeExtensionService] Availability check failed:', reason, details ?? {});
  }

  private clearNativeHostPortFile(): void {
    try {
      const portFile = this.storageManager.getFullFilePath(['logs', 'chrome-native-host.port'], {
        ensureDirectory: false,
      });
      if (fs.existsSync(portFile)) {
        fs.unlinkSync(portFile);
      }
      this.lastNativeHostPortCanonicalizationCheckMs = 0;
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Failed to clear native host port file:', error);
    }
  }

  private isSafeNativeMessageRetry(message: any): boolean {
    const type = typeof message?.type === 'string' ? message.type : '';
    // Click/type/screenshot/eval sit on the execute-tool hot path. Retrying a 5-10s
    // native timeout doubles every action past 10s even when the host is healthy.
    // Only retry idempotent reads and tab lifecycle that the extension dedupes.
    return (
      type === 'ping' ||
      type === 'status' ||
      type === 'listTabs' ||
      type === 'getNetworkLogs' ||
      type === 'getDownloadProgress' ||
      type === 'setNetworkPolicy' ||
      type === 'navigateTab' ||
      type === 'openTab' ||
      type === 'closeTab' ||
      type === 'switchTab'
    );
  }
  private isNativeConnectionClosedError(value: unknown): boolean {
    const text = typeof value === 'string' ? value : String(value ?? '');
    const normalized = text.toLowerCase();
    return (
      normalized.includes('native extension connection closed') ||
      normalized.includes('extension unresponsive') ||
      normalized.includes('extension disconnected')
    );
  }

  private resolvePreferredProfileDirectoryForExtension(): string | null {
    const knownExtensionIds = new Set<string>([
      ...KNOWN_EXTENSION_IDS,
      ...this.getManagedExtensionIds(),
      ...this.findInstalledExtensionIds(),
      ...this.findExtensionIdsFromExtensionDirs(),
    ]);

    const profiles = this.getChromeProfiles();
    // Unpacked extensions live outside Chrome's Extensions directory. Select the
    // profile that actually installed the prepared ID, not a legacy store copy.
    const preparedId = this.getPreparedBundleIdentity()?.extensionId;
    const preparedProfiles = preparedId
      ? profiles.filter(profile =>
          ['Secure Preferences', 'Preferences'].some(name => {
            try {
              const preferences = JSON.parse(
                fs.readFileSync(path.join(profile.path, name), 'utf8')
              );
              return Boolean(preferences.extensions?.settings?.[preparedId]);
            } catch {
              return false;
            }
          })
        )
      : [];
    if (preparedProfiles.length) {
      const configured = process.env[PREFERRED_CHROME_PROFILE_DIRECTORY_ENV]?.trim();
      if (configured)
        return preparedProfiles.find(profile => profile.profile === configured)?.profile ?? null;
      return this.selectPreferredChromeProfile(preparedProfiles)?.profile ?? null;
    }
    const extensionProfiles: Array<{ root: string; profile: string; path: string }> = [];
    for (const profile of profiles) {
      const extensionsDir = path.join(profile.path, 'Extensions');
      if (!fs.existsSync(extensionsDir)) {
        continue;
      }
      for (const extensionId of knownExtensionIds) {
        if (!extensionId || extensionId.length === 0) {
          continue;
        }
        if (fs.existsSync(path.join(extensionsDir, extensionId))) {
          extensionProfiles.push(profile);
          break;
        }
      }
    }

    const configuredDirectory = process.env[PREFERRED_CHROME_PROFILE_DIRECTORY_ENV]?.trim();
    if (configuredDirectory) {
      const configured = extensionProfiles.find(profile => profile.profile === configuredDirectory);
      if (configured) {
        return configured.profile;
      }
      console.warn(
        `[ChromeExtensionService] Configured Chrome profile ${configuredDirectory} does not contain the Aglit extension`
      );
      return null;
    }

    // Managed Macs use one canonical automation profile. Email and display names are not unique
    // enough to disambiguate copied/restored Chrome profiles. Only prefer it when the extension
    // is actually installed there; restored images can retain a different extension-bearing
    // profile while Profile 1 belongs to another signed-in account.
    if (process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_MANAGED_DEVICE_ID) {
      const managedProfile = extensionProfiles.find(profile => profile.profile === 'Profile 1');
      if (managedProfile) {
        return managedProfile.profile;
      }
    }

    return this.selectPreferredChromeProfile(extensionProfiles)?.profile ?? null;
  }

  private getManagedExtensionIds(): string[] {
    try {
      const metadata = JSON.parse(
        fs.readFileSync(
          path.join(PathManager.getUserDataPath(), MANAGED_EXTENSION_METADATA_RELATIVE_PATH),
          'utf8'
        )
      ) as { extensionId?: unknown };
      return typeof metadata.extensionId === 'string' && /^[a-p]{32}$/.test(metadata.extensionId)
        ? [metadata.extensionId]
        : [];
    } catch {
      return [];
    }
  }

  private selectPreferredChromeProfile(
    profiles: Array<{ root: string; profile: string; path: string }>
  ): { root: string; profile: string; path: string } | null {
    if (profiles.length === 0) {
      return null;
    }

    const preferredEmail = this.getPreferredChromeProfileEmail();
    if (preferredEmail) {
      const preferred = profiles.find(profile => {
        const metadata = this.readChromeProfileMetadata(profile.root, profile.profile);
        return metadata.userName === preferredEmail;
      });
      if (preferred) {
        return preferred;
      }
    }

    return (
      profiles.find(profile => {
        const metadata = this.readChromeProfileMetadata(profile.root, profile.profile);
        return Boolean(metadata.userName);
      }) ?? profiles[0]
    );
  }

  private getPreferredChromeProfileEmail(): string | null {
    const configured = process.env[PREFERRED_CHROME_PROFILE_EMAIL_ENV]?.trim().toLowerCase();
    if (configured) {
      return configured;
    }
    return null;
  }

  private readChromeProfileMetadata(
    root: string,
    profile: string
  ): { userName: string | null; name: string | null } {
    try {
      const localStatePath = path.join(root, 'Local State');
      if (!fs.existsSync(localStatePath)) {
        return { userName: null, name: null };
      }
      const raw = fs.readFileSync(localStatePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, any>;
      const infoCache = parsed?.profile?.info_cache;
      const metadata =
        infoCache && typeof infoCache === 'object'
          ? (infoCache as Record<string, any>)[profile]
          : null;
      const userName =
        typeof metadata?.user_name === 'string' && metadata.user_name.trim()
          ? metadata.user_name.trim().toLowerCase()
          : null;
      const name =
        typeof metadata?.name === 'string' && metadata.name.trim() ? metadata.name.trim() : null;
      return { userName, name };
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Failed to read Chrome profile metadata:', error);
      return { userName: null, name: null };
    }
  }

  private resolveBundledExtensionPathForBootstrap(): string | null {
    try {
      const extensionPath = this.getExtensionInstallPath();
      const manifestPath = path.join(extensionPath, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        return null;
      }

      if (process.platform === 'linux' && this.isChromiumSnapInstalled()) {
        const snapExtensionPath = path.join(
          LINUX_CHROMIUM_SNAP_COMMON_ROOT,
          'aglit-chrome-extension'
        );
        fs.rmSync(snapExtensionPath, { recursive: true, force: true });
        fs.cpSync(extensionPath, snapExtensionPath, { recursive: true });
        return fs.existsSync(path.join(snapExtensionPath, 'manifest.json'))
          ? snapExtensionPath
          : extensionPath;
      }

      return extensionPath;
    } catch {
      return null;
    }
  }

  private resolveOwnedChromeProfilePath(): string {
    const profilePath = path.join(
      PathManager.getUserDataPath(),
      OWNED_CHROME_PROFILE_RELATIVE_PATH
    );
    fs.mkdirSync(profilePath, { recursive: true, mode: 0o700 });
    return profilePath;
  }

  private spawnOwnedChrome(
    command: string,
    args: string[],
    options: Parameters<typeof spawn>[2]
  ): ReturnType<typeof spawn> {
    // Chrome may outlive this runtime; never inherit its immutable generation cwd.
    return spawn(command, args, { ...options, cwd: this.resolveOwnedChromeProfilePath() });
  }

  private readOwnedChromeDebuggingPort(): number | null {
    try {
      const portFile = path.join(this.resolveOwnedChromeProfilePath(), 'DevToolsActivePort');
      const firstLine = fs.readFileSync(portFile, 'utf8').split(/\r?\n/, 1)[0]?.trim();
      const port = Number(firstLine);
      return Number.isSafeInteger(port) && port > 0 && port <= 65535 ? port : null;
    } catch {
      return null;
    }
  }

  private async fetchOwnedChromeCdpJson<T>(pathname: string): Promise<T | null> {
    const port = this.readOwnedChromeDebuggingPort();
    if (port === null) return null;
    try {
      const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
      if (!response.ok) return null;
      return (await response.json()) as T;
    } catch {
      return null;
    }
  }

  private async isOwnedChromeCdpAvailable(): Promise<boolean> {
    const version = await this.fetchOwnedChromeCdpJson<{ webSocketDebuggerUrl?: string }>(
      '/json/version'
    );
    return typeof version?.webSocketDebuggerUrl === 'string';
  }

  private ownedChromeTabIdForTarget(targetId: string): number {
    const existing = this.ownedChromeTabIdByTargetId.get(targetId);
    if (existing !== undefined) return existing;

    const digest = crypto.createHash('sha256').update(targetId).digest();
    let tabId = digest.readUInt32BE(0) & 0x7fffffff;
    if (tabId === 0) tabId = 1;
    while (
      this.ownedChromeTargetIdByTabId.has(tabId) &&
      this.ownedChromeTargetIdByTabId.get(tabId) !== targetId
    ) {
      tabId = tabId === 0x7fffffff ? 1 : tabId + 1;
    }
    this.ownedChromeTargetIdByTabId.set(tabId, targetId);
    this.ownedChromeTabIdByTargetId.set(targetId, tabId);
    return tabId;
  }

  private async listOwnedChromeCdpTargets(): Promise<OwnedChromeCdpTarget[]> {
    const targets = await this.fetchOwnedChromeCdpJson<OwnedChromeCdpTarget[]>('/json/list');
    const pages = Array.isArray(targets)
      ? targets.filter(target => target?.type === 'page' && target.webSocketDebuggerUrl)
      : [];
    const liveTargetIds = new Set(pages.map(target => target.id));
    for (const [targetId, tabId] of this.ownedChromeTabIdByTargetId) {
      if (!liveTargetIds.has(targetId)) {
        this.ownedChromeTabIdByTargetId.delete(targetId);
        this.ownedChromeTargetIdByTabId.delete(tabId);
      }
    }
    for (const target of pages) this.ownedChromeTabIdForTarget(target.id);
    return pages;
  }

  private async resolveOwnedChromeCdpTarget(tabId?: number): Promise<OwnedChromeCdpTarget | null> {
    const targets = await this.listOwnedChromeCdpTargets();
    if (typeof tabId !== 'number') return targets[0] ?? null;
    const targetId = this.ownedChromeTargetIdByTabId.get(tabId);
    return targetId ? (targets.find(target => target.id === targetId) ?? null) : null;
  }

  private async callOwnedChromeCdp(
    webSocketDebuggerUrl: string,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 10000
  ): Promise<any> {
    return await new Promise((resolve, reject) => {
      const socket = new WebSocket(webSocketDebuggerUrl);
      const requestId = 1;
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          // Ignore close races after a terminal CDP result.
        }
        callback();
      };
      const timer = setTimeout(
        () => finish(() => reject(new Error(`CDP command timed out: ${method}`))),
        Math.max(1000, timeoutMs)
      );
      socket.onopen = () => {
        socket.send(JSON.stringify({ id: requestId, method, params }));
      };
      socket.onmessage = event => {
        try {
          const payload = JSON.parse(String(event.data));
          if (payload?.id !== requestId) return;
          if (payload.error) {
            finish(() =>
              reject(new Error(payload.error.message || `CDP command failed: ${method}`))
            );
            return;
          }
          finish(() => resolve(payload.result ?? {}));
        } catch (error) {
          finish(() => reject(error instanceof Error ? error : new Error(String(error))));
        }
      };
      socket.onerror = () => finish(() => reject(new Error(`CDP connection failed: ${method}`)));
    });
  }

  private async callOwnedChromeBrowserCdp(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 10000
  ): Promise<any> {
    const version = await this.fetchOwnedChromeCdpJson<{ webSocketDebuggerUrl?: string }>(
      '/json/version'
    );
    if (!version?.webSocketDebuggerUrl) throw new Error('Owned Chrome CDP endpoint is unavailable');
    return await this.callOwnedChromeCdp(version.webSocketDebuggerUrl, method, params, timeoutMs);
  }

  private async waitForOwnedChromeTarget(
    targetId: string,
    timeoutMs: number
  ): Promise<OwnedChromeCdpTarget | null> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let lastTarget: OwnedChromeCdpTarget | null = null;
    while (Date.now() <= deadline) {
      const target = (await this.listOwnedChromeCdpTargets()).find(item => item.id === targetId);
      lastTarget = target ?? null;
      if (target && target.url && target.url !== 'about:blank') return target;
      if (Date.now() >= deadline) break;
      await this.sleep(100);
    }
    return lastTarget;
  }

  private async sendOwnedChromeCdpMessage(message: any, timeoutMs: number): Promise<any> {
    const type = typeof message?.type === 'string' ? message.type : '';
    if (type === 'ping' || type === 'status') {
      return { ok: true, connected: true, transport: 'cdp' };
    }

    if (type === 'listTabs') {
      const targets = await this.listOwnedChromeCdpTargets();
      const tabs = await Promise.all(
        targets.map(async (target, index) => {
          let windowId: number | undefined;
          let active = index === 0;
          try {
            const windowResult = await this.callOwnedChromeBrowserCdp(
              'Browser.getWindowForTarget',
              { targetId: target.id },
              timeoutMs
            );
            if (typeof windowResult?.windowId === 'number') windowId = windowResult.windowId;
            if (target.webSocketDebuggerUrl) {
              const visibility = await this.callOwnedChromeCdp(
                target.webSocketDebuggerUrl,
                'Runtime.evaluate',
                { expression: 'document.visibilityState', returnByValue: true },
                Math.min(timeoutMs, 2000)
              );
              active = visibility?.result?.value === 'visible';
            }
          } catch {
            // Target metadata remains useful when window or visibility probing races a close.
          }
          return {
            id: this.ownedChromeTabIdForTarget(target.id),
            index,
            url: target.url,
            title: target.title,
            active,
            windowId,
          };
        })
      );
      return { ok: true, tabs };
    }

    if (type === 'openTab') {
      const requestedUrl =
        typeof message.url === 'string' && message.url ? message.url : 'about:blank';
      const created = await this.callOwnedChromeBrowserCdp(
        'Target.createTarget',
        {
          url: 'about:blank',
          newWindow: false,
          background: message.active === false,
        },
        timeoutMs
      );
      if (typeof created?.targetId !== 'string') {
        return { ok: false, error: 'Chrome did not return a target id' };
      }
      const tabId = this.ownedChromeTabIdForTarget(created.targetId);
      if (requestedUrl !== 'about:blank') {
        const createdTarget = await this.resolveOwnedChromeCdpTarget(tabId);
        if (!createdTarget?.webSocketDebuggerUrl) {
          return { ok: false, error: 'Created Chrome tab is unavailable' };
        }
        await this.callOwnedChromeCdp(
          createdTarget.webSocketDebuggerUrl,
          'Page.navigate',
          { url: requestedUrl },
          timeoutMs
        );
      }
      if (message.waitForLoad === true) {
        await this.waitForOwnedChromeTarget(
          created.targetId,
          Number(message.timeoutMs) || timeoutMs
        );
      }
      return { ok: true, tabId };
    }

    const target = await this.resolveOwnedChromeCdpTarget(message?.tabId);
    if (!target?.webSocketDebuggerUrl) {
      return { ok: false, error: 'Chrome tab is unavailable' };
    }
    const tabId = this.ownedChromeTabIdForTarget(target.id);

    if (type === 'navigateTab') {
      if (typeof message.url !== 'string' || !message.url) {
        return { ok: false, error: 'Navigation URL is required' };
      }
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Page.navigate',
        { url: message.url },
        timeoutMs
      );
      const refreshed =
        message.waitForLoad === true
          ? await this.waitForOwnedChromeTarget(target.id, Number(message.timeoutMs) || timeoutMs)
          : null;
      return {
        ok: true,
        tabId,
        url: refreshed?.url ?? message.url,
        title: refreshed?.title,
      };
    }

    if (type === 'closeTab') {
      await this.callOwnedChromeBrowserCdp(
        'Target.closeTarget',
        { targetId: target.id },
        timeoutMs
      );
      return { ok: true, tabId };
    }

    if (type === 'switchTab') {
      await this.callOwnedChromeBrowserCdp(
        'Target.activateTarget',
        { targetId: target.id },
        timeoutMs
      );
      return { ok: true, tabId };
    }

    if (type === 'getPageInfo') {
      return { ok: true, tabId, title: target.title, url: target.url };
    }

    if (type === 'executeScript' || type === 'evalRuntime') {
      const expression = type === 'executeScript' ? message.code : message.expression;
      const runtimeResult = await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Runtime.evaluate',
        {
          expression: String(expression ?? ''),
          awaitPromise: true,
          returnByValue: true,
          allowUnsafeEvalBlockedByCSP: true,
        },
        Number(message.timeoutMs) || timeoutMs
      );
      if (type === 'evalRuntime') return { ok: true, tabId, result: runtimeResult };
      return { ...decodeRuntimeEvaluation(runtimeResult), tabId };
    }

    if (type === 'captureScreenshot') {
      const result = await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Page.captureScreenshot',
        { format: 'png', fromSurface: true },
        timeoutMs
      );
      return result?.data
        ? { ok: true, tabId, dataUrl: `data:image/png;base64,${result.data}` }
        : { ok: false, error: 'Chrome returned no screenshot data' };
    }

    if (type === 'dispatchMouseClick') {
      const base = {
        x: Number(message.x) || 0,
        y: Number(message.y) || 0,
        button: message.button || 'left',
        clickCount: Number(message.clickCount) || 1,
      };
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Input.dispatchMouseEvent',
        { ...base, type: 'mousePressed' },
        timeoutMs
      );
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Input.dispatchMouseEvent',
        { ...base, type: 'mouseReleased' },
        timeoutMs
      );
      return { ok: true, tabId };
    }

    if (type === 'dispatchMouseWheel') {
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Input.dispatchMouseEvent',
        {
          type: 'mouseWheel',
          x: Number(message.x) || 0,
          y: Number(message.y) || 0,
          deltaX: Number(message.deltaX) || 0,
          deltaY: Number(message.deltaY) || 0,
        },
        timeoutMs
      );
      return { ok: true, tabId };
    }

    if (type === 'insertText') {
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Input.insertText',
        { text: String(message.text ?? '') },
        timeoutMs
      );
      return { ok: true, tabId };
    }

    if (type === 'dispatchKeyEvent') {
      if (message.events !== undefined)
        throw new Error(
          'Paced keyboard batch requires the extension transport; input was not replayed'
        );
      const params = {
        type: message.keyEventType || 'keyDown',
        key: message.key,
        code: message.code,
        text: message.text,
        windowsVirtualKeyCode: message.windowsVirtualKeyCode,
        nativeVirtualKeyCode: message.nativeVirtualKeyCode,
        modifiers: message.modifiers,
        commands: message.commands,
      };
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'Input.dispatchKeyEvent',
        Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)),
        timeoutMs
      );
      return { ok: true, tabId };
    }

    if (type === 'sendDebuggerCommand') {
      const result = await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        String(message.method ?? ''),
        message.params && typeof message.params === 'object' ? message.params : {},
        timeoutMs
      );
      return { ok: true, tabId, result };
    }

    if (type === 'setFileInputFiles') {
      const document = await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'DOM.getDocument',
        {},
        timeoutMs
      );
      const node = await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'DOM.querySelector',
        { nodeId: document?.root?.nodeId, selector: String(message.selector) },
        timeoutMs
      );
      if (!node?.nodeId) return { ok: false, error: 'File input was not found' };
      await this.callOwnedChromeCdp(
        target.webSocketDebuggerUrl,
        'DOM.setFileInputFiles',
        { nodeId: node.nodeId, files: message.filePaths },
        timeoutMs
      );
      return {
        ok: true,
        tabId,
        selector: message.selector,
        fileCount: Array.isArray(message.filePaths) ? message.filePaths.length : 0,
      };
    }

    if (type === 'setNetworkPolicy') {
      const allowedOrigins = Array.isArray(message.allowedOrigins) ? message.allowedOrigins : [];
      return allowedOrigins.length === 0
        ? { ok: true, tabId, allowedOrigins, active: false }
        : {
            ok: false,
            error: 'Restricted network policies require persistent CDP interception',
          };
    }

    return { ok: false, error: `Unsupported direct Chrome command: ${type || 'unknown'}` };
  }

  private async isChromeProcessRunning(): Promise<boolean> {
    try {
      if (process.platform === 'win32') {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe'\" | Select-Object -First 1).ProcessId`,
          ],
          { encoding: 'utf8', timeout: 3000, windowsHide: true }
        );
        return stdout.trim().length > 0;
      }

      const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'command='], {
        encoding: 'utf8',
        timeout: 3000,
      });
      return stdout
        .split('\n')
        .some(command =>
          process.platform === 'darwin'
            ? command.includes('/Google Chrome.app/Contents/MacOS/Google Chrome')
            : /(^|\/)chrome(\s|$)|(^|\/)chromium(\s|$)/i.test(command)
        );
    } catch {
      return false;
    }
  }

  private async bootstrapChromeWindowForExtension(
    reason: string,
    preferredUrl?: string
  ): Promise<boolean> {
    if (this.chromeWindowBootstrapInFlight) {
      return await this.chromeWindowBootstrapInFlight;
    }

    const bootstrap = this.bootstrapChromeWindowForExtensionOnce(reason, preferredUrl);
    this.chromeWindowBootstrapInFlight = bootstrap;
    try {
      return await bootstrap;
    } finally {
      if (this.chromeWindowBootstrapInFlight === bootstrap) {
        this.chromeWindowBootstrapInFlight = null;
      }
    }
  }

  private async bootstrapChromeWindowForExtensionOnce(
    reason: string,
    preferredUrl?: string
  ): Promise<boolean> {
    if (!(await this.isChromeInstalled().catch(() => false))) {
      return false;
    }

    const profileDirectory = this.resolvePreferredProfileDirectoryForExtension();
    if (!profileDirectory) {
      console.warn(
        `⚠️ [ChromeExtensionService] No Chrome profile with the Aglit extension is available (${reason})`
      );
      return false;
    }
    const chromeRunning = await this.isChromeProcessRunning();
    if (!shouldBootstrapChromeWindow({ chromeRunning, preferredUrl })) {
      console.warn(
        `⚠️ [ChromeExtensionService] Chrome is already running; refusing to open another recovery window (${reason})`
      );
      return false;
    }
    const now = Date.now();
    if (now - this.lastChromeWindowBootstrapAttemptMs < this.chromeWindowBootstrapCooldownMs) {
      return false;
    }
    this.lastChromeWindowBootstrapAttemptMs = now;
    const launchArgs = buildChromeProfileBootstrapArgs({
      profileDirectory,
      preferredUrl,
    });

    try {
      if (process.platform === 'darwin') {
        const proc = this.spawnOwnedChrome(
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          launchArgs,
          { detached: true, stdio: 'ignore' }
        );
        proc.unref();
        await this.sleep(700);
        return true;
      }

      if (process.platform === 'win32') {
        const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
        const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
        const localAppData = process.env.LOCALAPPDATA;
        const candidates = [
          path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          localAppData
            ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
            : '',
        ].filter(candidate => candidate && fs.existsSync(candidate));
        const executable = candidates[0];
        if (!executable) {
          return false;
        }
        const proc = this.spawnOwnedChrome(executable, launchArgs, {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        proc.unref();
        await this.sleep(700);
        return true;
      }

      const executable = resolveLinuxChromeExecutablePath();
      if (!executable) {
        console.warn(
          `⚠️ [ChromeExtensionService] No usable Linux Chrome/Chromium executable for extension recovery (${reason})`
        );
        return false;
      }
      const proc = this.spawnOwnedChrome(executable, launchArgs, {
        detached: true,
        stdio: 'ignore',
      });
      proc.unref();
      await this.sleep(2500);
      return true;
    } catch (error) {
      console.warn(
        `⚠️ [ChromeExtensionService] Failed to bootstrap Chrome window (${reason}):`,
        error
      );
      return false;
    }
  }

  private async recoverFromNativeConnectionClosed(
    outboundMessage: any,
    timeoutMs: number,
    attempt: number,
    reason: string
  ): Promise<any> {
    const canRetry = attempt + 1 < this.nativeMessageMaxAttempts;
    const retryAllowedByType = this.isSafeNativeMessageRetry(outboundMessage);
    if (!canRetry || !retryAllowedByType) {
      throw new Error(reason);
    }

    await this.recoverNativeHostPort('native-connection-closed', outboundMessage);

    await this.sleep(this.nativeMessageRetryBaseBackoffMs * (attempt + 1));
    return await this.sendNativeMessage(outboundMessage, timeoutMs, attempt + 1);
  }

  private async recoverNativeHostPort(
    reason: string,
    outboundMessage?: any
  ): Promise<number | null> {
    this.refreshAvailability();
    this.clearNativeHostPortFile();
    await this.ensureNativeHostInstalled(reason);

    let connectedPort = await this.discoverConnectedNativeHostPort();
    if (connectedPort !== null) {
      return connectedPort;
    }

    await this.bootstrapChromeWindowForExtension(
      reason,
      typeof outboundMessage?.url === 'string' ? outboundMessage.url : undefined
    );

    for (let pollAttempt = 0; pollAttempt < 3; pollAttempt += 1) {
      await this.sleep(this.nativeMessageRetryBaseBackoffMs * (pollAttempt + 1));
      connectedPort = await this.discoverConnectedNativeHostPort();
      if (connectedPort !== null) {
        return connectedPort;
      }
    }

    return await this.discoverNativeHostPort();
  }

  private async sleep(ms: number): Promise<void> {
    if (!(Number.isFinite(ms) && ms > 0)) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, ms));
  }

  private async maybeCanonicalizeNativeHostPort(storedPort: number): Promise<number> {
    const now = Date.now();
    if (
      now - this.lastNativeHostPortCanonicalizationCheckMs <
      this.nativeHostPortCanonicalizationIntervalMs
    ) {
      return storedPort;
    }
    this.lastNativeHostPortCanonicalizationCheckMs = now;
    const discoveredPort = await this.discoverNativeHostPort();
    if (discoveredPort !== null) {
      if (discoveredPort !== storedPort) {
        console.warn(
          '⚠️ [ChromeExtensionService] Canonicalized native host port from deterministic discovery',
          {
            previousPort: storedPort,
            discoveredPort,
            expectedUserDataPath: this.getExpectedUserDataPathForHost(),
          }
        );
      }
      return discoveredPort;
    }
    return storedPort;
  }

  private isSmokeNativeHostRangeKey(rangeKey: NativeHostPortRangeKey): boolean {
    return rangeKey === 'smokeCanary' || rangeKey === 'smokeRelease';
  }

  private shouldAllowSmokeManifestRefresh(): boolean {
    const allowSmokeManifestRefresh = `${
      process.env.AGLIT_SMOKE_ALLOW_NATIVE_HOST_MANIFEST_REFRESH || ''
    }`
      .trim()
      .toLowerCase();
    return (
      allowSmokeManifestRefresh === '1' ||
      allowSmokeManifestRefresh === 'true' ||
      allowSmokeManifestRefresh === 'yes' ||
      allowSmokeManifestRefresh === 'on'
    );
  }

  private shouldSkipNativeHostManifestMutation(): boolean {
    const portRangeKey = this.getNativeHostPortRangeKey();
    return this.isSmokeNativeHostRangeKey(portRangeKey) && !this.shouldAllowSmokeManifestRefresh();
  }

  private async ensureNativeHostInstalled(reason: string): Promise<void> {
    if (this.shouldSkipNativeHostManifestMutation()) {
      console.log(
        `🔒 [ChromeExtensionService] Skipping native host manifest refresh (${reason}) for smoke userData to avoid mutating dev/prod manifests`
      );
      return;
    }

    const now = Date.now();
    if (now - this.lastNativeHostInstallAttempt < this.nativeHostInstallCooldownMs) {
      return;
    }
    this.lastNativeHostInstallAttempt = now;
    try {
      console.log(`🔧 [ChromeExtensionService] Refreshing native host manifest (${reason})`);
      await this.installNativeMessagingHost();
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Failed to refresh native host manifest:', error);
    }
  }

  /**
   * Load or generate the shared secret
   */
  private ensureSharedSecret(): string {
    if (this.sharedSecret) {
      return this.sharedSecret;
    }

    const secretPath = this.getSecretFilePath();

    try {
      // Try to load existing secret
      if (fs.existsSync(secretPath)) {
        this.sharedSecret = fs.readFileSync(secretPath, 'utf-8').trim();
        console.log('🔑 [ChromeExtensionService] Loaded existing shared secret');
      } else {
        // Generate new secret
        this.sharedSecret = crypto.randomBytes(32).toString('hex');

        // Ensure parent directory exists
        const parentDir = path.dirname(secretPath);
        if (!fs.existsSync(parentDir)) {
          fs.mkdirSync(parentDir, { recursive: true });
        }

        // Write with secure permissions
        fs.writeFileSync(secretPath, this.sharedSecret, { mode: 0o600 });
        console.log('🔑 [ChromeExtensionService] Generated new shared secret');
      }
    } catch (error) {
      console.error('❌ [ChromeExtensionService] Failed to load/generate secret:', error);
      // Fallback to environment variable or temporary secret
      this.sharedSecret =
        process.env.AGLIT_EXTENSION_SECRET || crypto.randomBytes(32).toString('hex');
    }

    return this.sharedSecret;
  }

  /**
   * Get the shared secret
   */
  getSharedSecret(): string {
    return this.ensureSharedSecret();
  }

  /**
   * Distribute the shared secret to the Chrome extension via Chrome storage
   */
  async distributeSecretToExtension(extensionId?: string): Promise<boolean> {
    try {
      const secret = this.getSharedSecret();

      // Use AppleScript to inject the secret into Chrome's extension storage
      // This requires Chrome to be running and the extension to be installed
      const script = `
        tell application "Google Chrome"
          set extensionUrl to "chrome-extension://${extensionId || '*'}/popup.html"

          -- Execute JavaScript in extension context to set storage
          tell active tab of front window to execute javascript "
            chrome.storage.local.set({extensionSecret: '${secret}'}, function() {
              console.log('[Aglit] Shared secret distributed');
            });
          "
        end tell
      `;

      // Note: This approach has limitations - we can't directly access extension storage
      // A better approach is to have the extension request the secret via native messaging
      console.log(
        '⚠️ [ChromeExtensionService] Secret distribution requires native messaging handshake'
      );

      return false; // Not yet implemented - extension will request via native messaging
    } catch (error) {
      console.error('❌ [ChromeExtensionService] Failed to distribute secret:', error);
      return false;
    }
  }

  /**
   * Check if the Chrome extension is installed and available
   */
  async isExtensionAvailable(): Promise<boolean> {
    // Use cached result if recent
    const now = Date.now();
    if (this.extensionAvailable !== null && now - this.lastCheckTime < this.checkCacheDurationMs) {
      return this.extensionAvailable;
    }

    try {
      // Try to ping the extension via native messaging
      const result = await this.sendNativeMessage({ type: 'ping' }, 2000);
      this.extensionAvailable = result.ok === true && result.message === 'pong';
      this.lastCheckTime = now;

      if (this.extensionAvailable) {
        console.log('✅ [ChromeExtensionService] Extension is available');
      } else {
        console.log('⚠️ [ChromeExtensionService] Extension ping failed:', result);
        if (!this.extensionAvailable) {
          const connectedPort = await this.discoverConnectedNativeHostPort();
          if (connectedPort !== null) {
            try {
              const retryResult = await this.sendNativeMessage({ type: 'ping' }, 2000);
              this.extensionAvailable = retryResult.ok === true && retryResult.message === 'pong';
              if (this.extensionAvailable) {
                console.log(
                  `✅ [ChromeExtensionService] Extension recovered via connected native host port ${connectedPort}`
                );
              }
            } catch (retryError) {
              console.warn(
                '⚠️ [ChromeExtensionService] Retry ping after connected-port discovery failed:',
                retryError instanceof Error ? retryError.message : String(retryError)
              );
            }
          }
        }
        this.logAvailabilityFailure('ping-failed', {
          result,
          ...this.getNativeHostDebugInfo(),
        });
      }

      return this.extensionAvailable;
    } catch (error) {
      this.extensionAvailable = false;
      this.lastCheckTime = now;
      this.logAvailabilityFailure('ping-error', {
        error: error instanceof Error ? error.message : String(error),
        ...this.getNativeHostDebugInfo(),
      });
      const connectedPort = await this.discoverConnectedNativeHostPort();
      if (connectedPort !== null) {
        try {
          const retryResult = await this.sendNativeMessage({ type: 'ping' }, 2000);
          this.extensionAvailable = retryResult.ok === true && retryResult.message === 'pong';
          if (this.extensionAvailable) {
            console.log(
              `✅ [ChromeExtensionService] Extension recovered after ping-error via native host port ${connectedPort}`
            );
            return true;
          }
        } catch (retryError) {
          console.warn(
            '⚠️ [ChromeExtensionService] Retry ping after ping-error discovery failed:',
            retryError instanceof Error ? retryError.message : String(retryError)
          );
        }
      }
      console.log(
        '⚠️ [ChromeExtensionService] Extension not available:',
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }
  }

  async getExtensionStatus(options?: { readOnly?: boolean }): Promise<{
    connected?: boolean;
    connectionError?: string;
    userScriptsSupported?: boolean;
    userScriptsEnabled?: boolean;
    userScriptsRegistered?: number;
    userScriptsConfigured?: boolean;
    userScriptsLastError?: string | null;
    extensionId?: string | null;
    extensionVersion?: string | null;
    protocolVersion?: number;
    capabilities?: string[];
    fileSchemeAccessAllowed?: boolean | null;
  }> {
    try {
      const response = await this.sendNativeMessage(
        { type: 'status' },
        2000,
        0,
        !options?.readOnly
      );
      if (!response || typeof response !== 'object' || !response.ok) {
        return {
          connected: false,
          connectionError: response?.error || 'Extension status unavailable',
        };
      }
      return {
        connected: true,
        extensionId: response.extensionId ?? null,
        extensionVersion: response.extensionVersion ?? null,
        protocolVersion: response.protocolVersion ?? 1,
        capabilities: Array.isArray(response.capabilities) ? response.capabilities : [],
        userScriptsSupported: response.userScriptsSupported,
        userScriptsEnabled: response.userScriptsEnabled,
        userScriptsRegistered: response.userScriptsRegistered,
        userScriptsConfigured: response.userScriptsConfigured,
        userScriptsLastError: response.userScriptsLastError ?? null,
        fileSchemeAccessAllowed:
          typeof response.fileSchemeAccessAllowed === 'boolean'
            ? response.fileSchemeAccessAllowed
            : response.fileSchemeAccessAllowed === null
              ? null
              : undefined,
      };
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Failed to fetch extension status:', error);
      return {
        connected: false,
        connectionError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Force refresh the extension availability check
   */
  refreshAvailability(): void {
    this.extensionAvailable = null;
    this.lastCheckTime = 0;
  }

  private async ensureAvailable(options?: ExtensionAvailabilityOptions): Promise<boolean> {
    if (options?.skipAvailabilityCheck) {
      return true;
    }
    return await this.isExtensionAvailable();
  }

  private async recoverAvailabilityFromConnectedNativeHost(): Promise<boolean> {
    const connectedPort = await this.discoverConnectedNativeHostPort().catch(() => null);
    if (connectedPort === null) {
      return false;
    }

    // Discovery authenticates the host, verifies the expected userData/runtime owner, and,
    // on managed devices, verifies the extension identity. Reuse that connection instead of
    // spawning or focusing Chrome merely because the cached availability check went stale.
    this.extensionAvailable = true;
    this.lastCheckTime = Date.now();
    console.log(`✅ [ChromeExtensionService] Reusing connected native host port ${connectedPort}`);
    return true;
  }

  private async ensureOpenTabAvailable(
    options?: ExtensionAvailabilityOptions & { allowWindowBootstrap?: boolean },
    url?: string
  ): Promise<boolean> {
    let available = await this.ensureAvailable(options);
    if (options?.skipAvailabilityCheck) {
      const connectedPort = await this.discoverConnectedNativeHostPort().catch(() => null);
      available = connectedPort !== null;
    }
    if (!available) {
      available = await this.recoverAvailabilityFromConnectedNativeHost();
    }
    if (!available && options?.allowWindowBootstrap !== false) {
      const bootstrapped = await this.bootstrapChromeWindowForExtension(
        'open-tab-unavailable',
        url
      );
      if (bootstrapped) {
        for (let attempt = 0; attempt < 20 && !available; attempt += 1) {
          await this.sleep(250);
          const connectedPort = await this.discoverConnectedNativeHostPort().catch(() => null);
          available = connectedPort !== null;
        }
        if (!available) {
          this.refreshAvailability();
          available = await this.isExtensionAvailable();
        }
      }
    }
    return available;
  }

  private getPreparedBundleIdentity(): { extensionId: string; version: string } | null {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(this.getExtensionInstallPath(), 'manifest.json'), 'utf8')
      ) as { version?: string; key?: string };
      if (!manifest.version || !manifest.key) return null;
      const alphabet = 'abcdefghijklmnop';
      let expectedExtensionId = Array.from(
        crypto
          .createHash('sha256')
          .update(Buffer.from(manifest.key, 'base64'))
          .digest()
          .subarray(0, 16)
      )
        .map(byte => alphabet[byte >> 4] + alphabet[byte & 15])
        .join('');
      const managedMetadataPath = path.join(
        PathManager.getUserDataPath(),
        MANAGED_EXTENSION_METADATA_RELATIVE_PATH
      );
      if (
        (process.env.AGLIT_MANAGED_DEVICE === '1' ||
          process.env.AGLIT_MANAGED_DEVICE_ID ||
          process.env.AGLIT_MANAGED_CHROME_EXTENSION_ID) &&
        fs.existsSync(managedMetadataPath)
      ) {
        const managed = JSON.parse(fs.readFileSync(managedMetadataPath, 'utf8')) as {
          extensionId?: string;
          version?: string;
        };
        if (
          !managed.extensionId ||
          managed.version !== manifest.version ||
          managed.extensionId !== expectedExtensionId
        )
          return null;
        expectedExtensionId = managed.extensionId;
      }
      return { extensionId: expectedExtensionId, version: manifest.version };
    } catch {
      return null;
    }
  }

  private getExpectedManagedExtensionId(): string | undefined {
    // An operator may pin dev to the already-installed managed extension instead
    // of whichever legacy native host happens to have the lowest port.
    const explicit = process.env.AGLIT_MANAGED_CHROME_EXTENSION_ID?.trim();
    if (explicit) return /^[a-p]{32}$/.test(explicit) ? explicit : '';
    const ownerMetadata = path.join(
      this.getNativeHostUserDataPath(),
      MANAGED_EXTENSION_METADATA_RELATIVE_PATH
    );
    if (fs.existsSync(ownerMetadata)) {
      try {
        const metadata = JSON.parse(fs.readFileSync(ownerMetadata, 'utf8')) as {
          extensionId?: string;
        };
        const manifest = JSON.parse(
          fs.readFileSync(
            path.join(path.dirname(ownerMetadata), 'unpacked', 'manifest.json'),
            'utf8'
          )
        ) as { key?: string };
        if (!manifest.key) return '';
        const alphabet = 'abcdefghijklmnop';
        const derived = Array.from(
          crypto
            .createHash('sha256')
            .update(Buffer.from(manifest.key, 'base64'))
            .digest()
            .subarray(0, 16)
        )
          .map(byte => alphabet[byte >> 4] + alphabet[byte & 15])
          .join('');
        return derived === metadata.extensionId ? derived : '';
      } catch {
        return '';
      }
    }
    const managed =
      process.env.AGLIT_MANAGED_DEVICE === '1' ||
      process.env.AGLIT_MANAGED_DEVICE_ID ||
      process.env.AGLIT_MANAGED_CHROME_EXTENSION_ID;
    if (
      !managed ||
      !fs.existsSync(path.join(this.getExtensionInstallPath(), 'native-host-profile.js'))
    ) {
      return undefined;
    }
    // Empty identity is intentionally invalid, not permission to use a legacy host.
    return this.getPreparedBundleIdentity()?.extensionId ?? '';
  }

  async ensureInstalledBundleCurrent(throwOnFailure = false): Promise<boolean> {
    try {
      const prepared = this.getPreparedBundleIdentity();
      if (!prepared) return false;
      const { extensionId: expectedExtensionId, version: expectedVersion } = prepared;
      const isCurrent = (
        status: Awaited<ReturnType<ChromeExtensionService['getExtensionStatus']>>
      ) =>
        status.extensionId === expectedExtensionId && status.extensionVersion === expectedVersion;
      const status = await this.getExtensionStatus();
      if (isCurrent(status)) return true;
      const verify = async () => {
        const deadline = Date.now() + 15000;
        do {
          await this.sleep(250);
          this.refreshAvailability();
          if (isCurrent(await this.getExtensionStatus())) return true;
        } while (Date.now() < deadline);
        return false;
      };
      if (status.extensionId === expectedExtensionId) {
        const reload = await this.sendNativeMessage(
          {
            type: 'reloadExtension',
            expectedExtensionId,
            expectedVersion,
          },
          10000
        ).catch(() => null);
        if (reload?.ok && reload.extensionId === expectedExtensionId && (await verify()))
          return true;
      }
      // An older installed unpacked worker may not report its identity or support
      // native reload. Its private page loads the prepared files, checks the exact
      // ID/version and development install type, then reloads that worker only.
      // This does not install an absent extension or create another Chrome profile.
      const update = await this.openTab(
        `chrome-extension://${expectedExtensionId}/managed-update.html?id=${expectedExtensionId}&version=${encodeURIComponent(expectedVersion)}`,
        { active: false, waitForLoad: false, allowWindowBootstrap: false }
      );
      if (update.success && typeof update.tabId === 'number') {
        try {
          if (await verify()) return true;
        } finally {
          await this.closeTab(update.tabId).catch(error =>
            console.warn('[ChromeExtensionService] Could not close owned update tab:', error)
          );
        }
      }
      console.warn(
        `[ChromeExtensionService] Load the prepared extension once from ${this.getExtensionInstallPath()} in the existing Chrome profile; expected ${expectedExtensionId} v${expectedVersion}.`
      );
      return false;
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Prepared bundle did not become live:', error);
      if (throwOnFailure) throw error;
      return false;
    }
  }

  async ensureExtensionConnected(preferredUrl?: string): Promise<boolean> {
    this.refreshAvailability();
    await this.ensureNativeHostInstalled('explicit-extension-ensure');
    if (await this.isExtensionAvailable()) return true;
    if (await this.recoverAvailabilityFromConnectedNativeHost()) return true;
    // Explicit setup must activate the installed profile even if Chrome is only
    // showing its profile picker or another profile. Background recovery keeps
    // its no-extra-window guard; this path is deduplicated and rate limited.
    if (
      !(await this.bootstrapChromeWindowForExtension(
        'explicit-extension-ensure',
        preferredUrl || 'about:blank'
      ))
    )
      return false;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      this.refreshAvailability();
      if (await this.isExtensionAvailable()) return true;
      await this.sleep(500);
    }
    return false;
  }

  private normalizeControllerMetadataValue(
    value: unknown,
    maxLength: number = 128
  ): string | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    return trimmed.slice(0, maxLength);
  }

  private buildControllerMetadata(
    options?: ExtensionControllerMetadataOptions
  ): ExtensionControllerMetadataOptions {
    const agentId = this.normalizeControllerMetadataValue(options?.agentId, 128);
    const agentName = this.normalizeControllerMetadataValue(options?.agentName, 80);
    const agentDisplayName = this.normalizeControllerMetadataValue(options?.agentDisplayName, 80);
    const controllerName = this.normalizeControllerMetadataValue(options?.controllerName, 80);
    return {
      ...(agentId ? { agentId } : {}),
      ...(agentName ? { agentName } : {}),
      ...(agentDisplayName ? { agentDisplayName } : {}),
      ...(controllerName ? { controllerName } : {}),
    };
  }

  private getSerializedTabOperationKey(tabId?: number): string {
    return typeof tabId === 'number' && Number.isFinite(tabId) ? `tab:${tabId}` : 'active-tab';
  }

  private async runSerializedTabOperation<T>(
    tabId: number | undefined,
    operation: string,
    work: () => Promise<T>
  ): Promise<T> {
    const key = this.getSerializedTabOperationKey(tabId);
    const previous = this.serializedTabOperations.get(key) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>(resolve => {
      releaseCurrent = resolve;
    });
    const lane = previous.catch(() => undefined).then(() => current);
    this.serializedTabOperations.set(key, lane);

    let queueTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Bound queue admission without abandoning an in-flight tab operation:
      // releasing that operation early could reorder writes on this same tab.
      await Promise.race([
        previous.catch(() => undefined),
        new Promise<never>((_, reject) => {
          queueTimer = setTimeout(() => {
            reject(new Error(`Browser tab operation queue timed out (${operation}, ${key})`));
          }, 8_000);
        }),
      ]);
      clearTimeout(queueTimer);
      return await work();
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Serialized tab operation failed:', {
        operation,
        tabId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      clearTimeout(queueTimer);
      releaseCurrent();
      // A timed-out waiter must remain chained behind its predecessor until that
      // predecessor finishes, or a new write could bypass the still-running one.
      void lane.then(() => {
        if (this.serializedTabOperations.get(key) === lane) {
          this.serializedTabOperations.delete(key);
        }
      });
    }
  }

  /** Privileged credential transport: isolated-world function arguments, no code
   * strings, debugger fallback, logging, screenshots, or automatic replay. */
  async autofillManagedLogin(options: {
    tabId: number; origin: string; username: string; password: string; submit: boolean;
  }, authorize: () => boolean): Promise<{ success: boolean; filledUsername?: boolean; filledPassword?: boolean; submitted?: boolean }> {
    try {
      if (!Number.isSafeInteger(options.tabId) || options.tabId < 1 || !(await this.ensureAvailable())) {
        return { success: false };
      }
      const response = await this.runSerializedTabOperation(options.tabId, 'credentialAutofill', () => {
        if (!authorize()) return Promise.resolve({ ok: false });
        return this.sendNativeMessage({ type: 'credentialAutofill', ...options }, 10000);
      });
      return {
        success: response?.ok === true,
        filledUsername: response?.filledUsername === true,
        filledPassword: response?.filledPassword === true,
        submitted: response?.submitted === true,
      };
    } catch { return { success: false }; }
  }

  /** Approved provider-specific secret handoff. The native response is metadata
   * only; the generated value never crosses into the tool runtime or model. */
  async transferGoogleAppPassword(options: {
    sourceTabId: number; tabId: number; username: string; senderEmail: string;
  }, authorize: () => Promise<boolean>): Promise<{ success: boolean; filledPassword: boolean }> {
    try {
      if (options.sourceTabId === options.tabId ||
          ![options.sourceTabId, options.tabId].every(id => Number.isSafeInteger(id) && id > 0) ||
          !(await this.ensureAvailable())) return { success: false, filledPassword: false };
      const ids = [options.sourceTabId, options.tabId].sort((a, b) => a - b);
      const response = await this.runSerializedTabOperation(ids[0], 'googleAppPasswordTransfer', () =>
        this.runSerializedTabOperation(ids[1], 'googleAppPasswordTransfer', async () => {
          if (!(await authorize())) return { ok: false };
          return this.sendNativeMessage({ type: 'googleAppPasswordTransfer', ...options }, 10000);
        }));
      return { success: response?.ok === true, filledPassword: response?.filledPassword === true };
    } catch { return { success: false, filledPassword: false }; }
  }

  /** Execute JavaScript in the active Chrome tab via the extension. */
  async executeJavaScript(
    code: string,
    options?: {
      tabId?: number;
      timeoutMs?: number;
      controlIndicatorMutation?: boolean;
    } & ExtensionAvailabilityOptions &
      ExtensionControllerMetadataOptions
  ): Promise<ExtensionExecuteResult> {
    try {
      // Check if extension is available first
      const available = await this.ensureAvailable(options);
      if (!available) {
        return {
          success: false,
          error: 'Chrome extension not available',
        };
      }

      // Send execution request via native messaging
      const controllerMetadata = this.buildControllerMetadata(options);
      const timeoutMs =
        typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
          ? Math.min(Math.max(Math.trunc(options.timeoutMs), 1000), 60000)
          : ChromeExtensionService.DEFAULT_EXECUTE_JAVASCRIPT_TIMEOUT_MS;
      // The extension owns the execution deadline. Leave time for its terminal
      // response to cross native messaging instead of racing it with an identical
      // HTTP deadline and replacing the useful error with a transport timeout.
      const roundtripTimeoutMs = timeoutMs + 2500;
      const executeMessage = {
        type: 'executeScript',
        code,
        ...controllerMetadata,
        ...(options?.controlIndicatorMutation === true ? { controlIndicatorMutation: true } : {}),
        ...(typeof options?.tabId === 'number' ? { tabId: options.tabId } : {}),
        timeoutMs,
      };
      const response = await this.runSerializedTabOperation(
        options?.tabId,
        'executeJavaScript',
        () => this.sendNativeMessage(executeMessage, roundtripTimeoutMs)
      );

      if (response.ok) {
        const result = response.result;
        const isErrorObject = result && typeof result === 'object' && result.__aglit_error;
        if (isErrorObject) {
          const message = typeof result.message === 'string' ? result.message : '';
          const normalized = message.toLowerCase();
          const shouldRetry =
            normalized.includes('unsafe-eval') ||
            normalized.includes('trustedscript') ||
            normalized.includes('trusted type');

          if (shouldRetry) {
            const runtimeMessage = {
              type: 'evalRuntime',
              expression: code,
              ...controllerMetadata,
              ...(typeof options?.tabId === 'number' ? { tabId: options.tabId } : {}),
              timeoutMs,
            };
            const runtimeResponse = await this.sendNativeMessage(
              runtimeMessage,
              roundtripTimeoutMs
            );

            if (runtimeResponse.ok) {
              const runtimeResult = runtimeResponse.result;
              const decoded = decodeRuntimeEvaluation(runtimeResult);
              if (!decoded.ok) return { success: false, error: decoded.error };
              return {
                success: true,
                result: decoded.result,
                tabId:
                  typeof runtimeResponse.tabId === 'number'
                    ? runtimeResponse.tabId
                    : typeof response.tabId === 'number'
                      ? response.tabId
                      : undefined,
              };
            }

            return {
              success: false,
              error: runtimeResponse.error || message || 'Extension execution failed',
            };
          }

          return {
            success: false,
            error: message || 'Extension execution failed',
          };
        }

        return {
          success: true,
          result,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
        };
      }

      return {
        success: false,
        error: response.error || 'Extension execution failed',
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async executeStructuredDomAction(options: {
    tabId: number;
    action: 'query' | 'type';
    [key: string]: unknown;
  }): Promise<{ success: boolean; result?: any; error?: string; tabId?: number }> {
    try {
      const response = await this.runSerializedTabOperation(
        options.tabId,
        'structuredDomAction',
        () => this.sendNativeMessage({ type: 'structuredDomAction', ...options }, 10000)
      );
      return response?.ok
        ? { success: true, result: response, tabId: response.tabId }
        : { success: false, error: response?.error || 'DOM action failed', tabId: response?.tabId };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async addUserScript(options: {
    name: string;
    code: string;
    matches: string[];
    excludeMatches?: string[];
    runAt?: 'document_start' | 'document_idle';
    enabled?: boolean;
    observeDom?: boolean;
    requiresDebugger?: boolean;
    createdByAgentId?: string;
    createdBySessionId?: string;
  }): Promise<ExtensionAddScriptResult> {
    try {
      const available = await this.ensureAvailable();
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const response = await this.sendNativeMessage(
        {
          type: 'addScript',
          name: options.name,
          code: options.code,
          matches: options.matches,
          excludeMatches: options.excludeMatches,
          runAt: options.runAt,
          enabled: options.enabled,
          observeDom: options.observeDom,
          requiresDebugger: options.requiresDebugger,
          createdByAgentId: options.createdByAgentId,
          createdBySessionId: options.createdBySessionId,
        },
        10000
      );

      if (response.ok) {
        return {
          success: true,
          scriptId: response.scriptId,
          userScriptCount: response.userScriptCount,
          activeTabMatches: response.activeTabMatches,
        };
      }

      return {
        success: false,
        error: response.error || 'Failed to add user script',
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async updateUserScript(options: {
    scriptId: string;
    name?: string;
    code?: string;
    matches?: string[];
    excludeMatches?: string[];
    runAt?: 'document_start' | 'document_idle';
    enabled?: boolean;
    observeDom?: boolean;
    requiresDebugger?: boolean;
  }): Promise<ExtensionUpdateScriptResult> {
    try {
      const available = await this.ensureAvailable();
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const response = await this.sendNativeMessage(
        {
          type: 'updateScript',
          scriptId: options.scriptId,
          name: options.name,
          code: options.code,
          matches: options.matches,
          excludeMatches: options.excludeMatches,
          runAt: options.runAt,
          enabled: options.enabled,
          observeDom: options.observeDom,
          requiresDebugger: options.requiresDebugger,
        },
        10000
      );

      if (response.ok) {
        return {
          success: true,
          scriptId: response.scriptId ?? options.scriptId,
          userScriptCount: response.userScriptCount,
          activeTabMatches: response.activeTabMatches,
        };
      }

      return {
        success: false,
        error: response.error || 'Failed to update user script',
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async attachDebugger(
    tabId: number
  ): Promise<{ success: boolean; tabId?: number; error?: string }> {
    try {
      const available = await this.ensureAvailable();
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }
      let response = await this.sendNativeMessage({ type: 'attach', tabId, persist: true }, 12000);
      // Older installed extensions already support sendDebuggerCommand, but not attach.
      // Runtime.enable is idempotent and its handler attaches the exact requested tab.
      // Never replay an arbitrary browser mutation after a timeout.
      if (!response.ok && /unknown native message type/i.test(response.error || '')) {
        response = await this.sendNativeMessage(
          { type: 'sendDebuggerCommand', tabId, method: 'Runtime.enable', params: {} },
          12000
        );
      }
      if (response.ok) {
        return { success: true, tabId: response.tabId ?? tabId };
      }
      return { success: false, error: response.error || 'Failed to attach debugger' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Get current page info (title, URL) from the active tab
   */
  async getPageInfo(options?: {
    tabId?: number;
    skipAvailabilityCheck?: boolean;
    timeoutMs?: number;
  }): Promise<{ title?: string; url?: string } | null> {
    try {
      const available = await this.ensureAvailable(options);
      if (!available) {
        return null;
      }

      const timeoutMs =
        typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
          ? Math.min(Math.max(Math.trunc(options.timeoutMs), 250), 5000)
          : 1500;
      const response = await this.sendNativeMessage(
        { type: 'getPageInfo', tabId: options?.tabId },
        timeoutMs
      );
      if (response.ok) {
        return {
          title: response.title,
          url: response.url,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Request a download via the Chrome extension   * This uses Chrome's native downloads API which handles:
   * - Authentication (preserves cookies)
   * - No CORS restrictions
   * - Real-time progress tracking
   * - Automatic file naming
   */
  async requestDownload(
    url: string,
    fileName?: string,
    streamId?: string,
    saveAs?: boolean
  ): Promise<{
    success: boolean;
    downloadId?: number;
    streamId?: string;
    error?: string;
  }> {
    try {
      const available = await this.ensureAvailable();
      if (!available) {
        return {
          success: false,
          error: 'Chrome extension not available',
        };
      }

      const response = await this.sendNativeMessage(
        {
          type: 'download',
          url,
          fileName,
          streamId,
          saveAs: saveAs || false,
        },
        30000 // 30 second timeout for download to start
      );

      if (response.ok) {
        return {
          success: true,
          downloadId: response.downloadId,
          streamId: response.streamId,
        };
      } else {
        return {
          success: false,
          error: response.error || 'Download request failed',
        };
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Get download progress from the Chrome extension
   */
  async getDownloadProgress(downloadId: number): Promise<{
    success: boolean;
    downloadId?: number;
    streamId?: string;
    state?: string;
    bytesReceived?: number;
    totalBytes?: number;
    fileName?: string;
    url?: string;
    paused?: boolean;
    canResume?: boolean;
    error?: string;
  }> {
    try {
      const available = await this.isExtensionAvailable();
      if (!available) {
        return {
          success: false,
          error: 'Chrome extension not available',
        };
      }

      const response = await this.sendNativeMessage(
        {
          type: 'getDownloadProgress',
          downloadId,
        },
        5000
      );

      if (response.ok) {
        return {
          success: true,
          downloadId: response.downloadId,
          streamId: response.streamId,
          state: response.state,
          bytesReceived: response.bytesReceived,
          totalBytes: response.totalBytes,
          fileName: response.fileName,
          url: response.url,
          paused: response.paused,
          canResume: response.canResume,
        };
      } else {
        return {
          success: false,
          error: response.error || 'Failed to get download progress',
        };
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Send a message to the Chrome extension via native messaging
   * This connects to the native host's HTTP server which forwards messages to the extension
   */
  private async sendNativeMessage(
    message: any,
    timeoutMs: number = 5000,
    attempt: number = 0,
    allowRecovery: boolean = true
  ): Promise<any> {
    const outboundMessage = this.ensureNativeMessageRequestIdentity(message);
    let port = allowRecovery
      ? await this.resolveNativeHostPort()
      : await this.discoverConnectedNativeHostPort(false);
    if (port === null) {
      if (!allowRecovery)
        throw new Error(
          'Native host unavailable; read-only diagnostics did not launch Chrome or reinstall the host'
        );
      port = await this.recoverNativeHostPort('native-host-port-unresolved', outboundMessage);
      if (port === null) {
        this.logAvailabilityFailure('native-host-port-unresolved', this.getNativeHostDebugInfo());
        throw new Error(
          'Native host not running - Chrome extension must be running to use this feature'
        );
      }
    }
    let activePort: number = port;

    return new Promise((resolve, reject) => {
      let request: import('http').ClientRequest | undefined;
      let settled = false;
      const finalize = (fn: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const handleTimeout = async (reason: string) => {
        const messageType =
          typeof outboundMessage?.type === 'string' ? outboundMessage.type : 'unknown';
        console.warn(`[ChromeExtensionService] ${reason} (${messageType})`);
        const canRetry = attempt + 1 < this.nativeMessageMaxAttempts;
        const retryAllowedByType = this.isSafeNativeMessageRetry(outboundMessage);

        if (!allowRecovery || !canRetry || !retryAllowedByType) {
          reject(new Error(reason));
          return;
        }

        this.refreshAvailability();
        const hostHealthy = await this.probeNativeHostPort(activePort);

        // Avoid duplicate side effects on timeout unless host health indicates
        // the request likely never reached extension, or message type is idempotent.
        if (!hostHealthy) {
          this.clearNativeHostPortFile();
          await this.ensureNativeHostInstalled('native-host-timeout');
          await this.discoverNativeHostPort();
        } else {
          const connectedPort = await this.discoverConnectedNativeHostPort();
          if (connectedPort !== null) {
            activePort = connectedPort;
          }
        }

        await this.sleep(this.nativeMessageRetryBaseBackoffMs * (attempt + 1));
        try {
          const retry = await this.sendNativeMessage(outboundMessage, timeoutMs, attempt + 1);
          resolve(retry);
          return;
        } catch (retryError) {
          reject(retryError);
          return;
        }
      };

      const timer = setTimeout(() => {
        finalize(() => {
          request?.destroy();
          void handleTimeout('Native messaging timeout').catch(reject);
        });
      }, timeoutMs);

      try {
        // Send HTTP POST to native host
        const http = require('http');
        const postData = JSON.stringify(outboundMessage);

        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: activePort,
            path: '/',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(postData),
              [NATIVE_HOST_HTTP_AUTH_HEADER]: this.ensureSharedSecret(),
            },
            timeout: timeoutMs,
          },
          (res: any) => {
            let body = '';
            res.on('data', (chunk: Buffer) => {
              body += chunk.toString();
            });
            res.on('end', () => {
              finalize(() => {
                void (async () => {
                  try {
                    const response = JSON.parse(body);
                    if (this.isNativeConnectionClosedError(response?.error)) {
                      if (!allowRecovery) {
                        reject(new Error(response.error || 'Native extension connection closed'));
                        return;
                      }
                      try {
                        const retried = await this.recoverFromNativeConnectionClosed(
                          outboundMessage,
                          timeoutMs,
                          attempt,
                          response?.error || 'Native extension connection closed'
                        );
                        resolve(retried);
                        return;
                      } catch (retryError) {
                        reject(retryError);
                        return;
                      }
                    }
                    resolve(response);
                  } catch (error) {
                    console.warn(
                      '[ChromeExtensionService] Invalid JSON response from native host:',
                      body
                    );
                    reject(new Error(`Invalid JSON response from native host: ${body}`));
                  }
                })();
              });
            });
          }
        );

        req.on('error', async (error: Error) => {
          finalize(() => {
            void (async () => {
              console.warn(
                '[ChromeExtensionService] Native host connection failed:',
                error.message
              );
              const canRetry = attempt + 1 < this.nativeMessageMaxAttempts;
              if (!allowRecovery) {
                reject(new Error(`Native host connection failed: ${error.message}`));
                return;
              }
              if (error.message.includes('ECONNREFUSED') && canRetry) {
                this.clearNativeHostPortFile();
                this.refreshAvailability();
                await this.ensureNativeHostInstalled('connection-refused');
                const discovered = await this.discoverNativeHostPort();
                if (discovered !== null) {
                  try {
                    await this.sleep(this.nativeMessageRetryBaseBackoffMs * (attempt + 1));
                    const retry = await this.sendNativeMessage(
                      outboundMessage,
                      timeoutMs,
                      attempt + 1
                    );
                    resolve(retry);
                    return;
                  } catch (retryError) {
                    reject(retryError);
                    return;
                  }
                }
              }
              void this.ensureNativeHostInstalled('connection-failed');
              reject(new Error(`Native host connection failed: ${error.message}`));
            })().catch(reject);
          });
        });

        request = req;
        req.on('timeout', () => {
          req.destroy();
          finalize(() => {
            void handleTimeout('Native host request timeout').catch(reject);
          });
        });

        req.write(postData);
        req.end();
      } catch (error) {
        finalize(() => {
          reject(error);
        });
      }
    });
  }

  private ensureNativeMessageRequestIdentity(message: any): any {
    const existing =
      typeof message?.clientRequestId === 'string' ? message.clientRequestId.trim() : '';
    if (existing) {
      return message;
    }
    const requestId =
      typeof (crypto as any).randomUUID === 'function'
        ? (crypto as any).randomUUID()
        : crypto.randomBytes(16).toString('hex');
    return {
      ...(message && typeof message === 'object' ? message : {}),
      clientRequestId: requestId,
    };
  }

  private getNativeHostPortFilePath(): string {
    return this.storageManager.getFullFilePath(['logs', 'chrome-native-host.port'], {
      ensureDirectory: false,
    });
  }

  private normalizePathForComparison(input: string): string {
    return path.normalize(input).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }

  private isTrustedAglitUserDataPath(candidate: string | null | undefined): boolean {
    if (!candidate || typeof candidate !== 'string') {
      return false;
    }
    const normalized = this.normalizePathForComparison(candidate);
    return (
      normalized.includes('aglit ai') ||
      normalized.includes('aglit-smoke-release-userdata') ||
      normalized.includes('aglit smoke release userdata') ||
      normalized.includes('aglit-smoke-canary-userdata') ||
      normalized.includes('aglit smoke canary userdata')
    );
  }

  private isDevUserDataPath(): boolean {
    const normalizedUserDataPath = this.normalizePathForComparison(PathManager.getUserDataPath());
    if (normalizedUserDataPath.includes('aglit ai (dev)')) {
      return true;
    }
    if (normalizedUserDataPath.includes('/aglit ai')) {
      return false;
    }
    return PathManager.isDevMode();
  }

  private allowCrossInstallNativeHostFallback(): boolean {
    // Cross-install routing is never inferred from a path that merely looks trusted. Smoke probes
    // may opt in explicitly; normal dev/prod traffic must resolve its own named host and userData.
    return process.env.AGLIT_ALLOW_CROSS_INSTALL_NATIVE_HOST === '1';
  }

  private getExpectedUserDataPathForHost(): string {
    return this.normalizePathForComparison(this.getNativeHostUserDataPath());
  }

  private getNativeHostUserDataPath(): string {
    const currentUserDataPath = PathManager.getUserDataPath();
    const normalizedCurrentUserDataPath = this.normalizePathForComparison(currentUserDataPath);
    // Smoke runtimes own isolated port ranges and must never be redirected to the shared
    // production owner. Keeping their expected path local is what makes the manifest-mutation
    // guard below deterministic during canary/release validation.
    if (
      normalizedCurrentUserDataPath.includes('aglit-smoke-canary-userdata') ||
      normalizedCurrentUserDataPath.includes('aglit smoke canary userdata') ||
      normalizedCurrentUserDataPath.includes('aglit-smoke-release-userdata') ||
      normalizedCurrentUserDataPath.includes('aglit smoke release userdata')
    ) {
      return currentUserDataPath;
    }
    const currentMode: NativeHostOwnerMode = this.isDevUserDataPath() ? 'dev' : 'prod';
    if (this.getNativeHostOwnerMode() === currentMode) {
      return currentUserDataPath;
    }
    return path.join(
      path.dirname(currentUserDataPath),
      this.getNativeHostOwnerMode() === 'dev' ? 'Aglit AI (Dev)' : 'Aglit AI'
    );
  }

  private getNativeHostOwnerMode(): NativeHostOwnerMode {
    const configured = process.env.AGLIT_NATIVE_HOST_OWNER?.trim().toLowerCase();
    if (configured === 'dev' || configured === 'prod') {
      return configured;
    }
    // The authenticated shared Chrome profile uses the signed store extension. Its stable native
    // host is production-owned even while the local dev API is the caller. Unpacked extension
    // development opts into the isolated dev host explicitly with AGLIT_NATIVE_HOST_OWNER=dev.
    return 'prod';
  }

  private getNativeHostPortRangeKey(): NativeHostPortRangeKey {
    const expectedUserDataPath = this.getExpectedUserDataPathForHost();
    if (
      expectedUserDataPath.includes('aglit-smoke-canary-userdata') ||
      expectedUserDataPath.includes('aglit smoke canary userdata')
    ) {
      return 'smokeCanary';
    }
    if (
      expectedUserDataPath.includes('aglit-smoke-release-userdata') ||
      expectedUserDataPath.includes('aglit smoke release userdata')
    ) {
      return 'smokeRelease';
    }
    return this.getNativeHostOwnerMode();
  }

  private getNativeHostPortRange(): NativeHostPortRange {
    return NATIVE_HOST_PORT_RANGE[this.getNativeHostPortRangeKey()];
  }

  private getPreferredNativeHostName(): string {
    return this.getNativeHostOwnerMode() === 'dev' ? NATIVE_HOST_NAMES.dev : NATIVE_HOST_NAMES.prod;
  }

  private getNativeHostNamesForInstall(): string[] {
    return [this.getPreferredNativeHostName()];
  }

  private async findHealthyNativeHostPorts(
    startPort: number,
    endPort: number
  ): Promise<Array<{ port: number; probe: NativeHostProbeResult }>> {
    const healthyPorts: Array<{ port: number; probe: NativeHostProbeResult }> = [];
    for (let port = startPort; port <= endPort; port += 1) {
      const probe = await this.probeNativeHostPortDetailed(port);
      if (
        probe.ok &&
        (this.getExpectedManagedExtensionId() === undefined ||
          (await this.isNativeHostPortConnected(port)))
      ) {
        healthyPorts.push({ port, probe });
      }
    }
    return healthyPorts;
  }

  private buildNativeHostCandidatePorts(): number[] {
    const preferredRange = this.getNativeHostPortRange();
    const ranges: NativeHostPortRange[] = [
      preferredRange,
      ...Object.values(NATIVE_HOST_PORT_RANGE),
      LEGACY_NATIVE_HOST_PORT_RANGE,
    ];
    const seen = new Set<number>();
    const orderedPorts: number[] = [];
    for (const range of ranges) {
      for (let port = range.start; port <= range.end; port += 1) {
        if (seen.has(port)) {
          continue;
        }
        seen.add(port);
        orderedPorts.push(port);
      }
    }
    return orderedPorts;
  }

  private async isNativeHostPortConnected(port: number): Promise<boolean> {
    const expectedExtensionId = this.getExpectedManagedExtensionId();
    if (expectedExtensionId !== undefined && !expectedExtensionId) return false;
    return await new Promise(resolve => {
      const http = require('http');
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/',
          method: 'POST',
          timeout: 1200,
          headers: {
            'Content-Type': 'application/json',
            [NATIVE_HOST_HTTP_AUTH_HEADER]: this.ensureSharedSecret(),
          },
        },
        (res: {
          on: (event: string, cb: (chunk?: Buffer) => void) => void;
          statusCode?: number;
        }) => {
          let body = '';
          res.on('data', (chunk?: Buffer) => {
            if (!chunk) {
              return;
            }
            body += chunk.toString();
          });
          res.on('end', () => {
            if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
              resolve(false);
              return;
            }
            try {
              const parsed = JSON.parse(body) as {
                ok?: boolean;
                message?: string;
                extensionId?: string;
                extensionVersion?: string;
              };
              // Managed profiles must select their prepared extension, not an old
              // store worker sharing the same native-host secret.
              resolve(
                parsed.ok === true &&
                  (expectedExtensionId !== undefined
                    ? parsed.extensionId === expectedExtensionId
                    : parsed.message === 'pong')
              );
            } catch {
              resolve(false);
            }
          });
        }
      );

      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });

      try {
        req.write(JSON.stringify({ type: expectedExtensionId !== undefined ? 'status' : 'ping' }));
      } catch {
        resolve(false);
        return;
      }
      req.end();
    });
  }

  private chooseConnectedNativeHostMatch(
    matches: NativeHostConnectedMatch[],
    expectedUserDataPath: string,
    expectedRuntimeNodePath: string | null
  ): NativeHostConnectedMatch | null {
    if (!Array.isArray(matches) || matches.length === 0) {
      return null;
    }

    const exactMatches = matches.filter(match => {
      const candidatePath =
        typeof match.probe.userDataPath === 'string'
          ? this.normalizePathForComparison(match.probe.userDataPath)
          : '';
      return candidatePath.length > 0 && candidatePath === expectedUserDataPath;
    });
    if (exactMatches.length > 0) {
      const selectedPort = this.chooseDeterministicPort(exactMatches);
      return exactMatches.find(match => match.port === selectedPort) ?? null;
    }

    const sameInstallationMatches = matches.filter(match =>
      this.isProbeFromCurrentInstallation(match.probe, expectedRuntimeNodePath)
    );
    if (sameInstallationMatches.length > 0) {
      const selectedPort = this.chooseDeterministicPort(sameInstallationMatches);
      return sameInstallationMatches.find(match => match.port === selectedPort) ?? null;
    }

    if (!this.allowCrossInstallNativeHostFallback()) {
      return null;
    }

    const trustedMatches = matches.filter(
      match =>
        typeof match.probe.userDataPath === 'string' &&
        this.isTrustedAglitUserDataPath(match.probe.userDataPath)
    );
    if (trustedMatches.length > 0) {
      const selectedPort = this.chooseDeterministicPort(trustedMatches);
      return trustedMatches.find(match => match.port === selectedPort) ?? null;
    }

    const selectedPort = this.chooseDeterministicPort(matches);
    return matches.find(match => match.port === selectedPort) ?? null;
  }

  private async discoverConnectedNativeHostPort(persist: boolean = true): Promise<number | null> {
    const expectedUserDataPath = this.getExpectedUserDataPathForHost();
    const expectedRuntimeNodePath = this.getExpectedRuntimeNodePathForHost();
    const candidatePorts = this.buildNativeHostCandidatePorts();
    const connectedMatches: NativeHostConnectedMatch[] = [];

    for (const port of candidatePorts) {
      const probe = await this.probeNativeHostPortDetailed(port);
      if (!probe.ok) {
        continue;
      }
      const connected = await this.isNativeHostPortConnected(port);
      if (!connected) {
        continue;
      }
      connectedMatches.push({ port, probe });
    }

    const selected = this.chooseConnectedNativeHostMatch(
      connectedMatches,
      expectedUserDataPath,
      expectedRuntimeNodePath
    );
    if (!selected) {
      return null;
    }

    const portFile = this.getNativeHostPortFilePath();
    if (persist) this.persistNativeHostPort(portFile, selected.port);
    return selected.port;
  }

  private persistNativeHostPort(portFile: string, port: number): void {
    try {
      fs.writeFileSync(portFile, String(port));
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Failed to persist native host port:', error);
    }
  }

  private chooseDeterministicPort(
    matches: Array<{ port: number; probe: NativeHostProbeResult }>
  ): number {
    return [...matches].sort((a, b) => a.port - b.port)[0].port;
  }

  private getExpectedRuntimeNodePathForHost(): string | null {
    try {
      return this.normalizePathForComparison(PathManager.getNodeExecutablePath());
    } catch {
      return null;
    }
  }

  private isProbeFromCurrentInstallation(
    probe: NativeHostProbeResult,
    expectedRuntimeNodePath: string | null
  ): boolean {
    if (!expectedRuntimeNodePath) {
      return false;
    }
    return (
      typeof probe.runtimeNodePath === 'string' &&
      this.normalizePathForComparison(probe.runtimeNodePath) === expectedRuntimeNodePath
    );
  }

  private chooseTrustedMatchFromCurrentInstallation(
    matches: Array<{ port: number; probe: NativeHostProbeResult }>,
    expectedRuntimeNodePath: string | null
  ): { port: number; probe: NativeHostProbeResult } | null {
    if (!Array.isArray(matches) || matches.length === 0 || !expectedRuntimeNodePath) {
      return null;
    }
    const sameInstallationMatches = matches.filter(({ probe }) =>
      this.isProbeFromCurrentInstallation(probe, expectedRuntimeNodePath)
    );
    if (sameInstallationMatches.length === 0) {
      return null;
    }
    const selectedPort = this.chooseDeterministicPort(sameInstallationMatches);
    return sameInstallationMatches.find(match => match.port === selectedPort) ?? null;
  }

  private async resolveNativeHostPort(): Promise<number | null> {
    const portFile = this.getNativeHostPortFilePath();
    if (!fs.existsSync(portFile)) {
      console.warn('⚠️ [ChromeExtensionService] Native host port file missing:', portFile);
      void this.ensureNativeHostInstalled('port-file-missing');
      return await this.discoverNativeHostPort();
    }

    const port = parseInt(fs.readFileSync(portFile, 'utf-8').trim(), 10);
    if (isNaN(port) || port < 1024 || port > 65535) {
      console.warn('⚠️ [ChromeExtensionService] Invalid native host port:', port);
      this.clearNativeHostPortFile();
      void this.ensureNativeHostInstalled('invalid-port');
      return await this.discoverNativeHostPort();
    }

    const probe = await this.probeNativeHostPortDetailed(port);
    if (!probe.ok) {
      console.warn('⚠️ [ChromeExtensionService] Native host port file points to unhealthy host:', {
        port,
      });
      this.clearNativeHostPortFile();
      return await this.discoverNativeHostPort();
    }

    if (
      this.getExpectedManagedExtensionId() !== undefined &&
      !(await this.isNativeHostPortConnected(port))
    ) {
      this.clearNativeHostPortFile();
      return await this.discoverNativeHostPort();
    }

    const expectedUserDataPath = this.getExpectedUserDataPathForHost();
    const expectedRuntimeNodePath = this.getExpectedRuntimeNodePathForHost();
    if (
      probe.userDataPath &&
      this.normalizePathForComparison(probe.userDataPath) !== expectedUserDataPath
    ) {
      if (this.isProbeFromCurrentInstallation(probe, expectedRuntimeNodePath)) {
        console.warn(
          '⚠️ [ChromeExtensionService] Native host port file points to a different userData path but same app installation; using deterministic fallback',
          {
            port,
            expectedUserDataPath,
            discoveredUserDataPath: probe.userDataPath,
            expectedRuntimeNodePath,
            discoveredRuntimeNodePath: probe.runtimeNodePath ?? null,
          }
        );
        return port;
      }

      if (this.isTrustedAglitUserDataPath(probe.userDataPath)) {
        if (!this.allowCrossInstallNativeHostFallback()) {
          console.warn(
            '[ChromeExtensionService] Native host port file points to a different trusted Aglit userData path during dev; ignoring cross-install fallback',
            {
              port,
              expectedUserDataPath,
              discoveredUserDataPath: probe.userDataPath,
              expectedRuntimeNodePath,
              discoveredRuntimeNodePath: probe.runtimeNodePath ?? null,
            }
          );
          this.clearNativeHostPortFile();
          return await this.discoverNativeHostPort();
        }
        console.warn(
          '[ChromeExtensionService] Native host port file points to a different trusted Aglit userData path; using cross-install fallback',
          {
            port,
            expectedUserDataPath,
            discoveredUserDataPath: probe.userDataPath,
            expectedRuntimeNodePath,
            discoveredRuntimeNodePath: probe.runtimeNodePath ?? null,
          }
        );
        return port;
      }

      console.warn(
        '⚠️ [ChromeExtensionService] Native host port file points to an untrusted userData path:',
        {
          port,
          expectedUserDataPath,
          discoveredUserDataPath: probe.userDataPath,
          expectedRuntimeNodePath,
          discoveredRuntimeNodePath: probe.runtimeNodePath ?? null,
        }
      );
      this.clearNativeHostPortFile();
      return await this.discoverNativeHostPort();
    }

    return await this.maybeCanonicalizeNativeHostPort(port);
  }

  private async discoverNativeHostPort(): Promise<number | null> {
    const portFile = this.getNativeHostPortFilePath();
    const expectedUserDataPath = this.getExpectedUserDataPathForHost();
    const expectedRuntimeNodePath = this.getExpectedRuntimeNodePathForHost();
    const preferredRange = this.getNativeHostPortRange();
    const preferredMatches = await this.findHealthyNativeHostPorts(
      preferredRange.start,
      preferredRange.end
    );

    if (preferredMatches.length > 0) {
      const exactPreferredMatches = preferredMatches.filter(({ probe }) => {
        if (!probe.userDataPath || typeof probe.userDataPath !== 'string') {
          return false;
        }
        return this.normalizePathForComparison(probe.userDataPath) === expectedUserDataPath;
      });

      if (exactPreferredMatches.length > 0) {
        const selectedPort = this.chooseDeterministicPort(exactPreferredMatches);
        if (exactPreferredMatches.length > 1) {
          console.warn(
            '⚠️ [ChromeExtensionService] Multiple exact preferred native hosts found; choosing deterministic port',
            {
              expectedUserDataPath,
              preferredRange,
              ports: exactPreferredMatches.map(match => match.port),
              selectedPort,
            }
          );
        }
        this.persistNativeHostPort(portFile, selectedPort);
        return selectedPort;
      }

      if (preferredMatches.length === 1) {
        const onlyMatch = preferredMatches[0];
        const hasPath = typeof onlyMatch.probe.userDataPath === 'string';
        const matchesExpectedPath =
          hasPath &&
          this.normalizePathForComparison(onlyMatch.probe.userDataPath as string) ===
            expectedUserDataPath;
        if (hasPath && !matchesExpectedPath) {
          if (!this.isTrustedAglitUserDataPath(onlyMatch.probe.userDataPath as string)) {
            console.warn(
              '⚠️ [ChromeExtensionService] Ignoring preferred native host from untrusted userData path',
              {
                expectedUserDataPath,
                discoveredUserDataPath: onlyMatch.probe.userDataPath,
                port: onlyMatch.port,
              }
            );
            return null;
          }

          if (!this.isProbeFromCurrentInstallation(onlyMatch.probe, expectedRuntimeNodePath)) {
            if (!this.allowCrossInstallNativeHostFallback()) {
              console.warn(
                '[ChromeExtensionService] Ignoring preferred native host from trusted cross-installation fallback during dev',
                {
                  expectedUserDataPath,
                  discoveredUserDataPath: onlyMatch.probe.userDataPath,
                  expectedRuntimeNodePath,
                  discoveredRuntimeNodePath: onlyMatch.probe.runtimeNodePath ?? null,
                  port: onlyMatch.port,
                }
              );
              return null;
            }
            console.warn(
              '[ChromeExtensionService] Using preferred native host from trusted cross-installation fallback',
              {
                expectedUserDataPath,
                discoveredUserDataPath: onlyMatch.probe.userDataPath,
                expectedRuntimeNodePath,
                discoveredRuntimeNodePath: onlyMatch.probe.runtimeNodePath ?? null,
                port: onlyMatch.port,
              }
            );
            this.persistNativeHostPort(portFile, onlyMatch.port);
            return onlyMatch.port;
          }

          console.warn(
            '⚠️ [ChromeExtensionService] Using preferred native host from same app installation',
            {
              expectedUserDataPath,
              discoveredUserDataPath: onlyMatch.probe.userDataPath,
              expectedRuntimeNodePath,
              discoveredRuntimeNodePath: onlyMatch.probe.runtimeNodePath ?? null,
              port: onlyMatch.port,
            }
          );
        }
        this.persistNativeHostPort(portFile, onlyMatch.port);
        return onlyMatch.port;
      }

      const trustedPreferredMatches = preferredMatches.filter(({ probe }) => {
        return (
          typeof probe.userDataPath === 'string' &&
          this.isTrustedAglitUserDataPath(probe.userDataPath)
        );
      });

      if (trustedPreferredMatches.length > 0 && this.allowCrossInstallNativeHostFallback()) {
        const selectedMatch = this.chooseTrustedMatchFromCurrentInstallation(
          trustedPreferredMatches,
          expectedRuntimeNodePath
        );
        if (selectedMatch) {
          const selectedPort = selectedMatch.port;
          const selectedUserDataPath =
            typeof selectedMatch.probe.userDataPath === 'string'
              ? selectedMatch.probe.userDataPath
              : null;
          const sameInstallationPorts = trustedPreferredMatches
            .filter(({ probe }) =>
              this.isProbeFromCurrentInstallation(probe, expectedRuntimeNodePath)
            )
            .map(match => match.port);
          console.warn(
            '⚠️ [ChromeExtensionService] Multiple preferred native hosts found; choosing deterministic host from current app installation',
            {
              expectedUserDataPath,
              expectedRuntimeNodePath,
              preferredRange,
              trustedPorts: trustedPreferredMatches.map(match => match.port),
              trustedUserDataPaths: trustedPreferredMatches.map(match => match.probe.userDataPath),
              trustedRuntimeNodePaths: trustedPreferredMatches.map(
                match => match.probe.runtimeNodePath ?? null
              ),
              sameInstallationPorts,
              selectedPort,
              selectedUserDataPath,
            }
          );
          this.persistNativeHostPort(portFile, selectedPort);
          return selectedPort;
        }

        const deterministicTrustedPort = this.chooseDeterministicPort(trustedPreferredMatches);
        console.warn(
          '⚠️ [ChromeExtensionService] Multiple preferred native hosts found without runtime identity; choosing deterministic trusted host',
          {
            expectedUserDataPath,
            expectedRuntimeNodePath,
            preferredRange,
            trustedPorts: trustedPreferredMatches.map(match => match.port),
            trustedUserDataPaths: trustedPreferredMatches.map(match => match.probe.userDataPath),
            trustedRuntimeNodePaths: trustedPreferredMatches.map(
              match => match.probe.runtimeNodePath ?? null
            ),
            selectedPort: deterministicTrustedPort,
          }
        );
        this.persistNativeHostPort(portFile, deterministicTrustedPort);
        return deterministicTrustedPort;
      }

      console.warn(
        '⚠️ [ChromeExtensionService] Multiple healthy native hosts in preferred range; refusing ambiguous discovery',
        {
          expectedUserDataPath,
          preferredRange,
          ports: preferredMatches.map(match => match.port),
          trustedPorts: trustedPreferredMatches.map(match => match.port),
        }
      );
      return null;
    }

    const legacyMatches = await this.findHealthyNativeHostPorts(
      LEGACY_NATIVE_HOST_PORT_RANGE.start,
      LEGACY_NATIVE_HOST_PORT_RANGE.end
    );
    const exactLegacyMatches = legacyMatches.filter(({ probe }) => {
      if (!probe.userDataPath || typeof probe.userDataPath !== 'string') {
        return false;
      }
      return this.normalizePathForComparison(probe.userDataPath) === expectedUserDataPath;
    });

    if (exactLegacyMatches.length > 0) {
      const selectedPort = this.chooseDeterministicPort(exactLegacyMatches);
      if (exactLegacyMatches.length > 1) {
        console.warn(
          '⚠️ [ChromeExtensionService] Multiple exact fallback native hosts found; choosing deterministic port',
          {
            expectedUserDataPath,
            preferredRange,
            ports: exactLegacyMatches.map(match => match.port),
            selectedPort,
          }
        );
      }
      this.persistNativeHostPort(portFile, selectedPort);
      return selectedPort;
    }

    if (legacyMatches.length === 1) {
      const onlyMatch = legacyMatches[0];
      const hasPath = typeof onlyMatch.probe.userDataPath === 'string';
      const matchesExpectedPath =
        hasPath &&
        this.normalizePathForComparison(onlyMatch.probe.userDataPath as string) ===
          expectedUserDataPath;
      if (hasPath && !matchesExpectedPath) {
        if (!this.isTrustedAglitUserDataPath(onlyMatch.probe.userDataPath as string)) {
          console.warn(
            '⚠️ [ChromeExtensionService] Ignoring fallback native host from untrusted userData path',
            {
              expectedUserDataPath,
              discoveredUserDataPath: onlyMatch.probe.userDataPath,
              port: onlyMatch.port,
            }
          );
          return null;
        }

        if (!this.isProbeFromCurrentInstallation(onlyMatch.probe, expectedRuntimeNodePath)) {
          if (!this.allowCrossInstallNativeHostFallback()) {
            console.warn(
              '[ChromeExtensionService] Ignoring fallback native host from trusted cross-installation fallback during dev',
              {
                expectedUserDataPath,
                discoveredUserDataPath: onlyMatch.probe.userDataPath,
                expectedRuntimeNodePath,
                discoveredRuntimeNodePath: onlyMatch.probe.runtimeNodePath ?? null,
                port: onlyMatch.port,
              }
            );
            return null;
          }
          console.warn(
            '[ChromeExtensionService] Using fallback native host from trusted cross-installation fallback',
            {
              expectedUserDataPath,
              discoveredUserDataPath: onlyMatch.probe.userDataPath,
              expectedRuntimeNodePath,
              discoveredRuntimeNodePath: onlyMatch.probe.runtimeNodePath ?? null,
              port: onlyMatch.port,
            }
          );
          console.warn(
            '[ChromeExtensionService] Using fallback native host port outside preferred range:',
            onlyMatch.port
          );
          this.persistNativeHostPort(portFile, onlyMatch.port);
          return onlyMatch.port;
        }

        console.warn(
          '⚠️ [ChromeExtensionService] Using fallback native host from same app installation',
          {
            expectedUserDataPath,
            discoveredUserDataPath: onlyMatch.probe.userDataPath,
            expectedRuntimeNodePath,
            discoveredRuntimeNodePath: onlyMatch.probe.runtimeNodePath ?? null,
            port: onlyMatch.port,
          }
        );
      }
      console.warn(
        '[ChromeExtensionService] Using fallback native host port outside preferred range:',
        onlyMatch.port
      );
      this.persistNativeHostPort(portFile, onlyMatch.port);
      return onlyMatch.port;
    }

    const trustedLegacyMatches = legacyMatches.filter(({ probe }) => {
      return (
        typeof probe.userDataPath === 'string' &&
        this.isTrustedAglitUserDataPath(probe.userDataPath)
      );
    });

    if (trustedLegacyMatches.length > 0 && this.allowCrossInstallNativeHostFallback()) {
      const selectedMatch = this.chooseTrustedMatchFromCurrentInstallation(
        trustedLegacyMatches,
        expectedRuntimeNodePath
      );
      if (selectedMatch) {
        const selectedPort = selectedMatch.port;
        const selectedUserDataPath =
          typeof selectedMatch.probe.userDataPath === 'string'
            ? selectedMatch.probe.userDataPath
            : null;
        const sameInstallationPorts = trustedLegacyMatches
          .filter(({ probe }) =>
            this.isProbeFromCurrentInstallation(probe, expectedRuntimeNodePath)
          )
          .map(match => match.port);
        console.warn(
          '⚠️ [ChromeExtensionService] Multiple fallback native hosts found; choosing deterministic host from current app installation',
          {
            expectedUserDataPath,
            expectedRuntimeNodePath,
            preferredRange,
            trustedPorts: trustedLegacyMatches.map(match => match.port),
            trustedUserDataPaths: trustedLegacyMatches.map(match => match.probe.userDataPath),
            trustedRuntimeNodePaths: trustedLegacyMatches.map(
              match => match.probe.runtimeNodePath ?? null
            ),
            sameInstallationPorts,
            selectedPort,
            selectedUserDataPath,
          }
        );
        this.persistNativeHostPort(portFile, selectedPort);
        return selectedPort;
      }

      const deterministicTrustedPort = this.chooseDeterministicPort(trustedLegacyMatches);
      console.warn(
        '⚠️ [ChromeExtensionService] Multiple fallback native hosts found without runtime identity; choosing deterministic trusted host',
        {
          expectedUserDataPath,
          expectedRuntimeNodePath,
          preferredRange,
          trustedPorts: trustedLegacyMatches.map(match => match.port),
          trustedUserDataPaths: trustedLegacyMatches.map(match => match.probe.userDataPath),
          trustedRuntimeNodePaths: trustedLegacyMatches.map(
            match => match.probe.runtimeNodePath ?? null
          ),
          selectedPort: deterministicTrustedPort,
        }
      );
      this.persistNativeHostPort(portFile, deterministicTrustedPort);
      return deterministicTrustedPort;
    }

    if (legacyMatches.length > 1) {
      console.warn(
        '⚠️ [ChromeExtensionService] Multiple healthy native hosts found; refusing ambiguous discovery',
        {
          expectedUserDataPath,
          preferredRange,
          ports: legacyMatches.map(match => match.port),
          trustedPorts: trustedLegacyMatches.map(match => match.port),
        }
      );
    }

    return null;
  }

  private async probeNativeHostPort(port: number): Promise<boolean> {
    const result = await this.probeNativeHostPortDetailed(port);
    return result.ok;
  }

  private async probeNativeHostPortDetailed(port: number): Promise<NativeHostProbeResult> {
    return new Promise(resolve => {
      const http = require('http');
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/health',
          method: 'GET',
          timeout: 300,
        },
        (res: any) => {
          let body = '';
          res.on('data', (chunk: Buffer) => {
            body += chunk.toString();
          });
          res.on('end', () => {
            if (res.statusCode !== 200) {
              resolve({ ok: false });
              return;
            }
            try {
              const parsed = JSON.parse(body);
              resolve({
                ok: parsed?.ok === true,
                userDataPath: typeof parsed?.userDataPath === 'string' ? parsed.userDataPath : null,
                runtimeNodePath:
                  typeof parsed?.runtimeNodePath === 'string' ? parsed.runtimeNodePath : null,
              });
            } catch {
              // Older hosts may return a minimal health payload; status 200 is still healthy.
              resolve({ ok: true });
            }
          });
        }
      );

      req.on('error', () => resolve({ ok: false }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false });
      });
      req.end();
    });
  }

  /**
   * Install the native messaging host manifest
   * This manifest tells Chrome where to find the native messaging host executable
   */
  async installNativeMessagingHost(): Promise<{ success: boolean; path?: string; error?: string }> {
    try {
      if (this.shouldSkipNativeHostManifestMutation()) {
        console.log(
          '🔒 [ChromeExtensionService] Skipping native messaging host manifest install for smoke userData to avoid mutating dev/prod manifests'
        );
        return { success: true };
      }

      const currentMode: NativeHostOwnerMode = this.isDevUserDataPath() ? 'dev' : 'prod';
      if (this.getNativeHostOwnerMode() !== currentMode) {
        console.log(
          `🔒 [ChromeExtensionService] Native host is owned by ${this.getNativeHostOwnerMode()}; ${currentMode} caller will not overwrite its manifest`
        );
        return { success: true };
      }

      const platform = process.platform;

      // Path to the native messaging host script
      const hostScriptPath = this.resolveNativeHostScriptPath();

      // Verify the script exists
      if (!hostScriptPath || !fs.existsSync(hostScriptPath)) {
        return {
          success: false,
          error: `Native messaging host script not found at ${hostScriptPath ?? 'unknown path'}`,
        };
      }
      let hostExecutablePath = hostScriptPath;

      if (platform === 'darwin' || platform === 'linux') {
        // Use a wrapper script so Chrome doesn't rely on PATH to find Node.
        const hostDir = this.storageManager.getFullFilePath(['chrome-native-host'], {
          ensureDirectory: true,
        });
        let nodePath = PathManager.getNodeExecutablePath();
        let effectiveHostScriptPath = hostScriptPath;
        let userDataPath = PathManager.getUserDataPath();

        if (platform === 'linux') {
          const snapNativeHost = this.prepareLinuxChromiumSnapNativeHost(hostScriptPath, nodePath);
          if (snapNativeHost) {
            nodePath = snapNativeHost.nodePath;
            effectiveHostScriptPath = snapNativeHost.hostScriptPath;
            userDataPath = snapNativeHost.userDataPath;
          }
        }

        const wrapperPath = path.join(hostDir, 'chrome-native-host.sh');
        const contents =
          platform === 'darwin'
            ? buildDarwinNativeHostWrapper({
                fallbackNodePath: nodePath,
                hostScriptPath: effectiveHostScriptPath,
                userDataPath,
                mode: currentMode,
              })
            : `#!/bin/bash\n` +
              `set -euo pipefail\n` +
              `export AGLIT_ENV=\"production\"\n` +
              `export NODE_ENV=\"production\"\n` +
              `export AGLIT_USER_DATA_PATH=\"${userDataPath}\"\n` +
              `exec \"${nodePath}\" \"${effectiveHostScriptPath}\"\n`;
        fs.writeFileSync(wrapperPath, contents, { mode: 0o755 });
        hostExecutablePath = wrapperPath;

        if (platform === 'linux' && this.isChromiumSnapInstalled()) {
          const snapWrapperPath = path.join(
            LINUX_CHROMIUM_SNAP_COMMON_ROOT,
            'aglit-native-host',
            'chrome-native-host.sh'
          );
          fs.writeFileSync(snapWrapperPath, contents, { mode: 0o755 });
          hostExecutablePath = snapWrapperPath;
        }
      } else if (platform === 'win32') {
        const hostDir = this.storageManager.getFullFilePath(['chrome-native-host'], {
          ensureDirectory: true,
        });
        const nodeShort = PathManager.getNodeExecutablePathShort();
        const scriptShort = PathManager.getShortPath(hostScriptPath);
        const hostCmdPath = path.join(hostDir, 'chrome-native-host.cmd');
        const userDataPath = PathManager.getUserDataPath();
        const cmdContents =
          `@echo off\r\n` +
          `set \"AGLIT_USER_DATA_PATH=${userDataPath}\"\r\n` +
          `\"${nodeShort}\" \"${scriptShort}\"\r\n`;
        fs.writeFileSync(hostCmdPath, cmdContents);
        hostExecutablePath = hostCmdPath;
      }

      const detectedExtensionIds = this.findInstalledExtensionIds();
      const allowedOrigins = new Set<string>();
      KNOWN_EXTENSION_IDS.forEach(id => allowedOrigins.add(`chrome-extension://${id}/`));
      this.getManagedExtensionIds().forEach(id => allowedOrigins.add(`chrome-extension://${id}/`));
      detectedExtensionIds.forEach(id => allowedOrigins.add(`chrome-extension://${id}/`));

      if (detectedExtensionIds.length === 0) {
        console.warn(
          '⚠️ [ChromeExtensionService] No installed extension IDs detected; native host will allow only known IDs.'
        );
      }

      const hostNames = this.getNativeHostNamesForInstall();
      const manifests = hostNames.map(name => ({
        name,
        description: 'Aglit AI Chrome Extension Bridge',
        path: hostExecutablePath,
        type: 'stdio',
        allowed_origins: Array.from(allowedOrigins),
      }));

      const manifestPathMap = new Map<string, string[]>();

      if (platform === 'darwin') {
        const roots = this.getChromeProfileRoots();
        const uniqueRoots =
          roots.length > 0
            ? roots
            : [path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome')];
        for (const hostName of hostNames) {
          manifestPathMap.set(
            hostName,
            uniqueRoots.map(root => path.join(root, 'NativeMessagingHosts', `${hostName}.json`))
          );
        }
      } else if (platform === 'win32') {
        const manifestDir = this.storageManager.getFullFilePath(['chrome-native-host'], {
          ensureDirectory: true,
        });
        for (const hostName of hostNames) {
          manifestPathMap.set(hostName, [path.join(manifestDir, `${hostName}.json`)]);
        }
      } else if (platform === 'linux') {
        const configRoot = path.join(os.homedir(), '.config');
        const roots = this.getChromeProfileRoots();
        const snapRoots = this.isChromiumSnapInstalled()
          ? [
              path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, 'chromium'),
              path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, '.config', 'chromium'),
              path.join(os.homedir(), 'snap', 'chromium', 'current', '.config', 'chromium'),
            ]
          : [];
        const uniqueRoots = Array.from(
          new Set([
            ...(roots.length > 0
              ? roots
              : [path.join(configRoot, 'google-chrome'), path.join(configRoot, 'chromium')]),
            ...snapRoots,
          ])
        );
        for (const hostName of hostNames) {
          manifestPathMap.set(
            hostName,
            uniqueRoots.map(root => path.join(root, 'NativeMessagingHosts', `${hostName}.json`))
          );
        }
      } else {
        return {
          success: false,
          error: 'Native messaging host installation not supported on this platform',
        };
      }

      for (const manifest of manifests) {
        const targetPaths = manifestPathMap.get(manifest.name) || [];
        for (const manifestPath of targetPaths) {
          const manifestDir = path.dirname(manifestPath);
          await fs.promises.mkdir(manifestDir, { recursive: true });
          await fs.promises.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
        }
      }

      // The extension now selects one explicit dev/prod host. Remove the former shared manifest so
      // an old install cannot silently redirect either mode into whichever app wrote it last.
      if (platform === 'darwin' || platform === 'linux') {
        const legacyPaths = Array.from(manifestPathMap.values())
          .flat()
          .map(manifestPath =>
            path.join(path.dirname(manifestPath), `${LEGACY_NATIVE_HOST_NAME}.json`)
          );
        await Promise.all(
          legacyPaths.map(legacyPath => fs.promises.rm(legacyPath, { force: true }))
        );
      } else if (platform === 'win32') {
        const legacyManifestPath = path.join(
          this.storageManager.getFullFilePath(['chrome-native-host'], { ensureDirectory: true }),
          `${LEGACY_NATIVE_HOST_NAME}.json`
        );
        await fs.promises.rm(legacyManifestPath, { force: true });
        for (const hive of ['HKCU', 'HKLM']) {
          try {
            await execAsync(
              `reg delete \"${hive}\\Software\\Google\\Chrome\\NativeMessagingHosts\\${LEGACY_NATIVE_HOST_NAME}\" /f`
            );
          } catch {
            // Missing migration key is the expected steady state.
          }
        }
      }

      if (platform === 'win32') {
        for (const hostName of hostNames) {
          const paths = manifestPathMap.get(hostName) || [];
          if (paths.length === 0) {
            continue;
          }
          const hkcuRegPath = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`;
          await execAsync(`reg add \"${hkcuRegPath}\" /ve /t REG_SZ /d \"${paths[0]}\" /f`);

          const hklmRegPath = `HKLM\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`;
          try {
            await execAsync(`reg add \"${hklmRegPath}\" /ve /t REG_SZ /d \"${paths[0]}\" /f`);
          } catch (error) {
            console.warn(
              `⚠️ [ChromeExtensionService] Failed to install machine-scope native host registry key for ${hostName}:`,
              error
            );
          }
        }
      }

      const installedManifestPaths = Array.from(manifestPathMap.values()).flat();

      console.log(
        `✅ [ChromeExtensionService] Native messaging host manifest installed at ${installedManifestPaths.join(', ')}`
      );
      console.log(`   Host script: ${hostExecutablePath}`);

      return { success: true, path: installedManifestPaths[0] };
    } catch (error) {
      console.error('❌ [ChromeExtensionService] Failed to install native messaging host:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private normalizeAllowedOrigins(allowedOrigins?: string[] | null): string[] {
    if (!Array.isArray(allowedOrigins)) {
      return [];
    }

    const normalized = [];
    const seen = new Set<string>();
    for (const origin of allowedOrigins) {
      if (typeof origin !== 'string') {
        continue;
      }
      const trimmed = origin.trim().toLowerCase();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      normalized.push(trimmed);
    }
    return normalized;
  }

  async listTabs(options?: ExtensionAvailabilityOptions): Promise<
    Array<{
      id: number;
      index: number;
      url?: string;
      title?: string;
      active: boolean;
      windowId?: number;
    }>
  > {
    const available = await this.ensureAvailable(options);
    if (!available) {
      return [];
    }
    const response = await this.sendNativeMessage({ type: 'listTabs' }, 5000);
    if (!response.ok || !Array.isArray(response.tabs)) {
      return [];
    }
    return response.tabs;
  }

  async setTabNetworkPolicy(
    tabId: number,
    options?: {
      allowedOrigins?: string[];
      skipAvailabilityCheck?: boolean;
    }
  ): Promise<ExtensionSetTabNetworkPolicyResult> {
    const available = await this.ensureAvailable(options);
    if (!available) {
      return { success: false, error: 'Chrome extension not available' };
    }
    if (!Number.isInteger(tabId)) {
      return { success: false, error: 'tabId must be an integer' };
    }

    const normalizedOrigins = this.normalizeAllowedOrigins(options?.allowedOrigins);
    const response = await this.sendNativeMessage(
      {
        type: 'setNetworkPolicy',
        tabId,
        allowedOrigins: normalizedOrigins,
      },
      5000
    );

    if (response.ok) {
      return {
        success: true,
        tabId,
        allowedOrigins: Array.isArray(response.allowedOrigins)
          ? response.allowedOrigins
          : normalizedOrigins,
        active: response.active === true,
      };
    }

    return {
      success: false,
      error: response.error || 'Failed to set network policy',
    };
  }

  async clearTabNetworkPolicy(
    tabId: number,
    options?: ExtensionAvailabilityOptions
  ): Promise<{ success: boolean; error?: string }> {
    const result = await this.setTabNetworkPolicy(tabId, {
      ...(options || {}),
      allowedOrigins: [],
    });
    if (result.success) {
      return { success: true };
    }
    return { success: false, error: result.error || 'Failed to clear network policy' };
  }

  async openTab(
    url?: string,
    options?:
      | ({
          active?: boolean;
          windowId?: number;
          timeoutMs?: number;
          newWindow?: boolean;
          waitForLoad?: boolean;
          allowWindowBootstrap?: boolean;
        } & ExtensionAvailabilityOptions &
          ExtensionControllerMetadataOptions)
      | undefined
  ): Promise<{ success: boolean; tabId?: number; error?: string }> {
    const available = await this.ensureOpenTabAvailable(options, url);
    if (!available) {
      return { success: false, error: 'Chrome extension not available' };
    }
    const timeoutMs =
      typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.max(options.timeoutMs, 0)
        : 10000;
    // Give the outer native-host roundtrip a small buffer beyond the extension's
    // internal tab-load timeout to avoid edge timeouts on successful but late replies.
    const roundtripTimeoutMs = Math.max(timeoutMs + 2500, 1500);
    const controllerMetadata = this.buildControllerMetadata(options);
    const response = await this.sendNativeMessage(
      {
        type: 'openTab',
        url,
        ...controllerMetadata,
        active: options?.active,
        windowId: options?.windowId,
        newWindow: options?.newWindow,
        waitForLoad: options?.waitForLoad === true,
        timeoutMs,
      },
      roundtripTimeoutMs
    );
    if (response.ok) {
      return { success: true, tabId: response.tabId };
    }
    return { success: false, error: response.error || 'Failed to open tab' };
  }

  async navigateTab(
    url: string,
    options?: { tabId?: number; timeoutMs?: number } & ExtensionAvailabilityOptions &
      ExtensionControllerMetadataOptions
  ): Promise<ExtensionNavigateResult> {
    const available = await this.ensureAvailable(options);
    if (!available) {
      return { success: false, error: 'Chrome extension not available' };
    }
    const timeoutMs =
      typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.max(options.timeoutMs, 0)
        : 12000;
    const roundtripTimeoutMs = Math.max(timeoutMs + 2500, 1500);
    const controllerMetadata = this.buildControllerMetadata(options);
    const navigateMessage = {
      type: 'navigateTab',
      url,
      ...controllerMetadata,
      ...(typeof options?.tabId === 'number' ? { tabId: options.tabId } : {}),
      // A successful chrome.tabs.update only means navigation was scheduled. Wait for the
      // destination commit so the tool result and its proof never describe the previous page.
      waitForLoad: true,
      timeoutMs,
    };
    const response = await this.sendNativeMessage(navigateMessage, roundtripTimeoutMs);
    if (response.ok) {
      return {
        success: true,
        tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
        url: typeof response.url === 'string' ? response.url : undefined,
        title: typeof response.title === 'string' ? response.title : undefined,
      };
    }
    return { success: false, error: response.error || 'Failed to navigate tab' };
  }

  async closeTab(
    tabId: number,
    options?: ExtensionAvailabilityOptions
  ): Promise<{ success: boolean; error?: string }> {
    const available = await this.ensureAvailable(options);
    if (!available) {
      return { success: false, error: 'Chrome extension not available' };
    }
    const response = await this.sendNativeMessage({ type: 'closeTab', tabId }, 5000);
    if (response.ok) {
      return { success: true };
    }
    return { success: false, error: response.error || 'Failed to close tab' };
  }

  /** Exact-tab foreground focus for trusted native-result bindings. Never launch or recover Chrome. */
  async focusExistingTab(tabId: number): Promise<{ success: boolean; error?: string }> {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) {
      throw new Error('An exact positive Chrome tab ID is required.');
    }
    const response = await this.sendNativeMessage(
      { type: 'switchTab', tabId, focusWindow: true }, 5000, 0, false
    );
    return { success: response.ok === true,
      ...(response.ok === true ? {} : { error: response.error || 'Native tab focus failed' }) };
  }

  async activateTab(
    tabId: number,
    options?: ExtensionAvailabilityOptions & ExtensionControllerMetadataOptions
  ): Promise<{ success: boolean; error?: string }> {
    const available = await this.ensureAvailable(options);
    if (!available) {
      return { success: false, error: 'Chrome extension not available' };
    }
    const response = await this.sendNativeMessage(
      {
        type: 'switchTab',
        tabId,
        ...(options?.focusWindow === true ? { focusWindow: true } : {}),
        ...this.buildControllerMetadata(options),
      },
      5000
    );
    if (response.ok) {
      return { success: true };
    }
    return { success: false, error: response.error || 'Failed to switch tab' };
  }

  async startActionRecording(options?: {
    tabId?: number;
    recordingId?: string;
    recordingName?: string;
    maxEvents?: number;
    skipAvailabilityCheck?: boolean;
  }): Promise<ExtensionStartActionRecordingResult> {
    try {
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const response = await this.sendNativeMessage(
        {
          type: 'startActionRecording',
          tabId: options?.tabId,
          recordingId: options?.recordingId,
          recordingName: options?.recordingName,
          maxEvents: options?.maxEvents,
        },
        10000
      );

      if (!response?.ok) {
        return {
          success: false,
          error: response?.error || 'Failed to start action recording',
        };
      }

      return {
        success: true,
        recordingId:
          typeof response.recordingId === 'string' ? response.recordingId : options?.recordingId,
        recordingName:
          typeof response.recordingName === 'string'
            ? response.recordingName
            : options?.recordingName,
        startedAt: typeof response.startedAt === 'string' ? response.startedAt : undefined,
        maxEvents:
          typeof response.maxEvents === 'number' && Number.isFinite(response.maxEvents)
            ? response.maxEvents
            : undefined,
        trackedTabIds: Array.isArray(response.trackedTabIds)
          ? response.trackedTabIds.filter((tabId: unknown) => Number.isInteger(tabId))
          : undefined,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async stopActionRecording(
    options?: ExtensionAvailabilityOptions
  ): Promise<ExtensionStopActionRecordingResult> {
    try {
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const response = await this.sendNativeMessage(
        {
          type: 'stopActionRecording',
        },
        10000
      );

      if (!response?.ok) {
        return {
          success: false,
          error: response?.error || 'Failed to stop action recording',
        };
      }

      const rawEvents = Array.isArray(response.events) ? response.events : null;
      const events = rawEvents
        ? rawEvents
            .map(
              (event: any): ExtensionActionRecordingEvent => ({
                sequence: Number(event?.sequence || 0),
                timestamp: Number(event?.timestamp || 0),
                timestampIso: String(event?.timestampIso || ''),
                eventType: String(event?.eventType || 'unknown'),
                tabId: Number(event?.tabId || 0),
                url: typeof event?.url === 'string' ? event.url : undefined,
                title: typeof event?.title === 'string' ? event.title : undefined,
                details:
                  event?.details && typeof event.details === 'object'
                    ? (event.details as Record<string, unknown>)
                    : undefined,
              })
            )
            .filter(
              (event: ExtensionActionRecordingEvent) =>
                Number.isFinite(event.sequence) && Number.isFinite(event.tabId)
            )
        : undefined;

      return {
        success: true,
        recordingId: typeof response.recordingId === 'string' ? response.recordingId : undefined,
        recordingName:
          typeof response.recordingName === 'string' ? response.recordingName : undefined,
        startedAt: typeof response.startedAt === 'string' ? response.startedAt : undefined,
        endedAt: typeof response.endedAt === 'string' ? response.endedAt : undefined,
        durationMs:
          typeof response.durationMs === 'number' && Number.isFinite(response.durationMs)
            ? response.durationMs
            : undefined,
        trackedTabIds: Array.isArray(response.trackedTabIds)
          ? response.trackedTabIds.filter((tabId: unknown) => Number.isInteger(tabId))
          : undefined,
        events,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Set files on an <input type="file"> via Chrome Debugger (CDP) in the extension.
   * This avoids transferring file bytes over native messaging.
   */
  async setFileInputFiles(options: {
    tabId?: number;
    selector?: string;
    filePaths: string[];
    skipAvailabilityCheck?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<ExtensionSetFileInputFilesResult> {
    try {
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const selector =
        typeof options.selector === 'string' && options.selector.trim()
          ? options.selector.trim()
          : 'input[type="file"]';
      const filePaths = Array.isArray(options.filePaths) ? options.filePaths : [];
      if (filePaths.length === 0) {
        return { success: false, error: 'filePaths is required' };
      }

      const extensionTimeoutMs = 20_000;
      const controllerMetadata = this.buildControllerMetadata(options);
      const setFilesMessage = {
        type: 'setFileInputFiles',
        selector,
        filePaths,
        ...controllerMetadata,
        ...(typeof options.tabId === 'number' ? { tabId: options.tabId } : {}),
        timeoutMs: extensionTimeoutMs,
      };
      const response = await this.sendNativeMessage(setFilesMessage, extensionTimeoutMs + 3000);

      if (response.ok) {
        return {
          success: true,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
          selector: typeof response.selector === 'string' ? response.selector : selector,
          fileCount: typeof response.fileCount === 'number' ? response.fileCount : filePaths.length,
        };
      }
      return { success: false, error: response.error || 'Failed to set file input files' };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Capture a screenshot of the active tab via the Chrome extension.
   */
  async captureScreenshot(options?: {
    tabId?: number;
    format?: 'png' | 'jpeg';
    skipAvailabilityCheck?: boolean;
    allowFocus?: boolean;
    fromSurface?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<{ success: boolean; dataUrl?: string; error?: string }> {
    try {
      const available = await this.ensureAvailable(options);
      if (!available) {
        return {
          success: false,
          error: 'Chrome extension not available',
        };
      }

      const controllerMetadata = this.buildControllerMetadata(options);
      const response = await this.runSerializedTabOperation(
        options?.tabId,
        'captureScreenshot',
        () =>
          this.sendNativeMessage(
            {
              type: 'captureScreenshot',
              ...controllerMetadata,
              tabId: options?.tabId,
              format: options?.format,
              allowFocus: options?.allowFocus === true,
              fromSurface: options?.fromSurface ?? false,
              timeoutMs: 10000,
            },
            // Capture has one ten-second budget plus two seconds to
            // release its attachment; keep the native request alive through both.
            12000
          )
      );
      if (response.ok && response.dataUrl) {
        return {
          success: true,
          dataUrl: response.dataUrl,
        };
      }
      return {
        success: false,
        error: response.error || 'Failed to capture screenshot',
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async resetDebugger(tabId: number): Promise<{ success: boolean; error?: string }> {
    try {
      const response = await this.runSerializedTabOperation(tabId, 'resetDebugger', () =>
        this.sendNativeMessage({ type: 'resetDebugger', tabId }, 4000)
      );
      return response.ok
        ? { success: true }
        : { success: false, error: response.error || 'Failed to reset tab debugger' };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Dispatch a mouse click via Chrome Debugger (CDP) to simulate real input.
   */
  async dispatchMouseClick(options: {
    tabId?: number;
    x?: number;
    y?: number;
    button?: 'left' | 'middle' | 'right';
    clickCount?: number;
    skipAvailabilityCheck?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<{ success: boolean; error?: string; tabId?: number; createdTabs?: Array<{ id: number; windowId: number; openerTabId: number }> }> {
    try {
      if (!(typeof options.tabId === 'number' && Number.isFinite(options.tabId))) {
        return { success: false, error: 'dispatchMouseClick requires tabId' };
      }
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const controllerMetadata = this.buildControllerMetadata(options);
      const response = await this.runSerializedTabOperation(
        options.tabId,
        'dispatchMouseClick',
        () =>
          this.sendNativeMessage(
            {
              type: 'dispatchMouseClick',
              ...controllerMetadata,
              tabId: options.tabId,
              x: options.x,
              y: options.y,
              button: options.button,
              clickCount: options.clickCount,
              deadlineAt: Date.now() + 12_000,
            },
            15_000
          )
      );

      console.log('[BrowserNativeInputTiming]', JSON.stringify(response.inputTiming ?? {}));
      if (response.ok) {
        return {
          success: true,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
          createdTabs: Array.isArray(response.createdTabs) ? response.createdTabs : [],
        };
      }
      return { success: false, error: response.error || 'Mouse click dispatch failed' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Dispatch a mouse wheel event via Chrome Debugger (CDP).
   */
  async dispatchMouseWheel(options: {
    tabId?: number;
    x?: number;
    y?: number;
    deltaX?: number;
    deltaY?: number;
    skipAvailabilityCheck?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<{ success: boolean; error?: string; tabId?: number }> {
    try {
      if (!(typeof options.tabId === 'number' && Number.isFinite(options.tabId))) {
        return { success: false, error: 'dispatchMouseWheel requires tabId' };
      }
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const controllerMetadata = this.buildControllerMetadata(options);
      const response = await this.runSerializedTabOperation(
        options.tabId,
        'dispatchMouseWheel',
        () =>
          this.sendNativeMessage(
            {
              type: 'dispatchMouseWheel',
              ...controllerMetadata,
              tabId: options.tabId,
              x: options.x,
              y: options.y,
              deltaX: options.deltaX,
              deltaY: options.deltaY,
            },
            10000
          )
      );

      if (response.ok) {
        return {
          success: true,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
        };
      }
      return { success: false, error: response.error || 'Mouse wheel dispatch failed' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Insert plain text via Chrome Debugger (CDP Input.insertText).
   * This is a single ordered text insertion and is much faster/more reliable than per-character events.
   */
  async insertText(options: {
    tabId?: number;
    text: string;
    skipAvailabilityCheck?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<{ success: boolean; error?: string; tabId?: number }> {
    try {
      if (!(typeof options.tabId === 'number' && Number.isFinite(options.tabId))) {
        return { success: false, error: 'insertText requires tabId' };
      }
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const controllerMetadata = this.buildControllerMetadata(options);
      const response = await this.runSerializedTabOperation(options.tabId, 'insertText', () =>
        this.sendNativeMessage(
          {
            type: 'insertText',
            ...controllerMetadata,
            tabId: options.tabId,
            text: options.text,
          },
          10000
        )
      );

      if (response.ok) {
        return {
          success: true,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
        };
      }
      const responseError = typeof response.error === 'string' ? response.error : '';
      if (/unknown message type:\s*inserttext/i.test(responseError)) {
        // Backward compatibility: older extension builds may not support insertText yet.
        const fallback = await this.sendDebuggerCommandInternal(
          {
            ...controllerMetadata,
            tabId: options.tabId,
            method: 'Input.insertText',
            params: { text: options.text },
            skipAvailabilityCheck: true,
          },
          { serialize: false }
        );
        if (fallback.success) {
          return {
            success: true,
            tabId: typeof fallback.tabId === 'number' ? fallback.tabId : options.tabId,
          };
        }
        return { success: false, error: fallback.error || 'Text insertion fallback failed' };
      }
      return { success: false, error: response.error || 'Text insertion failed' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Dispatch a keyboard event via Chrome Debugger (CDP Input.dispatchKeyEvent).
   * This sends real keyboard events that Angular Material and other frameworks respond to.
   */
  async dispatchKeyEvent(options: {
    tabId?: number;
    type?: 'keyDown' | 'keyUp' | 'rawKeyDown' | 'char';
    key?: string;
    code?: string;
    text?: string;
    windowsVirtualKeyCode?: number;
    nativeVirtualKeyCode?: number;
    modifiers?: number;
    commands?: string[];
    events?: Array<Record<string, unknown>>;
    skipAvailabilityCheck?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<{ success: boolean; error?: string; tabId?: number }> {
    try {
      if (!(typeof options.tabId === 'number' && Number.isFinite(options.tabId))) {
        return { success: false, error: 'dispatchKeyEvent requires tabId' };
      }
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const keyEventType = options.type || 'keyDown';
      const controllerMetadata = this.buildControllerMetadata(options);
      const response = await this.runSerializedTabOperation(options.tabId, 'dispatchKeyEvent', () =>
        this.sendNativeMessage(
          {
            type: 'dispatchKeyEvent',
            ...controllerMetadata,
            tabId: options.tabId,
            keyEventType,
            key: options.key,
            code: options.code,
            text: options.text,
            windowsVirtualKeyCode: options.windowsVirtualKeyCode,
            nativeVirtualKeyCode: options.nativeVirtualKeyCode,
            modifiers: options.modifiers,
            commands: options.commands,
            events: options.events,
          },
          options.events ? 30000 : 10000
        )
      );

      if (response.ok) {
        return {
          success: true,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
        };
      }
      return { success: false, error: response.error || 'Key event dispatch failed' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Send a raw CDP debugger command via the Chrome extension.
   * This is a generic passthrough for any Chrome DevTools Protocol command.
   */
  async sendDebuggerCommand(options: {
    tabId?: number;
    method: string;
    params?: Record<string, unknown>;
    skipAvailabilityCheck?: boolean;
    agentId?: string;
    agentName?: string;
    agentDisplayName?: string;
    controllerName?: string;
  }): Promise<{ success: boolean; result?: unknown; error?: string; tabId?: number }> {
    return this.sendDebuggerCommandInternal(options, { serialize: true });
  }

  private async sendDebuggerCommandInternal(
    options: {
      tabId?: number;
      method: string;
      params?: Record<string, unknown>;
      skipAvailabilityCheck?: boolean;
      agentId?: string;
      agentName?: string;
      agentDisplayName?: string;
      controllerName?: string;
    },
    control?: {
      serialize?: boolean;
    }
  ): Promise<{ success: boolean; result?: unknown; error?: string; tabId?: number }> {
    try {
      if (!(typeof options.tabId === 'number' && Number.isFinite(options.tabId))) {
        return { success: false, error: 'sendDebuggerCommand requires tabId' };
      }
      const available = await this.ensureAvailable(options);
      if (!available) {
        return { success: false, error: 'Chrome extension not available' };
      }

      const controllerMetadata = this.buildControllerMetadata(options);
      const sendMessage = () =>
        this.sendNativeMessage(
          {
            type: 'sendDebuggerCommand',
            ...controllerMetadata,
            tabId: options.tabId,
            method: options.method,
            params: options.params || {},
          },
          10000
        );
      const response =
        control?.serialize === false
          ? await sendMessage()
          : await this.runSerializedTabOperation(
              options.tabId,
              `sendDebuggerCommand:${options.method}`,
              sendMessage
            );

      if (response.ok) {
        return {
          success: true,
          result: response.result,
          tabId: typeof response.tabId === 'number' ? response.tabId : undefined,
        };
      }
      return { success: false, error: response.error || 'Debugger command failed' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Get network logs captured by the extension debugger.
   */
  async getNetworkLogs(): Promise<{ success: boolean; logs?: any[]; error?: string }> {
    try {
      const available = await this.isExtensionAvailable();
      if (!available) {
        return {
          success: false,
          error: 'Chrome extension not available',
        };
      }

      const response = await this.sendNativeMessage({ type: 'getNetworkLogs' }, 5000);
      if (response.ok) {
        return {
          success: true,
          logs: Array.isArray(response.logs) ? response.logs : [],
        };
      }

      return {
        success: false,
        error: response.error || 'Failed to get network logs',
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Resolve native messaging host script across dev/prod layouts.
   */
  private resolveNativeHostScriptPath(): string | null {
    const candidates = [
      path.join(__dirname, 'chrome-native-host.js'),
      path.join(
        PathManager.getAppInstallationPath(),
        'api',
        'src',
        'services',
        'core',
        'browser',
        'chrome-native-host.js'
      ),
      path.join(
        PathManager.getAppInstallationPath(),
        'api',
        'dist',
        'src',
        'services',
        'core',
        'browser',
        'chrome-native-host.js'
      ),
      ...PathManager.getBundledResourceCandidates([
        [
          'dist-electron',
          'desktop-app',
          'api',
          'src',
          'services',
          'core',
          'browser',
          'chrome-native-host.js',
        ],
        [
          'dist-electron',
          'desktop-app',
          'api',
          'dist',
          'src',
          'services',
          'core',
          'browser',
          'chrome-native-host.js',
        ],
        ['chrome-extension', 'chrome-native-host.js'],
        ['dist-electron', 'desktop-app', 'electron', 'chrome-native-host.js'],
      ]),
      // A prior install copies the host into userData. Keep that only as a final recovery fallback
      // so an app update cannot keep launching stale privileged bridge code indefinitely.
      path.join(PathManager.getUserDataPath(), 'chrome-extension', 'chrome-native-host.js'),
    ];

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }

    console.warn('⚠️ [ChromeExtensionService] Native host script not found. Tried:', candidates);
    return null;
  }

  private getChromePreferencesPaths(): string[] {
    const roots = this.getChromeProfileRoots();
    if (roots.length === 0) {
      return [];
    }
    return roots.flatMap(root => this.buildChromePreferencesPaths(root));
  }

  private buildChromePreferencesPaths(basePath: string): string[] {
    try {
      if (!fs.existsSync(basePath)) {
        return [];
      }

      const entries = fs.readdirSync(basePath, { withFileTypes: true });
      const profileDirs = entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .filter(name => name === 'Default' || name.startsWith('Profile '));

      return profileDirs.flatMap(profile => [
        path.join(basePath, profile, 'Preferences'),
        path.join(basePath, profile, 'Secure Preferences'),
      ]);
    } catch (error) {
      console.warn('⚠️ [ChromeExtensionService] Failed to enumerate Chrome profiles:', error);
      return [];
    }
  }

  private getChromeProfileRoots(): string[] {
    const roots: string[] = [];
    if (process.platform === 'darwin') {
      const base = path.join(os.homedir(), 'Library', 'Application Support');
      const candidates = [
        path.join(base, 'Google', 'Chrome'),
        path.join(base, 'Google', 'Chrome Beta'),
        path.join(base, 'Google', 'Chrome Canary'),
        path.join(base, 'Chromium'),
      ];
      return candidates.filter(candidate => fs.existsSync(candidate));
    }

    if (process.platform === 'win32') {
      const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      const candidates = [
        path.join(base, 'Google', 'Chrome', 'User Data'),
        path.join(base, 'Google', 'Chrome Beta', 'User Data'),
        path.join(base, 'Google', 'Chrome SxS', 'User Data'),
        path.join(base, 'Chromium', 'User Data'),
      ];
      return candidates.filter(candidate => fs.existsSync(candidate));
    }

    const base = path.join(os.homedir(), '.config');
    const candidates = [
      path.join(base, 'google-chrome'),
      path.join(base, 'google-chrome-beta'),
      path.join(base, 'google-chrome-unstable'),
      path.join(base, 'chromium'),
      path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, 'chromium'),
      path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, '.config', 'chromium'),
    ];
    return candidates.filter(candidate => fs.existsSync(candidate));
  }

  private isChromiumSnapInstalled(): boolean {
    return fs.existsSync(LINUX_CHROMIUM_SNAP_COMMON_ROOT);
  }

  private prepareLinuxChromiumSnapNativeHost(
    hostScriptPath: string,
    nodePath: string
  ): { hostScriptPath: string; nodePath: string; userDataPath: string } | null {
    if (process.platform !== 'linux' || !this.isChromiumSnapInstalled()) {
      return null;
    }

    try {
      const hostDir = path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, 'aglit-native-host');
      fs.mkdirSync(hostDir, { recursive: true });

      const copiedHostScriptPath = path.join(hostDir, 'chrome-native-host.js');
      fs.copyFileSync(hostScriptPath, copiedHostScriptPath);

      const sourceNodeDir = path.dirname(nodePath);
      const targetNodeDir = path.join(hostDir, 'node-runtime');
      const targetNodePath = path.join(targetNodeDir, path.basename(nodePath));
      if (!isExecutableFile(targetNodePath)) {
        fs.rmSync(targetNodeDir, { recursive: true, force: true });
        fs.cpSync(sourceNodeDir, targetNodeDir, { recursive: true });
      }

      const userDataPath = path.join(LINUX_CHROMIUM_SNAP_COMMON_ROOT, 'Aglit AI');
      fs.mkdirSync(path.join(userDataPath, 'logs'), { recursive: true });
      return {
        hostScriptPath: copiedHostScriptPath,
        nodePath: targetNodePath,
        userDataPath,
      };
    } catch (error) {
      console.warn(
        '⚠️ [ChromeExtensionService] Failed to prepare snap-compatible Linux native host:',
        error
      );
      return null;
    }
  }

  private getChromeProfiles(): Array<{ root: string; profile: string; path: string }> {
    const roots = this.getChromeProfileRoots();
    const profiles: Array<{ root: string; profile: string; path: string }> = [];
    for (const root of roots) {
      try {
        if (!fs.existsSync(root)) {
          continue;
        }
        const entries = fs.readdirSync(root, { withFileTypes: true });
        const profileDirs = entries
          .filter(entry => entry.isDirectory())
          .map(entry => entry.name)
          .filter(name => name === 'Default' || name.startsWith('Profile '));
        for (const profile of profileDirs) {
          profiles.push({ root, profile, path: path.join(root, profile) });
        }
      } catch (error) {
        console.warn('⚠️ [ChromeExtensionService] Failed to enumerate Chrome profiles:', error);
      }
    }
    return profiles;
  }

  private resolveLocaleMessage(baseDir: string, messageKey: string): string | null {
    const localesDir = path.join(baseDir, '_locales');
    if (!fs.existsSync(localesDir)) {
      return null;
    }
    const preferred = ['en', 'en_US', 'en_GB'];
    const available = fs
      .readdirSync(localesDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
    const candidates = [
      ...preferred.filter(locale => available.includes(locale)),
      ...available.filter(locale => !preferred.includes(locale)),
    ];
    for (const locale of candidates) {
      const messagesPath = path.join(localesDir, locale, 'messages.json');
      if (!fs.existsSync(messagesPath)) {
        continue;
      }
      try {
        const raw = fs.readFileSync(messagesPath, 'utf8');
        const messages = JSON.parse(raw) as Record<string, any>;
        const entry = messages?.[messageKey];
        const message = typeof entry?.message === 'string' ? entry.message : null;
        if (message) {
          return message;
        }
      } catch {
        // Ignore locale parse failures.
      }
    }
    return null;
  }

  private resolveManifestLabel(baseDir: string, value?: string): string | null {
    if (!value || typeof value !== 'string') {
      return null;
    }
    const match = value.match(/^__MSG_(.+)__$/);
    if (!match) {
      return value;
    }
    return this.resolveLocaleMessage(baseDir, match[1]) ?? null;
  }

  private isAglitManifestMatch(manifest: Record<string, any>, baseDir: string): boolean {
    const resolvedName = this.resolveManifestLabel(baseDir, manifest?.name) ?? '';
    const resolvedDescription = this.resolveManifestLabel(baseDir, manifest?.description) ?? '';
    const homepage = typeof manifest?.homepage_url === 'string' ? manifest.homepage_url : '';
    const author = typeof manifest?.author === 'string' ? manifest.author : '';
    const haystack = [resolvedName, resolvedDescription, homepage, author].map(value =>
      value.toLowerCase()
    );
    if (haystack.some(value => value.includes('aglit'))) {
      return true;
    }
    if (homepage.toLowerCase().includes('agli.ai') || homepage.toLowerCase().includes('aglit.ai')) {
      return true;
    }
    return false;
  }

  private findExtensionIdsFromExtensionDirs(): string[] {
    const ids = new Set<string>();
    const profiles = this.getChromeProfiles();
    for (const profile of profiles) {
      const extensionsDir = path.join(profile.path, 'Extensions');
      if (!fs.existsSync(extensionsDir)) {
        continue;
      }
      let extensionIds: string[] = [];
      try {
        extensionIds = fs
          .readdirSync(extensionsDir, { withFileTypes: true })
          .filter(entry => entry.isDirectory())
          .map(entry => entry.name);
      } catch {
        continue;
      }
      for (const extensionId of extensionIds) {
        const extensionDir = path.join(extensionsDir, extensionId);
        let versions: string[] = [];
        try {
          versions = fs
            .readdirSync(extensionDir, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name);
        } catch {
          continue;
        }
        for (const version of versions) {
          const baseDir = path.join(extensionDir, version);
          const manifestPath = path.join(baseDir, 'manifest.json');
          if (!fs.existsSync(manifestPath)) {
            continue;
          }
          try {
            const raw = fs.readFileSync(manifestPath, 'utf8');
            const manifest = JSON.parse(raw) as Record<string, any>;
            if (this.isAglitManifestMatch(manifest, baseDir)) {
              ids.add(extensionId);
              break;
            }
          } catch {
            // Ignore manifest parse failures.
          }
        }
      }
    }
    return Array.from(ids);
  }

  private findInstalledExtensionIds(): string[] {
    const ids = new Set<string>();
    const paths = this.getChromePreferencesPaths();
    const expectedPath = path.join(PathManager.getUserDataPath(), 'chrome-extension').toLowerCase();

    for (const prefPath of paths) {
      try {
        if (!fs.existsSync(prefPath)) {
          continue;
        }
        const raw = fs.readFileSync(prefPath, 'utf8');
        const preferences = JSON.parse(raw) as Record<string, any>;
        const settings = preferences?.extensions?.settings;
        if (!settings || typeof settings !== 'object') {
          continue;
        }

        for (const [extensionId, extensionData] of Object.entries(settings)) {
          if (!extensionData || typeof extensionData !== 'object') {
            continue;
          }
          const record = extensionData as Record<string, any>;
          const manifestName = record.manifest?.name;
          const extensionPath = record.path;
          const isNameMatch =
            typeof manifestName === 'string' && EXTENSION_NAMES.includes(manifestName);
          const normalizedPath =
            typeof extensionPath === 'string' ? extensionPath.toLowerCase() : '';
          const isPathMatch = Boolean(
            normalizedPath &&
            (normalizedPath.includes('aglit') || normalizedPath.includes(expectedPath))
          );

          if (!isNameMatch && !isPathMatch) {
            continue;
          }
          ids.add(extensionId);
        }
      } catch {
        // Ignore parse errors for locked/partial files.
      }
    }

    const extensionDirIds = this.findExtensionIdsFromExtensionDirs();
    extensionDirIds.forEach(id => ids.add(id));
    return Array.from(ids);
  }

  /**
   * Check if Chrome is installed
   */
  async isChromeInstalled(): Promise<boolean> {
    if (process.platform === 'darwin') {
      return fs.existsSync('/Applications/Google Chrome.app');
    } else if (process.platform === 'win32') {
      const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
      const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
      const localAppData = process.env.LOCALAPPDATA;
      const paths = [
        path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        localAppData
          ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
          : null,
      ].filter(Boolean) as string[];
      return paths.some(p => fs.existsSync(p));
    }
    return Boolean(resolveLinuxChromeExecutablePath());
  }

  /**
   * Get the path where the extension should be installed
   */
  getExtensionInstallPath(): string {
    const preparedPath = getPreparedChromeExtensionPath(PathManager.getUserDataPath());
    if (preparedPath !== path.join(PathManager.getUserDataPath(), 'chrome-extension')) {
      return preparedPath;
    }
    return this.storageManager.getFullFilePath(['chrome-extension'], {
      ensureDirectory: true,
    });
  }
}
