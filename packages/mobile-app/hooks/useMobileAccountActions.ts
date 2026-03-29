import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { GoogleSignin } from '@react-native-google-signin/google-signin';

import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

export function useMobileAccountActions(props: any) {
  const {
    clearAuthState,
    logAppEvent,
    hasSession,
    t,
    fetchWithRetry,
    apiBaseUrl,
    buildAuthHeaders,
    refreshAccessTokenSafely,
  } = props;
  const setShowAccountDrawer = useMobileAccountDrawerStore(state => state.setShowAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const publicApiClient = useMemo(() => createMobilePublicApiClient(apiBaseUrl), [apiBaseUrl]);

  const handleSignOut = useCallback(async () => {
    try {
      await GoogleSignin.signOut();
    } catch (error) {
      console.warn('Google sign-out failed', error);
    }
    await clearAuthState();
    setShowAccountDrawer(false);
    logAppEvent('signout_completed');
  }, [clearAuthState, logAppEvent, setShowAccountDrawer]);

  const openAccountDrawer = useCallback(() => {
    setShowAccountDrawer(true);
    logAppEvent('account_drawer_opened');
  }, [logAppEvent, setShowAccountDrawer]);

  const closeAccountDrawer = useCallback(() => {
    setShowAccountDrawer(false);
    logAppEvent('account_drawer_closed');
  }, [logAppEvent, setShowAccountDrawer]);

  const handleAccountSignOut = useCallback(() => {
    closeAccountDrawer();
    void handleSignOut();
  }, [closeAccountDrawer, handleSignOut]);

  const deleteAccount = useCallback(async () => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }
    if (isDeletingAccount) {
      return;
    }

    setIsDeletingAccount(true);
    try {
      const response = await fetchWithRetry(
        publicApiClient.resolveUrl('/users/me/delete-account', {
          reason: 'mobile-app-request',
        }),
        () => ({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(),
          },
          credentials: 'include',
          body: JSON.stringify({ reason: 'mobile-app-request' }),
        }),
        {
          onRetry: async (_attempt: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      const contentType = response.headers.get('content-type') || '';
      let message = t('webApp.appPortal.deleteAccountSuccess');

      if (contentType.includes('application/json')) {
        const data = await response.json();
        if (data?.message) {
          message = data.message;
        }
        if (!response.ok) {
          throw new Error(data?.error || message);
        }
      } else {
        const text = await response.text();
        if (text) {
          message = text;
        }
        if (!response.ok) {
          throw new Error(message || `HTTP ${response.status}`);
        }
      }

      await clearAuthState();
      setTimeout(() => {
        Alert.alert(t('settings.accountDeleted'), message);
      }, 300);
    } catch (error) {
      console.error('[Account] Failed to delete account', error);
      Alert.alert(
        t('settings.unableToDeleteAccount'),
        error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgainLater')
      );
      setShowAccountDrawer(false);
    } finally {
      setIsDeletingAccount(false);
    }
  }, [
    buildAuthHeaders,
    clearAuthState,
    publicApiClient,
    fetchWithRetry,
    hasSession,
    isDeletingAccount,
    refreshAccessTokenSafely,
    setIsDeletingAccount,
    setShowAccountDrawer,
    t,
  ]);

  useEffect(() => {
    setAccountSettingsDrawerState({
      closeAccountDrawer,
      handleAccountSignOut,
      isDeletingAccount,
    });
  }, [closeAccountDrawer, handleAccountSignOut, isDeletingAccount, setAccountSettingsDrawerState]);

  return {
    openAccountDrawer,
    closeAccountDrawer,
    handleAccountSignOut,
    deleteAccount,
  };
}
