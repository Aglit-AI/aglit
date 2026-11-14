const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const util = require('node:util');
const ts = require('typescript');

function load(name, modules, processState = { platform: 'darwin', env: {} }) {
  const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, process: processState, console, Number, JSON, setTimeout,
    require(id) { assert.ok(id in modules, 'unexpected import ' + id); return modules[id]; } });
  return exports;
}
function client({ dev = false, response = { screenRecording: 'granted', servicePid: 42 }, fail = false } = {}) {
  const calls = [];
  const execFile = () => { throw Error('callback execution not used'); };
  execFile[util.promisify.custom] = async (...args) => {
    calls.push(args);
    if (fail) throw Error('service unreachable');
    return { stdout: JSON.stringify(response) };
  };
  const api = load('persistent-capture-permissions.ts', {
    'node:child_process': { execFile }, 'node:fs': { existsSync: () => true }, 'node:util': util,
    '../api/src/utils/path-manager': { PathManager: { isDevMode: () => dev, getScreenCaptureHelperCandidates: () => ['/signed/helper'] } },
  });
  return { ...api, calls };
}

test('status never uses the permission request mode; explicit setup does', async () => {
  const api = client();
  assert.equal(await api.persistentCapturePermission(), 'granted');
  assert.deepEqual(Array.from(api.calls[0][1]), ['--capture-connect', 'permission-status']);
  assert.equal(await api.persistentCapturePermission(true), 'granted');
  assert.deepEqual(Array.from(api.calls[1][1]), ['--capture-connect', 'request-screen-recording']);
});
test('app-owned ready/fallback responses cannot satisfy service permission setup', async () => {
  for (const response of [{ type: 'ready' }, { screenRecording: 'granted', servicePid: null }, { screenRecording: 'granted', servicePid: 1 }]) {
    assert.equal(await client({ response }).persistentCapturePermission(), 'unknown');
  }
});
test('missing grant remains denied and a failed service cannot inherit the app grant', async () => {
  assert.equal(await client({ response: { screenRecording: 'denied', servicePid: 42 } }).persistentCapturePermission(), 'denied');
  assert.equal(await client({ fail: true }).persistentCapturePermission(), 'unknown');
});
test('source Dev uses its existing app permission path without starting the service', async () => {
  const api = client({ dev: true });
  assert.equal(await api.persistentCapturePermission(true), 'unknown');
  assert.equal(api.calls.length, 0);
});
test('setup requests the service grant and preserves the separate Chromium app grant', async () => {
  for (const initialAppGrant of [true, false]) {
  let appGranted = initialAppGrant;
  let serviceGranted = false, requests = 0, appRequests = 0, finished = false, targetName;
  const api = load('computer-use-permissions.ts', {
    electron: { desktopCapturer: {}, shell: {}, systemPreferences: {} },
    '../api/src/utils/permission-manager': { PermissionManager: {
      getScreenRecordingStatus: () => appGranted ? 'granted' : 'denied', checkAccessibilityStatus: async () => 'granted',
      requestScreenRecordingPermission: async () => { appRequests++; appGranted = true; return {}; },
      openScreenRecordingSettings: async () => true, openAccessibilitySettings: async () => true,
    } },
    './persistent-capture-permissions': { usesPersistentCaptureService: () => true,
      PERSISTENT_CAPTURE_PERMISSION_NAME: 'Aglit Screen Capture Helper',
      persistentCapturePermission: async request => { if (request) { requests++; serviceGranted = true; } return serviceGranted ? 'granted' : 'denied'; } },
    './computer-use-permission-guide': { createComputerUsePermissionGuide: (_settings, _icon, name) => {
      targetName = name('screen-recording');
      return { show: async () => {}, finish: async () => { finished = true; }, close() {}, cancelled: false };
    } },
  });
  assert.equal((await api.getComputerUsePermissionStatus()).screenRecording, 'denied');
  const result = await api.requestComputerUsePermissions();
  assert.equal(result.permissions.screenRecording, 'granted');
  assert.equal(requests, 1); assert.equal(appRequests, initialAppGrant ? 0 : 1); assert.equal(finished, true);
  assert.equal(targetName, 'Aglit Screen Capture Helper (screen-capture-helper)');
  }
});
