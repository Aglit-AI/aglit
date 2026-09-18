import {
  conflictsWithConcreteRemoteChatSession,
  normalizeExplicitRemoteAgentId,
  resolveRemoteChatSessionId,
} from './remoteChatRouteSession';

const CONCRETE_PATH = '/employees/device-1/chats/new-session';

describe('remoteChatRouteSession', () => {
  it('preserves an explicit root assistant for a concrete chat instead of selecting another agent', () => {
    expect(normalizeExplicitRemoteAgentId(' root-agent ', true)).toBe('root-agent');
    expect(normalizeExplicitRemoteAgentId('root-agent', false)).toBeNull();
    expect(normalizeExplicitRemoteAgentId('aglit-agle-agent', true)).toBe('aglit-agle-agent');
    expect(normalizeExplicitRemoteAgentId(' ', true)).toBeNull();
  });

  it('keeps a concrete pathname authoritative over stale hydrated store state', () => {
    expect(
      resolveRemoteChatSessionId({
        pathname: CONCRETE_PATH,
        storedSessionId: 'old-session',
      })
    ).toBe('new-session');
  });

  it('uses hydrated state when the route does not name a concrete chat', () => {
    expect(
      resolveRemoteChatSessionId({
        pathname: '/employees/device-1/chats',
        storedSessionId: 'created-session',
      })
    ).toBe('created-session');
  });

  it('rejects a stale nonempty dialog update that conflicts with the concrete pathname', () => {
    expect(conflictsWithConcreteRemoteChatSession(CONCRETE_PATH, 'old-session')).toBe(true);
    expect(conflictsWithConcreteRemoteChatSession(CONCRETE_PATH, 'new-session')).toBe(false);
  });

  it('keeps the routed store session authoritative after a transient pathname flatten', () => {
    const flattenedPath = '/employees/device-1/chats';

    expect(
      conflictsWithConcreteRemoteChatSession(flattenedPath, 'old-session', 'new-session')
    ).toBe(true);
    expect(
      conflictsWithConcreteRemoteChatSession(flattenedPath, 'new-session', 'new-session')
    ).toBe(false);
  });

  it('keeps a concrete pathname authoritative over a stale routed store value', () => {
    expect(
      conflictsWithConcreteRemoteChatSession(CONCRETE_PATH, 'old-session', 'old-session')
    ).toBe(true);
  });

  it('keeps the mounted session authoritative when both pathname and route store are stale', () => {
    const flattenedPath = '/employees/device-1/chats';

    expect(
      conflictsWithConcreteRemoteChatSession(
        flattenedPath,
        'old-session',
        'old-session',
        'new-session'
      )
    ).toBe(true);
    expect(
      conflictsWithConcreteRemoteChatSession(
        flattenedPath,
        'new-session',
        'old-session',
        'new-session'
      )
    ).toBe(false);
  });
});
