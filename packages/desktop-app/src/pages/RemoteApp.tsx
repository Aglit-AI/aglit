/* eslint-disable max-lines */
import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

import {
  RuntimeApiEndpoint,
  buildWorkspaceReferenceIconPath,
  requestRuntimeApi,
} from '@aglit-ai/types';
import { Loader2, Smartphone } from 'lucide-react';

import App from '../App';
import analyticsService from '../analytics';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import {
  CompanyEmailLoginDialog,
  type CompanyEmailLoginSuccessPayload,
} from '../components/CompanyEmailLoginDialog';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import type { AglitWebsiteBranding } from '../components/aglit/aglitWorkspaceModel';
import {
  clearPublicChatAuthSessionId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  REMOTE_API_PREFIX,
  buildCanonicalRemoteDevicePath,
  buildRemoteAccessViewPath,
  getDesktopLocalPackageResourceUrl,
  getPublicRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  getScopedPackageResourceUrl,
  getStoredRemoteWorkspaceDeviceId,
  isRemoteAccessAuthReady,
  resolveRemoteRuntimeApiBaseUrl,
  resolveWorkspaceBrandingUrl,
  setStoredRemoteWorkspaceDeviceId,
} from '../config/api';
import { applyRemoteRuntimeWindowState, getRemoteRuntime } from '../config/remote-runtime';
import { getVanityBrandingForHostname } from '../config/vanityBranding';
import type { View } from '../stores/pageStore';
import {
  applyRemoteResolvedContextPayload,
  useRemoteResolvedContextStore,
} from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useSelectedWorkspaceStore } from '../stores/selectedWorkspaceStore';
import {
  detectMobileEmbed,
  hasMobileBridgeReady,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';
import { logoutRemoteAuthSession } from '../utils/remoteAuthSession';
import {
  buildRemoteAuthenticatedAccountState,
  fetchRemoteAuthenticatedAccountEmail,
} from '../utils/remoteAuthenticatedAccount';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import { buildRemoteWorkspaceAuthQuery } from '../utils/remoteWorkspaceAuthParams';
import { generateEncryptionKeyPair, storeEncryptionKeyPair } from '../utils/requestEncryption';
import { generateKeyPair, storeKeyPair } from '../utils/requestSigning';
import { RemoteDesktopPage } from './RemoteDesktopPage';
import { RemoteTerminalPage } from './RemoteTerminalPage';

const clearStaleRemoteWorkspaceSessionState = (): void => {
  clearRemoteSessionToken();
  clearRemoteSessionId();
  clearPublicChatAuthSessionId();
};

const shouldRetryRemoteAuthCheckWithoutSession = (payload: any): boolean => {
  const message =
    typeof payload?.message === 'string' ? payload.message.trim().toLowerCase() : null;
  const reason = typeof payload?.reason === 'string' ? payload.reason.trim().toLowerCase() : null;
  return message === 'authentication required' || reason === 'invalid_session';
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
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  bootstrapResources?: unknown;
}

interface RemoteWorkspaceBootstrapPayload {
  availableDevices?: Array<{
    deviceId?: unknown;
    deviceName?: unknown;
    platform?: unknown;
    specs?: unknown;
    isHealthy?: unknown;
    lastSeen?: unknown;
  }>;
  selectedDeviceId?: unknown;
  selectedDeviceName?: unknown;
  requiresEmail?: unknown;
}

const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';
const REMOTE_WORKSPACE_DEFAULT_TITLE = 'Aglit AI';
const REMOTE_WORKSPACE_DEFAULT_ICON_PATH = '/favicon.png';
const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
  'no_signing_key',
]);

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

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

const normalizeExplicitNonRootAgentId = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed === ROOT_AGENT_ID) {
    return null;
  }
  return trimmed;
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
  access: Pick<WorkspaceAccessPayload, 'workspaceId' | 'companyLogoUrl'>
): string | null => {
  const vanityBranding =
    typeof window !== 'undefined' ? getVanityBrandingForHostname(window.location.hostname) : null;
  const vanityLogo = firstMeaningfulLabel(vanityBranding?.companyLogoUrl);
  if (vanityLogo) {
    return vanityLogo;
  }
  if (!isRemoteAccessAuthReady()) {
    return null;
  }
  const rawLogo = firstMeaningfulLabel(access.companyLogoUrl);
  if (!rawLogo) {
    return null;
  }
  if (/^https?:\/\//i.test(rawLogo) || rawLogo.startsWith('/')) {
    return resolveWorkspaceBrandingUrl(rawLogo, access.workspaceId);
  }

  const workspaceId = access.workspaceId?.trim();
  if (!workspaceId) {
    return null;
  }

  const resourcePath = buildWorkspaceReferenceIconPath(workspaceId);
  return getRemoteRuntime().enabled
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
      companyLogoUrl: access?.companyLogoUrl,
    }) || REMOTE_WORKSPACE_DEFAULT_ICON_PATH;
  upsertDocumentLinkHref('icon', iconHref);
  upsertDocumentLinkHref('shortcut icon', iconHref);
  upsertDocumentLinkHref('apple-touch-icon', iconHref);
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

const getLocalVanityFallbackDeviceId = (): string | null => {
  return null;
};

const isLocalVanityRemoteWorkspaceHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return (
    hostname.endsWith('.localhost') ||
    (hostname.endsWith('.aglit.ai') && hostname !== 'app.aglit.ai')
  );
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

const parseWorkspaceIdFromScopedAgentId = (agentId: string | null | undefined): string | null => {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  if (!trimmed.startsWith('ws_')) {
    return null;
  }
  const separatorIndex = trimmed.indexOf('-');
  if (separatorIndex <= 3) {
    return null;
  }
  const workspaceId = trimmed.slice(3, separatorIndex).trim();
  return workspaceId.length > 0 ? workspaceId : null;
};

const getScopedAgentIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const agentId = new URLSearchParams(window.location.search).get('agentId');
  return typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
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

const normalizeRemoteHeaderDeviceName = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.toLowerCase().includes('linux')) {
    return 'Linux';
  }
  return trimmed;
};

const toRemoteHeaderDeviceLabel = (deviceId: string): string => {
  return deviceId.trim();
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
  const normalized: RemoteHeaderDeviceOption[] = devices
    .map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const deviceId = getPublicRemoteDeviceId(
        typeof (entry as { deviceId?: unknown }).deviceId === 'string'
          ? (entry as { deviceId: string }).deviceId.trim()
          : ''
      );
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
      const platform =
        (entry as { platform?: unknown }).platform === 'mac' ||
        (entry as { platform?: unknown }).platform === 'win' ||
        (entry as { platform?: unknown }).platform === 'linux'
          ? (entry as { platform: 'mac' | 'win' | 'linux' }).platform
          : undefined;
      const rawSpecs = (entry as { specs?: unknown }).specs;
      const specs =
        rawSpecs && typeof rawSpecs === 'object' && !Array.isArray(rawSpecs)
          ? (rawSpecs as RemoteHeaderDeviceOption['specs'])
          : undefined;
      const lastSeen =
        typeof (entry as { lastSeen?: unknown }).lastSeen === 'string'
          ? (entry as { lastSeen: string }).lastSeen.trim()
          : '';
      return {
        deviceId,
        deviceName,
        ...(platform ? { platform } : {}),
        ...(specs ? { specs } : {}),
        ...(typeof isHealthy === 'boolean' ? { isHealthy } : {}),
        ...(lastSeen ? { lastSeen } : {}),
      };
    })
    .filter((entry: RemoteHeaderDeviceOption | null): entry is RemoteHeaderDeviceOption => {
      return entry !== null;
    });
  const dedupedById = normalized.reduce(
    (acc: Map<string, RemoteHeaderDeviceOption>, device: RemoteHeaderDeviceOption) => {
      const existing = acc.get(device.deviceId);
      if (!existing) {
        acc.set(device.deviceId, device);
        return acc;
      }
      const existingHealthy = existing.isHealthy === true;
      const candidateHealthy = device.isHealthy === true;
      if (candidateHealthy !== existingHealthy) {
        if (candidateHealthy) {
          acc.set(device.deviceId, device);
        }
        return acc;
      }
      if (getRemoteHeaderDeviceTimestamp(device) >= getRemoteHeaderDeviceTimestamp(existing)) {
        acc.set(device.deviceId, device);
      }
      return acc;
    },
    new Map<string, RemoteHeaderDeviceOption>()
  );
  const deduped = Array.from(dedupedById.values());

  return [...deduped].sort((left, right) => {
    const leftHealthy = left.isHealthy === true;
    const rightHealthy = right.isHealthy === true;
    if (leftHealthy !== rightHealthy) {
      return leftHealthy ? -1 : 1;
    }
    return getRemoteHeaderDeviceTimestamp(right) - getRemoteHeaderDeviceTimestamp(left);
  });
};

const getRemoteHeaderDeviceIdFromPayload = (
  payload: any,
  preferredDeviceId: string | null
): string | null => {
  const normalizedPreferred = getPublicRemoteDeviceId(preferredDeviceId) || '';
  const normalizedSelectedDeviceId =
    getPublicRemoteDeviceId(
      typeof payload?.selectedDeviceId === 'string' ? payload.selectedDeviceId.trim() : ''
    ) || '';
  const normalizedDevices = normalizeRemoteHeaderDevices(payload);

  if (normalizedPreferred) {
    return normalizedPreferred;
  }
  if (normalizedSelectedDeviceId) {
    return normalizedSelectedDeviceId;
  }
  return normalizedDevices[0]?.deviceId ?? null;
};

const ensureSelectedRemoteHeaderDevice = (
  devices: readonly RemoteHeaderDeviceOption[],
  selectedDeviceId: string | null
): RemoteHeaderDeviceOption[] => {
  const normalizedSelectedDeviceId = selectedDeviceId?.trim() || '';
  if (!normalizedSelectedDeviceId) {
    return [...devices];
  }
  if (devices.some(device => device.deviceId === normalizedSelectedDeviceId)) {
    return [...devices];
  }
  return [
    {
      deviceId: normalizedSelectedDeviceId,
      deviceName: toRemoteHeaderDeviceLabel(normalizedSelectedDeviceId),
    },
    ...devices,
  ];
};

export function RemoteApp() {
  const { t } = useTypedTranslation();
  const location = useLocation();
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const setSessionInitAgentId = useRemoteRouteStore(state => state.setSessionInitAgentId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const requestedSessionId = useRemoteRouteStore(state => state.sessionId);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const clearRemoteResolvedContext = useRemoteResolvedContextStore(state => state.clearContext);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(
    state => state.setSelectedWorkspaceId
  );

  const shouldShowMobileAppHint = useMemo(() => detectMobileBrowser(), []);
  const injectedRemoteBootstrap = useMemo(() => readInjectedRemoteWorkspaceBootstrap(), []);
  const scopedAgentIdFromUrl = useMemo(() => getScopedAgentIdFromUrl(), [location.search]);
  const scopedWorkspaceIdFromAgent = useMemo(
    () => parseWorkspaceIdFromScopedAgentId(scopedAgentIdFromUrl),
    [scopedAgentIdFromUrl]
  );
  const isCanonicalDeviceSurface =
    (routeView === 'computer' || routeView === 'terminal') &&
    typeof location.pathname === 'string' &&
    /^\/devices\/[^/]+(?:\/workspaces\/[^/]+)?\/(computer|terminal)\/?$/.test(location.pathname);
  const runtimeWorkspaceId = getRemoteRuntime().workspaceId;
  const workspaceReferenceId =
    isCanonicalDeviceSurface && detectMobileEmbed()
      ? null
      : (routeWorkspaceId ?? scopedWorkspaceIdFromAgent ?? runtimeWorkspaceId);
  const explicitRouteAgentId = normalizeExplicitNonRootAgentId(routeAgentId);
  const explicitScopedAgentId = normalizeExplicitNonRootAgentId(scopedAgentIdFromUrl);
  const explicitWorkspaceAssistantAgentId = normalizeExplicitNonRootAgentId(
    remoteResolvedContext?.resolvedAgentId
  );
  const resolvedSessionInitAgentId =
    firstMeaningfulLabel(
      explicitRouteAgentId,
      explicitScopedAgentId,
      explicitWorkspaceAssistantAgentId
    ) ||
    (workspaceReferenceId ? null : ROOT_AGENT_ID);
  const deviceId = routeDeviceId;
  const initialView = routeView as View;
  const localVanityFallbackDeviceId = useMemo(() => getLocalVanityFallbackDeviceId(), []);
  const localVanityRemoteWorkspaceHost = useMemo(() => isLocalVanityRemoteWorkspaceHost(), []);

  const [isInitializing, setIsInitializing] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [authenticatedAccountLabel, setAuthenticatedAccountLabel] = useState<string | null>(null);
  const [authenticatedAccountSecondaryLabel, setAuthenticatedAccountSecondaryLabel] = useState<
    string | null
  >(null);
  const [authenticatedAccountUsesUserOauth, setAuthenticatedAccountUsesUserOauth] = useState(false);
  const [remoteHeaderDevices, setRemoteHeaderDevices] = useState<RemoteHeaderDeviceOption[]>(() =>
    normalizeRemoteHeaderDevices(injectedRemoteBootstrap)
  );
  const isMobileEmbed = detectMobileEmbed();
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => hasMobileBridgeReady());
  const [mobileAuthBootstrapReady, setMobileAuthBootstrapReady] = useState(
    () => !isMobileEmbed || hasMobileRemoteAuthMaterial()
  );
  const [remoteHeaderSelectedDeviceId, setRemoteHeaderSelectedDeviceId] = useState<string | null>(
    getRemoteHeaderDeviceIdFromPayload(
      injectedRemoteBootstrap,
      deviceId || getStoredRemoteWorkspaceDeviceId() || localVanityFallbackDeviceId
    ) ||
      deviceId ||
      getStoredRemoteWorkspaceDeviceId() ||
      localVanityFallbackDeviceId ||
      null
  );
  const [error, setError] = useState<string | null>(null);
  const remoteApiBasePath = getRemoteRuntime().apiBasePath || REMOTE_API_PREFIX;
  const canOptimisticallyRenderMobileRemoteApp =
    isMobileEmbed && mobileBridgeReady && mobileAuthBootstrapReady && hasMobileRemoteAuthMaterial();

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: workspaceReferenceId,
      apiBasePath: remoteApiBasePath,
      pageBasePath: remoteApiBasePath.replace(/\/api$/, ''),
      apiBaseUrl: resolveRemoteRuntimeApiBaseUrl(remoteApiBasePath),
      authReady: isAuthenticated && !isInitializing,
    });
  }, [isAuthenticated, isInitializing, remoteApiBasePath, workspaceReferenceId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    applyRemoteResolvedContextPayload((window as any).__AGLIT_REMOTE_CONTEXT__ ?? null);
    applyRemoteWorkspaceDocumentBranding(remoteResolvedContext);
  }, [remoteResolvedContext]);

  useEffect(() => {
    applyRemoteWorkspaceDocumentBranding(remoteResolvedContext);
  }, [remoteResolvedContext]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileBridgeReady(true);
      return;
    }
    if (!isMobileEmbed) {
      setMobileBridgeReady(true);
      return;
    }
    if (hasMobileBridgeReady()) {
      setMobileBridgeReady(true);
      return;
    }

    const handleReady = () => {
      setMobileBridgeReady(true);
    };
    window.addEventListener('aglitMobileBridgeReady', handleReady);

    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleReady);
    };
  }, [isMobileEmbed]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileAuthBootstrapReady(true);
      return;
    }
    if (!isMobileEmbed) {
      setMobileAuthBootstrapReady(true);
      return;
    }
    if (hasMobileRemoteAuthMaterial()) {
      setMobileAuthBootstrapReady(true);
      return;
    }

    let cancelled = false;
    const complete = (ready: boolean) => {
      if (!cancelled) {
        setMobileAuthBootstrapReady(ready);
      }
    };
    const check = () => {
      if (hasMobileRemoteAuthMaterial()) {
        complete(true);
      }
    };

    const interval = window.setInterval(check, 100);
    window.addEventListener('aglitMobileBridgeReady', check);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', check);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('aglitMobileBridgeReady', check);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', check);
    };
  }, [isMobileEmbed]);

  useEffect(() => {
    const bootstrapDevices = normalizeRemoteHeaderDevices(injectedRemoteBootstrap);
    if (bootstrapDevices.length > 0) {
      setRemoteHeaderDevices(bootstrapDevices);
    }
    const bootstrapDeviceId = getRemoteHeaderDeviceIdFromPayload(
      injectedRemoteBootstrap,
      remoteHeaderSelectedDeviceId || deviceId
    );
    if (bootstrapDeviceId) {
      setRemoteHeaderSelectedDeviceId(bootstrapDeviceId);
      setStoredRemoteWorkspaceDeviceId(bootstrapDeviceId);
    }
  }, [deviceId, injectedRemoteBootstrap, remoteHeaderSelectedDeviceId]);

  useEffect(() => {
    if (
      isCanonicalDeviceSurface ||
      !workspaceReferenceId ||
      !remoteHeaderSelectedDeviceId ||
      !isAuthenticated ||
      typeof window === 'undefined'
    ) {
      return;
    }
    if (routeView === 'chat' && !requestedSessionId && !getRemoteSessionToken() && !getRemoteSessionId()) {
      return;
    }
    const nextPath = buildRemoteAccessViewPath(remoteHeaderSelectedDeviceId, workspaceReferenceId, {
      page: routeView,
      sessionId: requestedSessionId,
    });
    if (window.location.pathname !== nextPath) {
      replaceRoute({
        deviceId: remoteHeaderSelectedDeviceId,
        workspaceId: workspaceReferenceId,
        view: routeView,
        sessionId: requestedSessionId,
      });
    }
  }, [
    remoteHeaderSelectedDeviceId,
    replaceRoute,
    routeView,
    requestedSessionId,
    workspaceReferenceId,
    isCanonicalDeviceSurface,
    isAuthenticated,
  ]);

  const runAuthCheck = useCallback(async () => {
    const effectiveDeviceId =
      remoteHeaderSelectedDeviceId ||
      getStoredRemoteWorkspaceDeviceId() ||
      localVanityFallbackDeviceId;
    if (!effectiveDeviceId && !localVanityRemoteWorkspaceHost) {
      setIsInitializing(false);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError('Unable to validate remote workspace access.');
      return;
    }

    try {
      setIsInitializing(true);
      const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
        const headers: Record<string, string> = {
          ...getRemoteUserAuthHeaders(),
          'X-Requested-With': 'XMLHttpRequest',
        };
        const clientInstanceId = getRemoteSessionClientId();
        if (clientInstanceId) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }
        if (includeRemoteSessionToken) {
          const existingRemoteSessionToken = getRemoteSessionToken();
          if (existingRemoteSessionToken) {
            headers['X-Aglit-Remote-Session'] = existingRemoteSessionToken;
          }
        }

        const response = await requestRuntimeApi({
          baseUrl: typeof window !== 'undefined' ? window.location.origin : '',
          endpoint: RuntimeApiEndpoint.CHECK_AUTH,
          params: {},
          query: buildRemoteWorkspaceAuthQuery({
            workspaceId: workspaceReferenceId,
            deviceId: effectiveDeviceId,
            loginToken: null,
          }),
          context: 'remote',
          headers,
          credentials: 'include',
        });

        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        return { response, payload };
      };

      let { response, payload } = await runCheckAuthRequest(true);
      if (
        getRemoteSessionToken() &&
        !response.ok &&
        shouldRetryRemoteAuthCheckWithoutSession(payload)
      ) {
        clearStaleRemoteWorkspaceSessionState();
        ({ response, payload } = await runCheckAuthRequest(false));
      }

      const resolvedContext = applyRemoteResolvedContextPayload(payload);

      const normalizedDevices = normalizeRemoteHeaderDevices(payload);
      if (normalizedDevices.length > 0) {
        setRemoteHeaderDevices(normalizedDevices);
      }

      const payloadDeviceId = getRemoteHeaderDeviceIdFromPayload(payload, effectiveDeviceId);
      if (payloadDeviceId) {
        setRemoteHeaderSelectedDeviceId(payloadDeviceId);
        setStoredRemoteWorkspaceDeviceId(payloadDeviceId);
      }

      if (response.ok && payload?.authenticated === true) {
        const resolvedWorkspaceId =
          typeof resolvedContext?.workspaceId === 'string' &&
          resolvedContext.workspaceId.trim().length > 0
            ? resolvedContext.workspaceId.trim()
            : null;
        if (
          localVanityRemoteWorkspaceHost &&
          resolvedWorkspaceId &&
          resolvedWorkspaceId !== workspaceReferenceId &&
          routeView !== 'computer' &&
          routeView !== 'terminal'
        ) {
          replaceRoute({
            deviceId: payloadDeviceId || effectiveDeviceId,
            workspaceId: resolvedWorkspaceId,
            view: routeView,
            sessionId: requestedSessionId,
          });
        }

        let bootstrap = await applyRemoteSessionBootstrapPayload(payload, {
          logPrefix: '[RemoteApp]',
          persistChatAuthSession: true,
        });
        if (!bootstrap.sessionId || !bootstrap.sessionToken) {
          const signingKeyPair = await generateKeyPair().catch(error => {
            console.warn('[RemoteApp] Failed to generate signing keypair:', error);
            return null;
          });
          const encryptionKeyPair = await generateEncryptionKeyPair().catch(error => {
            console.warn('[RemoteApp] Failed to generate encryption keypair:', error);
            return null;
          });

          const authenticateHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            ...getRemoteUserAuthHeaders(),
            'X-Requested-With': 'XMLHttpRequest',
          };
          const authenticateClientInstanceId = getRemoteSessionClientId();
          if (authenticateClientInstanceId) {
            authenticateHeaders['X-Aglit-Client-Instance'] = authenticateClientInstanceId;
          }
          const existingToken = getRemoteSessionToken();
          if (existingToken) {
            authenticateHeaders['X-Aglit-Remote-Session'] = existingToken;
          }

          const authenticateResponse = await requestRuntimeApi({
            baseUrl: typeof window !== 'undefined' ? window.location.origin : '',
            endpoint: RuntimeApiEndpoint.AUTHENTICATE,
            params: {},
            query: buildRemoteWorkspaceAuthQuery({
              workspaceId: resolvedWorkspaceId || workspaceReferenceId,
              deviceId: payloadDeviceId || effectiveDeviceId || undefined,
              loginToken: null,
            }),
            context: 'remote',
            headers: authenticateHeaders,
            body: {
              clientInstanceId: authenticateClientInstanceId,
              signingPublicKey: signingKeyPair?.publicKeyBase64,
              signingKeyAlgorithm: signingKeyPair?.algorithm,
              encryptionPublicKey: encryptionKeyPair?.publicKeyBase64,
              ...(resolvedWorkspaceId || workspaceReferenceId
                ? { workspaceId: resolvedWorkspaceId || workspaceReferenceId }
                : {}),
              ...(payloadDeviceId || effectiveDeviceId
                ? { deviceId: payloadDeviceId || effectiveDeviceId }
                : {}),
            },
            credentials: 'include',
          });

          let authenticatePayload: any = null;
          try {
            authenticatePayload = await authenticateResponse.json();
          } catch {
            authenticatePayload = null;
          }

          if (authenticateResponse.ok && authenticatePayload?.authenticated === true) {
            bootstrap = await applyRemoteSessionBootstrapPayload(authenticatePayload, {
              logPrefix: '[RemoteApp]',
              persistChatAuthSession: true,
            });
            const authenticatedEmail =
              bootstrap.authenticatedEmail ??
              (typeof authenticatePayload?.authenticatedEmail === 'string'
                ? authenticatePayload.authenticatedEmail.trim().toLowerCase()
                : null);

            if (signingKeyPair && authenticatedEmail) {
              await storeKeyPair(
                authenticatedEmail,
                signingKeyPair.privateKey,
                signingKeyPair.publicKeyBase64,
                signingKeyPair.algorithm
              ).catch(error =>
                console.warn('[RemoteApp] Failed to store signing keypair:', error)
              );
            }

            if (
              encryptionKeyPair &&
              authenticatedEmail &&
              bootstrap.serverEncryptionPublicKey
            ) {
              await storeEncryptionKeyPair(
                authenticatedEmail,
                encryptionKeyPair.privateKey,
                encryptionKeyPair.publicKeyBase64,
                {
                  serverPublicKeyBase64: bootstrap.serverEncryptionPublicKey,
                }
              ).catch(error =>
                console.warn('[RemoteApp] Failed to store encryption keypair:', error)
              );
            }
          }
        }

        const canonicalWorkspaceId = resolvedWorkspaceId || workspaceReferenceId;
        const canonicalDeviceId = payloadDeviceId || effectiveDeviceId;
        if (
          routeView === 'new-chat' &&
          bootstrap.sessionId &&
          canonicalWorkspaceId &&
          canonicalDeviceId
        ) {
          replaceRoute({
            deviceId: canonicalDeviceId,
            workspaceId: canonicalWorkspaceId,
            view: 'chat',
            sessionId: bootstrap.sessionId,
          });
        }

        const fetchedUserEmail = await fetchRemoteAuthenticatedAccountEmail();
        const accountState = buildRemoteAuthenticatedAccountState({
          authenticatedEmail: payload?.authenticatedEmail,
          fetchedUserEmail,
        });
        setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
        setAuthenticatedAccountLabel(accountState.label);
        setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
        setError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(true);
        return;
      }

      if (response.status === 401) {
        clearStaleRemoteWorkspaceSessionState();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        setShowLoginDialog(true);
        setIsAuthenticated(false);
        return;
      }

      const reason = readTrimmedString(payload?.reason);
      const requiresTwoFactor =
        payload?.requiresTwoFactor === true ||
        payload?.requiresEmail === true ||
        (reason !== null && REMOTE_SESSION_SETUP_REASONS.has(reason));
      if (response.ok && requiresTwoFactor) {
        clearStaleRemoteWorkspaceSessionState();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        setShowLoginDialog(true);
        setIsAuthenticated(false);
        return;
      }

      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      clearStaleRemoteWorkspaceSessionState();
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote workspace access.'
      );
    } catch (authError) {
      console.error('[RemoteApp] Auth check failed:', authError);
      clearStaleRemoteWorkspaceSessionState();
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError('Unable to validate remote access. Please sign in again.');
    } finally {
      setIsInitializing(false);
    }
  }, [
    clearRemoteResolvedContext,
    localVanityRemoteWorkspaceHost,
    localVanityFallbackDeviceId,
    replaceRoute,
    remoteApiBasePath,
    remoteHeaderSelectedDeviceId,
    routeView,
    requestedSessionId,
    t,
    workspaceReferenceId,
  ]);

  useEffect(() => {
    if (isMobileEmbed && (!mobileBridgeReady || !mobileAuthBootstrapReady)) {
      return;
    }
    void runAuthCheck();
  }, [isMobileEmbed, mobileAuthBootstrapReady, mobileBridgeReady, runAuthCheck]);

  useEffect(() => {
    return () => {
      clearRemoteResolvedContext();
    };
  }, [clearRemoteResolvedContext]);

  useEffect(() => {
    if (isAuthenticated && workspaceReferenceId) {
      setSelectedWorkspaceId(workspaceReferenceId);
    }
  }, [isAuthenticated, setSelectedWorkspaceId, workspaceReferenceId]);

  useEffect(() => {
    setSessionInitAgentId(resolvedSessionInitAgentId);
  }, [resolvedSessionInitAgentId, setSessionInitAgentId]);

  useEffect(() => {
    if (!workspaceReferenceId) {
      clearRemoteResolvedContext();
    }
  }, [clearRemoteResolvedContext, workspaceReferenceId]);

  const workspaceHeaderLabel = useMemo(() => {
    const label = firstMeaningfulLabel(
      remoteResolvedContext?.displayName,
      remoteResolvedContext?.companyName,
      remoteResolvedContext?.organizationName,
      remoteResolvedContext?.teamName,
      remoteResolvedContext?.slug
    );
    return label ? `${label} Workspace` : null;
  }, [remoteResolvedContext]);

  const effectiveRemoteHeaderDevices = useMemo(
    () =>
      ensureSelectedRemoteHeaderDevice(
        remoteHeaderDevices,
        remoteHeaderSelectedDeviceId || deviceId
      ),
    [deviceId, remoteHeaderDevices, remoteHeaderSelectedDeviceId]
  );
  const effectiveRemoteHeaderSelectedDeviceId =
    remoteHeaderSelectedDeviceId || effectiveRemoteHeaderDevices[0]?.deviceId || null;

  const handleLoginSuccess = useCallback(
    (payload?: CompanyEmailLoginSuccessPayload) => {
      const nextWorkspaceId =
        typeof payload?.workspaceId === 'string' && payload.workspaceId.trim().length > 0
          ? payload.workspaceId.trim()
          : workspaceReferenceId;
      if (payload) {
        applyRemoteResolvedContextPayload(payload);
        applyRemoteWorkspaceDocumentBranding(payload);
      }
      const nextDeviceId = getRemoteHeaderDeviceIdFromPayload(
        payload,
        remoteHeaderSelectedDeviceId || deviceId
      );
      if (nextDeviceId) {
        setRemoteHeaderSelectedDeviceId(nextDeviceId);
        setStoredRemoteWorkspaceDeviceId(nextDeviceId);
      }
      if (nextWorkspaceId && nextDeviceId) {
        replaceRoute({
          deviceId: nextDeviceId,
          workspaceId: nextWorkspaceId,
          view: routeView === 'home' ? 'new-chat' : routeView,
          sessionId: requestedSessionId,
        });
      }
      setShowLoginDialog(false);
      setIsAuthenticated(false);
      setIsInitializing(true);
      void runAuthCheck();
    },
    [
      deviceId,
      remoteHeaderSelectedDeviceId,
      replaceRoute,
      requestedSessionId,
      routeView,
      runAuthCheck,
      workspaceReferenceId,
    ]
  );

  const handleAccountLogout = useCallback(async () => {
    await logoutRemoteAuthSession({
      sessionId: requestedSessionId,
      includeUserOauth: authenticatedAccountUsesUserOauth,
    });
    setAuthenticatedAccountLabel(null);
    setAuthenticatedAccountSecondaryLabel(null);
    setAuthenticatedAccountUsesUserOauth(false);
    setIsAuthenticated(false);
    setError(null);
    setShowLoginDialog(true);
  }, [authenticatedAccountUsesUserOauth, requestedSessionId]);

  const handleRemoteHeaderDeviceSelect = useCallback(
    (nextDeviceId: string) => {
      const normalized = nextDeviceId.trim();
      if (!normalized || normalized === remoteHeaderSelectedDeviceId) {
        return;
      }
      setRemoteHeaderSelectedDeviceId(normalized);
      setStoredRemoteWorkspaceDeviceId(normalized);
      if (!workspaceReferenceId) {
        if (typeof window !== 'undefined') {
          window.history.replaceState({}, '', buildCanonicalRemoteDevicePath(normalized));
          window.dispatchEvent(
            new CustomEvent('aglit:remote-url-changed', {
              detail: { href: window.location.href, replace: true },
            })
          );
        }
        return;
      }
      replaceRoute({
        deviceId: normalized,
        workspaceId: workspaceReferenceId,
        view: 'new-chat',
        sessionId: null,
      });
    },
    [remoteHeaderSelectedDeviceId, replaceRoute, workspaceReferenceId]
  );

  const handleRemoteHeaderWorkspaceSelect = useCallback(
    (nextWorkspaceId: string) => {
      const normalized = nextWorkspaceId.trim();
      if (!normalized || normalized === workspaceReferenceId || !remoteHeaderSelectedDeviceId) {
        return;
      }
      replaceRoute({
        deviceId: remoteHeaderSelectedDeviceId,
        workspaceId: normalized,
        view: 'new-chat',
        sessionId: null,
      });
    },
    [remoteHeaderSelectedDeviceId, replaceRoute, workspaceReferenceId]
  );

  const handleMobileAppDownloadClick = useCallback((platform: 'ios' | 'android') => {
    analyticsService.trackEvent('download_click', {
      platform,
      surface: 'remote_workspace_page',
      asset_type: 'mobile_app',
    });
  }, []);

  if (isCanonicalDeviceSurface && routeView === 'computer') {
    return <RemoteDesktopPage />;
  }

  if (isCanonicalDeviceSurface && routeView === 'terminal') {
    return <RemoteTerminalPage />;
  }

  if (error && !showLoginDialog) {
    return (
      <div className="safe-area-container flex min-h-screen w-full items-center justify-center bg-slate-950 px-6 text-slate-100">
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
      {shouldShowMobileAppHint && !showLoginDialog ? (
        <MobileAppDownloadHint
          bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
          downloadAppLabel={t('home.anywhereAccess.downloadApp')}
          downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
          orLabel={t('home.anywhereAccess.or')}
          onDownloadClick={handleMobileAppDownloadClick}
        />
      ) : null}
      <CompanyEmailLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />
      {isInitializing && !isAuthenticated && !canOptimisticallyRenderMobileRemoteApp ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
            <p className="text-sm">Loading...</p>
          </div>
        </div>
      ) : isAuthenticated || canOptimisticallyRenderMobileRemoteApp ? (
        <App
          remoteScoped={true}
          initialView={initialView}
          remoteAuthenticated={isAuthenticated || canOptimisticallyRenderMobileRemoteApp}
          remoteAuthResolved={true}
          remoteAccountLabel={authenticatedAccountLabel}
          remoteAccountSecondaryLabel={workspaceHeaderLabel ?? authenticatedAccountSecondaryLabel}
          onRemoteAccountLogout={handleAccountLogout}
          remoteHeaderDevices={effectiveRemoteHeaderDevices}
          remoteHeaderSelectedDeviceId={effectiveRemoteHeaderSelectedDeviceId}
          onSelectRemoteHeaderDevice={handleRemoteHeaderDeviceSelect}
          onSelectRemoteHeaderWorkspace={handleRemoteHeaderWorkspaceSelect}
        />
      ) : null}
    </div>
  );
}
