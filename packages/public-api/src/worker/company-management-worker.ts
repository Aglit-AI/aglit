/**
 * Public API - Company / Organization / Team role management and scoped Aglit proposals.
 */

import { accountPasskeyPolicy } from '../services/passkey-service';
import { Hono, type Context, type Next } from 'hono';

import { UserInformationService } from '../core/services/user-information-service';
import {
  AuthorizationService,
  createAuthorizationService,
  PUBLIC_API_REMOTE_AUTH_SESSION_HEADER,
} from '../services/authorization-service';
import {
  canManageScopedMembership,
  canReviewJoinRequest,
  getEmailDomain,
  hasCompanyScopeAccess,
  normalizeCompanyDomain,
  normalizeCompanyScopeDescriptor,
  normalizeEmail,
  resolveApprovalRoleForScope,
  resolveJoinRequestApprovalRole,
  resolveRequiredApprovalRole,
  type AuthenticatedScopeUser,
  type JoinRequestScopeType,
  type MemberRole,
  type ScopeMembershipRecord,
  type ScopeType,
} from '../services/company-scope-access-service';
import teamAccessApp from './team-access-worker';
import type { TeamAccessEnv } from './team-access-state';
import type { GmailSendEnv } from './gmail-send-service';
import { createDefaultDenyAuthMiddleware } from './middleware/default-deny-auth-policy';

import type { DatadogLogsEnv } from '../core/datadog-logs';
import type { DatadogMetricsEnv } from '../core/datadog-metrics';
import type { KVNamespace } from '@cloudflare/workers-types';

type ProposalStatus = 'pending' | 'approved' | 'rejected';
type JoinRequestStatus = 'pending' | 'approved' | 'rejected';

type AuthenticatedContextUser = AuthenticatedScopeUser;
type AuthContext = {
  actor: AuthenticatedContextUser;
  subject: AuthenticatedContextUser;
  isImpersonating: boolean;
  source: 'oauth-token' | 'spoof-token';
};

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  authenticatedUser?: AuthenticatedContextUser;
  authenticatedActor?: AuthenticatedContextUser;
  managedDeviceAuth?: { deviceId: string };
  authContext?: AuthContext;
};

interface Env extends DatadogMetricsEnv, DatadogLogsEnv, TeamAccessEnv, GmailSendEnv {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_SESSIONS: KVNamespace;
  PASSKEY_STATE?: import('@cloudflare/workers-types').DurableObjectNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
}

type WorkerContext = {
  Bindings: Env;
  Variables: Variables;
};

type MembershipRecord = ScopeMembershipRecord & {
  id: string;
  userId: string;
  userEmail: string;
  createdAt: string;
  updatedAt: string;
  createdByUserId: string;
  createdByEmail: string;
};

type MembershipScopeSummary = {
  id: string;
  scopeType: ScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role: MemberRole;
  roleLabel: string;
  updatedAt: string;
};

type CompanyStructureTeam = {
  teamId: string;
  organizationId?: string;
  roles: string[];
  memberships: MembershipScopeSummary[];
};

type CompanyStructureOrganization = {
  organizationId: string;
  roles: string[];
  memberships: MembershipScopeSummary[];
  teams: CompanyStructureTeam[];
};

type CompanyStructureCompany = {
  companyId: string;
  roles: string[];
  memberships: MembershipScopeSummary[];
  organizations: CompanyStructureOrganization[];
  teams: CompanyStructureTeam[];
};

type ProposalApprovalRecord = {
  approvedByUserId: string;
  approvedByEmail: string;
  approvedAt: string;
  roleUsed: MemberRole;
};

type ProposalRejectionRecord = {
  rejectedByUserId: string;
  rejectedByEmail: string;
  rejectedAt: string;
  reason?: string;
};

type AglitProposalRecord = {
  id: string;
  workspaceId: string;
  scopeType: ScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  summary: string;
  proposedChange: Record<string, unknown>;
  proposedByUserId: string;
  proposedByEmail: string;
  status: ProposalStatus;
  requiredApprovalRole: MemberRole;
  approvals: ProposalApprovalRecord[];
  rejection?: ProposalRejectionRecord;
  createdAt: string;
  updatedAt: string;
};

type MembershipJoinRequestRecord = {
  id: string;
  userId: string;
  userEmail: string;
  companyId: string;
  scopeType: JoinRequestScopeType;
  scopeId: string;
  organizationId?: string;
  status: JoinRequestStatus;
  requestedAt: string;
  updatedAt: string;
  reviewedByUserId?: string;
  reviewedByEmail?: string;
  reviewedByRole?: MemberRole;
  reviewReason?: string;
};

const MEMBERSHIP_SCOPE_PREFIX = 'company-membership-scope:';
const MEMBERSHIP_USER_PREFIX = 'company-membership-user:';
const MEMBERSHIP_USER_INDEX_PREFIX = 'company-membership-index:user:';
const MEMBERSHIP_COMPANY_INDEX_PREFIX = 'company-membership-index:company:';
const PROPOSAL_PREFIX = 'aglit-proposal:';
const AGLIT_COMPANY_DIRECTORY_PREFIX = 'aglit-company:';
const JOIN_REQUEST_PREFIX = 'company-membership-request:';
const JOIN_REQUEST_USER_PREFIX = 'company-membership-request-user:';
const app = new Hono<WorkerContext>();

const normalizeScopeType = (value: unknown): ScopeType | null => {
  if (value === 'company' || value === 'organization' || value === 'team') {
    return value;
  }
  return null;
};

const normalizeRole = (value: unknown): MemberRole | null => {
  if (
    value === 'company_admin' ||
    value === 'organization_admin' ||
    value === 'team_admin' ||
    value === 'member'
  ) {
    return value;
  }
  return null;
};

const trimString = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
};

const isLikelyEmail = (value: string | null | undefined): boolean =>
  typeof value === 'string' && value.includes('@');

const toMembershipScopeSummary = (membership: MembershipRecord): MembershipScopeSummary => ({
  id: membership.id,
  scopeType: membership.scopeType,
  scopeId: membership.scopeId,
  companyId: membership.companyId,
  ...(membership.organizationId ? { organizationId: membership.organizationId } : {}),
  ...(membership.teamId ? { teamId: membership.teamId } : {}),
  role: membership.role,
  roleLabel: roleLabel(membership.role),
  updatedAt: membership.updatedAt,
});

const buildCompanyStructure = (memberships: MembershipRecord[]): CompanyStructureCompany[] => {
  const companyMap = new Map<
    string,
    {
      companyId: string;
      roles: Set<string>;
      memberships: MembershipScopeSummary[];
      organizations: Map<
        string,
        {
          organizationId: string;
          roles: Set<string>;
          memberships: MembershipScopeSummary[];
          teams: Map<
            string,
            {
              teamId: string;
              organizationId?: string;
              roles: Set<string>;
              memberships: MembershipScopeSummary[];
            }
          >;
        }
      >;
      teams: Map<
        string,
        {
          teamId: string;
          organizationId?: string;
          roles: Set<string>;
          memberships: MembershipScopeSummary[];
        }
      >;
    }
  >();

  for (const membership of memberships) {
    const companyId = normalizeCompanyDomain(membership.companyId);
    if (!companyId) {
      continue;
    }
    const summary = toMembershipScopeSummary(membership);
    const companyEntry =
      companyMap.get(companyId) ??
      (() => {
        const created = {
          companyId,
          roles: new Set<string>(),
          memberships: [] as MembershipScopeSummary[],
          organizations: new Map(),
          teams: new Map(),
        };
        companyMap.set(companyId, created);
        return created;
      })();

    companyEntry.roles.add(summary.roleLabel);
    companyEntry.memberships.push(summary);

    const organizationId =
      membership.organizationId ||
      (membership.scopeType === 'organization' ? membership.scopeId : '');
    const teamId = membership.teamId || (membership.scopeType === 'team' ? membership.scopeId : '');

    if (organizationId) {
      const organizationEntry =
        companyEntry.organizations.get(organizationId) ??
        (() => {
          const created = {
            organizationId,
            roles: new Set<string>(),
            memberships: [] as MembershipScopeSummary[],
            teams: new Map(),
          };
          companyEntry.organizations.set(organizationId, created);
          return created;
        })();

      if (membership.scopeType === 'organization') {
        organizationEntry.roles.add(summary.roleLabel);
        organizationEntry.memberships.push(summary);
      }

      if (teamId) {
        const organizationTeamEntry =
          organizationEntry.teams.get(teamId) ??
          (() => {
            const created = {
              teamId,
              organizationId,
              roles: new Set<string>(),
              memberships: [] as MembershipScopeSummary[],
            };
            organizationEntry.teams.set(teamId, created);
            return created;
          })();
        if (membership.scopeType === 'team') {
          organizationTeamEntry.roles.add(summary.roleLabel);
          organizationTeamEntry.memberships.push(summary);
        }
      }
    }

    if (teamId) {
      const companyTeamEntry =
        companyEntry.teams.get(teamId) ??
        (() => {
          const created = {
            teamId,
            ...(organizationId ? { organizationId } : {}),
            roles: new Set<string>(),
            memberships: [] as MembershipScopeSummary[],
          };
          companyEntry.teams.set(teamId, created);
          return created;
        })();
      if (membership.scopeType === 'team') {
        companyTeamEntry.roles.add(summary.roleLabel);
        companyTeamEntry.memberships.push(summary);
      }
    }
  }

  return Array.from(companyMap.values())
    .map(companyEntry => ({
      companyId: companyEntry.companyId,
      roles: Array.from(companyEntry.roles).sort((a, b) => a.localeCompare(b)),
      memberships: [...companyEntry.memberships].sort((a, b) => a.scopeId.localeCompare(b.scopeId)),
      organizations: Array.from(companyEntry.organizations.values())
        .map(organizationEntry => ({
          organizationId: organizationEntry.organizationId,
          roles: Array.from(organizationEntry.roles).sort((a, b) => a.localeCompare(b)),
          memberships: [...organizationEntry.memberships].sort((a, b) =>
            a.scopeId.localeCompare(b.scopeId)
          ),
          teams: Array.from(organizationEntry.teams.values())
            .map(teamEntry => ({
              teamId: teamEntry.teamId,
              ...(teamEntry.organizationId ? { organizationId: teamEntry.organizationId } : {}),
              roles: Array.from(teamEntry.roles).sort((a, b) => a.localeCompare(b)),
              memberships: [...teamEntry.memberships].sort((a, b) =>
                a.scopeId.localeCompare(b.scopeId)
              ),
            }))
            .sort((a, b) => a.teamId.localeCompare(b.teamId)),
        }))
        .sort((a, b) => a.organizationId.localeCompare(b.organizationId)),
      teams: Array.from(companyEntry.teams.values())
        .map(teamEntry => ({
          teamId: teamEntry.teamId,
          ...(teamEntry.organizationId ? { organizationId: teamEntry.organizationId } : {}),
          roles: Array.from(teamEntry.roles).sort((a, b) => a.localeCompare(b)),
          memberships: [...teamEntry.memberships].sort((a, b) =>
            a.scopeId.localeCompare(b.scopeId)
          ),
        }))
        .sort((a, b) => a.teamId.localeCompare(b.teamId)),
    }))
    .sort((a, b) => a.companyId.localeCompare(b.companyId));
};

const membershipKeyByScope = (record: {
  scopeType: ScopeType;
  scopeId: string;
  userId: string;
  role: MemberRole;
}): string =>
  `${MEMBERSHIP_SCOPE_PREFIX}${record.scopeType}:${record.scopeId}:${record.userId}:${record.role}`;

const membershipKeyByUser = (record: {
  scopeType: ScopeType;
  scopeId: string;
  userId: string;
  role: MemberRole;
}): string =>
  `${MEMBERSHIP_USER_PREFIX}${record.userId}:${record.scopeType}:${record.scopeId}:${record.role}`;

const membershipUserIndexKey = (userId: string): string =>
  `${MEMBERSHIP_USER_INDEX_PREFIX}${encodeURIComponent(userId.trim())}`;

const membershipCompanyIndexKey = (companyId: string): string =>
  `${MEMBERSHIP_COMPANY_INDEX_PREFIX}${encodeURIComponent(normalizeCompanyDomain(companyId) ?? companyId.trim())}`;

const sameMembershipIndexEntry = (left: MembershipRecord, right: MembershipRecord): boolean =>
  left.userId === right.userId &&
  left.scopeType === right.scopeType &&
  left.scopeId === right.scopeId &&
  left.role === right.role;

const upsertMembershipUserIndex = async (env: Env, membership: MembershipRecord): Promise<void> => {
  if (!membership.userId?.trim()) {
    return;
  }
  const key = membershipUserIndexKey(membership.userId);
  const raw = await env.USER_REGISTRY.get(key);
  let memberships: MembershipRecord[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { memberships?: MembershipRecord[] };
      memberships = Array.isArray(parsed.memberships) ? parsed.memberships : [];
    } catch {
      memberships = [];
    }
  }
  memberships = memberships.filter(entry => !sameMembershipIndexEntry(entry, membership));
  memberships.push(membership);
  await env.USER_REGISTRY.put(
    key,
    JSON.stringify({
      version: 1,
      userId: membership.userId,
      memberships,
      updatedAt: new Date().toISOString(),
    })
  );
};

const upsertMembershipCompanyIndex = async (
  env: Env,
  membership: MembershipRecord
): Promise<void> => {
  const companyId = normalizeCompanyDomain(membership.companyId);
  if (!companyId) {
    return;
  }
  const key = membershipCompanyIndexKey(companyId);
  const raw = await env.USER_REGISTRY.get(key);
  let memberships: MembershipRecord[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { memberships?: MembershipRecord[] };
      memberships = Array.isArray(parsed.memberships) ? parsed.memberships : [];
    } catch {
      memberships = [];
    }
  }
  memberships = memberships.filter(entry => !sameMembershipIndexEntry(entry, membership));
  memberships.push(membership);
  await env.USER_REGISTRY.put(
    key,
    JSON.stringify({
      version: 1,
      companyId,
      memberships,
      updatedAt: new Date().toISOString(),
    })
  );
};

const upsertMembershipIndexes = async (env: Env, membership: MembershipRecord): Promise<void> => {
  await Promise.all([
    upsertMembershipUserIndex(env, membership),
    upsertMembershipCompanyIndex(env, membership),
  ]);
};

const proposalKey = (proposalId: string): string => `${PROPOSAL_PREFIX}${proposalId}`;
const joinRequestKey = (requestId: string): string => `${JOIN_REQUEST_PREFIX}${requestId}`;
const joinRequestUserKey = (requestId: string, userId: string): string =>
  `${JOIN_REQUEST_USER_PREFIX}${userId}:${requestId}`;

const getCompanyDirectoryKey = (companyDomain: string): string =>
  `${AGLIT_COMPANY_DIRECTORY_PREFIX}${companyDomain}`;

const assertCompanyDomainAllowed = async (env: Env, companyDomain: string): Promise<void> => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    throw new Error('Invalid company domain.');
  }
  const existing = await env.USER_REGISTRY.get(getCompanyDirectoryKey(normalizedDomain));
  if (typeof existing !== 'string' || existing.trim().length === 0) {
    throw new Error(`Company domain ${normalizedDomain} is not allow-listed.`);
  }
};

const buildImplicitCompanyMembership = async (
  env: Env,
  user: AuthenticatedContextUser
): Promise<MembershipRecord | null> => {
  const companyId = normalizeCompanyDomain(getEmailDomain(user.email));
  if (!companyId) {
    return null;
  }
  try {
    await assertCompanyDomainAllowed(env, companyId);
  } catch {
    return null;
  }
  return {
    id: `implicit-company:${companyId}:${user.id}`,
    userId: user.id,
    userEmail: user.email,
    scopeType: 'company',
    scopeId: companyId,
    companyId,
    role: 'member',
    createdAt: '',
    updatedAt: '',
    createdByUserId: user.id,
    createdByEmail: user.email,
  };
};

const withImplicitCompanyMembership = async (
  env: Env,
  user: AuthenticatedContextUser,
  memberships: MembershipRecord[]
): Promise<MembershipRecord[]> => {
  const implicitMembership = await buildImplicitCompanyMembership(env, user);
  if (!implicitMembership) {
    return memberships;
  }
  const alreadyPresent = memberships.some(
    membership =>
      membership.scopeType === 'company' &&
      normalizeCompanyDomain(membership.companyId) === implicitMembership.companyId
  );
  return alreadyPresent ? memberships : [implicitMembership, ...memberships];
};

const normalizeJoinScopeType = (value: unknown): JoinRequestScopeType | null =>
  value === 'organization' || value === 'team' ? value : null;

const parsePositiveInt = (
  value: string | null | undefined,
  fallback: number,
  max: number
): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(parsed, max);
};

const KV_LIST_PAGE_LIMIT = 999;

const listJsonByPrefix = async <T>(env: Env, prefix: string, limit = 1000): Promise<T[]> => {
  const maxResults = Number.isFinite(limit) && limit > 0 ? Math.max(1, Math.floor(limit)) : 1000;
  const records: T[] = [];
  let cursor: string | undefined;

  while (records.length < maxResults) {
    const batchLimit = Math.min(KV_LIST_PAGE_LIMIT, maxResults - records.length);
    const listed = await env.USER_REGISTRY.list({
      prefix,
      limit: batchLimit,
      ...(cursor ? { cursor } : {}),
    });
    if (!listed.keys.length) {
      break;
    }

    const parsedRecords: Array<T | null> = await Promise.all(
      listed.keys.map(async entry => {
        const raw = await env.USER_REGISTRY.get(entry.name);
        if (!raw) {
          return null;
        }
        try {
          return JSON.parse(raw) as unknown as T;
        } catch {
          return null;
        }
      })
    );

    for (const record of parsedRecords) {
      if (record !== null) {
        records.push(record);
      }
      if (records.length >= maxResults) {
        break;
      }
    }

    if (listed.list_complete || !listed.cursor) {
      break;
    }
    cursor = listed.cursor;
  }

  return records;
};

const loadMembershipsForUser = async (env: Env, userId: string): Promise<MembershipRecord[]> => {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) {
    return [];
  }
  const indexedRaw = await env.USER_REGISTRY.get(membershipUserIndexKey(normalizedUserId));
  if (indexedRaw) {
    try {
      const parsed = JSON.parse(indexedRaw) as { memberships?: MembershipRecord[] };
      if (Array.isArray(parsed.memberships)) {
        return parsed.memberships;
      }
    } catch {
      return [];
    }
  }
  return [];
};

const listMembershipsForCompany = async (
  env: Env,
  companyId: string
): Promise<MembershipRecord[]> => {
  const normalizedCompanyId = normalizeCompanyDomain(companyId);
  if (normalizedCompanyId) {
    const indexedRaw = await env.USER_REGISTRY.get(membershipCompanyIndexKey(normalizedCompanyId));
    if (indexedRaw) {
      try {
        const parsed = JSON.parse(indexedRaw) as { memberships?: MembershipRecord[] };
        if (Array.isArray(parsed.memberships)) {
          return parsed.memberships;
        }
      } catch {
        return [];
      }
    }
  }
  return [];
};

const listJoinRequestsForUser = async (
  env: Env,
  userId: string
): Promise<MembershipJoinRequestRecord[]> => {
  const prefix = `${JOIN_REQUEST_USER_PREFIX}${userId}:`;
  return listJsonByPrefix<MembershipJoinRequestRecord>(env, prefix, 2000);
};

const listJoinRequestsForCompany = async (
  env: Env,
  companyId: string
): Promise<MembershipJoinRequestRecord[]> => {
  const all = await listJsonByPrefix<MembershipJoinRequestRecord>(env, JOIN_REQUEST_PREFIX, 10000);
  const normalizedCompanyId = normalizeCompanyDomain(companyId);
  return all.filter(request => normalizeCompanyDomain(request.companyId) === normalizedCompanyId);
};

const isAdminRole = (role: MemberRole): boolean =>
  role === 'company_admin' || role === 'organization_admin' || role === 'team_admin';

const canAccessCompany = (
  actor: AuthenticatedContextUser,
  actorMemberships: MembershipRecord[],
  companyId: string
): boolean => {
  const normalizedCompanyId = normalizeCompanyDomain(companyId);
  if (!normalizedCompanyId) {
    return false;
  }
  if (normalizeCompanyDomain(getEmailDomain(actor.email)) === normalizedCompanyId) {
    return true;
  }

  return actorMemberships.some(
    membership => normalizeCompanyDomain(membership.companyId) === normalizedCompanyId
  );
};

const roleLabel = (role: MemberRole): string => {
  if (role === 'company_admin') return 'Company Admin';
  if (role === 'organization_admin') return 'Org Admin';
  if (role === 'team_admin') return 'Team Admin';
  return 'Member';
};

const resolveActingContext = async (
  c: Context<WorkerContext>,
  authenticatedUser: AuthenticatedContextUser
): Promise<
  | {
      ok: true;
      actor: AuthenticatedContextUser;
      subject: AuthenticatedContextUser;
      memberships: MembershipRecord[];
    }
  | { ok: false; status: 403 | 404; error: string }
> => {
  const memberships = await withImplicitCompanyMembership(
    c.env,
    authenticatedUser,
    await loadMembershipsForUser(c.env, authenticatedUser.id)
  );
  return {
    ok: true,
    actor: authenticatedUser,
    subject: authenticatedUser,
    memberships,
  };
};

const resolveAuthContextActing = async (c: Context<WorkerContext>, authContext: AuthContext) => {
  if (!authContext.isImpersonating) {
    return await resolveActingContext(c, authContext.actor);
  }
  return {
    ok: true as const,
    actor: authContext.actor,
    subject: authContext.subject,
    memberships: await withImplicitCompanyMembership(
      c.env,
      authContext.subject,
      await loadMembershipsForUser(c.env, authContext.subject.id)
    ),
  };
};

// Service initialization middleware
app.use('*', async (c, next) => {
  c.set('userService', new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID));
  c.set('authService', createAuthorizationService(c.env));
  await next();
});

const requireAuth = async (c: Context<WorkerContext>, next: Next) => {
  if (c.get('authenticatedUser')) {
    await next();
    return;
  }

  const authHeader = c.req.header('Authorization') ?? c.req.header('authorization');
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? '';
  const parseCookieValue = (name: string): string | null => {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${escapedName}=([^;]*)`));
    if (!match) {
      return null;
    }
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      const trimmed = match[1].trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  };

  const bearerFromHeader =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  const accessToken =
    bearerFromHeader ||
    parseCookieValue('aglit_spoof_token') ||
    parseCookieValue('aglit_access_token') ||
    '';
  if (!accessToken) {
    return c.json({ success: false, error: 'Unauthorized' }, 401);
  }

  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

  if (accessToken.startsWith('aglit_spoof_')) {
    const spoofRecord = await authService.validateSpoofToken(accessToken);
    if (!spoofRecord) {
      return c.json({ success: false, error: 'Invalid or expired spoof token' }, 401);
    }
    const actorUser =
      (await userService.getUserByEmail(spoofRecord.actorEmail).catch(() => null)) ??
      ({
        id: spoofRecord.actorUserId,
        userId: spoofRecord.actorUserId,
        email: spoofRecord.actorEmail,
        firstName: '',
        lastName: '',
      } as const);
    const subjectUser =
      (await userService.getUserByEmail(spoofRecord.subjectEmail).catch(() => null)) ??
      ({
        id: spoofRecord.subjectUserId,
        userId: spoofRecord.subjectUserId,
        email: spoofRecord.subjectEmail,
        firstName: spoofRecord.subjectFirstName || '',
        lastName: spoofRecord.subjectLastName || '',
        picture: spoofRecord.subjectPicture,
      } as const);
    const actor: AuthenticatedContextUser = {
      id: actorUser.id,
      userId: actorUser.userId || actorUser.id,
      email: actorUser.email,
      firstName: actorUser.firstName || '',
      lastName: actorUser.lastName || '',
      ...('picture' in actorUser && typeof actorUser.picture === 'string'
        ? { picture: actorUser.picture }
        : {}),
    };
    const subject: AuthenticatedContextUser = {
      id: subjectUser.id,
      userId: subjectUser.userId || subjectUser.id,
      email: subjectUser.email,
      firstName: subjectUser.firstName || '',
      lastName: subjectUser.lastName || '',
      picture: subjectUser.picture,
    };
    c.set('authenticatedActor', actor);
    c.set('authenticatedUser', subject);
    c.set('authContext', {
      actor,
      subject,
      isImpersonating: true,
      source: 'spoof-token',
    });
    await next();
    return;
  }

  const googleUserInfo = await authService.verifyGoogleApiAccessToken(accessToken);
  if (!googleUserInfo?.email) {
    return c.json({ success: false, error: 'Invalid or expired access token' }, 401);
  }

  const policy = await accountPasskeyPolicy(c.env, googleUserInfo.email);
  if (policy.enabled)
    return c.json({ success: false, error: 'Passkey verification required. Sign in to Aglit again.' }, 401);
  const existingUser = await userService.getUserByEmail(googleUserInfo.email);
  if (!existingUser) {
    return c.json({ success: false, error: 'User account not found' }, 404);
  }
  const linkedGoogleAccount = googleUserInfo.verified_email && googleUserInfo.id && c.env.PASSKEY_STATE
    ? await userService.getUserByOAuthSubject('google', googleUserInfo.id)
    : null;
  const linkedAccountRevoked = linkedGoogleAccount && linkedGoogleAccount.email.toLowerCase() !== existingUser.email.toLowerCase() &&
    (await accountPasskeyPolicy(c.env, linkedGoogleAccount.email)).sessionAllowed === false;
  if (policy.sessionAllowed === false || linkedAccountRevoked) {
    const sessionToken = c.req.header(PUBLIC_API_REMOTE_AUTH_SESSION_HEADER) || authService.extractSessionFromCookie(cookieHeader);
    const session = sessionToken ? await authService.validateSession(sessionToken, { throwOnUnavailable: true }) : null;
    if (!session || session.userId !== existingUser.id || session.email.toLowerCase() !== existingUser.email.toLowerCase() ||
        (linkedAccountRevoked && session.userId !== linkedGoogleAccount.id)) {
      return c.json({ success: false, error: 'Sign in again to establish an account session.', code: 'account_session_required' }, 401);
    }
  }

  const authenticatedUser = {
    id: existingUser.id,
    userId: existingUser.userId || existingUser.id,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture,
  } satisfies AuthenticatedContextUser;
  c.set('authenticatedActor', authenticatedUser);
  c.set('authenticatedUser', authenticatedUser);
  c.set('authContext', {
    actor: authenticatedUser,
    subject: authenticatedUser,
    isImpersonating: false,
    source: 'oauth-token',
  });

  await next();
};

app.use('*', createDefaultDenyAuthMiddleware([], requireAuth));
app.route('/', teamAccessApp);

app.get('/me/roles', requireAuth, async c => {
  const authContext = c.get('authContext') as AuthContext;
  const acting = await resolveAuthContextActing(c, authContext);
  if (!acting.ok) {
    if (acting.status === 403) {
      return c.json({ success: false, error: acting.error }, 403);
    }
    return c.json({ success: false, error: acting.error }, 404);
  }
  const memberships = acting.memberships;
  return c.json({
    success: true,
    userEmail: acting.subject.email,
    roles: memberships.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    companies: buildCompanyStructure(memberships),
  });
});

app.get('/members', requireAuth, async c => {
  try {
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }
    const companyId = trimString(c.req.query('companyId')).toLowerCase();
    if (!companyId) {
      return c.json({ success: false, error: 'companyId is required.' }, 400);
    }

    await assertCompanyDomainAllowed(c.env, companyId);
    if (!canAccessCompany(acting.subject, acting.memberships, companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }

    const limit = parsePositiveInt(c.req.query('limit'), 25, 100);
    const cursor = parsePositiveInt(c.req.query('cursor'), 0, 1_000_000);
    const companyMemberships = await listMembershipsForCompany(c.env, companyId);

    const byUser = new Map<
      string,
      {
        userId: string;
        userEmail: string;
        roles: Set<string>;
        scopes: Array<{
          scopeType: ScopeType;
          scopeId: string;
          role: MemberRole;
          roleLabel: string;
        }>;
      }
    >();

    for (const membership of companyMemberships) {
      if (!byUser.has(membership.userId)) {
        byUser.set(membership.userId, {
          userId: membership.userId,
          userEmail: membership.userEmail,
          roles: new Set(),
          scopes: [],
        });
      }
      const row = byUser.get(membership.userId)!;
      row.roles.add(roleLabel(membership.role));
      if (!isLikelyEmail(row.userEmail) && isLikelyEmail(membership.userEmail)) {
        row.userEmail = membership.userEmail;
      }
      row.scopes.push({
        scopeType: membership.scopeType,
        scopeId: membership.scopeId,
        role: membership.role,
        roleLabel: roleLabel(membership.role),
      });
    }
    const actingCompanyMemberships = acting.memberships.filter(
      membership =>
        normalizeCompanyDomain(membership.companyId) === normalizeCompanyDomain(companyId)
    );
    if (!byUser.has(acting.subject.id)) {
      byUser.set(acting.subject.id, {
        userId: acting.subject.id,
        userEmail: acting.subject.email,
        roles: new Set(
          actingCompanyMemberships.length > 0
            ? actingCompanyMemberships.map(membership => roleLabel(membership.role))
            : [roleLabel('member')]
        ),
        scopes: actingCompanyMemberships.map(membership => ({
          scopeType: membership.scopeType,
          scopeId: membership.scopeId,
          role: membership.role,
          roleLabel: roleLabel(membership.role),
        })),
      });
    } else {
      const actingRow = byUser.get(acting.subject.id);
      if (actingRow && !isLikelyEmail(actingRow.userEmail) && isLikelyEmail(acting.subject.email)) {
        actingRow.userEmail = acting.subject.email;
      }
    }

    const users = Array.from(byUser.values())
      .map(entry => ({
        userId: entry.userId,
        userEmail: entry.userEmail,
        roles: Array.from(entry.roles.values()).sort((a, b) => a.localeCompare(b)),
        scopes: [...entry.scopes].sort((a, b) => a.scopeId.localeCompare(b.scopeId)),
      }))
      .sort((a, b) => a.userEmail.localeCompare(b.userEmail));

    const items = users.slice(cursor, cursor + limit);
    if (cursor === 0 && !items.some(entry => entry.userId === acting.subject.id)) {
      const selfEntry = users.find(entry => entry.userId === acting.subject.id) || {
        userId: acting.subject.id,
        userEmail: acting.subject.email,
        roles: [roleLabel('member')],
        scopes: [],
      };
      if (items.length >= limit && limit > 0) {
        items[items.length - 1] = selfEntry;
      } else {
        items.push(selfEntry);
      }
    }
    const itemUserIdsMissingEmail = items
      .filter(entry => !isLikelyEmail(entry.userEmail))
      .map(entry => entry.userId);
    if (itemUserIdsMissingEmail.length > 0) {
      const userService = c.get('userService') as UserInformationService;
      const lookups = await Promise.all(
        itemUserIdsMissingEmail.map(async userId => {
          try {
            const result = await userService.getUser(userId);
            if (result.user && isLikelyEmail(result.user.email)) {
              return { userId, email: result.user.email };
            }
            return null;
          } catch {
            return null;
          }
        })
      );
      for (const lookup of lookups) {
        if (!lookup) {
          continue;
        }
        const row = items.find(entry => entry.userId === lookup.userId);
        if (row) {
          row.userEmail = lookup.email;
        }
      }
    }
    const nextCursor = cursor + limit < users.length ? String(cursor + limit) : null;

    return c.json({
      success: true,
      companyId,
      users: items,
      totalCount: users.length,
      pagination: {
        limit,
        cursor: String(cursor),
        nextCursor,
      },
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list company users.',
      },
      500
    );
  }
});

app.get('/join-options', requireAuth, async c => {
  try {
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }
    const companyId = trimString(c.req.query('companyId')).toLowerCase();
    if (!companyId) {
      return c.json({ success: false, error: 'companyId is required.' }, 400);
    }

    await assertCompanyDomainAllowed(c.env, companyId);
    if (!canAccessCompany(acting.subject, acting.memberships, companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }

    const companyMemberships = await listMembershipsForCompany(c.env, companyId);
    const myMemberships = acting.memberships.filter(
      membership =>
        normalizeCompanyDomain(membership.companyId) === normalizeCompanyDomain(companyId)
    );
    const myRoles = Array.from(
      new Set(myMemberships.map(membership => roleLabel(membership.role)))
    );

    const orgMap = new Map<string, { organizationId: string; memberCount: number }>();
    const teamMap = new Map<
      string,
      { teamId: string; organizationId?: string; memberCount: number }
    >();
    for (const membership of companyMemberships) {
      const organizationId =
        membership.organizationId ||
        (membership.scopeType === 'organization' ? membership.scopeId : '');
      if (organizationId) {
        const existing = orgMap.get(organizationId);
        orgMap.set(organizationId, {
          organizationId,
          memberCount: (existing?.memberCount ?? 0) + 1,
        });
      }

      const teamId =
        membership.teamId || (membership.scopeType === 'team' ? membership.scopeId : '');
      if (teamId) {
        const existingTeam = teamMap.get(teamId);
        teamMap.set(teamId, {
          teamId,
          organizationId: membership.organizationId || existingTeam?.organizationId,
          memberCount: (existingTeam?.memberCount ?? 0) + 1,
        });
      }
    }

    const myOrganizationIds = new Set(
      myMemberships
        .map(membership => membership.organizationId || '')
        .filter(value => value.length > 0)
    );
    const myTeamIds = new Set(
      myMemberships.map(membership => membership.teamId || '').filter(value => value.length > 0)
    );

    const organizations = Array.from(orgMap.values())
      .map(entry => ({
        organizationId: entry.organizationId,
        memberCount: entry.memberCount,
        isMember: myOrganizationIds.has(entry.organizationId),
      }))
      .sort((a, b) => a.organizationId.localeCompare(b.organizationId));

    const teams = Array.from(teamMap.values())
      .map(entry => ({
        teamId: entry.teamId,
        organizationId: entry.organizationId,
        memberCount: entry.memberCount,
        isMember: myTeamIds.has(entry.teamId),
      }))
      .sort((a, b) => a.teamId.localeCompare(b.teamId));

    return c.json({
      success: true,
      companyId,
      myRoles,
      myMemberships: myMemberships.map(membership => ({
        id: membership.id,
        scopeType: membership.scopeType,
        scopeId: membership.scopeId,
        companyId: membership.companyId,
        organizationId: membership.organizationId,
        teamId: membership.teamId,
        role: membership.role,
        roleLabel: roleLabel(membership.role),
        updatedAt: membership.updatedAt,
      })),
      organizations,
      teams,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load join options.',
      },
      500
    );
  }
});

app.get('/join-requests', requireAuth, async c => {
  try {
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }
    const companyId = trimString(c.req.query('companyId')).toLowerCase();
    if (!companyId) {
      return c.json({ success: false, error: 'companyId is required.' }, 400);
    }
    await assertCompanyDomainAllowed(c.env, companyId);

    if (!canAccessCompany(acting.subject, acting.memberships, companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }

    const requests = await listJoinRequestsForUser(c.env, acting.subject.id);
    const ownRequests = requests
      .filter(
        request => normalizeCompanyDomain(request.companyId) === normalizeCompanyDomain(companyId)
      )
      .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt));
    const canReviewJoinRequests = acting.memberships.some(
      membership =>
        normalizeCompanyDomain(membership.companyId) === normalizeCompanyDomain(companyId) &&
        isAdminRole(membership.role)
    );
    const adminRequests = canReviewJoinRequests
      ? (await listJoinRequestsForCompany(c.env, companyId))
          .filter(
            request =>
              request.status === 'pending' &&
              canReviewJoinRequest(acting.subject, acting.memberships, request)
          )
          .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))
      : [];
    return c.json({
      success: true,
      userEmail: acting.subject.email,
      requests: ownRequests,
      adminRequests,
      canReviewJoinRequests,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list join requests.',
      },
      500
    );
  }
});

app.get('/join-requests/pending', requireAuth, async c => {
  try {
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }
    const companyId = trimString(c.req.query('companyId')).toLowerCase();
    if (!companyId) {
      return c.json({ success: false, error: 'companyId is required.' }, 400);
    }
    await assertCompanyDomainAllowed(c.env, companyId);
    if (!canAccessCompany(acting.subject, acting.memberships, companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }
    const hasApprovalEntitlement = acting.memberships.some(
      membership =>
        normalizeCompanyDomain(membership.companyId) === normalizeCompanyDomain(companyId) &&
        isAdminRole(membership.role)
    );
    if (!hasApprovalEntitlement) {
      return c.json({ success: false, error: 'Admin approval permission required.' }, 403);
    }

    const pendingRequests = (await listJoinRequestsForCompany(c.env, companyId))
      .filter(
        request =>
          request.status === 'pending' &&
          canReviewJoinRequest(acting.subject, acting.memberships, request)
      )
      .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt));

    return c.json({
      success: true,
      userEmail: acting.subject.email,
      requests: pendingRequests,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list pending join requests.',
      },
      500
    );
  }
});

app.post('/join-requests', requireAuth, async c => {
  try {
    const body = await c.req.json<{
      companyId?: string;
      scopeType?: JoinRequestScopeType;
      scopeId?: string;
      organizationId?: string;
    }>();
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }

    const companyId = trimString(body.companyId).toLowerCase();
    const scopeType = normalizeJoinScopeType(body.scopeType);
    const scopeId = trimString(body.scopeId);
    const organizationId = trimString(body.organizationId);
    if (!companyId || !scopeType || !scopeId) {
      return c.json(
        { success: false, error: 'companyId, scopeType, and scopeId are required.' },
        400
      );
    }
    if (scopeType === 'team' && !organizationId) {
      return c.json(
        {
          success: false,
          error: 'organizationId is required for team join requests.',
        },
        400
      );
    }

    await assertCompanyDomainAllowed(c.env, companyId);
    if (!canAccessCompany(acting.subject, acting.memberships, companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }

    const myMemberships = acting.memberships.filter(
      membership =>
        normalizeCompanyDomain(membership.companyId) === normalizeCompanyDomain(companyId)
    );
    const alreadyMember =
      scopeType === 'organization'
        ? myMemberships.some(
            membership =>
              membership.organizationId === scopeId ||
              (membership.scopeType === 'organization' && membership.scopeId === scopeId)
          )
        : myMemberships.some(
            membership =>
              membership.teamId === scopeId ||
              (membership.scopeType === 'team' && membership.scopeId === scopeId)
          );
    if (alreadyMember) {
      return c.json({ success: false, error: 'You are already a member of this scope.' }, 409);
    }

    const existingRequests = await listJoinRequestsForUser(c.env, acting.subject.id);
    const duplicatePending = existingRequests.some(
      request =>
        normalizeCompanyDomain(request.companyId) === normalizeCompanyDomain(companyId) &&
        request.scopeType === scopeType &&
        request.scopeId === scopeId &&
        request.status === 'pending'
    );
    if (duplicatePending) {
      return c.json({ success: false, error: 'A pending join request already exists.' }, 409);
    }

    const nowIso = new Date().toISOString();
    const request: MembershipJoinRequestRecord = {
      id: `joinreq_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      userId: acting.subject.id,
      userEmail: acting.subject.email,
      companyId,
      scopeType,
      scopeId,
      ...(scopeType === 'team' ? { organizationId } : {}),
      status: 'pending',
      requestedAt: nowIso,
      updatedAt: nowIso,
    };

    await Promise.all([
      c.env.USER_REGISTRY.put(joinRequestKey(request.id), JSON.stringify(request)),
      c.env.USER_REGISTRY.put(
        joinRequestUserKey(request.id, acting.subject.id),
        JSON.stringify(request)
      ),
    ]);

    return c.json({ success: true, request }, 201);
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to submit join request.',
      },
      500
    );
  }
});

app.post('/join-requests/:requestId/approve', requireAuth, async c => {
  try {
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }

    const requestId = trimString(c.req.param('requestId'));
    if (!requestId) {
      return c.json({ success: false, error: 'requestId is required.' }, 400);
    }

    const existingRaw = await c.env.USER_REGISTRY.get(joinRequestKey(requestId));
    if (!existingRaw) {
      return c.json({ success: false, error: 'Join request not found.' }, 404);
    }
    const request = JSON.parse(existingRaw) as MembershipJoinRequestRecord;
    if (request.status !== 'pending') {
      return c.json({ success: false, error: 'Only pending requests can be approved.' }, 400);
    }

    await assertCompanyDomainAllowed(c.env, request.companyId);
    if (!canAccessCompany(acting.subject, acting.memberships, request.companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }

    const approvalRole = resolveJoinRequestApprovalRole(
      acting.subject,
      acting.memberships,
      request
    );
    if (!approvalRole) {
      return c.json({ success: false, error: 'Admin approval permission required.' }, 403);
    }

    const existingMemberships = await loadMembershipsForUser(c.env, request.userId);
    const membershipExists = existingMemberships.some(membership => {
      if (
        normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(request.companyId)
      ) {
        return false;
      }
      if (request.scopeType === 'organization') {
        return (
          membership.scopeType === 'organization' &&
          membership.scopeId === request.scopeId &&
          membership.role === 'member'
        );
      }
      return (
        membership.scopeType === 'team' &&
        membership.scopeId === request.scopeId &&
        membership.role === 'member'
      );
    });

    const nowIso = new Date().toISOString();
    let grantedMembership: MembershipRecord | null = null;
    if (!membershipExists) {
      grantedMembership = {
        id: crypto.randomUUID(),
        userId: request.userId,
        userEmail: request.userEmail,
        scopeType: request.scopeType,
        scopeId: request.scopeId,
        companyId: request.companyId,
        ...(request.scopeType === 'organization'
          ? { organizationId: request.scopeId }
          : {
              organizationId: request.organizationId,
              teamId: request.scopeId,
            }),
        role: 'member',
        createdAt: nowIso,
        updatedAt: nowIso,
        createdByUserId: acting.subject.id,
        createdByEmail: acting.subject.email,
      };
      await Promise.all([
        c.env.USER_REGISTRY.put(
          membershipKeyByScope({
            scopeType: grantedMembership.scopeType,
            scopeId: grantedMembership.scopeId,
            userId: grantedMembership.userId,
            role: grantedMembership.role,
          }),
          JSON.stringify(grantedMembership)
        ),
        c.env.USER_REGISTRY.put(
          membershipKeyByUser({
            scopeType: grantedMembership.scopeType,
            scopeId: grantedMembership.scopeId,
            userId: grantedMembership.userId,
            role: grantedMembership.role,
          }),
          JSON.stringify(grantedMembership)
        ),
        upsertMembershipIndexes(c.env, grantedMembership),
      ]);
    }

    const updatedRequest: MembershipJoinRequestRecord = {
      ...request,
      status: 'approved',
      updatedAt: nowIso,
      reviewedByUserId: acting.subject.id,
      reviewedByEmail: acting.subject.email,
      reviewedByRole: approvalRole,
    };

    await Promise.all([
      c.env.USER_REGISTRY.put(joinRequestKey(request.id), JSON.stringify(updatedRequest)),
      c.env.USER_REGISTRY.put(
        joinRequestUserKey(request.id, request.userId),
        JSON.stringify(updatedRequest)
      ),
    ]);

    return c.json({ success: true, request: updatedRequest, membership: grantedMembership });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to approve join request.',
      },
      500
    );
  }
});

app.post('/join-requests/:requestId/reject', requireAuth, async c => {
  try {
    const body = await c.req.json<{ reason?: string }>().catch(() => ({}) as { reason?: string });
    const authContext = c.get('authContext') as AuthContext;
    const acting = await resolveAuthContextActing(c, authContext);
    if (!acting.ok) {
      if (acting.status === 403) {
        return c.json({ success: false, error: acting.error }, 403);
      }
      return c.json({ success: false, error: acting.error }, 404);
    }

    const requestId = trimString(c.req.param('requestId'));
    if (!requestId) {
      return c.json({ success: false, error: 'requestId is required.' }, 400);
    }

    const existingRaw = await c.env.USER_REGISTRY.get(joinRequestKey(requestId));
    if (!existingRaw) {
      return c.json({ success: false, error: 'Join request not found.' }, 404);
    }
    const request = JSON.parse(existingRaw) as MembershipJoinRequestRecord;
    if (request.status !== 'pending') {
      return c.json({ success: false, error: 'Only pending requests can be rejected.' }, 400);
    }

    await assertCompanyDomainAllowed(c.env, request.companyId);
    if (!canAccessCompany(acting.subject, acting.memberships, request.companyId)) {
      return c.json({ success: false, error: 'Not authorized for this company.' }, 403);
    }

    const approvalRole = resolveJoinRequestApprovalRole(
      acting.subject,
      acting.memberships,
      request
    );
    if (!approvalRole) {
      return c.json({ success: false, error: 'Admin rejection permission required.' }, 403);
    }

    const nowIso = new Date().toISOString();
    const reason = trimString(body.reason);
    const updatedRequest: MembershipJoinRequestRecord = {
      ...request,
      status: 'rejected',
      updatedAt: nowIso,
      reviewedByUserId: acting.subject.id,
      reviewedByEmail: acting.subject.email,
      reviewedByRole: approvalRole,
      ...(reason ? { reviewReason: reason } : {}),
    };

    await Promise.all([
      c.env.USER_REGISTRY.put(joinRequestKey(request.id), JSON.stringify(updatedRequest)),
      c.env.USER_REGISTRY.put(
        joinRequestUserKey(request.id, request.userId),
        JSON.stringify(updatedRequest)
      ),
    ]);

    return c.json({ success: true, request: updatedRequest });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reject join request.',
      },
      500
    );
  }
});

app.post('/memberships', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser;
    const actorMemberships = await loadMembershipsForUser(c.env, authenticatedUser.id);

    const body = await c.req.json<{
      userEmail?: string;
      role?: MemberRole;
      scopeType?: ScopeType;
      scopeId?: string;
      companyId?: string;
      organizationId?: string;
      teamId?: string;
    }>();

    const targetEmail = normalizeEmail(body.userEmail);
    const role = normalizeRole(body.role);
    const scopeType = normalizeScopeType(body.scopeType);

    if (!targetEmail || !role || !scopeType) {
      return c.json({ success: false, error: 'userEmail, role, and scopeType are required.' }, 400);
    }

    const normalizedScope = normalizeCompanyScopeDescriptor({
      scopeType,
      scopeId: trimString(body.scopeId),
      companyId: trimString(body.companyId),
      organizationId: trimString(body.organizationId),
      teamId: trimString(body.teamId),
    });
    if (!normalizedScope) {
      return c.json({ success: false, error: 'Invalid scope payload.' }, 400);
    }

    try {
      await assertCompanyDomainAllowed(c.env, normalizedScope.companyId);
    } catch (error) {
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
        },
        403
      );
    }

    if (
      !canManageScopedMembership(authenticatedUser, actorMemberships, {
        scopeType,
        companyId: normalizedScope.companyId,
        organizationId: normalizedScope.organizationId,
        teamId: normalizedScope.teamId,
        role,
      })
    ) {
      return c.json({ success: false, error: 'Not authorized to manage this membership.' }, 403);
    }

    const userService = c.get('userService') as UserInformationService;
    const targetUser = await userService.getUserByEmail(targetEmail);
    if (!targetUser) {
      return c.json({ success: false, error: 'Target user not found.' }, 404);
    }

    const nowIso = new Date().toISOString();
    const membership: MembershipRecord = {
      id: crypto.randomUUID(),
      userId: targetUser.id,
      userEmail: targetEmail,
      scopeType,
      scopeId: normalizedScope.scopeId,
      companyId: normalizedScope.companyId,
      ...(normalizedScope.organizationId ? { organizationId: normalizedScope.organizationId } : {}),
      ...(normalizedScope.teamId ? { teamId: normalizedScope.teamId } : {}),
      role,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdByUserId: authenticatedUser.id,
      createdByEmail: authenticatedUser.email,
    };

    const scopeKey = membershipKeyByScope({
      scopeType: membership.scopeType,
      scopeId: membership.scopeId,
      userId: membership.userId,
      role: membership.role,
    });
    const userKey = membershipKeyByUser({
      scopeType: membership.scopeType,
      scopeId: membership.scopeId,
      userId: membership.userId,
      role: membership.role,
    });

    await Promise.all([
      c.env.USER_REGISTRY.put(scopeKey, JSON.stringify(membership)),
      c.env.USER_REGISTRY.put(userKey, JSON.stringify(membership)),
      upsertMembershipIndexes(c.env, membership),
    ]);

    return c.json({ success: true, membership });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to upsert membership.',
      },
      500
    );
  }
});

app.post('/aglits/proposals', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser;
    const memberships = await loadMembershipsForUser(c.env, authenticatedUser.id);

    const body = await c.req.json<{
      workspaceId?: string;
      scopeType?: ScopeType;
      scopeId?: string;
      companyId?: string;
      organizationId?: string;
      teamId?: string;
      summary?: string;
      proposedChange?: Record<string, unknown>;
    }>();

    const workspaceId = trimString(body.workspaceId);
    const scopeType = normalizeScopeType(body.scopeType);
    const summary = trimString(body.summary);
    const proposedChange =
      body.proposedChange &&
      typeof body.proposedChange === 'object' &&
      !Array.isArray(body.proposedChange)
        ? (body.proposedChange as Record<string, unknown>)
        : null;

    if (!workspaceId || !scopeType || !summary || !proposedChange) {
      return c.json(
        {
          success: false,
          error: 'workspaceId, scopeType, summary, and proposedChange are required.',
        },
        400
      );
    }

    const normalizedScope = normalizeCompanyScopeDescriptor({
      scopeType,
      scopeId: trimString(body.scopeId),
      companyId: trimString(body.companyId),
      organizationId: trimString(body.organizationId),
      teamId: trimString(body.teamId),
    });
    if (!normalizedScope) {
      return c.json({ success: false, error: 'Invalid scope payload.' }, 400);
    }

    try {
      await assertCompanyDomainAllowed(c.env, normalizedScope.companyId);
    } catch (error) {
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
        },
        403
      );
    }

    if (!hasCompanyScopeAccess(memberships, normalizedScope)) {
      return c.json({ success: false, error: 'You are not a member of this scope.' }, 403);
    }

    const nowIso = new Date().toISOString();
    const proposal: AglitProposalRecord = {
      id: `agprop_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      workspaceId,
      scopeType,
      scopeId: normalizedScope.scopeId,
      companyId: normalizedScope.companyId,
      ...(normalizedScope.organizationId ? { organizationId: normalizedScope.organizationId } : {}),
      ...(normalizedScope.teamId ? { teamId: normalizedScope.teamId } : {}),
      summary,
      proposedChange,
      proposedByUserId: authenticatedUser.id,
      proposedByEmail: authenticatedUser.email,
      status: 'pending',
      requiredApprovalRole: resolveRequiredApprovalRole(scopeType),
      approvals: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await c.env.USER_REGISTRY.put(proposalKey(proposal.id), JSON.stringify(proposal));

    return c.json({ success: true, proposal }, 201);
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create proposal.',
      },
      500
    );
  }
});

app.get('/aglits/proposals', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser;
    const memberships = await loadMembershipsForUser(c.env, authenticatedUser.id);
    const statusFilter = trimString(c.req.query('status')).toLowerCase();

    const proposals = await listJsonByPrefix<AglitProposalRecord>(c.env, PROPOSAL_PREFIX, 2000);

    const visible = proposals.filter(proposal => {
      if (statusFilter && statusFilter !== 'all' && proposal.status !== statusFilter) {
        return false;
      }
      if (proposal.proposedByUserId === authenticatedUser.id) {
        return true;
      }
      return hasCompanyScopeAccess(memberships, {
        scopeType: proposal.scopeType,
        companyId: proposal.companyId,
        organizationId: proposal.organizationId,
        teamId: proposal.teamId,
      });
    });

    return c.json({
      success: true,
      proposals: visible.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list proposals.',
      },
      500
    );
  }
});

app.post('/aglits/proposals/:proposalId/approve', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser;
    const memberships = await loadMembershipsForUser(c.env, authenticatedUser.id);
    const proposalId = trimString(c.req.param('proposalId'));
    if (!proposalId) {
      return c.json({ success: false, error: 'proposalId is required.' }, 400);
    }

    const raw = await c.env.USER_REGISTRY.get(proposalKey(proposalId));
    if (!raw) {
      return c.json({ success: false, error: 'Proposal not found.' }, 404);
    }

    const proposal = JSON.parse(raw) as AglitProposalRecord;
    if (proposal.status !== 'pending') {
      return c.json({ success: false, error: 'Only pending proposals can be approved.' }, 400);
    }
    try {
      await assertCompanyDomainAllowed(c.env, proposal.companyId);
    } catch (error) {
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
        },
        403
      );
    }
    if (proposal.proposedByUserId === authenticatedUser.id) {
      return c.json({ success: false, error: 'Proposers cannot approve their own proposal.' }, 403);
    }

    const roleUsed = resolveApprovalRoleForScope(
      memberships,
      {
        scopeType: proposal.scopeType,
        companyId: proposal.companyId,
        organizationId: proposal.organizationId,
        teamId: proposal.teamId,
      },
      proposal.requiredApprovalRole
    );
    if (!roleUsed) {
      return c.json({ success: false, error: 'Admin approval permission required.' }, 403);
    }

    const nowIso = new Date().toISOString();
    const updated: AglitProposalRecord = {
      ...proposal,
      status: 'approved',
      approvals: [
        ...proposal.approvals,
        {
          approvedByUserId: authenticatedUser.id,
          approvedByEmail: authenticatedUser.email,
          approvedAt: nowIso,
          roleUsed,
        },
      ],
      updatedAt: nowIso,
    };

    await c.env.USER_REGISTRY.put(proposalKey(proposalId), JSON.stringify(updated));

    return c.json({ success: true, proposal: updated });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to approve proposal.',
      },
      500
    );
  }
});

app.post('/aglits/proposals/:proposalId/reject', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser;
    const memberships = await loadMembershipsForUser(c.env, authenticatedUser.id);
    const proposalId = trimString(c.req.param('proposalId'));
    if (!proposalId) {
      return c.json({ success: false, error: 'proposalId is required.' }, 400);
    }

    const body = await c.req.json<{ reason?: string }>();
    const reason = trimString(body.reason);

    const raw = await c.env.USER_REGISTRY.get(proposalKey(proposalId));
    if (!raw) {
      return c.json({ success: false, error: 'Proposal not found.' }, 404);
    }

    const proposal = JSON.parse(raw) as AglitProposalRecord;
    if (proposal.status !== 'pending') {
      return c.json({ success: false, error: 'Only pending proposals can be rejected.' }, 400);
    }
    try {
      await assertCompanyDomainAllowed(c.env, proposal.companyId);
    } catch (error) {
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
        },
        403
      );
    }

    const roleUsed = resolveApprovalRoleForScope(
      memberships,
      {
        scopeType: proposal.scopeType,
        companyId: proposal.companyId,
        organizationId: proposal.organizationId,
        teamId: proposal.teamId,
      },
      proposal.requiredApprovalRole
    );
    if (!roleUsed) {
      return c.json({ success: false, error: 'Admin rejection permission required.' }, 403);
    }

    const nowIso = new Date().toISOString();
    const updated: AglitProposalRecord = {
      ...proposal,
      status: 'rejected',
      rejection: {
        rejectedByUserId: authenticatedUser.id,
        rejectedByEmail: authenticatedUser.email,
        rejectedAt: nowIso,
        ...(reason ? { reason } : {}),
      },
      updatedAt: nowIso,
    };

    await c.env.USER_REGISTRY.put(proposalKey(proposalId), JSON.stringify(updated));

    return c.json({ success: true, proposal: updated });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reject proposal.',
      },
      500
    );
  }
});

export default app;
