'use strict';
var __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.resolveLocalSdkConfigPath =
  exports.closeLocalSdkIpcConnections =
  exports.createIpcFetch =
    void 0;
exports.callLocalSdkIpc = callLocalSdkIpc;
exports.createLocalClient = createLocalClient;
const crypto_1 = __importDefault(require('crypto'));
const fs_1 = __importDefault(require('fs'));
const net_1 = __importDefault(require('net'));
const os_1 = __importDefault(require('os'));
const path_1 = __importDefault(require('path'));
const child_process_1 = require('child_process');
const desktop_client_1 = require('./desktop-client');
const withWindowsHide = options => {
  if (process.platform !== 'win32') {
    return options;
  }
  if (typeof options.windowsHide === 'boolean') {
    return options;
  }
  return { ...options, windowsHide: true };
};
// Default timeout ~24 days (max safe 32-bit signed int) to allow tools requiring user approval
const DEFAULT_TIMEOUT_MS = 2147483647;
const HANDSHAKE_TYPE = 'handshake';
const HANDSHAKE_TIMEOUT_MS = 8000;
const resolveUserDataPath = () => {
  // AGLIT_USER_DATA_PATH is set by Electron main process or dev scripts
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    if (override.startsWith('~/')) {
      return path_1.default.join(os_1.default.homedir(), override.slice(2));
    }
    if (override.startsWith('~')) {
      return path_1.default.join(os_1.default.homedir(), override.slice(1));
    }
    return override;
  }
  // Fallback: use Electron's standard userData path (macOS: ~/Library/Application Support/...)
  // Prod uses "Aglit AI", dev uses "Aglit AI (Dev)"
  const appName = process.env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)';
  if (process.platform === 'darwin') {
    return path_1.default.join(os_1.default.homedir(), 'Library', 'Application Support', appName);
  } else if (process.platform === 'win32') {
    return path_1.default.join(
      process.env.APPDATA || path_1.default.join(os_1.default.homedir(), 'AppData', 'Roaming'),
      appName
    );
  }
  return path_1.default.join(os_1.default.homedir(), '.config', appName);
};
const resolveConfigPath = override => {
  if (override && override.trim()) {
    return path_1.default.resolve(override.trim());
  }
  const ipcDir =
    process.env.AGLIT_SDK_IPC_DIR?.trim() || path_1.default.join(resolveUserDataPath(), 'ipc');
  return path_1.default.join(ipcDir, 'sdk-ipc.json');
};
const loadConfig = configPath => {
  const resolvedPath = resolveConfigPath(configPath);
  if (!fs_1.default.existsSync(resolvedPath)) {
    throw new Error(
      `Local SDK IPC config not found at ${resolvedPath}. Is the desktop app running?`
    );
  }
  const raw = fs_1.default.readFileSync(resolvedPath, 'utf8');
  const parsed = JSON.parse(raw);
  const isXpcConfig =
    parsed?.transport === 'xpc' ||
    Boolean(parsed?.xpcServiceName || parsed?.xpcEndpointPath || parsed?.helperPath);
  if (!isXpcConfig && (!parsed?.endpoint || !parsed?.token)) {
    throw new Error('Local SDK IPC config is missing endpoint or token.');
  }
  return parsed;
};
const buildResponse = (payload, status = 200) => {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });
};
const normalizeHeaders = value => {
  if (!value) {
    return {};
  }
  if (Array.isArray(value)) {
    return value.reduce((acc, [key, val]) => {
      acc[key.toLowerCase()] = String(val);
      return acc;
    }, {});
  }
  if (value instanceof Headers) {
    const record = {};
    value.forEach((val, key) => {
      record[key.toLowerCase()] = val;
    });
    return record;
  }
  return Object.keys(value).reduce((acc, key) => {
    acc[key.toLowerCase()] = String(value[key]);
    return acc;
  }, {});
};
const parseRequestBody = async (body, headers) => {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (typeof body === 'string') {
    const contentType = headers['content-type'] ?? '';
    if (contentType.includes('application/json')) {
      return JSON.parse(body);
    }
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString('base64');
  }
  return body;
};
const isMacOs = process.platform === 'darwin';
const shouldBypassHelper = () => {
  const raw = `${process.env.AGLIT_SDK_BYPASS_XPC ?? ''}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};
const shouldForceHelper = () => {
  const raw = `${process.env.AGLIT_SDK_FORCE_HELPER ?? ''}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};
const resolveHelperPath = config => {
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
const shouldRetryHelper = message =>
  HELPER_RETRYABLE_PATTERNS.some(pattern => pattern.test(message));
const HELPER_AUTH_FAILURE_PATTERNS = [/unauthorized/i, /invalid token/i, /handshake rejected/i];
const shouldRestartHelper = message =>
  HELPER_AUTH_FAILURE_PATTERNS.some(pattern => pattern.test(message));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// Persistent helper singleton - spawns once, reuses for all requests
class PersistentHelper {
  constructor(helperPath, configPath) {
    this.child = null;
    this.pendingRequests = new Map();
    this.buffer = '';
    this.readyPromise = null;
    this.maxStartAttempts = 3;
    this.helperPath = helperPath;
    this.configPath = configPath;
  }
  ensureStarted() {
    if (this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
      this.child = (0, child_process_1.spawn)(
        this.helperPath,
        ['--persistent'],
        withWindowsHide({
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      );
      this.child.stdout?.setEncoding('utf8');
      this.child.stdout?.on('data', chunk => this.handleData(chunk));
      this.child.stderr?.on('data', () => {
        // Ignore stderr - errors are handled via exit/close
      });
      this.child.on('error', error => {
        this.handleError(error);
      });
      this.child.on('close', code => {
        this.handleClose(code);
      });
    });
    return this.readyPromise;
  }
  handleData(chunk) {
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
  handleError(error) {
    this.cleanup(error);
  }
  handleClose(code) {
    this.cleanup(new Error(`Persistent helper exited with code ${code}`));
  }
  cleanup(error) {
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
  async send(request, timeoutMs) {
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
    const requestId = crypto_1.default.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`Persistent helper timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pendingRequests.set(requestId, { resolve, reject, timer });
      const payload = JSON.stringify({
        id: requestId,
        configPath: this.configPath,
        timeoutMs,
        request,
      });
      this.child.stdin.write(payload + '\n');
    });
  }
  destroy() {
    this.cleanup(new Error('Helper destroyed'));
  }
}
// Global persistent helper instance (singleton per config path)
const persistentHelpers = new Map();
const getPersistentHelper = (helperPath, configPath) => {
  const key = `${helperPath}:${configPath}`;
  if (!persistentHelpers.has(key)) {
    persistentHelpers.set(key, new PersistentHelper(helperPath, configPath));
  }
  return persistentHelpers.get(key);
};
const resetPersistentHelper = (helperPath, configPath) => {
  const key = `${helperPath}:${configPath}`;
  const helper = persistentHelpers.get(key);
  if (helper) {
    helper.destroy();
    persistentHelpers.delete(key);
  }
};
const runHelperOnce = async (helperPath, payload, timeoutMs) => {
  return new Promise((resolve, reject) => {
    const child = (0, child_process_1.spawn)(
      helperPath,
      [],
      withWindowsHide({ stdio: ['pipe', 'pipe', 'pipe'] })
    );
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    const finalize = result => {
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
const usePersistentHelper = () => {
  const raw = `${process.env.AGLIT_SDK_PERSISTENT_HELPER ?? '1'}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};
const callViaHelper = async (request, configPath, timeoutMs) => {
  const config = loadConfig(configPath);
  const helperPath = resolveHelperPath(config);
  if (!helperPath || !fs_1.default.existsSync(helperPath)) {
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
        const retryHelper = getPersistentHelper(helperPath, configPath);
        return await retryHelper.send(request, timeoutMs);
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
    if (retryable && attempt < maxAttempts) {
      await delay(500 * attempt);
      continue;
    }
    throw new Error(message);
  }
  throw new Error('Local SDK IPC helper retry attempts exhausted.');
};
const shouldLogIpc = () => {
  const raw = `${process.env.AGLIT_SDK_LOG_IPC_REQUESTS ?? ''}`.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
};
const allowSocketFallback = () => {
  const raw = `${process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK ?? ''}`.trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'yes') {
    return true;
  }
  if (isMacOs) {
    return false;
  }
  return process.env.NODE_ENV === 'development';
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
const SOCKET_RETRY_DELAYS_MS = [150, 350, 700];
const shouldRetrySocket = message =>
  SOCKET_RETRYABLE_PATTERNS.some(pattern => pattern.test(message));
const isSocketPermissionError = error => {
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : String(error ?? '');
  const code =
    error && typeof error === 'object' && 'code' in error ? String(error.code || '') : '';
  return (
    code === 'EPERM' ||
    code === 'EACCES' ||
    /operation not permitted/i.test(message) ||
    /permission denied/i.test(message)
  );
};
const isHelperMissingError = error => {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const message = error.message || '';
  const code = error.code || '';
  return (
    message.includes('helper not available') || message.includes('ENOENT') || code === 'ENOENT'
  );
};
const createIpcFetch = options => {
  return async (input, init) => {
    const url = typeof input === 'string' ? new URL(input) : new URL(input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = normalizeHeaders(init?.headers);
    const requestBody = await parseRequestBody(init?.body ?? undefined, headers);
    const result = await callLocalSdkIpc(
      {
        method,
        path: `${url.pathname}${url.search}`,
        body: requestBody,
        headers,
      },
      options
    );
    return buildResponse(result, 200);
  };
};
exports.createIpcFetch = createIpcFetch;
class PersistentIpcConnection {
  constructor(configPath) {
    this.configPath = configPath;
    this.socket = null;
    this.pendingResponses = new Map();
    this.buffer = '';
    this.readyPromise = null;
    this.handshakeTimer = null;
    this.config = loadConfig(configPath);
  }
  ensureConfig() {
    const latest = loadConfig(this.configPath);
    if (
      !this.config ||
      latest.endpoint !== this.config.endpoint ||
      latest.token !== this.config.token
    ) {
      this.config = latest;
      this.restart();
    }
  }
  restart() {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    if (this.readyReject) {
      this.readyReject(new Error('Local SDK IPC connection reset'));
    }
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.readyPromise = null;
    this.readyResolve = undefined;
    this.readyReject = undefined;
  }
  ensureConnected() {
    if (this.readyPromise) {
      return this.readyPromise;
    }
    this.ensureConfig();
    if (!this.socket) {
      if (!this.config.endpoint) {
        throw new Error('Local SDK IPC endpoint missing.');
      }
      this.socket = net_1.default.createConnection(this.config.endpoint);
      this.socket.setEncoding('utf8');
      this.socket.on('connect', () => this.sendHandshake());
      this.socket.on('data', chunk => this.handleData(chunk));
      this.socket.on('error', error => this.handleError(error));
      this.socket.on('close', () => this.handleClose());
    }
    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    // If the server never responds to the handshake (e.g., socket accepted but handshake lost),
    // callers can hang indefinitely. Bound it and force a reconnect.
    this.handshakeTimer = setTimeout(() => {
      const err = new Error(`Local SDK IPC handshake timeout after ${HANDSHAKE_TIMEOUT_MS}ms`);
      // cleanup() will reject pending and reset connection state.
      this.cleanup(err);
      this.readyReject?.(err);
    }, HANDSHAKE_TIMEOUT_MS);
    return this.readyPromise;
  }
  sendHandshake() {
    if (!this.socket) return;
    if (!this.config.token) {
      this.handleError(new Error('Local SDK IPC token missing.'));
      return;
    }
    this.socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: this.config.token })}\n`);
  }
  handleData(chunk) {
    const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    this.buffer += data;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        this.handleError(error);
        continue;
      }
      if (parsed.type === HANDSHAKE_TYPE) {
        if (parsed.ok === true) {
          if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
          }
          this.readyResolve?.();
        } else {
          if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
          }
          this.readyReject?.(new Error(parsed.error || 'Local SDK IPC handshake rejected'));
          this.restart();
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
  handleError(error) {
    this.cleanup(error);
  }
  handleClose() {
    this.cleanup(new Error('Local SDK IPC connection closed'));
  }
  cleanup(error) {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.readyPromise = null;
    this.readyResolve = undefined;
    this.readyReject = undefined;
    for (const pending of this.pendingResponses.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingResponses.clear();
  }
  close() {
    this.cleanup(new Error('Local SDK IPC connection closed by client'));
  }
  async send(payload, timeoutMs) {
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
      this.socket.write(`${JSON.stringify(payload)}\n`);
    });
  }
}
const connectionPool = new Map();
const closeLocalSdkIpcConnections = () => {
  for (const connection of connectionPool.values()) {
    connection.close();
  }
  connectionPool.clear();
  for (const helper of persistentHelpers.values()) {
    helper.destroy();
  }
  persistentHelpers.clear();
};
exports.closeLocalSdkIpcConnections = closeLocalSdkIpcConnections;
const getConnection = configPath => {
  if (!connectionPool.has(configPath)) {
    connectionPool.set(configPath, new PersistentIpcConnection(configPath));
  }
  return connectionPool.get(configPath);
};
const resetConnection = configPath => {
  const existing = connectionPool.get(configPath);
  if (existing) {
    existing.close();
    connectionPool.delete(configPath);
  }
};
async function callLocalSdkIpc(request, options) {
  if (shouldLogIpc()) {
    console.error('[sdk-ipc] request', { method: request.method, path: request.path });
  }
  const configPath = resolveConfigPath(options?.configPath);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const config = loadConfig(configPath);
  const helperPath = resolveHelperPath(config);
  const helperAvailable = Boolean(helperPath && fs_1.default.existsSync(helperPath));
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
    typeof crypto_1.default.randomUUID === 'function'
      ? crypto_1.default.randomUUID()
      : crypto_1.default.randomBytes(16).toString('hex');
  const payload = { id: requestId, request };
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
      const canRetry = shouldRetrySocket(message) && attempt < maxSocketAttempts;
      if (!canRetry) {
        throw error;
      }
      resetConnection(configPath);
      await delay(SOCKET_RETRY_DELAYS_MS[attempt - 1] ?? SOCKET_RETRY_DELAYS_MS.at(-1) ?? 300);
    }
  }
  throw new Error('Local SDK IPC retry attempts exhausted.');
}
function createLocalClient(options) {
  const fetchImpl = (0, exports.createIpcFetch)(options);
  const baseUrl = 'http://localhost';
  const desktop = (0, desktop_client_1.createDesktopClient)({ baseUrl, fetch: fetchImpl });
  return {
    GET: (path, options) => desktop.GET(path, options),
    POST: (path, options) => desktop.POST(path, options),
    PUT: (path, options) => desktop.PUT(path, options),
    PATCH: (path, options) => desktop.PATCH(path, options),
    DELETE: (path, options) => desktop.DELETE(path, options),
  };
}
exports.resolveLocalSdkConfigPath = resolveConfigPath;
