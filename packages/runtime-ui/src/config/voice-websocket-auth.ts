const VOICE_PROTOCOL = 'aglit-voice-v1';
const SESSION_PROTOCOL = 'aglit-voice-session-v1.';
const USER_PROTOCOL = 'aglit-voice-user-v1.';

const encodeCredential = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

/** Browsers cannot set upgrade headers. Keep credentials in offered protocols, never in the URL. */
export const voiceWebSocketProtocols = (
  sessionToken: string | null,
  userToken: string | null
): string[] => [
  VOICE_PROTOCOL,
  ...(sessionToken ? [`${SESSION_PROTOCOL}${encodeCredential(sessionToken)}`] : []),
  ...(userToken ? [`${USER_PROTOCOL}${encodeCredential(userToken)}`] : []),
];
