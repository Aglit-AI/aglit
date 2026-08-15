const assert = require('node:assert/strict');
const test = require('node:test');

const {
  AppiumIphoneBackend,
  deterministicProxyPort,
  isRecoverableSessionError,
  parseActiveBundleId,
  parseElementUuid,
  parsePageSource,
  parseSessionId,
  resultError,
} = require('./appium-iphone-backend');

test('derives stable per-device proxy ports', () => {
  const first = deterministicProxyPort('00000000-0000000000000000');
  assert.equal(first, deterministicProxyPort('00000000-0000000000000000'));
  assert.ok(first >= 18100 && first < 18600);
});

test('retries only session transport failures', () => {
  assert.equal(isRecoverableSessionError(new Error('read ECONNRESET')), true);
  assert.equal(isRecoverableSessionError(new Error('invalid session id')), true);
  assert.equal(isRecoverableSessionError(new Error('element could not be located')), false);
});

test('parses Appium MCP session, element, source, and errors', () => {
  assert.equal(
    parseSessionId({
      content: [{ type: 'text', text: 'IOS session created successfully with ID: session-123' }],
    }),
    'session-123'
  );
  assert.equal(
    parseElementUuid({ content: [{ type: 'text', text: 'Element UUID: element-456' }] }),
    'element-456'
  );
  assert.equal(
    parseActiveBundleId(
      '<XCUIElementTypeApplication name="Safari" bundleId="com.apple.mobilesafari">'
    ),
    'com.apple.mobilesafari'
  );
  assert.equal(
    parsePageSource({
      content: [{ type: 'text', text: 'Page source:\n```xml\n<AppiumAUT/>\n```' }],
    }),
    '<AppiumAUT/>'
  );
  assert.equal(
    resultError({ isError: true, content: [{ type: 'text', text: 'driver unavailable' }] }),
    'driver unavailable'
  );
});

test('routes warm coordinate and keyboard actions through one Appium session', async () => {
  const calls = [];
  const client = {
    async callTool(name, args) {
      calls.push({ name, args });
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  };
  const backend = new AppiumIphoneBackend({
    client,
    bootstrapWda: async () => {
      throw new Error('warm session should not bootstrap');
    },
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    bundleId: 'com.apple.mobilesafari',
    port: 18100,
  });

  assert.equal(
    (await backend.execute('phone-1', { action: 'tap', x: 12, y: 34 })).backend,
    'appium-mcp'
  );
  assert.equal(
    (await backend.execute('phone-1', { action: 'type', text: 'hello' })).backend,
    'appium-mcp'
  );
  assert.deepEqual(calls, [
    {
      name: 'appium_gesture',
      args: { action: 'tap', x: 12, y: 34, sessionId: 'session-1' },
    },
    {
      name: 'appium_set_value',
      args: { text: 'hello', w3cActions: true, sessionId: 'session-1' },
    },
  ]);
});

test('repairs a failed Appium session once on the same device', async () => {
  let gestureCalls = 0;
  const client = {
    async callTool(name) {
      if (name !== 'appium_gesture') throw new Error(`unexpected tool ${name}`);
      gestureCalls += 1;
      if (gestureCalls === 1) throw new Error('read ECONNRESET');
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  };
  const backend = new AppiumIphoneBackend({ client, bootstrapWda: async () => ({ ok: false }) });
  backend.sessions.set('phone-1', { sessionId: 'session-1', bundleId: null, port: 18100 });
  backend.invalidate = async udid => {
    backend.sessions.delete(udid);
  };
  backend.startSession = async udid => {
    backend.sessions.set(udid, { sessionId: 'session-2', bundleId: null, port: 18100 });
    return backend.sessions.get(udid);
  };

  const result = await backend.execute('phone-1', { action: 'tap', x: 12, y: 34 });

  assert.equal(result.ok, true);
  assert.equal(result.sessionId, 'session-2');
  assert.equal(gestureCalls, 2);
  assert.match(backend.lastRecoveries.get('phone-1').error, /ECONNRESET/);
});

test('keeps an idle physical session warm without changing device state', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name, args) {
        calls.push({ name, args });
        return { content: [{ type: 'text', text: 'PORTRAIT' }] };
      },
    },
    bootstrapWda: async () => ({ ok: false }),
  });
  backend.sessions.set('phone-1', { sessionId: 'session-1', bundleId: null, port: 18100 });
  backend.lastCommands.set('phone-1', new Date(Date.now() - 20_000).toISOString());

  await backend.keepAliveIdleSessions();

  assert.deepEqual(calls, [
    {
      name: 'appium_orientation',
      args: { action: 'get', sessionId: 'session-1' },
    },
  ]);
  assert.equal(backend.activeCommands.get('phone-1'), 0);
});

test('restores an idle session in the background when the keepalive transport resets', async () => {
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool() {
        throw new Error('read ECONNRESET');
      },
    },
    bootstrapWda: async () => ({ ok: false }),
  });
  backend.sessions.set('phone-1', { sessionId: 'session-1', bundleId: null, port: 18100 });
  backend.lastCommands.set('phone-1', new Date(Date.now() - 20_000).toISOString());
  backend.startSession = async () => {
    backend.sessions.delete('phone-1');
    throw new Error('running WDA unavailable');
  };
  backend.ensureSession = async udid => {
    const session = { sessionId: 'session-2', bundleId: null, port: 18100 };
    backend.sessions.set(udid, session);
    return session;
  };

  await backend.keepAliveIdleSessions();

  assert.equal(backend.sessions.get('phone-1').sessionId, 'session-2');
  assert.equal(backend.lastRecoveries.get('phone-1').action, 'keepAlive');
});
