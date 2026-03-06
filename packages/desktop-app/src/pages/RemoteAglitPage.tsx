import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { ChatApiEndpoint, REMOTE_ACCESS_PREFIXES, requestChatApi } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import {
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  getRemoteUserAuthHeaders,
  setDesktopDirectUrl,
} from '../config/api';
import { useAglitAccessStore } from '../stores/aglitAccessStore';
import {
  decryptBody as decryptSymmetricBody,
  isEncryptedPayload as isSymmetricEncryptedPayload,
} from '../utils/symmetricCrypto';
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

type LogoBadgeProps = {
  label: string;
  className?: string;
};

const LogoBadge = ({ label, className = '' }: LogoBadgeProps) => {
  return (
    <span
      className={`inline-flex items-center gap-2.5 rounded-full border border-blue-400/30 bg-gradient-to-r from-blue-500/18 via-slate-900/18 to-blue-500/18 px-3.5 py-1.5 backdrop-blur-lg ${className}`}
    >
      <img src="/logo-icon.png" alt={label} className="h-4 w-4 brightness-0 invert" />
      <span className="text-[0.55rem] font-semibold uppercase tracking-[0.36em] text-blue-100/90">
        {label}
      </span>
    </span>
  );
};

const WindowsIcon = ({ className = '' }: { className?: string }) => {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <rect x="2" y="3" width="9" height="8" />
      <rect x="13" y="3" width="9" height="8" />
      <rect x="2" y="13" width="9" height="8" />
      <rect x="13" y="13" width="9" height="8" />
    </svg>
  );
};

const AppleIcon = ({ className = '' }: { className?: string }) => {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
    </svg>
  );
};

const MAC_DOWNLOAD_URL = 'https://github.com/Aglit-AI/desktop-app-release-mac/releases';
const WINDOWS_DOWNLOAD_URL = 'https://github.com/Aglit-AI/desktop-app-release-win/releases';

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
      setDesktopDirectUrl(response.headers.get('x-aglit-proxied-origin'));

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
      setDesktopDirectUrl(response.headers.get('x-aglit-proxied-origin'));

      if (!response.ok) {
        if (response.status === 404) {
          setRecentChats([]);
          return;
        }
        throw new Error(`Failed to fetch recent chats (${response.status})`);
      }

      const rawPayload = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;

      let payload = rawPayload as {
        conversations?: Array<Record<string, unknown>>;
        chats?: Array<Record<string, unknown>>;
      } | null;

      if (rawPayload && isPublicChatMode && isSymmetricEncryptedPayload(rawPayload)) {
        const authSessionId = getPublicChatAuthSessionId();
        if (!authSessionId) {
          throw new Error('Missing public auth session for encrypted recent chats response');
        }
        payload = (await decryptSymmetricBody(authSessionId, rawPayload).catch(error => {
          throw new Error(
            `Failed to decrypt recent chats payload: ${error instanceof Error ? error.message : String(error)}`
          );
        })) as {
          conversations?: Array<Record<string, unknown>>;
          chats?: Array<Record<string, unknown>>;
        } | null;
      }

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
        <main className="flex flex-1 min-h-0 flex-col overflow-hidden">
          <section className="relative z-10 border-b border-sky-400/20 bg-sky-500/10">
            <div className="mx-auto flex w-full max-w-[1400px] flex-wrap items-center justify-between gap-3 px-4 py-3 text-sky-100 sm:px-6">
              <LogoBadge label={t('webApp.brandName')} />
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={MAC_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 min-w-[140px] items-center justify-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
                >
                  <AppleIcon className="h-4 w-4" />
                  {t('webApp.appPortal.downloadMac')}
                </a>
                <a
                  href={WINDOWS_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 min-w-[140px] items-center justify-center gap-2 rounded-full border border-sky-300/40 bg-sky-400/20 px-3 py-1.5 text-xs font-semibold text-sky-100 transition hover:border-sky-200/60 hover:bg-sky-400/30"
                >
                  <WindowsIcon className="h-4 w-4" />
                  {t('webApp.appPortal.downloadWindows')}
                </a>
              </div>
            </div>
          </section>

          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <aside className="w-full border-b border-slate-800/70 bg-slate-950/95 lg:w-80 lg:flex-shrink-0 lg:border-b-0 lg:border-r">
              <div className="h-full overflow-y-auto px-4 py-4 sm:px-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                    Recent Chats
                  </h2>
                  {isRecentChatsLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
                  ) : null}
                </div>
                {recentChats.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {recentChats.map(chat =>
                      chat.canOpen ? (
                        <a
                          key={chat.id}
                          href={buildRemoteChatUrl(chat.id)}
                          className="block rounded-lg border border-slate-800 bg-slate-900/65 px-3 py-2 transition hover:border-slate-700 hover:bg-slate-900"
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
            </aside>

            <section className="flex min-h-0 flex-1 overflow-hidden">
              <HomePage />
            </section>
          </div>

          <footer className="border-t border-blue-400/10 bg-slate-950/85 py-3 backdrop-blur-md">
            <div className="mx-auto flex w-full max-w-[1400px] flex-wrap items-center justify-between gap-2 px-4 text-xs text-blue-200/70 sm:px-6">
              <div>{t('webApp.footer.copyright', { year: new Date().getFullYear() })}</div>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href="https://aglit.ai/security"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-300/70 transition-colors hover:text-cyan-300 hover:underline"
                >
                  Security
                </a>
                <a
                  href="https://aglit.ai/blog"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-300/70 transition-colors hover:text-cyan-300 hover:underline"
                >
                  Blog
                </a>
                <a
                  href="https://aglit.ai/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-300/70 transition-colors hover:text-cyan-300 hover:underline"
                >
                  {t('webApp.footer.privacy')}
                </a>
                <a
                  href="https://aglit.ai/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-300/70 transition-colors hover:text-cyan-300 hover:underline"
                >
                  {t('webApp.footer.terms')}
                </a>
              </div>
            </div>
          </footer>
        </main>
      ) : null}
    </div>
  );
}
