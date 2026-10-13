import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { createHash, generateKeyPairSync, sign, webcrypto, createCipheriv, createDecipheriv } from 'node:crypto';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const hash = data => new Uint8Array(createHash('sha256').update(data).digest());
const quiet = { log() {}, warn() {}, error() {} };
const ref = current => ({ current });
function load(path, bindings = {}) {
  const source = read(path).replace(/^import[\s\S]*?;\s*$/gm, '');
  const exports = [...source.matchAll(/export\s+(?:async\s+)?(?:const|function)\s+(\w+)/g)].map(m => m[1]);
  const context = vm.createContext({ URL, Uint8Array, TextEncoder, TextDecoder, atob, btoa, crypto: webcrypto, console: quiet, ...bindings });
  vm.runInContext(stripTypeScriptTypes(source).replace(/\bexport\s+/g, '') + '\nObject.assign(globalThis, {' + exports.join(',') + '});', context);
  return context;
}
const proof = load('../../crypto/src/request-proof.ts');
const channel = load('../../crypto/src/remote-channel-binding.ts');
const identity = load('../../crypto/src/device-identity.ts');
const signing = load('./mobileRequestProof.ts', { sha256: hash, buildRemoteRequestProof: proof.buildRemoteRequestProof, requestProofExpiry: proof.requestProofExpiry });
const aes = (key, nonce) => ({
  encrypt(data) { const c = createCipheriv('aes-256-gcm', key, nonce); return new Uint8Array(Buffer.concat([c.update(data), c.final(), c.getAuthTag()])); },
  decrypt(data) { const c = createDecipheriv('aes-256-gcm', key, nonce); c.setAuthTag(data.slice(-16)); return new Uint8Array(Buffer.concat([c.update(data.slice(0, -16)), c.final()])); },
});
const common = load('../../crypto/src/remote-session-crypto.ts', {
  sha256: hash, gcm: aes, buildRemoteRequestProof: proof.buildRemoteRequestProof, unwrapRemoteResponse: channel.unwrapRemoteResponse,
  buildRemoteSessionHeaders: args => ({ ...args.headers, ...args.signingHeaders, 'X-Aglit-Remote-Session': args.remoteSessionToken }),
});
const body = { _aglitEncrypted: true, algorithm: 'AES-256-GCM', nonce: 'synthetic', ciphertext: 'ciphertext' };
const nonce = 'synthetic_nonce_1234567890';
const path = 'https://relay.invalid/remote-access/api/tools?deviceId=device-a&agentId=agent-a';

function signedRequest(overrides = {}) {
  let signed;
  const provider = { signing: { privateKeyBase64: 'synthetic-private' }, remoteSessionToken: 'session-token',
    requestContext: { method: 'POST', path }, generateNonce: () => nonce,
    signRequest: args => { signed = args.dataToSign; return 'synthetic-signature'; }, ...overrides };
  const request = common.prepareSignedRemoteSessionRequest(body, provider);
  return { request, signed };
}

test('native request proof binds body, exact route, method and session and rejects legacy signing', () => {
  const { signed, request } = signedRequest();
  assert.equal(request.headers['x-aglit-request-version'], '2');
  signing.assertMobileRequestProof(signed, nonce, 'session-token', 'device-a', JSON.stringify(body));
  assert.throws(() => signing.assertMobileRequestProof(signed, nonce, 'other-session', 'device-a', JSON.stringify(body)), /scope_mismatch/);
  assert.throws(() => signing.assertMobileRequestProof(signed, nonce, 'session-token', 'device-b', JSON.stringify(body)), /scope_mismatch/);
  assert.throws(() => signing.assertMobileRequestProof(signed, nonce, 'session-token', 'device-a', '{}'), /body_mismatch/);
  assert.throws(() => signedRequest({ requestContext: undefined }), /requires method/);
  assert.throws(() => signedRequest({ signing: null }), /signing key/);
  assert.throws(() => signing.assertMobileRequestProof('{}' + nonce, nonce, 'session-token', 'device-a', '{}'));
  const get = signedRequest({ requestContext: { method: 'GET', path } });
  const otherPath = signedRequest({ requestContext: { method: 'POST', path: path.replace('/tools', '/files') } });
  assert.notEqual(get.signed, signed);
  assert.notEqual(otherPath.signed, signed);
});

test('native requester always encrypts mutations, supplies full proof context and preserves generated headers', async () => {
  const seen = [];
  const requesterModule = load('../lib/mobileRemoteRuntimeRequest.ts', {
    isRemoteSessionSetupRequiredReason: () => false,
    fetch: async (url, init) => { seen.push({ url, init }); return new Response('{}'); }, Response,
  });
  let options;
  const requester = requesterModule.createMobileRemoteRuntimeRequester({ client: {},
    prepareRemoteSessionRequest: (payload, value) => { options = value; return { headers: { 'x-aglit-request-signature': 'actual' }, jsonBody: body }; },
    parseRemoteJsonResponse: async response => response.json(), refreshAccessTokenSafely: async () => {},
  });
  await requester.request(path, { method: 'POST', body: { private: 'content' }, encrypt: false, extraHeaders: { 'X-Aglit-Request-Signature': 'forged' } });
  assert.equal(options.encrypt, true);
  assert.equal(options.requestContext.path, path);
  assert.equal(options.requestContext.method, 'POST');
  assert.equal(seen[0].init.headers['x-aglit-request-signature'], 'actual');
  assert.equal(seen[0].init.headers['X-Aglit-Request-Signature'], undefined);
  assert.equal(JSON.parse(seen[0].init.body)._aglitEncrypted, true);
  await requester.request(path);
  assert.equal(options.encrypt, false);
  assert.equal(options.requestContext.method, 'GET');
  assert.equal(seen[1].init.body, undefined);
});

test('native parser rejects plaintext success, strips failure metadata and never adopts unsigned server key headers', async () => {
  const key = new Uint8Array(32).fill(7);
  const encryption = ref({ privateKeyBase64: 'client-private', serverPublicKeyBase64: 'verified-server' });
  const hook = load('../hooks/useMobileRemoteAuthTransport.ts', { useCallback: fn => fn,
    deriveRemoteSessionAesKeyFromEcdh: () => key, ExpoCrypto: {}, SecureStore: {}, signRaw() {}, readRemoteSessionJsonResponse: common.readRemoteSessionJsonResponse });
  const transport = hook.useMobileRemoteAuthTransport({ encryptionKeysRef: encryption, derivedAesKeyRef: ref(key),
    isEncryptedEnvelope: common.isRemoteSessionEncryptedPayload,
    decryptPayload: common.decryptRemoteSessionPayload,
  });
  const fake = new Response('{"secret":"relay supplied"}', { headers: { 'x-aglit-server-encryption-public-key': 'attacker' } });
  await assert.rejects(() => transport.parseRemoteJsonResponse(fake, common.createRemoteSessionResponseDecoder(key, nonce)), /Encrypted remote response required/);
  assert.equal(encryption.current.serverPublicKeyBase64, 'verified-server');
  const failure = await transport.parseRemoteJsonResponse(new Response('{"reason":"no_encryption_key","secret":"forged","serverPublicKey":"attacker"}', { status: 401 }));
  assert.equal(failure.success, false);
  assert.equal(failure.secret, undefined);
  const envelope = common.encryptRemoteSessionPayload(channel.bindRemoteResponse({ success: true, private: 'synthetic' }, nonce), key, n => new Uint8Array(n).fill(2));
  assert.equal((await transport.parseRemoteJsonResponse(new Response(JSON.stringify(envelope)), common.createRemoteSessionResponseDecoder(key, nonce))).private, 'synthetic');
  envelope.ciphertext = envelope.ciphertext.slice(0, -4) + 'AAAA';
  await assert.rejects(() => transport.parseRemoteJsonResponse(new Response(JSON.stringify(envelope)), common.createRemoteSessionResponseDecoder(key, nonce)));
});

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = rsa.publicKey.export({ type: 'spki', format: 'der' });
const fingerprint = createHash('sha256').update(publicKey).digest('hex');
const expected = { deviceId: 'device-a', authenticatedEmail: 'account@example.invalid', sessionId: 'session-a', sessionToken: 'synthetic-token', clientEncryptionPublicKey: 'client-ecdh', clientSigningPublicKey: 'client-signing', serverEncryptionPublicKey: 'server-ecdh' };
function makeProof(overrides = {}) {
  const transcript = { protocol: 'aglit-bootstrap-v2', ...expected, sessionToken: undefined,
    sessionTokenHash: createHash('sha256').update(expected.sessionToken).digest('hex'), issuedAt: Date.now(), expiresAt: Date.now() + 120_000, ...overrides };
  return { version: 2, identityPublicKey: publicKey.toString('base64'), transcript,
    signature: sign('sha256', identity.deviceIdentityProofData(transcript), rsa.privateKey).toString('base64') };
}
function verifier(store = new Map()) {
  const module = load('./mobileDeviceIdentity.ts', { sha256: hash, forge: {}, SecureStore: {},
    normalizeDeviceFingerprint: identity.normalizeDeviceFingerprint, verifyDeviceIdentityProof: identity.verifyDeviceIdentityProof });
  const verify = module.createMobileDeviceIdentityVerifier({ getItemAsync: async k => store.get(k) ?? null, setItemAsync: async (k, v) => { store.set(k, v); } },
    (proof, expected, pin) => identity.verifyDeviceIdentityProof(proof, expected, pin));
  return { verify, store };
}

test('native identity rejects unknown trust, accepts explicit full fingerprint, then verifies pinned reconnect and rotation', async () => {
  const { verify, store } = verifier();
  const input = { accountId: 'account@example.invalid', expected, proof: makeProof(), isScopeCurrent: () => true };
  await assert.rejects(() => verify(input), /fingerprint verification/);
  assert.equal(store.size, 0);
  await assert.rejects(() => verify({ ...input, identityVerifiedByUser: true, verifiedIdentityFingerprint: 'short' }), /fingerprint verification/);
  assert.equal(await verify({ ...input, identityVerifiedByUser: true, verifiedIdentityFingerprint: fingerprint }), fingerprint);
  assert.equal(store.size, 1);
  assert.equal(await verify(input), fingerprint);
  const changed = { ...expected, sessionId: 'session-b', serverEncryptionPublicKey: 'rotated-ecdh' };
  assert.equal(await verify({ ...input, expected: changed, proof: makeProof(changed) }), fingerprint);
  for (const field of ['sessionId', 'sessionToken', 'clientEncryptionPublicKey', 'clientSigningPublicKey', 'serverEncryptionPublicKey']) {
    await assert.rejects(() => verify({ ...input, expected: { ...expected, [field]: 'substituted' } }), /verification failed/);
  }
  await assert.rejects(() => verify({ ...input, proof: { ...input.proof, signature: Buffer.alloc(256).toString('base64') } }), /Invalid remote device identity signature/);
  await assert.rejects(() => verify({ ...input, proof: makeProof({ expiresAt: Date.now() - 1 }) }), /verification failed/);
  await assert.rejects(() => verify({ ...input, accountId: 'other-account@example.invalid' }), /fingerprint verification/);
  // Explicitly trusting the same target fingerprint in another account cannot
  // replay its previous bootstrap, even when native client keys are unchanged.
  await assert.rejects(() => verify({ ...input, accountId: 'other-account@example.invalid',
    identityVerifiedByUser: true, verifiedIdentityFingerprint: fingerprint }), /verification failed/);
  await assert.rejects(() => verify({ ...input, proof: makeProof({ authenticatedEmail: 'other-account@example.invalid' }) }), /verification failed/);
});

test('native identity never persists trust after account/device scope changes while verification is pending', async () => {
  const { verify, store } = verifier();
  await assert.rejects(() => verify({ accountId: 'account@example.invalid', expected, proof: makeProof(),
    identityVerifiedByUser: true, verifiedIdentityFingerprint: fingerprint, isScopeCurrent: () => false }), /scope_mismatch/);
  assert.equal(store.size, 0);
});


test('shared native response decoder rejects reflected requests, other request nonces, forged status and reuse', async () => {
  const key = new Uint8Array(32).fill(5);
  const seal = frame => common.encryptRemoteSessionPayload(frame, key, n => new Uint8Array(n).fill(4));
  const response = seal(channel.bindRemoteResponse({ success: true }, nonce));
  const decoder = common.createRemoteSessionResponseDecoder(key, nonce);
  assert.equal(decoder(response).success, true);
  assert.throws(() => decoder(response), /already consumed/);
  assert.throws(() => common.createRemoteSessionResponseDecoder(key, 'different_nonce_12345')(response), /authentication failed/);
  assert.throws(() => common.createRemoteSessionResponseDecoder(key, nonce)(response, 401), /authentication failed/);
  const reflected = seal({ ...channel.bindRemoteResponse({ success: true }, nonce), direction: 'request' });
  assert.throws(() => common.createRemoteSessionResponseDecoder(key, nonce)(reflected), /authentication failed/);
  const oldResponse = seal({ success: true });
  assert.throws(() => common.createRemoteSessionResponseDecoder(key, nonce)(oldResponse), /authentication failed/);
  await assert.rejects(() => common.readRemoteSessionJsonResponse(new Response(null, { status: 204 }), common.createRemoteSessionResponseDecoder(key, nonce)), /Encrypted remote response required/);
});

test('native requester retains one decoder per concurrent response instead of mutable current key state', async () => {
  const waiters = [];
  const requesterModule = load('../lib/mobileRemoteRuntimeRequest.ts', { isRemoteSessionSetupRequiredReason: () => false,
    fetch: (url, init) => new Promise(resolve => waiters.push({ url, init, resolve })), Response });
  let number = 0;
  const requester = requesterModule.createMobileRemoteRuntimeRequester({ client: {},
    prepareRemoteSessionRequest() { const id = ++number; return { headers: {}, jsonBody: {}, decryptResponse: () => ({ id }) }; },
    parseRemoteJsonResponse: common.readRemoteSessionJsonResponse, refreshAccessTokenSafely: async () => {},
  });
  const one = requester.requestJson(path), two = requester.requestJson(path);
  const envelope = JSON.stringify({ _aglitEncrypted: true, algorithm: 'AES-256-GCM', nonce: 'test', ciphertext: 'test' });
  waiters[1].resolve(new Response(envelope)); waiters[0].resolve(new Response(envelope));
  assert.equal((await one).data.id, 1); assert.equal((await two).data.id, 2);
});

test('native authentication recovery consumes a bound error once and ignores unauthenticated reason metadata', async () => {
  const reasons = [];
  const requesterModule = load('../lib/mobileRemoteRuntimeRequest.ts', {
    isRemoteSessionSetupRequiredReason: reason => ['expired', 'invalid_session', 'signing_key_missing'].includes(reason),
    fetch: async () => new Response('{"reason":"signing_key_missing","serverPublicKey":"attacker"}', { status: 401 }), Response,
  });
  const requester = requesterModule.createMobileRemoteRuntimeRequester({ client: {},
    prepareRemoteSessionRequest: () => ({ headers: {}, jsonBody: {} }),
    parseRemoteJsonResponse: common.readRemoteSessionJsonResponse,
    refreshAccessTokenSafely: async () => { throw new Error('must repair verified device first'); },
    repairRemoteSessionAuth: async reason => { reasons.push(reason); return false; },
  });
  const response = await requester.request(path);
  assert.deepEqual(reasons, ['invalid_session']);
  assert.equal((await requester.parseResponse(response)).serverPublicKey, undefined);

  let decoded = 0;
  const encryptedModule = load('../lib/mobileRemoteRuntimeRequest.ts', {
    isRemoteSessionSetupRequiredReason: reason => reason === 'expired', Response,
    fetch: async () => new Response('{"_aglitEncrypted":true,"algorithm":"AES-256-GCM","nonce":"synthetic","ciphertext":"synthetic"}', { status: 401 }),
  });
  const bound = encryptedModule.createMobileRemoteRuntimeRequester({ client: {},
    prepareRemoteSessionRequest: () => ({ headers: {}, jsonBody: {}, decryptResponse: () => { decoded++; return { reason: 'expired' }; } }),
    parseRemoteJsonResponse: common.readRemoteSessionJsonResponse,
    refreshAccessTokenSafely: async () => {}, repairRemoteSessionAuth: async () => false,
  });
  const error = await bound.request(path);
  assert.equal((await bound.parseResponse(error)).reason, 'expired');
  assert.equal(decoded, 1);
});
