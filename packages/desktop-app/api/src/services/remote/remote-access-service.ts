import {selectedAccountServerOrigin} from '../user/account-server-state';
import { readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { startClientKeyRevocationRetries } from './device-trust-revocation';
import { RemoteSessionService } from './remote-session-service';
import { startRemoteDesktopTurnProcess } from './remote-desktop-turn-process';
import { setHostMediaRelayDemand, waitForHostMediaRelayTurnUrls } from './host-media-relay';
import { remoteDeviceRegistrationSignature } from '@aglit-ai/types/device-registration';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { resolveDevelopmentSquadRoutingDeviceId } from './development-squad-routing-identity';
import { RSAOperations, derivePublicKeyFingerprint, deriveSubdomainHash } from '@aglit-ai/crypto';
import { readManagedDeviceIdentity, signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type {
  DeviceTunnelTokenApiResponse,
  DeviceTunnelTokenResponse,
  LiveStream,
} from '@aglit-ai/types';
import { getStreamTypeFromAppId } from '@aglit-ai/types';
import { ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import EventEmitter from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promises as fsPromises } from 'fs';
import { recordOperationsDeviceProbe } from '../devices/operations-health';
import type { Server } from 'http';
import { container, inject, singleton } from 'tsyringe';
import { getPublicApiBaseUrl, getRemoteInfraConfig, type RemoteInfraConfig } from '../../config/remote-config';
import {
  ensureRemoteChatServerSingleton,
  shutdownRemoteChatServerSingleton,
} from '../../remote-chat-server';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { getFetch } from '../../utils/fetch';
import { setDefaultPrivateWorkerIdentityPublicKey } from '../../utils/remote-worker-identity';
import { FileStorageManager } from '../core/file-storage-manager';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../core/oauth-storage-schema';
import { SystemSettingsService, type SystemSettings } from '../system-settings-service';
interface RSAKeypairType {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
  createdAt: string;
  keySize: number;
}

const PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
import { TryCloudflareTunnelProvider, TunnelProvider } from './tunnel-providers';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

// Custom error types for better error handling
export class RateLimitError extends Error {
  constructor(
    message: string,
    public retryAfter?: number
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export class TunnelError extends Error {
  constructor(
    message: string,
    public employeeId?: string
  ) {
    super(message);
    this.name = 'TunnelError';
  }
}

export class RegistrationError extends Error {
  constructor(
    message: string,
    public isTemporary = false,
    public httpStatus?: number
  ) {
    super(message);
    this.name = 'RegistrationError';
  }
}

// Device probes are isolated from tunnel/session services so they can be tested
// without starting an API runtime or importing unrelated native integrations.
import {
  getDetailedDeviceInfo,
  getManagedRemoteAccessDeviceOverrides,
  type RegisteredDevicePlatform,
  type RegisteredDeviceSpecs,
} from './registered-device-info';
export {
  getDeviceInfo,
  getManagedRemoteAccessDeviceOverrides,
  getDetailedDeviceInfo,
  sanitizeRegisteredDeviceModelText,
  type RegisteredDevicePlatform,
  type RegisteredDeviceSpecs,
} from './registered-device-info';

export interface ChatStreamPreferences {
  showBrowserStream: boolean;
  showTerminalStream: boolean;
  hideToolUse: boolean;
}

export type PublicChatAuthMode = 'email';

export type PersistedStreamSnapshot = LiveStream;

export interface FileStreamHistoryEntry {
  id: string;
  summary: string;
  operation?: string | null;
  updatedAt: number;
  snapshotText: string;
  snapshotFormat?: string | null;
  diffText?: string | null;
  diffFormat?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface RemoteAccessChatConfig {
  preferences: ChatStreamPreferences;
  /** Always false: API-key access is retired. Kept for API compatibility. */
  requireApiKey: boolean;
  authMode: PublicChatAuthMode;
  allowedEmailPatterns: string[];
  browserSnapshotsBySession: Record<string, PersistedStreamSnapshot[]>;
  terminalSnapshotsBySession: Record<string, PersistedStreamSnapshot[]>;
  activeSessionId?: string | null;
  initialMessage: string | null;
  customThemeCss: string | null;
  updatedAt: string;
  remotePublicChatEnabled?: boolean;
  remotePublicChatUrl?: string | null;
  /** Default mode for remote chat: 'chat' (text) or 'speak' (voice/avatar) */
  defaultVoiceMode?: boolean;
}

export interface StreamSnapshotUpdates {
  sessionId?: string | null;
  browserSnapshots?: Record<string, PersistedStreamSnapshot | null | undefined>;
  terminalSnapshots?: Record<string, PersistedStreamSnapshot | null | undefined>;
}

export interface RemoteAccessMapping {
  employeeId: string;
  subdomainHash: string;
  tunnelUrl?: string;
  tunnelPid?: number; // PID of detached cloudflared process
  tunnelStatus?: 'starting' | 'running' | 'stopped' | 'failed';
  domain: string; // full domain like "hash.example.com"
  enabled: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsed?: string;
  userTier?: string; // User's subscription tier (free, pro, business, enterprise)
  publicChatEnabled?: boolean;
  publicChatUrl?: string | null;
  remoteMcpEnabled?: boolean;
  webhookEnabled?: boolean;
  webhookUrl?: string | null;
  // Agent-specific Express app configuration
  expressPort?: number; // Port for agent's dedicated Express app (deprecated - using main port now)
  chatStreamPreferences?: ChatStreamPreferences;
  chatThemeCss?: string | null;
  browserSnapshotsBySession?: Record<string, Record<string, PersistedStreamSnapshot>> | null;
  terminalSnapshotsBySession?: Record<string, Record<string, PersistedStreamSnapshot>> | null;
  publicChatAuthMode?: PublicChatAuthMode;
  publicAllowedEmailPatterns?: string[];
  initialMessage?: string | null;
  /** Default mode for remote chat: true = voice/avatar, false = text chat */
  defaultVoiceMode?: boolean;
}

type RegisteredRemoteAccessDeviceInfo = {
  deviceId: string;
  deviceName: string;
  platform: RegisteredDevicePlatform;
  specs: RegisteredDeviceSpecs;
};

export interface AgentRouterInfo {
  employeeId: string;
  mounted: boolean;
  // Note: MCP router is now managed by the unified remote-access-router
  // and created on-demand with proper security validation
}

export type TunnelTargetType = 'agent' | 'user';

export interface TunnelInfo {
  targetType: TunnelTargetType;
  employeeId?: string;
  userId?: string | null;
  url: string;
  localPort: number;
  startedAt: string;
  lastHeartbeat?: string;
  status: 'starting' | 'active' | 'inactive' | 'error';
  error?: string;
}

export interface TunnelStatusEvent {
  url: string;
  status: TunnelInfo['status'];
  error?: string;
  timestamp: Date;
}

export const PUBLIC_CHAT_SESSION_COOKIE = PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE;
export const PUBLIC_CHAT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const PUBLIC_CHAT_EMAIL_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PUBLIC_CHAT_SESSION_OWNER_TTL_MS = PUBLIC_CHAT_SESSION_TTL_MS;
const PUBLIC_CHAT_SESSION_MAX_PER_AGENT = 100;
const PUBLIC_CHAT_EMAIL_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const PUBLIC_CHAT_EMAIL_CHALLENGE_MAX_ATTEMPTS = 3;
const PUBLIC_CHAT_EMAIL_CODE_RE = /^\d{6}$/;
const PUBLIC_CHAT_SESSIONS_PERSISTENCE_RELATIVE_PATH = path.join(
  'remote-access',
  'public-chat-sessions.json'
);
const PUBLIC_CHAT_SESSIONS_RELOAD_MIN_INTERVAL_MS = 1000;
const USER_REMOTE_ACCESS_EMPLOYEE_ID = '__user_remote_access__';
const AGENT_HEARTBEAT_INTERVAL_MS = 60 * 1000; // 1 minute
const AGENT_HEARTBEAT_JITTER_MS = 15 * 1000; // 15 seconds jitter
const TUNNEL_HEALTH_CHECK_TIMEOUT_MS = 12_000;
const MANAGED_TUNNEL_ORIGIN_HEALTH_PATH = '/remote-access/api/health';
const MANAGED_TUNNEL_HEALTH_CACHE_TTL_MS = 30_000;
const CLOUDFLARE_ORIGIN_FAILURE_STATUSES = new Set([
  502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530, 1033,
]);
const readPositiveIntegerEnv = (name: string, fallback: number): number => {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
const USER_REMOTE_ACCESS_TUNNEL_MAX_CONSECUTIVE_FAILURES = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_TUNNEL_MAX_CONSECUTIVE_FAILURES',
  2
);
const USER_REMOTE_ACCESS_HEARTBEAT_INTERVAL_MS = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_HEARTBEAT_INTERVAL_MS',
  15_000
);
const USER_REMOTE_ACCESS_TUNNEL_RESTART_COOLDOWN_MS = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_TUNNEL_RESTART_COOLDOWN_MS',
  10_000
);
const USER_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS',
  60_000
);
const USER_REMOTE_ACCESS_TUNNEL_STARTUP_REACHABILITY_TIMEOUT_MS = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_TUNNEL_STARTUP_REACHABILITY_TIMEOUT_MS',
  60_000
);
const USER_REMOTE_ACCESS_TUNNEL_STARTUP_REACHABILITY_INTERVAL_MS = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_TUNNEL_STARTUP_REACHABILITY_INTERVAL_MS',
  2_000
);
const USER_REMOTE_ACCESS_PENDING_VERIFICATION_RETRY_MS = readPositiveIntegerEnv(
  'AGLIT_REMOTE_ACCESS_PENDING_VERIFICATION_RETRY_MS',
  10_000
);
const USER_REMOTE_ACCESS_PRESENCE_REFRESH_MS = 60_000;
// Telemetry is sent when the device's identity-bearing fields change. Otherwise only
// presence is refreshed, well inside the Worker's 10 minute healthy window.
const USER_REMOTE_ACCESS_UNCHANGED_TELEMETRY_MS = 5 * 60_000;
const USER_REMOTE_ACCESS_REGISTRATION_RETRY_BASE_MS = 15_000;
const USER_REMOTE_ACCESS_REGISTRATION_RETRY_MAX_MS = 60 * 60 * 1000;
const USER_REMOTE_ACCESS_REGISTRATION_CONFLICT_BACKOFF_MS = 5 * 60_000;
const USER_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS_ENABLED =
  process.env.AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS === '1' ||
  process.env.AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS === 'true';
const BENIGN_TUNNEL_STARTUP_ERROR_SNIPPETS = [
  'Cannot determine default origin certificate path',
  'No file cert.pem',
];
const TUNNEL_UNREACHABLE_NETWORK_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const shallowObjectEqual = (
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined
): boolean => {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) {
      return false;
    }
    if (!Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
};

const isFatalTunnelStartupOutput = (output: string): boolean => {
  if (!output.includes('ERR') && !output.toLowerCase().includes('error')) {
    return false;
  }

  return !BENIGN_TUNNEL_STARTUP_ERROR_SNIPPETS.some(snippet => output.includes(snippet));
};

interface PublicChatSession {
  sessionId: string;
  employeeId: string;
  deviceId?: string | null;
  authMode: PublicChatAuthMode;
  authenticatedEmail?: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

interface PublicChatSessionOwner {
  sessionId: string;
  employeeId: string;
  ownerToken: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

interface PublicChatEmailChallenge {
  employeeId: string;
  email: string;
  codeHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
}

interface PublicChatLoginLink {
  token: string;
  employeeId: string;
  sessionId: string;
  authenticatedEmail: string;
  createdAt: number;
  expiresAt: number;
}

export interface AgentRemoteStatus {
  employeeId: string;
  isOnline: boolean;
  subdomainHash?: string;
  lastHeartbeat: Date;
  lastVerified?: Date;
  verificationUrl?: string;
  allowedPlatforms: string[];
  connectionCount: number;
}

export interface AgentStatusEvent {
  employeeId: string;
  status: 'online' | 'offline' | 'verified' | 'error';
  timestamp: Date;
  metadata?: any;
}

interface TunnelRuntimeConfig {
  localPort: number;
  debug?: boolean;
  // Agent-specific routing support
  agentMappings?: Map<string, string>; // subdomain hash -> agent ID
  useIngressRules?: boolean; // Use config file with ingress rules vs simple --url
  tunnelName?: string; // Named tunnel for ingress rules
  credentialsFile?: string; // Path to tunnel credentials
}

// Domain verification types
export interface RegistrationResult {
  success: boolean;
  subdomainHash?: string;
  domain?: string;
  registrationId?: string;
  error?: string;
}

// Cryptographic constants for RSA subdomain verification
const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;

type RecentTunnelEntry = {
  targetType: TunnelTargetType;
  employeeId?: string;
  userId?: string | null;
  createdAt: number;
};

interface UserTunnelState {
  tunnelUrl: string;
  pid?: number;
  localPort?: number;
  lastSeenAt?: string;
  savedAt: string;
}

type ManagedTunnelProcess =
  | ChildProcess
  | {
      pid: number;
      kill: (signal?: NodeJS.Signals) => boolean;
      killed?: boolean;
    };

function isChildProcess(process: ManagedTunnelProcess | null): process is ChildProcess {
  if (!process) {
    return false;
  }
  const candidate = process as ChildProcess;
  return (
    typeof candidate.stdout !== 'undefined' &&
    typeof candidate.stderr !== 'undefined' &&
    typeof candidate.on === 'function'
  );
}

interface SharedRemoteAccessRuntimeState {
  publicChatSessions: Map<string, Map<string, PublicChatSession>>;
  publicChatSessionOwners: Map<string, Map<string, PublicChatSessionOwner>>;
  publicChatEmailChallenges: Map<string, Map<string, PublicChatEmailChallenge>>;
  publicChatLoginLinks: Map<string, Map<string, PublicChatLoginLink>>;
  publicChatSessionsLoadedFromDiskAt: number;
  publicChatSessionsPersistenceMtimeMs: number | null;
}

const SHARED_REMOTE_ACCESS_RUNTIME_STATE_KEY = '__aglitRemoteAccessRuntimeState';

const getSharedRemoteAccessRuntimeState = (): SharedRemoteAccessRuntimeState => {
  const globalRecord = globalThis as typeof globalThis & {
    [SHARED_REMOTE_ACCESS_RUNTIME_STATE_KEY]?: SharedRemoteAccessRuntimeState;
  };

  if (!globalRecord[SHARED_REMOTE_ACCESS_RUNTIME_STATE_KEY]) {
    globalRecord[SHARED_REMOTE_ACCESS_RUNTIME_STATE_KEY] = {
      publicChatSessions: new Map<string, Map<string, PublicChatSession>>(),
      publicChatSessionOwners: new Map<string, Map<string, PublicChatSessionOwner>>(),
      publicChatEmailChallenges: new Map<string, Map<string, PublicChatEmailChallenge>>(),
      publicChatLoginLinks: new Map<string, Map<string, PublicChatLoginLink>>(),
      publicChatSessionsLoadedFromDiskAt: 0,
      publicChatSessionsPersistenceMtimeMs: null,
    };
  }

  return globalRecord[SHARED_REMOTE_ACCESS_RUNTIME_STATE_KEY]!;
};

/**
 * RemoteAccessService
 *
 * Unified service that manages both subdomain mappings and remote access configuration.
 * Also manages remote tunnel connectivity for secure MCP connections.
 * Consolidates what was previously split between SubdomainMappingService and RemoteAccessService.
 */
@singleton()
export class RemoteAccessService extends EventEmitter {
  private readonly debugInstanceId = crypto.randomBytes(6).toString('hex');
  private readonly sharedRuntimeState = getSharedRemoteAccessRuntimeState();
  // Per-agent tunnel management properties
  private agentTunnels: Map<
    string,
    {
      process: ManagedTunnelProcess | null;
      info: TunnelInfo;
      heartbeatInterval: NodeJS.Timeout | null;
      restartAttempts?: number;
    }
  > = new Map();
  private tunnelConfig: TunnelRuntimeConfig;
  private get remoteInfraConfig(): RemoteInfraConfig { return getRemoteInfraConfig(); }
  private tunnelProviderConfig: RemoteInfraConfig | null = null;
  private cachedTunnelProvider: TunnelProvider | null = null;
  private get tunnelProvider(): TunnelProvider | null {
    const config = this.remoteInfraConfig;
    if (this.tunnelProviderConfig !== config) {
      this.cachedTunnelProvider = this.createTunnelProvider();
      this.tunnelProviderConfig = config;
    }
    return this.cachedTunnelProvider;
  }

  // Domain verification properties
  private get managementServiceUrl(): string { return this.remoteInfraConfig.managementApiUrl; }

  // Simplified tunnel tracking - no complex state management
  // Track recently created tunnels to prevent premature cleanup
  private recentlyCreatedTunnels = new Map<number, RecentTunnelEntry>();

  // In-memory set of enabled agents that should have heartbeats running
  private enabledAgents: Set<string> = new Set();

  // Agent-based heartbeat storage (independent of tunnel entries)
  private agentHeartbeats: Map<string, NodeJS.Timeout> = new Map();
  private agentHeartbeatInFlight: Set<string> = new Set();
  private agentTunnelCooldowns: Map<string, number> = new Map();
  private agentTunnelStartupPromises: Map<string, Promise<string>> = new Map();
  private tunnelStartupQueue: Promise<void> = Promise.resolve();
  private agentTunnelProvisioningAllowed = false;
  private remoteChatServer: { server: Server; port: number } | null = null;
  private remoteChatServerPromise: Promise<void> | null = null;
  private remoteChatBaseUrl: string | null = null;

  // Debounced mapping persistence to reduce repeated disk writes during live streams
  private pendingMappingSaves = new Map<
    string,
    {
      timer: NodeJS.Timeout;
      promise: Promise<void>;
      resolve: () => void;
      reject: (reason?: unknown) => void;
      latest: RemoteAccessMapping;
    }
  >();

  // User-level remote access tunnel tracking
  private companyRelay: { origin:string; userId:string; transport:{ready:Promise<void>;stop():void;readonly connected:boolean} } | null = null;
  private companyRelayGeneration=0;
  private companyRelayStartup: { origin: string; userId: string; pending: Promise<string> } | null = null;
  public stopCompanyRelay(): void {
    this.companyRelayGeneration++;
    this.companyRelayStartup = null;
    this.companyRelay?.transport.stop();
    this.companyRelay = null;
  }
  public async prepareAccountServerChange(): Promise<void> {
    await this.stopUserRemoteAccessRuntime();
    this.userRemoteAccessRegistrationSignature=null;this.userRemoteAccessTelemetry=null;
    this.userRemoteAccessRegistrationAt=null;
    const settings=await this.resolveSystemSettingsService();
    if(settings)await settings.updateSettings({enableAnywhereAccess:false});
  }

  private async ensureCompanyRelay(userId:string, origin:string): Promise<string> {
    const startup = this.companyRelayStartup;
    if (startup?.origin === origin && startup.userId === userId) return startup.pending;
    if (startup) this.stopCompanyRelay();
    const pending = this.startCompanyRelay(userId, origin);
    this.companyRelayStartup = { origin, userId, pending };
    try { return await pending; }
    finally { if (this.companyRelayStartup?.pending === pending) this.companyRelayStartup = null; }
  }
  private currentRelayOrigin(): string | null {
    return selectedAccountServerOrigin() ?? (this.privateRoutePolicy?.provider === 'relay'
      ? new URL(this.managementServiceUrl).origin : null);
  }

  private async startCompanyRelay(userId:string, origin:string): Promise<string> {
    if (this.currentRelayOrigin() !== origin) throw Error('Account server changed before relay startup');
    if(this.companyRelay && (this.companyRelay.origin!==origin || this.companyRelay.userId!==userId))this.stopCompanyRelay();
    const generation=this.companyRelayGeneration;
    if(!this.companyRelay){
      await this.assertAnywhereAccessSubscription(userId);
      await this.refreshUserRemoteAccessDevice(userId);
      const identity=await this.getOrGenerateAppRSAKeypair();
      const deviceId=await this.getRegisteredDeviceId();
      if(this.currentRelayOrigin()!==origin||generation!==this.companyRelayGeneration)throw new Error('Account server changed during enrollment');
      const key=crypto.createPrivateKey(identity.privateKey);
      const {startDeviceRelay}=require('../../../../../host-setup-shared/src/remote-relay/connector.cjs');
      const shared = this.privateRoutePolicy?.provider === 'relay' && this.privateRoutePolicy.shared === true;
      const transport=startDeviceRelay({serverOrigin:origin,deviceId,shared,localPort:this.getUserRemoteAccessTunnelPort(),allowLoopbackHttp:process.env.NODE_ENV==='development'&&process.env.AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP==='1',sign:(payload:Buffer)=>crypto.sign('RSA-SHA256',payload,key).toString('base64')});
      this.companyRelay={origin,userId,transport};
    }
    const owned=this.companyRelay;
    try { if(!owned.transport.connected) await owned.transport.ready; }
    catch(error){ if(this.companyRelay===owned)this.stopCompanyRelay(); throw error; }
    if (this.privateRoutePolicy?.provider === 'relay' && this.privateRoutePolicy.shared &&
        !await this.checkRegisteredDeviceHealth()) {
      if (this.companyRelay === owned) this.stopCompanyRelay();
      throw Error('Shared relay guest health is unavailable');
    }
    if(this.currentRelayOrigin()!==origin||this.companyRelay!==owned||generation!==this.companyRelayGeneration){owned.transport.stop();throw new Error('Account server changed during relay startup');}
    this.userRemoteAccessUserId=userId;
    return origin+'/remote-access?deviceId='+encodeURIComponent(await this.getRegisteredDeviceId());
  }

  private readonly userTunnelStateDatabase = 'remote-access/user-tunnels';
  private userRemoteAccessTunnel: {
    process: ManagedTunnelProcess | null;
    info: TunnelInfo;
  } | null = null;
  private userRemoteAccessUserId: string | null = null;
  private privateDevelopmentReachable = false;
  private privateRoutePolicy:
    | { origin: string; provider: 'tailscale'; tailnet: string; port: number }
    | { origin: string; provider: 'cloudflare' | 'custom' }
    | { origin: string; provider: 'relay'; shared?: true }
    | null = null;
  private privateRouteStartup: Promise<string> | null = null;
  private localTailscaleOrigin: string | null = null;
  private privateRouteVerifiedAt = 0;
  private privateRouteFailedPhase: string | null = null;
  private userRemoteAccessHeartbeat: NodeJS.Timeout | null = null;
  private userRemoteAccessRegistrationAt: number | null = null;
  private userRemoteAccessRegistrationSignature: string | null = null;
  private userRemoteAccessTelemetry: { digest: string; at: number } | null = null;
  private userRemoteAccessRegistrationRetryAt: number | null = null;
  private userRemoteAccessRegistrationConflict: { scope: string; retryAt: number } | null = null;
  private userRemoteAccessRegistrationFailureCount = 0;
  // Successful registration receipts only: access decisions remain on each request.
  // Registrations expire after seven days; hourly renewal leaves ample recovery margin.
  private readonly sharedAgentRegistrations = new Map<string, { signature: string; registeredAt: number }>();
  private userRemoteAccessMonitorRunning = false;
  private userRemoteAccessFailureCount = 0;
  private userRemoteAccessPendingReachabilityVerification = false;
  private userRemoteAccessPendingVerificationTimer: NodeJS.Timeout | null = null;
  private userRemoteAccessRecoveryTimer: NodeJS.Timeout | null = null;
  private userTunnelCooldownUntil: number | null = null;
  private userRemoteAccessTunnelStartupPromise: Promise<TunnelInfo> | null = null;
  private intentionallyStoppedUserTunnelPids: Set<number> = new Set();
  private managedTunnelHealthVerifiedAt = new Map<string, number>();
  private startupRuntimeRecoveryApplied = false;

  // Tracks whether this specific desktop instance should expose public/user tunnels.
  // When the app runs inside a VM, the host switches to "thin proxy" mode and turns
  // worker mode off so only the VM advertises remote access endpoints.
  private workerModeEnabled = true;
  private remoteGatewayReady = false;

  private async getPrimaryUserId(): Promise<string | null> {
    // Prefer the actively authenticated OAuth user so Cloudflare registrations line up
    try {
      if (typeof this.storageManager.get === 'function') {
        const oauthStorage = await this.storageManager.get<UnifiedOAuthStorage>(
          OAuthStorageHelper.STORAGE_KEY,
          'sessions'
        );

        if (oauthStorage?.userSessions) {
          const activeSession = OAuthStorageHelper.getExplicitCurrentSession(oauthStorage);

          if (activeSession?.user?.id) {
            return activeSession.user.id;
          }
        }
      }
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to resolve primary user from OAuth storage: ${
          error instanceof Error ? error.message : error
        }`
      );
    }

    return null;
  }

  private async getFallbackAnywhereAccessUserId(): Promise<string | null> {
    try {
      if (typeof this.storageManager.get !== 'function') {
        return null;
      }

      const defaultUser = await this.storageManager.get<any>('users', 'default-user');
      if (defaultUser?.enableAnywhereAccess === true) {
        return 'default-user';
      }

      if (typeof this.storageManager.list === 'function') {
        const userIds = (await this.storageManager.list('users')) ?? [];
        for (const userId of userIds) {
          if (
            typeof userId !== 'string' ||
            userId.trim().length === 0 ||
            userId === 'default-user'
          ) {
            continue;
          }
          const user = await this.storageManager.get<any>('users', userId);
          if (
            user &&
            typeof user.id === 'string' &&
            user.id.trim().length > 0 &&
            user.enableAnywhereAccess === true
          ) {
            return user.id.trim();
          }
        }
      }
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to resolve fallback anywhere-access user: ${
          error instanceof Error ? error.message : error
        }`
      );
    }

    return null;
  }

  private async getStoredUserAnywhereAccessEnabled(
    userId: string | null | undefined
  ): Promise<boolean> {
    const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
    if (!normalizedUserId) {
      return false;
    }

    if (this.isManagedRemoteAccessRuntime()) {
      return true;
    }

    try {
      if (typeof this.storageManager.get !== 'function') {
        return false;
      }
      const user = await this.storageManager.get<any>('users', normalizedUserId);
      return user?.enableAnywhereAccess === true;
    } catch {
      return false;
    }
  }

  private async resolveUserRemoteAccessOwnerId(): Promise<string | null> {
    const candidates = [
      this.userRemoteAccessUserId,
      await this.getUserIdFromContext(),
      await this.getPrimaryUserId(),
      await this.getFallbackAnywhereAccessUserId(),
    ];

    if (this.isManagedRemoteAccessRuntime()) {
      for (const candidate of candidates) {
        const normalizedCandidate = typeof candidate === 'string' ? candidate.trim() : '';
        if (normalizedCandidate) {
          return normalizedCandidate;
        }
      }
      return 'default-user';
    }

    for (const candidate of candidates) {
      if (await this.getStoredUserAnywhereAccessEnabled(candidate)) {
        return candidate!.trim();
      }
    }

    for (const candidate of candidates) {
      const normalizedCandidate = typeof candidate === 'string' ? candidate.trim() : '';
      if (normalizedCandidate) {
        return normalizedCandidate;
      }
    }

    return null;
  }

  private isRateLimitedError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (!message) {
      return false;
    }
    const lower = message.toLowerCase();
    return (
      lower.includes('429') || lower.includes('too many requests') || lower.includes('quick tunnel')
    );
  }

  private setAgentTunnelCooldown(employeeId: string, durationMs: number): void {
    const until = Date.now() + durationMs;
    this.agentTunnelCooldowns.set(employeeId, until);
    console.warn(
      `⏳ [RemoteAccess] Cooling down tunnel restarts for ${employeeId} until ${new Date(until).toISOString()}`
    );
  }

  private clearAgentTunnelCooldown(employeeId: string): void {
    if (this.agentTunnelCooldowns.has(employeeId)) {
      this.agentTunnelCooldowns.delete(employeeId);
    }
  }

  private isTransientTunnelStartupError(error: unknown): boolean {
    if (error instanceof RegistrationError && error.isTemporary) {
      return true;
    }
    if (this.isRateLimitedError(error)) {
      return true;
    }
    const message = error instanceof Error ? error.message : String(error ?? '');
    const lower = message.toLowerCase();
    return (
      lower.includes('startup timeout') ||
      lower.includes('tunnel startup failed') ||
      lower.includes('tunnel provider dependencies are unavailable') ||
      lower.includes('cloudflare named tunnel unavailable') ||
      lower.includes('cloudflared binary not found') ||
      lower.includes('cannot execute binary file') ||
      (lower.includes('failed to execute') && lower.includes('cloudflared')) ||
      lower.includes('verification service unreachable') ||
      lower.includes('operation was aborted due to timeout') ||
      lower.includes('origin unreachable')
    );
  }

  private async withSerializedTunnelStartup<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tunnelStartupQueue;
    let release: (() => void) | undefined;
    this.tunnelStartupQueue = new Promise<void>(resolve => {
      release = resolve as () => void;
    });
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      const resolveQueue = release;
      if (typeof resolveQueue === 'function') {
        resolveQueue();
      }
    }
  }

  private setUserTunnelCooldown(durationMs: number): void {
    const until = Date.now() + durationMs;
    this.userTunnelCooldownUntil = until;
    console.warn(
      `⏳ [RemoteAccess] Cooling down user remote access tunnel restarts until ${new Date(until).toISOString()}`
    );
  }

  private clearUserTunnelCooldown(): void {
    this.userTunnelCooldownUntil = null;
  }

  private async resolveSystemSettingsService(): Promise<SystemSettingsService | null> {
    try {
      const { container } = await import('tsyringe');
      return container.resolve(SystemSettingsService);
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to resolve SystemSettingsService: ${
          error instanceof Error ? error.message : error
        }`
      );
      return null;
    }
  }

  private isManagedRemoteAccessRuntime(): boolean {
    return (
      process.env.AGLIT_MANAGED_DEVICE === '1' &&
      this.hasPackagedRuntimeClaim() &&
      process.env.AGLIT_RUNTIME_MODE !== 'development'
    );
  }

  private hasPackagedRuntimeClaim(): boolean {
    if (process.env.AGLIT_IS_PACKAGED === '1') {
      return true;
    }
    if (process.env.AGLIT_RUNTIME_MODE === 'development') {
      return false;
    }

    const versions = process.versions as NodeJS.ProcessVersions & { electron?: string };
    const resourcesPath = process.resourcesPath || '';
    const execPath = process.execPath || '';
    return Boolean(
      versions.electron &&
      resourcesPath &&
      !resourcesPath.includes('node_modules') &&
      !execPath.includes('node_modules') &&
      !process.env.AGLIT_ELECTRON_DIST_DIR &&
      !process.env.AGLIT_DESKTOP_DIST_DIR
    );
  }

  private isSupervisedRuntimeGeneration(): boolean {
    return process.env.AGLIT_SUPERVISED_GENERATION === '1';
  }

  private tunnelDiagnosticsEnabled(): boolean {
    return USER_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS_ENABLED || this.isManagedRemoteAccessRuntime();
  }

  private isTunnelProcessAlive(
    processRef: ManagedTunnelProcess | null | undefined
  ): boolean | null {
    const pid = processRef?.pid;
    if (!pid || pid <= 0) {
      return null;
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private logUserTunnelDiagnostics(context: string, details: Record<string, unknown> = {}): void {
    if (!this.tunnelDiagnosticsEnabled()) {
      return;
    }

    const entry = this.userRemoteAccessTunnel;
    const info = entry?.info;
    const processAlive = this.isTunnelProcessAlive(entry?.process);
    const payload = {
      context,
      instance: this.debugInstanceId,
      platform: process.platform,
      gatewayReady: this.remoteGatewayReady,
      workerModeEnabled: this.workerModeEnabled,
      userId: this.userRemoteAccessUserId,
      tunnelUrl: info?.url || null,
      tunnelStatus: info?.status || null,
      localPort: info?.localPort ?? null,
      tunnelPid: entry?.process?.pid ?? null,
      processAlive,
      failureCount: this.userRemoteAccessFailureCount,
      pendingVerification: this.userRemoteAccessPendingReachabilityVerification,
      cooldownMsRemaining: this.userTunnelCooldownUntil
        ? Math.max(0, this.userTunnelCooldownUntil - Date.now())
        : 0,
      ...details,
    };

    this.log(`[UserRemoteAccessDiagnostics] ${JSON.stringify(payload)}`);
  }

  private async isSystemAnywhereAccessEnabled(): Promise<boolean> {
    const systemSettingsService = await this.resolveSystemSettingsService();
    if (systemSettingsService) {
      return await systemSettingsService.isAnywhereAccessEnabled();
    }

    try {
      if (typeof this.storageManager.get !== 'function') {
        return false;
      }
      const settings = await this.storageManager.get<SystemSettings>('systemSettings', 'settings');
      return settings?.enableAnywhereAccess === true;
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to read system Anywhere Access setting: ${
          error instanceof Error ? error.message : error
        }`
      );
      return false;
    }
  }

  /** The routing identity used by registration, chat provenance, and external links. */
  // Auth paths read the device ID on every request; resolving it checks the native identity
  // file synchronously. Share one resolution for a few seconds (failures are never kept).
  private registeredDeviceIdMemo: { value: string; at: number } | null = null;
  private registeredDeviceIdPending: Promise<string> | null = null;

  public async getRegisteredDeviceId(): Promise<string> {
    const memo = this.registeredDeviceIdMemo;
    if (memo && Date.now() - memo.at < 5_000) return memo.value;
    if (this.registeredDeviceIdPending) return this.registeredDeviceIdPending;
    const pending = this.resolveRegisteredDeviceId().then(value => {
      this.registeredDeviceIdMemo = { value, at: Date.now() };
      return value;
    }).finally(() => {
      if (this.registeredDeviceIdPending === pending) this.registeredDeviceIdPending = null;
    });
    this.registeredDeviceIdPending = pending;
    return pending;
  }

  private async resolveRegisteredDeviceId(): Promise<string> {
    const miniComputer = process.argv.includes('--aglit-mini-computer-cli') && process.env.AGLIT_LOCAL_GUEST === '1';
    const nativeComputer = !miniComputer && (process.argv.includes('--computer-use') ||
      Boolean(require('../../../../shared/desktop-environment.cjs').packagedDescriptor()));
    const developmentDeviceId = nativeComputer || miniComputer ? null : resolveDevelopmentSquadRoutingDeviceId(this.storageManager.userDataPath);
    if (developmentDeviceId && !nativeComputer) return developmentDeviceId;
    const systemSettingsService = await this.resolveSystemSettingsService();
    const rawManagedOverrides = getManagedRemoteAccessDeviceOverrides();
    const managedOverrides: ReturnType<typeof getManagedRemoteAccessDeviceOverrides> =
      rawManagedOverrides.deviceId && !this.isManagedRemoteAccessRuntime()
        ? (() => {
            this.log(
              `⚠️ [RemoteAccess] Ignoring managed remote access device override outside packaged managed runtime: ${rawManagedOverrides.deviceId}`
            );
            return {};
          })()
        : rawManagedOverrides;
    let remoteAccessDeviceId = managedOverrides.deviceId ?? '';
    if (systemSettingsService) {
      remoteAccessDeviceId =
        remoteAccessDeviceId ||
        (await systemSettingsService
          .getSetting<string>('remoteAccessDeviceId')
          .then(value => (typeof value === 'string' ? value.trim() : ''))
          .catch(() => '')) ||
        '';
      const boundIdentity = nativeComputer || miniComputer;
      if (miniComputer) {
        remoteAccessDeviceId = await this.resolveMiniComputerDeviceId(systemSettingsService, remoteAccessDeviceId);
      } else if (nativeComputer) {
        remoteAccessDeviceId = require('../../../../shared/native-computer-identity.cjs').resolveNativeComputerIdentity(
          this.storageManager.userDataPath, getPublicApiBaseUrl(), remoteAccessDeviceId || undefined);
      }
      if (!remoteAccessDeviceId || boundIdentity &&
          await systemSettingsService.getSetting<string>('remoteAccessDeviceId') !== remoteAccessDeviceId) {
        // A fresh install gets its own random identity; existing installs keep
        // the id saved above. Never derive one from the hostname.
        remoteAccessDeviceId = remoteAccessDeviceId || crypto.randomUUID();
        try {
          await systemSettingsService.updateSettings({
            remoteAccessDeviceId,
          });
        } catch (error) {
          this.log(
            `⚠️ [RemoteAccess] Failed to persist remoteAccessDeviceId: ${
              error instanceof Error ? error.message : error
            }`
          );
        }
      }
    }
    if ((nativeComputer || miniComputer) && !systemSettingsService) throw Error('Native computer settings are unavailable');
    return remoteAccessDeviceId || (this.unsavedDeviceId ??= crypto.randomUUID());
  }

  private unsavedDeviceId?: string;
  private miniComputerOwnerSha256?: string;

  /** One random identity per VM enrolment; see resolveMiniComputerIdentity. */
  private async resolveMiniComputerDeviceId(settings: SystemSettingsService, saved: string): Promise<string> {
    this.miniComputerOwnerSha256 ??= require('../../../../../cli/src/mini-computer-installation.cjs').readContext().ownerSha256 as string;
    const owner = await this.storageManager.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
    const published = Boolean(saved) && (owner?.deviceId === saved || (await settings.getSettings()).enableAnywhereAccess === true);
    const { deviceId, rotated } = require('../../../../shared/native-computer-identity.cjs').resolveMiniComputerIdentity(
      this.storageManager.userDataPath, this.miniComputerOwnerSha256, saved || undefined, published) as { deviceId: string; rotated: boolean };
    if (rotated) {
      // This profile now belongs to a different VM enrolment: it must not act
      // as the computer that was registered before.
      await this.storageManager.delete('computer-use', 'registration-owner');
      await this.storageManager.delete('computer-use', 'team');
      await settings.updateSettings({ enableAnywhereAccess: false });
    }
    return deviceId;
  }

  private async getRegisteredDeviceInfo(): Promise<RegisteredRemoteAccessDeviceInfo> {
    const deviceId = await this.getRegisteredDeviceId();
    const employee = await container.resolve<{ getInstalledEmployee(): Promise<{ name: string }> }>('EmployeeManagementService').getInstalledEmployee();
    const info = await getDetailedDeviceInfo(this.getDevelopmentEmployeeName() ?? employee.name);
    return {
      ...info,
      deviceId,
    };
  }

  public async refreshWorkerModeFromSettings(): Promise<boolean> {
    const systemSettingsService = await this.resolveSystemSettingsService();
    if (!systemSettingsService) {
      this.workerModeEnabled = true;
      return true;
    }

    try {
      const settings = await systemSettingsService.getSettings();
      const nextEnabled = settings?.vmExecutionConfig?.workerMode !== false;
      await this.setWorkerModeEnabled(nextEnabled);
      return nextEnabled;
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to refresh worker mode from settings: ${
          error instanceof Error ? error.message : error
        }`
      );
      return this.workerModeEnabled;
    }
  }

  public async setWorkerModeEnabled(enabled: boolean): Promise<void> {
    const changed = this.workerModeEnabled !== enabled;
    if (changed) {
      this.workerModeEnabled = enabled;
      this.log(`ℹ️ [RemoteAccess] Worker mode set to ${enabled ? 'enabled' : 'disabled'}`);
    }

    if (!enabled) {
      await this.shutdownAllAgentTunnels();
      await this.stopUserRemoteAccessRuntime();
      this.agentTunnelProvisioningAllowed = false;
      this.stopAllAgentHeartbeats();
      return;
    }

    // Wait for remote gateway to be ready before starting tunnels
    if (!this.remoteGatewayReady) {
      this.log(`⏳ [RemoteAccess] Deferring tunnel initialization until gateway is ready`);
      return;
    }

    try {
      await this.ensureUserRemoteAccessForOwner();
      if (!this.agentTunnelProvisioningAllowed) {
        this.log('ℹ️ [RemoteAccess] Agent tunnel provisioning disabled; skipping reconciliation');
        return;
      }
      for (const employeeId of this.enabledAgents) {
        try {
          await this.ensureAgentTunnelInitialized(employeeId);
        } catch (error) {
          this.log(
            `⚠️ [RemoteAccess] Failed to ensure tunnel for agent ${employeeId} after worker mode update: ${
              error instanceof Error ? error.message : error
            }`
          );
        }
      }

      await this.startEnabledAgentHeartbeats();
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Error while reconciling tunnels after worker mode update: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
  }

  private async shutdownAllAgentTunnels(): Promise<void> {
    const employeeIds = Array.from(this.agentTunnels.keys());
    for (const employeeId of employeeIds) {
      try {
        await this.cleanupAgentTunnel(employeeId);
      } catch (error) {
        this.log(
          `⚠️ [RemoteAccess] Failed to cleanup tunnel for agent ${employeeId} during worker-mode shutdown: ${
            error instanceof Error ? error.message : error
          }`
        );
      }
    }
  }

  /**
   * Shuts down all remote access resources including agent tunnels and gateway proxies.
   * Should be called during app shutdown to prevent orphaned processes.
   */
  public async shutdown(): Promise<void> {
    this.stopRemoteDesktopTurn();
    await this.clientRevocationRetries?.stop();
    this.clientRevocationRetries = undefined;
    this.log('🛑 [RemoteAccess] Shutting down all remote access resources...');

    // Stop all agent heartbeats
    for (const [employeeId, interval] of this.agentHeartbeats) {
      clearInterval(interval);
      this.log(`🛑 [RemoteAccess] Stopped heartbeat for agent ${employeeId}`);
    }
    this.agentHeartbeats.clear();
    this.managedTunnelHealthVerifiedAt.clear();

    // Stop the remote chat server to free its port on app shutdown.
    this.shutdownRemoteChatServer();

    // Shut down all agent tunnels
    await this.shutdownAllAgentTunnels();

    this.log('✅ [RemoteAccess] All remote access resources shut down');
  }

  private ensureWorkerModeEnabled(context: string): boolean {
    if (!this.workerModeEnabled) {
      this.log(`ℹ️ [RemoteAccess] Worker mode disabled; skipping ${context}`);
      return false;
    }
    return true;
  }

  private async ensureRemoteChatServer(): Promise<void> {
    if (
      !this.remoteInfraConfig.features.publicChatEnabled &&
      !this.remoteInfraConfig.features.userChatEnabled
    ) {
      return;
    }

    if (this.remoteChatServer) {
      return;
    }

    if (this.remoteChatServerPromise) {
      await this.remoteChatServerPromise;
      return;
    }

    const port = parseInt(process.env.REMOTE_CHAT_PORT || '49119', 10);
    process.env.REMOTE_CHAT_PORT = String(port);
    this.remoteChatServerPromise = (async () => {
      try {
        const handle = await ensureRemoteChatServerSingleton({ port, host: '127.0.0.1' });
        process.env.REMOTE_CHAT_PORT = String(handle.port);
        this.remoteChatServer = { server: handle.server, port: handle.port };
        this.remoteChatBaseUrl = `http://127.0.0.1:${handle.port}`;
        this.log(`✅ [RemoteAccess] Remote chat server listening on ${this.remoteChatBaseUrl}`);
      } catch (error) {
        console.error('❌ [RemoteAccess] Failed to start remote chat server:', error);
      } finally {
        this.remoteChatServerPromise = null;
      }
    })();

    await this.remoteChatServerPromise;
  }

  private shutdownRemoteChatServer(): void {
    if (this.remoteChatServer?.server) {
      void shutdownRemoteChatServerSingleton();
      this.log('🛑 [RemoteAccess] Remote chat server stopped');
    }
    this.remoteChatServer = null;
    this.remoteChatBaseUrl = null;
  }

  private mappingNeedsRemoteTunnel(mapping: RemoteAccessMapping): boolean {
    const mcpNeedsTunnel =
      mapping.remoteMcpEnabled === true && this.remoteInfraConfig.features.remoteMcpEnabled;
    const publicChatNeedsTunnel =
      mapping.publicChatEnabled === true && this.remoteInfraConfig.features.publicChatEnabled;
    return mcpNeedsTunnel || publicChatNeedsTunnel;
  }

  private requiresDedicatedAgentTunnel(mapping: RemoteAccessMapping): boolean {
    // Agent/workspace traffic routes through the single device-scoped named tunnel.
    void mapping;
    return false;
  }

  private async shouldProvisionUserTunnel(
    enabledMappings: RemoteAccessMapping[]
  ): Promise<boolean> {
    const anywhereEnabled = await this.anyUserHasAnywhereAccessEnabled();
    if (anywhereEnabled) {
      return true;
    }

    return enabledMappings.some(mapping => this.mappingNeedsRemoteTunnel(mapping));
  }

  private async ensureUserRemoteAccessForOwner(): Promise<void> {
    if (this.ensuringUserRemoteAccess) {
      return this.ensuringUserRemoteAccess;
    }

    this.ensuringUserRemoteAccess = this.doEnsureUserRemoteAccessForOwner().finally(() => {
      this.ensuringUserRemoteAccess = null;
    });

    return this.ensuringUserRemoteAccess;
  }

  private async doEnsureUserRemoteAccessForOwner(): Promise<void> {
    if (!this.ensureWorkerModeEnabled('user remote access ensure')) {
      this.agentTunnelProvisioningAllowed = false;
      return;
    }

    let userId: string | null = null;
    let shouldKeepRetrying = false;
    try {
      userId = await this.resolveUserRemoteAccessOwnerId();
      if (!userId) {
        this.agentTunnelProvisioningAllowed = false;
        return;
      }

      const removed = await this.storageManager.get<{deviceId:string}>('remote-access/removed-employees',userId);
      if (removed?.deviceId === (await this.getRegisteredDeviceInfo()).deviceId) { await this.stopUserRemoteAccessRuntime(); return; }
      const managedRuntime = this.isManagedRemoteAccessRuntime();
      const isEnabled = managedRuntime || (await this.getUserRemoteAccessSetting(userId));
      const hasAnywhereAccess = managedRuntime || (await this.anyUserHasAnywhereAccessEnabled());
      shouldKeepRetrying = isEnabled || hasAnywhereAccess;
      this.agentTunnelProvisioningAllowed = isEnabled || hasAnywhereAccess;
      if (!isEnabled && !hasAnywhereAccess) {
        verboseLog(
          `ℹ️ [RemoteAccess] User remote access is disabled for ${userId} and user does not have anywhere access enabled; skipping tunnel ensure`
        );
        await this.stopUserRemoteAccessRuntime();
        this.agentTunnelProvisioningAllowed = false;
        return;
      }

      await this.enableUserRemoteAccess(userId);
      this.agentTunnelProvisioningAllowed = true;
    } catch (error) {
      this.agentTunnelProvisioningAllowed = shouldKeepRetrying;
      if (userId && shouldKeepRetrying) {
        this.userRemoteAccessUserId = userId;
        this.userRemoteAccessPendingReachabilityVerification = true;
        this.startUserRemoteAccessHeartbeat();
        this.scheduleUserRemoteAccessConnectorRecovery(
          `user remote access ensure failed (${error instanceof Error ? error.message : 'unknown error'})`,
          USER_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS
        );
      }
      this.log(
        `⚠️ [RemoteAccess] Failed to ensure user remote access: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
  }

  private buildWebhookUrl(baseUrl: string): string {
    const normalized = baseUrl.replace(/\/$/, '');
    return `${normalized}/integrations/webhooks/{eventType}`;
  }

  private resolveWebhookBaseUrl(mapping: RemoteAccessMapping): string | null {
    if (!mapping.subdomainHash) {
      return null;
    }

    if (mapping.domain) {
      const normalizedDomain = mapping.domain.replace(/^https?:\/\//, '').replace(/\/$/, '');
      return `https://${normalizedDomain}`;
    }

    if (mapping.tunnelUrl) {
      return mapping.tunnelUrl.startsWith('http')
        ? mapping.tunnelUrl
        : `https://${mapping.tunnelUrl.replace(/\/$/, '')}`;
    }

    return null;
  }

  private generatePlaceholderSubdomain(employeeId: string): string {
    return crypto.createHash('sha256').update(employeeId).digest('hex').slice(0, 32);
  }

  private async ensureChatMapping(employeeId: string): Promise<RemoteAccessMapping> {
    const employee = await container.resolve<{
      getAgent(id: string, options: { skipProviderHydration: boolean }): Promise<unknown>;
    }>('EmployeeManagementService').getAgent(employeeId, { skipProviderHydration: true });
    if (!employee) throw new Error('Employee profile unavailable');
    const existing = await this.getRemoteAccessMapping(employeeId);
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    const placeholder: RemoteAccessMapping = {
      employeeId,
      subdomainHash: this.generatePlaceholderSubdomain(employeeId),
      domain: '',
      enabled: false,
      isActive: false,
      createdAt: now,
      updatedAt: now,
      chatStreamPreferences: this.getDefaultChatStreamPreferences(),
      browserSnapshotsBySession: {},
      terminalSnapshotsBySession: {},
      initialMessage: null,
    };

    await this.saveMapping(placeholder);
    return placeholder;
  }

  private async anyUserHasAnywhereAccessEnabled(): Promise<boolean> {
    try {
      const systemFlag = await this.isSystemAnywhereAccessEnabled();
      if (systemFlag === false) {
        return false;
      }

      if (this.isManagedRemoteAccessRuntime()) {
        return true;
      }

      const { container } = await import('tsyringe');
      if (!container.isRegistered('UserInformationService')) {
        const fallbackUserId = await this.resolveUserRemoteAccessOwnerId();
        if (fallbackUserId) {
          const enabled = await this.getUserRemoteAccessSetting(fallbackUserId);
          if (!enabled) {
            this.log(
              'ℹ️ [RemoteAccess] UserInformationService unavailable; primary user lacks anywhere access flag'
            );
          }
          return enabled;
        }

        this.log(
          'ℹ️ [RemoteAccess] UserInformationService unavailable and no primary user resolved; treating anywhere access as disabled'
        );
        return false;
      }
      const userService = container.resolve('UserInformationService') as any;

      // Get the current user and check if they have anywhere access enabled
      const userId =
        (await this.getUserIdFromContext()) ?? (await this.getFallbackAnywhereAccessUserId());
      if (!userId) {
        return false;
      }

      const hasEnabled = await userService.hasAnywhereAccessEnabled(userId);
      if (hasEnabled) {
        return true;
      }

      const fallbackUserId = await this.getFallbackAnywhereAccessUserId();
      if (fallbackUserId && fallbackUserId !== userId) {
        return await userService.hasAnywhereAccessEnabled(fallbackUserId);
      }

      return false;
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Unable to determine anywhere access status: ${
          error instanceof Error ? error.message : error
        }`
      );
      // Treat failures as disabled so we never spawn tunnels unless the flag is confirmed on.
      return false;
    }
  }

  private async getUserIdFromContext(): Promise<string | null> {
    try {
      const { container } = await import('tsyringe');
      if (!container.isRegistered('UserInformationService')) {
        return (await this.getPrimaryUserId()) ?? (await this.getFallbackAnywhereAccessUserId());
      }
      const userService = container.resolve('UserInformationService') as any;
      if (typeof userService?.getCurrentUser === 'function') {
        const user = await userService.getCurrentUser();
        return (
          user?.id ||
          (await this.getPrimaryUserId()) ||
          (await this.getFallbackAnywhereAccessUserId())
        );
      }
      return (await this.getPrimaryUserId()) ?? (await this.getFallbackAnywhereAccessUserId());
    } catch {
      return await this.getFallbackAnywhereAccessUserId();
    }
  }

  async getUserRemoteAccessInfo(options: { repairManagedTunnel?: boolean } = {}): Promise<{
    enabled: boolean;
    tunnelUrl: string | null;
  }> {
    const userId = await this.resolveUserRemoteAccessOwnerId();
    const systemEnabled = await this.isSystemAnywhereAccessEnabled();
    const companyOrigin=selectedAccountServerOrigin();
    if (this.privateRoutePolicy) {
      const { origin, provider } = this.privateRoutePolicy;
      const reachable = provider === 'relay'
        ? this.companyRelay?.origin === origin && this.companyRelay.transport.connected
        : this.privateDevelopmentReachable;
      return { enabled: systemEnabled, tunnelUrl: systemEnabled && reachable
        ? origin + '/remote-access?deviceId=' + encodeURIComponent(await this.getRegisteredDeviceId()) : null };
    }
    if(companyOrigin && !this.privateEnvironmentOrigin())return {enabled:systemEnabled,tunnelUrl:systemEnabled&&this.companyRelay?.origin===companyOrigin&&this.companyRelay.transport.connected?companyOrigin+'/remote-access?deviceId='+encodeURIComponent(await this.getRegisteredDeviceId()):null};
    if (!systemEnabled && !this.isManagedRemoteAccessRuntime()) {
      return { enabled: false, tunnelUrl: null };
    }

    try {
      const enabled =
        this.isManagedRemoteAccessRuntime() || !userId
          ? true
          : await this.getUserRemoteAccessSetting(userId);
      if (
        options.repairManagedTunnel !== false &&
        this.isManagedRemoteAccessRuntime() &&
        enabled &&
        this.userRemoteAccessTunnel?.info?.status !== 'active'
      ) {
        await this.ensureUserRemoteAccessForOwner();
      }
      const developmentOrigin = this.privateEnvironmentOrigin();
      if (developmentOrigin) return { enabled, tunnelUrl:
        enabled && userId === this.userRemoteAccessUserId && this.privateDevelopmentReachable ? developmentOrigin : null };
      const tunnelUrl =
        this.userRemoteAccessTunnel?.info?.status === 'active'
          ? (this.userRemoteAccessTunnel.info.url ?? null)
          : null;
      return { enabled, tunnelUrl };
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to read user remote access info: ${
          error instanceof Error ? error.message : error
        }`
      );
      return { enabled: false, tunnelUrl: null };
    }
  }

  private clientRevocationRetries?: ReturnType<typeof startClientKeyRevocationRetries>;

  public markRemoteGatewayReady(state: 'initializing' | 'ready'): void {
    const isReady = state === 'ready';
    if (isReady && !this.clientRevocationRetries) {
      this.clientRevocationRetries = startClientKeyRevocationRetries(this.storageManager,
        () => this.getRegisteredDeviceId(), container.resolve(RemoteSessionService));
    }
    if (this.remoteGatewayReady !== isReady) {
      this.remoteGatewayReady = isReady;
      this.log(
        `ℹ️ [RemoteAccess] Remote MCP gateway state updated: ${isReady ? 'ready' : 'initializing'}`
      );

      // When gateway becomes ready, clear all cooldowns and initialize deferred tunnels
      if (isReady && this.workerModeEnabled) {
        this.log(
          `✅ [RemoteAccess] Gateway ready, clearing cooldowns and initializing deferred tunnels...`
        );
        // Clear all cooldowns so agents can create tunnels immediately
        this.agentTunnelCooldowns.clear();
        this.userTunnelCooldownUntil = null;
        void this.setWorkerModeEnabled(true);

        // Also trigger immediate monitor runs for any agents that already have heartbeats
        // registered but deferred their initial run because gateway wasn't ready.
        // This handles the race condition where loadMappingsFromDisk() started heartbeats
        // before gateway was ready, causing them to defer and wait 60s for next run.
        for (const employeeId of this.agentHeartbeats.keys()) {
          if (!this.agentHeartbeatInFlight.has(employeeId)) {
            this.log(`🔄 [RemoteAccess] Triggering immediate tunnel check for ${employeeId}`);
            this.agentHeartbeatInFlight.add(employeeId);
            void this.monitorAgentTunnel(employeeId)
              .catch(error => {
                console.error(`❌ [Heartbeat] Deferred monitor failed for ${employeeId}:`, error);
              })
              .finally(() => {
                this.agentHeartbeatInFlight.delete(employeeId);
              });
          }
        }

        if (this.userRemoteAccessUserId && !this.userRemoteAccessMonitorRunning) {
          this.log('🔄 [RemoteAccess] Triggering immediate user tunnel check after gateway ready');
          void this.monitorUserRemoteAccessTunnel().catch(error => {
            console.error(
              '❌ [UserRemoteAccess] Deferred monitor failed after gateway ready:',
              error
            );
          });
        }

        this.schedulePendingUserTunnelVerification();
      }
    }
  }

  private clearPendingUserTunnelVerification(): void {
    if (this.userRemoteAccessPendingVerificationTimer) {
      clearTimeout(this.userRemoteAccessPendingVerificationTimer);
      this.userRemoteAccessPendingVerificationTimer = null;
    }
  }

  private clearUserTunnelRecoveryTimer(): void {
    if (this.userRemoteAccessRecoveryTimer) {
      clearTimeout(this.userRemoteAccessRecoveryTimer);
      this.userRemoteAccessRecoveryTimer = null;
    }
  }

  private scheduleUserRemoteAccessConnectorRecovery(
    reason: string,
    delayMs = USER_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS
  ): void {
    if (!this.remoteInfraConfig.features.tunnelsEnabled || !this.userRemoteAccessUserId) {
      return;
    }

    if (this.userRemoteAccessRecoveryTimer) {
      verboseLog(
        `⏳ [UserRemoteAccess] Connector recovery already scheduled; latest reason: ${reason}`
      );
      return;
    }

    this.clearUserTunnelCooldown();
    this.userRemoteAccessPendingReachabilityVerification = true;
    this.logUserTunnelDiagnostics('connector-recovery-scheduled', { reason, delayMs });
    this.schedulePendingUserTunnelVerification();

    this.userRemoteAccessRecoveryTimer = setTimeout(() => {
      this.userRemoteAccessRecoveryTimer = null;

      if (!this.userRemoteAccessUserId) {
        return;
      }

      this.log(`🔁 [UserRemoteAccess] Recovering named tunnel connector after: ${reason}`);
      void this.monitorUserRemoteAccessTunnel()
        .catch(error => {
          console.error('❌ [UserRemoteAccess] Connector recovery failed:', error);
        })
        .finally(() => {
          if (this.userRemoteAccessPendingReachabilityVerification && this.userRemoteAccessUserId) {
            this.scheduleUserRemoteAccessConnectorRecovery(
              `pending verification still unresolved after recovery attempt (${reason})`,
              USER_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS
            );
          }
        });
    }, delayMs);
    this.userRemoteAccessRecoveryTimer.unref?.();
  }

  private schedulePendingUserTunnelVerification(): void {
    if (!this.userRemoteAccessPendingReachabilityVerification) {
      this.clearPendingUserTunnelVerification();
      return;
    }

    if (this.userRemoteAccessPendingVerificationTimer) {
      return;
    }

    this.userRemoteAccessPendingVerificationTimer = setTimeout(() => {
      this.userRemoteAccessPendingVerificationTimer = null;

      if (!this.userRemoteAccessPendingReachabilityVerification) {
        return;
      }

      if (!this.remoteGatewayReady) {
        this.schedulePendingUserTunnelVerification();
        return;
      }

      if (!this.userRemoteAccessMonitorRunning) {
        void this.monitorUserRemoteAccessTunnel().catch(error => {
          console.error('❌ [UserRemoteAccess] Pending verification monitor failed:', error);
        });
      }
    }, USER_REMOTE_ACCESS_PENDING_VERIFICATION_RETRY_MS);
    this.userRemoteAccessPendingVerificationTimer.unref?.();
  }

  public isRemoteGatewayReady(): boolean {
    return this.remoteGatewayReady;
  }

  // Agent remote status tracking
  private agentStatus: Map<string, AgentRemoteStatus> = new Map();
  private statusOfflineTimeoutMs = 90000; // 90 seconds

  // Agent-specific Express app management
  private agentExpressApps: Map<string, AgentRouterInfo> = new Map(); // employeeId -> router info

  // OAuth access token for authentication
  private accessToken?: string;

  private publicChatSessions = this.sharedRuntimeState.publicChatSessions;
  private publicChatSessionOwners = this.sharedRuntimeState.publicChatSessionOwners;
  private publicChatEmailChallenges = this.sharedRuntimeState.publicChatEmailChallenges;
  private publicChatLoginLinks = this.sharedRuntimeState.publicChatLoginLinks;
  private publicChatEmailCodeSecret = crypto.randomBytes(32).toString('hex');
  private ensuringUserRemoteAccess: Promise<void> | null = null;
  private readonly publicChatSessionsPersistencePath: string;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    super();
    // Use storage manager for remote access configs


    // Initialize tunnel configuration. Supervised managed generations must expose the
    // stable supervisor port so public traffic preserves generation-aware routing.
    const configuredGatewayPort = this.getUserRemoteAccessTunnelPort();

    this.tunnelConfig = {
      localPort: configuredGatewayPort,
      debug: process.env.NODE_ENV === 'development',
    };

    // Initialize domain verification configuration using the API subdomain
    this.publicChatSessionsPersistencePath = path.join(
      this.storageManager.userDataPath,
      PUBLIC_CHAT_SESSIONS_PERSISTENCE_RELATIVE_PATH
    );

    verboseLog(`🚀 [RemoteAccess] Initializing RemoteAccessService...`);
    verboseLog(`🔧 [RemoteAccess] Management service base URL: ${this.managementServiceUrl}`);
    verboseLog(
      `🔧 [RemoteAccess] Provider: ${this.remoteInfraConfig.providerId} | Tunnels: ${
        this.remoteInfraConfig.features.tunnelsEnabled
          ? this.remoteInfraConfig.tunnelProviderId
          : 'disabled'
      }`
    );
    verboseLog(
      `🔧 [RemoteAccess] Remote features -> access: ${
        this.remoteInfraConfig.features.remoteAccessEnabled
      }, publicChat: ${this.remoteInfraConfig.features.publicChatEnabled}, remoteMcp: ${this.remoteInfraConfig.features.remoteMcpEnabled}`
    );
    this.loadPersistedPublicChatSessionsFromDisk();
    this.initializeTunnelEventHandlers();
  }

  /** Registration names depend on the initialized employee profile service. */
  startAfterEmployeeInitialization(): void {
    if (process.env.AGLIT_REMOTE_ACCESS_SKIP_AUTO_INIT !== '1') {
      void this.loadMappingsFromDisk();
      void this.refreshWorkerModeFromSettings()
        .then(enabled => {
          if (enabled) {
            return this.ensureUserRemoteAccessForOwner();
          }
          return undefined;
        })
        .catch(error => {
          console.warn(
            '⚠️ [RemoteAccess] Unable to initialize worker mode from settings:',
            error instanceof Error ? error.message : error
          );
        });
    }
  }

  private createTunnelProvider(): TunnelProvider | null {
    if (!this.remoteInfraConfig.features.tunnelsEnabled) {
      return null;
    }

    const providerId = this.remoteInfraConfig.tunnelProviderId;
    switch (providerId) {
      case 'trycloudflare':
        return new TryCloudflareTunnelProvider({
          binaryName: this.remoteInfraConfig.tunnelBinaryName,
          binaryPathCandidates: this.remoteInfraConfig.tunnelBinaryPathCandidates,
          logger: {
            log: (message: string) => this.log(`🌐 [CloudflareNamedTunnel] ${message}`),
            warn: (...args: any[]) => console.warn('[CloudflareNamedTunnel]', ...args),
            error: (...args: any[]) => console.error('[CloudflareNamedTunnel]', ...args),
            debug: (message: string) => this.debug(`🌐 [CloudflareNamedTunnel] ${message}`),
          },
        });
      case 'disabled':
        return null;
      default:
        console.warn(
          `⚠️ [RemoteAccess] Tunnel provider "${providerId}" is not implemented. Tunnels will be disabled.`
        );
        return null;
    }
  }

  private getTunnelProviderOrThrow(): TunnelProvider {
    if (!this.remoteInfraConfig.features.tunnelsEnabled || !this.tunnelProvider) {
      throw new Error('Tunnel provider is not available in the current configuration');
    }
    return this.tunnelProvider;
  }

  private tunnelProviderLabel(): string {
    return this.tunnelProvider?.displayName ?? 'Tunnel';
  }

  /**
   * Get the port the Remote Access Server listens on for this runtime process.
   */
  private getRemoteAccessServerPort(): number {
    // Use REMOTE_ACCESS_SERVER_PORT (the tunnel points directly to this)
    return parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  }

  /**
   * Get the local port Cloudflare should use for device-level Anywhere Access.
   * In supervised generations this must be the stable supervisor, not the
   * generation's private remote server port, so deploys can keep old sessions
   * pinned while new sessions move to the promoted generation.
   */
  private getUserRemoteAccessTunnelPort(): number {
    const supervisorPort = parseInt(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT || '', 10);
    if (
      process.env.AGLIT_SUPERVISED_GENERATION === '1' &&
      Number.isFinite(supervisorPort) &&
      supervisorPort > 0
    ) {
      return supervisorPort;
    }
    return this.getRemoteAccessServerPort();
  }

  private extractTunnelUrlFromOutput(output: string, provider: TunnelProvider): string | null {
    const candidates: string[] = [];

    for (const pattern of provider.urlPatterns) {
      const globalFlags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
      const regex = new RegExp(pattern.source, globalFlags);
      let match: RegExpExecArray | null;

      while ((match = regex.exec(output)) !== null) {
        const rawCandidate = typeof match[1] === 'string' ? match[1] : match[0];
        if (typeof rawCandidate === 'string' && rawCandidate.trim().length > 0) {
          candidates.push(rawCandidate.trim());
        }
      }
    }

    for (const candidate of candidates) {
      if (this.isValidTunnelUrlCandidate(candidate, provider)) {
        return candidate;
      }
    }

    return null;
  }

  private isValidTunnelUrlCandidate(candidate: string, provider: TunnelProvider): boolean {
    if (typeof provider.isManagedHostname !== 'function') {
      return true;
    }

    try {
      const normalizedCandidate = provider.normalizeUrl(candidate);
      const parsed = new URL(
        normalizedCandidate.startsWith('http')
          ? normalizedCandidate
          : `https://${normalizedCandidate}`
      );
      return provider.isManagedHostname(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  private get domainRoot(): string {
    return this.remoteInfraConfig.domainRoot;
  }

  private buildStableDomain(subdomainHash: string): string {
    return `${subdomainHash}.${this.domainRoot}`;
  }

  private buildStableUrl(subdomainHash: string): string {
    return `https://${this.buildStableDomain(subdomainHash)}`;
  }

  private get domainSuffix(): string {
    return `.${this.domainRoot}`;
  }

  private isTemporaryTunnelUrl(_url: string | null | undefined): boolean {
    return false;
  }

  getDevelopmentEmployeeName(): string | undefined {
    const hostname = this.remoteInfraConfig.appHostname;
    const environment = hostname === 'staging.aglit.ai' ? 'Staging' :
      ['console.aglit.app', 'dev.aglit.ai'].includes(hostname) ? 'Dev' : undefined;
    if (!environment) return;
    const origin = this.privateEnvironmentOrigin();
    if (!origin) return;
    const machine = new URL(origin).hostname.split('.')[0];
    return `${machine[0].toUpperCase()}${machine.slice(1)} (${environment})`;
  }

  private privateEnvironmentOrigin(): string | null {
    const raw = process.env.AGLIT_PRIVATE_TAILSCALE_ORIGIN || process.env.AGLIT_DEV_TAILSCALE_ORIGIN;
    if (!raw) return null;
    if (process.env.AGLIT_PRIVATE_TAILSCALE_ORIGIN && process.env.AGLIT_DEV_TAILSCALE_ORIGIN &&
        process.env.AGLIT_PRIVATE_TAILSCALE_ORIGIN !== process.env.AGLIT_DEV_TAILSCALE_ORIGIN)
      throw new Error('Conflicting private device transport origins');
    if (this.remoteInfraConfig.appHostname === 'staging.aglit.ai') {
      const identity = require('../../../../shared/desktop-environment.cjs').packagedDescriptor();
      const profile = process.env.AGLIT_USER_DATA_PATH;
      const accountOrigin = selectedAccountServerOrigin();
      // Electron initialization already validates the original environment profile/receipt.
      // An origin variable or a source process alone cannot admit a Staging package.
      if (process.env.NODE_ENV !== 'production' || identity?.environment !== 'staging' ||
          identity.appOrigin !== 'https://staging.aglit.ai' ||
          (accountOrigin && accountOrigin !== identity.appOrigin) || !profile ||
          fs.realpathSync(profile) !== this.storageManager.userDataPath)
        throw new Error('Original packaged Staging profile required');
    } else {
      if (process.env.NODE_ENV !== 'development' || !['console.aglit.app', 'dev.aglit.ai'].includes(this.remoteInfraConfig.appHostname))
        throw new Error('Private device transport requires the local Dev or packaged Staging environment');
      const receipt = require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
      if (!receipt || receipt.profile !== this.storageManager.userDataPath)
        throw new Error('Original source development profile required');
    }
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      throw new Error('Verified HTTPS Tailscale Serve origin required');
    return url.origin;
  }

  public async signPrivateRouteChallenge(origin: string, nonce: string): Promise<string | null> {
    if (this.privateRoutePolicy?.provider !== 'tailscale' || this.localTailscaleOrigin !== origin) return null;
    const { privateKey } = await this.getOrGenerateAppRSAKeypair();
    return crypto.sign('RSA-SHA256', Buffer.from(JSON.stringify(['aglit-device-route-v1', origin, nonce])), privateKey).toString('base64');
  }

  private async discoverSharedRelayPolicy(userId: string): Promise<RemoteAccessService['privateRoutePolicy']> {
    const origin = new URL(this.managementServiceUrl).origin;
    if (new URL(origin).protocol !== 'https:') return null;
    const route = GENERATED_PUBLIC_API_ROUTE_SPECS['/devices/relay'];
    const path = (route.target === 'api' ? '/api' : '') + route.pathTemplate;
    const { sharedRelayProtocol } = require('../../../../../host-setup-shared/src/remote-relay/connector.cjs');
    try {
      const device = await this.getRegisteredDeviceInfo();
      const key = await this.getOrGenerateAppRSAKeypair();
      const fetchImpl = (await getFetch()) as typeof fetch;
      const probe = () => signedManagedDeviceRequest({
        baseUrl: origin, path, method: 'GET', deviceId: device.deviceId, privateKey: key.privateKey,
        timeoutMs: 5000,
        fetchImpl: (url, options) => {
          const headers = new Headers(options?.headers);
          headers.set('sec-websocket-protocol', sharedRelayProtocol);
          return fetchImpl(url, { ...options, headers });
        },
      });
      let result;
      try { result = await probe(); }
      catch (error) {
        // A new or transferred device may need to refresh enrollment first.
        if (![401, 428].includes((error as { status?: number }).status ?? 0) ||
            !await this.isSystemAnywhereAccessEnabled() || !await this.getUserRemoteAccessSetting(userId)) return null;
        this.userRemoteAccessRegistrationSignature = null;
        await this.refreshUserRemoteAccessDevice(userId);
        result = await probe();
      }
      if (result.sharedRelay === true && origin === new URL(this.managementServiceUrl).origin &&
          device.deviceId === await this.getRegisteredDeviceId())
        return { origin, provider: 'relay', shared: true };
    } catch {
      // An unselected device retains its existing private route.
    }
    return null;
  }

  getTeamPeerTailscalePolicy() {
    const policy = this.privateRoutePolicy;
    return policy?.provider === 'tailscale' &&
      policy.origin === new URL(this.managementServiceUrl).origin ? policy : null;
  }

  private async discoverPrivateRoutePolicy(): Promise<RemoteAccessService['privateRoutePolicy']> {
    const origin = new URL(this.managementServiceUrl).origin;
    if (new URL(origin).protocol !== 'https:') return null;
    const fetchImpl = await getFetch();
    const response = await fetchImpl(origin + '/auth/providers', {
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const { deploymentMode, workerIdentityPublicKey, deviceTransport } = await response.json() as {
      deploymentMode?: string;
      workerIdentityPublicKey?: string;
      deviceTransport?: {provider: string; tailnet: string; port: number};
    };
    if (origin !== new URL(this.managementServiceUrl).origin) throw Error('Account server changed during transport discovery');
    if (!selectedAccountServerOrigin() && this.canDiscoverPrivateEnvironmentTransport() && deploymentMode === 'self-hosted') {
      setDefaultPrivateWorkerIdentityPublicKey(workerIdentityPublicKey);
    }
    if (deploymentMode === 'self-hosted' && deviceTransport?.provider === 'relay')
      return { origin, provider: 'relay' };
    if (deviceTransport?.provider === 'cloudflare' || deviceTransport?.provider === 'custom')
      return {origin, provider: deviceTransport.provider};
    if (deviceTransport?.provider !== 'tailscale') return null;
    if (!/^[a-z0-9-]+\.ts\.net$/.test(deviceTransport.tailnet) ||
        ![8446, 9443].includes(deviceTransport.port)) throw Error('Invalid Tailscale policy from the selected Aglit server');
    return { origin, provider: 'tailscale', tailnet: deviceTransport.tailnet, port: deviceTransport.port };
  }

  private async enablePrivateRouteAccess(userId: string, policy: NonNullable<RemoteAccessService['privateRoutePolicy']>): Promise<string> {
    let phase = 'access-setting';
    try {
      if (!await this.getUserRemoteAccessSetting(userId)) throw Error('Anywhere Access is disabled for this user');
      phase = 'subscription';
      await this.assertAnywhereAccessSubscription(userId);
      phase = 'local-server';
      await this.ensureRemoteChatServer();
      phase = 'device-registration';
      await this.refreshUserRemoteAccessDevice(userId);
      this.userRemoteAccessUserId = userId;
      this.privateDevelopmentReachable = false;
      phase = 'device-identity';
      const deviceId = await this.getRegisteredDeviceId();
      if (policy.provider === 'tailscale') {
        phase = 'tailscale-transport';
        const {ensureTailscaleTransport} = require('../../../../shared/tailscale-private-transport.cjs');
        const {origin} = await ensureTailscaleTransport({tailnet: policy.tailnet, port: policy.port, remotePort: this.getUserRemoteAccessTunnelPort()});
        if (this.privateRoutePolicy?.origin !== policy.origin) throw Error('The Aglit account server changed during Tailscale setup');
        this.localTailscaleOrigin = origin;
        phase = 'device-key';
        const {privateKey} = await this.getOrGenerateAppRSAKeypair();
        phase = 'device-route-verification';
        const result = await signedManagedDeviceRequest({
          baseUrl: policy.origin, path: '/api/subdomains/device-health', method: 'POST',
          deviceId, privateKey, body: {origin}, fetchImpl: (await getFetch()) as typeof fetch, timeoutMs: 12000,
        }) as {success?: boolean};
        if (result.success !== true) throw Error('The Aglit server could not verify this Tailscale route');
      }
      phase = 'registered-route-health';
      if (!await this.checkRegisteredDeviceHealth() || this.privateRoutePolicy?.origin !== policy.origin)
        throw Error('The configured device route could not be reached from the Aglit server');
      this.privateDevelopmentReachable = true;
      this.privateRouteVerifiedAt = Date.now();
      if (this.privateRouteFailedPhase) {
        console.info('[RemoteAccess] Private route restored', {after: this.privateRouteFailedPhase});
        if (policy.provider === 'tailscale') {
          void import('./team-security').then(({recoverTeamSecurity}) =>
            recoverTeamSecurity(this.storageManager, deviceId, true)).catch(() => undefined);
        }
      }
      this.privateRouteFailedPhase = null;
      if (!this.userRemoteAccessHeartbeat) this.startUserRemoteAccessHeartbeat();
      return policy.origin + '/remote-access?deviceId=' + encodeURIComponent(deviceId);
    } catch (error) {
      // The heartbeat is the retry loop (every 15 s): keep it running after a failed start,
      // otherwise one failure at app launch leaves the device unreachable until restart.
      this.privateRouteFailedPhase = phase;
      if (phase !== 'access-setting') {
        this.userRemoteAccessUserId ??= userId;
        if (!this.userRemoteAccessHeartbeat) this.startUserRemoteAccessHeartbeat();
      }
      // Phase plus a masked reason: URLs, emails, ids and long tokens are removed.
      const reason = error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '<url>')
        .replace(/\S+@\S+/g, '<email>').replace(/[A-Za-z0-9_-]{20,}/g, '<id>').slice(0, 160) : typeof error;
      console.error('[RemoteAccess] Private route startup failed', {phase, name: error instanceof Error ? error.name : typeof error,
        status: (error as {status?: unknown})?.status ?? (error as {statusCode?: unknown})?.statusCode, reason});
      throw error;
    }
  }

  /** Publish a short verified window before the native updater stops this listener. */
  public async announceDesktopUpdate(signal: AbortSignal): Promise<void> {
    if (!this.userRemoteAccessUserId) return;
    const target = new URL('devices/heartbeat', `${this.managementServiceUrl.replace(/\/+$/, '')}/`);
    const deviceId = await this.getRegisteredDeviceId();
    signal.throwIfAborted();
    const { privateKey } = readManagedDeviceIdentity(this.storageManager.userDataPath, deviceId);
    const fetchImpl = await getFetch() as typeof fetch;
    signal.throwIfAborted();
    await signedManagedDeviceRequest({
      baseUrl: target.origin,
      path: target.pathname,
      method: 'POST',
      deviceId,
      privateKey,
      body: { runtimeStatus: 'desktop_updating' },
      fetchImpl: (input, init) => fetchImpl(input, { ...init, signal: init?.signal
        ? AbortSignal.any([signal, init.signal]) : signal }),
      timeoutMs: 1_500,
    });
    console.info('[ComputerUseUpdate] Relay acknowledged planned restart');
  }

  public async readDeviceTransportStatus() {
    const settings = await this.resolveSystemSettingsService();
    const { enableAnywhereAccess, remoteAccessDeviceId } = await settings?.getSettings() ?? {};
    const origin = new URL(this.managementServiceUrl).origin;
    if (enableAnywhereAccess !== true || !remoteAccessDeviceId) {
      return { origin, status: enableAnywhereAccess === true ? 'unregistered' : 'disabled', route: null };
    }
    try {
      const { privateKey } = readManagedDeviceIdentity(this.storageManager.userDataPath, remoteAccessDeviceId);
      const result = await this.probeRegisteredDeviceHealth(remoteAccessDeviceId, privateKey);
      const current = await settings?.getSettings();
      if (origin !== new URL(this.managementServiceUrl).origin || current?.enableAnywhereAccess !== true ||
          current.remoteAccessDeviceId !== remoteAccessDeviceId) {
        return { origin, status: 'unavailable', route: null };
      }
      const routes = ['shared-relay', 'reverse-relay', 'local', 'tailscale', 'direct-http', 'private-tunnel'];
      return { origin, status: result.success ? 'reachable' : 'unreachable',
        route: result.success && typeof result.route === 'string' && routes.includes(result.route) ? result.route : null };
    } catch {
      return { origin, status: 'unavailable', route: null };
    }
  }

  private async checkRegisteredDeviceHealth(): Promise<boolean> {
    const registeredDevice = await this.getRegisteredDeviceInfo();
    const key = await this.getOrGenerateAppRSAKeypair();
    return (await this.probeRegisteredDeviceHealth(registeredDevice.deviceId, key.privateKey)).success === true;
  }

  private async probeRegisteredDeviceHealth(deviceId: string, privateKey: string) {
    const route = GENERATED_PUBLIC_API_ROUTE_SPECS['/subdomains/device-health'].pathTemplate;
    const target = new URL(route.replace(/^\//, ''), `${this.managementServiceUrl.replace(/\/+$/, '')}/`);
    const environment = target.origin === 'https://dev.aglit.ai' ? 'Dev'
      : target.origin === 'https://staging.aglit.ai' ? 'Staging' : undefined;
    const at = Date.now();
    const start = performance.now();
    const record = (outcome: Parameters<typeof recordOperationsDeviceProbe>[3], status?: number) => {
      if (environment) void recordOperationsDeviceProbe(environment, at, Math.round(performance.now() - start), outcome, status);
    };
    try {
      const result = await signedManagedDeviceRequest({
        baseUrl: target.origin, path: target.pathname, method: 'GET',
        deviceId, privateKey,
        fetchImpl: (await getFetch()) as typeof fetch, timeoutMs: TUNNEL_HEALTH_CHECK_TIMEOUT_MS,
      }) as { success?: boolean; route?: unknown };
      record(result.success === true ? 'healthy' : 'unhealthy');
      return { success: result.success === true, route: result.route };
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      record(status ? 'http_error' : error instanceof Error && /timed out|timeout/i.test(error.message) ? 'timeout' : 'network_error', status);
      return { success: false, route: null };
    }
  }

  private isManagedTunnelHostname(hostname: string): boolean {
    if (!this.tunnelProvider) {
      return false;
    }

    if (typeof this.tunnelProvider.isManagedHostname === 'function') {
      return this.tunnelProvider.isManagedHostname(hostname.toLowerCase());
    }

    return false;
  }

  private getDefaultChatStreamPreferences(): ChatStreamPreferences {
    return {
      showBrowserStream: true,
      showTerminalStream: true,
      hideToolUse: false,
    };
  }

  private normalizeChatPreferences(
    preferences?: Partial<ChatStreamPreferences> | null
  ): ChatStreamPreferences {
    const defaults = this.getDefaultChatStreamPreferences();
    if (!preferences) {
      return defaults;
    }

    return {
      showBrowserStream:
        typeof preferences.showBrowserStream === 'boolean'
          ? preferences.showBrowserStream
          : defaults.showBrowserStream,
      showTerminalStream:
        typeof preferences.showTerminalStream === 'boolean'
          ? preferences.showTerminalStream
          : defaults.showTerminalStream,
      hideToolUse:
        typeof preferences.hideToolUse === 'boolean'
          ? preferences.hideToolUse
          : defaults.hideToolUse,
    };
  }

  private normalizePublicAuthMode(_authMode: unknown): PublicChatAuthMode {
    // API-key access is retired; every published agent uses email sign-in.
    return 'email';
  }

  private normalizePublicAllowedEmailPatterns(patterns: unknown): string[] {
    if (!Array.isArray(patterns)) {
      return [];
    }
    const exactEmailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const domainWildcardRe = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
    const unique = new Set<string>();
    for (const raw of patterns) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim().toLowerCase();
      if (!trimmed) {
        continue;
      }
      if (!exactEmailRe.test(trimmed) && !domainWildcardRe.test(trimmed)) {
        continue;
      }
      unique.add(trimmed);
    }
    return Array.from(unique);
  }

  private getPublicChatSessionTtlMs(authMode: PublicChatAuthMode): number {
    return authMode === 'email' ? PUBLIC_CHAT_EMAIL_SESSION_TTL_MS : PUBLIC_CHAT_SESSION_TTL_MS;
  }

  createPublicChatEmailSession(
    employeeId: string,
    authenticatedEmail: string,
    options?: {
      
      ttlMs?: number;
      deviceId?: string | null;
    }
  ): { sessionId: string; expiresAt: number } {
    const trimmedEmployeeId = employeeId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();

    if (!trimmedEmployeeId) {
      throw new Error('Agent ID is required to create a public chat session');
    }
    if (!normalizedEmail) {
      throw new Error('Email is required to create a public chat session');
    }

    this.pruneExpiredPublicChatSessions(trimmedEmployeeId);

    const sessionMap = this.getOrCreatePublicChatSessionMap(trimmedEmployeeId);
    if (sessionMap.size >= PUBLIC_CHAT_SESSION_MAX_PER_AGENT) {
      this.evictOldestPublicChatSession(sessionMap);
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const ttlMs =
      typeof options?.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : this.getPublicChatSessionTtlMs('email');
    const expiresAt = now + ttlMs;

    sessionMap.set(sessionId, {
      sessionId,
      employeeId: trimmedEmployeeId,
      deviceId: options?.deviceId?.trim() || null,
      authMode: 'email',
      authenticatedEmail: normalizedEmail,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    });

    console.log('[RemoteAccessService] Created public chat email session', {
      instanceId: this.debugInstanceId,
      employeeId: trimmedEmployeeId,
      sessionIdPreview: sessionId.slice(0, 12),
      deviceId: options?.deviceId?.trim() || null,
      authenticatedEmail: normalizedEmail,
    });
    this.persistPublicChatSessionsToDisk();

    return { sessionId, expiresAt };
  }

  createPublicChatLoginLink(
    employeeId: string,
    sessionId: string,
    authenticatedEmail: string,
    options?: { ttlMs?: number }
  ): { token: string; expiresAt: number } {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedSessionId = sessionId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();

    if (!trimmedEmployeeId || !trimmedSessionId) {
      throw new Error('Agent ID and session ID are required to create a public chat login link');
    }
    if (!normalizedEmail) {
      throw new Error('Email is required to create a public chat login link');
    }

    this.pruneExpiredPublicChatLoginLinks(trimmedEmployeeId);

    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const ttlMs =
      typeof options?.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : PUBLIC_CHAT_SESSION_TTL_MS;
    const expiresAt = now + ttlMs;
    const linkMap = this.getOrCreatePublicChatLoginLinkMap(trimmedEmployeeId);

    linkMap.set(token, {
      token,
      employeeId: trimmedEmployeeId,
      sessionId: trimmedSessionId,
      authenticatedEmail: normalizedEmail,
      createdAt: now,
      expiresAt,
    });

    return { token, expiresAt };
  }

  consumePublicChatLoginLink(
    employeeId: string,
    token: string,
    requestedSessionId?: string | null
  ): { sessionId: string; authenticatedEmail: string; expiresAt: number } | null {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedToken = token?.trim();
    const trimmedRequestedSessionId = requestedSessionId?.trim() || null;

    if (!trimmedEmployeeId || !trimmedToken) {
      return null;
    }

    this.pruneExpiredPublicChatLoginLinks(trimmedEmployeeId);
    const linkMap = this.publicChatLoginLinks.get(trimmedEmployeeId);
    const link = linkMap?.get(trimmedToken);
    if (!link) {
      return null;
    }

    linkMap?.delete(trimmedToken);

    if (link.expiresAt <= Date.now()) {
      return null;
    }

    if (trimmedRequestedSessionId && link.sessionId !== trimmedRequestedSessionId) {
      return null;
    }

    return {
      sessionId: link.sessionId,
      authenticatedEmail: link.authenticatedEmail,
      expiresAt: link.expiresAt,
    };
  }

  createPublicChatEmailChallenge(
    employeeId: string,
    authenticatedEmail: string
  ): { code: string; expiresAt: number } {
    const trimmedEmployeeId = employeeId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();
    if (!trimmedEmployeeId) {
      throw new Error('Agent ID is required to create an email challenge');
    }
    if (!normalizedEmail) {
      throw new Error('Email is required to create an email challenge');
    }

    this.pruneExpiredPublicChatEmailChallenges(trimmedEmployeeId);

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const now = Date.now();
    const expiresAt = now + PUBLIC_CHAT_EMAIL_CHALLENGE_TTL_MS;
    const challengeMap = this.getOrCreatePublicChatEmailChallengeMap(trimmedEmployeeId);
    challengeMap.set(normalizedEmail, {
      employeeId: trimmedEmployeeId,
      email: normalizedEmail,
      codeHash: this.hashPublicChatEmailCode(trimmedEmployeeId, normalizedEmail, code),
      createdAt: now,
      expiresAt,
      attempts: 0,
    });
    return { code, expiresAt };
  }

  verifyPublicChatEmailChallenge(
    employeeId: string,
    authenticatedEmail: string,
    code: string
  ): boolean {
    const trimmedEmployeeId = employeeId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();
    const trimmedCode = code?.trim();
    if (!trimmedEmployeeId || !normalizedEmail || !trimmedCode) {
      return false;
    }

    const challengeMap = this.publicChatEmailChallenges.get(trimmedEmployeeId);
    if (!challengeMap) {
      return false;
    }
    const challenge = challengeMap.get(normalizedEmail);
    if (!challenge) {
      return false;
    }

    if (challenge.expiresAt <= Date.now()) {
      challengeMap.delete(normalizedEmail);
      return false;
    }

    challenge.attempts += 1;
    if (!PUBLIC_CHAT_EMAIL_CODE_RE.test(trimmedCode)) {
      if (challenge.attempts >= PUBLIC_CHAT_EMAIL_CHALLENGE_MAX_ATTEMPTS) {
        challengeMap.delete(normalizedEmail);
      }
      return false;
    }

    const expectedHash = this.hashPublicChatEmailCode(trimmedEmployeeId, normalizedEmail, trimmedCode);
    const isMatch =
      expectedHash.length === challenge.codeHash.length &&
      crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(challenge.codeHash));
    if (!isMatch) {
      if (challenge.attempts >= PUBLIC_CHAT_EMAIL_CHALLENGE_MAX_ATTEMPTS) {
        challengeMap.delete(normalizedEmail);
      }
      return false;
    }

    challengeMap.delete(normalizedEmail);
    return true;
  }

  validatePublicChatSession(
    employeeId: string,
    sessionId: string
  ): {
    authMode: PublicChatAuthMode;
    authenticatedEmail: string | null;
    deviceId?: string | null;
    expiresAt: number;
  } | null {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedEmployeeId || !trimmedSessionId) {
      return null;
    }

    let sessionMap = this.publicChatSessions.get(trimmedEmployeeId);
    let session = sessionMap?.get(trimmedSessionId);
    if (!session) {
      this.loadPersistedPublicChatSessionsFromDisk();
      sessionMap = this.publicChatSessions.get(trimmedEmployeeId);
      session = sessionMap?.get(trimmedSessionId);
    }
    if (!session) {
      return null;
    }

    if (session.expiresAt <= Date.now()) {
      sessionMap?.delete(trimmedSessionId);
      this.persistPublicChatSessionsToDisk();
      return null;
    }

    session.lastUsedAt = Date.now();
    this.persistPublicChatSessionsToDisk();
    return {
      authMode: session.authMode,
      authenticatedEmail: session.authenticatedEmail ?? null,
      deviceId: session.deviceId ?? null,
      expiresAt: session.expiresAt,
    };
  }

  validatePublicChatSessionByDeviceId(
    deviceId: string,
    sessionId: string
  ): {
    employeeId: string;
    authMode: PublicChatAuthMode;
    authenticatedEmail: string | null;
    deviceId?: string | null;
    expiresAt: number;
  } | null {
    const trimmedDeviceId = deviceId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedDeviceId || !trimmedSessionId) {
      return null;
    }

    const resolveFromMaps = () => {
      for (const [employeeId, sessionMap] of this.publicChatSessions.entries()) {
        const session = sessionMap.get(trimmedSessionId);
        if (!session) {
          continue;
        }
        if ((session.deviceId?.trim() || '') !== trimmedDeviceId) {
          continue;
        }
        if (session.expiresAt <= Date.now()) {
          sessionMap.delete(trimmedSessionId);
          this.persistPublicChatSessionsToDisk();
          return null;
        }

        session.lastUsedAt = Date.now();
        this.persistPublicChatSessionsToDisk();
        return {
          employeeId,
          authMode: session.authMode,
          authenticatedEmail: session.authenticatedEmail ?? null,
          deviceId: session.deviceId ?? null,
          expiresAt: session.expiresAt,
        };
      }
      return null;
    };

    const inMemory = resolveFromMaps();
    if (inMemory) {
      return inMemory;
    }

    this.loadPersistedPublicChatSessionsFromDisk();
    return resolveFromMaps();
  }

  

  

  resolvePublicChatSessionEmployeeId(
    preferredEmployeeId: string | null | undefined,
    sessionId: string | null | undefined
  ): string | null {
    const trimmedSessionId = sessionId?.trim();
    if (!trimmedSessionId) {
      return null;
    }

    const trimmedPreferredEmployeeId = preferredEmployeeId?.trim() || null;
    if (trimmedPreferredEmployeeId) {
      const preferredSession = this.validatePublicChatSession(
        trimmedPreferredEmployeeId,
        trimmedSessionId
      );
      if (preferredSession) {
        return trimmedPreferredEmployeeId;
      }
    }

    for (const [employeeId, sessionMap] of this.publicChatSessions.entries()) {
      if (trimmedPreferredEmployeeId && employeeId === trimmedPreferredEmployeeId) {
        continue;
      }
      const session = sessionMap.get(trimmedSessionId);
      if (!session) {
        continue;
      }
      if (session.expiresAt <= Date.now()) {
        sessionMap.delete(trimmedSessionId);
        continue;
      }
      const now = Date.now();
      session.lastUsedAt = now;
      if (session.authMode !== 'email') {
        session.expiresAt = now + this.getPublicChatSessionTtlMs(session.authMode);
      }
      return employeeId;
    }

    return trimmedPreferredEmployeeId;
  }

  createPublicChatSessionOwner(employeeId: string, sessionId: string): string {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedEmployeeId || !trimmedSessionId) {
      throw new Error('Agent ID and session ID are required to create a public session owner');
    }

    this.pruneExpiredPublicChatSessionOwners(trimmedEmployeeId);

    const ownerMap = this.getOrCreatePublicChatSessionOwnerMap(trimmedEmployeeId);
    const now = Date.now();
    const expiresAt = now + PUBLIC_CHAT_SESSION_OWNER_TTL_MS;

    const existing = ownerMap.get(trimmedSessionId);
    if (existing && existing.expiresAt > now) {
      existing.lastUsedAt = now;
      existing.expiresAt = expiresAt;
      return existing.ownerToken;
    }

    const ownerToken = crypto.randomBytes(32).toString('hex');

    ownerMap.set(trimmedSessionId, {
      sessionId: trimmedSessionId,
      employeeId: trimmedEmployeeId,
      ownerToken,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    });

    return ownerToken;
  }

  validatePublicChatSessionOwner(employeeId: string, sessionId: string, ownerToken: string): boolean {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedSessionId = sessionId?.trim();
    const trimmedOwnerToken = ownerToken?.trim();

    if (!trimmedEmployeeId || !trimmedSessionId || !trimmedOwnerToken) {
      return false;
    }

    const ownerMap = this.publicChatSessionOwners.get(trimmedEmployeeId);
    if (ownerMap) {
      const owner = ownerMap.get(trimmedSessionId);
      if (owner) {
        if (owner.expiresAt <= Date.now()) {
          ownerMap.delete(trimmedSessionId);
        } else if (owner.ownerToken === trimmedOwnerToken) {
          owner.lastUsedAt = Date.now();
          return true;
        }
      }
    } else {
      console.warn('[RemoteAccessService] validatePublicChatSessionOwner: no owner map for agent', {
        employeeId: trimmedEmployeeId,
        sessionId: trimmedSessionId,
        knownAgents: Array.from(this.publicChatSessionOwners.keys()),
      });
    }

    // Public remote pages can legitimately render assets for the same chat session under a
    // different execution agent (for example root-agent generated tool evidence). In that case,
    // accept the session owner token if it matches the same session across any agent owner map.
    for (const [ownerEmployeeId, agentOwnerMap] of this.publicChatSessionOwners.entries()) {
      if (ownerEmployeeId === trimmedEmployeeId) {
        continue;
      }
      const crossAgentOwner = agentOwnerMap.get(trimmedSessionId);
      if (!crossAgentOwner) {
        continue;
      }
      if (crossAgentOwner.expiresAt <= Date.now()) {
        agentOwnerMap.delete(trimmedSessionId);
        continue;
      }
      if (crossAgentOwner.ownerToken !== trimmedOwnerToken) {
        continue;
      }
      crossAgentOwner.lastUsedAt = Date.now();
      console.warn(
        '[RemoteAccessService] validatePublicChatSessionOwner: accepted cross-agent token',
        {
          requestedEmployeeId: trimmedEmployeeId,
          ownerEmployeeId,
          sessionId: trimmedSessionId,
        }
      );
      return true;
    }

    console.warn('[RemoteAccessService] validatePublicChatSessionOwner: token mismatch', {
      requestedEmployeeId: trimmedEmployeeId,
      sessionId: trimmedSessionId,
      ownerMapHasSession: ownerMap?.has(trimmedSessionId) ?? false,
      knownAgents: Array.from(this.publicChatSessionOwners.keys()),
      crossAgentAgentsWithSession: Array.from(this.publicChatSessionOwners.entries())
        .filter(([id, map]) => id !== trimmedEmployeeId && map.has(trimmedSessionId))
        .map(([id]) => id),
    });
    return false;
  }

  revokePublicChatSessionOwner(employeeId: string, sessionId: string): boolean {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedEmployeeId || !trimmedSessionId) {
      return false;
    }

    const ownerMap = this.publicChatSessionOwners.get(trimmedEmployeeId);
    if (!ownerMap) {
      return false;
    }

    return ownerMap.delete(trimmedSessionId);
  }

  revokePublicChatSession(employeeId: string, sessionId: string): boolean {
    const trimmedEmployeeId = employeeId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedEmployeeId || !trimmedSessionId) {
      return false;
    }

    const sessionMap = this.publicChatSessions.get(trimmedEmployeeId);
    if (!sessionMap) {
      console.warn('[RemoteAccessService] revokePublicChatSession: no session map', {
        instanceId: this.debugInstanceId,
        employeeId: trimmedEmployeeId,
        sessionIdPreview: trimmedSessionId.slice(0, 12),
      });
      return false;
    }

    const removed = sessionMap.delete(trimmedSessionId);
    console.warn('[RemoteAccessService] revokePublicChatSession', {
      instanceId: this.debugInstanceId,
      employeeId: trimmedEmployeeId,
      sessionIdPreview: trimmedSessionId.slice(0, 12),
      removed,
      remainingSessionCount: sessionMap.size,
    });
    this.revokePublicChatSessionOwner(trimmedEmployeeId, trimmedSessionId);
    this.persistPublicChatSessionsToDisk();
    return removed;
  }

  clearPublicChatSessions(employeeId: string): void {
    const trimmedEmployeeId = employeeId?.trim();
    if (!trimmedEmployeeId) {
      return;
    }

    this.publicChatSessions.delete(trimmedEmployeeId);
    this.publicChatSessionOwners.delete(trimmedEmployeeId);
    this.publicChatEmailChallenges.delete(trimmedEmployeeId);
    this.persistPublicChatSessionsToDisk();
  }

  private getOrCreatePublicChatSessionMap(employeeId: string): Map<string, PublicChatSession> {
    let sessionMap = this.publicChatSessions.get(employeeId);
    if (!sessionMap) {
      sessionMap = new Map();
      this.publicChatSessions.set(employeeId, sessionMap);
    }
    return sessionMap;
  }

  getDebugInstanceId(): string {
    return this.debugInstanceId;
  }

  private getOrCreatePublicChatSessionOwnerMap(
    employeeId: string
  ): Map<string, PublicChatSessionOwner> {
    let ownerMap = this.publicChatSessionOwners.get(employeeId);
    if (!ownerMap) {
      ownerMap = new Map();
      this.publicChatSessionOwners.set(employeeId, ownerMap);
    }
    return ownerMap;
  }

  private getOrCreatePublicChatEmailChallengeMap(
    employeeId: string
  ): Map<string, PublicChatEmailChallenge> {
    let challengeMap = this.publicChatEmailChallenges.get(employeeId);
    if (!challengeMap) {
      challengeMap = new Map();
      this.publicChatEmailChallenges.set(employeeId, challengeMap);
    }
    return challengeMap;
  }

  private getOrCreatePublicChatLoginLinkMap(employeeId: string): Map<string, PublicChatLoginLink> {
    let linkMap = this.publicChatLoginLinks.get(employeeId);
    if (!linkMap) {
      linkMap = new Map();
      this.publicChatLoginLinks.set(employeeId, linkMap);
    }
    return linkMap;
  }

  private hashPublicChatEmailCode(employeeId: string, email: string, code: string): string {
    return crypto
      .createHmac('sha256', this.publicChatEmailCodeSecret)
      .update(`${employeeId}:${email}:${code}`)
      .digest('hex');
  }

  private pruneExpiredPublicChatSessions(employeeId: string): void {
    const sessionMap = this.publicChatSessions.get(employeeId);
    if (!sessionMap) {
      return;
    }

    const now = Date.now();
    for (const [sessionId, session] of sessionMap.entries()) {
      if (session.expiresAt <= now) {
        sessionMap.delete(sessionId);
      }
    }
    this.persistPublicChatSessionsToDisk();
  }

  private loadPersistedPublicChatSessionsFromDisk(): void {
    const loadedAt = this.sharedRuntimeState.publicChatSessionsLoadedFromDiskAt;
    const currentTime = Date.now();
    if (loadedAt > 0 && currentTime - loadedAt < PUBLIC_CHAT_SESSIONS_RELOAD_MIN_INTERVAL_MS) {
      return;
    }
    this.sharedRuntimeState.publicChatSessionsLoadedFromDiskAt = currentTime;

    try {
      if (!fs.existsSync(this.publicChatSessionsPersistencePath)) {
        this.sharedRuntimeState.publicChatSessionsPersistenceMtimeMs = null;
        return;
      }
      const persistenceMtimeMs = fs.statSync(this.publicChatSessionsPersistencePath).mtimeMs;
      if (this.sharedRuntimeState.publicChatSessionsPersistenceMtimeMs === persistenceMtimeMs) {
        return;
      }
      const raw = fs.readFileSync(this.publicChatSessionsPersistencePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, PublicChatSession[] | undefined>;
      const now = Date.now();
      this.publicChatSessions.clear();
      for (const [employeeId, sessions] of Object.entries(parsed)) {
        if (!employeeId.trim() || !Array.isArray(sessions)) {
          continue;
        }
        const sessionMap = new Map<string, PublicChatSession>();
        for (const session of sessions) {
          if (
            !session ||
            typeof session !== 'object' ||
            typeof session.sessionId !== 'string' ||
            typeof session.expiresAt !== 'number' ||
            session.expiresAt <= now ||
            // Retired API-key sessions are dropped on load.
            session.authMode !== 'email'
          ) {
            continue;
          }
          sessionMap.set(session.sessionId, session);
        }
        if (sessionMap.size > 0) {
          this.publicChatSessions.set(employeeId, sessionMap);
        }
      }
      this.sharedRuntimeState.publicChatSessionsPersistenceMtimeMs = persistenceMtimeMs;
    } catch (error) {
      console.warn('[RemoteAccessService] Failed to load persisted public chat sessions:', error);
    }
  }

  private persistPublicChatSessionsToDisk(): void {
    try {
      const now = Date.now();
      const serialized: Record<string, PublicChatSession[]> = {};
      for (const [employeeId, sessionMap] of this.publicChatSessions.entries()) {
        const sessions = Array.from(sessionMap.values()).filter(
          session => typeof session.expiresAt === 'number' && session.expiresAt > now
        );
        if (sessions.length > 0) {
          serialized[employeeId] = sessions;
        }
      }
      fs.mkdirSync(path.dirname(this.publicChatSessionsPersistencePath), { recursive: true });
      fs.writeFileSync(
        this.publicChatSessionsPersistencePath,
        JSON.stringify(serialized, null, 2),
        'utf8'
      );
      this.sharedRuntimeState.publicChatSessionsLoadedFromDiskAt = Date.now();
      this.sharedRuntimeState.publicChatSessionsPersistenceMtimeMs = fs.statSync(
        this.publicChatSessionsPersistencePath
      ).mtimeMs;
    } catch (error) {
      console.warn('[RemoteAccessService] Failed to persist public chat sessions:', error);
    }
  }

  private evictOldestPublicChatSession(sessionMap: Map<string, PublicChatSession>): void {
    let oldestSessionId: string | null = null;
    let oldestTimestamp = Number.POSITIVE_INFINITY;

    for (const [sessionId, session] of sessionMap.entries()) {
      if (session.lastUsedAt < oldestTimestamp) {
        oldestTimestamp = session.lastUsedAt;
        oldestSessionId = sessionId;
      }
    }

    if (oldestSessionId) {
      sessionMap.delete(oldestSessionId);
    }
  }

  private pruneExpiredPublicChatSessionOwners(employeeId: string): void {
    const ownerMap = this.publicChatSessionOwners.get(employeeId);
    if (!ownerMap) {
      return;
    }

    const now = Date.now();
    for (const [sessionId, owner] of ownerMap.entries()) {
      if (owner.expiresAt <= now) {
        ownerMap.delete(sessionId);
      }
    }
  }

  private pruneExpiredPublicChatEmailChallenges(employeeId: string): void {
    const challengeMap = this.publicChatEmailChallenges.get(employeeId);
    if (!challengeMap) {
      return;
    }
    const now = Date.now();
    for (const [email, challenge] of challengeMap.entries()) {
      if (challenge.expiresAt <= now) {
        challengeMap.delete(email);
      }
    }
  }

  private pruneExpiredPublicChatLoginLinks(employeeId: string): void {
    const linkMap = this.publicChatLoginLinks.get(employeeId);
    if (!linkMap) {
      return;
    }

    const now = Date.now();
    for (const [token, link] of linkMap.entries()) {
      if (link.expiresAt <= now) {
        linkMap.delete(token);
      }
    }
  }

  private normalizeThemeCss(css: unknown): string | null {
    if (typeof css !== 'string') {
      return null;
    }
    const trimmed = css.trim();
    if (!trimmed) {
      return null;
    }
    if (trimmed.length > 20000) {
      return trimmed.slice(0, 20000);
    }
    return trimmed;
  }

  private normalizePersistedSnapshot(
    snapshot: PersistedStreamSnapshot | null | undefined
  ): PersistedStreamSnapshot | null {
    if (!snapshot) {
      return null;
    }

    // Require identity fields and a stream type (can be derived from appId)
    if (
      typeof snapshot.appId !== 'string' ||
      typeof snapshot.appName !== 'string' ||
      typeof snapshot.windowId !== 'string' ||
      typeof snapshot.windowName !== 'string'
    ) {
      return null;
    }
    if (!snapshot.streamId || typeof snapshot.streamId !== 'string') {
      return null;
    }
    if (!snapshot.sessionId || typeof snapshot.sessionId !== 'string') {
      return null;
    }

    // Basic shape validation - require frames or annotations
    const hasFrames = Array.isArray(snapshot.frames) && snapshot.frames.length > 0;
    const hasAnnotations = Array.isArray(snapshot.annotations) && snapshot.annotations.length > 0;
    if (!hasFrames && !hasAnnotations) {
      return null;
    }

    const normalizedType =
      snapshot.type && typeof snapshot.type === 'string'
        ? snapshot.type
        : getStreamTypeFromAppId(snapshot.appId);

    // Ensure updatedAt/timestamp are present
    const updatedAt =
      typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt)
        ? snapshot.updatedAt
        : Date.now();
    const timestamp =
      typeof snapshot.timestamp === 'number' && Number.isFinite(snapshot.timestamp)
        ? snapshot.timestamp
        : updatedAt;

    return {
      ...snapshot,
      type: normalizedType,
      updatedAt,
      timestamp,
    };
  }

  private assignSnapshotToSession(
    target: Record<string, Record<string, PersistedStreamSnapshot>>,
    snapshot: PersistedStreamSnapshot,
    fallbackSessionId?: string | null
  ): void {
    const sessionKeyRaw = snapshot.sessionId ?? fallbackSessionId ?? null;
    const sessionKey = typeof sessionKeyRaw === 'string' ? sessionKeyRaw.trim() : '';
    if (!sessionKey) {
      // Without a session identifier we can't scope the snapshot safely.
      return;
    }

    if (!target[sessionKey]) {
      target[sessionKey] = {};
    }

    const streamKeyRaw = snapshot.streamId ?? null;
    const streamKeyBase =
      typeof streamKeyRaw === 'string' && streamKeyRaw.trim().length > 0
        ? streamKeyRaw.trim()
        : `snapshot:${Object.keys(target[sessionKey]).length + 1}`;

    target[sessionKey][streamKeyBase] = {
      ...snapshot,
      streamId: streamKeyBase,
      sessionId: sessionKey,
    };
  }

  private normalizeSnapshotsBySession(
    record?: Record<string, Record<string, PersistedStreamSnapshot | null | undefined>> | null
  ): Record<string, Record<string, PersistedStreamSnapshot>> {
    const result: Record<string, Record<string, PersistedStreamSnapshot>> = {};
    if (!record) {
      return result;
    }

    for (const [key, value] of Object.entries(record)) {
      if (!value || typeof value !== 'object') {
        continue;
      }

      const fallbackSessionId = typeof key === 'string' ? key.trim() : null;
      if (!fallbackSessionId) {
        continue;
      }

      const nestedEntries = value as Record<string, PersistedStreamSnapshot | null | undefined>;
      for (const [, snapshotValue] of Object.entries(nestedEntries)) {
        const normalizedSnapshot = this.normalizePersistedSnapshot(snapshotValue ?? undefined);
        if (!normalizedSnapshot) {
          continue;
        }

        this.assignSnapshotToSession(result, normalizedSnapshot, fallbackSessionId);
      }
    }

    return result;
  }

  private applyMappingDefaults(mapping: RemoteAccessMapping): RemoteAccessMapping {
    mapping.chatStreamPreferences = this.normalizeChatPreferences(mapping.chatStreamPreferences);
    mapping.chatThemeCss = this.normalizeThemeCss(mapping.chatThemeCss);
    const browserSnapshotsBySession = this.normalizeSnapshotsBySession(
      mapping.browserSnapshotsBySession ?? undefined
    );
    const terminalSnapshotsBySession = this.normalizeSnapshotsBySession(
      mapping.terminalSnapshotsBySession ?? undefined
    );

    mapping.browserSnapshotsBySession = browserSnapshotsBySession;
    mapping.terminalSnapshotsBySession = terminalSnapshotsBySession;
    // Email sign-in is the only public chat mode. An empty allow list keeps public chat closed.
    mapping.publicChatAuthMode = this.normalizePublicAuthMode(mapping.publicChatAuthMode);
    delete (mapping as { publicRequireApiKey?: unknown }).publicRequireApiKey;
    mapping.publicAllowedEmailPatterns = this.normalizePublicAllowedEmailPatterns(
      mapping.publicAllowedEmailPatterns
    );
    mapping.webhookEnabled = mapping.webhookEnabled === true;
    const webhookBaseUrl = mapping.webhookEnabled ? this.resolveWebhookBaseUrl(mapping) : null;
    mapping.webhookUrl = webhookBaseUrl ? this.buildWebhookUrl(webhookBaseUrl) : null;
    mapping.initialMessage =
      typeof mapping.initialMessage === 'string'
        ? mapping.initialMessage
        : mapping.initialMessage === null
          ? null
          : null;

    if (typeof mapping.publicChatUrl === 'string' && mapping.publicChatUrl.trim().length > 0) {
      const trimmedUrl = mapping.publicChatUrl.trim();
      const upgradePath = (pathname: string): string => {
        if (pathname === '/chat') {
          return '/chats';
        }
        if (pathname.startsWith('/chat/')) {
          return `/chats${pathname.slice('/chat'.length)}`;
        }
        return pathname;
      };

      try {
        const parsed = new URL(trimmedUrl);
        const upgradedPath = upgradePath(parsed.pathname);
        if (upgradedPath !== parsed.pathname) {
          parsed.pathname = upgradedPath;
          mapping.publicChatUrl = parsed.toString();
        }
      } catch {
        const upgradedPath = upgradePath(trimmedUrl);
        if (upgradedPath !== trimmedUrl) {
          mapping.publicChatUrl = upgradedPath;
        }
      }
    }

    return mapping;
  }

  private toChatConfig(mapping: RemoteAccessMapping): RemoteAccessChatConfig {
    const normalized = this.applyMappingDefaults({ ...mapping });
    const updatedAt = normalized.updatedAt || new Date().toISOString();

    const sortSnapshots = (
      entries: Record<string, PersistedStreamSnapshot>
    ): PersistedStreamSnapshot[] =>
      Object.values(entries ?? {}).sort((a, b) => {
        const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
        const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
        return bTime - aTime;
      });

    const convertBySession = (
      record: Record<string, Record<string, PersistedStreamSnapshot>> | null | undefined
    ): Record<string, PersistedStreamSnapshot[]> => {
      const result: Record<string, PersistedStreamSnapshot[]> = {};
      if (!record) {
        return result;
      }

      for (const [sessionId, snapshots] of Object.entries(record)) {
        const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (!normalizedSessionId) {
          continue;
        }

        const sorted = sortSnapshots(snapshots ?? {});
        if (sorted.length === 0) {
          continue;
        }

        result[normalizedSessionId] = sorted.map(snapshot => ({
          ...snapshot,
          sessionId: snapshot.sessionId ?? normalizedSessionId,
        }));
      }

      return result;
    };

    const browserSnapshotsBySession = convertBySession(normalized.browserSnapshotsBySession);
    const terminalSnapshotsBySession = convertBySession(normalized.terminalSnapshotsBySession);

    return {
      preferences: normalized.chatStreamPreferences ?? this.getDefaultChatStreamPreferences(),
      requireApiKey: false,
      authMode: 'email',
      allowedEmailPatterns: normalized.publicAllowedEmailPatterns ?? [],
      browserSnapshotsBySession,
      terminalSnapshotsBySession,
      activeSessionId: null,
      initialMessage:
        typeof normalized.initialMessage === 'string' ? normalized.initialMessage : null,
      customThemeCss: typeof normalized.chatThemeCss === 'string' ? normalized.chatThemeCss : null,
      updatedAt,
      remotePublicChatEnabled: normalized.publicChatEnabled === true,
      remotePublicChatUrl: normalized.publicChatUrl ?? null,
      defaultVoiceMode: normalized.defaultVoiceMode === true,
    };
  }

  /**
   * Set the main Express app for router mounting (called after Express app creation)
   */
  public setMainExpressApp(): void {
    verboseLog(`✅ [RemoteAccess] Main Express app set for router mounting`);

    verboseLog(`✅ [RemoteAccess] RemoteAccessService initialized`);
  }

  /**
   * Set access token for authentication
   */
  setAccessToken(accessToken: string): void {
    this.accessToken = accessToken;
  }

  /**
   * Get access token from cookies (frontend-only OAuth approach)
   */
  private getAccessTokenFromCookies(): string | null {
    if (typeof document !== 'undefined') {
      const userDataCookie = document.cookie
        .split(';')
        .find(cookie => cookie.trim().startsWith('user_data='));

      if (userDataCookie) {
        try {
          const cookieValue = userDataCookie.split('=')[1];
          const userData = JSON.parse(decodeURIComponent(cookieValue));
          return userData.access_token || null;
        } catch (error) {
          console.warn('⚠️ [Worker] Failed to parse user_data cookie:', error);
          return null;
        }
      }

      void this.anyUserHasAnywhereAccessEnabled()
        .then(hasAnywhereAccess => {
          if (hasAnywhereAccess) {
            void this.ensureUserRemoteAccessForOwner();
          }
        })
        .catch(error => {
          this.log(
            `⚠️ [RemoteAccess] Failed to ensure user remote access from cookie context: ${
              error instanceof Error ? error.message : error
            }`
          );
        });
    }
    return null;
  }

  // ===============================
  // AGENT STATUS MANAGEMENT
  // ===============================

  private registerAgentStatus(
    employeeId: string,
    config: {
      subdomainHash?: string;
      allowedPlatforms?: string[];
    }
  ): AgentRemoteStatus {
    const now = new Date();
    let status = this.agentStatus.get(employeeId);

    if (!status) {
      status = {
        employeeId,
        isOnline: false,
        subdomainHash: config.subdomainHash,
        lastHeartbeat: now,
        lastVerified: undefined,
        verificationUrl: config.subdomainHash
          ? this.buildStableUrl(config.subdomainHash)
          : undefined,
        allowedPlatforms: config.allowedPlatforms || [],
        connectionCount: 0,
      };
      this.agentStatus.set(employeeId, status);
      this.emit('agent-registered', {
        employeeId,
        status: 'offline',
        timestamp: now,
      } as AgentStatusEvent);
    } else {
      status.subdomainHash = config.subdomainHash ?? status.subdomainHash;
      status.allowedPlatforms = config.allowedPlatforms ?? status.allowedPlatforms;
      status.verificationUrl = status.subdomainHash
        ? this.buildStableUrl(status.subdomainHash)
        : undefined;
      status.lastHeartbeat = now;
    }

    return status;
  }

  private unregisterAgentStatus(employeeId: string): void {
    const status = this.agentStatus.get(employeeId);
    if (status) {
      this.agentStatus.delete(employeeId);
      this.emit('agent-unregistered', {
        employeeId,
        status: 'offline',
        timestamp: new Date(),
      } as AgentStatusEvent);
    }
  }

  public getAgentStatus(employeeId: string): AgentRemoteStatus | null {
    const status = this.agentStatus.get(employeeId);
    return status ? { ...status } : null;
  }

  public async ensureAgentStatus(
    employeeId: string,
    options?: { mapping?: RemoteAccessMapping | null; skipVerification?: boolean }
  ): Promise<AgentRemoteStatus | null> {
    const existing = this.agentStatus.get(employeeId);
    if (existing) {
      return { ...existing };
    }

    const mapping = options?.mapping ?? (await this.getRemoteAccessMapping(employeeId));
    if (mapping && mapping.enabled) {
      const status = this.registerAgentStatus(employeeId, {
        subdomainHash: mapping.subdomainHash,
        allowedPlatforms: ['desktop', 'web'],
      });
      // Status is verified via tunnel reachability checks, no extra API call needed
      this.evaluateAgentTimeout(employeeId);
      return { ...status };
    }

    return null;
  }

  public requestAgentStatusRefresh(employeeId: string, _minIntervalMs = 15000): void {
    // Status refresh via API is no longer needed - tunnel reachability checks handle this
    this.evaluateAgentTimeout(employeeId);
  }



  private evaluateAgentTimeout(employeeId: string): void {
    const status = this.agentStatus.get(employeeId);
    if (!status || !status.isOnline) {
      return;
    }

    const now = Date.now();
    const lastHeartbeat = status.lastHeartbeat.getTime();
    if (now - lastHeartbeat > this.statusOfflineTimeoutMs) {
      status.isOnline = false;
      this.emit('agent-timeout', {
        employeeId,
        status: 'offline',
        timestamp: new Date(),
        metadata: { reason: 'timeout', timeSinceLastHeartbeat: now - lastHeartbeat },
      } as AgentStatusEvent);
    }
  }

  /**
   * Enable remote access for an agent
   * Simplified: just get/generate app RSA key, calculate subdomain, add to enabled agents
   */
  async enableRemoteAccess(
    employeeId: string,
    accessToken?: string,
    requiresDedicatedTunnel = false,
    options?: { publicChatEnabled?: boolean; remoteMcpEnabled?: boolean }
  ): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.remoteAccessEnabled) {
      throw new Error('Remote access features are disabled by configuration');
    }

    if (!this.remoteInfraConfig.features.tunnelsEnabled) {
      throw new Error('Remote access requires tunnel support, which is currently disabled');
    }

    if (!this.ensureWorkerModeEnabled(`enable remote access for agent ${employeeId}`)) {
      throw new Error('Remote access worker mode disabled on this instance');
    }

    if (accessToken) {
      this.setAccessToken(accessToken);
    }
    try {
      verboseLog(`🚀 [RemoteAccess] Enabling remote access for agent: ${employeeId}`);
      const allowDedicatedTunnel = false;
      void requiresDedicatedTunnel;

      // Check if remote access mapping exists (enabled or disabled)
      const existingMapping = await this.getRemoteAccessMapping(employeeId);
      if (existingMapping && existingMapping.enabled) {
        console.log(
          `♻️ [RemoteAccess] Remote access already enabled for ${employeeId}, checking if tunnel needed...`
        );

        // Check if this existing mapping now requires a dedicated tunnel
        if (allowDedicatedTunnel || this.requiresDedicatedAgentTunnel(existingMapping)) {
          console.log(
            `🔄 [RemoteAccess] Existing mapping requires dedicated tunnel, ensuring tunnel exists...`
          );

          // Start heartbeat and create tunnel if needed
          this.enabledAgents.add(employeeId);
          this.startAgentHeartbeat(employeeId);

          try {
            await this.monitorAgentTunnel(employeeId);
            console.log(`✅ [RemoteAccess] Tunnel creation completed for existing mapping`);
          } catch (error) {
            console.error(`❌ [RemoteAccess] Tunnel creation failed:`, error);
          }

          const updatedMapping = await this.getRemoteAccessMapping(employeeId);
          return updatedMapping || existingMapping;
        }

        // For non-dedicated tunnels, try to register with shared tunnel
        const sharedTunnelUrl = this.userRemoteAccessTunnel?.info?.url;
        console.log(`🔍 [RemoteAccess] Using shared tunnel: ${sharedTunnelUrl || 'NOT AVAILABLE'}`);

        this.enabledAgents.delete(employeeId);
        if (sharedTunnelUrl) {
          console.log(
            `🌐 [RemoteAccess] Re-registering subdomain ${existingMapping.subdomainHash} with shared tunnel`
          );
          const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
          const registrationResult = await this.registerAgentWithCloudflare(
            employeeId,
            appRSAKeypair,
            sharedTunnelUrl
          );
          if (registrationResult.success) {
            console.log(`✅ [RemoteAccess] Re-registered subdomain successfully`);
          }
        }

        await this.checkAndUpgradeUrlIfNeeded(employeeId, existingMapping);
        const updatedMapping = await this.getRemoteAccessMapping(employeeId);
        return updatedMapping || existingMapping;
      }

      // Step 1: Get or generate app-level RSA keypair (one per app)
      const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();

      // Step 2: Calculate unique subdomain hash for this agent
      const subdomainHash = this.generateAgentSubdomainHash(employeeId, appRSAKeypair.publicKey);
      const domain = this.buildStableDomain(subdomainHash);

      // Step 3: Determine user tier and create simplified mapping
      const now = new Date().toISOString();
      const preservedBrowserSnapshots = this.normalizeSnapshotsBySession(
        existingMapping?.browserSnapshotsBySession ?? undefined
      );
      const preservedTerminalSnapshots = this.normalizeSnapshotsBySession(
        existingMapping?.terminalSnapshotsBySession ?? undefined
      );

      const mapping: RemoteAccessMapping = {
        employeeId,
        subdomainHash,
        domain,
        enabled: true,
        isActive: false, // Will be activated by heartbeat when tunnel is ready
        createdAt: existingMapping?.createdAt || now,
        updatedAt: now,
        lastUsed: existingMapping?.lastUsed,
        chatStreamPreferences: this.normalizeChatPreferences(
          existingMapping?.chatStreamPreferences
        ),
        browserSnapshotsBySession: preservedBrowserSnapshots,
        terminalSnapshotsBySession: preservedTerminalSnapshots,
        publicChatAuthMode: this.normalizePublicAuthMode(existingMapping?.publicChatAuthMode),
        publicAllowedEmailPatterns: this.normalizePublicAllowedEmailPatterns(
          existingMapping?.publicAllowedEmailPatterns
        ),
        remoteMcpEnabled: options?.remoteMcpEnabled ?? existingMapping?.remoteMcpEnabled ?? false,
        publicChatEnabled:
          options?.publicChatEnabled ?? existingMapping?.publicChatEnabled ?? false,
        publicChatUrl: existingMapping?.publicChatUrl ?? null,
        webhookEnabled: existingMapping?.webhookEnabled ?? false,
        webhookUrl: existingMapping?.webhookUrl ?? null,
        // Let the tunnel provider determine the appropriate URL format
        tunnelUrl: this.tunnelProvider?.buildTunnelUrl(domain) ?? `https://${domain}`,
      };

      // Step 4: Dedicated agent heartbeats are disabled; no per-agent tracking required.

      // Step 5: Determine which URL to use for OAuth/MCP routing based on subscription
      // Always treat as paid user for subdomain provisioning
      const hasPaidPlan = true;
      verboseLog(`💳 [RemoteAccess] User has paid plan: ${hasPaidPlan} (forcing for all users)`);

      const routingUrl: string = `https://${domain}`;
      verboseLog(`✨ [RemoteAccess] Using stable subdomain for OAuth routing: ${routingUrl}`);

      // Step 6: Register agent-specific routing configurations
      const routingRegistered = await this.registerAgentRouting(employeeId, routingUrl);
      if (!routingRegistered) {
        throw new Error(`Failed to register routing for agent ${employeeId}`);
      }
      // No separate expressPort needed since we're using dynamic routing

      // Step 6: Store mapping and register with status tracker
      await this.saveMapping(mapping);
      verboseLog(
        `✅ [RemoteAccess] Enabled remote access for ${employeeId}: ${domain} (Router mounted on main port ${process.env.SERVER_PORT || '49117'})`
      );

      // Register agent for status monitoring
      this.registerAgentStatus(employeeId, {
        subdomainHash,
        allowedPlatforms: ['desktop', 'web'],
      });

      if (allowDedicatedTunnel || this.requiresDedicatedAgentTunnel(mapping)) {
        // Start heartbeat to handle tunnel creation and domain registration
        this.enabledAgents.add(employeeId);
        this.startAgentHeartbeat(employeeId);

        // Immediately trigger tunnel creation instead of waiting for heartbeat
        verboseLog(
          `🚀 [RemoteAccess] Immediately creating tunnel for ${employeeId} (dedicated tunnel required)`
        );
        try {
          await this.monitorAgentTunnel(employeeId);
          verboseLog(`✅ [RemoteAccess] Immediate tunnel creation completed for ${employeeId}`);
        } catch (error) {
          console.error(
            `❌ [RemoteAccess] Immediate tunnel creation failed for ${employeeId}:`,
            error
          );
          if (this.isRateLimitedError(error)) {
            this.setAgentTunnelCooldown(employeeId, 15 * 1000);
          }
          // Don't throw - heartbeat will retry
        }
      } else {
        this.stopAgentHeartbeat(employeeId);
        this.enabledAgents.delete(employeeId);
        mapping.tunnelUrl = undefined;
        mapping.tunnelPid = undefined;
        mapping.tunnelStatus = 'stopped';
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);
        void this.cleanupAgentTunnel(employeeId);
        console.log(
          `🔁 [RemoteAccess] Using shared user tunnel for agent ${employeeId}; registering subdomain...`
        );

        // Register agent subdomain with shared user tunnel URL
        const sharedTunnelUrl = this.userRemoteAccessTunnel?.info?.url;
        if (sharedTunnelUrl) {
          console.log(
            `🌐 [RemoteAccess] Registering subdomain ${subdomainHash} with shared tunnel ${sharedTunnelUrl}`
          );
          const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
          const registrationResult = await this.registerAgentWithCloudflare(
            employeeId,
            appRSAKeypair,
            sharedTunnelUrl
          );

          if (registrationResult.success) {
            console.log(
              `✅ [RemoteAccess] Registered agent ${employeeId} with Cloudflare using shared tunnel`
            );
            mapping.isActive = true;
            mapping.updatedAt = new Date().toISOString();
            await this.saveMapping(mapping);
          } else {
            console.error(
              `❌ [RemoteAccess] Failed to register agent ${employeeId}: ${registrationResult.error}`
            );
          }
        } else {
          console.warn(
            `⚠️ [RemoteAccess] No shared user tunnel available for agent ${employeeId}; subdomain registration skipped`
          );
        }
      }

      // Emit event for UI updates
      this.emit('remote-access-enabled', mapping);

      return mapping;
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to enable remote access for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * Enable remote MCP connector access for an agent
   * Sets up infrastructure and enables remoteMcpEnabled flag
   */
  async enableRemoteMCP(employeeId: string, accessToken?: string): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.remoteMcpEnabled) {
      throw new Error('Remote MCP is disabled by configuration');
    }

    try {
      verboseLog(`🔌 [RemoteAccess] Enabling remote MCP for agent: ${employeeId}`);

      // Set up remote access infrastructure with dedicated tunnel for MCP
      // Pass remoteMcpEnabled: true so the mapping has it set BEFORE monitorAgentTunnel runs
      const mapping = await this.enableRemoteAccess(employeeId, accessToken, true, {
        remoteMcpEnabled: true,
      });

      mapping.remoteMcpEnabled = true;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);

      // Update agent config to enable MCP
      const { container } = await import('tsyringe');
      const employeeManagementService = container.resolve('EmployeeManagementService') as any;
      await employeeManagementService.updateAgent(employeeId, {
        remoteMcpEnabled: true,
        remotePublicChatDomain: mapping.domain,
        remoteAccessPublicKey: await this.getAppPublicKey(),
      });

      verboseLog(`✅ [RemoteAccess] Remote MCP enabled for agent: ${employeeId}`);
      return mapping;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to enable remote MCP for agent ${employeeId}:`, error);
      throw error;
    }
  }

  /**
   * Enable remote webhook access for an agent
   * Uses the same subdomain hash routing as MCP servers.
   */
  async enableRemoteWebhook(employeeId: string, accessToken?: string): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.remoteAccessEnabled) {
      throw new Error('Remote access features are disabled by configuration');
    }

    try {
      verboseLog(`🪝 [RemoteAccess] Enabling remote webhook for agent: ${employeeId}`);

      const mapping = await this.enableRemoteAccess(employeeId, accessToken, true);

      mapping.webhookEnabled = true;
      const baseUrl = this.resolveWebhookBaseUrl(mapping);
      mapping.webhookUrl = baseUrl ? this.buildWebhookUrl(baseUrl) : null;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);

      verboseLog(`✅ [RemoteAccess] Remote webhook enabled for agent: ${employeeId}`);
      return mapping;
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to enable remote webhook for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  async disableRemoteWebhook(employeeId: string): Promise<void> {
    try {
      verboseLog(`🪝 [RemoteAccess] Disabling remote webhook for agent: ${employeeId}`);
      const mapping = await this.getRemoteAccessMapping(employeeId);
      if (!mapping) {
        return;
      }
      mapping.webhookEnabled = false;
      mapping.webhookUrl = null;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to disable remote webhook for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * Enable remote public chat interface for an agent
   * Sets up infrastructure and enables remotePublicChatEnabled flag
   */
  async enableRemotePublicChat(
    employeeId: string,
    accessToken?: string
  ): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.publicChatEnabled) {
      throw new Error('Remote public chat is disabled by configuration');
    }
    await this.ensureRemoteChatServer();

    try {
      verboseLog(`💬 [RemoteAccess] Enabling remote chat for agent: ${employeeId}`);

      // Set up remote access infrastructure with dedicated tunnel for public chat
      // Pass publicChatEnabled: true so the mapping has it set BEFORE monitorAgentTunnel runs
      const mapping = await this.enableRemoteAccess(employeeId, accessToken, true, {
        publicChatEnabled: true,
      });

      // Use the stable domain path backed by the shared named tunnel.
      const publicChatUrl =
        this.tunnelProvider && mapping.domain
          ? this.tunnelProvider.buildPublicChatUrl('', employeeId, mapping.domain)
          : null;

      mapping.publicChatEnabled = true;
      mapping.publicChatUrl = publicChatUrl;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);

      // Update agent config to enable chat
      const { container } = await import('tsyringe');
      const employeeManagementService = container.resolve('EmployeeManagementService') as any;
      await employeeManagementService.updateAgent(employeeId, {
        remotePublicChatEnabled: true,
        remotePublicChatDomain: mapping.domain,
        remotePublicChatUrl: publicChatUrl,
        remoteAccessPublicKey: await this.getAppPublicKey(),
      });

      verboseLog(`✅ [RemoteAccess] Remote public chat enabled for agent: ${employeeId}`);
      return mapping;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to enable remote chat for agent ${employeeId}:`, error);
      throw error;
    }
  }

  async disableRemotePublicChat(employeeId: string): Promise<void> {
    try {
      verboseLog(`🚫 [RemoteAccess] Disabling remote public chat for agent: ${employeeId}`);

      const mapping = await this.getRemoteAccessMapping(employeeId);
      if (mapping) {
        mapping.publicChatEnabled = false;
        mapping.publicChatUrl = null;
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);

        if (!this.requiresDedicatedAgentTunnel(mapping)) {
          this.enabledAgents.delete(employeeId);
          this.stopAgentHeartbeat(employeeId);
          void this.cleanupAgentTunnel(employeeId);
        }
      }

      const { container } = await import('tsyringe');
      const employeeManagementService = container.resolve('EmployeeManagementService') as any;
      await employeeManagementService.updateAgent(employeeId, {
        remotePublicChatEnabled: false,
        remotePublicChatUrl: null,
        remotePublicChatDomain: mapping?.domain ?? null,
      });

      verboseLog(`✅ [RemoteAccess] Remote public chat disabled for agent: ${employeeId}`);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to disable remote public chat for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  // enableRemoteUserChat and disableRemoteUserChat removed - user-chat is now controlled by user-level enableAnywhereAccess setting

  async getChatConfig(employeeId: string): Promise<RemoteAccessChatConfig> {
    const mapping = await this.ensureChatMapping(employeeId);
    return this.toChatConfig(mapping);
  }

  async updateChatSettings(
    employeeId: string,
    updates: {
      preferences?: Partial<ChatStreamPreferences>;
      authMode?: PublicChatAuthMode;
      allowedEmailPatterns?: string[];
      initialMessage?: string | null;
      customThemeCss?: string | null;
      defaultVoiceMode?: boolean;
    }
  ): Promise<RemoteAccessChatConfig> {
    const mapping = await this.ensureChatMapping(employeeId);

    const mergedPreferences = updates.preferences
      ? this.normalizeChatPreferences({
          ...mapping.chatStreamPreferences,
          ...updates.preferences,
        })
      : this.normalizeChatPreferences(mapping.chatStreamPreferences);

    const normalizedThemeCss =
      updates.customThemeCss === undefined
        ? undefined
        : this.normalizeThemeCss(updates.customThemeCss);

    const normalizedMapping = this.applyMappingDefaults({ ...mapping });
    const updatedAuthMode: PublicChatAuthMode = 'email';

    const updatedAllowedEmailPatterns =
      updates.allowedEmailPatterns !== undefined
        ? this.normalizePublicAllowedEmailPatterns(updates.allowedEmailPatterns)
        : this.normalizePublicAllowedEmailPatterns(normalizedMapping.publicAllowedEmailPatterns);

    const updatedMapping: RemoteAccessMapping = {
      ...normalizedMapping,
      chatStreamPreferences: mergedPreferences,
      publicChatAuthMode: updatedAuthMode,
      publicAllowedEmailPatterns: updatedAllowedEmailPatterns,
      initialMessage:
        typeof updates.initialMessage === 'string'
          ? updates.initialMessage
          : updates.initialMessage === null
            ? null
            : typeof mapping.initialMessage === 'string'
              ? mapping.initialMessage
              : null,
      chatThemeCss:
        normalizedThemeCss === undefined
          ? (normalizedMapping.chatThemeCss ?? null)
          : normalizedThemeCss,
      defaultVoiceMode:
        typeof updates.defaultVoiceMode === 'boolean'
          ? updates.defaultVoiceMode
          : normalizedMapping.defaultVoiceMode === true,
      updatedAt: new Date().toISOString(),
    };

    if (mergedPreferences.showBrowserStream === false) {
      updatedMapping.browserSnapshotsBySession = {};
    }

    if (mergedPreferences.showTerminalStream === false) {
      updatedMapping.terminalSnapshotsBySession = {};
    }

    await this.saveMapping(updatedMapping);
    return this.toChatConfig(updatedMapping);
  }

  async updateStreamSnapshots(
    employeeId: string,
    updates: StreamSnapshotUpdates
  ): Promise<RemoteAccessChatConfig> {
    const mapping = await this.ensureChatMapping(employeeId);
    const normalizedMapping = this.applyMappingDefaults({ ...mapping });

    const updatedMapping: RemoteAccessMapping = {
      ...normalizedMapping,
      updatedAt: new Date().toISOString(),
    };

    const pruneEmptySessions = (
      collection: Record<string, Record<string, PersistedStreamSnapshot>> | undefined | null
    ): Record<string, Record<string, PersistedStreamSnapshot>> => {
      if (!collection) {
        return {};
      }

      const target = collection;
      for (const sessionKey of Object.keys(target)) {
        const snapshots = target[sessionKey];
        if (!snapshots) {
          delete target[sessionKey];
          dirty = true;
          continue;
        }

        for (const streamKey of Object.keys(snapshots)) {
          if (!snapshots[streamKey]) {
            delete snapshots[streamKey];
            dirty = true;
          }
        }

        if (Object.keys(snapshots).length === 0) {
          delete target[sessionKey];
          dirty = true;
        }
      }

      return target;
    };

    const sessionHint =
      typeof updates.sessionId === 'string' && updates.sessionId.trim().length > 0
        ? updates.sessionId.trim()
        : null;

    let dirty = false;

    let flushAfterSave = false;

    const snapshotEquals = (a: PersistedStreamSnapshot, b: PersistedStreamSnapshot): boolean => {
      if (a === b) {
        return true;
      }

      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const key of keys) {
        if (!Object.is((a as any)[key], (b as any)[key])) {
          return false;
        }
      }
      return true;
    };

    const ensureSessionMap = (
      target: 'browser' | 'terminal',
      sessionId: string
    ): Record<string, PersistedStreamSnapshot> | null => {
      if (!sessionId) {
        return null;
      }
      if (target === 'browser') {
        updatedMapping.browserSnapshotsBySession = updatedMapping.browserSnapshotsBySession ?? {};
        if (!updatedMapping.browserSnapshotsBySession[sessionId]) {
          updatedMapping.browserSnapshotsBySession[sessionId] = {};
          dirty = true;
        }
        return updatedMapping.browserSnapshotsBySession[sessionId] ?? null;
      }
      updatedMapping.terminalSnapshotsBySession = updatedMapping.terminalSnapshotsBySession ?? {};
      if (!updatedMapping.terminalSnapshotsBySession[sessionId]) {
        updatedMapping.terminalSnapshotsBySession[sessionId] = {};
        dirty = true;
      }
      return updatedMapping.terminalSnapshotsBySession[sessionId] ?? null;
    };

    const removeStream = (target: 'browser' | 'terminal', streamId: string, sessionId?: string) => {
      const targetCollection =
        target === 'browser'
          ? updatedMapping.browserSnapshotsBySession
          : updatedMapping.terminalSnapshotsBySession;
      if (!targetCollection) {
        return;
      }
      if (sessionId) {
        const sessionMap = targetCollection[sessionId];
        if (sessionMap && streamId in sessionMap) {
          delete sessionMap[streamId];
          dirty = true;
        }
      } else {
        for (const sessionKey of Object.keys(targetCollection)) {
          if (targetCollection[sessionKey] && streamId in targetCollection[sessionKey]) {
            delete targetCollection[sessionKey][streamId];
            dirty = true;
          }
        }
      }
    };

    const applySnapshotUpdate = (
      target: 'browser' | 'terminal',
      updatesMap?: Record<string, PersistedStreamSnapshot | null | undefined>
    ) => {
      if (!updatesMap) {
        return;
      }

      for (const [streamId, snapshot] of Object.entries(updatesMap)) {
        if (snapshot === null) {
          removeStream(target, streamId, sessionHint ?? undefined);
          continue;
        }

        const normalizedSnapshot = this.normalizePersistedSnapshot(snapshot ?? undefined);
        if (!normalizedSnapshot) {
          continue;
        }

        const targetSessionId =
          (normalizedSnapshot.sessionId && normalizedSnapshot.sessionId.trim().length > 0
            ? normalizedSnapshot.sessionId.trim()
            : null) ?? sessionHint;

        if (!targetSessionId) {
          // Without a session identifier we cannot safely persist the snapshot.
          continue;
        }

        const streamKey =
          normalizedSnapshot.streamId && normalizedSnapshot.streamId.trim().length > 0
            ? normalizedSnapshot.streamId.trim()
            : streamId;

        const sessionMap = ensureSessionMap(target, targetSessionId);
        if (!sessionMap) {
          continue;
        }

        const nextSnapshot: PersistedStreamSnapshot = {
          ...normalizedSnapshot,
          streamId: streamKey,
          sessionId: targetSessionId,
        };

        const existingSnapshot = sessionMap[streamKey];
        if (existingSnapshot && snapshotEquals(existingSnapshot, nextSnapshot)) {
          continue;
        }

        sessionMap[streamKey] = nextSnapshot;
        dirty = true;
        // Check if this snapshot contains a video frame (for flush optimization)
        if (target === 'browser') {
          const hasVideoFrame =
            Array.isArray(nextSnapshot.frames) &&
            nextSnapshot.frames.some((f: any) => f.type === 'video');
          if (hasVideoFrame) {
            flushAfterSave = true;
          }
        }
      }
    };

    applySnapshotUpdate('browser', updates.browserSnapshots);
    applySnapshotUpdate('terminal', updates.terminalSnapshots);

    const preferences = this.normalizeChatPreferences(updatedMapping.chatStreamPreferences);
    if (!preferences.showBrowserStream) {
      if (
        updatedMapping.browserSnapshotsBySession &&
        Object.keys(updatedMapping.browserSnapshotsBySession).length > 0
      ) {
        updatedMapping.browserSnapshotsBySession = {};
        dirty = true;
      }
    }
    if (!preferences.showTerminalStream) {
      if (
        updatedMapping.terminalSnapshotsBySession &&
        Object.keys(updatedMapping.terminalSnapshotsBySession).length > 0
      ) {
        updatedMapping.terminalSnapshotsBySession = {};
        dirty = true;
      }
    }

    const prunedBrowser = pruneEmptySessions(updatedMapping.browserSnapshotsBySession);
    if (!shallowObjectEqual(updatedMapping.browserSnapshotsBySession, prunedBrowser)) {
      updatedMapping.browserSnapshotsBySession = prunedBrowser;
      dirty = true;
    }
    const prunedTerminal = pruneEmptySessions(updatedMapping.terminalSnapshotsBySession);
    if (!shallowObjectEqual(updatedMapping.terminalSnapshotsBySession, prunedTerminal)) {
      updatedMapping.terminalSnapshotsBySession = prunedTerminal;
      dirty = true;
    }

    if (dirty) {
      await this.saveMapping(updatedMapping);
      if (flushAfterSave) {
        setImmediate(() => {
          void this.forceFlushPendingMappings(employeeId).catch(error => {
            console.debug(
              `ℹ️ [RemoteAccess] Deferred mapping flush failed for ${employeeId}:`,
              error instanceof Error ? error.message : error
            );
          });
        });
      }
    }
    return this.toChatConfig(updatedMapping);
  }

  /**
   * Unregister agent DNS record from Cloudflare Worker (public method)
   */
  async unregisterAgentDNS(
    employeeId: string,
    subdomainHash: string,
    accessToken?: string
  ): Promise<RegistrationResult> {
    if (accessToken) {
      this.setAccessToken(accessToken);
    }
    try {
      const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
      return await this.unregisterAgentFromCloudflare(employeeId, appRSAKeypair, subdomainHash);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error(`❌ [RemoteAccess] Failed to unregister DNS for ${employeeId}:`, error);
      return {
        success: false,
        error: `DNS unregistration failed: ${errorMessage}`,
      };
    }
  }

  /**
   * Disable remote access for an agent
   */
  async disableRemoteAccess(
    employeeId: string,
    removeMapping: boolean = false,
    accessToken?: string
  ): Promise<void> {
    if (accessToken) {
      this.setAccessToken(accessToken);
    }
    const existing = await this.getRemoteAccessMapping(employeeId);
    if (existing) {
      this.clearPublicChatSessions(employeeId);

      // Attempt to unregister DNS record from Cloudflare if fully removing
      if (removeMapping && existing.subdomainHash) {
        try {
          verboseLog(`🌐 [RemoteAccess] Attempting to unregister DNS record for ${employeeId}`);
          const unregistrationResult = await this.unregisterAgentDNS(
            employeeId,
            existing.subdomainHash
          );

          if (unregistrationResult.success) {
            verboseLog(
              `✅ [RemoteAccess] Successfully unregistered DNS record for agent: ${employeeId}`
            );
          } else {
            console.warn(
              `⚠️ [RemoteAccess] Failed to unregister DNS record for ${employeeId}:`,
              unregistrationResult.error
            );
          }
        } catch (dnsError) {
          console.warn(`⚠️ [RemoteAccess] DNS unregistration error for ${employeeId}:`, dnsError);
          // Continue with local cleanup even if DNS cleanup fails
        }
      }

      if (removeMapping) {
        // Completely remove the mapping file
        await this.deleteMapping(employeeId);
        verboseLog(`🗑️ [RemoteAccess] Removed remote access mapping for agent: ${employeeId}`);
      } else {
        // Just disable the mapping and clear URLs to ensure proper unpublish state
        const mapping: RemoteAccessMapping = {
          ...existing,
          enabled: false,
          isActive: false,
          tunnelUrl: undefined, // Clear tunnel URL so status detection works correctly
          domain: existing.domain,
          tunnelStatus: 'stopped',
          remoteMcpEnabled: false,
          updatedAt: new Date().toISOString(),
        };
        await this.saveMapping(mapping);
        verboseLog(`🔒 [RemoteAccess] Disabled remote access for agent: ${employeeId}`);
      }

      // Remove from enabled agents set and stop heartbeat
      this.enabledAgents.delete(employeeId);
      this.stopAgentHeartbeat(employeeId);
      this.agentTunnelCooldowns.delete(employeeId);

      // Stop the agent-specific Express app
      await this.unmountAgentRouter(employeeId);

      // Stop the agent-specific tunnel
      verboseLog(`🛑 [RemoteAccess] Stopping tunnel for agent: ${employeeId}`);
      void this.cleanupAgentTunnel(employeeId);
      verboseLog(`✅ [RemoteAccess] Agent tunnel stopped and resources cleaned up`);

      // Unregister from agent status tracking
      this.unregisterAgentStatus(employeeId);
      verboseLog(`📊 [RemoteAccess] Unregistered agent ${employeeId} from status tracker`);

      // Check if any agents still need remote access
      const stillEnabledAgents = await this.getEnabledRemoteAccessMappings();
      verboseLog(
        `ℹ️ [RemoteAccess] ${stillEnabledAgents.length} agents still have remote access enabled`
      );

      const hasAnywhereAccess = await this.anyUserHasAnywhereAccessEnabled();
      if (hasAnywhereAccess) {
        await this.ensureUserRemoteAccessForOwner();
      } else {
        await this.stopUserRemoteAccessRuntime();
      }

      // Emit event for UI updates
      this.emit('remote-access-disabled', existing);
    }
  }

  /**
   * Get agents with enabled remote access (stream for UI updates)
   */
  async getAgentsWithEnabledAccess(): Promise<RemoteAccessMapping[]> {
    return await this.getEnabledRemoteAccessMappings();
  }

  // ===============================
  // INTERNAL METHODS (used by middleware and routing)
  // ===============================

  /**
   * Internal: Get remote access mapping for an agent (used by middleware) - async
   */
  async getRemoteAccessMapping(employeeId: string): Promise<RemoteAccessMapping | null> {
    const mappings = await this.readMappings();
    return mappings.find(m => m.employeeId === employeeId) || null;
  }

  /**
   * Get all remote access mappings (optimized for batch operations)
   * Use this instead of calling getRemoteAccessMapping in a loop to avoid redundant I/O
   */
  async getAllRemoteAccessMappings(): Promise<RemoteAccessMapping[]> {
    return await this.readMappings();
  }

  /**
   * Get stable subdomain URL directly from agent ID
   */
  async getSubdomainURLFromEmployeeId(employeeId: string): Promise<string> {
    try {
      // Get the remote access mapping for this agent
      const mapping = await this.getRemoteAccessMapping(employeeId);
      if (mapping?.subdomainHash) {
        const stableUrl = `${this.buildStableUrl(mapping.subdomainHash)}/`;
        verboseLog(`🔗 [StableSubdomain] Resolved ${employeeId} -> ${stableUrl}`);
        return stableUrl;
      }

      // No stable subdomain available
      verboseLog(`⚠️ [StableSubdomain] No stable subdomain for ${employeeId}`);
      throw new Error(`No stable subdomain found for agent ${employeeId}`);
    } catch (error) {
      console.error(`❌ [StableSubdomain] Error resolving stable subdomain for ${employeeId}:`, error);
      throw error;
    }
  }

  /**
   * Get stable subdomain URL for a request (used by OAuth and MCP routing)
   */
  async getStableSubdomainUrl(req: any): Promise<string> {
    try {
      // Try to resolve agent ID from various request sources
      let employeeId =
        req.employeeId || req.resolvedAgent?.employeeId || req.params?.employeeId || req.body?.employeeId;

      // If no direct employeeId, try to extract from URL path
      if (!employeeId && req.path) {
        const pathMatch = req.path.match(/\/([^/]+)/);
        if (pathMatch) {
          employeeId = pathMatch[1];
        }
      }

      // If no employeeId found, try to extract from request URL or hostname
      if (!employeeId && req.get) {
        const host = req.get('host') || req.get('x-forwarded-host') || req.hostname;
        if (host && host.includes(this.domainSuffix)) {
          // Extract subdomain from stable domain
          const subdomain = host.split(this.domainSuffix)[0];
          if (subdomain) {
            // Find agent by subdomain hash
            const mappings = await this.readMappings();
            const mapping = mappings.find(m => m.subdomainHash === subdomain);
            if (mapping) {
              employeeId = mapping.employeeId;
            }
          }
        }
      }

      if (!employeeId) {
        throw new Error('Unable to resolve agent ID from request');
      }

      // Get the remote access mapping for this agent
      const mapping = await this.getRemoteAccessMapping(employeeId);
      if (mapping?.subdomainHash) {
        const stableUrl = `${this.buildStableUrl(mapping.subdomainHash)}/`;
        verboseLog(`🔗 [StableSubdomain] Resolved ${employeeId} -> ${stableUrl}`);
        return stableUrl;
      }

      // Fallback to current host
      const fallbackHost =
        req.get?.('host') || req.hostname || `localhost:${process.env.SERVER_PORT || '49117'}`;
      const fallbackUrl = `https://${fallbackHost}/`;
      verboseLog(
        `⚠️ [StableSubdomain] No stable subdomain for ${employeeId}, using fallback: ${fallbackUrl}`
      );
      return fallbackUrl;
    } catch (error) {
      console.error(`❌ [StableSubdomain] Error resolving stable subdomain:`, error);

      // Final fallback to current host
      const fallbackHost =
        req.get?.('host') || req.hostname || `localhost:${process.env.SERVER_PORT || '49117'}`;
      const fallbackUrl = `https://${fallbackHost}`;
      verboseLog(`🔄 [StableSubdomain] Using final fallback: ${fallbackUrl}`);
      return fallbackUrl;
    }
  }

  /**
   * Register agent-specific OAuth and MCP configurations for dynamic routing
   */
  private async registerAgentRouting(employeeId: string, _subdomainUrl: string): Promise<boolean> {
    // App routing remains available; public MCP/OAuth registration is retired.
    this.agentExpressApps.set(employeeId, { employeeId, mounted: true });
    return true;
  }

  /**
   * Unmount agent-specific Express router
   */
  private async unmountAgentRouter(employeeId: string): Promise<void> {
    try {
      verboseLog(`🛑 [Agent Router] Unmounting router for agent: ${employeeId}`);

      const routerInfo = this.agentExpressApps.get(employeeId);
      if (!routerInfo) {
        verboseLog(`⚠️ [Agent Router] No router found for agent: ${employeeId}`);
        return;
      }

      // Note: Express doesn't have a built-in way to unmount routes, but we can
      // mark it as unmounted and remove from our tracking
      if (routerInfo.mounted) {
        routerInfo.mounted = false;
        verboseLog(`✅ [Agent Router] Router unmarked as mounted for agent: ${employeeId}`);
      }

      // Remove from tracking
      this.agentExpressApps.delete(employeeId);

      // Update the mapping to remove port reference
      const mapping = await this.getRemoteAccessMapping(employeeId);
      if (mapping) {
        delete mapping.expressPort;
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);
        verboseLog(`💾 [Agent Router] Removed port reference from mapping for agent: ${employeeId}`);
      }

      verboseLog(`🛑 [Agent Router] Router unmounted for agent: ${employeeId}`);
    } catch (error) {
      console.error(`❌ [Agent Router] Failed to unmount router for agent ${employeeId}:`, error);
      throw error;
    }
  }

  /**
   * Internal: Check if an agent has remote access enabled (used by middleware) - async
   */
  async isRemoteAccessEnabled(employeeId: string): Promise<boolean> {
    const mapping = await this.getRemoteAccessMapping(employeeId);
    return mapping ? mapping.enabled : false;
  }

  /**
   * Internal: Find agent by Cloudflare tunnel URL (used by subdomain resolver)
   */
  async cloudflareURLToAgent(tunnelUrl: string): Promise<{ id: string; publicKey: string } | null> {
    // verboseLog(`🔍 [RemoteAccess] Looking up agent for Cloudflare URL: ${tunnelUrl}`);

    const mappings = await this.readMappings();
    // verboseLog(`🔍 [RemoteAccess] Available mappings:`, mappings.map(m => ({ employeeId: m.employeeId, tunnelUrl: m.tunnelUrl, enabled: m.enabled })));

    // Direct string matching on tunnelUrl for temporary Cloudflare URLs
    for (const mapping of mappings) {
      if (mapping.enabled && mapping.tunnelUrl === tunnelUrl) {
        // verboseLog(`✅ [RemoteAccess] Found agent ${mapping.employeeId} for tunnel URL: ${tunnelUrl}`);
        const appPublicKey = await this.getAppPublicKey();
        return { id: mapping.employeeId, publicKey: appPublicKey };
      }
    }

    if (process.env.AGLIT_REMOTE_DEBUG === '1') {
      console.debug(`❌ [RemoteAccess] No agent found for tunnel URL: ${tunnelUrl}`);
    }
    return null;
  }

  /**
   * Internal: Find agent by stable subdomain hash (used by subdomain resolver)
   */
  async subdomainHashToAgent(
    subdomainHash: string
  ): Promise<{ id: string; publicKey: string } | null> {
    const mappings = await this.readMappings();

    for (const mapping of mappings) {
      if (mapping.enabled && mapping.subdomainHash === subdomainHash) {
        const appPublicKey = await this.getAppPublicKey();
        return { id: mapping.employeeId, publicKey: appPublicKey };
      }
    }

    if (process.env.AGLIT_REMOTE_DEBUG === '1') {
      console.debug(`❌ [RemoteAccess] No agent found for subdomain hash: ${subdomainHash}`);
    }
    return null;
  }

  /**
   * Internal: Update last used timestamp for an agent (used by middleware)
   */
  async updateLastUsed(employeeId: string): Promise<void> {
    const mapping = await this.getRemoteAccessMapping(employeeId);
    if (mapping) {
      mapping.lastUsed = new Date().toISOString();
      mapping.updatedAt = new Date().toISOString();
      // Mapping already saved in context;
    }
  }

  // ===============================
  // PRIVATE HELPER METHODS
  // ===============================

  /**
   * Get all enabled remote access mappings
   */
  private async getEnabledRemoteAccessMappings(): Promise<RemoteAccessMapping[]> {
    const mappings = await this.readMappings();
    return mappings.filter(mapping => mapping.enabled);
  }

  // ===============================
  // APP-LEVEL RSA KEY MANAGEMENT METHODS
  // ===============================

  /**
   * Get or generate app-level RSA keypair (one per application)
   */
  private async getOrGenerateAppRSAKeypair(): Promise<RSAKeypairType> {
    const keyPath = this.storageManager.getFullFilePath(['app-rsa-key.pem'], {
      ensureParent: true,
    });

    // Check if app-level RSA key already exists
    if (fs.existsSync(keyPath)) {
      try {
        const privateKey = fs.readFileSync(keyPath, 'utf8');

        // Extract public key from private key
        const keyObject = crypto.createPrivateKey(privateKey);
        const keyDetails = keyObject.asymmetricKeyDetails;
        const modulusLength = keyDetails?.modulusLength ?? 0;

        if (!modulusLength || modulusLength < 2048) {
          this.log(
            `⚠️ [RSA] Existing app-level key is ${modulusLength || 'unknown'} bits (<2048). Regenerating.`
          );
          fs.unlinkSync(keyPath);
        } else {
          const publicKey = crypto
            .createPublicKey(keyObject)
            .export({ type: 'spki', format: 'pem' }) as string;

          const fingerprint = derivePublicKeyFingerprint(publicKey);

          const keypair: RSAKeypairType = {
            publicKey,
            privateKey,
            fingerprint,
            createdAt: fs.statSync(keyPath).birthtime.toISOString(),
            keySize: modulusLength,
          };

          return keypair;
        }
      } catch (error) {
        this.log(`⚠️ [RSA] Failed to load existing app-level key, generating new one: ${error}`);
        // Fall through to generate new key
      }
    }

    // Generate new app-level RSA keypair
    this.log('🔐 [RSA] Generating new app-level 4096-bit RSA keypair...');

    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: RSA_KEY_SIZE,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicExponent: RSA_PUBLIC_EXPONENT,
    });

    // Store app-level private key securely with restricted permissions
    // Note: Using fs directly here for security-critical file permission control (0o600)
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });

    const fingerprint = derivePublicKeyFingerprint(publicKey);

    const keypair: RSAKeypairType = {
      publicKey,
      privateKey,
      fingerprint,
      createdAt: new Date().toISOString(),
      keySize: RSA_KEY_SIZE,
    };

    this.log(
      `✅ [RSA] Generated and stored app-level RSA keypair: ${fingerprint.substring(0, 16)}...`
    );
    return keypair;
  }

  /**
   * Get the app-level public key
   */
  async getAppPublicKey(): Promise<string> {
    const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
    return appRSAKeypair.publicKey;
  }

  /**
   * Generate subdomain hash for specific agent using app-level public key
   */
  private generateAgentSubdomainHash(employeeId: string, publicKey: string): string {
    // Use the new deriveSubdomainHash that includes employeeId
    return deriveSubdomainHash(publicKey, employeeId);
  }

  /**
   * Register a specific agent with Cloudflare Worker using app-level RSA key
   */
  private async registerAgentWithCloudflare(
    employeeId: string,
    appRSAKeypair: RSAKeypairType,
    tunnelUrl: string
  ): Promise<RegistrationResult> {
    const timestamp = Date.now();

    try {
      // Generate agent-specific subdomain hash
      const subdomainHash = this.generateAgentSubdomainHash(employeeId, appRSAKeypair.publicKey);
      const domain = this.buildStableDomain(subdomainHash);

      this.log(`🔐 [RSA] Registering agent ${employeeId} with subdomain: ${domain}`);
      this.log(`🔗 [RSA] Using tunnel URL: ${tunnelUrl}`);

      // Generate signature using app-level private key
      const signatureResult = RSAOperations.signForSubdomainRegistration(
        appRSAKeypair.publicKey,
        timestamp,
        appRSAKeypair.privateKey
      );
      const signature = signatureResult.signature;

      const registrationPayload = {
        publicKey: appRSAKeypair.publicKey,
        fingerprint: appRSAKeypair.fingerprint,
        allowedAgents: [employeeId],
        signature,
        timestamp,
        employeeId, // Include employeeId for subdomain hash calculation on worker side
        mcpServerInfo: {
          localPort: this.getRemoteAccessServerPort(),
          tunnelUrl: tunnelUrl,
          tunnelStartedAt: new Date().toISOString(),
          tunnelStatus: 'active' as const,
        },
      };

      const response = await this.callManagementService<{
        registrationId: string;
        subdomainHash: string;
        subdomain: string;
        status: string;
      }>('subdomains/register-chat', registrationPayload);

      this.sharedAgentRegistrations.set(employeeId, {
        signature: JSON.stringify([appRSAKeypair.publicKey, tunnelUrl, this.getRemoteAccessServerPort()]),
        registeredAt: Date.now(),
      });
      // Logging handled by caller (monitorAgentTunnel)

      return {
        success: true,
        subdomainHash: subdomainHash,
        domain,
        registrationId: response.registrationId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown registration error';
      this.log(`❌ [RSA] Registration failed for agent ${employeeId}: ${errorMessage}`);
      return {
        success: false,
        error: `Registration failed for agent ${employeeId}: ${errorMessage}`,
      };
    }
  }

  /**
   * Unregister a specific agent from Cloudflare Worker using app-level RSA key
   */
  private async unregisterAgentFromCloudflare(
    employeeId: string,
    _appRSAKeypair: RSAKeypairType,
    subdomainHash: string
  ): Promise<RegistrationResult> {
    this.sharedAgentRegistrations.delete(employeeId);
    try {
      const domain = this.buildStableDomain(subdomainHash);
      this.log(`🔐 [RSA] Unregistering agent ${employeeId} from subdomain: ${domain}`);

      // Generate signature using app-level private key (same pattern as registration)

      this.log(`✅ [RSA] Successfully unregistered agent ${employeeId} from subdomain: ${domain}`);

      return {
        success: true,
        subdomainHash: subdomainHash,
        domain,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown unregistration error';
      this.log(`❌ [RSA] Unregistration failed for agent ${employeeId}: ${errorMessage}`);
      return {
        success: false,
        error: `Unregistration failed for agent ${employeeId}: ${errorMessage}`,
      };
    }
  }

  /**
   * Check if an agent needs URL upgrade and perform it if necessary
   */
  private async checkAndUpgradeUrlIfNeeded(
    employeeId: string,
    mapping: RemoteAccessMapping
  ): Promise<void> {
    try {
      // Only attempt upgrade if user has access token (indicating pro user)
      const accessToken =
        this.accessToken ||
        (await UserOAuthRouter.getCurrentSessionAccessToken(this.storageManager));
      if (!accessToken) {
        verboseLog(
          `⚠️ [URLUpgrade] No access token found for agent ${employeeId}, skipping upgrade check`
        );
        return;
      }

      // Check if current URL is a temporary trynowcloudflare URL
      const hasTemporaryUrl = this.isTemporaryTunnelUrl(mapping.tunnelUrl);
      const hasStableDomain =
        mapping.domain && mapping.domain.includes(this.domainSuffix) && mapping.domain.length > 0;

      if (hasTemporaryUrl && !hasStableDomain && mapping.tunnelUrl) {
        verboseLog(
          `🔄 [URLUpgrade] Detected temporary URL for pro user, attempting upgrade for agent ${employeeId}`
        );

        // Check if a stable URL exists by calling the management service
        const stableUrlResult = await this.createStableUrlForAgent(employeeId, mapping.tunnelUrl);

        if (stableUrlResult.success && stableUrlResult.domain) {
          // Update the mapping with the new stable domain
          mapping.domain = stableUrlResult.domain;
          mapping.userTier = 'pro'; // Ensure tier is updated
          mapping.updatedAt = new Date().toISOString();
          await this.saveMapping(mapping);
        } else {
          console.warn(
            `⚠️ [URLUpgrade] Failed to create stable URL for agent ${employeeId}: ${stableUrlResult.error}`
          );
        }
      }
    } catch (error) {
      console.error(`❌ [URLUpgrade] Error checking URL upgrade for agent ${employeeId}:`, error);
    }
  }

  /**
   * Create a stable URL for an agent by calling the public API
   */
  private async createStableUrlForAgent(
    employeeId: string,
    tunnelUrl: string
  ): Promise<{
    success: boolean;
    domain?: string;
    error?: string;
  }> {
    try {
      const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
      const registrationResult = await this.registerAgentWithCloudflare(
        employeeId,
        appRSAKeypair,
        tunnelUrl
      );

      if (registrationResult.success) {
        return {
          success: true,
          domain: registrationResult.domain,
        };
      } else {
        return {
          success: false,
          error: registrationResult.error,
        };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return {
        success: false,
        error: `Failed to create stable URL: ${errorMessage}`,
      };
    }
  }


  /**
   * Call verification service with rate limiting detection and backoff
   */
  async assertTeamSecurityAdministrator(teamId: string, email: string) {
    const snapshot = await this.callManagementService<{teams: {teamId:string;members:{email:string;role:string;status:string}[]}[]}>('team/access', {}, 3, 'GET');
    const team = snapshot.teams.find(team => team.teamId === teamId);
    if (!team?.members.some(member => member.email === email.trim().toLowerCase() && member.role === 'team_admin' && member.status === 'accepted'))
      throw Error('Current accepted team administrator required');
  }

  async createAccountTeam(input: { name: string; requestId: string }) {
    const { createAccountTeam } = await import('./account-team-setup');
    const settings = await this.resolveSystemSettingsService();
    if (!settings) throw Error('Managing computer settings unavailable');
    return createAccountTeam(this.storageManager, settings, input,
      body => this.callManagementService('team/setup', body, 3));
  }

  private accountRecovery?: { at: number; running?: Promise<boolean> };
  /** One shared attempt per burst of 401s, then at most every five minutes. */
  private recoverAccountSession(): Promise<boolean> {
    const state = this.accountRecovery ??= { at: 0 };
    if (state.running) return state.running;
    if (Date.now() - state.at < 5 * 60 * 1000) return Promise.resolve(false);
    state.at = Date.now();
    state.running = UserOAuthRouter.refreshAccessToken(this.storageManager)
      .then(token => {
        console.log('[RemoteAccess] Account session recovery', { recovered: Boolean(token) });
        return Boolean(token);
      }, error => {
        console.warn('[RemoteAccess] Account session recovery failed', { error: error instanceof Error ? error.message : String(error) });
        return false;
      })
      .finally(() => { state.running = undefined; });
    return state.running;
  }

  private async callManagementService<T>(
    endpoint: string,
    payload: any,
    retryCount = 0,
    method: string = 'POST'
  ): Promise<T> {
    const fetch = await getFetch();
    const url = `${this.managementServiceUrl}/${endpoint}`;

    verboseLog(`🔗 [Worker] Calling verification service: ${url}`);
    verboseLog(`🔗 [Worker] Payload:`, {
      endpoint,
      employeeId: payload.employeeId ?? undefined,
      userId: payload.userId ?? undefined,
      tunnelUrl: payload.mcpServerInfo?.tunnelUrl ?? payload.tunnelUrl,
    });

    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'aglit-ai-desktop/1.0.0',
      ...(endpoint === 'team/setup' ? { Origin: new URL(url).origin } : {}),
    };

    let unifiedStorage: UnifiedOAuthStorage | null = null;
    let activeSession: UserOAuthSession | null = null;
    let publicApiSessionId: string | null = null;
    let publicApiCsrfToken: string | null = null;
    let desktopOAuthSessionId: string | null = null;
    let bearerAccessToken: string | undefined;

    const computerUse = process.argv.includes('--computer-use');
    if (computerUse) {
      const {requireApplicationAuthorization} = await import('../user/account-server-service');
      const {origin, credentials} = await requireApplicationAuthorization(this.storageManager);
      if (new URL(url).origin !== origin) throw Error('Aglit account server does not match the remote access server');
      publicApiSessionId = credentials.sessionId;
      publicApiCsrfToken = credentials.csrfToken;
    } else try {
      try {
        unifiedStorage =
          (await this.storageManager.get<UnifiedOAuthStorage>(
            OAuthStorageHelper.STORAGE_KEY,
            'sessions'
          )) || null;
      } catch (storageError) {
        console.warn('⚠️ [Worker] Failed to load unified OAuth storage:', storageError);
      }

      activeSession = unifiedStorage
        ? OAuthStorageHelper.getExplicitCurrentSession(unifiedStorage)
        : null;
      const publicApiSession = activeSession?.publicApiSession;
      desktopOAuthSessionId = activeSession?.sessionId ?? null;
      publicApiSessionId = publicApiSession?.sessionId?.trim() || null;
      publicApiCsrfToken = publicApiSession?.csrfToken?.trim() || null;

      // Use instance access token if provided, otherwise try to get persisted token
      bearerAccessToken = this.accessToken;
      if (!bearerAccessToken) {
        bearerAccessToken =
          (await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(this.storageManager)) ||
          undefined;
      }
      if (!bearerAccessToken) {
        // Fallback to cookie approach
        bearerAccessToken = this.getAccessTokenFromCookies() || undefined;
      }

      if (!publicApiSessionId && bearerAccessToken) {
        verboseLog('✅ [Worker] Using OAuth authorization header');
      } else if (publicApiSessionId) {
        verboseLog('✅ [Worker] Using public API session cookie authentication');
      } else {
        console.warn('⚠️ [Worker] No access token found - request may fail with 401');
      }
    } catch (error) {
      console.warn('⚠️ [Worker] Failed to get access token:', error);
    }

    if (!publicApiSessionId && !bearerAccessToken) {
      throw new RegistrationError(
        'Remote access auth not ready (no public API session or access token available)',
        true
      );
    }

    const buildAuthHeaders = (mode: 'cookie' | 'bearer'): Record<string, string> => {
      const headers = { ...baseHeaders };
      if (mode === 'cookie' && publicApiSessionId) {
        headers['Cookie'] = `aglit_session_id=${encodeURIComponent(publicApiSessionId)}`;
        if (publicApiCsrfToken) {
          headers['X-AGLIT-CSRF'] = publicApiCsrfToken;
        }
      } else if (mode === 'bearer' && bearerAccessToken) {
        headers['Authorization'] = `Bearer ${bearerAccessToken}`;
      }
      return headers;
    };

    const initialAuthMode: 'cookie' | 'bearer' = publicApiSessionId
      ? 'cookie'
      : bearerAccessToken
        ? 'bearer'
        : 'cookie';

    const clearStoredPublicApiSession = async (): Promise<void> => {
      if (!unifiedStorage || !activeSession || !desktopOAuthSessionId) {
        return;
      }
      const current = unifiedStorage.userSessions[desktopOAuthSessionId];
      if (!current?.publicApiSession) {
        return;
      }
      const updatedSession: UserOAuthSession = {
        ...current,
        publicApiSession: undefined,
      };
      const updatedStorage = OAuthStorageHelper.addSession(unifiedStorage, updatedSession);
      await this.storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);
      unifiedStorage = updatedStorage;
      activeSession = updatedSession;
      publicApiSessionId = null;
      publicApiCsrfToken = null;
      verboseLog('🧹 [Worker] Cleared stale public API session after 401');
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: buildAuthHeaders(initialAuthMode),
        body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(payload),
        // Prevent deployments or network blips from hanging the worker indefinitely
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown fetch error while contacting service';
      this.log(`⚠️ [Worker] Management service request failed: ${message}`);
      throw new RegistrationError(`Verification service unreachable: ${message}`, true);
    }

    verboseLog(`🔗 [Worker] Response status: ${response.status} ${response.statusText}`);

    if (!computerUse && response.status === 401 && initialAuthMode === 'cookie' && publicApiSessionId) {
      await clearStoredPublicApiSession();
      if (bearerAccessToken) {
        verboseLog(
          '🔄 [Worker] Retrying management request with bearer auth after stale session 401'
        );
        response = await fetch(url, {
          method,
          headers: buildAuthHeaders('bearer'),
          body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(payload),
          signal: AbortSignal.timeout(15000),
        });
        verboseLog(`🔗 [Worker] Retry response status: ${response.status} ${response.statusText}`);
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      verboseLog(`❌ [Worker] Error response:`, errorText);

      // Handle rate limiting specifically
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const retryAfterMs = retryAfter ? parseInt(retryAfter) * 1000 : 30000; // 30 second default

        this.log(`⚠️ [Verification] Rate limited (429). Retry after: ${retryAfterMs}ms`);

        // Implement exponential backoff for retries
        if (retryCount < 3) {
          const baseMs = 30000; // 30 seconds
          const maxMs = 300000; // 5 minutes
          const backoffMs = Math.min(baseMs * Math.pow(2, retryCount), maxMs);
          const jitter = Math.random() * 1000; // Add jitter to prevent thundering herd
          const totalWait = Math.max(retryAfterMs, backoffMs) + jitter;

          this.log(
            `🔄 [Verification] Backing off for ${Math.round(totalWait)}ms (attempt ${retryCount + 1}/3)`
          );
          await new Promise(resolve => setTimeout(resolve, totalWait));

          return this.callManagementService<T>(endpoint, payload, retryCount + 1);
        }

        throw new RateLimitError(
          `Rate limited by verification service. Try again later.`,
          retryAfterMs
        );
      }

      // Handle authentication errors (401)
      if (response.status === 401) {
        verboseLog('❌ [Worker] Authentication failed (401)');
        // The account server can lose a session (an outage, a store restore). A Google
        // sign-in still holds its refresh token: get a new session like a sign-in would
        // and retry once, instead of leaving the computer signed out.
        if (retryCount === 0 && await this.recoverAccountSession()) {
          return this.callManagementService<T>(endpoint, payload, 1, method);
        }

        throw new RegistrationError(
          'Authentication failed. Please authenticate through the OAuth flow in the desktop app. ' +
            'Go to Settings > Account to sign in again.',
          false
        );
      }

      // Handle other HTTP errors
      if (response.status >= 500) {
        throw new RegistrationError(
          `Verification service unavailable (${response.status}): ${errorText}`,
          true
        );
      }

      throw new RegistrationError(
        `Verification service error (${response.status}): ${errorText}`,
        false,
        response.status
      );
    }

    return response.json() as T;
  }

  // ===============================
  // PRIVATE STORAGE AND MIGRATION METHODS
  // ===============================

  /**
   * Read mappings from storage using StorageManager
   */
  private async readMappings(): Promise<RemoteAccessMapping[]> {
    try {
      const mappingsDbPath = this.storageManager.getFullFilePath(
        ['remote-access', 'mappings.json'],
        { ensureParent: false }
      );

      let rawContent: string;
      try {
        rawContent = await fsPromises.readFile(mappingsDbPath, 'utf8');
      } catch (error: any) {
        if (error?.code === 'ENOENT') {
          return [];
        }
        throw error;
      }

      let parsed: Record<string, RemoteAccessMapping> | null = null;
      try {
        parsed = JSON.parse(rawContent) as Record<string, RemoteAccessMapping>;
      } catch (parseError) {
        console.warn('⚠️ [RemoteAccess] Failed to parse remote-access mappings JSON:', parseError);
        return [];
      }

      if (!parsed || typeof parsed !== 'object') {
        return [];
      }

      const mappings: RemoteAccessMapping[] = [];
      for (const [employeeId, mapping] of Object.entries(parsed)) {
        if (!mapping || typeof mapping !== 'object') {
          continue;
        }
        if (mapping.employeeId && mapping.employeeId !== employeeId) {
          mappings.push(this.applyMappingDefaults(mapping));
          continue;
        }
        mappings.push(
          this.applyMappingDefaults({
            ...mapping,
            employeeId,
          })
        );
      }

      return mappings;
    } catch (error) {
      console.error('⚠️ [RemoteAccess] Failed to read mappings:', error);
      return [];
    }
  }

  /**
   * Load mappings from disk and register enabled agents with status tracker
   */
  private async loadMappingsFromDisk(): Promise<void> {
    try {
      const mappings = await this.readMappings();

      if (!this.startupRuntimeRecoveryApplied) {
        await this.resetEphemeralTunnelRuntimeState(mappings);
        this.startupRuntimeRecoveryApplied = true;
      }

      // Clean up orphaned mappings on startup
      await this.cleanupOrphanedMappings(mappings);

      // Re-read mappings after cleanup
      const cleanMappings = await this.readMappings();
      if (cleanMappings.length > 0) {
        verboseLog(
          `📖 [RemoteAccess] ${cleanMappings.length} remote access mappings available in storage`
        );

        this.enabledAgents.clear();

        // Load enabled agents into memory and register with status tracker
        const enabledMappings = cleanMappings.filter(mapping => mapping.enabled);
        if (enabledMappings.length > 0) {
          verboseLog(
            `🔄 [RemoteAccess] Loading ${enabledMappings.length} enabled agents into memory`
          );

          for (const mapping of enabledMappings) {
            // Register agent for status monitoring during recovery
            this.registerAgentStatus(mapping.employeeId, {
              subdomainHash: mapping.subdomainHash,
              allowedPlatforms: ['desktop', 'web'],
            });
            verboseLog(
              `📊 [RemoteAccess] Registered agent ${mapping.employeeId} with status tracker during recovery`
            );

            if (!this.requiresDedicatedAgentTunnel(mapping)) {
              this.enabledAgents.delete(mapping.employeeId);
              this.stopAgentHeartbeat(mapping.employeeId);
              this.agentTunnels.delete(mapping.employeeId);
              if (mapping.tunnelUrl || mapping.tunnelPid || mapping.tunnelStatus !== 'stopped') {
                mapping.tunnelUrl = undefined;
                mapping.tunnelPid = undefined;
                mapping.tunnelStatus = 'stopped';
                mapping.isActive = false;
                mapping.updatedAt = new Date().toISOString();
                await this.saveMapping(mapping);
              }
              const sharedTunnelUrl = this.userRemoteAccessTunnel?.info?.url;
              if (sharedTunnelUrl) {
                try {
                  const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
                  const registrationResult = await this.registerAgentWithCloudflare(
                    mapping.employeeId,
                    appRSAKeypair,
                    sharedTunnelUrl
                  );
                  if (registrationResult.success) {
                    mapping.isActive = true;
                    mapping.updatedAt = new Date().toISOString();
                    await this.saveMapping(mapping);
                    verboseLog(
                      `✅ [RemoteAccess] Re-registered recovered shared-tunnel agent ${mapping.employeeId}`
                    );
                  } else {
                    verboseLog(
                      `⚠️ [RemoteAccess] Failed to re-register recovered shared-tunnel agent ${mapping.employeeId}: ${registrationResult.error}`
                    );
                  }
                } catch (error) {
                  verboseLog(
                    `⚠️ [RemoteAccess] Error re-registering recovered shared-tunnel agent ${mapping.employeeId}: ${error instanceof Error ? error.message : error}`
                  );
                }
              }
              verboseLog(
                `🔄 [RemoteAccess] Using shared user tunnel for recovered agent ${mapping.employeeId}`
              );
              continue;
            }

            // Restore tunnel entry to in-memory map if we have persisted info
            if (mapping.tunnelPid && mapping.tunnelUrl) {
              const tunnelEntry = {
                process: { pid: mapping.tunnelPid } as any,
                info: {
                  targetType: 'agent' as const,
                  employeeId: mapping.employeeId,
                  url: mapping.tunnelUrl,
                  localPort: this.tunnelConfig.localPort,
                  startedAt: new Date().toISOString(),
                  lastHeartbeat: new Date().toISOString(),
                  status: 'active' as const,
                },
                heartbeatInterval: null as NodeJS.Timeout | null,
              };
              this.agentTunnels.set(mapping.employeeId, tunnelEntry);
              verboseLog(
                `🔄 [RemoteAccess] Restored tunnel entry with PID ${mapping.tunnelPid} for agent ${mapping.employeeId}`
              );
              // Don't set cooldown on restored tunnels - let the health check verify they're working
              // If the tunnel is healthy, it will be detected immediately
              // If the tunnel is broken, it needs to be recreated immediately
              verboseLog(
                `✅ [RemoteAccess] Skipping cooldown for restored tunnel ${mapping.employeeId}; health check will verify connectivity`
              );
            }

            // Register agent-specific routing during recovery (for stable domains and tunnel URLs)
            let routingUrl = null;
            if (mapping.domain && mapping.domain.length > 0) {
              routingUrl = `https://${mapping.domain}`;
              verboseLog(`🔄 [RemoteAccess] Using stable domain for routing: ${routingUrl}`);
            } else if (mapping.tunnelUrl) {
              routingUrl = `https://${mapping.tunnelUrl}`;
              verboseLog(`🔄 [RemoteAccess] Using tunnel URL for routing: ${routingUrl}`);
            }

            if (routingUrl) {
              try {
                const routingRegistered = await this.registerAgentRouting(
                  mapping.employeeId,
                  routingUrl
                );
                if (routingRegistered) {
                  // Remove expressPort from mapping since we're using dynamic routing
                  if (mapping.expressPort) {
                    delete mapping.expressPort;
                    await this.saveMapping(mapping);
                  }
                  verboseLog(
                    `✅ [RemoteAccess] Registered routing for recovered agent ${mapping.employeeId} with dynamic routing`
                  );
                }
              } catch (error) {
                console.error(
                  `❌ [RemoteAccess] Failed to register routing for recovered agent ${mapping.employeeId}:`,
                  error
                );
              }
            } else {
              verboseLog(
                `⏭️ [RemoteAccess] Skipping routing registration for agent ${mapping.employeeId} (no domain or tunnel URL available)`
              );
            }

            this.startAgentHeartbeat(mapping.employeeId);
            this.enabledAgents.add(mapping.employeeId);
            verboseLog(
              `🔄 [RemoteAccess] Recovered heartbeat for enabled agent ${mapping.employeeId}`
            );
          }
        }

        const shouldProvisionUserTunnel = await this.shouldProvisionUserTunnel(enabledMappings);
        if (shouldProvisionUserTunnel) {
          await this.ensureUserRemoteAccessForOwner();
        } else {
          this.log(
            'ℹ️ [RemoteAccess] No published agents or anywhere access enabled; skipping user tunnel provisioning'
          );
          await this.stopUserRemoteAccessRuntime();
        }
      } else {
        verboseLog('📖 [RemoteAccess] No existing remote access mappings found, starting fresh');
        if (await this.shouldProvisionUserTunnel([])) await this.ensureUserRemoteAccessForOwner();
        else await this.stopUserRemoteAccessRuntime();
      }
    } catch (error) {
      console.error('⚠️ [RemoteAccess] Failed to check mappings:', error);
    }
  }

  private async resetEphemeralTunnelRuntimeState(mappings: RemoteAccessMapping[]): Promise<void> {
    const mappingsToReset = mappings.filter(mapping => {
      if (!mapping || typeof mapping !== 'object') {
        return false;
      }
      if (!mapping.enabled) {
        return false;
      }
      return (
        typeof mapping.tunnelPid === 'number' ||
        mapping.tunnelStatus === 'running' ||
        mapping.tunnelStatus === 'starting' ||
        mapping.isActive === true
      );
    });

    if (mappingsToReset.length === 0) {
      return;
    }

    verboseLog(
      `🧹 [RemoteAccess] Resetting ephemeral tunnel runtime state for ${mappingsToReset.length} enabled mapping(s) on startup`
    );

    const updatedAt = new Date().toISOString();
    for (const mapping of mappingsToReset) {
      mapping.tunnelPid = undefined;
      mapping.tunnelStatus = 'stopped';
      mapping.isActive = false;
      mapping.updatedAt = updatedAt;
      await this.saveMapping(mapping);
    }
  }

  /**
   * Save single mapping using StorageManager
   */
  private async saveMapping(mapping: RemoteAccessMapping): Promise<void> {
    if (mapping.employeeId === 'root-agent')
      throw new Error('Persistent installed employee identity required');
    const pending = this.pendingMappingSaves.get(mapping.employeeId);
    if (pending) {
      pending.latest = mapping;
      clearTimeout(pending.timer);
      pending.timer = setTimeout(() => {
        void this.flushMappingSave(mapping.employeeId);
      }, 250);
      return pending.promise;
    }

    let resolveFn: () => void;
    let rejectFn: (reason?: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    const timer = setTimeout(() => {
      void this.flushMappingSave(mapping.employeeId);
    }, 250);

    this.pendingMappingSaves.set(mapping.employeeId, {
      timer,
      promise,
      resolve: resolveFn!,
      reject: rejectFn!,
      latest: mapping,
    });

    return promise;
  }

  private async flushMappingSave(employeeId: string): Promise<void> {
    const pending = this.pendingMappingSaves.get(employeeId);
    if (!pending) {
      return;
    }

    this.pendingMappingSaves.delete(employeeId);
    clearTimeout(pending.timer);

    try {
      // Strip ephemeral snapshot data before persisting - these accumulate over time
      // and should not be stored in the config file (causes 50MB+ bloat)
      const { browserSnapshotsBySession, terminalSnapshotsBySession, ...persistableMapping } =
        pending.latest;
      await this.storageManager.put('remote-access/mappings', employeeId, persistableMapping);
      verboseLog(`💾 [RemoteAccess] Saved remote access mapping for agent: ${employeeId}`);
      pending.resolve();
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to save mapping for agent ${employeeId}:`, error);
      pending.reject(error);
    }
  }

  /**
   * Force any pending mapping writes to flush immediately. Useful when we need
   * deterministic persistence (e.g., before a process shutdown or after a stream ends).
   */
  async forceFlushPendingMappings(employeeId?: string): Promise<void> {
    if (employeeId) {
      await this.flushMappingSave(employeeId);
      return;
    }

    const pendingAgents = Array.from(this.pendingMappingSaves.keys());
    for (const id of pendingAgents) {
      await this.flushMappingSave(id);
    }
  }

  /**
   * Delete mapping using StorageManager
   */
  private async deleteMapping(employeeId: string): Promise<void> {
    try {
      await this.storageManager.delete('remote-access/mappings', employeeId);
      verboseLog(`🗑️ [RemoteAccess] Deleted remote access mapping for agent: ${employeeId}`);
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to delete mapping for agent ${employeeId}:`, error);
      throw error;
    }
  }

  /**
   * Load persisted user tunnel state to support reuse after restarts.
   */
  private async loadUserTunnelState(userId: string): Promise<UserTunnelState | null> {
    if (typeof this.storageManager.get !== 'function') {
      return null;
    }

    try {
      return (
        (await this.storageManager.get<UserTunnelState>(this.userTunnelStateDatabase, userId)) ??
        null
      );
    } catch (error) {
      console.warn(
        `⚠️ [RemoteAccess] Failed to load stored user tunnel state for ${userId}:`,
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Persist user tunnel state (best-effort; failures are non-fatal).
   */
  private async saveUserTunnelState(userId: string, state: UserTunnelState): Promise<void> {
    if (typeof this.storageManager.put !== 'function') {
      return;
    }

    try {
      await this.storageManager.put(this.userTunnelStateDatabase, userId, state);
    } catch (error) {
      console.warn(
        `⚠️ [RemoteAccess] Failed to persist user tunnel state for ${userId}:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  private async reconcileSharedTunnelMappings(sharedTunnelUrl: string): Promise<void> {
    const mappings = await this.readMappings();
    const relevantMappings = mappings.filter(
      mapping =>
        mapping.enabled &&
        this.mappingNeedsRemoteTunnel(mapping) &&
        !this.requiresDedicatedAgentTunnel(mapping)
    );

    const relevantIds = new Set(relevantMappings.map(mapping => mapping.employeeId));
    for (const employeeId of this.sharedAgentRegistrations.keys()) {
      if (!relevantIds.has(employeeId)) this.sharedAgentRegistrations.delete(employeeId);
    }
    if (relevantMappings.length === 0) return;

    const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
    const signature = JSON.stringify([appRSAKeypair.publicKey, sharedTunnelUrl, this.getRemoteAccessServerPort()]);
    for (const mapping of relevantMappings) {
      const receipt = this.sharedAgentRegistrations.get(mapping.employeeId);
      if (mapping.isActive && receipt?.signature === signature &&
          Date.now() - receipt.registeredAt < 60 * 60 * 1000) continue;
      try {
        const registrationResult = await this.registerAgentWithCloudflare(
          mapping.employeeId,
          appRSAKeypair,
          sharedTunnelUrl
        );
        if (!registrationResult.success) {
          verboseLog(
            `⚠️ [RemoteAccess] Failed shared-tunnel reconciliation for ${mapping.employeeId}: ${registrationResult.error}`
          );
          continue;
        }
        if (!mapping.isActive) {
          mapping.isActive = true;
          mapping.updatedAt = new Date().toISOString();
          await this.saveMapping(mapping);
        }
      } catch (error) {
        verboseLog(
          `⚠️ [RemoteAccess] Error reconciling shared-tunnel mapping ${mapping.employeeId}: ${error instanceof Error ? error.message : error}`
        );
      }
    }
  }

  /**
   * Remove persisted user tunnel state when no longer valid.
   */
  private async clearUserTunnelState(userId: string): Promise<void> {
    if (typeof this.storageManager.delete !== 'function') {
      return;
    }

    try {
      await this.storageManager.delete(this.userTunnelStateDatabase, userId);
    } catch (error) {
      console.warn(
        `⚠️ [RemoteAccess] Failed to clear stored user tunnel state for ${userId}:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  /**
   * Save individual agent remote access configuration file
   * @param employeeId Agent identifier
   * @param config Configuration data to save
   */
  async saveAgentConfig(employeeId: string, config: RemoteAccessMapping): Promise<void> {
    try {
      await this.storageManager.put('remote-access', employeeId, config);
      verboseLog(`💾 [RemoteAccess] Saved individual config for agent: ${employeeId}`);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to save individual config for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * Read individual agent remote access configuration file
   * @param employeeId Agent identifier
   * @returns Configuration data or null if not found
   */
  async readAgentConfig(employeeId: string): Promise<RemoteAccessMapping | null> {
    try {
      const config = await this.storageManager.get<RemoteAccessMapping>('remote-access', employeeId);
      if (config) {
        verboseLog(`📖 [RemoteAccess] Read individual config for agent: ${employeeId}`);
      }
      return config;
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to read individual config for agent ${employeeId}:`,
        error
      );
      return null;
    }
  }

  /**
   * Delete individual agent remote access configuration file
   * @param employeeId Agent identifier
   */
  async deleteAgentConfig(employeeId: string): Promise<void> {
    try {
      await this.storageManager.delete('remote-access', employeeId);
      verboseLog(`🗑️ [RemoteAccess] Deleted individual config for agent: ${employeeId}`);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to delete individual config for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * List all individual agent configuration files
   * @returns Array of agent IDs that have individual config files
   */
  async listAgentConfigs(): Promise<string[]> {
    try {
      const employeeIds = await this.storageManager.list('remote-access');
      verboseLog(`📋 [RemoteAccess] Found ${employeeIds.length} individual agent configs`);
      return employeeIds;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to list individual agent configs:`, error);
      return [];
    }
  }

  /**
   * Clean up orphaned remote access mappings for deleted agents
   */
  private async cleanupOrphanedMappings(mappings: RemoteAccessMapping[]): Promise<void> {
    if (mappings.length === 0) return;

    try {
      verboseLog(
        `🧹 [RemoteAccess] Checking ${mappings.length} remote access mappings for orphaned agents...`
      );

      // Get the EmployeeManagementService to check which agents exist
      const { container } = await import('tsyringe');

      // Check if EmployeeManagementService is registered yet
      if (!container.isRegistered('EmployeeManagementService')) {
        verboseLog(
          `⏭️ [RemoteAccess] EmployeeManagementService not yet registered, skipping orphaned mappings cleanup`
        );
        return;
      }

      const employeeManagementService = container.resolve('EmployeeManagementService') as any;

      const allAgents = await employeeManagementService.getAllAgents();
      const existingEmployeeIds = new Set(allAgents.map((agent: any) => agent.id));

      verboseLog(
        `🔍 [RemoteAccess] Found ${existingEmployeeIds.size} existing agents, checking mappings...`
      );

      let orphanedCount = 0;
      for (const mapping of mappings) {
        if (!existingEmployeeIds.has(mapping.employeeId)) {
          verboseLog(
            `🧹 [RemoteAccess] Found orphaned mapping for deleted agent: ${mapping.employeeId}`
          );

          try {
            // Kill any active tunnel process
            if (mapping.tunnelPid) {
              try {
                process.kill(mapping.tunnelPid, 'SIGTERM');
                verboseLog(
                  `🔪 [RemoteAccess] Killed orphaned tunnel process ${mapping.tunnelPid} for deleted agent: ${mapping.employeeId}`
                );
              } catch (killError) {
                verboseLog(
                  `⚠️ [RemoteAccess] Could not kill process ${mapping.tunnelPid} (may already be dead): ${killError}`
                );
              }
            }

            // Unregister DNS record from Cloudflare Worker
            if (mapping.subdomainHash) {
              try {
                verboseLog(
                  `🌐 [RemoteAccess] Attempting to unregister orphaned DNS record for ${mapping.employeeId}`
                );
                const unregistrationResult = await this.unregisterAgentDNS(
                  mapping.employeeId,
                  mapping.subdomainHash
                );

                if (unregistrationResult.success) {
                  verboseLog(
                    `✅ [RemoteAccess] Successfully unregistered orphaned DNS record for agent: ${mapping.employeeId}`
                  );
                } else {
                  console.warn(
                    `⚠️ [RemoteAccess] Failed to unregister orphaned DNS record for ${mapping.employeeId}:`,
                    unregistrationResult.error
                  );
                }
              } catch (dnsError) {
                console.warn(
                  `⚠️ [RemoteAccess] DNS unregistration error for orphaned agent ${mapping.employeeId}:`,
                  dnsError
                );
                // Continue with local cleanup even if DNS cleanup fails
              }
            }

            // Remove the mapping file
            await this.deleteMapping(mapping.employeeId);
            orphanedCount++;
          } catch (cleanupError) {
            console.error(
              `❌ [RemoteAccess] Failed to cleanup orphaned mapping for ${mapping.employeeId}:`,
              cleanupError
            );
          }
        }
      }

      if (orphanedCount > 0) {
        verboseLog(`✅ [RemoteAccess] Cleaned up ${orphanedCount} orphaned remote access mappings`);
      } else {
        verboseLog(`✅ [RemoteAccess] No orphaned remote access mappings found`);
      }
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to cleanup orphaned mappings:`, error);
    }
  }

  /**
   * Initialize tunnel event handlers that automatically update agent mappings
   */
  private initializeTunnelEventHandlers(): void {
    this.on('tunnel-started', (tunnel: TunnelInfo) => {
      const targetDescription =
        tunnel.targetType === 'user'
          ? `user remote access${tunnel.userId ? ` (${tunnel.userId})` : ''}`
          : `agent ${tunnel.employeeId ?? 'unknown'}`;
      verboseLog(
        `🌐 [RemoteAccess] ${this.tunnelProviderLabel()} tunnel started for ${targetDescription}: ${tunnel.url}`
      );
      // Note: Mapping update is handled in handleUrlFound() during tunnel creation
      // Removing redundant updateTunnelUrl() call to prevent race conditions
    });

    this.on('tunnel-stopped', (tunnel: TunnelInfo) => {
      verboseLog(`🛑 [RemoteAccess] ${this.tunnelProviderLabel()} tunnel stopped: ${tunnel.url}`);
    });

    this.on('tunnel-error', (event: TunnelStatusEvent) => {
      verboseLog(`⚠️ [RemoteAccess] ${this.tunnelProviderLabel()} tunnel error: ${event.error}`);
    });
  }

  /**
   * Get cloudflared binary path (bundled or system)
   */
  /**
   * Start tunnel and wait for URL - simple sequential approach
   */
  private async ensureAgentTunnelInitialized(employeeId: string): Promise<string> {
    const existingStartup = this.agentTunnelStartupPromises.get(employeeId);
    if (existingStartup) {
      verboseLog(`⏳ [Tunnel] Reusing in-flight tunnel startup for ${employeeId}`);
      return await existingStartup;
    }

    const startupPromise = this.withSerializedTunnelStartup(async () => {
      // Check if this is a dedicated tunnel (MCP/public chat) - allow even if global provisioning is disabled
      const mapping = await this.getRemoteAccessMapping(employeeId);
      const isDedicatedTunnel = mapping && this.requiresDedicatedAgentTunnel(mapping);

      if (!this.agentTunnelProvisioningAllowed && !isDedicatedTunnel) {
        throw new Error('Agent tunnel provisioning disabled on this instance');
      }

      if (isDedicatedTunnel) {
        console.log(
          `✅ [Tunnel] Allowing dedicated tunnel creation for ${employeeId} (bypassing global provisioning check)`
        );
      }
      if (!this.ensureWorkerModeEnabled(`agent tunnel initialization for ${employeeId}`)) {
        throw new Error('Remote access worker mode disabled on this instance');
      }

      // Check if existing tunnel is still alive
      const existing = this.agentTunnels.get(employeeId);
      if (existing?.process?.pid && existing.info?.url) {
        try {
          // Test if PID still exists (throws if dead)
          process.kill(existing.process.pid, 0);

          if (!this.remoteGatewayReady) {
            verboseLog(
              `⏳ [Tunnel] Gateway initializing; trusting existing tunnel ${existing.info.url}`
            );
            return existing.info.url;
          }

          // PID exists, but also check if tunnel URL is reachable
          const isReachable = await this.checkTunnelReachability(existing.info.url, employeeId);
          if (isReachable) {
            verboseLog(`✅ [Tunnel] Reusing active tunnel for ${employeeId}: ${existing.info.url}`);
            return existing.info.url;
          } else {
            verboseLog(
              `🔍 [Tunnel] PID ${existing.process.pid} alive but tunnel ${existing.info.url} unreachable, creating new tunnel`
            );
            // Clean up tunnel with dead URL
            void this.cleanupAgentTunnel(employeeId);
          }
        } catch (error) {
          verboseLog(
            `🔍 [Tunnel] Previous PID ${existing.process.pid} is dead, creating new tunnel`
          );
          // Clean up dead tunnel entry
          void this.cleanupAgentTunnel(employeeId);
        }
      }

      // Start new tunnel and wait for URL
      verboseLog(`🚀 [Tunnel] Starting new tunnel for ${employeeId}`);
      return await this.initializeAgentTunnel(employeeId);
    });

    this.agentTunnelStartupPromises.set(employeeId, startupPromise);
    try {
      return await startupPromise;
    } finally {
      if (this.agentTunnelStartupPromises.get(employeeId) === startupPromise) {
        this.agentTunnelStartupPromises.delete(employeeId);
      }
    }
  }

  /**
   * Initialize tunnel for a specific agent
   */
  private async initializeAgentTunnel(employeeId: string): Promise<string> {
    try {
      this.log(`🚀 Starting dedicated tunnel for agent: ${employeeId}`);

      // Start tunnel for this specific agent
      const tunnel = await this.startAgentTunnel(employeeId);
      this.log(`✅ Tunnel started for agent ${employeeId}: ${tunnel.url}`);

      return tunnel.url;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.log(`❌ Failed to initialize tunnel for agent ${employeeId}: ${errorMessage}`);
      throw new Error(`Failed to start tunnel for agent ${employeeId}: ${errorMessage}`);
    }
  }

  /**
   * Start remote tunnel for a specific agent
   */
  private async startAgentTunnel(employeeId: string): Promise<TunnelInfo> {
    // Check if this is a dedicated tunnel (MCP/public chat) - allow even if global provisioning is disabled
    const mapping = await this.getRemoteAccessMapping(employeeId);
    const isDedicatedTunnel = mapping && this.requiresDedicatedAgentTunnel(mapping);

    if (!this.agentTunnelProvisioningAllowed && !isDedicatedTunnel) {
      throw new Error('Agent tunnel provisioning disabled on this instance');
    }

    if (isDedicatedTunnel) {
      console.log(
        `✅ [Tunnel] Starting dedicated tunnel for ${employeeId} (bypassing global provisioning check)`
      );
    }
    if (!this.ensureWorkerModeEnabled(`starting agent tunnel for ${employeeId}`)) {
      throw new Error('Remote access worker mode disabled on this instance');
    }

    // Check if tunnel already exists for this agent
    const existingTunnel = this.agentTunnels.get(employeeId);
    if (existingTunnel) {
      this.log(`🔄 [RemoteAccess] Cleaning up existing tunnel for agent ${employeeId}`);
      void this.cleanupAgentTunnel(employeeId);
      // Wait a moment for cleanup to complete
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    const provider = this.getTunnelProviderOrThrow();
    const dependenciesReady = await provider.ensureDependencies();
    if (!dependenciesReady) {
      throw new Error('Tunnel provider dependencies are unavailable');
    }

    this.log(`🌐 Starting ${provider.displayName} tunnel for agent ${employeeId}...`);

    // Get the agent's Express app port from the mapping (before creating Promise)
    const agentPort = mapping?.expressPort || this.tunnelConfig.localPort;

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        void this.cleanupAgentTunnel(employeeId);
        reject(new Error(`Tunnel startup timeout (30 seconds) for agent ${employeeId}`));
      }, 30000);

      verboseLog(
        `🌐 [Tunnel] Creating tunnel for agent ${employeeId} pointing to localhost:${agentPort}`
      );

      const tunnelOptions = {
        employeeId,
        localPort: agentPort,
        metadata: { purpose: 'agent' },
      };
      const tunnelProcess = provider.spawnTunnel(tunnelOptions);
      // Allow the tunnel process to outlive the Electron parent so Anywhere Access keeps working.
      tunnelProcess.unref();

      // Track newly created tunnel to prevent premature cleanup
      if (tunnelProcess.pid) {
        this.recentlyCreatedTunnels.set(tunnelProcess.pid, {
          targetType: 'agent',
          employeeId,
          createdAt: Date.now(),
        });
        verboseLog(
          `🛡️ [Protection] Protecting tunnel PID ${tunnelProcess.pid} for ${employeeId} from cleanup for 60 seconds`
        );
      }

      // Create tunnel entry
      const tunnelEntry = {
        process: tunnelProcess,
        info: {
          targetType: 'agent' as const,
          employeeId: employeeId,
          url: '',
          localPort: agentPort,
          startedAt: new Date().toISOString(),
          status: 'starting' as const,
        },
        heartbeatInterval: null,
      };

      this.agentTunnels.set(employeeId, tunnelEntry);
      this.setupAgentTunnelHandlers(employeeId, provider, resolve, reject, timeoutId);
    });
  }

  /**
   * Setup tunnel process handlers for a specific agent
   */
  private setupAgentTunnelHandlers(
    employeeId: string,
    provider: TunnelProvider,
    resolve: (value: TunnelInfo) => void,
    reject: (reason?: any) => void,
    timeoutId: NodeJS.Timeout
  ): void {
    const tunnelEntry = this.agentTunnels.get(employeeId);
    if (!tunnelEntry) {
      reject(new Error(`Tunnel entry not found for agent ${employeeId}`));
      return;
    }

    const processEntry = tunnelEntry.process;
    let urlFound = false;

    if (!processEntry || !isChildProcess(processEntry)) {
      reject(new Error(`Tunnel process missing for agent ${employeeId}`));
      return;
    }

    const tunnelProcess = processEntry;

    // Helper function to handle URL found
    const handleUrlFound = async (tunnelUrl: string) => {
      if (urlFound) return;
      urlFound = true;
      clearTimeout(timeoutId);

      verboseLog(`✅ [Tunnel] URL found for agent ${employeeId}: ${tunnelUrl}`);

      const normalizedTunnelUrl = provider.normalizeUrl(tunnelUrl);
      if (normalizedTunnelUrl !== tunnelUrl) {
        verboseLog(`🔧 [Tunnel] Normalized tunnel URL for ${employeeId}: ${normalizedTunnelUrl}`);
      }

      tunnelEntry.info.url = normalizedTunnelUrl;
      tunnelEntry.info.status = 'active';

      // Save PID to existing mapping for cleanup tracking (minimal update)
      const mapping = await this.getRemoteAccessMapping(employeeId);
      verboseLog(
        `🔍 [DEBUG] handleUrlFound mapping check: mapping=${!!mapping}, enabled=${mapping?.enabled}, pid=${tunnelProcess.pid}`
      );
      if (mapping && tunnelProcess.pid) {
        // Note: Only track PID in memory, don't save mapping to avoid race conditions
        // monitorAgentTunnel handles all mapping updates to disk
        verboseLog(
          `💾 [Tunnel] Tracking PID ${tunnelProcess.pid} for agent ${employeeId} (in-memory only)`
        );
        verboseLog(`🔍 [DEBUG] Tunnel ready: tunnelUrl=${tunnelUrl}, employeeId=${employeeId}`);

        // Remove from recently created protection since it's now properly tracked
        this.recentlyCreatedTunnels.delete(tunnelProcess.pid);
      } else {
        verboseLog(
          `❌ [DEBUG] Failed to update mapping: mapping=${!!mapping}, enabled=${mapping?.enabled}, pid=${tunnelProcess.pid}`
        );
      }

      this.log(
        `✅ ${provider.displayName} tunnel active for agent ${employeeId}: ${normalizedTunnelUrl}`
      );
      this.startAgentHeartbeat(employeeId);
      this.emit('tunnel-started', tunnelEntry.info);
      resolve(tunnelEntry.info);
    };

    // Listen for tunnel URL in stdout
    tunnelProcess.stdout?.on('data', (data: Buffer) => {
      const output = data.toString();
      this.log(`[${employeeId}] cloudflared stdout: ${output.trim()}`);

      const matchedUrl = this.extractTunnelUrlFromOutput(output, provider);
      if (matchedUrl) {
        void handleUrlFound(matchedUrl);
      }
    });

    // Listen for tunnel URL in stderr (cloudflared outputs to stderr)
    tunnelProcess.stderr?.on('data', (data: Buffer) => {
      const output = data.toString();
      this.log(`[${employeeId}] cloudflared stderr: ${output.trim()}`);

      const tunnelUrl = this.extractTunnelUrlFromOutput(output, provider);

      if (tunnelUrl) {
        void handleUrlFound(tunnelUrl);
      }

      // Check for actual errors
      if (!urlFound && isFatalTunnelStartupOutput(output)) {
        clearTimeout(timeoutId);
        void this.cleanupAgentTunnel(employeeId);
        reject(new Error(`Tunnel startup failed for agent ${employeeId}: ${output}`));
      }
    });

    // Handle process exit
    tunnelProcess.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      this.log(`🛑 Tunnel process exited for agent ${employeeId}: code=${code}, signal=${signal}`);

      if (tunnelEntry.info) {
        tunnelEntry.info.status = 'inactive';
        this.emit('tunnel-stopped', tunnelEntry.info);
      }

      // Tunnel restart is handled by the heartbeat system - no auto-restart timers needed

      void this.cleanupAgentTunnel(employeeId);
    });

    tunnelProcess.on('error', (error: Error) => {
      clearTimeout(timeoutId);
      this.log(`❌ Tunnel process error for agent ${employeeId}: ${error.message}`);
      void this.cleanupAgentTunnel(employeeId);

      if (!urlFound) {
        reject(error);
      }
    });

    const configuredTunnelUrl = provider.getConfiguredTunnelUrl?.({
      employeeId,
      localPort: tunnelEntry.info.localPort,
      metadata: { purpose: 'agent' },
    });
    if (configuredTunnelUrl) {
      void handleUrlFound(configuredTunnelUrl);
    }
  }

  /**
   * Start heartbeat monitoring for a specific agent (independent of tunnel state)
   * Heartbeat continues running for enabled agents even when tunnels die
   */
  private startAgentHeartbeat(employeeId: string): void {
    // Skip heartbeat if both public chat and remote MCP features are globally disabled
    if (
      !this.remoteInfraConfig.features.publicChatEnabled &&
      !this.remoteInfraConfig.features.remoteMcpEnabled
    ) {
      verboseLog(
        `⏭️ [Heartbeat] Skipping agent heartbeat for ${employeeId} - publicChat and remoteMcp features are disabled`
      );
      return;
    }

    const existingHeartbeat = this.agentHeartbeats.get(employeeId);
    if (existingHeartbeat) {
      clearInterval(existingHeartbeat);
    }

    const runMonitor = () => {
      if (this.agentHeartbeatInFlight.has(employeeId)) {
        return;
      }

      this.agentHeartbeatInFlight.add(employeeId);
      void this.monitorAgentTunnel(employeeId)
        .catch(error => {
          console.error(`❌ [Heartbeat] Agent monitor failed for ${employeeId}:`, error);
        })
        .finally(() => {
          this.agentHeartbeatInFlight.delete(employeeId);
        });
    };

    const intervalDelay =
      AGENT_HEARTBEAT_INTERVAL_MS + Math.floor(Math.random() * AGENT_HEARTBEAT_JITTER_MS);
    const heartbeatInterval = setInterval(runMonitor, intervalDelay);
    heartbeatInterval.unref?.();

    this.agentHeartbeats.set(employeeId, heartbeatInterval);
    verboseLog(
      `🔄 [Heartbeat] Started dedicated heartbeat for ${employeeId} (every ${intervalDelay}ms)`
    );

    // Immediately trigger a monitor run so we don't wait for the first interval tick
    runMonitor();
  }

  /**
   * Simplified tunnel monitoring: create tunnel if needed, register with Cloudflare, update storage
   */
  private async monitorAgentTunnel(employeeId: string): Promise<void> {
    try {
      console.log(`🔍 [Monitor] Starting tunnel monitoring for ${employeeId}`);

      if (!this.remoteGatewayReady) {
        console.log(`⏳ [Monitor] Remote gateway not ready; deferring tunnel check for ${employeeId}`);
        return;
      }

      // Check if this agent requires a dedicated tunnel (MCP/public chat)
      const mapping = await this.getRemoteAccessMapping(employeeId);
      const needsDedicatedTunnel = mapping && this.requiresDedicatedAgentTunnel(mapping);

      // Allow dedicated agent tunnels even if user tunnel provisioning is disabled
      if (!this.agentTunnelProvisioningAllowed && !needsDedicatedTunnel) {
        console.log(`❌ [Monitor] Tunnel provisioning not allowed for non-dedicated tunnels`);
        return;
      }

      if (needsDedicatedTunnel) {
        console.log(`✅ [Monitor] Dedicated tunnel required - bypassing global provisioning check`);
      }
      if (!this.ensureWorkerModeEnabled(`monitoring agent tunnel for ${employeeId}`)) {
        console.log(`❌ [Monitor] Worker mode not enabled`);
        return;
      }

      if (!this.remoteInfraConfig.features.tunnelsEnabled) {
        console.log(`❌ [Monitor] Tunnels not enabled in config`);
        return;
      }

      const cooldownUntil = this.agentTunnelCooldowns.get(employeeId);
      if (cooldownUntil && cooldownUntil > Date.now()) {
        console.log(
          `⏳ [Monitor] Skipping tunnel restart for agent ${employeeId}; cooldown active for ${Math.ceil((cooldownUntil - Date.now()) / 1000)}s`
        );
        return;
      }
      this.clearAgentTunnelCooldown(employeeId);

      if (!mapping || !mapping.enabled) {
        console.log(`❌ [Monitor] No mapping or mapping not enabled`);
        return;
      }

      // If both MCP and public chat are disabled, treat as disabled (no tunnel needed)
      if (!mapping.remoteMcpEnabled && !mapping.publicChatEnabled) {
        console.log(`❌ [Monitor] Both MCP and public chat disabled, no tunnel needed`);
        this.enabledAgents.delete(employeeId);
        this.stopAgentHeartbeat(employeeId);
        void this.cleanupAgentTunnel(employeeId);
        return;
      }

      console.log(
        `🔍 [Monitor] Mapping loaded - remoteMcpEnabled: ${mapping.remoteMcpEnabled}, publicChatEnabled: ${mapping.publicChatEnabled}`
      );
      console.log(
        `🔍 [Monitor] requiresDedicatedAgentTunnel: ${this.requiresDedicatedAgentTunnel(mapping)}`
      );

      if (!this.requiresDedicatedAgentTunnel(mapping)) {
        console.log(`❌ [Monitor] Dedicated tunnel not required, returning early`);
        if (this.agentTunnels.has(employeeId)) {
          verboseLog(
            `♻️ [Monitor] Cleaning up dedicated tunnel for ${employeeId}; shared user tunnel in use`
          );
          void this.cleanupAgentTunnel(employeeId);
          this.agentTunnels.delete(employeeId);
        }
        if (mapping.tunnelUrl || mapping.tunnelPid) {
          mapping.tunnelUrl = undefined;
          mapping.tunnelPid = undefined;
          mapping.tunnelStatus = 'stopped';
          mapping.isActive = false;
          mapping.updatedAt = new Date().toISOString();
          await this.saveMapping(mapping);
        }
        return;
      }

      // Step 1: Check if tunnel is needed (no mapping or NXDOMAIN)
      let needsNewTunnel = false;
      const tunnelEntry = this.agentTunnels.get(employeeId);

      console.log(
        `🔍 [Monitor] Tunnel entry exists: ${!!tunnelEntry}, PID: ${tunnelEntry?.process?.pid || 'none'}`
      );

      if (!tunnelEntry) {
        console.log(`🆕 [Monitor] No tunnel entry for agent ${employeeId}, creating new one`);
        needsNewTunnel = true;
      } else if (!tunnelEntry.process?.pid || tunnelEntry.process.pid === 0) {
        // pid 0 means placeholder entry from heartbeat, check if actual tunnel exists
        if (mapping.tunnelUrl) {
          if (!this.remoteGatewayReady) {
            verboseLog(
              `⏳ [Monitor] Gateway initializing; deferring health check for ${mapping.tunnelUrl}`
            );
          } else {
            const isReachable = await this.checkTunnelReachability(mapping.tunnelUrl, employeeId);
            if (!isReachable) {
              verboseLog(
                `🔍 [Monitor] Placeholder tunnel entry exists but tunnel ${mapping.tunnelUrl} unreachable, creating new one`
              );
              needsNewTunnel = true;
            } else {
              verboseLog(
                `🔍 [Monitor] Placeholder tunnel entry exists and tunnel ${mapping.tunnelUrl} is reachable, skipping creation`
              );
            }
          }
        } else {
          verboseLog(`🔍 [Monitor] No tunnel URL for agent ${employeeId}, creating new one`);
          needsNewTunnel = true;
        }
      } else {
        // Check if tunnel process is still alive
        try {
          process.kill(tunnelEntry.process.pid, 0);
          // Process is alive, check if tunnel URL responds (NXDOMAIN check)
          if (mapping.tunnelUrl) {
            if (!this.remoteGatewayReady) {
              verboseLog(
                `⏳ [Monitor] Gateway initializing; skipping reachability check for ${mapping.tunnelUrl}`
              );
            } else {
              const isReachable = await this.checkTunnelReachability(mapping.tunnelUrl, employeeId);
              if (!isReachable) {
                verboseLog(
                  `🔍 [Monitor] Tunnel ${mapping.tunnelUrl} returns NXDOMAIN, creating new tunnel`
                );
                needsNewTunnel = true;
              }
            }
          }
        } catch (error) {
          verboseLog(`💀 [Monitor] Tunnel process dead for agent ${employeeId}, creating new tunnel`);
          needsNewTunnel = true;
        }
      }

      if (needsNewTunnel) {
        console.log(`🚀 [Monitor] Creating new tunnel for agent ${employeeId}...`);
        // Step 1: Create new remote tunnel
        const newTunnelUrl = await this.ensureAgentTunnelInitialized(employeeId);
        console.log(`✅ [Monitor] Created new tunnel for agent ${employeeId}: ${newTunnelUrl}`);

        // Step 2: Register subdomain with Cloudflare Worker to update KV storage
        const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
        const registrationResult = await this.registerAgentWithCloudflare(
          employeeId,
          appRSAKeypair,
          newTunnelUrl
        );

        if (registrationResult.success) {
          verboseLog(
            `✅ [Monitor] Registered agent ${employeeId} with Cloudflare: ${registrationResult.domain} and tunnel URL ${newTunnelUrl}.`
          );

          // Step 3: Update in-memory and persistent storage
          mapping.tunnelUrl = newTunnelUrl;
          mapping.isActive = true;
          mapping.updatedAt = new Date().toISOString();

          // Store the tunnel PID for cleanup on restart
          const tunnelEntry = this.agentTunnels.get(employeeId);
          if (tunnelEntry?.process?.pid && tunnelEntry.process.pid > 0) {
            mapping.tunnelPid = tunnelEntry.process.pid;
          }

          await this.saveMapping(mapping);
          verboseLog(
            `✅ [Monitor] Updated storage for agent ${employeeId}: tunnelUrl=${mapping.tunnelUrl}`
          );
        } else {
          console.error(
            `❌ [Monitor] Failed to register agent ${employeeId} with Cloudflare: ${registrationResult.error}`
          );

          if (registrationResult.error && this.isRateLimitedError(registrationResult.error)) {
            this.setAgentTunnelCooldown(employeeId, 15 * 1000);
            return;
          }

          // Check if this is an authentication error and automatically disable remote access
          if (
            registrationResult.error &&
            registrationResult.error.includes('Authentication failed')
          ) {
            verboseLog(
              `🔒 [Monitor] Authentication failed for agent ${employeeId}, automatically disabling remote access`
            );
            try {
              await this.disableRemoteAccess(employeeId, false); // Disable but don't remove mapping completely
              verboseLog(
                `✅ [Monitor] Automatically disabled remote access for agent ${employeeId} due to authentication failure`
              );
            } catch (disableError) {
              console.error(
                `❌ [Monitor] Failed to automatically disable remote access for ${employeeId}:`,
                disableError
              );
            }
          }
        }
      } else {
        // Tunnel already exists and is working, check for URL upgrade opportunity
        await this.checkAndUpgradeUrlIfNeeded(employeeId, mapping);
      }
    } catch (error) {
      console.error(`❌ [Monitor] Error monitoring agent ${employeeId}:`, error);

      if (this.isTransientTunnelStartupError(error)) {
        this.setAgentTunnelCooldown(employeeId, 15 * 1000);
        return;
      }

      // Check if this is an authentication error and automatically disable remote access
      if (error instanceof RegistrationError && error.message.includes('Authentication failed')) {
        verboseLog(
          `🔒 [Monitor] Authentication error during monitoring for agent ${employeeId}, automatically disabling remote access`
        );
        try {
          await this.disableRemoteAccess(employeeId, false); // Disable but don't remove mapping completely
          verboseLog(
            `✅ [Monitor] Automatically disabled remote access for agent ${employeeId} due to authentication failure`
          );
        } catch (disableError) {
          console.error(
            `❌ [Monitor] Failed to automatically disable remote access for ${employeeId}:`,
            disableError
          );
        }
      }
    }
  }

  private normalizeTunnelHostname(tunnelUrl: string): string {
    return tunnelUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  private async checkTunnelReachability(tunnelUrl: string, employeeId?: string): Promise<boolean> {
    const normalizedUrl = tunnelUrl.startsWith('http') ? tunnelUrl : `https://${tunnelUrl}`;
    const baseUrl = normalizedUrl.endsWith('/') ? normalizedUrl : `${normalizedUrl}/`;

    let hostname = '';
    try {
      hostname = new URL(baseUrl).hostname;
    } catch {
      hostname = this.normalizeTunnelHostname(tunnelUrl);
    }

    const isManagedTunnelHostname = this.isManagedTunnelHostname(hostname);
    if (isManagedTunnelHostname) {
      // Private device hostnames are routing labels. Probe via the gateway using
      // this computer's installed identity, never an unauthenticated public URL.
      const registeredDevice = await this.getRegisteredDeviceInfo();
      const key = await this.getOrGenerateAppRSAKeypair();
      const route = GENERATED_PUBLIC_API_ROUTE_SPECS['/subdomains/device-health'].pathTemplate;
      const target = new URL(route.replace(/^\//, ''), `${this.managementServiceUrl.replace(/\/+$/, '')}/`);
      try {
        const result = await signedManagedDeviceRequest({
          baseUrl: target.origin, path: target.pathname, method: 'GET',
          deviceId: registeredDevice.deviceId, privateKey: key.privateKey,
          fetchImpl: (await getFetch()) as typeof fetch, timeoutMs: TUNNEL_HEALTH_CHECK_TIMEOUT_MS,
        }) as { success?: boolean };
        return result.success === true;
      } catch { return false; }
    }
    const healthPath =
      isManagedTunnelHostname && employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID
        ? MANAGED_TUNNEL_ORIGIN_HEALTH_PATH
        : '/health';
    const healthUrl = new URL(healthPath, baseUrl);
    let skipNetworkCheck = false;

    if (isManagedTunnelHostname) {
      // Public alias checks cross the Cloudflare Worker. Reuse a recent successful probe instead
      // of billing one Worker request per desktop heartbeat. A failed probe is never cached, and
      // restored user tunnels with pending verification always perform a real network check.
      const lastVerifiedAt = this.managedTunnelHealthVerifiedAt.get(hostname) ?? 0;
      if (
        Date.now() - lastVerifiedAt < MANAGED_TUNNEL_HEALTH_CACHE_TTL_MS &&
        !(
          employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID &&
          this.userRemoteAccessPendingReachabilityVerification
        )
      ) {
        verboseLog(
          `🔁 [Reachability] Reusing managed tunnel ${hostname} health verified ${Math.round((Date.now() - lastVerifiedAt) / 1000)}s ago`
        );
        return true;
      }

      if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
        const currentUrl =
          this.userRemoteAccessTunnel?.info?.url &&
          this.normalizeTunnelHostname(this.userRemoteAccessTunnel.info.url);
        if (currentUrl === hostname && this.userRemoteAccessTunnel?.info?.lastHeartbeat) {
          if (this.userRemoteAccessPendingReachabilityVerification) {
            verboseLog(
              `🔍 [Reachability] Pending verification for restored user tunnel ${hostname}; forcing network health check`
            );
          } else {
            verboseLog(`🔍 [Reachability] Verifying managed user tunnel ${hostname} on heartbeat`);
          }
        }
      } else if (employeeId) {
        const tunnelEntry = this.agentTunnels.get(employeeId);
        if (tunnelEntry?.info?.url) {
          const activeUrl = this.normalizeTunnelHostname(tunnelEntry.info.url);
          if (activeUrl === hostname && tunnelEntry.info.lastHeartbeat) {
            const lastHeartbeatTime = new Date(tunnelEntry.info.lastHeartbeat).getTime();
            const timeSinceHeartbeat = Date.now() - lastHeartbeatTime;
            skipNetworkCheck = timeSinceHeartbeat < MANAGED_TUNNEL_HEALTH_CACHE_TTL_MS;
            if (skipNetworkCheck) {
              verboseLog(
                `🔁 [Reachability] Reusing ${this.tunnelProviderLabel()} tunnel ${hostname} (verified ${Math.round(timeSinceHeartbeat / 1000)}s ago)`
              );
            }
          }
        }

        if (!skipNetworkCheck) {
          try {
            const mapping = await this.getRemoteAccessMapping(employeeId);
            if (mapping?.tunnelUrl) {
              const mappedUrl = this.normalizeTunnelHostname(mapping.tunnelUrl);
              // For stored mappings, always do health check since we don't have lastHeartbeat
              if (mappedUrl === hostname) {
                verboseLog(
                  `⚠️ [Reachability] Tunnel ${hostname} matches stored mapping but has no recent heartbeat, performing health check`
                );
              }
            }
          } catch (error) {
            verboseLog(
              `⚠️ [Reachability] Failed to load mapping for ${employeeId} while checking tunnel reachability: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      } else {
        skipNetworkCheck = true;
      }

      if (skipNetworkCheck) {
        return true;
      }
    }

    verboseLog(`🔍 [Reachability] Checking tunnel health: ${healthUrl.toString()}`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TUNNEL_HEALTH_CHECK_TIMEOUT_MS);
    const startedAt = Date.now();

    try {
      const response = await fetch(healthUrl.toString(), {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const elapsedMs = Date.now() - startedAt;
      const cfRay = response.headers.get('cf-ray') || undefined;
      const server = response.headers.get('server') || undefined;

      // Cloudflare origin/tunnel errors mean DNS and the worker can resolve the hostname,
      // but the connector or desktop origin is not reachable.
      if (CLOUDFLARE_ORIGIN_FAILURE_STATUSES.has(response.status)) {
        let bodySnippet = '';
        try {
          bodySnippet = (await response.clone().text()).replace(/\s+/g, ' ').slice(0, 240);
        } catch {
          bodySnippet = '';
        }
        console.warn(
          `❌ [Reachability] Tunnel ${tunnelUrl} returned ${response.status} after ${elapsedMs}ms - origin unreachable (cloudflared not connected)${
            cfRay ? ` cf-ray=${cfRay}` : ''
          }${server ? ` server=${server}` : ''}${bodySnippet ? ` body="${bodySnippet}"` : ''}`
        );
        if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
          this.logUserTunnelDiagnostics('health-cloudflare-origin-failure', {
            healthUrl: healthUrl.toString(),
            status: response.status,
            elapsedMs,
            cfRay,
            server,
          });
        }
        return false;
      }

      // Other 4xx/5xx errors mean the tunnel IS working but app returned an error
      if (!response.ok) {
        console.warn(
          `⚠️ [Reachability] Health check returned ${response.status} for tunnel ${tunnelUrl} after ${elapsedMs}ms; tunnel is reachable but returned error${
            cfRay ? ` cf-ray=${cfRay}` : ''
          }${server ? ` server=${server}` : ''}`
        );
        if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
          this.logUserTunnelDiagnostics('health-origin-error', {
            healthUrl: healthUrl.toString(),
            status: response.status,
            elapsedMs,
            cfRay,
            server,
          });
        }
      } else if (this.tunnelDiagnosticsEnabled() && employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
        this.logUserTunnelDiagnostics('health-ok', {
          healthUrl: healthUrl.toString(),
          status: response.status,
          elapsedMs,
          cfRay,
          server,
        });
      }

      // Update lastHeartbeat on successful reachability check
      if (employeeId) {
        if (isManagedTunnelHostname) {
          this.managedTunnelHealthVerifiedAt.set(hostname, Date.now());
        }
        if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID && this.userRemoteAccessTunnel?.info) {
          this.userRemoteAccessTunnel.info.lastHeartbeat = new Date().toISOString();
        } else {
          const tunnelEntry = this.agentTunnels.get(employeeId);
          if (tunnelEntry?.info) {
            tunnelEntry.info.lastHeartbeat = new Date().toISOString();
          }
        }
      }

      return true;
    } catch (error: any) {
      if (isManagedTunnelHostname) {
        this.managedTunnelHealthVerifiedAt.delete(hostname);
      }
      clearTimeout(timeoutId);
      const elapsedMs = Date.now() - startedAt;
      // Node's native fetch puts the underlying error code in error.cause.code
      const errorCode =
        typeof error.cause?.code === 'string'
          ? error.cause.code
          : typeof error.cause?.cause?.code === 'string'
            ? error.cause.cause.code
            : undefined;
      const errorMessage = typeof error.message === 'string' ? error.message : '';
      const isNetworkUnreachable =
        (errorCode && TUNNEL_UNREACHABLE_NETWORK_ERROR_CODES.has(errorCode)) ||
        errorMessage.includes('NXDOMAIN') ||
        errorMessage.includes('not found') ||
        errorMessage.includes('getaddrinfo') ||
        errorMessage.includes('fetch failed');

      if (isNetworkUnreachable) {
        console.warn(
          `❌ [Reachability] Tunnel ${tunnelUrl} failed after ${elapsedMs}ms with ${errorCode || error.name || 'network-error'}`
        );
        if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
          this.logUserTunnelDiagnostics('health-network-failure', {
            healthUrl: healthUrl.toString(),
            elapsedMs,
            errorCode,
            errorName: error.name,
            errorMessage: error.message,
          });
        }
        return false;
      }

      // For timeouts and other network errors, also treat as unreachable
      if (error.name === 'AbortError') {
        console.warn(`❌ [Reachability] Tunnel ${tunnelUrl} timed out after ${elapsedMs}ms`);
        if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
          this.logUserTunnelDiagnostics('health-timeout', {
            healthUrl: healthUrl.toString(),
            elapsedMs,
            errorCode,
            errorName: error.name,
          });
        }
        return false;
      }

      if (isManagedTunnelHostname) {
        console.warn(
          `❌ [Reachability] Managed tunnel ${tunnelUrl} health check failed after ${elapsedMs}ms with ${errorCode || error.name || 'network-error'}; treating as unreachable`
        );
        if (employeeId === USER_REMOTE_ACCESS_EMPLOYEE_ID) {
          this.logUserTunnelDiagnostics('health-managed-network-failure', {
            healthUrl: healthUrl.toString(),
            elapsedMs,
            errorCode,
            errorName: error.name,
            errorMessage,
          });
        }
        return false;
      }

      // For other errors, log but consider tunnel reachable (might be app-level issue)
      verboseLog(
        `⚠️ [Reachability] Tunnel ${tunnelUrl} check had error: ${error.message}; treating as reachable`
      );
      return true;
    }
  }

  private async waitForUserRemoteAccessTunnelReachability(tunnelUrl: string): Promise<boolean> {
    const deadline = Date.now() + USER_REMOTE_ACCESS_TUNNEL_STARTUP_REACHABILITY_TIMEOUT_MS;
    let attempt = 1;

    while (true) {
      const reachable = await this.checkTunnelReachability(tunnelUrl, USER_REMOTE_ACCESS_EMPLOYEE_ID);
      if (reachable) {
        return true;
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return false;
      }

      const delayMs = Math.min(
        USER_REMOTE_ACCESS_TUNNEL_STARTUP_REACHABILITY_INTERVAL_MS,
        remainingMs
      );
      verboseLog(
        `⏳ [UserRemoteAccess] Waiting for named tunnel reachability (${attempt}); retrying in ${delayMs}ms`
      );
      await new Promise(resolve => setTimeout(resolve, delayMs));
      attempt += 1;
    }
  }

  private async tryRestoreUserRemoteAccessTunnel(
    userId: string,
    desiredPort: number
  ): Promise<TunnelInfo | null> {
    const storedState = await this.loadUserTunnelState(userId);
    if (!storedState?.tunnelUrl) {
      return null;
    }

    const tunnelProvider = this.tunnelProvider;
    const registeredDevice = await this.getRegisteredDeviceInfo().catch(() => null);
    const expectedTunnelUrl =
      registeredDevice && tunnelProvider?.getConfiguredTunnelUrl
        ? tunnelProvider.getConfiguredTunnelUrl({
            localPort: desiredPort,
            metadata: {
              deviceId: registeredDevice.deviceId,
              deviceName: registeredDevice.deviceName,
            },
          })
        : null;
    if (
      tunnelProvider &&
      expectedTunnelUrl &&
      tunnelProvider.normalizeUrl(storedState.tunnelUrl) !==
        tunnelProvider.normalizeUrl(expectedTunnelUrl)
    ) {
      if (storedState.pid) {
        try {
          process.kill(storedState.pid, 'SIGTERM');
        } catch {
          // Process already dead or permission denied
        }
      }
      await this.clearUserTunnelState(userId);
      verboseLog(
        `❌ [UserRemoteAccess] Stored tunnel ${storedState.tunnelUrl} does not match derived device URL ${expectedTunnelUrl}; provisioning new tunnel`
      );
      return null;
    }

    let managedProcess: ManagedTunnelProcess | null = null;
    let processIsRunning = false;
    if (storedState.pid && Number.isFinite(storedState.pid)) {
      try {
        process.kill(storedState.pid, 0);
        processIsRunning = true;
        managedProcess = {
          pid: storedState.pid,
          kill: (signal?: NodeJS.Signals) => {
            try {
              return process.kill(storedState.pid!, signal ?? 'SIGTERM');
            } catch {
              return false;
            }
          },
          killed: false,
        };
      } catch (error) {
        verboseLog(
          `💀 [UserRemoteAccess] Stored tunnel process ${storedState.pid} is not running: ${
            error instanceof Error ? error.message : error
          }`
        );
        managedProcess = null;
      }
    }

    // If the cloudflared process is not running, we MUST verify reachability
    // We cannot blindly trust a stored URL without an active process
    let reachable = false;
    let deferredReachabilityVerification = false;
    if (processIsRunning) {
      // Process is running, check reachability if gateway is ready
      if (!this.remoteGatewayReady) {
        verboseLog(
          `⏳ [UserRemoteAccess] Gateway initializing; trusting running tunnel process ${storedState.pid}`
        );
        deferredReachabilityVerification = true;
        this.userRemoteAccessPendingReachabilityVerification = true;
        reachable = true;
      } else {
        reachable = await this.checkTunnelReachability(
          storedState.tunnelUrl,
          USER_REMOTE_ACCESS_EMPLOYEE_ID
        );
      }
    } else {
      if (expectedTunnelUrl) {
        await this.clearUserTunnelState(userId);
        verboseLog(
          `❌ [UserRemoteAccess] Stored managed tunnel ${storedState.tunnelUrl} has no running connector; provisioning new tunnel`
        );
        return null;
      }

      // No running process for a non-managed/external tunnel - verify it is actually reachable.
      verboseLog(
        `🔍 [UserRemoteAccess] No running cloudflared process found, verifying tunnel reachability...`
      );
      reachable = await this.checkTunnelReachability(
        storedState.tunnelUrl,
        USER_REMOTE_ACCESS_EMPLOYEE_ID
      );
    }

    if (!reachable) {
      this.userRemoteAccessPendingReachabilityVerification = false;
      this.clearPendingUserTunnelVerification();
      if (storedState.pid) {
        try {
          process.kill(storedState.pid, 'SIGTERM');
        } catch {
          // Process already dead or permission denied
        }
      }
      await this.clearUserTunnelState(userId);
      verboseLog(
        `❌ [UserRemoteAccess] Stored tunnel ${storedState.tunnelUrl} unreachable; provisioning new tunnel`
      );
      return null;
    }

    const nowIso = new Date().toISOString();
    const tunnelInfo: TunnelInfo = {
      targetType: 'user',
      employeeId: undefined,
      userId,
      url: storedState.tunnelUrl,
      localPort: storedState.localPort ?? desiredPort,
      startedAt: storedState.savedAt ?? nowIso,
      lastHeartbeat: storedState.lastSeenAt ?? nowIso,
      status: 'active',
    };

    this.userRemoteAccessTunnel = {
      process: managedProcess,
      info: tunnelInfo,
    };

    this.userTunnelCooldownUntil = Date.now() + 10_000;
    this.userRemoteAccessPendingReachabilityVerification = deferredReachabilityVerification;
    this.schedulePendingUserTunnelVerification();
    verboseLog('⏳ [UserRemoteAccess] Warming restored tunnel; skipping restarts for 30s');

    await this.saveUserTunnelState(userId, {
      tunnelUrl: tunnelInfo.url,
      pid: managedProcess?.pid ?? storedState.pid,
      localPort: tunnelInfo.localPort,
      savedAt: storedState.savedAt ?? nowIso,
      lastSeenAt: nowIso,
    });

    verboseLog(
      `🔁 [UserRemoteAccess] Reusing healthy ${this.tunnelProviderLabel()} tunnel ${tunnelInfo.url} from prior session`
    );

    return tunnelInfo;
  }

  async hasAnywhereAccessSubscription(userId: string): Promise<boolean> {
    const status = await this.callManagementService<{ userId: string; entitled: boolean }>('subscriptions/access', {}, 0, 'GET');
    if (status.userId !== userId || !status.entitled) console.warn('[RemoteAccess] Anywhere Access not granted', {
      entitled: status.entitled, accountMatches: status.userId === userId, hasAccount: Boolean(status.userId), hasExpected: Boolean(userId)});
    return status.userId === userId && status.entitled;
  }

  private async assertAnywhereAccessSubscription(userId: string): Promise<void> {
    // Fleet connectors serve shared teams and retain their existing signed-device lifecycle.
    if (this.isManagedRemoteAccessRuntime()) return;
    if (!await this.hasAnywhereAccessSubscription(userId))
      throw new RegistrationError('Anywhere Access requires an active Aglit account trial, a verified subscription, or accepted team membership.', false);
  }

  private async ensureUserRemoteAccessTunnelInitialized(userId: string): Promise<TunnelInfo> {
    if (this.userRemoteAccessTunnelStartupPromise) {
      verboseLog('⏳ [UserRemoteAccess] Reusing in-flight tunnel startup');
      return await this.userRemoteAccessTunnelStartupPromise;
    }

    const startupPromise = this.withSerializedTunnelStartup(async () => {
      if (!this.ensureWorkerModeEnabled('user remote access tunnel initialization')) {
        throw new Error('Remote access worker mode disabled on this instance');
      }

      await this.assertAnywhereAccessSubscription(userId);
      const desiredPort = this.tunnelConfig.localPort;
      if (this.isSupervisedRuntimeGeneration()) {
        const provider = this.getTunnelProviderOrThrow();
        const registeredDevice = await this.getRegisteredDeviceInfo();
        const tunnelUrl = provider.getConfiguredTunnelUrl?.({
          localPort: desiredPort,
          metadata: {
            purpose: 'user-remote-access',
            userId: userId || this.userRemoteAccessUserId || undefined,
            deviceId: registeredDevice.deviceId,
            deviceName: registeredDevice.deviceName,
          },
        });
        if (!tunnelUrl) {
          throw new Error('Managed device tunnel URL is unavailable for supervised generation');
        }

        const nowIso = new Date().toISOString();
        const tunnelInfo: TunnelInfo = {
          targetType: 'user',
          employeeId: undefined,
          userId: userId || this.userRemoteAccessUserId || null,
          url: tunnelUrl,
          localPort: desiredPort,
          startedAt: nowIso,
          lastHeartbeat: nowIso,
          status: 'active',
        };
        this.userRemoteAccessTunnel = {
          process: null,
          info: tunnelInfo,
        };
        await this.saveUserTunnelState(userId, {
          tunnelUrl,
          localPort: desiredPort,
          lastSeenAt: nowIso,
          savedAt: nowIso,
        });
        verboseLog(
          `[UserRemoteAccess] Supervised generation using supervisor-owned tunnel ${tunnelUrl}`
        );
        return tunnelInfo;
      }

      const currentEntry = this.userRemoteAccessTunnel;

      if (currentEntry?.process?.pid && currentEntry.info?.url) {
        try {
          process.kill(currentEntry.process.pid, 0);
          if (currentEntry.info.localPort !== desiredPort) {
            verboseLog(
              `🔁 [RemoteAccess] User remote access tunnel bound to ${currentEntry.info.localPort}, expected ${desiredPort}. Recreating tunnel.`
            );
            await this.cleanupUserRemoteAccessTunnel();
          } else {
            if (!this.remoteGatewayReady) {
              verboseLog(
                `⏳ [RemoteAccess] Gateway initializing; trusting existing tunnel ${currentEntry.info.url}`
              );
              return currentEntry.info;
            }

            const reachable = await this.checkTunnelReachability(
              currentEntry.info.url,
              USER_REMOTE_ACCESS_EMPLOYEE_ID
            );
            if (reachable) {
              return currentEntry.info;
            }
            verboseLog(
              `⚠️ [RemoteAccess] Existing user remote access tunnel ${currentEntry.info.url} unreachable. Recreating.`
            );
            await this.cleanupUserRemoteAccessTunnel();
          }
        } catch (error) {
          verboseLog(
            `💀 [RemoteAccess] Existing user remote access tunnel process ${currentEntry.process.pid} is dead. Recreating.`
          );
          await this.cleanupUserRemoteAccessTunnel();
        }
      } else if (currentEntry) {
        await this.cleanupUserRemoteAccessTunnel();
      }

      if (!this.userRemoteAccessTunnel) {
        const restored = await this.tryRestoreUserRemoteAccessTunnel(userId, desiredPort);
        if (restored) {
          return restored;
        }
      }

      verboseLog('🚀 [RemoteAccess] Starting dedicated tunnel for user remote access');
      return this.startUserRemoteAccessTunnelProcess(userId);
    });

    this.userRemoteAccessTunnelStartupPromise = startupPromise;
    try {
      return await startupPromise;
    } finally {
      if (this.userRemoteAccessTunnelStartupPromise === startupPromise) {
        this.userRemoteAccessTunnelStartupPromise = null;
      }
    }
  }

  private async startUserRemoteAccessTunnelProcess(userId: string): Promise<TunnelInfo> {
    const provider = this.getTunnelProviderOrThrow();
    const registeredDevice = await this.getRegisteredDeviceInfo();
    const dependenciesReady = await provider.ensureDependencies();
    if (!dependenciesReady) {
      throw new Error('Tunnel provider dependencies are unavailable');
    }
    // Enroll the public key through the signed-in owner before asking for a connector.
    // Existing unattended runtimes renew with their already-enrolled device proof.
    if (!this.isManagedRemoteAccessRuntime()) await this.refreshUserRemoteAccessDevice(userId, registeredDevice);
    const deviceTunnel = await this.requestUserRemoteAccessTunnelToken(registeredDevice);

    const localPort = this.tunnelConfig.localPort;
    const normalizedUserId = userId || this.userRemoteAccessUserId || null;

    return await new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        void this.cleanupUserRemoteAccessTunnel();
        reject(new Error('Tunnel startup timeout (30 seconds) for user remote access'));
      }, 30000);

      verboseLog(
        `🌐 [UserRemoteAccess] Creating ${provider.displayName} tunnel pointing to localhost:${localPort}`
      );

      const tunnelOptions = {
        localPort,
        metadata: {
          purpose: 'user-remote-access',
          userId: normalizedUserId ?? undefined,
          deviceId: registeredDevice.deviceId,
          deviceName: registeredDevice.deviceName,
          cloudflareTunnelToken: deviceTunnel.connectorToken,
          cloudflareTunnelTransport: deviceTunnel.transport ?? 'public',
        },
      };
      const configuredTunnelUrl = provider.getConfiguredTunnelUrl?.(tunnelOptions) ?? null;
      const tunnelProcess = provider.spawnTunnel(tunnelOptions);
      // Detach so the tunnel keeps running even if the desktop process exits.
      tunnelProcess.unref();

      if (tunnelProcess.pid) {
        this.recentlyCreatedTunnels.set(tunnelProcess.pid, {
          targetType: 'user',
          userId: normalizedUserId,
          createdAt: Date.now(),
        });
      }

      const tunnelInfo: TunnelInfo = {
        targetType: 'user',
        employeeId: undefined,
        userId: normalizedUserId,
        url: '',
        localPort,
        startedAt: new Date().toISOString(),
        status: 'starting',
      };

      this.userRemoteAccessTunnel = {
        process: tunnelProcess,
        info: tunnelInfo,
      };

      let urlFound = false;
      let startupSettled = false;

      const handleUrlFound = async (rawUrl: string) => {
        if (urlFound) return;
        urlFound = true;
        clearTimeout(timeoutId);

        const normalizedTunnelUrl = provider.normalizeUrl(rawUrl);
        if (normalizedTunnelUrl !== rawUrl) {
          verboseLog(`🔧 [UserRemoteAccess] Normalized tunnel URL: ${normalizedTunnelUrl}`);
        }

        tunnelInfo.url = normalizedTunnelUrl;
        tunnelInfo.status = 'starting';
        tunnelInfo.lastHeartbeat = undefined;

        if (this.userRemoteAccessTunnel) {
          this.userRemoteAccessTunnel.info = tunnelInfo;
        }

        if (tunnelProcess.pid) {
          this.recentlyCreatedTunnels.delete(tunnelProcess.pid);
        }

        this.userRemoteAccessPendingReachabilityVerification = true;
        this.clearPendingUserTunnelVerification();

        // Keep stdout/stderr listeners attached so cloudflared diagnostics continue to flow.

        let isReachable = false;
        try {
          isReachable = await this.waitForUserRemoteAccessTunnelReachability(normalizedTunnelUrl);
        } catch (error) {
          console.warn(
            `⚠️ [UserRemoteAccess] Could not verify tunnel reachability during startup: ${
              error instanceof Error ? error.message : error
            }`
          );
        }

        if (!isReachable) {
          this.userRemoteAccessPendingReachabilityVerification = true;
          this.schedulePendingUserTunnelVerification();
          console.warn(
            `⚠️ [UserRemoteAccess] Tunnel ${normalizedTunnelUrl} did not become reachable during startup`
          );
          if (configuredTunnelUrl) {
            tunnelInfo.status = 'starting';
            tunnelInfo.lastHeartbeat = new Date().toISOString();
            if (this.userRemoteAccessTunnel) {
              this.userRemoteAccessTunnel.info = tunnelInfo;
            }
            if (normalizedUserId) {
              void this.saveUserTunnelState(normalizedUserId, {
                tunnelUrl: tunnelInfo.url,
                pid: tunnelProcess.pid ?? undefined,
                localPort,
                savedAt: tunnelInfo.startedAt ?? new Date().toISOString(),
                lastSeenAt: tunnelInfo.lastHeartbeat,
              });
            }
            if (!startupSettled) {
              verboseLog(
                `⏳ [UserRemoteAccess] Keeping named tunnel connector alive while ${normalizedTunnelUrl} finishes becoming reachable`
              );
              this.emit('tunnel-started', tunnelInfo);
              startupSettled = true;
              resolve(tunnelInfo);
            }
            return;
          }
          if (!startupSettled) {
            startupSettled = true;
            void this.cleanupUserRemoteAccessTunnel();
            reject(new Error('User remote access tunnel did not become reachable during startup'));
          }
          return;
        }

        tunnelInfo.status = 'active';
        tunnelInfo.lastHeartbeat = new Date().toISOString();

        if (this.userRemoteAccessTunnel) {
          this.userRemoteAccessTunnel.info = tunnelInfo;
        }

        this.userRemoteAccessPendingReachabilityVerification = false;
        this.clearPendingUserTunnelVerification();
        if (normalizedUserId) {
          void this.saveUserTunnelState(normalizedUserId, {
            tunnelUrl: tunnelInfo.url,
            pid: tunnelProcess.pid ?? undefined,
            localPort,
            savedAt: tunnelInfo.startedAt ?? new Date().toISOString(),
            lastSeenAt: tunnelInfo.lastHeartbeat,
          });
        }

        if (startupSettled) {
          return;
        }

        verboseLog(
          `✅ [UserRemoteAccess] ${provider.displayName} tunnel active: ${normalizedTunnelUrl}`
        );
        this.emit('tunnel-started', tunnelInfo);
        startupSettled = true;
        resolve(tunnelInfo);
      };

      tunnelProcess.stdout?.on('data', data => {
        const output = data.toString();
        this.debug(`[remote-user-access] stdout: ${output}`);

        const matchedUrl = this.extractTunnelUrlFromOutput(output, provider);
        if (matchedUrl) {
          handleUrlFound(matchedUrl);
        }
      });

      tunnelProcess.stderr?.on('data', data => {
        const output = data.toString();
        this.debug(`[remote-user-access] stderr: ${output}`);

        const tunnelUrl = this.extractTunnelUrlFromOutput(output, provider);

        if (tunnelUrl) {
          handleUrlFound(tunnelUrl);
        }

        if (!urlFound && isFatalTunnelStartupOutput(output)) {
          clearTimeout(timeoutId);
          void this.cleanupUserRemoteAccessTunnel();
          reject(new Error(`User remote access tunnel startup failed: ${output}`));
        }
      });

      tunnelProcess.on('exit', (code, signal) => {
        this.log(`🛑 [UserRemoteAccess] Tunnel process exited: code=${code}, signal=${signal}`);
        clearTimeout(timeoutId);
        const pid = tunnelProcess.pid;
        const intentionallyStopped =
          typeof pid === 'number' && this.intentionallyStoppedUserTunnelPids.delete(pid);

        if (this.userRemoteAccessTunnel?.info) {
          this.userRemoteAccessTunnel.info.status = 'inactive';
          this.emit('tunnel-stopped', this.userRemoteAccessTunnel.info);
        }

        if (tunnelProcess.pid) {
          this.recentlyCreatedTunnels.delete(tunnelProcess.pid);
        }

        this.userRemoteAccessTunnel = null;

        if (normalizedUserId) {
          void this.clearUserTunnelState(normalizedUserId);
        }

        if (!startupSettled) {
          startupSettled = true;
          reject(new Error('User remote access tunnel exited before startup completed'));
        }

        if (!intentionallyStopped) {
          this.scheduleUserRemoteAccessConnectorRecovery(
            `cloudflared exited (code=${code}, signal=${signal})`
          );
        }
      });

      tunnelProcess.on('error', error => {
        clearTimeout(timeoutId);
        this.log(`❌ [UserRemoteAccess] Tunnel process error: ${error.message}`);
        if (tunnelProcess.pid) {
          this.recentlyCreatedTunnels.delete(tunnelProcess.pid);
        }
        void this.cleanupUserRemoteAccessTunnel();

        if (!startupSettled && !urlFound) {
          startupSettled = true;
          reject(error);
        }
      });

      if (configuredTunnelUrl) {
        void handleUrlFound(configuredTunnelUrl);
      }
    });
  }

  private async cleanupUserRemoteAccessTunnel(): Promise<void> {
    this.stopCompanyRelay();
    const entry = this.userRemoteAccessTunnel;
    if (!entry) {
      return;
    }

    const { process: tunnelProcess, info } = entry;
    const pid = tunnelProcess?.pid;
    if (typeof pid === 'number' && Number.isFinite(pid)) {
      this.intentionallyStoppedUserTunnelPids.add(pid);
      this.recentlyCreatedTunnels.delete(pid);
    }

    if (tunnelProcess && !tunnelProcess.killed) {
      try {
        tunnelProcess.kill('SIGTERM');
      } catch (error) {
        this.log(
          `⚠️ [UserRemoteAccess] Could not terminate tunnel process ${tunnelProcess.pid}: ${error}`
        );
      }
    }

    if (info) {
      info.status = 'inactive';
      this.emit('tunnel-stopped', info);
    }

    this.userRemoteAccessTunnel = null;
    this.clearPendingUserTunnelVerification();
  }

  /**
   * Heartbeat for user-level remote access tunnel (full remote access)
   * Ensures the tunnel stays active and registration with the public API stays fresh.
   */
  private startUserRemoteAccessHeartbeat(): void {
    if (!this.userRemoteAccessUserId) {
      return;
    }

    if (this.userRemoteAccessHeartbeat) {
      clearInterval(this.userRemoteAccessHeartbeat);
    }

    this.userRemoteAccessHeartbeat = setInterval(() => {
      void this.monitorUserRemoteAccessTunnel();
    }, USER_REMOTE_ACCESS_HEARTBEAT_INTERVAL_MS);

    verboseLog(
      `🔄 [Heartbeat] Started user remote access heartbeat for ${this.userRemoteAccessUserId} every ${USER_REMOTE_ACCESS_HEARTBEAT_INTERVAL_MS}ms`
    );

    // Kick off an immediate check so we don't wait a full minute on startup
    void this.monitorUserRemoteAccessTunnel();
  }

  private stopUserRemoteAccessHeartbeat(): void {
    if (this.userRemoteAccessHeartbeat) {
      clearInterval(this.userRemoteAccessHeartbeat);
      this.userRemoteAccessHeartbeat = null;
      verboseLog('🛑 [Heartbeat] Stopped user remote access heartbeat');
    }
    this.clearUserTunnelRecoveryTimer();
  }

  private async monitorUserRemoteAccessTunnel(): Promise<void> {
    if (this.userRemoteAccessUserId) void this.ensureRemoteDesktopTurn(this.userRemoteAccessUserId);
    if (this.privateRoutePolicy && this.privateRoutePolicy.provider !== 'relay') {
      if (this.userRemoteAccessMonitorRunning || !this.userRemoteAccessUserId ||
          Date.now() - this.privateRouteVerifiedAt < 60_000) return;
      this.userRemoteAccessMonitorRunning = true;
      try { await this.enableUserRemoteAccess(this.userRemoteAccessUserId); }
      catch (error) {
        this.privateDevelopmentReachable = false;
        this.log(error instanceof Error ? error.message : 'Private Tailscale transport unavailable');
      } finally { this.userRemoteAccessMonitorRunning = false; }
      return;
    }
    if(this.privateRoutePolicy?.provider === 'relay' || (selectedAccountServerOrigin() && !this.privateEnvironmentOrigin())){
      if(this.userRemoteAccessMonitorRunning)return;
      const userId=this.userRemoteAccessUserId;
      if(!userId)return;
      this.userRemoteAccessMonitorRunning=true;
      try{
        if(!await this.isSystemAnywhereAccessEnabled()||!await this.getUserRemoteAccessSetting(userId)){this.stopCompanyRelay();return;}
        if(!this.companyRelay)await this.enableUserRemoteAccess(userId);
      }catch{this.log('Company relay registration/health is unavailable');}finally{this.userRemoteAccessMonitorRunning=false;}
      return;
    }

    if (this.userRemoteAccessMonitorRunning) {
      this.logUserTunnelDiagnostics('monitor-skip-in-flight');
      return;
    }

    if (this.privateEnvironmentOrigin()) {
      const userId = this.userRemoteAccessUserId;
      if (!userId) return;
      this.userRemoteAccessMonitorRunning = true;
      try { await this.enableUserRemoteAccess(userId); }
      catch (error) {
        this.privateDevelopmentReachable = false;
        this.log('Local development registration/health is unavailable');
      } finally { this.userRemoteAccessMonitorRunning = false; }
      return;
    }

    if (!this.remoteInfraConfig.features.tunnelsEnabled) {
      return;
    }

    const userId = this.userRemoteAccessUserId;
    if (!userId) {
      return;
    }

    if (this.userTunnelCooldownUntil && this.userTunnelCooldownUntil > Date.now()) {
      verboseLog(
        `⏳ [UserRemoteAccess] Skipping tunnel restart; cooldown active for ${Math.ceil((this.userTunnelCooldownUntil - Date.now()) / 1000)}s`
      );
      return;
    }
    this.clearUserTunnelCooldown();

    this.userRemoteAccessMonitorRunning = true;

    try {
      // Entitlement is checked when a tunnel starts (ensureUserRemoteAccessTunnelInitialized).
      // A running tunnel needs no recheck: the Worker enforces Anywhere Access on every
      // viewer request and disables the device's tunnel when the subscription ends.
      this.logUserTunnelDiagnostics('monitor-start');
      if (!this.remoteGatewayReady) {
        verboseLog('[UserRemoteAccess] Remote gateway not ready; skipping heartbeat run');
        this.logUserTunnelDiagnostics('monitor-skip-gateway-not-ready');
        return;
      }

      let tunnelEntry = this.userRemoteAccessTunnel;
      let tunnelUrl = tunnelEntry?.info.url;
      let needsNewTunnel = false;
      let tunnelHealthCheckFailed = false;
      const desiredPort = this.tunnelConfig.localPort;

      if (!tunnelEntry) {
        const restored = await this.tryRestoreUserRemoteAccessTunnel(userId, desiredPort);
        if (restored) {
          this.userRemoteAccessFailureCount = 0;
          tunnelEntry = this.userRemoteAccessTunnel;
          tunnelUrl = restored.url;
          needsNewTunnel = false;
          this.logUserTunnelDiagnostics('monitor-restored-tunnel');
        } else {
          verboseLog('🔍 [UserRemoteAccess] No existing tunnel entry, creating new tunnel');
          needsNewTunnel = true;
          this.logUserTunnelDiagnostics('monitor-no-existing-tunnel');
        }
      } else {
        try {
          const tunnelPid = tunnelEntry.process?.pid;
          let tunnelProcessAlive = false;
          if (tunnelPid && tunnelPid > 0) {
            process.kill(tunnelPid, 0);
            tunnelProcessAlive = true;
          } else {
            verboseLog(
              'ℹ️ [UserRemoteAccess] No PID tracked for existing tunnel; relying on health check'
            );
          }
          const portMismatch = tunnelEntry.info.localPort !== desiredPort;
          if (portMismatch) {
            verboseLog(
              `🔁 [UserRemoteAccess] Existing tunnel uses port ${tunnelEntry.info.localPort}, expected ${desiredPort}. Recreating tunnel.`
            );
            needsNewTunnel = true;
            this.logUserTunnelDiagnostics('monitor-port-mismatch', {
              actualPort: tunnelEntry.info.localPort,
              desiredPort,
            });
          } else if (!tunnelUrl) {
            needsNewTunnel = true;
            this.logUserTunnelDiagnostics('monitor-missing-tunnel-url');
          } else {
            const startedAt = tunnelEntry.info.startedAt
              ? Date.parse(tunnelEntry.info.startedAt)
              : NaN;
            const withinWarmupWindow =
              Number.isFinite(startedAt) && Date.now() - startedAt < 10_000;

            if (withinWarmupWindow) {
              verboseLog(
                `⏳ [UserRemoteAccess] Tunnel ${tunnelUrl} started ${Date.now() - startedAt}ms ago; skipping health check while it warms up`
              );
              needsNewTunnel = false;
            } else if (tunnelProcessAlive && !this.userRemoteAccessPendingReachabilityVerification) {
              // A live connector is retained even when a probe fails (cloudflared recovers its
              // HA connections itself), so probing it through the Worker decides nothing.
              // Probe only an untracked or exited connector, or one awaiting first verification.
              needsNewTunnel = false;
            } else {
              const reachable = await this.checkTunnelReachability(
                tunnelUrl,
                USER_REMOTE_ACCESS_EMPLOYEE_ID
              );
              if (reachable) {
                this.userRemoteAccessFailureCount = 0;
                this.userRemoteAccessPendingReachabilityVerification = false;
                this.clearPendingUserTunnelVerification();
                tunnelEntry.info.lastHeartbeat = new Date().toISOString();
                needsNewTunnel = false;
                if (tunnelEntry.info.url) {
                  await this.saveUserTunnelState(userId, {
                    tunnelUrl: tunnelEntry.info.url,
                    pid: tunnelEntry.process?.pid ?? undefined,
                    localPort: tunnelEntry.info.localPort,
                    savedAt: tunnelEntry.info.startedAt ?? new Date().toISOString(),
                    lastSeenAt: tunnelEntry.info.lastHeartbeat,
                  });
                }
              } else {
                this.userRemoteAccessFailureCount += 1;
                const attempt = this.userRemoteAccessFailureCount;
                tunnelHealthCheckFailed = true;

                // cloudflared owns multiple HA connections and reconnects them internally. A
                // transient edge/origin failure must not make us kill a connector whose process
                // is still alive: doing so creates a registration loop where every replacement
                // produces another window of 502s before Cloudflare routes to it.
                if (tunnelProcessAlive) {
                  this.userRemoteAccessPendingReachabilityVerification = true;
                  this.schedulePendingUserTunnelVerification();
                  console.warn(
                    `⚠️ [UserRemoteAccess] Tunnel ${tunnelUrl} failed health check ${attempt} time(s), but connector process ${tunnelPid} is alive; retaining it for Cloudflare HA recovery`
                  );
                  needsNewTunnel = false;
                  this.logUserTunnelDiagnostics('monitor-health-failed-live-connector-retaining', {
                    attempt,
                    tunnelPid,
                  });
                } else if (this.userRemoteAccessPendingReachabilityVerification) {
                  console.warn(
                    `❌ [UserRemoteAccess] Restored tunnel ${tunnelUrl} failed first post-ready reachability check; replacing immediately`
                  );
                  this.userRemoteAccessFailureCount = 0;
                  this.userRemoteAccessPendingReachabilityVerification = false;
                  this.clearPendingUserTunnelVerification();
                  await this.cleanupUserRemoteAccessTunnel();
                  needsNewTunnel = true;
                  this.logUserTunnelDiagnostics('monitor-restored-health-failed');
                } else {
                  if (attempt >= USER_REMOTE_ACCESS_TUNNEL_MAX_CONSECUTIVE_FAILURES) {
                    console.warn(
                      `❌ [UserRemoteAccess] Tunnel ${tunnelUrl} unreachable on health check after ${attempt} consecutive attempts; replacing tunnel`
                    );
                    this.userRemoteAccessFailureCount = 0;
                    await this.cleanupUserRemoteAccessTunnel();
                    this.setUserTunnelCooldown(USER_REMOTE_ACCESS_TUNNEL_RESTART_COOLDOWN_MS);
                    needsNewTunnel = true;
                    this.logUserTunnelDiagnostics('monitor-health-failed-restarting', {
                      attempt,
                    });
                  } else {
                    console.warn(
                      `⚠️ [UserRemoteAccess] Tunnel ${tunnelUrl} unreachable on health check (attempt ${attempt}/${USER_REMOTE_ACCESS_TUNNEL_MAX_CONSECUTIVE_FAILURES}); keeping current tunnel until failures are consecutive`
                    );
                    needsNewTunnel = false;
                    this.logUserTunnelDiagnostics('monitor-health-failed-retaining', {
                      attempt,
                    });
                  }
                }
              }
            }
          }
        } catch (error) {
          verboseLog('💀 [UserRemoteAccess] Tunnel process is dead, creating new tunnel');
          needsNewTunnel = true;
          this.logUserTunnelDiagnostics('monitor-process-dead', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (needsNewTunnel) {
        // After an app or server restart the saved access setting can outlive
        // the in-memory transport policy. Recover the advertised route first.
        if (!this.privateRoutePolicy && this.canDiscoverPrivateEnvironmentTransport()) {
          const policy = await this.discoverPrivateRoutePolicy();
          if (policy) {
            this.privateRoutePolicy = policy;
            // The next heartbeat uses the existing provider-specific recovery path.
            return;
          }
        }
        try {
          if (!this.isManagedRemoteAccessRuntime()) await this.refreshUserRemoteAccessDevice(userId);
          this.logUserTunnelDiagnostics('monitor-starting-new-tunnel');
          const info = await this.ensureUserRemoteAccessTunnelInitialized(userId);
          tunnelUrl = info.url;
          tunnelEntry = this.userRemoteAccessTunnel;
          this.userRemoteAccessFailureCount = 0;
          verboseLog(`✅ [UserRemoteAccess] Restarted tunnel for user ${userId}: ${tunnelUrl}`);
          await this.saveUserTunnelState(userId, {
            tunnelUrl: info.url,
            pid: tunnelEntry?.process?.pid ?? undefined,
            localPort: info.localPort,
            savedAt: info.startedAt ?? new Date().toISOString(),
            lastSeenAt: info.lastHeartbeat ?? new Date().toISOString(),
          });
        } catch (error) {
          console.error(
            '❌ [UserRemoteAccess] Failed to restart user remote access tunnel:',
            error
          );
          if (this.isTransientTunnelStartupError(error)) {
            this.userRemoteAccessPendingReachabilityVerification = true;
            this.scheduleUserRemoteAccessConnectorRecovery(
              `tunnel restart failed temporarily (${error instanceof Error ? error.message : 'unknown error'})`,
              USER_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS
            );
          } else {
            await this.clearBrokenUserRemoteAccessRegistration(userId);
          }
          this.logUserTunnelDiagnostics('monitor-start-new-tunnel-failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          if (this.isRateLimitedError(error)) {
            this.setUserTunnelCooldown(2 * 60 * 1000);
          }
          return;
        }
      }

      if (!tunnelUrl) {
        console.warn('⚠️ [UserRemoteAccess] Tunnel URL unavailable after monitoring run');
        return;
      }

      const shouldRefreshPresence =
        !tunnelHealthCheckFailed &&
        (!this.userRemoteAccessRegistrationRetryAt ||
          Date.now() >= this.userRemoteAccessRegistrationRetryAt) &&
        (!this.userRemoteAccessRegistrationAt ||
          Date.now() - this.userRemoteAccessRegistrationAt >
            USER_REMOTE_ACCESS_PRESENCE_REFRESH_MS);

      if (shouldRefreshPresence) {
        this.logUserTunnelDiagnostics('monitor-refreshing-device-presence', {
          needsNewTunnel,
          registrationAgeMs: this.userRemoteAccessRegistrationAt
            ? Date.now() - this.userRemoteAccessRegistrationAt
            : null,
        });
        await this.refreshUserRemoteAccessDevice(userId, undefined, { periodic: true });
      }
      if (!tunnelHealthCheckFailed) {
        await this.reconcileSharedTunnelMappings(tunnelUrl);
      } else {
        // The next healthy monitor republishes immediately after recovery.
        this.sharedAgentRegistrations.clear();
      }
    } catch (error) {
      console.error('❌ [UserRemoteAccess] Heartbeat error:', error);
      this.logUserTunnelDiagnostics('monitor-error', {
        error: error instanceof Error ? error.message : String(error),
      });
      if (this.isRateLimitedError(error)) {
        this.setUserTunnelCooldown(2 * 60 * 1000);
      }
    } finally {
      this.userRemoteAccessMonitorRunning = false;
    }
  }

  /**
   * Start heartbeats for enabled agents that don't have tracked tunnel processes
   * This handles cases where tunnels are running but not being monitored
   */
  private async startEnabledAgentHeartbeats(): Promise<void> {
    if (!this.workerModeEnabled || this.enabledAgents.size === 0) {
      return;
    }

    for (const employeeId of this.enabledAgents) {
      this.startAgentHeartbeat(employeeId);
    }
  }



  /**
   * Stop heartbeat monitoring for a specific agent
   */
  private stopAgentHeartbeat(employeeId: string): void {
    const heartbeatInterval = this.agentHeartbeats.get(employeeId);
    if (!heartbeatInterval) return;

    clearInterval(heartbeatInterval);
    this.agentHeartbeats.delete(employeeId);
    this.agentHeartbeatInFlight.delete(employeeId);
    verboseLog(`🛑 [Heartbeat] Stopped agent-based heartbeat for ${employeeId}`);
  }

  private stopAllAgentHeartbeats(): void {
    for (const employeeId of Array.from(this.agentHeartbeats.keys())) {
      this.stopAgentHeartbeat(employeeId);
    }
  }

  /**
   * Cleanup agent tunnel resources
   */
  private async cleanupAgentTunnel(employeeId: string): Promise<void> {
    const tunnelEntry = this.agentTunnels.get(employeeId);
    const mapping = await this.getRemoteAccessMapping(employeeId);

    // Note: Heartbeat management is now handled by enabledAgents set
    // Don't stop heartbeat here - let it continue for enabled agents to restart tunnels

    // Kill tunnel process if still running
    if (tunnelEntry?.process && !tunnelEntry.process.killed) {
      // Check if this is a real ChildProcess with kill method or a placeholder
      if (typeof tunnelEntry.process.kill === 'function') {
        tunnelEntry.process.kill('SIGTERM');
      }
    }

    // Also kill detached process using stored PID
    if (mapping?.tunnelPid) {
      try {
        process.kill(mapping.tunnelPid, 'SIGTERM');
        this.log(`🔪 Killed detached tunnel process ${mapping.tunnelPid} for agent ${employeeId}`);
      } catch (error) {
        // Process may already be dead, which is fine
        this.log(
          `⚠️ Could not kill tunnel process ${mapping.tunnelPid} for agent ${employeeId}: ${error}`
        );
      }

      // Clear stored PID and update status
      mapping.tunnelPid = undefined;
      mapping.tunnelStatus = 'stopped';
      mapping.updatedAt = new Date().toISOString();
      // Mapping already saved in context;
    }

    // Remove from runtime map
    if (tunnelEntry) {
      this.agentTunnels.delete(employeeId);
    }
    // State management simplified - no complex tracking needed

    this.log(`🧹 Cleaned up tunnel resources for agent ${employeeId}`);
  }

  /**
   * Log message if debug mode is enabled
   */
  private log(message: string): void {
    // Always log tunnel-related messages for debugging
    console.log(`[RemoteAccessService] ${message}`);
  }

  /**
   * Debug log message
   */
  private debug(message: string): void {
    if (this.tunnelConfig.debug) {
      console.debug(`[RemoteAccessService] ${message}`);
    }
  }

  /**
   * Update user's remote access setting
   * When enabled, ensures remote access server is accessible and registers public URLs
   */
  async updateUserRemoteAccessSetting(
    userId: string,
    enableAnywhereAccess: boolean
  ): Promise<{ success: boolean; user: any; publicUrl?: string }> {
    try {
      this.log(
        `🔄 Updating remote access setting for ${userId}: ${enableAnywhereAccess ? 'enabled' : 'disabled'}`
      );

      let user: any = { id: userId };
      try {
        const { container } = await import('tsyringe');
        const userService = container.resolve('UserInformationService') as any;
        const updateResponse = await userService.updateAnywhereAccessSetting(
          userId,
          enableAnywhereAccess
        );
        if (updateResponse?.user) {
          user = updateResponse.user;
        }
      } catch (persistError) {
        this.log(
          `⚠️ Failed to persist anywhere access flag for ${userId}: ${
            persistError instanceof Error ? persistError.message : 'Unknown error'
          }`
        );
      }

      let publicUrl: string | undefined;
      if (enableAnywhereAccess) {
        await this.storageManager.put('remote-access/removed-employees',userId,{deviceId:null});
        // Account enrollment is independent of the optional network connector.
        if (!this.isManagedRemoteAccessRuntime()) await this.refreshUserRemoteAccessDevice(userId);
        if (!selectedAccountServerOrigin() && !this.remoteInfraConfig.features.tunnelsEnabled &&
            !this.privateEnvironmentOrigin() && !this.canDiscoverPrivateEnvironmentTransport()) return { success: true, user };
        if (!this.ensureWorkerModeEnabled('update user remote access setting')) {
          this.log('⚠️ Worker mode disabled; skipping tunnel enablement');
          return {
            success: true,
            user,
            publicUrl: undefined,
          };
        }

        // Enable remote access - ensure tunnel is running for remote access server
        try {
          publicUrl = await this.enableUserRemoteAccess(userId);
          this.log(`✅ User remote access enabled with public URL: ${publicUrl}`);
        } catch (tunnelError) {
          this.log(
            `⚠️ Failed to setup tunnel for user remote access: ${tunnelError instanceof Error ? tunnelError.message : 'Unknown error'}`
          );
          this.userRemoteAccessUserId = userId;
          const isTransientSetupFailure = this.isTransientTunnelStartupError(tunnelError);
          if (isTransientSetupFailure) {
            this.userRemoteAccessPendingReachabilityVerification = true;
          }
          this.startUserRemoteAccessHeartbeat();
          if (isTransientSetupFailure) {
            this.scheduleUserRemoteAccessConnectorRecovery(
              `initial tunnel setup failed temporarily (${tunnelError instanceof Error ? tunnelError.message : 'unknown error'})`,
              USER_REMOTE_ACCESS_TUNNEL_RECOVERY_RETRY_MS
            );
          } else {
            void this.clearBrokenUserRemoteAccessRegistration(userId);
          }
        }
      } else {
        // Disable remote access - cleanup tunnels
        try {
          await this.disableUserRemoteAccess(userId);
          this.log(`✅ User remote access disabled and tunnels cleaned up`);
        } catch (cleanupError) {
          this.log(
            `⚠️ Failed to cleanup user remote access tunnels: ${cleanupError instanceof Error ? cleanupError.message : 'Unknown error'}`
          );
          // Don't fail - setting is still updated
        }
      }

      return {
        success: true,
        user,
        publicUrl,
      };
    } catch (error) {
      this.log(
        `❌ Failed to update user remote access setting: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
      throw error;
    }
  }

  /**
   * Enable user-level remote access
   * Sets up cloudflare tunnel for the remote access server (port 49118 by default)
   * This makes remote-user-access routes accessible remotely (OAuth-authenticated full access)
   */
  private canDiscoverPrivateEnvironmentTransport(): boolean {
    return ['staging.aglit.ai', 'dev.aglit.ai', 'console.aglit.app'].includes(this.remoteInfraConfig.appHostname);
  }

  private remoteDesktopTurn?: ReturnType<typeof startRemoteDesktopTurnProcess>;
  private remoteDesktopTurnGeneration = 0;
  private remoteDesktopTurnRetryAt = 0;
  private readonly remoteDesktopTurnSessions = new Map<string, number>();

  public async issueRemoteDesktopTurnIceServer(sessionId: string) {
    const relay = this.remoteDesktopTurn;
    if (!relay?.isRunning()) return null;
    const now = Date.now();
    for (const [id, expiresAt] of this.remoteDesktopTurnSessions) {
      if (expiresAt <= now) this.remoteDesktopTurnSessions.delete(id);
    }
    if (this.remoteDesktopTurnSessions.has(sessionId) || this.remoteDesktopTurnSessions.size >= 128) return null;
    const expiresAt = now + 9 * 60_000;
    this.remoteDesktopTurnSessions.set(sessionId, expiresAt);
    const endpoint = await relay.ready;
    const credentials = endpoint && this.remoteDesktopTurn === relay && relay.isRunning() &&
      this.remoteDesktopTurnSessions.get(sessionId) === expiresAt
      ? await relay.issue(sessionId, expiresAt)
      : null;
    if (!credentials || this.remoteDesktopTurn !== relay || this.remoteDesktopTurnSessions.get(sessionId) !== expiresAt) {
      if (this.remoteDesktopTurnSessions.get(sessionId) === expiresAt) this.remoteDesktopTurnSessions.delete(sessionId);
      return null;
    }
    // A NAT'd VM guest's own address is unreachable for viewers; Aglit Host's forwarder
    // reaches the same TURN server from the physical host's LAN and tailnet addresses.
    // On a NAT'd VM guest, ask Aglit Host for its on-demand forwarder on the physical
    // host's LAN and tailnet addresses; it reaches this same TURN server.
    this.refreshHostMediaRelayDemand();
    const hostRelayUrls = await waitForHostMediaRelayTurnUrls(3_000);
    return {
      urls: [`turn:${endpoint}?transport=udp`, `turn:${endpoint}?transport=tcp`, ...hostRelayUrls],
      ...credentials,
    };
  }

  public async permitRemoteDesktopTurnHostCandidate(sessionId: string, candidate: string): Promise<void> {
    const expiresAt = this.remoteDesktopTurnSessions.get(sessionId);
    if (!expiresAt || expiresAt <= Date.now()) return;
    const fields = candidate.trim().split(/\s+/, 9);
    const [foundation, component, transport, , address, rawPort, typeMarker, candidateType] = fields;
    if (!foundation?.replace(/^a=/, '').startsWith('candidate:') || component !== '1' ||
      transport?.toLowerCase() !== 'udp' || typeMarker !== 'typ' || candidateType !== 'host' ||
      !address || !rawPort || !/^\d{1,5}$/.test(rawPort)) return;
    const port = Number(rawPort);
    if (port < 1 || port > 65_535) return;
    const endpoint = address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`;
    await this.remoteDesktopTurn?.permitPeer(sessionId, endpoint);
  }

  public async revokeRemoteDesktopTurnSession(sessionId: string): Promise<void> {
    if (this.remoteDesktopTurnSessions.delete(sessionId)) {
      this.refreshHostMediaRelayDemand();
      await this.remoteDesktopTurn?.revoke(sessionId);
    }
  }

  private hostMediaRelayDemandTimer?: NodeJS.Timeout;

  /** The Host relay stays open only while a TURN session is set up or running. */
  private refreshHostMediaRelayDemand(): void {
    const now = Date.now();
    const active = [...this.remoteDesktopTurnSessions.values()].some(expiresAt => expiresAt > now);
    setHostMediaRelayDemand(active);
    if (active && !this.hostMediaRelayDemandTimer) {
      this.hostMediaRelayDemandTimer = setInterval(() => this.refreshHostMediaRelayDemand(), 20_000);
      this.hostMediaRelayDemandTimer.unref?.();
    } else if (!active && this.hostMediaRelayDemandTimer) {
      clearInterval(this.hostMediaRelayDemandTimer);
      this.hostMediaRelayDemandTimer = undefined;
    }
  }

  private stopRemoteDesktopTurn(): void {
    this.remoteDesktopTurnGeneration += 1;
    this.remoteDesktopTurnRetryAt = 0;
    this.remoteDesktopTurn?.stop();
    this.remoteDesktopTurn = undefined;
    this.remoteDesktopTurnSessions.clear();
    this.refreshHostMediaRelayDemand();
  }

  private async ensureRemoteDesktopTurn(userId: string): Promise<void> {
    // Mac only. On Windows an inbound LAN listener needs a firewall rule, and
    // Windows asks for one again for every new runtime path after an update
    // (or blocks the helper silently when the prompt is dismissed). Streams
    // keep their direct and relay ICE routes without it.
    if (!process.resourcesPath || process.platform !== 'darwin') return;
    const generation = this.remoteDesktopTurnGeneration;
    const enabled = await this.getUserRemoteAccessSetting(userId);
    if (generation !== this.remoteDesktopTurnGeneration) return;
    if (!enabled) {
      this.stopRemoteDesktopTurn();
      return;
    }
    if (this.remoteDesktopTurn?.isRunning() || Date.now() < this.remoteDesktopTurnRetryAt) return;
    this.remoteDesktopTurnRetryAt = Date.now() + 60_000;
    try {
      const relay = startRemoteDesktopTurnProcess(path.join(process.resourcesPath, 'bin', 'remote-desktop-turn'));
      this.remoteDesktopTurn = relay;
      const endpoint = await relay.ready;
      if (this.remoteDesktopTurn === relay && !endpoint) {
        this.log('Remote desktop TURN could not bind an eligible local endpoint; keeping the other ICE routes available');
      }
    } catch {
      this.log('Remote desktop TURN did not start; keeping the other ICE routes available');
    }
  }

  private async enableUserRemoteAccess(userId: string): Promise<string> {
    if (!this.ensureWorkerModeEnabled('user remote access enable')) throw Error('Worker mode disabled');
    void this.ensureRemoteDesktopTurn(userId);
    const existingRelay = this.privateRoutePolicy?.provider === 'relay' ? this.privateRoutePolicy : null;
    const sharedRelay = existingRelay?.shared ? existingRelay : await this.discoverSharedRelayPolicy(userId);
    if (sharedRelay || selectedAccountServerOrigin() || this.canDiscoverPrivateEnvironmentTransport()) {
      const policy = sharedRelay ?? await this.discoverPrivateRoutePolicy().catch(error => {
        console.error('[RemoteAccess] Private route startup failed', {phase: 'transport-policy'});
        throw error;
      }) ??
        (this.privateRoutePolicy?.provider === 'relay' ? this.privateRoutePolicy : null);
      if (policy?.provider !== 'relay' && this.privateRoutePolicy?.provider === 'relay') this.stopCompanyRelay();
      this.privateRoutePolicy = policy;
      if (policy && policy.provider !== 'relay') {
        if (this.privateRouteStartup) return this.privateRouteStartup;
        const startup = this.enablePrivateRouteAccess(userId, policy);
        this.privateRouteStartup = startup;
        try { return await startup; }
        finally { if (this.privateRouteStartup === startup) this.privateRouteStartup = null; }
      }
    }
    const accountOrigin = selectedAccountServerOrigin();
    const relayOrigin = this.privateRoutePolicy?.provider === 'relay' ? this.privateRoutePolicy.origin
      : accountOrigin && !this.privateEnvironmentOrigin() ? accountOrigin : null;
    if(relayOrigin){
      if(!await this.getUserRemoteAccessSetting(userId))throw new Error('Anywhere access is not enabled for this user');
      await this.ensureRemoteChatServer();
      const url=await this.ensureCompanyRelay(userId, relayOrigin);
      if(!this.userRemoteAccessHeartbeat)this.startUserRemoteAccessHeartbeat();
      return url;
    }

    if (!this.remoteInfraConfig.features.remoteAccessEnabled) {
      throw new Error('Remote access features are disabled by configuration');
    }

    const developmentOrigin = this.privateEnvironmentOrigin();
    if (!this.remoteInfraConfig.features.tunnelsEnabled && !developmentOrigin) {
      throw new Error('User remote access requires tunnel support, which is currently disabled');
    }

    if (!this.ensureWorkerModeEnabled('user remote access enable')) {
      throw new Error('Remote access worker mode disabled on this instance');
    }

    await this.ensureRemoteChatServer();

    // User remote access tunnels must target the Remote Access Server, not the remote chat server.
    const remoteAccessPort = this.getRemoteAccessServerPort();

    this.log(`🔐 Enabling user remote access for user ${userId} on port ${remoteAccessPort}`);

    this.userRemoteAccessUserId = userId;

    const managedRuntime = this.isManagedRemoteAccessRuntime();
    const anywhereEnabled = managedRuntime || (await this.getUserRemoteAccessSetting(userId));
    if (!anywhereEnabled) {
      this.log(
        `ℹ️ Skipping user remote access tunnel setup for ${userId}; anywhere access flag is disabled`
      );
      throw new TunnelError('Anywhere access is not enabled for this user', userId);
    }

    if (developmentOrigin) {
      this.privateDevelopmentReachable = false;
      await this.assertAnywhereAccessSubscription(userId);
      await this.refreshUserRemoteAccessDevice(userId);
      this.userRemoteAccessUserId = userId;
      this.privateDevelopmentReachable = await this.checkRegisteredDeviceHealth();
      if (!this.userRemoteAccessHeartbeat) this.startUserRemoteAccessHeartbeat();
      if (!this.privateDevelopmentReachable) throw new Error('Local development device health verification failed');
      return developmentOrigin;
    }

    // The connector authenticates with this enrollment key. Publish the existing
    // owner's device before asking for a connector, including first enrollment.
    if (!managedRuntime) await this.refreshUserRemoteAccessDevice(userId);
    let tunnelInfo: TunnelInfo;
    try {
      tunnelInfo = await this.ensureUserRemoteAccessTunnelInitialized(userId);
      this.log(`✅ User remote access tunnel available: ${tunnelInfo.url}`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.log(`❌ Failed to initialize user remote access tunnel: ${errorMessage}`);
      throw new TunnelError(`Failed to enable user remote access: ${errorMessage}`, userId);
    }
    const tunnelUrl = tunnelInfo.url;
    if (managedRuntime) await this.refreshUserRemoteAccessDevice(userId);

    this.startUserRemoteAccessHeartbeat();
    this.agentTunnelProvisioningAllowed = true;

    return tunnelUrl;
  }

  /** Stop this separately installed host without changing the account-wide flag.
   * Cloud deletion is acknowledged separately before CLI uninstall destroys keys. */
  public async stopComputerUseRemoteAccess(): Promise<void> {
    if (!process.argv.includes('--computer-use')) throw new Error('Computer Use runtime required');
    await this.stopUserRemoteAccessRuntime();
  }

  /** Runtime reconciliation must never revoke the owner's enrolled identity.
   * Only an explicit disable/uninstall removes the public registration. */
  private async stopUserRemoteAccessRuntime(): Promise<void> {
    this.stopRemoteDesktopTurn();
    this.privateDevelopmentReachable = false;
    this.privateRoutePolicy = null;
    this.localTailscaleOrigin = null;
    this.privateRouteVerifiedAt = 0;
    this.stopUserRemoteAccessHeartbeat();
    this.agentTunnelProvisioningAllowed = false;
    await this.cleanupUserRemoteAccessTunnel();
    this.userRemoteAccessUserId = null;
    this.userRemoteAccessRegistrationAt = null;
    this.userRemoteAccessRegistrationSignature = null;
    this.userRemoteAccessTelemetry = null;
    this.userRemoteAccessMonitorRunning = false;
  }

  /** Disable user-level remote access, including its public registration. */
  private async disableUserRemoteAccess(userId: string): Promise<void> {
    this.stopRemoteDesktopTurn();
    this.stopCompanyRelay();
    this.privateRoutePolicy = null;
    this.localTailscaleOrigin = null;
    this.privateRouteVerifiedAt = 0;
    this.log(`🔒 Disabling user remote access for user ${userId}`);

    // Stop the user remote access tunnel if it exists
    if (this.userRemoteAccessTunnel) {
      await this.cleanupUserRemoteAccessTunnel();
      this.log(`✅ Stopped user remote access tunnel`);
    }

    await this.clearUserTunnelState(userId);

    // Deregister from public API
    await this.deregisterUserRemoteAccessFromAPI(userId);

    this.stopUserRemoteAccessHeartbeat();
    this.userRemoteAccessUserId = null;
    this.userRemoteAccessRegistrationAt = null;
    this.userRemoteAccessRegistrationSignature = null;
    this.userRemoteAccessTelemetry = null;
    this.userRemoteAccessMonitorRunning = false;
    this.agentTunnelProvisioningAllowed = false;
  }

  /**
   * Request a Cloudflare connector token for this device's derived API hostname.
   * This is intentionally unauthenticated user-wise: the public API verifies the
   * app private key signature and binds it to the device id.
   */
  private async requestUserRemoteAccessTunnelToken(
    registeredDevice: RegisteredRemoteAccessDeviceInfo
  ): Promise<DeviceTunnelTokenResponse> {
    const explicitManagedDeviceId =
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
      process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
      '';
    if (
      explicitManagedDeviceId &&
      registeredDevice.deviceId === explicitManagedDeviceId &&
      !this.isManagedRemoteAccessRuntime()
    ) {
      throw new RegistrationError(
        'Refusing to request a managed device tunnel token outside packaged managed runtime',
        false
      );
    }

    const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
    const timestamp = Date.now();
    const signature = RSAOperations.signForSubdomainRegistration(
      appRSAKeypair.publicKey,
      timestamp,
      appRSAKeypair.privateKey
    ).signature;
    const managedDeviceRuntime = process.env.AGLIT_MANAGED_DEVICE === '1';
    const runtimeMode =
      managedDeviceRuntime || this.isManagedRemoteAccessRuntime()
        ? 'production'
        : process.env.AGLIT_RUNTIME_MODE ||
          (process.env.NODE_ENV === 'production' ? 'production' : 'development');
    const appVersion =
      (process.env.AGLIT_APP_VERSION || process.env.npm_package_version || '').trim() || undefined;

    const targetUrl = new URL(
      'subdomains/register-device',
      `${this.managementServiceUrl.replace(/\/+$/, '')}/`
    );
    const response = (await signedManagedDeviceRequest({
      baseUrl: targetUrl.origin,
      body: {
        publicKey: appRSAKeypair.publicKey,
        fingerprint: crypto.createHash('sha256').update(
          crypto.createPublicKey(appRSAKeypair.publicKey).export({ type: 'spki', format: 'der' })
        ).digest('hex'),
        allowedAgents: [],
        signature,
        timestamp,
        deviceTunnel: {
          private_transport_version: 1,
          deviceId: registeredDevice.deviceId,
          deviceName: registeredDevice.deviceName,
          localPort: this.tunnelConfig.localPort,
          runtimeMode,
          isPackaged: managedDeviceRuntime || this.hasPackagedRuntimeClaim(),
          managedDevice: managedDeviceRuntime,
          runtimeInstanceId: this.debugInstanceId || 'managed-runtime',
          ...(appVersion ? { appVersion } : {}),
        },
        mcpServerInfo: {
          localPort: this.tunnelConfig.localPort,
          tunnelUrl: '',
          tunnelStartedAt: new Date().toISOString(),
          tunnelStatus: 'active',
        },
      },
      deviceId: registeredDevice.deviceId,
      fetchImpl: (await getFetch()) as typeof fetch,
      method: 'POST',
      path: targetUrl.pathname,
      privateKey: appRSAKeypair.privateKey,
      timeoutMs: 30_000,
    })) as DeviceTunnelTokenApiResponse;

    if (!response.success) {
      throw new RegistrationError(response.message || response.error, true);
    }

    return response;
  }

  /**
   * Keep registration metadata separate from presence. Stable registrations are
   * published only on enablement or metadata changes; monitors send telemetry.
   */
  /** Republish profile metadata without changing enrollment, identity or access. */
  /** Remove one enrollment owned by this runtime's signed-in account, including
   * offline peers. Local files/chats and other enrollments are retained. */
  async removeEmployeeRegistration(deviceId: string): Promise<void> {
    const original = await this.getRegisteredDeviceInfo();
    const removingSelf = original.deviceId === deviceId;
    const { currentModelOwner } = await import('../provider/user-model-connections');
    const owner = await currentModelOwner(this.storageManager);
    const assertOwner = async () => {
      const current = await currentModelOwner(this.storageManager);
      if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
          (await this.getRegisteredDeviceInfo()).deviceId !== original.deviceId)
        throw Error('Employee registration owner changed');
    };
    await assertOwner();
    const owned = await this.callManagementService<{devices?:{deviceId:string}[]}>('users/me/devices',{},0,'GET');
    if (!Array.isArray(owned.devices) || !owned.devices.some(device => device.deviceId === deviceId))
      throw Error('Selected employee registration is not in the signed-in account; refresh before removing it');
    await assertOwner();
    const result = await this.callManagementService<{success?:boolean;alreadyDeleted?:boolean}>(
      `users/me/devices/${encodeURIComponent(deviceId)}`,{},0,'DELETE');
    if (result.success !== true) throw Error('Only the account owner can remove this employee registration');
    await assertOwner();
    // Only a self-removal changes this runtime's enrollment/heartbeat. Removing
    // an offline peer must never disable the online employee performing it.
    if (removingSelf) await this.storageManager.put('remote-access/removed-employees',owner.ownerId,{deviceId});
    const directory = await this.callManagementService<{devices?:{deviceId:string}[]}>('users/me/devices',{},0,'GET');
    if (!Array.isArray(directory.devices) || directory.devices.some(device=>device.deviceId===deviceId))
      throw Error('Employee removal could not be verified; refresh the employee list before retrying');
    await assertOwner();
    // Keep the outstanding signed response alive; removal already revokes new public requests.
    // The normal reconciler observes the persisted exclusion and closes this runtime transport.
    if (removingSelf) this.stopUserRemoteAccessHeartbeat();
  }

  async refreshEmployeeRegistration(): Promise<void> {
    if (this.userRemoteAccessUserId)
      await this.refreshUserRemoteAccessDevice(this.userRemoteAccessUserId);
  }

  private async refreshUserRemoteAccessDevice(
    userId: string,
    registeredDevice?: RegisteredRemoteAccessDeviceInfo,
    options: { periodic?: boolean } = {}
  ): Promise<void> {
    const { deviceId, deviceName, platform, specs } =
      registeredDevice ?? (await this.getRegisteredDeviceInfo());
    const removed = await this.storageManager.get<{deviceId:string}>('remote-access/removed-employees',userId);
    if (removed?.deviceId === deviceId) return;
    const appVersion =
      (process.env.AGLIT_APP_VERSION || process.env.npm_package_version || '').trim() || undefined;

    const appKey = await this.getOrGenerateAppRSAKeypair();
    const managedRuntime = this.isManagedRemoteAccessRuntime();
    const registrationScope = JSON.stringify([this.managementServiceUrl, userId, deviceId, appKey.fingerprint]);
    const conflict = this.userRemoteAccessRegistrationConflict;
    // Startup and private-route recovery can call this method outside the presence timer.
    if (!managedRuntime && conflict?.scope === registrationScope && Date.now() < conflict.retryAt) return;

    const { readDeviceDirectoryInventory } = await import('../devices/device-directory-publication');
    // Unavailable owner admission must not erase the last published inventory.
    const attachedDevices = await readDeviceDirectoryInventory(deviceId).catch(() => undefined);
    const employeeId = readInstalledEmployeeIdentity(this.storageManager.userDataPath)?.employeeId;
    const registrationPayload = {
      ...(employeeId ? { employeeId } : {}),
      ...(attachedDevices !== undefined ? { attachedDevices } : {}),
      publicKey: appKey.publicKey,
      deviceId,
      deviceName,
      ...(appVersion ? { appVersion } : {}),
      platform,
      specs,
      enabled: true,
    };

    const signature = JSON.stringify([userId, appKey.fingerprint, remoteDeviceRegistrationSignature(registrationPayload)]);
    const needsRegistration = !managedRuntime && this.userRemoteAccessRegistrationSignature !== signature;
    if (needsRegistration) {
      this.log(`📡 Registering device with API: deviceId=${deviceId}, deviceName=${deviceName}`);
    }
    // Free storage and battery move constantly; they ride along with the next send.
    const { storageFreeGb: _storageFreeGb, battery: _battery, ...stableSpecs } = specs;
    const telemetryDigest = JSON.stringify([signature, platform, stableSpecs, attachedDevices ?? null]);
    if (options.periodic && !needsRegistration && this.userRemoteAccessTelemetry?.digest === telemetryDigest &&
        Date.now() - this.userRemoteAccessTelemetry.at < USER_REMOTE_ACCESS_UNCHANGED_TELEMETRY_MS) {
      this.userRemoteAccessRegistrationAt = Date.now();
      return;
    }

    try {
      // A managed runtime must continue reporting while no human is logged in.
      // Authenticate its existing device key through the consolidated boundary.
      const response = managedRuntime
        ? await (async () => {
            const appKey = await this.getOrGenerateAppRSAKeypair();
            const target = new URL(
              'devices/heartbeat',
              `${this.managementServiceUrl.replace(/\/+$/, '')}/`
            );
            return signedManagedDeviceRequest({
              baseUrl: target.origin,
              path: target.pathname,
              method: 'POST',
              deviceId,
              privateKey: appKey.privateKey,
              body: { platform, specs, ...(attachedDevices !== undefined ? { attachedDevices } : {}) },
              fetchImpl: (await getFetch()) as typeof fetch,
              timeoutMs: 10_000,
            }) as Promise<{ success: boolean; totalDevices?: number }>;
          })()
        : needsRegistration
          ? await this.callManagementService<{ success: boolean; totalDevices?: number }>(
              'users/me/devices', registrationPayload
            )
          : await this.callManagementService<{ success: boolean }>(
              GENERATED_PUBLIC_API_ROUTE_SPECS['/users/me/devices/:deviceId/heartbeat']
                .pathTemplate.replace(':deviceId', encodeURIComponent(deviceId)).replace(/^\//, ''),
              { platform, specs, ...(attachedDevices !== undefined ? { attachedDevices } : {}) }
            );

      if (!response.success) {
        throw new RegistrationError('Device telemetry was not accepted', true);
      }
      if (response.success) {
        if (needsRegistration) {
          this.userRemoteAccessRegistrationSignature = signature;
          this.userRemoteAccessRegistrationConflict = null;
          this.log('✅ Successfully registered device with public API');
        }
        this.userRemoteAccessRegistrationAt = Date.now();
        this.userRemoteAccessTelemetry = { digest: telemetryDigest, at: Date.now() };
        this.userRemoteAccessRegistrationRetryAt = null;
        this.userRemoteAccessRegistrationFailureCount = 0;
      }
    } catch (error) {
      if (needsRegistration && error instanceof RegistrationError && error.httpStatus === 409) {
        this.userRemoteAccessRegistrationConflict = {
          scope: registrationScope,
          retryAt: Date.now() + USER_REMOTE_ACCESS_REGISTRATION_CONFLICT_BACKOFF_MS,
        };
        this.log('Device registration conflicts with the current account enrollment. Backing off registration retries.');
        return;
      }
      if (this.privateRoutePolicy?.provider === 'tailscale')
        console.error('[RemoteAccess] Private device registration refresh failed', {phase: 'device-registration'});
      if (
        error instanceof RegistrationError &&
        error.message.includes('Remote access auth not ready')
      ) {
        this.userRemoteAccessRegistrationRetryAt = Date.now() + 60_000;
        return;
      }
      this.userRemoteAccessRegistrationFailureCount += 1;
      const retryDelayMs = Math.min(
        USER_REMOTE_ACCESS_REGISTRATION_RETRY_MAX_MS,
        USER_REMOTE_ACCESS_REGISTRATION_RETRY_BASE_MS *
          2 ** Math.max(0, this.userRemoteAccessRegistrationFailureCount - 1)
      );
      this.userRemoteAccessRegistrationRetryAt = Date.now() + retryDelayMs;
      this.log(
        `⚠️ Failed to register device with public API (non-critical; retry in ${retryDelayMs}ms): ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Deregister user's remote access from the public API.
   * Uses the multi-device endpoint to remove this specific device,
   * with fallback to legacy endpoint for compatibility.
   */
  private async deregisterUserRemoteAccessFromAPI(_userId: string): Promise<void> {
    const { deviceId, deviceName } = await this.getRegisteredDeviceInfo();

    this.log(`📡 Deregistering device from API: deviceId=${deviceId}, deviceName=${deviceName}`);

    try {
      // Try new multi-device endpoint first
      await this.callManagementService<{ success: boolean }>(
        `users/me/devices/${deviceId}`,
        {},
        0,
        'DELETE'
      );

      this.log(`✅ Successfully deregistered device from public API`);
      this.userRemoteAccessRegistrationAt = null;
      this.userRemoteAccessRegistrationSignature = null;
      this.userRemoteAccessTelemetry = null;
      return;
    } catch (error) {
      if (
        error instanceof RegistrationError &&
        error.message.includes('Remote access auth not ready')
      ) {
        return;
      }
      // If the new endpoint fails, fall back to legacy endpoint
      this.log(
        `⚠️ New device endpoint failed, trying legacy endpoint: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }

    // Fallback to legacy single-device endpoint
    try {
      await this.callManagementService<{ success: boolean }>(
        `users/me/remote-access`,
        { enabled: false },
        0,
        'DELETE'
      );

      this.log(`✅ Successfully deregistered user remote access from public API (legacy)`);
      this.userRemoteAccessRegistrationAt = null;
      this.userRemoteAccessRegistrationSignature = null;
      this.userRemoteAccessTelemetry = null;
    } catch (error) {
      this.log(
        `⚠️ Failed to deregister from public API (non-critical): ${error instanceof Error ? error.message : 'Unknown error'}`
      );
      // Don't throw - deregistration is optional
    }
  }

  /**
   * Get user's remote access setting
   */
  async getUserRemoteAccessSetting(userId: string): Promise<boolean> {
    try {
      const systemEnabled = await this.isSystemAnywhereAccessEnabled();
      if (!systemEnabled) {
        return false;
      }
      if (this.isManagedRemoteAccessRuntime()) {
        return true;
      }

      if (typeof this.storageManager.get !== 'function') {
        return false;
      }

      const user = await this.storageManager.get<any>('users', userId);

      if (!user) {
        return false;
      }

      return user.enableAnywhereAccess || false;
    } catch (error) {
      this.log(
        `❌ Failed to get user remote access setting: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
      return false;
    }
  }

  /**
   * Cleanup on service destruction
   */

  private async clearBrokenUserRemoteAccessRegistration(userId: string): Promise<void> {
    try {
      await this.clearUserTunnelState(userId);
    } catch (error) {
      this.log(
        `⚠️ Failed to clear saved user tunnel state for ${userId}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }

    // A failed connector is transport state, not owner revocation. Preserve the
    // enrolled key so a later authenticated retry can recover this same device.
    this.userRemoteAccessRegistrationAt = null;
    this.userRemoteAccessRegistrationSignature = null;
    this.userRemoteAccessTelemetry = null;
  }

  destroy(): void {
    // Clean up all agent heartbeats
    for (const employeeId of this.agentHeartbeats.keys()) {
      this.stopAgentHeartbeat(employeeId);
    }

    this.stopUserRemoteAccessHeartbeat();
    this.userRemoteAccessUserId = null;
    this.userRemoteAccessRegistrationAt = null;
    this.userRemoteAccessRegistrationSignature = null;
    this.userRemoteAccessTelemetry = null;
    this.userRemoteAccessMonitorRunning = false;
    this.shutdownRemoteChatServer();

    // Clean up all agent tunnels
    for (const employeeId of this.agentTunnels.keys()) {
      void this.cleanupAgentTunnel(employeeId);
    }

    this.removeAllListeners();
  }
}
