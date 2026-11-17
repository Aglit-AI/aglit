const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, installBrowserStorage, expected, pairedPayload, pairing, browser } = require('./remote-device-pairing.fixture.cjs');

test('one code establishes the real identity and key-bound session without a fingerprint dialog; subsequent bootstrap reuses the pin', async context => {
  const pins = installBrowserStorage(context), f = fixture(context); await f.init();
  const payload = await pairedPayload(f);
  assert.equal(pins.size, 0);
  const verified = await browser.verifyRemoteBootstrapIdentity(payload, expected(f, payload));
  assert.equal(verified.identityVerifiedByUser, true);
  assert.equal(pins.size, 1);
  assert.equal((await browser.verifyRemoteBootstrapIdentity(payload, expected(f, payload))).verifiedIdentityFingerprint, verified.verifiedIdentityFingerprint);
  assert.equal((await f.service.validateSessionToken({ userEmail: f.binding.authenticatedEmail, sessionToken: payload.sessionToken })).session.status, 'active');
});

test('wrong code and substituted account/device/client keys fail PAKE mutual authentication', async context => {
  const f = fixture(context); await f.init();
  const wrong = await pairing.startDevicePairingClient(f.code() === '111111' ? '222222' : '111111', f.binding);
  const response = await f.start(wrong.message);
  assert.throws(() => wrong.finish(response.message));
  for (const field of ['authenticatedEmail', 'deviceId', 'clientSigningPublicKey', 'clientEncryptionPublicKey', 'clientInstanceId']) {
    const client = await pairing.startDevicePairingClient(f.code(), { ...f.binding, [field]: field === 'authenticatedEmail' ? 'other@example.com' : 'substituted' });
    const server = await f.start(client.message);
    assert.throws(() => client.finish(server.message), field);
  }
  assert.equal(f.service.sessions.size, 0);
  const extra = await pairing.startDevicePairingClient(f.code(), f.binding);
  await assert.rejects(f.start(extra.message), /unavailable/);
});

test('finish is one-use; altered binding, reset, expiration and restart cannot mint a session', async context => {
  const f = fixture(context); await f.init();
  const client = await pairing.startDevicePairingClient(f.code(), f.binding);
  const start = await f.start(client.message), finish = client.finish(start.message);
  await assert.rejects(f.finish(start.exchangeId, finish.message, { ...f.binding, clientInstanceId: 'other' }), /verification failed/);
  await assert.rejects(f.finish(start.exchangeId, finish.message), /unavailable/);
  for (const invalidate of [() => { f.service.challenges.get(f.binding.challengeId).status = 'revoked'; },
    () => { f.service.pairingExchanges.get(f.binding.challengeId).expiresAt = 0; },
    () => { f.service.pairingExchanges.clear(); }]) {
    await f.service.ensurePendingChallenge({ userEmail: f.binding.authenticatedEmail,
      deviceFingerprint: f.service.computeDeviceFingerprint(f.binding.authenticatedEmail, 'fixture-UA', f.binding.clientInstanceId) }, { reset: true }).then(challenge => {
        f.binding.challengeId = challenge.challengeId;
      });
    const code = f.service.challenges.get(f.binding.challengeId).code;
    const c = await pairing.startDevicePairingClient(code, f.binding), s = await f.start(c.message), proof = c.finish(s.message);
    invalidate();
    await assert.rejects(f.finish(s.exchangeId, proof.message));
  }
  assert.equal(f.service.sessions.size, 0);
});

test('abandoned attempts are bounded and plaintext code downgrade is rejected', async context => {
  const f = fixture(context); await f.init();
  for (let i = 0; i < 6; i++) { const c = await pairing.startDevicePairingClient(f.code(), f.binding); await f.start(c.message); }
  const c = await pairing.startDevicePairingClient(f.code(), f.binding);
  await assert.rejects(f.start(c.message), /unavailable/);
  const result = await f.service.verifyChallenge({ challengeId: f.binding.challengeId, code: f.code(),
    userEmail: f.binding.authenticatedEmail, signingPublicKey: f.binding.clientSigningPublicKey,
    encryptionPublicKey: f.binding.clientEncryptionPublicKey });
  assert.equal(result.success, false);
  assert.equal(f.service.sessions.size, 0);
});

test('a finish proof cannot be replayed concurrently', async context => {
  const f = fixture(context); await f.init();
  const c = await pairing.startDevicePairingClient(f.code(), f.binding), s = await f.start(c.message), proof = c.finish(s.message);
  const outcomes = await Promise.allSettled([f.finish(s.exchangeId, proof.message), f.finish(s.exchangeId, proof.message)]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.service.sessions.size, 1);
});

test('tampered bootstrap identity/session/account/server key is rejected before pinning', async context => {
  const pins = installBrowserStorage(context);
  for (const mutate of [p => { p.devicePairingProof.confirmation = '0'.repeat(64); },
    p => { p.deviceIdentityProof.identityPublicKey = Buffer.from('substitute').toString('base64'); },
    p => { p.deviceIdentityProof.transcript.authenticatedEmail = 'other@example.com'; },
    p => { p.deviceIdentityProof.transcript.deviceId = 'other'; },
    p => { p.serverEncryptionPublicKey = 'substitute'; }, p => { p.sessionToken = 'substitute'; }]) {
    const f = fixture(context); await f.init();
    const payload = await pairedPayload(f, p => { mutate(p); return p; });
    await assert.rejects(browser.verifyRemoteBootstrapIdentity(payload, expected(f, payload)));
    assert.equal(pins.size, 0);
  }
});

test('valid PAKE cannot silently replace an existing device pin', async context => {
  const pins = installBrowserStorage(context), f = fixture(context); await f.init();
  const payload = await pairedPayload(f), scope = expected(f, payload);
  pins.set(browser.pinKey(f.binding.deviceId, scope.identityScope), 'a'.repeat(64));
  await assert.rejects(browser.verifyRemoteBootstrapIdentity(payload, scope), /identity changed/);
  assert.equal(pins.get(browser.pinKey(f.binding.deviceId, scope.identityScope)), 'a'.repeat(64));
});

test('replacing a pinned computer requires its exact fingerprint and a fresh code', async context => {
  const pins = installBrowserStorage(context);
  for (const approve of [false, true]) {
    const f = fixture(context);
    await f.init();
    const payload = await pairedPayload(f);
    const scope = expected(f, payload);
    const pin = browser.pinKey(f.binding.deviceId, scope.identityScope);
    const oldFingerprint = 'a'.repeat(64);
    const publicKey = Buffer.from(payload.deviceIdentityProof.identityPublicKey, 'base64');
    const newFingerprint = require('node:crypto').createHash('sha256').update(publicKey).digest('hex');
    pins.set(pin, oldFingerprint);

    if (!approve) {
      await assert.rejects(browser.verifyRemoteBootstrapIdentity(payload, scope, undefined, 'b'.repeat(64)), /fingerprint does not match/);
      await assert.rejects(browser.verifyRemoteBootstrapIdentity(payload, scope, undefined, newFingerprint), /fresh approval code/);
      assert.equal(pins.get(pin), oldFingerprint);
      continue;
    }
    const verified = await browser.verifyRemoteBootstrapIdentity(payload, scope, undefined, newFingerprint);
    assert.equal(verified.identityVerifiedByUser, true);
    assert.equal(pins.get(pin), oldFingerprint);
    verified.commitReplacement();
    assert.equal(pins.get(pin), newFingerprint);
  }
});

test('actual auth handler denies forged principals, unknown inputs and wrong targets before side effects; pairs and signs the accepted session', async context => {
  const { authFixture, browser } = require('./remote-device-pairing.fixture.cjs');
  installBrowserStorage(context);
  const f = fixture(context); await f.init();
  const invoke = authFixture(f);
  const body = { challengeId: f.binding.challengeId, clientInstanceId: f.binding.clientInstanceId,
    signingPublicKey: f.binding.clientSigningPublicKey, signingKeyAlgorithm: 'Ed25519',
    encryptionPublicKey: f.binding.clientEncryptionPublicKey, encryptionKeyAlgorithm: 'ECDH-P256' };
  const client = await pairing.startDevicePairingClient(f.code(), f.binding);
  const start = { ...body, pairing: { version: 1, stage: 'start', message: client.message } };
  assert.equal((await invoke(start, null)).status, 401);
  assert.equal((await invoke({ ...start, unexpected: 'ignored?' })).status, 400);
  assert.equal((await invoke(start, undefined, 'other-computer')).status, 403);
  assert.equal(f.service.challenges.get(f.binding.challengeId).attempts, 0);
  const payload = await browser.authenticateRemoteDevicePairing({ code: f.code(), binding: f.binding,
    request: async pairing => {
      const response = await invoke({ ...body, pairing });
      assert.equal(response.status, 200);
      return response.payload;
    } });
  for (const field of ['pairingKey', 'sessionKey', 'serverLoginState', 'clientLoginState', 'password', 'code']) assert.equal(Object.hasOwn(payload, field), false);
  const verified = await browser.verifyRemoteBootstrapIdentity(payload, expected(f, payload));
  assert.match(verified.verifiedIdentityFingerprint, /^[a-f0-9]{64}$/);
});

test('attempt limits and plaintext downgrade protection survive an actual service reload', async context => {
  const f = fixture(context); await f.init();
  for (let index = 0; index < 6; index++) { const c = await pairing.startDevicePairingClient(f.code(), f.binding); await f.start(c.message); }
  const reloaded = new f.service.constructor(f.storage);
  context.after(() => clearInterval(reloaded.nonceCleanupTimer));
  const c = await pairing.startDevicePairingClient(f.code(), f.binding);
  await assert.rejects(reloaded.beginDevicePairing(f.binding, c.message, 'fixture-UA'), /unavailable/);
  const result = await reloaded.verifyChallenge({ challengeId: f.binding.challengeId, code: f.code(),
    userEmail: f.binding.authenticatedEmail, encryptionPublicKey: f.binding.clientEncryptionPublicKey });
  assert.equal(result.success, false);
  assert.equal(reloaded.sessions.size, 0);
});

test('pairing never accepts a legacy authenticated response as a downgrade', async context => {
  const f = fixture(context); await f.init();
  await assert.rejects(browser.authenticateRemoteDevicePairing({ code: f.code(), binding: f.binding,
    request: async () => ({ authenticated: true }) }), /cannot fall back/);
});

test('unpinned clients require pairing instead of manual fingerprint entry', async context => {
  installBrowserStorage(context);
  const f = fixture(context); await f.init();
  const payload = structuredClone(await pairedPayload(f)); // Remote claims cannot reproduce local PAKE state.
  await assert.rejects(browser.verifyRemoteBootstrapIdentity(payload, expected(f, payload)), error =>
    error.code === 'device_pairing_required' && error.status === 401);
});

test('identity pairing bypasses legacy session reuse, works with recurring 2FA disabled and never resets the code while polling', async context => {
  const { authFixture } = require('./remote-device-pairing.fixture.cjs');
  const f = fixture(context); f.binding.authenticatedEmail = 'owner@aglit.ai'; await f.init();
  await f.service.createSessionForAuthenticatedDevice({ userEmail: f.binding.authenticatedEmail,
    deviceFingerprint: f.service.computeDeviceFingerprint(f.binding.authenticatedEmail, 'fixture-UA', f.binding.clientInstanceId),
    encryptionPublicKey: f.binding.clientEncryptionPublicKey, signingPublicKey: f.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519' });
  const invoke = authFixture(f, { twoFactorRequired: false });
  assert.equal((await invoke({}, undefined, undefined, { method: 'GET' })).payload.authenticated, true);
  for (let index = 0; index < 2; index++) {
    const response = await invoke({}, undefined, undefined, { method: 'GET', query: { pairDevice: '1' } });
    assert.equal(response.status, 200);
    assert.equal(response.payload.authenticated, false);
    assert.equal(response.payload.requiresTwoFactor, true);
    assert.equal(response.payload.challenge.challengeId, f.binding.challengeId);
    assert.equal(f.service.challenges.get(f.binding.challengeId).code, f.code());
  }
  assert.equal((await invoke({}, null, undefined, { method: 'GET', query: { pairDevice: '1' } })).status, 403);
});

test('paired client and target derive the same E2E key and reject modified ciphertext', async context => {
  const { sessionCrypto } = require('./remote-device-pairing.fixture.cjs');
  installBrowserStorage(context);
  const f = fixture(context); await f.init();
  const payload = await pairedPayload(f);
  await browser.verifyRemoteBootstrapIdentity(payload, expected(f, payload));
  const key = sessionCrypto.deriveRemoteSessionAesKeyFromEcdh({
    privateKeyBase64: Buffer.from(f.encryption.privateKey.export({ format: 'jwk' }).d, 'base64url').toString('base64'),
    serverPublicKeyBase64: payload.serverEncryptionPublicKey });
  const target = await f.service.getEncryptionContext(payload.sessionId);
  assert.deepEqual(Buffer.from(key), target.key);
  const envelope = sessionCrypto.encryptRemoteSessionPayload({ message: 'encrypted acceptance' }, key, length => require('node:crypto').randomBytes(length));
  assert.deepEqual(sessionCrypto.decryptRemoteSessionPayload(target.key, envelope), { message: 'encrypted acceptance' });
  assert.throws(() => sessionCrypto.decryptRemoteSessionPayload(new Uint8Array(32), envelope));
});
