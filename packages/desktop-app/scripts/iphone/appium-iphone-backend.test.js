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

test('a different app hint preserves the live native session and does not bootstrap', async () => {
  const backend = new AppiumIphoneBackend({ client: {} });
  const existing = { sessionId: 'live-session', bundleId: 'com.apple.Preferences' };
  backend.sessions.set('phone', existing);
  backend.startSession = async () => { throw new Error('must not replace the live session'); };
  assert.equal(await backend.ensureSession('phone', 'ai.aglit.mobile'), existing);
  assert.equal(await backend.ensureSession('phone', 'com.apple.springboard'), existing);
  clearInterval(backend.keepAliveTimer);
});

test('selector lookup and tap consume one action deadline', async () => {
  let now = 0;
  const calls = [];
  const backend = new AppiumIphoneBackend({ now: () => now, client: {
    callTool: async (name, _args, timeoutMs) => {
      calls.push({ name, timeoutMs });
      now += 8;
      return { content: [{ type: 'text', text: name === 'appium_find_element'
        ? 'Element UUID: found' : 'NATIVE_APP' }] };
    },
  } });
  backend.ensureSession = async () => ({ sessionId: 'session' });
  assert.equal((await backend.execute('phone', {
    action: 'tap', selector: 'Tasks', timeoutMs: 25,
  })).ok, true);
  assert.deepEqual(calls.map(call => call.timeoutMs), [25, 17, 9]);
  clearInterval(backend.keepAliveTimer);
});

test('an expired lookup never sends its delayed tap or recovery input', async () => {
  let now = 0;
  const calls = [];
  const backend = new AppiumIphoneBackend({ now: () => now, client: {
    callTool: async name => {
      calls.push(name);
      if (name === 'appium_find_element') now = 26;
      return { content: [{ type: 'text', text: name === 'appium_find_element'
        ? 'Element UUID: found' : 'NATIVE_APP' }] };
    },
  } });
  backend.ensureSession = async () => ({ sessionId: 'session' });
  await assert.rejects(backend.execute('phone', {
    action: 'tap', selector: 'Tasks', timeoutMs: 25,
  }), /deadline expired/);
  assert.deepEqual(calls, ['appium_context', 'appium_find_element']);
  assert.equal(backend.lastRecoveries.size, 0);
  clearInterval(backend.keepAliveTimer);
});

test('retries only session transport failures', () => {
  assert.equal(isRecoverableSessionError(new Error('read ECONNRESET')), true);
  assert.equal(isRecoverableSessionError(new Error('fetch failed')), true);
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

test('routes warm coordinate taps through logical Appium points and keyboard actions through Appium', async () => {
  const calls = [];
  const fetchCalls = [];
  const client = {
    async callTool(name, args) {
      calls.push({ name, args });
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  };
  const backend = new AppiumIphoneBackend({
    client,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        async json() {
          return { value: null };
        },
      };
    },
    bootstrapWda: async () => {
      throw new Error('warm session should not bootstrap');
    },
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    wdaSessionId: 'wda-session-1',
    bundleId: 'com.apple.mobilesafari',
    port: 18100,
  });

  assert.equal(
    (
      await backend.execute('phone-1', {
        action: 'tap',
        x: 12,
        y: 34,
        displayScale: 3,
      })
    ).backend,
    'appium-mcp'
  );
  assert.equal(
    (await backend.execute('phone-1', { action: 'type', text: 'hello' })).backend,
    'appium-mcp'
  );
  assert.deepEqual(calls, [
    {
      name: 'appium_perform_actions',
      args: {
        actions: [
          {
            type: 'pointer',
            id: 'finger1',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 12, y: 34, origin: 'viewport' },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 100 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
        sessionId: 'session-1',
      },
    },
    {
      name: 'appium_set_value',
      args: { text: 'hello', w3cActions: true, sessionId: 'session-1' },
    },
  ]);
  assert.deepEqual(fetchCalls, []);
});

test('taps accessibility elements through their explicit Appium element identity', async () => {
  const calls = [];
  const fetchCalls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name, args) {
        calls.push({ name, args });
        return {
          content: [
            {
              type: 'text',
              text:
                name === 'appium_context'
                  ? 'Current context: NATIVE_APP\nContexts: NATIVE_APP'
                  : name === 'appium_find_element'
                    ? 'Element UUID: element-456'
                    : 'ok',
            },
          ],
        };
      },
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        async json() {
          return { value: { x: 261, y: 158, width: 99, height: 24 } };
        },
      };
    },
    bootstrapWda: async () => {
      throw new Error('warm session should not bootstrap');
    },
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    wdaSessionId: 'wda-session-1',
    bundleId: 'ai.aglit.mobile',
    port: 18100,
  });

  const result = await backend.execute('phone-1', {
    action: 'tap',
    selector: 'Take control',
    using: 'accessibility id',
    displayScale: 3,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    {
      name: 'appium_context',
      args: { action: 'list', sessionId: 'session-1' },
    },
    {
      name: 'appium_find_element',
      args: {
        strategy: 'accessibility id',
        selector: 'Take control',
        sessionId: 'session-1',
      },
    },
    {
      name: 'appium_gesture',
      args: {
        action: 'tap',
        elementUUID: 'element-456',
        sessionId: 'session-1',
      },
    },
  ]);
  assert.equal(fetchCalls.length, 0);
});

test('failed WebView text entry restores native context without replaying input', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({ client: {
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (name === 'appium_context' && args.action === 'list') {
        return { content: [{ type: 'text', text: 'NATIVE_APP, WEBVIEW_ai.aglit.mobile' }] };
      }
      if (name === 'appium_find_element') {
        return { content: [{ type: 'text', text: 'Element UUID: web-input' }] };
      }
      if (name === 'appium_set_value') {
        return { isError: true, content: [{ type: 'text', text: 'connection reset after input' }] };
      }
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  } });
  backend.sessions.set('phone', { sessionId: 'session' });
  try {
    await assert.rejects(backend.execute('phone', {
      action: 'setValue', selector: 'Message composer', text: 'unique input',
    }), /result is unknown.*not replayed/);
    assert.equal(calls.filter(call => call.name === 'appium_set_value').length, 1);
    assert.deepEqual(calls.at(-1), {
      name: 'appium_context',
      args: { action: 'switch', context: 'NATIVE_APP', sessionId: 'session' },
    });
    assert.equal(backend.sessions.get('phone').sessionId, 'session');
  } finally {
    clearInterval(backend.keepAliveTimer);
  }
});

test('targets labelled and explicitly selected web controls in their WebView context', async () => {
  const calls = [];
  const fetchCalls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name, args) {
        calls.push({ name, args });
        if (name === 'appium_context' && args.action === 'list') {
          return {
            content: [
              {
                type: 'text',
                text: 'Current context: NATIVE_APP\nContexts: NATIVE_APP, WEBVIEW_ai.aglit.mobile',
              },
            ],
          };
        }
        if (name === 'appium_find_element') {
          return { content: [{ type: 'text', text: 'Element UUID: web-element-1' }] };
        }
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    },
    fetch: async (url, options) => {
      fetchCalls.push({ url, options });
      return {
        ok: true,
        async json() {
          return { value: { value: 'physical marker' } };
        },
      };
    },
    bootstrapWda: async () => {
      throw new Error('warm session should not bootstrap');
    },
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    wdaSessionId: 'wda-session-1',
    bundleId: 'ai.aglit.mobile',
    port: 18100,
  });

  const result = await backend.execute('phone-1', {
    action: 'tap',
    selector: 'Tasks',
    using: 'accessibility id',
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    {
      name: 'appium_context',
      args: { action: 'list', sessionId: 'session-1' },
    },
    {
      name: 'appium_context',
      args: {
        action: 'switch',
        context: 'WEBVIEW_ai.aglit.mobile',
        sessionId: 'session-1',
      },
    },
    {
      name: 'appium_find_element',
      args: {
        strategy: 'css selector',
        selector: '[aria-label="Tasks"]',
        sessionId: 'session-1',
      },
    },
    {
      name: 'appium_gesture',
      args: { action: 'tap', elementUUID: 'web-element-1', sessionId: 'session-1' },
    },
    {
      name: 'appium_context',
      args: { action: 'switch', context: 'NATIVE_APP', sessionId: 'session-1' },
    },
  ]);

  calls.length = 0;
  const cssResult = await backend.execute('phone-1', {
    action: 'tap',
    selector: '.aglit-new-chat-composer-input',
    using: 'css selector',
  });
  assert.equal(cssResult.ok, true);
  assert.deepEqual(calls[2], {
    name: 'appium_find_element',
    args: {
      strategy: 'css selector',
      selector: '.aglit-new-chat-composer-input',
      sessionId: 'session-1',
    },
  });

  calls.length = 0;
  const xpathResult = await backend.execute('phone-1', {
    action: 'tap',
    selector: "//*[@contenteditable='true']",
    using: 'xpath',
  });
  assert.equal(xpathResult.ok, true);
  assert.deepEqual(calls[2], {
    name: 'appium_find_element',
    args: {
      strategy: 'xpath',
      selector: "//*[@contenteditable='true']",
      sessionId: 'session-1',
    },
  });

  calls.length = 0;
  const setValueResult = await backend.execute('phone-1', {
    action: 'setValue',
    selector: 'Message composer',
    using: 'accessibility id',
    text: 'physical marker',
  });
  assert.equal(setValueResult.ok, true);
  assert.deepEqual(calls[3], {
    name: 'appium_set_value',
    args: { elementUUID: 'web-element-1', text: 'physical marker', sessionId: 'session-1' },
  });
  assert.equal(fetchCalls.length, 0);
  assert.deepEqual(calls.at(-1), {
    name: 'appium_context',
    args: { action: 'switch', context: 'NATIVE_APP', sessionId: 'session-1' },
  });
});

test('rejects setValue without an explicit selector', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name, args) {
        calls.push({ name, args });
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    },
    bootstrapWda: async () => {
      throw new Error('warm session should not bootstrap');
    },
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    wdaSessionId: 'wda-session-1',
    bundleId: 'ai.aglit.mobile',
    port: 18100,
  });

  await assert.rejects(
    backend.execute('phone-1', {
      action: 'setValue',
      text: 'one canonical value',
    }),
    /setValue requires an explicit selector/
  );
  assert.deepEqual(calls, []);
});

test('dismisses the software keyboard through the Appium mobile keyboard command', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name, args) {
        calls.push({ name, args });
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    },
    bootstrapWda: async () => {
      throw new Error('warm session should not bootstrap');
    },
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    wdaSessionId: 'wda-session-1',
    bundleId: 'ai.aglit.mobile',
    port: 18100,
  });

  const result = await backend.execute('phone-1', { action: 'hideKeyboard' });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    {
      name: 'appium_mobile_keyboard',
      args: { action: 'hide', sessionId: 'session-1' },
    },
  ]);
});

test('repairs an explicitly rejected Appium session once on the same device', async () => {
  let tapCalls = 0;
  const invalidations = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name) {
        assert.equal(name, 'appium_perform_actions');
        tapCalls += 1;
        if (tapCalls === 1) throw new Error('invalid session id');
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    },
    fetch: async () => {
      throw new Error('coordinate taps should not use WDA fetch');
    },
    bootstrapWda: async () => ({ ok: false }),
  });
  backend.sessions.set('phone-1', {
    sessionId: 'session-1',
    wdaSessionId: 'wda-session-1',
    bundleId: null,
    port: 18100,
  });
  backend.invalidate = async (udid, options) => {
    invalidations.push({ udid, options });
    backend.sessions.delete(udid);
  };
  backend.startSession = async udid => {
    backend.sessions.set(udid, {
      sessionId: 'session-2',
      wdaSessionId: 'wda-session-2',
      bundleId: null,
      port: 18100,
    });
    return backend.sessions.get(udid);
  };

  const result = await backend.execute('phone-1', { action: 'tap', x: 12, y: 34 });

  assert.equal(result.ok, true);
  assert.equal(result.sessionId, 'session-2');
  assert.equal(tapCalls, 2);
  assert.equal(invalidations.length, 1);
  assert.equal(invalidations[0].udid, 'phone-1');
  assert.equal(invalidations[0].options.resetProxy, true);
  assert.ok(invalidations[0].options.timeoutMs > 0 && invalidations[0].options.timeoutMs <= 25_000);
  assert.match(backend.lastRecoveries.get('phone-1').error, /invalid session/);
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
  backend.waitForWda = async (port, timeoutMs) => calls.push({ port, timeoutMs });

  await backend.keepAliveIdleSessions();

  assert.deepEqual(calls, [{ port: 18100, timeoutMs: 1_500 }]);
  assert.equal(backend.sessions.get('phone-1').sessionId, 'session-1');
  assert.equal(backend.activeCommands.get('phone-1'), 0);
});

test('preserves an idle session when only the WDA status probe is unavailable', async () => {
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
  backend.waitForWda = async () => {
    throw new Error('WDA proxy did not become ready: read ECONNRESET');
  };
  backend.invalidate = async udid => backend.sessions.delete(udid);
  backend.stopProxy = async () => {};
  backend.ensureProxy = async () => {};

  await backend.keepAliveIdleSessions();

  assert.equal(backend.sessions.get('phone-1').sessionId, 'session-1');
  assert.equal(backend.lastRecoveries.get('phone-1').action, 'keepAlive');
});

test('preserves an idle session when WDA recovers after the short keepalive probe', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool() {
        throw new Error('unexpected Appium call');
      },
    },
    bootstrapWda: async () => ({ ok: false }),
  });
  backend.sessions.set('phone-1', { sessionId: 'session-1', bundleId: null, port: 18100 });
  backend.lastCommands.set('phone-1', new Date(Date.now() - 20_000).toISOString());
  backend.waitForWda = async (port, timeoutMs) => {
    calls.push({ port, timeoutMs });
    if (timeoutMs === 1_500) {
      throw new Error('WDA proxy did not become ready: fetch failed');
    }
  };

  await backend.keepAliveIdleSessions();

  assert.deepEqual(calls, [
    { port: 18100, timeoutMs: 1_500 },
    { port: 18100, timeoutMs: 10_000 },
  ]);
  assert.equal(backend.sessions.get('phone-1').sessionId, 'session-1');
  assert.equal(backend.lastRecoveries.has('phone-1'), false);
});

test('Home backgrounds indefinitely through native lifecycle while volume remains a hardware key', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({
    client: {
      async callTool(name, args) {
        calls.push({ name, args });
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    },
  });
  backend.sessions.set('phone', { sessionId: 'session', bundleId: 'ai.aglit.mobile' });
  await backend.execute('phone', { action: 'key', key: 'HOME' });
  await backend.execute('phone', { action: 'key', key: 'VOLUME_UP' });
  assert.deepEqual(calls, [
    {
      name: 'appium_app_lifecycle',
      args: { action: 'background', seconds: -1, sessionId: 'session' },
    },
    { name: 'appium_mobile_press_key', args: { key: 'VOLUME_UP', sessionId: 'session' } },
  ]);
});

test('does not replay input with an unknown outcome or destroy its session after a socket failure', async () => {
  const backend = new AppiumIphoneBackend({ bootstrapWda: async () => ({ ok: true }) });
  let attempts = 0;
  let invalidated = false;
  backend.executeOnce = async () => { attempts++; throw new Error('read ECONNRESET'); };
  backend.invalidate = async () => { invalidated = true; };
  await assert.rejects(backend.executeWithRecovery('phone', { action: 'tap', x: 10, y: 20 }), /result is unknown.*not replayed/);
  assert.equal(attempts, 1);
  assert.equal(invalidated, false);
});

test('read-only capture can recover a broken connection within the same device', async () => {
  const backend = new AppiumIphoneBackend({ bootstrapWda: async () => ({ ok: true }) });
  let attempts = 0;
  backend.executeOnce = async () => { if (++attempts === 1) throw new Error('read ECONNRESET'); return { ok: true }; };
  backend.invalidate = async () => {};
  backend.startSession = async () => {};
  assert.deepEqual(await backend.executeWithRecovery('phone', { action: 'screenshot' }), { ok: true });
  assert.equal(attempts, 2);
});

test('capture timeout recovers once without replaying timed-out input', async () => {
  for (const action of ['screenshot', 'tap']) {
    const backend = new AppiumIphoneBackend({ bootstrapWda: async () => ({ ok: true }) });
    let attempts = 0;
    let recoveries = 0;
    backend.executeOnce = async () => {
      if (++attempts === 1) throw new Error('Appium MCP tools/call timed out after 45000ms');
      return { ok: true };
    };
    backend.invalidate = async () => { recoveries++; };
    backend.startSession = async () => {};
    if (action === 'screenshot') {
      assert.deepEqual(await backend.executeWithRecovery('phone', { action }), { ok: true });
      assert.equal(attempts, 2);
      assert.equal(recoveries, 1);
    } else {
      await assert.rejects(backend.executeWithRecovery('phone', { action }), /unknown.*not replayed/);
      assert.equal(attempts, 1);
      assert.equal(recoveries, 0);
    }
  }
});

test('session recovery releases the stuck transport before deleting the Appium session', async () => {
  const calls = [];
  const backend = new AppiumIphoneBackend({ client: {
    callTool: async (name, args) => {
      assert.equal(calls[0], 'stopProxy');
      calls.push(args.action);
    },
  } });
  backend.sessions.set('phone', { sessionId: 'stuck-session' });
  backend.stopProxy = async () => { calls.push('stopProxy'); };
  await backend.invalidate('phone', { resetProxy: true });
  assert.deepEqual(calls, ['stopProxy', 'delete']);
  assert.equal(backend.sessions.has('phone'), false);
});

test('session invalidation uses the caller cleanup timeout', async () => {
  let timeout;
  const backend = new AppiumIphoneBackend({ client: {
    callTool: async (_name, _args, timeoutMs) => { timeout = timeoutMs; },
  } });
  backend.sessions.set('phone', { sessionId: 'old-session' });
  await backend.invalidate('phone', { timeoutMs: 5000 });
  assert.equal(timeout, 5000);
  assert.equal(backend.sessions.has('phone'), false);
});

test('WDA readiness deadline aborts a real HTTP request that never responds', async () => {
  const http = require('node:http');
  let requests = 0;
  const server = http.createServer(() => { requests++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const backend = new AppiumIphoneBackend({});
  const started = Date.now();
  try {
    await assert.rejects(backend.waitForWda(server.address().port, 200), /did not become ready/);
    assert.ok(Date.now() - started < 1500, 'readiness must not wait for the HTTP default timeout');
    assert.equal(requests, 1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('opposite landscape reuses the owned native session without an MCP enum alias', async () => {
  const requests = [];
  const backend = new AppiumIphoneBackend({
    client: { async callTool() { throw new Error('MCP orientation cannot encode opposite landscape'); } },
    fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ value: null }) };
    },
  });
  backend.sessions.set('phone-1', { sessionId: 'appium-1', wdaSessionId: 'wda-1', port: 18123 });
  try {
    const result = await backend.execute('phone-1', { action: 'orientation', orientation: 'LANDSCAPE_RIGHT' });
    assert.equal(result.ok, true);
    assert.deepEqual(requests, [{
      url: 'http://127.0.0.1:18123/session/wda-1/orientation',
      body: { orientation: 'UIA_DEVICE_ORIENTATION_LANDSCAPERIGHT' },
    }]);
  } finally {
    clearInterval(backend.keepAliveTimer);
  }
});
