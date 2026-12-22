// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Team administration routes that need a second person: owner changes, members' sign-ins, squads and membership.
import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import { isTeamRole } from '@aglit-ai/types';
import { invitedAccount } from '../../../../../packages/public-api/src/core/services/user-information-service';
import { listActiveAccountSessions } from '../../../../../packages/public-api/src/services/passkey-service';
import type { TeamDirectoryActor } from '../../../../../packages/public-api/src/worker/account-team-directory';
import { accountTeams, teamDefinition, type TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import { isIndividualEmail, requestTeamPolicy, type TeamPolicyView } from '../../../../../packages/public-api/src/worker/team-access-state';
import type { TeamRoutes } from '../../../../../packages/public-api/src/worker/team-extension';
import { authorizeHumanTeamAction, getTeamManagementActor } from '../../../../../packages/public-api/src/worker/team-management-access';
import { inspectTeam, trustedTeamOrigin, validTeamPoolIdentity, type TeamViewEnv } from '../../../../../packages/public-api/src/worker/team-management-worker';
import { syncTeamNotificationMembership } from '../notifications';
import { manageTeamOwner, readOwnerRequest, readOwnershipRequest } from '../ownership/transfer';
import { deliverTeamInvitation } from './invitations';
import { registeredTeamInvitationUrl } from './links';

/** Invited rows checked for an account in one view; the rest are shown without the line. */
const MAX_ACCOUNT_STATE_LOOKUPS = 25;
type AccountLookupEnv = { EMAIL_TO_USER_ID?: KVNamespace; TEAM_ACCESS_STATE?: DurableObjectNamespace };

/**
 * Which invited people already have an Aglit identity, so the roster can say so.
 *
 * `active` is an account that has been signed into; `invited` is the identity reserved
 * for the address when the invitation was sent, which carries no access until that
 * person accepts. Administrators only: it tells the reader whether an address is in use.
 */
async function memberAccountStates(env: TeamViewEnv, policy: TeamPolicyView) {
  const { EMAIL_TO_USER_ID: directory, TEAM_ACCESS_STATE: accounts } = env as TeamViewEnv & AccountLookupEnv;
  const invited = policy.members.filter(member => member.status === 'pending').map(member => member.email);
  if (!policy.canManage || !invited.length || !directory || !accounts) return undefined;
  const states: Record<string, 'invited' | 'active'> = {};
  const pending = invited.slice(0, MAX_ACCOUNT_STATE_LOOKUPS);
  for (let start = 0; start < pending.length; start += 5) {
    await Promise.all(pending.slice(start, start + 5).map(async email => {
      // A missing answer leaves the row without the line; it never claims there is no account.
      const state = await (async () => await directory.get(email, 'text')
        ? 'active' as const
        : await invitedAccount(accounts, email) ? 'invited' as const : undefined)().catch(() => undefined);
      if (state) states[email] = state;
    }));
  }
  return Object.keys(states).length ? states : undefined;
}

/** The people part of one team's management view. */
export async function teamDetails(env: TeamViewEnv, team: TeamDefinition, actor: TeamDirectoryActor, policy: TeamPolicyView) {
  const [ownershipRequest, inviteLinkUrl, memberAccounts] = await Promise.all([
    team.ownerUserId ? readOwnershipRequest(env, team, actor).catch(() => null) : null,
    policy.inviteLinkEnabled ? registeredTeamInvitationUrl(env, team.teamId) : undefined,
    memberAccountStates(env, policy),
  ]);
  return {
    ...(inviteLinkUrl ? { inviteLinkUrl, inviteLinkRole: policy.inviteLinkRole } : {}),
    ...(ownershipRequest ? { ownershipRequest } : {}),
    ...(memberAccounts ? { memberAccounts } : {}),
  };
}

/** A team owner may take in a computer that an accepted member of the team enrolled. */
export const enrolledByMember = (policy: TeamPolicyView, ownerEmail: string | undefined) =>
  Boolean(ownerEmail && policy.members.some(member =>
    member.status === 'accepted' && member.email.trim().toLowerCase() === ownerEmail));

/** `POST /api/team/access` actions that add, change or remove a person. */
export async function changePerson(c: Context<any>, body: Record<string, unknown>, actor: TeamDirectoryActor): Promise<Response> {
  const allowed = (body?.action === 'set_role' || body?.action === 'invite') && isTeamRole(body.role)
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
  await requestTeamPolicy(c.env, team, { action: body.action as 'invite' | 'resend_invitation' | 'retry_invitation' | 'revoke' | 'set_role',
    email: actor.email, expectedRevision: body.expectedRevision as number,
    value: (body.email as string).trim().toLowerCase(),
    ...(isTeamRole(body.role) ? { role: body.role } : {}),
  });
  let invitationWarning: string | undefined;
  if (body.action === 'invite' || body.action === 'resend_invitation' || body.action === 'retry_invitation') {
    try {
      const delivery = await deliverTeamInvitation(c.env, team, actor.email, (body.email as string).trim().toLowerCase());
      if (delivery === 'failed') invitationWarning = 'The invitation email was not sent. Check the sender configuration, then use Resend.';
      if (delivery === 'uncertain') invitationWarning = 'Email delivery is uncertain. Refresh before using Resend to avoid duplicate emails.';
    } catch {
      invitationWarning = 'Invitation saved, but email delivery could not finish. Refresh to check its status before trying again.';
    }
  }
  if (body.action === 'revoke') {
    await syncTeamNotificationMembership(c.env, team, (body.email as string).trim().toLowerCase());
  }
  return c.json({ ...await inspectTeam(c.env, team, actor.email, actor.userId), ...(invitationWarning ? { invitationWarning } : {}) });
}

export const managementRoutes = {
  'GET /api/team/owner': async (c: Context<any, '/api/team/owner'>) => {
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
  },
  'POST /api/team/owner': async (c: Context<any, '/api/team/owner'>) => {
    if (!trustedTeamOrigin(c.req.raw)) return c.json({ error: 'Same-origin owner change required' }, 403);
    const text = await c.req.text();
    if (text.length > 4096) return c.json({ error: 'Owner change too large' }, 400);
    let body: unknown;
    try { body = JSON.parse(text); } catch { return c.json({ error: 'Invalid owner change' }, 400); }
    return c.json(await manageTeamOwner(c.env, getTeamManagementActor(c)!, readOwnerRequest(body)));
  },
  // Accepted team administrators see every accepted member's active sign-ins. Session identifiers stay
  // private: an administrator can see, not revoke, another member's sign-ins.
  'GET /api/team/sessions': async (c: Context<any, '/api/team/sessions'>) => {
    const params = new URL(c.req.url).searchParams;
    const teamId = params.get('teamId');
    if (!validTeamPoolIdentity(teamId) || [...params.keys()].length !== 1)
      return c.json({ error: 'Invalid team selector' }, 400);
    const context = c as Context;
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
  },

  'POST /api/team/squads': async (c: Context<any, '/api/team/squads'>) => {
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
  },
  'POST /api/team/membership': async (c: Context<any, '/api/team/membership'>) => {
    const origin = c.req.header('Origin');
    const auth = (c as Context).get('authContext') as { source?: string };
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
    await syncTeamNotificationMembership(c.env, team, actor.email);
    return c.json({ teamId: team.teamId, status: 'revoked' });
  },
} satisfies TeamRoutes;
