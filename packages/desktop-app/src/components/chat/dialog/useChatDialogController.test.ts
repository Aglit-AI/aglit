import { resolveSessionIdForRef } from './useChatDialogController';

describe('resolveSessionIdForRef', () => {
  const normalize = (value?: string | null) => {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'hidden') {
      return null;
    }
    return trimmed;
  };

  it('prefers explicit sessionId', () => {
    const result = resolveSessionIdForRef({
      sessionId: ' session-1 ',
      initialSessionId: 'session-2',
      currentSessionId: 'session-3',
      previousSessionId: 'session-4',
      normalize,
    });
    expect(result).toBe('session-1');
  });

  it('falls back to initial session when sessionId is missing', () => {
    const result = resolveSessionIdForRef({
      sessionId: null,
      initialSessionId: 'session-2',
      currentSessionId: 'session-3',
      previousSessionId: 'session-4',
      normalize,
    });
    expect(result).toBe('session-2');
  });

  it('falls back to current session when initial is missing', () => {
    const result = resolveSessionIdForRef({
      sessionId: null,
      initialSessionId: null,
      currentSessionId: 'session-3',
      previousSessionId: 'session-4',
      normalize,
    });
    expect(result).toBe('session-3');
  });

  it('retains previous session when no new ids are available', () => {
    const result = resolveSessionIdForRef({
      sessionId: null,
      initialSessionId: null,
      currentSessionId: null,
      previousSessionId: 'session-4',
      normalize,
    });
    expect(result).toBe('session-4');
  });

  it('ignores hidden sentinel values', () => {
    const result = resolveSessionIdForRef({
      sessionId: 'hidden',
      initialSessionId: 'session-2',
      currentSessionId: null,
      previousSessionId: null,
      normalize,
    });
    expect(result).toBe('session-2');
  });
});
