import type { LocalSdkIpcValidationRejection } from '@aglit-ai/types/generated/runtime-api-types';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { spawn, type SpawnOptions } from 'child_process';

const withWindowsHide = (options: SpawnOptions): SpawnOptions => {
  if (process.platform !== 'win32') {
    return options;
  }
  if (typeof options.windowsHide === 'boolean') {
    return options;
  }
  return { ...options, windowsHide: true };
};

type IpcTransport = 'pipe' | 'unix' | 'xpc';

type LocalSdkIpcConfig = {
  version: number;
  transport: IpcTransport;
  endpoint?: string;
  token?: string;
  helperPath?: string;
  xpcEndpointPath?: string;
  xpcServiceName?: string;
  httpBaseUrl?: string;
};

type IpcEnvelope = {
  id: string;
  request: {
    method: string;
    path: string;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  };
};

type IpcResponse = {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  validationRejection?: LocalSdkIpcValidationRejection;
  type?: string;
};

type IpcClientOptions = {
  configPath?: string;
  timeoutMs?: number;
};

// Default timeout ~24 days (max safe 32-bit signed int) to allow tools requiring user approval
const DEFAULT_TIMEOUT_MS = 2147483647;
const HANDSHAKE_TYPE = 'handshake';
const HANDSHAKE_TIMEOUT_MS = 8_000;

const resolveUserDataPath = (): string => {
  // AGLIT_USER_DATA_PATH is set by Electron main process or dev scripts
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    if (override.startsWith('~/')) {
      return path.join(os.homedir(), override.slice(2));
    }
    if (override.startsWith('~')) {
      return path.join(os.homedir(), override.slice(1));
    }
    return override;
  }
  // Fallback: the profile of the CLI-installed Production runtime (the same folder the CLI
  // resolves in packages/cli/src/installation.cjs). Development runtimes set
  // AGLIT_USER_DATA_PATH, but retain the explicit NODE_ENV check for standalone dev callers.
  // An unset/test NODE_ENV must resolve to the installed Production runtime: defaulting those
  // callers to "Aglit AI (Dev)" can strand mutating SDK calls on a stale dev generation after
  // local dev exits. Staging and Dev installs are reached with AGLIT_SDK_IPC_CONFIG_PATH.
  const base =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
        : path.join(os.homedir(), '.config');
  if (process.env.NODE_ENV === 'development') {
    return path.join(base, 'Aglit AI (Dev)');
  }
  // Windows Production installs live in a separate runtime root unless an earlier install
  // already owns the shared one.
  const root =
    process.platform === 'win32' &&
    !fs.existsSync(path.join(base, 'Aglit Computer Use', 'installation.json'))
      ? 'Aglit Computer Use Runtime'
      : 'Aglit Computer Use';
  return path.join(base, root, 'profile');
};

const resolveConfigPath = (override?: string): string => {
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const configuredPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH?.trim();
  if (configuredPath) {
    return path.resolve(configuredPath);
  }
  const ipcDir = process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(resolveUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
};

const loadConfig = (configPath?: string): LocalSdkIpcConfig => {
  const resolvedPath = resolveConfigPath(configPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(
      `Local SDK IPC config not found at ${resolvedPath}. Is Aglit running? For a Staging or Dev install, set AGLIT_SDK_IPC_CONFIG_PATH to that install's ipc/sdk-ipc.json.`
    );
  }
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const parsed = JSON.parse(raw) as LocalSdkIpcConfig;
  const isXpcConfig =
    parsed?.transport === 'xpc' ||
    Boolean(parsed?.xpcServiceName || parsed?.xpcEndpointPath || parsed?.helperPath);
  if (!isXpcConfig && (!parsed?.endpoint || !parsed?.token)) {
    throw new Error('Local SDK IPC config is missing endpoint or token.');
  }
  return parsed;
};

const isMacOs = process.platform === 'darwin';

const shouldBypassHelper = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_BYPASS_XPC ?? ''}`.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no') {
    return false;
  }
  return true;
};

const shouldForceHelper = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_FORCE_HELPER ?? ''}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};

const resolveHelperPath = (config: LocalSdkIpcConfig): string | null => {
  const override = process.env.AGLIT_SDK_IPC_HELPER_PATH?.trim();
  if (override) {
    return override;
  }
  if (config.helperPath && config.helperPath.trim()) {
    return config.helperPath.trim();
  }
  return null;
};

const HELPER_RETRYABLE_PATTERNS = [
  /socket_connect_failed/i,
  /handshake_failed/i,
  /ipc_timeout/i,
  /xpc_timeout/i,
  /voice ws timed out/i,
  /connection closed/i,
];

const shouldRetryHelper = (message: string): boolean =>
  HELPER_RETRYABLE_PATTERNS.some(pattern => pattern.test(message));

// A timeout or closed connection does not establish whether native input ran.
// Only retrieval requests may be replayed; callers must inspect a write's
// original execution before deciding whether to issue another request.
const canReplayRequest = (request: IpcEnvelope['request']): boolean =>
  ['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase());

const HELPER_AUTH_FAILURE_PATTERNS = [/unauthorized/i, /invalid token/i, /handshake rejected/i];

const shouldRestartHelper = (message: string): boolean =>
  HELPER_AUTH_FAILURE_PATTERNS.some(pattern => pattern.test(message));

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type HelperRunResult = {
  ok: boolean;
  result?: unknown;
  error?: string;
  retryable?: boolean;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

// Persistent helper singleton - spawns once, reuses for all requests
class PersistentHelper {
  private child: ReturnType<typeof spawn> | null = null;
  private pendingRequests = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private buffer = '';
  private readyPromise: Promise<void> | null = null;
  private readyResolve?: () => void;
  private readyReject?: (error: Error) => void;
  private helperPath: string;
  private configPath: string;
  private maxStartAttempts = 3;

  constructor(helperPath: string, configPath: string) {
    this.helperPath = helperPath;
    this.configPath = configPath;
  }

  private ensureStarted(): Promise<void> {
    if (this.readyPromise) {
      return this.readyPromise;
    }

    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;

      this.child = spawn(
        this.helperPath,
        ['--persistent'],
        withWindowsHide({
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      );

      this.child.stdout?.setEncoding('utf8');
      this.child.stdout?.on('data', (chunk: string) => this.handleData(chunk));
      this.child.stderr?.on('data', () => {
        // Ignore stderr - errors are handled via exit/close
      });
      this.child.on('error', (error: Error) => {
        this.handleError(error);
      });
      this.child.on('close', (code: number | null) => {
        this.handleClose(code);
      });
    });

    return this.readyPromise;
  }

  private handleData(chunk: string) {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.trim()) continue;

      try {
        const parsed = JSON.parse(line);

        // Check for ready signal
        if (parsed.ready === true) {
          this.readyResolve?.();
          continue;
        }

        // Handle response with ID
        const requestId = parsed.id;
        if (!requestId) continue;

        const pending = this.pendingRequests.get(requestId);
        if (!pending) continue;

        clearTimeout(pending.timer);
        this.pendingRequests.delete(requestId);

        if (parsed.ok === false) {
          pending.reject(new Error(parsed.error || 'Persistent helper error'));
        } else {
          pending.resolve(parsed.result);
        }
      } catch {
        // Ignore parse errors
      }
    }
  }

  private handleError(error: Error) {
    this.cleanup(error);
  }

  private handleClose(code: number | null) {
    this.cleanup(new Error(`Persistent helper exited with code ${code}`));
  }

  private cleanup(error: Error) {
    this.readyReject?.(error);
    this.readyPromise = null;
    this.readyResolve = undefined;
    this.readyReject = undefined;

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();

    if (this.child) {
      this.child.kill();
      this.child = null;
    }
  }

  async send(request: IpcEnvelope['request'], timeoutMs: number): Promise<unknown> {
    // Try to start/restart if needed
    for (let attempt = 0; attempt < this.maxStartAttempts; attempt++) {
      try {
        await this.ensureStarted();
        break;
      } catch (error) {
        if (attempt === this.maxStartAttempts - 1) {
          throw error;
        }
        await delay(100 * (attempt + 1));
      }
    }

    if (!this.child?.stdin) {
      throw new Error('Persistent helper not available');
    }

    const requestId = crypto.randomUUID();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error(`Persistent helper timeout after ${timeoutMs}ms`);
        this.pendingRequests.delete(requestId);
        reject(error);
        this.cleanup(error);
      }, timeoutMs);

      this.pendingRequests.set(requestId, { resolve, reject, timer });

      const payload = JSON.stringify({
        id: requestId,
        configPath: this.configPath,
        timeoutMs,
        request,
      });

      this.child!.stdin!.write(payload + '\n');
    });
  }

  destroy() {
    this.cleanup(new Error('Helper destroyed'));
  }
}

// Global persistent helper instance (singleton per config path)
const persistentHelpers = new Map<string, PersistentHelper>();

const getPersistentHelper = (helperPath: string, configPath: string): PersistentHelper => {
  const key = `${helperPath}:${configPath}`;
  if (!persistentHelpers.has(key)) {
    persistentHelpers.set(key, new PersistentHelper(helperPath, configPath));
  }
  return persistentHelpers.get(key)!;
};

const resetPersistentHelper = (helperPath: string, configPath: string) => {
  const key = `${helperPath}:${configPath}`;
  const helper = persistentHelpers.get(key);
  if (helper) {
    helper.destroy();
    persistentHelpers.delete(key);
  }
};

const runHelperOnce = async (
  helperPath: string,
  payload: string,
  timeoutMs: number
): Promise<HelperRunResult> => {
  return new Promise((resolve, reject) => {
    const child = spawn(helperPath, [], withWindowsHide({ stdio: ['pipe', 'pipe', 'pipe'] }));
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const finalize = (result: HelperRunResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finalize({
        ok: false,
        error: `Local SDK IPC helper timeout after ${timeoutMs}ms`,
        retryable: true,
      });
    }, timeoutMs);

    if (!child.stdout || !child.stderr || !child.stdin) {
      clearTimeout(timer);
      child.kill('SIGKILL');
      finalize({
        ok: false,
        error: 'Local SDK IPC helper failed to initialize stdio pipes',
        retryable: true,
      });
      return;
    }

    child.stdout.on('data', chunk => {
      stdoutChunks.push(Buffer.from(chunk));
    });
    child.stderr.on('data', chunk => {
      stderrChunks.push(Buffer.from(chunk));
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (!stdout) {
        const detail = stderr ? `: ${stderr}` : '';
        finalize({
          ok: code === 0,
          exitCode: code,
          error: code === 0 ? undefined : `Local SDK IPC helper exited with ${code}${detail}`,
          stderr,
        });
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (parsed?.ok === false) {
          finalize({
            ok: false,
            error: parsed?.error || 'Local SDK IPC helper error',
            retryable: Boolean(parsed?.retryable),
            stdout,
            stderr,
            exitCode: code,
          });
          return;
        }
        finalize({
          ok: true,
          result: parsed?.result,
          stdout,
          stderr,
          exitCode: code,
        });
      } catch {
        finalize({
          ok: false,
          error: `Local SDK IPC helper returned invalid response`,
          stdout,
          stderr,
          exitCode: code,
        });
      }
    });

    child.stdin.write(payload);
    child.stdin.end();
  });
};

// Check if persistent mode is enabled (default: true for performance)
const usePersistentHelper = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_PERSISTENT_HELPER ?? '1'}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};

const callViaHelper = async (
  request: IpcEnvelope['request'],
  configPath: string,
  timeoutMs: number
): Promise<unknown> => {
  const config = loadConfig(configPath);

  const helperPath = resolveHelperPath(config);
  if (!helperPath || !fs.existsSync(helperPath)) {
    throw new Error('Local SDK IPC helper not available');
  }

  // Use persistent helper for better performance (eliminates process spawn overhead)
  if (usePersistentHelper()) {
    const helper = getPersistentHelper(helperPath, configPath);
    try {
      return await helper.send(request, timeoutMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (shouldRestartHelper(message)) {
        resetPersistentHelper(helperPath, configPath);
        if (canReplayRequest(request)) {
          const retryHelper = getPersistentHelper(helperPath, configPath);
          return await retryHelper.send(request, timeoutMs);
        }
      }
      throw error;
    }
  }

  // Fallback to one-shot mode
  const maxAttempts = 5;
  const payload = JSON.stringify({ configPath, timeoutMs, request });

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await runHelperOnce(helperPath, payload, timeoutMs);
    if (result.ok) {
      return result.result;
    }

    const messageParts = [
      result.error || 'Local SDK IPC helper error',
      result.stderr ? `stderr: ${result.stderr}` : '',
      result.stdout ? `stdout: ${result.stdout}` : '',
    ].filter(Boolean);
    const message = messageParts.join(' | ');
    const retryable = result.retryable || shouldRetryHelper(message);
    if (canReplayRequest(request) && retryable && attempt < maxAttempts) {
      await delay(500 * attempt);
      continue;
    }
    throw new Error(message);
  }

  throw new Error('Local SDK IPC helper retry attempts exhausted.');
};

const shouldLogIpc = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_LOG_IPC_REQUESTS ?? ''}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};

const allowSocketFallback = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK ?? ''}`.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no') {
    return false;
  }
  return true;
};

const SOCKET_RETRYABLE_PATTERNS = [
  /Local SDK IPC connection closed/i,
  /Local SDK IPC timeout/i,
  /Local SDK IPC handshake/i,
  /Local SDK IPC connection reset/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /EPIPE/i,
  /ENOENT/i,
];
const SOCKET_RETRY_DELAYS_MS = [150, 350, 700, 1_200, 2_000, 3_000, 4_000];

const shouldRetrySocket = (message: string): boolean =>
  SOCKET_RETRYABLE_PATTERNS.some(pattern => pattern.test(message));

const isSocketPermissionError = (error: unknown): boolean => {
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error
        ? String((error as any).message)
        : String(error ?? '');
  const code =
    error && typeof error === 'object' && 'code' in error ? String((error as any).code || '') : '';
  return (
    code === 'EPERM' ||
    code === 'EACCES' ||
    /operation not permitted/i.test(message) ||
    /permission denied/i.test(message)
  );
};

const isHelperMissingError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const message = (error as Error).message || '';
  const code = (error as NodeJS.ErrnoException).code || '';
  return (
    message.includes('helper not available') || message.includes('ENOENT') || code === 'ENOENT'
  );
};

class PersistentIpcConnection {
  private socket: net.Socket | null = null;
  private pendingResponses = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private buffer = '';
  private readyPromise: Promise<void> | null = null;
  private readyResolve?: () => void;
  private readyReject?: (error: Error) => void;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private config: LocalSdkIpcConfig;

  constructor(private configPath: string) {
    this.config = loadConfig(configPath);
  }

  private refreshConfig() {
    const latest = loadConfig(this.configPath);
    if (
      !this.config ||
      latest.endpoint !== this.config.endpoint ||
      latest.token !== this.config.token
    ) {
      // Keep in-flight IPC requests alive across sdk-ipc.json rotation. If the old
      // generation exits, the socket close rejects the request and the retry path reloads
      // this config against the promoted supervisor.
      if (this.pendingResponses.size > 0) {
        return;
      }
      this.restart(new Error('Local SDK IPC connection reset after config rotation'));
      this.config = latest;
    }
  }

  private restart(error = new Error('Local SDK IPC connection reset')) {
    this.cleanup(error);
  }

  private ensureConnected(): Promise<void> {
    // A promoted runtime atomically republishes sdk-ipc.json. Refresh before consulting the
    // pooled connection so a closed generation reconnects to the new endpoint.
    this.refreshConfig();
    if (this.readyPromise) {
      return this.readyPromise;
    }
    if (!this.config.endpoint) {
      return Promise.reject(new Error('Local SDK IPC endpoint missing.'));
    }

    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
      if (!this.socket) {
        const socket = net.createConnection(this.config.endpoint!);
        this.socket = socket;
        socket.setEncoding('utf8');
        socket.on('connect', () => this.sendHandshake(socket));
        socket.on('data', chunk => this.handleData(socket, chunk));
        socket.on('error', error => this.handleError(socket, error));
        socket.on('close', () => this.handleClose(socket));
      }
    });

    // If the server never responds to the handshake (e.g., socket accepted but handshake lost),
    // callers can hang indefinitely. Bound it and force a reconnect.
    this.handshakeTimer = setTimeout(() => {
      const err = new Error(`Local SDK IPC handshake timeout after ${HANDSHAKE_TIMEOUT_MS}ms`);
      this.cleanup(err);
    }, HANDSHAKE_TIMEOUT_MS);
    return this.readyPromise;
  }

  private sendHandshake(socket: net.Socket) {
    if (socket !== this.socket) return;
    if (!this.config.token) {
      this.handleError(socket, new Error('Local SDK IPC token missing.'));
      return;
    }
    socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: this.config.token })}\n`);
  }

  private handleData(socket: net.Socket, chunk: string | Buffer) {
    if (socket !== this.socket) return;
    const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    this.buffer += data;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: IpcResponse;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        this.handleError(socket, error as Error);
        return;
      }
      if (parsed.type === HANDSHAKE_TYPE) {
        if (parsed.ok === true) {
          if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
          }
          this.readyResolve?.();
        } else {
          this.restart(new Error(parsed.error || 'Local SDK IPC handshake rejected'));
        }
        continue;
      }

      const requestId = typeof parsed.id === 'string' ? parsed.id : String(parsed.id ?? '');
      if (!requestId) {
        continue;
      }

      const pending = this.pendingResponses.get(requestId);
      if (!pending) {
        continue;
      }

      clearTimeout(pending.timer);
      this.pendingResponses.delete(requestId);

      if (parsed.ok === false) {
        pending.reject(new Error(parsed.error || 'Local SDK IPC error'));
        continue;
      }

      pending.resolve(parsed.result);
    }
  }

  private handleError(socket: net.Socket, error: Error) {
    this.cleanup(error, socket);
  }

  private handleClose(socket: net.Socket) {
    this.cleanup(new Error('Local SDK IPC connection closed'), socket);
  }

  private cleanup(error: Error, sourceSocket: net.Socket | null = this.socket) {
    if (sourceSocket && sourceSocket !== this.socket) {
      return;
    }

    const socket = this.socket;
    this.socket = null;
    if (socket) {
      // Detach callbacks before destroy so its delayed close event cannot affect a replacement.
      socket.removeAllListeners();
      socket.destroy();
    }
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    const rejectReady = this.readyReject;
    this.readyPromise = null;
    this.readyResolve = undefined;
    this.readyReject = undefined;
    this.buffer = '';
    rejectReady?.(error);
    for (const pending of this.pendingResponses.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingResponses.clear();
  }

  close(): void {
    this.cleanup(new Error('Local SDK IPC connection closed by client'));
  }

  async send(payload: IpcEnvelope, timeoutMs: number): Promise<unknown> {
    await this.ensureConnected();
    if (!this.socket) {
      throw new Error('Local SDK IPC connection is not available');
    }

    return new Promise((resolve, reject) => {
      const envelopeId = payload.id;
      const timer = setTimeout(() => {
        this.pendingResponses.delete(envelopeId);
        // A timeout almost always means the socket is wedged (server restart, connection dropped,
        // or a framing/parse issue). Close it so the next request reconnects instead of repeatedly
        // timing out on the same broken connection.
        const err = new Error(`Local SDK IPC timeout after ${timeoutMs}ms`);
        this.cleanup(err);
        reject(err);
      }, timeoutMs);

      this.pendingResponses.set(envelopeId, { resolve, reject, timer });
      this.socket!.write(`${JSON.stringify(payload)}\n`);
    });
  }
}

const connectionPool = new Map<string, PersistentIpcConnection>();

export const closeLocalSdkIpcConnections = (): void => {
  for (const connection of connectionPool.values()) {
    connection.close();
  }
  connectionPool.clear();

  for (const helper of persistentHelpers.values()) {
    helper.destroy();
  }
  persistentHelpers.clear();
};

const getConnection = (configPath: string) => {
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

export async function callLocalSdkIpc(
  request: IpcEnvelope['request'],
  options?: IpcClientOptions
): Promise<unknown> {
  if (shouldLogIpc()) {
    console.error('[sdk-ipc] request', { method: request.method, path: request.path });
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const configPath = resolveConfigPath(options?.configPath);
  const config = loadConfig(configPath);
  const helperPath = resolveHelperPath(config);
  const helperAvailable = Boolean(helperPath && fs.existsSync(helperPath));
  const shouldUseHelper =
    isMacOs &&
    !shouldBypassHelper() &&
    (config.transport === 'xpc' || (shouldForceHelper() && helperAvailable));
  if (shouldUseHelper) {
    try {
      return await callViaHelper(request, configPath, timeoutMs);
    } catch (error) {
      if (!allowSocketFallback() || !isHelperMissingError(error)) {
        throw error;
      }
    }
  }
  const requestId =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString('hex');
  const payload: IpcEnvelope = { id: requestId, request };
  const maxSocketAttempts = SOCKET_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; attempt <= maxSocketAttempts; attempt += 1) {
    const connection = getConnection(configPath);
    try {
      return await connection.send(payload, timeoutMs);
    } catch (error) {
      // Some sandboxed environments (including automated test runners) cannot connect to the unix socket
      // directly (EPERM). If an XPC helper is available, fall back to it on macOS.
      if (isMacOs && helperAvailable && isSocketPermissionError(error) && !shouldBypassHelper()) {
        return await callViaHelper(request, configPath, timeoutMs);
      }

      const message = error instanceof Error ? error.message : String(error);
      const canRetry = canReplayRequest(request) && shouldRetrySocket(message) && attempt < maxSocketAttempts;
      if (!canRetry) {
        throw error;
      }

      resetConnection(configPath);
      await delay(SOCKET_RETRY_DELAYS_MS[attempt - 1] ?? SOCKET_RETRY_DELAYS_MS.at(-1) ?? 300);
    }
  }

  throw new Error('Local SDK IPC retry attempts exhausted.');
}

export const resolveLocalSdkConfigPath = resolveConfigPath;
