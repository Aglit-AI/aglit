import { useEffect, useMemo, useRef, useState } from 'react';

import { useRecentChatHistory } from '../../hooks/useRecentChatHistory';
import {
  isRenderableRecentPreviewFramePath,
  resolveConversationPreviewFramePath,
  toMobileSessionPreviewUrl,
} from '../../lib/mobilePreviewHelpers';
import { useMobileChatHistoryStateStore } from '../../stores/mobile-chat-history-state-store';
import { useMobileChatSearchStore } from '../../stores/mobile-chat-search-store';
import { MobileNavigationDrawerPanel } from '../navigation/MobileNavigationDrawerPanel';

const NOOP_LOAD_CHATS = async () => {};
const NOOP_LOG_APP_EVENT = () => {};
const NOOP_PREVIEW_DEBUG = () => {};
const EMPTY_FETCH_IN_FLIGHT_REF = { current: false };
const RETURN_NULL_ASYNC = async () => null;
export function MobileChatHistoryDrawer() {
  const drawerInput = useMobileChatHistoryStateStore(state => state.drawerInputState);
  const hasDrawerInput = Boolean(drawerInput);
  const safeDrawerInput = drawerInput ?? {};
  const chats = safeDrawerInput.chats ?? [];
  const chatPage = useMobileChatHistoryStateStore(state => state.chatPage);
  const setChatPage = useMobileChatHistoryStateStore(state => state.setChatPage);
  const searchQuery = useMobileChatSearchStore(state => state.searchQuery);
  const searchResults = useMobileChatSearchStore(state => state.searchResults);
  const isSearching = useMobileChatSearchStore(state => state.isSearching);
  const showSearchResults = useMobileChatSearchStore(state => state.showSearchResults);
  const chatPageSize = safeDrawerInput.chatPageSize ?? 10;
  const totalChatPages = useMemo(
    () => Math.max(1, Math.ceil(Math.max(chats.length, 1) / chatPageSize)),
    [chats.length, chatPageSize]
  );
  const chatPreviewImageCacheRef = useRef({});
  const [chatPreviewImageBySessionId, setChatPreviewImageBySessionId] = useState({});
  useEffect(() => {
    if (!hasDrawerInput) {
      return;
    }
    if (safeDrawerInput.chatFetchInFlightRef?.current) {
      return;
    }
    const maxPageIndex = Math.max(0, totalChatPages - 1);
    setChatPage(prev => (prev > maxPageIndex ? maxPageIndex : prev));
  }, [hasDrawerInput, safeDrawerInput.chatFetchInFlightRef, setChatPage, totalChatPages]);
  const { handleChatListEndReached } = useRecentChatHistory({
    chats,
    chatPage,
    setChatPage,
    totalChatCount: safeDrawerInput.totalChatCount ?? 0,
    chatFetchLimit: safeDrawerInput.chatFetchLimit ?? 20,
    chatFetchInFlightRef: safeDrawerInput.chatFetchInFlightRef ?? EMPTY_FETCH_IN_FLIGHT_REF,
    isLoadingMoreChats: safeDrawerInput.isLoadingMoreChats ?? false,
    totalChatPages,
    chatPageSize,
    chatFetchStep: safeDrawerInput.chatFetchStep ?? 20,
    loadChats: safeDrawerInput.loadChats ?? NOOP_LOAD_CHATS,
    logAppEvent: safeDrawerInput.logAppEvent ?? NOOP_LOG_APP_EVENT,
    accessTokenVersion: safeDrawerInput.accessTokenVersion ?? 0,
    remoteSessionCookieResetKey: safeDrawerInput.remoteSessionCookieResetKey ?? 0,
    activeRemoteDeviceId: safeDrawerInput.activeRemoteDeviceId ?? null,
    chatPreviewImageCacheRef,
    setChatPreviewImageBySessionId,
    chatFetchLimitDefault: safeDrawerInput.chatFetchLimitDefault ?? 20,
    previewDebug: safeDrawerInput.previewDebug ?? NOOP_PREVIEW_DEBUG,
    resolveConversationPreviewFramePath,
    isRenderableRecentPreviewFramePath,
    toMobileSessionPreviewUrl,
    fetchChatPreviewDataUrl: safeDrawerInput.fetchChatPreviewDataUrl ?? RETURN_NULL_ASYNC,
  });
  if (!drawerInput) {
    return null;
  }
  const drawerState = {
    ...drawerInput,
    searchQuery,
    searchResults,
    isSearching,
    showSearchResults,
    chatPreviewImageBySessionId,
    handleChatListEndReached,
  };
  return <MobileNavigationDrawerPanel {...drawerState} />;
}
