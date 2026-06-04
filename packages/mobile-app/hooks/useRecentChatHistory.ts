import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import { useMobileChatPagination } from './useMobileChatPagination';

type ConversationSummaryLike = {
  id: string;
  [key: string]: unknown;
};

export function useRecentChatHistory(props: Record<string, unknown>) {
  const chats = (props.chats as ConversationSummaryLike[]) ?? [];
  const chatPage = (props.chatPage as number) ?? 0;
  const setChatPage = props.setChatPage as (updater: number | ((value: number) => number)) => void;
  const totalChatCount = (props.totalChatCount as number) ?? 0;
  const chatFetchLimit = (props.chatFetchLimit as number) ?? 0;
  const chatFetchInFlightRef = props.chatFetchInFlightRef as { current: unknown };
  const isLoadingMoreChats = (props.isLoadingMoreChats as boolean) ?? false;
  const totalChatPages = (props.totalChatPages as number) ?? 1;
  const chatPageSize = (props.chatPageSize as number) ?? 1;
  const chatFetchStep = (props.chatFetchStep as number) ?? 1;
  const loadChats = props.loadChats as (
    limit?: number,
    options?: { incremental?: boolean; reset?: boolean }
  ) => Promise<void>;
  const logAppEvent = props.logAppEvent as (
    eventName: string,
    params?: Record<string, unknown>
  ) => void;
  const accessTokenVersion = (props.accessTokenVersion as number) ?? 0;
  const remoteSessionCookieResetKey = (props.remoteSessionCookieResetKey as number) ?? 0;
  const activeRemoteDeviceId = (props.activeRemoteDeviceId as string | null) ?? null;
  const activeRemoteWorkspaceId = (props.activeRemoteWorkspaceId as string | null) ?? null;
  const chatPreviewImageCacheRef = props.chatPreviewImageCacheRef as {
    current: Record<string, string>;
  };
  const setChatPreviewImageBySessionId = props.setChatPreviewImageBySessionId as Dispatch<
    SetStateAction<Record<string, string>>
  >;
  const chatFetchLimitDefault = (props.chatFetchLimitDefault as number) ?? 0;
  const previewDebug = props.previewDebug as (
    message: string,
    details?: Record<string, unknown>
  ) => void;
  const resolveConversationPreviewFramePath = props.resolveConversationPreviewFramePath as (
    conversation?: ConversationSummaryLike | null
  ) => string | null;
  const isRenderableRecentPreviewFramePath = props.isRenderableRecentPreviewFramePath as (
    value?: string | null
  ) => boolean;
  const toMobileSessionPreviewUrl = props.toMobileSessionPreviewUrl as (
    value?: string | null
  ) => string | null;
  const fetchChatPreviewDataUrl = props.fetchChatPreviewDataUrl as (
    value: string
  ) => Promise<string | null>;
  const loadChatsRef = useRef(loadChats);

  useEffect(() => {
    loadChatsRef.current = loadChats;
  }, [loadChats]);

  const normalizedActiveRemoteDeviceId =
    typeof activeRemoteDeviceId === 'string' ? activeRemoteDeviceId.trim() : '';
  const normalizedActiveRemoteWorkspaceId =
    typeof activeRemoteWorkspaceId === 'string' ? activeRemoteWorkspaceId.trim() : '';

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
    if (!normalizedActiveRemoteDeviceId) {
      return;
    }

    setChatPage(0);
    void loadChatsRef.current(chatFetchLimitDefault, { reset: true });
  }, [
    accessTokenVersion,
    normalizedActiveRemoteDeviceId,
    normalizedActiveRemoteWorkspaceId,
    chatFetchLimitDefault,
    remoteSessionCookieResetKey,
    setChatPage,
  ]);

  useEffect(() => {
    chatPreviewImageCacheRef.current = {};
    setChatPreviewImageBySessionId({});
  }, [
    accessTokenVersion,
    remoteSessionCookieResetKey,
    normalizedActiveRemoteDeviceId,
    normalizedActiveRemoteWorkspaceId,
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
              dataUrl: null as string | null,
              framePath: recentPreviewFramePath,
              previewImageUrl: null as string | null,
            };
          }
          const previewImageUrl = toMobileSessionPreviewUrl(recentPreviewFramePath);
          if (!previewImageUrl) {
            return {
              sessionId: conversation.id,
              dataUrl: null as string | null,
              framePath: recentPreviewFramePath,
              previewImageUrl: null as string | null,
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

      const nextBySessionId: Record<string, string> = {};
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
      setChatPreviewImageBySessionId(previous => {
        const visibleSessionIds = new Set(visibleChats.map(conversation => conversation.id));
        const merged: Record<string, string> = {};
        for (const [sessionId, dataUrl] of Object.entries(previous)) {
          if (visibleSessionIds.has(sessionId)) {
            merged[sessionId] = dataUrl;
          }
        }
        for (const [sessionId, dataUrl] of Object.entries(nextBySessionId)) {
          merged[sessionId] = dataUrl;
        }
        return merged;
      });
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
