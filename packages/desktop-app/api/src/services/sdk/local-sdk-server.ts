import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';

import { BaseRouter } from '../../utils/base-router';
import { PathManager } from '../../utils/path-manager';

type IpcTransport = 'pipe' | 'unix' | 'xpc';

type LocalSdkIpcConfig = {
  version: number;
  transport: IpcTransport;
  endpoint?: string;
  token?: string;
  helperPath?: string;
  xpcEndpointPath?: string;
  xpcServiceName?: string;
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
  if (override === '0') {
    return false;
  }
  if (override === '1') {
    return process.platform === 'darwin';
  }
  if (process.env.NODE_ENV !== 'production') {
    return false;
  }
  return process.platform === 'darwin';
};

const ensureIpcDir = (dirPath: string): void => {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to create IPC directory:', error);
  }
};

const resolvePipeName = (seed: string): string => {
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12);
  return `\\\\.\\pipe\\aglit-ai-sdk-${hash}`;
};

const resolveEndpoint = (ipcDir: string): { transport: IpcTransport; endpoint: string } => {
  if (process.platform === 'win32') {
    return { transport: 'pipe', endpoint: resolvePipeName(ipcDir) };
  }
  return { transport: 'unix', endpoint: path.join(ipcDir, 'sdk.sock') };
};

const shouldRotateTokenOnStart = (): boolean => {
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
    fs.writeFileSync(tokenPath, JSON.stringify({ token }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to write IPC token file:', error);
  }
};

const writeConfig = (configPath: string, config: LocalSdkIpcConfig): void => {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to write IPC config:', error);
  }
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
  createdAt: base.createdAt,
  updatedAt: base.updatedAt,
});

const loadOrCreateConfig = (options: { forceNewToken?: boolean } = {}): LocalSdkIpcConfig => {
  const ipcDir = resolveIpcDir();
  ensureIpcDir(ipcDir);
  const configPath = resolveConfigPath();
  const tokenPath = resolveTokenPath(ipcDir);
  const xpcEndpointPath = resolveXpcEndpointPath(ipcDir);
  const xpcServiceName = resolveXpcServiceName();
  const existing = loadConfig(configPath);
  const now = new Date().toISOString();
  const forceNewToken = options.forceNewToken === true;
  let helperPath: string | undefined;
  try {
    helperPath = PathManager.getSdkIpcHelperPath();
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to resolve SDK IPC helper path:', error);
  }

  if (existing && !isXpcOnly() && !forceNewToken) {
    if (existing.transport === 'xpc') {
      const { transport, endpoint } = resolveEndpoint(ipcDir);
      const token = crypto.randomBytes(32).toString('hex');
      writeToken(tokenPath, token);
      const updated: LocalSdkIpcConfig = {
        version: IPC_VERSION,
        transport,
        endpoint,
        token,
        helperPath,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      };
      writeConfig(configPath, updated);
      return updated;
    }
    if (helperPath && existing.helperPath !== helperPath) {
      const updated: LocalSdkIpcConfig = {
        ...existing,
        helperPath,
        updatedAt: now,
      };
      writeConfig(configPath, updated);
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
    xpcEndpointPath: isXpcOnly() ? xpcEndpointPath : undefined,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (isXpcOnly()) {
    const clientConfig = buildClientConfig(config, helperPath, xpcEndpointPath, xpcServiceName);
    writeConfig(configPath, clientConfig);
  } else {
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

export type LocalSdkServerHandle = {
  server: net.Server;
  config: LocalSdkIpcConfig;
};

export function startLocalSdkServer(): LocalSdkServerHandle | null {
  if (process.env.AGLIT_DISABLE_LOCAL_SDK_IPC === '1') {
    return null;
  }

  const config = loadOrCreateConfig({ forceNewToken: shouldRotateTokenOnStart() });
  ensureConfigOnDisk(config);
  if (!config.endpoint || !config.token) {
    throw new Error('Local SDK IPC config missing endpoint or token.');
  }
  const server = net.createServer();

  server.on('connection', socket => {
    socket.setEncoding('utf8');
    // Use array for O(n) buffer building instead of O(n²) string concatenation
    const chunks: string[] = [];
    let authenticated = false;
    // Handshake must complete before processing requests, but after that requests run concurrently
    let handshakeComplete = false;
    const pendingBeforeHandshake: string[] = [];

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
        if (message?.type !== HANDSHAKE_TYPE || token !== config.token) {
          sendPayload(socket, { type: HANDSHAKE_TYPE, ok: false, error: 'unauthorized' });
          socket.destroy();
          return;
        }
        authenticated = true;
        handshakeComplete = true;
        sendPayload(socket, { type: HANDSHAKE_TYPE, ok: true, version: IPC_VERSION });
        // Process any requests that arrived during handshake - concurrently
        for (const pendingLine of pendingBeforeHandshake) {
          handleLine(pendingLine); // Fire and forget - concurrent execution
        }
        pendingBeforeHandshake.length = 0;
        return;
      }

      const requestId = message?.id;
      const request = message?.request;
      if (typeof requestId !== 'string' || !request || typeof request !== 'object') {
        sendPayload(socket, { ok: false, error: 'invalid_request' });
        return;
      }

      try {
        const result = await BaseRouter.handleApiRequest(
          {
            method: request.method,
            path: request.path,
            body: request.body,
            params: request.params,
            headers: request.headers,
          },
          { isIpc: true }
        );
        sendPayload(socket, { id: requestId, ok: true, result });
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        sendPayload(socket, { id: requestId, ok: false, error: messageText });
      }
    };

    socket.on('data', (chunk: string) => {
      chunks.push(chunk);
      // Only split when we have a newline
      const combined = chunks.join('');
      const lines = combined.split('\n');
      // Keep incomplete line for next chunk
      const incomplete = lines.pop() ?? '';
      chunks.length = 0;
      if (incomplete) {
        chunks.push(incomplete);
      }
      for (const line of lines) {
        if (!handshakeComplete) {
          // Queue requests until handshake completes (handshake itself is first)
          if (!authenticated) {
            handleLine(line); // This is the handshake request
          } else {
            pendingBeforeHandshake.push(line);
          }
        } else {
          // After handshake, process requests concurrently - fire and forget
          handleLine(line);
        }
      }
    });

    socket.on('error', error => {
      console.warn('⚠️ [LocalSDK] IPC socket error:', error);
    });
  });

  server.on('error', error => {
    console.error('❌ [LocalSDK] IPC server error:', error);
  });

  const endpoint = config.endpoint!;

  try {
    if (config.transport === 'unix' && fs.existsSync(endpoint)) {
      fs.unlinkSync(endpoint);
    }
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to clear stale IPC socket:', error);
  }

  server.listen(endpoint, () => {
    writeSocketPermissions(endpoint);
    console.log(`🔐 [LocalSDK] IPC server listening on ${endpoint}`);
  });

  return { server, config };
}

export function stopLocalSdkServer(server: net.Server | null): void {
  if (!server) {
    return;
  }
  try {
    server.close();
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to close IPC server:', error);
  }
}
