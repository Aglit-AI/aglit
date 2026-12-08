import type { FileStorageManager } from '../core/file-storage-manager';
import type { EnrollmentTeam } from './remote-client-enrollment';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { createPublicKey } from 'node:crypto';
import { reconcileTeamMembership } from './team-membership-reconciliation';
import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import { teamEnrollmentTrust } from './team-enrollment-roster';

/** Only a reconciled approved team or the current account's enrolled
 * computers introduce peer keys (see teamEnrollmentTrust). Package manifests never enroll a team. */
export async function currentEnrollmentTeam(storage: FileStorageManager, deviceId: string,
  fresh: boolean | 'required' = false): Promise<EnrollmentTeam | null> {
  const local = await approvedEnrollmentTeam(storage);
  if (!local) return personalDeviceEnrollmentTeam(storage, deviceId);
  const reconciled = await reconcileTeamMembership(storage, deviceId, local, fresh);
  // The registry only extends or re-homes trust; an unreachable registry keeps the approved roster.
  const registry = await personalDeviceEnrollmentTeam(storage, deviceId).catch(error => {
    if (fresh === 'required' && !reconciled) throw error;
    return null;
  });
  const approved = reconciled ? { teamId: reconciled.teamId, computers: reconciled.computers.map(computer => ({ ...computer,
    publicKey: createPublicKey({ key: Buffer.from(computer.publicKey, 'base64'), type: 'spki', format: 'der' })
      .export({ type: 'spki', format: 'pem' }).toString() })) } : null;
  return teamEnrollmentTrust(deviceId, local.teamId, approved, registry);
}
