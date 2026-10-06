import { Hono } from 'hono';
import type { GmailSendEnv } from './gmail-send-service';
import {
  bootstrapInvitationConversation,
  resolveInvitationConversationScope,
} from './team-access-bootstrap';
import { invitationBootstrapPolicy } from './team-access-bootstrap-policy';
import { sendGmailRawMessage, GmailSendUncertainError } from './gmail-send-service';
import {
  renderAglitTaskEmail,
  markdownToAglitEmailText,
} from '@aglit-ai/types/task-email-template';
import {
  TEAM_ACCESS_CATALOG,
  teamDefinition,
  teamForDevice,
  type TeamDefinition,
} from './team-access-catalog';
import {
  requestTeamPolicy,
  TeamPolicyError,
  type TeamAccessEnv,
  type TeamMember,
  type TeamPolicy,
  type TeamOperation,
} from './team-access-state';

type Principal = { id: string; email: string; given_name?: string; family_name?: string };
type TeamInvitationEnv = TeamAccessEnv & GmailSendEnv & { ENVIRONMENT?: string };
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
const safeName = (name: string) => name.replace(/[\r\n]/g, ' ').slice(0, 120);
const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}\[\]()<>!#]/g, '\\$&');
const base64 = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  let result = '';
  for (const byte of bytes) result += String.fromCharCode(byte);
  return btoa(result);
};
export function buildTeamWelcomeEmail(
  team: TeamDefinition,
  member: TeamMember,
  environment?: string
) {
  const name = safeName(member.inviterName || member.invitedBy || 'Your team administrator');
  const introducer = `${escapeMarkdown(name)} (${escapeMarkdown(member.invitedBy || '')})`;
  const markdown = `Hi, my name is ${escapeMarkdown(team.managerName)}. ${introducer} has hired me to help with any tasks you might have.\n\nI can handle long-running projects, manage sprints, do recurring work, and proactively help with issues that come up.\n\nReply to this email and tell me what you’d like help with, or [email me directly](mailto:${team.managerEmail}). To work with me and the rest of ${escapeMarkdown(team.teamName)} in Aglit, click **Accept invitation**. You’ll accept using this email address.`;
  const subject = `Meet ${safeName(team.managerName)}, your Aglit manager`;
  // Use the configured worker environment, never a caller-supplied Origin or Host.
  const appOrigin =
    environment?.trim().toLowerCase() === 'development'
      ? 'https://console.aglit.app'
      : 'https://console.aglit.ai';
  const acceptUrl = `${appOrigin}/?team_invite=${encodeURIComponent(team.teamId)}`;
  const html = renderAglitTaskEmail(markdown, {
    agentName: team.managerName,
    subject,
    headline: `Meet ${team.managerName}`,
    auditUrl: acceptUrl,
    auditLabel: 'Accept invitation',
    replyToEmail: team.managerEmail,
    continueConversation: true,
  });
  const text = `${markdownToAglitEmailText(markdown)}\n\nAccept invitation: ${acceptUrl}\nReply to: ${team.managerEmail}`;
  const boundary = `aglit-invite-${crypto.randomUUID()}`;
  const raw = [
    `From: =?UTF-8?B?${base64(team.managerName)}?= <${team.managerEmail}>`,
    `Reply-To: ${team.managerEmail}`,
    `To: ${member.email}`,
    `Subject: =?UTF-8?B?${base64(subject)}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return { html, text, raw, subject };
}
export async function deliverTeamInvitation(
  env: TeamInvitationEnv,
  team: TeamDefinition,
  email: string,
  value: string
) {
  const attempt = crypto.randomUUID();
  const claim = await requestTeamPolicy<{ claimed: boolean; member?: TeamMember }>(env, team, {
    action: 'claim_delivery',
    email,
    value,
    attempt,
  });
  if (!claim.claimed || !claim.member) return;
  let delivery: 'sent' | 'failed' | 'uncertain' = 'sent';
  let error: string | undefined;
  try {
    await sendGmailRawMessage(env, buildTeamWelcomeEmail(team, claim.member, env.ENVIRONMENT).raw, {
      fromEmail: team.managerEmail,
    });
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
  const team = teamForDevice(signedDevice.deviceId);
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
  for (const team of TEAM_ACCESS_CATALOG) {
    const invitation = await requestTeamPolicy(c.env, team, { action: 'mine', email: user.email });
    if (invitation) invitations.push(invitation);
  }
  return c.json({ invitations });
});
app.get('/teams/:teamId/access', async c => {
  const team = teamDefinition(c.req.param('teamId'));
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
    'add_pattern',
    'remove_pattern',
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
  const team = teamDefinition(c.req.param('teamId'));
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
  if (administrator && ['invite', 'approve_invite', 'retry_invitation'].includes(body.action)) {
    const approved = await requestTeamPolicy<TeamPolicy>(c.env, team, {
      action: 'view',
      email: user.email,
    });
    const member = approved.members.find(entry => entry.email === value);
    if (!member?.invitationId || member.status === 'revoked')
      throw new TeamPolicyError('Current invitation required', 409);
    const { createInvitationBootstrapRuntime } = await import('./remote-access/worker-app');
    await bootstrapInvitationConversation({
      actorEmail: user.email,
      team,
      scope: resolveInvitationConversationScope(team, member.email),
      policy: invitationBootstrapPolicy(c.env, team, user.email.trim().toLowerCase()),
      runtime: createInvitationBootstrapRuntime(
        c,
        team,
        member,
        buildTeamWelcomeEmail(team, member, c.env.ENVIRONMENT).text
      ),
    });
    await deliverTeamInvitation(c.env, team, user.email, value);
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
  const team = teamDefinition(c.req.param('teamId'));
  if (!team) return c.json({ error: 'Forbidden' }, 403);
  return c.json(
    await requestTeamPolicy(c.env, team, {
      action: 'accept',
      email: c.get('authenticatedUser')!.email,
    })
  );
});
export default app;
