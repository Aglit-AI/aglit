import { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';

import { useMobileAccountSettingsDrawerStore } from '../../stores/mobile-account-settings-drawer-store';
import { useMobileChatHistoryStateStore } from '../../stores/mobile-chat-history-state-store';
import { useMobileChatSearchStore } from '../../stores/mobile-chat-search-store';

export function useUserSettingsActions(props: any) {
  const {
    hasSession,
    t,
    deleteAccount,
    executeChatTool,
    cancelPendingChatSchedule,
    closeChatModal,
    setChats,
    setTotalChatCount,
    setChatFetchLimit,
    setActiveChat,
    chatFetchLimitDefault,
  } = props;
  const setChatPage = useMobileChatHistoryStateStore(state => state.setChatPage);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const clearSearchState = useMobileChatSearchStore(state => state.clearSearchState);
  const [isClearingSessionData, setIsClearingSessionData] = useState(false);

  const confirmDeleteAccount = useCallback(() => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }

    Alert.alert(t('settings.deleteAccountTitle'), t('settings.deleteAccountMessage'), [
      { text: t('common.action.cancel'), style: 'cancel' },
      {
        text: t('settings.deleteAccount'),
        style: 'destructive',
        onPress: () => void deleteAccount(),
      },
    ]);
  }, [deleteAccount, hasSession, t]);

  const clearSessionData = useCallback(async () => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }
    if (isClearingSessionData) {
      return;
    }

    setIsClearingSessionData(true);
    try {
      await executeChatTool(
        { action: 'delete_all' },
        'UI: Clear all sessions from mobile settings data section'
      );
      cancelPendingChatSchedule();
      closeChatModal();
      setChats([]);
      clearSearchState();
      setTotalChatCount(0);
      setChatFetchLimit(chatFetchLimitDefault);
      setChatPage(0);
      setActiveChat(null);
      Alert.alert(t('settingsDialog.clearSessionData'), t('settingsDialog.sessionDataCleared'));
    } catch (error) {
      console.warn('Failed to clear session data:', error);
      Alert.alert(
        t('settingsDialog.clearSessionData'),
        error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
      );
    } finally {
      setIsClearingSessionData(false);
    }
  }, [
    cancelPendingChatSchedule,
    chatFetchLimitDefault,
    closeChatModal,
    executeChatTool,
    hasSession,
    isClearingSessionData,
    setActiveChat,
    setChatFetchLimit,
    setChatPage,
    setChats,
    clearSearchState,
    setIsClearingSessionData,
    setTotalChatCount,
    t,
  ]);

  const confirmClearSessionData = useCallback(() => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }
    Alert.alert(t('settingsDialog.clearSessionData'), t('settingsDialog.clearSessionDataConfirm'), [
      { text: t('common.action.cancel'), style: 'cancel' },
      {
        text: t('settingsDialog.clearAllSessions'),
        style: 'destructive',
        onPress: () => {
          void clearSessionData();
        },
      },
    ]);
  }, [clearSessionData, hasSession, t]);

  useEffect(() => {
    setAccountSettingsDrawerState({
      isClearingSessionData,
      confirmClearSessionData,
      confirmDeleteAccount,
    });
  }, [
    confirmClearSessionData,
    confirmDeleteAccount,
    isClearingSessionData,
    setAccountSettingsDrawerState,
  ]);

  return {
    clearSessionData,
    confirmClearSessionData,
    confirmDeleteAccount,
  };
}
