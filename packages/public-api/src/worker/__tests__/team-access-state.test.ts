import { describe, it, expect } from '@jest/globals';
import { applyTeamOperation, initialTeamPolicy, TeamAccessState } from '../team-access-state';
import type { TeamDefinition } from '../team-access-catalog';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { applyInvitationConversationOperation } from '../team-access-state';
import type {
  InvitationConversationOperation,
  InvitationConversationScope,
} from '../team-access-state';
const team: TeamDefinition = {
  companyId: 'example.com',
  teamId: 'alpha',
  teamName: 'Alpha',
  managerName: 'Milly',
  managerEmail: 'milly@aglit.ai',
  deviceIds: ['manager', 'ic'],
  initialAdmins: ['admin@example.com'],
  initialPatterns: [
    {
      id: 'legacy:*@legacy.com',
      pattern: '*@legacy.com',
      grandfathered: true,
      deviceIds: ['manager'],
    },
  ],
};
const admin = { email: 'admin@example.com' };
const scope: InvitationConversationScope = {
  companyId: team.companyId,
  teamId: team.teamId,
  recipientEmail: 'new@example.net',
  deviceId: 'manager',
  agentId: 'manager-agent',
  workspaceId: 'workspace-alpha',
};
const invited = () => {
  const policy = initialTeamPolicy(team);
  applyTeamOperation(policy, team, { action: 'invite', ...admin, value: scope.recipientEmail });
  const invitationId = policy.members.find(
    member => member.email === scope.recipientEmail
  )!.invitationId!;
  const reserve: InvitationConversationOperation = {
    action: 'reserve',
    ...admin,
    invitationId,
    attempt: 'bootstrap-one',
    scope,
  };
  return { policy, reserve };
};
const allowed = (
  policy: ReturnType<typeof initialTeamPolicy>,
  email: string,
  deviceId = 'manager'
) => applyTeamOperation(policy, team, { action: 'authorize', email, deviceId });
describe('consistent accepted team access', () => {
  it('does not let an eligible-domain recipient self-accept an unapproved member request', () => {
    const policy = initialTeamPolicy(team);
    applyTeamOperation(policy, team, { action: 'add_pattern', ...admin, value: '*@eligible.net' });
    applyTeamOperation(policy, team, {
      action: 'invite',
      email: 'allen@aglit.ai',
      value: 'allen@aglit.ai',
      reason: 'Project collaborator',
    });
    expect(() =>
      applyTeamOperation(policy, team, { action: 'accept', email: 'allen@aglit.ai' })
    ).toThrow('approval required');
    const request = policy.invitationRequests![0];
    applyTeamOperation(policy, team, {
      action: 'approve_invite',
      ...admin,
      value: request.email,
      requestId: request.id,
    });
    expect(
      applyTeamOperation(policy, team, { action: 'accept', email: request.email })
    ).toMatchObject({ status: 'accepted' });
  });
  it('retains generation and one reservation through retries and repeated acceptance', () => {
    const { policy, reserve } = invited();
    const first = applyInvitationConversationOperation(policy, team, reserve);
    applyTeamOperation(policy, team, { action: 'invite', ...admin, value: scope.recipientEmail });
    expect(applyInvitationConversationOperation(policy, team, reserve)).toEqual(first);
    expect(
      applyTeamOperation(policy, team, { action: 'mine', email: scope.recipientEmail })
    ).not.toHaveProperty('conversation');
    const complete = {
      ...reserve,
      action: 'complete' as const,
      sessionId: first.sessionId,
      taskId: 'task-one',
      ticketId: 'ALPHA1',
    };
    const ready = applyInvitationConversationOperation(policy, team, complete);
    expect(applyInvitationConversationOperation(policy, team, complete)).toEqual(ready);
    expect(
      applyTeamOperation(policy, team, { action: 'mine', email: scope.recipientEmail })
    ).not.toHaveProperty('conversation');
    const accepted = applyTeamOperation(policy, team, {
      action: 'accept',
      email: scope.recipientEmail,
    });
    expect(accepted).toMatchObject({
      conversation: { sessionId: first.sessionId, taskId: 'task-one' },
    });
    expect(accepted).not.toHaveProperty('conversation.attempt');
    expect(
      applyTeamOperation(policy, team, { action: 'accept', email: scope.recipientEmail })
    ).toEqual(accepted);
    expect(
      applyTeamOperation(policy, team, { action: 'mine', email: 'other@example.net' })
    ).toBeNull();
    expect(() =>
      applyTeamOperation(policy, team, { action: 'accept', email: 'other@example.net' })
    ).toThrow('No invitation');
  });
  it('denies stale generation, attempts and changed canonical scope before writes', () => {
    const { policy, reserve } = invited();
    const first = applyInvitationConversationOperation(policy, team, reserve);
    const complete = {
      ...reserve,
      action: 'complete' as const,
      sessionId: first.sessionId,
      taskId: 'task-one',
      ticketId: 'ALPHA1',
    };
    const before = JSON.stringify(policy);
    for (const invalid of [
      { ...reserve, invitationId: 'stale' },
      { ...reserve, attempt: 'other-attempt' },
      { ...reserve, scope: { ...scope, agentId: 'other-agent' } },
      { ...reserve, scope: { ...scope, workspaceId: 'other-workspace' } },
      { ...reserve, scope: { ...scope, deviceId: 'ic' } },
      { ...reserve, scope: { ...scope, companyId: 'other-company' } },
      { ...reserve, scope: { ...scope, teamId: 'other-team' } },
      { ...reserve, scope: { ...scope, recipientEmail: 'other@example.net' } },
      { ...reserve, email: scope.recipientEmail },
      { ...complete, sessionId: 'other-session' },
      { ...complete, taskId: '' },
      { ...reserve, role: 'team_admin' } as InvitationConversationOperation,
    ]) {
      expect(() => applyInvitationConversationOperation(policy, team, invalid)).toThrow();
      expect(JSON.stringify(policy)).toBe(before);
    }
    applyInvitationConversationOperation(policy, team, complete);
    const readyBefore = JSON.stringify(policy);
    expect(() =>
      applyInvitationConversationOperation(policy, team, { ...complete, taskId: 'different-task' })
    ).toThrow('canonical');
    expect(() =>
      applyInvitationConversationOperation(policy, team, { ...complete, ticketId: 'OTHER2' })
    ).toThrow('canonical');
    expect(JSON.stringify(policy)).toBe(readyBefore);
    expect(() =>
      applyTeamOperation(
        policy,
        { ...team, teamId: 'other' },
        { action: 'mine', email: scope.recipientEmail }
      )
    ).toThrow('team scope');
    expect(() =>
      applyTeamOperation(
        policy,
        { ...team, companyId: 'other' },
        { action: 'accept', email: scope.recipientEmail }
      )
    ).toThrow('team scope');
  });
  it('invalidates ready access on revoke and gives explicit reinvite a new generation', () => {
    const { policy, reserve } = invited();
    const first = applyInvitationConversationOperation(policy, team, reserve);
    const complete = {
      ...reserve,
      action: 'complete' as const,
      sessionId: first.sessionId,
      taskId: 'task-one',
      ticketId: 'ALPHA1',
    };
    applyInvitationConversationOperation(policy, team, complete);
    applyTeamOperation(policy, team, { action: 'accept', email: scope.recipientEmail });
    applyTeamOperation(policy, team, { action: 'revoke', ...admin, value: scope.recipientEmail });
    expect(
      applyTeamOperation(policy, team, { action: 'mine', email: scope.recipientEmail })
    ).toBeNull();
    expect(() =>
      applyTeamOperation(policy, team, { action: 'accept', email: scope.recipientEmail })
    ).toThrow('No invitation');
    expect(() => applyInvitationConversationOperation(policy, team, complete)).toThrow(
      'generation'
    );
    applyTeamOperation(policy, team, { action: 'invite', ...admin, value: scope.recipientEmail });
    const member = policy.members.find(entry => entry.email === scope.recipientEmail)!;
    expect(member.invitationId).not.toBe(reserve.invitationId);
    expect(member.conversation).toBeUndefined();
    expect(() => applyInvitationConversationOperation(policy, team, reserve)).toThrow('generation');
    const second = applyInvitationConversationOperation(policy, team, {
      ...reserve,
      invitationId: member.invitationId!,
    });
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(
      applyTeamOperation(policy, team, { action: 'accept', email: scope.recipientEmail })
    ).not.toHaveProperty('conversation');
  });
  it('does not allow internal reserve/complete through the policy HTTP action', async () => {
    const { policy, reserve } = invited();
    const before = JSON.stringify(policy);
    const instance = new TeamAccessState({
      storage: {
        transaction: async (fn: (tx: unknown) => unknown) =>
          fn({
            get: async () => structuredClone(policy),
            put: async () => {
              throw new Error('unexpected write');
            },
          }),
      },
    } as unknown as DurableObjectState);
    const response = await instance.fetch(
      new Request('https://private/policy', {
        method: 'POST',
        body: JSON.stringify({ team, operation: reserve }),
      })
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(policy)).toBe(before);
  });
  it('denies corrupt ready scope before accepting and never exposes another recipient binding', () => {
    const { policy, reserve } = invited();
    const first = applyInvitationConversationOperation(policy, team, reserve);
    applyInvitationConversationOperation(policy, team, {
      ...reserve,
      action: 'complete',
      sessionId: first.sessionId,
      taskId: 'task-one',
      ticketId: 'ALPHA1',
    });
    const member = policy.members.find(entry => entry.email === scope.recipientEmail)!;
    member.conversation!.recipientEmail = 'other@example.net';
    const before = JSON.stringify(policy);
    expect(() =>
      applyTeamOperation(policy, team, { action: 'accept', email: scope.recipientEmail })
    ).toThrow('canonical');
    expect(JSON.stringify(policy)).toBe(before);
    expect(
      applyTeamOperation(policy, team, { action: 'mine', email: scope.recipientEmail })
    ).not.toHaveProperty('conversation');
  });
  it('keeps pending invitees denied until their own authenticated acceptance', () => {
    const policy = initialTeamPolicy(team);
    applyTeamOperation(policy, team, {
      action: 'invite',
      ...admin,
      value: 'new@example.net',
      name: 'Administrator',
    });
    expect(allowed(policy, 'new@example.net')).toEqual({ authorized: false });
    expect(() =>
      applyTeamOperation(policy, team, { action: 'accept', email: 'other@example.net' })
    ).toThrow('No invitation');
    expect(
      applyTeamOperation(policy, team, { action: 'accept', email: 'new@example.net' })
    ).toMatchObject({ status: 'accepted' });
    expect(allowed(policy, 'new@example.net', 'ic')).toEqual({ authorized: true });
    expect(() =>
      applyTeamOperation(policy, team, {
        action: 'invite',
        email: 'new@example.net',
        value: 'third@example.net',
      })
    ).toThrow('reason');
    applyTeamOperation(policy, team, { action: 'accept', email: 'new@example.net' });
    expect(policy.members.filter(member => member.email === 'new@example.net')).toHaveLength(1);
    expect(allowed(policy, 'new@example.net', 'other-team-device')).toEqual({ authorized: false });
  });
  it('requires acceptance for new patterns and never broadens grandfathered device scope', () => {
    const policy = initialTeamPolicy(team);
    expect(allowed(policy, 'allen@aglit.ai')).toEqual({ authorized: true });
    expect(allowed(policy, 'allen@aglit.ai', 'ic')).toEqual({ authorized: false });
    applyTeamOperation(policy, team, { action: 'accept', email: 'allen@aglit.ai' });
    expect(allowed(policy, 'allen@aglit.ai', 'ic')).toEqual({ authorized: false });
    applyTeamOperation(policy, team, { action: 'add_pattern', ...admin, value: '*@new.com' });
    expect(allowed(policy, 'allen@aglit.ai')).toEqual({ authorized: false });
    applyTeamOperation(policy, team, { action: 'accept', email: 'allen@aglit.ai' });
    expect(allowed(policy, 'allen@aglit.ai', 'ic')).toEqual({ authorized: true });
    applyTeamOperation(policy, team, { action: 'revoke', ...admin, value: 'allen@aglit.ai' });
    expect(allowed(policy, 'allen@aglit.ai')).toEqual({ authorized: false });
    expect(() =>
      applyTeamOperation(policy, team, { action: 'accept', email: 'allen@aglit.ai' })
    ).toThrow('No invitation');
    expect(() =>
      applyTeamOperation(policy, team, { action: 'revoke', ...admin, value: admin.email })
    ).toThrow('last team administrator');
  });
  it('rejects nonadmins, broad wildcards and malformed emails before policy changes', () => {
    const policy = initialTeamPolicy(team);
    const before = JSON.stringify(policy);
    expect(() =>
      applyTeamOperation(policy, team, {
        action: 'add_pattern',
        email: 'allen@aglit.ai',
        value: '*@evil.com',
      })
    ).toThrow('administrator');
    expect(() =>
      applyTeamOperation(policy, team, {
        action: 'invite',
        ...admin,
        value: 'a@example.com\nBcc: b@example.com',
      })
    ).toThrow('single email');
    expect(() =>
      applyTeamOperation(policy, team, { action: 'add_pattern', ...admin, value: '*' })
    ).toThrow('specific domain');
    expect(JSON.stringify(policy)).toBe(before);
  });
  it('claims delivery once, rejects stale attempts and forbids blind retries after uncertain sending', () => {
    const policy = initialTeamPolicy(team);
    const target = { ...admin, value: 'new@example.net' };
    applyTeamOperation(policy, team, { action: 'invite', ...target });
    expect(
      applyTeamOperation(policy, team, { action: 'claim_delivery', ...target, attempt: 'one' }, 100)
    ).toMatchObject({ claimed: true });
    expect(
      applyTeamOperation(policy, team, { action: 'claim_delivery', ...target, attempt: 'two' }, 200)
    ).toEqual({ claimed: false });
    expect(() =>
      applyTeamOperation(policy, team, {
        action: 'finish_delivery',
        ...target,
        attempt: 'two',
        delivery: 'sent',
      })
    ).toThrow('Mismatched');
    applyTeamOperation(
      policy,
      team,
      { action: 'claim_delivery', ...target, attempt: 'three' },
      70_000
    );
    expect(policy.members.find(member => member.email === target.value)?.delivery).toBe(
      'uncertain'
    );
    expect(() =>
      applyTeamOperation(policy, team, { action: 'retry_invitation', ...target })
    ).toThrow('inspect uncertain');
  });
  it('archives over 250 decisions without exhausting requests or forgetting rejection and approval audit', async () => {
    const values = new Map<string, unknown>();
    const storage = {
      transaction: async (fn: any) => {
        const pending = new Map(values);
        const result = await fn({
          get: async (key: string) => structuredClone(pending.get(key)),
          put: async (key: string, value: unknown) => pending.set(key, structuredClone(value)),
        });
        values.clear();
        for (const [key, value] of pending) values.set(key, value);
        return result;
      },
    };
    let instance = new TeamAccessState({ storage } as unknown as DurableObjectState);
    const call = async (operation: Record<string, unknown>) => {
      const response = await instance.fetch(
        new Request('https://private/policy', {
          method: 'POST',
          body: JSON.stringify({ team, operation }),
        })
      );
      return { status: response.status, body: (await response.json()) as any };
    };
    await call({ action: 'add_pattern', ...admin, value: '*@eligible.net' });
    let firstId = '';
    for (let i = 0; i < 260; i++) {
      const value = `person${i}@eligible.net`;
      const created = await call({
        action: 'invite',
        email: 'allen@aglit.ai',
        value,
        reason: 'Project collaborator',
      });
      expect(created.status).toBe(200);
      const request = created.body.invitationRequests.find((r: any) => r.email === value);
      if (!i) firstId = request.id;
      expect(
        (await call({ action: 'reject_invite', ...admin, value, requestId: request.id })).status
      ).toBe(200);
    }
    instance = new TeamAccessState({ storage } as unknown as DurableObjectState);
    expect((values.get('policy') as any).invitationRequests).toHaveLength(20);
    expect(values.get(`invitation-request:${firstId}`)).toMatchObject({
      reason: 'Project collaborator',
      reviewedBy: admin.email,
      status: 'rejected',
    });
    expect((await call({ action: 'accept', email: 'allen@aglit.ai' })).status).toBe(403);
    expect(
      (
        await call({
          action: 'reject_invite',
          ...admin,
          value: 'allen@aglit.ai',
          requestId: firstId,
        })
      ).status
    ).toBe(200);
    const next = await call({
      action: 'invite',
      email: 'allen@aglit.ai',
      value: 'allen@aglit.ai',
      reason: 'New collaboration',
    });
    expect(next.status).toBe(200);
    const approvedId = next.body.invitationRequests.find(
      (r: any) => r.email === 'allen@aglit.ai'
    ).id;
    expect(
      (
        await call({
          action: 'approve_invite',
          ...admin,
          value: 'allen@aglit.ai',
          requestId: approvedId,
        })
      ).status
    ).toBe(200);
    // Force this approval cold without adding members.
    for (let i = 260; i < 281; i++) {
      const value = `person${i}@eligible.net`;
      const created = await call({
        action: 'invite',
        email: 'allen@aglit.ai',
        value,
        reason: 'Project collaborator',
      });
      const id = created.body.invitationRequests.find((r: any) => r.email === value).id;
      await call({ action: 'reject_invite', ...admin, value, requestId: id });
    }
    expect(values.get(`invitation-request:${approvedId}`)).toMatchObject({
      status: 'approved',
      reason: 'New collaboration',
      reviewedBy: admin.email,
    });
    expect(
      (
        await call({
          action: 'approve_invite',
          ...admin,
          value: 'allen@aglit.ai',
          requestId: approvedId,
        })
      ).status
    ).toBe(200);
    expect((await call({ action: 'accept', email: 'allen@aglit.ai' })).status).toBe(200);
    const repeat = await call({
      action: 'invite',
      email: 'allen@aglit.ai',
      value: 'allen@aglit.ai',
      reason: 'Repeat',
    });
    expect(
      repeat.body.invitationRequests.some(
        (r: any) => r.email === 'allen@aglit.ai' && r.status === 'pending'
      )
    ).toBe(false);
  });
  it('seeds legacy policy only once and persists independent invitations without losing writes', async () => {
    const values = new Map<string, unknown>();
    let serial = Promise.resolve();
    const storage = {
      transaction: async (operation: (transaction: unknown) => Promise<unknown>) => {
        const next = serial.then(async () => {
          const pending = new Map(values);
          const result = await operation({
            get: async (key: string) => structuredClone(pending.get(key)),
            put: async (key: string, value: unknown) => {
              pending.set(key, structuredClone(value));
            },
          });
          values.clear();
          for (const [key, value] of pending) values.set(key, value);
          return result;
        });
        serial = next.then(
          () => undefined,
          () => undefined
        );
        return next;
      },
    };
    const instance = new TeamAccessState({ storage } as unknown as DurableObjectState);
    const request = (action: string, value?: string, definition = team) =>
      instance.fetch(
        new Request('https://private/policy', {
          method: 'POST',
          body: JSON.stringify({ team: definition, operation: { action, ...admin, value } }),
        })
      );
    await Promise.all([request('invite', 'one@example.net'), request('invite', 'two@example.net')]);
    await request('remove_pattern', '*@legacy.com');
    const policy = (await (await request('view')).json()) as ReturnType<typeof initialTeamPolicy>;
    expect(policy.members.map(member => member.email)).toEqual(
      expect.arrayContaining(['one@example.net', 'two@example.net'])
    );
    expect(policy.patterns).toHaveLength(0);
    await request('invite', scope.recipientEmail);
    const persisted = (await (await request('view')).json()) as typeof policy;
    const reserve: InvitationConversationOperation = {
      action: 'reserve',
      ...admin,
      scope,
      attempt: 'serialized-attempt',
      invitationId: persisted.members.find(member => member.email === scope.recipientEmail)!
        .invitationId!,
    };
    const reservations = await Promise.all([
      instance.updateInvitationConversation(team, reserve),
      instance.updateInvitationConversation(team, reserve),
      instance.updateInvitationConversation(team, reserve),
    ]);
    expect(new Set(reservations.map(entry => entry.sessionId)).size).toBe(1);
    const restored = new TeamAccessState({ storage } as unknown as DurableObjectState);
    expect(await restored.updateInvitationConversation(team, reserve)).toEqual(reservations[0]);
    const claims = await Promise.all(
      ['claim-one', 'claim-two', 'claim-three'].map(claimId =>
        new TeamAccessState({
          storage,
        } as unknown as DurableObjectState).updateInvitationConversation(team, {
          ...reserve,
          action: 'claim_dispatch',
          sessionId: reservations[0].sessionId,
          claimId,
        })
      )
    );
    expect(claims.filter(result => result.dispatchClaimed === true)).toHaveLength(1);
    expect(new Set(claims.map(result => result.dispatchClaimId)).size).toBe(1);
    const replay = await restored.updateInvitationConversation(team, {
      ...reserve,
      action: 'claim_dispatch',
      sessionId: reservations[0].sessionId,
      claimId: claims[0].dispatchClaimId!,
    });
    expect(replay.dispatchClaimed).toBe(false);
    await expect(
      restored.updateInvitationConversation(team, {
        ...reserve,
        action: 'release_undispatched',
        sessionId: reservations[0].sessionId,
        claimId: 'not-owner',
      })
    ).rejects.toThrow('dispatch claim');
    const complete = {
      ...reserve,
      action: 'complete' as const,
      sessionId: reservations[0].sessionId,
      taskId: 'persisted-task',
      ticketId: 'ALPHA2',
    };
    const completed = await Promise.all([
      instance.updateInvitationConversation(team, complete),
      restored.updateInvitationConversation(team, complete),
    ]);
    expect(completed[0]).toEqual(completed[1]);
    await expect(
      restored.updateInvitationConversation(team, { ...reserve, attempt: 'stale-attempt' })
    ).rejects.toThrow('attempt');
    expect(await restored.updateInvitationConversation(team, reserve)).toEqual(completed[0]);
    const response = await request('view', undefined, {
      ...team,
      initialPatterns: [
        ...team.initialPatterns,
        { id: 'new-deploy', pattern: '*@evil.com', grandfathered: true, deviceIds: ['manager'] },
      ],
    });
    expect(((await response.json()) as typeof policy).patterns).toHaveLength(0);
  });
});
