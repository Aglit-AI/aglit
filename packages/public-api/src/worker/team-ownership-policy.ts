import type { TeamDirectoryActor } from './account-team-directory';
import type { TeamDefinition } from './team-access-catalog-shared';
import { hasAcceptedTeamAccess, TeamPolicyError, type TeamPolicy } from './team-access-state';

export type TeamOwnershipAction =
  | 'view_ownership_request' | 'request_ownership' | 'accept_ownership' | 'reject_ownership' | 'cancel_ownership';

export type TeamOwnershipInput = {
  action: TeamOwnershipAction;
  actor: TeamDirectoryActor;
  requestId?: string;
  recipient?: TeamDirectoryActor;
  expectedRevision?: number;
};
export const teamOwnerEmail = (team: TeamDefinition) => team.ownership?.ownerEmail ?? team.initialAdmins[0];

/** The directory switches ownership and enrollments together. An interrupted response can
 * always replay the resulting role projection from that committed directory definition. */
export function syncTeamOwner(policy: TeamPolicy, team: TeamDefinition): boolean {
  const version = team.ownership?.version ?? 0;
  const applied = policy.ownershipVersion ?? 0;
  if (version < applied) throw new TeamPolicyError('Team ownership changed. Refresh Teams.', 409);
  if (!team.ownership || version === applied) return false;
  const ownerEmail = team.ownership.ownerEmail;
  const member = policy.members.find(row => row.email === ownerEmail);
  if (!member || !hasAcceptedTeamAccess(member)) throw new TeamPolicyError('The new owner’s membership could not be confirmed', 409);
  member.role = 'team_admin';
  policy.ownershipVersion = version;
  policy.accessRevision = (policy.accessRevision ?? 0) + 1;
  return true;
}
