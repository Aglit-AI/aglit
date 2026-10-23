import {
  type CSSProperties,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNavigate } from 'react-router-dom';

import {
  type PublicApiCreateUserWithOAuthResponse,
  type PublicApiDeviceListResponse,
  type PublicApiManagedWorkspace,
  type RemoteDesktopDevice,
} from '@aglit-ai/public-api-client';
import {
  CompanyEmailLoginDialog,
  type EmailLoginDialogRequestCodeResult,
  type EmailLoginDialogVerifyCodeResult,
} from '@aglit-ai/shared-ui';
import {
  REMOTE_ACCESS_SESSION_SYNC_PATH,
  getLocalAppPublicOrigin,
  getLocalDesktopRuntimeOrigin,
} from '@aglit-ai/types';

import { Footer } from '../components/Footer';
import { HomeOperationsSections } from './HomeOperationsSections';
import { CustomerDownloadButton } from '../components/CustomerDownloadButton';
import {
  APP_CHAT_BASE_URL,
  LOCAL_DEV_APP_HOSTNAME,
  isLocalWebAppHost,
  isLocalWebDevHost,
} from '../config';
import {
  GOOGLE_CLIENT_ID,
  consumeOAuthState,
  consumeXRequestTokenSecret,
  ensureHostSessionCookies,
  getAppProtocolPrefix,
  getAppleOAuthRedirectUri,
  getOAuthRedirectUri,
  useAuth,
} from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';
import { customerDownloadCaption, useCustomerDownload } from '../hooks/useCustomerDownload';
import { useWebPushNotifications } from '../hooks/useWebPushNotifications';
import { useTypedTranslation } from '../i18n';
import { webPublicApiClient } from '../lib/publicApiClient';
import { setPublicChatAuthSessionId } from '../utils/remoteSessionStorage';
import { trackEvent } from '../utils/analytics';
import {
  buildAuthenticatedAppRootPath,
  clearAuthenticatedLoginIntent,
  selectFirstBackendOrderedDeviceWorkspace,
  shouldAutoNavigateAuthenticatedAppRoot,
} from '../utils/appRootNavigation';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import {
  extractPostLoginRedirectFromSearch,
  hasOAuthCallbackParams,
  normalizePostLoginRedirect,
} from '../utils/postLoginRedirect';
import { getPinnedRemoteDeviceId, setPinnedRemoteDeviceId } from '../utils/remoteSessionApi';

const USER_SESSION_SYNC_PATH = REMOTE_ACCESS_SESSION_SYNC_PATH;
const APP_PROTOCOL_PREFIX = getAppProtocolPrefix();
const FACEBOOK_DESKTOP_STATE_MARKER = '::facebook-desktop::';
const FACEBOOK_WEB_STATE_PREFIX = 'facebook::';
const POST_LOGIN_REDIRECT_STORAGE_KEY = 'aglit_post_login_redirect_to';
const PIPELINE_LOGIN_RETURN_COOKIE = 'aglit_pipeline_login_return';
const TEAM_LOGIN_RETURN_COOKIE = 'aglit_team_login_return';
const MANAGEMENT_LOGIN_RETURN_COOKIE = 'aglit_management_login_return';
const isManagementReturn = (value: string) => {
  const normalized = normalizePostLoginRedirect(value);
  return Boolean(normalized && ['https://pipelines.aglit.ai', 'https://teams.aglit.ai'].includes(new URL(normalized).origin));
};
const REMOTE_LAUNCHED_QUERY_PARAM = 'remoteLaunched';
const ALLOWED_LOCAL_POST_LOGIN_HOSTNAMES = LOCAL_DEV_APP_HOSTNAME ? [LOCAL_DEV_APP_HOSTNAME] : [];
const normalizeConfiguredPostLoginRedirect = (value: string | null | undefined): string | null =>
  normalizePostLoginRedirect(value, ALLOWED_LOCAL_POST_LOGIN_HOSTNAMES);
const isLocalWebHost = (hostname: string): boolean => isLocalWebDevHost(hostname);
const isAuthenticatedWebAppHost = (hostname: string): boolean =>
  hostname === 'console.aglit.ai' || isLocalWebAppHost(hostname);
const isWorkspaceVanityHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return hostname.endsWith('.aglit.ai') && hostname !== 'console.aglit.ai';
};
const VANITY_HOST_DISPLAY_NAMES: Record<string, string> = {
  a16z: 'a16z',
  anthropic: 'Anthropic',
  capitalone: 'Capital One',
  datadog: 'Datadog',
  datadoghq: 'Datadog',
  handshake: 'Handshake',
  joinhandshake: 'Handshake',
  meridian: 'Meridian',
  meridianai: 'Meridian',
  meshy: 'Meshy AI',
  meshyai: 'Meshy AI',
  openai: 'OpenAI',
  scale: 'Scale AI',
  scaleai: 'Scale AI',
  shv: 'Sutter Hill Ventures',
  sutterhillventures: 'Sutter Hill Ventures',
  x: 'xAI',
  xai: 'xAI',
};

const resolveVanityWorkspaceDisplayName = (): string | null => {
  if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
    return null;
  }

  const hostname = (window.location.hostname || '').trim().toLowerCase();
  const label = hostname.replace(/\.aglit\.ai$/, '').trim();
  if (!label) {
    return null;
  }

  if (VANITY_HOST_DISPLAY_NAMES[label]) {
    return VANITY_HOST_DISPLAY_NAMES[label];
  }

  return label
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map(segment => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ');
};

type GeneratedEnterpriseWorkspaceBootstrap = {
  workspaceId: string;
  vanitySubdomains: string[];
  slug: string;
  displayName: string;
  companyId: string;
  companyName: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
};

// Workspace metadata arrives through the authenticated bootstrap; no fleet catalog ships to browsers.
const GENERATED_ENTERPRISE_WORKSPACES: GeneratedEnterpriseWorkspaceBootstrap[] = [];

const resolveVanityWorkspaceBootstrap = (): GeneratedEnterpriseWorkspaceBootstrap | null => {
  if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
    return null;
  }

  const hostname = (window.location.hostname || '').trim().toLowerCase();
  const vanitySubdomain = hostname.replace(/\.aglit\.ai$/, '').trim();
  if (!vanitySubdomain) {
    return null;
  }

  return (
    GENERATED_ENTERPRISE_WORKSPACES.find(
      workspace =>
        Array.isArray(workspace.vanitySubdomains) &&
        workspace.vanitySubdomains.includes(vanitySubdomain)
    ) ?? null
  );
};

type DemoModalMode = 'login' | 'ineligible' | 'request' | 'hire';
type EffectiveAglitsPayload = {
  effectiveReferences?: Array<{
    id?: string;
    slug?: string;
    source?: string;
    displayName?: string;
    companyLogoUrl?: string;
    metadata?: Record<string, unknown>;
    runtimeConfig?: Record<string, unknown>;
  }>;
  deviceId?: string;
  routingTarget?: WorkspaceRoutingTargetPayload;
};

type WorkspaceRoutingTargetPayload = {
  deviceId?: string;
  [key: string]: unknown;
};

type RemoteWorkspaceReferencesPayload = {
  references?: Array<{
    id?: string;
    slug?: string;
    source?: string;
    displayName?: string;
    metadata?: Record<string, unknown>;
    runtimeConfig?: Record<string, unknown>;
    companyId?: string;
    companyName?: string;
    companyLogoUrl?: string;
    organizationId?: string;
    organizationName?: string;
    teamId?: string;
    teamName?: string;
    scopeType?: 'company' | 'organization' | 'team';
    scopeId?: string;
  }>;
};
type SessionTransferPayload = {
  sessionId: string;
  csrfToken?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: string | null;
};

const readStoredPostLoginRedirect = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  // This tab's explicit destination wins over another tab's short-lived cookie.
  try {
    const stored = normalizeConfiguredPostLoginRedirect(
      window.sessionStorage.getItem(POST_LOGIN_REDIRECT_STORAGE_KEY)
    );
    if (stored) return stored;
  } catch { /* Cookie fallback also works when session storage is unavailable. */ }
  if (['aglit.ai','console.aglit.ai'].includes(window.location.hostname)) {
    const shared = normalizeConfiguredPostLoginRedirect(readCurrentOriginCookie(MANAGEMENT_LOGIN_RETURN_COOKIE));
    if (shared && isManagementReturn(shared)) return shared;
    // Compatibility for login journeys started before this update.
    if (readCurrentOriginCookie(TEAM_LOGIN_RETURN_COOKIE) === '1') return 'https://teams.aglit.ai/';
    if (readCurrentOriginCookie(PIPELINE_LOGIN_RETURN_COOKIE) === '1') return 'https://pipelines.aglit.ai/';
  }
  return null;
};

const writeStoredPostLoginRedirect = (value: string | null): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (['aglit.ai','console.aglit.ai'].includes(window.location.hostname) && window.location.protocol === 'https:') {
    const destination = normalizeConfiguredPostLoginRedirect(value);
    const managementReturn = destination && isManagementReturn(destination) ? destination : null;
    // Navigation hint only: the receiving site still validates the session and
    // CSRF. Store one closed destination so stale Teams/Pipeline flags cannot win.
    document.cookie = `${MANAGEMENT_LOGIN_RETURN_COOKIE}=${managementReturn ? encodeURIComponent(managementReturn) : ''}; Path=/; Domain=.aglit.ai; Secure; SameSite=Lax; Max-Age=${managementReturn ? 300 : 0}`;
    for (const name of [TEAM_LOGIN_RETURN_COOKIE, PIPELINE_LOGIN_RETURN_COOKIE])
      document.cookie = `${name}=; Path=/; Domain=.aglit.ai; Secure; SameSite=Lax; Max-Age=0`;
  }
  try {
    if (value) {
      window.sessionStorage.setItem(POST_LOGIN_REDIRECT_STORAGE_KEY, value);
      return;
    }
    window.sessionStorage.removeItem(POST_LOGIN_REDIRECT_STORAGE_KEY);
  } catch {
    // Best effort only.
  }
};

const extractRemoteDeviceIdFromRedirect = (redirectTo: string): string | null => {
  try {
    const url = new URL(redirectTo);
    const queryDeviceId = url.searchParams.get('deviceId')?.trim();
    if (queryDeviceId) {
      return queryDeviceId;
    }
    const match = /^\/devices\/([^/]+)/.exec(url.pathname);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
};

const inferCompanyIdFromEmail = (value: string | null | undefined): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized.includes('@')) {
    return '';
  }
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1) {
    return '';
  }
  return normalized
    .slice(atIndex + 1)
    .trim()
    .toLowerCase();
};

const getRemoteAccessAppOrigin = (): string => {
  if (typeof window !== 'undefined' && isLocalWebHost(window.location.hostname)) {
    return getLocalAppPublicOrigin();
  }

  return APP_CHAT_BASE_URL || window.location.origin;
};

const getAppEntryUrl = (): string => {
  if (typeof window === 'undefined') {
    return APP_CHAT_BASE_URL || 'https://console.aglit.ai/';
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  if (isLocalWebDevHost(hostname)) {
    return `${getLocalAppPublicOrigin()}/`;
  }

  return APP_CHAT_BASE_URL || 'https://console.aglit.ai/';
};

const getFacebookDesktopCallbackPort = (state: string): string => {
  const fallbackPort = new URL(getLocalDesktopRuntimeOrigin('localhost')).port;
  const markerIndex = state.indexOf(FACEBOOK_DESKTOP_STATE_MARKER);
  if (markerIndex === -1) {
    return fallbackPort;
  }
  const encodedConfig = state.slice(markerIndex + FACEBOOK_DESKTOP_STATE_MARKER.length).trim();
  const port = encodedConfig.split('::')[1]?.trim() ?? '';
  return /^\d+$/.test(port) ? port : fallbackPort;
};

const getFacebookDesktopCallbackPath = (state: string): string => {
  const markerIndex = state.indexOf(FACEBOOK_DESKTOP_STATE_MARKER);
  if (markerIndex === -1) {
    return '/oauth/facebook/callback';
  }
  const encodedConfig = state.slice(markerIndex + FACEBOOK_DESKTOP_STATE_MARKER.length).trim();
  const encodedPath = encodedConfig.split('::')[2]?.trim() ?? '';
  if (!encodedPath) {
    return '/oauth/facebook/callback';
  }
  try {
    const decoded = decodeURIComponent(encodedPath);
    return decoded.startsWith('/') ? decoded : '/oauth/facebook/callback';
  } catch {
    return '/oauth/facebook/callback';
  }
};

const selectPreferredWorkspaceReference = (
  references: EffectiveAglitsPayload['effectiveReferences'],
  options?: {
    preferredWorkspaceId?: string | null;
  }
): {
  id?: string;
  slug?: string;
  source?: string;
  metadata?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
} | null => {
  if (!Array.isArray(references) || references.length === 0) {
    return null;
  }

  const normalized = references.filter(
    reference => typeof reference?.id === 'string' && reference.id.trim().length > 0
  );
  if (normalized.length === 0) {
    return null;
  }

  const preferredWorkspaceId =
    typeof options?.preferredWorkspaceId === 'string' ? options.preferredWorkspaceId.trim() : '';
  if (preferredWorkspaceId) {
    const preferredWorkspace = normalized.find(
      reference => reference.id?.trim() === preferredWorkspaceId
    );
    if (preferredWorkspace) {
      return preferredWorkspace;
    }
  }

  const preferredNonDefaultWorkspace = normalized.find(reference => {
    const source =
      typeof reference.source === 'string' ? reference.source.trim().toLowerCase() : '';
    return source !== 'package:@aglit-ai/aglit-workspace';
  });

  return preferredNonDefaultWorkspace ?? normalized[0] ?? null;
};

const selectRemoteDeviceCandidates = (
  devices: RemoteDesktopDevice[] | null | undefined
): RemoteDesktopDevice[] => {
  if (!Array.isArray(devices) || devices.length === 0) {
    return [];
  }

  const enabledDevices = devices.filter(device => device.enabled !== false);
  const candidates = enabledDevices.length > 0 ? enabledDevices : devices;

  return candidates
    .map((device, index) => ({ device, index }))
    .sort((left, right) => {
      const leftHealthy = left.device.isHealthy === true;
      const rightHealthy = right.device.isHealthy === true;
      if (leftHealthy !== rightHealthy) {
        return leftHealthy ? -1 : 1;
      }

      const leftTimestamp = Date.parse(left.device.lastSeen ?? left.device.lastUpdated ?? '');
      const rightTimestamp = Date.parse(right.device.lastSeen ?? right.device.lastUpdated ?? '');
      const leftSeen = Number.isFinite(leftTimestamp) ? leftTimestamp : 0;
      const rightSeen = Number.isFinite(rightTimestamp) ? rightTimestamp : 0;
      if (leftSeen !== rightSeen) {
        return rightSeen - leftSeen;
      }

      const leftOrder = getDemoDeviceOrder(left.device);
      const rightOrder = getDemoDeviceOrder(right.device);
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
      return left.index - right.index;
    })
    .map(entry => entry.device);
};

const getDemoDeviceOrder = (
  device: Pick<RemoteDesktopDevice, 'deviceName' | 'platform'>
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

const buildManagedWorkspaceReferences = (
  device: RemoteDesktopDevice,
  options?: {
    companyId?: string | null;
    workspaceId?: string | null;
  }
): EffectiveAglitsPayload['effectiveReferences'] => {
  if (!Array.isArray(device.managedWorkspaces) || device.managedWorkspaces.length === 0) {
    return [];
  }

  const normalizedCompanyId = options?.companyId?.trim().toLowerCase() || '';
  const normalizedWorkspaceId = options?.workspaceId?.trim() || '';
  const references: NonNullable<EffectiveAglitsPayload['effectiveReferences']> = [];

  for (const workspace of device.managedWorkspaces as PublicApiManagedWorkspace[]) {
    const workspaceId = workspace.workspaceId?.trim() || '';
    if (!workspaceId) {
      continue;
    }
    const companyId = workspace.companyId?.trim().toLowerCase() || '';
    if (normalizedWorkspaceId && workspaceId !== normalizedWorkspaceId) {
      continue;
    }
    if (normalizedCompanyId && companyId && companyId !== normalizedCompanyId) {
      continue;
    }

    references.push({
      id: workspaceId,
      slug: workspace.slug?.trim() || undefined,
      source: workspace.slug?.trim() ? `package:@aglit-ai/${workspace.slug.trim()}` : undefined,
      displayName:
        workspace.companyName?.trim() || workspace.primaryAssistantName?.trim() || undefined,
      companyLogoUrl: workspace.companyLogoUrl?.trim() || undefined,
      metadata: {
        routingTarget: { deviceId: device.deviceId },
        ...(companyId ? { companyId } : {}),
        ...(workspace.companyName?.trim() ? { companyName: workspace.companyName.trim() } : {}),
        ...(workspace.primaryAssistantAgentId?.trim()
          ? { primaryAssistantAgentId: workspace.primaryAssistantAgentId.trim() }
          : {}),
        ...(workspace.primaryAssistantName?.trim()
          ? { primaryAssistantName: workspace.primaryAssistantName.trim() }
          : {}),
        ...(workspace.primaryAssistantShortDescription?.trim()
          ? {
              primaryAssistantShortDescription: workspace.primaryAssistantShortDescription.trim(),
            }
          : {}),
        ...(Array.isArray(workspace.primaryAssistantExamplePhrases)
          ? { primaryAssistantExamplePhrases: workspace.primaryAssistantExamplePhrases }
          : {}),
        ...(Array.isArray(workspace.remoteAccessAllowedEmailPatterns)
          ? { remoteAccessAllowedEmailPatterns: workspace.remoteAccessAllowedEmailPatterns }
          : {}),
      },
    });
  }

  return references;
};

const mergeRemoteWorkspaceReferences = (
  primary: EffectiveAglitsPayload['effectiveReferences'],
  fallback: EffectiveAglitsPayload['effectiveReferences']
): EffectiveAglitsPayload['effectiveReferences'] => {
  const merged: NonNullable<EffectiveAglitsPayload['effectiveReferences']> = [];
  const seen = new Set<string>();
  for (const reference of [...(primary ?? []), ...(fallback ?? [])]) {
    const id = reference?.id?.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    merged.push(reference);
  }
  return merged;
};

const resolveWithin = async <T,>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timeoutId = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

const loadRemoteWorkspaceReferences = async (
  deviceId: string,
  options?: {
    companyId?: string | null;
    workspaceId?: string | null;
  }
): Promise<EffectiveAglitsPayload['effectiveReferences']> => {
  if (typeof window === 'undefined') {
    return [];
  }

  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return [];
  }

  const lookupOrigin =
    typeof window !== 'undefined' && isAuthenticatedWebAppHost(window.location.hostname)
      ? window.location.origin
      : getRemoteAccessAppOrigin();
  const url = new URL('/remote-access/api/workspaces', lookupOrigin);
  url.searchParams.set('deviceId', normalizedDeviceId);
  url.searchParams.set('includeInternal', '1');
  const normalizedCompanyId = options?.companyId?.trim().toLowerCase() || '';
  if (normalizedCompanyId) {
    url.searchParams.set('companyId', normalizedCompanyId);
  }
  void options?.workspaceId;

  const headers: HeadersInit = {
    Accept: 'application/json',
  };

  const response = await fetchWithAuth(url.toString(), {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  const contentType = response.headers.get('content-type') || '';
  if (!response.ok || !contentType.toLowerCase().includes('application/json')) {
    return [];
  }

  const payload = (await response.json()) as RemoteWorkspaceReferencesPayload;
  return Array.isArray(payload.references) ? payload.references : [];
};

const writeCurrentOriginSessionCookies = (payload: {
  sessionId?: string | null;
  csrfToken?: string | null;
}) => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }
  if (!isLocalWebHost(window.location.hostname)) {
    return;
  }

  const attributes = ['path=/', 'SameSite=Lax'];
  if (payload.sessionId) {
    document.cookie = `aglit_session_id=${encodeURIComponent(payload.sessionId)}; ${attributes.join('; ')}`;
  }
  if (payload.csrfToken) {
    document.cookie = `aglit_csrf_token=${encodeURIComponent(payload.csrfToken)}; ${attributes.join('; ')}`;
  }
};

const readCurrentOriginCookie = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [cookieName, ...valueParts] = cookie.trim().split('=');
    if (cookieName !== name) {
      continue;
    }
    try {
      const value = decodeURIComponent(valueParts.join('=')).trim();
      return value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  return null;
};

const syncSessionToRemoteOrigin = async (
  targetOrigin: string,
  payload: SessionTransferPayload,
  options?: { deviceId?: string | null }
): Promise<void> => {
  const syncUrl = new URL(USER_SESSION_SYNC_PATH, targetOrigin);
  const deviceId = options?.deviceId?.trim();
  if (
    deviceId &&
    isLocalWebHost(syncUrl.hostname.replace(/^[^.]+\./, '')) &&
    !syncUrl.searchParams.has('deviceId')
  ) {
    syncUrl.searchParams.set('deviceId', deviceId);
  }

  await fetch(syncUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
};

const submitSessionSyncRedirectForm = (
  targetOrigin: string,
  payload: SessionTransferPayload,
  redirectTo: string,
  options?: { deviceId?: string | null }
): void => {
  if (typeof document === 'undefined') {
    return;
  }

  const syncUrl = new URL(USER_SESSION_SYNC_PATH, targetOrigin);
  const deviceId = options?.deviceId?.trim();
  if (
    deviceId &&
    isLocalWebHost(syncUrl.hostname.replace(/^[^.]+\./, '')) &&
    !syncUrl.searchParams.has('deviceId')
  ) {
    syncUrl.searchParams.set('deviceId', deviceId);
  }

  const form = document.createElement('form');
  form.method = 'POST';
  form.action = syncUrl.toString();
  form.style.display = 'none';

  const appendField = (name: string, value: string | null | undefined) => {
    if (typeof value !== 'string' || value.length === 0) {
      return;
    }
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  };

  appendField('sessionId', payload.sessionId);
  appendField('csrfToken', payload.csrfToken ?? null);
  appendField('accessToken', payload.accessToken ?? null);
  appendField('refreshToken', payload.refreshToken ?? null);
  appendField('accessTokenExpiresAt', payload.accessTokenExpiresAt ?? null);
  appendField('redirectTo', redirectTo);

  document.body.appendChild(form);
  form.submit();
};

const isPublicApiClientError = (
  error: unknown
): error is { message: string; status: number; path: string; url: string } => {
  return (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    'status' in error &&
    'path' in error &&
    'url' in error
  );
};

type ProductScene = {
  id: string;
  title: string;
  shortTitle: string;
  caption: string;
  mode: 'new-chat' | 'tasks' | 'chat';
  visual: 'browser' | 'terminal' | 'updates' | 'board' | 'drive' | 'email' | 'mobile';
};

const PRODUCT_SCENES: ProductScene[] = [
  {
    id: 'new-chat',
    title: 'A virtual employee with a real computer',
    shortTitle: 'Computer work',
    caption: 'It opens apps, browses, runs terminal commands, and shows progress as it works.',
    mode: 'new-chat',
    visual: 'browser',
  },
  {
    id: 'terminal-apps',
    title: 'Terminal and native Mac apps',
    shortTitle: 'Computer control',
    caption:
      'Run commands, manipulate files, and operate the same native applications your team uses.',
    mode: 'new-chat',
    visual: 'terminal',
  },
  {
    id: 'live-updates',
    title: 'Updates while the work happens',
    shortTitle: 'Live supervision',
    caption:
      'Follow progress, receive notifications, intervene when needed, and review every important decision.',
    mode: 'chat',
    visual: 'updates',
  },
  {
    id: 'tasks',
    title: 'A board for accountable work',
    shortTitle: 'Task tracking',
    caption:
      'Plan recurring work and track every assignment in a familiar Jira or Linear-style operating view.',
    mode: 'tasks',
    visual: 'board',
  },
  {
    id: 'drive',
    title: 'Google Drive as a working surface',
    shortTitle: 'Documents and data',
    caption:
      'Read, create, and update Docs, Sheets, and shared files while leaving the final artifact open for review.',
    mode: 'new-chat',
    visual: 'drive',
  },
  {
    id: 'email',
    title: 'An inbox that can finish the thread',
    shortTitle: 'Email operations',
    caption:
      'Triage messages, prepare researched replies, attach the right files, and respond inside explicit policy.',
    mode: 'chat',
    visual: 'email',
  },
  {
    id: 'mobile',
    title: 'The workforce in your pocket',
    shortTitle: 'Mobile command',
    caption:
      'Watch live work, approve sensitive actions, reply to the employee, and open exact task results from mobile.',
    mode: 'chat',
    visual: 'mobile',
  },
] as const;

const WORKFLOW_CARDS = [
  {
    title: 'Delegate operational work',
    body: 'Ask for an outcome. The employee handles the browser, desktop, terminal, and follow-up tasks needed to finish it.',
    stat: '01',
  },
  {
    title: 'Keep control while it works',
    body: 'Watch live sessions, gate sensitive actions, and inspect proof before work moves forward.',
    stat: '02',
  },
  {
    title: 'Manage it like a teammate',
    body: 'Use owners, recurring tasks, sprint boards, history, and shared workspaces so AI work stays accountable.',
    stat: '03',
  },
] as const;

function AppSceneChrome({ mode }: { mode: ProductScene['mode'] }) {
  void mode;
  return (
    <div
      className="aglit-entry-art"
      aria-hidden="true"
      onPointerMove={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - bounds.left) / bounds.width - 0.5;
        const y = (event.clientY - bounds.top) / bounds.height - 0.5;
        event.currentTarget.style.setProperty('--hero-tilt-x', `${x * 5}deg`);
        event.currentTarget.style.setProperty('--hero-tilt-y', `${y * -4}deg`);
        event.currentTarget.style.setProperty('--hero-shine-x', `${50 + x * 30}%`);
      }}
      onPointerLeave={event => {
        event.currentTarget.style.removeProperty('--hero-tilt-x');
        event.currentTarget.style.removeProperty('--hero-tilt-y');
        event.currentTarget.style.removeProperty('--hero-shine-x');
      }}
    >
      <div className="aglit-entry-glow" />
      <div className="aglit-entry-stage">
        <div className="aglit-entry-plane" />
        <article className="aglit-entry-shell">
          <header className="aglit-entry-appbar">
            <div className="aglit-entry-wordmark">Aglit</div>
            <div className="aglit-entry-divider" />
            <div className="aglit-entry-selector">
              <i /> Agle Mac <span>/</span> My workspace <b>⌄</b>
            </div>
            <div className="aglit-entry-header-actions">
              <button>+ New Chat</button>
              <button className="active">✓</button>
              <button>◌</button>
              <button>◎</button>
            </div>
          </header>

          <div className="aglit-entry-appbody">
            <section className="aglit-entry-workspace">
              <div className="aglit-entry-workspace-head">
                <div>
                  <small>WORKSPACE</small>
                  <h3>Tasks</h3>
                  <p>Assign work. Review proof. Keep moving.</p>
                </div>
                <button>+ New task</button>
              </div>
              <div className="aglit-entry-filterbar">
                <span className="active">Board</span>
                <span>List</span>
                <span>Calendar</span>
                <b>3 active</b>
              </div>
              <div className="aglit-entry-board">
                <div className="aglit-entry-column">
                  <div className="aglit-entry-column-head">
                    <span>TO DO</span>
                    <b>2</b>
                  </div>
                  <article>
                    <small>OPERATIONS</small>
                    <strong>Reconcile vendor invoices</strong>
                    <p>Finance workspace · Today</p>
                    <em>Ready</em>
                  </article>
                  <article>
                    <small>RESEARCH</small>
                    <strong>Map competitor launches</strong>
                    <p>Browser + Sheets</p>
                    <em>Queued</em>
                  </article>
                </div>
                <div className="aglit-entry-column">
                  <div className="aglit-entry-column-head">
                    <span>IN PROGRESS</span>
                    <b>1</b>
                  </div>
                  <article className="is-running">
                    <small>LIVE COMPUTER</small>
                    <strong>Prepare weekly pipeline review</strong>
                    <p>Agle is working on your Mac</p>
                    <div className="aglit-entry-progress">
                      <i />
                    </div>
                  </article>
                </div>
                <div className="aglit-entry-column">
                  <div className="aglit-entry-column-head">
                    <span>DONE</span>
                    <b>4</b>
                  </div>
                  <article className="is-done">
                    <small>COMPLETED</small>
                    <strong>Update account records</strong>
                    <p>12 records · proof attached</p>
                    <em>✓ Reviewed</em>
                  </article>
                  <article className="is-done">
                    <small>COMPLETED</small>
                    <strong>Publish launch brief</strong>
                    <p>Docs + Slack</p>
                    <em>✓ Delivered</em>
                  </article>
                </div>
              </div>
            </section>
          </div>
        </article>

        <article className="aglit-entry-live-panel">
          <div className="aglit-entry-live-head">
            <span>
              <i /> LIVE COMPUTER
            </span>
            <b>Browser</b>
            <b>Terminal</b>
            <em>00:42</em>
          </div>
          <div className="aglit-entry-live-canvas">
            <div className="aglit-entry-browser">
              <div className="aglit-entry-browser-bar">
                <i />
                <i />
                <i />
                <span>pipeline.company.com</span>
              </div>
              <div className="aglit-entry-browser-body">
                <aside />
                <main>
                  <strong>Pipeline review</strong>
                  <span />
                  <span />
                  <span />
                </main>
              </div>
            </div>
            <div className="aglit-entry-terminal-card">
              <b>aglit %</b>
              <span>syncing account data...</span>
              <span>12 / 12 verified</span>
              <strong>done</strong>
            </div>
          </div>
          <div className="aglit-entry-composer">
            <span>Ask Agle to adjust the work…</span>
            <button>↑</button>
          </div>
        </article>
      </div>
    </div>
  );
}

function CapabilityMachine({ visual }: { visual: ProductScene['visual'] }) {
  const labels: Record<ProductScene['visual'], string> = {
    browser: 'BROWSER / CONTROLLED',
    terminal: 'MAC / NATIVE EXECUTION',
    updates: 'SESSION / LIVE',
    board: 'WORK / TRACKED',
    drive: 'DRIVE / CONNECTED',
    email: 'INBOX / POLICY BOUND',
    mobile: 'MOBILE / COMMAND SURFACE',
  };

  return (
    <div
      className={`capability-machine capability-machine-${visual}`}
      aria-hidden="true"
      onPointerMove={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - bounds.left) / bounds.width - 0.5;
        const y = (event.clientY - bounds.top) / bounds.height - 0.5;
        event.currentTarget.style.setProperty('--machine-tilt-x', `${x * 8}deg`);
        event.currentTarget.style.setProperty('--machine-tilt-y', `${y * -6}deg`);
        event.currentTarget.style.setProperty('--machine-shine-x', `${50 + x * 45}%`);
      }}
      onPointerLeave={event => {
        event.currentTarget.style.removeProperty('--machine-tilt-x');
        event.currentTarget.style.removeProperty('--machine-tilt-y');
        event.currentTarget.style.removeProperty('--machine-shine-x');
      }}
    >
      <div className="capability-machine-depth" />
      <div className="capability-machine-face">
        <header>
          <span>{labels[visual]}</span>
          <i />
          <b>AGLE</b>
        </header>
        {visual === 'browser' && (
          <div className="capability-browser">
            <aside>
              <i />
              <i />
              <i />
              <i />
            </aside>
            <main>
              <div className="capability-url">company.app / pipeline</div>
              <h4>Account pipeline</h4>
              <span />
              <span />
              <span />
              <em>12 records selected</em>
            </main>
            <div className="capability-cursor">↖</div>
          </div>
        )}
        {visual === 'terminal' && (
          <div className="capability-terminal">
            <div>
              <b>aglit %</b> reconcile --workspace finance
            </div>
            <span>reading 12 vendor records</span>
            <span>matching invoice totals</span>
            <strong>✓ validation complete</strong>
            <footer>
              {['⌘', 'F', 'S', 'T', 'D'].map(item => (
                <i key={item}>{item}</i>
              ))}
            </footer>
          </div>
        )}
        {visual === 'updates' && (
          <div className="capability-updates">
            <div className="capability-timeline">
              <i />
              <span>Started browser research</span>
              <i />
              <span>Updated pipeline sheet</span>
              <i />
              <span>Waiting for approval</span>
            </div>
            <div className="capability-phone">
              <small>AGLIT · NOW</small>
              <strong>Pipeline review ready</strong>
              <p>12 accounts verified. Tap to review proof.</p>
            </div>
          </div>
        )}
        {visual === 'board' && (
          <div className="capability-board">
            {['TO DO', 'IN PROGRESS', 'DONE'].map((column, index) => (
              <section key={column}>
                <b>{column}</b>
                <div />
                <div className={index === 1 ? 'active' : ''} />
                <div />
              </section>
            ))}
          </div>
        )}
        {visual === 'drive' && (
          <div className="capability-drive">
            <aside>
              <b>DRIVE</b>
              <span>My files</span>
              <span>Shared</span>
              <span>Recent</span>
            </aside>
            <main>
              <div className="capability-sheet">
                <b>Q3 Pipeline Review</b>
                <i />
                <i />
                <i />
                <i />
              </div>
              <div className="capability-doc">
                <b>Launch Brief</b>
                <span />
                <span />
                <span />
              </div>
            </main>
          </div>
        )}
        {visual === 'email' && (
          <div className="capability-email">
            <aside>
              <b>INBOX</b>
              {['Partner follow-up', 'Invoice approval', 'Launch timing'].map(item => (
                <span key={item}>{item}</span>
              ))}
            </aside>
            <main>
              <small>RE: PARTNER FOLLOW-UP</small>
              <p>
                Thanks for the context. I reviewed the latest pipeline and attached the requested
                summary.
              </p>
              <div>
                <span>Q3-pipeline.xlsx</span>
                <button>Send reply</button>
              </div>
            </main>
          </div>
        )}
        {visual === 'mobile' && (
          <div className="capability-mobile">
            <div className="capability-mobile-phone">
              <header>
                <b>AGLIT AI</b>
                <span>•••</span>
              </header>
              <div className="capability-mobile-stream">
                <small>LIVE COMPUTER</small>
                <div>
                  <i />
                  <i />
                  <i />
                </div>
              </div>
              <div className="capability-mobile-task">
                <small>IN PROGRESS</small>
                <strong>Prepare pipeline review</strong>
                <span>12 accounts verified</span>
              </div>
              <footer>
                <i>⌂</i>
                <i>◌</i>
                <i>✓</i>
                <i>⌘</i>
              </footer>
            </div>
            <div className="capability-mobile-notification">
              <small>AGLIT · NOW</small>
              <strong>Approval required</strong>
              <p>Review the draft reply before it is sent.</p>
              <div>
                <span>Reject</span>
                <b>Review</b>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MarketingHomePage() {
  const { t } = useTypedTranslation();
  const customerDownload = useCustomerDownload();
  const {
    user,
    isAuthenticated,
    isLoading: authLoading,
    signIn,
    signInWithFacebook,
    signInWithX,
    signInWithApple,
    signOut,
    checkAuth,
  } = useAuth();
  useStartupSplash(!authLoading);
  useWebPushNotifications(!authLoading && isAuthenticated);
  const navigate = useNavigate();
  const [isMobileApp, setIsMobileApp] = useState(false);
  const [isLoginDialogOpen, setIsLoginDialogOpen] = useState(false);
  const [isLoginDialogEmailMode, setIsLoginDialogEmailMode] = useState(false);
  const loginDialogSurface: 'marketing_nav' = 'marketing_nav';
  const [pendingPostLoginRedirect, setPendingPostLoginRedirect] = useState<string | null>(() =>
    typeof window === 'undefined'
      ? null
      : (normalizeConfiguredPostLoginRedirect(
          new URLSearchParams(window.location.search).get('redirectTo')
        ) ?? readStoredPostLoginRedirect())
  );
  const [isCompletingPostLoginRedirect, setIsCompletingPostLoginRedirect] = useState(false);
  const postLoginRedirectFailedRef = useRef(false);
  const [loginAuthError, setLoginAuthError] = useState<string | null>(null);
  const [loginAuthProvider, setLoginAuthProvider] = useState<
    'google' | 'apple' | 'facebook' | 'x' | null
  >(null);
  const autoStartProviderRef = useRef<string | null>(null);
  const oauthCallbackStartedRef = useRef(false);
  const rootAutoRedirectStartedRef = useRef(false);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState(false);
  const [demoModalMode, setDemoModalMode] = useState<DemoModalMode>('login');
  const [demoEmail, setDemoEmail] = useState('');
  const [demoBudgetInput, setDemoBudgetInput] = useState('');
  const [demoWorkflowDescriptionInput, setDemoWorkflowDescriptionInput] = useState('');
  const [demoWorkflowFrequencyInput, setDemoWorkflowFrequencyInput] = useState('');
  const [isDemoRequestSubmitting, setIsDemoRequestSubmitting] = useState(false);
  const [demoRequestError, setDemoRequestError] = useState<string | null>(null);
  const [demoRequestSuccess, setDemoRequestSuccess] = useState<string | null>(null);
  const [oauthAppRedirectUrl, setOauthAppRedirectUrl] = useState<string | null>(null);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      // Returning from the provider via Back can restore a disabled button.
      if (event.persisted) setLoginAuthProvider(null);
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const className = 'aglit-home-modal-open';
    const shouldMarkModalOpen = isLoginDialogOpen || isDemoModalOpen;
    document.body.classList.toggle(className, shouldMarkModalOpen);
    return () => {
      document.body.classList.remove(className);
    };
  }, [isDemoModalOpen, isLoginDialogOpen]);
  const vanityWorkspaceBootstrap = useMemo(() => resolveVanityWorkspaceBootstrap(), []);
  const vanityWorkspaceDisplayName = useMemo(() => resolveVanityWorkspaceDisplayName(), []);
  const vanityWorkspaceLogoUrl = useMemo(() => {
    if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
      return null;
    }
    const rawLogoUrl = vanityWorkspaceBootstrap?.companyLogoUrl?.trim();
    if (!rawLogoUrl) {
      return null;
    }
    if (/^https?:\/\//i.test(rawLogoUrl)) {
      return rawLogoUrl;
    }
    if (rawLogoUrl.startsWith('/')) {
      return `${window.location.origin}${rawLogoUrl}`;
    }
    return null;
  }, [vanityWorkspaceBootstrap]);
  const vanityWorkspaceEmailDomainHint = useMemo(() => {
    const allowedPatterns = Array.isArray(
      vanityWorkspaceBootstrap?.remoteAccessAllowedEmailPatterns
    )
      ? vanityWorkspaceBootstrap.remoteAccessAllowedEmailPatterns
      : [];
    const explicitDomainPattern = allowedPatterns
      .map(pattern => (typeof pattern === 'string' ? pattern.trim().toLowerCase() : ''))
      .find(pattern => /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(pattern));
    if (explicitDomainPattern) {
      return explicitDomainPattern.slice(2);
    }
    return null;
  }, [vanityWorkspaceBootstrap]);
  const vanityWorkspaceEmailLabel = useMemo(() => {
    const companyName = vanityWorkspaceBootstrap?.companyName?.trim() || vanityWorkspaceDisplayName;
    if (!vanityWorkspaceEmailDomainHint) {
      return companyName || null;
    }
    if (companyName) {
      return `${companyName} (@${vanityWorkspaceEmailDomainHint})`;
    }
    return `@${vanityWorkspaceEmailDomainHint}`;
  }, [vanityWorkspaceBootstrap, vanityWorkspaceDisplayName, vanityWorkspaceEmailDomainHint]);
  const vanityWorkspaceEmailPromptText = useMemo(() => {
    if (vanityWorkspaceEmailDomainHint) {
      if (vanityWorkspaceEmailLabel) {
        return `Use your ${vanityWorkspaceEmailLabel} email to access this workspace. We will send a one-time verification code.`;
      }
      return `Use your @${vanityWorkspaceEmailDomainHint} email to access this workspace. We will send a one-time verification code.`;
    }
    return 'Use your workplace email to access this workspace. We will send a one-time verification code.';
  }, [vanityWorkspaceEmailDomainHint, vanityWorkspaceEmailLabel]);

  const loginDialogBrandLogo = useMemo(
    () => (isWorkspaceVanityHost() ? vanityWorkspaceLogoUrl : '/logo-icon-white.png'),
    [vanityWorkspaceLogoUrl]
  );
  const loginDialogCompanyName = useMemo(() => {
    if (isWorkspaceVanityHost()) {
      return (
        vanityWorkspaceDisplayName ?? vanityWorkspaceBootstrap?.companyName ?? 'Aglit Workspace'
      );
    }
    return t('webApp.brandName');
  }, [t, vanityWorkspaceBootstrap?.companyName, vanityWorkspaceDisplayName]);

  const vanityWorkspaceEmailPlaceholder = useMemo(() => {
    if (vanityWorkspaceEmailDomainHint) {
      return `name@${vanityWorkspaceEmailDomainHint}`;
    }
    return 'allen@aglit.ai';
  }, [vanityWorkspaceEmailDomainHint]);
  useEffect(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    setIsMobileApp(ua.includes('aglit-mobile'));
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (
      authLoading ||
      user ||
      typeof window === 'undefined' ||
      window.location.hostname !== 'console.aglit.ai' ||
      window.location.pathname !== '/'
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const hasExplicitLoginRequest = params.get('login') === '1';
    const hasPostLoginRedirect = Boolean(
      normalizeConfiguredPostLoginRedirect(params.get('redirectTo'))
    );
    if (
      hasExplicitLoginRequest ||
      hasPostLoginRedirect ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    window.location.replace('https://aglit.ai/');
  }, [authLoading, user]);

  useEffect(() => {
    if (!isDemoModalOpen || typeof document === 'undefined') {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isDemoModalOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const { redirectTo, nextSearch } = extractPostLoginRedirectFromSearch(
      window.location.search,
      ALLOWED_LOCAL_POST_LOGIN_HOSTNAMES
    );
    if (redirectTo) {
      writeStoredPostLoginRedirect(redirectTo);
      setPendingPostLoginRedirect(redirectTo);
    } else {
      setPendingPostLoginRedirect(readStoredPostLoginRedirect());
    }

    if (window.location.search !== nextSearch) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${nextSearch}${window.location.hash || ''}`
      );
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user) {
      return;
    }
    setIsLoginDialogOpen(false);
    setIsDemoModalOpen(false);
    setLoginAuthError(null);
    setLoginAuthProvider(null);

    if (typeof window !== 'undefined') {
      const nextSearch = clearAuthenticatedLoginIntent(window.location.search);
      if (nextSearch !== window.location.search) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${nextSearch}${window.location.hash || ''}`
        );
      }
    }
  }, [authLoading, user]);

  const getCurrentSessionTransferPayload = useCallback((): SessionTransferPayload | null => {
    if (typeof window === 'undefined') {
      return null;
    }

    const sessionId = readCurrentOriginCookie('aglit_session_id');
    if (!sessionId) {
      return null;
    }

    return {
      sessionId,
      csrfToken: readCurrentOriginCookie('aglit_csrf_token'),
      accessToken: null,
      refreshToken: null,
      accessTokenExpiresAt: null,
    };
  }, []);

  const resolveCurrentSessionTransferPayload = useCallback(
    async (
      sessionTransfer?: SessionTransferPayload | null,
      requireValidatedSession = false
    ): Promise<SessionTransferPayload | null> => {
      const explicitPayload = sessionTransfer?.sessionId ? sessionTransfer : null;
      if (explicitPayload) {
        return explicitPayload;
      }

      const cookiePayload = getCurrentSessionTransferPayload();
      if (!requireValidatedSession && cookiePayload?.sessionId) {
        return cookiePayload;
      }

      if (!user) {
        return null;
      }

      try {
        const payload = (await webPublicApiClient.invoke(
          '/users/me/session-transfer',
          {}
        )) as SessionTransferPayload | null;
        if (payload?.sessionId) {
          ensureHostSessionCookies(payload);
          return {
            sessionId: payload.sessionId,
            csrfToken: payload.csrfToken ?? null,
            accessToken: payload.accessToken ?? null,
            refreshToken: payload.refreshToken ?? null,
            accessTokenExpiresAt: payload.accessTokenExpiresAt ?? null,
          };
        }
      } catch (error) {
        console.warn('Failed to resolve current session transfer payload:', error);
        if (requireValidatedSession) throw error;
      }

      return null;
    },
    [getCurrentSessionTransferPayload, user]
  );

  const completePendingPostLoginRedirect = useCallback(
    async (sessionTransfer?: SessionTransferPayload | null): Promise<boolean> => {
      if (typeof window === 'undefined' || isCompletingPostLoginRedirect) {
        return false;
      }
      if (sessionTransfer?.sessionId) postLoginRedirectFailedRef.current = false;

      const redirectTo =
        normalizeConfiguredPostLoginRedirect(pendingPostLoginRedirect) ??
        readStoredPostLoginRedirect();
      if (!redirectTo) {
        writeStoredPostLoginRedirect(null);
        setPendingPostLoginRedirect(null);
        return false;
      }

      // Hold this guard until the document leaves; the default workspace
      // redirect must not race the submitted session-sync return navigation.
      setIsCompletingPostLoginRedirect(true);
      try {
        const targetUrl = new URL(redirectTo);
        if (targetUrl.origin === 'https://sites.aglit.ai') {
          // Sites owns its login cookie and per-site challenge. Resume that
          // journey without posting a console session to its origin.
          writeStoredPostLoginRedirect(null);
          setPendingPostLoginRedirect(null);
          window.location.assign(targetUrl.href);
          return true;
        }
        const effectiveSessionTransfer =
          await resolveCurrentSessionTransferPayload(
            sessionTransfer, isManagementReturn(redirectTo)
          );

        if (isManagementReturn(redirectTo) && !effectiveSessionTransfer?.sessionId) {
          throw new Error('Management pages require a validated login session');
        }

        writeStoredPostLoginRedirect(null);
        setPendingPostLoginRedirect(null);

        if (effectiveSessionTransfer?.sessionId) {
          submitSessionSyncRedirectForm(
            targetUrl.origin,
            effectiveSessionTransfer,
            targetUrl.toString(),
            {
              deviceId: extractRemoteDeviceIdFromRedirect(targetUrl.toString()),
            }
          );
          return true;
        }

        window.location.assign(targetUrl.toString());
        return true;
      } catch (error) {
        setIsCompletingPostLoginRedirect(false);
        if (!isManagementReturn(redirectTo)) throw error;
        postLoginRedirectFailedRef.current = true;
        if (isPublicApiClientError(error) && error.status === 401) void signOut();
        setIsLoginDialogOpen(true);
        setIsLoginDialogEmailMode(false);
        setLoginAuthError('Sign in again to continue. Your saved session could not be verified.');
        return false;
      }
    },
    [isCompletingPostLoginRedirect, pendingPostLoginRedirect, resolveCurrentSessionTransferPayload, signOut]
  );

  useEffect(() => {
    if (authLoading || !user || isCompletingPostLoginRedirect || postLoginRedirectFailedRef.current) {
      return;
    }

    const redirectTo =
      normalizeConfiguredPostLoginRedirect(pendingPostLoginRedirect) ??
      readStoredPostLoginRedirect();
    if (!redirectTo) {
      return;
    }

    void completePendingPostLoginRedirect();
  }, [
    authLoading,
    completePendingPostLoginRedirect,
    isCompletingPostLoginRedirect,
    pendingPostLoginRedirect,
    user,
  ]);

  useEffect(() => {
    const shouldForceLoginDialog =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('login') === '1';
    if (
      authLoading ||
      user ||
      isCompletingPostLoginRedirect ||
      !shouldForceLoginDialog ||
      typeof window === 'undefined' ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    if (isWorkspaceVanityHost()) {
      setIsDemoModalOpen(true);
      setDemoModalMode('login');
      return;
    }

    setIsLoginDialogOpen(true);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, [authLoading, isCompletingPostLoginRedirect, user]);

  useEffect(() => {
    if (
      authLoading ||
      user ||
      typeof window === 'undefined' ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const provider = params.get('provider');
    if (
      params.get('login') !== '1' ||
      (provider !== 'google' && provider !== 'apple' && provider !== 'facebook' && provider !== 'x')
    ) {
      return;
    }
    if (autoStartProviderRef.current === provider) {
      return;
    }

    autoStartProviderRef.current = provider;
    setIsLoginDialogOpen(true);
    setLoginAuthError(null);
    setLoginAuthProvider(provider);

    window.setTimeout(() => {
      if (provider === 'google') {
        signIn();
        return;
      }
      if (provider === 'apple') {
        signInWithApple();
        return;
      }
      if (provider === 'facebook') {
        signInWithFacebook();
        return;
      }
      void signInWithX();
    }, 0);
  }, [authLoading, signIn, signInWithApple, signInWithFacebook, signInWithX, user]);

  // Handle OAuth callback (Google and Apple)
  useEffect(() => {
    if (oauthCallbackStartedRef.current) {
      return;
    }

    const callbackSearch = window.location.search;
    const callbackParams = new URLSearchParams(callbackSearch);
    const hasOAuthCallback =
      callbackParams.has('code') ||
      callbackParams.has('error') ||
      callbackParams.has('apple_id_token') ||
      callbackParams.has('apple_code') ||
      callbackParams.has('apple_error');
    if (!hasOAuthCallback) {
      return;
    }
    // React development StrictMode re-runs effects. OAuth authorization codes are single-use, so
    // claim this callback synchronously before the first async exchange can yield.
    oauthCallbackStartedRef.current = true;

    const handleOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);
      const openAppRedirect = (url: string) => {
        setOauthAppRedirectUrl(url);
        window.setTimeout(() => {
          window.location.replace(url);
        }, 50);
      };
      const buildNativeDeepLink = (
        provider: 'google' | 'facebook',
        nextParams: Record<string, string | null | undefined>
      ) => {
        const deepLinkParams = new URLSearchParams();
        Object.entries(nextParams).forEach(([key, value]) => {
          if (typeof value === 'string' && value.length > 0) {
            deepLinkParams.set(key, value);
          }
        });
        openAppRedirect(
          `${APP_PROTOCOL_PREFIX}oauth/${provider}/callback?${deepLinkParams.toString()}`
        );
      };

      const buildFacebookDesktopCallbackRedirect = (
        nextParams: Record<string, string | null | undefined>
      ) => {
        const callbackPort =
          typeof state === 'string'
            ? getFacebookDesktopCallbackPort(state)
            : new URL(getLocalDesktopRuntimeOrigin('localhost')).port;
        const callbackPath =
          typeof state === 'string'
            ? getFacebookDesktopCallbackPath(state)
            : '/oauth/facebook/callback';
        const deepLinkParams = new URLSearchParams();
        Object.entries(nextParams).forEach(([key, value]) => {
          if (typeof value === 'string' && value.length > 0) {
            deepLinkParams.set(key, value);
          }
        });
        openAppRedirect(
          `http://localhost:${callbackPort}${callbackPath}?${deepLinkParams.toString()}`
        );
      };

      // Check for Apple OAuth callback (Apple uses form_post, so tokens come via query params from our server redirect)
      const appleIdToken = params.get('apple_id_token');
      const appleCode = params.get('apple_code');
      const appleFirstName = params.get('apple_first_name');
      const appleLastName = params.get('apple_last_name');
      const appleError = params.get('apple_error');

      // Check for Google OAuth callback
      const code = params.get('code');
      const state = params.get('state');
      const oauthError = params.get('error');
      const isFacebookWebFlow =
        typeof state === 'string' && state.startsWith(FACEBOOK_WEB_STATE_PREFIX);
      const isGoogleNativeFlow = typeof state === 'string' && state.includes('::native::');
      const isFacebookNativeFlow =
        typeof state === 'string' && state.includes('::facebook-native::');
      const isFacebookDesktopFlow =
        typeof state === 'string' && state.includes(FACEBOOK_DESKTOP_STATE_MARKER);

      // Handle Apple error
      if (appleError) {
        console.error('Apple Sign In error:', appleError);
        navigate('/', { replace: true });
        return;
      }

      // Handle Apple OAuth callback
      if (appleIdToken) {
        try {
          // Verify state for Apple
          const appleState = params.get('state');
          const isNativeFlow = typeof appleState === 'string' && appleState.includes('::native::');
          const savedState = consumeOAuthState();

          // Apple state is prefixed with 'apple::'
          if (!isNativeFlow && savedState && savedState !== appleState) {
            console.error('Invalid Apple OAuth state');
            navigate('/', { replace: true });
            return;
          }

          // Call create-with-oauth with Apple provider
          const redirectUri = getAppleOAuthRedirectUri();
          const data: PublicApiCreateUserWithOAuthResponse = await webPublicApiClient.invoke(
            '/users/create-with-oauth',
            {
              provider: 'apple',
              identityToken: appleIdToken,
              authorizationCode: appleCode || undefined,
              redirectUri,
              firstName: appleFirstName || undefined,
              lastName: appleLastName || undefined,
            }
          );
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isLocalWebAppHost(window.location.hostname);
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };
            try {
              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost
                  ? USER_SESSION_SYNC_PATH
                  : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }

            if (await completePendingPostLoginRedirect(syncPayload)) {
              return;
            }
          }
          navigate('/', { replace: true });
          await checkAuth();
        } catch (error) {
          console.error('Apple OAuth callback error:', error);
          navigate('/', { replace: true });
        }
        return;
      }

      // Handle Google OAuth callback
      if (oauthError && isFacebookNativeFlow) {
        buildNativeDeepLink('facebook', {
          error: oauthError,
          state,
        });
        return;
      }

      if (oauthError && isFacebookWebFlow) {
        console.error('Facebook OAuth callback error:', oauthError);
        navigate('/', { replace: true });
        return;
      }

      if (oauthError && isFacebookDesktopFlow) {
        buildFacebookDesktopCallbackRedirect({
          error: oauthError,
          state,
        });
        return;
      }

      if (oauthError && isGoogleNativeFlow) {
        buildNativeDeepLink('google', {
          error: oauthError,
          state,
        });
        return;
      }

      if (oauthError) {
        if (state) consumeOAuthState(state);
        setLoginAuthProvider(null);
        setIsLoginDialogEmailMode(false);
        setIsLoginDialogOpen(true);
        setLoginAuthError('Google sign-in was cancelled or could not finish. Please try again.');
        navigate('/', { replace: true });
        return;
      }

      if (params.has('denied')) {
        console.error('X OAuth authorization was denied');
        navigate('/', { replace: true });
        return;
      }

      if (params.has('oauth_token') && params.has('oauth_verifier')) {
        try {
          const oauthToken = params.get('oauth_token')?.trim();
          const oauthVerifier = params.get('oauth_verifier')?.trim();
          if (!oauthToken || !oauthVerifier) {
            console.error('Missing X OAuth callback params');
            return;
          }

          const oauthTokenSecret = consumeXRequestTokenSecret(oauthToken);
          if (!oauthTokenSecret) {
            console.error('Missing X OAuth request token secret');
            return;
          }

          const data: PublicApiCreateUserWithOAuthResponse = await webPublicApiClient.invoke(
            '/users/create-with-oauth',
            {
              provider: 'x',
              oauthToken,
              oauthVerifier,
              oauthTokenSecret,
            }
          );
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isLocalWebAppHost(window.location.hostname);
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };
            try {
              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost
                  ? USER_SESSION_SYNC_PATH
                  : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }

            if (await completePendingPostLoginRedirect(syncPayload)) {
              return;
            }
          }
          navigate('/', { replace: true });
          await checkAuth();
        } catch (error) {
          console.error('X OAuth callback error:', error);
        }
        return;
      }

      if (code && !state) {
        setLoginAuthProvider(null);
        setIsLoginDialogOpen(true);
        setLoginAuthError('This sign-in attempt expired. Please try again.');
        navigate('/', { replace: true });
        return;
      }

      if (code && state) {
        try {
          // Verify state
          const isManagedExternallyFlow =
            isGoogleNativeFlow || isFacebookNativeFlow || isFacebookDesktopFlow;
          const savedState = isManagedExternallyFlow ? null : consumeOAuthState(state);
          if (!isManagedExternallyFlow && (!savedState || savedState !== state)) {
            console.error('Invalid OAuth state');
            setLoginAuthProvider(null);
            setIsLoginDialogOpen(true);
            setLoginAuthError('This sign-in attempt expired. Please try again.');
            navigate('/', { replace: true });
            return;
          }

          if (isFacebookNativeFlow) {
            buildNativeDeepLink('facebook', {
              code,
              state,
            });
            return;
          }

          if (isFacebookDesktopFlow) {
            buildFacebookDesktopCallbackRedirect({
              code,
              state,
            });
            return;
          }

          if (isGoogleNativeFlow) {
            buildNativeDeepLink('google', {
              code,
              state,
            });
            return;
          }

          const redirectUri = getOAuthRedirectUri();
          const data: PublicApiCreateUserWithOAuthResponse = isFacebookWebFlow
            ? await webPublicApiClient.invoke('/users/create-with-oauth', {
                provider: 'facebook',
                authorizationCode: code,
                redirectUri,
              })
            : await webPublicApiClient.invoke('/users/create-with-oauth', {
                provider: 'google',
                authorizationCode: code,
                redirectUri,
                oauthClientId: GOOGLE_CLIENT_ID,
              });
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isLocalWebAppHost(window.location.hostname);
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };
            try {
              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost
                  ? USER_SESSION_SYNC_PATH
                  : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }

            if (await completePendingPostLoginRedirect(syncPayload)) {
              return;
            }
          }
          navigate('/', { replace: true });

          // Trigger auth check
          await checkAuth();
        } catch (error) {
          console.error('OAuth callback error:', error);
          setLoginAuthProvider(null);
          setIsLoginDialogOpen(true);
          setLoginAuthError('Google sign-in could not finish. Please try again.');
          navigate('/', { replace: true });
        }
      }
    };

    void handleOAuthCallback().finally(() => {
      // Keep a single-use callback claimed while its URL is still present.
      // A dependency rerender must not exchange the same authorization code again.
      if (window.location.search !== callbackSearch) {
        oauthCallbackStartedRef.current = false;
      }
    });
  }, [checkAuth, completePendingPostLoginRedirect, navigate]);

  const closeLoginDialog = useCallback(() => {
    setIsLoginDialogOpen(false);
    setIsLoginDialogEmailMode(false);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, []);

  const openMarketingLoginDialog = useCallback(() => {
    trackEvent('login_click', {
      surface: loginDialogSurface,
    });
    setIsLoginDialogOpen(true);
    setIsLoginDialogEmailMode(false);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, [loginDialogSurface]);

  const navigateToWorkspace = useCallback(
    async (sessionTransfer?: SessionTransferPayload | null): Promise<void> => {
      if (typeof window === 'undefined') {
        return;
      }

      const vanityWorkspaceId = vanityWorkspaceBootstrap?.workspaceId?.trim() || '';
      const vanityCompanyId = vanityWorkspaceBootstrap?.companyId?.trim().toLowerCase() || '';
      const inferredCompanyId = inferCompanyIdFromEmail(user?.email);
      const requestedCompanyId = vanityCompanyId || inferredCompanyId || null;
      let devicesPayload: PublicApiDeviceListResponse | null = null;
      try {
        devicesPayload = await resolveWithin(
          webPublicApiClient.invoke(
            '/users/me/devices',
            {}
          ) as Promise<PublicApiDeviceListResponse>,
          5_000,
          null as PublicApiDeviceListResponse | null
        );
      } catch (error) {
        console.warn('Failed to load remote devices after login; opening chat home.', error);
      }
      const appRootRedirectTarget = vanityWorkspaceId
        ? null
        : selectFirstBackendOrderedDeviceWorkspace(devicesPayload?.devices);
      const pinnedDeviceId = appRootRedirectTarget ? null : getPinnedRemoteDeviceId();
      const remoteDeviceCandidates = appRootRedirectTarget
        ? [
            ...((devicesPayload?.devices ?? []).filter(device => {
              const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
              return deviceId === appRootRedirectTarget.deviceId;
            }) as RemoteDesktopDevice[]),
            ...selectRemoteDeviceCandidates(devicesPayload?.devices).filter(device => {
              const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
              return deviceId !== appRootRedirectTarget.deviceId;
            }),
          ]
        : selectRemoteDeviceCandidates(devicesPayload?.devices);
      const orderedRemoteDeviceCandidates =
        pinnedDeviceId && remoteDeviceCandidates.some(device => device.deviceId === pinnedDeviceId)
          ? [
              ...remoteDeviceCandidates.filter(device => device.deviceId === pinnedDeviceId),
              ...remoteDeviceCandidates.filter(device => device.deviceId !== pinnedDeviceId),
            ]
          : remoteDeviceCandidates;
      let demoDeviceId = '';
      let fallbackRemoteReferences: EffectiveAglitsPayload['effectiveReferences'] = [];
      for (const candidate of orderedRemoteDeviceCandidates) {
        const candidateDeviceId =
          typeof candidate?.deviceId === 'string' ? candidate.deviceId.trim() : '';
        if (!candidateDeviceId) {
          continue;
        }
        const managedWorkspaceReferences = buildManagedWorkspaceReferences(candidate, {
          companyId: requestedCompanyId,
          workspaceId:
            vanityWorkspaceId ||
            (appRootRedirectTarget && appRootRedirectTarget.deviceId === candidateDeviceId
              ? appRootRedirectTarget.workspaceId
              : null),
        });
        const preferredWorkspaceId =
          vanityWorkspaceId ||
          (appRootRedirectTarget && appRootRedirectTarget.deviceId === candidateDeviceId
            ? appRootRedirectTarget.workspaceId
            : null);
        const managedWorkspaceIsSufficient = Boolean(
          selectPreferredWorkspaceReference(managedWorkspaceReferences, {
            preferredWorkspaceId,
          })
        );
        const candidateReferences = managedWorkspaceIsSufficient
          ? []
          : await resolveWithin(
              loadRemoteWorkspaceReferences(candidateDeviceId, {
                companyId: requestedCompanyId,
                workspaceId: preferredWorkspaceId,
              }).catch(error => {
                console.warn(
                  'Remote workspace lookup failed; using public device metadata.',
                  error
                );
                return [];
              }),
              3_000,
              []
            );
        const resolvedCandidateReferences = mergeRemoteWorkspaceReferences(
          candidateReferences,
          managedWorkspaceReferences
        );
        if (!demoDeviceId) {
          demoDeviceId = candidateDeviceId;
          fallbackRemoteReferences = resolvedCandidateReferences;
        }
        if (
          selectPreferredWorkspaceReference(resolvedCandidateReferences, {
            preferredWorkspaceId:
              vanityWorkspaceId ||
              (appRootRedirectTarget && appRootRedirectTarget.deviceId === candidateDeviceId
                ? appRootRedirectTarget.workspaceId
                : null),
          })
        ) {
          demoDeviceId = candidateDeviceId;
          fallbackRemoteReferences = resolvedCandidateReferences;
          break;
        }
      }
      if (!demoDeviceId) {
        demoDeviceId = pinnedDeviceId?.trim() || '';
      }
      if (demoDeviceId) {
        setPinnedRemoteDeviceId(demoDeviceId);
      }
      const effectivePayload: EffectiveAglitsPayload = {
        deviceId: demoDeviceId || undefined,
      };
      const preferredWorkspace = selectPreferredWorkspaceReference(
        effectivePayload.effectiveReferences?.length
          ? effectivePayload.effectiveReferences
          : fallbackRemoteReferences,
        {
          preferredWorkspaceId: vanityWorkspaceId || appRootRedirectTarget?.workspaceId || null,
        }
      );
      const workspaceRoutingTarget =
        preferredWorkspace?.metadata &&
        typeof preferredWorkspace.metadata === 'object' &&
        preferredWorkspace.metadata !== null &&
        typeof preferredWorkspace.metadata.routingTarget === 'object' &&
        preferredWorkspace.metadata.routingTarget !== null
          ? (preferredWorkspace.metadata.routingTarget as WorkspaceRoutingTargetPayload)
          : null;
      const fallbackDeviceId =
        typeof workspaceRoutingTarget?.deviceId === 'string'
          ? workspaceRoutingTarget.deviceId.trim()
          : '';
      const workspaceId = typeof preferredWorkspace?.id === 'string' ? preferredWorkspace.id : '';
      const normalizedWorkspaceId = workspaceId.trim();
      const resolvedDeviceId = demoDeviceId || fallbackDeviceId;
      const targetBaseOrigin = demoDeviceId
        ? getRemoteAccessAppOrigin()
        : resolvedDeviceId
          ? getRemoteAccessAppOrigin()
          : APP_CHAT_BASE_URL || window.location.origin;
      const targetPath = buildAuthenticatedAppRootPath({
        deviceId: resolvedDeviceId,
        workspaceId: normalizedWorkspaceId,
      });
      const targetUrl = new URL(targetPath, targetBaseOrigin);
      const isBareChatsRoute = /\/chats\/?$/.test(targetUrl.pathname);
      if (targetPath !== '/' && !isBareChatsRoute) {
        targetUrl.searchParams.set(REMOTE_LAUNCHED_QUERY_PARAM, '1');
      }
      if (
        targetPath === '/' &&
        window.location.pathname === '/' &&
        window.location.origin === targetUrl.origin
      ) {
        return;
      }

      const effectiveSessionTransfer = await resolveCurrentSessionTransferPayload(sessionTransfer);
      if (effectiveSessionTransfer?.sessionId) {
        if (isLocalWebHost(window.location.hostname)) {
          submitSessionSyncRedirectForm(
            targetUrl.origin,
            effectiveSessionTransfer,
            targetUrl.toString(),
            {
              deviceId: demoDeviceId,
            }
          );
          return;
        }
        try {
          await syncSessionToRemoteOrigin(targetUrl.origin, effectiveSessionTransfer, {
            deviceId: demoDeviceId,
          });
        } catch (syncError) {
          console.warn('Failed to sync session to remote workspace origin:', syncError);
        }
      }

      window.location.assign(targetUrl.toString());
    },
    [resolveCurrentSessionTransferPayload, user?.email, vanityWorkspaceBootstrap]
  );

  useEffect(() => {
    if (
      authLoading ||
      !user ||
      isCompletingPostLoginRedirect ||
      rootAutoRedirectStartedRef.current ||
      typeof window === 'undefined' ||
      !isAuthenticatedWebAppHost(window.location.hostname)
    ) {
      return;
    }

    const hasPendingRedirect = Boolean(
      normalizeConfiguredPostLoginRedirect(pendingPostLoginRedirect) ??
      readStoredPostLoginRedirect()
    );
    if (
      !shouldAutoNavigateAuthenticatedAppRoot({
        pathname: window.location.pathname || '/',
        search: window.location.search || '',
        hasPendingPostLoginRedirect: hasPendingRedirect,
      })
    ) {
      return;
    }

    rootAutoRedirectStartedRef.current = true;
    void navigateToWorkspace().catch(error => {
      rootAutoRedirectStartedRef.current = false;
      console.error('Failed to auto-open remote workspace from app root:', error);
    });
  }, [
    authLoading,
    isCompletingPostLoginRedirect,
    navigateToWorkspace,
    pendingPostLoginRedirect,
    user,
  ]);

  const startLoginSignIn = useCallback(
    async (provider: 'google' | 'apple' | 'facebook' | 'x', loginHint?: string) => {
      setLoginAuthError(null);
      setLoginAuthProvider(provider);

      trackEvent('login_click', {
        provider,
        surface: isMobileApp ? 'marketing_hero' : 'marketing_nav',
      });

      try {
        if (pendingPostLoginRedirect) {
          writeStoredPostLoginRedirect(pendingPostLoginRedirect);
        }
        if (provider === 'google') {
          setIsDemoModalOpen(false);
          setIsLoginDialogOpen(true);
          setIsLoginDialogEmailMode(false);
          signIn(loginHint);
          return;
        }
        if (provider === 'apple') {
          signInWithApple();
          return;
        }
        if (provider === 'facebook') {
          signInWithFacebook();
          return;
        }
        await signInWithX();
      } catch (error) {
        console.error('Login sign-in failed:', error);
        setLoginAuthError('Failed to start sign-in. Please try again.');
        setLoginAuthProvider(null);
      }
    },
    [
      isMobileApp,
      pendingPostLoginRedirect,
      signIn,
      signInWithApple,
      signInWithFacebook,
      signInWithX,
    ]
  );

  const openLoginEmailDialog = useCallback(() => {
    trackEvent('login_click', {
      provider: 'email',
      surface: loginDialogSurface,
    });
    setIsLoginDialogEmailMode(true);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, [loginDialogSurface]);

  const closeDemoModal = useCallback(() => {
    if (isDemoRequestSubmitting) {
      return;
    }
    setIsDemoModalOpen(false);
    setDemoModalMode('login');
    setDemoEmail('');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setDemoBudgetInput('');
    setDemoWorkflowDescriptionInput('');
    setDemoWorkflowFrequencyInput('');
  }, [isDemoRequestSubmitting]);

  const handleConsoleClick = useCallback(async () => {
    const authenticated = Boolean(user || isAuthenticated);
    trackEvent('remote_access_click', {
      surface: 'marketing_nav',
      authenticated,
    });
    if (!authenticated) {
      openMarketingLoginDialog();
      return;
    }

    try {
      const eligibility = await webPublicApiClient.invoke('/users/me/demo-eligibility', {});
      if ('eligible' in eligibility && eligibility.eligible === false) {
        setDemoEmail(user?.email ?? '');
        setDemoModalMode('ineligible');
        setDemoRequestError(null);
        setDemoRequestSuccess(null);
        setIsDemoModalOpen(true);
        return;
      }
    } catch (error) {
      console.error('Console eligibility check failed:', error);
      // A failed authenticated request is not evidence that the user's company is
      // ineligible. Most commonly this means the public session cookie expired or
      // was not restored. Keep auth failures distinct from the explicit
      // `eligible: false` response so approved users are never shown a false
      // whitelist rejection.
      setIsDemoModalOpen(false);
      setIsLoginDialogOpen(true);
      setIsLoginDialogEmailMode(false);
      setLoginAuthProvider(null);
      if (isPublicApiClientError(error) && error.status === 401) {
        // The public session is authoritative. Clear any restored/stale client auth
        // immediately so the marketing shell cannot continue presenting Console
        // access after the cookie has expired or disappeared.
        void signOut();
      }
      setLoginAuthError(
        isPublicApiClientError(error) && error.status === 401
          ? 'Your session expired. Sign in again to open the Console.'
          : 'We could not verify Console access. Please retry or sign in again.'
      );
      return;
    }

    window.location.assign(getAppEntryUrl());
  }, [isAuthenticated, openMarketingLoginDialog, signOut, user]);

  const openRequestDemoFlow = useCallback(() => {
    trackEvent('request_demo_click', {
      surface: 'marketing_try_demo_ineligible',
    });
    setDemoModalMode('request');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
  }, []);

  const handleDemoRequestSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const normalizedEmail = demoEmail.trim().toLowerCase();
      const isHireEmployeeRequest = demoModalMode === 'hire';
      const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
      if (!isValidEmail) {
        setDemoRequestError('Please enter a valid email address.');
        setDemoRequestSuccess(null);
        return;
      }

      const normalizedBudget = demoBudgetInput.trim();
      const normalizedWorkflowDescription = demoWorkflowDescriptionInput.trim();
      const normalizedWorkflowFrequency = demoWorkflowFrequencyInput.trim();
      const parsedBudget =
        normalizedBudget.length > 0 ? Number.parseInt(normalizedBudget, 10) : Number.NaN;

      if (isHireEmployeeRequest) {
        if (!Number.isInteger(parsedBudget) || parsedBudget <= 0) {
          setDemoRequestError('Please enter how much you are willing to pay per year.');
          setDemoRequestSuccess(null);
          return;
        }
      }
      if (isHireEmployeeRequest) {
        if (!normalizedWorkflowDescription) {
          setDemoRequestError('Please describe the workflows you want handled.');
          setDemoRequestSuccess(null);
          return;
        }
        if (!normalizedWorkflowFrequency) {
          setDemoRequestError('Please describe how often these workflows happen.');
          setDemoRequestSuccess(null);
          return;
        }
      }

      setIsDemoRequestSubmitting(true);
      setDemoRequestError(null);
      setDemoRequestSuccess(null);

      try {
        await webPublicApiClient.invoke('/demo-requests', {
          email: normalizedEmail,
          requestType: isHireEmployeeRequest ? 'hire_employee' : 'whitelist',
          ...(Number.isInteger(parsedBudget) && parsedBudget > 0
            ? { maxAnnualCommitUsd: parsedBudget }
            : {}),
          ...(isHireEmployeeRequest
            ? {
                workflowDescription: normalizedWorkflowDescription,
                workflowFrequency: normalizedWorkflowFrequency,
              }
            : {}),
        });

        trackEvent('request_demo_submit', {
          surface: 'marketing_nav',
          status: 'success',
        });
        setDemoRequestSuccess(
          isHireEmployeeRequest
            ? 'Thanks - we received your hire request and will reach out soon.'
            : 'Thanks - we received your whitelist request and will reach out soon.'
        );
      } catch (error) {
        console.error('Demo request failed:', error);
        trackEvent('request_demo_submit', {
          surface: 'marketing_nav',
          status: 'error',
        });
        setDemoRequestError('Failed to submit your request. Please try again.');
      } finally {
        setIsDemoRequestSubmitting(false);
      }
    },
    [
      demoBudgetInput,
      demoEmail,
      demoModalMode,
      demoWorkflowDescriptionInput,
      demoWorkflowFrequencyInput,
    ]
  );

  const syncPublicApiSession = useCallback(async (payload: SessionTransferPayload) => {
    if (typeof window === 'undefined') {
      return;
    }

    const isAppHost = isLocalWebAppHost(window.location.hostname);
    try {
      if (isAppHost) {
        ensureHostSessionCookies(payload);
      }

      await fetch(
        isAppHost ? USER_SESSION_SYNC_PATH : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        }
      );
    } catch (syncError) {
      console.warn('Failed to sync session cookie:', syncError);
    }
  }, []);

  const validateVanityWorkspaceEmail = useCallback(
    (rawEmail: string): string | null => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!vanityWorkspaceEmailDomainHint) {
        return null;
      }
      const requiredSuffix = `@${vanityWorkspaceEmailDomainHint}`;
      if (normalizedEmail.endsWith(requiredSuffix)) {
        return null;
      }
      return `Use your @${vanityWorkspaceEmailDomainHint} email to access this workspace.`;
    },
    [vanityWorkspaceEmailDomainHint]
  );

  const handleDemoEmailRequest = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
      if (!isValidEmail) {
        return { ok: false, message: 'Please enter a valid work email address.' };
      }
      if (isWorkspaceVanityHost()) {
        const vanityWorkspaceEmailError = validateVanityWorkspaceEmail(normalizedEmail);
        if (vanityWorkspaceEmailError) {
          return { ok: false, message: vanityWorkspaceEmailError };
        }
      }

      try {
        if (isWorkspaceVanityHost()) {
          await webPublicApiClient.invoke('/auth/email/request-code', { email: normalizedEmail });

          trackEvent('try_demo_login_click', {
            provider: 'email',
            surface: 'marketing_try_demo_modal',
            status: 'success',
          });
          return { ok: true };
        }

        const eligibility = await webPublicApiClient.invoke('/auth/email/demo-eligibility', {
          email: normalizedEmail,
        });

        if (eligibility.eligible !== true) {
          setDemoModalMode('ineligible');
          return { ok: false, ineligible: true };
        }

        await webPublicApiClient.invoke('/auth/email/request-code', { email: normalizedEmail });

        trackEvent('try_demo_login_click', {
          provider: 'email',
          surface: 'marketing_try_demo_modal',
        });
        return { ok: true };
      } catch (error) {
        console.error('Try demo email code request failed:', error);
        return {
          ok: false,
          message:
            isPublicApiClientError(error) && error.message.trim().length > 0
              ? error.message
              : error instanceof Error && error.message.trim().length > 0
                ? error.message
                : 'Failed to send a code. Please try again.',
        };
      }
    },
    [validateVanityWorkspaceEmail]
  );

  const handleLoginEmailRequest = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const result = await handleDemoEmailRequest(rawEmail);
      if (result.ok || !result.ineligible) {
        return result;
      }
      return {
        ok: false,
        message:
          'This company is not currently approved for direct sign in. Please request access first.',
      };
    },
    [handleDemoEmailRequest]
  );

  const handleDemoEmailVerify = useCallback(
    async (rawEmail: string, rawCode: string): Promise<EmailLoginDialogVerifyCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      const normalizedCode = rawCode.trim();
      if (!normalizedCode) {
        return { ok: false, message: 'Enter the verification code we sent to your email.' };
      }
      if (isWorkspaceVanityHost()) {
        const vanityWorkspaceEmailError = validateVanityWorkspaceEmail(normalizedEmail);
        if (vanityWorkspaceEmailError) {
          return { ok: false, message: vanityWorkspaceEmailError };
        }
      }

      try {
        const data = await webPublicApiClient.invoke('/auth/email/verify-code', {
          email: normalizedEmail,
          code: normalizedCode,
        });

        setPublicChatAuthSessionId(data.sessionId);

        writeCurrentOriginSessionCookies({
          sessionId: data.sessionId,
          csrfToken: data.csrfToken,
        });

        const sessionTransfer = {
          sessionId: data.sessionId,
          csrfToken: data.csrfToken,
        } satisfies SessionTransferPayload;

        await syncPublicApiSession(sessionTransfer);

        setIsDemoModalOpen(false);
        await checkAuth();
        if (await completePendingPostLoginRedirect(sessionTransfer)) {
          return { ok: true };
        }
        await navigateToWorkspace(sessionTransfer);
        return { ok: true };
      } catch (error) {
        console.error('Try demo email verification failed:', error);
        return {
          ok: false,
          message:
            isPublicApiClientError(error) && error.message.trim().length > 0
              ? error.message
              : error instanceof Error && error.message.trim().length > 0
                ? error.message
                : 'Invalid code or expired code. Please try again.',
        };
      }
    },
    [
      checkAuth,
      completePendingPostLoginRedirect,
      navigateToWorkspace,
      syncPublicApiSession,
      validateVanityWorkspaceEmail,
    ]
  );

  const handleLoginEmailVerify = useCallback(
    async (rawEmail: string, rawCode: string): Promise<EmailLoginDialogVerifyCodeResult> => {
      const result = await handleDemoEmailVerify(rawEmail, rawCode);
      if (result.ok) {
        closeLoginDialog();
      }
      return result;
    },
    [closeLoginDialog, handleDemoEmailVerify]
  );

  return (
    <div className="home-page home-redesign safe-area-container relative flex min-h-screen flex-col overflow-x-hidden bg-white text-black">
      <div className="home-ambient" aria-hidden="true">
        <div className="home-ambient-grid" />
        <div className="home-ambient-plane home-ambient-plane-left" />
        <div className="home-ambient-plane home-ambient-plane-right" />
      </div>

      <main className="home-main relative z-10 flex flex-1 flex-col items-center px-4 pb-24 pt-24 sm:px-6 sm:pt-28">
        {oauthAppRedirectUrl ? (
          <section className="mb-6 w-full max-w-2xl rounded-2xl border border-black/10 bg-white/85 p-4 text-center shadow-[0_24px_70px_rgba(0,0,0,0.12)] backdrop-blur">
            <p className="text-sm font-semibold text-black">Completing sign-in in the app.</p>
            <p className="mt-1 text-sm text-black/55">
              If nothing opened automatically, use the button below.
            </p>
            <a
              href={oauthAppRedirectUrl}
              className="mt-4 inline-flex items-center justify-center rounded-full border border-black bg-black px-4 py-2 text-sm font-semibold text-white transition hover:bg-neutral-800"
            >
              Open app
            </a>
          </section>
        ) : null}

        <section
          className="home-reference-hero w-full max-w-[1600px] lg:min-h-[calc(100vh-5rem)]"
          data-analytics-section="hero"
        >
          <div className="home-reference-copy animate-fade-in-up">
            <div className="home-reference-kicker">AGLIT / VIRTUAL WORKFORCE</div>
            <h1>
              Your 1 click
              <br />
              <span>virtual employee</span>
            </h1>
            <p>
              Give a virtual employee a real computer, clear boundaries, and an outcome. Watch the
              work happen live—then review the proof.
            </p>
            <div className="home-reference-cta">
              <CustomerDownloadButton state={customerDownload} className="home-reference-button home-reference-button-primary" />
              <button
                type="button"
                onClick={() => {
                  void handleConsoleClick();
                }}
                data-analytics-skip="true"
                className="home-reference-button"
              >
                Console
              </button>
            </div>
            {customerDownloadCaption(customerDownload) && (
              <div className="mt-3 text-xs text-black/55" role="status">
                {customerDownloadCaption(customerDownload)}
              </div>
            )}
            <nav className="home-operations-nav" aria-label="Explore Aglit">
              <a href="#pipelines">Code pipelines</a>
              <a href="#teams">Teams</a>
            </nav>
          </div>

          <div className="hero-scene-wrap aglit-entry-wrap w-full">
            <AppSceneChrome mode={PRODUCT_SCENES[0]!.mode} />
          </div>
        </section>

        <section
          id="product-showcase"
          className="home-capabilities w-full max-w-[1600px]"
          data-analytics-section="product_showcase"
        >
          <div className="home-section-index">
            SYSTEM CAPABILITIES <span>007</span>
          </div>
          <div className="home-capabilities-list">
            {PRODUCT_SCENES.map((scene, index) => (
              <article key={scene.id}>
                <span>0{index + 1}</span>
                <div>
                  <small>{scene.shortTitle}</small>
                  <h2>{scene.title}</h2>
                </div>
                <p>{scene.caption}</p>
                <CapabilityMachine visual={scene.visual} />
              </article>
            ))}
          </div>
        </section>

        <section
          className="home-manifesto w-full max-w-[1600px]"
          data-analytics-section="trust_features"
        >
          <div className="home-manifesto-heading">
            <span>NOT A CHATBOT</span>
            <h2>
              A machine.
              <br />A job.
              <br />
              Boundaries.
            </h2>
            <p>Autonomy without invisibility. Execution without ambiguity.</p>
          </div>
          <div className="home-manifesto-steps">
            {WORKFLOW_CARDS.map(card => (
              <article key={card.title}>
                <span>{card.stat}</span>
                <h3>{card.title}</h3>
                <p>{card.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section
          className="home-proof-register w-full max-w-[1600px]"
          data-analytics-section="security_resources"
        >
          <div className="home-proof-clock">
            <small>ACTIVE SESSION</small>
            <strong>00:42</strong>
            <span>LIVE / REVIEWABLE / YOURS</span>
          </div>
          <div className="home-proof-copy">
            <div className="home-section-index">
              CONTROL SURFACE <span>004</span>
            </div>
            <h2>The work stays visible.</h2>
            <p>Aglit keeps the machine, decisions, and evidence in one inspectable surface.</p>
            <dl>
              <div>
                <dt>APPROVALS</dt>
                <dd>Explicit gates for sensitive actions</dd>
              </div>
              <div>
                <dt>PROOF</dt>
                <dd>Screenshots, live sessions, and artifacts</dd>
              </div>
              <div>
                <dt>SCOPE</dt>
                <dd>Device and workspace routing stays explicit</dd>
              </div>
              <div>
                <dt>AUDIT</dt>
                <dd>Structured outputs from the underlying tools</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="home-workforce w-full max-w-[1600px]">
          <div className="home-section-index">
            WORKFORCE ORCHESTRATION <span>005</span>
          </div>
          <div className="home-workforce-layout">
            <div className="home-workforce-copy">
              <small>ONE CONTROL PLANE</small>
              <h2>
                One workforce.
                <br />
                Many machines.
              </h2>
              <p>
                Assign specialized virtual employees to research, operations, support, and recurring
                work—each with its own machine, permissions, tasks, and audit trail.
              </p>
            </div>
            <div className="home-workforce-stack" aria-hidden="true">
              {[
                ['RESEARCH', 'Market intelligence', 'Browsing 18 sources'],
                ['OPERATIONS', 'Revenue operations', 'Updating pipeline'],
                ['SUPPORT', 'Customer response', '3 replies ready'],
              ].map(([role, title, status], index) => (
                <article key={role} style={{ '--worker-index': index } as CSSProperties}>
                  <header>
                    <span>{role}</span>
                    <i /> ONLINE
                  </header>
                  <div>
                    <small>VIRTUAL EMPLOYEE</small>
                    <strong>{title}</strong>
                    <p>{status}</p>
                  </div>
                  <footer>
                    <span>COMPUTER</span>
                    <span>TASKS</span>
                    <span>PROOF</span>
                  </footer>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="home-platforms w-full max-w-[1600px]">
          <div className="home-platforms-copy">
            <div className="home-section-index">
              MINI COMPUTER SUPPORT <span>006</span>
            </div>
            <small>AN AI COMPUTER OF ITS OWN</small>
            <h2>A mini computer for Mac and Windows.</h2>
            <p>
              Set up a separate mini computer on an Apple Silicon Mac or a Windows 11 Pro PC
              with an Intel or AMD processor.
              Your AI can use its browser, files, and apps while you keep working on your own computer.
            </p>
          </div>
          <div className="home-platforms-deck" aria-label="Supported computers">
            {[
              ['01', 'Apple Silicon Mac', 'MAC APPS + BROWSER', '⌘'],
              ['02', 'Windows 11 Pro', 'WINDOWS APPS + BROWSER', '⊞'],
            ].map(([index, name, detail, mark], platformIndex) => (
              <article key={name} style={{ '--platform-index': platformIndex } as CSSProperties}>
                <header>
                  <span>{index}</span>
                  <i /> SUPPORTED
                </header>
                <div className="home-platforms-mark">{mark}</div>
                <div>
                  <strong>{name}</strong>
                  <small>{detail}</small>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="home-system-map w-full max-w-[1600px]">
          <div className="home-system-map-copy">
            <div className="home-section-index">
              EXECUTION ENVIRONMENT <span>007</span>
            </div>
            <h2>Connected to where work lives.</h2>
            <p>
              One employee can move between apps, data, communication, and tracked work without
              hiding the path it took.
            </p>
          </div>
          <div className="home-system-map-visual" aria-hidden="true">
            <div className="home-system-core">
              AGLIT AI
              <br />
              <small>WORKFORCE OS</small>
            </div>
            {['Browser', 'Terminal', 'Mac Apps', 'Gmail', 'Drive', 'Jira / Linear'].map(
              (label, index) => (
                <div key={label} className={`home-system-node home-system-node-${index + 1}`}>
                  <span>0{index + 1}</span>
                  {label}
                </div>
              )
            )}
          </div>
        </section>
        <HomeOperationsSections />
      </main>

      {isLoginDialogOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md overflow-hidden rounded-[28px] border border-black/10 bg-white shadow-[0_28px_84px_-38px_rgba(0,0,0,0.52)]">
            {isLoginDialogEmailMode ? (
              <CompanyEmailLoginDialog
                isOpen
                title="Login with Company Email"
                emailPromptText={
                  isWorkspaceVanityHost()
                    ? vanityWorkspaceEmailPromptText
                    : 'Use your company email to access the app. We will send a one-time code.'
                }
                emailPlaceholder={
                  isWorkspaceVanityHost() ? vanityWorkspaceEmailPlaceholder : 'allen@aglit.ai'
                }
                companyLogoSrc={loginDialogBrandLogo}
                companyName={loginDialogCompanyName}
                onRequestCode={handleLoginEmailRequest}
                onGoogleSignIn={loginHint => startLoginSignIn('google', loginHint)}
                onVerifyCode={handleLoginEmailVerify}
                onClose={closeLoginDialog}
                onDialogShown={() => {
                  trackEvent('login_modal_shown', {
                    surface: 'marketing_login_email_modal',
                  });
                }}
                showCloseButton
                showHeader
                className="w-full rounded-none border-0 bg-transparent shadow-none"
                contentClassName="px-5 py-4"
                headerClassName="px-5 py-4"
              />
            ) : (
              <>
                <div className="border-b border-black/10 bg-white px-5 py-4 text-black">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-semibold text-black">Login</h2>
                      <p className="mt-1 text-sm text-black/65">
                        Continue with your preferred sign-in method.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closeLoginDialog}
                      className="rounded-md border border-black/15 px-2 py-1 text-xs font-medium text-black/70 transition-colors hover:border-black/30 hover:text-black"
                    >
                      Close
                    </button>
                  </div>
                </div>
                <div className="space-y-3 bg-white px-5 py-4 text-black">
                  <button
                    type="button"
                    onClick={openLoginEmailDialog}
                    className="flex w-full items-center justify-center gap-2 rounded-full border border-black bg-black px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-neutral-800"
                  >
                    <span>Login with Company Email</span>
                  </button>
                  <div className="pt-1 text-center text-xs uppercase tracking-[0.18em] text-black/45">
                    Or continue with
                  </div>
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => {
                        void startLoginSignIn('google');
                      }}
                      disabled={loginAuthProvider !== null}
                      className="flex w-full items-center justify-center gap-2 rounded-full border border-black/15 bg-white px-4 py-2.5 text-sm font-medium text-black transition hover:bg-neutral-50 disabled:opacity-60"
                    >
                      {loginAuthProvider === 'google' ? (
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-black border-t-transparent" />
                      ) : (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                          />
                        </svg>
                      )}
                      <span>Continue with Google</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void startLoginSignIn('apple');
                      }}
                      disabled={loginAuthProvider !== null}
                      className="flex w-full items-center justify-center gap-2 rounded-full border border-black bg-black px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-800 disabled:opacity-60"
                    >
                      {loginAuthProvider === 'apple' ? (
                        <div className="h-4 w-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                      ) : (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="white"
                            d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                          />
                        </svg>
                      )}
                      <span>Continue with Apple</span>
                    </button>
                  </div>
                  {loginAuthError && <p className="text-sm text-rose-300">{loginAuthError}</p>}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {isDemoModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-black/10 bg-white p-5 text-black shadow-[0_28px_84px_-38px_rgba(0,0,0,0.52)]">
            {demoModalMode !== 'login' ? (
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  {demoModalMode === 'ineligible' && (
                    <>
                      <h2 className="text-lg font-semibold text-black">
                        Your company is not whitelisted yet.
                      </h2>
                      <p className="mt-1 text-sm text-black/62">
                        Register your email and we will follow up about Console access.
                      </p>
                    </>
                  )}
                  {demoModalMode === 'request' && (
                    <>
                      <h2 className="text-lg font-semibold text-black">Request Console Access</h2>
                      <p className="mt-1 text-sm text-black/62">
                        Share your email and we will follow up to get your company approved.
                      </p>
                    </>
                  )}
                  {demoModalMode === 'hire' && (
                    <>
                      <h2 className="text-lg font-semibold text-black">Hire Employee</h2>
                      <p className="mt-1 text-sm text-black/62">
                        Share the workflows you want handled and what they are worth annually.
                      </p>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={closeDemoModal}
                  disabled={isDemoRequestSubmitting}
                  className="rounded-md border border-black/15 px-2 py-1 text-xs font-medium text-black/70 transition-colors hover:border-black/30 hover:text-black disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Close
                </button>
              </div>
            ) : null}

            {demoModalMode === 'login' && (
              <CompanyEmailLoginDialog
                isOpen
                title="Login"
                emailPromptText={
                  isWorkspaceVanityHost()
                    ? vanityWorkspaceEmailPromptText
                    : 'Use your company email to access the app.'
                }
                emailPlaceholder={
                  isWorkspaceVanityHost() ? vanityWorkspaceEmailPlaceholder : 'allen@aglit.ai'
                }
                companyLogoSrc={loginDialogBrandLogo}
                companyName={loginDialogCompanyName}
                onRequestCode={handleDemoEmailRequest}
                onGoogleSignIn={loginHint => startLoginSignIn('google', loginHint)}
                onVerifyCode={handleDemoEmailVerify}
                onSuccess={closeDemoModal}
                onClose={closeDemoModal}
                onDialogShown={() => {
                  trackEvent('try_demo_login_modal_shown', {
                    surface: 'marketing_try_demo_modal',
                  });
                }}
                showCloseButton
                showHeader
                className="w-full bg-transparent border-0 shadow-none"
                contentClassName=""
              />
            )}

            {demoModalMode === 'ineligible' && (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={openRequestDemoFlow}
                  className="inline-flex h-10 w-full items-center justify-center rounded-full border border-black bg-black px-4 text-sm font-semibold text-white transition hover:bg-neutral-800"
                >
                  Register email
                </button>
              </div>
            )}

            {(demoModalMode === 'request' || demoModalMode === 'hire') && (
              <form onSubmit={handleDemoRequestSubmit} className="space-y-3">
                <label
                  htmlFor="demo-request-email"
                  className="block text-xs font-medium text-black/62"
                >
                  Work email
                </label>
                <input
                  id="demo-request-email"
                  type="email"
                  autoComplete="email"
                  value={demoEmail}
                  onChange={event => setDemoEmail(event.target.value)}
                  disabled={isDemoRequestSubmitting}
                  className="w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-base text-black outline-none transition-colors focus:border-black sm:text-sm"
                  placeholder="allen@aglit.ai"
                  required
                />

                {demoModalMode === 'hire' && (
                  <>
                    <div>
                      <label
                        htmlFor="demo-request-budget"
                        className="block text-xs font-medium text-black/62"
                      >
                        How much are you willing to pay per year?
                      </label>
                      <input
                        id="demo-request-budget"
                        type="number"
                        min="1"
                        inputMode="numeric"
                        value={demoBudgetInput}
                        onChange={event => setDemoBudgetInput(event.target.value)}
                        disabled={isDemoRequestSubmitting}
                        className="mt-1 w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-base text-black outline-none transition-colors focus:border-black sm:text-sm"
                        placeholder="25000"
                        required
                      />
                    </div>
                  </>
                )}
                {demoModalMode === 'hire' && (
                  <>
                    <div>
                      <label
                        htmlFor="demo-request-workflows"
                        className="block text-xs font-medium text-black/62"
                      >
                        Describe the workflows
                      </label>
                      <textarea
                        id="demo-request-workflows"
                        value={demoWorkflowDescriptionInput}
                        onChange={event => setDemoWorkflowDescriptionInput(event.target.value)}
                        disabled={isDemoRequestSubmitting}
                        className="mt-1 min-h-24 w-full resize-y rounded-lg border border-black/15 bg-white px-3 py-2 text-base text-black outline-none transition-colors focus:border-black sm:text-sm"
                        placeholder="What should the virtual employee do?"
                        required
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="demo-request-frequency"
                        className="block text-xs font-medium text-black/62"
                      >
                        Workflow frequency
                      </label>
                      <input
                        id="demo-request-frequency"
                        type="text"
                        value={demoWorkflowFrequencyInput}
                        onChange={event => setDemoWorkflowFrequencyInput(event.target.value)}
                        disabled={isDemoRequestSubmitting}
                        className="mt-1 w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-base text-black outline-none transition-colors focus:border-black sm:text-sm"
                        placeholder="Daily, weekly, monthly, or as needed"
                        required
                      />
                    </div>
                  </>
                )}

                {demoRequestError && <p className="text-sm text-rose-300">{demoRequestError}</p>}
                {demoRequestSuccess && (
                  <p className="text-sm text-emerald-300">{demoRequestSuccess}</p>
                )}

                <button
                  type="submit"
                  disabled={isDemoRequestSubmitting}
                  className="inline-flex h-10 w-full items-center justify-center rounded-full border border-black bg-black px-4 text-sm font-semibold text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {isDemoRequestSubmitting ? 'Submitting...' : 'Submit request'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}

export function HomePage() {
  return <MarketingHomePage />;
}
