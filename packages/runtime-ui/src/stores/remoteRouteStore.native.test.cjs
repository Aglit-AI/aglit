const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function fixture(nativeId, native = true) {
  const window = new EventTarget();
  window.location = new URL('https://console.aglit.ai/devices/current-device/chats/current-chat');
  window.__AGLIT_REMOTE_DEVICE_ID__ = nativeId;
  const values = new Map();
  window.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  window.history = { state: null, replaceState(state, _, url) { this.state = state; window.location = new URL(url, window.location); },
    pushState(state, _, url) { this.replaceState(state, _, url); } };
  window.setTimeout = () => 0;
  const eventName = 'aglit:remote-route-change';
  const devicePath = id => '/devices/' + id + '/chats';
  const imports = {
    '@aglit-ai/types': { REMOTE_ROUTE_CHANGED_EVENT: eventName,
      buildRemoteBrowserRoutePath: (_, input) => devicePath(input.deviceId ?? input.employeeId) + (input.sessionId ? '/' + input.sessionId : '') },
    '@aglit-ai/public-api-client/browser-native-bootstrap': { getNativeRemoteDeviceId: () => native ? window.__AGLIT_REMOTE_DEVICE_ID__ : null },
    '../api/private-native-runtime': { mobileNativeRuntimeBridge: () => null },
    '../config/api': { buildCanonicalRemoteDevicePath: devicePath,
      buildCanonicalRemoteDeviceViewPath: (id, view) => '/devices/' + id + '/' + view },
    '../config/remote-route-paths': { matchRemoteRoute: pathname => {
      const match = /^\/devices\/([^/]+)\/chats(?:\/([^/]+))?$/.exec(pathname);
      return { matched: Boolean(match), deviceId: match?.[1] ?? null, sessionId: match?.[2] ?? null, page: match?.[2] ? 'chat' : 'new-chat' };
    } },
    '../utils/mobileEmbed': { detectMobileEmbed: () => native },
    './remoteScopeStore': { useRemoteScopeStore: { getState: () => ({ setRouteScope() {} }) } },
  };
  const module = { exports: {} };
  const code = transformSync(fs.readFileSync(path.join(__dirname, 'remoteRouteStore.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  class CustomEvent extends Event { constructor(type, options) { super(type); this.detail = options?.detail; } }
  vm.runInNewContext(code, { module, exports: module.exports, window, URL, CustomEvent,
    require(id) { return id in imports ? imports[id] : require(id); } });
  return { window, CustomEvent, store: module.exports.useRemoteRouteStore, eventName };
}

test('bridge readiness resends the initial route when native still pins the previous employee', () => {
  const f = fixture('previous-device');
  const events = [];
  f.window.addEventListener(f.eventName, event => events.push(event.detail));
  f.window.dispatchEvent(new f.CustomEvent('aglitMobileBridgeReady'));
  assert.equal(events.length, 1);
  assert.equal(events[0].navigation, 'hydrate');
  assert.equal(events[0].route.deviceId, 'current-device');
  assert.equal(events[0].route.sessionId, 'current-chat');
  assert.equal(f.window.__AGLIT_REMOTE_DEVICE_ID__, 'previous-device', 'the store must not overwrite the native binding');
});

test('the native confirmation cannot trigger a route hydration feedback loop', () => {
  const f = fixture('previous-device');
  let events = 0;
  f.window.addEventListener(f.eventName, event => {
    events++;
    assert.ok(events < 3);
    f.window.__AGLIT_REMOTE_DEVICE_ID__ = event.detail.route.deviceId;
    f.window.dispatchEvent(new f.CustomEvent('aglitMobileBridgeRuntimeUpdated'));
  });
  f.store.getState().hydrateFromLocation();
  assert.equal(events, 1);
  f.store.getState().hydrateFromLocation();
  assert.equal(events, 1);
});

test('matching, absent and non-native bindings do not replay an unchanged route', () => {
  for (const [id, native] of [['current-device', true], [null, true], ['previous-device', false]]) {
    const f = fixture(id, native);
    let events = 0;
    f.window.addEventListener(f.eventName, () => events++);
    f.store.getState().hydrateFromLocation();
    assert.equal(events, 0);
  }
});

test('normalization preserves a fullscreen target during owner resolution and clears it on a confirmed owner change', () => {
  const f = fixture('current-device');
  f.window.location = new URL('https://console.aglit.ai/devices/current-device/chats?employeeId=owner&registeredDeviceId=phone&desktopFullscreen=1');
  f.store.getState().hydrateFromLocation();
  f.store.getState().replaceRoute({ employeeId: null });
  assert.equal(f.window.location.searchParams.get('employeeId'), 'owner');
  assert.equal(f.window.location.searchParams.get('registeredDeviceId'), 'phone');
  assert.equal(f.window.location.searchParams.get('desktopFullscreen'), '1');
  f.store.getState().replaceRoute({ employeeId: 'other-owner' });
  assert.equal(f.window.location.searchParams.get('registeredDeviceId'), null);
  assert.equal(f.window.location.searchParams.get('desktopFullscreen'), null);
});
