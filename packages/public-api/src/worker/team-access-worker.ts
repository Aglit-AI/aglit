import { Hono, type Context } from 'hono';

import type { GmailSendEnv } from './gmail-send-service';
import { GmailSendUncertainError, getGmailSendFromEmail, sendGmailRawMessage } from './gmail-send-service';
import {
  bootstrapInvitationConversation,
  resolveInvitationConversationScope,
} from './team-access-bootstrap';
import { invitationBootstrapPolicy } from './team-access-bootstrap-policy';
import {
  teamsForEmail,
  type TeamDefinition,
  teamDefinition,
  teamForDevice,
} from './team-access-catalog';
import {
  type TeamMember,
  type TeamOperation,
  type TeamPolicy,
  TeamPolicyError,
  requestTeamPolicy,
  requestTeamRealtimeVoicePreference,
} from './team-access-state';
import { OPENAI_CODEX_REALTIME_VOICES } from '@aglit-ai/types';
import {
  type TeamNotificationMembershipEnv,
  syncTeamNotificationMembership,
} from './team-notification-recipient-policy';
import { buildTeamWelcomeEmail } from './team-welcome-email';

type Principal = { id: string; email: string; given_name?: string; family_name?: string };
type TeamInvitationEnv = TeamNotificationMembershipEnv & GmailSendEnv & { ENVIRONMENT?: string };
type Environment = {
  Bindings: TeamInvitationEnv;
  Variables: {
    authenticatedUser?: Principal;
    managedDeviceAuth?: { deviceId: string };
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
app.onError((error, c) =>
  c.json(
    { error: error instanceof TeamPolicyError ? error.message : 'Team access storage unavailable' },
    error instanceof TeamPolicyError ? error.status : 503
  )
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
      const senderEmail = getGmailSendFromEmail(env, team.managerEmail);
      await sendGmailRawMessage(
        env,
        buildTeamWelcomeEmail(team, claim.member, env.ENVIRONMENT, senderEmail).raw,
        {
          fromEmail: senderEmail,
        }
      );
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
  return delivery;
}
/** Welcome-chat flow for invitations sent through the ordinary team settings API. */
export async function sendApprovedTeamInvitation(c: Context, team: TeamDefinition, actorEmail: string, value: string) {
  const approved = await requestTeamPolicy<TeamPolicy>(c.env, team, {
    action: 'view',
    email: actorEmail,
  });
  const member = approved.members.find(entry => entry.email === value);
  if (!member?.invitationId || member.status === 'revoked')
    throw new TeamPolicyError('Current invitation required', 409);
  const { createInvitationBootstrapRuntime } = await import('./remote-access/worker-app');
  const runtime = createInvitationBootstrapRuntime(
    c,
    team,
    member,
    buildTeamWelcomeEmail(team, member, c.env.ENVIRONMENT).text
  );
  await bootstrapInvitationConversation({
    actorEmail,
    team,
    scope: resolveInvitationConversationScope(team, member.email),
    policy: invitationBootstrapPolicy(c.env, team, actorEmail.trim().toLowerCase()),
    runtime,
  });
  await deliverTeamInvitation(c.env, team, actorEmail, value, async (claimedMember, attempt) => {
    if (!claimedMember.conversation?.sessionId || !runtime.deliverEmail)
      throw new TeamPolicyError('Invitation sender runtime unavailable', 409);
    return runtime.deliverEmail(
      resolveInvitationConversationScope(team, claimedMember.email),
      claimedMember.conversation.sessionId,
      attempt
    );
  });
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
  const team = await teamForDevice(c.env, signedDevice.deviceId);
  if (!team) return c.json({ error: 'Device has no team policy' }, 403);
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
    await requestTeamPolicy(c.env, team, {
      action: 'view',
      email: c.get('authenticatedUser')!.email,
    })
  );
});
app.post('/teams/:teamId/access', async c => {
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
    Object.keys(body).some(key => !['action', 'value', 'reason', 'requestId'].includes(key)) ||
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
    reason: body.reason as string | undefined,
    requestId: body.requestId as string | undefined,
  });
  if (body.action === 'revoke') await syncTeamNotificationMembership(c.env, team, value);
  if (administrator && ['invite', 'approve_invite', 'retry_invitation'].includes(body.action)) {
    await sendApprovedTeamInvitation(c, team, user.email, value);
  }
  return c.json(
    await requestTeamPolicy<TeamPolicy>(c.env, team, { action: 'view', email: user.email })
  );
});
app.post('/teams/:teamId/accept', async c => {
  if (c.get('authContext')?.isImpersonating)
    return c.json({ error: 'Accept using your own invited email account' }, 403);
  // No body-selected recipient or role; scanner GETs and navigation never mutate membership.
  if ((await c.req.text()).trim()) return c.json({ error: 'Acceptance takes no inputs' }, 400);
  const team = await teamDefinition(c.env, c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  const result = await requestTeamPolicy(c.env, team, {
    action: 'accept',
    email: c.get('authenticatedUser')!.email,
  });
  await syncTeamNotificationMembership(c.env, team, c.get('authenticatedUser')!.email);
  return c.json(result);
});
export default app;
