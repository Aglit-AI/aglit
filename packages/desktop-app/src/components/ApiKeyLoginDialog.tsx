import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ChatApiEndpoint, requestChatApi } from '@aglit-ai/types';
import { AlertTriangle, Key, Loader2 } from 'lucide-react';

import analyticsService from '../analytics';
import {
  clearPublicChatApiKey,
  getPublicChatApiKey,
  getRemoteUserAuthHeaders,
  setDesktopDirectUrl,
  setPublicChatApiKey,
  setPublicChatAuthSessionId,
} from '../config/api';
import { ApiKeyGenerator } from '../pages/agent/components/shared/ApiKeyGenerator';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { storeApiKey } from '../utils/symmetricCrypto';
import { Dialog } from './Dialog';
import type { AglitWebsiteBranding } from './aglit/aglitWorkspaceModel';

interface ApiKeyLoginDialogProps {
  isOpen: boolean;
  onSuccess: () => void;
  authMode?: 'api_key' | 'email';
}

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
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  apiKeyId?: string;
  apiKeyName?: string;
}

interface GeneratedReferenceApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

interface ReferenceApiKeySummary {
  id: string;
  name: string;
  keyPreview: string;
  createdAt: string;
  lastUsed?: string;
}

export const ApiKeyLoginDialog = memo(function ApiKeyLoginDialog({
  isOpen,
  onSuccess,
  authMode = 'api_key',
}: ApiKeyLoginDialogProps) {
  const { t } = useTypedTranslation();
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const setActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.setActiveAccess);
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const [apiKey, setApiKey] = useState('');
  const [validating, setValidating] = useState(false);
  const [email, setEmail] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [requestingCode, setRequestingCode] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeReferenceKeys, setActiveReferenceKeys] = useState<ReferenceApiKeySummary[]>([]);
  const [referenceKeysLoading, setReferenceKeysLoading] = useState(false);
  const [referenceKeysError, setReferenceKeysError] = useState<string | null>(null);
  const hasAttemptedStoredKeyRef = useRef(false);
  const trackEvent = useCallback((eventName: string, payload?: Record<string, unknown>) => {
    analyticsService.trackEvent(eventName, {
      current_domain: typeof window !== 'undefined' ? window.location.hostname : undefined,
      page_path:
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}`
          : '/remote-chat',
      ...payload,
    });
  }, []);

  const isWorkspaceSurface = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const pathname = window.location.pathname || '';
    const hasReferenceId = Boolean(
      new URLSearchParams(window.location.search).get('workspaceId')?.trim().length
    );
    return (
      pathname === '/remote-access/workspace' ||
      pathname.startsWith('/remote-access/workspace/') ||
      hasReferenceId
    );
  }, []);

  const remoteChatApiBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return isWorkspaceSurface ? '/remote-access/workspace/api' : '/remote-access/public/api';
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return isWorkspaceSurface ? '/remote-access/workspace/api' : '/remote-access/public/api';
  }, [isWorkspaceSurface]);

  const isPublicChatMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return (window as any).__CHAT_MODE__ === 'public';
  }, []);

  const remoteContext = useMemo<'workspace' | 'public' | 'user'>(() => {
    if (!isPublicChatMode) {
      return 'user';
    }
    return isWorkspaceSurface ? 'workspace' : 'public';
  }, [isPublicChatMode, isWorkspaceSurface]);

  const workspaceId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const value = new URLSearchParams(window.location.search).get('workspaceId');
    if (!value || value.trim().length === 0) {
      return null;
    }
    return value.trim();
  }, []);
  const bootstrappedWorkspaceAccess = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const injected = (window as any).__AGLIT_ACCESS__;
    return injected && typeof injected === 'object'
      ? (injected as Partial<WorkspaceAccessPayload>)
      : null;
  }, []);
  const workspaceAccessHint = useMemo(() => {
    const activeAccess =
      activeWorkspaceAccess && activeWorkspaceAccess.workspaceId === workspaceId
        ? activeWorkspaceAccess
        : null;
    const fallbackAccess =
      bootstrappedWorkspaceAccess &&
      typeof bootstrappedWorkspaceAccess.workspaceId === 'string' &&
      bootstrappedWorkspaceAccess.workspaceId.trim() === workspaceId
        ? bootstrappedWorkspaceAccess
        : null;
    return activeAccess ?? fallbackAccess;
  }, [activeWorkspaceAccess, bootstrappedWorkspaceAccess, workspaceId]);
  const companyScopedEmailDomainHint = useMemo(() => {
    const companyId =
      typeof workspaceAccessHint?.companyId === 'string'
        ? workspaceAccessHint.companyId.trim().toLowerCase()
        : '';
    const organizationId =
      typeof workspaceAccessHint?.organizationId === 'string'
        ? workspaceAccessHint.organizationId.trim()
        : '';
    const teamId =
      typeof workspaceAccessHint?.teamId === 'string' ? workspaceAccessHint.teamId.trim() : '';
    if (!companyId || organizationId || teamId) {
      return null;
    }
    return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(companyId) ? companyId : null;
  }, [workspaceAccessHint]);
  const emailPromptText = useMemo(() => {
    if (authMode !== 'email') {
      return t('dialogs.apiKeyLogin.description');
    }
    if (isWorkspaceSurface && companyScopedEmailDomainHint) {
      return `Use your @${companyScopedEmailDomainHint} email to access this workspace. We will send a one-time verification code.`;
    }
    return isWorkspaceSurface
      ? 'Use your workplace email to access this workspace. We will send a one-time verification code.'
      : 'Use your email to continue. We will send a one-time verification code.';
  }, [authMode, companyScopedEmailDomainHint, isWorkspaceSurface, t]);
  const emailPlaceholder = useMemo(() => {
    if (companyScopedEmailDomainHint) {
      return `name@${companyScopedEmailDomainHint}`;
    }
    return isWorkspaceSurface ? 'allen@aglit.ai' : 'name@example.com';
  }, [companyScopedEmailDomainHint, isWorkspaceSurface]);
  const apiKeyFromQuery = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const params = new URLSearchParams(window.location.search);
    const queryApiKey = params.get('apiKey') || params.get('api_key');
    if (!queryApiKey || queryApiKey.trim().length === 0) {
      return null;
    }
    return queryApiKey.trim();
  }, []);

  const canManageReferenceApiKeys = useMemo(() => {
    if (!workspaceId || typeof window === 'undefined') {
      return false;
    }
    return typeof window.electronAPI?.invoke === 'function';
  }, [workspaceId]);

  const invokeDesktopApi = useCallback(
    async <T,>(request: { method: string; path: string; body?: unknown }): Promise<T> => {
      const invoke = window.electronAPI?.invoke;
      if (typeof invoke !== 'function') {
        throw new Error('Desktop API is unavailable');
      }
      const result = await invoke('api', request);
      return result as T;
    },
    []
  );

  const loadReferenceApiKeys = useCallback(async () => {
    if (!workspaceId || !canManageReferenceApiKeys) {
      return;
    }

    setReferenceKeysLoading(true);
    setReferenceKeysError(null);
    try {
      const response = await invokeDesktopApi<{
        success: boolean;
        error?: string;
        apiKeys?: ReferenceApiKeySummary[];
      }>({
        method: 'GET',
        path: `/system/package-resources/references/${encodeURIComponent(workspaceId)}/api-keys`,
      });

      if (!response?.success) {
        throw new Error(response?.error || 'Failed to load API keys');
      }

      setActiveReferenceKeys(Array.isArray(response.apiKeys) ? response.apiKeys : []);
    } catch (loadError) {
      const message =
        loadError instanceof Error ? loadError.message : 'Failed to load API keys for this aglit';
      setReferenceKeysError(message);
    } finally {
      setReferenceKeysLoading(false);
    }
  }, [workspaceId, canManageReferenceApiKeys, invokeDesktopApi]);

  const generateReferenceApiKey = useCallback(
    async (apiKeyName: string): Promise<GeneratedReferenceApiKey> => {
      if (!workspaceId) {
        throw new Error('Missing aglit reference ID');
      }

      const response = await invokeDesktopApi<{
        success: boolean;
        error?: string;
        apiKey?: GeneratedReferenceApiKey;
      }>({
        method: 'POST',
        path: `/system/package-resources/references/${encodeURIComponent(workspaceId)}/api-keys`,
        body: { name: apiKeyName },
      });

      if (!response?.success || !response.apiKey?.key) {
        throw new Error(response?.error || 'Failed to generate API key');
      }

      await loadReferenceApiKeys();
      return response.apiKey;
    },
    [workspaceId, invokeDesktopApi, loadReferenceApiKeys]
  );

  const submitApiKey = useCallback(
    async (rawKey: string, isAuto = false) => {
      const trimmedKey = rawKey.trim();
      if (!trimmedKey) {
        if (!isAuto) {
          trackEvent('remote_chat_api_key_login_failed', { reason: 'empty_key', is_auto: 0 });
          setError(t('dialogs.apiKeyLogin.emptyKey'));
        }
        return;
      }

      try {
        trackEvent('remote_chat_api_key_login_submit', { is_auto: isAuto ? 1 : 0 });
        setValidating(true);
        setError(null);

        const resolvedBaseUrl = /^https?:\/\//i.test(remoteChatApiBasePath)
          ? remoteChatApiBasePath
          : `${window.location.origin}${remoteChatApiBasePath}`;
        const response = await requestChatApi({
          baseUrl: resolvedBaseUrl,
          endpoint: ChatApiEndpoint.AUTHENTICATE,
          params: {},
          context: remoteContext,
          query:
            typeof window !== 'undefined'
              ? {
                  workspaceId:
                    new URLSearchParams(window.location.search).get('workspaceId') || undefined,
                }
              : undefined,
          headers: isPublicChatMode ? {} : { ...getRemoteUserAuthHeaders() },
          body: { apiKey: trimmedKey, cryptoEnabled: true },
          credentials: 'include',
        });
        setDesktopDirectUrl(response.headers.get('x-aglit-proxied-origin'));

        let responseBody: any = null;
        try {
          responseBody = await response.json();
        } catch {
          responseBody = null;
        }

        if (response.ok) {
          if (responseBody?.sessionId && typeof responseBody.sessionId === 'string') {
            setPublicChatAuthSessionId(responseBody.sessionId);
            if (responseBody.cryptoEnabled) {
              await storeApiKey(responseBody.sessionId, trimmedKey);
            }
          }
          const aglitAccess = responseBody?.aglitAccess as
            | WorkspaceAccessPayload
            | null
            | undefined;
          if (aglitAccess?.workspaceId && aglitAccess?.slug) {
            setActiveWorkspaceAccess({
              workspaceId: aglitAccess.workspaceId,
              slug: aglitAccess.slug,
              displayName: aglitAccess.displayName,
              companyId: aglitAccess.companyId,
              organizationId: aglitAccess.organizationId,
              teamId: aglitAccess.teamId,
              companyName: aglitAccess.companyName,
              organizationName: aglitAccess.organizationName,
              teamName: aglitAccess.teamName,
              companyLogoUrl: aglitAccess.companyLogoUrl,
              remoteAccessAllowedEmailPatterns: aglitAccess.remoteAccessAllowedEmailPatterns,
              websiteBranding: aglitAccess.websiteBranding,
              apiKeyId: aglitAccess.apiKeyId,
              apiKeyName: aglitAccess.apiKeyName,
            });
          } else {
            clearActiveWorkspaceAccess();
          }
          setPublicChatApiKey(trimmedKey);
          setApiKey('');
          trackEvent('remote_chat_api_key_login_success', { is_auto: isAuto ? 1 : 0 });
          onSuccess();
          return;
        }

        const messageFromServer =
          responseBody && typeof responseBody.message === 'string' ? responseBody.message : null;

        if (response.status === 401) {
          trackEvent('remote_chat_api_key_login_failed', { reason: 'invalid_key' });
          setError(messageFromServer ?? t('dialogs.apiKeyLogin.invalidKey'));
          clearPublicChatApiKey();
          clearActiveWorkspaceAccess();
        } else if (response.status === 400) {
          trackEvent('remote_chat_api_key_login_failed', { reason: 'invalid_format' });
          setError(messageFromServer ?? t('dialogs.apiKeyLogin.invalidFormat'));
          clearPublicChatApiKey();
          clearActiveWorkspaceAccess();
        } else {
          trackEvent('remote_chat_api_key_login_failed', {
            reason: 'session_error',
            status: response.status,
          });
          setError(messageFromServer ?? t('dialogs.apiKeyLogin.sessionError'));
        }
      } catch (err) {
        console.error('API key validation error:', err);
        trackEvent('remote_chat_api_key_login_failed', { reason: 'network_error' });
        setError(t('dialogs.apiKeyLogin.connectionError'));
      } finally {
        setValidating(false);
      }
    },
    [
      onSuccess,
      remoteChatApiBasePath,
      t,
      trackEvent,
      setActiveWorkspaceAccess,
      clearActiveWorkspaceAccess,
      isPublicChatMode,
      remoteContext,
    ]
  );

  const requestEmailCode = useCallback(
    async (rawEmail: string) => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        setError('Email is required.');
        return;
      }
      setRequestingCode(true);
      setError(null);
      try {
        const resolvedBaseUrl = /^https?:\/\//i.test(remoteChatApiBasePath)
          ? remoteChatApiBasePath
          : `${window.location.origin}${remoteChatApiBasePath}`;
        const response = await requestChatApi({
          baseUrl: resolvedBaseUrl,
          endpoint: ChatApiEndpoint.AUTHENTICATE,
          params: {},
          context: remoteContext,
          body: { email: normalizedEmail, requestCode: true },
          credentials: 'include',
        });
        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (!response.ok) {
          const message =
            payload && typeof payload.message === 'string'
              ? payload.message
              : 'Unable to send verification code.';
          setError(message);
          return;
        }
        setCodeSent(true);
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : 'Unable to send code.');
      } finally {
        setRequestingCode(false);
      }
    },
    [remoteContext, remoteChatApiBasePath]
  );

  const verifyEmailCode = useCallback(async () => {
    const normalizedEmail = email.trim().toLowerCase();
    const code = verificationCode.trim();
    if (!normalizedEmail || !code) {
      setError('Email and code are required.');
      return;
    }

    setValidating(true);
    setError(null);
    try {
      const resolvedBaseUrl = /^https?:\/\//i.test(remoteChatApiBasePath)
        ? remoteChatApiBasePath
        : `${window.location.origin}${remoteChatApiBasePath}`;
      const response = await requestChatApi({
        baseUrl: resolvedBaseUrl,
        endpoint: ChatApiEndpoint.AUTHENTICATE,
        params: {},
        context: remoteContext,
        body: { email: normalizedEmail, code },
        credentials: 'include',
      });
      let payload: any = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok || payload?.authenticated !== true) {
        const message =
          payload && typeof payload.message === 'string'
            ? payload.message
            : 'Invalid or expired verification code.';
        setError(message);
        return;
      }

      if (payload?.sessionId && typeof payload.sessionId === 'string') {
        setPublicChatAuthSessionId(payload.sessionId);
      }
      clearPublicChatApiKey();
      clearActiveWorkspaceAccess();
      setVerificationCode('');
      onSuccess();
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Unable to verify code.');
    } finally {
      setValidating(false);
    }
  }, [
    clearActiveWorkspaceAccess,
    email,
    onSuccess,
    remoteContext,
    remoteChatApiBasePath,
    verificationCode,
  ]);

  useEffect(() => {
    if (isOpen) {
      trackEvent('remote_chat_api_key_login_prompt_shown');
    }
  }, [isOpen, trackEvent]);

  useEffect(() => {
    if (!isOpen) {
      hasAttemptedStoredKeyRef.current = false;
      setCodeSent(false);
      setVerificationCode('');
      setEmail('');
      setError(null);
      return;
    }

    if (authMode !== 'api_key') {
      return;
    }

    if (hasAttemptedStoredKeyRef.current) {
      return;
    }

    try {
      if (typeof window === 'undefined') {
        return;
      }
      if (apiKeyFromQuery) {
        trackEvent('remote_chat_api_key_login_auto_attempt', { source: 'query_param' });
        setApiKey(apiKeyFromQuery);
        setError(null);
        void submitApiKey(apiKeyFromQuery, true);
        hasAttemptedStoredKeyRef.current = true;
        return;
      }
      const storedKey = getPublicChatApiKey();
      if (storedKey && storedKey.trim()) {
        trackEvent('remote_chat_api_key_login_auto_attempt');
        setApiKey(storedKey);
        setError(null);
        void submitApiKey(storedKey, true);
        hasAttemptedStoredKeyRef.current = true;
      } else {
        setApiKey('');
        clearPublicChatApiKey();
        setPublicChatAuthSessionId(null);
      }
    } catch (storageError) {
      console.warn('⚠️ Failed to access stored API key:', storageError);
    }
  }, [apiKeyFromQuery, authMode, isOpen, submitApiKey, trackEvent]);

  useEffect(() => {
    if (!isOpen || !canManageReferenceApiKeys || authMode !== 'api_key') {
      return;
    }
    void loadReferenceApiKeys();
  }, [authMode, canManageReferenceApiKeys, isOpen, loadReferenceApiKeys]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (authMode === 'email') {
      void verifyEmailCode();
      return;
    }

    void submitApiKey(apiKey, false);
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {}}
      title={authMode === 'email' ? 'Email Verification' : t('dialogs.apiKeyLogin.title')}
      showCloseButton={false}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-blue-100/80 leading-relaxed">{emailPromptText}</p>

        {error && (
          <div className="bg-red-900/30 border border-red-700/50 rounded-lg p-3">
            <div className="flex items-center gap-2 text-red-300">
              <AlertTriangle size={16} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          </div>
        )}

        {authMode === 'email' ? (
          <div className="space-y-3">
            <div className="space-y-2">
              <label className="block text-sm font-medium text-blue-200">Email</label>
              <input
                type="email"
                placeholder={emailPlaceholder}
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="w-full px-3 py-2 bg-slate-800/50 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 text-sm"
                autoFocus
                disabled={validating || requestingCode}
              />
            </div>
            <button
              type="button"
              onClick={() => void requestEmailCode(email)}
              disabled={!email.trim() || validating || requestingCode}
              className="inline-flex items-center gap-2 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {requestingCode ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>
                {requestingCode ? 'Sending code...' : codeSent ? 'Resend Code' : 'Send Code'}
              </span>
            </button>
            <div className="space-y-2">
              <label className="block text-sm font-medium text-blue-200">Verification Code</label>
              <input
                type="text"
                inputMode="numeric"
                placeholder="123456"
                value={verificationCode}
                onChange={e => setVerificationCode(e.target.value)}
                className="w-full px-3 py-2 bg-slate-800/50 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 text-sm tracking-[0.2em]"
                disabled={validating}
              />
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <label className="block text-sm font-medium text-blue-200">
              {t('dialogs.apiKeyLogin.label')}
            </label>
            <input
              type="password"
              placeholder={t('dialogs.apiKeyLogin.placeholder')}
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              className="w-full px-3 py-2 bg-slate-800/50 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 font-mono text-sm"
              autoFocus
              disabled={validating}
            />
          </div>
        )}

        {authMode === 'api_key' && canManageReferenceApiKeys ? (
          <div className="rounded-lg border border-blue-500/20 bg-slate-900/40 p-3 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-blue-200/80">
              Generate API Key
            </div>
            <ApiKeyGenerator
              variant="compact"
              onGenerateApiKey={generateReferenceApiKey}
              onKeyGenerated={generated => {
                setApiKey(generated.key);
                setReferenceKeysError(null);
              }}
            />

            <div className="rounded-md border border-slate-700/70 bg-slate-950/70 p-2.5">
              <div className="text-[11px] uppercase tracking-wide text-slate-400">
                Active API Keys
              </div>
              {referenceKeysLoading ? (
                <div className="mt-2 inline-flex items-center gap-1.5 text-xs text-slate-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Loading...
                </div>
              ) : referenceKeysError ? (
                <div className="mt-2 text-xs text-rose-300">{referenceKeysError}</div>
              ) : activeReferenceKeys.length === 0 ? (
                <div className="mt-2 text-xs text-slate-500">No API keys yet.</div>
              ) : (
                <div className="mt-2 space-y-2">
                  {activeReferenceKeys.map(key => (
                    <div
                      key={key.id}
                      className="rounded border border-slate-700 bg-slate-900/70 px-2 py-2 text-xs"
                    >
                      <div className="font-medium text-slate-100">{key.name}</div>
                      <div className="mt-1 font-mono text-[11px] text-slate-300">
                        {key.keyPreview}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        Created {new Date(key.createdAt).toLocaleString()}
                        {key.lastUsed
                          ? ` • Last used ${new Date(key.lastUsed).toLocaleString()}`
                          : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}

        <div className="flex justify-end pt-4 border-t border-blue-400/20">
          <button
            type="submit"
            disabled={
              authMode === 'email'
                ? !email.trim() || !verificationCode.trim() || validating
                : !apiKey.trim() || validating
            }
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          >
            <Key className="h-4 w-4" />
            <span>
              {validating
                ? authMode === 'email'
                  ? 'Verifying...'
                  : t('dialogs.apiKeyLogin.validating')
                : authMode === 'email'
                  ? 'Verify & Access'
                  : t('dialogs.apiKeyLogin.accessChat')}
            </span>
          </button>
        </div>
      </form>
    </Dialog>
  );
});
