import { controllerParentRetainsGeneration } from '@aglit-ai/pipeline-app/controller-custody';
import { CustomerGuestSupervisorLifecycle, type CustomerGuestSupervisorFactory, type CustomerGuestRuntimeWorkerLease, type CustomerGuestRuntimeJobObservation } from './customer-guest-supervisor-lifecycle';
import { observeCustomerRuntimeJob } from './customer-guest-runtime-job';
import { resolveCodexNativeCommand } from '../provider/codex-native-command';
import { selectRuntimeRecoverySeed } from './runtime-recovery-seed';
import { createGenerationProxyAgent } from './generation-proxy-agent';
import { readProviderInvocationRegistry } from './provider-invocation-registry';
import { readWindowsProcessInventory, disposeWindowsProcessInventory } from './windows-process-inventory';
import { measureCustomerWindowsRuntimeObservation, markCustomerWindowsRuntimeObservation } from '../user/customer-windows-owner-verifier';
import { CoalescedStateWriter } from './coalesced-state-writer';
import { createLocalClient, resolveLocalSdkConfigPath } from '@aglit-ai/sdk';
import {
  getProcessStartupReadiness,
  isRuntimeExecutionReady,
  type ProcessStartupReadiness,
} from '../core/process-startup-readiness';
import {
  assertMcpCanaryGeneration,
  assertMcpCanarySdkSupport,
  createMcpCanarySdkConfig,
  stopMcpCanaryChild,
} from './mcp-canary-sdk-config';
import { RSAOperations, derivePublicKeyFingerprint } from '@aglit-ai/crypto';
import { assertInstalledEmployeeOwner, readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import type { DeviceTunnelTokenApiResponse } from '@aglit-ai/types';
import type { components as DeploymentControlComponents } from '@aglit-ai/types/generated/deployment-control-api';
import * as http from 'http';
import * as net from 'net';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile, spawn, spawnSync, type ChildProcess } from 'child_process';
import { pipeline } from 'stream';
import { runtimeReleasePublicKey } from './runtime-release-key';
const { verifyRuntimeDirectory, stageRuntimeRelease, holdRuntimeCustody } = require('./runtime-release.cjs');
const { loadHeldCustomerGuestWorker } = require('./customer-guest-worker-loader.cjs');
const { holdDevelopmentCustomerWorker } = require('./customer-development-worker.cjs');
import {admittedCustomerDevelopmentSource} from '../../../../electron/customer-development-control';
import {admittedWindowsDevelopmentSource,holdWindowsDevelopmentCustomerWorker,windowsDevelopmentGenerationForEntry,type RetainedWindowsDevelopmentGeneration} from '../../../../electron/customer-windows-development-source';
const { reclaimRuntimeDirectories } = require('./runtime-release-git.cjs');

import { coalescePublisherInput, publisherInputCoalesceKey } from './publisher-input-coalescing';
import { protectUpgradeSocket } from './upgrade-socket-lifecycle';
import { isRetiredGenerationProfile } from './generation-profile-retention';
import {
  assertGenerationPathDeleted,
  assertGenerationPortRetired,
  waitForVerifiedGenerationRetirement,
} from './verified-generation-retirement';
import { isGenerationElectronHelperCommand } from './runtime-generation-electron-helper';
import { isMcpHttpHealthReady } from '../../standalone/mcp-http-discovery';
import { getRemoteInfraConfig } from '../../config/remote-config';
import { getFetch } from '../../utils/fetch';
import { PathManager } from '../../utils/path-manager';
import { readInstalledDeviceEmployee } from '../devices/installed-device-employee';
import { isProviderCliCommand } from '../../utils/provider-cli-process';
import { configureRemoteAccessServerTimeouts } from '../../utils/remote-access-server-timeouts';
import { TryCloudflareTunnelProvider } from '../remote/tunnel-providers/try-cloudflare-tunnel-provider';
import { FileStorageManager } from '../core/file-storage-manager';
import { publishLocalSdkConfigForGeneration, reconcileLocalSdkConfigForGeneration } from '../sdk/local-sdk-generation-config';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../user/customer-guest-local-owner';
import { hasValidLocalSdkHttpAuthorization, getLocalAppAuthorizationHeaders, getLocalSdkAuthorizationHeaders } from '../sdk/local-sdk-authorization';
import { getLocalRequestRefusal, hasLocalApiCredential, isBrowserOauthRequest, logLocalRequestRefusal } from '../../middleware/local-api-guard';
import { parsePersistentPublisherOrchestrationRequest, type PersistentPublisherOrchestrationRequest } from '../remote/persistent-publisher-orchestrator';
import { getDesktopBuildInfo } from '../../build-info';
import {preparePublicDesktopActivation,consumePublicDesktopActivation,holdPublicDesktopWindowsWorker,readmitPublicDesktopWindowsWorker,discardPublicDesktopActivation,closePublicDesktopActivation,bindPublicDesktopActivationManifest,qualifyInitialWindowsDesktopBaseline,hasPublicDesktopPreparation,type PublicDesktopBuild} from '../core/public-desktop-activation';
import {
  DEFAULT_SUPERVISOR_MAX_CONNECTIONS,
  GENERATION_PROXY_MAX_SOCKETS,
  readSupervisorMaxConnections,
} from './supervisor-socket-limits';
// Keep telemetry outside instance layout so the guarded controller service adoption remains compatible.
const controlMutationCounts = new WeakMap<object, number>();
const generationSpawnsInFlight = new WeakSet<object>();
const initialDesktopSetups = new WeakSet<object>();
const initialDesktopSetupChecks = new WeakMap<object, number>();
const initialDesktopNativeQualifications = new WeakSet<object>();
// A customer guest generation that announced it is leaving for a CLI update.
const updateRetirements = new WeakMap<object, { generationId: string; pid: number }>();
// The generation bounds its own exit at 5 s; allow for slow native cleanup.
const UPDATE_RETIREMENT_GENERATION_EXIT_TIMEOUT_MS = 30_000;
const UPDATE_RETIREMENT_SUPERVISOR_EXIT_TIMEOUT_MS = 8_000;
const DESKTOP_UPDATING = 'desktop_updating';
const DESKTOP_UPDATE_RETRY_SECONDS = '2';

type GenerationStatus = 'starting' | 'ready' | 'draining' | 'stopped' | 'failed';
type RuntimeUpdaterPolicy = DeploymentControlComponents['schemas']['RuntimeUpdaterPolicy'];
type OrdinaryQuitRequest = DeploymentControlComponents['schemas']['OrdinaryQuitRequest'];
type OrdinaryQuitAttempt = {
  request: OrdinaryQuitRequest;
  phase: 'checking' | 'busy' | 'accepted' | 'blocked';
  accepted: boolean;
  generation?: RuntimeGeneration;
  nativeOwner?: ProviderProcessOccurrence;
};
const ordinaryQuitRequestId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isRuntimeUpdaterPolicy = (value: unknown): value is RuntimeUpdaterPolicy =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === 'automaticInstall,checksEnabled' &&
    typeof (value as RuntimeUpdaterPolicy).checksEnabled === 'boolean' &&
    typeof (value as RuntimeUpdaterPolicy).automaticInstall === 'boolean');
const currentRuntimeUpdaterPolicy = (): RuntimeUpdaterPolicy => ({
  checksEnabled: process.env.AGLIT_DISABLE_AUTO_UPDATER !== '1',
  automaticInstall: !['0', 'false', 'no'].includes((process.env.AGLIT_AUTO_INSTALL_UPDATES || '').trim().toLowerCase()),
});
const sameRuntimeUpdaterPolicy = (left: RuntimeUpdaterPolicy | undefined, right: RuntimeUpdaterPolicy): boolean =>
  Boolean(left && left.checksEnabled === right.checksEnabled && left.automaticInstall === right.automaticInstall);
type RuntimeGenerationLaunchOptions = {
  /** Actual consumed public artifact capability; never serialized or accepted over HTTP. */
  publicWindowsWorkerBuild?: PublicDesktopBuild;
  updaterPolicy?: RuntimeUpdaterPolicy;
  publicUpdateBuild?: Omit<PublicDesktopBuild,'appPath'>;
  id?: string;
  appPath: string;
  developmentEntryPath?: string;
  runtimeReleasePath?: string;
  mainPort?: number;
  remotePort?: number;
};
type DeploymentCompletion = DeploymentControlComponents['schemas']['DeploymentCompletion'];

type RuntimeGeneration = {
  initialSetup?: DeploymentControlComponents['schemas']['InitialDesktopSetup'];
  /** Policy admitted for this candidate, never applied to a serving owner before readiness. */
  updaterPolicy?: RuntimeUpdaterPolicy;
  publicUpdateBuild?: Omit<PublicDesktopBuild,'appPath'>;
  id: string;
  appPath: string;
  developmentEntryPath?: string;
  /** Signed production code, independent of the installed native application. */
  runtimeReleasePath?: string;
  runtimeBuildInfo?: NonNullable<ReturnType<typeof getDesktopBuildInfo>>;
  mainPort: number;
  remotePort: number;
  pid?: number;
  status: GenerationStatus;
  startedAt: number;
  promotedAt?: number;
  preparedAt?: number;
  drainingSince?: number;
  stoppedAt?: number;
  /** Keep ownership through failed deletion, including supervisor restart. */
  retirementPending?: boolean;
  retirementVerifiedAt?: number;
  rollbackBundleRetained?: boolean;
  rollbackBuildIdentity?: { fingerprint: string; gitCommit: string };
  /** Serving proof is independent of the retirement receipt and never certifies deletion. */
  deployServing?: DeploymentControlComponents['schemas']['DeploymentServingProof'];
  deployCleanup?: {
    status: 'pending' | 'complete';
    generationIds: string[];
    verifiedGenerationIds: string[];
    retainedGenerationIds?: string[];
    completedAt?: number;
    error?: string;
  };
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
  localGuestSafe?: boolean;
  processStartup?: ProcessStartupReadiness;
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

// Extended end-to-end canaries remain optional. Process health and the live browser
// bundle are essential readiness checks even for fast internal deployments.
const EXTENDED_DEPLOY_CHECKS_ENABLED = true;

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

// The generation's Express router ignores letter case, so compare the prefix the same way:
// `/System/settings` reaches the same handler as `/system/settings`.
export const requiresLocalSdkAuthorization = (requestPath: string): boolean => {
  const pathname = requestPath.toLowerCase();
  return pathname.startsWith('/__aglit/deploy') ||
    pathname.startsWith('/agents/') ||
    pathname.startsWith('/tools/') ||
    pathname.startsWith('/system/') ||
    pathname.startsWith('/user/');
};

const isRemoteDesktopInputRequest = (req: http.IncomingMessage): boolean => {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    return false;
  }
  const pathname = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`).pathname;
  return /\/chats\/[^/]+\/remote-desktop\/webrtc\/input\/?$/.test(pathname);
};

type SupervisorState = {
  rollbackGenerationId?: string;
  activeGenerationId: string | null;
  generations: Record<string, RuntimeGeneration>;
  /** Independent of process-row retirement, so missing-active recovery cannot change releases. */
  lastPromotedGeneration?: RuntimeGeneration;
  sessionPins: Record<string, string>;
  updatedAt: number;
  /** Monotonic within one supervisor ownership epoch; stale queued snapshots are ignored. */
  revision: number;
};

/** Readback from the original native supervisor's status endpoint. */
export type RuntimeSupervisorStatusResponse = {
  success: boolean;
  supervisor: SupervisorState & { capabilities?: { warmUpdaterPolicyVersion?: number; ordinaryQuitVersion?: number }; process?: { pid: number } };
};

export type SupervisorOptions = {
  host?: string;
  stableRemotePort?: number;
  firstGenerationMainPort?: number;
  firstGenerationRemotePort?: number;
  appPath?: string;
  autostartGeneration?: boolean;
  /** Immutable local build entry; absent for packaged generations. */
  developmentEntryPath?: string;
  /** Acknowledged controller build, retained independently of runtime selection. */
  developmentControllerEntryPath?: string;
  /** Native-only factory; validates sealed OS owner and locally registered agent. */
  customerGuestServiceFactory?: CustomerGuestSupervisorFactory;
  startTunnel?: boolean;
  stableMainPort?: number;
  standby?: boolean;
  persistentPublisherLifecycle?: {
    reconcile(release: { appPath: string; fingerprint: string }): Promise<unknown>;
    orchestrate?(request: {
      employeeId: string;
      deviceId: string;
      displayId?: number | null;
      streamId: string;
      streamType: 'desktop' | 'app' | 'browser';
      sessionId: string;
      appId?: string;
      appName?: string;
      windowId?: string;
      windowTitle?: string;
      viewerSessionId?: string;
      forceRestart?: boolean;
    }): Promise<void>;
    getVerifiedSourceScope?(): PersistentPublisherOrchestrationRequest | null;
    authorizeSourceScope?(request: PersistentPublisherOrchestrationRequest): Promise<void>;
    restoreSourceScope?(request: PersistentPublisherOrchestrationRequest): Promise<void>;
    close(): Promise<void>;
    suspend?(): Promise<void>;
    resume?(): Promise<void>;
    getStatus(): {
      fingerprint: string;
      pid?: number;
      alive: boolean;
      ready?: boolean;
    } | null;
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
  publicBuild?: PublicDesktopBuild;
};

const CONTROL_PREFIX = '/__aglit/deploy';
const DEFAULT_MAIN_PORT = 49217;
const DEFAULT_REMOTE_PORT = 49218;
const GENERATION_PORT_STRIDE = 20;
const HEALTH_TIMEOUT_MS = 15_000;
const SUPERVISOR_HEALTH_REFRESH_MS = 2_000;
const ACTIVE_ROUTING_HEALTH_MAX_AGE_MS = 2_000;
const ROUTING_HEALTH_TIMEOUT_MS = 2_500;
const PROXY_REQUEST_TIMEOUT_MS = 30_000;
// Node's default Agent.maxSockets is Infinity. One remote tab polling tools, live-stream
// state, and session-assets opens a new 127.0.0.1 socket per request through this proxy.
// Inbound maxConnections follows kern.ipc.somaxconn (1024 on managed guests). A fixed 64
// filled from cloudflared alone (RST on /health → Cloudflare 5xx). A fixed 32 outbound
// filled under one device and queued terminal/file proxy requests.
export { GENERATION_PROXY_MAX_SOCKETS };
export const SUPERVISOR_MAX_CONNECTIONS = DEFAULT_SUPERVISOR_MAX_CONNECTIONS;
const generationProxyAgent = createGenerationProxyAgent(
  Math.floor(GENERATION_PROXY_MAX_SOCKETS / 4)
);
// SSE and SDK calls retain their existing separate concurrency budget. Fresh localhost
// sockets avoid idle reuse races without timing out approvals or replaying tool mutations.
const generationStreamProxyAgent = createGenerationProxyAgent(
  GENERATION_PROXY_MAX_SOCKETS - Math.floor(GENERATION_PROXY_MAX_SOCKETS / 4)
);

export const getGenerationProxyAgent = (): http.Agent => generationProxyAgent;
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
// Start retirement promptly after verified promotion. Provider, peer, pin and in-flight
// request checks still retain an old owner until its work drains; grace alone is not ownership.
const GENERATION_SWAP_GRACE_MS = 5_000;
// A generation whose drain endpoint has disappeared cannot be retained forever: doing so leaves
// a complete Electron/runtime tree resident after every rollout. Preserve uncertainty long enough
// for transient startup and tunnel pressure to clear, then fall back to process ownership. Live
// Grok/Codex (and sibling CLI) processes remain authoritative and block retirement until they exit.
const STALE_STARTING_GENERATION_REAP_MS = 2 * 60_000;
const ORPHAN_GENERATION_PROFILE_MIN_AGE_MS = 30 * 60_000;
const ORPHAN_IDLE_PROBE_PROFILE_MIN_AGE_MS = 5 * 60_000;
const ORPHAN_GENERATION_PROFILE_CLEANUP_LIMIT = 64;
const RECENTLY_DEMOTED_GENERATION_MIN_OVERLAP_MS = 15 * 60_000;
const ACTIVE_GENERATION_RESTART_LIMIT = 3;

async function prewarmRuntimeBundleForRecovery(appPath: string): Promise<void> {
  // Electron's archive-aware fs caches ASAR handles across generations. Read
  // physical files so closing a prewarm handle also releases the retired bundle.
  const diskFs: typeof fs = process.versions.electron ? require('original-fs') : fs;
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
      handle = await diskFs.promises.open(filePath, 'r');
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
// A runtime that fails the same way on every start (for example an identity that
// another installation now owns) must not respawn forever: each consecutive failed
// automatic recovery doubles the wait, up to one hour. A success resets it.
const MISSING_ACTIVE_RECOVERY_MAX_BACKOFF_MS = 60 * 60_000;
const ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD = 3;
const ACTIVE_GENERATION_PARTIAL_HEALTH_FAILURE_RECOVERY_THRESHOLD = 6;
const ACTIVE_GENERATION_HEALTH_FAILURE_WINDOW_MS = 5 * 60_000;
// A burst of timed-out localhost probes can be caused by temporary CPU pressure. Counting
// calls alone lets concurrent web requests exhaust the threshold in milliseconds and spawn a
// replacement that makes the pressure worse. Require the failures to persist across time too.
// A live Electron generation can miss several localhost probes while a managed bundle is
// being unpacked, signed, or indexed. Child exit handling already recovers real crashes
// immediately; health-only replacement should wait long enough to avoid multiplying that load.
const ACTIVE_GENERATION_HEALTH_FAILURE_MIN_SPAN_MS = 45_000;
const ACTIVE_GENERATION_PARTIAL_HEALTH_FAILURE_MIN_SPAN_MS = 90_000;
const ACTIVE_GENERATION_HEALTH_MONITOR_INTERVAL_MS = 10_000;
// A first-run setup generation is spawned moments before the startup probe and
// can need several seconds to listen (longer inside a cold VM).
const PENDING_SETUP_STARTUP_HEALTH_DEADLINE_MS = 90_000;
const REUSED_GENERATION_PID_SLACK_MS = 120_000;
const PENDING_SETUP_STARTUP_HEALTH_RETRY_MS = 1_000;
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
      url.pathname.endsWith('/chats/stream') ||
      (url.pathname.includes('/remote-desktop/webrtc/sessions/') &&
        url.pathname.endsWith('/events'))
    );
  } catch {
    return (
      requestUrl.includes('/events/stream') ||
      requestUrl.includes('/chats/active') ||
      requestUrl.includes('/chats/stream') ||
      (requestUrl.includes('/remote-desktop/webrtc/sessions/') && requestUrl.includes('/events'))
    );
  }
};

export const isReconnectableGenerationListRequest = (method: string | undefined, requestUrl: string): boolean => {
  if (method !== 'GET') return false;
  try {
    const pathname = new URL(requestUrl, 'http://127.0.0.1').pathname;
    return pathname === '/chats/active' || pathname === '/remote-access/api/chats/active';
  } catch {
    return false;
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
  if (method === 'POST' && /^\/chats\/[^/]+\/voice-mode$/.test(apiPath)) {
    return false;
  }
  return true;
};

export const extractRuntimeRouteIds = (req: http.IncomingMessage): string[] => {
  const ids = new Set<string>();
  const add = (value: string | null | undefined) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) ids.add(trimmed);
  };

  const parsed = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  for (const key of [
    'sessionId',
    'chatId',
    'chatSessionId',
    'runtimeSessionId',
    'runtime_session_id',
    'streamId',
  ]) {
    add(parsed.searchParams.get(key));
  }
  const runtimeSessionHeader = req.headers['x-aglit-runtime-session-id'];
  if (Array.isArray(runtimeSessionHeader)) runtimeSessionHeader.forEach(add);
  else add(runtimeSessionHeader);

  const chatMatch =
    parsed.pathname.match(/\/chats\/([^/?#]+)/) ||
    parsed.pathname.match(/\/devices\/[^/]+\/workspaces\/[^/]+\/chats\/([^/?#]+)/);
  add(chatMatch?.[1] ? decodeURIComponent(chatMatch[1]) : null);
  const sessionMatch = parsed.pathname.match(/\/sessions\/([^/?#]+)/);
  add(sessionMatch?.[1] ? decodeURIComponent(sessionMatch[1]) : null);
  return [...ids];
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
const RUNTIME_RELEASE_RETENTION = 3;
const RUNTIME_RELEASE_MIN_AGE_MS = 60 * 60 * 1000;
const CLOUDFLARE_TUNNEL_MONITOR_INTERVAL_MS = 10_000;
const CLOUDFLARE_TUNNEL_REGISTRATION_RETRY_MS = 5 * 60_000;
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
  // Development supplies Contents/MacOS/Electron rather than its containing bundle.
  // Deployment storage must remain a sibling of that bundle, never inside the live app.
  const resolvedPath = path.resolve(appPath);
  const resolvedAppPath =
    process.platform === 'darwin'
      ? (resolvedPath.match(/^(.*?\.app)(?:\/|$)/)?.[1] ?? resolvedPath)
      : resolvedPath;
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

const getCommandForPid = async (pid: number): Promise<string> => {
  if (!Number.isFinite(pid) || pid <= 0) {
    return '';
  }
  if (process.platform === 'win32') {
    return (await parseProcessList()).find(entry => entry.pid === pid)?.command ?? '';
  }
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], {
    encoding: 'utf8',
  });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
};

const listListeningPidsForPort = (port: number): number[] => {
  if (process.platform === 'win32') {
    const result = spawnSync('netstat.exe', ['-ano', '-p', 'tcp'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    if (result.status !== 0)
      throw new Error(
        `Cannot inspect Windows listening ports; refusing generation admission (status=${result.status}, error=${result.error?.message ?? result.signal ?? 'unknown'})`
      );
    return String(result.stdout)
      .split(/\r?\n/)
      .flatMap(line => {
        const columns = line.trim().split(/\s+/);
        return columns[0] === 'TCP' &&
          columns[1]?.endsWith(`:${port}`) &&
          columns[3] === 'LISTENING'
          ? [Number(columns[4])].filter(pid => Number.isInteger(pid) && pid > 0)
          : [];
      });
  }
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

// PID visibility is not socket availability: an unprivileged lsof can miss a
// root-owned listener. Bind exactly as the candidate will, without serving data.
export const isRuntimeGenerationPortAvailable = (port: number, host: string): Promise<boolean> =>
  new Promise(resolve => {
    const server = net.createServer({ pauseOnConnect: true });
    const sockets = new Set<net.Socket>();
    let settled = false;
    const settle = (available: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(available);
    };
    const finish = (available: boolean) => {
      for (const socket of sockets) socket.destroy();
      server.close(error => settle(available && !error));
    };
    const timeout = setTimeout(() => {
      finish(false);
      settle(false);
    }, 1000);
    timeout.unref?.();
    server.on('connection', socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.destroy();
    });
    server.on('error', () => finish(false));
    server.once('listening', () => finish(!settled));
    try {
      server.listen({ port, host, exclusive: true });
    } catch {
      finish(false);
    }
  });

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

// A device id supplied at launch (AGLIT_REMOTE_ACCESS_DEVICE_ID) marks a runtime
// whose identity is bound by its launcher rather than chosen by the signed-in user.
const hasLaunchDeviceIdentity = (): boolean =>
  !!(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim();

const readProcessList = async (): Promise<
  Array<{ pid: number; ppid: number; command: string; commandLine?: string; createdAt?: string; executablePath?: string }>
> => {
  if (process.platform === 'win32') {
    // Ownership queries must not block the stable SDK's HTTP event loop.
    // Always query fresh state, and reject failures rather than declaring owners idle.
    const stdout = await readWindowsProcessInventory();
    const records = JSON.parse(stdout.trim());
    if (!Array.isArray(records)) throw new Error('Windows process inventory is invalid');
    return records.map(record => ({
      pid: Number(record.ProcessId),
      ppid: Number(record.ParentProcessId),
      command: String(record.CommandLine || ''),
      commandLine: typeof record.NativeCommandLine === 'string' ? record.NativeCommandLine : undefined,
      createdAt: typeof record.CreatedAt === 'string' ? record.CreatedAt : undefined,
      executablePath: typeof record.ExecutablePath === 'string' ? record.ExecutablePath : undefined,
    }));
  }
  const psPath = fs.existsSync('/bin/ps') ? '/bin/ps' : 'ps';
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      psPath,
      ['-axo', 'pid=,ppid=,command='],
      { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024 },
      (error, output) => {
        if (error) {
          reject(new Error('Cannot inspect process ownership; preserving running generations'));
        } else if (!output.trim()) {
          reject(new Error('Process inventory is empty; preserving running generations'));
        } else {
          resolve(output);
        }
      }
    );
  });
  const records = stdout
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
  if (records.length === 0) {
    throw new Error('Process inventory is invalid; preserving running generations');
  }
  return records;
};

// Share only outstanding work: ownership must be fresh on the next drain/routing check.
// Failures reject every waiter and are never cached as an empty inventory.
let processListInFlight: ReturnType<typeof readProcessList> | undefined;
const parseProcessList = (): ReturnType<typeof readProcessList> => {
  if (!processListInFlight) {
    processListInFlight = readProcessList().finally(() => {
      processListInFlight = undefined;
    });
  }
  return processListInFlight;
};

export { isProviderCliCommand };

const isRetiredGenerationHelperCommand = (command: string, generationAppPath: string): boolean => {
  const bundleRoot = generationAppPath.endsWith('.app') ? generationAppPath : path.dirname(generationAppPath);
  const normalizedCommand = process.platform === 'win32'
    ? command.replace(/\\/g, '/').toLowerCase() : command.replace(/\\/g, '/');
  const normalizedAppPath = (process.platform === 'win32' ? bundleRoot.toLowerCase() : bundleRoot)
    .replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalizedAppPath || !normalizedCommand.includes(normalizedAppPath + '/')) {
    return false;
  }
  if (isProviderCliCommand(command) || isAglitAppRootCommand(command)) {
    return false;
  }
  return (
    normalizedCommand.includes('mcp-stdio-server.js') ||
    normalizedCommand.includes('chrome-native-host.js')
  );
};

const reapRetiredGenerationHelpers = async (generationAppPath: string): Promise<void> => {
  for (const entry of await parseProcessList()) {
    if (!isRetiredGenerationHelperCommand(entry.command, generationAppPath)) {
      continue;
    }
    if (process.platform === 'win32') {
      const fresh = (await parseProcessList()).find(candidate => candidate.pid === entry.pid);
      if (!fresh || !entry.createdAt || fresh.createdAt !== entry.createdAt ||
          fresh.ppid !== entry.ppid || fresh.command !== entry.command ||
          !isRetiredGenerationHelperCommand(fresh.command, generationAppPath)) continue;
    }
    try {
      process.kill(entry.pid, 'SIGTERM');
    } catch {
      // Process may have already exited.
    }
  }
};

const reapRetiredGenerationElectronHelpers = async (generationId: string): Promise<void> => {
  if (process.platform !== 'win32') return;
  const profilePath = path.join(
    PathManager.getUserDataPath(),
    'deploy',
    'electron-profiles',
    safeGenerationLogName(generationId)
  );
  const helperPids = (await parseProcessList())
    .filter(entry => isGenerationElectronHelperCommand(entry.command, profilePath))
    .map(entry => entry.pid);
  for (const pid of helperPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // The helper may have exited between discovery and termination.
    }
  }
  await waitForPidsToExit(helperPids, 1_500);
  const remainingPids = helperPids.filter(isPidAlive);
  if (remainingPids.length > 0) {
    throw new Error(
      `Retired generation ${generationId} still owns Electron helpers: ${remainingPids.join(', ')}`
    );
  }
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

const listAglitAppRootPids = async (): Promise<number[]> =>
  (await parseProcessList())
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

type ProviderProcessOccurrence = { createdAt: string; executablePath: string };

const readProviderProcessOccurrences = async (
  pids: readonly number[],
  observed?: Awaited<ReturnType<typeof readProcessList>>
): Promise<Map<number, ProviderProcessOccurrence>> => {
  const occurrences = new Map<number, ProviderProcessOccurrence>();
  if (pids.length === 0) return occurrences;
  if (process.platform === 'win32') {
    const requested = new Set(pids);
    for (const entry of observed ?? await parseProcessList()) {
      if (!requested.has(entry.pid)) continue;
      if (!entry.createdAt || !entry.executablePath)
        throw new Error('Provider native occurrence is unavailable; preserving its owner');
      occurrences.set(entry.pid, { createdAt: entry.createdAt, executablePath: entry.executablePath });
    }
    return occurrences;
  }
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile('/bin/ps', ['-p', pids.join(','), '-o', 'pid=,lstart=,comm='],
      { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, LC_ALL: 'C' } }, (error, output) => {
        // ps exits 1 when every requested process has already closed.
        if (error && !((error as { code?: string | number }).code === 1 && !output.trim()))
          reject(new Error('Cannot inspect provider native occurrence; preserving its owner'));
        else resolve(output);
      });
  });
  for (const line of stdout.split(/\r?\n/).filter(value => value.trim())) {
    const match = line.match(/^\s*(\d+)\s+(.{24})\s+(.+)$/);
    if (!match) throw new Error('Provider native occurrence is invalid; preserving its owner');
    let executablePath = match[3]!.trim();
    // Linux ps truncates comm to 15 characters; /proc/<pid>/exe names the exact binary.
    if (process.platform === 'linux') {
      try { executablePath = fs.readlinkSync('/proc/' + match[1] + '/exe').replace(/ \(deleted\)$/, ''); }
      catch { throw new Error('Provider native occurrence is unavailable; preserving its owner'); }
    }
    occurrences.set(Number(match[1]), { createdAt: match[2]!, executablePath });
  }
  return occurrences;
};

const isNativeProviderOccurrence = (occurrence: ProviderProcessOccurrence, command: string): boolean => {
  const executable = path.posix.basename(occurrence.executablePath.replace(/\\/g, '/')).toLowerCase();
  if (['codex', 'claude', 'copilot', 'grok', 'qwen', 'gemini'].includes(executable.replace(/\.exe$/, '')))
    return true;
  return ['node', 'node.exe'].includes(executable) && isProviderCliCommand(command);
};

export const countLiveProviderSessionsOwnedByGeneration = async (
  generation: Pick<RuntimeGeneration, 'pid'>,
  sessionIds?: readonly string[],
  options: { unreadableRegistryIsActive?: boolean } = {}
): Promise<number> => {
  if (!generation.pid) {
    return 0;
  }
  // Controller workers can retain detached native/provider owners across code
  // adoption. Only their parent's positive idle/SQL/OS closure clears custody.
  if (sessionIds === undefined && await controllerParentRetainsGeneration(generation.pid)) return 1;
  const invocationDir = PathManager.getActiveProviderInvocationsDir();
  let invocationRecords: Awaited<ReturnType<typeof readProviderInvocationRegistry>>;
  try {
    invocationRecords = await readProviderInvocationRegistry(invocationDir);
  } catch (error) {
    // An unreadable registry is not proof that the old owner is idle.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      return sessionIds !== undefined && options.unreadableRegistryIsActive === false ? 0 : 1;
    invocationRecords = [];
  }
  // A released record is durable history, not a claim on a later process that
  // reuses its PID. Keep unknown and releasing lifecycle states conservative.
  invocationRecords = invocationRecords.filter(({ record }) =>
    !['released', 'stopped', 'ended'].includes(String(record.status)));
  // The shared native I/O executor is not a conversation invocation. It must
  // fence retirement even with an empty registry, but must never select a
  // conversation's MCP owner (including when an empty session scope is supplied).
  const inspectNativeIo = sessionIds === undefined;
  if (invocationRecords.length === 0 && !inspectNativeIo) return 0;
  const requestedIds = sessionIds?.length
    ? new Set(sessionIds.map(value => value.trim()).filter(Boolean))
    : null;
  const processList = await parseProcessList();
  const ownerPids = new Set(await listProcessTreePids(generation.pid, processList));
  const nativeProcesses = new Map(processList.map(entry => [entry.pid, entry]));
  const providerPids = [...new Set(invocationRecords.map(({ record }) => Number(record.pid))
    .filter(pid => Number.isSafeInteger(pid) && pid > 0 && nativeProcesses.has(pid)))];
  const before = await readProviderProcessOccurrences(
    inspectNativeIo ? [...new Set([...providerPids, ...ownerPids])] : providerPids, processList);
  const nativeIoPids: number[] = [];
  const isNativeIoLaunch = (occurrence: ProviderProcessOccurrence, commandLine: string): boolean => {
    const executable = occurrence.executablePath.replace(/\\/g, '/');
    if (!/\/node_modules\/@openai\/codex(?:-[a-z0-9-]+)?\/vendor\/[^/]+\/bin\/codex(?:\.exe)?$/i.test(executable))
      return false;
    return [occurrence.executablePath, `"${occurrence.executablePath}"`]
      .some(program => commandLine.trim() === `${program} app-server --stdio`);
  };
  if (inspectNativeIo) for (const pid of ownerPids) {
    const native = nativeProcesses.get(pid), occurrence = before.get(pid);
    if (!native || !occurrence) continue;
    const commandLine = native.commandLine ?? native.command;
    if (/^codex(?:\.exe)?$/i.test(path.posix.basename(occurrence.executablePath.replace(/\\/g, '/'))) &&
        !commandLine.trim())
      throw new Error('Native I/O launch is unavailable; preserving its generation');
    if (!/\bapp-server\b/.test(commandLine)) continue;
    if (!isNativeIoLaunch(occurrence, commandLine))
      throw new Error('Native I/O ownership is ambiguous; preserving its generation');
    nativeIoPids.push(pid);
  }
  const matchedStreams = new Map<string, number>();
  let nativeOwnershipUnknown = false;
  for (const { filename, record } of invocationRecords) {
    try {
      const streamId = typeof record.streamId === 'string' ? record.streamId.trim() : '';
      const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
      const filenameId = filename.slice(0, -5);
      if (
        requestedIds &&
        !requestedIds.has(streamId) &&
        !requestedIds.has(sessionId) &&
        !requestedIds.has(filenameId)
      ) {
        continue;
      }
      const ownerProcessPid = Number(record.ownerProcessPid);
      const providerPid = Number(record.pid);
      const ownerMatches = Number.isFinite(ownerProcessPid) && ownerPids.has(ownerProcessPid);
      if (!ownerMatches && !ownerPids.has(providerPid)) continue;
      const native = nativeProcesses.get(providerPid), occurrence = before.get(providerPid);
      if (!native || !occurrence) continue;
      if (!isNativeProviderOccurrence(occurrence, native.command)) {
        // An active legacy record may refer to a wrapper or a reused PID. Neither
        // is permission to declare its generation idle or terminate that process.
        nativeOwnershipUnknown = true;
        continue;
      }
      matchedStreams.set(streamId || sessionId || filenameId, providerPid);
    } catch {
      // A concurrently removed or malformed record is not a live provider invocation.
    }
  }
  if (nativeOwnershipUnknown)
    throw new Error('Provider native ownership is ambiguous; preserving its owner');
  const afterProcesses = inspectNativeIo ? await parseProcessList() : undefined;
  const afterOwnerPids = inspectNativeIo
    ? new Set(await listProcessTreePids(generation.pid, afterProcesses)) : null;
  if (afterOwnerPids && [...afterOwnerPids].some(pid => !ownerPids.has(pid)))
    throw new Error('Generation native ownership changed; preserving its owner');
  if (afterProcesses?.some(native => afterOwnerPids?.has(native.pid) &&
      /\bapp-server\b/.test(native.commandLine ?? native.command) && !nativeIoPids.includes(native.pid)))
    throw new Error('Native I/O launch changed; preserving its generation');
  const after = await readProviderProcessOccurrences([...new Set([
    ...matchedStreams.values(), ...nativeIoPids, ...(inspectNativeIo ? [generation.pid] : []),
  ])], afterProcesses);
  let liveNativeIo = 0;
  for (const pid of nativeIoPids) {
    const original = before.get(pid), current = after.get(pid);
    if (!current) continue; // Normal handle closure and the thirty-second idle stop completed.
    const ownerBefore = before.get(generation.pid), ownerAfter = after.get(generation.pid);
    const native = afterProcesses?.find(entry => entry.pid === pid);
    if (!original || original.createdAt !== current.createdAt ||
        original.executablePath !== current.executablePath || !afterOwnerPids?.has(pid) ||
        !ownerBefore || !ownerAfter || ownerBefore.createdAt !== ownerAfter.createdAt ||
        ownerBefore.executablePath !== ownerAfter.executablePath || !native ||
        !isNativeIoLaunch(current, native.commandLine ?? native.command))
      throw new Error('Native I/O occurrence changed; preserving its generation');
    liveNativeIo++;
  }
  return liveNativeIo + [...matchedStreams.values()].filter(pid => {
    const original = before.get(pid), current = after.get(pid);
    if (!current) return false; // The observed provider actually closed.
    if (!original || original.createdAt !== current.createdAt ||
        original.executablePath !== current.executablePath)
      throw new Error('Provider native occurrence changed; preserving its owner');
    return true;
  }).length;
};

export const shouldRetainGenerationForWebRtcReplacement = (
  generation: Pick<
    RuntimeGeneration,
    'requiresReplacementWebRtcPeer' | 'connectedWebRtcPeerSessionIds'
  >,
  force = false
): boolean =>
  !force &&
  generation.requiresReplacementWebRtcPeer === true &&
  (generation.connectedWebRtcPeerSessionIds?.length ?? 0) > 0;

export const shouldRetainGenerationForPinnedSessions = (
  generationId: string,
  sessionPins: Record<string, string>,
  force = false
): boolean =>
  !force &&
  Object.values(sessionPins).some(pinnedGenerationId => pinnedGenerationId === generationId);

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

const installedRuntimeRoot = (appPath: string): string | null =>
  /^(.*[\\/]cli-installation)[\\/](?:runtime|runtimes[\\/][^\\/]+[\\/]runtime)[\\/][^\\/]+$/.exec(path.resolve(appPath))?.[1] ?? null;

/** True only for a plain native generation of the same CLI installation that now runs from another directory. */
const supersededInstalledRuntime = (seed: RuntimeGeneration, currentAppPath: string): boolean => {
  if (seed.runtimeReleasePath || seed.developmentEntryPath || seed.publicUpdateBuild) return false;
  const current = installedRuntimeRoot(currentAppPath);
  return Boolean(current) && installedRuntimeRoot(seed.appPath) === current &&
    normalizePathForCompare(seed.appPath) !== normalizePathForCompare(currentAppPath);
};

const isSameRecoveryRelease = (
  candidate: RuntimeGeneration,
  selected: RuntimeGeneration | null | undefined
): boolean =>
  Boolean(
    selected &&
    normalizePathForCompare(candidate.appPath) === normalizePathForCompare(selected.appPath) &&
    candidate.developmentEntryPath === selected.developmentEntryPath &&
    candidate.runtimeReleasePath === selected.runtimeReleasePath
  );

const listProcessTreePids = async (
  rootPid: number,
  observed?: Awaited<ReturnType<typeof readProcessList>>
): Promise<number[]> => {
  const processList = observed ?? await parseProcessList();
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

const terminateGenerationAppRoot = async (
  rootPid: number | undefined,
  options: { forceAfterMs?: number; reportPending?: boolean;
    observeSignal?: (outcome: 'sent' | 'failed', nativeCode: string | null) => void } = {}
): Promise<boolean> => {
  if (!rootPid || !isPidAlive(rootPid)) {
    return true;
  }
  const observe = (outcome: 'sent' | 'failed', error?: unknown) => {
    const value = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    const code = typeof value === 'string' && ['ESRCH','EPERM','EACCES','EINVAL','ENOSYS'].includes(value) ? value : null;
    try { options.observeSignal?.(outcome, code); } catch { /* Observation cannot change shutdown. */ }
  };
  try {
    process.kill(rootPid, 'SIGTERM');
    observe('sent');
  } catch (error) {
    observe('failed', error);
    return !isPidAlive(rootPid);
  }
  await waitForPidsToExit([rootPid], options.forceAfterMs ?? 1_500);
  if (isPidAlive(rootPid)) {
    if (options.reportPending !== false) console.warn(
      `[DeploySupervisor] Generation Electron pid ${rootPid} did not exit after SIGTERM; leaving descendants running`
    );
    return false;
  }
  return true;
};

const terminateProcessTree = async (
  rootPid: number | undefined,
  options: { forceAfterMs?: number; preservePids?: ReadonlySet<number> } = {}
): Promise<void> => {
  if (!rootPid || !isPidAlive(rootPid)) {
    return;
  }
  const forceAfterMs = options.forceAfterMs ?? 1500;
  const pids = (await listProcessTreePids(rootPid))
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
  const remainingPids = pids.filter(isPidAlive);
  if (remainingPids.length > 0) {
    console.warn(
      `[DeploySupervisor] Graceful process-tree shutdown timed out; preserving live pids ${remainingPids.join(', ')}`
    );
  }
};

const terminateCloudflaredDescendants = async (rootPid: number | undefined): Promise<void> => {
  if (!rootPid || !isPidAlive(rootPid)) {
    return;
  }
  const commands = new Map((await parseProcessList()).map(entry => [entry.pid, entry.command]));
  const tunnelPids = (await listProcessTreePids(rootPid)).filter(pid => {
    if (pid === rootPid) {
      return false;
    }
    const command = (commands.get(pid) ?? '').toLowerCase();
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
  const remainingPids = tunnelPids.filter(isPidAlive);
  if (remainingPids.length > 0) {
    console.warn(
      `[DeploySupervisor] Cloudflare tunnel did not exit after SIGTERM; preserving live pids ${remainingPids.join(', ')}`
    );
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

const listDirectSupervisorCloudflaredConnectorPids = async (): Promise<number[]> =>
  (await parseProcessList())
    .filter(entry => entry.ppid === process.pid && isCloudflaredTunnelRunCommand(entry.command))
    .map(entry => entry.pid);

const listCloudflaredConnectorPidsForToken = async (token: string, requireQuic = false): Promise<number[]> => {
  const trimmedToken = token.trim();
  if (!trimmedToken) {
    return [];
  }
  return (await parseProcessList())
    .filter(
      entry => entry.command.includes(trimmedToken) && isCloudflaredTunnelRunCommand(entry.command) &&
        (!requireQuic || /--protocol(?:=|\s+)quic(?:\s|$)/.test(entry.command))
    )
    .map(entry => entry.pid);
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
  const remainingPids = uniquePids.filter(isPidAlive);
  if (remainingPids.length > 0) {
    console.warn(
      `[DeploySupervisor] Cloudflare connector did not exit after SIGTERM; preserving live pids ${remainingPids.join(', ')}`
    );
  }
};

const terminateStaleSupervisorCloudflareConnectors = async (options: {
  keepPid?: number | null;
  connectorToken?: string | null;
}): Promise<number> => {
  const keepPid = options.keepPid ?? null;
  const candidatePids = new Set<number>(await listDirectSupervisorCloudflaredConnectorPids());
  if (options.connectorToken?.trim()) {
    for (const pid of await listCloudflaredConnectorPidsForToken(options.connectorToken)) {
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

const fetchJsonResult = async <T>(
  url: string,
  timeoutMs = HEALTH_TIMEOUT_MS,
  headers: Record<string, string> = {}
): Promise<{
  ok: boolean;
  status: number | null;
  data: T | null;
  error?: string;
}> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...headers },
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
  localGuestSafe?: unknown;
};

type GenerationIdentityProbe = {
  ok: boolean;
  generationId: string | null;
  localGuestSafe?: boolean;
  error?: string;
  status?: number;
};

const fetchGenerationIdentity = async (
  urls: string[],
  expectedGenerationId: string,
  timeoutMs: number,
  headers: Record<string, string> = {}
): Promise<GenerationIdentityProbe> => {
  let lastError = 'health endpoint did not respond';
  let lastStatus: number | undefined;
  for (const url of urls) {
    const result = await fetchJsonResult<GenerationHealthPayload>(url, timeoutMs, headers);
    lastStatus = result.status ?? undefined;
    const generationId =
      typeof result.data?.generationId === 'string' && result.data.generationId.trim()
        ? result.data.generationId.trim()
        : null;
    if (result.ok && generationId === expectedGenerationId) {
      return { ok: true, generationId, localGuestSafe: result.data?.localGuestSafe === true };
    }
    lastError = result.ok
      ? `generation identity mismatch at ${url}: expected ${expectedGenerationId}, received ${generationId ?? 'missing'}`
      : `health probe failed at ${url}: ${result.error ?? result.status ?? 'no response'}`;
  }
  return { ok: false, generationId: null, error: lastError, status: lastStatus };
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
  options: { timeoutMs?: number; successExitCodes?: number[] } = {}
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const stderrChunks: Buffer[] = [];
    const stdoutChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    const timeout =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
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
      if (!timedOut && code !== null && (options.successExitCodes ?? [0]).includes(code)) {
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
  // Bundle retirement must remove physical app.asar files, not traverse Electron's
  // virtual archive directories. Copying bundles uses this same unpatched boundary.
  const diskFs: typeof fs = process.versions.electron ? require('original-fs') : fs;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await diskFs.promises.rm(targetPath, { recursive: true, force: true });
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
        await runProcess(cpPath, ['-cR', sourcePath, tempPath], {
          timeoutMs: 300_000,
        });
      } catch (error) {
        console.warn(
          `[DeploySupervisor] APFS clone-copy failed for ${sourcePath}; falling back to ditto: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        await removePathRecursive(tempPath).catch(() => undefined);
        await runProcess('/usr/bin/ditto', [sourcePath, tempPath], {
          timeoutMs: 300_000,
        });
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
        // Electron's patched fs treats a physical app.asar as a directory. Use the
        // unpatched filesystem so a clone cannot drop the only launchable archive.
        const diskFs: typeof fs = process.versions.electron ? require('original-fs') : fs;
        const sourceArchive = path.join(sourcePath, 'Contents', 'Resources', 'app.asar');
        const destArchive = path.join(tempPath, 'Contents', 'Resources', 'app.asar');
        const sourceArchiveStat = diskFs.statSync(sourceArchive, {
          throwIfNoEntry: false,
        });
        const archiveMissing = (): boolean => {
          if (!sourceArchiveStat?.isFile() || sourceArchiveStat.size === 0) {
            return false;
          }
          const destArchiveStat = diskFs.statSync(destArchive, {
            throwIfNoEntry: false,
          });
          return !destArchiveStat?.isFile() || destArchiveStat.size === 0;
        };
        if (incompleteClone || archiveMissing()) {
          await removePathRecursive(tempPath);
          await runProcess('/usr/bin/ditto', [sourcePath, tempPath], {
            timeoutMs: 300_000,
          });
        }
        if (archiveMissing()) {
          throw new Error(
            `Generation application archive is missing or empty after copy: ${destArchive}`
          );
        }
      }
    } else if (process.platform === 'win32') {
      // Copy release bytes outside Electron's virtual ASAR filesystem, using the
      // same native copy path as the Windows installer. Robocopy codes 0–7 succeed.
      await runProcess(
        'robocopy.exe',
        [
          sourcePath,
          tempPath,
          '/E',
          '/XJ',
          '/MT:8',
          '/R:2',
          '/W:2',
          '/NFL',
          '/NDL',
          '/NJH',
          '/NJS',
        ],
        { timeoutMs: 1_800_000, successExitCodes: [0, 1, 2, 3, 4, 5, 6, 7] }
      );
    } else {
      await runProcess(cpPath, ['-R', sourcePath, tempPath], {
        timeoutMs: 300_000,
      });
    }
    await fs.promises.rename(tempPath, destinationPath);
  } catch (error) {
    await removePathRecursive(tempPath).catch(() => undefined);
    await removePathRecursive(destinationPath).catch(() => undefined);
    throw error;
  }
};

const getManagedRemoteAccessDeviceId = (): string | null =>
  (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim() || null;

const getFallbackDeviceId = (): string =>
  crypto
    .createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join(':'))
    .digest('hex')
    .slice(0, 16);

const getCloudflareConnectorDeviceId = (): string => {
  const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if (environment !== 'staging' && environment !== 'dev') {
    return getManagedRemoteAccessDeviceId() || getFallbackDeviceId();
  }
  const profile = PathManager.getUserDataPath();
  const installed = readInstalledEmployeeIdentity(profile);
  if (!installed) throw new Error('Scoped Cloudflare connector requires the installed employee identity');
  const key = crypto.createPublicKey(fs.readFileSync(path.join(profile, 'app-rsa-key.pem')));
  const fingerprint = crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  assertInstalledEmployeeOwner(installed, installed.deviceId, fingerprint);
  return installed.deviceId;
};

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
        path.join(path.dirname(executablePath), 'resources', 'app.asar.unpacked'),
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

const assertLaunchableAppPath = (appPath: string, developmentEntryPath?: string): void => {
  if (appPath.endsWith('.app') && !fs.existsSync(appPath)) {
    throw new Error(`Generation app bundle does not exist: ${appPath}`);
  }
  const executablePath = resolveAppExecutable(appPath);
  if (!fs.existsSync(executablePath)) {
    throw new Error(`Generation executable does not exist: ${executablePath}`);
  }
  if (appPath.endsWith('.app') && !developmentEntryPath) {
    const archive = path.join(appPath, 'Contents', 'Resources', 'app.asar');
    // app.asar.unpacked alone cannot bootstrap Electron. Fail before creating a child,
    // even when the executable and the containing immutable directory survived.
    // Electron's fs presents an ASAR as a virtual directory. Validate the physical
    // archive with its unpatched filesystem; ordinary Node already uses disk fs.
    const diskFs: typeof fs = process.versions.electron ? require('original-fs') : fs;
    const stat = diskFs.statSync(archive, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size === 0) {
      throw new Error(`Generation application archive is missing or empty: ${archive}`);
    }
    diskFs.accessSync(archive, fs.constants.R_OK);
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
  rollbackGenerationId: state.rollbackGenerationId,
  revision: state.revision,
  activeGenerationId: state.activeGenerationId,
  lastPromotedGeneration: state.lastPromotedGeneration
    ? { ...state.lastPromotedGeneration }
    : undefined,
  updatedAt: state.updatedAt,
  sessionPins: { ...state.sessionPins },
  generations: Object.fromEntries(
    Object.entries(state.generations).map(([id, generation]) => [
      id,
      {
        ...generation,
        deployCleanup: generation.deployCleanup
          ? {
              ...generation.deployCleanup,
              generationIds: [...generation.deployCleanup.generationIds],
              verifiedGenerationIds: [...generation.deployCleanup.verifiedGenerationIds],
            }
          : undefined,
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
    {
      buildInfoPath: path.join(runtimeRoot, 'build-info.json'),
      artifactRoot: runtimeRoot,
    },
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

const readProductionRuntime = (appPath: string, releasePath: string): {
  root: string; entryPath: string; manifest: { buildInfo: NonNullable<ReturnType<typeof getDesktopBuildInfo>> };
} => {
  const profileRoot = PathManager.getUserDataPath(), root = path.resolve(releasePath);
  const allowed = [path.join(profileRoot, 'deploy', 'runtime-github', 'releases'), path.join(profileRoot, 'deploy', 'runtime-releases')];
  if (!allowed.includes(path.dirname(root))) throw Error('Runtime release must remain in its original private profile');
  return verifyRuntimeDirectory(root, runtimeReleasePublicKey, readBuildInfoForAppPath(appPath),
    resolveRuntimeRootForAppPath(appPath), profileRoot);
};

const readGenerationBuildInfo = (generation: RuntimeGeneration): ReturnType<typeof getDesktopBuildInfo> =>
  generation.runtimeReleasePath
    ? generation.runtimeBuildInfo || readProductionRuntime(generation.appPath, generation.runtimeReleasePath).manifest.buildInfo
    : readBuildInfoForAppPath(generation.appPath);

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
  appPath: string,
  compiledEntryPath?: string
): { appPath: string; fingerprint: string } | null => {
  if (!compiledEntryPath) {
    const fingerprint = readBuildInfoForAppPath(appPath)?.publisherFingerprint?.trim();
    return fingerprint ? { appPath, fingerprint } : null;
  }
  // An explicit development entry selects the executed publisher artifacts even
  // when its native shell has a packaged manifest. Using that shell's fingerprint
  // would replace a healthy publisher with unrelated packaged code at activation.
  const hash = crypto.createHash('sha256');
  for (const filename of [
    'persistent-desktop-publisher.html',
    'persistent-desktop-publisher-renderer.js',
    'persistent-desktop-publisher-preload.js',
  ]) {
    const artifact = path.join(path.dirname(compiledEntryPath), filename);
    if (!fs.existsSync(artifact)) return null;
    hash.update(filename).update(fs.readFileSync(artifact));
  }
  return { appPath: compiledEntryPath, fingerprint: hash.digest('hex') };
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

const controllerAdoptions = new WeakSet<object>();
// Persisted publicUpdateBuild metadata cannot populate this admission map.
const publicWindowsWorkerBuilds = new WeakMap<RuntimeGeneration,PublicDesktopBuild>();
const publicWindowsWorkerReadmissions = new WeakMap<RuntimeGeneration,Promise<PublicDesktopBuild>>();

// Keep startup coordination outside the instance layout used by live controller adoption.
const initialStartupSupervisors = new WeakSet<object>();

export class RuntimeGenerationSupervisor {
  // Increment for changes to instance-state meaning that cannot preserve a live owner.
  static readonly controllerStateVersion = 1;
  private readonly host: string;
  private readonly stableRemotePort: number;
  private readonly appPath: string;
  private readonly statePath: string;
  private readonly storageManager: FileStorageManager;
  private readonly children = new Map<string, ChildProcess>();
  private windowsDevelopmentRetirements=new Set<Promise<void>>();
  private readonly server: http.Server;
  private mainServer: http.Server | null = null;
  // Keep the retired controller's own-property layout for preserving service adoption.
  // This inert slot has no extension updater or dependency behind it.
  private managedChromeExtensionRefreshPromise: null = null;
  private readonly isStandby: boolean;
  private tunnelProcess: ChildProcess | null = null;
  private adoptedTunnelPid: number | null = null;
  private tunnelStartupPromise: Promise<void> | null = null;
  private cloudflareTunnelRegistrationRetryAt = 0;
  private tunnelMonitorTimer: NodeJS.Timeout | null = null;
  private tunnelMonitorInFlight = false;
  private cloudflarePublicAliasFailures: {
    count: number;
    firstAt: number;
    lastAt: number;
  } | null = null;
  private reapTimer: NodeJS.Timeout | null = null;
  private activeHealthMonitorTimer: NodeJS.Timeout | null = null;
  private activeHealthMonitorInFlight = false;
  private reapPromise: Promise<void> | null = null;
  private reapForceRequested = false;
  private reapForceActive = false;
  private activeRecoveryPromise: Promise<void> | null = null;
  private promotionInFlightGenerationId: string | null = null;
  private readonly generationHealthChecks = new Map<string, Promise<RuntimeHealth>>();
  private readonly retiringGenerationIds = new Set<string>();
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
  private missingActiveRecoveryFailures = 0;
  private isClosing = false;
  private preserveGenerationsOnClose = false;
  private stateWritesFrozen = false;
  private forwardingController: RuntimeGenerationSupervisor | null = null;
  private state: SupervisorState = {
    activeGenerationId: null,
    generations: {},
    sessionPins: {},
    updatedAt: now(),
    revision: 0,
  };
  private stateLoadPromise: Promise<void> = Promise.resolve();
  private stateWriteTail: Promise<void> = Promise.resolve();
  private readonly stateWriter = new CoalescedStateWriter<SupervisorState>(snapshot =>
    this.writeStateSnapshot(snapshot)
  );
  private latestQueuedStateRevision = 0;
  private latestCommittedStateRevision = 0;
  private readonly inFlightVolatileInputKeys = new Set<string>();
  private getCustomerGuestService(): CustomerGuestSupervisorLifecycle | undefined {
    if (!this.options.customerGuestServiceFactory || this.isStandby) return undefined;
    // Preserve one owner through guarded in-process controller adoption. Standby spreads
    // must not acquire the service or duplicate its model/browser endpoints.
    const key = Symbol.for('aglit.customer-guest-supervisor-service');
    const options = this.options as SupervisorOptions & { [key: symbol]: CustomerGuestSupervisorLifecycle };
    if (!options[key]) Object.defineProperty(options, key, {
      value: new CustomerGuestSupervisorLifecycle(this.options.customerGuestServiceFactory, {
        observeRuntimeJob: sessionId => process.platform === 'win32'
          ? measureCustomerWindowsRuntimeObservation(() => this.observeCustomerRuntimeSessionJob(sessionId))
          : this.observeCustomerRuntimeSessionJob(sessionId),
        getSelectedRuntime: () => {
          const generation = this.getActiveGeneration();
          if (this.isClosing || !generation || (generation.status !== 'ready' && !this.isPendingCustomerSetupGeneration(generation)) || !this.isGenerationRoutable(generation) || !isRuntimeExecutionReady(generation.lastHealth)) return null;
          if (generation.developmentEntryPath && this.options.developmentEntryPath) {
            const held = process.platform==='win32'?holdWindowsDevelopmentCustomerWorker(generation.developmentEntryPath):holdDevelopmentCustomerWorker(generation.developmentEntryPath);
            try { return Object.freeze({ generationId: generation.id, source: held.source }); } finally { held.close(); }
          }
          // Observation/cache hint only. Cold public metadata does not admit code;
          // acquireRuntimeWorker must independently return its held verified lease.
          const source = generation.runtimeReleasePath ? generation.runtimeBuildInfo?.gitCommit :
            generation.publicUpdateBuild?.sourceCommit ?? getDesktopBuildInfo()?.gitCommit;
          return source && /^[a-f0-9]{40}$/.test(source) ? Object.freeze({ generationId: generation.id, source }) : null;
        },
        acquireRuntimeWorker: () => this.acquireCustomerRuntimeWorker(),
      }),
    });
    return options[key];
  }

  private async observeCustomerRuntimeSessionJob(sessionId: string): Promise<CustomerGuestRuntimeJobObservation> {
    // This capability observes registered native work; it never admits a model request.
    // The factory's sealed receipt and private SDK session remain independent authority.
    if (this.isClosing || this.isStandby || !/^[A-Za-z0-9._-]{1,128}$/.test(sessionId)) return { state: 'unknown' };
    const service = this.getCustomerGuestService();
    if (!service) return { state: 'unknown' };
    try {
      const employeeId = await service.resolveCanaryAgent('runtime-job');
      markCustomerWindowsRuntimeObservation('initialCanary');
      const sdkPort = this.options.stableMainPort;
      if (!sdkPort) return { state: 'unknown' };
      const response = await fetch(`http://127.0.0.1:${sdkPort}/customer-guest/session-job-state`, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...getLocalSdkAuthorizationHeaders() },
        body: JSON.stringify({ sessionId }), signal: AbortSignal.timeout(8000),
      });
      // Only a positive closed state response proves terminal/cancelled work.
      // A generic 403/transport failure remains unknown and retains affinity.
      if (!response.ok || !response.body) { await response.body?.cancel(); return { state: 'unknown' }; }
      const reader = response.body.getReader();
      let body = '', size = 0;
      try {
        for (;;) { const chunk = await reader.read(); if (chunk.done) break;
          size += chunk.value.length; if (size > 4096) throw new Error('Private SDK observation exceeded its bound');
          body += Buffer.from(chunk.value).toString('utf8'); }
      } finally { await reader.cancel().catch(() => undefined); }
      const scope = JSON.parse(body);
      markCustomerWindowsRuntimeObservation('sdkState');
      if (!scope || Object.keys(scope).sort().join(',') !== 'kind,local_installation_id,sessionId,state' ||
          scope.kind !== 'customer-local-session-job-state-v1' || scope.sessionId !== sessionId ||
          !['active', 'held', 'completed', 'cancelled'].includes(scope.state) ||
          typeof scope.local_installation_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scope.local_installation_id)) return { state: 'unknown' };
      if (this.isClosing || await service.resolveCanaryAgent('runtime-job') !== employeeId) return { state: 'unknown' };
      markCustomerWindowsRuntimeObservation('middleCanary');
      if (scope.state === 'completed') return { state: 'inactive' };
      if (scope.state === 'cancelled') return { state: 'revoked' };
      const records = await readProviderInvocationRegistry(PathManager.getActiveProviderInvocationsDir());
      markCustomerWindowsRuntimeObservation('registry');
      const generations = await Promise.all(Object.values(this.state.generations)
        .filter(generation => generation.pid && isPidAlive(generation.pid))
        .map(async generation => ({ generationId: generation.id, ownerPids: new Set(await listProcessTreePids(generation.pid!)) })));
      markCustomerWindowsRuntimeObservation('processInventory');
      if (this.isClosing || await service.resolveCanaryAgent('runtime-job') !== employeeId) return { state: 'unknown' };
      markCustomerWindowsRuntimeObservation('finalCanary');
      const observed = observeCustomerRuntimeJob(records, employeeId, sessionId, generations, isPidAlive);
      markCustomerWindowsRuntimeObservation('jobJoin');
      return observed;
    } catch { return { state: 'unknown' }; }
  }

  private getCustomerWorkerLeases(): Map<object, { generationId: string; root?: string }> {
    const key = Symbol.for('aglit.customer-guest-runtime-worker-leases');
    const options = this.options as SupervisorOptions & { [key: symbol]: Map<object, { generationId: string; root?: string }> };
    if (!options[key]) Object.defineProperty(options, key, { value: new Map() });
    return options[key];
  }

  private async holdCustomerPublicNativeWorker(generation: RuntimeGeneration): Promise<{
    root: string; source: string; files: Array<{ path: string; sha256: string; bytes: number }>;
    assertCurrent(): void; close(): void;
  }> {
    // A selected generation ID or its persisted build claims are not admission.
    // Only the actual signed Mac bundle may authorize its held worker manifest.
    const expected = generation.publicUpdateBuild && { ...generation.publicUpdateBuild };
    if (process.platform !== 'darwin' || !expected || generation.runtimeReleasePath || generation.developmentEntryPath ||
      !generation.appPath.endsWith('.app') || generation.appPath === this.appPath ||
      Object.keys(expected).sort().join(',') !== 'archiveSha256,fingerprint,sourceCommit,version' ||
      !/^[a-f0-9]{40}$/.test(expected.sourceCommit) || !/^[a-f0-9]{64}$/.test(expected.fingerprint) ||
      !/^[a-f0-9]{64}$/.test(expected.archiveSha256) || !/^\d+\.\d+\.\d+$/.test(expected.version)) {
      throw new Error('Selected public native worker admission required');
    }
    const root = path.join(generation.appPath, 'Contents', 'Resources', 'app.asar.unpacked');
    const manifest = path.join(root, 'dist-electron', 'desktop-app', 'build-info.json');
    const appStat = fs.lstatSync(generation.appPath), rootStat = fs.lstatSync(root), before = fs.lstatSync(manifest);
    const directory = (file: string, initial: fs.Stats) => {
      const current = fs.lstatSync(file);
      if (!initial.isDirectory() || initial.isSymbolicLink() || !current.isDirectory() || current.isSymbolicLink() ||
        ![0, process.getuid!()].includes(initial.uid) || (initial.mode & 0o022) ||
        current.dev !== initial.dev || current.ino !== initial.ino || current.uid !== initial.uid || current.mode !== initial.mode ||
        fs.realpathSync(file) !== file) throw new Error('Public native worker root changed');
    };
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 8 * 1024 * 1024 ||
      ![0, process.getuid!()].includes(before.uid) || (before.mode & 0o022) || fs.realpathSync(manifest) !== manifest) {
      throw new Error('Held public native worker manifest required');
    }
    const descriptor = fs.openSync(manifest, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stamp = (stat: fs.Stats) => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    let closed = false;
    const close = () => { if (!closed) {
      const current = fs.fstatSync(descriptor);
      if (current.dev !== before.dev || current.ino !== before.ino) throw new Error('Public native worker descriptor changed before closure');
      fs.closeSync(descriptor); closed = true;
    } };
    const assertCurrent = () => {
      if (closed) throw new Error('Public native worker manifest is closed');
      directory(generation.appPath, appStat); directory(root, rootStat);
      if (stamp(fs.fstatSync(descriptor)) !== stamp(before) || stamp(fs.lstatSync(manifest)) !== stamp(before) ||
        fs.realpathSync(manifest) !== manifest) throw new Error('Public native worker manifest changed');
    };
    try {
      assertCurrent(); const bytes = fs.readFileSync(descriptor); assertCurrent();
      if (bytes.length !== before.size) throw new Error('Public native worker manifest is incomplete');
      const info = JSON.parse(bytes.toString('utf8'));
      // Verification is asynchronous and bounded, leaving serving API/Codex owners running.
      await new Promise<void>((resolve, reject) => {
        execFile('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
          require('../../../../shared/desktop-environment.cjs').macPublisherRequirement(process.env.AGLIT_DESKTOP_ENVIRONMENT), generation.appPath],
        { timeout: 30000, maxBuffer: 262144 }, error => error ? reject(new Error('Public native worker publisher verification failed')) : resolve());
      });
      assertCurrent();
      if (!info || info.dirty !== false || info.gitCommit !== expected.sourceCommit || info.version !== expected.version ||
        info.fingerprint !== expected.fingerprint || !Array.isArray(info.files)) throw new Error('Public native worker identity differs');
      const files = ['electron/customer-mac-guest-worker.js'].map(relative => {
        const rows = info.files.filter((file: { path?: unknown }) => file?.path === relative), row = rows[0];
        if (rows.length !== 1 || !/^[a-f0-9]{64}$/.test(row.sha256) || !Number.isSafeInteger(row.bytes) ||
          row.bytes < 1 || row.bytes > 64 * 1024 * 1024) throw new Error('Closed public native worker record required');
        return Object.freeze({ path: relative, sha256: row.sha256 as string, bytes: row.bytes as number });
      });
      return { root, source: expected.sourceCommit, files, assertCurrent, close };
    } catch (error) { close(); throw error; }
  }

  private isPendingCustomerSetupGeneration(generation: RuntimeGeneration): boolean {
    if (!this.options.customerGuestServiceFactory || generation.initialSetup?.state !== 'pending' ||
        generation.lastHealth?.localGuestSafe !== true) return false;
    if (generation.developmentEntryPath) return Boolean(this.options.developmentEntryPath);
    if (process.platform !== 'darwin' || this.options.developmentEntryPath || generation.runtimeReleasePath ||
        generation.appPath !== this.appPath) return false;
    const baseline = getDesktopBuildInfo();
    return baseline?.dirty === false &&
      generation.initialSetup.sourceCommit === baseline.gitCommit &&
      generation.initialSetup.fingerprint === baseline.fingerprint;
  }

  private async ensureSelectedPublicWindowsWorker(generation:RuntimeGeneration):Promise<PublicDesktopBuild>{
    if(process.platform!=='win32'||!this.options.customerGuestServiceFactory||this.isClosing||this.isStandby||
      this.getActiveGeneration()!==generation||generation.status!=='ready'||!this.isGenerationRoutable(generation)||
      generation.appPath===this.appPath||!generation.publicUpdateBuild||generation.runtimeReleasePath||generation.developmentEntryPath)throw Error('Selected original public Windows worker required');
    const owner=readCustomerGuestLocalOwner(PathManager.getUserDataPath());
    if(owner?.kind!=='customer-windows-local-guest-owner-v1')throw Error('Original Windows customer worker owner required');
    const admitted=publicWindowsWorkerBuilds.get(generation);if(admitted)return admitted;
    let pending=publicWindowsWorkerReadmissions.get(generation);
    if(!pending){
      const expected={appPath:generation.appPath,...generation.publicUpdateBuild},expectedClaims=JSON.stringify(generation.publicUpdateBuild),expectedPid=generation.pid;
      pending=readmitPublicDesktopWindowsWorker(PathManager.getUserDataPath(),expected).then(build=>{
        if(this.isClosing||this.isStandby||this.getActiveGeneration()!==generation||generation.pid!==expectedPid||generation.status!=='ready'||!this.isGenerationRoutable(generation)||generation.appPath!==expected.appPath||JSON.stringify(generation.publicUpdateBuild)!==expectedClaims||
          JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath()))!==JSON.stringify(owner))throw Error('Selected Windows worker changed during public re-admission');
        publicWindowsWorkerBuilds.set(generation,build);return build;
      }).finally(()=>publicWindowsWorkerReadmissions.delete(generation));
      publicWindowsWorkerReadmissions.set(generation,pending);
    }
    return pending;
  }

  private async acquireCustomerRuntimeWorker(): Promise<CustomerGuestRuntimeWorkerLease> {
    if (this.isClosing || this.isStandby || !this.options.customerGuestServiceFactory) throw new Error('Customer runtime owner unavailable');
    const generation = this.getActiveGeneration();
    if (!generation || (generation.status !== 'ready' && !this.isPendingCustomerSetupGeneration(generation)) || !this.isGenerationRoutable(generation) || !isRuntimeExecutionReady(generation.lastHealth)) throw new Error('Customer runtime not selected or ready');
    // Observe the admitted generation without repeating native OS probes. Prove
    // its pending native owner when acquiring code, before granting execution.
    if (generation.status !== 'ready' && !generation.developmentEntryPath &&
        readCustomerGuestLocalOwner(PathManager.getUserDataPath())?.kind !== 'customer-local-guest-owner-v1')
      throw new Error('Original customer setup owner required');
    if (!['darwin', 'win32'].includes(process.platform)) throw new Error('Unsupported customer guest platform');
    const relative = `electron/customer-${process.platform === 'darwin' ? 'mac' : 'windows'}-guest-worker.js`;
    const nativeRoot = resolveRuntimeRootForAppPath(this.appPath);
    let root: string;
    let source: string | undefined;
    let record: { sha256: string; bytes: number } | undefined;
    let rootCustody: { assertCurrent(): void; close(): void | Promise<void> } | undefined;
    let assertRootCurrent: () => void;
    let developmentWorkerRoot: string | undefined;
    if (generation.developmentEntryPath && this.options.developmentEntryPath) {
      const development = process.platform==='win32'?holdWindowsDevelopmentCustomerWorker(generation.developmentEntryPath):holdDevelopmentCustomerWorker(generation.developmentEntryPath);
      rootCustody = development; root = development.root; developmentWorkerRoot = root; source = development.source;
      record = development.files.find((file: { path: string }) => file.path === relative);
      assertRootCurrent = () => development.assertCurrent();
    } else if (generation.runtimeReleasePath) {
      const verified = verifyRuntimeDirectory(generation.runtimeReleasePath, runtimeReleasePublicKey,
        readBuildInfoForAppPath(this.appPath), nativeRoot, PathManager.getUserDataPath());
      root = verified.root;
      source = verified.manifest.source;
      record = verified.manifest.files.find((file: { path: string }) => file.path === `dist-electron/desktop-app/${relative}`);
      rootCustody = await holdRuntimeCustody(root, PathManager.getUserDataPath());
      assertRootCurrent = () => rootCustody!.assertCurrent();
    } else if (process.platform === 'win32' && generation.appPath !== this.appPath && generation.publicUpdateBuild) {
      const owner=readCustomerGuestLocalOwner(PathManager.getUserDataPath());
      if(!owner||owner.kind!=='customer-windows-local-guest-owner-v1')throw Error('Original Windows customer worker owner required');
      const build=await this.ensureSelectedPublicWindowsWorker(generation);
      const native=await holdPublicDesktopWindowsWorker(build,generation.appPath);
      try{if(JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath()))!==JSON.stringify(owner))throw Error('Original Windows customer worker owner changed');}
      catch(error){await native.close();throw error;}
      rootCustody={assertCurrent:native.assertCurrent,close:()=>native.close()};
      root=native.root;source=native.source;record=native.files.find(file=>file.path===relative);
      assertRootCurrent=()=>{
        native.assertCurrent();
        if(JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath()))!==JSON.stringify(owner))throw Error('Original Windows customer worker owner changed');
      };
    } else if (generation.appPath !== this.appPath && generation.publicUpdateBuild && process.platform === 'darwin') {
      const native = await this.holdCustomerPublicNativeWorker(generation);
      rootCustody = native; root = native.root; source = native.source;
      record = native.files.find(file => file.path === relative);
      assertRootCurrent = () => native.assertCurrent();
    } else {
      // The first worker is admitted by the immutable manifest of this executing
      // native controller. Do not trust a later named app's mutable manifest.
      if (generation.appPath !== this.appPath || generation.developmentEntryPath) throw new Error('Customer worker requires its native baseline');
      const baseline = getDesktopBuildInfo();
      if (!baseline || baseline.dirty !== false) throw new Error('Clean native worker baseline required');
      root = nativeRoot;
      source = baseline.gitCommit ?? undefined;
      record = baseline.files?.find(file => file.path === relative);
      const nativeStat = fs.lstatSync(root);
      if (!nativeStat.isDirectory() || nativeStat.isSymbolicLink() || fs.realpathSync(root) !== root) throw new Error('Native worker root custody denied');
      assertRootCurrent = () => {
        const current = fs.lstatSync(root);
        if (current.dev !== nativeStat.dev || current.ino !== nativeStat.ino || current.isSymbolicLink() || fs.realpathSync(root) !== root) throw new Error('Native worker root changed');
      };
    }
    let held: { workerExports: Record<string, unknown>; assertCurrent(): void; close(): void } | undefined;
    try {
      if (this.isClosing || this.isStandby || this.getActiveGeneration() !== generation) throw new Error('Selected worker changed during admission');
      if (!source || !/^[a-f0-9]{40}$/.test(source) || !record) throw new Error('Selected release has no admitted customer worker');
      const workerRoot = developmentWorkerRoot ?? path.join(root, 'dist-electron/desktop-app');
      held = loadHeldCustomerGuestWorker({ file: path.join(workerRoot, relative), record, assertRootCurrent });
      const exportName = process.platform === 'darwin' ? 'createCustomerMacGuestModelWorker' : 'createCustomerWindowsGuestModelWorker';
      if (typeof held!.workerExports[exportName] !== 'function') throw new Error('Customer runtime worker ABI missing');
      if (this.isClosing || this.getActiveGeneration() !== generation) throw new Error('Selected worker changed during admission');
      const heldWorker = held!;
      const leaseKey = {};
      const leases = this.getCustomerWorkerLeases();
      leases.set(leaseKey, { generationId: generation.id, root: generation.runtimeReleasePath });
      let released = false, retiring = false, workerClosed = false, rootClosed = !rootCustody;
      let releaseAttempt: Promise<void> | undefined;
      return Object.freeze({ generationId: generation.id, source, workerExports: Object.freeze({ ...heldWorker.workerExports }),
        assertCurrent: () => { if (retiring || released || this.isClosing) throw new Error('Customer worker lease unavailable'); heldWorker.assertCurrent(); },
        release: () => {
          if (released) return Promise.resolve();
          if (releaseAttempt) return releaseAttempt;
          retiring = true;
          const attempt = (async () => {
            let failure: unknown, failed = false;
            const close = async (phase: 'worker-file' | 'root-custody', action: () => void | Promise<void>) => {
              try { await action(); }
              catch (error) {
                if (!failed) failure = error;
                failed = true;
                const value = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
                const code = typeof value === 'string' && ['EBADF', 'EIO', 'EINVAL', 'EBUSY', 'EPERM', 'EACCES'].includes(value) ? value : null;
                try { console.warn('[DeploySupervisor] Customer worker lease closure unconfirmed', { phase, code }); } catch { /* Preserve closure evidence if diagnostic output is unavailable. */ }
              }
            };
            // Independent custody must each settle. Keep the generation pin and
            // completed-step state if either close fails; never close twice on retry.
            if (!workerClosed) await close('worker-file', () => { heldWorker.close(); workerClosed = true; });
            if (!rootClosed) await close('root-custody', async () => { await rootCustody!.close(); rootClosed = true; });
            if (failed) throw failure;
            released = true; leases.delete(leaseKey);
          })();
          releaseAttempt = attempt;
          const settled = () => { if (releaseAttempt === attempt) releaseAttempt = undefined; };
          // Both outcomes join this attempt; a failed close remains retryable
          // without spawning an overlapping close or detached rejection.
          void attempt.then(settled, settled);
          return attempt;
        },
      });
    } catch (error) { try { held?.close(); } finally { await rootCustody?.close(); } throw error; }
  }

  private getGenerationConnections(): Map<string, number> {
    // Keep the owner layout unchanged for preserving service adoption. A stable
    // symbol on the existing options object survives module/prototype replacement;
    // standby option spreads intentionally do not inherit this connection ownership.
    const key = Symbol.for('aglit.runtime-generation-connections');
    const options = this.options as SupervisorOptions & { [key: symbol]: Map<string, number> };
    if (!options[key]) Object.defineProperty(options, key, { value: new Map<string, number>() });
    return options[key];
  }

  private trackGenerationConnection(id: string): () => void {
    const connections = this.getGenerationConnections();
    connections.set(id, (connections.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (connections.get(id) ?? 1) - 1;
      if (remaining > 0) connections.set(id, remaining);
      else connections.delete(id);
    };
  }

  private getReconnectableGenerationListStreams(): Map<string, Set<() => void>> {
    // Preserve response ownership through controller service adoption, like connection counts.
    const key = Symbol.for('aglit.runtime-generation-list-streams');
    const options = this.options as SupervisorOptions & { [key: symbol]: Map<string, Set<() => void>> };
    if (!options[key]) Object.defineProperty(options, key, { value: new Map<string, Set<() => void>>() });
    return options[key];
  }

  private trackReconnectableGenerationListStream(id: string, close: () => void): () => void {
    const owners = this.getReconnectableGenerationListStreams();
    const streams = owners.get(id) ?? new Set<() => void>();
    owners.set(id, streams);
    streams.add(close);
    return () => {
      streams.delete(close);
      if (streams.size === 0 && owners.get(id) === streams) owners.delete(id);
    };
  }

  private closeReconnectableGenerationListStreams(generation: RuntimeGeneration): void {
    const streams = this.getReconnectableGenerationListStreams().get(generation.id);
    if (
      !streams?.size || this.isClosing || this.promotionInFlightGenerationId ||
      this.state.generations[generation.id] !== generation || generation.status !== 'draining' ||
      this.state.activeGenerationId === generation.id || this.getActiveGeneration()?.lastHealth?.ok !== true
    ) return;
    // Called only after the reaper's provider, peer, pin and grace gates. Close confirmed
    // reconnectable GET list streams even while another request drains; other connections
    // retain their ownership and must finish naturally before runtime retirement.
    for (const close of [...streams]) close();
  }
  private readonly latestQueuedVolatileInputs = new Map<
    string,
    {
      request: { employeeId: string; sessionId: string };
      packet: Record<string, unknown>;
    }
  >();

  private ordinaryQuitState(): { active?: OrdinaryQuitAttempt; attempts: Map<string, OrdinaryQuitAttempt> } {
    const key = Symbol.for('aglit.ordinary-desktop-quit');
    const options = this.options as SupervisorOptions & {
      [key: symbol]: { active?: OrdinaryQuitAttempt; attempts: Map<string, OrdinaryQuitAttempt> };
    };
    if (!options[key]) Object.defineProperty(options, key, { value: { attempts: new Map() } });
    return options[key];
  }

  private ordinaryQuitReserved(): boolean {
    return Boolean(this.ordinaryQuitState().active);
  }

  constructor(private readonly options: SupervisorOptions = {}) {
    this.options.developmentControllerEntryPath ??= this.options.developmentEntryPath;
    // Cache the manifest of the loaded code before a deploy can replace canonical files.
    getDesktopBuildInfo();
    this.host = options.host || process.env.REMOTE_ACCESS_HOST || '127.0.0.1';
    this.stableRemotePort =
      options.stableRemotePort ?? readIntEnv('REMOTE_ACCESS_SERVER_PORT', 49118);
    this.appPath = options.developmentEntryPath
      ? path.resolve(options.appPath || defaultAppPath())
      : normalizeManagedAppPath(options.appPath || defaultAppPath());
    if (!options.developmentEntryPath) {
      // this.appPath selects the generation to launch, which can still be an
      // older bundle during controller replacement. The worker belongs to this
      // loaded service (including preserving adoption), never that target app.
      const artifactRoot = path.resolve(__dirname, "..");
      const service = JSON.parse(fs.readFileSync(path.join(artifactRoot, "build-info.json"), "utf8"));
      bindPublicDesktopActivationManifest(artifactRoot, service.files);
    }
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
      employeeId: string;
      sessionId: string;
    },
    packet: Record<string, unknown>
  ): Promise<void> {
    const inputType = typeof packet.type === 'string' ? packet.type : 'unknown';
    const volatileInputKey = publisherInputCoalesceKey(request, packet);
    if (volatileInputKey && this.inFlightVolatileInputKeys.has(volatileInputKey)) {
      // Bound pointer and scroll traffic until the generation accepts the current request.
      // Keep the latest pointer position and accumulate queued scroll distance; otherwise
      // scroll bursts flood localhost ahead of clicks, keys, and health probes.
      this.latestQueuedVolatileInputs.set(volatileInputKey, {
        request: { ...request },
        packet: coalescePublisherInput(
          this.latestQueuedVolatileInputs.get(volatileInputKey)?.packet,
          packet
        ),
      });
      return;
    }
    if (volatileInputKey) {
      this.inFlightVolatileInputKeys.add(volatileInputKey);
    }
    const releaseVolatileInputSlot = (): void => {
      if (!volatileInputKey || !this.inFlightVolatileInputKeys.delete(volatileInputKey)) {
        return;
      }
      const queued = this.latestQueuedVolatileInputs.get(volatileInputKey);
      this.latestQueuedVolatileInputs.delete(volatileInputKey);
      if (!queued) {
        return;
      }
      setImmediate(() => {
        void this.dispatchPersistentPublisherInput(queued.request, queued.packet).catch(error => {
          console.warn('[DeploySupervisor] Coalesced desktop input dispatch failed:', error);
        });
      });
    };

    // The persistent publisher peer lives in the supervisor renderer. Native
    // Inject is generation-local, so every packet follows the one active runtime
    // pointer. Session pinning would leave mouse/keyboard on a retired runtime
    // while supervisor-owned video continues from a different process.
    const activeGeneration = this.getActiveGeneration();
    const generation = activeGeneration;
    if (!generation || generation.status === 'stopped' || generation.status === 'failed') {
      releaseVolatileInputSlot();
      throw new Error('No active runtime generation is available for desktop input');
    }
    const body = Buffer.from(JSON.stringify({ ...packet, employeeId: request.employeeId }), 'utf8');
    const route = `/chats/${encodeURIComponent(request.sessionId)}/remote-desktop/webrtc/input`;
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
            releaseVolatileInputSlot();
            if (status >= 200 && status < 300) {
              if (acceptMs >= PERSISTENT_PUBLISHER_SLOW_INPUT_MS) {
                console.warn('[DeploySupervisor] Slow desktop input accept', {
                  ...timing,
                  acceptMs,
                });
              }
              settle();
              return;
            }
            console.warn('[DeploySupervisor] Desktop input dispatch returned HTTP error', {
              ...timing,
              status,
              acceptMs,
            });
            settle(new Error(`Desktop input runtime admission failed (HTTP ${status})`));
          });
          response.on('error', error => {
            releaseVolatileInputSlot();
            settle(error);
          });
          response.on('aborted', () => {
            releaseVolatileInputSlot();
            settle(new Error('Desktop input runtime admission response aborted'));
          });
        }
      );
      upstream.setTimeout(timeoutMs, () => {
        if (settled) return;
        const elapsedMs = Date.now() - startedAt;
        const error = new Error(
          `Desktop input dispatch timed out (type=${inputType}, inputDebugId=${inputDebugId ?? 'missing'}, seq=${seq ?? 'missing'}, elapsedMs=${elapsedMs}, timeoutMs=${timeoutMs})`
        );
        // Report failure to confirm admission within the bound, never acceptance.
        // Once reliable bytes were delivered, do not reset or replay that packet:
        // the generation may still admit it. Its eventual response drains below.
        if (volatileInputKey || !upstream.writableFinished) {
          upstream.destroy(error);
        } else {
          // Give a stalled generation a bounded recovery window to drain the
          // delivered request, without retaining sockets indefinitely.
          upstream.setTimeout(30_000, () => upstream.destroy());
        }
        settle(error);
      });
      upstream.on('error', error => {
        releaseVolatileInputSlot();
        settle(error instanceof Error ? error : new Error(String(error)));
      });
      // Socket write completion is transport progress, not runtime admission.
      // The publisher sends its accepted ACK only after the HTTP response.
      // Volatile input retains its independent coalescing lane.
      upstream.end(body, () => {
        const writeMs = Date.now() - startedAt;
        if (writeMs >= PERSISTENT_PUBLISHER_SLOW_INPUT_MS) {
          console.warn('[DeploySupervisor] Slow desktop input relay write', {
            ...timing,
            writeMs,
          });
        }
      });
    }).catch(error => {
      releaseVolatileInputSlot();
      throw error;
    });
  }

  private resolveStorageManagerSafe(): FileStorageManager {
    return new FileStorageManager();
  }

  async start(): Promise<void> {
    initialStartupSupervisors.add(this);
    try {
    // Ensure any prior/legacy state (including plaintext runtime-generations.json) has been
    // loaded and migrated into the unified FileStorageManager before we start spawning or
    // serving traffic. Supervisor state lives in unified storage; legacy route pins are cleared
    // on load because sessions are portable across generations.
    await this.stateLoadPromise;
    PathManager.rotateManagedStartupLogs();

    if (this.isStandby) {
      await this.listenOnStablePort();
      console.log(
        `[DeploySupervisor] Standby preflight is ready on ${this.host}:${this.stableRemotePort}`
      );
      return;
    }

    // Claim the singleton listener before performing any destructive cleanup. A duplicate
    // launchd/recovery generation must fail here without reaping app roots owned by the
    // canonical supervisor; doing cleanup first can kill the healthy runtime and trigger a
    // self-amplifying orphan/recovery loop.
    await this.listenOnStablePort();
    try {
      await this.getCustomerGuestService()?.start();
    } catch (error) {
      await this.close();
      throw error;
    }
    // Do not kill existing Cloudflare connectors during supervisor startup. They may be
    // the only live origin for the named tunnel while this replacement supervisor is
    // recovering state. ensureCloudflareTunnel() will preserve a healthy orphaned
    // connector, or replace it after the new connector has verified public health.
    await this.retireReusedGenerationPids();
    if (!this.options.developmentEntryPath) await this.reapUntrackedAglitAppRoots('startup');

    const pendingDevelopment = this.getActiveGeneration();
    if (this.options.developmentEntryPath && pendingDevelopment?.initialSetup?.state === 'pending' &&
        pendingDevelopment.developmentEntryPath !== this.options.developmentEntryPath) {
      await this.startInitialCustomerDevelopmentSetup(pendingDevelopment);
    }
    if (this.options.autostartGeneration !== false && !this.getActiveGeneration()) {
      if (this.options.developmentEntryPath) {
        // The launcher owns the current immutable build. A retired checkout can
        // remain the historical recovery seed after its executable is gone.
        // Admit this explicit Dev build through the normal validated handoff.
        if (!await this.startInitialCustomerDevelopmentSetup())
          await this.replaceDevelopmentGeneration(this.options.developmentEntryPath);
      } else {
        await this.ensureActiveGeneration('startup');
      }
      if (this.options.developmentEntryPath && !this.getActiveGeneration()) {
        throw new Error('Development generation failed initial readiness');
      }
    }
    if (!this.options.developmentEntryPath)
      await this.reapUntrackedAglitAppRoots('post-startup-active-generation');

    // After supervisor (re)start, if we loaded/re-attached an "active" generation (pid alive from state),
    // proactively verify its remote health. A live child pid does not guarantee that
    // either API is responsive. Startup and periodic probes use the same sustained
    // failure threshold so recovery is prompt without amplifying transient load.
    const activeOnStart = this.getActiveGeneration();
    const activeOnStartPid=activeOnStart?.pid;
    // A cold controller upgrade retains the previous API generation, but its
    // independently owned publisher must execute the new controller's artifacts.
    const initialPublisherRelease = resolvePersistentPublisherRelease(
      this.appPath,
      this.options.developmentEntryPath
    );
    if (initialPublisherRelease && this.options.persistentPublisherLifecycle) {
      await this.options.persistentPublisherLifecycle.reconcile(initialPublisherRelease);
    }
    if (activeOnStart) {
      // Reattaching an existing generation does not promote it. Repair legacy discovery
      // here too, after claiming the stable listeners, so a supervisor-only upgrade
      // cannot leave clients using an omitted or stale HTTP endpoint indefinitely.
      this.publishActiveGenerationSdkConfig(activeOnStart, 'startup reattachment');
      setTimeout(() => {
        const probeOnStart = () => this.checkGenerationHealth(activeOnStart, {
          includePublicAlias: false,
          timeoutMs: 8000,
          recoveryMode: 'threshold',
        });
        // Retry only a pending first-run setup generation until its listeners
        // answer or the deadline passes, so one refused connection from a child
        // that is still booting is not kept as its health. A ready generation
        // keeps the single probe and its sustained recovery threshold.
        const startupDeadline = now() + PENDING_SETUP_STARTUP_HEALTH_DEADLINE_MS;
        const probeUntilListening = async (): Promise<RuntimeHealth> => {
          let health = await probeOnStart();
          while ((!health.mainOk || !health.remoteOk) && activeOnStart.initialSetup?.state === 'pending' &&
              !this.isClosing && !this.ordinaryQuitReserved() && this.getActiveGeneration() === activeOnStart &&
              activeOnStart.pid === activeOnStartPid && isPidAlive(activeOnStart.pid) && now() < startupDeadline) {
            await sleep(PENDING_SETUP_STARTUP_HEALTH_RETRY_MS);
            health = await probeOnStart();
          }
          return health;
        };
        probeUntilListening()
          .then(async health => {
            if (health && !health.remoteOk) {
              console.warn(
                `[DeploySupervisor] Loaded active gen ${activeOnStart.id} has remoteOk=false right after supervisor start (mainOk=${health.mainOk}, pubOk=${health.publicAliasOk}, err=${health.error || ''}); applying the sustained health recovery policy`
              );
            }
            // One cold selected-generation admission, after actual API health and
            // original private SDK custody. It neither creates a model worker nor
            // marks model/tool readiness; the broker retains its 45-second guard.
            if(process.platform==='win32'&&this.options.customerGuestServiceFactory&&activeOnStart.publicUpdateBuild&&
              !publicWindowsWorkerBuilds.has(activeOnStart)&&activeOnStart.pid===activeOnStartPid&&
              activeOnStart.appPath!==this.appPath&&this.getActiveGeneration()===activeOnStart&&activeOnStart.status==='ready'&&
              isGenerationProcessAlive(activeOnStart)&&health?.mainOk&&health.remoteOk&&health.localGuestSafe===true&&
              health.mainGenerationId===activeOnStart.id&&health.remoteGenerationId===activeOnStart.id&&isRuntimeExecutionReady(health)){
              const service=this.getCustomerGuestService();
              if(!service)throw Error('Original selected Windows service unavailable');
              await service.resolveCanaryAgent();
              if(this.isClosing||this.getActiveGeneration()!==activeOnStart||activeOnStart.pid!==activeOnStartPid||!isGenerationProcessAlive(activeOnStart))return;
              await this.ensureSelectedPublicWindowsWorker(activeOnStart);
            }
          })
          .catch(() => {});
      }, 2500);
    }

    if (this.options.startTunnel !== false && (!this.options.customerGuestServiceFactory || this.options.startTunnel === true)) {
      void this.ensureCloudflareTunnel('startup').catch(error => {
        console.warn(
          '[DeploySupervisor] Tunnel ownership inspection failed; retrying on monitor:',
          error
        );
      });
      this.tunnelMonitorTimer = setInterval(() => {
        void this.monitorCloudflareTunnel();
      }, CLOUDFLARE_TUNNEL_MONITOR_INTERVAL_MS);
      this.tunnelMonitorTimer.unref?.();
    }

    // Remote handoffs and browser tools can leave a dead generation selected without
    // making enough inbound requests to advance the recovery threshold. Probe it
    // independently, using the same coalesced health/recovery path as routing.
    this.activeHealthMonitorTimer = setInterval(() => {
      if (this.isClosing || this.ordinaryQuitReserved() || this.activeHealthMonitorInFlight) return;
      const active = this.getActiveGeneration();
      if (active?.initialSetup?.state === 'pending') {
        if (!isPidAlive(active.pid)) {
          this.isGenerationRoutable(active);
          this.maybeRecoverMissingActiveGeneration('initial desktop setup process exited');
          return;
        }
        this.activeHealthMonitorInFlight = true;
        // Deadlock guard for a customer guest mid-setup: its configuration
        // receipt is written only after the Host reaches the guest model
        // service, that service selects this generation only from current
        // health, and qualification below probes health only once the receipt
        // exists. The receipt needed health and health needed the receipt, so
        // the first startup probe stayed frozen. Observe the pending generation
        // here on every tick instead. Observation only: no recovery, no
        // promotion, and every selection condition still has to hold.
        const observed = this.options.customerGuestServiceFactory
          ? this.checkGenerationHealth(active, {
              includePublicAlias: false,
              timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
              recoveryMode: 'none',
            }).then(() => undefined, () => undefined)
          : Promise.resolve();
        void observed.then(() => this.qualifyInitialDesktopSetup(active)).catch(() => {
          // Pending permission/login setup is not a crashed application. Keep its
          // visible original child alive; ordinary update gates stay unchanged.
        }).finally(() => { this.activeHealthMonitorInFlight = false; });
        return;
      }
      if (!active) {
        // A failed replacement has no relay or SDK socket left to trigger recovery.
        // Only revive a previously serving app, never bootstrap an idle supervisor.
        if (this.options.autostartGeneration !== false && this.state.lastPromotedGeneration) {
          this.maybeRecoverMissingActiveGeneration('background health monitor');
        }
        return;
      }
      if (active.status === 'starting') return;
      const activePid = active.pid;
      this.activeHealthMonitorInFlight = true;
      void this.checkGenerationHealth(active, {
        includePublicAlias: false,
        timeoutMs: ROUTING_HEALTH_TIMEOUT_MS,
        recoveryMode: 'threshold',
      })
        .then(async health => {
          const isCurrentOwner = () => !(this.isClosing || this.isStandby || this.stateWritesFrozen ||
                this.promotionInFlightGenerationId || this.getActiveGeneration() !== active ||
                active.pid !== activePid || active.status !== 'ready' || !isGenerationProcessAlive(active) ||
                !health.mainOk || !health.remoteOk || health.mainGenerationId !== active.id ||
                health.remoteGenerationId !== active.id);
          if (!isCurrentOwner()) return;
          const assertCurrentOwner = () => {
            if (!isCurrentOwner()) throw new Error('SDK reconciliation lost its healthy active generation owner');
          };
          await reconcileLocalSdkConfigForGeneration(active.id, active.appPath,
            this.options.stableMainPort ?? this.stableRemotePort, assertCurrentOwner, {
              developmentEntryPath: this.options.developmentEntryPath ? active.developmentEntryPath : undefined,
            });
        })
        .catch(error => {
          console.warn('[DeploySupervisor] Active generation monitor failed:', error);
        })
        .finally(() => {
          this.activeHealthMonitorInFlight = false;
        });
    }, ACTIVE_GENERATION_HEALTH_MONITOR_INTERVAL_MS);
    this.activeHealthMonitorTimer.unref?.();

    this.reapTimer = setInterval(() => {
      void this.reapDrainedGenerations().catch(error => {
        console.warn(
          '[DeploySupervisor] Retirement failed; preserving running generations:',
          error
        );
      });
    }, 10_000);
    this.reapTimer.unref?.();
    } finally {
      initialStartupSupervisors.delete(this);
    }
  }

  private async listenOnStablePort(): Promise<void> {
    try {
      await this.listenOnce();
      return;
    } catch (error) {
      if (!isAddressInUseError(error)) {
        throw error;
      }
      const existingSupervisorPids = await this.listRuntimeSupervisorPortOwners();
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
        configureRemoteAccessServerTimeouts(this.server);
        this.server.maxConnections = readSupervisorMaxConnections();
        console.log(`[DeploySupervisor] Listening on http://${this.host}:${this.stableRemotePort}`);
        resolve();
      });
    });
    if (this.options.stableMainPort && this.options.stableMainPort !== this.stableRemotePort) {
      this.mainServer = http.createServer((req, res) => {
        void this.handleRequest(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
      });
      this.mainServer.on('upgrade', (req, socket, head) => {
        void this.handleUpgrade(req, socket as any, head).catch(() => socket.destroy());
      });
      try {
        await new Promise<void>((resolve, reject) => {
          this.mainServer!.once('error', reject);
          this.mainServer!.listen(this.options.stableMainPort, this.host, resolve);
        });
        configureRemoteAccessServerTimeouts(this.mainServer);
      } catch (error) {
        this.server.close();
        throw error;
      }
    }
  }

  private async listRuntimeSupervisorPortOwners(): Promise<number[]> {
    const candidates = listListeningPidsForPort(this.stableRemotePort).filter(
      pid => pid !== process.pid
    );
    const commands = await Promise.all(candidates.map(getCommandForPid));
    return candidates.filter((_, index) => isAglitRuntimeSupervisorCommand(commands[index]!));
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
        headers: { Accept: 'application/json', ...getLocalAppAuthorizationHeaders() },
      });
      return response.ok;
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to focus active generation:', error);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async handoffPackagedController(): Promise<void> {
    if (this.options.developmentEntryPath) {
      throw new Error('Packaged controller adoption requires a packaged owner');
    }
    const candidate = readBuildInfoRecordForAppPath(this.appPath);
    const loadedFiles = getDesktopBuildInfo()?.files;
    const candidateFiles = candidate?.buildInfo.files;
    if (!candidate || !loadedFiles || !candidateFiles) {
      throw new Error('Controller adoption requires both loaded and candidate manifests');
    }
    const servicePath = 'electron/runtime-generation-supervisor.js';
    // The Electron owner and storage worker remain loaded. A service-only swap
    // cannot claim to install changes to those independently executing files.
    for (const artifact of [
      'electron/runtime-supervisor.js',
      'api/src/services/core/sqlite-storage-worker.cjs',
      'api/src/services/core/sqlite-task-list-index.cjs',
      'api/src/services/core/sqlite-task-queue.cjs',
      servicePath,
    ]) {
      const expected = candidateFiles.find(file => file.path === artifact)?.sha256;
      const loaded = loadedFiles.find(file => file.path === artifact)?.sha256;
      if (!expected || (artifact !== servicePath && loaded !== expected)) {
        throw new Error(`Controller adoption cannot replace loaded artifact: ${artifact}`);
      }
      const actual = crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(candidate.artifactRoot, artifact)))
        .digest('hex');
      if (actual !== expected) {
        throw new Error(`Controller candidate artifact failed verification: ${artifact}`);
      }
    }
    const modulePath = require.resolve(path.join(candidate.artifactRoot, servicePath));
    // The canonical path can retain its name while its verified bytes change.
    delete require.cache[modulePath];
    const { RuntimeGenerationSupervisor: Controller } = require(modulePath) as {
      RuntimeGenerationSupervisor: typeof RuntimeGenerationSupervisor;
    };
    if (typeof Controller?.prototype?.handoffController !== 'function') {
      throw new Error('Candidate controller does not support preserving adoption');
    }
    await this.handoffController(Controller);
  }

  /** Replace development controller code without exiting its Electron/publisher owner. */
  async handoffDevelopmentController(
    Controller: typeof RuntimeGenerationSupervisor,
    developmentEntryPath: string
  ): Promise<RuntimeGenerationSupervisor> {
    if (!this.options.developmentEntryPath) {
      throw new Error('Development controller adoption requires a development owner');
    }
    return this.handoffController(Controller, developmentEntryPath);
  }

  private async handoffController(
    Controller: typeof RuntimeGenerationSupervisor,
    developmentEntryPath?: string
  ): Promise<RuntimeGenerationSupervisor> {
    if (
      this.isStandby ||
      this.isClosing ||
      this.ordinaryQuitReserved() ||
      hasPublicDesktopPreparation() ||
      this.promotionInFlightGenerationId ||
      this.activeRecoveryPromise || this.reapPromise || this.retiringGenerationIds.size > 0
    ) {
      throw new Error('Development controller is not available for handoff');
    }
    if (
      (this.constructor as typeof RuntimeGenerationSupervisor).controllerStateVersion !==
      Controller.controllerStateVersion
    ) {
      throw new Error('Controller state version changed; preserving adoption is unavailable');
    }
    if (controllerAdoptions.has(this)) {
      throw new Error('Controller service adoption is already in progress');
    }
    controllerAdoptions.add(this);
    try {
      const selectedGenerationId = this.state.activeGenerationId;
      const replacementOptions = { ...this.options, developmentEntryPath };
      // Exercise the existing read-only standby startup before touching the owner.
      const standby = new Controller({
        ...replacementOptions,
        standby: true,
        host: '127.0.0.1',
        stableRemotePort: 0,
        stableMainPort: undefined,
        persistentPublisherLifecycle: undefined,
        customerGuestServiceFactory: undefined,
      });
      try {
        await standby.start();
        const selected = standby.getActiveGeneration();
        if (!selected || selected.id !== selectedGenerationId) {
          throw new Error('Standby did not load the selected generation');
        }
        const health = await standby.checkGenerationHealth(selected, {
          recoveryMode: 'none',
        });
        if (!health.ok) {
          throw new Error('Standby could not verify the selected generation health');
        }
      } finally {
        await standby.close();
      }
      if (this.isClosing || this.ordinaryQuitReserved() || hasPublicDesktopPreparation() || this.promotionInFlightGenerationId || this.activeRecoveryPromise || this.reapPromise || this.retiringGenerationIds.size > 0) {
        throw new Error('Development controller changed during standby preflight');
      }
      // Service adoption must retain the listener owner, not close and rebind its
      // ports. The existing callbacks resolve methods on this same object, so a
      // synchronous prototype change switches new admission without dropping any
      // HTTP/WS connection or transferring publisher/child ownership.
      // Reject structural migrations: adopting code cannot initialize new instance
      // state or replace the existing owner with the standby's default state.
      const ownerFields = Object.getOwnPropertyNames(this).sort();
      const replacementFields = Object.getOwnPropertyNames(standby).sort();
      if (
        ownerFields.length !== replacementFields.length ||
        ownerFields.some((field, index) => field !== replacementFields[index])
      ) {
        throw new Error('Controller state layout changed; preserving adoption is unavailable');
      }
      await this.persistStateDurably();
      if (
        this.isClosing ||
        this.ordinaryQuitReserved() || hasPublicDesktopPreparation() ||
        this.promotionInFlightGenerationId ||
        this.activeRecoveryPromise || this.reapPromise || this.retiringGenerationIds.size > 0 ||
        this.state.activeGenerationId !== selectedGenerationId
      ) {
        throw new Error('Development controller changed during the durable handoff barrier');
      }
      // No await or externally visible gap between code and entry-point adoption.
      Object.setPrototypeOf(this, Controller.prototype);
      this.options.developmentEntryPath = developmentEntryPath;
      this.options.developmentControllerEntryPath = developmentEntryPath;
      return this;
    } finally {
      controllerAdoptions.delete(this);
    }
  }

  async close(): Promise<void> {
    this.isClosing = true;
    try {
    if (!this.isStandby) await closePublicDesktopActivation();
    if (this.mainServer) {
      this.mainServer.close();
      this.mainServer.closeAllConnections?.();
      this.mainServer = null;
    }
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    if (this.activeHealthMonitorTimer) {
      clearInterval(this.activeHealthMonitorTimer);
      this.activeHealthMonitorTimer = null;
    }
    if (this.tunnelMonitorTimer) {
      clearInterval(this.tunnelMonitorTimer);
      this.tunnelMonitorTimer = null;
    }
    if (this.isStandby) {
      await new Promise<void>(resolve => this.server.close(() => resolve()));
      return;
    }
    // Capture development children before closing native workers. A worker
    // cleanup failure must not skip normal Electron shutdown and orphan its
    // selected generation when the controller exits.
    const developmentShutdownPids = new Set<number>();
    const developmentShutdownErrors: unknown[] = [];
    if (this.options.developmentEntryPath && !this.preserveGenerationsOnClose) {
      for (const pid of new Set(Array.from(this.children.values())
        .filter(child=>child.exitCode===null&&child.signalCode===null).map(child=>child.pid))) {
        if (pid && isPidAlive(pid)) {
          for (const member of await listProcessTreePids(pid)) developmentShutdownPids.add(member);
        }
      }
    }
    if (!this.preserveGenerationsOnClose) {
      for (const close of [
        () => this.getCustomerGuestService()?.close(),
        () => this.options.persistentPublisherLifecycle?.close(),
      ]) {
        try { await close(); }
        catch (error) {
          if (!this.options.developmentEntryPath) throw error;
          developmentShutdownErrors.push(error);
        }
      }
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
    if (this.adoptedTunnelPid) {
      await terminateCloudflaredConnectorPids([this.adoptedTunnelPid]);
      this.adoptedTunnelPid = null;
    }
    if (!this.options.developmentEntryPath) {
      await terminateStaleSupervisorCloudflareConnectors({ keepPid: null });
    }
    for (const child of this.children.values()) {
      if(this.options.developmentEntryPath&&(child.exitCode!==null||child.signalCode!==null))continue;
      if (this.options.developmentEntryPath) {
        // Let Electron main join its capture/renderer/native children itself.
        // A pending root is judged only by the existing final 45s confirmation.
        await terminateGenerationAppRoot(child.pid, { reportPending: false,
          // The owning development child is already retained above. Reporting
          // its fixed signal outcome must survive source admission revocation.
          observeSignal: (outcome, nativeCode) => {
            console.info(JSON.stringify({kind:'aglit-development-root-signal-v1',pid:child.pid,outcome,nativeCode}));
          } });
      } else await terminateProcessTree(child.pid);
    }
    for (const generation of Object.values(this.state.generations)) {
      if (
        generation.status !== 'failed' &&
        generation.status !== 'stopped' &&
        !(this.options.developmentEntryPath&&generation.developmentEntryPath) &&
        generation.pid &&
        !Array.from(this.children.values()).some(child => child.pid === generation.pid)
      ) {
        await terminateProcessTree(generation.pid);
      }
    }
    if (developmentShutdownPids.size) {
      await waitForPidsToExit([...developmentShutdownPids], 45_000);
      if ([...developmentShutdownPids].some(isPidAlive)) {
        developmentShutdownErrors.push(new Error('Original development generation shutdown remains unconfirmed'));
      }
    }
    await new Promise<void>(resolve => this.server.close(() => resolve()));
    await Promise.allSettled([...(this.windowsDevelopmentRetirements??[])]);
    if (developmentShutdownErrors.length) {
      throw new Error('Original development runtime cleanup remains unconfirmed', {cause: developmentShutdownErrors[0]});
    }
    } finally {
      if (!this.isStandby) disposeWindowsProcessInventory();
    }
  }

  private async loadState(): Promise<void> {
    try {
      let stored: Partial<SupervisorState> | null = null;
      try {
        stored = await this.storageManager.get<Partial<SupervisorState>>(
          'deploy',
          'runtime-generations'
        );
      } catch (error) {
        console.warn('[DeploySupervisor] Unified state read failed; checking durable fallback:', error);
      }
      // A successful fallback write can be newer than the last SQL commit. Ignoring it
      // on restart loses promotions/pins precisely when shared storage is contended.
      let fallback: Partial<SupervisorState> | null = null;
      try {
        if (fs.existsSync(this.statePath) && fs.statSync(this.statePath).size > 0) {
          const candidate: unknown = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            fallback = candidate as Partial<SupervisorState>;
          }
        }
      } catch (error) {
        console.warn('[DeploySupervisor] Could not read durable fallback state:', error);
      }
      const revision = (value: Partial<SupervisorState> | null): number =>
        typeof value?.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 0
          ? value.revision
          : 0;
      if (stored && fallback && revision(fallback) > revision(stored)) {
        // Reuse the existing fallback normalization/migration path below.
        stored = null;
      }
      if (stored) {
        this.state = {
          rollbackGenerationId: stored.rollbackGenerationId,
          activeGenerationId:
            typeof stored.activeGenerationId === 'string' ? stored.activeGenerationId : null,
          generations:
            stored.generations && typeof stored.generations === 'object' ? stored.generations : {},
          lastPromotedGeneration:
            stored.lastPromotedGeneration ??
            (stored.activeGenerationId && stored.generations?.[stored.activeGenerationId]?.initialSetup?.state !== 'pending'
              ? stored.generations?.[stored.activeGenerationId]
              : undefined),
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
      if (!fallback) return;
      const parsed = fallback;
      this.state = {
        rollbackGenerationId: parsed.rollbackGenerationId,
        activeGenerationId:
          typeof parsed.activeGenerationId === 'string' ? parsed.activeGenerationId : null,
        generations:
          parsed.generations && typeof parsed.generations === 'object' ? parsed.generations : {},
        lastPromotedGeneration:
          parsed.lastPromotedGeneration ??
          (parsed.activeGenerationId && parsed.generations?.[parsed.activeGenerationId]?.initialSetup?.state !== 'pending'
            ? parsed.generations?.[parsed.activeGenerationId] : undefined),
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
          await this.storageManager.put('deploy', 'runtime-generations', {
            ...this.state,
          });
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
    // Older restoration inferred promotion from the active pointer, including
    // first-run setup. Pending setup has never earned a promotion/rollback slot.
    if (this.state.lastPromotedGeneration?.initialSetup?.state === 'pending') {
      this.state.lastPromotedGeneration = undefined;
      changed = true;
    }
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
    void this.enqueueStateSnapshot(stateSnapshot).catch(error => {
      console.error('[DeploySupervisor] Failed to persist runtime state:', error);
    });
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
    const write = this.stateWriter.enqueue(stateSnapshot);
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
        throw fsErr;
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
      // Failed readiness and graceful termination can leave Electron alive. Keep its canonical
      // ownership record until the reaper confirms exit; dropping it here strands local dev
      // processes because the production orphan sweep deliberately excludes dev applications.
      if (
        generation.id === this.state.rollbackGenerationId ||
        generation.retirementPending ||
        isPidAlive(generation.pid) ||
        isPidAlive(this.children.get(generation.id)?.pid)
      ) {
        continue;
      }
      delete this.state.generations[generation.id];
    }
    this.pruneRuntimeReleases();
  }

  // Every signed update stages a ~150 MB release directory; nothing removed them, so busy
  // Staging hosts accumulated tens of GB. Keep releases a generation or worker lease still
  // references, the newest few for rollback, and anything staged within the last hour.
  private pruneRuntimeReleases(): void {
    const directory = path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-releases');
    let entries: { root: string; mtimeMs: number }[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
        .map(entry => {
          const root = path.join(directory, entry.name);
          return { root, mtimeMs: fs.statSync(root).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('[DeploySupervisor] Runtime release retention could not list releases:', error);
      return;
    }
    const resolve = (root: string) => { try { return fs.realpathSync(root); } catch { return path.resolve(root); } };
    const referenced = new Set<string>();
    for (const generation of Object.values(this.state.generations))
      if (generation.runtimeReleasePath) referenced.add(resolve(generation.runtimeReleasePath));
    for (const lease of this.getCustomerWorkerLeases().values())
      if (lease.root) referenced.add(resolve(lease.root));
    const cutoff = Date.now() - RUNTIME_RELEASE_MIN_AGE_MS;
    for (const entry of entries.slice(RUNTIME_RELEASE_RETENTION)) {
      if (entry.mtimeMs > cutoff || referenced.has(resolve(entry.root))) continue;
      try {
        fs.rmSync(entry.root, { recursive: true, force: true });
        console.info(`[DeploySupervisor] Removed unreferenced runtime release ${path.basename(entry.root)}`);
      } catch (error) {
        console.warn(`[DeploySupervisor] Could not remove runtime release ${path.basename(entry.root)}:`, error);
      }
    }
  }

  private isGenerationEligibleForLiveRollback(generation: RuntimeGeneration): boolean {
    return (
      this.state.generations[generation.id] === generation &&
      generation.id !== this.state.activeGenerationId &&
      generation.status !== 'failed' &&
      !this.retiringGenerationIds.has(generation.id) &&
      isPidAlive(generation.pid)
    );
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
    const selected = excludeId
      ? this.state.generations[excludeId]
      : this.selectRecoverySeedGeneration();
    const candidates = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== excludeId &&
          isSameRecoveryRelease(generation, selected) &&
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
      publishLocalSdkConfigForGeneration(
        generation.id,
        generation.appPath,
        this.options.stableMainPort ?? this.stableRemotePort,
        {
          developmentEntryPath: this.options.developmentEntryPath ? generation.developmentEntryPath : undefined,
        }
      );
    } catch (error) {
      console.warn(
        `[DeploySupervisor] Failed to publish SDK IPC config for active generation ${generation.id} during ${reason}:`,
        error
      );
    }
  }

  private async nextPortPair(remoteHost: string): Promise<{ mainPort: number; remotePort: number }> {
    const baseMainPort = readIntEnv(
      'AGLIT_RUNTIME_SUPERVISOR_GENERATION_MAIN_PORT_BASE',
      this.options.firstGenerationMainPort ?? DEFAULT_MAIN_PORT
    );
    const baseRemotePort = readIntEnv(
      'AGLIT_RUNTIME_SUPERVISOR_GENERATION_REMOTE_PORT_BASE',
      this.options.firstGenerationRemotePort ?? DEFAULT_REMOTE_PORT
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
    // The selector bounds this to its existing 40-pair range. Each failed bind
    // excludes that pair; ownership inspection remains separate for retirement.
    while (true) {
      const ports = selectAvailableRuntimeGenerationPortPair({
        baseMainPort,
        baseRemotePort,
        usedPorts: used,
        isPortOccupied: () => false,
      });
      const available = await Promise.all([
        isRuntimeGenerationPortAvailable(ports.mainPort, '127.0.0.1'),
        isRuntimeGenerationPortAvailable(ports.remotePort, remoteHost),
      ]);
      if (available.every(Boolean)) return ports;
      used.add(ports.mainPort);
      used.add(ports.remotePort);
    }
  }

  private liveRuntimeGenerationCount(): number {
    return Object.values(this.state.generations).filter(generation =>
      generation.pid ? isPidAlive(generation.pid) : generation.status === 'starting'
    ).length;
  }

  private async spawnGeneration(options: RuntimeGenerationLaunchOptions): Promise<RuntimeGeneration> {
    if (generationSpawnsInFlight.has(this)) {
      throw Object.assign(new Error('A runtime generation launch is already in progress'), {
        code: 'runtime_generation_spawn_in_progress',
      });
    }
    generationSpawnsInFlight.add(this);
    try {
      return await this.spawnGenerationWithPortAdmission(options);
    } finally {
      generationSpawnsInFlight.delete(this);
    }
  }

  private async spawnGenerationWithPortAdmission(options: RuntimeGenerationLaunchOptions): Promise<RuntimeGeneration> {
    if (this.ordinaryQuitReserved()) throw new Error('ordinary_quit_in_progress');
    // A retained provider/connection is a reason to defer the next rollout, never to
    // accumulate another runtime. Recheck after ordinary draining and do not yield
    // again after the final admission check and before recording the child.
    if (this.liveRuntimeGenerationCount() >= 2) await this.reapDrainedGenerations();
    if (this.liveRuntimeGenerationCount() >= 2) {
      throw Object.assign(new Error('Two runtime generations remain live; wait for draining work'), {
        code: 'runtime_generation_capacity',
      });
    }
    const customerEnvironment = await this.getCustomerGuestService()?.environment();
    const generationEnvironment = { ...process.env, ...customerEnvironment };
    const remoteHost = generationEnvironment.REMOTE_ACCESS_HOST || '127.0.0.1';
    const requestedPorts =
      options.mainPort && options.remotePort
        ? { mainPort: options.mainPort, remotePort: options.remotePort }
        : null;
    const requestedPortsOccupied = requestedPorts
      ? !(await Promise.all([
          isRuntimeGenerationPortAvailable(requestedPorts.mainPort, '127.0.0.1'),
          isRuntimeGenerationPortAvailable(requestedPorts.remotePort, remoteHost),
        ])).every(Boolean)
      : false;
    const ports = requestedPorts && !requestedPortsOccupied ? requestedPorts : await this.nextPortPair(remoteHost);
    if (requestedPorts && requestedPortsOccupied) {
      console.warn(
        `[DeploySupervisor] Requested generation ports ${requestedPorts.mainPort}/${requestedPorts.remotePort} are owned outside supervisor state; using ${ports.mainPort}/${ports.remotePort}`
      );
    }
    const id = options.id || `gen-${Date.now().toString(36)}`;
    const appPath = options.appPath || this.appPath;
    // The generation owns its launch entry. Packaged preparation must not inherit
    // the controller's development code when no explicit entry was requested.
    const developmentEntryPath = options.developmentEntryPath;
    if (developmentEntryPath && options.runtimeReleasePath) throw Error('Runtime launch modes cannot be combined');
    const productionRuntime = options.runtimeReleasePath
      ? readProductionRuntime(appPath, options.runtimeReleasePath)
      : undefined;
    assertLaunchableAppPath(appPath, developmentEntryPath);
    const executablePath = resolveAppExecutable(appPath);
    const runtimeRoot = productionRuntime?.root || (developmentEntryPath
      ? process.env.AGLIT_RUNTIME_ROOT || resolveRuntimeRootForAppPath(appPath)
      : resolveRuntimeRootForAppPath(appPath));
    const developmentPackageResourcesRoot = developmentEntryPath && this.options.developmentEntryPath
      ? generationEnvironment.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT?.trim() : undefined;
    const bundledPackageResourcesRoot = developmentPackageResourcesRoot
      ? path.resolve(developmentPackageResourcesRoot)
      : resolveBundledPackageResourcesRootForAppPath(
          appPath,
          productionRuntime ? resolveRuntimeRootForAppPath(appPath) : runtimeRoot
        );
    const externalEntry = productionRuntime?.root || developmentEntryPath;
    const windowsSource = process.platform==='win32'&&developmentEntryPath&&process.env.AGLIT_LOCAL_GUEST==='1'
      ? windowsDevelopmentGenerationForEntry(developmentEntryPath) : undefined;
    const args = externalEntry
      ? [executablePath, externalEntry]
      : process.argv.filter(
          arg =>
            arg !== '--aglit-runtime-supervisor' &&
            arg !== this.options.developmentEntryPath &&
            arg !== this.options.developmentControllerEntryPath &&
            !(this.options.developmentEntryPath && arg === process.argv[1]) &&
            !arg.startsWith('--js-flags=--max-old-space-size=')
        );
    // Packaged Electron defaults to roughly 2 GB of V8 old space even with no explicit flag.
    // Keep candidate parity with the currently stable managed generation until the heavy
    // application bootstrap is split from the stream host.
    args.push('--js-flags=--max-old-space-size=4096');
    if(windowsSource)args.push('--aglit-windows-source-session='+windowsSource.admission.sourceSessionId,'--aglit-development-generation='+windowsSource.generation);
    const managedRuntime = !developmentEntryPath && hasLaunchDeviceIdentity();
    const managedDeviceId = getManagedRemoteAccessDeviceId();
    const launchCommand = { command: executablePath, args: args.slice(1) };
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
    const generationLogs = getGenerationLogPaths(id);
    fs.mkdirSync(path.dirname(generationLogs.stdoutPath), { recursive: true });
    const runtimeCustody = productionRuntime ? await holdRuntimeCustody(productionRuntime.root, PathManager.getUserDataPath()) : undefined;
    let runtimeCustodyRetained = false;
    let windowsSourceLease:RetainedWindowsDevelopmentGeneration|undefined;
    let child: ChildProcess;
    try {
      if(windowsSource)windowsSourceLease=await windowsSource.admission.prepareGeneration(windowsSource.generation);
      runtimeCustody?.assertCurrent();
      if (this.isClosing || this.ordinaryQuitReserved() || this.liveRuntimeGenerationCount() >= 2) {
        throw Object.assign(new Error('Runtime generation admission changed during launch preparation'), {
          code: 'runtime_generation_capacity',
        });
      }
      child = spawn(launchCommand.command, launchCommand.args, {
      // SW_HIDE suppresses the first native ShowWindow call, including an
      // ordinary Windows Desktop setup window. Electron owns its UI visibility.
      windowsHide: process.platform !== 'win32' || hasLaunchDeviceIdentity() || Boolean(this.options.customerGuestServiceFactory),
      cwd: path.dirname(executablePath),
      env: {
        ...generationEnvironment,
        ...(options.updaterPolicy ? {
          AGLIT_DISABLE_AUTO_UPDATER: options.updaterPolicy.checksEnabled ? '0' : '1',
          AGLIT_AUTO_INSTALL_UPDATES: options.updaterPolicy.automaticInstall ? '1' : '0',
        } : {}),
        // Bootstrap runs before main installs its logger. Keep its bounded require trace
        // with this generation so pre-API failures are observable on macOS as well.
        AGLIT_BOOTSTRAP_LOG_PATH:
          process.env.AGLIT_BOOTSTRAP_LOG_PATH || `${generationLogs.stderrPath}.bootstrap.log`,
        ...(developmentEntryPath
          ? {
              NODE_ENV: 'development',
              AGLIT_RUNTIME_MODE: 'development',
              AGLIT_ELECTRON_DIST_DIR: path.resolve(path.dirname(developmentEntryPath), '../..'),
            }
          : {
              NODE_ENV: 'production',
              AGLIT_RUNTIME_MODE: 'production',
              AGLIT_PRODUCTION_RUNTIME_RELEASE: productionRuntime ? '1' : undefined,
              AGLIT_ELECTRON_DIST_DIR: productionRuntime ? path.join(productionRuntime.root, 'dist-electron') : undefined,
              AGLIT_DESKTOP_DIST_DIR: productionRuntime ? path.join(productionRuntime.root, 'dist') : undefined,
              AGLIT_DESKTOP_BUILD_INFO_PATH: productionRuntime
                ? path.join(productionRuntime.root, 'dist-electron/desktop-app/build-info.json') : undefined,
            }),
        AGLIT_SUPERVISED_GENERATION: '1',
        ...(managedRuntime && managedDeviceId
          ? { AGLIT_REMOTE_ACCESS_DEVICE_ID: managedDeviceId }
          : {}),
        ...managedWebRtcFanoutEnv,
        // A packaged candidate remains inside its controller's local transport
        // boundary. NODE_ENV selects bundle execution, not permission to register
        // the managed production identity or start a production tunnel.
        ...(this.options.developmentEntryPath
          ? {
              AGLIT_REMOTE_TUNNELS_ENABLED: '0',
              AGLIT_TUNNEL_PROVIDER: 'disabled',
              // An explicitly requested DEV shell stays inside the same local profile.
              AGLIT_SKIP_LOCAL_WINDOW:
                process.env.AGLIT_DEV_CREATE_LOCAL_WINDOW === '1' &&
                process.env.AGLIT_SKIP_LOCAL_WINDOW !== '1' ? '0' : '1',
              AGLIT_REMOTE_PUBLIC_CHAT_ENABLED: String(
                getRemoteInfraConfig().features.publicChatEnabled
              ),
              AGLIT_REMOTE_USER_CHAT_ENABLED: String(
                getRemoteInfraConfig().features.userChatEnabled
              ),
              AGLIT_REMOTE_MCP_ENABLED: String(getRemoteInfraConfig().features.remoteMcpEnabled),
            }
          : {}),
        AGLIT_DEPLOY_GENERATION_ID: id,
        AGLIT_ALLOW_MULTIPLE_INSTANCES: '1',
        AGLIT_MANAGED_APP_PATH: appPath,
        AGLIT_RUNTIME_ROOT: runtimeRoot,
        // Source Dev shares its explicit package root with the controller. Packaged children
        // always resolve code-backed workspace resources from their own immutable bundle.
        AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT: bundledPackageResourcesRoot,
        AGLIT_RUNTIME_SUPERVISOR_HOST: this.host === '0.0.0.0' ? '127.0.0.1' : this.host,
        AGLIT_RUNTIME_SUPERVISOR_PORT: String(this.stableRemotePort),
        AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT: String(
          this.options.stableMainPort || this.stableRemotePort
        ),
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
        // Generation probes and proxy targets use IPv4 loopback. An inherited
        // localhost host may resolve only to ::1 and leave an otherwise healthy
        // packaged candidate unreachable to its supervisor.
        SERVER_HOST: '127.0.0.1',
        SERVER_PORT: String(ports.mainPort),
        REMOTE_ACCESS_SERVER_PORT: String(ports.remotePort),
        REMOTE_CHAT_PORT: String(ports.remotePort + 1),
        REMOTE_WEBHOOK_PORT: String(ports.remotePort + 2),
        ELECTRON_BRIDGE_PORT: String(ports.remotePort + 3),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
      if (process.platform === 'win32' && runtimeCustody) {
        // Keep signed entry/dependency bytes held through this exact child and
        // its lazy imports, including failed spawns; never release from a PID.
        child.once('close', () => runtimeCustody.close());
        runtimeCustodyRetained = true;
      }
    } catch(error){await windowsSourceLease?.close();throw error;}
    finally { if (!runtimeCustodyRetained) runtimeCustody?.close(); }
    if(windowsSourceLease){
      const retained=windowsSourceLease;
      // 'close' joins this original ChildProcess and its stdio. Keep source
      // custody if ordinary scoped Windows helper cleanup cannot prove closure.
      const retirement=new Promise<void>(resolve=>child.once('close',()=>resolve())).then(()=>reapRetiredGenerationElectronHelpers(id)).then(()=>retained.close());
      const retirements=this.windowsDevelopmentRetirements??=new Set();retirements.add(retirement);
      void retirement.catch(()=>console.warn('[DeploySupervisor] Windows development source retirement is unconfirmed.')).finally(()=>retirements.delete(retirement));
    }
    const stdoutLog = fs.createWriteStream(generationLogs.stdoutPath, {
      flags: 'a',
    });
    const stderrLog = fs.createWriteStream(generationLogs.stderrPath, {
      flags: 'a',
    });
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
      if(!developmentEntryPath)this.children.delete(id);
    });
    if(developmentEntryPath)child.once('close',()=>{
      // A timed-out graceful stop still owns this exact ChildProcess. Retire
      // only after its actual close, never from a historical state PID.
      if(this.children.get(id)===child)this.children.delete(id);
    });

    const generation: RuntimeGeneration = {
      ...(options.updaterPolicy ? { updaterPolicy: { ...options.updaterPolicy } } : {}),
      ...(options.publicUpdateBuild ? {publicUpdateBuild:options.publicUpdateBuild}:{}),
      id,
      appPath,
      ...(developmentEntryPath ? { developmentEntryPath } : {}),
      ...(productionRuntime ? { runtimeReleasePath: productionRuntime.root, runtimeBuildInfo: productionRuntime.manifest.buildInfo } : {}),
      mainPort: ports.mainPort,
      remotePort: ports.remotePort,
      pid: child.pid,
      status: 'starting',
      startedAt: now(),
    };
    this.children.set(id, child);
    if(options.publicWindowsWorkerBuild)publicWindowsWorkerBuilds.set(generation,options.publicWindowsWorkerBuild);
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
    if (wasActive && generation?.promotedAt) {
      this.state.lastPromotedGeneration = { ...generation };
    }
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
    if(!generation?.developmentEntryPath)this.children.delete(id);

    this.clearRoutingPinsForGeneration(id);

    // Terminal generations are pruned immediately. A crashed Electron main can
    // leave Windows helpers alive, so cleanup cannot wait for the state reaper.
    const cleanup =
      generation && !generation.developmentEntryPath
        ? reapRetiredGenerationElectronHelpers(id).catch(error =>
            console.warn(`[DeploySupervisor] Failed to reap Electron helpers for ${id}:`, error)
          )
        : Promise.resolve();

    if (shouldRecover && generation) {
      void cleanup.then(() => generation.initialSetup
        ? this.ensureActiveGeneration('initial desktop setup child exited')
        : this.recoverActiveGenerationAfterExit(generation));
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
    return selectRuntimeRecoverySeed(this.state);
  }

  private selectExistingBootstrapCandidate(): RuntimeGeneration | null {
    return (
      Object.values(this.state.generations)
        .filter(
          generation =>
            (generation.status === 'starting' || generation.status === 'ready') &&
            !generation.promotedAt &&
            isGenerationProcessAlive(generation)
        )
        .sort((a, b) => {
          const aHealthy = a.lastHealth?.ok === true ? 1 : 0;
          const bHealthy = b.lastHealth?.ok === true ? 1 : 0;
          if (aHealthy !== bHealthy) {
            return bHealthy - aHealthy;
          }
          // A supervisor handoff may leave the generation it already launched detached with
          // PPID 1. Prefer that oldest pending start instead of multiplying Electron runtimes.
          return a.startedAt - b.startedAt;
        })[0] ?? null
    );
  }

  private async retireSupersededBootstrapCandidates(activeGenerationId: string): Promise<void> {
    const superseded = Object.values(this.state.generations).filter(
      generation =>
        generation.id !== activeGenerationId &&
        generation.id !== this.promotionInFlightGenerationId &&
        (generation.status === 'starting' || generation.status === 'ready') &&
        !generation.promotedAt
    );
    let retiredCount = 0;
    for (const generation of superseded) {
      // Explicit promotion can begin while an earlier retirement awaits process shutdown.
      // Preserve its exact candidate without preventing other stale bootstrap cleanup.
      if (generation.id === this.promotionInFlightGenerationId) continue;
      generation.status = 'failed';
      generation.stoppedAt = now();
      generation.lastError = `Superseded by bootstrapped generation ${activeGenerationId}`;
      await terminateProcessTree(this.children.get(generation.id)?.pid || generation.pid);
      this.children.delete(generation.id);
      retiredCount += 1;
    }
    if (retiredCount > 0) {
      this.persistState();
      console.warn(
        `[DeploySupervisor] Retired ${retiredCount} superseded bootstrap candidate(s) after promoting ${activeGenerationId}`
      );
    }
  }

  private async startInitialCustomerDevelopmentSetup(previous?: RuntimeGeneration,
    entryPath = this.options.developmentEntryPath): Promise<boolean> {
    if (!this.options.developmentEntryPath || !this.options.customerGuestServiceFactory ||
        !entryPath || this.getActiveGeneration() !== (previous ?? null) ||
        previous && (!previous.developmentEntryPath || previous.initialSetup?.state !== 'pending') ||
        this.state.lastPromotedGeneration || this.state.rollbackGenerationId ||
        this.promotionInFlightGenerationId || this.activeRecoveryPromise) return false;
    const owner = readCustomerGuestLocalOwner(PathManager.getUserDataPath());
    const windowsSourceOwner=process.platform==='win32'&&owner?.kind==='customer-windows-local-guest-owner-v1'&&Boolean(admittedWindowsDevelopmentSource());
    if (!owner || owner.kind !== 'customer-local-guest-owner-v1' && !windowsSourceOwner) return false;
    const receipt = await this.storageManager.get('customer-local-guest-configuration-v1', 'agent');
    if (receipt && !matchesCustomerGuestLocalConfigurationReceipt(receipt, owner))
      throw new Error('Original development setup configuration required');
    const held = windowsSourceOwner?holdWindowsDevelopmentCustomerWorker(entryPath):holdDevelopmentCustomerWorker(entryPath);
    const id = `dev-${crypto.randomBytes(6).toString('hex')}`;
    this.promotionInFlightGenerationId = id;
    try {
      for (const candidate of Object.values(this.state.generations)) {
        if (candidate === previous || candidate.promotedAt || candidate.status !== 'starting') continue;
        // Abandoned first-start candidates must enter the ordinary idle/lease
        // reaper before another build takes a slot. Active work still retains them.
        candidate.status = 'draining'; candidate.drainingSince = candidate.startedAt;
        candidate.retirementPending = true;
        candidate.requiresReplacementWebRtcPeer = (candidate.connectedWebRtcPeerSessionIds?.length ?? 0) > 0;
      }
      const generation = await this.spawnGeneration({
        // The enrolled macOS profile leaves 20 bytes for a Unix socket's ID.
        id, appPath: this.appPath, developmentEntryPath: entryPath,
      });
      await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
      held.assertCurrent();
      if (generation.lastHealth?.localGuestSafe !== true || this.getActiveGeneration() !== (previous ?? null) ||
          this.state.lastPromotedGeneration ||
          JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath())) !== JSON.stringify(owner) ||
          JSON.stringify(await this.storageManager.get('customer-local-guest-configuration-v1', 'agent')) !== JSON.stringify(receipt))
        throw new Error('Original development setup owner required');
      // Route first-run configuration to the real isolated guest. This pending
      // setup is not a serving receipt or a qualified update; normal native,
      // inference and capture qualification follows after the agent is created.
      generation.initialSetup = {state:'pending', sourceCommit:held.source, fingerprint:held.sourceSha256};
      generation.status = 'starting';
      if (previous) {
        previous.status = 'draining'; previous.drainingSince = now(); previous.retirementPending = true;
        previous.requiresReplacementWebRtcPeer = (previous.connectedWebRtcPeerSessionIds?.length ?? 0) > 0;
      }
      this.state.activeGenerationId = generation.id;
      await this.persistStateDurably();
      this.publishActiveGenerationSdkConfig(generation, 'initial customer development setup');
      return true;
    } finally { held.close(); this.promotionInFlightGenerationId = null; }
  }

  private async startInitialDesktopSetup(): Promise<boolean> {
    if (this.options.developmentEntryPath ||
        hasLaunchDeviceIdentity() || !['darwin', 'win32'].includes(process.platform)) return false;
    const customer = Boolean(this.options.customerGuestServiceFactory);
    const owner = customer ? readCustomerGuestLocalOwner(PathManager.getUserDataPath()) : undefined;
    if (customer && (process.platform !== 'darwin' || owner?.kind !== 'customer-local-guest-owner-v1')) return false;
    const receipt = customer ? await this.storageManager.get('customer-local-guest-configuration-v1', 'agent') : undefined;
    if (receipt && !matchesCustomerGuestLocalConfigurationReceipt(receipt, owner!))
      throw new Error('Original customer setup configuration required');
    if (initialDesktopSetups.has(this)) return true;
    const originalUnconfiguredCandidate = (g: RuntimeGeneration) => customer && !receipt &&
      !g.promotedAt && !g.runtimeReleasePath && !g.developmentEntryPath &&
      (g.appPath === this.appPath || !isPidAlive(g.pid)) &&
      ['starting', 'failed', 'stopped'].includes(g.status);
    const hasNoQualifiedOwner = () => !this.getActiveGeneration() && !this.state.lastPromotedGeneration &&
      !this.state.rollbackGenerationId && !this.promotionInFlightGenerationId &&
      Object.values(this.state.generations).every(g =>
        g.initialSetup?.state === 'pending' && !isPidAlive(g.pid) || originalUnconfiguredCandidate(g));
    if (!hasNoQualifiedOwner()) return false;
    initialDesktopSetups.add(this);
    try {
      // This is the already executing native installation, never a requested or
      // downloaded appPath. Metadata alone cannot admit the special setup mode.
      const executable = fs.realpathSync(resolveAppExecutable(this.appPath));
      if (executable !== fs.realpathSync(process.execPath)) throw new Error('Initial desktop setup requires the executing native installation');
      const loaded = getDesktopBuildInfo();
      const baseline = readBuildInfoForAppPath(this.appPath);
      if (!loaded || !baseline || loaded.dirty !== false || baseline.dirty !== false ||
          !/^[a-f0-9]{40}$/.test(loaded.gitCommit || '') || !/^[a-f0-9]{64}$/.test(loaded.fingerprint || '') ||
          loaded.gitCommit !== baseline.gitCommit || loaded.fingerprint !== baseline.fingerprint) {
        throw new Error('Initial desktop setup requires the exact clean executing baseline');
      }
      const signatureEnvironment: NodeJS.ProcessEnv = { ...process.env, AGLIT_INITIAL_DESKTOP_EXECUTABLE: executable };
      // Windows PowerShell must load its own signed security module when the
      // app was opened from PowerShell 7.
      for (const key of Object.keys(signatureEnvironment)) {
        if (key.toLowerCase() === 'psmodulepath') delete signatureEnvironment[key];
      }
      const signature = process.platform === 'darwin'
        ? spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
            require('../../../../shared/desktop-environment.cjs').macPublisherRequirement(process.env.AGLIT_DESKTOP_ENVIRONMENT), this.appPath],
            { stdio: 'pipe', timeout: 120_000 })
        : spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(
            "$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_INITIAL_DESKTOP_EXECUTABLE;if($s.Status -eq 'NotSigned'){'unsigned'}elseif($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(?:^|,\\s*)CN=Aglit AI(?:,|$)'){throw 'Original Aglit Desktop publisher invalid'}", 'utf16le').toString('base64')],
            { env: signatureEnvironment, stdio: 'pipe', windowsHide: true, timeout: 30_000 });
      if (signature.error || signature.status !== 0) throw new Error('Initial desktop native publisher verification failed');
      if (!hasNoQualifiedOwner()) return false;
      const assertCustomerScope = async () => {
        if (customer && (JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath())) !== JSON.stringify(owner) ||
            JSON.stringify(await this.storageManager.get('customer-local-guest-configuration-v1', 'agent')) !== JSON.stringify(receipt)))
          throw new Error('Original customer setup owner changed');
      };
      await assertCustomerScope();
      const generation = await this.spawnGeneration({
        // The original customer profile leaves only twenty bytes for socket IDs.
        id: customer ? `setup-${crypto.randomBytes(6).toString('hex')}` : `initial-desktop-${crypto.randomBytes(16).toString('hex')}`,
        appPath: this.appPath,
      });
      await assertCustomerScope();
      generation.initialSetup = { state: 'pending', sourceCommit: loaded.gitCommit!, fingerprint: loaded.fingerprint! };
      if (process.platform === 'win32' && signature.stdout?.toString().trim() === 'unsigned') {
        generation.initialSetup.nativeAdmission = 'unsigned-public-baseline-pending';
      }
      // This selects only local routing to the existing application's setup UI.
      // It is not a successful update, capture grant or serving/rollback receipt.
      this.state.activeGenerationId = generation.id;
      await this.persistStateDurably();
      this.publishActiveGenerationSdkConfig(generation, 'initial desktop setup');
      if (customer && !receipt) await this.retireSupersededBootstrapCandidates(generation.id);
      return true;
    } finally {
      initialDesktopSetups.delete(this);
    }
  }

  private async qualifyInitialDesktopSetup(generation: RuntimeGeneration): Promise<void> {
    const pending = generation.initialSetup;
    if (!pending || this.isClosing || this.ordinaryQuitReserved() || controllerAdoptions.has(this) || this.getActiveGeneration() !== generation || !isPidAlive(generation.pid)) return;
    const interval = process.platform === 'win32' && !initialDesktopNativeQualifications.has(generation) ? 300_000 : 30_000;
    if (now() - (initialDesktopSetupChecks.get(this) || 0) < interval) return;
    initialDesktopSetupChecks.set(this, now());
    // Customer startup selects the already admitted local installation. Release
    // canaries belong to update promotion, not ordinary VM startup.
    const windowsSource=process.platform==='win32'&&generation.developmentEntryPath&&this.options.developmentEntryPath?admittedWindowsDevelopmentSource():undefined;
    const customer = Boolean(this.options.customerGuestServiceFactory) && (process.platform === 'darwin' || Boolean(windowsSource&&readCustomerGuestLocalOwner(PathManager.getUserDataPath())?.kind==='customer-windows-local-guest-owner-v1'));
    const configuration = customer
      ? await this.storageManager.get('customer-local-guest-configuration-v1', 'agent') : undefined;
    if (customer && !configuration) return;
    const assertOwner = () => {
      if (this.isClosing || this.ordinaryQuitReserved() || controllerAdoptions.has(this) || this.getActiveGeneration() !== generation || generation.initialSetup !== pending ||
          this.promotionInFlightGenerationId || !isPidAlive(generation.pid)) throw new Error('Initial desktop setup owner changed');
    };
    let phase = 'source';
    try {
      assertOwner();
      if (generation.developmentEntryPath && this.options.customerGuestServiceFactory) {
        const held = windowsSource?holdWindowsDevelopmentCustomerWorker(generation.developmentEntryPath):holdDevelopmentCustomerWorker(generation.developmentEntryPath);
        try { if (held.source !== pending.sourceCommit || held.sourceSha256 !== pending.fingerprint) throw new Error('Initial development setup source changed'); held.assertCurrent(); }
        finally { held.close(); }
      } else {
        const build = readGenerationBuildInfo(generation);
        if (build?.gitCommit !== pending.sourceCommit || build.fingerprint !== pending.fingerprint) throw new Error('Initial desktop setup source changed');
      }
      phase = 'configuration';
      const nativeOwner = customer ? readCustomerGuestLocalOwner(PathManager.getUserDataPath()) : undefined;
      if (customer && (nativeOwner?.kind !== 'customer-local-guest-owner-v1' && !(windowsSource&&nativeOwner?.kind==='customer-windows-local-guest-owner-v1'&&JSON.stringify(windowsSource.owner)===JSON.stringify(nativeOwner)) ||
          !nativeOwner || !matchesCustomerGuestLocalConfigurationReceipt(configuration, nativeOwner)))
        throw new Error('Original customer setup configuration required');
      const assertCustomerScope = async () => {
        assertOwner();
        if (customer && (JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath())) !== JSON.stringify(nativeOwner) ||
            JSON.stringify(await this.storageManager.get('customer-local-guest-configuration-v1', 'agent')) !== JSON.stringify(configuration)))
          throw new Error('Original customer setup owner changed');
        assertOwner();
      };
      await assertCustomerScope();
      phase = 'native-baseline';
      if (process.platform === 'win32' && !initialDesktopNativeQualifications.has(generation)) {
        await qualifyInitialWindowsDesktopBaseline(PathManager.getUserDataPath(), { sourceCommit: pending.sourceCommit, fingerprint: pending.fingerprint });
        assertOwner();
        initialDesktopNativeQualifications.add(generation);
      }
      phase = 'basic-health';
      const health = await this.checkGenerationHealth(generation, { recoveryMode: 'none' });
      if (!isRuntimeExecutionReady(health) || customer && health.localGuestSafe !== true) return;
      await assertCustomerScope();
      if (!customer) {
        phase = 'native-launch';
        await this.verifyNativeControlBeforePromotion(generation.id);
        phase = 'routing';
        await this.verifyCandidateGenerationRouting(generation.id, CANDIDATE_VERIFY_TIMEOUT_MS);
        phase = 'tool-catalog';
        await this.verifyCandidateMcp(generation.id, undefined, 'candidate');
        phase = 'capture';
        await this.verifyDesktopCaptureReadyBeforePromotion(generation.id, null);
        assertOwner();
      }
      phase = 'persist';
      generation.status = 'ready';
      if (!customer) {
        await this.completeDeploymentRequest(generation, 'serving');
        assertOwner();
      }
      delete generation.initialSetup;
      generation.promotedAt = now();
      this.state.lastPromotedGeneration = { ...generation };
      await this.persistStateDurably();
    } catch {
      console.error('[DeploySupervisor] Initial desktop setup remains pending:', phase);
      // A first-open permission/login/native dependency hold must never kill its
      // visible original process or qualify unready code. Retry on the same owner.
      if (this.getActiveGeneration() === generation && isPidAlive(generation.pid)) {
        generation.initialSetup = pending;
        generation.status = 'starting';
        generation.deployServing = undefined;
        this.persistState();
      }
    }
  }

  private async ensureActiveGeneration(
    reason: string,
    options: { resetRestartLimiter?: boolean; automatic?: boolean } = {}
  ): Promise<void> {
    if (this.isClosing || this.ordinaryQuitReserved() || this.getActiveGeneration() || this.promotionInFlightGenerationId) {
      return;
    }
    if (this.repairMissingActiveGeneration(reason)) {
      return;
    }
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }
    if (await this.startInitialDesktopSetup()) return;

    // Setup can yield to another request, a release handoff or an explicit quit.
    if (this.activeRecoveryPromise) return this.activeRecoveryPromise;
    if (this.getActiveGeneration() || this.recoverySuspended()) return;
    if (options.automatic && !this.recordActiveRestartAttempt()) return;

    if (options.resetRestartLimiter) {
      this.activeRestartAttempts = [];
    }
    this.lastMissingActiveRecoveryAt = now();
    let recoveryGenerationId: string | null = null;
    const recoveryBaselineActiveId = this.state.activeGenerationId;
    this.activeRecoveryPromise = (async () => {
      const seed = this.selectRecoverySeedGeneration();
      // Immutable promotion intentionally leaves the canonical installation unchanged.
      // A selected generation must never be replaced by that potentially stale copy.
      // A CLI-installed mini computer is different: each native update replaces the whole
      // runtime in a new directory, and this state lives in the profile across it. A seed
      // recorded by the previous installation would relaunch the runtime that update retired.
      const recoveryAppPath = seed && !supersededInstalledRuntime(seed, this.appPath) ? seed.appPath : this.appPath;
      const bootstrapCandidate = this.selectExistingBootstrapCandidate();
      const existingCandidate =
        bootstrapCandidate &&
        normalizePathForCompare(bootstrapCandidate.appPath) ===
          normalizePathForCompare(recoveryAppPath) &&
        bootstrapCandidate.runtimeReleasePath === seed?.runtimeReleasePath
          ? bootstrapCandidate
          : null;
      const generation =
        existingCandidate ??
        (await this.spawnGeneration({
          id: `gen-${Date.now().toString(36)}-recovery`,
          appPath: recoveryAppPath,
          developmentEntryPath: seed
            ? seed.developmentEntryPath
            : this.options.developmentEntryPath,
          runtimeReleasePath: seed?.runtimeReleasePath,
          mainPort:
            seed?.mainPort ??
            this.options.firstGenerationMainPort ??
            readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_MAIN_PORT', DEFAULT_MAIN_PORT),
          remotePort:
            seed?.remotePort ??
            this.options.firstGenerationRemotePort ??
            readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_REMOTE_PORT', DEFAULT_REMOTE_PORT),
        }));
      recoveryGenerationId = generation.id;
      if (existingCandidate) {
        console.warn(
          `[DeploySupervisor] Adopting existing bootstrap candidate ${generation.id} for ${reason}`
        );
      }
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
      await this.retireSupersededBootstrapCandidates(generation.id);
      void this.reapDrainedGenerations().catch(error => {
        console.warn(
          '[DeploySupervisor] Retirement failed; preserving running generations:',
          error
        );
      });
      this.missingActiveRecoveryFailures = 0;
      console.warn(
        `[DeploySupervisor] Recovered missing active generation for ${reason}: ${generation.id}`
      );
    })()
      .catch(error => {
        if (!this.getActiveGeneration()) {
          this.missingActiveRecoveryFailures += 1;
          console.warn('[DeploySupervisor] Missing-active recovery failed; backing off', {
            reason, consecutiveFailures: this.missingActiveRecoveryFailures,
            nextAttemptInSeconds: Math.round(this.missingActiveRecoveryDelayMs() / 1000),
          });
        }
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

  private async recoverActiveRuntime(): Promise<boolean> {
    const active = this.getActiveGeneration();
    if (active) {
      const health = await this.checkGenerationHealth(active, {
        includePublicAlias: false,
        recoveryMode: 'none',
      });
      if (!health.mainOk || !health.remoteOk) {
        // Explicit maintenance recovery must not mistake controller liveness for
        // a functioning backend. Use the normal isolated replacement/promotion
        // path so existing ownership and in-flight work retain their drain grace.
        this.activeRestartAttempts = [];
        await this.recoverActiveGeneration(active, 'manual recovery of unhealthy runtime');
      }
    } else {
      await this.ensureActiveGeneration('manual recover-active request', {
        resetRestartLimiter: true,
      });
    }
    const recovered = this.getActiveGeneration();
    if (!recovered) return false;
    const health = await this.checkGenerationHealth(recovered, {
      includePublicAlias: false,
      recoveryMode: 'none',
    });
    return isRuntimeExecutionReady(health);
  }

  private recoverySuspended(): boolean {
    return this.isClosing || this.isStandby || this.stateWritesFrozen || this.ordinaryQuitReserved() ||
      Boolean(this.promotionInFlightGenerationId) || controllerAdoptions.has(this) ||
      updateRetirements.has(this) || generationSpawnsInFlight.has(this) || initialDesktopSetups.has(this);
  }

  private missingActiveRecoveryDelayMs(): number {
    return Math.min(MISSING_ACTIVE_RECOVERY_MAX_BACKOFF_MS,
      MISSING_ACTIVE_RECOVERY_RETRY_MS * 2 ** Math.min(this.missingActiveRecoveryFailures, 20));
  }

  private maybeRecoverMissingActiveGeneration(reason: string): void {
    if (initialStartupSupervisors.has(this) || this.recoverySuspended() ||
        this.getActiveGeneration() || this.activeRecoveryPromise) {
      return;
    }
    if (this.repairMissingActiveGeneration(reason)) {
      return;
    }
    if (now() - this.lastMissingActiveRecoveryAt < this.missingActiveRecoveryDelayMs()) {
      return;
    }
    this.lastMissingActiveRecoveryAt = now();
    void this.ensureActiveGeneration(reason, { automatic: true }).catch(error => {
      console.warn('[DeploySupervisor] Missing runtime recovery failed:', error);
    });
  }

  private shouldRecoverActiveGenerationAfterHealthFailure(
    failedGeneration: RuntimeGeneration,
    health: RuntimeHealth
  ): boolean {
    if (this.ordinaryQuitReserved()) return false;
    if (failedGeneration.initialSetup?.state === 'pending' && isPidAlive(failedGeneration.pid)) return false;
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

    // Either API can wedge independently. A healthy remote gateway must not suppress
    // recovery forever while local SDK/tool requests to the main API time out.
    // Preserve the longer partial-failure grace to tolerate transient load.
    const isRemoteFailure = health.remoteOk === false;
    const isPartialFailure = health.mainOk !== health.remoteOk;
    const previous = this.activeHealthFailures.get(failedGeneration.id);
    const next =
      previous && currentTime - previous.firstAt <= ACTIVE_GENERATION_HEALTH_FAILURE_WINDOW_MS
        ? {
            count: previous.count + 1,
            firstAt: previous.firstAt,
            lastAt: currentTime,
          }
        : { count: 1, firstAt: currentTime, lastAt: currentTime };
    this.activeHealthFailures.set(failedGeneration.id, next);

    const effectiveThreshold = isPartialFailure
      ? ACTIVE_GENERATION_PARTIAL_HEALTH_FAILURE_RECOVERY_THRESHOLD
      : ACTIVE_GENERATION_HEALTH_FAILURE_RECOVERY_THRESHOLD;
    const minimumFailureSpanMs = isPartialFailure
      ? ACTIVE_GENERATION_PARTIAL_HEALTH_FAILURE_MIN_SPAN_MS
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
    // A live PID can have a blocked event loop and leave every route unusable. Wait for
    // sustained failed probes, then stop that process before starting a replacement so
    // recovery does not multiply Electron runtimes under temporary CPU pressure.
    if (!this.shouldRecoverActiveGenerationAfterHealthFailure(failedGeneration, health)) {
      return;
    }
    failedGeneration.lastHealth = health;
    this.persistState();
    if (isPidAlive(failedGeneration.pid)) {
      const child = this.children.get(failedGeneration.id);
      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} failed sustained health probes; terminating its unresponsive process.`
      );
      await terminateProcessTree(child?.pid || failedGeneration.pid);
      if (isPidAlive(failedGeneration.pid)) {
        try {
          process.kill(failedGeneration.pid as number, 'SIGKILL');
        } catch {
          // The process may have exited after the last probe.
        }
      }
      if (child) {
        // The child-exit handler starts one replacement from the same immutable bundle.
        return;
      }
    }
    return this.recoverActiveGeneration(
      failedGeneration,
      `health check failed: ${health.error || 'main or remote health check failed'}`
    );
  }

  private async recoverActiveGeneration(
    failedGeneration: RuntimeGeneration,
    reason: string
  ): Promise<void> {
    if (this.isClosing || this.ordinaryQuitReserved()) {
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
    // restores task scheduling and request routing atomically. The previous process is labeled
    // draining only for the bounded swap grace so already-proxied sockets can finish.
    const healthyFallback = await this.selectHealthyFallbackGeneration(failedGeneration.id, 'both');
    if (this.activeRecoveryPromise) return this.activeRecoveryPromise;
    if (this.recoverySuspended()) return;
    const selected = this.getActiveGeneration();
    if (selected && selected !== failedGeneration) return;
    if (healthyFallback && this.state.activeGenerationId === failedGeneration.id) {
      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; promoting healthy fallback ${healthyFallback.id}`
      );
      await this.promoteGeneration(healthyFallback.id);
      failedGeneration.lastError = `demoted after ${reason}`;
      this.persistState();
      return;
    }

    const existingStartingGeneration = Object.values(this.state.generations).find(
      generation =>
        generation.id !== failedGeneration.id &&
        isSameRecoveryRelease(generation, failedGeneration) &&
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

      const recoveryAppPath = failedGeneration.appPath || this.appPath;
      assertLaunchableAppPath(recoveryAppPath, failedGeneration.developmentEntryPath);
      if (!failedGeneration.developmentEntryPath) {
        await prewarmRuntimeBundleForRecovery(recoveryAppPath);
      }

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
        developmentEntryPath: failedGeneration.developmentEntryPath,
        runtimeReleasePath: failedGeneration.runtimeReleasePath,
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
      void this.reapDrainedGenerations().catch(error => {
        console.warn(
          '[DeploySupervisor] Retirement failed; preserving running generations:',
          error
        );
      });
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
      path.basename(requestedAppPath)
    );
    await fs.promises.mkdir(backupRoot, { recursive: true });
    await fs.promises.mkdir(path.dirname(immutableGenerationPath), {
      recursive: true,
    });
    await removePathRecursive(incomingPath);
    await removePathRecursive(backupPath);
    try {
      // Generation bundles are immutable and may still back resumable provider processes even
      // after the supervisor has lost their in-memory bookkeeping. lstat intentionally treats a
      // broken symlink as occupied too; silently replacing one hid the deletion that broke every
      // Codex resume on the affected VM.
      await fs.promises.lstat(immutableGenerationPath);
      throw new Error(
        `Refusing to replace existing immutable generation path: ${immutableGenerationPath}`
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        throw error;
      }
    }

    if (!requestedAppPath.endsWith('.app')) {
      // Windows/Linux appPath is an executable, not a macOS bundle directory.
      // Keep its DLLs, resources, and native runtime together in the immutable generation.
      const sourceRoot = path.dirname(requestedAppPath);
      const targetRoot = path.dirname(immutableGenerationPath);
      if (!path.relative(sourceRoot, targetRoot).startsWith('..')) {
        throw new Error('A generation source must not contain its deployment destination');
      }
      const isolatedManagedStageRoot = path.join(deployRoot, `${safeGenerationId}.stage`);
      const canConsumeIsolatedManagedStage =
        options.preserveCanonicalApp === true &&
        normalizePathForCompare(sourceRoot) === normalizePathForCompare(isolatedManagedStageRoot);
      if (options.publicBuild) {
        await consumePublicDesktopActivation(options.publicBuild, async source => {
          if (normalizePathForCompare(source) !== normalizePathForCompare(sourceRoot)) {
            throw new Error('Original prepared public source differs');
          }
          await this.movePathReplacing(source, targetRoot);
        },path.join(targetRoot,path.basename(requestedAppPath)));
      } else if (canConsumeIsolatedManagedStage) {
        await this.movePathReplacing(sourceRoot, targetRoot);
      } else {
        await copyPathRecursive(sourceRoot, targetRoot);
      }
      return {
        appPath: path.join(targetRoot, path.basename(requestedAppPath)),
        commit: async () => {},
        rollback: async () => {},
      };
    }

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
    if (options.publicBuild) {
      await consumePublicDesktopActivation(options.publicBuild, async source => {
        if (normalizePathForCompare(source) !== normalizePathForCompare(requestedAppPath)) {
          throw new Error('Original prepared public source differs');
        }
        await this.movePathReplacing(source, immutableGenerationPath);
      });
    } else if (canConsumeIsolatedManagedStage) {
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
        // Never delete an immutable generation during rollback. A provider or native-messaging
        // child can still have its runtime root pinned after promotion fails, and resumability is
        // more important than reclaiming this bounded amount of disk space during a deploy.
        await removePathRecursive(incomingPath);
      },
    };
  }

  private async prepareCanonicalAppReplacement(
    requestedAppPath: string,
    generationId: string,
    publicBuild?: PublicDesktopBuild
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
      if (publicBuild) {
        await consumePublicDesktopActivation(publicBuild, async source => {
          if (normalizePathForCompare(source) !== normalizePathForCompare(requestedAppPath)) {
            throw new Error('Original prepared public source differs');
          }
          await this.movePathReplacing(source, incomingPath);
        });
      } else {
        await copyPathRecursive(requestedAppPath, incomingPath);
      }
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
    const includePublicAlias = false;
    const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
    const recoveryMode = options.recoveryMode ?? 'threshold';
    const healthCheckKey = `${generation.id}:${includePublicAlias ? 'public' : 'local'}:${timeoutMs}:${recoveryMode}`;
    const existing = this.generationHealthChecks.get(healthCheckKey);
    if (existing) {
      return existing;
    }

    const probe = (async (): Promise<RuntimeHealth> => {
      const publicAliasUrl = includePublicAlias ? getPublicAliasHealthUrl() : null;
      const [mainProbe, remoteProbe, processStartup] = await Promise.all([
        fetchGenerationIdentity(
          [`http://127.0.0.1:${generation.mainPort}/health`],
          generation.id,
          timeoutMs
        ),
        (async () => {
          let headers: Record<string, string>;
          try {
            headers = getLocalSdkAuthorizationHeaders();
          } catch {
            // The first generation may still be minting its private credential.
            // Remain unready without sending an unauthenticated probe; the
            // existing bounded readiness loop can retry after canonical startup.
            return { ok: false, generationId: null, error: 'Local SDK authorization is unavailable' };
          }
          const identity = await fetchGenerationIdentity(
            [`http://127.0.0.1:${generation.remotePort}/__aglit/runtime/identity`],
            generation.id, timeoutMs, headers
          );
          if (identity.status !== 404) return identity;
          // Older serving bundles lack this private route during preserving
          // controller adoption. Retain their authenticated capture check with
          // a bounded handshake window; never fall back after other failures.
          const legacyTimeoutMs = Math.max(timeoutMs, 15_000);
          return fetchGenerationIdentity(
            [`http://127.0.0.1:${generation.remotePort}/__aglit/runtime/desktop-capture-ready?timeoutMs=${legacyTimeoutMs}`],
            generation.id, legacyTimeoutMs, headers
          );
        })(),
        getProcessStartupReadiness(),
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
        localGuestSafe: mainProbe.ok && mainProbe.localGuestSafe === true,
        processStartup,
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
      if (health.ok && generation.status === 'starting' && !generation.initialSetup) {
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
        void this.recoverActiveGenerationAfterHealthFailure(generation, health);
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

  /** Local watcher IPC uses the same readiness and drain owner as managed generations. */
  async replaceDevelopmentGeneration(entryPath: string): Promise<void> {
    if (!this.options.developmentEntryPath || this.isClosing) {
      throw new Error('This supervisor does not accept development builds');
    }
    if (this.promotionInFlightGenerationId || this.activeRecoveryPromise) {
      throw new Error('A runtime transition is already in progress');
    }
    const buildRoot = path.resolve(path.dirname(this.options.developmentEntryPath), '../../..');
    const signedSource = (process as any)[Symbol.for('aglit.signed-customer-development-v1')];
    let resolvedEntry: string;
    if (signedSource || process.platform==='win32'&&process.env.AGLIT_LOCAL_GUEST==='1') {
      // The native entry admits the original owner's fixed Mac share or private
      // Windows generation. Preserve its lexical path for the next native child.
      const held = process.platform==='win32'?holdWindowsDevelopmentCustomerWorker(entryPath):holdDevelopmentCustomerWorker(entryPath);
      try { signedSource?.assertCurrent(); held.assertCurrent(); resolvedEntry = entryPath; }
      finally { held.close(); }
    } else resolvedEntry = await fs.promises.realpath(entryPath);
    const relative = path.relative(await fs.promises.realpath(buildRoot), resolvedEntry);
    if (
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      path.basename(resolvedEntry) !== 'main.js'
    ) {
      throw new Error('Development entry must belong to the existing build root');
    }
    if (this.promotionInFlightGenerationId || this.activeRecoveryPromise || this.isClosing) {
      throw new Error('A runtime transition started while validating the build');
    }
    const previous = this.getActiveGeneration();
    const nativeSource = process.platform==='darwin'?admittedCustomerDevelopmentSource():
      process.platform==='win32'?admittedWindowsDevelopmentSource():undefined;
    let warmSource: {assertCurrent():void;close():void}|undefined;
    let sourceOwnerSnapshot:string|undefined,sourceConfigurationSnapshot:string|undefined;
    // Initial setup and public/managed admission retain their full canaries.
    // A configured original source guest rotates or reconnects API code under
    // retained native custody, including after its prior process closed. Tool,
    // provider and capture readiness remain separately observable.
    if(nativeSource&&!hasLaunchDeviceIdentity()&&this.getCustomerGuestService()){
      const owner=readCustomerGuestLocalOwner(PathManager.getUserDataPath());
      const configuration=await this.storageManager.get('customer-local-guest-configuration-v1','agent');
      if(!owner||configuration&&!matchesCustomerGuestLocalConfigurationReceipt(configuration,owner)||
        ('owner' in nativeSource?JSON.stringify(nativeSource.owner)!==JSON.stringify(owner):
          owner.kind!=='customer-local-guest-owner-v1'||nativeSource.vmId!==owner.vmId||nativeSource.guestUid!==owner.guestUid))
        throw Error('Original configured development guest required');
      if(this.isClosing||this.promotionInFlightGenerationId||this.activeRecoveryPromise||this.getActiveGeneration()!==previous)
        throw Error('A runtime transition started during source admission');
      if(configuration){
        sourceOwnerSnapshot=JSON.stringify(owner);sourceConfigurationSnapshot=JSON.stringify(configuration);
        warmSource=holdDevelopmentCustomerWorker(resolvedEntry);
        try{warmSource!.assertCurrent()}catch(error){warmSource!.close();throw error;}
      }
    }
    if (!warmSource && previous?.initialSetup?.state === 'pending' &&
        await this.startInitialCustomerDevelopmentSetup(previous, resolvedEntry)) return;
    const id = `dev-${now().toString(36)}`;
    this.promotionInFlightGenerationId = id;
    try {
      await this.spawnGeneration({
        id,
        appPath: this.appPath,
        developmentEntryPath: resolvedEntry,
      });
      await this.waitForGenerationReady(id, PROMOTE_TIMEOUT_MS);
      await this.verifyCandidateGenerationRouting(id, CANDIDATE_VERIFY_TIMEOUT_MS);
      if(warmSource){
        const currentSource=process.platform==='darwin'?admittedCustomerDevelopmentSource():admittedWindowsDevelopmentSource();
        warmSource.assertCurrent();nativeSource!.assertCurrent();
        const candidate=this.state.generations[id],health=candidate?.lastHealth;
        if(currentSource!==nativeSource||this.getActiveGeneration()!==previous||
          JSON.stringify(readCustomerGuestLocalOwner(PathManager.getUserDataPath()))!==sourceOwnerSnapshot||
          JSON.stringify(await this.storageManager.get('customer-local-guest-configuration-v1','agent'))!==sourceConfigurationSnapshot||
          health?.localGuestSafe!==true||health.mainGenerationId!==id||health.remoteGenerationId!==id)
          throw Error('Original development API handoff changed');
        warmSource.assertCurrent();
      }else if (hasLaunchDeviceIdentity() || this.getCustomerGuestService()) {
        await this.verifyCandidateMcp(id, undefined, 'candidate');
        await this.verifyDesktopCaptureReadyBeforePromotion(id, previous?.id ?? null);
      }
      await this.promoteGeneration(id);
      const publisherRelease = resolvePersistentPublisherRelease(this.appPath, resolvedEntry);
      if (publisherRelease && this.options.persistentPublisherLifecycle) {
        await this.options.persistentPublisherLifecycle.reconcile(publisherRelease);
      }
      console.info(
        `[DeploySupervisor] ${new Date().toISOString()} Local build ready and selected: ${id}`
      );
    } catch (error) {
      if (this.state.activeGenerationId === id && previous && isGenerationProcessAlive(previous)) {
        await this.promoteGeneration(previous.id).catch(rollbackError => {
          console.error(
            '[DeploySupervisor] Local handoff rollback persistence failed',
            rollbackError
          );
        });
      }
      if (this.state.activeGenerationId !== id) {
        this.failGeneration(id, error);
        const child=this.children.get(id);
        if(child&&child.exitCode===null&&child.signalCode===null)await terminateProcessTree(child.pid);
        // The original close event owns map retirement, including timeouts.
      }
      throw error;
    } finally {
      try{warmSource?.close()}finally{this.promotionInFlightGenerationId = null;}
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
        if(!generation.developmentEntryPath)this.children.delete(id);
        this.persistState();
        throw new Error(generation.lastError);
      }
      const health = await this.checkGenerationHealth(generation);
      if (isRuntimeExecutionReady(health)) {
        return generation;
      }
      if (health.processStartup?.state === 'unavailable') {
        generation.lastError = `OS cannot start a process (${health.processStartup.errorCode || 'unknown'}); candidate is not execution-ready`;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    generation.status = 'failed';
    generation.stoppedAt = now();
    // The exit handler runs during termination and replaces lastError with the
    // child's exit code. Keep the actual readiness failure for the recovery log.
    const health = generation.lastHealth;
    const failure = 'Generation readiness timed out after ' + timeoutMs + 'ms' +
      ' (main=' + health?.mainOk + ', remote=' + health?.remoteOk +
      ', process=' + (health?.processStartup?.state ?? 'unknown') + ')';
    generation.lastError = failure;
    const child = this.children.get(id);
    if(generation.developmentEntryPath){
      if(child&&child.exitCode===null&&child.signalCode===null)await terminateProcessTree(child.pid);
    }else{
      await terminateProcessTree(child?.pid || generation.pid);
      this.children.delete(id);
    }
    generation.lastError = failure;
    this.persistState();
    throw new Error(failure);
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
    if (this.ordinaryQuitReserved()) throw new Error('ordinary_quit_in_progress');
    const next = this.state.generations[id];
    if (!next) {
      throw new Error(`Generation not found: ${id}`);
    }
    if (this.retiringGenerationIds.has(id)) {
      throw new Error(`Generation ${id} is already being retired and cannot be promoted`);
    }
    const previous = this.getActiveGeneration();
    if (previous && previous.id !== id && !previous.developmentEntryPath) {
      const build = readGenerationBuildInfo(previous);
      if (build?.fingerprint && build.gitCommit && /^[a-f0-9]{40}$/.test(build.gitCommit)) {
        const obsolete = this.state.rollbackGenerationId && this.state.generations[this.state.rollbackGenerationId];
        if (obsolete && obsolete.id !== previous.id && obsolete.rollbackBundleRetained) {
          obsolete.rollbackBundleRetained = false;
          obsolete.retirementVerifiedAt = undefined;
          obsolete.retirementPending = true;
        }
        previous.rollbackBuildIdentity = { fingerprint: build.fingerprint, gitCommit: build.gitCommit };
        this.state.rollbackGenerationId = previous.id;
        if (process.platform === 'darwin') {
          const root = resolveDeployRootForAppPath(previous.appPath);
          const markerDirectory = path.join(root, 'rollback');
          if (fs.existsSync(markerDirectory) && fs.lstatSync(markerDirectory).isSymbolicLink()) throw new Error('Unsafe rollback marker directory');
          fs.mkdirSync(markerDirectory, { recursive:true });
          const marker = path.join(markerDirectory, 'pipeline-retained.app-path');
          const temporary = marker + '.' + process.pid + '.tmp';
          fs.writeFileSync(temporary, previous.appPath + '\n', {mode:0o600});
          fs.renameSync(temporary, marker);
        }
      }
    }
    if (previous && previous.id !== id && previous.status !== 'stopped') {
      previous.status = 'draining';
      previous.drainingSince = now();
      previous.retirementPending = true;
      previous.retirementVerifiedAt = undefined;
      previous.requiresReplacementWebRtcPeer =
        (previous.connectedWebRtcPeerSessionIds?.length ?? 0) > 0;
    }
    next.status = 'ready';
    next.promotedAt = now();
    next.retirementPending = false;
    next.deployCleanup = {
      status: 'pending',
      verifiedGenerationIds: Object.values(this.state.generations)
        .filter(generation => generation.id !== id && Boolean(generation.retirementVerifiedAt))
        .map(generation => generation.id),
      generationIds: Object.values(this.state.generations)
        .filter(
          generation =>
            generation.id !== id && ['draining', 'stopped', 'failed'].includes(generation.status)
        )
        .map(generation => generation.id),
    };
    for (const retiredId of next.deployCleanup.generationIds) {
      const retired = this.state.generations[retiredId];
      if (!retired.retirementVerifiedAt) retired.retirementPending = true;
    }
    this.state.lastPromotedGeneration = { ...next };
    const previousIdForTracking = this.state.activeGenerationId;
    this.state.activeGenerationId = id;
    if (previousIdForTracking && previousIdForTracking !== id) {
      this.previousActiveGenerationId = previousIdForTracking;
      this.lastPromoteTimestamp = now();
    }
    await this.persistStateDurably();
    this.publishActiveGenerationSdkConfig(next, 'promotion');
    if (previous && previous.id !== id) {
      setTimeout(() => {
        void this.reapDrainedGenerations().catch(error => {
          console.warn(
            '[DeploySupervisor] Retirement failed; preserving running generations:',
            error
          );
        });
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


  private async promoteGenerationWithRollback(id: string): Promise<PromotionOutcome> {
    const previousId = this.state.activeGenerationId;
    await this.verifyNativeControlBeforePromotion(id);
    if (!EXTENDED_DEPLOY_CHECKS_ENABLED) {
      await this.promoteGeneration(id);
      return {
        requestedGenerationId: id,
        activeGenerationId: this.state.activeGenerationId,
        activeGeneration: this.state.activeGenerationId
          ? this.state.generations[this.state.activeGenerationId]
          : undefined,
        requestedGeneration: this.state.generations[id],
      };
    }
    await this.verifyCandidateGenerationRouting(id, CANDIDATE_VERIFY_TIMEOUT_MS);
    await this.verifyCandidateMcp(id, undefined, 'candidate');
    await this.verifyPublicCandidateCanary(id, PUBLIC_CANARY_VERIFY_TIMEOUT_MS);
    await this.verifyDesktopCaptureReadyBeforePromotion(id, previousId);
    await this.promoteGeneration(id);
    try {
      await this.verifyCandidateMcp(id, this.stableRemotePort, 'post-promotion');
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

  /** Launch preparation only. Interactive browser/app acceptance remains a release check. */
  private async verifyNativeControlBeforePromotion(id: string): Promise<void> {
    const generation = this.state.generations[id];
    if (!generation) throw new Error(`Generation not found: ${id}`);
    if (this.options.developmentEntryPath || generation.developmentEntryPath) return;
    // This preflight launches the packaged CLI in an empty, isolated home. A
    // different account's optional plugin catalog is neither used nor evidence
    // that this executable works. Native Computer Use validates its original
    // installed assets and authorization separately when that tool is started.
    const resources = generation.appPath.endsWith('.app')
      ? path.join(generation.appPath, 'Contents', 'Resources')
      : path.join(path.dirname(resolveAppExecutable(generation.appPath)), 'resources');
    const node = ['app.asar.unpacked', 'app'].map(root => path.join(resources, root,
      'dist-electron', 'runtime', process.platform === 'win32' ? 'node.exe' : 'node')).find(file => fs.existsSync(file));
    const launcher = ['app.asar', 'app.asar.unpacked', 'app'].map(root => path.join(resources, root,
      'node_modules', '@openai', 'codex', 'bin', 'codex.js')).find(file => fs.existsSync(file));
    if (!node || !launcher) throw new Error('Candidate packaged native Codex launcher is missing.');
    const appManifest = ['app.asar', 'app'].map(root => path.join(resources, root, 'package.json'))
      .find(file => fs.existsSync(file));
    const expected = appManifest
      ? JSON.parse(fs.readFileSync(appManifest, 'utf8')).dependencies?.['@openai/codex'] : undefined;
    if (typeof expected !== 'string' || !/^\d+\.\d+\.\d+$/.test(expected)) {
      throw new Error('Candidate packaged Codex dependency must have an exact version pin.');
    }
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-preflight-'));
    try {
      const launch = resolveCodexNativeCommand(node, [launcher, '--version'], { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome, CODEX_HOME: isolatedHome });
      const result = spawnSync(launch.command, launch.args, { cwd: isolatedHome,
        env: launch.env,
        encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
      if (result.error || result.status !== 0 || result.stdout?.trim() !== `codex-cli ${expected}`) {
        throw new Error('Candidate packaged native Codex launch failed.');
      }
      console.log(`[DeploySupervisor] Native Codex launch prepared for ${id}; interactive acceptance is separate.`);
    } finally { fs.rmSync(isolatedHome, { recursive: true, force: true }); }
  }

  private async verifyCandidateMcp(
    id: string,
    targetPort?: number,
    phase: 'candidate' | 'post-promotion' = 'candidate'
  ): Promise<void> {
    await this.verifyCandidateMcpForAgent(id, undefined, targetPort, phase);
  }

  private async verifyCandidateMcpForAgent(
    id: string,
    employeeId: string | undefined,
    targetPort?: number,
    phase: 'candidate' | 'post-promotion' = 'candidate'
  ): Promise<void> {
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }
    const resourcesDirectory = generation.appPath.endsWith('.app')
      ? path.join(generation.appPath, 'Contents', 'Resources')
      : path.join(path.dirname(resolveAppExecutable(generation.appPath)), 'resources');
    const developmentDist = generation.developmentEntryPath
      ? path.resolve(path.dirname(generation.developmentEntryPath), '../..')
      : null;
    const codeDist = generation.runtimeReleasePath ? path.join(generation.runtimeReleasePath, 'dist-electron') : developmentDist;
    // An admitted source generation supplies JavaScript only. Keep the original
    // native Node envelope separate from that generation's MCP script closure.
    // Public runtime releases still resolve both from their own sealed release.
    const developmentCustody = developmentDist && this.options.developmentEntryPath &&
      process.env.AGLIT_LOCAL_GUEST === '1'
      ? holdDevelopmentCustomerWorker(generation.developmentEntryPath!) : undefined;
    try {
    developmentCustody?.assertCurrent();
    const nativeRuntimeRoot = developmentCustody ? process.env.AGLIT_RUNTIME_ROOT : undefined;
    if (developmentCustody && (!nativeRuntimeRoot || !path.isAbsolute(nativeRuntimeRoot))) {
      throw new Error('Original development native runtime is unavailable');
    }
    const nativeDist = nativeRuntimeRoot ? path.join(nativeRuntimeRoot, 'dist-electron') : codeDist;
    const packagedRuntime = codeDist
      ? {
          resourcesRoot: generation.runtimeReleasePath || process.env.AGLIT_RUNTIME_ROOT || developmentDist,
          nodePath: path.join(
            nativeDist!,
            'runtime',
            process.platform === 'win32' ? 'node.exe' : 'node'
          ),
          mcpServerPath: path.join(
            codeDist,
            'desktop-app',
            'standalone',
            'mcp-stdio-server.js'
          ),
        }
      : ['app.asar.unpacked', 'app']
          .map(resourceName => {
            const resourcesRoot = path.join(resourcesDirectory, resourceName);
            return {
              resourcesRoot,
              nodePath: path.join(
                resourcesRoot,
                'dist-electron',
                'runtime',
                process.platform === 'win32' ? 'node.exe' : 'node'
              ),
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
    if (
      !packagedRuntime ||
      !fs.existsSync(packagedRuntime.nodePath) ||
      !fs.existsSync(packagedRuntime.mcpServerPath)
    ) {
      throw new Error(`Generation ${id} is missing its packaged MCP runtime`);
    }
    const { resourcesRoot, nodePath, mcpServerPath } = packagedRuntime;
    assertMcpCanarySdkSupport(
      nodePath,
      mcpServerPath,
      [
        path.join(resourcesDirectory, 'app', 'node_modules'),
        path.join(resourcesDirectory, 'app.asar.unpacked', 'node_modules'),
        process.env.NODE_PATH,
      ]
        .filter((entry): entry is string => Boolean(entry))
        .join(path.delimiter)
    );
    const mcpTargetPort = targetPort ?? generation.mainPort;
    const probeConfig = createMcpCanarySdkConfig(resolveLocalSdkConfigPath(), mcpTargetPort);
    try {
      const assertTargetGeneration = async () => {
        const result = await fetchJsonResult<unknown>(
          `http://127.0.0.1:${mcpTargetPort}/health`,
          MCP_CANARY_VERIFY_TIMEOUT_MS
        );
        if (!result.ok) throw new Error(`MCP canary target health failed for ${id}`);
        assertMcpCanaryGeneration(result.data, id);
        return result.data;
      };
      const deadline = now() + MCP_CANARY_VERIFY_TIMEOUT_MS;
      let lastReadyError = `MCP canary target on ${mcpTargetPort} is not SDK-ready`;
      while (now() < deadline) {
        try {
          const health = await assertTargetGeneration();
          if (isMcpHttpHealthReady(200, health)) break;
          lastReadyError = `MCP canary target on ${mcpTargetPort} is not SDK-ready`;
        } catch (error) {
          lastReadyError = error instanceof Error ? error.message : String(error);
        }
        if (now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      try {
        const health = await assertTargetGeneration();
        if (!isMcpHttpHealthReady(200, health)) {
          throw new Error(lastReadyError);
        }
      } catch (error) {
        throw error instanceof Error ? error : new Error(lastReadyError);
      }

      const customerGuest = this.getCustomerGuestService();
      let verifiedOrdinaryDefault = false;
      let managedScope: Awaited<ReturnType<typeof readInstalledDeviceEmployee>> = null;
      const assertManagedCanaryScope = async () => {
        if (!managedScope) return;
        const current = await readInstalledDeviceEmployee(this.storageManager, managedScope.deviceId);
        if (getManagedRemoteAccessDeviceId() !== managedScope.deviceId ||
            !current || current.deviceId !== managedScope.deviceId ||
            current.employeeId !== managedScope.employeeId || current.deviceIdentityFingerprint !== managedScope.deviceIdentityFingerprint) {
          throw new Error('Managed canary employee selection changed during verification');
        }
      };
      if (customerGuest) {
        const selectedAgent = await customerGuest.resolveCanaryAgent();
        if (employeeId && employeeId !== selectedAgent) throw new Error('Customer canary agent differs from sealed installation selection');
        employeeId = selectedAgent;
      }
      if (!employeeId) {
        await assertTargetGeneration();
        if (!customerGuest && !hasLaunchDeviceIdentity()) {
          // An ordinary signed desktop has no employee assignment or sealed guest
          // enrollment. Ask its authenticated backend for the real default agent;
          // an ID or mutable local record is not an authorization grant.
          const metadata = await fetchJsonResult<{
            success?: boolean;
            agents?: Array<{ id?: unknown; isDefault?: unknown; hidden?: unknown }>;
          }>(`http://127.0.0.1:${mcpTargetPort}/agents`, 8000, getLocalSdkAuthorizationHeaders());
          const defaults = metadata.ok && metadata.data?.success === true && Array.isArray(metadata.data.agents)
            ? metadata.data.agents.filter(agent => typeof agent.id === 'string' &&
                agent.id.trim() && agent.isDefault === true && agent.hidden !== true)
            : [];
          if (defaults.length !== 1) throw new Error('Ordinary desktop has no unique authorized default agent for MCP verification');
          await assertTargetGeneration();
          employeeId = (defaults[0].id as string).trim();
          verifiedOrdinaryDefault = true;
        }
      }
      if (!employeeId) {
        const localDeviceId = getManagedRemoteAccessDeviceId();
        if (!localDeviceId) throw new Error('Original device identity is required for deployment MCP verification');
        const scope = await readInstalledDeviceEmployee(this.storageManager, localDeviceId);
        if (!scope) throw new Error('Installed employee is required for deployment MCP verification');
        managedScope = scope;
        employeeId = scope.employeeId;
        await assertTargetGeneration();
      }
      if (employeeId === 'root-agent' && !verifiedOrdinaryDefault)
        throw new Error('Deployment verification cannot use root agent');
      await assertManagedCanaryScope();

      developmentCustody?.assertCurrent();
      const child = spawn(
        nodePath,
        [
          mcpServerPath,
          '--employee-id',
          employeeId,
          '--session-id',
          `deploy-mcp-canary-${id}-${employeeId}`,
          '--deploy-canary',
        ],
        {
          env: {
            ...process.env,
            AGLIT_AGENT_CONFIG_FILE: '',
            AGLIT_AGENT_CONFIG: JSON.stringify({
              displayName: 'Deploy MCP Canary',
              toolIds: ['p1_system'],
            }),
            AGLIT_ENABLE_MCP_FILE_LOG: '0',
            AGLIT_SDK_IPC_CONFIG_PATH: probeConfig.configPath,
            AGLIT_RUNTIME_SUPERVISOR_PORT: String(mcpTargetPort),
            AGLIT_SDK_HTTP_BASE_URL: `http://127.0.0.1:${mcpTargetPort}`,
            AGLIT_SDK_TRANSPORT: 'http',
            AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
            NODE_ENV: developmentDist ? 'development' : 'production',
            ...(generation.runtimeReleasePath ? { AGLIT_DESKTOP_BUILD_INFO_PATH: path.join(generation.runtimeReleasePath, 'dist-electron/desktop-app/build-info.json') } : {}),
            ...(developmentDist ? { AGLIT_ELECTRON_DIST_DIR: developmentDist } : {}),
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
          windowsHide: true,
        }
      );
      const pending = new Map<
        number,
        {
          resolve: (value: Record<string, unknown>) => void;
          reject: (error: Error) => void;
        }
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
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`
          );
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
        const systemToolName = tools.some(tool => tool.name === 'p1_system')
          ? 'p1_system'
          : tools.find(tool => tool.name === 'p1_system__computer_metrics')?.name;
        if (!systemToolName) {
          throw new Error('Candidate MCP tools/list did not expose p1_system');
        }
        const called = await withMcpTimeout(
          request('tools/call', {
            name: systemToolName,
            arguments: {
              ...(systemToolName === 'p1_system' ? { action: 'computer_metrics' } : {}),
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
        await assertTargetGeneration();
        await assertManagedCanaryScope();
        if (customerGuest && await customerGuest.resolveCanaryAgent() !== employeeId) {
          throw new Error('Customer canary installation selection changed during verification');
        }
        console.log(`[DeploySupervisor] MCP verified for ${id} (${phase}, agent=${employeeId})`);
      } catch (error) {
        const detail = stderr.trim().split('\n').slice(-8).join(' | ');
        throw new Error(
          `MCP verification failed for ${id} (${phase}, agent=${employeeId}): ${
            error instanceof Error ? error.message : String(error)
          }${detail ? ` (${detail})` : ''}`
        );
      } finally {
        await stopMcpCanaryChild(child);
      }
    } finally {
      probeConfig.cleanup();
    }
    } finally {
      developmentCustody?.close();
    }
  }

  private async verifyDesktopCaptureReadyAfterPromotion(id: string): Promise<void> {
    if (process.platform === 'win32') {
      const generation = this.state.generations[id];
      if (!generation) throw new Error(`Generation not found: ${id}`);
      this.clearDesktopCaptureReady(generation, 'requiring a native Windows display frame');
      if (!(await this.probeGenerationDesktopCaptureReady(generation, DESKTOP_CAPTURE_READY_VERIFY_TIMEOUT_MS))) {
        throw new Error(`Generation ${id} could not capture a Windows display frame after promotion`);
      }
      this.markDesktopCaptureReady(id);
      return;
    }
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
    if (process.platform !== 'darwin' || previousId === id || this.options.developmentEntryPath) {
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
      // eventual candidate cleanup look like an unexplained forced termination.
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
    }>(probeUrl, timeoutMs, getLocalSdkAuthorizationHeaders());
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
      if (!isRuntimeExecutionReady(health)) {
        lastError =
          health.processStartup?.state === 'unavailable'
            ? `OS process startup unavailable: ${health.processStartup.errorCode || 'unknown'}`
            : health.error || 'candidate execution readiness not verified';
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      // Transport-only unauthenticated GET: no employee, workspace, or agent session.
      const authUrl = `http://127.0.0.1:${generation.remotePort}/remote-access/api/auth`;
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

  private async verifyPublicCandidateCanary(_id: string, _timeoutMs: number): Promise<void> {
    // In-guest fetches of the public alias hairpin through Cloudflare and back to this
    // machine. They are not a valid connector signal and they steal origin sockets from
    // real remote clients. Promotion is gated on local supervisor/generation health.
  }

  private async verifyActiveGenerationRouting(id: string, timeoutMs: number): Promise<void> {
    const deadline = now() + timeoutMs;
    let lastError = 'unknown';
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

      // Transport-only unauthenticated GET: no employee, workspace, or agent session.
      const authUrl = `http://127.0.0.1:${this.stableRemotePort}/remote-access/api/auth`;
      const authStatus = await fetchStatus(authUrl, 5000);
      // Accept 400 (encryption key required) in addition to 401/403: the device-remote-auth
      // handler is alive and processing the probe request (new auth code returns 400 when
      // no encryptionPublicKey is supplied in the body/query for the device auth path).
      // This keeps supervisor readiness / gen health probes working after the 2FA-before-key
      // changes.
      if (authStatus === 200 || authStatus === 401 || authStatus === 403 || authStatus === 400) {
        return;
      }

      lastError = `stable auth probe returned ${authStatus ?? 'no response'}`;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(`Generation ${id} did not pass stable routed verification: ${lastError}`);
  }

  private async monitorCloudflareTunnel(): Promise<void> {
    if (this.isClosing || this.ordinaryQuitReserved() || this.options.startTunnel === false || (this.options.customerGuestServiceFactory && this.options.startTunnel !== true) || this.tunnelMonitorInFlight) {
      return;
    }
    this.tunnelMonitorInFlight = true;
    try {
      await this.monitorCloudflareTunnelOnce();
    } catch (error) {
      console.warn('[DeploySupervisor] Tunnel repair failed; preserving current connector:', error);
    } finally {
      this.tunnelMonitorInFlight = false;
    }
  }

  private async monitorCloudflareTunnelOnce(): Promise<void> {
    const pid = this.tunnelProcess?.pid ?? this.adoptedTunnelPid;
    const processAlive = pid ? isPidAlive(pid) : false;
    if (processAlive) {
      this.cloudflarePublicAliasFailures = null;
      return;
    }
    this.adoptedTunnelPid = null;
    await this.ensureCloudflareTunnel('connector process missing');
  }

  private async ensureCloudflareTunnel(reason: string): Promise<void> {
    if (this.tunnelStartupPromise) {
      return this.tunnelStartupPromise;
    }
    if (performance.now() < this.cloudflareTunnelRegistrationRetryAt) return;
    // Adoption below verifies this device's token and required transport first.
    // An HTTP/2 connector cannot serve Workers VPC even when its PID is alive.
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

      const deviceId = getCloudflareConnectorDeviceId();
      const { connectorToken, transport } = await this.requestCloudflareConnectorToken(deviceId);
      // A managed connector outlives its launching controller. Reattach by the
      // current device's signed connector identity, never by an arbitrary cloudflared PID.
      const existingPids = await listCloudflaredConnectorPidsForToken(connectorToken, transport === 'private');
      if (existingPids.length > 0) {
        if (transport === 'private' && !(await this.privateDeviceTransportReady())) {
          throw new Error('Existing private connector has not passed gateway reachability');
        }
        const keepPid = Math.max(...existingPids);
        this.adoptedTunnelPid = keepPid;
        await terminateStaleSupervisorCloudflareConnectors({
          keepPid,
          connectorToken,
        });
        console.log(`[DeploySupervisor] Adopted persistent Cloudflare connector ${keepPid}`);
        return;
      }
      previousTunnelProcess = this.tunnelProcess;

      const tunnelProcess = provider.spawnTunnel({
        localPort: this.stableRemotePort,
        targetHost: `http://127.0.0.1:${this.stableRemotePort}`,
        persistentLogPath: path.join(
          PathManager.getUserDataPath(),
          'logs',
          'cloudflare-connector.log'
        ),
        metadata: {
          purpose: 'user-remote-access',
          deviceId,
          cloudflareTunnelToken: connectorToken,
          cloudflareTunnelTransport: transport,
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
      await this.waitForCloudflareTunnelReady(tunnelProcess, transport);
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

  private async waitForCloudflareTunnelReady(tunnelProcess: ChildProcess, transport: 'private' | 'public'): Promise<void> {
    const deadline = now() + CLOUDFLARE_TUNNEL_STARTUP_VERIFY_TIMEOUT_MS;
    while (now() < deadline) {
      if (!tunnelProcess.pid || !isPidAlive(tunnelProcess.pid)) {
        throw new Error('Cloudflare connector exited before it became ready');
      }
      const localOriginOk = await fetchOk(
        `http://127.0.0.1:${this.stableRemotePort}/health`,
        1_500
      );
      if (localOriginOk && (transport !== 'private' || await this.privateDeviceTransportReady())) {
        console.log(
          '[DeploySupervisor] Cloudflare connector passed required origin and transport checks'
        );
        return;
      }
      await sleep(CLOUDFLARE_TUNNEL_STARTUP_VERIFY_INTERVAL_MS);
    }
    throw new Error(
      'Cloudflare connector did not stay alive with a healthy local origin before timeout'
    );
  }

  private async privateDeviceTransportReady(): Promise<boolean> {
    const config = getRemoteInfraConfig();
    const route = GENERATED_PUBLIC_API_ROUTE_SPECS['/subdomains/device-health'].pathTemplate;
    const target = new URL(route.replace(/^\//, ''), `${config.managementApiUrl.replace(/\/+$/, '')}/`);
    try {
      const result = await signedManagedDeviceRequest({
        baseUrl: target.origin, path: target.pathname, method: 'GET',
        deviceId: getCloudflareConnectorDeviceId(),
        privateKey: getOrGenerateSupervisorRSAKeypair().privateKey,
        fetchImpl: (await getFetch()) as typeof fetch, timeoutMs: 8000,
      });
      return result.success === true;
    } catch { return false; }
  }

  private async requestCloudflareConnectorToken(
    deviceId: string
  ): Promise<{ connectorToken: string; transport: 'private' | 'public' }> {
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
        private_transport_version: 1,
        deviceId,
        localPort: this.stableRemotePort,
        runtimeMode: 'production',
        isPackaged: process.env.AGLIT_IS_PACKAGED === '1',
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
    }).catch((error: unknown) => {
      // A disabled endpoint or an unmet private route prerequisite needs a
      // server or configuration change. Recheck without retrying every monitor tick.
      if (error instanceof Error && 'status' in error && (error.status === 405 || error.status === 409))
        this.cloudflareTunnelRegistrationRetryAt = performance.now() + CLOUDFLARE_TUNNEL_REGISTRATION_RETRY_MS;
      throw error;
    })) as DeviceTunnelTokenApiResponse;
    if (!parsed.success || !parsed.connectorToken) {
      throw new Error('Cloudflare connector token request failed: connector token missing');
    }
    return { connectorToken: parsed.connectorToken, transport: parsed.transport ?? 'public' };
  }

  private getCloudflareTunnelState(): CloudflareTunnelSupervisorState {
    const pid = this.tunnelProcess?.pid ?? this.adoptedTunnelPid;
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
    this.markGenerationProcessExited(generation, 'Generation process is no longer running');
    return false;
  }

  private markGenerationProcessExited(generation: RuntimeGeneration, error: string): void {
    generation.status = 'failed';
    generation.stoppedAt = now();
    generation.lastError = error;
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
  }

  /**
   * A persisted generation pid can name an unrelated process after a reboot (a customer
   * guest kept a dead pending setup generation "alive" through a macOS XPC service that
   * reused its pid, so no runtime ever started). A reused pid is always born after its
   * generation was spawned; retire such generations before startup selects one.
   */
  private async retireReusedGenerationPids(): Promise<void> {
    if (process.platform !== 'darwin') return;
    const tracked = Object.values(this.state.generations).filter(generation =>
      generation.pid && generation.status !== 'stopped' && generation.status !== 'failed' &&
      Number.isFinite(generation.startedAt) && isPidAlive(generation.pid));
    if (tracked.length === 0) return;
    let occurrences: Map<number, ProviderProcessOccurrence>;
    try { occurrences = await readProviderProcessOccurrences(tracked.map(generation => generation.pid!)); }
    catch { return; }
    for (const generation of tracked) {
      const occurrence = occurrences.get(generation.pid!);
      const born = occurrence ? Date.parse(occurrence.createdAt) : NaN;
      // ps lstart has one-second resolution; allow spawn and clock slack.
      if (!Number.isFinite(born) || born <= generation.startedAt + REUSED_GENERATION_PID_SLACK_MS) continue;
      console.warn(`[DeploySupervisor] Generation ${generation.id} pid ${generation.pid} now belongs to ${occurrence!.executablePath}, born after the generation started; retiring it`);
      this.markGenerationProcessExited(generation, 'Generation process is no longer running (pid reused)');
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


  private async selectHealthyFallbackGeneration(
    excludeId: string | undefined,
    requiredSurface: 'main' | 'remote' | 'both'
  ): Promise<RuntimeGeneration | null> {
    const selected = excludeId
      ? this.state.generations[excludeId]
      : this.selectRecoverySeedGeneration();
    const candidates = Object.values(this.state.generations)
      .filter(
        generation =>
          generation.id !== excludeId &&
          isSameRecoveryRelease(generation, selected) &&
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


  private async selectGeneration(
    req: http.IncomingMessage,
    pathname: string
  ): Promise<RuntimeGeneration | typeof DESKTOP_UPDATING | null> {
    // A promoted generation owns new work, but an already-running provider remains process-local
    // to the generation that launched it. Rediscover that ownership from the durable invocation
    // registry on each scoped reconnect instead of pinning a session forever. Once the provider
    // exits and removes its record, the same route naturally moves to the promoted generation.
    if (
      !isDesktopCaptureRequest(req) &&
      shouldHonorGenerationPinForRequest(req.method, req.url || '/')
    ) {
      const routeIds = extractRuntimeRouteIds(req);
      if (routeIds.length > 0) {
        const drainingGenerations = Object.values(this.state.generations)
          .filter(
            generation => generation.status === 'draining' && this.isGenerationRoutable(generation)
          )
          .sort((left, right) => (right.drainingSince ?? 0) - (left.drainingSince ?? 0));
        for (const generation of drainingGenerations) {
          let ownsSession: number;
          try {
            ownsSession = await countLiveProviderSessionsOwnedByGeneration(generation, routeIds, {
              unreadableRegistryIsActive: false,
            });
          } catch (error) {
            // Unknown ownership must not route provider-local work to another runtime.
            // Use the existing unavailable response rather than guessing or replaying work.
            console.warn(
              '[DeploySupervisor] Scoped routing deferred: provider ownership is unknown',
              error
            );
            return null;
          }
          if (ownsSession > 0) return generation;
        }
      }
    }

    const active = this.getActiveGeneration();
    if (active && this.isGenerationRoutable(active)) {
      // Unscoped requests and sessions without a live process-local owner follow the promoted
      // generation. Durable reads explicitly excluded above never get trapped on an old runtime.
      return active;
    }

    // A failed active lookup can synchronously select a healthy fallback.
    const fallback = this.getActiveGeneration();
    if (fallback && fallback !== active && this.isGenerationRoutable(fallback)) return fallback;

    // Only an admitted update can explain a routing gap. A first launch,
    // crash recovery, and unknown provider ownership retain their own outcomes.
    const remoteRoute = req.socket.localPort === this.stableRemotePort &&
      pathname.startsWith('/remote-access/');
    if (remoteRoute && (updateRetirements.has(this) ||
      (this.promotionInFlightGenerationId && this.state.lastPromotedGeneration &&
        !initialStartupSupervisors.has(this)))) {
      return DESKTOP_UPDATING;
    }
    this.maybeRecoverMissingActiveGeneration('request routing');
    return null;
  }

  private async assertOrdinaryQuitOwner(generation: RuntimeGeneration): Promise<ProviderProcessOccurrence> {
    // A user explicitly quitting can cancel tasks, terminals, approvals and
    // viewers. Only original native ownership is required, never idle telemetry.
    const before = await readProviderProcessOccurrences([process.pid, generation.pid!]);
    const owner = before.get(generation.pid!), supervisor = before.get(process.pid);
    if (!owner || !supervisor ||
        fs.realpathSync(owner.executablePath) !== fs.realpathSync(resolveAppExecutable(generation.appPath)) ||
        fs.realpathSync(supervisor.executablePath) !== fs.realpathSync(process.execPath)) throw new Error('ordinary_quit_owner_changed');
    const after = await readProviderProcessOccurrences([process.pid, generation.pid!]);
    for (const pid of [process.pid, generation.pid!]) {
      const left = before.get(pid), right = after.get(pid);
      if (!left || !right || left.createdAt !== right.createdAt || left.executablePath !== right.executablePath) throw new Error('ordinary_quit_owner_changed');
    }
    return owner;
  }

  private async finishOrdinaryQuit(attempt: OrdinaryQuitAttempt): Promise<void> {
    const generation = attempt.generation, expected = attempt.nativeOwner;
    if (!generation || !expected || this.state.generations[generation.id] !== generation ||
        generation.pid !== attempt.request.expectedGenerationPid || process.pid !== attempt.request.expectedSupervisorPid) {
      attempt.phase = 'blocked'; return;
    }
    const current = (await readProviderProcessOccurrences([generation.pid!])).get(generation.pid!);
    if (!current || current.createdAt !== expected.createdAt || current.executablePath !== expected.executablePath) {
      attempt.phase = 'blocked'; return;
    }
    // Reserve shutdown before stopping any root so health monitoring cannot
    // replace a process the user deliberately closed. Existing deployments keep
    // their separate drain policy; native Quit never forces provider children.
    this.isClosing = true;
    const generations = Object.values(this.state.generations).filter(candidate => isPidAlive(candidate.pid));
    await Promise.allSettled(generations.map(async candidate => {
      const child = this.children.get(candidate.id);
      const occurrence = (await readProviderProcessOccurrences([candidate.pid!])).get(candidate.pid!);
      if (!occurrence || fs.realpathSync(occurrence.executablePath) !== fs.realpathSync(resolveAppExecutable(candidate.appPath))) return;
      const retainedChild = Boolean(child && child.pid === candidate.pid && child.exitCode === null && child.signalCode === null);
      const born = Date.parse(occurrence.createdAt);
      if (!retainedChild && (candidate !== generation || occurrence.createdAt !== expected.createdAt) &&
          (!Number.isFinite(born) || Math.abs(born - candidate.startedAt) > 30_000)) return;
      // Quit owns the native app, not provider sessions or their descendants.
      // Never turn a shell exit into a process-tree Stop request.
      try { process.kill(candidate.pid!, 'SIGTERM'); } catch { /* Already stopped. */ }
      await waitForPidsToExit([candidate.pid!], 1500);
      if (!isPidAlive(candidate.pid)) { candidate.status = 'stopped';candidate.stoppedAt = now(); }
    }));
    // The owned runtime trees are stopped. Storage or media teardown must not
    // retain the native shell indefinitely after a deliberate user Exit.
    const quitDeadline = setTimeout(() => require('electron').app.exit(0), 2500);
    quitDeadline.unref?.();
    await this.persistStateDurably();
    for (const timer of [this.reapTimer, this.activeHealthMonitorTimer, this.tunnelMonitorTimer]) if (timer) clearInterval(timer);
    this.reapTimer = this.activeHealthMonitorTimer = this.tunnelMonitorTimer = null;
    await this.options.persistentPublisherLifecycle?.close();
    // Only the direct child object belongs to this owner. An adopted connector
    // is not swept by profile/name; uncertain external resources remain intact.
    if (this.tunnelProcess?.pid && this.tunnelProcess.exitCode === null && this.tunnelProcess.signalCode === null) {
      this.tunnelProcess.kill('SIGTERM');
      await waitForPidsToExit([this.tunnelProcess.pid], 1500);
    }
    this.mainServer?.close(); this.mainServer?.closeAllConnections?.(); this.mainServer = null;
    this.server.close(); this.server.closeAllConnections?.();
    const app = require('electron').app;
    app.exit(0);
  }

  private async handleOrdinaryQuit(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (this.isStandby || this.options.developmentEntryPath || this.options.customerGuestServiceFactory ||
        this.stateWritesFrozen || process.env.NODE_ENV === 'development' ||
        hasLaunchDeviceIdentity() || readBoolEnv('AGLIT_LOCAL_GUEST') || readBoolEnv('AGLIT_CUSTOMER_VM_ONLY_HOST') ||
        !process.versions.electron || require('electron').app?.isPackaged !== true) {
      jsonResponse(res, 403, { success: false, error: 'ordinary_quit_owner_required' }); return;
    }
    const state = this.ordinaryQuitState();
    if (req.method === 'GET') {
      const id = url.searchParams.get('requestId') || '';
      if (!ordinaryQuitRequestId.test(id) || url.searchParams.getAll('requestId').length !== 1 || [...url.searchParams.keys()].some(k => k !== 'requestId')) {
        jsonResponse(res, 400, { success: false, error: 'invalid_ordinary_quit_request' }); return;
      }
      const attempt = state.attempts.get(id);
      const refused = attempt && !attempt.accepted && (attempt.phase === 'busy' || attempt.phase === 'blocked');
      jsonResponse(res, !attempt ? 404 : refused ? 409 : 200, attempt
        ? { success: !refused, requestId: id, status: attempt.phase, accepted: attempt.accepted }
        : { success: false, requestId: id, error: 'ordinary_quit_not_observed' }); return;
    }
    const body = await readRequestBody(req);
    if (url.search || Object.keys(body).sort().join(',') !== 'expectedActiveGenerationId,expectedGenerationPid,expectedSupervisorPid,requestId' ||
        typeof body.requestId !== 'string' || !ordinaryQuitRequestId.test(body.requestId) ||
        typeof body.expectedActiveGenerationId !== 'string' || !body.expectedActiveGenerationId.trim() ||
        typeof body.expectedGenerationPid !== 'number' || !Number.isSafeInteger(body.expectedGenerationPid) || body.expectedGenerationPid <= 0 ||
        typeof body.expectedSupervisorPid !== 'number' || !Number.isSafeInteger(body.expectedSupervisorPid) || body.expectedSupervisorPid <= 0) {
      jsonResponse(res, 400, { success: false, error: 'invalid_ordinary_quit_request' }); return;
    }
    const request = body as OrdinaryQuitRequest;
    const previous = state.attempts.get(request.requestId);
    if (previous) {
      if (previous.request.expectedActiveGenerationId !== request.expectedActiveGenerationId ||
          previous.request.expectedGenerationPid !== request.expectedGenerationPid ||
          previous.request.expectedSupervisorPid !== request.expectedSupervisorPid) {
        jsonResponse(res, 409, { success: false, requestId: request.requestId, error: 'ordinary_quit_request_binding_mismatch' }); return;
      }
      jsonResponse(res, previous.accepted || previous.phase === 'checking' || previous.phase === 'accepted' ? 202 : 409,
        { success: previous.accepted, accepted: previous.accepted, requestId: request.requestId, status: previous.phase }); return;
    }
    if (state.active || this.isClosing) { jsonResponse(res, 409, { success: false, accepted: false, requestId: request.requestId, error: 'ordinary_quit_busy' }); return; }
    const generation = this.state.generations[request.expectedActiveGenerationId];
    if (!generation || generation.developmentEntryPath || !['ready', 'draining'].includes(generation.status) || generation.pid !== request.expectedGenerationPid || process.pid !== request.expectedSupervisorPid) {
      jsonResponse(res, 409, { success: false, accepted: false, requestId: request.requestId, error: 'ordinary_quit_owner_changed' }); return;
    }
    const attempt: OrdinaryQuitAttempt = { request: { ...request }, phase: 'checking', accepted: false, generation };
    // Acquire synchronously before the first native await. Other lifecycle
    // mutations/recovery cannot reinterpret this explicit user occurrence.
    state.active = attempt; state.attempts.set(request.requestId, attempt);
    while (state.attempts.size > 32) { const first = state.attempts.keys().next().value; if (!first || first === request.requestId) break; state.attempts.delete(first); }
    try {
      attempt.nativeOwner = await this.assertOrdinaryQuitOwner(generation);
      if (this.state.generations[generation.id] !== generation || generation.pid !== request.expectedGenerationPid ||
          !isPidAlive(generation.pid)) throw new Error('ordinary_quit_owner_changed');
      attempt.phase = 'accepted';
      res.once('finish', () => {
        attempt.accepted = true;
        void this.finishOrdinaryQuit(attempt).catch(() => { attempt.phase = 'blocked'; });
      });
      res.once('close', () => { if (!res.writableFinished) { attempt.phase = 'blocked'; state.active = undefined; } });
      jsonResponse(res, 202, { success: true, accepted: true, requestId: request.requestId, status: 'accepted' });
    } catch {
      attempt.phase = 'busy'; state.active = undefined;
      jsonResponse(res, 409, { success: false, accepted: false, requestId: request.requestId, error: 'ordinary_quit_busy' });
    }
  }

  /**
   * CLI update restart of a customer guest. The updater replaces the installed
   * executable only once no process runs from it, and this supervisor is the
   * same executable as its generation; restarting the generation here (the
   * ordinary reaction to an exited child) kept the update waiting forever.
   * The selected generation announces its own update exit and the supervisor
   * then retires with it. Nothing is signalled or killed on this request: an
   * unsignaled quit of a supervised guest stays vetoed in the generation.
   */
  private async handleUpdateRetirement(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (this.isStandby || this.options.developmentEntryPath || !this.options.customerGuestServiceFactory ||
        this.stateWritesFrozen || hasLaunchDeviceIdentity() || !process.versions.electron) {
      jsonResponse(res, 403, { success: false, error: 'update_retirement_owner_required' }); return;
    }
    let body: Record<string, unknown>;
    try { body = await readRequestBody(req); }
    catch { jsonResponse(res, 400, { success: false, error: 'invalid_update_retirement_request' }); return; }
    if (url.search || Object.keys(body).sort().join(',') !== 'generationId,generationPid' ||
        typeof body.generationId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(body.generationId) ||
        typeof body.generationPid !== 'number' || !Number.isSafeInteger(body.generationPid) || body.generationPid <= 0) {
      jsonResponse(res, 400, { success: false, error: 'invalid_update_retirement_request' }); return;
    }
    const reserved = updateRetirements.get(this);
    if (reserved) {
      const same = reserved.generationId === body.generationId && reserved.pid === body.generationPid;
      jsonResponse(res, same ? 202 : 409, same ? { success: true, accepted: true }
        : { success: false, accepted: false, error: 'update_retirement_busy' }); return;
    }
    const generation = this.getActiveGeneration();
    if (this.isClosing || this.ordinaryQuitReserved() || controllerAdoptions.has(this) ||
        this.promotionInFlightGenerationId || this.activeRecoveryPromise ||
        !generation || generation.id !== body.generationId || generation.pid !== body.generationPid ||
        !isPidAlive(generation.pid)) {
      jsonResponse(res, 409, { success: false, accepted: false, error: 'update_retirement_owner_changed' }); return;
    }
    const pid = body.generationPid;
    // Reserve shutdown before the child leaves so neither its exit handler nor
    // the health monitor starts a replacement on the executable being updated.
    updateRetirements.set(this, { generationId: generation.id, pid });
    this.isClosing = true;
    console.info(`[DeploySupervisor] Generation ${generation.id} (pid ${pid}) is leaving for a CLI update; supervisor will exit with it`);
    jsonResponse(res, 202, { success: true, accepted: true });
    void this.finishUpdateRetirement(generation.id, pid);
  }

  private async finishUpdateRetirement(generationId: string, pid: number): Promise<void> {
    await waitForPidsToExit([pid], UPDATE_RETIREMENT_GENERATION_EXIT_TIMEOUT_MS);
    if (isPidAlive(pid)) {
      // The generation stayed. Keep supervising it; the updater stages the
      // update for the next clean start instead.
      updateRetirements.delete(this);
      this.isClosing = false;
      console.warn(`[DeploySupervisor] Update retirement cancelled; generation ${generationId} (pid ${pid}) is still running and supervision resumed`);
      return;
    }
    console.info(`[DeploySupervisor] Generation ${generationId} left for the CLI update; supervisor exiting so the updater can replace the runtime`);
    const app = require('electron').app;
    // Storage or media teardown must not hold the installed executable open
    // past the updater's wait.
    const exitDeadline = setTimeout(() => app.exit(0), UPDATE_RETIREMENT_SUPERVISOR_EXIT_TIMEOUT_MS);
    exitDeadline.unref?.();
    try { await this.persistStateDurably(); } catch { /* The next start re-reads native process state. */ }
    // Windows Electron helpers share the installed executable's image; join the
    // exit handler's reap so none outlives this supervisor into the update.
    try { await reapRetiredGenerationElectronHelpers(generationId); } catch { /* The updater re-checks the executable. */ }
    try { await this.close(); }
    catch (error) { console.warn('[DeploySupervisor] Update retirement cleanup did not complete; exiting for the update:', error); }
    app.exit(0);
  }

  private async handleControlRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname === `${CONTROL_PREFIX}/ordinary-quit` && (method === 'GET' || method === 'POST')) {
      await this.handleOrdinaryQuit(req, res, url); return;
    }
    if (url.pathname === `${CONTROL_PREFIX}/update-retirement` && method === 'POST') {
      await this.handleUpdateRetirement(req, res, url); return;
    }
    if (
      (this.isStandby || this.isClosing || this.stateWritesFrozen) &&
      !(method === 'GET' && url.pathname === `${CONTROL_PREFIX}/status`)
    ) {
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
      const executionReady = isRuntimeExecutionReady(health);
      jsonResponse(res, executionReady ? 200 : 503, {
        success: executionReady,
        status: executionReady ? 'ok' : 'unavailable',
        server: 'deploy-supervisor-canary',
        generationId,
        activeGenerationId: this.state.activeGenerationId,
        generationHealth: health,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    if (method === 'GET' && url.pathname === `${CONTROL_PREFIX}/inventory`) {
      const roots = await listAglitAppRootPids();
      const tracked = new Set(Object.values(this.state.generations).map(g => g.pid).filter(Boolean));
      const active = this.getActiveGeneration();
      // Retained work owns its generation, not an ended deployment command. Keep
      // the broad operationState below unchanged; only positive native telemetry
      // can distinguish it from a candidate, mutation, recovery or retirement.
      const deploymentActive = (controlMutationCounts.get(this) || 0) > 0 ||
        this.isStandby || this.isClosing || this.stateWritesFrozen || controllerAdoptions.has(this) ||
        this.promotionInFlightGenerationId || this.activeRecoveryPromise || this.reapPromise ||
        this.retiringGenerationIds.size > 0 || !active || active.status !== 'ready' || !isPidAlive(active.pid) ||
        Object.values(this.state.generations).some(g =>
          !['ready','draining','stopped','failed'].includes(g.status) ||
          g.id !== active.id && (g.status === 'ready' ||
            g.status === 'draining' && !isPidAlive(g.pid) ||
            ['stopped','failed'].includes(g.status) && (isPidAlive(g.pid) || g.retirementPending === true)));
      jsonResponse(res, 200, {
        deviceId: (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim(),
        observedAt: now(), supervisorPid: process.pid, activeGenerationId: this.state.activeGenerationId,
        deploymentOperationState: deploymentActive ? 'active' : 'idle',
        operationState: (controlMutationCounts.get(this) || 0) > 0 || this.isClosing ||
          this.promotionInFlightGenerationId || this.activeRecoveryPromise || this.reapPromise ||
          this.retiringGenerationIds.size > 0 || Object.values(this.state.generations).some(g => g.status === 'starting' || g.status === 'draining')
          ? 'active' : 'idle',
        liveRuntimeCount: this.liveRuntimeGenerationCount(),
        untrackedRuntimeCount: roots.filter(pid => !tracked.has(pid) && pid !== process.pid && pid !== this.options.persistentPublisherLifecycle?.getStatus()?.pid).length,
        generations: Object.values(this.state.generations).map(g => ({
          ...(g.initialSetup ? { initialSetup: g.initialSetup } : {}),
          id: g.id, pid: isPidAlive(g.pid) ? g.pid : null, live: isPidAlive(g.pid), status: g.status,
          gitCommit: readGenerationBuildInfo(g)?.gitCommit || null,
          rollbackAvailable: !this.promotionInFlightGenerationId && !this.activeRecoveryPromise &&
            !this.reapPromise && this.isGenerationEligibleForLiveRollback(g),
        })),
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
            runtimeReleaseVersion: runtimeReleasePublicKey ? 1 : 0,
            twoRuntimeGenerationLimitVersion: 1,
            preservesUnpromotedCandidates: true,
            protectsInFlightPromotionFromReaping: true,
            durablePromotionState: true,
            boundedGenerationHandoff: true,
            standbyPreflight: true,
            mcpCanaryVerifyTimeoutMs: MCP_CANARY_VERIFY_TIMEOUT_MS,
            pinnedMcpSdkConfigVersion: 1,
            stableSdkHttpPublicationVersion: 2,
            retiredGenerationProfileRetentionVersion: 1,
            verifiedGenerationRetirementVersion: 1,
            nativeControlPreparationVersion: 1,
            // Version 2 includes native Windows archive staging outside Electron's ASAR layer.
            activeWorkCutoverContinuityVersion: 2,
            immutableBundleRecoveryVersion: 2,
            preparedCandidateLifecycleVersion: 1,
            servingDeploymentCompletionVersion: 1,
            pipelineRollbackVersion: 1,
            runtimeInventoryVersion: 2,
            controllerServiceAdoptionVersion: 1,
            warmUpdaterPolicyVersion: 1,
            ordinaryQuitVersion: 1,
            preservesPublisherOnPromotion: true,
          },
          process: {
            pid: process.pid,
            appPath: defaultAppPath(),
            buildInfo: getSupervisorBuildIdentity(),
            updaterPolicy: currentRuntimeUpdaterPolicy(),
            standby: this.isStandby,
          },
          cloudflareTunnel: this.getCloudflareTunnelState(),
          persistentPublisher: this.options.persistentPublisherLifecycle?.getStatus() ?? null,
        },
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/recover-active`) {
      const recovered = await this.recoverActiveRuntime();
      jsonResponse(res, recovered ? 200 : 503, {
        success: recovered,
        status: recovered ? 'ok' : 'unavailable',
        supervisor: {
          ...clonePublicState(this.state),
          cloudflareTunnel: this.getCloudflareTunnelState(),
        },
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/publisher/orchestrate`) {
      const body = parsePersistentPublisherOrchestrationRequest(await readRequestBody(req));
      if (!this.options.persistentPublisherLifecycle?.orchestrate || !body) {
        jsonResponse(res, 400, {
          success: false,
          error: 'Invalid publisher orchestration',
        });
        return;
      }
      const requestedDeviceId = String(body.deviceId).trim();
      const managedDeviceId = (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim();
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
      const orchestration = {
        employeeId: String(body.employeeId).trim(),
        deviceId: requestedDeviceId,
        streamId: String(body.streamId).trim(),
        streamType: body.streamType as 'desktop' | 'app' | 'browser',
        sessionId: String(body.sessionId).trim(),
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
          ? {
              publicApiBaseUrl: body.publicApiBaseUrl.trim().replace(/\/+$/, ''),
            }
          : {}),
      };
      void this.options.persistentPublisherLifecycle.orchestrate(orchestration).then(async () => {
        // Save only a genuinely authorized source that actually published. The worker-
        // authenticated request/SDK boundary remains the grant; saved IDs are not one.
        const scope = this.options.persistentPublisherLifecycle?.getVerifiedSourceScope?.();
        if (scope) await this.storageManager.put('deploy', 'publisher-source-scope', { version: 1, scope });
      }).catch(error => {
        console.warn('[DeploySupervisor] Persistent publisher orchestration failed:', error);
      });
      jsonResponse(res, 202, {
        success: true,
        accepted: true,
        persistentPublisher: this.options.persistentPublisherLifecycle.getStatus(),
      });
      return;
    }
    if (
      method === 'POST' &&
      [`${CONTROL_PREFIX}/prepare`, `${CONTROL_PREFIX}/promote`].includes(url.pathname)
    ) {
      const body = await readRequestBody(req);
      const prepareOnly = url.pathname === `${CONTROL_PREFIX}/prepare`;
      if (
        Object.keys(body).some(key => !['appPath', 'generationId', 'phase', 'completion', 'runtimeReleasePath', 'runtimeArchivePath', 'expectedActiveGenerationId', 'publicUpdate', 'idleOnly', 'updaterPolicy'].includes(key)) ||
        (body.updaterPolicy !== undefined && (!isRuntimeUpdaterPolicy(body.updaterPolicy) || typeof body.generationId !== 'string' || body.expectedActiveGenerationId === undefined)) ||
        (body.idleOnly !== undefined && (typeof body.idleOnly !== 'boolean' || !body.publicUpdate)) ||
        (body.publicUpdate !== undefined && (!body.publicUpdate || typeof body.publicUpdate !== 'object' || Array.isArray(body.publicUpdate) || prepareOnly || body.appPath !== undefined || body.runtimeReleasePath !== undefined || body.runtimeArchivePath !== undefined || body.phase !== undefined || typeof body.expectedActiveGenerationId !== 'string' || typeof body.generationId !== 'string' || !/^public-update-[a-f0-9]{32}$/.test(body.generationId))) ||
        (body.expectedActiveGenerationId !== undefined && body.expectedActiveGenerationId !== null &&
          (typeof body.expectedActiveGenerationId !== 'string' || !body.expectedActiveGenerationId)) ||
        (body.runtimeArchivePath !== undefined &&
          (typeof body.runtimeArchivePath !== 'string' || !path.isAbsolute(body.runtimeArchivePath) ||
            !body.runtimeArchivePath.endsWith('.runtime.gz') || !runtimeReleasePublicKey || body.runtimeReleasePath !== undefined || body.phase !== undefined)) ||
        (body.completion !== undefined &&
          (prepareOnly || (body.completion !== 'cleanup' && body.completion !== 'serving'))) ||
        (body.phase !== undefined && (prepareOnly || body.phase !== 'activate')) ||
        (body.runtimeReleasePath !== undefined &&
          (typeof body.runtimeReleasePath !== 'string' || !path.isAbsolute(body.runtimeReleasePath) || !runtimeReleasePublicKey)) ||
        (body.appPath !== undefined &&
          (typeof body.appPath !== 'string' || !body.appPath.trim())) ||
        (body.generationId !== undefined &&
          (typeof body.generationId !== 'string' || !body.generationId.trim())) ||
        ((prepareOnly || body.phase !== undefined) && !body.generationId) ||
        (prepareOnly && !body.appPath)
      ) {
        jsonResponse(res, 400, {
          success: false,
          error: 'invalid_generation_lifecycle_request',
        });
        return;
      }
      let runtimeReleasePath = typeof body.runtimeReleasePath === 'string' ? path.resolve(body.runtimeReleasePath) : undefined;
      if (body.expectedActiveGenerationId !== undefined && this.state.activeGenerationId !== body.expectedActiveGenerationId) {
        jsonResponse(res, 409, { success: false, error: 'runtime_owner_changed' });
        return;
      }
      if (this.getActiveGeneration()?.initialSetup?.state === 'pending') {
        jsonResponse(res, 409, { success: false, error: 'initial_desktop_setup_pending' });
        return;
      }
      let publicBuild:PublicDesktopBuild|undefined;
      try {
      if(body.publicUpdate){
        const admissionBusy = () => this.liveRuntimeGenerationCount() >= 2 ||
          this.isClosing || this.isStandby || this.stateWritesFrozen || this.ordinaryQuitReserved() ||
          Boolean(this.promotionInFlightGenerationId || this.activeRecoveryPromise || this.reapPromise) ||
          this.retiringGenerationIds.size > 0 || generationSpawnsInFlight.has(this) || controllerAdoptions.has(this) ||
          (controlMutationCounts.get(this) || 0) > 1;
        // This retryable refusal is only valid before this request owns staged
        // bytes or a candidate. Never reap or interrupt a serving slot to admit it.
        if(admissionBusy()){jsonResponse(res,409,{success:false,error:'automatic_update_busy'});return;}
        // Active chats do not delay update admission.
        try{
          // Admission counts conversation owners only. Existing promotion and
          // retirement continue protecting persistent native I/O independently.
          if(admissionBusy()){jsonResponse(res,409,{success:false,error:'automatic_update_busy'});return;}
          const stagingOwner=String(body.generationId);this.promotionInFlightGenerationId=stagingOwner;
          try{publicBuild=await preparePublicDesktopActivation(body.publicUpdate as any,PathManager.getUserDataPath());}
          finally{if(this.promotionInFlightGenerationId===stagingOwner)this.promotionInFlightGenerationId=null;}

        }catch(error){jsonResponse(res,409,{success:false,error:'public_update_unverified',message:error instanceof Error?error.message:'Public update admission failed'});return;}
      }
      const activatePrepared = body.phase === 'activate';
      const completion: DeploymentCompletion = body.completion === 'serving' ? 'serving' : 'cleanup';
      const retryGeneration =
        typeof body.generationId === 'string'
          ? this.state.generations[body.generationId.trim()]
          : undefined;
      if (retryGeneration && body.updaterPolicy !== undefined &&
          !sameRuntimeUpdaterPolicy(retryGeneration.updaterPolicy, body.updaterPolicy as RuntimeUpdaterPolicy)) {
        jsonResponse(res, 409, { success: false, error: 'runtime_generation_policy_binding_mismatch' });
        return;
      }
      if(retryGeneration && publicBuild && (retryGeneration.publicUpdateBuild?.sourceCommit!==publicBuild.sourceCommit || retryGeneration.publicUpdateBuild.version!==publicBuild.version || retryGeneration.publicUpdateBuild.fingerprint!==publicBuild.fingerprint || retryGeneration.publicUpdateBuild.archiveSha256!==publicBuild.archiveSha256)){
        jsonResponse(res,409,{success:false,error:'public_update_generation_binding_mismatch'});return;
      }
      if (retryGeneration && body.runtimeArchivePath !== undefined) {
        jsonResponse(res, 409, { success: false, error: 'runtime_generation_already_exists' }); return;
      }
      if (retryGeneration && runtimeReleasePath && retryGeneration.runtimeReleasePath !== runtimeReleasePath) {
        jsonResponse(res, 409, { success: false, error: 'runtime_generation_binding_mismatch' });
        return;
      }
      if (!prepareOnly && retryGeneration && this.state.activeGenerationId === retryGeneration.id) {
        if (this.promotionInFlightGenerationId) {
          jsonResponse(res, 409, {
            success: false,
            error: 'generation_promotion_in_progress',
          });
          return;
        }
        // Retry the exact active generation after an ambiguous response or failed drain/deletion.
        // Its staged path may have been consumed; do not spawn or mutate the app again.
        this.promotionInFlightGenerationId = retryGeneration.id;
        try {
          if (!retryGeneration.deployCleanup) {
            // A preserved legacy active runtime has no receipt. Record all prior
            // owners before verifying cleanup; never respawn the active ID.
            const retired = Object.values(this.state.generations).filter(
              generation =>
                generation.id !== retryGeneration.id &&
                ['draining', 'stopped', 'failed'].includes(generation.status)
            );
            retryGeneration.deployCleanup = {
              status: 'pending',
              generationIds: retired.map(generation => generation.id),
              verifiedGenerationIds: retired
                .filter(generation => generation.retirementVerifiedAt)
                .map(generation => generation.id),
            };
            for (const generation of retired) {
              if (!generation.retirementVerifiedAt) generation.retirementPending = true;
            }
            await this.persistStateDurably();
          }
          await this.completeDeploymentRequest(retryGeneration, completion);
          jsonResponse(res, 200, {
            success: true,
            requestedGenerationId: retryGeneration.id,
            activeGenerationId: this.state.activeGenerationId,
            activeGeneration: retryGeneration,
            generation: retryGeneration,
            deployCleanup: retryGeneration.deployCleanup,
            completion,
            deployServing: retryGeneration.deployServing,
          });
        } catch (error) {
          jsonResponse(res, 409, {
            success: false,
            error: completion === 'serving' ? 'generation_serving_unverified' : 'generation_cleanup_incomplete',
            requestedGenerationId: retryGeneration.id,
            activeGenerationId: this.state.activeGenerationId,
            deployCleanup: retryGeneration.deployCleanup,
            message: error instanceof Error ? error.message : String(error),
          });
        } finally {
          this.promotionInFlightGenerationId = null;
        }
        return;
      }
      const preparedGeneration = activatePrepared
        ? this.state.generations[String(body.generationId).trim()]
        : undefined;
      if (
        activatePrepared &&
        (!preparedGeneration?.preparedAt ||
          preparedGeneration.promotedAt ||
          preparedGeneration.status !== 'ready' ||
          (body.appPath &&
            path.resolve(String(body.appPath)) !== path.resolve(preparedGeneration.appPath)))
      ) {
        jsonResponse(res, 409, {
          success: false,
          error: 'generation_not_prepared',
        });
        return;
      }
      const activeForPreparation = this.getActiveGeneration();
      if (
        prepareOnly &&
        (!activeForPreparation || !this.isGenerationRoutable(activeForPreparation))
      ) {
        jsonResponse(res, 409, {
          success: false,
          error: 'prepare_requires_active_generation',
        });
        return;
      }
      const appPath =
        publicBuild?.appPath ?? preparedGeneration?.appPath ??
        (typeof body.appPath === 'string' && body.appPath.trim()
          ? body.appPath.trim()
          : this.appPath);
      const generationId =
        typeof body.generationId === 'string' && body.generationId.trim()
          ? body.generationId.trim()
          : `gen-${Date.now().toString(36)}`;
      if (body.runtimeArchivePath !== undefined) {
        try {
          const staged = await stageRuntimeRelease({ profileRoot: PathManager.getUserDataPath(), archive: String(body.runtimeArchivePath),
            directory: path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-releases'),
            publicKey: runtimeReleasePublicKey, baseline: readBuildInfoForAppPath(appPath),
            nativeRoot: resolveRuntimeRootForAppPath(appPath) });
          runtimeReleasePath = staged.root;
        } catch (error) {
          jsonResponse(res, 409, { success: false, error: 'runtime_release_unverified',
            message: error instanceof Error ? error.message : String(error) });
          return;
        }
      }
      if (prepareOnly && this.state.generations[generationId]) {
        jsonResponse(res, 409, {
          success: false,
          error: 'generation_already_exists',
        });
        return;
      }
      if (runtimeReleasePath) {
        try { readProductionRuntime(appPath, runtimeReleasePath); }
        catch (error) {
          jsonResponse(res, 409, { success: false, error: 'runtime_release_unverified',
            message: error instanceof Error ? error.message : String(error) });
          return;
        }
      }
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
      if (body.expectedActiveGenerationId !== undefined && this.state.activeGenerationId !== body.expectedActiveGenerationId) {
        jsonResponse(res, 409, { success: false, error: 'runtime_owner_changed' });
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
      // Recheck the operation owner and exact original active generation.
      if(this.promotionInFlightGenerationId || body.expectedActiveGenerationId!==undefined && this.state.activeGenerationId!==body.expectedActiveGenerationId){jsonResponse(res,409,{success:false,error:'runtime_owner_changed'});return;}
      this.promotionInFlightGenerationId = generationId;
      let generation: RuntimeGeneration | null = null;
      let preparedApp: PreparedGenerationApp | null = null;
      let persistentPublisherSuspended = false;
      let cleanupStarted = false;
      // Keep diagnostics available even when spawnGeneration rejects before returning a
      // generation or writing its log header. Only fixed stage/error codes reach stderr.
      let promotionStage = 'prepare-app';
      const previousActiveRecoverySuppressionUntil = this.suppressActiveHealthRecoveryUntil;
      this.suppressActiveHealthRecoveryUntil = Math.max(
        this.suppressActiveHealthRecoveryUntil,
        now() + PROMOTION_ACTIVE_RECOVERY_SUPPRESSION_MS
      );
      try {
        let promotionOutcome: PromotionOutcome | null = null;
        if (activatePrepared && preparedGeneration) {
          generation = preparedGeneration;
          promotionStage = 'candidate-readiness';
          await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
          promotionStage = 'candidate-verification-and-routing';
          promotionOutcome = await this.promoteGenerationWithRollback(generation.id);
          if (promotionOutcome.activeGenerationId !== generation.id) {
            throw new Error(`Prepared generation ${generation.id} was not activated`);
          }
          const publisherRelease = resolvePersistentPublisherRelease(
            generation.appPath,
            generation.developmentEntryPath
          );
          if (publisherRelease && this.options.persistentPublisherLifecycle) {
            promotionStage = 'publisher-reconcile';
            await this.options.persistentPublisherLifecycle.reconcile(publisherRelease);
          }
          cleanupStarted = true;
          promotionStage = 'deployment-completion';
          await this.completeDeploymentRequest(generation, completion);
          jsonResponse(res, 200, {
            success: true,
            requestedGenerationId: promotionOutcome.requestedGenerationId,
            activeGenerationId: promotionOutcome.activeGenerationId,
            activeGeneration: promotionOutcome.activeGeneration,
            generation: promotionOutcome.requestedGeneration,
            deployCleanup: generation.deployCleanup,
            completion,
            deployServing: generation.deployServing,
          });
          return;
        }
        const previousActive = this.getActiveGeneration();
        // Verify the requested immutable Mac bundle even before the first
        // active selection. The old canonical app is not a candidate for new
        // bytes, and a canonical restart would require a third runtime slot.
        const preserveCanonicalApp =
          prepareOnly ||
          (!this.options.developmentEntryPath && shouldInstallManagedAppViaCanonicalPath(this.appPath, this.appPath)) ||
          Boolean(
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
          !runtimeReleasePath && !preserveCanonicalApp &&
          (requiresCanonicalMacApp ||
            shouldInstallManagedAppViaCanonicalPath(appPath, this.appPath));
        preparedApp = runtimeReleasePath
          ? { appPath, commit: async () => {}, rollback: async () => {} }
          : useCanonicalReplacement
          ? await this.prepareCanonicalAppReplacement(appPath, generationId, publicBuild)
          : await this.prepareGenerationAppPath(appPath, generationId, {
              preserveCanonicalApp,
              publicBuild,
            });
        const preparedGenerationApp = preparedApp;
        const shouldActivateCanonicalAfterCommit =
          !runtimeReleasePath && !preserveCanonicalApp &&
          (useCanonicalReplacement ||
            path.resolve(preparedGenerationApp.appPath) !== path.resolve(this.appPath)) &&
          shouldInstallManagedAppViaCanonicalPath(this.appPath, this.appPath);
        if (preserveCanonicalApp) {
          // A live process must never share a bundle path that a later deployment mutates. macOS
          // evaluates the responsible process when a ScreenCaptureKit/input helper starts; replacing
          // /Applications/Aglit AI.app beneath retained generations invalidates that relationship and
          // causes random post-deploy stream/input failures. Bundle-id/team-id TCC grants remain valid
          // from the signed immutable generation copy, so validate and activate that path directly.
          promotionStage = 'candidate-spawn';
          generation = await this.spawnGeneration({
            id: generationId,
            appPath: preparedGenerationApp.appPath,
            ...(process.platform==='win32'&&publicBuild?{publicWindowsWorkerBuild:publicBuild}:{}),
            ...(body.updaterPolicy ? { updaterPolicy: body.updaterPolicy as RuntimeUpdaterPolicy } : {}),
            ...(publicBuild ? {publicUpdateBuild:{sourceCommit:publicBuild.sourceCommit,version:publicBuild.version,fingerprint:publicBuild.fingerprint,archiveSha256:publicBuild.archiveSha256}}:{}),
            runtimeReleasePath,
          });
          promotionStage = 'candidate-readiness';
          await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
          if (prepareOnly) {
            generation.preparedAt = now();
            this.persistState();
            preparedApp = null;
            jsonResponse(res, 200, {
              success: true,
              prepared: true,
              requestedGenerationId: generation.id,
              activeGenerationId: this.state.activeGenerationId,
              generation,
            });
            return;
          }
          promotionStage = 'candidate-verification-and-routing';
          promotionOutcome = await this.promoteGenerationWithRollback(generation.id);
          preparedApp = null;
        } else {
          promotionStage = 'candidate-spawn';
          generation = await this.spawnGeneration({
            id: generationId,
            appPath: preparedGenerationApp.appPath,
            ...(process.platform==='win32'&&publicBuild?{publicWindowsWorkerBuild:publicBuild}:{}),
            ...(body.updaterPolicy ? { updaterPolicy: body.updaterPolicy as RuntimeUpdaterPolicy } : {}),
            ...(publicBuild ? {publicUpdateBuild:{sourceCommit:publicBuild.sourceCommit,version:publicBuild.version,fingerprint:publicBuild.fingerprint,archiveSha256:publicBuild.archiveSha256}}:{}),
            runtimeReleasePath,
          });
          promotionStage = 'candidate-readiness';
          await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
        }
        if (shouldActivateCanonicalAfterCommit && !preserveCanonicalApp) {
          promotionStage = 'canonical-candidate-routing';
          await this.verifyCandidateGenerationRouting(generation.id, CANDIDATE_VERIFY_TIMEOUT_MS);
          promotionStage = 'canonical-candidate-canary';
          await this.verifyPublicCandidateCanary(generation.id, PUBLIC_CANARY_VERIFY_TIMEOUT_MS);
          promotionStage = 'app-commit';
          await preparedGenerationApp.commit();
          const canonicalGenerationId = `${generationId}-canonical`;
          promotionStage = 'canonical-spawn';
          const canonicalGeneration = await this.spawnGeneration({
            id: canonicalGenerationId,
            appPath: this.appPath,
            ...(body.updaterPolicy ? { updaterPolicy: body.updaterPolicy as RuntimeUpdaterPolicy } : {}),
          });
          promotionStage = 'canonical-readiness';
          await this.waitForGenerationReady(canonicalGeneration.id, PROMOTE_TIMEOUT_MS);
          promotionStage = 'canonical-verification-and-routing';
          promotionOutcome = await this.promoteGenerationWithRollback(canonicalGeneration.id);
          preparedApp = null;
          const candidateChild = this.children.get(generation.id);
          promotionStage = 'canonical-candidate-retirement';
          await terminateCloudflaredDescendants(candidateChild?.pid || generation.pid);
          await terminateProcessTree(candidateChild?.pid || generation.pid);
          this.children.delete(generation.id);
          generation.status = 'stopped';
          generation.stoppedAt = now();
          generation.lastError = 'replaced by canonical app generation after validated deploy';
          this.persistState();
          generation = canonicalGeneration;
        } else if (!preserveCanonicalApp && !shouldActivateCanonicalAfterCommit) {
          promotionStage = 'candidate-verification-and-routing';
          promotionOutcome = await this.promoteGenerationWithRollback(generation.id);
          promotionStage = 'app-commit';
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
        const publisherRelease = resolvePersistentPublisherRelease(
          generation.appPath,
          generation.developmentEntryPath
        );
        if (publisherRelease && this.options.persistentPublisherLifecycle) {
          // The publisher is supervisor-owned and intentionally survives runtime generations.
          // reconcile() records the newest release for crash recovery without recycling a live
          // Cloudflare source or interrupting its input channels during ordinary deployment.
          promotionStage = 'publisher-reconcile';
          await this.options.persistentPublisherLifecycle.reconcile(publisherRelease);
          persistentPublisherSuspended = false;
        } else if (persistentPublisherSuspended) {
          promotionStage = 'publisher-resume';
          await this.options.persistentPublisherLifecycle?.resume?.();
          persistentPublisherSuspended = false;
        }
        cleanupStarted = true;
        promotionStage = 'deployment-completion';
        await this.completeDeploymentRequest(generation, completion);
        jsonResponse(res, 200, {
          success: true,
          requestedGenerationId: promotionOutcome.requestedGenerationId,
          activeGenerationId: promotionOutcome.activeGenerationId,
          activeGeneration: promotionOutcome.activeGeneration,
          generation: promotionOutcome.requestedGeneration,
          deployCleanup: generation.deployCleanup,
          completion,
          deployServing: generation.deployServing,
        });
      } catch (error) {
        const errorCode = (error as { code?: unknown } | null)?.code;
        const diagnosticCode = typeof errorCode === 'string' && [
          'ENOENT', 'ENOSPC', 'EACCES', 'EPERM', 'EEXIST', 'EMFILE', 'ENFILE',
          'EAGAIN', 'ENOMEM', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET',
          'runtime_generation_capacity',
        ].includes(errorCode) ? errorCode : 'unclassified';
        console.error('[DeploySupervisor] Promotion failed', JSON.stringify({
          stage: promotionStage,
          code: diagnosticCode,
          generationRecorded: generation !== null,
          cleanupStarted,
        }));
        if (cleanupStarted) {
          // Promotion and its health checks succeeded. A drain/deletion failure is a failed
          // deployment, not a failed runtime: keep serving new work and preserve live old work.
          jsonResponse(res, 409, {
            success: false,
            error: completion === 'serving' ? 'generation_serving_unverified' : 'generation_cleanup_incomplete',
            requestedGenerationId: generation?.id,
            activeGenerationId: this.state.activeGenerationId,
            deployCleanup: generation?.deployCleanup,
            message: error instanceof Error ? error.message : String(error),
          });
          return;
        }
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
        const capacityBlocked = (error as { code?: string })?.code === 'runtime_generation_capacity';
        jsonResponse(res, capacityBlocked ? 409 : 500, {
          success: false,
          error: capacityBlocked ? 'runtime_generation_capacity' : 'Generation promotion failed; active generation was preserved',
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
      } finally {
        if (publicBuild) await discardPublicDesktopActivation(publicBuild);
      }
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
        jsonResponse(res, 200, {
          success: true,
          generation: this.state.generations[generationId],
        });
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
        jsonResponse(res, 400, {
          success: false,
          error: 'Invalid WebRTC peer state report',
        });
      }
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/rollback`) {
      const body = await readRequestBody(req);
      if (Object.keys(body).some(key => !['generationId','expectedActiveGenerationId','force'].includes(key)) ||
          typeof body.generationId !== 'string' || !body.generationId.trim() ||
          typeof body.expectedActiveGenerationId !== 'string' || !body.expectedActiveGenerationId.trim() ||
          body.force !== undefined && typeof body.force !== 'boolean') {
        jsonResponse(res, 400, { success:false, error:'invalid_rollback_input' }); return;
      }
      if (this.promotionInFlightGenerationId || this.activeRecoveryPromise || this.reapPromise ||
          this.state.activeGenerationId !== body.expectedActiveGenerationId || body.generationId === this.state.activeGenerationId) {
        jsonResponse(res, 409, { success:false, error:'stale_or_busy_generation' }); return;
      }
      const generation = this.state.generations[body.generationId];
      const displaced = this.getActiveGeneration();
      if (!generation) {
        jsonResponse(res, 409, { success:false, error:'rollback_generation_unavailable' }); return;
      }
      // Cold old code requires a fresh deploy; immediate live handoffs retain
      // their existing health, capture and routing verification below.
      if (!isPidAlive(generation.pid)) {
        jsonResponse(res, 409, { success:false, error:'fresh_deploy_required' }); return;
      }
      if (!this.isGenerationEligibleForLiveRollback(generation)) {
        jsonResponse(res, 409, { success:false, error:'rollback_generation_unavailable' }); return;
      }
      this.promotionInFlightGenerationId = generation.id;
      try {
        const health = await this.checkGenerationHealth(generation);
        if (!health.ok || this.state.activeGenerationId !== body.expectedActiveGenerationId ||
            !this.isGenerationEligibleForLiveRollback(generation)) {
          jsonResponse(res, 409, { success:false, error:'rollback_health_or_revision_changed' }); return;
        }
        await this.verifyDesktopCaptureReadyBeforePromotion(generation.id, this.state.activeGenerationId);
        await this.promoteGeneration(generation.id);
        await this.verifyActiveGenerationRouting(generation.id, ROUTED_VERIFY_TIMEOUT_MS);
        await this.verifyDesktopCaptureReadyAfterPromotion(generation.id);
        if (body.force === true && displaced && displaced.id !== generation.id) {
          // Exact root only, after the replacement is verified. Never force-reap other generations.
          this.clearRoutingPinsForGeneration(displaced.id);
          if (this.state.activeGenerationId !== generation.id || this.state.generations[displaced.id] !== displaced) throw new Error('rollback_ownership_changed');
          const protectedPids = new Set<number>([process.pid, generation.pid!]);
          const publisherPid = this.options.persistentPublisherLifecycle?.getStatus()?.pid;
          if (publisherPid) for (const pid of await listProcessTreePids(publisherPid)) protectedPids.add(pid);
          const owned = (await listProcessTreePids(displaced.pid!)).filter(pid => !protectedPids.has(pid)).reverse();
          for (const pid of owned) { try { process.kill(pid, 'SIGTERM'); } catch {} }
          await waitForPidsToExit(owned, 1500);
          for (const pid of owned.filter(isPidAlive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
          await waitForPidsToExit(owned, 1500);
          const exited = owned.every(pid => !isPidAlive(pid));
          if (!exited) throw new Error('displaced_runtime_exit_unverified');
          if (!displaced.developmentEntryPath) await reapRetiredGenerationElectronHelpers(displaced.id);
          await this.verifyAndDeleteRetiredGeneration(displaced);
          this.children.delete(displaced.id);
          displaced.status = 'stopped'; displaced.stoppedAt = now();
          displaced.retirementPending = false; displaced.retirementVerifiedAt = now();
        }
        await this.persistStateDurably();
        jsonResponse(res, 200, { success:true, activeGenerationId:generation.id,
          displacedGenerationId:displaced?.id, forced:body.force === true,
          displacedRuntimeStopped:!isPidAlive(displaced?.pid), liveRuntimeCount:this.liveRuntimeGenerationCount() });
      } catch (error) {
        // A failed replacement check must preserve a still-healthy serving owner.
        if (this.state.activeGenerationId === generation.id && displaced && isPidAlive(displaced.pid)) {
          const health = await this.checkGenerationHealth(displaced, {recoveryMode:'none'});
          if (health.ok) await this.promoteGeneration(displaced.id);
        } else if (this.state.activeGenerationId !== generation.id && generation.status === 'starting') {
          this.failGeneration(generation.id,error);
        }
        throw error;
      } finally { this.promotionInFlightGenerationId = null; }
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/reap`) {
      const body = await readRequestBody(req);
      await this.reapDrainedGenerations(body.force === true);
      jsonResponse(res, 200, {
        success: true,
        supervisor: clonePublicState(this.state),
      });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/restart-supervisor`) {
      const body = await readRequestBody(req);
      if (Object.keys(body).length !== 0) {
        jsonResponse(res, 400, { success: false, error: 'invalid_controller_adoption_request' });
        return;
      }
      try {
        await this.handoffPackagedController();
      } catch {
        jsonResponse(res, 409, { success: false, error: 'controller_adoption_deferred' });
        return;
      }
      jsonResponse(res, 200, {
        success: true,
        supervisor: clonePublicState(this.state),
      });
      return;
    }
    jsonResponse(res, 404, {
      success: false,
      error: 'Unknown supervisor control route',
    });
  }

  /**
   * Requests bound for a generation's local API follow the local rules here, because the
   * proxy replaces their Host. Remote access traffic keeps its own public hosts and its own
   * authentication in the generation. The generation also checks every local route.
   */
  private getLocalRefusal(
    req: http.IncomingMessage,
    pathname: string
  ): { status: 401 | 403; reason: string } | null {
    const needsCredential = requiresLocalSdkAuthorization(pathname);
    if (!needsCredential && req.socket.localPort !== this.options.stableMainPort) return null;
    const reason = getLocalRequestRefusal(req, pathname);
    if (reason) return { status: 403, reason };
    if (!needsCredential || isBrowserOauthRequest(req.method, pathname)) return null;
    const authorized = pathname.toLowerCase().startsWith(CONTROL_PREFIX)
      ? hasValidLocalSdkHttpAuthorization(req.headers)
      : hasLocalApiCredential(req.headers);
    return authorized ? null : { status: 401, reason: 'credential_required' };
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (this.forwardingController) return this.forwardingController.handleRequest(req, res);
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const refusal = this.getLocalRefusal(req, url.pathname);
    if (refusal) {
      logLocalRequestRefusal('supervisor', req, url.pathname, refusal.reason);
      jsonResponse(res, refusal.status, {
        error: refusal.status === 401 ? 'local_sdk_unauthorized' : refusal.reason,
      });
      return;
    }
    if (this.isStandby && url.pathname !== `${CONTROL_PREFIX}/status`) {
      jsonResponse(res, 409, {
        success: false,
        error: 'standby_supervisor_is_read_only',
      });
      return;
    }
    if (this.ordinaryQuitReserved() && url.pathname.startsWith(CONTROL_PREFIX) &&
        url.pathname !== `${CONTROL_PREFIX}/ordinary-quit` && req.method !== 'GET' && req.method !== 'HEAD') {
      jsonResponse(res, 409, { success: false, error: 'ordinary_quit_in_progress' });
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
      const setupPending = active?.initialSetup?.state === 'pending';
      const runtimeHealthy = !setupPending &&
        isRemoteAccessHealthAvailable(generationHealth) &&
        isRuntimeExecutionReady(generationHealth);
      // This is the stable controller/origin health endpoint, not a strict candidate probe.
      // A live active generation can briefly miss localhost health deadlines while a bundle is
      // copied, signed, indexed, or while provider work is consuming the VM. Request routing
      // already keeps that ready generation selected and recovery is threshold-gated, so
      // returning 503 here would falsely advertise a controller outage and make Cloudflare/UI
      // clients tear down otherwise recoverable connections. Strict generation validation uses
      // the generation-specific canary/control routes instead.
      const activeRuntimeAvailable = Boolean(active && this.isGenerationRoutable(active));
      jsonResponse(res, activeRuntimeAvailable ? 200 : 503, {
        status: setupPending ? 'starting' : runtimeHealthy ? 'ok' : activeRuntimeAvailable ? 'degraded' : 'unavailable',
        server: 'deploy-supervisor',
        activeGenerationId: active?.id ?? null,
        generationHealth,
        runtimeReady: !setupPending && isRuntimeExecutionReady(generationHealth),
        ...(process.env.AGLIT_LOCAL_GUEST === '1' ? {
          localGuestSafe: activeRuntimeAvailable && generationHealth?.mainGenerationId === active?.id &&
            generationHealth?.localGuestSafe === true,
        } : {}),
        cloudflareTunnel: this.getCloudflareTunnelState(),
        timestamp: new Date().toISOString(),
      });
      return;
    }
    if (url.pathname.startsWith(CONTROL_PREFIX)) {
      const mutating = req.method !== 'GET' && req.method !== 'HEAD';
      if (mutating) controlMutationCounts.set(this,(controlMutationCounts.get(this) || 0)+1);
      try { await this.handleControlRequest(req, res); }
      finally { if (mutating) controlMutationCounts.set(this,Math.max(0,(controlMutationCounts.get(this) || 1)-1)); }
      return;
    }

    const generation = await this.selectGeneration(req, url.pathname);
    if (generation === DESKTOP_UPDATING) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', DESKTOP_UPDATE_RETRY_SECONDS);
      res.setHeader('X-Aglit-Device-Status', DESKTOP_UPDATING);
      jsonResponse(res, 503, { authenticated: false, reason: DESKTOP_UPDATING, error: DESKTOP_UPDATING });
      return;
    }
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
    const releaseConnection = this.trackGenerationConnection(generation.id);
    res.once('finish', releaseConnection);
    res.once('close', releaseConnection);
    const proxyStartedAt = now();
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const isLongLivedRequest = isLongLivedRemoteProxyRequest(req.url || '', req.headers.accept);
    const targetPort =
      req.socket.localPort === this.options.stableMainPort ||
      requiresLocalSdkAuthorization(url.pathname)
        ? generation.mainPort
        : generation.remotePort;
    const headers: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: `127.0.0.1:${targetPort}`,
    };
    // Local SDK credentials must reach the generation's consolidated scope
    // middleware. Removing the header selects its human/browser alternative
    // and skips the key-bound SDK admission after the supervisor's token check.
    // Encrypted remote viewer requests retain their separate authorization path.
    if (url.pathname.startsWith('/remote-access/')) {
      delete headers['x-aglit-sdk-authorization'];
    }
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: req.url,
        headers,
        agent:
          isLongLivedRequest || requiresLocalSdkAuthorization(url.pathname)
            ? generationStreamProxyAgent
            : generationProxyAgent,
      },
      upstreamRes => {
        if (clientClosed || res.destroyed || res.writableEnded) {
          upstreamRes.destroy();
          return;
        }
        try {
          const headers = { ...upstreamRes.headers };
          // This status belongs to the stable supervisor, not a routed runtime.
          delete headers['x-aglit-device-status'];
          res.writeHead(upstreamRes.statusCode || 502, headers);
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
        if (upstreamRes.statusCode === 200 &&
            String(upstreamRes.headers['content-type'] || '').toLowerCase().includes('text/event-stream') &&
            isReconnectableGenerationListRequest(req.method, req.url || '')) {
          const releaseListStream = this.trackReconnectableGenerationListStream(generation.id, () => {
            clientClosed = true;
            res.end();
            upstreamRes.destroy();
            upstream.destroy();
          });
          res.once('finish', releaseListStream);
          res.once('close', releaseListStream);
        }
        // stream.pipe() can emit ERR_STREAM_WRITE_AFTER_END on ServerResponse after a client
        // disconnects between the upstream response and the next chunk. Without a pipeline error
        // handler Electron treats that as an uncaught main-process exception and opens a modal
        // NSAlert, which blocks the supervisor event loop and makes every tool unavailable while
        // the listening socket misleadingly remains open.
        pipeline(upstreamRes, res, error => {
          if (error && !clientClosed && !isExpectedProxyDisconnectError(error)) {
            console.warn('[DeploySupervisor] Generation response stream failed:', error);
          }
        });
      }
    );
    let responded = false;
    let clientClosed = false;
    let proxyTimedOut = false;
    // Bootstrap can durably rotate credentials, including on GET repair paths.
    // Keep the normal bounded request budget so a slow commit is not abandoned
    // after five seconds and immediately retried as another rotation.
    const proxyTimeoutMs = PROXY_REQUEST_TIMEOUT_MS;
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
      if (!clientClosed && this.state.activeGenerationId === generation.id) {
        const message = proxyTimedOut
          ? `generation proxy timed out after ${proxyTimeoutMs}ms`
          : `generation proxy failed: ${error.message}`;
        console.warn(
          `[DeploySupervisor] ${message}; preserving active generation and leaving recovery to health monitor`,
          {
            observedAt: new Date().toISOString(),
            generationId: generation.id,
            method: req.method,
            path: url.pathname,
            targetPort,
            elapsedMs: Math.max(0, now() - proxyStartedAt),
            errorCode: (error as NodeJS.ErrnoException).code ?? null,
            reusedSocket: upstream.reusedSocket,
            responseStarted: responded,
          }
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
      respondWithProxyError();
    });
    const abortUpstream = () => {
      clientClosed = true;
      upstream.destroy();
    };
    res.once('close', () => {
      // ServerResponse emits close after normal completion too. Only an unfinished
      // client response owns cancellation; an old request must not destroy a socket
      // that has already been released to the next queued request.
      if (!res.writableFinished) abortUpstream();
    });
    req.once('aborted', abortUpstream);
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
    if (this.forwardingController)
      return this.forwardingController.handleUpgrade(req, socket, head);
    const connection = protectUpgradeSocket(socket);
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    const refusal = this.getLocalRefusal(req, pathname);
    if (refusal) {
      logLocalRequestRefusal('supervisor', req, pathname, refusal.reason);
      socket.write(`HTTP/1.1 ${refusal.status} ${refusal.status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy?.();
      return;
    }
    const generation = await this.selectGeneration(req, pathname);
    if (connection.closed) return;
    if (generation === DESKTOP_UPDATING) {
      socket.end([
        'HTTP/1.1 503 Service Unavailable',
        'Connection: close',
        'Cache-Control: no-store',
        `Retry-After: ${DESKTOP_UPDATE_RETRY_SECONDS}`,
        `X-Aglit-Device-Status: ${DESKTOP_UPDATING}`,
        'Content-Length: 0',
        '', '',
      ].join('\r\n'));
      return;
    }
    if (!generation) {
      socket.destroy?.();
      return;
    }
    const releaseConnection = this.trackGenerationConnection(generation.id);
    socket.once('close', releaseConnection);
    const targetPort =
      req.socket.localPort === this.options.stableMainPort
        ? generation.mainPort
        : generation.remotePort;
    const upstream = http.request({
      host: '127.0.0.1',
      port: targetPort,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
      agent: generationProxyAgent,
    });
    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      upstreamSocket.on('error', connection.close);
      upstreamSocket.once('close', connection.close);
      connection.add(upstreamSocket);
      if (connection.closed) return;
      socket.write(
        `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`
      );
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (key === 'x-aglit-device-status') continue;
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
    upstream.on('error', connection.close);
    connection.add(upstream);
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
        .filter(
          generation =>
            generation.retirementPending ||
            (generation.status !== 'stopped' && generation.status !== 'failed')
        )
        .map(generation => generation.id)
    );
    const cutoff = currentTime - ORPHAN_GENERATION_PROFILE_MIN_AGE_MS;
    let removed = 0;
    for (const entry of entries) {
      if (
        removed >= ORPHAN_GENERATION_PROFILE_CLEANUP_LIMIT ||
        !entry.isDirectory() ||
        retainedGenerationIds.has(entry.name)
      ) {
        continue;
      }
      const profilePath = path.join(profileRoot, entry.name);
      try {
        if (
          !isRetiredGenerationProfile({
            name: entry.name,
            modifiedAt: fs.statSync(profilePath).mtimeMs,
            cutoff,
            idleProbeCutoff: currentTime - ORPHAN_IDLE_PROBE_PROFILE_MIN_AGE_MS,
            retainedGenerationIds,
          })
        ) {
          continue;
        }
        // A prior supervisor may have died before its child-exit callback ran.
        // Reap helpers while the profile still identifies their generation.
        await reapRetiredGenerationElectronHelpers(entry.name);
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
    if (
      this.options.developmentEntryPath ||
      process.platform !== 'darwin' ||
      !hasLaunchDeviceIdentity()
    ) {
      return 0;
    }

    // Promotion and missing-active recovery own candidate lifetime, including the interval
    // where an adopted bootstrap candidate is ready but not yet promoted. Orphan cleanup
    // must not compete with either transition and terminate that detached candidate.
    if (this.promotionInFlightGenerationId || this.activeRecoveryPromise) {
      return 0;
    }
    const trackedPids = this.getTrackedAppRootPids();
    const stalePids = (await listAglitAppRootPids()).filter(pid => !trackedPids.has(pid));
    if (stalePids.length === 0) {
      return 0;
    }

    console.warn(
      `[DeploySupervisor] Reaping untracked Aglit app root(s) during ${reason}: ${stalePids.join(', ')}`
    );
    for (const pid of stalePids) {
      // Earlier process shutdowns yield; revalidate ownership before each signal.
      if (this.promotionInFlightGenerationId || this.activeRecoveryPromise) break;
      if (this.getTrackedAppRootPids().has(pid)) continue;
      await terminateProcessTree(pid);
    }
    return stalePids.length;
  }

  private reapDrainedGenerations(force = false): Promise<void> {
    if (this.ordinaryQuitReserved()) return Promise.resolve();
    // A force caller must await a forced pass, even when an ordinary pass owns
    // the single flight. Concurrent requests share that pass instead of losing
    // their stronger intent or running destructive passes in parallel.
    if (force && !this.reapForceActive) this.reapForceRequested = true;
    if (this.reapPromise) {
      return this.reapPromise;
    }
    this.reapPromise = Promise.resolve().then(async () => {
      try {
        do {
          const forcePass = this.reapForceRequested;
          this.reapForceRequested = false;
          this.reapForceActive = forcePass;
          await this.reapDrainedGenerationsOnce(forcePass);
          this.reapForceActive = false;
        } while (this.reapForceRequested);
      } finally {
        // A failed pass rejects every waiter; no caller receives false success.
        this.reapForceRequested = false;
        this.reapForceActive = false;
        this.reapPromise = null;
      }
    });
    return this.reapPromise;
  }

  private async reconcileDrainingWebRtcPeers(generation: RuntimeGeneration): Promise<void> {
    const peers = generation.connectedWebRtcPeerSessionIds;
    const pid = generation.pid;
    if (['failed', 'stopped'].includes(generation.status) && !generation.developmentEntryPath &&
        generation.id !== this.state.activeGenerationId && generation.id !== this.state.rollbackGenerationId &&
        generation.requiresReplacementWebRtcPeer && peers?.length && pid && !isPidAlive(pid)) {
      const active = this.getActiveGeneration();
      if (!active || active.status !== 'ready' || !isPidAlive(active.pid)) return;
      try {
        // A dead terminal owner cannot report closure of its old signaling peers.
        // Reuse retirement's native process/port/reference proof, without deleting
        // bytes or asserting that a live viewer acknowledged a handoff.
        await this.inspectRetiredGenerationNativeClosure(generation);
        const health = await this.checkGenerationHealth(active, { recoveryMode: 'none' });
        if (!health.ok || this.isClosing || this.getActiveGeneration() !== active ||
            active.status !== 'ready' || !isPidAlive(active.pid) ||
            this.state.generations[generation.id] !== generation ||
            !['failed', 'stopped'].includes(generation.status) ||
            generation.id === this.state.activeGenerationId || generation.id === this.state.rollbackGenerationId ||
            generation.pid !== pid || isPidAlive(pid) || generation.connectedWebRtcPeerSessionIds !== peers) return;
        generation.connectedWebRtcPeerSessionIds = [];
        generation.requiresReplacementWebRtcPeer = false;
        await this.persistStateDurably();
        console.info('[DeploySupervisor] Reconciled terminal WebRTC owner after native closure', {
          generationId: generation.id, generationPid: pid, removed: peers.length,
        });
      } catch {
        // Unknown native ownership, active routing or state keeps this protection.
      }
      return;
    }
    if (generation.status !== 'draining' || generation.id === this.state.activeGenerationId ||
        !generation.requiresReplacementWebRtcPeer || !peers?.length || !pid || !isPidAlive(pid)) return;
    try {
      const origin = `http://127.0.0.1:${generation.mainPort}`;
      const identity = () => fetchGenerationIdentity([`${origin}/health`], generation.id, 3000);
      if (!(await identity()).ok) return;
      const response = await fetch(`${origin}/chats/remote-desktop/webrtc/host`, {
        headers: getLocalSdkAuthorizationHeaders(), redirect: 'error', signal: AbortSignal.timeout(3000),
      });
      if (!response.ok || !response.body) { await response.body?.cancel(); return; }
      const reader = response.body.getReader();
      let body = '', size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.length;
          if (size > 256000) return;
          body += Buffer.from(chunk.value).toString('utf8');
        }
      } finally { await reader.cancel().catch(() => undefined); }
      const status = JSON.parse(body);
      if (status?.success !== true || status.online !== true || status.ready !== true ||
          !Array.isArray(status.activeSessions) || status.activeSessions.length > 1024 ||
          status.activeSessions.some((session: { sessionId?: unknown }) => !session ||
            typeof session.sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(session.sessionId))) return;
      const active = new Set(status.activeSessions.map((session: { sessionId: string }) => session.sessionId));
      const retained = peers.filter(peer => active.has(peer));
      if (retained.length === peers.length || !(await identity()).ok) return;
      // A peer report, owner change or process replacement during the read invalidates
      // this observation. Missing/expired signaling is evidence only for this exact owner.
      if (this.isClosing || this.state.generations[generation.id] !== generation ||
          this.state.activeGenerationId === generation.id || generation.status !== 'draining' ||
          generation.pid !== pid || !isPidAlive(pid) || generation.connectedWebRtcPeerSessionIds !== peers) return;
      generation.connectedWebRtcPeerSessionIds = retained;
      if (!retained.length) generation.requiresReplacementWebRtcPeer = false;
      this.persistState();
      console.info('[DeploySupervisor] Reconciled expired draining WebRTC peer records', {
        generationId: generation.id, removed: peers.length - retained.length, retained: retained.length,
      });
    } catch {
      // Unknown signaling or identity is protection; ordinary retirement checks stay in force.
    }
  }

  private async reapDrainedGenerationsOnce(force = false): Promise<void> {
    const activeId = this.state.activeGenerationId;
    await this.reapUntrackedAglitAppRoots('generation-reap');
    await this.reapOrphanGenerationProfiles();

    // Promotion atomically changes the default target at the stable supervisor listener. Scoped
    // reconnects to a live provider are rediscovered and continue reaching their draining owner.
    // After the swap grace and native turn drain, retire only the old Electron pid. Its pipes must
    // survive until then.
    for (const generation of Object.values(this.state.generations)) {
      if (generation.id === activeId) {
        continue;
      }
      if (generation.retirementVerifiedAt) continue;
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

      // Promotion is the default admission handoff boundary. New and unscoped work routes to the
      // promoted generation while scoped live-provider traffic remains on this owner. A forced
      // reap is reserved for explicit shutdown/cleanup paths. Re-read canonical state before the
      // first destructive step because promotion may have changed the active pointer.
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

      const activeGeneration = this.getActiveGeneration();
      if (
        !force &&
        activeGeneration &&
        activeGeneration.lastHealth &&
        activeGeneration.lastHealth.ok !== true
      ) {
        console.warn(
          `[DeploySupervisor] Deferring retirement of ${generation.id} until promoted generation ${activeGeneration.id} MCP/health is ok`
        );
        continue;
      }

      if (!force) await this.reconcileDrainingWebRtcPeers(generation);

      // Detached provider CLIs still own pipes and MCP children created by this runtime.
      // Killing only Electron closes those pipes even without signaling the native PID.
      // New requests already follow the promoted pointer; retain the old owner only until
      // its live native turns (including approval waits) have finished.
      let liveProviderSessionCount: number | null;
      try {
        liveProviderSessionCount = force
          ? null
          : await countLiveProviderSessionsOwnedByGeneration(generation);
      } catch (error) {
        console.warn(
          `[DeploySupervisor] Deferring retirement of ${generation.id}: provider ownership is unknown`,
          error
        );
        continue;
      }
      if (liveProviderSessionCount !== null && liveProviderSessionCount > 0) {
        continue;
      }
      if (shouldRetainGenerationForWebRtcReplacement(generation, force)) {
        continue;
      }
      if (shouldRetainGenerationForPinnedSessions(generation.id, this.state.sessionPins, force)) {
        console.info('[ProviderOwnership] retirement-deferred-pinned-session', {
          timestamp: new Date().toISOString(),
          generationId: generation.id,
          generationPid: generation.pid,
          pinnedSessionCount: Object.values(this.state.sessionPins).filter(
            pinnedGenerationId => pinnedGenerationId === generation.id
          ).length,
        });
        continue;
      }
      if (!force && liveProviderSessionCount === 0) {
        this.closeReconnectableGenerationListStreams(generation);
      }
      if ([...this.getCustomerWorkerLeases().values()].some(lease => lease.generationId === generation.id)) continue;
      if (!force && (this.getGenerationConnections().get(generation.id) ?? 0) > 0) continue;

      // Network and in-process task runs can hold a durable lease without a
      // native provider PID or an open request. Keep their actual runtime owner
      // alive until that work drains; a missing lease expiry is not proof of idle.
      if (!force && generation.pid) {
        try {
          if (await this.storageManager.taskRuntime<boolean>('run.has-live-owner', {
            ownerId: `${generation.id}:${generation.pid}`,
          })) continue;
        } catch (error) {
          console.warn(`[DeploySupervisor] Deferring retirement of ${generation.id}: durable task ownership is unknown`, error);
          continue;
        }
      }

      // The fresh process inventory yields; promotion/rollback may have selected
      // this generation while ownership inspection was outstanding.
      if (
        this.state.activeGenerationId === generation.id ||
        this.isClosing ||
        this.state.generations[generation.id] !== generation
      )
        continue;

      this.retiringGenerationIds.add(generation.id);
      try {
        const generationRootPid = child?.pid || generation.pid;
        console.info('[ProviderOwnership] retirement-decision', {
          timestamp: new Date().toISOString(),
          generationId: generation.id,
          generationPid: generation.pid,
          generationRootPid,
          callerPid: process.pid,
          force,
          liveProviderSessionCount,
          invocationDirectory: PathManager.getActiveProviderInvocationsDir(),
        });
        const electronExited = await terminateGenerationAppRoot(generationRootPid);
        if (!electronExited) {
          continue;
        }
        // Windows can leave Chromium renderers alive after their Electron root exits.
        // Their private --user-data-dir identifies the retired generation even if the
        // parent already crashed; never match helpers from the active generation.
        if (!generation.developmentEntryPath)
          await reapRetiredGenerationElectronHelpers(generation.id);
        // Local generations share an Electron executable; path-wide helper cleanup
        // would also match the active generation and stable publisher.
        if (!generation.developmentEntryPath && generation.appPath !== activeGeneration?.appPath)
          await reapRetiredGenerationHelpers(generation.appPath);
        await this.verifyAndDeleteRetiredGeneration(generation);
        this.children.delete(generation.id);
        generation.status = 'stopped';
        generation.stoppedAt = now();
        generation.requiresReplacementWebRtcPeer = false;
        // The resource-aware Dev pruner owns compiler output collection. A retired
        // process's build can still supply the active runtime's emulation resources.
        for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
          if (generationId === generation.id) {
            delete this.state.sessionPins[key];
          }
        }
        generation.retirementVerifiedAt = now();
        generation.retirementPending = false;
        const cleanup = this.getActiveGeneration()?.deployCleanup;
        if (
          cleanup?.generationIds.includes(generation.id) &&
          !cleanup.verifiedGenerationIds.includes(generation.id)
        ) {
          cleanup.verifiedGenerationIds.push(generation.id);
        }
        console.log(
          `[DeploySupervisor] Stopped retired generation ${generation.id} after the swap grace.`
        );
      } catch (error) {
        // Retained external helpers must keep their immutable bytes. A failed retirement
        // must not prevent another idle generation from draining or certify cleanup.
        generation.retirementPending = true;
        generation.lastError = error instanceof Error ? error.message : String(error);
        console.warn(
          `[DeploySupervisor] Retirement deferred for ${generation.id}:`,
          generation.lastError
        );
      } finally {
        this.retiringGenerationIds.delete(generation.id);
      }
    }
    // A deploy request may have timed out while a live session still owned its old generation.
    // Finish its receipt after the normal reaper verifies the last retirement; no deploy retry
    // or second promotion is required. Promotion owns its own routing/cleanup gate while active.
    if (!this.isClosing && !this.promotionInFlightGenerationId) {
      await this.completeDeferredDeploymentCleanup();
    }
    this.persistState();
  }

  private async completeDeferredDeploymentCleanup(): Promise<void> {
    const generation = this.getActiveGeneration();
    const cleanup = generation?.deployCleanup;
    if (!generation || generation.status !== 'ready' || cleanup?.status !== 'pending') return;
    const retirementVerified = (): boolean =>
      cleanup.generationIds.every(id => {
        const retired = this.state.generations[id];
        return Boolean(
          id !== generation.id &&
            retired?.retirementVerifiedAt &&
            retired.status === 'stopped' &&
            cleanup.verifiedGenerationIds.includes(id)
        );
      });
    if (!retirementVerified()) return;
    await this.verifyActiveGenerationRouting(generation.id, ROUTED_VERIFY_TIMEOUT_MS);
    // Routing verification yields. A concurrent promotion/shutdown must not certify an old
    // receipt or a replacement generation that happens to reuse an ID.
    if (
      this.isClosing ||
      this.promotionInFlightGenerationId ||
      this.getActiveGeneration() !== generation ||
      generation.deployCleanup !== cleanup ||
      generation.status !== 'ready' ||
      !retirementVerified()
    ) return;
    cleanup.status = 'complete';
    cleanup.completedAt = now();
    cleanup.error = undefined;
    await this.persistStateDurably();
  }


  private async inspectRetiredGenerationNativeClosure(generation: RuntimeGeneration): Promise<{
    profile: string; generationRoot: string; ownsBundle: boolean;
  } | null> {
    if (this.state.activeGenerationId === generation.id || isPidAlive(generation.pid)) {
      throw new Error(`Generation ${generation.id} is still serving`);
    }
    for (const port of [generation.mainPort, generation.remotePort]) {
      await assertGenerationPortRetired(port, async () => {
        const replacement = Object.values(this.state.generations).find(
          candidate =>
            candidate.id !== generation.id &&
            (candidate.mainPort === port || candidate.remotePort === port) &&
            this.isGenerationRoutable(candidate) &&
            isPidAlive(candidate.pid)
        );
        if (!replacement) return false;
        const health = await this.checkGenerationHealth(replacement, { recoveryMode: 'none' });
        const identifiesReplacement =
          (replacement.mainPort === port &&
            health.mainOk &&
            health.mainGenerationId === replacement.id) ||
          (replacement.remotePort === port &&
            health.remoteOk &&
            health.remoteGenerationId === replacement.id);
        return Boolean(
          identifiesReplacement &&
          this.state.generations[replacement.id] === replacement &&
          this.isGenerationRoutable(replacement) &&
          isPidAlive(replacement.pid) &&
          this.state.activeGenerationId !== generation.id &&
          !isPidAlive(generation.pid)
        );
      });
    }
    if (generation.developmentEntryPath) return null; // Isolated local build removal follows below.
    const generationsRoot = path.join(resolveDeployRootForAppPath(this.appPath), 'generations');
    const generationRoot = path.join(generationsRoot, safeGenerationLogName(generation.id));
    const relativeApp = path.relative(generationRoot, path.resolve(generation.appPath));
    const ownsBundle = Boolean(
      relativeApp && !relativeApp.startsWith('..') && !path.isAbsolute(relativeApp)
    );
    const profile = path.join(
      PathManager.getUserDataPath(),
      'deploy',
      'electron-profiles',
      safeGenerationLogName(generation.id)
    );
    // The canonical installation belongs to the stable controller, not to a disposable generation.
    // Immutable generation directories must have no process references, including orphan helpers
    // and the persistent publisher. Never delete bytes beneath a retained process.
    const inventory = await parseProcessList();
    const references = inventory.filter(
      entry =>
        isGenerationElectronHelperCommand(entry.command, profile) ||
        (generation.runtimeReleasePath && entry.command.replace(/\\/g, '/').includes(generation.runtimeReleasePath.replace(/\\/g, '/'))) ||
        (ownsBundle &&
          entry.command.replace(/\\/g, '/').includes(generationRoot.replace(/\\/g, '/')))
    );
    if (inventory.some(entry => entry.pid === generation.pid))
      throw new Error(`Generation ${generation.id} still has a native PID occurrence`);
    if (references.length > 0) {
      throw new Error(
        `Generation ${generation.id} still has process references: ${references.map(entry => entry.pid).join(', ')}`
      );
    }
    if (this.isClosing || this.state.activeGenerationId === generation.id ||
        this.state.generations[generation.id] !== generation || isPidAlive(generation.pid))
      throw new Error('Retirement target ownership changed');
    return { profile, generationRoot, ownsBundle };
  }

  private async verifyAndDeleteRetiredGeneration(generation: RuntimeGeneration): Promise<void> {
    const closure = await this.inspectRetiredGenerationNativeClosure(generation);
    if (!closure) return;
    const { profile, generationRoot, ownsBundle } = closure;
    await removePathRecursive(profile);
    await assertGenerationPathDeleted(profile);
    if (generation.id === this.state.rollbackGenerationId && generation.rollbackBuildIdentity) {
      generation.rollbackBundleRetained = true;
      const cleanup = this.getActiveGeneration()?.deployCleanup;
      if (cleanup) cleanup.retainedGenerationIds = [...new Set([...(cleanup.retainedGenerationIds || []), generation.id])];
      return; // Process/profile retirement is verified; last-known-good immutable bytes remain.
    }
    generation.rollbackBundleRetained = false;
    if (generation.runtimeReleasePath) {
      const runtimeRoot = generation.runtimeReleasePath;
      const allowedParents = [path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-github', 'releases'),
        path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-releases')].filter(root => fs.existsSync(root)).map(root => fs.realpathSync(root));
      const retained = Object.values(this.state.generations).some(other => other.id !== generation.id &&
        other.runtimeReleasePath === runtimeRoot && (isPidAlive(other.pid) || other.id === this.state.activeGenerationId || other.id === this.state.rollbackGenerationId));
      if (!retained && allowedParents.includes(path.dirname(runtimeRoot)) && fs.existsSync(runtimeRoot)) {
        readProductionRuntime(generation.appPath, runtimeRoot);
        await removePathRecursive(runtimeRoot);
        await assertGenerationPathDeleted(runtimeRoot);
      }
    }
    if (ownsBundle) {
      await removePathRecursive(generationRoot);
      await assertGenerationPathDeleted(generationRoot);
    }
  }

  private async restoreAuthorizedPublisherSource(generation: RuntimeGeneration): Promise<void> {
    const lifecycle = this.options.persistentPublisherLifecycle;
    if (!lifecycle || lifecycle.getStatus()?.ready === true) return;
    const stored = await this.storageManager.get<{ version?: number; scope?: unknown }>(
      'deploy', 'publisher-source-scope'
    );
    const scope = stored?.version === 1 ? parsePersistentPublisherOrchestrationRequest(stored.scope) : null;
    const managedDeviceId = (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim();
    if (!scope || scope.deviceId !== managedDeviceId || !managedDeviceId ||
        scope.viewerSessionId !== undefined || scope.forceRestart !== undefined ||
        !lifecycle.authorizeSourceScope || !lifecycle.restoreSourceScope) {
      throw new Error('publisher_scope_required');
    }
    // Resolve only this exact saved source in the active runtime. Session IDs do not
    // grant access: the separate signed-device read below revalidates current authority.
    const query = new URLSearchParams({ employeeId: scope.employeeId, includeMessages: 'false',
      includeToolExecutions: 'false', includeFullToolData: 'false', messageLimit: '0', toolExecutionLimit: '0' });
    const chat = await fetchJsonResult<{ success?: boolean; conversation?: { id?: string; employeeId?: string } }>(
      `http://127.0.0.1:${generation.mainPort}/chats/${encodeURIComponent(scope.sessionId)}?${query}`,
      8000, getLocalSdkAuthorizationHeaders()
    );
    if (!chat.ok || chat.data?.success !== true || chat.data.conversation?.id !== scope.sessionId ||
        chat.data.conversation.employeeId !== scope.employeeId || this.getActiveGeneration() !== generation) {
      throw new Error('publisher_scope_required');
    }
    try {
      await lifecycle.authorizeSourceScope(scope);
    } catch {
      throw new Error('publisher_scope_required');
    }
    if (this.getActiveGeneration() !== generation) throw new Error('publisher_scope_required');
    await lifecycle.restoreSourceScope(scope);
    // restoreSourceScope awaits actual scoped media readiness; completion still checks
    // the live publisher and fresh routing/capture/build evidence below.
  }

  private async completeDeploymentRequest(
    generation: RuntimeGeneration,
    completion: DeploymentCompletion
  ): Promise<void> {
    if (completion === 'cleanup') {
      await this.completeDeploymentCleanup(generation);
      this.adoptVerifiedUpdaterPolicy(generation);
      return;
    }
    // The request returns only after publisher reconciliation (at the call site) and fresh
    // endpoint/capture verification. The ordinary reaper owns the separate durable drain.
    const assertActive = (): void => {
      if (this.isClosing || this.getActiveGeneration() !== generation || generation.status !== 'ready') {
        throw new Error(`Generation ${generation.id} is no longer active`);
      }
    };
    assertActive();
    generation.deployServing = undefined;
    await this.verifyCandidateGenerationRouting(generation.id, CANDIDATE_VERIFY_TIMEOUT_MS);
    if (process.platform === 'darwin') await this.restoreAuthorizedPublisherSource(generation);
    await this.verifyDesktopCaptureReadyAfterPromotion(generation.id);
    const publisher = this.options.persistentPublisherLifecycle?.getStatus();
    // Windows just proved capture with a native display frame; its idle publisher
    // need not have a live stream. macOS relies on the persistent capture publisher.
    if (
      generation.desktopCaptureReady !== true ||
      (publisher && (!publisher.alive || (process.platform === 'darwin' && publisher.ready !== true)))
    ) {
      throw new Error(`Generation ${generation.id} has no verified capture owner`);
    }
    await this.verifyActiveGenerationRouting(generation.id, ROUTED_VERIFY_TIMEOUT_MS);
    const expected = readGenerationBuildInfo(generation);
    const main = await fetchJsonResult<{
      status?: string;
      generationId?: string;
      buildInfo?: { fingerprint?: string; gitCommit?: string };
    }>(`http://127.0.0.1:${generation.mainPort}/health`);
    if (
      !expected?.fingerprint || !expected.gitCommit ||
      !main.ok || main.data?.status !== 'ok' || main.data.generationId !== generation.id ||
      main.data.buildInfo?.fingerprint !== expected.fingerprint ||
      main.data.buildInfo?.gitCommit !== expected.gitCommit
    ) throw new Error(`Generation ${generation.id} serving build identity was not verified`);
    const publicBuild=generation.publicUpdateBuild;
    if(publicBuild && (expected.gitCommit!==publicBuild.sourceCommit || expected.fingerprint!==publicBuild.fingerprint || (main.data?.buildInfo as {version?:string}|undefined)?.version!==publicBuild.version))throw new Error('Public update actual serving identity differs from inspected archive');
    assertActive();
    generation.deployServing = {
      generationId: generation.id,
      appPath: generation.appPath,
      fingerprint: expected.fingerprint,
      gitCommit: expected.gitCommit,
      verifiedAt: now(),
    };
    await this.persistStateDurably();
    assertActive();
    this.adoptVerifiedUpdaterPolicy(generation);
  }

  private adoptVerifiedUpdaterPolicy(generation: RuntimeGeneration): void {
    if (!generation.updaterPolicy) return;
    if (this.isClosing || this.getActiveGeneration() !== generation || generation.status !== 'ready') {
      throw new Error('Updater policy owner changed before verified handoff');
    }
    // The candidate already runs this exact policy. Adopt it for subsequent children only
    // after normal readiness, routing and serving/cleanup verification succeeded. The
    // retained provider/native-I/O owner keeps its own environment and lifetime.
    process.env.AGLIT_DISABLE_AUTO_UPDATER = generation.updaterPolicy.checksEnabled ? '0' : '1';
    process.env.AGLIT_AUTO_INSTALL_UPDATES = generation.updaterPolicy.automaticInstall ? '1' : '0';
  }

  private async completeDeploymentCleanup(generation: RuntimeGeneration): Promise<void> {
    const cleanup = generation.deployCleanup;
    if (!cleanup) throw new Error('Deployment cleanup receipt unavailable');
    cleanup.status = 'pending';
    cleanup.completedAt = undefined;
    const assertActive = (): void => {
      if (
        this.isClosing ||
        this.state.activeGenerationId !== generation.id ||
        generation.status !== 'ready'
      ) {
        throw new Error(`Generation ${generation.id} is no longer active`);
      }
    };
    try {
      await waitForVerifiedGenerationRetirement({
        assertActive,
        reap: () => this.reapDrainedGenerations(),
        pending: () =>
          cleanup.generationIds.filter(id => !cleanup.verifiedGenerationIds.includes(id)),
        timeoutMs: 120_000,
      });
      await this.verifyActiveGenerationRouting(generation.id, ROUTED_VERIFY_TIMEOUT_MS);
      assertActive();
      cleanup.status = 'complete';
      cleanup.completedAt = now();
      cleanup.error = undefined;
      await this.persistStateDurably();
    } catch (error) {
      cleanup.status = 'pending';
      cleanup.completedAt = undefined;
      cleanup.error = error instanceof Error ? error.message : String(error);
      await this.persistStateDurably();
      throw error;
    }
  }
}

export async function startRuntimeGenerationSupervisor(
  options: SupervisorOptions = {}
): Promise<RuntimeGenerationSupervisor> {
  const supervisor = new RuntimeGenerationSupervisor(options);
  await supervisor.start();
  return supervisor;
}
