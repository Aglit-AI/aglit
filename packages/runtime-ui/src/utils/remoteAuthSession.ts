import { createPublicApiClient } from '@aglit-ai/public-api-client';

import {
  clearPublicChatAuthSessionId,
  clearPublicChatSessionOwnerToken,
  clearPublicRuntimeApiKey,
  getRemotePublicApiAuthHeaders,
} from '../config/api';
import { invalidateRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { deleteApiKey } from './symmetricCrypto';

export async function logoutRemoteAuthSession(params: {
  sessionId?: string | null;
  includeUserOauth?: boolean;
}): Promise<void> {
  invalidateRemoteDeviceInventory();
  if (typeof window !== 'undefined') {
    // Device approval may replace the reported auth transport while the browser
    // still has a first-factor cookie. Account sign-out must revoke it too.
    // Authenticate the logout before clearing the browser's current user headers.
    const client = createPublicApiClient({
      baseUrl: window.location.origin,
      credentials: 'include',
    });
    try {
      await client.invoke('/users/me/logout', {}, { headers: getRemotePublicApiAuthHeaders() });
    } catch {
      // Local sign-out must still finish when the server cannot be reached.
    }
  }

  const sessionId =
    typeof params.sessionId === 'string' && params.sessionId.trim().length > 0
      ? params.sessionId.trim()
      : null;

  if (sessionId) {
    clearPublicChatSessionOwnerToken(sessionId);
    await deleteApiKey(sessionId).catch(() => undefined);
  }
  clearPublicChatAuthSessionId();
  clearPublicRuntimeApiKey();
  const remoteScope = useRemoteScopeStore.getState();
  remoteScope.setAuthReady(false);
  remoteScope.clearContext();

  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__AGLIT_REMOTE_USER_TOKEN__;
  delete (window as any).__AGLIT_REMOTE_USER_TOKEN_TYPE__;
  invalidateRemoteDeviceInventory();

  try {
    const mobileBridge = (
      window as Window & {
        ReactNativeWebView?: { postMessage?: (message: string) => void };
      }
    ).ReactNativeWebView;
    mobileBridge?.postMessage?.(JSON.stringify({ type: 'mobileAccountSignOut' }));
  } catch {
    // The web logout is already complete; native notification is best effort.
  }
}
