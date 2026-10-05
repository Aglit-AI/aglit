import { describe, it, expect } from '@jest/globals';
import {
  bootstrapInvitationConversation,
  resolveInvitationConversationScope,
  type InvitationBootstrapRuntime,
  type PersistedInvitationChat,
} from '../team-access-bootstrap';
import {
  applyInvitationConversationOperation,
  applyTeamOperation,
  initialTeamPolicy,
} from '../team-access-state';
import type { TeamDefinition } from '../team-access-catalog';

const team: TeamDefinition = {
  companyId: 'example.com',
  teamId: 'alpha',
  teamName: 'Alpha',
  managerName: 'Milly',
  managerEmail: 'milly@aglit.ai',
  deviceIds: ['manager'],
  initialAdmins: ['admin@example.com'],
  initialPatterns: [],
};
const actorEmail = 'admin@example.com';
const scope = {
  companyId: team.companyId,
  teamId: team.teamId,
  recipientEmail: 'recipient@example.net',
  deviceId: 'manager',
  agentId: 'manager-agent',
  workspaceId: 'workspace-alpha',
};
const catalog = [
  {
    companyId: team.companyId,
    workspaceId: scope.workspaceId,
    employeeTeams: [{ id: team.teamId, managerDeviceId: scope.deviceId }],
    deviceAssignments: [{ agentId: scope.agentId, primaryLaptopDeviceId: scope.deviceId }],
  },
];
function setup() {
  const state = initialTeamPolicy(team);
  applyTeamOperation(state, team, {
    action: 'invite',
    email: actorEmail,
    value: scope.recipientEmail,
  });
  let persisted: PersistedInvitationChat | null = null;
  const calls: Array<Record<string, unknown>> = [];
  const observations: string[] = [];
  const runtime: InvitationBootstrapRuntime = {
    authorizeTarget: async () => {
      observations.push('authorize');
    },
    readPersistedChat: async () => {
      observations.push('read');
      return persisted && structuredClone(persisted);
    },
    executeChat: async (_target, input) => {
      observations.push('execute');
      calls.push(input);
      persisted = {
        ...scope,
        sessionId: input.create_session_id!,
        taskId: 'canonical-task',
        ticketId: 'ALPHA1',
        welcomeClientMessageId: input.client_message_id!,
        welcomeReady: true,
      };
      return { content: [], _meta: { sessionId: 'untrusted-return-metadata' } };
    },
  };
  const policy = {
    read: async () => structuredClone(state),
    updateInvitationConversation: async (
      definition: TeamDefinition,
      operation: Parameters<typeof applyInvitationConversationOperation>[2]
    ) => applyInvitationConversationOperation(state, definition, operation),
  };
  const run = () =>
    bootstrapInvitationConversation({ actorEmail, team, scope, runtime, policy, catalog });
  return {
    state,
    runtime,
    policy,
    calls,
    observations,
    run,
    getPersisted: () => persisted!,
    setPersisted: (chat: PersistedInvitationChat | null) => {
      persisted = chat;
    },
  };
}
describe('invitation glue with canonical chat contract', () => {
  it('repairs interrupted native preparation using the same reservation without inference', async () => {
    const h = setup();
    let interrupted = true;
    const ids: string[] = [];
    h.runtime.preparePersistedChat = async (target, reservation) => {
      ids.push(reservation.sessionId);
      if (interrupted) {
        interrupted = false;
        throw new Error('Interrupted native write');
      }
      h.setPersisted({
        ...target,
        sessionId: reservation.sessionId,
        taskId: 'canonical-task',
        ticketId: 'ALPHA1',
        welcomeReady: true,
        welcomeClientMessageId: 'invitation:' + reservation.invitationId,
      });
    };
    await expect(h.run()).rejects.toThrow('Interrupted native write');
    const ready = await h.run();
    expect((await h.run()).sessionId).toBe(ready.sessionId);
    expect(new Set(ids).size).toBe(1);
    expect(h.calls).toEqual([]);
  });
  it('resolves the exact catalog manager assignment and rejects ambiguous or retired targets', () => {
    expect(resolveInvitationConversationScope(team, scope.recipientEmail, catalog)).toEqual(scope);
    for (const changed of [
      [],
      [catalog[0], catalog[0]],
      [{ ...catalog[0], companyId: 'other.example' }],
      [{ ...catalog[0], deviceAssignments: [] }],
      [
        {
          ...catalog[0],
          deviceAssignments: [...catalog[0].deviceAssignments, ...catalog[0].deviceAssignments],
        },
      ],
      [{ ...catalog[0], retiredEmployeeDeviceIds: [scope.deviceId] }],
      [{ ...catalog[0], employeeTeams: [{ id: team.teamId, managerDeviceId: 'other' }] }],
    ]) {
      expect(() => resolveInvitationConversationScope(team, scope.recipientEmail, changed)).toThrow(
        'target unavailable'
      );
    }
  });
  it('denies caller-selected agent/workspace/device before bridge or history access', async () => {
    for (const changed of [
      { agentId: 'other-agent' },
      { workspaceId: 'other-workspace' },
      { deviceId: 'other-device' },
    ]) {
      const h = setup();
      await expect(
        bootstrapInvitationConversation({
          actorEmail,
          team,
          scope: { ...scope, ...changed },
          runtime: h.runtime,
          policy: h.policy,
          catalog,
        })
      ).rejects.toThrow('canonical invitation target');
      expect(h.observations).toEqual([]);
      expect(h.calls).toHaveLength(0);
    }
  });
  it('dispatches the reserved ID with authenticated admin provenance and completes only from persisted readback', async () => {
    const h = setup();
    const ready = await h.run();
    expect(ready).toMatchObject({
      state: 'ready',
      sessionId: h.getPersisted().sessionId,
      taskId: 'canonical-task',
      ticketId: 'ALPHA1',
    });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({
      action: 'send_message',
      create_session_id: ready.sessionId,
      agent_id: scope.agentId,
      client_message_id: `invitation:${ready.invitationId}`,
      focus: false,
    });
    expect(h.calls[0]).not.toHaveProperty('session_id');
    expect(h.calls[0]).not.toHaveProperty('workspace_id');
    expect(h.calls[0].message).toContain('not a message authored by the invited recipient');
    expect(JSON.parse(h.calls[0].context as string)).toMatchObject({
      invitationBootstrap: { ...scope, authenticatedInviterEmail: actorEmail },
    });
    expect(h.observations.indexOf('authorize')).toBeLessThan(h.observations.indexOf('read'));
    expect(
      applyTeamOperation(h.state, team, { action: 'mine', email: scope.recipientEmail })
    ).not.toHaveProperty('conversation');
    expect(
      applyTeamOperation(h.state, team, { action: 'accept', email: scope.recipientEmail })
    ).toMatchObject({ conversation: { sessionId: ready.sessionId } });
  });
  it('retries and concurrent existing-history visits reuse one persisted task/chat without a second turn', async () => {
    const h = setup();
    const first = await h.run();
    const results = await Promise.all([h.run(), h.run(), h.run()]);
    expect(results).toEqual([first, first, first]);
    expect(h.calls).toHaveLength(1);
  });
  it('rejects nonadmin and denied device access before any history read or dispatch', async () => {
    const h = setup();
    await expect(
      bootstrapInvitationConversation({
        actorEmail: scope.recipientEmail,
        team,
        scope,
        policy: h.policy,
        runtime: h.runtime,
      })
    ).rejects.toThrow('administrator');
    expect(h.observations).toEqual([]);
    h.runtime.authorizeTarget = async () => {
      throw new Error('bridge denied');
    };
    await expect(h.run()).rejects.toThrow('bridge denied');
    expect(h.calls).toHaveLength(0);
    expect(
      h.state.members.find(member => member.email === scope.recipientEmail)?.conversation
    ).toBeUndefined();
  });
  it('keeps interrupted linking reserved and recovers from existing persisted history without redispatch', async () => {
    const h = setup();
    const execute = h.runtime.executeChat;
    h.runtime.executeChat = async (target, input) => {
      const result = await execute(target, input);
      h.setPersisted({ ...h.getPersisted(), taskId: '', ticketId: '', welcomeReady: false });
      return result;
    };
    await expect(h.run()).rejects.toThrow('incomplete');
    const reservation = h.state.members.find(
      member => member.email === scope.recipientEmail
    )!.conversation!;
    expect(reservation.state).toBe('reserved');
    const originalSessionId = reservation.sessionId;
    h.setPersisted({
      ...h.getPersisted(),
      taskId: 'linked-task',
      ticketId: 'ALPHA2',
      welcomeReady: true,
    });
    expect(await h.run()).toMatchObject({
      state: 'ready',
      sessionId: originalSessionId,
      taskId: 'linked-task',
    });
    expect(h.calls).toHaveLength(1);
  });
  it('never replaces a missing already-ready chat', async () => {
    const h = setup();
    await h.run();
    h.setPersisted(null);
    await expect(h.run()).rejects.toThrow('unavailable');
    expect(h.calls).toHaveLength(1);
  });
  it('recovers a lost tool response from persisted history without redispatch', async () => {
    const h = setup();
    const execute = h.runtime.executeChat;
    h.runtime.executeChat = async (target, input) => {
      await execute(target, input);
      throw new Error('response lost');
    };
    await expect(h.run()).rejects.toThrow('response lost');
    const sessionId = h.getPersisted().sessionId;
    expect(await h.run()).toMatchObject({ state: 'ready', sessionId });
    expect(h.calls).toHaveLength(1);
  });
  it('retains the claim after a runtime error even when no history is yet visible', async () => {
    const h = setup();
    const execute = h.runtime.executeChat;
    h.runtime.executeChat = async () => ({ content: [], isError: true });
    await expect(h.run()).rejects.toThrow('did not succeed');
    const reserved = h.state.members.find(
      member => member.email === scope.recipientEmail
    )!.conversation!;
    expect(reserved.state).toBe('reserved');
    h.runtime.executeChat = execute;
    await expect(h.run()).rejects.toThrow('dispatch is claimed');
    expect(h.calls).toHaveLength(0);
    expect(reserved.dispatchClaimId).toBeDefined();
  });
  it('allows only one simultaneous initial dispatch while history is absent', async () => {
    const h = setup();
    let release!: () => void;
    let entered!: () => void;
    const enteredPromise = new Promise<void>(resolve => {
      entered = resolve;
    });
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const execute = h.runtime.executeChat;
    let dispatches = 0;
    h.runtime.executeChat = async (target, input) => {
      dispatches++;
      entered();
      await gate;
      return execute(target, input);
    };
    const visits = [h.run(), h.run(), h.run()].map(promise =>
      promise.then(
        value => ({ value }),
        error => ({ error })
      )
    );
    await enteredPromise;
    await expect(h.run()).rejects.toThrow('dispatch is claimed');
    expect(dispatches).toBe(1);
    release();
    const results = await Promise.all(visits);
    expect(results.filter(result => 'value' in result)).toHaveLength(1);
    expect(dispatches).toBe(1);
    const ready = await h.run();
    expect(ready.sessionId).toBe(h.getPersisted().sessionId);
    expect(h.calls).toHaveLength(1);
  });
  it('never reclaims an uncertain response with no persisted history', async () => {
    const h = setup();
    let dispatches = 0;
    h.runtime.executeChat = async () => {
      dispatches++;
      throw new Error('transport uncertain');
    };
    await expect(h.run()).rejects.toThrow('transport uncertain');
    const reserved = structuredClone(h.state.members[1].conversation!);
    for (let visit = 0; visit < 3; visit++)
      await expect(h.run()).rejects.toThrow('dispatch is claimed');
    expect(dispatches).toBe(1);
    expect(h.state.members[1].conversation).toEqual(reserved);
  });
  it('releases only a proven failure before bridge execution and retries the same identity', async () => {
    const h = setup();
    let authorizations = 0;
    h.runtime.authorizeTarget = async () => {
      if (++authorizations === 2) throw new Error('pre-dispatch denied');
    };
    await expect(h.run()).rejects.toThrow('pre-dispatch denied');
    expect(h.calls).toHaveLength(0);
    const reservation = structuredClone(h.state.members[1].conversation!);
    expect(reservation.dispatchClaimId).toBeUndefined();
    expect(await h.run()).toMatchObject({ state: 'ready', sessionId: reservation.sessionId });
    expect(h.calls).toHaveLength(1);
  });
  it('fails closed when revoked after claiming but before bridge execution', async () => {
    const h = setup();
    let authorizations = 0;
    h.runtime.authorizeTarget = async () => {
      if (++authorizations === 2)
        applyTeamOperation(h.state, team, {
          action: 'revoke',
          email: actorEmail,
          value: scope.recipientEmail,
        });
    };
    await expect(h.run()).rejects.toThrow('generation');
    expect(h.calls).toHaveLength(0);
    expect(h.state.members[1].conversation).toBeUndefined();
  });
  it('fails closed for cross-tenant, wrong task and unrelated initial-message readback', async () => {
    const h = setup();
    const original = await h.run();
    const persisted = h.getPersisted();
    for (const changed of [
      { workspaceId: 'other' },
      { recipientEmail: 'other@example.net' },
      { sessionId: 'other' },
      { taskId: 'other' },
      { ticketId: 'OTHER2' },
      { welcomeClientMessageId: 'forged' },
    ]) {
      h.setPersisted({ ...persisted, ...changed });
      await expect(h.run()).rejects.toThrow();
      expect(
        h.state.members.find(member => member.email === scope.recipientEmail)!.conversation
      ).toEqual(original);
    }
    expect(h.calls).toHaveLength(1);
  });
  it('rechecks revoke during dispatch before completing the reservation', async () => {
    const h = setup();
    const execute = h.runtime.executeChat;
    h.runtime.executeChat = async (target, input) => {
      const result = await execute(target, input);
      applyTeamOperation(h.state, team, {
        action: 'revoke',
        email: actorEmail,
        value: scope.recipientEmail,
      });
      return result;
    };
    await expect(h.run()).rejects.toThrow('generation');
    expect(
      h.state.members.find(member => member.email === scope.recipientEmail)!.conversation
    ).toBeUndefined();
  });
  it('does not complete from successful tool metadata while the assistant welcome is still pending', async () => {
    const h = setup();
    const execute = h.runtime.executeChat;
    h.runtime.executeChat = async (target, input) => {
      const result = await execute(target, input);
      h.setPersisted({ ...h.getPersisted(), welcomeReady: false });
      return result;
    };
    await expect(h.run()).rejects.toThrow('welcome is preparing');
    await expect(h.run()).rejects.toThrow('welcome is preparing');
    expect(h.calls).toHaveLength(1);
  });
});
