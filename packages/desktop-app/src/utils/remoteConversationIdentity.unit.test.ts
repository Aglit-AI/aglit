import {
  resolveAuthenticatedConversationAgentId,
  resolveAuthenticatedConversationWorkspaceId,
} from './remoteConversationIdentity';

describe('authenticated conversation agent identity', () => {
  const mike = { deviceId: 'mike-device', workspaceId: 'workspace', resolvedAgentId: 'mike-agent' };
  it('resolves the authenticated manager for a matching device and workspace', () => {
    expect(resolveAuthenticatedConversationAgentId(mike, 'mike-device', 'workspace')).toBe(
      'mike-agent'
    );
  });
  it('does not carry another device, workspace, or unscoped identity into a chat', () => {
    expect(resolveAuthenticatedConversationAgentId(mike, 'agle-device', 'workspace')).toBeNull();
    expect(
      resolveAuthenticatedConversationAgentId(mike, 'mike-device', 'another-workspace')
    ).toBeNull();
    expect(
      resolveAuthenticatedConversationAgentId(
        { resolvedAgentId: 'agle-agent' },
        'mike-device',
        'workspace'
      )
    ).toBeNull();
    expect(resolveAuthenticatedConversationAgentId(null, null, null)).toBeNull();
  });

  it('preserves the explicit original chat owner when the device assistant has changed', () => {
    expect(
      resolveAuthenticatedConversationAgentId(mike, 'mike-device', 'workspace', {
        sessionId: 'original-chat',
        descriptor: {
          sessionId: 'original-chat',
          agentId: 'root-agent',
          deviceId: 'mike-device',
          workspaceId: 'workspace',
        },
      })
    ).toBe('root-agent');
  });

  it.each([
    { sessionId: 'another-chat', deviceId: 'mike-device', workspaceId: 'workspace' },
    { sessionId: 'original-chat', deviceId: 'agle-device', workspaceId: 'workspace' },
    { sessionId: 'original-chat', deviceId: 'mike-device', workspaceId: 'another-workspace' },
    { sessionId: 'original-chat' },
  ])('ignores a saved owner outside the exact chat scope: %j', descriptor => {
    expect(
      resolveAuthenticatedConversationAgentId(mike, 'mike-device', 'workspace', {
        sessionId: 'original-chat',
        descriptor: { ...descriptor, agentId: 'root-agent' },
      })
    ).toBeNull();
  });

  it('waits for the matching authenticated context even with an explicit saved owner', () => {
    expect(
      resolveAuthenticatedConversationAgentId(null, 'mike-device', 'workspace', {
        sessionId: 'original-chat',
        descriptor: {
          sessionId: 'original-chat',
          agentId: 'root-agent',
          deviceId: 'mike-device',
          workspaceId: 'workspace',
        },
      })
    ).toBeNull();
  });
});

describe('authenticated workspace for employee chat routes', () => {
  const context = { deviceId: 'device', workspaceId: 'workspace' };
  it('uses the authenticated workspace when the employee route omits it', () => {
    expect(resolveAuthenticatedConversationWorkspaceId(context, 'device', null)).toBe('workspace');
    expect(resolveAuthenticatedConversationWorkspaceId(context, 'device', 'workspace')).toBe(
      'workspace'
    );
  });
  it('waits for authentication and rejects conflicting scope', () => {
    expect(resolveAuthenticatedConversationWorkspaceId(null, 'device', null)).toBeNull();
    expect(resolveAuthenticatedConversationWorkspaceId(context, 'other-device', null)).toBeNull();
    expect(
      resolveAuthenticatedConversationWorkspaceId(context, 'device', 'other-workspace')
    ).toBeNull();
    expect(
      resolveAuthenticatedConversationWorkspaceId({ deviceId: 'device' }, 'device', null)
    ).toBeNull();
  });
  it('uses authenticated device metadata when the runtime context is still hydrating', () => {
    expect(
      resolveAuthenticatedConversationWorkspaceId(null, 'device', null, {
        deviceId: 'device',
        workspaceId: 'workspace',
      })
    ).toBe('workspace');
    expect(
      resolveAuthenticatedConversationWorkspaceId(null, 'device', null, {
        deviceId: 'other-device',
        workspaceId: 'workspace',
      })
    ).toBeNull();
  });
});

describe('authenticated employee selection for a deep-linked chat', () => {
  const selection = {
    deviceId: 'agle-device',
    workspaceId: 'workspace',
    primaryAgentId: 'aglit-agle-agent',
  };

  it('never substitutes the selected employee for an existing chat owner', () => {
    expect(
      resolveAuthenticatedConversationAgentId(
        null,
        'agle-device',
        'workspace',
        { sessionId: 'deep-link' },
        selection
      )
    ).toBeNull();
    expect(
      resolveAuthenticatedConversationAgentId(
        null,
        'other-device',
        'workspace',
        { sessionId: 'deep-link' },
        selection
      )
    ).toBeNull();
    expect(
      resolveAuthenticatedConversationAgentId(
        null,
        'agle-device',
        'workspace',
        {
          sessionId: 'deep-link',
          descriptor: {
            sessionId: 'deep-link',
            agentId: 'aglit-eglit-agent',
            deviceId: 'agle-device',
            workspaceId: 'workspace',
          },
        },
        selection
      )
    ).toBe('aglit-eglit-agent');
  });
});
