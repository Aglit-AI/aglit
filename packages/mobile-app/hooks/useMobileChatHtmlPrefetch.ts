import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatModeParam } from '@aglit-ai/types';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import { buildMobileRemoteChatUrl } from '../lib/mobileRemoteRoutes';

type CachedChatHtmlEntry = {
  version: number;
  html: string;
  targetKey: string;
  sessionId: string | null;
  deviceId: string | null;
  baseUrl: string | null;
};

const CHAT_HTML_CACHE_VERSION = 2;
const latestChatHtmlBySession = new Map<string, CachedChatHtmlEntry>();

const collectModuleScriptDiagnostics = (html: string) => {
  const moduleScriptSources = Array.from(
    html.matchAll(/<script\b[^>]*type=['"]module['"][^>]*src=['"]([^'"]+)['"][^>]*>/gi),
    match => match[1]
  );
  const inlineModuleImports = Array.from(
    html.matchAll(/<script\b[^>]*type=['"]module['"][^>]*>([\s\S]*?)<\/script>/gi)
  )
    .flatMap(match =>
      Array.from(
        match[1].matchAll(/import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/g),
        entry => entry[1]
      )
    )
    .filter(Boolean);
  return {
    moduleScriptSources: moduleScriptSources.slice(0, 10),
    inlineModuleImports: inlineModuleImports.slice(0, 10),
  };
};

export const getCachedChatHtmlBySession = (
  sessionId: string | null | undefined
): CachedChatHtmlEntry | null => {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    return null;
  }
  const cached = latestChatHtmlBySession.get(sessionId.trim()) ?? null;
  if (!cached || cached.version !== CHAT_HTML_CACHE_VERSION) {
    return null;
  }
  return cached;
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

const buildChatTargetCacheKey = (
  target: {
    agentId: string;
    sessionId?: string;
    title?: string | null;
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
  const sessionId =
    typeof target.sessionId === 'string' && target.sessionId.trim().length > 0
      ? target.sessionId.trim()
      : null;
  const stableSessionKey = {
    agentId: baseAgentId,
    sessionId,
    workspaceId: target.workspaceId ?? null,
    surface: target.surface ?? 'chat',
    deviceId: resolvedDeviceId,
    urlPath: target.urlPath ?? null,
  };
  if (sessionId) {
    return JSON.stringify(stableSessionKey);
  }
  return JSON.stringify({
    ...stableSessionKey,
    title: target.title ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    reloadNonce: (target as { reloadNonce?: string | null }).reloadNonce ?? null,
  });
};

const buildTargetUrl = (
  target: {
    agentId: string;
    sessionId?: string;
    workspaceId?: string | null;
    title?: string | null;
    context?: string | null;
    examplePhraseFilter?: string | string[] | null;
    mode?: ChatModeParam | null;
    surface?: 'chat' | 'computer' | 'terminal';
    deviceId?: string | null;
    urlPath?: string | null;
  },
  fallbackDeviceId: string | null
): string | null => {
  return buildMobileRemoteChatUrl(target.agentId, {
    sessionId: target.sessionId,
    workspaceId: target.workspaceId,
    title: target.title,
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
    prefetchTarget,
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
  const [chatHtmlBaseUrl, setChatHtmlBaseUrl] = useState<string | null>(null);
  const chatHtmlInFlightKeyRef = useRef<string | null>(null);

  const prefetchChatHtml = useCallback(
    async (target: any | null) => {
      if (!target || !hasSession) {
        return;
      }
      if ((target.surface ?? 'chat') !== 'chat') {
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
        setChatHtmlBaseUrl(null);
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

        const contentType = response.headers.get('content-type');
        const html = await response.text();
        const moduleDiagnostics = collectModuleScriptDiagnostics(html);
        const responseUrl =
          typeof response.url === 'string' && response.url.trim().length > 0
            ? response.url.trim()
            : chatUrl;
        const sanitized = sanitizeRemoteChatHtml(html, responseUrl);

        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }

        console.log('[chatHtml] Prefetch ready:', {
          target: target.title,
          surface: target.surface ?? 'chat',
          sessionId: target.sessionId,
          responseUrl: response.url,
          contentType,
          baseUrl: responseUrl,
          moduleScriptSources: moduleDiagnostics.moduleScriptSources,
          inlineModuleImports: moduleDiagnostics.inlineModuleImports,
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
            version: CHAT_HTML_CACHE_VERSION,
            html: sanitized,
            targetKey,
            sessionId: normalizedSessionId,
            deviceId: normalizedDeviceId,
            baseUrl: responseUrl,
          });
        }
        setChatHtmlTargetKey(targetKey);
        setChatHtmlContent(sanitized);
        setChatHtmlSessionId(normalizedSessionId);
        setChatHtmlDeviceId(normalizedDeviceId);
        setChatHtmlBaseUrl(responseUrl);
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
    setChatHtmlBaseUrl(null);
    setMountedChatTarget(null);
    setLoadedChatTargetKey(null);
  }, [hasSession, setLoadedChatTargetKey, setMountedChatTarget]);

  useEffect(() => {
    const target = activeChat ?? prefetchTarget;
    if (!target) {
      return;
    }
    void prefetchChatHtml(target);
  }, [activeChat, accessTokenVersion, prefetchChatHtml, prefetchTarget]);

  useEffect(() => {
    if ((activeChat?.surface ?? 'chat') !== 'chat') {
      return;
    }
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
    setChatHtmlBaseUrl(cached.baseUrl);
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
    chatHtmlBaseUrl,
    prefetchChatHtml,
  };
}
