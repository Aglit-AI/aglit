'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
const sourcePath = require.resolve('./employee-device-menu.model.ts');
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = new Module(sourcePath, module);
loaded.filename = sourcePath;
loaded.paths = module.paths;
loaded._compile(compiled, sourcePath);
const { selectEmployeeDeviceInventory, employeeDeviceViewHref } = loaded.exports;

const scope = { employeeId: 'employee-1', deviceId: 'control-host-1' };
const printer = { deviceId: 'printer-1', displayName: 'Workshop printer', kind: 'printer',
  platform: 'other', capabilities: ['screen_view'], availability: 'unknown' };
const output = (employees) => ({ success: true, action: 'list_devices', employees });

test('only the exact original employee/host inventory populates the menu', () => {
  const result = output([
    { employee_id: 'employee-other', device_id: 'control-host-2', devices: [{ ...printer, deviceId: 'other-printer' }] },
    { employee_id: scope.employeeId, device_id: scope.deviceId, devices: [printer] },
  ]);
  assert.deepEqual(selectEmployeeDeviceInventory(result, scope), [printer]);
  assert.throws(() => selectEmployeeDeviceInventory(output([
    { employee_id: scope.employeeId, device_id: 'wrong-host', devices: [printer] },
  ]), scope), /does not match/);
  assert.throws(() => selectEmployeeDeviceInventory(output([
    { employee_id: 'employee-other', device_id: scope.deviceId, devices: [printer] },
  ]), scope), /does not match/);
});

test('rejects ambiguous, missing, and unsuccessful inventory', () => {
  const employee = { employee_id: scope.employeeId, device_id: scope.deviceId, devices: [printer] };
  for (const result of [null, { ...output([employee]), success: false }, output([]), output([employee, employee])])
    assert.throws(() => selectEmployeeDeviceInventory(result, scope));
});

test('preserves peripheral-only assignments and deduplicates logical devices', () => {
  const employee = { employee_id: scope.employeeId, devices: [printer, printer] };
  assert.deepEqual(selectEmployeeDeviceInventory(output([employee]), scope), [printer]);
});

test('viewer links preserve exact employee and registered-device IDs without automatic fullscreen', () => {
  const href = employeeDeviceViewHref('/devices/control-host-1/chats?desktopFullscreen=1', scope, 'printer:one');
  const url = new URL(href, 'https://console.example');
  assert.equal(url.pathname, '/devices/control-host-1/chats');
  assert.equal(url.searchParams.get('employeeId'), scope.employeeId);
  assert.equal(url.searchParams.get('registeredDeviceId'), 'printer:one');
  assert.equal(url.searchParams.has('desktopFullscreen'), false);
  assert.equal(url.origin, 'https://console.example');
});
