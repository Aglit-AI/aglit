import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveTargetDeviceId } from './mobileRemoteSessionTarget';

test('uses the mounted chat target device before the active fallback device', () => {
  assert.equal(
    resolveTargetDeviceId({ deviceId: ' target-device ' }, 'active-device'),
    'target-device'
  );
});

test('falls back to the active device when the mounted target has no device', () => {
  assert.equal(resolveTargetDeviceId({ surface: 'computer' }, 'active-device'), 'active-device');
  assert.equal(resolveTargetDeviceId(null, 'active-device'), 'active-device');
});

test('does not treat blank mounted target device ids as valid', () => {
  assert.equal(resolveTargetDeviceId({ deviceId: '   ' }, 'active-device'), 'active-device');
});