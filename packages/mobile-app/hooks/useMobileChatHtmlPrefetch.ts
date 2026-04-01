import { Platform } from 'react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ChatModeParam, isValidChatModeParam } from '@aglit-ai/types';
import { CHAT_HOST_URL } from '../config/mobileRuntimeConfig';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';

type ChatPathOptions = {
  sessionId?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  deviceId?: string | null;
};

const normalizeChatOptions = (sessionIdOrOptions?: string | ChatPathOptions): ChatPathOptions => {
  if (!sessionIdOrOptions) {
    return {};
  }
  if (typeof sessionIdOrOptions === 'string') {
    return { sessionId: sessionIdOrOptions };
  }
  return sessionIdOrOptions;
};

const appendContextParams = (params: URLSearchParams, options: ChatPathOptions) => {
  const { context, examplePhraseFilter, mode } = options;
  if (typeof context === 'string' && context.trim().length > 0) {
    params.set('context', context.trim());
  }
  if (isValidChatModeParam(mode)) {
    params.set('mode', mode);
  }
  if (!examplePhraseFilter) {
    return;
  }
  const filters = Array.isArray(examplePhraseFilter) ? examplePhraseFilter : [examplePhraseFilter];
  filters
    .map(filter => (typeof filter === 'string' ? filter.trim() : ''))
    .filter(Boolean)
    .forEach(filter => params.append('examplePhraseFilter', filter));
};

const buildRemoteChatPath = (agentId: string, sessionIdOrOptions?: string | ChatPathOptions) => {
  const params = new URLSearchParams();
  const { agentId: baseAgentId } = parseCompositeAgentId(agentId);
  params.set('agentId', baseAgentId);
  const options = normalizeChatOptions(sessionIdOrOptions);
  if (options.sessionId && options.sessionId.trim().length > 0) {
    params.set('sessionId', options.sessionId.trim());
  }
  if (typeof options.deviceId === 'string' && options.deviceId.trim().length > 0) {
    params.set('deviceId', options.deviceId.trim());
  }
  appendContextParams(params, options);
  params.set('client', 'mobile');
  return `/remote-access/user?${params.toString()}`;
};

const buildChatUrl = (agentId: string, options?: string | ChatPathOptions) => {
  return `${CHAT_HOST_URL}${buildRemoteChatPath(agentId, options)}`;
};

const buildChatTargetCacheKey = (
  target:
    | {
        agentId: string;
        sessionId?: string;
        context?: string | null;
        examplePhraseFilter?: string | string[] | null;
        mode?: string | null;
      }
    | null,
  deviceId: string | null
): string | null => {
  if (!target) {
    return null;
  }
  return JSON.stringify({
    agentId: target.agentId,
    sessionId: target.sessionId ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    deviceId: typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null,
  });
};

const sanitizeRemoteChatHtml = (
  rawHtml: string,
  agentId: string,
  options?: string | ChatPathOptions
) => {
  const cspMetaPattern =
    /<meta\b[^>]*http-equiv\s*=\s*['"]?\s*content-security-policy\s*['"]?[^>]*>/gi;
  const stripped = rawHtml.replace(cspMetaPattern, '');

  const targetPath = buildRemoteChatPath(agentId, options);
  const targetUrl = `${CHAT_HOST_URL.replace(/\/$/, '')}${targetPath}`;
  const bootstrapScript = `\n<script>(function(){\n  try {\n    history.replaceState(null,'','${targetUrl.replace(/'/g, '\\u0027')}');\n    window.__AGLIT_EMBEDDED_REMOTE_CHAT__ = true;\n    var blockedPrefixes = ['devtools://', 'chrome://', 'intent://'];\n    var originalOpen = window.open;\n    window.open = function(url){\n      if (url && typeof url === 'string') {\n        for (var i = 0; i < blockedPrefixes.length; i += 1) {\n          if (url.startsWith(blockedPrefixes[i])) {\n            console.log('[mobile-remote-chat] blocked window.open for', url);\n            return null;\n          }\n        }\n      }\n      return originalOpen ? originalOpen.apply(this, arguments) : null;\n    };\n    if (typeof window.__AGLIT_OPEN_DEVTOOLS__ === 'function') {\n      window.__AGLIT_OPEN_DEVTOOLS__ = function(){\n        console.log('[mobile-remote-chat] suppressed devtools opener');\n      };\n    }\n  } catch (error) {\n    console.warn('remote chat bootstrap failed', error);\n  }\n})();</script>\n`;
  const viewportPatch = `\n<style>html,body{width:100vw;max-width:100vw;height:100svh;min-height:100svh;} .remote-chat-page{width:100vw;max-width:100vw;min-height:100svh;height:100svh;max-height:100svh;}</style>\n`;

  if (stripped.includes('</head>')) {
    return stripped.replace('</head>', `${bootstrapScript}${viewportPatch}</head>`);
  }
  return `${bootstrapScript}${viewportPatch}${stripped}`;
};

export function useMobileChatHtmlPrefetch(props: any) {
  const {
    hasSession,
    activeChat,
    accessTokenVersion,
    activeRemoteDeviceId,
    buildAuthHeaders,
    fetchWithRetry,
    defaultFetchRetryAttempts,
    defaultFetchRetryDelayMs,
    refreshAccessTokenSafely,
    handleAccountDeleted,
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
        const sanitized = sanitizeRemoteChatHtml(
          html,
          target.agentId,
          {
            sessionId: target.sessionId,
            context: target.context,
            examplePhraseFilter: target.examplePhraseFilter,
            mode: target.mode ?? undefined,
            deviceId: activeRemoteDeviceId,
          }
        );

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
      chatHtmlContent,
      chatHtmlTargetKey,
      defaultFetchRetryAttempts,
      defaultFetchRetryDelayMs,
      fetchWithRetry,
      handleAccountDeleted,
      hasSession,
      refreshAccessTokenSafely,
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
