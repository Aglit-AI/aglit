import assert from 'node:assert/strict';
import test from 'node:test';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { composerDeviceState } from './composerDeviceState';

const laptop = (deviceId: string, displayName: string): RegisteredDeviceDescriptor => ({
  deviceId, displayName, kind: 'laptop', platform: 'mac', capabilities: ['screen_view'], availability: 'online',
});

test('only the actual local device is marked current', () => {
  const local = laptop('local', 'Local MacBook');
  const remote = laptop('remote', 'Remote MacBook');
  const inventory = { status: 'ready', devices: [local, remote] } as const;
  const localState = composerDeviceState(inventory, null, 'local', 'local');
  const remoteState = composerDeviceState(inventory, 'remote', 'local', 'local');
  assert.equal(localState.status, 'device');
  assert.equal(remoteState.status, 'device');
  if (localState.status !== 'device' || remoteState.status !== 'device') return;
  assert.equal(localState.isCurrent, true);
  assert.equal(remoteState.isCurrent, false);
  assert.equal(remoteState.selected.displayName, 'Remote MacBook');
  assert.equal(remoteState.selected.platform, 'mac');
});

test('a remote employee defaults to its own registered computer', () => {
  const remote = laptop('remote', 'Remote MacBook');
  assert.deepEqual(composerDeviceState({ status: 'ready', devices: [remote] }, 'local', 'remote', 'local'),
    { status: 'device', devices: [remote], selected: remote, isCurrent: false });
});

test('an empty result never fabricates a current device', () => {
  assert.deepEqual(composerDeviceState({ status: 'ready', devices: [] }, null, 'local', 'local'), { status: 'empty' });
});

test('keeps an inventory failure and its reason distinct from loading and empty', () => {
  const failure = { status: 'error', reason: 'Signed inventory unavailable' } as const;
  assert.deepEqual(composerDeviceState(failure, null, 'remote', 'local'), failure);
  assert.deepEqual(composerDeviceState({ status: 'loading' }, null, 'remote', 'local'), { status: 'loading' });
});
