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
import {
  CompanyEmailLoginDialog,
  type CompanyEmailLoginSuccessPayload,
} from '../components/CompanyEmailLoginDialog';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import type { AglitWebsiteBranding } from '../components/aglit/aglitWorkspaceModel';
import {
  REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
  buildCanonicalRemoteDevicePath,
  buildCanonicalRemoteWorkspaceViewPath,
  getDesktopLocalPackageResourceUrl,
  getPublicRemoteDeviceId,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteWorkspaceIdFromLocation,
  getRemoteWorkspaceRouteState,
  getScopedPackageResourceUrl,
  getStoredRemoteWorkspaceDeviceId,
  isRemoteWorkspaceAuthReady,
  resolveRemoteRuntimeApiBaseUrl,
  resolveWorkspaceBrandingUrl,
  setDesktopDirectUrl,
  setStoredRemoteWorkspaceDeviceId,
} from '../config/api';
import { applyRemoteRuntimeWindowState, getRemoteRuntime } from '../config/remote-runtime';
import type { View } from '../stores/pageStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useSelectedWorkspaceStore } from '../stores/selectedWorkspaceStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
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
      documentIconUrl: access?.documentIconUrl,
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
  return hostname.endsWith('.localhost');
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

const getInitialRemoteViewFromUrl = (): View => {
  if (typeof window === 'undefined') {
    return 'new-chat';
  }
  const routeState = getRemoteWorkspaceRouteState(window.location.pathname);
  if (routeState.sessionId) {
    return 'chat';
  }
  if (routeState.page === 'home') {
    return 'home';
  }
  if (routeState.page === 'computer') {
    return 'computer';
  }
  if (routeState.page === 'terminal') {
    return 'terminal';
  }
  return 'new-chat';
};

const getCanonicalRemoteView = (
  view: View
): 'new-chat' | 'home' | 'chat' | 'computer' | 'terminal' => {
  if (view === 'chat' || view === 'home' || view === 'computer' || view === 'terminal') {
    return view;
  }
  return 'new-chat';
};

const getSessionIdFromUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return getRemoteWorkspaceRouteState(window.location.pathname).sessionId;
};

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
  const normalizedSelectedDeviceId =
    getPublicRemoteDeviceId(
      typeof payload?.selectedDeviceId === 'string' ? payload.selectedDeviceId.trim() : ''
    ) || '';
  const normalizedPreferred = typeof preferredDeviceId === 'string' ? preferredDeviceId.trim() : '';
  const normalizedDevices = normalizeRemoteHeaderDevices(payload);

  if (normalizedSelectedDeviceId) {
    return normalizedSelectedDeviceId;
  }
  if (
    normalizedPreferred &&
    normalizedDevices.some(device => device.deviceId === normalizedPreferred)
  ) {
    return normalizedPreferred;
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

export function RemoteAppPage() {
  const { t } = useTypedTranslation();
  const location = useLocation();
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const setActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.setActiveAccess);
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);

  const shouldShowMobileAppHint = useMemo(() => detectMobileBrowser(), []);
  const injectedRemoteBootstrap = useMemo(() => readInjectedRemoteWorkspaceBootstrap(), []);
  const initialView = useMemo(() => getInitialRemoteViewFromUrl(), []);
  const canonicalRemoteView = useMemo(() => getCanonicalRemoteView(initialView), [initialView]);
  const scopedAgentIdFromUrl = useMemo(() => getScopedAgentIdFromUrl(), [location.search]);
  const scopedWorkspaceIdFromAgent = useMemo(
    () => parseWorkspaceIdFromScopedAgentId(scopedAgentIdFromUrl),
    [scopedAgentIdFromUrl]
  );
  const workspaceReferenceId =
    getRemoteWorkspaceIdFromLocation() ??
    scopedWorkspaceIdFromAgent ??
    getRemoteRuntime().workspaceId;
  const deviceId = useMemo(() => getRemoteDeviceId(), [location.pathname, location.search]);
  const localVanityFallbackDeviceId = useMemo(() => getLocalVanityFallbackDeviceId(), []);
  const localVanityRemoteWorkspaceHost = useMemo(() => isLocalVanityRemoteWorkspaceHost(), []);
  const requestedSessionId = useMemo(() => getSessionIdFromUrl(), [location.pathname]);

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
  const remoteApiBasePath = getRemoteRuntime().apiBasePath || REMOTE_WORKSPACE_RUNTIME_API_PREFIX;

  const applyWorkspaceAccess = useCallback(
    (value: unknown) => {
      if (!value || typeof value !== 'object') {
        clearActiveWorkspaceAccess();
        return;
      }
      const payload = value as Partial<WorkspaceAccessPayload>;
      const nextWorkspaceId =
        typeof payload.workspaceId === 'string' ? payload.workspaceId.trim() : '';
      const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
      if (!nextWorkspaceId || !slug) {
        clearActiveWorkspaceAccess();
        return;
      }
      setActiveWorkspaceAccess({
        workspaceId: nextWorkspaceId,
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
        bootstrapResources: payload.bootstrapResources,
      });
      setSelectedWorkspaceId(nextWorkspaceId);
    },
    [clearActiveWorkspaceAccess, setActiveWorkspaceAccess, setSelectedWorkspaceId]
  );

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: workspaceReferenceId,
      apiBasePath: remoteApiBasePath,
      pageBasePath: remoteApiBasePath.replace(/\/api$/, ''),
      apiBaseUrl: resolveRemoteRuntimeApiBaseUrl(remoteApiBasePath),
      authReady: isAuthenticated && !isInitializing,
    });
    if (typeof window !== 'undefined') {
      (window as any).__AGLIT_WORKSPACE_AUTH_READY__ = isAuthenticated && !isInitializing;
    }
  }, [isAuthenticated, isInitializing, remoteApiBasePath, workspaceReferenceId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const injectedAccess = ((window as any).__AGLIT_ACCESS__ ??
      null) as Partial<WorkspaceAccessPayload> | null;
    if (injectedAccess && typeof injectedAccess === 'object') {
      applyWorkspaceAccess(injectedAccess);
    }
    applyRemoteWorkspaceDocumentBranding(injectedAccess);
  }, [applyWorkspaceAccess]);

  useEffect(() => {
    applyRemoteWorkspaceDocumentBranding(activeWorkspaceAccess);
  }, [activeWorkspaceAccess]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    if (!url.searchParams.has('sessionId')) {
      return;
    }
    url.searchParams.delete('sessionId');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    window.dispatchEvent(
      new CustomEvent('aglit:remote-url-changed', {
        detail: {
          href: window.location.href,
          replace: true,
        },
      })
    );
  }, []);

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
    const timeout = window.setTimeout(() => {
      console.warn('[RemoteAppPage] Mobile bridge ready timeout; continuing auth bootstrap');
      setMobileBridgeReady(true);
    }, 1500);

    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleReady);
      window.clearTimeout(timeout);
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
    const timeout = window.setTimeout(() => {
      console.warn('[RemoteAppPage] Mobile auth material timeout; continuing auth bootstrap');
      complete(true);
    }, 1500);
    window.addEventListener('aglitMobileBridgeReady', check);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', check);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.clearTimeout(timeout);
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
    if (!workspaceReferenceId || !remoteHeaderSelectedDeviceId || typeof window === 'undefined') {
      return;
    }
    const nextPath = buildCanonicalRemoteWorkspaceViewPath(
      remoteHeaderSelectedDeviceId,
      workspaceReferenceId,
      {
        page: canonicalRemoteView,
        sessionId: requestedSessionId,
      }
    );
    if (window.location.pathname !== nextPath) {
      replaceRoute({
        deviceId: remoteHeaderSelectedDeviceId,
        workspaceId: workspaceReferenceId,
        view: canonicalRemoteView,
        sessionId: requestedSessionId,
      });
    }
  }, [
    canonicalRemoteView,
    remoteHeaderSelectedDeviceId,
    replaceRoute,
    requestedSessionId,
    workspaceReferenceId,
  ]);

  const runAuthCheck = useCallback(async () => {
    const effectiveDeviceId =
      remoteHeaderSelectedDeviceId ||
      getStoredRemoteWorkspaceDeviceId() ||
      localVanityFallbackDeviceId;
    if (!effectiveDeviceId) {
      setIsInitializing(false);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError('Unable to validate remote workspace access.');
      return;
    }

    if (!workspaceReferenceId && !localVanityRemoteWorkspaceHost) {
      clearActiveWorkspaceAccess();
      setIsInitializing(false);
      setIsAuthenticated(true);
      setShowLoginDialog(false);
      setError(null);
      return;
    }

    try {
      setIsInitializing(true);
      const response = await requestRuntimeApi({
        baseUrl: resolveRemoteRuntimeApiBaseUrl(remoteApiBasePath),
        endpoint: RuntimeApiEndpoint.CHECK_AUTH,
        params: {},
        query: buildRemoteWorkspaceAuthQuery({
          workspaceId: workspaceReferenceId,
          deviceId: effectiveDeviceId,
          sessionId: null,
          loginToken: null,
        }),
        context: 'remote',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          'X-Aglit-Client-Instance': getRemoteSessionClientId(),
        },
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
          typeof payload?.aglitAccess?.workspaceId === 'string' &&
          payload.aglitAccess.workspaceId.trim().length > 0
            ? payload.aglitAccess.workspaceId.trim()
            : null;
        if (
          localVanityRemoteWorkspaceHost &&
          resolvedWorkspaceId &&
          resolvedWorkspaceId !== workspaceReferenceId &&
          canonicalRemoteView !== 'computer' &&
          canonicalRemoteView !== 'terminal'
        ) {
          replaceRoute({
            deviceId: payloadDeviceId || effectiveDeviceId,
            workspaceId: resolvedWorkspaceId,
            view: canonicalRemoteView,
            sessionId: requestedSessionId,
          });
        }

        await applyRemoteSessionBootstrapPayload(payload, {
          logPrefix: '[RemoteAppPage]',
        });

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
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote workspace access.'
      );
    } catch (authError) {
      console.error('[RemoteAppPage] Auth check failed:', authError);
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
    applyWorkspaceAccess,
    canonicalRemoteView,
    clearActiveWorkspaceAccess,
    localVanityRemoteWorkspaceHost,
    localVanityFallbackDeviceId,
    replaceRoute,
    remoteApiBasePath,
    remoteHeaderSelectedDeviceId,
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
      clearActiveWorkspaceAccess();
    };
  }, [clearActiveWorkspaceAccess]);

  useEffect(() => {
    if (isAuthenticated && workspaceReferenceId) {
      setSelectedWorkspaceId(workspaceReferenceId);
    }
  }, [isAuthenticated, setSelectedWorkspaceId, workspaceReferenceId]);

  useEffect(() => {
    if (!workspaceReferenceId) {
      clearActiveWorkspaceAccess();
    }
  }, [clearActiveWorkspaceAccess, workspaceReferenceId]);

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
      if (payload?.aglitAccess) {
        applyWorkspaceAccess(payload.aglitAccess);
        applyRemoteWorkspaceDocumentBranding(payload.aglitAccess);
      }
      const nextDeviceId = getRemoteHeaderDeviceIdFromPayload(
        payload,
        remoteHeaderSelectedDeviceId || deviceId
      );
      if (nextDeviceId) {
        setRemoteHeaderSelectedDeviceId(nextDeviceId);
        setStoredRemoteWorkspaceDeviceId(nextDeviceId);
      }
      setShowLoginDialog(false);
      setIsAuthenticated(false);
      setIsInitializing(true);
      void runAuthCheck();
    },
    [applyWorkspaceAccess, deviceId, remoteHeaderSelectedDeviceId, runAuthCheck]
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
      {typeof import.meta !== 'undefined' && import.meta.env?.DEV ? (
        <div className="pointer-events-none absolute left-3 top-3 z-[9999] rounded bg-emerald-500/90 px-2 py-1 text-[10px] font-semibold text-white">
          RemoteAppPage mounted
        </div>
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
      <CompanyEmailLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />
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
