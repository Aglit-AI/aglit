import assert from 'node:assert/strict';
import test from 'node:test';
import fleet from './registered-device-catalog.json';
import { normalizeRegisteredDeviceCatalog, hasRegisteredDeviceWorkspaceConflict } from './registered-device-catalog';

test('fleet definitions and runtime registrations have independent stable identities', () => {
  const catalog = normalizeRegisteredDeviceCatalog(fleet);
  assert.equal(catalog.devices.length, 10);
  assert.equal(catalog.runtimeRegistrations.length, 10);
  assert.equal(catalog.devices.some(device => 'employeeId' in device), false);
  assert.equal(catalog.devices.some(device => 'connection' in device.descriptor), false);
  assert.equal(catalog.runtimeRegistrations.find(device =>
    device.deviceId === 'device-agle-iphone')?.connection.transport, 'ios_bridge');
});

test('registered device workspace consistency does not infer membership from an identifier', () => {
  const catalog = normalizeRegisteredDeviceCatalog(fleet);
  assert.equal(hasRegisteredDeviceWorkspaceConflict(catalog, '6274c588cc041450', ['5c380cb04542b8c3a1d56ae108cd7c7d']), false);
  assert.equal(hasRegisteredDeviceWorkspaceConflict(catalog, '6274c588cc041450', ['eb57420296775912feb0cb28e0d54daf']), true);
  assert.equal(hasRegisteredDeviceWorkspaceConflict(catalog, 'device-agle-iphone', ['eb57420296775912feb0cb28e0d54daf']), true);
});

test('registration rejects unknown, duplicate, and cross-workspace hosts before routing', () => {
  const duplicate = structuredClone(fleet);
  duplicate.runtimeRegistrations.push(duplicate.runtimeRegistrations[0]);
  assert.throws(() => normalizeRegisteredDeviceCatalog(duplicate), /duplicate/);
  const missing = structuredClone(fleet);
  missing.runtimeRegistrations[0].deviceId = 'missing';
  assert.throws(() => normalizeRegisteredDeviceCatalog(missing), /Unknown/);
  const crossScope = structuredClone(fleet);
  crossScope.runtimeRegistrations.find(device => device.deviceId === 'device-agle-iphone')!
    .connection.hostDeviceId = '7ff0961a4b103a28';
  assert.throws(() => normalizeRegisteredDeviceCatalog(crossScope), /same workspace/);
  const nonLaptop = structuredClone(fleet);
  nonLaptop.runtimeRegistrations[0].connection.hostDeviceId = 'device-agle-iphone';
  assert.throws(() => normalizeRegisteredDeviceCatalog(nonLaptop), /must be a laptop/);
});

test('registration rejects malformed native transports and availability', () => {
  for (const connection of [
    { transport: 'adb', hostDeviceId: '6274c588cc041450', serial: '', host: 'host', port: 5037 },
    { transport: 'adb', hostDeviceId: '6274c588cc041450', serial: 'serial', host: 'host', port: 0 },
    { transport: 'ios_bridge', hostDeviceId: '6274c588cc041450', udid: 'id', bridgeUrl: 'file:///tmp/device' },
  ]) {
    const candidate = structuredClone(fleet);
    const deviceId = connection.transport === 'adb' ? 'device-agle-android' : 'device-agle-iphone';
    const runtime = candidate.runtimeRegistrations.find(device => device.deviceId === deviceId)!;
    Object.assign(runtime, { connection });
    assert.throws(() => normalizeRegisteredDeviceCatalog(candidate));
  }
  const unavailable = structuredClone(fleet);
  unavailable.runtimeRegistrations[0].availability = 'ready';
  assert.throws(() => normalizeRegisteredDeviceCatalog(unavailable), /availability/);
});
