import { remoteChatPreloadScopeKey, type RemoteChatPreloadScope } from './remoteChatPreloadScope';

const scope: RemoteChatPreloadScope = {
  isAuthenticated: true,
  sessionId: 'chat-1',
  deviceId: 'device-1',
  workspaceId: 'workspace-1',
  agentId: 'assistant-1',
  messageLimit: 40,
  toolExecutionLimit: 8,
  includeFullToolData: false,
  launchVersion: 0,
};

it('recognizes the validated owner after an ownerless initial read', () => {
  const discovery = { ...scope, agentId: null };
  expect(remoteChatPreloadScopeKey(discovery)).toBeNull();
  const completed = remoteChatPreloadScopeKey({ ...discovery, agentId: 'assistant-1' });
  expect(completed).not.toBeNull();
  expect(remoteChatPreloadScopeKey(scope)).toBe(completed);
});

it.each(['sessionId', 'deviceId', 'workspaceId', 'agentId'] as const)(
  'does not reuse history across a changed %s',
  field => {
    expect(remoteChatPreloadScopeKey({ ...scope, [field]: 'other' })).not.toBe(
      remoteChatPreloadScopeKey(scope)
    );
    expect(remoteChatPreloadScopeKey({ ...scope, [field]: null })).toBeNull();
  }
);

it('requires a new read after logout, option changes, or an explicit launch retry', () => {
  expect(remoteChatPreloadScopeKey({ ...scope, isAuthenticated: false })).toBeNull();
  for (const change of [
    { messageLimit: 50 },
    { toolExecutionLimit: 50 },
    { includeFullToolData: true },
    { launchVersion: 1 },
  ]) {
    expect(remoteChatPreloadScopeKey({ ...scope, ...change })).not.toBe(
      remoteChatPreloadScopeKey(scope)
    );
  }
});

it('keeps delimiter-containing identities distinct', () => {
  expect(remoteChatPreloadScopeKey({ ...scope, deviceId: 'a:b', workspaceId: 'c' })).not.toBe(
    remoteChatPreloadScopeKey({ ...scope, deviceId: 'a', workspaceId: 'b:c' })
  );
});
