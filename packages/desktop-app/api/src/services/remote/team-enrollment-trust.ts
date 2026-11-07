import { employeeTeamPublicKeys } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { getWorkspaceEnrollmentTeam } from '../workspace/workspace-service';
import type { EnrollmentTeam } from './remote-client-enrollment';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { createPublicKey } from 'node:crypto';
import { reconcileTeamMembership } from './team-membership-reconciliation';
import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';

/** Reuse the decentralized team roster and keys used by employee communication.
 * Provider device lists and account/role claims never introduce peer keys.
 */
export async function currentEnrollmentTeam(storage: FileStorageManager, deviceId: string, fresh = false): Promise<EnrollmentTeam | null> {
  const local = await approvedEnrollmentTeam(storage);
  const approved = local ? await reconcileTeamMembership(storage, deviceId, local, fresh) : undefined;
  if (local && !approved) return null;
  if (approved) return approved.computers.some(computer => computer.deviceId === deviceId) ? {
    teamId: approved.teamId, computers: approved.computers.map(computer => ({ ...computer,
      publicKey: createPublicKey({ key: Buffer.from(computer.publicKey, 'base64'), type: 'spki', format: 'der' })
        .export({ type: 'spki', format: 'pem' }).toString() })),
  } : null;
  const personal = await personalDeviceEnrollmentTeam(storage, deviceId);
  if (personal) return personal;
  const scope = await resolveWorkspaceScope(storage, {});
  if (!scope.workspaceId) return null;
  const team = await getWorkspaceEnrollmentTeam(storage, scope.workspaceId, deviceId);
  if (!team) return null;
  return { teamId: team.teamId, computers: [...employeeTeamPublicKeys(team.assignments)]
    .map(([deviceId, publicKey]) => ({ deviceId, publicKey })) };
}
