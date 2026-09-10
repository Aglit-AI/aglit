import 'reflect-metadata';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type LocalSdkServerModule = typeof import('./local-sdk-server');

const ORIGINAL_ENV = {
  AGLIT_SUPERVISED_GENERATION: process.env.AGLIT_SUPERVISED_GENERATION,
  AGLIT_SDK_IPC_DIR: process.env.AGLIT_SDK_IPC_DIR,
  AGLIT_SDK_IPC_CONFIG_PATH: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
  AGLIT_USER_DATA_PATH: process.env.AGLIT_USER_DATA_PATH,
  AGLIT_SDK_ROTATE_TOKEN_ON_START: process.env.AGLIT_SDK_ROTATE_TOKEN_ON_START,
  AGLIT_DEPLOY_GENERATION_ID: process.env.AGLIT_DEPLOY_GENERATION_ID,
};

const restoreEnv = () => {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

describe('local SDK server config publication', () => {
  let tempDir: string;
  let publishLocalSdkConfigForGeneration: LocalSdkServerModule['publishLocalSdkConfigForGeneration'];
  let startLocalSdkServer: LocalSdkServerModule['startLocalSdkServer'];
  let stopLocalSdkServer: LocalSdkServerModule['stopLocalSdkServer'];

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-ipc-test-'));
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    process.env.AGLIT_USER_DATA_PATH = path.join(tempDir, 'user-data');
    process.env.AGLIT_SDK_IPC_DIR = path.join(tempDir, 'ipc');
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(tempDir, 'ipc', 'sdk-ipc.json');
    process.env.AGLIT_SDK_ROTATE_TOKEN_ON_START = '0';

    jest.resetModules();
    ({
      publishLocalSdkConfigForGeneration,
      startLocalSdkServer,
      stopLocalSdkServer,
    } = await import('./local-sdk-server'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnv();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('does not publish candidate supervised generation sockets on startup', () => {
    const ipcDir = process.env.AGLIT_SDK_IPC_DIR!;
    const configPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH!;
    fs.mkdirSync(ipcDir, { recursive: true });
    fs.writeFileSync(path.join(ipcDir, 'sdk-token.json'), JSON.stringify({ token: 'token-1' }));
    const existing = {
      version: 1,
      transport: 'unix',
      endpoint: path.join(ipcDir, 'sdk-active.sock'),
      token: 'token-1',
      helperPath: '/active/sdk-xpc-client',
      createdAt: '2026-07-08T00:00:00.000Z',
      updatedAt: '2026-07-08T00:00:00.000Z',
    };
    fs.writeFileSync(configPath, JSON.stringify(existing, null, 2));

    process.env.AGLIT_SUPERVISED_GENERATION = '1';
    process.env.AGLIT_SDK_ROTATE_TOKEN_ON_START = '1';
    process.env.AGLIT_DEPLOY_GENERATION_ID = 'candidate-gen';
    const handle = startLocalSdkServer();
    try {
      const published = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const persistedToken = JSON.parse(
        fs.readFileSync(path.join(ipcDir, 'sdk-token.json'), 'utf8')
      );
      expect(published.endpoint).toBe(existing.endpoint);
      expect(published.token).toBe('token-1');
      expect(persistedToken.token).toBe('token-1');
      expect(handle?.config.token).toBe('token-1');
      expect(handle?.config.endpoint).toBe(path.join(ipcDir, 'sdk-candidate-gen.sock'));
    } finally {
      stopLocalSdkServer(handle?.server ?? null);
    }
  });

  it('publishes the promoted generation SDK endpoint explicitly', () => {
    const ipcDir = process.env.AGLIT_SDK_IPC_DIR!;
    const configPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH!;
    fs.mkdirSync(ipcDir, { recursive: true });
    fs.writeFileSync(path.join(ipcDir, 'sdk-token.json'), JSON.stringify({ token: 'token-1' }));

    const appPath = '/Applications/.aglit-deploys/generations/deploy-1/Aglit AI.app';
    const published = publishLocalSdkConfigForGeneration('deploy-1', appPath, 55217);

    expect(published?.endpoint).toBe(path.join(ipcDir, 'sdk-deploy-1.sock'));
    const disk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(disk.endpoint).toBe(path.join(ipcDir, 'sdk-deploy-1.sock'));
    expect(disk.httpBaseUrl).toBe('http://127.0.0.1:55217');
    expect(disk.token).toBe('token-1');
    if (process.platform === 'darwin') {
      expect(disk.helperPath).toBe(
        path.join(
          appPath,
          'Contents',
          'Resources',
          'app',
          'dist-electron',
          'desktop-app',
          'bin',
          'sdk-xpc-client'
        )
      );
    }
  });

  it('republishes the persisted token when the client config token is stale', () => {
    const ipcDir = process.env.AGLIT_SDK_IPC_DIR!;
    const configPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH!;
    fs.mkdirSync(ipcDir, { recursive: true });
    fs.writeFileSync(path.join(ipcDir, 'sdk-token.json'), JSON.stringify({ token: 'active-token' }));
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        transport: 'unix',
        endpoint: path.join(ipcDir, 'sdk-retired.sock'),
        token: 'retired-token',
        createdAt: '2026-07-08T00:00:00.000Z',
        updatedAt: '2026-07-08T00:00:00.000Z',
      })
    );

    const handle = startLocalSdkServer();
    try {
      const published = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(published.token).toBe('active-token');
      expect(handle?.config.token).toBe('active-token');
    } finally {
      stopLocalSdkServer(handle?.server ?? null);
    }
  });

  it('keeps test publication scoped to the explicit sdk-ipc path instead of a production-like user-data root', () => {
    const ipcDir = process.env.AGLIT_SDK_IPC_DIR!;
    const configPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH!;
    const prodLikeConfigPath = path.join(process.env.AGLIT_USER_DATA_PATH!, 'ipc', 'sdk-ipc.json');
    fs.mkdirSync(ipcDir, { recursive: true });
    fs.writeFileSync(path.join(ipcDir, 'sdk-token.json'), JSON.stringify({ token: 'token-1' }));

    publishLocalSdkConfigForGeneration('deploy-safe', '/Applications/Aglit AI.app', 49117);

    expect(fs.existsSync(configPath)).toBe(true);
    expect(fs.existsSync(prodLikeConfigPath)).toBe(false);
  });
});
