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
  const browser = { location: { href }, history: { state: null, replaceState(_state, _title, path) {
    browser.location.href = new URL(path, browser.location.href).href;
  } } };
  const context = { exports: {}, window: browser, URL };
  vm.runInNewContext(source, context);
  return { api: context.exports, browser };
}
const scope = { employeeId: 'employee-1', deviceId: 'native-1' };
const launch = 'https://console.example/devices/native-1/chats?employeeId=employee-1&registeredDeviceId=printer-1';
test('scoped launch selection survives startup query cleanup and late employee hydration', () => {
  const { api, browser } = fixture(launch);
  api.captureDeviceViewLaunchIntent();
  browser.location.href = 'https://console.example/devices/native-1/chats';
  assert.equal(api.readDeviceViewLaunchIntent({ deviceId: scope.deviceId }).registeredDeviceId, null);
  assert.equal(api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'printer-1');
});
test('captured device intent cannot cross employee or original-host scope', () => {
  const { api, browser } = fixture(launch);
  api.captureDeviceViewLaunchIntent();
  browser.location.href = 'https://console.example/devices/native-1/chats';
  assert.equal(api.readDeviceViewLaunchIntent({ ...scope, employeeId: 'other' }).registeredDeviceId, null);
  browser.location.href = 'https://console.example/devices/native-2/chats';
  assert.equal(api.readDeviceViewLaunchIntent({ ...scope, deviceId: 'native-2' }).registeredDeviceId, null);
});
test('a new explicit target and later user choice override the captured selection', () => {
  const { api, browser } = fixture(launch);
  api.captureDeviceViewLaunchIntent();
  browser.location.href = launch.replace('printer-1', 'phone-2');
  assert.equal(api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'phone-2');
  browser.location.href = 'https://console.example/devices/native-1/chats';
  api.updateDeviceViewSelection('native-1');
  assert.equal(api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'native-1');
  assert.equal(api.readDeviceViewLaunchIntent(scope).fullscreen, false);
});

test('choosing a device adds URL selection to a normal device view and survives reload', () => {
  const { api, browser } = fixture('https://console.example/devices/native-1/chats/session-1?employeeId=employee-1&audit=1#stream');
  api.updateDeviceViewSelection('phone-2');
  const url = new URL(browser.location.href);
  assert.equal(url.searchParams.get('registeredDeviceId'), 'phone-2');
  assert.equal(url.searchParams.get('employeeId'), 'employee-1');
  assert.equal(url.searchParams.get('audit'), '1');
  assert.equal(url.hash, '#stream');
  assert.equal(fixture(browser.location.href).api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'phone-2');
  api.updateDeviceViewSelection('native-1');
  assert.equal(new URL(browser.location.href).searchParams.get('registeredDeviceId'), 'native-1');
});

test('device selection does not rewrite unrelated pages or accept malformed IDs', () => {
  for (const href of ['https://console.example/tasks', 'https://console.example/']) {
    const { api, browser } = fixture(href);
    api.updateDeviceViewSelection('phone-2');
    assert.equal(browser.location.href, href);
  }
  const { api, browser } = fixture(launch);
  for (const id of ['', 'phone&employeeId=other', '../other']) api.updateDeviceViewSelection(id);
  assert.equal(browser.location.href, launch);
});

test('a stream on another host or employee cannot rewrite the current device selection', () => {
  const { api, browser } = fixture(launch);
  api.updateDeviceViewSelection('phone-2', { ...scope, deviceId: 'native-2' });
  assert.equal(browser.location.href, launch);
  api.updateDeviceViewSelection('phone-2', { ...scope, employeeId: 'other' });
  assert.equal(browser.location.href, launch);
  api.updateDeviceViewSelection('phone-2', scope);
  assert.equal(new URL(browser.location.href).searchParams.get('registeredDeviceId'), 'phone-2');
});

test('a scoped selection records the admitted employee on a normal device route', () => {
  const { api, browser } = fixture('https://console.example/devices/native-1/chats');
  api.updateDeviceViewSelection('phone-2', scope);
  assert.equal(new URL(browser.location.href).searchParams.get('employeeId'), scope.employeeId);
  const reloaded = fixture(browser.location.href);
  assert.equal(reloaded.api.readDeviceViewLaunchIntent(scope).registeredDeviceId, 'phone-2');
  assert.equal(reloaded.api.readDeviceViewLaunchIntent({ ...scope, employeeId: 'other' }).registeredDeviceId, null);
});
