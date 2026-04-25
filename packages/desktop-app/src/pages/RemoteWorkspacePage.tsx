import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { REMOTE_ACCESS_PREFIXES, RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';
import { Loader2, Smartphone } from 'lucide-react';

import App from '../App';
import analyticsService from '../analytics';
import { ApiKeyLoginDialog, type AuthSuccessPayload } from '../components/ApiKeyLoginDialog';
import type { AglitWebsiteBranding } from '../components/aglit/aglitWorkspaceModel';
import { RemoteDesktopDownloadActions } from '../components/remote/RemoteDesktopDownloadActions';
import {
  clearPublicRuntimeApiKey,
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  getPublicRuntimeApiKey,
  getRemoteDeviceId,
  getRemoteUserAuthHeaders,
  getRemoteWorkspaceIdFromLocation,
  isRemoteWorkspacePagePath,
  normalizeLegacyWorkspaceApiPath,
  setDesktopDirectUrl,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  setPublicRuntimeApiKey,
  shouldIgnoreLocationPublicChatSessionId,
} from '../config/api';
import type { View } from '../stores/pageStore';
import { useSelectedWorkspaceStore } from '../stores/selectedWorkspaceStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { logoutRemoteAuthSession } from '../utils/remoteAuthSession';
import {
  buildRemoteAuthenticatedAccountState,
  fetchRemoteAuthenticatedAccountEmail,
} from '../utils/remoteAuthenticatedAccount';
import { buildRemoteWorkspaceAuthQuery } from '../utils/remoteWorkspaceAuthParams';
import {
  buildRemoteWorkspaceLoginUrl,
  shouldRedirectRemoteWorkspaceAuthToApp,
} from '../utils/remoteWorkspaceAuthRedirect';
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

interface RemoteWorkspaceDeviceRecord {
  deviceId: string;
  deviceName: string;
  enabled: boolean;
  shared?: boolean;
}

type QueryRemoteUserAuth = {
  accessToken: string;
  tokenType: 'oauth';
};

const isLocalDevRemoteAuthHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');
};

const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';
const REMOTE_WORKSPACE_DEFAULT_TITLE = 'Aglit AI';
const REMOTE_WORKSPACE_DEFAULT_ICON_PATH = '/favicon.png';

const resolveWorkspaceRuntimeBaseUrl = (remoteRuntimeApiBasePath: string): string => {
  if (typeof window === 'undefined') {
    return remoteRuntimeApiBasePath;
  }
  if (/^https?:\/\//i.test(remoteRuntimeApiBasePath)) {
    return remoteRuntimeApiBasePath;
  }
  return `${window.location.origin}${remoteRuntimeApiBasePath}`;
};

const firstMeaningfulLabel = (...values: Array<string | null | undefined>): string | null => {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const upsertDocumentLinkHref = (rel: string, href: string): void => {
  if (typeof document === 'undefined') {
    return;
  }
  let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', rel);
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
};

const applyRemoteWorkspaceDocumentBranding = (
  access: Partial<WorkspaceAccessPayload> | null | undefined
): void => {
  if (typeof document === 'undefined') {
    return;
  }

  const label = firstMeaningfulLabel(
    access?.displayName,
    access?.companyName,
    access?.organizationName,
    access?.teamName,
    access?.slug
  );
  document.title = label ? `${label} Workspace` : REMOTE_WORKSPACE_DEFAULT_TITLE;

  const iconHref =
    firstMeaningfulLabel(access?.documentIconUrl, access?.companyLogoUrl) ||
    REMOTE_WORKSPACE_DEFAULT_ICON_PATH;
  upsertDocumentLinkHref('icon', iconHref);
  upsertDocumentLinkHref('shortcut icon', iconHref);
  upsertDocumentLinkHref('apple-touch-icon', iconHref);
};

const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
    return true;
  }
  if ((window as any).__AGLIT_MOBILE_CLIENT__ === true) {
    return true;
  }
  if (typeof (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ === 'function') {
    return true;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('client') === 'mobile';
  } catch {
    return false;
  }
};

const detectMobileBrowser = (): boolean => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || detectMobileEmbed()) {
    return false;
  }

  const userAgent = (navigator.userAgent || '').toLowerCase();
  const isMobileUserAgent = /(android|iphone|ipad|ipod|mobile|iemobile|blackberry|opera mini)/.test(
    userAgent
  );
  const hasCoarsePointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;

  return isMobileUserAgent || (hasCoarsePointer && window.innerWidth <= 1024);
};

const isVanityWorkspaceHostname = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return hostname.endsWith('.aglit.ai') && hostname !== 'app.aglit.ai';
};

interface MobileAppDownloadHintProps {
  bestExperienceLabel: string;
  downloadAppLabel: string;
  downloadAndroidAppLabel: string;
  orLabel: string;
  onDownloadClick: (platform: 'ios' | 'android') => void;
}

function MobileAppDownloadHint({
  bestExperienceLabel,
  downloadAppLabel,
  downloadAndroidAppLabel,
  orLabel,
  onDownloadClick,
}: MobileAppDownloadHintProps) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-30 flex justify-center px-3 pb-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)]">
      <div className="pointer-events-auto w-full max-w-xl rounded-2xl border border-sky-400/20 bg-slate-900/92 p-4 shadow-2xl shadow-slate-950/40 backdrop-blur">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-sky-400/25 bg-sky-500/10 text-sky-300">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-slate-50">
              Download the mobile app for the best mobile experience.
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-300">
              <a
                href={IOS_APP_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-sky-300 underline underline-offset-2"
                onClick={() => onDownloadClick('ios')}
              >
                {downloadAppLabel}
              </a>
              <span className="mx-1.5">{orLabel}</span>
              <a
                href={ANDROID_PLAY_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-sky-300 underline underline-offset-2"
                onClick={() => onDownloadClick('android')}
              >
                {downloadAndroidAppLabel}
              </a>{' '}
              {bestExperienceLabel}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const getWorkspaceReferenceIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return getRemoteWorkspaceIdFromLocation();
};

const buildRemoteWorkspaceDeviceUrl = (targetDeviceId: string): string => {
  if (typeof window === 'undefined') {
    return '';
  }
  const url = new URL(window.location.href);
  url.searchParams.set('deviceId', targetDeviceId);
  url.searchParams.delete('sessionId');
  url.searchParams.delete('publicChatSessionId');
  url.searchParams.delete('public_chat_session_id');
  url.searchParams.delete('sessionOwnerToken');
  url.searchParams.delete('auditToken');
  return url.toString();
};

const getInitialRemoteViewFromUrl = (): View => {
  if (typeof window === 'undefined') {
    return 'new-chat';
  }
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('sessionId')?.trim();
  if (sessionId) {
    return 'chat';
  }
  const normalized = params.get('surface')?.trim().toLowerCase();
  if (normalized === 'home') {
    return 'home';
  }
  if (normalized === 'new-chat') {
    return 'new-chat';
  }
  return 'new-chat';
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

const getLoginTokenFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('loginToken');
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getPublicApiKeyFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const canonicalApiKey = params.get('apiKey')?.trim();
    if (canonicalApiKey) {
      return canonicalApiKey;
    }
    const legacyApiKey = params.get('api_key')?.trim();
    return legacyApiKey || null;
  } catch {
    return null;
  }
};

const getPublicChatSessionIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    if (shouldIgnoreLocationPublicChatSessionId()) {
      return null;
    }
    const params = new URLSearchParams(window.location.search);
    const value =
      params.get('publicChatSessionId')?.trim() || params.get('public_chat_session_id')?.trim();
    return value || null;
  } catch {
    return null;
  }
};

const getSessionOwnerTokenFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const value = new URLSearchParams(window.location.search).get('sessionOwnerToken')?.trim();
    return value || null;
  } catch {
    return null;
  }
};

const getQueryRemoteUserAuthFromUrl = (): QueryRemoteUserAuth | null => {
  if (typeof window === 'undefined' || !isLocalDevRemoteAuthHost()) {
    return null;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const accessToken = params.get('accessToken')?.trim() || params.get('access_token')?.trim();
    if (!accessToken) {
      return null;
    }

    const tokenType = (params.get('tokenType')?.trim() || '').toLowerCase();
    if (tokenType && tokenType !== 'oauth') {
      return null;
    }

    return {
      accessToken,
      tokenType: 'oauth',
    };
  } catch {
    return null;
  }
};

const getCookieValue = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  try {
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const [cookieName, ...valueParts] = cookie.trim().split('=');
      if (cookieName !== name) {
        continue;
      }
      const value = decodeURIComponent(valueParts.join('=')).trim();
      return value.length > 0 ? value : null;
    }
  } catch {
    // Best effort only.
  }

  return null;
};

export function RemoteWorkspacePage() {
  const { t } = useTypedTranslation();
  const location = useLocation();
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const setActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.setActiveAccess);
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);
  const shouldShowMobileAppHint = useMemo(() => detectMobileBrowser(), []);
  const queryRemoteUserAuth = useMemo(() => getQueryRemoteUserAuthFromUrl(), []);
  const initialUrlWorkspaceReferenceId =
    typeof window !== 'undefined' ? getWorkspaceReferenceIdFromUrl() : null;
  const initialHasFastPublicAuthHint =
    typeof window !== 'undefined' &&
    Boolean(
      initialUrlWorkspaceReferenceId && (getPublicRuntimeApiKey() || getPublicChatAuthSessionId())
    );

  const [isInitializing, setIsInitializing] = useState(() => !initialHasFastPublicAuthHint);
  const [isAuthenticated, setIsAuthenticated] = useState(() => initialHasFastPublicAuthHint);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [publicAuthMode, setPublicAuthMode] = useState<'api_key' | 'email'>('api_key');
  const [authenticatedAccountLabel, setAuthenticatedAccountLabel] = useState<string | null>(null);
  const [authenticatedAccountSecondaryLabel, setAuthenticatedAccountSecondaryLabel] = useState<
    string | null
  >(null);
  const [authenticatedAccountUsesUserOauth, setAuthenticatedAccountUsesUserOauth] = useState(false);
  const [availableDevices, setAvailableDevices] = useState<RemoteWorkspaceDeviceRecord[]>([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaceReferenceIdFromUrl = useMemo(
    () => getWorkspaceReferenceIdFromUrl(),
    [location.search]
  );
  const workspaceReferenceId =
    workspaceReferenceIdFromUrl || activeWorkspaceAccess?.workspaceId?.trim() || null;
  const deviceId = useMemo(() => getRemoteDeviceId(), []);
  const initialView = useMemo(() => getInitialRemoteViewFromUrl(), []);
  const requestedSessionId = useMemo(() => getSessionIdFromUrl(), []);
  const publicChatSessionId = useMemo(() => getPublicChatAuthSessionId(), []);
  const requestedSessionOwnerToken = useMemo(() => {
    if (!requestedSessionId) {
      return null;
    }
    return getSessionOwnerTokenFromUrl() || getPublicChatSessionOwnerToken(requestedSessionId);
  }, [requestedSessionId, location.search]);
  const auditToken = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const params = new URLSearchParams(window.location.search);
    const value = params.get('auditToken');
    return value && value.trim().length > 0 ? value.trim() : null;
  }, [location.search]);
  const loginToken = useMemo(() => getLoginTokenFromUrl(), [location.search]);
  // Remote workspace pages now surface download actions inside the shared banner.
  // Keeping the fixed top-right overlay here causes it to intercept banner clicks.
  const showStandaloneDownloadActions = false;
  const routeScope = useMemo<'public' | 'workspace'>(() => {
    if (typeof window === 'undefined') {
      return workspaceReferenceId ? 'workspace' : 'public';
    }
    const pathname = window.location.pathname || '';
    if (isRemoteWorkspacePagePath(pathname)) {
      return 'workspace';
    }
    return workspaceReferenceId ? 'workspace' : 'public';
  }, [workspaceReferenceId]);

  const isPublicChatMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (routeScope === 'workspace') {
      return true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('apiKey')?.trim() || params.get('api_key')?.trim()) {
      return true;
    }
    if (
      params.get('publicChatSessionId')?.trim() ||
      params.get('public_chat_session_id')?.trim() ||
      params.get('sessionOwnerToken')?.trim() ||
      params.get('auditToken')?.trim() ||
      params.get('audit')?.trim() === '1'
    ) {
      return true;
    }
    if (
      (window as any).__CHAT_MODE__ === 'public' ||
      (window as any).__CHAT_MODE__ === 'workspace'
    ) {
      return true;
    }
    if (publicChatSessionId) {
      return true;
    }
    if (isVanityWorkspaceHostname()) {
      return true;
    }
    return false;
  }, [publicChatSessionId, routeScope, workspaceReferenceId]);

  useEffect(() => {
    if (typeof window === 'undefined' || initialView !== 'new-chat') {
      return;
    }
    try {
      const url = new URL(window.location.href);
      let mutated = false;
      for (const key of ['publicChatSessionId', 'public_chat_session_id']) {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          mutated = true;
        }
      }
      if (mutated) {
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // Best effort only.
    }
  }, [initialView]);

  useEffect(() => {
    if (!queryRemoteUserAuth || typeof window === 'undefined') {
      return;
    }

    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = queryRemoteUserAuth.accessToken;
    (window as any).__AGLIT_REMOTE_USER_TOKEN_TYPE__ = queryRemoteUserAuth.tokenType;

    try {
      const params = new URLSearchParams(window.location.search);
      let mutated = false;
      for (const key of ['accessToken', 'access_token', 'tokenType']) {
        if (params.has(key)) {
          params.delete(key);
          mutated = true;
        }
      }
      if (mutated) {
        const nextQuery = params.toString();
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`
        );
      }
    } catch {
      // Best effort only.
    }
  }, [queryRemoteUserAuth]);

  const hasFastPublicAuthHint = useMemo(() => {
    if (!isPublicChatMode || !workspaceReferenceId) {
      return false;
    }
    return Boolean(
      getPublicApiKeyFromUrl() || getPublicRuntimeApiKey() || getPublicChatAuthSessionId()
    );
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
    setPublicRuntimeApiKey(queryApiKey.trim());
  }, [isPublicChatMode, location.search]);

  const remoteRuntimeApiBasePath = useMemo(() => {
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
    const injected = (window as any).__REMOTE_RUNTIME_API_BASE_PATH__;
    if (typeof injected === 'string' && injected.trim().length > 0) {
      return normalizeLegacyWorkspaceApiPath(injected).replace(/\/$/, '');
    }
    return defaultApiBase;
  }, [isPublicChatMode, routeScope, workspaceReferenceId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__CHAT_MODE__ = isPublicChatMode
      ? routeScope === 'workspace'
        ? 'workspace'
        : 'public'
      : 'user';
    (window as any).__REMOTE_CHAT_SCOPE__ = isPublicChatMode ? routeScope : 'user';
    (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ = remoteRuntimeApiBasePath;
    (window as any).__API_BASE_URL__ = resolveWorkspaceRuntimeBaseUrl(remoteRuntimeApiBasePath);
  }, [isPublicChatMode, remoteRuntimeApiBasePath, routeScope]);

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
        documentIconUrl: payload.documentIconUrl,
        remoteAccessAllowedEmailPatterns: payload.remoteAccessAllowedEmailPatterns,
        websiteBranding: payload.websiteBranding,
        primaryAssistantAgentId: payload.primaryAssistantAgentId,
        primaryAssistantName: payload.primaryAssistantName,
        primaryAssistantShortDescription: payload.primaryAssistantShortDescription,
        primaryAssistantExamplePhrases: payload.primaryAssistantExamplePhrases,
        apiKeyId: payload.apiKeyId,
        apiKeyName: payload.apiKeyName,
        bootstrapResources: payload.bootstrapResources,
      });
      setSelectedWorkspaceId(workspaceId);
    },
    [clearActiveWorkspaceAccess, setActiveWorkspaceAccess, setSelectedWorkspaceId]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const injectedAccess = ((window as any).__AGLIT_ACCESS__ ??
      null) as Partial<WorkspaceAccessPayload> | null;
    applyWorkspaceAccess(injectedAccess);
    applyRemoteWorkspaceDocumentBranding(injectedAccess);
  }, [applyWorkspaceAccess]);

  useEffect(() => {
    applyRemoteWorkspaceDocumentBranding(activeWorkspaceAccess);
  }, [activeWorkspaceAccess]);

  const runAuthCheck = useCallback(async () => {
    if (!workspaceReferenceId) {
      if (routeScope === 'workspace' && typeof window !== 'undefined') {
        window.location.replace(buildRemoteWorkspaceLoginUrl(window.location.href));
        return;
      }
      setError('Missing workspace reference ID in URL');
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setIsInitializing(false);
      return;
    }

    try {
      setIsInitializing(true);
      const resolvedBaseUrl = resolveWorkspaceRuntimeBaseUrl(remoteRuntimeApiBasePath);
      const currentPublicChatSessionId =
        getPublicChatSessionIdFromUrl() || publicChatSessionId || getPublicChatAuthSessionId();
      const currentSessionOwnerToken =
        (requestedSessionId ? getSessionOwnerTokenFromUrl() : null) ||
        requestedSessionOwnerToken ||
        (requestedSessionId ? getPublicChatSessionOwnerToken(requestedSessionId) : null);
      const currentAuditToken =
        (typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('auditToken')?.trim() || null
          : null) || auditToken;
      const scopedUrlApiKey = isPublicChatMode ? getPublicApiKeyFromUrl() : null;
      const publicApiKey = isPublicChatMode ? scopedUrlApiKey || getPublicRuntimeApiKey() : null;
      if (isPublicChatMode && scopedUrlApiKey) {
        setPublicRuntimeApiKey(scopedUrlApiKey);
      }
      const apiHeaders: Record<string, string> | undefined = isPublicChatMode
        ? (() => {
            const remoteUserHeaders = getRemoteUserAuthHeaders();
            const spoofTargetEmail = getCookieValue('aglit_spoof_target_email');
            if (routeScope === 'workspace') {
              return {
                ...remoteUserHeaders,
                ...(spoofTargetEmail ? { 'X-Aglit-User-Email': spoofTargetEmail } : {}),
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

        const bootstrapResponse = await requestRuntimeApi({
          baseUrl: resolvedBaseUrl,
          endpoint: RuntimeApiEndpoint.AUTHENTICATE,
          params: {},
          query: buildRemoteWorkspaceAuthQuery({
            workspaceId: workspaceReferenceId,
            deviceId,
            sessionId: requestedSessionId,
            loginToken,
            publicChatSessionId: currentPublicChatSessionId,
            sessionOwnerToken: currentSessionOwnerToken,
            auditToken: currentAuditToken,
          }),
          context: routeScope,
          headers: { 'x-api-key': publicApiKey },
          body: {
            apiKey: publicApiKey,
            cryptoEnabled: false,
            ...(workspaceReferenceId ? { workspaceId: workspaceReferenceId } : {}),
            ...(deviceId ? { deviceId } : {}),
          },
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
          clearPublicRuntimeApiKey();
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
          if (authPayload.cryptoEnabled === true) {
            const apiKey = (apiKeyOverride ?? getPublicRuntimeApiKey())?.trim();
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

      const response = await requestRuntimeApi({
        baseUrl: resolvedBaseUrl,
        endpoint: RuntimeApiEndpoint.CHECK_AUTH,
        params: {},
        query: buildRemoteWorkspaceAuthQuery({
          workspaceId: workspaceReferenceId,
          deviceId,
          sessionId: requestedSessionId,
          loginToken,
          publicChatSessionId: currentPublicChatSessionId,
          sessionOwnerToken: currentSessionOwnerToken,
          auditToken: currentAuditToken,
        }),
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

      if (
        shouldRedirectRemoteWorkspaceAuthToApp({
          status: response.status,
          payload,
          isPublicChatMode,
          routeScope,
          currentUrl: typeof window !== 'undefined' ? window.location.href : null,
        })
      ) {
        window.location.replace(buildRemoteWorkspaceLoginUrl(window.location.href));
        return;
      }

      if (response.ok && payload?.authenticated === true) {
        const fetchedUserEmail = await fetchRemoteAuthenticatedAccountEmail();
        const accountState = buildRemoteAuthenticatedAccountState({
          authMode: payload?.authMode,
          authenticatedEmail: payload?.authenticatedEmail,
          fetchedUserEmail,
          apiKeyName: payload?.aglitAccess?.apiKeyName,
          apiKeyId: payload?.aglitAccess?.apiKeyId,
        });
        setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
        setAuthenticatedAccountLabel(accountState.label);
        setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
        setError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(true);
        return;
      }

      const payloadAuthMode =
        payload?.authMode === 'email' || payload?.authMode === 'api_key' ? payload.authMode : null;

      if (payload?.requiresEmail === true) {
        clearPublicRuntimeApiKey();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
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
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        setPublicAuthMode(payloadAuthMode ?? 'api_key');
        setShowLoginDialog(true);
        setIsAuthenticated(false);
        return;
      }

      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote workspace access.'
      );
    } catch (authError) {
      console.error('[RemoteWorkspacePage] Auth check failed:', authError);
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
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
    deviceId,
    requestedSessionId,
    requestedSessionOwnerToken,
    remoteRuntimeApiBasePath,
    routeScope,
    t,
    publicChatSessionId,
    auditToken,
    loginToken,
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

  useEffect(() => {
    if (!isAuthenticated) {
      setAvailableDevices([]);
      setIsLoadingDevices(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        setIsLoadingDevices(true);
        const response = await fetch(`${window.location.origin}/api/users/me/devices`, {
          method: 'GET',
          headers: {
            ...getRemoteUserAuthHeaders(),
            'X-Requested-With': 'XMLHttpRequest',
          },
          credentials: 'include',
        });
        if (!response.ok) {
          if (!cancelled) {
            setAvailableDevices([]);
          }
          return;
        }

        const payload = (await response.json()) as {
          devices?: Array<{
            deviceId?: string;
            deviceName?: string;
            enabled?: boolean;
            shared?: boolean;
          }>;
        };
        const devices = Array.isArray(payload.devices) ? payload.devices : [];
        const normalized = devices
          .map(device => ({
            deviceId: typeof device.deviceId === 'string' ? device.deviceId.trim() : '',
            deviceName: typeof device.deviceName === 'string' ? device.deviceName.trim() : '',
            enabled: device.enabled !== false,
            shared: device.shared === true,
          }))
          .filter(
            device => device.deviceId.length > 0 && device.deviceName.length > 0 && device.enabled
          );

        if (!cancelled) {
          setAvailableDevices(normalized);
        }
      } catch (error) {
        console.warn('[RemoteWorkspacePage] Failed to load device selector options:', error);
        if (!cancelled) {
          setAvailableDevices([]);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingDevices(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const selectedDeviceId = deviceId?.trim() || '';
  const canShowDeviceSelector = availableDevices.length > 1;
  const workspaceHeaderLabel = useMemo(() => {
    const label = firstMeaningfulLabel(
      activeWorkspaceAccess?.displayName,
      activeWorkspaceAccess?.companyName,
      activeWorkspaceAccess?.organizationName,
      activeWorkspaceAccess?.teamName,
      activeWorkspaceAccess?.slug
    );
    return label ? `${label} Workspace` : null;
  }, [activeWorkspaceAccess]);
  const shouldShowWorkspaceHeaderBadge =
    isAuthenticated && !canShowDeviceSelector && !isLoadingDevices && !!workspaceHeaderLabel;

  const handleDeviceSelectionChange = useCallback(
    (nextDeviceId: string) => {
      const normalizedDeviceId = nextDeviceId.trim();
      if (!normalizedDeviceId || normalizedDeviceId === selectedDeviceId) {
        return;
      }
      const targetUrl = buildRemoteWorkspaceDeviceUrl(normalizedDeviceId);
      if (!targetUrl) {
        return;
      }
      window.location.assign(targetUrl);
    },
    [selectedDeviceId]
  );

  const handleLoginSuccess = useCallback(
    (payload?: AuthSuccessPayload) => {
      if (payload?.authenticated === true) {
        if (payload.aglitAccess) {
          applyWorkspaceAccess(payload.aglitAccess);
          applyRemoteWorkspaceDocumentBranding(payload.aglitAccess);
        }
        const accountState = buildRemoteAuthenticatedAccountState({
          authMode: payload.authMode,
          authenticatedEmail: payload.authenticatedEmail,
          fetchedUserEmail: null,
          apiKeyName: payload.aglitAccess?.apiKeyName,
          apiKeyId: payload.aglitAccess?.apiKeyId,
        });
        setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
        setAuthenticatedAccountLabel(accountState.label);
        setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
        setError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(true);
        return;
      }

      setShowLoginDialog(false);
      void runAuthCheck();
    },
    [applyWorkspaceAccess, runAuthCheck]
  );

  const handleAccountLogout = useCallback(async () => {
    await logoutRemoteAuthSession({
      sessionId: getPublicChatAuthSessionId() || publicChatSessionId || requestedSessionId,
      includeUserOauth: authenticatedAccountUsesUserOauth,
    });
    setAuthenticatedAccountLabel(null);
    setAuthenticatedAccountSecondaryLabel(null);
    setAuthenticatedAccountUsesUserOauth(false);
    setIsAuthenticated(false);
    setError(null);
    setShowLoginDialog(true);
  }, [authenticatedAccountUsesUserOauth, publicChatSessionId, requestedSessionId]);

  const handleMobileAppDownloadClick = useCallback((platform: 'ios' | 'android') => {
    analyticsService.trackEvent('download_click', {
      platform,
      surface: 'remote_workspace_page',
      asset_type: 'mobile_app',
    });
  }, []);

  if (error && !showLoginDialog) {
    return (
      <div className="safe-area-container flex min-h-screen w-full items-center justify-center bg-slate-950 px-6 text-slate-100">
        {!shouldShowMobileAppHint && showStandaloneDownloadActions ? (
          <RemoteDesktopDownloadActions surface="remote_workspace_page" />
        ) : null}
        {shouldShowMobileAppHint ? (
          <MobileAppDownloadHint
            bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
            downloadAppLabel={t('home.anywhereAccess.downloadApp')}
            downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
            orLabel={t('home.anywhereAccess.or')}
            onDownloadClick={handleMobileAppDownloadClick}
          />
        ) : null}
        <div className="max-w-md rounded-xl border border-slate-700/70 bg-slate-900/80 p-6">
          <h2 className="text-lg font-semibold">Error</h2>
          <p className="mt-2 text-sm text-slate-300">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="safe-area-container relative flex h-screen min-h-screen w-full flex-col bg-slate-950">
      {!shouldShowMobileAppHint && showStandaloneDownloadActions ? (
        <RemoteDesktopDownloadActions surface="remote_workspace_page" />
      ) : null}
      {shouldShowMobileAppHint && !showLoginDialog ? (
        <MobileAppDownloadHint
          bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
          downloadAppLabel={t('home.anywhereAccess.downloadApp')}
          downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
          orLabel={t('home.anywhereAccess.or')}
          onDownloadClick={handleMobileAppDownloadClick}
        />
      ) : null}
      <ApiKeyLoginDialog
        isOpen={showLoginDialog}
        onSuccess={handleLoginSuccess}
        authMode={publicAuthMode}
      />
      {isAuthenticated &&
      (canShowDeviceSelector || isLoadingDevices || shouldShowWorkspaceHeaderBadge) ? (
        <div className="pointer-events-none absolute right-4 top-4 z-40 flex justify-end">
          <div className="pointer-events-auto rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 shadow-xl backdrop-blur">
            {canShowDeviceSelector || isLoadingDevices ? (
              <>
                <label className="mb-1 block text-[11px] font-medium uppercase tracking-[0.16em] text-slate-400">
                  Device
                </label>
                <select
                  aria-label="Select remote device"
                  className="min-w-[220px] rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none transition focus:border-blue-500"
                  disabled={isLoadingDevices}
                  value={selectedDeviceId}
                  onChange={event => handleDeviceSelectionChange(event.target.value)}
                >
                  {isLoadingDevices && availableDevices.length === 0 ? (
                    <option value="">Loading devices...</option>
                  ) : null}
                  {availableDevices.map(device => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.deviceName}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            {shouldShowWorkspaceHeaderBadge ? (
              <>
                <div className="mb-1 text-[11px] font-medium uppercase tracking-[0.16em] text-slate-400">
                  Workspace
                </div>
                <div className="min-w-[220px] rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100">
                  {workspaceHeaderLabel}
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
      {isInitializing && !isAuthenticated ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
            <p className="text-sm">Loading...</p>
          </div>
        </div>
      ) : isAuthenticated ? (
        <App
          remoteScoped={true}
          initialView={initialView}
          remoteAccountLabel={authenticatedAccountLabel}
          remoteAccountSecondaryLabel={authenticatedAccountSecondaryLabel}
          onRemoteAccountLogout={handleAccountLogout}
        />
      ) : null}
    </div>
  );
}
