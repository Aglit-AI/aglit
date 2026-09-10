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
});
