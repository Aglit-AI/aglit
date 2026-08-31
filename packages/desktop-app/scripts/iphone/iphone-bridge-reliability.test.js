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
  selectSupersededMetroProxyKeys,
} = require('./iphone-bridge-reliability');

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
      },
    ],
    [
      'fd-other::8081',
      {
        server: { listening: true },
        transport: 'usb-developer-tunnel',
        udid: 'phone-b',
      },
    ],
    ['192.168.2.1:8081', { server: { listening: false }, transport: 'network' }],
  ]);

  assert.deepEqual(
    selectSupersededMetroProxyKeys(states, {
      proxyKey: 'fd-new::8081',
      transport: 'usb-developer-tunnel',
      udid: 'phone-a',
    }),
    ['fd-old::8081', '192.168.2.1:8081']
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
