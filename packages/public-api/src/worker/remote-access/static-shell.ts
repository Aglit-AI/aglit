import { namespaceDesktopViteResponse } from '../../../infra/scripts/local-vite-response-namespace';
import { infoLog } from '../../core/info-logging';
import type { RemoteChatEnv } from './contracts';
import { buildDeterministicDeviceApiOrigin, resolveDeviceTunnelOrigin } from './device-registry';
import managedDeviceRegistry from '../../../../pipeline-app/data/managed-device-registry.json';
import {
  applySecurityHeaders,
  getAppBaseUrl,
  hasDevOrigins,
  parseAllowedOrigins,
} from './http-security';

const STATIC_CONTENT_ORIGIN = 'https://static-chat';
const MIME_TYPE_LOOKUP: Readonly<Record<string, string>> = {
  '.js': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.html': 'text/html; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=UTF-8',
};

let cachedStaticBaseChatHtml: string | null = null;
let staticAssetManifest: Record<string, string> | null = null;
let loggedTemplateSource = false;

const VITE_DEV_FETCH_TIMEOUT_MS = 4000;

const fetchViteDev = (url: string, method = 'GET'): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VITE_DEV_FETCH_TIMEOUT_MS);
  return fetch(url, { method, signal: controller.signal }).finally(() => clearTimeout(timer));
};

/** Shown while desktop Vite is down or restarting. Not cached, so the next request can use Vite. */
export const buildViteDevRecoveryDocument = (): string => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Aglit</title>
    <meta http-equiv="refresh" content="2" />
    <style>
      html, body { margin: 0; min-height: 100%; background: #fbfbfc; color: #171717; }
      body { display: flex; align-items: center; justify-content: center; font: 14px/1.45 -apple-system, BlinkMacSystemFont, sans-serif; }
      p { margin: 0; max-width: 28rem; padding: 1.5rem; }
    </style>
  </head>
  <body>
    <p>Desktop dev server is restarting. This page reloads automatically.</p>
    <script>setTimeout(function () { location.reload(); }, 2000);</script>
  </body>
</html>`;

const withoutTrailingSlash = (value: string): string => {
  let result = value;
  while (result.length > 1 && result.endsWith('/')) {
    result = result.slice(0, -1);
  }
  return result;
};

const withoutLeadingSlashes = (value: string): string => {
  let result = value;
  while (result.startsWith('/')) {
    result = result.slice(1);
  }
  return result;
};

const hostnameWithoutPort = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    const closingBracket = trimmed.indexOf(']');
    return closingBracket >= 0 ? trimmed.slice(0, closingBracket + 1).toLowerCase() : trimmed;
  }
  const colonIndex = trimmed.lastIndexOf(':');
  return (colonIndex > 0 ? trimmed.slice(0, colonIndex) : trimmed).toLowerCase();
};

const normalizeHostname = (hostname: string): string => {
  const normalized = hostname.trim().toLowerCase();
  return normalized.startsWith('[') && normalized.endsWith(']')
    ? normalized.slice(1, -1)
    : normalized;
};

export const shouldUseAbsoluteViteDevUrls = (
  requestHostname: string,
  clientHint: string | null,
  isLocalDevRequest = false
): boolean => {
  if (clientHint?.trim().toLowerCase() === 'mobile') {
    return false;
  }
  if (isLocalDevRequest) {
    return true;
  }
  const normalized = normalizeHostname(requestHostname);
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '0.0.0.0';
};

export const resolveDevelopmentRemoteApiBaseUrl = (
  requestHostname: string,
  loopbackPublicApiOrigin: string,
  apiPath: string
): string => {
  const normalized = normalizeHostname(requestHostname);
  if (normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '0.0.0.0') {
    return `${withoutTrailingSlash(loopbackPublicApiOrigin)}${apiPath}`;
  }
  return apiPath;
};

const isViteDevPath = (path: string): boolean =>
  path.startsWith('/src/') ||
  path.startsWith('/@vite') ||
  path.startsWith('/@react-refresh') ||
  path.startsWith('/@fs/') ||
  path.startsWith('/node_modules/.vite/');

const transformViteTemplate = async (
  html: string,
  viteServerUrl: string,
  useAbsoluteUrls: boolean
): Promise<string> => {
  const viteOrigin = withoutTrailingSlash(viteServerUrl);
  const cacheBust = Date.now().toString();
  const rewriter = new HTMLRewriter();

  for (const attribute of ['src', 'href'] as const) {
    rewriter.on(`[${attribute}]`, {
      element(element) {
        const rawValue = element.getAttribute(attribute);
        if (!rawValue) {
          return;
        }
        let path = rawValue;
        try {
          const parsed = new URL(rawValue, viteOrigin);
          if (parsed.origin !== new URL(viteOrigin).origin || !isViteDevPath(parsed.pathname)) {
            return;
          }
          path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
        } catch {
          return;
        }
        if (path.startsWith('/src/main.tsx')) {
          path = `/src/main.tsx?aglitRemoteDevBust=${cacheBust}`;
        }
        element.setAttribute(attribute, useAbsoluteUrls ? `${viteOrigin}${path}` : path);
      },
    });
  }

  if (
    html.includes('window.$RefreshSig$ = () => (type) => type;') &&
    !html.includes('window.__vite_plugin_react_preamble_installed__ = true;')
  ) {
    rewriter.on('head', {
      element(element) {
        element.prepend(
          '<script>window.__vite_plugin_react_preamble_installed__ = true; window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type;</script>',
          { html: true }
        );
      },
    });
  }

  const transformed = await rewriter
    .transform(new Response(html, { headers: { 'content-type': 'text/html' } }))
    .text();
  // Same-origin app and desktop Vite servers both expose /src/main.tsx.
  // Keep remote modules in the existing desktop namespace, including inline imports.
  return useAbsoluteUrls ? transformed : namespaceDesktopViteResponse(transformed);
};

export const isVersionedRemoteAssetPath = (assetKey: string): boolean => {
  const normalizedKey = withoutLeadingSlashes(assetKey);
  if (!normalizedKey.startsWith('assets/') || normalizedKey.startsWith('assets/company-assets/')) {
    return false;
  }
  const filename = normalizedKey.split('/').pop() ?? '';
  const extensionIndex = filename.lastIndexOf('.');
  if (extensionIndex <= 0) {
    return false;
  }
  const version = filename.slice(0, extensionIndex);
  return (
    version.length >= 8 &&
    [...version].every(character => {
      const code = character.charCodeAt(0);
      return (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        character === '_' ||
        character === '-'
      );
    })
  );
};

export const getRemoteAssetCacheControl = (assetKey: string): string =>
  isVersionedRemoteAssetPath(assetKey)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=300';

const guessMimeType = (assetPath: string): string => {
  const dotIndex = assetPath.lastIndexOf('.');
  const extension = dotIndex < 0 ? '' : assetPath.slice(dotIndex).toLowerCase();
  return MIME_TYPE_LOOKUP[extension] ?? 'application/octet-stream';
};

const logTemplateSource = (message: string, details?: Record<string, unknown>): void => {
  if (loggedTemplateSource) {
    return;
  }
  loggedTemplateSource = true;
  infoLog('[RemoteChatProxy]', message, ...(details ? [details] : []));
};

const getStaticAssetManifest = (env: RemoteChatEnv): Record<string, string> | null => {
  if (staticAssetManifest) {
    return staticAssetManifest;
  }
  if (!env.__STATIC_CONTENT_MANIFEST) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(env.__STATIC_CONTENT_MANIFEST);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    staticAssetManifest = Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    );
    return staticAssetManifest;
  } catch (error) {
    console.error('[RemoteChatProxy] Failed to parse __STATIC_CONTENT_MANIFEST', error);
    return null;
  }
};

export type StaticChatTemplateOptions = {
  allowViteDev?: boolean;
  preserveRelativeViteDevUrls?: boolean;
  useAbsoluteViteDevUrls?: boolean;
};

export const loadStaticChatTemplate = async (
  env: RemoteChatEnv,
  options: StaticChatTemplateOptions = {}
): Promise<string> => {
  const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
  const expectViteDev = Boolean(viteServerUrl) && options.allowViteDev !== false;
  if (viteServerUrl && expectViteDev) {
    try {
      const response = await fetchViteDev(`${viteServerUrl}/index.html`);
      if (response.ok) {
        const html = await transformViteTemplate(
          await response.text(),
          viteServerUrl,
          options.useAbsoluteViteDevUrls === true
        );
        logTemplateSource('Using Vite dev HTML', { viteServerUrl });
        return html;
      }
      console.warn('[RemoteChatProxy] Vite template request failed', response.status);
    } catch (error) {
      console.warn('[RemoteChatProxy] Vite template unavailable; waiting for it to recover', error);
    }
    return buildViteDevRecoveryDocument();
  }

  if (cachedStaticBaseChatHtml) {
    return cachedStaticBaseChatHtml;
  }

  if (env.ASSETS?.fetch) {
    try {
      const response = await env.ASSETS.fetch(new Request(`${STATIC_CONTENT_ORIGIN}/index.html`));
      if (response.ok) {
        cachedStaticBaseChatHtml = await response.text();
        logTemplateSource('Using assets binding template');
        return cachedStaticBaseChatHtml;
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Assets binding template unavailable', error);
    }
  }

  const manifest = getStaticAssetManifest(env);
  if (env.__STATIC_CONTENT && manifest) {
    const storageKey =
      manifest['index.html'] ?? manifest['./index.html'] ?? manifest['/index.html'];
    if (storageKey) {
      const html = await env.__STATIC_CONTENT.get(storageKey, 'text');
      if (html) {
        cachedStaticBaseChatHtml = html;
        logTemplateSource('Using static content template');
        return html;
      }
    }
  }

  const appBaseUrl = getAppBaseUrl(env);
  for (const candidate of [`${appBaseUrl}/remote-access`, `${appBaseUrl}/`]) {
    try {
      const response = await fetch(candidate);
      if (response.ok) {
        const html = await response.text();
        if (html.toLowerCase().includes('<html')) {
          cachedStaticBaseChatHtml = html;
          logTemplateSource('Using app page fallback template', { appBaseUrl });
          return html;
        }
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] App template fallback unavailable', { candidate, error });
    }
  }
  throw new Error('Failed to load chat template from configured assets');
};

export const fetchStaticAsset = async (
  env: RemoteChatEnv,
  assetKey: string,
  method: string,
  options: { allowViteDev?: boolean } = {}
): Promise<Response | null> => {
  const normalizedKey = withoutLeadingSlashes(assetKey).split('?')[0].split('#')[0];
  if (!normalizedKey) {
    return null;
  }
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { Allow: 'GET, HEAD, OPTIONS' } });
  }
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD, OPTIONS' },
    });
  }
  const isUnexpectedHtml = (response: Response): boolean =>
    normalizedKey.startsWith('assets/') &&
    guessMimeType(normalizedKey) !== 'text/html; charset=UTF-8' &&
    (response.headers.get('content-type') ?? '').toLowerCase().includes('text/html');

  const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
  if (viteServerUrl && options.allowViteDev !== false) {
    try {
      const response = await fetchViteDev(`${viteServerUrl}/${normalizedKey}`, upperMethod);
      if (response.ok && !isUnexpectedHtml(response)) {
        return response;
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Vite asset unavailable', { normalizedKey, error });
    }
  }

  if (env.ASSETS?.fetch) {
    try {
      const response = await env.ASSETS.fetch(
        new Request(`${STATIC_CONTENT_ORIGIN}/${normalizedKey}`, { method: upperMethod })
      );
      if (response.ok && !isUnexpectedHtml(response)) {
        const headers = new Headers(response.headers);
        headers.set('Cache-Control', getRemoteAssetCacheControl(normalizedKey));
        return new Response(response.body, { status: response.status, headers });
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Assets binding request failed', { normalizedKey, error });
    }
  }

  const manifest = getStaticAssetManifest(env);
  if (env.__STATIC_CONTENT && manifest) {
    const storageKey =
      manifest[normalizedKey] ?? manifest[`./${normalizedKey}`] ?? manifest[`/${normalizedKey}`];
    if (storageKey) {
      const body = await env.__STATIC_CONTENT.get(storageKey, 'arrayBuffer');
      if (body) {
        const headers = new Headers({
          'Content-Type': guessMimeType(normalizedKey),
          'Cache-Control': getRemoteAssetCacheControl(normalizedKey),
        });
        return new Response(upperMethod === 'HEAD' ? null : body, { status: 200, headers });
      }
    }
  }

  try {
    const response = await fetch(`${getAppBaseUrl(env)}/${normalizedKey}`, { method: upperMethod });
    if (response.ok && !isUnexpectedHtml(response)) {
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', getRemoteAssetCacheControl(normalizedKey));
      return new Response(response.body, { status: response.status, headers });
    }
  } catch (error) {
    console.warn('[RemoteChatProxy] App asset fallback unavailable', { normalizedKey, error });
  }
  return null;
};

export const getScopedAssetRelativePath = (
  scopePrefix: string,
  forwardedPath: string
): string | null => {
  if (!forwardedPath.startsWith(scopePrefix)) {
    return null;
  }
  const relative = withoutLeadingSlashes(forwardedPath.slice(scopePrefix.length));
  if (
    !relative ||
    relative.startsWith('api/') ||
    relative.startsWith('user/api/') ||
    relative.startsWith('public/api/')
  ) {
    return null;
  }
  return relative;
};

export const isRemoteRuntimeApiPath = (pathname: string): boolean =>
  pathname.startsWith('/remote-access/api') ||
  pathname.startsWith('/remote-access/user/api') ||
  pathname.startsWith('/remote-access/public/api');

export const resolveUpstreamForwardedPath = (pathname: string): string => {
  const userChatPrefix = '/remote-access/user/api/chats';
  if (pathname === userChatPrefix) {
    return '/remote-access/api/chats';
  }
  if (pathname.startsWith(`${userChatPrefix}/`)) {
    return `/remote-access/api/chats/${pathname.slice(`${userChatPrefix}/`.length)}`;
  }
  return pathname;
};

export const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized.endsWith('.localhost')
  );
};

export const isLocalDevSurfaceHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostnameWithoutPort(hostname));
  if (!normalized) {
    return false;
  }
  return (
    isLoopbackHostname(normalized) ||
    normalized === 'console.aglit.app' ||
    normalized.endsWith('.aglit.app') ||
    normalized === 'console.aglit.test' ||
    normalized.endsWith('.aglit.test')
  );
};

export const isLocalDevRemoteSurfaceRequest = (request: Request, env: RemoteChatEnv): boolean => {
  if (env.ENVIRONMENT === 'production') {
    return false;
  }
  if (request.headers.get('x-aglit-local-dev-surface') === '1') {
    return true;
  }
  if (isLocalDevSurfaceHostname(new URL(request.url).hostname)) {
    return true;
  }
  const host = hostnameWithoutPort(request.headers.get('host') ?? '');
  if (host && isLocalDevSurfaceHostname(host)) {
    return true;
  }
  const forwardedHost = hostnameWithoutPort(
    request.headers.get('x-forwarded-host') ??
      request.headers.get('x-original-host') ??
      request.headers.get('x-aglit-original-host') ??
      ''
  );
  return Boolean(forwardedHost) && isLocalDevSurfaceHostname(forwardedHost);
};

export const getLocalDevRemoteAccessOrigin = (env: RemoteChatEnv): string =>
  withoutTrailingSlash(
    env.DEV_REMOTE_ACCESS_ORIGIN?.trim() ||
      `http://127.0.0.1:${env.REMOTE_ACCESS_SERVER_PORT?.trim() || '49118'}`
  );

type DeviceTunnelRegistry = {
  get<T>(key: string, type: 'json'): Promise<T | null>;
};

type DeviceTunnelRegistration = {
  status?: string;
  mcpServerInfo?: { tunnelUrl?: string };
};

const managedDeviceIds = new Set(
  managedDeviceRegistry
    .map(device => device.deviceId?.trim().toLowerCase())
    .filter((deviceId): deviceId is string => Boolean(deviceId))
);

/** Routing only. Authentication and device authorization remain caller-owned. */
export const resolveRegisteredDeviceTunnelOrigin = async (
  deviceId: string | null | undefined,
  env: RemoteChatEnv & { SUBDOMAIN_REGISTRY?: DeviceTunnelRegistry }
): Promise<string | null> => {
  const normalizedDeviceId = deviceId?.trim().toLowerCase();
  if (!normalizedDeviceId) return null;
  // Production managed devices use stable named tunnels. The subdomain proxy
  // already forwards these aliases without registration. A missing registration
  // must not cost a KV read on every authenticated API/employee request.
  // Development retains registered origins, including isolated localhost squads.
  if (env.ENVIRONMENT === 'production' && managedDeviceIds.has(normalizedDeviceId)) {
    return buildDeterministicDeviceApiOrigin(normalizedDeviceId, env);
  }
  if (!env.SUBDOMAIN_REGISTRY) return null;
  const registration = await env.SUBDOMAIN_REGISTRY.get<DeviceTunnelRegistration>(
    `${normalizedDeviceId}-api`,
    'json'
  );
  if (registration?.status !== 'active') return null;
  const tunnelUrl = registration.mcpServerInfo?.tunnelUrl?.trim();
  if (!tunnelUrl) return null;
  try {
    const url = new URL(tunnelUrl);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
};

/** Transport override only; the requested device must match the installed local key. */
export const getLocalDevRemoteAccessOriginForDevice = (
  deviceId: string | null | undefined,
  env: RemoteChatEnv,
  request: Request
): string | null => {
  const localDeviceId = env.DEV_REMOTE_ACCESS_DEVICE_ID?.trim();
  return localDeviceId &&
    deviceId?.trim() === localDeviceId &&
    isLocalDevRemoteSurfaceRequest(request, env)
    ? getLocalDevRemoteAccessOrigin(env)
    : null;
};

export const resolveAuthProxyTunnelOrigin = (
  device: { deviceId: string },
  env: RemoteChatEnv,
  request: Request
): string | null => {
  const localOrigin = getLocalDevRemoteAccessOriginForDevice(device.deviceId, env, request);
  if (localOrigin) return localOrigin;
  return resolveDeviceTunnelOrigin(device, env).origin;
};

export const getLocalDevMainApiOrigin = (env: RemoteChatEnv): string => {
  const configuredServerPort = env.SERVER_PORT?.trim();
  if (configuredServerPort) {
    return `http://127.0.0.1:${configuredServerPort}`;
  }
  const remoteAccessPort = Number.parseInt(env.REMOTE_ACCESS_SERVER_PORT?.trim() || '49218', 10);
  const mainApiPort = Number.isFinite(remoteAccessPort) ? remoteAccessPort - 1 : 49217;
  return `http://127.0.0.1:${mainApiPort > 0 ? mainApiPort : 49217}`;
};

export type ScopedAssetRequestOptions = {
  restrictToAssetsDirectory?: boolean;
  agentIdForCookie?: string | null;
  allowViteDev?: boolean;
  setAgentCookie?: (headers: Headers, agentId: string, isDev: boolean) => void;
};

export const tryServeScopedAssetRequest = async (
  env: RemoteChatEnv,
  scopePrefix: string,
  forwardedPath: string,
  method: string,
  nonce: string,
  options: ScopedAssetRequestOptions = {}
): Promise<Response | null> => {
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
    return null;
  }
  const relativeAssetPath = getScopedAssetRelativePath(scopePrefix, forwardedPath);
  if (
    !relativeAssetPath ||
    (options.restrictToAssetsDirectory && !relativeAssetPath.startsWith('assets/'))
  ) {
    return null;
  }
  const assetResponse = await fetchStaticAsset(env, relativeAssetPath, normalizedMethod, {
    allowViteDev: options.allowViteDev,
  });
  if (!assetResponse) {
    return null;
  }
  const headers = new Headers(assetResponse.headers);
  headers.set('Cache-Control', getRemoteAssetCacheControl(relativeAssetPath));
  applySecurityHeaders(headers, nonce, parseAllowedOrigins(env));
  if (options.agentIdForCookie && options.setAgentCookie) {
    options.setAgentCookie(
      headers,
      options.agentIdForCookie,
      hasDevOrigins(parseAllowedOrigins(env))
    );
  }
  return new Response(assetResponse.body, {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
    headers,
  });
};
