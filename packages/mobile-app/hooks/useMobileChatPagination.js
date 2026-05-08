import { useCallback, useMemo } from 'react';

export function useMobileChatPagination(props) {
  const {
    chats,
    chatPage,
    setChatPage,
    totalChatCount,
    chatFetchLimit,
    chatFetchInFlightRef,
    isLoadingMoreChats,
    totalChatPages,
    chatPageSize,
    chatFetchStep,
    loadChats,
    logAppEvent,
  } = props;
  const paginatedChats = useMemo(() => {
    if (chats.length === 0) {
      return [];
    }
    const start = chatPage * chatPageSize;
    return chats.slice(start, start + chatPageSize);
  }, [chatPage, chatPageSize, chats]);
  const chatRangeStart = paginatedChats.length === 0 ? 0 : chatPage * chatPageSize + 1;
  const chatRangeEnd =
    paginatedChats.length === 0 ? 0 : chatPage * chatPageSize + paginatedChats.length;
  const isOnFirstChatPage = chatPage === 0;
  const hasMoreChatsAvailable = useMemo(() => {
    if (totalChatCount > 0) {
      return chats.length < totalChatCount;
    }
    return chats.length >= chatFetchLimit;
  }, [chatFetchLimit, chats.length, totalChatCount]);
  const reachedLastLoadedChatPage = chatPage >= totalChatPages - 1 || paginatedChats.length === 0;
  const isOnLastChatPage = reachedLastLoadedChatPage && !hasMoreChatsAvailable;
  const handleChatPagePrev = useCallback(() => {
    setChatPage(prev => Math.max(0, prev - 1));
    logAppEvent('chat_page_changed', { direction: 'prev' });
  }, [logAppEvent, setChatPage]);
  const handleChatPageNext = useCallback(() => {
    const maxLoadedPage = Math.max(0, totalChatPages - 1);
    if (!hasMoreChatsAvailable && chatPage >= maxLoadedPage) {
      return;
    }
    const nextPage = chatPage + 1;
    const itemsNeededForNextPage = (nextPage + 1) * chatPageSize;
    if (
      hasMoreChatsAvailable &&
      !chatFetchInFlightRef.current &&
      itemsNeededForNextPage > chats.length
    ) {
      const nextLimit =
        totalChatCount > 0
          ? Math.min(
              totalChatCount,
              Math.max(itemsNeededForNextPage, chatFetchLimit + chatFetchStep)
            )
          : Math.max(itemsNeededForNextPage, chatFetchLimit + chatFetchStep);
      void loadChats(nextLimit, { incremental: true });
    }
    setChatPage(nextPage);
    logAppEvent('chat_page_changed', { direction: 'next' });
  }, [
    chatFetchInFlightRef,
    chatFetchLimit,
    chatFetchStep,
    chatPage,
    chatPageSize,
    chats.length,
    hasMoreChatsAvailable,
    loadChats,
    logAppEvent,
    setChatPage,
    totalChatCount,
    totalChatPages,
  ]);
  const handleChatListEndReached = useCallback(() => {
    if (!hasMoreChatsAvailable || chatFetchInFlightRef.current || isLoadingMoreChats) {
      return;
    }
    const nextLimit = chatFetchLimit + chatFetchStep;
    logAppEvent('chat_list_load_more', { next_limit: nextLimit });
    void loadChats(nextLimit, { incremental: true });
  }, [
    chatFetchInFlightRef,
    chatFetchLimit,
    chatFetchStep,
    hasMoreChatsAvailable,
    isLoadingMoreChats,
    loadChats,
    logAppEvent,
  ]);
  return {
    paginatedChats,
    chatRangeStart,
    chatRangeEnd,
    isOnFirstChatPage,
    hasMoreChatsAvailable,
    reachedLastLoadedChatPage,
    isOnLastChatPage,
    handleChatPagePrev,
    handleChatPageNext,
    handleChatListEndReached,
  };
}
