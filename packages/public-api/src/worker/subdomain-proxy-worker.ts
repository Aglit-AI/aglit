/**
 * Subdomain Proxy Worker - Cloudflare Worker for *.aglit.ai subdomain proxying
 *
 * This worker handles proxying subdomain requests from *.aglit.ai to cloudflare "try it now" endpoints.
 * It looks up registered subdomains and proxies requests to their corresponding tunnel URLs.
 */

import { isSameHostedEnvironmentOrigin } from '../auth/deployment';
import { SubdomainRegistration } from '@aglit-ai/types';
import {
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
  getLocalAppPublicOrigin,
  getLocalAppViteOrigin,
  getLocalDesktopRuntimeOrigin,
  getLocalDesktopViteOrigin,
  getLocalPublicApiOrigin,
  isLocalAppHostname,
} from '@aglit-ai/types';
import { Hono } from 'hono';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
import { shouldLogInfo } from '../core/info-logging';
import { buildDeterministicDeviceApiOrigin } from './remote-access/device-registry';
import { usesPrivateDeviceTransport } from './remote-access/private-device-transport';
import { enrolledComputerIdentity } from './computer-identity';
import { deviceHostedSiteHost, matchRemoteBrowserRoute } from '@aglit-ai/types';
import { configuredPrivateSites } from './sites-catalog';
import { projectPageHostResponse } from './project-page-host';

// Import Cloudflare Workers types
import type { AnalyticsEngineDataset, KVNamespace } from '@cloudflare/workers-types';

interface Env {
  AGLIT_HOSTED_SITES?: readonly import('./sites-catalog').PrivateSite[];
  PUBLIC_API?: Fetcher;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  AGLIT_DEVICE_API_ORIGIN?: string;
  AGLIT_APP_ORIGIN?: string;
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  MODELS_PROXY_TUNNEL_URL?: string;
  /** Secret: exact https origin of the hosted Aglitica game. Unset = no redirect. */
  WORLD_GAME_ORIGIN?: string;
  MODELS_PROXY_RESOLVE_OVERRIDE?: string;
  DEV_REMOTE_ACCESS_ORIGIN?: string;
  DEV_REMOTE_ACCESS_DEVICE_ID?: string;
  DEV_ISOLATED_SQUAD?: string;
  DOMAIN_NAME?: string;
  REMOTE_ACCESS_SERVER_PORT?: string;
  DEBUG?: string;
  SUBDOMAIN_ANALYTICS?: AnalyticsEngineDataset;
}

type Variables = {
  storage: CloudflareKVStorage;
};

const ALWAYS_LOG_EVENT_TYPES = new Set([
  'ERROR',
  'REQUEST_BLOCKED',
  'SUBDOMAIN_NOT_FOUND',
  'SUBDOMAIN_NOT_ACTIVE',
  'NO_TUNNEL_URL',
]);

const SUBDOMAIN_HASH_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const DEVICE_API_SUBDOMAIN_SUFFIX = '-api';
const DEVICE_ASSET_ORIGIN_CACHE_VERSION = '2';
const DEVICE_BROWSER_CACHE_RECOVERY_VERSION = '1';
const AGLIT_PROXY_TARGET_HOST_HEADER = 'x-aglit-proxy-target-host';
const MODELS_PROXY_HOSTNAME = 'models.aglit.ai';
const DEVICE_API_CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const DEVICE_API_CORS_EXPOSE_HEADERS =
  'Content-Type, X-Aglit-Encrypted, X-Aglit-Server-Encryption-Key, X-Aglit-Proxied-Origin';
const INTERNAL_RESOLUTION_HEADERS = [
  'x-aglit-vanity-subdomain',
  'x-aglit-resolved-workspace-id',
  'x-aglit-resolved-device-id',
  'x-aglit-resolved-tunnel-url',
];
const DEVICE_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
  '/startup-bootstrap.js',
  '/oauth-callback-bridge.js',
]);
const DEVICE_ROOT_ASSET_PREFIXES = ['/models/'] as const;
const DEVICE_STATIC_ASSET_PREFIXES = [
  ...DEVICE_ROOT_ASSET_PREFIXES,
  '/assets/',
  '/icons/',
  '/remote-access/assets/',
  '/remote-access/icons/',
] as const;

// Only the explicit development proxy may supply a host hint. Production
// dispatch belongs to the actual URL host, never client forwarding headers.
const resolveRequestHost = (request: Request, env: Env) => {
  const url = new URL(request.url);
  const hintedHost = env.ENVIRONMENT === 'development'
    ? request.headers.get(AGLIT_PROXY_TARGET_HOST_HEADER) ??
      request.headers.get('x-forwarded-host') ?? request.headers.get('host')
    : null;
  const requestHostWithPort = hintedHost?.split(',').map(value => value.trim()).find(Boolean) || url.host;
  return { requestHostWithPort,
    hostname: requestHostWithPort.replace(/:\d+$/, '').trim().toLowerCase() || url.hostname };
};

const LOCAL_DEV_FALLBACK_ROOT = 'aglit.app';

const getDefaultDemoDomainRoot = (env: Env): string =>
  env.ENVIRONMENT === 'production' ? 'aglit.ai' : LOCAL_DEV_FALLBACK_ROOT;

const getHostedPublicApiOrigin = (): string => 'https://console.aglit.ai';
const isLocalAppHost = (hostname: string, env: Env): boolean =>
  env.ENVIRONMENT !== 'production' && isLocalAppHostname(hostname);

const getModelsProxyTunnelOrigin = (env: Env): string | null => {
  const value = env.MODELS_PROXY_TUNNEL_URL?.trim().replace(/\/+$/, '');
  return value || null;
};

const getModelsProxyResolveOverride = (env: Env): string | null => {
  const value = env.MODELS_PROXY_RESOLVE_OVERRIDE?.trim().toLowerCase();
  return value || null;
};

const getDemoDomainRoot = (env: Env): string =>
  (env.REMOTE_DEMO_DOMAIN_ROOT || getDefaultDemoDomainRoot(env)).trim().toLowerCase() ||
  getDefaultDemoDomainRoot(env);

const normalizeSubdomainHash = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized || !SUBDOMAIN_HASH_PATTERN.test(normalized)) {
    return null;
  }
  return normalized;
};

const resolveDeterministicDeviceApiId = (
  subdomainHash: string | null | undefined
): string | null => {
  const normalized = normalizeSubdomainHash(subdomainHash);
  if (!normalized || !normalized.endsWith(DEVICE_API_SUBDOMAIN_SUFFIX)) {
    return null;
  }
  const deviceId = normalized.slice(0, -DEVICE_API_SUBDOMAIN_SUFFIX.length);
  return normalizeSubdomainHash(deviceId);
};

const getSetCookieHeaders = (headers: Headers): string[] => {
  const candidate = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof candidate === 'function') {
    try {
      return candidate.call(headers);
    } catch {
      // Fall through to generic iteration.
    }
  }

  const cookies: string[] = [];
  headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      cookies.push(value);
    }
  });
  return cookies;
};

const rewriteProxiedSetCookie = (setCookieValue: string): string =>
  setCookieValue.replace(/;\s*Domain=[^;]*/gi, '');

const normalizeProxiedSetCookies = (headers: Headers): void => {
  const setCookieHeaders = getSetCookieHeaders(headers);
  if (setCookieHeaders.length === 0) {
    return;
  }

  headers.delete('set-cookie');
  for (const cookie of setCookieHeaders) {
    headers.append('set-cookie', rewriteProxiedSetCookie(cookie));
  }
};

// Other *.aglit.ai hosts serve user-controlled content (chat tunnels, private sites, other
// devices' API hosts) on the same site as the Console. They must not get credentialed reads of
// a device API, so only the first-party Console origins are allowed. No UI calls a device API
// host cross-origin from anywhere else; device shells call their own origin.
const FIRST_PARTY_DEVICE_API_CORS_HOSTS = new Set([
  'aglit.ai', 'console.aglit.ai', 'app.aglit.ai', 'teams.aglit.ai',
  'staging.aglit.ai', 'console.staging.aglit.ai', 'dev.aglit.ai', 'console.dev.aglit.ai',
]);

const isAllowedDeviceApiCorsOrigin = (origin: string | null, env: Env): origin is string => {
  if (!origin || !isSameHostedEnvironmentOrigin(origin, env)) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.trim().toLowerCase();
    if (env.AGLIT_APP_ORIGIN && origin === env.AGLIT_APP_ORIGIN) {
      return true;
    }
    if (hostname === 'aglit.ai' || hostname.endsWith('.aglit.ai')) {
      return parsed.protocol === 'https:' && FIRST_PARTY_DEVICE_API_CORS_HOSTS.has(hostname);
    }
    if (
      hostname === 'console.aglit.test' ||
      hostname.endsWith('.aglit.test') ||
      hostname === 'console.aglit.app' ||
      hostname.endsWith('.aglit.app')
    ) {
      return true;
    }
    if (env.ENVIRONMENT !== 'production') {
      return (
        hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost')
      );
    }
  } catch {
    return false;
  }
  return false;
};

const buildDeviceApiCorsHeaders = (request: Request, env: Env): Headers => {
  const headers = new Headers();
  const origin = request.headers.get('origin');
  if (!isAllowedDeviceApiCorsOrigin(origin, env)) {
    return headers;
  }
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', DEVICE_API_CORS_ALLOW_METHODS);
  headers.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Expose-Headers', DEVICE_API_CORS_EXPOSE_HEADERS);
  headers.set('Access-Control-Max-Age', '86400');
  headers.set('Vary', 'Origin');
  return headers;
};

const withDeviceApiCors = (response: Response, request: Request, env: Env): Response => {
  // Upgrades carry a live WebSocket. Rebuilding them as HTTP responses drops the socket.
  if (response.status === 101) return response;
  const corsHeaders = buildDeviceApiCorsHeaders(request, env);
  if (!corsHeaders.has('Access-Control-Allow-Origin')) {
    return response;
  }
  const headers = new Headers(response.headers);
  corsHeaders.forEach((value, key) => headers.set(key, value));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

type SubdomainResolutionResult = {
  subdomainHash: string | null;
  source: 'hostname';
  reason?: string;
};

const resolveSubdomainHash = (hostname: string, env: Env): SubdomainResolutionResult => {
  const localDomainRoot = getDemoDomainRoot(env);
  const normalizedHost = hostname.trim().toLowerCase();
  const localHostSuffix = `.${localDomainRoot}`;

  const localSuffixes = Array.from(
    new Set([localHostSuffix, '.localhost', `.${LOCAL_DEV_FALLBACK_ROOT}`])
  );
  for (const suffix of localSuffixes) {
    if (!normalizedHost.endsWith(suffix) || normalizedHost === suffix.slice(1)) {
      continue;
    }
    const extracted = normalizedHost.slice(0, -suffix.length);
    const normalized = normalizeSubdomainHash(extracted);
    return normalized
      ? { subdomainHash: normalized, source: 'hostname' }
      : { subdomainHash: null, source: 'hostname', reason: 'invalid_subdomain_hash' };
  }

  if (
    normalizedHost.endsWith('.aglit.ai') ||
    normalizedHost.endsWith('.aglit.test') ||
    normalizedHost.endsWith('.aglit.app')
  ) {
    const extracted = normalizedHost.replace(/\.aglit\.(ai|test|dev)$/, '');
    const normalized = normalizeSubdomainHash(extracted);
    return normalized
      ? { subdomainHash: normalized, source: 'hostname' }
      : { subdomainHash: null, source: 'hostname', reason: 'invalid_subdomain_hash' };
  }

  return {
    subdomainHash: null,
    source: 'hostname',
    reason: 'invalid_domain',
  };
};

// Logging utility function
function logEvent(c: any, eventType: string, data: any) {
  const timestamp = new Date().toISOString();
  const logData = {
    timestamp,
    eventType,
    ...data,
  };

  const shouldEmitConsoleLog = ALWAYS_LOG_EVENT_TYPES.has(eventType) || shouldLogInfo(c.env as Env);
  if (shouldEmitConsoleLog) {
    // Log to console for wrangler tail
    console.log(`[SubdomainProxy:${eventType}]`, JSON.stringify(logData));
  }

  // Log to Analytics Engine if available
  if (c.env.SUBDOMAIN_ANALYTICS) {
    try {
      c.env.SUBDOMAIN_ANALYTICS.writeDataPoint({
        blobs: [eventType, data.hostname || '', data.subdomainHash || '', data.status || ''],
        doubles: [Date.now(), data.responseTime || 0],
        indexes: [data.hostname || 'unknown'],
      });
    } catch (error) {
      console.error('[SubdomainProxy] Analytics logging error:', error);
    }
  }
}

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Sites use the existing wildcard route and the Public API service binding.
// Preserve its real URL/auth boundary; never fall back to a DNS-selected origin.
app.use('*', async (c, next) => projectPageHostResponse(new URL(c.req.url)) ?? next());

app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (url.hostname !== 'sites.aglit.ai' && !url.hostname.endsWith('.sites.aglit.ai')) {
    return next();
  }
  const knownHost = url.hostname === 'sites.aglit.ai' ||
    configuredPrivateSites(c.env).filter(site => deviceHostedSiteHost(site) === url.hostname).length === 1;
  if (!knownHost || url.protocol !== 'https:' || url.port) {
    return c.json({ error: 'Not Found' }, 404, { 'Cache-Control': 'no-store' });
  }
  if (!c.env.PUBLIC_API || typeof c.env.PUBLIC_API.fetch !== 'function') {
    return c.json({ error: 'Sites unavailable' }, 503, { 'Cache-Control': 'no-store' });
  }
  try {
    return await c.env.PUBLIC_API.fetch(new Request(c.req.raw, { redirect: 'manual' }));
  } catch {
    return c.json({ error: 'Sites unavailable' }, 503, { 'Cache-Control': 'no-store' });
  }
});

// Retired management hosts cannot fall through to wildcard device routing.
app.use('*', async (c, next) => {
  const { hostname } = resolveRequestHost(c.req.raw, c.env);
  // Keep the retired storefront out of the device namespace, including deep links.
  if (hostname === 'store.aglit.ai') {
    return c.text('Store retired', 410);
  }

  if (['pipeline.aglit.ai', 'team.aglit.ai'].includes(hostname)) {
    return c.json({ error: 'Not Found' }, 404, { 'Cache-Control': 'no-store' });
  }
  return next();
});

// Remove global CORS middleware for exact pass-through - let proxied services handle CORS

// Initialize storage middleware
app.use('*', async (c, next) => {
  const storage = new CloudflareKVStorage({
    namespace: 'SUBDOMAIN_REGISTRY',
    accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
    // Workers use KV bindings directly; no Cloudflare API token required.
    apiToken: '',
    kv: c.env.SUBDOMAIN_REGISTRY,
  });
  c.set('storage', storage);
  await next();
});

const isLocalViteAssetPath = (pathname: string): boolean => {
  return (
    pathname.startsWith('/src/') ||
    pathname.startsWith('/shared/') ||
    pathname.startsWith('/@vite/') ||
    pathname === '/@react-refresh' ||
    pathname === '/@vite-plugin-checker-runtime' ||
    pathname.startsWith('/@fs/') ||
    pathname.startsWith('/node_modules/') ||
    pathname.startsWith('/models/') ||
    pathname === '/favicon.png'
  );
};

const isLocalPublicApiPath = (pathname: string): boolean => {
  return (
    pathname.startsWith('/remote-access') ||
    pathname === '/devices' ||
    pathname.startsWith('/devices/') ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/') ||
    pathname === '/oauth' ||
    pathname.startsWith('/oauth/') ||
    pathname === '/users' ||
    pathname.startsWith('/users/') ||
    pathname === '/me' ||
    pathname.startsWith('/me/') ||
    pathname === '/companies' ||
    pathname.startsWith('/companies/') ||
    pathname === '/workspace-branding' ||
    pathname.startsWith('/workspace-branding/') ||
    pathname === '/session' ||
    pathname.startsWith('/session/')
  );
};

const LOCAL_DESKTOP_API_PREFIXES = [
  '/system',
  '/desktop-sessions',
  '/chats',
  '/session-assets',
  '/assets',
  '/session-live-streams',
  '/tool-providers',
  '/gemini',
  '/terminal/sessions',
  '/performance',
  '/skills',
  '/api/chats',
  '/api/skills',
  '/public',
  '/remote-user-access',
  '/me/push',
  '/oauth',
  '/subscriptions',
] as const;

const LOCAL_DESKTOP_API_EXACT_PATHS = new Set([
  '/users/refresh-token',
  '/companies/me/roles',
  '/company/roles',
]);
const LOCAL_WORKER_LOOPBACK_HOST = '127.0.0.1';
const RETIRED_PRODUCTION_SUBDOMAINS = new Set(['aglit']);
const WORLD_GAME_HOSTNAME = 'world.aglit.ai';

/**
 * The Aglitica game runs outside this Worker. Its address is a secret, so no
 * host name is recorded in source. Anything but one exact https origin is
 * ignored, and the host falls through to the ordinary not-found answer.
 */
const resolveWorldGameOrigin = (env: Env): string | null => {
  const value = env.WORLD_GAME_ORIGIN?.trim();
  if (!value) {
    return null;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.origin !== value) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

const isLocalDesktopApiPath = (pathname: string): boolean => {
  if (LOCAL_DESKTOP_API_EXACT_PATHS.has(pathname)) {
    return true;
  }

  return LOCAL_DESKTOP_API_PREFIXES.some(
    prefix => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
};

const buildDevelopmentProxyUrl = (url: URL, env: Env, isChatPageNavigation = false): URL => {
  const isLocalAppRequest = isLocalAppHost(url.hostname, env);
  const isRemoteSurfacePageRequest =
    isChatPageNavigation ||
    url.pathname === '/remote-access' ||
    url.pathname.startsWith('/remote-access/') ||
    url.pathname === '/devices' ||
    url.pathname.startsWith('/devices/') ||
    isLocalViteAssetPath(url.pathname);
  const defaultViteOrigin =
    isLocalAppRequest && !isRemoteSurfacePageRequest
      ? getLocalAppViteOrigin(LOCAL_WORKER_LOOPBACK_HOST)
      : getLocalDesktopViteOrigin(LOCAL_WORKER_LOOPBACK_HOST);
  const proxyOrigin = isLocalPublicApiPath(url.pathname) ||
    isChatPageNavigation
    ? getLocalPublicApiOrigin(LOCAL_WORKER_LOOPBACK_HOST)
    : isLocalDesktopApiPath(url.pathname) && !isChatPageNavigation
      ? getLocalDesktopRuntimeOrigin(LOCAL_WORKER_LOOPBACK_HOST)
      : isLocalViteAssetPath(url.pathname)
        ? defaultViteOrigin
        : defaultViteOrigin;
  const proxyUrl = new URL(`${proxyOrigin}${url.pathname}`);
  proxyUrl.search = url.search;
  return proxyUrl;
};

const getLocalRemoteAccessOrigin = (env: Env): string => {
  const configuredOrigin = env.DEV_REMOTE_ACCESS_ORIGIN?.trim().replace(/\/+$/, '');
  if (configuredOrigin) {
    return configuredOrigin;
  }
  const configuredPort = env.REMOTE_ACCESS_SERVER_PORT?.trim() || '49118';
  return `http://127.0.0.1:${configuredPort}`;
};

const buildModelsProxyUrl = (url: URL, env: Env): URL => {
  const origin = getModelsProxyTunnelOrigin(env);
  if (!origin) {
    throw new Error('MODELS_PROXY_TUNNEL_URL is not configured');
  }
  const proxyUrl = new URL(`${origin}${url.pathname}`);
  proxyUrl.search = url.search;
  return proxyUrl;
};

const buildProxyRequest = (
  url: URL,
  request: Request,
  originalHost: string,
  options: {
    preserveOriginalHost?: boolean;
    headers?: Record<string, string | null | undefined>;
    cfResolveOverride?: string | null;
  } = {}
): Request => {
  const headers = new Headers(request.headers);
  for (const header of INTERNAL_RESOLUTION_HEADERS) {
    headers.delete(header);
  }
  if (options.preserveOriginalHost !== false) {
    headers.set('x-forwarded-host', originalHost);
    headers.set('x-original-host', originalHost);
  } else {
    headers.delete('x-forwarded-host');
    headers.delete('x-original-host');
    headers.delete('X-Forwarded-Host');
    headers.delete('X-Original-Host');
  }
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    if (typeof value === 'string' && value.trim().length > 0) {
      headers.set(key, value.trim());
    }
  }
  headers.delete('host');
  headers.delete('Host');
  const method = request.method;
  const body = method === 'GET' || method === 'HEAD' ? undefined : request.body;
  const requestInit = {
    method,
    headers,
    body,
    ...(body ? ({ duplex: 'half' } as const) : {}),
    redirect: 'manual',
    ...(options.cfResolveOverride ? { cf: { resolveOverride: options.cfResolveOverride } } : {}),
  };
  return new Request(url.toString(), requestInit as RequestInit);
};

const withDeviceShellCacheRecovery = async (
  response: Response,
  requestUrl: URL
): Promise<Response> => {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!response.ok || !contentType.includes('text/html')) {
    return response;
  }

  const html = await response.text();
  const recoveryScript = `<script>(function(){try{var key='aglit.appiceShellCacheRecovery';var version='${DEVICE_BROWSER_CACHE_RECOVERY_VERSION}';if(localStorage.getItem(key)===version){return;}localStorage.setItem(key,version);var nextUrl=new URL(location.href);nextUrl.searchParams.set('__aglit_cache_recovery',version);location.replace(nextUrl.toString());}catch(_error){}})();</script>`;
  const recoveredHtml = html.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${recoveryScript}`);

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  if (
    requestUrl.searchParams.get('__aglit_cache_recovery') === DEVICE_BROWSER_CACHE_RECOVERY_VERSION
  ) {
    headers.set('clear-site-data', '"cache"');
  }
  return new Response(recoveredHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const forwardModelsProxyRequest = async (params: {
  env: Env;
  url: URL;
  request: Request;
  originalHost: string;
}): Promise<Response> => {
  let proxyUrl: URL;
  try {
    proxyUrl = buildModelsProxyUrl(params.url, params.env);
  } catch {
    return new Response('Model proxy tunnel is not configured.', { status: 503 });
  }
  const proxiedRequest = buildProxyRequest(proxyUrl, params.request, params.originalHost, {
    preserveOriginalHost: false,
    cfResolveOverride: getModelsProxyResolveOverride(params.env),
  });
  const response = await fetch(proxiedRequest);
  const responseHeaders = new Headers(response.headers);
  normalizeProxiedSetCookies(responseHeaders);
  responseHeaders.set('x-aglit-model-proxy-target', proxyUrl.hostname);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
};

app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const { requestHostWithPort, hostname } = resolveRequestHost(c.req.raw, c.env);
  if (hostname !== MODELS_PROXY_HOSTNAME) {
    await next();
    return;
  }

  logEvent(c, 'MODELS_PROXY_FORWARD', {
    hostname,
    path: url.pathname,
    method: c.req.method,
    target: getModelsProxyTunnelOrigin(c.env as Env),
  });
  return forwardModelsProxyRequest({
    env: c.env as Env,
    url,
    request: c.req.raw,
    originalHost: requestHostWithPort,
  });
});

// Health check endpoint
app.get('/health', async c => {
  const { hostname } = resolveRequestHost(c.req.raw, c.env);
  const resolved = resolveSubdomainHash(hostname, c.env as Env);
  if (resolved.subdomainHash) {
    const registration = await c.get('storage').get<SubdomainRegistration>(
      'subdomain-registry', resolved.subdomainHash
    );
    if (registration?.routeKind === 'workspace-vanity') {
      return c.json({ error: 'Not Found' }, 404, { 'Cache-Control': 'no-store' });
    }
  }
  const deterministicDeviceApiId = resolveDeterministicDeviceApiId(resolved.subdomainHash);
  if (deterministicDeviceApiId) {
    return c.json(
      {
        status: 'unavailable',
        service: 'device-api-tunnel',
        deviceId: deterministicDeviceApiId,
        message: 'Use /remote-access/api/health to check the managed desktop runtime.',
      },
      503
    );
  }

  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'subdomain-proxy',
    version: '1.0.0',
  });
});

// Main subdomain proxy handler - catch all routes for subdomain access
app.all('*', async c => {
  const startTime = Date.now();
  const url = new URL(c.req.url);
  const { requestHostWithPort, hostname } = resolveRequestHost(c.req.raw, c.env);

  // Existing Pages custom domains must bypass device-subdomain resolution.
  if (hostname === 'console.aglit.ai' || hostname === 'app.aglit.ai') {
    return fetch(c.req.raw);
  }

  // Redirect www.aglit.ai to aglit.ai
  if (hostname === 'www.aglit.ai') {
    const redirectUrl = `https://aglit.ai${url.pathname}${url.search}`;
    logEvent(c, 'WWW_REDIRECT', {
      hostname,
      redirectUrl,
    });
    return Response.redirect(redirectUrl, 301);
  }

  // world.aglit.ai sends players to the hosted game. Only the front page is
  // named: the path and query of the request are never passed to another host.
  if ((c.env as Env).ENVIRONMENT === 'production' && hostname === WORLD_GAME_HOSTNAME) {
    const worldGameOrigin = resolveWorldGameOrigin(c.env as Env);
    if (worldGameOrigin) {
      logEvent(c, 'WORLD_GAME_REDIRECT', { hostname });
      return new Response(null, {
        status: 302,
        headers: { Location: `${worldGameOrigin}/`, 'Cache-Control': 'no-store' },
      });
    }
  }

  const productionDomainRoot = 'aglit.ai';
  const retiredSubdomainSuffix = `.${productionDomainRoot}`;
  if ((c.env as Env).ENVIRONMENT === 'production' && hostname.endsWith(retiredSubdomainSuffix)) {
    const retiredSubdomain = hostname.slice(0, -retiredSubdomainSuffix.length);
    if (RETIRED_PRODUCTION_SUBDOMAINS.has(retiredSubdomain)) {
      const redirectUrl = `${getHostedPublicApiOrigin()}${url.pathname}${url.search}`;
      logEvent(c, 'RETIRED_SUBDOMAIN_REDIRECT', {
        hostname,
        subdomainHash: retiredSubdomain,
        // Log the destination without its query, which can carry tokens.
        redirectPath: url.pathname,
      });
      return Response.redirect(redirectUrl, 301);
    }
  }

  // Privacy: never log the client IP, the query string (tokens, emails, invite
  // codes) or the full referring URL. The referrer is reduced to its origin.
  const rawReferer = c.req.header('referer');
  let refererOrigin: string | undefined;
  if (rawReferer) {
    try {
      refererOrigin = new URL(rawReferer).origin;
    } catch {
      refererOrigin = undefined;
    }
  }
  logEvent(c, 'REQUEST_START', {
    hostname,
    path: url.pathname,
    hasQuery: url.search.length > 1,
    method: c.req.method,
    userAgent: c.req.header('user-agent'),
    refererOrigin,
  });

  if (
    (c.env as Env).ENVIRONMENT !== 'production' &&
    (hostname === 'aglit.app' ||
      hostname === 'www.aglit.app' ||
      hostname === 'aglit.test' ||
      hostname === 'www.aglit.test' ||
      hostname === 'console.aglit.test')
  ) {
    return Response.redirect(`${getLocalAppPublicOrigin()}${url.pathname}${url.search}`, 307);
  }

  if (isLocalAppHost(hostname, c.env as Env)) {
    if (url.pathname.startsWith('/remote-access/api/')) {
      const proxyUrl = new URL(
        `${getLocalRemoteAccessOrigin(c.env as Env)}${url.pathname}${url.search}`
      );
      const proxiedRequest = buildProxyRequest(proxyUrl, c.req.raw, requestHostWithPort);
      return fetch(proxiedRequest);
    }
    const isChatPageNavigation =
      c.req.method === 'GET' &&
      /^\/chats(?:\/[^/]+)?\/?$/u.test(url.pathname) &&
      (c.req.header('accept') ?? '').includes('text/html');
    const proxyUrl = buildDevelopmentProxyUrl(url, c.env as Env, isChatPageNavigation);
    logEvent(c, 'LOCAL_APP_HOST_PROXY', {
      hostname,
      proxyUrl: proxyUrl.toString(),
      path: url.pathname,
      query: url.search,
    });

    const proxiedRequest = buildProxyRequest(proxyUrl, c.req.raw, requestHostWithPort);
    return fetch(proxiedRequest);
  }

  const resolved = resolveSubdomainHash(hostname, c.env as Env);
  const subdomainHash = resolved.subdomainHash;
  if (!subdomainHash) {
    const reason = resolved.reason || 'invalid_domain';
    logEvent(c, 'REQUEST_BLOCKED', {
      hostname,
      reason,
      responseTime: Date.now() - startTime,
    });
    return c.json(
      {
        error: 'Invalid domain',
        hostname,
        allowedDomains: ['*.aglit.ai'],
      },
      400
    );
  }

  logEvent(c, 'SUBDOMAIN_EXTRACTED', {
    hostname,
    subdomainHash,
    source: resolved.source,
  });

  // Workspace vanity hosts are retired. Check old records before any device or
  // development transport branch, including a vanity token ending in "-api".
  const registration = await c.get('storage').get<SubdomainRegistration>(
    'subdomain-registry',
    subdomainHash
  );
  if (registration?.routeKind === 'workspace-vanity') {
    return c.json({ error: 'Not Found' }, 404, { 'Cache-Control': 'no-store' });
  }

  const deterministicDeviceApiId = resolveDeterministicDeviceApiId(subdomainHash);
  if (deterministicDeviceApiId) {
    if (usesPrivateDeviceTransport(c.env as Env)) {
      return c.json({ error: 'Not Found' }, 404, { 'Cache-Control': 'no-store' });
    }
    if (c.req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildDeviceApiCorsHeaders(c.req.raw, c.env as Env),
      });
    }
    if ((c.env as Env).ENVIRONMENT !== 'production') {
      const localDeviceId = (c.env as Env).DEV_REMOTE_ACCESS_DEVICE_ID?.trim();
      // Local candidate forwarding is a host transport override only. The same
      // signed request reaches the destination's consolidated identity boundary.
      let candidate: SubdomainRegistration | null = null;
      try {
        candidate = await c.env.SUBDOMAIN_REGISTRY.get<SubdomainRegistration>(
          subdomainHash,
          'json'
        );
      } catch (error) {
        // The exact configured development device has a deny-by-default localhost
        // transport below. Do not let a transient remote KV outage hide that healthy
        // runtime, but never extend this fallback to another device identity.
        if (localDeviceId !== deterministicDeviceApiId) {
          throw error;
        }
        console.warn(
          '[SubdomainProxy] Device registration lookup failed; using configured local development transport',
          error
        );
      }
      let candidateOrigin: string | null = null;
      if (candidate) {
        const identity = await enrolledComputerIdentity(c.env, deterministicDeviceApiId);
        const normalizeKey = (value: string | undefined) => value?.replace(/\s/g, '') || '';
        const registeredKey = normalizeKey(candidate.publicKey);
        try {
          const transport = new URL(candidate.mcpServerInfo?.tunnelUrl || '');
          if (
            candidate.subdomainHash !== subdomainHash ||
            candidate.status !== 'active' ||
            candidate.routeKind !== 'tunnel' ||
            candidate.mcpServerInfo?.tunnelStatus !== 'active' ||
            !registeredKey ||
            registeredKey !== normalizeKey(identity?.publicKey) ||
            transport.protocol !== 'http:' ||
            transport.hostname !== '127.0.0.1' ||
            transport.username ||
            transport.password ||
            transport.pathname !== '/' ||
            transport.search ||
            transport.hash
          ) {
            return c.json({ error: 'Device transport unavailable' }, 503);
          }
          candidateOrigin = transport.origin;
        } catch {
          return c.json({ error: 'Device transport unavailable' }, 503);
        }
      }
      if ((c.env as Env).DEV_ISOLATED_SQUAD === '1' && !candidateOrigin) {
        return c.json({ error: 'Development device is not registered' }, 503);
      }
      const targetOrigin =
        candidateOrigin ||
        (localDeviceId === deterministicDeviceApiId
          ? getLocalRemoteAccessOrigin(c.env as Env)
          : buildDeterministicDeviceApiOrigin(deterministicDeviceApiId, c.env as Env));
      if (!targetOrigin) return c.json({ error: 'Device transport unavailable' }, 503);
      const proxyUrl = new URL(`${targetOrigin}${url.pathname}`);
      proxyUrl.search = url.search;
      if (!candidateOrigin && proxyUrl.host === hostname) {
        return c.json({ error: 'Development device is not registered' }, 503);
      }
      logEvent(c, 'DEV_DEVICE_API_PROXY', {
        hostname,
        subdomainHash,
        deviceId: deterministicDeviceApiId,
        proxyUrl: proxyUrl.toString(),
        responseTime: Date.now() - startTime,
      });
      const resolvedHost =
        candidateOrigin || localDeviceId === deterministicDeviceApiId
          ? requestHostWithPort
          : proxyUrl.host;
      const response = await fetch(
        buildProxyRequest(proxyUrl, c.req.raw, resolvedHost, {
          headers: { [AGLIT_PROXY_TARGET_HOST_HEADER]: resolvedHost },
        })
      );
      return withDeviceApiCors(response, c.req.raw, c.env as Env);
    }
    logEvent(c, 'DEVICE_API_HOST_BYPASS', {
      hostname,
      subdomainHash,
      deviceId: deterministicDeviceApiId,
      responseTime: Date.now() - startTime,
    });
    const originHeaders = new Headers(c.req.raw.headers);
    // The production bypass keeps the public URL so Cloudflare can resolve the
    // device tunnel, but that means the tunnel origin otherwise sees only its
    // rewritten localhost Host header. Stamp the client-visible host here so
    // the desktop runtime can keep public shell routes away from loopback APIs.
    originHeaders.set('x-forwarded-host', requestHostWithPort);
    originHeaders.set('x-original-host', requestHostWithPort);
    const isStaticAssetRequest =
      (c.req.method === 'GET' || c.req.method === 'HEAD') &&
      (DEVICE_ROOT_ASSET_PATHS.has(url.pathname) ||
        DEVICE_STATIC_ASSET_PREFIXES.some(prefix => url.pathname.startsWith(prefix)));
    let originRequest = new Request(c.req.raw, { headers: originHeaders });
    if (isStaticAssetRequest) {
      // A prior runtime could mark a failed hashed-asset send as immutable before Express
      // discovered the file was unavailable. Use a worker-owned origin cache key so deploying
      // this guard bypasses any poisoned entry, and require revalidation at the tunnel boundary.
      const assetOriginUrl = new URL(c.req.url);
      assetOriginUrl.searchParams.set(
        '__aglit_asset_origin_cache',
        DEVICE_ASSET_ORIGIN_CACHE_VERSION
      );
      originHeaders.set('cache-control', 'no-cache');
      originRequest = new Request(assetOriginUrl.toString(), {
        method: c.req.method,
        headers: originHeaders,
        redirect: 'manual',
      });
    }
    const response = await fetch(originRequest);
    if (isStaticAssetRequest && !response.ok) {
      const errorHeaders = new Headers(response.headers);
      errorHeaders.set('cache-control', 'no-store, max-age=0');
      errorHeaders.delete('expires');
      return withDeviceApiCors(
        new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: errorHeaders,
        }),
        c.req.raw,
        c.env as Env
      );
    }
    const browserSafeResponse =
      c.req.method === 'GET' ? await withDeviceShellCacheRecovery(response, url) : response;
    return withDeviceApiCors(browserSafeResponse, c.req.raw, c.env as Env);
  }

  if (
    (c.env as Env).ENVIRONMENT !== 'production' &&
    (isLocalViteAssetPath(url.pathname) ||
      isLocalPublicApiPath(url.pathname) ||
      isLocalDesktopApiPath(url.pathname))
  ) {
    const isFlatChatDocument =
      (c.req.method === 'GET' || c.req.method === 'HEAD') &&
      Boolean(matchRemoteBrowserRoute(url.pathname)) &&
      (c.req.header('sec-fetch-dest') === 'document' || (c.req.header('accept') ?? '').includes('text/html'));
    const proxyUrl = buildDevelopmentProxyUrl(url, c.env as Env, isFlatChatDocument);
    logEvent(c, 'DEV_PROXY', {
      hostname,
      subdomainHash,
      proxyUrl: proxyUrl.toString(),
      pathname: url.pathname,
    });

    const proxiedRequest = buildProxyRequest(proxyUrl, c.req.raw, requestHostWithPort);
    return fetch(proxiedRequest);
  }

  // Proxy the active device tunnel registration already checked above.
  try {
    if (!registration) {
      logEvent(c, 'SUBDOMAIN_NOT_FOUND', {
        hostname,
        subdomainHash,
        responseTime: Date.now() - startTime,
      });
      return c.json(
        {
          error: 'Subdomain not found',
          subdomainHash,
          message: 'Subdomain not registered',
        },
        404
      );
    }

    logEvent(c, 'SUBDOMAIN_FOUND', {
      hostname,
      subdomainHash,
      status: registration.status,
      routeKind: registration.routeKind,
      tunnelUrl: registration.mcpServerInfo?.tunnelUrl,
    });

    if (registration.status !== 'active') {
      logEvent(c, 'SUBDOMAIN_NOT_ACTIVE', {
        hostname,
        subdomainHash,
        status: registration.status,
        responseTime: Date.now() - startTime,
      });
      return c.json(
        {
          error: 'Subdomain not active',
          subdomainHash,
          status: registration.status,
          message: `Subdomain status: ${registration.status}`,
        },
        404
      );
    }

    // Check if we have a tunnel URL to proxy to
    // The tunnel URL is stored in mcpServerInfo.tunnelUrl
    const tunnelUrl = registration.mcpServerInfo?.tunnelUrl;

    if (!tunnelUrl) {
      logEvent(c, 'NO_TUNNEL_URL', {
        hostname,
        subdomainHash,
        registration: JSON.stringify(registration),
        responseTime: Date.now() - startTime,
      });
      return c.json(
        {
          error: 'No tunnel URL available',
          subdomainHash,
          message: 'Subdomain registered but no tunnel URL available',
        },
        503
      );
    }

    // Construct the proxy URL - ensure it starts with https://
    let proxyUrl = tunnelUrl;
    if (!proxyUrl.startsWith('http://') && !proxyUrl.startsWith('https://')) {
      proxyUrl = `https://${proxyUrl}`;
    }

    // Add the original path and query parameters
    if (url.pathname !== '/') {
      proxyUrl += url.pathname;
    }
    if (url.search) {
      proxyUrl += url.search;
    }

    logEvent(c, 'PROXY_START', {
      hostname,
      subdomainHash,
      originalUrl: `${hostname}${url.pathname}${url.search}`,
      proxyUrl,
      tunnelUrl: tunnelUrl,
    });

    // Proxy the request with exact pass-through
    const headers = new Headers();

    // Copy ALL request headers verbatim - only skip Cloudflare internal headers
    const requestHeaders = c.req.raw.headers;
    requestHeaders.forEach((value, key) => {
      // Only skip Cloudflare internal headers that would cause proxy loops or errors
      if (
        !['cf-ray', 'cf-connecting-ip', 'cf-ipcountry', 'cf-visitor', 'cf-worker'].includes(
          key.toLowerCase()
        )
      ) {
        headers.set(key, value);
      }
    });

    // Update host header to target server
    const targetHost = new URL(proxyUrl).host;
    headers.set('host', targetHost);

    // Preserve original hostname for the backend to know the original request
    headers.set('x-forwarded-host', hostname);
    headers.set('x-forwarded-proto', 'https');

    // Make the proxied request with exact body pass-through
    const proxyStartTime = Date.now();

    // Get request body for all methods that can have a body
    let body = null;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
      // Use the raw body stream for exact pass-through
      body = c.req.raw.body;
    }

    const response = await fetch(proxyUrl, {
      method: c.req.method,
      headers,
      body,
      // Don't follow redirects automatically - we want to handle them manually
      // so we can rewrite Location headers appropriately
      redirect: 'manual',
    });
    const proxyEndTime = Date.now();

    if (response.status === 101) return response;

    logEvent(c, 'PROXY_RESPONSE', {
      hostname,
      subdomainHash,
      proxyUrl,
      status: response.status,
      statusText: response.statusText,
      proxyTime: proxyEndTime - proxyStartTime,
      contentType: response.headers.get('content-type'),
    });

    // Create a new response with the proxied content
    const responseHeaders = new Headers();

    // Copy ALL response headers verbatim - no filtering or overrides
    response.headers.forEach((value, key) => {
      responseHeaders.set(key, value);
    });
    normalizeProxiedSetCookies(responseHeaders);

    // Special handling for redirects (3xx status codes)
    if (response.status >= 300 && response.status < 400) {
      const locationHeader = response.headers.get('location');
      if (locationHeader) {
        logEvent(c, 'REDIRECT_DETECTED', {
          hostname,
          subdomainHash,
          originalLocation: locationHeader,
          status: response.status,
        });

        // For OAuth flows and external redirects, we want the client to be redirected
        // to the actual destination, not through our proxy

        // Check if this is an external redirect (different domain than our tunnel)
        const locationUrl = new URL(locationHeader, proxyUrl);
        const tunnelHost = new URL(proxyUrl).host;

        if (locationUrl.host !== tunnelHost) {
          // This is an external redirect (likely OAuth) - pass through as-is
          logEvent(c, 'EXTERNAL_REDIRECT_PASSTHROUGH', {
            hostname,
            subdomainHash,
            locationUrl: locationUrl.toString(),
            tunnelHost,
          });
        } else {
          // This is an internal redirect - rewrite to use subdomain
          const rewrittenLocationUrl = new URL(locationHeader, proxyUrl);
          rewrittenLocationUrl.protocol = url.protocol;
          rewrittenLocationUrl.host = requestHostWithPort;
          const rewrittenLocation = rewrittenLocationUrl.toString();
          responseHeaders.set('location', rewrittenLocation);

          logEvent(c, 'INTERNAL_REDIRECT_REWRITTEN', {
            hostname,
            subdomainHash,
            originalLocation: locationHeader,
            rewrittenLocation,
          });
        }
      }
    }

    logEvent(c, 'REQUEST_COMPLETE', {
      hostname,
      subdomainHash,
      status: response.status,
      responseTime: Date.now() - startTime,
      proxyTime: proxyEndTime - proxyStartTime,
    });

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    logEvent(c, 'ERROR', {
      hostname,
      subdomainHash,
      error: error instanceof Error ? error.message : 'Unknown error',
      stack: error instanceof Error ? error.stack : undefined,
      responseTime: Date.now() - startTime,
    });
    console.error('[SubdomainProxy] Lookup error:', error);
    return c.json(
      {
        error: 'Failed to verify subdomain',
        subdomainHash,
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Remove OPTIONS handler - let it be proxied like any other request for exact pass-through

// 404 handler
app.notFound(c => {
  return c.json(
    {
      error: 'Not found',
      path: c.req.path,
      method: c.req.method,
    },
    404
  );
});

// Error handler
app.onError((err, c) => {
  console.error('[SubdomainProxy] Hono error:', err);
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;
