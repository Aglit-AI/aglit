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
import { CircleUserRound } from 'lucide-react';
import {
  REMOTE_ACCESS_SESSION_SYNC_PATH,
  buildRemoteBrowserRoutePath,
  getLocalAppPublicOrigin,
  getLocalDesktopRuntimeOrigin,
} from '@aglit-ai/types';

import generatedEnterpriseWorkspaces from '../../../public-api/src/worker/generated-enterprise-workspaces.json';
import { Footer } from '../components/Footer';
import { LogoBadge } from '../components/LogoBadge';
import { APP_CHAT_BASE_URL, isLocalWebAppHost, isLocalWebDevHost } from '../config';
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
import { useWebPushNotifications } from '../hooks/useWebPushNotifications';
import { useTypedTranslation } from '../i18n';
import { webPublicApiClient } from '../lib/publicApiClient';
import { trackEvent } from '../utils/analytics';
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
const REMOTE_LAUNCHED_QUERY_PARAM = 'remoteLaunched';
const isLocalWebHost = (hostname: string): boolean => isLocalWebDevHost(hostname);
const isAuthenticatedWebAppHost = (hostname: string): boolean =>
  hostname === 'app.aglit.ai' || isLocalWebAppHost(hostname);
const isWorkspaceVanityHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return hostname.endsWith('.aglit.ai') && hostname !== 'app.aglit.ai';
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

const GENERATED_ENTERPRISE_WORKSPACES =
  (generatedEnterpriseWorkspaces.workspaces as
    | GeneratedEnterpriseWorkspaceBootstrap[]
    | undefined) ?? [];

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

  try {
    return normalizePostLoginRedirect(
      window.sessionStorage.getItem(POST_LOGIN_REDIRECT_STORAGE_KEY)
    );
  } catch {
    return null;
  }
};

const writeStoredPostLoginRedirect = (value: string | null): void => {
  if (typeof window === 'undefined') {
    return;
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
    return APP_CHAT_BASE_URL || 'https://app.aglit.ai/';
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  if (isLocalWebDevHost(hostname)) {
    return `${window.location.protocol}//${window.location.hostname}:6173/`;
  }

  return APP_CHAT_BASE_URL || 'https://app.aglit.ai/';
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

type AppRootWorkspaceRedirectTarget = {
  deviceId: string;
  workspaceId: string;
};

const selectFirstBackendOrderedDeviceWorkspace = (
  devices: RemoteDesktopDevice[] | null | undefined
): AppRootWorkspaceRedirectTarget | null => {
  if (!Array.isArray(devices) || devices.length === 0) {
    return null;
  }

  for (const device of devices) {
    if (device.enabled === false) {
      continue;
    }

    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (!deviceId || !Array.isArray(device.managedWorkspaces)) {
      continue;
    }

    const workspace = device.managedWorkspaces.find(
      item => typeof item.workspaceId === 'string' && item.workspaceId.trim().length > 0
    );
    const workspaceId = workspace?.workspaceId?.trim() ?? '';
    if (workspaceId) {
      return { deviceId, workspaceId };
    }
  }

  return null;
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
  const normalizedWorkspaceId = options?.workspaceId?.trim() || '';
  if (normalizedWorkspaceId) {
    url.searchParams.set('workspaceId', normalizedWorkspaceId);
  }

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
    const value = decodeURIComponent(valueParts.join('=')).trim();
    return value.length > 0 ? value : null;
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
};

const PRODUCT_SCENES: ProductScene[] = [
  {
    id: 'new-chat',
    title: 'A virtual employee with a real computer',
    shortTitle: 'Computer work',
    caption: 'It opens apps, browses, runs terminal commands, and shows progress as it works.',
    mode: 'new-chat',
  },
  {
    id: 'tasks',
    title: 'Tasks that keep moving after the meeting',
    shortTitle: 'Tasking',
    caption: 'Schedule recurring work, update sprint boards, and keep follow-ups assigned.',
    mode: 'tasks',
  },
  {
    id: 'existing-chat',
    title: 'Proof before trust',
    shortTitle: 'Supervision',
    caption: 'Review screenshots, logs, files changed, approvals, and the final result.',
    mode: 'chat',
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
  const activeLabel =
    mode === 'tasks'
      ? 'LiveUpdates tasks={tasks}'
      : mode === 'chat'
        ? 'AgentSidebar'
        : 'TaskLayout';
  return (
    <div className="aglit-entry-art" aria-hidden="true">
      <div className="aglit-entry-glow" />
      <div className="aglit-entry-stage">
        <div className="aglit-entry-plane" />
        <div className="aglit-entry-desktop">
          <div className="aglit-entry-desktop-bar">
            <strong>Terminal</strong>
            <span>Shell</span>
            <span>Edit</span>
            <span>View</span>
            <span>Window</span>
            <span>Help</span>
          </div>
          <div className="aglit-entry-dock">
            {[
              '#5eb4ff',
              '#84d37f',
              '#ffd36b',
              '#ff8aa0',
              '#8179f2',
              '#50c7b8',
              '#111111',
              '#ff6d51',
              '#cfd6dd',
              '#a5e4dd',
              '#f2f4f5',
              '#5a6470',
            ].map((color, index) => (
              <i key={`${color}-${index}`} style={{ '--dock-color': color } as CSSProperties} />
            ))}
          </div>
        </div>

        <article className="aglit-entry-window aglit-entry-terminal">
          <div className="aglit-entry-window-bar">
            <span />
            <span />
            <span />
            <strong>aglit-ai - zsh</strong>
          </div>
          <div className="aglit-entry-terminal-body">
            <div>
              <b>aglit-ai %</b> git status
            </div>
            <div className="muted">On branch main</div>
            <div>Your branch is up to date with 'origin/main'.</div>
            <br />
            <div className="muted">Changes to be committed:</div>
            <div>
              {'  '}
              <span className="ok">modified:</span> src/pages/Tasks.tsx
            </div>
            <div>
              {'  '}
              <span className="ok">modified:</span> src/components/TaskSidebar.tsx
            </div>
            <br />
            <div>
              <b>aglit-ai %</b> npm run validate
            </div>
            <div className="ok">task flow connected</div>
            <div className="ok">permissions verified</div>
          </div>
        </article>

        <article className="aglit-entry-window aglit-entry-code">
          <div className="aglit-entry-window-bar">
            <span />
            <span />
            <span />
            <strong>Tasks.tsx</strong>
          </div>
          <pre className="aglit-entry-code-body">
            <span className="key">export function</span> <span className="fn">Tasks</span>() {'{'}
            {'\n'} <span className="key">const</span> {'{'} tasks {'}'} ={' '}
            <span className="fn">useTasks</span>();
            {'\n\n'} <span className="key">return</span> ({'\n'}{' '}
            <span className="tag">&lt;{activeLabel}&gt;</span>
            {'\n'} <span className="tag">&lt;LiveComputer /&gt;</span>
            {'\n'} <span className="tag">&lt;HumanApprovals /&gt;</span>
            {'\n'} <span className="tag">&lt;/{activeLabel}&gt;</span>
            {'\n'} );
            {'\n'}
            {'}'}
            {'\n\n'}
            <span className="key">const</span> policy = <span className="str">"restricted"</span>;
          </pre>
        </article>

        <article className="aglit-entry-dark-panel">
          <div className="aglit-entry-window-bar">
            <span />
            <span />
            <span />
            <strong>Connect Aglit</strong>
          </div>
          <div className="aglit-entry-dark-body">
            <h3>Choose an execution agent</h3>
            <p>Run work on a real managed machine with browser, terminal, and app access.</p>
            <div className="aglit-entry-provider-grid">
              <span>Aglit</span>
              <span>OpenAI</span>
              <span>Claude</span>
              <span>GitHub</span>
              <span>Terminal</span>
              <span>Browser</span>
            </div>
            <div className="aglit-entry-policy">
              access: limited
              <br />
              sites: approved only
              <br />
              updates: streaming
            </div>
          </div>
        </article>

        <aside className="aglit-entry-chat">
          <div className="aglit-entry-chat-head">
            AGLIT
            <span>+ New</span>
          </div>
          <div className="aglit-entry-message">
            <b>AGLE - just now</b>I will wire the task page to the existing chat flow, validate the
            real UI, and report back with screenshots.
          </div>
          <div className="aglit-entry-task">
            <span>AGLI-46 - IN PROGRESS</span>
            <strong>Fix stream ordering</strong>
            <p>Checking final git status for stream helper changes.</p>
          </div>
          <div className="aglit-entry-task">
            <span>AGLI-35 - COMPLETED</span>
            <strong>Resume debugging</strong>
            <p>Confirmed resumed todos are resolved.</p>
          </div>
          <div className="aglit-entry-input">Ask Aglit anything...</div>
        </aside>

        <div className="aglit-entry-tool-rail">
          <span>⌘</span>
          <span>□</span>
          <span>›_</span>
          <span>◫</span>
          <span>⌕</span>
          <span>↺</span>
        </div>

        <div className="aglit-entry-badges">
          <div className="aglit-entry-mini-card">
            <div className="aglit-entry-mini-icon">▣</div>
            <div>
              <strong>Live computer access</strong>
              <small>Real desktops. Real browsers. Real work.</small>
            </div>
          </div>
          <div className="aglit-entry-mini-card">
            <div className="aglit-entry-mini-icon">⌘</div>
            <div>
              <strong>Restricted by design</strong>
              <small>Control sites, tools, files, and data.</small>
            </div>
          </div>
          <div className="aglit-entry-mini-card">
            <div className="aglit-entry-mini-icon">↗</div>
            <div>
              <strong>Updates in real time</strong>
              <small>Status, logs, screenshots, and previews.</small>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MarketingHomePage() {
  const { t } = useTypedTranslation();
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
      : (normalizePostLoginRedirect(
          new URLSearchParams(window.location.search).get('redirectTo')
        ) ?? readStoredPostLoginRedirect())
  );
  const [isCompletingPostLoginRedirect, setIsCompletingPostLoginRedirect] = useState(false);
  const [loginAuthError, setLoginAuthError] = useState<string | null>(null);
  const [loginAuthProvider, setLoginAuthProvider] = useState<
    'google' | 'apple' | 'facebook' | 'x' | null
  >(null);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const autoStartProviderRef = useRef<string | null>(null);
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
      window.location.hostname !== 'app.aglit.ai' ||
      window.location.pathname !== '/'
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const hasExplicitLoginRequest = params.get('login') === '1';
    const hasPostLoginRedirect = Boolean(normalizePostLoginRedirect(params.get('redirectTo')));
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

    const { redirectTo, nextSearch } = extractPostLoginRedirectFromSearch(window.location.search);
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
    setLoginAuthError(null);
    setLoginAuthProvider(null);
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
      sessionTransfer?: SessionTransferPayload | null
    ): Promise<SessionTransferPayload | null> => {
      const explicitPayload = sessionTransfer?.sessionId ? sessionTransfer : null;
      if (explicitPayload) {
        return explicitPayload;
      }

      const cookiePayload = getCurrentSessionTransferPayload();
      if (cookiePayload?.sessionId) {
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

      const redirectTo =
        normalizePostLoginRedirect(pendingPostLoginRedirect) ?? readStoredPostLoginRedirect();
      if (!redirectTo) {
        writeStoredPostLoginRedirect(null);
        setPendingPostLoginRedirect(null);
        return false;
      }

      setIsCompletingPostLoginRedirect(true);
      try {
        const targetUrl = new URL(redirectTo);
        const effectiveSessionTransfer =
          await resolveCurrentSessionTransferPayload(sessionTransfer);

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
      } finally {
        setIsCompletingPostLoginRedirect(false);
      }
    },
    [isCompletingPostLoginRedirect, pendingPostLoginRedirect, resolveCurrentSessionTransferPayload]
  );

  useEffect(() => {
    if (authLoading || !user || isCompletingPostLoginRedirect) {
      return;
    }

    const redirectTo =
      normalizePostLoginRedirect(pendingPostLoginRedirect) ?? readStoredPostLoginRedirect();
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

      if (code && state) {
        try {
          // Verify state
          const isManagedExternallyFlow =
            isGoogleNativeFlow || isFacebookNativeFlow || isFacebookDesktopFlow;
          const savedState = consumeOAuthState();
          if (!isManagedExternallyFlow && savedState && savedState !== state) {
            console.error('Invalid OAuth state');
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
        }
      }
    };

    handleOAuthCallback();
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

  const handleAccountButtonClick = useCallback(() => {
    if (user || isAuthenticated) {
      setIsSigningOut(true);
      void signOut().finally(() => {
        setIsSigningOut(false);
      });
      return;
    }
    openMarketingLoginDialog();
  }, [isAuthenticated, openMarketingLoginDialog, signOut, user]);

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
        devicesPayload = (await webPublicApiClient.invoke(
          '/users/me/devices',
          {}
        )) as PublicApiDeviceListResponse | null;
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
            (appRootRedirectTarget?.deviceId === candidateDeviceId
              ? appRootRedirectTarget.workspaceId
              : null),
        });
        const candidateReferences = await loadRemoteWorkspaceReferences(candidateDeviceId, {
          companyId: requestedCompanyId,
          workspaceId:
            vanityWorkspaceId ||
            (appRootRedirectTarget?.deviceId === candidateDeviceId
              ? appRootRedirectTarget.workspaceId
              : null),
        });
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
              (appRootRedirectTarget?.deviceId === candidateDeviceId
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
      const targetPath =
        resolvedDeviceId && normalizedWorkspaceId
          ? buildRemoteBrowserRoutePath('deviceWorkspaceChat', {
              deviceId: resolvedDeviceId,
              workspaceId: normalizedWorkspaceId,
            })
          : resolvedDeviceId
            ? buildRemoteBrowserRoutePath('deviceChat', {
                deviceId: resolvedDeviceId,
              })
            : '/';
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

    const pathname = window.location.pathname || '/';
    const params = new URLSearchParams(window.location.search || '');
    if (
      pathname !== '/' ||
      params.get('login') === '1' ||
      params.has('redirectTo') ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    rootAutoRedirectStartedRef.current = true;
    void navigateToWorkspace().catch(error => {
      rootAutoRedirectStartedRef.current = false;
      console.error('Failed to auto-open remote workspace from app root:', error);
    });
  }, [authLoading, isCompletingPostLoginRedirect, navigateToWorkspace, user]);

  const startLoginSignIn = useCallback(
    async (provider: 'google' | 'apple' | 'facebook' | 'x') => {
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

  const openHireEmployeeFlow = useCallback(() => {
    trackEvent('hire_employee_click', {
      surface: 'marketing_nav',
      authenticated: Boolean(user || isAuthenticated),
    });
    setDemoModalMode('hire');
    setDemoEmail(user?.email ?? '');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setIsDemoModalOpen(true);
  }, [isAuthenticated, user]);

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

      <header className="fixed inset-x-0 top-0 z-50 border-b border-black/10 bg-white/78 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <LogoBadge className="origin-left scale-90" />
          {!isMobileApp && (
            <div className="flex items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={openHireEmployeeFlow}
                data-analytics-skip="true"
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-black bg-black px-3 py-2 text-[11px] font-semibold text-white shadow-[0_14px_30px_rgba(0,0,0,0.18)] transition hover:-translate-y-0.5 hover:bg-neutral-800 sm:px-4 sm:text-xs"
              >
                Hire Employee
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleConsoleClick();
                }}
                data-analytics-skip="true"
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-black/10 bg-white/70 px-3 py-2 text-[11px] font-semibold text-black shadow-[0_10px_24px_rgba(0,0,0,0.06)] transition hover:-translate-y-0.5 hover:bg-white sm:px-4 sm:text-xs"
              >
                Console
              </button>
              <button
                type="button"
                onClick={handleAccountButtonClick}
                disabled={isSigningOut}
                data-analytics-skip="true"
                aria-label={user || isAuthenticated ? 'Log out' : 'Log in'}
                title={user || isAuthenticated ? 'Log out' : 'Log in'}
                className="aglit-new-chat-account-button shrink-0 transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-70"
              >
                <CircleUserRound className="h-4 w-4 aglit-new-chat-account-avatar" aria-hidden />
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center px-4 pb-24 pt-24 sm:px-6 sm:pt-28">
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
          className="home-reference-hero w-full max-w-7xl lg:min-h-[calc(100vh-7rem)]"
          data-analytics-section="hero"
        >
          <div className="home-reference-copy animate-fade-in-up">
            <h1>Your 1 click virtual emplyoee</h1>
            <p>Real computers. Real intelligence. Real results. Aglit lets AI agents...</p>
            <div className="home-reference-cta">
              <button
                type="button"
                onClick={openHireEmployeeFlow}
                data-analytics-skip="true"
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-black bg-black px-6 text-sm font-bold text-white shadow-[0_18px_44px_rgba(0,0,0,0.18)] transition hover:-translate-y-0.5 hover:bg-neutral-800"
              >
                Hire Employee
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleConsoleClick();
                }}
                data-analytics-skip="true"
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-black/15 bg-white px-6 text-sm font-bold text-black shadow-[0_14px_34px_rgba(0,0,0,0.08)] transition hover:-translate-y-0.5 hover:bg-neutral-50"
              >
                Console
              </button>
            </div>
            <div className="home-reference-micro" aria-label="Product highlights">
              <span>Restricted access</span>
              <i />
              <span>Enterprise controls</span>
              <i />
              <span>Live updates</span>
            </div>
          </div>

          <div className="hero-scene-wrap aglit-entry-wrap w-full">
            <AppSceneChrome mode={PRODUCT_SCENES[0]!.mode} />
          </div>
        </section>

        <section
          id="product-showcase"
          className="mt-2 w-full max-w-7xl"
          data-analytics-section="product_showcase"
        >
          <div className="grid overflow-hidden rounded-[28px] border border-black/10 bg-white/72 shadow-[0_18px_58px_rgba(12,18,24,0.08)] backdrop-blur lg:grid-cols-3">
            {PRODUCT_SCENES.map(scene => (
              <div
                key={scene.id}
                className="border-b border-black/10 p-6 last:border-b-0 lg:border-b-0 lg:border-r lg:last:border-r-0"
              >
                <div className="text-xs font-bold uppercase tracking-[0.18em] text-sky-700">
                  {scene.shortTitle}
                </div>
                <h2 className="mt-3 text-xl font-bold tracking-[-0.03em] text-black">
                  {scene.title}
                </h2>
                <p className="mt-3 text-sm leading-6 text-black/58">{scene.caption}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-20 w-full max-w-7xl" data-analytics-section="trust_features">
          <div className="mb-8 max-w-3xl">
            <div className="text-xs font-bold uppercase tracking-[0.16em] text-sky-700">
              Not a chatbot. A supervised worker.
            </div>
            <h2 className="mt-3 text-4xl font-black leading-none tracking-[-0.04em] text-black sm:text-6xl">
              Give it a machine, a job, and boundaries.
            </h2>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            {WORKFLOW_CARDS.map(card => (
              <div
                key={card.title}
                className="rounded-[26px] border border-black/10 bg-white/74 p-6 shadow-[0_20px_55px_rgba(0,0,0,0.07)]"
              >
                <div className="mb-10 inline-flex rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-sky-800">
                  {card.stat}
                </div>
                <h2 className="text-2xl font-bold text-black">{card.title}</h2>
                <p className="mt-3 text-sm leading-6 text-black/58">{card.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section
          className="mt-6 w-full max-w-7xl rounded-3xl border border-black/10 bg-black p-6 text-white shadow-[0_28px_80px_rgba(0,0,0,0.2)] sm:p-8"
          data-analytics-section="security_resources"
        >
          <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:items-end">
            <div>
              <h2 className="text-3xl font-bold sm:text-4xl">The work stays visible.</h2>
              <p className="mt-4 max-w-2xl text-sm leading-7 text-white/62">
                Aglit is built for delegation with oversight: live sessions, restricted access,
                approval gates, screenshots, logs, task outcomes, and reviewable artifacts.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                ['Approvals', 'Explicit gates for sensitive actions.'],
                ['Proof', 'Screenshots, live sessions, and artifacts.'],
                ['Scope', 'Device and workspace routing stay explicit.'],
                ['Audit', 'Tool outputs remain structured and inspectable.'],
              ].map(([title, body]) => (
                <div key={title} className="rounded-2xl border border-white/12 bg-white/[0.06] p-4">
                  <h3 className="text-sm font-semibold text-white">{title}</h3>
                  <p className="mt-2 text-sm leading-6 text-white/58">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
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
