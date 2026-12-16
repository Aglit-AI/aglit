import { createPublicApiClient, type PublicApiUserResponse } from '@aglit-ai/public-api-client';
import { forgetSignedOutBrowserEnrollment, hasRemoteClientEnrollment } from '@aglit-ai/public-api-client/browser-device-identity';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { runtimeAPI } from '../api/runtime-api';
import { clearPendingDeviceApproval } from './accountDeviceApproval';

import {
  clearPublicChatAuthSessionId,
  clearPublicChatSessionOwnerToken,
  clearPublicRuntimeApiKey,
  clearSignedOutBrowserSessions,
  getRemotePublicApiAuthHeaders,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserEmail,
} from '../config/api';
import { invalidateRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

export async function logoutRemoteAuthSession(params: {
  sessionId?: string | null;
  includeUserOauth?: boolean;
  homeOrigin?: string;
}): Promise<{ enrollmentPending: boolean; signedOut: boolean; revocationUnconfirmed?: boolean; cleanupFailed?: boolean }> {
  invalidateRemoteDeviceInventory();
  clearPendingDeviceApproval();
  let enrollmentPending = false;
  let revocationUnconfirmed = false;
  let cleanupFailed = false;
  let browserScope: { account: string; clientInstanceId: string } | undefined;
  let endSecuritySignOut: (() => void) | undefined;
  try {
    if (typeof window !== 'undefined') {
      const account = getRemoteUserEmail()?.trim().toLowerCase();
      const logoutHeaders = getRemotePublicApiAuthHeaders();
      const deviceId = getRemoteDeviceId();
      const native = isNativeRemoteSessionContext();
      if (account) {
        const clientInstanceId = getRemoteSessionClientId();
        const assertScope = runtimeAPI.captureSecurityScope();
        const enrolled = Boolean(deviceId && hasRemoteClientEnrollment(deviceId, account));
        // Revocation needs an established encrypted session. Restore the existing
        // enrollment before the sign-out guard closes the bootstrap path.
        if (!native && enrolled && !getRemoteSessionToken()) {
          await runtimeAPI.repairSecurityBinding('missing_session').catch(() => false);
          try { assertScope(); }
          catch { return { enrollmentPending, signedOut: false }; }
        }
        endSecuritySignOut = runtimeAPI.beginSecuritySignOut();
        if (deviceId && (getRemoteSessionToken() || enrolled)) {
          try {
            enrollmentPending = (await runtimeAPI.revokeSecurityEnrollment(deviceId)).teamDeliveryPending;
          } catch {
            revocationUnconfirmed = enrollmentPending = true;
          }
        }
        // Never clear a different account or device if the selected scope changed
        // while revocation was in flight.
        try { assertScope(); }
        catch { return { enrollmentPending, signedOut: false }; }
        try {
          await runtimeAPI.clearSignedOutSecurityCredentials();
        } catch {
          cleanupFailed = enrollmentPending = true;
        }
        if (!native) {
          browserScope = { account, clientInstanceId };
          try { await forgetSignedOutBrowserEnrollment(account, clientInstanceId); }
          catch { cleanupFailed = enrollmentPending = true; }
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
      // The homepage can have a separate host-only session. Use only its
      // own cookies and never sign out another account on the return page.
      if (!native && account && params.homeOrigin && params.homeOrigin !== window.location.origin) {
        const home = createPublicApiClient({ baseUrl: params.homeOrigin, credentials: 'include' });
        try {
          const signal = AbortSignal.timeout(8000);
          const { user } = await home.invoke('/users/me', {}, { signal }) as PublicApiUserResponse;
          if (user?.email?.trim().toLowerCase() === account &&
              getRemoteUserEmail()?.trim().toLowerCase() === account) {
            await home.invoke('/users/me/logout', {}, { signal });
          }
        } catch {
          // The homepage independently verifies the result and offers retry.
        }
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
    }
    clearPublicChatAuthSessionId();
    clearPublicRuntimeApiKey();
    if (browserScope) {
      try { clearSignedOutBrowserSessions(browserScope.account, browserScope.clientInstanceId); }
      catch { cleanupFailed = enrollmentPending = true; }
    }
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
    return { enrollmentPending, signedOut: true, revocationUnconfirmed, cleanupFailed };
  } finally {
    endSecuritySignOut?.();
  }
}
