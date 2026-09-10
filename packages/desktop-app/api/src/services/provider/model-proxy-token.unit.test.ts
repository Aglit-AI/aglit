/// <reference types="jest" />
/** @jest-environment node */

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

describe('resolveAglitPublicModelProxyAccessToken managed secret file', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
    (UserOAuthRouter.getAccessTokenAndRefreshIfExpired as jest.Mock).mockResolvedValue(null);
  });

  it('uses refreshed desktop OAuth before a stale managed signing file on an automatic wake', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AGLIT_MANAGED_DEVICE = '1';
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device';
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
    const storage = createStorageManager();
    (UserOAuthRouter.getAccessTokenAndRefreshIfExpired as jest.Mock).mockResolvedValue(
      'refreshed-oauth'
    );
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-model-signer-'));
    process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE = path.join(directory, 'secret.env');
    fs.writeFileSync(
      process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE,
      `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY=${'stale'.repeat(16)}\n`,
      { mode: 0o600 }
    );
    try {
      const resolution = await resolveAglitPublicModelProxyAccessToken(storage);
      expect(resolution).toMatchObject({ token: 'refreshed-oauth', source: 'desktop-oauth' });
      expect(UserOAuthRouter.getAccessTokenAndRefreshIfExpired).toHaveBeenCalledWith(storage);
      expect(resolution.diagnostics.managedDeviceSigningSecretSource).toBeNull();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('never refreshes desktop credentials when request-scoped authorization forbids fallback', async () => {
    const resolution = await resolveAglitPublicModelProxyAccessToken(createStorageManager(), null, {
      allowDesktopTokenFallback: false,
    });
    expect(resolution.token).toBeNull();
    expect(UserOAuthRouter.getAccessTokenAndRefreshIfExpired).not.toHaveBeenCalled();
  });

  it('loads a managed device signing secret from a secure managed env file', async () => {
    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-model-proxy-token-'));
    const secretPath = path.join(tempDirectory, 'codex-proxy-secrets.env');
    try {
      fs.writeFileSync(secretPath, `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY=${'x'.repeat(64)}\n`, {
        mode: 0o600,
      });
      process.env.NODE_ENV = 'production';
      process.env.AGLIT_MANAGED_DEVICE = '1';
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = '7ff0961a4b103a28';
      process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE = secretPath;
      delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
      delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
      const storageManager = createStorageManager();

      const resolution = await resolveAglitPublicModelProxyAccessToken(storageManager, null);

      expect(storageManager.get).not.toHaveBeenCalled();
      expect(resolution.source).toBe('managed-device-identity');
      expect(resolution.token).toMatch(/^aglit_model_proxy_v1\./);
      expect(resolution.diagnostics).toMatchObject({
        hasManagedDeviceIdentityToken: true,
        managedDeviceSigningSecretSource: 'managed-secret-file',
        managedDeviceId: '7ff0961a4b103a28',
      });
    } finally {
      fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  it('rejects a managed device signing secret file with group permissions', async () => {
    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-model-proxy-token-'));
    const secretPath = path.join(tempDirectory, 'codex-proxy-secrets.env');
    try {
      fs.writeFileSync(secretPath, `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY=${'x'.repeat(64)}\n`, {
        mode: 0o640,
      });
      fs.chmodSync(secretPath, 0o640);
      process.env.NODE_ENV = 'production';
      process.env.AGLIT_MANAGED_DEVICE = '1';
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = '7ff0961a4b103a28';
      process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE = secretPath;
      delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
      delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;

      const resolution = await resolveAglitPublicModelProxyAccessToken(
        createStorageManager(),
        null
      );

      expect(resolution.source).toBeNull();
      expect(resolution.diagnostics.hasManagedDeviceIdentityToken).toBe(false);
      expect(resolution.diagnostics.unavailableReasons).toContain(
        'managed_secret_file_permissions_invalid'
      );
    } finally {
      fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
  });
});
