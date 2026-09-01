import {
  conflictsWithConcreteRemoteChatSession,
  resolveRemoteChatSessionId,
} from './remoteChatRouteSession';

const CONCRETE_PATH = '/devices/device-1/workspaces/workspace-1/chats/new-session';

describe('remoteChatRouteSession', () => {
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
        pathname: '/devices/device-1/workspaces/workspace-1/chats',
        storedSessionId: 'created-session',
      })
    ).toBe('created-session');
  });

  it('rejects a stale nonempty dialog update that conflicts with the concrete pathname', () => {
    expect(conflictsWithConcreteRemoteChatSession(CONCRETE_PATH, 'old-session')).toBe(true);
    expect(conflictsWithConcreteRemoteChatSession(CONCRETE_PATH, 'new-session')).toBe(false);
  });

  it('keeps the routed store session authoritative after a transient pathname flatten', () => {
    const flattenedPath = '/devices/device-1/workspaces/workspace-1/chats';

    expect(
      conflictsWithConcreteRemoteChatSession(flattenedPath, 'old-session', 'new-session')
    ).toBe(true);
    expect(
      conflictsWithConcreteRemoteChatSession(flattenedPath, 'new-session', 'new-session')
    ).toBe(false);
  });

  it('keeps a concrete pathname authoritative over a stale routed store value', () => {
    expect(conflictsWithConcreteRemoteChatSession(CONCRETE_PATH, 'old-session', 'old-session')).toBe(
      true
    );
  });

  it('keeps the mounted session authoritative when both pathname and route store are stale', () => {
    const flattenedPath = '/devices/device-1/workspaces/workspace-1/chats';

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
