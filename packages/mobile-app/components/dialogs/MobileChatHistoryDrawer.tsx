import { useEffect, useMemo, useRef, useState } from 'react';

import { MobileNavigationDrawerPanel } from '../navigation/MobileNavigationDrawerPanel';
import {
  type ChatHistoryDrawerInputState,
} from '../../hooks/dialogs/useChatHistoryDrawerStore';
import { useRecentChatHistory } from '../../hooks/useRecentChatHistory';
import { useMobileChatHistoryDrawerInputStore } from '../../stores/mobile-chat-history-drawer-input-store';
import { useMobileChatHistoryStateStore } from '../../stores/mobile-chat-history-state-store';
import { useMobileChatSearchStore } from '../../stores/mobile-chat-search-store';

const NOOP_LOAD_CHATS = async () => {};
const NOOP_LOG_APP_EVENT = () => {};
const NOOP_PREVIEW_DEBUG = () => {};
const EMPTY_FETCH_IN_FLIGHT_REF: { current: boolean } = { current: false };
const RETURN_NULL_STRING = () => null;
const RETURN_NULL_ASYNC = async () => null;
const RETURN_FALSE = () => false;

export function MobileChatHistoryDrawer() {
  const drawerInput = useMobileChatHistoryDrawerInputStore(store => store.inputState);
  const hasDrawerInput = Boolean(drawerInput);
  const safeDrawerInput: Partial<ChatHistoryDrawerInputState> = drawerInput ?? {};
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
  const chatPreviewImageCacheRef = useRef<Record<string, string>>({});
  const [chatPreviewImageBySessionId, setChatPreviewImageBySessionId] = useState<
    Record<string, string>
  >({});

  useEffect(() => {
    if (!hasDrawerInput) {
      return;
    }
    if ((safeDrawerInput.chatFetchInFlightRef as { current?: boolean } | undefined)?.current) {
      return;
    }
    const maxPageIndex = Math.max(0, totalChatPages - 1);
    setChatPage((prev: number) => (prev > maxPageIndex ? maxPageIndex : prev));
  }, [hasDrawerInput, safeDrawerInput.chatFetchInFlightRef, setChatPage, totalChatPages]);

  const { handleChatListEndReached } = useRecentChatHistory({
    chats,
    chatPage,
    setChatPage,
    totalChatCount: (safeDrawerInput.totalChatCount as number) ?? 0,
    chatFetchLimit: (safeDrawerInput.chatFetchLimit as number) ?? 20,
    chatFetchInFlightRef:
      (safeDrawerInput.chatFetchInFlightRef as { current: unknown } | undefined) ??
      EMPTY_FETCH_IN_FLIGHT_REF,
    isLoadingMoreChats: (safeDrawerInput.isLoadingMoreChats as boolean) ?? false,
    totalChatPages,
    chatPageSize,
    chatFetchStep: (safeDrawerInput.chatFetchStep as number) ?? 20,
    loadChats:
      (safeDrawerInput.loadChats as
        | ((limit?: number, options?: { incremental?: boolean; reset?: boolean }) => Promise<void>)
        | undefined) ?? NOOP_LOAD_CHATS,
    logAppEvent:
      (safeDrawerInput.logAppEvent as
        | ((eventName: string, params?: Record<string, unknown>) => void)
        | undefined) ?? NOOP_LOG_APP_EVENT,
    accessTokenVersion: (safeDrawerInput.accessTokenVersion as number) ?? 0,
    remoteSessionCookieResetKey: (safeDrawerInput.remoteSessionCookieResetKey as number) ?? 0,
    activeRemoteDeviceId: (safeDrawerInput.activeRemoteDeviceId as string | null) ?? null,
    chatPreviewImageCacheRef,
    setChatPreviewImageBySessionId,
    chatFetchLimitDefault: (safeDrawerInput.chatFetchLimitDefault as number) ?? 20,
    previewDebug:
      (safeDrawerInput.previewDebug as
        | ((message: string, details?: Record<string, unknown>) => void)
        | undefined) ?? NOOP_PREVIEW_DEBUG,
    resolveConversationPreviewFramePath:
      (safeDrawerInput.resolveConversationPreviewFramePath as
        | ((conversation?: unknown | null) => string | null)
        | undefined) ?? RETURN_NULL_STRING,
    isRenderableRecentPreviewFramePath:
      (safeDrawerInput.isRenderableRecentPreviewFramePath as
        | ((value?: string | null) => boolean)
        | undefined) ?? RETURN_FALSE,
    toMobileSessionPreviewUrl:
      (safeDrawerInput.toMobileSessionPreviewUrl as ((value?: string | null) => string | null) | undefined) ??
      RETURN_NULL_STRING,
    fetchChatPreviewDataUrl:
      (safeDrawerInput.fetchChatPreviewDataUrl as ((value: string) => Promise<string | null>) | undefined) ??
      RETURN_NULL_ASYNC,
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
