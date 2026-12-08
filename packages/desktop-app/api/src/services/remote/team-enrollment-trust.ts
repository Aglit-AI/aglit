import type { FileStorageManager } from '../core/file-storage-manager';
import type { EnrollmentTeam } from './remote-client-enrollment';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { createPublicKey } from 'node:crypto';
import { reconcileTeamMembership } from './team-membership-reconciliation';
import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';

/** Only a reconciled approved team or the current account's enrolled Personal
 * devices introduce peer keys. Package manifests never enroll a team. */
export async function currentEnrollmentTeam(storage: FileStorageManager, deviceId: string,
  fresh: boolean | 'required' = false): Promise<EnrollmentTeam | null> {
  const local = await approvedEnrollmentTeam(storage);
  const approved = local ? await reconcileTeamMembership(storage, deviceId, local, fresh) : undefined;
  if (local && !approved) return null;
  if (approved) return approved.computers.some(computer => computer.deviceId === deviceId) ? {
    teamId: approved.teamId, computers: approved.computers.map(computer => ({ ...computer,
      publicKey: createPublicKey({ key: Buffer.from(computer.publicKey, 'base64'), type: 'spki', format: 'der' })
        .export({ type: 'spki', format: 'pem' }).toString() })),
  } : null;
  return personalDeviceEnrollmentTeam(storage, deviceId);
}
