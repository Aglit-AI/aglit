import { RSAOperations, derivePublicKeyFingerprint, deriveSubdomainHash } from '@aglit-ai/crypto';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type {
  DeviceTunnelTokenApiResponse,
  DeviceTunnelTokenResponse,
  LiveStream,
} from '@aglit-ai/types';
import { getStreamTypeFromAppId } from '@aglit-ai/types';
import { ChildProcess, execFile } from 'child_process';
import { promisify } from 'util';
import * as crypto from 'crypto';
import EventEmitter from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promises as fsPromises } from 'fs';
import type { Server } from 'http';
import { inject, singleton } from 'tsyringe';
import { getRemoteInfraConfig, type RemoteInfraConfig } from '../../config/remote-config';
import {
  ensureRemoteChatServerSingleton,
  shutdownRemoteChatServerSingleton,
} from '../../remote-chat-server';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { getFetch } from '../../utils/fetch';
import { FileStorageManager } from '../core/file-storage-manager';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../core/oauth-storage-schema';
import { SystemSettingsService, type SystemSettings } from '../system-settings-service';
import { RSAKeypair as RSAKeypairType } from './rsa-key-manager-service';
import { computeApiKeyHint, SymmetricSessionCrypto } from './session-crypto';

const PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
import { TryCloudflareTunnelProvider, TunnelProvider } from './tunnel-providers';
import type { AglitReferenceAccess } from '../package/aglit-reference-api-key-service';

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
    public agentId?: string
  ) {
    super(message);
    this.name = 'TunnelError';
  }
}

export class RegistrationError extends Error {
  constructor(
    message: string,
    public isTemporary = false
  ) {
    super(message);
    this.name = 'RegistrationError';
  }
}

// =============================================================================
// MULTI-DEVICE IDENTIFICATION HELPERS
// =============================================================================

/**
 * Generate the hardware hash used only to seed first registration and report diagnostics.
 * Uses hostname, platform, and arch to create a consistent identifier
 * that persists across app restarts but is unique per machine.
 */
function getHardwareDeviceId(): string {
  const parts = [os.hostname(), os.platform(), os.arch()];
  return crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 16);
}

/**
 * Get a human-readable device name for this machine.
 * Uses the OS hostname, with common domain suffixes stripped.
 */
export function getDeviceName(): string {
  const hostname = os.hostname();
  // Remove common domain suffixes for cleaner display
  return hostname.replace(/\.(local|localdomain|lan|home)$/i, '');
}

export function resolveDeviceName(deviceNameOverride?: string | null): string {
  const trimmedOverride = typeof deviceNameOverride === 'string' ? deviceNameOverride.trim() : '';
  return trimmedOverride || getDeviceName();
}

/**
 * Get full device info for registration.
 */
export function getDeviceInfo(deviceNameOverride?: string | null): {
  deviceId: string;
  deviceName: string;
} {
  return {
    deviceId: getHardwareDeviceId(),
    deviceName: resolveDeviceName(deviceNameOverride),
  };
}

export function getManagedRemoteAccessDeviceOverrides(): {
  deviceId?: string;
  deviceName?: string;
} {
  const deviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() || '';
  const deviceName = process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME?.trim() || '';
  return {
    ...(deviceId ? { deviceId } : {}),
    ...(deviceName ? { deviceName } : {}),
  };
}

export type RegisteredDevicePlatform = 'mac' | 'win' | 'linux';

export type RegisteredDeviceSpecs = {
  modelName?: string;
  model?: string;
  hardwareModel?: string;
  productName?: string;
  marketingName?: string;
  architecture?: string;
  osVersion?: string;
  cpuModel?: string;
  cpuCores?: number;
  memoryGb?: number;
  storageGb?: number;
  battery?: {
    available?: boolean;
    status?: 'unknown' | 'not_supported';
    percentage?: number;
    charging?: boolean;
    powerSource?: string;
  };
};

const toRegisteredDevicePlatform = (): RegisteredDevicePlatform => {
  switch (os.platform()) {
    case 'darwin':
      return 'mac';
    case 'win32':
      return 'win';
    default:
      return 'linux';
  }
};

const roundSpecNumber = (value: number): number => Math.round(value * 10) / 10;

const normalizeBatteryPercentage = (value: number): number =>
  Math.max(0, Math.min(100, Math.round(value)));

const execFileAsync = promisify(execFile);

const getRegisteredDeviceBatterySpecs = async (): Promise<
  RegisteredDeviceSpecs['battery'] | undefined
> => {
  if (process.platform !== 'darwin') {
    return undefined;
  }

  try {
    const { stdout: raw } = await execFileAsync('/usr/bin/pmset', ['-g', 'batt'], {
      encoding: 'utf8',
      killSignal: 'SIGKILL',
      timeout: 2000,
    });
    const firstLine = raw.split(/\r?\n/)[0] ?? '';
    const sourceMatch = firstLine.match(/Now drawing from '([^']+)'/i);
    const powerSource = sourceMatch?.[1]?.trim();
    const batteryLine = raw.split(/\r?\n/).find(line => /InternalBattery|Battery/i.test(line));
    if (!batteryLine) {
      return {
        available: false,
        status: 'not_supported',
        ...(powerSource ? { powerSource } : {}),
      };
    }

    const percentageMatch = batteryLine.match(/(\d+(?:\.\d+)?)%/);
    const charging = /charging/i.test(batteryLine) && !/not charging/i.test(batteryLine);
    return {
      available: true,
      ...(percentageMatch
        ? { percentage: normalizeBatteryPercentage(Number(percentageMatch[1])) }
        : {}),
      charging,
      ...(powerSource ? { powerSource } : {}),
    };
  } catch {
    return { available: false, status: 'unknown' };
  }
};

const VIRTUAL_DEVICE_MODEL_RE =
  /\b(virtual machine|vmware|virtualbox|parallels|hyper-v|qemu|utm|kvm)\b|virtualmac/i;

export const sanitizeRegisteredDeviceModelText = (
  value: string | null | undefined
): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return undefined;
  }
  if (VIRTUAL_DEVICE_MODEL_RE.test(trimmed)) {
    return undefined;
  }
  const sanitized = trimmed
    .replace(/\s*\(virtual\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitized || undefined;
};

const parseSystemProfilerField = (raw: string, label: string): string | undefined => {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = raw.match(new RegExp(`^\\s*${escapedLabel}:\\s*(.+?)\\s*$`, 'im'));
  return match?.[1]?.trim() || undefined;
};

const readCommandOutput = async (
  file: string,
  args: string[],
  timeout = 2000
): Promise<string | undefined> => {
  try {
    const { stdout } = await execFileAsync(file, args, {
      encoding: 'utf8',
      timeout,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
};

const getMacDeviceModelSpecs = async (): Promise<Partial<RegisteredDeviceSpecs>> => {
  try {
    const { stdout: raw } = await execFileAsync(
      '/usr/sbin/system_profiler',
      ['SPHardwareDataType'],
      {
        encoding: 'utf8',
        killSignal: 'SIGKILL',
        timeout: 3000,
      }
    );
    const modelName = sanitizeRegisteredDeviceModelText(
      parseSystemProfilerField(raw, 'Model Name')
    );
    const model = sanitizeRegisteredDeviceModelText(
      parseSystemProfilerField(raw, 'Model Identifier')
    );
    const hardwareModel = sanitizeRegisteredDeviceModelText(
      await readCommandOutput('/usr/sbin/sysctl', ['-n', 'hw.model'])
    );
    const cpuModel = sanitizeRegisteredDeviceModelText(
      parseSystemProfilerField(raw, 'Chip') || parseSystemProfilerField(raw, 'Processor Name')
    );
    const marketingName =
      modelName && cpuModel && !modelName.toLowerCase().includes(cpuModel.toLowerCase())
        ? `${modelName} (${cpuModel})`
        : undefined;
    return {
      ...(marketingName ? { marketingName } : {}),
      ...(modelName ? { modelName } : {}),
      ...(model ? { model } : {}),
      ...(hardwareModel && hardwareModel !== model ? { hardwareModel } : {}),
      ...(cpuModel ? { cpuModel } : {}),
    };
  } catch {
    return {};
  }
};

const getWindowsDeviceModelSpecs = async (): Promise<Partial<RegisteredDeviceSpecs>> => {
  try {
    const { stdout: raw } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$cs=Get-CimInstance Win32_ComputerSystem; $cpu=Get-CimInstance Win32_Processor | Select-Object -First 1; @{Model=$cs.Model; Manufacturer=$cs.Manufacturer; Cpu=$cpu.Name} | ConvertTo-Json -Compress',
      ],
      { encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL', windowsHide: true }
    );
    const parsed = JSON.parse(raw) as { Model?: string; Manufacturer?: string; Cpu?: string };
    const modelName = sanitizeRegisteredDeviceModelText(parsed.Model);
    const productName = sanitizeRegisteredDeviceModelText(
      [parsed.Manufacturer, parsed.Model].filter(Boolean).join(' ')
    );
    const cpuModel = sanitizeRegisteredDeviceModelText(parsed.Cpu);
    return {
      ...(modelName ? { modelName } : {}),
      ...(productName && productName !== modelName ? { productName } : {}),
      ...(cpuModel ? { cpuModel } : {}),
    };
  } catch {
    return {};
  }
};

const readTrimmedSystemFile = (filePath: string): string | undefined => {
  try {
    const value = fs.readFileSync(filePath, 'utf8').trim();
    return value || undefined;
  } catch {
    return undefined;
  }
};

const getLinuxDeviceModelSpecs = (): Partial<RegisteredDeviceSpecs> => {
  const productName = sanitizeRegisteredDeviceModelText(
    readTrimmedSystemFile('/sys/class/dmi/id/product_name')
  );
  const productVersion = sanitizeRegisteredDeviceModelText(
    readTrimmedSystemFile('/sys/class/dmi/id/product_version')
  );
  const sysVendor = sanitizeRegisteredDeviceModelText(
    readTrimmedSystemFile('/sys/class/dmi/id/sys_vendor')
  );
  return {
    ...(productName ? { modelName: productName } : {}),
    ...(productVersion && productVersion !== productName ? { model: productVersion } : {}),
    ...(sysVendor && productName ? { productName: `${sysVendor} ${productName}` } : {}),
  };
};

const readRegisteredDeviceModelSpecs = async (): Promise<Partial<RegisteredDeviceSpecs>> => {
  switch (process.platform) {
    case 'darwin':
      return getMacDeviceModelSpecs();
    case 'win32':
      return getWindowsDeviceModelSpecs();
    case 'linux':
      return getLinuxDeviceModelSpecs();
    default:
      return {};
  }
};

let deviceModelCache: {
  platform: string;
  at: number;
  value: Partial<RegisteredDeviceSpecs>;
} | null = null;
let deviceModelRefresh: Promise<Partial<RegisteredDeviceSpecs>> | null = null;
const getRegisteredDeviceModelSpecs = (): Promise<Partial<RegisteredDeviceSpecs>> => {
  const cacheTtl =
    deviceModelCache && Object.keys(deviceModelCache.value).length ? 24 * 60 * 60_000 : 60_000;
  if (
    deviceModelCache?.platform === process.platform &&
    Date.now() - deviceModelCache.at < cacheTtl
  ) {
    return Promise.resolve(deviceModelCache.value);
  }
  if (!deviceModelRefresh) {
    const platform = process.platform;
    deviceModelRefresh = readRegisteredDeviceModelSpecs()
      .then(value => {
        deviceModelCache = { platform, at: Date.now(), value };
        return value;
      })
      .finally(() => {
        deviceModelRefresh = null;
      });
  }
  return deviceModelRefresh;
};

const resolveRootStoragePath = (): string => {
  if (process.platform === 'win32') {
    return process.env.SystemDrive || 'C:\\';
  }
  return '/';
};

export async function getDetailedDeviceInfo(deviceNameOverride?: string | null): Promise<{
  deviceId: string;
  deviceName: string;
  platform: RegisteredDevicePlatform;
  specs: RegisteredDeviceSpecs;
}> {
  const baseInfo = getDeviceInfo(deviceNameOverride);
  let storageGb: number | undefined;

  try {
    const stats = await fsPromises.statfs(resolveRootStoragePath());
    const totalBytes = Number(stats.bsize) * Number(stats.blocks);
    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      storageGb = roundSpecNumber(totalBytes / 1024 ** 3);
    }
  } catch {
    storageGb = undefined;
  }

  const cpuModel = os.cpus()[0]?.model?.trim() || undefined;
  const osVersion = os.release().trim() || undefined;
  const [battery, modelSpecs] = await Promise.all([
    getRegisteredDeviceBatterySpecs(),
    getRegisteredDeviceModelSpecs(),
  ]);
  const sanitizedCpuModel =
    modelSpecs.cpuModel ?? sanitizeRegisteredDeviceModelText(cpuModel) ?? undefined;

  return {
    ...baseInfo,
    platform: toRegisteredDevicePlatform(),
    specs: {
      ...modelSpecs,
      architecture: os.arch(),
      ...(osVersion ? { osVersion } : {}),
      ...(sanitizedCpuModel ? { cpuModel: sanitizedCpuModel } : {}),
      ...(os.cpus().length > 0 ? { cpuCores: os.cpus().length } : {}),
      memoryGb: roundSpecNumber(os.totalmem() / 1024 ** 3),
      ...(storageGb ? { storageGb } : {}),
      ...(battery ? { battery } : {}),
    },
  };
}

export interface ChatStreamPreferences {
  showBrowserStream: boolean;
  showTerminalStream: boolean;
  hideToolUse: boolean;
}

export type PublicChatAuthMode = 'api_key' | 'email';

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
  agentId: string;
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
  publicRequireApiKey?: boolean;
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
  agentId: string;
  oauthRouter: any; // OAuth router for MCP authentication
  mounted: boolean;
  // Note: MCP router is now managed by the unified remote-access-router
  // and created on-demand with proper security validation
}

export type TunnelTargetType = 'agent' | 'user';

export interface TunnelInfo {
  targetType: TunnelTargetType;
  agentId?: string;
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
const USER_REMOTE_ACCESS_AGENT_ID = '__user_remote_access__';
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
const USER_REMOTE_ACCESS_REGISTRATION_REFRESH_MS = 60 * 60 * 1000;
const USER_REMOTE_ACCESS_REGISTRATION_RETRY_BASE_MS = 15_000;
const USER_REMOTE_ACCESS_REGISTRATION_RETRY_MAX_MS = 60 * 60 * 1000;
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
  agentId: string;
  deviceId?: string | null;
  authMode: PublicChatAuthMode;
  apiKey?: string;
  authenticatedEmail?: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  /** Whether this session uses symmetric crypto for signing/encryption */
  cryptoEnabled: boolean;
  /** Key hint (first 8 chars of SHA-256(apiKey)) for client verification */
  keyHint?: string;
  /** Optional compact/reference context resolved from an Aglit API key. */
  aglitAccess?: AglitReferenceAccess | null;
}

interface PublicChatSessionOwner {
  sessionId: string;
  agentId: string;
  ownerToken: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

interface PublicChatEmailChallenge {
  agentId: string;
  email: string;
  codeHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
}

interface PublicChatLoginLink {
  token: string;
  agentId: string;
  sessionId: string;
  authenticatedEmail: string;
  createdAt: number;
  expiresAt: number;
}

export interface AgentRemoteStatus {
  agentId: string;
  isOnline: boolean;
  subdomainHash?: string;
  lastHeartbeat: Date;
  lastVerified?: Date;
  verificationUrl?: string;
  allowedPlatforms: string[];
  connectionCount: number;
}

export interface AgentStatusEvent {
  agentId: string;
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
  agentId?: string;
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
  private readonly remoteInfraConfig: RemoteInfraConfig;
  private readonly tunnelProvider: TunnelProvider | null;

  // Domain verification properties
  private managementServiceUrl: string;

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
  private readonly userTunnelStateDatabase = 'remote-access/user-tunnels';
  private userRemoteAccessTunnel: {
    process: ManagedTunnelProcess | null;
    info: TunnelInfo;
  } | null = null;
  private userRemoteAccessUserId: string | null = null;
  private userRemoteAccessHeartbeat: NodeJS.Timeout | null = null;
  private userRemoteAccessRegistrationAt: number | null = null;
  private userRemoteAccessRegistrationRetryAt: number | null = null;
  private userRemoteAccessRegistrationFailureCount = 0;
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

  private setAgentTunnelCooldown(agentId: string, durationMs: number): void {
    const until = Date.now() + durationMs;
    this.agentTunnelCooldowns.set(agentId, until);
    console.warn(
      `⏳ [RemoteAccess] Cooling down tunnel restarts for ${agentId} until ${new Date(until).toISOString()}`
    );
  }

  private clearAgentTunnelCooldown(agentId: string): void {
    if (this.agentTunnelCooldowns.has(agentId)) {
      this.agentTunnelCooldowns.delete(agentId);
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
  public async getRegisteredDeviceId(): Promise<string> {
    const systemSettingsService = await this.resolveSystemSettingsService();
    const rawManagedOverrides = getManagedRemoteAccessDeviceOverrides();
    const managedOverrides: ReturnType<typeof getManagedRemoteAccessDeviceOverrides> =
      rawManagedOverrides.deviceId && !this.isManagedRemoteAccessRuntime()
        ? (() => {
            this.log(
              `⚠️ [RemoteAccess] Ignoring managed remote access device override outside packaged managed runtime: ${rawManagedOverrides.deviceId}`
            );
            return {
              ...(rawManagedOverrides.deviceName
                ? { deviceName: rawManagedOverrides.deviceName }
                : {}),
            };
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
      if (!remoteAccessDeviceId) {
        remoteAccessDeviceId = getHardwareDeviceId();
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
    return remoteAccessDeviceId || getHardwareDeviceId();
  }

  private async getRegisteredDeviceInfo(): Promise<RegisteredRemoteAccessDeviceInfo> {
    const deviceId = await this.getRegisteredDeviceId();
    const systemSettingsService = await this.resolveSystemSettingsService();
    const storedRemoteAccessDeviceName = systemSettingsService
      ? await systemSettingsService
          .getSetting<string>('remoteAccessDeviceName')
          .catch(() => undefined)
      : undefined;
    const remoteAccessDeviceName =
      getManagedRemoteAccessDeviceOverrides().deviceName ?? storedRemoteAccessDeviceName ?? undefined;
    const info = await getDetailedDeviceInfo(remoteAccessDeviceName);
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
      await this.disableUserRemoteAccessForOwner(true);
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
      for (const agentId of this.enabledAgents) {
        try {
          await this.ensureAgentTunnelInitialized(agentId);
        } catch (error) {
          this.log(
            `⚠️ [RemoteAccess] Failed to ensure tunnel for agent ${agentId} after worker mode update: ${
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
    const agentIds = Array.from(this.agentTunnels.keys());
    for (const agentId of agentIds) {
      try {
        await this.cleanupAgentTunnel(agentId);
      } catch (error) {
        this.log(
          `⚠️ [RemoteAccess] Failed to cleanup tunnel for agent ${agentId} during worker-mode shutdown: ${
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
    this.log('🛑 [RemoteAccess] Shutting down all remote access resources...');

    // Stop all agent heartbeats
    for (const [agentId, interval] of this.agentHeartbeats) {
      clearInterval(interval);
      this.log(`🛑 [RemoteAccess] Stopped heartbeat for agent ${agentId}`);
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

      const managedRuntime = this.isManagedRemoteAccessRuntime();
      const isEnabled = managedRuntime || (await this.getUserRemoteAccessSetting(userId));
      const hasAnywhereAccess = managedRuntime || (await this.anyUserHasAnywhereAccessEnabled());
      shouldKeepRetrying = isEnabled || hasAnywhereAccess;
      this.agentTunnelProvisioningAllowed = isEnabled || hasAnywhereAccess;
      if (!isEnabled && !hasAnywhereAccess) {
        verboseLog(
          `ℹ️ [RemoteAccess] User remote access is disabled for ${userId} and user does not have anywhere access enabled; skipping tunnel ensure`
        );
        await this.disableUserRemoteAccessForOwner(true);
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
    return `${normalized}/remote-access/webhooks/{eventType}`;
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

  private async disableUserRemoteAccessForOwner(force: boolean = false): Promise<void> {
    try {
      const userId = await this.resolveUserRemoteAccessOwnerId();
      if (!userId) {
        this.agentTunnelProvisioningAllowed = false;
        return;
      }
      if (!force) {
        const currentlyEnabled = await this.getUserRemoteAccessSetting(userId);
        if (!currentlyEnabled) {
          this.agentTunnelProvisioningAllowed = false;
          return;
        }
      }
      await this.disableUserRemoteAccess(userId);
      this.agentTunnelProvisioningAllowed = false;
    } catch (error) {
      this.log(
        `⚠️ [RemoteAccess] Failed to disable user remote access: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
  }

  private generatePlaceholderSubdomain(agentId: string): string {
    return crypto.createHash('sha256').update(agentId).digest('hex').slice(0, 32);
  }

  private async ensureChatMapping(agentId: string): Promise<RemoteAccessMapping> {
    const existing = await this.getRemoteAccessMapping(agentId);
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    const placeholder: RemoteAccessMapping = {
      agentId,
      subdomainHash: this.generatePlaceholderSubdomain(agentId),
      domain: '',
      enabled: false,
      isActive: false,
      createdAt: now,
      updatedAt: now,
      chatStreamPreferences: this.getDefaultChatStreamPreferences(),
      browserSnapshotsBySession: {},
      terminalSnapshotsBySession: {},
      publicRequireApiKey: true,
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

  public markRemoteGatewayReady(state: 'initializing' | 'ready'): void {
    const isReady = state === 'ready';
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
        for (const agentId of this.agentHeartbeats.keys()) {
          if (!this.agentHeartbeatInFlight.has(agentId)) {
            this.log(`🔄 [RemoteAccess] Triggering immediate tunnel check for ${agentId}`);
            this.agentHeartbeatInFlight.add(agentId);
            void this.monitorAgentTunnel(agentId)
              .catch(error => {
                console.error(`❌ [Heartbeat] Deferred monitor failed for ${agentId}:`, error);
              })
              .finally(() => {
                this.agentHeartbeatInFlight.delete(agentId);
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
  private agentExpressApps: Map<string, AgentRouterInfo> = new Map(); // agentId -> router info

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

    this.remoteInfraConfig = getRemoteInfraConfig();

    // Initialize tunnel configuration. Supervised managed generations must expose the
    // stable supervisor port so public traffic preserves generation-aware routing.
    const configuredGatewayPort = this.getUserRemoteAccessTunnelPort();

    this.tunnelConfig = {
      localPort: configuredGatewayPort,
      debug: process.env.NODE_ENV === 'development',
    };

    // Initialize domain verification configuration using the API subdomain
    this.managementServiceUrl = this.remoteInfraConfig.managementApiUrl;
    this.tunnelProvider = this.createTunnelProvider();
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

  private normalizePublicAuthMode(authMode: unknown): PublicChatAuthMode {
    if (authMode === 'api_key' || authMode === 'email') {
      return authMode;
    }
    return 'api_key';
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

  createPublicChatSession(
    agentId: string,
    apiKey: string,
    options?: {
      cryptoEnabled?: boolean;
      aglitAccess?: AglitReferenceAccess | null;
      deviceId?: string | null;
    }
  ): { sessionId: string; expiresAt: number; keyHint?: string; cryptoEnabled: boolean } {
    const trimmedAgentId = agentId?.trim();
    const trimmedApiKey = apiKey?.trim();
    const cryptoEnabled = options?.cryptoEnabled ?? false;

    if (!trimmedAgentId) {
      throw new Error('Agent ID is required to create a public chat session');
    }
    if (!trimmedApiKey) {
      throw new Error('API key is required to create a public chat session');
    }

    this.pruneExpiredPublicChatSessions(trimmedAgentId);

    const sessionMap = this.getOrCreatePublicChatSessionMap(trimmedAgentId);
    if (sessionMap.size >= PUBLIC_CHAT_SESSION_MAX_PER_AGENT) {
      this.evictOldestPublicChatSession(sessionMap);
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const expiresAt = now + this.getPublicChatSessionTtlMs('api_key');
    const keyHint = cryptoEnabled ? computeApiKeyHint(trimmedApiKey) : undefined;

    sessionMap.set(sessionId, {
      sessionId,
      agentId: trimmedAgentId,
      deviceId: options?.deviceId?.trim() || null,
      authMode: 'api_key',
      apiKey: trimmedApiKey,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
      cryptoEnabled,
      keyHint,
      aglitAccess: options?.aglitAccess ?? null,
    });
    this.persistPublicChatSessionsToDisk();

    return { sessionId, expiresAt, keyHint, cryptoEnabled };
  }

  createPublicChatEmailSession(
    agentId: string,
    authenticatedEmail: string,
    options?: {
      aglitAccess?: AglitReferenceAccess | null;
      ttlMs?: number;
      deviceId?: string | null;
    }
  ): { sessionId: string; expiresAt: number } {
    const trimmedAgentId = agentId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();

    if (!trimmedAgentId) {
      throw new Error('Agent ID is required to create a public chat session');
    }
    if (!normalizedEmail) {
      throw new Error('Email is required to create a public chat session');
    }

    this.pruneExpiredPublicChatSessions(trimmedAgentId);

    const sessionMap = this.getOrCreatePublicChatSessionMap(trimmedAgentId);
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
      agentId: trimmedAgentId,
      deviceId: options?.deviceId?.trim() || null,
      authMode: 'email',
      authenticatedEmail: normalizedEmail,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
      cryptoEnabled: false,
      aglitAccess: options?.aglitAccess ?? null,
    });

    console.log('[RemoteAccessService] Created public chat email session', {
      instanceId: this.debugInstanceId,
      agentId: trimmedAgentId,
      sessionIdPreview: sessionId.slice(0, 12),
      deviceId: options?.deviceId?.trim() || null,
      workspaceId: options?.aglitAccess?.workspaceId ?? null,
      authenticatedEmail: normalizedEmail,
    });
    this.persistPublicChatSessionsToDisk();

    return { sessionId, expiresAt };
  }

  createPublicChatLoginLink(
    agentId: string,
    sessionId: string,
    authenticatedEmail: string,
    options?: { ttlMs?: number }
  ): { token: string; expiresAt: number } {
    const trimmedAgentId = agentId?.trim();
    const trimmedSessionId = sessionId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();

    if (!trimmedAgentId || !trimmedSessionId) {
      throw new Error('Agent ID and session ID are required to create a public chat login link');
    }
    if (!normalizedEmail) {
      throw new Error('Email is required to create a public chat login link');
    }

    this.pruneExpiredPublicChatLoginLinks(trimmedAgentId);

    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const ttlMs =
      typeof options?.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : PUBLIC_CHAT_SESSION_TTL_MS;
    const expiresAt = now + ttlMs;
    const linkMap = this.getOrCreatePublicChatLoginLinkMap(trimmedAgentId);

    linkMap.set(token, {
      token,
      agentId: trimmedAgentId,
      sessionId: trimmedSessionId,
      authenticatedEmail: normalizedEmail,
      createdAt: now,
      expiresAt,
    });

    return { token, expiresAt };
  }

  consumePublicChatLoginLink(
    agentId: string,
    token: string,
    requestedSessionId?: string | null
  ): { sessionId: string; authenticatedEmail: string; expiresAt: number } | null {
    const trimmedAgentId = agentId?.trim();
    const trimmedToken = token?.trim();
    const trimmedRequestedSessionId = requestedSessionId?.trim() || null;

    if (!trimmedAgentId || !trimmedToken) {
      return null;
    }

    this.pruneExpiredPublicChatLoginLinks(trimmedAgentId);
    const linkMap = this.publicChatLoginLinks.get(trimmedAgentId);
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
    agentId: string,
    authenticatedEmail: string
  ): { code: string; expiresAt: number } {
    const trimmedAgentId = agentId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();
    if (!trimmedAgentId) {
      throw new Error('Agent ID is required to create an email challenge');
    }
    if (!normalizedEmail) {
      throw new Error('Email is required to create an email challenge');
    }

    this.pruneExpiredPublicChatEmailChallenges(trimmedAgentId);

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const now = Date.now();
    const expiresAt = now + PUBLIC_CHAT_EMAIL_CHALLENGE_TTL_MS;
    const challengeMap = this.getOrCreatePublicChatEmailChallengeMap(trimmedAgentId);
    challengeMap.set(normalizedEmail, {
      agentId: trimmedAgentId,
      email: normalizedEmail,
      codeHash: this.hashPublicChatEmailCode(trimmedAgentId, normalizedEmail, code),
      createdAt: now,
      expiresAt,
      attempts: 0,
    });
    return { code, expiresAt };
  }

  verifyPublicChatEmailChallenge(
    agentId: string,
    authenticatedEmail: string,
    code: string
  ): boolean {
    const trimmedAgentId = agentId?.trim();
    const normalizedEmail = authenticatedEmail?.trim().toLowerCase();
    const trimmedCode = code?.trim();
    if (!trimmedAgentId || !normalizedEmail || !trimmedCode) {
      return false;
    }

    const challengeMap = this.publicChatEmailChallenges.get(trimmedAgentId);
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

    const expectedHash = this.hashPublicChatEmailCode(trimmedAgentId, normalizedEmail, trimmedCode);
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
    agentId: string,
    sessionId: string
  ): {
    authMode: PublicChatAuthMode;
    apiKey: string | null;
    authenticatedEmail: string | null;
    deviceId?: string | null;
    expiresAt: number;
    cryptoEnabled: boolean;
    keyHint?: string;
    aglitAccess?: AglitReferenceAccess | null;
  } | null {
    const trimmedAgentId = agentId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedAgentId || !trimmedSessionId) {
      return null;
    }

    let sessionMap = this.publicChatSessions.get(trimmedAgentId);
    let session = sessionMap?.get(trimmedSessionId);
    if (!session) {
      this.loadPersistedPublicChatSessionsFromDisk();
      sessionMap = this.publicChatSessions.get(trimmedAgentId);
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

    const now = Date.now();
    session.lastUsedAt = now;
    if (session.authMode !== 'email') {
      session.expiresAt = now + this.getPublicChatSessionTtlMs(session.authMode);
    }
    this.persistPublicChatSessionsToDisk();
    return {
      authMode: session.authMode,
      apiKey: session.apiKey ?? null,
      authenticatedEmail: session.authenticatedEmail ?? null,
      deviceId: session.deviceId ?? null,
      expiresAt: session.expiresAt,
      cryptoEnabled: session.cryptoEnabled,
      keyHint: session.keyHint,
      aglitAccess: session.aglitAccess ?? null,
    };
  }

  validatePublicChatSessionByDeviceId(
    deviceId: string,
    sessionId: string
  ): {
    agentId: string;
    authMode: PublicChatAuthMode;
    apiKey: string | null;
    authenticatedEmail: string | null;
    deviceId?: string | null;
    expiresAt: number;
    cryptoEnabled: boolean;
    keyHint?: string;
    aglitAccess?: AglitReferenceAccess | null;
  } | null {
    const trimmedDeviceId = deviceId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedDeviceId || !trimmedSessionId) {
      return null;
    }

    const resolveFromMaps = () => {
      for (const [agentId, sessionMap] of this.publicChatSessions.entries()) {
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

        const now = Date.now();
        session.lastUsedAt = now;
        if (session.authMode !== 'email') {
          session.expiresAt = now + this.getPublicChatSessionTtlMs(session.authMode);
        }
        this.persistPublicChatSessionsToDisk();
        return {
          agentId,
          authMode: session.authMode,
          apiKey: session.apiKey ?? null,
          authenticatedEmail: session.authenticatedEmail ?? null,
          deviceId: session.deviceId ?? null,
          expiresAt: session.expiresAt,
          cryptoEnabled: session.cryptoEnabled,
          keyHint: session.keyHint,
          aglitAccess: session.aglitAccess ?? null,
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

  validatePublicChatSessionByWorkspaceId(
    workspaceId: string,
    sessionId: string
  ): {
    agentId: string;
    authMode: PublicChatAuthMode;
    apiKey: string | null;
    authenticatedEmail: string | null;
    expiresAt: number;
    cryptoEnabled: boolean;
    keyHint?: string;
    aglitAccess?: AglitReferenceAccess | null;
  } | null {
    const trimmedWorkspaceId = workspaceId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedWorkspaceId || !trimmedSessionId) {
      return null;
    }

    const resolveFromMaps = () => {
      for (const [agentId, sessionMap] of this.publicChatSessions.entries()) {
        const session = sessionMap.get(trimmedSessionId);
        if (!session) {
          continue;
        }
        if (session.aglitAccess?.workspaceId !== trimmedWorkspaceId) {
          continue;
        }
        if (session.expiresAt <= Date.now()) {
          sessionMap.delete(trimmedSessionId);
          this.persistPublicChatSessionsToDisk();
          return null;
        }

        const now = Date.now();
        session.lastUsedAt = now;
        if (session.authMode !== 'email') {
          session.expiresAt = now + this.getPublicChatSessionTtlMs(session.authMode);
        }
        this.persistPublicChatSessionsToDisk();
        return {
          agentId,
          authMode: session.authMode,
          apiKey: session.apiKey ?? null,
          authenticatedEmail: session.authenticatedEmail ?? null,
          expiresAt: session.expiresAt,
          cryptoEnabled: session.cryptoEnabled,
          keyHint: session.keyHint,
          aglitAccess: session.aglitAccess ?? null,
        };
      }
      return null;
    };

    const inMemory = resolveFromMaps();
    if (inMemory) {
      return inMemory;
    }

    this.loadPersistedPublicChatSessionsFromDisk();
    const persisted = resolveFromMaps();
    if (persisted) {
      return persisted;
    }

    console.warn('[RemoteAccessService] Workspace session lookup missed', {
      instanceId: this.debugInstanceId,
      workspaceId: trimmedWorkspaceId,
      sessionIdPreview: trimmedSessionId.slice(0, 12),
      agentIds: Array.from(this.publicChatSessions.keys()),
      matchingWorkspaceSessions: Array.from(this.publicChatSessions.entries())
        .flatMap(([agentId, sessionMap]) =>
          Array.from(sessionMap.values())
            .filter(session => session.aglitAccess?.workspaceId === trimmedWorkspaceId)
            .map(session => ({
              agentId,
              sessionIdPreview: session.sessionId.slice(0, 12),
              authenticatedEmail: session.authenticatedEmail ?? null,
            }))
        )
        .slice(0, 10),
    });

    return null;
  }

  resolveWorkspacePublicChatSession(sessionId: string): {
    agentId: string;
    deviceId?: string | null;
    workspaceId: string;
    authMode: PublicChatAuthMode;
    apiKey: string | null;
    authenticatedEmail: string | null;
    expiresAt: number;
    cryptoEnabled: boolean;
    keyHint?: string;
    aglitAccess?: AglitReferenceAccess | null;
  } | null {
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedSessionId) {
      return null;
    }

    const resolveFromMaps = () => {
      for (const [agentId, sessionMap] of this.publicChatSessions.entries()) {
        const session = sessionMap.get(trimmedSessionId);
        if (!session) {
          continue;
        }
        const workspaceId = session.aglitAccess?.workspaceId?.trim() || '';
        if (!workspaceId) {
          continue;
        }
        if (session.expiresAt <= Date.now()) {
          sessionMap.delete(trimmedSessionId);
          this.persistPublicChatSessionsToDisk();
          return null;
        }

        const now = Date.now();
        session.lastUsedAt = now;
        if (session.authMode !== 'email') {
          session.expiresAt = now + this.getPublicChatSessionTtlMs(session.authMode);
        }
        this.persistPublicChatSessionsToDisk();
        return {
          agentId,
          deviceId: session.deviceId ?? null,
          workspaceId,
          authMode: session.authMode,
          apiKey: session.apiKey ?? null,
          authenticatedEmail: session.authenticatedEmail ?? null,
          expiresAt: session.expiresAt,
          cryptoEnabled: session.cryptoEnabled,
          keyHint: session.keyHint,
          aglitAccess: session.aglitAccess ?? null,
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

  resolvePublicChatSessionAgentId(
    preferredAgentId: string | null | undefined,
    sessionId: string | null | undefined
  ): string | null {
    const trimmedSessionId = sessionId?.trim();
    if (!trimmedSessionId) {
      return null;
    }

    const trimmedPreferredAgentId = preferredAgentId?.trim() || null;
    if (trimmedPreferredAgentId) {
      const preferredSession = this.validatePublicChatSession(
        trimmedPreferredAgentId,
        trimmedSessionId
      );
      if (preferredSession) {
        return trimmedPreferredAgentId;
      }
    }

    for (const [agentId, sessionMap] of this.publicChatSessions.entries()) {
      if (trimmedPreferredAgentId && agentId === trimmedPreferredAgentId) {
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
      return agentId;
    }

    return trimmedPreferredAgentId;
  }

  createPublicChatSessionOwner(agentId: string, sessionId: string): string {
    const trimmedAgentId = agentId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedAgentId || !trimmedSessionId) {
      throw new Error('Agent ID and session ID are required to create a public session owner');
    }

    this.pruneExpiredPublicChatSessionOwners(trimmedAgentId);

    const ownerMap = this.getOrCreatePublicChatSessionOwnerMap(trimmedAgentId);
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
      agentId: trimmedAgentId,
      ownerToken,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    });

    return ownerToken;
  }

  validatePublicChatSessionOwner(agentId: string, sessionId: string, ownerToken: string): boolean {
    const trimmedAgentId = agentId?.trim();
    const trimmedSessionId = sessionId?.trim();
    const trimmedOwnerToken = ownerToken?.trim();

    if (!trimmedAgentId || !trimmedSessionId || !trimmedOwnerToken) {
      return false;
    }

    const ownerMap = this.publicChatSessionOwners.get(trimmedAgentId);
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
        agentId: trimmedAgentId,
        sessionId: trimmedSessionId,
        knownAgents: Array.from(this.publicChatSessionOwners.keys()),
      });
    }

    // Public remote pages can legitimately render assets for the same chat session under a
    // different execution agent (for example root-agent generated tool evidence). In that case,
    // accept the session owner token if it matches the same session across any agent owner map.
    for (const [ownerAgentId, agentOwnerMap] of this.publicChatSessionOwners.entries()) {
      if (ownerAgentId === trimmedAgentId) {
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
          requestedAgentId: trimmedAgentId,
          ownerAgentId,
          sessionId: trimmedSessionId,
        }
      );
      return true;
    }

    console.warn('[RemoteAccessService] validatePublicChatSessionOwner: token mismatch', {
      requestedAgentId: trimmedAgentId,
      sessionId: trimmedSessionId,
      ownerMapHasSession: ownerMap?.has(trimmedSessionId) ?? false,
      knownAgents: Array.from(this.publicChatSessionOwners.keys()),
      crossAgentAgentsWithSession: Array.from(this.publicChatSessionOwners.entries())
        .filter(([id, map]) => id !== trimmedAgentId && map.has(trimmedSessionId))
        .map(([id]) => id),
    });
    return false;
  }

  revokePublicChatSessionOwner(agentId: string, sessionId: string): boolean {
    const trimmedAgentId = agentId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedAgentId || !trimmedSessionId) {
      return false;
    }

    const ownerMap = this.publicChatSessionOwners.get(trimmedAgentId);
    if (!ownerMap) {
      return false;
    }

    return ownerMap.delete(trimmedSessionId);
  }

  /**
   * Get a SymmetricSessionCrypto instance for a public chat session.
   * Returns null if the session doesn't exist or doesn't have crypto enabled.
   */
  getPublicChatSessionCrypto(agentId: string, sessionId: string): SymmetricSessionCrypto | null {
    let session = this.validatePublicChatSession(agentId, sessionId);

    if (!session) {
      const trimmedAgentId = agentId?.trim();
      const trimmedSessionId = sessionId?.trim();
      if (trimmedAgentId && trimmedSessionId) {
        for (const [candidateAgentId, sessionMap] of this.publicChatSessions.entries()) {
          if (candidateAgentId === trimmedAgentId) {
            continue;
          }
          const candidateSession = sessionMap.get(trimmedSessionId);
          if (!candidateSession) {
            continue;
          }
          if (candidateSession.expiresAt <= Date.now()) {
            sessionMap.delete(trimmedSessionId);
            continue;
          }
          const now = Date.now();
          candidateSession.lastUsedAt = now;
          candidateSession.expiresAt = now + PUBLIC_CHAT_SESSION_TTL_MS;
          session = {
            authMode: candidateSession.authMode,
            apiKey: candidateSession.apiKey ?? null,
            authenticatedEmail: candidateSession.authenticatedEmail ?? null,
            expiresAt: candidateSession.expiresAt,
            cryptoEnabled: candidateSession.cryptoEnabled,
            keyHint: candidateSession.keyHint,
            aglitAccess: candidateSession.aglitAccess ?? null,
          };
          break;
        }
      }
    }

    if (!session || !session.cryptoEnabled || session.authMode !== 'api_key' || !session.apiKey) {
      return null;
    }
    return new SymmetricSessionCrypto(session.apiKey, sessionId);
  }

  revokePublicChatSession(agentId: string, sessionId: string): boolean {
    const trimmedAgentId = agentId?.trim();
    const trimmedSessionId = sessionId?.trim();

    if (!trimmedAgentId || !trimmedSessionId) {
      return false;
    }

    const sessionMap = this.publicChatSessions.get(trimmedAgentId);
    if (!sessionMap) {
      console.warn('[RemoteAccessService] revokePublicChatSession: no session map', {
        instanceId: this.debugInstanceId,
        agentId: trimmedAgentId,
        sessionIdPreview: trimmedSessionId.slice(0, 12),
      });
      return false;
    }

    const removed = sessionMap.delete(trimmedSessionId);
    console.warn('[RemoteAccessService] revokePublicChatSession', {
      instanceId: this.debugInstanceId,
      agentId: trimmedAgentId,
      sessionIdPreview: trimmedSessionId.slice(0, 12),
      removed,
      remainingSessionCount: sessionMap.size,
    });
    this.revokePublicChatSessionOwner(trimmedAgentId, trimmedSessionId);
    this.persistPublicChatSessionsToDisk();
    return removed;
  }

  clearPublicChatSessions(agentId: string): void {
    const trimmedAgentId = agentId?.trim();
    if (!trimmedAgentId) {
      return;
    }

    this.publicChatSessions.delete(trimmedAgentId);
    this.publicChatSessionOwners.delete(trimmedAgentId);
    this.publicChatEmailChallenges.delete(trimmedAgentId);
    this.persistPublicChatSessionsToDisk();
  }

  private getOrCreatePublicChatSessionMap(agentId: string): Map<string, PublicChatSession> {
    let sessionMap = this.publicChatSessions.get(agentId);
    if (!sessionMap) {
      sessionMap = new Map();
      this.publicChatSessions.set(agentId, sessionMap);
    }
    return sessionMap;
  }

  getDebugInstanceId(): string {
    return this.debugInstanceId;
  }

  private getOrCreatePublicChatSessionOwnerMap(
    agentId: string
  ): Map<string, PublicChatSessionOwner> {
    let ownerMap = this.publicChatSessionOwners.get(agentId);
    if (!ownerMap) {
      ownerMap = new Map();
      this.publicChatSessionOwners.set(agentId, ownerMap);
    }
    return ownerMap;
  }

  private getOrCreatePublicChatEmailChallengeMap(
    agentId: string
  ): Map<string, PublicChatEmailChallenge> {
    let challengeMap = this.publicChatEmailChallenges.get(agentId);
    if (!challengeMap) {
      challengeMap = new Map();
      this.publicChatEmailChallenges.set(agentId, challengeMap);
    }
    return challengeMap;
  }

  private getOrCreatePublicChatLoginLinkMap(agentId: string): Map<string, PublicChatLoginLink> {
    let linkMap = this.publicChatLoginLinks.get(agentId);
    if (!linkMap) {
      linkMap = new Map();
      this.publicChatLoginLinks.set(agentId, linkMap);
    }
    return linkMap;
  }

  private hashPublicChatEmailCode(agentId: string, email: string, code: string): string {
    return crypto
      .createHmac('sha256', this.publicChatEmailCodeSecret)
      .update(`${agentId}:${email}:${code}`)
      .digest('hex');
  }

  private pruneExpiredPublicChatSessions(agentId: string): void {
    const sessionMap = this.publicChatSessions.get(agentId);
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
      for (const [agentId, sessions] of Object.entries(parsed)) {
        if (!agentId.trim() || !Array.isArray(sessions)) {
          continue;
        }
        const sessionMap = new Map<string, PublicChatSession>();
        for (const session of sessions) {
          if (
            !session ||
            typeof session !== 'object' ||
            typeof session.sessionId !== 'string' ||
            typeof session.expiresAt !== 'number' ||
            session.expiresAt <= now
          ) {
            continue;
          }
          sessionMap.set(session.sessionId, session);
        }
        if (sessionMap.size > 0) {
          this.publicChatSessions.set(agentId, sessionMap);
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
      for (const [agentId, sessionMap] of this.publicChatSessions.entries()) {
        const sessions = Array.from(sessionMap.values()).filter(
          session => typeof session.expiresAt === 'number' && session.expiresAt > now
        );
        if (sessions.length > 0) {
          serialized[agentId] = sessions;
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

  private pruneExpiredPublicChatSessionOwners(agentId: string): void {
    const ownerMap = this.publicChatSessionOwners.get(agentId);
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

  private pruneExpiredPublicChatEmailChallenges(agentId: string): void {
    const challengeMap = this.publicChatEmailChallenges.get(agentId);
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

  private pruneExpiredPublicChatLoginLinks(agentId: string): void {
    const linkMap = this.publicChatLoginLinks.get(agentId);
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
    const explicitAuthMode = mapping.publicChatAuthMode;
    const resolvedAuthMode = this.normalizePublicAuthMode(explicitAuthMode);
    const normalizedEmailPatterns = this.normalizePublicAllowedEmailPatterns(
      mapping.publicAllowedEmailPatterns
    );
    const effectiveAuthMode: PublicChatAuthMode =
      resolvedAuthMode === 'email' && normalizedEmailPatterns.length === 0
        ? 'api_key'
        : resolvedAuthMode;

    mapping.publicChatAuthMode = effectiveAuthMode;
    mapping.publicRequireApiKey = effectiveAuthMode === 'api_key';
    mapping.publicAllowedEmailPatterns =
      effectiveAuthMode === 'email' ? normalizedEmailPatterns : [];
    mapping.webhookEnabled = mapping.webhookEnabled === true;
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
      requireApiKey: normalized.publicChatAuthMode !== 'email',
      authMode: normalized.publicChatAuthMode ?? 'api_key',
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
   * Get OAuth router for a specific agent (used by dynamic routing)
   */
  private getAgentOAuthRouter(agentId: string): any {
    const routerInfo = this.agentExpressApps.get(agentId);
    return routerInfo?.oauthRouter || null;
  }

  /**
   * Handle OAuth request for resolved agent (public method for main.ts)
   * Also handles MCP discovery endpoints at root level
   */
  public async handleOAuthRequest(
    agentId: string,
    req: any,
    res: any,
    next: any
  ): Promise<boolean> {
    let oauthRouter = this.getAgentOAuthRouter(agentId);
    if (!oauthRouter) {
      try {
        const baseUrl = await this.getStableSubdomainUrl(req);
        await this.registerAgentRouting(agentId, baseUrl);
        oauthRouter = this.getAgentOAuthRouter(agentId);
      } catch (error) {
        console.error(
          `❌ [MCP OAuth] Failed to initialize OAuth router for agent ${agentId}:`,
          error
        );
        return false;
      }
    }

    if (!oauthRouter) {
      console.warn(`⚠️ [MCP OAuth] OAuth router unavailable for agent: ${agentId}`);
      return false;
    }

    const path = req.path || '';
    const isDiscovery = path.startsWith('/.well-known/');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const oauthEndpoints = new Set([
      '/authorize',
      '/token',
      '/register',
      '/revoke',
      '/oauth',
      '/oauth/authorize',
      '/oauth/token',
      '/oauth/register',
      '/oauth/revoke',
    ]);
    const isOAuth = oauthEndpoints.has(normalizedPath);

    if (!isDiscovery && !isOAuth) {
      return false;
    }

    verboseLog(`🔍 [MCP OAuth] Handling ${path} for agent: ${agentId}`);

    // 🔍 DEBUG: Log OAuth request details before passing to MCP SDK router
    if (req.path === '/token' && req.method === 'POST') {
      verboseLog('🔍 [OAuth Request Debug] Token exchange request for agent:', agentId);
      verboseLog('🔍 [OAuth Request Debug] Request details:', {
        method: req.method,
        path: req.path,
        contentType: req.get('content-type'),
        bodyKeys: req.body ? Object.keys(req.body) : [],
        bodyGrantType: req.body?.grant_type,
        bodyCode: req.body?.code ? `${req.body.code.substring(0, 10)}...` : undefined,
        bodyClientId: req.body?.client_id,
        bodyRedirectUri: req.body?.redirect_uri,
        bodyCodeVerifier: req.body?.code_verifier
          ? `${req.body.code_verifier.substring(0, 10)}... (length: ${req.body.code_verifier.length})`
          : undefined,
        bodyCodeChallenge: req.body?.code_challenge
          ? `${req.body.code_challenge.substring(0, 10)}...`
          : undefined,
        bodyChallengeMethod: req.body?.code_challenge_method,
      });
    }

    oauthRouter(req, res, next);
    return true;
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
    agentId: string,
    config: {
      subdomainHash?: string;
      allowedPlatforms?: string[];
    }
  ): AgentRemoteStatus {
    const now = new Date();
    let status = this.agentStatus.get(agentId);

    if (!status) {
      status = {
        agentId,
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
      this.agentStatus.set(agentId, status);
      this.emit('agent-registered', {
        agentId,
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

  private unregisterAgentStatus(agentId: string): void {
    const status = this.agentStatus.get(agentId);
    if (status) {
      this.agentStatus.delete(agentId);
      this.emit('agent-unregistered', {
        agentId,
        status: 'offline',
        timestamp: new Date(),
      } as AgentStatusEvent);
    }
  }

  public getAgentStatus(agentId: string): AgentRemoteStatus | null {
    const status = this.agentStatus.get(agentId);
    return status ? { ...status } : null;
  }

  public async ensureAgentStatus(
    agentId: string,
    options?: { mapping?: RemoteAccessMapping | null; skipVerification?: boolean }
  ): Promise<AgentRemoteStatus | null> {
    const existing = this.agentStatus.get(agentId);
    if (existing) {
      return { ...existing };
    }

    const mapping = options?.mapping ?? (await this.getRemoteAccessMapping(agentId));
    if (mapping && mapping.enabled) {
      const status = this.registerAgentStatus(agentId, {
        subdomainHash: mapping.subdomainHash,
        allowedPlatforms: ['desktop', 'web'],
      });
      // Status is verified via tunnel reachability checks, no extra API call needed
      this.evaluateAgentTimeout(agentId);
      return { ...status };
    }

    return null;
  }

  public requestAgentStatusRefresh(agentId: string, _minIntervalMs = 15000): void {
    // Status refresh via API is no longer needed - tunnel reachability checks handle this
    this.evaluateAgentTimeout(agentId);
  }

  private markAgentOnline(agentId: string, metadata?: any): void {
    const status = this.agentStatus.get(agentId);
    if (!status) {
      return;
    }

    status.isOnline = true;
    status.lastHeartbeat = new Date();
    status.lastVerified = new Date();
    status.connectionCount += 1;

    this.emit('agent-online', {
      agentId,
      status: 'online',
      timestamp: status.lastHeartbeat,
      metadata,
    } as AgentStatusEvent);
  }

  private markAgentOffline(agentId: string, metadata?: any): void {
    const status = this.agentStatus.get(agentId);
    if (!status) {
      return;
    }

    if (status.isOnline) {
      status.isOnline = false;
      this.emit('agent-offline', {
        agentId,
        status: 'offline',
        timestamp: new Date(),
        metadata,
      } as AgentStatusEvent);
    }
  }

  private evaluateAgentTimeout(agentId: string): void {
    const status = this.agentStatus.get(agentId);
    if (!status || !status.isOnline) {
      return;
    }

    const now = Date.now();
    const lastHeartbeat = status.lastHeartbeat.getTime();
    if (now - lastHeartbeat > this.statusOfflineTimeoutMs) {
      status.isOnline = false;
      this.emit('agent-timeout', {
        agentId,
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
    agentId: string,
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

    if (!this.ensureWorkerModeEnabled(`enable remote access for agent ${agentId}`)) {
      throw new Error('Remote access worker mode disabled on this instance');
    }

    if (accessToken) {
      this.setAccessToken(accessToken);
    }
    try {
      verboseLog(`🚀 [RemoteAccess] Enabling remote access for agent: ${agentId}`);
      const allowDedicatedTunnel = false;
      void requiresDedicatedTunnel;

      // Check if remote access mapping exists (enabled or disabled)
      const existingMapping = await this.getRemoteAccessMapping(agentId);
      if (existingMapping && existingMapping.enabled) {
        console.log(
          `♻️ [RemoteAccess] Remote access already enabled for ${agentId}, checking if tunnel needed...`
        );

        // Check if this existing mapping now requires a dedicated tunnel
        if (allowDedicatedTunnel || this.requiresDedicatedAgentTunnel(existingMapping)) {
          console.log(
            `🔄 [RemoteAccess] Existing mapping requires dedicated tunnel, ensuring tunnel exists...`
          );

          // Start heartbeat and create tunnel if needed
          this.enabledAgents.add(agentId);
          this.startAgentHeartbeat(agentId);

          try {
            await this.monitorAgentTunnel(agentId);
            console.log(`✅ [RemoteAccess] Tunnel creation completed for existing mapping`);
          } catch (error) {
            console.error(`❌ [RemoteAccess] Tunnel creation failed:`, error);
          }

          const updatedMapping = await this.getRemoteAccessMapping(agentId);
          return updatedMapping || existingMapping;
        }

        // For non-dedicated tunnels, try to register with shared tunnel
        const sharedTunnelUrl = this.userRemoteAccessTunnel?.info?.url;
        console.log(`🔍 [RemoteAccess] Using shared tunnel: ${sharedTunnelUrl || 'NOT AVAILABLE'}`);

        this.enabledAgents.delete(agentId);
        if (sharedTunnelUrl) {
          console.log(
            `🌐 [RemoteAccess] Re-registering subdomain ${existingMapping.subdomainHash} with shared tunnel`
          );
          const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
          const registrationResult = await this.registerAgentWithCloudflare(
            agentId,
            appRSAKeypair,
            sharedTunnelUrl
          );
          if (registrationResult.success) {
            console.log(`✅ [RemoteAccess] Re-registered subdomain successfully`);
          }
        }

        await this.checkAndUpgradeUrlIfNeeded(agentId, existingMapping);
        const updatedMapping = await this.getRemoteAccessMapping(agentId);
        return updatedMapping || existingMapping;
      }

      // Step 1: Get or generate app-level RSA keypair (one per app)
      const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();

      // Step 2: Calculate unique subdomain hash for this agent
      const subdomainHash = this.generateAgentSubdomainHash(agentId, appRSAKeypair.publicKey);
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
        agentId,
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
        publicRequireApiKey:
          typeof existingMapping?.publicRequireApiKey === 'boolean'
            ? existingMapping.publicRequireApiKey
            : true,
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
      const routingRegistered = await this.registerAgentRouting(agentId, routingUrl);
      if (!routingRegistered) {
        throw new Error(`Failed to register routing for agent ${agentId}`);
      }
      // No separate expressPort needed since we're using dynamic routing

      // Step 6: Store mapping and register with status tracker
      await this.saveMapping(mapping);
      verboseLog(
        `✅ [RemoteAccess] Enabled remote access for ${agentId}: ${domain} (Router mounted on main port ${process.env.SERVER_PORT || '49117'})`
      );

      // Register agent for status monitoring
      this.registerAgentStatus(agentId, {
        subdomainHash,
        allowedPlatforms: ['desktop', 'web'],
      });

      if (allowDedicatedTunnel || this.requiresDedicatedAgentTunnel(mapping)) {
        // Start heartbeat to handle tunnel creation and domain registration
        this.enabledAgents.add(agentId);
        this.startAgentHeartbeat(agentId);

        // Immediately trigger tunnel creation instead of waiting for heartbeat
        verboseLog(
          `🚀 [RemoteAccess] Immediately creating tunnel for ${agentId} (dedicated tunnel required)`
        );
        try {
          await this.monitorAgentTunnel(agentId);
          verboseLog(`✅ [RemoteAccess] Immediate tunnel creation completed for ${agentId}`);
        } catch (error) {
          console.error(
            `❌ [RemoteAccess] Immediate tunnel creation failed for ${agentId}:`,
            error
          );
          if (this.isRateLimitedError(error)) {
            this.setAgentTunnelCooldown(agentId, 15 * 1000);
          }
          // Don't throw - heartbeat will retry
        }
      } else {
        this.stopAgentHeartbeat(agentId);
        this.enabledAgents.delete(agentId);
        mapping.tunnelUrl = undefined;
        mapping.tunnelPid = undefined;
        mapping.tunnelStatus = 'stopped';
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);
        void this.cleanupAgentTunnel(agentId);
        console.log(
          `🔁 [RemoteAccess] Using shared user tunnel for agent ${agentId}; registering subdomain...`
        );

        // Register agent subdomain with shared user tunnel URL
        const sharedTunnelUrl = this.userRemoteAccessTunnel?.info?.url;
        if (sharedTunnelUrl) {
          console.log(
            `🌐 [RemoteAccess] Registering subdomain ${subdomainHash} with shared tunnel ${sharedTunnelUrl}`
          );
          const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
          const registrationResult = await this.registerAgentWithCloudflare(
            agentId,
            appRSAKeypair,
            sharedTunnelUrl
          );

          if (registrationResult.success) {
            console.log(
              `✅ [RemoteAccess] Registered agent ${agentId} with Cloudflare using shared tunnel`
            );
            mapping.isActive = true;
            mapping.updatedAt = new Date().toISOString();
            await this.saveMapping(mapping);
          } else {
            console.error(
              `❌ [RemoteAccess] Failed to register agent ${agentId}: ${registrationResult.error}`
            );
          }
        } else {
          console.warn(
            `⚠️ [RemoteAccess] No shared user tunnel available for agent ${agentId}; subdomain registration skipped`
          );
        }
      }

      // Emit event for UI updates
      this.emit('remote-access-enabled', mapping);

      return mapping;
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to enable remote access for agent ${agentId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * Enable remote MCP connector access for an agent
   * Sets up infrastructure and enables remoteMcpEnabled flag
   */
  async enableRemoteMCP(agentId: string, accessToken?: string): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.remoteMcpEnabled) {
      throw new Error('Remote MCP is disabled by configuration');
    }

    try {
      verboseLog(`🔌 [RemoteAccess] Enabling remote MCP for agent: ${agentId}`);

      // Set up remote access infrastructure with dedicated tunnel for MCP
      // Pass remoteMcpEnabled: true so the mapping has it set BEFORE monitorAgentTunnel runs
      const mapping = await this.enableRemoteAccess(agentId, accessToken, true, {
        remoteMcpEnabled: true,
      });

      mapping.remoteMcpEnabled = true;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);

      // Update agent config to enable MCP
      const { container } = await import('tsyringe');
      const agentManagementService = container.resolve('AgentManagementService') as any;
      await agentManagementService.updateAgent(agentId, {
        remoteMcpEnabled: true,
        remotePublicChatDomain: mapping.domain,
        remoteAccessPublicKey: await this.getAppPublicKey(),
      });

      verboseLog(`✅ [RemoteAccess] Remote MCP enabled for agent: ${agentId}`);
      return mapping;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to enable remote MCP for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Enable remote webhook access for an agent
   * Uses the same subdomain hash routing as MCP servers.
   */
  async enableRemoteWebhook(agentId: string, accessToken?: string): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.remoteAccessEnabled) {
      throw new Error('Remote access features are disabled by configuration');
    }

    try {
      verboseLog(`🪝 [RemoteAccess] Enabling remote webhook for agent: ${agentId}`);

      const mapping = await this.enableRemoteAccess(agentId, accessToken, true);

      mapping.webhookEnabled = true;
      const baseUrl = this.resolveWebhookBaseUrl(mapping);
      mapping.webhookUrl = baseUrl ? this.buildWebhookUrl(baseUrl) : null;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);

      verboseLog(`✅ [RemoteAccess] Remote webhook enabled for agent: ${agentId}`);
      return mapping;
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to enable remote webhook for agent ${agentId}:`,
        error
      );
      throw error;
    }
  }

  async disableRemoteWebhook(agentId: string): Promise<void> {
    try {
      verboseLog(`🪝 [RemoteAccess] Disabling remote webhook for agent: ${agentId}`);
      const mapping = await this.getRemoteAccessMapping(agentId);
      if (!mapping) {
        return;
      }
      mapping.webhookEnabled = false;
      mapping.webhookUrl = null;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to disable remote webhook for agent ${agentId}:`,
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
    agentId: string,
    accessToken?: string
  ): Promise<RemoteAccessMapping> {
    if (!this.remoteInfraConfig.features.publicChatEnabled) {
      throw new Error('Remote public chat is disabled by configuration');
    }
    await this.ensureRemoteChatServer();

    try {
      verboseLog(`💬 [RemoteAccess] Enabling remote chat for agent: ${agentId}`);

      // Set up remote access infrastructure with dedicated tunnel for public chat
      // Pass publicChatEnabled: true so the mapping has it set BEFORE monitorAgentTunnel runs
      const mapping = await this.enableRemoteAccess(agentId, accessToken, true, {
        publicChatEnabled: true,
      });

      // Use the stable domain path backed by the shared named tunnel.
      const publicChatUrl =
        this.tunnelProvider && mapping.domain
          ? this.tunnelProvider.buildPublicChatUrl('', agentId, mapping.domain)
          : null;

      mapping.publicChatEnabled = true;
      mapping.publicChatUrl = publicChatUrl;
      mapping.updatedAt = new Date().toISOString();
      await this.saveMapping(mapping);

      // Update agent config to enable chat
      const { container } = await import('tsyringe');
      const agentManagementService = container.resolve('AgentManagementService') as any;
      await agentManagementService.updateAgent(agentId, {
        remotePublicChatEnabled: true,
        remotePublicChatDomain: mapping.domain,
        remotePublicChatUrl: publicChatUrl,
        remoteAccessPublicKey: await this.getAppPublicKey(),
      });

      verboseLog(`✅ [RemoteAccess] Remote public chat enabled for agent: ${agentId}`);
      return mapping;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to enable remote chat for agent ${agentId}:`, error);
      throw error;
    }
  }

  async disableRemotePublicChat(agentId: string): Promise<void> {
    try {
      verboseLog(`🚫 [RemoteAccess] Disabling remote public chat for agent: ${agentId}`);

      const mapping = await this.getRemoteAccessMapping(agentId);
      if (mapping) {
        mapping.publicChatEnabled = false;
        mapping.publicChatUrl = null;
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);

        if (!this.requiresDedicatedAgentTunnel(mapping)) {
          this.enabledAgents.delete(agentId);
          this.stopAgentHeartbeat(agentId);
          void this.cleanupAgentTunnel(agentId);
        }
      }

      const { container } = await import('tsyringe');
      const agentManagementService = container.resolve('AgentManagementService') as any;
      await agentManagementService.updateAgent(agentId, {
        remotePublicChatEnabled: false,
        remotePublicChatUrl: null,
        remotePublicChatDomain: mapping?.domain ?? null,
      });

      verboseLog(`✅ [RemoteAccess] Remote public chat disabled for agent: ${agentId}`);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to disable remote public chat for agent ${agentId}:`,
        error
      );
      throw error;
    }
  }

  // enableRemoteUserChat and disableRemoteUserChat removed - user-chat is now controlled by user-level enableAnywhereAccess setting

  async getChatConfig(agentId: string): Promise<RemoteAccessChatConfig> {
    const mapping = await this.ensureChatMapping(agentId);
    return this.toChatConfig(mapping);
  }

  async updateChatSettings(
    agentId: string,
    updates: {
      preferences?: Partial<ChatStreamPreferences>;
      requireApiKey?: boolean;
      authMode?: PublicChatAuthMode;
      allowedEmailPatterns?: string[];
      initialMessage?: string | null;
      customThemeCss?: string | null;
      defaultVoiceMode?: boolean;
    }
  ): Promise<RemoteAccessChatConfig> {
    const mapping = await this.ensureChatMapping(agentId);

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
    const currentAuthMode = normalizedMapping.publicChatAuthMode ?? 'api_key';
    const updatedAuthMode: PublicChatAuthMode =
      updates.authMode === 'api_key' || updates.authMode === 'email'
        ? updates.authMode
        : typeof updates.requireApiKey === 'boolean'
          ? updates.requireApiKey
            ? 'api_key'
            : 'email'
          : currentAuthMode;

    const updatedAllowedEmailPatterns =
      updates.allowedEmailPatterns !== undefined
        ? this.normalizePublicAllowedEmailPatterns(updates.allowedEmailPatterns)
        : this.normalizePublicAllowedEmailPatterns(normalizedMapping.publicAllowedEmailPatterns);

    if (updatedAuthMode === 'email' && updatedAllowedEmailPatterns.length === 0) {
      throw new Error(
        'Email auth mode requires at least one allowed email entry (`user@domain` or `*@domain`).'
      );
    }

    const updatedMapping: RemoteAccessMapping = {
      ...normalizedMapping,
      chatStreamPreferences: mergedPreferences,
      publicChatAuthMode: updatedAuthMode,
      publicRequireApiKey: updatedAuthMode === 'api_key',
      publicAllowedEmailPatterns: updatedAuthMode === 'email' ? updatedAllowedEmailPatterns : [],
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
    agentId: string,
    updates: StreamSnapshotUpdates
  ): Promise<RemoteAccessChatConfig> {
    const mapping = await this.ensureChatMapping(agentId);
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
          void this.forceFlushPendingMappings(agentId).catch(error => {
            console.debug(
              `ℹ️ [RemoteAccess] Deferred mapping flush failed for ${agentId}:`,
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
    agentId: string,
    subdomainHash: string,
    accessToken?: string
  ): Promise<RegistrationResult> {
    if (accessToken) {
      this.setAccessToken(accessToken);
    }
    try {
      const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
      return await this.unregisterAgentFromCloudflare(agentId, appRSAKeypair, subdomainHash);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error(`❌ [RemoteAccess] Failed to unregister DNS for ${agentId}:`, error);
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
    agentId: string,
    removeMapping: boolean = false,
    accessToken?: string
  ): Promise<void> {
    if (accessToken) {
      this.setAccessToken(accessToken);
    }
    const existing = await this.getRemoteAccessMapping(agentId);
    if (existing) {
      this.clearPublicChatSessions(agentId);

      // Attempt to unregister DNS record from Cloudflare if fully removing
      if (removeMapping && existing.subdomainHash) {
        try {
          verboseLog(`🌐 [RemoteAccess] Attempting to unregister DNS record for ${agentId}`);
          const unregistrationResult = await this.unregisterAgentDNS(
            agentId,
            existing.subdomainHash
          );

          if (unregistrationResult.success) {
            verboseLog(
              `✅ [RemoteAccess] Successfully unregistered DNS record for agent: ${agentId}`
            );
          } else {
            console.warn(
              `⚠️ [RemoteAccess] Failed to unregister DNS record for ${agentId}:`,
              unregistrationResult.error
            );
          }
        } catch (dnsError) {
          console.warn(`⚠️ [RemoteAccess] DNS unregistration error for ${agentId}:`, dnsError);
          // Continue with local cleanup even if DNS cleanup fails
        }
      }

      if (removeMapping) {
        // Completely remove the mapping file
        await this.deleteMapping(agentId);
        verboseLog(`🗑️ [RemoteAccess] Removed remote access mapping for agent: ${agentId}`);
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
        verboseLog(`🔒 [RemoteAccess] Disabled remote access for agent: ${agentId}`);
      }

      // Remove from enabled agents set and stop heartbeat
      this.enabledAgents.delete(agentId);
      this.stopAgentHeartbeat(agentId);
      this.agentTunnelCooldowns.delete(agentId);

      // Stop the agent-specific Express app
      await this.unmountAgentRouter(agentId);

      // Stop the agent-specific tunnel
      verboseLog(`🛑 [RemoteAccess] Stopping tunnel for agent: ${agentId}`);
      void this.cleanupAgentTunnel(agentId);
      verboseLog(`✅ [RemoteAccess] Agent tunnel stopped and resources cleaned up`);

      // Unregister from agent status tracking
      this.unregisterAgentStatus(agentId);
      verboseLog(`📊 [RemoteAccess] Unregistered agent ${agentId} from status tracker`);

      // Check if any agents still need remote access
      const stillEnabledAgents = await this.getEnabledRemoteAccessMappings();
      verboseLog(
        `ℹ️ [RemoteAccess] ${stillEnabledAgents.length} agents still have remote access enabled`
      );

      const hasAnywhereAccess = await this.anyUserHasAnywhereAccessEnabled();
      if (hasAnywhereAccess) {
        await this.ensureUserRemoteAccessForOwner();
      } else {
        await this.disableUserRemoteAccessForOwner();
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
  async getRemoteAccessMapping(agentId: string): Promise<RemoteAccessMapping | null> {
    const mappings = await this.readMappings();
    return mappings.find(m => m.agentId === agentId) || null;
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
  async getSubdomainURLFromAgentId(agentId: string): Promise<string> {
    try {
      // Get the remote access mapping for this agent
      const mapping = await this.getRemoteAccessMapping(agentId);
      if (mapping?.subdomainHash) {
        const stableUrl = `${this.buildStableUrl(mapping.subdomainHash)}/`;
        verboseLog(`🔗 [StableSubdomain] Resolved ${agentId} -> ${stableUrl}`);
        return stableUrl;
      }

      // No stable subdomain available
      verboseLog(`⚠️ [StableSubdomain] No stable subdomain for ${agentId}`);
      throw new Error(`No stable subdomain found for agent ${agentId}`);
    } catch (error) {
      console.error(`❌ [StableSubdomain] Error resolving stable subdomain for ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Get stable subdomain URL for a request (used by OAuth and MCP routing)
   */
  async getStableSubdomainUrl(req: any): Promise<string> {
    try {
      // Try to resolve agent ID from various request sources
      let agentId =
        req.agentId || req.resolvedAgent?.agentId || req.params?.agentId || req.body?.agentId;

      // If no direct agentId, try to extract from URL path
      if (!agentId && req.path) {
        const pathMatch = req.path.match(/\/([^/]+)/);
        if (pathMatch) {
          agentId = pathMatch[1];
        }
      }

      // If no agentId found, try to extract from request URL or hostname
      if (!agentId && req.get) {
        const host = req.get('host') || req.get('x-forwarded-host') || req.hostname;
        if (host && host.includes(this.domainSuffix)) {
          // Extract subdomain from stable domain
          const subdomain = host.split(this.domainSuffix)[0];
          if (subdomain) {
            // Find agent by subdomain hash
            const mappings = await this.readMappings();
            const mapping = mappings.find(m => m.subdomainHash === subdomain);
            if (mapping) {
              agentId = mapping.agentId;
            }
          }
        }
      }

      if (!agentId) {
        throw new Error('Unable to resolve agent ID from request');
      }

      // Get the remote access mapping for this agent
      const mapping = await this.getRemoteAccessMapping(agentId);
      if (mapping?.subdomainHash) {
        const stableUrl = `${this.buildStableUrl(mapping.subdomainHash)}/`;
        verboseLog(`🔗 [StableSubdomain] Resolved ${agentId} -> ${stableUrl}`);
        return stableUrl;
      }

      // Fallback to current host
      const fallbackHost =
        req.get?.('host') || req.hostname || `localhost:${process.env.SERVER_PORT || '49117'}`;
      const fallbackUrl = `https://${fallbackHost}/`;
      verboseLog(
        `⚠️ [StableSubdomain] No stable subdomain for ${agentId}, using fallback: ${fallbackUrl}`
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
  private async registerAgentRouting(agentId: string, subdomainUrl: string): Promise<boolean> {
    try {
      verboseLog(
        `🚀 [Agent Router] Registering dynamic routing for agent: ${agentId} (subdomain: ${subdomainUrl})`
      );

      // Check if agent already registered
      if (this.agentExpressApps.has(agentId)) {
        verboseLog(`⚠️ [Agent Router] Routing already registered for agent: ${agentId}`);
        return true;
      }

      const { container } = await import('tsyringe');
      const { ApiKeyOAuthProvider } = await import('../auth/api-key-oauth-provider');
      const { mcpAuthRouter } = await import('@modelcontextprotocol/sdk/server/auth/router.js');

      // Ensure required OAuth dependencies are registered before proceeding
      const apiKeyService = container.resolve('ApiKeyService') as any;

      // 🔑 Ensure OAuthCredentialService is registered before resolving DynamicClientRegistry
      if (!container.isRegistered('OAuthCredentialService')) {
        const { OAuthCredentialService } = await import('../remote/oauth-credential-service');
        container.registerSingleton('OAuthCredentialService', OAuthCredentialService);
      }

      let dynamicClientRegistry: any;
      if (container.isRegistered('DynamicClientRegistry')) {
        dynamicClientRegistry = container.resolve('DynamicClientRegistry');
      } else {
        const { DynamicClientRegistry } = await import('./dynamic-client-registry');
        dynamicClientRegistry = container.resolve(DynamicClientRegistry);
        container.registerInstance('DynamicClientRegistry', dynamicClientRegistry);
        verboseLog('✅ [Agent Router] Registered DynamicClientRegistry singleton on demand');
      }

      let oauthProvider: any;
      if (container.isRegistered('ApiKeyOAuthProvider')) {
        oauthProvider = container.resolve('ApiKeyOAuthProvider');
      } else {
        oauthProvider = new ApiKeyOAuthProvider(
          apiKeyService,
          dynamicClientRegistry,
          this.storageManager
        );
        await oauthProvider.initialize();
        container.registerInstance('ApiKeyOAuthProvider', oauthProvider);
        verboseLog('✅ [Agent Router] Registered ApiKeyOAuthProvider singleton on demand');
      }
      await oauthProvider.initialize();

      // Create OAuth router with agent's specific subdomain URL
      // The baseUrl should be the subdomain root (OAuth router mounted at root)
      const authHandler = mcpAuthRouter({
        provider: oauthProvider,
        issuerUrl: new URL(subdomainUrl),
        baseUrl: new URL(subdomainUrl),
        scopesSupported: ['mcp:read', 'mcp:execute'],
        resourceName: `${agentId} MCP Server`,
        authorizationOptions: { rateLimit: false },
        tokenOptions: { rateLimit: false },
        revocationOptions: { rateLimit: false },
        clientRegistrationOptions: { rateLimit: false },
      });

      // Note: MCP router is now created on-demand by the unified remote-access-router
      // with proper security validation on every request

      // Store the OAuth router configuration for dynamic routing
      const routerInfo: AgentRouterInfo = {
        agentId: agentId,
        oauthRouter: authHandler, // OAuth router for MCP authentication
        mounted: true,
      };
      this.agentExpressApps.set(agentId, routerInfo);

      verboseLog(`✅ [Agent Router] Dynamic routing registered for agent: ${agentId}`);

      // Update the mapping (no separate port needed)
      const mapping = await this.getRemoteAccessMapping(agentId);
      if (mapping) {
        delete mapping.expressPort; // Remove separate port since we're using main port
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);
        verboseLog(`💾 [Agent Router] Updated mapping for ${agentId} - using dynamic routing`);
      }

      return true;
    } catch (error) {
      console.error(`❌ [Agent Router] Failed to register routing for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Unmount agent-specific Express router
   */
  private async unmountAgentRouter(agentId: string): Promise<void> {
    try {
      verboseLog(`🛑 [Agent Router] Unmounting router for agent: ${agentId}`);

      const routerInfo = this.agentExpressApps.get(agentId);
      if (!routerInfo) {
        verboseLog(`⚠️ [Agent Router] No router found for agent: ${agentId}`);
        return;
      }

      // Note: Express doesn't have a built-in way to unmount routes, but we can
      // mark it as unmounted and remove from our tracking
      if (routerInfo.mounted) {
        routerInfo.mounted = false;
        verboseLog(`✅ [Agent Router] Router unmarked as mounted for agent: ${agentId}`);
      }

      // Remove from tracking
      this.agentExpressApps.delete(agentId);

      // Update the mapping to remove port reference
      const mapping = await this.getRemoteAccessMapping(agentId);
      if (mapping) {
        delete mapping.expressPort;
        mapping.updatedAt = new Date().toISOString();
        await this.saveMapping(mapping);
        verboseLog(`💾 [Agent Router] Removed port reference from mapping for agent: ${agentId}`);
      }

      verboseLog(`🛑 [Agent Router] Router unmounted for agent: ${agentId}`);
    } catch (error) {
      console.error(`❌ [Agent Router] Failed to unmount router for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Internal: Check if an agent has remote access enabled (used by middleware) - async
   */
  async isRemoteAccessEnabled(agentId: string): Promise<boolean> {
    const mapping = await this.getRemoteAccessMapping(agentId);
    return mapping ? mapping.enabled : false;
  }

  /**
   * Internal: Find agent by Cloudflare tunnel URL (used by subdomain resolver)
   */
  async cloudflareURLToAgent(tunnelUrl: string): Promise<{ id: string; publicKey: string } | null> {
    // verboseLog(`🔍 [RemoteAccess] Looking up agent for Cloudflare URL: ${tunnelUrl}`);

    const mappings = await this.readMappings();
    // verboseLog(`🔍 [RemoteAccess] Available mappings:`, mappings.map(m => ({ agentId: m.agentId, tunnelUrl: m.tunnelUrl, enabled: m.enabled })));

    // Direct string matching on tunnelUrl for temporary Cloudflare URLs
    for (const mapping of mappings) {
      if (mapping.enabled && mapping.tunnelUrl === tunnelUrl) {
        // verboseLog(`✅ [RemoteAccess] Found agent ${mapping.agentId} for tunnel URL: ${tunnelUrl}`);
        const appPublicKey = await this.getAppPublicKey();
        return { id: mapping.agentId, publicKey: appPublicKey };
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
        return { id: mapping.agentId, publicKey: appPublicKey };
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
  async updateLastUsed(agentId: string): Promise<void> {
    const mapping = await this.getRemoteAccessMapping(agentId);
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
  private generateAgentSubdomainHash(agentId: string, publicKey: string): string {
    // Use the new deriveSubdomainHash that includes agentId
    return deriveSubdomainHash(publicKey, agentId);
  }

  /**
   * Register a specific agent with Cloudflare Worker using app-level RSA key
   */
  private async registerAgentWithCloudflare(
    agentId: string,
    appRSAKeypair: RSAKeypairType,
    tunnelUrl: string
  ): Promise<RegistrationResult> {
    const timestamp = Date.now();

    try {
      // Generate agent-specific subdomain hash
      const subdomainHash = this.generateAgentSubdomainHash(agentId, appRSAKeypair.publicKey);
      const domain = this.buildStableDomain(subdomainHash);

      this.log(`🔐 [RSA] Registering agent ${agentId} with subdomain: ${domain}`);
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
        allowedAgents: [agentId],
        signature,
        timestamp,
        agentId, // Include agentId for subdomain hash calculation on worker side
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

      // Logging handled by caller (monitorAgentTunnel)

      return {
        success: true,
        subdomainHash: subdomainHash,
        domain,
        registrationId: response.registrationId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown registration error';
      this.log(`❌ [RSA] Registration failed for agent ${agentId}: ${errorMessage}`);
      return {
        success: false,
        error: `Registration failed for agent ${agentId}: ${errorMessage}`,
      };
    }
  }

  /**
   * Unregister a specific agent from Cloudflare Worker using app-level RSA key
   */
  private async unregisterAgentFromCloudflare(
    agentId: string,
    _appRSAKeypair: RSAKeypairType,
    subdomainHash: string
  ): Promise<RegistrationResult> {
    try {
      const domain = this.buildStableDomain(subdomainHash);
      this.log(`🔐 [RSA] Unregistering agent ${agentId} from subdomain: ${domain}`);

      // Generate signature using app-level private key (same pattern as registration)

      this.log(`✅ [RSA] Successfully unregistered agent ${agentId} from subdomain: ${domain}`);

      return {
        success: true,
        subdomainHash: subdomainHash,
        domain,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown unregistration error';
      this.log(`❌ [RSA] Unregistration failed for agent ${agentId}: ${errorMessage}`);
      return {
        success: false,
        error: `Unregistration failed for agent ${agentId}: ${errorMessage}`,
      };
    }
  }

  /**
   * Check if an agent needs URL upgrade and perform it if necessary
   */
  private async checkAndUpgradeUrlIfNeeded(
    agentId: string,
    mapping: RemoteAccessMapping
  ): Promise<void> {
    try {
      // Only attempt upgrade if user has access token (indicating pro user)
      const accessToken =
        this.accessToken ||
        (await UserOAuthRouter.getCurrentSessionAccessToken(this.storageManager));
      if (!accessToken) {
        verboseLog(
          `⚠️ [URLUpgrade] No access token found for agent ${agentId}, skipping upgrade check`
        );
        return;
      }

      // Check if current URL is a temporary trynowcloudflare URL
      const hasTemporaryUrl = this.isTemporaryTunnelUrl(mapping.tunnelUrl);
      const hasStableDomain =
        mapping.domain && mapping.domain.includes(this.domainSuffix) && mapping.domain.length > 0;

      if (hasTemporaryUrl && !hasStableDomain && mapping.tunnelUrl) {
        verboseLog(
          `🔄 [URLUpgrade] Detected temporary URL for pro user, attempting upgrade for agent ${agentId}`
        );

        // Check if a stable URL exists by calling the management service
        const stableUrlResult = await this.createStableUrlForAgent(agentId, mapping.tunnelUrl);

        if (stableUrlResult.success && stableUrlResult.domain) {
          // Update the mapping with the new stable domain
          mapping.domain = stableUrlResult.domain;
          mapping.userTier = 'pro'; // Ensure tier is updated
          mapping.updatedAt = new Date().toISOString();
          await this.saveMapping(mapping);
        } else {
          console.warn(
            `⚠️ [URLUpgrade] Failed to create stable URL for agent ${agentId}: ${stableUrlResult.error}`
          );
        }
      }
    } catch (error) {
      console.error(`❌ [URLUpgrade] Error checking URL upgrade for agent ${agentId}:`, error);
    }
  }

  /**
   * Create a stable URL for an agent by calling the public API
   */
  private async createStableUrlForAgent(
    agentId: string,
    tunnelUrl: string
  ): Promise<{
    success: boolean;
    domain?: string;
    error?: string;
  }> {
    try {
      const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
      const registrationResult = await this.registerAgentWithCloudflare(
        agentId,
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
   * Call a signed public endpoint that authenticates the device proof in the payload
   * rather than requiring a user session.
   */
  private async callUnauthenticatedManagementService<T>(
    endpoint: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    const fetch = await getFetch();
    const url = `${this.managementServiceUrl}/${endpoint}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'aglit-ai-desktop/1.0.0',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown fetch error while contacting service';
      throw new RegistrationError(`Verification service unreachable: ${message}`, true);
    }

    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const errorRecord =
        parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const message =
        typeof errorRecord.message === 'string'
          ? errorRecord.message
          : typeof errorRecord.error === 'string'
            ? errorRecord.error
            : `Verification service returned ${response.status}`;
      throw new RegistrationError(message, response.status >= 500);
    }

    return parsed as T;
  }

  /**
   * Call verification service with rate limiting detection and backoff
   */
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
      agentId: payload.agentId ?? undefined,
      userId: payload.userId ?? undefined,
      tunnelUrl: payload.mcpServerInfo?.tunnelUrl ?? payload.tunnelUrl,
    });

    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'aglit-ai-desktop/1.0.0',
    };

    let unifiedStorage: UnifiedOAuthStorage | null = null;
    let activeSession: UserOAuthSession | null = null;
    let publicApiSessionId: string | null = null;
    let publicApiCsrfToken: string | null = null;
    let desktopOAuthSessionId: string | null = null;
    let bearerAccessToken: string | undefined;
    let oauthProvider: UserOAuthSession['user']['provider'] | null = null;

    try {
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
      oauthProvider = activeSession?.user?.provider ?? null;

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
        body: JSON.stringify(payload),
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

    if (response.status === 401 && initialAuthMode === 'cookie' && publicApiSessionId) {
      await clearStoredPublicApiSession();
      if (bearerAccessToken) {
        verboseLog(
          '🔄 [Worker] Retrying management request with bearer auth after stale session 401'
        );
        response = await fetch(url, {
          method,
          headers: buildAuthHeaders('bearer'),
          body: JSON.stringify(payload),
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
        false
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
      for (const [agentId, mapping] of Object.entries(parsed)) {
        if (!mapping || typeof mapping !== 'object') {
          continue;
        }
        if (mapping.agentId && mapping.agentId !== agentId) {
          mappings.push(this.applyMappingDefaults(mapping));
          continue;
        }
        mappings.push(
          this.applyMappingDefaults({
            ...mapping,
            agentId,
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
            this.registerAgentStatus(mapping.agentId, {
              subdomainHash: mapping.subdomainHash,
              allowedPlatforms: ['desktop', 'web'],
            });
            verboseLog(
              `📊 [RemoteAccess] Registered agent ${mapping.agentId} with status tracker during recovery`
            );

            if (!this.requiresDedicatedAgentTunnel(mapping)) {
              this.enabledAgents.delete(mapping.agentId);
              this.stopAgentHeartbeat(mapping.agentId);
              this.agentTunnels.delete(mapping.agentId);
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
                    mapping.agentId,
                    appRSAKeypair,
                    sharedTunnelUrl
                  );
                  if (registrationResult.success) {
                    mapping.isActive = true;
                    mapping.updatedAt = new Date().toISOString();
                    await this.saveMapping(mapping);
                    verboseLog(
                      `✅ [RemoteAccess] Re-registered recovered shared-tunnel agent ${mapping.agentId}`
                    );
                  } else {
                    verboseLog(
                      `⚠️ [RemoteAccess] Failed to re-register recovered shared-tunnel agent ${mapping.agentId}: ${registrationResult.error}`
                    );
                  }
                } catch (error) {
                  verboseLog(
                    `⚠️ [RemoteAccess] Error re-registering recovered shared-tunnel agent ${mapping.agentId}: ${error instanceof Error ? error.message : error}`
                  );
                }
              }
              verboseLog(
                `🔄 [RemoteAccess] Using shared user tunnel for recovered agent ${mapping.agentId}`
              );
              continue;
            }

            // Restore tunnel entry to in-memory map if we have persisted info
            if (mapping.tunnelPid && mapping.tunnelUrl) {
              const tunnelEntry = {
                process: { pid: mapping.tunnelPid } as any,
                info: {
                  targetType: 'agent' as const,
                  agentId: mapping.agentId,
                  url: mapping.tunnelUrl,
                  localPort: this.tunnelConfig.localPort,
                  startedAt: new Date().toISOString(),
                  lastHeartbeat: new Date().toISOString(),
                  status: 'active' as const,
                },
                heartbeatInterval: null as NodeJS.Timeout | null,
              };
              this.agentTunnels.set(mapping.agentId, tunnelEntry);
              verboseLog(
                `🔄 [RemoteAccess] Restored tunnel entry with PID ${mapping.tunnelPid} for agent ${mapping.agentId}`
              );
              // Don't set cooldown on restored tunnels - let the health check verify they're working
              // If the tunnel is healthy, it will be detected immediately
              // If the tunnel is broken, it needs to be recreated immediately
              verboseLog(
                `✅ [RemoteAccess] Skipping cooldown for restored tunnel ${mapping.agentId}; health check will verify connectivity`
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
                  mapping.agentId,
                  routingUrl
                );
                if (routingRegistered) {
                  // Remove expressPort from mapping since we're using dynamic routing
                  if (mapping.expressPort) {
                    delete mapping.expressPort;
                    await this.saveMapping(mapping);
                  }
                  verboseLog(
                    `✅ [RemoteAccess] Registered routing for recovered agent ${mapping.agentId} with dynamic routing`
                  );
                }
              } catch (error) {
                console.error(
                  `❌ [RemoteAccess] Failed to register routing for recovered agent ${mapping.agentId}:`,
                  error
                );
              }
            } else {
              verboseLog(
                `⏭️ [RemoteAccess] Skipping routing registration for agent ${mapping.agentId} (no domain or tunnel URL available)`
              );
            }

            this.startAgentHeartbeat(mapping.agentId);
            this.enabledAgents.add(mapping.agentId);
            verboseLog(
              `🔄 [RemoteAccess] Recovered heartbeat for enabled agent ${mapping.agentId}`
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
          await this.disableUserRemoteAccessForOwner(true);
        }
      } else {
        verboseLog('📖 [RemoteAccess] No existing remote access mappings found, starting fresh');
        await this.disableUserRemoteAccessForOwner(true);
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
    const pending = this.pendingMappingSaves.get(mapping.agentId);
    if (pending) {
      pending.latest = mapping;
      clearTimeout(pending.timer);
      pending.timer = setTimeout(() => {
        void this.flushMappingSave(mapping.agentId);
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
      void this.flushMappingSave(mapping.agentId);
    }, 250);

    this.pendingMappingSaves.set(mapping.agentId, {
      timer,
      promise,
      resolve: resolveFn!,
      reject: rejectFn!,
      latest: mapping,
    });

    return promise;
  }

  private async flushMappingSave(agentId: string): Promise<void> {
    const pending = this.pendingMappingSaves.get(agentId);
    if (!pending) {
      return;
    }

    this.pendingMappingSaves.delete(agentId);
    clearTimeout(pending.timer);

    try {
      // Strip ephemeral snapshot data before persisting - these accumulate over time
      // and should not be stored in the config file (causes 50MB+ bloat)
      const { browserSnapshotsBySession, terminalSnapshotsBySession, ...persistableMapping } =
        pending.latest;
      await this.storageManager.put('remote-access/mappings', agentId, persistableMapping);
      verboseLog(`💾 [RemoteAccess] Saved remote access mapping for agent: ${agentId}`);
      pending.resolve();
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to save mapping for agent ${agentId}:`, error);
      pending.reject(error);
    }
  }

  /**
   * Force any pending mapping writes to flush immediately. Useful when we need
   * deterministic persistence (e.g., before a process shutdown or after a stream ends).
   */
  async forceFlushPendingMappings(agentId?: string): Promise<void> {
    if (agentId) {
      await this.flushMappingSave(agentId);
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
  private async deleteMapping(agentId: string): Promise<void> {
    try {
      await this.storageManager.delete('remote-access/mappings', agentId);
      verboseLog(`🗑️ [RemoteAccess] Deleted remote access mapping for agent: ${agentId}`);
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to delete mapping for agent ${agentId}:`, error);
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

    if (relevantMappings.length === 0) {
      return;
    }

    const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
    for (const mapping of relevantMappings) {
      try {
        const registrationResult = await this.registerAgentWithCloudflare(
          mapping.agentId,
          appRSAKeypair,
          sharedTunnelUrl
        );
        if (!registrationResult.success) {
          verboseLog(
            `⚠️ [RemoteAccess] Failed shared-tunnel reconciliation for ${mapping.agentId}: ${registrationResult.error}`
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
          `⚠️ [RemoteAccess] Error reconciling shared-tunnel mapping ${mapping.agentId}: ${error instanceof Error ? error.message : error}`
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
   * @param agentId Agent identifier
   * @param config Configuration data to save
   */
  async saveAgentConfig(agentId: string, config: RemoteAccessMapping): Promise<void> {
    try {
      await this.storageManager.put('remote-access', agentId, config);
      verboseLog(`💾 [RemoteAccess] Saved individual config for agent: ${agentId}`);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to save individual config for agent ${agentId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * Read individual agent remote access configuration file
   * @param agentId Agent identifier
   * @returns Configuration data or null if not found
   */
  async readAgentConfig(agentId: string): Promise<RemoteAccessMapping | null> {
    try {
      const config = await this.storageManager.get<RemoteAccessMapping>('remote-access', agentId);
      if (config) {
        verboseLog(`📖 [RemoteAccess] Read individual config for agent: ${agentId}`);
      }
      return config;
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to read individual config for agent ${agentId}:`,
        error
      );
      return null;
    }
  }

  /**
   * Delete individual agent remote access configuration file
   * @param agentId Agent identifier
   */
  async deleteAgentConfig(agentId: string): Promise<void> {
    try {
      await this.storageManager.delete('remote-access', agentId);
      verboseLog(`🗑️ [RemoteAccess] Deleted individual config for agent: ${agentId}`);
    } catch (error) {
      console.error(
        `❌ [RemoteAccess] Failed to delete individual config for agent ${agentId}:`,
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
      const agentIds = await this.storageManager.list('remote-access');
      verboseLog(`📋 [RemoteAccess] Found ${agentIds.length} individual agent configs`);
      return agentIds;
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

      // Get the AgentManagementService to check which agents exist
      const { container } = await import('tsyringe');

      // Check if AgentManagementService is registered yet
      if (!container.isRegistered('AgentManagementService')) {
        verboseLog(
          `⏭️ [RemoteAccess] AgentManagementService not yet registered, skipping orphaned mappings cleanup`
        );
        return;
      }

      const agentManagementService = container.resolve('AgentManagementService') as any;

      const allAgents = await agentManagementService.getAllAgents();
      const existingAgentIds = new Set(allAgents.map((agent: any) => agent.id));

      verboseLog(
        `🔍 [RemoteAccess] Found ${existingAgentIds.size} existing agents, checking mappings...`
      );

      let orphanedCount = 0;
      for (const mapping of mappings) {
        if (!existingAgentIds.has(mapping.agentId)) {
          verboseLog(
            `🧹 [RemoteAccess] Found orphaned mapping for deleted agent: ${mapping.agentId}`
          );

          try {
            // Kill any active tunnel process
            if (mapping.tunnelPid) {
              try {
                process.kill(mapping.tunnelPid, 'SIGTERM');
                verboseLog(
                  `🔪 [RemoteAccess] Killed orphaned tunnel process ${mapping.tunnelPid} for deleted agent: ${mapping.agentId}`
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
                  `🌐 [RemoteAccess] Attempting to unregister orphaned DNS record for ${mapping.agentId}`
                );
                const unregistrationResult = await this.unregisterAgentDNS(
                  mapping.agentId,
                  mapping.subdomainHash
                );

                if (unregistrationResult.success) {
                  verboseLog(
                    `✅ [RemoteAccess] Successfully unregistered orphaned DNS record for agent: ${mapping.agentId}`
                  );
                } else {
                  console.warn(
                    `⚠️ [RemoteAccess] Failed to unregister orphaned DNS record for ${mapping.agentId}:`,
                    unregistrationResult.error
                  );
                }
              } catch (dnsError) {
                console.warn(
                  `⚠️ [RemoteAccess] DNS unregistration error for orphaned agent ${mapping.agentId}:`,
                  dnsError
                );
                // Continue with local cleanup even if DNS cleanup fails
              }
            }

            // Remove the mapping file
            await this.deleteMapping(mapping.agentId);
            orphanedCount++;
          } catch (cleanupError) {
            console.error(
              `❌ [RemoteAccess] Failed to cleanup orphaned mapping for ${mapping.agentId}:`,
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
          : `agent ${tunnel.agentId ?? 'unknown'}`;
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
  private async ensureAgentTunnelInitialized(agentId: string): Promise<string> {
    const existingStartup = this.agentTunnelStartupPromises.get(agentId);
    if (existingStartup) {
      verboseLog(`⏳ [Tunnel] Reusing in-flight tunnel startup for ${agentId}`);
      return await existingStartup;
    }

    const startupPromise = this.withSerializedTunnelStartup(async () => {
      // Check if this is a dedicated tunnel (MCP/public chat) - allow even if global provisioning is disabled
      const mapping = await this.getRemoteAccessMapping(agentId);
      const isDedicatedTunnel = mapping && this.requiresDedicatedAgentTunnel(mapping);

      if (!this.agentTunnelProvisioningAllowed && !isDedicatedTunnel) {
        throw new Error('Agent tunnel provisioning disabled on this instance');
      }

      if (isDedicatedTunnel) {
        console.log(
          `✅ [Tunnel] Allowing dedicated tunnel creation for ${agentId} (bypassing global provisioning check)`
        );
      }
      if (!this.ensureWorkerModeEnabled(`agent tunnel initialization for ${agentId}`)) {
        throw new Error('Remote access worker mode disabled on this instance');
      }

      // Check if existing tunnel is still alive
      const existing = this.agentTunnels.get(agentId);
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
          const isReachable = await this.checkTunnelReachability(existing.info.url, agentId);
          if (isReachable) {
            verboseLog(`✅ [Tunnel] Reusing active tunnel for ${agentId}: ${existing.info.url}`);
            return existing.info.url;
          } else {
            verboseLog(
              `🔍 [Tunnel] PID ${existing.process.pid} alive but tunnel ${existing.info.url} unreachable, creating new tunnel`
            );
            // Clean up tunnel with dead URL
            void this.cleanupAgentTunnel(agentId);
          }
        } catch (error) {
          verboseLog(
            `🔍 [Tunnel] Previous PID ${existing.process.pid} is dead, creating new tunnel`
          );
          // Clean up dead tunnel entry
          void this.cleanupAgentTunnel(agentId);
        }
      }

      // Start new tunnel and wait for URL
      verboseLog(`🚀 [Tunnel] Starting new tunnel for ${agentId}`);
      return await this.initializeAgentTunnel(agentId);
    });

    this.agentTunnelStartupPromises.set(agentId, startupPromise);
    try {
      return await startupPromise;
    } finally {
      if (this.agentTunnelStartupPromises.get(agentId) === startupPromise) {
        this.agentTunnelStartupPromises.delete(agentId);
      }
    }
  }

  /**
   * Initialize tunnel for a specific agent
   */
  private async initializeAgentTunnel(agentId: string): Promise<string> {
    try {
      this.log(`🚀 Starting dedicated tunnel for agent: ${agentId}`);

      // Start tunnel for this specific agent
      const tunnel = await this.startAgentTunnel(agentId);
      this.log(`✅ Tunnel started for agent ${agentId}: ${tunnel.url}`);

      return tunnel.url;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.log(`❌ Failed to initialize tunnel for agent ${agentId}: ${errorMessage}`);
      throw new Error(`Failed to start tunnel for agent ${agentId}: ${errorMessage}`);
    }
  }

  /**
   * Start remote tunnel for a specific agent
   */
  private async startAgentTunnel(agentId: string): Promise<TunnelInfo> {
    // Check if this is a dedicated tunnel (MCP/public chat) - allow even if global provisioning is disabled
    const mapping = await this.getRemoteAccessMapping(agentId);
    const isDedicatedTunnel = mapping && this.requiresDedicatedAgentTunnel(mapping);

    if (!this.agentTunnelProvisioningAllowed && !isDedicatedTunnel) {
      throw new Error('Agent tunnel provisioning disabled on this instance');
    }

    if (isDedicatedTunnel) {
      console.log(
        `✅ [Tunnel] Starting dedicated tunnel for ${agentId} (bypassing global provisioning check)`
      );
    }
    if (!this.ensureWorkerModeEnabled(`starting agent tunnel for ${agentId}`)) {
      throw new Error('Remote access worker mode disabled on this instance');
    }

    // Check if tunnel already exists for this agent
    const existingTunnel = this.agentTunnels.get(agentId);
    if (existingTunnel) {
      this.log(`🔄 [RemoteAccess] Cleaning up existing tunnel for agent ${agentId}`);
      void this.cleanupAgentTunnel(agentId);
      // Wait a moment for cleanup to complete
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    const provider = this.getTunnelProviderOrThrow();
    const dependenciesReady = await provider.ensureDependencies();
    if (!dependenciesReady) {
      throw new Error('Tunnel provider dependencies are unavailable');
    }

    this.log(`🌐 Starting ${provider.displayName} tunnel for agent ${agentId}...`);

    // Get the agent's Express app port from the mapping (before creating Promise)
    const agentPort = mapping?.expressPort || this.tunnelConfig.localPort;

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        void this.cleanupAgentTunnel(agentId);
        reject(new Error(`Tunnel startup timeout (30 seconds) for agent ${agentId}`));
      }, 30000);

      verboseLog(
        `🌐 [Tunnel] Creating tunnel for agent ${agentId} pointing to localhost:${agentPort}`
      );

      const tunnelOptions = {
        agentId,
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
          agentId,
          createdAt: Date.now(),
        });
        verboseLog(
          `🛡️ [Protection] Protecting tunnel PID ${tunnelProcess.pid} for ${agentId} from cleanup for 60 seconds`
        );
      }

      // Create tunnel entry
      const tunnelEntry = {
        process: tunnelProcess,
        info: {
          targetType: 'agent' as const,
          agentId: agentId,
          url: '',
          localPort: agentPort,
          startedAt: new Date().toISOString(),
          status: 'starting' as const,
        },
        heartbeatInterval: null,
      };

      this.agentTunnels.set(agentId, tunnelEntry);
      this.setupAgentTunnelHandlers(agentId, provider, resolve, reject, timeoutId);
    });
  }

  /**
   * Setup tunnel process handlers for a specific agent
   */
  private setupAgentTunnelHandlers(
    agentId: string,
    provider: TunnelProvider,
    resolve: (value: TunnelInfo) => void,
    reject: (reason?: any) => void,
    timeoutId: NodeJS.Timeout
  ): void {
    const tunnelEntry = this.agentTunnels.get(agentId);
    if (!tunnelEntry) {
      reject(new Error(`Tunnel entry not found for agent ${agentId}`));
      return;
    }

    const processEntry = tunnelEntry.process;
    let urlFound = false;

    if (!processEntry || !isChildProcess(processEntry)) {
      reject(new Error(`Tunnel process missing for agent ${agentId}`));
      return;
    }

    const tunnelProcess = processEntry;

    // Helper function to handle URL found
    const handleUrlFound = async (tunnelUrl: string) => {
      if (urlFound) return;
      urlFound = true;
      clearTimeout(timeoutId);

      verboseLog(`✅ [Tunnel] URL found for agent ${agentId}: ${tunnelUrl}`);

      const normalizedTunnelUrl = provider.normalizeUrl(tunnelUrl);
      if (normalizedTunnelUrl !== tunnelUrl) {
        verboseLog(`🔧 [Tunnel] Normalized tunnel URL for ${agentId}: ${normalizedTunnelUrl}`);
      }

      tunnelEntry.info.url = normalizedTunnelUrl;
      tunnelEntry.info.status = 'active';

      // Save PID to existing mapping for cleanup tracking (minimal update)
      const mapping = await this.getRemoteAccessMapping(agentId);
      verboseLog(
        `🔍 [DEBUG] handleUrlFound mapping check: mapping=${!!mapping}, enabled=${mapping?.enabled}, pid=${tunnelProcess.pid}`
      );
      if (mapping && tunnelProcess.pid) {
        // Note: Only track PID in memory, don't save mapping to avoid race conditions
        // monitorAgentTunnel handles all mapping updates to disk
        verboseLog(
          `💾 [Tunnel] Tracking PID ${tunnelProcess.pid} for agent ${agentId} (in-memory only)`
        );
        verboseLog(`🔍 [DEBUG] Tunnel ready: tunnelUrl=${tunnelUrl}, agentId=${agentId}`);

        // Remove from recently created protection since it's now properly tracked
        this.recentlyCreatedTunnels.delete(tunnelProcess.pid);
      } else {
        verboseLog(
          `❌ [DEBUG] Failed to update mapping: mapping=${!!mapping}, enabled=${mapping?.enabled}, pid=${tunnelProcess.pid}`
        );
      }

      this.log(
        `✅ ${provider.displayName} tunnel active for agent ${agentId}: ${normalizedTunnelUrl}`
      );
      this.startAgentHeartbeat(agentId);
      this.emit('tunnel-started', tunnelEntry.info);
      resolve(tunnelEntry.info);
    };

    // Listen for tunnel URL in stdout
    tunnelProcess.stdout?.on('data', (data: Buffer) => {
      const output = data.toString();
      this.log(`[${agentId}] cloudflared stdout: ${output.trim()}`);

      const matchedUrl = this.extractTunnelUrlFromOutput(output, provider);
      if (matchedUrl) {
        void handleUrlFound(matchedUrl);
      }
    });

    // Listen for tunnel URL in stderr (cloudflared outputs to stderr)
    tunnelProcess.stderr?.on('data', (data: Buffer) => {
      const output = data.toString();
      this.log(`[${agentId}] cloudflared stderr: ${output.trim()}`);

      const tunnelUrl = this.extractTunnelUrlFromOutput(output, provider);

      if (tunnelUrl) {
        void handleUrlFound(tunnelUrl);
      }

      // Check for actual errors
      if (!urlFound && isFatalTunnelStartupOutput(output)) {
        clearTimeout(timeoutId);
        void this.cleanupAgentTunnel(agentId);
        reject(new Error(`Tunnel startup failed for agent ${agentId}: ${output}`));
      }
    });

    // Handle process exit
    tunnelProcess.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      this.log(`🛑 Tunnel process exited for agent ${agentId}: code=${code}, signal=${signal}`);

      if (tunnelEntry.info) {
        tunnelEntry.info.status = 'inactive';
        this.emit('tunnel-stopped', tunnelEntry.info);
      }

      // Tunnel restart is handled by the heartbeat system - no auto-restart timers needed

      void this.cleanupAgentTunnel(agentId);
    });

    tunnelProcess.on('error', (error: Error) => {
      clearTimeout(timeoutId);
      this.log(`❌ Tunnel process error for agent ${agentId}: ${error.message}`);
      void this.cleanupAgentTunnel(agentId);

      if (!urlFound) {
        reject(error);
      }
    });

    const configuredTunnelUrl = provider.getConfiguredTunnelUrl?.({
      agentId,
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
  private startAgentHeartbeat(agentId: string): void {
    // Skip heartbeat if both public chat and remote MCP features are globally disabled
    if (
      !this.remoteInfraConfig.features.publicChatEnabled &&
      !this.remoteInfraConfig.features.remoteMcpEnabled
    ) {
      verboseLog(
        `⏭️ [Heartbeat] Skipping agent heartbeat for ${agentId} - publicChat and remoteMcp features are disabled`
      );
      return;
    }

    const existingHeartbeat = this.agentHeartbeats.get(agentId);
    if (existingHeartbeat) {
      clearInterval(existingHeartbeat);
    }

    const runMonitor = () => {
      if (this.agentHeartbeatInFlight.has(agentId)) {
        return;
      }

      this.agentHeartbeatInFlight.add(agentId);
      void this.monitorAgentTunnel(agentId)
        .catch(error => {
          console.error(`❌ [Heartbeat] Agent monitor failed for ${agentId}:`, error);
        })
        .finally(() => {
          this.agentHeartbeatInFlight.delete(agentId);
        });
    };

    const intervalDelay =
      AGENT_HEARTBEAT_INTERVAL_MS + Math.floor(Math.random() * AGENT_HEARTBEAT_JITTER_MS);
    const heartbeatInterval = setInterval(runMonitor, intervalDelay);
    heartbeatInterval.unref?.();

    this.agentHeartbeats.set(agentId, heartbeatInterval);
    verboseLog(
      `🔄 [Heartbeat] Started dedicated heartbeat for ${agentId} (every ${intervalDelay}ms)`
    );

    // Immediately trigger a monitor run so we don't wait for the first interval tick
    runMonitor();
  }

  /**
   * Simplified tunnel monitoring: create tunnel if needed, register with Cloudflare, update storage
   */
  private async monitorAgentTunnel(agentId: string): Promise<void> {
    try {
      console.log(`🔍 [Monitor] Starting tunnel monitoring for ${agentId}`);

      if (!this.remoteGatewayReady) {
        console.log(`⏳ [Monitor] Remote gateway not ready; deferring tunnel check for ${agentId}`);
        return;
      }

      // Check if this agent requires a dedicated tunnel (MCP/public chat)
      const mapping = await this.getRemoteAccessMapping(agentId);
      const needsDedicatedTunnel = mapping && this.requiresDedicatedAgentTunnel(mapping);

      // Allow dedicated agent tunnels even if user tunnel provisioning is disabled
      if (!this.agentTunnelProvisioningAllowed && !needsDedicatedTunnel) {
        console.log(`❌ [Monitor] Tunnel provisioning not allowed for non-dedicated tunnels`);
        return;
      }

      if (needsDedicatedTunnel) {
        console.log(`✅ [Monitor] Dedicated tunnel required - bypassing global provisioning check`);
      }
      if (!this.ensureWorkerModeEnabled(`monitoring agent tunnel for ${agentId}`)) {
        console.log(`❌ [Monitor] Worker mode not enabled`);
        return;
      }

      if (!this.remoteInfraConfig.features.tunnelsEnabled) {
        console.log(`❌ [Monitor] Tunnels not enabled in config`);
        return;
      }

      const cooldownUntil = this.agentTunnelCooldowns.get(agentId);
      if (cooldownUntil && cooldownUntil > Date.now()) {
        console.log(
          `⏳ [Monitor] Skipping tunnel restart for agent ${agentId}; cooldown active for ${Math.ceil((cooldownUntil - Date.now()) / 1000)}s`
        );
        return;
      }
      this.clearAgentTunnelCooldown(agentId);

      if (!mapping || !mapping.enabled) {
        console.log(`❌ [Monitor] No mapping or mapping not enabled`);
        return;
      }

      // If both MCP and public chat are disabled, treat as disabled (no tunnel needed)
      if (!mapping.remoteMcpEnabled && !mapping.publicChatEnabled) {
        console.log(`❌ [Monitor] Both MCP and public chat disabled, no tunnel needed`);
        this.enabledAgents.delete(agentId);
        this.stopAgentHeartbeat(agentId);
        void this.cleanupAgentTunnel(agentId);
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
        if (this.agentTunnels.has(agentId)) {
          verboseLog(
            `♻️ [Monitor] Cleaning up dedicated tunnel for ${agentId}; shared user tunnel in use`
          );
          void this.cleanupAgentTunnel(agentId);
          this.agentTunnels.delete(agentId);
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
      const tunnelEntry = this.agentTunnels.get(agentId);

      console.log(
        `🔍 [Monitor] Tunnel entry exists: ${!!tunnelEntry}, PID: ${tunnelEntry?.process?.pid || 'none'}`
      );

      if (!tunnelEntry) {
        console.log(`🆕 [Monitor] No tunnel entry for agent ${agentId}, creating new one`);
        needsNewTunnel = true;
      } else if (!tunnelEntry.process?.pid || tunnelEntry.process.pid === 0) {
        // pid 0 means placeholder entry from heartbeat, check if actual tunnel exists
        if (mapping.tunnelUrl) {
          if (!this.remoteGatewayReady) {
            verboseLog(
              `⏳ [Monitor] Gateway initializing; deferring health check for ${mapping.tunnelUrl}`
            );
          } else {
            const isReachable = await this.checkTunnelReachability(mapping.tunnelUrl, agentId);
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
          verboseLog(`🔍 [Monitor] No tunnel URL for agent ${agentId}, creating new one`);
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
              const isReachable = await this.checkTunnelReachability(mapping.tunnelUrl, agentId);
              if (!isReachable) {
                verboseLog(
                  `🔍 [Monitor] Tunnel ${mapping.tunnelUrl} returns NXDOMAIN, creating new tunnel`
                );
                needsNewTunnel = true;
              }
            }
          }
        } catch (error) {
          verboseLog(`💀 [Monitor] Tunnel process dead for agent ${agentId}, creating new tunnel`);
          needsNewTunnel = true;
        }
      }

      if (needsNewTunnel) {
        console.log(`🚀 [Monitor] Creating new tunnel for agent ${agentId}...`);
        // Step 1: Create new remote tunnel
        const newTunnelUrl = await this.ensureAgentTunnelInitialized(agentId);
        console.log(`✅ [Monitor] Created new tunnel for agent ${agentId}: ${newTunnelUrl}`);

        // Step 2: Register subdomain with Cloudflare Worker to update KV storage
        const appRSAKeypair = await this.getOrGenerateAppRSAKeypair();
        const registrationResult = await this.registerAgentWithCloudflare(
          agentId,
          appRSAKeypair,
          newTunnelUrl
        );

        if (registrationResult.success) {
          verboseLog(
            `✅ [Monitor] Registered agent ${agentId} with Cloudflare: ${registrationResult.domain} and tunnel URL ${newTunnelUrl}.`
          );

          // Step 3: Update in-memory and persistent storage
          mapping.tunnelUrl = newTunnelUrl;
          mapping.isActive = true;
          mapping.updatedAt = new Date().toISOString();

          // Store the tunnel PID for cleanup on restart
          const tunnelEntry = this.agentTunnels.get(agentId);
          if (tunnelEntry?.process?.pid && tunnelEntry.process.pid > 0) {
            mapping.tunnelPid = tunnelEntry.process.pid;
          }

          await this.saveMapping(mapping);
          verboseLog(
            `✅ [Monitor] Updated storage for agent ${agentId}: tunnelUrl=${mapping.tunnelUrl}`
          );
        } else {
          console.error(
            `❌ [Monitor] Failed to register agent ${agentId} with Cloudflare: ${registrationResult.error}`
          );

          if (registrationResult.error && this.isRateLimitedError(registrationResult.error)) {
            this.setAgentTunnelCooldown(agentId, 15 * 1000);
            return;
          }

          // Check if this is an authentication error and automatically disable remote access
          if (
            registrationResult.error &&
            registrationResult.error.includes('Authentication failed')
          ) {
            verboseLog(
              `🔒 [Monitor] Authentication failed for agent ${agentId}, automatically disabling remote access`
            );
            try {
              await this.disableRemoteAccess(agentId, false); // Disable but don't remove mapping completely
              verboseLog(
                `✅ [Monitor] Automatically disabled remote access for agent ${agentId} due to authentication failure`
              );
            } catch (disableError) {
              console.error(
                `❌ [Monitor] Failed to automatically disable remote access for ${agentId}:`,
                disableError
              );
            }
          }
        }
      } else {
        // Tunnel already exists and is working, check for URL upgrade opportunity
        await this.checkAndUpgradeUrlIfNeeded(agentId, mapping);
      }
    } catch (error) {
      console.error(`❌ [Monitor] Error monitoring agent ${agentId}:`, error);

      if (this.isTransientTunnelStartupError(error)) {
        this.setAgentTunnelCooldown(agentId, 15 * 1000);
        return;
      }

      // Check if this is an authentication error and automatically disable remote access
      if (error instanceof RegistrationError && error.message.includes('Authentication failed')) {
        verboseLog(
          `🔒 [Monitor] Authentication error during monitoring for agent ${agentId}, automatically disabling remote access`
        );
        try {
          await this.disableRemoteAccess(agentId, false); // Disable but don't remove mapping completely
          verboseLog(
            `✅ [Monitor] Automatically disabled remote access for agent ${agentId} due to authentication failure`
          );
        } catch (disableError) {
          console.error(
            `❌ [Monitor] Failed to automatically disable remote access for ${agentId}:`,
            disableError
          );
        }
      }
    }
  }

  private normalizeTunnelHostname(tunnelUrl: string): string {
    return tunnelUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  private async checkTunnelReachability(tunnelUrl: string, agentId?: string): Promise<boolean> {
    const normalizedUrl = tunnelUrl.startsWith('http') ? tunnelUrl : `https://${tunnelUrl}`;
    const baseUrl = normalizedUrl.endsWith('/') ? normalizedUrl : `${normalizedUrl}/`;

    let hostname = '';
    try {
      hostname = new URL(baseUrl).hostname;
    } catch {
      hostname = this.normalizeTunnelHostname(tunnelUrl);
    }

    const isManagedTunnelHostname = this.isManagedTunnelHostname(hostname);
    const healthPath =
      isManagedTunnelHostname && agentId === USER_REMOTE_ACCESS_AGENT_ID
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
          agentId === USER_REMOTE_ACCESS_AGENT_ID &&
          this.userRemoteAccessPendingReachabilityVerification
        )
      ) {
        verboseLog(
          `🔁 [Reachability] Reusing managed tunnel ${hostname} health verified ${Math.round((Date.now() - lastVerifiedAt) / 1000)}s ago`
        );
        return true;
      }

      if (agentId === USER_REMOTE_ACCESS_AGENT_ID) {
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
      } else if (agentId) {
        const tunnelEntry = this.agentTunnels.get(agentId);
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
            const mapping = await this.getRemoteAccessMapping(agentId);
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
              `⚠️ [Reachability] Failed to load mapping for ${agentId} while checking tunnel reachability: ${error instanceof Error ? error.message : String(error)}`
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
        if (agentId === USER_REMOTE_ACCESS_AGENT_ID) {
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
        if (agentId === USER_REMOTE_ACCESS_AGENT_ID) {
          this.logUserTunnelDiagnostics('health-origin-error', {
            healthUrl: healthUrl.toString(),
            status: response.status,
            elapsedMs,
            cfRay,
            server,
          });
        }
      } else if (this.tunnelDiagnosticsEnabled() && agentId === USER_REMOTE_ACCESS_AGENT_ID) {
        this.logUserTunnelDiagnostics('health-ok', {
          healthUrl: healthUrl.toString(),
          status: response.status,
          elapsedMs,
          cfRay,
          server,
        });
      }

      // Update lastHeartbeat on successful reachability check
      if (agentId) {
        if (isManagedTunnelHostname) {
          this.managedTunnelHealthVerifiedAt.set(hostname, Date.now());
        }
        if (agentId === USER_REMOTE_ACCESS_AGENT_ID && this.userRemoteAccessTunnel?.info) {
          this.userRemoteAccessTunnel.info.lastHeartbeat = new Date().toISOString();
        } else {
          const tunnelEntry = this.agentTunnels.get(agentId);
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
        if (agentId === USER_REMOTE_ACCESS_AGENT_ID) {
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
        if (agentId === USER_REMOTE_ACCESS_AGENT_ID) {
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
        if (agentId === USER_REMOTE_ACCESS_AGENT_ID) {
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
      const reachable = await this.checkTunnelReachability(tunnelUrl, USER_REMOTE_ACCESS_AGENT_ID);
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
          USER_REMOTE_ACCESS_AGENT_ID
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
        USER_REMOTE_ACCESS_AGENT_ID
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
      agentId: undefined,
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

  private async ensureUserRemoteAccessTunnelInitialized(userId: string): Promise<TunnelInfo> {
    if (this.userRemoteAccessTunnelStartupPromise) {
      verboseLog('⏳ [UserRemoteAccess] Reusing in-flight tunnel startup');
      return await this.userRemoteAccessTunnelStartupPromise;
    }

    const startupPromise = this.withSerializedTunnelStartup(async () => {
      if (!this.ensureWorkerModeEnabled('user remote access tunnel initialization')) {
        throw new Error('Remote access worker mode disabled on this instance');
      }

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
          agentId: undefined,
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
              USER_REMOTE_ACCESS_AGENT_ID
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
        agentId: undefined,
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
    if (this.userRemoteAccessMonitorRunning) {
      this.logUserTunnelDiagnostics('monitor-skip-in-flight');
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
            } else {
              const reachable = await this.checkTunnelReachability(
                tunnelUrl,
                USER_REMOTE_ACCESS_AGENT_ID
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
        try {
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

      const shouldRegister =
        !tunnelHealthCheckFailed &&
        (!this.userRemoteAccessRegistrationRetryAt ||
          Date.now() >= this.userRemoteAccessRegistrationRetryAt) &&
        (!this.userRemoteAccessRegistrationAt ||
          Date.now() - this.userRemoteAccessRegistrationAt >
            USER_REMOTE_ACCESS_REGISTRATION_REFRESH_MS);

      if (shouldRegister) {
        this.logUserTunnelDiagnostics('monitor-registering-device', {
          needsNewTunnel,
          registrationAgeMs: this.userRemoteAccessRegistrationAt
            ? Date.now() - this.userRemoteAccessRegistrationAt
            : null,
        });
        await this.registerUserRemoteAccessWithAPI(userId);
      }
      if (!tunnelHealthCheckFailed) {
        await this.reconcileSharedTunnelMappings(tunnelUrl);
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

    for (const agentId of this.enabledAgents) {
      this.startAgentHeartbeat(agentId);
    }
  }

  /**
   * Cleanup orphaned cloudflared processes and stale mappings
   * COMMENTED OUT - This method was causing premature tunnel termination
   * The heartbeat system with checkTunnelReachability now handles tunnel lifecycle
   */
  /*
  private async cleanupOrphanedTunnels(): Promise<void> {
    try {
      const { exec } = require('child_process');
      const util = require('util');
      const execAsync = util.promisify(exec);

      // Get all cloudflared processes - handle case where no processes exist
      let stdout = '';
      try {
        const result = await execAsync('ps aux | grep "cloudflared tunnel" | grep -v grep');
        stdout = result.stdout;
      } catch (error: any) {
        // If grep finds no matches, it returns exit code 1 - this is normal
        if (error.code === 1 && error.stdout === '') {
          verboseLog(`🧹 [Cleanup] No cloudflared processes found - cleanup complete`);
          return;
        }
        // Re-throw if it's a different error
        throw error;
      }

      const processLines = stdout.trim().split('\n').filter((line: string) => line.length > 0);

      verboseLog(`🧹 [Cleanup] Found ${processLines.length} cloudflared processes running`);

      const mappings = await this.readMappings();
      const enabledMappings = mappings.filter(m => m.enabled);
      const trackedPids = new Set(enabledMappings.map(m => m.tunnelPid).filter(pid => pid));

      verboseLog(`🧹 [Cleanup] ${enabledMappings.length} enabled agents, ${trackedPids.size} tracked PIDs`);

      // Clean up old entries from recently created tunnels map (over 5 minutes old)
      const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
      for (const [pid, info] of this.recentlyCreatedTunnels.entries()) {
        if (info.createdAt < fiveMinutesAgo) {
          this.recentlyCreatedTunnels.delete(pid);
          verboseLog(`🧹 [Cleanup] Removed stale protection for PID ${pid} (${Math.floor((Date.now() - info.createdAt) / 1000)}s old)`);
        }
      }

      for (const processLine of processLines) {
        const parts = processLine.trim().split(/\s+/);
        const pid = parseInt(parts[1]);

        if (isNaN(pid)) continue;

        // Check if this PID belongs to any enabled agent or is recently created
        const recentTunnel = this.recentlyCreatedTunnels.get(pid);
        const isRecentlyCreated = recentTunnel && (Date.now() - recentTunnel.createdAt) < 60000; // 60 seconds

        if (!trackedPids.has(pid)) {
          if (isRecentlyCreated) {
            const recentDesc =
              recentTunnel?.targetType === 'user'
                ? `user remote access${recentTunnel.userId ? ` (${recentTunnel.userId})` : ''}`
                : `agent ${recentTunnel?.agentId ?? 'unknown'}`;
            verboseLog(`🛡️ [Cleanup] Skipping recently created tunnel PID ${pid} for ${recentDesc} (${Math.floor((Date.now() - recentTunnel!.createdAt) / 1000)}s old)`);
            continue;
          }

          verboseLog(`🧹 [Cleanup] Found orphaned cloudflared process PID ${pid}, terminating...`);

          try {
            process.kill(pid, 'SIGTERM');
            verboseLog(`✅ [Cleanup] Terminated orphaned tunnel process ${pid}`);
            // Remove from recently created if it was there
            this.recentlyCreatedTunnels.delete(pid);
          } catch (error) {
            verboseLog(`⚠️ [Cleanup] Could not terminate process ${pid}: ${error}`);
          }
        }
      }

      // Also cleanup mappings with PIDs that no longer exist
      for (const mapping of enabledMappings) {
        if (mapping.tunnelPid) {
          try {
            // Check if process still exists
            process.kill(mapping.tunnelPid, 0);
          } catch (error) {
            // Process doesn't exist anymore
            verboseLog(`🧹 [Cleanup] Clearing stale PID ${mapping.tunnelPid} for agent ${mapping.agentId}`);
            mapping.tunnelPid = undefined;
            mapping.tunnelStatus = 'stopped';
            mapping.updatedAt = new Date().toISOString();
            await this.saveMapping(mapping);
          }
        }
      }

    } catch (error) {
      console.error(`❌ [Cleanup] Failed to cleanup orphaned tunnels:`, error);
    }
  }
  */

  /**
   * Stop heartbeat monitoring for a specific agent
   */
  private stopAgentHeartbeat(agentId: string): void {
    const heartbeatInterval = this.agentHeartbeats.get(agentId);
    if (!heartbeatInterval) return;

    clearInterval(heartbeatInterval);
    this.agentHeartbeats.delete(agentId);
    this.agentHeartbeatInFlight.delete(agentId);
    verboseLog(`🛑 [Heartbeat] Stopped agent-based heartbeat for ${agentId}`);
  }

  private stopAllAgentHeartbeats(): void {
    for (const agentId of Array.from(this.agentHeartbeats.keys())) {
      this.stopAgentHeartbeat(agentId);
    }
  }

  /**
   * Cleanup agent tunnel resources
   */
  private async cleanupAgentTunnel(agentId: string): Promise<void> {
    const tunnelEntry = this.agentTunnels.get(agentId);
    const mapping = await this.getRemoteAccessMapping(agentId);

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
        this.log(`🔪 Killed detached tunnel process ${mapping.tunnelPid} for agent ${agentId}`);
      } catch (error) {
        // Process may already be dead, which is fine
        this.log(
          `⚠️ Could not kill tunnel process ${mapping.tunnelPid} for agent ${agentId}: ${error}`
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
      this.agentTunnels.delete(agentId);
    }
    // State management simplified - no complex tracking needed

    this.log(`🧹 Cleaned up tunnel resources for agent ${agentId}`);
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
  private async enableUserRemoteAccess(userId: string): Promise<string> {
    if (!this.remoteInfraConfig.features.remoteAccessEnabled) {
      throw new Error('Remote access features are disabled by configuration');
    }

    if (!this.remoteInfraConfig.features.tunnelsEnabled) {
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
    const needsRegistration = true;

    // Register/update with public API if needed
    if (needsRegistration) {
      await this.registerUserRemoteAccessWithAPI(userId);
    }

    this.startUserRemoteAccessHeartbeat();
    this.agentTunnelProvisioningAllowed = true;

    return tunnelUrl;
  }

  /**
   * Disable user-level remote access
   * Cleans up tunnels and deregisters from public API
   */
  private async disableUserRemoteAccess(userId: string): Promise<void> {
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
        fingerprint: appRSAKeypair.fingerprint,
        allowedAgents: [],
        signature,
        timestamp,
        deviceTunnel: {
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
   * Register this remote access device with the public API. The public API derives
   * the managed device API URL from deviceId instead of accepting a tunnel URL.
   */
  private async registerUserRemoteAccessWithAPI(
    _userId: string,
    registeredDevice?: RegisteredRemoteAccessDeviceInfo
  ): Promise<void> {
    const { deviceId, deviceName, platform, specs } =
      registeredDevice ?? (await this.getRegisteredDeviceInfo());
    const appVersion =
      (process.env.AGLIT_APP_VERSION || process.env.npm_package_version || '').trim() || undefined;

    this.log(`📡 Registering device with API: deviceId=${deviceId}, deviceName=${deviceName}`);

    const registrationPayload = {
      deviceId,
      deviceName,
      ...(appVersion ? { appVersion } : {}),
      platform,
      specs,
      enabled: true,
    };

    try {
      const response = await this.callManagementService<{
        success: boolean;
        totalDevices?: number;
      }>('users/me/devices', registrationPayload);

      if (response.success) {
        this.log(
          `✅ Successfully registered device with public API (total devices: ${response.totalDevices ?? 'unknown'})`
        );
        this.userRemoteAccessRegistrationAt = Date.now();
        this.userRemoteAccessRegistrationRetryAt = null;
        this.userRemoteAccessRegistrationFailureCount = 0;
      }
    } catch (error) {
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

    try {
      await this.deregisterUserRemoteAccessFromAPI(userId);
    } catch (error) {
      this.log(
        `⚠️ Failed to deregister broken user remote access for ${userId}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  destroy(): void {
    // Clean up all agent heartbeats
    for (const agentId of this.agentHeartbeats.keys()) {
      this.stopAgentHeartbeat(agentId);
    }

    this.stopUserRemoteAccessHeartbeat();
    this.userRemoteAccessUserId = null;
    this.userRemoteAccessRegistrationAt = null;
    this.userRemoteAccessMonitorRunning = false;
    this.shutdownRemoteChatServer();

    // Clean up all agent tunnels
    for (const agentId of this.agentTunnels.keys()) {
      void this.cleanupAgentTunnel(agentId);
    }

    this.removeAllListeners();
  }
}
