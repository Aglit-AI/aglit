import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createRemoteDeviceInventoryStore,
  DeviceInventorySupersededError,
  DEVICE_INVENTORY_MAX_AGE_MS,
} from './remoteDeviceInventoryStore';

const snapshot = (deviceId = 'device-a') => ({
  success: true,
  devices: [{ deviceId, deviceName: deviceId }],
  totalDevices: 1,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const setup = () => {
  let scope = 'account-a',
    time = 0,
    calls = 0;
  const store = createRemoteDeviceInventoryStore({
    getScopeKey: () => scope,
    now: () => time,
  });
  const loader = async () => {
    calls++;
    return snapshot();
  };
  return {
    store,
    loader,
    calls: () => calls,
    advance: () => {
      time += DEVICE_INVENTORY_MAX_AGE_MS;
    },
    account: (next: string) => {
      scope = next;
    },
  };
};

test('bootstrap, names, headers and history share pending and fresh inventory', async () => {
  const s = setup();
  await Promise.all(
    Array.from({ length: 20 }, () => s.store.getState().load(s.loader))
  );
  for (let i = 0; i < 10; i++) await s.store.getState().load(s.loader);
  assert.equal(s.calls(), 1);
  assert.equal(s.store.getState().response?.devices?.[0].deviceId, 'device-a');
  s.advance();
  await Promise.all(
    Array.from({ length: 10 }, () => s.store.getState().load(s.loader))
  );
  assert.equal(s.calls(), 2);
});

test('empty authorized inventory is cached, failures retry, forced refresh joins pending', async () => {
  const s = setup();
  let calls = 0;
  const empty = async () => {
    calls++;
    return { success: true, devices: [], totalDevices: 0 };
  };
  await s.store.getState().load(empty);
  await s.store.getState().load(empty);
  assert.equal(calls, 1);
  const d = deferred<ReturnType<typeof snapshot>>();
  const first = s.store.getState().load(() => d.promise, { force: true });
  const second = s.store.getState().load(empty, { force: true });
  assert.equal(first, second);
  d.reject(new Error('offline'));
  await assert.rejects(first, /offline/);
  assert.equal(s.store.getState().loading, false);
  await s.store.getState().load(empty, { force: true });
  assert.equal(calls, 2);
});

test('account change isolates snapshots and rejects late previous-account responses', async () => {
  const s = setup();
  const old = deferred<ReturnType<typeof snapshot>>();
  const oldRequest = s.store.getState().load(() => old.promise);
  s.account('account-b');
  assert.equal(s.store.getState().peek(), null);
  const current = await s.store
    .getState()
    .load(async () => snapshot('device-b'));
  old.resolve(snapshot('private-device-a'));
  await assert.rejects(oldRequest, DeviceInventorySupersededError);
  assert.equal(s.store.getState().response, current);
});

test('invalidation while loading prevents resurrection and starts a fresh request', async () => {
  const s = setup();
  const old = deferred<ReturnType<typeof snapshot>>();
  const oldRequest = s.store.getState().load(() => old.promise);
  s.store.getState().invalidate();
  const next = await s.store.getState().load(s.loader);
  old.resolve(snapshot('deleted-device'));
  await assert.rejects(oldRequest, DeviceInventorySupersededError);
  assert.equal(s.store.getState().response, next);
});

test('authorization denial evicts cached roster and rejected requests are never cached', async () => {
  const s = setup();
  await s.store.getState().load(s.loader);
  await assert.rejects(
    s.store.getState().load(
      async () => {
        throw { status: 403 };
      },
      { force: true }
    )
  );
  assert.equal(s.store.getState().peek(), null);
  await s.store.getState().load(s.loader);
  assert.equal(s.calls(), 2);
});
