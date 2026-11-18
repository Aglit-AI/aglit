import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from '../remote/personal-device-enrollment';
import { issueClientEnrollment } from '../remote/remote-client-enrollment';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { prepareNativeRuntimeOperation } from './native-runtime-operation';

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
  const devices = await readEnrolledAccountDevices(storage);
  const peer = devices.find(device => device.deviceId === target);
  if (!peer || typeof peer.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(peer.publicKeyFingerprint))
    throw Error('Enrolled peer identity required');
  return requestPrivateDevice({
    endpoint: { device_id: target, identity_fingerprint: peer.publicKeyFingerprint },
    origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(),
    identity: () => currentModelOwner(storage),
    nativeRuntimeOperation: operation,
    assertDevice: async deviceId => {
      const current = (await readEnrolledAccountDevices(storage)).find(device => device.deviceId === deviceId);
      if (deviceId !== target || current?.publicKeyFingerprint !== peer.publicKeyFingerprint)
        throw Error('Native peer enrollment changed');
    },
    enrollment: async client => {
      const owner = await currentModelOwner(storage);
      const team = await personalDeviceEnrollmentTeam(storage, originalDevice);
      if (!team?.computers.some(device => device.deviceId === target)) return null;
      return issueClientEnrollment({ profile: storage.userDataPath, deviceId: originalDevice,
        account: owner.email, team, ...client, signingKeyAlgorithm: 'RSA-SHA256' });
    },
  }, 'nativeRuntimeRequest', undefined, signal);
}
