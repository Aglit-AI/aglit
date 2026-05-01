/* eslint-disable max-lines */
import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

import {
  REMOTE_ACCESS_PREFIXES,
  RuntimeApiEndpoint,
  buildWorkspaceReferenceIconPath,
  requestRuntimeApi,
} from '@aglit-ai/types';
import { Loader2, Smartphone } from 'lucide-react';

import App from '../App';
import analyticsService from '../analytics';
import { ApiKeyLoginDialog, type AuthSuccessPayload } from '../components/ApiKeyLoginDialog';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import type { AglitWebsiteBranding } from '../components/aglit/aglitWorkspaceModel';
import { RemoteDesktopDownloadActions } from '../components/remote/RemoteDesktopDownloadActions';
import {
  clearPublicChatAuthSessionId,
  clearPublicChatSessionOwnerToken,
  clearPublicRuntimeApiKey,
  getDesktopLocalPackageResourceUrl,
  getLocationAuditToken,
  getLocationPublicChatSessionId,
  getLocationSessionOwnerToken,
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  getPublicRuntimeApiKey,
  getRemoteDeviceId,
  getRemoteUserAuthHeaders,
  getRemoteWorkspaceIdFromLocation,
  getResolvedPublicAuthContext,
  getScopedPackageResourceUrl,
  isRemoteWorkspaceAuthReady,
  isRemoteWorkspacePagePath,
  normalizeLegacyWorkspaceApiPath,
  resolveRemoteRuntimeApiBaseUrl,
  setDesktopDirectUrl,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  setPublicRuntimeApiKey,
  setStoredRemoteWorkspaceDeviceId,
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

interface RemoteWorkspaceBootstrapPayload {
  availableDevices?: Array<{
    deviceId?: unknown;
    deviceName?: unknown;
    isHealthy?: unknown;
    lastSeen?: unknown;
  }>;
  selectedDeviceId?: unknown;
  selectedDeviceName?: unknown;
  authModeHint?: unknown;
  requiresApiKey?: unknown;
  requiresEmail?: unknown;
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
  return resolveRemoteRuntimeApiBaseUrl(remoteRuntimeApiBasePath);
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

const resolveRemoteWorkspaceDocumentIconHref = (
  access: Pick<WorkspaceAccessPayload, 'workspaceId' | 'companyLogoUrl' | 'documentIconUrl'>
): string | null => {
  if (!isRemoteWorkspaceAuthReady()) {
    return null;
  }
  const rawLogo = firstMeaningfulLabel(access.documentIconUrl, access.companyLogoUrl);
  if (!rawLogo) {
    return null;
  }
  if (/^https?:\/\//i.test(rawLogo) || rawLogo.startsWith('/')) {
    return rawLogo;
  }

  const workspaceId = access.workspaceId?.trim();
  if (!workspaceId) {
    return null;
  }

  const resourcePath = buildWorkspaceReferenceIconPath(workspaceId);
  const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
  return pathname.startsWith('/remote-access/')
    ? getScopedPackageResourceUrl(resourcePath, workspaceId)
    : getDesktopLocalPackageResourceUrl(resourcePath);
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
    resolveRemoteWorkspaceDocumentIconHref({
      workspaceId: access?.workspaceId || '',
      documentIconUrl: access?.documentIconUrl,
      companyLogoUrl: access?.companyLogoUrl,
    }) || REMOTE_WORKSPACE_DEFAULT_ICON_PATH;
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

const getCanonicalRemoteWorkspacePathname = (pathname: string): string => {
  const normalizedPath = normalizeLegacyWorkspaceApiPath(pathname || '');
  if (normalizedPath === '/workspaces' || normalizedPath.startsWith('/workspaces/')) {
    return `/remote-access${normalizedPath}`;
  }
  return normalizedPath;
};

const readInjectedRemoteWorkspaceBootstrap = (): RemoteWorkspaceBootstrapPayload | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const payload = (window as any).__AGLIT_REMOTE_BOOTSTRAP__;
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as RemoteWorkspaceBootstrapPayload)
    : null;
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

const clearPublicApiKeyFromCurrentUrl = (): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const currentUrl = new URL(window.location.href);
  const params = currentUrl.searchParams;
  let mutated = false;
  if (params.has('apiKey')) {
    params.delete('apiKey');
    mutated = true;
  }
  if (params.has('api_key')) {
    params.delete('api_key');
    mutated = true;
  }
  if (!mutated) {
    return;
  }
  window.history.replaceState(
    null,
    '',
    `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash || ''}`
  );
};

const payloadSupportsEmailAuth = (payload: any): boolean => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  if (payload.requiresEmail === true || payload.authMode === 'email') {
    return true;
  }
  const patterns = payload?.aglitAccess?.remoteAccessAllowedEmailPatterns;
  return Array.isArray(patterns) && patterns.some((entry: unknown) => typeof entry === 'string');
};

const shouldUseStoredWorkspaceAuthSession = (
  view: View,
  requestedSessionId: string | null,
  loginToken: string | null
): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  if (view !== 'new-chat') {
    return true;
  }

  if (requestedSessionId || loginToken) {
    return true;
  }
  return false;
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

const normalizeRemoteHeaderDeviceName = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.toLowerCase().includes('linux')) {
    return 'Linux';
  }
  return trimmed;
};

const getRemoteHeaderDeviceTimestamp = (device: {
  lastSeen?: string;
  isHealthy?: boolean;
}): number => {
  if (typeof device.lastSeen !== 'string') {
    return 0;
  }
  const parsed = Date.parse(device.lastSeen);
  return Number.isFinite(parsed) ? parsed : 0;
};

const normalizeRemoteHeaderDevices = (payload: any): RemoteHeaderDeviceOption[] => {
  const devices = Array.isArray(payload?.availableDevices) ? payload.availableDevices : [];
  const normalized = devices
    .map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const deviceId =
        typeof (entry as { deviceId?: unknown }).deviceId === 'string'
          ? (entry as { deviceId: string }).deviceId.trim()
          : '';
      const deviceName =
        typeof (entry as { deviceName?: unknown }).deviceName === 'string'
          ? normalizeRemoteHeaderDeviceName((entry as { deviceName: string }).deviceName)
          : '';
      if (!deviceId || !deviceName) {
        return null;
      }
      const isHealthy =
        typeof (entry as { isHealthy?: unknown }).isHealthy === 'boolean'
          ? (entry as { isHealthy: boolean }).isHealthy
          : undefined;
      const lastSeen =
        typeof (entry as { lastSeen?: unknown }).lastSeen === 'string'
          ? (entry as { lastSeen: string }).lastSeen.trim()
          : '';
      return {
        deviceId,
        deviceName,
        ...(typeof isHealthy === 'boolean' ? { isHealthy } : {}),
        ...(lastSeen ? { lastSeen } : {}),
      };
    })
    .filter((entry: RemoteHeaderDeviceOption | null): entry is RemoteHeaderDeviceOption => {
      return entry !== null;
    });

  if (normalized.length > 0) {
    return [...normalized].sort((left, right) => {
      const leftHealthy = left.isHealthy === true;
      const rightHealthy = right.isHealthy === true;
      if (leftHealthy !== rightHealthy) {
        return leftHealthy ? -1 : 1;
      }
      return getRemoteHeaderDeviceTimestamp(right) - getRemoteHeaderDeviceTimestamp(left);
    });
  }

  const fallbackDeviceId = typeof payload?.deviceId === 'string' ? payload.deviceId.trim() : '';
  const fallbackDeviceName =
    typeof payload?.deviceName === 'string'
      ? normalizeRemoteHeaderDeviceName(payload.deviceName)
      : '';
  if (fallbackDeviceId && fallbackDeviceName) {
    return [{ deviceId: fallbackDeviceId, deviceName: fallbackDeviceName }];
  }

  return [];
};

const getRemoteHeaderDeviceIdFromPayload = (
  payload: any,
  preferredDeviceId: string | null
): string | null => {
  const devices = Array.isArray(payload?.availableDevices) ? payload.availableDevices : [];
  const normalizedDevices = normalizeRemoteHeaderDevices(payload);
  const normalizedPreferred = typeof preferredDeviceId === 'string' ? preferredDeviceId.trim() : '';
  const normalizedSelectedDeviceId =
    typeof payload?.selectedDeviceId === 'string' ? payload.selectedDeviceId.trim() : '';
  const normalizedPayloadDeviceId =
    typeof payload?.deviceId === 'string' ? payload.deviceId.trim() : '';
  const findNormalizedDeviceId = (candidateId: string): string | null => {
    if (!candidateId) {
      return null;
    }
    const match = normalizedDevices.find(device => device.deviceId === candidateId);
    return match?.deviceId ?? null;
  };

  const healthyPreferred =
    findNormalizedDeviceId(normalizedPreferred) ||
    findNormalizedDeviceId(normalizedSelectedDeviceId) ||
    findNormalizedDeviceId(normalizedPayloadDeviceId);
  if (healthyPreferred) {
    return healthyPreferred;
  }

  // Preserve explicit URL/device preference even when it's not yet present in
  // availableDevices (for example, just-registered VM devices that haven't
  // propagated to the list response yet).
  if (normalizedPreferred) {
    return normalizedPreferred;
  }

  if (normalizedDevices.length > 0) {
    return normalizedDevices[0]?.deviceId ?? null;
  }

  const fallbackFromDevices = devices.find(
    (entry: unknown): entry is { deviceId: string } =>
      Boolean((entry as { deviceId?: unknown })?.deviceId) &&
      typeof (entry as { deviceId?: unknown }).deviceId === 'string' &&
      ((entry as { deviceId: string }).deviceId as string).trim().length > 0
  );

  return (
    normalizedSelectedDeviceId ||
    normalizedPayloadDeviceId ||
    (typeof fallbackFromDevices?.deviceId === 'string'
      ? fallbackFromDevices.deviceId.trim()
      : '') ||
    normalizedPreferred ||
    null
  );
};

const getExplicitUrlDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const value = new URLSearchParams(window.location.search).get('deviceId');
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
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
  const injectedRemoteBootstrap = useMemo(() => readInjectedRemoteWorkspaceBootstrap(), []);
  const initialUrlWorkspaceReferenceId =
    typeof window !== 'undefined' ? getWorkspaceReferenceIdFromUrl() : null;
  const initialIsWorkspaceScopedRoute = Boolean(initialUrlWorkspaceReferenceId);
  const initialPublicChatSessionHint =
    typeof window !== 'undefined' && !initialIsWorkspaceScopedRoute
      ? Boolean(getPublicRuntimeApiKey() || getPublicChatAuthSessionId())
      : false;
  const initialUrlApiKeyHint =
    typeof window !== 'undefined' ? Boolean(getPublicApiKeyFromUrl()) : false;
  const initialBootstrapAuthMode = initialIsWorkspaceScopedRoute
    ? 'email'
    : initialUrlApiKeyHint
      ? 'api_key'
      : injectedRemoteBootstrap?.authModeHint === 'email'
        ? 'email'
        : 'api_key';
  const initialShouldShowEmailLogin = false;
  const initialHasFastPublicAuthHint =
    typeof window !== 'undefined' &&
    !initialIsWorkspaceScopedRoute &&
    Boolean(
      initialUrlWorkspaceReferenceId &&
      (initialPublicChatSessionHint || initialShouldShowEmailLogin)
    );

  const [isInitializing, setIsInitializing] = useState(() => !initialHasFastPublicAuthHint);
  const [isAuthenticated, setIsAuthenticated] = useState(() => initialPublicChatSessionHint);
  const [showLoginDialog, setShowLoginDialog] = useState(() => initialShouldShowEmailLogin);
  const [publicAuthMode, setPublicAuthMode] = useState<'api_key' | 'email'>(
    initialBootstrapAuthMode
  );
  const [authenticatedAccountLabel, setAuthenticatedAccountLabel] = useState<string | null>(null);
  const [authenticatedAccountSecondaryLabel, setAuthenticatedAccountSecondaryLabel] = useState<
    string | null
  >(null);
  const [authenticatedAccountUsesUserOauth, setAuthenticatedAccountUsesUserOauth] = useState(false);
  const [lastAuthDebug, setLastAuthDebug] = useState<{
    status: number;
    payload: unknown;
  } | null>(null);
  const [remoteHeaderDevices, setRemoteHeaderDevices] = useState<RemoteHeaderDeviceOption[]>(() =>
    normalizeRemoteHeaderDevices(injectedRemoteBootstrap)
  );
  const [error, setError] = useState<string | null>(null);
  const workspaceReferenceIdFromUrl = useMemo(
    () => getWorkspaceReferenceIdFromUrl(),
    [location.pathname, location.search]
  );
  const workspaceReferenceId =
    workspaceReferenceIdFromUrl || activeWorkspaceAccess?.workspaceId?.trim() || null;
  const deviceId = useMemo(() => getRemoteDeviceId(), [location.pathname, location.search]);
  const [remoteHeaderSelectedDeviceId, setRemoteHeaderSelectedDeviceId] = useState<string | null>(
    getRemoteHeaderDeviceIdFromPayload(injectedRemoteBootstrap, deviceId) || deviceId || null
  );
  const initialView = useMemo(() => getInitialRemoteViewFromUrl(), []);
  const requestedSessionId = useMemo(
    () => getSessionIdFromUrl(),
    [location.pathname, location.search]
  );
  const publicChatSessionId = useMemo(
    () => getPublicChatAuthSessionId(),
    [location.pathname, location.search]
  );
  const requestedSessionOwnerToken = useMemo(() => {
    if (!requestedSessionId) {
      return null;
    }
    return getLocationSessionOwnerToken() || getPublicChatSessionOwnerToken(requestedSessionId);
  }, [requestedSessionId, location.search]);
  const auditToken = useMemo(() => {
    return getLocationAuditToken();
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
      return workspaceReferenceId ? 'workspace' : 'public';
    }
    return workspaceReferenceId ? 'workspace' : 'public';
  }, [workspaceReferenceId]);

  const isPublicChatMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (routeScope === 'workspace') {
      return false;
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
    if (!deviceId) {
      return;
    }
    const normalizedUrlDeviceId = deviceId.trim();
    if (!normalizedUrlDeviceId) {
      return;
    }
    const normalizedSelectedDeviceId =
      typeof remoteHeaderSelectedDeviceId === 'string' ? remoteHeaderSelectedDeviceId.trim() : '';
    const matchingDevice = remoteHeaderDevices.find(
      device => device.deviceId.trim() === normalizedUrlDeviceId
    );

    if (matchingDevice) {
      if (normalizedSelectedDeviceId !== normalizedUrlDeviceId) {
        setRemoteHeaderSelectedDeviceId(matchingDevice.deviceId);
      }
      return;
    }

    // Do not silently swap to a different device when URL explicitly requested
    // one that is not in the current list yet.
    if (remoteHeaderDevices.length > 0) {
      if (deviceId) {
        return;
      }
      const fallbackDeviceId = remoteHeaderDevices[0]?.deviceId?.trim() || '';
      if (fallbackDeviceId && normalizedSelectedDeviceId !== fallbackDeviceId) {
        setRemoteHeaderSelectedDeviceId(fallbackDeviceId);
      }
      return;
    }

    if (normalizedSelectedDeviceId !== normalizedUrlDeviceId) {
      setRemoteHeaderSelectedDeviceId(normalizedUrlDeviceId);
    }
  }, [deviceId, remoteHeaderDevices, remoteHeaderSelectedDeviceId]);

  useEffect(() => {
    if (remoteHeaderSelectedDeviceId || remoteHeaderDevices.length === 0) {
      return;
    }
    setRemoteHeaderSelectedDeviceId(remoteHeaderDevices[0]?.deviceId || null);
  }, [remoteHeaderDevices, remoteHeaderSelectedDeviceId]);

  useEffect(() => {
    if (typeof window === 'undefined' || routeScope !== 'workspace') {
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
      for (const key of ['sessionOwnerToken', 'auditToken']) {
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
  }, [routeScope]);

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
    if (!isPublicChatMode || !workspaceReferenceId || routeScope === 'workspace') {
      return false;
    }
    const storedAuthSessionId = getPublicChatAuthSessionId();
    const hasReusableStoredAuthSession =
      typeof storedAuthSessionId === 'string' && storedAuthSessionId.trim().length > 0;
    return Boolean(
      getPublicApiKeyFromUrl() || getPublicRuntimeApiKey() || hasReusableStoredAuthSession
    );
  }, [isPublicChatMode, workspaceReferenceId]);

  useEffect(() => {
    if (!hasFastPublicAuthHint) {
      return;
    }
    setIsAuthenticated(true);
  }, [hasFastPublicAuthHint]);

  useEffect(() => {
    if (routeScope !== 'workspace') {
      return;
    }
    clearPublicRuntimeApiKey();
    clearPublicChatAuthSessionId();
    if (requestedSessionId) {
      clearPublicChatSessionOwnerToken(requestedSessionId);
    }
  }, [requestedSessionId, routeScope]);

  useEffect(() => {
    if (!isPublicChatMode || typeof window === 'undefined') {
      return;
    }
    const scopedQueryApiKey = getPublicApiKeyFromUrl();
    if (publicAuthMode === 'email' && !scopedQueryApiKey) {
      clearPublicRuntimeApiKey();
      clearPublicApiKeyFromCurrentUrl();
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
  }, [isPublicChatMode, location.search, publicAuthMode]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const currentUrl = new URL(window.location.href);
    const params = currentUrl.searchParams;
    const workspaceId = workspaceReferenceId || getWorkspaceReferenceIdFromUrl();
    const resolvedDeviceId = remoteHeaderSelectedDeviceId || getRemoteDeviceId();
    const storedApiKey = routeScope === 'workspace' ? null : getPublicRuntimeApiKey();
    const currentApiKey = params.get('apiKey')?.trim() || null;
    const legacyApiKey = params.get('api_key')?.trim() || null;
    const shouldSuppressApiKey =
      routeScope === 'workspace' || (isPublicChatMode && publicAuthMode === 'email');
    const effectiveApiKey = shouldSuppressApiKey
      ? null
      : currentApiKey || legacyApiKey || storedApiKey || null;
    let mutated = false;

    const canonicalPathname = getCanonicalRemoteWorkspacePathname(currentUrl.pathname);
    if (canonicalPathname !== currentUrl.pathname) {
      currentUrl.pathname = canonicalPathname;
      mutated = true;
    }

    if (workspaceId && !params.get('workspaceId')?.trim()) {
      params.set('workspaceId', workspaceId);
      mutated = true;
    }

    if (resolvedDeviceId) {
      setStoredRemoteWorkspaceDeviceId(resolvedDeviceId);
      if (!params.get('deviceId')?.trim()) {
        params.set('deviceId', resolvedDeviceId);
        mutated = true;
      }
    }

    if (params.has('agentId')) {
      params.delete('agentId');
      mutated = true;
    }

    if (params.has('agent')) {
      params.delete('agent');
      mutated = true;
    }

    if (legacyApiKey || shouldSuppressApiKey) {
      params.delete('api_key');
      mutated = true;
    }

    if (shouldSuppressApiKey && currentApiKey) {
      params.delete('apiKey');
      mutated = true;
    } else if (effectiveApiKey && !currentApiKey) {
      params.set('apiKey', effectiveApiKey);
      mutated = true;
    }

    if (!mutated) {
      return;
    }

    window.history.replaceState(
      null,
      '',
      `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`
    );
  }, [
    isPublicChatMode,
    location.pathname,
    location.search,
    publicAuthMode,
    remoteHeaderSelectedDeviceId,
    workspaceReferenceId,
  ]);

  const remoteRuntimeApiBasePath = useMemo(() => {
    const defaultApiBase =
      routeScope === 'workspace'
        ? REMOTE_ACCESS_PREFIXES.workspace
        : isPublicChatMode
          ? REMOTE_ACCESS_PREFIXES.public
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
    (window as any).__CHAT_MODE__ =
      routeScope === 'workspace' ? 'workspace' : isPublicChatMode ? 'public' : 'user';
    (window as any).__REMOTE_CHAT_SCOPE__ =
      routeScope === 'workspace' ? 'workspace' : isPublicChatMode ? routeScope : 'user';
    (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ = remoteRuntimeApiBasePath;
    (window as any).__API_BASE_URL__ = resolveWorkspaceRuntimeBaseUrl(remoteRuntimeApiBasePath);
    (window as any).__AGLIT_WORKSPACE_AUTH_READY__ =
      routeScope === 'workspace' ? isAuthenticated && !isInitializing : true;
  }, [isPublicChatMode, remoteRuntimeApiBasePath, routeScope]);

  const localDevHostFrameSrc = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    if (routeScope !== 'workspace' || (window as any).electronAPI?.invoke) {
      return null;
    }

    const { hostname } = window.location;
    const isLocalhost =
      hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
    const resolvedHostDeviceId =
      (typeof remoteHeaderSelectedDeviceId === 'string' && remoteHeaderSelectedDeviceId.trim()) ||
      (typeof deviceId === 'string' && deviceId.trim()) ||
      null;
    if (!isLocalhost || !workspaceReferenceId || !resolvedHostDeviceId) {
      return null;
    }

    const hostUrl = new URL('/host-remote-desktop', window.location.origin);
    hostUrl.searchParams.set('workspaceId', workspaceReferenceId);
    hostUrl.searchParams.set('deviceId', resolvedHostDeviceId);
    return hostUrl.toString();
  }, [deviceId, remoteHeaderSelectedDeviceId, routeScope, workspaceReferenceId]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isLocalDevRemoteAuthHost()) {
      return;
    }
    const payload = {
      routeScope,
      isPublicChatMode,
      publicAuthMode,
      showLoginDialog,
      isInitializing,
      isAuthenticated,
      workspaceReferenceId,
      deviceId,
      localDevHostFrameSrc,
      remoteRuntimeApiBasePath,
      lastAuthDebug,
      chatMode: (window as any).__CHAT_MODE__ ?? null,
      remoteScope: (window as any).__REMOTE_CHAT_SCOPE__ ?? null,
    };
    (window as any).__AGLIT_REMOTE_WORKSPACE_DEBUG__ = payload;
    try {
      const debugNodeId = 'aglit-remote-workspace-debug';
      const existingNode = document.getElementById(debugNodeId);
      const serialized = JSON.stringify(payload);
      if (existingNode) {
        existingNode.textContent = serialized;
      } else {
        const node = document.createElement('script');
        node.id = debugNodeId;
        node.type = 'application/json';
        node.textContent = serialized;
        document.head?.appendChild(node);
      }
    } catch {
      // best effort dev-only debug signal
    }
  }, [
    deviceId,
    isAuthenticated,
    isInitializing,
    isPublicChatMode,
    publicAuthMode,
    remoteRuntimeApiBasePath,
    routeScope,
    showLoginDialog,
    workspaceReferenceId,
    localDevHostFrameSrc,
    lastAuthDebug,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__AGLIT_WORKSPACE_AUTH_READY__ =
      routeScope === 'workspace' ? isAuthenticated && !isInitializing : true;
  }, [routeScope, isAuthenticated, isInitializing]);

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
    const bootstrapDevices = normalizeRemoteHeaderDevices(injectedRemoteBootstrap);
    if (bootstrapDevices.length > 0) {
      setRemoteHeaderDevices(current => (current.length > 0 ? current : bootstrapDevices));
    }
    const bootstrapDeviceId = getRemoteHeaderDeviceIdFromPayload(
      injectedRemoteBootstrap,
      remoteHeaderSelectedDeviceId || deviceId
    );
    if (bootstrapDeviceId && !remoteHeaderSelectedDeviceId) {
      setRemoteHeaderSelectedDeviceId(bootstrapDeviceId);
      setStoredRemoteWorkspaceDeviceId(bootstrapDeviceId);
    }
    if (initialBootstrapAuthMode === 'email' && !getPublicApiKeyFromUrl()) {
      setPublicAuthMode('email');
    }
  }, [deviceId, initialBootstrapAuthMode, injectedRemoteBootstrap, remoteHeaderSelectedDeviceId]);

  useEffect(() => {
    applyRemoteWorkspaceDocumentBranding(activeWorkspaceAccess);
  }, [activeWorkspaceAccess]);

  const runAuthCheck = useCallback(async () => {
    try {
      const resolvedBaseUrl = resolveWorkspaceRuntimeBaseUrl(remoteRuntimeApiBasePath);
      const shouldReuseStoredWorkspaceSession = shouldUseStoredWorkspaceAuthSession(
        initialView,
        requestedSessionId,
        loginToken
      );
      const resolvedPublicAuth = getResolvedPublicAuthContext(requestedSessionId);
      const persistedPublicChatSessionId = getPublicChatAuthSessionId();
      const currentPublicChatSessionId =
        routeScope === 'workspace'
          ? shouldReuseStoredWorkspaceSession
            ? persistedPublicChatSessionId
            : null
          : persistedPublicChatSessionId ||
            (shouldReuseStoredWorkspaceSession
              ? publicChatSessionId || persistedPublicChatSessionId
              : null) ||
            getLocationPublicChatSessionId();
      const currentSessionOwnerToken =
        routeScope === 'workspace'
          ? null
          : getLocationSessionOwnerToken() ||
            (shouldReuseStoredWorkspaceSession
              ? requestedSessionOwnerToken ||
                (requestedSessionId ? getPublicChatSessionOwnerToken(requestedSessionId) : null)
              : null);
      const currentAuditToken =
        routeScope === 'workspace'
          ? null
          : resolvedPublicAuth.auditToken ||
            (shouldReuseStoredWorkspaceSession ? auditToken : null);
      const scopedUrlApiKey = isPublicChatMode ? getPublicApiKeyFromUrl() : null;
      let activePublicApiKey =
        isPublicChatMode && routeScope !== 'workspace'
          ? scopedUrlApiKey || getPublicRuntimeApiKey()
          : null;
      const clearInvalidPublicApiKeyState = () => {
        clearPublicRuntimeApiKey();
        clearPublicApiKeyFromCurrentUrl();
        activePublicApiKey = null;
      };
      const shouldPreserveBootstrapLoginSurface = Boolean(
        isPublicChatMode &&
        publicAuthMode === 'email' &&
        !activePublicApiKey &&
        !currentPublicChatSessionId &&
        !currentSessionOwnerToken &&
        !currentAuditToken &&
        !loginToken
      );
      if (!shouldPreserveBootstrapLoginSurface) {
        setIsInitializing(true);
      }
      if (routeScope === 'workspace') {
        setShowLoginDialog(false);
      }
      if (isPublicChatMode && routeScope !== 'workspace' && scopedUrlApiKey) {
        setPublicRuntimeApiKey(scopedUrlApiKey);
      }
      const authenticateWithPublicApiKey = async (): Promise<{
        handled: boolean;
        ok: boolean;
        payload: any;
        status: number;
      }> => {
        const resolvedDeviceIdForAuth = deviceId || remoteHeaderSelectedDeviceId;
        if (!isPublicChatMode || routeScope === 'workspace' || !activePublicApiKey) {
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
            deviceId: resolvedDeviceIdForAuth,
            sessionId: null,
            loginToken,
            apiKey: null,
          }),
          context: routeScope,
          headers: { 'x-api-key': activePublicApiKey },
          body: {
            apiKey: activePublicApiKey,
            cryptoEnabled: false,
            ...(workspaceReferenceId ? { workspaceId: workspaceReferenceId } : {}),
            ...(resolvedDeviceIdForAuth ? { deviceId: resolvedDeviceIdForAuth } : {}),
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
        await hydratePublicAuthPayload(bootstrapPayload, activePublicApiKey);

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

        if (bootstrapResponse.status === 401 && payloadSupportsEmailAuth(bootstrapPayload)) {
          clearInvalidPublicApiKeyState();
          setPublicAuthMode('email');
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
        const normalizedDevices = normalizeRemoteHeaderDevices(authPayload);
        setRemoteHeaderDevices(normalizedDevices);
        const explicitUrlDeviceId = getExplicitUrlDeviceId();
        const payloadDeviceId = getRemoteHeaderDeviceIdFromPayload(
          authPayload,
          explicitUrlDeviceId || remoteHeaderSelectedDeviceId
        );
        if (payloadDeviceId && !explicitUrlDeviceId) {
          setRemoteHeaderSelectedDeviceId(payloadDeviceId);
          setStoredRemoteWorkspaceDeviceId(payloadDeviceId);
          if (typeof window !== 'undefined') {
            const currentUrl = new URL(window.location.href);
            const params = currentUrl.searchParams;
            if (params.get('deviceId') !== payloadDeviceId) {
              params.set('deviceId', payloadDeviceId);
              window.history.replaceState(
                null,
                '',
                `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`
              );
            }
          }
        } else if (explicitUrlDeviceId) {
          setRemoteHeaderSelectedDeviceId(explicitUrlDeviceId);
          setStoredRemoteWorkspaceDeviceId(explicitUrlDeviceId);
        } else if (normalizedDevices.length > 0) {
          setStoredRemoteWorkspaceDeviceId(normalizedDevices[0].deviceId);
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

      if (isPublicChatMode && routeScope !== 'workspace' && activePublicApiKey) {
        const fastAuth = await authenticateWithPublicApiKey();
        if (fastAuth.ok) {
          return;
        }
      }

      const apiHeaders: Record<string, string> | undefined =
        routeScope === 'workspace'
          ? undefined
          : isPublicChatMode
            ? activePublicApiKey
              ? { 'x-api-key': activePublicApiKey }
              : undefined
            : { ...getRemoteUserAuthHeaders() };

      const response = await requestRuntimeApi({
        baseUrl: resolvedBaseUrl,
        endpoint: RuntimeApiEndpoint.CHECK_AUTH,
        params: {},
        query: buildRemoteWorkspaceAuthQuery({
          workspaceId: workspaceReferenceId,
          deviceId: remoteHeaderSelectedDeviceId,
          sessionId: null,
          loginToken,
          apiKey: null,
        }),
        context: routeScope === 'workspace' ? 'workspace' : isPublicChatMode ? routeScope : 'user',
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
      setLastAuthDebug({
        status: response.status,
        payload,
      });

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
        const fetchedUserEmail =
          routeScope === 'workspace' ? null : await fetchRemoteAuthenticatedAccountEmail();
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
        clearInvalidPublicApiKeyState();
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
        if (payloadSupportsEmailAuth(payload)) {
          clearInvalidPublicApiKeyState();
          setAuthenticatedAccountLabel(null);
          setAuthenticatedAccountSecondaryLabel(null);
          setAuthenticatedAccountUsesUserOauth(false);
          setError(null);
          setPublicAuthMode('email');
          setShowLoginDialog(true);
          setIsAuthenticated(false);
          return;
        }
        if (isPublicChatMode && activePublicApiKey) {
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
      setRemoteHeaderDevices([]);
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
      setRemoteHeaderDevices([]);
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
    requestedSessionOwnerToken,
    remoteRuntimeApiBasePath,
    routeScope,
    t,
    publicChatSessionId,
    remoteHeaderSelectedDeviceId,
    auditToken,
    loginToken,
    initialView,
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
  const effectiveRemoteAccountSecondaryLabel = workspaceHeaderLabel;
  const effectiveRemoteHeaderSelectedDeviceId =
    remoteHeaderSelectedDeviceId || remoteHeaderDevices[0]?.deviceId || null;
  const handleLoginSuccess = useCallback(
    (payload?: AuthSuccessPayload) => {
      if (payload?.authenticated === true) {
        if (payload.authMode === 'email') {
          clearPublicRuntimeApiKey();
          clearPublicApiKeyFromCurrentUrl();
        }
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
        setRemoteHeaderDevices(normalizeRemoteHeaderDevices(payload));
        const explicitUrlDeviceId = getExplicitUrlDeviceId();
        const nextDeviceId = getRemoteHeaderDeviceIdFromPayload(
          payload,
          explicitUrlDeviceId || remoteHeaderSelectedDeviceId
        );
        if (nextDeviceId && !explicitUrlDeviceId) {
          setRemoteHeaderSelectedDeviceId(nextDeviceId);
          setStoredRemoteWorkspaceDeviceId(nextDeviceId);
          if (typeof window !== 'undefined') {
            const currentUrl = new URL(window.location.href);
            const params = currentUrl.searchParams;
            if (params.get('deviceId') !== nextDeviceId) {
              params.set('deviceId', nextDeviceId);
              window.history.replaceState(
                null,
                '',
                `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`
              );
            }
          }
        } else if (explicitUrlDeviceId) {
          setRemoteHeaderSelectedDeviceId(explicitUrlDeviceId);
          setStoredRemoteWorkspaceDeviceId(explicitUrlDeviceId);
        }
        setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
        setAuthenticatedAccountLabel(accountState.label);
        setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
        setError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(false);
        setIsInitializing(true);
        void runAuthCheck();
        return;
      }

      setShowLoginDialog(false);
      void runAuthCheck();
    },
    [applyWorkspaceAccess, remoteHeaderSelectedDeviceId, runAuthCheck]
  );

  const handleAccountLogout = useCallback(async () => {
    await logoutRemoteAuthSession({
      sessionId: getPublicChatAuthSessionId() || requestedSessionId,
      includeUserOauth: authenticatedAccountUsesUserOauth,
    });
    setAuthenticatedAccountLabel(null);
    setAuthenticatedAccountSecondaryLabel(null);
    setAuthenticatedAccountUsesUserOauth(false);
    setRemoteHeaderSelectedDeviceId(null);
    setRemoteHeaderDevices([]);
    setIsAuthenticated(false);
    setError(null);
    setShowLoginDialog(true);
  }, [authenticatedAccountUsesUserOauth, requestedSessionId]);

  const navigateToRemoteSelection = useCallback((mutate: (url: URL) => void) => {
    if (typeof window === 'undefined') {
      return;
    }
    const nextUrl = new URL(window.location.href);
    mutate(nextUrl);
    nextUrl.searchParams.set('surface', 'new-chat');
    nextUrl.searchParams.delete('sessionId');
    nextUrl.searchParams.delete('agentId');
    nextUrl.searchParams.delete('publicChatSessionId');
    nextUrl.searchParams.delete('public_chat_session_id');
    nextUrl.searchParams.delete('sessionOwnerToken');
    nextUrl.searchParams.delete('auditToken');
    window.location.assign(`${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
  }, []);

  const handleRemoteHeaderDeviceSelect = useCallback(
    (nextDeviceId: string) => {
      const normalized = nextDeviceId.trim();
      if (!normalized || normalized === remoteHeaderSelectedDeviceId) {
        return;
      }
      setRemoteHeaderSelectedDeviceId(normalized);
      navigateToRemoteSelection(url => {
        url.searchParams.set('deviceId', normalized);
      });
    },
    [navigateToRemoteSelection, remoteHeaderSelectedDeviceId]
  );

  const handleRemoteHeaderWorkspaceSelect = useCallback(
    (nextWorkspaceId: string) => {
      const normalized = nextWorkspaceId.trim();
      if (!normalized || normalized === workspaceReferenceId) {
        return;
      }
      navigateToRemoteSelection(url => {
        url.searchParams.set('workspaceId', normalized);
      });
    },
    [navigateToRemoteSelection, workspaceReferenceId]
  );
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
      {localDevHostFrameSrc ? (
        <iframe
          id="aglit-local-remote-desktop-host-frame"
          aria-hidden="true"
          tabIndex={-1}
          src={localDevHostFrameSrc}
          style={{
            position: 'fixed',
            width: '1px',
            height: '1px',
            opacity: 0,
            pointerEvents: 'none',
            border: 0,
            left: '-9999px',
            top: '-9999px',
          }}
        />
      ) : null}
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
          remoteAuthenticated={isAuthenticated}
          remoteAuthResolved={true}
          remoteAccountLabel={authenticatedAccountLabel}
          remoteAccountSecondaryLabel={
            effectiveRemoteAccountSecondaryLabel ?? authenticatedAccountSecondaryLabel
          }
          onRemoteAccountLogout={handleAccountLogout}
          remoteHeaderDevices={remoteHeaderDevices}
          remoteHeaderSelectedDeviceId={effectiveRemoteHeaderSelectedDeviceId}
          onSelectRemoteHeaderDevice={handleRemoteHeaderDeviceSelect}
          onSelectRemoteHeaderWorkspace={handleRemoteHeaderWorkspaceSelect}
        />
      ) : null}
    </div>
  );
}
