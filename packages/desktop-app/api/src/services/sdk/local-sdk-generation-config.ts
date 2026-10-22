import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import net from 'net';
import { resolveLocalSdkUnixEndpoint } from './local-sdk-endpoint';

type IpcTransport = 'pipe' | 'unix' | 'xpc';

export type LocalSdkGenerationConfig = {
  version: number;
  transport: IpcTransport;
  endpoint?: string;
  httpBaseUrl?: string;
  token?: string;
  helperPath?: string;
  xpcEndpointPath?: string;
  xpcServiceName?: string;
  createdAt: string;
  updatedAt: string;
};

const resolveUserDataPath = (): string => {
  const explicit = process.env.AGLIT_USER_DATA_PATH?.trim();
  if (explicit) return explicit;
  try {
    const electronPath = require('electron')?.app?.getPath?.('userData');
    if (typeof electronPath === 'string' && electronPath.trim()) return electronPath.trim();
  } catch {
    // Non-Electron callers use the normal platform directory below.
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || process.env.USERPROFILE || process.cwd(), 'Aglit AI');
  }
  if (process.platform === 'darwin') {
    return path.join(
      process.env.HOME || process.cwd(),
      'Library',
      'Application Support',
      'Aglit AI'
    );
  }
  const configRoot =
    process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || process.cwd(), '.config');
  return path.join(configRoot, 'Aglit AI');
};

const resolveIpcDir = (): string =>
  process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(resolveUserDataPath(), 'ipc');

const resolvePipeName = (seed: string): string => {
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12);
  return `\\\\.\\pipe\\aglit-ai-sdk-${hash}`;
};

const readJson = <T>(filePath: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
};

const writeJson = (filePath: string, value: unknown, beforeRename?: () => void): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    // Readers must see the complete previous or next config during a handoff.
    beforeRename?.();
    fs.renameSync(temporaryPath, filePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
};

const isXpcOnly = (): boolean =>
  process.platform === 'darwin' && process.env.AGLIT_SDK_XPC_ONLY?.trim() === '1';

const resolveMacAppBundlePath = (appPath: string): string => {
  if (appPath.endsWith('.app')) return appPath;
  // Source Dev records its native executable rather than the enclosing app.
  const executableDirectory = path.dirname(appPath);
  const contentsDirectory = path.dirname(executableDirectory);
  const bundle = path.dirname(contentsDirectory);
  if (path.basename(executableDirectory) !== 'MacOS' ||
      path.basename(contentsDirectory) !== 'Contents' || !bundle.endsWith('.app')) return appPath;
  if (!fs.statSync(appPath).isFile()) throw new Error('Generation SDK app executable is not a file');
  fs.accessSync(appPath, fs.constants.X_OK);
  return bundle;
};

type LocalSdkGenerationContext = { developmentEntryPath?: string };

const resolveDevelopmentSdkHelper = (entry: string): string => {
  const isMainEntry = (file: string): boolean => path.isAbsolute(file) &&
    path.basename(file) === 'main.js' && path.basename(path.dirname(file)) === 'electron' &&
    path.basename(path.dirname(path.dirname(file))) === 'desktop-app';
  if (!isMainEntry(entry)) throw new Error('Generation SDK requires its selected development entry');
  const selectedEntry = fs.realpathSync(entry);
  if (!isMainEntry(selectedEntry) || !fs.statSync(selectedEntry).isFile())
    throw new Error('Generation SDK development entry is not a file');
  const helper = path.resolve(path.dirname(selectedEntry), '..', 'bin', 'sdk-xpc-client');
  const helperStat = fs.lstatSync(helper);
  if (!helperStat.isFile() || helperStat.isSymbolicLink() || fs.realpathSync(helper) !== helper)
    throw new Error('Generation SDK development helper is not a regular file');
  fs.accessSync(helper, fs.constants.X_OK);
  return helper;
};

export const publishLocalSdkConfigForGeneration = (
  generationId: string,
  appPath: string,
  stableHttpPort: number,
  options: LocalSdkGenerationContext & {
    requireExistingCredentials?: boolean; assertCurrentOwner?: () => void;
  } = {}
): LocalSdkGenerationConfig | null => {
  const normalizedGenerationId = generationId.trim();
  if (!normalizedGenerationId) return null;
  if (!Number.isInteger(stableHttpPort) || stableHttpPort < 1 || stableHttpPort > 65535) {
    throw new Error('Generation SDK publication requires an explicit stable HTTP port');
  }

  const ipcDir = resolveIpcDir();
  const configPath =
    process.env.AGLIT_SDK_IPC_CONFIG_PATH?.trim() || path.join(ipcDir, 'sdk-ipc.json');
  const tokenPath = path.join(ipcDir, 'sdk-token.json');
  const configSnapshot = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
  const tokenSnapshot = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8') : null;
  const existing = readJson<LocalSdkGenerationConfig>(configPath);
  const existingToken = readJson<{ token?: string }>(tokenPath)?.token?.trim();
  if (options.requireExistingCredentials && (!existingToken || existing?.token !== existingToken)) {
    throw new Error('SDK discovery reconciliation requires unchanged existing credentials');
  }
  const token = existingToken || existing?.token?.trim() || crypto.randomBytes(32).toString('hex');
  if (!existingToken) writeJson(tokenPath, { token });

  const endpointName = `sdk-${normalizedGenerationId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .slice(0, 96)}`;
  const transport: 'pipe' | 'unix' = process.platform === 'win32' ? 'pipe' : 'unix';
  const endpoint =
    transport === 'pipe'
      ? resolvePipeName(`${ipcDir}-${endpointName}`)
      : resolveLocalSdkUnixEndpoint(ipcDir, endpointName);
  if (options.requireExistingCredentials && transport === 'unix' &&
      (!fs.existsSync(endpoint) || !fs.statSync(endpoint).isSocket())) {
    throw new Error('Active generation SDK socket is unavailable');
  }
  const now = new Date().toISOString();
  const appBundlePath = process.platform === 'darwin' ? resolveMacAppBundlePath(appPath) : appPath;
  const developmentHttpOnly = options.developmentEntryPath !== undefined &&
    process.env.NODE_ENV === 'development' && process.env.AGLIT_LOCAL_GUEST === '1' &&
    process.env.AGLIT_API_SDK_USE_XPC === '0' && !isXpcOnly();
  const helperPath = process.platform === 'darwin' && !developmentHttpOnly
    ? options.developmentEntryPath !== undefined
      ? resolveDevelopmentSdkHelper(options.developmentEntryPath)
      : ['app.asar.unpacked', 'app'].map(resources => path.join(
          appBundlePath, 'Contents', 'Resources', resources, 'dist-electron',
          'desktop-app', 'bin', 'sdk-xpc-client'
        )).find(candidate => fs.existsSync(candidate))
    : undefined;
  if (process.platform === 'darwin' && !developmentHttpOnly && !helperPath) {
    throw new Error('Generation SDK helper is missing from the selected app');
  }
  const xpcOnly = isXpcOnly();
  const config: LocalSdkGenerationConfig = {
    ...existing,
    version: 1,
    transport: xpcOnly ? 'xpc' : transport,
    endpoint,
    httpBaseUrl: `http://127.0.0.1:${stableHttpPort}`,
    token,
    helperPath,
    xpcEndpointPath: xpcOnly ? path.join(ipcDir, 'sdk-xpc.endpoint') : undefined,
    xpcServiceName: xpcOnly
      ? process.env.AGLIT_SDK_XPC_SERVICE_NAME?.trim() ||
        `${process.env.ELECTRON_APP_ID?.trim() || 'ai.aglit.desktop'}.sdk.broker`
      : undefined,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  const fields: Array<keyof LocalSdkGenerationConfig> = [
    'version', 'transport', 'endpoint', 'httpBaseUrl', 'token', 'helperPath',
    'xpcEndpointPath', 'xpcServiceName',
  ];
  if (existing && fields.every(field => existing[field] === config[field])) return existing;
  writeJson(configPath, config, () => {
    // Detect concurrent legacy writers; never overwrite a changed credential or discovery snapshot.
    const currentConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
    const currentToken = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8') : null;
    if (currentConfig !== configSnapshot || (tokenSnapshot && currentToken !== tokenSnapshot)) {
      throw new Error('SDK discovery changed before publication');
    }
    options.assertCurrentOwner?.();
  });
  return config;
};

/** Reconcile only after the existing active server proves it still accepts the preserved token. */
export async function reconcileLocalSdkConfigForGeneration(
  generationId: string,
  appPath: string,
  stableHttpPort: number,
  assertCurrentOwner: () => void,
  context: LocalSdkGenerationContext = {}
): Promise<LocalSdkGenerationConfig | null> {
  assertCurrentOwner();
  const ipcDir = resolveIpcDir();
  const configPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH?.trim() || path.join(ipcDir, 'sdk-ipc.json');
  const tokenPath = path.join(ipcDir, 'sdk-token.json');
  const configSnapshot = fs.readFileSync(configPath, 'utf8');
  const tokenSnapshot = fs.readFileSync(tokenPath, 'utf8');
  const config = JSON.parse(configSnapshot) as LocalSdkGenerationConfig;
  const token = JSON.parse(tokenSnapshot).token;
  if (typeof token !== 'string' || !token || config.token !== token) {
    throw new Error('Active SDK credential evidence is unavailable');
  }
  const endpointName = `sdk-${generationId.trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 96)}`;
  const endpoint = process.platform === 'win32'
    ? resolvePipeName(`${ipcDir}-${endpointName}`) : resolveLocalSdkUnixEndpoint(ipcDir, endpointName);
  const accepted = await new Promise<boolean>(resolve => {
    const socket = net.createConnection(endpoint);
    let settled = false;
    let buffer = '';
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 1000);
    timer.unref?.();
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(`${JSON.stringify({ type: 'handshake', token })}\n`));
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 4096) return finish(false);
      const line = buffer.split('\n')[0];
      if (!buffer.includes('\n')) return;
      try {
        const response = JSON.parse(line);
        finish(response.type === 'handshake' && response.ok === true);
      } catch { finish(false); }
    });
  });
  if (!accepted) throw new Error('Active SDK server did not accept the existing credential');
  const assertUnchanged = () => {
    assertCurrentOwner();
    if (fs.readFileSync(tokenPath, 'utf8') !== tokenSnapshot) throw new Error('Active SDK credential changed');
  };
  assertUnchanged();
  if (fs.readFileSync(configPath, 'utf8') !== configSnapshot) throw new Error('SDK discovery changed during owner verification');
  const published = publishLocalSdkConfigForGeneration(generationId, appPath, stableHttpPort, {
    ...context, requireExistingCredentials: true, assertCurrentOwner: assertUnchanged,
  });
  assertUnchanged();
  const after = JSON.parse(fs.readFileSync(configPath, 'utf8')) as LocalSdkGenerationConfig;
  if (!published || after.endpoint !== endpoint || after.token !== token || after.httpBaseUrl !== published.httpBaseUrl || after.helperPath !== published.helperPath) {
    throw new Error('SDK discovery changed after owner publication');
  }
  return published;
}
