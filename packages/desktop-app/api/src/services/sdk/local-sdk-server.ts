import { resolveLocalSdkHttpBaseUrl } from './local-sdk-http-endpoint';
import { writeLocalSdkJson } from './local-sdk-json';
import type { LocalSdkIpcHandshakeSuccess, LocalSdkIpcValidationRejection } from '@aglit-ai/types/generated/runtime-api-types';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';

import { BaseRouter } from '../../utils/base-router';
import { COMPUTER_USE_CONTROL_PATH, executeComputerUseControl } from './computer-use-control';
import { PathManager } from '../../utils/path-manager';
import { resolveLocalSdkUnixEndpoint } from './local-sdk-endpoint';
export { publishLocalSdkConfigForGeneration } from './local-sdk-generation-config';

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
  createdAt: string;
  updatedAt: string;
};

type IpcRequest = {
  id: string;
  request: {
    method: string;
    path: string;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  };
};

const IPC_VERSION = 1;
const IPC_DIR_NAME = 'ipc';
const IPC_CONFIG_NAME = 'sdk-ipc.json';
const IPC_TOKEN_NAME = 'sdk-token.json';
const XPC_ENDPOINT_NAME = 'sdk-xpc.endpoint';
const HANDSHAKE_TYPE = 'handshake';
const MAX_SOCKET_BUFFER_BYTES =
  Number.parseInt(process.env.AGLIT_SDK_IPC_MAX_BUFFER_BYTES || '', 10) || 2 * 1024 * 1024;
const MAX_IPC_LINE_BYTES =
  Number.parseInt(process.env.AGLIT_SDK_IPC_MAX_LINE_BYTES || '', 10) || 512 * 1024;
const HANDSHAKE_TIMEOUT_MS =
  Number.parseInt(process.env.AGLIT_SDK_IPC_HANDSHAKE_TIMEOUT_MS || '', 10) || 10_000;
const SOCKET_IDLE_TIMEOUT_MS =
  Number.parseInt(process.env.AGLIT_SDK_IPC_IDLE_TIMEOUT_MS || '', 10) || 120_000;
const ENDPOINT_VISIBILITY_CHECK_MS =
  Number.parseInt(process.env.AGLIT_SDK_IPC_ENDPOINT_VISIBILITY_CHECK_MS || '', 10) || 5_000;
const MAX_IN_FLIGHT_REQUESTS =
  Number.parseInt(process.env.AGLIT_SDK_IPC_MAX_IN_FLIGHT || '', 10) || 8;

const resolveIpcDir = (): string =>
  process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(PathManager.getUserDataPath(), IPC_DIR_NAME);

const resolveConfigPath = (): string => {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(resolveIpcDir(), IPC_CONFIG_NAME);
};

const resolveTokenPath = (ipcDir: string): string => path.join(ipcDir, IPC_TOKEN_NAME);

const resolveXpcEndpointPath = (ipcDir: string): string => path.join(ipcDir, XPC_ENDPOINT_NAME);

const getElectronAppId = (): string =>
  process.env.ELECTRON_APP_ID?.trim() ||
  (process.env.NODE_ENV === 'development' ? 'ai.aglit.desktop.dev' : 'ai.aglit.desktop');

const resolveXpcServiceName = (): string =>
  process.env.AGLIT_SDK_XPC_SERVICE_NAME?.trim() || `${getElectronAppId()}.sdk.broker`;

const isXpcOnly = (): boolean => {
  const override = process.env.AGLIT_SDK_XPC_ONLY?.trim();
  if (override === '1') {
    return process.platform === 'darwin';
  }
  return false;
};

const ensureIpcDir = (dirPath: string): void => {
  try {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      fs.chmodSync(dirPath, 0o700);
      // The bootstrap token reader also requires a private profile directory.
      // Electron creates userData as 0755, which made every authenticated
      // readiness probe fail until the candidate timed out.
      const profileDir = path.dirname(dirPath);
      const profile = fs.lstatSync(profileDir);
      if (profile.isDirectory() && !profile.isSymbolicLink() &&
          profile.uid === process.getuid?.() && (profile.mode & 0o077)) {
        fs.chmodSync(profileDir, 0o700);
        console.info('[LocalSDK] Restricted profile directory to owner-only access');
      }
    }
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to create IPC directory:', error);
  }
};

const resolvePipeName = (seed: string): string => {
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12);
  return `\\\\.\\pipe\\aglit-ai-sdk-${hash}`;
};

const resolveEndpointName = (generationIdOverride?: string): string => {
  const generationId =
    generationIdOverride?.trim() || process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
  if (!generationId) {
    return 'sdk';
  }
  return `sdk-${generationId.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 96)}`;
};

const resolveEndpoint = (
  ipcDir: string,
  generationIdOverride?: string
): { transport: IpcTransport; endpoint: string } => {
  const endpointName = resolveEndpointName(generationIdOverride);
  if (process.platform === 'win32') {
    return { transport: 'pipe', endpoint: resolvePipeName(`${ipcDir}-${endpointName}`) };
  }
  return { transport: 'unix', endpoint: resolveLocalSdkUnixEndpoint(ipcDir, endpointName) };
};

const resolveConflictRecoveryEndpoint = (
  ipcDir: string
): { transport: IpcTransport; endpoint: string } => {
  const suffix = `${process.pid.toString(36)}-${Date.now().toString(36)}`;
  if (process.platform === 'win32') {
    const hash = crypto
      .createHash('sha256')
      .update(`${ipcDir}-${suffix}`)
      .digest('hex')
      .slice(0, 16);
    return { transport: 'pipe', endpoint: `\\\\.\\pipe\\aglit-ai-sdk-${hash}` };
  }
  return { transport: 'unix', endpoint: resolveLocalSdkUnixEndpoint(ipcDir, `sdk-${suffix}`) };
};

const shouldRotateTokenOnStart = (): boolean => {
  // The stable deploy supervisor owns the shared localhost SDK credential. A
  // supervised generation may listen on a different internal port/socket, but
  // it must inherit that credential instead of rotating the shared token file.
  // Otherwise merely starting a candidate generation invalidates sdk-ipc.json
  // before promotion and every existing MCP/SDK client starts receiving 401s.
  if (process.env.AGLIT_SUPERVISED_GENERATION === '1') {
    return false;
  }
  const raw = process.env.AGLIT_SDK_ROTATE_TOKEN_ON_START?.trim().toLowerCase();
  if (!raw) {
    return process.env.NODE_ENV !== 'production';
  }
  return raw === '1' || raw === 'true' || raw === 'yes';
};

const loadConfig = (configPath: string): LocalSdkIpcConfig | null => {
  try {
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as LocalSdkIpcConfig;
    if (parsed?.transport === 'xpc') {
      return parsed;
    }
    if (!parsed?.token || !parsed.endpoint) {
      return null;
    }
    return parsed;
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to read IPC config:', error);
    return null;
  }
};

const loadToken = (tokenPath: string): string | null => {
  try {
    if (!fs.existsSync(tokenPath)) {
      return null;
    }
    const raw = fs.readFileSync(tokenPath, 'utf8');
    const parsed = JSON.parse(raw) as { token?: string };
    if (typeof parsed?.token === 'string' && parsed.token.trim()) {
      return parsed.token.trim();
    }
    return null;
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to read IPC token file:', error);
    return null;
  }
};

const writeToken = (tokenPath: string, token: string): void => {
  try {
    writeLocalSdkJson(tokenPath, { token });
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to write IPC token file:', error);
  }
};

const writeConfig = (configPath: string, config: LocalSdkIpcConfig): void => {
  try {
    writeLocalSdkJson(configPath, config);
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to write IPC config:', error);
  }
};

const shouldPublishConfigOnStart = (): boolean => {
  return process.env.AGLIT_SUPERVISED_GENERATION !== '1';
};

const ensureConfigOnDisk = (config: LocalSdkIpcConfig): void => {
  const configPath = resolveConfigPath();
  const ipcDir = resolveIpcDir();
  const xpcEndpointPath = resolveXpcEndpointPath(ipcDir);
  const xpcServiceName = resolveXpcServiceName();
  const payload = isXpcOnly()
    ? buildClientConfig(config, config.helperPath, xpcEndpointPath, xpcServiceName)
    : config;
  const existing = loadConfig(configPath);
  if (existing) {
    const fields: Array<keyof LocalSdkIpcConfig> = [
      'version',
      'transport',
      'endpoint',
      'token',
      'helperPath',
      'xpcEndpointPath',
      'xpcServiceName',
      'httpBaseUrl',
    ];
    const isSame = fields.every(field => existing[field] === payload[field]);
    if (isSame) {
      return;
    }
  }
  writeConfig(configPath, payload);
  if (!fs.existsSync(configPath)) {
    console.warn('⚠️ [LocalSDK] IPC config still missing after write attempt.');
  }
};

const buildClientConfig = (
  base: LocalSdkIpcConfig,
  helperPath: string | undefined,
  xpcEndpointPath: string,
  xpcServiceName: string
): LocalSdkIpcConfig => ({
  version: base.version,
  transport: 'xpc',
  // Include socket endpoint/token for Electron to configure the XPC broker
  endpoint: base.endpoint,
  token: base.token,
  helperPath,
  xpcEndpointPath,
  xpcServiceName,
  httpBaseUrl: base.httpBaseUrl,
  createdAt: base.createdAt,
  updatedAt: base.updatedAt,
});

const createConflictRecoveryConfig = (
  previous: LocalSdkIpcConfig,
  options: { preserveCreatedAt?: boolean } = {}
): LocalSdkIpcConfig => {
  const ipcDir = resolveIpcDir();
  ensureIpcDir(ipcDir);
  const tokenPath = resolveTokenPath(ipcDir);
  const now = new Date().toISOString();
  const { transport, endpoint } = resolveConflictRecoveryEndpoint(ipcDir);
  // Endpoint conflicts and unlinked Unix sockets require a new address, not a new credential.
  // The stable supervisor owns the shared localhost HTTP token; rotating it here invalidates
  // already-running MCP clients even though their stable supervisor address never changed.
  const persistedToken = loadToken(tokenPath);
  const token = persistedToken || previous.token || crypto.randomBytes(32).toString('hex');
  if (!persistedToken) {
    writeToken(tokenPath, token);
  }
  let helperPath = previous.helperPath;
  try {
    helperPath = PathManager.getSdkIpcHelperPath();
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to resolve SDK IPC helper path during recovery:', error);
  }
  return {
    version: IPC_VERSION,
    transport,
    endpoint,
    token,
    helperPath,
    httpBaseUrl: previous.httpBaseUrl,
    xpcEndpointPath: isXpcOnly() ? resolveXpcEndpointPath(ipcDir) : undefined,
    xpcServiceName: isXpcOnly() ? resolveXpcServiceName() : undefined,
    createdAt: options.preserveCreatedAt === false ? now : previous.createdAt || now,
    updatedAt: now,
  };
};

const loadOrCreateConfig = (
  options: { forceNewToken?: boolean; publishConfig?: boolean } = {}
): LocalSdkIpcConfig => {
  const ipcDir = resolveIpcDir();
  ensureIpcDir(ipcDir);
  const configPath = resolveConfigPath();
  const tokenPath = resolveTokenPath(ipcDir);
  const xpcEndpointPath = resolveXpcEndpointPath(ipcDir);
  const xpcServiceName = resolveXpcServiceName();
  const existing = loadConfig(configPath);
  const now = new Date().toISOString();
  const configuredHttpPort = (process.env.SERVER_PORT || process.env.PORT || '').trim();
  const httpBaseUrl = /^\d+$/.test(configuredHttpPort)
    ? resolveLocalSdkHttpBaseUrl(Number(configuredHttpPort))
    : undefined;
  const forceNewToken = options.forceNewToken === true;
  const publishConfig = options.publishConfig !== false;
  let helperPath: string | undefined;
  try {
    helperPath = PathManager.getSdkIpcHelperPath();
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to resolve SDK IPC helper path:', error);
  }

  if (existing && !isXpcOnly() && !forceNewToken) {
    const desiredEndpoint = resolveEndpoint(ipcDir);
    const persistedToken = loadToken(tokenPath);
    if (persistedToken && existing.token !== persistedToken) {
      const updated: LocalSdkIpcConfig = {
        ...existing,
        transport: desiredEndpoint.transport,
        endpoint: desiredEndpoint.endpoint,
        token: persistedToken,
        helperPath,
        httpBaseUrl,
        updatedAt: now,
      };
      if (publishConfig) {
        writeConfig(configPath, updated);
      }
      return updated;
    }
    if (existing.transport === 'xpc') {
      const { transport, endpoint } = desiredEndpoint;
      const token = crypto.randomBytes(32).toString('hex');
      writeToken(tokenPath, token);
      const updated: LocalSdkIpcConfig = {
        version: IPC_VERSION,
        transport,
        endpoint,
        token,
        helperPath,
        httpBaseUrl,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      };
      if (publishConfig) {
        writeConfig(configPath, updated);
      }
      return updated;
    }
    if (
      existing.transport !== desiredEndpoint.transport ||
      existing.endpoint !== desiredEndpoint.endpoint
    ) {
      const updated: LocalSdkIpcConfig = {
        ...existing,
        transport: desiredEndpoint.transport,
        endpoint: desiredEndpoint.endpoint,
        helperPath,
        httpBaseUrl,
        updatedAt: now,
      };
      if (publishConfig) {
        writeConfig(configPath, updated);
      }
      return updated;
    }
    if (helperPath && existing.helperPath !== helperPath) {
      const updated: LocalSdkIpcConfig = {
        ...existing,
        helperPath,
        httpBaseUrl,
        updatedAt: now,
      };
      if (publishConfig) {
        writeConfig(configPath, updated);
      }
      return updated;
    }
    if (!helperPath && existing.helperPath) {
      const { helperPath: _staleHelperPath, ...updatedWithoutHelperPath } = existing;
      const updated: LocalSdkIpcConfig = {
        ...updatedWithoutHelperPath,
        httpBaseUrl,
        updatedAt: now,
      };
      if (publishConfig) {
        writeConfig(configPath, updated);
      }
      return updated;
    }
    if (existing.httpBaseUrl !== httpBaseUrl) {
      const updated: LocalSdkIpcConfig = {
        ...existing,
        httpBaseUrl,
        updatedAt: now,
      };
      if (publishConfig) {
        writeConfig(configPath, updated);
      }
      return updated;
    }
    return existing;
  }

  const { transport, endpoint } = resolveEndpoint(ipcDir);
  const existingToken = forceNewToken ? null : loadToken(tokenPath);
  const token = existingToken || crypto.randomBytes(32).toString('hex');
  if (!existingToken) {
    writeToken(tokenPath, token);
  }
  const config: LocalSdkIpcConfig = {
    version: IPC_VERSION,
    transport,
    endpoint,
    token,
    helperPath,
    httpBaseUrl,
    xpcEndpointPath: isXpcOnly() ? xpcEndpointPath : undefined,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (isXpcOnly()) {
    const clientConfig = buildClientConfig(config, helperPath, xpcEndpointPath, xpcServiceName);
    if (publishConfig) {
      writeConfig(configPath, clientConfig);
    }
  } else if (publishConfig) {
    writeConfig(configPath, config);
  }
  return config;
};

const writeSocketPermissions = (endpoint: string): void => {
  if (process.platform === 'win32') {
    return;
  }
  try {
    fs.chmodSync(endpoint, 0o600);
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to chmod IPC socket:', error);
  }
};

const sendPayload = (socket: net.Socket, payload: Record<string, unknown>): void => {
  socket.write(`${JSON.stringify(payload)}\n`);
};



const tokensMatch = (provided: string, expected: string): boolean => {
  const providedBuf = Buffer.from(String(provided || ''), 'utf8');
  const expectedBuf = Buffer.from(String(expected || ''), 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  } catch {
    return false;
  }
};

// New connections follow the same current private credential authority as HTTP.
// Missing/unsafe files never fall back to a credential cached by an older generation.
const readCurrentHandshakeToken = (configPath: string, tokenPath: string): string | null => {
  const readPrivateJson = (filePath: string): { token?: unknown } => {
    if (fs.lstatSync(filePath).isSymbolicLink()) throw new Error('Unsafe SDK credential file');
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size < 1 || stat.size > 32 * 1024 ||
          (typeof process.getuid === 'function' &&
            (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
        throw new Error('Unsafe SDK credential file');
      }
      const buffer = Buffer.alloc(32 * 1024 + 1);
      const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (length !== stat.size) throw new Error('SDK credential file changed during read');
      return JSON.parse(buffer.subarray(0, length).toString('utf8'));
    } finally { fs.closeSync(fd); }
  };
  try {
    const config = readPrivateJson(configPath);
    const persisted = readPrivateJson(tokenPath);
    const token = typeof config?.token === 'string' ? config.token.trim() : '';
    return token && typeof persisted?.token === 'string' && persisted.token.trim() === token
      ? token : null;
  } catch { return null; }
};

export type LocalSdkServerHandle = {
  server: net.Server;
  config: LocalSdkIpcConfig;
};

type LocalSdkServerOptions = {
  onConfigChanged?: (config: LocalSdkIpcConfig) => void;
};

type LocalSdkServerWithMonitor = net.Server & {
  __aglitEndpointVisibilityMonitor?: NodeJS.Timeout;
};

const startLocalSdkServerWithConflictRecovery = (
  options: LocalSdkServerOptions = {}
): LocalSdkServerHandle | null => {
  if (process.env.AGLIT_DISABLE_LOCAL_SDK_IPC === '1') {
    return null;
  }

  const publishConfigOnStart = shouldPublishConfigOnStart();
  let config = loadOrCreateConfig({
    forceNewToken: shouldRotateTokenOnStart(),
    publishConfig: publishConfigOnStart,
  });
  if (publishConfigOnStart) {
    ensureConfigOnDisk(config);
  }
  if (!config.endpoint || !config.token) {
    throw new Error('Local SDK IPC config missing endpoint or token.');
  }

  const credentialConfigPath = process.env.AGLIT_API_SDK_IPC_CONFIG_PATH?.trim() || resolveConfigPath();
  const credentialTokenPath = resolveTokenPath(resolveIpcDir());
  const server = net.createServer();
  const handle: LocalSdkServerHandle = { server, config };
  let activeEndpoint = config.endpoint;
  let endpointRecoveryInFlight = false;

  const publishConfig = (nextConfig: LocalSdkIpcConfig) => {
    config = nextConfig;
    handle.config = nextConfig;
    ensureConfigOnDisk(nextConfig);
    options.onConfigChanged?.(nextConfig);
  };

  const listenOnEndpoint = (
    nextConfig: LocalSdkIpcConfig,
    reason?: string,
    options: { publishAfterListen?: boolean } = {}
  ) => {
    const endpoint = nextConfig.endpoint;
    if (!endpoint) {
      throw new Error('Local SDK recovery config missing endpoint.');
    }
    activeEndpoint = endpoint;
    server.listen(endpoint, () => {
      writeSocketPermissions(endpoint);
      if (options.publishAfterListen) {
        publishConfig(nextConfig);
      }
      const suffix = reason ? ` (${reason})` : '';
      console.log(`[LocalSDK] IPC server listening on ${endpoint}${suffix}`);
    });
  };

  server.on('connection', socket => {
    socket.setEncoding('utf8');
    let buffer = '';
    let authenticated = false;
    let handshakeComplete = false;
    const client = new AbortController();
    const pendingBeforeHandshake: string[] = [];
    const pendingRequestLines: string[] = [];
    let inFlightRequests = 0;
    const handshakeTimer = setTimeout(() => {
      if (!authenticated) {
        sendPayload(socket, { type: HANDSHAKE_TYPE, ok: false, error: 'handshake_timeout' });
        socket.destroy();
      }
    }, HANDSHAKE_TIMEOUT_MS);
    handshakeTimer.unref?.();
    socket.setTimeout(SOCKET_IDLE_TIMEOUT_MS, () => {
      // Keep long-running tool calls alive: IPC can legitimately be quiet for minutes
      // while a tool executes, and destroying the socket here would cause the client to
      // receive "Local SDK IPC connection closed" even when the tool later succeeds.
      const hasActiveWork =
        inFlightRequests > 0 || pendingRequestLines.length > 0 || pendingBeforeHandshake.length > 0;
      if (hasActiveWork) {
        socket.setTimeout(SOCKET_IDLE_TIMEOUT_MS);
        return;
      }
      socket.destroy();
    });

    const processRequestQueue = () => {
      while (inFlightRequests < MAX_IN_FLIGHT_REQUESTS && pendingRequestLines.length > 0) {
        const line = pendingRequestLines.shift();
        if (!line) {
          continue;
        }
        inFlightRequests += 1;
        void handleLine(line).finally(() => {
          inFlightRequests = Math.max(0, inFlightRequests - 1);
          processRequestQueue();
        });
      }
    };

    const handleLine = async (line: string) => {
      if (!line.trim()) {
        return;
      }
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        sendPayload(socket, { ok: false, error: 'invalid_json' });
        socket.destroy();
        return;
      }

      if (!authenticated) {
        const token = typeof message?.token === 'string' ? message.token : '';
        const expectedToken = readCurrentHandshakeToken(credentialConfigPath, credentialTokenPath);
        if (message?.type !== HANDSHAKE_TYPE || !expectedToken || !tokensMatch(token, expectedToken)) {
          sendPayload(socket, { type: HANDSHAKE_TYPE, ok: false, error: 'unauthorized' });
          socket.destroy();
          return;
        }
        authenticated = true;
        clearTimeout(handshakeTimer);
        handshakeComplete = true;
        sendPayload(socket, { type: HANDSHAKE_TYPE, ok: true, version: IPC_VERSION,
          capabilities: { validationRejection: true } } satisfies
          LocalSdkIpcHandshakeSuccess);
        for (const pendingLine of pendingBeforeHandshake) {
          pendingRequestLines.push(pendingLine);
        }
        pendingBeforeHandshake.length = 0;
        processRequestQueue();
        return;
      }

      const requestId = message?.id;
      const request = message?.request;
      if (typeof requestId !== 'string' || !request || typeof request !== 'object') {
        sendPayload(socket, { ok: false, error: 'invalid_request' });
        return;
      }

      try {
        if (request.path === COMPUTER_USE_CONTROL_PATH) {
          const result = await executeComputerUseControl(request, client.signal);
          sendPayload(socket, { id: requestId, ok: true, result });
          return;
        }
        // Preserve the actual validation response only on this existing authenticated
        // tool route. It is a pre-execution rejection, never a tool audit record.
        const toolRoute = request.method === 'POST' &&
          /^\/agents\/[^/?]+\/tools\/execute$/.test(request.path);
        const chatInitRoute = request.method === 'POST' && request.path === '/chats/init';
        const result = await BaseRouter.handleApiRequest(
          {
            method: request.method,
            path: request.path,
            body: request.body,
            params: request.params,
            headers: request.headers,
          },
          { isIpc: true, ...(toolRoute || chatInitRoute ? { allowError: true } : {}) }
        );
        if ((toolRoute || chatInitRoute) && Number.isInteger(result?.statusCode) && 'body' in result) {
          const { statusCode, body } = result;
          if (statusCode >= 400) {
            // Match BaseRouter's legacy error string; existing SDK callers still reject.
            const detail = typeof body?.error === 'string' ? body.error :
              typeof body?.error?.message === 'string' ? body.error.message :
              typeof body?.message === 'string' ? body.message :
              body?.error ? JSON.stringify(body.error) : 'Unknown error';
            const validation = statusCode < 500 && body?.jsonrpc === '2.0' &&
              typeof body.id === 'string' && body.id === request.body?.id &&
              request.body?.method === 'tools/call' &&
              body.error?.code === -32602 && typeof body.error.message === 'string' &&
              typeof body.error.data?.action === 'string' &&
              body.error.data.action === request.body?.params?.arguments?.action &&
              Array.isArray(body.error.data?.issues) &&
              Array.isArray(body.error.data?.unknownFields) &&
              Buffer.byteLength(JSON.stringify(body)) <= 65536;
            const validationRejection = validation ? { statusCode, body } as
              LocalSdkIpcValidationRejection : undefined;
            const modelRejection = chatInitRoute && body?.code === 'MODEL_UNAVAILABLE' &&
              (statusCode === 422 || statusCode === 503) && typeof body.error === 'string' &&
              Buffer.byteLength(JSON.stringify(body)) <= 65536
              ? { code: body.code, status: statusCode, reason: body.reason, availableModels: body.availableModels }
              : undefined;
            sendPayload(socket, { id: requestId, ok: false,
              error: `HTTP ${statusCode}: ${detail}`,
              ...(validationRejection ? { validationRejection } : {}),
              ...(modelRejection ? { modelRejection } : {}) });
          } else {
            sendPayload(socket, { id: requestId, ok: true, result: body });
          }
        } else {
          sendPayload(socket, { id: requestId, ok: true, result });
        }
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        sendPayload(socket, { id: requestId, ok: false, error: messageText });
      }
    };

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_SOCKET_BUFFER_BYTES) {
        sendPayload(socket, { ok: false, error: 'payload_too_large' });
        socket.destroy();
        return;
      }
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.length > MAX_IPC_LINE_BYTES) {
          sendPayload(socket, { ok: false, error: 'line_too_large' });
          socket.destroy();
          return;
        }
        if (!handshakeComplete) {
          if (!authenticated) {
            void handleLine(line);
          } else {
            pendingBeforeHandshake.push(line);
          }
        } else {
          pendingRequestLines.push(line);
          processRequestQueue();
        }
      }
    });

    socket.on('close', () => {
      client.abort(new Error('Permission setup client disconnected'));
      clearTimeout(handshakeTimer);
    });

    socket.on('error', error => {
      console.warn('[LocalSDK] IPC socket error:', error);
    });
  });

  let didRetryStaleSocketBind = false;
  let didRetryConflictRecovery = false;
  server.on('error', error => {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (config.transport === 'unix' && code === 'EADDRINUSE' && !didRetryStaleSocketBind) {
      didRetryStaleSocketBind = true;
      void (async () => {
        // Do not unlink the contested socket here. In managed/recovery launches there can be
        // overlapping app processes; a fast connect probe can race and incorrectly classify the
        // other process' live socket as stale. Unlinking it leaves the live server holding an
        // anonymous socket while sdk-ipc.json points to a path that no new client can connect to.
        // Publish a unique recovery endpoint instead so clients always get a connectable path.
        if (!didRetryConflictRecovery) {
          didRetryConflictRecovery = true;
          try {
            const recoveredConfig = createConflictRecoveryConfig(config);
            listenOnEndpoint(recoveredConfig, 'after live socket conflict recovery', {
              publishAfterListen: publishConfigOnStart,
            });
            return;
          } catch (recoveryError) {
            console.error('[LocalSDK] IPC conflict recovery failed:', recoveryError);
          }
        }
        console.error('[LocalSDK] IPC server error:', error);
      })();
      return;
    }
    if (code === 'EADDRINUSE' && !didRetryConflictRecovery) {
      didRetryConflictRecovery = true;
      try {
        const recoveredConfig = createConflictRecoveryConfig(config);
        listenOnEndpoint(recoveredConfig, 'after conflict recovery', {
          publishAfterListen: publishConfigOnStart,
        });
        return;
      } catch (recoveryError) {
        console.error('[LocalSDK] IPC conflict recovery failed:', recoveryError);
      }
    }
    console.error('[LocalSDK] IPC server error:', error);
  });

  listenOnEndpoint(config);
  const endpointVisibilityMonitor = setInterval(() => {
    if (config.transport !== 'unix' || !activeEndpoint || endpointRecoveryInFlight) {
      return;
    }
    if (fs.existsSync(activeEndpoint)) {
      return;
    }
    endpointRecoveryInFlight = true;
    console.warn(
      `[LocalSDK] Published IPC socket path disappeared; rotating endpoint from ${activeEndpoint}`
    );
    try {
      const recoveredConfig = createConflictRecoveryConfig(config);
      server.close(error => {
        if (error) {
          console.warn('[LocalSDK] Failed to close unlinked IPC server before recovery:', error);
        }
        try {
          listenOnEndpoint(recoveredConfig, 'after missing socket path recovery', {
            publishAfterListen: publishConfigOnStart,
          });
        } finally {
          endpointRecoveryInFlight = false;
        }
      });
    } catch (error) {
      endpointRecoveryInFlight = false;
      console.error('[LocalSDK] Missing socket path recovery failed:', error);
    }
  }, ENDPOINT_VISIBILITY_CHECK_MS);
  endpointVisibilityMonitor.unref?.();
  (server as LocalSdkServerWithMonitor).__aglitEndpointVisibilityMonitor =
    endpointVisibilityMonitor;
  return handle;
};

export function startLocalSdkServer(
  options: LocalSdkServerOptions = {}
): LocalSdkServerHandle | null {
  return startLocalSdkServerWithConflictRecovery(options);
}

export function stopLocalSdkServer(server: net.Server | null): void {
  if (!server) {
    return;
  }
  const monitor = (server as LocalSdkServerWithMonitor).__aglitEndpointVisibilityMonitor;
  if (monitor) {
    clearInterval(monitor);
    delete (server as LocalSdkServerWithMonitor).__aglitEndpointVisibilityMonitor;
  }
  try {
    server.close();
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to close IPC server:', error);
  }
}
