'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = path.join(__dirname, 'ssh-tunnel-service.ts');
const { code } = require('esbuild').transformSync(fs.readFileSync(source, 'utf8'), { loader: 'ts', format: 'cjs' });
const loadService = vm.compileFunction(code, ['require', 'module', 'exports'], { filename: source });
const deviceId = 'original-device';
const registered = { devices: [{ deviceId, registrationType: 'personal' }] };

function fixture(t, steps) {
  const owner = { ownerId: 'owner-a', sessionId: 'session-a', email: 'owner@example.invalid', token: 'owner-token' };
  const replies = [...steps];
  const signals = new Map();
  let requests = 0;
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 5000);
    const controller = new AbortController();
    signals.set(controller.signal, controller);
    return controller.signal;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://account.invalid/users/me/devices');
    assert.equal(options.headers.Authorization, 'Bearer owner-token');
    requests++;
    const reply = replies.shift();
    assert.ok(reply, 'registration lookup exceeded fixture replies');
    if (reply === 'timeout' || reply === 'timeout-after-owner-change') {
      if (reply === 'timeout-after-owner-change') owner.sessionId = 'different-session';
      const reason = new DOMException('registration deadline', 'TimeoutError');
      signals.get(options.signal).abort(reason);
      throw reason;
    }
    if (typeof reply === 'number') return new Response(null, { status: reply });
    return Response.json(reply);
  });
  const settings = { enableAnywhereAccess: true, remoteAccessDeviceId: deviceId };
  const dependencies = {
    tsyringe: { container: { resolve: () => ({
      onClientRevoked: () => {},
      getSettings: async () => settings,
    }) } },
    '../provider/user-model-connections': { currentModelOwner: async () => ({ ...owner }) },
    './remote-device-identity': { readRemoteDeviceIdentity: async () => ({ fingerprint: 'known-device' }) },
    './ssh-tunnel-stream': { SshTunnelStreams: class {}, sshHostingSupported: () => true },
    '../../utils/public-api-client': {
      createDesktopPublicApiClient: () => ({ resolveUrl: endpoint => 'https://account.invalid' + endpoint }),
      createBearerAuthHeaders: token => ({ Authorization: 'Bearer ' + token }),
    },
  };
  const loaded = { exports: {} };
  loadService(id => dependencies[id] ?? (id.startsWith('node:') ? require(id) : {}), loaded, loaded.exports);
  const service = new loaded.exports.SshTunnelService({ userDataPath: '/original/profile' });
  service.owner = dependencies['../provider/user-model-connections'].currentModelOwner;
  return { service, owner, requests: () => requests };
}

test('a timed-out registration is rechecked once before forwarding a live SSH frame', async t => {
  const { service, requests } = fixture(t, ['timeout', registered]);
  const writes = [];
  service.closeOutgoing = async () => {};
  service.outgoing.set('live', {
    id: 'live', sequence: 0, busy: false, disconnected: () => true,
    assertCurrent: () => service.status(),
    stream: { write: (bytes, done) => { writes.push(bytes.toString()); done(); }, readableLength: 0, destroyed: true },
  });
  const result = await service.exchangeOutgoing({ tunnel_id: 'live', data: Buffer.from('frame').toString('base64'), sequence: 0, eof: false });
  assert.equal(result.sequence, 0);
  assert.deepEqual(writes, ['frame']);
  assert.equal(requests(), 2);
});

test('registration timeouts close the exchange without forwarding a frame', async t => {
  const { service, requests } = fixture(t, ['timeout', 'timeout']);
  let writes = 0, closed = 0;
  service.closeOutgoing = async () => { closed++; };
  service.outgoing.set('live', {
    id: 'live', sequence: 0, busy: false, assertCurrent: () => service.status(),
    stream: { write: () => { writes++; } },
  });
  await assert.rejects(service.exchangeOutgoing({ tunnel_id: 'live', data: Buffer.from('frame').toString('base64'), sequence: 0, eof: false }), /SSH owner registration timed out/);
  assert.equal(requests(), 2);
  assert.equal(writes, 0);
  assert.equal(closed, 1);
});

test('a denied or withdrawn registration remains definitive', async t => {
  await t.test('HTTP unauthenticated', async t => {
    const { service, requests } = fixture(t, [401]);
    await assert.rejects(service.status(), /registration unavailable \(HTTP 401\)/);
    assert.equal(requests(), 1);
  });
  await t.test('withdrawn during the deadline retry', async t => {
    const { service, requests } = fixture(t, ['timeout', { devices: [] }]);
    await assert.rejects(service.status(), /registration revoked/);
    assert.equal(requests(), 2);
  });
});

test('temporary HTTP errors get one fresh registration check', async t => {
  const { service, requests } = fixture(t, [503, registered, 429, 503]);
  await service.status();
  service.registrationCheck.expires = 0;
  await assert.rejects(service.status(), /registration unavailable \(HTTP 503\)/);
  assert.equal(requests(), 4);
});

test('source and peer share one inventory while each device is checked', async t => {
  const { service, owner, requests } = fixture(t, [{ devices: [
    ...registered.devices,
    { deviceId: 'peer', registrationType: 'personal' },
    { deviceId: 'disabled', registrationType: 'personal', enabled: false },
  ] }]);
  await Promise.all([
    service.assertRegisteredOwner(owner, deviceId),
    service.assertRegisteredOwner(owner, 'peer'),
  ]);
  await assert.rejects(service.assertRegisteredOwner(owner, 'disabled'), /registration revoked/);
  assert.equal(requests(), 1);
});

test('an account change during the first deadline prevents the second lookup', async t => {
  const { service, requests } = fixture(t, ['timeout-after-owner-change']);
  await assert.rejects(service.status(), /SSH account changed/);
  assert.equal(requests(), 1);
});
