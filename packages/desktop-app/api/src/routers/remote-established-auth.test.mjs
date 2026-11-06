import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

function source(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

function load(code, dependencies, names) {
  const javascript = stripTypeScriptTypes(code)
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?(?:const|function|class))/g, '');
  return new Function(...Object.keys(dependencies), `${javascript}\nreturn {${names.join(',')}};`)(
    ...Object.values(dependencies)
  );
}

function section(code, start, end) {
  const first = code.indexOf(start);
  const last = code.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Missing source section: ${start}`);
  return code.slice(first, last);
}

function response() {
  return {
    headers: new Map(), locals: {}, body: undefined, statusCode: 200,
    destroyed: false, writableEnded: false, writableLength: 0, headersSent: false,
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; this.writableEnded = true; return this; },
    send(value) { this.body = value; this.writableEnded = true; return this; },
    setHeader(name, value) { this.headers.set(name.toLowerCase(), value); return this; },
    getHeader(name) { return this.headers.get(name.toLowerCase()); },
    removeHeader(name) { this.headers.delete(name.toLowerCase()); },
    write() { throw new Error('Unexpected streaming response'); },
    end() { this.writableEnded = true; return this; },
    destroy() { this.destroyed = true; },
  };
}

const nonce = 'request-nonce-0123456789';
const key = randomBytes(32);
const binding = load(source('../../../../crypto/src/remote-channel-binding.ts'), {}, [
  'bindRemoteResponse', 'unwrapRemoteResponse',
]);
const principal = load(source('../middleware/remote-channel-principal.ts'), {
  createEncryptedSseEncoder: () => { throw new Error('Unexpected SSE response'); },
}, ['prepareRemoteChannelResponse', 'admitPreparedRemoteChannel', 'getAuthenticatedRemoteChannel']);

function encrypt(payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag(),
  ]);
  return {
    _aglitEncrypted: true, algorithm: 'AES-256-GCM',
    nonce: iv.toString('base64'), ciphertext: ciphertext.toString('base64'),
  };
}

function decrypt(envelope) {
  const bytes = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([
    decipher.update(bytes.subarray(0, -16)), decipher.final(),
  ]).toString());
}

const session = {
  sessionId: 'session-secret', userEmail: 'viewer@example.invalid',
  signingPublicKey: 'viewer-signing-public-key',
  encryptionPublicKey: 'viewer-encryption-public-key',
  encryptionServerPublicKey: 'desktop-encryption-public-key',
};
const cookieWrites = [];
const SystemSettingsService = Symbol('settings');
const RemoteSessionService = Symbol('session-service');
const remoteService = {
  validateSessionToken: async ({ sessionToken }) => ({
    session: sessionToken === 'session-secret-token' ? session : null,
  }),
  sessionHasSigningKey: async () => true,
  verifyRequestSignature: async () => ({ valid: true }),
  getEncryptionContext: async () => ({ key, algorithm: 'ECDH-P256' }),
  encryptPayloadWithKey: (_key, payload) => encrypt(payload),
  isEncryptedEnvelope: value => value?._aglitEncrypted === true,
};
const { requireTwoFactorSession } = load(source('./remote-access-two-factor-middleware.ts'), {
  Buffer, createHash, SystemSettingsService, RemoteSessionService,
  ...principal, ...binding,
  createRemoteFrameEncoder: () => { throw new Error('Unexpected stream'); },
  REMOTE_SESSION_COOKIE: 'aglit_remote_session',
  RemoteAccessAssetsServer: {
    setRemoteSessionCookie(res, token) {
      cookieWrites.push(token);
      res.setHeader('Set-Cookie', `aglit_remote_session=${token}`);
    },
  },
  container: { resolve: token => token === SystemSettingsService
    ? { isAnywhereAccessEnabled: async () => true, isAnywhereAccessTwoFactorRequired: async () => true }
    : remoteService },
}, ['requireTwoFactorSession']);

function establishedRequest() {
  return {
    baseUrl: '/remote-access/api', path: '/auth/session',
    originalUrl: '/remote-access/api/auth/session?deviceId=device-1',
    url: '/auth/session?deviceId=device-1', method: 'GET',
    query: { deviceId: 'device-1' }, cookies: {}, body: undefined,
    remoteUser: { email: session.userEmail },
    headers: {
      'x-aglit-remote-session': 'session-secret-token',
      'x-aglit-request-nonce': nonce,
      'x-aglit-request-signature': 'signed-proof',
      'x-aglit-request-version': '2',
      'x-aglit-request-timestamp': '123',
    },
    get(name) { return this.headers[name.toLowerCase()]; },
  };
}

const authSource = source('./remote-access-public-auth.ts');
const { identityProofResponse } = load(section(authSource,
  'const identityProofResponse =', 'export const handleCreatePublicRouteAuthSession'), {
  getRemoteAccessService: () => ({ getRegisteredDeviceId: async () => 'device-1' }),
  extractExpectedDeviceId: req => req.query.deviceId,
  getStorageManager: () => { throw new Error('Unexpected employee scope lookup'); },
  resolveKeyBoundEmployeeScope: () => { throw new Error('Unexpected employee scope lookup'); },
  getRemoteSessionService: () => ({ createDeviceIdentityProof: async () => ({ proof: 'bound-proof' }) }),
  devicePairingConfirmation: () => { throw new Error('Unexpected pairing'); },
  REMOTE_SESSION_COOKIE: 'aglit_remote_session',
}, ['identityProofResponse']);
const { handleGetEstablishedRemoteAuthSession } = load(section(authSource,
  'export const handleGetEstablishedRemoteAuthSession =',
  'export const handleGetPublicRouteAuthState ='), {
  getAuthenticatedRemoteChannel: principal.getAuthenticatedRemoteChannel,
  getRemoteSessionToken: req => req.headers['x-aglit-remote-session'],
  getTrustedOAuthEmail: req => req.remoteUser?.email ?? null,
  extractExpectedDeviceId: req => req.query.deviceId,
  resolveReferenceAccessForRequest: async () => ({ workspaceId: 'workspace-secret' }),
  normalizeAllowedEmailPatterns: () => [],
  isCurrentEmailAllowed: async () => true,
  resolveWorkspaceAuthEmployeeId: async () => 'agent-secret',
  resolveScopedOwnerSessionPayload: async () => null,
  identityProofResponse,
  buildRemoteSessionAuthSuccessPayload: (admitted, token) => ({
    authenticated: true, sessionId: admitted.sessionId, sessionToken: token,
    serverEncryptionPublicKey: admitted.encryptionServerPublicKey,
  }),
  buildRemoteResolvedContextPayload: async () => ({ resolvedEmployeeId: 'agent-secret' }),
}, ['handleGetEstablishedRemoteAuthSession']);

test('established auth GET sends only bound ciphertext and no session cookie', async () => {
  cookieWrites.length = 0;
  const req = establishedRequest();
  const res = response();
  let admitted = false;
  await requireTwoFactorSession(req, res, () => { admitted = true; });
  assert.equal(admitted, true, JSON.stringify({ body: res.body, destroyed: res.destroyed, status: res.statusCode }));
  await handleGetEstablishedRemoteAuthSession(req, res);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(res.statusCode, 200);
  assert.equal(res.getHeader('X-Aglit-Encrypted'), '1');
  assert.equal(res.getHeader('Cache-Control'), 'no-store');
  assert.equal(res.getHeader('Set-Cookie'), undefined);
  assert.deepEqual(cookieWrites, []);
  assert.ok(!JSON.stringify(res.body).includes('session-secret'));
  assert.deepEqual(binding.unwrapRemoteResponse(decrypt(res.body), nonce, 200), {
    authenticated: true,
    sessionId: 'session-secret',
    sessionToken: 'session-secret-token',
    serverEncryptionPublicKey: 'desktop-encryption-public-key',
    resolvedEmployeeId: 'agent-secret',
    aglitAccess: { workspaceId: 'workspace-secret' },
    deviceIdentityProof: { proof: 'bound-proof' },
  });
});

const { handleDeviceRemoteRouteAuthState } = load(section(authSource,
  'const handleDeviceRemoteRouteAuthState =',
  '/** Reuse account/ACL admission'), {
  isDeviceRemoteAuthRequest: () => true,
  getRemoteSessionToken: req => req.headers['x-aglit-remote-session'],
  sanitizeHeaderValue: value => typeof value === 'string' ? value : null,
}, ['handleDeviceRemoteRouteAuthState']);

test('retired plaintext GET gives the same no-store response for any token without issuing a challenge', async () => {
  const replies = [];
  for (const token of ['session-secret-token', 'unknown-token']) {
    const res = response();
    const handled = await handleDeviceRemoteRouteAuthState({
      query: {}, headers: { 'x-aglit-remote-session': token },
    }, res);
    assert.equal(handled, true);
    assert.equal(res.statusCode, 409);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
    assert.equal(res.getHeader('Set-Cookie'), undefined);
    replies.push(res.body);
  }
  assert.deepEqual(replies[0], replies[1]);
  assert.deepEqual(replies[0], {
    authenticated: false, reason: 'encrypted_session_required',
  });
});

const { isRemoteScopedAuthRequest } = load(section(authSource,
  'const isRemoteScopedAuthRequest =', 'const resolvePublicChatAuthMode ='), {
  extractExpectedAglitReferenceId: req => req.query?.aglitReferenceId ?? null,
  extractExpectedDeviceId: req => req.query?.deviceId ?? null,
  getTrimmedQueryParam: (req, name) => req.query?.[name] ?? null,
  REMOTE_ACCESS_API_PREFIX: '/remote-access/api',
}, ['isRemoteScopedAuthRequest']);

const creationCalls = [];
const { handleCreatePublicRouteAuthSession } = load(section(authSource,
  'export const handleCreatePublicRouteAuthSession =',
  'export const handleGetEstablishedRemoteAuthSession ='), {
  isRemoteScopedAuthRequest,
  isDeviceRemoteAuthRequest: req => req.baseUrl === '/remote-access/api',
  identityProofResponse: () => creationCalls.push('proof-wrapper'),
  getSystemSettingsService: () => ({ isAnywhereAccessEnabled: async () => {
    creationCalls.push('settings'); return true;
  } }),
  handleDeviceRemoteRouteAuthSessionCreate: async (req, res, body) => {
    creationCalls.push('device-handler');
    if (req.baseUrl !== '/remote-access/api') return false;
    res.json({ authenticated: false, pairing: body.pairing });
    return true;
  },
  resolveWorkspaceAuthEmployeeId: async () => 'public-agent',
  RemoteAccessAssetsServer: { loadChatResources: async () => ({ chatConfig: {} }) },
  createPublicRouteAuthSession: async (_req, res) => {
    creationCalls.push('public-email-handler');
    res.json({ authenticated: true, authMode: 'email' });
  },
  process,
}, ['handleCreatePublicRouteAuthSession']);

test('device and workspace bootstrap reject every own plaintext code before challenge or key work', async () => {
  const replies = [];
  for (const scope of [
    { baseUrl: '/remote-access/api', query: { deviceId: 'device-1' } },
    { baseUrl: '/public-chat', query: { aglitReferenceId: 'workspace-1' } },
  ]) for (const code of ['123456', '', null]) {
    creationCalls.length = 0;
    const res = response();
    await handleCreatePublicRouteAuthSession({
      ...scope,
      body: { challengeId: 'challenge-1', code, encryptionPublicKey: 'client-key' },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
    assert.equal(res.getHeader('Set-Cookie'), undefined);
    assert.deepEqual(creationCalls, []);
    replies.push(res.body);
  }
  assert.ok(replies.every(reply => JSON.stringify(reply) === JSON.stringify(replies[0])));
  assert.deepEqual(replies[0], { authenticated: false, reason: 'device_pairing_required' });
});

test('PAKE pairing still reaches the device handler; unscoped public email-code login remains separate', async () => {
  creationCalls.length = 0;
  const pairing = { version: 1, stage: 'start', message: 'opaque-pake-message' };
  const paired = response();
  await handleCreatePublicRouteAuthSession({
    baseUrl: '/remote-access/api', query: { deviceId: 'device-1' },
    body: { challengeId: 'challenge-1', pairing },
  }, paired);
  assert.equal(paired.statusCode, 200);
  assert.deepEqual(paired.body, { authenticated: false, pairing });
  assert.deepEqual(creationCalls, ['proof-wrapper', 'settings', 'device-handler']);

  creationCalls.length = 0;
  const publicEmail = response();
  await handleCreatePublicRouteAuthSession({
    baseUrl: '/public-chat', query: {}, body: { email: 'viewer@example.invalid', code: '123456' },
  }, publicEmail);
  assert.deepEqual(publicEmail.body, { authenticated: true, authMode: 'email' });
  assert.deepEqual(creationCalls, ['proof-wrapper', 'device-handler', 'public-email-handler']);
});

const scopedGetCalls = [];
const { handleGetPublicRouteAuthState } = load(section(authSource,
  'export const handleGetPublicRouteAuthState =',
  'export const requestPublicEmailCode ='), {
  isRemoteScopedAuthRequest,
  isDeviceRemoteAuthRequest: () => false,
  getRemoteSessionToken: req => req.headers?.['x-aglit-remote-session'] ?? null,
  identityProofResponse: () => scopedGetCalls.push('proof-wrapper'),
  handleDeviceRemoteRouteAuthState: async () => false,
  resolveWorkspaceAuthEmployeeId: async () => 'agent-1',
  RemoteAccessAssetsServer: { loadChatResources: async () => ({ chatConfig: {} }) },
  resolvePublicEmailAccess: async () => ({
    allowedEmailPatterns: [], referenceAccess: { workspaceId: 'workspace-1' },
  }),
  getTrustedOAuthEmail: req => req.remoteUser?.email ?? null,
  isCurrentEmailAllowed: async () => true,
  buildRemoteResolvedContextPayload: async () => { throw new Error('Unexpected plaintext workspace context'); },
  extractExpectedDeviceId: req => req.query?.deviceId ?? null,
  getRemoteAccessService: () => { throw new Error('Unexpected owner-token creation'); },
  resolveWorkspaceRemoteSessionBootstrap: () => { throw new Error('Unexpected device-session lookup'); },
}, ['handleGetPublicRouteAuthState']);

test('reference-scoped legacy GET cannot restore or rotate a plaintext session', async () => {
  const replies = [];
  for (const token of ['session-secret-token', 'unknown-token']) {
    scopedGetCalls.length = 0;
    const res = response();
    await handleGetPublicRouteAuthState({
      baseUrl: '/public-chat', query: { aglitReferenceId: 'workspace-1' },
      headers: { 'x-aglit-remote-session': token },
    }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
    assert.equal(res.getHeader('Set-Cookie'), undefined);
    assert.deepEqual(scopedGetCalls, []);
    replies.push(res.body);
  }
  assert.deepEqual(replies[0], replies[1]);
  assert.deepEqual(replies[0], { authenticated: false, reason: 'encrypted_session_required' });

  scopedGetCalls.length = 0;
  const bootstrap = response();
  await handleGetPublicRouteAuthState({
    baseUrl: '/public-chat', query: { aglitReferenceId: 'workspace-1' },
    headers: {}, remoteUser: { email: 'viewer@example.invalid' }, get: () => null,
  }, bootstrap);
  assert.equal(bootstrap.statusCode, 200);
  assert.equal(bootstrap.getHeader('Cache-Control'), 'no-store');
  assert.equal(bootstrap.body.authenticated, false);
  assert.equal(bootstrap.body.requiresKeyEnrollment, true);
  assert.equal(bootstrap.body.sessionToken, undefined);
  assert.equal(bootstrap.body.sessionId, undefined);
  assert.equal(bootstrap.body.sessionOwnerToken, undefined);
  assert.equal(bootstrap.body.resolvedEmployeeId, undefined);
  assert.equal(bootstrap.body.workspaceId, undefined);
  assert.equal(bootstrap.body.runtimeConfig, undefined);
  assert.equal(bootstrap.body.aglitAccess, undefined);
  assert.equal(bootstrap.body.authenticatedEmail, undefined);
  assert.equal(bootstrap.getHeader('Set-Cookie'), undefined);
  assert.deepEqual(scopedGetCalls, ['proof-wrapper']);
});

test('device key-enrollment GET returns no workspace or runtime configuration', async () => {
  const { handleDeviceRemoteRouteAuthState: getState } = load(section(authSource,
    'const handleDeviceRemoteRouteAuthState =', '/** Reuse account/ACL admission'), {
    isDeviceRemoteAuthRequest: () => true,
    getRemoteSessionToken: () => null,
    sanitizeHeaderValue: value => typeof value === 'string' ? value : null,
    getTrustedOAuthEmail: () => 'viewer@example.invalid',
    getRemoteSessionService: () => ({}),
    getClientInstanceId: () => 'client-1',
    getClientIpAddress: () => '127.0.0.1',
    resolveReferenceAccessForRequest: async () => ({ workspaceId: 'workspace-secret', runtimeConfig: { secret: 'private' } }),
    normalizeAllowedEmailPatterns: () => [],
    isCurrentEmailAllowed: async () => true,
    extractExpectedDeviceId: () => 'device-1',
    resolveWorkspaceAuthEmployeeId: async () => 'agent-1',
    getSystemSettingsService: () => ({ isAnywhereAccessTwoFactorRequired: async () => false }),
    buildRemoteResolvedContextPayload: async () => { throw new Error('Unexpected plaintext workspace context'); },
  }, ['handleDeviceRemoteRouteAuthState']);
  const res = response();
  assert.equal(await getState({ query: {}, headers: {}, get: () => null }, res), true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    authenticated: false, viewerAuthorized: true, requiresKeyEnrollment: true,
    reason: 'key_enrollment_required', authMode: 'email', requiresApiKey: false,
    requiresEmail: false, requiresTwoFactor: false,
  });
});
