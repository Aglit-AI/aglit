import { useCallback } from 'react';

export function useMobileChatSearchNavigation(props: any) {
  const {
    hasSession,
    appendRemoteAccessDeviceId,
    apiBaseUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    decryptResponseData,
    logAppEvent,
    setSearchResults,
    setShowSearchResults,
    setIsSearching,
    searchDebounceRef,
    setSearchQuery,
    setChatPage,
    setShowNavDrawer,
    chats,
    totalChatCount,
    loadChats,
    chatFetchLimit,
    setSelectedMainSection,
  } = props;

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
        const searchUrl = appendRemoteAccessDeviceId(
          `${apiBaseUrl}/users/me/chats/search?q=${encodeURIComponent(query)}&limit=20`
        );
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
            onRetry: async (_: number, res: Response | undefined) => {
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
        const data = decryptResponseData(rawData);
        const results = Array.isArray(data?.results) ? data.results : [];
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
      apiBaseUrl,
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      fetchWithRetry,
      hasSession,
      logAppEvent,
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

  return {
    handleSearchChange,
    clearSearch,
    openNavDrawer,
    closeNavDrawer,
    handleSelectMainSection,
  };
}
