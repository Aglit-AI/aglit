import { employeeTeamPublicKeys } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { getWorkspaceEnrollmentTeam } from '../workspace/workspace-service';
import type { EnrollmentTeam } from './remote-client-enrollment';

/** Reuse the decentralized team roster and keys used by employee communication.
 * Provider device lists and account/role claims never introduce peer keys.
 */
export async function currentEnrollmentTeam(storage: FileStorageManager, deviceId: string): Promise<EnrollmentTeam | null> {
  const scope = await resolveWorkspaceScope(storage, {});
  if (!scope.workspaceId) return null;
  const team = await getWorkspaceEnrollmentTeam(storage, scope.workspaceId, deviceId);
  if (!team) return null;
  return { teamId: team.teamId, computers: [...employeeTeamPublicKeys(team.assignments)]
    .map(([deviceId, publicKey]) => ({ deviceId, publicKey })) };
}
