const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const compiled = ts.transpileModule(
  readFileSync(join(__dirname, 'scoped-remote-transport.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText;

function fixture(statuses, approvedClientId, issuer) {
  let refreshed = false;
  const api = {};
  const revoked = [];
  const receipts = [];
  let invalidation = 0;
  let handshakes = 0;
  const bootstraps = [];
  const conversation = { id: 'agle-chat', employeeId: 'agle', sessionContext: { deviceId: 'agle-device' } };
  const session = { token: 'fixture-token', clientInstanceId: 'fixture-client', signingKey: {}, aesKey: new Uint8Array(32) };
  const mocks = {
    '../config/api': { getApiUrl: path => path },
    '../config/api-auth-storage': { getRemoteSessionClientId: () => 'fixture-client' },
    '../utils/remoteChannelReadRecovery': { canRepairRemoteChannelRead: () => false },
    '@aglit-ai/crypto/remote-http-channel': { decodeRemoteHttpResponse: async response => response },
    '@aglit-ai/public-api-client/browser-native-bootstrap': { isNativeRemoteSessionContext: () => false },
    '@aglit-ai/public-api-client/browser-device-identity': {
      getRemoteClientEnrollmentKeys: async (device, _account, _preferred, options) => {
        assert.equal(options.reuseOtherTrustedClients, true);
        return approvedClientId && (!issuer || issuer === device || refreshed) ? {
          clientInstanceId: approvedClientId, encryption: { privateKey: {}, publicKeyBase64: 'approved-encryption' },
          signing: { privateKey: {}, publicKeyBase64: 'approved-signing' },
        } : null;
      },
      getOrCreateRemoteEnrollmentKeys: async () => {
        assert.equal(approvedClientId, undefined, 'Do not create keys when another approved client already covers the target');
        return { clientInstanceId: 'fixture-client', encryption: { privateKey: {}, publicKeyBase64: 'fixture-encryption' },
          signing: { privateKey: {}, publicKeyBase64: 'fixture-signing' } };
      },
      getRemoteEnrollmentRefreshIssuer: () => issuer ?? null,
      prepareRemoteClientEnrollment: async () => ({}),
      requiresRemoteDevicePairing: () => false,
    },
    '@aglit-ai/public-api-client/browser-remote-session-manager': {
      createRemoteBootstrapNonce: () => 'fixture-nonce',
      openPublicApiSecurityBootstrapResponse: async value => value,
    },
    './verified-device-identity': { verifyRemoteBootstrapIdentity: async (_payload, { deviceId }) => {
      if (issuer === deviceId) refreshed = true;
      return { verifiedIdentityFingerprint: 'fixture-fingerprint' };
    } },
    '@aglit-ai/types': {
      RuntimeApiEndpoint: { AUTHENTICATE: 'auth', GET_CHAT: 'chat' },
      buildRuntimeApiPath: (endpoint, params) => endpoint === 'auth' ? '/auth' : '/chats/' + params.sessionId,
      privateAssetRequest: (method, path, body) => ({ method, path, body }),
    },
    '@aglit-ai/crypto/request-signing': { signRequestWithKey: async () => 'fixture-signature' },
    '@aglit-ai/crypto/remote-session-crypto': { isRemoteSessionEncryptedPayload: () => false },
    '@aglit-ai/crypto/remote-session': { buildRemoteSessionHeaders: () => ({}) },
    './scoped-remote-connection-cache': {
      connectionCacheId: () => 'fixture-cache',
      readScopedConnectionCache: async () => session,
      deleteScopedConnectionCache: async () => {},
      persistScopedConnectionCache: async () => {},
      deriveScopedConnectionAesKey: async () => session.aesKey,
    },
    './remote-request-scheduling': { remoteRequestPriority: () => ({}), scheduleRemoteAssetRead: (_path, operation) => operation() },
    './remote-read-backoff': { withRemoteReadBackoff: (_key, operation) => operation() },
    '../utils/restoredChatRead': { SCOPED_CHAT_SESSION_REJECTED: 'scoped_chat_session_rejected' },
  };
  vm.runInNewContext(compiled, {
    exports: api,
    require: name => { if (!(name in mocks)) throw Error('Unexpected import ' + name); return mocks[name]; },
    window: { location: { origin: 'https://dev.aglit.ai' } },
    URL, Headers, Response, AbortSignal, DOMException, Uint8Array,
    crypto: { randomUUID: () => 'fixture-request' },
    fetch: async (url, options) => {
      if (new URL(url, 'https://dev.aglit.ai').pathname === '/auth') {
        handshakes++;
        bootstraps.push(JSON.parse(options.body));
        return Response.json({ authenticated: true, authenticatedEmail: 'allen@aglit.ai', sessionToken: 'repaired-token', serverEncryptionPublicKey: 'fixture-server' });
      }
      const status = statuses.shift();
      assert.ok(status, 'Unexpected duplicate request');
      return Response.json(status === 200 ? { success: true, conversation } : { error: 'Access unavailable' }, { status });
    },
  });
  const transport = api.createScopedRemoteTransport({
    getRemoteUserEmail: () => 'allen@aglit.ai',
    getRemotePublicApiAuthHeaders: () => ({}),
    getScopeEpoch: () => 0,
    rememberWarmChatRead: (_account, _device, _conversation, current) => receipts.push(current),
    warmChatReadInvalidation: () => String(invalidation),
    clearWarmChatReads: () => { throw Error('Must not clear other chats'); },
    revokeWarmChatRead: (...args) => { revoked.push(args); invalidation++; },
  });
  return {
    revoked, receipts, bootstraps, handshakes: () => handshakes,
    getTeamApprovalKeys: transport.getTeamApprovalKeys,
    read: () => transport.requestScopedRemoteJson(
      { deviceId: 'agle-device' }, '/chats/agle-chat', 'GET', undefined,
      { sessionId: 'agle-chat', protectedChatRead: { sessionId: 'agle-chat', employeeId: 'agle' } }
    ),
  };
}

test('repairing an expired off-employee token does not remount an authorized chat', async () => {
  const f = fixture([401, 200]);
  const result = await f.read();
  assert.equal(result.conversation.id, 'agle-chat');
  assert.equal(f.handshakes(), 1);
  assert.equal(f.revoked.length, 0);
  assert.equal(f.receipts.length, 1);
  assert.equal(f.receipts[0](), true);
});

test('a failed repair still revokes only the denied chat', async () => {
  const f = fixture([401, 401]);
  await assert.rejects(f.read(), error => error.status === 401);
  assert.equal(f.handshakes(), 1);
  assert.equal(f.revoked.length, 1);
  assert.deepEqual(f.revoked[0], ['email:allen@aglit.ai', 'agle-device', 'agle-chat']);
  assert.equal(f.receipts.length, 0);
});

test('an explicit access denial revokes without retrying', async () => {
  const f = fixture([403]);
  await assert.rejects(f.read(), error => error.status === 403);
  assert.equal(f.handshakes(), 0);
  assert.equal(f.revoked.length, 1);
  assert.equal(f.receipts.length, 0);
});

test('repairing a peer session reuses the already approved browser key and its client ID', async () => {
  const f = fixture([401, 200], 'other-approved-tab');
  await f.read();
  assert.equal(f.bootstraps.length, 1);
  assert.equal(f.bootstraps[0].clientInstanceId, 'other-approved-tab');
  assert.equal(f.bootstraps[0].signingPublicKey, 'approved-signing');
  assert.equal(f.bootstraps[0].encryptionPublicKey, 'approved-encryption');
});

test('team approval refresh uses one signed issuer handshake for two device callers', async () => {
  const f = fixture([], 'approved-client', 'original-device');
  const keys = await Promise.all(['new-teammate', 'another-teammate'].map(device =>
    f.getTeamApprovalKeys(device, 'allen@aglit.ai')));
  assert.equal(f.handshakes(), 1);
  assert.equal(f.bootstraps[0].deviceId, 'original-device');
  assert.ok(f.bootstraps[0].enrollment);
  assert.deepEqual(keys.map(key => key?.clientInstanceId), ['approved-client', 'approved-client']);
});
