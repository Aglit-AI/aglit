import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { ChatApiEndpoint, REMOTE_ACCESS_PREFIXES, requestChatApi } from '@aglit-ai/types';
import { ChevronLeft, Loader2 } from 'lucide-react';

import App from '../App';
import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import type { AglitWebsiteBranding } from '../components/aglit/aglitWorkspaceModel';
import {
  clearPublicChatApiKey,
  getPublicChatApiKey,
  getPublicChatAuthSessionId,
  getRemoteUserAuthHeaders,
  getRemoteWorkspaceIdFromLocation,
  setDesktopDirectUrl,
  setPublicChatApiKey,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
} from '../config/api';
import type { View } from '../stores/pageStore';
import { useSelectedWorkspaceStore } from '../stores/selectedWorkspaceStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { storeApiKey } from '../utils/symmetricCrypto';

interface WorkspaceAccessPayload {
  workspaceId: string;
  slug: string;
  displayName?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  websiteBranding?: AglitWebsiteBranding;
  apiKeyId?: string;
  apiKeyName?: string;
}

const getWorkspaceReferenceIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return getRemoteWorkspaceIdFromLocation();
};

const getInitialRemoteViewFromUrl = (): View => {
  if (typeof window === 'undefined') {
    return 'home';
  }
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('sessionId')?.trim();
  if (sessionId) {
    return 'chat';
  }
  const normalized = params.get('surface')?.trim().toLowerCase();
  if (normalized === 'new-chat') {
    return 'new-chat';
  }
  return 'home';
};

const getSessionIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('sessionId');
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getRemoteWorkspaceBackTarget = (): string => {
  if (typeof window === 'undefined') {
    return '/new-chat';
  }

  const fallback = '/new-chat';
  const referrer = typeof document.referrer === 'string' ? document.referrer.trim() : '';
  if (!referrer) {
    return fallback;
  }

  try {
    const referrerUrl = new URL(referrer);
    if (referrerUrl.origin !== window.location.origin) {
      return fallback;
    }
    if (referrerUrl.pathname.startsWith('/aglits')) {
      return `${referrerUrl.pathname}${referrerUrl.search}${referrerUrl.hash}`;
    }
  } catch {
    return fallback;
  }

  return fallback;
};

export function RemoteWorkspacePage() {
  const { t } = useTypedTranslation();
  const setActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.setActiveAccess);
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);
  const initialHasFastPublicAuthHint =
    typeof window !== 'undefined' &&
    Boolean(
      getWorkspaceReferenceIdFromUrl() && (getPublicChatApiKey() || getPublicChatAuthSessionId())
    );

  const [isInitializing, setIsInitializing] = useState(() => !initialHasFastPublicAuthHint);
  const [isAuthenticated, setIsAuthenticated] = useState(() => initialHasFastPublicAuthHint);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [publicAuthMode, setPublicAuthMode] = useState<'api_key' | 'email'>('api_key');
  const [error, setError] = useState<string | null>(null);

  const workspaceReferenceId = useMemo(() => getWorkspaceReferenceIdFromUrl(), []);
  const initialView = useMemo(() => getInitialRemoteViewFromUrl(), []);
  const requestedSessionId = useMemo(() => getSessionIdFromUrl(), []);
  const backTarget = useMemo(() => getRemoteWorkspaceBackTarget(), []);
  const routeScope = useMemo<'public' | 'workspace'>(() => {
    if (typeof window === 'undefined') {
      return workspaceReferenceId ? 'workspace' : 'public';
    }
    const pathname = window.location.pathname || '';
    if (
      pathname.startsWith('/remote-access/workspaces') ||
      pathname.startsWith('/remote-access/workspaces/')
    ) {
      return 'workspace';
    }
    return workspaceReferenceId ? 'workspace' : 'public';
  }, [workspaceReferenceId]);

  const isPublicChatMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    if ((window as any).__CHAT_MODE__ === 'public') {
      return true;
    }
    if ((window as any).__CHAT_MODE__ === 'workspace') {
      return true;
    }
    if ((window as any).__REMOTE_CHAT_SCOPE__ === 'workspace') {
      return true;
    }
    return Boolean(workspaceReferenceId);
  }, [workspaceReferenceId]);

  const hasFastPublicAuthHint = useMemo(() => {
    if (!isPublicChatMode || !workspaceReferenceId) {
      return false;
    }
    return Boolean(getPublicChatApiKey() || getPublicChatAuthSessionId());
  }, [isPublicChatMode, workspaceReferenceId]);

  useEffect(() => {
    if (!hasFastPublicAuthHint) {
      return;
    }
    setIsAuthenticated(true);
  }, [hasFastPublicAuthHint]);

  useEffect(() => {
    if (!isPublicChatMode || typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const canonicalApiKey = params.get('apiKey')?.trim() || null;
    const legacyApiKey = params.get('api_key')?.trim() || null;
    if (!canonicalApiKey && legacyApiKey) {
      params.set('apiKey', legacyApiKey);
      params.delete('api_key');
      const nextQuery = params.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`
      );
    } else if (legacyApiKey) {
      params.delete('api_key');
      const nextQuery = params.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`
      );
    }

    const queryApiKey = params.get('apiKey');
    if (!queryApiKey || queryApiKey.trim().length === 0) {
      return;
    }
    setPublicChatApiKey(queryApiKey.trim());
  }, [isPublicChatMode]);

  const remoteChatApiBasePath = useMemo(() => {
    const defaultApiBase = isPublicChatMode
      ? routeScope === 'workspace'
        ? REMOTE_ACCESS_PREFIXES.workspace
        : REMOTE_ACCESS_PREFIXES.public
      : REMOTE_ACCESS_PREFIXES.user;
    if (typeof window === 'undefined') {
      return defaultApiBase;
    }
    if (isPublicChatMode && workspaceReferenceId) {
      return defaultApiBase;
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return defaultApiBase;
  }, [isPublicChatMode, routeScope, workspaceReferenceId]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isPublicChatMode) {
      return;
    }
    (window as any).__CHAT_MODE__ = routeScope === 'workspace' ? 'workspace' : 'public';
    (window as any).__REMOTE_CHAT_SCOPE__ = routeScope;
    (window as any).__REMOTE_CHAT_API_BASE_PATH__ = remoteChatApiBasePath;
    if (window.location?.origin) {
      (window as any).__API_BASE_URL__ = `${window.location.origin}${remoteChatApiBasePath}`;
    }
  }, [isPublicChatMode, remoteChatApiBasePath, routeScope]);

  const applyWorkspaceAccess = useCallback(
    (value: unknown) => {
      if (!value || typeof value !== 'object') {
        clearActiveWorkspaceAccess();
        return;
      }
      const payload = value as Partial<WorkspaceAccessPayload>;
      const workspaceId = typeof payload.workspaceId === 'string' ? payload.workspaceId.trim() : '';
      const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
      if (!workspaceId || !slug) {
        clearActiveWorkspaceAccess();
        return;
      }
      setActiveWorkspaceAccess({
        workspaceId,
        slug,
        displayName: payload.displayName,
        companyId: payload.companyId,
        organizationId: payload.organizationId,
        teamId: payload.teamId,
        companyName: payload.companyName,
        organizationName: payload.organizationName,
        teamName: payload.teamName,
        companyLogoUrl: payload.companyLogoUrl,
        websiteBranding: payload.websiteBranding,
        apiKeyId: payload.apiKeyId,
        apiKeyName: payload.apiKeyName,
      });
      setSelectedWorkspaceId(workspaceId);
    },
    [clearActiveWorkspaceAccess, setActiveWorkspaceAccess, setSelectedWorkspaceId]
  );

  const runAuthCheck = useCallback(async () => {
    if (!workspaceReferenceId) {
      setError('Missing workspace reference ID in URL');
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setIsInitializing(false);
      clearActiveWorkspaceAccess();
      return;
    }

    try {
      setIsInitializing(true);
      const resolvedBaseUrl = /^https?:\/\//i.test(remoteChatApiBasePath)
        ? remoteChatApiBasePath
        : `${window.location.origin}${remoteChatApiBasePath}`;
      const publicApiKey = isPublicChatMode ? getPublicChatApiKey() : null;
      const apiHeaders: Record<string, string> | undefined = isPublicChatMode
        ? (() => {
            const remoteUserHeaders = getRemoteUserAuthHeaders();
            if (routeScope === 'workspace') {
              return {
                ...remoteUserHeaders,
                ...(publicApiKey ? { 'x-api-key': publicApiKey } : {}),
              };
            }
            return publicApiKey ? { 'x-api-key': publicApiKey } : undefined;
          })()
        : { ...getRemoteUserAuthHeaders() };
      const authenticateWithPublicApiKey = async (): Promise<{
        handled: boolean;
        ok: boolean;
        payload: any;
        status: number;
      }> => {
        if (!isPublicChatMode || !publicApiKey) {
          return {
            handled: false,
            ok: false,
            payload: null,
            status: 0,
          };
        }

        const bootstrapResponse = await requestChatApi({
          baseUrl: resolvedBaseUrl,
          endpoint: ChatApiEndpoint.AUTHENTICATE,
          params: {},
          query: {
            workspaceId: workspaceReferenceId,
            ...(requestedSessionId ? { sessionId: requestedSessionId } : {}),
          },
          context: routeScope,
          headers: { 'x-api-key': publicApiKey },
          body: { apiKey: publicApiKey, cryptoEnabled: routeScope !== 'workspace' },
          credentials: 'include',
        });

        let bootstrapPayload: any = null;
        try {
          bootstrapPayload = await bootstrapResponse.json();
        } catch {
          bootstrapPayload = null;
        }

        if (
          bootstrapPayload &&
          typeof bootstrapPayload === 'object' &&
          'aglitAccess' in bootstrapPayload
        ) {
          applyWorkspaceAccess((bootstrapPayload as { aglitAccess?: unknown }).aglitAccess);
        }
        await hydratePublicAuthPayload(bootstrapPayload, publicApiKey);

        if (bootstrapResponse.ok && bootstrapPayload?.authenticated === true) {
          setError(null);
          setShowLoginDialog(false);
          setIsAuthenticated(true);
          return {
            handled: true,
            ok: true,
            payload: bootstrapPayload,
            status: bootstrapResponse.status,
          };
        }

        if (bootstrapResponse.status === 401) {
          clearPublicChatApiKey();
        }

        return {
          handled: true,
          ok: false,
          payload: bootstrapPayload,
          status: bootstrapResponse.status,
        };
      };

      const hydratePublicAuthPayload = async (
        authPayload: any,
        apiKeyOverride?: string | null
      ): Promise<void> => {
        if (!isPublicChatMode || !authPayload || typeof authPayload !== 'object') {
          return;
        }
        const sessionId =
          typeof authPayload.sessionId === 'string' && authPayload.sessionId.trim().length > 0
            ? authPayload.sessionId.trim()
            : null;
        if (sessionId) {
          setPublicChatAuthSessionId(sessionId);
          if (routeScope !== 'workspace' && authPayload.cryptoEnabled === true) {
            const apiKey = (apiKeyOverride ?? getPublicChatApiKey())?.trim();
            if (apiKey) {
              try {
                await storeApiKey(sessionId, apiKey);
              } catch (error) {
                console.warn(
                  '[RemoteWorkspacePage] Failed to store public chat symmetric key:',
                  error
                );
              }
            }
          }
        }
        if (
          routeScope !== 'workspace' &&
          typeof authPayload.sessionOwnerSessionId === 'string' &&
          authPayload.sessionOwnerSessionId.trim().length > 0 &&
          typeof authPayload.sessionOwnerToken === 'string' &&
          authPayload.sessionOwnerToken.trim().length > 0
        ) {
          setPublicChatSessionOwnerToken(
            authPayload.sessionOwnerSessionId.trim(),
            authPayload.sessionOwnerToken.trim()
          );
        }
      };

      if (isPublicChatMode && publicApiKey) {
        const fastAuth = await authenticateWithPublicApiKey();
        if (fastAuth.ok) {
          return;
        }
      }

      const response = await requestChatApi({
        baseUrl: resolvedBaseUrl,
        endpoint: ChatApiEndpoint.CHECK_AUTH,
        params: {},
        query: {
          workspaceId: workspaceReferenceId,
          ...(requestedSessionId ? { sessionId: requestedSessionId } : {}),
        },
        context: isPublicChatMode ? routeScope : 'user',
        headers: apiHeaders,
        credentials: 'include',
      });
      setDesktopDirectUrl(response.headers.get('x-aglit-proxied-origin'));

      let payload: any = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (payload && typeof payload === 'object' && 'aglitAccess' in payload) {
        applyWorkspaceAccess((payload as { aglitAccess?: unknown }).aglitAccess);
      }
      await hydratePublicAuthPayload(payload);

      if (response.ok && payload?.authenticated === true) {
        setError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(true);
        return;
      }

      const payloadAuthMode =
        payload?.authMode === 'email' || payload?.authMode === 'api_key' ? payload.authMode : null;

      if (payload?.requiresEmail === true) {
        clearPublicChatApiKey();
        setError(null);
        setPublicAuthMode('email');
        setShowLoginDialog(true);
        setIsAuthenticated(false);
        return;
      }

      if (payload?.requiresApiKey === true || response.status === 401) {
        if (isPublicChatMode && publicApiKey) {
          const bootstrapResult = await authenticateWithPublicApiKey();
          if (bootstrapResult.ok) {
            return;
          }
        }
        setError(null);
        setPublicAuthMode(payloadAuthMode ?? 'api_key');
        setShowLoginDialog(true);
        setIsAuthenticated(false);
        return;
      }

      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote workspace access.'
      );
    } catch (authError) {
      console.error('[RemoteWorkspacePage] Auth check failed:', authError);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(t('dialogs.apiKeyLogin.connectionError'));
    } finally {
      setIsInitializing(false);
    }
  }, [
    workspaceReferenceId,
    applyWorkspaceAccess,
    clearActiveWorkspaceAccess,
    isPublicChatMode,
    requestedSessionId,
    remoteChatApiBasePath,
    routeScope,
    t,
  ]);

  useEffect(() => {
    void runAuthCheck();
  }, [runAuthCheck]);

  useEffect(() => {
    return () => {
      clearActiveWorkspaceAccess();
    };
  }, [clearActiveWorkspaceAccess]);

  useEffect(() => {
    if (isAuthenticated && workspaceReferenceId) {
      setSelectedWorkspaceId(workspaceReferenceId);
    }
  }, [workspaceReferenceId, isAuthenticated, setSelectedWorkspaceId]);

  const handleLoginSuccess = useCallback(() => {
    setShowLoginDialog(false);
    void runAuthCheck();
  }, [runAuthCheck]);

  const handleBack = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const referrer = typeof document.referrer === 'string' ? document.referrer.trim() : '';
    if (referrer) {
      try {
        const referrerUrl = new URL(referrer);
        if (
          referrerUrl.origin === window.location.origin &&
          referrerUrl.pathname.startsWith('/aglits') &&
          window.history.length > 1
        ) {
          window.history.back();
          return;
        }
      } catch {
        // Fall through to explicit navigation.
      }
    }

    window.location.assign(backTarget);
  }, [backTarget]);

  if (error && !showLoginDialog) {
    return (
      <div className="safe-area-container flex min-h-screen w-full items-center justify-center bg-slate-950 px-6 text-slate-100">
        <div className="max-w-md rounded-xl border border-slate-700/70 bg-slate-900/80 p-6">
          <h2 className="text-lg font-semibold">Error</h2>
          <p className="mt-2 text-sm text-slate-300">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="safe-area-container flex h-screen min-h-screen w-full flex-col bg-slate-950">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-start p-4 sm:p-5">
        <button
          type="button"
          onClick={handleBack}
          className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-slate-700/80 bg-slate-950/85 px-3 py-2 text-sm font-medium text-slate-100 shadow-lg shadow-black/20 backdrop-blur hover:border-slate-600 hover:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400/60"
        >
          <ChevronLeft className="h-4 w-4" />
          <span>Back</span>
        </button>
      </div>
      <ApiKeyLoginDialog
        isOpen={showLoginDialog}
        onSuccess={handleLoginSuccess}
        authMode={publicAuthMode}
      />
      {isInitializing && !isAuthenticated ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
            <p className="text-sm">Loading...</p>
          </div>
        </div>
      ) : isAuthenticated ? (
        <App remoteScoped={true} initialView={initialView} />
      ) : null}
    </div>
  );
}
