import {
  clearPublicChatAuthSessionId,
  clearPublicChatSessionOwnerToken,
  clearPublicRuntimeApiKey,
} from '../config/api';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { deleteApiKey } from './symmetricCrypto';

export async function logoutRemoteAuthSession(params: {
  sessionId?: string | null;
  includeUserOauth?: boolean;
}): Promise<void> {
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

  if (params.includeUserOauth) {
    try {
      await fetch(`${window.location.origin}/oauth/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } catch {
      // Best effort only.
    }
  }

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
