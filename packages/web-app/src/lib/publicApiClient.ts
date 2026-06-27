import { createPublicApiClient } from '@aglit-ai/public-api-client';

import { API_BASE_URL } from '../config';
import {
  clearPublicChatAuthSessionId,
  clearRemoteSession,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  setRemoteSessionId,
  setRemoteSessionToken,
  setRemoteUserEmail,
} from '../utils/remoteSessionStorage';

export const webPublicApiClient = createPublicApiClient({
  baseUrl: API_BASE_URL,
  credentials: 'include',
  security: {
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
