import { Hono } from 'hono';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
import { TEAM_ACCESS_CATALOG, type TeamDefinition } from './team-access-catalog';
import { requestTeamPolicy, TeamPolicyError, type TeamAccessEnv, type TeamPolicy } from './team-access-state';
import { legacyMigrationPreview, isIndividualEmail } from './team-access-migration';
import type { TeamNotificationMembershipEnv } from './team-notification-recipient-policy';
import { authorizeTeamManagementActor } from './team-management-access';
import { teamManagementShell } from './team-management-shell';
import { renderStandaloneSignIn } from './standalone-site-login';

const devices = normalizeManagedDeviceRegistry(registry);
type AccessTeam = components['schemas']['TeamManagementTeam'];
async function inspect(env: TeamAccessEnv, team: TeamDefinition, email: string): Promise<AccessTeam> {
  // Authorize current accepted admin membership before projecting any team metadata.
  const policy = await requestTeamPolicy<TeamPolicy>(env, team, { action: 'inspect_access', email });
  return {
    teamId: team.teamId, teamName: team.teamName, workspaceId: team.workspaceId, workspaceName: team.workspaceName, revision: policy.accessRevision ?? 0,
    agents: team.deviceIds.map(deviceId => ({ deviceId,
      name: devices.find(device => device.deviceId === deviceId)?.deviceName ?? deviceId })),
    members: policy.members.map(member => ({ scope: Object.hasOwn(member, 'legacyAccess') ? 'legacy' : 'team', email: member.email, role: member.role, status: member.status,
      ...(member.invitedBy ? { invitedBy: member.invitedBy } : {}),
      ...(member.acceptedAt ? { acceptedAt: member.acceptedAt } : {}),
      ...(member.delivery ? { delivery: member.delivery } : {}),
    })),
    migration: legacyMigrationPreview(policy, team),
  };
}

/** Consolidated human auth; every policy read and write requires actual team-admin membership. */
export const teamManagementApp = new Hono<{ Bindings: TeamNotificationMembershipEnv }>();
teamManagementApp.use('/api/team/access', async (c, next) => {
  const denied = authorizeTeamManagementActor(c); if (denied) return denied;
  c.header('Cache-Control', 'private, no-store');
  return next();
});
teamManagementApp.onError((error, c) => c.json({ error: error instanceof TeamPolicyError ? error.message : 'Team access storage unavailable' },
  error instanceof TeamPolicyError ? error.status : 503));
teamManagementApp.get('/api/team/access', async c => {
  const actor = (c.get('authContext' as never) as { actor: { email: string } }).actor.email;
  if (TEAM_ACCESS_CATALOG.length > 100) return c.json({ error: 'Team catalog exceeds access-page limit' }, 503);
  const teams: AccessTeam[] = []; let partial = false;
  // Three bounded team reads at a time, independently authorized; no permission cache.
  for (let start = 0; start < TEAM_ACCESS_CATALOG.length; start += 3) {
    const batch = TEAM_ACCESS_CATALOG.slice(start, start + 3);
    const results = await Promise.allSettled(batch.map(team => inspect(c.env, team, actor)));
    results.forEach(result => {
      if (result.status === 'fulfilled') teams.push(result.value);
      else if (!(result.reason instanceof TeamPolicyError && result.reason.status === 403)) partial = true;
    });
  }
  return c.json({ teams, partial, coverage: 'managed_teams' as const });
});
teamManagementApp.post('/api/team/access', async c => {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json({ error: 'Same-origin access update required' }, 403);
  const text = await c.req.text();
  if (text.length > 4096) return c.json({ error: 'Access update too large' }, 400);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid access update' }, 400); }
  const allowed = ['invite', 'retry_invitation'].includes(String(body?.action)) ? ['action', 'teamId', 'expectedRevision', 'email'] :
    body?.action === 'revoke' ? ['action', 'teamId', 'expectedRevision', 'email'] :
    body?.action === 'migrate_legacy' ? ['action', 'teamId', 'expectedRevision'] : [];
  if (!body || Array.isArray(body) || typeof body !== 'object' || !allowed.length ||
      Object.keys(body).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(body, key)) ||
      typeof body.teamId !== 'string' || body.teamId.length > 128 ||
      !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0 ||
      (body.action !== 'migrate_legacy' && (typeof body.email !== 'string' || !isIndividualEmail(body.email.trim().toLowerCase()))))
    return c.json({ error: 'Invalid or unknown inputs' }, 400);
  const matches = TEAM_ACCESS_CATALOG.filter(team => team.teamId === body.teamId);
  if (matches.length !== 1) return c.json({ error: 'Team scope unavailable or ambiguous' }, 403);
  const team = matches[0];
  const actor = (c.get('authContext' as never) as { actor: { email: string } }).actor.email;
  await requestTeamPolicy(c.env, team, { action: body.action as 'invite' | 'retry_invitation' | 'revoke' | 'migrate_legacy',
    email: actor, expectedRevision: body.expectedRevision as number,
    ...(body.action !== 'migrate_legacy' ? { value: (body.email as string).trim().toLowerCase() } : {}),
  });
  let invitationWarning: string | undefined;
  if (body.action === 'invite' || body.action === 'retry_invitation') {
    try {
      const { sendApprovedTeamInvitation } = await import('./team-access-worker');
      await sendApprovedTeamInvitation(c, team, actor, (body.email as string).trim().toLowerCase());
    } catch {
      invitationWarning = 'Invitation saved, but the welcome or email flow could not finish. Check delivery status and retry when the team manager is available.';
    }
  }
  if (body.action === 'revoke') {
    const { syncTeamNotificationMembership } = await import('./team-notification-recipient-policy');
    await syncTeamNotificationMembership(c.env, team, (body.email as string).trim().toLowerCase());
  }
  return c.json({ ...await inspect(c.env, team, actor), ...(invitationWarning ? { invitationWarning } : {}) });
});

function renderTeamManagement(c: import('hono').Context) {
  const nonce = crypto.randomUUID();
  c.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  c.header('Cache-Control', 'private, no-store');
  return c.html(teamManagementShell(nonce));
}
teamManagementApp.get('/team', renderTeamManagement);
teamManagementApp.get('/team/login', c => renderStandaloneSignIn(c,'Team','/'));
teamManagementApp.use('*', async (c, next) => {
  if (new URL(c.req.url).hostname === 'team.aglit.ai' && c.req.method === 'GET' && ['/', '/access'].includes(c.req.path)) return renderTeamManagement(c);
  return next();
});
