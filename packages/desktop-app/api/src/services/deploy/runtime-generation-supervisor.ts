import { RSAOperations, derivePublicKeyFingerprint } from '@aglit-ai/crypto';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { DeviceTunnelTokenApiResponse } from '@aglit-ai/types';
import * as http from 'http';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { pipeline } from 'stream';

import { getRemoteInfraConfig } from '../../config/remote-config';
import { getFetch } from '../../utils/fetch';
import { PathManager } from '../../utils/path-manager';
import { TryCloudflareTunnelProvider } from '../remote/tunnel-providers/try-cloudflare-tunnel-provider';
import { FileStorageManager } from '../core/file-storage-manager';
import { publishLocalSdkConfigForGeneration } from '../sdk/local-sdk-generation-config';
import { isProviderProcessCommand } from '../chat/provider-process-tree-service';
import { getDesktopBuildInfo } from '../../build-info';
import {
  addManagedExtensionOriginToNativeHosts,
  createManagedChromeExtensionUpdateServer,
  ensureManagedChromeExtensionArtifacts,
  getManagedChromeExtensionPaths,
  installManagedChromeExtensionMacPolicy,
  MANAGED_CHROME_EXTENSION_UPDATE_PORT,
  type ManagedChromeExtensionMetadata,
} from './managed-chrome-extension';
import { countDrainBlockingToolExecutions } from './runtime-drain-accounting';

type GenerationStatus = 'starting' | 'ready' | 'draining' | 'stopped' | 'failed';

type RuntimeDrainStatus = {
  generationScoped?: boolean;
  activeProviderInvocations: number;
  activeTaskRuns?: number;
  activeToolExecutions?: number;
  activeWorkCount?: number;
  lastProviderActivityAt?: number;
  activeToolExecutionDetails?: Array<{
    toolExecutionId: string;
    sessionId: string;
    toolName: string | null;
    action: string | null;
    startedAt: number;
  }>;
  activeProviderSessionIds?: string[];
  activeSessionIds?: string[];
  activeWebRtcSessions?: number;
  activeWebRtcSessionIds?: string[];
};

const countRuntimeActiveWork = (status: RuntimeDrainStatus): number => {
  const reportedToolExecutions = Math.max(0, status.activeToolExecutions ?? 0);
  const normalizedToolExecutions = countDrainBlockingToolExecutions(status);
  const reportedTotal =
    status.activeWorkCount ??
    (status.activeProviderInvocations || 0) + (status.activeTaskRuns || 0) + reportedToolExecutions;
  return Math.max(0, reportedTotal - reportedToolExecutions + normalizedToolExecutions);
};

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
  /**
   * Set to true by the gen itself via /report-desktop-ready or when a desktop webrtc host
   * succeeds without error. This is informational readiness state for deploy validation.
   */
  desktopCaptureReady?: boolean;
  /** Consecutive live routing probe failures; transient helper latency must not drop streams. */
  desktopCaptureProbeFailureCount?: number;
  /** WebRTC peers reported connected by this generation's renderer host. */
  connectedWebRtcPeerSessionIds?: string[];
  /** Records that this generation owned a peer when it was demoted. */
  requiresReplacementWebRtcPeer?: boolean;
};

type RuntimeHealth = {
  ok: boolean;
  mainOk: boolean;
  remoteOk: boolean;
  mainGenerationId?: string | null;
  remoteGenerationId?: string | null;
  publicAliasOk?: boolean;
  publicAliasUrl?: string;
  publicAliasStatus?: number | null;
  publicAliasCheckedAt?: number;
  checkedAt: number;
  error?: string;
  desktopCaptureReady?: boolean;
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

const isDesktopCaptureRequest = (req: http.IncomingMessage): boolean => {
  const requestUrl = req.url || '';
  return (
    requestUrl.includes('/remote-desktop/webrtc') ||
    requestUrl.includes('/live-streams/desktop/start') ||
    requestUrl.includes('/live-streams/desktop/state')
  );
};

const isWebRtcViewerSessionCreationRequest = (req: http.IncomingMessage): boolean => {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    return false;
  }
  const pathname = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`).pathname;
  return (
    /\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/?$/.test(pathname) ||
    pathname.endsWith('/chats/remote-desktop/webrtc/connect')
  );
};

export const requiresLocalSdkAuthorization = (pathname: string): boolean =>
  pathname.startsWith('/agents/') ||
  pathname.startsWith('/tools/') ||
  pathname.startsWith('/system/') ||
  pathname.startsWith('/user/');

const isRemoteDesktopInputRequest = (req: http.IncomingMessage): boolean => {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    return false;
  }
  const pathname = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`).pathname;
  return /\/chats\/[^/]+\/remote-desktop\/webrtc\/input\/?$/.test(pathname);
};

const readLocalSdkAuthorizationToken = (): string | null => {
  try {
    const ipcDir =
      process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(PathManager.getUserDataPath(), 'ipc');
    const raw = fs.readFileSync(path.join(ipcDir, 'sdk-token.json'), 'utf8');
    const parsed = JSON.parse(raw) as { token?: string };
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    return token || null;
  } catch {
    return null;
  }
};

const hasValidLocalSdkAuthorization = (req: http.IncomingMessage): boolean => {
  const providedHeader = req.headers[SDK_HTTP_AUTH_HEADER];
  const provided = Array.isArray(providedHeader)
    ? (providedHeader[0] || '').trim()
    : typeof providedHeader === 'string'
      ? providedHeader.trim()
      : '';
  const expected = readLocalSdkAuthorizationToken();
  if (!provided || !expected) {
    return false;
  }
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return (
    providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer)
  );
};

type SupervisorState = {
  activeGenerationId: string | null;
  generations: Record<string, RuntimeGeneration>;
  sessionPins: Record<string, string>;
  updatedAt: number;
  /** Monotonic within one supervisor ownership epoch; stale queued snapshots are ignored. */
  revision: number;
};

export type SupervisorOptions = {
  host?: string;
  stableRemotePort?: number;
  firstGenerationMainPort?: number;
  firstGenerationRemotePort?: number;
  appPath?: string;
  autostartGeneration?: boolean;
  startTunnel?: boolean;
  standby?: boolean;
  managedChromeExtension?: boolean;
  managedChromeExtensionSourceDirectory?: string;
  managedChromeExtensionUpdatePort?: number;
  managedChromeExtensionPolicyPath?: string;
  persistentPublisherLifecycle?: {
    reconcile(release: { appPath: string; fingerprint: string }): Promise<unknown>;
    orchestrate?(request: {
      agentId: string;
      deviceId: string;
      displayId?: number | null;
      streamId: string;
      streamType: 'desktop' | 'app' | 'browser';
      sessionId: string;
      workspaceId: string;
      appId?: string;
      appName?: string;
      windowId?: string;
      windowTitle?: string;
      viewerSessionId?: string;
      forceRestart?: boolean;
    }): Promise<void>;
    close(): Promise<void>;
    suspend?(): Promise<void>;
    resume?(): Promise<void>;
    getStatus(): { fingerprint: string; pid?: number; alive: boolean; ready?: boolean } | null;
  };
};

type PreparedGenerationApp = {
  appPath: string;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
};

type PromotionOutcome = {
  requestedGenerationId: string;
  activeGenerationId: string | null;
  activeGeneration?: RuntimeGeneration;
  requestedGeneration?: RuntimeGeneration;
};

type PrepareGenerationAppPathOptions = {
  preserveCanonicalApp?: boolean;
};

export type ActiveShortProxyRequestRecord = {
  id: string;
  generationId: string;
  method: string;
  pathname: string;
  startedAt: number;
};

const CONTROL_PREFIX = '/__aglit/deploy';
const SDK_HTTP_AUTH_HEADER = 'x-aglit-sdk-authorization';
const DEFAULT_MAIN_PORT = 49217;
const DEFAULT_REMOTE_PORT = 49218;
const GENERATION_PORT_STRIDE = 20;
const HEALTH_TIMEOUT_MS = 15_000;
const SUPERVISOR_HEALTH_REFRESH_MS = 2_000;
const ACTIVE_ROUTING_HEALTH_MAX_AGE_MS = 2_000;
const ACTIVE_ROUTING_STALE_HEALTH_GRACE_MS = 60_000;
const ROUTING_HEALTH_TIMEOUT_MS = 2_500;
const PROXY_REQUEST_TIMEOUT_MS = 30_000;
const STALE_SHORT_PROXY_ADMISSION_MS = PROXY_REQUEST_TIMEOUT_MS + 5_000;
const REMOTE_BOOTSTRAP_PROXY_TIMEOUT_MS = 5_000;
const configuredMaxInFlightShortProxyRequests = Number.parseInt(
  process.env.AGLIT_MAX_IN_FLIGHT_SHORT_PROXY_REQUESTS || '',
  10
);
const MAX_IN_FLIGHT_SHORT_PROXY_REQUESTS =
  Number.isFinite(configuredMaxInFlightShortProxyRequests) &&
  configuredMaxInFlightShortProxyRequests > 0
    ? configuredMaxInFlightShortProxyRequests
    : 64;
const configuredPromoteTimeoutMs = Number.parseInt(
  process.env.AGLIT_DEPLOY_PROMOTE_TIMEOUT_MS || '',
  10
);
// Managed macOS guests can legitimately need more than three minutes to create Electron's first
// window while capture, Chrome, and task providers remain live. A short fixed deadline kills a
// healthy candidate and reports a false rollback. Keep the old generation serving while allowing
// the isolated candidate enough time to prove health; operators may raise this further, but may
// not lower it below the historical safety floor.
const PROMOTE_TIMEOUT_MS =
  Number.isFinite(configuredPromoteTimeoutMs) && configuredPromoteTimeoutMs >= 180_000
    ? configuredPromoteTimeoutMs
    : 600_000;
const CANDIDATE_VERIFY_TIMEOUT_MS = 120_000;
const ROUTED_VERIFY_TIMEOUT_MS = 120_000;
const PUBLIC_CANARY_VERIFY_TIMEOUT_MS = 120_000;
const configuredMcpCanaryVerifyTimeoutMs = Number.parseInt(
  process.env.AGLIT_DEPLOY_MCP_CANARY_VERIFY_TIMEOUT_MS || '',
  10
);
// MCP runs from the packaged Node runtime and must cold-load its bundled schemas before it can
// answer initialize. During a managed promotion, APFS cloning, signing, and Spotlight can make
// even tiny reads take tens of seconds while the old generation remains healthy. Keep the strict
// readiness gate, but give cold initialization the same realistic window as the other candidate
// probes instead of killing a healthy MCP at the historical 30-second boundary.
const MCP_CANARY_VERIFY_TIMEOUT_MS =
  Number.isFinite(configuredMcpCanaryVerifyTimeoutMs) &&
  configuredMcpCanaryVerifyTimeoutMs >= 30_000
    ? configuredMcpCanaryVerifyTimeoutMs
    : 120_000;
const DESKTOP_CAPTURE_READY_VERIFY_TIMEOUT_MS = 60_000;
// Keep the immediately retired generation alive long enough to recover from failures that only
// surface after the candidate has passed promotion health checks (for example, a late Electron
// exit or a tool/runtime handoff failure). Fifteen seconds was shorter than the audited failure
// journey itself and could leave the supervisor with no live fallback.
const GENERATION_SWAP_GRACE_MS = 60_000;
const PROVIDER_IDLE_HANDOFF_GRACE_MS = 15_000;
// A generation whose drain endpoint has disappeared cannot be retained forever: doing so leaves
// a complete Electron/runtime tree resident after every rollout. Preserve uncertainty long enough
// for transient startup and tunnel pressure to clear, then fall back to process ownership. The
// provider-process scan below remains authoritative and still prevents terminating live work.
const UNREADABLE_DRAIN_OWNERSHIP_GRACE_MS = 2 * 60_000;
const STALE_STARTING_GENERATION_REAP_MS = 2 * 60_000;
const ORPHAN_GENERATION_PROFILE_MIN_AGE_MS = 30 * 60_000;
const ORPHAN_GENERATION_PROFILE_CLEANUP_LIMIT = 64;
const RECENTLY_DEMOTED_GENERATION_MIN_OVERLAP_MS = 15 * 60_000;
const ACTIVE_GENERATION_RESTART_LIMIT = 3;

async function prewarmRuntimeBundleForRecovery(appPath: string): Promise<void> {
  const startedAt = now();
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const executablePath = resolveAppExecutable(appPath);
  const runtimeRoot = resolveRuntimeRootForAppPath(appPath);
  const resourcesRoot = appPath.endsWith('.app')
    ? path.join(appPath, 'Contents', 'Resources')
    : path.join(path.dirname(executablePath), 'resources');
  const runtimeNodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const candidatePaths = [
    executablePath,
    path.join(resourcesRoot, 'app.asar'),
    path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'electron', 'main.js'),
    path.join(runtimeRoot, 'dist-electron', 'runtime', runtimeNodeName),
    path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
    path.join(
      runtimeRoot,
      'dist-electron',
      'desktop-app',
      'standalone',
      'mcp-stdio-server.bundle.js'
    ),
    ...(process.platform === 'darwin'
      ? [
          path.join(
            appPath,
            'Contents',
            'Frameworks',
            'Electron Framework.framework',
            'Versions',
            'A',
            'Electron Framework'
          ),
        ]
      : []),
  ];
  let warmedBytes = 0;
  let warmedFiles = 0;

  for (const filePath of new Set(candidatePaths.map(candidate => path.resolve(candidate)))) {
    let handle: fs.promises.FileHandle | null = null;
    try {
      handle = await fs.promises.open(filePath, 'r');
      while (true) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) {
          break;
        }
        warmedBytes += bytesRead;
      }
      warmedFiles += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw error;
      }
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  if (warmedFiles === 0) {
    throw new Error(`Recovery bundle has no readable runtime files: ${appPath}`);
  }
  console.warn(
    `[DeploySupervisor] Prewarmed ${warmedFiles} recovery runtime files (${warmedBytes} bytes) in ${now() - startedAt}ms`
  );
}
const ACTIVE_GENERATION_RESTART_WINDOW_MS = 5 * 60_000;
const MISSING_ACTIVE_RECOVERY_RETRY_MS = 15_000;
const PINNED_GENERATION_HEALTH_MAX_AGE_MS = 10_000;
const ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD = 3;
const ACTIVE_GENERATION_REMOTE_ONLY_HEALTH_FAILURE_RECOVERY_THRESHOLD = 6;
const ACTIVE_GENERATION_HEALTH_FAILURE_WINDOW_MS = 5 * 60_000;
// A burst of timed-out localhost probes can be caused by temporary CPU pressure. Counting
// calls alone lets concurrent web requests exhaust the threshold in milliseconds and spawn a
// replacement that makes the pressure worse. Require the failures to persist across time too.
// A live Electron generation can miss several localhost probes while a managed bundle is
// being unpacked, signed, or indexed. Child exit handling already recovers real crashes
// immediately; health-only replacement should wait long enough to avoid multiplying that load.
const ACTIVE_GENERATION_HEALTH_FAILURE_MIN_SPAN_MS = 90_000;
const ACTIVE_GENERATION_REMOTE_ONLY_HEALTH_FAILURE_MIN_SPAN_MS = 120_000;
const PROMOTION_ACTIVE_RECOVERY_SUPPRESSION_MS =
  PROMOTE_TIMEOUT_MS +
  CANDIDATE_VERIFY_TIMEOUT_MS +
  PUBLIC_CANARY_VERIFY_TIMEOUT_MS +
  ROUTED_VERIFY_TIMEOUT_MS +
  30_000;
const DESKTOP_CAPTURE_READY_GATE_TIMEOUT_ENV = 'AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS';

export const isLongLivedRemoteProxyRequest = (
  requestUrl: string,
  acceptHeader?: string | string[]
): boolean => {
  const acceptedTypes = Array.isArray(acceptHeader) ? acceptHeader.join(',') : acceptHeader;
  if (acceptedTypes?.toLowerCase().includes('text/event-stream')) {
    return true;
  }
  if (!requestUrl) {
    return false;
  }
  try {
    const url = new URL(requestUrl, 'http://127.0.0.1');
    return (
      url.pathname.endsWith('/events/stream') ||
      url.pathname.endsWith('/chats/active') ||
      url.pathname.endsWith('/chats/stream')
    );
  } catch {
    return (
      requestUrl.includes('/events/stream') ||
      requestUrl.includes('/chats/active') ||
      requestUrl.includes('/chats/stream')
    );
  }
};

/**
 * Generation pins protect process-local, in-flight state during a managed handoff. They must not
 * route shared, durable reads back to a retired process merely because the URL contains a chat or
 * session id. Doing that lets a page containing many historical chats concentrate all hydration
 * and media traffic on an old generation and starve the promoted runtime.
 *
 * Keep this list explicit: every entry below is backed by shared on-disk state and is safe to
 * serve from the active generation. All unlisted session-scoped routes remain deny-by-default and
 * continue honoring their generation pin.
 */
export const shouldHonorGenerationPinForRequest = (
  methodValue: string | undefined,
  requestUrl: string
): boolean => {
  const method = (methodValue || 'GET').toUpperCase();
  let pathname: string;
  try {
    pathname = new URL(requestUrl || '/', 'http://127.0.0.1').pathname;
  } catch {
    return true;
  }
  const apiPath = pathname.replace(/^\/remote-access\/api(?=\/|$)/, '');
  if (apiPath.startsWith('/session-assets/')) {
    return false;
  }
  if (method === 'GET' && /^\/chats\/[^/]+$/.test(apiPath)) {
    return false;
  }
  if (
    method === 'POST' &&
    (/^\/chats\/[^/]+\/voice-mode$/.test(apiPath) ||
      /^\/chats\/[^/]+\/proactive-example-phrases$/.test(apiPath))
  ) {
    return false;
  }
  return true;
};

export const hasShortProxyCapacityForGeneration = (
  activeRequests: Iterable<Pick<ActiveShortProxyRequestRecord, 'generationId'>>,
  generationId: string,
  maxInFlight = MAX_IN_FLIGHT_SHORT_PROXY_REQUESTS
): boolean => {
  let generationRequestCount = 0;
  for (const request of activeRequests) {
    if (request.generationId !== generationId) {
      continue;
    }
    generationRequestCount += 1;
    if (generationRequestCount >= maxInFlight) {
      return false;
    }
  }
  return true;
};

const isRemoteBootstrapProxyRequest = (req: http.IncomingMessage): boolean => {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
    return false;
  }
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    return url.pathname === '/remote-access/api/auth' || url.pathname === '/api/auth';
  } catch {
    return false;
  }
};

const isIdempotentRemoteBootstrapProxyRequest = (req: http.IncomingMessage): boolean => {
  const method = (req.method || 'GET').toUpperCase();
  return (method === 'GET' || method === 'HEAD') && isRemoteBootstrapProxyRequest(req);
};
const TERMINAL_GENERATION_RETENTION = 0;
const CLOUDFLARE_TUNNEL_MONITOR_INTERVAL_MS = 10_000;
const CLOUDFLARE_TUNNEL_PUBLIC_HEALTH_TIMEOUT_MS = 2_500;
// cloudflared reconnects its own edge sessions. Replacing a live connector after three short
// alias-probe misses causes stream churn whenever the VM is CPU pressured. Require a sustained
// 90-second failure before treating a still-live connector as wedged; a dead process is still
// replaced immediately.
const CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_RESTART_THRESHOLD = 9;
const CLOUDFLARE_TUNNEL_PUBLIC_FAILURE_WINDOW_MS = 2 * 60_000;
const CLOUDFLARE_TUNNEL_STARTUP_VERIFY_TIMEOUT_MS = 45_000;
const CLOUDFLARE_TUNNEL_STARTUP_VERIFY_INTERVAL_MS = 1_000;
const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const MAC_APP_BUNDLE_SUFFIX = '.app';

const normalizeManagedAppPath = (appPath: string): string => {
  const resolvedAppPath = path.resolve(appPath);
  const stagedMarker = `${path.sep}.aglit-deploys${path.sep}`;
  if (resolvedAppPath.includes(stagedMarker) && resolvedAppPath.endsWith(MAC_APP_BUNDLE_SUFFIX)) {
    return path.join(path.sep, 'Applications', path.basename(resolvedAppPath));
  }
  return appPath;
};

const readPositiveIntEnv = (name: string, defaultValue: number): number => {
  const raw = process.env[name];
  if (typeof raw !== 'string') {
    return defaultValue;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
};

const resolveDeployRootForAppPath = (appPath: string): string => {
  const resolvedAppPath = path.resolve(appPath);
  const stagedMarker = `${path.sep}.aglit-deploys${path.sep}`;
  const stagedIndex = resolvedAppPath.indexOf(stagedMarker);
  if (stagedIndex >= 0) {
    return path.join(resolvedAppPath.slice(0, stagedIndex), '.aglit-deploys');
  }
  return path.join(path.dirname(resolvedAppPath), '.aglit-deploys');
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

const isExpectedProxyDisconnectError = (error: unknown): boolean => {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  return (
    code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    code === 'ERR_STREAM_WRITE_AFTER_END' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE'
  );
};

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

export const selectAvailableRuntimeGenerationPortPair = (options: {
  baseMainPort: number;
  baseRemotePort: number;
  usedPorts: ReadonlySet<number>;
  isPortOccupied: (port: number) => boolean;
  maxPairs?: number;
}): { mainPort: number; remotePort: number } => {
  const maxPairs = options.maxPairs ?? 40;
  for (let offset = 0; offset < maxPairs; offset += 1) {
    const mainPort = options.baseMainPort + offset * GENERATION_PORT_STRIDE;
    const remotePort = options.baseRemotePort + offset * GENERATION_PORT_STRIDE;
    if (
      options.usedPorts.has(mainPort) ||
      options.usedPorts.has(remotePort) ||
      options.isPortOccupied(mainPort) ||
      options.isPortOccupied(remotePort)
    ) {
      continue;
    }
    return { mainPort, remotePort };
  }
  throw new Error('No free supervised generation port pair available');
};

const isAglitRuntimeSupervisorCommand = (command: string): boolean => {
  const normalized = command.toLowerCase();
  return normalized.includes('aglit') && normalized.includes('--aglit-runtime-supervisor');
};

const readManagedLaunchAgentEnvValue = (key: string): string | null => {
  if (process.platform !== 'darwin' || !/^[A-Z0-9_]+$/.test(key)) {
    return null;
  }
  const plistPath = path.join(
    os.homedir(),
    'Library',
    'LaunchAgents',
    'ai.aglit.desktop.managed.plist'
  );
  if (!fs.existsSync(plistPath)) {
    return null;
  }
  const result = spawnSync(
    '/usr/libexec/PlistBuddy',
    ['-c', `Print :EnvironmentVariables:${key}`, plistPath],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }
  );
  if (result.status !== 0) {
    return null;
  }
  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
};

const getManagedLaunchEnvValue = (...keys: string[]): string | null => {
  for (const key of keys) {
    const value = (process.env[key] || '').trim();
    if (value) {
      return value;
    }
  }
  for (const key of keys) {
    const value = readManagedLaunchAgentEnvValue(key);
    if (value) {
      return value;
    }
  }
  return null;
};

const isManagedRuntimeSupervisor = (): boolean =>
  readBoolEnv('AGLIT_MANAGED_DEVICE') ||
  !!getManagedLaunchEnvValue('AGLIT_MANAGED_DEVICE_ID', 'AGLIT_REMOTE_ACCESS_DEVICE_ID');

const getManagedGenerationNiceValue = (): number | null => {
  if (
    process.platform !== 'darwin' ||
    !isManagedRuntimeSupervisor() ||
    !fs.existsSync('/usr/bin/nice')
  ) {
    return null;
  }
  const rawValue = (
    readManagedLaunchAgentEnvValue('AGLIT_MANAGED_GENERATION_NICE') ||
    process.env.AGLIT_MANAGED_GENERATION_NICE ||
    ''
  ).trim();
  if (!rawValue) {
    return null;
  }
  const parsed = Number.parseInt(rawValue, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const hasTaskPolicy = (): boolean =>
  process.platform === 'darwin' && fs.existsSync('/usr/sbin/taskpolicy');

const buildManagedGenerationLaunchCommand = (
  executablePath: string,
  args: string[],
  niceValue: number | null
): { command: string; args: string[] } => {
  const executableArgs = args.slice(1);
  if (niceValue === null || niceValue <= 0) {
    return { command: executablePath, args: executableArgs };
  }
  if (hasTaskPolicy()) {
    return {
      command: '/usr/sbin/taskpolicy',
      args: ['-b', '/usr/bin/nice', '-n', String(niceValue), executablePath, ...executableArgs],
    };
  }
  return {
    command: '/usr/bin/nice',
    args: ['-n', String(niceValue), executablePath, ...executableArgs],
  };
};

const parseProcessList = (): Array<{ pid: number; ppid: number; command: string }> => {
  const psPath = fs.existsSync('/bin/ps') ? '/bin/ps' : 'ps';
  const result = spawnSync(psPath, ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' });
  if (result.status !== 0) {
    return [];
  }
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) {
        return null;
      }
      const pid = Number.parseInt(match[1]!, 10);
      const ppid = Number.parseInt(match[2]!, 10);
      const command = match[3] || '';
      return Number.isFinite(pid) && pid > 0 && Number.isFinite(ppid) && ppid >= 0
        ? { pid, ppid, command }
        : null;
    })
    .filter((entry): entry is { pid: number; ppid: number; command: string } => Boolean(entry));
};

export const isAglitAppRootCommand = (command: string): boolean => {
  const normalized = command.trim().toLowerCase();
  if (normalized.includes('/contents/frameworks/')) {
    return false;
  }
  // Local Electron dev deliberately runs beside the packaged managed runtime on
  // isolated ports. It is not a deploy generation and must never be reaped as an
  // untracked production app root.
  if (normalized.includes('dev-electron-dist')) {
    return false;
  }
  // `ps -o command=` returns the executable followed by its arguments. Match only the
  // executable prefix. Substring matching is unsafe because deploy scripts, diagnostics, and
  // ordinary shells often mention the app path in an argument; treating those as app roots lets
  // the supervisor terminate unrelated work.
  return /^(?:"?)\/applications\/(?:.*\/)?[^/\r\n]*aglit[^/\r\n]*\.app\/contents\/macos\/(?:aglit ai|electron)(?:"?)(?:\s|$)/i.test(
    command.trim()
  );
};

const listAglitAppRootPids = (): number[] =>
  parseProcessList()
    .filter(entry => entry.pid !== process.pid && isAglitAppRootCommand(entry.command))
    .map(entry => entry.pid);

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

const sanitizeProviderInvocationIdForFilename = (value: string): string =>
  value.replace(/[^a-zA-Z0-9_-]+/g, '_');

const countLiveProviderSessionsOwnedByGeneration = (
  generation: RuntimeGeneration,
  sessionIds: readonly string[]
): number => {
  if (!generation.pid || sessionIds.length === 0) {
    return 0;
  }
  const invocationDir =
    typeof process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR === 'string' &&
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR.trim()
      ? process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR.trim()
      : path.join(os.homedir(), '.aglit-ai', 'runtime', 'active-provider-invocations');
  const matchedStreams = new Set<string>();
  for (const rawSessionId of sessionIds) {
    const sessionId = rawSessionId.trim();
    if (!sessionId) continue;
    try {
      const record = JSON.parse(
        fs.readFileSync(
          path.join(invocationDir, `${sanitizeProviderInvocationIdForFilename(sessionId)}.json`),
          'utf8'
        )
      ) as {
        streamId?: unknown;
        sessionId?: unknown;
        pid?: unknown;
        ownerProcessPid?: unknown;
        status?: unknown;
      };
      const ownerProcessPid = Number(record.ownerProcessPid);
      const providerPid = Number(record.pid);
      if (
        record.status === 'active' &&
        ownerProcessPid === generation.pid &&
        Number.isFinite(providerPid) &&
        isPidAlive(providerPid)
      ) {
        matchedStreams.add(
          typeof record.streamId === 'string' && record.streamId.trim()
            ? record.streamId.trim()
            : sessionId
        );
      }
    } catch {
      // A missing record means this generation no longer owns a resident provider for the id.
    }
  }
  return matchedStreams.size;
};

const isGenerationProcessAlive = (generation: RuntimeGeneration | undefined): boolean => {
  if (!generation) {
    return false;
  }
  return !generation.pid || isPidAlive(generation.pid);
};

const isGenerationEligibleForFallback = (generation: RuntimeGeneration): boolean => {
  const wasPromoted = generation.status === 'draining' || Boolean(generation.promotedAt);
  const captureReady = process.platform !== 'darwin' || generation.desktopCaptureReady === true;
  return wasPromoted && captureReady;
};

const listProcessTreePids = (rootPid: number): number[] => {
  const processList = parseProcessList();
  const childrenByParent = new Map<number, number[]>();
  for (const processEntry of processList) {
    const children = childrenByParent.get(processEntry.ppid) ?? [];
    children.push(processEntry.pid);
    childrenByParent.set(processEntry.ppid, children);
  }
  const seen = new Set<number>();
  const pending = [rootPid];
  while (pending.length > 0) {
    const pid = pending.shift();
    if (!pid || seen.has(pid)) {
      continue;
    }
    seen.add(pid);
    pending.push(...(childrenByParent.get(pid) ?? []));
  }
  return Array.from(seen);
};

const terminateProcessTree = async (
  rootPid: number | undefined,
  options: { forceAfterMs?: number; preservePids?: ReadonlySet<number> } = {}
): Promise<void> => {
  if (!rootPid || !isPidAlive(rootPid)) {
    return;
  }
  const forceAfterMs = options.forceAfterMs ?? 1500;
  const pids = listProcessTreePids(rootPid)
    .filter(pid => !options.preservePids?.has(pid))
    .reverse();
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

export const listProviderOwnedProcessPids = (
  generationTreePids: readonly number[],
  readCommand: (pid: number) => string = getCommandForPid,
  readProcessTree: (pid: number) => number[] = listProcessTreePids
): Set<number> => {
  const generationTree = new Set(generationTreePids);
  const preserved = new Set<number>();
  for (const pid of generationTreePids) {
    if (!isProviderProcessCommand(readCommand(pid))) {
      continue;
    }
    for (const ownedPid of readProcessTree(pid)) {
      if (generationTree.has(ownedPid)) {
        preserved.add(ownedPid);
      }
    }
  }
  return preserved;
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
  parseProcessList()
    .filter(processEntry => processEntry.ppid === process.pid)
    .map(processEntry => processEntry.pid)
    .filter(pid => isCloudflaredTunnelRunCommand(getCommandForPid(pid)));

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

const fetchJsonResult = async <T>(
  url: string,
  timeoutMs = HEALTH_TIMEOUT_MS
): Promise<{ ok: boolean; status: number | null; data: T | null; error?: string }> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const text = await response.text().catch(() => '');
    let data: T | null = null;
    if (text.trim()) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = null;
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      data,
      ...(response.ok ? {} : { error: text.slice(0, 1000) }),
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      data: null,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
};

type GenerationHealthPayload = {
  generationId?: unknown;
};

type GenerationIdentityProbe = {
  ok: boolean;
  generationId: string | null;
  error?: string;
};

const fetchGenerationIdentity = async (
  urls: string[],
  expectedGenerationId: string,
  timeoutMs: number
): Promise<GenerationIdentityProbe> => {
  let lastError = 'health endpoint did not respond';
  for (const url of urls) {
    const result = await fetchJsonResult<GenerationHealthPayload>(url, timeoutMs);
    const generationId =
      typeof result.data?.generationId === 'string' && result.data.generationId.trim()
        ? result.data.generationId.trim()
        : null;
    if (result.ok && generationId === expectedGenerationId) {
      return { ok: true, generationId };
    }
    lastError = result.ok
      ? `generation identity mismatch at ${url}: expected ${expectedGenerationId}, received ${generationId ?? 'missing'}`
      : `health probe failed at ${url}: ${result.error ?? result.status ?? 'no response'}`;
  }
  return { ok: false, generationId: null, error: lastError };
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

// Any HTTP response except Cloudflare's tunnel-specific 530 proves that the request reached the
// public edge route. Gateway/origin errors describe runtime health, not connector health, and must
// not cause a live cloudflared process to be rotated underneath active media/control sessions.
const isPublicAliasTransportReachable = (status: number | null): boolean =>
  status !== null && status !== 530;

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timeout.unref?.();
    promise.then(
      value => {
        clearTimeout(timeout);
        resolve(value);
      },
      error => {
        clearTimeout(timeout);
        reject(error);
      }
    );
  });

const runProcess = async (
  command: string,
  args: string[],
  options: { timeoutMs?: number } = {}
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stderrChunks: Buffer[] = [];
    const stdoutChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    const timeout =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            setTimeout(() => {
              if (!settled && isPidAlive(child.pid)) {
                child.kill('SIGKILL');
              }
            }, 1500).unref?.();
          }, options.timeoutMs)
        : null;
    timeout?.unref?.();
    child.stdout?.on('data', chunk => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr?.on('data', chunk => stderrChunks.push(Buffer.from(chunk)));
    child.on('error', error => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      reject(error);
    });
    child.on('exit', (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      if (code === 0) {
        resolve();
        return;
      }
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
      reject(
        new Error(
          `${command} exited ${code ?? signal ?? 'unknown'}${timedOut ? ' after timeout' : ''}${
            stderr || stdout ? `: ${(stderr || stdout).slice(0, 1000)}` : ''
          }`
        )
      );
    });
  });

const ORPHAN_GENERATION_PROFILE_REAP_INTERVAL_MS = 15 * 60 * 1000;
let lastOrphanGenerationProfileReapAt = 0;

const removePathRecursive = async (targetPath: string): Promise<void> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await fs.promises.rm(targetPath, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      await sleep(250 * (attempt + 1));
    }
  }

  if (process.platform !== 'win32') {
    try {
      await runProcess('/bin/rm', ['-rf', targetPath], { timeoutMs: 60_000 });
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
};

const copyPathRecursive = async (sourcePath: string, destinationPath: string): Promise<void> => {
  const destinationParent = path.dirname(destinationPath);
  const tempPath = path.join(
    destinationParent,
    `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.tmp`
  );
  await fs.promises.mkdir(destinationParent, { recursive: true });
  await removePathRecursive(destinationPath);
  await removePathRecursive(tempPath);
  const cpPath = fs.existsSync('/bin/cp') ? '/bin/cp' : 'cp';
  try {
    if (process.platform === 'darwin') {
      // APFS clone-copy keeps generation staging fast without relying on unsupported
      // `ditto` flags. Fall back to ordinary bundle-aware ditto when clone-copy is
      // unavailable (for example, across filesystems).
      try {
        await runProcess(cpPath, ['-cR', sourcePath, tempPath], { timeoutMs: 300_000 });
      } catch (error) {
        console.warn(
          `[DeploySupervisor] APFS clone-copy failed for ${sourcePath}; falling back to ditto: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        await removePathRecursive(tempPath).catch(() => undefined);
        await runProcess('/usr/bin/ditto', [sourcePath, tempPath], { timeoutMs: 300_000 });
      }
      if (sourcePath.endsWith('.app')) {
        const requiredBundleEntries = [
          path.join('Contents', 'MacOS', 'Aglit AI'),
          path.join('Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework'),
          path.join(
            'Contents',
            'Frameworks',
            'Aglit AI Helper.app',
            'Contents',
            'MacOS',
            'Aglit AI Helper'
          ),
          path.join(
            'Contents',
            'Frameworks',
            'Aglit AI Helper (Renderer).app',
            'Contents',
            'MacOS',
            'Aglit AI Helper (Renderer)'
          ),
        ];
        const incompleteClone = requiredBundleEntries.some(
          relativePath =>
            fs.existsSync(path.join(sourcePath, relativePath)) &&
            !fs.existsSync(path.join(tempPath, relativePath))
        );
        if (incompleteClone) {
          await removePathRecursive(tempPath);
          await runProcess('/usr/bin/ditto', [sourcePath, tempPath], { timeoutMs: 300_000 });
        }
      }
    } else {
      await runProcess(cpPath, ['-R', sourcePath, tempPath], { timeoutMs: 300_000 });
    }
    await fs.promises.rename(tempPath, destinationPath);
  } catch (error) {
    await removePathRecursive(tempPath).catch(() => undefined);
    await removePathRecursive(destinationPath).catch(() => undefined);
    throw error;
  }
};

const extractRuntimeRouteIds = (req: http.IncomingMessage): string[] => {
  const ids = new Set<string>();
  const add = (value: string | null | undefined) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) {
      ids.add(trimmed);
    }
  };

  const parsed = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  add(parsed.searchParams.get('sessionId'));
  add(parsed.searchParams.get('chatId'));
  add(parsed.searchParams.get('chatSessionId'));
  add(parsed.searchParams.get('runtimeSessionId'));
  add(parsed.searchParams.get('runtime_session_id'));
  add(parsed.searchParams.get('windowId'));
  add(parsed.searchParams.get('streamId'));

  const runtimeSessionHeader = req.headers['x-aglit-runtime-session-id'];
  if (Array.isArray(runtimeSessionHeader)) {
    runtimeSessionHeader.forEach(add);
  } else {
    add(runtimeSessionHeader);
  }

  const path = parsed.pathname;
  const chatMatch =
    path.match(/\/chats\/([^/?#]+)/) ||
    path.match(/\/devices\/[^/]+\/workspaces\/[^/]+\/chats\/([^/?#]+)/);
  add(chatMatch?.[1] ? decodeURIComponent(chatMatch[1]) : null);

  const terminalMatch = path.match(/\/terminal-sessions\/([^/?#]+)/);
  add(terminalMatch?.[1] ? decodeURIComponent(terminalMatch[1]) : null);

  const sessionMatch = path.match(/\/sessions\/([^/?#]+)/);
  add(sessionMatch?.[1] ? decodeURIComponent(sessionMatch[1]) : null);

  return Array.from(ids);
};

const buildRoutingPinKeysForId = (id: string): string[] => [
  `sessionId:${id}`,
  `streamId:${id}`,
  `terminalId:${id}`,
  `windowId:${id}`,
];

const resolveRoutingPinKeys = (req: http.IncomingMessage): string[] =>
  extractRuntimeRouteIds(req).flatMap(buildRoutingPinKeysForId);

const getManagedRemoteAccessDeviceId = (): string | null => {
  return getManagedLaunchEnvValue(
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_MANAGED_DEVICE_ID',
    'MANAGED_DEVICE_ID'
  );
};

const getManagedRemoteAccessDeviceName = (): string => {
  const configured = getManagedLaunchEnvValue('AGLIT_REMOTE_ACCESS_DEVICE_NAME');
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

const getGenerationCanaryPath = (generationId: string): string =>
  `${CONTROL_PREFIX}/canary/${encodeURIComponent(generationId)}/health`;

const getPublicAliasCanaryUrl = (generationId: string): string | null => {
  const healthUrl = getPublicAliasHealthUrl();
  if (!healthUrl) {
    return null;
  }
  const url = new URL(healthUrl);
  url.pathname = getGenerationCanaryPath(generationId);
  url.search = '';
  return url.toString();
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

const resolveRuntimeRootForAppPath = (appPath: string): string => {
  const executablePath = resolveAppExecutable(appPath);
  const candidates = appPath.endsWith('.app')
    ? [
        path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked'),
        path.join(appPath, 'Contents', 'Resources', 'app'),
      ]
    : [
        path.join(path.dirname(executablePath), 'resources', 'app'),
        path.join(path.dirname(executablePath), 'Resources', 'app'),
        path.join(path.dirname(executablePath), '..', 'resources', 'app'),
        path.join(path.dirname(executablePath), '..', 'Resources', 'app'),
        appPath,
      ];

  for (const candidate of candidates) {
    if (
      fs.existsSync(path.join(candidate, 'dist-electron')) &&
      fs.existsSync(path.join(candidate, 'node_modules'))
    ) {
      return path.resolve(candidate);
    }
  }

  return path.resolve(candidates[0] ?? appPath);
};

export const resolveBundledPackageResourcesRootForAppPath = (
  appPath: string,
  runtimeRoot: string
): string =>
  appPath.endsWith('.app')
    ? path.join(appPath, 'Contents', 'Resources', 'workspaces')
    : path.resolve(runtimeRoot, '..', 'workspaces');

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

const safeGenerationLogName = (generationId: string): string =>
  generationId.replace(/[^A-Za-z0-9._-]+/g, '-');

const getGenerationLogPaths = (
  generationId: string
): { stdoutPath: string; stderrPath: string } => {
  const logDir =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Logs', 'Aglit AI', 'deploy-generations')
      : path.join(PathManager.getUserDataPath(), 'logs', 'deploy-generations');
  const safeId = safeGenerationLogName(generationId);
  return {
    stdoutPath: path.join(logDir, `${safeId}.out.log`),
    stderrPath: path.join(logDir, `${safeId}.err.log`),
  };
};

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
  return normalizePathForCompare(requested) === normalizePathForCompare(canonical);
};

const clonePublicState = (state: SupervisorState): SupervisorState => ({
  revision: state.revision,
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

const getSupervisorBuildIdentity = (): {
  buildId?: string;
  fingerprint?: string;
  supervisorFingerprint?: string;
} | null => {
  const buildInfo = getDesktopBuildInfo();
  if (!buildInfo) {
    return null;
  }
  const mainBundle = buildInfo.files?.find(file => file.path === 'electron/main.js');
  return {
    buildId: buildInfo.buildId,
    fingerprint: buildInfo.fingerprint,
    supervisorFingerprint:
      buildInfo.supervisorFingerprint ?? mainBundle?.sha256 ?? buildInfo.fingerprint,
  };
};

type AppBuildInfoRecord = {
  buildInfo: NonNullable<ReturnType<typeof getDesktopBuildInfo>>;
  artifactRoot: string;
};

const readBuildInfoRecordForAppPath = (appPath: string): AppBuildInfoRecord | null => {
  const runtimeRoots = appPath.endsWith('.app')
    ? [
        path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked'),
        path.join(appPath, 'Contents', 'Resources', 'app'),
      ]
    : [resolveRuntimeRootForAppPath(appPath)];
  const candidates = runtimeRoots.flatMap(runtimeRoot => [
    { buildInfoPath: path.join(runtimeRoot, 'build-info.json'), artifactRoot: runtimeRoot },
    {
      buildInfoPath: path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'build-info.json'),
      artifactRoot: path.join(runtimeRoot, 'dist-electron', 'desktop-app'),
    },
  ]);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate.buildInfoPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return { buildInfo: parsed, artifactRoot: candidate.artifactRoot };
      }
    } catch {
      // Try the next packaged/dev layout.
    }
  }
  return null;
};

const readBuildInfoForAppPath = (appPath: string): ReturnType<typeof getDesktopBuildInfo> =>
  readBuildInfoRecordForAppPath(appPath)?.buildInfo ?? null;

const REQUIRED_MAC_NATIVE_ARTIFACT_PATHS = [
  path.join('bin', 'screen-capture-helper'),
  path.join('bin', 'screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper'),
];

export type NativeArtifactProvenanceResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'missing_build_info'
        | 'missing_manifest'
        | 'invalid_path'
        | 'missing_file'
        | 'hash_mismatch';
      artifactPath?: string;
      expectedSha256?: string;
      actualSha256?: string;
    };

export const verifyNativeArtifactProvenance = (
  appPath: string,
  platform: NodeJS.Platform = process.platform
): NativeArtifactProvenanceResult => {
  if (platform !== 'darwin') {
    return { ok: true };
  }
  const buildInfoRecord = readBuildInfoRecordForAppPath(appPath);
  if (!buildInfoRecord) {
    return { ok: false, reason: 'missing_build_info' };
  }
  const { buildInfo } = buildInfoRecord;
  const artifactRoot = path.resolve(buildInfoRecord.artifactRoot);
  const artifactRootPrefix = `${artifactRoot}${path.sep}`;
  for (const requiredArtifactPath of REQUIRED_MAC_NATIVE_ARTIFACT_PATHS) {
    const manifestEntry = buildInfo.files?.find(file => file.path === requiredArtifactPath);
    if (!manifestEntry || !/^[a-f0-9]{64}$/i.test(manifestEntry.sha256)) {
      return {
        ok: false,
        reason: 'missing_manifest',
        artifactPath: requiredArtifactPath,
      };
    }
    const artifactPath = path.resolve(artifactRoot, requiredArtifactPath);
    if (!artifactPath.startsWith(artifactRootPrefix)) {
      return {
        ok: false,
        reason: 'invalid_path',
        artifactPath: requiredArtifactPath,
      };
    }
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(artifactPath);
    } catch {
      return {
        ok: false,
        reason: 'missing_file',
        artifactPath: requiredArtifactPath,
      };
    }
    const actualSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actualSha256 !== manifestEntry.sha256 || bytes.length !== manifestEntry.bytes) {
      return {
        ok: false,
        reason: 'hash_mismatch',
        artifactPath: requiredArtifactPath,
        expectedSha256: manifestEntry.sha256,
        actualSha256,
      };
    }
  }
  return { ok: true };
};

export const resolvePersistentPublisherRelease = (
  appPath: string
): { appPath: string; fingerprint: string } | null => {
  const buildInfo = readBuildInfoForAppPath(appPath);
  const fingerprint = buildInfo?.publisherFingerprint?.trim();
  return fingerprint ? { appPath, fingerprint } : null;
};

const PERSISTENT_PUBLISHER_VOLATILE_INPUT_TIMEOUT_MS = 750;
const PERSISTENT_PUBLISHER_RELIABLE_INPUT_TIMEOUT_MS = 3_000;
const PERSISTENT_PUBLISHER_SLOW_INPUT_MS = 250;

export const getPersistentPublisherInputTimeoutMs = (packet: Record<string, unknown>): number =>
  packet.type === 'move' || packet.type === 'mouseDrag' || packet.type === 'scroll'
    ? PERSISTENT_PUBLISHER_VOLATILE_INPUT_TIMEOUT_MS
    : PERSISTENT_PUBLISHER_RELIABLE_INPUT_TIMEOUT_MS;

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
  private managedChromeExtensionServer: http.Server | null = null;
  private managedChromeExtensionRefreshPromise: Promise<ManagedChromeExtensionMetadata | null> | null =
    null;
  private readonly isStandby: boolean;
  private tunnelProcess: ChildProcess | null = null;
  private tunnelStartupPromise: Promise<void> | null = null;
  private tunnelMonitorTimer: NodeJS.Timeout | null = null;
  private cloudflarePublicAliasFailures: { count: number; firstAt: number; lastAt: number } | null =
    null;
  private reapTimer: NodeJS.Timeout | null = null;
  private reapPromise: Promise<void> | null = null;
  private activeRecoveryPromise: Promise<void> | null = null;
  private promotionInFlightGenerationId: string | null = null;
  private readonly generationHealthChecks = new Map<string, Promise<RuntimeHealth>>();
  private readonly unreadableDrainSince = new Map<string, number>();
  private readonly retiringGenerationIds = new Set<string>();
  private readonly activeShortProxyRequests = new Map<string, ActiveShortProxyRequestRecord>();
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
  private stateWritesFrozen = false;
  private state: SupervisorState = {
    activeGenerationId: null,
    generations: {},
    sessionPins: {},
    updatedAt: now(),
    revision: 0,
  };
  private stateLoadPromise: Promise<void> = Promise.resolve();
  private stateWriteTail: Promise<void> = Promise.resolve();
  private latestQueuedStateRevision = 0;
  private latestCommittedStateRevision = 0;
  private readonly inFlightMoveInputKeys = new Set<string>();
  private readonly latestQueuedMoveInputs = new Map<
    string,
    {
      request: { agentId: string; sessionId: string };
      packet: Record<string, unknown>;
    }
  >();

  constructor(private readonly options: SupervisorOptions = {}) {
    this.host = options.host || process.env.REMOTE_ACCESS_HOST || '127.0.0.1';
    this.stableRemotePort =
      options.stableRemotePort ?? readIntEnv('REMOTE_ACCESS_SERVER_PORT', 49118);
    this.appPath = normalizeManagedAppPath(options.appPath || defaultAppPath());
    this.isStandby = options.standby === true;
    this.statePath = path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-generations.json');
    this.storageManager = this.resolveStorageManagerSafe();
    this.stateLoadPromise = this.loadState();
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch(error => {
        console.warn('[DeploySupervisor] Request handler failed:', error);
        if (!res.headersSent && !res.destroyed && !res.writableEnded) {
          jsonResponse(res, 502, {
            success: false,
            error: 'supervisor_request_failed',
            message: 'The requested runtime operation could not be completed.',
          });
          return;
        }
        if (!res.destroyed && !res.writableEnded) {
          res.destroy(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    this.server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket as any, head).catch(error => {
        console.warn('[DeploySupervisor] Upgrade handler failed:', error);
        socket.destroy(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  /**
   * Keep persistent-publisher input on localhost and let the active generation own
   * platform input dispatch. This avoids loading the full desktop/tool graph into
   * the stable supervisor while preserving the same chat-scoped input route.
   */
  async dispatchPersistentPublisherInput(
    request: {
      agentId: string;
      sessionId: string;
    },
    packet: Record<string, unknown>
  ): Promise<void> {
    const inputType = typeof packet.type === 'string' ? packet.type : 'unknown';
    const moveInputKey =
      inputType === 'move' ? `${request.agentId}\u001f${request.sessionId}` : null;
    if (moveInputKey && this.inFlightMoveInputKeys.has(moveInputKey)) {
      // Pointer moves are lossy and supersede one another. Keep only the newest position while
      // the generation accepts the current move so a slow input route cannot accumulate hundreds
      // of localhost requests ahead of clicks, keys, health probes, and deploy control traffic.
      this.latestQueuedMoveInputs.set(moveInputKey, {
        request: { ...request },
        packet: { ...packet },
      });
      return;
    }
    if (moveInputKey) {
      this.inFlightMoveInputKeys.add(moveInputKey);
    }
    const releaseMoveInputSlot = (): void => {
      if (!moveInputKey || !this.inFlightMoveInputKeys.delete(moveInputKey)) {
        return;
      }
      const queued = this.latestQueuedMoveInputs.get(moveInputKey);
      this.latestQueuedMoveInputs.delete(moveInputKey);
      if (!queued) {
        return;
      }
      setImmediate(() => {
        void this.dispatchPersistentPublisherInput(queued.request, queued.packet).catch(error => {
          console.warn('[DeploySupervisor] Coalesced desktop move dispatch failed:', error);
        });
      });
    };

    // The persistent publisher peer lives in the supervisor renderer. Native
    // inject is generation-local, so a drain-time pin leaves mouse/keyboard on a
    // stalling runtime while video stays up. Prefer the ready active generation
    // and only reuse a pin when nothing ready is available.
    const pinnedGeneration = buildRoutingPinKeysForId(request.sessionId)
      .map(key => this.state.sessionPins[key])
      .filter((generationId): generationId is string => Boolean(generationId))
      .map(generationId => this.state.generations[generationId])
      .find(candidate => candidate && this.isGenerationRoutable(candidate));
    const activeGeneration = this.getActiveGeneration();
    const generation =
      activeGeneration && activeGeneration.status === 'ready'
        ? activeGeneration
        : (pinnedGeneration ?? activeGeneration);
    if (!generation || generation.status === 'stopped' || generation.status === 'failed') {
      releaseMoveInputSlot();
      throw new Error('No active runtime generation is available for desktop input');
    }
    const body = Buffer.from(JSON.stringify({ ...packet, agentId: request.agentId }), 'utf8');
    const route = `/chats/${encodeURIComponent(request.sessionId)}/remote-desktop/webrtc/input`;
    if (!pinnedGeneration || pinnedGeneration.id !== generation.id) {
      for (const key of buildRoutingPinKeysForId(request.sessionId)) {
        this.state.sessionPins[key] = generation.id;
      }
      this.persistState();
    }
    const startedAt = Date.now();
    const timeoutMs = getPersistentPublisherInputTimeoutMs(packet);
    const inputDebugId =
      typeof packet.inputDebugId === 'string' && packet.inputDebugId.trim()
        ? packet.inputDebugId.trim()
        : undefined;
    const seq =
      typeof packet.seq === 'number' && Number.isFinite(packet.seq) ? packet.seq : undefined;
    const timing = {
      generationId: generation.id,
      remotePort: generation.remotePort,
      sessionId: request.sessionId,
      inputType,
      inputDebugId,
      seq,
    };
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (error) {
          reject(error);
          return;
        }
        resolve();
      };
      const upstream = http.request(
        {
          host: '127.0.0.1',
          port: generation.remotePort,
          method: 'POST',
          path: route,
          headers: {
            host: `127.0.0.1:${generation.remotePort}`,
            'content-type': 'application/json',
            'content-length': body.length,
          },
        },
        response => {
          response.resume();
          response.on('end', () => {
            const acceptMs = Date.now() - startedAt;
            const status = response.statusCode ?? 500;
            releaseMoveInputSlot();
            if (status >= 200 && status < 300) {
              if (acceptMs >= PERSISTENT_PUBLISHER_SLOW_INPUT_MS) {
                console.warn('[DeploySupervisor] Slow desktop input accept', {
                  ...timing,
                  acceptMs,
                });
              }
              return;
            }
            console.warn('[DeploySupervisor] Desktop input dispatch returned HTTP error', {
              ...timing,
              status,
              acceptMs,
            });
          });
          response.on('error', releaseMoveInputSlot);
        }
      );
      upstream.setTimeout(timeoutMs, () => {
        if (settled) {
          if (moveInputKey) {
            // Reliable click/key requests retain the old no-RST behavior. A superseded pointer
            // move is safe to abandon after the volatile timeout, which bounds open sockets and
            // immediately releases the newest coalesced cursor position.
            upstream.destroy();
            releaseMoveInputSlot();
          }
          // The localhost write already completed. Do not RST a generation that
          // is just slow to accept — that used to drop clicks and keystrokes.
          return;
        }
        const elapsedMs = Date.now() - startedAt;
        const error = new Error(
          `Desktop input dispatch timed out (type=${inputType}, inputDebugId=${inputDebugId ?? 'missing'}, seq=${seq ?? 'missing'}, elapsedMs=${elapsedMs}, timeoutMs=${timeoutMs})`
        );
        upstream.destroy(error);
        settle(error);
      });
      upstream.on('error', error => {
        releaseMoveInputSlot();
        settle(error instanceof Error ? error : new Error(String(error)));
      });
      // Time-to-relay is the localhost write, not generation accept. Waiting for
      // the HTTP 200 serialized every later click/key behind a stalled event loop
      // (250ms-3s in production logs).
      upstream.end(body, () => {
        const writeMs = Date.now() - startedAt;
        if (writeMs >= PERSISTENT_PUBLISHER_SLOW_INPUT_MS) {
          console.warn('[DeploySupervisor] Slow desktop input relay write', {
            ...timing,
            writeMs,
          });
        }
        settle();
      });
    }).catch(error => {
      releaseMoveInputSlot();
      throw error;
    });
  }

  private resolveStorageManagerSafe(): FileStorageManager {
    return new FileStorageManager();
  }

  async start(): Promise<void> {
    // Ensure any prior/legacy state (including plaintext runtime-generations.json) has been
    // loaded and migrated into the unified FileStorageManager before we start spawning or
    // serving traffic. Supervisor state lives in unified storage; legacy route pins are cleared
    // on load because sessions are portable across generations.
    await this.stateLoadPromise;

    if (this.isStandby) {
      await this.listenOnStablePort();
      console.log(
        `[DeploySupervisor] Standby preflight is ready on ${this.host}:${this.stableRemotePort}`
      );
      return;
    }

    // For managed devices, ensure a sane default (2FA not required) is in persisted
    // settings *only if the user has not explicitly configured it*.
    // This way, if a user configures the managed device to require 2FA (via
    // requireAnywhereAccessTwoFactor), that choice is respected everywhere
    // (including key exchange ordering and protected remote calls).
    // The service itself now defaults to false for managed when the setting is absent.
    // We only write the default here to help legacy children that read from storage.
    if (readBoolEnv('AGLIT_MANAGED_DEVICE') || !!process.env.AGLIT_MANAGED_DEVICE_ID) {
      try {
        const settings =
          (await this.storageManager.get<Record<string, unknown>>('system-settings', 'settings')) ||
          {};
        const current = settings.requireAnywhereAccessTwoFactor;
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
            await this.storageManager.put('system-settings', 'settings', {
              ...settings,
              requireAnywhereAccessTwoFactor: desiredValue,
            });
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

    // Claim the singleton listener before performing any destructive cleanup. A duplicate
    // launchd/recovery generation must fail here without reaping app roots owned by the
    // canonical supervisor; doing cleanup first can kill the healthy runtime and trigger a
    // self-amplifying orphan/recovery loop.
    await this.listenOnStablePort();
    try {
      await this.startManagedChromeExtensionUpdater();
    } catch (error) {
      // Browser-extension packaging is an auxiliary managed service. A stale CRX version or
      // policy failure must never take down the runtime supervisor, stable device alias, or
      // remote input path. Keep serving the core runtime and let the next correctly versioned
      // deployment repair the extension updater.
      console.error(
        '[DeploySupervisor] Managed Chrome extension updater failed; continuing core runtime:',
        error
      );
    }

    // Do not kill existing Cloudflare connectors during supervisor startup. They may be
    // the only live origin for the named tunnel while this replacement supervisor is
    // recovering state. ensureCloudflareTunnel() will preserve a healthy orphaned
    // connector, or replace it after the new connector has verified public health.
    await this.reapUntrackedAglitAppRoots('startup');

    if (this.options.autostartGeneration !== false && !this.getActiveGeneration()) {
      await this.ensureActiveGeneration('startup');
    }
    await this.reapUntrackedAglitAppRoots('post-startup-active-generation');

    // After supervisor (re)start, if we loaded/re-attached an "active" generation (pid alive from state),
    // proactively verify its remote health. The child pid being alive does NOT guarantee its
    // internal remote-access server is listening/healthy (e.g. after hard pkill -9 of sup, previous
    // deploy, or state where listener failed to bind). If remoteOk is false, immediately recover
    // to a fresh generation using 'immediate' mode. This prevents the "app unresponsive" state
    // (remoteOk false while publicAlias may pass) after supervisor cycles or restarts.
    const activeOnStart = this.getActiveGeneration();
    const initialPublisherRelease = resolvePersistentPublisherRelease(
      activeOnStart?.appPath ?? this.appPath
    );
    if (initialPublisherRelease && this.options.persistentPublisherLifecycle) {
      await this.options.persistentPublisherLifecycle.reconcile(initialPublisherRelease);
    }
    if (activeOnStart) {
      setTimeout(() => {
        this.checkGenerationHealth(activeOnStart, {
          includePublicAlias: true,
          timeoutMs: 8000,
          recoveryMode: 'threshold',
        })
          .then(health => {
            if (health && !health.remoteOk) {
              console.warn(
                `[DeploySupervisor] Loaded active gen ${activeOnStart.id} has remoteOk=false right after supervisor start (mainOk=${health.mainOk}, pubOk=${health.publicAliasOk}, err=${health.error || ''}); applying the sustained health recovery policy`
              );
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

  private isManagedChromeExtensionEnabled(): boolean {
    return (
      this.options.managedChromeExtension === true ||
      (this.options.managedChromeExtension !== false &&
        (readBoolEnv('AGLIT_MANAGED_DEVICE') || Boolean(process.env.AGLIT_MANAGED_DEVICE_ID)))
    );
  }

  private async startManagedChromeExtensionUpdater(): Promise<void> {
    if (!this.isManagedChromeExtensionEnabled() || this.isStandby) return;
    const port =
      this.options.managedChromeExtensionUpdatePort ??
      readIntEnv(
        'AGLIT_MANAGED_CHROME_EXTENSION_UPDATE_PORT',
        MANAGED_CHROME_EXTENSION_UPDATE_PORT
      );
    // Prepare and install the policy before opening the update listener. Otherwise Chrome can
    // reach a listener that still serves the previous generation's CRX during supervisor startup,
    // and a failed asynchronous refresh leaves browser automation disconnected until another
    // deploy or manual restart.
    await this.refreshManagedChromeExtension();
    const paths = getManagedChromeExtensionPaths(PathManager.getUserDataPath());
    const server = createManagedChromeExtensionUpdateServer(paths);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.managedChromeExtensionServer = server;
    console.log(
      `[DeploySupervisor] Managed Chrome extension updater listening on loopback port ${port}`
    );
  }

  async refreshManagedChromeExtension(
    sourceDirectory = this.options.managedChromeExtensionSourceDirectory ||
      path.join(this.appPath, 'Contents', 'Resources', 'chrome-extension')
  ): Promise<ManagedChromeExtensionMetadata | null> {
    if (!this.isManagedChromeExtensionEnabled() || this.isStandby) return null;
    if (this.managedChromeExtensionRefreshPromise) {
      return this.managedChromeExtensionRefreshPromise;
    }
    const port =
      this.options.managedChromeExtensionUpdatePort ??
      readIntEnv(
        'AGLIT_MANAGED_CHROME_EXTENSION_UPDATE_PORT',
        MANAGED_CHROME_EXTENSION_UPDATE_PORT
      );
    this.managedChromeExtensionRefreshPromise = (async () => {
      const metadata = await ensureManagedChromeExtensionArtifacts({
        sourceDirectory,
        userDataPath: PathManager.getUserDataPath(),
        updatePort: port,
      });
      await installManagedChromeExtensionMacPolicy({
        metadata,
        policyPath: this.options.managedChromeExtensionPolicyPath,
      });
      await addManagedExtensionOriginToNativeHosts(metadata.extensionId);
      process.env.AGLIT_MANAGED_CHROME_EXTENSION_ID = metadata.extensionId;
      console.log(
        `[DeploySupervisor] Managed Chrome extension ${metadata.extensionId} v${metadata.version} is ready for policy updates.`
      );
      return metadata;
    })().finally(() => {
      this.managedChromeExtensionRefreshPromise = null;
    });
    return this.managedChromeExtensionRefreshPromise;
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
    if (this.managedChromeExtensionServer) {
      await new Promise<void>(resolve => this.managedChromeExtensionServer?.close(() => resolve()));
      this.managedChromeExtensionServer = null;
    }
    if (this.isStandby) {
      await new Promise<void>(resolve => this.server.close(() => resolve()));
      return;
    }
    if (!this.preserveGenerationsOnClose) {
      await this.options.persistentPublisherLifecycle?.close();
    }
    if (this.preserveGenerationsOnClose) {
      // The restart endpoint durably commits the final state before calling close(). Freeze any
      // late health/reap callbacks from the retiring supervisor, then drain its existing write
      // queue before releasing the singleton listener to the replacement supervisor.
      this.stateWritesFrozen = true;
      await this.stateWriteTail;
      // A restart-supervisor deploy is supposed to preserve the public origin while
      // the replacement supervisor comes up. Leaving the connector alive here avoids
      // the Cloudflare 530 "origin has been unregistered from Argo Tunnel" window.
      let closed = false;
      const closePromise = new Promise<void>(resolve =>
        this.server.close(() => {
          closed = true;
          resolve();
        })
      );
      await Promise.race([closePromise, sleep(2_000)]);
      if (!closed) {
        // Long-lived signaling/event proxy requests otherwise prevent the supervisor
        // handoff forever after the listener has already stopped accepting traffic.
        this.server.closeAllConnections?.();
      }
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
          revision:
            typeof stored.revision === 'number' && Number.isSafeInteger(stored.revision)
              ? stored.revision
              : 0,
        };
        this.latestQueuedStateRevision = this.state.revision;
        this.latestCommittedStateRevision = this.state.revision;
        for (const g of Object.values(this.state.generations)) {
          if (typeof (g as any).desktopCaptureReady !== 'boolean')
            (g as any).desktopCaptureReady = false;
        }
        if (this.isStandby) {
          return;
        }
        const normalized = this.normalizeLoadedGenerationState();
        if (normalized) {
          this.persistState();
        }
        return;
      }
      if (!fs.existsSync(this.statePath)) {
        return;
      }
      const legacyStat = fs.statSync(this.statePath);
      if (legacyStat.size === 0) {
        try {
          fs.unlinkSync(this.statePath);
          console.warn(
            '[DeploySupervisor] Removed empty legacy runtime-generations.json; unified storage will be used for runtime state.'
          );
        } catch (unlinkErr) {
          console.warn(
            '[DeploySupervisor] Found empty legacy runtime-generations.json but could not remove it:',
            unlinkErr
          );
        }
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
        revision:
          typeof parsed.revision === 'number' && Number.isSafeInteger(parsed.revision)
            ? parsed.revision
            : 0,
      };
      this.latestQueuedStateRevision = this.state.revision;
      this.latestCommittedStateRevision = this.state.revision;
      for (const generation of Object.values(this.state.generations)) {
        if (typeof generation.desktopCaptureReady !== 'boolean') {
          generation.desktopCaptureReady = false;
        }
      }
      if (this.isStandby) {
        return;
      }
      this.normalizeLoadedGenerationState();
      // Migrate legacy plaintext file into unified storage (same path used by remote-session-service
      // and E2E remote-access middleware flows). Unlink the ad-hoc runtime-generations.json so disk
      // no longer contains separate plaintext supervisor state.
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

  private normalizeLoadedGenerationState(): boolean {
    let changed = false;
    for (const generation of Object.values(this.state.generations)) {
      if (typeof (generation as any).desktopCaptureReady !== 'boolean') {
        (generation as any).desktopCaptureReady = false;
        changed = true;
      }
      if (generation.status === 'failed' || generation.status === 'stopped') {
        continue;
      }
      if (isPidAlive(generation.pid)) {
        if (generation.lastError !== undefined || generation.stoppedAt !== undefined) {
          generation.lastError = undefined;
          generation.stoppedAt = undefined;
          changed = true;
        }
        continue;
      }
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
      changed = true;
    }

    const active = this.state.activeGenerationId
      ? this.state.generations[this.state.activeGenerationId]
      : null;
    if (!active || active.status === 'failed' || active.status === 'stopped') {
      if (this.state.activeGenerationId !== null) {
        changed = true;
      }
      this.state.activeGenerationId = null;
    }

    const beforePruneCount = Object.keys(this.state.generations).length;
    for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
      const pinnedGeneration = this.state.generations[generationId];
      if (
        !pinnedGeneration ||
        pinnedGeneration.status === 'failed' ||
        pinnedGeneration.status === 'stopped'
      ) {
        delete this.state.sessionPins[key];
        changed = true;
      }
    }
    this.pruneTerminalGenerations();
    return changed || Object.keys(this.state.generations).length !== beforePruneCount;
  }

  private persistState(): void {
    if (this.stateWritesFrozen) {
      return;
    }
    this.pruneTerminalGenerations();
    this.state.updatedAt = now();
    this.state.revision = (Number.isSafeInteger(this.state.revision) ? this.state.revision : 0) + 1;

    // Persist via the unified FileStorageManager (db: 'deploy', key: 'runtime-generations').
    // Legacy direct plaintext runtime-generations.json is fallback-only.
    const stateSnapshot = clonePublicState(this.state);
    void this.enqueueStateSnapshot(stateSnapshot);
  }

  private async persistStateDurably(): Promise<void> {
    if (this.stateWritesFrozen) {
      throw new Error('Supervisor state writes are frozen during handoff');
    }
    this.pruneTerminalGenerations();
    this.state.updatedAt = now();
    this.state.revision = (Number.isSafeInteger(this.state.revision) ? this.state.revision : 0) + 1;
    await this.enqueueStateSnapshot(clonePublicState(this.state));
  }

  private enqueueStateSnapshot(stateSnapshot: SupervisorState): Promise<void> {
    if (stateSnapshot.revision <= this.latestQueuedStateRevision) {
      console.warn(
        `[DeploySupervisor] Ignoring stale state snapshot revision ${stateSnapshot.revision}; latest queued revision is ${this.latestQueuedStateRevision}`
      );
      return this.stateWriteTail;
    }
    this.latestQueuedStateRevision = stateSnapshot.revision;
    const write = this.stateWriteTail.then(() => this.writeStateSnapshot(stateSnapshot));
    this.stateWriteTail = write.catch(() => undefined);
    return write;
  }

  private async writeStateSnapshot(stateSnapshot: SupervisorState): Promise<void> {
    if (stateSnapshot.revision <= this.latestCommittedStateRevision) {
      console.warn(
        `[DeploySupervisor] Ignoring stale state snapshot revision ${stateSnapshot.revision}; latest committed revision is ${this.latestCommittedStateRevision}`
      );
      return;
    }
    try {
      await this.storageManager.put('deploy', 'runtime-generations', stateSnapshot);
      this.latestCommittedStateRevision = stateSnapshot.revision;
    } catch (err) {
      console.warn(
        '[DeploySupervisor] Unified storage put failed for runtime state; using legacy plaintext fallback only for this write:',
        err
      );
      // Last-resort fallback so a storage hiccup does not lose supervisor generation state.
      try {
        fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
        const tempPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tempPath, JSON.stringify(stateSnapshot, null, 2));
        fs.renameSync(tempPath, this.statePath);
        this.latestCommittedStateRevision = stateSnapshot.revision;
      } catch (fsErr) {
        console.error('[DeploySupervisor] Even legacy fallback write failed:', fsErr);
      }
    }
  }

  private pruneTerminalGenerations(): void {
    const activeId = this.state.activeGenerationId;
    const terminalGenerations = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== activeId &&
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

  private repairMissingActiveGeneration(reason: string): RuntimeGeneration | null {
    if (this.getActiveGeneration()) {
      return this.getActiveGeneration();
    }

    const missingId = this.state.activeGenerationId;
    const fallback = this.selectLiveFallbackGeneration();
    if (!fallback) {
      if (missingId !== null) {
        this.state.activeGenerationId = null;
        this.persistState();
      }
      return null;
    }

    fallback.status = 'ready';
    fallback.drainingSince = undefined;
    this.state.activeGenerationId = fallback.id;
    console.warn(
      `[DeploySupervisor] Repaired missing active generation for ${reason}; activeGenerationId ${missingId ?? 'null'} -> ${fallback.id}`
    );
    this.persistState();
    return fallback;
  }

  private selectLiveFallbackGeneration(excludeId?: string): RuntimeGeneration | null {
    const candidates = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== excludeId &&
          generation.status !== 'failed' &&
          generation.status !== 'stopped' &&
          isGenerationEligibleForFallback(generation) &&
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
    // Promotion publishes a generation-scoped SDK socket. If the promoted
    // generation later fails, leaving sdk-ipc.json pointed at its removed
    // socket makes every new MCP/SDK client fail even though this fallback is
    // healthy. Move the stable discovery document with the routing decision.
    this.publishActiveGenerationSdkConfig(fallback, 'fallback activation');
    console.warn(
      `[DeploySupervisor] Activated fallback generation ${fallback.id} after ${reason}; avoided activeGenerationId=null`
    );
    return true;
  }

  private publishActiveGenerationSdkConfig(generation: RuntimeGeneration, reason: string): void {
    try {
      publishLocalSdkConfigForGeneration(generation.id, generation.appPath);
    } catch (error) {
      console.warn(
        `[DeploySupervisor] Failed to publish SDK IPC config for active generation ${generation.id} during ${reason}:`,
        error
      );
    }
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
    return selectAvailableRuntimeGenerationPortPair({
      baseMainPort,
      baseRemotePort,
      usedPorts: used,
      isPortOccupied: port => listListeningPidsForPort(port).length > 0,
    });
  }

  private async spawnGeneration(options: {
    id?: string;
    appPath: string;
    mainPort?: number;
    remotePort?: number;
  }): Promise<RuntimeGeneration> {
    const requestedPorts =
      options.mainPort && options.remotePort
        ? { mainPort: options.mainPort, remotePort: options.remotePort }
        : null;
    const requestedPortsOccupied = Boolean(
      requestedPorts &&
      (listListeningPidsForPort(requestedPorts.mainPort).length > 0 ||
        listListeningPidsForPort(requestedPorts.remotePort).length > 0)
    );
    const ports = requestedPorts && !requestedPortsOccupied ? requestedPorts : this.nextPortPair();
    if (requestedPorts && requestedPortsOccupied) {
      console.warn(
        `[DeploySupervisor] Requested generation ports ${requestedPorts.mainPort}/${requestedPorts.remotePort} are owned outside supervisor state; using ${ports.mainPort}/${ports.remotePort}`
      );
    }
    const id = options.id || `gen-${Date.now().toString(36)}`;
    const appPath = options.appPath || this.appPath;
    assertLaunchableAppPath(appPath);
    const executablePath = resolveAppExecutable(appPath);
    const runtimeRoot = resolveRuntimeRootForAppPath(appPath);
    const bundledPackageResourcesRoot = resolveBundledPackageResourcesRootForAppPath(
      appPath,
      runtimeRoot
    );
    const args = process.argv.filter(
      arg =>
        arg !== '--aglit-runtime-supervisor' && !arg.startsWith('--js-flags=--max-old-space-size=')
    );
    // Packaged Electron defaults to roughly 2 GB of V8 old space even with no explicit flag.
    // Keep candidate parity with the currently stable managed generation until the heavy
    // application bootstrap is split from the stream host.
    args.push('--js-flags=--max-old-space-size=4096');
    const managedRuntime = isManagedRuntimeSupervisor();
    const managedDeviceId = getManagedRemoteAccessDeviceId();
    const managedDeviceName = getManagedRemoteAccessDeviceName();
    const niceValue = getManagedGenerationNiceValue();
    const launchCommand = buildManagedGenerationLaunchCommand(executablePath, args, niceValue);
    const managedWebRtcFanoutEnv = [
      'AGLIT_WEBRTC_MEDIA_FANOUT',
      'AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL',
      'AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL',
    ].reduce<Record<string, string>>((env, key) => {
      const value = process.env[key]?.trim();
      if (value) {
        env[key] = value;
      }
      return env;
    }, {});
    const sharedUserDataPath = PathManager.getUserDataPath();
    const electronUserDataPath = path.join(
      sharedUserDataPath,
      'deploy',
      'electron-profiles',
      safeGenerationLogName(id)
    );
    const child = spawn(launchCommand.command, launchCommand.args, {
      cwd: path.dirname(executablePath),
      env: {
        ...process.env,
        AGLIT_SUPERVISED_GENERATION: '1',
        ...(managedRuntime
          ? {
              AGLIT_MANAGED_DEVICE: process.env.AGLIT_MANAGED_DEVICE || '1',
              ...(managedDeviceId
                ? {
                    AGLIT_REMOTE_ACCESS_DEVICE_ID: managedDeviceId,
                    AGLIT_MANAGED_DEVICE_ID: managedDeviceId,
                  }
                : {}),
              ...(managedDeviceName ? { AGLIT_REMOTE_ACCESS_DEVICE_NAME: managedDeviceName } : {}),
              ...(process.env.AGLIT_MANAGED_REQUIRE_TWO_FACTOR != null
                ? {
                    AGLIT_MANAGED_REQUIRE_TWO_FACTOR: process.env.AGLIT_MANAGED_REQUIRE_TWO_FACTOR,
                  }
                : {}),
            }
          : {}),
        ...managedWebRtcFanoutEnv,
        AGLIT_DEPLOY_GENERATION_ID: id,
        AGLIT_ALLOW_MULTIPLE_INSTANCES: '1',
        AGLIT_MANAGED_APP_PATH: appPath,
        AGLIT_RUNTIME_ROOT: runtimeRoot,
        // Never inherit the supervisor's immutable-generation workspace path. Each child must
        // resolve code-backed workspace agents/tasks from the same app bundle it is executing.
        AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT: bundledPackageResourcesRoot,
        AGLIT_RUNTIME_SUPERVISOR_HOST: this.host === '0.0.0.0' ? '127.0.0.1' : this.host,
        AGLIT_RUNTIME_SUPERVISOR_PORT: String(this.stableRemotePort),
        AGLIT_SDK_TRANSPORT: 'http',
        AGLIT_SDK_HTTP_BASE_URL: `http://127.0.0.1:${this.stableRemotePort}`,
        PYTHONDONTWRITEBYTECODE: process.env.PYTHONDONTWRITEBYTECODE || '1',
        // Force all supervised generations to use the *exact same* userData root as the supervisor.
        // This makes FileStorageManager (and thus 'security/remoteAccess' for RemoteSessionService)
        // point to the identical directory/file for all generations. Remote E2E sessions and their
        // key material (encryptionServerPrivateKey etc.) are therefore read from the *same file store*
        // by the new generation on startup — no explicit "migrate" of keys is required at promote time.
        // Sessions can route to whichever generation is active after promote. The old generation
        // receives only the supervisor's fixed swap grace before it is stopped.
        AGLIT_USER_DATA_PATH: sharedUserDataPath,
        AGLIT_ELECTRON_USER_DATA_PATH: electronUserDataPath,
        SERVER_PORT: String(ports.mainPort),
        REMOTE_ACCESS_SERVER_PORT: String(ports.remotePort),
        REMOTE_CHAT_PORT: String(ports.remotePort + 1),
        REMOTE_WEBHOOK_PORT: String(ports.remotePort + 2),
        ELECTRON_BRIDGE_PORT: String(ports.remotePort + 3),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const generationLogs = getGenerationLogPaths(id);
    fs.mkdirSync(path.dirname(generationLogs.stdoutPath), { recursive: true });
    const stdoutLog = fs.createWriteStream(generationLogs.stdoutPath, { flags: 'a' });
    const stderrLog = fs.createWriteStream(generationLogs.stderrPath, { flags: 'a' });
    const logHeader = `[${new Date().toISOString()}] generation=${id} pid=${child.pid ?? 'unknown'} appPath=${appPath} mainPort=${ports.mainPort} remotePort=${ports.remotePort}\n`;
    stdoutLog.write(logHeader);
    stderrLog.write(logHeader);
    child.stderr?.setEncoding('utf8');
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      stdoutLog.write(String(chunk));
      String(chunk)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach(line => console.log(`[DeploySupervisor:${id}] ${line}`));
    });
    child.stderr?.on('data', chunk => {
      stderrLog.write(String(chunk));
      String(chunk)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach(line => console.warn(`[DeploySupervisor:${id}] ${line}`));
    });
    child.on('exit', (code, signal) => {
      const exitLine = `[${new Date().toISOString()}] child exit code=${code ?? 'null'} signal=${signal ?? 'null'}\n`;
      stdoutLog.end(exitLine);
      stderrLog.end(exitLine);
      this.handleGenerationExit(id, code, signal);
    });
    child.on('error', error => {
      const errorLine = `[${new Date().toISOString()}] child spawn error: ${error.message}\n`;
      stdoutLog.end(errorLine);
      stderrLog.end(errorLine);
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

    this.clearRoutingPinsForGeneration(id);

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

  private async ensureActiveGeneration(
    reason: string,
    options: { resetRestartLimiter?: boolean } = {}
  ): Promise<void> {
    if (this.isClosing || this.getActiveGeneration()) {
      return;
    }
    if (this.repairMissingActiveGeneration(reason)) {
      return;
    }
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }

    if (options.resetRestartLimiter) {
      this.activeRestartAttempts = [];
    }
    this.lastMissingActiveRecoveryAt = now();
    let recoveryGenerationId: string | null = null;
    const recoveryBaselineActiveId = this.state.activeGenerationId;
    this.activeRecoveryPromise = (async () => {
      const seed = this.selectRecoverySeedGeneration();
      const recoveryAppPath = shouldInstallManagedAppViaCanonicalPath(this.appPath, this.appPath)
        ? this.appPath
        : seed?.appPath || this.appPath;
      await prewarmRuntimeBundleForRecovery(recoveryAppPath);
      const generation = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}-recovery`,
        appPath: recoveryAppPath,
        mainPort:
          seed?.mainPort ??
          this.options.firstGenerationMainPort ??
          readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_MAIN_PORT', DEFAULT_MAIN_PORT),
        remotePort:
          seed?.remotePort ??
          this.options.firstGenerationRemotePort ??
          readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_REMOTE_PORT', DEFAULT_REMOTE_PORT),
      });
      recoveryGenerationId = generation.id;
      await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
      await this.verifyDesktopCaptureReadyBeforePromotion(
        generation.id,
        this.state.activeGenerationId
      );
      if (this.isClosing || this.state.activeGenerationId !== recoveryBaselineActiveId) {
        throw new Error(
          `Missing-active recovery ${generation.id} was superseded by ${this.state.activeGenerationId ?? 'no active generation'}`
        );
      }
      await this.promoteGeneration(generation.id);
      void this.reapDrainedGenerations();
      console.warn(
        `[DeploySupervisor] Recovered missing active generation for ${reason}: ${generation.id}`
      );
    })()
      .catch(error => {
        if (recoveryGenerationId && this.state.activeGenerationId !== recoveryGenerationId) {
          const failedGeneration = this.failGeneration(recoveryGenerationId, error);
          const failedChild = this.children.get(recoveryGenerationId);
          return terminateProcessTree(failedChild?.pid || failedGeneration?.pid)
            .then(() => {
              this.children.delete(recoveryGenerationId as string);
              return removePathRecursive(
                path.join(
                  PathManager.getUserDataPath(),
                  'deploy',
                  'electron-profiles',
                  safeGenerationLogName(recoveryGenerationId as string)
                )
              );
            })
            .then(() => {
              console.warn(
                `[DeploySupervisor] Failed to recover missing active generation for ${reason}:`,
                error
              );
            });
        }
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
    if (this.repairMissingActiveGeneration(reason)) {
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
    // The public alias terminates at this supervisor and can remain healthy while the promoted
    // generation's own event loops are completely wedged. A live PID and a green alias therefore
    // cannot override failed main + remote localhost probes. Doing so routed every MCP, SDK, and
    // remote request into a black hole indefinitely.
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

    const isRemoteFailure = health.remoteOk === false;
    const isRemoteOnlyFailure = isRemoteFailure && health.mainOk === true;
    const previous = this.activeHealthFailures.get(failedGeneration.id);
    const next =
      previous && currentTime - previous.firstAt <= ACTIVE_GENERATION_HEALTH_FAILURE_WINDOW_MS
        ? { count: previous.count + 1, firstAt: previous.firstAt, lastAt: currentTime }
        : { count: 1, firstAt: currentTime, lastAt: currentTime };
    this.activeHealthFailures.set(failedGeneration.id, next);

    const effectiveThreshold = isRemoteOnlyFailure
      ? ACTIVE_GENERATION_REMOTE_ONLY_HEALTH_FAILURE_RECOVERY_THRESHOLD
      : ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD;
    const minimumFailureSpanMs = isRemoteOnlyFailure
      ? ACTIVE_GENERATION_REMOTE_ONLY_HEALTH_FAILURE_MIN_SPAN_MS
      : ACTIVE_GENERATION_HEALTH_FAILURE_MIN_SPAN_MS;
    const observedFailureSpanMs = next.lastAt - next.firstAt;

    if (next.count < effectiveThreshold || observedFailureSpanMs < minimumFailureSpanMs) {
      console.warn(
        `[DeploySupervisor] Delaying active generation recovery for ${failedGeneration.id}; health failure ${next.count}/${effectiveThreshold} over ${observedFailureSpanMs}/${minimumFailureSpanMs}ms: ${health.error || 'health check failed'} (remoteFailure=${isRemoteFailure})`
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

    const activatedFallback = this.getActiveGeneration();
    if (activatedFallback && activatedFallback.id !== failedGeneration.id) {
      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; ` +
          `keeping already-activated fallback ${activatedFallback.id}`
      );
      return;
    }

    // Prefer an already-running, healthy generation over spawning another Electron runtime. This
    // restores task scheduling and request routing atomically while preserving the wedged process
    // as draining, including any provider children that still need to finish.
    const healthyFallback = await this.selectHealthyFallbackGeneration(failedGeneration.id, 'both');
    if (healthyFallback && this.state.activeGenerationId === failedGeneration.id) {
      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; promoting healthy fallback ${healthyFallback.id}`
      );
      await this.promoteGeneration(healthyFallback.id);
      failedGeneration.lastError = `demoted after ${reason}`;
      this.persistState();
      return;
    }

    // A timed-out localhost health probe is not evidence that a live Electron process is safe
    // to replace. In particular, model/provider calls deliberately outlive deploy rotations.
    // Starting another full generation while one of those calls is active multiplies memory and
    // CPU pressure, which can make the replacement miss the same probes and create a recovery
    // loop. Preserve live work (and unknown work) here; an actual child exit still takes the
    // unconditional recovery path below.
    if (isPidAlive(failedGeneration.pid)) {
      const protectedGenerations = Object.values(this.state.generations).filter(
        generation =>
          (generation.id === failedGeneration.id || generation.status === 'draining') &&
          isPidAlive(generation.pid)
      );
      const drainStatuses = await Promise.all(
        protectedGenerations.map(async generation => ({
          generation,
          status: await this.getDrainStatus(generation, ROUTING_HEALTH_TIMEOUT_MS).catch(
            () => null
          ),
        }))
      );
      const activeWorkCount = drainStatuses.reduce(
        (total, item) => total + (item.status ? countRuntimeActiveWork(item.status) : 0),
        0
      );
      if (activeWorkCount > 0) {
        this.activeHealthFailures.delete(failedGeneration.id);
        console.warn(
          `[DeploySupervisor] Preserving ${activeWorkCount} provider/task/tool operation(s) in ` +
            `unhealthy generation ${failedGeneration.id} while starting a healthy replacement`
        );
      }
    }

    const existingStartingGeneration = Object.values(this.state.generations).find(
      generation =>
        generation.id !== failedGeneration.id &&
        generation.status === 'starting' &&
        (!generation.pid || isPidAlive(generation.pid))
    );
    if (existingStartingGeneration) {
      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; ` +
          `waiting for existing recovery ${existingStartingGeneration.id} instead of spawning another runtime`
      );
      return;
    }

    let replacementGenerationId: string | null = null;
    const recoveryBaselineActiveId = this.state.activeGenerationId;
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

      await prewarmRuntimeBundleForRecovery(failedGeneration.appPath || this.appPath);

      const current = this.getActiveGeneration();
      if (current && current.id !== failedGeneration.id) {
        console.warn(
          `[DeploySupervisor] Keeping fallback ${current.id} online while restarting ${failedGeneration.id}`
        );
      }

      const replacement = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}-recovery`,
        // Restart from the exact immutable bundle that produced the failed generation.
        // The canonical app can already contain a newer candidate during rollout, so
        // substituting it here can restart different bytes and break the fallback handoff.
        appPath: failedGeneration.appPath || this.appPath,
      });
      replacementGenerationId = replacement.id;
      await this.waitForGenerationReady(replacement.id, PROMOTE_TIMEOUT_MS);
      await this.verifyDesktopCaptureReadyBeforePromotion(
        replacement.id,
        this.state.activeGenerationId
      );
      if (this.isClosing || this.state.activeGenerationId !== recoveryBaselineActiveId) {
        throw new Error(
          `Active recovery ${replacement.id} was superseded by ${this.state.activeGenerationId ?? 'no active generation'}`
        );
      }
      await this.promoteGeneration(replacement.id);
      failedGeneration.lastError = `replaced after ${reason}`;
      // Promotion demotes the previous runtime and gives its already in-flight connections the
      // same fixed swap grace used by every deployment transition.
      this.persistState();
      void this.reapDrainedGenerations();
      console.warn(
        `[DeploySupervisor] Restarted active generation ${failedGeneration.id} as ${replacement.id}`
      );
    })()
      .catch(error => {
        if (replacementGenerationId && this.state.activeGenerationId !== replacementGenerationId) {
          const failedGeneration = this.failGeneration(replacementGenerationId, error);
          const failedChild = this.children.get(replacementGenerationId);
          return terminateProcessTree(failedChild?.pid || failedGeneration?.pid)
            .then(() => {
              this.children.delete(replacementGenerationId as string);
              return removePathRecursive(
                path.join(
                  PathManager.getUserDataPath(),
                  'deploy',
                  'electron-profiles',
                  safeGenerationLogName(replacementGenerationId as string)
                )
              );
            })
            .then(() => {
              console.warn('[DeploySupervisor] Failed to restart active generation:', error);
            });
        }
        console.warn('[DeploySupervisor] Failed to restart active generation:', error);
      })
      .finally(() => {
        this.activeRecoveryPromise = null;
      });

    return this.activeRecoveryPromise;
  }

  private async movePathReplacing(sourcePath: string, destinationPath: string): Promise<void> {
    await removePathRecursive(destinationPath);
    try {
      await fs.promises.rename(sourcePath, destinationPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EXDEV') {
        throw error;
      }
      await copyPathRecursive(sourcePath, destinationPath);
      await removePathRecursive(sourcePath);
    }
  }

  private async pathExists(candidatePath: string): Promise<boolean> {
    try {
      await fs.promises.access(candidatePath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      throw error;
    }
  }

  private async swapPathsAtomically(firstPath: string, secondPath: string): Promise<void> {
    if (process.platform !== 'darwin') {
      throw new Error('Atomic managed app directory swaps are only supported on macOS');
    }
    const script = `
import ctypes
import os
import sys

AT_FDCWD = -2
RENAME_SWAP = 0x00000002
libc = ctypes.CDLL(None, use_errno=True)
renameatx_np = libc.renameatx_np
renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
renameatx_np.restype = ctypes.c_int
left = os.fsencode(sys.argv[1])
right = os.fsencode(sys.argv[2])
if renameatx_np(AT_FDCWD, left, AT_FDCWD, right, RENAME_SWAP) != 0:
    error_number = ctypes.get_errno()
    raise OSError(error_number, os.strerror(error_number), sys.argv[1], sys.argv[2])
`;
    await runProcess('/usr/bin/python3', ['-c', script, firstPath, secondPath], {
      timeoutMs: 30_000,
    });
  }

  private async prepareGenerationAppPath(
    requestedAppPath: string,
    generationId: string,
    options: PrepareGenerationAppPathOptions = {}
  ): Promise<PreparedGenerationApp> {
    const deployRoot = resolveDeployRootForAppPath(this.appPath);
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
    await fs.promises.mkdir(backupRoot, { recursive: true });
    await fs.promises.mkdir(path.dirname(immutableGenerationPath), { recursive: true });
    await removePathRecursive(incomingPath);
    await removePathRecursive(backupPath);
    await removePathRecursive(immutableGenerationPath);

    const isCanonicalManagedApp = shouldInstallManagedAppViaCanonicalPath(
      requestedAppPath,
      this.appPath
    );
    const isolatedManagedStagePath = path.join(
      deployRoot,
      `${safeGenerationId}.stage`,
      path.basename(this.appPath)
    );
    const canConsumeIsolatedManagedStage =
      options.preserveCanonicalApp === true &&
      normalizePathForCompare(requestedAppPath) ===
        normalizePathForCompare(isolatedManagedStagePath);
    if (canConsumeIsolatedManagedStage) {
      // The managed deployer created this generation-specific bundle solely for this promotion.
      // The active generation runs from a different immutable path, so retaining a duplicate gives
      // rollback no additional safety. Rename it into place on the same deploy volume and let
      // movePathReplacing retain its cross-volume copy fallback for nonstandard installations.
      await this.movePathReplacing(requestedAppPath, immutableGenerationPath);
    } else if (isCanonicalManagedApp && !options.preserveCanonicalApp) {
      await this.movePathReplacing(requestedAppPath, incomingPath);
      await this.movePathReplacing(incomingPath, immutableGenerationPath);
    } else {
      await copyPathRecursive(requestedAppPath, immutableGenerationPath);
    }

    const shouldReplaceCanonicalApp =
      isCanonicalManagedApp || shouldInstallManagedAppViaCanonicalPath(this.appPath, this.appPath);
    let committed = false;
    return {
      appPath: immutableGenerationPath,
      commit: async () => {
        committed = true;
        if (!shouldReplaceCanonicalApp) {
          return;
        }
        await removePathRecursive(backupPath);
        try {
          await fs.promises.access(this.appPath);
          await this.movePathReplacing(this.appPath, backupPath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== 'ENOENT') {
            throw error;
          }
        }
        try {
          await copyPathRecursive(immutableGenerationPath, this.appPath);
        } catch (error) {
          await removePathRecursive(this.appPath);
          try {
            await fs.promises.access(backupPath);
            await this.movePathReplacing(backupPath, this.appPath);
          } catch (restoreError) {
            const code = (restoreError as NodeJS.ErrnoException)?.code;
            if (code !== 'ENOENT') {
              throw restoreError;
            }
          }
          throw error;
        }
      },
      rollback: async () => {
        if (committed) {
          try {
            await fs.promises.access(backupPath);
            await removePathRecursive(this.appPath);
            await this.movePathReplacing(backupPath, this.appPath);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code;
            if (code !== 'ENOENT') {
              throw error;
            }
          }
        }
        await removePathRecursive(immutableGenerationPath);
        await removePathRecursive(path.dirname(immutableGenerationPath));
        await removePathRecursive(incomingPath);
      },
    };
  }

  private async prepareCanonicalAppReplacement(
    requestedAppPath: string,
    generationId: string
  ): Promise<PreparedGenerationApp> {
    const deployRoot = resolveDeployRootForAppPath(this.appPath);
    const backupRoot = path.join(deployRoot, 'backups');
    const safeGenerationId = generationId.replace(/[^A-Za-z0-9._-]+/g, '-');
    const backupPath = path.join(backupRoot, `Aglit AI-${safeGenerationId}.pre-promote.app`);
    const incomingPath = path.join(deployRoot, `${safeGenerationId}.canonical-incoming.app`);
    await fs.promises.mkdir(backupRoot, { recursive: true });
    await removePathRecursive(backupPath);
    await removePathRecursive(incomingPath);
    const sourceIsCanonical =
      normalizePathForCompare(requestedAppPath) === normalizePathForCompare(this.appPath);

    // Stage the complete replacement before touching the live path. Chromium can restart its
    // network/GPU helpers at any time, and those restarts fail fatally if the canonical app bundle
    // disappears during a multi-minute copy.
    if (!sourceIsCanonical) {
      await copyPathRecursive(requestedAppPath, incomingPath);
      assertLaunchableAppPath(incomingPath);
    }

    let committed = false;
    return {
      appPath: this.appPath,
      commit: async () => {
        committed = true;
        // A same-build verification/recovery rotation may intentionally request the
        // already-installed canonical bundle. It still needs a fresh generation,
        // but there is nothing to install. Moving the bundle to backup first would
        // also move the source and make the subsequent copy fail with ENOENT.
        if (sourceIsCanonical) {
          assertLaunchableAppPath(this.appPath);
          return;
        }
        assertLaunchableAppPath(this.appPath);
        try {
          await this.swapPathsAtomically(this.appPath, incomingPath);
          await this.movePathReplacing(incomingPath, backupPath);
        } catch (error) {
          // If the swap succeeded but archiving the old bundle failed, restore it without ever
          // leaving the canonical path absent.
          if (await this.pathExists(incomingPath)) {
            await this.swapPathsAtomically(this.appPath, incomingPath).catch(() => undefined);
          }
          throw error;
        }
      },
      rollback: async () => {
        if (sourceIsCanonical) {
          return;
        }
        if (committed) {
          try {
            await fs.promises.access(backupPath);
            await this.swapPathsAtomically(this.appPath, backupPath);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code;
            if (code !== 'ENOENT') {
              throw error;
            }
          }
        }
        await removePathRecursive(backupPath);
        await removePathRecursive(incomingPath);
      },
    };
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
      const [mainProbe, remoteProbe] = await Promise.all([
        fetchGenerationIdentity(
          [`http://127.0.0.1:${generation.mainPort}/health`],
          generation.id,
          timeoutMs
        ),
        fetchGenerationIdentity(
          [
            `http://127.0.0.1:${generation.remotePort}/remote-access/api/health?minimal=1`,
            `http://127.0.0.1:${generation.remotePort}/health`,
          ],
          generation.id,
          timeoutMs
        ),
      ]);
      const mainOk = mainProbe.ok;
      const remoteOk = remoteProbe.ok;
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
        mainGenerationId: mainProbe.generationId,
        remoteGenerationId: remoteProbe.generationId,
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
                : [mainProbe.error, remoteProbe.error].filter(Boolean).join('; '),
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
      if (generation.status === 'failed' || generation.status === 'stopped') {
        throw new Error(generation.lastError || `Generation ${id} stopped before becoming healthy`);
      }
      if (generation.pid && !isPidAlive(generation.pid)) {
        generation.status = 'failed';
        generation.stoppedAt = now();
        generation.lastError = generation.lastError || 'Generation process exited before health';
        this.children.delete(id);
        this.persistState();
        throw new Error(generation.lastError);
      }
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
    // Do not terminate a failed runtime here. It may still own a live provider CLI and its MCP
    // stdio bridge. Recovery promotes a replacement runtime; the normal reaper retires this one
    // only after the provider process has exited on its own.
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

  private async promoteGeneration(id: string): Promise<void> {
    const next = this.state.generations[id];
    if (!next) {
      throw new Error(`Generation not found: ${id}`);
    }
    if (this.retiringGenerationIds.has(id)) {
      throw new Error(`Generation ${id} is already being retired and cannot be promoted`);
    }
    const previous = this.getActiveGeneration();
    if (previous && previous.id !== id && previous.status !== 'stopped') {
      previous.status = 'draining';
      previous.drainingSince = now();
      previous.requiresReplacementWebRtcPeer =
        (previous.connectedWebRtcPeerSessionIds?.length ?? 0) > 0;
    }
    next.status = 'ready';
    next.promotedAt = now();
    const previousIdForTracking = this.state.activeGenerationId;
    this.state.activeGenerationId = id;
    if (previousIdForTracking && previousIdForTracking !== id) {
      this.previousActiveGenerationId = previousIdForTracking;
      this.lastPromoteTimestamp = now();
    }
    await this.persistStateDurably();
    this.publishActiveGenerationSdkConfig(next, 'promotion');
    void this.refreshManagedChromeExtension(
      path.join(next.appPath, 'Contents', 'Resources', 'chrome-extension')
    ).catch(error => {
      console.warn(
        `[DeploySupervisor] Failed to refresh the managed Chrome extension for generation ${next.id}:`,
        error
      );
    });

    if (previous && previous.id !== id) {
      setTimeout(() => {
        void this.reapDrainedGenerations();
      }, GENERATION_SWAP_GRACE_MS).unref?.();
    }
  }

  /**
   * Called by a gen via control POST /report-desktop-ready or internally when its first
   * remote-desktop webrtc host starts successfully without error.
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

  markWebRtcPeerState(
    generationId: string,
    sessionId: string,
    connectionState: 'connected' | 'disconnected' | 'failed' | 'closed'
  ): void {
    const generation = this.state.generations[generationId];
    if (!generation || !sessionId) {
      return;
    }
    const connected = new Set(generation.connectedWebRtcPeerSessionIds ?? []);
    if (connectionState === 'connected') {
      connected.add(sessionId);
      generation.desktopCaptureReady = true;
      for (const key of buildRoutingPinKeysForId(sessionId)) {
        this.state.sessionPins[key] = generation.id;
      }
      if (generation.id === this.state.activeGenerationId) {
        for (const retired of Object.values(this.state.generations)) {
          if (
            retired.id !== generation.id &&
            retired.status === 'draining' &&
            retired.requiresReplacementWebRtcPeer === true &&
            retired.connectedWebRtcPeerSessionIds?.includes(sessionId)
          ) {
            retired.requiresReplacementWebRtcPeer = false;
          }
        }
      }
    } else {
      connected.delete(sessionId);
      this.clearRoutingPinsForGeneration(generation.id, buildRoutingPinKeysForId(sessionId));
    }
    generation.connectedWebRtcPeerSessionIds = [...connected];
    this.persistState();
    console.log(
      `[DeploySupervisor] WebRTC peer ${sessionId} reported ${connectionState} for gen ${generationId}`
    );
  }

  private clearDesktopCaptureReady(generation: RuntimeGeneration, reason: string): void {
    if (generation.desktopCaptureReady !== true) {
      return;
    }
    generation.desktopCaptureReady = false;
    generation.desktopCaptureProbeFailureCount = 0;
    this.persistState();
    console.warn(
      `[DeploySupervisor] Cleared stale desktop capture readiness for gen ${generation.id}: ${reason}`
    );
  }

  private recordLiveDesktopCaptureProbe(generation: RuntimeGeneration, ready: boolean): boolean {
    if (ready) {
      const readinessChanged = generation.desktopCaptureReady !== true;
      const failureCountChanged = Boolean(generation.desktopCaptureProbeFailureCount);
      generation.desktopCaptureReady = true;
      generation.desktopCaptureProbeFailureCount = 0;
      if (readinessChanged || failureCountChanged) {
        this.persistState();
      }
      if (readinessChanged) {
        console.log(
          `[DeploySupervisor] Desktop capture readiness recovered from live probe for ${generation.id}`
        );
      }
      return true;
    }
    generation.desktopCaptureProbeFailureCount =
      (generation.desktopCaptureProbeFailureCount ?? 0) + 1;
    if (generation.desktopCaptureProbeFailureCount < 3) {
      this.persistState();
      console.warn(
        `[DeploySupervisor] Desktop capture readiness probe timed out for ${generation.id} ` +
          `(${generation.desktopCaptureProbeFailureCount}/3); preserving ready routing state`
      );
      return true;
    }
    this.clearDesktopCaptureReady(
      generation,
      'three consecutive live desktop capture routing probes failed'
    );
    return false;
  }

  private async promoteGenerationWithRollback(id: string): Promise<PromotionOutcome> {
    const previousId = this.state.activeGenerationId;
    const liveProviderAgentIds = await this.resolveLiveProviderMcpCanaryAgentIds(previousId);
    await this.verifyCandidateGenerationRouting(id, CANDIDATE_VERIFY_TIMEOUT_MS);
    await this.verifyCandidateMcp(id, undefined, 'candidate', liveProviderAgentIds);
    await this.verifyPublicCandidateCanary(id, PUBLIC_CANARY_VERIFY_TIMEOUT_MS);
    await this.verifyDesktopCaptureReadyBeforePromotion(id, previousId);
    await this.promoteGeneration(id);
    try {
      await this.verifyCandidateMcp(
        id,
        this.stableRemotePort,
        'post-promotion',
        liveProviderAgentIds
      );
      // Promotion is only complete after the canonical runtime proves that a newly spawned
      // helper can capture a real frame. A helper warmed before the bundle swap can otherwise
      // leave the generation marked ready even though its next capture fails TCC.
      await this.verifyDesktopCaptureReadyAfterPromotion(id);
      await this.verifyActiveGenerationRouting(id, ROUTED_VERIFY_TIMEOUT_MS);
      return {
        requestedGenerationId: id,
        activeGenerationId: this.state.activeGenerationId,
        activeGeneration: this.state.activeGenerationId
          ? this.state.generations[this.state.activeGenerationId]
          : undefined,
        requestedGeneration: this.state.generations[id],
      };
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
            this.publishActiveGenerationSdkConfig(previous, 'promotion rollback');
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
            this.publishActiveGenerationSdkConfig(previous, 'promotion rollback recovery');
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

  private async verifyCandidateMcp(
    id: string,
    targetPort?: number,
    phase: 'candidate' | 'post-promotion' = 'candidate',
    agentIds: string[] = ['root-agent']
  ): Promise<void> {
    for (const agentId of [...new Set(['root-agent', ...agentIds])]) {
      await this.verifyCandidateMcpForAgent(id, agentId, targetPort, phase);
    }
  }

  private async resolveLiveProviderMcpCanaryAgentIds(
    generationId: string | null
  ): Promise<string[]> {
    if (!generationId) return ['root-agent'];
    const generation = this.state.generations[generationId];
    if (!generation || !this.isGenerationRoutable(generation)) return ['root-agent'];

    const drainStatus = await this.getDrainStatus(generation, ROUTING_HEALTH_TIMEOUT_MS).catch(
      () => null
    );
    const providerSessionIds = [...new Set(drainStatus?.activeProviderSessionIds ?? [])].filter(
      sessionId => typeof sessionId === 'string' && sessionId.trim().length > 0
    );
    if (providerSessionIds.length === 0) return ['root-agent'];

    const agentsRoot = path.join(PathManager.getUserDataPath(), 'agents');
    let agentIds: string[] = [];
    try {
      agentIds = fs
        .readdirSync(agentsRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
    } catch (error) {
      console.warn(
        '[DeploySupervisor] Could not enumerate live provider agents for MCP canary:',
        error instanceof Error ? error.message : String(error)
      );
      return ['root-agent'];
    }

    const owners = new Set<string>(['root-agent']);
    for (const sessionId of providerSessionIds) {
      for (const agentId of agentIds) {
        if (
          fs.existsSync(
            path.join(agentsRoot, agentId, 'sessions', sessionId, 'session-config.json')
          )
        ) {
          owners.add(agentId);
          break;
        }
      }
    }
    return [...owners];
  }

  private async verifyCandidateMcpForAgent(
    id: string,
    agentId: string,
    targetPort?: number,
    phase: 'candidate' | 'post-promotion' = 'candidate'
  ): Promise<void> {
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }
    const resourcesDirectory = path.join(generation.appPath, 'Contents', 'Resources');
    const packagedRuntime = ['app.asar.unpacked', 'app']
      .map(resourceName => {
        const resourcesRoot = path.join(resourcesDirectory, resourceName);
        return {
          resourcesRoot,
          nodePath: path.join(resourcesRoot, 'dist-electron', 'runtime', 'node'),
          mcpServerPath: path.join(
            resourcesRoot,
            'dist-electron',
            'desktop-app',
            'standalone',
            'mcp-stdio-server.js'
          ),
        };
      })
      .find(
        candidate => fs.existsSync(candidate.nodePath) && fs.existsSync(candidate.mcpServerPath)
      );
    if (!packagedRuntime) {
      throw new Error(`Generation ${id} is missing its packaged MCP runtime`);
    }
    const { resourcesRoot, nodePath, mcpServerPath } = packagedRuntime;
    const mcpTargetPort = targetPort ?? generation.mainPort;

    const child = spawn(
      nodePath,
      [
        mcpServerPath,
        '--agent-id',
        agentId,
        '--session-id',
        `deploy-mcp-canary-${id}-${agentId}`,
        '--deploy-canary',
      ],
      {
        env: {
          ...process.env,
          AGLIT_AGENT_CONFIG: JSON.stringify({
            displayName: 'Deploy MCP Canary',
            toolIds: ['p1_system'],
          }),
          AGLIT_ENABLE_MCP_FILE_LOG: '0',
          AGLIT_RUNTIME_SUPERVISOR_PORT: String(mcpTargetPort),
          AGLIT_SDK_HTTP_BASE_URL: `http://127.0.0.1:${mcpTargetPort}`,
          AGLIT_SDK_TRANSPORT: 'http',
          AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
          NODE_ENV: 'production',
          NODE_PATH: [
            // Runtime-only bundles keep JavaScript in app.asar.unpacked while Electron's
            // platform-native optional dependencies (notably Sharp) remain in app/node_modules.
            // A fresh MCP must see both roots or it can initialize from source successfully but
            // crash before its first protocol response when the native module is required.
            path.join(resourcesDirectory, 'app', 'node_modules'),
            path.join(resourcesDirectory, 'app.asar.unpacked', 'node_modules'),
            path.join(defaultAppPath(), 'Contents', 'Resources', 'app', 'node_modules'),
            process.env.NODE_PATH,
          ]
            .filter((entry): entry is string => Boolean(entry))
            .join(path.delimiter),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
    const pending = new Map<
      number,
      { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
    >();
    let stdoutBuffer = '';
    let stderr = '';
    const rejectPending = (error: Error): void => {
      for (const request of pending.values()) request.reject(error);
      pending.clear();
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdoutBuffer += String(chunk);
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line) as Record<string, unknown>;
          const responseId = typeof message.id === 'number' ? message.id : null;
          if (responseId === null) continue;
          const request = pending.get(responseId);
          if (!request) continue;
          pending.delete(responseId);
          request.resolve(message);
        } catch {
          // Ignore non-protocol stdout. The packaged server is expected to keep diagnostics on stderr.
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr = `${stderr}${String(chunk)}`.slice(-4_000);
    });
    child.once('error', error => rejectPending(error));
    child.once('exit', (code, signal) => {
      rejectPending(
        new Error(`Candidate MCP exited before verification (code=${code}, signal=${signal})`)
      );
    });

    let nextId = 1;
    const request = (method: string, params: Record<string, unknown> = {}) => {
      const requestId = nextId++;
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`);
      });
    };
    const withMcpTimeout = <T>(promise: Promise<T>, label: string): Promise<T> =>
      Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${MCP_CANARY_VERIFY_TIMEOUT_MS}ms`)),
            MCP_CANARY_VERIFY_TIMEOUT_MS
          );
          timer.unref?.();
        }),
      ]);

    try {
      const initialized = await withMcpTimeout(
        request('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'aglit-deploy-mcp-canary', version: '1.0.0' },
        }),
        'Candidate MCP initialize'
      );
      if (initialized.error) {
        throw new Error(`Candidate MCP initialize failed: ${JSON.stringify(initialized.error)}`);
      }
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
      );
      const listed = await withMcpTimeout(request('tools/list'), 'Candidate MCP tools/list');
      const tools =
        (listed.result as { tools?: Array<{ name?: string }> } | undefined)?.tools ?? [];
      if (!tools.some(tool => tool.name === 'p1_system')) {
        throw new Error('Candidate MCP tools/list did not expose p1_system');
      }
      const called = await withMcpTimeout(
        request('tools/call', {
          name: 'p1_system',
          arguments: {
            action: 'computer_metrics',
            x_aglit_ai_tool_reason: 'Verifying candidate MCP before deploy promotion',
          },
        }),
        'Candidate MCP read-only tool call'
      );
      const callResult = called.result as { isError?: boolean } | undefined;
      if (called.error || callResult?.isError) {
        throw new Error(
          `Candidate MCP read-only tool call failed: ${JSON.stringify(called.error ?? called.result)}`
        );
      }
      console.log(`[DeploySupervisor] MCP verified for ${id} (${phase}, agent=${agentId})`);
    } catch (error) {
      const detail = stderr.trim().split('\n').slice(-8).join(' | ');
      throw new Error(
        `MCP verification failed for ${id} (${phase}, agent=${agentId}): ${
          error instanceof Error ? error.message : String(error)
        }${detail ? ` (${detail})` : ''}`
      );
    } finally {
      child.stdin.destroy();
      child.kill('SIGTERM');
    }
  }

  private async verifyDesktopCaptureReadyAfterPromotion(id: string): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }
    const publisherStatus = this.options.persistentPublisherLifecycle?.getStatus();
    if (publisherStatus?.alive === true) {
      // The stable supervisor owns ScreenCaptureKit and WebRTC publication. Runtime
      // generations only serve APIs/UI, so restarting a generation-local helper here
      // competes with the live publisher and can make a healthy zero-downtime deploy fail.
      this.markDesktopCaptureReady(id);
      return;
    }
    this.clearDesktopCaptureReady(generation, 'requiring a fresh canonical helper after promotion');
    const timeoutMs = readPositiveIntEnv(
      DESKTOP_CAPTURE_READY_GATE_TIMEOUT_ENV,
      DESKTOP_CAPTURE_READY_VERIFY_TIMEOUT_MS
    );
    if (!(await this.probeGenerationDesktopCaptureReady(generation, timeoutMs, true))) {
      throw new Error(
        `Generation ${id} could not capture a desktop frame with a fresh helper after promotion`
      );
    }
    this.markDesktopCaptureReady(id);
  }

  private async verifyDesktopCaptureReadyBeforePromotion(
    id: string,
    previousId: string | null
  ): Promise<void> {
    if (process.platform !== 'darwin' || previousId === id) {
      return;
    }

    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }

    const publisherStatus = this.options.persistentPublisherLifecycle?.getStatus();
    if (publisherStatus?.alive === true) {
      // Capture no longer belongs to the replaceable generation. Preserve the
      // supervisor-owned publisher across the API/UI rotation and gate the candidate
      // on its own health/public canary checks instead.
      this.markDesktopCaptureReady(id);
      return;
    }

    const timeoutMs = readPositiveIntEnv(
      DESKTOP_CAPTURE_READY_GATE_TIMEOUT_ENV,
      DESKTOP_CAPTURE_READY_VERIFY_TIMEOUT_MS
    );
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      const remainingMs = Math.max(1, deadline - now());
      // The managed macOS cold-capture gate owns a 60-second budget. Passing only
      // half of it caused the helper to be restarted at 25-30 seconds and made the
      // eventual candidate cleanup look like a random SIGKILL.
      const probeTimeoutMs = Math.min(60_000, remainingMs);
      const probeReady = await this.probeGenerationDesktopCaptureReady(generation, probeTimeoutMs);
      if (probeReady) {
        this.markDesktopCaptureReady(id);
        return;
      }
      this.clearDesktopCaptureReady(generation, 'readiness probe failed before promotion');
      if (generation.pid && !isPidAlive(generation.pid)) {
        throw new Error(`Generation ${id} exited before desktop capture became ready`);
      }
      await sleep(Math.min(1000, Math.max(1, deadline - now())));
    }

    throw new Error(
      `Generation ${id} did not report desktop capture ready before promotion; preserving active generation ${previousId ?? 'none'}`
    );
  }

  private async probeGenerationDesktopCaptureReady(
    generation: RuntimeGeneration,
    timeoutMs: number,
    freshHelper = false
  ): Promise<boolean> {
    if (timeoutMs <= 0) {
      return false;
    }
    const probeUrl =
      `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/desktop-capture-ready?timeoutMs=${Math.max(
        1,
        Math.floor(timeoutMs)
      )}` + (freshHelper ? '&fresh=1' : '');
    const result = await fetchJsonResult<{
      success?: unknown;
      status?: unknown;
      generationId?: unknown;
      error?: unknown;
    }>(probeUrl, timeoutMs);
    const payload = result.data;
    const responderGenerationId =
      typeof payload?.generationId === 'string' && payload.generationId.trim()
        ? payload.generationId.trim()
        : null;
    const identityMatches = responderGenerationId === generation.id;
    const helperReady =
      result.ok === true &&
      identityMatches &&
      (payload?.success === true || payload?.status === 'ready');
    if (!helperReady) {
      const errorText =
        typeof payload?.error === 'string' && payload.error.trim()
          ? payload.error.trim()
          : result.error;
      console.warn(
        '[DeploySupervisor] Desktop capture readiness probe did not pass',
        JSON.stringify({
          generationId: generation.id,
          responderGenerationId,
          status: result.status,
          payloadStatus: payload?.status ?? null,
          error: errorText ?? null,
        })
      );
    }
    // The persistent publisher is supervisor-owned and starts after promotion. Requiring its
    // renderer report here creates a circular gate, so the generation-scoped helper probe is the
    // pre-promotion proof of ScreenCaptureKit and TCC readiness.
    return helperReady;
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

  private async verifyPublicCandidateCanary(id: string, timeoutMs: number): Promise<void> {
    const publicCanaryUrl = getPublicAliasCanaryUrl(id);
    if (!publicCanaryUrl) {
      return;
    }

    const deadline = now() + timeoutMs;
    let lastStatus: number | null = null;
    while (now() < deadline) {
      lastStatus = await fetchStatus(publicCanaryUrl, 5000);
      if (lastStatus === 200) {
        console.log(`[DeploySupervisor] Public canary verified for ${id} at ${publicCanaryUrl}`);
        return;
      }
      await sleep(1000);
    }

    console.error(
      `[DeploySupervisor] Public canary did not become healthy before promotion for ${id}; last status ${lastStatus ?? 'no response'}. Refusing promotion.`
    );
    void this.ensureCloudflareTunnel(
      `public canary returned ${lastStatus ?? 'no response'} before promotion`
    );
    throw new Error(
      `Generation ${id} did not pass public canary verification: returned ${lastStatus ?? 'no response'}`
    );
  }

  private async verifyActiveGenerationRouting(id: string, timeoutMs: number): Promise<void> {
    const deadline = now() + timeoutMs;
    let lastError = 'unknown';
    const publicAliasUrl = getPublicAliasHealthUrl();
    let tunnelRepairRequested = false;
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
        lastError = `public alias returned ${publicAliasStatus ?? 'no response'}`;
        if (!tunnelRepairRequested) {
          tunnelRepairRequested = true;
          console.warn(
            `[DeploySupervisor] Stable local route for ${id} is healthy while ${lastError}; requesting tunnel repair before accepting promotion.`
          );
          void this.ensureCloudflareTunnel(
            `public alias health returned ${publicAliasStatus ?? 'no response'} after promotion`
          );
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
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
    const activeGeneration = this.getActiveGeneration();
    if (activeGeneration?.lastHealth && publicAliasUrl) {
      activeGeneration.lastHealth = {
        ...activeGeneration.lastHealth,
        publicAliasOk: publicAliasStatus === 200,
        publicAliasUrl,
        publicAliasStatus,
        publicAliasCheckedAt: now(),
      };
      // Do not advance lastHealth.checkedAt here: a healthy public alias must never make stale
      // main/remote probes look fresh. Persist the alias-specific timestamp for actionable
      // telemetry while local generation health keeps its independent freshness boundary.
      this.persistState();
    }
    const processAlive = this.tunnelProcess?.pid ? isPidAlive(this.tunnelProcess.pid) : false;
    if (!processAlive && publicAliasUrl && isPublicAliasTransportReachable(publicAliasStatus)) {
      this.cloudflarePublicAliasFailures = null;
      return;
    }
    if (processAlive && (!publicAliasUrl || isPublicAliasTransportReachable(publicAliasStatus))) {
      this.cloudflarePublicAliasFailures = null;
      return;
    }

    // A public-alias probe from inside the machine can fail because hairpin routing is unavailable
    // even while the externally reachable connector is healthy. cloudflared owns its edge-session
    // reconnection; an ambiguous local timeout alone is never evidence that a live process should
    // be replaced.
    if (processAlive && publicAliasStatus === null) {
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
    const directConnectorPids = listDirectSupervisorCloudflaredConnectorPids();
    if (directConnectorPids.length > 1) {
      const currentPid =
        this.tunnelProcess?.pid && directConnectorPids.includes(this.tunnelProcess.pid)
          ? this.tunnelProcess.pid
          : null;
      const keepPid = currentPid ?? Math.max(...directConnectorPids);
      const terminated = await terminateStaleSupervisorCloudflareConnectors({ keepPid });
      console.warn(
        `[DeploySupervisor] Found ${directConnectorPids.length} supervisor Cloudflare connectors during tunnel repair; kept ${keepPid} and terminated ${terminated} stale connector(s)`
      );
    }
    if (!this.tunnelProcess?.pid && publicAliasUrl) {
      const publicAliasStatus = await fetchStatus(
        publicAliasUrl,
        CLOUDFLARE_TUNNEL_PUBLIC_HEALTH_TIMEOUT_MS
      );
      if (isPublicAliasTransportReachable(publicAliasStatus)) {
        const healthyConnectorPids = listDirectSupervisorCloudflaredConnectorPids();
        if (healthyConnectorPids.length === 1) {
          this.cloudflarePublicAliasFailures = null;
          console.log(
            `[DeploySupervisor] Public alias is already healthy; preserving existing Cloudflare connector ${healthyConnectorPids[0]} for ${reason}`
          );
          return;
        }
        if (healthyConnectorPids.length > 1) {
          const keepPid = Math.max(...healthyConnectorPids);
          const terminated = await terminateStaleSupervisorCloudflareConnectors({ keepPid });
          this.cloudflarePublicAliasFailures = null;
          console.warn(
            `[DeploySupervisor] Public alias was healthy with ${healthyConnectorPids.length} supervisor Cloudflare connectors; kept ${keepPid} and terminated ${terminated} stale connector(s)`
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
      tunnelProcess.on('exit', () => {
        const wasActiveTunnel = this.tunnelProcess === tunnelProcess;
        if (wasActiveTunnel) {
          this.tunnelProcess = null;
        }
        // Replacing a verified connector intentionally terminates the previous child. Its exit
        // must not schedule another replacement after the candidate has already become active;
        // doing so creates a permanent spawn/verify/kill loop that saturates the runtime and
        // makes otherwise healthy controller requests time out.
        if (!this.isClosing && wasActiveTunnel) {
          setTimeout(() => {
            void this.ensureCloudflareTunnel('connector exited');
          }, 1000).unref?.();
        }
      });
      console.log(
        `[DeploySupervisor] Started supervisor-owned Cloudflare connector for ${deviceId} (${reason})`
      );
      await this.waitForCloudflareTunnelReady(tunnelProcess);
      this.tunnelProcess = tunnelProcess;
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
    const body = {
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
    };
    const targetUrl = new URL(
      'subdomains/register-device',
      `${config.managementApiUrl.replace(/\/+$/, '')}/`
    );
    const parsed = (await signedManagedDeviceRequest({
      baseUrl: targetUrl.origin,
      body,
      deviceId,
      fetchImpl: (await getFetch()) as typeof fetch,
      method: 'POST',
      path: targetUrl.pathname,
      privateKey: keypair.privateKey,
      timeoutMs: 30_000,
    })) as DeviceTunnelTokenApiResponse;
    if (!parsed.success || !parsed.connectorToken) {
      throw new Error('Cloudflare connector token request failed: connector token missing');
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

  private async isCaptureReadyGenerationHealthyForRouting(
    generation: RuntimeGeneration
  ): Promise<boolean> {
    const lastHealth = generation.lastHealth;
    const healthAgeMs = lastHealth ? now() - lastHealth.checkedAt : Number.POSITIVE_INFINITY;
    if (
      lastHealth &&
      isRemoteAccessHealthAvailable(lastHealth) &&
      healthAgeMs <= RECENTLY_DEMOTED_GENERATION_MIN_OVERLAP_MS
    ) {
      this.refreshGenerationHealthInBackground(generation);
      return true;
    }
    return this.isPinnedGenerationHealthy(generation);
  }

  private refreshGenerationHealthInBackground(generation: RuntimeGeneration): void {
    void this.checkGenerationHealth(generation, {
      includePublicAlias: false,
      timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
      recoveryMode: 'threshold',
    }).catch(error => {
      generation.lastHealth = {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: now(),
        error: error instanceof Error ? error.message : String(error),
      };
      this.persistState();
    });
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
    if (
      lastHealth?.mainOk === false &&
      lastHealth.remoteOk === false &&
      healthAgeMs <= ACTIVE_ROUTING_STALE_HEALTH_GRACE_MS
    ) {
      this.refreshActiveGenerationHealthInBackground(generation);
      // One overloaded event-loop interval must not make the stable supervisor
      // reject new chats/streams while the promoted runtime is still alive and
      // routable. Recovery already requires repeated failures; keep routing the
      // ready active generation during that same bounded uncertainty window.
      if (generation.status === 'ready' && this.state.activeGenerationId === generation.id) {
        console.warn(
          `[DeploySupervisor] Routing to active generation ${generation.id} during transient dual-surface health failure: ${lastHealth.error || 'health check failed'}`
        );
        return true;
      }
      return false;
    }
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

    if (generation.status === 'ready' && this.state.activeGenerationId === generation.id) {
      this.refreshActiveGenerationHealthInBackground(generation);
      console.warn(
        `[DeploySupervisor] Routing to active generation ${generation.id} without blocking on a fresh health probe; recovery remains threshold-gated`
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

  private async selectHealthyFallbackGeneration(
    excludeId: string | undefined,
    requiredSurface: 'main' | 'remote' | 'both'
  ): Promise<RuntimeGeneration | null> {
    const candidates = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== excludeId &&
          generation.status === 'draining' &&
          this.isGenerationRoutable(generation)
      )
      .sort((a, b) => {
        const aTime = a.promotedAt ?? a.startedAt ?? 0;
        const bTime = b.promotedAt ?? b.startedAt ?? 0;
        return bTime - aTime;
      });

    for (const generation of candidates) {
      const cached = generation.lastHealth;
      const health =
        cached && now() - cached.checkedAt <= ACTIVE_ROUTING_HEALTH_MAX_AGE_MS
          ? cached
          : await this.checkGenerationHealth(generation, {
              includePublicAlias: false,
              timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
              recoveryMode: 'none',
            }).catch(() => null);
      if (!health) continue;
      if (
        (requiredSurface === 'main' && health.mainOk) ||
        (requiredSurface === 'remote' && health.remoteOk) ||
        (requiredSurface === 'both' && health.mainOk && health.remoteOk)
      ) {
        return generation;
      }
    }
    return null;
  }

  private async selectCaptureReadyGeneration(
    excludeId?: string
  ): Promise<RuntimeGeneration | null> {
    const candidates = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== excludeId &&
          generation.desktopCaptureReady === true &&
          (generation.status === 'draining' || generation.id === this.previousActiveGenerationId) &&
          generation.status !== 'failed' &&
          generation.status !== 'stopped' &&
          this.isGenerationRoutable(generation)
      )
      .sort((a, b) => {
        const aReady = a.status === 'ready' ? 1 : 0;
        const bReady = b.status === 'ready' ? 1 : 0;
        if (aReady !== bReady) return bReady - aReady;
        const aTime = a.promotedAt ?? a.startedAt ?? 0;
        const bTime = b.promotedAt ?? b.startedAt ?? 0;
        return bTime - aTime;
      });

    for (const generation of candidates) {
      if (await this.isCaptureReadyGenerationHealthyForRouting(generation)) {
        return generation;
      }
    }
    return null;
  }

  private async selectSdkGeneration(): Promise<RuntimeGeneration | null> {
    const active = this.getActiveGeneration();
    if (!active || !this.isGenerationRoutable(active)) {
      this.maybeRecoverMissingActiveGeneration('local SDK request routing');
      return null;
    }

    const cachedHealth = active.lastHealth;
    const health =
      cachedHealth && now() - cachedHealth.checkedAt <= SUPERVISOR_HEALTH_REFRESH_MS
        ? cachedHealth
        : await this.checkGenerationHealth(active, {
            includePublicAlias: false,
            timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
            recoveryMode: 'none',
          }).catch(() => null);
    if (health?.mainOk === true) {
      return active;
    }

    const fallback = await this.selectHealthyFallbackGeneration(active.id, 'main');
    if (fallback) {
      console.warn(
        `[DeploySupervisor] Routing SDK request to healthy fallback ${fallback.id}; active ${active.id} failed main health`
      );
      void this.recoverActiveGenerationAfterHealthFailure(
        active,
        health ?? {
          ok: false,
          mainOk: false,
          remoteOk: false,
          checkedAt: now(),
          error: 'main health probe failed',
        }
      );
      return fallback;
    }

    // A localhost health deadline can be missed while the VM is signing/copying a candidate or
    // while a provider/tool is consuming the event loop. The active process is still the only
    // authoritative owner of those in-flight calls. Keep routing new SDK requests to it and let
    // the upstream request timeout communicate a real handler failure; returning
    // `runtime_unavailable` here turns transient pressure into a false controller outage.
    if (active.status === 'ready' && this.isGenerationRoutable(active)) {
      this.refreshActiveGenerationHealthInBackground(active);
      console.warn(
        `[DeploySupervisor] Routing SDK request to live active generation ${active.id} during transient main-health uncertainty: ${health?.error || 'main health probe failed'}`
      );
      return active;
    }

    // The supervisor still owns the untouched request body here. Start exactly one replacement,
    // wait for its atomic promotion, and dispatch the request once to the new main server.
    await this.recoverActiveGeneration(
      active,
      `main tool server unavailable: ${health?.error || 'main health failed'}`
    );
    const recovered = this.getActiveGeneration();
    if (!recovered || !this.isGenerationRoutable(recovered)) {
      return null;
    }
    const recoveredHealth = await this.checkGenerationHealth(recovered, {
      includePublicAlias: false,
      timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
      recoveryMode: 'none',
    }).catch(() => null);
    return recoveredHealth?.mainOk === true ? recovered : null;
  }

  private async selectGeneration(req: http.IncomingMessage): Promise<RuntimeGeneration | null> {
    const requestUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const honorGenerationPin = shouldHonorGenerationPinForRequest(req.method, req.url || '/');
    if (isWebRtcViewerSessionCreationRequest(req)) {
      // A fresh viewer connection must target the promoted generation. Keeping the creation
      // request on a draining session pin reconnects the viewer to the retired host forever, so
      // the replacement peer can never come up and the old generation can never reap. Move the
      // session pin with the creation request so its following offer/answer exchange stays on the
      // same active host; already-established viewers keep their old pin until they reconnect.
      const active = this.getActiveGeneration();
      if (active && this.isGenerationRoutable(active)) {
        for (const key of resolveRoutingPinKeys(req)) {
          this.state.sessionPins[key] = active.id;
        }
        this.persistState();
        return active;
      }
    }

    if (honorGenerationPin) {
      for (const key of resolveRoutingPinKeys(req)) {
        const pinnedGenerationId = this.state.sessionPins[key];
        if (!pinnedGenerationId || pinnedGenerationId === this.state.activeGenerationId) {
          continue;
        }
        const pinnedGeneration = this.state.generations[pinnedGenerationId];
        if (
          pinnedGeneration &&
          this.isGenerationRoutable(pinnedGeneration) &&
          (await this.isPinnedGenerationHealthy(pinnedGeneration))
        ) {
          return pinnedGeneration;
        }
      }
    }

    // Native provider ownership stays with the generation that launched the process. A
    // supervisor handoff may occur after promotion, so persisted pins alone are insufficient:
    // rediscover ownership from each draining generation's loopback-only drain status and cache
    if (isRemoteDesktopInputRequest(req)) {
      // Cloudflare Realtime viewers and their control sessions rotate independently of the
      // persistent publisher. A refresh can therefore leave the chat pin pointing at a reaped
      // generation even though the publisher is still alive. Preserve a valid draining pin for
      // an established direct peer above, but never rediscover stale provider ownership for an
      // input request: bind it to the promoted runtime that owns native dispatch instead.
      const active = this.getActiveGeneration();
      if (active && this.isGenerationRoutable(active)) {
        if (!(await this.isActiveGenerationHealthyForRouting(active))) {
          console.warn(
            `[DeploySupervisor] Refusing to route desktop input to unhealthy active generation ${active.id}`
          );
          return null;
        }
        for (const key of resolveRoutingPinKeys(req)) {
          this.state.sessionPins[key] = active.id;
        }
        this.persistState();
        return active;
      }
    }
    // the resulting routing hints. Authentication remains enforced by the selected generation.
    const routeIds = honorGenerationPin ? extractRuntimeRouteIds(req) : [];
    if (routeIds.length > 0) {
      const drainingGenerations = Object.values(this.state.generations)
        .filter(
          generation => generation.status === 'draining' && this.isGenerationRoutable(generation)
        )
        .sort((a, b) => (b.drainingSince ?? 0) - (a.drainingSince ?? 0));
      for (const generation of drainingGenerations) {
        const drainStatus = await this.getDrainStatus(generation, ROUTING_HEALTH_TIMEOUT_MS).catch(
          () => null
        );
        const ownedSessionIds = new Set([
          ...(drainStatus?.activeProviderSessionIds ?? []),
          ...(drainStatus?.activeSessionIds ?? []),
        ]);
        const matchedId = routeIds.find(routeId => ownedSessionIds.has(routeId));
        if (!matchedId) {
          continue;
        }
        for (const key of buildRoutingPinKeysForId(matchedId)) {
          this.state.sessionPins[key] = generation.id;
        }
        this.persistState();
        return generation;
      }
    }

    if (requiresLocalSdkAuthorization(requestUrl.pathname)) {
      // Session-scoped MCP/SDK traffic must stay with the generation that owns the provider.
      // Tool approvals, pending-message waiters, and in-flight tool execution state are owned by
      // that generation until the provider exits. Unscoped SDK calls still follow the atomically
      // promoted target, but routing each scoped tool call through a different health fallback
      // strands approvals and makes a live Codex turn appear frozen after a deployment.
      return this.selectSdkGeneration();
    }

    const active = this.getActiveGeneration();
    if (active && this.isGenerationRoutable(active)) {
      const activeHealth = active.lastHealth;
      const activeHealthAgeMs = activeHealth
        ? now() - activeHealth.checkedAt
        : Number.POSITIVE_INFINITY;
      if (
        isRemoteBootstrapProxyRequest(req) &&
        activeHealth?.remoteOk === false &&
        activeHealthAgeMs <= ACTIVE_ROUTING_STALE_HEALTH_GRACE_MS
      ) {
        const fallback = await this.selectHealthyFallbackGeneration(active.id, 'remote');
        if (fallback) {
          console.warn(
            `[DeploySupervisor] Routing auth bootstrap to healthy fallback ${fallback.id}; active ${active.id} failed remote health`
          );
          this.refreshActiveGenerationHealthInBackground(active);
          return fallback;
        }
      }
      if (isDesktopCaptureRequest(req)) {
        const persistentPublisherAlive =
          this.options.persistentPublisherLifecycle?.getStatus()?.alive === true;
        const activeCaptureReady = active.desktopCaptureReady === true;
        // Route the first real viewer to the active generation so its WebRTC host
        // can establish capture and report readiness. Probing the native frame
        // helper here blocks request routing on ScreenCaptureKit and can wedge a
        // pressured VM before the lighter renderer-host path gets a chance to run.
        if (
          !persistentPublisherAlive &&
          !activeCaptureReady &&
          !isLongLivedRemoteProxyRequest(req.url || '')
        ) {
          const captureReadyGeneration = await this.selectCaptureReadyGeneration(active.id);
          if (captureReadyGeneration) {
            console.warn(
              `[DeploySupervisor] Routing desktop capture request to capture-ready generation ${captureReadyGeneration.id}; active ${active.id} has not reported desktop capture ready.`
            );
            return captureReadyGeneration;
          }
        }
      }
      if (!(await this.isActiveGenerationHealthyForRouting(active))) {
        const fallback = await this.selectHealthyFallbackGeneration(active.id, 'remote');
        if (fallback) {
          console.warn(
            `[DeploySupervisor] Routing remote request to healthy fallback ${fallback.id}; active ${active.id} failed remote health`
          );
          return fallback;
        }
        console.warn(
          `[DeploySupervisor] Refusing to route request to unhealthy active generation ${active.id}`
        );
        return null;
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
    if (this.isStandby && !(method === 'GET' && url.pathname === `${CONTROL_PREFIX}/status`)) {
      jsonResponse(res, 409, {
        success: false,
        error: 'standby_supervisor_is_read_only',
      });
      return;
    }
    const canaryMatch = url.pathname.match(
      new RegExp(`^${CONTROL_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/canary/([^/]+)/health$`)
    );
    if (method === 'GET' && canaryMatch) {
      const generationId = decodeURIComponent(canaryMatch[1] || '');
      const generation = this.state.generations[generationId];
      if (!generation || !this.isGenerationRoutable(generation)) {
        jsonResponse(res, 404, {
          success: false,
          error: 'generation_not_found_or_not_routable',
          generationId,
          activeGenerationId: this.state.activeGenerationId,
        });
        return;
      }
      const health = await this.checkGenerationHealth(generation, {
        includePublicAlias: false,
        recoveryMode: 'none',
      });
      jsonResponse(res, health.ok ? 200 : 503, {
        success: health.ok,
        status: health.ok ? 'ok' : 'unavailable',
        server: 'deploy-supervisor-canary',
        generationId,
        activeGenerationId: this.state.activeGenerationId,
        generationHealth: health,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    if (method === 'GET' && url.pathname === `${CONTROL_PREFIX}/status`) {
      if (!this.isStandby && !this.getActiveGeneration()) {
        this.maybeRecoverMissingActiveGeneration('status probe');
      }
      jsonResponse(res, 200, {
        success: true,
        supervisor: {
          ...clonePublicState(this.state),
          capabilities: {
            preservesUnpromotedCandidates: true,
            durablePromotionState: true,
            preservesProviderOwnedRuntimeTrees: true,
            standbyPreflight: true,
            mcpCanaryVerifyTimeoutMs: MCP_CANARY_VERIFY_TIMEOUT_MS,
          },
          process: {
            pid: process.pid,
            appPath: defaultAppPath(),
            buildInfo: getSupervisorBuildIdentity(),
            standby: this.isStandby,
          },
          cloudflareTunnel: this.getCloudflareTunnelState(),
          persistentPublisher: this.options.persistentPublisherLifecycle?.getStatus() ?? null,
          proxyAdmission: {
            activeShortRequestCount: this.activeShortProxyRequests.size,
            activeShortRequests: Array.from(this.activeShortProxyRequests.values()),
          },
        },
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/recover-active`) {
      await this.ensureActiveGeneration('manual recover-active request', {
        resetRestartLimiter: true,
      });
      const active = this.getActiveGeneration();
      jsonResponse(res, active ? 200 : 503, {
        success: Boolean(active),
        status: active ? 'ok' : 'unavailable',
        supervisor: {
          ...clonePublicState(this.state),
          cloudflareTunnel: this.getCloudflareTunnelState(),
        },
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/publisher/orchestrate`) {
      const body = await readRequestBody(req);
      const required = ['agentId', 'deviceId', 'streamId', 'sessionId', 'workspaceId'] as const;
      if (
        !this.options.persistentPublisherLifecycle?.orchestrate ||
        required.some(key => typeof body[key] !== 'string' || !body[key].trim()) ||
        !['desktop', 'app', 'browser'].includes(String(body.streamType))
      ) {
        jsonResponse(res, 400, { success: false, error: 'Invalid publisher orchestration' });
        return;
      }
      const requestedDeviceId = String(body.deviceId).trim();
      const managedDeviceId = (
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID ||
        process.env.AGLIT_MANAGED_DEVICE_ID ||
        ''
      ).trim();
      if (managedDeviceId && requestedDeviceId !== managedDeviceId) {
        console.warn(
          '[DeploySupervisor] Rejecting persistent publisher orchestration for a different managed device',
          {
            requestedDeviceId,
            managedDeviceId,
          }
        );
        jsonResponse(res, 409, {
          success: false,
          error: 'publisher_device_scope_mismatch',
          requestedDeviceId,
          managedDeviceId,
        });
        return;
      }
      const requestedWorkspaceId = String(body.workspaceId).trim();
      const managedWorkspaceIds = new Set(
        (process.env.AGLIT_MANAGED_WORKSPACE_IDS || '')
          .split(',')
          .map(value => value.trim())
          .filter(Boolean)
      );
      if (managedWorkspaceIds.size > 0 && !managedWorkspaceIds.has(requestedWorkspaceId)) {
        console.warn(
          '[DeploySupervisor] Rejecting persistent publisher orchestration outside the managed workspace scope',
          {
            requestedWorkspaceId,
            managedWorkspaceIds: Array.from(managedWorkspaceIds),
          }
        );
        jsonResponse(res, 409, {
          success: false,
          error: 'publisher_workspace_scope_mismatch',
          requestedWorkspaceId,
          managedWorkspaceIds: Array.from(managedWorkspaceIds),
        });
        return;
      }
      const orchestration = {
        agentId: String(body.agentId).trim(),
        deviceId: requestedDeviceId,
        streamId: String(body.streamId).trim(),
        streamType: body.streamType as 'desktop' | 'app' | 'browser',
        sessionId: String(body.sessionId).trim(),
        workspaceId: requestedWorkspaceId,
        ...(typeof body.displayId === 'number' && Number.isFinite(body.displayId)
          ? { displayId: body.displayId }
          : {}),
        ...(typeof body.appId === 'string' && body.appId.trim()
          ? { appId: body.appId.trim() }
          : {}),
        ...(typeof body.appName === 'string' && body.appName.trim()
          ? { appName: body.appName.trim() }
          : {}),
        ...(typeof body.windowId === 'string' && body.windowId.trim()
          ? { windowId: body.windowId.trim() }
          : {}),
        ...(typeof body.windowTitle === 'string' && body.windowTitle.trim()
          ? { windowTitle: body.windowTitle.trim() }
          : {}),
        ...(typeof body.viewerSessionId === 'string' && body.viewerSessionId.trim()
          ? { viewerSessionId: body.viewerSessionId.trim() }
          : {}),
        ...(body.forceRestart === true ? { forceRestart: true } : {}),
        ...(typeof body.publicApiBaseUrl === 'string' &&
        /^https?:\/\//i.test(body.publicApiBaseUrl.trim())
          ? { publicApiBaseUrl: body.publicApiBaseUrl.trim().replace(/\/+$/, '') }
          : {}),
      };
      void this.options.persistentPublisherLifecycle.orchestrate(orchestration).catch(error => {
        console.warn('[DeploySupervisor] Persistent publisher orchestration failed:', error);
      });
      jsonResponse(res, 202, {
        success: true,
        accepted: true,
        persistentPublisher: this.options.persistentPublisherLifecycle.getStatus(),
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/promote`) {
      const body = await readRequestBody(req);
      const appPath =
        typeof body.appPath === 'string' && body.appPath.trim()
          ? body.appPath.trim()
          : this.appPath;
      const generationId =
        typeof body.generationId === 'string' && body.generationId.trim()
          ? body.generationId.trim()
          : `gen-${Date.now().toString(36)}`;
      const nativeArtifactProvenance = verifyNativeArtifactProvenance(appPath);
      if (!nativeArtifactProvenance.ok) {
        jsonResponse(res, 409, {
          success: false,
          error: 'native_artifact_provenance_invalid',
          requestedGenerationId: generationId,
          activeGenerationId: this.state.activeGenerationId,
          ...nativeArtifactProvenance,
        });
        return;
      }
      if (this.promotionInFlightGenerationId) {
        jsonResponse(res, 409, {
          success: false,
          error: 'generation_promotion_in_progress',
          requestedGenerationId: generationId,
          promotionInFlightGenerationId: this.promotionInFlightGenerationId,
          activeGenerationId: this.state.activeGenerationId,
        });
        return;
      }
      const newestDeployGenerationId = Object.keys(this.state.generations)
        .filter(id => /^deploy-\d{8}-\d{6}(?:-|$)/.test(id))
        .sort()
        .at(-1);
      if (
        /^deploy-\d{8}-\d{6}(?:-|$)/.test(generationId) &&
        newestDeployGenerationId &&
        generationId < newestDeployGenerationId
      ) {
        jsonResponse(res, 409, {
          success: false,
          error: 'stale_generation_promotion',
          requestedGenerationId: generationId,
          newestDeployGenerationId,
          activeGenerationId: this.state.activeGenerationId,
          message: 'Use the explicit rollback endpoint to reactivate an older generation.',
        });
        return;
      }
      this.promotionInFlightGenerationId = generationId;
      let generation: RuntimeGeneration | null = null;
      let preparedApp: PreparedGenerationApp | null = null;
      let persistentPublisherSuspended = false;
      const previousActiveRecoverySuppressionUntil = this.suppressActiveHealthRecoveryUntil;
      this.suppressActiveHealthRecoveryUntil = Math.max(
        this.suppressActiveHealthRecoveryUntil,
        now() + PROMOTION_ACTIVE_RECOVERY_SUPPRESSION_MS
      );
      try {
        let promotionOutcome: PromotionOutcome | null = null;
        const previousActive = this.getActiveGeneration();
        const preserveCanonicalApp = Boolean(
          previousActive &&
          previousActive.status !== 'stopped' &&
          previousActive.status !== 'failed'
        );
        if (preserveCanonicalApp && previousActive) {
          console.warn(
            `[DeploySupervisor] Preserving active generation ${previousActive.id}; validating ${generationId} through immutable staged app path`
          );
        }
        const requiresCanonicalMacApp = shouldInstallManagedAppViaCanonicalPath(
          this.appPath,
          this.appPath
        );
        const useCanonicalReplacement =
          !preserveCanonicalApp &&
          (requiresCanonicalMacApp ||
            shouldInstallManagedAppViaCanonicalPath(appPath, this.appPath));
        preparedApp = useCanonicalReplacement
          ? await this.prepareCanonicalAppReplacement(appPath, generationId)
          : await this.prepareGenerationAppPath(appPath, generationId, {
              preserveCanonicalApp,
            });
        const preparedGenerationApp = preparedApp;
        const shouldActivateCanonicalAfterCommit =
          !preserveCanonicalApp &&
          (useCanonicalReplacement ||
            path.resolve(preparedGenerationApp.appPath) !== path.resolve(this.appPath)) &&
          shouldInstallManagedAppViaCanonicalPath(this.appPath, this.appPath);
        if (preserveCanonicalApp) {
          // A live process must never share a bundle path that a later deployment mutates. macOS
          // evaluates the responsible process when a ScreenCaptureKit/input helper starts; replacing
          // /Applications/Aglit AI.app beneath retained generations invalidates that relationship and
          // causes random post-deploy stream/input failures. Bundle-id/team-id TCC grants remain valid
          // from the signed immutable generation copy, so validate and activate that path directly.
          generation = await this.spawnGeneration({
            id: generationId,
            appPath: preparedGenerationApp.appPath,
          });
          await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
          promotionOutcome = await this.promoteGenerationWithRollback(generation.id);
          preparedApp = null;
        } else {
          generation = await this.spawnGeneration({
            id: generationId,
            appPath: preparedGenerationApp.appPath,
          });
          await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
        }
        if (shouldActivateCanonicalAfterCommit && !preserveCanonicalApp) {
          await this.verifyCandidateGenerationRouting(generation.id, CANDIDATE_VERIFY_TIMEOUT_MS);
          await this.verifyPublicCandidateCanary(generation.id, PUBLIC_CANARY_VERIFY_TIMEOUT_MS);
          await preparedGenerationApp.commit();
          const canonicalGenerationId = `${generationId}-canonical`;
          const canonicalGeneration = await this.spawnGeneration({
            id: canonicalGenerationId,
            appPath: this.appPath,
          });
          await this.waitForGenerationReady(canonicalGeneration.id, PROMOTE_TIMEOUT_MS);
          promotionOutcome = await this.promoteGenerationWithRollback(canonicalGeneration.id);
          preparedApp = null;
          const candidateChild = this.children.get(generation.id);
          await terminateCloudflaredDescendants(candidateChild?.pid || generation.pid);
          await terminateProcessTree(candidateChild?.pid || generation.pid);
          this.children.delete(generation.id);
          generation.status = 'stopped';
          generation.stoppedAt = now();
          generation.lastError = 'replaced by canonical app generation after validated deploy';
          this.persistState();
          generation = canonicalGeneration;
        } else if (!preserveCanonicalApp && !shouldActivateCanonicalAfterCommit) {
          promotionOutcome = await this.promoteGenerationWithRollback(generation.id);
          await preparedGenerationApp.commit();
        }
        if (!promotionOutcome) {
          throw new Error(`Generation ${generation.id} was prepared but not promoted`);
        }
        if (promotionOutcome.activeGenerationId !== promotionOutcome.requestedGenerationId) {
          throw new Error(
            `Generation promotion did not activate requested generation ${promotionOutcome.requestedGenerationId}; active generation is ${promotionOutcome.activeGenerationId ?? 'none'}`
          );
        }
        const publisherRelease = resolvePersistentPublisherRelease(generation.appPath);
        if (publisherRelease && this.options.persistentPublisherLifecycle) {
          // The publisher is supervisor-owned and intentionally survives runtime generations.
          // reconcile() records the newest release for crash recovery without recycling a live
          // Cloudflare source or interrupting its input channels during ordinary deployment.
          await this.options.persistentPublisherLifecycle.reconcile(publisherRelease);
          persistentPublisherSuspended = false;
        } else if (persistentPublisherSuspended) {
          await this.options.persistentPublisherLifecycle?.resume?.();
          persistentPublisherSuspended = false;
        }
        jsonResponse(res, 200, {
          success: true,
          requestedGenerationId: promotionOutcome.requestedGenerationId,
          activeGenerationId: promotionOutcome.activeGenerationId,
          activeGeneration: promotionOutcome.activeGeneration,
          generation: promotionOutcome.requestedGeneration,
        });
      } catch (error) {
        const failedGeneration = generation ? this.failGeneration(generation.id, error) : null;
        // Fail the promotion request closed before doing potentially slow filesystem cleanup.
        // Removing an immutable app bundle can take minutes under VM I/O pressure. Keeping the
        // HTTP response open for that cleanup makes the deploy client look live, while leaving
        // active-generation recovery suppressed for the entire removal. Publish the preserved
        // active generation immediately, restore recovery, and let cleanup finish afterward.
        this.suppressActiveHealthRecoveryUntil = previousActiveRecoverySuppressionUntil;
        if (this.promotionInFlightGenerationId === generationId) {
          this.promotionInFlightGenerationId = null;
        }
        jsonResponse(res, 500, {
          success: false,
          error: 'Generation promotion failed; active generation was preserved',
          generation: failedGeneration,
          activeGenerationId: this.state.activeGenerationId,
          message: error instanceof Error ? error.message : String(error),
        });
        await preparedApp?.rollback().catch(rollbackError => {
          console.error(
            `[DeploySupervisor] Failed to clean up rejected generation ${generationId}:`,
            rollbackError
          );
        });
        if (persistentPublisherSuspended) {
          await this.options.persistentPublisherLifecycle?.resume?.().catch(resumeError => {
            console.error(
              '[DeploySupervisor] Failed to restore persistent publisher after promotion rollback:',
              resumeError
            );
          });
          persistentPublisherSuspended = false;
        }
      } finally {
        if (this.promotionInFlightGenerationId === generationId) {
          this.promotionInFlightGenerationId = null;
        }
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
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/report-webrtc-peer-state`) {
      const body = await readRequestBody(req);
      const generationId = typeof body.generationId === 'string' ? body.generationId.trim() : '';
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      const connectionState = body.connectionState;
      if (
        generationId &&
        sessionId &&
        (connectionState === 'connected' ||
          connectionState === 'disconnected' ||
          connectionState === 'failed' ||
          connectionState === 'closed') &&
        this.state.generations[generationId]
      ) {
        this.markWebRtcPeerState(generationId, sessionId, connectionState);
        jsonResponse(res, 200, { success: true });
      } else {
        jsonResponse(res, 400, { success: false, error: 'Invalid WebRTC peer state report' });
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
      await this.verifyDesktopCaptureReadyBeforePromotion(
        generation.id,
        this.state.activeGenerationId
      );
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
      await this.persistStateDurably();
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
    if (this.isStandby && url.pathname !== `${CONTROL_PREFIX}/status`) {
      jsonResponse(res, 409, {
        success: false,
        error: 'standby_supervisor_is_read_only',
      });
      return;
    }
    if (url.pathname === '/health' || url.pathname === '/remote-access/api/health') {
      const isPublicAliasProbe = url.searchParams.get('__aglit_public_alias_probe') === '1';
      if (!this.getActiveGeneration()) {
        this.maybeRecoverMissingActiveGeneration('health probe');
      }
      const active = this.getActiveGeneration();
      let generationHealth = active?.lastHealth ?? null;
      if (
        active &&
        !isPublicAliasProbe &&
        (!generationHealth || now() - generationHealth.checkedAt > SUPERVISOR_HEALTH_REFRESH_MS)
      ) {
        // Health is a high-frequency observation route, not a synchronization barrier. Return the
        // last known state immediately and coalesce refreshes in the background; awaiting a fresh
        // probe here made clients time out and retry, which amplified Cloudflare logs and could
        // make scheduler generation fencing fail open under load.
        this.refreshActiveGenerationHealthInBackground(active);
      }
      if (active && generationHealth && isPublicAliasProbe) {
        generationHealth = {
          ...generationHealth,
          publicAliasOk: true,
          publicAliasStatus: 200,
          publicAliasUrl: getPublicAliasHealthUrl() ?? generationHealth.publicAliasUrl,
          checkedAt: now(),
        };
      }
      const desktopCaptureReady = active?.desktopCaptureReady === true;
      if (generationHealth) {
        generationHealth = { ...generationHealth, desktopCaptureReady };
      }
      // This endpoint is the Cloudflare/device-alias origin health check for every
      // remote API request, including the chat-scope probe that must succeed before
      // a WebRTC publisher can be created. Requiring desktop capture readiness here
      // creates a deadlock on macOS: the alias rejects the scope probe until capture
      // is ready, while capture cannot become ready until that probe creates a session.
      // Keep capture readiness in the payload for deploy/promotion and stream-routing
      // decisions, but report origin availability from the runtime health itself.
      const runtimeHealthy = isRemoteAccessHealthAvailable(generationHealth);
      // This is the stable controller/origin health endpoint, not a strict candidate probe.
      // A live active generation can briefly miss localhost health deadlines while a bundle is
      // copied, signed, indexed, or while provider work is consuming the VM. Request routing
      // already keeps that ready generation selected and recovery is threshold-gated, so
      // returning 503 here would falsely advertise a controller outage and make Cloudflare/UI
      // clients tear down otherwise recoverable connections. Strict generation validation uses
      // the generation-specific canary/control routes instead.
      const activeRuntimeAvailable = Boolean(active && this.isGenerationRoutable(active));
      jsonResponse(res, activeRuntimeAvailable ? 200 : 503, {
        status: runtimeHealthy ? 'ok' : activeRuntimeAvailable ? 'degraded' : 'unavailable',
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

    if (requiresLocalSdkAuthorization(url.pathname) && !hasValidLocalSdkAuthorization(req)) {
      jsonResponse(res, 401, {
        error: 'local_sdk_unauthorized',
        message: 'Missing or invalid local SDK authorization header',
      });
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
    generation: RuntimeGeneration,
    bootstrapFailoverAttempt = 0
  ): void {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const isLongLivedRequest = isLongLivedRemoteProxyRequest(req.url || '', req.headers.accept);
    const isShortRemoteRequest =
      !requiresLocalSdkAuthorization(url.pathname) && !isLongLivedRequest;
    if (isShortRemoteRequest) {
      const staleBefore = now() - STALE_SHORT_PROXY_ADMISSION_MS;
      for (const [requestId, activeRequest] of this.activeShortProxyRequests) {
        if (activeRequest.startedAt < staleBefore) {
          this.activeShortProxyRequests.delete(requestId);
        }
      }
    }
    if (
      isShortRemoteRequest &&
      !hasShortProxyCapacityForGeneration(this.activeShortProxyRequests.values(), generation.id)
    ) {
      res.setHeader('Retry-After', '2');
      jsonResponse(res, 503, {
        error: 'runtime_busy',
        message: 'The selected runtime generation is draining an existing request backlog.',
      });
      return;
    }
    let releaseAdmission = () => {};
    if (isShortRemoteRequest) {
      const requestId = crypto.randomUUID();
      this.activeShortProxyRequests.set(requestId, {
        id: requestId,
        generationId: generation.id,
        method: (req.method || 'GET').toUpperCase(),
        pathname: url.pathname,
        startedAt: now(),
      });
      let released = false;
      releaseAdmission = () => {
        if (released) return;
        released = true;
        this.activeShortProxyRequests.delete(requestId);
      };
      res.once('finish', releaseAdmission);
      res.once('close', releaseAdmission);
    }
    const targetPort = requiresLocalSdkAuthorization(url.pathname)
      ? generation.mainPort
      : generation.remotePort;
    const headers: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: `127.0.0.1:${targetPort}`,
    };
    delete headers[SDK_HTTP_AUTH_HEADER];
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: req.url,
        headers,
      },
      upstreamRes => {
        if (clientClosed || res.destroyed || res.writableEnded) {
          upstreamRes.destroy();
          return;
        }
        try {
          res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        } catch (error) {
          upstreamRes.destroy();
          if (!isExpectedProxyDisconnectError(error)) {
            console.warn(
              '[DeploySupervisor] Failed to forward generation response headers:',
              error
            );
          }
          return;
        }
        // stream.pipe() can emit ERR_STREAM_WRITE_AFTER_END on ServerResponse after a client
        // disconnects between the upstream response and the next chunk. Without a pipeline error
        // handler Electron treats that as an uncaught main-process exception and opens a modal
        // NSAlert, which blocks the supervisor event loop and makes every tool unavailable while
        // the listening socket misleadingly remains open.
        pipeline(upstreamRes, res, error => {
          releaseAdmission();
          if (error && !clientClosed && !isExpectedProxyDisconnectError(error)) {
            console.warn('[DeploySupervisor] Generation response stream failed:', error);
          }
        });
      }
    );
    let responded = false;
    let clientClosed = false;
    let proxyTimedOut = false;
    const proxyTimeoutMs = isRemoteBootstrapProxyRequest(req)
      ? REMOTE_BOOTSTRAP_PROXY_TIMEOUT_MS
      : PROXY_REQUEST_TIMEOUT_MS;
    upstream.on('response', () => {
      responded = true;
    });
    // Authenticated localhost SDK tool calls may legitimately remain open while a provider
    // session starts, waits for approval, or completes a long-running tool. The SDK caller owns
    // that operation timeout. Cutting the supervisor socket off after 30 seconds makes healthy
    // task launches appear to fail and causes callers to retry them.
    if (!requiresLocalSdkAuthorization(url.pathname) && !isLongLivedRequest) {
      upstream.setTimeout(proxyTimeoutMs, () => {
        proxyTimedOut = true;
        upstream.destroy(new Error('generation proxy timed out'));
      });
    }
    upstream.on('error', error => {
      releaseAdmission();
      if (!clientClosed && this.state.activeGenerationId === generation.id) {
        const message = proxyTimedOut
          ? `generation proxy timed out after ${proxyTimeoutMs}ms`
          : `generation proxy failed: ${error.message}`;
        console.warn(
          `[DeploySupervisor] ${message}; preserving active generation and leaving recovery to health monitor`
        );
      }
      if (res.destroyed || res.headersSent) {
        res.destroy(error);
        return;
      }
      const respondWithProxyError = (): void => {
        if (res.destroyed || res.headersSent) {
          return;
        }
        jsonResponse(res, responded ? 502 : 504, {
          error: 'generation_proxy_error',
          generationId: generation.id,
          message: error.message,
        });
      };
      if (
        proxyTimedOut &&
        !responded &&
        bootstrapFailoverAttempt === 0 &&
        isIdempotentRemoteBootstrapProxyRequest(req)
      ) {
        void this.selectHealthyFallbackGeneration(generation.id, 'remote')
          .then(fallback => {
            if (!fallback || res.destroyed || res.headersSent) {
              respondWithProxyError();
              return;
            }
            console.warn(
              `[DeploySupervisor] Retrying timed-out auth bootstrap on healthy fallback ${fallback.id}`
            );
            if (this.state.activeGenerationId === generation.id) {
              this.refreshActiveGenerationHealthInBackground(generation);
            }
            this.proxyHttp(req, res, fallback, bootstrapFailoverAttempt + 1);
          })
          .catch(() => respondWithProxyError());
        return;
      }
      respondWithProxyError();
    });
    res.on('close', () => {
      clientClosed = true;
      releaseAdmission();
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      upstream.end();
    } else {
      req.pipe(upstream);
    }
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
      const closeBoth = (): void => {
        upstreamSocket.destroy();
        socket.destroy?.();
      };
      upstreamSocket.on('error', closeBoth);
      socket.on('error', closeBoth);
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

  private getTrackedAppRootPids(): Set<number> {
    const pids = new Set<number>([process.pid]);
    for (const generation of Object.values(this.state.generations)) {
      if (generation.status === 'stopped' || generation.status === 'failed') {
        continue;
      }
      const childPid = this.children.get(generation.id)?.pid;
      if (childPid && isPidAlive(childPid)) {
        pids.add(childPid);
      }
      // A child handle proves this supervisor launched and still owns the candidate. A freshly
      // persisted `starting` candidate must also survive a supervisor watchdog handoff: the deploy
      // client reconnects to the stable control endpoint and completes the same exact generation
      // promotion. Reaping that PID during startup turns a recoverable supervisor handoff into a
      // guaranteed failed rollout. Non-active `ready` candidates remain unprotected, and detached
      // starts are bounded by the same explicit startup window used by generation reaping below.
      const isRecoverableDetachedStart =
        generation.status === 'starting' &&
        now() - generation.startedAt < STALE_STARTING_GENERATION_REAP_MS;
      const maySurviveSupervisorRestart =
        generation.id === this.state.activeGenerationId ||
        generation.status === 'draining' ||
        isRecoverableDetachedStart;
      if (maySurviveSupervisorRestart && generation.pid && isPidAlive(generation.pid)) {
        pids.add(generation.pid);
      }
    }
    return pids;
  }

  private async reapOrphanGenerationProfiles(): Promise<number> {
    const currentTime = now();
    if (
      lastOrphanGenerationProfileReapAt > 0 &&
      currentTime - lastOrphanGenerationProfileReapAt < ORPHAN_GENERATION_PROFILE_REAP_INTERVAL_MS
    ) {
      return 0;
    }
    lastOrphanGenerationProfileReapAt = currentTime;

    const profileRoot = path.join(PathManager.getUserDataPath(), 'deploy', 'electron-profiles');
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(profileRoot, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 0;
      }
      console.warn('[DeploySupervisor] Failed to enumerate generation profiles:', error);
      return 0;
    }

    const retainedGenerationIds = new Set(
      Object.values(this.state.generations)
        .filter(generation => generation.status !== 'stopped' && generation.status !== 'failed')
        .map(generation => generation.id)
    );
    const cutoff = currentTime - ORPHAN_GENERATION_PROFILE_MIN_AGE_MS;
    let removed = 0;
    for (const entry of entries) {
      if (
        removed >= ORPHAN_GENERATION_PROFILE_CLEANUP_LIMIT ||
        !entry.isDirectory() ||
        (!entry.name.startsWith('gen-') && !entry.name.startsWith('deploy-')) ||
        retainedGenerationIds.has(entry.name)
      ) {
        continue;
      }
      const profilePath = path.join(profileRoot, entry.name);
      try {
        if (fs.statSync(profilePath).mtimeMs > cutoff) {
          continue;
        }
        await removePathRecursive(profilePath);
        removed += 1;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(
            `[DeploySupervisor] Failed to remove orphan generation profile ${entry.name}:`,
            error
          );
        }
      }
    }
    if (removed > 0) {
      console.warn(`[DeploySupervisor] Removed ${removed} orphan generation profile(s).`);
    }
    return removed;
  }

  private async reapUntrackedAglitAppRoots(reason: string): Promise<number> {
    if (process.platform !== 'darwin' || !isManagedRuntimeSupervisor()) {
      return 0;
    }

    const trackedPids = this.getTrackedAppRootPids();
    const stalePids = listAglitAppRootPids().filter(pid => !trackedPids.has(pid));
    if (stalePids.length === 0) {
      return 0;
    }

    console.warn(
      `[DeploySupervisor] Reaping untracked Aglit app root(s) during ${reason}: ${stalePids.join(', ')}`
    );
    for (const pid of stalePids) {
      await terminateProcessTree(pid);
    }
    return stalePids.length;
  }

  private reapDrainedGenerations(force = false): Promise<void> {
    if (this.reapPromise) {
      return this.reapPromise;
    }
    this.reapPromise = this.reapDrainedGenerationsOnce(force).finally(() => {
      this.reapPromise = null;
    });
    return this.reapPromise;
  }

  private async getDrainStatus(
    generation: RuntimeGeneration,
    timeoutMs = HEALTH_TIMEOUT_MS
  ): Promise<RuntimeDrainStatus | null> {
    return fetchJson<RuntimeDrainStatus>(
      `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/drain-status`,
      timeoutMs
    );
  }

  private async reapDrainedGenerationsOnce(force = false): Promise<void> {
    const activeId = this.state.activeGenerationId;
    await this.reapUntrackedAglitAppRoots('generation-reap');
    await this.reapOrphanGenerationProfiles();

    // Promotion is an atomic pointer swap at the stable supervisor listener. After the short
    // request grace, retire a generation only when its runtime confirms that no provider
    // invocation is still executing. An unreadable status is unknown, not idle, so preserve it
    // for a bounded safety window and retry instead of killing Codex work during a deploy.
    for (const generation of Object.values(this.state.generations)) {
      if (generation.id === activeId) {
        continue;
      }
      const isDraining = generation.status === 'draining';
      const alreadyTerminal = generation.status === 'stopped' || generation.status === 'failed';
      const child = this.children.get(generation.id);
      // A supervisor handoff can inherit a failed recovery candidate as `starting` without a
      // child handle. If its health has already failed and it remains detached past a bounded
      // startup window, it cannot become promotable and must not live forever as a PPID-1 app
      // root consuming capture/CPU resources alongside the active generation.
      const staleDetachedStart =
        generation.status === 'starting' &&
        !child &&
        generation.lastHealth?.ok === false &&
        now() - generation.startedAt >= STALE_STARTING_GENERATION_REAP_MS;
      // `starting` and non-active `ready` are candidate states. Promotion is the only operation
      // allowed to turn the previous active generation into a retirement-eligible drain. The
      // sole exception is a detached, unhealthy start that has exceeded its startup window.
      if (!isDraining && !alreadyTerminal && !staleDetachedStart) {
        continue;
      }
      const retiredAt = generation.drainingSince ?? generation.promotedAt ?? generation.startedAt;
      const graceElapsed = now() - retiredAt >= GENERATION_SWAP_GRACE_MS;
      if (!force && !alreadyTerminal && !graceElapsed) {
        continue;
      }
      if (isDraining && !alreadyTerminal) {
        const drainStatus = await this.getDrainStatus(generation).catch(() => null);
        const connectedWebRtcPeerSessionIds = generation.connectedWebRtcPeerSessionIds ?? [];
        const reportedWebRtcSessionIds = drainStatus?.activeWebRtcSessionIds;
        const reportedWebRtcSessionCount = drainStatus?.activeWebRtcSessions;
        if (
          connectedWebRtcPeerSessionIds.length > 0 &&
          (Array.isArray(reportedWebRtcSessionIds) || reportedWebRtcSessionCount === 0)
        ) {
          const livePeerIds = new Set(reportedWebRtcSessionIds ?? []);
          const reconciledPeerIds = connectedWebRtcPeerSessionIds.filter(peerId =>
            livePeerIds.has(peerId)
          );
          if (reconciledPeerIds.length !== connectedWebRtcPeerSessionIds.length) {
            const stalePeerIds = connectedWebRtcPeerSessionIds.filter(
              peerId => !livePeerIds.has(peerId)
            );
            generation.connectedWebRtcPeerSessionIds = reconciledPeerIds;
            if (reconciledPeerIds.length === 0) {
              generation.requiresReplacementWebRtcPeer = false;
            }
            this.clearRoutingPinsForGeneration(
              generation.id,
              stalePeerIds.flatMap(buildRoutingPinKeysForId)
            );
          }
        }
        const connectedWebRtcPeerCount = generation.connectedWebRtcPeerSessionIds?.length ?? 0;
        if (connectedWebRtcPeerCount > 0) {
          console.log(
            `[DeploySupervisor] Preserving draining generation ${generation.id}; ` +
              `${connectedWebRtcPeerCount} desktop WebRTC peer(s) are still connected.`
          );
          continue;
        }
        const reportedProviderSessionIds = drainStatus?.activeProviderSessionIds ?? [];
        const activeProviderInvocations = drainStatus
          ? reportedProviderSessionIds.length > 0
            ? countLiveProviderSessionsOwnedByGeneration(generation, reportedProviderSessionIds)
            : (drainStatus.activeProviderInvocations ?? 0)
          : 0;
        const reportedTaskRuns = drainStatus?.activeTaskRuns ?? 0;
        const activeTaskRuns = drainStatus ? reportedTaskRuns : 0;
        const activeToolExecutions = drainStatus
          ? countDrainBlockingToolExecutions(drainStatus)
          : 0;
        const activeWorkCount = drainStatus
          ? activeProviderInvocations + activeTaskRuns + activeToolExecutions
          : null;
        if (activeWorkCount !== null && activeWorkCount > 0) {
          this.unreadableDrainSince.delete(generation.id);
          console.log(
            `[DeploySupervisor] Preserving draining generation ${generation.id}; ` +
              `${activeWorkCount} provider/task/tool operation(s) are still active.`
          );
          continue;
        }
        // Older generation binaries do not report provider activity. Their retirement timestamp
        // is the compatibility floor; newly started generations always report the precise value.
        const lastProviderActivityAt =
          Number.isFinite(drainStatus?.lastProviderActivityAt) &&
          Number(drainStatus?.lastProviderActivityAt) > 0
            ? Number(drainStatus?.lastProviderActivityAt)
            : retiredAt;
        const providerIdleForMs = now() - lastProviderActivityAt;
        if (providerIdleForMs < PROVIDER_IDLE_HANDOFF_GRACE_MS) {
          console.log(
            `[DeploySupervisor] Preserving draining generation ${generation.id} for ` +
              `${Math.ceil((PROVIDER_IDLE_HANDOFF_GRACE_MS - providerIdleForMs) / 1000)}s of provider idle grace.`
          );
          continue;
        }
        if (!drainStatus) {
          const unreadableSince = this.unreadableDrainSince.get(generation.id) ?? now();
          this.unreadableDrainSince.set(generation.id, unreadableSince);
          const unreadableForMs = now() - unreadableSince;
          if (unreadableForMs < UNREADABLE_DRAIN_OWNERSHIP_GRACE_MS) {
            console.warn(
              `[DeploySupervisor] Drain status is unreadable for ${generation.id}; ` +
                `preserving it for ${Math.ceil(
                  (UNREADABLE_DRAIN_OWNERSHIP_GRACE_MS - unreadableForMs) / 1000
                )}s before process-ownership fallback.`
            );
            continue;
          }
          console.warn(
            `[DeploySupervisor] Drain status for ${generation.id} remained unreadable for ` +
              `${Math.round(unreadableForMs / 1000)}s; using provider process ownership to finish retirement.`
          );
        } else {
          this.unreadableDrainSince.delete(generation.id);
        }
      }
      // Health/drain probes above are asynchronous. Promotion may have changed the active pointer
      // while they were pending, so re-read the canonical state before the first destructive step.
      const currentGeneration = this.state.generations[generation.id];
      const isStillRetirable =
        currentGeneration === generation &&
        this.state.activeGenerationId !== generation.id &&
        (generation.status === 'draining' ||
          generation.status === 'stopped' ||
          generation.status === 'failed' ||
          staleDetachedStart);
      if (!isStillRetirable || this.isClosing) {
        continue;
      }

      this.retiringGenerationIds.add(generation.id);
      try {
        const generationRootPid = child?.pid || generation.pid;
        const processTreePids = generationRootPid ? listProcessTreePids(generationRootPid) : [];
        // A managed generation swap changes the API/UI owner, not the provider invocation owner.
        // Keep the whole owning runtime alive while any provider CLI or its MCP/tool descendants
        // remain. Orphaning only the child process is not sufficient: the old runtime owns its
        // event stream, finalization, approvals, and durable task handoff, and its shutdown hooks
        // may terminate children even if the supervisor skips their PIDs. A force-reap may bypass
        // drain grace, but it must not bypass live provider ownership.
        const providerOwnedPids = listProviderOwnedProcessPids(processTreePids);
        if (providerOwnedPids.size > 0) {
          console.log(
            `[DeploySupervisor] Preserving generation ${generation.id}; ` +
              `${providerOwnedPids.size} provider-owned process(es) remain in its runtime tree.`
          );
          continue;
        }
        await terminateCloudflaredDescendants(generationRootPid);
        await terminateProcessTree(generationRootPid);
        const remainingProcessPids = processTreePids.filter(isPidAlive);
        if (remainingProcessPids.length > 0) {
          console.error(
            `[DeploySupervisor] Generation ${generation.id} still owns live process resources ` +
              `after retirement was requested; preserving pins for pids ${remainingProcessPids.join(', ')}.`
          );
          continue;
        }
        this.children.delete(generation.id);
        this.unreadableDrainSince.delete(generation.id);
        generation.status = 'stopped';
        generation.stoppedAt = now();
        generation.requiresReplacementWebRtcPeer = false;
        for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
          if (generationId === generation.id) {
            delete this.state.sessionPins[key];
          }
        }
        console.log(
          `[DeploySupervisor] Stopped retired generation ${generation.id} after its swap grace and provider drain.`
        );
      } finally {
        this.retiringGenerationIds.delete(generation.id);
      }
    }
    this.persistState();
    // The supervisor owns one fixed 10-second reap interval. Do not create an additional retry
    // timer for every preserved drain: overlapping self-schedules multiply health probes and log
    // traffic for long-running provider generations. The fixed interval performs the next check.
  }
}

export async function startRuntimeGenerationSupervisor(
  options: SupervisorOptions = {}
): Promise<RuntimeGenerationSupervisor> {
  const supervisor = new RuntimeGenerationSupervisor(options);
  await supervisor.start();
  return supervisor;
}
