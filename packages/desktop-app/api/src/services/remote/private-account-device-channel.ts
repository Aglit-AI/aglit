import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { issueClientEnrollment, type EnrollmentTeam } from './remote-client-enrollment';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';

/** Models, tools and folder transfers use the same enrolled private-device channel.
 * Inventory supplies routing; pinned identity, enrollment and tunnel auth supply authority. */
export function privateAccountDeviceChannel(storage: FileStorageManager,
  endpoint: Pick<RegisteredModelEndpoint, 'device_id' | 'identity_fingerprint'>,
  routeParameters?: { employeeId: string }, approvedTeam?: () => Promise<EnrollmentTeam | null>) {
  let devices: Awaited<ReturnType<typeof readEnrolledAccountDevices>> | undefined;
  const roster = async () => devices ??= await readEnrolledAccountDevices(storage);
  return {
    endpoint, origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(), routeParameters,
    identity: () => currentModelOwner(storage),
    assertDevice: async (deviceId: string) => {
      const target = (await roster()).find(value => value.deviceId === deviceId);
      if (deviceId !== endpoint.device_id || !target || target.publicKeyFingerprint !== endpoint.identity_fingerprint)
        throw Error('Private account device is unavailable or its identity changed');
    },
    enrollment: async (client: {clientInstanceId:string;signingPublicKey:string;encryptionPublicKey:string}) => {
      const owner = await currentModelOwner(storage), deviceId = getLocalSessionDeviceId();
      const team = approvedTeam ? await approvedTeam() : await personalDeviceEnrollmentTeam(storage, deviceId, await roster());
      if (!team?.computers.some(value => value.deviceId === endpoint.device_id)) return null;
      return issueClientEnrollment({profile:storage.userDataPath,deviceId,account:owner.email,team,
        ...client,signingKeyAlgorithm:'RSA-SHA256'});
    },
  };
}
export async function accountModelEndpoints(storage: FileStorageManager): Promise<RegisteredModelEndpoint[]> {
  const own = getLocalSessionDeviceId();
  const devices = await readEnrolledAccountDevices(storage);
  const local = devices.find(device => device.deviceId === own);
  if (!local?.employeeTeam?.id) return [];
  const enrolled = await currentEnrollmentTeam(storage, own);
  if (enrolled?.teamId !== local.employeeTeam.id) return [];
  const teamDevices = new Set(enrolled.computers.map(computer => computer.deviceId));
  return devices.filter(value => value.deviceId !== own && teamDevices.has(value.deviceId) &&
    typeof value.publicKeyFingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.publicKeyFingerprint))
    .map(value => ({id:'remote:'+value.deviceId,name:value.deviceName || value.deviceId,
      device_id:value.deviceId,identity_fingerprint:value.publicKeyFingerprint}));
}
