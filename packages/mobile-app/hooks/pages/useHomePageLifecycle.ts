import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';

import type { MobileAnalyticsParams } from '../../analytics';
import { useAnywhereAccessStore } from '../../stores/anywhere-access-store';
import { useMobileHomeRefreshStore } from '../../stores/mobile-home-refresh-store';
import { useMobileRemoteAuthStore } from '../../stores/mobile-remote-auth-store';
import type {
  ActiveChatTarget,
  AgentSummary,
  ConversationSummary,
  HomeTrackedReference,
  TaskSummary,
} from '../../types/mobileApp';

type LoadChatsOptions = {
  reset?: boolean;
};

export type UseHomePageLifecycleProps = {
  hasSession: boolean;
  isRestoringSession: boolean;
  remoteAuthBootstrapReady: boolean;
  hasActiveRemoteSessionContext: boolean;
  activeChat: ActiveChatTarget | null;
  activeRemoteDeviceId: string | null;
  activeRemoteWorkspaceId: string | null;
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  chatFetchLimit: number;
  chatFetchLimitDefault: number;
  loadAgents: () => Promise<void>;
  loadChats: (limit?: number, options?: LoadChatsOptions) => Promise<void>;
  loadTasks: () => Promise<void>;
  loadHomeReferences: () => Promise<void>;
  setAgents: (agents: AgentSummary[]) => void;
  setChats: (chats: ConversationSummary[]) => void;
  setTasks: (tasks: TaskSummary[]) => void;
  setAvailableHomeReferences: (references: HomeTrackedReference[]) => void;
  setAgentsPage: (page: number) => void;
  setTotalChatCount: (count: number) => void;
  setChatFetchLimit: (limit: number) => void;
  resetChatPage: () => void;
  setIsRestoringSession: (value: boolean) => void;
  setAgentsLoading: (value: boolean) => void;
  setChatsLoading: (value: boolean) => void;
  logAppEvent: (eventName: string, params?: MobileAnalyticsParams) => void;
};

export function useHomePageLifecycle({
  hasSession,
  isRestoringSession,
  remoteAuthBootstrapReady,
  hasActiveRemoteSessionContext,
  activeChat,
  activeRemoteDeviceId,
  activeRemoteWorkspaceId,
  activeRemoteDeviceIdRef,
  chatFetchLimit,
  chatFetchLimitDefault,
  loadAgents,
  loadChats,
  loadTasks,
  loadHomeReferences,
  setAgents,
  setChats,
  setTasks,
  setAvailableHomeReferences,
  setAgentsPage,
  setTotalChatCount,
  setChatFetchLimit,
  resetChatPage,
  setIsRestoringSession,
  setAgentsLoading,
  setChatsLoading,
  logAppEvent,
}: UseHomePageLifecycleProps): void {
  const storeRemoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.remoteAuthBootstrapReady
  );
  const storeHasActiveRemoteSessionContext = useMobileRemoteAuthStore(
    state => state.hasActiveRemoteSessionContext
  );
  const effectiveRemoteAuthBootstrapReady =
    storeRemoteAuthBootstrapReady || remoteAuthBootstrapReady;
  const effectiveHasActiveRemoteSessionContext =
    storeHasActiveRemoteSessionContext || hasActiveRemoteSessionContext;
  const refreshingRef = useRef(false);
  const prevActiveChatRef = useRef(activeChat);
  const lastHomeBootstrapKeyRef = useRef<string | null>(null);
  const homeResourceLoadersRef = useRef({
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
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
    };
  }, [loadAgents, loadChats, loadHomeReferences, loadTasks]);

  useEffect(() => {
    if (!hasSession) {
      setAgents([]);
      setChats([]);
      setTasks([]);
      setAvailableHomeReferences([]);
      setAgentsPage(0);
      setTotalChatCount(0);
      setChatFetchLimit(chatFetchLimitDefault);
      resetChatPage();
      lastHomeBootstrapKeyRef.current = null;
      refreshingRef.current = false;
      clearRefreshState();
      return;
    }

    if (isRestoringSession || !effectiveRemoteAuthBootstrapReady) {
      lastHomeBootstrapKeyRef.current = null;
      return;
    }

    const resolvedActiveDeviceId = activeRemoteDeviceId ?? activeRemoteDeviceIdRef.current ?? null;
    const resolvedActiveWorkspaceId =
      typeof activeRemoteWorkspaceId === 'string' && activeRemoteWorkspaceId.trim().length > 0
        ? activeRemoteWorkspaceId.trim()
        : null;
    if (showAnywhereAccessDialog) {
      return;
    }

    const bootstrapKey = resolvedActiveDeviceId
      ? `${resolvedActiveDeviceId}:${resolvedActiveWorkspaceId ?? 'no-workspace'}:${
          effectiveHasActiveRemoteSessionContext ? 'ready' : 'pending'
        }`
      : 'no-device';
    if (lastHomeBootstrapKeyRef.current === bootstrapKey) {
      return;
    }
    lastHomeBootstrapKeyRef.current = bootstrapKey;

    const {
      loadAgents: runLoadAgents,
      loadChats: runLoadChats,
      loadTasks: runLoadTasks,
      loadHomeReferences: runLoadHomeReferences,
    } = homeResourceLoadersRef.current;
    if (resolvedActiveDeviceId && !effectiveHasActiveRemoteSessionContext) {
      void runLoadHomeReferences();
      return;
    }
    if (resolvedActiveDeviceId) {
      void runLoadAgents();
      void runLoadChats(chatFetchLimitDefault, { reset: true });
    }
    void runLoadTasks();
    void runLoadHomeReferences();
  }, [
    activeRemoteDeviceId,
    activeRemoteWorkspaceId,
    activeRemoteDeviceIdRef,
    chatFetchLimitDefault,
    clearRefreshState,
    hasSession,
    effectiveHasActiveRemoteSessionContext,
    isRestoringSession,
    effectiveRemoteAuthBootstrapReady,
    resetChatPage,
    setAgents,
    setAgentsPage,
    setAvailableHomeReferences,
    setChatFetchLimit,
    setChats,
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
    if (
      !hasSession ||
      isRestoringSession ||
      !effectiveRemoteAuthBootstrapReady ||
      refreshingRef.current
    ) {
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
    effectiveRemoteAuthBootstrapReady,
    loadAgents,
    loadChats,
    loadHomeReferences,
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
