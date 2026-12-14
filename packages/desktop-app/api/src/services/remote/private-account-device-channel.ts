import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam, type EnrolledAccountDevice } from './personal-device-enrollment';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { issueClientEnrollment, type EnrollmentTeam } from './remote-client-enrollment';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import {
  readNativePeerPairing, readPeerRecoveryClient, rememberNativePeerPairing,
  rememberPeerRecoveryCertificate, startPeerRecoveryClient, type NativePeerPairing,
} from './peer-recovery-client';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';

export type NativeTeamClientIdentity = {
  clientInstanceId: string;
  privateKey: string;
  encryptionPrivateKey: string;
  encryptionPublicKey: string;
};

/** Models, tools and folder transfers use the same enrolled private-device channel.
 * Inventory supplies routing; pinned identity, enrollment and tunnel auth supply authority. */
export function privateAccountDeviceChannel(storage: FileStorageManager,
  endpoint: Pick<RegisteredModelEndpoint, 'device_id' | 'identity_fingerprint'>,
  routeParameters?: { employeeId: string }, approvedTeam?: () => Promise<EnrollmentTeam | null>,
  admittedDevices?: readonly EnrolledAccountDevice[]) {
  let devices = admittedDevices;
  const roster = async () => devices ??= await readEnrolledAccountDevices(storage);
  return {
    endpoint, origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(), routeParameters,
    identity: () => currentModelOwner(storage),
    assertDevice: async (deviceId: string) => {
      const target = (await roster()).find(value => value.deviceId === deviceId);
      if (deviceId !== endpoint.device_id || !target || target.publicKeyFingerprint !== endpoint.identity_fingerprint)
        throw Error('Private account device is unavailable or its identity changed');
    },
    isOwnedPeer: async () => {
      const devices = await roster();
      const local = devices.find(device => device.deviceId === getLocalSessionDeviceId());
      const peer = devices.find(device => device.deviceId === endpoint.device_id);
      if (local?.owned !== true || !peer || local.deviceId === peer.deviceId || !local.employeeTeam?.id) return false;
      if (peer.owned === true) return local.employeeTeam.id === peer.employeeTeam?.id;
      // A teammate signed in with another account: only inside the approved team this
      // channel was opened for. The relay admits just the team grant exchange for it.
      const team = await approvedTeam?.();
      return team?.teamId === local.employeeTeam.id &&
        [local.deviceId, peer.deviceId].every(id => team.computers.some(computer => computer.deviceId === id));
    },
    approvedClient: async (ownerId: string) => {
      const team = await approvedTeam?.();
      if (approvedTeam && !team?.computers.some(peer => peer.deviceId === endpoint.device_id))
        throw Error('The computer is no longer in the approved team');
      const teamId = team?.teamId ?? (await roster()).find(device => device.deviceId === endpoint.device_id)?.employeeTeam?.id;
      if (!teamId) return null;
      const certificate = await storage.get<RemoteClientEnrollment>('security/team-client-grants', JSON.stringify([ownerId, teamId]));
      if (!certificate) return null;
      const identity = await storage.get<NativeTeamClientIdentity>('security/team-client-identities', ownerId);
      if (!identity || certificate.teamId !== teamId || certificate.clientInstanceId !== identity.clientInstanceId ||
          !certificate.computers.some(peer => peer.deviceId === endpoint.device_id))
        throw Error('The approved team client does not cover this computer');
      return { identity, certificate };
    },
    nativePairing: (ownerId: string) => readNativePeerPairing(storage, ownerId, endpoint.device_id),
    rememberNativePairing: (ownerId: string, pairing: NativePeerPairing) =>
      rememberNativePeerPairing(storage, ownerId, endpoint.device_id, pairing),
    recoveryClient: (ownerId: string) => readPeerRecoveryClient(storage, ownerId, endpoint.device_id),
    startRecovery: (ownerId: string, revokedClientInstanceId: string) =>
      startPeerRecoveryClient(storage, ownerId, endpoint.device_id, revokedClientInstanceId),
    rememberRecoveryCertificate: (ownerId: string, certificate: RemoteClientEnrollment) =>
      rememberPeerRecoveryCertificate(storage, ownerId, endpoint.device_id, certificate),
    enrollment: async (client: {clientInstanceId:string;signingPublicKey:string;encryptionPublicKey:string}) => {
      const owner = await currentModelOwner(storage), deviceId = getLocalSessionDeviceId();
      const team = approvedTeam ? await approvedTeam() : await personalDeviceEnrollmentTeam(storage, deviceId, await roster());
      if (!team?.computers.some(value => value.deviceId === endpoint.device_id)) return null;
      return issueClientEnrollment({profile:storage.userDataPath,deviceId,account:owner.email,team,
        ...client,signingKeyAlgorithm:'RSA-SHA256'});
    },
  };
}
export async function accountModelEndpoints(storage: FileStorageManager, scope: 'owner' | 'team'): Promise<RegisteredModelEndpoint[]> {
  const own = getLocalSessionDeviceId();
  const devices = await readEnrolledAccountDevices(storage);
  const local = devices.find(device => device.deviceId === own);
  if (!local?.employeeTeam?.id) return [];
  const enrolled = await currentEnrollmentTeam(storage, own);
  if (enrolled?.teamId !== local.employeeTeam.id) return [];
  const teamDevices = new Set(enrolled.computers.map(computer => computer.deviceId));
  // Personal grants require the signed-in owner at both ends. Shared team
  // accounts use the team pool, while handoff reads can target any approved teammate.
  if (scope === 'owner' && local.owned !== true) return [];
  return devices.filter(value => (scope === 'team' || value.owned === true) &&
    value.deviceId !== own && teamDevices.has(value.deviceId) &&
    typeof value.publicKeyFingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.publicKeyFingerprint))
    .map(value => ({id:'remote:'+value.deviceId,name:value.deviceName || value.deviceId,
      device_id:value.deviceId,identity_fingerprint:value.publicKeyFingerprint}));
}
