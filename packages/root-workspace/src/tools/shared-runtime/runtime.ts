import { adaptNativeControl } from './native-controls.js';
import type { P1SystemViewToolResultInput } from '@aglit-ai/types';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { resolveToolInput } from './generated/args.js';
import { boundedPreviewPayload } from './compact-preview';

// Minimal Local SDK IPC client for action-tools.
// We intentionally keep this dependency-free (no @aglit-ai/sdk import) because action-tools are
// executed in multiple contexts (dev/prod, bundled/unbundled) and a copied/minified SDK client has
// previously caused "awaited call exits early" failures. This client speaks the same JSONL protocol.

type LocalSdkIpcConfig = {
  endpoint: string;
  token: string;
  transport?: string;
  httpBaseUrl?: string;
};

type IpcEnvelope = {
  id: string;
  request: { method: string; path: string; body?: unknown; headers?: Record<string, string> };
};

type IpcResponse =
  | { type: 'handshake'; ok: boolean; error?: string }
  | { id: string; ok: boolean; result?: unknown; error?: string };

const HANDSHAKE_TYPE = 'handshake';
const SDK_HTTP_AUTH_HEADER = 'x-aglit-sdk-authorization';
const parseTimeoutMs = (value: string | undefined, fallbackMs: number): number => {
  if (!value || !value.trim()) {
    return fallbackMs;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallbackMs;
  }
  return Math.max(1_000, Math.floor(parsed));
};
const IPC_CONNECT_TIMEOUT_MS = parseTimeoutMs(
  process.env.AGLIT_LOCAL_SDK_IPC_CONNECT_TIMEOUT_MS,
  15_000
);
const IPC_HANDSHAKE_TIMEOUT_MS = parseTimeoutMs(
  process.env.AGLIT_LOCAL_SDK_IPC_HANDSHAKE_TIMEOUT_MS,
  15_000
);

const defaultUserDataPath = (): string => {
  const isDevMode =
    process.env.AGLIT_DEV_MODE === '1' ||
    process.env.NODE_ENV === 'development' ||
    process.env.AGLIT_ENV === 'development';

  if (process.platform === 'darwin') {
    const dev = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
    const prod = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');
    return isDevMode ? dev : prod;
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI');
  }
  return path.join(os.homedir(), '.config', isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI');
};

const resolveIpcConfigPath = (): string => {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if (override && override.trim()) return override.trim();

  const ipcDir =
    process.env.AGLIT_SDK_IPC_DIR?.trim() ||
    path.join(process.env.AGLIT_USER_DATA_PATH?.trim() || defaultUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
};

const loadIpcConfig = (configPath: string): LocalSdkIpcConfig => {
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<LocalSdkIpcConfig>;
  const endpoint = typeof parsed.endpoint === 'string' ? parsed.endpoint : '';
  const token = typeof parsed.token === 'string' ? parsed.token : '';
  if (!endpoint || !token) {
    throw new Error('Local SDK IPC config is missing endpoint or token.');
  }
  return { endpoint, token, transport: parsed.transport, httpBaseUrl: parsed.httpBaseUrl };
};

const useHttpTransport = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_TRANSPORT ?? ''}`.trim().toLowerCase();
  return !raw || raw === 'http' || raw === 'localhost-http' || raw === 'local-http';
};

const useIpcTransport = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_TRANSPORT ?? ''}`.trim().toLowerCase();
  return raw === 'ipc' || raw === 'unix' || raw === 'xpc' || raw === 'socket';
};

const normalizeHttpBaseUrl = (raw: string): string | null => {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    const hostname = url.hostname.toLowerCase();
    const isLocal =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]';
    if (!isLocal && process.env.AGLIT_SDK_ALLOW_NONLOCAL_HTTP_FALLBACK !== '1') {
      return null;
    }
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
};

const resolveHttpBaseUrls = (
  configPath: string,
  config: LocalSdkIpcConfig = loadIpcConfig(configPath)
): string[] => {
  const supervisorPort = process.env.AGLIT_RUNTIME_SUPERVISOR_PORT?.trim();
  const remoteAccessPort = process.env.REMOTE_ACCESS_SERVER_PORT?.trim();
  const explicitPort = (process.env.SERVER_PORT || process.env.PORT || '').trim();
  // The published endpoint and token belong to one runtime generation. An
  // inherited supervisor port must not redirect that credential elsewhere.
  const configured = config.httpBaseUrl ||
    process.env.AGLIT_SDK_HTTP_BASE_URL ||
    (supervisorPort && /^\d+$/.test(supervisorPort) ? `http://127.0.0.1:${supervisorPort}` : undefined) ||
    (remoteAccessPort && /^\d+$/.test(remoteAccessPort) ? `http://127.0.0.1:${remoteAccessPort}` : undefined) ||
    (explicitPort && /^\d+$/.test(explicitPort) ? `http://127.0.0.1:${explicitPort}` : undefined) ||
    'http://127.0.0.1:49118';
  const normalized = normalizeHttpBaseUrl(configured);
  if (!normalized) throw new Error('Local SDK HTTP endpoint is invalid or non-local.');
  // Never guess another runtime or replay a mutation after an HTTP failure.
  return [normalized];
};

const callLocalHttp = async (
  request: IpcEnvelope['request'],
  timeoutMs: number,
  configPath: string
): Promise<unknown> => {
  const config = loadIpcConfig(configPath);
  const baseUrls = resolveHttpBaseUrls(configPath, config);
  if (baseUrls.length === 0) {
    throw new Error('Local SDK HTTP transport has no candidate base URLs.');
  }
  const authToken = config.token.trim();
  let lastError: unknown;
  for (const baseUrl of baseUrls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}${request.path}`, {
        method: request.method,
        headers: {
          'content-type': 'application/json',
          ...(authToken ? { [SDK_HTTP_AUTH_HEADER]: authToken } : {}),
          ...(request.headers ?? {}),
        },
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        signal: controller.signal,
      });
      const text = await response.text();
      const parsed = text ? JSON.parse(text) : null;
      if (!response.ok) {
        throw new Error(
          `Local SDK HTTP transport failed with HTTP ${response.status}: ${typeof parsed?.message === 'string' ? parsed.message : text}`
        );
      }
      return parsed;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Local SDK HTTP transport failed: ${String(lastError)}`);
};

/** The app credential for a request to the local app. Never sent to any other host. */
export const localAppRequestHeaders = (baseUrl: string): Record<string, string> => {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return {};
    return { [SDK_HTTP_AUTH_HEADER]: loadIpcConfig(resolveIpcConfigPath()).token.trim() };
  } catch {
    return {}; // The local app refuses and logs a request without its credential.
  }
};

/** Narrow authenticated read for connected Google Workspace credentials. */
export const readGoogleWorkspaceToken = async (scopes: string[], email?: string): Promise<unknown> => {
  const query = new URLSearchParams({ scopes: scopes.join(',') });
  if (email) query.set('email', email);
  const configPath = resolveIpcConfigPath();
  for (const baseUrl of resolveHttpBaseUrls(configPath)) {
    const endpoint = new URL(baseUrl);
    if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password) {
      throw new Error('Google token resolution requires an authenticated loopback runtime.');
    }
  }
  return callLocalHttp({ method: 'GET', path: `/oauth/google/workspace-token?${query}` }, 8_000, configPath);
};


class PersistentIpcConnection {
  private socket: net.Socket | null = null;
  private buffer = '';
  private readyPromise: Promise<void> | null = null;
  private readyResolve?: () => void;
  private readyReject?: (err: Error) => void;
  private connectTimeout?: NodeJS.Timeout;
  private handshakeTimeout?: NodeJS.Timeout;
  private config: LocalSdkIpcConfig;
  private pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }
  >();

  constructor(private configPath: string) {
    this.config = loadIpcConfig(configPath);
  }

  private clearConnectionTimers(): void {
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = undefined;
    }
    if (this.handshakeTimeout) {
      clearTimeout(this.handshakeTimeout);
      this.handshakeTimeout = undefined;
    }
  }

  private restart(): void {
    this.clearConnectionTimers();
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    if (this.readyReject) {
      this.readyReject(new Error('Local SDK IPC connection reset'));
    }
    this.readyPromise = null;
    this.readyResolve = undefined;
    this.readyReject = undefined;
  }

  private ensureConfig(): void {
    const latest = loadIpcConfig(this.configPath);
    if (latest.endpoint !== this.config.endpoint || latest.token !== this.config.token) {
      this.config = latest;
      this.restart();
    }
  }

  private ensureConnected(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.ensureConfig();

    if (!this.socket) {
      this.socket = net.createConnection(this.config.endpoint);
      // IMPORTANT:
      // Do NOT call socket.unref() here.
      //
      // These action tools are short-lived, but Node can exit even while there are unresolved
      // Promises if the only remaining "handles" are unref'd. That caused tools to terminate
      // immediately after sending the IPC request, returning only the first log line:
      //   "[runTool] Calling ..."
      //
      // We rely on the IPC socket to keep the event loop alive until the response arrives.
      this.socket.setEncoding('utf8');
      this.connectTimeout = setTimeout(() => {
        this.handleError(
          new Error(`Local SDK IPC connect timeout after ${IPC_CONNECT_TIMEOUT_MS}ms`)
        );
      }, IPC_CONNECT_TIMEOUT_MS);
      this.socket.on('connect', () => {
        this.clearConnectionTimers();
        this.sendHandshake();
      });
      this.socket.on('data', chunk => this.handleData(chunk));
      this.socket.on('error', err => this.handleError(err));
      this.socket.on('close', () => this.handleClose());
    }

    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    return this.readyPromise;
  }

  private sendHandshake(): void {
    if (!this.socket) return;
    this.handshakeTimeout = setTimeout(() => {
      this.handleError(
        new Error(`Local SDK IPC handshake timeout after ${IPC_HANDSHAKE_TIMEOUT_MS}ms`)
      );
    }, IPC_HANDSHAKE_TIMEOUT_MS);
    this.socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: this.config.token })}\n`);
  }

  private handleData(chunk: string | Buffer): void {
    const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    this.buffer += data;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: IpcResponse;
      try {
        parsed = JSON.parse(line) as IpcResponse;
      } catch (err) {
        this.handleError(err as Error);
        continue;
      }

      if ('type' in parsed && parsed.type === HANDSHAKE_TYPE) {
        if (this.handshakeTimeout) {
          clearTimeout(this.handshakeTimeout);
          this.handshakeTimeout = undefined;
        }
        if (parsed.ok) {
          this.readyResolve?.();
        } else {
          this.readyReject?.(new Error(parsed.error || 'Local SDK IPC handshake rejected'));
          this.restart();
        }
        continue;
      }

      const id = typeof (parsed as any).id === 'string' ? (parsed as any).id : '';
      if (!id) continue;

      const pending = this.pending.get(id);
      if (!pending) continue;

      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      this.pending.delete(id);

      if (!(parsed as any).ok) {
        pending.reject(new Error((parsed as any).error || 'Local SDK IPC error'));
        continue;
      }

      pending.resolve((parsed as any).result);
    }
  }

  private handleError(error: Error): void {
    if (this.readyReject) {
      this.readyReject(error);
    }
    for (const pending of this.pending.values()) {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.reject(error);
    }
    this.pending.clear();
    this.restart();
  }

  private handleClose(): void {
    this.handleError(new Error('Local SDK IPC connection closed'));
  }

  close(): void {
    this.handleError(new Error('Local SDK IPC connection closed by client'));
  }

  async send(payload: IpcEnvelope): Promise<unknown> {
    const attemptSend = async (): Promise<unknown> => {
      await this.ensureConnected();
      if (!this.socket) throw new Error('Local SDK IPC connection is not available');

      return await new Promise((resolve, reject) => {
        this.pending.set(payload.id, { resolve, reject });
        this.socket!.write(`${JSON.stringify(payload)}\n`);
      });
    };

    try {
      return await attemptSend();
    } catch (error) {
      // HMR / Electron restarts can leave a stale socket path briefly. One retry keeps the
      // action tools resilient without masking persistent failures.
      const message = error instanceof Error ? error.message : String(error);
      const retryable =
        /ECONNREFUSED/i.test(message) ||
        /ENOENT/i.test(message) ||
        /handshake/i.test(message) ||
        /connection closed/i.test(message);
      if (!retryable) {
        throw error;
      }
      this.restart();
      await sleep(150);
      return await attemptSend();
    }
  }
}

const connectionPool = new Map<string, PersistentIpcConnection>();
const getConnection = (configPath: string): PersistentIpcConnection => {
  if (!connectionPool.has(configPath)) {
    connectionPool.set(configPath, new PersistentIpcConnection(configPath));
  }
  return connectionPool.get(configPath)!;
};

const resetConnection = (configPath: string): void => {
  const existing = connectionPool.get(configPath);
  if (existing) {
    existing.close();
    connectionPool.delete(configPath);
  }
};

const closeAllConnections = (): void => {
  for (const [configPath, connection] of connectionPool.entries()) {
    try {
      connection.close();
    } catch {
      // Best-effort cleanup only.
    }
    connectionPool.delete(configPath);
  }
};

const SOCKET_RETRYABLE_PATTERNS = [
  /Local SDK IPC connection closed/i,
  /Local SDK IPC handshake/i,
  /Local SDK IPC connection reset/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /EPIPE/i,
  /ENOENT/i,
];
const SOCKET_RETRY_DELAYS_MS = [150, 350, 700];
const shouldRetrySocket = (message: string): boolean =>
  SOCKET_RETRYABLE_PATTERNS.some(pattern => pattern.test(message));

const callLocalSdkIpc = async (
  request: IpcEnvelope['request'],
  options?: { timeoutMs?: number; configPath?: string }
): Promise<unknown> => {
  const configPath = options?.configPath?.trim() || resolveIpcConfigPath();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS;
  if (useHttpTransport()) {
    return await callLocalHttp(request, timeoutMs, configPath);
  }
  if (!useIpcTransport()) {
    throw new Error(
      `Unsupported AGLIT_SDK_TRANSPORT=${process.env.AGLIT_SDK_TRANSPORT}. Use http (default) or explicitly opt into ipc.`
    );
  }
  const id =
    typeof (crypto as any).randomUUID === 'function'
      ? (crypto as any).randomUUID()
      : crypto.randomBytes(16).toString('hex');
  const payload = { id, request };
  const maxSocketAttempts = SOCKET_RETRY_DELAYS_MS.length + 1;

  for (let attempt = 1; attempt <= maxSocketAttempts; attempt += 1) {
    try {
      return await getConnection(configPath).send(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const canRetry = shouldRetrySocket(message) && attempt < maxSocketAttempts;
      if (!canRetry) {
        throw error;
      }

      resetConnection(configPath);
      await sleep(SOCKET_RETRY_DELAYS_MS[attempt - 1] ?? SOCKET_RETRY_DELAYS_MS.at(-1) ?? 300);
    }
  }

  throw new Error('Local SDK IPC retry attempts exhausted.');
};

/** Arguments type that includes the required x_aglit_ai_tool_reason field */
type ToolArguments = { x_aglit_ai_tool_reason: string } & Record<string, unknown>;

// Default tool timeout
const DEFAULT_IPC_TIMEOUT_MS = 20_000;
const MAX_IPC_TIMEOUT_MS = 5 * 60_000;
const DEFERRED_POLL_MIN_WAIT_MS = 15_000;
const DEFERRED_POLL_MAX_WAIT_MS = 90_000;
const DEFERRED_POLL_TIMEOUT_MS = 20_000;
const DEFERRED_POLL_INTERVALS_MS = [1500, 2200, 3000, 4200, 5500];

export type ToolRunRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  employeeId?: string;
  sessionId?: string;
  timeoutMs?: number;
  skipDeferredPolling?: boolean;
};

export type WebToolChildError = {
  toolName: string;
  message: string;
  occurredAt: string;
  action?: string;
  windowId?: string;
  tabId?: string;
};

export type WebToolCallTrace = {
  callId: string;
  toolName: string;
  status: 'success' | 'error';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  action?: string;
  windowId?: string;
  tabId?: string;
  reason?: string;
  argumentSummary?: Record<string, string | number | boolean | null>;
  error?: string;
};

export type WebToolRecoveryCallTrace = {
  callId: string;
  toolName: string;
  status: 'success' | 'error';
  durationMs: number;
  action?: string;
  windowId?: string;
  tabId?: string;
  error?: string;
};

export type PersistedWebToolRecoveryContext = {
  version: 1;
  kind: 'web-tool-recovery';
  platform: 'web';
  customToolId: string;
  employeeId: string;
  sessionId: string;
  windowId?: string;
  tabId?: string;
  continuationHint: string;
  childToolErrors: WebToolChildError[];
  recentToolCalls: WebToolRecoveryCallTrace[];
  lastFailedCall?: WebToolRecoveryCallTrace;
  observedToolNames: string[];
};

export type WebToolRecoveryContextFileRef = {
  sessionPath: string;
  absolutePath: string;
};

export type WebToolOutputFileRef = {
  sessionPath: string;
  absolutePath: string;
};

type WebToolExecutionState = {
  windowId?: string;
  tabId?: string;
  childToolErrors: WebToolChildError[];
  recentToolCalls: WebToolCallTrace[];
};

const webToolExecutionState: WebToolExecutionState = {
  childToolErrors: [],
  recentToolCalls: [],
};
let hasSeededExecutionStateFromInput = false;

type BrowserToolLaneState = {
  tail: Promise<void>;
  cooldownUntilMs: number;
};
const browserToolLanes = new Map<string, BrowserToolLaneState>();

const MAX_CHILD_TOOL_ERRORS = 8;
const MAX_RECENT_TOOL_CALLS = 8;
const BROWSER_LANE_DEFAULT_COOLDOWN_MS = 2_500;
const BROWSER_LANE_MIN_COOLDOWN_MS = 1_200;
const BROWSER_LANE_MAX_COOLDOWN_MS = 15_000;
const BROWSER_LANE_TIMEOUT_PATTERN = /timeout after (\d+)ms/i;
const BROWSER_LANE_CONTENTION_PATTERN =
  /busy with another debugger operation|another debugger operation|debugger operation in progress|local sdk ipc timeout|native messaging timeout|timed out|connection closed/i;
const BROWSER_LANE_RETRYABLE_ACTIONS = new Set([
  'execute_javascript',
  'query_dom',
  'view',
  'list_tabs',
  'list_windows',
  'get_current_url',
  'get_page_title',
  'get_selected_text',
]);
const BROWSER_LANE_DEBUG =
  process.env.AGLIT_BROWSER_LANE_DEBUG === '1' || process.env.AGLIT_BROWSER_LANE_DEBUG === 'true';
const TRACE_ARG_KEYS = [
  'action',
  'windowId',
  'tabId',
  'url',
  'selector',
  'filePath',
  'file_path',
  'path',
  'appId',
  'query',
  'streamId',
  'timeout',
] as const;

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toNonEmptyIdentifier = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return undefined;
};

const buildBrowserToolLaneKey = (sessionId: string, args: Record<string, unknown>): string => {
  const browserProfileId = toNonEmptyIdentifier(args.browserProfileId);
  const tabId = toNonEmptyIdentifier(args.tabId);
  if (browserProfileId && tabId) return `profile:${browserProfileId}:tab:${tabId}`;
  if (tabId) return `${sessionId}:tab:${tabId}`;
  const windowId = toNonEmptyIdentifier(args.windowId);
  if (browserProfileId && windowId) return `profile:${browserProfileId}:window:${windowId}`;
  if (windowId) return `${sessionId}:window:${windowId}`;
  if (browserProfileId) return `profile:${browserProfileId}:global`;
  return `${sessionId}:global`;
};

const acquireBrowserToolLane = async (
  laneKey: string,
  context?: { toolName?: string; action?: string; sessionId?: string }
): Promise<{ lane: BrowserToolLaneState; release: () => void }> => {
  const lane = browserToolLanes.get(laneKey) ?? {
    tail: Promise.resolve(),
    cooldownUntilMs: 0,
  };
  browserToolLanes.set(laneKey, lane);

  const prior = lane.tail.catch(() => undefined);
  let released = false;
  let release!: () => void;
  lane.tail = new Promise<void>(resolve => {
    release = () => {
      if (released) return;
      released = true;
      resolve();
    };
  });

  const queuedAtMs = Date.now();
  await prior;
  const queueWaitMs = Date.now() - queuedAtMs;
  if (queueWaitMs >= 150 || BROWSER_LANE_DEBUG) {
    console.warn(
      `[WebToolRuntime] browser_lane_acquired lane=${laneKey} waitMs=${queueWaitMs} tool=${
        context?.toolName || 'unknown'
      } action=${context?.action || 'unknown'} session=${context?.sessionId || 'unknown'}`
    );
  }
  const cooldownWaitMs = lane.cooldownUntilMs - Date.now();
  if (cooldownWaitMs > 0) {
    console.warn(
      `[WebToolRuntime] browser_lane_cooldown_wait lane=${laneKey} waitMs=${cooldownWaitMs} tool=${
        context?.toolName || 'unknown'
      } action=${context?.action || 'unknown'} session=${context?.sessionId || 'unknown'}`
    );
    await sleep(cooldownWaitMs);
  }

  return { lane, release };
};

const applyBrowserToolLaneCooldown = (
  lane: BrowserToolLaneState,
  errorMessage: string
): number | null => {
  if (!BROWSER_LANE_CONTENTION_PATTERN.test(errorMessage)) {
    return null;
  }
  const timeoutMatch = errorMessage.match(BROWSER_LANE_TIMEOUT_PATTERN);
  const timeoutMs = timeoutMatch ? Number(timeoutMatch[1]) : Number.NaN;
  const derivedCooldownMs = Number.isFinite(timeoutMs)
    ? Math.max(BROWSER_LANE_MIN_COOLDOWN_MS, Math.floor(timeoutMs * 0.35))
    : BROWSER_LANE_DEFAULT_COOLDOWN_MS;
  const cooldownMs = Math.min(BROWSER_LANE_MAX_COOLDOWN_MS, derivedCooldownMs);
  lane.cooldownUntilMs = Math.max(lane.cooldownUntilMs, Date.now() + cooldownMs);
  return cooldownMs;
};

const shouldRetryBrowserLaneAction = (
  _request: { toolName: string },
  _action: string | undefined,
  _errorMessage: string
): boolean => false; // Native mutations must never be replayed after uncertain completion.

const deriveCustomToolIdFromCwd = (): string | undefined => {
  try {
    const cwdName = path.basename(process.cwd()).trim();
    if (/^(custom[_-]|seed_custom[_-])/i.test(cwdName)) {
      return cwdName;
    }
  } catch {
    // Fall back to env-derived IDs when cwd inspection fails.
  }
  return undefined;
};

const isAbsolutePathPortable = (value: string): boolean =>
  path.isAbsolute(value) || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\');

const hasUriScheme = (value: string): boolean => /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value);

const isLikelyUri = (value: string): boolean =>
  hasUriScheme(value) && !/^[a-zA-Z]:[\\/]/.test(value);

const normalizeFileUri = (value: string): string => {
  if (!/^file:\/\//i.test(value)) return value;
  try {
    return fileURLToPath(value);
  } catch {
    return value;
  }
};

const expandHomePath = (value: string): string => {
  if (value === '~') return os.homedir();
  if (value.startsWith(`~${path.sep}`) || value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
};

const pathExistsAsFile = (value: string): boolean => {
  try {
    return fs.statSync(value).isFile();
  } catch {
    return false;
  }
};

const resolveSessionRootPath = (): string | undefined => {
  const userDataPath = toNonEmptyString(process.env.AGLIT_USER_DATA_PATH);
  const sessionId =
    toNonEmptyString(process.env.AGLIT_SESSION_ID) ||
    toNonEmptyString(process.env.SESSION_ID) ||
    toNonEmptyString(process.env.SESSION);
  const employeeId =
    toNonEmptyString(process.env.AGLIT_EMPLOYEE_ID) ||
    toNonEmptyString(process.env.EMPLOYEE_ID) ||
    'root-agent';
  if (!userDataPath || !sessionId) return undefined;
  return path.join(userDataPath, 'agents', employeeId, 'sessions', sessionId);
};

const resolveBrowserSelectFilePath = (filePath: string): string => {
  const inputPath = expandHomePath(normalizeFileUri(filePath.trim()));
  if (!inputPath) return filePath;
  if (isLikelyUri(inputPath)) return inputPath;
  if (isAbsolutePathPortable(inputPath)) return inputPath;

  const sessionRoot = resolveSessionRootPath();
  const cwd = process.cwd();
  const candidatePaths = [
    ...(sessionRoot ? [path.resolve(sessionRoot, inputPath)] : []),
    path.resolve(cwd, inputPath),
  ];
  const uniqueCandidates = Array.from(new Set(candidatePaths));
  for (const candidate of uniqueCandidates) {
    if (pathExistsAsFile(candidate)) {
      return candidate;
    }
  }

  // Best effort fallback when file does not exist yet (e.g. race with writer).
  if (sessionRoot) {
    return path.resolve(sessionRoot, inputPath);
  }
  return path.resolve(cwd, inputPath);
};

const normalizeBrowserSelectFileArgs = (toolName: string, args: Record<string, unknown>): void => {
  if (toolName !== 'p1_browser_use') return;
  if (toNonEmptyString(args.action) !== 'select_file') return;
  const filePath = toNonEmptyString(args.filePath);
  if (!filePath) return;
  args.filePath = resolveBrowserSelectFilePath(filePath);
};

export const resolveBrowserSelectFilePathForTest = resolveBrowserSelectFilePath;

const setWindowId = (value: unknown): void => {
  const resolved = toNonEmptyIdentifier(value);
  if (resolved) {
    webToolExecutionState.windowId = resolved;
  }
};

const setTabId = (value: unknown): void => {
  const resolved = toNonEmptyIdentifier(value);
  if (resolved) {
    webToolExecutionState.tabId = resolved;
  }
};

const seedExecutionStateFromToolInput = (): void => {
  if (hasSeededExecutionStateFromInput) return;
  hasSeededExecutionStateFromInput = true;
  try {
    const input = resolveToolInput({ requireAction: false });
    const seededWindowIdRaw = toNonEmptyIdentifier((input as Record<string, unknown>).windowId);
    const seededWindowId = isSyntheticBrowserWindowId(seededWindowIdRaw)
      ? undefined
      : seededWindowIdRaw;
    const seededTabId = toNonEmptyIdentifier((input as Record<string, unknown>).tabId);
    if (seededWindowId) {
      webToolExecutionState.windowId = seededWindowId;
    }
    if (seededTabId) {
      webToolExecutionState.tabId = seededTabId;
    }
  } catch {
    // Best-effort seeding only.
  }
};

const clearTabId = (): void => {
  delete webToolExecutionState.tabId;
};

const isSyntheticBrowserWindowId = (value: unknown): boolean => {
  const normalized = toNonEmptyIdentifier(value);
  return Boolean(
    normalized &&
    (/^web-auto-/i.test(normalized) ||
      /^browser-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized))
  );
};

const trackWindowIdFromArgs = (args: Record<string, unknown>): void => {
  setTabId(args.tabId);
};

const TAB_REQUIRED_BROWSER_ACTIONS = new Set<string>([
  'execute_javascript',
  'query_dom',
  'add_script',
  'update_script',
  'start_recording_actions',
  'stop_recording_actions',
  'close_tab',
  'switch_tab',
  'click',
  'type',
  'scroll',
  'type_text',
  'view',
  'view_logs',
  'view_assets',
  'select_file',
  'download_file',
  'check_download_progress',
]);

const browserActionRequiresTabId = (action?: string): boolean =>
  Boolean(action && TAB_REQUIRED_BROWSER_ACTIONS.has(action));

const extractBrowserTargetFromPayload = (
  payload: unknown
): { windowId?: string; tabId?: string } => {
  if (!payload || typeof payload !== 'object') return {};

  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  const priorityKeys = [
    'targetWindowId',
    'targetTabId',
    'windowId',
    'tabId',
    'window',
    'windows',
    'result',
    '_meta',
    'data',
  ];
  let scanned = 0;
  const maxScanned = 96;

  while (queue.length > 0 && scanned < maxScanned) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    scanned += 1;

    if (Array.isArray(current)) {
      for (const entry of current) {
        queue.push(entry);
      }
      continue;
    }

    const record = current as Record<string, unknown>;
    const explicitTargetWindowId = toNonEmptyIdentifier(record.targetWindowId);
    const explicitTargetTabId = toNonEmptyIdentifier(record.targetTabId);
    const explicitWindowId = toNonEmptyIdentifier(record.windowId);
    const explicitTabId = toNonEmptyIdentifier(record.tabId);
    if (explicitTargetWindowId || explicitTargetTabId || explicitWindowId || explicitTabId) {
      return {
        ...(explicitTargetWindowId || explicitWindowId
          ? { windowId: explicitTargetWindowId || explicitWindowId }
          : {}),
        ...(explicitTargetTabId || explicitTabId
          ? { tabId: explicitTargetTabId || explicitTabId }
          : {}),
      };
    }

    for (const key of priorityKeys) {
      if (record[key] !== undefined) {
        queue.push(record[key]);
      }
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') {
        queue.push(value);
      }
    }
  }

  return {};
};

const appendChildToolError = (
  toolName: string,
  args: Record<string, unknown>,
  error: unknown
): void => {
  const message = error instanceof Error ? error.message : String(error);
  const action = toNonEmptyString(args.action);
  const tabId = toNonEmptyIdentifier(args.tabId);
  const entry: WebToolChildError = {
    toolName,
    message,
    occurredAt: new Date().toISOString(),
    ...(action ? { action } : {}),
    ...(tabId ? { tabId } : {}),
  };
  webToolExecutionState.childToolErrors.push(entry);
  if (webToolExecutionState.childToolErrors.length > MAX_CHILD_TOOL_ERRORS) {
    webToolExecutionState.childToolErrors.shift();
  }
};

const sanitizeTraceArgValue = (value: unknown): string | number | boolean | null | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    return trimmed.length > 200 ? `${trimmed.slice(0, 200)}...` : trimmed;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return undefined;
};

const buildTraceArgumentSummary = (
  args: Record<string, unknown>
): Record<string, string | number | boolean | null> | undefined => {
  const summary: Record<string, string | number | boolean | null> = {};
  for (const key of TRACE_ARG_KEYS) {
    const value = sanitizeTraceArgValue(args[key]);
    if (value !== undefined) {
      summary[key] = value;
    }
  }
  return Object.keys(summary).length > 0 ? summary : undefined;
};

const appendToolCallTrace = (trace: WebToolCallTrace): void => {
  webToolExecutionState.recentToolCalls.push(trace);
  if (webToolExecutionState.recentToolCalls.length > MAX_RECENT_TOOL_CALLS) {
    webToolExecutionState.recentToolCalls.shift();
  }
};

const compactRecoveryCallTrace = (trace: WebToolCallTrace): WebToolRecoveryCallTrace => ({
  callId: trace.callId,
  toolName: trace.toolName,
  status: trace.status,
  durationMs: trace.durationMs,
  ...(trace.action ? { action: trace.action } : {}),
  ...(trace.windowId ? { windowId: trace.windowId } : {}),
  ...(trace.tabId ? { tabId: trace.tabId } : {}),
  ...(trace.status === 'error' && trace.error ? { error: trace.error.slice(0, 240) } : {}),
});

const buildContinuationHint = (_windowId?: string, tabId?: string): string => {
  if (tabId) {
    return `View tab ${tabId}; retry the failed step.`;
  }
  return 'Fix the error; retry.';
};

const buildBrowserFallbackHint = (_windowId?: string, tabId?: string): string => {
  const target = tabId ? `tab ${tabId}` : 'the current tab';
  return `View ${target}; check status. If idle, click enabled Send/Run once. Never click Stop/loading.`;
};

type WebToolAuthProfile = {
  loginUrl?: string;
  adminHint: string;
};

const DEFAULT_ADMIN_HINT =
  'Your workspace may require an admin to approve this OAuth app/scopes before automation can continue.';

const WEB_TOOL_AUTH_PROFILES: Array<{ key: string; profile: WebToolAuthProfile }> = [
  {
    key: 'google',
    profile: { loginUrl: 'https://accounts.google.com/', adminHint: DEFAULT_ADMIN_HINT },
  },
  {
    key: 'facebook',
    profile: {
      loginUrl: 'https://www.facebook.com/login/',
      adminHint: 'A Meta business admin may need to approve app access or requested permissions.',
    },
  },
  {
    key: 'instagram',
    profile: {
      loginUrl: 'https://www.instagram.com/accounts/login/',
      adminHint: 'A Meta business admin may need to approve app access or requested permissions.',
    },
  },
  {
    key: 'threads',
    profile: {
      loginUrl: 'https://www.threads.net/login',
      adminHint: 'A Meta business admin may need to approve app access or requested permissions.',
    },
  },
  {
    key: 'microsoft',
    profile: {
      loginUrl: 'https://login.microsoftonline.com/',
      adminHint: 'A Microsoft Entra/365 admin may need to grant tenant consent for this app.',
    },
  },
  {
    key: 'slack',
    profile: {
      loginUrl: 'https://slack.com/signin',
      adminHint: 'A Slack workspace admin may need to approve app installation/scopes.',
    },
  },
  {
    key: 'notion',
    profile: {
      loginUrl: 'https://www.notion.so/login',
      adminHint: 'A Notion workspace admin may need to approve the integration permissions.',
    },
  },
  {
    key: 'jira',
    profile: {
      loginUrl: 'https://id.atlassian.com/login',
      adminHint: 'An Atlassian org/site admin may need to approve Jira app access/scopes.',
    },
  },
  {
    key: 'confluence',
    profile: {
      loginUrl: 'https://id.atlassian.com/login',
      adminHint: 'An Atlassian org/site admin may need to approve Confluence app access/scopes.',
    },
  },
  {
    key: 'asana',
    profile: {
      loginUrl: 'https://app.asana.com/-/login',
      adminHint: 'An Asana workspace admin may need to allow this app/scopes.',
    },
  },
  {
    key: 'hubspot',
    profile: {
      loginUrl: 'https://app.hubspot.com/login',
      adminHint: 'A HubSpot super admin may need to approve this app and requested scopes.',
    },
  },
  {
    key: 'quickbooks',
    profile: {
      loginUrl: 'https://accounts.intuit.com/',
      adminHint: 'An Intuit company admin may need to authorize this app for the company.',
    },
  },
  {
    key: 'dropbox',
    profile: {
      loginUrl: 'https://www.dropbox.com/login',
      adminHint: 'A Dropbox team admin may need to approve this app/scopes.',
    },
  },
  {
    key: 'box',
    profile: {
      loginUrl: 'https://account.box.com/login',
      adminHint: 'A Box enterprise admin may need to approve this app in Admin Console.',
    },
  },
  {
    key: 'github',
    profile: {
      loginUrl: 'https://github.com/login',
      adminHint: 'A GitHub org admin may need to approve OAuth app access for this org.',
    },
  },
];

const AUTH_REQUIRED_PATTERN =
  /\b(not[_\s-]?logged[_\s-]?in(?:[_\s-]?or[_\s-]?blocked)?|login required|sign in|oauth|auth required|authentication required|missing oauth configuration|requires oauth|unauthorized|not authorized|forbidden)\b/i;
const ADMIN_REQUIRED_PATTERN =
  /\b(contact your admin|ask your admin|admin consent|administrator approval|workspace admin|org admin|tenant consent|not authorized by your organization|app is blocked)\b/i;

const looksLikeHttpUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value.trim());

const resolveAuthProfileForTool = (toolId: string): WebToolAuthProfile => {
  const lower = toolId.toLowerCase();
  for (const entry of WEB_TOOL_AUTH_PROFILES) {
    if (lower.includes(entry.key)) {
      return entry.profile;
    }
  }
  return {
    adminHint: DEFAULT_ADMIN_HINT,
  };
};

const buildAuthBrowserFallbackHint = (tabId?: string): string => {
  const target = tabId ? `tabId="${tabId}"` : 'the current provider tab';
  return `LLM fallback: use p1_browser_use on ${target} to continue login/recovery in-place instead of restarting the flow.`;
};

const applyAuthFailureHints = (
  normalized: Record<string, unknown>,
  toolId: string,
  tabId?: string
): void => {
  // Infrastructure failures are not missing user consent. Never invent a login
  // URL or ask the user to authenticate when the connector route is unavailable.
  if (normalized.reason === 'google_oauth_service_unavailable') return;
  const sourceText = [
    toNonEmptyString(normalized.error),
    toNonEmptyString(normalized.response),
    toNonEmptyString(normalized.reason),
    normalized.data && typeof normalized.data === 'object'
      ? toNonEmptyString((normalized.data as Record<string, unknown>).error)
      : undefined,
  ]
    .filter(Boolean)
    .join('\n');

  if (!AUTH_REQUIRED_PATTERN.test(sourceText)) {
    return;
  }

  const adminRequired = ADMIN_REQUIRED_PATTERN.test(sourceText);
  const profile = resolveAuthProfileForTool(toolId);
  const browserFallbackHint = tabId
    ? buildAuthBrowserFallbackHint(tabId)
    : 'Use p1_browser_use to open the returned authorization URL; no provider tab has been identified.';
  const actionHint = adminRequired
    ? profile.adminHint
    : tabId
      ? 'Continue authorization in the existing provider tab.'
      : 'Open the returned authorization URL in a new browser tab and complete authorization.';

  normalized.needsUserAction = true;
  normalized.reason = adminRequired ? 'admin_action_required' : 'oauth_required';
  normalized.ready = false;
  const oauthUrl =
    normalized.data && typeof normalized.data === 'object'
      ? (normalized.data as Record<string, unknown>).oauthUrl
      : undefined;
  if (!looksLikeHttpUrl(normalized.url)) {
    if (looksLikeHttpUrl(oauthUrl)) normalized.url = oauthUrl;
    else if (profile.loginUrl) normalized.url = profile.loginUrl;
  }
  normalized.browserFallbackHint = browserFallbackHint;
  normalized.nextStepHint = `${actionHint} ${browserFallbackHint}`;

  const existingError = toNonEmptyString(normalized.error);
  const authSummary = `${actionHint}\n${browserFallbackHint}`;
  if (existingError && !existingError.includes(browserFallbackHint)) {
    normalized.error = `${existingError}\n${authSummary}`;
  } else if (!existingError && toNonEmptyString(sourceText)) {
    normalized.error = `${toNonEmptyString(sourceText)}\n${authSummary}`;
  }
};

export const getWebToolRuntimeState = (): {
  windowId?: string;
  tabId?: string;
  childToolErrors: WebToolChildError[];
  recentToolCalls: WebToolCallTrace[];
} => ({
  ...(webToolExecutionState.windowId ? { windowId: webToolExecutionState.windowId } : {}),
  ...(webToolExecutionState.tabId ? { tabId: webToolExecutionState.tabId } : {}),
  childToolErrors: [...webToolExecutionState.childToolErrors],
  recentToolCalls: [...webToolExecutionState.recentToolCalls],
});

export const resetWebToolRuntimeState = (): void => {
  delete webToolExecutionState.windowId;
  delete webToolExecutionState.tabId;
  webToolExecutionState.childToolErrors.length = 0;
  webToolExecutionState.recentToolCalls.length = 0;
  hasSeededExecutionStateFromInput = false;
};

const resolveCustomToolId = (): string => {
  return (
    deriveCustomToolIdFromCwd() ||
    process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID ||
    process.env.CUSTOM_TOOL_ID ||
    process.env.AGLIT_TOOL_ID ||
    process.env.CUSTOM_TOOL_SCRIPT ||
    'unknown-web-tool'
  );
};

const toPosixPath = (value: string): string => value.split(path.sep).join('/');

const buildRecoveryContext = (
  resolvedWindowId: string | undefined,
  resolvedTabId: string | undefined,
  continuationHint: string
): PersistedWebToolRecoveryContext => {
  const recentToolCalls = webToolExecutionState.recentToolCalls.map(compactRecoveryCallTrace);
  const lastFailedCall = [...recentToolCalls].reverse().find(call => call.status === 'error');
  const observedToolNames = Array.from(new Set(recentToolCalls.map(call => call.toolName)));
  return {
    version: 1,
    kind: 'web-tool-recovery',
    platform: 'web',
    customToolId: resolveCustomToolId(),
    employeeId: resolveEmployeeId(),
    sessionId: resolveSessionId('web-app-tool'),
    ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
    ...(resolvedTabId ? { tabId: resolvedTabId } : {}),
    continuationHint,
    childToolErrors: [...webToolExecutionState.childToolErrors],
    recentToolCalls,
    ...(lastFailedCall ? { lastFailedCall } : {}),
    observedToolNames,
  };
};

const persistRecoveryContext = (
  context: PersistedWebToolRecoveryContext
): WebToolRecoveryContextFileRef | undefined => {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.trim();
  const sessionId =
    process.env.AGLIT_SESSION_ID?.trim() ||
    process.env.SESSION_ID?.trim() ||
    process.env.SESSION?.trim();
  const employeeId =
    process.env.AGLIT_EMPLOYEE_ID?.trim() || process.env.EMPLOYEE_ID?.trim() || 'root-agent';

  if (!userDataPath || !sessionId) {
    return undefined;
  }

  const fileName = `recovery-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}.json`;
  const relativePath = path.join('artifacts', 'web-tool-recovery', fileName);
  const absolutePath = path.join(
    userDataPath,
    'agents',
    employeeId,
    'sessions',
    sessionId,
    relativePath
  );

  try {
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, `${JSON.stringify(context, null, 2)}\n`, 'utf8');
    return {
      sessionPath: toPosixPath(path.join('agents', employeeId, 'sessions', sessionId, relativePath)),
      absolutePath,
    };
  } catch {
    return undefined;
  }
};

const persistFullToolOutput = (
  output: Record<string, unknown>
): WebToolOutputFileRef | undefined => {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.trim();
  const sessionId =
    process.env.AGLIT_SESSION_ID?.trim() ||
    process.env.SESSION_ID?.trim() ||
    process.env.SESSION?.trim();
  const employeeId =
    process.env.AGLIT_EMPLOYEE_ID?.trim() || process.env.EMPLOYEE_ID?.trim() || 'root-agent';

  if (!userDataPath || !sessionId) {
    return undefined;
  }

  const fileName = `output-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}.json`;
  const relativePath = path.join('artifacts', 'web-tool-output', fileName);
  const absolutePath = path.join(
    userDataPath,
    'agents',
    employeeId,
    'sessions',
    sessionId,
    relativePath
  );

  try {
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    return {
      sessionPath: toPosixPath(path.join('agents', employeeId, 'sessions', sessionId, relativePath)),
      absolutePath,
    };
  } catch {
    return undefined;
  }
};

const estimateJsonSize = (value: unknown): number => {
  try {
    return JSON.stringify(value).length;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
};

const looksVerbosePayload = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (estimateJsonSize(record) > 3000) return true;
  for (const [key, field] of Object.entries(record)) {
    if (typeof field === 'string' && field.length > 1200) return true;
    if (Array.isArray(field) && field.length > 15) return true;
    if (key === 'debugArtifacts' || key === 'imageUrls' || key === 'candidates') return true;
  }
  return false;
};

const truncateString = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
};

const compactNewsData = (
  dataRecord: Record<string, unknown>
): Record<string, unknown> | undefined => {
  const rawHeadlines = Array.isArray(dataRecord.headlines) ? dataRecord.headlines : undefined;
  const rawArticles = Array.isArray(dataRecord.articles) ? dataRecord.articles : undefined;
  if (!rawHeadlines && !rawArticles) return undefined;

  const compact: Record<string, unknown> = {};
  const scalarKeys = [
    'fetchedAt',
    'pageUrl',
    'pageTitle',
    'headlineCount',
    'articleCount',
    'extractionMethod',
    'error',
  ] as const;
  for (const key of scalarKeys) {
    if (dataRecord[key] !== undefined) {
      compact[key] = dataRecord[key];
    }
  }

  if (rawHeadlines) {
    const headlines = rawHeadlines
      .slice(0, 15)
      .map((entry: unknown) => {
        if (!entry || typeof entry !== 'object') return null;
        const record = entry as Record<string, unknown>;
        return {
          ...(typeof record.articleId === 'string' ? { articleId: record.articleId } : {}),
          ...(truncateString(record.title, 320)
            ? { title: truncateString(record.title, 320) }
            : {}),
          ...(typeof record.url === 'string' ? { url: record.url } : {}),
        };
      })
      .filter((entry): entry is Record<string, unknown> => Boolean(entry));
    compact.headlines = headlines;
  }

  if (rawArticles) {
    const articles = rawArticles
      .slice(0, 5)
      .map((entry: unknown) => {
        if (!entry || typeof entry !== 'object') return null;
        const record = entry as Record<string, unknown>;
        return {
          ...(typeof record.articleId === 'string' ? { articleId: record.articleId } : {}),
          ...(truncateString(record.title, 320)
            ? { title: truncateString(record.title, 320) }
            : {}),
          ...(typeof record.url === 'string' ? { url: record.url } : {}),
          ...(truncateString(record.byline, 220)
            ? { byline: truncateString(record.byline, 220) }
            : {}),
          ...(typeof record.publishedAt === 'string' ? { publishedAt: record.publishedAt } : {}),
          ...(typeof record.paragraphCount === 'number'
            ? { paragraphCount: record.paragraphCount }
            : {}),
          ...(truncateString(record.summary, 800)
            ? { summary: truncateString(record.summary, 800) }
            : {}),
          ...(truncateString(record.content, 3000)
            ? { content: truncateString(record.content, 3000) }
            : {}),
        };
      })
      .filter((entry): entry is Record<string, unknown> => Boolean(entry));
    compact.articles = articles;
  }

  return compact;
};

const toCompactToolOutput = (
  normalized: Record<string, unknown>,
  outputFile?: WebToolOutputFileRef
): Record<string, unknown> => {
  const compact: Record<string, unknown> = {};
  const keepKeys = [
    'success',
    'action',
    'status',
    'response',
    'attachments',
    'error',
    'prompt',
    'query',
    'url',
    'title',
    'windowId',
    'tabId',
    'appId',
    'view',
    'debugHint',
    'needsUserAction',
    'reason',
    'ready',
    'capturePath',
    'screenshotPath',
    'downloadedImagePath',
    'downloadedVideoPath',
    'downloadedAudioPath',
    'downloadedMusicPath',
    'continuationHint',
    'browserFallbackHint',
    'nextStepHint',
    'recoveryContextFile',
    'localWorkbook',
    'recovery',
  ] as const;
  for (const key of keepKeys) {
    if (normalized[key] !== undefined) {
      compact[key] = normalized[key];
    }
  }

  // Explicit presentation survives response compaction. Without it the caller
  // guesses from url and may render a Sheet link as a generic file attachment.
  const previewPayload = boundedPreviewPayload(normalized.previewPayload);
  if (previewPayload) compact.previewPayload = previewPayload;

  if (Array.isArray(normalized.childToolErrors)) {
    compact.childToolErrors = (normalized.childToolErrors as unknown[]).slice(-3);
  }

  const data = normalized.data;
  if (data && typeof data === 'object') {
    const dataRecord = data as Record<string, unknown>;
    const downloadedResult =
      dataRecord.downloadedResult && typeof dataRecord.downloadedResult === 'object'
        ? (dataRecord.downloadedResult as Record<string, unknown>)
        : undefined;
    const downloadedFilePath =
      (typeof dataRecord.downloadedImagePath === 'string' && dataRecord.downloadedImagePath) ||
      (typeof dataRecord.downloadedVideoPath === 'string' && dataRecord.downloadedVideoPath) ||
      (typeof dataRecord.downloadedAudioPath === 'string' && dataRecord.downloadedAudioPath) ||
      (typeof dataRecord.downloadedMusicPath === 'string' && dataRecord.downloadedMusicPath) ||
      (typeof downloadedResult?.filePath === 'string' ? downloadedResult.filePath : undefined);
    if (downloadedFilePath) {
      compact.downloadedFilePath = downloadedFilePath;
    }

    if (!looksVerbosePayload(dataRecord)) {
      compact.data = dataRecord;
    } else {
      const compactedNewsData = compactNewsData(dataRecord);
      const resultSummary = Object.fromEntries(
        ['documentId', 'presentationId', 'spreadsheetId', 'liveViewUrl', 'proofCapture', 'count']
          .filter(key => dataRecord[key] !== undefined)
          .map(key => [key, dataRecord[key]])
      );
      if (compactedNewsData) {
        compact.data = compactedNewsData;
      } else if (dataRecord.api && typeof dataRecord.api === 'object') {
        // Preserve API verification separately from browser proof. Large readbacks
        // remain in outputFile, while bounded responses are available inline.
        const api = dataRecord.api as Record<string, unknown>;
        const response = api.response;
        compact.data = {
          ...resultSummary,
          api: {
            ...(api.meta ? { meta: api.meta } : {}),
            ...(estimateJsonSize(response) <= 3000
              ? { response }
              : { responseTruncated: true, responseFile: outputFile?.sessionPath }),
          },
        };
      } else if (Object.keys(resultSummary).length > 0) {
        compact.data = { ...resultSummary, responseTruncated: true,
          responseFile: outputFile?.sessionPath };
      }
    }
  }

  if (outputFile) {
    compact.outputFile = outputFile;
  }
  return compact;
};

export const finalizeWebToolOutput = <T extends object>(
  output: T
): T & {
  tabId?: string;
  childToolErrors?: WebToolChildError[];
  continuationHint?: string;
  browserFallbackHint?: string;
  nextStepHint?: string;
  recoveryContextFile?: WebToolRecoveryContextFileRef;
  outputFile?: WebToolOutputFileRef;
  downloadedFilePath?: string;
} => {
  const normalized: Record<string, unknown> = { ...(output as Record<string, unknown>) };
  const outputTabId = toNonEmptyIdentifier(normalized.tabId);
  const resolvedTabId = outputTabId;
  const embeddedDataError =
    normalized.data && typeof normalized.data === 'object'
      ? toNonEmptyString((normalized.data as Record<string, unknown>).error)
      : undefined;
  const hasFailureSignal =
    normalized.success === false ||
    Boolean(toNonEmptyString(normalized.error)) ||
    Boolean(embeddedDataError);
  const customToolId = resolveCustomToolId();

  if (Object.prototype.hasOwnProperty.call(normalized, 'windowId')) {
    delete normalized.windowId;
  }
  if (resolvedTabId) {
    normalized.tabId = resolvedTabId;
  }

  if (webToolExecutionState.childToolErrors.length > 0) {
    normalized.childToolErrors = [...webToolExecutionState.childToolErrors];
    if (!toNonEmptyString(normalized.continuationHint)) {
      normalized.continuationHint = buildContinuationHint(undefined, resolvedTabId);
    }
    if (!toNonEmptyString(normalized.browserFallbackHint)) {
      normalized.browserFallbackHint = buildBrowserFallbackHint(undefined, resolvedTabId);
    }

    const latest =
      webToolExecutionState.childToolErrors[webToolExecutionState.childToolErrors.length - 1];
    const latestTabId = latest.tabId || resolvedTabId;
    const latestAction = latest.action ? ` (${latest.action})` : '';
    const childSummary = `Child tool failure: ${latest.toolName}${latestAction}${latestTabId ? ` on tabId="${latestTabId}"` : ''}: ${latest.message}`;
    const existingError = toNonEmptyString(normalized.error);
    if (existingError && !existingError.includes('Child tool failure:')) {
      normalized.error = `${existingError}\n${childSummary}`;
    } else if (!existingError && normalized.success === false) {
      normalized.error = childSummary;
    }
    applyAuthFailureHints(normalized, customToolId, latestTabId || resolvedTabId);
  } else if (hasFailureSignal) {
    applyAuthFailureHints(normalized, customToolId, resolvedTabId);
    if (!toNonEmptyString(normalized.continuationHint)) {
      normalized.continuationHint = buildContinuationHint(undefined, resolvedTabId);
    }
  }

  const shouldPersistRecoveryContext =
    webToolExecutionState.childToolErrors.length > 0 ||
    hasFailureSignal ||
    normalized.needsUserAction === true ||
    normalized.ready === false ||
    Boolean(toNonEmptyString(normalized.continuationHint)) ||
    Boolean(toNonEmptyString(normalized.browserFallbackHint)) ||
    Boolean(toNonEmptyString(normalized.nextStepHint));
  if (shouldPersistRecoveryContext) {
    const recoveryContext = buildRecoveryContext(
      undefined,
      resolvedTabId,
      (normalized.continuationHint as string | undefined) ||
        buildContinuationHint(undefined, resolvedTabId)
    );
    const recoveryContextFile = persistRecoveryContext(recoveryContext);
    if (recoveryContextFile) {
      normalized.recoveryContextFile = recoveryContextFile;
    }
  }

  const outputFile = persistFullToolOutput(normalized);
  const compactByDefault = process.env.AGLIT_WEB_TOOL_COMPACT_OUTPUT !== '0';
  const finalOutput = compactByDefault ? toCompactToolOutput(normalized, outputFile) : normalized;
  if (!compactByDefault && outputFile) {
    finalOutput.outputFile = outputFile;
  }

  closeAllConnections();

  return finalOutput as T & {
    tabId?: string;
    childToolErrors?: WebToolChildError[];
    continuationHint?: string;
    browserFallbackHint?: string;
    nextStepHint?: string;
    recoveryContextFile?: WebToolRecoveryContextFileRef;
    outputFile?: WebToolOutputFileRef;
    downloadedFilePath?: string;
  };
};

export const resolveEmployeeId = (): string => {
  return (
    toNonEmptyString(process.env.AGLIT_EMPLOYEE_ID) ||
    toNonEmptyString(process.env.EMPLOYEE_ID) ||
    'root-agent'
  );
};

const resolveBrowserProfileId = (): string | undefined => {
  return (
    toNonEmptyString(process.env.AGLIT_BROWSER_PROFILE_ID) ||
    toNonEmptyString(process.env.BROWSER_PROFILE_ID)
  );
};

// Generate a random session ID for this process (persists across calls within same run)
const processSessionId = `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;

export const resolveSessionId = (_fallbackPrefix: string): string => {
  const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  // Use a unique session ID per process to avoid sharing browser windows between tools
  return processSessionId;
};

const buildRequestId = (prefix: string): string => {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
};

const resolveParentToolReason = (): string | undefined => {
  const raw = process.env.AGLIT_PARENT_TOOL_REASON;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const composeToolReason = (reason: string, parentReason?: string): string => {
  const normalizedReason = typeof reason === 'string' ? reason.trim() : '';
  if (normalizedReason) {
    return normalizedReason;
  }
  const normalizedParentReason = typeof parentReason === 'string' ? parentReason.trim() : '';
  if (normalizedParentReason) {
    return normalizedParentReason;
  }
  return '';
};

export const composeToolReasonForTest = composeToolReason;

const isExecutingResult = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.isExecuting === true) return true;
  const meta =
    record._meta && typeof record._meta === 'object'
      ? (record._meta as Record<string, unknown>)
      : null;
  return meta?.isExecuting === true;
};

const extractExecutionId = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const direct = toNonEmptyString(record.executionId) || toNonEmptyString(record.toolExecutionId);
  if (direct) return direct;
  const meta =
    record._meta && typeof record._meta === 'object'
      ? (record._meta as Record<string, unknown>)
      : null;
  return toNonEmptyString(meta?.executionId) || toNonEmptyString(meta?.toolExecutionId);
};

const normalizeViewToolResult = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  // The deferred result contract puts the business response in content; _meta.result
  // intentionally contains audit fields only. Never mistake that receipt for the payload.
  if (Array.isArray(record.content)) {
    for (const item of record.content) {
      if (item?.type !== 'text' || typeof item.text !== 'string') continue;
      try {
        const payload: unknown = JSON.parse(item.text);
        if (
          payload &&
          typeof payload === 'object' &&
          !Array.isArray(payload) &&
          (payload as Record<string, unknown>).action === 'view_tool_result'
        ) {
          return payload as Record<string, unknown>;
        }
      } catch {
        /* Other human-readable content is not the deferred result. */
      }
    }
  }
  if (record.result && typeof record.result === 'object') {
    return record.result as Record<string, unknown>;
  }
  return record;
};

const extractDeferredToolResultEnvelope = (
  value: unknown
): { jsonrpc: '2.0'; id: string; result: unknown } | null => {
  const normalized = normalizeViewToolResult(value);
  if (!normalized) return null;
  const response = normalized.response;
  if (response && typeof response === 'object') {
    return {
      jsonrpc: '2.0',
      id: buildRequestId('tool-resolved'),
      result: response,
    };
  }
  const responsePayload = normalized.responsePayload;
  if (responsePayload && typeof responsePayload === 'object') {
    return {
      jsonrpc: '2.0',
      id: buildRequestId('tool-resolved'),
      result: {
        content: [{ type: 'text', text: JSON.stringify(responsePayload) }],
        isError: normalized.isError === true,
        _meta: responsePayload,
      },
    };
  }
  return null;
};

const extractToolResultRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.result && typeof record.result === 'object' && !Array.isArray(record.result)) {
    return record.result as Record<string, unknown>;
  }
  return record;
};

const extractToolResultText = (content: unknown): string | null => {
  if (!Array.isArray(content)) {
    return null;
  }
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const text = (item as Record<string, unknown>).text;
    if (typeof text === 'string' && text.trim().length > 0) {
      return text.trim();
    }
  }
  return null;
};

export function extractToolResultErrorMessage(value: unknown): string | null {
  const unwrapped = unwrapToolResult({ data: value } as any) ?? value;
  const record = extractToolResultRecord(unwrapped);
  const agentToolError =
    record?.agentToolError === true ||
    (record?._meta as Record<string, unknown> | undefined)?.agentToolError === true;
  if (!record || (record.isError !== true && !agentToolError)) {
    return null;
  }

  const directMessageCandidates = [
    record.error,
    record.message,
    record.reason,
    record.errorMessage,
  ];
  for (const candidate of directMessageCandidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  const contentText = extractToolResultText(record.content);
  if (contentText) {
    try {
      const parsed = JSON.parse(contentText) as Record<string, unknown>;
      const parsedCandidates = [parsed.error, parsed.message, parsed.reason, parsed.errorMessage];
      for (const candidate of parsedCandidates) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
          return candidate.trim();
        }
      }
    } catch {
      return contentText;
    }
    return contentText;
  }

  return 'Tool execution failed.';
}

export function assertToolResultSucceeded(value: unknown): void {
  const errorMessage = extractToolResultErrorMessage(value);
  if (errorMessage) {
    throw new Error(errorMessage);
  }
}

const waitForDeferredToolResult = async (params: {
  toolName: string;
  executionId: string;
  employeeId: string;
  sessionId: string;
  maxWaitMs: number;
}): Promise<{ jsonrpc: '2.0'; id: string; result: unknown } | null> => {
  const deadline = Date.now() + Math.max(1_000, params.maxWaitMs);
  let attempt = 0;

  while (Date.now() < deadline) {
    const interval =
      DEFERRED_POLL_INTERVALS_MS[
        Math.min(attempt, Math.max(0, DEFERRED_POLL_INTERVALS_MS.length - 1))
      ] ?? DEFERRED_POLL_INTERVALS_MS[DEFERRED_POLL_INTERVALS_MS.length - 1];
    attempt += 1;
    await sleep(interval);

    let pollResponse: unknown;
    try {
      pollResponse = await runTool({
        toolName: 'p1_system',
        args: {
          action: 'view_tool_result',
          toolExecutionId: params.executionId,
        } satisfies P1SystemViewToolResultInput,
        reason: `Poll deferred ${params.toolName} execution result`,
        employeeId: params.employeeId,
        sessionId: params.sessionId,
        timeoutMs: DEFERRED_POLL_TIMEOUT_MS,
        skipDeferredPolling: true,
      });
    } catch {
      continue;
    }

    const pollUnwrapped = unwrapToolResult(pollResponse as any);
    const pollViewResult = normalizeViewToolResult(pollUnwrapped);
    if (!pollViewResult) continue;
    if (pollViewResult.isExecuting === true) continue;

    const resolved = extractDeferredToolResultEnvelope(pollViewResult);
    if (resolved) return resolved;
  }

  return null;
};

export async function runTool(request: ToolRunRequest): Promise<unknown> {
  return adaptNativeControl({ ...request, employeeId: request.employeeId || resolveEmployeeId(), sessionId: request.sessionId || resolveSessionId('web-app-tool') }, runRegistryTool, unwrapToolResult);
}

async function runRegistryTool(request: ToolRunRequest): Promise<unknown> {
  const internalCustomToolId =
    deriveCustomToolIdFromCwd() ||
    toNonEmptyString(process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID) ||
    toNonEmptyString(process.env.CUSTOM_TOOL_ID) ||
    toNonEmptyString(process.env.AGLIT_TOOL_ID);
  // Execute child-tool calls in the caller's agent/session when available.
  // Backend authorization still flows through internalCustomToolId for approved custom tools.
  const employeeId = request.employeeId || resolveEmployeeId();
  const sessionId = request.sessionId || resolveSessionId('web-app-tool');
  const parentReason = resolveParentToolReason();
  const requestArgs: Record<string, unknown> = { ...request.args };
  seedExecutionStateFromToolInput();

  // Web/action tools should avoid stealing user focus by default.
  // Callers can override by explicitly setting openInBackground/background/active.
  if (request.toolName === 'p1_browser_use') {
    const action = typeof requestArgs.action === 'string' ? requestArgs.action : undefined;
    const inheritedBrowserProfileId = resolveBrowserProfileId();
    if (
      action === 'navigate' &&
      !toNonEmptyString(requestArgs.browserProfileId) &&
      inheritedBrowserProfileId
    ) {
      requestArgs.browserProfileId = inheritedBrowserProfileId;
    }
    const hasExplicitFocusPreference =
      Object.prototype.hasOwnProperty.call(requestArgs, 'openInBackground') ||
      Object.prototype.hasOwnProperty.call(requestArgs, 'background') ||
      Object.prototype.hasOwnProperty.call(requestArgs, 'active');

    if ((action === 'navigate' || action === 'open_tab') && !hasExplicitFocusPreference) {
      requestArgs.openInBackground = true;
    }

    const explicitTabId = toNonEmptyIdentifier(requestArgs.tabId);
    const explicitWindowId = toNonEmptyIdentifier(requestArgs.windowId);
    const trackedTabId = toNonEmptyIdentifier(webToolExecutionState.tabId);
    const includeAllWindows = requestArgs.includeAllWindows === true;

    if (Object.prototype.hasOwnProperty.call(requestArgs, 'reuseWindowId')) {
      delete requestArgs.reuseWindowId;
    }
    if (Object.prototype.hasOwnProperty.call(requestArgs, 'reuseExistingWindow')) {
      delete requestArgs.reuseExistingWindow;
    }

    if (action === 'navigate') {
      const hasExplicitTabId = Boolean(explicitTabId);
      const hasTrackedTabId = Boolean(trackedTabId);

      if (!hasExplicitTabId && hasTrackedTabId) {
        requestArgs.tabId = trackedTabId;
      }

      // Without an explicit tab target, open a dedicated tab.
      if (!hasExplicitTabId && !hasTrackedTabId) {
        clearTabId();
      }
    }

    // Keep custom web-tool callers tab-centric: for select_file, synthesize windowId from tabId
    // when missing so callers only need to provide tabId.
    if (action === 'select_file' && explicitTabId && !explicitWindowId) {
      requestArgs.windowId = explicitTabId;
    }

    // Browser actions are tab-scoped: callers must pass tabId explicitly.
    if (action && action !== 'navigate') {
      if (!includeAllWindows && browserActionRequiresTabId(action) && !explicitTabId) {
        throw new Error(
          `tabId is required for p1_browser_use action "${action}". Provide tabId explicitly.`
        );
      }
    }

    // Existing-tab actions are already background-safe. They do not accept navigation focus flags.

    // Keep browser targeting tab-centric for web tools, except actions that still require windowId.
    const preserveWindowIdActions = new Set<string>(['select_file']);
    if (
      Object.prototype.hasOwnProperty.call(requestArgs, 'tabId') &&
      !preserveWindowIdActions.has(action || '')
    ) {
      delete requestArgs.windowId;
    }
  }

  normalizeBrowserSelectFileArgs(request.toolName, requestArgs);
  trackWindowIdFromArgs(requestArgs);

  // Build properly typed arguments with required x_aglit_ai_tool_reason
  const toolArgs: ToolArguments = {
    ...requestArgs,
    x_aglit_ai_tool_reason: composeToolReason(request.reason, parentReason),
    // Child tool calls are executed under an already-approved custom tool invocation.
    // Mark them as user-initiated so they don't trigger nested approval loops.
    __userInitiated: true,
  };

  const timeoutMs = Math.min(request.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS, MAX_IPC_TIMEOUT_MS);
  const isViewToolResultCall =
    request.toolName === 'p1_system' && toNonEmptyString(requestArgs.action) === 'view_tool_result';
  const requestMeta: Record<string, unknown> = {
    ...(internalCustomToolId ? { internalCustomToolId } : {}),
  };

  const body = {
    jsonrpc: '2.0',
    id: buildRequestId('tool'),
    params: {
      name: request.toolName,
      arguments: toolArgs,
    },
    context: { employeeId, sessionId },
    // EmployeeManagementService reads hidden/internal child-call flags from _meta.
    ...(Object.keys(requestMeta).length > 0 ? { _meta: requestMeta } : {}),
  };

  const debug =
    process.env.AGLIT_ACTION_TOOL_DEBUG === '1' || process.env.AGLIT_ACTION_TOOL_DEBUG === 'true';
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const callId = buildRequestId('call');
  const action = toNonEmptyString(requestArgs.action);
  const windowIdFromArgs = toNonEmptyIdentifier(requestArgs.windowId);
  const tabIdFromArgs = toNonEmptyIdentifier(requestArgs.tabId);
  const argumentSummary = buildTraceArgumentSummary(requestArgs);
  const browserLaneKey =
    request.toolName === 'p1_browser_use' ? buildBrowserToolLaneKey(sessionId, requestArgs) : undefined;
  let acquiredBrowserLane: BrowserToolLaneState | undefined;
  let releaseBrowserLane: (() => void) | undefined;
  let retriedBrowserLaneAction = false;

  if (debug) {
    console.error(`[runTool] Calling ${request.toolName} with timeout ${timeoutMs}ms`);
  }
  if (browserLaneKey) {
    const acquired = await acquireBrowserToolLane(browserLaneKey, {
      toolName: request.toolName,
      action,
      sessionId,
    });
    acquiredBrowserLane = acquired.lane;
    releaseBrowserLane = acquired.release;
  }
  try {
    while (true) {
      try {
        let result = await callLocalSdkIpc(
          {
            method: 'POST',
            path: `/agents/${encodeURIComponent(employeeId)}/tools/execute`,
            body,
          },
          { timeoutMs }
        );

        if (!request.skipDeferredPolling && !isViewToolResultCall) {
          const unwrapped = unwrapToolResult({ data: result } as any);
          const isExecuting = isExecutingResult(unwrapped);
          const executionId = extractExecutionId(unwrapped);
          if (isExecuting && executionId) {
            const maxDeferredWaitMs = Math.max(
              DEFERRED_POLL_MIN_WAIT_MS,
              Math.min(timeoutMs, DEFERRED_POLL_MAX_WAIT_MS)
            );
            const resolvedResult = await waitForDeferredToolResult({
              toolName: request.toolName,
              executionId,
              employeeId,
              sessionId,
              maxWaitMs: maxDeferredWaitMs,
            });
            if (resolvedResult) {
              result = resolvedResult;
            }
          }
        }

        if (debug) {
          console.error(`[runTool] ${request.toolName} completed`);
        }
        assertToolResultSucceeded(result);
        const browserTargetFromResult = extractBrowserTargetFromPayload(result);
        const windowIdFromResult = browserTargetFromResult.windowId || undefined;
        const tabIdFromResult = browserTargetFromResult.tabId || undefined;
        setWindowId(browserTargetFromResult.windowId);
        setTabId(browserTargetFromResult.tabId);
        const finishedAtMs = Date.now();
        appendToolCallTrace({
          callId,
          toolName: request.toolName,
          status: 'success',
          startedAt,
          finishedAt: new Date(finishedAtMs).toISOString(),
          durationMs: Math.max(0, finishedAtMs - startedAtMs),
          ...(action ? { action } : {}),
          ...(windowIdFromResult || windowIdFromArgs
            ? { windowId: windowIdFromResult || windowIdFromArgs }
            : {}),
          ...(tabIdFromResult || tabIdFromArgs ? { tabId: tabIdFromResult || tabIdFromArgs } : {}),
          ...(request.reason ? { reason: request.reason } : {}),
          ...(retriedBrowserLaneAction ? { retryCount: 1 } : {}),
        });

        return { data: result };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (
          !retriedBrowserLaneAction &&
          acquiredBrowserLane &&
          shouldRetryBrowserLaneAction(request, action, errorMessage)
        ) {
          retriedBrowserLaneAction = true;
          const cooldownMs = applyBrowserToolLaneCooldown(acquiredBrowserLane, errorMessage);
          if (cooldownMs) {
            console.warn(
              `[WebToolRuntime] browser_lane_retry lane=${browserLaneKey || 'unknown'} cooldownMs=${cooldownMs} tool=${request.toolName} action=${
                action || 'unknown'
              } session=${sessionId} error="${errorMessage}"`
            );
            await sleep(cooldownMs);
          }
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    appendChildToolError(request.toolName, requestArgs, error);
    const finishedAtMs = Date.now();
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (acquiredBrowserLane && request.toolName === 'p1_browser_use') {
      const cooldownMs = applyBrowserToolLaneCooldown(acquiredBrowserLane, errorMessage);
      if (cooldownMs && browserLaneKey) {
        console.warn(
          `[WebToolRuntime] browser_lane_contention lane=${browserLaneKey} cooldownMs=${cooldownMs} tool=${request.toolName} action=${
            action || 'unknown'
          } session=${sessionId} error="${errorMessage}"`
        );
      }
    }
    appendToolCallTrace({
      callId,
      toolName: request.toolName,
      status: 'error',
      startedAt,
      finishedAt: new Date(finishedAtMs).toISOString(),
      durationMs: Math.max(0, finishedAtMs - startedAtMs),
      ...(action ? { action } : {}),
      ...(windowIdFromArgs ? { windowId: windowIdFromArgs } : {}),
      ...(tabIdFromArgs ? { tabId: tabIdFromArgs } : {}),
      ...(request.reason ? { reason: request.reason } : {}),
      ...(argumentSummary ? { argumentSummary } : {}),
      error: errorMessage,
    });
    if (debug) {
      console.error(`[runTool] ${request.toolName} error:`, errorMessage);
    }
    throw error;
  } finally {
    releaseBrowserLane?.();
  }
}

export const readToolResultRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Validate scalar fields without trimming logs or coercing invalid values. */
export const readToolResultString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

export const readToolResultArray = (value: unknown): unknown[] | undefined =>
  Array.isArray(value) ? value : undefined;

/** Read optional nested fields; malformed records never become trusted OCR or text. */
export function readToolResultPath(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) current = readToolResultRecord(current)?.[key];
  return current;
}

/** Keep the complete MCP envelope while exposing its authoritative structured payload. */
export function unwrapToolResult(response: unknown): Record<string, unknown> | null {
  const envelope = readToolResultRecord(response);
  const result = readToolResultRecord(
    readToolResultRecord(envelope?.data)?.result ?? envelope?.result
  );
  if (!result) return null;
  const merged: Record<string, unknown> = { ...result };
  const meta = readToolResultRecord(result._meta);
  const structured = readToolResultRecord(result.structuredContent);
  // Native browser output lives in structuredContent. Metadata remains a legacy fallback;
  // content, hints, previews, and barge-in messages remain intact on the envelope.
  for (const source of [structured, meta, readToolResultRecord(meta?.result)]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      if (merged[key] === undefined) merged[key] = value;
    }
  }
  if (structured?.success === false) merged.success = false;
  if (structured?.action === 'execute_javascript') {
    const execution = readToolResultRecord(structured.result);
    if (execution && Object.prototype.hasOwnProperty.call(execution, 'result')) {
      merged.returnValue = execution.result;
    }
  }
  return merged;
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
