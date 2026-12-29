import type { NotificationEventEnv } from './notification-event-state';
import { heldChannelRead } from './remote-access/channel-session-hold';
import { countRequestCall } from './request-kv';
import { createHash } from 'node:crypto';
import type { DurableObjectNamespace, DurableObjectState, KVNamespace } from '@cloudflare/workers-types';
import { uniqueNamesGenerator } from 'unique-names-generator';
import type { TeamDefinition } from './team-access-catalog';
import { announceTeamChange } from './team-access-catalog';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { syncTeamOwner, type TeamOwnershipInput } from './team-ownership-policy';
import { TEAM_FEATURES_UNAVAILABLE } from './edition';
import { teamExtension, TEAM_FEATURES_UNAVAILABLE_MESSAGE } from './team-extension';
import {
  GENERATED_EMPLOYEE_NAMES,
  OPENAI_CODEX_REALTIME_VOICES,
  type OpenAiCodexRealtimeVoice,
  isTeamRole,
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
  countRequestCall('TEAM_POLICY/account_pool');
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

export type TaskSlotOperation = {
  action: 'resize' | 'configure' | 'claim' | 'release' | 'available' | 'list' | 'isolate' | 'unisolate' | 'check_isolation' | 'lend_isolation' | 'restore_isolation';
  originalBinding?: string;
  binding?: string;
  cursor?: string;
  teamConcurrencyId?: string;
  employeeConcurrencyId?: string;
  employeeId?: string;
  teamMaxConcurrency?: number;
  employeeMaxConcurrency?: number;
  permit?: string;
  email: string;
};

export async function requestTaskSlot(env: TeamAccessEnv, team: TeamDefinition, operation: TaskSlotOperation) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Team task storage unavailable');
  const stub = env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)) as unknown as Pick<TeamAccessDurableObject, 'taskSlot'>;
  const result = await stub.taskSlot(team, operation);
  if (!result.ok) throw new TeamPolicyError(result.message, result.status);
  return result.value;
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
export type TeamInviteLinkUpdate = Omit<TeamInviteLinkPolicy, 'revision' | 'role'> & {
  expectedRevision: number;
  role?: TeamInviteLinkPolicy['role'];
};
const autopilotRequestKey = 'autopilot-request:v1';
type AutopilotRequest = {
  requestId: string; by: string; expectedRevision: number; enabled: boolean; expiresAt: number;
};
export const defaultTeamInviteLinkPolicy: TeamInviteLinkPolicy = { enabled: false, patterns: [], revision: 0, role: DEFAULT_INVITE_ROLE };
/** Operations that need a second person. The team extension (ee/) implements them. */
export const PEOPLE_ACTIONS: ReadonlySet<TeamOperation['action']> = new Set([
  'preview_invitation', 'accept', 'decline', 'leave', 'invite', 'approve_invite', 'reject_invite', 'revoke', 'set_role',
  'retry_invitation', 'resend_invitation', 'claim_delivery', 'finish_delivery',
  'update_invite_link', 'request_invite_link', 'apply_invite_link', 'device_invite_link',
  'list_squads', 'save_squad', 'delete_squad', 'ownership_transfer',
]);
function teamPeople() {
  const people = teamExtension()?.people;
  if (!people) throw new TeamPolicyError(TEAM_FEATURES_UNAVAILABLE_MESSAGE, 403, TEAM_FEATURES_UNAVAILABLE);
  return people;
}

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
    readonly status: 400 | 403 | 409 = 403,
    readonly code?: string
  ) {
    super(message);
  }
}
const singleEmail = (email: string) =>
  !email.includes('*') && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(
    email
  ) && email.length <= 254;
export const isIndividualEmail = singleEmail;
export const normalizedEmail = (email: string) => email.trim().toLowerCase();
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
/** One person's own view of a team: their role, and whether they are pending, eligible or accepted. */
export function invitationView(policy: TeamPolicy, team: TeamDefinition, op: TeamOperation, member: TeamMember | undefined,
  inviteLink: TeamInviteLinkPolicy) {
  const accepted = hasAcceptedTeamAccess(member);
  return {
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
  };
}
export function applyTeamOperation(
  policy: TeamPolicy,
  team: TeamDefinition,
  op: TeamOperation,
  now = Date.now()
): unknown {
  assertTeamScope(policy, team);
  if (PEOPLE_ACTIONS.has(op.action)) return teamPeople().apply(policy, team, op, now);
  const email = normalizedEmail(op.email);
  if (!singleEmail(email)) throw new TeamPolicyError('Authenticated email required');
  const member = policy.members.find(entry => entry.email === email);
  const accepted = hasAcceptedTeamAccess(member);
  // Links saved before role selection always granted Operator.
  const inviteLink = { ...defaultTeamInviteLinkPolicy, ...policy.inviteLink };
  if (!isTeamInviteLinkRole(inviteLink.role)) throw new TeamPolicyError('Invalid saved invite-link role');
  if (op.action === 'authorize_notification') {
    return { authorized: Boolean(op.deviceId && team.deviceIds.includes(op.deviceId) && hasAcceptedTeamAccess(member)),
      ...(hasAcceptedTeamAccess(member) && member?.acceptedAt ? { acceptedAt: member.acceptedAt } : {}) };
  }
  if (op.action === 'removed_members') {
    // Device-signed read for the device owner's own team; it only ever narrows access.
    return { removedMembers: policy.members.filter(entry => entry.status === 'revoked' || entry.revokedAt !== undefined)
      .slice(0, 250).map(entry => ({ email: entry.email, revokedAt: entry.revokedAt ?? null })) };
  }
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
  if (op.action === 'mine')
    return member && member.status !== 'revoked' && !Object.hasOwn(member, 'legacyAccess')
      ? invitationView(policy, team, op, member, inviteLink) : null;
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
  throw new TeamPolicyError('Unknown action', 400);
}
export function assertTeamScope(policy: TeamPolicy, team: TeamDefinition) {
  if (policy.retiredBy) throw new TeamPolicyError('Team has been deleted');
  if (policy.teamId !== team.teamId || (policy.companyId && policy.companyId !== team.companyId))
    throw new TeamPolicyError('Mismatched team scope');
}
export const validIdentity = (value: unknown): value is string =>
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
export function readyConversation(member: TeamMember, team: TeamDefinition) {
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

  // Only a bounded set of opaque permit IDs lives here. Tasks, queue order,
  // approvals, execution and recovery stay on the enrolled computers.
  async taskSlot(team: TeamDefinition, operation: TaskSlotOperation) {
    // v1 persisted zero as unlimited. Only new, explicitly marked zeros pause.
    type Slots = { limit?: number; paused?: boolean; holders: string[];
      isolation?: { binding: string; employeeId: string; group: string; originalBinding?: string } };
    const cap = (row: Slots) => row.limit === 0 && !row.paused ? undefined : row.limit;
    const {action, teamConcurrencyId, employeeConcurrencyId, employeeId, permit} = operation;
    if (action === 'list') {
      const prefix = 'task-slots:v1:';
      const cursor = operation.cursor;
      if (cursor !== undefined && (typeof cursor !== 'string' || !cursor.startsWith(prefix) || cursor.length > 320))
        throw new TeamPolicyError('Invalid task group cursor', 400);
      return this.ctx.storage.transaction(async transaction => {
        const policy = await transaction.get<TeamPolicy>('policy');
        if (!policy) throw new TeamPolicyError('Team policy not initialized', 409);
        applyTeamOperation(policy, team, { action: 'view', email: operation.email });
        const rows = await transaction.list<Slots>({prefix, limit:101,
          ...(cursor ? {startAfter:cursor} : {})});
        const entries = Array.from(rows);
        const groups = entries.slice(0,100).map(([key,row]) => {
          const [scope,owner,id] = key.slice(prefix.length).split(':');
          return {scope, id:id ?? owner, ...(id ? {employeeId:owner} : {}), limit:cap(row), inUse:row.holders.length, isolated:Boolean(row.isolation)};
        });
        return {groups, ...(entries.length > 100 ? {cursor:entries[99][0]} : {})};
      });
    }
    const validId = (value: unknown): value is string =>
      typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value);
    const validLimit = (id: unknown, n?: number) => n === undefined ||
      (validId(id) && Number.isSafeInteger(n) && (action === 'resize' || action === 'configure') && n >= 0);
    const transition = action === 'lend_isolation' || action === 'restore_isolation';
    const original = operation.originalBinding;
    if (transition ? typeof original !== 'string' || !/^[a-f0-9]{64}$/.test(original) || original === operation.binding
        : original !== undefined) throw new TeamPolicyError('Invalid original reservation', 400);
    const changeIsolation = transition || action === 'isolate' || action === 'unisolate' || action === 'check_isolation';
    const binding = operation.binding;
    if ((changeIsolation && (!teamConcurrencyId || !employeeConcurrencyId || !binding)) ||
        (binding !== undefined && (typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding) ||
          !(changeIsolation || action === 'available' || action === 'claim'))) ||
        (action === 'resize' && Boolean(teamConcurrencyId) === Boolean(employeeConcurrencyId)) ||
        (!changeIsolation && !['resize','configure','claim','release','available'].includes(action)) ||
        (!validId(teamConcurrencyId) && !validId(employeeConcurrencyId)) ||
        (teamConcurrencyId !== undefined && !validId(teamConcurrencyId)) ||
        (employeeConcurrencyId !== undefined && (!validId(employeeConcurrencyId) || !validId(employeeId))) ||
        !validLimit(teamConcurrencyId, operation.teamMaxConcurrency) ||
        !validLimit(employeeConcurrencyId, operation.employeeMaxConcurrency) ||
        (action === 'claim' || action === 'release'
          ? typeof permit !== 'string' || !/^[0-9a-f]{64}$/.test(permit) : permit !== undefined))
      throw new TeamPolicyError('Invalid concurrency group or permit', 400);
    return this.ctx.storage.transaction(async transaction => {
      const policy = await transaction.get<TeamPolicy>('policy');
      if (!policy) throw new TeamPolicyError('Team policy not initialized', 409);
      const access = applyTeamOperation(policy, team, { action: 'view', email: operation.email }) as TeamPolicyView;
      if ((action === 'resize' || changeIsolation) && !access.canManage) throw new TeamPolicyError('Accepted team administrator required');
      const read = async (key: string, limit?: number) => {
        const existing = await transaction.get<Slots>(key);
        if (action === 'resize') {
          if (existing?.isolation && limit !== 0 && limit !== 1)
            throw new TeamPolicyError('Clear run isolation at zero before increasing capacity', 409);
          const slots: Slots = {...existing, limit, paused:limit === 0, holders: existing?.holders ?? []};
          await transaction.put(key, slots);
          return {key, slots};
        }
        if (!existing && action !== 'configure') throw new TeamPolicyError('Unknown task concurrency group', 409);
        if (existing && limit !== undefined && cap(existing) !== limit)
          throw new TeamPolicyError('This concurrency ID already has a different limit', 409);
        const slots: Slots = existing ?? {limit, paused:limit === 0, holders: []};
        if (!existing) await transaction.put(key, slots);
        return {key, slots};
      };
      const teamGroup = teamConcurrencyId
        ? await read('task-slots:v1:team:' + teamConcurrencyId, operation.teamMaxConcurrency) : undefined;
      const personal = employeeConcurrencyId
        ? await read('task-slots:v1:employee:' + employeeId + ':' + employeeConcurrencyId, operation.employeeMaxConcurrency) : undefined;
      const groups = [teamGroup, personal].filter((g): g is NonNullable<typeof g> => Boolean(g));
      // Isolation survives temporary permit release. It only restricts admission,
      // never raises capacity, and cannot be removed with a stale run identity.
      const fence = teamGroup?.slots.isolation;
      const matches = fence && fence.binding === binding && fence.employeeId === employeeId &&
        fence.group === employeeConcurrencyId;
      if (transition) {
        // Compare and swap within one team transaction. Never expose an open group,
        // change a limit, issue a permit or touch either task's wait condition.
        if (!teamGroup || !personal || !fence || !original || !binding ||
            cap(teamGroup.slots) !== 0 || teamGroup.slots.holders.length ||
            fence.employeeId !== employeeId || fence.group !== employeeConcurrencyId)
          throw new TeamPolicyError('Require the original owner and idle isolation at zero', 409);
        const home = fence.binding === original && !fence.originalBinding;
        const lent = matches && fence.originalBinding === original;
        const retired = 'task-isolation-closed:v1:' + teamConcurrencyId + ':' + binding;
        const closed = await transaction.get(retired);
        if (action === 'lend_isolation') {
          if (closed || (!home && !lent)) throw new TeamPolicyError('Reservation changed or target retired', 409);
          teamGroup.slots.isolation = {...fence, binding, originalBinding:original};
        } else {
          if (!lent && !(home && closed)) throw new TeamPolicyError('No matching temporary reservation', 409);
          await transaction.put(retired,true);
          teamGroup.slots.isolation = {binding:original,employeeId:fence.employeeId,group:fence.group};
        }
        await transaction.put(teamGroup.key,teamGroup.slots);
        return {isolated:true,granted:false,available:0,teamMaxConcurrency:0,
          employeeMaxConcurrency:cap(personal.slots),temporary:action === 'lend_isolation'};
      }
      if (changeIsolation) {
        if (fence?.originalBinding) throw new TeamPolicyError('Restore temporary reservation first',409);
        if (!teamGroup || !personal || cap(teamGroup.slots) !== 0 || teamGroup.slots.holders.length ||
            (fence && !matches))
          throw new TeamPolicyError('Require an idle team group held at zero and the original run', 409);
        const retired = 'task-isolation-closed:v1:' + teamConcurrencyId + ':' + binding;
        if (action !== 'unisolate' && await transaction.get(retired))
          throw new TeamPolicyError('Run isolation already closed', 409);
        if (action !== 'check_isolation') {
          if (action === 'isolate')
            teamGroup.slots.isolation = {binding:binding!,employeeId:employeeId!,group:employeeConcurrencyId!};
          else {
            // A delayed duplicate must never re-arm a closed reservation.
            await transaction.put(retired,true);
            delete teamGroup.slots.isolation;
          }
          await transaction.put(teamGroup.key, teamGroup.slots);
        }
      }
      const eligible = !fence || matches;
      const free = Math.max(0, Math.min(...groups.map(({slots}) =>
        (cap(slots) ?? Number.MAX_SAFE_INTEGER) - slots.holders.length)));
      // Only the selected employee can have a later eligible waiter in this
      // group. Let all others retain a single availability read per sweep.
      const checkOtherRuns = (action === 'available' && free > 0 || action === 'claim' &&
        (free > 0 || !!permit && teamGroup?.slots.holders.includes(permit))) && !!fence && !matches &&
        fence.employeeId === employeeId && fence.group === employeeConcurrencyId;
      // Check both before changing either. Repeating an attempt is idempotent.
      const granted = action === 'claim' && !!eligible && groups.every(({slots}) =>
        slots.holders.includes(permit!) || slots.holders.length < (cap(slots) ?? Infinity));
      for (const {key, slots} of groups) {
        const index = permit ? slots.holders.indexOf(permit) : -1;
        if (granted && index < 0) slots.holders.push(permit!);
        else if (action === 'release' && index >= 0) slots.holders.splice(index, 1);
        else continue;
        await transaction.put(key, slots);
      }
      return {granted, isolated:Boolean(teamGroup?.slots.isolation), teamMaxConcurrency:teamGroup && cap(teamGroup.slots), employeeMaxConcurrency:personal && cap(personal.slots),
        checkOtherRuns, available:!eligible || changeIsolation ? 0 : Math.max(0, Math.min(...groups.map(({slots}) =>
          (cap(slots) ?? Number.MAX_SAFE_INTEGER) - slots.holders.length)))};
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
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/policy')
      return new Response('Not found', { status: 404 });
    const body = (await request.json()) as { team: TeamDefinition; operation: TeamOperation };
    try {
      const people = PEOPLE_ACTIONS.has(body.operation.action) ? teamPeople() : teamExtension()?.people;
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
        await people?.guard(transaction, body.team, body.operation);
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
        if (people) {
          const prepared = await people.prepare(transaction, policy, body.team, operation);
          if ('result' in prepared) return Response.json(prepared.result);
          operation = prepared.operation;
        }
        if (retireLegacyEmailRules(policy))
          await transaction.put(`access-audit:v1:${crypto.randomUUID()}`, {
            action: 'retire_legacy_email_rules', actor: 'system', at: new Date().toISOString(),
            previousPolicy: before ? JSON.parse(before) : null, nextPolicy: structuredClone(policy),
          });
        policy.invitationRequests ??= [];
        const change = await people?.begin(transaction, policy, body.team, operation);
        let result = applyTeamOperation(policy, body.team, operation);
        await change?.applied();
        if ((operation.action === 'update_autopilot' || people?.audited.has(operation.action)) && before !== JSON.stringify(policy))
          await transaction.put(`access-audit:v1:${crypto.randomUUID()}`, {
            action: operation.action, actor: normalizedEmail(operation.email), at: new Date().toISOString(),
            previousPolicy: before ? JSON.parse(before) : null, nextPolicy: structuredClone(policy),
          });
        if (await change?.archive() && operation.action === 'view')
          result = applyTeamOperation(policy, body.team, operation);
        if (before !== JSON.stringify(policy)) {
          policy.accessRevision = (existing?.accessRevision ?? 0) + 1;
          await transaction.put('policy', policy);
        }
        if (operation.action === 'view' || operation.action === 'list_squads')
          result = applyTeamOperation(policy, body.team, operation);
        // A first read may migrate saved roles. Return the revision actually committed.
        if (result && ['mine', 'preview_invitation', 'accept'].includes(operation.action))
          result = { ...result, revision: policy.accessRevision ?? 0 };
        const response = change?.response(result);
        return response ? Response.json(response.body, { headers: response.headers }) : Response.json(result);
      });
    } catch (error) {
      if (error instanceof TeamPolicyError)
        return Response.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
      throw error;
    }
  }
}
/** Which of a person's computers a team lets them reach changes nothing, so inside one
 * device-channel socket the answer is reused for a few seconds (see channel-session-hold). */
/** The only team actions that change who is in a team or which computers a member may reach.
 * Everything else, routine reads included, announces nothing: an announcement makes every
 * computer of the team re-read its roster and re-sync with every other computer. */
const POLICY_CHANGES = new Set(['accept', 'leave', 'revoke', 'set_role', 'retire', 'ownership_transfer', 'approve_invite',
  'apply_invite_link', 'apply_autopilot']);
export function requestTeamPolicy<T = TeamPolicy>(
  env: TeamAccessEnv,
  team: TeamDefinition,
  operation: TeamOperation
): Promise<T> {
  if (operation.action === 'authorize_devices')
    return heldChannelRead('policy\n' + JSON.stringify([team, operation]), () => sendTeamPolicy<T>(env, team, operation));
  if (!POLICY_CHANGES.has(operation.action)) return sendTeamPolicy<T>(env, team, operation);
  // Membership, role and ownership changes decide which computers a member may reach.
  return sendTeamPolicy<T>(env, team, operation).finally(() => announceTeamChange(env, [team]));
}
async function sendTeamPolicy<T>(
  env: TeamAccessEnv,
  team: TeamDefinition,
  operation: TeamOperation
): Promise<T> {
  countRequestCall('TEAM_POLICY/' + operation.action);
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
  const data = (await response.json()) as T & { error?: string; code?: string };
  if (!response.ok) {
    if ([400, 403, 409].includes(response.status))
      throw new TeamPolicyError(
        data.error || 'Team access denied',
        response.status as 400 | 403 | 409,
        data.code
      );
    throw new Error('Team access storage failed');
  }
  const people = teamExtension()?.people;
  return people ? await people.committed(env, team, operation, response, data) as T : data;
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
