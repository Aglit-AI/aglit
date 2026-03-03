import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ChatApiEndpoint, requestChatApi } from '@aglit-ai/types';
import { AlertTriangle, Key } from 'lucide-react';

import analyticsService from '../analytics';
import {
  clearPublicChatApiKey,
  getPublicChatApiKey,
  getRemoteUserAuthHeaders,
  setPublicChatApiKey,
  setPublicChatAuthSessionId,
} from '../config/api';
import { useAglitAccessStore } from '../stores/aglitAccessStore';
import { storeApiKey } from '../utils/symmetricCrypto';
import { Dialog } from './Dialog';

interface ApiKeyLoginDialogProps {
  isOpen: boolean;
  onSuccess: () => void;
}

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

export const ApiKeyLoginDialog = memo(function ApiKeyLoginDialog({
  isOpen,
  onSuccess,
}: ApiKeyLoginDialogProps) {
  const { t } = useTypedTranslation();
  const setActiveAglitAccess = useAglitAccessStore(state => state.setActiveAccess);
  const clearActiveAglitAccess = useAglitAccessStore(state => state.clearActiveAccess);
  const [apiKey, setApiKey] = useState('');
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const remoteChatApiBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/remote-access/public/api';
    }
    const injected = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return '/remote-access/public/api';
  }, []);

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
          query:
            typeof window !== 'undefined'
              ? {
                  aglitReferenceId:
                    new URLSearchParams(window.location.search).get('aglitReferenceId') ||
                    undefined,
                }
              : undefined,
          headers: {
            ...getRemoteUserAuthHeaders(),
          },
          body: { apiKey: trimmedKey, cryptoEnabled: true },
          credentials: 'include',
        });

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
          const aglitAccess = responseBody?.aglitAccess as AglitAccessPayload | null | undefined;
          if (aglitAccess?.referenceId && aglitAccess?.slug) {
            setActiveAglitAccess({
              referenceId: aglitAccess.referenceId,
              slug: aglitAccess.slug,
              displayName: aglitAccess.displayName,
              companyId: aglitAccess.companyId,
              organizationId: aglitAccess.organizationId,
              teamId: aglitAccess.teamId,
              companyName: aglitAccess.companyName,
              organizationName: aglitAccess.organizationName,
              teamName: aglitAccess.teamName,
              companyLogoUrl: aglitAccess.companyLogoUrl,
              apiKeyId: aglitAccess.apiKeyId,
              apiKeyName: aglitAccess.apiKeyName,
            });
          } else {
            clearActiveAglitAccess();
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
          clearActiveAglitAccess();
        } else if (response.status === 400) {
          trackEvent('remote_chat_api_key_login_failed', { reason: 'invalid_format' });
          setError(messageFromServer ?? t('dialogs.apiKeyLogin.invalidFormat'));
          clearPublicChatApiKey();
          clearActiveAglitAccess();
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
    [onSuccess, remoteChatApiBasePath, t, trackEvent, setActiveAglitAccess, clearActiveAglitAccess]
  );

  useEffect(() => {
    if (isOpen) {
      trackEvent('remote_chat_api_key_login_prompt_shown');
    }
  }, [isOpen, trackEvent]);

  useEffect(() => {
    if (!isOpen) {
      hasAttemptedStoredKeyRef.current = false;
      return;
    }

    if (hasAttemptedStoredKeyRef.current) {
      return;
    }

    try {
      if (typeof window === 'undefined') {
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
  }, [isOpen, submitApiKey, trackEvent]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    void submitApiKey(apiKey, false);
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {}}
      title={t('dialogs.apiKeyLogin.title')}
      showCloseButton={false}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-blue-100/80 leading-relaxed">
          {t('dialogs.apiKeyLogin.description')}
        </p>

        {error && (
          <div className="bg-red-900/30 border border-red-700/50 rounded-lg p-3">
            <div className="flex items-center gap-2 text-red-300">
              <AlertTriangle size={16} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          </div>
        )}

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

        <div className="flex justify-end pt-4 border-t border-blue-400/20">
          <button
            type="submit"
            disabled={!apiKey.trim() || validating}
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          >
            <Key className="h-4 w-4" />
            <span>
              {validating
                ? t('dialogs.apiKeyLogin.validating')
                : t('dialogs.apiKeyLogin.accessChat')}
            </span>
          </button>
        </div>
      </form>
    </Dialog>
  );
});
