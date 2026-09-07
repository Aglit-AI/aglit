/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RequestHandler } from 'express';

// Note: requireTwoFactorSession is now provided by the consolidated remoteAccessSecurity
// middleware (see remote-api-access-security-middleware.ts). This test still imports
// the symbol for compatibility during the consolidation.
import { requireTwoFactorSession } from './remote-access-two-factor-middleware';

type RemoteClientSession = { sessionId: string };

const mockRemoteSessionService = {
  validateSessionToken: jest.fn(async () => ({
    session: { sessionId: 's1' } as RemoteClientSession,
  })),
  findActiveSessionForDevice: jest.fn(async () => ({ session: null })),
  findActiveSessionsForDevice: jest.fn(async () => []),
  findSessionBySignature: jest.fn(async () => ({ session: null })),
  sessionHasSigningKey: jest.fn(async () => true),
  verifyRequestSignature: jest.fn(async () => ({ valid: true })),
  verifyUrlSignature: jest.fn(async () => ({ valid: true })),
  getEncryptionContext: jest.fn(async () => ({ key: Buffer.from('k'), algorithm: 'aes-256-gcm' })),
  getServerEncryptionPublicKey: jest.fn(async () => null),
  isEncryptedEnvelope: jest.fn(() => false),
  decryptPayloadWithKey: jest.fn((_key: Buffer, payload: any) => payload),
  encryptPayloadWithKey: jest.fn((_key: string, payload: any) => payload),
};

const mockSystemSettingsService = {
  isAnywhereAccessTwoFactorRequired: jest.fn(async () => true),
};

jest.mock('../services/system-settings-service', () => ({
  SystemSettingsService: class SystemSettingsService {},
}));

jest.mock('../services/remote/remote-session-service', () => ({
  RemoteSessionService: class RemoteSessionService {},
  REMOTE_SESSION_COOKIE: 'aglit_remote_session',
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'SystemSettingsService' || token === 'SystemSettingsService') {
        return mockSystemSettingsService;
      }
      if (token?.name === 'RemoteSessionService' || token === 'RemoteSessionService') {
        return mockRemoteSessionService;
      }
      // Other services used by router setup are irrelevant for this middleware test.
      return {};
    }),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
  delay: (factory: any) => factory,
}));

// Avoid cookie side-effects in tests.
jest.mock('./remote-access-assets-server', () => ({
  RemoteAccessAssetsServer: { setRemoteSessionCookie: jest.fn() },
}));

jest.mock('../utils/remote-worker-identity', () => ({
  verifyRemoteWorkerIdentity: jest.fn(() => ({
    ok: false,
    code: 'REMOTE_WORKER_IDENTITY_MISSING',
    message: 'Missing signed worker identity headers',
  })),
  verifyRemoteWorkerEmailIdentity: jest.fn(() => ({
    ok: false,
    code: 'REMOTE_WORKER_IDENTITY_MISSING',
    message: 'Missing signed worker email identity headers',
  })),
}));

const { verifyRemoteWorkerEmailIdentity, verifyRemoteWorkerIdentity } = jest.requireMock(
  '../utils/remote-worker-identity'
) as {
  verifyRemoteWorkerEmailIdentity: jest.Mock;
  verifyRemoteWorkerIdentity: jest.Mock;
};

const invoke = async (handler: RequestHandler, req: any) => {
  const res: any = {
    statusCode: 200,
    headers: new Map<string, string>(),
    setHeader: jest.fn((k: string, v: string) => res.headers.set(k, v)),
    getHeader: jest.fn((k: string) => res.headers.get(k)),
    removeHeader: jest.fn((k: string) => res.headers.delete(k)),
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((payload: any) => {
      res.body = payload;
      return res;
    }),
  };
  const next = jest.fn();
  await (handler as any)(req, res, next);
  return { res, next };
};

describe('requireTwoFactorSession (security)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyRemoteWorkerIdentity.mockReturnValue({ ok: false });
    verifyRemoteWorkerEmailIdentity.mockReturnValue({ ok: false });
    mockSystemSettingsService.isAnywhereAccessTwoFactorRequired.mockResolvedValue(true);
    mockRemoteSessionService.validateSessionToken.mockResolvedValue({
      session: { sessionId: 's1' },
    });
    mockRemoteSessionService.sessionHasSigningKey.mockResolvedValue(true);
    mockRemoteSessionService.verifyRequestSignature.mockResolvedValue({ valid: true });
    mockRemoteSessionService.isEncryptedEnvelope.mockReturnValue(false);
    mockRemoteSessionService.decryptPayloadWithKey.mockImplementation(
      (_key: Buffer, payload: any) => payload
    );
    mockRemoteSessionService.getServerEncryptionPublicKey.mockResolvedValue(null);
    mockRemoteSessionService.findActiveSessionsForDevice.mockResolvedValue([]);
  });

  it('bypasses when remoteUser email is missing', async () => {
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'GET',
      path: '/chats/active',
      originalUrl: '/chats/active',
      remoteUser: null,
      get: () => undefined,
      headers: {},
    });

    expect(next).toHaveBeenCalled();
    expect(res.body).toBeUndefined();
  });

  it('rejects when signing key is missing', async () => {
    mockRemoteSessionService.sessionHasSigningKey.mockResolvedValue(false);
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/chats/active',
      originalUrl: '/chats/active',
      remoteUser: { email: 'user@example.com' },
      body: {},
      get: (name: string) =>
        name.toLowerCase() === 'x-aglit-remote-session' ? 'remote' : undefined,
      query: {},
      headers: { 'x-aglit-remote-session': 'remote' },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body?.reason).toBe('signing_key_missing');
  });

  it('rejects when request signature is missing', async () => {
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/chats/active',
      originalUrl: '/chats/active',
      remoteUser: { email: 'user@example.com' },
      body: {},
      get: (name: string) =>
        name.toLowerCase() === 'x-aglit-remote-session' ? 'remote' : undefined,
      query: {},
      headers: { 'x-aglit-remote-session': 'remote' },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body?.reason).toBe('signature_required');
  });

  it('requires E2E encrypted payloads for non-safe methods', async () => {
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/chats/stream',
      originalUrl: '/chats/stream',
      remoteUser: { email: 'user@example.com' },
      body: { not: 'encrypted' },
      get: (name: string) => {
        const key = name.toLowerCase();
        if (key === 'x-aglit-remote-session') return 'remote';
        if (key === 'x-aglit-request-nonce') return 'nonce';
        if (key === 'x-aglit-request-signature') return 'sig';
        return undefined;
      },
      query: {},
      headers: {
        'x-aglit-remote-session': 'remote',
        'x-aglit-request-nonce': 'nonce',
        'x-aglit-request-signature': 'sig',
      },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body?.reason).toBe('encryption_required');
  });

  it('returns plaintext repair metadata when encrypted payload decrypt fails', async () => {
    const encryptedBody = {
      _aglitEncrypted: true,
      nonce: 'nonce',
      ciphertext: 'ciphertext',
      tag: 'tag',
    };
    mockRemoteSessionService.isEncryptedEnvelope.mockImplementation(
      ((payload: unknown) => payload === encryptedBody) as any
    );
    mockRemoteSessionService.decryptPayloadWithKey.mockImplementation(() => {
      throw new Error('aes/gcm: invalid ghash tag');
    });
    mockRemoteSessionService.getServerEncryptionPublicKey.mockResolvedValue('server-public-key' as any);

    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/chats/stream',
      originalUrl: '/chats/stream',
      remoteUser: { email: 'user@example.com' },
      body: encryptedBody,
      get: (name: string) => {
        const key = name.toLowerCase();
        if (key === 'x-aglit-remote-session') return 'remote';
        if (key === 'x-aglit-request-nonce') return 'nonce';
        if (key === 'x-aglit-request-signature') return 'sig';
        if (key === 'user-agent') return 'test-agent';
        return undefined;
      },
      query: {},
      headers: {
        'x-aglit-remote-session': 'remote',
        'x-aglit-request-nonce': 'nonce',
        'x-aglit-request-signature': 'sig',
      },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body?.reason).toBe('client_key_mismatch');
    expect(res.body?.serverEncryptionPublicKey).toBe('server-public-key');
    expect(res.headers.get('x-aglit-encrypted')).toBeUndefined();
  });

  it('bypasses two-factor session lookup for scoped worker-signed remote requests', async () => {
    verifyRemoteWorkerEmailIdentity.mockReturnValue({
      ok: true,
      claims: { email: 'user@example.com', userId: null, authMode: 'email' },
    });

    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/chats/init',
      originalUrl: '/chats/init',
      remoteUser: { email: 'user@example.com' },
      body: { title: 'Hello' },
      get: () => undefined,
      query: {},
      headers: {
        'x-aglit-public-chat-session': 'scoped-session-1',
      },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).toHaveBeenCalled();
    expect(res.body).toBeUndefined();
    expect(mockRemoteSessionService.validateSessionToken).not.toHaveBeenCalled();
    expect(mockRemoteSessionService.findActiveSessionForDevice).not.toHaveBeenCalled();
  });

  it.each(['email', 'full'])('decrypts %s worker-signed viewer bodies before scope authorization', async signature => {
    const verified = { ok: true, claims: { email: 'user@example.com', userId: null, authMode: 'email' } };
    verifyRemoteWorkerEmailIdentity.mockReturnValue(verified);
    if (signature === 'full') verifyRemoteWorkerIdentity.mockReturnValue(verified);
    const encryptedBody = { _aglitEncrypted: true, ciphertext: 'encrypted-device-scope' };
    const plaintext = { registeredDeviceId: 'assigned-phone', workspaceId: 'workspace-1' };
    mockRemoteSessionService.isEncryptedEnvelope.mockImplementation(
      ((payload: unknown) => payload === encryptedBody) as any
    );
    mockRemoteSessionService.decryptPayloadWithKey.mockReturnValue(plaintext);
    const req: any = {
      method: 'POST',
      path: '/chats/remote-desktop/webrtc/connect',
      originalUrl: '/chats/remote-desktop/webrtc/connect',
      remoteUser: { email: 'user@example.com' },
      body: encryptedBody,
      get: (name: string) => name.toLowerCase() === 'x-aglit-remote-session' ? 'remote' : undefined,
      query: {},
      headers: {
        'x-aglit-remote-session': 'remote',
        'x-aglit-public-chat-session': 'scoped-session-1',
      },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    };
    const { res, next } = await invoke(requireTwoFactorSession, req);
    expect(res.statusCode).toBe(200);
    expect(mockRemoteSessionService.validateSessionToken).toHaveBeenCalled();
    expect(mockRemoteSessionService.decryptPayloadWithKey).toHaveBeenCalledWith(Buffer.from('k'), encryptedBody);
    expect(req.body).toEqual(plaintext);
    expect(req.encryptionKey).toEqual(Buffer.from('k'));
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('bypasses viewer session binding for a fully signed internal control request', async () => {
    verifyRemoteWorkerIdentity.mockReturnValue({
      ok: true,
      claims: { email: 'user@example.com', userId: null, authMode: 'email' },
    });

    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/system/remote-desktop/realtime/publisher/orchestrate',
      originalUrl: '/system/remote-desktop/realtime/publisher/orchestrate',
      remoteUser: { email: 'user@example.com' },
      body: {
        deviceId: 'device-1',
        streamId: 'display-1',
      },
      get: () => undefined,
      query: {},
      headers: {},
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).toHaveBeenCalled();
    expect(res.body).toBeUndefined();
    expect(mockRemoteSessionService.validateSessionToken).not.toHaveBeenCalled();
    expect(mockRemoteSessionService.findActiveSessionForDevice).not.toHaveBeenCalled();
  });

  it('bypasses two-factor session lookup for worker-signed latest device frame reads', async () => {
    verifyRemoteWorkerEmailIdentity.mockReturnValue({
      ok: true,
      claims: { email: 'user@example.com', userId: null, authMode: 'email' },
    });

    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'GET',
      path: '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png',
      originalUrl:
        '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?agentId=root-agent&deviceId=device-1&workspaceId=workspace-1',
      remoteUser: { email: 'user@example.com' },
      body: undefined,
      get: () => undefined,
      query: {
        agentId: 'root-agent',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      },
      headers: {},
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).toHaveBeenCalled();
    expect(res.body).toBeUndefined();
    expect(mockRemoteSessionService.validateSessionToken).not.toHaveBeenCalled();
    expect(mockRemoteSessionService.findActiveSessionForDevice).not.toHaveBeenCalled();
  });
});
