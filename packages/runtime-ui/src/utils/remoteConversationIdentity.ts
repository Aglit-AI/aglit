/** Resolve routing only within the authenticated device context.
 * An existing chat's explicit owner can differ from the device's current assistant.
 * These identifiers never replace backend authorization. */
export const resolveAuthenticatedConversationEmployeeId = (
  context: { deviceId?: string; resolvedEmployeeId?: string } | null,
  deviceId: string | null,
  existingChat?: {
    sessionId: string | null;
    descriptor?: {
      sessionId: string;
      employeeId: string;
      deviceId?: string | null;
    };
  }
): string | null => {
  if (!deviceId || context?.deviceId !== deviceId) {
    return null;
  }
  const descriptor = existingChat?.descriptor;
  if (
    existingChat?.sessionId &&
    descriptor?.sessionId === existingChat.sessionId &&
    descriptor.deviceId === deviceId &&
    descriptor.employeeId.trim()
  ) {
    return descriptor.employeeId.trim();
  }
  if (existingChat?.sessionId) {
    return null;
  }
  return context.resolvedEmployeeId?.trim() || null;
};
