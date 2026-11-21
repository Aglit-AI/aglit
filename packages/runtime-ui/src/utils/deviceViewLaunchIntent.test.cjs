'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const source = ts.transpileModule(fs.readFileSync(require.resolve('./deviceViewLaunchIntent.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function fixture(href) {
  const browser = { location: { href }, history: { state: { aglitRemoteRouteScope: { employeeId: 'employee-1', deviceId: 'native-1' } }, replaceState(_state, _title, path) {
    browser.location.href = new URL(path, browser.location.href).href;
  } } };
  const context = { exports: {}, window: browser, URL,
    require: () => ({ matchRemoteRoute: (path, search) => ({
      routeId: path === '/chats' ? 'employeeChat' : null,
      employeeId: path === '/chats' ? new URLSearchParams(search).get('employeeId') : null,
    }) }),
  };
  vm.runInNewContext(source, context);
  return { api: context.exports, browser };
}
const scope = { employeeId: 'employee-1', deviceId: 'native-1' };
const launch = 'https://console.example/chats?employeeId=employee-1&deviceId=printer-1';
test('choosing a device adds URL selection to a normal device view and survives reload', () => {
  const { api, browser } = fixture('https://console.example/chats?employeeId=employee-1&sessionId=session-1&audit=1#stream');
  api.updateDeviceViewSelection('phone-2', scope);
  const url = new URL(browser.location.href);
  assert.equal(url.searchParams.get('deviceId'), 'phone-2');
  assert.equal(url.searchParams.get('employeeId'), 'employee-1');
  assert.equal(url.searchParams.get('audit'), '1');
  assert.equal(url.hash, '#stream');
  assert.equal(fixture(browser.location.href).api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'phone-2');
  api.updateDeviceViewSelection('native-1', scope);
  assert.equal(new URL(browser.location.href).searchParams.get('deviceId'), null);
});

test('device selection does not rewrite unrelated pages or accept malformed IDs', () => {
  for (const href of ['https://console.example/tasks', 'https://console.example/']) {
    const { api, browser } = fixture(href);
    api.updateDeviceViewSelection('phone-2', scope);
    assert.equal(browser.location.href, href);
  }
  const { api, browser } = fixture(launch);
  for (const id of ['', 'phone&employeeId=other', '../other']) api.updateDeviceViewSelection(id, scope);
  assert.equal(browser.location.href, launch);
});

test('a stream on another host or employee cannot rewrite the current device selection', () => {
  const { api, browser } = fixture(launch);
  api.updateDeviceViewSelection('phone-2', { ...scope, deviceId: 'native-2' });
  assert.equal(browser.location.href, launch);
  api.updateDeviceViewSelection('phone-2', { ...scope, employeeId: 'other' });
  assert.equal(browser.location.href, launch);
  api.updateDeviceViewSelection('phone-2', scope);
  assert.equal(new URL(browser.location.href).searchParams.get('deviceId'), 'phone-2');
});

test('a scoped selection records the admitted employee on a normal device route', () => {
  const { api, browser } = fixture('https://console.example/chats?employeeId=employee-1');
  api.updateDeviceViewSelection('phone-2', scope);
  assert.equal(new URL(browser.location.href).pathname, '/chats');
  assert.equal(new URL(browser.location.href).searchParams.get('employeeId'), scope.employeeId);
  const reloaded = fixture(browser.location.href);
  assert.equal(reloaded.api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'phone-2');
  assert.equal(reloaded.api.readDeviceViewLaunchIntent({ ...scope, employeeId: 'other' }).registeredDeviceId, null);
});
