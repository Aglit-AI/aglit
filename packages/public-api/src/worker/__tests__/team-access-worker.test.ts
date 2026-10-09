import type { DurableObjectState } from '@cloudflare/workers-types';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Hono } from 'hono';

import { sendGmailRawMessage } from '../gmail-send-service';
import { TEAM_ACCESS_CATALOG } from '../team-access-catalog';
import { TeamAccessState } from '../team-access-state';
import app, { buildTeamWelcomeEmail } from '../team-access-worker';
import { notificationMembershipKey } from '../team-notification-recipient-policy';
import { createInMemoryKV } from './helpers/in-memory-kv';

jest.mock('../gmail-send-service', () => ({
  sendGmailRawMessage: jest.fn(async () => ({ delivery: 'gmail-service-account' })),
  GmailSendUncertainError: class extends Error {},
}));
jest.mock('../remote-access/worker-app', () => ({
  createInvitationBootstrapRuntime: jest.fn((c: any, team: any, member: any) => {
    let persisted: any = null;
    return {
      authorizeTarget: async () => undefined,
      deliverEmail: async () => {
        await sendGmailRawMessage(
          c.env,
          buildTeamWelcomeEmail(team, member, c.env.ENVIRONMENT).raw,
          {
            fromEmail: team.managerEmail,
          }
        );
        return { delivery: 'sent' };
      },
      preparePersistedChat: async (scope: any, reservation: any) => {
        persisted = {
          ...scope,
          sessionId: reservation.sessionId,
          taskId: 'canonical-task',
          ticketId: 'AGLI-1',
          welcomeReady: true,
          welcomeClientMessageId: 'invitation:' + reservation.invitationId,
        };
      },
      readPersistedChat: async () => persisted,
      executeChat: async () => {
        throw new Error('No inference');
      },
    };
  }),
}));
const team = TEAM_ACCESS_CATALOG.find(entry => entry.teamId === 'demo-team')!;
let membershipKV = createInMemoryKV();
const states = new Map<string, TeamAccessState>();
const namespace = {
  idFromName: (name: string) => name,
  get: (name: string) => {
    if (!states.has(name)) {
      const values = new Map<string, unknown>();
      states.set(
        name,
        new TeamAccessState({
          storage: {
            transaction: async (callback: (store: unknown) => unknown) =>
              callback({
                get: async (key: string) => structuredClone(values.get(key)),
                put: async (key: string, value: unknown) => values.set(key, structuredClone(value)),
              }),
          },
        } as unknown as DurableObjectState)
      );
    }
    return {
      updateInvitationConversation: async (team: any, operation: any) => ({
        ok: true,
        conversation: await states.get(name)!.updateInvitationConversation(team, operation),
      }),
      fetch: (url: string, init: RequestInit) => states.get(name)!.fetch(new Request(url, init)),
    };
  },
};
const harness = new Hono();
harness.use('*', async (c, next) => {
  const email = c.req.header('x-test-authenticated-email');
  if (email)
    c.set(
      'authenticatedUser' as never,
      { id: 'verified-user', email, given_name: 'Allen' } as never
    );
  if (c.req.header('x-test-impersonation'))
    c.set('authContext' as never, { isImpersonating: true } as never);
  await next();
});
harness.route('/', app);
const request = (
  path: string,
  email?: string,
  body?: unknown,
  headers = {},
  environment: { ENVIRONMENT?: string } = {}
) =>
  harness.request(
    path,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(email ? { 'x-test-authenticated-email': email } : {}), ...headers },
      ...(body !== undefined ? { body: body === null ? '' : JSON.stringify(body) } : {}),
    },
    { TEAM_ACCESS_STATE: namespace, USER_REGISTRY: membershipKV, ...environment }
  );
beforeEach(() => {
  states.clear();
  membershipKV = createInMemoryKV();
  jest.clearAllMocks();
});
describe('team invitation HTTP boundary', () => {
  it('limits roster privacy to Demo teams while keeping member invitations subject to admin review', async () => {
    const squad = TEAM_ACCESS_CATALOG.find(entry => entry.teamId === 'aglit-squad')!;
    expect(team.isDemo).toBe(true);
    expect(squad.isDemo).toBe(false);
    for (const target of [team, squad]) {
      const route = `/teams/${target.teamId}/access`;
      await request(route, target.initialAdmins[0], {
        action: 'invite',
        value: 'member@example.net',
      });
      await request(`/teams/${target.teamId}/accept`, 'member@example.net', null);
      const admin = (await (await request(route, target.initialAdmins[0])).json()) as any;
      expect(admin.canViewMembers).toBe(true);
      expect(admin.members).toHaveLength(2);
      jest.clearAllMocks();
      const view = (await (await request(route, 'member@example.net')).json()) as any;
      expect(view.canViewMembers).toBe(!target.isDemo);
      expect(view.members).toEqual(
        target.isDemo
          ? []
          : admin.members.map(({ email, role, status }: any) => ({ email, role, status }))
      );
      expect(view.patterns).toEqual([]);
      const requested = await request(route, 'member@example.net', {
        action: 'invite',
        value: 'requested@example.net',
        reason: 'Customer collaboration',
      });
      expect(requested.status).toBe(200);
      const pending = (await requested.json()) as any;
      expect(pending.invitationRequests[0].status).toBe('pending');
      expect(sendGmailRawMessage).not.toHaveBeenCalled();
      expect(
        (
          await request(route, 'member@example.net', {
            action: 'approve_invite',
            value: 'requested@example.net',
            requestId: pending.invitationRequests[0].id,
          })
        ).status
      ).toBe(403);
    }
  });
  it.each([
    ['development', 'https://console.aglit.app'],
    ['production', 'https://console.aglit.ai'],
    [undefined, 'https://console.aglit.ai'],
  ])('keeps the delivered acceptance link in the %s environment', async (environment, origin) => {
    const response = await request(
      `/teams/${team.teamId}/access`,
      team.initialAdmins[0],
      { action: 'invite', value: 'allen+test@aglit.ai' },
      { Origin: 'https://untrusted.example' },
      { ENVIRONMENT: environment }
    );
    expect(response.status).toBe(200);
    expect(sendGmailRawMessage).toHaveBeenCalledTimes(1);
    const raw = jest.mocked(sendGmailRawMessage).mock.calls[0][1];
    const bodies = [
      ...raw.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=]+)\r\n/g),
    ].map(match => Buffer.from(match[1], 'base64').toString('utf8'));
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toContain(`${origin}/?team_invite=demo-team`);
      expect(body).not.toContain('untrusted.example');
    }
  });
  it('requires ordinary member reason and approval before any invitation, welcome or access', async () => {
    const route = `/teams/${team.teamId}/access`;
    const memberEmail = 'member@example.net';
    await request(route, team.initialAdmins[0], { action: 'invite', value: memberEmail });
    await request(`/teams/${team.teamId}/accept`, memberEmail, null);
    jest.clearAllMocks();
    for (const reason of [undefined, '', ' \n\t ']) {
      const result = await request(route, memberEmail, {
        action: 'invite',
        value: 'requested@example.net',
        ...(reason === undefined ? {} : { reason }),
      });
      expect(result.status).toBe(400);
    }
    const first = await request(route, memberEmail, {
      action: 'invite',
      value: 'requested@example.net',
      reason: '  Collaborates on our customer project.  ',
    });
    expect(first.status).toBe(200);
    const own = (await first.json()) as any;
    expect(own).toMatchObject({ canManage: false, canApprove: false, members: [], patterns: [] });
    expect(own.invitationRequests).toHaveLength(1);
    expect(own.invitationRequests[0].reason).toBe('Collaborates on our customer project.');
    const id = own.invitationRequests[0].id;
    const duplicate = await request(route, memberEmail, {
      action: 'invite',
      value: 'requested@example.net',
      reason: 'Same request',
    });
    expect(((await duplicate.json()) as any).invitationRequests[0].id).toBe(id);
    expect(sendGmailRawMessage).not.toHaveBeenCalled();
    expect(
      (await request(`/teams/${team.teamId}/accept`, 'requested@example.net', null)).status
    ).toBe(403);
    expect(
      (
        await request(route, memberEmail, {
          action: 'approve_invite',
          value: 'requested@example.net',
          requestId: id,
        })
      ).status
    ).toBe(403);
    const administrator = await request(route, team.initialAdmins[0]);
    const adminView = (await administrator.json()) as any;
    expect(adminView.invitationRequests[0]).toMatchObject({
      id,
      requestedBy: memberEmail,
      reason: 'Collaborates on our customer project.',
      status: 'pending',
    });
    expect(adminView.members.some((entry: any) => entry.email === 'requested@example.net')).toBe(
      false
    );
    const approved = await request(route, team.initialAdmins[0], {
      action: 'approve_invite',
      value: 'requested@example.net',
      requestId: id,
    });
    expect(approved.status).toBe(200);
    expect(sendGmailRawMessage).toHaveBeenCalledTimes(1);
    await request(route, team.initialAdmins[0], {
      action: 'approve_invite',
      value: 'requested@example.net',
      requestId: id,
    });
    expect(sendGmailRawMessage).toHaveBeenCalledTimes(1);
    const repeatedRequest = await request(route, memberEmail, {
      action: 'invite',
      value: 'requested@example.net',
      reason: 'Repeat after approval',
    });
    expect(((await repeatedRequest.json()) as any).invitationRequests).toHaveLength(1);
    expect(
      (await request(`/teams/${team.teamId}/accept`, 'requested@example.net', null)).status
    ).toBe(200);
  });
  it('keeps request reasons private and rejects cross-team, claimed authority and conflicting decisions', async () => {
    const route = `/teams/${team.teamId}/access`;
    for (const email of ['member@example.net', 'other@example.net']) {
      await request(route, team.initialAdmins[0], { action: 'invite', value: email });
      await request(`/teams/${team.teamId}/accept`, email, null);
    }
    jest.clearAllMocks();
    const result = await request(route, 'member@example.net', {
      action: 'invite',
      value: 'request@example.net',
      reason: 'Needs project collaboration.',
    });
    const id = ((await result.json()) as any).invitationRequests[0].id;
    expect(
      ((await (await request(route, 'other@example.net')).json()) as any).invitationRequests
    ).toEqual([]);
    const otherTeam = TEAM_ACCESS_CATALOG.find(entry => entry.teamId !== team.teamId)!;
    expect(
      (
        await request(`/teams/${otherTeam.teamId}/access`, 'member@example.net', {
          action: 'approve_invite',
          value: 'request@example.net',
          requestId: id,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(route, 'member@example.net', {
          action: 'invite',
          value: 'request@example.net',
          reason: 'Valid',
          role: 'team_admin',
        })
      ).status
    ).toBe(400);
    expect(
      (
        await request(route, team.initialAdmins[0], {
          action: 'reject_invite',
          value: 'request@example.net',
          requestId: id,
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request(route, team.initialAdmins[0], {
          action: 'approve_invite',
          value: 'request@example.net',
          requestId: id,
        })
      ).status
    ).toBe(409);
    expect(sendGmailRawMessage).not.toHaveBeenCalled();
  });
  it('denies unauthenticated/nonadmin access and unknown input before storage or email effects', async () => {
    expect((await request(`/teams/${team.teamId}/access`)).status).toBe(401);
    expect(states.size).toBe(0);
    expect((await request(`/teams/${team.teamId}/access`, 'outsider@example.com')).status).toBe(
      403
    );
    const response = await request(`/teams/${team.teamId}/access`, team.initialAdmins[0], {
      action: 'invite',
      value: 'new@example.net',
      role: 'team_admin',
    });
    expect(response.status).toBe(400);
    expect(sendGmailRawMessage).not.toHaveBeenCalled();
    const impersonated = await request(
      `/teams/${team.teamId}/access`,
      team.initialAdmins[0],
      { action: 'invite', value: 'new@example.net' },
      { 'x-test-impersonation': '1' }
    );
    expect(impersonated.status).toBe(403);
  });
  it('sends one manager-alias welcome, leaves access pending, and accepts only the authenticated invitee on POST', async () => {
    const route = `/teams/${team.teamId}/access`;
    const first = await request(route, team.initialAdmins[0], {
      action: 'invite',
      value: 'new@example.net',
    });
    expect(first.status).toBe(200);
    expect(sendGmailRawMessage).toHaveBeenCalledTimes(1);
    const args = jest.mocked(sendGmailRawMessage).mock.calls[0];
    expect(args[1]).toContain('Reply-To: milly@aglit.ai');
    expect(args[2]).toEqual({ fromEmail: 'milly@aglit.ai' });
    expect(await first.json()).toMatchObject({
      members: expect.arrayContaining([
        expect.objectContaining({ email: 'new@example.net', status: 'pending', delivery: 'sent' }),
      ]),
    });
    await request(route, team.initialAdmins[0], { action: 'invite', value: 'new@example.net' });
    expect(sendGmailRawMessage).toHaveBeenCalledTimes(1);
    expect((await request(`/teams/${team.teamId}/accept`, 'new@example.net')).status).toBe(404);
    expect(
      (await request(`/teams/${team.teamId}/accept`, 'outsider@example.net', null)).status
    ).toBe(403);
    expect(
      (
        await request(`/teams/${team.teamId}/accept`, 'new@example.net', {
          email: 'outsider@example.net',
        })
      ).status
    ).toBe(400);
    const accepted = await request(`/teams/${team.teamId}/accept`, 'new@example.net', null);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ status: 'accepted' });
    const key = notificationMembershipKey(team, 'new@example.net');
    expect(await membershipKV.get(key, 'json')).toMatchObject({
      status: 'accepted',
      email: 'new@example.net',
    });
    const memberView = await request(route, 'new@example.net');
    expect(memberView.status).toBe(200);
    expect(await memberView.json()).toMatchObject({ canManage: false, members: [], patterns: [] });
    const revoked = await request(route, team.initialAdmins[0], {
      action: 'revoke',
      value: 'new@example.net',
    });
    expect(revoked.status).toBe(200);
    expect(await membershipKV.get(key)).toBeNull();
  });
  it('shows failed alias delivery without granting membership or masking failure', async () => {
    jest.mocked(sendGmailRawMessage).mockRejectedValueOnce(new Error('Alias not verified'));
    const response = await request(`/teams/${team.teamId}/access`, team.initialAdmins[0], {
      action: 'invite',
      value: 'new@example.net',
    });
    expect(await response.json()).toMatchObject({
      members: expect.arrayContaining([
        expect.objectContaining({
          email: 'new@example.net',
          status: 'pending',
          delivery: 'failed',
          deliveryError: 'Alias not verified',
        }),
      ]),
    });
  });
  it('reuses the branded template, inviter identity, acceptance CTA and manager conversation address', () => {
    const welcome = buildTeamWelcomeEmail(team, {
      email: 'new@example.net',
      status: 'pending',
      role: 'member',
      inviterName: 'Allen',
      invitedBy: 'allen@aglit.ai',
    });
    expect(welcome.text).toContain('Hi, my name is Milly. Allen (allen@aglit.ai) has hired me');
    expect(welcome.html).toContain('Accept invitation');
    expect(welcome.html).toContain('mailto:milly@aglit.ai');
    expect(welcome.text).toContain('team_invite=demo-team');
    expect(welcome.raw).not.toContain('allen@aglit.ai');
  });
});
