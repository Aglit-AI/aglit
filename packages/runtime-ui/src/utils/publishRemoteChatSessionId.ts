const normalizeSessionId = (value: string | null): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** Publish session identity synchronously before React schedules its state update. */
export const publishRemoteChatSessionId = (
  sessionRef: { current: string | null },
  setSessionId: (sessionId: string | null) => void,
  nextSessionId: string | null
): boolean => {
  const previous = normalizeSessionId(sessionRef.current);
  const next = normalizeSessionId(nextSessionId);
  sessionRef.current = next;
  setSessionId(next);
  return previous !== next;
};
