const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const util = require('node:util');
const ts = require('typescript');
const identities = require('../shared/screen-control-identity.cjs');

function load(modules, processState = { platform: 'darwin', env: {} }) {
  const source = fs.readFileSync(path.join(__dirname, 'persistent-capture-permissions.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, process: processState, console, Number, JSON, setTimeout,
    require(id) { assert.ok(id in modules, 'unexpected import ' + id); return modules[id]; } });
  return exports;
}
function snapshot(environment = 'staging', values = {}) {
  const identity = identities.descriptor(environment);
  const result = { protocolVersion: 1, environment, bundleIdentifier: identity.appId,
    bundlePath: '/stable/' + identity.productName + '.app', servicePid: 42,
    screenCaptureGranted: true, accessibilityTrusted: true, ...values };
  result.allGranted = result.screenCaptureGranted && result.accessibilityTrusted;
  result.screenRecording = result.screenCaptureGranted ? 'granted' : 'denied';
  return result;
}
function client({ environment = 'staging', response = snapshot(environment), fail = false, trusted = true, platform = 'darwin' } = {}) {
  const calls = [];
  const execFile = () => { throw Error('callback execution not used'); };
  execFile[util.promisify.custom] = async (...args) => {
    calls.push(args);
    if (fail) throw Error('service unreachable');
    return { stdout: JSON.stringify(response) };
  };
  const api = load({
    'node:child_process': { execFile }, 'node:fs': { existsSync: () => true }, 'node:util': util, 'node:path': path,
    './desktop-environment': { desktopEnvironment: environment === 'production' ? null : { environment } },
    '../shared/screen-control-identity.cjs': identities,
    '../api/src/services/core/screen-control-native': { verifyScreenControlExecutable: value => { if (!trusted) throw Error('signature rejected'); return value; } },
    '../api/src/utils/path-manager': { PathManager: { isDevMode: () => environment === 'dev', getScreenCaptureHelperCandidates: () => ['/signed/helper'] } },
  }, { platform, env: {} });
  return { ...api, calls };
}

test('status is silent; each explicit setup action requests only its selected grant', async () => {
  const api = client();
  assert.equal(await api.persistentCapturePermission(), 'granted');
  assert.deepEqual(Array.from(api.calls[0][1]), ['--capture-connect', 'permission-status']);
  await api.screenControlPermissionStatus('screen-recording');
  assert.deepEqual(Array.from(api.calls[1][1]), ['--capture-connect', 'request-screen-recording']);
  await api.screenControlPermissionStatus('accessibility');
  assert.deepEqual(Array.from(api.calls[2][1]), ['--capture-connect', 'request-accessibility']);
});
test('ready responses, other identities, wrong environments and malformed snapshots cannot satisfy setup', async () => {
  for (const response of [
    { type: 'ready' }, { screenRecording: 'granted', servicePid: 42 },
    snapshot('production'), snapshot('dev'),
    snapshot('staging', { bundleIdentifier: 'com.ifuryst.opencomputeruse' }),
    snapshot('staging', { servicePid: 1 }), snapshot('staging', { bundlePath: 'relative.app' }),
    { ...snapshot(), accessibilityTrusted: 'true' }, { ...snapshot(), allGranted: false },
    { ...snapshot(), screenRecording: 'denied' },
  ]) assert.equal(await client({ response }).screenControlPermissionStatus(), undefined);
});
test('unverified native setup executable is never launched, even with a valid-looking snapshot', async () => {
  const api = client({ trusted: false });
  assert.equal(await api.screenControlPermissionStatus('accessibility'), undefined);
  assert.equal(api.calls.length, 0);
});
test('capture and input are independent grants of the same native owner', async () => {
  const api = client({ response: snapshot('staging', { accessibilityTrusted: false }) });
  const result = await api.screenControlPermissionStatus();
  assert.equal(result.screenRecording, 'granted');
  assert.equal(result.accessibilityTrusted, false);
  assert.equal(result.allGranted, false);
  assert.equal(await client({ response: snapshot('staging', { screenCaptureGranted: false }) }).persistentCapturePermission(), 'denied');
  assert.equal(await client({ fail: true }).persistentCapturePermission(), 'unknown');
});
test('Dev and production use their own stable permission owner; unsupported platforms never start it', async () => {
  for (const environment of ['dev', 'production']) {
    const api = client({ environment });
    assert.equal((await api.screenControlPermissionStatus()).environment, environment);
    assert.equal(api.PERSISTENT_CAPTURE_PERMISSION_NAME, identities.descriptor(environment).productName);
  }
  const api = client({ platform: 'win32' });
  assert.equal(await api.screenControlPermissionStatus('accessibility'), undefined);
  assert.equal(api.calls.length, 0);
});
