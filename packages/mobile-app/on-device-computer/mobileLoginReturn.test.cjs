'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const esbuild = require('esbuild');

// Exercise App's actual admission argument, not a duplicate routing predicate.
const appPath = path.join(__dirname, '../App.tsx');
const source = ts.createSourceFile(appPath, fs.readFileSync(appPath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let admission;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useMobileComputers') admission = node.arguments[1].getText(source);
  ts.forEachChild(node, visit);
}
visit(source);
assert(admission, 'App must supply local-computer startup admission');
function automatic(overrides = {}) {
  return vm.runInNewContext(admission, { shouldShowNativeLogin: false, mobileComputerAccount: 'signed-in',
    launchScopedChatTarget: null, notificationChatTarget: null, scopedChatTarget: null, ...overrides });
}
function harness() {
  const slots = [], pending = [], defaults = [];
  let cursor = 0, dirty = true, result, account = null, enabled = false;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
    useState(value) { const i = cursor++; slots[i] ??= { value }; return [slots[i].value, next => {
      const value = typeof next === 'function' ? next(slots[i].value) : next;
      if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true; }
    }]; },
    useMemo(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useEffect(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) {
      const old = slots[i]; slots[i] = { deps }; pending.push(() => { old?.cleanup?.(); slots[i].cleanup = fn(); });
    } },
  };
  const ref = scope => ({ id: 'computer', accountNamespace: scope });
  const imports = {
    react, 'react-native': { Platform: { OS: 'ios' }, Linking: { addEventListener: () => ({ remove() {} }) } },
    'expo-notifications': { addNotificationResponseReceivedListener: () => ({ remove() {} }), getLastNotificationResponseAsync: async () => null },
    './browserLinks': { getInitialMobileLaunchURL: async () => null, mobileBrowserLinkURL: () => null },
    './computerRegistry': { DEVICE_LOCAL_COMPUTER_SCOPE: 'native-device-local', openLocalComputerRegistry: async scope => ({
      accountNamespace: scope, defaultComputer: async () => { defaults.push(scope); return ref(scope); },
      get: async () => ref(scope), select: async value => value,
    }) },
    '../../host-setup-shared/src/contracts/mobile-computers': { parseMobileComputerSelection: value => value },
    './computerDeletion': { mobileComputerDeletionAvailable: () => false }, './linuxComputer': { LinuxComputer: {} },
    './provider': { bindNativeCodexAccount() {} }, './linuxPreviewDiagnostics': { linuxPreviewDiagnostic() {} },
    './taskNotifications': { suspendNativeTaskNotifications() {}, setNativeTaskNotificationAccount: async () => {} },
  };
  const module = { exports: {} };
  const code = esbuild.transformSync(fs.readFileSync(path.join(__dirname, 'useMobileComputers.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  vm.runInNewContext(code, { module, exports: module.exports, console, require(name) {
    assert(Object.hasOwn(imports, name), `Unexpected import ${name}`); return imports[name];
  } });
  return {
    defaults, get current() { return result; },
    async render(scope, auto) {
      account = scope; enabled = auto; dirty = true;
      for (let n = 0; n < 12; n++) {
        if (dirty) { dirty = false; cursor = 0; result = module.exports.useMobileComputers(account, enabled, true); while (pending.length) pending.shift()(); }
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(dirty, false, 'hook settles');
      return result;
    },
  };
}

test('account login returns without creating/opening the unconfigured account default', async () => {
  const h = harness();
  await h.render('native-device-local', automatic({ shouldShowNativeLogin: true, mobileComputerAccount: 'native-device-local' }));
  assert.deepEqual(h.defaults, ['native-device-local']); assert.equal(h.current.visible, true);
  h.current.close();
  await h.render('signed-in', automatic());
  assert.deepEqual(h.defaults, ['native-device-local'], 'login must not open provider setup');
  assert.equal(h.current.visible, false); assert.equal(h.current.active, null);
  await h.current.computers.select({ id: 'computer' });
  await h.render('signed-in', automatic());
  assert.equal(h.current.visible, true, 'explicit local selection still works');
  assert.equal(h.current.active.accountNamespace, 'signed-in');
});

test('restored authentication and account switch do not replace the retained page', async () => {
  const h = harness();
  await h.render('signed-in', automatic());
  await h.render('another-account', automatic({ mobileComputerAccount: 'another-account' }));
  assert.deepEqual(h.defaults, []); assert.equal(h.current.visible, false);
});

test('startup keeps launch, notification and saved-chat precedence', () => {
  assert.equal(automatic({ shouldShowNativeLogin: true, mobileComputerAccount: null }), false);
  for (const target of ['launchScopedChatTarget', 'notificationChatTarget', 'scopedChatTarget']) {
    assert.equal(automatic({ shouldShowNativeLogin: true, [target]: { sessionId: 'existing-chat' } }), false, target);
  }
});
