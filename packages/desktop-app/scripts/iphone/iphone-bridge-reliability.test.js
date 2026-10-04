'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  assertBoundedKeyedResourceCapacity,
  createDeadline,
  createKeyedOperationGate,
  isDisconnectedOutput,
  isSafeWdaRetryAction,
  isTartHostOnlyBind,
  isWdaTransportFailure,
  rewriteTartGuestBridgeUrl,
  selectSupersededMetroProxyKeys,
} = require('./iphone-bridge-reliability');

test('rewrites a stale Tart vmnet bridge onto the live guest default-route gateway', () => {
  assert.equal(
    rewriteTartGuestBridgeUrl('http://192.168.2.1:51873', '192.168.64.1'),
    'http://192.168.64.1:51873'
  );
  assert.equal(
    rewriteTartGuestBridgeUrl('http://192.168.64.1:51873', '192.168.64.1'),
    'http://192.168.64.1:51873'
  );
  assert.equal(
    rewriteTartGuestBridgeUrl('http://10.0.0.8:51873', '192.168.64.1'),
    'http://10.0.0.8:51873'
  );
});

test('bounded keyed resources allow reuse but reject an unbounded new listener', () => {
  const resources = new Map([
    ['0.0.0.0:8081', {}],
    ['0.0.0.0:5174', {}],
  ]);
  assert.doesNotThrow(() =>
    assertBoundedKeyedResourceCapacity(resources, '0.0.0.0:8081', 2, 'proxy listener')
  );
  assert.throws(
    () => assertBoundedKeyedResourceCapacity(resources, '0.0.0.0:9999', 2, 'proxy listener'),
    /more than 2 proxy listener entries/
  );
});

test('replaces a superseded USB listener for the same phone and prunes closed listeners', () => {
  const states = new Map([
    [
      'fd-old::8081',
      {
        server: { listening: true },
        transport: 'usb-developer-tunnel',
        udid: 'phone-a',
        listenPort: 8081,
        listenHost: 'fd-old',
      },
    ],
    [
      'fd-other::8081',
      {
        server: { listening: true },
        transport: 'usb-developer-tunnel',
        udid: 'phone-b',
        listenPort: 8081,
        listenHost: 'fd-other',
      },
    ],
    ['192.168.2.1:8081', { server: { listening: false }, transport: 'network' }],
  ]);

  assert.deepEqual(
    selectSupersededMetroProxyKeys(states, {
      proxyKey: 'fd-new::8081',
      transport: 'usb-developer-tunnel',
      udid: 'phone-a',
      listenPort: 8081,
      listenHost: 'fd-new',
    }),
    ['fd-old::8081', '192.168.2.1:8081']
  );
});

test('keeps a same-device USB Metro listener when starting USB Vite on another port', () => {
  const states = new Map([
    [
      'fd-host::8081',
      {
        server: { listening: true },
        transport: 'usb-developer-tunnel',
        udid: 'phone-a',
        listenPort: 8081,
        listenHost: 'fd-host',
      },
    ],
  ]);

  assert.deepEqual(
    selectSupersededMetroProxyKeys(states, {
      proxyKey: 'fd-host::5174',
      transport: 'usb-developer-tunnel',
      udid: 'phone-a',
      listenPort: 5174,
      listenHost: 'fd-host',
    }),
    []
  );
});

test('does not collapse intentional network listeners or another phone USB listener', () => {
  const states = new Map([
    [
      'fd-other::8081',
      {
        server: { listening: true },
        transport: 'usb-developer-tunnel',
        udid: 'phone-b',
      },
    ],
    ['192.168.2.1:8081', { server: { listening: true }, transport: 'network' }],
  ]);

  assert.deepEqual(
    selectSupersededMetroProxyKeys(states, {
      proxyKey: 'fd-new::8081',
      transport: 'usb-developer-tunnel',
      udid: 'phone-a',
    }),
    []
  );
});

test('deadline shares one budget across fallback attempts', () => {
  let now = 1000;
  const deadline = createDeadline(500, () => now);
  assert.equal(deadline.remaining(), 500);
  now += 325;
  assert.equal(deadline.remaining(), 175);
  now += 175;
  assert.equal(deadline.expired(), true);
  assert.equal(deadline.remaining(), 1);
});

test('operation gate serializes work for one device but not different devices', async () => {
  const gate = createKeyedOperationGate();
  const events = [];
  let releaseFirst;
  const first = gate('phone-a', async () => {
    events.push('first-start');
    await new Promise(resolve => {
      releaseFirst = resolve;
    });
    events.push('first-end');
  });
  await new Promise(resolve => setImmediate(resolve));
  const second = gate('phone-a', async () => events.push('second'));
  const other = gate('phone-b', async () => events.push('other'));
  await other;
  assert.deepEqual(events, ['first-start', 'other']);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(events, ['first-start', 'other', 'first-end', 'second']);
});

test('recognizes tunnel and physical disconnect failures', () => {
  assert.equal(isDisconnectedOutput('Device was disconnected'), true);
  assert.equal(isDisconnectedOutput('Unable to connect to Tunneld'), true);
  assert.equal(isDisconnectedOutput('DeviceLocked'), false);
});

test('a queued deadline rejects promptly without replay or overlapping its owner', async () => {
  const gate = createKeyedOperationGate();
  let releaseOwner;
  const events = [];
  const owner = gate('phone', async () => {
    events.push('owner');
    await new Promise(resolve => { releaseOwner = resolve; });
    events.push('owner-end');
  });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(gate('phone', async () => events.push('expired'), { timeoutMs: 20 }), /timed out waiting/);
  const next = gate('phone', async () => events.push('next'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['owner']);
  releaseOwner();
  await Promise.all([owner, next]);
  assert.deepEqual(events, ['owner', 'owner-end', 'next']);
});

test('recognizes incomplete and timed-out WDA responses as transport failures', () => {
  assert.equal(isWdaTransportFailure('WDA response did not contain headers terminator'), true);
  assert.equal(isWdaTransportFailure('Transport closed'), true);
  assert.equal(isWdaTransportFailure('Timed out after 6000ms'), true);
  assert.equal(isWdaTransportFailure('unable to find an element'), false);
});

test('only retries read-only WDA actions after an ambiguous transport failure', () => {
  assert.equal(isSafeWdaRetryAction('screenshot'), true);
  assert.equal(isSafeWdaRetryAction('source'), true);
  assert.equal(isSafeWdaRetryAction('tap'), false);
  assert.equal(isSafeWdaRetryAction('type'), false);
});

test('trusts only the active Tart bridge address as a tokenless VM bind', () => {
  const interfaces = {
    bridge100: [
      { address: '192.168.2.1', family: 'IPv4' },
      { address: 'fd06::1', family: 'IPv6' },
    ],
    en0: [{ address: '10.0.0.7', family: 'IPv4' }],
  };

  assert.equal(isTartHostOnlyBind('192.168.64.1', interfaces), true);
  assert.equal(isTartHostOnlyBind('192.168.2.1', interfaces), true);
  assert.equal(isTartHostOnlyBind('10.0.0.7', interfaces), false);
  assert.equal(isTartHostOnlyBind('192.168.2.2', interfaces), false);
});
