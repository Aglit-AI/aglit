const assert = require('node:assert/strict');
const test = require('node:test');
const { AppiumIphoneBackend } = require('./appium-iphone-backend');

async function capabilitiesFor(tunnelMap, ready) {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, 'host-ios-device-bridge.js'), 'utf8');
  const start = source.indexOf('async function getCapabilities(');
  const end = source.indexOf('\nasync function mountDeveloperImage', start);
  const context = vm.createContext({
    process: { env: {} }, run: async () => ({ code: 1 }),
    hasPymobiledevice3: () => true, commandExists: () => true,
    readPymobiledeviceTunnelMap: async () => tunnelMap,
    appiumIphoneBackend: { checkReadiness: async () => ({ ready, state: ready ? 'ready' : 'unavailable' }) },
  });
  return await vm.runInContext(source.slice(start, end)+'; getCapabilities', context)([{ udid: 'phone' }]);
}

test('status does not treat an empty or other-device tunnel map as phone readiness', async () => {
  for (const tunnels of [null, {}, { other: [{ 'tunnel-address': 'fd00::1' }] }]) {
    const status = await capabilitiesFor(tunnels, true);
    assert.equal(status.developerTunnelReady, false);
    assert.equal(status.interactiveControlReady, false);
  }
  const tunnels = { phone: [{ 'tunnel-address': 'fd00::1' }] };
  assert.equal((await capabilitiesFor(tunnels, false)).interactiveControlReady, false);
  assert.equal((await capabilitiesFor(tunnels, true)).interactiveControlReady, true);
});

function setup(t) {
  const backend = new AppiumIphoneBackend({ client: {}, now: () => 10000 });
  t.after(() => clearInterval(backend.keepAliveTimer));
  const session = { sessionId: 'appium-1', wdaSessionId: 'wda-1', port: 18516 };
  backend.sessions.set('phone', session);
  backend.waitForWda = async () => ({ sessionId: 'wda-1' });
  backend.readWindowSize = async () => ({ width: 393, height: 852 });
  return { backend, session };
}

test('dimensions use the installed MCP operation and exact session instead of an HTTP port assumption', async t => {
  const backend = new AppiumIphoneBackend({ client: {
    callTool: async (name, args, timeoutMs) => {
      assert.equal(name, 'appium_get_window_size');
      assert.deepEqual(args, { sessionId: 'appium-1' });
      assert.equal(timeoutMs, 5000);
      return { content: [{ type: 'text', text: 'Width: 393, Height: 852' }] };
    },
  }, fetch: async () => { throw new Error('must not contact a guessed HTTP server'); } });
  t.after(() => clearInterval(backend.keepAliveTimer));
  backend.sessions.set('phone', { sessionId: 'appium-1' });
  assert.deepEqual(await backend.getWindowSize('phone'), { width: 393, height: 852 });
  backend.client.callTool = async () => ({ content: [{ type: 'text', text: 'Width: 0, Height: 0' }] });
  await assert.rejects(backend.getWindowSize('phone'), /did not return device dimensions/);
});

test('ready requires a matching WDA identity and a live Appium session, not a tunnel alone', async t => {
  const { backend } = setup(t);
  backend.readWindowSize = async () => { throw new Error('invalid session id'); };
  assert.equal((await backend.checkReadiness('phone')).ready, false);
  assert.match(backend.status().controlReadiness[0].error, /invalid session/);
  backend.readiness.clear();
  backend.readWindowSize = async () => ({ width: 393, height: 852 });
  assert.equal((await backend.checkReadiness('phone')).ready, true);
  backend.readiness.clear();
  backend.waitForWda = async () => ({ sessionId: 'another-device-session' });
  assert.equal((await backend.checkReadiness('phone')).ready, false);
  assert.equal((await backend.checkReadiness('missing-phone')).state, 'not-started');
});

test('concurrent status reads share one bounded probe without starting or replacing a session', async t => {
  const { backend, session } = setup(t);
  let release;
  let calls = 0;
  backend.waitForWda = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  backend.startSession = async () => { throw new Error('must not create a session'); };
  const first = backend.checkReadiness('phone');
  const second = backend.checkReadiness('phone');
  release({ sessionId: 'wda-1' });
  assert.equal((await first).ready, true);
  assert.equal((await second).ready, true);
  assert.equal((await backend.checkReadiness('phone')).ready, true);
  assert.equal(calls, 1);
  assert.equal(backend.sessions.get('phone'), session);
  assert.equal(backend.activeCommands.get('phone'), 0);
});

test('a probe from an old session cannot mark its replacement ready', async t => {
  const { backend } = setup(t);
  backend.readWindowSize = async () => {
    backend.sessions.set('phone', { sessionId: 'replacement' });
    return { width: 393, height: 852 };
  };
  assert.equal((await backend.checkReadiness('phone')).state, 'session-changed');
  assert.equal(backend.readiness.has('phone'), false);
});

test('idle transport recovery repairs USB forwarding once and preserves the exact native session', async t => {
  const { backend, session } = setup(t);
  const calls = [];
  backend.lastCommands.set('phone', new Date(Date.now() - 20000).toISOString());
  backend.waitForWda = async () => {
    calls.push('probe');
    if (calls.filter(x => x === 'probe').length < 3) throw new Error('fetch failed');
    return { sessionId: 'wda-1' };
  };
  backend.stopProxy = async () => calls.push('stop-proxy');
  backend.ensureProxy = async () => calls.push('start-proxy');
  backend.invalidate = async () => { throw new Error('must not destroy a session'); };
  await backend.keepAliveIdleSessions();
  assert.deepEqual(calls, ['probe', 'probe', 'stop-proxy', 'start-proxy', 'probe']);
  assert.equal(backend.sessions.get('phone'), session);
  assert.equal(backend.lastRecoveries.get('phone').transportRepaired, true);
  assert.equal(backend.lastRecoveries.get('phone').sessionPreserved, true);
});

test('input arriving during proxy repair waits and retains its original deadline', async t => {
  const { backend } = setup(t);
  let now = 10000;
  backend.now = () => now;
  let release;
  backend.transportRepairs.set('phone', new Promise(resolve => { release = resolve; }));
  let sent = false;
  backend.client.callTool = async () => { sent = true; };
  const command = backend.execute('phone', { action: 'tap', x: 1, y: 1, timeoutMs: 25 });
  assert.equal(sent, false);
  now += 26;
  release();
  await assert.rejects(command, /deadline expired before control became ready/);
  assert.equal(sent, false);
});

test('a foreground command prevents proxy restart and retains its active ownership', async t => {
  const { backend, session } = setup(t);
  backend.lastCommands.set('phone', new Date(Date.now() - 20000).toISOString());
  let probes = 0;
  backend.waitForWda = async () => {
    if (++probes === 2) backend.activeCommands.set('phone', 2);
    throw new Error('fetch failed');
  };
  backend.stopProxy = async () => { throw new Error('must not interrupt input'); };
  await backend.keepAliveIdleSessions();
  assert.equal(backend.activeCommands.get('phone'), 1);
  assert.equal(backend.sessions.get('phone'), session);
  assert.equal((await backend.checkReadiness('phone')).state, 'busy');
});
