export const VOICE_WEBSOCKET_PROTOCOL = 'aglit-voice-v1';
export const VOICE_WEBSOCKET_PATHS = new Set([
  '/voice/ws',
  '/remote-access/api/voice/ws',
  '/remote-access/user/api/voice/ws',
  '/remote-access/public/api/voice/ws',
]);
export const isVoiceWebSocketPath = (pathname: string): boolean =>
  VOICE_WEBSOCKET_PATHS.has(pathname);
const SESSION_PROTOCOL_PREFIX = 'aglit-voice-session-v1.';
const USER_PROTOCOL_PREFIX = 'aglit-voice-user-v1.';

const decodeCredential = (encoded: string): string => {
  if (!/^[A-Za-z0-9_-]{1,5462}$/.test(encoded)) throw new Error('Invalid voice credential protocol');
  const binary = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'));
  if (btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') !== encoded)
    throw new Error('Invalid voice credential protocol');
  const value = new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(binary, char => char.charCodeAt(0))
  );
  if (!value || value.length > 4096 || /[\x00-\x20\x7f]/.test(value))
    throw new Error('Invalid voice credential protocol');
  return value;
};

/** Only use on the voice upgrade path; all other WebSocket protocols are untouched. */
export const readVoiceWebSocketProtocol = (header: string | null): {
  sessionToken: string | null;
  userToken: string | null;
  hasCredentialProtocols: boolean;
} => {
  if (!header) return { sessionToken: null, userToken: null, hasCredentialProtocols: false };
  if (header.length > 12000) throw new Error('Voice protocols too long');
  const protocols = header.split(',').map(value => value.trim());
  const credentialProtocols = protocols.filter(value =>
    value.startsWith(SESSION_PROTOCOL_PREFIX) || value.startsWith(USER_PROTOCOL_PREFIX)
  );
  if (credentialProtocols.length === 0)
    return { sessionToken: null, userToken: null, hasCredentialProtocols: false };
  if (protocols[0] !== VOICE_WEBSOCKET_PROTOCOL || credentialProtocols.length > 2)
    throw new Error('Invalid voice credential protocols');
  const session = credentialProtocols.filter(value => value.startsWith(SESSION_PROTOCOL_PREFIX));
  const user = credentialProtocols.filter(value => value.startsWith(USER_PROTOCOL_PREFIX));
  if (session.length > 1 || user.length > 1) throw new Error('Duplicate voice credential protocol');
  return {
    sessionToken: session[0] ? decodeCredential(session[0].slice(SESSION_PROTOCOL_PREFIX.length)) : null,
    userToken: user[0] ? decodeCredential(user[0].slice(USER_PROTOCOL_PREFIX.length)) : null,
    hasCredentialProtocols: true,
  };
};
