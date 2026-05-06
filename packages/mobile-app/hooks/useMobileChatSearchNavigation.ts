import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { ConversationSearchResult } from '@aglit-ai/types';

import { useMobileChatHistoryStateStore } from '../stores/mobile-chat-history-state-store';
import { useMobileMainSectionStore } from '../stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from '../stores/mobile-nav-drawer-store';
import { useMobileChatSearchStore } from '../stores/mobile-chat-search-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

type AnalyticsValue = string | number | boolean | null | undefined;

type FetchRetryOptions = {
  onRetry?: (
    attempt: number,
    response?: Response | null | undefined,
    error?: unknown
  ) => Promise<void> | void;
};

type FetchInit = Parameters<typeof fetch>[1];
type FetchInitFactory = (() => FetchInit) | FetchInit;
type FetchWithRetry = (
  input: Parameters<typeof fetch>[0],
  init?: FetchInitFactory,
  options?: FetchRetryOptions
) => Promise<Response>;

type UseMobileChatSearchNavigationProps = {
  hasSession: boolean;
  appendRemoteAccessDeviceId: (url: string, deviceIdOverride?: string | null) => string;
  apiBaseUrl: string;
  fetchWithRetry: FetchWithRetry;
  buildAuthHeaders: () => Record<string, string>;
  refreshAccessTokenSafely: () => Promise<void>;
  decryptResponseData: (payload: unknown) => unknown;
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
    appendRemoteAccessDeviceId,
    apiBaseUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    decryptResponseData,
    logAppEvent,
    chats,
    totalChatCount,
    loadChats,
    chatFetchLimit,
    accessTokenVersion,
    remoteSessionCookieResetKey,
    activeRemoteDeviceId,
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
  const publicApiClient = useMemo(() => createMobilePublicApiClient(apiBaseUrl), [apiBaseUrl]);

  const searchChats = useCallback(
    async (query: string) => {
      if (!hasSession) {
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
        const searchUrl = publicApiClient.resolveUrl('/users/me/chats/search', {
          q: query,
          limit: 20,
          ...(activeRemoteDeviceId ? { remoteDeviceId: activeRemoteDeviceId } : {}),
        });
        const response = await fetchWithRetry(
          searchUrl,
          () => ({
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders(),
            },
            credentials: 'include',
          }),
          {
            onRetry: async (_: number, res: Response | null | undefined) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
          }
        );

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const rawData = await response.json();
        const data = asRecord(decryptResponseData(rawData));
        const results = Array.isArray(data?.results)
          ? (data.results as ConversationSearchResult[])
          : [];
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
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      fetchWithRetry,
      hasSession,
      activeRemoteDeviceId,
      logAppEvent,
      publicApiClient,
      refreshAccessTokenSafely,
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
      activeRemoteDeviceShared,
      fetchChatPreviewDataUrl,
      previewDebug,
    });
  }, [
    accessTokenVersion,
    activeRemoteDeviceId,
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
