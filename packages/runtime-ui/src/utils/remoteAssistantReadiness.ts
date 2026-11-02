/** Presentation readiness only; requests still pass endpoint authorization. */
export function resolvedRemoteAssistantId(input: {
  authReady: boolean;
  deviceId?: string | null;
  context?: { deviceId?: string; authenticatedEmail?: string; resolvedAgentId?: string } | null;
}): string | null {
  const deviceId = input.deviceId?.trim();
  const context = input.context;
  return input.authReady && deviceId && context?.deviceId?.trim() === deviceId &&
    context.authenticatedEmail?.trim()
    ? context.resolvedAgentId?.trim() || null
    : null;
}
