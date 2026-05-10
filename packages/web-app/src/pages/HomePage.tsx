import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import {
  type PublicApiCreateUserWithOAuthResponse,
  type PublicApiDeviceListResponse,
  type PublicApiRouteOutput,
  type RemoteDesktopDevice,
} from '@aglit-ai/public-api-client';
import {
  REMOTE_ACCESS_SESSION_SYNC_PATH,
  LOCAL_APP_HOSTNAME,
  buildWorkspacePackageReferencesPath,
  getAllowedLocalPublicApiOrigins,
  getLocalAppPublicOrigin,
  getLocalDesktopRuntimeOrigin,
  getLocalPublicApiOrigin,
  isLocalAppHostname,
  isLoopbackHostname,
} from '@aglit-ai/types';

import generatedEnterpriseWorkspaces from '../../../public-api/src/worker/generated-enterprise-workspaces.json';
import productAppUsageScreenshot from '../assets/product-app-usage.png';
import productBrowserUsageScreenshot from '../assets/product-browser-usage.png';
import productDashboardScreenshot from '../assets/product-dashboard.png';
import productMemoryAgentCreationScreenshot from '../assets/product-memory-agent-creation.png';
import productMobileUsageScreenshot from '../assets/product-mobile-usage.png';
import productSecurityScreenshot from '../assets/product-security.png';
import productTerminalUsageScreenshot from '../assets/product-terminal-usage.png';
import productToolsScreenshot from '../assets/product-tools.png';
import productWebhooksTasksScreenshot from '../assets/product-webhooks-tasks.png';
import { Footer } from '../components/Footer';
import { LogoBadge } from '../components/LogoBadge';
import { Apple, Sparkles, Windows } from '../components/icons';
import { API_BASE_URL, APP_CHAT_BASE_URL } from '../config';
import {
  consumeOAuthState,
  consumeXRequestTokenSecret,
  ensureHostSessionCookies,
  getAppProtocolPrefix,
  getAppleOAuthRedirectUri,
  getOAuthRedirectUri,
  useAuth,
} from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';
import { type TranslationKey, useTypedTranslation } from '../i18n';
import { webPublicApiClient } from '../lib/publicApiClient';
import { trackEvent } from '../utils/analytics';
import {
  extractPostLoginRedirectFromSearch,
  hasOAuthCallbackParams,
  normalizePostLoginRedirect,
} from '../utils/postLoginRedirect';
import { setPinnedRemoteDeviceId } from '../utils/remoteSessionApi';

const USER_SESSION_SYNC_PATH = REMOTE_ACCESS_SESSION_SYNC_PATH;
const APP_PROTOCOL_PREFIX = getAppProtocolPrefix();
const FACEBOOK_DESKTOP_STATE_MARKER = '::facebook-desktop::';
const FACEBOOK_WEB_STATE_PREFIX = 'facebook::';
const REMOTE_DESKTOP_HOME_PATH = '/remote-access';
const POST_LOGIN_REDIRECT_STORAGE_KEY = 'aglit_post_login_redirect_to';
const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', LOCAL_APP_HOSTNAME]);
const isAuthenticatedAppHost = (hostname: string): boolean =>
  hostname === 'app.aglit.ai' || isLocalAppHostname(hostname) || isLoopbackHostname(hostname);
const isWorkspaceVanityHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return hostname.endsWith('.aglit.ai') && hostname !== 'app.aglit.ai';
};
const HERO_BENEFIT_KEYS = [
  'webApp.marketing.heroBenefits.explicitApprovals',
  'webApp.marketing.heroBenefits.scopedAccess',
  'webApp.marketing.heroBenefits.dataControl',
] as const;
const VANITY_HOST_DISPLAY_NAMES: Record<string, string> = {
  a16z: 'a16z',
  aglit: 'Aglit',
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

type DemoModalMode = 'login' | 'ineligible' | 'request';
type TryDemoEligibilityState = 'idle' | 'checking' | 'eligible' | 'ineligible';
type TryDemoEmailStep = 'idle' | 'code-sent';
type CompanyMembershipRow = {
  scopeType?: 'company' | 'organization' | 'team';
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};
type EffectiveAglitsPayload = {
  effectiveReferences?: Array<{
    id?: string;
    slug?: string;
    source?: string;
    displayName?: string;
    metadata?: Record<string, unknown>;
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
    companyId?: string;
    companyName?: string;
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

const getPreferredDemoOrigin = (demoDeviceId: string): string => getDemoOrigin(demoDeviceId);

const BACKGROUND_SPARKLES = [
  { left: '8%', top: '12%', size: 2.2, opacity: 0.78, delay: '0s', duration: '6.2s' },
  { left: '16%', top: '28%', size: 2.6, opacity: 0.74, delay: '0.7s', duration: '6.8s' },
  { left: '24%', top: '16%', size: 1.9, opacity: 0.72, delay: '1.2s', duration: '5.9s' },
  { left: '33%', top: '24%', size: 2.4, opacity: 0.8, delay: '0.4s', duration: '6.6s' },
  { left: '42%', top: '11%', size: 1.8, opacity: 0.68, delay: '1.6s', duration: '6.1s' },
  { left: '52%', top: '19%', size: 2.5, opacity: 0.76, delay: '1s', duration: '6.4s' },
  { left: '61%', top: '9%', size: 1.9, opacity: 0.7, delay: '1.9s', duration: '5.7s' },
  { left: '70%', top: '22%', size: 2.3, opacity: 0.76, delay: '0.6s', duration: '6.9s' },
  { left: '80%', top: '15%', size: 2.1, opacity: 0.82, delay: '1.3s', duration: '5.8s' },
  { left: '89%', top: '26%', size: 1.8, opacity: 0.7, delay: '2.1s', duration: '6.5s' },
  { left: '11%', top: '54%', size: 2.2, opacity: 0.66, delay: '2.5s', duration: '6.7s' },
  { left: '25%', top: '62%', size: 1.9, opacity: 0.7, delay: '1.8s', duration: '6s' },
  { left: '38%', top: '70%', size: 2.4, opacity: 0.74, delay: '2.2s', duration: '7s' },
  { left: '54%', top: '63%', size: 2.1, opacity: 0.72, delay: '1.5s', duration: '5.8s' },
  { left: '67%', top: '72%', size: 2.5, opacity: 0.76, delay: '2.7s', duration: '6.2s' },
  { left: '79%', top: '60%', size: 2.2, opacity: 0.74, delay: '2s', duration: '6.4s' },
  { left: '87%', top: '76%', size: 1.9, opacity: 0.68, delay: '2.4s', duration: '6.9s' },
] as const;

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

const getDemoOrigin = (demoAccountHash: string): string => {
  if (typeof window !== 'undefined' && LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
    const host = demoAccountHash ? `${demoAccountHash}.localhost` : undefined;
    return getLocalAppPublicOrigin(host);
  }

  if (demoAccountHash) {
    return `https://${demoAccountHash}.aglit.ai`;
  }

  return APP_CHAT_BASE_URL;
};

const selectPreferredWorkspaceReference = (
  references: EffectiveAglitsPayload['effectiveReferences']
): { id?: string; slug?: string; source?: string } | null => {
  if (!Array.isArray(references) || references.length === 0) {
    return null;
  }

  const normalized = references.filter(
    reference => typeof reference?.id === 'string' && reference.id.trim().length > 0
  );
  if (normalized.length === 0) {
    return null;
  }

  const preferredNonDefaultWorkspace = normalized.find(reference => {
    const source =
      typeof reference.source === 'string' ? reference.source.trim().toLowerCase() : '';
    return source !== 'package:@aglit-ai/aglit-workspace';
  });

  return preferredNonDefaultWorkspace ?? normalized[0] ?? null;
};

const selectPreferredRemoteDevice = (
  devices: RemoteDesktopDevice[] | null | undefined
): RemoteDesktopDevice | null => {
  if (!Array.isArray(devices) || devices.length === 0) {
    return null;
  }

  const enabledDevices = devices.filter(device => device.enabled !== false);
  return enabledDevices[0] ?? devices[0] ?? null;
};

const loadRemoteWorkspaceReferences = async (
  deviceId: string,
  companyId?: string | null
): Promise<EffectiveAglitsPayload['effectiveReferences']> => {
  if (typeof window === 'undefined') {
    return [];
  }

  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return [];
  }

  const url = new URL(
    buildWorkspacePackageReferencesPath({}),
    getPreferredDemoOrigin(normalizedDeviceId)
  );
  url.searchParams.set('deviceId', normalizedDeviceId);
  url.searchParams.set('includeInternal', '1');
  const normalizedCompanyId = companyId?.trim().toLowerCase() || '';
  if (normalizedCompanyId) {
    url.searchParams.set('companyId', normalizedCompanyId);
  }

  const headers: HeadersInit = {
    Accept: 'application/json',
  };

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!response.ok) {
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
  if (!LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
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
    LOCAL_DEV_HOSTNAMES.has(syncUrl.hostname.replace(/^[^.]+\./, '')) &&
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
    LOCAL_DEV_HOSTNAMES.has(syncUrl.hostname.replace(/^[^.]+\./, '')) &&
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

const LOCAL_PUBLIC_API_ORIGINS = getAllowedLocalPublicApiOrigins();

const getCurrentLocalPublicApiOrigin = (): string | null => {
  if (typeof window === 'undefined' || !LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
    return null;
  }

  const configuredBase = `${import.meta.env.VITE_PUBLIC_API_BASE_URL ?? ''}`.trim();
  if (configuredBase.startsWith('http://') || configuredBase.startsWith('https://')) {
    try {
      return new URL(configuredBase).origin;
    } catch {
      return null;
    }
  }

  return getLocalPublicApiOrigin(
    isLocalAppHostname(window.location.hostname) ? 'localhost' : '127.0.0.1'
  );
};

async function invokeLocalRootJson<TOutput>(
  path: '/auth/email/demo-eligibility' | '/auth/email/request-code' | '/auth/email/verify-code',
  body: Record<string, unknown>
): Promise<TOutput> {
  const localOrigin = getCurrentLocalPublicApiOrigin();
  if (!localOrigin) {
    throw new Error('Local public API origin is unavailable.');
  }

  let lastError: Error | null = null;
  for (const origin of LOCAL_PUBLIC_API_ORIGINS) {
    try {
      const response = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify(body),
      });

      const payload = (await response.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;
      if (!response.ok) {
        throw new Error(
          payload?.message || payload?.error || `Request failed (${response.status})`
        );
      }
      return payload as TOutput;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }

  throw lastError ?? new Error('Local public API request failed.');
}

type ShowcaseImageSlide = {
  id: string;
  titleKey: TranslationKey;
  shortTitleKey: TranslationKey;
  image: string;
  imageAltKey: TranslationKey;
  imageFit: 'cover' | 'contain';
  imagePosition: string;
};

type ShowcaseTextSlide = {
  id: string;
  titleKey: TranslationKey;
  shortTitleKey: TranslationKey;
  textKey: TranslationKey;
  kind: 'text';
};

type ShowcaseSlide = ShowcaseImageSlide | ShowcaseTextSlide;

type DesktopDownloadKey = 'mac' | 'win';

type DesktopDownloadLink = {
  key: DesktopDownloadKey;
  label: string;
  href?: string;
};

type DesktopReleaseMetadataResponse = PublicApiRouteOutput<'/users/me/desktop/releases/:platform'>;

const resolveDesktopDownloadHref = (downloadUrl: string): string => {
  const normalized = downloadUrl.trim();
  if (!normalized) {
    return normalized;
  }

  try {
    return new URL(normalized).toString();
  } catch {
    return new URL(normalized, API_BASE_URL).toString();
  }
};

const isImageSlide = (slide: ShowcaseSlide): slide is ShowcaseImageSlide => {
  return 'image' in slide;
};

const SHOWCASE_SLIDES: ShowcaseSlide[] = [
  {
    id: 'voice-mode',
    titleKey: 'webApp.marketing.showcase.voiceMode.title',
    shortTitleKey: 'webApp.marketing.showcase.voiceMode.shortTitle',
    image: productDashboardScreenshot,
    imageAltKey: 'webApp.marketing.showcase.voiceMode.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-terminal',
    titleKey: 'webApp.marketing.showcase.controlTerminal.title',
    shortTitleKey: 'webApp.marketing.showcase.controlTerminal.shortTitle',
    image: productTerminalUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.controlTerminal.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-browser',
    titleKey: 'webApp.marketing.showcase.controlBrowser.title',
    shortTitleKey: 'webApp.marketing.showcase.controlBrowser.shortTitle',
    image: productBrowserUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.controlBrowser.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-apps',
    titleKey: 'webApp.marketing.showcase.controlApps.title',
    shortTitleKey: 'webApp.marketing.showcase.controlApps.shortTitle',
    image: productAppUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.controlApps.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'secure-approvals',
    titleKey: 'webApp.marketing.showcase.secureApprovals.title',
    shortTitleKey: 'webApp.marketing.showcase.secureApprovals.shortTitle',
    image: productSecurityScreenshot,
    imageAltKey: 'webApp.marketing.showcase.secureApprovals.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'scheduled-tasks-webhooks',
    titleKey: 'webApp.marketing.showcase.scheduledTasks.title',
    shortTitleKey: 'webApp.marketing.showcase.scheduledTasks.shortTitle',
    image: productWebhooksTasksScreenshot,
    imageAltKey: 'webApp.marketing.showcase.scheduledTasks.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'smart-wake-word-summon',
    titleKey: 'webApp.marketing.showcase.smartWakeWord.title',
    shortTitleKey: 'webApp.marketing.showcase.smartWakeWord.shortTitle',
    textKey: 'webApp.marketing.showcase.smartWakeWord.text',
    kind: 'text',
  },
  {
    id: 'anywhere-access-phone',
    titleKey: 'webApp.marketing.showcase.anywhereAccessPhone.title',
    shortTitleKey: 'webApp.marketing.showcase.anywhereAccessPhone.shortTitle',
    image: productMobileUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.anywhereAccessPhone.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'memory-learning-custom-agents',
    titleKey: 'webApp.marketing.showcase.memoryLearning.title',
    shortTitleKey: 'webApp.marketing.showcase.memoryLearning.shortTitle',
    image: productMemoryAgentCreationScreenshot,
    imageAltKey: 'webApp.marketing.showcase.memoryLearning.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'integrate-existing-tools-actions',
    titleKey: 'webApp.marketing.showcase.integrateTools.title',
    shortTitleKey: 'webApp.marketing.showcase.integrateTools.shortTitle',
    image: productToolsScreenshot,
    imageAltKey: 'webApp.marketing.showcase.integrateTools.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
];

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
  const navigate = useNavigate();
  const [isMobileApp, setIsMobileApp] = useState(false);
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [isShowcasePaused, setIsShowcasePaused] = useState(false);
  const [isLoginDialogOpen, setIsLoginDialogOpen] = useState(false);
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
  const autoStartProviderRef = useRef<string | null>(null);
  const autoNavigateToWorkspaceRef = useRef(false);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState(false);
  const [demoModalMode, setDemoModalMode] = useState<DemoModalMode>('login');
  const [demoEmail, setDemoEmail] = useState('');
  const [demoBudgetInput, setDemoBudgetInput] = useState('');
  const [demoComputerCountInput, setDemoComputerCountInput] = useState('');
  const [demoRequestRequiresQualification, setDemoRequestRequiresQualification] = useState(false);
  const [isDemoRequestSubmitting, setIsDemoRequestSubmitting] = useState(false);
  const [demoRequestError, setDemoRequestError] = useState<string | null>(null);
  const [demoRequestSuccess, setDemoRequestSuccess] = useState<string | null>(null);
  const [tryDemoEmailStep, setTryDemoEmailStep] = useState<TryDemoEmailStep>('idle');
  const [tryDemoEmailCode, setTryDemoEmailCode] = useState('');
  const [isTryDemoEmailSubmitting, setIsTryDemoEmailSubmitting] = useState(false);
  const [tryDemoEmailError, setTryDemoEmailError] = useState<string | null>(null);
  const [tryDemoEmailSuccess, setTryDemoEmailSuccess] = useState<string | null>(null);
  const [tryDemoEligibilityState, setTryDemoEligibilityState] =
    useState<TryDemoEligibilityState>('idle');
  const [oauthAppRedirectUrl, setOauthAppRedirectUrl] = useState<string | null>(null);
  const [desktopDownloadLinks, setDesktopDownloadLinks] = useState<DesktopDownloadLink[] | null>(
    null
  );
  const [desktopDownloadPendingKey, setDesktopDownloadPendingKey] =
    useState<DesktopDownloadKey | null>(null);
  const [, setDesktopDownloadError] = useState<string | null>(null);
  const vanityWorkspaceBootstrap = useMemo(() => resolveVanityWorkspaceBootstrap(), []);
  const vanityWorkspaceDisplayName = useMemo(() => resolveVanityWorkspaceDisplayName(), []);
  const vanityWorkspaceLogoUrl = useMemo(() => {
    if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
      return null;
    }
    const rawLogoUrl = vanityWorkspaceBootstrap?.companyLogoUrl?.trim();
    if (!rawLogoUrl) {
      return `${window.location.origin}/api/workspace-branding/logo`;
    }
    if (/^https?:\/\//i.test(rawLogoUrl)) {
      return rawLogoUrl;
    }
    if (rawLogoUrl.startsWith('/')) {
      return `${window.location.origin}${rawLogoUrl}`;
    }
    return rawLogoUrl;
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
  const vanityWorkspaceEmailPlaceholder = useMemo(() => {
    if (vanityWorkspaceEmailDomainHint) {
      return `name@${vanityWorkspaceEmailDomainHint}`;
    }
    return 'allen@aglit.ai';
  }, [vanityWorkspaceEmailDomainHint]);
  const desktopDownloadTargets = useMemo(
    () => [
      {
        key: 'mac' as const,
        label: t('webApp.marketing.hero.downloadMac'),
      },
      {
        key: 'win' as const,
        label: t('webApp.marketing.hero.downloadWindows'),
      },
    ],
    [t]
  );

  useEffect(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    setIsMobileApp(ua.includes('aglit-mobile'));
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadDesktopDownloads = async () => {
      if (!isAuthenticated) {
        setDesktopDownloadLinks(null);
        setDesktopDownloadError(null);
        return;
      }

      setDesktopDownloadError(null);

      const resolvedLinks = await Promise.all(
        desktopDownloadTargets.map(async ({ key, label }) => {
          const release: DesktopReleaseMetadataResponse = await webPublicApiClient.invoke(
            '/users/me/desktop/releases/:platform',
            { platform: key }
          );

          if (typeof release.downloadUrl !== 'string' || release.downloadUrl.length === 0) {
            throw new Error(`Desktop release metadata for ${key} is unavailable right now.`);
          }

          return {
            key,
            label,
            href: resolveDesktopDownloadHref(release.downloadUrl),
          };
        })
      );

      if (!cancelled) {
        setDesktopDownloadLinks(resolvedLinks);
      }
    };

    if (authLoading) {
      setDesktopDownloadLinks(null);
      setDesktopDownloadError(null);
      return () => {
        cancelled = true;
      };
    }

    void loadDesktopDownloads().catch(error => {
      if (!cancelled) {
        setDesktopDownloadLinks([]);
        setDesktopDownloadError(
          error instanceof Error ? error.message : 'Desktop downloads are unavailable right now.'
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [authLoading, desktopDownloadTargets, isAuthenticated]);

  useEffect(() => {
    if (isShowcasePaused) {
      return;
    }

    const intervalId = window.setInterval(() => {
      setActiveSlideIndex(prevIndex => (prevIndex + 1) % SHOWCASE_SLIDES.length);
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isShowcasePaused]);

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
    async (sessionTransfer?: SessionTransferPayload | null): Promise<SessionTransferPayload | null> => {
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
        const payload = (await webPublicApiClient.invoke('/users/me/session-transfer', {})) as
          | SessionTransferPayload
          | null;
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
        const effectiveSessionTransfer = await resolveCurrentSessionTransferPayload(sessionTransfer);

        writeStoredPostLoginRedirect(null);
        setPendingPostLoginRedirect(null);

        if (effectiveSessionTransfer?.sessionId) {
          submitSessionSyncRedirectForm(
            targetUrl.origin,
            effectiveSessionTransfer,
            targetUrl.toString(),
            {
              deviceId: targetUrl.searchParams.get('deviceId')?.trim() || null,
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
      (!pendingPostLoginRedirect && !shouldForceLoginDialog) ||
      typeof window === 'undefined' ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    if (isWorkspaceVanityHost()) {
      setIsDemoModalOpen(true);
      setDemoModalMode('login');
      setTryDemoEligibilityState('idle');
      setTryDemoEmailStep('idle');
      setTryDemoEmailCode('');
      setTryDemoEmailError(null);
      setTryDemoEmailSuccess(null);
      return;
    }

    setIsLoginDialogOpen(true);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, [authLoading, isCompletingPostLoginRedirect, pendingPostLoginRedirect, user]);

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
      (provider !== 'google' &&
        provider !== 'apple' &&
        provider !== 'facebook' &&
        provider !== 'x')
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
            const isAppHost = isAuthenticatedAppHost(window.location.hostname);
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
            const isAppHost = isAuthenticatedAppHost(window.location.hostname);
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
              });
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isAuthenticatedAppHost(window.location.hostname);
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
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, []);

  const navigateToWorkspace = useCallback(
    async (sessionTransfer?: SessionTransferPayload | null): Promise<void> => {
      if (typeof window === 'undefined') {
        return;
      }

      const rolesPayload = await webPublicApiClient.invoke('/companies/me/roles', {});
      const roles = Array.isArray(rolesPayload.roles)
        ? (rolesPayload.roles as CompanyMembershipRow[])
        : [];
      const roleFromMemberships =
        roles.find(role => typeof role.teamId === 'string' && role.teamId.trim().length > 0) ??
        roles.find(
          role => typeof role.organizationId === 'string' && role.organizationId.trim().length > 0
        ) ??
        roles.find(
          role => typeof role.companyId === 'string' && role.companyId.trim().length > 0
        ) ??
        null;
      const inferredCompanyId = inferCompanyIdFromEmail(user?.email);
      const preferredRole =
        roleFromMemberships ??
        (inferredCompanyId
          ? ({
              scopeType: 'company',
              companyId: inferredCompanyId,
            } satisfies CompanyMembershipRow)
          : null);
      void preferredRole;
      const devicesPayload = (await webPublicApiClient.invoke('/users/me/devices', {})) as
        | PublicApiDeviceListResponse
        | null;
      const preferredDevice = selectPreferredRemoteDevice(devicesPayload?.devices);
      const demoDeviceId =
        typeof preferredDevice?.deviceId === 'string' ? preferredDevice.deviceId.trim() : '';
      if (demoDeviceId) {
        setPinnedRemoteDeviceId(demoDeviceId);
      }
      const effectivePayload: EffectiveAglitsPayload = {
        deviceId: demoDeviceId || undefined,
      };
      const fallbackRemoteReferences =
        !effectivePayload.effectiveReferences?.length && demoDeviceId
          ? await loadRemoteWorkspaceReferences(
              demoDeviceId,
              preferredRole?.companyId?.trim() || inferredCompanyId || null
            )
          : [];
      const preferredWorkspace = selectPreferredWorkspaceReference(
        effectivePayload.effectiveReferences?.length
          ? effectivePayload.effectiveReferences
          : fallbackRemoteReferences
      );
      const workspaceId = typeof preferredWorkspace?.id === 'string' ? preferredWorkspace.id : '';
      const targetBaseOrigin = demoDeviceId
        ? getPreferredDemoOrigin(demoDeviceId)
        : APP_CHAT_BASE_URL;
      const targetUrl = new URL(REMOTE_DESKTOP_HOME_PATH, targetBaseOrigin);
      targetUrl.searchParams.set('mode', 'chat');
      targetUrl.searchParams.set('surface', 'chat');
      if (workspaceId.trim().length > 0) {
        targetUrl.searchParams.set('workspaceId', workspaceId.trim());
      }
      if (demoDeviceId) {
        targetUrl.searchParams.set('deviceId', demoDeviceId);
      }

      const effectiveSessionTransfer = await resolveCurrentSessionTransferPayload(sessionTransfer);
      if (effectiveSessionTransfer?.sessionId) {
        if (LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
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
    [resolveCurrentSessionTransferPayload, user?.email]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (authLoading || !user) {
      autoNavigateToWorkspaceRef.current = false;
      return;
    }
    if (!isAuthenticatedAppHost(window.location.hostname) || isWorkspaceVanityHost()) {
      autoNavigateToWorkspaceRef.current = false;
      return;
    }
    if (new URLSearchParams(window.location.search).get('login') === '1') {
      autoNavigateToWorkspaceRef.current = false;
      return;
    }
    if (autoNavigateToWorkspaceRef.current) {
      return;
    }

    autoNavigateToWorkspaceRef.current = true;
    void navigateToWorkspace().catch(error => {
      autoNavigateToWorkspaceRef.current = false;
      console.error('Failed to auto-navigate to workspace:', error);
    });
  }, [authLoading, navigateToWorkspace, user]);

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

  const openLoginDialog = useCallback(
    (surface: 'marketing_nav' | 'marketing_hero') => {
      trackEvent('login_click', {
        provider: user ? 'existing_session' : 'dialog',
        surface,
      });
      if (user) {
        return;
      }
      setIsLoginDialogOpen(true);
      setLoginAuthError(null);
      setLoginAuthProvider(null);
    },
    [user]
  );

  const resolveDesktopDownloadLink = useCallback(
    async (key: DesktopDownloadKey): Promise<string> => {
      const release: DesktopReleaseMetadataResponse = await webPublicApiClient.invoke(
        '/users/me/desktop/releases/:platform',
        { platform: key }
      );

      if (typeof release.downloadUrl !== 'string' || release.downloadUrl.length === 0) {
        throw new Error(`Desktop release metadata for ${key} is unavailable right now.`);
      }

      const nextLabel =
        desktopDownloadTargets.find(target => target.key === key)?.label ??
        (key === 'mac' ? 'Download for Mac' : 'Download for Windows');
      const nextLink = {
        key,
        label: nextLabel,
        href: resolveDesktopDownloadHref(release.downloadUrl),
      } satisfies DesktopDownloadLink;

      setDesktopDownloadLinks(currentLinks => {
        const existingLinks = Array.isArray(currentLinks) ? currentLinks : [];
        const remainingLinks = existingLinks.filter(link => link.key !== key);
        return [...remainingLinks, nextLink];
      });

      return resolveDesktopDownloadHref(release.downloadUrl);
    },
    [desktopDownloadTargets]
  );

  const handleDesktopDownloadClick = useCallback(
    async (key: DesktopDownloadKey, surface: 'marketing_nav' | 'marketing_hero') => {
      trackEvent('desktop_download_click', {
        platform: key,
        surface,
      });

      if (!isAuthenticated) {
        openLoginDialog(surface);
        return;
      }

      const existingLink = desktopDownloadLinks?.find(link => link.key === key)?.href;
      if (existingLink) {
        window.location.assign(existingLink);
        return;
      }

      try {
        setDesktopDownloadPendingKey(key);
        const downloadUrl = await resolveDesktopDownloadLink(key);
        window.location.assign(downloadUrl);
      } catch (error) {
        console.error('Desktop download failed:', error);
      } finally {
        setDesktopDownloadPendingKey(null);
      }
    },
    [desktopDownloadLinks, isAuthenticated, openLoginDialog, resolveDesktopDownloadLink]
  );

  const renderDesktopDownloadButtons = useCallback(
    (surface: 'marketing_nav' | 'marketing_hero', compact: boolean) =>
      desktopDownloadTargets.map(target => {
        const resolvedLink = desktopDownloadLinks?.find(link => link.key === target.key);
        const isPending = desktopDownloadPendingKey === target.key;
        const baseClassName = compact
          ? `inline-flex min-w-[138px] items-center justify-center rounded-lg border px-3.5 py-2 text-xs font-semibold transition-all ${
              target.key === 'mac'
                ? 'border-cyan-300/35 bg-cyan-500/15 text-cyan-100 hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white'
                : 'border-slate-500/60 bg-slate-900/55 text-slate-100 hover:border-slate-300/70 hover:bg-slate-800/70'
            }`
          : `inline-flex min-w-[184px] items-center justify-center rounded-xl border px-5 py-3 text-sm font-semibold transition-all ${
              target.key === 'mac'
                ? 'border-cyan-300/35 bg-cyan-500/15 text-cyan-100 hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white'
                : 'border-slate-500/60 bg-slate-900/55 text-slate-100 hover:border-slate-300/70 hover:bg-slate-800/70'
            }`;

        const contents = (
          <>
            {target.key === 'mac' ? (
              <Apple
                className={compact ? 'mr-1.5 h-3.5 w-3.5 shrink-0' : 'mr-2 h-4 w-4 shrink-0'}
              />
            ) : (
              <Windows
                className={compact ? 'mr-1.5 h-3.5 w-3.5 shrink-0' : 'mr-2 h-4 w-4 shrink-0'}
              />
            )}
            {target.label}
          </>
        );

        if (isAuthenticated && resolvedLink?.href && !isPending) {
          return (
            <a
              key={target.key}
              href={resolvedLink.href}
              data-analytics-skip="true"
              onClick={event => {
                event.preventDefault();
                void handleDesktopDownloadClick(target.key, surface);
              }}
              className={baseClassName}
            >
              {contents}
            </a>
          );
        }

        return (
          <button
            key={target.key}
            type="button"
            onClick={() => {
              void handleDesktopDownloadClick(target.key, surface);
            }}
            data-analytics-skip="true"
            disabled={isPending}
            className={baseClassName}
          >
            {contents}
          </button>
        );
      }),
    [
      desktopDownloadLinks,
      desktopDownloadPendingKey,
      desktopDownloadTargets,
      handleDesktopDownloadClick,
      isAuthenticated,
    ]
  );

  const closeDemoModal = useCallback(() => {
    if (isDemoRequestSubmitting) {
      return;
    }
    setIsDemoModalOpen(false);
    setDemoModalMode('login');
    setDemoEmail('');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setTryDemoEligibilityState('idle');
    setTryDemoEmailStep('idle');
    setTryDemoEmailCode('');
    setTryDemoEmailError(null);
    setTryDemoEmailSuccess(null);
    setDemoBudgetInput('');
    setDemoComputerCountInput('');
    setDemoRequestRequiresQualification(false);
  }, [isDemoRequestSubmitting]);

  const openTryDemoModal = useCallback(() => {
    trackEvent('try_demo_click', {
      surface: 'marketing_nav',
    });

    void (async () => {
      try {
        if (authLoading) {
          await checkAuth();
        }
        if (isAuthenticated || user) {
          await navigateToWorkspace();
          return;
        }
      } catch (error) {
        console.error('Failed to open enterprise workspace:', error);
      }

      setIsDemoModalOpen(true);
      setDemoModalMode('login');
      setDemoRequestError(null);
      setDemoRequestSuccess(null);
      setDemoBudgetInput('');
      setDemoComputerCountInput('');
      setDemoRequestRequiresQualification(false);
      setTryDemoEligibilityState('idle');
      setTryDemoEmailStep('idle');
      setTryDemoEmailCode('');
      setTryDemoEmailError(null);
      setTryDemoEmailSuccess(null);
    })();
  }, [authLoading, checkAuth, isAuthenticated, navigateToWorkspace, user]);

  const handleAuthButtonClick = useCallback(() => {
    if (user) {
      void signOut();
      return;
    }
    openLoginDialog('marketing_nav');
  }, [openLoginDialog, signOut, user]);

  const handlePrimaryHeaderCtaClick = useCallback(() => {
    if (user) {
      trackEvent('remote_access_click', {
        surface: 'marketing_nav',
      });
      if (isWorkspaceVanityHost()) {
        window.location.assign(REMOTE_DESKTOP_HOME_PATH);
        return;
      }
      void navigateToWorkspace();
      return;
    }
    openTryDemoModal();
  }, [navigateToWorkspace, openTryDemoModal, user]);

  const openRequestDemoFlow = useCallback(() => {
    trackEvent('request_demo_click', {
      surface: 'marketing_try_demo_ineligible',
    });
    setDemoModalMode('request');
    setDemoRequestRequiresQualification(true);
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setTryDemoEligibilityState('idle');
    setTryDemoEmailStep('idle');
    setTryDemoEmailCode('');
    setTryDemoEmailError(null);
    setTryDemoEmailSuccess(null);
  }, []);

  const openRequestTrialFlow = useCallback(() => {
    closeLoginDialog();
    openRequestDemoFlow();
  }, [closeLoginDialog, openRequestDemoFlow]);

  const handleDemoRequestSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const normalizedEmail = demoEmail.trim().toLowerCase();
      const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
      if (!isValidEmail) {
        setDemoRequestError('Please enter a valid email address.');
        setDemoRequestSuccess(null);
        return;
      }

      const normalizedBudget = demoBudgetInput.trim();
      const normalizedComputerCount = demoComputerCountInput.trim();
      const parsedBudget =
        normalizedBudget.length > 0 ? Number.parseInt(normalizedBudget, 10) : Number.NaN;
      const parsedComputerCount =
        normalizedComputerCount.length > 0
          ? Number.parseInt(normalizedComputerCount, 10)
          : Number.NaN;

      if (demoRequestRequiresQualification) {
        if (!Number.isInteger(parsedBudget) || parsedBudget <= 0) {
          setDemoRequestError('Please enter the maximum annual commitment in USD.');
          setDemoRequestSuccess(null);
          return;
        }
        if (!Number.isInteger(parsedComputerCount) || parsedComputerCount <= 0) {
          setDemoRequestError('Please enter how many computers you want managed.');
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
          ...(Number.isInteger(parsedBudget) && parsedBudget > 0
            ? { maxAnnualCommitUsd: parsedBudget }
            : {}),
          ...(Number.isInteger(parsedComputerCount) && parsedComputerCount > 0
            ? { computerCount: parsedComputerCount }
            : {}),
        });

        trackEvent('request_demo_submit', {
          surface: 'marketing_nav',
          status: 'success',
        });
        setDemoRequestSuccess('Thanks - we received your demo request and will reach out soon.');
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
    [demoBudgetInput, demoComputerCountInput, demoEmail, demoRequestRequiresQualification]
  );

  const syncPublicApiSession = useCallback(async (payload: SessionTransferPayload) => {
    if (typeof window === 'undefined') {
      return;
    }

    const isAppHost = isAuthenticatedAppHost(window.location.hostname);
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

  const handleTryDemoEmailRequest = useCallback(async () => {
    const normalizedEmail = demoEmail.trim().toLowerCase();
    const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
    if (!isValidEmail) {
      setTryDemoEmailError('Please enter a valid work email address.');
      setTryDemoEmailSuccess(null);
      return;
    }
    if (isWorkspaceVanityHost()) {
      const vanityWorkspaceEmailError = validateVanityWorkspaceEmail(normalizedEmail);
      if (vanityWorkspaceEmailError) {
        setTryDemoEmailError(vanityWorkspaceEmailError);
        setTryDemoEmailSuccess(null);
        return;
      }
    }

    setIsTryDemoEmailSubmitting(true);
    setTryDemoEmailError(null);
    setTryDemoEmailSuccess(null);

    try {
      if (isWorkspaceVanityHost()) {
        await webPublicApiClient
          .invoke('/auth/email/request-code', { email: normalizedEmail })
          .catch(async error => {
            if (!LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
              throw error;
            }
            return await invokeLocalRootJson('/auth/email/request-code', {
              email: normalizedEmail,
            });
          });

        setTryDemoEmailStep('code-sent');
        setTryDemoEmailSuccess('Check your email for a verification code.');
        return;
      }

      const eligibility = await webPublicApiClient
        .invoke('/auth/email/demo-eligibility', {
          email: normalizedEmail,
        })
        .catch(async error => {
          if (!LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
            throw error;
          }
          return await invokeLocalRootJson<{ eligible?: boolean }>('/auth/email/demo-eligibility', {
            email: normalizedEmail,
          });
        });

      if (eligibility.eligible !== true) {
        setTryDemoEligibilityState('ineligible');
        setDemoModalMode('ineligible');
        setTryDemoEmailStep('idle');
        setTryDemoEmailCode('');
        return;
      }

      await webPublicApiClient
        .invoke('/auth/email/request-code', { email: normalizedEmail })
        .catch(async error => {
          if (!LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
            throw error;
          }
          return await invokeLocalRootJson('/auth/email/request-code', {
            email: normalizedEmail,
          });
        });

      setTryDemoEligibilityState('eligible');
      setTryDemoEmailStep('code-sent');
      setTryDemoEmailSuccess('Check your email for a verification code.');

      trackEvent('try_demo_login_click', {
        provider: 'email',
        surface: 'marketing_try_demo_modal',
      });
    } catch (error) {
      console.error('Try demo email code request failed:', error);
      setTryDemoEmailError(
        isPublicApiClientError(error) && error.message.trim().length > 0
          ? error.message
          : error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'Failed to send a code. Please try again.'
      );
    } finally {
      setIsTryDemoEmailSubmitting(false);
    }
  }, [demoEmail, validateVanityWorkspaceEmail]);

  const handleTryDemoEmailVerify = useCallback(async () => {
    const normalizedEmail = demoEmail.trim().toLowerCase();
    const normalizedCode = tryDemoEmailCode.trim();
    if (!normalizedCode) {
      setTryDemoEmailError('Enter the verification code we sent to your email.');
      setTryDemoEmailSuccess(null);
      return;
    }
    if (isWorkspaceVanityHost()) {
      const vanityWorkspaceEmailError = validateVanityWorkspaceEmail(normalizedEmail);
      if (vanityWorkspaceEmailError) {
        setTryDemoEmailError(vanityWorkspaceEmailError);
        setTryDemoEmailSuccess(null);
        return;
      }
    }

    setIsTryDemoEmailSubmitting(true);
    setTryDemoEmailError(null);
    setTryDemoEmailSuccess(null);

    try {
      const data = await webPublicApiClient
        .invoke('/auth/email/verify-code', {
          email: normalizedEmail,
          code: normalizedCode,
        })
        .catch(async error => {
          if (!LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
            throw error;
          }
          return await invokeLocalRootJson<{ sessionId: string; csrfToken?: string | null }>(
            '/auth/email/verify-code',
            {
              email: normalizedEmail,
              code: normalizedCode,
            }
          );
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
      setTryDemoEmailStep('idle');
      setTryDemoEmailCode('');
      await checkAuth();
      await navigateToWorkspace(sessionTransfer);
    } catch (error) {
      console.error('Try demo email verification failed:', error);
      setTryDemoEmailError(
        isPublicApiClientError(error) && error.message.trim().length > 0
          ? error.message
          : error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'Invalid code or expired code. Please try again.'
      );
    } finally {
      setIsTryDemoEmailSubmitting(false);
    }
  }, [
    checkAuth,
    demoEmail,
    navigateToWorkspace,
    syncPublicApiSession,
    tryDemoEmailCode,
    validateVanityWorkspaceEmail,
  ]);

  const activeSlide = SHOWCASE_SLIDES[activeSlideIndex];
  const tryDemoButtonLabel = user ? 'Remote Access' : 'Try Enterprise Demo';
  return (
    <div className="home-page safe-area-container relative flex min-h-screen flex-col overflow-x-hidden bg-slate-950 text-white">
      {/* ── Background ── */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_14%_12%,rgba(59,130,246,0.24),transparent_40%),radial-gradient(circle_at_86%_18%,rgba(56,189,248,0.18),transparent_38%),linear-gradient(to_bottom,rgba(15,23,42,0.52),rgba(2,6,23,0.9))]" />
        <div className="absolute inset-0 opacity-70 bg-[radial-gradient(circle_at_24%_76%,rgba(56,189,248,0.14),transparent_42%),radial-gradient(circle_at_78%_66%,rgba(37,99,235,0.16),transparent_46%),radial-gradient(circle_at_50%_18%,rgba(14,165,233,0.09),transparent_34%)] bg-[length:220%_220%] animate-gradient" />
        <div className="absolute left-[10%] top-[9%] h-[22rem] w-[22rem] rounded-full bg-blue-500/22 blur-[115px] animate-pulse" />
        <div
          className="absolute right-[10%] top-[20%] h-[21rem] w-[21rem] rounded-full bg-cyan-500/18 blur-[110px] animate-pulse"
          style={{ animationDelay: '0.9s' }}
        />
        <div
          className="absolute bottom-[8%] left-[38%] h-[23rem] w-[23rem] rounded-full bg-sky-500/14 blur-[120px] animate-pulse"
          style={{ animationDelay: '1.8s' }}
        />
        <div className="absolute inset-0">
          {BACKGROUND_SPARKLES.map((sparkle, index) => (
            <span
              key={`sparkle-${index}`}
              className="absolute rounded-full bg-cyan-100 shadow-[0_0_14px_rgba(125,211,252,0.86)] animate-float"
              style={{
                left: sparkle.left,
                top: sparkle.top,
                width: `${sparkle.size}px`,
                height: `${sparkle.size}px`,
                opacity: sparkle.opacity,
                animationDelay: sparkle.delay,
                animationDuration: sparkle.duration,
              }}
            />
          ))}
        </div>
        <div className="absolute inset-0 opacity-45 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.02)_1px,transparent_1px)] bg-[size:96px_96px] [mask-image:radial-gradient(ellipse_82%_60%_at_50%_40%,#000_65%,transparent_100%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(15,23,42,0.2),rgba(2,6,23,0.75))]" />
      </div>

      {/* ── Sticky Nav ── */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-cyan-300/[0.07] bg-slate-950/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <LogoBadge className="origin-left scale-90" />
          {!isMobileApp && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrimaryHeaderCtaClick}
                data-analytics-skip="true"
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-gradient-to-r from-blue-600 to-cyan-500 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(6,182,212,0.25)] transition-all hover:shadow-[0_0_28px_rgba(6,182,212,0.45)]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {tryDemoButtonLabel}
              </button>
              <button
                type="button"
                onClick={handleAuthButtonClick}
                data-analytics-skip="true"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-500/60 bg-slate-900/55 px-3.5 py-2 text-xs font-semibold text-slate-100 transition-all hover:border-slate-300/70 hover:bg-slate-800/70"
              >
                {user ? 'Logout' : 'Login'}
              </button>
            </div>
          )}
        </div>
      </header>

      {/* ── Main ── */}
      <main className="relative z-10 flex flex-1 flex-col items-center px-4 pb-28 pt-28 sm:px-6 sm:pt-32">
        {oauthAppRedirectUrl ? (
          <section className="mb-6 w-full max-w-2xl rounded-2xl border border-cyan-300/20 bg-slate-900/75 p-4 text-center shadow-[0_20px_70px_rgba(8,47,73,0.35)] backdrop-blur">
            <p className="text-sm text-slate-200">Completing sign-in in the app.</p>
            <p className="mt-1 text-sm text-slate-400">
              If nothing opened automatically, use the button below.
            </p>
            <a
              href={oauthAppRedirectUrl}
              className="mt-4 inline-flex items-center justify-center rounded-xl border border-cyan-300/35 bg-cyan-500/15 px-4 py-2 text-sm font-semibold text-cyan-100 transition-all hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white"
            >
              Open app
            </a>
          </section>
        ) : null}
        {/* ── Hero ── */}
        <section
          className="animate-fade-in-up w-full max-w-4xl text-center"
          data-analytics-section="hero"
        >
          {/* Headline */}
          <h1 className="mb-5 text-5xl font-black leading-none tracking-[-0.04em] text-white sm:text-6xl lg:text-[5.5rem]">
            {t('webApp.marketing.hero.titlePrefix')}{' '}
            <span className="bg-gradient-to-r from-cyan-200 via-sky-200 to-blue-100 bg-clip-text text-transparent drop-shadow-[0_0_40px_rgba(56,189,248,0.5)]">
              {t('webApp.marketing.hero.titleHighlight')}
            </span>{' '}
            <span>
              {t('webApp.marketing.hero.titleSuffix')}
            </span>
          </h1>

          {/* Tagline */}
          <p className="mx-auto mb-10 max-w-lg text-base leading-relaxed text-slate-400 sm:text-lg">
            {t('webApp.marketing.hero.tagline')}
          </p>

          {/* CTAs */}
          {isMobileApp ? (
            <button
              type="button"
              onClick={() => openLoginDialog('marketing_hero')}
              data-analytics-skip="true"
              className="inline-flex w-full max-w-[280px] items-center justify-center gap-2 rounded-xl border border-cyan-300/35 bg-cyan-500/15 px-6 py-3 text-sm font-semibold text-cyan-100 transition-all hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white"
            >
              <Sparkles className="h-4 w-4" />
              <span>{t('webApp.loginToContinue')}</span>
            </button>
          ) : (
            <div className="flex flex-col items-center gap-4">
              <div className="flex flex-wrap items-center justify-center gap-3">
                {renderDesktopDownloadButtons('marketing_hero', false)}
              </div>
            </div>
          )}
        </section>

        {/* ── Product Showcase ── */}
        <section
          className="mt-20 w-full max-w-6xl"
          data-analytics-section="product_showcase"
          onMouseEnter={() => setIsShowcasePaused(true)}
          onMouseLeave={() => setIsShowcasePaused(false)}
        >
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-8">
            {/* Left: feature list */}
            <div className="flex shrink-0 flex-col lg:w-64 xl:w-72">
              {SHOWCASE_SLIDES.map((slide, index) => {
                const isActive = index === activeSlideIndex;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => setActiveSlideIndex(index)}
                    className={`group w-full rounded-xl border px-4 py-3 text-left transition-all duration-200 ${
                      isActive
                        ? 'border-cyan-400/20 bg-cyan-500/[0.07]'
                        : 'border-transparent hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <span
                        className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full transition-all duration-300 ${
                          isActive
                            ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]'
                            : 'bg-slate-700 group-hover:bg-slate-500'
                        }`}
                      />
                      <p
                        className={`text-sm leading-snug transition-colors duration-200 ${
                          isActive
                            ? 'font-semibold text-white'
                            : 'font-medium text-slate-500 group-hover:text-slate-400'
                        }`}
                      >
                        {isActive ? t(slide.titleKey) : t(slide.shortTitleKey)}
                      </p>
                    </div>
                    {isActive && (
                      <div className="ml-[18px] mt-2.5 h-[2px] overflow-hidden rounded-full bg-white/[0.07]">
                        <div
                          key={`progress-${activeSlideIndex}`}
                          className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400"
                          style={{
                            animation: 'progress-fill 5s linear forwards',
                            animationPlayState: isShowcasePaused ? 'paused' : 'running',
                          }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Right: screenshot */}
            <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-white/[0.08] shadow-[0_0_0_1px_rgba(56,189,248,0.04),0_30px_80px_-20px_rgba(6,182,212,0.15),0_40px_80px_-20px_rgba(0,0,0,0.6)]">
              <div className="relative aspect-[16/10] bg-slate-900/80">
                {isImageSlide(activeSlide) ? (
                  <img
                    key={activeSlide.id}
                    src={activeSlide.image}
                    alt={t(activeSlide.imageAltKey)}
                    className="h-full w-full transition-opacity duration-500"
                    style={{
                      objectFit: activeSlide.imageFit,
                      objectPosition: activeSlide.imagePosition,
                    }}
                    decoding="async"
                    fetchPriority={activeSlideIndex === 0 ? 'high' : 'auto'}
                    width={1600}
                    height={1000}
                    loading="eager"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(56,189,248,0.15),transparent_50%),radial-gradient(circle_at_80%_80%,rgba(14,165,233,0.12),transparent_50%),linear-gradient(135deg,rgba(15,23,42,0.98),rgba(2,6,23,0.99))] p-8 text-center">
                    <p className="text-2xl font-bold text-cyan-100">{t(activeSlide.textKey)}</p>
                  </div>
                )}
                <div className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-white/[0.05]" />
              </div>
            </div>
          </div>
        </section>

        {/* ── Features ── */}
        <section className="mt-28 w-full max-w-5xl" data-analytics-section="trust_features">
          <div className="mb-12 text-center">
            <h2 className="mb-3 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              {t('webApp.marketing.features.title')}
            </h2>
            <p className="text-sm text-slate-500 sm:text-base">
              {t('webApp.marketing.features.subtitle')}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {HERO_BENEFIT_KEYS.map((benefitKey, index) => (
              <div
                key={benefitKey}
                className="group rounded-2xl border border-white/[0.06] bg-white/[0.02] p-6 transition-all duration-200 hover:border-cyan-500/20 hover:bg-cyan-500/[0.03]"
              >
                <div className="mb-4 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/12 text-cyan-400 ring-1 ring-cyan-400/20">
                  {index === 0 && (
                    <svg
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4.5 w-4.5 h-[18px] w-[18px]"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 1.944A11.954 11.954 0 0 1 2.166 5C2.056 5.649 2 6.319 2 7c0 5.225 3.34 9.67 8 11.317C14.66 16.67 18 12.225 18 7c0-.682-.057-1.35-.166-2.001A11.954 11.954 0 0 1 10 1.944ZM11 14a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm0-7a1 1 0 1 0-2 0v3a1 1 0 1 0 2 0V7Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  )}
                  {index === 1 && (
                    <svg viewBox="0 0 20 20" fill="currentColor" className="h-[18px] w-[18px]">
                      <path
                        fillRule="evenodd"
                        d="M10 1a4.5 4.5 0 0 0-4.5 4.5V9H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-.5V5.5A4.5 4.5 0 0 0 10 1Zm3 8V5.5a3 3 0 1 0-6 0V9h6Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  )}
                  {index === 2 && (
                    <svg viewBox="0 0 20 20" fill="currentColor" className="h-[18px] w-[18px]">
                      <path d="M10 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.465 14.493a1.23 1.23 0 0 0 .41 1.412A9.957 9.957 0 0 0 10 18c2.31 0 4.438-.784 6.131-2.1.43-.333.604-.903.408-1.41a7.002 7.002 0 0 0-13.074.003Z" />
                    </svg>
                  )}
                </div>
                <p className="text-sm leading-relaxed text-slate-300">{t(benefitKey)}</p>
              </div>
            ))}
          </div>
        </section>

        <section
          className="mt-16 w-full max-w-5xl rounded-2xl border border-blue-400/20 bg-slate-900/45 p-6 sm:p-8"
          data-analytics-section="security_resources"
        >
          <h2 className="text-2xl font-semibold text-white">
            {t('webApp.marketing.securityResources.title')}
          </h2>
          <p className="mt-3 max-w-3xl text-blue-200/80">
            {t('webApp.marketing.securityResources.description')}
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Link
              to="/security"
              data-analytics-event="security_overview_click"
              data-analytics-label="security_resources_overview_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.overview.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.overview.description')}
              </p>
            </Link>
            <Link
              to="/blog/topic/secure-computer-agent"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_secure_agent_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.secureAgent.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.secureAgent.description')}
              </p>
            </Link>
            <Link
              to="/blog/topic/browser-automation-security"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_browser_terminal_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.browserTerminal.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.browserTerminal.description')}
              </p>
            </Link>
            <Link
              to="/blog/topic/enterprise-agent-governance"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_governance_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.enterpriseGovernance.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.enterpriseGovernance.description')}
              </p>
            </Link>
          </div>
        </section>

        <section
          id="upgrade-plan"
          className="mt-16 w-full max-w-5xl rounded-2xl border border-cyan-300/20 bg-slate-900/75 p-6 shadow-[0_20px_70px_rgba(8,47,73,0.35)] backdrop-blur sm:p-8"
          data-analytics-section="upgrade_plan"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-left">
              <h2 className="text-sm font-semibold text-cyan-100">Upgrade Plan</h2>
              <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-300">
                Move from the shared demo experience to company-grade security, private deployments,
                and enterprise support.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (isMobileApp) {
                  openLoginDialog('marketing_nav');
                  return;
                }
                openTryDemoModal();
              }}
              data-analytics-skip="true"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-cyan-400/50 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_0_20px_rgba(6,182,212,0.25)] transition-all hover:shadow-[0_0_28px_rgba(6,182,212,0.45)]"
            >
              <Sparkles className="h-4 w-4" />
              Upgrade Plan
            </button>
          </div>
        </section>
      </main>

      {isLoginDialogOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/72 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm overflow-visible rounded-[28px] border border-slate-600/95 bg-slate-900 shadow-[0_28px_80px_-20px_rgba(0,0,0,0.92)] ring-1 ring-black/45">
            <div className="border-b border-slate-800 bg-slate-900 px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-white">Remote Access</h2>
                  <p className="mt-1 text-sm text-slate-300">
                    Your company needs to be whitelisted to download the app and receive updates. If
                    it is not approved yet, request a trial instead.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeLoginDialog}
                  className="rounded-md border border-slate-700/80 px-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white"
                >
                  Close
                </button>
              </div>
            </div>
            <div className="space-y-3 bg-slate-900 px-5 py-4">
              <button
                type="button"
                onClick={() => {
                  void startLoginSignIn('google');
                }}
                disabled={loginAuthProvider !== null}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-slate-700/80 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 transition hover:bg-slate-100 disabled:opacity-60"
              >
                {loginAuthProvider === 'google' ? (
                  <div className="h-4 w-4 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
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
                className="flex w-full items-center justify-center gap-2 rounded-full border border-slate-700/80 bg-slate-950 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-black disabled:opacity-60"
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

              <button
                type="button"
                onClick={() => {
                  void startLoginSignIn('facebook');
                }}
                disabled={loginAuthProvider !== null}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-[#1d4ed8]/50 bg-[#1877F2] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#1669d8] disabled:opacity-60"
              >
                {loginAuthProvider === 'facebook' ? (
                  <div className="h-4 w-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                ) : (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="white"
                      d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.03 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.95.93-1.95 1.88v2.26h3.32l-.53 3.49h-2.79V24C19.61 23.1 24 18.1 24 12.07z"
                    />
                  </svg>
                )}
                <span>Continue with Facebook</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  void startLoginSignIn('x');
                }}
                disabled={loginAuthProvider !== null}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-zinc-700 bg-black px-4 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-900 disabled:opacity-60"
              >
                {loginAuthProvider === 'x' ? (
                  <div className="h-4 w-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                ) : (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M18.244 2H21l-6.56 7.497L22.157 22h-6.042l-4.73-6.18L5.98 22H3.22l7.016-8.017L2 2h6.195l4.276 5.593L18.244 2zm-2.12 18h1.527L7.37 3.895H5.73L16.124 20z"
                    />
                  </svg>
                )}
                <span>Continue with X</span>
              </button>

              <div className="rounded-2xl border border-slate-700/70 bg-slate-950/45 p-4">
                <p className="text-sm leading-relaxed text-slate-300">
                  Only approved company accounts can download the app and get updates.
                </p>
                <button
                  type="button"
                  onClick={openRequestTrialFlow}
                  className="mt-3 inline-flex w-full items-center justify-center rounded-lg border border-cyan-300/60 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-95"
                >
                  Request a trial
                </button>
              </div>

              {loginAuthError && <p className="text-sm text-rose-300">{loginAuthError}</p>}
            </div>
          </div>
        </div>
      )}

      {isDemoModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-cyan-400/30 bg-slate-900/95 p-5 shadow-[0_0_40px_rgba(6,182,212,0.2)]">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                {demoModalMode === 'login' && (
                  <>
                    {isWorkspaceVanityHost() ? (
                      <div className="flex items-center gap-3">
                        {vanityWorkspaceLogoUrl ? (
                          <img
                            src={vanityWorkspaceLogoUrl}
                            alt={
                              vanityWorkspaceBootstrap?.companyName ||
                              vanityWorkspaceDisplayName ||
                              'Company logo'
                            }
                            className="h-10 w-10 rounded-lg border border-slate-700/70 bg-white/95 object-contain p-1"
                          />
                        ) : null}
                        <div>
                          <h2 className="text-lg font-semibold text-white">Email Verification</h2>
                          <p className="mt-1 text-sm text-slate-300">
                            {vanityWorkspaceEmailPromptText}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <>
                        <h2 className="text-lg font-semibold text-white">Remote Access</h2>
                        <p className="mt-1 text-sm text-slate-300">
                          Use your company email to access the app.
                        </p>
                      </>
                    )}
                  </>
                )}
                {demoModalMode === 'ineligible' && (
                  <>
                    <h2 className="text-lg font-semibold text-white">
                      Your company is not whitelisted yet.
                    </h2>
                    <p className="mt-1 text-sm text-slate-300">
                      Request a trial and we will follow up.
                    </p>
                  </>
                )}
                {demoModalMode === 'request' && (
                  <>
                    <h2 className="text-lg font-semibold text-white">Request a Trial</h2>
                    <p className="mt-1 text-sm text-slate-300">
                      Share your email and we will follow up to get your company approved.
                    </p>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={closeDemoModal}
                disabled={isDemoRequestSubmitting || isTryDemoEmailSubmitting}
                className="rounded-md border border-slate-600/70 px-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
              >
                Close
              </button>
            </div>

            {demoModalMode === 'login' && (
              <div className="space-y-3">
                <div className="space-y-3 rounded-xl border border-slate-700/60 bg-slate-950/45 p-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="try-demo-email"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Work email
                    </label>
                    <input
                      id="try-demo-email"
                      type="email"
                      autoComplete="email"
                      value={demoEmail}
                      onChange={event => setDemoEmail(event.target.value)}
                      disabled={isTryDemoEmailSubmitting}
                      className="w-full rounded-lg border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none transition-colors focus:border-cyan-400"
                      placeholder={
                        isWorkspaceVanityHost()
                          ? vanityWorkspaceEmailPlaceholder
                          : 'allen@aglit.ai'
                      }
                    />
                  </div>
                  {tryDemoEmailStep === 'code-sent' && (
                    <div className="space-y-1">
                      <label
                        htmlFor="try-demo-email-code"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Verification code
                      </label>
                      <input
                        id="try-demo-email-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={tryDemoEmailCode}
                        onChange={event => setTryDemoEmailCode(event.target.value)}
                        disabled={isTryDemoEmailSubmitting}
                        className="w-full rounded-lg border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none transition-colors focus:border-cyan-400"
                        placeholder="Enter code"
                      />
                    </div>
                  )}
                  {tryDemoEligibilityState === 'checking' && (
                    <p className="text-sm text-cyan-200">Checking company eligibility...</p>
                  )}
                  {tryDemoEmailError && (
                    <p className="text-sm text-rose-300">{tryDemoEmailError}</p>
                  )}
                  {tryDemoEmailSuccess && (
                    <p className="text-sm text-emerald-300">{tryDemoEmailSuccess}</p>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void handleTryDemoEmailRequest();
                      }}
                      disabled={isTryDemoEmailSubmitting}
                      className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-cyan-300/50 bg-slate-900 px-4 text-sm font-semibold text-cyan-100 transition-opacity hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isTryDemoEmailSubmitting && tryDemoEmailStep === 'idle'
                        ? 'Sending...'
                        : tryDemoEmailStep === 'code-sent'
                          ? 'Resend code'
                          : isWorkspaceVanityHost()
                            ? 'Continue with email'
                            : 'Try with email'}
                    </button>
                    {tryDemoEmailStep === 'code-sent' && (
                      <button
                        type="button"
                        onClick={() => {
                          void handleTryDemoEmailVerify();
                        }}
                        disabled={isTryDemoEmailSubmitting}
                        className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-cyan-300/60 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {isTryDemoEmailSubmitting ? 'Verifying...' : 'Verify code'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {demoModalMode === 'ineligible' && (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={openRequestDemoFlow}
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-cyan-300/60 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95"
                >
                  Request a trial
                </button>
              </div>
            )}

            {demoModalMode === 'request' && (
              <form onSubmit={handleDemoRequestSubmit} className="space-y-3">
                <label
                  htmlFor="demo-request-email"
                  className="block text-xs font-medium text-slate-300"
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
                  className="w-full rounded-lg border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none transition-colors focus:border-cyan-400"
                  placeholder="allen@aglit.ai"
                  required
                />

                {demoRequestRequiresQualification && (
                  <>
                    <div>
                      <label
                        htmlFor="demo-request-budget"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Max annual commitment (USD)
                      </label>
                      <input
                        id="demo-request-budget"
                        type="number"
                        min="1"
                        inputMode="numeric"
                        value={demoBudgetInput}
                        onChange={event => setDemoBudgetInput(event.target.value)}
                        disabled={isDemoRequestSubmitting}
                        className="mt-1 w-full rounded-lg border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none transition-colors focus:border-cyan-400"
                        placeholder="25000"
                        required
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="demo-request-computers"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Number of computers
                      </label>
                      <input
                        id="demo-request-computers"
                        type="number"
                        min="1"
                        inputMode="numeric"
                        value={demoComputerCountInput}
                        onChange={event => setDemoComputerCountInput(event.target.value)}
                        disabled={isDemoRequestSubmitting}
                        className="mt-1 w-full rounded-lg border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none transition-colors focus:border-cyan-400"
                        placeholder="50"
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
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-cyan-300/60 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-70"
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
