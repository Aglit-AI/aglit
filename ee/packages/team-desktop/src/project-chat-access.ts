// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { FileStorageManager } from '../../../../packages/desktop-app/api/src/services/core/file-storage-manager';
import { getLocalSessionDeviceId } from '../../../../packages/desktop-app/api/src/edition/host';
import { checkTeamEmailAccess } from '../../../../packages/desktop-app/api/src/services/auth/team-email-access';
import { resolveProjectDirectory } from '../../../../packages/desktop-app/api/src/services/chat/project-directory';
import { currentEnrollmentTeam } from '../../../../packages/desktop-app/api/src/services/remote/team-enrollment-trust';
import { findSyncedProjectForDirectory } from '../../../../packages/desktop-app/api/src/services/devices/task-reassignment-project';

/** The folder a team member (not the computer owner) may start a chat in, or null.
 * Folder: the realpath of the request (symlinks and .. resolved) must lie inside an enabled
 * synced project of this employee tagged with the team this computer is enrolled in, which
 * is exactly what the member project listing (get_team_projects) shows. Untagged projects and
 * any other folder stay owner-only.
 * Actor: the account must hold accepted access to this computer in its team right now, read
 * live from the team policy (POST /companies/email-access, team action 'authorize'), the same
 * check that admits a member's remote session. Removed or never-accepted accounts fail, and so
 * does any error (fail closed). */
export async function memberTeamProjectDirectory(storage: FileStorageManager, employeeId: string,
  actorEmail: string, workingDirectory: unknown): Promise<string | null> {
  const directory = await resolveProjectDirectory(workingDirectory).catch(() => null);
  if (!directory) return null;
  const project = await findSyncedProjectForDirectory(storage, employeeId, directory).catch(() => undefined);
  if (!project?.teamId) return null;
  const team = await currentEnrollmentTeam(storage, getLocalSessionDeviceId(), 'required').catch(() => null);
  if (team?.teamId !== project.teamId) return null;
  const member = await checkTeamEmailAccess(storage, actorEmail.trim().toLowerCase()).catch(() => false);
  return member ? directory : null;
}
