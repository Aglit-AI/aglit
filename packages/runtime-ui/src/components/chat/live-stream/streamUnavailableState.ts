export type StreamUnavailableKind =
  | 'remote-session'
  | 'permissions'
  | 'relay'
  | 'transport'
  | 'source';

export type StreamUnavailableState = {
  kind: StreamUnavailableKind;
  title: string;
  message: string;
  recovery: string;
};

const includesAny = (value: string, patterns: readonly string[]): boolean =>
  patterns.some(pattern => value.includes(pattern));

export const resolveStreamUnavailableState = (
  rawMessage: string | null | undefined
): StreamUnavailableState | null => {
  const message = rawMessage?.trim();
  if (!message) return null;

  const normalized = message.toLowerCase();
  if (
    includesAny(normalized, [
      'remote session is required',
      'missing_session',
      'invalid_session',
      'decrypt payload',
      'authentication required',
      'auth session',
    ])
  ) {
    return {
      kind: 'remote-session',
      title: 'Secure session needs repair',
      message,
      recovery:
        'Refreshing the selected device session and encrypted stream access. Retry if recovery does not complete.',
    };
  }
  if (
    includesAny(normalized, [
      'screen recording',
      'permission',
      'tcc',
      'capture access',
      'not authorized to capture',
    ])
  ) {
    return {
      kind: 'permissions',
      title: 'Screen capture permission is blocked',
      message,
      recovery:
        'Open Aglit AI on the selected device and allow Screen Recording, then retry the stream.',
    };
  }
  if (includesAny(normalized, ['turn', 'relay', 'ice failed', 'ice connection'])) {
    return {
      kind: 'relay',
      title: 'Secure video relay is unavailable',
      message,
      recovery:
        'The device session is valid, but WebRTC relay negotiation failed. Check the network and retry.',
    };
  }
  if (
    includesAny(normalized, [
      'webrtc',
      'handshake',
      'connection stalled',
      'reconnecting',
      'timed out',
      'network',
    ])
  ) {
    return {
      kind: 'transport',
      title: 'Live connection interrupted',
      message,
      recovery:
        'The secure session exists, but the live video connection failed. Reconnecting is safe.',
    };
  }
  return {
    kind: 'source',
    title: 'Stream source unavailable',
    message,
    recovery:
      'Confirm the selected device is online and the app, window, or display still exists, then retry.',
  };
};
