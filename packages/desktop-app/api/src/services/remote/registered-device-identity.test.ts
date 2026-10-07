import assert from 'node:assert/strict';
import test from 'node:test';
import { registeredIdentityFixture } from './registered-device-identity.fixture';

test('registration and link routing share a stored ID even when the hostname hash differs', async () => {
  const { runtime, writes } = registeredIdentityFixture({ storedDeviceId: ' registered-device ' });
  assert.equal(await runtime.getRegisteredDeviceId(), 'registered-device');
  assert.equal((await runtime.getRegisteredDeviceInfo()).deviceId, 'registered-device');
  assert.equal(writes.length, 0);
});

test('packaged managed override takes precedence over persisted registration', async () => {
  const { runtime } = registeredIdentityFixture({
    configuredDeviceId: ' managed-device ',
    storedDeviceId: 'stored-device',
    managedRuntime: true,
  });
  assert.equal(await runtime.getRegisteredDeviceId(), 'managed-device');
  assert.equal((await runtime.getRegisteredDeviceInfo()).deviceId, 'managed-device');
});

test('development runtime cannot adopt a managed override for registration or links', async () => {
  const { runtime } = registeredIdentityFixture({
    configuredDeviceId: 'managed-device',
    storedDeviceId: 'development-device',
  });
  assert.equal(await runtime.getRegisteredDeviceId(), 'development-device');
  assert.equal((await runtime.getRegisteredDeviceInfo()).deviceId, 'development-device');
});

test('unmanaged first registration retains and persists the hardware fallback', async () => {
  const fixture = registeredIdentityFixture({ storedDeviceId: ' ', configuredDeviceId: ' ' });
  assert.equal(await fixture.runtime.getRegisteredDeviceId(), 'hardware-device');
  assert.equal(fixture.writes[0].remoteAccessDeviceId, 'hardware-device');
});

test('routing identity lookup does not probe detailed system metadata', async () => {
  const fixture = registeredIdentityFixture({ storedDeviceId: 'registered-device' });
  await fixture.runtime.getRegisteredDeviceId();
  assert.equal(fixture.detailReads, 0);
});
