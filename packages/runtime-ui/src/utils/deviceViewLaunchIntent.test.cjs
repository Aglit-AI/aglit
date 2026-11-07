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
