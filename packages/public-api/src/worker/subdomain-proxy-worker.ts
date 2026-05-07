/**
 * Subdomain Proxy Worker - Cloudflare Worker for *.aglit.ai subdomain proxying
 *
 * This worker handles proxying subdomain requests from *.aglit.ai to cloudflare "try it now" endpoints.
 * It looks up registered subdomains and proxies requests to their corresponding tunnel URLs.
 */

import { SubdomainRegistration } from '@aglit-ai/types';
import { Hono } from 'hono';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
import { shouldLogInfo } from '../core/info-logging';
import generatedEnterpriseWorkspaces from './generated-enterprise-workspaces.json';

// Import Cloudflare Workers types
import type { AnalyticsEngineDataset, Fetcher, KVNamespace } from '@cloudflare/workers-types';

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  PUBLIC_API?: Fetcher;
  ENVIRONMENT: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  DEV_APP_HOST?: string;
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

const DEMO_DEVICE_ID_QUERY_PARAM = 'deviceId';
const DEMO_DEVICE_ID_COOKIE_NAME = 'aglit_demo_device_id';
const DEMO_DEVICE_ID_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24;
const SUBDOMAIN_HASH_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const AGLIT_PROXY_TARGET_HOST_HEADER = 'x-aglit-proxy-target-host';

const getDefaultDemoDomainRoot = (env: Env): string =>
  env.ENVIRONMENT === 'production' ? 'aglit.ai' : 'localhost';

const getLocalPublicApiOrigin = (): string => 'http://localhost:8787';
const getLocalDesktopViteOrigin = (): string => 'http://localhost:5174';

const getDemoDomainRoot = (env: Env): string =>
  (env.REMOTE_DEMO_DOMAIN_ROOT || getDefaultDemoDomainRoot(env)).trim().toLowerCase() ||
  getDefaultDemoDomainRoot(env);

const getAppHostOrigin = (env: Env): string => {
  if (env.ENVIRONMENT === 'production') {
    return 'https://app.aglit.ai';
  }
  const devAllowedOrigins =
    typeof (env as Env & { DEV_ALLOWED_ORIGINS?: string }).DEV_ALLOWED_ORIGINS === 'string'
      ? (env as Env & { DEV_ALLOWED_ORIGINS?: string })
          .DEV_ALLOWED_ORIGINS!.split(',')
          .map(entry => entry.trim())
          .filter(Boolean)
      : [];
  const configuredHost =
    devAllowedOrigins.find(origin => origin.includes(':6173')) ||
    (env.DEV_APP_HOST || 'localhost:6173').trim();
  if (/^https?:\/\//i.test(configuredHost)) {
    return configuredHost.replace(/\/$/, '');
  }
  return `http://${configuredHost.replace(/\/$/, '')}`;
};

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

const parseCookie = (cookieHeader: string | null, cookieName: string): string | null => {
  if (!cookieHeader || !cookieName) {
    return null;
  }
  const pairs = cookieHeader
    .split(';')
    .map(part => part.trim())
    .filter(Boolean);
  for (const pair of pairs) {
    const separatorIndex = pair.indexOf('=');
    if (separatorIndex <= 0) {
      continue;
    }
    const name = pair.slice(0, separatorIndex).trim();
    if (name !== cookieName) {
      continue;
    }
    const rawValue = pair.slice(separatorIndex + 1).trim();
    if (!rawValue) {
      return null;
    }
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
};

const stripCookie = (cookieHeader: string, cookieName: string): string | null => {
  const filtered = cookieHeader
    .split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .filter(part => {
      const separatorIndex = part.indexOf('=');
      if (separatorIndex <= 0) {
        return true;
      }
      const name = part.slice(0, separatorIndex).trim();
      return name !== cookieName;
    });
  if (filtered.length === 0) {
    return null;
  }
  return filtered.join('; ');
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

type SubdomainResolutionResult = {
  subdomainHash: string | null;
  source: 'demo-query' | 'demo-referer' | 'demo-cookie' | 'hostname';
  reason?: string;
};

const resolveSubdomainHash = (
  hostname: string,
  url: URL,
  headers: Headers,
  env: Env
): SubdomainResolutionResult => {
  const demoDomainRoot = getDemoDomainRoot(env);
  const normalizedHost = hostname.trim().toLowerCase();
  const demoHostSuffix = `.${demoDomainRoot}`;
  const isLocalDevRootAlias =
    env.ENVIRONMENT !== 'production' &&
    (normalizedHost === 'aglit.ai' ||
      normalizedHost === 'localhost' ||
      normalizedHost === '127.0.0.1' ||
      normalizedHost === '::1');

  if (normalizedHost === demoDomainRoot || isLocalDevRootAlias) {
    const queryDeviceId = normalizeSubdomainHash(url.searchParams.get(DEMO_DEVICE_ID_QUERY_PARAM));
    if (queryDeviceId) {
      return {
        subdomainHash: queryDeviceId,
        source: 'demo-query',
      };
    }

    const referer = headers.get('referer');
    if (referer) {
      try {
        const parsedReferer = new URL(referer);
        if (parsedReferer.hostname.trim().toLowerCase() === demoDomainRoot) {
          const refererDeviceId = normalizeSubdomainHash(
            parsedReferer.searchParams.get(DEMO_DEVICE_ID_QUERY_PARAM)
          );
          if (refererDeviceId) {
            return {
              subdomainHash: refererDeviceId,
              source: 'demo-referer',
            };
          }
        }
      } catch {
        // Ignore invalid referer URL.
      }
    }

    const cookieHash = normalizeSubdomainHash(
      parseCookie(headers.get('cookie'), DEMO_DEVICE_ID_COOKIE_NAME)
    );
    if (cookieHash) {
      return {
        subdomainHash: cookieHash,
        source: 'demo-cookie',
      };
    }

    return {
      subdomainHash: null,
      source: 'demo-query',
      reason: 'missing_demo_hash',
    };
  }

  if (normalizedHost.endsWith(demoHostSuffix)) {
    const extracted = normalizedHost.slice(0, -demoHostSuffix.length);
    const normalized = normalizeSubdomainHash(extracted);
    return normalized
      ? { subdomainHash: normalized, source: 'hostname' }
      : { subdomainHash: null, source: 'hostname', reason: 'invalid_subdomain_hash' };
  }

  if (normalizedHost.endsWith('.aglit.ai')) {
    const extracted = normalizedHost.replace('.aglit.ai', '');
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

const buildDemoDeviceCookie = (deviceId: string, env: Env): string => {
  const attributes = [
    `Path=/`,
    `Max-Age=${DEMO_DEVICE_ID_COOKIE_MAX_AGE_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (env.ENVIRONMENT === 'production') {
    attributes.push('Secure');
  }
  return `${DEMO_DEVICE_ID_COOKIE_NAME}=${encodeURIComponent(deviceId)}; ${attributes.join('; ')}`;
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

const RESERVED_PUBLIC_HOSTS = new Set(['app', 'api', 'demo', 'store', 'www']);

const extractWorkspaceSubdomainCandidate = (hostname: string, env: Env): string | null => {
  const normalizedHost = hostname.trim().toLowerCase();
  const candidateHosts = ['.aglit.ai'];
  if (env.ENVIRONMENT !== 'production') {
    candidateHosts.push(`.${getDemoDomainRoot(env)}`);
  }

  for (const suffix of candidateHosts) {
    if (!normalizedHost.endsWith(suffix)) {
      continue;
    }
    const candidate = normalizedHost.slice(0, -suffix.length);
    if (!candidate || candidate.includes('.') || RESERVED_PUBLIC_HOSTS.has(candidate)) {
      return null;
    }
    return candidate;
  }

  return null;
};

const shouldInjectWorkspaceScope = (pathname: string): boolean => {
  if (pathname === '/' || pathname.length === 0) {
    return true;
  }
  return (
    pathname === '/remote-access/workspace-branding/logo' ||
    pathname.startsWith('/devices/') ||
    pathname === '/remote-access/api' ||
    pathname.startsWith('/remote-access/api/')
  );
};

const shouldProxyWorkspaceSubdomainViaPublicApi = (pathname: string): boolean => {
  return (
    pathname === '/remote-access/assets' ||
    pathname.startsWith('/remote-access/assets/') ||
    pathname === '/remote-access/user/api' ||
    pathname.startsWith('/remote-access/user/api/') ||
    pathname === '/remote-access/workspace-branding/logo' ||
    pathname.startsWith('/devices/') ||
    pathname === '/remote-access/api' ||
    pathname.startsWith('/remote-access/api/') ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/') ||
    pathname === '/companies' ||
    pathname.startsWith('/companies/') ||
    pathname === '/users' ||
    pathname.startsWith('/users/') ||
    pathname === '/subscriptions' ||
    pathname.startsWith('/subscriptions/') ||
    pathname === '/spoof' ||
    pathname.startsWith('/spoof/') ||
    pathname === '/subdomains' ||
    pathname.startsWith('/subdomains/') ||
    pathname === '/push' ||
    pathname.startsWith('/push/')
  );
};

const WORKSPACE_HOST_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
  '/startup-bootstrap.js',
  '/oauth-callback-bridge.js',
  '/xai-logo.ico',
  '/xai-logo.png',
]);

type GeneratedWorkspaceRoutingEntry = {
  workspaceId: string;
  companyId?: string;
};

type ScopedRemoteDeviceRecord = {
  deviceId: string;
  enabled?: boolean;
  lastSeen?: string;
  lastUpdated?: string;
  registeredAt?: string;
  tunnelUrl?: string;
  managedByRegistry?: boolean;
  remoteAccessAllowedEmailPatterns?: string[];
  managedWorkspaces?: Array<{
    workspaceId?: string;
    companyId?: string;
  }>;
};

const REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 10 * 60 * 1000;
const MANAGED_REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';

const GENERATED_WORKSPACE_BY_VANITY_TOKEN = new Map<string, GeneratedWorkspaceRoutingEntry>();
for (const workspace of (generatedEnterpriseWorkspaces.workspaces as Array<
  Record<string, unknown>
> | null) ?? []) {
  const workspaceId =
    typeof workspace.workspaceId === 'string' && workspace.workspaceId.trim().length > 0
      ? workspace.workspaceId.trim()
      : '';
  if (!workspaceId) {
    continue;
  }
  const companyId =
    typeof workspace.companyId === 'string' && workspace.companyId.trim().length > 0
      ? workspace.companyId.trim().toLowerCase()
      : undefined;
  const vanitySubdomains = Array.isArray(workspace.vanitySubdomains)
    ? workspace.vanitySubdomains
    : [];
  for (const token of vanitySubdomains) {
    if (typeof token !== 'string' || token.trim().length === 0) {
      continue;
    }
    const normalizedToken = token.trim().toLowerCase();
    if (GENERATED_WORKSPACE_BY_VANITY_TOKEN.has(normalizedToken)) {
      continue;
    }
    GENERATED_WORKSPACE_BY_VANITY_TOKEN.set(normalizedToken, {
      workspaceId,
      ...(companyId ? { companyId } : {}),
    });
  }
}

const GENERATED_WORKSPACE_ID_BY_VANITY_TOKEN = new Map<string, string>(
  Object.entries(
    (generatedEnterpriseWorkspaces.workspaceIdByVanityToken as
      | Record<string, string>
      | undefined) ?? {}
  )
);

type ScopedRemoteDeviceHealthRecord = {
  lastSeen?: string;
  lastUpdated?: string;
  registeredAt?: string;
  tunnelUrl?: string;
  managedByRegistry?: boolean;
};

const getRemoteDeviceTimestamp = (device: ScopedRemoteDeviceHealthRecord): number => {
  const candidates = [device.lastSeen, device.lastUpdated, device.registeredAt];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      continue;
    }
    const parsed = Date.parse(candidate);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return 0;
};

const isRemoteDeviceHealthy = (device: ScopedRemoteDeviceHealthRecord): boolean => {
  const timestamp = getRemoteDeviceTimestamp(device);
  if (!timestamp) {
    return false;
  }
  const maxAgeMs =
    device.managedByRegistry === true &&
    typeof device.tunnelUrl === 'string' &&
    device.tunnelUrl.trim().length > 0
      ? MANAGED_REMOTE_DEVICE_HEALTHY_MAX_AGE_MS
      : REMOTE_DEVICE_HEALTHY_MAX_AGE_MS;
  return Date.now() - timestamp <= maxAgeMs;
};

const compareScopedRemoteDevices = (
  left: ScopedRemoteDeviceRecord,
  right: ScopedRemoteDeviceRecord
): number => {
  const leftHealthy = isRemoteDeviceHealthy(left);
  const rightHealthy = isRemoteDeviceHealthy(right);
  if (leftHealthy !== rightHealthy) {
    return leftHealthy ? -1 : 1;
  }
  return getRemoteDeviceTimestamp(right) - getRemoteDeviceTimestamp(left);
};

const scopedRemoteDeviceScopePrefix = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string => `workspace-device:scope:${scopeType}:${scopeId}:`;

const listScopedRemoteDevices = async (
  env: Env,
  prefix: string
): Promise<ScopedRemoteDeviceRecord[]> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return [];
  }
  const listed = await env.SCOPED_REMOTE_DEVICES.list({ prefix, limit: 500 });
  const devices: ScopedRemoteDeviceRecord[] = [];
  for (const entry of listed.keys) {
    if (!entry.name.includes(':device:')) {
      continue;
    }
    const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
      if (
        parsed &&
        parsed.enabled !== false &&
        typeof parsed.deviceId === 'string' &&
        parsed.deviceId.trim().length > 0
      ) {
        devices.push(parsed);
      }
    } catch {
      // Ignore malformed rows and continue.
    }
  }
  return devices;
};

const selectPreferredWorkspaceDeviceId = async (
  env: Env,
  companyId: string | undefined,
  workspaceId: string | undefined
): Promise<string | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const devices: ScopedRemoteDeviceRecord[] = [];
  if (companyId) {
    devices.push(
      ...(await listScopedRemoteDevices(env, scopedRemoteDeviceScopePrefix('company', companyId)))
    );
  }
  devices.push(...(await listScopedRemoteDevices(env, GLOBAL_REMOTE_DEVICE_KEY_PREFIX)));
  const normalizedWorkspaceId = workspaceId?.trim() || '';
  const normalizedCompanyId = companyId?.trim().toLowerCase() || '';
  const matchingWorkspaceDevices =
    normalizedWorkspaceId.length > 0
      ? devices.filter(device =>
          Array.isArray(device.managedWorkspaces)
            ? device.managedWorkspaces.some(workspace => {
                const candidateWorkspaceId = workspace?.workspaceId?.trim() || '';
                if (candidateWorkspaceId !== normalizedWorkspaceId) {
                  return false;
                }
                const candidateCompanyId = workspace?.companyId?.trim().toLowerCase() || '';
                return (
                  normalizedCompanyId.length === 0 || candidateCompanyId === normalizedCompanyId
                );
              })
            : false
        )
      : [];
  const candidateDevices = matchingWorkspaceDevices.length > 0 ? matchingWorkspaceDevices : devices;
  candidateDevices.sort(compareScopedRemoteDevices);
  return toPublicRemoteDeviceId(candidateDevices[0]?.deviceId) || null;
};

const toPublicRemoteDeviceId = (deviceId: string | null | undefined): string | null => {
  if (typeof deviceId !== 'string') {
    return null;
  }
  const normalizedDeviceId = deviceId.trim();
  return normalizedDeviceId || null;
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

const buildCanonicalWorkspacePath = (deviceId: string, workspaceId: string): string =>
  `/devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(workspaceId)}`;

const resolveGeneratedWorkspaceIdByVanitySubdomain = (
  subdomain: string | null | undefined
): string | null => {
  if (typeof subdomain !== 'string') {
    return null;
  }
  const normalized = subdomain.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return GENERATED_WORKSPACE_ID_BY_VANITY_TOKEN.get(normalized) ?? null;
};

const resolveGeneratedWorkspaceRoutingEntryByVanitySubdomain = (
  subdomain: string | null | undefined
): GeneratedWorkspaceRoutingEntry | null => {
  if (typeof subdomain !== 'string') {
    return null;
  }
  const normalized = subdomain.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return GENERATED_WORKSPACE_BY_VANITY_TOKEN.get(normalized) ?? null;
};

const extractWorkspaceScopeFromPath = (
  pathname: string
): {
  workspaceId: string | null;
  deviceId: string | null;
} | null => {
  const deviceWorkspaceMatch = pathname.match(/^\/devices\/([^/]+)\/workspaces\/([^/]+)(?:\/.*)?$/);
  if (deviceWorkspaceMatch) {
    return {
      deviceId: decodePathSegment(deviceWorkspaceMatch[1]),
      workspaceId: decodePathSegment(deviceWorkspaceMatch[2]),
    };
  }
  return null;
};

const resolveWorkspaceRuntimeContext = (
  requestUrl: URL,
  headers: Headers
): {
  workspaceId: string | null;
  deviceId: string | null;
} => {
  const workspaceIdFromQuery = requestUrl.searchParams.get('workspaceId')?.trim() || null;
  const scopeFromPath = extractWorkspaceScopeFromPath(requestUrl.pathname);
  const hashFromQuery = normalizeSubdomainHash(
    requestUrl.searchParams.get(DEMO_DEVICE_ID_QUERY_PARAM)
  );
  const deviceIdFromQuery =
    requestUrl.searchParams.get('deviceId')?.trim() || hashFromQuery || null;
  const effectiveWorkspaceId = workspaceIdFromQuery || scopeFromPath?.workspaceId || null;
  const effectiveDeviceId = deviceIdFromQuery || scopeFromPath?.deviceId || null;
  if (effectiveWorkspaceId && effectiveDeviceId) {
    return {
      workspaceId: effectiveWorkspaceId,
      deviceId: effectiveDeviceId,
    };
  }

  const cookieHeader = headers.get('cookie');
  const cookieDeviceId =
    parseCookie(cookieHeader, 'aglit_chat_device_id') ||
    parseCookie(cookieHeader, DEMO_DEVICE_ID_COOKIE_NAME);
  const referer = headers.get('referer');
  if (!referer) {
    return {
      workspaceId: effectiveWorkspaceId,
      deviceId: effectiveDeviceId || cookieDeviceId,
    };
  }

  try {
    const refererUrl = new URL(referer, requestUrl);
    const refererScope = extractWorkspaceScopeFromPath(refererUrl.pathname);
    return {
      workspaceId: effectiveWorkspaceId || refererScope?.workspaceId || null,
      deviceId:
        effectiveDeviceId ||
        refererScope?.deviceId ||
        normalizeSubdomainHash(refererUrl.searchParams.get(DEMO_DEVICE_ID_QUERY_PARAM)) ||
        refererUrl.searchParams.get('deviceId')?.trim() ||
        cookieDeviceId ||
        null,
    };
  } catch {
    return {
      workspaceId: effectiveWorkspaceId,
      deviceId: effectiveDeviceId || cookieDeviceId,
    };
  }
};

const resolveWorkspaceHostRedirectUrl = async (params: {
  env: Env;
  requestUrl: URL;
  request: Request;
  originalHost: string;
  workspaceSubdomainCandidate: string;
}): Promise<URL | null> => {
  const routingEntry = resolveGeneratedWorkspaceRoutingEntryByVanitySubdomain(
    params.workspaceSubdomainCandidate
  );
  if (!routingEntry?.workspaceId) {
    return null;
  }

  const requestedDeviceId = params.requestUrl.searchParams.get('deviceId')?.trim() || '';
  const selectedDeviceId =
    toPublicRemoteDeviceId(requestedDeviceId) ||
    (await selectPreferredWorkspaceDeviceId(
      params.env,
      routingEntry.companyId,
      routingEntry.workspaceId
    ));
  if (!selectedDeviceId) {
    return null;
  }

  const redirectUrl = new URL(params.requestUrl.toString());
  redirectUrl.protocol = 'https:';
  redirectUrl.host = params.originalHost;
  redirectUrl.pathname = buildCanonicalWorkspacePath(selectedDeviceId, routingEntry.workspaceId);
  const nextParams = new URLSearchParams(params.requestUrl.search);
  nextParams.delete('workspaceId');
  nextParams.delete('deviceId');
  nextParams.delete('redirectTo');
  nextParams.delete('login');
  if (!nextParams.has('mode')) {
    nextParams.set('mode', 'chat');
  }
  redirectUrl.search = nextParams.toString();
  return redirectUrl;
};

const shouldProxyDemoRequestViaAppHost = (pathname: string): boolean => {
  if (pathname === '/' || pathname.length === 0) {
    return true;
  }

  return (
    pathname.startsWith('/api') ||
    pathname.startsWith('/auth') ||
    pathname.startsWith('/remote-access/api') ||
    pathname.startsWith('/agents') ||
    pathname.startsWith('/chats') ||
    pathname.startsWith('/models')
  );
};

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

const shouldProxyWorkspaceRequestViaLocalPublicApi = (pathname: string): boolean => {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/api' ||
    pathname.startsWith('/auth/') ||
    pathname === '/auth' ||
    pathname.startsWith('/remote-access/user/api/') ||
    pathname === '/remote-access/user/api' ||
    pathname.startsWith('/remote-access/api/') ||
    pathname === '/remote-access/api' ||
    pathname.startsWith('/companies/') ||
    pathname === '/companies' ||
    pathname.startsWith('/users/') ||
    pathname === '/users' ||
    pathname.startsWith('/subscriptions/') ||
    pathname === '/subscriptions' ||
    pathname.startsWith('/spoof/') ||
    pathname === '/spoof' ||
    pathname.startsWith('/subdomains/') ||
    pathname === '/subdomains' ||
    pathname.startsWith('/push/') ||
    pathname === '/push'
  );
};

const shouldPreferWorkspaceHostFallback = (pathname: string): boolean => {
  return (
    pathname === '/' ||
    pathname === '/workspaces' ||
    pathname.startsWith('/workspaces/') ||
    pathname === '/remote-access/workspaces' ||
    pathname.startsWith('/remote-access/workspaces/') ||
    pathname === '/remote-access/assets' ||
    pathname.startsWith('/remote-access/assets/') ||
    pathname.startsWith('/devices/') ||
    shouldProxyWorkspaceRequestViaLocalPublicApi(pathname) ||
    shouldProxyWorkspaceSubdomainViaPublicApi(pathname) ||
    pathname.startsWith('/assets/') ||
    WORKSPACE_HOST_ROOT_ASSET_PATHS.has(pathname)
  );
};

const isWorkspaceHostEntryPath = (pathname: string): boolean => {
  return (
    pathname === '/' ||
    pathname === '/workspaces' ||
    pathname.startsWith('/workspaces/') ||
    pathname === '/remote-access/workspaces' ||
    pathname.startsWith('/remote-access/workspaces/')
  );
};

const buildWorkspaceProxyUrl = (url: URL, env: Env, headers: Headers): URL => {
  const pathScope = extractWorkspaceScopeFromPath(url.pathname);
  const targetPath = url.pathname;
  const isWorkspacePagePath = targetPath.startsWith('/devices/');
  const isRemoteWorkspaceApiPath =
    targetPath === '/remote-access/api' || targetPath.startsWith('/remote-access/api/');
  const proxyOrigin =
    env.ENVIRONMENT !== 'production' && shouldProxyWorkspaceRequestViaLocalPublicApi(targetPath)
      ? getLocalPublicApiOrigin()
      : env.ENVIRONMENT !== 'production' && isWorkspacePagePath
        ? getLocalDesktopViteOrigin()
        : env.ENVIRONMENT !== 'production' && isRemoteWorkspaceApiPath
          ? getLocalPublicApiOrigin()
          : getAppHostOrigin(env);
  const proxyUrl = new URL(`${proxyOrigin}${targetPath}`);
  proxyUrl.search = url.search;
  const workspaceContext = resolveWorkspaceRuntimeContext(url, headers);
  if (shouldInjectWorkspaceScope(targetPath)) {
    const effectiveWorkspaceId = workspaceContext.workspaceId || pathScope?.workspaceId || null;
    if (effectiveWorkspaceId && !proxyUrl.searchParams.has('workspaceId')) {
      proxyUrl.searchParams.set('workspaceId', effectiveWorkspaceId);
    }
    const effectiveDeviceId = workspaceContext.deviceId || pathScope?.deviceId || null;
    if (effectiveDeviceId && !proxyUrl.searchParams.has('deviceId')) {
      proxyUrl.searchParams.set('deviceId', effectiveDeviceId);
    }
  }
  return proxyUrl;
};

const buildDemoAppProxyUrl = (url: URL, env: Env, headers: Headers): URL => {
  const proxyOrigin =
    env.ENVIRONMENT !== 'production' && shouldProxyWorkspaceRequestViaLocalPublicApi(url.pathname)
      ? getLocalPublicApiOrigin()
      : env.ENVIRONMENT !== 'production' && isLocalViteAssetPath(url.pathname)
        ? getLocalDesktopViteOrigin()
        : env.ENVIRONMENT !== 'production' && url.pathname.startsWith('/devices/')
          ? getLocalDesktopViteOrigin()
          : getAppHostOrigin(env);
  const proxyUrl = new URL(`${proxyOrigin}${url.pathname}`);
  proxyUrl.search = url.search;
  if (shouldInjectWorkspaceScope(url.pathname)) {
    const workspaceContext = resolveWorkspaceRuntimeContext(url, headers);
    if (workspaceContext.workspaceId && !proxyUrl.searchParams.has('workspaceId')) {
      proxyUrl.searchParams.set('workspaceId', workspaceContext.workspaceId);
    }
    if (workspaceContext.deviceId && !proxyUrl.searchParams.has('deviceId')) {
      proxyUrl.searchParams.set('deviceId', workspaceContext.deviceId);
    }
  }
  return proxyUrl;
};

const buildProxyRequest = (
  url: URL,
  request: Request,
  originalHost: string,
  options: { preserveOriginalHost?: boolean } = {}
): Request => {
  const headers = new Headers(request.headers);
  if (options.preserveOriginalHost !== false) {
    headers.set('x-forwarded-host', originalHost);
    headers.set('x-original-host', originalHost);
  } else {
    headers.delete('x-forwarded-host');
    headers.delete('x-original-host');
    headers.delete('X-Forwarded-Host');
    headers.delete('X-Original-Host');
  }
  headers.delete('host');
  headers.delete('Host');
  const method = request.method;
  const body = method === 'GET' || method === 'HEAD' ? undefined : request.body;
  return new Request(url.toString(), {
    method,
    headers,
    body,
    ...(body ? ({ duplex: 'half' } as const) : {}),
    redirect: 'manual',
  });
};

const proxyWorkspaceSubdomainViaPublicApi = (
  env: Env,
  url: URL,
  request: Request,
  originalHost: string,
  proxiedUrlOverride?: URL
): Promise<Response> | null => {
  const serviceUrl = proxiedUrlOverride
    ? new URL(proxiedUrlOverride.toString())
    : new URL(url.toString());
  if (
    env.ENVIRONMENT !== 'production' ||
    !env.PUBLIC_API ||
    !shouldProxyWorkspaceSubdomainViaPublicApi(serviceUrl.pathname)
  ) {
    return null;
  }

  const workspaceContext = resolveWorkspaceRuntimeContext(url, request.headers);
  if (
    shouldInjectWorkspaceScope(serviceUrl.pathname) ||
    serviceUrl.pathname.startsWith('/workspaces/')
  ) {
    if (workspaceContext.workspaceId && !serviceUrl.searchParams.has('workspaceId')) {
      serviceUrl.searchParams.set('workspaceId', workspaceContext.workspaceId);
    }
    if (workspaceContext.deviceId && !serviceUrl.searchParams.has('deviceId')) {
      serviceUrl.searchParams.set('deviceId', workspaceContext.deviceId);
    }
  }

  const proxiedRequest = buildProxyRequest(serviceUrl, request, originalHost);
  const bindingRequest = new Request(proxiedRequest.url, proxiedRequest);
  return env.PUBLIC_API.fetch(bindingRequest as never) as unknown as Promise<Response>;
};

const buildWorkspaceFallbackResponse = async (options: {
  env: Env;
  url: URL;
  request: Request;
  originalHost: string;
  workspaceSubdomainCandidate: string;
  logEventContext: {
    c: any;
    hostname: string;
    subdomainHash: string;
  };
}): Promise<Response | null> => {
  const { env, url, request, originalHost, workspaceSubdomainCandidate, logEventContext } = options;

  if (!shouldPreferWorkspaceHostFallback(url.pathname)) {
    return null;
  }

  if (isWorkspaceHostEntryPath(url.pathname)) {
    const redirectUrl = await resolveWorkspaceHostRedirectUrl({
      env,
      requestUrl: url,
      request,
      originalHost,
      workspaceSubdomainCandidate,
    });
    if (redirectUrl) {
      logEvent(logEventContext.c, 'WORKSPACE_HOST_REDIRECT', {
        hostname: logEventContext.hostname,
        subdomainHash: workspaceSubdomainCandidate,
        redirectUrl: redirectUrl.toString(),
      });
      return Response.redirect(redirectUrl.toString(), 302);
    }

    const fallbackRedirectUrl = new URL(url.toString());
    const fallbackWorkspaceId =
      resolveGeneratedWorkspaceIdByVanitySubdomain(workspaceSubdomainCandidate) || '';
    fallbackRedirectUrl.protocol = 'https:';
    fallbackRedirectUrl.host = originalHost;
    fallbackRedirectUrl.pathname = fallbackWorkspaceId
      ? `/workspaces/${encodeURIComponent(fallbackWorkspaceId)}`
      : '/workspaces';
    const fallbackParams = new URLSearchParams(url.search);
    fallbackParams.delete('redirectTo');
    fallbackParams.delete('login');
    if (fallbackWorkspaceId) {
      fallbackParams.set('workspaceId', fallbackWorkspaceId);
    }
    if (!fallbackParams.has('mode')) {
      fallbackParams.set('mode', 'chat');
    }
    fallbackRedirectUrl.search = fallbackParams.toString();
    logEvent(logEventContext.c, 'WORKSPACE_HOST_REDIRECT', {
      hostname: logEventContext.hostname,
      subdomainHash: workspaceSubdomainCandidate,
      redirectUrl: fallbackRedirectUrl.toString(),
    });
    return Response.redirect(fallbackRedirectUrl.toString(), 302);
  }

  const proxyUrl = buildWorkspaceProxyUrl(url, env, request.headers);
  logEvent(logEventContext.c, 'WORKSPACE_HOST_PROXY', {
    hostname: logEventContext.hostname,
    subdomainHash: workspaceSubdomainCandidate,
    proxyUrl: proxyUrl.toString(),
  });

  const serviceBindingResponse = proxyWorkspaceSubdomainViaPublicApi(
    env,
    url,
    request,
    originalHost,
    proxyUrl
  );
  if (serviceBindingResponse) {
    return serviceBindingResponse;
  }

  const proxiedRequest = buildProxyRequest(proxyUrl, request, originalHost, {
    preserveOriginalHost: true,
  });
  return fetch(proxiedRequest);
};

// Health check endpoint
app.get('/health', async c => {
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
  const requestHostHeader =
    c.req.header(AGLIT_PROXY_TARGET_HOST_HEADER) ??
    c.req.header('x-forwarded-host') ??
    c.req.header('host') ??
    c.req.header('Host') ??
    url.host;
  const requestHostWithPort =
    requestHostHeader
      .split(',')
      .map(entry => entry.trim())
      .find(Boolean) || url.host;
  const hostname = requestHostWithPort.replace(/:\d+$/, '').trim().toLowerCase() || url.hostname;
  const demoDomainRoot = getDemoDomainRoot(c.env as Env);

  // Exclude app.aglit.ai - let Cloudflare Pages handle it
  if (hostname === 'app.aglit.ai') {
    return fetch(c.req.raw);
  }

  // Exclude store.aglit.ai - handled by public-api worker
  if (hostname === 'store.aglit.ai') {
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

  logEvent(c, 'REQUEST_START', {
    hostname,
    path: url.pathname,
    query: url.search,
    method: c.req.method,
    userAgent: c.req.header('user-agent'),
    referer: c.req.header('referer'),
    ip: c.req.header('cf-connecting-ip'),
  });

  const workspaceSubdomainCandidate = extractWorkspaceSubdomainCandidate(hostname, c.env as Env);
  const shouldUseWorkspaceFallback = Boolean(
    workspaceSubdomainCandidate && shouldPreferWorkspaceHostFallback(url.pathname)
  );
  if (workspaceSubdomainCandidate && shouldUseWorkspaceFallback) {
    const workspaceFallbackResponse = await buildWorkspaceFallbackResponse({
      env: c.env as Env,
      url,
      request: c.req.raw,
      originalHost: requestHostWithPort,
      workspaceSubdomainCandidate,
      logEventContext: {
        c,
        hostname,
        subdomainHash: workspaceSubdomainCandidate,
      },
    });
    if (workspaceFallbackResponse) {
      return workspaceFallbackResponse;
    }
  }
  const resolved = resolveSubdomainHash(hostname, url, c.req.raw.headers, c.env as Env);
  const subdomainHash = resolved.subdomainHash;
  if (!subdomainHash) {
    if (workspaceSubdomainCandidate) {
      const workspaceFallbackResponse = await buildWorkspaceFallbackResponse({
        env: c.env as Env,
        url,
        request: c.req.raw,
        originalHost: requestHostWithPort,
        workspaceSubdomainCandidate,
        logEventContext: {
          c,
          hostname,
          subdomainHash: workspaceSubdomainCandidate,
        },
      });
      if (workspaceFallbackResponse) {
        return workspaceFallbackResponse;
      }
    }

    const reason = resolved.reason || 'invalid_domain';
    logEvent(c, 'REQUEST_BLOCKED', {
      hostname,
      reason,
      responseTime: Date.now() - startTime,
    });
    if (reason === 'missing_demo_hash') {
      if (
        (c.env as Env).ENVIRONMENT !== 'production' &&
        (isLocalViteAssetPath(url.pathname) ||
          url.pathname.startsWith('/devices/') ||
          shouldProxyWorkspaceRequestViaLocalPublicApi(url.pathname) ||
          shouldProxyWorkspaceSubdomainViaPublicApi(url.pathname))
      ) {
        const proxyUrl = buildDemoAppProxyUrl(url, c.env as Env, c.req.raw.headers);
        logEvent(c, 'DEMO_VITE_ASSET_PROXY', {
          hostname,
          proxyUrl: proxyUrl.toString(),
          pathname: url.pathname,
        });
        const proxiedRequest = buildProxyRequest(proxyUrl, c.req.raw, requestHostWithPort);
        return fetch(proxiedRequest);
      }
      return c.json(
        {
          error: 'Missing demo device id',
          hostname,
          message: `Use ${DEMO_DEVICE_ID_QUERY_PARAM}=<device id> on https://${demoDomainRoot}`,
        },
        400
      );
    }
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

  if (
    (c.env as Env).ENVIRONMENT !== 'production' &&
    (isLocalViteAssetPath(url.pathname) ||
      url.pathname.startsWith('/devices/') ||
      shouldProxyWorkspaceRequestViaLocalPublicApi(url.pathname) ||
      shouldProxyWorkspaceSubdomainViaPublicApi(url.pathname))
  ) {
    const proxyUrl = buildDemoAppProxyUrl(url, c.env as Env, c.req.raw.headers);
    logEvent(c, 'DEMO_VITE_ASSET_PROXY', {
      hostname,
      subdomainHash,
      proxyUrl: proxyUrl.toString(),
      pathname: url.pathname,
    });

    const proxiedRequest = buildProxyRequest(proxyUrl, c.req.raw, requestHostWithPort);
    return fetch(proxiedRequest);
  }

  if (shouldProxyDemoRequestViaAppHost(url.pathname) && !shouldUseWorkspaceFallback) {
    const proxyUrl = buildDemoAppProxyUrl(url, c.env as Env, c.req.raw.headers);
    logEvent(c, 'DEMO_APP_PROXY', {
      hostname,
      subdomainHash,
      proxyUrl: proxyUrl.toString(),
    });

    const proxiedRequest = buildProxyRequest(proxyUrl, c.req.raw, requestHostWithPort);
    return fetch(proxiedRequest);
  }

  // Look up subdomain registration
  try {
    const storage = c.get('storage');
    const registration = await storage.get<SubdomainRegistration>(
      'subdomain-registry',
      subdomainHash
    );

    if (!registration) {
      if (workspaceSubdomainCandidate && shouldUseWorkspaceFallback) {
        const workspaceFallbackResponse = await buildWorkspaceFallbackResponse({
          env: c.env as Env,
          url,
          request: c.req.raw,
          originalHost: requestHostWithPort,
          workspaceSubdomainCandidate,
          logEventContext: {
            c,
            hostname,
            subdomainHash: workspaceSubdomainCandidate,
          },
        });
        if (workspaceFallbackResponse) {
          return workspaceFallbackResponse;
        }
      }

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
        if (key.toLowerCase() === 'cookie') {
          const strippedCookie = stripCookie(value, DEMO_DEVICE_ID_COOKIE_NAME);
          if (strippedCookie) {
            headers.set(key, strippedCookie);
          }
          return;
        }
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
          if (
            hostname === demoDomainRoot &&
            !rewrittenLocationUrl.searchParams.has(DEMO_DEVICE_ID_QUERY_PARAM)
          ) {
            rewrittenLocationUrl.searchParams.set(DEMO_DEVICE_ID_QUERY_PARAM, subdomainHash);
          }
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

    if (
      resolved.source === 'demo-query' &&
      (hostname === demoDomainRoot || (c.env as Env).ENVIRONMENT !== 'production')
    ) {
      responseHeaders.append('set-cookie', buildDemoDeviceCookie(subdomainHash, c.env as Env));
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
