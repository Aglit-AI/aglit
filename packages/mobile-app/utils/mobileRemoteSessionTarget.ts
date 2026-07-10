export const resolveTargetDeviceId = (
  mountedChatTarget: unknown,
  fallbackDeviceId: string | null
): string | null => {
  if (mountedChatTarget && typeof mountedChatTarget === 'object') {
    const deviceId = (mountedChatTarget as { deviceId?: unknown }).deviceId;
    if (typeof deviceId === 'string' && deviceId.trim().length > 0) {
      return deviceId.trim();
    }
  }
  return fallbackDeviceId;
};
