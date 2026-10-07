const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('async function handleNativeExtensionReload(');
const end = source.indexOf('\nasync function handleNativeMessageCore(', start);

test('native host forwards reload identity and version over the authenticated extension channel', () => {
  const nativeSource = fs.readFileSync(path.join(__dirname, 'chrome-native-host.js'), 'utf8');
  const start = nativeSource.indexOf('function handleMessage(message)');
  const end = nativeSource.indexOf('// Main entry point', start);
  const forwarded = [];
  const context = vm.createContext({
    stdinDisconnected: false, log() {},
    createMessageAuth: type => ({ type, signature: 'test-signature' }),
    sendMessage: message => { forwarded.push(message); return true; },
  });
  vm.runInContext(nativeSource.slice(start, end), context);
  assert.equal(context.handleMessage({
    type: 'reloadExtension', expectedExtensionId: 'managed-id', expectedVersion: '1.2.50.1',
    requestId: 'request-1', clientRequestId: 'client-1', unexpected: 'must not forward',
  }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(forwarded)), [{
    type: 'reloadExtension', expectedExtensionId: 'managed-id', expectedVersion: '1.2.50.1',
    requestId: 'request-1', clientRequestId: 'client-1',
    auth: { type: 'reloadExtension', signature: 'test-signature' },
  }]);
});

test('the module service worker loads its profile before initializing browser state', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
  assert.equal(manifest.background.type, 'module');
  const prefix = source.slice(0, source.indexOf('const state ='));
  const program = `
    const vm = require('node:vm');
    const context = vm.createContext({});
    (async () => {
      const entry = new vm.SourceTextModule(${JSON.stringify(prefix)}, { context });
      await entry.link(specifier => {
        if (specifier === './native-host-profile.js') {
          return new vm.SourceTextModule('globalThis.AGLIT_NATIVE_HOST_PROFILE = "prod";', { context });
        }
        if (specifier === './credential-autofill.js') {
          return new vm.SourceTextModule('globalThis.credentialModuleLoaded = true;', { context });
        }
        throw Error('Unexpected dependency');
      });
      await entry.evaluate();
      if (context.AGLIT_NATIVE_HOST_PROFILE !== 'prod') throw Error('Profile not loaded');
      if (context.credentialModuleLoaded !== true) throw Error('Credential module not loaded');
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '-e', program], {
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test('prepared native host profile selects exactly one backend-provided runtime', () => {
  const start = source.indexOf('function getNativeHostCandidates()');
  const end = source.indexOf('\nfunction getConnectedNativeHostNames()', start);
  for (const profile of ['dev', 'prod']) {
    const context = vm.createContext({
      AGLIT_NATIVE_HOST_PROFILE: profile,
      NATIVE_HOSTS: { dev: 'native.dev', prod: 'native.prod' },
      chrome: { runtime: { getManifest: () => ({}) } },
    });
    vm.runInContext(source.slice(start, end), context);
    assert.deepEqual(Array.from(context.getNativeHostCandidates()), [`native.${profile}`]);
  }
  const invalid = vm.createContext({ AGLIT_NATIVE_HOST_PROFILE: 'unknown' });
  vm.runInContext(source.slice(start, end), invalid);
  assert.throws(() => invalid.getNativeHostCandidates(), /Invalid prepared native host profile/);
});
function fixture(installType = 'development', update = { status: 'update_available', version: '1.2.49' }) {
  const timers = new Map();
  let timerId = 0;
  let reloads = 0;
  let updateChecks = 0;
  const context = vm.createContext({
    chrome: {
      management: { getSelf: callback => callback({ installType }) },
      runtime: {
        id: 'expected-id', getManifest: () => ({ version: '1.2.48' }), reload: () => reloads++,
        requestUpdateCheck: callback => { updateChecks++; callback(update.status, { version: update.version }); },
      },
    },
    setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext(source.slice(start, end), context);
  return { run: context.handleNativeExtensionReload, timers: () => [...timers.values()], reloads: () => reloads, updateChecks: () => updateChecks };
}
test('native reload rejects missing target scope before side effects', async () => {
  const f = fixture();
  for (const message of [{}, { expectedExtensionId: 'other-id', expectedVersion: '1.2.49' }, { expectedExtensionId: 'expected-id' }]) {
    assert.equal((await f.run(message)).ok, false);
  }
  assert.equal(f.timers().length, 0);
  assert.equal(f.updateChecks(), 0);
});
test('unpacked reload acknowledges before reloading only the extension', async () => {
  const f = fixture();
  const response = await f.run({ expectedExtensionId: 'expected-id', expectedVersion: '1.2.49' });
  assert.equal(response.ok, true);
  assert.equal(response.reloadScheduled, true);
  assert.equal(response.extensionId, 'expected-id');
  assert.equal(f.reloads(), 0);
  assert.equal(f.updateChecks(), 0);
  f.timers()[0]();
  assert.equal(f.reloads(), 1);
});
test('managed CRX requests its configured update and reloads only the exact available version', async () => {
  const f = fixture('admin');
  assert.equal((await f.run({ expectedExtensionId: 'expected-id', expectedVersion: '1.2.49' })).ok, true);
  assert.equal(f.updateChecks(), 1);
  assert.equal(f.reloads(), 0);
  f.timers()[0]();
  assert.equal(f.reloads(), 1);
});
test('unavailable or different managed updates never trigger a reload', async () => {
  for (const update of [{ status: 'no_update' }, { status: 'throttled' }, { status: 'update_available', version: '1.2.50' }]) {
    const f = fixture('admin', update);
    assert.equal((await f.run({ expectedExtensionId: 'expected-id', expectedVersion: '1.2.49' })).ok, false);
    assert.equal(f.timers().length, 0);
  }
});
test('an already current extension does not reload or request an update', async () => {
  const f = fixture('admin');
  assert.equal((await f.run({ expectedExtensionId: 'expected-id', expectedVersion: '1.2.48' })).reloadScheduled, false);
  assert.equal(f.timers().length, 0);
  assert.equal(f.updateChecks(), 0);
});
test('reload command is exposed only on the native channel', () => {
  const pageMessages = source.slice(source.indexOf('chrome.runtime.onMessage.addListener'), start);
  assert.doesNotMatch(pageMessages, /case 'reloadExtension'/);
  assert.match(source.slice(end), /case 'reloadExtension':[\s\S]*handleNativeExtensionReload\(message\)/);
});
