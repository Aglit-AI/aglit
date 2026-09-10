import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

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

const writeJson = (filePath: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    // Readers must see the complete previous or next config during a handoff.
    fs.renameSync(temporaryPath, filePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
};

const isXpcOnly = (): boolean =>
  process.platform === 'darwin' && process.env.AGLIT_SDK_XPC_ONLY?.trim() === '1';

export const publishLocalSdkConfigForGeneration = (
  generationId: string,
  appPath: string,
  stableHttpPort: number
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
  const existing = readJson<LocalSdkGenerationConfig>(configPath);
  const existingToken = readJson<{ token?: string }>(tokenPath)?.token?.trim();
  const token = existingToken || existing?.token?.trim() || crypto.randomBytes(32).toString('hex');
  if (!existingToken) writeJson(tokenPath, { token });

  const endpointName = `sdk-${normalizedGenerationId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .slice(0, 96)}`;
  const transport: 'pipe' | 'unix' = process.platform === 'win32' ? 'pipe' : 'unix';
  const endpoint =
    transport === 'pipe'
      ? resolvePipeName(`${ipcDir}-${endpointName}`)
      : path.join(ipcDir, `${endpointName}.sock`);
  const now = new Date().toISOString();
  const helperPath =
    process.platform === 'darwin'
      ? path.join(
          appPath,
          'Contents',
          'Resources',
          'app',
          'dist-electron',
          'desktop-app',
          'bin',
          'sdk-xpc-client'
        )
      : undefined;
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
  writeJson(configPath, config);
  return config;
};
