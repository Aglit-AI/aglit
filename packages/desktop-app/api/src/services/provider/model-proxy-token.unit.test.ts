/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveAglitPublicModelProxyAccessToken } from './model-proxy-token';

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
      process.env.AGLIT_IS_PACKAGED = '1';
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
      process.env.AGLIT_IS_PACKAGED = '1';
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
