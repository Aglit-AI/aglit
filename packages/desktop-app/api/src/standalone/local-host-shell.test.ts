import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OAuthStorageHelper } from '../services/core/oauth-storage-schema';
import { assertIsolatedHostProfile, createIsolatedLocalHostShell } from './local-host-shell';
import { LocalHostShellTargetReceiver } from './local-host-shell-target';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

jest.mock('../services/sdk/local-sdk-authorization', () => ({
  hasValidLocalSdkHttpAuthorization: (headers: Record<string, string>) =>
    headers['x-aglit-sdk-authorization'] === 'shell-test-sdk',
  markAuthenticatedLocalSdkRequest: jest.fn(),
  resolveLocalSdkConfigPath: () => process.env.AGLIT_API_SDK_IPC_CONFIG_PATH,
}));
jest.mock('../services/user/local-host-hardware', () => ({
  readNativePhysicalHost: jest.fn().mockResolvedValue({
    platform: 'darwin',
    hardwareModel: 'MacBookPro18,3',
    hardwareDisplayName: 'MacBookPro18,3',
    provenance: 'native-physical-host',
  }),
}));
jest.mock('../utils/public-api-client', () => ({
  createDesktopPublicApiClient: jest.fn(),
  normalizePublicApiRefreshProvider: jest.fn(),
}));
jest.mock('../utils/remote-worker-identity', () => ({
  verifyRemoteWorkerEmailIdentity: jest.fn().mockReturnValue({
    ok: true,
    claims: { email: 'owner@example.test' },
  }),
}));

describe('isolated local host shell with actual OAuth middleware', () => {
  let root: string;
  let server: Server;
  let origin: string;
  let storage: any;
  let options: any;
  let createTarget: jest.Mock;
  const envKeys = [
    'NODE_ENV',
    'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    'AGLIT_USER_DATA_PATH',
    'AGLIT_API_SDK_IPC_CONFIG_PATH',
    'AGLIT_REMOTE_ACCESS_ENABLED',
    'AGLIT_REMOTE_TUNNELS_ENABLED',
    'AGLIT_MANAGED_DEVICE',
    'AGLIT_MANAGED_RUNTIME',
    'AGLIT_LOCAL_GUEST',
    'AGLIT_MANAGED_DEVICE_ID',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_DEPLOY_GENERATION_ID',
  ];
  let saved: Record<string, string | undefined>;
  beforeEach(async () => {
    saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    envKeys.forEach(k => delete process.env[k]);
    process.env.NODE_ENV = 'development';
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-local-host-shell-'));
    fs.chmodSync(root, 0o700);
    process.env.AGLIT_USER_DATA_PATH = root;
    process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = path.join(root, 'sdk.json');
    fs.writeFileSync(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH, '{}', { mode: 0o600 });
    process.env.AGLIT_REMOTE_ACCESS_ENABLED = '0';
    process.env.AGLIT_REMOTE_TUNNELS_ENABLED = '0';
    const renderer = path.join(root, 'renderer');
    fs.mkdirSync(renderer);
    fs.writeFileSync(path.join(renderer, 'index.html'), '<html>test shipped file</html>');
    storage = OAuthStorageHelper.addSession(OAuthStorageHelper.createEmptyStorage(), {
      sessionId: 'isolated-owner',
      user: { id: 'owner', email: 'owner@example.test', provider: 'google' },
      tokens: {
        accessToken: 'shell-test-oauth',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
      session: { isActive: true, expiresAt: new Date(Date.now() + 60000).toISOString() },
    } as any);
    createTarget = jest.fn().mockResolvedValue({
      capture: async () => 'native-png',
      click: jest.fn().mockResolvedValue(undefined),
      dispose: async () => undefined,
    });
    options = {
      targetReceiver: new LocalHostShellTargetReceiver(createTarget),
      runtimeHome: root,
      rendererDirectory: renderer,
      storageManager: {
        userDataPath: root,
        get: jest.fn().mockImplementation(async () => storage),
      },
    };
    const app = await createIsolatedLocalHostShell(options);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>(r => server.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
    envKeys.forEach(k => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });
  const request = (
    route: string,
    headers: Record<string, string> = {
      'x-aglit-sdk-authorization': 'shell-test-sdk',
      authorization: 'Bearer shell-test-oauth',
    },
    method = 'GET',
    input?: unknown
  ) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        origin + route,
        {
          method,
          headers: {
            ...headers,
            ...(input === undefined ? {} : { 'content-type': 'application/json' }),
          },
        },
        res => {
          let body = '';
          res.on('data', c => {
            body += c;
          });
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        }
      );
      req.on('error', reject);
      req.end(input === undefined ? undefined : JSON.stringify(input));
    });
  it('keeps health metadata-free and protects both setup HTML and metadata', async () => {
    expect(JSON.parse((await request('/health', {})).body)).toEqual({ status: 'ok' });
    for (const route of ['/setup/local-employee', '/local-host-shell/metadata']) {
      expect((await request(route, {})).status).toBe(401);
      expect((await request(route, { 'x-aglit-sdk-authorization': 'shell-test-sdk' })).status).toBe(
        401
      );
    }
  });
  it('returns only authenticated owner/native hardware and held capabilities', async () => {
    const response = await request('/local-host-shell/metadata');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      surface: 'isolated-local-host',
      host: {
        platform: 'darwin',
        hardwareModel: 'MacBookPro18,3',
        hardwareDisplayName: 'MacBookPro18,3',
        provenance: 'native-physical-host',
      },
      owner: { id: 'owner', email: 'owner@example.test' },
      capabilities: {
        configuration: false,
        onDevice: false,
        guestActivation: false,
        inference: false,
        publishing: false,
      },
    });
    expect((await request('/setup/local-employee')).status).toBe(200);
  });
  it('authenticates the receiver before parsing or creating a native target', async () => {
    const route = '/local-host-shell/target';
    expect((await request(route, {}, 'POST', { action: 'open' })).status).toBe(401);
    expect(
      (
        await request(route, { 'x-aglit-sdk-authorization': 'shell-test-sdk' }, 'POST', {
          action: 'open',
        })
      ).status
    ).toBe(401);
    expect(createTarget).not.toHaveBeenCalled();
    expect(
      (await request(route, undefined, 'POST', { action: 'open', command: 'arbitrary' })).status
    ).toBe(400);
    expect(createTarget).not.toHaveBeenCalled();
    expect((await request(route, undefined, 'POST', 'malformed-target')).status).toBe(400);
    const binding = options.targetReceiver;
    options.targetReceiver = undefined;
    expect((await request(route, undefined, 'POST', { action: 'open' })).status).toBe(503);
    expect(createTarget).not.toHaveBeenCalled();
    options.targetReceiver = binding;
    const opened = await request(route, undefined, 'POST', { action: 'open' });
    expect(opened.status).toBe(200);
    expect(createTarget).toHaveBeenCalledTimes(1);
    const click = { action: 'click', target_id: JSON.parse(opened.body).target_id, x: 20, y: 30 };
    const native = await createTarget.mock.results[0].value;
    expect((await request(route, {}, 'POST', click)).status).toBe(401);
    expect((await request(route, undefined, 'POST', { ...click, focus: true })).status).toBe(400);
    expect(native.click).not.toHaveBeenCalled();
    const clicked = await request(route, undefined, 'POST', click);
    expect(clicked.status).toBe(200);
    expect(JSON.parse(clicked.body).input_dispatched).toBe(true);
    expect(native.click).toHaveBeenCalledWith(20, 30);
    storage.userSessions['isolated-owner'].session.isActive = false;
    expect((await request(route, undefined, 'POST', click)).status).toBe(401);
    expect(native.click).toHaveBeenCalledTimes(1);
    expect(
      (
        await request(route, undefined, 'POST', {
          action: 'view',
          target_id: JSON.parse(opened.body).target_id,
        })
      ).status
    ).toBe(401);
  });
  it('rejects expired, malformed and signed-worker-only owner authority', async () => {
    const session = storage.userSessions['isolated-owner'];
    for (const expiry of ['invalid-date', new Date(Date.now() - 1000).toISOString()]) {
      session.session.expiresAt = expiry;
      expect((await request('/local-host-shell/metadata')).status).toBe(401);
    }
    expect(
      (
        await request('/local-host-shell/metadata', {
          'x-aglit-sdk-authorization': 'shell-test-sdk',
          'x-aglit-user-email': 'owner@example.test',
        })
      ).status
    ).toBe(401);
  });
  it('rejects unknown input and does not mount activation or fallback routes', async () => {
    expect((await request('/local-host-shell/metadata?owner=other')).status).toBe(400);
    expect((await request('/local-host-shell/metadata', undefined, 'POST')).status).toBe(400);
    for (const route of [
      '/user/settings/local-guest',
      '/local-model-accounts',
      '/agents',
      '/remote-access',
    ]) {
      expect((await request(route)).status).toBe(404);
    }
  });
  it('denies inherited managed authority before probing hardware or reading owner storage', async () => {
    jest.mocked(readNativePhysicalHost).mockClear();
    options.storageManager.get.mockClear();
    for (const key of ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST']) {
      for (const value of ['true', 'false', '00']) {
        process.env[key] = value;
        await expect(createIsolatedLocalHostShell(options)).rejects.toThrow('unmanaged');
      }
      delete process.env[key];
    }
    process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT = '49217';
    await expect(createIsolatedLocalHostShell(options)).rejects.toThrow('unmanaged');
    expect(readNativePhysicalHost).not.toHaveBeenCalled();
    expect(options.storageManager.get).not.toHaveBeenCalled();
    expect(createTarget).not.toHaveBeenCalled();
  });
  it('rechecks the unmanaged boundary before opening or controlling an authenticated target', async () => {
    process.env.AGLIT_MANAGED_RUNTIME = 'true';
    expect(
      (await request('/local-host-shell/target', undefined, 'POST', { action: 'open' })).status
    ).toBe(503);
    expect(createTarget).not.toHaveBeenCalled();
    delete process.env.AGLIT_MANAGED_RUNTIME;
    const opened = await request('/local-host-shell/target', undefined, 'POST', { action: 'open' });
    expect(opened.status).toBe(200);
    const native = await createTarget.mock.results[0].value;
    process.env.AGLIT_REMOTE_TUNNELS_ENABLED = '1';
    expect(
      (
        await request('/local-host-shell/target', undefined, 'POST', {
          action: 'click',
          target_id: JSON.parse(opened.body).target_id,
          x: 20,
          y: 30,
        })
      ).status
    ).toBe(503);
    expect(native.click).not.toHaveBeenCalled();
  });
  it('refuses managed runtime, foreign storage, SDK paths and public profile modes', () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';
    expect(() => assertIsolatedHostProfile(options)).toThrow('unmanaged');
    delete process.env.AGLIT_MANAGED_DEVICE;
    expect(() =>
      assertIsolatedHostProfile({ ...options, storageManager: { userDataPath: '/tmp' } })
    ).toThrow('storage');
    process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = '/tmp/foreign-sdk.json';
    expect(() => assertIsolatedHostProfile(options)).toThrow('SDK credential');
    process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = path.join(root, 'sdk.json');
    fs.chmodSync(root, 0o755);
    expect(() => assertIsolatedHostProfile(options)).toThrow('private canonical');
  });
});
