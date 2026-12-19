import { Hono, type Context } from 'hono';
import type { components } from '@aglit-ai/types/generated/public-api-types';

import type { GmailSendEnv } from './gmail-send-service';
import { GmailSendUncertainError, getGmailSendFromEmail, hasGmailSendCredentials, sendGmailRawMessage } from './gmail-send-service';
import {
  registeredTeamInvitationUrl,
  teamsForEmail,
  type TeamDefinition,
  teamDefinition,
  teamDefinitionForInvitation,
  teamsForDevice,
} from './team-access-catalog';
import {
  type TeamMember,
  type TeamOperation,
  type TeamPolicy,
  TeamPolicyError,
  requestTeamPolicy,
  requestTeamRealtimeVoicePreference,
  requestTeamTaskIds,
  type TeamTaskIdOperation,
} from './team-access-state';
import { isTeamInvitationUuid, isTeamRole, isTeamInviteLinkRole, OPENAI_CODEX_REALTIME_VOICES } from '@aglit-ai/types';
import { authorizeHumanTeamAction, getTeamManagementActor } from './team-management-access';
import {
  type TeamNotificationMembershipEnv,
  syncTeamNotificationMembership,
} from './team-notification-recipient-policy';
import { buildTeamWelcomeEmail } from './team-welcome-email';
import { UserInformationService } from '../core/services/user-information-service';
import { persistNotificationAuditRecord } from './notification-history-delivery';
import type { NotificationEventEnv } from './notification-event-state';
import type { KVNamespace } from '@cloudflare/workers-types';

type Principal = { id: string; email: string; given_name?: string; family_name?: string };
type TeamInvitationEnv = TeamNotificationMembershipEnv & GmailSendEnv & NotificationEventEnv & {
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
type InvitationView = components['schemas']['PublicApiTeamInvitation'];
type VerifiedInvitation = InvitationView & { administratorEmail?: string };

async function registeredDisplayName(env: TeamInvitationEnv, email: string | undefined) {
  if (!email || !env.USER_REGISTRY || !env.EMAIL_TO_USER_ID) return;
  const user = await new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID)
    .getUserByEmail(email).catch(() => null);
  return [user?.firstName?.trim(), user?.lastName?.trim()].filter(Boolean).join(' ').slice(0, 120) || undefined;
}

async function publicInvitation(env: TeamInvitationEnv, result: VerifiedInvitation): Promise<InvitationView> {
  const { administratorEmail, ...invitation } = result;
  const administratorName = await registeredDisplayName(env, administratorEmail);
  return administratorName ? { ...invitation, administratorName } : invitation;
}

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
    { error: error instanceof TeamPolicyError ? error.message : 'Team access storage unavailable' },
    error instanceof TeamPolicyError ? error.status : 503
  ))
);

export { buildTeamWelcomeEmail } from './team-welcome-email';
export async function deliverTeamInvitation(
  env: TeamInvitationEnv,
  team: TeamDefinition,
  email: string,
  value: string,
  send?: (
    member: TeamMember,
    attempt: string
  ) => Promise<{ delivery: 'sent' | 'failed' | 'uncertain'; error?: string }>
) {
  // A pending invitation is available in-app even when this installation has no mail service.
  if (!send && !hasGmailSendCredentials(env)) return null;
  const attempt = crypto.randomUUID();
  const claim = await requestTeamPolicy<{ claimed: boolean; member?: TeamMember }>(env, team, {
    action: 'claim_delivery',
    email,
    value,
    attempt,
  });
  if (!claim.claimed || !claim.member) return null;
  let delivery: 'sent' | 'failed' | 'uncertain' = 'sent';
  let error: string | undefined;
  try {
    if (send) {
      const result = await send(claim.member, attempt);
      delivery = result.delivery;
      error = result.error;
    } else {
      const senderEmail = getGmailSendFromEmail(env, '');
      if (!senderEmail) throw new Error('Public invitation sender is not configured. No device email was sent.');
      const [invitationUrl, inviterName] = await Promise.all([
        registeredTeamInvitationUrl(env, team.teamId),
        registeredDisplayName(env, claim.member.invitedBy),
      ]);
      // Use the public sender configured for verified email login.
      const member = { ...claim.member, inviterName: inviterName ?? claim.member.inviterName };
      await sendGmailRawMessage(env, buildTeamWelcomeEmail(team, member, invitationUrl, senderEmail, false).raw);
    }
  } catch (failure) {
    delivery = failure instanceof GmailSendUncertainError ? 'uncertain' : 'failed';
    error = failure instanceof Error ? failure.message : 'Invitation delivery failed';
  }
  await requestTeamPolicy(env, team, {
    action: 'finish_delivery',
    email,
    value,
    attempt,
    delivery,
    error,
  });
  if (delivery === 'sent' && env.USER_REGISTRY && env.EMAIL_TO_USER_ID) {
    // Record the actual send for existing recipient and inviter accounts only.
    // Never create an account, enroll a device or send another notification here.
    const users = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
    for (const address of new Set([claim.member.email, claim.member.invitedBy || email])) {
      try {
        const user = await users.getUserByEmail(address.trim().toLowerCase());
        if (!user) continue;
        await persistNotificationAuditRecord(env, user.id, {
          id: `team-invitation:${attempt}`, type: 'team_invitation_sent',
          title: 'Team invitation sent',
          body: `An invitation to ${team.teamName} was sent to ${claim.member.email}.`,
          createdAt: new Date().toISOString(), outcome: 'delivered', deliveredCount: 1, attempts: [],
        });
      } catch (failure) {
        // A history outage must not retry an invitation that was already emailed.
        console.warn('[Notifications] Invitation history unavailable', failure);
      }
    }
  }
  return delivery;
}
/** Invitations never contact an employee computer or start a conversation before consent. */
export async function sendApprovedTeamInvitation(c: Context, team: TeamDefinition, actorEmail: string, value: string) {
  return deliverTeamInvitation(c.env, team, actorEmail, value);
}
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
app.get('/me/team-invitations', async c => {
  const user = c.get('authenticatedUser')!;
  const invitations = [];
  for (const team of await teamsForEmail(c.env, user.email)) {
    const invitation = await requestTeamPolicy(c.env, team, { action: 'mine', email: user.email });
    if (invitation) invitations.push(invitation);
  }
  return c.json({ invitations });
});
app.get('/teams/:teamId/invitation', async c => {
  const actor = getTeamManagementActor(c);
  const teamId = c.req.param('teamId');
  const team = actor && await teamDefinitionForInvitation(c.env, teamId);
  if (!actor || !team) return c.json({ error: 'Invitation unavailable for this account' }, 403);
  const invitation = await requestTeamPolicy<VerifiedInvitation>(c.env, team, { action: 'preview_invitation', email: actor.email });
  return c.json(await publicInvitation(c.env, invitation));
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
  if (!team || team.kind === 'personal') return c.json({ error: 'Managed team required' }, 403);
  return c.json(await requestTeamPolicy(c.env, team, { action: 'request_autopilot', email: actor.email,
    expectedRevision: body.expectedRevision, autopilotEnabled: body.enabled }));
});
app.post('/teams/:teamId/invite-link-request', async c => {
  const denied = authorizeHumanTeamAction(c);
  if (denied) return denied;
  const actor = getTeamManagementActor(c);
  if (!actor) return c.json({ error: 'Use your own team administrator account' }, 403);
  const teamId = c.req.param('teamId');
  const text = await c.req.text();
  if (text.length > 160000) return c.json({ error: 'Invite-link policy too large' }, 400);
  let body: Record<string, unknown> | null;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid invite-link policy' }, 400); }
  if (!body || Object.keys(body).some(key => !['enabled', 'expectedRevision', 'patterns', 'role'].includes(key)) ||
      (body.role !== undefined && !isTeamInviteLinkRole(body.role)) ||
      typeof body.enabled !== 'boolean' || !Array.isArray(body.patterns) ||
      typeof body.expectedRevision !== 'number')
    return c.json({ error: 'Invalid invite-link policy' }, 400);
  const team = /^[A-Za-z0-9._:-]{1,128}$/.test(teamId) && await teamDefinition(c.env, teamId);
  if (!team) return c.json({ error: 'Team scope unavailable' }, 403);
  return c.json(await requestTeamPolicy(c.env, team, { action: 'request_invite_link', email: actor.email,
    inviteLink: { enabled: body.enabled, patterns: body.patterns, role: body.role, expectedRevision: body.expectedRevision },
  }));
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
app.post('/teams/:teamId/access', async c => {
  const denied = authorizeHumanTeamAction(c);
  if (denied) return denied;
  if (c.get('authContext')?.isImpersonating)
    return c.json({ error: 'Use your own team administrator account' }, 403);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const actions = [
    'invite',
    'approve_invite',
    'reject_invite',
    'revoke',
    'retry_invitation',
  ];
  if (
    !body ||
    Object.keys(body).some(key => !['action', 'value', 'reason', 'requestId', 'role'].includes(key)) ||
    (body.role !== undefined && (!isTeamRole(body.role) || !['invite', 'approve_invite'].includes(String(body.action)))) ||
    typeof body.action !== 'string' ||
    !actions.includes(body.action) ||
    typeof body.value !== 'string' ||
    !body.value.trim() ||
    body.value.length > 254 ||
    (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 2000)) ||
    (body.requestId !== undefined &&
      (typeof body.requestId !== 'string' ||
        !body.requestId.trim() ||
        body.requestId.length > 254)) ||
    (['approve_invite', 'reject_invite'].includes(String(body.action)) && !body.requestId) ||
    (body.reason !== undefined && body.action !== 'invite') ||
    (body.requestId !== undefined &&
      !['approve_invite', 'reject_invite'].includes(String(body.action)))
  )
    return c.json({ error: 'Invalid or unknown inputs' }, 400);
  const team = await teamDefinition(c.env, c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const user = c.get('authenticatedUser')!;
  const name = [user.given_name, user.family_name].filter(Boolean).join(' ') || user.email;
  const value = body.value.trim().toLowerCase();
  const before = await requestTeamPolicy<TeamPolicy>(c.env, team, {
    action: 'view',
    email: user.email,
  });
  const administrator = before.members.some(
    member =>
      member.email === user.email.trim().toLowerCase() &&
      member.status === 'accepted' &&
      member.role === 'team_admin'
  );
  await requestTeamPolicy(c.env, team, {
    action: body.action as TeamOperation['action'],
    email: user.email,
    name,
    value,
    ...(isTeamRole(body.role) ? { role: body.role } : {}),
    reason: body.reason as string | undefined,
    requestId: body.requestId as string | undefined,
  });
  if (body.action === 'revoke') await syncTeamNotificationMembership(c.env, team, value);
  if (administrator && ['invite', 'approve_invite', 'retry_invitation'].includes(body.action)) {
    await sendApprovedTeamInvitation(c, team, user.email, value);
  }
  return c.json(
    { ...await requestTeamPolicy<TeamPolicy>(c.env, team, { action: 'view', email: user.email }),
      emailDeliveryAvailable: hasGmailSendCredentials(c.env) }
  );
});
app.post('/teams/:teamId/accept', async c => {
  const denied = authorizeHumanTeamAction(c);
  if (denied) return denied;
  if (c.get('authContext')?.isImpersonating)
    return c.json({ error: 'Accept using your own invited email account' }, 403);
  // No body-selected recipient or role; scanner GETs and navigation never mutate membership.
  const text = (await c.req.text()).trim();
  let expectedRevision: number | undefined;
  // Older clients send no body. New clients bind acceptance to the policy they displayed.
  if (text) {
    try {
      const body = JSON.parse(text);
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => key !== 'expectedRevision') ||
          (body.expectedRevision !== undefined && (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0)))
        return c.json({ error: 'Invalid invitation revision' }, 400);
      expectedRevision = body.expectedRevision;
    } catch { return c.json({ error: 'Invalid invitation revision' }, 400); }
  }
  const id = c.req.param('teamId');
  const team = await (isTeamInvitationUuid(id) ? teamDefinitionForInvitation(c.env, id) : teamDefinition(c.env, id));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const result = await requestTeamPolicy<VerifiedInvitation>(c.env, team, {
    action: 'accept', expectedRevision,
    email: c.get('authenticatedUser')!.email,
    allowInviteLink: Boolean(getTeamManagementActor(c)),
  });
  await syncTeamNotificationMembership(c.env, team, c.get('authenticatedUser')!.email);
  return c.json(await publicInvitation(c.env, result));
});
app.post('/teams/:teamId/reject', async c => {
  const denied = authorizeHumanTeamAction(c);
  if (denied) return denied;
  if (c.get('authContext')?.isImpersonating)
    return c.json({ error: 'Reject using your own invited email account' }, 403);
  if ((await c.req.text()).trim()) return c.json({ error: 'Rejection takes no inputs' }, 400);
  const id = c.req.param('teamId');
  const team = await (isTeamInvitationUuid(id) ? teamDefinitionForInvitation(c.env, id) : teamDefinition(c.env, id));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const email = c.get('authenticatedUser')!.email;
  const result = await requestTeamPolicy(c.env, team, { action: 'decline', email });
  await syncTeamNotificationMembership(c.env, team, email);
  return c.json(result);
});
export default app;
