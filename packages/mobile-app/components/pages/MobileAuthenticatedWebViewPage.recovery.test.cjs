const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm'), ts = require('typescript');
const origin = 'https://staging.example.invalid';
function harness() {
    let slots = [], cursor = 0, effects = [], pending = false, tree, props;
    const timers = new Map();
    let nextTimer = 0;
    function schedule(callback, delay) {
        const timer = ++nextTimer;
        timers.set(timer, { callback, delay });
        return timer;
    }
    const react = { useRef(value) { const i = cursor++; return slots[i] ??= ({ current: value }); }, useState(value) {
            const i = cursor++;
            if (!slots[i])
                slots[i] = { value };
            return [slots[i].value, next => {
                    const v = typeof next === 'function' ? next(slots[i].value) : next;
                    if (!Object.is(v, slots[i].value)) {
                        slots[i].value = v;
                        pending = true;
                    }
                }];
        }, useEffect(fn, deps) {
            const i = cursor++, prior = slots[i];
            if (!prior || !deps || deps.some((v, j) => !Object.is(v, prior.deps[j]))) {
                slots[i] = { deps, cleanup: prior?.cleanup };
                effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn(); });
            }
        } };
    const noop = () => { };
    const native = { Platform: { OS: 'ios' }, AppState: { currentState: 'active', addEventListener: () => ({ remove: noop }) }, Keyboard: { isVisible: () => false, addListener: () => ({ remove: noop }), dismiss: noop }, NativeModules: {}, Linking: { openURL: async () => { } }, KeyboardAvoidingView: 'KeyboardAvoidingView', Pressable: 'Pressable', Text: 'Text', View: 'View' };
    const securityFile = path.resolve(__dirname, '../../utils/mobileWebViewSecurity.ts');
    function compile(file, load) { const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText; const module = { exports: {} }; vm.runInNewContext(source, { module, exports: module.exports, require: load, __DEV__: false, URL, console, setTimeout: schedule, clearTimeout: timer => timers.delete(timer), Date, Math }); return module.exports; }
    const security = compile(securityFile, () => ({}));
    const liveness = compile(path.resolve(__dirname, '../../utils/mobileWebViewLivenessRecovery.ts'), () => ({}));
    const mocks = { react, 'react/jsx-runtime': { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) }, 'react-native': native, 'react-native-webview': { default: 'WebView' }, '@aglit-ai/types': { ACCOUNT_SESSION_SYNC_PATH: '/auth/session/sync' }, '../../voice/privateMetroRefresh': { holdPrivateMetroRefresh: noop }, '../../config/mobileBrowserPolicy': { mobileAppBoundDomains: true }, '../MobileLegalDocuments': { useMobileLegalDocuments: () => () => false }, '../MobileSubscriptionGate': { useMobileSubscriptionPlans: () => null }, '../MobileStartupStatus': { MobileStartupStatus: 'MobileStartupStatus' }, '../../utils/mobileWebSurface': { MOBILE_WEB_SURFACE_CSS: '' }, '../../config/mobileWebViewSecurity': { TRUSTED_MOBILE_WEB_ORIGIN: origin }, '../../utils/mobileWebViewSecurity': security, '../../utils/mobileWebViewDocumentBridge': { buildMobileWebViewDocumentBridge: x => x }, '../../utils/mobileWebViewLivenessRecovery': liveness, '../../utils/mobileWebViewRuntimeRecovery': { isMobileWebViewDocumentHttpError: (a, b) => Boolean(a && b && a === b) } };
    const page = compile(path.join(__dirname, 'MobileAuthenticatedWebViewPage.tsx'), name => {
        if (!(name in mocks))
            throw Error('Unmocked module ' + name);
        return mocks[name];
    }).MobileAuthenticatedWebViewPage;
    const base = { styles: {}, ready: false, webViewRef: { current: { injectJavaScript: noop } }, bridgeScript: 'true;', reloadKey: 0, onRetry: noop, onReturnToSignIn: noop, safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 } };
    function render(next) {
        props = { ...base, ...next };
        let count = 0;
        do {
            pending = false;
            cursor = 0;
            effects = [];
            tree = page(props);
            for (const effect of effects)
                effect();
            if (++count > 12)
                throw Error('Recovery render loop');
        } while (pending);
        return tree;
    }
    function find(type, node = tree) {
        if (!node || typeof node !== 'object')
            return null;
        if (node.type === type)
            return node;
        for (const child of [node.props?.children].flat(Infinity)) {
            const found = find(type, child);
            if (found)
                return found;
        }
        return null;
    }
    return { render, webview: () => find('WebView'), text: () => JSON.stringify(tree), fireTimers(delay) {
        for (const [id, timer] of [...timers]) {
            if (timer.delay === delay && timers.delete(id)) timer.callback();
        }
    } };
}
function source(session) { return { uri: origin + '/auth/session/sync', baseUrl: origin + '/', html: '<form>synthetic-session-' + session + '</form>' }; }
test('a repaired rejected bootstrap uses the fresh handoff and remounts once', () => { const h = harness(), old = source('expired'), fresh = source('renewed'); h.render({ source: old }); const original = h.webview(); assert.ok(original); original.props.onHttpError({ nativeEvent: { url: old.uri, statusCode: 401 } }); h.render({ source: old }); assert.match(h.text(), /Unable to open Aglit/); h.render({ source: fresh, reloadKey: 1 }); assert.equal(h.webview().props.source, fresh); assert.notEqual(h.webview().key, original.key); assert.doesNotMatch(h.text(), /Unable to open Aglit/); const recovered = h.webview(); h.render({ source: fresh, reloadKey: 1 }); assert.equal(h.webview().key, recovered.key); });
test('ordinary bridge and employee refreshes retain the healthy document', () => { const h = harness(), old = source('current'); h.render({ source: old, ready: true }); const original = h.webview(); h.render({ source: source('refreshed'), ready: true, bridgeScript: 'updated;' }); assert.equal(h.webview().props.source, old); assert.equal(h.webview().key, original.key); });
test('iOS remounts a terminated WebView once the native owner supplies a fresh source', () => {
    const h = harness(), current = source('paired'), fresh = source('recovered');
    let retries = 0;
    let terminations = 0;
    let messages = 0;
    const props = {
        source: current,
        ready: true,
        onRetry: () => { retries++; },
        onRendererTerminated: () => { terminations++; },
        onMessage: () => { messages++; },
    };
    const shellReady = { nativeEvent: {
        url: origin + '/remote-access',
        data: JSON.stringify({ type: 'webViewDocumentState', hasEmployeeSelector: true }),
    } };
    h.render(props);
    const original = h.webview();
    original.props.onContentProcessDidTerminate();
    original.props.onMessage(shellReady);
    h.render(props);
    assert.equal(retries, 1);
    assert.equal(terminations, 1);
    assert.equal(messages, 0);
    assert.match(h.text(), /Reopening chat/);
    assert.equal(h.webview().props.source, current);
    assert.equal(h.webview().key, original.key);
    const replacement = { ...props, source: fresh, reloadKey: 1 };
    h.render(replacement);
    assert.equal(h.webview().props.source, fresh);
    assert.notEqual(h.webview().key, original.key);
    original.props.onContentProcessDidTerminate();
    original.props.onMessage(shellReady);
    assert.equal(retries, 1);
    assert.equal(terminations, 1);
    assert.equal(messages, 0);
    h.webview().props.onMessage(shellReady);
    h.render(replacement);
    assert.equal(messages, 1);
    assert.doesNotMatch(h.text(), /Reopening chat/);
});
test('a replacement that never navigates exposes retry instead of leaving the dead chat blank', () => {
    const h = harness();
    h.render({ source: source('paired') });
    h.webview().props.onContentProcessDidTerminate();
    const replacement = { source: source('recovered'), reloadKey: 1 };
    h.render(replacement);
    assert.match(h.text(), /Reopening chat/);
    h.fireTimers(10_000);
    h.render(replacement);
    assert.match(h.text(), /Web content stopped/);
    assert.match(h.text(), /Try again/);
});
function authHarness(status = 200) {
    let completeSignIn;
    let now = 100000;
    const clock = class extends Date {
        static now() { return now; }
    };
    const noop = () => { };
    const values = { publicSessionIdRef: { current: 'synthetic-expired' }, csrfTokenRef: { current: 'synthetic-old-csrf' }, refreshTokenRef: { current: null }, signingKeysRef: { current: { preserved: true } }, encryptionKeysRef: { current: { preserved: true } } };
    let reloads = 0, requests = 0;
    const published = [];
    const props = new Proxy(values, { get(target, key) {
            if (!(key in target)) {
                const value = noop.bind(null);
                value.current = null;
                target[key] = value;
            }
            return target[key];
        } });
    values.setWebViewReloadKey = update => { reloads = update(reloads); published.push(values.publicSessionIdRef.current); };
    const defaultModule = new Proxy({}, { get: () => noop });
    const store = select => select(new Proxy({}, { get: () => noop }));
    const modules = { react: { useCallback: fn => fn, useEffect: noop, useRef: current => ({ current }) }, 'react-native': { Platform: { OS: 'ios' }, Alert: { alert: noop } }, '../../config/mobileRuntimeConfig': { API_BASE_URL: origin + '/api' }, '../../lib/publicApiClient': { createMobilePublicApiClient: () => ({ request: async () => { requests++; return { ok: status === 200, status, json: async () => ({ sessionId: 'synthetic-renewed', csrfToken: 'synthetic-new-csrf' }) }; } }) }, '../useMobileAuthSignIn': { useMobileAuthSignIn: props => { completeSignIn = props.applyAuthPayload; return {}; } }, '../../stores/mobile-account-drawer-store': { useMobileAccountDrawerStore: store }, '../../stores/mobile-main-section-store': { useMobileMainSectionStore: store }, '../../stores/mobile-nav-drawer-store': { useMobileNavDrawerStore: store } };
    const file = path.resolve(__dirname, '../../hooks/core/useAuthSession.ts');
    const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(output, { module, exports: module.exports, require: name => modules[name] || defaultModule, console, setTimeout: () => 1, clearTimeout: noop, Date: clock, Math, Promise });
    const hook = module.exports.useAuthSession(props);
    return { hook, values, published, reloads: () => reloads, requests: () => requests, advance: ms => { now += ms; }, signIn: payload => completeSignIn(payload) };
}
test('successful session transfer publishes a fresh bootstrap after persisting the new handoff', async () => { const h = authHarness(); const a = h.hook.recoverWebSessionSync(), b = h.hook.recoverWebSessionSync(); assert.equal(a, b); await a; assert.equal(h.requests(), 1); assert.equal(h.values.publicSessionIdRef.current, 'synthetic-renewed'); assert.equal(h.values.csrfTokenRef.current, 'synthetic-new-csrf'); assert.equal(h.reloads(), 1); assert.deepEqual(h.published, ['synthetic-renewed']); assert.equal(h.values.signingKeysRef.current.preserved, true); assert.equal(h.values.encryptionKeysRef.current.preserved, true); });
test('a transport failure retains the session and keys without restarting or signing out', async () => { const h = authHarness(503); await h.hook.recoverWebSessionSync(); assert.equal(h.reloads(), 0); assert.equal(h.values.publicSessionIdRef.current, 'synthetic-expired'); assert.equal(h.values.csrfTokenRef.current, 'synthetic-old-csrf'); assert.equal(h.values.signingKeysRef.current.preserved, true); assert.equal(h.values.encryptionKeysRef.current.preserved, true); });
test('recovery waits for its fresh trusted source without consuming the reload request', () => { const h = harness(), old = source('expired'), fresh = source('renewed'); h.render({ source: old }); const initial = h.webview(); h.render({ source: old, reloadKey: 1 }); assert.equal(h.webview().key, initial.key); h.render({ source: { uri: 'https://foreign.example.invalid/' }, reloadKey: 1 }); assert.equal(h.webview().props.source, old); assert.equal(h.webview().key, initial.key); h.render({ source: fresh, reloadKey: 1 }); assert.equal(h.webview().props.source, fresh); assert.notEqual(h.webview().key, initial.key); });
test('a newly issued handoff rejected immediately does not loop through transfers or reloads', async () => { const h = authHarness(); await h.hook.recoverWebSessionSync(); assert.equal(h.reloads(), 1); await h.hook.recoverWebSessionSync(); assert.equal(h.requests(), 1); assert.equal(h.reloads(), 1); assert.equal(h.values.publicSessionIdRef.current, null); assert.equal(h.values.signingKeysRef.current.preserved, true); assert.equal(h.values.encryptionKeysRef.current.preserved, true); });
test('a later genuine expiry can recover again after the immediate-loop guard window', async () => { const h = authHarness(); await h.hook.recoverWebSessionSync(); h.advance(61000); await h.hook.recoverWebSessionSync(); assert.equal(h.requests(), 2); assert.equal(h.reloads(), 2); assert.equal(h.values.publicSessionIdRef.current, 'synthetic-renewed'); assert.equal(h.values.encryptionKeysRef.current.preserved, true); });
test('protected sign-in after rejected replacement rebuilds the failed document with its new session', async () => { const h = authHarness(); await h.hook.recoverWebSessionSync(); await h.hook.recoverWebSessionSync(); assert.equal(h.values.publicSessionIdRef.current, null); await h.signIn({ sessionId: 'synthetic-protected-login', csrfToken: 'synthetic-protected-csrf' }); assert.equal(h.reloads(), 2); assert.equal(h.published[1], 'synthetic-protected-login'); assert.equal(h.values.encryptionKeysRef.current.preserved, true); });
test('ordinary authenticated payload refresh does not replace a healthy document', async () => { const h = authHarness(); await h.signIn({ sessionId: 'synthetic-regular-refresh', csrfToken: 'synthetic-regular-csrf' }); assert.equal(h.reloads(), 0); });
test('explicit account sign-out followed by sign-in cannot reuse the revoked bootstrap', async () => { const h = authHarness(); await h.hook.clearAuthState(); await h.signIn({ sessionId: 'synthetic-new-login', csrfToken: 'synthetic-new-login-csrf' }); assert.equal(h.reloads(), 1); assert.equal(h.published[0], 'synthetic-new-login'); });
