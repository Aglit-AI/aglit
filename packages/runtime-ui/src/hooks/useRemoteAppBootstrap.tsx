import {
  clearDeclinedDeviceVerification,
  declineDeviceVerification,
  isDeviceVerificationDeclined,
} from '../utils/declinedDeviceVerification';
import type { RemoteSurfaceAuthDiagnostic, RemoteSurfaceAuthResult } from '../utils/remoteSurfaceAuthApi';
import { isStandaloneServer } from '../config/standaloneServer';
import { privateDevAccountValue } from '../../../types/src/private-dev-account';
import { executeTool } from './useToolsAPI';
import { resolveEmployeeSettingsTarget } from '../components/aglit/employee-settings-target';
import { resolveEmployeeChatDevice } from '../utils/employeeChatDevice';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { getPublicChatAuthGeneration } from '../config/api-auth-storage';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { desktopOAuthCallbackTarget } from '@aglit-ai/host-setup-shared/desktop-oauth-callback';
import { isRemoteClientUpdateRequired, REMOTE_CLIENT_UPDATE_REQUIRED } from '../utils/remoteClientCompatibility';
import { deviceCooldownRemaining } from '../utils/deviceReachability';
/* eslint-disable max-lines */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DESKTOP_UPDATING, finishDesktopUpdate, readDesktopUpdate, subscribeDesktopUpdates } from '../utils/desktopUpdate';

import {
  PublicApiClientError,
  type PublicApiDeviceListResponse,
  createPublicApiClient,
} from '@aglit-ai/public-api-client';
import { type PublicApiSecurityBootstrapResult } from '@aglit-ai/public-api-client';
import { requiresRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import {
  getLocalPublicApiOrigin,
  getProductionAppOrigin,
  isBrowserHostedAppHostname,
  isCloudflareTunnelTransportText,
} from '@aglit-ai/types';
import { areDeviceTelemetryEqual } from '@aglit-ai/types/device-metadata-refresh';
import { Smartphone } from 'lucide-react';

import analyticsService from '../analytics';
import {
  invalidateRemoteDeviceInventory,
  loadRemoteDeviceInventory,
  peekRemoteDeviceInventory,
  subscribeToDeviceInventoryRevision,
} from '../stores/remoteDeviceInventory';
import { runtimeAPI } from '../api/runtime-api';
import { localDeviceId } from '../api/local-device-transport';
import { useLocalDeviceId } from './useLocalDevice';
import { getMobileComputersBridge } from '../../../host-setup-shared/src/contracts/mobile-computers';
import type { CompanyEmailLoginSuccessPayload } from '../components/CompanyEmailLoginDialog';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { ROOT_EMPLOYEE_ID } from '../components/chat/dialog/types';
import {
  REMOTE_API_PREFIX,
  clearPublicChatAuthSessionId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  getPublicRemoteDeviceId,
  getRemotePublicApiAuthHeaders,
  getRemoteUserEmail,
  getRemoteSessionId,
  getRemoteSessionToken,
  resolveRemoteRuntimeApiBaseUrl,
  setPublicChatAuthSessionId,
  setRemoteUserEmail,
} from '../config/api';
import { browserAccountServerOrigin, restoreCurrentBrowserAccountServerSession } from '../config/browserAccountServer';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { isRemoteDevHostLocation } from '../config/remote-route-paths';
import { applyRemoteRuntimeWindowState, getRemoteRuntime } from '../config/remote-runtime';
import { useDocumentVisibility } from '../hooks/useDocumentVisibility';
import { useRemoteRouteBootstrapState } from './useRemoteRouteBootstrapState';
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
  parseRemoteRouteFromWindow,
  useRemoteRouteStore,
} from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { detectMobileEmbed, hasMobileBridgeReady } from '../utils/mobileEmbed';
import { logoutRemoteAuthSession } from '../utils/remoteAuthSession';
import {
  buildRemoteAuthenticatedAccountState,
  fetchRemoteAuthenticatedAccountEmail,
} from '../utils/remoteAuthenticatedAccount';
import {
  classifyRemoteBootstrapFailure,
  isRemoteDeviceUnavailableText,
  isRemoteDeviceEnrollmentRequired,
  REMOTE_DEVICE_ENROLLMENT_REQUIRED,
  shouldRetainRemoteBootstrapAuth,
} from '../utils/remoteBootstrapFailurePolicy';
import { normalizeExplicitRemoteEmployeeId } from '../utils/remoteChatRouteSession';
import {
  REMOTE_DEVICE_REACHABLE_EVENT,
  type RemoteDeviceReachableEventDetail,
} from '../utils/remoteDeviceHealth';
import {
  type RemoteSurfaceAuthPayload,
  authenticateRemoteSurface,
  authenticateRemoteSurfaceSession,
  REMOTE_ENROLLMENT_RETRY_MESSAGE,
  REMOTE_ENROLLMENT_UNAVAILABLE,
  checkRemoteSurfaceAuth,
} from '../utils/remoteSurfaceAuthApi';
import { shouldRetryRemoteAuthCheckWithoutSession, shouldEnrollMissingRemoteIdentityProof } from '../utils/remoteSurfaceAuthPayload';
import {
  buildRemoteOAuthRecoveryLoginUrl,
  buildRemoteWorkspaceHomepageLoginUrl,
  isRemoteWorkspaceLoginEntry,
  resolveRemoteWorkspaceLoginRedirect,
} from '../utils/remoteWorkspaceAuthRedirect';
import {
  hasExplicitRemoteDeviceRoute,
  resolveRemoteDeviceSelectionAfterRefresh,
} from './remoteDeviceSelection';
import { resolveRemoteEmployeeDocumentTitle } from './remoteEmployeeDocumentTitle';
import { useRemoteBootstrapRouteTransition } from './useRemoteBootstrapRouteTransition';
import {
  useRemoteAuthBootstrapEffect,
  useRemoteAuthRecoveryAction,
  useRemoteBootstrapResumeRecovery,
} from './useRemoteAuthBootstrapEffect';

const clearStaleRemoteSessionState = (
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
// Only pairing on the computer itself clears an enrollment requirement, so probing it every
// 10s just loads the relay. Returning to the tab and Retry still recheck immediately.
const ENROLLMENT_REQUIRED_RECHECK_DELAY_MS = 60_000;
const GOOGLE_WEB_CLIENT_ID = privateDevAccountValue('googleLoginClientId',
  import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com');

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

interface RemoteDeviceBootstrapPayload {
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
const REMOTE_WORKSPACE_DEFAULT_TITLE = 'Aglit Console';
const REMOTE_WORKSPACE_DEFAULT_ICON_PATH = '/favicon.png';
const DEVICE_VERIFICATION_CANCELLED_MESSAGE =
  'Verification was canceled. Choose another computer, or retry to verify this one.';
const REMOTE_SESSION_PINNED_DEVICE_STORAGE_KEY = 'aglit.remoteSession.pinnedDeviceId';
const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const lastConsoleEmployeeKey = (email: string): string =>
  `aglit.console.lastEmployee:${email.trim().toLowerCase()}`;

const readLastConsoleEmployee = (email: string | null): string | null => {
  if (!email) return null;
  try {
    return readTrimmedString(window.localStorage.getItem(lastConsoleEmployeeKey(email)));
  } catch {
    return null;
  }
};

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

const selectFirstOnlineDevice = (
  devices: readonly RemoteHeaderDeviceOption[],
  options: {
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
  return enabledDevices.find(device => device.isHealthy === true) ?? enabledDevices[0] ?? null;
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

// How long a ready device's UI is kept through consecutive transient failures.
const TRANSIENT_DEVICE_OUTAGE_GRACE_MS = 20_000;
const VERIFIED_PUBLIC_ACCOUNT_REUSE_MS = 60_000;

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
    normalized === REMOTE_ENROLLMENT_RETRY_MESSAGE.toLowerCase() ||
    isRemoteDeviceUnavailableText(normalized) ||
    isRemoteDeviceEnrollmentRequired(value) ||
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
  const privateDevOrigin = privateDevAccountValue('appOrigin', '');
  if (privateDevOrigin) return privateDevOrigin;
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

  const accountOrigin = resolvePublicAccountOrigin(getConfiguredPublicApiOriginOverride() ?? '');
  if (accountOrigin) return accountOrigin;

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

const applyRemoteDocumentBranding = (
  access: { resolvedAgentName?: string } | null | undefined
): void => {
  if (typeof document === 'undefined') {
    return;
  }

  document.title = resolveRemoteEmployeeDocumentTitle(access, REMOTE_WORKSPACE_DEFAULT_TITLE);

  // Browser favicon requests cannot carry the signed device/session headers used for private logos.
  const iconHref = REMOTE_WORKSPACE_DEFAULT_ICON_PATH;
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

const isLocalVanityRemoteHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  if (isBrowserHostedAppHostname(hostname)) return false;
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

const readInjectedRemoteDeviceBootstrap = (): RemoteDeviceBootstrapPayload | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const payload = (window as any).__AGLIT_REMOTE_BOOTSTRAP__;
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as RemoteDeviceBootstrapPayload)
    : null;
};

const normalizeRemoteHeaderDeviceName = (value: string): string => {
  return value.trim();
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
      const appVersion = readTrimmedString((entry as { appVersion?: unknown }).appVersion);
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
              const employeeId = readTrimmedString(record.employeeId);
              const actualEmail = readTrimmedString(record.actualEmail);
              const emailAlias = readTrimmedString(record.emailAlias);
              if (!employeeId && !actualEmail && !emailAlias) {
                return null;
              }
              return {
                ...(employeeId ? { employeeId } : {}),
                ...(actualEmail ? { actualEmail } : {}),
                ...(emailAlias ? { emailAlias } : {}),
              };
            })
            .filter(
              (box): box is { employeeId?: string; actualEmail?: string; emailAlias?: string } =>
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
        typeof rawTeam.id === 'string' && rawTeam.id.trim().length > 0 &&
        typeof rawTeam.name === 'string' &&
        (rawTeam.ownerEmail === undefined ||
          typeof rawTeam.ownerEmail === 'string' && rawTeam.ownerEmail.trim().length > 0) &&
        (rawTeam.role === 'Manager' || rawTeam.role === 'IC')
          ? rawTeam
          : undefined;
      return {
        deviceId,
        deviceName,
        ...(appVersion ? { appVersion } : {}),
        desktopLabel: readTrimmedString((entry as { desktopLabel?: unknown }).desktopLabel),
        ...((entry as { isDemoComputer?: unknown }).isDemoComputer === true
          ? { isDemoComputer: true }
          : {}),
        ...(employeeTeam ? { employeeTeam } : {}),
        ...(attachedDevices ? { attachedDevices } : {}),
        ...(platform ? { platform } : {}),
        ...(specs ? { specs } : {}),
        ...(agentEmailBoxes && agentEmailBoxes.length > 0 ? { agentEmailBoxes } : {}),
        ...((entry as { localOnly?: unknown }).localOnly === true ? { localOnly: true } : {}),
        ...(typeof (entry as { enabled?: unknown }).enabled === 'boolean'
          ? { enabled: (entry as { enabled: boolean }).enabled }
          : {}),
        ...(typeof isHealthy === 'boolean' ? { isHealthy } : {}),
        ...(lastSeen ? { lastSeen } : {}),
        ...(lastDesktopFrameUrl ? { lastDesktopFrameUrl } : {}),
        ...(lastDesktopFrameUpdatedAt ? { lastDesktopFrameUpdatedAt } : {}),
        ...((entry as { shared?: unknown }).shared === true ? { shared: true } : {}),
        ...((entry as { owned?: unknown }).owned === true ? { owned: true } : {}),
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
        };
        const rawIsHealthy = extendedDevice.isHealthy;
        return {
          deviceId,
          employeeId: device.employeeId,
          deviceName,
          appVersion: readTrimmedString((device as { appVersion?: unknown }).appVersion) ?? undefined,
          desktopLabel: readTrimmedString(device.desktopLabel) ?? undefined,
          ...(device.isDemoComputer === true ? { isDemoComputer: true } : {}),
          ...(device.employeeTeam ? { employeeTeam: device.employeeTeam } : {}),
          ...(device.vmRecovery ? { vmRecovery: device.vmRecovery } : {}),
          ...(device.attachedDevices ? { attachedDevices: device.attachedDevices } : {}),
          ...(device.shared === true ? { shared: true } : {}),
          ...(device.owned === true ? { owned: true } : {}),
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
          ...(Array.isArray(device.tags) && device.tags.length > 0 ? { tags: device.tags } : {}),
          ...(device.platform ? { platform: device.platform } : {}),
          ...(device.specs ? { specs: device.specs as RemoteHeaderDeviceOption['specs'] } : {}),
          ...(device.localOnly === true ? { localOnly: true } : {}),
          ...(typeof device.enabled === 'boolean' ? { enabled: device.enabled } : {}),
          ...(typeof rawIsHealthy === 'boolean' ? { isHealthy: rawIsHealthy } : {}),
          ...(typeof device.accountSignedOutAt === 'string' && device.accountSignedOutAt.trim()
            ? { accountSignedOutAt: device.accountSignedOutAt.trim() }
            : {}),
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

const fetchRemoteUserDeviceList = async (
  publicApiClient: ReturnType<typeof createPublicApiClient>,
  options: {
    deviceId?: string | null;
    repairStalePublicSession?: boolean;
    force?: boolean;
    view?: 'roster';
  } = {}
): Promise<PublicApiDeviceListResponse | null> => {
  const invoke = async (): Promise<PublicApiDeviceListResponse | null> =>
    (await publicApiClient.invoke('/users/me/devices', options.view ? { view: options.view } : {})) as PublicApiDeviceListResponse | null;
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
    deviceId?: string | null;
    repairStalePublicSession?: boolean;
    force?: boolean;
    view?: 'roster';
  } = {}
): Promise<PublicApiDeviceListResponse | null> => {
  return loadRemoteDeviceInventory(
    () => fetchRemoteUserDeviceList(publicApiClient, options),
    { force: options.force, view: options.view }
  );
};

const invalidateRemoteUserDeviceListCache = invalidateRemoteDeviceInventory;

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
    return (
      device.deviceId === other.deviceId &&
      device.employeeId === other.employeeId &&
      device.deviceName === other.deviceName &&
      device.owned === other.owned &&
      device.desktopLabel === other.desktopLabel &&
      device.lastDesktopFrameUrl === other.lastDesktopFrameUrl &&
      device.lastDesktopFrameUpdatedAt === other.lastDesktopFrameUpdatedAt &&
      device.enabled === other.enabled &&
      device.localOnly === other.localOnly &&
      JSON.stringify(device.attachedDevices) === JSON.stringify(other.attachedDevices) &&
      device.accountSignedOutAt === other.accountSignedOutAt &&
      device.isHealthy === other.isHealthy &&
      areDeviceTelemetryEqual(device, other) &&
      device.platform === other.platform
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
  desktopUpdating: boolean;
  status: RemoteBootstrapStatus;
  accountScopeEmail: string | null;
  isUnscopedConsoleLanding: boolean;
  hasNoConsoleEmployees: boolean;
  onConsoleEmployeesChanged: () => Promise<void>;
  /** True once the signed-in account has a computer. Does not change what is on screen. */
  checkForConsoleComputer: () => Promise<boolean>;
  hasResolvedDeviceContext: boolean;
  shouldShowMobileAppHint: boolean;
  onDownloadClick: (platform: 'ios' | 'android') => void;
  showLoginDialog: boolean;
  onLoginSuccess: (payload?: CompanyEmailLoginSuccessPayload) => void;
  onTwoFactorComplete: () => void;
  /** Set in the phone app, where Cancel stays in the Console. */
  onTwoFactorCancel?: () => void;
  onRetry: () => void;
  retryLabel: string;
  error: string | null;
  connectionFailure: RemoteSurfaceAuthDiagnostic | null;
}

export function useRemoteAppBootstrap(): RemoteAppBootstrapState {
  const isDocumentVisible = useDocumentVisibility();
  const pendingDeviceApprovalId = useRemoteBootstrapStore(state => state.pendingDeviceApprovalId);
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
  const setSessionInitEmployeeId = useRemoteRouteStore(state => state.setSessionInitEmployeeId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeEmployeeId = useRemoteRouteStore(state => state.employeeId);
  const routeSessionInitEmployeeId = useRemoteRouteStore(state => state.sessionInitEmployeeId);
  const requestedSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeFromLocation = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return matchRemoteRoute(window.location.pathname ?? '');
  }, [requestedSessionId, routeDeviceId, routeEmployeeId, routeView]);

  const effectiveRouteDeviceId = routeDeviceId ?? routeFromLocation?.deviceId ?? null;
  const isHostedConsole = typeof window !== 'undefined' &&
    (isBrowserHostedAppHostname(window.location.hostname) || isStandaloneServer()) && !detectMobileEmbed();
  const isConsoleLanding = isHostedConsole && !requestedSessionId &&
    /^\/(?:chats|new-chat|projects)?\/*$/.test(window.location.pathname);
  const requestedEmployeeId = routeFromLocation?.employeeId ??
    (isConsoleLanding ? normalizeExplicitRemoteEmployeeId(routeEmployeeId) : null);
  // Query-only devices and /projects history entries are resolved by the store.
  // Adopting that same route again is a no-op and would leave readiness pending.
  const hasExplicitScopedRoute = Boolean(requestedEmployeeId || routeDeviceId?.trim()) ||
    hasExplicitRemoteDeviceRoute(routeFromLocation);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const clearRemoteResolvedContext = useRemoteResolvedContextStore(state => state.clearContext);

  const shouldShowMobileAppHint = useMemo(() => detectMobileBrowser(), []);
  const injectedRemoteBootstrap = useMemo(() => readInjectedRemoteDeviceBootstrap(), []);
  const isCanonicalDeviceSurface = isCanonicalRemoteDeviceSurface({
    deviceId: effectiveRouteDeviceId,
    view: routeView,
  });
  const isConcreteChatSession =
    routeView === 'chat' &&
    typeof requestedSessionId === 'string' &&
    requestedSessionId.trim().length > 0;
  // The selected employee determines the team on the server.
  const hasConcreteChatIdentity = routeView === 'chat' && Boolean(requestedSessionId);
  const explicitRouteEmployeeId = normalizeExplicitRemoteEmployeeId(
    routeEmployeeId,
    hasConcreteChatIdentity
  );
  const resolvedDeviceEmployeeId = normalizeExplicitRemoteEmployeeId(
    remoteResolvedContext?.deviceId === effectiveRouteDeviceId
      ? remoteResolvedContext.resolvedEmployeeId
      : null
  );

  useEffect(() => {
    const normalizedSessionInitEmployeeId =
      typeof window === 'undefined'
        ? null
        : firstMeaningfulLabel(
            new URL(window.location.href).searchParams.get('sessionInitEmployeeId')
          );
    const shouldClearImplicitSessionInit = Boolean(
      normalizedSessionInitEmployeeId &&
      (normalizedSessionInitEmployeeId === ROOT_EMPLOYEE_ID ||
        normalizedSessionInitEmployeeId === resolvedDeviceEmployeeId)
    );
    if (shouldClearImplicitSessionInit) {
      replaceRoute({ sessionInitEmployeeId: null });
    }
  }, [resolvedDeviceEmployeeId, replaceRoute, routeSessionInitEmployeeId]);

  const resolvedSessionInitEmployeeId =
    firstMeaningfulLabel(
      explicitRouteEmployeeId,
      hasConcreteChatIdentity ? routeSessionInitEmployeeId : null,
      resolvedDeviceEmployeeId
    ) || (hasConcreteChatIdentity ? null : ROOT_EMPLOYEE_ID);
  const deviceId = effectiveRouteDeviceId;
  const initialView = (routeFromLocation?.matched ? routeFromLocation.page : routeView) as View;
  const localVanityRemoteHost = useMemo(() => isLocalVanityRemoteHost(), []);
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
    localVanityRemoteHost && !routeDeviceId
  );
  const canPromptForRemoteLogin = Boolean(
    isStandaloneServer() ||
    effectiveRouteDeviceId ||
    localVanityRemoteHost ||
    localRemoteDevHost ||
    (typeof window !== 'undefined' && isBrowserHostedAppHostname(window.location.hostname)) ||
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
    Boolean(requestedEmployeeId && !effectiveRouteDeviceId) ||
    (isConsoleLanding && !effectiveRouteDeviceId) ||
    (localRemoteDevHost && !deviceId && !isCanonicalDeviceSurface) ||
    isVanityRootRemoteBootstrap;

  const bootstrapRouteKey = JSON.stringify([
    effectiveRouteDeviceId, routeEmployeeId ?? requestedEmployeeId, requestedSessionId, routeView,
  ]);
  const { isInitializing, error, setIsInitializing, setError, routePending } =
    useRemoteRouteBootstrapState(bootstrapRouteKey);
  const [authResponseDiagnostic, setAuthResponseDiagnostic] = useState<{
    routeKey: string; detail: RemoteSurfaceAuthDiagnostic;
  } | null>(null);
  const [isOAuthCallbackPending, setIsOAuthCallbackPending] = useState(hasHostedOAuthCallback);
  const [hasOAuthCallbackFailed, setHasOAuthCallbackFailed] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [remoteRuntimeAuthReady, setRemoteRuntimeAuthReady] = useState(false);
  // Mirrors the rendered readiness so an auth check can tell whether the
  // selected device was working when a transient failure arrived.
  const remoteRuntimeAuthReadyRef = useRef(false);
  remoteRuntimeAuthReadyRef.current = remoteRuntimeAuthReady;
  const transientOutageRef = useRef<{ deviceId: string; since: number; attempts: number } | null>(null);
  const [isRemoteScopeSwitching, setIsRemoteScopeSwitching] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [loginRecheckPending, setLoginRecheckPending] = useState(false);
  const [showTwoFactorPage, setShowTwoFactorPage] = useState(false);
  const [accountScopeEmail, setAccountScopeEmailState] = useState<string | null>(null);
  const [emptyConsoleAccount, setEmptyConsoleAccount] = useState<string | null>(null);
  const dockAccountEmailRef = useRef<string | null>(null);
  const verifiedPublicAccountRef = useRef<{
    email: string;
    origin: string | null;
    authGeneration: number;
    verifiedAt: number;
  } | null>(null);
  const setAccountScopeEmail = useCallback((email: string | null) => {
    email = email?.trim().toLowerCase() || null;
    if (verifiedPublicAccountRef.current?.email !== email) verifiedPublicAccountRef.current = null;
    if (dockAccountEmailRef.current !== email) setEmptyConsoleAccount(null);
    dockAccountEmailRef.current = email;
    setAccountScopeEmailState(email);
  }, []);
  useEffect(() => {
    if (!(isHostedConsole || detectMobileEmbed()) || !remoteRuntimeAuthReady || !accountScopeEmail || !resolvedDeviceEmployeeId) return;
    try {
      window.localStorage.setItem(lastConsoleEmployeeKey(accountScopeEmail), resolvedDeviceEmployeeId);
    } catch {
      return;
    }
  }, [isHostedConsole, remoteRuntimeAuthReady, accountScopeEmail, resolvedDeviceEmployeeId]);
  const [authenticatedAccountUsesUserOauth, setAuthenticatedAccountUsesUserOauth] = useState(false);

  const [remoteHeaderDevices, setRemoteHeaderDevices] = useState<RemoteHeaderDeviceOption[]>(() =>
    shouldIgnoreInjectedDeviceSelection
      ? []
      : normalizeRemoteHeaderDevices(injectedRemoteBootstrap, {})
  );
  const isMobileEmbed = detectMobileEmbed();
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => hasMobileBridgeReady());
  const remoteApiBasePath = getRemoteRuntime().apiBasePath || REMOTE_API_PREFIX;
  const canExposeRemoteRuntimeScope = isAuthenticated;
  const loadDeviceNamesRoster = useCallback(
    () => loadRemoteUserDeviceList(publicApiClient, { deviceId }),
    [publicApiClient, deviceId]
  );
  const { remoteUserDeviceNameById, refreshRemoteUserDeviceNames } = useRemoteUserDeviceNames({
    loadDevices: loadDeviceNamesRoster,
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
  // Keep transient runtime reachability separate from fatal bootstrap state. An
  // authorized shell and its WebRTC session can remain usable while the stable
  // device alias briefly waits for the runtime generation to answer.
  const [transientBootstrapError, setTransientBootstrapError] = useState<string | null>(null);
  const lastAuthenticatedScopeRef = useRef<{
    deviceId: string | null;
  } | null>(null);
  const rootPublicDevicesAuthMissingRef = useRef(false);
  const latestAuthCheckIdRef = useRef(0);
  const authCheckInFlightScopeRef = useRef<string | null>(null);
  const transientBootstrapRetryAttemptRef = useRef(0);

  // Recents, internal links and history navigation bypass the employee selector.
  // An effect is too late: it allows one committed render of the previous
  // target's unavailable result (or runtime readiness) at the new URL.
  useRemoteBootstrapRouteTransition(
    { deviceId: effectiveRouteDeviceId, view: routeView, sessionId: requestedSessionId },
    employeeChanged => {
      latestAuthCheckIdRef.current += 1;
      authCheckInFlightScopeRef.current = null;
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setError(null);
      setTransientBootstrapError(null);
      setIsInitializing(true);
      if (employeeChanged) {
        lastAuthenticatedScopeRef.current = null;
        setIsRemoteScopeSwitching(true);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
      }
    }
  );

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
      if (detail?.deviceId && currentDeviceId && detail.deviceId !== currentDeviceId) {
        return;
      }
      setError(currentError => {
        if (!isSelectedDeviceUnavailableError(currentError)) {
          return currentError;
        }
        console.info('[RemoteSurface] Cleared stale device-unavailable state', {
          deviceId: currentDeviceId,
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
  }, [getCurrentRouteDeviceId]);

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      apiBasePath: remoteApiBasePath,
      pageBasePath: remoteApiBasePath.replace(/\/api$/, ''),
      apiBaseUrl: resolveRemoteRuntimeApiBaseUrl(remoteApiBasePath),
      authReady: remoteRuntimeAuthReady,
    });
  }, [remoteApiBasePath, remoteRuntimeAuthReady]);

  useEffect(() => {
    applyRemoteDocumentBranding(remoteResolvedContext);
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

  const updateDeviceId = deviceId || remoteHeaderSelectedDeviceId;
  const desktopUpdate = useSyncExternalStore(
    subscribeDesktopUpdates, () => readDesktopUpdate(updateDeviceId), () => null
  );

  const runAuthCheck = useCallback(async (reconnectAfterUpdate = false) => {
    // A failed callback has not established public authentication. Preserve its
    // specific error instead of replacing it with a device lookup failure.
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

    // Completion clears this synchronously before calling the captured callback.
    const pendingApprovalId = useRemoteBootstrapStore.getState().pendingDeviceApprovalId;
    if (pendingApprovalId && pendingApprovalId === (deviceId || remoteHeaderSelectedDeviceId)) {
      setIsInitializing(false);
      return;
    }
    if (showLoginDialog || showTwoFactorPage) {
      logHydrationPhase('skip-dialog-active', { showLoginDialog, showTwoFactorPage });
      setIsInitializing(false);
      return;
    }

    let currentEffectiveDeviceId = deviceId || (requestedEmployeeId || isConsoleLanding ? null : remoteHeaderSelectedDeviceId);
    if (localRemoteDevHost && !deviceId && !requestedEmployeeId) {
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
          {
            const routeTarget = resolveLiveRemoteRouteTarget({
              view: routeView,
              sessionId: requestedSessionId,
            });
            replaceRoute({
              deviceId: localDeviceId,
              view: routeTarget.view,
              sessionId: routeTarget.sessionId,
            });
            return;
          }
        }
      }
    }

    const effectiveDeviceId = currentEffectiveDeviceId;
    const updateAtStart = readDesktopUpdate(effectiveDeviceId);
    if (updateAtStart && !reconnectAfterUpdate) {
      setIsInitializing(false);
      return;
    }
    if (effectiveDeviceId && effectiveDeviceId === localDeviceId()) {
      // This phone's own employee answers in this document through
      // window.aglitLocalDevice; it has no relay session to authenticate.
      lastAuthenticatedScopeRef.current = { deviceId: effectiveDeviceId };
      setError(null);
      setTransientBootstrapError(null);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setIsAuthenticated(true);
      setRemoteRuntimeAuthReady(true);
      setIsInitializing(false);
      logHydrationPhase('local-device-ready', { deviceId: effectiveDeviceId });
      return;
    }
    if (effectiveDeviceId && isMobileEmbed && isDeviceVerificationDeclined(effectiveDeviceId)) {
      // Closing the dialog re-runs this check. Without this stop it would ask
      // for the verification the person just cancelled.
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setTransientBootstrapError(null);
      setError(DEVICE_VERIFICATION_CANCELLED_MESSAGE);
      setIsInitializing(false);
      logHydrationPhase('device-verification-cancelled', { deviceId: effectiveDeviceId });
      return;
    }
    const authScopeKey = [
      effectiveDeviceId ?? '',
      routeEmployeeId ?? '',
      requestedSessionId ?? '',
      routeView,
    ].join(':');
    if (authCheckInFlightScopeRef.current === authScopeKey) {
      logHydrationPhase('auth-check-skipped-in-flight', { authScopeKey });
      return;
    }
    const authCheckId = latestAuthCheckIdRef.current + 1;
    latestAuthCheckIdRef.current = authCheckId;
    const isCurrentAuthCheck = () => {
      const currentRoute = useRemoteRouteStore.getState();
      return (
        authCheckId === latestAuthCheckIdRef.current &&
        currentRoute.deviceId === routeDeviceId &&
        currentRoute.employeeId === routeEmployeeId &&
        currentRoute.view === routeView &&
        currentRoute.sessionId === requestedSessionId
      );
    };

    // The address bar can change before the route store catches up. Check at
    // the point of selection, after any roster or account request has settled.
    const skipDeviceFallback = () => {
      if (!isCurrentAuthCheck() || hasExplicitScopedRoute) return true;
      const live = parseRemoteRouteFromWindow();
      if (!live.employeeId && !live.deviceId) return false;
      useRemoteRouteStore.getState().hydrateFromLocation();
      return true;
    };

    const routeToFirstAvailableUserDevice = async (): Promise<
      'routed' | 'no-devices' | 'no-employee' | 'no-console-employees'
    > => {
      // An explicit employee URL only needs the authorized route and labels.
      // Leave health and key material in the full inventory after navigation.
      const useRoster = isConsoleLanding && Boolean(requestedEmployeeId);
      const devicesResponse = useRoster
        ? peekRemoteDeviceInventory() ?? await loadRemoteUserDeviceList(publicApiClient, { view: 'roster' })
        : await loadRemoteUserDeviceList(publicApiClient, { deviceId: effectiveDeviceId });
      if (devicesResponse?.success !== true) {
        throw new Error('Failed to load remote devices');
      }

      if (!isCurrentAuthCheck()) return 'routed';
      if (isConsoleLanding && !hasExplicitScopedRoute && devicesResponse.totalDevices === 0 &&
          Array.isArray(devicesResponse.devices) && devicesResponse.devices.length === 0) {
        setRemoteHeaderDevices([]);
        setRemoteHeaderSelectedDeviceId(null);
        return 'no-console-employees';
      }
      setEmptyConsoleAccount(null);
      const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
      if (userDevices.length === 0) {
        return 'no-devices';
      }

      if (requestedEmployeeId) {
        const current = useRemoteRouteStore.getState();
        if (current.employeeId !== requestedEmployeeId || current.sessionId !== requestedSessionId || current.deviceId) {
          return 'routed';
        }
        const requestedDevice = new URL(window.location.href).searchParams.get('deviceId')?.trim();
        const target = resolveEmployeeChatDevice(userDevices, requestedEmployeeId, requestedDevice, Boolean(requestedSessionId));
        setRemoteHeaderDevices(userDevices);
        if (!target) return 'no-employee';
        setRemoteHeaderSelectedDeviceId(target.deviceId);
        const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
        replaceRoute({ ...routeTarget, deviceId: target.deviceId, employeeId: requestedEmployeeId });
        return 'routed';
      }

      setRemoteHeaderDevices(userDevices);
      const orderedUserDevices = [
        ...userDevices.filter(device => device.employeeTeam?.role === 'Manager'),
        ...userDevices.filter(
          device =>
            device.isHealthy === true
        ),
        ...userDevices.filter(
          device =>
            device.isHealthy !== true
        ),
      ];
      if (isConsoleLanding) {
        const lastEmployeeId = readLastConsoleEmployee(await verifyAccount());
        if (skipDeviceFallback()) return 'routed';
        const preferredDevices = lastEmployeeId ? userDevices.filter(device =>
          device.employeeId === lastEmployeeId && device.enabled !== false && device.isHealthy !== false
        ) : [];
        const preferredDevice = selectFirstOnlineDevice(preferredDevices);
        const fallback = preferredDevice ?? selectFirstOnlineDevice(orderedUserDevices);
        // A new demo visitor should land on a healthy Mac from the same team.
        // Explicit links and the last usable selection still take precedence.
        const team = fallback?.employeeTeam;
        const demoMac = !preferredDevice && team?.id &&
          (fallback?.isDemoComputer === true || team.name.trim().toLowerCase() === 'demo team')
          ? orderedUserDevices.find(device =>
              device.employeeTeam?.id === team.id && device.platform === 'mac' &&
              device.enabled !== false && device.isHealthy === true && !device.accountSignedOutAt
            )
          : undefined;
        const target = demoMac ?? fallback;
        if (!target) return 'no-employee';
        setRemoteHeaderSelectedDeviceId(target.deviceId);
        replaceRoute({
          ...resolveLiveRemoteRouteTarget(bootstrapRouteTarget),
          deviceId: target.deviceId,
          employeeId: target.employeeId ?? null,
        });
        return 'routed';
      }
      // The phone app has no landing URL, so it returns to the last computer that
      // connected. One whose verification was just cancelled goes last, otherwise
      // Cancel would reopen the same verification.
      const lastPhoneEmployeeId = detectMobileEmbed() ? readLastConsoleEmployee(await verifyAccount()) : null;
      if (skipDeviceFallback()) return 'routed';
      const lastPhoneDevices = lastPhoneEmployeeId ? userDevices.filter(device =>
        device.employeeId === lastPhoneEmployeeId && device.enabled !== false && device.isHealthy !== false
      ) : [];
      const phoneOrderedDevices = [...lastPhoneDevices, ...orderedUserDevices];
      const candidateDevices = [
        ...phoneOrderedDevices.filter(device => !isDeviceVerificationDeclined(device.deviceId)),
        ...phoneOrderedDevices.filter(device => isDeviceVerificationDeclined(device.deviceId)),
      ];
      const seenDeviceIds = new Set<string>();
      for (const userDevice of candidateDevices) {
        if (seenDeviceIds.has(userDevice.deviceId)) {
          continue;
        }
        seenDeviceIds.add(userDevice.deviceId);
        setRemoteHeaderSelectedDeviceId(userDevice.deviceId);
        const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
        replaceRoute({
          deviceId: userDevice.deviceId,
          employeeId: userDevice.employeeId ?? null,
          view: routeTarget.view,
          sessionId: routeTarget.sessionId,
        });
        return 'routed';
      }

      return 'no-employee';
    };

    const refreshRemoteDevicesForSelector = async (
      preferredDeviceId: string | null | undefined,
      fallbackDevices: readonly RemoteHeaderDeviceOption[] = remoteHeaderDevices,
      pendingDevices?: Promise<PublicApiDeviceListResponse | null>
    ): Promise<RemoteHeaderDeviceOption[]> => {
      try {
        const devicesResponse = await (pendingDevices ?? loadRemoteUserDeviceList(publicApiClient, {
          deviceId: preferredDeviceId ?? effectiveDeviceId,
        }));
        if (!isCurrentAuthCheck()) return [];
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
        await refreshRemoteUserDeviceNames(devicesResponse).catch(() => undefined);
        return userDevices;
      } catch (error) {
        if (!isCurrentAuthCheck()) return [];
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

      if (skipDeviceFallback() || userDevices.length === 0) {
        return false;
      }

      setRemoteHeaderDevices(userDevices);
      const selectedDevice = selectFirstOnlineDevice(userDevices, {
        excludedDeviceId: options.excludeCurrentDevice ? effectiveDeviceId : null,
      });
      if (!selectedDevice) {
        return false;
      }

      const liveRoute =
        typeof window !== 'undefined' ? matchRemoteRoute(window.location.pathname ?? '') : null;
      if ((liveRoute?.deviceId ?? getCurrentRouteDeviceId()) === selectedDevice.deviceId) {
        console.info('[RemoteSurface] Skipped no-op accessible-device route', {
          reason,
          deviceId: selectedDevice.deviceId,
        });
        return false;
      }

      const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
      setRemoteHeaderSelectedDeviceId(selectedDevice.deviceId);
      replaceRoute({
        deviceId: selectedDevice.deviceId,
        employeeId: selectedDevice.employeeId ?? null,
        view: routeTarget.view,
        sessionId: routeTarget.sessionId,
      });
      console.info('[RemoteSurface] Routed to accessible user device', {
        reason,
        deviceId: selectedDevice.deviceId,
        isHealthy: selectedDevice.isHealthy ?? null,
      });
      return true;
    };

    // The account comes from public authentication, never from a computer. One
    // read is shared per auth check, so the early read below and the device flow's
    // own confirmation do not each wait for /users/me. A null result is not
    // reused: a later step may follow a public account restoration.
    let accountCheck: Promise<string | null> | null = null;
    let earlyRoster: {
      account: string;
      authGeneration: number;
      startedAt: number;
      request: Promise<PublicApiDeviceListResponse | null>;
    } | undefined;
    const rosterForAccount = (account: string) =>
      earlyRoster?.account === account && earlyRoster.authGeneration === getPublicChatAuthGeneration()
        ? earlyRoster : undefined;
    let accountScopeWithdrawn = false;
    const verifyAccount = (): Promise<string | null> => {
      if (accountCheck) return accountCheck;
      const check = (async () => {
        const startingAccount = getRemoteUserEmail();
        const origin = browserAccountServerOrigin();
        const restoredIdentity = await restoreCurrentBrowserAccountServerSession();
        if (!isCurrentAuthCheck() || browserAccountServerOrigin() !== origin) return null;
        const freshIdentity = getRemoteUserEmail() === startingAccount ? restoredIdentity : null;
        if (freshIdentity) setRemoteUserEmail(freshIdentity);
        const email = freshIdentity ?? await fetchRemoteAuthenticatedAccountEmail({
          isCurrent: () => isCurrentAuthCheck() && browserAccountServerOrigin() === origin,
          onUnauthenticated: () => setAccountScopeEmail(null),
        });
        if (email && isCurrentAuthCheck() && !accountScopeWithdrawn && browserAccountServerOrigin() === origin) {
          verifiedPublicAccountRef.current = {
            email, origin, authGeneration: getPublicChatAuthGeneration(), verifiedAt: Date.now(),
          };
          setAccountScopeEmail(email);
          if (effectiveDeviceId && hasExplicitScopedRoute && !earlyRoster) {
            // The roster belongs to the verified public account. Let it load
            // alongside the device check without starting a competing auth repair.
            const startedAt = getTimingNow();
            const authGeneration = getPublicChatAuthGeneration();
            const request = loadRemoteUserDeviceList(publicApiClient, {
              deviceId: effectiveDeviceId,
              repairStalePublicSession: false,
            });
            void request.catch(() => undefined);
            earlyRoster = { account: email, authGeneration, startedAt, request };
          }
        }
        return email;
      })();
      accountCheck = check;
      void check.then(email => { if (!email && accountCheck === check) accountCheck = null; },
        () => { if (accountCheck === check) accountCheck = null; });
      return check;
    };

    // A device that was ready moments ago stays the right UI through a short
    // transport outage (tunnel restart, network blip, overloaded host). Tearing
    // the shell down on the first failed check makes chats and the dock flicker
    // away and back. Keep the current shell and recheck with backoff; after the
    // grace period the ordinary unavailable-device handling applies. This holds
    // UI only: the device still authorizes and decrypts every request, and auth
    // outcomes (401, pairing, 2FA, sign-in) are never held.
    const holdThroughTransientFailure = (kind: string): boolean => {
      if (!effectiveDeviceId || !remoteRuntimeAuthReadyRef.current ||
          lastAuthenticatedScopeRef.current?.deviceId !== effectiveDeviceId) {
        return false;
      }
      const now = Date.now();
      const outage = transientOutageRef.current?.deviceId === effectiveDeviceId
        ? transientOutageRef.current
        : { deviceId: effectiveDeviceId, since: now, attempts: 0 };
      outage.attempts += 1;
      transientOutageRef.current = outage;
      if (now - outage.since >= TRANSIENT_DEVICE_OUTAGE_GRACE_MS) return false;
      const delayMs = Math.min(8_000, 1_000 * 2 ** (outage.attempts - 1));
      logHydrationPhase('transient-failure-held', { kind, attempts: outage.attempts, delayMs });
      window.setTimeout(() => {
        if (isCurrentAuthCheck()) void runAuthCheckRef.current();
      }, delayMs);
      return true;
    };

    const renderShellForUnavailableSelectedDevice = async (
      payload: RemoteSurfaceAuthPayload | null | undefined,
      preferredDeviceId: string | null | undefined,
      connectionError?: string
    ): Promise<void> => {
      const accountEmail = await verifyAccount();
      if (!isCurrentAuthCheck()) return;
      // Device authentication cannot mount the shell without a public account.
      if (!accountEmail) {
        showUnauthenticatedRemoteLogin();
        return;
      }
      const enrollmentRequired = isRemoteDeviceEnrollmentRequired(payload);
      const unavailableMessage = connectionError ?? (enrollmentRequired
        ? REMOTE_DEVICE_ENROLLMENT_REQUIRED
        : 'Unable to reach the selected desktop device.');
      const hasRetainedRuntimeAuth = Boolean(
        isCanonicalDeviceSurface &&
        getRemoteSessionId() &&
        getRemoteSessionToken()
      );
      rootPublicDevicesAuthMissingRef.current = false;
      lastAuthenticatedScopeRef.current = {
        deviceId: readTrimmedString(preferredDeviceId) ?? effectiveDeviceId ?? null,
      };
      if (!hasRetainedRuntimeAuth) {
        setAuthenticatedAccountUsesUserOauth(false);
      }
      setIsAuthenticated(true);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setTransientBootstrapError(unavailableMessage);
      setError(unavailableMessage);
      const pendingDevices = rosterForAccount(accountEmail)?.request;
      void refreshRemoteDevicesForSelector(preferredDeviceId, remoteHeaderDevices, pendingDevices)
        .then(devices => {
          if (!isCurrentAuthCheck() || connectionError || enrollmentRequired || devices.length === 0) return;
          const offlineMessage = 'The selected desktop device is offline or unreachable right now.';
          setTransientBootstrapError(offlineMessage);
          setError(offlineMessage);
        });
    };

    const showUnauthenticatedRemoteLogin = (message: string | null = null) => {
      accountScopeWithdrawn = true;
      setIsInitializing(false);
      setAccountScopeEmail(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(canPromptForRemoteLogin);
      setShowTwoFactorPage(false);
      setError(
        message ??
          (canPromptForRemoteLogin ? null : 'Unable to resolve remote access for this account.')
      );
    };

    logHydrationPhase('start', {
      routeDeviceId: deviceId,
      effectiveDeviceId,
      routeView,
      requestedSessionId,
      localRemoteDevHost,
      localVanityRemoteHost,
    });
    if (!effectiveDeviceId && (!localRemoteDevHost || requestedEmployeeId)) {
      if (rootPublicDevicesAuthMissingRef.current) {
        showUnauthenticatedRemoteLogin();
        return;
      }

      // Console account restoration and authorized device discovery can run
      // together. The roster still decides where an employee link routes.
      if (isConsoleLanding) void verifyAccount().catch(() => undefined);
      try {
        const deviceRouteResult = await routeToFirstAvailableUserDevice();
        rootPublicDevicesAuthMissingRef.current = false;
        if (deviceRouteResult === 'routed') {
          return;
        }

        const accountEmail = await verifyAccount();
        if (!isCurrentAuthCheck()) return;
        if (!accountEmail && deviceRouteResult === 'no-console-employees') {
          showUnauthenticatedRemoteLogin();
          return;
        }
        const confirmedEmptyConsole = deviceRouteResult === 'no-console-employees';
        setEmptyConsoleAccount(confirmedEmptyConsole ? accountEmail : null);
        setAuthenticatedAccountUsesUserOauth(false);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        setError(
          confirmedEmptyConsole ? null : deviceRouteResult === 'no-devices'
            ? 'No remote devices are available for this account.'
            : requestedEmployeeId ? 'This employee is unavailable for this account.'
            : 'No remote access is available for this account.'
        );
        setIsInitializing(false);
        return;
      } catch (deviceLoadError) {
        if (!isMissingPublicAuthenticationError(deviceLoadError)) {
          console.warn(
            '[RemoteSurface] Failed to load user devices for root remote bootstrap:',
            deviceLoadError
          );
          if (isConsoleLanding && !hasExplicitScopedRoute && await verifyAccount()) {
            if (!isCurrentAuthCheck()) return;
            setEmptyConsoleAccount(null);
            setError('Your AI employees could not be loaded. Please try again.');
            setIsInitializing(false);
            return;
          }
        }
        if (isMissingPublicAuthenticationError(deviceLoadError)) {
          rootPublicDevicesAuthMissingRef.current = true;
        }
      }

      if (isCurrentAuthCheck()) showUnauthenticatedRemoteLogin();
      return;
    }

    if (!effectiveDeviceId && localRemoteDevHost) {
      setIsInitializing(false);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(canPromptForRemoteLogin);
      setShowTwoFactorPage(false);
      setError('Local remote access is not available from this desktop app yet.');
      return;
    }

    // Bridge credentials are transport inputs, not resolved employee context.
    // Every surface hydrates identity through the same scoped auth response.
    if (
      !reconnectAfterUpdate &&
      effectiveDeviceId &&
      isAuthenticated &&
      remoteRuntimeAuthReady &&
      getRemoteSessionId() &&
      getRemoteSessionToken()
    ) {
      const lastAuthenticatedScope = lastAuthenticatedScopeRef.current;
      if (lastAuthenticatedScope?.deviceId === effectiveDeviceId) {
        setIsInitializing(false);
        setIsRemoteScopeSwitching(false);
        setError(null);
        setTransientBootstrapError(null);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        return;
      }
    }

    // A fresh hosted tab may have the public site's HttpOnly account cookie
    // before it has the account credential used by the device relay. Give the
    // existing account restore a head start before probing that device. Warm
    // tabs with a relay credential can still verify both scopes in parallel.
    const publicHeaders = effectiveDeviceId && isHostedConsole && !isNativeRemoteSessionContext()
      ? new Headers(getRemotePublicApiAuthHeaders())
      : null;
    const restoreAccountFirst = publicHeaders !== null &&
      !publicHeaders.has('x-aglit-public-chat-session') && !publicHeaders.has('authorization');
    if (effectiveDeviceId && (restoreAccountFirst ||
        !dockAccountEmailRef.current || lastAuthenticatedScopeRef.current?.deviceId !== effectiveDeviceId)) {
      void verifyAccount();
    }

    // A relay can return a bare 401 after sign-out. Offer the normal approval
    // flow only for a computer in the verified account's current roster.
    const needsBrowserApproval = async (email: string | null): Promise<boolean> => {
      if (!email || !effectiveDeviceId || !isHostedConsole || isMobileEmbed ||
          isNativeRemoteSessionContext() || !canPromptForRemoteLogin) return false;
      const roster = rosterForAccount(email);
      if (!roster) return false;
      const [inventory, signing, encryption] = await Promise.all([
        roster.request.catch(() => null),
        runtimeAPI.hasSecuritySigningKey().catch(() => false),
        runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
      ]);
      return (!signing || !encryption) && rosterForAccount(email) === roster &&
        Boolean(inventory?.devices.some(device => device.deviceId === effectiveDeviceId &&
          device.enabled !== false && device.localOnly !== true));
    };

    authCheckInFlightScopeRef.current = authScopeKey;
    setAuthResponseDiagnostic(null);
    const noteAuthResponse = (result: RemoteSurfaceAuthResult | null | undefined) => {
      if (isCurrentAuthCheck() && result?.diagnostic) {
        setAuthResponseDiagnostic({ routeKey: bootstrapRouteKey, detail: result.diagnostic });
      }
    };
    let recheckIfBindingWasReplaced = () => false;
    try {
      // Canonical Chats/Tasks URLs use device scope. Revalidating the
      // same backend-resolved scope must not tear down its chat or roster.
      const retainRuntimeAuth = shouldRetainRemoteBootstrapAuth({
        authenticated: isAuthenticated,
        runtimeAuthReady: remoteRuntimeAuthReady,
        hasSessionCredentials: Boolean(getRemoteSessionId() && getRemoteSessionToken()),
        currentScope: {
          deviceId: effectiveDeviceId ?? null,
        },
        authenticatedScope: lastAuthenticatedScopeRef.current,
      });
      setIsInitializing(!retainRuntimeAuth);
      if (!retainRuntimeAuth) setRemoteRuntimeAuthReady(false);
      if (restoreAccountFirst) {
        await verifyAccount();
        if (!isCurrentAuthCheck()) return;
      }
      const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
        const publicChatSessionId =
          isConcreteChatSession &&
          typeof requestedSessionId === 'string' &&
          requestedSessionId.trim().length > 0
            ? requestedSessionId.trim()
            : null;
        const result = await checkRemoteSurfaceAuth({
          deviceId: effectiveDeviceId,
          includeRemoteSessionToken,
          ...(publicChatSessionId
            ? {
                headers: {
                  // Conversation context must not replace the public account authentication session.
                  'x-aglit-conversation-session-id': publicChatSessionId,
                },
              }
            : {}),
        });
        noteAuthResponse(result);
        return result;
      };

      const probedRemoteSessionToken = getRemoteSessionToken();
      recheckIfBindingWasReplaced = () => {
        const liveToken = getRemoteSessionToken();
        if (!liveToken || liveToken === probedRemoteSessionToken) return false;
        window.setTimeout(() => {
          if (isCurrentAuthCheck()) void runAuthCheckRef.current();
        }, 0);
        return true;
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
      });
      if (!isCurrentAuthCheck()) return;
      if (!ok && status === 401 && effectiveDeviceId &&
          (shouldRetryRemoteAuthCheckWithoutSession(payload) ||
            (!readTrimmedString(payload?.reason) && payload?.requiresTwoFactor !== true &&
              payload?.requiresEmail !== true))) {
        // Recover the account and device in one path. A verified replacement
        // that another caller installed can be checked without a second repair.
        const accountEmail = await verifyAccount();
        if (!isCurrentAuthCheck()) return;
        if (accountEmail) {
          const liveToken = getRemoteSessionToken();
          const bindingReplaced = Boolean(liveToken && liveToken !== probedRemoteSessionToken);
          ({ ok, status, payload } = await runCheckAuthRequest(bindingReplaced));
          logHydrationPhase('auth-response-after-rejection', {
            ok, status, bindingReplaced,
            reason: readTrimmedString(payload?.reason),
            authenticated: payload?.authenticated === true,
          });
        }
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

      // Keep this exact shell, auth context and chat while the replacement starts.
      // Genuine access denials still pass through the normal authorization flow.
      if (!ok && (status >= 500 || status === 429) && readDesktopUpdate(effectiveDeviceId)) {
        logHydrationPhase('desktop-update-wait', { status });
        return;
      }
      if (status === 401 || status === 403 || payload?.requiresTwoFactor === true ||
          payload?.requiresEmail === true) {
        finishDesktopUpdate(effectiveDeviceId, updateAtStart);
      }

      applyRemoteResolvedContextPayload(payload);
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

      const restored = ok && payload?.requiresTwoFactor === true && effectiveDeviceId
        ? await authenticateRemoteSurfaceSession({
            deviceId: effectiveDeviceId, isCurrent: isCurrentAuthCheck, teamApprovalOnly: true,
            verifyPublicAccount: verifyAccount,
          })
        : null;
      if (!isCurrentAuthCheck()) return;
      noteAuthResponse(restored?.response);
      payload = (restored?.session?.payload as RemoteSurfaceAuthPayload | undefined) ?? payload;
      if (
        payload?.reason === REMOTE_ENROLLMENT_UNAVAILABLE ||
        restored?.response?.payload?.reason === REMOTE_ENROLLMENT_UNAVAILABLE
      ) {
        if (recheckIfBindingWasReplaced()) return;
        await renderShellForUnavailableSelectedDevice(
          payload, payloadDeviceId || effectiveDeviceId, REMOTE_ENROLLMENT_RETRY_MESSAGE
        );
        return;
      }

      // A challenge response can be HTTP 200 and carry authenticated=true because the
      // public email/session is valid, but it is not a remote runtime session yet.
      // Route it to the 2FA UI before attempting key/bootstrap material repair.
      if (ok && payload?.requiresTwoFactor === true) {
        if (!dockAccountEmailRef.current) await verifyAccount();
        if (!isCurrentAuthCheck() || recheckIfBindingWasReplaced()) return;
        const requiresEmail = payload?.requiresEmail === true;
        rootPublicDevicesAuthMissingRef.current = false;
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteSessionState();
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        setShowLoginDialog(canPromptForRemoteLogin && requiresEmail);
        setShowTwoFactorPage(canPromptForRemoteLogin && !requiresEmail);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setIsInitializing(false);
        return;
      }

      // A public account may be allowed to reach this device while its client
      // keys still need enrollment. This starts the existing signed bootstrap;
      // runtime readiness still requires the complete verified session below.
      const requiresAuthorizedKeyEnrollment =
        payload?.viewerAuthorized === true && payload?.requiresKeyEnrollment === true;
      if (ok && (payload?.authenticated === true || requiresAuthorizedKeyEnrollment)) {
        // Establish the public/native account before any account-scoped key lookup
        // or signed device bootstrap. Device metadata is not an account authority.
        const priorAccount = verifiedPublicAccountRef.current;
        const verifiedAccountMatches = priorAccount && probedRemoteSessionToken &&
          payload?.sessionToken === probedRemoteSessionToken && payload.authenticated === true &&
          readTrimmedString(payload.authenticatedEmail)?.toLowerCase() === priorAccount.email &&
          getRemoteUserEmail()?.trim().toLowerCase() === priorAccount.email &&
          browserAccountServerOrigin() === priorAccount.origin &&
          getPublicChatAuthGeneration() === priorAccount.authGeneration &&
          Date.now() - priorAccount.verifiedAt < VERIFIED_PUBLIC_ACCOUNT_REUSE_MS;
        const publicAccountEmail = (restored?.session && restored.authenticatedEmail)
          || (verifiedAccountMatches ? priorAccount.email : await verifyAccount());
        if (!isCurrentAuthCheck()) return;
        if (publicAccountEmail) setAccountScopeEmail(publicAccountEmail);
        const authenticatedAccountEmail = publicAccountEmail ?? getRemoteUserEmail();
        if (!authenticatedAccountEmail) {
          throw new Error('Sign in to your account before verifying this device connection.');
        }
        const targetDeviceId = payloadDeviceId || effectiveDeviceId;
        // Root entry points must adopt the verified device route before mounting
        // the desktop: its transport is scoped by the route, not the selector.
        if (targetDeviceId && !hasExplicitScopedRoute) {
          if (skipDeviceFallback()) return;
          const routeTarget = resolveLiveRemoteRouteTarget(bootstrapRouteTarget);
          replaceRoute({
            deviceId: targetDeviceId,
            view: routeTarget.view,
            sessionId: routeTarget.sessionId,
          });
          return;
        }
        // The global device list is a cookie-authenticated KV-backed read. Start it as soon as
        // public auth succeeds so the selector is not limited to the scoped bootstrap device
        // while runtime key binding and account-label hydration finish.
        const roster = rosterForAccount(authenticatedAccountEmail);
        const userDevicesStartedAt = roster?.startedAt ?? getTimingNow();
        const deviceListRequest = roster?.request ?? loadRemoteUserDeviceList(publicApiClient, {
          deviceId: payloadDeviceId || effectiveDeviceId,
        });
        if (!roster && effectiveDeviceId && hasExplicitScopedRoute) {
          earlyRoster = {
            account: authenticatedAccountEmail, authGeneration: getPublicChatAuthGeneration(),
            startedAt: userDevicesStartedAt, request: deviceListRequest,
          };
        }
        const userDevicesRequest = deviceListRequest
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

        let registeredDeviceFingerprint: string | undefined;
        if (targetDeviceId && requiresRemoteDevicePairing(targetDeviceId, authenticatedAccountEmail)) {
          const inventory = await userDevicesRequest;
          if (!isCurrentAuthCheck()) return;
          const registeredDevice = inventory?.devices.find(device =>
            device.deviceId === targetDeviceId && device.enabled !== false && device.localOnly !== true
          );
          const fingerprint = registeredDevice?.publicKeyFingerprint;
          if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint)) {
            clearStaleRemoteSessionState();
            setIsAuthenticated(false);
            setRemoteRuntimeAuthReady(false);
            setError(null);
            setShowLoginDialog(false);
            setShowTwoFactorPage(canPromptForRemoteLogin);
            return;
          }
          // The enrollment key anchors identity proof. The guest still decides
          // whether this authenticated account needs a code before it creates a session.
          registeredDeviceFingerprint = fingerprint;
        }

        await runtimeAPI.waitForSecurityCredentialUpdate();
        if (!isCurrentAuthCheck()) return;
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
            // A probe can describe the session that was replaced during a repair.
            // Rebind using the stored identity; only sign-out removes that identity.
            console.info('[RemoteSurface] Repairing mismatched device session binding', {
              hasStoredServerKey: Boolean(localEncryptionInfo?.hasServerKey),
            });
          }
        }

        let freshAuthenticationPayload: RemoteSurfaceAuthPayload | null = null;
        const payloadSessionToken = readTrimmedString(payload?.sessionToken);
        const payloadSessionId =
          readTrimmedString(payload?.remoteSessionId) ?? readTrimmedString(payload?.sessionId);
        // Identity labels and roster enrichment are refreshed below, after the
        // scoped key/session binding succeeds. They must not hold authentication
        // (and the first desktop frame) behind extra public API round trips.
        let bootstrap: PublicApiSecurityBootstrapResult | null = null;
        const requiresFreshKeyBinding =
          !payloadSessionId ||
          !payloadSessionToken ||
          !signingReady ||
          !encryptionReady ||
          !storedEncryptionMatchesServer ||
          shouldEnrollMissingRemoteIdentityProof(payload);
        if (requiresFreshKeyBinding) {
          logHydrationPhase('key-bootstrap-start', {
            hasPayloadSessionId: Boolean(payloadSessionId),
            hasPayloadSessionToken: Boolean(payloadSessionToken),
            signingReady,
            encryptionReady,
            storedEncryptionMatchesServer,
          });
          try {
            const result = await authenticateRemoteSurfaceSession({
              deviceId: payloadDeviceId || effectiveDeviceId,
              authenticatedEmail: authenticatedAccountEmail,
              registeredDeviceFingerprint,
              isCurrent: isCurrentAuthCheck,
            });
            noteAuthResponse(result?.response);
            freshAuthenticationPayload = (result?.session?.payload as RemoteSurfaceAuthPayload | undefined)
              ?? result?.response?.payload ?? null;
            bootstrap = result?.session?.bootstrap ?? null;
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
        if (!bootstrap && !requiresFreshKeyBinding) {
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

        if (!isCurrentAuthCheck()) return;
        const finalRemoteSessionId =
          bootstrap?.sessionId ?? (requiresFreshKeyBinding ? null : getRemoteSessionId());
        const finalRemoteSessionToken =
          bootstrap?.sessionToken ?? (requiresFreshKeyBinding ? null : getRemoteSessionToken());
        if (!finalRemoteSessionId || !finalRemoteSessionToken) {
          if (recheckIfBindingWasReplaced()) return;
          const lastAuthenticationPayload =
            freshAuthenticationPayload as RemoteSurfaceAuthPayload | null;
          if (isRemoteDeviceEnrollmentRequired(lastAuthenticationPayload) &&
              lastAuthenticationPayload?.requiresTwoFactor !== true && payload?.requiresTwoFactor !== true &&
              lastAuthenticationPayload?.requiresEmail !== true && payload?.requiresEmail !== true) {
            await renderShellForUnavailableSelectedDevice(
              lastAuthenticationPayload, payloadDeviceId || effectiveDeviceId || null
            );
            return;
          }
          if (lastAuthenticationPayload?.reason === REMOTE_ENROLLMENT_UNAVAILABLE) {
            await renderShellForUnavailableSelectedDevice(
              payload, payloadDeviceId || effectiveDeviceId, REMOTE_ENROLLMENT_RETRY_MESSAGE
            );
            return;
          }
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
            setAuthenticatedAccountUsesUserOauth(false);
            setIsAuthenticated(false);
            setRemoteRuntimeAuthReady(false);
            setError(null);
            setShowLoginDialog(false);
            setShowTwoFactorPage(true);
            return;
          }
          lastAuthenticatedScopeRef.current = null;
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

        // The plaintext auth probe carries only enrollment status. Adopt workspace
        // context after the fresh bootstrap has been verified and committed.
        const verifiedFreshPayload = freshAuthenticationPayload as RemoteSurfaceAuthPayload | null;
        if (verifiedFreshPayload?.authenticated === true) {
          applyRemoteResolvedContextPayload(verifiedFreshPayload);
        }

        const initialAccountState = buildRemoteAuthenticatedAccountState({
          authenticatedEmail: authenticatedAccountEmail,
          fetchedUserEmail: publicAccountEmail,
        });
        setAuthenticatedAccountUsesUserOauth(initialAccountState.includeUserOauth);
        setError(null);
        setTransientBootstrapError(null);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        setIsAuthenticated(true);
        setRemoteRuntimeAuthReady(true);
        transientOutageRef.current = null;
        lastAuthenticatedScopeRef.current = {
          deviceId: payloadDeviceId || effectiveDeviceId || null,
        };
        logHydrationPhase('runtime-ready', {
          deviceId: payloadDeviceId || effectiveDeviceId || null,
          hadBootstrapPayload: Boolean(bootstrap),
        });
        if (updateAtStart) {
          finishDesktopUpdate(effectiveDeviceId, updateAtStart);
          logHydrationPhase('desktop-update-reconnected');
        }

        void (async () => {
          const metadataStartedAt = getTimingNow();
          try {
            const devicesResponse = await userDevicesRequest;
            if (!isCurrentAuthCheck()) return;
            const accountState = buildRemoteAuthenticatedAccountState({
              authenticatedEmail: authenticatedAccountEmail,
              fetchedUserEmail: publicAccountEmail,
            });
            setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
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
              await refreshRemoteUserDeviceNames(devicesResponse);
            }
            console.info('[RemoteSurface] hydration metadata refresh complete', {
              elapsedMs: getElapsedMs(metadataStartedAt),
              totalElapsedMs: getElapsedMs(authCheckStartedAt),
              fetchedUserEmail: Boolean(publicAccountEmail),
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

      // Explicit challenges take precedence over missing-key recovery.
      const requiresTwoFactor = payload?.requiresTwoFactor === true;
      const requiresEmail = payload?.requiresEmail === true;

      // Transport failures must be classified before authentication failures. The
      // worker can return a metadata-safe 401 with `tunnel_unreachable` while the
      // public account remains valid but the selected runtime is offline. Clearing
      // the session in that case remounts the generic shell even though a concrete
      // chat URL remains authoritative.
      if (isTransientRemoteDeviceTransportFailure(status, payload)) {
        if (holdThroughTransientFailure('device-transport')) return;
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

      // A disconnected or revoked computer can remain in a saved employee route.
      // Recheck the public account before showing its selector. Never reuse the denied session.
      if (isHostedConsole && effectiveDeviceId && status === 403 &&
          payload?.error === 'device_forbidden') {
        if (recheckIfBindingWasReplaced()) return;
        clearStaleRemoteSessionState();
        await renderShellForUnavailableSelectedDevice(
          payload,
          effectiveDeviceId,
          'You can’t access this computer. Choose another employee or ask the owner to check remote access.'
        );
        return;
      }

      // A missing device pairing is scoped to this computer, not the public
      // account. Keep the selector available without granting runtime readiness.
      if (effectiveDeviceId && isRemoteDeviceEnrollmentRequired(payload) &&
          !(status === 401 && requiresTwoFactor && !requiresEmail)) {
        await renderShellForUnavailableSelectedDevice(payload, effectiveDeviceId);
        return;
      }

      if (status === 401) {
        const accountEmail = await verifyAccount();
        const prompt = !requiresEmail && (requiresTwoFactor ||
          ((!payload?.reason || payload.reason === 'unknown') && await needsBrowserApproval(accountEmail)));
        if (!isCurrentAuthCheck() || recheckIfBindingWasReplaced()) return;
        // This denial belongs to the selected connection. Retain other devices'
        // dock scopes until the public account changes or a chat read revokes access.
        rootPublicDevicesAuthMissingRef.current = false;
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteSessionState();
        setAuthenticatedAccountUsesUserOauth(false);
        setError(null);
        // An employee URL is a concrete destination. Leaving initialization set
        // keeps the shell on the loading mark after auth is missing.
        const canShowLogin = canPromptForRemoteLogin || Boolean(effectiveDeviceId);
        setShowLoginDialog(canShowLogin && !prompt && (!accountEmail || requiresEmail));
        if (accountEmail && !prompt && !requiresEmail) setError('This computer did not authorize the connection.');
        setShowTwoFactorPage(canShowLogin && prompt);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setIsInitializing(false);
        return;
      }
      if (effectiveDeviceId && status >= 500) {
        if (holdThroughTransientFailure(`status-${status}`)) return;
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
      setAuthenticatedAccountUsesUserOauth(false);
      clearStaleRemoteSessionState();
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setError(
        typeof payload?.message === 'string' ? payload.message : 'Unable to validate remote access.'
      );
    } catch (authError) {
      if (!isCurrentAuthCheck()) return;
      const failure = authError as { status?: number; code?: string } | null;
      if (failure?.status === 401 || failure?.status === 403) {
        finishDesktopUpdate(effectiveDeviceId, updateAtStart);
      } else if (readDesktopUpdate(effectiveDeviceId) &&
          (failure?.code === DESKTOP_UPDATING || !failure?.status || failure.status >= 500)) {
        return;
      }
      // Stale-route cancellations were discarded above. A cancellation that
      // still owns this route must finish through recovery below; silently
      // returning would clear initialization without a ready runtime, error,
      // or sign-in action and strand the employee switch on an empty shell.
      console.error('[RemoteSurface] Auth check failed:', authError);
      // The phone refuses a token it has already replaced and gives this page the current one.
      if (recheckIfBindingWasReplaced()) return;
      if (isAuthenticationRequiredError(authError)) {
        // A selected device's denial is not a public account logout.
        const accountEmail = await verifyAccount();
        const prompt = await needsBrowserApproval(accountEmail);
        if (!isCurrentAuthCheck()) return;
        // This denial belongs to the selected connection. Retain other devices'
        // dock scopes until the public account changes or a chat read revokes access.
        lastAuthenticatedScopeRef.current = null;
        clearStaleRemoteSessionState();
        setAuthenticatedAccountUsesUserOauth(false);
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setShowLoginDialog(canPromptForRemoteLogin && !accountEmail);
        setShowTwoFactorPage(prompt);
        setError(accountEmail && !prompt ? 'This computer did not authorize the connection.' : null);
        return;
      }
      if (isRemoteClientUpdateRequired(authError)) {
        setIsAuthenticated(false);
        setRemoteRuntimeAuthReady(false);
        setShowLoginDialog(false);
        setShowTwoFactorPage(false);
        setError(REMOTE_CLIENT_UPDATE_REQUIRED);
        return;
      }
      if (effectiveDeviceId) {
        if (holdThroughTransientFailure('request-error')) return;
        await renderShellForUnavailableSelectedDevice(null, effectiveDeviceId);
        return;
      }
      lastAuthenticatedScopeRef.current = null;
      clearStaleRemoteSessionState();
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setError('Unable to validate remote access. Please sign in again.');
    } finally {
      if (
        authCheckId === latestAuthCheckIdRef.current &&
        authCheckInFlightScopeRef.current === authScopeKey
      ) {
        authCheckInFlightScopeRef.current = null;
      }
      if (isCurrentAuthCheck()) {
        setIsRemoteScopeSwitching(false);
        setIsInitializing(false);
      }
    }
  }, [
    bootstrapRouteKey,
    bootstrapRouteTarget,
    hasOAuthCallbackFailed,
    canPromptForRemoteLogin,
    deviceId,
    isAuthenticated,
    remoteRuntimeAuthReady,
    localVanityRemoteHost,
    localRemoteDevHost,
    isHostedConsole,
    isConsoleLanding,
    isCanonicalDeviceSurface,
    getCurrentRouteDeviceId,
    hasExplicitScopedRoute,
    publicApiClient,
    refreshRemoteUserDeviceNames,
    remoteHeaderSelectedDeviceId,
    remoteUserDeviceNameById,
    replaceRoute,
    requestedSessionId,
    requestedEmployeeId,
    routeEmployeeId,
    resolveLiveRemoteRouteTarget,
    routeView,
    routeDeviceId,
    showLoginDialog,
    pendingDeviceApprovalId,
    showTwoFactorPage,
    setIsInitializing,
    setError,
    isMobileEmbed,
    isConcreteChatSession,
  ]);

  useEffect(() => {
    if (!isMobileEmbed) return;
    const revokeAccount = () => {
      setAccountScopeEmail(null);
      latestAuthCheckIdRef.current++;
      authCheckInFlightScopeRef.current = null;
      lastAuthenticatedScopeRef.current = null;
      clearStaleRemoteSessionState({ clearPublicAuth: true });
      useSessionHistoryStore.setState({ summaries: [] });
      useWebChatDockStore.getState().setAccountScope(null);
      useRemoteScopeStore.getState().clearContext();
      useRemoteScopeStore.getState().bumpCacheEpoch();
      clearRemoteResolvedContext();
      invalidateRemoteUserDeviceListCache();
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setRemoteHeaderDevices([]);
      setIsInitializing(true);
    };
    const admitAccount = () => { void runAuthCheck(); };
    window.addEventListener('aglitMobileAccountChanged', revokeAccount);
    window.addEventListener('aglitMobileAccountReady', admitAccount);
    return () => {
      window.removeEventListener('aglitMobileAccountChanged', revokeAccount);
      window.removeEventListener('aglitMobileAccountReady', admitAccount);
    };
  }, [isMobileEmbed, runAuthCheck, clearRemoteResolvedContext]);

  const runAuthCheckRef = useRef(runAuthCheck);
  runAuthCheckRef.current = runAuthCheck;
  useEffect(() => {
    if (!desktopUpdate || !isDocumentVisible) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const probe = async () => {
      if (disposed || desktopUpdate !== readDesktopUpdate(updateDeviceId)) return;
      if (Date.now() >= desktopUpdate.expiresAt) {
        finishDesktopUpdate(updateDeviceId, desktopUpdate);
        await runAuthCheckRef.current(true);
        return;
      }
      await runAuthCheckRef.current(true);
      if (!disposed && desktopUpdate === readDesktopUpdate(updateDeviceId)) {
        timer = setTimeout(probe, Math.min(2_000, Math.max(0, desktopUpdate.expiresAt - Date.now())));
      }
    };
    timer = setTimeout(probe, Math.max(0, desktopUpdate.retryAt - Date.now()));
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [desktopUpdate, isDocumentVisible, updateDeviceId]);

  useEffect(() => {
    if (!loginRecheckPending || showLoginDialog || showTwoFactorPage) return;
    setLoginRecheckPending(false);
    void runAuthCheckRef.current();
  }, [loginRecheckPending, showLoginDialog, showTwoFactorPage]);

  useEffect(() => {
    if (!isOAuthCallbackPending || typeof window === 'undefined') {
      return;
    }

    let cancelled = false;
    const completeOAuthCallback = async () => {
      try {
        const target = desktopOAuthCallbackTarget(window.location.href);
        if (target) {
          // The originating native runtime owns this attempt. Do not consume the
          // browser's OAuth cookie, exchange its code or bootstrap another device.
          window.history.replaceState(null, '', '/oauth/callback');
          window.location.replace(target);
          return;
        }
      } catch {
        setHasOAuthCallbackFailed(true);
        setError('This desktop sign-in callback is invalid. Start sign-in again.');
        setIsInitializing(false);
        setIsOAuthCallbackPending(false);
        return;
      }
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
          signupDeclaration: 'age-and-terms-2026-12-14',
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
    routeKey: bootstrapRouteKey,
    isOAuthCallbackPending,
    hasOAuthCallbackFailed,
    isMobileEmbed,
    mobileBridgeReady,
    runAuthCheckRef,
  });

  useRemoteBootstrapResumeRecovery(
    (isMobileEmbed || Boolean(deviceId || routeDeviceId)) &&
      !isOAuthCallbackPending &&
      !hasOAuthCallbackFailed &&
      !showLoginDialog &&
      !showTwoFactorPage &&
      !desktopUpdate &&
      (!isAuthenticated || !remoteRuntimeAuthReady || isRemoteScopeSwitching),
    () => {
      // The current check has its own deadline. Returning to the tab can join
      // that check instead of discarding it and starting another request.
      if (isMobileEmbed && !mobileBridgeReady) return;
      void runAuthCheckRef.current();
    }
  );

  useEffect(() => {
    if (!isDocumentVisible || desktopUpdate) {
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
    const retryDelayMs = isRemoteDeviceEnrollmentRequired(retryableBootstrapError)
      ? ENROLLMENT_REQUIRED_RECHECK_DELAY_MS
      : TRANSIENT_REMOTE_BOOTSTRAP_RETRY_DELAYS_MS[retryIndex];
    const timer = window.setTimeout(() => {
      transientBootstrapRetryAttemptRef.current += 1;
      console.info('[RemoteSurface] Retrying transient device bootstrap failure', {
        attempt: transientBootstrapRetryAttemptRef.current,
        deviceId: getCurrentRouteDeviceId(),
      });
      setIsInitializing(true);
      setIsRemoteScopeSwitching(false);
      void runAuthCheckRef.current();
    }, Math.max(retryDelayMs, deviceCooldownRemaining(getCurrentRouteDeviceId())));

    return () => window.clearTimeout(timer);
  }, [
    desktopUpdate,
    error,
    getCurrentRouteDeviceId,
    isInitializing,
    isDocumentVisible,
    showLoginDialog,
    showTwoFactorPage,
    transientBootstrapError,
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
      if (reason === 'public_session_expired') {
        // Streams can report expiry for an old device session after a switch.
        // Only a confirmed loss of public account auth clears the global dock.
        const account = dockAccountEmailRef.current;
        void fetchRemoteAuthenticatedAccountEmail({
          isCurrent: () => dockAccountEmailRef.current === account,
          onUnauthenticated: () => setAccountScopeEmail(null),
        });
      }
      void runAuthCheck();
    };
    const handleRemoteSessionChallenge = (event: Event) => {
      const challengeDeviceId = event instanceof CustomEvent ? event.detail?.deviceId : null;
      if (!challengeDeviceId || challengeDeviceId !== getCurrentRouteDeviceId() ||
          !canPromptForRemoteLogin || showLoginDialog || showTwoFactorPage ||
          document.visibilityState === 'hidden') return;

      // The server explicitly requires approval for this device. Stop scoped
      // requests while the ordinary device verification UI owns recovery.
      latestAuthCheckIdRef.current += 1;
      authCheckInFlightScopeRef.current = null;
      lastAuthenticatedScopeRef.current = null;
      setAuthenticatedAccountUsesUserOauth(false);
      setRemoteRuntimeAuthReady(false);
      setIsAuthenticated(false);
      setIsInitializing(false);
      setIsRemoteScopeSwitching(false);
      setError(null);
      setShowTwoFactorPage(true);
    };
    window.addEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired);
    window.addEventListener('remoteSessionChallengeRequired', handleRemoteSessionChallenge);
    return () => {
      window.removeEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired);
      window.removeEventListener('remoteSessionChallengeRequired', handleRemoteSessionChallenge);
    };
  }, [runAuthCheck, getCurrentRouteDeviceId, canPromptForRemoteLogin, showLoginDialog, showTwoFactorPage]);

  useEffect(() => {
    return () => {
      clearRemoteResolvedContext();
    };
  }, [clearRemoteResolvedContext]);

  useEffect(() => {
    setSessionInitEmployeeId(resolvedSessionInitEmployeeId);
  }, [resolvedSessionInitEmployeeId, setSessionInitEmployeeId]);

  useEffect(() => {
    if (!isCanonicalDeviceSurface) {
      clearRemoteResolvedContext();
    }
  }, [clearRemoteResolvedContext, isCanonicalDeviceSurface]);

  const phoneDeviceId = useLocalDeviceId();
  const effectiveRemoteHeaderDevices = useMemo(() => {
    const named = applyRemoteUserDeviceNames(remoteHeaderDevices, remoteUserDeviceNameById);
    if (!phoneDeviceId) return named;
    // This phone's own employee is one more device in the same Console document.
    const phone: RemoteHeaderDeviceOption = {
      deviceId: phoneDeviceId,
      deviceName: getMobileComputersBridge()?.initialLocalEmployee?.name?.trim() || 'This phone',
    };
    return [phone, ...named.filter(device => device.deviceId !== phoneDeviceId)];
  }, [remoteHeaderDevices, remoteUserDeviceNameById, phoneDeviceId]);
  const effectiveRemoteHeaderSelectedDeviceId =
    deviceId || remoteHeaderSelectedDeviceId || effectiveRemoteHeaderDevices[0]?.deviceId || null;
  const bootstrapError = isRemoteScopeSwitching || isInitializing ? null : error;
  const connectionFailure = bootstrapError && authResponseDiagnostic?.routeKey === bootstrapRouteKey
    ? authResponseDiagnostic.detail : null;
  const acceptedDeviceApprovalPending = Boolean(pendingDeviceApprovalId &&
    pendingDeviceApprovalId === (routeDeviceId || effectiveRemoteHeaderSelectedDeviceId || deviceId));
  const status: RemoteBootstrapStatus = acceptedDeviceApprovalPending || (!routePending && showTwoFactorPage)
    ? 'needs_2fa'
    : routePending || isInitializing || isRemoteScopeSwitching
      ? 'booting'
      : showLoginDialog ? 'needs_email'
        : bootstrapError ? 'error' : isAuthenticated ? 'authenticated' : 'needs_email';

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
    });

    setError(null);
    if (!isInitializing) {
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
  ]);

  const handleLoginSuccess = useCallback(
    (payload?: CompanyEmailLoginSuccessPayload) => {
      setHasOAuthCallbackFailed(false);
      invalidateRemoteUserDeviceListCache();
      useRemoteScopeStore.getState().bumpCacheEpoch();
      rootPublicDevicesAuthMissingRef.current = false;
      if (payload) {
        applyRemoteResolvedContextPayload(payload);
        applyRemoteDocumentBranding(payload);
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
      if (nextDeviceId) {
        const routeTarget = resolveLiveRemoteRouteTarget({
          view: 'new-chat',
          sessionId: null,
        });
        replaceRoute({
          deviceId: nextDeviceId,
          view: routeTarget.view,
          sessionId: routeTarget.sessionId,
        });
      }
      setShowLoginDialog(false);
      setShowTwoFactorPage(false);
      setIsAuthenticated(false);
      setRemoteRuntimeAuthReady(false);
      setIsInitializing(true);
      // Recheck after the closed-dialog render; this callback still sees the
      // dialog as open and would skip authentication.
      setLoginRecheckPending(true);
    },
    [
      deviceId,
      remoteHeaderSelectedDeviceId,
      remoteUserDeviceNameById,
      replaceRoute,
      resolveLiveRemoteRouteTarget,
    ]
  );

  const handleAccountLogout = useCallback(async () => {
    const returnHome = !isMobileEmbed && !isNativeRemoteSessionContext() &&
      isBrowserHostedAppHostname(window.location.hostname) && !isStandaloneServer();
    const home = returnHome ? new URL('/', buildRemoteWorkspaceHomepageLoginUrl(window.location.href)) : null;
    const { enrollmentPending, signedOut, revocationUnconfirmed, cleanupFailed } = await logoutRemoteAuthSession({
      homeOrigin: home?.origin,
      sessionId: requestedSessionId,
      includeUserOauth: authenticatedAccountUsesUserOauth,
    });
    if (!signedOut) return;
    setAccountScopeEmail(null);
    setAuthenticatedAccountUsesUserOauth(false);
    setIsAuthenticated(false);
    setRemoteRuntimeAuthReady(false);
    setError(enrollmentPending ? 'Signed out here. Team device revocation is pending or could not be confirmed.' : null);
    // A login redirect can silently restore the home site's separate session.
    // Never send a return route or account data on an explicit browser sign-out.
    setShowLoginDialog(!returnHome);
    setShowTwoFactorPage(false);
    invalidateRemoteUserDeviceListCache();
    useRemoteScopeStore.getState().bumpCacheEpoch();
    if (home) {
      if (cleanupFailed) home.searchParams.set('cleanup', 'failed');
      if (revocationUnconfirmed) home.searchParams.set('revocation', 'unconfirmed');
      home.searchParams.set('finishSignOut', enrollmentPending ? 'pending' : '1');
      window.location.replace(home.href);
    }
  }, [authenticatedAccountUsesUserOauth, isMobileEmbed, requestedSessionId]);

  const handleRemoteHeaderDeviceSelect = useCallback(
    (nextDeviceId: string) => {
      const normalized = nextDeviceId.trim();
      const projectsPage = /^\/projects\/*$/.test(window.location.pathname);
      clearDeclinedDeviceVerification(normalized);
      if (!normalized || (!projectsPage && normalized === (deviceId || remoteHeaderSelectedDeviceId))) {
        return;
      }
      // Invalidate the old employee's reads before changing the route. Its
      // delayed roster refresh must not publish an unavailable result here.
      latestAuthCheckIdRef.current += 1;
      authCheckInFlightScopeRef.current = null;
      // Browser credentials are already bound to account/client/device. Selecting
      // another employee must not revoke the connection that owns our open chats.
      // Native embeds still supply a single selected-device transport.
      if (isNativeRemoteSessionContext()) clearStaleRemoteSessionState();
      clearRemoteResolvedContext();
      persistPinnedRemoteDeviceId(normalized);
      setRemoteHeaderSelectedDeviceId(normalized);
      const selectRoute = projectsPage ? replaceRoute : pushRoute;
      selectRoute({
        deviceId: normalized,
        view: 'new-chat',
        sessionId: null,
        employeeId: remoteHeaderDevices.find(device => device.deviceId === normalized)?.employeeId ?? null,
        sessionInitEmployeeId: null,
      });
    },
    [clearRemoteResolvedContext, deviceId, remoteHeaderDevices, remoteHeaderSelectedDeviceId, pushRoute, replaceRoute]
  );

  const refreshRemoteHeaderDevices = useCallback(async () => {
    const applyDeviceList = (devicesResponse: PublicApiDeviceListResponse | null) => {
      const userDevices = normalizeRemoteHeaderDevicesFromUserDeviceList(devicesResponse);
      if (userDevices.length === 0) return false;
      setRemoteHeaderDevices(current =>
        areRemoteHeaderDeviceListsEquivalent(current, userDevices) ? current : userDevices
      );
      setRemoteHeaderSelectedDeviceId(current => {
        if (current && userDevices.some(device => device.deviceId === current)) {
          return current;
        }
        return userDevices[0]?.deviceId ?? current;
      });
      return true;
    };

    try {
      const cachedResponse = peekRemoteDeviceInventory();
      const appliedCached = cachedResponse && applyDeviceList(cachedResponse);
      const devicesResponse = await loadRemoteUserDeviceList(publicApiClient, {
        deviceId: remoteHeaderSelectedDeviceId,
      });
      if (devicesResponse === cachedResponse ? appliedCached : applyDeviceList(devicesResponse)) {
        await refreshRemoteUserDeviceNames(devicesResponse).catch(() => undefined);
      }
    } catch (error) {
      console.warn('[RemoteSurface] Failed to refresh remote header devices', error);
    }
  }, [
    publicApiClient,
    refreshRemoteUserDeviceNames,
    remoteHeaderSelectedDeviceId,
  ]);

  useEffect(() => {
    if (!accountScopeEmail) return;
    // The existing account stream replays its latest roster revision on reconnect.
    // A visible tab can sit idle indefinitely without polling account inventory.
    const refreshVisibleDevices = () => {
      if (document.visibilityState === 'visible') void refreshRemoteHeaderDevices();
    };
    const unsubscribeRevision = subscribeToDeviceInventoryRevision(refreshVisibleDevices);
    document.addEventListener('visibilitychange', refreshVisibleDevices);
    window.addEventListener('online', refreshVisibleDevices);
    refreshVisibleDevices();
    return () => {
      unsubscribeRevision();
      document.removeEventListener('visibilitychange', refreshVisibleDevices);
      window.removeEventListener('online', refreshVisibleDevices);
    };
  }, [accountScopeEmail, refreshRemoteHeaderDevices]);

  const handleRemoteHeaderDeviceDelete = useCallback(
    async (targetDeviceId: string) => {
      const normalized = targetDeviceId.trim();
      if (!normalized) {
        return;
      }
      const target = remoteHeaderDevices.find(device => device.deviceId === normalized);
      if (!target) throw Error('Selected employee is no longer listed');
      if (target.owned === true) {
        // This user-global route verifies ownership on the server. An offline
        // computer and its employee are not needed to revoke its registration.
        const receipt = await publicApiClient.invoke('/users/me/devices/:deviceId', { deviceId: normalized });
        if (!receipt.success) throw Error('Selected computer removal could not be verified');
      } else {
        // Registration removal belongs to the signed-in account directory. Its
        // original online employee executes the tool even if the target is offline.
        const actorDeviceId = remoteHeaderSelectedDeviceId?.trim();
        if (!actorDeviceId) throw Error('Select an available employee to remove this registration');
        const { employeeId } = await resolveEmployeeSettingsTarget(actorDeviceId);
        const removal = await executeTool({toolName:'p1_employee',employeeId,deviceId:actorDeviceId,
          args:{action:'remove_registration',employee_id:employeeId,device_id:normalized,confirm:true},
          x_aglit_ai_tool_reason:'Remove selected employee registration'});
        const receipt = removal.data as {device_id?:string;employee_id?:string;removed?:boolean;data_deleted?:boolean}|undefined;
        if (!removal.success || removal.isError || receipt?.device_id !== normalized || receipt.employee_id !== employeeId ||
            receipt.removed !== true || receipt.data_deleted !== false)
          throw Error(removal.error || 'Selected employee removal could not be verified');
      }
      invalidateRemoteUserDeviceListCache();
      const nextDevices = remoteHeaderDevices.filter(device => device.deviceId !== normalized);
      setRemoteHeaderDevices(nextDevices);
      if (remoteHeaderSelectedDeviceId === normalized) {
        const fallbackDeviceId = nextDevices[0]?.deviceId ?? null;
        setRemoteHeaderSelectedDeviceId(fallbackDeviceId);
        if (fallbackDeviceId) {
          persistPinnedRemoteDeviceId(fallbackDeviceId);
          {
            replaceRoute({
              deviceId: fallbackDeviceId,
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
    ]
  );

  const handleDownloadClick = useCallback((platform: 'ios' | 'android') => {
    analyticsService.trackEvent('download_click', {
      platform,
      surface: 'remote_workspace_page',
      asset_type: 'mobile_app',
    });
  }, []);

  const [deviceApprovalRecheckPending, setDeviceApprovalRecheckPending] = useState(false);
  useEffect(() => {
    if (!deviceApprovalRecheckPending || showTwoFactorPage || showLoginDialog) return;
    setDeviceApprovalRecheckPending(false);
    // Recheck only after the closed dialog has committed. Calling the completion
    // render's callback synchronously sees showTwoFactorPage=true and skips auth
    // hydration, leaving the newly paired device stuck at "Contacting...".
    // The latest callback still performs every normal account/device check.
    void runAuthCheckRef.current();
  }, [deviceApprovalRecheckPending, showTwoFactorPage, showLoginDialog]);

  const handleTwoFactorComplete = useCallback(() => {
    // The recheck must not read the pre-verification device inventory: a cached
    // unverified team made the app ask for 2FA again until it was restarted.
    rootPublicDevicesAuthMissingRef.current = false;
    invalidateRemoteUserDeviceListCache();
    setShowTwoFactorPage(false);
    setShowLoginDialog(false);
    setRemoteRuntimeAuthReady(false);
    setIsInitializing(true);
    setDeviceApprovalRecheckPending(true);
  }, []);

  const handleTwoFactorCancel = useCallback(() => {
    declineDeviceVerification(deviceId || remoteHeaderSelectedDeviceId);
    // The re-check that follows the closed dialog reports the cancellation.
    setShowTwoFactorPage(false);
    setIsInitializing(true);
    setDeviceApprovalRecheckPending(true);
  }, [deviceId, remoteHeaderSelectedDeviceId]);

  const openNormalSignIn = useCallback(() => {
    window.location.assign(buildRemoteOAuthRecoveryLoginUrl(window.location.href));
  }, []);
  const resetAuthFailure = useCallback(() => {
    rootPublicDevicesAuthMissingRef.current = false;
    invalidateRemoteUserDeviceListCache();
  }, []);
  const handleConsoleEmployeesChanged = useCallback(async () => {
    setEmptyConsoleAccount(null);
    setIsInitializing(true);
    resetAuthFailure();
    await runAuthCheck();
  }, [resetAuthFailure, runAuthCheck]);
  const checkForConsoleComputer = useCallback(async () => {
    const response = await loadRemoteUserDeviceList(publicApiClient, { force: true });
    return Boolean(response && ((response.totalDevices ?? 0) > 0 ||
      (Array.isArray(response.devices) && response.devices.length > 0)));
  }, [publicApiClient]);
  const { onRetry: retryAuth, retryLabel: authRetryLabel } = useRemoteAuthRecoveryAction({
    hasOAuthCallbackFailed,
    openNormalSignIn,
    runAuthCheck,
    resetAuthFailure,
    setIsInitializing,
    setIsRemoteScopeSwitching,
  });
  const canVerifySelectedDevice = Boolean(
    canPromptForRemoteLogin && !isMobileEmbed && accountScopeEmail &&
    effectiveRemoteHeaderSelectedDeviceId && isRemoteDeviceEnrollmentRequired(bootstrapError)
  );
  const handleRetry = useCallback(() => {
    clearDeclinedDeviceVerification(deviceId || remoteHeaderSelectedDeviceId);
    if (!canVerifySelectedDevice) {
      retryAuth();
      return;
    }
    setShowTwoFactorPage(true);
    setError(null);
    setTransientBootstrapError(null);
  }, [canVerifySelectedDevice, deviceId, remoteHeaderSelectedDeviceId, retryAuth]);
  const retryLabel = canVerifySelectedDevice ? 'Verify browser' : authRetryLabel;

  useEffect(() => {
    setRemoteBootstrapState({
      status,
      initialView,
      remoteRuntimeAuthReady: !routePending && !isRemoteScopeSwitching && status !== 'needs_2fa' && remoteRuntimeAuthReady,
      remoteAccountLabel: accountScopeEmail,
      onRemoteAccountLogout: handleAccountLogout,
      remoteHeaderDevices: effectiveRemoteHeaderDevices,
      remoteHeaderSelectedDeviceId: effectiveRemoteHeaderSelectedDeviceId,
      onRefreshRemoteHeaderDevices: refreshRemoteHeaderDevices,
      onRetry: handleRetry,
      retryLabel,
      onSelectRemoteHeaderDevice: handleRemoteHeaderDeviceSelect,
      onDeleteRemoteHeaderDevice: handleRemoteHeaderDeviceDelete,
      onTwoFactorComplete: handleTwoFactorComplete,
      error: bootstrapError,
      connectionFailure,
    });
  }, [
    accountScopeEmail,
    bootstrapError,
    connectionFailure,
    effectiveRemoteHeaderDevices,
    effectiveRemoteHeaderSelectedDeviceId,
    handleAccountLogout,
    handleRemoteHeaderDeviceDelete,
    handleRemoteHeaderDeviceSelect,
    refreshRemoteHeaderDevices,
    handleRetry,
    retryLabel,
    handleTwoFactorComplete,
    initialView,
    isRemoteScopeSwitching,
    remoteRuntimeAuthReady,
    routePending,
    setRemoteBootstrapState,
    status,
  ]);

  const isUnscopedConsoleLanding = isConsoleLanding && !hasExplicitScopedRoute && !deviceId;
  return {
    status,
    accountScopeEmail,
    desktopUpdating: Boolean(desktopUpdate),
    isUnscopedConsoleLanding,
    hasNoConsoleEmployees: isUnscopedConsoleLanding && !effectiveRemoteHeaderSelectedDeviceId &&
      Boolean(accountScopeEmail && accountScopeEmail === emptyConsoleAccount),
    onConsoleEmployeesChanged: handleConsoleEmployeesChanged,
    checkForConsoleComputer,
    hasResolvedDeviceContext: Boolean(effectiveRemoteHeaderSelectedDeviceId || routeDeviceId || deviceId),
    shouldShowMobileAppHint,
    onDownloadClick: handleDownloadClick,
    showLoginDialog: !routePending && showLoginDialog,
    onLoginSuccess: handleLoginSuccess,
    onTwoFactorComplete: handleTwoFactorComplete,
    onTwoFactorCancel: isMobileEmbed ? handleTwoFactorCancel : undefined,
    onRetry: handleRetry,
    retryLabel,
    error: bootstrapError,
    connectionFailure,
  };
}
