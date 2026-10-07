import { publishRemoteChatSessionId } from './publishRemoteChatSessionId';

describe('remote chat session publication', () => {
  it('publishes a newly created session before deferred React state work runs', () => {
    const sessionRef = { current: null as string | null };
    let renderedSession: string | null = null;
    const pendingRenders: Array<() => void> = [];
    const setSessionId = (next: string | null) => {
      pendingRenders.push(() => {
        renderedSession = next;
      });
    };
    const notifications: Array<string | null> = [];
    const publish = (next: string | null) => {
      if (publishRemoteChatSessionId(sessionRef, setSessionId, next)) {
        notifications.push(sessionRef.current);
      }
    };

    publish(' created-session ');
    expect(renderedSession).toBeNull();
    expect(sessionRef.current).toBe('created-session');
    expect(notifications).toEqual(['created-session']);
    // Duplicate hydration before React commits must not announce the same chat twice.
    publish('created-session');
    expect(notifications).toEqual(['created-session']);
    pendingRenders.forEach(render => render());
    expect(renderedSession).toBe('created-session');

    publish(null);
    expect(renderedSession).toBe('created-session');
    expect(sessionRef.current).toBeNull();
    expect(notifications).toEqual(['created-session', null]);
    publish(' ');
    expect(notifications).toEqual(['created-session', null]);
    pendingRenders.forEach(render => render());
    expect(renderedSession).toBeNull();
  });
});
