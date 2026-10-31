const normalizeSessionId = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const resolveWebRtcSignalingSessionId = (
  signalingSessionId: string | null | undefined,
  streamSessionId: string | null | undefined
): string | null => normalizeSessionId(signalingSessionId) ?? normalizeSessionId(streamSessionId);
