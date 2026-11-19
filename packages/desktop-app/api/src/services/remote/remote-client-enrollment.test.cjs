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

test('a fresh browser tab recovers approved team identity without changing an established selection', async context => {
  const { installBrowserStorage, browser } = require('./remote-device-pairing.fixture.cjs');
  const values = installBrowserStorage(context), a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'browser-issuer'; b.binding.deviceId = 'browser-peer';
  const team = { teamId: 'browser-team', computers: [a, b].map(f => ({ deviceId: f.binding.deviceId,
    publicKey: publicKey(f.storage.userDataPath) })) };
  const certificate = await enrollment.issueClientEnrollment({ profile: a.storage.userDataPath,
    deviceId: a.binding.deviceId, account: a.binding.authenticatedEmail, team,
    clientInstanceId: a.binding.clientInstanceId, signingPublicKey: a.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: a.binding.clientEncryptionPublicKey });
  const cacheKey = 'aglit.client-enrollment.v1:' + encodeURIComponent(a.binding.authenticatedEmail);
  const pin = browser.pinKey(a.binding.deviceId, JSON.stringify([a.binding.authenticatedEmail, a.binding.deviceId]));
  const fingerprint = crypto.createHash('sha256').update(Buffer.from(certificate.issuerPublicKey, 'base64')).digest('hex');
  values.set(cacheKey, JSON.stringify([certificate]));
  assert.equal(browser.readRemoteEnrollmentClientId(a.binding.authenticatedEmail, 'unapproved-browser'), null,
    'an unpaired issuer cannot select browser identity');
  values.set(pin, fingerprint);
  assert.equal(browser.readRemoteEnrollmentClientId(a.binding.authenticatedEmail, 'unapproved-browser'), certificate.clientInstanceId);
  assert.equal(browser.readRemoteEnrollmentClientId('other@example.test'), null, 'account isolation');
  const newer = { ...certificate, clientInstanceId: 'another-approved-tab' };
  values.set(cacheKey, JSON.stringify([newer, certificate]));
  assert.equal(browser.readRemoteEnrollmentClientId(a.binding.authenticatedEmail, certificate.clientInstanceId), certificate.clientInstanceId,
    'refreshes in other tabs cannot replace a selected identity');
  values.set(cacheKey, JSON.stringify([{ ...certificate, issuedAt: Date.now() - 2592000001, expiresAt: Date.now() - 1 }]));
  assert.equal(browser.readRemoteEnrollmentClientId(a.binding.authenticatedEmail), null, 'expired approval cannot be recovered');
  values.delete(cacheKey);
  assert.equal(browser.readRemoteEnrollmentClientId(a.binding.authenticatedEmail), null, 'cleared enrollment is not recreated');
});

test('scoped peer requests can reuse another tab’s local keys only with its verified targeting certificate', async context => {
  const { installBrowserStorage, browser } = require('./remote-device-pairing.fixture.cjs');
  const storage = installBrowserStorage(context), a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'peer-key-issuer'; b.binding.deviceId = 'peer-key-target';
  const account = a.binding.authenticatedEmail, clientId = 'approved-tab';
  const team = { teamId: 'peer-key-team', computers: [a, b].map(f => ({
    deviceId: f.binding.deviceId, publicKey: publicKey(f.storage.userDataPath),
  })) };
  const cert = await enrollment.issueClientEnrollment({
    profile: a.storage.userDataPath, deviceId: a.binding.deviceId, team, account, clientInstanceId: clientId,
    signingPublicKey: a.binding.clientSigningPublicKey, signingKeyAlgorithm: 'Ed25519',
    encryptionPublicKey: a.binding.clientEncryptionPublicKey,
  });
  const pin = browser.pinKey(a.binding.deviceId, JSON.stringify([account, a.binding.deviceId]));
  const key = 'aglit.client-enrollment.v1:' + encodeURIComponent(account);
  const keys = { account, clientInstanceId: clientId,
    signing: { publicKeyBase64: a.binding.clientSigningPublicKey }, encryption: { publicKeyBase64: a.binding.clientEncryptionPublicKey } };
  const oldDatabase = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      const request = { result: { close() {}, transaction: () => ({ objectStore: () => ({
        get(id) {
          const response = { result: id === JSON.stringify([account, clientId]) ? keys : null };
          queueMicrotask(() => response.onsuccess());
          return response;
        },
      }) }) } };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  } });
  context.after(() => oldDatabase
    ? Object.defineProperty(globalThis, 'indexedDB', oldDatabase) : delete globalThis.indexedDB);
  storage.set(key, JSON.stringify([cert]));
  const read = (device = b.binding.deviceId, owner = account) => browser.getRemoteClientEnrollmentKeys(
    device, owner, 'selected-tab', { reuseOtherTrustedClients: true });
  assert.equal(await read(), null, 'The certificate issuer must be locally pinned');
  storage.set(pin, crypto.createHash('sha256').update(Buffer.from(cert.issuerPublicKey, 'base64')).digest('hex'));
  assert.equal(await read(), keys);
  assert.equal(await browser.getRemoteClientEnrollmentKeys(b.binding.deviceId, account, 'selected-tab'), null);
  assert.equal(await read('unknown-target'), null);
  assert.equal(await read(b.binding.deviceId, 'different@example.com'), null);
  storage.set(key, JSON.stringify([{ ...cert, signature: Buffer.alloc(256, 1).toString('base64') }]));
  assert.equal(await read(), null, 'An altered certificate must not select a local key');
});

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
  const broadcasts = [];
  const first = authFixture(a, { team, broadcast: async (_storage, certificate, recipients) =>
    broadcasts.push({ certificate, recipients }) }), second = authFixture(b, { team });
  await a.init();
  const body = { deviceId: a.binding.deviceId, challengeId: a.binding.challengeId,
    clientInstanceId: a.binding.clientInstanceId, signingPublicKey: a.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: a.binding.clientEncryptionPublicKey,
    encryptionKeyAlgorithm: 'ECDH-P256' };
  const client = await pairing.startDevicePairingClient(a.code(), a.binding);
  const start = await first({ ...body, pairing: { version: 1, stage: 'start', message: client.message } });
  assert.equal(start.payload.clientEnrollment, undefined);
  assert.equal(broadcasts.length, 0);
  const finish = client.finish(start.payload.pairing.message);
  const paired = await first({ ...body, pairing: { version: 1, stage: 'finish',
    exchangeId: start.payload.pairing.exchangeId, message: finish.message } });
  assert.equal(paired.status, 200); assert.ok(paired.payload.clientEnrollment);
  const certificate = paired.payload.clientEnrollment;
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].certificate, certificate);
  assert.equal(broadcasts[0].recipients, team);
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

test('restart recovers an exact local re-pairing and still denies revoked enrollment', async context => {
  const f = fixture(context), peer = fixture(context);
  peer.binding.deviceId = 'reapproval-peer';
  const team = { teamId: 'reapproval-team', computers: [f, peer].map(device => ({
    deviceId: device.binding.deviceId, publicKey: publicKey(device.storage.userDataPath),
  })) };
  const issue = issuer => enrollment.issueClientEnrollment({
    profile: issuer.storage.userDataPath, deviceId: issuer.binding.deviceId, team,
    account: f.binding.authenticatedEmail, clientInstanceId: f.binding.clientInstanceId,
    signingPublicKey: f.binding.clientSigningPublicKey, signingKeyAlgorithm: 'Ed25519',
    encryptionPublicKey: f.binding.clientEncryptionPublicKey,
  });
  const pair = async () => {
    await f.init();
    const client = await pairing.startDevicePairingClient(f.code(), f.binding);
    const started = await f.start(client.message);
    const result = await f.finish(started.exchangeId, client.finish(started.message).message);
    assert.equal(result.success, true);
    return { session: result.session, certificate: await issue(f) };
  };
  const connect = async certificate => {
    const targetDeviceId = f.binding.deviceId;
    const nonce = crypto.randomUUID(), timestamp = String(Date.now());
    const data = await remoteRequestProofData({ certificate, targetDeviceId }, nonce,
      { version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature });
    const verified = await enrollment.verifyEnrollmentRequest({
      profile: f.storage.userDataPath, deviceId: targetDeviceId, team, account: f.binding.authenticatedEmail,
      request: { certificate, proof: { nonce, timestamp,
        signature: crypto.sign(null, Buffer.from(data), f.signing.privateKey).toString('base64') } },
    });
    return f.service.createSessionForEnrolledDevice(clientContext(f), verified.issuedAt,
      verified.issuerDeviceId === targetDeviceId);
  };
  const first = await pair();
  const revoke = () => f.service.revokeClientKey(f.binding.authenticatedEmail, f.binding.clientSigningPublicKey,
    Date.now());
  await revoke();
  await assert.rejects(connect(first.certificate), /Device was revoked/);

  const approvedAgain = await pair();
  f.service = new f.service.constructor(f.storage);
  context.after(() => clearInterval(f.service.nonceCleanupTimer));

  await assert.rejects(connect(first.certificate), /Device was revoked/, 'the earlier grant remains revoked');
  await assert.rejects(connect(await issue(peer)), /Device was revoked/, 'a peer cannot replace local approval');
  const resumed = await connect(approvedAgain.certificate);
  assert.equal(resumed.session.sessionId, approvedAgain.session.sessionId);
  assert.equal(resumed.serverEncryptionPublicKey, approvedAgain.session.encryptionServerPublicKey);

  await revoke();
  await assert.rejects(connect(approvedAgain.certificate), /Device was revoked/);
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

test('team broadcast uses sealed employee transport, excludes outsiders and tolerates offline peers', async context => {
  const a = fixture(context), b = fixture(context), offline = fixture(context);
  a.binding.deviceId = 'broadcast-a'; b.binding.deviceId = 'broadcast-b'; offline.binding.deviceId = 'broadcast-offline';
  const team = { teamId: 'team-a', computers: [a, b, offline].map(f => ({ deviceId: f.binding.deviceId,
    publicKey: publicKey(f.storage.userDataPath) })) };
  const transport = source('packages/crypto/src/managed-device-request.ts');
  const { broadcastClientEnrollment } = source('packages/desktop-app/api/src/services/remote/team-enrollment-broadcast.ts', {
    '@aglit-ai/crypto/managed-device-request': transport,
    '../../config/remote-config': { getPublicApiBaseUrl: () => 'https://relay.invalid' },
  });
  const certificate = await enrollment.issueClientEnrollment({ profile: a.storage.userDataPath,
    deviceId: a.binding.deviceId, account: a.binding.authenticatedEmail, team,
    clientInstanceId: a.binding.clientInstanceId, signingPublicKey: a.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: a.binding.clientEncryptionPublicKey });
  const destinations = [];
  const result = await broadcastClientEnrollment(a.storage, certificate, team, async (url, init) => {
    const envelope = JSON.parse(init.body);
    destinations.push(envelope.targetDeviceId);
    assert.equal(url.pathname, '/remote-access/api/teams/team-a/enrollment-broadcast');
    assert.equal(envelope.employeeId, `team:team-a:${envelope.targetDeviceId}`);
    assert.equal(init.body.includes(certificate.account), false);
    assert.equal(init.body.includes(certificate.signingPublicKey), false);
    if (envelope.targetDeviceId === offline.binding.deviceId) throw Error('Peer is offline');
    const opened = transport.openManagedDeviceEnvelope(envelope,
      fs.readFileSync(path.join(b.storage.userDataPath, 'app-rsa-key.pem'), 'utf8'),
      { method: 'POST', path: url.pathname });
    assert.deepEqual(JSON.parse(JSON.stringify(opened.payload)), JSON.parse(JSON.stringify({ type: 'client_enrollment', certificate })));
    return Response.json(opened.response({ accepted: true }, 200));
  });
  assert.deepEqual(destinations.sort(), [b.binding.deviceId, offline.binding.deviceId].sort());
  assert.equal(result.delivered, 1); assert.equal(result.deferred, 1);
  await assert.rejects(broadcastClientEnrollment(a.storage, certificate, { ...team, teamId: 'other-team' }), /scope changed/);
});

test('moving an issuer removes delegated team authority without deleting an established client pin', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'move-a'; b.binding.deviceId = 'move-b';
  const team = { teamId: 'old-team', computers: [a, b].map(f => ({ deviceId: f.binding.deviceId,
    publicKey: publicKey(f.storage.userDataPath) })) };
  const certificate = await enrollment.issueClientEnrollment({ profile: a.storage.userDataPath,
    deviceId: a.binding.deviceId, account: a.binding.authenticatedEmail, team,
    clientInstanceId: a.binding.clientInstanceId, signingPublicKey: a.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: a.binding.clientEncryptionPublicKey });
  const { installBrowserStorage, browser } = require('./remote-device-pairing.fixture.cjs');
  const pins = installBrowserStorage(context);
  const pin = browser.pinKey(a.binding.deviceId, JSON.stringify([a.binding.authenticatedEmail, a.binding.deviceId]));
  const fingerprint = crypto.createHash('sha256').update(crypto.createPublicKey(publicKey(a.storage.userDataPath))
    .export({ type: 'spki', format: 'der' })).digest('hex');
  pins.set(pin, fingerprint);
  const nonce = crypto.randomUUID(), timestamp = String(Date.now());
  const data = await remoteRequestProofData({ certificate, targetDeviceId: b.binding.deviceId }, nonce,
    { version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature });
  const request = { certificate, proof: { timestamp, nonce,
    signature: crypto.sign(null, Buffer.from(data), a.signing.privateKey).toString('base64') } };
  await assert.rejects(enrollment.verifyEnrollmentRequest({ profile: b.storage.userDataPath,
    deviceId: b.binding.deviceId, account: a.binding.authenticatedEmail,
    team: { ...team, computers: team.computers.filter(peer => peer.deviceId !== a.binding.deviceId) }, request }), /not locally trusted/);
  await assert.rejects(enrollment.verifyEnrollmentRequest({ profile: b.storage.userDataPath,
    deviceId: b.binding.deviceId, account: a.binding.authenticatedEmail,
    team: { ...team, teamId: 'new-team' }, request }), /not locally trusted/);
  assert.equal(pins.get(pin), fingerprint);
});

test('team relay rejects cross-team routing and removed recipients before forwarding', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'relay-a'; b.binding.deviceId = 'relay-b';
  const identities = new Map([a, b].map(f => [f.binding.deviceId, publicKey(f.storage.userDataPath)]));
  const transport = source('packages/crypto/src/managed-device-request.ts');
  const signature = source('packages/public-api/src/worker/third-party-api/device-signature-auth.ts', {
    '../computer-identity': {},
  });
  const employeeId = deviceId => `employee-${deviceId}`;
  const personal = { team: { teamId: 'team-a' }, keys: new Map(identities), employeeId };
  const assignments = new Map([[a.binding.deviceId, personal], [b.binding.deviceId, personal]]);
  const { authenticateEmployeeRequest } = source('packages/public-api/src/worker/remote-access/employee-task-delegation-auth.ts', {
    '@aglit-ai/crypto/sealed-managed-device': transport,
    '../enrolled-team': { enrolledTeamForDevice: async (_env, deviceId) => assignments.get(deviceId) },
    '../computer-identity': {},
    '../third-party-api/device-signature-auth': signature,
  });
  const env = { AGLIT_ARTIFACTS: { put: async () => ({ etag: 'claimed' }) } };
  const request = (teamId = 'team-a', source = a, target = b, kind = 'enrollment') => {
    const targetEmployee = employeeId(target.binding.deviceId);
    const signedPath = kind === 'task' ? `/remote-access/api/agents/${targetEmployee}/tools/execute`
      : `/remote-access/api/teams/${teamId}/enrollment-broadcast`;
    const sealed = transport.sealManagedDeviceEnvelope({ type: 'client_enrollment' }, identities.get(target.binding.deviceId), {
      sourceDeviceId: source.binding.deviceId, targetDeviceId: target.binding.deviceId,
      employeeId: kind === 'task' ? targetEmployee : `team:${teamId}:${target.binding.deviceId}`, method: 'POST', path: signedPath });
    const body = JSON.stringify(sealed.envelope);
    return new Request(`https://relay.invalid${signedPath}`, { method: 'POST', body, headers:
      transport.createManagedDeviceRequestHeaders({ method: 'POST', signedPath, deviceId: source.binding.deviceId,
        privateKey: fs.readFileSync(path.join(source.storage.userDataPath, 'app-rsa-key.pem'), 'utf8'),
        bodySha256: crypto.createHash('sha256').update(body).digest('hex') }) });
  };
  const accepted = await authenticateEmployeeRequest(request(), env);
  assert.equal(accepted.kind, 'enrollment', accepted instanceof Response ? await accepted.text() : JSON.stringify(accepted)); assert.equal(accepted.targetDeviceId, b.binding.deviceId);
  assert.equal((await authenticateEmployeeRequest(request('team-a', b, a), env)).kind, 'enrollment');
  assert.equal((await authenticateEmployeeRequest(request('team-a', a, b, 'task'), env)).kind, 'task');
  assert.equal((await authenticateEmployeeRequest(request('team-a', b, a, 'task'), env)).kind, 'task');
  assert.equal((await authenticateEmployeeRequest(request('team-b'), env)).status, 403);
  personal.keys.delete(b.binding.deviceId);
  assignments.set(b.binding.deviceId, { team: { teamId: 'team-b' },
    keys: new Map([[b.binding.deviceId, identities.get(b.binding.deviceId)]]), employeeId });
  assert.equal((await authenticateEmployeeRequest(request(), env)).status, 403);
  assert.equal((await authenticateEmployeeRequest(request('team-b', b, a), env)).status, 403);
  assert.equal((await authenticateEmployeeRequest(request('team-a', b, a), env)).status, 403);
  assert.equal((await authenticateEmployeeRequest(request('team-a', a, b, 'task'), env)).status, 403);
  assert.equal((await authenticateEmployeeRequest(request('team-b', b, a, 'task'), env)).status, 403);
});

test('production peer adapter decrypts, verifies and caches only current same-team grants', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'adapter-a'; b.binding.deviceId = 'adapter-b';
  const team = { teamId: 'adapter-team', computers: [a, b].map(f => ({ deviceId: f.binding.deviceId,
    publicKey: publicKey(f.storage.userDataPath) })) };
  let currentTeam = team, cached = 0;
  const transport = source('packages/crypto/src/managed-device-request.ts');
  const signature = source('packages/public-api/src/worker/third-party-api/device-signature-auth.ts', { '../computer-identity': {} });
  const { authenticateTeamEnrollmentBroadcast } = source('packages/desktop-app/api/src/middleware/team-enrollment-broadcast-auth.ts', {
    tsyringe: { container: { resolve: token => token === 'StorageManager' ? b.storage : { getRegisteredDeviceId: async () => b.binding.deviceId } } },
    '@aglit-ai/crypto/managed-device-request': transport,
    '../services/remote/team-enrollment-trust': { currentEnrollmentTeam: async (_storage, _deviceId, fresh) => {
      assert.equal(fresh, true);
      return currentTeam;
    } },
    '../services/remote/remote-session-service': { RemoteSessionService: class {} },
    '../services/remote/device-trust-revocation': {},
    '../services/remote/team-enrollment-broadcast': { cacheTeamClientEnrollment: async (_storage, value) => {
      assert.equal(value.teamId, team.teamId); cached++;
    } },
    './remote-channel-principal': { prepareRemoteChannelResponse: (req, _res, options) => { req.seal = options.sealResponse; }, admitPreparedRemoteChannel() {} },
    '../../../../public-api/src/worker/third-party-api/device-signature-auth': signature,
  });
  const certificate = await enrollment.issueClientEnrollment({ profile: a.storage.userDataPath,
    deviceId: a.binding.deviceId, account: a.binding.authenticatedEmail, team,
    clientInstanceId: a.binding.clientInstanceId, signingPublicKey: a.binding.clientSigningPublicKey,
    signingKeyAlgorithm: 'Ed25519', encryptionPublicKey: a.binding.clientEncryptionPublicKey });
  const deliver = () => transport.signedManagedDeviceRequest({ baseUrl: 'https://relay.invalid',
    path: `/remote-access/api/teams/${team.teamId}/enrollment-broadcast`, method: 'POST',
    deviceId: a.binding.deviceId, privateKey: fs.readFileSync(path.join(a.storage.userDataPath, 'app-rsa-key.pem'), 'utf8'),
    targetDeviceId: b.binding.deviceId, targetPublicKey: publicKey(b.storage.userDataPath),
    body: { type: 'client_enrollment', certificate }, fetchImpl: async (url, init) => {
      let status = 200, response;
      const req = { method: 'POST', originalUrl: url.pathname, body: JSON.parse(init.body), headers: Object.fromEntries(new Headers(init.headers)) };
      const res = { status(value) { status = value; return this; }, json(value) {
        response = Response.json(req.seal ? req.seal(value, status) : value, { status });
      } };
      assert.equal(await authenticateTeamEnrollmentBroadcast(req, res), true);
      return response;
    } });
  assert.equal((await deliver()).accepted, true); assert.equal(cached, 1);
  currentTeam = { ...team, computers: team.computers.filter(peer => peer.deviceId !== a.binding.deviceId) };
  await assert.rejects(deliver()); assert.equal(cached, 1);
  currentTeam = { ...team, teamId: 'another-team' };
  await assert.rejects(deliver()); assert.equal(cached, 1);
});

test('shared enrollment security defaults on and preserves explicit choices', async () => {
  const { SystemSettingsService } = source('packages/desktop-app/api/src/services/system-settings-service.ts', {
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': {},
  });
  const service = Object.create(SystemSettingsService.prototype);
  for (const [stored, expected] of [[undefined, true], [true, true], [false, false], [null, true]]) {
    service.getSetting = async key => { assert.equal(key, 'requireAnywhereAccessTwoFactor'); return stored; };
    assert.equal(await service.isAnywhereAccessTwoFactorRequired(), expected);
  }
});

test('new team computers: shared runtime prepares code-bound approvals, rejects partial trust, then activates both', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'new-team-a'; b.binding.deviceId = 'new-team-b';
  const proposal = { teamId: 'new-team', requestId: crypto.randomUUID(), computers: [a, b].map(f => ({
    deviceId: f.binding.deviceId, publicKey: crypto.createPublicKey(publicKey(f.storage.userDataPath))
      .export({ type: 'spki', format: 'der' }).toString('base64') })) };
  const adapters = new Map([a, b].map(f => [f.binding.deviceId, authFixture(f, { useActualEnrollmentState: true })]));
  await a.init(); await b.init();
  const { nodeTeamEnrollmentAdapter } = source('packages/runtime-api/src/node/teams-enrollment-client.ts', {
    '@aglit-ai/crypto/device-identity': require('./remote-device-pairing.fixture.cjs').identity,
    '@aglit-ai/crypto/request-proof': { remoteRequestProofData },
  });
  const adapter = nodeTeamEnrollmentAdapter({ account: a.binding.authenticatedEmail,
    clientInstanceId: a.binding.clientInstanceId,
    privateKey: fs.readFileSync(path.join(a.storage.userDataPath, 'app-rsa-key.pem'), 'utf8'),
    encryptionPublicKey: a.binding.clientEncryptionPublicKey,
    request: async (deviceId, body) => {
      const result = await adapters.get(deviceId)(body ?? {}, a.binding.authenticatedEmail, deviceId,
        body ? {} : { method: 'GET', query: { pairDevice: '1' } });
      if (result.status !== 200) throw Error(`Auth denied ${result.status}: ${JSON.stringify(result.payload)}`);
      return result.payload;
    } });
  const { createTeamEnrollmentClient } = require(path.join(require('./remote-device-pairing.fixture.cjs').root, 'packages/runtime-api/provider/teams.cjs'));
  const workflow = createTeamEnrollmentClient(adapter);
  const first = await workflow.enroll(proposal, { [a.binding.deviceId]: a.code() });
  assert.equal(first.complete, false); assert.equal(first.approvals.length, 1, JSON.stringify(first.pending));
  assert.equal(await a.storage.get('security/team-enrollment', 'current'), undefined);
  await assert.rejects(adapter.activate(proposal, first.approvals, a.binding.deviceId));
  assert.equal(await a.storage.get('security/team-enrollment', 'current'), undefined);
  const result = await workflow.enroll(proposal, { [b.binding.deviceId]: b.code() }, first);
  assert.equal(result.complete, true, JSON.stringify(result.pending));
  for (const f of [a, b]) {
    const active = await f.storage.get('security/team-enrollment', 'current');
    assert.equal(active.teamId, proposal.teamId); assert.equal(active.computers.length, 2);
  }
});

test('a compromised relay cannot substitute the team roster inside an otherwise correct code exchange', async context => {
  const f = fixture(context); await f.init();
  const { teamEnrollmentHash } = source('packages/crypto/src/remote-client-enrollment.ts');
  const proposal = { teamId: 'requested-team', requestId: crypto.randomUUID(), computers: [{ deviceId: f.binding.deviceId,
    publicKey: crypto.createPublicKey(publicKey(f.storage.userDataPath)).export({ type: 'spki', format: 'der' }).toString('base64') }] };
  const expected = { ...f.binding, teamEnrollmentHash: teamEnrollmentHash(proposal) };
  const changed = { ...expected, teamEnrollmentHash: teamEnrollmentHash({ ...proposal, teamId: 'substituted-team' }) };
  const client = await pairing.startDevicePairingClient(f.code(), expected);
  const server = await pairing.startDevicePairingServer(f.code(), changed, client.message);
  assert.throws(() => client.finish(server.message));
});

test('membership reconciliation persists removals, never adds provider keys, and preserves independent pins', async context => {
  const a = fixture(context), b = fixture(context);
  a.binding.deviceId = 'reconcile-a'; b.binding.deviceId = 'reconcile-b';
  const computers = [a, b].map(f => ({ deviceId: f.binding.deviceId, publicKey: crypto.createPublicKey(publicKey(f.storage.userDataPath))
    .export({ type: 'spki', format: 'der' }).toString('base64') }));
  const record = { teamId: 'reconcile-team', computers, requestId: crypto.randomUUID(), approvedAt: Date.now(), account: a.binding.authenticatedEmail, approvals: [] };
  await a.storage.put('security/team-enrollment', 'current', record);
  const { installBrowserStorage, browser } = require('./remote-device-pairing.fixture.cjs');
  const pins = installBrowserStorage(context), key = browser.pinKey(b.binding.deviceId, JSON.stringify([a.binding.authenticatedEmail, b.binding.deviceId]));
  pins.set(key, 'f'.repeat(64));
  let calls = 0, listed = [a.binding.deviceId, 'provider-injected-peer'];
  const { reconcileTeamMembership } = source('packages/desktop-app/api/src/services/remote/team-membership-reconciliation.ts', {
    '@aglit-ai/crypto/managed-device-request': { signedManagedDeviceRequest: async () => { calls++; return { deviceIds: listed }; } },
    '../../config/remote-config': { getPublicApiBaseUrl: () => 'https://relay.invalid' },
  });
  let current = await reconcileTeamMembership(a.storage, a.binding.deviceId, record);
  assert.deepEqual(current.computers.map(peer => peer.deviceId), [a.binding.deviceId]);
  assert.equal(pins.get(key), 'f'.repeat(64));
  listed = computers.map(peer => peer.deviceId);
  current = await reconcileTeamMembership(a.storage, a.binding.deviceId, current, true);
  assert.deepEqual(current.computers.map(peer => peer.deviceId), [a.binding.deviceId]);
  await reconcileTeamMembership(a.storage, a.binding.deviceId, current);
  assert.equal(calls, 2, 'a cached read does not poll the provider');
});

test('fresh team authorization never falls back to saved peers after a failed membership read', async context => {
  const a = fixture(context), b = fixture(context);
  const computers = [a, b].map(f => ({ deviceId: f.binding.deviceId, publicKey: crypto.createPublicKey(publicKey(f.storage.userDataPath))
    .export({ type: 'spki', format: 'der' }).toString('base64') }));
  computers[1].deviceId = 'second-computer';
  const record = { teamId: 'old-team', computers, requestId: crypto.randomUUID(), approvedAt: Date.now(), account: a.binding.authenticatedEmail, approvals: [] };
  await a.storage.put('security/team-enrollment', 'current', record);
  let response = 'unavailable';
  const { reconcileTeamMembership } = source('packages/desktop-app/api/src/services/remote/team-membership-reconciliation.ts', {
    '@aglit-ai/crypto/managed-device-request': { signedManagedDeviceRequest: async () => {
      if (response === 'unavailable') throw Error('fixture timeout');
      if (response === 'removed') throw Object.assign(Error('fixture denial'), { status: 403 });
      return response === 'invalid' ? { deviceIds: [1] } : { deviceIds: computers.map(peer => peer.deviceId) };
    } },
    '../../config/remote-config': { getPublicApiBaseUrl: () => 'https://relay.invalid' },
  });
  assert.equal(await reconcileTeamMembership(a.storage, a.binding.deviceId, record, true), undefined);
  response = 'invalid';
  assert.equal(await reconcileTeamMembership(a.storage, a.binding.deviceId, record, true), undefined);
  assert.deepEqual((await a.storage.get('security/team-enrollment', 'current')).computers, computers);
  response = 'available';
  assert.deepEqual((await reconcileTeamMembership(a.storage, a.binding.deviceId, record, true)).computers, computers);
  response = 'removed';
  assert.equal(await reconcileTeamMembership(a.storage, a.binding.deviceId, record, true), undefined);
  assert.deepEqual((await a.storage.get('security/team-enrollment', 'current')).computers, []);
  response = 'available';
  assert.equal(await reconcileTeamMembership(a.storage, a.binding.deviceId,
    await a.storage.get('security/team-enrollment', 'current'), true), undefined);
});
