import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { forgetSignedOutBrowserEnrollment, hasRemoteClientEnrollment } from '@aglit-ai/public-api-client/browser-device-identity';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { runtimeAPI } from '../api/runtime-api';
import { clearPendingDeviceApproval } from './accountDeviceApproval';

import {
  clearPublicChatAuthSessionId,
  clearPublicChatSessionOwnerToken,
  clearPublicRuntimeApiKey,
  getRemotePublicApiAuthHeaders,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserEmail,
} from '../config/api';
import { invalidateRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { deleteApiKey } from './symmetricCrypto';

export async function logoutRemoteAuthSession(params: {
  sessionId?: string | null;
  includeUserOauth?: boolean;
}): Promise<{ enrollmentPending: boolean; signedOut: boolean }> {
  invalidateRemoteDeviceInventory();
  clearPendingDeviceApproval();
  let enrollmentPending = false;
  const endSecuritySignOut = typeof window !== 'undefined' && getRemoteUserEmail()
    ? runtimeAPI.beginSecuritySignOut()
    : null;
  try {
    if (typeof window !== 'undefined') {
      const account = getRemoteUserEmail()?.trim().toLowerCase();
      const logoutHeaders = getRemotePublicApiAuthHeaders();
      const deviceId = getRemoteDeviceId();
      const native = isNativeRemoteSessionContext();
      if (account) {
        const clientInstanceId = getRemoteSessionClientId();
        const assertScope = runtimeAPI.captureSecurityScope();
        if (deviceId && (getRemoteSessionToken() || hasRemoteClientEnrollment(deviceId, account))) {
          try {
            enrollmentPending = (await runtimeAPI.revokeSecurityEnrollment(deviceId)).teamDeliveryPending;
          } catch {
            enrollmentPending = true;
          }
        }
        // Never clear a different account or device if the selected scope changed
        // while revocation was in flight.
        try { assertScope(); }
        catch { return { enrollmentPending, signedOut: false }; }
        try {
          await runtimeAPI.clearSignedOutSecurityCredentials();
        } catch {
          enrollmentPending = true;
        }
        if (!native) {
          try { await forgetSignedOutBrowserEnrollment(account, clientInstanceId); }
          catch { enrollmentPending = true; }
        }
      }
      // Device approval may replace the reported auth transport while the browser
      // still has a first-factor cookie. Account sign-out must revoke it too.
      // Authenticate the logout before clearing the browser's current user headers.
      const client = createPublicApiClient({
        baseUrl: window.location.origin,
        credentials: 'include',
      });
      if (getRemoteUserEmail()?.trim().toLowerCase() !== account) {
        return { enrollmentPending, signedOut: false };
      }
      try {
        await client.invoke('/users/me/logout', {}, { headers: logoutHeaders, signal: AbortSignal.timeout(8000) });
      } catch {
        // Local sign-out still finishes if the first-factor endpoint is offline.
      }
      const currentAccount = getRemoteUserEmail()?.trim().toLowerCase();
      if (currentAccount && currentAccount !== account) return { enrollmentPending, signedOut: false };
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
      return { enrollmentPending, signedOut: true };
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
      mobileBridge?.postMessage?.(JSON.stringify({ type: 'mobileAccountSignOut', enrollmentPending }));
    } catch {
      // Native sign-out notification is best effort after the web logout.
    }
    return { enrollmentPending, signedOut: true };
  } finally {
    endSecuritySignOut?.();
  }
}
