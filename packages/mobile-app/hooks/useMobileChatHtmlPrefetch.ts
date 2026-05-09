import { useCallback, useEffect, useRef, useState } from 'react';
import { type ChatModeParam, isValidChatModeParam } from '@aglit-ai/types';
import { REMOTE_SURFACE_HOST_URL } from '../config/mobileRuntimeConfig';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';

type CachedChatHtmlEntry = {
  html: string;
  targetKey: string;
  sessionId: string | null;
  deviceId: string | null;
  baseUrl: string | null;
};

const latestChatHtmlBySession = new Map<string, CachedChatHtmlEntry>();

export const getCachedChatHtmlBySession = (
  sessionId: string | null | undefined
): CachedChatHtmlEntry | null => {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    return null;
  }
  return latestChatHtmlBySession.get(sessionId.trim()) ?? null;
};

type ChatPathOptions = {
  sessionId?: string | null;
  workspaceId?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  deviceId?: string | null;
};

const resolveTargetDeviceId = (
  target: {
    deviceId?: string | null;
  } | null,
  fallbackDeviceId: string | null
): string | null => {
  if (typeof target?.deviceId === 'string' && target.deviceId.trim().length > 0) {
    return target.deviceId.trim();
  }
  return typeof fallbackDeviceId === 'string' && fallbackDeviceId.trim().length > 0
    ? fallbackDeviceId.trim()
    : null;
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
  if (typeof options.workspaceId === 'string' && options.workspaceId.trim().length > 0) {
    params.set('workspaceId', options.workspaceId.trim());
  }
  appendContextParams(params, options);
  params.set('client', 'mobile');
  return `/remote-access?${params.toString()}`;
};

const buildChatUrl = (agentId: string, options?: string | ChatPathOptions) => {
  return `${REMOTE_SURFACE_HOST_URL}${buildRemoteChatPath(agentId, options)}`;
};

const buildChatTargetCacheKey = (
  target: {
    agentId: string;
    sessionId?: string;
    context?: string | null;
    examplePhraseFilter?: string | string[] | null;
    mode?: string | null;
    surface?: 'chat' | 'computer' | 'terminal';
    deviceId?: string | null;
    workspaceId?: string | null;
    urlPath?: string | null;
  } | null,
  deviceId: string | null
): string | null => {
  if (!target) {
    return null;
  }
  const { agentId: baseAgentId } = parseCompositeAgentId(target.agentId);
  const resolvedDeviceId = resolveTargetDeviceId(target, deviceId);
  return JSON.stringify({
    agentId: baseAgentId,
    sessionId: target.sessionId ?? null,
    workspaceId: target.workspaceId ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    surface: target.surface ?? 'chat',
    deviceId: resolvedDeviceId,
    urlPath: target.urlPath ?? null,
  });
};

const buildRemoteSurfaceUrl = (
  target: {
    surface?: 'chat' | 'computer' | 'terminal';
    urlPath?: string | null;
    deviceId?: string | null;
    workspaceId?: string | null;
  },
  fallbackDeviceId: string | null
): string | null => {
  const surface = target.surface ?? 'chat';
  if (surface === 'chat') {
    return null;
  }
  const basePath =
    typeof target.urlPath === 'string' && target.urlPath.trim().length > 0
      ? target.urlPath.trim()
      : null;
  if (!basePath) {
    return null;
  }
  const url = new URL(basePath, REMOTE_SURFACE_HOST_URL);
  if (!url.searchParams.has('client')) {
    url.searchParams.set('client', 'mobile');
  }
  const resolvedDeviceId = resolveTargetDeviceId(target, fallbackDeviceId);
  if (resolvedDeviceId && !url.searchParams.has('deviceId')) {
    url.searchParams.set('deviceId', resolvedDeviceId);
  }
  if (
    typeof target.workspaceId === 'string' &&
    target.workspaceId.trim().length > 0 &&
    !url.searchParams.has('workspaceId')
  ) {
    url.searchParams.set('workspaceId', target.workspaceId.trim());
  }
  return url.toString();
};

const buildTargetUrl = (
  target: {
    agentId: string;
    sessionId?: string;
    workspaceId?: string | null;
    context?: string | null;
    examplePhraseFilter?: string | string[] | null;
    mode?: ChatModeParam | null;
    surface?: 'chat' | 'computer' | 'terminal';
    deviceId?: string | null;
    urlPath?: string | null;
  },
  fallbackDeviceId: string | null
): string | null => {
  if ((target.surface ?? 'chat') !== 'chat') {
    return buildRemoteSurfaceUrl(target, fallbackDeviceId);
  }
  return buildChatUrl(target.agentId, {
    sessionId: target.sessionId,
    workspaceId: target.workspaceId,
    context: target.context,
    examplePhraseFilter: target.examplePhraseFilter,
    mode: target.mode ?? undefined,
    deviceId: resolveTargetDeviceId(target, fallbackDeviceId),
  });
};

const sanitizeRemoteChatHtml = (rawHtml: string, targetUrl: string) => {
  const cspMetaPattern =
    /<meta\b[^>]*http-equiv\s*=\s*['"]?\s*content-security-policy\s*['"]?[^>]*>/gi;
  const stripped = rawHtml.replace(cspMetaPattern, '');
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
  const [chatHtmlFailedTargetKey, setChatHtmlFailedTargetKey] = useState<string | null>(null);
  const [chatHtmlSessionId, setChatHtmlSessionId] = useState<string | null>(null);
  const [chatHtmlDeviceId, setChatHtmlDeviceId] = useState<string | null>(null);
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
      if (chatHtmlTargetKey !== targetKey) {
        setChatHtmlContent(null);
        setChatHtmlSessionId(null);
        setChatHtmlDeviceId(null);
      }
      setChatHtmlFailedTargetKey(current => (current === targetKey ? null : current));
      try {
        const targetDeviceId = resolveTargetDeviceId(target, activeRemoteDeviceId);
        const chatUrl = buildTargetUrl(target, activeRemoteDeviceId);
        if (!chatUrl) {
          setChatHtmlFailedTargetKey(targetKey);
          return;
        }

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
        const sanitized = sanitizeRemoteChatHtml(html, chatUrl);

        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }

        console.log('[chatHtml] Prefetch ready:', {
          target: target.title,
          surface: target.surface ?? 'chat',
          sessionId: target.sessionId,
          length: html.length,
        });
        const normalizedSessionId =
          typeof target.sessionId === 'string' && target.sessionId.trim().length > 0
            ? target.sessionId.trim()
            : null;
        const normalizedDeviceId =
          typeof targetDeviceId === 'string' && targetDeviceId.trim().length > 0
            ? targetDeviceId.trim()
            : null;
        if (normalizedSessionId) {
          latestChatHtmlBySession.set(normalizedSessionId, {
            html: sanitized,
            targetKey,
            sessionId: normalizedSessionId,
            deviceId: normalizedDeviceId,
            baseUrl: chatUrl,
          });
        }
        setChatHtmlTargetKey(targetKey);
        setChatHtmlContent(sanitized);
        setChatHtmlSessionId(normalizedSessionId);
        setChatHtmlDeviceId(normalizedDeviceId);
        setChatHtmlFailedTargetKey(current => (current === targetKey ? null : current));
      } catch (error) {
        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }
        console.error('[chatHtml] Failed to prefetch HTML:', error);
        setChatHtmlFailedTargetKey(targetKey);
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
    setChatHtmlFailedTargetKey(null);
    setChatHtmlSessionId(null);
    setChatHtmlDeviceId(null);
    setMountedChatTarget(null);
    setLoadedChatTargetKey(null);
  }, [hasSession, setLoadedChatTargetKey, setMountedChatTarget]);

  useEffect(() => {
    if (!activeChat) {
      return;
    }
    void prefetchChatHtml(activeChat);
  }, [activeChat, accessTokenVersion, prefetchChatHtml]);

  useEffect(() => {
    const activeSessionId =
      typeof activeChat?.sessionId === 'string' && activeChat.sessionId.trim().length > 0
        ? activeChat.sessionId.trim()
        : null;
    if (!activeSessionId || chatHtmlContent) {
      return;
    }
    const cached = latestChatHtmlBySession.get(activeSessionId);
    if (!cached) {
      return;
    }
    setChatHtmlTargetKey(cached.targetKey);
    setChatHtmlContent(cached.html);
    setChatHtmlSessionId(cached.sessionId);
    setChatHtmlDeviceId(cached.deviceId);
    setChatHtmlFailedTargetKey(current => (current === cached.targetKey ? null : current));
    console.log('[chatHtml] Restored cached prefetched HTML for active session', {
      sessionId: cached.sessionId,
      deviceId: cached.deviceId,
    });
  }, [activeChat, chatHtmlContent]);

  return {
    chatHtmlContent,
    chatHtmlTargetKey,
    chatHtmlFailedTargetKey,
    chatHtmlSessionId,
    chatHtmlDeviceId,
    prefetchChatHtml,
  };
}
