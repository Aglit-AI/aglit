import { useCallback, useEffect, useRef } from 'react';

import type { ConversationSearchResult } from '@aglit-ai/types';

import { useMobileChatHistoryStateStore } from '../stores/mobile-chat-history-state-store';
import { useMobileMainSectionStore } from '../stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from '../stores/mobile-nav-drawer-store';
import { useMobileChatSearchStore } from '../stores/mobile-chat-search-store';

type AnalyticsValue = string | number | boolean | null | undefined;

type UseMobileChatSearchNavigationProps = {
  hasSession: boolean;
  logAppEvent: (eventName: string, params?: Record<string, AnalyticsValue>) => void;
  chats: readonly unknown[];
  totalChatCount: number;
  loadChats: (
    limit?: number,
    options?: {
      incremental?: boolean;
      reset?: boolean;
    }
  ) => Promise<void>;
  chatFetchLimit: number;
  accessTokenVersion: number;
  remoteSessionCookieResetKey: number;
  activeRemoteDeviceId: string | null;
  activeRemoteWorkspaceId: string | null;
  activeRemoteDeviceShared: boolean;
  fetchChatPreviewDataUrl: (value: string) => Promise<string | null>;
  previewDebug: (message: string, details?: Record<string, unknown>) => void;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export function useMobileChatSearchNavigation(props: UseMobileChatSearchNavigationProps) {
  const {
    hasSession,
    logAppEvent,
    chats,
    totalChatCount,
    loadChats,
    chatFetchLimit,
    accessTokenVersion,
    remoteSessionCookieResetKey,
    activeRemoteDeviceId,
    activeRemoteWorkspaceId,
    activeRemoteDeviceShared,
    fetchChatPreviewDataUrl,
    previewDebug,
  } = props;
  const setChatPage = useMobileChatHistoryStateStore(state => state.setChatPage);
  const setDrawerInputState = useMobileChatHistoryStateStore(state => state.setDrawerInputState);
  const setSelectedMainSection = useMobileMainSectionStore(state => state.setSelectedMainSection);
  const setShowNavDrawer = useMobileNavDrawerStore(state => state.setShowNavDrawer);
  const setSearchResults = useMobileChatSearchStore(state => state.setSearchResults);
  const setShowSearchResults = useMobileChatSearchStore(state => state.setShowSearchResults);
  const setIsSearching = useMobileChatSearchStore(state => state.setIsSearching);
  const setSearchQuery = useMobileChatSearchStore(state => state.setSearchQuery);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const searchChats = useCallback(
    async (query: string) => {
      if (!hasSession) {
        return;
      }

      if (!activeRemoteDeviceId) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      if (!query.trim()) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      setIsSearching(true);
      logAppEvent('chat_search_started', {
        query_length: query.trim().length,
      });

      try {
        const normalizedQuery = query.trim().toLowerCase();
        const results = chats
          .map((chat, index): ConversationSearchResult | null => {
            const record = asRecord(chat);
            if (!record) {
              return null;
            }
            const title =
              typeof record.title === 'string'
                ? record.title
                : typeof record.name === 'string'
                  ? record.name
                  : '';
            const sessionId =
              typeof record.sessionId === 'string'
                ? record.sessionId
                : typeof record.id === 'string'
                  ? record.id
                  : '';
            const agentId = typeof record.agentId === 'string' ? record.agentId : '';
            const searchable = `${title} ${sessionId} ${agentId}`.toLowerCase();
            if (!sessionId || !searchable.includes(normalizedQuery)) {
              return null;
            }
            const updatedAt =
              typeof record.updatedAt === 'string'
                ? record.updatedAt
                : typeof record.lastActivity === 'string'
                  ? record.lastActivity
                  : undefined;
            return {
              sessionId,
              agentId,
              title: title || sessionId,
              snippet: title || sessionId,
              lastActivity: updatedAt ? new Date(updatedAt) : new Date(0),
              score: index,
            };
          })
          .filter((result): result is ConversationSearchResult => Boolean(result))
          .slice(0, 20);
        console.log('[searchChats] Query:', query);
        console.log('[searchChats] Results:', results.length, results[0]?.title ?? 'none');
        setSearchResults(results);
        setShowSearchResults(true);
        logAppEvent('chat_search_completed', {
          query_length: query.trim().length,
          result_count: results.length,
        });
      } catch (error) {
        console.error('Failed to search chats', error);
        setSearchResults([]);
        logAppEvent('chat_search_failed', {
          query_length: query.trim().length,
          error_name: error instanceof Error ? error.name : 'unknown',
        });
      } finally {
        setIsSearching(false);
      }
    },
    [
      chats,
      hasSession,
      activeRemoteDeviceId,
      logAppEvent,
      setIsSearching,
      setSearchResults,
      setShowSearchResults,
    ]
  );

  const handleSearchChange = useCallback(
    (text: string) => {
      setSearchQuery(text);

      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }

      if (!text.trim()) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      searchDebounceRef.current = setTimeout(() => {
        void searchChats(text);
      }, 300);
    },
    [
      searchChats,
      searchDebounceRef,
      setIsSearching,
      setSearchQuery,
      setSearchResults,
      setShowSearchResults,
    ]
  );

  const clearSearch = useCallback(() => {
    setSearchQuery('');
    setSearchResults([]);
    setShowSearchResults(false);
    setIsSearching(false);
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }
    logAppEvent('chat_search_cleared');
  }, [
    logAppEvent,
    searchDebounceRef,
    setIsSearching,
    setSearchQuery,
    setSearchResults,
    setShowSearchResults,
  ]);

  const openNavDrawer = useCallback(() => {
    setChatPage(0);
    setSearchQuery('');
    setSearchResults([]);
    setShowSearchResults(false);
    setShowNavDrawer(true);
    logAppEvent('chat_list_viewed', {
      loaded_chat_count: chats.length,
      total_chat_count: totalChatCount,
    });
    void loadChats(chatFetchLimit);
  }, [
    chatFetchLimit,
    chats.length,
    loadChats,
    logAppEvent,
    setChatPage,
    setSearchQuery,
    setSearchResults,
    setShowNavDrawer,
    setShowSearchResults,
    totalChatCount,
  ]);

  const closeNavDrawer = useCallback(() => {
    setShowNavDrawer(false);
    clearSearch();
    logAppEvent('chat_list_closed');
  }, [clearSearch, logAppEvent, setShowNavDrawer]);

  const handleSelectMainSection = useCallback(
    (section: 'chat' | 'dashboard') => {
      setSelectedMainSection(section);
      closeNavDrawer();
    },
    [closeNavDrawer, setSelectedMainSection]
  );

  useEffect(() => {
    setDrawerInputState({
      closeNavDrawer,
      handleSelectMainSection,
      handleSearchChange,
      clearSearch,
      loadChats,
      logAppEvent,
      accessTokenVersion,
      remoteSessionCookieResetKey,
      activeRemoteDeviceId,
      activeRemoteWorkspaceId,
      activeRemoteDeviceShared,
      fetchChatPreviewDataUrl,
      previewDebug,
    });
  }, [
    accessTokenVersion,
    activeRemoteDeviceId,
    activeRemoteWorkspaceId,
    activeRemoteDeviceShared,
    clearSearch,
    closeNavDrawer,
    fetchChatPreviewDataUrl,
    handleSearchChange,
    handleSelectMainSection,
    loadChats,
    logAppEvent,
    previewDebug,
    remoteSessionCookieResetKey,
    setDrawerInputState,
  ]);

  return {
    handleSearchChange,
    clearSearch,
    openNavDrawer,
    closeNavDrawer,
    handleSelectMainSection,
  };
}
