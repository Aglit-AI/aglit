/* eslint-disable max-lines */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  PublicApiClientError,
  type PublicApiDeviceListResponse,
  createPublicApiClient,
} from '@aglit-ai/public-api-client';
import { type PublicApiSecurityBootstrapResult } from '@aglit-ai/public-api-client';
import {
  buildWorkspacePackageReferencesPath,
  getLocalPublicApiOrigin,
  getProductionAppOrigin,
  isCloudflareTunnelTransportText,
} from '@aglit-ai/types';
import { Smartphone } from 'lucide-react';

import analyticsService from '../analytics';
import { runtimeAPI } from '../api/runtime-api';
import type { CompanyEmailLoginSuccessPayload } from '../components/CompanyEmailLoginDialog';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import type {
  AglitWebsiteBranding,
  AglitWorkspaceRuntimeConfig,
} from '../components/aglit/aglitWorkspaceModel';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import {
  REMOTE_API_PREFIX,
  buildRemoteAccessViewPath,
  clearPublicChatAuthSessionId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  getApiUrl,
  getPublicRemoteDeviceId,
  getRemotePublicApiAuthHeaders,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  isRemoteAccessAuthReady,
  resolveRemoteRuntimeApiBaseUrl,
  resolveWorkspaceIconUrl,
  setPublicChatAuthSessionId,
} from '../config/api';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { isRemoteDevHostLocation } from '../config/remote-route-paths';
import { applyRemoteRuntimeWindowState, getRemoteRuntime } from '../config/remote-runtime';
import { getVanityBrandingForHostname } from '../config/vanityBranding';
import { useDocumentVisibility } from '../hooks/useDocumentVisibility';
import { useRemoteUserDeviceNames } from '../hooks/useRemoteUserDeviceNames';
import type { View } from '../stores/pageStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import {
  applyRemoteResolvedContextPayload,
  useRemoteResolvedContextStore,
} from '../stores/remoteResolvedContextStore';
import {
  type RemoteRouteView,
  isCanonicalRemoteDeviceSurface,
  useRemoteRouteStore,
} from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSelectedWorkspaceStore } from '../stores/selectedWorkspaceStore';
import { applyWorkspaceAccessPayload } from '../stores/workspaceAccessStore';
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
import {
  type AuthorizedRemoteScope,
  canRenderRemoteAuthenticatedScope,
  classifyRemoteBootstrapFailure,
  isAuthorizedRemoteScope,
  isRemoteDeviceUnavailableText,
  shouldRetainRemoteBootstrapAuth,
} from '../utils/remoteBootstrapFailurePolicy';
import { normalizeExplicitRemoteAgentId } from '../utils/remoteChatRouteSession';
import {
  REMOTE_DEVICE_REACHABLE_EVENT,
  type RemoteDeviceReachableEventDetail,
} from '../utils/remoteDeviceHealth';
import {
  type RemoteSurfaceAuthPayload,
  authenticateRemoteSurface,
  checkRemoteSurfaceAuth,
} from '../utils/remoteSurfaceAuthApi';
import { shouldRetryRemoteAuthCheckWithoutSession } from '../utils/remoteSurfaceAuthPayload';
import {
  buildRemoteOAuthRecoveryLoginUrl,
  isRemoteWorkspaceLoginEntry,
  resolveRemoteWorkspaceLoginRedirect,
} from '../utils/remoteWorkspaceAuthRedirect';
import {
  hasExplicitRemoteDeviceRoute,
  resolveRemoteDeviceSelectionAfterRefresh,
  resolveRemoteEmployeeSelectionView,
  resolveRemoteWorkspaceAuthReference,
} from './remoteDeviceWorkspaceSelection';
import { resolveRemoteEmployeeDocumentTitle } from './remoteEmployeeDocumentTitle';
import {
  useRemoteAuthBootstrapEffect,
  useRemoteAuthRecoveryAction,
} from './useRemoteAuthBootstrapEffect';

const clearStaleRemoteWorkspaceSessionState = (
  options: { clearPublicAuth?: boolean } = {}
): void => {
  clearRemoteSessionToken();
  clearRemoteSessionId();
  if (options.clearPublicAuth === true) {
    clearPublicChatAuthSessionId();
  }
};

const getTimingNow = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

const getElapsedMs = (startedAt: number): number => Math.round(getTimingNow() - startedAt);

const TRANSIENT_REMOTE_BOOTSTRAP_RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const;
const GOOGLE_WEB_CLIENT_ID =
  import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';

const hasHostedOAuthCallback = (): boolean => {
  if (typeof window === 'undefined' || window.location.pathname !== '/oauth/callback') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return params.has('code') || params.has('error');
};

const consumeHostedOAuthState = (): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const match = document.cookie.match(/(?:^|; )oauth_state=([^;]*)/);
  const value = match ? decodeURIComponent(match[1]) : null;
  document.cookie = `oauth_state=; path=/; Max-Age=0; SameSite=Lax${
    window.location.protocol === 'https:' ? '; Secure' : ''
  }`;
  return value;
};

const resolveCurrentRemoteRouteTarget = (fallback: {
  view: RemoteRouteView;
  sessionId: string | null;
}): {
  view: RemoteRouteView;
  sessionId: string | null;
} => {
  if (typeof window !== 'undefined') {
    const routeFromLocation = matchRemoteRoute(window.location.pathname);
    if (routeFromLocation.matched) {
      if (routeFromLocation.page === 'chat' && routeFromLocation.sessionId) {
        return {
          view: 'chat',
          sessionId: routeFromLocation.sessionId,
        };
      }
      return {
        view: routeFromLocation.page,
        // A matched URL is authoritative, including an intentional null session on `/chats`.
        // Falling back to stale store state here rewrites new-chat into the previous chat during
        // auth/bootstrap and unmounts any active desktop stream.
        sessionId: routeFromLocation.sessionId,
      };
    }
  }

  const routeFromStore = useRemoteRouteStore.getState();
  if (routeFromStore.view === 'chat' && routeFromStore.sessionId) {
    return {
      view: 'chat',
      sessionId: routeFromStore.sessionId,
    };
  }

  return fallback;
};

const isMissingPublicAuthenticationError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.toLowerCase().includes('missing authentication');
};

const isAuthenticationRequiredError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  return (
    isMissingPublicAuthenticationError(error) ||
    normalized.includes('authentication required') ||
    normalized.includes('401') ||
    normalized.includes('unauthorized')
  );
};

interface WorkspaceAccessPayload {
  workspaceId: string;
  slug: string;
  resolvedAgentId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  displayName?: string;
  taskIdPrefix?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  runtimeConfig?: AglitWorkspaceRuntimeConfig;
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
    agentEmailBoxes?: unknown;
    lastDesktopFrameUrl?: unknown;
    lastDesktopFrameUpdatedAt?: unknown;
    platform?: unknown;
    specs?: unknown;
    isHealthy?: unknown;
    lastSeen?: unknown;
    shared?: unknown;
    registrationType?: unknown;
    scopeType?: unknown;
    scopeId?: unknown;
    companyId?: unknown;
    organizationId?: unknown;
    teamId?: unknown;
    tags?: unknown;
  }>;
  selectedDeviceId?: unknown;
  selectedDeviceName?: unknown;
  requiresEmail?: unknown;
  requiresTwoFactor?: unknown;
}

const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';
const REMOTE_WORKSPACE_DEFAULT_TITLE = 'Aglit AI';
const REMOTE_WORKSPACE_DEFAULT_ICON_PATH = '/favicon.png';
const REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY = 'aglit.remoteSession.pinnedDeviceId';
const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const persistPinnedRemoteDeviceId = (deviceId: string | null | undefined): void => {
  const normalizedDeviceId = readTrimmedString(deviceId);
  if (!normalizedDeviceId || typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY, normalizedDeviceId);
    (window as any).__AGLIT_REMOTE_PINNED_DEVICE_ID__ = normalizedDeviceId;
  } catch (error) {
    console.warn('[RemoteSurface] Failed to persist pinned device id', error);
  }
};

const isWorkspaceBootstrapFallbackPayload = (
  payload: RemoteSurfaceAuthPayload | null | undefined
): boolean => payload?.fallback === 'workspace_bootstrap';

const hasManagedWorkspaceOptions = (device: RemoteHeaderDeviceOption | null | undefined): boolean =>
  Array.isArray(device?.managedWorkspaces) &&
  device.managedWorkspaces.some(
    workspace => workspace.workspaceId?.trim() || workspace.slug?.trim()
  );

const deviceSupportsWorkspace = (
  device: RemoteHeaderDeviceOption,
  workspaceId: string | null | undefined
): boolean => {
  const normalizedWorkspaceId = readTrimmedString(workspaceId);
  if (!normalizedWorkspaceId || !hasManagedWorkspaceOptions(device)) {
    return true;
  }
  return (
    device.managedWorkspaces?.some(
      workspace => workspace.workspaceId?.trim() === normalizedWorkspaceId
    ) ?? false
  );
};

const resolveManagedWorkspaceId = (
  device: RemoteHeaderDeviceOption | null | undefined,
  preferredWorkspaceId?: string | null
): string | null => {
  const managedWorkspaces = Array.isArray(device?.managedWorkspaces)
    ? device.managedWorkspaces
    : [];
  const preferred = readTrimmedString(preferredWorkspaceId);
  if (preferred) {
    const preferredMatch = managedWorkspaces.find(
      workspace => readTrimmedString(workspace.workspaceId) === preferred
    );
    if (preferredMatch) {
      return preferred;
    }
  }
  for (const workspace of managedWorkspaces) {
    const workspaceId = readTrimmedString(workspace.workspaceId);
    if (workspaceId) {
      return workspaceId;
    }
  }
  return null;
};

const selectFirstOnlineDevice = (
  devices: readonly RemoteHeaderDeviceOption[],
  options: {
    workspaceId?: string | null;
    excludedDeviceId?: string | null;
  } = {}
): RemoteHeaderDeviceOption | null => {
  const excludedDeviceId = readTrimmedString(options.excludedDeviceId);
  const enabledDevices = devices.filter(device => {
    if (device.enabled === false) {
      return false;
    }
    return !excludedDeviceId || device.deviceId !== excludedDeviceId;
  });
  const workspaceDevices = enabledDevices.filter(device =>
    deviceSupportsWorkspace(device, options.workspaceId)
  );
  const candidateGroups = [workspaceDevices, enabledDevices];
  for (const candidates of candidateGroups) {
    const onlineDevice = candidates.find(device => device.isHealthy === true);
    if (onlineDevice) {
      return onlineDevice;
    }
  }
  return workspaceDevices[0] ?? enabledDevices[0] ?? null;
};

const isTunnelUnreachablePayload = (
  payload: RemoteSurfaceAuthPayload | null | undefined
): boolean => {
  const error = readTrimmedString(payload?.error)?.toLowerCase();
  const reason = readTrimmedString(payload?.reason)?.toLowerCase();
  return (
    error === 'tunnel_unreachable' ||
    reason === 'tunnel_unreachable' ||
    error === 'device_not_found' ||
    reason === 'device_not_found' ||
    isCloudflareTunnelTransportText(payload)
  );
};

const isTransientRemoteDeviceTransportFailure = (
  status: number,
  payload: RemoteSurfaceAuthPayload | null | undefined
): boolean => classifyRemoteBootstrapFailure(status, payload) === 'device-unavailable';

export const isSelectedDeviceUnavailableError = (value: string | null | undefined): boolean => {
  const normalized = readTrimmedString(value)?.toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    isRemoteDeviceUnavailableText(normalized) ||
    normalized.includes('selected desktop device is offline') ||
    normalized.includes('offline or unreachable') ||
    normalized.includes('unable to reach the selected desktop device') ||
    normalized.includes('tunnel_unreachable') ||
    normalized.includes('tunnel not ready') ||
    normalized.includes('device_not_found') ||
    isCloudflareTunnelTransportText(normalized)
  );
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

const getConfiguredPublicApiOriginOverride = (): string | null => {
  const configured =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_PUBLIC_API_BASE_URL === 'string'
      ? import.meta.env.VITE_PUBLIC_API_BASE_URL.trim()
      : '';
  if (!configured || typeof window === 'undefined') {
    return null;
  }
  try {
    const configuredUrl = new URL(configured, window.location.origin);
    const currentHost = window.location.hostname.trim().toLowerCase();
    const loopbackHosts = new Set(['localhost', '127.0.0.1']);
    if (loopbackHosts.has(configuredUrl.hostname) && !loopbackHosts.has(currentHost)) {
      return null;
    }
    if (
      loopbackHosts.has(configuredUrl.hostname) &&
      loopbackHosts.has(currentHost) &&
      configuredUrl.hostname !== currentHost
    ) {
      configuredUrl.hostname = currentHost;
    }
    return configuredUrl.origin;
  } catch {
    return null;
  }
};

const resolveCanonicalPublicAppOrigin = (): string => {
  if (typeof window === 'undefined' || typeof window.location?.origin !== 'string') {
    return getProductionAppOrigin();
  }

  const configuredOrigin = getConfiguredPublicApiOriginOverride();
  if (configuredOrigin) {
    return configuredOrigin;
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  if (
    hostname === 'console.aglit.ai' ||
    hostname === 'console.aglit.test' ||
    hostname === 'console.aglit.app' ||
    hostname === 'app.localhost'
  ) {
    return window.location.origin;
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return getLocalPublicApiOrigin(hostname);
  }
  if (
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.aglit.test') ||
    hostname.endsWith('.aglit.app') ||
    hostname.endsWith('.aglit.ai')
  ) {
    return window.location.origin;
  }
  return window.location.origin;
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
  return resolveWorkspaceIconUrl(access.workspaceId, firstMeaningfulLabel(access.companyLogoUrl));
};

const applyRemoteWorkspaceDocumentBranding = (
  access: Partial<WorkspaceAccessPayload> | null | undefined
): void => {
  if (typeof document === 'undefined') {
    return;
  }

  document.title = resolveRemoteEmployeeDocumentTitle(access, REMOTE_WORKSPACE_DEFAULT_TITLE);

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

const isLocalVanityRemoteWorkspaceHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return (
    hostname.endsWith('.localhost') ||
    (hostname.endsWith('.aglit.test') && hostname !== 'console.aglit.test') ||
    (hostname.endsWith('.aglit.app') && hostname !== 'console.aglit.app') ||
    (hostname.endsWith('.aglit.ai') && hostname !== 'console.aglit.ai')
  );
};

export interface RemoteMobileAppDownloadHintProps {
  bestExperienceLabel: string;
  downloadAppLabel: string;
  downloadAndroidAppLabel: string;
  orLabel: string;
  onDownloadClick: (platform: 'ios' | 'android') => void;
}

export function RemoteMobileAppDownloadHint({
  bestExperienceLabel,
  downloadAppLabel,
  downloadAndroidAppLabel,
  orLabel,
  onDownloadClick,
}: RemoteMobileAppDownloadHintProps) {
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
  return value.trim();
};

type RemoteWorkspaceReferenceEntry = {
  id?: unknown;
  workspaceId?: unknown;
};

type RemoteWorkspaceReferencesResponse = {
  references?: RemoteWorkspaceReferenceEntry[];
};

const resolveCanonicalWorkspaceReferenceId = (
  reference: RemoteWorkspaceReferenceEntry | null | undefined
): string | null => {
  if (!reference || typeof reference !== 'object') {
    return null;
  }
  const explicitWorkspaceId =
    typeof reference.workspaceId === 'string' ? reference.workspaceId.trim() : '';
  if (explicitWorkspaceId) {
    return explicitWorkspaceId;
  }
  const rawId = typeof reference.id === 'string' ? reference.id.trim() : '';
  if (!rawId) {
    return null;
  }
  return rawId;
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

const getDemoDeviceOrder = (
  device: Pick<RemoteHeaderDeviceOption, 'deviceName' | 'platform'>
): number => {
  const normalizedName =
    typeof device.deviceName === 'string' ? device.deviceName.trim().toLowerCase() : '';
  if (
    normalizedName === 'demo mac' ||
    (normalizedName.startsWith('demo ') && device.platform === 'mac')
  ) {
    return 0;
  }
  if (
    normalizedName === 'demo windows' ||
    (normalizedName.startsWith('demo ') && device.platform === 'win')
  ) {
    return 1;
  }
  if (
    normalizedName === 'demo linux' ||
    (normalizedName.startsWith('demo ') && device.platform === 'linux')
  ) {
    return 2;
  }
  return Number.POSITIVE_INFINITY;
};

const orderDemoDevicesFirst = <T extends Pick<RemoteHeaderDeviceOption, 'deviceName' | 'platform'>>(
  devices: T[]
): T[] =>
  devices
    .map((device, index) => ({ device, index }))
    .sort((left, right) => {
      const leftOrder = getDemoDeviceOrder(left.device);
      const rightOrder = getDemoDeviceOrder(right.device);
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
      return left.index - right.index;
    })
    .map(entry => entry.device);

const normalizeRemoteHeaderDevices = (
  payload: any,
  remoteUserDeviceNameById: Record<string, string> = {}
): RemoteHeaderDeviceOption[] => {
  const devices = Array.isArray(payload?.availableDevices) ? payload.availableDevices : [];
  const userDeviceNameById = remoteUserDeviceNameById || {};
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
      if (!deviceId) {
        return null;
      }
      const remoteDeviceName =
        typeof (entry as { deviceName?: unknown }).deviceName === 'string'
          ? normalizeRemoteHeaderDeviceName((entry as { deviceName: string }).deviceName)
          : '';
      const userDeviceName = readTrimmedString(userDeviceNameById[deviceId]) || '';
      const deviceName = firstMeaningfulLabel(userDeviceName, remoteDeviceName);
      if (!deviceName) {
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
      const lastDesktopFrameUrl =
        typeof (entry as { lastDesktopFrameUrl?: unknown }).lastDesktopFrameUrl === 'string'
          ? (entry as { lastDesktopFrameUrl: string }).lastDesktopFrameUrl.trim()
          : '';
      const lastDesktopFrameUpdatedAt =
        typeof (entry as { lastDesktopFrameUpdatedAt?: unknown }).lastDesktopFrameUpdatedAt ===
        'string'
          ? (entry as { lastDesktopFrameUpdatedAt: string }).lastDesktopFrameUpdatedAt.trim()
          : '';
      const agentEmailBoxes = Array.isArray(
        (entry as { agentEmailBoxes?: unknown }).agentEmailBoxes
      )
        ? (entry as { agentEmailBoxes: unknown[] }).agentEmailBoxes
            .map(box => {
              if (!box || typeof box !== 'object') {
                return null;
              }
              const record = box as Record<string, unknown>;
              const agentId = readTrimmedString(record.agentId);
              const actualEmail = readTrimmedString(record.actualEmail);
              const emailAlias = readTrimmedString(record.emailAlias);
              if (!agentId && !actualEmail && !emailAlias) {
                return null;
              }
              return {
                ...(agentId ? { agentId } : {}),
                ...(actualEmail ? { actualEmail } : {}),
                ...(emailAlias ? { emailAlias } : {}),
              };
            })
            .filter(
              (box): box is { agentId?: string; actualEmail?: string; emailAlias?: string } =>
                box !== null
            )
        : undefined;
      const registrationType =
        (entry as { registrationType?: unknown }).registrationType === 'personal' ||
        (entry as { registrationType?: unknown }).registrationType === 'shared' ||
        (entry as { registrationType?: unknown }).registrationType === 'managed'
          ? (entry as { registrationType: 'personal' | 'shared' | 'managed' }).registrationType
          : (entry as { shared?: unknown }).shared === true
            ? 'shared'
            : undefined;
      const scopeType =
        (entry as { scopeType?: unknown }).scopeType === 'company' ||
        (entry as { scopeType?: unknown }).scopeType === 'organization' ||
        (entry as { scopeType?: unknown }).scopeType === 'team'
          ? (entry as { scopeType: 'company' | 'organization' | 'team' }).scopeType
          : undefined;
      const tags = Array.isArray((entry as { tags?: unknown }).tags)
        ? ((entry as { tags: unknown[] }).tags.filter(
            (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
          ) as string[])
        : undefined;
      const managedWorkspaces = Array.isArray(
        (entry as { managedWorkspaces?: unknown }).managedWorkspaces
      )
        ? (entry as { managedWorkspaces: unknown[] }).managedWorkspaces
            .map(workspace => {
              if (!workspace || typeof workspace !== 'object') {
                return null;
              }
              const record = workspace as Record<string, unknown>;
              const workspaceId =
                typeof record.workspaceId === 'string' ? record.workspaceId.trim() : '';
              const slug = typeof record.slug === 'string' ? record.slug.trim() : '';
              const companyId = typeof record.companyId === 'string' ? record.companyId.trim() : '';
              const companyName =
                typeof record.companyName === 'string' ? record.companyName.trim() : '';
              const companyLogoUrl =
                typeof record.companyLogoUrl === 'string' ? record.companyLogoUrl.trim() : '';
              const primaryAssistantAgentId =
                typeof record.primaryAssistantAgentId === 'string'
                  ? record.primaryAssistantAgentId.trim()
                  : '';
              const primaryAssistantName =
                typeof record.primaryAssistantName === 'string'
                  ? record.primaryAssistantName.trim()
                  : '';
              const primaryAssistantShortDescription =
                typeof record.primaryAssistantShortDescription === 'string'
                  ? record.primaryAssistantShortDescription.trim()
                  : '';
              const primaryAssistantExamplePhrases = Array.isArray(
                record.primaryAssistantExamplePhrases
              )
                ? record.primaryAssistantExamplePhrases
                    .filter(
                      (phrase): phrase is string =>
                        typeof phrase === 'string' && phrase.trim().length > 0
                    )
                    .map(phrase => phrase.trim())
                : [];
              const taskIdPrefix =
                typeof record.taskIdPrefix === 'string' ? record.taskIdPrefix.trim() : '';
              const runtimeConfig =
                record.runtimeConfig &&
                typeof record.runtimeConfig === 'object' &&
                !Array.isArray(record.runtimeConfig)
                  ? (record.runtimeConfig as Record<string, unknown>)
                  : undefined;
              const remoteAccessAllowedEmailPatterns = Array.isArray(
                record.remoteAccessAllowedEmailPatterns
              )
                ? record.remoteAccessAllowedEmailPatterns
                    .filter(
                      (pattern): pattern is string =>
                        typeof pattern === 'string' && pattern.trim().length > 0
                    )
                    .map(pattern => pattern.trim())
                : [];
              if (!workspaceId && !slug && !companyId && !companyName) {
                return null;
              }
              return {
                ...(workspaceId ? { workspaceId } : {}),
                ...(slug ? { slug } : {}),
                ...(companyId ? { companyId } : {}),
                ...(companyName ? { companyName } : {}),
                ...(companyLogoUrl ? { companyLogoUrl } : {}),
                ...(runtimeConfig ? { runtimeConfig } : {}),
                ...(remoteAccessAllowedEmailPatterns.length > 0
                  ? { remoteAccessAllowedEmailPatterns }
                  : {}),
                ...(primaryAssistantAgentId ? { primaryAssistantAgentId } : {}),
                ...(primaryAssistantName ? { primaryAssistantName } : {}),
                ...(primaryAssistantShortDescription ? { primaryAssistantShortDescription } : {}),
                ...(primaryAssistantExamplePhrases.length > 0
                  ? { primaryAssistantExamplePhrases }
                  : {}),
                ...(taskIdPrefix ? { taskIdPrefix } : {}),
              };
            })
            .filter(
              (
                workspace
              ): workspace is {
                workspaceId?: string;
                slug?: string;
                companyId?: string;
                companyName?: string;
                companyLogoUrl?: string;
                runtimeConfig?: Record<string, unknown>;
                remoteAccessAllowedEmailPatterns?: string[];
                primaryAssistantAgentId?: string;
                primaryAssistantName?: string;
                primaryAssistantShortDescription?: string;
                primaryAssistantExamplePhrases?: string[];
                taskIdPrefix?: string;
              } => workspace !== null
            )
        : undefined;
      const rawTeam = (entry as { employeeTeam?: RemoteHeaderDeviceOption['employeeTeam'] })
        .employeeTeam;
      const rawAttachedDevices = (
        entry as { attachedDevices?: RemoteHeaderDeviceOption['attachedDevices'] }
      ).attachedDevices;
      const attachedDevices = Array.isArray(rawAttachedDevices)
        ? rawAttachedDevices.filter(
            device =>
              typeof device?.deviceId === 'string' &&
              typeof device.displayName === 'string' &&
              typeof device.platform === 'string'
          )
        : undefined;
      const employeeTeam =
        rawTeam &&
        typeof rawTeam.id === 'string' &&
        typeof rawTeam.name === 'string' &&
        (rawTeam.role === 'Manager' || rawTeam.role === 'IC')
          ? rawTeam
          : undefined;
      return {
        deviceId,
        deviceName,
        desktopLabel: readTrimmedString((entry as { desktopLabel?: unknown }).desktopLabel),
        ...((entry as { isDemoComputer?: unknown }).isDemoComputer === true
          ? { isDemoComputer: true }
          : {}),
        ...(employeeTeam ? { employeeTeam } : {}),
        ...(attachedDevices ? { attachedDevices } : {}),
        ...(platform ? { platform } : {}),
        ...(specs ? { specs } : {}),
        ...(agentEmailBoxes && agentEmailBoxes.length > 0 ? { agentEmailBoxes } : {}),
        ...(typeof (entry as { enabled?: unknown }).enabled === 'boolean'
          ? { enabled: (entry as { enabled: boolean }).enabled }
          : {}),
        ...(typeof isHealthy === 'boolean' ? { isHealthy } : {}),
        ...(lastSeen ? { lastSeen } : {}),
        ...(lastDesktopFrameUrl ? { lastDesktopFrameUrl } : {}),
        ...(lastDesktopFrameUpdatedAt ? { lastDesktopFrameUpdatedAt } : {}),
        ...((entry as { shared?: unknown }).shared === true ? { shared: true } : {}),
        ...(registrationType ? { registrationType } : {}),
        ...(scopeType ? { scopeType } : {}),
        ...(typeof (entry as { scopeId?: unknown }).scopeId === 'string'
          ? { scopeId: (entry as { scopeId: string }).scopeId.trim() }
          : {}),
        ...(typeof (entry as { companyId?: unknown }).companyId === 'string'
          ? { companyId: (entry as { companyId: string }).companyId.trim() }
          : {}),
        ...(typeof (entry as { organizationId?: unknown }).organizationId === 'string'
          ? { organizationId: (entry as { organizationId: string }).organizationId.trim() }
          : {}),
        ...(typeof (entry as { teamId?: unknown }).teamId === 'string'
          ? { teamId: (entry as { teamId: string }).teamId.trim() }
          : {}),
        ...(managedWorkspaces && managedWorkspaces.length > 0 ? { managedWorkspaces } : {}),
        ...(tags && tags.length > 0 ? { tags } : {}),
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

  return orderDemoDevicesFirst(deduped);
};

const normalizeRemoteHeaderDevicesFromUserDeviceList = (
  payload: PublicApiDeviceListResponse | null | undefined
): RemoteHeaderDeviceOption[] => {
  const devices = Array.isArray(payload?.devices) ? payload.devices : [];
  return orderDemoDevicesFirst(
    devices
      .map((device): RemoteHeaderDeviceOption | null => {
        if (!device || typeof device !== 'object') {
          return null;
        }
        const deviceId =
          typeof device.deviceId === 'string'
            ? getPublicRemoteDeviceId(device.deviceId.trim())
            : null;
        const deviceName =
          typeof device.deviceName === 'string'
            ? normalizeRemoteHeaderDeviceName(device.deviceName)
            : '';
        if (!deviceId || !deviceName) {
          return null;
        }
        const extendedDevice = device as typeof device & {
          agentEmailBoxes?: unknown;
          lastDesktopFrameUrl?: unknown;
          lastDesktopFrameUpdatedAt?: unknown;
          isHealthy?: unknown;
          managedWorkspaces?: unknown;
        };
        const managedWorkspaces = Array.isArray(extendedDevice.managedWorkspaces)
          ? extendedDevice.managedWorkspaces
              .map(workspace => {
                if (!workspace || typeof workspace !== 'object') {
                  return null;
                }
                const record = workspace as Record<string, unknown>;
                const workspaceId =
                  typeof record.workspaceId === 'string' ? record.workspaceId.trim() : '';
                const slug = typeof record.slug === 'string' ? record.slug.trim() : '';
                const companyId =
                  typeof record.companyId === 'string' ? record.companyId.trim() : '';
                const companyName =
                  typeof record.companyName === 'string' ? record.companyName.trim() : '';
                const companyLogoUrl =
                  typeof record.companyLogoUrl === 'string' ? record.companyLogoUrl.trim() : '';
                const primaryAssistantAgentId =
                  typeof record.primaryAssistantAgentId === 'string'
                    ? record.primaryAssistantAgentId.trim()
                    : '';
                const primaryAssistantName =
                  typeof record.primaryAssistantName === 'string'
                    ? record.primaryAssistantName.trim()
                    : '';
                const primaryAssistantShortDescription =
                  typeof record.primaryAssistantShortDescription === 'string'
                    ? record.primaryAssistantShortDescription.trim()
                    : '';
                const primaryAssistantExamplePhrases = Array.isArray(
                  record.primaryAssistantExamplePhrases
                )
                  ? record.primaryAssistantExamplePhrases
                      .filter(
                        (phrase): phrase is string =>
                          typeof phrase === 'string' && phrase.trim().length > 0
                      )
                      .map(phrase => phrase.trim())
                  : [];
                const taskIdPrefix =
                  typeof record.taskIdPrefix === 'string' ? record.taskIdPrefix.trim() : '';
                const runtimeConfig =
                  record.runtimeConfig &&
                  typeof record.runtimeConfig === 'object' &&
                  !Array.isArray(record.runtimeConfig)
                    ? (record.runtimeConfig as Record<string, unknown>)
                    : undefined;
                const remoteAccessAllowedEmailPatterns = Array.isArray(
                  record.remoteAccessAllowedEmailPatterns
                )
                  ? record.remoteAccessAllowedEmailPatterns
                      .filter(
                        (pattern): pattern is string =>
                          typeof pattern === 'string' && pattern.trim().length > 0
                      )
                      .map(pattern => pattern.trim())
                  : [];
                if (!workspaceId && !slug && !companyId && !companyName) {
                  return null;
                }
                return {
                  ...(workspaceId ? { workspaceId } : {}),
                  ...(slug ? { slug } : {}),
                  ...(companyId ? { companyId } : {}),
                  ...(companyName ? { companyName } : {}),
                  ...(companyLogoUrl ? { companyLogoUrl } : {}),
                  ...(runtimeConfig ? { runtimeConfig } : {}),
                  ...(remoteAccessAllowedEmailPatterns.length > 0
                    ? { remoteAccessAllowedEmailPatterns }
                    : {}),
                  ...(primaryAssistantAgentId ? { primaryAssistantAgentId } : {}),
                  ...(primaryAssistantName ? { primaryAssistantName } : {}),
                  ...(primaryAssistantShortDescription ? { primaryAssistantShortDescription } : {}),
                  ...(primaryAssistantExamplePhrases.length > 0
                    ? { primaryAssistantExamplePhrases }
                    : {}),
                  ...(taskIdPrefix ? { taskIdPrefix } : {}),
                };
              })
              .filter(
                (
                  workspace
                ): workspace is NonNullable<
                  RemoteHeaderDeviceOption['managedWorkspaces']
                >[number] => workspace !== null
              )
          : undefined;
        const rawIsHealthy = extendedDevice.isHealthy;
        return {
          deviceId,
          deviceName,
          desktopLabel: readTrimmedString(device.desktopLabel) ?? undefined,
          ...(device.isDemoComputer === true ? { isDemoComputer: true } : {}),
          ...(device.employeeTeam ? { employeeTeam: device.employeeTeam } : {}),
          ...(device.attachedDevices ? { attachedDevices: device.attachedDevices } : {}),
          ...(device.shared === true ? { shared: true } : {}),
          ...(Array.isArray(extendedDevice.agentEmailBoxes) &&
          extendedDevice.agentEmailBoxes.length > 0
            ? { agentEmailBoxes: extendedDevice.agentEmailBoxes }
            : {}),
          ...(typeof extendedDevice.lastDesktopFrameUrl === 'string' &&
          extendedDevice.lastDesktopFrameUrl.trim()
            ? { lastDesktopFrameUrl: extendedDevice.lastDesktopFrameUrl.trim() }
            : {}),
          ...(typeof extendedDevice.lastDesktopFrameUpdatedAt === 'string' &&
          extendedDevice.lastDesktopFrameUpdatedAt.trim()
            ? { lastDesktopFrameUpdatedAt: extendedDevice.lastDesktopFrameUpdatedAt.trim() }
            : {}),
          ...(device.registrationType ? { registrationType: device.registrationType } : {}),
          ...(device.scopeType ? { scopeType: device.scopeType } : {}),
          ...(device.scopeId ? { scopeId: device.scopeId } : {}),
          ...(device.companyId ? { companyId: device.companyId } : {}),
          ...(device.organizationId ? { organizationId: device.organizationId } : {}),
          ...(device.teamId ? { teamId: device.teamId } : {}),
          ...(managedWorkspaces && managedWorkspaces.length > 0 ? { managedWorkspaces } : {}),
          ...(Array.isArray(device.tags) && device.tags.length > 0 ? { tags: device.tags } : {}),
          ...(device.platform ? { platform: device.platform } : {}),
          ...(device.specs ? { specs: device.specs as RemoteHeaderDeviceOption['specs'] } : {}),
          ...(typeof device.enabled === 'boolean' ? { enabled: device.enabled } : {}),
          ...(typeof rawIsHealthy === 'boolean' ? { isHealthy: rawIsHealthy } : {}),
          ...(typeof device.lastSeen === 'string' && device.lastSeen.trim()
            ? { lastSeen: device.lastSeen.trim() }
            : {}),
        } satisfies RemoteHeaderDeviceOption;
      })
      .filter((device): device is RemoteHeaderDeviceOption => device !== null)
  );
};

const getRemoteHeaderDeviceIdFromPayload = (
  payload: any,
  preferredDeviceId: string | null,
  remoteUserDeviceNameById: Record<string, string> = {}
): string | null => {
  const normalizedPreferred = getPublicRemoteDeviceId(preferredDeviceId) || '';
  const normalizedSelectedDeviceId =
    getPublicRemoteDeviceId(
      typeof payload?.selectedDeviceId === 'string' ? payload.selectedDeviceId.trim() : ''
    ) || '';
  const normalizedDevices = normalizeRemoteHeaderDevices(payload, remoteUserDeviceNameById);

  if (normalizedPreferred) {
    return normalizedPreferred;
  }
  if (normalizedSelectedDeviceId) {
    return normalizedSelectedDeviceId;
  }
  return normalizedDevices[0]?.deviceId ?? null;
};

const loadRemoteWorkspaceReferenceIds = async (deviceId: string): Promise<string[] | null> => {
  if (typeof window === 'undefined') {
    return null;
  }

  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  if (!normalizedDeviceId) {
    return null;
  }

  const searchParams = new URLSearchParams();
  searchParams.set('deviceId', normalizedDeviceId);
  searchParams.set('includeInternal', '1');
  try {
    const response = await fetch(
      getApiUrl(
        buildWorkspacePackageReferencesPath(
          Object.fromEntries(searchParams.entries()) as Record<string, string>
        )
      ),
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...getRemoteUserAuthHeaders(),
        },
        credentials: 'include',
      }
    );
    if (!response.ok) {
      throw new Error(`Failed to load workspace references (${response.status})`);
    }
    const payload = (await response
      .json()
      .catch(() => null)) as RemoteWorkspaceReferencesResponse | null;
    const referenceIds = Array.isArray(payload?.references)
      ? payload.references
          .map(reference => resolveCanonicalWorkspaceReferenceId(reference))
          .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : [];
    console.info('[RemoteSurface] loadRemoteWorkspaceReferenceIds', {
      deviceId: normalizedDeviceId,
      referenceIds,
      referenceCount: referenceIds.length,
    });
    return referenceIds;
  } catch {
    console.warn('[RemoteSurface] loadRemoteWorkspaceReferenceIds failed', {
      deviceId: normalizedDeviceId,
    });
    return null;
  }
};

const loadFirstRemoteWorkspaceReferenceId = async (deviceId: string): Promise<string | null> => {
  const referenceIds = await loadRemoteWorkspaceReferenceIds(deviceId);
  if (!referenceIds) {
    return null;
  }
  return referenceIds[0] ?? null;
};

const loadLocalRemoteDevDevice = async (): Promise<RemoteHeaderDeviceOption | null> => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const payload = (await runtimeAPI.fetchJson('GET', '/system/remote-user-access')) as {
      success?: boolean;
      status?: {
        enabled?: boolean;
        deviceId?: string | null;
        deviceName?: string | null;
      } | null;
    } | null;
    if (!payload?.success) {
      return null;
    }
    const status = payload?.status;
    const enabled = status?.enabled !== false;
    const deviceId = getPublicRemoteDeviceId(readTrimmedString(status?.deviceId) || '');
    const deviceName = normalizeRemoteHeaderDeviceName(readTrimmedString(status?.deviceName) || '');
    if (!enabled || !deviceId || !deviceName) {
      return null;
    }
    return {
      deviceId,
      deviceName,
    };
  } catch {
    return null;
  }
};

const REMOTE_USER_DEVICE_LIST_CACHE_MS = 30 * 1000;
let remoteUserDeviceListCache: {
  response: PublicApiDeviceListResponse | null;
  expiresAt: number;
} | null = null;
let remoteUserDeviceListPromise: Promise<PublicApiDeviceListResponse | null> | null = null;

const fetchRemoteUserDeviceList = async (
  publicApiClient: ReturnType<typeof createPublicApiClient>,
  options: {
    workspaceId?: string | null;
    deviceId?: string | null;
    repairStalePublicSession?: boolean;
    force?: boolean;
  } = {}
): Promise<PublicApiDeviceListResponse | null> => {
  const invoke = async (): Promise<PublicApiDeviceListResponse | null> =>
    (await publicApiClient.invoke('/users/me/devices', {})) as PublicApiDeviceListResponse | null;
  let response: PublicApiDeviceListResponse | null;
  try {
    response = await invoke();
  } catch (error) {
    if (
      options.repairStalePublicSession !== false &&
      error instanceof PublicApiClientError &&
      error.status === 401 &&
      typeof window !== 'undefined' &&
      getRemoteRuntime().enabled === true
    ) {
      clearPublicChatAuthSessionId();
      const authResult = await authenticateRemoteSurface({
        workspaceId: options.workspaceId,
        deviceId: options.deviceId,
        includeRemoteSessionToken: true,
      }).catch((authError: unknown) => {
        console.warn('[RemoteSurface] Failed to repair stale public session before device list', {
          error: authError,
        });
        return null;
      });
      if (authResult?.ok && authResult.payload?.authenticated === true) {
        response = await invoke();
      } else {
        throw error;
      }
    } else {
      throw error;
    }
  }
  console.info('[RemoteSurface] loadRemoteUserDeviceList', {
    success: response?.success,
    totalDevices: response?.totalDevices,
    deviceIds: Array.isArray(response?.devices)
      ? response.devices
          .map(device => (typeof device?.deviceId === 'string' ? device.deviceId.trim() : ''))
          .filter(Boolean)
      : [],
  });
  if (!response?.success) {
    throw new Error('Failed to load remote devices');
  }
  return response;
};

const loadRemoteUserDeviceList = async (
  publicApiClient: ReturnType<typeof createPublicApiClient>,
  options: {
    workspaceId?: string | null;
    deviceId?: string | null;
    repairStalePublicSession?: boolean;
    force?: boolean;
  } = {}
): Promise<PublicApiDeviceListResponse | null> => {
  const now = Date.now();
  const cachedDeviceList = remoteUserDeviceListCache;
  // Keep the in-memory list until a full page reload or explicit invalidation.
  // expiresAt only throttles background revalidation.
  if (!options.force && cachedDeviceList) {
    if (cachedDeviceList.expiresAt <= now) {
      void loadRemoteUserDeviceList(publicApiClient, { ...options, force: true }).catch(
        () => undefined
      );
    }
    return cachedDeviceList.response;
  }
  if (remoteUserDeviceListPromise) {
    return remoteUserDeviceListPromise;
  }

  const request = fetchRemoteUserDeviceList(publicApiClient, options).then(response => {
    remoteUserDeviceListCache = {
      response,
      expiresAt: Date.now() + REMOTE_USER_DEVICE_LIST_CACHE_MS,
    };
    return response;
  });
  remoteUserDeviceListPromise = request;
  try {
    return await request;
  } finally {
    if (remoteUserDeviceListPromise === request) {
      remoteUserDeviceListPromise = null;
    }
  }
};

const invalidateRemoteUserDeviceListCache = (): void => {
  remoteUserDeviceListCache = null;
};

const areRemoteHeaderDeviceListsEquivalent = (
  current: readonly RemoteHeaderDeviceOption[],
  next: readonly RemoteHeaderDeviceOption[]
): boolean => {
  if (current === next) {
    return true;
  }
  if (current.length !== next.length) {
    return false;
  }
  return current.every((device, index) => {
    const other = next[index];
    const currentWorkspaces = device.managedWorkspaces ?? [];
    const nextWorkspaces = other.managedWorkspaces ?? [];
    return (
      device.deviceId === other.deviceId &&
      device.deviceName === other.deviceName &&
      device.desktopLabel === other.desktopLabel &&
      device.lastDesktopFrameUrl === other.lastDesktopFrameUrl &&
      device.lastDesktopFrameUpdatedAt === other.lastDesktopFrameUpdatedAt &&
      device.isHealthy === other.isHealthy &&
      device.platform === other.platform &&
      currentWorkspaces.length === nextWorkspaces.length &&
      currentWorkspaces.every((workspace, workspaceIndex) => {
        const otherWorkspace = nextWorkspaces[workspaceIndex];
        return (
          workspace.workspaceId === otherWorkspace.workspaceId &&
          workspace.slug === otherWorkspace.slug &&
          workspace.primaryAssistantName === otherWorkspace.primaryAssistantName
        );
      })
    );
  });
};

const applyRemoteUserDeviceNames = (
  devices: readonly RemoteHeaderDeviceOption[],
  remoteUserDeviceNameById: Record<string, string>
): RemoteHeaderDeviceOption[] => {
  const trimmedById = remoteUserDeviceNameById || {};
  return devices.map(device => {
    const userDeviceName = readTrimmedString(trimmedById[device.deviceId]);
    if (!userDeviceName || userDeviceName === device.deviceName) {
      return device;
    }
    return {
      ...device,
      deviceName: userDeviceName,
    };
  });
};

export type RemoteBootstrapStatus =
  | 'booting'
  | 'needs_email'
  | 'needs_2fa'
  | 'error'
  | 'authenticated';

export interface RemoteAppBootstrapState {
  status: RemoteBootstrapStatus;
  authorizedDockScopes: AuthorizedRemoteScope[];
  showShell: boolean;
  initialView: View;
  remoteAuthenticated: boolean;
  remoteAuthResolved: boolean;
  remoteRuntimeAuthReady: boolean;
  remoteAccountLabel: string | null;
  remoteAccountSecondaryLabel: string | null;
  onRemoteAccountLogout: (() => void | Promise<void>) | null;
  remoteHeaderDevices: RemoteHeaderDeviceOption[];
  remoteHeaderSelectedDeviceId: string | null;
  onRefreshRemoteHeaderDevices: () => void | Promise<void>;
  onSelectRemoteHeaderDevice: (deviceId: string) => void;
  onDeleteRemoteHeaderDevice: (deviceId: string) => void | Promise<void>;
  onSelectRemoteHeaderWorkspace: (workspaceId: string) => void;
  onSelectRemoteHeaderDeviceWorkspace: (deviceId: string, workspaceId: string) => void;
  shouldShowMobileAppHint: boolean;
  onDownloadClick: (platform: 'ios' | 'android') => void;
  showLoginDialog: boolean;
  onLoginSuccess: (payload?: CompanyEmailLoginSuccessPayload) => void;
  onTwoFactorComplete: () => void;
  onRetry: () => void;
  retryLabel: string;
  error: string | null;
}

export function useRemoteAppBootstrap(): RemoteAppBootstrapState {
  const isDocumentVisible = useDocumentVisibility();
  const setRemoteBootstrapState = useRemoteBootstrapStore(state => state.setBootstrapState);
  const hydrateRemoteRouteFromLocation = useRemoteRouteStore(state => state.hydrateFromLocation);

  useEffect(() => {
    hydrateRemoteRouteFromLocation();
  }, [hydrateRemoteRouteFromLocation]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const syncRouteState = () => {
      if (!matchRemoteRoute(window.location.pathname).matched) {
        return;
      }
      hydrateRemoteRouteFromLocation();
    };

    window.addEventListener('aglit:remote-route-change', syncRouteState as EventListener);
    window.addEventListener('aglit:remote-url-changed', syncRouteState as EventListener);
    window.addEventListener('popstate', syncRouteState);
    return () => {
      window.removeEventListener('aglit:remote-route-change', syncRouteState as EventListener);
      window.removeEventListener('aglit:remote-url-changed', syncRouteState as EventListener);
      window.removeEventListener('popstate', syncRouteState);
    };
  }, [hydrateRemoteRouteFromLocation]);

  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const pushRoute = useRemoteRouteStore(state => state.pushRoute);
  const setSessionInitAgentId = useRemoteRouteStore(state => state.setSessionInitAgentId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const requestedSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeFromLocation = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return matchRemoteRoute(window.location.pathname ?? '');
  }, [requestedSessionId, routeDeviceId, routeView, routeWorkspaceId]);

  const effectiveRouteDeviceId = routeDeviceId ?? routeFromLocation?.deviceId ?? null;
  const effectiveRouteWorkspaceId = routeWorkspaceId ?? routeFromLocation?.workspaceId ?? null;
  const hasExplicitScopedRoute = hasExplicitRemoteDeviceRoute(routeFromLocation);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const clearRemoteResolvedContext = useRemoteResolvedContextStore(state => state.clearContext);
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);

  const shouldShowMobileAppHint = useMemo(() => detectMobileBrowser(), []);
  const injectedRemoteBootstrap = useMemo(() => readInjectedRemoteWorkspaceBootstrap(), []);
  const scopedWorkspaceIdFromAgent = useMemo(
    () => parseWorkspaceIdFromScopedAgentId(routeAgentId),
    [routeAgentId]
  );
  const isCanonicalDeviceSurface = isCanonicalRemoteDeviceSurface({
    deviceId: effectiveRouteDeviceId,
    view: routeView,
  });
  const isConcreteChatSessionWithoutWorkspace =
    routeView === 'chat' &&
    typeof requestedSessionId === 'string' &&
    requestedSessionId.trim().length > 0 &&
    !effectiveRouteWorkspaceId;
  const workspaceReferenceId = resolveRemoteWorkspaceAuthReference(
    effectiveRouteWorkspaceId,
    scopedWorkspaceIdFromAgent ?? remoteScopeWorkspaceId,
    isCanonicalDeviceSurface ||
      (isConcreteChatSessionWithoutWorkspace && detectMobileEmbed() && !effectiveRouteWorkspaceId)
  );
  const hasConcreteChatIdentity = routeView === 'chat' && Boolean(requestedSessionId);
  const explicitRouteAgentId = normalizeExplicitRemoteAgentId(
    routeAgentId,
    hasConcreteChatIdentity
  );
  const explicitWorkspaceAssistantAgentId = normalizeExplicitRemoteAgentId(
    remoteResolvedContext?.resolvedAgentId
  );

  useEffect(() => {
    const normalizedSessionInitAgentId =
      typeof window === 'undefined'
        ? null
        : firstMeaningfulLabel(
            new URL(window.location.href).searchParams.get('sessionInitAgentId')
          );
    const shouldClearPrimaryAgent = Boolean(
      !hasConcreteChatIdentity &&
      explicitRouteAgentId &&
      explicitWorkspaceAssistantAgentId &&
      explicitRouteAgentId === explicitWorkspaceAssistantAgentId
    );
    const shouldClearImplicitSessionInit = Boolean(
      normalizedSessionInitAgentId &&
      (normalizedSessionInitAgentId === ROOT_AGENT_ID ||
        normalizedSessionInitAgentId === explicitWorkspaceAssistantAgentId)
    );
    if (!shouldClearPrimaryAgent && !shouldClearImplicitSessionInit) {
      return;
    }

    // The backend workspace context is authoritative for its primary
    // assistant. Keep explicit non-primary employee deep links, but remove a
    // redundant primary agent from the public URL once that context resolves.
    replaceRoute({
      agentId: shouldClearPrimaryAgent ? null : routeAgentId,
      sessionInitAgentId: null,
    });
  }, [
    hasConcreteChatIdentity,
    explicitRouteAgentId,
    explicitWorkspaceAssistantAgentId,
    replaceRoute,
    routeAgentId,
    routeSessionInitAgentId,
  ]);

  const resolvedSessionInitAgentId =
    firstMeaningfulLabel(explicitRouteAgentId, explicitWorkspaceAssistantAgentId) ||
    (workspaceReferenceId ? null : ROOT_AGENT_ID);
  const deviceId = effectiveRouteDeviceId;
  const initialView = (routeFromLocation?.matched ? routeFromLocation.page : routeView) as View;
  const localVanityRemoteWorkspaceHost = useMemo(() => isLocalVanityRemoteWorkspaceHost(), []);
  const bootstrapRouteTarget = useMemo(
    () =>
      routeFromLocation?.matched
        ? {
            view: routeFromLocation.page,
            sessionId: routeFromLocation.sessionId,
          }
        : {
            view: routeView,
            sessionId: requestedSessionId,
          },
    [requestedSessionId, routeFromLocation, routeView]
  );
  const resolveLiveRemoteRouteTarget = useCallback(
    (fallback: { view: RemoteRouteView; sessionId: string | null }) => {
      if (typeof window !== 'undefined') {
        const routeFromWindow = matchRemoteRoute(window.location.pathname ?? '');
        if (routeFromWindow.matched) {
          if (routeFromWindow.page === 'chat' && routeFromWindow.sessionId) {
            return {
              view: 'chat' as const,
              sessionId: routeFromWindow.sessionId,
            };
          }
          return {
            view: routeFromWindow.page,
            // Preserve the concrete address-bar route. In particular, `/chats` means new chat
            // with no session; it must never inherit a stale session from the route store.
            sessionId: routeFromWindow.sessionId,
          };
        }
      }

      const currentRoute = useRemoteRouteStore.getState();
      if (currentRoute.view === 'chat' && currentRoute.sessionId) {
        return {
          view: 'chat' as const,
          sessionId: currentRoute.sessionId,
        };
      }

      return resolveCurrentRemoteRouteTarget(fallback);
    },
    []
  );
  const localRemoteDevHost = useMemo(
    () => (typeof window !== 'undefined' ? isRemoteDevHostLocation(window.location) : false),
    []
  );
  const isVanityRootRemoteBootstrap = Boolean(
    localVanityRemoteWorkspaceHost &&
    !routeDeviceId &&
    !routeWorkspaceId &&
    !scopedWorkspaceIdFromAgent
  );
  const canPromptForRemoteLogin = Boolean(
    workspaceReferenceId ||
    localVanityRemoteWorkspaceHost ||
    localRemoteDevHost ||
    (typeof window !== 'undefined' && isRemoteWorkspaceLoginEntry(window.location.href))
  );
  const publicApiClient = useMemo(
    () =>
      createPublicApiClient({
        baseUrl: resolveCanonicalPublicAppOrigin(),
        credentials: 'include',
        resolveHeaders: () => getRemotePublicApiAuthHeaders(),
      }),
    []
  );
  const shouldIgnoreInjectedDeviceSelection =
    (localRemoteDevHost && !deviceId && !workspaceReferenceId && !isCanonicalDeviceSurface) ||
    isVanityRootRemoteBootstrap;

  const [isInitializing, setIsInitializing] = useState(true);
  const [isOAuthCallbackPending, setIsOAuthCallbackPending] = useState(hasHostedOAuthCallback);
  const [hasOAuthCallbackFailed, setHasOAuthCallbackFailed] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  // Public workspace authorization and selected-device runtime readiness are separate.
  // Preserve the authorized shell while runtime keys or a device recover.
  const [hasAuthorizedWorkspaceShell, setHasAuthorizedWorkspaceShell] = useState(false);
  const [authorizedRemoteScope, setAuthorizedRemoteScope] = useState<AuthorizedRemoteScope | null>(
    null
  );
  const [authorizedDockScopes, setAuthorizedDockScopes] = useState<AuthorizedRemoteScope[]>([]);
  const [remoteRuntimeAuthReady, setRemoteRuntimeAuthReady] = useState(false);
  const [isRemoteScopeSwitching, setIsRemoteScopeSwitching] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [showTwoFactorPage, setShowTwoFactorPage] = useState(false);
  const [authenticatedAccountLabel, setAuthenticatedAccountLabel] = useState<string | null>(null);
  const [authenticatedAccountSecondaryLabel, setAuthenticatedAccountSecondaryLabel] = useState<
    string | null
  >(null);
  const [authenticatedAccountUsesUserOauth, setAuthenticatedAccountUsesUserOauth] = useState(false);

  const [remoteHeaderDevices, setRemoteHeaderDevices] = useState<RemoteHeaderDeviceOption[]>(() =>
    shouldIgnoreInjectedDeviceSelection
      ? []
      : normalizeRemoteHeaderDevices(injectedRemoteBootstrap, {})
  );
  const isMobileEmbed = detectMobileEmbed();
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => hasMobileBridgeReady());
  const [mobileAuthBootstrapReady, setMobileAuthBootstrapReady] = useState(
    () => !isMobileEmbed || hasMobileRemoteAuthMaterial(deviceId)
  );
  const remoteApiBasePath = getRemoteRuntime().apiBasePath || REMOTE_API_PREFIX;
  const canExposeRemoteRuntimeScope = isAuthenticated;
  const { remoteUserDeviceNameById, refreshRemoteUserDeviceNames } = useRemoteUserDeviceNames({
    client: publicApiClient,
    enabled: isDocumentVisible && canExposeRemoteRuntimeScope && authenticatedAccountUsesUserOauth,
  });
  const [remoteHeaderSelectedDeviceId, setRemoteHeaderSelectedDeviceId] = useState<string | null>(
    shouldIgnoreInjectedDeviceSelection
      ? deviceId || null
      : getRemoteHeaderDeviceIdFromPayload(
          injectedRemoteBootstrap,
          deviceId,
          remoteUserDeviceNameById
        ) ||
          deviceId ||
          null
  );
  const [error, setError] = useState<string | null>(null);
  // Keep transient runtime reachability separate from fatal bootstrap state. An
  // authorized shell and its WebRTC session can remain usable while the stable
  // device alias briefly waits for the runtime generation to answer.
  const [transientBootstrapError, setTransientBootstrapError] = useState<string | null>(null);
  const lastAuthenticatedScopeRef = useRef<{
    workspaceId: string | null;
    deviceId: string | null;
  } | null>(null);
  const rootPublicDevicesAuthMissingRef = useRef(false);
  const latestAuthCheckIdRef = useRef(0);
  const authCheckInFlightScopeRef = useRef<string | null>(null);
  const transientBootstrapRetryAttemptRef = useRef(0);

  const getCurrentRouteDeviceId = useCallback((): string | null => {
    if (typeof window !== 'undefined') {
      const route = matchRemoteRoute(window.location.pathname ?? '');
      if (route.matched && route.deviceId) {
        return route.deviceId;
      }
    }
    return useRemoteRouteStore.getState().deviceId ?? null;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleRemoteDeviceReachable = (event: Event) => {
      const detail = (event as CustomEvent<RemoteDeviceReachableEventDetail>).detail;
      const route = matchRemoteRoute(window.location.pathname ?? '');
      const currentDeviceId = route.deviceId?.trim() || getCurrentRouteDeviceId();
      const currentWorkspaceId = route.workspaceId?.trim() || workspaceReferenceId || null;
      if (detail?.deviceId && currentDeviceId && detail.deviceId !== currentDeviceId) {
        return;
      }
      if (detail?.workspaceId && currentWorkspaceId && detail.workspaceId !== currentWorkspaceId) {
        return;
      }
      setError(currentError => {
        if (!isSelectedDeviceUnavailableError(currentError)) {
          return currentError;
        }
        console.info('[RemoteSurface] Cleared stale device-unavailable state', {
          deviceId: currentDeviceId,
          workspaceId: currentWorkspaceId,
          source: detail?.source ?? null,
        });
        return null;
      });
      setTransientBootstrapError(null);
    };
    window.addEventListener(
      REMOTE_DEVICE_REACHABLE_EVENT,
      handleRemoteDeviceReachable as EventListener
    );
    return () => {
      window.removeEventListener(
        REMOTE_DEVICE_REACHABLE_EVENT,
        handleRemoteDeviceReachable as EventListener
      );
    };
  }, [getCurrentRouteDeviceId, workspaceReferenceId]);

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      apiBasePath: remoteApiBasePath,
      pageBasePath: remoteApiBasePath.replace(/\/api$/, ''),
      apiBaseUrl: resolveRemoteRuntimeApiBaseUrl(remoteApiBasePath),
      authReady: remoteRuntimeAuthReady,
    });
  }, [remoteApiBasePath, remoteRuntimeAuthReady]);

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
    if (hasMobileRemoteAuthMaterial(getCurrentRouteDeviceId())) {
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
      if (hasMobileRemoteAuthMaterial(getCurrentRouteDeviceId())) {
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
    if (shouldIgnoreInjectedDeviceSelection) {
      return;
    }
    const bootstrapDevices = normalizeRemoteHeaderDevices(
      injectedRemoteBootstrap,
      remoteUserDeviceNameById
    );
    if (bootstrapDevices.length > 0) {
      setRemoteHeaderDevices(bootstrapDevices);
    }
    const bootstrapDeviceId = getRemoteHeaderDeviceIdFromPayload(
      injectedRemoteBootstrap,
      deviceId || remoteHeaderSelectedDeviceId || null,
      remoteUserDeviceNameById
    );
    if (bootstrapDeviceId) {
      setRemoteHeaderSelectedDeviceId(bootstrapDeviceId);
    }
  }, [
    deviceId,
    injectedRemoteBootstrap,
    remoteHeaderSelectedDeviceId,
    remoteUserDeviceNameById,
    shouldIgnoreInjectedDeviceSelection,
  ]);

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
    if (
      routeView === 'chat' &&
      !requestedSessionId &&
      !getRemoteSessionToken() &&
      !getRemoteSessionId()
    ) {
      return;
    }
    const routeTarget = resolveLiveRemoteRouteTarget({
      view: routeView,
      sessionId: requestedSessionId,
    });
    const liveRoute = matchRemoteRoute(window.location.pathname ?? '');
    const liveRouteDeviceId = liveRoute.deviceId?.trim() || null;
    if (
      liveRoute.matched &&
      liveRouteDeviceId &&
      liveRoute.workspaceId &&
      effectiveRouteDeviceId &&
      effectiveRouteWorkspaceId &&
      liveRouteDeviceId === effectiveRouteDeviceId &&
      liveRoute.workspaceId === effectiveRouteWorkspaceId &&
      liveRoute.workspaceId === workspaceReferenceId
    ) {
      // Device-list refreshes are presentation updates, not navigation. A temporarily
      // missing device must not replace an explicit route with the first list entry.
      // User selection navigates through pushRoute and still receives normal auth checks.
      if (liveRouteDeviceId !== remoteHeaderSelectedDeviceId) {
        setRemoteHeaderSelectedDeviceId(liveRouteDeviceId);
      }
      return;
    }
    const nextPath = buildRemoteAccessViewPath(remoteHeaderSelectedDeviceId, workspaceReferenceId, {
      page: routeTarget.view,
      sessionId: routeTarget.sessionId,
    });
    if (window.location.pathname !== nextPath) {
      replaceRoute({
        deviceId: remoteHeaderSelectedDeviceId,
        workspaceId: workspaceReferenceId,
        view: routeTarget.view,
        sessionId: routeTarget.sessionId,
      });
    }
  }, [
    isCanonicalDeviceSurface,
    isAuthenticated,
    effectiveRouteDeviceId,
    effectiveRouteWorkspaceId,
    remoteHeaderSelectedDeviceId,
    replaceRoute,
    requestedSessionId,
    resolveLiveRemoteRouteTarget,
    routeView,
    workspaceReferenceId,
  ]);

  const runAuthCheck = useCallback(async () => {
    // A failed callback has not established public authentication. Preserve its
    // specific error instead of replacing it with a workspace/device lookup failure.
    if (hasOAuthCallbackFailed) {
      setIsInitializing(false);
      return;
    }
    const authCheckStartedAt = getTimingNow();
    const logHydrationPhase = (phase: string, details: Record<string, unknown> = {}) => {
      console.info('[RemoteSurface] hydration timing', {
        phase,
        elapsedMs: getElapsedMs(authCheckStartedAt),
        ...details,
      });
    };

    if (showLoginDialog || showTwoFactorPage) {
      logHydrationPhase('skip-dialog-active', { showLoginDialog, showTwoFactorPage });
      setIsInitializing(false);
      return;
    }

    let currentEffectiveDeviceId = deviceId || remoteHeaderSelectedDeviceId;
    if (localRemoteDevHost && !deviceId) {
      const localDevDevice = await loadLocalRemoteDevDevice();
      if (localDevDevice) {
        const localDeviceId = localDevDevice.deviceId;
        const previousEffectiveDeviceId = currentEffectiveDeviceId;
        currentEffectiveDeviceId = localDeviceId;
        setRemoteHeaderDevices(currentDevices => {
          const filtered = currentDevices.filter(device => device.deviceId !== localDeviceId);
          return [localDevDevice, ...filtered];
        });
        setRemoteHeaderSelectedDeviceId(localDeviceId);
        if (previousEffectiveDeviceId !== localDeviceId) {
          const fallbackWorkspaceId =
            workspaceReferenceId || (await loadFirstRemoteWorkspaceReferenceId(localDeviceId));
          if (fallbackWorkspaceId) {
            const routeTarget = resolveLiveRemoteRouteTarget({
              view: routeView,
              sessionId: requestedSessionId,
            });
            replaceRoute({
              deviceId: localDeviceId,
              workspaceId: fallbackWorkspaceId,
              view: routeTarget.view,
              sessionId: routeTarget.sessionId,
            });
            return;
          }
        }
      }
    }

    const effectiveDeviceId = currentEffectiveDeviceId;
    const routeToFirstAvailableUserWorkspace = async (): Promise<
      'routed' | 'no-devices' | 'no-workspaces'
    > => {
      const devicesResponse = await loadRemoteUserDeviceList(publicApiClient, {
        workspaceId: workspaceReferenceId,
        deviceId: effectiveDeviceId,
      });
      if (devicesResponse?.success !== true) {
        throw new Error('Failed to load remote devices');
      }

      const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
      if (userDevices.length === 0) {
        return 'no-devices';
      }

      setRemoteHeaderDevices(userDevices);
      const orderedUserDevices = [
        ...userDevices.filter(device => device.employeeTeam?.role === 'Manager'),
        ...userDevices.filter(
          device =>
            device.isHealthy === true && deviceSupportsWorkspace(device, workspaceReferenceId)
        ),
        ...userDevices.filter(
          device =>
            device.isHealthy !== true && deviceSupportsWorkspace(device, workspaceReferenceId)
        ),
        ...userDevices.filter(device => !deviceSupportsWorkspace(device, workspaceReferenceId)),
      ];
      const seenDeviceIds = new Set<string>();
      for (const userDevice of orderedUserDevices) {
        if (seenDeviceIds.has(userDevice.deviceId)) {
          continue;
        }
        seenDeviceIds.add(userDevice.deviceId);
        const fallbackWorkspaceId =
          resolveManagedWorkspaceId(userDevice, workspaceReferenceId) ??
          (await loadFirstRemoteWorkspaceReferenceId(userDevice.deviceId));
        if (!fallbackWorkspaceId) {
          continue;
        }

        setRemoteHeaderSelectedDeviceId(userDevice.deviceId);
        const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
        replaceRoute({
          deviceId: userDevice.deviceId,
          workspaceId: null,
          view: routeTarget.view,
          sessionId: routeTarget.sessionId,
        });
        return 'routed';
      }

      return 'no-workspaces';
    };

    const refreshRemoteDevicesForSelector = async (
      preferredDeviceId: string | null | undefined,
      fallbackDevices: readonly RemoteHeaderDeviceOption[] = remoteHeaderDevices
    ): Promise<RemoteHeaderDeviceOption[]> => {
      try {
        const devicesResponse = await loadRemoteUserDeviceList(publicApiClient, {
          workspaceId: workspaceReferenceId,
          deviceId: preferredDeviceId ?? effectiveDeviceId,
        });
        const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
        if (userDevices.length === 0) {
          return fallbackDevices.length > 0 ? [...fallbackDevices] : [];
        }
        setRemoteHeaderDevices(userDevices);
        setRemoteHeaderSelectedDeviceId(current =>
          resolveRemoteDeviceSelectionAfterRefresh({
            routeDeviceId: hasExplicitScopedRoute ? effectiveDeviceId : null,
            currentDeviceId: current,
            preferredDeviceId,
            devices: userDevices,
          })
        );
        await refreshRemoteUserDeviceNames().catch(() => undefined);
        return userDevices;
      } catch (error) {
        console.warn('[RemoteSurface] Failed to refresh devices for selector fallback:', error);
        if (fallbackDevices.length > 0) {
          setRemoteHeaderDevices([...fallbackDevices]);
          const preferred = readTrimmedString(preferredDeviceId);
          if (preferred) {
            setRemoteHeaderSelectedDeviceId(current => preferred || current);
          }
          return [...fallbackDevices];
        }
        return [];
      }
    };

    const routeToFirstAccessibleUserDevice = async (
      reason: string,
      options: { excludeCurrentDevice?: boolean } = {}
    ): Promise<boolean> => {
      let userDevices: RemoteHeaderDeviceOption[] = [];
      try {
        const devicesResponse = await loadRemoteUserDeviceList(publicApiClient, {
          workspaceId: workspaceReferenceId,
          deviceId: effectiveDeviceId,
        });
        userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
      } catch (error) {
        if (isMissingPublicAuthenticationError(error)) {
          return false;
        }
        console.warn('[RemoteSurface] Failed to load devices before login recovery:', {
          reason,
          error,
        });
        userDevices = remoteHeaderDevices;
      }

      if (userDevices.length === 0) {
        return false;
      }

      setRemoteHeaderDevices(userDevices);
      const selectedDevice = selectFirstOnlineDevice(userDevices, {
        workspaceId: workspaceReferenceId,
        excludedDeviceId: options.excludeCurrentDevice ? effectiveDeviceId : null,
      });
      if (!selectedDevice) {
        return false;
      }

      const selectedWorkspaceId =
        resolveManagedWorkspaceId(selectedDevice, workspaceReferenceId) ??
        (workspaceReferenceId && deviceSupportsWorkspace(selectedDevice, workspaceReferenceId)
          ? workspaceReferenceId
          : await loadFirstRemoteWorkspaceReferenceId(selectedDevice.deviceId));
      if (!selectedWorkspaceId) {
        return false;
      }

      const liveRoute =
        typeof window !== 'undefined' ? matchRemoteRoute(window.location.pathname ?? '') : null;
      if (
        liveRoute?.deviceId === selectedDevice.deviceId &&
        liveRoute.workspaceId === selectedWorkspaceId
      ) {
        console.info('[RemoteSurface] Skipped no-op accessible-device route', {
          reason,
          deviceId: selectedDevice.deviceId,
          workspaceId: selectedWorkspaceId,
        });
        return false;
      }

      const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
      setRemoteHeaderSelectedDeviceId(selectedDevice.deviceId);
      replaceRoute({
        deviceId: selectedDevice.deviceId,
        workspaceId: selectedWorkspaceId,
        view: routeTarget.view,
        sessionId: routeTarget.sessionId,
      });
      console.info('[RemoteSurface] Routed to accessible user device', {
        reason,
        deviceId: selectedDevice.deviceId,
        workspaceId: selectedWorkspaceId,
        isHealthy: selectedDevice.isHealthy ?? null,
      });
      return true;
    };

    const renderShellForUnavailableSelectedDevice = async (
      payload: RemoteSurfaceAuthPayload | null | undefined,
      preferredDeviceId: string | null | undefined
    ): Promise<void> => {
      const refreshedDevices = await refreshRemoteDevicesForSelector(preferredDeviceId);
      const unavailableMessage =
        readTrimmedString(payload?.message) ??
        (refreshedDevices.length > 0
          ? 'The selected desktop device is offline or unreachable right now.'
          : 'Unable to reach the selected desktop device.');
      const hasRetainedRuntimeAuth = Boolean(
        (workspaceReferenceId || isCanonicalDeviceSurface) &&
        getRemoteSessionId() &&
        getRemoteSessionToken()
      );
      rootPublicDevicesAuthMissingRef.current = false;
      lastAuthenticatedScopeRef.current = {
        workspaceId: workspaceReferenceId ?? null,
        deviceId: readTrimmedString(preferredDeviceId) ?? effectiveDeviceId ?? null,
      };
      if (!hasRetainedRuntimeAuth) {
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
      }
      setIsAuthenticated(true);
      setHasAuthorizedWorkspaceShell(current => current || hasRetainedRuntimeAuth);
      setRemoteRuntimeAuthReady(hasRetainedRuntimeAuth);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setTransientBootstrapError(unavailableMessage);
      setError(hasRetainedRuntimeAuth ? null : unavailableMessage);
    };

    const showUnauthenticatedRemoteLogin = (message: string | null = null) => {
      setIsInitializing(false);
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(canPromptForRemoteLogin);
      setShowTwoFactorPage(false);
      setError(
        message ??
          (canPromptForRemoteLogin
            ? null
            : 'Unable to resolve a remote workspace for this account.')
      );
    };

    logHydrationPhase('start', {
      routeDeviceId: deviceId,
      effectiveDeviceId,
      workspaceReferenceId,
      routeView,
      requestedSessionId,
      localRemoteDevHost,
      localVanityRemoteWorkspaceHost,
    });
    if (!effectiveDeviceId && !localRemoteDevHost) {
      if (rootPublicDevicesAuthMissingRef.current) {
        showUnauthenticatedRemoteLogin();
        return;
      }

      try {
        const deviceWorkspaceResult = await routeToFirstAvailableUserWorkspace();
        rootPublicDevicesAuthMissingRef.current = false;
        if (deviceWorkspaceResult === 'routed') {
          return;
        }

        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        setError(
          deviceWorkspaceResult === 'no-devices'
            ? 'No remote devices are available for this account.'
            : 'No remote workspaces are available for this account.'
        );
        setIsInitializing(false);
        return;
      } catch (deviceLoadError) {
        if (!isMissingPublicAuthenticationError(deviceLoadError)) {
          console.warn(
            '[RemoteSurface] Failed to load user devices for root remote bootstrap:',
            deviceLoadError
          );
        }
        if (isMissingPublicAuthenticationError(deviceLoadError)) {
          rootPublicDevicesAuthMissingRef.current = true;
        }
      }

      showUnauthenticatedRemoteLogin();
      return;
    }

    if (!effectiveDeviceId && localRemoteDevHost) {
      setIsInitializing(false);
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(canPromptForRemoteLogin);
      setShowTwoFactorPage(false);
      setError('Local remote access is not available from this desktop app yet.');
      return;
    }

    if (
      !workspaceReferenceId &&
      effectiveDeviceId &&
      !isCanonicalDeviceSurface &&
      !isConcreteChatSessionWithoutWorkspace
    ) {
      const effectiveDevice = remoteHeaderDevices.find(
        candidate => candidate.deviceId === effectiveDeviceId
      );
      const fallbackWorkspaceId =
        resolveManagedWorkspaceId(effectiveDevice) ??
        (await loadFirstRemoteWorkspaceReferenceId(effectiveDeviceId));
      if (fallbackWorkspaceId) {
        const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
        replaceRoute({
          deviceId: effectiveDeviceId,
          workspaceId: fallbackWorkspaceId,
          view: routeTarget.view,
          sessionId: routeTarget.sessionId,
        });
        return;
      }

      if (!localRemoteDevHost) {
        try {
          const deviceWorkspaceResult = await routeToFirstAvailableUserWorkspace();
          rootPublicDevicesAuthMissingRef.current = false;
          if (deviceWorkspaceResult === 'routed') {
            return;
          }

          setRemoteHeaderSelectedDeviceId(null);
          setAuthenticatedAccountLabel(null);
          setAuthenticatedAccountSecondaryLabel(null);
          setAuthenticatedAccountUsesUserOauth(false);
          setIsAuthenticated(false);
          setRemoteRuntimeAuthReady(false);
          setShowLoginDialog(false);
          setShowTwoFactorPage(false);
          setError(
            deviceWorkspaceResult === 'no-devices'
              ? 'No remote devices are available for this account.'
              : 'No remote workspaces are available for this account.'
          );
          setIsInitializing(false);
          return;
        } catch (deviceLoadError) {
          if (!isMissingPublicAuthenticationError(deviceLoadError)) {
            console.warn(
              '[RemoteSurface] Failed to resolve user devices after selected device had no workspaces:',
              deviceLoadError
            );
          }
          if (isMissingPublicAuthenticationError(deviceLoadError)) {
            rootPublicDevicesAuthMissingRef.current = true;
          }
          setRemoteHeaderSelectedDeviceId(null);
          showUnauthenticatedRemoteLogin();
          return;
        }
      }
    }

    if (
      localRemoteDevHost &&
      effectiveDeviceId &&
      !workspaceReferenceId &&
      !isCanonicalDeviceSurface &&
      !isConcreteChatSessionWithoutWorkspace
    ) {
      const canonicalWorkspaceId = await loadFirstRemoteWorkspaceReferenceId(effectiveDeviceId);
      if (canonicalWorkspaceId) {
        const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
        replaceRoute({
          deviceId: effectiveDeviceId,
          workspaceId: canonicalWorkspaceId,
          view: routeTarget.view,
          sessionId: routeTarget.sessionId,
        });
        return;
      }
      await refreshRemoteUserDeviceNames().catch(() => undefined);
      // Localhost uses the same deny-by-default user authorization as prod.
      // A fresh local domain has no public session cookie yet, so surface the
      // normal login flow instead of presenting missing workspaces as truth.
      if (rootPublicDevicesAuthMissingRef.current || canPromptForRemoteLogin) {
        showUnauthenticatedRemoteLogin();
        return;
      }
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setError('No remote workspaces are available for this local desktop device.');
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setIsInitializing(false);
      return;
    }

    // Bridge credentials are transport inputs, not resolved employee context.
    // Every surface hydrates identity through the same scoped auth response.
    if (
      workspaceReferenceId &&
      effectiveDeviceId &&
      isAuthenticated &&
      remoteRuntimeAuthReady &&
      getRemoteSessionId() &&
      getRemoteSessionToken()
    ) {
      const lastAuthenticatedScope = lastAuthenticatedScopeRef.current;
      if (
        lastAuthenticatedScope?.workspaceId === workspaceReferenceId &&
        lastAuthenticatedScope?.deviceId === effectiveDeviceId
      ) {
        setIsInitializing(false);
        setError(null);
        setTransientBootstrapError(null);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        return;
      }
    }

    const authScopeKey = [
      effectiveDeviceId ?? '',
      workspaceReferenceId ?? '',
      requestedSessionId ?? '',
      routeView,
    ].join(':');
    if (authCheckInFlightScopeRef.current === authScopeKey) {
      logHydrationPhase('auth-check-skipped-in-flight', { authScopeKey });
      return;
    }
    authCheckInFlightScopeRef.current = authScopeKey;
    const authCheckId = latestAuthCheckIdRef.current + 1;
    latestAuthCheckIdRef.current = authCheckId;
    const isCurrentAuthCheck = () => {
      const currentRoute = useRemoteRouteStore.getState();
      return (
        authCheckId === latestAuthCheckIdRef.current &&
        currentRoute.deviceId === routeDeviceId &&
        currentRoute.workspaceId === routeWorkspaceId
      );
    };

    try {
      // Canonical Chats/Tasks URLs omit workspace metadata. Revalidating the
      // same backend-resolved scope must not tear down its chat or roster.
      const retainRuntimeAuth = shouldRetainRemoteBootstrapAuth({
        authenticated: isAuthenticated,
        runtimeAuthReady: remoteRuntimeAuthReady,
        hasSessionCredentials: Boolean(getRemoteSessionId() && getRemoteSessionToken()),
        currentScope: {
          deviceId: effectiveDeviceId ?? null,
          workspaceId:
            effectiveRouteWorkspaceId ??
            workspaceReferenceId ??
            (isCanonicalDeviceSurface ? useRemoteScopeStore.getState().workspaceId : null),
        },
        authenticatedScope: lastAuthenticatedScopeRef.current,
      });
      setIsInitializing(!retainRuntimeAuth);
      if (!retainRuntimeAuth) setRemoteRuntimeAuthReady(false);
      const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
        const publicChatSessionId =
          isConcreteChatSessionWithoutWorkspace &&
          typeof requestedSessionId === 'string' &&
          requestedSessionId.trim().length > 0
            ? requestedSessionId.trim()
            : null;
        const result = await checkRemoteSurfaceAuth({
          workspaceId: workspaceReferenceId,
          deviceId: effectiveDeviceId,
          includeRemoteSessionToken,
          ...(publicChatSessionId
            ? {
                headers: {
                  'x-aglit-public-chat-session': publicChatSessionId,
                  'X-Aglit-Auth-Mode': 'session',
                },
              }
            : {}),
        });
        return result;
      };

      let { ok, status, payload } = await runCheckAuthRequest(true);
      logHydrationPhase('auth-response', {
        ok,
        status,
        reason: readTrimmedString(payload?.reason),
        authenticated: payload?.authenticated === true,
        requiresTwoFactor: payload?.requiresTwoFactor === true,
        requiresEmail: payload?.requiresEmail === true,
        selectedDeviceId:
          typeof payload?.selectedDeviceId === 'string' ? payload.selectedDeviceId.trim() : null,
        workspaceId: typeof payload?.workspaceId === 'string' ? payload.workspaceId.trim() : null,
      });
      if (!isCurrentAuthCheck()) return;
      if (getRemoteSessionToken() && !ok && shouldRetryRemoteAuthCheckWithoutSession(payload)) {
        clearStaleRemoteWorkspaceSessionState();
        ({ ok, status, payload } = await runCheckAuthRequest(false));
        logHydrationPhase('auth-response-retry', {
          ok,
          status,
          reason: readTrimmedString(payload?.reason),
          authenticated: payload?.authenticated === true,
        });
      }

      const currentRouteDeviceId = getCurrentRouteDeviceId();
      if (
        !isCurrentAuthCheck() ||
        (effectiveDeviceId && currentRouteDeviceId && currentRouteDeviceId !== effectiveDeviceId)
      ) {
        logHydrationPhase('stale-auth-response-ignored', {
          authCheckId,
          latestAuthCheckId: latestAuthCheckIdRef.current,
          effectiveDeviceId,
          currentRouteDeviceId,
        });
        return;
      }

      const resolvedContext = applyRemoteResolvedContextPayload(payload);
      const normalizedDevices = normalizeRemoteHeaderDevices(payload, remoteUserDeviceNameById);
      if (normalizedDevices.length > 0) {
        setRemoteHeaderDevices(normalizedDevices);
      }

      const payloadDeviceId = getRemoteHeaderDeviceIdFromPayload(
        payload,
        effectiveDeviceId,
        remoteUserDeviceNameById
      );
      if (payloadDeviceId) {
        setRemoteHeaderSelectedDeviceId(payloadDeviceId);
      }

      // A challenge response can be HTTP 200 and carry authenticated=true because the
      // public email/session is valid, but it is not a remote runtime session yet.
      // Route it to the 2FA UI before attempting key/bootstrap material repair.
      if (ok && payload?.requiresTwoFactor === true) {
        const requiresEmail = payload?.requiresEmail === true;
        rootPublicDevicesAuthMissingRef.current = false;
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteWorkspaceSessionState();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        setShowLoginDialog(canPromptForRemoteLogin && requiresEmail);
        setShowTwoFactorPage(canPromptForRemoteLogin && !requiresEmail);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setIsInitializing(false);
        return;
      }

      if (ok && payload?.authenticated === true) {
        setHasAuthorizedWorkspaceShell(true);
        const validatedScope = {
          deviceId: payloadDeviceId || effectiveDeviceId || null,
          workspaceId: resolvedContext?.workspaceId?.trim() || workspaceReferenceId || null,
        };
        setAuthorizedRemoteScope(validatedScope);
        if (validatedScope.deviceId) {
          setAuthorizedDockScopes(current =>
            current.some(scope => isAuthorizedRemoteScope(scope, validatedScope))
              ? current
              : [...current, validatedScope]
          );
        }
        if (payload?.aglitAccess) {
          applyWorkspaceAccessPayload(payload.aglitAccess);
        }
        const resolvedWorkspaceId =
          typeof resolvedContext?.workspaceId === 'string' &&
          resolvedContext.workspaceId.trim().length > 0
            ? resolvedContext.workspaceId.trim()
            : null;
        const canonicalWorkspaceId =
          resolvedWorkspaceId ??
          (!workspaceReferenceId && (payloadDeviceId || effectiveDeviceId)
            ? await loadFirstRemoteWorkspaceReferenceId(
                (payloadDeviceId || effectiveDeviceId) as string
              )
            : null);
        if (!isCanonicalDeviceSurface && !workspaceReferenceId && canonicalWorkspaceId) {
          rootPublicDevicesAuthMissingRef.current = false;
          const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
          replaceRoute({
            deviceId: payloadDeviceId || effectiveDeviceId,
            workspaceId: canonicalWorkspaceId,
            view: routeTarget.view,
            sessionId: routeTarget.sessionId,
          });
          return;
        }
        if (
          !isMobileEmbed &&
          !isCanonicalDeviceSurface &&
          localVanityRemoteWorkspaceHost &&
          resolvedWorkspaceId &&
          resolvedWorkspaceId !== workspaceReferenceId
        ) {
          const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
          replaceRoute({
            deviceId: payloadDeviceId || effectiveDeviceId,
            workspaceId: resolvedWorkspaceId,
            view: routeTarget.view,
            sessionId: routeTarget.sessionId,
          });
        }

        // The global device list is a cookie-authenticated KV-backed read. Start it as soon as
        // public auth succeeds so the selector is not limited to the scoped bootstrap device
        // while runtime key binding and account-label hydration finish.
        const userDevicesStartedAt = getTimingNow();
        const userDevicesRequest = loadRemoteUserDeviceList(publicApiClient, {
          workspaceId: resolvedWorkspaceId || workspaceReferenceId,
          deviceId: payloadDeviceId || effectiveDeviceId,
        })
          .then(devicesResponse => {
            console.info('[RemoteSurface] user device list loaded', {
              elapsedMs: getElapsedMs(userDevicesStartedAt),
              deviceCount: Array.isArray(devicesResponse?.devices)
                ? devicesResponse.devices.length
                : 0,
            });
            return devicesResponse;
          })
          .catch((error: unknown) => {
            console.warn('[RemoteSurface] Failed to load authenticated user device list', {
              elapsedMs: getElapsedMs(userDevicesStartedAt),
              error,
            });
            return null;
          });

        const [signingReady, encryptionReady] = await Promise.all([
          runtimeAPI.hasSecuritySigningKey().catch(() => false),
          runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
        ]);
        let storedEncryptionMatchesServer = true;
        const serverStoredClientKey =
          typeof payload?.clientEncryptionPublicKey === 'string'
            ? payload.clientEncryptionPublicKey.trim()
            : '';
        if (!isMobileEmbed && serverStoredClientKey && encryptionReady) {
          const localEncryptionInfo = await runtimeAPI
            .getSecurityEncryptionKeyInfo()
            .catch((error: unknown) => {
              console.warn('[RemoteSurface] Failed to read stored encryption key info:', error);
              return null;
            });
          if (!isCurrentAuthCheck()) return;
          storedEncryptionMatchesServer =
            localEncryptionInfo?.publicKeyBase64 === serverStoredClientKey &&
            localEncryptionInfo.hasServerKey;
          if (!storedEncryptionMatchesServer) {
            console.warn('[RemoteSurface] Stored encryption key mismatch', {
              localKeyPrefix: localEncryptionInfo?.publicKeyBase64?.slice(0, 16) ?? null,
              serverKeyPrefix: serverStoredClientKey.slice(0, 16),
            });
            clearStaleRemoteWorkspaceSessionState();
            await runtimeAPI.clearSecurityEncryptionKey().catch((error: unknown) => {
              console.warn('[RemoteSurface] Failed to clear stale encryption key:', error);
            });
          }
        }

        let freshAuthenticationPayload: RemoteSurfaceAuthPayload | null = null;
        const authenticateWithFreshKeyBinding =
          async (): Promise<PublicApiSecurityBootstrapResult | null> => {
            const injectedRemoteUserEmail =
              typeof window !== 'undefined'
                ? readTrimmedString((window as any).__AGLIT_REMOTE_USER_EMAIL__)?.toLowerCase()
                : null;
            const fallbackAuthenticatedEmail =
              (typeof payload?.authenticatedEmail === 'string'
                ? payload.authenticatedEmail.trim().toLowerCase()
                : null) ?? injectedRemoteUserEmail;

            const authenticateClientInstanceId = getRemoteSessionClientId();
            const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
              clientInstanceId: authenticateClientInstanceId,
              logPrefix: '[RemoteSurface]',
              authenticatedEmail: fallbackAuthenticatedEmail,
              request: async authBody => {
                if (!isCurrentAuthCheck()) return null;
                const authenticateResult = await authenticateRemoteSurface({
                  workspaceId: resolvedWorkspaceId || workspaceReferenceId,
                  deviceId: payloadDeviceId || effectiveDeviceId || undefined,
                  body: {
                    ...authBody,
                    ...(resolvedWorkspaceId || workspaceReferenceId
                      ? { workspaceId: resolvedWorkspaceId || workspaceReferenceId }
                      : {}),
                    ...(payloadDeviceId || effectiveDeviceId
                      ? { deviceId: payloadDeviceId || effectiveDeviceId }
                      : {}),
                  },
                });
                if (!isCurrentAuthCheck()) return null;
                freshAuthenticationPayload = authenticateResult.payload;
                return authenticateResult.ok && authenticateResult.payload?.authenticated === true
                  ? authenticateResult.payload
                  : null;
              },
            });
            const authenticatePayload = result?.payload ?? null;
            if (authenticatePayload) {
              freshAuthenticationPayload = authenticatePayload as RemoteSurfaceAuthPayload;
            }

            if (authenticatePayload?.authenticated === true && result?.bootstrap) {
              const serverEncryptionPublicKey =
                typeof authenticatePayload?.serverEncryptionPublicKey === 'string'
                  ? authenticatePayload.serverEncryptionPublicKey.trim()
                  : null;
              const authenticatedEmail =
                fallbackAuthenticatedEmail ??
                (typeof authenticatePayload?.authenticatedEmail === 'string'
                  ? authenticatePayload.authenticatedEmail.trim().toLowerCase()
                  : null);

              if (!authenticatedEmail || !serverEncryptionPublicKey) {
                return null;
              }

              return result.bootstrap;
            }

            return null;
          };

        const payloadSessionToken = readTrimmedString(payload?.sessionToken);
        const payloadSessionId =
          readTrimmedString(payload?.remoteSessionId) ?? readTrimmedString(payload?.sessionId);
        const isWorkspaceBootstrapFallback = isWorkspaceBootstrapFallbackPayload(payload);
        if (isWorkspaceBootstrapFallback && (!payloadSessionId || !payloadSessionToken)) {
          const fetchedUserEmail = await fetchRemoteAuthenticatedAccountEmail().catch(() => null);
          const accountState = buildRemoteAuthenticatedAccountState({
            authenticatedEmail: payload?.authenticatedEmail,
            fetchedUserEmail,
          });
          if (fetchedUserEmail) {
            await userDevicesRequest.then(devicesResponse => {
              if (!devicesResponse) {
                return;
              }
              const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
              if (userDevices.length === 0) {
                return;
              }
              setRemoteHeaderDevices(userDevices);
              const authenticatedDeviceId = payloadDeviceId || effectiveDeviceId || null;
              const selectedUserDevice = authenticatedDeviceId
                ? userDevices.find(device => device.deviceId === authenticatedDeviceId)
                : null;
              setRemoteHeaderSelectedDeviceId(current => {
                const currentDeviceId = readTrimmedString(current);
                if (
                  currentDeviceId &&
                  userDevices.some(device => device.deviceId === currentDeviceId)
                ) {
                  return currentDeviceId;
                }
                return selectedUserDevice?.deviceId ?? payloadDeviceId ?? userDevices[0]!.deviceId;
              });
            });
            await refreshRemoteUserDeviceNames();
          }
          setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
          setAuthenticatedAccountLabel(accountState.label);
          setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
          // A scoped fallback proves the user may enter the workspace, but it is
          // not authentication state or a usable runtime session by itself.
          // Continue into the single fresh key/session binding below and commit
          // isAuthenticated + remoteRuntimeAuthReady together only after it succeeds.
        }
        let bootstrap: PublicApiSecurityBootstrapResult | null = null;
        if (
          !payloadSessionId ||
          !payloadSessionToken ||
          !signingReady ||
          !encryptionReady ||
          !storedEncryptionMatchesServer
        ) {
          logHydrationPhase('key-bootstrap-start', {
            hasPayloadSessionId: Boolean(payloadSessionId),
            hasPayloadSessionToken: Boolean(payloadSessionToken),
            signingReady,
            encryptionReady,
            storedEncryptionMatchesServer,
          });
          try {
            bootstrap = await authenticateWithFreshKeyBinding();
            logHydrationPhase('key-bootstrap-done', {
              success: Boolean(bootstrap?.sessionId && bootstrap?.sessionToken),
            });
            // Ensure the encryption key from the fresh binding commit is fully stored before
            // marking the surface ready. This prevents races where remoteRuntimeAuthReady becomes
            // true but getDerivedAesKey still sees missing material (leading to "no_encryption_key"
            // on subsequent /remote-access requests, chat loads, session-assets, and webrtc signaling
            // for rdw-* streams).
            await runtimeAPI.waitForSecurityCredentialUpdate();
          } catch (repairError) {
            console.warn('[RemoteSurface] Key repair failed:', repairError);
            logHydrationPhase('key-bootstrap-error', {
              error: repairError instanceof Error ? repairError.message : String(repairError),
            });
          }
        }

        if (!isCurrentAuthCheck()) return;
        if (!bootstrap) {
          logHydrationPhase('apply-bootstrap-payload-start');
          bootstrap = await runtimeAPI.applySecurityBootstrapPayload(payload, {
            logPrefix: '[RemoteSurface]',
          });
          logHydrationPhase('apply-bootstrap-payload-done', {
            success: Boolean(bootstrap?.sessionId && bootstrap?.sessionToken),
          });
          // Same wait after direct payload apply (e.g. when server provided bootstrap in initial payload)
          // to guarantee encryption material is persisted before enabling remote requests/streams.
          await runtimeAPI.waitForSecurityCredentialUpdate();
        }

        const finalRemoteSessionId = bootstrap.sessionId ?? getRemoteSessionId();
        const finalRemoteSessionToken = bootstrap.sessionToken ?? getRemoteSessionToken();
        if (!finalRemoteSessionId || !finalRemoteSessionToken) {
          const lastAuthenticationPayload =
            freshAuthenticationPayload as RemoteSurfaceAuthPayload | null;
          const tunnelUnreachable =
            isTunnelUnreachablePayload(payload) ||
            isTunnelUnreachablePayload(lastAuthenticationPayload) ||
            isTransientRemoteDeviceTransportFailure(status, lastAuthenticationPayload) ||
            isTransientRemoteDeviceTransportFailure(status, payload);
          if (tunnelUnreachable) {
            await renderShellForUnavailableSelectedDevice(
              payload,
              payloadDeviceId || effectiveDeviceId || null
            );
            return;
          }
          const reason =
            readTrimmedString(lastAuthenticationPayload?.reason) ??
            readTrimmedString(lastAuthenticationPayload?.error) ??
            readTrimmedString(payload?.reason) ??
            readTrimmedString(payload?.error) ??
            'no_encryption_key';
          const requiresEmail =
            lastAuthenticationPayload?.requiresEmail === true || payload?.requiresEmail === true;
          // Only the explicit server flag for 2FA challenge. Setup reasons are for repair, not 2FA UI.
          const requiresTwoFactor =
            !tunnelUnreachable &&
            (lastAuthenticationPayload?.requiresTwoFactor === true ||
              payload?.requiresTwoFactor === true);
          console.warn(
            '[RemoteSurface] Authenticated response missing runtime bootstrap material',
            {
              reason,
              requiresEmail,
              requiresTwoFactor,
              hasSessionId: Boolean(finalRemoteSessionId),
              hasSessionToken: Boolean(finalRemoteSessionToken),
            }
          );
          logHydrationPhase('missing-runtime-bootstrap-material', {
            reason,
            requiresEmail,
            requiresTwoFactor,
            hasSessionId: Boolean(finalRemoteSessionId),
            hasSessionToken: Boolean(finalRemoteSessionToken),
          });
          if (
            !hasExplicitScopedRoute &&
            (await routeToFirstAccessibleUserDevice('missing-runtime-bootstrap-material'))
          ) {
            return;
          }
          if (canPromptForRemoteLogin && requiresTwoFactor) {
            setAuthenticatedAccountLabel(null);
            setAuthenticatedAccountSecondaryLabel(null);
            setAuthenticatedAccountUsesUserOauth(false);
            setIsAuthenticated(false);
            setRemoteRuntimeAuthReady(false);
            setError(null);
            setShowLoginDialog(false);
            setShowTwoFactorPage(true);
            return;
          }
          lastAuthenticatedScopeRef.current = null;
          clearStaleRemoteWorkspaceSessionState();
          setAuthenticatedAccountLabel(null);
          setAuthenticatedAccountSecondaryLabel(null);
          setAuthenticatedAccountUsesUserOauth(false);
          setIsAuthenticated(false);
          setRemoteRuntimeAuthReady(false);
          setError(
            canPromptForRemoteLogin && (requiresEmail || requiresTwoFactor)
              ? null
              : 'The device connection could not finish authentication. Retry the connection.'
          );
          setShowLoginDialog(canPromptForRemoteLogin && requiresEmail && !requiresTwoFactor);
          setShowTwoFactorPage(canPromptForRemoteLogin && requiresTwoFactor);
          return;
        }

        const initialAccountState = buildRemoteAuthenticatedAccountState({
          authenticatedEmail: payload?.authenticatedEmail,
          fetchedUserEmail: null,
        });
        setAuthenticatedAccountUsesUserOauth(initialAccountState.includeUserOauth);
        setAuthenticatedAccountLabel(initialAccountState.label);
        setAuthenticatedAccountSecondaryLabel(initialAccountState.secondaryLabel);
        setError(null);
        setTransientBootstrapError(null);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        setIsAuthenticated(true);
        setRemoteRuntimeAuthReady(true);
        lastAuthenticatedScopeRef.current = {
          workspaceId: resolvedWorkspaceId || workspaceReferenceId || null,
          deviceId: payloadDeviceId || effectiveDeviceId || null,
        };
        logHydrationPhase('runtime-ready', {
          workspaceId: resolvedWorkspaceId || workspaceReferenceId || null,
          deviceId: payloadDeviceId || effectiveDeviceId || null,
          hadBootstrapPayload: Boolean(bootstrap),
        });

        void (async () => {
          const metadataStartedAt = getTimingNow();
          try {
            const [fetchedUserEmail, devicesResponse] = await Promise.all([
              fetchRemoteAuthenticatedAccountEmail(),
              userDevicesRequest,
            ]);
            const accountState = buildRemoteAuthenticatedAccountState({
              authenticatedEmail: payload?.authenticatedEmail,
              fetchedUserEmail,
            });
            setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
            setAuthenticatedAccountLabel(accountState.label);
            setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
            if (devicesResponse) {
              const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
              if (userDevices.length > 0) {
                const authenticatedDeviceId = payloadDeviceId || effectiveDeviceId || null;
                // Runtime bootstrap just completed through this device's stable alias. That
                // reachability proof is newer and stronger than the eventually-consistent
                // `lastSeen` projection returned by /me/devices. Do not let the metadata refresh
                // immediately paint a working device offline again.
                const refreshedUserDevices = authenticatedDeviceId
                  ? userDevices.map(device =>
                      device.deviceId === authenticatedDeviceId
                        ? { ...device, isHealthy: true as const }
                        : device
                    )
                  : userDevices;
                setRemoteHeaderDevices(refreshedUserDevices);
                const selectedUserDevice = authenticatedDeviceId
                  ? refreshedUserDevices.find(device => device.deviceId === authenticatedDeviceId)
                  : null;
                setRemoteHeaderSelectedDeviceId(current => {
                  const currentDeviceId = readTrimmedString(current);
                  if (
                    currentDeviceId &&
                    refreshedUserDevices.some(device => device.deviceId === currentDeviceId)
                  ) {
                    return currentDeviceId;
                  }
                  return (
                    selectedUserDevice?.deviceId ??
                    payloadDeviceId ??
                    refreshedUserDevices[0]!.deviceId
                  );
                });
              }
            }
            if (accountState.email) {
              await refreshRemoteUserDeviceNames();
            }
            console.info('[RemoteSurface] hydration metadata refresh complete', {
              elapsedMs: getElapsedMs(metadataStartedAt),
              totalElapsedMs: getElapsedMs(authCheckStartedAt),
              fetchedUserEmail: Boolean(fetchedUserEmail),
              authenticatedEmail: Boolean(accountState.email),
            });
          } catch (error) {
            console.warn('[RemoteSurface] hydration metadata refresh failed', {
              elapsedMs: getElapsedMs(metadataStartedAt),
              totalElapsedMs: getElapsedMs(authCheckStartedAt),
              error,
            });
          }
        })();
        return;
      }

      // Only the explicit server flag for 2FA challenge. Setup reasons trigger repair in lower layers.
      const requiresTwoFactor = payload?.requiresTwoFactor === true;
      const requiresEmail = payload?.requiresEmail === true;

      // Transport failures must be classified before authentication failures. The
      // worker can return a metadata-safe 401 with `tunnel_unreachable` while the
      // public account remains valid but the selected runtime is offline. Clearing
      // the session in that case remounts the generic shell even though a concrete
      // chat URL remains authoritative.
      if (isTransientRemoteDeviceTransportFailure(status, payload)) {
        if (
          !hasExplicitScopedRoute &&
          (await routeToFirstAccessibleUserDevice('transient-device-transport-failure', {
            excludeCurrentDevice: true,
          }))
        ) {
          return;
        }
        await renderShellForUnavailableSelectedDevice(
          payload,
          payloadDeviceId || effectiveDeviceId || null
        );
        return;
      }

      if (status === 401) {
        setHasAuthorizedWorkspaceShell(false);
        setAuthorizedRemoteScope(null);
        setAuthorizedDockScopes([]);
        rootPublicDevicesAuthMissingRef.current = false;
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteWorkspaceSessionState();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        // An employee URL is a concrete destination. Leaving initialization set
        // keeps the shell on the loading mark after auth is missing.
        const canShowLogin = canPromptForRemoteLogin || Boolean(effectiveDeviceId);
        setShowLoginDialog(canShowLogin && !requiresTwoFactor);
        setShowTwoFactorPage(canShowLogin && requiresTwoFactor && !requiresEmail);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setIsInitializing(false);
        return;
      }
      if (ok && requiresTwoFactor) {
        rootPublicDevicesAuthMissingRef.current = false;
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteWorkspaceSessionState();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        setShowLoginDialog(canPromptForRemoteLogin && requiresEmail);
        setShowTwoFactorPage(canPromptForRemoteLogin && !requiresEmail);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setIsInitializing(false);
        return;
      }

      if (effectiveDeviceId && status >= 500) {
        if (
          !hasExplicitScopedRoute &&
          (await routeToFirstAccessibleUserDevice('device-server-error', {
            excludeCurrentDevice: true,
          }))
        ) {
          return;
        }
        await renderShellForUnavailableSelectedDevice(
          payload,
          payloadDeviceId || effectiveDeviceId || null
        );
        return;
      }

      lastAuthenticatedScopeRef.current = null;
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      clearStaleRemoteWorkspaceSessionState();
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote workspace access.'
      );
    } catch (authError) {
      if (!isCurrentAuthCheck()) return;
      console.error('[RemoteSurface] Auth check failed:', authError);
      if (isAuthenticationRequiredError(authError)) {
        setHasAuthorizedWorkspaceShell(false);
        setAuthorizedRemoteScope(null);
        setAuthorizedDockScopes([]);
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteWorkspaceSessionState();
        setAuthenticatedAccountLabel(null);
        setAuthenticatedAccountSecondaryLabel(null);
        setAuthenticatedAccountUsesUserOauth(false);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setShowLoginDialog(canPromptForRemoteLogin);
        setShowTwoFactorPage(false);
        setError(null);
        return;
      }
      if (effectiveDeviceId) {
        await renderShellForUnavailableSelectedDevice(null, effectiveDeviceId);
        return;
      }
      lastAuthenticatedScopeRef.current = null;
      clearStaleRemoteWorkspaceSessionState();
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setError('Unable to validate remote access. Please sign in again.');
    } finally {
      if (authCheckInFlightScopeRef.current === authScopeKey) {
        authCheckInFlightScopeRef.current = null;
      }
      if (isCurrentAuthCheck()) {
        setIsRemoteScopeSwitching(false);
        setIsInitializing(false);
      }
    }
  }, [
    bootstrapRouteTarget,
    hasOAuthCallbackFailed,
    canPromptForRemoteLogin,
    deviceId,
    effectiveRouteWorkspaceId,
    isAuthenticated,
    remoteRuntimeAuthReady,
    localVanityRemoteWorkspaceHost,
    localRemoteDevHost,
    isCanonicalDeviceSurface,
    getCurrentRouteDeviceId,
    hasExplicitScopedRoute,
    publicApiClient,
    refreshRemoteUserDeviceNames,
    remoteHeaderSelectedDeviceId,
    remoteUserDeviceNameById,
    replaceRoute,
    requestedSessionId,
    resolveLiveRemoteRouteTarget,
    routeView,
    routeDeviceId,
    routeWorkspaceId,
    showLoginDialog,
    showTwoFactorPage,
    workspaceReferenceId,
    isMobileEmbed,
    isConcreteChatSessionWithoutWorkspace,
  ]);

  const runAuthCheckRef = useRef(runAuthCheck);
  runAuthCheckRef.current = runAuthCheck;

  useEffect(() => {
    if (!isOAuthCallbackPending || typeof window === 'undefined') {
      return;
    }

    let cancelled = false;
    const completeOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);
      const providerError = params.get('error');
      const code = params.get('code');
      const state = params.get('state');
      if (providerError || !code || !state) {
        if (!cancelled) {
          setHasOAuthCallbackFailed(true);
          setError(providerError || 'The OAuth callback was missing required parameters.');
          setIsInitializing(false);
          setIsOAuthCallbackPending(false);
        }
        return;
      }

      const savedState = consumeHostedOAuthState();
      if (!savedState || savedState !== state) {
        if (!cancelled) {
          setHasOAuthCallbackFailed(true);
          setError('The OAuth login state did not match. Please sign in again.');
          setIsInitializing(false);
          setIsOAuthCallbackPending(false);
        }
        return;
      }

      try {
        const payload = await publicApiClient.invoke('/users/create-with-oauth', {
          provider: 'google',
          authorizationCode: code,
          redirectUri: `${window.location.origin}/oauth/callback`,
          oauthClientId: GOOGLE_WEB_CLIENT_ID,
        });
        if (typeof payload.sessionId === 'string' && payload.sessionId.trim()) {
          setPublicChatAuthSessionId(payload.sessionId);
        }
        if (cancelled) {
          return;
        }
        setHasOAuthCallbackFailed(false);
        window.history.replaceState(null, '', '/');
        invalidateRemoteUserDeviceListCache();
        rootPublicDevicesAuthMissingRef.current = false;
        setError(null);
        setIsInitializing(true);
        setIsOAuthCallbackPending(false);
        void runAuthCheckRef.current();
      } catch (oauthError) {
        if (!cancelled) {
          setHasOAuthCallbackFailed(true);
          setError(
            oauthError instanceof Error && oauthError.message.trim()
              ? oauthError.message
              : 'Unable to complete Google sign-in.'
          );
          setIsInitializing(false);
          setIsOAuthCallbackPending(false);
        }
      }
    };

    void completeOAuthCallback();
    return () => {
      cancelled = true;
    };
  }, [isOAuthCallbackPending, publicApiClient]);

  useRemoteAuthBootstrapEffect({
    deviceId,
    isOAuthCallbackPending,
    hasOAuthCallbackFailed,
    isMobileEmbed,
    mobileAuthBootstrapReady,
    mobileBridgeReady,
    requestedSessionId,
    routeView,
    workspaceReferenceId,
    runAuthCheckRef,
  });

  useEffect(() => {
    if (!isDocumentVisible) {
      return;
    }
    const retryableBootstrapError = transientBootstrapError ?? error;
    if (!isSelectedDeviceUnavailableError(retryableBootstrapError)) {
      transientBootstrapRetryAttemptRef.current = 0;
      return;
    }
    if (isInitializing || showLoginDialog || showTwoFactorPage) {
      return;
    }

    const retryIndex = Math.min(
      transientBootstrapRetryAttemptRef.current,
      TRANSIENT_REMOTE_BOOTSTRAP_RETRY_DELAYS_MS.length - 1
    );
    const retryDelayMs = TRANSIENT_REMOTE_BOOTSTRAP_RETRY_DELAYS_MS[retryIndex];
    const timer = window.setTimeout(() => {
      transientBootstrapRetryAttemptRef.current += 1;
      console.info('[RemoteSurface] Retrying transient device bootstrap failure', {
        attempt: transientBootstrapRetryAttemptRef.current,
        deviceId: getCurrentRouteDeviceId(),
        workspaceId: workspaceReferenceId,
      });
      setIsInitializing(true);
      setIsRemoteScopeSwitching(false);
      void runAuthCheckRef.current();
    }, retryDelayMs);

    return () => window.clearTimeout(timer);
  }, [
    error,
    getCurrentRouteDeviceId,
    isInitializing,
    isDocumentVisible,
    showLoginDialog,
    showTwoFactorPage,
    transientBootstrapError,
    workspaceReferenceId,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleRemoteSessionAuthRequired = (event: Event) => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      const reason =
        event instanceof CustomEvent && typeof event.detail?.reason === 'string'
          ? event.detail.reason
          : null;
      if (
        reason !== 'csrf_invalid' &&
        reason !== 'public_session_expired' &&
        reason !== 'remote_session_forbidden'
      ) {
        return;
      }
      void runAuthCheck();
    };
    window.addEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired);
    return () => {
      window.removeEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired);
    };
  }, [runAuthCheck]);

  useEffect(() => {
    return () => {
      clearRemoteResolvedContext();
    };
  }, [clearRemoteResolvedContext]);

  useEffect(() => {
    if (isAuthenticated && workspaceReferenceId) {
      setSelectedWorkspaceId(workspaceReferenceId, { selectionMode: 'auto' });
    }
  }, [isAuthenticated, setSelectedWorkspaceId, workspaceReferenceId]);

  useEffect(() => {
    setSessionInitAgentId(resolvedSessionInitAgentId);
  }, [resolvedSessionInitAgentId, setSessionInitAgentId]);

  useEffect(() => {
    if (!workspaceReferenceId && !isCanonicalDeviceSurface) {
      clearRemoteResolvedContext();
    }
  }, [clearRemoteResolvedContext, isCanonicalDeviceSurface, workspaceReferenceId]);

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
    () => applyRemoteUserDeviceNames(remoteHeaderDevices, remoteUserDeviceNameById),
    [remoteHeaderDevices, remoteUserDeviceNameById]
  );
  const effectiveRemoteHeaderSelectedDeviceId =
    deviceId || remoteHeaderSelectedDeviceId || effectiveRemoteHeaderDevices[0]?.deviceId || null;
  const hasOptimisticRemoteShellContext = Boolean(
    (workspaceReferenceId || isCanonicalDeviceSurface) &&
    (isRemoteAccessAuthReady() || (getRemoteSessionToken() && getRemoteSessionId()))
  );
  const canRenderShellForSelectedDeviceError = Boolean(
    !isRemoteScopeSwitching &&
    isSelectedDeviceUnavailableError(error) &&
    isAuthorizedRemoteScope(authorizedRemoteScope, {
      deviceId: effectiveRemoteHeaderSelectedDeviceId || routeDeviceId || deviceId || null,
      workspaceId: workspaceReferenceId || null,
    }) &&
    (workspaceReferenceId || isCanonicalDeviceSurface) &&
    (effectiveRemoteHeaderDevices.length > 0 ||
      effectiveRemoteHeaderSelectedDeviceId ||
      routeDeviceId ||
      deviceId)
  );
  const remoteViewRequiresWorkspace =
    routeView === 'new-chat' || routeView === 'home' || routeView === 'chat';
  const requiresWorkspaceBootstrap =
    !isCanonicalDeviceSurface &&
    remoteViewRequiresWorkspace &&
    (!workspaceReferenceId ||
      !(routeDeviceId || effectiveRemoteHeaderSelectedDeviceId || deviceId));
  const status: RemoteBootstrapStatus = showTwoFactorPage
    ? 'needs_2fa'
    : showLoginDialog
      ? 'needs_email'
      : error && !canRenderShellForSelectedDeviceError
        ? 'error'
        : canRenderShellForSelectedDeviceError
          ? 'authenticated'
          : requiresWorkspaceBootstrap
            ? 'booting'
            : canRenderRemoteAuthenticatedScope({
                  isSwitching: isRemoteScopeSwitching,
                  authorizedShell: hasAuthorizedWorkspaceShell,
                  runtimeReady: remoteRuntimeAuthReady,
                  authenticated: isAuthenticated,
                  optimisticContext: hasOptimisticRemoteShellContext,
                  authorizedUnavailableScope: canRenderShellForSelectedDeviceError,
                })
              ? 'authenticated'
              : isRemoteScopeSwitching || isInitializing
                ? 'booting'
                : 'needs_email';

  useEffect(() => {
    console.info('[RemoteSurface] bootstrapStatus', {
      status,
      isInitializing,
      isRemoteScopeSwitching,
      isAuthenticated,
      remoteRuntimeAuthReady,
      showLoginDialog,
      showTwoFactorPage,
      error,
      deviceId,
      routeDeviceId,
      workspaceReferenceId,
      effectiveRemoteHeaderSelectedDeviceId,
      requiresWorkspaceBootstrap,
      remoteHeaderDeviceCount: effectiveRemoteHeaderDevices.length,
    });
  }, [
    deviceId,
    effectiveRemoteHeaderDevices.length,
    effectiveRemoteHeaderSelectedDeviceId,
    error,
    isAuthenticated,
    isInitializing,
    isRemoteScopeSwitching,
    remoteRuntimeAuthReady,
    requiresWorkspaceBootstrap,
    routeDeviceId,
    showLoginDialog,
    showTwoFactorPage,
    status,
    workspaceReferenceId,
  ]);

  useEffect(() => {
    const hasResolvedDeviceContext = Boolean(
      effectiveRemoteHeaderSelectedDeviceId || routeDeviceId || deviceId
    );
    const staleNoDevicesError =
      typeof error === 'string' && error.includes('No remote devices are available');
    if (!staleNoDevicesError || !hasResolvedDeviceContext) {
      return;
    }

    console.info('[RemoteSurface] Clearing stale no-device error after device resolution.', {
      error,
      routeDeviceId,
      deviceId,
      effectiveRemoteHeaderSelectedDeviceId,
      remoteHeaderDeviceCount: effectiveRemoteHeaderDevices.length,
      workspaceReferenceId,
    });

    setError(null);
    if (!workspaceReferenceId && !isInitializing) {
      setIsInitializing(true);
      void runAuthCheck();
    }
  }, [
    deviceId,
    effectiveRemoteHeaderDevices.length,
    effectiveRemoteHeaderSelectedDeviceId,
    error,
    isInitializing,
    routeDeviceId,
    runAuthCheck,
    workspaceReferenceId,
  ]);

  const handleLoginSuccess = useCallback(
    (payload?: CompanyEmailLoginSuccessPayload) => {
      setHasOAuthCallbackFailed(false);
      invalidateRemoteUserDeviceListCache();
      useRemoteScopeStore.getState().bumpCacheEpoch();
      rootPublicDevicesAuthMissingRef.current = false;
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
        remoteHeaderSelectedDeviceId || deviceId,
        remoteUserDeviceNameById
      );
      if (nextDeviceId) {
        setRemoteHeaderSelectedDeviceId(nextDeviceId);
      }
      const loginRedirectTarget =
        typeof window === 'undefined'
          ? null
          : resolveRemoteWorkspaceLoginRedirect(window.location.href);
      if (loginRedirectTarget) {
        window.location.replace(loginRedirectTarget);
        return;
      }
      if (nextWorkspaceId && nextDeviceId) {
        const routeTarget = resolveLiveRemoteRouteTarget({
          view: 'new-chat',
          sessionId: null,
        });
        replaceRoute({
          deviceId: nextDeviceId,
          workspaceId: nextWorkspaceId,
          view: routeTarget.view,
          sessionId: routeTarget.sessionId,
        });
      }
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setIsInitializing(true);
      void runAuthCheck();
    },
    [
      deviceId,
      remoteHeaderSelectedDeviceId,
      remoteUserDeviceNameById,
      replaceRoute,
      resolveLiveRemoteRouteTarget,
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
    setHasAuthorizedWorkspaceShell(false);
    setAuthorizedRemoteScope(null);
    setAuthorizedDockScopes([]);
    setIsAuthenticated(false);
    setRemoteRuntimeAuthReady(false);
    setError(null);
    setShowLoginDialog(true);
    setShowTwoFactorPage(false);
    invalidateRemoteUserDeviceListCache();
    useRemoteScopeStore.getState().bumpCacheEpoch();
  }, [authenticatedAccountUsesUserOauth, requestedSessionId]);

  const handleRemoteHeaderDeviceSelect = useCallback(
    async (nextDeviceId: string) => {
      const normalized = nextDeviceId.trim();
      if (!normalized || normalized === remoteHeaderSelectedDeviceId) {
        return;
      }
      setError(null);
      lastAuthenticatedScopeRef.current = null;
      clearStaleRemoteWorkspaceSessionState();
      setIsRemoteScopeSwitching(true);
      setIsInitializing(true);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      clearRemoteResolvedContext();
      persistPinnedRemoteDeviceId(normalized);
      setRemoteHeaderSelectedDeviceId(normalized);
      pushRoute({
        deviceId: normalized,
        workspaceId: null,
        view: 'new-chat',
        sessionId: null,
        agentId: null,
        sessionInitAgentId: null,
      });
    },
    [clearRemoteResolvedContext, remoteHeaderSelectedDeviceId, pushRoute]
  );

  const refreshRemoteHeaderDevices = useCallback(async () => {
    const applyDeviceList = async (
      devicesResponse: PublicApiDeviceListResponse | null,
      options?: { refreshNames?: boolean }
    ) => {
      const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
      if (userDevices.length === 0) {
        return;
      }
      setRemoteHeaderDevices(current =>
        areRemoteHeaderDeviceListsEquivalent(current, userDevices) ? current : userDevices
      );
      setRemoteHeaderSelectedDeviceId(current => {
        if (current && userDevices.some(device => device.deviceId === current)) {
          return current;
        }
        return userDevices[0]?.deviceId ?? current;
      });
      if (options?.refreshNames === false) {
        return;
      }
      await refreshRemoteUserDeviceNames().catch(() => undefined);
    };

    try {
      const cachedResponse = remoteUserDeviceListCache?.response ?? null;
      if (cachedResponse) {
        await applyDeviceList(cachedResponse, { refreshNames: false });
        try {
          const freshResponse = await loadRemoteUserDeviceList(publicApiClient, {
            workspaceId: workspaceReferenceId,
            deviceId: remoteHeaderSelectedDeviceId,
            force: true,
          });
          await applyDeviceList(freshResponse);
        } catch (error) {
          console.warn('[RemoteSurface] Failed to refresh remote header devices', error);
        }
        return;
      }

      const devicesResponse = await loadRemoteUserDeviceList(publicApiClient, {
        workspaceId: workspaceReferenceId,
        deviceId: remoteHeaderSelectedDeviceId,
      });
      await applyDeviceList(devicesResponse);
    } catch (error) {
      console.warn('[RemoteSurface] Failed to refresh remote header devices', error);
    }
  }, [
    publicApiClient,
    refreshRemoteUserDeviceNames,
    remoteHeaderSelectedDeviceId,
    workspaceReferenceId,
  ]);

  const handleRemoteHeaderDeviceDelete = useCallback(
    async (targetDeviceId: string) => {
      const normalized = targetDeviceId.trim();
      if (!normalized) {
        return;
      }
      const target = remoteHeaderDevices.find(device => device.deviceId === normalized);
      const isPersonal =
        target?.registrationType === 'personal' ||
        (!target?.registrationType && target?.shared !== true);
      if (!isPersonal) {
        return;
      }
      await publicApiClient.invoke('/users/me/devices/:deviceId', { deviceId: normalized });
      invalidateRemoteUserDeviceListCache();
      const nextDevices = remoteHeaderDevices.filter(device => device.deviceId !== normalized);
      setRemoteHeaderDevices(nextDevices);
      if (remoteHeaderSelectedDeviceId === normalized) {
        const fallbackDeviceId = nextDevices[0]?.deviceId ?? null;
        setRemoteHeaderSelectedDeviceId(fallbackDeviceId);
        if (fallbackDeviceId) {
          persistPinnedRemoteDeviceId(fallbackDeviceId);
          const fallbackWorkspaceId =
            workspaceReferenceId || (await loadFirstRemoteWorkspaceReferenceId(fallbackDeviceId));
          if (fallbackWorkspaceId) {
            replaceRoute({
              deviceId: fallbackDeviceId,
              workspaceId: fallbackWorkspaceId,
              view: 'new-chat',
              sessionId: null,
            });
          }
        }
      }
    },
    [
      publicApiClient,
      remoteHeaderDevices,
      remoteHeaderSelectedDeviceId,
      replaceRoute,
      workspaceReferenceId,
    ]
  );

  const handleRemoteHeaderWorkspaceSelect = useCallback(
    (nextWorkspaceId: string) => {
      const normalized = nextWorkspaceId.trim();
      if (!normalized || normalized === workspaceReferenceId || !remoteHeaderSelectedDeviceId) {
        return;
      }
      setError(null);
      lastAuthenticatedScopeRef.current = null;
      clearStaleRemoteWorkspaceSessionState();
      setIsRemoteScopeSwitching(true);
      setIsInitializing(true);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      clearRemoteResolvedContext();
      persistPinnedRemoteDeviceId(remoteHeaderSelectedDeviceId);
      const nextView = resolveRemoteEmployeeSelectionView(routeView);
      pushRoute({
        deviceId: remoteHeaderSelectedDeviceId,
        workspaceId: normalized,
        view: nextView,
        sessionId: null,
      });
    },
    [
      clearRemoteResolvedContext,
      remoteHeaderSelectedDeviceId,
      pushRoute,
      routeView,
      workspaceReferenceId,
    ]
  );

  const handleRemoteHeaderDeviceWorkspaceSelect = useCallback(
    (nextDeviceId: string, nextWorkspaceId: string) => {
      const normalizedDeviceId = nextDeviceId.trim();
      const normalizedWorkspaceId = nextWorkspaceId.trim();
      if (!normalizedDeviceId || !normalizedWorkspaceId) {
        return;
      }
      if (
        normalizedDeviceId === remoteHeaderSelectedDeviceId &&
        normalizedWorkspaceId === workspaceReferenceId
      ) {
        return;
      }
      setError(null);
      lastAuthenticatedScopeRef.current = null;
      clearStaleRemoteWorkspaceSessionState();
      setIsRemoteScopeSwitching(true);
      setIsInitializing(true);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      clearRemoteResolvedContext();
      persistPinnedRemoteDeviceId(normalizedDeviceId);
      setRemoteHeaderSelectedDeviceId(normalizedDeviceId);
      const nextView = resolveRemoteEmployeeSelectionView(routeView);
      pushRoute({
        deviceId: normalizedDeviceId,
        workspaceId: normalizedWorkspaceId,
        view: nextView,
        sessionId: null,
        agentId: null,
        sessionInitAgentId: null,
      });
    },
    [
      clearRemoteResolvedContext,
      remoteHeaderSelectedDeviceId,
      pushRoute,
      routeView,
      workspaceReferenceId,
    ]
  );

  const handleDownloadClick = useCallback((platform: 'ios' | 'android') => {
    analyticsService.trackEvent('download_click', {
      platform,
      surface: 'remote_workspace_page',
      asset_type: 'mobile_app',
    });
  }, []);

  const handleTwoFactorComplete = useCallback(() => {
    setShowTwoFactorPage(false);
    setShowLoginDialog(false);
    setRemoteRuntimeAuthReady(false);
    setIsInitializing(true);
    void runAuthCheck();
  }, [runAuthCheck]);

  const openNormalSignIn = useCallback(() => {
    window.location.assign(buildRemoteOAuthRecoveryLoginUrl(window.location.href));
  }, []);
  const { onRetry: handleRetry, retryLabel } = useRemoteAuthRecoveryAction({
    hasOAuthCallbackFailed,
    openNormalSignIn,
    runAuthCheck,
    setIsInitializing,
    setIsRemoteScopeSwitching,
  });

  useEffect(() => {
    setRemoteBootstrapState({
      status,
      showShell: true,
      initialView,
      remoteAuthenticated:
        hasAuthorizedWorkspaceShell ||
        (!isRemoteScopeSwitching &&
          (isAuthenticated ||
            hasOptimisticRemoteShellContext ||
            canRenderShellForSelectedDeviceError)),
      remoteAuthResolved: status === 'authenticated',
      remoteRuntimeAuthReady: !isRemoteScopeSwitching && remoteRuntimeAuthReady,
      remoteAccountLabel: authenticatedAccountLabel,
      remoteAccountSecondaryLabel: authenticatedAccountSecondaryLabel ?? workspaceHeaderLabel,
      onRemoteAccountLogout: handleAccountLogout,
      remoteHeaderDevices: effectiveRemoteHeaderDevices,
      remoteHeaderSelectedDeviceId: effectiveRemoteHeaderSelectedDeviceId,
      onRefreshRemoteHeaderDevices: refreshRemoteHeaderDevices,
      onRetry: handleRetry,
      retryLabel,
      onSelectRemoteHeaderDevice: handleRemoteHeaderDeviceSelect,
      onDeleteRemoteHeaderDevice: handleRemoteHeaderDeviceDelete,
      onSelectRemoteHeaderWorkspace: handleRemoteHeaderWorkspaceSelect,
      onSelectRemoteHeaderDeviceWorkspace: handleRemoteHeaderDeviceWorkspaceSelect,
      shouldShowMobileAppHint,
      onDownloadClick: handleDownloadClick,
      showLoginDialog,
      onLoginSuccess: handleLoginSuccess,
      onTwoFactorComplete: handleTwoFactorComplete,
      error,
    });
  }, [
    authenticatedAccountLabel,
    authenticatedAccountSecondaryLabel,
    canRenderShellForSelectedDeviceError,
    effectiveRemoteHeaderDevices,
    effectiveRemoteHeaderSelectedDeviceId,
    error,
    handleAccountLogout,
    handleDownloadClick,
    handleLoginSuccess,
    handleRemoteHeaderDeviceDelete,
    handleRemoteHeaderDeviceSelect,
    handleRemoteHeaderDeviceWorkspaceSelect,
    handleRemoteHeaderWorkspaceSelect,
    refreshRemoteHeaderDevices,
    handleRetry,
    retryLabel,
    handleTwoFactorComplete,
    hasAuthorizedWorkspaceShell,
    hasOptimisticRemoteShellContext,
    initialView,
    isInitializing,
    isAuthenticated,
    isRemoteScopeSwitching,
    remoteRuntimeAuthReady,
    setRemoteBootstrapState,
    shouldShowMobileAppHint,
    showLoginDialog,
    status,
    workspaceHeaderLabel,
  ]);

  return {
    status,
    authorizedDockScopes,
    showShell: true,
    initialView,
    remoteAuthenticated:
      hasAuthorizedWorkspaceShell ||
      (!isRemoteScopeSwitching &&
        (isAuthenticated ||
          hasOptimisticRemoteShellContext ||
          canRenderShellForSelectedDeviceError)),
    remoteAuthResolved: status === 'authenticated',
    remoteRuntimeAuthReady: !isRemoteScopeSwitching && remoteRuntimeAuthReady,
    remoteAccountLabel: authenticatedAccountLabel,
    remoteAccountSecondaryLabel: authenticatedAccountSecondaryLabel ?? workspaceHeaderLabel,
    onRemoteAccountLogout: handleAccountLogout,
    remoteHeaderDevices: effectiveRemoteHeaderDevices,
    remoteHeaderSelectedDeviceId: effectiveRemoteHeaderSelectedDeviceId,
    onRefreshRemoteHeaderDevices: refreshRemoteHeaderDevices,
    onSelectRemoteHeaderDevice: handleRemoteHeaderDeviceSelect,
    onDeleteRemoteHeaderDevice: handleRemoteHeaderDeviceDelete,
    onSelectRemoteHeaderWorkspace: handleRemoteHeaderWorkspaceSelect,
    onSelectRemoteHeaderDeviceWorkspace: handleRemoteHeaderDeviceWorkspaceSelect,
    shouldShowMobileAppHint,
    onDownloadClick: handleDownloadClick,
    showLoginDialog,
    onLoginSuccess: handleLoginSuccess,
    onTwoFactorComplete: handleTwoFactorComplete,
    onRetry: handleRetry,
    retryLabel,
    error,
  };
}
