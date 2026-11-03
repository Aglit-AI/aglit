const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, source, pairing, sessionCrypto, authFixture } = require('./remote-device-pairing.fixture.cjs');

const enrollment = source('packages/desktop-app/api/src/services/remote/remote-client-enrollment.ts');
const { remoteRequestProofData } = source('packages/crypto/src/request-proof.ts');
const publicKey = profile => crypto.createPublicKey(fs.readFileSync(path.join(profile, 'app-rsa-key.pem')))
  .export({ type: 'spki', format: 'pem' });
const clientContext = f => ({ userEmail: f.binding.authenticatedEmail,
  deviceFingerprint: f.service.computeDeviceFingerprint(f.binding.authenticatedEmail, 'fixture-UA', f.binding.clientInstanceId),
  signingPublicKey: f.binding.clientSigningPublicKey, signingKeyAlgorithm: 'Ed25519',
  encryptionPublicKey: f.binding.clientEncryptionPublicKey, encryptionKeyAlgorithm: 'ECDH-P256' });

test('two local HTTP peers: one code, offline issuer, encrypted receiver, restart and revocation', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'local-peer-a'; b.binding.deviceId = 'local-peer-b';
  const team = { teamId: 'local-team', computers: [a, b].map(f => ({ deviceId: f.binding.deviceId,
    publicKey: publicKey(f.storage.userDataPath) })) };
  const bearer = crypto.randomBytes(32).toString('hex');
  const servers = [];
  const open = async f => {
    const server = http.createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${bearer}`) { res.writeHead(401).end(); return; }
      try {
        let text = ''; for await (const chunk of req) { text += chunk; if (text.length > 100000) throw Error('Bounded request required'); }
        const body = text ? JSON.parse(text) : {};
        let result;
        if (req.method === 'GET') { await f.init(); result = { challengeId: f.binding.challengeId }; }
        else if (body.pairing?.stage === 'start') result = await f.start(body.pairing.message);
        else if (body.pairing?.stage === 'finish') {
          const paired = await f.finish(body.pairing.exchangeId, body.pairing.message);
          if (!paired.success) throw Error('Pairing failed');
          const certificate = await enrollment.issueClientEnrollment({ profile: f.storage.userDataPath,
            deviceId: f.binding.deviceId, account: f.binding.authenticatedEmail, team,
            clientInstanceId: f.binding.clientInstanceId, signingPublicKey: f.binding.clientSigningPublicKey,
            signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: f.binding.clientEncryptionPublicKey });
          result = { ...paired, certificate };
        } else {
          const certificate = await enrollment.verifyEnrollmentRequest({ profile: f.storage.userDataPath,
            deviceId: f.binding.deviceId, account: a.binding.authenticatedEmail, team, request: body.enrollment });
          result = await f.service.createSessionForEnrolledDevice(clientContext(a), certificate.issuedAt);
        }
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result));
      } catch { res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ authenticated: false })); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return { server, url: `http://127.0.0.1:${server.address().port}/auth` };
  };
  context.after(async () => { for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } });
  const call = async (url, body) => {
    const response = await fetch(url, { method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, payload: await response.json() };
  };
  const first = await open(a), second = await open(b);
  await call(first.url);
  const client = await pairing.startDevicePairingClient(a.code(), a.binding);
  const start = await call(first.url, { pairing: { stage: 'start', message: client.message } });
  const proof = client.finish(start.payload.message);
  const paired = await call(first.url, { pairing: { stage: 'finish', exchangeId: start.payload.exchangeId, message: proof.message } });
  assert.equal(paired.status, 200); assert.ok(paired.payload.certificate);
  first.server.closeAllConnections(); await new Promise(resolve => first.server.close(resolve));
  const certificate = paired.payload.certificate;
  const request = async (overrides = {}) => {
    const value = { ...certificate, ...overrides }, nonce = crypto.randomUUID(), timestamp = String(Date.now());
    const data = await remoteRequestProofData({ certificate: value, targetDeviceId: b.binding.deviceId }, nonce,
      { version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: value.signature });
    return { enrollment: { certificate: value, proof: { timestamp, nonce,
      signature: crypto.sign(null, Buffer.from(data), a.signing.privateKey).toString('base64') } } };
  };
  const carried = await request(), accepted = await call(second.url, carried);
  assert.equal(accepted.status, 200); assert.equal(accepted.payload.success, true);
  assert.equal((await call(second.url, carried)).status, 401, 'replay fails');
  assert.equal((await call(second.url, await request({ account: 'attacker@example.test' }))).status, 401);
  const jwk = a.encryption.privateKey.export({ format: 'jwk' });
  const aes = sessionCrypto.deriveRemoteSessionAesKeyFromEcdh({ privateKeyBase64: Buffer.from(jwk.d, 'base64url').toString('base64'),
    serverPublicKeyBase64: accepted.payload.serverEncryptionPublicKey });
  const receiverKey = (await b.service.getEncryptionContext(accepted.payload.session.sessionId)).key;
  const encrypted = sessionCrypto.encryptRemoteSessionPayload({ message: 'private local registration' }, aes, n => crypto.randomBytes(n));
  assert.equal(sessionCrypto.decryptRemoteSessionPayload(receiverKey, encrypted).message, 'private local registration');
  await b.service.revokeSession(a.binding.authenticatedEmail, accepted.payload.session.sessionId);
  clearInterval(b.service.nonceCleanupTimer);
  b.service = new b.service.constructor(b.storage);
  context.after(() => clearInterval(b.service.nonceCleanupTimer));
  assert.equal((await call(second.url, await request())).status, 401, 'revocation survives service restart and session cleanup');
});

test('no team enrollment means no delegated enrollment authority', async context => {
  const f = fixture(context);
  const certificate = await enrollment.issueClientEnrollment({ profile: f.storage.userDataPath,
    deviceId: f.binding.deviceId, account: f.binding.authenticatedEmail, team: null,
    clientInstanceId: f.binding.clientInstanceId, signingPublicKey: f.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: f.binding.clientEncryptionPublicKey });
  assert.equal(certificate, null);
});

test('production auth handler issues only after PAKE and admits the exact signed client on a trusted peer', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'handler-peer-a'; b.binding.deviceId = 'handler-peer-b';
  a.binding.authenticatedEmail = b.binding.authenticatedEmail = 'owner@aglit.ai';
  const team = { teamId: 'local-team', computers: [a, b].map(f => ({ deviceId: f.binding.deviceId,
    publicKey: publicKey(f.storage.userDataPath) })) };
  const first = authFixture(a, { team }), second = authFixture(b, { team });
  await a.init();
  const body = { deviceId: a.binding.deviceId, challengeId: a.binding.challengeId,
    clientInstanceId: a.binding.clientInstanceId, signingPublicKey: a.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: a.binding.clientEncryptionPublicKey,
    encryptionKeyAlgorithm: 'ECDH-P256' };
  const client = await pairing.startDevicePairingClient(a.code(), a.binding);
  const start = await first({ ...body, pairing: { version: 1, stage: 'start', message: client.message } });
  assert.equal(start.payload.clientEnrollment, undefined);
  const finish = client.finish(start.payload.pairing.message);
  const paired = await first({ ...body, pairing: { version: 1, stage: 'finish',
    exchangeId: start.payload.pairing.exchangeId, message: finish.message } });
  assert.equal(paired.status, 200); assert.ok(paired.payload.clientEnrollment);
  const certificate = paired.payload.clientEnrollment;
  const nonce = crypto.randomUUID(), timestamp = String(Date.now());
  const data = await remoteRequestProofData({ certificate, targetDeviceId: b.binding.deviceId }, nonce,
    { version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature });
  const { challengeId, ...enrolledBody } = body;
  const request = { ...enrolledBody, deviceId: b.binding.deviceId,
    enrollment: { certificate, proof: { timestamp, nonce,
      signature: crypto.sign(null, Buffer.from(data), a.signing.privateKey).toString('base64') } } };
  assert.equal((await second(request, 'attacker@aglit.ai')).status, 401);
  const accepted = await second(request);
  assert.equal(accepted.status, 200); assert.equal(accepted.payload.authenticated, true);
  assert.equal(accepted.payload.deviceIdentityProof.transcript.deviceId, b.binding.deviceId);
  assert.equal((await second(request)).status, 401);
});

test('new client fingerprints and a runtime restart cannot reset the account code-guess budget', async context => {
  const f = fixture(context);
  for (let attempt = 0; attempt < 6; attempt++) {
    f.binding.clientInstanceId = `separate-client-${attempt}`;
    await f.init();
    const client = await pairing.startDevicePairingClient(f.code(), f.binding);
    await f.start(client.message);
  }
  clearInterval(f.service.nonceCleanupTimer);
  f.service = new f.service.constructor(f.storage);
  context.after(() => clearInterval(f.service.nonceCleanupTimer));
  f.binding.clientInstanceId = 'another-client-after-restart';
  const challenge = await f.service.ensurePendingChallenge({ userEmail: f.binding.authenticatedEmail,
    deviceFingerprint: f.service.computeDeviceFingerprint(f.binding.authenticatedEmail, 'fixture-UA', f.binding.clientInstanceId) });
  f.binding.challengeId = challenge.challengeId;
  const code = f.service.challenges.get(challenge.challengeId).code;
  const client = await pairing.startDevicePairingClient(code, f.binding);
  await assert.rejects(f.service.beginDevicePairing(f.binding, client.message, 'fixture-UA'), /attempt limit/);
});
