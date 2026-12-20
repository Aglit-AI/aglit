import { isAccountBrowserOrigin } from '../auth/deployment';
import type { SessionPrincipal } from '../services/authorization-service';
import { noApprovalDevicesMessage } from '@aglit-ai/runtime-api/provider/teams';
import { Hono } from 'hono';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { isTeamRole } from '@aglit-ai/types';
import { accountTeamDirectory, accountTeams, defaultAccountTeam, registeredTeamInvitationUrl, teamDefinition, type TeamDefinition } from './team-access-catalog';
import { teamEnrollmentOwner } from './team-access-catalog-shared';
import { globalRemoteDeviceKey } from './global-device-registration-key';
import {
  canAddAdminDirectly, isIndividualEmail, MAX_TEAM_POOL_ACCOUNTS, requestTeamAccountPool, requestTeamPolicy, requestTeamTaskIds, TeamPolicyError,
  defaultTeamInviteLinkPolicy, type TeamAccountPoolReference, type TeamPolicyView,
} from './team-access-state';
import type { TeamNotificationMembershipEnv } from './team-notification-recipient-policy';
import { authorizeHumanTeamAction, authorizeTeamManagementActor, getTeamManagementActor, hasHumanAccountSession } from './team-management-access';
import type { GmailSendEnv } from './gmail-send-service';
import { hasGmailSendCredentials } from './gmail-send-service';
import { setupAccountTeam } from './account-team-setup';
import { transferTeamComputer } from './team-computer-transfer';
import type { KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentities, enrolledComputerIdentity, isProjectPhoneDeviceId, type ComputerIdentityEnv } from './computer-identity';
import { createPublicKey } from 'node:crypto';
import { listActiveAccountSessions, type PasskeyEnv } from '../services/passkey-service';
import type { SessionAuthorityEnv } from '../services/session-authority';

import { manageTeamOwner, readOwnerRequest, readOwnershipRequest } from './team-ownership-transfer';

function trustedTeamOrigin(request: Request): boolean {
  const target = new URL(request.url).origin;
  const caller = request.headers.get('Origin');
  return caller === target || isAccountBrowserOrigin(target, caller ?? undefined);
}

type AccessTeam = components['schemas']['TeamManagementTeam'];
type TeamViewEnv = ComputerIdentityEnv & GmailSendEnv & Parameters<typeof registeredTeamInvitationUrl>[0];
type DeviceNameRegistration = { deviceId: string; deviceName?: string; enabled?: boolean; ownerUserId?: string };

async function readTeamDeviceNames(env: TeamViewEnv, team: TeamDefinition, deviceIds: readonly string[]) {
  const names = new Map<string, string>();
  const directory = env.SCOPED_REMOTE_DEVICES;
  if (!directory) return names;
  for (let offset = 0; offset < deviceIds.length; offset += 20) {
    await Promise.all(deviceIds.slice(offset, offset + 20).map(async deviceId => {
      const owner = teamEnrollmentOwner(team, deviceId);
      if (!owner) return;
      const row = await directory.get<DeviceNameRegistration>(globalRemoteDeviceKey(deviceId), {
        type: 'json', cacheTtlBypass: true,
      } as any).catch(() => null);
      if (row?.deviceId === deviceId && row.ownerUserId === owner && row.enabled !== false &&
          typeof row.deviceName === 'string' && row.deviceName.trim()) names.set(deviceId, row.deviceName);
    }));
  }
  return names;
}

async function inspect(env: TeamViewEnv, team: TeamDefinition, email: string, userId: string): Promise<AccessTeam> {
  // The canonical view filters member details and derives current administration.
  const policy = await requestTeamPolicy<TeamPolicyView>(env, team, { action: 'view', email });
  const deviceIds = team.deviceIds.filter(deviceId => !isProjectPhoneDeviceId(deviceId));
  const [taskIds, currentDeviceNames, ownershipRequest] = await Promise.all([
    requestTeamTaskIds(env, team, { action: 'read', email }),
    readTeamDeviceNames(env, team, deviceIds),
    team.ownerUserId ? readOwnershipRequest(env, team, { userId, email }).catch(() => null) : null,
  ]);
  const inviteLinkUrl = policy.inviteLinkEnabled ? await registeredTeamInvitationUrl(env, team.teamId) : undefined;
  return {
    companyId: team.companyId, kind: team.kind ?? 'managed', canManage: policy.canManage,
    canLeave: !policy.canManage,
    emailDeliveryAvailable: hasGmailSendCredentials(env),
    canManageDevices: policy.canManage && team.ownerUserId === userId,
    canAddAdminDirectly: policy.canManage && canAddAdminDirectly(team, email, userId),
    autopilotEnabled: policy.autopilotEnabled === true,
    ...(team.managerDeviceId ? { managerDeviceId: team.managerDeviceId } : {}),
    teamId: team.teamId, teamName: team.teamName, revision: policy.accessRevision ?? 0,
    taskIds: { prefix: taskIds.prefix, nextNumber: taskIds.nextNumber, revision: taskIds.revision },
    ...(policy.canManage ? { inviteLink: policy.inviteLink ?? defaultTeamInviteLinkPolicy } : {}),
    ...(inviteLinkUrl ? { inviteLinkUrl, inviteLinkRole: policy.inviteLinkRole } : {}),
    ...(ownershipRequest ? { ownershipRequest } : {}),
    agents: deviceIds.map(deviceId => ({ deviceId,
      name: currentDeviceNames.get(deviceId) ?? team.deviceNames?.[deviceId] ?? deviceId })),
    members: policy.members.map(member => ({ scope: 'team', isSelf: member.email === email,
      isOwner: member.email === (team.ownership?.ownerEmail ?? team.initialAdmins[0]),
      email: member.email, role: member.role, status: member.status,
      ...(member.invitedBy ? { invitedBy: member.invitedBy } : {}),
      ...(member.acceptedAt ? { acceptedAt: member.acceptedAt } : {}),
      ...(member.delivery ? { delivery: member.delivery } : {}),
    })),
  };
}

/** Consolidated human authentication; current team administrators manage invitations. */
export const teamManagementApp = new Hono<{ Bindings: TeamNotificationMembershipEnv & GmailSendEnv & PasskeyEnv & SessionAuthorityEnv & { ENVIRONMENT?: string; USER_TUNNELS?: KVNamespace } }>();
teamManagementApp.use('/api/team/*', async (c, next) => {
  const denied = authorizeTeamManagementActor(c); if (denied) return denied;
  // Enrollment is a membership-checked read. Squads and computer transfer
  // check the session in their handlers because their actions differ.
  const path = c.req.path.replace(/\/$/, '');
  if ((c.req.method === 'POST' && !['/api/team/enrollment', '/api/team/squads', '/api/team/computer-transfer'].includes(path)) ||
      path === '/api/team/sessions') {
    const humanRequired = authorizeHumanTeamAction(c);
    if (humanRequired) return humanRequired;
  }
  c.header('Cache-Control', 'private, no-store');
  return next();
});
teamManagementApp.onError((error, c) => (error instanceof TeamPolicyError ? undefined :
  console.error('[TeamAccess] Team management request failed:', c.req.method, new URL(c.req.url).pathname,
    error instanceof Error ? error.message : String(error)), c.json({ error: error instanceof TeamPolicyError ? error.message : 'Team access storage unavailable' },
  error instanceof TeamPolicyError ? error.status : 503)));
teamManagementApp.get('/api/team/owner', async c => {
  // Pending owner changes this account made or must answer, across its teams (Notifications).
  const actor = getTeamManagementActor(c)!;
  if ([...new URL(c.req.url).searchParams.keys()].length) return c.json({ error: 'Invalid owner request query' }, 400);
  const catalog = (await accountTeams(c.env, actor)).slice(0, 100);
  const requests = [];
  for (let start = 0; start < catalog.length; start += 5) {
    const results = await Promise.allSettled(catalog.slice(start, start + 5).map(team => readOwnershipRequest(c.env, team, actor)));
    for (const result of results) if (result.status === 'fulfilled' && result.value) requests.push(result.value);
  }
  return c.json({ requests });
});
teamManagementApp.post('/api/team/owner', async c => {
  if (!trustedTeamOrigin(c.req.raw)) return c.json({ error: 'Same-origin owner change required' }, 403);
  const text = await c.req.text();
  if (text.length > 4096) return c.json({ error: 'Owner change too large' }, 400);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid owner change' }, 400); }
  return c.json(await manageTeamOwner(c.env, getTeamManagementActor(c)!, readOwnerRequest(body)));
});
teamManagementApp.post('/api/team/computer-transfer', async c => {
  if (!trustedTeamOrigin(c.req.raw)) return c.json({ error: 'Same-origin computer transfer required' }, 403);
  const text = await c.req.text();
  if (text.length > 12000) return c.json({ error: 'Transfer request too large' }, 400);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid computer transfer' }, 400); }
  const input = body as { action?: unknown; deviceId?: unknown } | null;
  const context = (c as import('hono').Context).get('authContext') as {
    source?: string; principal?: SessionPrincipal;
  };
  // A computer may request transfer of itself with its existing signing key.
  // Only the source owner's personal sign-in can approve and change ownership.
  const principal = context.principal;
  const ownRequest = input?.action === 'request' && context.source === 'session' &&
    typeof principal === 'object' && input.deviceId === principal.computerId;
  if (!ownRequest) {
    const denied = authorizeHumanTeamAction(c);
    if (denied) return denied;
  }
  try {
    return c.json(await transferTeamComputer(c.env, getTeamManagementActor(c)!, body));
  } catch (error) {
    if (!(error instanceof TeamPolicyError)) {
      const message = error instanceof Error ? error.message : '';
      const category = message === 'Invalid team directory operation' ? 'directory-operation-unavailable'
        : message === 'Invalid computer transfer directory result' ? 'directory-result'
        : message === 'Computer registration unavailable' ? 'device-bindings'
        : message === 'Account team directory unavailable' ? 'directory-binding'
        : /does not implement|is not a function/i.test(message) ? 'rpc-method'
        : /no such table|no such column/i.test(message) ? 'missing-table-or-column'
        : /sqlite|sql storage|sql syntax|sql database/i.test(message) ? 'sqlite'
        : /transaction|savepoint/i.test(message) ? 'transaction'
        : /durable.object|actor.generation|rpc/i.test(message) ? 'durable-object'
        : 'unexpected';
      console.error('[Computer transfer] Storage error category:', category);
    }
    throw error;
  }
});
teamManagementApp.post('/api/team/setup', async c => {
  const auth = (c as import('hono').Context).get('authContext') as { source?: string } | undefined;
  if (auth?.source === 'session' && !trustedTeamOrigin(c.req.raw))
    return c.json({ error: 'Same-origin team setup required' }, 403);
  const text = await c.req.text();
  if (text.length > 16384) return c.json({ error: 'Team setup too large' }, 400);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid team setup' }, 400); }
  const actor = getTeamManagementActor(c)!;
  const team = await setupAccountTeam(c.env, actor, body);
  return c.json(await inspect(c.env, team, actor.email, actor.userId));
});
teamManagementApp.get('/api/team/access', async c => {
  const actor = getTeamManagementActor(c)!;
  const catalog = await accountTeams(c.env, actor);
  const defaultTeam = await defaultAccountTeam(c.env, actor, catalog);
  if (catalog.length > 100) return c.json({ error: 'Team catalog exceeds access-page limit' }, 503);
  const teams: AccessTeam[] = []; let partial = false;
  // Three bounded team reads at a time, independently authorized; no permission cache.
  for (let start = 0; start < catalog.length; start += 3) {
    const batch = catalog.slice(start, start + 3);
    const results = await Promise.allSettled(batch.map(team => inspect(c.env, team, actor.email, actor.userId)));
    results.forEach(result => {
      if (result.status === 'fulfilled') teams.push({ ...result.value,
        kind: result.value.teamId === defaultTeam?.teamId ? 'personal' : 'managed',
      });
      else if (!(result.reason instanceof TeamPolicyError && result.reason.status === 403)) partial = true;
    });
  }
  const humanSession = hasHumanAccountSession(c);
  return c.json({
    humanSession,
    teams: humanSession ? teams : teams.map(({ inviteLink: _inviteLink, ...team }) =>
      ({ ...team, canManage: false, canManageDevices: false, canAddAdminDirectly: false, canLeave: false })),
    partial,
    coverage: 'account_teams' as const,
  });
});
const validTeamPoolIdentity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const validTeamPoolRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function readTeamPoolReferences(value: unknown): TeamAccountPoolReference[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_TEAM_POOL_ACCOUNTS) return;
  const accounts: TeamAccountPoolReference[] = [];
  const keys = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Object.keys(item).sort().join(',') !== 'connectionId,deviceId' ||
        !validTeamPoolIdentity(item.deviceId) || typeof item.connectionId !== 'string' ||
        !/^local:(?!pool:|team-pool:)[A-Za-z0-9._:-]{1,180}$/.test(item.connectionId)) return;
    const key = JSON.stringify([item.deviceId, item.connectionId]);
    if (keys.has(key)) return;
    keys.add(key);
    accounts.push({ deviceId: item.deviceId, connectionId: item.connectionId });
  }
  return accounts;
}

teamManagementApp.get('/api/team/account-pool', async c => {
  const params = new URL(c.req.url).searchParams;
  const teamId = params.get('teamId');
  if (!validTeamPoolIdentity(teamId) || [...params.keys()].length !== 1)
    return c.json({ error: 'Invalid team account pool selector' }, 400);
  const team = await teamDefinition(c.env, teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  const { email } = getTeamManagementActor(c)!;
  return c.json(await requestTeamAccountPool(c.env, team, { action: 'read', email }));
});

// Accepted team administrators see every accepted member's active sign-ins. Session identifiers stay
// private: an administrator can see, not revoke, another member's sign-ins.
teamManagementApp.get('/api/team/sessions', async c => {
  const params = new URL(c.req.url).searchParams;
  const teamId = params.get('teamId');
  if (!validTeamPoolIdentity(teamId) || [...params.keys()].length !== 1)
    return c.json({ error: 'Invalid team selector' }, 400);
  const context = c as import('hono').Context;
  if ((context.get('authContext') as { isImpersonating?: boolean } | undefined)?.isImpersonating)
    return c.json({ error: 'Use your own team administrator account' }, 403);
  const team = await teamDefinition(c.env, teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  const { email } = getTeamManagementActor(c)!;
  const policy = await requestTeamPolicy<TeamPolicyView>(c.env, team, { action: 'view', email });
  if (!policy.canManage) return c.json({ error: 'Accepted team administrator required' }, 403);
  const authService = context.get('authService') as
    { sessionIsRevoked(sessionId: string, options: { throwOnUnavailable: true }): Promise<boolean> } | undefined;
  const emails = [...new Set(policy.members.filter(member => member.status === 'accepted')
    .map(member => member.email.trim().toLowerCase()))];
  const members = await Promise.all(emails.map(async memberEmail => {
    try {
      const observed = await listActiveAccountSessions(c.env, memberEmail);
      const live = await Promise.all(observed.map(async entry =>
        authService && await authService.sessionIsRevoked(entry.sessionId, { throwOnUnavailable: true }) ? null : entry));
      const sessions = live.filter(entry => entry !== null)
        // Least privilege: administrators see where and how a member is signed in, never session ids or IP addresses.
        .map(({ createdAt, lastActivityAt, app, platform, deviceName, approximateLocation }) =>
          ({ createdAt, lastActivityAt, app, platform, deviceName, approximateLocation }))
        .sort((left, right) => (right.lastActivityAt ?? '').localeCompare(left.lastActivityAt ?? ''));
      return { email: memberEmail, available: true, sessions };
    } catch {
      return { email: memberEmail, available: false, sessions: [] };
    }
  }));
  return c.json({ members });
});

teamManagementApp.post('/api/team/account-pool', async c => {
  const origin = c.req.header('Origin');
  const auth = (c as import('hono').Context).get('authContext') as { source?: string } | undefined;
  if ((origin || auth?.source === 'session') && !trustedTeamOrigin(c.req.raw))
    return c.json({ error: 'Same-origin team account pool update required' }, 403);
  const text = await c.req.text();
  if (text.length > 49152) return c.json({ error: 'Team account pool update too large' }, 400);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid team account pool update' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return c.json({ error: 'Invalid team account pool update' }, 400);
  const { teamId, expectedRevision, deviceId, sourceRevision } = body;
  const importing = body.action === 'import';
  const keys = Object.keys(body).sort().join(',');
  const accounts = readTeamPoolReferences(body.accounts);
  if (!validTeamPoolIdentity(teamId) || !validTeamPoolRevision(expectedRevision) || !accounts ||
      keys !== (importing ? 'accounts,action,deviceId,expectedRevision,sourceRevision,teamId' : 'accounts,expectedRevision,teamId'))
    return c.json({ error: 'Invalid team account pool update' }, 400);

  const actor = getTeamManagementActor(c)!;
  const team = await teamDefinition(c.env, teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  const access = await requestTeamPolicy<TeamPolicyView>(c.env, team, { action: 'view', email: actor.email });
  if (!access.canManage) return c.json({ error: 'Accepted team administrator required' }, 403);
  if (importing && (!validTeamPoolIdentity(deviceId) || !validTeamPoolRevision(sourceRevision) ||
      !accounts.length || accounts.some(account => account.deviceId !== deviceId)))
    return c.json({ error: 'Import requires accounts from one original computer' }, 400);
  if (importing && team.ownerUserId !== actor.userId)
    return c.json({ error: 'Original computer owner required for account pool import' }, 403);
  const devices = [...new Set(accounts.map(account => account.deviceId))];
  if (devices.some(id => !team.deviceIds.includes(id)))
    return c.json({ error: 'Pool accounts must belong to current team computers' }, 409);
  for (let start = 0; start < devices.length; start += 8) {
    const enrolled = await enrolledComputerIdentities(c.env, devices.slice(start, start + 8), { requireEnabled: true });
    if (enrolled.some(identity => !identity || identity.ownerUserId !== teamEnrollmentOwner(team, identity.deviceId)))
      return c.json({ error: 'Pool accounts require an enrolled team computer' }, 403);
  }
  const operation = importing
    ? { action: 'import' as const, deviceId: deviceId as string, sourceRevision: sourceRevision as number }
    : { action: 'replace' as const };
  return c.json(await requestTeamAccountPool(c.env, team, { ...operation, email: actor.email, expectedRevision, accounts }));
});

teamManagementApp.post('/api/team/enrollment', async c => {
  if (!trustedTeamOrigin(c.req.raw)) return c.json({ error: 'Same-origin enrollment required' }, 403);
  const text = await c.req.text();
  if (text.length > 512) return c.json({ error: 'Invalid enrollment selector' }, 400);
  const body = JSON.parse(text) as { teamId?: unknown };
  if (!body || Object.keys(body).join(',') !== 'teamId' || typeof body.teamId !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(body.teamId)) return c.json({ error: 'Invalid enrollment selector' }, 400);
  const actor = getTeamManagementActor(c)!;
  const team = await teamDefinition(c.env, body.teamId);
  if (!team || team.deviceIds.length > 50) return c.json({ error: 'Team unavailable' }, 403);
  const membership = await requestTeamPolicy<{ status: string } | null>(c.env, team,
    { action: 'mine', email: actor.email });
  if (membership?.status !== 'accepted') return c.json({ error: 'Accepted team membership required' }, 403);
  const computers: { deviceId: string; publicKey: string }[] = [];
  for (let offset = 0; offset < team.deviceIds.length; offset += 4) {
    const identities = await enrolledComputerIdentities(c.env, team.deviceIds.slice(offset, offset + 4), { requireEnabled: true });
    for (const identity of identities) {
      // This endpoint discovers candidates for client pairing. Native devices authenticate
      // the actual issuer and enforce the approved roster for security changes.
      if (!identity || identity.ownerUserId !== teamEnrollmentOwner(team, identity.deviceId)) continue;
      computers.push({ deviceId: identity.deviceId, publicKey: createPublicKey(identity.publicKey)
        .export({ type: 'spki', format: 'der' }).toString('base64') });
    }
  }
  if (!computers.length) return c.json({ error: noApprovalDevicesMessage }, 503);
  return c.json({ proposal: { teamId: team.teamId, requestId: crypto.randomUUID(), computers },
    computerNames: team.deviceNames ?? {} });
});
teamManagementApp.post('/api/team/retire', async c => {
  if (!trustedTeamOrigin(c.req.raw))
    return c.json({ error: 'Same-origin team deletion required' }, 403);
  const text = await c.req.text();
  if (text.length > 512) return c.json({ error: 'Invalid team deletion' }, 400);
  let body: {teamId?: unknown; expectedRevision?: unknown};
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid team deletion' }, 400); }
  if (!body || Object.keys(body).sort().join(',') !== 'expectedRevision,teamId' ||
      !validTeamPoolIdentity(body.teamId) || !validTeamPoolRevision(body.expectedRevision))
    return c.json({ error: 'Invalid team deletion' }, 400);
  const actor = getTeamManagementActor(c)!;
  const team = await teamDefinition(c.env, body.teamId);
  if (team) {
    await requestTeamPolicy(c.env, team, { action: 'retire', email: actor.email, actorUserId: actor.userId, expectedRevision: body.expectedRevision });
    await accountTeamDirectory(c.env, { action: 'retire', teamId: team.teamId, actor });
  }
  return c.json({ teamId: body.teamId, status: 'absent' as const });
});
teamManagementApp.post('/api/team/squads', async c => {
  if (!trustedTeamOrigin(c.req.raw)) return c.json({ error: 'Same-origin squad management required' }, 403);
  const text = await c.req.text();
  if (text.length > 28000) return c.json({ error: 'Squad update too large' }, 400);
  let body: Record<string, unknown> | null;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid squad request' }, 400); }
  const action = body?.action;
  if (!body || !['list_squads', 'save_squad', 'delete_squad'].some(value => value === action) ||
      typeof body.teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.teamId) ||
      Object.keys(body).some(key => !['action', 'teamId', ...(action === 'list_squads' ? [] :
        ['expectedRevision', 'squadId', ...(action === 'save_squad' ? ['name', 'memberEmails'] : [])])].includes(key)) ||
      (action !== 'list_squads' && (!Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0)) ||
      (body.squadId !== undefined && (typeof body.squadId !== 'string' || !/^[0-9a-f-]{36}$/.test(body.squadId))))
    return c.json({ error: 'Invalid squad request' }, 400);
  const actor = getTeamManagementActor(c)!;
  const team = await teamDefinition(c.env, body.teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  if (action === 'save_squad' || action === 'delete_squad') {
    const denied = authorizeHumanTeamAction(c);
    if (denied) return denied;
    await requestTeamPolicy(c.env, team, {
      action,
      email: actor.email,
      expectedRevision: Number(body.expectedRevision),
      squadId: body.squadId as string | undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
      memberEmails: Array.isArray(body.memberEmails) ? body.memberEmails : undefined,
    });
  }
  return c.json(await requestTeamPolicy(c.env, team, { action: 'list_squads', email: actor.email }));
});
teamManagementApp.post('/api/team/membership', async c => {
  const origin = c.req.header('Origin');
  const auth = (c as import('hono').Context).get('authContext') as { source?: string };
  if ((origin || auth.source === 'session') && !trustedTeamOrigin(c.req.raw))
    return c.json({ error: 'Same-origin membership change required' }, 403);
  const text = await c.req.text();
  if (text.length > 1024) return c.json({ error: 'Invalid membership change' }, 400);
  let body: Record<string, unknown> | null;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid membership change' }, 400); }
  if (!body || Object.keys(body).sort().join(',') !== 'action,expectedRevision,teamId' ||
      (body.action !== 'leave' && body.action !== 'decline') ||
      typeof body.teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.teamId) ||
      !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0)
    return c.json({ error: 'Invalid membership change' }, 400);
  const actor = getTeamManagementActor(c)!;
  const team = await teamDefinition(c.env, body.teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  await requestTeamPolicy(c.env, team, { action: body.action, email: actor.email, expectedRevision: Number(body.expectedRevision) });
  const { syncTeamNotificationMembership } = await import('./team-notification-recipient-policy');
  await syncTeamNotificationMembership(c.env, team, actor.email);
  return c.json({ teamId: team.teamId, status: 'revoked' });
});
teamManagementApp.post('/api/team/access', async c => {
  if (!trustedTeamOrigin(c.req.raw)) return c.json({ error: 'Same-origin access update required' }, 403);
  const text = await c.req.text();
  if (text.length > 4096) return c.json({ error: 'Access update too large' }, 400);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid access update' }, 400); }
  const actor = getTeamManagementActor(c)!;
  if (body?.action === 'rename_team') {
    const { teamId, teamName, expectedTeamName } = body;
    if (Object.keys(body).sort().join(',') !== 'action,expectedTeamName,teamId,teamName' ||
        !validTeamPoolIdentity(teamId) || typeof teamName !== 'string' || !teamName.trim() ||
        teamName.length > 120 || /[\x00-\x1f\x7f]/.test(teamName) ||
        typeof expectedTeamName !== 'string' || !expectedTeamName || expectedTeamName.length > 120)
      return c.json({ error: 'Enter a valid team name.' }, 400);
    const team = await teamDefinition(c.env, teamId);
    if (!team || team.ownerUserId !== actor.userId)
      return c.json({ error: 'Only the team owner can rename it.' }, 403);
    const policy = await requestTeamPolicy<TeamPolicyView>(c.env, team, { action: 'view', email: actor.email });
    if (!policy.canManage) return c.json({ error: 'Accepted team administrator required' }, 403);
    const [renamed] = await accountTeamDirectory(c.env, { action: 'rename', actor, teamId, teamName, expectedTeamName });
    if (!renamed) return c.json({ error: 'That name is already in use or the team name changed. Refresh Teams and try again.' }, 409);
    return c.json(await inspect(c.env, renamed, actor.email, actor.userId));
  }
  if (body?.action === 'move_device') {
    const fields = ['action', 'sourceTeamId', 'teamId', 'deviceId'];
    const { sourceTeamId, teamId, deviceId } = body;
    const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
    if (Object.keys(body).length !== fields.length || fields.some(field => !Object.hasOwn(body, field)) ||
        !validId(sourceTeamId) || !validId(teamId) || !validId(deviceId) || sourceTeamId === teamId)
      return c.json({ error: 'Invalid or unknown computer move inputs' }, 400);
    const [source, target, identity, registration] = await Promise.all([
      teamDefinition(c.env, sourceTeamId), teamDefinition(c.env, teamId),
      enrolledComputerIdentity(c.env, deviceId, { requireEnabled: true }),
      c.env.USER_TUNNELS?.get<{ devices?: Array<{ deviceId: string; agentEmailBoxes?: Array<{ employeeId?: string }> }> }>(actor.userId, 'json'),
    ]);
    if (source?.ownerUserId !== actor.userId || target?.ownerUserId !== actor.userId || identity?.ownerUserId !== actor.userId)
      return c.json({ error: 'Account-owned teams and enrolled computer required' }, 403);
    const policies = await Promise.all([source, target].map(team =>
      requestTeamPolicy<TeamPolicyView>(c.env, team, { action: 'view', email: actor.email })));
    if (policies.some(policy => !policy.canManage))
      return c.json({ error: 'Current administration of both teams required' }, 403);
    const employees = new Set(registration?.devices?.find(device => device.deviceId === deviceId)?.agentEmailBoxes
      ?.map(box => box.employeeId).filter(validId));
    const employeeId = employees.size === 1 ? employees.values().next().value : undefined;
    const [moved] = await accountTeamDirectory(c.env, { action: 'move_device', actor, sourceTeamId, teamId, deviceId, employeeId });
    if (!moved) return c.json({ error: 'Computer assignment changed or this computer cannot move. Refresh both teams.' }, 409);
    return c.json(await inspect(c.env, moved, actor.email, actor.userId));
  }
  if (body?.action === 'locate_device' || body?.action === 'bring_in_device') {
    // A team owner may see and take in a computer enrolled by an accepted member of their team,
    // wherever it is held, without the holding team's owner. The enrolling account stays its owner.
    const { teamId, deviceId } = body;
    const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
    if (Object.keys(body).sort().join(',') !== 'action,deviceId,teamId' || !validId(teamId) || !validId(deviceId))
      return c.json({ error: 'Enter a valid computer ID.' }, 400);
    const computerId = deviceId.trim().toLowerCase();
    const [target, identity] = await Promise.all([teamDefinition(c.env, teamId),
      enrolledComputerIdentity(c.env, computerId, { requireEnabled: true })]);
    if (!target || target.ownerUserId !== actor.userId)
      return c.json({ error: 'Only the team owner can bring in a computer.' }, 403);
    const policy = await requestTeamPolicy<TeamPolicyView>(c.env, target, { action: 'view', email: actor.email });
    if (!policy.canManage) return c.json({ error: 'Accepted team administrator required' }, 403);
    const enrolledBy = identity?.ownerEmail?.trim().toLowerCase();
    if (!identity || (identity.ownerUserId !== actor.userId && !(enrolledBy && policy.members.some(member =>
        member.status === 'accepted' && member.email.trim().toLowerCase() === enrolledBy))))
      return c.json({ error: 'No computer with that ID is enrolled by an accepted member of this team.' }, 404);
    const [registration, holding] = await Promise.all([
      c.env.USER_TUNNELS?.get<{ devices?: Array<{ deviceId: string; deviceName?: string; employeeId?: string; agentEmailBoxes?: Array<{ employeeId?: string }> }> }>(identity.ownerUserId, 'json'),
      accountTeamDirectory(c.env, { action: 'device', deviceId: computerId }),
    ]);
    const device = registration?.devices?.find(entry => entry.deviceId === computerId);
    const current = holding.length === 1 ? holding[0] : undefined;
    const deviceName = current?.deviceNames?.[computerId] ?? device?.deviceName ?? computerId;
    if (body.action === 'locate_device') {
      return c.json({ deviceId: computerId, deviceName, enrolledBy: enrolledBy ?? actor.email,
        currentTeam: current ? { teamId: current.teamId, teamName: current.teamName, managedByThisComputer: current.managerDeviceId === computerId } : null,
        inThisTeam: current?.teamId === target.teamId });
    }
    const employees = new Set(device?.agentEmailBoxes?.map(box => box.employeeId).filter(validId));
    const employeeId = device?.employeeId ?? (employees.size === 1 ? employees.values().next().value : undefined);
    const [moved] = await accountTeamDirectory(c.env, { action: 'bring_in_device', actor, teamId, enrollmentOwnerUserId: identity.ownerUserId,
      device: { deviceId: computerId, deviceName, ...(employeeId ? { employeeId } : {}) } });
    if (!moved) return c.json({ error: 'This computer manages its current team, is already here, or its team changed. Refresh and try again.' }, 409);
    return c.json(await inspect(c.env, moved, actor.email, actor.userId));
  }
  const allowed = ((body?.action === 'set_role' || body?.action === 'invite') && isTeamRole(body.role)) ||
    (body?.action === 'add_admin' && body.role === 'team_admin')
    ? ['action', 'teamId', 'expectedRevision', 'email', 'role']
    : ['invite', 'resend_invitation', 'retry_invitation', 'revoke'].includes(String(body?.action))
      ? ['action', 'teamId', 'expectedRevision', 'email'] : [];
  if (!body || Array.isArray(body) || typeof body !== 'object' || !allowed.length ||
      Object.keys(body).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(body, key)) ||
      typeof body.teamId !== 'string' || body.teamId.length > 128 ||
      !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0 ||
      typeof body.email !== 'string' || !isIndividualEmail(body.email.trim().toLowerCase()))
    return c.json({ error: 'Invalid or unknown inputs' }, 400);
  const team = await teamDefinition(c.env, body.teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  // Read permission never authorizes writes; the durable policy rechecks admin membership.
  await requestTeamPolicy(c.env, team, { action: body.action as 'invite' | 'add_admin' | 'resend_invitation' | 'retry_invitation' | 'revoke' | 'set_role',
    email: actor.email, expectedRevision: body.expectedRevision as number,
    value: (body.email as string).trim().toLowerCase(),
    ...(body.action === 'add_admin' ? { actorUserId: actor.userId } : {}),
    ...(isTeamRole(body.role) ? { role: body.role } : {}),
  });
  let invitationWarning: string | undefined;
  if (body.action === 'invite' || body.action === 'resend_invitation' || body.action === 'retry_invitation') {
    try {
      const { deliverTeamInvitation } = await import('./team-access-worker');
      const delivery = await deliverTeamInvitation(c.env, team, actor.email, (body.email as string).trim().toLowerCase());
      if (delivery === 'failed') invitationWarning = 'The invitation email was not sent. Check the sender configuration, then use Resend.';
      if (delivery === 'uncertain') invitationWarning = 'Email delivery is uncertain. Refresh before using Resend to avoid duplicate emails.';
    } catch {
      invitationWarning = 'Invitation saved, but email delivery could not finish. Refresh to check its status before trying again.';
    }
  }
  if (body.action === 'revoke' || body.action === 'add_admin') {
    const { syncTeamNotificationMembership } = await import('./team-notification-recipient-policy');
    await syncTeamNotificationMembership(c.env, team, (body.email as string).trim().toLowerCase());
  }
  return c.json({ ...await inspect(c.env, team, actor.email, actor.userId), ...(invitationWarning ? { invitationWarning } : {}) });
});
