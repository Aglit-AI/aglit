import type { Request } from 'express';
import { createHash, generateKeyPairSync, sign } from 'crypto';

import {
  REMOTE_WORKER_IDENTITY_PUBLIC_KEY,
  remoteWorkerIdentityPublicKeys,
  verifyRemoteWorkerEmailIdentity,
  verifyRemoteWorkerIdentity,
} from './remote-worker-identity';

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

const buildEmailPayload = (input: { email: string; timestamp: string; nonce: string }): string =>
  [
    'version=v1',
    `email=${input.email}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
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
    requestPath?: string;
    method?: string;
    nonce?: string;
    timestamp?: string;
  }) => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');

    const method = input.method ?? 'POST';
    const path = input.path ?? '/remote-access/user/api/settings';
    const requestPath = input.requestPath ?? path;
    const authMode = input.authMode ?? 'oauth';
    const body = input.body ?? { hello: 'world' };
    const timestamp = input.timestamp ?? String(Date.now());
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
      originalUrl: requestPath,
      url: requestPath,
      path: requestPath,
      body,
      headers: {
        'x-aglit-worker-identity-version': 'v1',
        'x-aglit-worker-identity-algorithm': 'RSA-SHA256',
        'x-aglit-worker-identity-timestamp': timestamp,
        'x-aglit-worker-identity-nonce': nonce,
        'x-aglit-worker-identity-path': path,
        'x-aglit-worker-identity-signature': signature,
      },
    } as unknown as Request;

    return req;
  };

  const attachSignedEmailIdentity = (
    req: Request,
    input: {
      email: string;
      nonce?: string;
      timestamp?: string;
    }
  ): Request => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');

    const timestamp = input.timestamp ?? String(Date.now());
    const nonce = input.nonce ?? `email-nonce-${Math.random().toString(16).slice(2)}`;
    const payload = buildEmailPayload({
      email: input.email,
      timestamp,
      nonce,
    });
    const signature = sign(
      'sha256',
      Buffer.from(payload, 'utf8'),
      privateKey.export({ type: 'pkcs8', format: 'pem' })
    ).toString('base64');

    return {
      ...req,
      headers: {
        ...((req.headers as Record<string, string>) ?? {}),
        'x-aglit-worker-email-version': 'v1',
        'x-aglit-worker-email-algorithm': 'RSA-SHA256',
        'x-aglit-worker-email-timestamp': timestamp,
        'x-aglit-worker-email-nonce': nonce,
        'x-aglit-worker-email-signature': signature,
      },
    } as unknown as Request;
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

  it('keeps the committed worker public key when env names a different key', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });

    expect(remoteWorkerIdentityPublicKeys()[0]).toBe(REMOTE_WORKER_IDENTITY_PUBLIC_KEY);
    expect(remoteWorkerIdentityPublicKeys()).toContain(
      process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY
    );

    const result = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(result.ok).toBe(true);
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

  it('rejects a remote-access signed path when the final verified hop is a rewritten /api alias', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
      path: '/remote-access/api/chats/init',
      requestPath: '/api/chats/init',
    });

    const result = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(result).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker identity signed path does not match request path',
    });
  });

  it('still rejects a signed path for a different API route', () => {
    const req = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
      path: '/remote-access/api/chats/init',
      requestPath: '/api/chats/stream',
    });

    const result = verifyRemoteWorkerIdentity(req, {
      email: 'allen@aglit.ai',
      userId: 'google_123',
      authMode: 'oauth',
    });

    expect(result).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker identity signed path does not match request path',
    });
  });

  it('accepts signed worker email identity through a double-proxy path rewrite', () => {
    const baseReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
      path: '/remote-access/api/chats/init',
      requestPath: '/api/chats/init',
    });
    const req = attachSignedEmailIdentity(baseReq, {
      email: 'allen@aglit.ai',
      nonce: 'email-double-proxy',
    });

    const result = verifyRemoteWorkerEmailIdentity(req, 'allen@aglit.ai');

    expect(result).toEqual({
      ok: true,
      claims: {
        email: 'allen@aglit.ai',
        userId: null,
        authMode: 'email',
      },
    });
  });

  it('accepts signed worker email identity when managed VM and worker clocks differ by 90 seconds', () => {
    const baseReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });
    const req = attachSignedEmailIdentity(baseReq, {
      email: 'allen@aglit.ai',
      nonce: 'email-managed-clock-skew-90s',
      timestamp: String(Date.now() - 90_000),
    });

    const result = verifyRemoteWorkerEmailIdentity(req, 'allen@aglit.ai');

    expect(result).toEqual({
      ok: true,
      claims: {
        email: 'allen@aglit.ai',
        userId: null,
        authMode: 'email',
      },
    });
  });

  it('rejects signed worker email identity beyond the accepted past clock window', () => {
    const baseReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });
    const req = attachSignedEmailIdentity(baseReq, {
      email: 'allen@aglit.ai',
      nonce: 'email-managed-clock-skew-too-old',
      timestamp: String(Date.now() - 310_000),
    });

    const result = verifyRemoteWorkerEmailIdentity(req, 'allen@aglit.ai');

    expect(result).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_EXPIRED',
      message: 'Worker email identity signature expired',
    });
  });

  it('accepts signed worker email identity with modest future clock skew', () => {
    const baseReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });
    const req = attachSignedEmailIdentity(baseReq, {
      email: 'allen@aglit.ai',
      nonce: 'email-managed-clock-skew-future',
      timestamp: String(Date.now() + 90_000),
    });

    const result = verifyRemoteWorkerEmailIdentity(req, 'allen@aglit.ai');

    expect(result).toEqual({
      ok: true,
      claims: {
        email: 'allen@aglit.ai',
        userId: null,
        authMode: 'email',
      },
    });
  });

  it('rejects signed worker email identity beyond the accepted future clock window', () => {
    const baseReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });
    const req = attachSignedEmailIdentity(baseReq, {
      email: 'allen@aglit.ai',
      nonce: 'email-managed-clock-skew-too-far-future',
      timestamp: String(Date.now() + 130_000),
    });

    const result = verifyRemoteWorkerEmailIdentity(req, 'allen@aglit.ai');

    expect(result).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_EXPIRED',
      message: 'Worker email identity signature expired',
    });
  });

  it('rejects signed worker email identity when the forwarded email does not match', () => {
    const baseReq = createSignedRequest({
      email: 'allen@aglit.ai',
      userId: 'google_123',
    });
    const req = attachSignedEmailIdentity(baseReq, {
      email: 'allen@aglit.ai',
      nonce: 'email-mismatch',
    });

    const result = verifyRemoteWorkerEmailIdentity(req, 'allen@aglit.ai');

    expect(result).toMatchObject({
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker email identity signature verification failed',
    });
  });
});
