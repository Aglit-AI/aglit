import { pendingAccountStore, UserInformationService } from '../core/services/user-information-service';
import { notificationEventStub, type NotificationEventEnv } from './notification-event-state';
import { createHash, type KeyObject } from 'node:crypto';
import type { DurableObjectNamespace, DurableObjectState, DurableObjectTransaction, KVNamespace } from '@cloudflare/workers-types';
import { uniqueNamesGenerator } from 'unique-names-generator';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from './computer-identity';
import { verifySquadCreationProof, type SignedSquadCreationScope } from './remote-access/squad-creation-proof';
import type { TeamDefinition } from './team-access-catalog';
import { teamEnrollmentOwner } from './team-access-catalog-shared';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { accountTeamDirectory, teamDefinition } from './team-access-catalog';
import { applyTeamOwnershipOperation, requireNoOwnershipCommit, syncTeamOwner, type TeamOwnershipInput } from './team-ownership-policy';
import { checkPersonLimit, isTeamEdition, teamSummary, TEAM_EDITION_RECORD_KEY, type TeamEditionRecord } from './edition';
import {
  GENERATED_EMPLOYEE_NAMES,
  OPENAI_CODEX_REALTIME_VOICES,
  type OpenAiCodexRealtimeVoice,
  isTeamRole,
  isTeamRoleReduction,
  isRestrictedTeamRole,
  DEFAULT_INVITE_ROLE,
  isTeamInviteLinkRole,
  type TeamRole,
} from '@aglit-ai/types';

export type TeamAccessEnv = NotificationEventEnv & {
  TEAM_ACCESS_STATE?: DurableObjectNamespace; USER_REGISTRY?: KVNamespace; EMAIL_TO_USER_ID?: KVNamespace;
};
export type TeamAccountPoolReference = { deviceId: string; connectionId: string };
export type TeamAccountPoolOperation = { email: string } & (
  | { action: 'read' }
  | { action: 'replace'; expectedRevision: number; accounts: TeamAccountPoolReference[] }
  | { action: 'import'; expectedRevision: number; accounts: TeamAccountPoolReference[]; deviceId: string; sourceRevision: number }
);
type TeamAccountPoolSettings = { revision: number; accounts: TeamAccountPoolReference[] };
export const MAX_TEAM_POOL_ACCOUNTS = 128;
const teamPoolAccountKey = (account: TeamAccountPoolReference) => JSON.stringify([account.deviceId, account.connectionId]);
export async function requestTeamAccountPool(env: TeamAccessEnv, team: TeamDefinition, operation: TeamAccountPoolOperation) {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace) throw Error('Team account pool storage unavailable');
  const stub = namespace.get(namespace.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)) as unknown as Pick<TeamAccessDurableObject, 'accountPool'>;
  const result = await stub.accountPool(team, operation);
  if (!result.ok) throw new TeamPolicyError(result.message, result.status);
  return result.value;
}

export type TeamTaskIdSettings = { prefix: string; nextNumber: number; revision: number };

const LEGACY_TEAM_TASK_PREFIX = 'TASK';

function generateTeamTaskPrefix(): string {
  const names = [...GENERATED_EMPLOYEE_NAMES.masculine, ...GENERATED_EMPLOYEE_NAMES.feminine];
  let prefix: string;
  do {
    prefix = uniqueNamesGenerator({ dictionaries: [names, names, names, names], separator: '-', length: 4 })
      .split('-')
      .map(name => name.charAt(0).toUpperCase())
      .join('');
  } while (prefix === LEGACY_TEAM_TASK_PREFIX);
  return prefix;
}

export type TeamTaskIdOperation = { email: string } & (
  | { action: 'read' }
  | { action: 'write'; prefix: string; expectedRevision: number }
  | { action: 'reserve'; taskId: string }
);
export async function requestTeamTaskIds(env: TeamAccessEnv, team: TeamDefinition, operation: TeamTaskIdOperation) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Team task storage unavailable');
  const stub = env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)) as unknown as Pick<TeamAccessDurableObject, 'taskIds'>;
  const result = await stub.taskIds(team, operation);
  if (!result.ok) throw new TeamPolicyError(result.message, result.status);
  return result.value;
}
/** Internal trusted-worker contract; not a public team access action. */
export type TeamRealtimeVoicePreferenceOperation =
  | { action: 'read'; email: string }
  | { action: 'write'; email: string; realtimeVoice: OpenAiCodexRealtimeVoice | null };
export type TeamRealtimeVoicePreference = {
  realtimeVoice: OpenAiCodexRealtimeVoice | null;
  updatedBy?: string;
  updatedAt?: string;
};
export type InvitationConversationScope = {
  companyId: string;
  teamId: string;
  recipientEmail: string;
  deviceId: string;
  employeeId: string;
};
export type InvitationConversation = InvitationConversationScope & {
  invitationId: string;
  attempt: string;
  sessionId: string;
  /** Durable dispatch ownership; never expires or clears on an uncertain runtime result. */
  dispatchClaimId?: string;
} & ({ state: 'reserved' } | { state: 'ready'; taskId: string; ticketId: string });
/** Internal state inputs only. These are deliberately absent from TeamOperation/public actions. */
export type InvitationConversationOperation = {
  email: string;
  invitationId: string;
  attempt: string;
  scope: InvitationConversationScope;
} & (
  | { action: 'reserve' }
  | { action: 'claim_dispatch'; sessionId: string; claimId: string }
  | { action: 'release_undispatched'; sessionId: string; claimId: string }
  | { action: 'complete'; sessionId: string; taskId: string; ticketId: string }
);
export type InvitationConversationResult = InvitationConversation & { dispatchClaimed?: boolean };
export type TeamMember = {
  email: string;
  role: TeamRole;
  status: 'pending' | 'accepted' | 'revoked';
  /** Cutoff for previous device grants after removal or a role reduction. Status controls membership. */
  revokedAt?: string;
  joinedViaInviteLink?: true;
  invitedAt?: string;
  invitedBy?: string;
  inviterName?: string;
  acceptedAt?: string;
  /** Previously verified exact-device access; retired list entries cannot create new grants. */
  legacyAccess?: unknown;
  invitationId?: string;
  conversation?: InvitationConversation;
  delivery?: 'not_sent' | 'sending' | 'sent' | 'failed' | 'uncertain';
  deliveryError?: string;
  deliveryAttempt?: string;
  deliveryStartedAt?: number;
};
export type TeamSquad = { id: string; name: string; memberEmails: string[] };
export type TeamInviteLinkPolicy = components['schemas']['TeamInviteLinkPolicy'];
type TeamInviteLinkUpdate = Omit<TeamInviteLinkPolicy, 'revision' | 'role'> & {
  expectedRevision: number;
  role?: TeamInviteLinkPolicy['role'];
};
type InviteLinkRequest = { requestId: string; by: string; update: TeamInviteLinkUpdate; expiresAt: number };
const inviteLinkRequestKey = 'invite-link-request:v1';
const autopilotRequestKey = 'autopilot-request:v1';
type AutopilotRequest = {
  requestId: string; by: string; expectedRevision: number; enabled: boolean; expiresAt: number;
};
export const defaultTeamInviteLinkPolicy: TeamInviteLinkPolicy = { enabled: false, patterns: [], revision: 0, role: DEFAULT_INVITE_ROLE };
const directoryActions = new Set(['invite', 'approve_invite', 'accept', 'revoke', 'leave', 'decline']);
type DirectoryProjection = { emails: string[]; revision: number };

export type TeamPolicy = {
  retiredBy?: string;
  companyId?: string;
  teamId: string;
  teamName: string;
  managerName: string;
  managerEmail: string;
  members: TeamMember[];
  squads?: TeamSquad[];
  invitationRequests?: TeamInvitationRequest[];
  accessRevision?: number;
  autopilotEnabled?: boolean;
  roleVersion?: 1;
  ownershipVersion?: number;
  inviteLink?: TeamInviteLinkPolicy;
  /** Retired persisted fields, removed on the next policy operation. */
  accessMigration?: { completedAt: string; completedBy: string };
  patterns?: { id: string; pattern: string; grandfathered: boolean; deviceIds: string[] }[];
};
/** Team view projection; write authority always comes from current accepted membership. */
export type TeamPolicyView = TeamPolicy & { canManage: boolean; inviteLinkEnabled: boolean; inviteLinkRole: TeamInviteLinkPolicy['role'] };
export type TeamInvitationRequest = {
  id: string;
  email: string;
  requestedBy: string;
  requesterName: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
};
export type TeamOperation = {
  action:
    | 'view'
    | 'list_squads'
    | 'save_squad'
    | 'delete_squad'
    | 'authorize'
    | 'authorize_devices'
    | 'authorize_notification'
    | 'removed_members'
    | 'request_autopilot'
    | 'apply_autopilot'
    | 'update_autopilot'
    | 'read_autopilot'
    | 'device_invite_link'
    | 'mine'
    | 'preview_invitation'
    | 'accept'
    | 'update_invite_link'
    | 'request_invite_link'
    | 'apply_invite_link'
    | 'retire'
    | 'ownership_transfer'
    | 'leave'
    | 'decline'
    | 'invite'
    | 'approve_invite'
    | 'reject_invite'
    | 'revoke'
    | 'set_role'
    | 'retry_invitation'
    | 'resend_invitation'
    | 'claim_delivery'
    | 'finish_delivery';
  email: string;
  name?: string;
  value?: string;
  reason?: string;
  requestId?: string;
  inviteLink?: TeamInviteLinkUpdate;
  autopilotEnabled?: boolean;
  ownership?: TeamOwnershipInput;
  allowInviteLink?: boolean;
  actorUserId?: string;
  deviceId?: string;
  deviceIds?: string[];
  expectedRevision?: number;
  role?: TeamRole;
  squadId?: string;
  memberEmails?: string[];
  attempt?: string;
  delivery?: 'sent' | 'failed' | 'uncertain';
  error?: string;
};
export class TeamPolicyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 = 403
  ) {
    super(message);
  }
}
const singleEmail = (email: string) =>
  !email.includes('*') && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(
    email
  ) && email.length <= 254;
export const isIndividualEmail = singleEmail;
const normalizedEmail = (email: string) => email.trim().toLowerCase();
function migrateTeamRoles(policy: TeamPolicy, team: TeamDefinition): boolean {
  if (policy.roleVersion === 1) return false;
  policy.roleVersion = 1;
  let changed = false;
  for (const member of policy.members) {
    if ((member.role as TeamRole | 'member') !== 'member') continue;
    // Preserve explicit administrators. A legacy membership alone never confers admin rights.
    member.role = hasAcceptedTeamAccess(member) && team.initialAdmins.includes(member.email)
      ? 'team_admin' : DEFAULT_INVITE_ROLE;
    changed = true;
  }
  return changed;
}

export const hasAcceptedTeamAccess = (member: TeamMember | undefined): boolean =>
  member?.status === 'accepted' && !Object.hasOwn(member, 'legacyAccess');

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

export function resolveSquadParticipantEmails(
  policy: TeamPolicy,
  resource: { teamId: string; companyId?: string; ownerEmail: string } | undefined,
  includeStarter = false,
): string[] {
  if (!resource?.teamId || policy.retiredBy || resource.teamId !== policy.teamId ||
      resource.companyId !== policy.companyId) return [];

  const ownerEmail = normalizedEmail(resource.ownerEmail);
  const accepted = new Set(policy.members.filter(hasAcceptedTeamAccess).map(member => member.email));
  if (!singleEmail(ownerEmail) || !accepted.has(ownerEmail)) return [];

  // Only delivery authorization needs the verified starter. The participant
  // endpoint continues to return squadmates only.
  const participants = new Set<string>();
  if (includeStarter) participants.add(ownerEmail);
  for (const squad of policy.squads ?? []) {
    if (!squad.memberEmails.includes(ownerEmail)) continue;
    for (const email of squad.memberEmails) {
      if (email !== ownerEmail && accepted.has(email)) participants.add(email);
    }
  }
  return [...participants].sort();
}

export async function readCurrentSquadParticipantEmails(
  env: ComputerIdentityEnv,
  target: Readonly<{ deviceId: string; sessionId: string; verifiedSignerFingerprint: string; includeStarter?: boolean }>,
  scope: SignedSquadCreationScope | undefined,
  trustedWorkerKey: KeyObject,
): Promise<string[]> {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace || !target.verifiedSignerFingerprint || !scope?.teamId || !scope.companyId || !scope.sessionId || !scope.deviceId ||
      scope.sessionId !== target.sessionId || scope.deviceId !== target.deviceId ||
      !verifySquadCreationProof(scope, trustedWorkerKey)) return [];
  const team = await teamDefinition(env, scope.teamId);
  if (!team || team.companyId !== scope.companyId ||
      team.teamId !== scope.teamId || !team.deviceIds.includes(target.deviceId)) return [];
  const signer = await enrolledComputerIdentity(env, target.deviceId, { requireEnabled: true });
  if (!signer || signer.ownerUserId !== teamEnrollmentOwner(team, target.deviceId) ||
      signer.publicKeyFingerprint !== target.verifiedSignerFingerprint) return [];
  const stub = namespace.get(namespace.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)) as unknown as
    Pick<TeamAccessDurableObject, 'existingPolicy'>;
  const policy = await stub.existingPolicy() as TeamPolicy | undefined;
  return policy ? resolveSquadParticipantEmails(policy, scope, target.includeStarter) : [];
}

/** Remove all old per-agent grants. Historical records remain in the access audit. */
function retireLegacyEmailRules(policy: TeamPolicy): boolean {
  let changed = false;
  if (Object.hasOwn(policy, 'patterns')) { delete policy.patterns; changed = true; }
  if (Object.hasOwn(policy, 'accessMigration')) { delete policy.accessMigration; changed = true; }
  for (const member of policy.members) {
    if (!Object.hasOwn(member, 'legacyAccess')) continue;
    // An explicit pending team invitation survives retirement; it still grants no access.
    member.status = member.invitationId ? 'pending' : 'revoked';
    if (!member.invitationId) member.conversation = undefined;
    delete member.legacyAccess;
    changed = true;
  }
  return changed;
}
export function initialTeamPolicy(team: TeamDefinition): TeamPolicy {
  if (!team.initialAdmins.length) throw new Error('No trusted team administrator');
  return {
    companyId: team.companyId,
    teamId: team.teamId,
    teamName: team.teamName,
    managerName: team.managerName,
    managerEmail: team.managerEmail,
    members: team.initialAdmins.map(email => ({ email, role: 'team_admin', status: 'accepted' })),
    accessRevision: 0,
    roleVersion: 1,
    ...(team.ownership ? { ownershipVersion: team.ownership.version } : {}),
  };
}
export function applyTeamOperation(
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
  const invitation = () => ({
    role: member?.role ?? inviteLink.role,
    ...((op.action === 'preview_invitation' || op.action === 'accept') ? {
      administratorEmail: policy.members.find(entry => entry.email === member?.invitedBy &&
        hasAcceptedTeamAccess(entry) && entry.role === 'team_admin')?.email ??
        policy.members.find(entry => entry.email === team.ownership?.ownerEmail &&
          hasAcceptedTeamAccess(entry) && entry.role === 'team_admin')?.email ??
        policy.members.find(entry => hasAcceptedTeamAccess(entry) && entry.role === 'team_admin')?.email,
    } : {}),
    teamId: team.teamId,
    teamName: team.teamName,
    managerName: team.managerName,
    managerEmail: team.managerEmail,
    ...(member?.invitedBy ? { invitedBy: member.invitedBy } : {}),
    invitedAt: member?.invitedAt ?? (member?.deliveryStartedAt ? new Date(member.deliveryStartedAt).toISOString() : member?.acceptedAt),
    revision: policy.accessRevision ?? 0,
    canDecline: member?.status === 'pending',
    status:
      accepted
        ? 'accepted'
        : member?.status === 'pending'
          ? 'pending'
          : 'eligible',
    ...(member?.status === 'accepted' && member.conversation?.state === 'ready'
      ? { conversation: readyConversation(member, team) }
      : {}),
  });
  if (op.action === 'authorize_notification') {
    return { authorized: Boolean(op.deviceId && team.deviceIds.includes(op.deviceId) && hasAcceptedTeamAccess(member)),
      ...(hasAcceptedTeamAccess(member) && member?.acceptedAt ? { acceptedAt: member.acceptedAt } : {}) };
  }
  if (op.action === 'removed_members') {
    // Device-signed read for the device owner's own team; it only ever narrows access.
    return { removedMembers: policy.members.filter(entry => entry.status === 'revoked' || entry.revokedAt !== undefined)
      .slice(0, 250).map(entry => ({ email: entry.email, revokedAt: entry.revokedAt ?? null })) };
  }
  if (op.action === 'device_invite_link') return inviteLink;
  if (op.action === 'authorize_devices') {
    if (Object.keys(op).some(key => !['action', 'email', 'deviceIds'].includes(key)) ||
        !Array.isArray(op.deviceIds) || op.deviceIds.length > 50 ||
        op.deviceIds.some(id => typeof id !== 'string' || !team.deviceIds.includes(id)) ||
        new Set(op.deviceIds).size !== op.deviceIds.length)
      throw new TeamPolicyError('Invalid device authorization batch', 400);
    return accepted && member && isTeamRole(member.role)
      ? { authorizedDeviceIds: op.deviceIds, role: member.role }
      : { authorizedDeviceIds: [] };
  }
  if (op.action === 'authorize') {
    if (!op.deviceId || !team.deviceIds.includes(op.deviceId)) return { authorized: false };
    // Only explicit accepted membership grants access; retired email rules are ignored.
    return {
      authorized: hasAcceptedTeamAccess(member),
    };
  }
  const explicitInvitation = member && member.status !== 'revoked' && !Object.hasOwn(member, 'legacyAccess');
  if (op.action === 'mine') return explicitInvitation ? invitation() : null;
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
  if (op.action === 'read_autopilot' || op.action === 'update_autopilot') {
    if (op.action === 'update_autopilot') {
      if (!administrator) throw new TeamPolicyError('Accepted team administrator required');
      if (typeof op.autopilotEnabled !== 'boolean' || !Number.isSafeInteger(op.expectedRevision))
        throw new TeamPolicyError('A choice and current revision are required.', 400);
      if (op.expectedRevision !== (policy.accessRevision ?? 0))
        throw new TeamPolicyError('Team settings changed. Refresh Teams and try again.', 409);
      policy.autopilotEnabled = op.autopilotEnabled;
    }
    return { enabled: policy.autopilotEnabled === true };
  }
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
  if (op.action === 'view') {
    const activePolicy = { ...policy };
    delete activePolicy.patterns;
    delete activePolicy.accessMigration;
    delete activePolicy.roleVersion;
    delete activePolicy.squads;
    if (administrator) activePolicy.inviteLink = inviteLink;
    else delete activePolicy.inviteLink;
    return {
      ...activePolicy,
      canManage: administrator,
      inviteLinkEnabled: inviteLink.enabled,
      inviteLinkRole: inviteLink.role,
      canApprove: administrator,
      canViewMembers: administrator || !team.isDemo,
      members: administrator
        ? policy.members.map(entry => {
            const publicEntry = { ...entry };
            delete publicEntry.legacyAccess;
            return publicEntry;
          })
        : team.isDemo
          ? []
          : policy.members.map(({ email, role, status }) => ({ email, role, status })),
      invitationRequests: (policy.invitationRequests ?? []).filter(
        request => administrator || request.requestedBy === email
      ),
    };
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
      applyTeamOperation(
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
function assertTeamScope(policy: TeamPolicy, team: TeamDefinition) {
  if (policy.retiredBy) throw new TeamPolicyError('Team has been deleted');
  if (policy.teamId !== team.teamId || (policy.companyId && policy.companyId !== team.companyId))
    throw new TeamPolicyError('Mismatched team scope');
}
const validIdentity = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 254 && value.trim() === value;
function canonicalConversation(value: InvitationConversation): InvitationConversation {
  const scope = {
    companyId: value.companyId,
    teamId: value.teamId,
    recipientEmail: value.recipientEmail,
    deviceId: value.deviceId,
    employeeId: value.employeeId,
    invitationId: value.invitationId,
    attempt: value.attempt,
    sessionId: value.sessionId,
    ...(value.dispatchClaimId ? { dispatchClaimId: value.dispatchClaimId } : {}),
  };
  return value.state === 'ready'
    ? { ...scope, state: 'ready', taskId: value.taskId, ticketId: value.ticketId }
    : { ...scope, state: 'reserved' };
}
function readyConversation(member: TeamMember, team: TeamDefinition) {
  const conversation = member.conversation!;
  if (
    conversation.state !== 'ready' ||
    conversation.invitationId !== member.invitationId ||
    conversation.recipientEmail !== member.email ||
    conversation.teamId !== team.teamId ||
    conversation.companyId !== team.companyId ||
    !team.deviceIds.includes(conversation.deviceId) ||
    !validIdentity(conversation.sessionId) ||
    !validIdentity(conversation.employeeId) ||
    !validIdentity(conversation.taskId) ||
    !validIdentity(conversation.ticketId)
  )
    throw new TeamPolicyError('Mismatched canonical conversation');
  // Attempt identifiers are private coordination metadata, not recipient-facing access material.
  const { attempt: _attempt, dispatchClaimId: _claim, ...descriptor } = canonicalConversation(conversation);
  return structuredClone(descriptor);
}
/** Caller must supply authenticated server context; IDs in this input never establish authority. */
export function applyInvitationConversationOperation(
  policy: TeamPolicy,
  team: TeamDefinition,
  op: InvitationConversationOperation
): InvitationConversationResult {
  assertTeamScope(policy, team);
  const keys =
    op.action === 'complete'
      ? ['action', 'email', 'invitationId', 'attempt', 'scope', 'sessionId', 'taskId', 'ticketId']
      : op.action === 'claim_dispatch' || op.action === 'release_undispatched'
        ? ['action', 'email', 'invitationId', 'attempt', 'scope', 'sessionId', 'claimId']
        : ['action', 'email', 'invitationId', 'attempt', 'scope'];
  if (Object.keys(op).some(key => !keys.includes(key)) || !validIdentity(op.email))
    throw new TeamPolicyError('Invalid or unknown internal inputs', 400);
  const actor = policy.members.find(member => member.email === normalizedEmail(op.email));
  if (!hasAcceptedTeamAccess(actor) || actor?.role !== 'team_admin')
    throw new TeamPolicyError('Accepted team administrator required');
  const scope = op.scope && Object.fromEntries(
    Object.entries(op.scope).filter(([key]) => !['workspaceId', 'workspace_id'].includes(key))
  ) as InvitationConversationScope;
  if (
    !scope ||
    scope.companyId !== team.companyId ||
    scope.teamId !== team.teamId ||
    Object.keys(scope).some(
      key =>
        !['companyId', 'teamId', 'recipientEmail', 'deviceId', 'employeeId'].includes(
          key
        )
    ) ||
    !team.deviceIds.includes(scope.deviceId) ||
    !validIdentity(scope.recipientEmail) ||
    !singleEmail(scope.recipientEmail) ||
    scope.recipientEmail !== normalizedEmail(scope.recipientEmail) ||
    !validIdentity(scope.employeeId) ||
    !validIdentity(op.invitationId) ||
    !validIdentity(op.attempt)
  )
    throw new TeamPolicyError('Mismatched canonical scope');
  const member = policy.members.find(entry => entry.email === scope.recipientEmail);
  if (!member || member.status === 'revoked' || member.invitationId !== op.invitationId)
    throw new TeamPolicyError('Mismatched invitation generation', 409);
  if (!['reserve', 'complete', 'claim_dispatch', 'release_undispatched'].includes(op.action))
    throw new TeamPolicyError('Unknown internal action', 400);
  const existing = member.conversation ? canonicalConversation(member.conversation) : undefined;
  if (existing) member.conversation = existing;
  if (
    existing &&
    (existing.invitationId !== op.invitationId ||
      existing.attempt !== op.attempt ||
      Object.keys(scope).some(
        key =>
          existing[key as keyof InvitationConversationScope] !==
          scope[key as keyof InvitationConversationScope]
      ))
  )
    throw new TeamPolicyError('Mismatched reservation attempt or canonical scope', 409);
  if (op.action === 'reserve') {
    if (!existing)
      member.conversation = {
        ...scope,
        invitationId: op.invitationId,
        attempt: op.attempt,
        sessionId: crypto.randomUUID(),
        state: 'reserved',
      };
    return structuredClone(member.conversation!);
  }
  if (op.action === 'claim_dispatch' || op.action === 'release_undispatched') {
    if (!existing || existing.sessionId !== op.sessionId || !validIdentity(op.claimId))
      throw new TeamPolicyError('Mismatched dispatch claim', 409);
    if (op.action === 'claim_dispatch') {
      const dispatchClaimed = existing.state === 'reserved' && !existing.dispatchClaimId;
      if (dispatchClaimed) existing.dispatchClaimId = op.claimId;
      return { ...structuredClone(existing), dispatchClaimed };
    } else {
      // Trusted caller must prove executeChat was never invoked; runtime errors do not qualify.
      if (existing.state !== 'reserved' || existing.dispatchClaimId !== op.claimId)
        throw new TeamPolicyError('Mismatched dispatch claim', 409);
      delete existing.dispatchClaimId;
    }
    return structuredClone(existing);
  }
  if (
    op.action !== 'complete' ||
    !existing ||
    existing.sessionId !== op.sessionId ||
    !validIdentity(op.taskId) ||
    !validIdentity(op.ticketId)
  )
    throw new TeamPolicyError('Mismatched canonical conversation', 409);
  if (existing.state === 'ready') {
    if (existing.taskId !== op.taskId || existing.ticketId !== op.ticketId)
      throw new TeamPolicyError('Mismatched canonical conversation', 409);
    return structuredClone(existing);
  }
  member.conversation = { ...existing, state: 'ready', taskId: op.taskId, ticketId: op.ticketId };
  return structuredClone(member.conversation);
}
/** Private team binding. Only authenticated server principals and trusted catalog seeds cross this boundary. */
export class TeamAccessState {
  constructor(private readonly ctx: DurableObjectState) {}
  async accountPool(team: TeamDefinition, operation: TeamAccountPoolOperation) {
    return this.ctx.storage.transaction(async transaction => {
      const key = 'model-account-pool:v1';
      const [savedPolicy, savedPool] = await Promise.all([
        transaction.get<TeamPolicy>('policy'),
        transaction.get<TeamAccountPoolSettings>(key),
      ]);
      const policy = savedPolicy ?? initialTeamPolicy(team);
      const { canManage } = applyTeamOperation(policy, team, { action: 'view', email: operation.email }) as TeamPolicyView;
      const settings = savedPool ?? { revision: 0, accounts: [] };
      const roster = new Set(team.deviceIds);
      const accounts = settings.accounts.filter(account => roster.has(account.deviceId));
      const current = { revision: settings.revision, accounts, canManage };
      if (operation.action === 'read') return current;
      if (!canManage) throw new TeamPolicyError('Accepted team administrator required');
      if (operation.accounts.some(account => !roster.has(account.deviceId)))
        throw new TeamPolicyError('Pool accounts must belong to current team computers', 409);

      let next = operation.accounts;
      if (operation.action === 'import') {
        const receiptKey = `model-account-pool-import:v1:${operation.deviceId}`;
        const prior = await transaction.get<{ sourceRevision: number; digest: string }>(receiptKey);
        const digest = createHash('sha256').update(JSON.stringify(next.map(teamPoolAccountKey).sort())).digest('hex');
        if (prior && prior.sourceRevision >= operation.sourceRevision) {
          if (prior.sourceRevision === operation.sourceRevision && prior.digest === digest) return current;
          throw new TeamPolicyError('A newer version of this computer’s account pool has already been imported', 409);
        }
        if (settings.revision !== operation.expectedRevision)
          throw new TeamPolicyError('Team account pool changed. Refresh before saving.', 409);
        next = [...new Map([...accounts, ...next].map(account => [teamPoolAccountKey(account), account])).values()];
        if (next.length > MAX_TEAM_POOL_ACCOUNTS)
          throw new TeamPolicyError('Team account pool limit reached', 409);
        await transaction.put(receiptKey, { sourceRevision: operation.sourceRevision, digest });
      } else if (settings.revision !== operation.expectedRevision) {
        throw new TeamPolicyError('Team account pool changed. Refresh before saving.', 409);
      }

      if (JSON.stringify(settings.accounts) === JSON.stringify(next)) return current;
      const updated = { revision: settings.revision + 1, accounts: next };
      await transaction.put(key, updated);
      return { ...updated, canManage };
    });
  }

  async taskIds(team: TeamDefinition, operation: TeamTaskIdOperation) {
    if (!operation || !['read', 'write', 'reserve'].includes(operation.action) ||
      typeof operation.email !== 'string' || !singleEmail(normalizedEmail(operation.email)) ||
      Object.keys(operation).some(key => !['action', 'email', ...(operation.action === 'write' ? ['prefix', 'expectedRevision'] : operation.action === 'reserve' ? ['taskId'] : [])].includes(key)) ||
      (operation.action === 'write' && (!/^[A-Z][A-Z0-9]{1,9}$/.test(operation.prefix) || !Number.isSafeInteger(operation.expectedRevision) || operation.expectedRevision < 0)) ||
      (operation.action === 'reserve' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(operation.taskId)))
      throw new TeamPolicyError('Invalid task ID inputs', 400);
    return this.ctx.storage.transaction(async transaction => {
      const policy = await transaction.get<TeamPolicy>('policy');
      if (!policy) throw new TeamPolicyError('Team policy not initialized', 409);
      const access = applyTeamOperation(policy, team, { action: 'view', email: operation.email }) as TeamPolicyView;
      const key = 'task-ids:v1';
      let settings = await transaction.get<TeamTaskIdSettings>(key);
      if (!settings) {
        settings = { prefix: generateTeamTaskPrefix(), nextNumber: 1, revision: 0 };
        await transaction.put(key, settings);
      }
      // The old allocator stored TASK with revision zero until an administrator changed it.
      const legacyDefault = settings.prefix === LEGACY_TEAM_TASK_PREFIX && settings.revision === 0;
      if (operation.action === 'write') {
        if (!access.canManage) throw new TeamPolicyError('Accepted team administrator required');
        if (settings.revision !== operation.expectedRevision) throw new TeamPolicyError('Task ID settings changed. Refresh before saving.', 409);
        if (settings.prefix !== operation.prefix || legacyDefault) {
          settings.prefix = operation.prefix;
          settings.revision++;
          await transaction.put(key, settings);
        }
      } else if (legacyDefault) {
        settings.prefix = generateTeamTaskPrefix();
        settings.revision++;
        await transaction.put(key, settings);
      }
      if (operation.action === 'reserve') {
        const reservationKey = `task-id:v1:${operation.taskId.toLowerCase()}`;
        const existing = await transaction.get<{ ticketId: string; ticketNumber: number }>(reservationKey);
        if (existing) return { ...settings, ...existing, canManage: access.canManage };
        if (!Number.isSafeInteger(settings.nextNumber) || settings.nextNumber < 1 || settings.nextNumber >= Number.MAX_SAFE_INTEGER)
          throw new TeamPolicyError('Team task sequence exhausted', 409);
        const ticketNumber = settings.nextNumber++;
        const reservation = { ticketId: `${settings.prefix}-${ticketNumber}`, ticketNumber };
        await transaction.put(key, settings);
        await transaction.put(reservationKey, reservation);
        return { ...settings, ...reservation, canManage: access.canManage };
      }
      return { ...settings, canManage: access.canManage };
    });
  }
  /** Membership comes from the policy; the caller supplies only its authenticated principal. */
  async updateRealtimeVoicePreference(
    team: TeamDefinition,
    operation: TeamRealtimeVoicePreferenceOperation
  ): Promise<TeamRealtimeVoicePreference> {
    // Validate the internal RPC contract before touching storage. Public exposure requires
    // its own authoritative OpenAPI contract and consolidated authentication first.
    if (
      !operation ||
      typeof operation !== 'object' ||
      Array.isArray(operation) ||
      !['read', 'write'].includes(operation.action) ||
      Object.keys(operation).some(key =>
        !['action', 'email', ...(operation.action === 'write' ? ['realtimeVoice'] : [])].includes(key)
      ) ||
      typeof operation.email !== 'string' ||
      !singleEmail(normalizedEmail(operation.email)) ||
      (operation.action === 'write' &&
        operation.realtimeVoice !== null &&
        !OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === operation.realtimeVoice))
    ) throw new TeamPolicyError('Invalid or unknown voice preference inputs', 400);
    return this.ctx.storage.transaction(async transaction => {
      const policy = await transaction.get<TeamPolicy>('policy');
      if (!policy) throw new TeamPolicyError('Team policy not initialized', 409);
      // Reuses the existing scope check and explicit membership policy.
      applyTeamOperation(policy, team, { action: 'view', email: operation.email });
      const email = normalizedEmail(operation.email);
      if (operation.action === 'write' && !policy.members.some(member =>
        member.email === email && member.status === 'accepted' && member.role === 'team_admin'
      )) throw new TeamPolicyError('Accepted team administrator required');
      const key = 'realtime-voice-preference:v1';
      const existing = await transaction.get<TeamRealtimeVoicePreference>(key);
      if (operation.action === 'read') {
        if (existing && existing.realtimeVoice !== null &&
          !OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === existing.realtimeVoice))
          throw new TeamPolicyError('Stored team voice preference is unsupported', 409);
        return existing ?? { realtimeVoice: null };
      }
      if (existing?.realtimeVoice === operation.realtimeVoice) return existing;
      const preference: TeamRealtimeVoicePreference = {
        realtimeVoice: operation.realtimeVoice,
        updatedBy: email,
        updatedAt: new Date().toISOString(),
      };
      await transaction.put(key, preference);
      return preference;
    });
  }
  /** State-only internal entry point; not exposed by fetch or the public worker actions. */
  async updateInvitationConversation(
    team: TeamDefinition,
    operation: InvitationConversationOperation
  ) {
    // Cloudflare Durable Object storage transactions atomically retry conflicting writes.
    // Claim selection is committed with the policy; there is no process-local lock or TTL.
    return this.ctx.storage.transaction(async transaction => {
      const policy = await transaction.get<TeamPolicy>('policy');
      if (!policy) throw new TeamPolicyError('Invitation policy not initialized', 409);
      const result = applyInvitationConversationOperation(policy, team, operation);
      await transaction.put('policy', policy);
      return result;
    });
  }
  /**
   * Person limit (edition boundary). Runs after an operation added a person to
   * the in-memory policy and before anything is committed, so a refusal rolls
   * the whole operation back. While limits only observe, it logs and records
   * the team's edition facts (ee/ builds only) without changing the outcome.
   */
  private async checkAddedPerson(
    transaction: DurableObjectTransaction,
    policy: TeamPolicy,
    team: TeamDefinition,
    action: TeamOperation['action'],
    acceptedBefore: number,
    activeBefore: ReadonlySet<string>
  ) {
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
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/policy')
      return new Response('Not found', { status: 404 });
    const body = (await request.json()) as { team: TeamDefinition; operation: TeamOperation };
    try {
      return await this.ctx.storage.transaction(async transaction => {
        const existing = await transaction.get<TeamPolicy>('policy');
        const policy = existing ?? initialTeamPolicy(body.team);
        const previousPolicy = JSON.stringify(existing);
        const rolesMigrated = migrateTeamRoles(policy, body.team);
        if (rolesMigrated) {
          await transaction.put(`access-audit:v1:${crypto.randomUUID()}`, {
            action: 'migrate_team_roles', actor: 'system', at: new Date().toISOString(),
            previousPolicy: JSON.parse(previousPolicy), nextPolicy: structuredClone(policy),
          });
        }
        if (!policy.retiredBy && syncTeamOwner(policy, body.team)) {
          assertTeamScope(policy, body.team);
          delete policy.autopilotEnabled;
          await transaction.delete(autopilotRequestKey);
          await transaction.put('policy', policy);
          await transaction.put(`access-audit:v1:${crypto.randomUUID()}`, {
            action: 'transfer_ownership', actor: body.team.ownership!.ownerEmail, at: new Date().toISOString(),
            previousPolicy: previousPolicy ? JSON.parse(previousPolicy) : null, nextPolicy: structuredClone(policy),
          });
        }
        if (body.operation.action === 'ownership_transfer') {
          assertTeamScope(policy, body.team);
          if (!body.operation.ownership || body.operation.email !== body.operation.ownership.actor.email)
            throw new TeamPolicyError('Authenticated account required');
          return Response.json(await applyTeamOwnershipOperation(transaction, policy, body.team, body.operation.ownership));
        }
        await requireNoOwnershipCommit(transaction, body.team, body.operation.action, normalizedEmail(body.operation.email),
          body.operation.value === undefined ? undefined : normalizedEmail(body.operation.value));
        if (body.operation.action === 'retire') {
          const email = normalizedEmail(body.operation.email);
          if (!body.operation.actorUserId || body.operation.actorUserId !== body.team.ownerUserId)
            throw new TeamPolicyError('Only the team owner can delete it');
          if (policy.retiredBy === email) return Response.json({ retired: true });
          const view = applyTeamOperation(policy, body.team, { action: 'view', email }) as TeamPolicyView;
          if (!view.canManage) throw new TeamPolicyError('Accepted team administrator required');
          if (body.operation.expectedRevision !== (policy.accessRevision ?? 0))
            throw new TeamPolicyError('Team membership changed. Refresh before deleting.', 409);
          await transaction.put('pending-directory-retirement', { teamId: body.team.teamId,
            actor: { userId: body.operation.actorUserId, email } });
          await transaction.setAlarm(Date.now() + 30000);
          policy.retiredBy = email;
          for (const member of policy.members) { if (member.status !== 'revoked') member.revokedAt = new Date().toISOString(); member.status = 'revoked'; }
          policy.accessRevision = (policy.accessRevision ?? 0) + 1;
          await transaction.put('policy', policy);
          return Response.json({ retired: true });
        }
        assertTeamScope(policy, body.team);
        const before = previousPolicy;
        let operation = body.operation;
        if (operation.action === 'request_autopilot') {
          // A signed-in admin proposes the exact change. An enrolled computer can
          // apply that choice once, without choosing its own policy or actor.
          applyTeamOperation({ ...policy }, body.team, { ...operation, action: 'update_autopilot' });
          const request: AutopilotRequest = {
            requestId: crypto.randomUUID(), by: normalizedEmail(operation.email),
            expectedRevision: operation.expectedRevision!, enabled: operation.autopilotEnabled!,
            expiresAt: Date.now() + 120000,
          };
          await transaction.put(autopilotRequestKey, request);
          return Response.json({ requestId: request.requestId });
        }
        if (operation.action === 'apply_autopilot') {
          const request = await transaction.get<AutopilotRequest>(autopilotRequestKey);
          if (!request || request.requestId !== operation.requestId || request.expiresAt <= Date.now())
            throw new TeamPolicyError('Autopilot request expired or changed. Reopen Teams and try again.', 409);
          operation = { action: 'update_autopilot', email: request.by,
            expectedRevision: request.expectedRevision, autopilotEnabled: request.enabled };
          await transaction.delete(autopilotRequestKey);
        }
        if (operation.action === 'request_invite_link') {
          // Validate the proposed write without changing the authorization policy.
          const proposed = applyTeamOperation({ ...policy }, body.team, { ...operation, action: 'update_invite_link' }) as TeamInviteLinkPolicy;
          const request: InviteLinkRequest = {
            requestId: crypto.randomUUID(),
            by: normalizedEmail(operation.email),
            update: { enabled: proposed.enabled, patterns: proposed.patterns, role: proposed.role, expectedRevision: operation.inviteLink!.expectedRevision },
            expiresAt: Date.now() + 120000,
          };
          await transaction.put(inviteLinkRequestKey, request);
          return Response.json({ requestId: request.requestId });
        }
        if (operation.action === 'apply_invite_link') {
          const request = await transaction.get<InviteLinkRequest>(inviteLinkRequestKey);
          if (!request || request.requestId !== operation.requestId || request.expiresAt <= Date.now())
            throw new TeamPolicyError('Invite link request expired or changed. Save the settings again.', 409);
          // Recheck the original requester, since the device signature alone
          // authenticates the enrolled computer, not a human administrator.
          operation = { action: 'update_invite_link', email: request.by, inviteLink: request.update };
        }
        if (retireLegacyEmailRules(policy))
          await transaction.put(`access-audit:v1:${crypto.randomUUID()}`, {
            action: 'retire_legacy_email_rules', actor: 'system', at: new Date().toISOString(),
            previousPolicy: before ? JSON.parse(before) : null, nextPolicy: structuredClone(policy),
          });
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
        let result = applyTeamOperation(policy, body.team, operation);
        await this.checkAddedPerson(transaction, policy, body.team, operation.action, acceptedBefore, activeBefore);
        if (policy.squads && ['revoke', 'leave'].includes(operation.action)) {
          const eligibleMembers = new Set(policy.members.filter(hasAcceptedTeamAccess).map(entry => entry.email));
          for (const squad of policy.squads) squad.memberEmails = squad.memberEmails.filter(email => eligibleMembers.has(email));
        }
        if (['invite', 'revoke', 'leave', 'decline', 'retry_invitation', 'resend_invitation', 'save_squad', 'delete_squad', 'update_invite_link', 'update_autopilot', 'accept', 'set_role'].includes(operation.action) && before !== JSON.stringify(policy))
          await transaction.put(`access-audit:v1:${crypto.randomUUID()}`, {
            action: operation.action, actor: normalizedEmail(operation.email), at: new Date().toISOString(),
            previousPolicy: before ? JSON.parse(before) : null, nextPolicy: structuredClone(policy),
          });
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
          if (operation.action === 'view')
            result = applyTeamOperation(policy, body.team, operation);
        }
        if (before !== JSON.stringify(policy)) {
          policy.accessRevision = (existing?.accessRevision ?? 0) + 1;
          await transaction.put('policy', policy);
        }
        if (operation.action === 'view' || operation.action === 'list_squads')
          result = applyTeamOperation(policy, body.team, operation);
        // A first read may migrate saved roles. Return the revision actually committed.
        if (result && ['mine', 'preview_invitation', 'accept'].includes(operation.action))
          result = { ...result, revision: policy.accessRevision ?? 0 };
        const changed = priorInvitation !== pendingInvitation();
        const approvedInvite = target && ['invite', 'approve_invite', 'retry_invitation', 'resend_invitation'].includes(operation.action) &&
          policy.members.some(member => member.email === normalizedEmail(operation.email) && member.role === 'team_admin' && member.status === 'accepted') && pendingInvitation();
        const directory: DirectoryProjection | undefined = directoryActions.has(operation.action) ? {
          revision: policy.accessRevision ?? 0,
          emails: policy.members.filter(member => member.status !== 'revoked').map(member => member.email),
        } : undefined;
        return Response.json(directory ? { result, directory } : result,
          { headers: { ...(changed ? { 'x-invitation-changed': '1' } : {}), ...(approvedInvite ? { 'x-reserve-invited-account': '1' } : {}) } });
      });
    } catch (error) {
      if (error instanceof TeamPolicyError)
        return Response.json({ error: error.message }, { status: error.status });
      throw error;
    }
  }
}
export async function requestTeamPolicy<T = TeamPolicy>(
  env: TeamAccessEnv,
  team: TeamDefinition,
  operation: TeamOperation
): Promise<T> {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace) throw new Error('Consistent team access storage unavailable');
  const response = await namespace
    .get(namespace.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`))
    .fetch('https://team-access.internal/policy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ team, operation }),
      signal: AbortSignal.timeout(
        5000
      ) as unknown as import('@cloudflare/workers-types').AbortSignal,
    });
  const data = (await response.json()) as { result?: T; directory?: DirectoryProjection; error?: string };
  if (!response.ok) {
    if ([400, 403, 409].includes(response.status))
      throw new TeamPolicyError(
        data.error || 'Team access denied',
        response.status as 400 | 403 | 409
      );
    throw new Error('Team access storage failed');
  }
  if (data?.directory) await accountTeamDirectory(env, { action: 'index_members', teamId: team.teamId, ...data.directory });
  if (response.headers.get('x-reserve-invited-account') === '1' && operation.value) {
    if (!env.USER_REGISTRY || !env.EMAIL_TO_USER_ID) throw Error('Invited account storage unavailable');
    const email = normalizedEmail(operation.value);
    const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
    if (!await users.getUserByEmail(email)) await pendingAccountStore(namespace, email).pendingAccount(email, 'reserve');
  }
  if (response.headers.get('x-invitation-changed') === '1' && env.USER_NOTIFICATION_EVENTS &&
      env.USER_REGISTRY && env.EMAIL_TO_USER_ID) {
    try {
      const email = ['accept', 'decline', 'leave'].includes(operation.action) ? operation.email : operation.value;
      const user = email && await new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID)
        .getUserByEmail(normalizedEmail(email));
      if (user) {
        const notice = await notificationEventStub(env, user.id)!.fetch('https://user.internal/invitations-changed',
          { method: 'POST', signal: AbortSignal.timeout(3000) as unknown as import('@cloudflare/workers-types').AbortSignal });
        if (!notice.ok) throw Error('Invitation stream unavailable');
      }
    } catch {
      // Membership is already committed. The next connection reconciles missed changes.
      console.warn('[TeamAccess] Invitation change notice unavailable');
    }
  }
  return data?.directory ? data.result as T : data as T;
}

/** Private namespace RPC. Principal email must come from consolidated authentication. */
export async function requestTeamRealtimeVoicePreference(
  env: TeamAccessEnv,
  team: TeamDefinition,
  operation: TeamRealtimeVoicePreferenceOperation
): Promise<TeamRealtimeVoicePreference> {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace) throw new Error('Consistent team access storage unavailable');
  // The configured worker exports this RPC wrapper as TeamAccessState.
  // The inner state method's plain preference is not the namespace RPC contract.
  const stub = namespace.get(namespace.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)) as unknown as
    Pick<TeamAccessDurableObject, 'updateRealtimeVoicePreference'>;
  const result = await stub.updateRealtimeVoicePreference(team, operation);
  if (!result.ok) throw new TeamPolicyError(result.message, result.status);
  return result.preference;
}
