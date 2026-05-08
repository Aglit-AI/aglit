import { useCallback, useEffect, useRef } from 'react';

import { useAnywhereAccessStore } from '../../stores/anywhere-access-store';
import { useMobileHomeRefreshStore } from '../../stores/mobile-home-refresh-store';

export function useHomePageLifecycle({
  hasSession,
  isRestoringSession,
  hasActiveRemoteSessionContext,
  activeChat,
  activeRemoteDeviceId,
  activeRemoteDeviceIdRef,
  chatFetchLimit,
  chatFetchLimitDefault,
  loadAgents,
  loadChats,
  loadTasks,
  loadHomeReferences,
  loadHomeWidgets,
  setAgents,
  setChats,
  setTasks,
  setAvailableHomeReferences,
  setHomeWidgets,
  setAgentsPage,
  setTotalChatCount,
  setChatFetchLimit,
  resetChatPage,
  setIsRestoringSession,
  setAgentsLoading,
  setChatsLoading,
  logAppEvent,
}) {
  const refreshingRef = useRef(false);
  const prevActiveChatRef = useRef(activeChat);
  const lastHomeBootstrapKeyRef = useRef(null);
  const homeResourceLoadersRef = useRef({
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
  });
  const setRefreshing = useMobileHomeRefreshStore(state => state.setRefreshing);
  const setRefreshHandler = useMobileHomeRefreshStore(state => state.setRefreshHandler);
  const clearRefreshState = useMobileHomeRefreshStore(state => state.clearRefreshState);
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  useEffect(() => {
    homeResourceLoadersRef.current = {
      loadAgents,
      loadChats,
      loadTasks,
      loadHomeReferences,
      loadHomeWidgets,
    };
  }, [loadAgents, loadChats, loadHomeReferences, loadHomeWidgets, loadTasks]);
  useEffect(() => {
    if (!hasSession) {
      setAgents([]);
      setChats([]);
      setTasks([]);
      setAvailableHomeReferences([]);
      setHomeWidgets([]);
      setAgentsPage(0);
      setTotalChatCount(0);
      setChatFetchLimit(chatFetchLimitDefault);
      resetChatPage();
      lastHomeBootstrapKeyRef.current = null;
      refreshingRef.current = false;
      clearRefreshState();
      return;
    }
    if (isRestoringSession) {
      return;
    }
    const resolvedActiveDeviceId = activeRemoteDeviceId ?? activeRemoteDeviceIdRef.current ?? null;
    if (showAnywhereAccessDialog) {
      return;
    }
    if (resolvedActiveDeviceId && !hasActiveRemoteSessionContext) {
      lastHomeBootstrapKeyRef.current = null;
      return;
    }
    const bootstrapKey = resolvedActiveDeviceId ?? 'no-device';
    if (lastHomeBootstrapKeyRef.current === bootstrapKey) {
      return;
    }
    lastHomeBootstrapKeyRef.current = bootstrapKey;
    const {
      loadAgents: runLoadAgents,
      loadChats: runLoadChats,
      loadTasks: runLoadTasks,
      loadHomeReferences: runLoadHomeReferences,
      loadHomeWidgets: runLoadHomeWidgets,
    } = homeResourceLoadersRef.current;
    if (resolvedActiveDeviceId) {
      void runLoadAgents();
      void runLoadChats(chatFetchLimitDefault, { reset: true });
    }
    void runLoadTasks();
    void runLoadHomeReferences();
    void runLoadHomeWidgets();
  }, [
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    chatFetchLimitDefault,
    clearRefreshState,
    hasSession,
    hasActiveRemoteSessionContext,
    isRestoringSession,
    resetChatPage,
    setAgents,
    setAgentsPage,
    setAvailableHomeReferences,
    setChatFetchLimit,
    setChats,
    setHomeWidgets,
    setTasks,
    setTotalChatCount,
  ]);
  useEffect(() => {
    if (prevActiveChatRef.current && !activeChat) {
      refreshingRef.current = false;
      clearRefreshState();
      setIsRestoringSession(false);
      setAgentsLoading(false);
      setChatsLoading(false);
    }
    prevActiveChatRef.current = activeChat;
  }, [activeChat, clearRefreshState, setAgentsLoading, setChatsLoading, setIsRestoringSession]);
  const handlePullToRefresh = useCallback(async () => {
    if (!hasSession || isRestoringSession || refreshingRef.current) {
      return;
    }
    if (showAnywhereAccessDialog) {
      return;
    }
    logAppEvent('pull_to_refresh_triggered');
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Refresh timeout')), 10000)
      );
      await Promise.race([
        Promise.all([
          loadAgents().catch(err => {
            console.warn('[handlePullToRefresh] loadAgents failed:', err);
          }),
          loadChats(chatFetchLimit).catch(err => {
            console.warn('[handlePullToRefresh] loadChats failed:', err);
          }),
          loadTasks().catch(err => {
            console.warn('[handlePullToRefresh] loadTasks failed:', err);
          }),
          loadHomeReferences().catch(err => {
            console.warn('[handlePullToRefresh] loadHomeReferences failed:', err);
          }),
          loadHomeWidgets().catch(err => {
            console.warn('[handlePullToRefresh] loadHomeWidgets failed:', err);
          }),
        ]),
        timeout,
      ]).catch(err => {
        console.warn('[handlePullToRefresh] timed out or failed:', err);
      });
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [
    chatFetchLimit,
    hasSession,
    isRestoringSession,
    loadAgents,
    loadChats,
    loadHomeReferences,
    loadHomeWidgets,
    loadTasks,
    logAppEvent,
    showAnywhereAccessDialog,
    setRefreshing,
  ]);
  useEffect(() => {
    setRefreshHandler(handlePullToRefresh);
    return () => {
      refreshingRef.current = false;
      setRefreshHandler(null);
      clearRefreshState();
    };
  }, [clearRefreshState, handlePullToRefresh, setRefreshHandler]);
}
