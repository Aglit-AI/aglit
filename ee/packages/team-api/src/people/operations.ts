// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// People actions of a team policy: invitations, acceptance, roles, membership, invite links and squads.
import { DEFAULT_INVITE_ROLE, isRestrictedTeamRole, isTeamInviteLinkRole, isTeamRole, isTeamRoleReduction } from '@aglit-ai/types';
import type { TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog-shared';
import {
  assertTeamScope, defaultTeamInviteLinkPolicy, hasAcceptedTeamAccess, invitationView, isIndividualEmail as singleEmail,
  normalizedEmail, readyConversation, TeamPolicyError, type TeamOperation, type TeamPolicy,
} from '../../../../../packages/public-api/src/worker/team-access-state';

function normalizeInviteLinkPatterns(values: unknown): string[] {
  if (!Array.isArray(values) || values.length > 250)
    throw new TeamPolicyError('Enter up to 250 email addresses or domains.', 400);
  const patterns = values.map(value => {
    if (typeof value !== 'string' || value.length > 254)
      throw new TeamPolicyError('Enter valid email addresses or domains.', 400);
    const pattern = normalizedEmail(value).replace(/^\*@/, '@');
    const at = pattern.lastIndexOf('@');
    const domain = pattern.slice(at + 1);
    if (at < 0 || !singleEmail(at === 0 ? 'user' + pattern : pattern) || !domain.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
    ))
      throw new TeamPolicyError('Enter exact email addresses or domains such as @example.com.', 400);
    return pattern;
  });
  return [...new Set(patterns)].sort();
}

export function applyPeopleOperation(
  policy: TeamPolicy,
  team: TeamDefinition,
  op: TeamOperation,
  now = Date.now()
): unknown {
  assertTeamScope(policy, team);
  const email = normalizedEmail(op.email);
  if (!singleEmail(email)) throw new TeamPolicyError('Authenticated email required');
  let member = policy.members.find(entry => entry.email === email);
  const accepted = hasAcceptedTeamAccess(member);
  // Links saved before role selection always granted Operator.
  const inviteLink = { ...defaultTeamInviteLinkPolicy, ...policy.inviteLink };
  if (!isTeamInviteLinkRole(inviteLink.role)) throw new TeamPolicyError('Invalid saved invite-link role');
  const invitation = () => invitationView(policy, team, op, member, inviteLink);
  if (op.action === 'device_invite_link') return inviteLink;
  const explicitInvitation = member && member.status !== 'revoked' && !Object.hasOwn(member, 'legacyAccess');
  if (op.action === 'preview_invitation' || op.action === 'accept') {
    const eligible = (op.action === 'preview_invitation' || op.allowInviteLink === true) && !member && inviteLink.enabled &&
      (inviteLink.patterns.includes(email) || inviteLink.patterns.includes(email.slice(email.lastIndexOf('@')))) &&
      !policy.invitationRequests?.some(request => request.email === email && request.status === 'rejected');
    if (!explicitInvitation && !eligible) throw new TeamPolicyError('Invitation unavailable for this account');
    if (op.action === 'preview_invitation') return invitation();
    if (!accepted && op.expectedRevision !== undefined && op.expectedRevision !== (policy.accessRevision ?? 0))
      throw new TeamPolicyError('The invitation changed. Review the current role before accepting.', 409);
    if (!member) {
      if (policy.members.length >= 250) throw new TeamPolicyError('Team member limit reached', 409);
      member = { email, role: inviteLink.role, status: 'pending', joinedViaInviteLink: true };
      policy.members.push(member);
    }
    if (member.conversation?.state === 'ready') readyConversation(member, team);
    if (!accepted) {
      member.status = 'accepted';
      member.acceptedAt = new Date(now).toISOString();
    }
    return { ...invitation(), status: 'accepted', canDecline: false };
  }
  if (op.action === 'decline' && op.expectedRevision === undefined) {
    if (!member || !member.invitationId || Object.hasOwn(member, 'legacyAccess'))
      throw new TeamPolicyError('Explicit invitation required');
    if (accepted) throw new TeamPolicyError('Accepted membership cannot be rejected', 409);
    member.status = 'revoked';
    member.revokedAt = new Date(now).toISOString();
    return { rejected: true };
  }
  if (op.action === 'leave' || op.action === 'decline') {
    if (!member || Object.hasOwn(member, 'legacyAccess'))
      throw new TeamPolicyError('Team membership required');
    if (member.role === 'team_admin' && accepted) throw new TeamPolicyError('Team administrators cannot leave their team');
    if (member.status === 'revoked') return policy;
    if (op.expectedRevision !== (policy.accessRevision ?? 0))
      throw new TeamPolicyError('Membership changed. Refresh and try again.', 409);
    if (member.status !== (op.action === 'leave' ? 'accepted' : 'pending'))
      throw new TeamPolicyError('Membership status changed', 409);
    member.status = 'revoked';
    member.revokedAt = new Date(now).toISOString();
    delete member.conversation;
    return policy;
  }
  const administrator = hasAcceptedTeamAccess(member) && member?.role === 'team_admin';
  if (member && Object.hasOwn(member, 'legacyAccess'))
    throw new TeamPolicyError('Prior device access does not grant team management');
  if (!accepted || !member) throw new TeamPolicyError('Accepted team membership required');
  if (op.action === 'update_invite_link') {
    if (!administrator) throw new TeamPolicyError('Accepted team administrator required');
    const update = op.inviteLink;
    if (!update || typeof update.enabled !== 'boolean' || !Number.isSafeInteger(update.expectedRevision) ||
        update.expectedRevision < 0)
      throw new TeamPolicyError('Invalid invite-link policy', 400);
    const role = update.role === undefined ? inviteLink.role : update.role;
    if (!isTeamInviteLinkRole(role)) throw new TeamPolicyError('Invalid invite-link role', 400);
    const patterns = normalizeInviteLinkPatterns(update.patterns);
    if (update.enabled && !patterns.length)
      throw new TeamPolicyError('Add at least one email address or domain to enable the invite link.', 400);
    if (inviteLink.role === role && inviteLink.enabled === update.enabled && JSON.stringify(inviteLink.patterns) === JSON.stringify(patterns))
      return inviteLink;
    if (inviteLink.revision !== update.expectedRevision)
      throw new TeamPolicyError('Invite link settings changed. Reopen Teams and try again.', 409);
    return policy.inviteLink = { enabled: update.enabled, patterns, role, revision: inviteLink.revision + 1 };
  }
  if (op.action === 'list_squads' || op.action === 'save_squad' || op.action === 'delete_squad') {
    const eligibleMembers = policy.members.filter(hasAcceptedTeamAccess).map(entry => entry.email);
    const eligible = new Set(eligibleMembers);
    const squads = (policy.squads ?? []).map(squad => ({
      ...squad,
      memberEmails: squad.memberEmails.filter(recipient => eligible.has(recipient)),
    }));
    if (op.action === 'list_squads') {
      return {
        squads: administrator || !team.isDemo ? squads : squads.filter(squad => squad.memberEmails.includes(email))
          .map(squad => ({ ...squad, memberEmails: [email] })),
        eligibleMembers: administrator ? eligibleMembers : [],
        canManage: administrator,
        revision: policy.accessRevision ?? 0,
      };
    }
    if (!administrator) throw new TeamPolicyError('Accepted team administrator required');
    if (op.expectedRevision !== (policy.accessRevision ?? 0))
      throw new TeamPolicyError('Team membership changed. Refresh and try again.', 409);
    const index = squads.findIndex(squad => squad.id === op.squadId);
    if (op.squadId !== undefined && index < 0) throw new TeamPolicyError('Squad no longer exists', 409);
    if (op.action === 'delete_squad') {
      if (index < 0) throw new TeamPolicyError('Squad ID required', 400);
      squads.splice(index, 1);
    } else {
      const name = typeof op.name === 'string' ? op.name.trim() : '';
      if (!name || name.length > 80 || !Array.isArray(op.memberEmails) || op.memberEmails.length > 100 ||
          op.memberEmails.some(recipient => typeof recipient !== 'string'))
        throw new TeamPolicyError('Enter a squad name and select up to 100 team members', 400);
      const memberEmails = [...new Set(op.memberEmails.map(normalizedEmail))].sort();
      if (memberEmails.some(recipient => !eligible.has(recipient)))
        throw new TeamPolicyError('Squads can only include accepted members of this team', 409);
      if (index < 0 && squads.length >= 50) throw new TeamPolicyError('Squad limit reached', 409);
      const squad = { id: op.squadId ?? crypto.randomUUID(), name, memberEmails };
      if (index < 0) squads.push(squad);
      else squads[index] = squad;
    }
    policy.squads = squads;
    return { updated: true };
  }
  // Revision-bound portal writes must never fall through to member invitation requests.
  if (op.expectedRevision !== undefined && !administrator)
    throw new TeamPolicyError('Accepted team administrator required');
  const value = normalizedEmail(op.value ?? '');
  // A team that turned on its allowed emails and domains admits only those
  // people, whether they join through the link or are invited directly.
  if (op.action === 'invite' && inviteLink.enabled && inviteLink.patterns.length > 0 &&
      singleEmail(value) && !inviteLink.patterns.includes(value) &&
      !inviteLink.patterns.includes(value.slice(value.lastIndexOf('@'))))
    throw new TeamPolicyError(
      `${value} isn’t on this team’s allowed emails and domains. Add it in Teams → Security first.`
    );
  if (op.action === 'invite' && !administrator) {
    if (op.role !== undefined || isRestrictedTeamRole(member.role)) throw new TeamPolicyError('Invitation permission required');
    if (!singleEmail(value)) throw new TeamPolicyError('A single email address is required', 400);
    const reason = typeof op.reason === 'string' ? op.reason.trim() : '';
    if (!reason || reason.length > 2000)
      throw new TeamPolicyError(
        'A reason for adding this person is required (up to 2000 characters)',
        400
      );
    const requests = (policy.invitationRequests ??= []);
    const targetMember = policy.members.find(entry => entry.email === value);
    // Repeat submissions adopt the same request; they never create membership or delivery state.
    const existing = requests.find(
      request =>
        request.email === value &&
        request.requestedBy === email &&
        (request.status === 'pending' ||
          (request.status === 'approved' && targetMember && targetMember.status !== 'revoked'))
    );
    if (!existing) {
      if (requests.filter(request => request.status === 'pending').length >= 250)
        throw new TeamPolicyError('Invitation request limit reached', 409);
      requests.push({
        id: crypto.randomUUID(),
        email: value,
        requestedBy: email,
        requesterName: op.name || email,
        reason,
        status: 'pending',
        requestedAt: new Date(now).toISOString(),
      });
    }
    return policy;
  }
  if (!administrator) throw new TeamPolicyError('Accepted team administrator required');
  if (op.action === 'approve_invite' || op.action === 'reject_invite') {
    const request = policy.invitationRequests?.find(entry => entry.id === op.requestId);
    if (!request || request.email !== value)
      throw new TeamPolicyError('Invitation request not found', 409);
    const decision = op.action === 'approve_invite' ? 'approved' : 'rejected';
    if (request.status === decision) return policy;
    if (request.status !== 'pending')
      throw new TeamPolicyError('Invitation request was already reviewed', 409);
    if (decision === 'approved') {
      applyPeopleOperation(
        policy,
        team,
        {
          action: 'invite',
          email,
          value,
          name: request.requesterName,
          role: op.role,
        },
        now
      );
      const target = policy.members.find(entry => entry.email === value)!;
      target.invitedBy = request.requestedBy;
      target.inviterName = request.requesterName;
    }
    request.status = decision;
    request.reviewedBy = email;
    request.reviewedAt = new Date(now).toISOString();
    return policy;
  }
  if (op.expectedRevision !== undefined && (!Number.isSafeInteger(op.expectedRevision) ||
      op.expectedRevision !== (policy.accessRevision ?? 0)))
    throw new TeamPolicyError('Access changed. Refresh and review the latest policy.', 409);
  if (!singleEmail(value)) throw new TeamPolicyError('A single email address is required', 400);
  let target = policy.members.find(entry => entry.email === value);
  if (op.action === 'set_role') {
    if (op.expectedRevision === undefined || !isTeamRole(op.role))
      throw new TeamPolicyError('Current revision and valid role required', 400);
    if (!target || target.status === 'revoked' || Object.hasOwn(target, 'legacyAccess'))
      throw new TeamPolicyError('Team member or pending invitation required', 409);
    if (op.role !== 'team_admin' && (team.initialAdmins.includes(value) ||
        (target.role === 'team_admin' && target.status === 'accepted' &&
         !policy.members.some(entry => entry.email !== value && entry.role === 'team_admin' && hasAcceptedTeamAccess(entry)))))
      throw new TeamPolicyError('The team owner and at least one accepted administrator must remain administrators', 409);
    // Retire the old grant in the same transaction as the role change. The signed
    // device feed already carries cutoffs for members who are still accepted.
    if (target.status === 'accepted' && isTeamRoleReduction(target.role, op.role)) {
      target.revokedAt = new Date(now).toISOString();
    }
    target.role = op.role;
    return policy;
  }
  if (op.action === 'invite') {
    const role = op.role === undefined ? DEFAULT_INVITE_ROLE : op.role;
    if (!isTeamRole(role)) throw new TeamPolicyError('Invalid invitation role', 400);
    if (target && target.status !== 'revoked' && op.role !== undefined && target.role !== role)
      throw new TeamPolicyError('This person already has a role. Change it in Members.', 409);
    if (!target) {
      if (policy.members.length >= 250) throw new TeamPolicyError('Team member limit reached', 409);
      target = {
        email: value,
        role,
        status: 'pending',
        invitationId: crypto.randomUUID(),
        invitedAt: new Date(now).toISOString(),
        invitedBy: email,
        inviterName: op.name || email,
        delivery: 'not_sent',
      };
      policy.members.push(target);
    } else if (target.status === 'revoked') {
      delete target.legacyAccess;
      Object.assign(target, {
        role,
        status: 'pending',
        invitedAt: new Date(now).toISOString(),
        invitedBy: email,
        inviterName: op.name || email,
        delivery: 'not_sent',
        deliveryError: undefined,
        invitationId: crypto.randomUUID(),
        conversation: undefined,
        acceptedAt: undefined,
        // Keep the previous removal cutoff when this address is invited again.
        deliveryAttempt: undefined,
        deliveryStartedAt: undefined,
      });
    }
    // Older pending records must be claimable by the sender on their next invite action.
    else if (target.status === 'pending') {
      if (!target.invitationId) target.invitationId = crypto.randomUUID();
      if (!target.delivery) target.delivery = 'not_sent';
    }
    return policy;
  }
  if (op.action === 'revoke') {
    if (team.initialAdmins.includes(value)) throw new TeamPolicyError('The team owner must remain an administrator', 409);
    if (value === email) throw new TeamPolicyError('Team administrators cannot leave their team');
    if (
      target?.role === 'team_admin' &&
      target.status === 'accepted' &&
      policy.members.filter(m => m.role === 'team_admin' && m.status === 'accepted').length <= 1
    )
      throw new TeamPolicyError('Cannot revoke the last team administrator', 409);
    if (target) {
      if (target.status !== 'revoked') target.revokedAt = new Date(now).toISOString();
      target.status = 'revoked';
      target.conversation = undefined;
      delete target.legacyAccess;
    } else {
      if (policy.members.length >= 250) throw new TeamPolicyError('Team member limit reached', 409);
      policy.members.push({ email: value, role: 'operator', status: 'revoked', revokedAt: new Date(now).toISOString() });
    }
    return policy;
  }
  if (!target) throw new TeamPolicyError('Invitation not found', 400);
  if (op.action === 'resend_invitation') {
    if (target.status !== 'pending')
      throw new TeamPolicyError('Only a pending invitation can be resent', 409);
    if (target.delivery === 'sending' && now - (target.deliveryStartedAt ?? now) < 60_000)
      throw new TeamPolicyError('This invitation is still sending. Refresh before trying again.', 409);
    // An explicit resend keeps the acceptance link and membership unchanged.
    // The subsequent atomic delivery claim prevents concurrent Gmail sends.
    target.invitationId ??= crypto.randomUUID();
    target.delivery = 'not_sent';
    target.deliveryError = undefined;
    return policy;
  }
  if (op.action === 'retry_invitation') {
    if (target.status !== 'pending' || target.delivery !== 'failed')
      throw new TeamPolicyError(
        'Only a known failed invitation can be retried; inspect uncertain delivery first',
        409
      );
    target.delivery = 'not_sent';
    target.deliveryError = undefined;
    return policy;
  }
  if (op.action === 'claim_delivery') {
    if (target.delivery === 'sending' && now - (target.deliveryStartedAt ?? now) > 60_000) {
      target.delivery = 'uncertain';
      target.deliveryError = 'Delivery was interrupted. Inspect Sent before retrying.';
    }
    if (target.status !== 'pending' || target.delivery !== 'not_sent' || !op.attempt)
      return { claimed: false };
    target.delivery = 'sending';
    target.deliveryAttempt = op.attempt;
    target.deliveryStartedAt = now;
    return { claimed: true, member: target };
  }
  if (op.action === 'finish_delivery') {
    if (
      !op.attempt ||
      target.deliveryAttempt !== op.attempt ||
      target.delivery !== 'sending' ||
      !op.delivery
    )
      throw new TeamPolicyError('Mismatched delivery attempt', 409);
    target.delivery = op.delivery;
    target.deliveryError = op.error?.slice(0, 500);
    return policy;
  }
  throw new TeamPolicyError('Unknown action', 400);
}
