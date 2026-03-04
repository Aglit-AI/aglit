import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { ChatApiEndpoint, REMOTE_ACCESS_PREFIXES, requestChatApi } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import { getPublicChatSessionOwnerToken, getRemoteUserAuthHeaders } from '../config/api';
import { useAglitAccessStore } from '../stores/aglitAccessStore';
import { HomePage } from './HomePage';

interface AglitAccessPayload {
  referenceId: string;
  slug: string;
  displayName?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  apiKeyId?: string;
  apiKeyName?: string;
}

interface RecentChatSummary {
  id: string;
  title: string;
  lastActivityLabel: string | null;
  canOpen: boolean;
}

const formatRecentChatTimestamp = (value: unknown): string | null => {
  if (!value) {
    return null;
  }
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

const getAglitReferenceIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('aglitReferenceId');
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export function RemoteAglitPage() {
  const { t } = useTypedTranslation();
  const setActiveAglitAccess = useAglitAccessStore(state => state.setActiveAccess);
  const clearActiveAglitAccess = useAglitAccessStore(state => state.clearActiveAccess);

  const [isInitializing, setIsInitializing] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentChats, setRecentChats] = useState<RecentChatSummary[]>([]);
  const [isRecentChatsLoading, setIsRecentChatsLoading] = useState(false);

  const aglitReferenceId = useMemo(() => getAglitReferenceIdFromUrl(), []);
  const remoteAgentId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const raw = (window as any).__AGENT_ID__;
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
  }, []);

  const isPublicChatMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return (window as any).__CHAT_MODE__ === 'public';
  }, []);

  const remoteChatApiBasePath = useMemo(() => {
    const defaultApiBase = isPublicChatMode
      ? REMOTE_ACCESS_PREFIXES.public
      : REMOTE_ACCESS_PREFIXES.user;
    if (typeof window === 'undefined') {
      return defaultApiBase;
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return defaultApiBase;
  }, [isPublicChatMode]);

  const applyAglitAccess = useCallback(
    (value: unknown) => {
      if (!value || typeof value !== 'object') {
        clearActiveAglitAccess();
        return;
      }
      const payload = value as Partial<AglitAccessPayload>;
      const referenceId = typeof payload.referenceId === 'string' ? payload.referenceId.trim() : '';
      const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
      if (!referenceId || !slug) {
        clearActiveAglitAccess();
        return;
      }
      setActiveAglitAccess({
        referenceId,
        slug,
        displayName: payload.displayName,
        companyId: payload.companyId,
        organizationId: payload.organizationId,
        teamId: payload.teamId,
        companyName: payload.companyName,
        organizationName: payload.organizationName,
        teamName: payload.teamName,
        companyLogoUrl: payload.companyLogoUrl,
        apiKeyId: payload.apiKeyId,
        apiKeyName: payload.apiKeyName,
      });
    },
    [clearActiveAglitAccess, setActiveAglitAccess]
  );

  const runAuthCheck = useCallback(async () => {
    if (!aglitReferenceId) {
      setError('Missing aglitReferenceId in URL');
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setIsInitializing(false);
      clearActiveAglitAccess();
      return;
    }

    try {
      setIsInitializing(true);
      const resolvedBaseUrl = /^https?:\/\//i.test(remoteChatApiBasePath)
        ? remoteChatApiBasePath
        : `${window.location.origin}${remoteChatApiBasePath}`;
      const response = await requestChatApi({
        baseUrl: resolvedBaseUrl,
        endpoint: ChatApiEndpoint.CHECK_AUTH,
        params: {},
        query: { aglitReferenceId },
        context: isPublicChatMode ? 'public' : 'user',
        headers: isPublicChatMode ? {} : { ...getRemoteUserAuthHeaders() },
        credentials: 'include',
      });

      let payload: any = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (payload && typeof payload === 'object' && 'aglitAccess' in payload) {
        applyAglitAccess((payload as { aglitAccess?: unknown }).aglitAccess);
      }

      if (response.ok && payload?.authenticated === true) {
        setError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(true);
        return;
      }

      if (response.status === 401 || payload?.requiresApiKey === true) {
        setError(null);
        setShowLoginDialog(true);
        setIsAuthenticated(false);
        return;
      }

      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote aglit access.'
      );
    } catch (authError) {
      console.error('[RemoteAglitPage] Auth check failed:', authError);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(t('dialogs.apiKeyLogin.connectionError'));
    } finally {
      setIsInitializing(false);
    }
  }, [
    aglitReferenceId,
    applyAglitAccess,
    clearActiveAglitAccess,
    isPublicChatMode,
    remoteChatApiBasePath,
    t,
  ]);

  const loadRecentChats = useCallback(async () => {
    if (!isAuthenticated) {
      setRecentChats([]);
      return;
    }

    try {
      setIsRecentChatsLoading(true);
      const resolvedBaseUrl = /^https?:\/\//i.test(remoteChatApiBasePath)
        ? remoteChatApiBasePath
        : `${window.location.origin}${remoteChatApiBasePath}`;
      const response = await requestChatApi({
        baseUrl: resolvedBaseUrl,
        endpoint: ChatApiEndpoint.LIST_CHATS,
        params: {},
        query: {
          limit: 8,
          ...(aglitReferenceId ? { aglitReferenceId } : {}),
        },
        context: isPublicChatMode ? 'public' : 'user',
        headers: isPublicChatMode ? {} : { ...getRemoteUserAuthHeaders() },
        credentials: 'include',
      });

      if (!response.ok) {
        if (response.status === 404) {
          setRecentChats([]);
          return;
        }
        throw new Error(`Failed to fetch recent chats (${response.status})`);
      }

      const payload = (await response.json().catch(() => null)) as {
        conversations?: Array<Record<string, unknown>>;
        chats?: Array<Record<string, unknown>>;
      } | null;
      const rawConversations = Array.isArray(payload?.conversations)
        ? payload.conversations
        : Array.isArray(payload?.chats)
          ? payload.chats
          : [];

      const normalized = rawConversations
        .map((conversation): RecentChatSummary | null => {
          const id =
            typeof conversation.id === 'string' && conversation.id.trim().length > 0
              ? conversation.id.trim()
              : null;
          if (!id) {
            return null;
          }
          const title =
            typeof conversation.title === 'string' && conversation.title.trim().length > 0
              ? conversation.title.trim()
              : `Session ${id}`;
          const lastActivityLabel =
            formatRecentChatTimestamp(conversation.lastActivity) ??
            formatRecentChatTimestamp(conversation.updatedAt) ??
            formatRecentChatTimestamp(conversation.startTime);
          return {
            id,
            title,
            lastActivityLabel,
            canOpen: !isPublicChatMode || Boolean(getPublicChatSessionOwnerToken(id)),
          };
        })
        .filter((entry): entry is RecentChatSummary => Boolean(entry));

      setRecentChats(normalized);
    } catch (recentChatsError) {
      console.warn('[RemoteAglitPage] Failed to load recent chats:', recentChatsError);
      setRecentChats([]);
    } finally {
      setIsRecentChatsLoading(false);
    }
  }, [aglitReferenceId, isAuthenticated, isPublicChatMode, remoteChatApiBasePath]);

  useEffect(() => {
    void runAuthCheck();
  }, [runAuthCheck]);

  useEffect(() => {
    void loadRecentChats();
  }, [loadRecentChats]);

  useEffect(() => {
    return () => {
      clearActiveAglitAccess();
    };
  }, [clearActiveAglitAccess]);

  const handleLoginSuccess = useCallback(() => {
    setShowLoginDialog(false);
    void runAuthCheck();
  }, [runAuthCheck]);

  const buildRemoteChatUrl = useCallback(
    (sessionId: string): string => {
      const agentId = remoteAgentId ?? 'root-agent';
      return `/agents/${encodeURIComponent(agentId)}/chats?sessionId=${encodeURIComponent(sessionId)}`;
    },
    [remoteAgentId]
  );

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
      <ApiKeyLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />
      {isInitializing && !isAuthenticated ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
            <p className="text-sm">Loading...</p>
          </div>
        </div>
      ) : isAuthenticated ? (
        <main className="flex flex-1 min-h-0 max-h-full flex-col overflow-y-auto overflow-x-hidden">
          <section className="border-b border-slate-800/70 bg-slate-950/95">
            <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                  Recent Chats
                </h2>
                {isRecentChatsLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
                ) : null}
              </div>
              {recentChats.length > 0 ? (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {recentChats.map(chat =>
                    chat.canOpen ? (
                      <a
                        key={chat.id}
                        href={buildRemoteChatUrl(chat.id)}
                        className="rounded-lg border border-slate-800 bg-slate-900/65 px-3 py-2 transition hover:border-slate-700 hover:bg-slate-900"
                      >
                        <p className="line-clamp-1 text-sm font-medium text-slate-100">
                          {chat.title}
                        </p>
                        <p className="mt-1 text-xs text-slate-400">
                          {chat.lastActivityLabel ?? 'No recent activity'}
                        </p>
                      </a>
                    ) : (
                      <div
                        key={chat.id}
                        className="rounded-lg border border-slate-800/70 bg-slate-900/40 px-3 py-2 opacity-80"
                      >
                        <p className="line-clamp-1 text-sm font-medium text-slate-200">
                          {chat.title}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          {chat.lastActivityLabel ?? 'No recent activity'}
                        </p>
                      </div>
                    )
                  )}
                </div>
              ) : (
                <p className="mt-3 text-xs text-slate-500">No recent chats yet.</p>
              )}
            </div>
          </section>
          <HomePage />
        </main>
      ) : null}
    </div>
  );
}
