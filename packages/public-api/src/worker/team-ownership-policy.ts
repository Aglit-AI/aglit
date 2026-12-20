import type { DurableObjectTransaction } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { TeamDirectoryActor, TeamOwnershipCommit } from './account-team-directory';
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
/** One pending owner change per team. The approver is the proposed owner, or the current owner
 * when an admin asks to become the owner themselves. */
type Request = {
  requestId: string;
  requester: TeamDirectoryActor;
  owner: TeamDirectoryActor;
  recipient: TeamDirectoryActor;
  approver: TeamDirectoryActor;
  requestedAt: number;
  expiresAt: number;
  claimDeadline?: number;
};
export type TeamOwnershipPreparation =
  | { completed: true }
  | { completed: false; input: Omit<TeamOwnershipCommit, 'enrollments'> };
type Receipt = components['schemas']['TeamOwnershipRequest'];
const stateKey = 'team-ownership-request:v2';
const requestDuration = 7 * 24 * 60 * 60 * 1000;
const claimDuration = 2 * 60 * 1000;

const sameActor = (left: TeamDirectoryActor, right: TeamDirectoryActor) =>
  left.userId === right.userId && left.email === right.email;
const acceptedMember = (policy: TeamPolicy, email: string) => {
  const member = policy.members.find(row => row.email === email);
  return hasAcceptedTeamAccess(member) ? member : undefined;
};
export const teamOwnerEmail = (team: TeamDefinition) => team.ownership?.ownerEmail ?? team.initialAdmins[0];
const involved = (request: Request, actor: TeamDirectoryActor) =>
  [request.requester, request.approver, request.recipient, request.owner].some(person => sameActor(person, actor));
const receipt = (request: Request, team: TeamDefinition, actor: TeamDirectoryActor): Receipt => ({
  teamId: team.teamId,
  teamName: team.teamName,
  requestId: request.requestId,
  requesterEmail: request.requester.email,
  ownerEmail: request.owner.email,
  recipientEmail: request.recipient.email,
  approverEmail: request.approver.email,
  requestedAt: new Date(request.requestedAt).toISOString(),
  expiresAt: new Date(request.expiresAt).toISOString(),
  canRespond: sameActor(request.approver, actor),
  canCancel: sameActor(request.requester, actor) && !sameActor(request.approver, actor),
});

/** The directory switches ownership and enrollments together. An interrupted response can
 * always replay the resulting role projection from that committed directory definition. */
export function syncTeamOwner(policy: TeamPolicy, team: TeamDefinition): boolean {
  const version = team.ownership?.version ?? 0;
  const applied = policy.ownershipVersion ?? 0;
  if (version < applied) throw new TeamPolicyError('Team ownership changed. Refresh Teams.', 409);
  if (!team.ownership || version === applied) return false;
  const member = acceptedMember(policy, team.ownership.ownerEmail);
  if (!member) throw new TeamPolicyError('The new owner’s membership could not be confirmed', 409);
  member.role = 'team_admin';
  policy.ownershipVersion = version;
  policy.accessRevision = (policy.accessRevision ?? 0) + 1;
  return true;
}

/** Keep only the two participating memberships fixed during the short directory commit. */
export async function requireNoOwnershipCommit(
  transaction: DurableObjectTransaction, team: TeamDefinition, action: string, email: string, value?: string
) {
  if (!['revoke', 'set_role', 'leave', 'retire', 'add_admin'].includes(action)) return;
  const request = await transaction.get<Request>(stateKey);
  if (!request?.claimDeadline || request.claimDeadline <= Date.now() || team.ownership?.requestId === request.requestId) return;
  const affected = action === 'leave' ? email : value;
  if (action === 'retire' || action === 'add_admin' || affected === request.owner.email || affected === request.recipient.email)
    throw new TeamPolicyError('Team ownership is changing. Refresh and try again.', 409);
}

export async function applyTeamOwnershipOperation(
  transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition, operation: TeamOwnershipInput
): Promise<Receipt | TeamOwnershipPreparation | null> {
  const { actor, action } = operation;
  const actorMember = acceptedMember(policy, actor.email);
  if (!team.ownerUserId || !actor.userId || !actorMember)
    throw new TeamPolicyError('Accepted team membership required');
  const now = Date.now();
  let pending = await transaction.get<Request>(stateKey);
  const completed = pending !== undefined && team.ownership?.requestId === pending.requestId &&
    team.ownerUserId === pending.recipient.userId;
  // A request ends when it completes, expires, or the owner it was made against changes.
  const stale = pending !== undefined && !completed && !(pending.claimDeadline && pending.claimDeadline > now) &&
    (pending.expiresAt <= now || team.ownerUserId !== pending.owner.userId ||
     !acceptedMember(policy, pending.recipient.email) || !acceptedMember(policy, pending.approver.email));
  if (pending && stale && action !== 'accept_ownership') {
    await transaction.delete(stateKey);
    pending = undefined;
  }

  if (action === 'view_ownership_request')
    return pending && !completed && involved(pending, actor) ? receipt(pending, team, actor) : null;

  if (action === 'request_ownership') {
    if (team.ownerUserId !== actor.userId && actorMember.role !== 'team_admin')
      throw new TeamPolicyError('Only the team owner or an admin can choose the owner');
    const recipient = operation.recipient;
    if (!recipient?.userId || !acceptedMember(policy, recipient.email))
      throw new TeamPolicyError('Choose an accepted team member', 409);
    if (team.ownerUserId === recipient.userId) throw new TeamPolicyError('This person already owns the team', 409);
    if (operation.expectedRevision !== (policy.accessRevision ?? 0))
      throw new TeamPolicyError('Team membership changed. Refresh Teams and try again.', 409);
    const owner = { userId: team.ownerUserId, email: teamOwnerEmail(team) };
    if (acceptedMember(policy, owner.email)?.role !== 'team_admin')
      throw new TeamPolicyError('The current team owner must remain an accepted administrator', 409);
    if (pending && !completed) {
      if (pending.claimDeadline && pending.claimDeadline > now)
        throw new TeamPolicyError('Team ownership is changing. Refresh and try again.', 409);
      if (sameActor(pending.requester, actor) && sameActor(pending.recipient, recipient)) return receipt(pending, team, actor);
    }
    const approver = sameActor(recipient, actor) ? owner : recipient;
    const next: Request = { requestId: crypto.randomUUID(), requester: actor, owner, recipient, approver,
      requestedAt: now, expiresAt: now + requestDuration };
    await transaction.put(stateKey, next);
    return receipt(next, team, actor);
  }

  if (!pending || pending.requestId !== operation.requestId)
    throw new TeamPolicyError('This ownership request has expired or changed. Refresh Teams.', 409);
  if (completed) {
    if (action === 'accept_ownership') return { completed: true };
    throw new TeamPolicyError('Ownership has already changed. Refresh Teams.', 409);
  }
  if (action === 'cancel_ownership' ? !sameActor(pending.requester, actor) : !sameActor(pending.approver, actor))
    throw new TeamPolicyError('This ownership request belongs to another person');
  if (action === 'cancel_ownership' || action === 'reject_ownership') {
    if (pending.claimDeadline && pending.claimDeadline > now)
      throw new TeamPolicyError('Team ownership is changing. Refresh and try again.', 409);
    await transaction.delete(stateKey);
    return null;
  }

  // accept_ownership
  if (stale) {
    await transaction.delete(stateKey);
    throw new TeamPolicyError('This ownership request has expired or changed. Refresh Teams.', 409);
  }
  if (acceptedMember(policy, pending.owner.email)?.role !== 'team_admin')
    throw new TeamPolicyError('The current team owner must remain an accepted administrator', 409);
  if (!pending.claimDeadline || pending.claimDeadline <= now) {
    pending.claimDeadline = Math.min(pending.expiresAt, now + claimDuration);
    await transaction.put(stateKey, pending);
  }
  return {
    completed: false,
    input: { teamId: team.teamId, requestId: pending.requestId, owner: pending.owner, recipient: pending.recipient,
      deadline: pending.claimDeadline },
  };
}
