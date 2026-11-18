import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from '../remote/personal-device-enrollment';
import { issueClientEnrollment } from '../remote/remote-client-enrollment';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { prepareNativeRuntimeOperation } from './native-runtime-operation';

// Routing metadata only. Every operation retains the signed/encrypted peer's
// live authorization boundary. Coalesce the account catalog across input and
// signaling requests instead of fetching it several times per pointer event.
const nativeRosters = new WeakMap<FileStorageManager, { scope: string; expiresAt: number;
  pending: ReturnType<typeof readEnrolledAccountDevices> }>();
async function nativeRoster(storage: FileStorageManager) {
  const owner = await currentModelOwner(storage);
  const scope = JSON.stringify([owner.ownerId, owner.sessionId, owner.email]);
  const held = nativeRosters.get(storage);
  if (held?.scope === scope && held.expiresAt > Date.now()) return held.pending;
  const entry = { scope, expiresAt: Date.now() + 15000, pending: readEnrolledAccountDevices(storage) };
  nativeRosters.set(storage, entry);
  try { const devices = await entry.pending; entry.expiresAt = Date.now() + 15000; return devices; }
  catch (error) { if (nativeRosters.get(storage) === entry) nativeRosters.delete(storage); throw error; }
}

/** Native transport adapter to the same remote operation used by Console.
 * Native credentials remain in the original process; the peer independently
 * checks account/device, encrypted request, chat ownership and approvals. */
export async function requestNativeWorkspace(storage: FileStorageManager, input: unknown, signal?: AbortSignal): Promise<Response> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'operation,target_device_id') throw Error('Closed native workspace request required');
  const { target_device_id: target, operation } = input as Record<string, unknown>;
  const originalDevice = getLocalSessionDeviceId();
  if (typeof target !== 'string' || !target || target.length > 128 || target === originalDevice)
    throw Error('Explicit remote computer required');
  prepareNativeRuntimeOperation(operation, target);
  const originalOwner = await currentModelOwner(storage);
  const devices = await nativeRoster(storage);
  const peer = devices.find(device => device.deviceId === target);
  if (!peer || typeof peer.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(peer.publicKeyFingerprint))
    throw Error('Enrolled peer identity required');
  return requestPrivateDevice({
    endpoint: { device_id: target, identity_fingerprint: peer.publicKeyFingerprint },
    origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(),
    identity: async () => {
      const owner = await currentModelOwner(storage);
      if (owner.ownerId !== originalOwner.ownerId || owner.sessionId !== originalOwner.sessionId || owner.email !== originalOwner.email)
        throw Error('Original native account changed');
      return owner;
    },
    nativeRuntimeOperation: operation,
    assertDevice: async deviceId => {
      const current = (await nativeRoster(storage)).find(device => device.deviceId === deviceId);
      if (deviceId !== target || current?.publicKeyFingerprint !== peer.publicKeyFingerprint)
        throw Error('Native peer enrollment changed');
    },
    enrollment: async client => {
      const owner = await currentModelOwner(storage);
      const team = await personalDeviceEnrollmentTeam(storage, originalDevice, devices);
      if (!team?.computers.some(device => device.deviceId === target)) return null;
      return issueClientEnrollment({ profile: storage.userDataPath, deviceId: originalDevice,
        account: owner.email, team, ...client, signingKeyAlgorithm: 'RSA-SHA256' });
    },
  }, 'nativeRuntimeRequest', undefined, signal);
}
