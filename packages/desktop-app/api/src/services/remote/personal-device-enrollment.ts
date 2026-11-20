import { createHash, createPublicKey } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import type { EnrollmentTeam } from './remote-client-enrollment';

export type EnrolledAccountDevice = {
  deviceId: string; deviceName?: string; publicKey?: string; publicKeyFingerprint: string;
  enabled?: boolean; localOnly?: boolean;
  employeeTeam?: { id: string; kind: string; name?: string; ownerEmail?: string };
};
export async function readEnrolledAccountDevices(storage: FileStorageManager, signal?: AbortSignal): Promise<EnrolledAccountDevice[]> {
  const owner = await currentModelOwner(storage);
  const response = await fetch(createDesktopPublicApiClient().resolveUrl('/users/me/devices', {}), {
    headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(Error(`Registered private devices are unavailable (HTTP ${response.status})`), { status: response.status });
  }
  if (Number(response.headers.get('content-length') ?? 0) > 1024 * 1024) throw Error('Private device inventory is too large');
  const data = await response.json() as { devices?: unknown };
  if (!Array.isArray(data.devices) || data.devices.length > 256) throw Error('Invalid private device inventory');
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Private device account changed');
  return data.devices.filter((device: any) => device && typeof device.deviceId === 'string' &&
    device.enabled !== false && !device.localOnly);
}
/** Only enabled native keys enrolled on this account's Personal team. No browser
 * key, provider endpoint, workspace assignment or claimed employee establishes trust. */
export async function personalDeviceEnrollmentTeam(storage: FileStorageManager, deviceId: string,
  devices?: readonly EnrolledAccountDevice[]): Promise<EnrollmentTeam | null> {
  const enrolled = devices ?? await readEnrolledAccountDevices(storage);
  const own = enrolled.find(device => device.deviceId === deviceId);
  if (!own || own.employeeTeam?.kind !== 'personal') return null;
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  if (!own.publicKey || own.publicKeyFingerprint !== identity.fingerprint) throw Error('Original enrolled computer identity changed');
  const teamId = own.employeeTeam.id;
  if (!teamId) throw Error('Personal enrollment team unavailable');
  const computers = enrolled.filter(device => device.employeeTeam?.id === teamId && device.employeeTeam.kind === 'personal' &&
      typeof device.publicKey === 'string' && typeof device.publicKeyFingerprint === 'string')
    .map(device => {
      if (!device.publicKey) throw Error('Enrolled private device key unavailable');
      const key = createPublicKey(device.publicKey);
      if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
          createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex') !== device.publicKeyFingerprint)
        throw Error('Enrolled private device identity changed');
      return {deviceId: device.deviceId, publicKey: key.export({type:'spki',format:'pem'}).toString()};
    });
  if (computers.length > 50 || new Set(computers.map(device => device.deviceId)).size !== computers.length)
    throw Error('Invalid personal enrollment roster');
  const owner = await currentModelOwner(storage);
  return {teamId, account: owner.email, computers};
}
