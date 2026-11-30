import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { SshTunnelService } from './ssh-tunnel-service';

const owner = { ownerId: 'owner', sessionId: 'session', email: 'owner@example.com', token: 'token' };

function service(read: () => Promise<ReadonlySet<string>>) {
  // Skip the constructor's container wiring; only the registration cache is under test.
  const instance = Object.create(SshTunnelService.prototype) as any;
  instance.readRegisteredDevices = read;
  return instance as { assertRegisteredOwner(owner: unknown, deviceId: string): Promise<void>; registrationCheck?: { expires: number } };
}

test('a slow registration refresh does not stall a live tunnel', async () => {
  let reads = 0, release!: (value: ReadonlySet<string>) => void;
  const tunnels = service(() => ++reads === 1 ? Promise.resolve(new Set(['device'])) : new Promise(resolve => { release = resolve; }));
  await tunnels.assertRegisteredOwner(owner, 'device');
  tunnels.registrationCheck!.expires = 0;
  const started = Date.now();
  await tunnels.assertRegisteredOwner(owner, 'device');
  assert.ok(Date.now() - started < 1000, 'exchange waited on the pending account read');
  assert.equal(reads, 2);
  release(new Set());
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(tunnels.assertRegisteredOwner(owner, 'device'), /registration revoked/);
});

test('a failed refresh keeps the recent answer, then requires a fresh one', async () => {
  let reads = 0;
  const tunnels = service(() => ++reads === 1 ? Promise.resolve(new Set(['device'])) : Promise.reject(Error('offline')));
  await tunnels.assertRegisteredOwner(owner, 'device');
  tunnels.registrationCheck!.expires = 0;
  await tunnels.assertRegisteredOwner(owner, 'device');
  (tunnels as any).lastRegistration.at = 0;
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(tunnels.assertRegisteredOwner(owner, 'device'), /offline/);
});

test('the first check still waits for the account read', async () => {
  const tunnels = service(() => Promise.resolve(new Set(['other'])));
  await assert.rejects(tunnels.assertRegisteredOwner(owner, 'device'), /registration revoked/);
});
