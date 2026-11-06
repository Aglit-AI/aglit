export const resolveInvocationEmployeeId = (
  ...candidates: Array<string | null | undefined>
): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

export const resolveSessionActionEmployeeId = (
  sessionId: string,
  conversation: { id: string; employeeId?: string | null } | null | undefined,
  currentSession: { id: string; employeeId?: string | null } | null | undefined,
  fallbackEmployeeId: string | null | undefined
): string | null =>
  resolveInvocationEmployeeId(
    conversation?.id === sessionId ? conversation.employeeId : null,
    currentSession?.id === sessionId ? currentSession.employeeId : null,
    fallbackEmployeeId
  );
