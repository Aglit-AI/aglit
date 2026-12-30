import { Hono } from 'hono';

import { hasGmailSendCredentials, type GmailSendEnv } from './gmail-send-service';
import { teamDefinition, teamsForDevice } from './team-access-catalog';
import {
  type TeamPolicy,
  TeamPolicyError,
  requestTeamPolicy,
  requestTeamRealtimeVoicePreference,
  requestTeamTaskIds,
  type TeamTaskIdOperation,
  requestTaskSlot,
} from './team-access-state';
import { OPENAI_CODEX_REALTIME_VOICES } from '@aglit-ai/types';
import { authorizeHumanTeamAction, getTeamManagementActor } from './team-management-access';
import type { TeamNotificationMembershipEnv } from './team-notification-recipient-policy';
import type { NotificationEventEnv } from './notification-event-state';
import { mountTeamRoutes } from './team-extension';
import type { KVNamespace } from '@cloudflare/workers-types';

type Principal = { id: string; email: string; given_name?: string; family_name?: string };
export type TeamInvitationEnv = TeamNotificationMembershipEnv & GmailSendEnv & NotificationEventEnv & {
  ENVIRONMENT?: string; EMAIL_TO_USER_ID?: KVNamespace; PUSH_DEVICES?: KVNamespace;
};
type Environment = {
  Bindings: TeamInvitationEnv;
  Variables: {
    authenticatedUser?: Principal;
    managedDeviceAuth?: { deviceId: string; ownerUserId?: string; ownerEmail?: string };
    authContext?: { isImpersonating?: boolean };
  };
};

const app = new Hono<Environment>();
// Inherits the company app's consolidated default-deny authentication. Never trusts body roles/actor IDs.
app.use('*', async (c, next) => {
  if (!c.get('authenticatedUser')?.email) return c.json({ error: 'Unauthorized' }, 401);
  c.header('Cache-Control', 'private, no-store');
  await next();
});
app.onError((error, c) => (error instanceof TeamPolicyError ? undefined :
  console.error('[TeamAccess] Team request failed:', c.req.method, new URL(c.req.url).pathname,
    error instanceof Error ? error.message : String(error)),
  c.json(
    { error: error instanceof TeamPolicyError ? error.message : 'Team access storage unavailable',
      ...(error instanceof TeamPolicyError && error.code ? { code: error.code } : {}) },
    error instanceof TeamPolicyError ? error.status : 503
  ))
);

app.post('/email-access', async c => {
  const signedDevice = c.get('managedDeviceAuth');
  if (!signedDevice?.deviceId)
    return c.json({ error: 'Registered device signature required' }, 403);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (
    !body ||
    Object.keys(body).some(key => key !== 'email') ||
    typeof body.email !== 'string' ||
    body.email.length > 254
  )
    return c.json({ error: 'Invalid or unknown inputs' }, 400);
  const teams = await teamsForDevice(c.env, signedDevice.deviceId);
  if (teams.length === 0) {
    // The consolidated signature verifier binds these owner fields to the
    // current registered device. A personal computer needs no team enrollment.
    const actor = c.get('authenticatedUser');
    if (!signedDevice.ownerUserId || !signedDevice.ownerEmail || !actor ||
        actor.id !== signedDevice.ownerUserId ||
        actor.email.trim().toLowerCase() !== signedDevice.ownerEmail.trim().toLowerCase())
      return c.json({ error: 'Registered device owner required' }, 403);
    return c.json({ allowed: body.email.trim().toLowerCase() === signedDevice.ownerEmail.trim().toLowerCase() });
  }
  if (teams.length !== 1) return c.json({ error: 'Ambiguous device team policy' }, 403);
  const team = teams[0];
  const result = await requestTeamPolicy<{ authorized: boolean }>(c.env, team, {
    action: 'authorize',
    email: body.email,
    deviceId: signedDevice.deviceId,
  });
  return c.json({ allowed: result.authorized === true });
});
app.post('/teams/:teamId/autopilot-request', async c => {
  const denied = authorizeHumanTeamAction(c);
  if (denied) return denied;
  const actor = getTeamManagementActor(c)!;
  const teamId = c.req.param('teamId');
  const text = await c.req.text();
  let body: Record<string, unknown> | undefined;
  try { if (text.length <= 256) body = JSON.parse(text); } catch { /* Invalid below. */ }
  if (!body || Object.keys(body).sort().join(',') !== 'enabled,expectedRevision' ||
      typeof body.enabled !== 'boolean' || typeof body.expectedRevision !== 'number' ||
      !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0)
    return c.json({ error: 'Invalid Autopilot change' }, 400);
  const team = /^[A-Za-z0-9._:-]{1,128}$/.test(teamId) && await teamDefinition(c.env, teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  return c.json(await requestTeamPolicy(c.env, team, { action: 'request_autopilot', email: actor.email,
    expectedRevision: body.expectedRevision, autopilotEnabled: body.enabled }));
});
app.post('/teams/:teamId/task-slots', async c => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['action', 'teamConcurrencyId', 'employeeConcurrencyId', 'employeeId', 'teamMaxConcurrency', 'employeeMaxConcurrency', 'permit', 'binding', 'originalBinding', 'cursor', 'explicitLimits'].includes(key)))
    return c.json({ error: 'Invalid task slot inputs' }, 400);
  if (c.get('authContext')?.isImpersonating) return c.json({ error: 'Use your own team account' }, 403);
  const team = await teamDefinition(c.env, c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const email = c.get('authenticatedUser')!.email;
  await requestTeamPolicy(c.env, team, { action: 'view', email });
  const {explicitLimits, ...inputs} = body;
  if (explicitLimits !== undefined && explicitLimits !== true) return c.json({error:'Invalid limit mode'}, 400);
  const result = await requestTaskSlot(c.env, team, { ...inputs, email });
  // Advertise only after the authenticated slot handler has read the selected team.
  if (body.action === 'list') return c.json({...result, slotContract:'aglit.task-slots/2',
    slotEnvironment:c.env.ENVIRONMENT, slotActions:['lend_isolation','restore_isolation']});
  // Legacy schedulers require numeric receipts to release an existing permit.
  // Keep those receipts usable while the fleet updates. Never reinterpret a claim.
  if (!explicitLimits && ['configure','claim','release','available'].includes(body.action) && 'granted' in result)
    return c.json({...result, ...(body.teamConcurrencyId ? {teamMaxConcurrency:result.teamMaxConcurrency ?? 0} : {}),
      ...(body.employeeConcurrencyId ? {employeeMaxConcurrency:result.employeeMaxConcurrency ?? 0} : {})});
  return c.json(result);
});
app.post('/teams/:teamId/task-ids', async c => {
  const body = await c.req.json().catch(() => null);
  if (!body || Array.isArray(body) || !['read', 'write', 'reserve'].includes(body.action))
    return c.json({ error: 'Invalid task ID inputs' }, 400);
  if (body.action !== 'read' && c.get('authContext')?.isImpersonating)
    return c.json({ error: 'Use your own team account' }, 403);
  const team = await teamDefinition(c.env, c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const email = c.get('authenticatedUser')!.email;
  await requestTeamPolicy(c.env, team, { action: 'view', email });
  if (Object.hasOwn(body, 'email')) return c.json({ error: 'Invalid task ID inputs' }, 400);
  return c.json(await requestTeamTaskIds(c.env, team, { ...body, email } as TeamTaskIdOperation));
});
app.post('/teams/:teamId/voice-preference', async c => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (
    !body || Array.isArray(body) || typeof body.action !== 'string' ||
    !['read', 'write'].includes(String(body.action)) ||
    Object.keys(body).some(key =>
      !['action', ...(body.action === 'write' ? ['realtimeVoice'] : [])].includes(key)
    ) ||
    (body.action === 'write' && body.realtimeVoice !== null &&
      !OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === body.realtimeVoice))
  ) return c.json({ error: 'Invalid or unknown inputs' }, 400);
  if (body.action === 'write' && c.get('authContext')?.isImpersonating)
    return c.json({ error: 'Use your own team administrator account' }, 403);
  const team = await teamDefinition(c.env, c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const email = c.get('authenticatedUser')!.email;
  const access = await requestTeamPolicy<TeamPolicy & { canManage: boolean }>(c.env, team, {
    action: 'view', email,
  });
  const preference = await requestTeamRealtimeVoicePreference(c.env, team,
    body.action === 'read'
      ? { action: 'read', email }
      : { action: 'write', email, realtimeVoice: body.realtimeVoice as typeof OPENAI_CODEX_REALTIME_VOICES[number] | null }
  );
  return c.json({ realtimeVoice: preference.realtimeVoice, canManage: access.canManage === true });
});
app.get('/teams/:teamId/access', async c => {
  const team = await teamDefinition(c.env, c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  return c.json(
    { ...await requestTeamPolicy(c.env, team, {
      action: 'view',
      email: c.get('authenticatedUser')!.email,
    }), emailDeliveryAvailable: hasGmailSendCredentials(c.env) }
  );
});
mountTeamRoutes(app, 'teamAccess', {
  'GET /me/team-invitations': { invitations: [] },
  'GET /teams/:teamId/invitation': null,
  'POST /teams/:teamId/invite-link-request': null,
  'POST /teams/:teamId/access': null,
  'POST /teams/:teamId/accept': null,
  'POST /teams/:teamId/reject': null,
});
export default app;
