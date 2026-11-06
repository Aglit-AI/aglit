// Focused behavioral coverage requested for the E2EE repair; no external test runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };
const noop = () => {};
function load(path, bindings = {}) {
  const source = read(path).replace(/^import[\s\S]*?;\s*$/gm, '');
  const context = vm.createContext({ URL, console: quiet, Uint8Array, ...bindings });
  vm.runInContext(stripTypeScriptTypes(source).replace(/\bexport\s+/g, ''), context);
  return context;
}
const security = load('./mobileWebViewSecurity.ts');
const trusted = 'https://console.example.invalid';

test('native origin policy rejects redirects, credentials, foreign subframes and unsafe schemes', () => {
  assert.equal(security.resolveTrustedMobileWebOrigin(trusted + '/chat'), trusted);
  assert.throws(() => security.resolveTrustedMobileWebOrigin('http://localhost:9000'));
  assert.equal(security.resolveTrustedMobileWebOrigin('http://localhost:9000', true), 'http://localhost:9000');
  for (const url of ['https://console.example.invalid.attacker.invalid/', 'http://console.example.invalid/', 'https://user@console.example.invalid/', 'file:///secret', 'about:blank', 'blob:https://console.example.invalid/abc', 'javascript:alert(1)']) {
    assert.equal(security.isTrustedMobileWebUrl(url, trusted), false, url);
  }
  assert.equal(security.mobileWebNavigationDecision({ url: trusted + '/devices/1', navigationType: 'other' }, trusted), 'allow');
  assert.equal(security.mobileWebNavigationDecision({ url: 'https://outside.invalid', navigationType: 'other' }, trusted), 'block');
  assert.equal(security.mobileWebNavigationDecision({ url: 'https://outside.invalid', navigationType: 'click' }, trusted), 'external');
  assert.equal(security.mobileWebNavigationDecision({ url: 'https://outside.invalid', navigationType: 'click', isTopFrame: false }, trusted), 'block');
});

function pageAt(url, isSubframe = false) {
  const element = { style: { setProperty: noop }, setAttribute: noop, getAttribute: () => null, appendChild: noop, classList: { add: noop, remove: noop }, dataset: {} };
  const document = { readyState: 'complete', documentElement: element, body: { ...element, innerText: '' }, head: element, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ ...element }), getElementById: () => null, cookie: '' };
  const messages = [];
  const window = { location: new URL(url), addEventListener: noop, dispatchEvent: noop, setTimeout: () => 1, clearTimeout: noop, setInterval: () => 1, clearInterval: noop, localStorage: { getItem: () => null, setItem: noop, removeItem: noop }, ReactNativeWebView: { postMessage: value => messages.push(JSON.parse(value)) } };
  window.self = window;
  window.top = isSubframe ? {} : window;
  return { window, document, messages, context: vm.createContext({ window, document, console: quiet, performance, setTimeout: () => 1, clearTimeout: noop, setInterval: () => 1, clearInterval: noop, MutationObserver: class { observe() {} }, CustomEvent: class {}, URL }) };
}

function buildBridge() {
  const builder = load('../hooks/useMobileWebViewBridgeScript.ts', {
    Platform: { OS: 'ios' }, AppState: { currentState: 'active' },
    MOBILE_WEB_AUTHN_SCRIPT: '',
    MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE: 'routeChanged', REMOTE_ROUTE_CHANGED_EVENT: 'routeChanged',
    inferSigningAlgorithm: () => 'Ed25519', TRUSTED_MOBILE_WEB_ORIGIN: trusted,
    ...Object.fromEntries(['guardMobileWebViewScript', 'publicMobileSigningMaterial', 'publicMobileEncryptionMaterial'].map(name => [name, security[name]])),
  });
  return builder.buildMobileWebViewBridgeScript({
    currentAccessToken: 'SYNTHETIC_ACCESS', userEmail: 'synthetic@example.invalid',
    nativeSessionScopeId: 'scope-a', remoteSessionIdToRestore: 'session-a',
    remoteSessionTokenToRestore: 'SYNTHETIC_TOKEN', remoteDeviceId: 'device-a',
    signingKeysToRestore: { privateKeyBase64: 'DO_NOT_EXPORT_SIGNING_PRIVATE', publicKeyBase64: 'public-signing' },
    encryptionKeysToRestore: { privateKeyBase64: 'DO_NOT_EXPORT_ECDH_PRIVATE', publicKeyBase64: 'client-public', serverPublicKeyBase64: 'server-public' },
    derivedAesKeyBase64: 'DO_NOT_EXPORT_AES', surfaceMode: 'chat',
    parseCompositeEmployeeId: value => ({ employeeId: value }),
  });
}

test('actual generated bridge never serializes private material and rejects untrusted reinjection/subframes', () => {
  const script = buildBridge();
  for (const secret of ['DO_NOT_EXPORT_SIGNING_PRIVATE', 'DO_NOT_EXPORT_ECDH_PRIVATE', 'DO_NOT_EXPORT_AES']) assert.equal(script.includes(secret), false);
  for (const page of [pageAt('https://attacker.invalid'), pageAt(trusted, true)]) {
    vm.runInContext(script, page.context);
    assert.equal(page.window.__AGLIT_RESTORED_ENCRYPTION_KEYS__, undefined);
    assert.equal(page.window.__AGLIT_MOBILE_SIGN_REQUEST__, undefined);
    assert.equal(page.document.cookie, '');
  }
  const page = pageAt(trusted);
  vm.runInContext(script, page.context);
  assert.equal(page.window.__AGLIT_RESTORED_ENCRYPTION_KEYS__.nativeBridge, true);
  assert.equal(page.window.__AGLIT_RESTORED_ENCRYPTION_KEYS__.privateKeyBase64, undefined);
  assert.equal(page.window.__AGLIT_RESTORED_SIGNING_KEYS__.privateKeyBase64, undefined);
  assert.equal(typeof page.window.__AGLIT_MOBILE_CRYPTO_REQUEST__, 'function');
  // Redirect between native callback and actual execution must not receive refreshed credentials.
  page.window.location = new URL('https://attacker.invalid');
  delete page.window.__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  vm.runInContext(script, page.context);
  assert.equal(page.window.__AGLIT_RESTORED_ENCRYPTION_KEYS__, undefined);
});

test('bridge crypto requests bind current native scope and return only correlated results', async () => {
  const page = pageAt(trusted);
  vm.runInContext(buildBridge(), page.context);
  const promise = page.window.__AGLIT_MOBILE_CRYPTO_REQUEST__({ operation: 'getKeyHandle', scopeId: 'forged', deviceId: 'other' });
  const request = page.messages.findLast(message => message.type === 'remoteSessionCrypto');
  assert.equal(request.scopeId, 'scope-a');
  assert.equal(request.deviceId, 'device-a');
  assert.equal(request.sessionId, 'session-a');
  page.window.__AGLIT_HANDLE_MOBILE_CRYPTO_RESPONSE__({ id: request.id, result: 'native:opaque' });
  assert.equal(await promise, 'native:opaque');
});

test('a visible pairing challenge survives the hydration deadline without marking the chat ready', () => {
  const recovery = load('./mobileWebViewRuntimeRecovery.ts');
  for (const marker of ['[data-aglit-auth-challenge="true"]', 'input[autocomplete="one-time-code"]']) {
    const page = pageAt(trusted);
    const timers = [];
    const intervals = [];
    const cleared = [];
    let challengeVisible = true;
    page.context.setTimeout = callback => { timers.push(callback); return timers.length; };
    page.context.setInterval = callback => { intervals.push(callback); return intervals.length; };
    page.context.clearInterval = id => cleared.push(id);
    page.document.querySelector = selector => challengeVisible && selector.includes(marker) ? {} : null;
    vm.runInContext(buildBridge(), page.context);
    const report = timers.find(callback => callback.toString().includes("type: 'webViewDocumentState'"));
    assert.equal(typeof report, 'function');
    report();
    const state = page.messages.findLast(message => message.type === 'webViewDocumentState');
    assert.equal(state.hasAuthChallenge, true);
    assert.equal(state.hasMainDebug, false);
    assert.equal(recovery.shouldRecoverMobileWebViewHydration({ ...state, bridgeElapsedMs: 120000 }), false);
    const intervalIndex = intervals.findIndex(callback => callback.toString().includes('chatReadinessAttempts'));
    assert.ok(intervalIndex >= 0);
    for (let second = 0; second < 120; second++) intervals[intervalIndex]();
    assert.equal(cleared.includes(intervalIndex + 1), false);
    challengeVisible = false;
    for (let second = 0; second < 60; second++) intervals[intervalIndex]();
    assert.equal(cleared.includes(intervalIndex + 1), true);
  }
  assert.equal(recovery.shouldRecoverMobileWebViewHydration({ hasMainDebug: false, bridgeElapsedMs: 120000 }), true);
  assert.equal(recovery.shouldRecoverMobileWebViewHydration({ hasMainDebug: false, hasAuthChallenge: 'true', bridgeElapsedMs: 120000 }), true);
});

test('all injected credential refreshes are guarded inside the destination document', () => {
  const injector = load('./mobileInjectedJavaScript.ts', { TRUSTED_MOBILE_WEB_ORIGIN: trusted, guardMobileWebViewScript: security.guardMobileWebViewScript });
  const script = injector.buildSafeMobileInjectedJavaScript('window.syntheticSecret = "private";', 'test');
  const foreign = pageAt('https://attacker.invalid');
  vm.runInContext(script, foreign.context);
  assert.equal(foreign.window.syntheticSecret, undefined);
  const valid = pageAt(trusted);
  vm.runInContext(script, valid.context);
  assert.equal(valid.window.syntheticSecret, 'private');
});

test('actual WebView callbacks block redirects, externalize links/windows and skip foreign load-end injection', () => {
  const source = read('../components/pages/MobileAuthenticatedWebViewPage.tsx');
  const opened = [];
  const injected = [];
  let stops = 0;
  const pending = { current: true };
  const documentUrl = { current: trusted + '/chat' };
  const context = vm.createContext({
    TRUSTED_MOBILE_WEB_ORIGIN: trusted,
    isTrustedMobileWebUrl: security.isTrustedMobileWebUrl,
    mobileWebNavigationDecision: security.mobileWebNavigationDecision,
    externalMobileWebUrl: security.externalMobileWebUrl,
    Linking: { openURL: async url => opened.push(url) },
    openLegalDocument: () => false,
    Platform: { OS: 'ios' },
    webViewRef: { current: { injectJavaScript: value => injected.push(value), stopLoading: () => { stops++; } } },
    documentBridgeInjectionPendingRef: pending, documentUrlRef: documentUrl,
    documentBridgeScript: 'bridge', safeAreaScript: 'safe-area', onLoadStart: noop, onLoadEnd: noop,
  });
  const callback = name => {
    const start = source.indexOf(`${name}={`) + name.length + 2;
    assert.ok(start > name.length + 2);
    const end = source.indexOf('\n        }}', start) + '\n        }'.length;
    return vm.runInContext('(' + source.slice(start, end) + ')', context);
  };
  const navigation = callback('onShouldStartLoadWithRequest');
  assert.equal(navigation({ url: trusted + '/next', navigationType: 'other' }), true);
  assert.equal(navigation({ url: 'https://outside.invalid/redirect', navigationType: 'other' }), false);
  assert.equal(opened.length, 0);
  assert.equal(navigation({ url: 'https://outside.invalid/link', navigationType: 'click' }), false);
  assert.equal(opened[0], 'https://outside.invalid/link');
  const openWindow = callback('onOpenWindow');
  openWindow({ nativeEvent: { targetUrl: 'https://outside.invalid/window' } });
  assert.equal(opened[1], 'https://outside.invalid/window');
  openWindow({ nativeEvent: { targetUrl: 'javascript:alert(1)' } });
  assert.equal(opened.length, 2);
  const loadStart = callback('onLoadStart');
  const loadEnd = callback('onLoadEnd');
  loadStart({ nativeEvent: { url: 'https://outside.invalid/redirect' } });
  loadEnd({ nativeEvent: { url: 'https://outside.invalid/redirect' } });
  assert.equal(stops, 1);
  assert.equal(injected.length, 0);
  loadStart({ nativeEvent: { url: trusted + '/next' } });
  loadEnd({ nativeEvent: { url: trusted + '/next' } });
  assert.equal(injected.length, 1);
});

test('actual native message handler ignores foreign origin and accepts the trusted origin', async () => {
  let signouts = 0;
  const ref = current => ({ current });
  const store = selector => selector(new Proxy({}, { get: () => noop }));
  const hook = load('../hooks/useMobileChatWebViewBridge.ts', {
    useCallback: fn => fn, useRef: ref, useEffect: noop, Platform: { OS: 'ios' },
    useAnywhereAccessStore: store, useMobileActiveSessionsStore: store,
    TRUSTED_MOBILE_WEB_ORIGIN: trusted, isTrustedMobileWebUrl: security.isTrustedMobileWebUrl,
    createMobileNativeCrypto: () => ({}), deliverMobileEmployeeRouteTarget: () => false,
  });
  const { handleWebViewMessage } = hook.useMobileChatWebViewBridge({ runtime: {}, chatWebViewRef: ref(null), clearAuthState: () => { signouts++; } });
  for (const url of [undefined, 'https://attacker.invalid', 'https://console.example.invalid.attacker.invalid']) {
    await handleWebViewMessage({ nativeEvent: { url, data: JSON.stringify({ type: 'mobileAccountSignOut' }) } });
  }
  assert.equal(signouts, 0);
  await handleWebViewMessage({ nativeEvent: { url: trusted + '/chat', data: JSON.stringify({ type: 'mobileAccountSignOut' }) } });
  assert.equal(signouts, 1);
});

test('native crypto handles cannot outlive their account, device, token or session scope', () => {
  const bytes = value => new Uint8Array(Buffer.from(value, 'base64'));
  const base64 = value => Buffer.from(value).toString('base64');
  const aes = (key, nonce) => ({
    encrypt(data) { const cipher = createCipheriv('aes-256-gcm', key, nonce); return new Uint8Array(Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()])); },
    decrypt(data) { const cipher = createDecipheriv('aes-256-gcm', key, nonce); cipher.setAuthTag(data.slice(-16)); return new Uint8Array(Buffer.concat([cipher.update(data.slice(0, -16)), cipher.final()])); },
  });
  const native = load('./mobileNativeCrypto.ts', {
    ExpoCrypto: { getRandomBytes: count => new Uint8Array(randomBytes(count)) }, gcm: aes,
    deriveRemoteSessionAesKeyFromEcdh: () => new Uint8Array(32).fill(7),
    remoteSessionBase64ToBytes: bytes, remoteSessionBytesToBase64: base64,
    encryptRemoteSessionPayload(payload, key, random) { const nonce = random(12); return { nonce: base64(nonce), ciphertext: base64(aes(key, nonce).encrypt(Buffer.from(JSON.stringify(payload)))) }; },
    decryptRemoteSessionPayload(key, envelope) { return JSON.parse(Buffer.from(aes(key, bytes(envelope.nonce)).decrypt(bytes(envelope.ciphertext))).toString()); },
  });
  let context = { scopeId: 'scope-a', accountId: 'account-a', deviceId: 'device-a', sessionId: 'session-a', sessionToken: 'token-a', privateKeyBase64: 'private', publicKeyBase64: 'public', serverPublicKeyBase64: 'server' };
  const manager = native.createMobileNativeCrypto(() => context);
  const scope = { scopeId: 'scope-a', deviceId: 'device-a', sessionId: 'session-a' };
  const handle = manager.request({ ...scope, operation: 'getKeyHandle' });
  assert.match(handle, /^native:/);
  assert.equal(manager.request({ ...scope, operation: 'getKeyHandle' }), handle);
  const envelope = manager.request({ ...scope, operation: 'encrypt', payload: { ok: true } });
  assert.equal(manager.request({ ...scope, operation: 'decrypt', envelope, keyHandle: handle }).ok, true);
  const binary = manager.request({ ...scope, operation: 'encryptBinary', dataBase64: base64(Buffer.from('audio')) });
  assert.equal(Buffer.from(manager.request({ ...scope, operation: 'decryptBinary', dataBase64: binary, keyHandle: handle }), 'base64').toString(), 'audio');
  const tampered = Buffer.from(binary, 'base64'); tampered[20] ^= 1;
  assert.throws(() => manager.request({ ...scope, operation: 'decryptBinary', dataBase64: tampered.toString('base64'), keyHandle: handle }));
  assert.throws(() => manager.request({ ...scope, deviceId: 'other', operation: 'getKeyHandle' }), /scope_mismatch/);
  assert.throws(() => manager.request({ ...scope, scopeId: 'old', operation: 'getKeyHandle' }), /scope_mismatch/);
  assert.throws(() => manager.request({ ...scope, operation: 'getDerivedAesKeyBase64' }), /unknown_operation/);
  context = { ...context, sessionToken: 'replacement-token' };
  assert.throws(() => manager.request({ ...scope, operation: 'decrypt', envelope, keyHandle: handle }), /stale_key_handle/);
  const replacement = manager.request({ ...scope, operation: 'getKeyHandle' });
  assert.notEqual(replacement, handle);
  context = { ...context, accountId: null };
  assert.throws(() => manager.request({ ...scope, operation: 'getKeyHandle' }), /scope_mismatch/);
});

test('native bootstrap acknowledges only after scoped verification and ignores legacy key adoption', async () => {
  const replies = [];
  const ref = current => ({ current });
  const store = selector => selector(new Proxy({}, { get: () => noop }));
  let resolveVerification;
  let attempts = 0;
  const scope = ref({ scopeId: 'scope-a', deviceId: 'device-a', accountId: 'account-a' });
  const signingKeys = ref({ privateKeyBase64: 'native-private', publicKeyBase64: 'native-public' });
  const hook = load('../hooks/useMobileChatWebViewBridge.ts', {
    useCallback: fn => fn, useRef: ref, useEffect: noop, Platform: { OS: 'ios' },
    useAnywhereAccessStore: store, useMobileActiveSessionsStore: store,
    TRUSTED_MOBILE_WEB_ORIGIN: trusted, isTrustedMobileWebUrl: security.isTrustedMobileWebUrl,
    createMobileNativeCrypto: () => ({}), deliverMobileEmployeeRouteTarget: () => false,
    injectSafeMobileJavaScript: (_view, _label, script) => replies.push(script),
  });
  const { handleWebViewMessage } = hook.useMobileChatWebViewBridge({
    runtime: { signingKeysRef: signingKeys }, chatWebViewRef: ref({}), nativeSessionScopeRef: scope,
    acceptWebSessionSnapshot: () => { attempts++; return new Promise(resolve => { resolveVerification = resolve; }); },
  });
  const event = payload => ({ nativeEvent: { url: trusted, data: JSON.stringify(payload) } });
  const request = { type: 'remoteSessionCrypto', operation: 'commitBootstrap', id: 'commit-1', scopeId: 'scope-a', deviceId: 'device-a', payload: { scopeId: 'scope-a', deviceId: 'device-a', sessionId: 'new-session' } };
  const pending = handleWebViewMessage(event(request));
  assert.equal(attempts, 1);
  assert.equal(replies.length, 0);
  resolveVerification(true);
  await pending;
  assert.match(replies[0], /"result":true/);
  await handleWebViewMessage(event({ ...request, deviceId: 'other' }));
  assert.equal(attempts, 1);
  assert.match(replies[1], /scope_mismatch/);
  await handleWebViewMessage(event({ type: 'signingKeys', privateKeyBase64: 'attacker', publicKeyBase64: 'attacker' }));
  assert.equal(signingKeys.current.privateKeyBase64, 'native-private');
});
