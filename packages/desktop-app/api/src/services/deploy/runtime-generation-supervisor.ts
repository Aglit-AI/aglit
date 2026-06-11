import { RSAOperations, derivePublicKeyFingerprint } from '@aglit-ai/crypto';
import type { DeviceTunnelTokenApiResponse } from '@aglit-ai/types';
import * as http from 'http';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';

import { getRemoteInfraConfig } from '../../config/remote-config';
import { getFetch } from '../../utils/fetch';
import { PathManager } from '../../utils/path-manager';
import { TryCloudflareTunnelProvider } from '../remote/tunnel-providers/try-cloudflare-tunnel-provider';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { SystemSettingsService } from '../system-settings-service';

type GenerationStatus = 'starting' | 'ready' | 'draining' | 'stopped' | 'failed';

type RuntimeGeneration = {
  id: string;
  appPath: string;
  mainPort: number;
  remotePort: number;
  pid?: number;
  status: GenerationStatus;
  startedAt: number;
  promotedAt?: number;
  drainingSince?: number;
  stoppedAt?: number;
  lastHealth?: RuntimeHealth;
  lastError?: string;
  /** Set to true by the gen itself (via /report-desktop-ready or when a desktop webrtc host succeeds without error).
   * Used to gate desktop-remote (rdw-*, remote-desktop) routing and reaping so that live remote desktop
   * viewers only move to a new gen after its capture/webrtc host is proven working. This is part of making
   * deploys graceful for live remote desktop streams without breaking the viewer's connection or input.
   */
  desktopCaptureReady?: boolean;
};

type RuntimeHealth = {
  ok: boolean;
  mainOk: boolean;
  remoteOk: boolean;
  publicAliasOk?: boolean;
  publicAliasUrl?: string;
  publicAliasStatus?: number | null;
  checkedAt: number;
  error?: string;
};

const isRemoteAccessHealthAvailable = (
  health: RuntimeHealth | null | undefined,
  options: { requirePublicAlias?: boolean } = {}
): boolean =>
  Boolean(
    health?.remoteOk &&
    (!options.requirePublicAlias || !health.publicAliasUrl || health.publicAliasOk === true)
  );

const isMainOnlyHealthFailure = (health: RuntimeHealth): boolean =>
  health.remoteOk === true && health.mainOk === false && health.publicAliasOk !== false;

type RuntimeDrainStatus = {
  activeProviderInvocations: number;
  activeTerminalSessions: number;
  activeWebRtcSessions: number;
  activeSessionIds: string[];
};

type SupervisorState = {
  activeGenerationId: string | null;
  generations: Record<string, RuntimeGeneration>;
  sessionPins: Record<string, string>;
  updatedAt: number;
};

type SupervisorOptions = {
  host?: string;
  stableRemotePort?: number;
  firstGenerationMainPort?: number;
  firstGenerationRemotePort?: number;
  appPath?: string;
  autostartGeneration?: boolean;
  startTunnel?: boolean;
};

type PreparedGenerationApp = {
  appPath: string;
  commit: () => void;
  rollback: () => void;
};

type PrepareGenerationAppPathOptions = {
  preserveCanonicalApp?: boolean;
};

const CONTROL_PREFIX = '/__aglit/deploy';
const DEFAULT_MAIN_PORT = 49217;
const DEFAULT_REMOTE_PORT = 49218;
const GENERATION_PORT_STRIDE = 20;
const HEALTH_TIMEOUT_MS = 15_000;
const SUPERVISOR_HEALTH_REFRESH_MS = 2_000;
const ACTIVE_ROUTING_HEALTH_MAX_AGE_MS = 2_000;
const ACTIVE_ROUTING_STALE_HEALTH_GRACE_MS = 60_000;
const ROUTING_HEALTH_TIMEOUT_MS = 10_000;
const PROXY_REQUEST_TIMEOUT_MS = 30_000;
const PROMOTE_TIMEOUT_MS = 180_000;
const CANDIDATE_VERIFY_TIMEOUT_MS = 120_000;
const ROUTED_VERIFY_TIMEOUT_MS = 120_000;
const DRAIN_IDLE_TTL_MS = 30_000;
const DRAIN_MAX_TTL_MS = 30 * 60_000;
const ACTIVE_GENERATION_RESTART_LIMIT = 3;
const ACTIVE_GENERATION_RESTART_WINDOW_MS = 5 * 60_000;
const MISSING_ACTIVE_RECOVERY_RETRY_MS = 15_000;
const PINNED_GENERATION_HEALTH_MAX_AGE_MS = 10_000;
const ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD = 3;
const ACTIVE_GENERATION_HEALTH_FAILURE_WINDOW_MS = 5 * 60_000;
const PROMOTION_ACTIVE_RECOVERY_SUPPRESSION_MS =
  PROMOTE_TIMEOUT_MS + CANDIDATE_VERIFY_TIMEOUT_MS + ROUTED_VERIFY_TIMEOUT_MS + 30_000;
const TERMINAL_GENERATION_RETENTION = 80;
const CLOUDFLARE_TUNNEL_MONITOR_INTERVAL_MS = 10_000;
const CLOUDFLARE_TUNNEL_PUBLIC_HEALTH_TIMEOUT_MS = 2_500;
const CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_RESTART_THRESHOLD = 3;
const CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_WINDOW_MS = 30_000;
const CLOUDFLARE_TUNNEL_STARTUP_VERIFY_TIMEOUT_MS = 45_000;
const CLOUDFLARE_TUNNEL_STARTUP_VERIFY_INTERVAL_MS = 1_000;
const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const ROUTING_PIN_KEY_PREFIXES = [
  'sessionId',
  'chatSessionId',
  'streamId',
  'webrtcSessionId',
  'windowId',
] as const;
const MAC_APP_BUNDLE_SUFFIX = '.app';

const isDurableRuntimeGenerationPinId = (rawId: string): boolean => {
  const trimmed = rawId.trim();
  return trimmed.length > 0 && trimmed !== 'active';
};

const isDurableRuntimeGenerationPinKey = (key: string): boolean => {
  const separator = key.indexOf(':');
  if (separator < 0) {
    return false;
  }
  return isDurableRuntimeGenerationPinId(key.slice(separator + 1));
};

export const buildRuntimeGenerationPinKeys = (rawId: string): string[] => {
  const trimmed = rawId.trim();
  if (!isDurableRuntimeGenerationPinId(trimmed)) {
    return [];
  }

  const ids = new Set<string>([trimmed]);
  const prefixed = trimmed.match(/^[A-Za-z][A-Za-z0-9_-]*:(.+)$/);
  if (prefixed?.[1]?.trim()) {
    ids.add(prefixed[1].trim());
  }

  const keys = new Set<string>();
  for (const id of ids) {
    for (const prefix of ROUTING_PIN_KEY_PREFIXES) {
      keys.add(`${prefix}:${id}`);
    }
  }
  return [...keys];
};

const isDesktopRemotePinKey = (key: string): boolean => {
  const k = key.toLowerCase();
  return (
    k.includes('remote-desktop') ||
    k.startsWith('webrtcSessionId:rdw-') ||
    k.includes('rdw-') ||
    k.startsWith('webrtcSessionId:terminal-') ||
    k.includes('terminal-')
  );
};

const readIntEnv = (name: string, fallback: number): number => {
  const parsed = Number.parseInt((process.env[name] || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const readBoolEnv = (name: string, fallback = false): boolean => {
  const value = (process.env[name] || '').trim().toLowerCase();
  if (!value) {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(value);
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const isAddressInUseError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === 'EADDRINUSE';

const getCommandForPid = (pid: number): string => {
  if (!Number.isFinite(pid) || pid <= 0) {
    return '';
  }
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], {
    encoding: 'utf8',
  });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
};

const listListeningPidsForPort = (port: number): number[] => {
  const lsofPath = fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';
  const result = spawnSync(lsofPath, ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    return [];
  }
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => Number.parseInt(line.trim(), 10))
    .filter(pid => Number.isFinite(pid) && pid > 0);
};

const isAglitRuntimeSupervisorCommand = (command: string): boolean => {
  const normalized = command.toLowerCase();
  return normalized.includes('aglit') && normalized.includes('--aglit-runtime-supervisor');
};

export class RuntimeSupervisorAlreadyRunningError extends Error {
  constructor(port: number, pids: number[]) {
    super(
      `Runtime supervisor is already running on port ${port}${
        pids.length > 0 ? ` (pids: ${pids.join(', ')})` : ''
      }`
    );
    this.name = 'RuntimeSupervisorAlreadyRunningError';
  }
}

const isPidAlive = (pid: number | undefined): boolean => {
  if (!pid || !Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const isGenerationProcessAlive = (generation: RuntimeGeneration | undefined): boolean => {
  if (!generation) {
    return false;
  }
  return !generation.pid || isPidAlive(generation.pid);
};

const listChildPids = (pid: number): number[] => {
  const pgrepPath = fs.existsSync('/usr/bin/pgrep') ? '/usr/bin/pgrep' : 'pgrep';
  const result = spawnSync(pgrepPath, ['-P', String(pid)], { encoding: 'utf8' });
  if (result.status !== 0) {
    return [];
  }
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => Number.parseInt(line.trim(), 10))
    .filter(childPid => Number.isFinite(childPid) && childPid > 0);
};

const listProcessTreePids = (rootPid: number): number[] => {
  const seen = new Set<number>();
  const pending = [rootPid];
  while (pending.length > 0) {
    const pid = pending.shift();
    if (!pid || seen.has(pid)) {
      continue;
    }
    seen.add(pid);
    pending.push(...listChildPids(pid));
  }
  return Array.from(seen);
};

const terminateProcessTree = async (
  rootPid: number | undefined,
  options: { forceAfterMs?: number } = {}
): Promise<void> => {
  if (!rootPid || !isPidAlive(rootPid)) {
    return;
  }
  const forceAfterMs = options.forceAfterMs ?? 1500;
  const pids = listProcessTreePids(rootPid).reverse();
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // The process may have exited between discovery and termination.
    }
  }
  await waitForPidsToExit(pids, forceAfterMs);
  for (const pid of pids) {
    if (!isPidAlive(pid)) {
      continue;
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone or not killable.
    }
  }
  await waitForPidsToExit(pids, 500);
};

const terminateCloudflaredDescendants = async (rootPid: number | undefined): Promise<void> => {
  if (!rootPid || !isPidAlive(rootPid)) {
    return;
  }
  const tunnelPids = listProcessTreePids(rootPid).filter(pid => {
    if (pid === rootPid) {
      return false;
    }
    const command = getCommandForPid(pid).toLowerCase();
    return command.includes('cloudflared') && command.includes(' tunnel ');
  });
  if (tunnelPids.length === 0) {
    return;
  }
  for (const pid of tunnelPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // The tunnel may have exited between discovery and termination.
    }
  }
  await waitForPidsToExit(tunnelPids, 1500);
  for (const pid of tunnelPids) {
    if (!isPidAlive(pid)) {
      continue;
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone or not killable.
    }
  }
};

const isCloudflaredTunnelRunCommand = (command: string): boolean => {
  const normalized = command.toLowerCase();
  return (
    normalized.includes('cloudflared') &&
    normalized.includes(' tunnel ') &&
    normalized.includes(' run ') &&
    normalized.includes('--token')
  );
};

const listDirectSupervisorCloudflaredConnectorPids = (): number[] =>
  listChildPids(process.pid).filter(pid => isCloudflaredTunnelRunCommand(getCommandForPid(pid)));

const listCloudflaredConnectorPidsForToken = (token: string): number[] => {
  const trimmedToken = token.trim();
  if (!trimmedToken) {
    return [];
  }
  const psPath = fs.existsSync('/bin/ps') ? '/bin/ps' : 'ps';
  const result = spawnSync(psPath, ['-axo', 'pid=,command='], { encoding: 'utf8' });
  if (result.status !== 0) {
    return [];
  }
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => {
      const match = line.match(/^\s*(\d+)\s+(.*)$/);
      if (!match) {
        return null;
      }
      const pid = Number.parseInt(match[1]!, 10);
      const command = match[2] || '';
      return Number.isFinite(pid) &&
        pid > 0 &&
        command.includes(trimmedToken) &&
        isCloudflaredTunnelRunCommand(command)
        ? pid
        : null;
    })
    .filter((pid): pid is number => Boolean(pid));
};

const terminateCloudflaredConnectorPids = async (pids: number[]): Promise<void> => {
  const uniquePids = Array.from(new Set(pids)).filter(pid => pid > 0 && isPidAlive(pid));
  if (uniquePids.length === 0) {
    return;
  }
  for (const pid of uniquePids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // The tunnel may have exited between discovery and termination.
    }
  }
  await waitForPidsToExit(uniquePids, 1500);
  for (const pid of uniquePids) {
    if (!isPidAlive(pid)) {
      continue;
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone or not killable.
    }
  }
  await waitForPidsToExit(uniquePids, 500);
};

const terminateStaleSupervisorCloudflareConnectors = async (options: {
  keepPid?: number | null;
  connectorToken?: string | null;
}): Promise<number> => {
  const keepPid = options.keepPid ?? null;
  const candidatePids = new Set<number>(listDirectSupervisorCloudflaredConnectorPids());
  if (options.connectorToken?.trim()) {
    for (const pid of listCloudflaredConnectorPidsForToken(options.connectorToken)) {
      candidatePids.add(pid);
    }
  }
  const stalePids = Array.from(candidatePids).filter(pid => pid !== keepPid);
  await terminateCloudflaredConnectorPids(stalePids);
  return stalePids.length;
};

const waitForPidsToExit = async (pids: number[], timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = pids.filter(pid => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    if (alive.length === 0) {
      return;
    }
    await sleep(100);
  }
};

const now = () => Date.now();

const jsonResponse = (res: http.ServerResponse, status: number, payload: unknown): void => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
};

const readRequestBody = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) {
    return {};
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    return {};
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const fetchOk = async (url: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
};

const fetchAnyOk = async (urls: string[], timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> => {
  if (urls.length === 0) {
    return false;
  }
  let pending = urls.length;
  return new Promise(resolve => {
    for (const url of urls) {
      void fetchOk(url, timeoutMs)
        .then(ok => {
          if (ok) {
            resolve(true);
            return;
          }
          pending -= 1;
          if (pending === 0) {
            resolve(false);
          }
        })
        .catch(() => {
          pending -= 1;
          if (pending === 0) {
            resolve(false);
          }
        });
    }
  });
};

const fetchJson = async <T>(url: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<T | null> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const fetchStatus = async (url: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<number | null> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    return response.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const getManagedRemoteAccessDeviceId = (): string | null => {
  const raw =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID ||
    process.env.AGLIT_MANAGED_DEVICE_ID ||
    process.env.MANAGED_DEVICE_ID ||
    '';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getManagedRemoteAccessDeviceName = (): string => {
  const configured = (process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME || '').trim();
  if (configured) {
    return configured;
  }
  return os.hostname().replace(/\.(local|lan)$/i, '') || 'Managed Device';
};

const getFallbackDeviceId = (): string =>
  crypto
    .createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join(':'))
    .digest('hex')
    .slice(0, 16);

type SupervisorRSAKeypair = {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
};

const getOrGenerateSupervisorRSAKeypair = (): SupervisorRSAKeypair => {
  const keyPath = path.join(PathManager.getUserDataPath(), 'app-rsa-key.pem');
  if (fs.existsSync(keyPath)) {
    try {
      const privateKey = fs.readFileSync(keyPath, 'utf8');
      const keyObject = crypto.createPrivateKey(privateKey);
      const modulusLength = keyObject.asymmetricKeyDetails?.modulusLength ?? 0;
      if (modulusLength >= 2048) {
        const publicKey = crypto
          .createPublicKey(keyObject)
          .export({ type: 'spki', format: 'pem' }) as string;
        return {
          publicKey,
          privateKey,
          fingerprint: derivePublicKeyFingerprint(publicKey),
        };
      }
      fs.unlinkSync(keyPath);
    } catch {
      try {
        fs.unlinkSync(keyPath);
      } catch {
        // The next block will generate a fresh key.
      }
    }
  }

  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: RSA_KEY_SIZE,
    publicExponent: RSA_PUBLIC_EXPONENT,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
  return {
    publicKey,
    privateKey,
    fingerprint: derivePublicKeyFingerprint(publicKey),
  };
};

const getPublicAliasHealthUrl = (): string | null => {
  const configured = (process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL || '').trim();
  if (configured) {
    return configured;
  }
  const deviceId = getManagedRemoteAccessDeviceId();
  if (!deviceId) {
    return null;
  }
  return `https://${deviceId}-api.aglit.ai/remote-access/api/health?__aglit_public_alias_probe=1`;
};

const defaultAppPath = (): string => {
  const managedAppPath = (process.env.AGLIT_MANAGED_APP_PATH || '').trim();
  if (managedAppPath) {
    return managedAppPath;
  }
  const execPath = process.execPath || '';
  if (execPath.includes('.app/Contents/MacOS/')) {
    return path.resolve(execPath, '../../..');
  }
  return execPath;
};

const resolveExecutableFromMacBundle = (appPath: string): string => {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');

  if (fs.existsSync(infoPlistPath)) {
    const result = spawnSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleExecutable', infoPlistPath],
      {
        encoding: 'utf8',
      }
    );
    const bundleExecutable = result.status === 0 ? result.stdout.trim() : '';
    if (bundleExecutable) {
      const executablePath = path.join(macOsDir, bundleExecutable);
      if (fs.existsSync(executablePath)) {
        return executablePath;
      }
    }
  }

  const productionExecutable = path.join(macOsDir, 'Aglit AI');
  if (fs.existsSync(productionExecutable)) {
    return productionExecutable;
  }

  try {
    for (const entry of fs.readdirSync(macOsDir)) {
      const executablePath = path.join(macOsDir, entry);
      try {
        fs.accessSync(executablePath, fs.constants.X_OK);
        return executablePath;
      } catch {
        // Keep looking for an executable bundle entry.
      }
    }
  } catch {
    // Fall through to the production executable path for a useful error message.
  }

  return productionExecutable;
};

const resolveAppExecutable = (appPath: string): string => {
  if (appPath.endsWith('.app')) {
    return resolveExecutableFromMacBundle(appPath);
  }
  return appPath;
};

const assertLaunchableAppPath = (appPath: string): void => {
  if (appPath.endsWith('.app') && !fs.existsSync(appPath)) {
    throw new Error(`Generation app bundle does not exist: ${appPath}`);
  }
  const executablePath = resolveAppExecutable(appPath);
  if (!fs.existsSync(executablePath)) {
    throw new Error(`Generation executable does not exist: ${executablePath}`);
  }
};

const normalizePathForCompare = (targetPath: string): string => path.resolve(targetPath);

export const shouldInstallManagedAppViaCanonicalPath = (
  requestedAppPath: string,
  canonicalAppPath: string
): boolean => {
  const requested = requestedAppPath.trim();
  const canonical = canonicalAppPath.trim();
  if (process.platform !== 'darwin' || !requested || !canonical) {
    return false;
  }
  if (!requested.endsWith(MAC_APP_BUNDLE_SUFFIX) || !canonical.endsWith(MAC_APP_BUNDLE_SUFFIX)) {
    return false;
  }
  return normalizePathForCompare(requested) !== normalizePathForCompare(canonical);
};

const extractRoutingKeys = (req: http.IncomingMessage): string[] => {
  const keys = new Set<string>();
  const rawUrl = req.url || '/';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, `http://${req.headers.host || '127.0.0.1'}`);
  } catch {
    parsed = new URL('/', 'http://127.0.0.1');
  }

  for (const param of [
    'sessionId',
    'chatSessionId',
    'streamId',
    'webrtcSessionId',
    'windowId',
    'remoteSessionId',
    'remote_session_id',
    'session',
  ]) {
    const value = parsed.searchParams.get(param)?.trim();
    if (value) {
      keys.add(`${param}:${value}`);
    }
  }

  const pathSegments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  for (let index = 0; index < pathSegments.length; index += 1) {
    const segment = pathSegments[index];
    const next = pathSegments[index + 1];
    if (!next) {
      continue;
    }
    if (segment === 'chats') {
      keys.add(`sessionId:${next}`);
    } else if (segment === 'sessions') {
      keys.add(`webrtcSessionId:${next}`);
    } else if (segment === 'terminal-sessions') {
      keys.add(`windowId:${next}`);
    }
  }

  // Also pull from Cookie header (remote access / public remote sessions commonly use
  // aglit_session_id, x-aglit-public-chat-session, remote session cookies etc.).
  // Treat values that look like session tokens as sessionId: for pinning purposes.
  // This helps general remote-access E2E sessions (the "remote endpoint") get durable
  // pins so the supervisor can keep the owning old gen alive during handoff.
  const cookieHeader = (req.headers['cookie'] || req.headers['Cookie'] || '') as string;
  if (cookieHeader) {
    cookieHeader.split(';').forEach(part => {
      const [k, ...vparts] = part.trim().split('=');
      const ck = (k || '').toLowerCase();
      const cv = vparts.join('=').trim();
      if (cv && (ck.includes('session') || ck.includes('remote') || ck.includes('aglit'))) {
        // Normalize to a durable sessionId-style key so build/ isDurable treat it as pinable.
        keys.add(`sessionId:${cv}`);
      }
    });
  }

  // Also check a few common headers the remote access layer may use for the binding.
  const hdrCandidates = [
    'x-aglit-session-id',
    'x-aglit-public-chat-session',
    'x-aglit-remote-session',
  ];
  for (const h of hdrCandidates) {
    const hv = (req.headers[h] || req.headers[h.toUpperCase()] || '') as string;
    if (hv) {
      keys.add(`sessionId:${hv.trim()}`);
    }
  }

  return [...keys];
};

const clonePublicState = (state: SupervisorState): SupervisorState => ({
  activeGenerationId: state.activeGenerationId,
  updatedAt: state.updatedAt,
  sessionPins: { ...state.sessionPins },
  generations: Object.fromEntries(
    Object.entries(state.generations).map(([id, generation]) => [
      id,
      {
        ...generation,
        lastHealth: generation.lastHealth ? { ...generation.lastHealth } : undefined,
        desktopCaptureReady: !!generation.desktopCaptureReady,
      },
    ])
  ),
});

type CloudflareTunnelSupervisorState = {
  pid: number | null;
  processAlive: boolean;
  startupInFlight: boolean;
  publicAliasUrl: string | null;
};

export class RuntimeGenerationSupervisor {
  private readonly host: string;
  private readonly stableRemotePort: number;
  private readonly appPath: string;
  private readonly statePath: string;
  private readonly storageManager: FileStorageManager;
  private readonly children = new Map<string, ChildProcess>();
  private readonly server: http.Server;
  private tunnelProcess: ChildProcess | null = null;
  private tunnelStartupPromise: Promise<void> | null = null;
  private tunnelMonitorTimer: NodeJS.Timeout | null = null;
  private cloudflarePublicAliasFailures: { count: number; firstAt: number; lastAt: number } | null =
    null;
  private reapTimer: NodeJS.Timeout | null = null;
  private activeRecoveryPromise: Promise<void> | null = null;
  private readonly generationHealthChecks = new Map<string, Promise<RuntimeHealth>>();
  private activeRestartAttempts: number[] = [];
  private readonly activeHealthFailures = new Map<
    string,
    { count: number; firstAt: number; lastAt: number }
  >();

  // Track previous active for safe overlap during deploys: keep the demoted gen
  // running (so >=2 processes) until the new active has solid remote health.
  // This addresses observed brief outages on rollout for webrtc/remote sessions.
  private previousActiveGenerationId: string | null = null;
  private lastPromoteTimestamp = 0;
  private suppressActiveHealthRecoveryUntil = 0;
  private lastMissingActiveRecoveryAt = 0;
  private isClosing = false;
  private preserveGenerationsOnClose = false;
  private state: SupervisorState = {
    activeGenerationId: null,
    generations: {},
    sessionPins: {},
    updatedAt: now(),
  };
  private stateLoadPromise: Promise<void> = Promise.resolve();

  constructor(private readonly options: SupervisorOptions = {}) {
    this.host = options.host || process.env.REMOTE_ACCESS_HOST || '127.0.0.1';
    this.stableRemotePort =
      options.stableRemotePort ?? readIntEnv('REMOTE_ACCESS_SERVER_PORT', 49118);
    this.appPath = options.appPath || defaultAppPath();
    this.statePath = path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-generations.json');
    this.storageManager = this.resolveStorageManagerSafe();
    this.stateLoadPromise = this.loadState();
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket as any, head);
    });
  }

  private resolveStorageManagerSafe(): FileStorageManager {
    try {
      return container.resolve(FileStorageManager);
    } catch {
      // In unit tests or early contexts without container registration, fall back to a fresh instance.
      // This keeps load/persist tolerant while still exercising the unified path when available.
      return new FileStorageManager();
    }
  }

  async start(): Promise<void> {
    // Ensure any prior/legacy state (including plaintext runtime-generations.json) has been
    // loaded and migrated into the unified FileStorageManager before we start spawning or
    // serving traffic. All remote/E2E-related deploy state (pins, generations for rdw-*/remote-desktop)
    // must live under the same storage path as remote-session-service (security/remoteAccess etc).
    await this.stateLoadPromise;

    // For managed devices, ensure a sane default (2FA not required) is in persisted
    // settings *only if the user has not explicitly configured it*.
    // This way, if a user configures the managed device to require 2FA (via
    // requireAnywhereAccessTwoFactor), that choice is respected everywhere
    // (including key exchange ordering and protected remote calls).
    // The service itself now defaults to false for managed when the setting is absent.
    // We only write the default here to help legacy children that read from storage.
    if (readBoolEnv('AGLIT_MANAGED_DEVICE') || !!process.env.AGLIT_MANAGED_DEVICE_ID) {
      try {
        const settings = container.resolve(SystemSettingsService);
        const current = await settings.getSetting<boolean>('requireAnywhereAccessTwoFactor');
        // Sync per-device managed config from the registry-provided launch env. When the
        // env is present it is the source of truth, and must override stale local UI state.
        const perDevice = process.env.AGLIT_MANAGED_REQUIRE_TWO_FACTOR;
        const registryValue =
          perDevice != null
            ? perDevice.trim().toLowerCase() === '1' ||
              perDevice.trim().toLowerCase() === 'true' ||
              perDevice.trim().toLowerCase() === 'yes'
            : null;
        const desiredValue = registryValue ?? false;
        if (registryValue !== null || current === undefined || current === null) {
          if (current !== desiredValue) {
            await settings.updateSettings({ requireAnywhereAccessTwoFactor: desiredValue });
            console.log(
              `[DeploySupervisor] Synced requireAnywhereAccessTwoFactor=${desiredValue} from managed device config.`
            );
          }
        }
      } catch (e) {
        console.warn(
          '[DeploySupervisor] Failed to ensure default 2FA setting for managed device:',
          e
        );
      }
    }

    // Clean any stale cloudflared left from previous hard supervisor kills/restarts.
    // Duplicates cause stale tunnel problems leading to remote access unresponsiveness.
    await terminateStaleSupervisorCloudflareConnectors({ keepPid: null });

    await this.listenOnStablePort();

    if (this.options.autostartGeneration !== false && !this.getActiveGeneration()) {
      await this.ensureActiveGeneration('startup');
    }

    // After supervisor (re)start, if we loaded/re-attached an "active" generation (pid alive from state),
    // proactively verify its remote health. The child pid being alive does NOT guarantee its
    // internal remote-access server is listening/healthy (e.g. after hard pkill -9 of sup, previous
    // deploy, or state where listener failed to bind). If remoteOk is false, immediately recover
    // to a fresh generation using 'immediate' mode. This prevents the "app unresponsive" state
    // (remoteOk false while publicAlias may pass) after supervisor cycles or restarts.
    const activeOnStart = this.getActiveGeneration();
    if (activeOnStart) {
      setTimeout(() => {
        this.checkGenerationHealth(activeOnStart, {
          includePublicAlias: true,
          timeoutMs: 8000,
          recoveryMode: 'immediate',
        })
          .then(health => {
            if (health && !health.remoteOk) {
              console.warn(
                `[DeploySupervisor] Loaded active gen ${activeOnStart.id} has remoteOk=false right after sup start (mainOk=${health.mainOk}, pubOk=${health.publicAliasOk}, err=${health.error || ''}); forcing immediate recovery to restore remote responsiveness`
              );
              void this.recoverActiveGenerationAfterHealthFailure(activeOnStart, health);
            }
          })
          .catch(() => {});
      }, 2500);
    }

    if (this.options.startTunnel !== false) {
      void this.ensureCloudflareTunnel('startup');
      this.tunnelMonitorTimer = setInterval(() => {
        void this.monitorCloudflareTunnel();
      }, CLOUDFLARE_TUNNEL_MONITOR_INTERVAL_MS);
      this.tunnelMonitorTimer.unref?.();
    }

    this.reapTimer = setInterval(() => {
      void this.reapDrainedGenerations();
    }, 10_000);
    this.reapTimer.unref?.();
  }

  private async listenOnStablePort(): Promise<void> {
    try {
      await this.listenOnce();
      return;
    } catch (error) {
      if (!isAddressInUseError(error)) {
        throw error;
      }
      const existingSupervisorPids = this.listRuntimeSupervisorPortOwners();
      if (existingSupervisorPids.length > 0) {
        throw new RuntimeSupervisorAlreadyRunningError(
          this.stableRemotePort,
          existingSupervisorPids
        );
      }
      throw error;
    }
  }

  private async listenOnce(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.stableRemotePort, this.host, () => {
        this.server.off('error', reject);
        console.log(`[DeploySupervisor] Listening on http://${this.host}:${this.stableRemotePort}`);
        resolve();
      });
    });
  }

  private listRuntimeSupervisorPortOwners(): number[] {
    return listListeningPidsForPort(this.stableRemotePort).filter(pid => {
      if (pid === process.pid) {
        return false;
      }
      return isAglitRuntimeSupervisorCommand(getCommandForPid(pid));
    });
  }

  private async reclaimStaleSupervisorPortOwner(): Promise<boolean> {
    const stalePids = this.listRuntimeSupervisorPortOwners();
    if (stalePids.length === 0) {
      return false;
    }

    console.warn(
      `[DeploySupervisor] Reclaiming stale runtime supervisor on ${this.host}:${this.stableRemotePort} (pids: ${stalePids.join(', ')})`
    );
    for (const pid of stalePids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // The process may have exited between discovery and termination.
      }
    }
    await waitForPidsToExit(stalePids, 1500);
    for (const pid of stalePids) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    await sleep(250);
    return true;
  }

  async focusActiveGeneration(): Promise<boolean> {
    const activeGeneration = this.getActiveGeneration();
    if (!activeGeneration) {
      return false;
    }
    const host = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    timeout.unref?.();
    try {
      const response = await fetch(`http://${host}:${activeGeneration.mainPort}/app/focus`, {
        method: 'POST',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      return response.ok;
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to focus active generation:', error);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async close(): Promise<void> {
    this.isClosing = true;
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    if (this.tunnelMonitorTimer) {
      clearInterval(this.tunnelMonitorTimer);
      this.tunnelMonitorTimer = null;
    }
    if (this.preserveGenerationsOnClose) {
      await terminateStaleSupervisorCloudflareConnectors({ keepPid: null });
      await new Promise<void>(resolve => this.server.close(() => resolve()));
      return;
    }
    await terminateStaleSupervisorCloudflareConnectors({ keepPid: null });
    for (const child of this.children.values()) {
      await terminateProcessTree(child.pid);
    }
    for (const generation of Object.values(this.state.generations)) {
      if (
        generation.status !== 'failed' &&
        generation.status !== 'stopped' &&
        generation.pid &&
        !Array.from(this.children.values()).some(child => child.pid === generation.pid)
      ) {
        await terminateProcessTree(generation.pid);
      }
    }
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private async loadState(): Promise<void> {
    try {
      const stored = await this.storageManager.get<Partial<SupervisorState>>(
        'deploy',
        'runtime-generations'
      );
      if (stored) {
        this.state = {
          activeGenerationId:
            typeof stored.activeGenerationId === 'string' ? stored.activeGenerationId : null,
          generations:
            stored.generations && typeof stored.generations === 'object' ? stored.generations : {},
          sessionPins:
            stored.sessionPins && typeof stored.sessionPins === 'object' ? stored.sessionPins : {},
          updatedAt: typeof stored.updatedAt === 'number' ? stored.updatedAt : now(),
        };
        for (const g of Object.values(this.state.generations)) {
          if (typeof (g as any).desktopCaptureReady !== 'boolean')
            (g as any).desktopCaptureReady = false;
        }
        return;
      }
      if (!fs.existsSync(this.statePath)) {
        return;
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.statePath, 'utf8')
      ) as Partial<SupervisorState>;
      this.state = {
        activeGenerationId:
          typeof parsed.activeGenerationId === 'string' ? parsed.activeGenerationId : null,
        generations:
          parsed.generations && typeof parsed.generations === 'object' ? parsed.generations : {},
        sessionPins:
          parsed.sessionPins && typeof parsed.sessionPins === 'object' ? parsed.sessionPins : {},
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : now(),
      };
      for (const g of Object.values(this.state.generations)) {
        if (typeof (g as any).desktopCaptureReady !== 'boolean')
          (g as any).desktopCaptureReady = false;
      }
      for (const generation of Object.values(this.state.generations)) {
        if (generation.status !== 'failed' && generation.status !== 'stopped') {
          if (isPidAlive(generation.pid)) {
            generation.lastError = undefined;
            generation.stoppedAt = undefined;
          } else {
            generation.status = 'failed';
            generation.lastError = 'Supervisor restarted and saved child process was not running';
            generation.stoppedAt = now();
            generation.lastHealth = {
              ok: false,
              mainOk: false,
              remoteOk: false,
              checkedAt: now(),
              error: 'Supervisor restarted and saved child process was not running',
            };
          }
        }
      }
      for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
        const pinned = this.state.generations[generationId];
        if (
          !isDurableRuntimeGenerationPinKey(key) ||
          !pinned ||
          pinned.status === 'failed' ||
          pinned.status === 'stopped'
        ) {
          delete this.state.sessionPins[key];
        }
      }
      // On load, drop any desktop-remote pins that do not target the current active
      // generation. These must not keep old processes alive after their sessions end.
      const loadedActive = this.state.activeGenerationId;
      let desktopCleanedOnLoad = 0;
      for (const [key, gid] of Object.entries(this.state.sessionPins)) {
        if (isDesktopRemotePinKey(key) && gid !== loadedActive) {
          delete this.state.sessionPins[key];
          desktopCleanedOnLoad++;
        }
      }
      if (desktopCleanedOnLoad > 0) {
        console.log(
          `[DeploySupervisor] On load, cleared ${desktopCleanedOnLoad} desktop-remote pin(s) not targeting active generation.`
        );
      }
      const active = this.state.activeGenerationId
        ? this.state.generations[this.state.activeGenerationId]
        : null;
      if (!active || active.status === 'failed' || active.status === 'stopped') {
        this.state.activeGenerationId = null;
      }

      // Migrate legacy plaintext file into unified storage (same path used by remote-session-service
      // and E2E remote-access middleware flows). Unlink the ad-hoc runtime-generations.json so disk
      // no longer contains separate plaintext supervisor state for remote desktop/webrtc pins/gens.
      if (fs.existsSync(this.statePath)) {
        try {
          await this.storageManager.put('deploy', 'runtime-generations', { ...this.state });
          try {
            fs.unlinkSync(this.statePath);
            console.log(
              '[DeploySupervisor] Migrated supervisor state from legacy plaintext runtime-generations.json into FileStorageManager (deploy.json). Legacy file removed.'
            );
          } catch (unlinkErr) {
            console.warn(
              '[DeploySupervisor] Migrated state to storage but could not unlink legacy file:',
              unlinkErr
            );
          }
        } catch (migrateErr) {
          console.warn(
            '[DeploySupervisor] Loaded from legacy plaintext but failed to migrate into storage:',
            migrateErr
          );
        }
      }
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to load generation state:', error);
    }
  }

  private persistState(): void {
    this.pruneTerminalGenerations();
    this.state.updatedAt = now();

    // Persist via the unified FileStorageManager (db: 'deploy', key: 'runtime-generations').
    // This ensures supervisor state for remote-desktop/webrtc (pins like webrtcSessionId:rdw-*,
    // generations, active) goes through the exact same storage path and atomic write discipline
    // as remote-session-service (security/remoteAccess + twoFactorState) and other E2E/remote
    // middleware state. No more ad-hoc direct plaintext runtime-generations.json on disk.
    const stateSnapshot = { ...this.state };
    void this.storageManager.put('deploy', 'runtime-generations', stateSnapshot).catch(err => {
      console.warn(
        '[DeploySupervisor] Unified storage put failed for runtime state; using legacy plaintext fallback only for this write:',
        err
      );
      // Last-resort fallback so a storage hiccup does not lose supervisor pin/gen tracking
      // (which would cause remote desktop webrtc sessions to flap or get reaped).
      try {
        fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
        fs.writeFileSync(this.statePath, JSON.stringify(stateSnapshot, null, 2));
      } catch (fsErr) {
        console.error('[DeploySupervisor] Even legacy fallback write failed:', fsErr);
      }
    });
  }

  private pruneTerminalGenerations(): void {
    const activeId = this.state.activeGenerationId;
    const pinnedGenerationIds = new Set(Object.values(this.state.sessionPins));
    const terminalGenerations = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== activeId &&
          !pinnedGenerationIds.has(generation.id) &&
          (generation.status === 'failed' || generation.status === 'stopped')
      )
      .sort((a, b) => {
        const aTime = a.stoppedAt ?? a.promotedAt ?? a.startedAt;
        const bTime = b.stoppedAt ?? b.promotedAt ?? b.startedAt;
        return bTime - aTime;
      });
    for (const generation of terminalGenerations.slice(TERMINAL_GENERATION_RETENTION)) {
      delete this.state.generations[generation.id];
    }
  }

  private getActiveGeneration(): RuntimeGeneration | null {
    const id = this.state.activeGenerationId;
    const generation = id ? (this.state.generations[id] ?? null) : null;
    return generation && generation.status !== 'failed' && generation.status !== 'stopped'
      ? generation
      : null;
  }

  private selectLiveFallbackGeneration(excludeId?: string): RuntimeGeneration | null {
    const candidates = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== excludeId &&
          generation.status !== 'failed' &&
          generation.status !== 'stopped' &&
          isGenerationProcessAlive(generation)
      )
      .sort((a, b) => {
        const score = (generation: RuntimeGeneration): number => {
          let value = 0;
          if (generation.status === 'ready') value += 100;
          if (generation.lastHealth?.remoteOk === true) value += 20;
          if (generation.lastHealth?.mainOk === true) value += 10;
          if (generation.id === this.previousActiveGenerationId) value += 5;
          return value;
        };
        const scoreDelta = score(b) - score(a);
        if (scoreDelta !== 0) return scoreDelta;
        const aTime = a.promotedAt ?? a.startedAt ?? 0;
        const bTime = b.promotedAt ?? b.startedAt ?? 0;
        return bTime - aTime;
      });
    return candidates[0] ?? null;
  }

  private activateFallbackGeneration(excludeId: string, reason: string): boolean {
    const fallback = this.selectLiveFallbackGeneration(excludeId);
    if (!fallback) {
      this.state.activeGenerationId = null;
      return false;
    }

    fallback.status = 'ready';
    fallback.drainingSince = undefined;
    this.state.activeGenerationId = fallback.id;
    console.warn(
      `[DeploySupervisor] Activated fallback generation ${fallback.id} after ${reason}; avoided activeGenerationId=null`
    );
    return true;
  }

  private nextPortPair(): { mainPort: number; remotePort: number } {
    const baseMainPort = readIntEnv(
      'AGLIT_RUNTIME_SUPERVISOR_GENERATION_MAIN_PORT_BASE',
      DEFAULT_MAIN_PORT
    );
    const baseRemotePort = readIntEnv(
      'AGLIT_RUNTIME_SUPERVISOR_GENERATION_REMOTE_PORT_BASE',
      DEFAULT_REMOTE_PORT
    );
    const used = new Set<number>();
    for (const generation of Object.values(this.state.generations)) {
      if (
        (generation.status === 'stopped' || generation.status === 'failed') &&
        !this.children.has(generation.id)
      ) {
        continue;
      }
      used.add(generation.mainPort);
      used.add(generation.remotePort);
    }
    for (let offset = 0; offset < 40; offset += 1) {
      const mainPort = baseMainPort + offset * GENERATION_PORT_STRIDE;
      const remotePort = baseRemotePort + offset * GENERATION_PORT_STRIDE;
      if (!used.has(mainPort) && !used.has(remotePort)) {
        return { mainPort, remotePort };
      }
    }
    throw new Error('No free supervised generation port pair available');
  }

  private async spawnGeneration(options: {
    id?: string;
    appPath: string;
    mainPort?: number;
    remotePort?: number;
  }): Promise<RuntimeGeneration> {
    const ports =
      options.mainPort && options.remotePort
        ? { mainPort: options.mainPort, remotePort: options.remotePort }
        : this.nextPortPair();
    const id = options.id || `gen-${Date.now().toString(36)}`;
    const appPath = options.appPath || this.appPath;
    assertLaunchableAppPath(appPath);
    const executablePath = resolveAppExecutable(appPath);
    const args = process.argv.filter(
      arg => arg !== '--aglit-runtime-supervisor' && arg !== '--aglit-managed-start-hidden'
    );
    const shouldStartHidden =
      readBoolEnv('AGLIT_MANAGED_DEVICE') ||
      readBoolEnv('AGLIT_MANAGED_START_HIDDEN') ||
      process.argv.includes('--aglit-managed-start-hidden');
    if (shouldStartHidden) {
      args.push('--aglit-managed-start-hidden');
    }
    const child = spawn(executablePath, args.slice(1), {
      cwd: path.dirname(executablePath),
      env: {
        ...process.env,
        AGLIT_SUPERVISED_GENERATION: '1',
        ...(shouldStartHidden
          ? {
              AGLIT_MANAGED_DEVICE: process.env.AGLIT_MANAGED_DEVICE || '1',
              AGLIT_MANAGED_START_HIDDEN: process.env.AGLIT_MANAGED_START_HIDDEN || '1',
              ...(process.env.AGLIT_MANAGED_REQUIRE_TWO_FACTOR != null
                ? { AGLIT_MANAGED_REQUIRE_TWO_FACTOR: process.env.AGLIT_MANAGED_REQUIRE_TWO_FACTOR }
                : {}),
            }
          : {}),
        AGLIT_DISABLE_TASK_SCHEDULER: '1',
        AGLIT_DISABLE_SLACK_SOCKET_MODE: '1',
        AGLIT_DISABLE_EVALUATION_PUBLISHER: '1',
        AGLIT_DEPLOY_GENERATION_ID: id,
        AGLIT_ALLOW_MULTIPLE_INSTANCES: '1',
        AGLIT_RUNTIME_SUPERVISOR: '0',
        AGLIT_MANAGED_APP_PATH: appPath,
        AGLIT_RUNTIME_SUPERVISOR_HOST: this.host === '0.0.0.0' ? '127.0.0.1' : this.host,
        AGLIT_RUNTIME_SUPERVISOR_PORT: String(this.stableRemotePort),
        // Force all supervised generations to use the *exact same* userData root as the supervisor.
        // This makes FileStorageManager (and thus 'security/remoteAccess' for RemoteSessionService)
        // point to the identical directory/file for all generations. Remote E2E sessions and their
        // key material (encryptionServerPrivateKey etc.) are therefore read from the *same file store*
        // by the new generation on startup — no explicit "migrate" of keys is required at promote time.
        // The supervisor's pin updates + promote handoff take care of routing traffic to the gen
        // that has loaded the shared state. Old gens can drain and stop cleanly once their per-gen
        // work (webrtc hosts etc.) finishes and pins have moved.
        AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
        SERVER_PORT: String(ports.mainPort),
        REMOTE_ACCESS_SERVER_PORT: String(ports.remotePort),
        REMOTE_CHAT_PORT: String(ports.remotePort + 1),
        REMOTE_WEBHOOK_PORT: String(ports.remotePort + 2),
        ELECTRON_BRIDGE_PORT: String(ports.remotePort + 3),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.setEncoding('utf8');
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      String(chunk)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach(line => console.log(`[DeploySupervisor:${id}] ${line}`));
    });
    child.stderr?.on('data', chunk => {
      String(chunk)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach(line => console.warn(`[DeploySupervisor:${id}] ${line}`));
    });
    child.on('exit', (code, signal) => this.handleGenerationExit(id, code, signal));
    child.on('error', error => {
      const generation = this.state.generations[id];
      if (generation && generation.status !== 'stopped') {
        generation.status = 'failed';
        generation.stoppedAt = now();
        generation.lastError = `child spawn error: ${error.message}`;
        this.persistState();
      }
      this.children.delete(id);
    });

    const generation: RuntimeGeneration = {
      id,
      appPath,
      mainPort: ports.mainPort,
      remotePort: ports.remotePort,
      pid: child.pid,
      status: 'starting',
      startedAt: now(),
    };
    this.children.set(id, child);
    this.state.generations[id] = generation;
    this.persistState();

    return generation;
  }

  private handleGenerationExit(
    id: string,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    const generation = this.state.generations[id];
    const wasActive = this.state.activeGenerationId === id;
    const shouldRecover =
      Boolean(generation) &&
      wasActive &&
      !this.isClosing &&
      generation?.status !== 'stopped' &&
      generation?.status !== 'failed';

    if (generation && generation.status !== 'stopped') {
      generation.status = code === 0 ? 'stopped' : 'failed';
      generation.stoppedAt = now();
      generation.lastError = `child exited code=${code ?? 'null'} signal=${signal ?? 'null'}`;
      if (wasActive) {
        this.activateFallbackGeneration(id, `active generation ${id} exited`);
      }
      this.persistState();
    }
    this.children.delete(id);

    // Aggressively drop any desktop-remote pins (rdw-*, remote-desktop) that targeted this gen.
    // A dead gen cannot answer /remote-access/api/chats/... or webrtc ice or host the capture stream.
    // Leaving pins pointing at exited children causes the 404 "Conversation not found" and
    // webrtc session 404s the viewer sees after deploys/kills. Clearing here forces the next
    // desktop page load or stream subscribe to get a fresh rdw-* on a live gen.
    const clearedDesktopPins = this.clearRoutingPinsForGeneration(
      id,
      Object.keys(this.state.sessionPins).filter(k => isDesktopRemotePinKey(k))
    );
    if (clearedDesktopPins > 0) {
      console.log(
        `[DeploySupervisor] Cleared ${clearedDesktopPins} desktop-remote pin(s) for exited gen ${id} (prevents 404s on stale rdw- sessions/chats)`
      );
    }

    if (shouldRecover && generation) {
      void this.recoverActiveGenerationAfterExit(generation);
    }
  }

  private recordActiveRestartAttempt(): boolean {
    const cutoff = now() - ACTIVE_GENERATION_RESTART_WINDOW_MS;
    this.activeRestartAttempts = this.activeRestartAttempts.filter(
      timestamp => timestamp >= cutoff
    );
    if (this.activeRestartAttempts.length >= ACTIVE_GENERATION_RESTART_LIMIT) {
      return false;
    }
    this.activeRestartAttempts.push(now());
    return true;
  }

  private async recoverActiveGenerationAfterExit(
    failedGeneration: RuntimeGeneration
  ): Promise<void> {
    return this.recoverActiveGeneration(failedGeneration, 'exited');
  }

  private selectRecoverySeedGeneration(): RuntimeGeneration | null {
    const generations = Object.values(this.state.generations)
      .filter(generation => generation.appPath && fs.existsSync(generation.appPath))
      .sort((a, b) => {
        const aHealthy = a.lastHealth?.ok ? 1 : 0;
        const bHealthy = b.lastHealth?.ok ? 1 : 0;
        if (aHealthy !== bHealthy) {
          return bHealthy - aHealthy;
        }
        const aTime = a.promotedAt ?? a.startedAt ?? 0;
        const bTime = b.promotedAt ?? b.startedAt ?? 0;
        return bTime - aTime;
      });
    return generations[0] ?? null;
  }

  private async ensureActiveGeneration(reason: string): Promise<void> {
    if (this.isClosing || this.getActiveGeneration()) {
      return;
    }
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }

    this.lastMissingActiveRecoveryAt = now();
    this.activeRecoveryPromise = (async () => {
      const seed = this.selectRecoverySeedGeneration();
      const generation = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}-recovery`,
        appPath: seed?.appPath || this.appPath,
        mainPort:
          seed?.mainPort ??
          this.options.firstGenerationMainPort ??
          readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_MAIN_PORT', DEFAULT_MAIN_PORT),
        remotePort:
          seed?.remotePort ??
          this.options.firstGenerationRemotePort ??
          readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_REMOTE_PORT', DEFAULT_REMOTE_PORT),
      });
      await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
      await this.promoteGeneration(generation.id);
      console.warn(
        `[DeploySupervisor] Recovered missing active generation for ${reason}: ${generation.id}`
      );
    })()
      .catch(error => {
        console.warn(
          `[DeploySupervisor] Failed to recover missing active generation for ${reason}:`,
          error
        );
      })
      .finally(() => {
        this.activeRecoveryPromise = null;
      });

    return this.activeRecoveryPromise;
  }

  private maybeRecoverMissingActiveGeneration(reason: string): void {
    if (this.isClosing || this.getActiveGeneration() || this.activeRecoveryPromise) {
      return;
    }
    if (now() - this.lastMissingActiveRecoveryAt < MISSING_ACTIVE_RECOVERY_RETRY_MS) {
      return;
    }
    void this.ensureActiveGeneration(reason);
  }

  private shouldRecoverActiveGenerationAfterHealthFailure(
    failedGeneration: RuntimeGeneration,
    health: RuntimeHealth
  ): boolean {
    const currentTime = now();
    if (
      health.mainOk &&
      health.remoteOk &&
      health.publicAliasUrl &&
      health.publicAliasOk === false
    ) {
      console.warn(
        `[DeploySupervisor] Keeping active generation ${failedGeneration.id}; public alias is unhealthy while local runtime is healthy: ${health.error || 'public alias health check failed'}`
      );
      void this.ensureCloudflareTunnel(health.error || 'public alias health check failed');
      this.activeHealthFailures.delete(failedGeneration.id);
      return false;
    }
    if (currentTime < this.suppressActiveHealthRecoveryUntil) {
      console.warn(
        `[DeploySupervisor] Suppressed active generation recovery for ${failedGeneration.id} during promotion: ${health.error || 'health check failed'}`
      );
      return false;
    }

    if (isMainOnlyHealthFailure(health)) {
      console.warn(
        `[DeploySupervisor] Keeping active generation ${failedGeneration.id}; remote access is healthy while main health is transiently unavailable`
      );
      this.activeHealthFailures.delete(failedGeneration.id);
      return false;
    }

    // If remote access is unhealthy (the case that makes "the app unresponsive" for remote
    // desktop/terminal/auth/streams), be more aggressive -- especially right after supervisor
    // restart (where a "pid alive" child may have its internal remote listener in bad state).
    // Remote failure is what breaks the remote-access proxy used by the device alias.
    const isRemoteFailure = health.remoteOk === false;
    const previous = this.activeHealthFailures.get(failedGeneration.id);
    const next =
      previous && currentTime - previous.firstAt <= ACTIVE_GENERATION_HEALTH_FAILURE_WINDOW_MS
        ? { count: previous.count + 1, firstAt: previous.firstAt, lastAt: currentTime }
        : { count: 1, firstAt: currentTime, lastAt: currentTime };
    this.activeHealthFailures.set(failedGeneration.id, next);

    const effectiveThreshold = isRemoteFailure
      ? Math.min(2, ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD)
      : ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD;

    if (next.count < effectiveThreshold) {
      console.warn(
        `[DeploySupervisor] Delaying active generation recovery for ${failedGeneration.id}; health failure ${next.count}/${effectiveThreshold}: ${health.error || 'health check failed'} (remoteFailure=${isRemoteFailure})`
      );
      return false;
    }

    this.activeHealthFailures.delete(failedGeneration.id);
    return true;
  }

  private async recoverActiveGenerationAfterHealthFailure(
    failedGeneration: RuntimeGeneration,
    health: RuntimeHealth
  ): Promise<void> {
    if (this.state.activeGenerationId !== failedGeneration.id) {
      return;
    }
    if (!this.shouldRecoverActiveGenerationAfterHealthFailure(failedGeneration, health)) {
      return;
    }
    failedGeneration.lastHealth = health;
    return this.recoverActiveGeneration(
      failedGeneration,
      `health check failed: ${health.error || 'main or remote health check failed'}`
    );
  }

  private async recoverActiveGeneration(
    failedGeneration: RuntimeGeneration,
    reason: string
  ): Promise<void> {
    if (this.isClosing) {
      return;
    }
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }

    this.activeRecoveryPromise = (async () => {
      if (!this.recordActiveRestartAttempt()) {
        console.warn(
          `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; restart limit reached`
        );
        return;
      }

      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; restarting from ${failedGeneration.appPath}`
      );

      const current = this.getActiveGeneration();
      if (current && current.id !== failedGeneration.id) {
        return;
      }

      const replacement = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}-recovery`,
        appPath: failedGeneration.appPath || this.appPath,
      });
      await this.waitForGenerationReady(replacement.id, PROMOTE_TIMEOUT_MS);
      await this.promoteGeneration(replacement.id);
      failedGeneration.lastError = `replaced after ${reason}`;
      this.persistState();
      console.warn(
        `[DeploySupervisor] Restarted active generation ${failedGeneration.id} as ${replacement.id}`
      );
    })()
      .catch(error => {
        console.warn('[DeploySupervisor] Failed to restart active generation:', error);
      })
      .finally(() => {
        this.activeRecoveryPromise = null;
      });

    return this.activeRecoveryPromise;
  }

  private movePathReplacing(sourcePath: string, destinationPath: string): void {
    fs.rmSync(destinationPath, { recursive: true, force: true });
    try {
      fs.renameSync(sourcePath, destinationPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EXDEV') {
        throw error;
      }
      fs.cpSync(sourcePath, destinationPath, { recursive: true });
      fs.rmSync(sourcePath, { recursive: true, force: true });
    }
  }

  private prepareGenerationAppPath(
    requestedAppPath: string,
    generationId: string,
    options: PrepareGenerationAppPathOptions = {}
  ): PreparedGenerationApp {
    if (!shouldInstallManagedAppViaCanonicalPath(requestedAppPath, this.appPath)) {
      return {
        appPath: requestedAppPath,
        commit: () => {},
        rollback: () => {},
      };
    }

    const deployRoot = path.join(path.dirname(this.appPath), '.aglit-deploys');
    const backupRoot = path.join(deployRoot, 'backups');
    const generationsRoot = path.join(deployRoot, 'generations');
    const safeGenerationId = generationId.replace(/[^A-Za-z0-9._-]+/g, '-');
    const incomingPath = path.join(deployRoot, `${safeGenerationId}.canonical-incoming`);
    const backupPath = path.join(backupRoot, `Aglit AI-${safeGenerationId}.pre-promote.app`);
    const immutableGenerationPath = path.join(
      generationsRoot,
      safeGenerationId,
      path.basename(this.appPath)
    );
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.mkdirSync(path.dirname(immutableGenerationPath), { recursive: true });
    fs.rmSync(incomingPath, { recursive: true, force: true });
    fs.rmSync(backupPath, { recursive: true, force: true });
    fs.rmSync(immutableGenerationPath, { recursive: true, force: true });

    this.movePathReplacing(requestedAppPath, incomingPath);
    if (options.preserveCanonicalApp) {
      this.movePathReplacing(incomingPath, immutableGenerationPath);
      let committed = false;
      return {
        appPath: immutableGenerationPath,
        commit: () => {
          committed = true;
        },
        rollback: () => {
          if (committed) {
            return;
          }
          fs.rmSync(immutableGenerationPath, { recursive: true, force: true });
          fs.rmSync(path.dirname(immutableGenerationPath), { recursive: true, force: true });
          fs.rmSync(incomingPath, { recursive: true, force: true });
        },
      };
    }

    if (fs.existsSync(this.appPath)) {
      this.movePathReplacing(this.appPath, backupPath);
    }
    this.movePathReplacing(incomingPath, this.appPath);

    let committed = false;
    return {
      appPath: this.appPath,
      commit: () => {
        committed = true;
        fs.rmSync(backupPath, { recursive: true, force: true });
      },
      rollback: () => {
        if (committed) {
          return;
        }
        fs.rmSync(this.appPath, { recursive: true, force: true });
        if (fs.existsSync(backupPath)) {
          this.movePathReplacing(backupPath, this.appPath);
        }
        fs.rmSync(incomingPath, { recursive: true, force: true });
      },
    };
  }

  private async generationHasActiveWork(generation: RuntimeGeneration | null): Promise<boolean> {
    if (!generation || generation.status === 'stopped' || generation.status === 'failed') {
      return false;
    }
    if (this.hasRoutingPinsForGeneration(generation.id)) {
      return true;
    }
    const drainStatus = await this.getDrainStatus(generation);
    if (!drainStatus) {
      return false;
    }
    const activeCount =
      drainStatus.activeProviderInvocations +
      drainStatus.activeTerminalSessions +
      drainStatus.activeWebRtcSessions;
    return activeCount > 0 || drainStatus.activeSessionIds.length > 0;
  }

  private async checkGenerationHealth(
    generation: RuntimeGeneration,
    options: {
      includePublicAlias?: boolean;
      timeoutMs?: number;
      recoveryMode?: 'threshold' | 'immediate' | 'none';
    } = {}
  ): Promise<RuntimeHealth> {
    const includePublicAlias = options.includePublicAlias === true;
    const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
    const recoveryMode = options.recoveryMode ?? 'threshold';
    const healthCheckKey = `${generation.id}:${includePublicAlias ? 'public' : 'local'}:${timeoutMs}:${recoveryMode}`;
    const existing = this.generationHealthChecks.get(healthCheckKey);
    if (existing) {
      return existing;
    }

    const probe = (async (): Promise<RuntimeHealth> => {
      const publicAliasUrl = includePublicAlias ? getPublicAliasHealthUrl() : null;
      const [mainOk, remoteOk] = await Promise.all([
        fetchOk(`http://127.0.0.1:${generation.mainPort}/health`, timeoutMs),
        fetchAnyOk(
          [
            `http://127.0.0.1:${generation.remotePort}/remote-access/api/health?minimal=1`,
            `http://127.0.0.1:${generation.remotePort}/health`,
          ],
          timeoutMs
        ),
      ]);
      const publicAliasStatus = publicAliasUrl ? await fetchStatus(publicAliasUrl) : null;
      const publicAliasOk = publicAliasUrl ? publicAliasStatus === 200 : undefined;
      const previousPublicAliasHealth = generation.lastHealth?.publicAliasUrl
        ? {
            publicAliasOk: generation.lastHealth.publicAliasOk,
            publicAliasUrl: generation.lastHealth.publicAliasUrl,
            publicAliasStatus: generation.lastHealth.publicAliasStatus,
          }
        : {};
      const localOk = mainOk && remoteOk;
      const routedOk = localOk;
      const publicAliasFailure = localOk && Boolean(publicAliasUrl) && publicAliasOk !== true;
      const health: RuntimeHealth = {
        ok: routedOk,
        mainOk,
        remoteOk,
        ...(publicAliasUrl
          ? {
              publicAliasOk,
              publicAliasUrl,
              publicAliasStatus,
            }
          : previousPublicAliasHealth),
        checkedAt: now(),
        ...(routedOk
          ? {}
          : {
              error: localOk
                ? `public alias health check failed with ${publicAliasStatus ?? 'no response'}`
                : 'main or remote health check failed',
            }),
      };
      generation.lastHealth = health;
      if (health.ok) {
        this.activeHealthFailures.delete(generation.id);
      }
      if (publicAliasFailure) {
        void this.monitorCloudflareTunnel();
      }
      if (health.ok && generation.status === 'starting') {
        generation.status = 'ready';
      }
      this.persistState();
      if (
        !health.ok &&
        !publicAliasFailure &&
        this.state.activeGenerationId === generation.id &&
        generation.status !== 'starting' &&
        recoveryMode !== 'none'
      ) {
        if (recoveryMode === 'immediate') {
          void this.recoverActiveGeneration(
            generation,
            `fresh route health failed: ${health.error || 'main or remote health check failed'}`
          );
        } else {
          void this.recoverActiveGenerationAfterHealthFailure(generation, health);
        }
      }
      return health;
    })();

    this.generationHealthChecks.set(healthCheckKey, probe);
    try {
      return await probe;
    } finally {
      if (this.generationHealthChecks.get(healthCheckKey) === probe) {
        this.generationHealthChecks.delete(healthCheckKey);
      }
    }
  }

  private async waitForGenerationReady(id: string, timeoutMs: number): Promise<RuntimeGeneration> {
    const deadline = now() + timeoutMs;
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }
    while (now() < deadline) {
      const health = await this.checkGenerationHealth(generation);
      if (health.ok) {
        return generation;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    generation.status = 'failed';
    generation.stoppedAt = now();
    generation.lastError = 'Generation did not become healthy before timeout';
    const child = this.children.get(id);
    await terminateProcessTree(child?.pid || generation.pid);
    this.children.delete(id);
    this.persistState();
    throw new Error(generation.lastError);
  }

  private failGeneration(id: string, error: unknown): RuntimeGeneration | null {
    const generation = this.state.generations[id];
    if (!generation) {
      return null;
    }
    generation.status = 'failed';
    generation.stoppedAt = now();
    generation.lastError = error instanceof Error ? error.message : String(error);
    const child = this.children.get(id);
    void terminateProcessTree(child?.pid || generation.pid);
    if (this.state.activeGenerationId === id) {
      this.activateFallbackGeneration(id, `active generation ${id} failed`);
    }
    for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
      if (generationId === id) {
        delete this.state.sessionPins[key];
      }
    }
    this.persistState();
    return generation;
  }

  private clearRoutingPinsForGeneration(generationId: string, keys?: string[]): number {
    let cleared = 0;
    const candidates = keys?.length
      ? keys
      : Object.keys(this.state.sessionPins).filter(
          key => this.state.sessionPins[key] === generationId
        );
    for (const key of candidates) {
      if (this.state.sessionPins[key] === generationId) {
        delete this.state.sessionPins[key];
        cleared += 1;
      }
    }
    return cleared;
  }

  private hasRoutingPinsForGeneration(generationId: string): boolean {
    return Object.values(this.state.sessionPins).some(
      pinnedGenerationId => pinnedGenerationId === generationId
    );
  }

  /**
   * Remove pins that target this generation but no longer correspond to live sessions
   * reported by the generation itself (via its drain-status activeSessionIds).
   * Always drops desktop/terminal/remote webrtc pins for non-active generations
   * (policy: those must target the current active generation for up-to-date code
   * and to allow old processes to be reaped once their remote sessions finish).
   */
  private prunePinsTargetingGeneration(
    generationId: string,
    activeSessionIds: string[] = []
  ): number {
    const activeSet = new Set(activeSessionIds);
    let cleared = 0;
    for (const [key, gid] of Object.entries(this.state.sessionPins)) {
      if (gid !== generationId) continue;
      let shouldClear = false;
      if (isDesktopRemotePinKey(key)) {
        // Desktop remote (rdw- webrtc, terminal webrtc, remote-desktop session)
        // must always target the active generation. Drop any that point elsewhere
        // so the old generation is no longer "targeted" and can be stopped once
        // its sessions finish.
        shouldClear = true;
      } else {
        // For regular session pins, clear if the session id is no longer listed
        // as active by the generation that the pin points to. This is the key
        // to stopping old processes "once any sessions targeting that process finish".
        // If the generation reports no active session ids at all, every regular
        // pin targeting it is stale.
        const correspondsToActive = activeSessionIds.some(sid => {
          if (key.includes(sid)) return true;
          try {
            return buildRuntimeGenerationPinKeys(sid).includes(key);
          } catch {
            return false;
          }
        });
        if (!correspondsToActive) {
          shouldClear = true;
        }
      }
      if (shouldClear) {
        delete this.state.sessionPins[key];
        cleared += 1;
      }
    }
    if (cleared > 0) {
      console.log(
        `[DeploySupervisor] Pruned ${cleared} stale pin(s) targeting generation ${generationId} (sessions finished or desktop-remote policy)`
      );
    }
    return cleared;
  }

  private async pinActiveDrainSessionsToGeneration(generation: RuntimeGeneration): Promise<number> {
    const drainStatus = await this.getDrainStatus(generation);
    const activeSessionIds = Array.isArray(drainStatus?.activeSessionIds)
      ? drainStatus.activeSessionIds
      : [];
    let pinned = 0;
    for (const sessionId of activeSessionIds) {
      for (const key of buildRuntimeGenerationPinKeys(sessionId)) {
        if (isDesktopRemotePinKey(key)) {
          // Desktop/terminal remote views must target the active generation only.
          // Do not (re)pin them to a draining generation.
          continue;
        }
        if (this.state.sessionPins[key] !== generation.id) {
          this.state.sessionPins[key] = generation.id;
          pinned += 1;
        }
      }
    }
    if (pinned > 0) {
      console.log(
        `[DeploySupervisor] Pinned ${pinned} active routing keys to draining generation ${generation.id}`
      );
    }
    return pinned;
  }

  private async refreshRoutingPinsFromDrainingGenerations(): Promise<number> {
    let pinned = 0;
    for (const generation of Object.values(this.state.generations)) {
      if (generation.status !== 'draining' || !this.isGenerationRoutable(generation)) {
        continue;
      }
      try {
        pinned += await this.pinActiveDrainSessionsToGeneration(generation);
      } catch (error) {
        console.warn(
          `[DeploySupervisor] Failed to refresh routing pins for draining generation ${generation.id}:`,
          error
        );
      }
    }
    if (pinned > 0) {
      this.persistState();
    }
    return pinned;
  }

  private async promoteGeneration(id: string): Promise<void> {
    const next = this.state.generations[id];
    if (!next) {
      throw new Error(`Generation not found: ${id}`);
    }
    const previous = this.getActiveGeneration();
    let carriedRemoteSessionIds: string[] = [];
    if (previous && previous.id !== id && previous.status !== 'stopped') {
      const carriedRemoteSessions = await this.exportRemoteSessionsFromGeneration(previous);
      carriedRemoteSessionIds = carriedRemoteSessions
        .map(session =>
          typeof session?.sessionId === 'string' && session.sessionId.trim().length > 0
            ? session.sessionId.trim()
            : null
        )
        .filter((sessionId): sessionId is string => Boolean(sessionId));
      if (carriedRemoteSessions.length > 0) {
        await this.importRemoteSessionsToGeneration(next, carriedRemoteSessions);
        console.log(
          `[DeploySupervisor] Carried ${carriedRemoteSessions.length} remote session(s) from ${previous.id} to ${next.id}.`
        );
      }
      await this.pinActiveDrainSessionsToGeneration(previous);
      previous.status = 'draining';
      previous.drainingSince = now();
      // Desktop remote views (webrtcSessionId:rdw-*, remote-desktop, etc.) are special for
      // graceful deploys: live viewer sessions (the pinned rdw-* the user has open) must
      // continue on the gen whose capture/webrtc host is actually working, without breakage
      // during/after deploy. We only clear desktop-remote pins from the draining previous
      // *after* the new active has explicitly reported desktopCaptureReady (via the new
      // /report-desktop-ready control, or when its first desktop webrtc host succeeds
      // without error). Until then, live pinned sessions stay on the previous gen (which
      // keeps it from being reaped), and new desktop-remote opens will still prefer the
      // pinned/old gen if a matching pin exists. This is the core of building the "no
      // breakage for live remote desktop during deploy" into the supervisor/app logic itself.
      let cleared = 0;
      const newReady = !!next.desktopCaptureReady;
      for (const key of Object.keys(this.state.sessionPins)) {
        if (isDesktopRemotePinKey(key) && this.state.sessionPins[key] === previous.id) {
          if (newReady) {
            delete this.state.sessionPins[key];
            cleared += 1;
          }
          // else: leave the pin on previous so the live viewer tab keeps its working host
        }
      }
      if (cleared > 0) {
        console.log(
          `[DeploySupervisor] Cleared ${cleared} desktop/terminal remote pin(s) from previous generation ${previous.id} (new gen is desktopCaptureReady).`
        );
      } else if (
        Object.keys(this.state.sessionPins).some(
          k => isDesktopRemotePinKey(k) && this.state.sessionPins[k] === previous.id
        )
      ) {
        console.log(
          `[DeploySupervisor] Keeping desktop-remote pins on previous generation ${previous.id} until new active ${id} reports desktopCaptureReady.`
        );
      }
    }
    next.status = 'ready';
    next.promotedAt = now();
    const previousIdForTracking = this.state.activeGenerationId;
    this.state.activeGenerationId = id;
    if (previousIdForTracking && previousIdForTracking !== id) {
      this.previousActiveGenerationId = previousIdForTracking;
      this.lastPromoteTimestamp = now();
    }
    this.persistState();

    if (previous && previous.id !== id && carriedRemoteSessionIds.length > 0) {
      await this.pruneMigratedRemoteSessionsOnGeneration(previous, carriedRemoteSessionIds);
      console.log(
        `[DeploySupervisor] Pruned ${carriedRemoteSessionIds.length} migrated remote session(s) from previous generation ${previous.id}.`
      );
      await this.reapDrainedGenerations();
    }

    // With AGLIT_USER_DATA_PATH forced to the supervisor's root in every child generation env,
    // PathManager.getUserDataPath() (and thus FileStorageManager) in all generations resolves to
    // the *exact same* userDataRoot as the supervisor. Consequently, the 'security/remoteAccess'
    // store (where RemoteSessionService persists StoredSessions, including the server-side ECDH
    // private key material for each remote E2E session) is the *same physical .json file* for the
    // supervisor and every generation under it.
    //
    // When a new generation starts (during promote), its RemoteSessionService will call
    // ensureInitialized() → load the persisted state from that shared file, and the existing
    // load-time logic will pre-populate the in-memory encryptionKeyCache for active sessions
    // that have the material (by deriving from client pub + server priv).
    //
    // Therefore, the new gen "inherits" the keys for all existing remote sessions simply by
    // reading the common file store on startup. No explicit "migrate keys at promote" step is
    // needed for the remote E2E material.
    //
    // The supervisor's carry-over responsibilities for remote sessions are then:
    // - Ensure the new gen is up, healthy on remoteOk, and has loaded its (shared) service.
    // - Update routing pins (via the existing pinActiveDrain + selectGeneration logic, which now
    //   also captures remote session identifiers thanks to cookie/header extraction and drain-status
    //   reporting remote sessions) so that requests for those sessions are proxied to the new gen's
    //   remotePort.
    // - Keep the previous gen alive (isRecentlyDemoted + isNewActiveStableForReap based on recent
    //   remoteOk health from the new active) until the switch is stable and pins have moved.
    // - Once pins no longer target the old gen and its drain-status shows no remaining activity,
    //   reap the old process.
    //
    // This gives the desired zero-outage remote access during deploys: key material lives in the
    // shared file store across processes; the new gen reads it on startup; routing switches at
    // promote; old gen drains and stops cleanly when no longer needed.
  }

  /** Called by a gen (via control POST /report-desktop-ready or internally when its first
   * remote-desktop webrtc host starts successfully without error) to signal that its desktop
   * capture/webrtc host stack is working. This gates desktop-remote pin migration and reaping
   * so live remote desktop viewers only move to a new gen after it is proven ready.
   * This is the key piece for building graceful deploys into the supervisor/app logic.
   */
  markDesktopCaptureReady(generationId: string): void {
    const g = this.state.generations[generationId];
    if (g) {
      g.desktopCaptureReady = true;
      this.persistState();
      console.log(
        `[DeploySupervisor] Desktop capture/webrtc host reported ready for gen ${generationId}`
      );
    }
  }

  private async promoteGenerationWithRollback(id: string): Promise<void> {
    const previousId = this.state.activeGenerationId;
    await this.verifyCandidateGenerationRouting(id, CANDIDATE_VERIFY_TIMEOUT_MS);
    await this.promoteGeneration(id);
    try {
      await this.verifyActiveGenerationRouting(id, ROUTED_VERIFY_TIMEOUT_MS);
    } catch (error) {
      const previous = previousId ? this.state.generations[previousId] : null;
      if (previous && previous.status !== 'stopped' && previous.status !== 'failed') {
        try {
          const previousHealth = await this.checkGenerationHealth(previous, {
            includePublicAlias: false,
          });
          if (previousHealth.ok) {
            await this.promoteGeneration(previous.id);
          } else if (this.state.activeGenerationId === id) {
            previous.status = 'ready';
            previous.drainingSince = undefined;
            this.state.activeGenerationId = previous.id;
            this.persistState();
          }
        } catch (rollbackError) {
          console.warn(
            '[DeploySupervisor] Failed to rollback to previous generation:',
            rollbackError
          );
          if (this.state.activeGenerationId === id) {
            previous.status = 'ready';
            previous.drainingSince = undefined;
            this.state.activeGenerationId = previous.id;
            this.persistState();
          }
        }
      }
      const failed = this.state.generations[id];
      if (failed) {
        this.failGeneration(
          id,
          error instanceof Error ? error : new Error(`Routed verification failed: ${String(error)}`)
        );
      }
      throw error;
    }
  }

  private async verifyCandidateGenerationRouting(id: string, timeoutMs: number): Promise<void> {
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }

    const deadline = now() + timeoutMs;
    let lastError = 'unknown';
    while (now() < deadline) {
      const health = await this.checkGenerationHealth(generation);
      if (!health.ok) {
        lastError = health.error || 'candidate health failed';
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      const authUrl =
        `http://127.0.0.1:${generation.remotePort}/remote-access/api/auth` +
        '?workspaceId=probe&deviceId=probe-device&mode=chat&agentId=root-agent';
      const authStatus = await fetchStatus(authUrl, 5000);
      // Accept 400 (encryption key required) in addition to 401/403: the device-remote-auth
      // handler is alive and processing the probe request (new auth code returns 400 when
      // no encryptionPublicKey is supplied in the body/query for the device auth path).
      // This keeps supervisor readiness / gen health probes working after the 2FA-before-key
      // changes.
      if (authStatus === 200 || authStatus === 401 || authStatus === 403 || authStatus === 400) {
        return;
      }

      lastError = `candidate auth probe returned ${authStatus ?? 'no response'}`;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(`Generation ${id} did not pass candidate verification: ${lastError}`);
  }

  private async verifyActiveGenerationRouting(id: string, timeoutMs: number): Promise<void> {
    const deadline = now() + timeoutMs;
    let lastError = 'unknown';
    const publicAliasUrl = getPublicAliasHealthUrl();
    while (now() < deadline) {
      const active = this.getActiveGeneration();
      if (active?.id !== id) {
        lastError = `active generation is ${active?.id ?? 'none'}, expected ${id}`;
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      const healthOk = await fetchOk(`http://127.0.0.1:${this.stableRemotePort}/health`);
      if (!healthOk) {
        lastError = 'stable supervisor health failed';
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      const authUrl =
        `http://127.0.0.1:${this.stableRemotePort}/remote-access/api/auth` +
        '?workspaceId=probe&deviceId=probe-device&mode=chat&agentId=root-agent';
      const authStatus = await fetchStatus(authUrl, 5000);
      // Accept 400 (encryption key required) in addition to 401/403: the device-remote-auth
      // handler is alive and processing the probe request (new auth code returns 400 when
      // no encryptionPublicKey is supplied in the body/query for the device auth path).
      // This keeps supervisor readiness / gen health probes working after the 2FA-before-key
      // changes.
      if (authStatus === 200 || authStatus === 401 || authStatus === 403 || authStatus === 400) {
        if (!publicAliasUrl) {
          return;
        }
        const publicAliasStatus = await fetchStatus(publicAliasUrl, 5000);
        if (publicAliasStatus === 200) {
          return;
        }
        console.warn(
          `[DeploySupervisor] Stable local route for ${id} is healthy while public alias returned ${publicAliasStatus ?? 'no response'}; keeping generation active and repairing tunnel asynchronously.`
        );
        void this.ensureCloudflareTunnel(
          `public alias health returned ${publicAliasStatus ?? 'no response'} after promotion`
        );
        return;
      }

      lastError = `stable auth probe returned ${authStatus ?? 'no response'}`;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(`Generation ${id} did not pass stable routed verification: ${lastError}`);
  }

  private async monitorCloudflareTunnel(): Promise<void> {
    if (this.isClosing || this.options.startTunnel === false) {
      return;
    }
    const publicAliasUrl = getPublicAliasHealthUrl();
    const publicAliasStatus = publicAliasUrl
      ? await fetchStatus(publicAliasUrl, CLOUDFLARE_TUNNEL_PUBLIC_HEALTH_TIMEOUT_MS)
      : null;
    const processAlive = this.tunnelProcess?.pid ? isPidAlive(this.tunnelProcess.pid) : false;
    if (!processAlive && publicAliasUrl && publicAliasStatus === 200) {
      this.cloudflarePublicAliasFailures = null;
      return;
    }
    if (processAlive && (!publicAliasUrl || publicAliasStatus === 200)) {
      this.cloudflarePublicAliasFailures = null;
      return;
    }

    if (processAlive) {
      const currentTime = now();
      const previous = this.cloudflarePublicAliasFailures;
      const next =
        previous && currentTime - previous.firstAt <= CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_WINDOW_MS
          ? { count: previous.count + 1, firstAt: previous.firstAt, lastAt: currentTime }
          : { count: 1, firstAt: currentTime, lastAt: currentTime };
      this.cloudflarePublicAliasFailures = next;
      if (next.count < CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_RESTART_THRESHOLD) {
        console.warn(
          `[DeploySupervisor] Keeping live Cloudflare connector during transient public alias failure ${next.count}/${CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_RESTART_THRESHOLD}: ${publicAliasStatus ?? 'no response'}`
        );
        return;
      }
      this.cloudflarePublicAliasFailures = null;
    }

    const reason = !processAlive
      ? 'connector process missing'
      : `public alias health returned ${publicAliasStatus ?? 'no response'} repeatedly`;
    await this.ensureCloudflareTunnel(reason);
  }

  private async ensureCloudflareTunnel(reason: string): Promise<void> {
    if (this.tunnelStartupPromise) {
      return this.tunnelStartupPromise;
    }
    const publicAliasUrl = getPublicAliasHealthUrl();
    if (!this.tunnelProcess?.pid && publicAliasUrl) {
      const publicAliasStatus = await fetchStatus(
        publicAliasUrl,
        CLOUDFLARE_TUNNEL_PUBLIC_HEALTH_TIMEOUT_MS
      );
      if (publicAliasStatus === 200) {
        const directConnectorPids = listDirectSupervisorCloudflaredConnectorPids();
        if (directConnectorPids.length === 1) {
          this.cloudflarePublicAliasFailures = null;
          console.log(
            `[DeploySupervisor] Public alias is already healthy; preserving existing Cloudflare connector ${directConnectorPids[0]} for ${reason}`
          );
          return;
        }
        if (directConnectorPids.length > 1) {
          const keepPid = Math.max(...directConnectorPids);
          const terminated = await terminateStaleSupervisorCloudflareConnectors({ keepPid });
          this.cloudflarePublicAliasFailures = null;
          console.warn(
            `[DeploySupervisor] Public alias was healthy with ${directConnectorPids.length} supervisor Cloudflare connectors; kept ${keepPid} and terminated ${terminated} stale connector(s)`
          );
          return;
        }
      }
    }
    this.tunnelStartupPromise = this.startCloudflareTunnel(reason).finally(() => {
      this.tunnelStartupPromise = null;
    });
    return this.tunnelStartupPromise;
  }

  private async startCloudflareTunnel(reason: string): Promise<void> {
    let previousTunnelProcess: ChildProcess | null = null;
    let candidateTunnelProcess: ChildProcess | null = null;
    try {
      const provider = new TryCloudflareTunnelProvider();
      if (!provider.isSupported()) {
        return;
      }

      const deviceId = getManagedRemoteAccessDeviceId() || getFallbackDeviceId();
      const deviceName = getManagedRemoteAccessDeviceName();
      const connectorToken = await this.requestCloudflareConnectorToken(deviceId, deviceName);
      previousTunnelProcess = this.tunnelProcess;

      const tunnelProcess = provider.spawnTunnel({
        localPort: this.stableRemotePort,
        targetHost: `http://127.0.0.1:${this.stableRemotePort}`,
        metadata: {
          purpose: 'user-remote-access',
          deviceId,
          deviceName,
          cloudflareTunnelToken: connectorToken,
        },
      } as any);
      candidateTunnelProcess = tunnelProcess;
      this.tunnelProcess = tunnelProcess;
      tunnelProcess.on('exit', () => {
        if (this.tunnelProcess === tunnelProcess) {
          this.tunnelProcess = null;
        }
        if (!this.isClosing) {
          setTimeout(() => {
            void this.ensureCloudflareTunnel('connector exited');
          }, 1000).unref?.();
        }
      });
      console.log(
        `[DeploySupervisor] Started supervisor-owned Cloudflare connector for ${deviceId} (${reason})`
      );
      await this.waitForCloudflareTunnelReady(tunnelProcess);
      const terminated = await terminateStaleSupervisorCloudflareConnectors({
        keepPid: tunnelProcess.pid ?? null,
        connectorToken,
      });
      if (terminated > 0) {
        console.warn(
          `[DeploySupervisor] Terminated ${terminated} stale Cloudflare connector(s) after verifying ${tunnelProcess.pid ?? 'new connector'}`
        );
      }
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to start Cloudflare connector:', error);
      if (candidateTunnelProcess?.pid && isPidAlive(candidateTunnelProcess.pid)) {
        try {
          candidateTunnelProcess.kill('SIGTERM');
        } catch {
          // The connector may already have exited.
        }
      }
      this.tunnelProcess =
        previousTunnelProcess?.pid && isPidAlive(previousTunnelProcess.pid)
          ? previousTunnelProcess
          : null;
    }
  }

  private async waitForCloudflareTunnelReady(tunnelProcess: ChildProcess): Promise<void> {
    const publicAliasUrl = getPublicAliasHealthUrl();
    if (!publicAliasUrl) {
      return;
    }
    const deadline = now() + CLOUDFLARE_TUNNEL_STARTUP_VERIFY_TIMEOUT_MS;
    let lastStatus: number | null = null;
    while (now() < deadline) {
      if (!tunnelProcess.pid || !isPidAlive(tunnelProcess.pid)) {
        throw new Error('Cloudflare connector exited before public alias became healthy');
      }
      lastStatus = await fetchStatus(publicAliasUrl, CLOUDFLARE_TUNNEL_PUBLIC_HEALTH_TIMEOUT_MS);
      if (lastStatus === 200) {
        console.log(`[DeploySupervisor] Cloudflare connector verified at ${publicAliasUrl}`);
        return;
      }
      await sleep(CLOUDFLARE_TUNNEL_STARTUP_VERIFY_INTERVAL_MS);
    }
    throw new Error(
      `Cloudflare connector did not make public alias healthy before timeout; last status ${lastStatus ?? 'no response'}`
    );
  }

  private async requestCloudflareConnectorToken(
    deviceId: string,
    deviceName: string
  ): Promise<string> {
    const keypair = getOrGenerateSupervisorRSAKeypair();
    const timestamp = Date.now();
    const signature = RSAOperations.signForSubdomainRegistration(
      keypair.publicKey,
      timestamp,
      keypair.privateKey
    ).signature;
    const config = getRemoteInfraConfig();
    const fetch = await getFetch();
    const response = await fetch(`${config.managementApiUrl}/subdomains/register-device`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'aglit-ai-desktop/1.0.0',
      },
      body: JSON.stringify({
        publicKey: keypair.publicKey,
        fingerprint: keypair.fingerprint,
        allowedAgents: [],
        signature,
        timestamp,
        deviceTunnel: {
          deviceId,
          deviceName,
          localPort: this.stableRemotePort,
          runtimeMode: 'production',
          isPackaged: process.env.AGLIT_IS_PACKAGED === '1',
          managedDevice: process.env.AGLIT_MANAGED_DEVICE === '1',
          runtimeInstanceId: `supervisor-${process.pid}`,
          ...(process.env.AGLIT_APP_VERSION ? { appVersion: process.env.AGLIT_APP_VERSION } : {}),
        },
        mcpServerInfo: {
          localPort: this.stableRemotePort,
          tunnelUrl: '',
          tunnelStartedAt: new Date().toISOString(),
          tunnelStatus: 'active',
        },
      }),
      signal: AbortSignal.timeout(30000),
    });
    const parsed = (await response.json().catch(() => null)) as DeviceTunnelTokenApiResponse | null;
    if (!response.ok || !parsed?.success) {
      const message =
        parsed && 'message' in parsed && parsed.message
          ? parsed.message
          : parsed && 'error' in parsed
            ? parsed.error
            : `management API returned ${response.status}`;
      throw new Error(`Cloudflare connector token request failed: ${message}`);
    }
    return parsed.connectorToken;
  }

  private getCloudflareTunnelState(): CloudflareTunnelSupervisorState {
    const pid = this.tunnelProcess?.pid ?? null;
    return {
      pid,
      processAlive: pid ? isPidAlive(pid) : false,
      startupInFlight: Boolean(this.tunnelStartupPromise),
      publicAliasUrl: getPublicAliasHealthUrl(),
    };
  }

  private isGenerationRoutable(generation: RuntimeGeneration): boolean {
    if (generation.status === 'stopped' || generation.status === 'failed') {
      return false;
    }
    if (!generation.pid || isPidAlive(generation.pid)) {
      return true;
    }

    generation.status = 'failed';
    generation.stoppedAt = now();
    generation.lastError = 'Generation process is no longer running';
    generation.lastHealth = {
      ok: false,
      mainOk: false,
      remoteOk: false,
      checkedAt: now(),
      error: generation.lastError,
    };
    if (this.state.activeGenerationId === generation.id) {
      this.activateFallbackGeneration(
        generation.id,
        `active generation ${generation.id} process disappeared`
      );
    }
    for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
      if (generationId === generation.id) {
        delete this.state.sessionPins[key];
      }
    }
    this.persistState();
    return false;
  }

  private async isPinnedGenerationHealthy(generation: RuntimeGeneration): Promise<boolean> {
    const lastHealth = generation.lastHealth;
    if (
      lastHealth &&
      isRemoteAccessHealthAvailable(lastHealth) &&
      now() - lastHealth.checkedAt <= PINNED_GENERATION_HEALTH_MAX_AGE_MS
    ) {
      return true;
    }
    try {
      const health = await this.checkGenerationHealth(generation, { includePublicAlias: false });
      return isRemoteAccessHealthAvailable(health);
    } catch (error) {
      generation.lastHealth = {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: now(),
        error: error instanceof Error ? error.message : String(error),
      };
      this.persistState();
      return false;
    }
  }

  private refreshActiveGenerationHealthInBackground(generation: RuntimeGeneration): void {
    void this.checkGenerationHealth(generation, {
      includePublicAlias: false,
      timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
      recoveryMode: 'threshold',
    }).catch(error => {
      const health: RuntimeHealth = {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: now(),
        error: error instanceof Error ? error.message : String(error),
      };
      generation.lastHealth = health;
      this.persistState();
      void this.recoverActiveGenerationAfterHealthFailure(generation, health);
    });
  }

  private async isActiveGenerationHealthyForRouting(
    generation: RuntimeGeneration
  ): Promise<boolean> {
    const lastHealth = generation.lastHealth;
    const healthAgeMs = lastHealth ? now() - lastHealth.checkedAt : Number.POSITIVE_INFINITY;
    if (lastHealth && isRemoteAccessHealthAvailable(lastHealth)) {
      if (healthAgeMs <= ACTIVE_ROUTING_HEALTH_MAX_AGE_MS) {
        return true;
      }
      if (healthAgeMs <= ACTIVE_ROUTING_STALE_HEALTH_GRACE_MS) {
        this.refreshActiveGenerationHealthInBackground(generation);
        return true;
      }
    }

    if (
      generation.status === 'ready' &&
      lastHealth &&
      healthAgeMs <= ACTIVE_ROUTING_STALE_HEALTH_GRACE_MS
    ) {
      this.refreshActiveGenerationHealthInBackground(generation);
      console.warn(
        `[DeploySupervisor] Routing to active generation ${generation.id} during transient health uncertainty: ${lastHealth.error || 'stale health'}`
      );
      return true;
    }

    try {
      const health = await this.checkGenerationHealth(generation, {
        includePublicAlias: false,
        timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
        recoveryMode: 'threshold',
      });
      if (isRemoteAccessHealthAvailable(health)) {
        return true;
      }
      if (generation.status === 'ready' && this.state.activeGenerationId === generation.id) {
        console.warn(
          `[DeploySupervisor] Routing to active generation ${generation.id} after failed routing probe; recovery remains threshold-gated: ${health.error || 'health check failed'}`
        );
        return true;
      }
      return false;
    } catch (error) {
      const health: RuntimeHealth = {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: now(),
        error: error instanceof Error ? error.message : String(error),
      };
      generation.lastHealth = health;
      this.persistState();
      void this.recoverActiveGenerationAfterHealthFailure(generation, health);
      if (generation.status === 'ready' && this.state.activeGenerationId === generation.id) {
        console.warn(
          `[DeploySupervisor] Routing to active generation ${generation.id} despite routing health probe error; recovery remains threshold-gated: ${health.error}`
        );
        return true;
      }
      return false;
    }
  }

  private async selectGeneration(req: http.IncomingMessage): Promise<RuntimeGeneration | null> {
    const keys = extractRoutingKeys(req).filter(isDurableRuntimeGenerationPinKey);
    if (keys.length > 0 && !keys.some(key => this.state.sessionPins[key])) {
      await this.refreshRoutingPinsFromDrainingGenerations();
    }

    // Desktop remote views must always use the current active generation (to get latest
    // code, fixes, etc.). Force any desktop-related keys (remote-desktop, rdw- webrtc,
    // terminal webrtc) to the active, ignoring/clearing old pins. This prevents old
    // generations from being kept alive indefinitely just for the desktop/terminal remote
    // view, which was causing multiple old processes in the tray and stale code for remote
    // auth/binding.
    for (const key of keys) {
      if (isDesktopRemotePinKey(key)) {
        const active = this.getActiveGeneration();
        if (active && this.isGenerationRoutable(active)) {
          if (this.state.sessionPins[key] !== active.id) {
            this.state.sessionPins[key] = active.id;
            this.persistState();
          }
          // Aggressively drop any other desktop-remote pins pointing at non-active
          // generations. Combined with the prune in reap, this ensures that once a
          // remote desktop/terminal/webrtc session finishes, the old generation it
          // was targeting is no longer referenced by pins and can be stopped.
          let cleanedDesktopPins = 0;
          for (const [k, gid] of Object.entries(this.state.sessionPins)) {
            if (isDesktopRemotePinKey(k) && gid !== active.id) {
              delete this.state.sessionPins[k];
              cleanedDesktopPins++;
            }
          }
          if (cleanedDesktopPins > 0) {
            this.persistState();
          }
          return active;
        }
      }
    }

    let selectedPinnedGeneration: RuntimeGeneration | null = null;
    for (const key of keys) {
      const generationId = this.state.sessionPins[key];
      const pinned = generationId ? this.state.generations[generationId] : null;
      if (pinned && this.isGenerationRoutable(pinned)) {
        if (await this.isPinnedGenerationHealthy(pinned)) {
          const selectedIsActive = selectedPinnedGeneration?.id === this.state.activeGenerationId;
          const pinnedIsDraining = pinned.status === 'draining';
          if (!selectedPinnedGeneration || (selectedIsActive && pinnedIsDraining)) {
            selectedPinnedGeneration = pinned;
          }
          continue;
        }
        const cleared = this.clearRoutingPinsForGeneration(pinned.id, keys);
        console.warn(
          `[DeploySupervisor] Cleared ${cleared} stale routing pin(s) for unhealthy generation ${pinned.id}`
        );
        this.persistState();
      }
    }
    if (selectedPinnedGeneration) {
      let changed = false;
      for (const key of keys) {
        if (this.state.sessionPins[key] !== selectedPinnedGeneration.id) {
          this.state.sessionPins[key] = selectedPinnedGeneration.id;
          changed = true;
        }
      }
      if (changed) {
        this.persistState();
      }
      return selectedPinnedGeneration;
    }

    const active = this.getActiveGeneration();
    if (active && this.isGenerationRoutable(active)) {
      if (!(await this.isActiveGenerationHealthyForRouting(active))) {
        console.warn(
          `[DeploySupervisor] Refusing to route request to unhealthy active generation ${active.id}`
        );
        return null;
      }
      for (const key of keys) {
        this.state.sessionPins[key] = active.id;
      }
      if (keys.length > 0) {
        this.persistState();
      }
      return active;
    }

    this.maybeRecoverMissingActiveGeneration('request routing');
    return null;
  }

  private async handleControlRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (method === 'GET' && url.pathname === `${CONTROL_PREFIX}/status`) {
      jsonResponse(res, 200, {
        success: true,
        supervisor: {
          ...clonePublicState(this.state),
          cloudflareTunnel: this.getCloudflareTunnelState(),
        },
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/promote`) {
      const body = await readRequestBody(req);
      const appPath =
        typeof body.appPath === 'string' && body.appPath.trim()
          ? body.appPath.trim()
          : this.appPath;
      let generation: RuntimeGeneration | null = null;
      let preparedApp: PreparedGenerationApp | null = null;
      const previousActiveRecoverySuppressionUntil = this.suppressActiveHealthRecoveryUntil;
      this.suppressActiveHealthRecoveryUntil = Math.max(
        this.suppressActiveHealthRecoveryUntil,
        now() + PROMOTION_ACTIVE_RECOVERY_SUPPRESSION_MS
      );
      try {
        const generationId =
          typeof body.generationId === 'string' && body.generationId.trim()
            ? body.generationId.trim()
            : `gen-${Date.now().toString(36)}`;
        const previousActive = this.getActiveGeneration();
        const preserveCanonicalApp = await this.generationHasActiveWork(previousActive);
        if (preserveCanonicalApp && previousActive) {
          console.warn(
            `[DeploySupervisor] Preserving canonical app bundle for active generation ${previousActive.id}; starting ${generationId} from an immutable generation app path`
          );
        }
        preparedApp = this.prepareGenerationAppPath(appPath, generationId, {
          preserveCanonicalApp,
        });
        generation = await this.spawnGeneration({
          id: generationId,
          appPath: preparedApp.appPath,
        });
        await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
        await this.promoteGenerationWithRollback(generation.id);
        preparedApp.commit();
        jsonResponse(res, 200, {
          success: true,
          generation: this.state.generations[generation.id],
        });
      } catch (error) {
        const failedGeneration = generation ? this.failGeneration(generation.id, error) : null;
        preparedApp?.rollback();
        jsonResponse(res, 500, {
          success: false,
          error: 'Generation promotion failed; active generation was preserved',
          generation: failedGeneration,
          activeGenerationId: this.state.activeGenerationId,
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.suppressActiveHealthRecoveryUntil = previousActiveRecoverySuppressionUntil;
      }
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/report-desktop-ready`) {
      const body = await readRequestBody(req);
      const generationId =
        typeof body.generationId === 'string' && body.generationId.trim()
          ? body.generationId.trim()
          : typeof body.id === 'string'
            ? body.id.trim()
            : '';
      if (generationId && this.state.generations[generationId]) {
        this.markDesktopCaptureReady(generationId);
        jsonResponse(res, 200, { success: true, generation: this.state.generations[generationId] });
      } else {
        jsonResponse(res, 404, {
          success: false,
          error: 'Generation not found or not active for desktop report',
        });
      }
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/rollback`) {
      const body = await readRequestBody(req);
      const generationId =
        typeof body.generationId === 'string' && body.generationId.trim()
          ? body.generationId.trim()
          : '';
      const generation = generationId ? this.state.generations[generationId] : null;
      if (!generation || generation.status === 'stopped' || generation.status === 'failed') {
        jsonResponse(res, 404, {
          success: false,
          error: 'Generation is not available for rollback',
        });
        return;
      }
      const health = await this.checkGenerationHealth(generation);
      if (!health.ok) {
        jsonResponse(res, 409, {
          success: false,
          error: 'Rollback generation is not healthy',
          health,
        });
        return;
      }
      await this.promoteGeneration(generation.id);
      jsonResponse(res, 200, { success: true, generation: this.state.generations[generation.id] });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/reap`) {
      const body = await readRequestBody(req);
      await this.reapDrainedGenerations(body.force === true);
      jsonResponse(res, 200, { success: true, supervisor: clonePublicState(this.state) });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/restart-supervisor`) {
      this.preserveGenerationsOnClose = true;
      jsonResponse(res, 200, { success: true, supervisor: clonePublicState(this.state) });
      setTimeout(() => {
        void this.close()
          .catch(error => {
            console.warn('[DeploySupervisor] Failed to close for supervisor restart:', error);
          })
          .finally(() => process.exit(0));
      }, 50).unref?.();
      return;
    }
    jsonResponse(res, 404, { success: false, error: 'Unknown supervisor control route' });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname === '/health' || url.pathname === '/remote-access/api/health') {
      const isPublicAliasProbe = url.searchParams.get('__aglit_public_alias_probe') === '1';
      const publicAliasUrl = isPublicAliasProbe ? null : getPublicAliasHealthUrl();
      if (!this.getActiveGeneration()) {
        this.maybeRecoverMissingActiveGeneration('health probe');
      }
      const active = this.getActiveGeneration();
      let generationHealth = active?.lastHealth ?? null;
      const requiresPublicAliasHealth =
        Boolean(publicAliasUrl) && generationHealth?.publicAliasUrl !== publicAliasUrl;
      if (
        active &&
        !isPublicAliasProbe &&
        (!generationHealth ||
          requiresPublicAliasHealth ||
          now() - generationHealth.checkedAt > SUPERVISOR_HEALTH_REFRESH_MS)
      ) {
        try {
          generationHealth = await this.checkGenerationHealth(active, { includePublicAlias: true });
        } catch (error) {
          console.warn('[DeploySupervisor] Background health refresh failed:', error);
        }
      }
      const healthy = isRemoteAccessHealthAvailable(generationHealth);
      jsonResponse(res, healthy ? 200 : 503, {
        status: healthy ? 'ok' : 'unavailable',
        server: 'deploy-supervisor',
        activeGenerationId: active?.id ?? null,
        generationHealth,
        cloudflareTunnel: this.getCloudflareTunnelState(),
        timestamp: new Date().toISOString(),
      });
      return;
    }
    if (url.pathname.startsWith(CONTROL_PREFIX)) {
      await this.handleControlRequest(req, res);
      return;
    }

    const generation = await this.selectGeneration(req);
    if (!generation) {
      jsonResponse(res, 503, {
        error: 'runtime_unavailable',
        message: 'No healthy runtime generation is available',
      });
      return;
    }
    this.proxyHttp(req, res, generation);
  }

  private proxyHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    generation: RuntimeGeneration
  ): void {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const targetPort = url.pathname.startsWith('/system/')
      ? generation.mainPort
      : generation.remotePort;
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: req.url,
        headers,
      },
      upstreamRes => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      }
    );
    let responded = false;
    let clientClosed = false;
    let proxyTimedOut = false;
    upstream.on('response', () => {
      responded = true;
    });
    upstream.setTimeout(PROXY_REQUEST_TIMEOUT_MS, () => {
      proxyTimedOut = true;
      upstream.destroy(new Error('generation proxy timed out'));
    });
    upstream.on('error', error => {
      if (!clientClosed && this.state.activeGenerationId === generation.id) {
        const message = proxyTimedOut
          ? `generation proxy timed out after ${PROXY_REQUEST_TIMEOUT_MS}ms`
          : `generation proxy failed: ${error.message}`;
        console.warn(
          `[DeploySupervisor] ${message}; preserving active generation and leaving recovery to health monitor`
        );
      }
      if (res.destroyed || res.headersSent) {
        res.destroy(error);
        return;
      }
      jsonResponse(res, responded ? 502 : 504, {
        error: 'generation_proxy_error',
        generationId: generation.id,
        message: error.message,
      });
    });
    res.on('close', () => {
      clientClosed = true;
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });
    req.pipe(upstream);
  }

  private async handleUpgrade(
    req: http.IncomingMessage,
    socket: NodeJS.ReadWriteStream & { destroy?: () => void },
    head: Buffer
  ): Promise<void> {
    const generation = await this.selectGeneration(req);
    if (!generation) {
      socket.destroy?.();
      return;
    }
    const upstream = http.request({
      host: '127.0.0.1',
      port: generation.remotePort,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: `127.0.0.1:${generation.remotePort}` },
    });
    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      socket.write(
        `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`
      );
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (Array.isArray(value)) {
          value.forEach(entry => socket.write(`${key}: ${entry}\r\n`));
        } else if (value !== undefined) {
          socket.write(`${key}: ${value}\r\n`);
        }
      }
      socket.write('\r\n');
      if (upstreamHead.length > 0) {
        socket.write(upstreamHead);
      }
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    upstream.on('error', () => socket.destroy?.());
    upstream.end();
  }

  private async getDrainStatus(generation: RuntimeGeneration): Promise<RuntimeDrainStatus | null> {
    return fetchJson<RuntimeDrainStatus>(
      `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/drain-status`
    );
  }

  /**
   * Export active remote E2E sessions (with key material) from a generation for carry-over.
   * Used at promote time so the new gen can take over live remote-access sessions.
   */
  private async exportRemoteSessionsFromGeneration(generation: RuntimeGeneration): Promise<any[]> {
    try {
      const data: any = await fetchJson(
        `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/export-active-remote-sessions`
      );
      return (data && data.sessions) || [];
    } catch (e) {
      console.warn(
        `[DeploySupervisor] export-active-remote-sessions failed for ${generation.id}:`,
        e
      );
      return [];
    }
  }

  /**
   * Send carried-over remote sessions (with keys) to a generation so it can serve them.
   */
  private async importRemoteSessionsToGeneration(
    generation: RuntimeGeneration,
    sessions: any[]
  ): Promise<void> {
    if (!sessions || sessions.length === 0) return;
    const url = `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/import-remote-sessions`;
    try {
      // Use node http for POST since other fetch helpers here are GET-oriented.
      const { request } = await import('http');
      await new Promise<void>((resolve, reject) => {
        const body = JSON.stringify({ sessions });
        const req = request(
          {
            hostname: '127.0.0.1',
            port: generation.remotePort,
            path: '/__aglit/runtime/import-remote-sessions',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            },
          },
          res => {
            if (res.statusCode && res.statusCode >= 400) {
              reject(new Error(`import status ${res.statusCode}`));
            } else {
              resolve();
            }
            res.resume();
          }
        );
        req.on('error', reject);
        req.write(body);
        req.end();
      });
    } catch (e) {
      console.warn(`[DeploySupervisor] import-remote-sessions to ${generation.id} failed:`, e);
      throw e;
    }
  }

  /**
   * Tell a (draining) generation to prune the migrated remote sessions from its local
   * active/drain view so reaping can proceed after carry-over.
   */
  private async pruneMigratedRemoteSessionsOnGeneration(
    generation: RuntimeGeneration,
    sessionIds: string[]
  ): Promise<void> {
    if (!sessionIds || sessionIds.length === 0) return;
    const url = `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/prune-migrated-remote-sessions`;
    try {
      const { request } = await import('http');
      const body = JSON.stringify({ sessionIds });
      await new Promise<void>((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port: generation.remotePort,
            path: '/__aglit/runtime/prune-migrated-remote-sessions',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            },
          },
          res => {
            resolve();
            res.resume();
          }
        );
        req.on('error', reject);
        req.write(body);
        req.end();
      });
    } catch (e) {
      console.warn(`[DeploySupervisor] prune-migrated on ${generation.id} failed:`, e);
    }
  }

  private isRecentlyDemotedGeneration(generationId: string): boolean {
    return (
      this.previousActiveGenerationId === generationId &&
      now() - this.lastPromoteTimestamp < 180_000 // keep previous for at least 3min overlap on deploys
    );
  }

  private isNewActiveStableForReap(): boolean {
    const activeId = this.state.activeGenerationId;
    if (!activeId) return false;
    const gen = this.state.generations[activeId];
    if (!gen || !gen.lastHealth) return false;
    const h = gen.lastHealth;
    const age = now() - h.checkedAt;
    // Require recent solid remote health on the new active before allowing reaping of old.
    return h.remoteOk === true && h.mainOk !== false && age <= 90_000;
  }

  private async reapDrainedGenerations(force = false): Promise<void> {
    const activeId = this.state.activeGenerationId;

    // First pass: hard cleanup of any already-stopped/failed pids.
    for (const generation of Object.values(this.state.generations)) {
      if (
        generation.id !== activeId &&
        (generation.status === 'stopped' || generation.status === 'failed')
      ) {
        const child = this.children.get(generation.id);
        const pid = child?.pid || generation.pid;
        if (pid && isPidAlive(pid)) {
          await terminateProcessTree(pid);
        }
        this.children.delete(generation.id);
      }
    }

    // Broad pass over non-active generations: prune stale pins based on what the
    // generation itself reports as still active. Then, if a generation has no
    // remaining pins *and* no live work/sessions targeting it, stop the process.
    // This is the core of "stop the old process once any sessions targeting that
    // process finish".
    for (const generation of Object.values(this.state.generations)) {
      if (generation.id === activeId) continue;
      if (generation.status === 'stopped' || generation.status === 'failed') continue;

      // Keep at least 2 processes (current active + previous) until the new active
      // has proven stable remote health (remoteOk + mainOk recent). This prevents
      // the brief outage observed on deploys when the old webrtc/remote-desktop
      // handler process is killed too early (existing webrtc connections, signaling,
      // and remote proxy would drop while the new gen ramps up).
      if (this.isRecentlyDemotedGeneration(generation.id) && !this.isNewActiveStableForReap()) {
        continue;
      }

      // Extra gate for desktop-remote: if this gen ever carried live remote desktop/webrtc
      // viewers (rdw-*, remote-desktop pins), only reap it after the *current active* has
      // desktopCaptureReady (in addition to the normal remoteOk stability). This prevents
      // killing the gen that is still serving a live viewer's pinned webrtc session + input.
      const hadDesktop =
        Object.keys(this.state.sessionPins || {}).some(
          k => isDesktopRemotePinKey(k) && this.state.sessionPins[k] === generation.id
        ) || (generation as any)._hadDesktopRemote; // legacy marker if needed
      if (
        hadDesktop &&
        !this.state.generations[this.state.activeGenerationId!]?.desktopCaptureReady
      ) {
        continue;
      }

      try {
        const drainStatus = await this.getDrainStatus(generation).catch(() => null as any);
        const activeIds: string[] = Array.isArray(drainStatus?.activeSessionIds)
          ? drainStatus.activeSessionIds
          : [];

        const pruned = this.prunePinsTargetingGeneration(generation.id, activeIds);
        if (pruned > 0) {
          this.persistState();
        }

        const stillHasPins = this.hasRoutingPinsForGeneration(generation.id);
        const activeCount = drainStatus
          ? (drainStatus.activeProviderInvocations || 0) +
            (drainStatus.activeTerminalSessions || 0) +
            (drainStatus.activeWebRtcSessions || 0)
          : 0;
        const hasLiveWorkFromDrain = activeCount > 0 || activeIds.length > 0;

        if (!stillHasPins && !hasLiveWorkFromDrain) {
          // No more sessions/pins targeting this old generation -> stop it now.
          const child = this.children.get(generation.id);
          await terminateCloudflaredDescendants(child?.pid || generation.pid);
          await terminateProcessTree(child?.pid || generation.pid);
          this.children.delete(generation.id);
          generation.status = 'stopped';
          generation.stoppedAt = now();
          console.log(
            `[DeploySupervisor] Stopped old generation ${generation.id} (no remaining sessions or pins targeting it).`
          );
          // Final pin cleanup for this gen.
          for (const [key, gid] of Object.entries(this.state.sessionPins)) {
            if (gid === generation.id) {
              delete this.state.sessionPins[key];
            }
          }
          this.persistState();
          continue;
        }
      } catch (e) {
        // best effort; will retry on next 10s tick
      }
    }

    // Original draining-specific path (kept for the explicit draining lifecycle,
    // pinActive for draining gens, TTLs, etc.). Desktop-remote pins are already
    // aggressively pruned above and in selectGeneration / promote.
    for (const generation of Object.values(this.state.generations)) {
      if (generation.id === activeId || generation.status !== 'draining') {
        continue;
      }
      const refreshedPins = await this.pinActiveDrainSessionsToGeneration(generation);
      if (refreshedPins > 0) {
        this.persistState();
      }
      if (this.hasRoutingPinsForGeneration(generation.id)) {
        continue;
      }
      const drainStatus = await this.getDrainStatus(generation);
      const drainingFor =
        now() - (generation.drainingSince ?? generation.promotedAt ?? generation.startedAt);
      if (!force && !drainStatus && drainingFor < DRAIN_MAX_TTL_MS) {
        continue;
      }
      const activeCount = drainStatus
        ? drainStatus.activeProviderInvocations +
          drainStatus.activeTerminalSessions +
          drainStatus.activeWebRtcSessions
        : 0;
      if (activeCount > 0) {
        await this.pinActiveDrainSessionsToGeneration(generation);
        if (this.hasRoutingPinsForGeneration(generation.id)) {
          continue;
        }
        // activeCount may have been from desktop/terminal remotes (which we deliberately
        // do not pin to draining gens); if no (non-desktop) pins resulted, do not keep
        // this draining gen alive -- let the timeout checks decide, so old processes
        // for desktop views get reaped.
      }
      if (!force && !drainStatus && drainingFor < DRAIN_IDLE_TTL_MS) {
        continue;
      }
      const child = this.children.get(generation.id);
      await terminateCloudflaredDescendants(child?.pid || generation.pid);
      await terminateProcessTree(child?.pid || generation.pid);
      this.children.delete(generation.id);
      generation.status = 'stopped';
      generation.stoppedAt = now();
      for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
        if (generationId === generation.id) {
          delete this.state.sessionPins[key];
        }
      }
    }
    this.persistState();
  }
}

export async function startRuntimeGenerationSupervisor(
  options: SupervisorOptions = {}
): Promise<RuntimeGenerationSupervisor> {
  const supervisor = new RuntimeGenerationSupervisor(options);
  await supervisor.start();
  return supervisor;
}
