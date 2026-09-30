import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { OAuthStorageHelper } from '../services/core/oauth-storage-schema';
import {
  createLocalModelAccountsRouter,
  LocalProviderLoginOwnershipError,
  type LocalModelAccountsRouterDependencies,
} from './local-model-accounts-router';

jest.mock('../services/sdk/local-sdk-authorization', () => ({
  hasValidLocalSdkHttpAuthorization: (headers: Record<string, unknown>) =>
    headers['x-aglit-sdk-authorization'] === 'local-test-key',
  markAuthenticatedLocalSdkRequest: jest.fn(),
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
jest.mock('./remote-access-public-auth', () => ({
  PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER: 'x-aglit-remote-auth-user-email',
}));

const loginSessionId = '11111111-2222-4333-8444-555555555555';

describe('local model account enrollment', () => {
  let server: Server;
  let baseUrl: string;
  let dependencies: LocalModelAccountsRouterDependencies;
  let vaultList: jest.Mock;
  let vaultEnroll: jest.Mock;
  let consumeLogin: jest.Mock;

  beforeEach(async () => {
    const session = {
      sessionId: 'test-oauth-session',
      user: { id: 'verified-owner', email: 'owner@example.test', provider: 'google' },
      tokens: { accessToken: 'oauth-test-key', expiresAt: new Date(Date.now() + 60_000).toISOString() },
      session: { isActive: true, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    };
    const storage = OAuthStorageHelper.addSession(
      OAuthStorageHelper.createEmptyStorage(),
      session as Parameters<typeof OAuthStorageHelper.addSession>[1]
    );
    vaultList = jest.fn().mockReturnValue([]);
    vaultEnroll = jest.fn().mockReturnValue({
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      provider: 'codex',
      models: ['gpt-6-astra'],
    });
    consumeLogin = jest.fn().mockResolvedValue(Buffer.from('provider-secret'));
    dependencies = {
      storageManager: { get: jest.fn().mockResolvedValue(storage) } as any,
      vault: { list: vaultList, enroll: vaultEnroll },
      logins: { consume: consumeLogin },
    };
    const app = express();
    app.use(express.json());
    app.use('/local-model-accounts', createLocalModelAccountsRouter(dependencies));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/local-model-accounts`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  });

  const request = (url: string, body?: unknown, authorization = 'Bearer oauth-test-key', sdkKey = 'local-test-key') =>
    fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization,
        'x-aglit-sdk-authorization': sdkKey,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('rejects missing local authorization and missing OAuth without touching storage', async () => {
    expect((await request(baseUrl, undefined, 'Bearer oauth-test-key', '')).status).toBe(401);
    expect((await request(baseUrl, undefined, 'Bearer oauth-test-key', 'wrong-local-key')).status).toBe(401);
    expect((await request(baseUrl, undefined, '', 'local-test-key')).status).toBe(401);
    expect(vaultList).not.toHaveBeenCalled();
  });

  it('rejects expired OAuth even with a valid local SDK key', async () => {
    const storage = await dependencies.storageManager.get<any>('oauth', 'sessions');
    storage.userSessions['test-oauth-session'].tokens.expiresAt = new Date(Date.now() - 60_000).toISOString();
    expect((await request(baseUrl)).status).toBe(401);
    expect(vaultList).not.toHaveBeenCalled();
  });

  it('does not convert a signed remote-worker email into an account owner', async () => {
    const response = await fetch(baseUrl, {
      headers: {
        'x-aglit-sdk-authorization': 'local-test-key',
        'x-aglit-remote-auth-user-email': 'owner@example.test',
      },
    });
    expect(response.status).toBe(401);
    expect(vaultList).not.toHaveBeenCalled();
  });

  it('rejects a client owner, email, or unknown account input before login consumption', async () => {
    for (const extra of [{ ownerId: 'another-owner' }, { email: 'owner@example.test' }, { accountId: loginSessionId }]) {
      const response = await request(baseUrl, { provider: 'codex', loginSessionId, ...extra });
      expect(response.status).toBe(400);
    }
    expect(consumeLogin).not.toHaveBeenCalled();
    expect(vaultEnroll).not.toHaveBeenCalled();
  });

  it('passes only the verified owner to a one-time login and encrypted vault', async () => {
    vaultEnroll.mockReturnValueOnce({
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      provider: 'codex',
      models: ['gpt-6-astra'],
      credential: 'must-never-leak',
    });
    const response = await request(baseUrl, { provider: 'codex', loginSessionId });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      provider: 'codex',
      models: ['gpt-6-astra'],
    });
    expect(consumeLogin).toHaveBeenCalledWith('verified-owner', 'codex', loginSessionId);
    expect(vaultEnroll).toHaveBeenCalledWith('verified-owner', 'codex', expect.any(Buffer));
    expect(vaultEnroll.mock.calls[0][2].every((value: number) => value === 0)).toBe(true);
    expect((await request(baseUrl, { provider: 'codex', loginSessionId })).status).toBe(403);
    expect(consumeLogin).toHaveBeenCalledTimes(1);
  });

  it('projects listed accounts without vault-only fields', async () => {
    vaultList.mockReturnValueOnce([{
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      provider: 'codex',
      models: ['gpt-6-astra'],
      credential: 'must-never-leak',
    }]);
    const response = await request(baseUrl);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accounts: [{
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      provider: 'codex',
      models: ['gpt-6-astra'],
    }] });
  });

  it('denies cross-owner login and storage failure without exposing a credential', async () => {
    consumeLogin.mockRejectedValueOnce(new LocalProviderLoginOwnershipError());
    expect((await request(baseUrl, { provider: 'codex', loginSessionId })).status).toBe(403);
    expect(vaultEnroll).not.toHaveBeenCalled();
    vaultList.mockImplementationOnce(() => { throw new Error('sealed storage unavailable'); });
    expect((await request(baseUrl)).status).toBe(503);
  });
});