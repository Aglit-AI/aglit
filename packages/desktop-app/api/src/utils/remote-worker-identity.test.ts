import type { Request } from 'express';
import { createHash, generateKeyPairSync, sign } from 'crypto';

import { verifyRemoteWorkerIdentity } from './remote-worker-identity';

const base64UrlEncode = (buffer: Buffer): string =>
  buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const sha256Base64Url = (value: string): string =>
  base64UrlEncode(createHash('sha256').update(value, 'utf8').digest());

const buildPayload = (input: {
  method: string;
  path: string;
  email: string;
  userId: string | null;
  authMode: string;
  timestamp: string;
  nonce: string;
  bodyHash: string;
}): string =>
  [
    'version=v1',
    `method=${input.method.toUpperCase()}`,
    `path=${input.path}`,
    `email=${input.email}`,
    `userId=${input.userId ?? ''}`,
    `authMode=${input.authMode}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
    `bodyHash=${input.bodyHash}`,
  ].join('\n');

describe('verifyRemoteWorkerIdentity', () => {
  const originalPublicKey = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY;

  afterEach(() => {
    if (originalPublicKey === undefined) {
      delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY;
    } else {
      process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = originalPublicKey;
    }
  });

  const createSignedRequest = (input: {
    email: string;
    signedEmail?: string;
    userId?: string | null;
    authMode?: string;
    body?: unknown;
    path?: string;
    method?: string;
    nonce?: string;
  }) => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');

    const method = input.method ?? 'POST';
    const path = input.path ?? '/remote-access/user/api/settings';
    const authMode = input.authMode ?? 'oauth';
    const body = input.body ?? { hello: 'world' };
    const timestamp = String(Date.now());
    const nonce = input.nonce ?? `nonce-${Math.random().toString(16).slice(2)}`;
    const signedEmail = input.signedEmail ?? input.email;
    const bodyHash = sha256Base64Url(JSON.stringify(body));
    const payload = buildPayload({
      method,
      path,
      email: signedEmail,
      userId: input.userId ?? null,
      authMode,
      timestamp,
      nonce,
      bodyHash,
    });
    const signature = sign(
      'sha256',
      Buffer.from(payload, 'utf8'),
      privateKey.export({ type: 'pkcs8', format: 'pem' })
    ).toString('base64');

    const req = {
      method,
      originalUrl: path,
      url: path,
      path,
      body,
      headers: {
        'x-aglit-worker-identity-version': 'v1',
        'x-aglit-worker-identity-algorithm': 'RSA-SHA256',
        'x-aglit-worker-identity-timestamp': timestamp,
        'x-aglit-worker-identity-nonce': nonce,
        'x-aglit-worker-identity-signature': signature,
      },
    } as unknown as Request;

    return req;
  };

  it('accepts a valid signed email claim', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });

    const result = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(result).toEqual({
      ok: true,
      claims: {
        email: 'allen@aglit.ai',
        userId: 'google_123',
        authMode: 'oauth',
      },
    });
  });

  it('uses the built-in public key fallback when the env key is absent', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });
    delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY;

    const result = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(result).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker identity signature verification failed',
    });
  });

  it('rejects when the forwarded email does not match the signed email', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      signedEmail: 'allen@aglit.ai',
      userId: 'google_123',
    });

    const result = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker identity signature verification failed',
    });
  });

  it('allows the same request object to be verified more than once', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
      nonce: 'nonce-repeat-same-request',
    });

    const first = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });
    const second = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(first).toEqual({
      ok: true,
      claims: {
        email: 'allen@aglit.ai',
        userId: 'google_123',
        authMode: 'oauth',
      },
    });
    expect(second).toEqual(first);
  });

  it('still rejects the same nonce on a different request object', () => {
    const firstReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
      nonce: 'nonce-replayed-cross-request',
    });
    const secondReq = {
      ...firstReq,
      headers: { ...(firstReq.headers as Record<string, string>) },
    } as Request;

    const first = verifyRemoteWorkerIdentity(firstReq, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });
    const second = verifyRemoteWorkerIdentity(secondReq, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(first).toEqual({
      ok: true,
      claims: {
        email: 'allen@aglit.ai',
        userId: 'google_123',
        authMode: 'oauth',
      },
    });
    expect(second).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_REPLAYED',
      message: 'Worker identity nonce was already used',
    });
  });

  it('accepts semantically identical JSON even when the signed request body formatting differs', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');

    const method = 'POST';
    const path = '/remote-access/user/api/agents/root-agent/tools/execute';
    const email = 'developers@aglit.ai';
    const userId = 'email_shared_viewer';
    const authMode = 'oauth';
    const timestamp = String(Date.now());
    const nonce = `nonce-${Math.random().toString(16).slice(2)}`;
    const prettyBodyText = JSON.stringify(
      {
        toolName: 'p1_task',
        arguments: {
          action: 'run',
          taskId: 'task-123',
        },
      },
      null,
      2
    );
    const bodyHash = sha256Base64Url(JSON.stringify(JSON.parse(prettyBodyText)));
    const payload = buildPayload({
      method,
      path,
      email,
      userId,
      authMode,
      timestamp,
      nonce,
      bodyHash,
    });
    const signature = sign(
      'sha256',
      Buffer.from(payload, 'utf8'),
      privateKey.export({ type: 'pkcs8', format: 'pem' })
    ).toString('base64');

    const req = {
      method,
      originalUrl: path,
      url: path,
      path,
      body: JSON.parse(prettyBodyText),
      headers: {
        'x-aglit-worker-identity-version': 'v1',
        'x-aglit-worker-identity-algorithm': 'RSA-SHA256',
        'x-aglit-worker-identity-timestamp': timestamp,
        'x-aglit-worker-identity-nonce': nonce,
        'x-aglit-worker-identity-signature': signature,
      },
    } as unknown as Request;

    const result = verifyRemoteWorkerIdentity(req, {
      email,
      userId,
      authMode,
    });

    expect(result).toEqual({
      ok: true,
      claims: {
        email,
        userId,
        authMode,
      },
    });
  });

  it('verifies against rawBody when parsed req.body is unavailable', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');

    const method = 'POST';
    const path = '/remote-access/user/api/agents/root-agent/tools/execute';
    const email = 'developers@aglit.ai';
    const userId = 'email_shared_viewer';
    const authMode = 'oauth';
    const timestamp = String(Date.now());
    const nonce = `nonce-${Math.random().toString(16).slice(2)}`;
    const rawBodyText = JSON.stringify({
      toolName: 'p1_task',
      arguments: {
        action: 'run',
        taskId: 'task-123',
      },
    });
    const bodyHash = sha256Base64Url(rawBodyText);
    const payload = buildPayload({
      method,
      path,
      email,
      userId,
      authMode,
      timestamp,
      nonce,
      bodyHash,
    });
    const signature = sign(
      'sha256',
      Buffer.from(payload, 'utf8'),
      privateKey.export({ type: 'pkcs8', format: 'pem' })
    ).toString('base64');

    const req = {
      method,
      originalUrl: path,
      url: path,
      path,
      body: undefined,
      rawBody: Buffer.from(rawBodyText, 'utf8'),
      headers: {
        'x-aglit-worker-identity-version': 'v1',
        'x-aglit-worker-identity-algorithm': 'RSA-SHA256',
        'x-aglit-worker-identity-timestamp': timestamp,
        'x-aglit-worker-identity-nonce': nonce,
        'x-aglit-worker-identity-signature': signature,
      },
    } as unknown as Request;

    const result = verifyRemoteWorkerIdentity(req, {
      email,
      userId,
      authMode,
    });

    expect(result).toEqual({
      ok: true,
      claims: {
        email,
        userId,
        authMode,
      },
    });
  });
});
