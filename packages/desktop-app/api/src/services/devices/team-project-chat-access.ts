import type { FileStorageManager } from '../core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveProjectDirectory } from '../chat/project-directory';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { findSyncedProjectForDirectory } from './task-reassignment-project';

/** A team member who is not the computer owner may start a chat only inside an enabled
 * synced project of this employee tagged with the team this computer is enrolled in (its
 * personal team included): exactly the projects the member listing shows (get_team_projects
 * lists folder.team_id === the enrolled team). Untagged projects and any other folder stay
 * owner-only. */
export async function isMemberTeamProjectDirectory(storage: FileStorageManager, employeeId: string, workingDirectory: unknown) {
  const directory = await resolveProjectDirectory(workingDirectory).catch(() => null);
  if (!directory) return false;
  const project = await findSyncedProjectForDirectory(storage, employeeId, directory).catch(() => undefined);
  if (!project?.teamId) return false;
  const team = await currentEnrollmentTeam(storage, getLocalSessionDeviceId(), 'required').catch(() => null);
  return team?.teamId === project.teamId;
}
