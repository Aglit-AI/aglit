import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { FileStorageManager } from '../core/file-storage-manager';
import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';

export type NativeDeviceIdentity = { hostDeviceId: string; transport: 'adb' | 'ios_bridge' | 'local_adapter'; nativeId: string };

export function nativeDeviceIdentity(connection: RegisteredDeviceConnection): NativeDeviceIdentity {
  if (connection.transport === 'desktop') throw Error('Native phone custody requires a registered phone');
  return { hostDeviceId: connection.hostDeviceId, transport: connection.transport,
    nativeId: connection.transport === 'adb' ? connection.serial : connection.transport === 'ios_bridge' ? connection.udid : connection.nativeId };
}

/** Read-only captures cannot leave outstanding input. This renewable reservation
 * is deliberately limited to captures: mutation needs native dispatch/closure
 * receipts and recoverable quarantine, which these transports do not yet expose.
 */
export async function withNativeDeviceCaptureCustody<T>(identity: NativeDeviceIdentity,
  capture: () => Promise<T>, assertCurrent: () => Promise<void>): Promise<T> {
  if (!identity.hostDeviceId || !identity.nativeId || !['adb', 'ios_bridge', 'local_adapter'].includes(identity.transport))
    throw Error('Original registered native identity required');
  const runtime = new DurableTaskRuntimeStore(container.resolve(FileStorageManager));
  const key = 'native-device:' + JSON.stringify([identity.hostDeviceId, identity.transport, identity.nativeId]);
  const owner = randomUUID();
  let expiresAt = Date.now() + 30_000;
  if (!await runtime.acquireLease(key, owner, 30_000)) throw Error('Registered device is reserved');
  let lost = false;
  const renew = async () => {
    if (lost || Date.now() >= expiresAt) { lost = true; return false; }
    const nextExpiry = Date.now() + 30_000;
    const held = await runtime.acquireLease(key, owner, 30_000);
    if (!held || Date.now() >= nextExpiry) lost = true;
    else expiresAt = nextExpiry;
    return !lost;
  };
  let renewal: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    await assertCurrent();
    if (!await renew()) throw Error('Registered capture custody changed before dispatch');
    timer = setInterval(() => {
      if (renewal || lost) return;
      renewal = renew().then(() => undefined, () => { lost = true; })
        .finally(() => { renewal = undefined; });
    }, 5000);
    timer.unref();
    const result = await capture();
    await assertCurrent();
    if (renewal) await renewal;
    if (!await renew()) throw Error('Registered capture custody lost; frame discarded');
    return result;
  } finally {
    clearInterval(timer);
    await renewal;
    await runtime.releaseLease(key, owner);
  }
}
