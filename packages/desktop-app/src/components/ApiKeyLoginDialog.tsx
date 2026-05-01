import { useTypedTranslation } from '@/i18n';

import {
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  RuntimeApiEndpoint,
  buildWorkspaceReferenceIconPath,
  requestRuntimeApi,
} from '@aglit-ai/types';
import { AlertTriangle, Key, Loader2 } from 'lucide-react';

import analyticsService from '../analytics';
import {
  clearPublicRuntimeApiKey,
  clearRemoteUserEmail,
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  getRemoteDeviceId,
  getRemoteUserAuthHeaders,
  getRemoteWorkspaceIdFromLocation,
  getResolvedRemoteAccessScope,
  getScopedPackageResourceUrl,
  isRemoteWorkspacePagePath,
  resolveRemoteRuntimeApiBaseUrl,
  setDesktopDirectUrl,
  setPublicChatAuthSessionId,
  setPublicRuntimeApiKey,
  setRemoteUserEmail,
} from '../config/api';
import { ApiKeyGenerator } from '../pages/agent/components/shared/ApiKeyGenerator';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { storeApiKey } from '../utils/symmetricCrypto';
import { Dialog } from './Dialog';
import type { AglitWebsiteBranding } from './aglit/aglitWorkspaceModel';
import { OneTimeCodeField } from './shared/OneTimeCodeField';
import { SecureImage } from './shared/SecureMedia';

interface ApiKeyLoginDialogProps {
  isOpen: boolean;
  onSuccess: (payload?: AuthSuccessPayload) => void;
  authMode?: 'api_key' | 'email';
  contextPanel?: ReactNode;
}

const resolveRemoteRuntimeBaseUrl = (remoteRuntimeApiBasePath: string): string => {
  return resolveRemoteRuntimeApiBaseUrl(remoteRuntimeApiBasePath);
};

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
  documentIconUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  apiKeyId?: string;
  apiKeyName?: string;
  bootstrapResources?: unknown;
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

export interface AuthSuccessPayload {
  authenticated?: boolean;
  authMode?: 'api_key' | 'email';
  authenticatedEmail?: string;
  sessionId?: string;
  deviceId?: string;
  deviceName?: string;
  availableDevices?: Array<{
    deviceId: string;
    deviceName?: string;
  }>;
  aglitAccess?: WorkspaceAccessPayload | null;
}

export const ApiKeyLoginDialog = memo(function ApiKeyLoginDialog({
  isOpen,
  onSuccess,
  authMode = 'api_key',
  contextPanel = null,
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
  const verificationCodeInputId = useId();
  const syncRemoteSessionUrl = useCallback((nextSessionId: string | null | undefined) => {
    if (typeof window === 'undefined') {
      return;
    }
    if (window.location.pathname.startsWith('/remote-access/')) {
      try {
        const url = new URL(window.location.href);
        let mutated = false;
        for (const key of ['publicChatSessionId', 'public_chat_session_id', 'sessionOwnerToken']) {
          if (url.searchParams.has(key)) {
            url.searchParams.delete(key);
            mutated = true;
          }
        }
        if (mutated) {
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
          window.dispatchEvent(new CustomEvent('aglit:remote-url-changed'));
        }
      } catch {
        // Best effort only.
      }
      return;
    }
    const normalizedSessionId =
      typeof nextSessionId === 'string' && nextSessionId.trim().length > 0
        ? nextSessionId.trim()
        : null;
    if (!normalizedSessionId) {
      return;
    }
    try {
      const url = new URL(window.location.href);
      let mutated = false;
      if ((url.searchParams.get('publicChatSessionId')?.trim() || null) !== normalizedSessionId) {
        url.searchParams.set('publicChatSessionId', normalizedSessionId);
        mutated = true;
      }
      if (url.searchParams.has('public_chat_session_id')) {
        url.searchParams.delete('public_chat_session_id');
        mutated = true;
      }
      if (url.searchParams.has('sessionOwnerToken')) {
        url.searchParams.delete('sessionOwnerToken');
        mutated = true;
      }
      if (!mutated) {
        return;
      }
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      window.dispatchEvent(new CustomEvent('aglit:remote-url-changed'));
    } catch (error) {
      console.warn('⚠️ Failed to sync authenticated public chat session URL:', error);
    }
  }, []);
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
    return (
      getResolvedRemoteAccessScope() === 'workspace' ||
      pathname.startsWith('/remote-access/workspaces') ||
      isRemoteWorkspacePagePath(pathname)
    );
  }, []);

  const remoteRuntimeApiBasePath = useMemo(() => {
    if (typeof window === 'undefined') {
      return isWorkspaceSurface ? '/remote-access/workspaces/api' : '/remote-access/public/api';
    }
    const injected = (window as any).__REMOTE_RUNTIME_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return injected.replace(/\/$/, '');
    }
    return isWorkspaceSurface ? '/remote-access/workspaces/api' : '/remote-access/public/api';
  }, [isWorkspaceSurface]);

  const isApiKeyRemoteMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return (
      (window as any).__CHAT_MODE__ === 'public' ||
      (window as any).__CHAT_MODE__ === 'workspace' ||
      isRemoteWorkspacePagePath(window.location.pathname || '')
    );
  }, []);

  const routeScope = useMemo<'workspace' | 'public'>(() => {
    if (typeof window === 'undefined') {
      return 'public';
    }
    const pathname = window.location.pathname || '';
    if (
      getResolvedRemoteAccessScope() === 'workspace' ||
      pathname.startsWith('/remote-access/workspaces') ||
      isRemoteWorkspacePagePath(pathname)
    ) {
      return 'workspace';
    }
    return 'public';
  }, []);

  const remoteContext = useMemo<'workspace' | 'public' | 'user'>(() => {
    if (!isApiKeyRemoteMode) {
      return 'user';
    }
    return routeScope;
  }, [isApiKeyRemoteMode, routeScope]);

  const workspaceId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return getRemoteWorkspaceIdFromLocation();
  }, []);
  const deviceId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return getRemoteDeviceId();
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
  const isWorkspaceScopedLink = useMemo(() => Boolean(workspaceId), [workspaceId]);
  const companyScopedEmailDomainHint = useMemo(() => {
    const allowedPatterns = Array.isArray(workspaceAccessHint?.remoteAccessAllowedEmailPatterns)
      ? workspaceAccessHint.remoteAccessAllowedEmailPatterns
      : [];
    const explicitDomainPattern = allowedPatterns
      .map(pattern => (typeof pattern === 'string' ? pattern.trim().toLowerCase() : ''))
      .find(pattern => /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(pattern));
    if (explicitDomainPattern) {
      return explicitDomainPattern.slice(2);
    }
    return null;
  }, [workspaceAccessHint]);
  const companyScopedEmailLabel = useMemo(() => {
    const companyName =
      typeof workspaceAccessHint?.companyName === 'string'
        ? workspaceAccessHint.companyName.trim()
        : typeof workspaceAccessHint?.displayName === 'string'
          ? workspaceAccessHint.displayName.trim()
          : '';
    if (!companyScopedEmailDomainHint) {
      return companyName || null;
    }
    if (companyName) {
      return `${companyName} (@${companyScopedEmailDomainHint})`;
    }
    return `@${companyScopedEmailDomainHint}`;
  }, [companyScopedEmailDomainHint, workspaceAccessHint]);
  const emailPromptText = useMemo(() => {
    if (authMode !== 'email') {
      return t('dialogs.apiKeyLogin.description');
    }
    if (isWorkspaceScopedLink && companyScopedEmailDomainHint) {
      if (companyScopedEmailLabel) {
        return `Use your ${companyScopedEmailLabel} email to access this workspace. We will send a one-time verification code.`;
      }
      return `Use your @${companyScopedEmailDomainHint} email to access this workspace. We will send a one-time verification code.`;
    }
    return isWorkspaceScopedLink
      ? 'Use your workplace email to access this workspace. We will send a one-time verification code.'
      : 'Use your email to continue. We will send a one-time verification code.';
  }, [authMode, companyScopedEmailDomainHint, companyScopedEmailLabel, isWorkspaceScopedLink, t]);
  const emailPlaceholder = useMemo(() => {
    if (companyScopedEmailDomainHint) {
      return `name@${companyScopedEmailDomainHint}`;
    }
    return isWorkspaceScopedLink ? 'allen@aglit.ai' : 'name@example.com';
  }, [companyScopedEmailDomainHint, isWorkspaceScopedLink]);
  const validateCompanyScopedEmail = useCallback(
    (rawEmail: string): string | null => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!companyScopedEmailDomainHint) {
        return null;
      }
      const requiredSuffix = `@${companyScopedEmailDomainHint}`;
      if (normalizedEmail.endsWith(requiredSuffix)) {
        return null;
      }
      return `Use your @${companyScopedEmailDomainHint} email to access this workspace.`;
    },
    [companyScopedEmailDomainHint]
  );
  const companyLogoSrc = useMemo(() => {
    const raw = workspaceAccessHint?.companyLogoUrl;
    const normalizedWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return null;
    }
    const trimmedRaw = raw.trim();
    if (
      normalizedWorkspaceId &&
      !/^https?:\/\//i.test(trimmedRaw) &&
      !trimmedRaw.startsWith('/') &&
      !trimmedRaw.startsWith('./') &&
      !trimmedRaw.startsWith('../')
    ) {
      return getScopedPackageResourceUrl(
        buildWorkspaceReferenceIconPath(normalizedWorkspaceId),
        normalizedWorkspaceId
      );
    }
    if (
      /^https?:\/\//i.test(trimmedRaw) ||
      trimmedRaw.startsWith('/') ||
      trimmedRaw.startsWith('./') ||
      trimmedRaw.startsWith('../')
    ) {
      return trimmedRaw;
    }
    if (normalizedWorkspaceId) {
      return getScopedPackageResourceUrl(
        buildWorkspaceReferenceIconPath(normalizedWorkspaceId),
        normalizedWorkspaceId
      );
    }
    return trimmedRaw;
  }, [workspaceAccessHint, workspaceId]);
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

        const resolvedBaseUrl = resolveRemoteRuntimeBaseUrl(remoteRuntimeApiBasePath);
        const response = await requestRuntimeApi({
          baseUrl: resolvedBaseUrl,
          endpoint: RuntimeApiEndpoint.AUTHENTICATE,
          params: {},
          context: remoteContext,
          query:
            typeof window !== 'undefined'
              ? {
                  workspaceId: getRemoteWorkspaceIdFromLocation() || undefined,
                  deviceId: getRemoteDeviceId() || undefined,
                }
              : undefined,
          headers:
            routeScope === 'workspace'
              ? { ...getRemoteUserAuthHeaders() }
              : isApiKeyRemoteMode
                ? {}
                : { ...getRemoteUserAuthHeaders() },
          body: { apiKey: trimmedKey, cryptoEnabled: false },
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
            syncRemoteSessionUrl(responseBody.sessionId);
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
              documentIconUrl: aglitAccess.documentIconUrl,
              remoteAccessAllowedEmailPatterns: aglitAccess.remoteAccessAllowedEmailPatterns,
              websiteBranding: aglitAccess.websiteBranding,
              primaryAssistantAgentId: aglitAccess.primaryAssistantAgentId,
              primaryAssistantName: aglitAccess.primaryAssistantName,
              primaryAssistantShortDescription: aglitAccess.primaryAssistantShortDescription,
              primaryAssistantExamplePhrases: aglitAccess.primaryAssistantExamplePhrases,
              apiKeyId: aglitAccess.apiKeyId,
              apiKeyName: aglitAccess.apiKeyName,
              bootstrapResources: aglitAccess.bootstrapResources,
            });
          } else {
            clearActiveWorkspaceAccess();
          }
          setPublicRuntimeApiKey(trimmedKey);
          setApiKey('');
          trackEvent('remote_chat_api_key_login_success', { is_auto: isAuto ? 1 : 0 });
          onSuccess({
            authenticated: responseBody?.authenticated === true,
            authMode: responseBody?.authMode === 'email' ? 'email' : 'api_key',
            authenticatedEmail:
              typeof responseBody?.authenticatedEmail === 'string'
                ? responseBody.authenticatedEmail
                : undefined,
            sessionId:
              typeof responseBody?.sessionId === 'string' ? responseBody.sessionId : undefined,
            deviceId:
              typeof responseBody?.deviceId === 'string' ? responseBody.deviceId : undefined,
            deviceName:
              typeof responseBody?.deviceName === 'string' ? responseBody.deviceName : undefined,
            availableDevices: Array.isArray(responseBody?.availableDevices)
              ? responseBody.availableDevices
              : undefined,
            aglitAccess,
          });
          return;
        }

        const messageFromServer =
          responseBody && typeof responseBody.message === 'string' ? responseBody.message : null;

        if (response.status === 401) {
          trackEvent('remote_chat_api_key_login_failed', { reason: 'invalid_key' });
          setError(messageFromServer ?? t('dialogs.apiKeyLogin.invalidKey'));
          clearPublicRuntimeApiKey();
          clearRemoteUserEmail();
          clearActiveWorkspaceAccess();
        } else if (response.status === 400) {
          trackEvent('remote_chat_api_key_login_failed', { reason: 'invalid_format' });
          setError(messageFromServer ?? t('dialogs.apiKeyLogin.invalidFormat'));
          clearPublicRuntimeApiKey();
          clearRemoteUserEmail();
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
      remoteRuntimeApiBasePath,
      t,
      trackEvent,
      setActiveWorkspaceAccess,
      clearActiveWorkspaceAccess,
      isApiKeyRemoteMode,
      remoteContext,
      routeScope,
      syncRemoteSessionUrl,
    ]
  );

  const requestEmailCode = useCallback(
    async (rawEmail: string) => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        setError('Email is required.');
        return;
      }
      const companyScopedError = validateCompanyScopedEmail(normalizedEmail);
      if (companyScopedError) {
        setError(companyScopedError);
        return;
      }
      setRequestingCode(true);
      setError(null);
      try {
        const resolvedBaseUrl = resolveRemoteRuntimeBaseUrl(remoteRuntimeApiBasePath);
        const response = await requestRuntimeApi({
          baseUrl: resolvedBaseUrl,
          endpoint: RuntimeApiEndpoint.AUTHENTICATE,
          params: {},
          query:
            workspaceId || deviceId
              ? { workspaceId: workspaceId || undefined, deviceId: deviceId || undefined }
              : undefined,
          context: remoteContext,
          body: {
            email: normalizedEmail,
            requestCode: true,
            ...(workspaceId ? { workspaceId } : {}),
            ...(deviceId ? { deviceId } : {}),
          },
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
    [deviceId, remoteContext, remoteRuntimeApiBasePath, validateCompanyScopedEmail, workspaceId]
  );

  const verifyEmailCode = useCallback(async () => {
    const normalizedEmail = email.trim().toLowerCase();
    const code = verificationCode.trim();
    if (!normalizedEmail || !code) {
      setError('Email and code are required.');
      return;
    }
    const companyScopedError = validateCompanyScopedEmail(normalizedEmail);
    if (companyScopedError) {
      setError(companyScopedError);
      return;
    }

    setValidating(true);
    setError(null);
    try {
      const resolvedBaseUrl = resolveRemoteRuntimeBaseUrl(remoteRuntimeApiBasePath);
      const response = await requestRuntimeApi({
        baseUrl: resolvedBaseUrl,
        endpoint: RuntimeApiEndpoint.AUTHENTICATE,
        params: {},
        query:
          workspaceId || deviceId
            ? { workspaceId: workspaceId || undefined, deviceId: deviceId || undefined }
            : undefined,
        context: remoteContext,
        body: {
          email: normalizedEmail,
          code,
          ...(workspaceId ? { workspaceId } : {}),
          ...(deviceId ? { deviceId } : {}),
        },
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

      const resolvedAuthSessionId =
        typeof payload?.sessionId === 'string' && payload.sessionId.trim().length > 0
          ? payload.sessionId.trim()
          : getPublicChatAuthSessionId();
      if (
        resolvedAuthSessionId &&
        typeof resolvedAuthSessionId === 'string' &&
        !resolvedAuthSessionId.startsWith('workspace:')
      ) {
        setPublicChatAuthSessionId(resolvedAuthSessionId);
        syncRemoteSessionUrl(resolvedAuthSessionId);
      }
      clearPublicRuntimeApiKey();
      setRemoteUserEmail(normalizedEmail);
      const aglitAccess = payload?.aglitAccess as WorkspaceAccessPayload | null | undefined;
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
          documentIconUrl: aglitAccess.documentIconUrl,
          remoteAccessAllowedEmailPatterns: aglitAccess.remoteAccessAllowedEmailPatterns,
          websiteBranding: aglitAccess.websiteBranding,
          primaryAssistantAgentId: aglitAccess.primaryAssistantAgentId,
          primaryAssistantName: aglitAccess.primaryAssistantName,
          primaryAssistantShortDescription: aglitAccess.primaryAssistantShortDescription,
          primaryAssistantExamplePhrases: aglitAccess.primaryAssistantExamplePhrases,
          apiKeyId: aglitAccess.apiKeyId,
          apiKeyName: aglitAccess.apiKeyName,
          bootstrapResources: aglitAccess.bootstrapResources,
        });
      } else {
        clearActiveWorkspaceAccess();
      }
      setVerificationCode('');
      onSuccess({
        authenticated: payload?.authenticated === true,
        authMode: payload?.authMode === 'email' ? 'email' : 'api_key',
        authenticatedEmail:
          typeof payload?.authenticatedEmail === 'string' ? payload.authenticatedEmail : undefined,
        sessionId: typeof payload?.sessionId === 'string' ? payload.sessionId : undefined,
        deviceId: typeof payload?.deviceId === 'string' ? payload.deviceId : undefined,
        deviceName: typeof payload?.deviceName === 'string' ? payload.deviceName : undefined,
        availableDevices: Array.isArray(payload?.availableDevices)
          ? payload.availableDevices
          : undefined,
        aglitAccess,
      });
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
    remoteRuntimeApiBasePath,
    syncRemoteSessionUrl,
    validateCompanyScopedEmail,
    verificationCode,
    deviceId,
    workspaceId,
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
      const storedKey = getPublicRuntimeApiKey();
      if (storedKey && storedKey.trim()) {
        trackEvent('remote_chat_api_key_login_auto_attempt');
        setApiKey(storedKey);
        setError(null);
        void submitApiKey(storedKey, true);
        hasAttemptedStoredKeyRef.current = true;
      } else {
        setApiKey('');
        clearPublicRuntimeApiKey();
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
      if (!codeSent) {
        void requestEmailCode(email);
        return;
      }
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
      showHeaderIcon={authMode !== 'email'}
      headerContent={
        authMode === 'email' ? (
          <div className="flex flex-shrink-0 items-center justify-between border-b border-slate-800/80 px-4 py-4 sm:px-6 sm:py-5">
            <div className="flex items-center gap-3">
              {companyLogoSrc ? (
                <span className="inline-flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-xl border border-slate-700/70 bg-slate-900/85">
                  <SecureImage
                    src={companyLogoSrc}
                    alt={
                      workspaceAccessHint?.companyName ||
                      workspaceAccessHint?.displayName ||
                      'Company logo'
                    }
                    className="h-7 w-7 object-contain"
                  />
                </span>
              ) : null}
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-semibold leading-tight text-slate-50 sm:text-lg">
                  Email Verification
                </h2>
              </div>
            </div>
          </div>
        ) : undefined
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {contextPanel ? <div className="space-y-3">{contextPanel}</div> : null}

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
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="email"
                  placeholder={emailPlaceholder}
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  className="min-w-0 flex-1 px-3 py-2 bg-slate-800/50 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 text-sm"
                  autoFocus
                  disabled={validating || requestingCode}
                />
                <button
                  type="button"
                  onClick={() => void requestEmailCode(email)}
                  disabled={!email.trim() || validating || requestingCode}
                  className="inline-flex h-10 items-center justify-center rounded-lg border border-blue-500/40 bg-blue-500/15 px-4 text-sm font-semibold text-white transition hover:bg-blue-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {requestingCode ? 'Sending...' : codeSent ? 'Resend Code' : 'Send Code'}
                </button>
              </div>
            </div>
            {codeSent ? (
              <OneTimeCodeField
                inputId={verificationCodeInputId}
                label="Verification Code"
                value={verificationCode}
                onChange={setVerificationCode}
                resendLabel="Resend Code"
                resendPendingLabel="Sending code..."
                onResend={() => void requestEmailCode(email)}
                resendDisabled={!email.trim() || validating || requestingCode}
                resending={requestingCode}
                disabled={validating}
                placeholder="123456"
                maxLength={6}
                labelClassName="text-blue-200"
                resendClassName="text-slate-200 hover:text-white"
                inputClassName="border-slate-600/60 bg-slate-800/50 text-slate-100 focus:border-blue-500/50 focus:ring-blue-500/50"
              />
            ) : null}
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

        {authMode !== 'email' || codeSent ? (
          <div className="flex justify-end pt-4 border-t border-blue-400/20">
            <button
              type="submit"
              disabled={
                authMode === 'email'
                  ? !email.trim() || validating || !verificationCode.trim()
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
        ) : null}
      </form>
    </Dialog>
  );
});
