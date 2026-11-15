const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

function loadSource(file, stubbedModules) {
  const code = esbuild.transformSync(fs.readFileSync(path.join(__dirname, file), 'utf8'), {
    loader: 'ts', format: 'cjs',
  }).code;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports,
    process: { argv: ['node', 'fixture', '--computer-use'], env: {}, platform: 'darwin' },
    require: name => stubbedModules[name] ?? require(name),
  });
  return module.exports;
}

test('an abandoned native permission request releases the setup queue', { timeout: 3000 }, async () => {
  const dispatcher = loadSource('../api/src/services/sdk/computer-use-control.ts', {});
  const owner = { bundlePath: '/fixture/helper.app', servicePid: 10, screenRecording: 'denied', accessibilityTrusted: false };
  let enterRequest, respondToRequest;
  const started = new Promise(resolve => { enterRequest = resolve; });
  const helper = new Promise(resolve => { respondToRequest = resolve; });
  let guideOpened = false;
  const { requestComputerUsePermissions } = loadSource('computer-use-permissions.ts', {
    electron: { shell: {} },
    '../api/src/utils/permission-manager': { PermissionManager: {} },
    './persistent-capture-permissions': {
      SCREEN_CONTROL_IDENTITY: { productName: 'Screen Control test' },
      async screenControlPermissionStatus(request) {
        if (!request) return owner;
        enterRequest();
        return helper;
      },
    },
    './computer-use-permission-guide': {
      createComputerUsePermissionGuide() { guideOpened = true; },
    },
  });
  dispatcher.registerComputerUseAccessControl(async () => {});
  const calls = [];
  dispatcher.registerComputerUseNativeControl(async (input, signal) => {
    calls.push(input.action);
    if (input.action === 'permissions') return requestComputerUsePermissions({ signal });
    return input.action;
  });
  const control = (action, signal) => dispatcher.executeComputerUseControl({
    method: 'POST', path: '/computer-use/control', body: { action },
  }, signal);
  const client = new AbortController();
  const request = control('permissions', client.signal);
  await started;
  const result = assert.rejects(request, /client disconnected/);
  const retry = control('browser-status');
  await Promise.resolve();
  assert.deepEqual(calls, ['permissions']);

  client.abort(new Error('Permission setup client disconnected'));
  await result;
  assert.equal(await retry, 'browser-status');
  await assert.rejects(control('permissions', client.signal), /client disconnected/);
  assert.deepEqual(calls, ['permissions', 'browser-status']);

  respondToRequest(owner);
  await helper;
  assert.equal(guideOpened, false);
});
