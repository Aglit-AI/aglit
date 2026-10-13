import { createPublicApiClient, verifyRemoteBootstrapIdentity, commitNativeRemoteBootstrap } from '@aglit-ai/public-api-client';

import { API_BASE_URL } from '../config';
import {
  getPinnedRemoteDeviceId,
  getRemoteSessionToken,
  clearPublicChatAuthSessionId,
  clearRemoteSession,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  setRemoteSessionId,
  setRemoteSessionToken,
  setRemoteUserEmail,
} from '../utils/remoteSessionStorage';

let authenticatedAccount: string | null = null;
export const setWebRemoteAuthenticatedAccount = (email: string | null) => {
  authenticatedAccount = email?.trim().toLowerCase() || null;
};
export const getWebRemoteAuthenticationScope = () => JSON.stringify([
  authenticatedAccount, getPinnedRemoteDeviceId(),
  typeof window === 'undefined' ? null : (window as any).__AGLIT_NATIVE_SESSION_SCOPE__ ?? null,
]);
const channelScope = getWebRemoteAuthenticationScope;

export const webPublicApiClient = createPublicApiClient({
  baseUrl: API_BASE_URL,
  credentials: 'include',
  security: {
    verifyDeviceIdentity: verifyRemoteBootstrapIdentity,
    onAuthenticatedBootstrapCommitted: (bootstrap, clientEncryptionPublicKey) =>
      commitNativeRemoteBootstrap(bootstrap, clientEncryptionPublicKey, {
        accountId: authenticatedAccount, deviceId: getPinnedRemoteDeviceId(),
      }),
    setRemoteSessionToken,
    setRemoteSessionId,
    setRemoteUserEmail,
    setPublicChatAuthSessionId,
    setPublicChatSessionOwnerToken,
    clearRemoteSessionToken: clearRemoteSession,
    clearRemoteSessionId: clearRemoteSession,
    clearPublicChatAuthSessionId,
  },
});

const resolvedWebPublicApiSecurity = webPublicApiClient.security;
if (!resolvedWebPublicApiSecurity) {
  throw new Error('Web public API security manager failed to initialize.');
}

export const webPublicApiSecurity: NonNullable<typeof webPublicApiClient.security> =
  resolvedWebPublicApiSecurity;

webPublicApiSecurity.configureRuntimeSecurity({
  getEncryptionStorageKey: () => 'web-verified-channel-v2:' + channelScope(),
  getAuthenticationScopeKey: channelScope,
  getDeviceId: getPinnedRemoteDeviceId,
  getAuthenticatedEmail: () => authenticatedAccount,
  getRemoteSessionToken,
  getRemoteSessionClientId: () => typeof window === 'undefined' ? null : window.localStorage.getItem('aglit.remoteSession.clientId'),
  isRemoteUserChat: () => true,
});
