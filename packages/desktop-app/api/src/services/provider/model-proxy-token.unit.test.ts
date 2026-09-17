/// <reference types="jest" />
/** @jest-environment node */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveAglitPublicModelProxyAccessToken } from './model-proxy-token';
import { UserOAuthRouter } from '../../routers/user-oauth-router';

jest.mock('../../routers/user-oauth-router', () => ({
  UserOAuthRouter: {
    getAccessTokenAndRefreshIfExpired: jest.fn().mockResolvedValue(null),
  },
}));

const createStorageManager = (): FileStorageManager =>
  ({ get: jest.fn().mockResolvedValue(null) }) as unknown as FileStorageManager;

describe('resolveAglitPublicModelProxyAccessToken credential boundaries', () => {
  const originalEnv = { ...process.env };
  const refresh = UserOAuthRouter.getAccessTokenAndRefreshIfExpired as jest.Mock;

  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device';
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
    refresh.mockResolvedValue(null);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  it('uses refreshed desktop OAuth on an automatic managed wake', async () => {
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = 'device-key'.repeat(8);
    refresh.mockResolvedValue('refreshed-oauth');
    const storage = createStorageManager();
    const resolution = await resolveAglitPublicModelProxyAccessToken(storage);
    expect(resolution).toMatchObject({ token: 'refreshed-oauth', source: 'desktop-oauth' });
    expect(refresh).toHaveBeenCalledWith(storage);
  });

  it('preserves request precedence even when desktop fallback is disabled', async () => {
    process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = 'env-token';
    const resolution = await resolveAglitPublicModelProxyAccessToken(
      createStorageManager(),
      'Bearer request-token',
      { allowDesktopTokenFallback: false }
    );
    expect(resolution).toMatchObject({ token: 'request-token', source: 'request-scoped' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('preserves explicit bearer env precedence over desktop OAuth', async () => {
    process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = 'Bearer env-token';
    const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager());
    expect(resolution).toMatchObject({ token: 'env-token', source: 'env' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('denies all desktop fallback when request-scoped authorization forbids it', async () => {
    process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = 'env-token';
    const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager(), null, {
      allowDesktopTokenFallback: false,
    });
    expect(resolution.token).toBeNull();
    expect(resolution.diagnostics.unavailableReasons).toContain('desktop_token_fallback_disabled');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('never reads a managed device key file as a worker signing secret', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'device-model-credential-'));
    const secretPath = path.join(directory, 'secret.env');
    fs.writeFileSync(
      secretPath,
      `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY=${'device'.repeat(16)}\n`,
      { mode: 0o600 }
    );
    process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE = secretPath;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    const readSpy = jest.spyOn(jest.requireActual('node:fs'), 'readFileSync');
    const openSpy = jest.spyOn(jest.requireActual('node:fs'), 'openSync');
    try {
      const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager());
      expect(resolution).toMatchObject({ token: null, source: null });
      expect(resolution.diagnostics.unavailableReasons).toContain(
        'missing_active_desktop_oauth_session'
      );
      expect(resolution.diagnostics.unavailableReasons).not.toContain(
        'managed_device_identity_is_not_model_proxy_credential'
      );
      expect(readSpy).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      readSpy.mockRestore();
      openSpy.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['production', '1', 'device'],
    ['development', '1', 'device'],
    ['development', '1', ''],
    ['development', '', 'device'],
    ['production', '', ''],
  ])(
    'rejects env identity signing in %s with managed=%s and device=%s',
    async (mode, managed, device) => {
      process.env.NODE_ENV = mode;
      process.env.AGLIT_MANAGED_DEVICE = managed;
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = device;
      process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = 'device-key'.repeat(8);
      const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager());
      expect(resolution).toMatchObject({ token: null, source: null });
      expect(resolution.diagnostics.unavailableReasons).toContain(
        'missing_active_desktop_oauth_session'
      );
    }
  );

  it('fails closed when OAuth refresh throws with an env device key present', async () => {
    refresh.mockRejectedValue(new Error('refresh unavailable'));
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = 'device-key'.repeat(8);
    const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager());
    expect(resolution).toMatchObject({ token: null, source: null });
    expect(resolution.diagnostics.unavailableReasons).toContain('desktop_oauth_token_unavailable');
  });

  it('retains genuine unmanaged local-dev worker signing with the configured identity', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.AGLIT_MANAGED_DEVICE;
    delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    const workerSecret = 'local-worker-secret'.repeat(4);
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = workerSecret;
    process.env.AGLIT_DEV_MODEL_PROXY_EMAIL = 'Dev@aglit.ai';
    const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager());
    expect(resolution.source).toBe('local-dev-worker-identity');
    const [prefix, payload, signature] = resolution.token!.split('.');
    expect(prefix).toBe('aglit_model_proxy_v1');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({
      scope: 'model-proxy',
      email: 'dev@aglit.ai',
    });
    expect(signature).toBe(
      crypto.createHmac('sha256', workerSecret).update(payload).digest('base64url')
    );
  });
});
