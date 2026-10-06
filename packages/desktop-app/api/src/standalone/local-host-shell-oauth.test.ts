/** @jest-environment node */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createFreshHostShellProfile,
  createFreshPhysicalHostShellProfile,
  resolveIsolatedLoginRedirect,
  resolveIsolatedLoginGateway,
  startIsolatedHostOwnerSignIn,
} from './local-host-shell-oauth';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

let mockPort = 55217;
const mockExchange = jest.fn();
jest.mock('@aglit-ai/types', () => ({
  getLocalDesktopRuntimeOrigin: () => 'http://127.0.0.1:' + mockPort,
  getAllowedLocalPublicApiOrigins: () => ['http://127.0.0.1:8787'],
  getLocalAppPublicOrigin: () => 'https://console.aglit.app',
}));
jest.mock('./local-host-shell', () => ({ assertIsolatedHostProfile: jest.fn() }));
jest.mock('../services/user/local-host-hardware', () => ({
  readNativePhysicalHost: jest.fn().mockResolvedValue({ platform: 'darwin' }),
}));
jest.mock('../utils/public-api-client', () => ({
  createDesktopPublicApiClient: () => ({ request: mockExchange }),
}));

describe('fresh isolated host sign-in coordinator', () => {
  const keys = [
    'NODE_ENV',
    'AGLIT_PUBLIC_API_URL',
    'AGLIT_USER_DATA_PATH',
    'AGLIT_API_SDK_IPC_CONFIG_PATH',
    'GOOGLE_LOGIN_CLIENT_ID',
    'AGLIT_REMOTE_ACCESS_ENABLED',
    'AGLIT_REMOTE_TUNNELS_ENABLED',
    'AGLIT_MANAGED_DEVICE',
    'AGLIT_MANAGED_RUNTIME',
    'AGLIT_LOCAL_GUEST',
    'AGLIT_MANAGED_DEVICE_ID',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_DEPLOY_GENERATION_ID',
    'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
  ];
  let saved: Record<string, string | undefined>;
  let active: Awaited<ReturnType<typeof startIsolatedHostOwnerSignIn>> | undefined;
  let root: string | undefined;
  let storage: any;
  const options = () => ({
    runtimeHome: '/not-used-by-mocked-profile-check',
    rendererDirectory: '/unused',
    storageManager: storage,
  });
  beforeEach(async () => {
    saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    keys.forEach(k => delete process.env[k]);
    process.env.NODE_ENV = 'development';
    process.env.AGLIT_PUBLIC_API_URL = 'http://127.0.0.1:8787';
    process.env.AGLIT_REMOTE_ACCESS_ENABLED = '0';
    process.env.AGLIT_REMOTE_TUNNELS_ENABLED = '0';
    process.env.GOOGLE_LOGIN_CLIENT_ID = 'test.apps.googleusercontent.com';
    const probe = http.createServer();
    probe.listen(0, '127.0.0.1');
    await new Promise<void>(r => probe.once('listening', r));
    mockPort = (probe.address() as AddressInfo).port;
    await new Promise<void>(r => probe.close(() => r()));
    storage = {
      get: jest.fn().mockResolvedValue(null),
      put: jest.fn().mockResolvedValue(undefined),
    };
    mockExchange.mockReset().mockResolvedValue({
      ok: true,
      json: async () => ({
        user: { id: 'google_verified', userId: 'verified-user', email: 'owner@example.test' },
        accessToken: 'test-only-token',
        expiresIn: 60,
        scopes: ['openid', 'email', 'profile'],
      }),
    });
  });
  it('denies native guest provenance before allocating a profile or SDK credential', async () => {
    const createProfile = jest.spyOn(fs, 'mkdtempSync');
    jest
      .mocked(readNativePhysicalHost)
      .mockRejectedValueOnce(new Error('Native runtime is not a recognized physical Mac'));
    await expect(createFreshPhysicalHostShellProfile()).rejects.toThrow('physical Mac');
    expect(createProfile).not.toHaveBeenCalled();
    expect(process.env.AGLIT_USER_DATA_PATH).toBeUndefined();
    expect(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH).toBeUndefined();
    expect(storage.get).not.toHaveBeenCalled();
    expect(mockExchange).not.toHaveBeenCalled();
  });
  it('allocates a private fresh profile only after the native physical probe succeeds', async () => {
    const createProfile = jest.spyOn(fs, 'mkdtempSync');
    jest.mocked(readNativePhysicalHost).mockImplementationOnce(async () => {
      expect(createProfile).not.toHaveBeenCalled();
      expect(process.env.AGLIT_USER_DATA_PATH).toBeUndefined();
      return {
        platform: 'darwin',
        hardwareModel: 'Macmini9,1',
        hardwareDisplayName: 'Macmini9,1',
        provenance: 'native-physical-host',
      };
    });
    root = await createFreshPhysicalHostShellProfile();
    expect(process.env.AGLIT_USER_DATA_PATH).toBe(root);
    expect(fs.statSync(root).mode & 0o077).toBe(0);
    expect(fs.statSync(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH!).mode & 0o077).toBe(0);
    expect(storage.get).not.toHaveBeenCalled();
    expect(mockExchange).not.toHaveBeenCalled();
  });
  it('rechecks inherited authority after the native probe before creating storage', async () => {
    const createProfile = jest.spyOn(fs, 'mkdtempSync');
    jest.mocked(readNativePhysicalHost).mockImplementationOnce(async () => {
      process.env.AGLIT_MANAGED_RUNTIME = 'true';
      return {
        platform: 'darwin',
        hardwareModel: 'Macmini9,1',
        hardwareDisplayName: 'Macmini9,1',
        provenance: 'native-physical-host',
      };
    });
    await expect(createFreshPhysicalHostShellProfile()).rejects.toThrow('unmanaged');
    expect(createProfile).not.toHaveBeenCalled();
    expect(process.env.AGLIT_USER_DATA_PATH).toBeUndefined();
    expect(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH).toBeUndefined();
  });
  afterEach(async () => {
    await active?.dispose();
    active = undefined;
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
    jest.restoreAllMocks();
    keys.forEach(k => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });
  const callback = (suffix = '', state?: string, headers: Record<string, string> = {}) => {
    const expected = new URL(active!.authUrl).searchParams.get('state')!;
    const url = active!.redirectUri + '?code=test-code&state=' + (state ?? expected) + suffix;
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.get(url, { headers, agent: false }, res => {
        let body = '';
        res.on('data', c => {
          body += c;
        });
        res.on('end', () => resolve({ status: res.statusCode!, body }));
      });
      req.on('error', reject);
    });
  };
  it('creates private independent credentials and refuses inherited or managed identity', () => {
    process.env.AGLIT_USER_DATA_PATH = '/installed/profile';
    expect(() => createFreshHostShellProfile()).toThrow('Inherited');
    delete process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    expect(() => createFreshHostShellProfile()).toThrow('unmanaged');
    delete process.env.AGLIT_MANAGED_DEVICE;
    for (const key of ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST']) {
      process.env[key] = '0';
    }
    root = createFreshHostShellProfile();
    expect(fs.statSync(root).mode & 0o077).toBe(0);
    expect(fs.statSync(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH!).mode & 0o077).toBe(0);
    expect(
      JSON.parse(fs.readFileSync(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH!, 'utf8')).token.length
    ).toBe(43);
  });
  it('blocks managed ports and pre-existing owner storage before listening', async () => {
    process.env.AGLIT_PUBLIC_API_URL = 'https://console.aglit.ai';
    expect(() => resolveIsolatedLoginGateway()).toThrow('non-production');
    delete process.env.AGLIT_PUBLIC_API_URL;
    expect(() => resolveIsolatedLoginGateway()).toThrow('Explicit development');
    mockPort = 49117;
    expect(() => resolveIsolatedLoginRedirect()).toThrow('non-supervisor');
    mockPort = 55217;
    storage.get.mockResolvedValue({ userSessions: { installed: {} } });
    await expect(startIsolatedHostOwnerSignIn(options())).rejects.toThrow('Fresh empty');
    expect(mockExchange).not.toHaveBeenCalled();
  });
  it('denies nonzero inherited managed flags before profile or sign-in side effects', async () => {
    const createProfile = jest.spyOn(fs, 'mkdtempSync').mockImplementation(() => {
      throw new Error('Profile creation reached');
    });
    for (const key of ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST']) {
      for (const value of ['1', 'true', 'yes', '2', 'false', '00']) {
        process.env[key] = value;
        expect(() => createFreshHostShellProfile()).toThrow('unmanaged');
        await expect(startIsolatedHostOwnerSignIn(options())).rejects.toThrow('unmanaged');
        expect(createProfile).not.toHaveBeenCalled();
        expect(storage.get).not.toHaveBeenCalled();
        expect(storage.put).not.toHaveBeenCalled();
        expect(mockExchange).not.toHaveBeenCalled();
        expect(process.env.AGLIT_USER_DATA_PATH).toBeUndefined();
        expect(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH).toBeUndefined();
        delete process.env[key];
      }
    }
  });
  it('rejects unknown, duplicate, wrong-host and wrong-state input before exchange', async () => {
    active = await startIsolatedHostOwnerSignIn(options());
    expect((await callback('&owner=other')).status).toBe(400);
    expect((await callback('&code=duplicate')).status).toBe(400);
    expect((await callback('', undefined, { Host: 'other.example.test' })).status).toBe(400);
    expect((await callback('', 'incorrect')).status).toBe(401);
    expect(mockExchange).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
  });
  it('exchanges through configured Aglit client, stores verified owner once, and omits credentials from callback', async () => {
    active = await startIsolatedHostOwnerSignIn(options());
    const response = await callback();
    await active.completion;
    expect(response.status).toBe(200);
    expect(response.body).not.toContain('owner@example.test');
    expect(response.body).not.toContain('test-only-token');
    expect(mockExchange).toHaveBeenCalledWith(
      '/users/create-with-oauth',
      expect.objectContaining({
        provider: 'google',
        authorizationCode: 'test-code',
        redirectUri: active.redirectUri,
        oauthCredentialSource: 'login_explicit',
      }),
      expect.any(Object)
    );
    const savedOwner = Object.values(storage.put.mock.calls[0][2].userSessions)[0] as any;
    expect(savedOwner.user.email).toBe('owner@example.test');
    expect(savedOwner.tokens.refreshToken).toBeUndefined();
    expect((await callback()).status).toBe(401);
    expect(storage.put).toHaveBeenCalledTimes(1);
  });
  it('consumes failed exchange and expired state without writing an owner', async () => {
    active = await startIsolatedHostOwnerSignIn(options());
    mockExchange.mockResolvedValue({ ok: false });
    expect((await callback()).status).toBe(502);
    await expect(active.completion).rejects.toThrow('exchange unavailable');
    expect((await callback()).status).toBe(401);
    expect(storage.put).not.toHaveBeenCalled();
    await active.dispose();
    active = await startIsolatedHostOwnerSignIn(options());
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60 * 1000);
    expect((await callback()).status).toBe(401);
    expect(storage.put).not.toHaveBeenCalled();
  });
  it('refuses occupied callback port and preserves its owner service', async () => {
    const owner = http.createServer((_req, res) => res.end('existing-owner'));
    owner.listen(mockPort, '127.0.0.1');
    await new Promise<void>(r => owner.once('listening', r));
    try {
      await expect(startIsolatedHostOwnerSignIn(options())).rejects.toMatchObject({
        code: 'EADDRINUSE',
      });
      expect(owner.listening).toBe(true);
    } finally {
      await new Promise<void>(r => owner.close(() => r()));
    }
  });
});
