import { useEffect } from 'react';

import { useMobileChatPagination } from './useMobileChatPagination';

export function useRecentChatHistory(props) {
  const chats = props.chats ?? [];
  const chatPage = props.chatPage ?? 0;
  const setChatPage = props.setChatPage;
  const totalChatCount = props.totalChatCount ?? 0;
  const chatFetchLimit = props.chatFetchLimit ?? 0;
  const chatFetchInFlightRef = props.chatFetchInFlightRef;
  const isLoadingMoreChats = props.isLoadingMoreChats ?? false;
  const totalChatPages = props.totalChatPages ?? 1;
  const chatPageSize = props.chatPageSize ?? 1;
  const chatFetchStep = props.chatFetchStep ?? 1;
  const loadChats = props.loadChats;
  const logAppEvent = props.logAppEvent;
  const accessTokenVersion = props.accessTokenVersion ?? 0;
  const remoteSessionCookieResetKey = props.remoteSessionCookieResetKey ?? 0;
  const activeRemoteDeviceId = props.activeRemoteDeviceId ?? null;
  const chatPreviewImageCacheRef = props.chatPreviewImageCacheRef;
  const setChatPreviewImageBySessionId = props.setChatPreviewImageBySessionId;
  const chatFetchLimitDefault = props.chatFetchLimitDefault ?? 0;
  const previewDebug = props.previewDebug;
  const resolveConversationPreviewFramePath = props.resolveConversationPreviewFramePath;
  const isRenderableRecentPreviewFramePath = props.isRenderableRecentPreviewFramePath;
  const toMobileSessionPreviewUrl = props.toMobileSessionPreviewUrl;
  const fetchChatPreviewDataUrl = props.fetchChatPreviewDataUrl;
  const pagination = useMobileChatPagination({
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
  });
  useEffect(() => {
    chatPreviewImageCacheRef.current = {};
    setChatPreviewImageBySessionId({});
  }, [
    accessTokenVersion,
    remoteSessionCookieResetKey,
    activeRemoteDeviceId,
    chatPreviewImageCacheRef,
    setChatPreviewImageBySessionId,
  ]);
  useEffect(() => {
    let cancelled = false;
    const visibleChats = chats.slice(
      0,
      Math.min(Math.max(chatFetchLimit, chatFetchLimitDefault), 8)
    );
    if (visibleChats.length === 0) {
      setChatPreviewImageBySessionId({});
      return () => {
        cancelled = true;
      };
    }
    void (async () => {
      previewDebug('recent chats preview-image batch start', {
        visibleChats: visibleChats.length,
        chatFetchLimit,
      });
      const updates = await Promise.all(
        visibleChats.map(async conversation => {
          const recentPreviewFramePath = resolveConversationPreviewFramePath(conversation);
          if (!isRenderableRecentPreviewFramePath(recentPreviewFramePath)) {
            return {
              sessionId: conversation.id,
              dataUrl: null,
              framePath: recentPreviewFramePath,
              previewImageUrl: null,
            };
          }
          const previewImageUrl = toMobileSessionPreviewUrl(recentPreviewFramePath);
          if (!previewImageUrl) {
            return {
              sessionId: conversation.id,
              dataUrl: null,
              framePath: recentPreviewFramePath,
              previewImageUrl: null,
            };
          }
          const cached = chatPreviewImageCacheRef.current[previewImageUrl];
          if (cached) {
            return {
              sessionId: conversation.id,
              dataUrl: cached,
              framePath: recentPreviewFramePath,
              previewImageUrl,
            };
          }
          const fetched = await fetchChatPreviewDataUrl(previewImageUrl);
          if (fetched) {
            chatPreviewImageCacheRef.current[previewImageUrl] = fetched;
          }
          return {
            sessionId: conversation.id,
            dataUrl: fetched,
            framePath: recentPreviewFramePath,
            previewImageUrl,
          };
        })
      );
      if (cancelled) {
        return;
      }
      const nextBySessionId = {};
      for (const update of updates) {
        if (update.dataUrl) {
          nextBySessionId[update.sessionId] = update.dataUrl;
        }
      }
      const missingPreviewUpdates = updates
        .filter(update => !update.dataUrl)
        .slice(0, 12)
        .map(update => ({
          sessionId: update.sessionId,
          framePath: update.framePath,
          previewImageUrl: update.previewImageUrl,
        }));
      previewDebug('recent chats preview-image batch done', {
        visibleChats: visibleChats.length,
        resolvedImages: Object.keys(nextBySessionId).length,
        missingImages: updates.length - Object.keys(nextBySessionId).length,
        missingSamples: missingPreviewUpdates,
      });
      setChatPreviewImageBySessionId(nextBySessionId);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    chatFetchLimit,
    chatFetchLimitDefault,
    chats,
    fetchChatPreviewDataUrl,
    isRenderableRecentPreviewFramePath,
    previewDebug,
    resolveConversationPreviewFramePath,
    setChatPreviewImageBySessionId,
    toMobileSessionPreviewUrl,
  ]);
  return pagination;
}
