// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// The people half of a team policy transaction. TeamAccessState (core) owns storage and calls these steps in order.
import type { AbortSignal as WorkerAbortSignal, DurableObjectTransaction } from '@cloudflare/workers-types';
import { pendingAccountStore, UserInformationService } from '../../../../../packages/public-api/src/core/services/user-information-service';
import { notificationEventStub } from '../../../../../packages/public-api/src/worker/notification-event-state';
import { accountTeamDirectory } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import type { TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog-shared';
import {
  assertTeamScope, hasAcceptedTeamAccess, normalizedEmail, TeamPolicyError,
  type TeamAccessEnv, type TeamInvitationRequest, type TeamInviteLinkPolicy, type TeamInviteLinkUpdate,
  type TeamOperation, type TeamPolicy,
} from '../../../../../packages/public-api/src/worker/team-access-state';
import type { TeamPolicyChange } from '../../../../../packages/public-api/src/worker/team-extension';
import { applyTeamOwnershipOperation, requireNoOwnershipCommit } from '../ownership/policy';
import { checkPersonLimit, isTeamEdition, teamSummary, TEAM_EDITION_RECORD_KEY, type TeamEditionRecord } from './limits';
import { applyPeopleOperation } from './operations';

type InviteLinkRequest = { requestId: string; by: string; update: TeamInviteLinkUpdate; expiresAt: number };
type DirectoryProjection = { emails: string[]; revision: number };
const inviteLinkRequestKey = 'invite-link-request:v1';
const DIRECTORY_ACTIONS = new Set(['invite', 'approve_invite', 'accept', 'revoke', 'leave', 'decline']);

export const auditedActions: ReadonlySet<string> = new Set(['invite', 'revoke', 'leave', 'decline', 'retry_invitation',
  'resend_invitation', 'save_squad', 'delete_squad', 'update_invite_link', 'accept', 'set_role']);

export const guard = (transaction: DurableObjectTransaction, team: TeamDefinition, operation: TeamOperation) =>
  requireNoOwnershipCommit(transaction, team, operation.action, normalizedEmail(operation.email),
    operation.value === undefined ? undefined : normalizedEmail(operation.value));

/** Ownership and invite-link requests finish here. Every other operation continues unchanged. */
export async function prepare(transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition,
  operation: TeamOperation): Promise<{ result: unknown } | { operation: TeamOperation }> {
  if (operation.action === 'ownership_transfer') {
    assertTeamScope(policy, team);
    if (!operation.ownership || operation.email !== operation.ownership.actor.email)
      throw new TeamPolicyError('Authenticated account required');
    return { result: await applyTeamOwnershipOperation(transaction, policy, team, operation.ownership) };
  }
  if (operation.action === 'request_invite_link') {
    // Validate the proposed write without changing the authorization policy.
    const proposed = applyPeopleOperation({ ...policy }, team, { ...operation, action: 'update_invite_link' }) as TeamInviteLinkPolicy;
    const request: InviteLinkRequest = {
      requestId: crypto.randomUUID(),
      by: normalizedEmail(operation.email),
      update: { enabled: proposed.enabled, patterns: proposed.patterns, role: proposed.role, expectedRevision: operation.inviteLink!.expectedRevision },
      expiresAt: Date.now() + 120000,
    };
    await transaction.put(inviteLinkRequestKey, request);
    return { result: { requestId: request.requestId } };
  }
  if (operation.action === 'apply_invite_link') {
    const request = await transaction.get<InviteLinkRequest>(inviteLinkRequestKey);
    if (!request || request.requestId !== operation.requestId || request.expiresAt <= Date.now())
      throw new TeamPolicyError('Invite link request expired or changed. Save the settings again.', 409);
    // Recheck the original requester, since the device signature alone
    // authenticates the enrolled computer, not a human administrator.
    return { operation: { action: 'update_invite_link', email: request.by, inviteLink: request.update } };
  }
  return { operation };
}

/**
 * Person limit (edition boundary). Runs after an operation added a person to
 * the in-memory policy and before anything is committed, so a refusal rolls
 * the whole operation back. While limits only observe, it logs and records
 * the team's edition facts without changing the outcome.
 */
async function checkAddedPerson(transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition,
  action: TeamOperation['action'], acceptedBefore: number, activeBefore: ReadonlySet<string>) {
  const acceptedAfter = policy.members.filter(hasAcceptedTeamAccess).length;
  const added = action === 'accept'
    ? acceptedAfter > acceptedBefore
    : (action === 'invite' || action === 'approve_invite') &&
      policy.members.some(member => member.status !== 'revoked' && !activeBefore.has(member.email));
  if (!added) return;
  const record = await transaction.get<TeamEditionRecord>(TEAM_EDITION_RECORD_KEY);
  const limit = checkPersonLimit(teamSummary(team.teamId, acceptedBefore, record), action);
  if (limit.refuse) throw new TeamPolicyError(limit.decision.reason, 403);
  if (!isTeamEdition()) return;
  const now = new Date().toISOString();
  const next: TeamEditionRecord = record ?? { version: 1, firstEvaluatedAt: now, acceptedPeopleAtFirstEvaluation: acceptedBefore };
  // The second accepted person, not the invitation, starts the 30-day team trial.
  if (action === 'accept' && limit.decision.startsTrial && !next.trialStartedAt)
    Object.assign(next, { trialStartedAt: now, trialReason: 'second_person' });
  if (JSON.stringify(next) !== JSON.stringify(record)) await transaction.put(TEAM_EDITION_RECORD_KEY, next);
}

export async function begin(transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition,
  operation: TeamOperation): Promise<TeamPolicyChange> {
  const requests = (policy.invitationRequests ??= []);
  // Cold decisions remain separately persisted. Rehydrate only the exact
  // record needed for rejection enforcement or retry idempotency.
  const archiveKey =
    operation.action === 'accept' || operation.action === 'preview_invitation'
      ? `invitation-rejection:${normalizedEmail(operation.email)}`
      : operation.action === 'approve_invite' || operation.action === 'reject_invite'
        ? `invitation-request:${operation.requestId}`
        : operation.action === 'invite'
          ? `invitation-approved:${JSON.stringify([normalizedEmail(operation.email), normalizedEmail(operation.value ?? '')])}`
          : null;
  if (archiveKey) {
    const archived = await transaction.get<TeamInvitationRequest>(archiveKey);
    if (archived && !requests.some(request => request.id === archived.id))
      requests.push(archived);
  }
  const target = ['invite', 'approve_invite', 'revoke', 'retry_invitation', 'resend_invitation'].includes(operation.action)
    ? operation.value : ['accept', 'decline', 'leave'].includes(operation.action) ? operation.email : undefined;
  const pendingInvitation = () => {
    const member = target && policy.members.find(row => row.email === normalizedEmail(target));
    return Boolean(member && member.status === 'pending' && !Object.hasOwn(member, 'legacyAccess'));
  };
  const priorInvitation = pendingInvitation();
  const acceptedBefore = policy.members.filter(hasAcceptedTeamAccess).length;
  const activeBefore = new Set(policy.members.filter(member => member.status !== 'revoked').map(member => member.email));
  return {
    async applied() {
      await checkAddedPerson(transaction, policy, team, operation.action, acceptedBefore, activeBefore);
      if (policy.squads && ['revoke', 'leave'].includes(operation.action)) {
        const eligibleMembers = new Set(policy.members.filter(hasAcceptedTeamAccess).map(entry => entry.email));
        for (const squad of policy.squads) squad.memberEmails = squad.memberEmails.filter(email => eligibleMembers.has(email));
      }
    },
    async archive() {
      // Keep pending work plus twenty recent decisions in the hot policy.
      // Every evicted decision retains its full reason, reviewer and timestamps
      // under a tenant-scoped durable key, never a discarded audit record.
      const reviewed = requests
        .filter(request => request.status !== 'pending')
        .sort((a, b) =>
          (a.reviewedAt ?? a.requestedAt).localeCompare(b.reviewedAt ?? b.requestedAt)
        );
      const evicted = reviewed.slice(0, Math.max(0, reviewed.length - 20));
      for (const record of evicted) {
        await transaction.put(`invitation-request:${record.id}`, record);
        if (record.status === 'rejected')
          await transaction.put(`invitation-rejection:${record.email}`, record);
        else
          await transaction.put(
            `invitation-approved:${JSON.stringify([record.requestedBy, record.email])}`,
            record
          );
      }
      if (evicted.length) {
        const ids = new Set(evicted.map(record => record.id));
        policy.invitationRequests = requests.filter(record => !ids.has(record.id));
      }
      return evicted.length > 0;
    },
    response(result) {
      const changed = priorInvitation !== pendingInvitation();
      const approvedInvite = target && ['invite', 'approve_invite', 'retry_invitation', 'resend_invitation'].includes(operation.action) &&
        policy.members.some(member => member.email === normalizedEmail(operation.email) && member.role === 'team_admin' && member.status === 'accepted') && pendingInvitation();
      const directory: DirectoryProjection | undefined = DIRECTORY_ACTIONS.has(operation.action) ? {
        revision: policy.accessRevision ?? 0,
        emails: policy.members.filter(member => member.status !== 'revoked').map(member => member.email),
      } : undefined;
      return {
        body: directory ? { result, directory } : result,
        headers: { ...(changed ? { 'x-invitation-changed': '1' } : {}), ...(approvedInvite ? { 'x-reserve-invited-account': '1' } : {}) },
      };
    },
  };
}

/** Indexes members, reserves the invited account and tells the invited person's open apps. */
export async function committed(env: TeamAccessEnv, team: TeamDefinition, operation: TeamOperation,
  response: { headers: { get(name: string): string | null } }, body: unknown) {
  const namespace = env.TEAM_ACCESS_STATE!;
  const data = body as { result?: unknown; directory?: DirectoryProjection } | null;
  if (data?.directory) await accountTeamDirectory(env, { action: 'index_members', teamId: team.teamId, ...data.directory });
  if (response.headers.get('x-reserve-invited-account') === '1' && operation.value) {
    if (!env.USER_REGISTRY || !env.EMAIL_TO_USER_ID) throw Error('Invited account storage unavailable');
    const email = normalizedEmail(operation.value);
    const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
    // The identity is reserved, never the access: this person still has to accept the
    // invitation from an authenticated session before any computer answers to them.
    if (!await users.getUserByEmail(email)) await pendingAccountStore(namespace, email).pendingAccount(email, 'reserve', undefined, {
      invitedBy: normalizedEmail(operation.email), teamId: team.teamId, companyId: team.companyId,
    });
  }
  if (response.headers.get('x-invitation-changed') === '1' && env.USER_NOTIFICATION_EVENTS &&
      env.USER_REGISTRY && env.EMAIL_TO_USER_ID) {
    try {
      const email = ['accept', 'decline', 'leave'].includes(operation.action) ? operation.email : operation.value;
      const user = email && await new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID)
        .getUserByEmail(normalizedEmail(email));
      if (user) {
        const notice = await notificationEventStub(env, user.id)!.fetch('https://user.internal/invitations-changed',
          { method: 'POST', signal: AbortSignal.timeout(3000) as unknown as WorkerAbortSignal });
        if (!notice.ok) throw Error('Invitation stream unavailable');
      }
    } catch {
      // Membership is already committed. The next connection reconciles missed changes.
      console.warn('[TeamAccess] Invitation change notice unavailable');
    }
  }
  return data?.directory ? data.result : body;
}


