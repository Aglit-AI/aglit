import * as ExpoCrypto from 'expo-crypto';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const bytesToBase64 = bytes => {
  let result = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const triplet = (a << 16) | (b << 8) | c;
    result += BASE64_CHARS[(triplet >> 18) & 0x3f];
    result += BASE64_CHARS[(triplet >> 12) & 0x3f];
    result += index + 1 < bytes.length ? BASE64_CHARS[(triplet >> 6) & 0x3f] : '=';
    result += index + 2 < bytes.length ? BASE64_CHARS[triplet & 0x3f] : '=';
  }
  return result;
};
const toBase64Url = value => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
export const createOAuthNonce = () =>
  typeof ExpoCrypto.randomUUID === 'function'
    ? ExpoCrypto.randomUUID()
    : typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 18)}`;
export const createXPkceCodeVerifier = () => {
  if (typeof ExpoCrypto.getRandomBytes !== 'function') {
    throw new Error('X Sign In is unavailable because secure random bytes are not supported.');
  }
  const bytes = ExpoCrypto.getRandomBytes(48);
  return toBase64Url(bytesToBase64(bytes));
};
export const createXPkceCodeChallenge = async codeVerifier => {
  if (typeof ExpoCrypto.digestStringAsync !== 'function') {
    throw new Error('X Sign In is unavailable because SHA-256 hashing is not supported.');
  }
  const digest = await ExpoCrypto.digestStringAsync('SHA-256', codeVerifier, {
    encoding: 'base64',
  });
  return toBase64Url(digest);
};
export const buildXPkceAuthorizeUrl = params => {
  const searchParams = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: 'users.read tweet.read offline.access',
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `https://x.com/i/oauth2/authorize?${searchParams.toString()}`;
};
