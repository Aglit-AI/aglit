const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { Worker } = require('node:worker_threads');
const ts = require('typescript');

const resources = path.resolve(__dirname, '../../../../../../chrome-extension');
const actualHost = require(path.join(resources, 'browser-host.cjs'));
const source = fs.readFileSync(path.join(__dirname, 'native-browser-extension-setup.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
} }).outputText;

function fixture({ disabled = false, owner = 'owner', fileAccess = true } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-browser-startup-')));
  const fixtureResources = path.join(home, 'resources');
  fs.mkdirSync(fixtureResources);
  // Workers use the real bundled installer with only their OS home redirected.
  // Worker env alone does not isolate native os.homedir() on every Node version.
  const originalHost = path.join(resources, 'browser-host.cjs');
  fs.writeFileSync(path.join(fixtureResources, 'browser-host.cjs'), `
    const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
    const original=${JSON.stringify(originalHost)},load=require('node:module').createRequire(original);
    const result={exports:{}};
    vm.runInNewContext(fs.readFileSync(original,'utf8'),{module:result,Buffer,process,
      __dirname:path.dirname(original),require:name=>name==='node:os'
        ?{...require('node:os'),homedir:()=>${JSON.stringify(home)}}:load(name)});
    module.exports=result.exports;
  `);
  const userData = path.join(home, 'original-profile');
  const prepared = path.join(userData, 'chrome-extension');
  fs.mkdirSync(prepared, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(prepared, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(prepared, 'open-browser-use-background.js'), '');
  const id = [...crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16)]
    .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');
  const chrome = path.join(home, process.platform === 'darwin'
    ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome');
  fs.mkdirSync(path.join(chrome, 'Default'), { recursive: true });
  const preferences = path.join(chrome, 'Default/Preferences');
  const preferenceBytes = JSON.stringify({ extensions: { settings: {
    [id]: { path: prepared, state: disabled ? 0 : 1 },
  } } });
  fs.writeFileSync(preferences, preferenceBytes);
  const registrationFile = path.join(chrome, 'NativeMessagingHosts/ai.aglit.browser_use.json');
  fs.mkdirSync(path.dirname(registrationFile), { recursive: true });
  const wrapper = path.join(userData, 'open-browser-use/native-host');
  fs.mkdirSync(path.dirname(wrapper), { recursive: true, mode: 0o700 });
  const retired = "#!/bin/sh\nexec '/retired-runtime/node' '/retired-runtime/native-host.cjs'\n";
  fs.writeFileSync(wrapper, retired, { mode: 0o700 });
  const registration = { name: actualHost.nativeHost, type: 'stdio', path: wrapper,
    allowed_origins: [`chrome-extension://${id}/`] };
  fs.writeFileSync(registrationFile, JSON.stringify(registration));
  class Storage {}
  class Employees {}
  let workers = 0;
  const module = { exports: {} };
  const load = name => {
    if (name === 'node:worker_threads') return { Worker: class extends Worker {
      constructor(code, options) {
        workers++;
        super(code, options);
      }
    } };
    if (name === 'tsyringe') return { container: { resolve: token => token === Storage
      ? { get: async () => null } : { getInstalledEmployeeScope: async () => owner ? { employeeId: owner } : null } } };
    if (name.endsWith('/browser-extension-runtime')) return { browserExtensionRuntime: () => ({
      resources: fixtureResources, nativeHost: actualHost.nativeHost,
      host: { ...actualHost, nativeManifest: () => registrationFile },
    }) };
    if (name.endsWith('/path-manager')) return { PathManager: {
      getUserDataPath: () => userData, getNodeExecutablePath: () => process.execPath,
    } };
    if (name.endsWith('/file-storage-manager')) return { FileStorageManager: Storage };
    if (name.endsWith('/employee-management-service')) return { EmployeeManagementService: Employees };
    if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'original-device' };
    if (name.endsWith('/installed-employee-identity')) return { readInstalledEmployeeIdentity: () => ({ employeeId: 'owner' }) };
    if (name.endsWith('/customer-guest-local-owner')) return {
      readCustomerGuestLocalOwner: () => null, matchesCustomerGuestLocalConfigurationReceipt: () => false,
    };
    if (name === './native-browser-extension-file-access') return { hasNativeBrowserExtensionFileAccess: () => fileAccess };
    return require(name);
  };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: load, process, setTimeout, clearTimeout });
  return { ...module.exports, home, id, wrapper, retired, registrationFile, preferences, preferenceBytes,
    workers: () => workers, close: () => fs.rmSync(home, { recursive: true, force: true }) };
}

test('admitted startup refreshes a retired native helper without changing Chrome preferences', { skip: process.platform === 'win32' }, async () => {
  const f = fixture();
  try {
    assert.equal(await f.ensureConfiguredNativeBrowserExtension('owner'), true);
    const wrapper = fs.readFileSync(f.wrapper, 'utf8');
    assert.ok(!wrapper.includes('/retired-runtime/'));
    assert.ok(wrapper.includes(process.execPath));
    assert.ok(wrapper.includes(path.join(resources, 'open-browser-use-native-host.cjs')));
    assert.equal(fs.readFileSync(f.preferences, 'utf8'), f.preferenceBytes);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.registrationFile, 'utf8')).allowed_origins, [`chrome-extension://${f.id}/`]);
  } finally { f.close(); }
});

test('ordinary readiness and disabled or mismatched owners never rewrite registration', { skip: process.platform === 'win32' }, async () => {
  for (const variant of ['readiness', 'disabled', 'wrong-owner']) {
    const f = fixture({ disabled: variant === 'disabled', owner: variant === 'wrong-owner' ? 'another-owner' : 'owner' });
    try {
      if (variant === 'readiness') assert.equal(await f.ensureNativeBrowserExtension('', 'owner'), true);
      else if (variant === 'disabled') await assert.rejects(f.ensureConfiguredNativeBrowserExtension('owner'), /extension is disabled/);
      else {
        assert.equal(await f.ensureConfiguredNativeBrowserExtension('owner'), false);
        assert.equal(f.workers(), 0);
      }
      assert.equal(fs.readFileSync(f.wrapper, 'utf8'), f.retired);
      assert.equal(fs.readFileSync(f.preferences, 'utf8'), f.preferenceBytes);
    } finally { f.close(); }
  }
});

test('startup refresh does not waive the original file-access requirement', { skip: process.platform === 'win32' }, async () => {
  const f = fixture({ fileAccess: false });
  try {
    await assert.rejects(f.ensureConfiguredNativeBrowserExtension('owner'), /Allow access to file URLs/);
    assert.equal(fs.readFileSync(f.preferences, 'utf8'), f.preferenceBytes);
  } finally { f.close(); }
});
