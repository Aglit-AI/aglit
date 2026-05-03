import { type ComponentProps, Suspense, lazy, useEffect, useMemo } from 'react';
import { Route, BrowserRouter as Router, Routes, useLocation } from 'react-router-dom';

import { CookieConsentBanner } from './components/CookieConsentBanner';
import { SeoHead } from './components/SeoHead';
import { BLOG_POSTS, BLOG_POSTS_BY_SLUG, BLOG_TOPICS_BY_SLUG } from './content/blogPosts';
import { useTypedTranslation } from './i18n';
import { webPublicApiClient } from './lib/publicApiClient';
import { HomePage } from './pages/HomePage';
import { initAnalytics, trackPageView } from './utils/analytics';
import {
  buildAlternateLanguageLinks,
  buildOgAlternateLocales,
  resolveSeoLocale,
  withLanguageQueryParam,
} from './utils/seoLocalization';

const BlogIndexPage = lazy(() =>
  import('./pages/BlogIndexPage').then(module => ({ default: module.BlogIndexPage }))
);
const BlogPostPage = lazy(() =>
  import('./pages/BlogPostPage').then(module => ({ default: module.BlogPostPage }))
);
const BlogTopicPage = lazy(() =>
  import('./pages/BlogTopicPage').then(module => ({ default: module.BlogTopicPage }))
);
const PrivacyPolicyPage = lazy(() =>
  import('./pages/PrivacyPolicyPage').then(module => ({ default: module.PrivacyPolicyPage }))
);
const SecurityOverviewPage = lazy(() =>
  import('./pages/SecurityOverviewPage').then(module => ({
    default: module.SecurityOverviewPage,
  }))
);
const TermsOfServicePage = lazy(() =>
  import('./pages/TermsOfServicePage').then(module => ({ default: module.TermsOfServicePage }))
);
const SubscriptionCancelledPage = lazy(() => import('./pages/SubscriptionCancelledPage'));
const SubscriptionSuccessPage = lazy(() => import('./pages/SubscriptionSuccessPage'));

const HOME_DESCRIPTION =
  'Let your computer work for you with Aglit AI, a secure computer agent that automates browser, app, and terminal workflows with explicit approvals, scoped permissions, and local-first control.';
const HOME_CANONICAL_URL = 'https://aglit.ai/';
const HOME_OG_IMAGE = 'https://aglit.ai/logo.png';
const APP_CANONICAL_BASE_URL = 'https://app.aglit.ai';
const BLOG_CANONICAL_BASE_URL = 'https://aglit.ai/blog';
const INDEX_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const APP_NOINDEX_ROBOTS =
  'noindex, nofollow, noarchive, nosnippet, noimageindex, max-image-preview:none, max-snippet:0, max-video-preview:0';
const XAI_PUBLIC_WORKSPACE_IDS = new Set(['aglref_46fb942c6f30c888a746928b04a33b7a']);
const XAI_PUBLIC_ICON_PATH = '/xai-logo.ico';
const XAI_PUBLIC_OG_IMAGE_PATH = '/xai-logo.png';
const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0']);

type CompanyMembershipRow = {
  scopeType?: 'company' | 'organization' | 'team';
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

type ScopedDeviceRecord = {
  deviceId?: string;
  enabled?: boolean;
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
  targetType: 'physical_device';
  deviceId?: string | null;
  backingType?: 'host_machine' | 'persistent_vm' | null;
  scopeType?: 'company' | 'organization' | 'team' | null;
  scopeId?: string | null;
  workspaceId?: string | null;
  hostId?: string | null;
  vmExternalId?: string | null;
  state?: string | null;
  connectionInfo?: {
    protocol?: string | null;
    url?: string | null;
    token?: string | null;
    expiresAt?: string | null;
    agentApiBaseUrl?: string | null;
  } | null;
};

type RemoteWorkspaceReferencesPayload = {
  references?: Array<{
    id?: string;
    slug?: string;
    source?: string;
  }>;
};

const isPersistentVmBackedDeviceTarget = (
  target: WorkspaceRoutingTargetPayload | null | undefined
): target is WorkspaceRoutingTargetPayload =>
  target?.targetType === 'physical_device' && target?.backingType === 'persistent_vm';

type WorkspaceBrandingConfig = {
  brandName: string;
  title: string;
  description: string;
  siteName: string;
  iconPath: string;
  ogImagePath: string;
};

type CanonicalWorkspaceRoute = {
  deviceId: string | null;
  workspaceId: string | null;
};

const XAI_BRANDING: WorkspaceBrandingConfig = {
  brandName: 'xAI',
  title: 'xAI Workspace | Secure Computer Agent Workspace',
  description:
    'Access the xAI workspace in Aglit AI with secure computer-agent workflows, scoped permissions, and local-first control.',
  siteName: 'xAI Workspace',
  iconPath: XAI_PUBLIC_ICON_PATH,
  ogImagePath: XAI_PUBLIC_OG_IMAGE_PATH,
};

const normalizeLookupToken = (value: string | null | undefined): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
};

const decodePathSegment = (value: string | undefined): string | null => {
  if (!value) {
    return null;
  }
  try {
    const decoded = decodeURIComponent(value).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
};

const getCanonicalWorkspaceRouteFromPath = (pathname: string): CanonicalWorkspaceRoute | null => {
  const match = pathname.match(/^\/devices\/([^/]+)\/workspaces\/([^/]+)(?:\/.*)?$/);
  if (!match) {
    return null;
  }
  return {
    deviceId: decodePathSegment(match[1]),
    workspaceId: decodePathSegment(match[2]),
  };
};

const buildCanonicalWorkspacePath = (deviceId: string, workspaceId: string): string =>
  `/devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(workspaceId)}`;

const getHostnameCompanyToken = (hostname: string): string => {
  const normalizedHostname = hostname.trim().toLowerCase();
  const firstLabel = normalizedHostname.split('.')[0] ?? '';
  return normalizeLookupToken(firstLabel);
};

const getCompanyIdMatchTokens = (companyId: string | null | undefined): string[] => {
  if (typeof companyId !== 'string' || companyId.trim().length === 0) {
    return [];
  }
  const trimmed = companyId.trim().toLowerCase();
  const firstLabel = trimmed.split('.')[0] ?? '';
  return Array.from(
    new Set([normalizeLookupToken(trimmed), normalizeLookupToken(firstLabel)])
  ).filter(Boolean);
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

const resolvePreferredScopedDeviceId = async (
  preferredRole: CompanyMembershipRow | null
): Promise<string> => {
  if (!preferredRole) {
    return '';
  }

  const scopeId =
    preferredRole.teamId?.trim() ||
    preferredRole.organizationId?.trim() ||
    preferredRole.companyId?.trim() ||
    '';
  if (!scopeId) {
    return '';
  }

  const payload = (await webPublicApiClient.invoke('/users/me/devices/scoped/scope', {
    scopeType:
      preferredRole.scopeType === 'company' ||
      preferredRole.scopeType === 'organization' ||
      preferredRole.scopeType === 'team'
        ? preferredRole.scopeType
        : preferredRole.teamId?.trim()
          ? 'team'
          : preferredRole.organizationId?.trim()
            ? 'organization'
            : 'company',
    ...(preferredRole.companyId?.trim() ? { companyId: preferredRole.companyId.trim() } : {}),
    ...(preferredRole.organizationId?.trim()
      ? { organizationId: preferredRole.organizationId.trim() }
      : {}),
    ...(preferredRole.teamId?.trim() ? { teamId: preferredRole.teamId.trim() } : {}),
    scopeId,
  })) as { devices?: ScopedDeviceRecord[] };

  const devices = Array.isArray(payload.devices) ? payload.devices : [];
  const enabledDevices = devices.filter(device => device.enabled !== false);
  if (enabledDevices.length !== 1) {
    return '';
  }
  return typeof enabledDevices[0]?.deviceId === 'string' ? enabledDevices[0].deviceId.trim() : '';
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
    '/remote-access/workspaces/api/system/package-resources/references',
    window.location.origin
  );
  if (LOCAL_DEV_HOSTNAMES.has(window.location.hostname)) {
    url.searchParams.set('deviceId', normalizedDeviceId);
  }
  url.searchParams.set('includeInternal', '1');
  const normalizedCompanyId = companyId?.trim().toLowerCase() || '';
  if (normalizedCompanyId) {
    url.searchParams.set('companyId', normalizedCompanyId);
  }

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
  });
  if (!response.ok) {
    return [];
  }

  const payload = (await response.json()) as RemoteWorkspaceReferencesPayload;
  return Array.isArray(payload.references) ? payload.references : [];
};

const selectPreferredRoleForVanityHost = (
  roles: CompanyMembershipRow[],
  hostname: string
): CompanyMembershipRow | null => {
  const vanityToken = getHostnameCompanyToken(hostname);
  if (!vanityToken) {
    return null;
  }

  const matchedRoles = roles.filter(role =>
    getCompanyIdMatchTokens(role.companyId).includes(vanityToken)
  );
  if (matchedRoles.length === 0) {
    return null;
  }

  return (
    matchedRoles.find(role => typeof role.teamId === 'string' && role.teamId.trim().length > 0) ??
    matchedRoles.find(
      role => typeof role.organizationId === 'string' && role.organizationId.trim().length > 0
    ) ??
    matchedRoles.find(
      role => typeof role.companyId === 'string' && role.companyId.trim().length > 0
    ) ??
    null
  );
};

const resolveVanityWorkspaceTarget = async (locationLike: {
  pathname: string;
  search: string;
}): Promise<string | null> => {
  if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
    return null;
  }

  const params = new URLSearchParams(locationLike.search);
  if (params.get('workspaceId')?.trim() && params.get('deviceId')?.trim()) {
    return null;
  }

  let rolesPayload: { roles?: CompanyMembershipRow[] };
  try {
    rolesPayload = (await webPublicApiClient.invoke('/companies/me/roles', {})) as {
      roles?: CompanyMembershipRow[];
    };
  } catch {
    return null;
  }

  const roles = Array.isArray(rolesPayload.roles) ? rolesPayload.roles : [];
  const preferredRole = selectPreferredRoleForVanityHost(roles, window.location.hostname);
  if (!preferredRole) {
    return null;
  }

  const requestedWorkspaceId =
    new URLSearchParams(locationLike.search).get('workspaceId')?.trim() || '';

  const buildWorkspaceTargetUrl = (
    resolvedDeviceId: string,
    resolvedWorkspaceId: string
  ): string => {
    const targetUrl = new URL(
      buildCanonicalWorkspacePath(resolvedDeviceId, resolvedWorkspaceId),
      window.location.origin
    );
    const nextParams = new URLSearchParams(locationLike.search);
    nextParams.delete('workspaceId');
    nextParams.delete('deviceId');
    targetUrl.search = nextParams.toString();
    return targetUrl.toString();
  };

  let effectivePayload: EffectiveAglitsPayload = {};
  try {
    effectivePayload = (await webPublicApiClient.invoke('/users/me/workspaces', {
      ...(preferredRole.companyId?.trim() ? { companyId: preferredRole.companyId.trim() } : {}),
      ...(preferredRole.organizationId?.trim()
        ? { organizationId: preferredRole.organizationId.trim() }
        : {}),
      ...(preferredRole.teamId?.trim() ? { teamId: preferredRole.teamId.trim() } : {}),
      ...(requestedWorkspaceId ? { workspaceId: requestedWorkspaceId } : {}),
    })) as EffectiveAglitsPayload;
  } catch {
    return null;
  }

  const preferredWorkspaceId =
    requestedWorkspaceId ||
    selectPreferredWorkspaceReference(effectivePayload.effectiveReferences || [])?.id?.trim() ||
    '';

  if (
    preferredWorkspaceId &&
    !requestedWorkspaceId &&
    !isPersistentVmBackedDeviceTarget(effectivePayload.routingTarget)
  ) {
    try {
      effectivePayload = (await webPublicApiClient.invoke('/users/me/workspaces', {
        ...(preferredRole.companyId?.trim() ? { companyId: preferredRole.companyId.trim() } : {}),
        ...(preferredRole.organizationId?.trim()
          ? { organizationId: preferredRole.organizationId.trim() }
          : {}),
        ...(preferredRole.teamId?.trim() ? { teamId: preferredRole.teamId.trim() } : {}),
        workspaceId: preferredWorkspaceId,
      })) as EffectiveAglitsPayload;
    } catch {
      return null;
    }
  }

  if (isPersistentVmBackedDeviceTarget(effectivePayload.routingTarget)) {
    const companyId = preferredRole.companyId?.trim();
    if (!companyId) {
      return null;
    }
    try {
      const ensurePayload = (await webPublicApiClient.invoke(
        '/users/me/workspaces/persistent-device/ensure' as never,
        {
          scopeType: 'company',
          scopeId: companyId,
          ...(preferredWorkspaceId ? { workspaceId: preferredWorkspaceId } : {}),
        } as never
      )) as {
        workspace?: { workspaceId?: string };
        routingTarget?: WorkspaceRoutingTargetPayload;
      };
      const effectiveRoutingTarget = isPersistentVmBackedDeviceTarget(ensurePayload.routingTarget)
        ? ensurePayload.routingTarget
        : null;
      const deviceId = effectiveRoutingTarget?.deviceId?.trim() || '';
      if (!deviceId || !preferredWorkspaceId) {
        return null;
      }
      return buildWorkspaceTargetUrl(deviceId, preferredWorkspaceId);
    } catch {
      return null;
    }
  }

  const deviceId =
    (typeof effectivePayload.deviceId === 'string' ? effectivePayload.deviceId.trim() : '') ||
    (await resolvePreferredScopedDeviceId(preferredRole));
  if (!deviceId) {
    return null;
  }

  const references = effectivePayload.effectiveReferences?.length
    ? effectivePayload.effectiveReferences
    : await loadRemoteWorkspaceReferences(deviceId, preferredRole.companyId?.trim() || null);
  const workspaceId =
    preferredWorkspaceId || selectPreferredWorkspaceReference(references)?.id?.trim() || '';
  if (!workspaceId) {
    return null;
  }

  const targetUrl = buildWorkspaceTargetUrl(deviceId, workspaceId);
  const currentUrl = `${window.location.origin}${locationLike.pathname}${locationLike.search}`;
  return targetUrl.toString() === currentUrl ? null : targetUrl.toString();
};

const HOME_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      name: 'Aglit AI Inc.',
      url: 'https://aglit.ai',
      logo: 'https://aglit.ai/logo.png',
      sameAs: ['https://github.com/Aglit-AI', 'https://x.com/aglitai'],
    },
    {
      '@type': 'WebSite',
      name: 'Aglit AI',
      url: 'https://aglit.ai/',
      description: HOME_DESCRIPTION,
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Aglit AI',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'macOS, Windows, Linux',
      description: HOME_DESCRIPTION,
      url: 'https://aglit.ai/',
      downloadUrl: 'https://aglit.ai/',
      publisher: {
        '@type': 'Organization',
        name: 'Aglit AI Inc.',
      },
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    },
    {
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'What is Aglit AI?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Aglit AI is a secure computer agent that can operate your browser, apps, and terminal with explicit approvals.',
          },
        },
        {
          '@type': 'Question',
          name: 'How does Aglit AI keep agent actions secure?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Aglit AI uses approval gates for sensitive actions, scoped access boundaries, and local-first controls so users stay in command.',
          },
        },
      ],
    },
  ],
};

const resolveAppCanonicalUrl = (pathname: string): string => {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${APP_CANONICAL_BASE_URL}${normalizedPath}`;
};

const BLOG_INDEX_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@type': 'Blog',
  name: 'Aglit AI Blog',
  url: BLOG_CANONICAL_BASE_URL,
  description:
    'Practical guides on secure computer agents, automation guardrails, and operating AI systems safely.',
  blogPost: BLOG_POSTS.map(post => ({
    '@type': 'BlogPosting',
    headline: post.title,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    url: `${BLOG_CANONICAL_BASE_URL}/${post.slug}`,
  })),
};

const APP_ROUTE_FALLBACK = <div className="min-h-screen app-background" aria-hidden="true" />;

type LocalizedSeoHeadProps = ComponentProps<typeof SeoHead> & { canonicalUrl: string };

function LocalizedSeoHead({ canonicalUrl, ...props }: LocalizedSeoHeadProps) {
  const { i18n } = useTypedTranslation();
  const seoLocale = useMemo(
    () => resolveSeoLocale(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage]
  );

  return (
    <SeoHead
      {...props}
      canonicalUrl={withLanguageQueryParam(canonicalUrl, seoLocale.languageCode)}
      alternateLinks={buildAlternateLanguageLinks(canonicalUrl)}
      locale={seoLocale.htmlLang}
      ogLocale={seoLocale.ogLocale}
      ogAlternateLocales={buildOgAlternateLocales(seoLocale.languageCode)}
    />
  );
}

const isAppHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const { hostname, port } = window.location;
  if (hostname === 'app.aglit.ai' || hostname.startsWith('app.')) {
    return true;
  }
  return (hostname === 'localhost' || hostname === '127.0.0.1') && port === '6173';
};

const resolveLocalDesktopRuntimeOrigin = (): string => {
  if (typeof window === 'undefined') {
    return 'http://127.0.0.1:5174';
  }
  const hostname = (window.location.hostname || '127.0.0.1').trim() || '127.0.0.1';
  return `http://${hostname}:5174`;
};

const isWorkspaceVanityHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const { hostname } = window.location;
  const normalizedHostname = hostname.trim().toLowerCase();
  if (!normalizedHostname) {
    return false;
  }
  if (normalizedHostname.endsWith('.localhost')) {
    return true;
  }
  if (
    normalizedHostname === 'aglit.ai' ||
    normalizedHostname === 'www.aglit.ai' ||
    normalizedHostname === 'app.aglit.ai' ||
    normalizedHostname.startsWith('app.')
  ) {
    return false;
  }
  return normalizedHostname.endsWith('.aglit.ai');
};

const shouldRenderVanityHomePage = (): boolean => {
  if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
    return false;
  }

  const params = new URLSearchParams(window.location.search);
  return params.get('login') === '1';
};

const resolveWorkspaceRuntimeBridgeOrigin = (): string => {
  if (typeof window === 'undefined') {
    return APP_CANONICAL_BASE_URL;
  }
  if (LOCAL_DEV_HOSTNAMES.has((window.location.hostname || '').trim().toLowerCase())) {
    return resolveLocalDesktopRuntimeOrigin();
  }
  if (isAppHost() || isWorkspaceVanityHost()) {
    return window.location.origin;
  }
  return APP_CANONICAL_BASE_URL;
};

const resolveCurrentOrigin = (): string =>
  typeof window !== 'undefined' ? window.location.origin : APP_CANONICAL_BASE_URL;

const VANITY_LOGIN_REDIRECT_GUARD_KEY = 'aglit_vanity_login_redirect_guard';

const readVanityLoginRedirectGuard = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.sessionStorage.getItem(VANITY_LOGIN_REDIRECT_GUARD_KEY);
  } catch {
    return null;
  }
};

const writeVanityLoginRedirectGuard = (value: string | null): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (!value) {
      window.sessionStorage.removeItem(VANITY_LOGIN_REDIRECT_GUARD_KEY);
      return;
    }
    window.sessionStorage.setItem(VANITY_LOGIN_REDIRECT_GUARD_KEY, value);
  } catch {
    // Ignore storage failures.
  }
};

const resolveWorkspaceBrandAssetUrl = (path: string): string => `${resolveCurrentOrigin()}${path}`;

const resolveWorkspaceScopedBranding = (): WorkspaceBrandingConfig | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const hostname = (window.location.hostname || '').trim().toLowerCase();
  if (hostname === 'xai.aglit.ai' || hostname === 'xai.localhost') {
    return XAI_BRANDING;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const workspaceId = params.get('workspaceId')?.trim();
    if (workspaceId && XAI_PUBLIC_WORKSPACE_IDS.has(workspaceId)) {
      return XAI_BRANDING;
    }
  } catch {
    return null;
  }

  return null;
};

const resolveCurrentCanonicalUrl = (pathname: string, search: string): string => {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${resolveCurrentOrigin()}${normalizedPath}${search || ''}`;
};

function AnalyticsListener() {
  const location = useLocation();

  useEffect(() => {
    if (!initAnalytics()) {
      return;
    }
    trackPageView(`${location.pathname}${location.search}`);
  }, [location]);

  return null;
}

function WorkspaceRuntimeBridge() {
  const location = useLocation();

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const canonicalRoute = getCanonicalWorkspaceRouteFromPath(location.pathname);
    const match = location.pathname.match(/^\/workspaces\/([^/?#]+)/);
    const params = new URLSearchParams(location.search);
    let workspaceIdFromPath: string | null = null;
    if (match?.[1]) {
      try {
        workspaceIdFromPath = decodeURIComponent(match[1]);
      } catch {
        workspaceIdFromPath = match[1];
      }
    }
    const workspaceId =
      params.get('workspaceId')?.trim() ||
      canonicalRoute?.workspaceId?.trim() ||
      workspaceIdFromPath?.trim() ||
      undefined;
    const deviceId =
      params.get('deviceId')?.trim() || canonicalRoute?.deviceId?.trim() || undefined;

    if (workspaceId) {
      params.set('workspaceId', workspaceId);
    }
    if (deviceId) {
      params.set('deviceId', deviceId);
    }

    if (!workspaceId || !deviceId) {
      void resolveVanityWorkspaceTarget(location).then(targetUrl => {
        if (targetUrl) {
          writeVanityLoginRedirectGuard(null);
          window.location.replace(targetUrl);
          return;
        }
        const loginUrl = buildVanityWorkspaceLoginRedirectUrl(location);
        if (loginUrl) {
          window.location.replace(loginUrl);
        }
      });
      return;
    }

    const targetPath = location.pathname.startsWith('/remote-access/workspaces')
      ? location.pathname
      : '/remote-access/workspaces';
    const query = params.toString();
    const targetOrigin = resolveWorkspaceRuntimeBridgeOrigin();
    const targetUrl = `${targetOrigin}${targetPath}${query ? `?${query}` : ''}`;
    const currentUrl = `${window.location.origin}${location.pathname}${location.search}`;
    if (currentUrl !== targetUrl) {
      window.location.replace(targetUrl);
    }
  }, [location.pathname, location.search]);

  return <div className="min-h-screen app-background" aria-hidden="true" />;
}

function VanityWorkspaceBootstrap() {
  const location = useLocation();

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (!isWorkspaceVanityHost()) {
      return;
    }

    void resolveVanityWorkspaceTarget(location).then(targetUrl => {
      if (targetUrl) {
        writeVanityLoginRedirectGuard(null);
        window.location.replace(targetUrl);
        return;
      }
      const loginUrl = buildVanityWorkspaceLoginRedirectUrl(location);
      if (loginUrl) {
        window.location.replace(loginUrl);
      }
    });
  }, [location]);

  return <div className="min-h-screen app-background" aria-hidden="true" />;
}

function buildVanityWorkspaceLoginRedirectUrl(location: {
  pathname: string;
  search: string;
  hash?: string;
}): string | null {
  if (typeof window === 'undefined' || !isWorkspaceVanityHost()) {
    return null;
  }

  const currentUrl = new URL(
    `${location.pathname}${location.search}${location.hash ?? ''}`,
    window.location.origin
  );
  const guardValue = `${currentUrl.pathname}${currentUrl.search}`;
  const isAlreadyOnVanityLoginRoute =
    currentUrl.pathname === '/' && currentUrl.search.includes('login=1');
  if (isAlreadyOnVanityLoginRoute && readVanityLoginRedirectGuard() === guardValue) {
    return null;
  }
  writeVanityLoginRedirectGuard(guardValue);
  const loginUrl = new URL('/', window.location.origin);
  loginUrl.searchParams.set('redirectTo', currentUrl.toString());
  loginUrl.searchParams.set('login', '1');
  return loginUrl.toString();
}

function SeoListener() {
  const { t } = useTypedTranslation();
  const location = useLocation();
  const path = location.pathname || '/';
  const workspaceBranding = resolveWorkspaceScopedBranding();

  if (workspaceBranding && (isAppHost() || isWorkspaceVanityHost())) {
    return (
      <LocalizedSeoHead
        title={workspaceBranding.title}
        description={workspaceBranding.description}
        canonicalUrl={resolveCurrentCanonicalUrl(path, location.search)}
        robots={APP_NOINDEX_ROBOTS}
        siteName={workspaceBranding.siteName}
        ogImage={resolveWorkspaceBrandAssetUrl(workspaceBranding.ogImagePath)}
        ogImageAlt={`${workspaceBranding.brandName} logo`}
        iconHref={resolveWorkspaceBrandAssetUrl(workspaceBranding.iconPath)}
        appleTouchIconHref={resolveWorkspaceBrandAssetUrl(workspaceBranding.iconPath)}
      />
    );
  }

  if (isAppHost()) {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.app.title')}
        description={t('webApp.seo.app.description')}
        canonicalUrl={resolveAppCanonicalUrl(path)}
        robots={APP_NOINDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.app.ogImageAlt')}
      />
    );
  }

  if (path === '/privacy') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.privacy.title')}
        description={t('webApp.seo.privacy.description')}
        canonicalUrl="https://aglit.ai/privacy"
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.privacy.ogImageAlt')}
      />
    );
  }

  if (path === '/terms') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.terms.title')}
        description={t('webApp.seo.terms.description')}
        canonicalUrl="https://aglit.ai/terms"
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.terms.ogImageAlt')}
      />
    );
  }

  if (path === '/security') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.security.title')}
        description={t('webApp.seo.security.description')}
        canonicalUrl="https://aglit.ai/security"
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.security.ogImageAlt')}
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: t('webApp.seo.security.pageName'),
          description: t('webApp.seo.security.pageDescription'),
          url: 'https://aglit.ai/security',
        }}
      />
    );
  }

  if (path === '/blog') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.blog.title')}
        description={t('webApp.seo.blog.description')}
        canonicalUrl={BLOG_CANONICAL_BASE_URL}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.blog.ogImageAlt')}
        structuredData={BLOG_INDEX_STRUCTURED_DATA}
      />
    );
  }

  if (path.startsWith('/blog/topic/')) {
    const encodedTopicSlug = path.replace('/blog/topic/', '').replace(/\/+$/, '');
    let topicSlug = encodedTopicSlug;
    try {
      topicSlug = decodeURIComponent(encodedTopicSlug);
    } catch {
      // Keep raw topic slug if decoding fails.
    }

    const topic = BLOG_TOPICS_BY_SLUG[topicSlug];
    if (!topic) {
      return (
        <LocalizedSeoHead
          title={t('webApp.seo.blog.topicNotFoundTitle')}
          description={t('webApp.seo.blog.topicNotFoundDescription')}
          canonicalUrl={BLOG_CANONICAL_BASE_URL}
          robots={APP_NOINDEX_ROBOTS}
          ogImage={HOME_OG_IMAGE}
        />
      );
    }

    const topicCanonicalUrl = `${BLOG_CANONICAL_BASE_URL}/topic/${topic.slug}`;
    const topicPosts = BLOG_POSTS.filter(post => post.topic === topic.slug);
    return (
      <LocalizedSeoHead
        title={`${topic.title} | Aglit AI Blog`}
        description={topic.description}
        canonicalUrl={topicCanonicalUrl}
        keywords={topic.keywords}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={topic.title}
        structuredData={{
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'CollectionPage',
              name: topic.title,
              description: topic.description,
              url: topicCanonicalUrl,
              mainEntity: {
                '@type': 'ItemList',
                itemListElement: topicPosts.map((post, index) => ({
                  '@type': 'ListItem',
                  position: index + 1,
                  url: `${BLOG_CANONICAL_BASE_URL}/${post.slug}`,
                  name: post.title,
                })),
              },
            },
          ],
        }}
      />
    );
  }

  if (path.startsWith('/blog/')) {
    const encodedSlug = path.replace('/blog/', '').replace(/\/+$/, '');
    let slug = encodedSlug;
    try {
      slug = decodeURIComponent(encodedSlug);
    } catch {
      // Keep raw slug if decoding fails.
    }
    const post = BLOG_POSTS_BY_SLUG[slug];

    if (!post) {
      return (
        <LocalizedSeoHead
          title={t('webApp.seo.blog.articleNotFoundTitle')}
          description={t('webApp.seo.blog.articleNotFoundDescription')}
          canonicalUrl={BLOG_CANONICAL_BASE_URL}
          robots="noindex, nofollow"
          ogImage={HOME_OG_IMAGE}
        />
      );
    }

    const canonicalUrl = `${BLOG_CANONICAL_BASE_URL}/${post.slug}`;
    return (
      <LocalizedSeoHead
        title={`${post.title} | Aglit AI Blog`}
        description={post.description}
        canonicalUrl={canonicalUrl}
        keywords={post.targetKeywords.join(', ')}
        robots={INDEX_ROBOTS}
        ogType="article"
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={post.title}
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: post.title,
          description: post.description,
          datePublished: post.publishedAt,
          dateModified: post.updatedAt,
          author: {
            '@type': 'Organization',
            name: 'Aglit AI',
          },
          publisher: {
            '@type': 'Organization',
            name: 'Aglit AI Inc.',
            logo: {
              '@type': 'ImageObject',
              url: HOME_OG_IMAGE,
            },
          },
          mainEntityOfPage: canonicalUrl,
          url: canonicalUrl,
        }}
      />
    );
  }

  if (path === '/subscription-success') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.subscription.successTitle')}
        description={t('webApp.seo.subscription.successDescription')}
        canonicalUrl="https://aglit.ai/subscription-success"
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  if (path === '/subscription-cancelled') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.subscription.cancelledTitle')}
        description={t('webApp.seo.subscription.cancelledDescription')}
        canonicalUrl="https://aglit.ai/subscription-cancelled"
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  if (path.startsWith('/oauth/callback') || path === '/auth/apple/callback') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.home.title')}
        description={t('webApp.seo.home.description')}
        canonicalUrl={HOME_CANONICAL_URL}
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  return (
    <LocalizedSeoHead
      title={t('webApp.seo.home.title')}
      description={t('webApp.seo.home.description')}
      canonicalUrl={HOME_CANONICAL_URL}
      keywords={t('webApp.seo.home.keywords')}
      robots={INDEX_ROBOTS}
      ogImage={HOME_OG_IMAGE}
      ogImageAlt={t('webApp.seo.home.ogImageAlt')}
      structuredData={HOME_STRUCTURED_DATA}
    />
  );
}

// Main application component
// Serves both aglit.ai (landing) and app.aglit.ai (authenticated app)
// Domain separation is for OAuth cookie security only
function App() {
  return (
    <Router>
      <AnalyticsListener />
      <SeoListener />
      <div className="min-h-screen app-background">
        <Suspense fallback={APP_ROUTE_FALLBACK}>
          <Routes>
            {/* Landing page routes (aglit.ai) */}
            <Route
              path="/"
              element={
                isWorkspaceVanityHost() && !shouldRenderVanityHomePage() ? (
                  <VanityWorkspaceBootstrap />
                ) : (
                  <HomePage />
                )
              }
            />
            <Route path="/workspaces" element={<WorkspaceRuntimeBridge />} />
            <Route path="/workspaces/*" element={<WorkspaceRuntimeBridge />} />
            <Route
              path="/devices/:deviceId/workspaces/:workspaceId"
              element={<WorkspaceRuntimeBridge />}
            />
            <Route
              path="/devices/:deviceId/workspaces/:workspaceId/*"
              element={<WorkspaceRuntimeBridge />}
            />
            <Route path="/remote-access/workspaces" element={<WorkspaceRuntimeBridge />} />
            <Route path="/remote-access/workspaces/*" element={<WorkspaceRuntimeBridge />} />
            <Route path="/security" element={<SecurityOverviewPage />} />
            <Route path="/blog" element={<BlogIndexPage />} />
            <Route path="/blog/topic/:topicSlug" element={<BlogTopicPage />} />
            <Route path="/blog/:slug" element={<BlogPostPage />} />
            <Route path="/oauth/callback/*" element={<HomePage />} />
            <Route path="/auth/apple/callback" element={<HomePage />} />
            <Route path="/subscription-success" element={<SubscriptionSuccessPage />} />
            <Route path="/subscription-cancelled" element={<SubscriptionCancelledPage />} />
            {/* /agents/* and /remote-access/* routes are proxied to worker in dev, served by worker in prod */}
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
            <Route path="/terms" element={<TermsOfServicePage />} />
          </Routes>
        </Suspense>
        <CookieConsentBanner />
      </div>
    </Router>
  );
}

export default App;
