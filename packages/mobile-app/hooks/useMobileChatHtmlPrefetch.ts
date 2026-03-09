import { Platform } from 'react-native';
import { useCallback, useEffect, useRef, useState } from 'react';

export function useMobileChatHtmlPrefetch(props: any) {
  const {
    hasSession,
    activeChat,
    accessTokenVersion,
    activeRemoteDeviceId,
    buildChatTargetCacheKey,
    buildChatUrl,
    buildAuthHeaders,
    fetchWithRetry,
    defaultFetchRetryAttempts,
    defaultFetchRetryDelayMs,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    sanitizeRemoteChatHtml,
    setMountedChatTarget,
    setLoadedChatTargetKey,
  } = props;

  const [chatHtmlContent, setChatHtmlContent] = useState<string | null>(null);
  const [chatHtmlTargetKey, setChatHtmlTargetKey] = useState<string | null>(null);
  const chatHtmlInFlightKeyRef = useRef<string | null>(null);

  const prefetchChatHtml = useCallback(
    async (target: any | null) => {
      if (!target || !hasSession) {
        return;
      }

      const targetKey = buildChatTargetCacheKey(target, activeRemoteDeviceId);
      if (!targetKey) {
        return;
      }

      if (chatHtmlTargetKey === targetKey && chatHtmlContent) {
        return;
      }

      if (chatHtmlInFlightKeyRef.current === targetKey) {
        return;
      }

      chatHtmlInFlightKeyRef.current = targetKey;
      try {
        const chatUrl = buildChatUrl(target.agentId, {
          sessionId: target.sessionId,
          context: target.context,
          examplePhraseFilter: target.examplePhraseFilter,
          mode: target.mode ?? undefined,
          deviceId: activeRemoteDeviceId,
        });

        console.log('[chatHtml] Prefetching HTML from:', chatUrl);

        const response = await fetchWithRetry(
          chatUrl,
          () => ({
            method: 'GET',
            headers: {
              Accept: 'text/html',
              'Cache-Control': 'no-cache',
              'X-Requested-With': 'XMLHttpRequest',
              ...buildAuthHeaders(),
            },
          }),
          {
            attempts: defaultFetchRetryAttempts,
            retryDelayMs: defaultFetchRetryDelayMs,
            onRetry: async (_: unknown, res: any) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
            onAccountDeleted: handleAccountDeleted,
          }
        );

        if (!response.ok) {
          throw new Error(`Failed to fetch chat HTML: ${response.status}`);
        }

        const html = await response.text();
        const sanitized = sanitizeRemoteChatHtml(html, target.agentId, {
          sessionId: target.sessionId,
          context: target.context,
          examplePhraseFilter: target.examplePhraseFilter,
          mode: target.mode ?? undefined,
          deviceId: activeRemoteDeviceId,
        });

        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }

        console.log('[chatHtml] Prefetch ready:', {
          target: target.title,
          sessionId: target.sessionId,
          length: html.length,
        });
        setChatHtmlTargetKey(targetKey);
        setChatHtmlContent(sanitized);
      } catch (error) {
        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }
        console.error('[chatHtml] Failed to prefetch HTML:', error);
      } finally {
        if (chatHtmlInFlightKeyRef.current === targetKey) {
          chatHtmlInFlightKeyRef.current = null;
        }
      }
    },
    [
      activeRemoteDeviceId,
      buildAuthHeaders,
      buildChatTargetCacheKey,
      buildChatUrl,
      chatHtmlContent,
      chatHtmlTargetKey,
      defaultFetchRetryAttempts,
      defaultFetchRetryDelayMs,
      fetchWithRetry,
      handleAccountDeleted,
      hasSession,
      refreshAccessTokenSafely,
      sanitizeRemoteChatHtml,
    ]
  );

  useEffect(() => {
    if (hasSession) {
      return;
    }
    chatHtmlInFlightKeyRef.current = null;
    setChatHtmlTargetKey(null);
    setChatHtmlContent(null);
    setMountedChatTarget(null);
    setLoadedChatTargetKey(null);
  }, [hasSession, setLoadedChatTargetKey, setMountedChatTarget]);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      return;
    }
    if (!activeChat) {
      return;
    }
    void prefetchChatHtml(activeChat);
  }, [activeChat, accessTokenVersion, prefetchChatHtml]);

  return {
    chatHtmlContent,
    chatHtmlTargetKey,
    prefetchChatHtml,
  };
}
