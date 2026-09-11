import { resolveAuthenticatedConversationAgentId } from './remoteConversationIdentity';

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
    ).toBe('mike-agent');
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
