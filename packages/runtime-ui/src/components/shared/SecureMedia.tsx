import { deviceFetch } from '../../api/device-channel';
import { customerHostBridge, isCustomerHostGuestView } from '../../api/customer-host-transport';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
/**
 * Secure media components for loading images and videos with request signing.
 *
 * In remote session mode with 2FA enabled, all requests must be signed.
 * For images, we use fetch() with signed headers and convert to data URLs.
 * For videos, we prefer URL-signing so the browser can stream with range requests.
 * This keeps large movie playback reliable on mobile WebView.
 *
 * These components handle the async signing transparently.
 */
import {
  AudioHTMLAttributes,
  ImgHTMLAttributes,
  SyntheticEvent,
  TrackHTMLAttributes,
  VideoHTMLAttributes,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { type RuntimeEncryptedPayloadEnvelope, runtimeAPI } from '../../api/runtime-api';
import { readSessionRequestBinding } from '../../api/sessionRequestScope';
import {
  API_CONFIG,
  REMOTE_API_PREFIX,
  ensureRemoteAgentContext,
  getApiUrl,
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  isRemoteAccessAuthReady,
  isRemoteAccessPagePath,
  isRemoteChatPagePath,
  isRemoteUserChat,
} from '../../config/api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useDocumentVisibility } from '../../hooks/useDocumentVisibility';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { extractSessionIdFromSessionAssetPath } from '../../utils/sessionAssetPath';
import { isDeviceLatestFrameRequest } from './deviceLatestFrame';
import { decodeImageSource, useImageObjectUrl } from './imageObjectUrl';
import { shouldRetrySecureImageStatus, shouldRetrySecureMediaStatus } from './secureMediaRetryPolicy';
import { fetchDeviceScopedMedia } from './secureMediaTransport';
import {
  appendSessionAssetDeviceScope,
  scopeSessionAssetCacheKey,
  sessionAssetSourceScope,
} from './secureMediaRouting';
import {
  appendSessionAssetAgentQuery,
  shouldUseAuthenticatedSessionAssetFetch,
} from './secureMediaRouting';

// Cache successful assets and coalesce in-flight reads. Do not cache failures: authorization
// and device connectivity can recover before a viewer is reopened or its scope is refreshed.
// The chat dock shows ~100 screenshot/terminal thumbnails at once. A 32-entry cap evicted
// visible thumbnails on every render pass, so each re-render re-read, re-decrypted and
// re-encoded them (~1 asset read/s). Size the cache for a full dock; entries stay
// in-memory only, scoped by scopeSessionAssetCacheKey, exactly as before.
const SECURE_ASSET_CACHE_LIMIT = 192;
// Estimated as UTF-16 bytes of the data URL (length * 2).
const SECURE_ASSET_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const secureAssetDataUrlCache = new Map<string, string>();
let secureAssetDataUrlCacheBytes = 0;
const inflightSecureAssetFetches = new Map<string, Promise<string>>();
const URL_FALLBACK_BASE = 'http://aglit.local';
const ASSET_PROCESSING_STATUS = 202;
const DEFAULT_ASSET_RETRY_DELAY_MS = 1000;
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

const isDesktopLocalShell = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location?.pathname || '';
  return (
    Boolean((window as { electronAPI?: unknown }).electronAPI) && !customerHostBridge() &&
    !pathname.startsWith('/remote-access/') &&
    !pathname.startsWith('/public-') &&
    !isRemoteChatPagePath(pathname) &&
    !isRemoteAccessPagePath(pathname)
  );
};

export const APP_SCHEME =
  import.meta.env.VITE_APP_SCHEME || (import.meta.env.DEV ? 'aglit-ai-dev' : 'aglit-ai');
export const SESSION_ASSET_SCHEME = `${APP_SCHEME}://session/`;
// Every environment's app scheme (aglit-ai, aglit-ai-dev, aglit-ai-staging, …).
const ANY_SESSION_ASSET_SCHEME = /^aglit-ai(?:-[a-z]+)?:\/\/session\//;

class AssetStillProcessingError extends Error {
  retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super('Asset is still being prepared');
    this.name = 'AssetStillProcessingError';
    this.retryAfterMs = retryAfterMs;
  }
}

class SecureMediaHttpError extends Error {
  constructor(
    readonly status: number,
    statusText: string
  ) {
    super(`Failed to fetch: ${status} ${statusText}`.trim());
    this.name = 'SecureMediaHttpError';
  }
}

export const shouldRetrySecureMediaFailure = (error: unknown): boolean => {
  if (!(error instanceof SecureMediaHttpError)) {
    return true;
  }
  return shouldRetrySecureMediaStatus(error.status);
};

function isRemotePublicChat(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location?.pathname || '';
  const remoteScope = useRemoteScopeStore.getState();
  return (
    (remoteScope.enabled && !remoteScope.authReady) ||
    isRemoteChatPagePath(pathname) ||
    isRemoteAccessPagePath(pathname)
  );
}

type SessionAssetHostFileContext = {
  employeeId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
};

type RemoteMediaRouting = {
  apiPrefix: string | null;
  pagePrefix: string | null;
  isWorkspace: boolean;
  isShared: boolean;
};

function getRemoteMediaRouting(): RemoteMediaRouting {
  if (isDesktopLocalShell()) {
    return {
      apiPrefix: null,
      pagePrefix: null,
      isWorkspace: false,
      isShared: false,
    };
  }
  const runtime = getRemoteRuntime();
  const remoteScope = useRemoteScopeStore.getState();
  if (runtime.enabled) {
    return {
      apiPrefix: runtime.apiBasePath,
      pagePrefix:
        runtime.pageBasePath ??
        (runtime.apiBasePath ? runtime.apiBasePath.replace(/\/api$/, '') : null),
      isWorkspace: Boolean(remoteScope.deviceId),
      isShared: !remoteScope.authReady,
    };
  }
  const pathname = typeof window !== 'undefined' ? window.location?.pathname || '' : '';
  if (isRemoteAccessPagePath(pathname)) {
    return {
      apiPrefix: REMOTE_API_PREFIX,
      pagePrefix: REMOTE_API_PREFIX.replace(/\/api$/, ''),
      isWorkspace: true,
      isShared: true,
    };
  }
  if (isRemoteChatPagePath(pathname)) {
    return {
      apiPrefix: REMOTE_API_PREFIX,
      pagePrefix: REMOTE_API_PREFIX.replace(/\/api$/, ''),
      isWorkspace: false,
      isShared: true,
    };
  }
  return {
    apiPrefix: null,
    pagePrefix: null,
    isWorkspace: false,
    isShared: false,
  };
}

const isRemoteChatMode = (): boolean => Boolean(getRemoteMediaRouting().pagePrefix);

const isWorkspaceMediaAuthReady = (): boolean =>
  isMobileNativeRuntimeView() || isCustomerHostGuestView() || isRemoteAccessAuthReady() || getRemoteRuntime().authReady;

const isWorkspaceMediaRequestReady = (): boolean =>
  isWorkspaceMediaAuthReady() || Boolean(getPublicChatAuthSessionId());

const shouldSignRemoteMediaRequest = (): boolean => {
  if (isRemoteUserChat()) {
    return true;
  }
  const runtime = getRemoteRuntime();
  return runtime.enabled && runtime.authReady;
};

const getRemoteSessionAssetPrefix = (): string => {
  return getRemoteMediaRouting().apiPrefix ?? '';
};

/** True for a session asset URI created by any environment. */
export const isAnySessionAssetUri = (uri: string): boolean => ANY_SESSION_ASSET_SCHEME.test(uri);

export const stripAnySessionAssetScheme = (uri: string): string | undefined => {
  const scheme = ANY_SESSION_ASSET_SCHEME.exec(uri)?.[0];
  return scheme ? uri.slice(scheme.length) : undefined;
};

const ensureLeadingSlash = (value: string) => (value.startsWith('/') ? value : `/${value}`);

export const absoluteSessionPathToSessionAssets = (value: string): string | undefined => {
  const normalized = value.replace(/\\/g, '/');
  const hashIndex = normalized.indexOf('#');
  const pathAndQuery = hashIndex >= 0 ? normalized.slice(0, hashIndex) : normalized;
  const hash = hashIndex >= 0 ? normalized.slice(hashIndex) : '';
  const queryIndex = pathAndQuery.indexOf('?');
  const pathname = queryIndex >= 0 ? pathAndQuery.slice(0, queryIndex) : pathAndQuery;
  const query = queryIndex >= 0 ? pathAndQuery.slice(queryIndex) : '';
  const canonicalMarkerIndex = pathname.indexOf('/sessions/');
  if (canonicalMarkerIndex >= 0) {
    const tail = pathname.slice(canonicalMarkerIndex + 1);
    const segments = tail.split('/').filter(Boolean);
    if (segments.length >= 3 && segments[0] === 'sessions') {
      const [, sessionId, ...rest] = segments;
      if (sessionId && rest.length > 0) {
        return `${getRemoteSessionAssetPrefix()}/session-assets/sessions/${encodeURIComponent(
          sessionId
        )}/${rest.map(part => encodeURIComponent(part)).join('/')}${query}${hash}`;
      }
    }
  }
  return undefined;
};

const rescopeRemoteSessionAssetAgent = (
  value: string,
  context?: SessionAssetHostFileContext
): string => {
  if (isDesktopLocalShell()) return value;
  return appendSessionAssetDeviceScope(
    value,
    sessionAssetSourceScope(
      value,
      useRemoteScopeStore.getState(),
      sessionId => {
        const binding = readSessionRequestBinding(sessionId);
        return binding ? { employeeId: binding.employeeId, sessionContext: binding } : null;
      },
      context
    )
  );
};

const SESSION_OWNER_QUERY_PARAM = 'sessionOwnerToken';

const appendRemoteSessionAssetAgentQueryIfNeeded = (path: string): string => {
  if (!isRemoteChatMode()) {
    return path;
  }
  return appendSessionAssetAgentQuery(path);
};

export function resolveScopedSecureMediaUrl(url: string | undefined): string | undefined {
  if (!url) {
    return url;
  }

  if (isDesktopLocalShell()) {
    return url;
  }

  const routing = getRemoteMediaRouting();
  if (!routing.pagePrefix || !routing.apiPrefix) {
    return url;
  }
  const apiPrefix = routing.apiPrefix;
  const pagePrefix = routing.pagePrefix;

  const rewritePath = (pathname: string): string => {
    if (/^\/remote-access\/(?:public|workspaces?|user)\/api\/session-assets\//.test(pathname)) {
      return pathname.replace(/^\/remote-access\/(?:public|workspaces?|user)\/api/, apiPrefix);
    }
    if (/^\/remote-access\/(?:public|workspaces?|user)\/session-assets\//.test(pathname)) {
      return pathname.replace(/^\/remote-access\/(?:public|workspaces?|user)/, pagePrefix);
    }
    if (pathname.startsWith('/api/session-assets/')) {
      return `${apiPrefix}${pathname}`;
    }
    if (pathname.startsWith('/session-assets/')) {
      return `${apiPrefix}${pathname}`;
    }
    return pathname;
  };

  try {
    const base = typeof window !== 'undefined' ? window.location.origin : URL_FALLBACK_BASE;
    const parsed = new URL(url, base);
    const rewrittenPath = rewritePath(parsed.pathname);
    if (rewrittenPath === parsed.pathname) {
      return url;
    }
    parsed.pathname = rewrittenPath;
    return parsed.origin === base && !/^https?:\/\//i.test(url)
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : parsed.toString();
  } catch {
    return rewritePath(url);
  }
}

const appendSessionOwnerTokenIfNeeded = (path: string): string => {
  const routing = getRemoteMediaRouting();
  if (!routing.isShared || routing.isWorkspace) {
    return path;
  }

  const sessionId = extractSessionIdFromSessionAssetUrl(path);
  if (!sessionId) {
    return path;
  }

  const ownerToken = getPublicChatSessionOwnerToken(sessionId);
  if (!ownerToken) {
    return path;
  }

  const [pathAndQuery, hash] = path.split('#', 2);
  const [base, queryString] = pathAndQuery.split('?', 2);
  const params = new URLSearchParams(queryString ?? '');
  if (!params.has(SESSION_OWNER_QUERY_PARAM)) {
    params.set(SESSION_OWNER_QUERY_PARAM, ownerToken);
  }

  const suffix = params.toString();
  const rebuilt = suffix ? `${base}?${suffix}` : base;
  return hash ? `${rebuilt}#${hash}` : rebuilt;
};

const parseSessionAssetUri = (uri: string): string | undefined => {
  const relative = stripAnySessionAssetScheme(uri);
  if (relative === undefined) {
    return undefined;
  }

  const segments = relative.split('/').filter(Boolean);
  if (segments.length < 3) {
    return undefined;
  }

  if (segments[0] === 'sessions') {
    const [, sessionId, ...rest] = segments;
    if (!sessionId) {
      return undefined;
    }
    const basePath = `${getRemoteSessionAssetPrefix()}/session-assets/sessions/${encodeURIComponent(
      sessionId
    )}`;
    return rest.length > 0
      ? `${basePath}/${rest.map(part => encodeURIComponent(part)).join('/')}`
      : basePath;
  }

  const [employeeId, sessionId, ...rest] = segments;
  if (!employeeId || !sessionId || rest.length === 0) {
    return undefined;
  }
  return `${getRemoteSessionAssetPrefix()}/session-assets/${encodeURIComponent(
    employeeId
  )}/${encodeURIComponent(sessionId)}/${rest.map(part => encodeURIComponent(part)).join('/')}`;
};

const canStreamSessionAssetVideo = (url: string | undefined): boolean =>
  typeof url === 'string' && url.includes('/session-assets/');

async function ensurePublicOwnerTokenForSession(sessionId: string | null): Promise<string | null> {
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (
    !normalizedSessionId ||
    !getRemoteMediaRouting().isShared ||
    Boolean(useRemoteScopeStore.getState().deviceId)
  ) {
    return null;
  }
  const existingToken = getPublicChatSessionOwnerToken(normalizedSessionId);
  if (existingToken) {
    return existingToken;
  }
  try {
    const { getRuntimeAPI } = await import('../../api/runtime-api');
    await getRuntimeAPI().checkAuth(normalizedSessionId);
  } catch (error) {
    console.warn('[SecureMedia] Failed to refresh public session owner token:', error);
  }
  return getPublicChatSessionOwnerToken(normalizedSessionId);
}

function extractSessionIdFromSessionAssetUrl(url: string): string | null {
  if (!url) {
    return null;
  }
  const extractFromPathname = (pathname: string): string | null => {
    return extractSessionIdFromSessionAssetPath(ensureLeadingSlash(pathname));
  };
  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : URL_FALLBACK_BASE;
    const parsed = new URL(url, base);
    return extractFromPathname(parsed.pathname);
  } catch {
    return extractFromPathname(url.split('?')[0] ?? url);
  }
}

const stripEmbeddedSessionAssetCacheQuery = (candidate: string): string =>
  candidate
    .replace(/(?:\?|%3[fF]|%253[fF])cache(?:=|%3[dD]|%253[dD])swr(?:#.*)?$/, '')
    .replace(/(?:%3[fF]|%253[fF])t(?:%3[dD]|%253[dD])\d+(?:#.*)?$/, '');

const normalizeSessionAssetHostFileCandidate = (candidate: string): string | undefined => {
  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : URL_FALLBACK_BASE;
    const parsed = new URL(candidate, base);
    if (!/\/session-assets\/sessions\/[^/]+\/host-file$/i.test(parsed.pathname)) {
      return undefined;
    }
    const hostPath = parsed.searchParams.get('path');
    if (!hostPath) {
      return undefined;
    }
    return absoluteSessionPathToSessionAssets(hostPath) ?? undefined;
  } catch {
    return undefined;
  }
};

const normalizeCandidate = (candidate: string): string => {
  candidate = stripEmbeddedSessionAssetCacheQuery(candidate);
  const normalizedHostFileAsset = normalizeSessionAssetHostFileCandidate(candidate);
  if (normalizedHostFileAsset) {
    return normalizedHostFileAsset;
  }
  if (
    candidate.startsWith(`${REMOTE_API_PREFIX}/session-assets/`) ||
    candidate.startsWith('/api/session-assets/') ||
    candidate.startsWith('/session-assets/')
  ) {
    return resolveScopedSecureMediaUrl(candidate) ?? candidate;
  }

  if (isAnySessionAssetUri(candidate)) {
    const parsed = parseSessionAssetUri(candidate);
    return parsed ?? candidate;
  }

  const parsedAbsoluteSessionPath = absoluteSessionPathToSessionAssets(candidate);
  if (parsedAbsoluteSessionPath) {
    return parsedAbsoluteSessionPath;
  }

  return candidate;
};

const isLikelyHostFilePath = (value: string): boolean => {
  if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')) {
    return true;
  }
  return /^\/(?:Users|home|var|tmp|private|Volumes|mnt|opt|Library)\//.test(value);
};

const absoluteHostFilePathToSessionAssets = (
  value: string,
  hostFileContext?: SessionAssetHostFileContext
): string | undefined => {
  if (!isLikelyHostFilePath(value) || isRemoteChatMode()) {
    return undefined;
  }

  const sessionId =
    typeof hostFileContext?.sessionId === 'string' ? hostFileContext.sessionId.trim() : '';
  if (!sessionId) {
    return undefined;
  }

  return `/session-assets/sessions/${encodeURIComponent(sessionId)}/host-file?path=${encodeURIComponent(value)}`;
};

export function buildSessionAssetUrl(
  candidate: string | null | undefined,
  options?: { hostFileContext?: SessionAssetHostFileContext }
): string | undefined {
  if (!candidate || typeof candidate !== 'string') {
    return undefined;
  }

  const normalized = normalizeCandidate(candidate.trim());
  const hostFilePath = absoluteHostFilePathToSessionAssets(normalized, options?.hostFileContext);
  if (isLikelyHostFilePath(normalized) && !hostFilePath) {
    return undefined;
  }
  const effectiveCandidate = hostFilePath ?? normalized;

  if (
    effectiveCandidate.startsWith('/session-assets/') ||
    effectiveCandidate.startsWith('/api/session-assets/') ||
    effectiveCandidate.startsWith(`${REMOTE_API_PREFIX}/session-assets/`)
  ) {
    const scoped = resolveScopedSecureMediaUrl(effectiveCandidate) ?? effectiveCandidate;
    return appendSessionOwnerTokenIfNeeded(
      appendRemoteSessionAssetAgentQueryIfNeeded(
        rescopeRemoteSessionAssetAgent(scoped, options?.hostFileContext)
      )
    );
  }

  if (effectiveCandidate.startsWith('/')) {
    const normalizedPath = ensureLeadingSlash(effectiveCandidate);
    return appendSessionOwnerTokenIfNeeded(
      appendRemoteSessionAssetAgentQueryIfNeeded(
        rescopeRemoteSessionAssetAgent(
          resolveScopedSecureMediaUrl(normalizedPath) ?? normalizedPath,
          options?.hostFileContext
        )
      )
    );
  }

  return undefined;
}

const resolveSecureMediaRequestUrl = (
  url: string | undefined,
  options?: { hostFileContext?: SessionAssetHostFileContext }
): string | undefined => {
  if (!url) {
    return url;
  }

  const builtSessionAssetUrl = buildSessionAssetUrl(url, options);
  if (builtSessionAssetUrl) {
    return builtSessionAssetUrl;
  }

  const scopedUrl = resolveScopedSecureMediaUrl(url) ?? url;
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : URL_FALLBACK_BASE;
    const parsed = new URL(scopedUrl, base);
    const rescopedPath = rescopeRemoteSessionAssetAgent(
      `${parsed.pathname}${parsed.search}${parsed.hash}`,
      options?.hostFileContext
    );
    if (rescopedPath === `${parsed.pathname}${parsed.search}${parsed.hash}`) {
      return scopedUrl;
    }

    const rescoped = new URL(rescopedPath, base);
    const rebuilt =
      parsed.origin === base && !/^https?:\/\//i.test(scopedUrl)
        ? `${rescoped.pathname}${rescoped.search}${rescoped.hash}`
        : rescoped.toString();
    return appendRemoteSessionAssetAgentQueryIfNeeded(rebuilt);
  } catch {
    return appendRemoteSessionAssetAgentQueryIfNeeded(
      rescopeRemoteSessionAssetAgent(scopedUrl, options?.hostFileContext)
    );
  }
};

const isElectronEnvironment = typeof window !== 'undefined' && Boolean((window as any).electronAPI) && !customerHostBridge();

const getPortForProtocol = (protocol: string, explicitPort?: string): string => {
  if (explicitPort && explicitPort.length > 0) {
    return explicitPort;
  }
  return protocol === 'https:' ? '443' : '80';
};

const parsedApiBaseUrl = (() => {
  try {
    const value = API_CONFIG.BASE_URL;
    if (typeof value !== 'string' || value.length === 0 || !/^https?:\/\//i.test(value)) {
      return null;
    }
    return new URL(value);
  } catch {
    return null;
  }
})();

const isSameOriginAsApi = (): boolean => {
  if (typeof window === 'undefined' || !parsedApiBaseUrl) {
    return false;
  }
  const { hostname, port, protocol } = window.location;
  return (
    parsedApiBaseUrl.hostname === hostname &&
    getPortForProtocol(parsedApiBaseUrl.protocol, parsedApiBaseUrl.port) ===
      getPortForProtocol(protocol, port) &&
    parsedApiBaseUrl.protocol === protocol
  );
};

const shouldPreferRelativeSessionAssetPath = (path: string): boolean => {
  const startsWithSessionAsset =
    path.startsWith('/session-assets/') ||
    path.startsWith('/api/session-assets/') ||
    path.startsWith(`${REMOTE_API_PREFIX}/session-assets/`);
  if (!startsWithSessionAsset) {
    if (
      getRemoteRuntime().enabled &&
      (path === '/logo.png' ||
        path === '/favicon.png' ||
        path === '/logo-icon.png' ||
        path.startsWith('/models/') ||
        path.startsWith('/remote-access/assets/company-assets/'))
    ) {
      return true;
    }
    return false;
  }

  if (isElectronEnvironment) {
    const protocol = typeof window !== 'undefined' ? window.location.protocol : undefined;
    if (protocol === 'file:' || !isSameOriginAsApi()) {
      return false;
    }
  }

  return true;
};

const rewriteForBrowserCsp = (src: string): string => {
  if (typeof src !== 'string' || !/^https?:\/\//i.test(src)) {
    return src;
  }

  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return src;
  }

  const { protocol: pageProtocol, hostname: pageHostname } = window.location;

  try {
    const url = new URL(src);
    const sameHost = url.hostname === pageHostname;
    const samePort =
      (url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '')) ===
      (window.location.port ||
        (pageProtocol === 'https:' ? '443' : pageProtocol === 'http:' ? '80' : ''));
    const sameOrigin = sameHost && samePort;
    const isLocalHost = LOCAL_HOSTNAMES.has(url.hostname);
    const matchesApiHost =
      !!parsedApiBaseUrl &&
      parsedApiBaseUrl.hostname === url.hostname &&
      parsedApiBaseUrl.protocol === 'http:';

    if (sameOrigin) {
      const relativePath = `${url.pathname}${url.search}${url.hash}`;
      return relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
    }

    if (
      url.protocol === 'http:' &&
      pageProtocol === 'https:' &&
      (isLocalHost || sameHost || matchesApiHost)
    ) {
      const relativePath = `${url.pathname}${url.search}${url.hash}`;
      return relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
    }

    return src;
  } catch {
    return src;
  }
};

const toAbsolutePath = (path: string): string => {
  if (/^https?:\/\//i.test(path)) {
    return rewriteForBrowserCsp(path);
  }

  if (shouldPreferRelativeSessionAssetPath(path)) {
    return rewriteForBrowserCsp(path);
  }

  if (isElectronEnvironment && path.startsWith('/')) {
    const protocol = typeof window !== 'undefined' ? window.location.protocol : undefined;
    if (protocol === 'file:' || !isSameOriginAsApi()) {
      return getApiUrl(path);
    }
    return rewriteForBrowserCsp(path);
  }

  return rewriteForBrowserCsp(getApiUrl(path));
};

export const resolveSessionAssetSrc = (
  candidates: Array<string | null | undefined>,
  options?: { cacheBust?: boolean; hostFileContext?: SessionAssetHostFileContext }
): string | undefined => {
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string') {
      continue;
    }

    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }

    if (trimmed.startsWith('data:') && isHtmlDataUrl(trimmed)) {
      continue;
    }

    if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
      return trimmed;
    }

    if (!isWorkspaceMediaAuthReady()) {
      const isRemoteAssetCandidate =
        trimmed.startsWith('/session-assets/') ||
        trimmed.startsWith('/api/session-assets/') ||
        isAnySessionAssetUri(trimmed);
      if (isRemoteAssetCandidate) {
        continue;
      }
    }

    let resolved: string;
    if (/^https?:\/\//i.test(trimmed)) {
      resolved = rewriteForBrowserCsp(resolveSecureMediaRequestUrl(trimmed, options) ?? trimmed);
    } else {
      const built = buildSessionAssetUrl(trimmed, options);
      if (!built) {
        continue;
      }
      resolved = toAbsolutePath(built);
    }

    resolved = ensureRemoteAgentContext(resolved);

    if (isRemoteChatMode()) {
      const joiner = resolved.includes('?') ? '&' : '?';
      resolved = `${resolved}${joiner}cache=swr`;
    }

    return resolved;
  }
  return undefined;
};

/**
 * Check if a URL needs secure fetching (is a remote session asset URL).
 * Only returns true when we're in a remote session context that requires signing.
 */
function urlNeedsSecureFetch(url: string): boolean {
  if (!url) return false;
  const normalizedUrl = resolveSecureMediaRequestUrl(url) ?? url;

  if (normalizedUrl.includes('/remote-access/assets/company-assets/')) {
    return false;
  }
  // Local and remote session assets both require the private POST transport.
  if (normalizedUrl.includes('/session-assets/')) return true;

  // Check if this is a session asset or API URL that might need signing
  const isSecurePath =
    normalizedUrl.includes('/session-assets/') ||
    normalizedUrl.includes('/remote-access/') ||
    normalizedUrl.includes('/api/');

  if (!isSecurePath) return false;

  return isRemoteUserChat() || isRemotePublicChat();
}

const getRuntimeMediaRequestPath = (url: string): string | null => {
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : URL_FALLBACK_BASE;
    const parsed = new URL(url, base);
    if (parsed.origin !== base && !parsed.pathname.startsWith('/remote-access/')) {
      return null;
    }
    if (isMobileNativeRuntimeView() && parsed.origin === base && parsed.pathname.includes('/session-assets/')) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    if (
      isDeviceLatestFrameRequest(`${parsed.pathname}${parsed.search}${parsed.hash}`) &&
      isRemotePublicChat()
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    if (!shouldSignRemoteMediaRequest()) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    if (isDeviceLatestFrameRequest(url) && isRemotePublicChat()) {
      return url.startsWith('/') ? url : null;
    }
    if (!shouldSignRemoteMediaRequest()) {
      return null;
    }
    return url.startsWith('/') ? url : null;
  }
};

const getRuntimeMediaRequestHeaders = (
  headers: Record<string, string>,
  targetUrl: string
): Record<string, string> => {
  // The runtime refreshes and signs the final request (including GET asset -> POST
  // conversion). A renderer snapshot must not overwrite that fresh identity.
  const contentHeaders = new Set(['accept', 'range', 'if-none-match', 'if-modified-since', 'cache-control', 'x-aglit-session-owner', 'x-aglit-public-chat-session']);
  const requestHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => contentHeaders.has(name.toLowerCase())));
  const isLatestFrame = isDeviceLatestFrameRequest(targetUrl);

  const ownerHeader = headers['x-aglit-session-owner'] ?? headers['X-Aglit-Session-Owner'];
  if (ownerHeader) {
    requestHeaders['x-aglit-session-owner'] = ownerHeader;
  }
  if (isLatestFrame) {
    const publicAuthSessionId = getPublicChatAuthSessionId();
    if (publicAuthSessionId) {
      requestHeaders['x-aglit-public-chat-session'] = publicAuthSessionId;
    }
  }
  return requestHeaders;
};

const fetchRemoteMediaResponse = async (
  targetUrl: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<Response> => {
  const runtimePath = getRuntimeMediaRequestPath(targetUrl);
  if (runtimePath) {
    const requestHeaders = getRuntimeMediaRequestHeaders(headers, targetUrl);
    const scopedResponse = await fetchDeviceScopedMedia(
      runtimePath, useRemoteScopeStore.getState().deviceId, requestHeaders, signal
    );
    if (scopedResponse) return scopedResponse;
    return runtimeAPI.fetchRaw('GET', runtimePath, undefined, {
      signal,
      headers: requestHeaders,
      remoteTunnelRetryLimit: 1,
    });
  }
  if (targetUrl.includes('/session-assets/')) {
    const target = new URL(targetUrl, typeof window !== 'undefined' ? window.location.origin : URL_FALLBACK_BASE);
    return runtimeAPI.fetchRaw('GET', `${target.pathname}${target.search}`, undefined, { headers: getRuntimeMediaRequestHeaders(headers, targetUrl), signal });
  }
  return deviceFetch(targetUrl, {
    method: 'GET',
    headers,
    credentials: 'include',
    signal,
  });
};

/**
 * Compute a cache key for a session asset from its URL or explicit assetId.
 * - Prefer explicit assetId (if provided)
 * - Otherwise, use ?assetId=... / ?asset_id=... / ?id=...
 * - Fallback to the /session-assets/... path (ignoring cache busters)
 */
function getUnscopedAssetCacheKey(
  url: string | undefined,
  explicitAssetId?: string
): string | undefined {
  if (typeof explicitAssetId === 'string' && explicitAssetId.trim().length > 0) {
    return explicitAssetId.trim();
  }
  if (!url || typeof url !== 'string') {
    return undefined;
  }

  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : URL_FALLBACK_BASE;
    const parsed = new URL(url, base);
    const paramKeys = ['assetId', 'asset_id', 'id'];
    for (const key of paramKeys) {
      const value = parsed.searchParams.get(key);
      if (value && value.trim().length > 0) {
        return value.trim();
      }
    }
    let pathname = parsed.pathname || '';
    // Strip remote-access prefixes to stabilize the cache key
    pathname = pathname.replace(/^\/remote-access\/[^/]+\//, '/');
    const sessionIndex = pathname.indexOf('/session-assets/');
    if (sessionIndex >= 0) {
      pathname = pathname.slice(sessionIndex);
    }
    if (
      pathname === '/session-assets/sessions/device-latest-frame/desktop/latest.png' ||
      pathname === '/session-assets/root-agent/device-latest-frame/desktop/latest.png'
    ) {
      const deviceId = parsed.searchParams.get('deviceId')?.trim();
      if (deviceId) {
        const previewVersion =
          parsed.searchParams.get('devicePreviewVersion')?.trim() ||
          parsed.searchParams.get('devicePreviewTs')?.trim();
        const keyParams = new URLSearchParams({ deviceId });
        if (previewVersion) {
          keyParams.set('devicePreviewVersion', previewVersion);
        }
        return `${pathname}?${keyParams.toString()}`;
      }
    }
    return pathname || parsed.href;
  } catch {
    const fallback = url.split('?')[0];
    return fallback || url;
  }
}

function getAssetCacheKey(url: string | undefined, explicitAssetId?: string): string | undefined {
  return scopeSessionAssetCacheKey(
    getUnscopedAssetCacheKey(url, explicitAssetId),
    url,
    useRemoteScopeStore.getState()
  );
}

function getCachedAssetDataUrl(cacheKey?: string): string | undefined {
  if (!cacheKey) {
    return undefined;
  }
  const cached = secureAssetDataUrlCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh recency for simple LRU behavior
    secureAssetDataUrlCache.delete(cacheKey);
    secureAssetDataUrlCache.set(cacheKey, cached);
  }
  return cached;
}

const estimateDataUrlBytes = (dataUrl: string): number => dataUrl.length * 2;

function hasUrlSignature(url: string): boolean {
  if (!url) {
    return false;
  }
  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : URL_FALLBACK_BASE;
    const parsed = new URL(url, base);
    return (
      parsed.searchParams.has('_sig') &&
      parsed.searchParams.has('_nonce') &&
      parsed.searchParams.has('_ts')
    );
  } catch {
    return false;
  }
}

function isSignedSessionAssetUrl(url: string | undefined): boolean {
  if (!url || !hasUrlSignature(url)) {
    return false;
  }
  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : URL_FALLBACK_BASE;
    const parsed = new URL(url, base);
    return parsed.pathname.includes('/session-assets/');
  } catch {
    return url.includes('/session-assets/');
  }
}

function setCachedAssetDataUrl(cacheKey: string | undefined, dataUrl: string) {
  if (!cacheKey) {
    return;
  }
  if (secureAssetDataUrlCache.has(cacheKey)) {
    secureAssetDataUrlCacheBytes -= estimateDataUrlBytes(
      secureAssetDataUrlCache.get(cacheKey) ?? ''
    );
    secureAssetDataUrlCache.delete(cacheKey);
  }
  secureAssetDataUrlCache.set(cacheKey, dataUrl);
  secureAssetDataUrlCacheBytes += estimateDataUrlBytes(dataUrl);
  while (
    secureAssetDataUrlCache.size > SECURE_ASSET_CACHE_LIMIT ||
    secureAssetDataUrlCacheBytes > SECURE_ASSET_CACHE_MAX_BYTES
  ) {
    const oldestKey = secureAssetDataUrlCache.keys().next().value as string | undefined;
    if (!oldestKey) {
      break;
    }
    secureAssetDataUrlCacheBytes -= estimateDataUrlBytes(
      secureAssetDataUrlCache.get(oldestKey) ?? ''
    );
    secureAssetDataUrlCache.delete(oldestKey);
  }
}

function isSuccessfulAssetResponse(response: Response | null): boolean {
  return !!response && response.ok && response.status !== ASSET_PROCESSING_STATUS;
}

function isHtmlLikeContentType(contentType: string | null | undefined): boolean {
  return (
    typeof contentType === 'string' &&
    /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)
  );
}

function isHtmlDataUrl(dataUrl: string): boolean {
  return /^data:(?:text\/html|application\/xhtml\+xml)(?:[;,]|$)/i.test(dataUrl.trim());
}

function throwIfHtmlMediaResponse(contentType: string | null | undefined, url: string): void {
  if (isHtmlLikeContentType(contentType)) {
    throw new Error(`Expected media response but received HTML for ${url}`);
  }
}

function assertNonHtmlDataUrl(dataUrl: string, url: string): string {
  if (isHtmlDataUrl(dataUrl)) {
    throw new Error(`Expected media data URL but received HTML for ${url}`);
  }
  return dataUrl;
}

async function throwForProcessingAssetResponse(response: Response): Promise<never> {
  const retryAfterHeader = response.headers.get('retry-after');
  const retryAfterSeconds =
    typeof retryAfterHeader === 'string' && retryAfterHeader.trim().length > 0
      ? Number.parseInt(retryAfterHeader, 10)
      : null;
  const retryAfterMs =
    Number.isFinite(retryAfterSeconds) && (retryAfterSeconds as number) > 0
      ? (retryAfterSeconds as number) * 1000
      : DEFAULT_ASSET_RETRY_DELAY_MS;
  throw new AssetStillProcessingError(retryAfterMs);
}

function isAssetStillProcessingError(error: unknown): error is AssetStillProcessingError {
  return error instanceof AssetStillProcessingError;
}

/**
 * Fetch an image/video URL with signed headers and return a data URL.
 * Uses data URLs instead of blob URLs for better iOS WKWebView compatibility.
 * This uses the same signing mechanism as API requests.
 */
async function fetchWithSignedHeaders(
  url: string,
  options?: { assetId?: string; preferObjectUrl?: boolean }
): Promise<string> {
  const normalizedUrl = resolveSecureMediaRequestUrl(url) ?? url;
  const shouldSign = shouldSignRemoteMediaRequest();
  const mediaRouting = getRemoteMediaRouting();
  const sessionToken = getRemoteSessionToken();
  const cacheKey = getAssetCacheKey(normalizedUrl, options?.assetId);
  // Object URLs have document-scoped lifetimes and must be revoked by their owner, so they
  // cannot use the shared data-URL cache.
  const enableCache = !options?.preferObjectUrl && urlNeedsSecureFetch(normalizedUrl) && !!cacheKey;

  if (enableCache && cacheKey) {
    const cached = getCachedAssetDataUrl(cacheKey);
    if (cached) {
      return cached;
    }
    const inflight = inflightSecureAssetFetches.get(cacheKey);
    if (inflight) {
      return inflight;
    }
  }

  const fetchPromise = (async () => {
    // Build the full URL
    const baseUrl = normalizedUrl.startsWith('http') ? normalizedUrl : getApiUrl(normalizedUrl);
    const useRuntimeMediaRequest = getRuntimeMediaRequestPath(baseUrl) !== null;
    const addCacheBuster = (target: string) =>
      `${target}${target.includes('?') ? '&' : '?'}t=${Date.now()}`;
    const needsCacheBuster = baseUrl.includes('/session-assets/');

    // Small helper for retrying transient 202 asset responses (e.g., live stream promotion)
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const maxRetries = 5;
    const baseDelayMs = 300;

    // Build base headers - signing headers are generated per request attempt
    // so retries never reuse a nonce.
    const authHeaders = getRemoteUserAuthHeaders();
    if (mediaRouting.isWorkspace) {
      const publicAuthSessionId = getPublicChatAuthSessionId();
      if (publicAuthSessionId) {
        authHeaders['x-aglit-public-chat-session'] = publicAuthSessionId;
      }
    }
    if (baseUrl.includes('/session-assets/') && !shouldSign) {
      delete authHeaders['X-Aglit-User-Email'];
    }
    const baseHeaders: Record<string, string> = {
      ...authHeaders,
    };
    const publicOwnerSessionId =
      mediaRouting.isShared && !mediaRouting.isWorkspace
        ? extractSessionIdFromSessionAssetUrl(baseUrl)
        : null;
    const publicOwnerToken = publicOwnerSessionId
      ? await ensurePublicOwnerTokenForSession(publicOwnerSessionId)
      : null;
    if (publicOwnerToken) {
      baseHeaders['x-aglit-session-owner'] = publicOwnerToken;
    }

    // Add session token if available
    if (sessionToken) {
      baseHeaders['X-Aglit-Remote-Session'] = sessionToken;
    }

    const clientInstanceId = getRemoteSessionClientId();
    if (clientInstanceId) {
      baseHeaders['X-Aglit-Client-Instance'] = clientInstanceId;
    }

    let loggedMissingSigningKey = false;
    const buildRequestHeaders = async (targetUrl: string): Promise<Record<string, string>> => {
      const headers: Record<string, string> = { ...baseHeaders };
      if (shouldSign) {
        if (!useRuntimeMediaRequest) {
          try {
            // Sign with empty body for GET requests.
            // Generate per-attempt headers to avoid nonce replay on retries.
            const signingHeaders = await runtimeAPI.getSecuritySigningHeaders({}, {
              method: 'GET', path: targetUrl, sessionToken: sessionToken ?? '',
            });
            if (signingHeaders) {
              Object.assign(headers, signingHeaders);
            } else if (!loggedMissingSigningKey) {
              loggedMissingSigningKey = true;
              console.warn(
                '[SecureMedia] getSigningHeaders returned null - no signing key for device'
              );
            }
          } catch (error) {
            console.warn('[SecureMedia] Failed to get signing headers:', error);
          }
        }
        headers['X-Aglit-Encrypted'] = '1';
      }
      return headers;
    };

    let finalResponse: Response | null = null;
    let lastUrlUsed = baseUrl;
    let lastRequestHeaders: Record<string, string> = { ...baseHeaders };
    for (let cacheAttempt = 0; cacheAttempt < 2; cacheAttempt++) {
      const targetUrl =
        cacheAttempt === 0 ? baseUrl : needsCacheBuster ? addCacheBuster(baseUrl) : baseUrl;
      lastUrlUsed = targetUrl;

      let attempt = 0;
      let response: Response | null = null;

      // Fetch with signed headers, retrying on 202 (asset still preparing)
      while (
        attempt === 0 ||
        (response && response.status === ASSET_PROCESSING_STATUS && attempt < maxRetries)
      ) {
        if (attempt > 0) {
          await sleep(baseDelayMs * attempt);
        }

        const requestHeaders = await buildRequestHeaders(targetUrl);
        lastRequestHeaders = requestHeaders;
        response = await fetchRemoteMediaResponse(targetUrl, requestHeaders);

        if (response.status !== ASSET_PROCESSING_STATUS) {
          break;
        }

        attempt += 1;
      }

      if (isSuccessfulAssetResponse(response)) {
        finalResponse = response;
        lastUrlUsed = targetUrl;
        break;
      }

      // If first attempt failed and cache busting is available, try once more with cache buster
      if (
        cacheAttempt === 0 &&
        needsCacheBuster &&
        response != null &&
        (response.status === 408 ||
          response.status === 425 ||
          response.status === 429 ||
          response.status >= 500)
      ) {
        continue;
      }

      finalResponse = response;
      lastUrlUsed = targetUrl;
      break;
    }

    if (!finalResponse) {
      console.error('[SecureMedia] Fetch failed: no response received', { url: lastUrlUsed });
      throw new Error('Failed to fetch: no response received');
    }

    if (finalResponse.status === ASSET_PROCESSING_STATUS) {
      await throwForProcessingAssetResponse(finalResponse);
    }

    if (!finalResponse.ok) {
      const responseText = await finalResponse.text().catch(() => '(could not read body)');
      console.error('[SecureMedia] Fetch failed:', {
        status: finalResponse.status,
        url: lastUrlUsed,
        hasSessionToken: !!sessionToken,
        hasSigningHeaders: !!lastRequestHeaders['x-aglit-request-signature'],
        responseBodyPreview: responseText ? '[redacted]' : '(empty)',
      });
      throw new SecureMediaHttpError(finalResponse.status, finalResponse.statusText);
    }

    const encryptedHeader = finalResponse.headers.get('x-aglit-encrypted') === '1';
    const contentType = finalResponse.headers.get('content-type') || '';
    throwIfHtmlMediaResponse(contentType, lastUrlUsed);
    if (encryptedHeader) {
      const envelope = (await finalResponse.json()) as RuntimeEncryptedPayloadEnvelope;
      if (!runtimeAPI.isSecurityEncryptedEnvelope(envelope)) {
        throw new Error('Encrypted media payload malformed');
      }
      return assertNonHtmlDataUrl(await decryptBinaryEnvelope(envelope, lastUrlUsed), lastUrlUsed);
    }

    if (contentType.includes('application/json')) {
      const jsonText = await finalResponse.text();
      try {
        const envelope = JSON.parse(jsonText) as RuntimeEncryptedPayloadEnvelope;
        if (runtimeAPI.isSecurityEncryptedEnvelope(envelope)) {
          return assertNonHtmlDataUrl(
            await decryptBinaryEnvelope(envelope, lastUrlUsed),
            lastUrlUsed
          );
        }
      } catch (parseError) {
        console.warn('[SecureMedia] JSON parse failed while probing encrypted media:', parseError);
      }
      console.error('[SecureMedia] Expected media response but received JSON', {
        url: lastUrlUsed,
        responseBodyPreview: jsonText ? '[redacted]' : '(empty)',
      });
      throw new Error('Expected media response but received JSON');
    }

    const blob = await finalResponse.blob();
    if (
      options?.preferObjectUrl &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      return URL.createObjectURL(blob);
    }
    return assertNonHtmlDataUrl(await blobToDataUrl(blob), lastUrlUsed);
  })();

  if (enableCache && cacheKey) {
    inflightSecureAssetFetches.set(cacheKey, fetchPromise);
  }

  try {
    const dataUrl = await fetchPromise;
    if (enableCache && cacheKey) {
      setCachedAssetDataUrl(cacheKey, dataUrl);
    }
    return dataUrl;
  } finally {
    if (enableCache && cacheKey) {
      inflightSecureAssetFetches.delete(cacheKey);
    }
  }
}

/** Share the visible image's authenticated read, including an in-flight request. */
export async function prefetchSavedDevicePreview(src: string): Promise<string | undefined> {
  if (!isDeviceLatestFrameRequest(src)) return;
  const target = new URL(src, window.location.origin);
  if (target.origin !== window.location.origin || target.searchParams.get('captureMode') !== 'cached') {
    return;
  }
  const resolved = resolveSecureMediaRequestUrl(src) ?? src;
  if (!urlNeedsSecureFetch(resolved)) return;
  return fetchWithSignedHeaders(resolved, { assetId: getAssetCacheKey(resolved) });
}

/**
 * Convert a Blob to a data URL.
 * Data URLs have better compatibility than blob URLs in iOS WKWebView.
 */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader result is not a string'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(view: Uint8Array<ArrayBufferLike>): ArrayBuffer {
  if (
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength &&
    view.buffer instanceof ArrayBuffer
  ) {
    return view.buffer;
  }
  const buffer = new ArrayBuffer(view.byteLength);
  new Uint8Array(buffer).set(view);
  return buffer;
}

/**
 * Fetch text content with signed headers for remote session requests.
 * Use this for loading text-based session assets (e.g., terminal content).
 *
 * @param url - The URL to fetch (can be relative or absolute)
 * @returns The text content, or throws on failure
 */
export async function fetchTextWithSignedHeaders(
  url: string,
  signal?: AbortSignal
): Promise<string> {
  const normalizedUrl = resolveSecureMediaRequestUrl(url) ?? url;
  // If URL doesn't need secure fetch, use simple fetch
  if (!urlNeedsSecureFetch(normalizedUrl)) {
    const response = await fetch(normalizedUrl, { signal });
    if (!response.ok) {
      throw new Error(`Failed to fetch: ${response.status} ${response.statusText}`);
    }
    throwIfHtmlMediaResponse(response.headers.get('content-type'), normalizedUrl);
    return response.text();
  }

  const shouldSign = shouldSignRemoteMediaRequest();
  const mediaRouting = getRemoteMediaRouting();
  const sessionToken = getRemoteSessionToken();

  // Build the full URL
  const baseUrl = normalizedUrl.startsWith('http') ? normalizedUrl : getApiUrl(normalizedUrl);
  const useRuntimeMediaRequest = getRuntimeMediaRequestPath(baseUrl) !== null;
  const addCacheBuster = (target: string) =>
    `${target}${target.includes('?') ? '&' : '?'}t=${Date.now()}`;
  const needsCacheBuster = baseUrl.includes('/session-assets/');

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const maxRetries = 5;
  const baseDelayMs = 300;

  // Build base headers - signing headers are generated per request attempt
  // so retries never reuse a nonce.
  const authHeaders = getRemoteUserAuthHeaders();
  if (baseUrl.includes('/session-assets/') && !shouldSign) {
    delete authHeaders['X-Aglit-User-Email'];
  }
  const baseHeaders: Record<string, string> = {
    ...authHeaders,
  };
  const publicOwnerSessionId =
    mediaRouting.isShared && !mediaRouting.isWorkspace
      ? extractSessionIdFromSessionAssetUrl(baseUrl)
      : null;
  const publicOwnerToken = publicOwnerSessionId
    ? await ensurePublicOwnerTokenForSession(publicOwnerSessionId)
    : null;
  if (publicOwnerToken) {
    baseHeaders['x-aglit-session-owner'] = publicOwnerToken;
  }

  // Add session token if available
  if (sessionToken) {
    baseHeaders['X-Aglit-Remote-Session'] = sessionToken;
  }

  const clientInstanceId = getRemoteSessionClientId();
  if (clientInstanceId) {
    baseHeaders['X-Aglit-Client-Instance'] = clientInstanceId;
  }

  const buildRequestHeaders = async (targetUrl: string): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { ...baseHeaders };
    if (shouldSign) {
      if (!useRuntimeMediaRequest) {
        try {
          const signingHeaders = await runtimeAPI.getSecuritySigningHeaders({}, {
              method: 'GET', path: targetUrl, sessionToken: sessionToken ?? '',
            });
          if (signingHeaders) {
            Object.assign(headers, signingHeaders);
          }
        } catch (error) {
          console.warn('[SecureMedia] Failed to get signing headers for text fetch:', error);
        }
      }
      headers['X-Aglit-Encrypted'] = '1';
    }
    return headers;
  };

  let finalResponse: Response | null = null;
  let lastUrlUsed = baseUrl;

  for (let cacheAttempt = 0; cacheAttempt < 2; cacheAttempt++) {
    const targetUrl =
      cacheAttempt === 0 ? baseUrl : needsCacheBuster ? addCacheBuster(baseUrl) : baseUrl;
    lastUrlUsed = targetUrl;

    let attempt = 0;
    let response: Response | null = null;

    // Fetch with signed headers, retrying on 202 while asset is still being prepared
    while (
      attempt === 0 ||
      (response && response.status === ASSET_PROCESSING_STATUS && attempt < maxRetries)
    ) {
      if (attempt > 0) {
        await sleep(baseDelayMs * attempt);
      }

      const requestHeaders = await buildRequestHeaders(targetUrl);
      response = await fetchRemoteMediaResponse(targetUrl, requestHeaders);

      if (response.status !== ASSET_PROCESSING_STATUS) {
        break;
      }

      attempt += 1;
    }

    if (isSuccessfulAssetResponse(response)) {
      finalResponse = response;
      lastUrlUsed = targetUrl;
      break;
    }

    if (cacheAttempt === 0 && needsCacheBuster) {
      continue;
    }

    finalResponse = response;
    lastUrlUsed = targetUrl;
    break;
  }

  if (!finalResponse) {
    throw new Error('Failed to fetch: no response received');
  }

  if (finalResponse.status === ASSET_PROCESSING_STATUS) {
    await throwForProcessingAssetResponse(finalResponse);
  }

  if (!finalResponse.ok) {
    throw new Error(`Failed to fetch: ${finalResponse.status} ${finalResponse.statusText}`);
  }

  const encryptedHeader = finalResponse.headers.get('x-aglit-encrypted') === '1';
  const contentType = finalResponse.headers.get('content-type') || '';
  throwIfHtmlMediaResponse(contentType, lastUrlUsed);
  if (encryptedHeader) {
    const envelope = (await finalResponse.json()) as RuntimeEncryptedPayloadEnvelope;
    return await decryptTextEnvelope(envelope, lastUrlUsed);
  }

  if (contentType.includes('application/json')) {
    try {
      const clone = finalResponse.clone();
      const envelope = (await clone.json()) as RuntimeEncryptedPayloadEnvelope;
      if (runtimeAPI.isSecurityEncryptedEnvelope(envelope)) {
        return await decryptTextEnvelope(envelope, lastUrlUsed);
      }
    } catch (parseError) {
      console.warn('[SecureMedia] JSON parse failed while probing encrypted text:', parseError);
    }
  }

  return finalResponse.text();
}

/**
 * Fetch binary content (e.g., audio) with signed headers for remote session requests.
 * Use this for loading binary session assets that need to be processed as ArrayBuffer.
 *
 * @param url - The URL to fetch (can be relative or absolute)
 * @returns The binary content as ArrayBuffer, or throws on failure
 */
export async function fetchArrayBufferWithSignedHeaders(url: string): Promise<ArrayBuffer> {
  const normalizedUrl = resolveSecureMediaRequestUrl(url) ?? url;
  // If URL doesn't need secure fetch, use simple fetch
  if (!urlNeedsSecureFetch(normalizedUrl)) {
    const response = await fetch(normalizedUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch: ${response.status} ${response.statusText}`);
    }
    return response.arrayBuffer();
  }

  const shouldSign = shouldSignRemoteMediaRequest();
  const sessionToken = getRemoteSessionToken();

  // Build the full URL
  const baseUrl = normalizedUrl.startsWith('http') ? normalizedUrl : getApiUrl(normalizedUrl);
  const useRuntimeMediaRequest = getRuntimeMediaRequestPath(baseUrl) !== null;
  const addCacheBuster = (target: string) =>
    `${target}${target.includes('?') ? '&' : '?'}t=${Date.now()}`;
  const needsCacheBuster = baseUrl.includes('/session-assets/');

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const maxRetries = 5;
  const baseDelayMs = 300;

  // Build base headers - signing headers are generated per request attempt
  // so retries never reuse a nonce.
  const authHeaders = getRemoteUserAuthHeaders();
  if (baseUrl.includes('/session-assets/') && !shouldSign) {
    delete authHeaders['X-Aglit-User-Email'];
  }
  const baseHeaders: Record<string, string> = { ...authHeaders };

  // Add session token if available
  if (sessionToken) {
    baseHeaders['X-Aglit-Remote-Session'] = sessionToken;
  }

  const clientInstanceId = getRemoteSessionClientId();
  if (clientInstanceId) {
    baseHeaders['X-Aglit-Client-Instance'] = clientInstanceId;
  }

  const buildRequestHeaders = async (targetUrl: string): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { ...baseHeaders };
    if (shouldSign) {
      if (!useRuntimeMediaRequest) {
        try {
          const signingHeaders = await runtimeAPI.getSecuritySigningHeaders({}, {
              method: 'GET', path: targetUrl, sessionToken: sessionToken ?? '',
            });
          if (signingHeaders) {
            Object.assign(headers, signingHeaders);
          }
        } catch (error) {
          console.warn('[SecureMedia] Failed to get signing headers for binary fetch:', error);
        }
      }
      headers['X-Aglit-Encrypted'] = '1';
    }
    return headers;
  };

  let finalResponse: Response | null = null;
  let lastUrlUsed = baseUrl;

  for (let cacheAttempt = 0; cacheAttempt < 2; cacheAttempt++) {
    const targetUrl =
      cacheAttempt === 0 ? baseUrl : needsCacheBuster ? addCacheBuster(baseUrl) : baseUrl;
    lastUrlUsed = targetUrl;

    let attempt = 0;
    let response: Response | null = null;

    // Fetch with signed headers, retrying on 202 while asset is still being prepared
    while (
      attempt === 0 ||
      (response && response.status === ASSET_PROCESSING_STATUS && attempt < maxRetries)
    ) {
      if (attempt > 0) {
        await sleep(baseDelayMs * attempt);
      }

      const requestHeaders = await buildRequestHeaders(targetUrl);
      response = await fetchRemoteMediaResponse(targetUrl, requestHeaders);

      if (response.status !== ASSET_PROCESSING_STATUS) {
        break;
      }

      attempt += 1;
    }

    if (isSuccessfulAssetResponse(response)) {
      finalResponse = response;
      lastUrlUsed = targetUrl;
      break;
    }

    if (cacheAttempt === 0 && needsCacheBuster) {
      continue;
    }

    finalResponse = response;
    lastUrlUsed = targetUrl;
    break;
  }

  if (!finalResponse) {
    throw new Error('Failed to fetch: no response received');
  }

  if (finalResponse.status === ASSET_PROCESSING_STATUS) {
    await throwForProcessingAssetResponse(finalResponse);
  }

  if (!finalResponse.ok) {
    throw new Error(`Failed to fetch: ${finalResponse.status} ${finalResponse.statusText}`);
  }

  const encryptedHeader = finalResponse.headers.get('x-aglit-encrypted') === '1';
  const contentType = finalResponse.headers.get('content-type') || '';
  throwIfHtmlMediaResponse(contentType, lastUrlUsed);

  if (encryptedHeader) {
    const envelope = (await finalResponse.json()) as RuntimeEncryptedPayloadEnvelope;
    const dataUrl = assertNonHtmlDataUrl(
      await decryptBinaryEnvelope(envelope, lastUrlUsed),
      lastUrlUsed
    );
    return dataUrlToArrayBuffer(dataUrl);
  }

  if (contentType.includes('application/json')) {
    const jsonText = await finalResponse.text();
    try {
      const envelope = JSON.parse(jsonText) as RuntimeEncryptedPayloadEnvelope;
      if (runtimeAPI.isSecurityEncryptedEnvelope(envelope)) {
        const dataUrl = assertNonHtmlDataUrl(
          await decryptBinaryEnvelope(envelope, lastUrlUsed),
          lastUrlUsed
        );
        return dataUrlToArrayBuffer(dataUrl);
      }
    } catch (parseError) {
      console.warn('[SecureMedia] JSON parse failed while probing encrypted binary:', parseError);
    }
    throw new Error('Expected binary response but received JSON');
  }

  return finalResponse.arrayBuffer();
}

/**
 * Convert a data URL to an ArrayBuffer.
 * Used when decrypted content needs to be returned as binary.
 */
function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  // Data URL format: data:[<mediatype>][;base64],<data>
  const base64Index = dataUrl.indexOf(',');
  if (base64Index === -1) {
    throw new Error('Invalid data URL format');
  }
  const base64 = dataUrl.slice(base64Index + 1);
  const bytes = base64ToUint8Array(base64);
  return toArrayBuffer(bytes);
}

function inferMimeTypeFromUrl(sourceUrl?: string): string | undefined {
  if (!sourceUrl) {
    return undefined;
  }

  const candidates: string[] = [];
  try {
    const parsed = new URL(sourceUrl, URL_FALLBACK_BASE);
    if (parsed.pathname) {
      candidates.push(parsed.pathname);
    }
    const queryPathKeys = ['path', 'filePath', 'filename', 'file', 'name', 'assetName'];
    for (const key of queryPathKeys) {
      const value = parsed.searchParams.get(key);
      if (value && value.trim().length > 0) {
        candidates.push(value.trim());
      }
    }
  } catch {
    candidates.push(sourceUrl);
  }

  const mimeByExt: Record<string, string> = {
    aac: 'audio/aac',
    aif: 'audio/aiff',
    aiff: 'audio/aiff',
    alac: 'audio/alac',
    amr: 'audio/amr',
    avif: 'image/avif',
    bmp: 'image/bmp',
    caf: 'audio/x-caf',
    flac: 'audio/flac',
    gif: 'image/gif',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    m4a: 'audio/mp4',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    oga: 'audio/ogg',
    ogg: 'audio/ogg',
    opus: 'audio/opus',
    png: 'image/png',
    svg: 'image/svg+xml',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    wav: 'audio/wav',
    weba: 'audio/webm',
    webm: 'video/webm',
    webp: 'image/webp',
    wma: 'audio/x-ms-wma',
  };

  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase();
    const extIndex = normalized.lastIndexOf('.');
    if (extIndex < 0) {
      continue;
    }
    const ext = normalized.slice(extIndex + 1).split(/[/?#]/, 1)[0];
    const inferred = mimeByExt[ext];
    if (inferred) {
      return inferred;
    }
  }

  return undefined;
}

function hasPrefix(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[offset + i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

function inferMimeTypeFromBinary(bytes: Uint8Array): string | undefined {
  if (bytes.length === 0) {
    return undefined;
  }

  // WAV: RIFF....WAVE
  if (hasPrefix(bytes, [0x52, 0x49, 0x46, 0x46]) && hasPrefix(bytes, [0x57, 0x41, 0x56, 0x45], 8)) {
    return 'audio/wav';
  }

  // AIFF: FORM....AIFF / AIFC
  if (
    hasPrefix(bytes, [0x46, 0x4f, 0x52, 0x4d]) &&
    (hasPrefix(bytes, [0x41, 0x49, 0x46, 0x46], 8) || hasPrefix(bytes, [0x41, 0x49, 0x46, 0x43], 8))
  ) {
    return 'audio/aiff';
  }

  // FLAC: fLaC
  if (hasPrefix(bytes, [0x66, 0x4c, 0x61, 0x43])) {
    return 'audio/flac';
  }

  // OGG container (opus/vorbis/etc)
  if (hasPrefix(bytes, [0x4f, 0x67, 0x67, 0x53])) {
    if (
      bytes.length >= 36 &&
      hasPrefix(bytes, [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 28)
    ) {
      return 'audio/opus';
    }
    return 'audio/ogg';
  }

  // MP3: ID3 tag or frame sync 0xFFE
  if (hasPrefix(bytes, [0x49, 0x44, 0x33])) {
    return 'audio/mpeg';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    return 'audio/mpeg';
  }

  // MP4-family: ....ftyp
  if (hasPrefix(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    const majorBrand = String.fromCharCode(
      bytes[8] ?? 0,
      bytes[9] ?? 0,
      bytes[10] ?? 0,
      bytes[11] ?? 0
    )
      .trim()
      .toLowerCase();
    if (['m4a', 'm4b', 'm4p'].includes(majorBrand)) {
      return 'audio/mp4';
    }
    return 'video/mp4';
  }

  // CAF
  if (hasPrefix(bytes, [0x63, 0x61, 0x66, 0x66])) {
    return 'audio/x-caf';
  }

  // PNG
  if (hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }

  // JPEG
  if (hasPrefix(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }

  // GIF
  if (hasPrefix(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return 'image/gif';
  }

  return undefined;
}

async function decryptBinaryEnvelope(
  envelope: RuntimeEncryptedPayloadEnvelope,
  sourceUrl?: string
): Promise<string> {
  let decrypted: any;
  try {
    decrypted = await runtimeAPI.decryptSecurityPayload(envelope);
  } catch (decryptError) {
    console.warn('[SecureMedia] Decryption failed, triggering re-auth:', decryptError);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('remoteSessionAuthRequired', {
          detail: { source: 'secure-media', reason: 'no_encryption_key' },
        })
      );
    }
    throw new Error('Encryption key missing - please re-authenticate');
  }
  if (!decrypted?._binary || typeof decrypted.data !== 'string') {
    console.error('[SecureMedia] Decrypted envelope missing binary data', {
      hasBinaryFlag: !!decrypted?._binary,
      dataType: typeof decrypted?.data,
      availableKeys: decrypted && typeof decrypted === 'object' ? Object.keys(decrypted) : null,
      sourceUrl,
    });
    throw new Error('Encrypted media payload missing binary data');
  }
  const binary = base64ToUint8Array(decrypted.data);
  const providedContentType =
    typeof decrypted.contentType === 'string' ? decrypted.contentType.trim() : '';
  const normalizedProvidedContentType = providedContentType.toLowerCase();
  const shouldUseProvidedContentType =
    providedContentType.length > 0 && normalizedProvidedContentType !== 'application/octet-stream';
  const inferredFromBinary = inferMimeTypeFromBinary(binary);
  const inferredContentType = inferMimeTypeFromUrl(sourceUrl);
  const contentType =
    (shouldUseProvidedContentType ? providedContentType : undefined) ??
    inferredFromBinary ??
    inferredContentType ??
    'application/octet-stream';
  const blob = new Blob([toArrayBuffer(binary)], {
    type: contentType,
  });
  return blobToDataUrl(blob);
}

async function decryptTextEnvelope(
  envelope: RuntimeEncryptedPayloadEnvelope,
  sourceUrl?: string
): Promise<string> {
  let decrypted: any;
  try {
    decrypted = await runtimeAPI.decryptSecurityPayload(envelope);
  } catch (decryptError) {
    console.warn('[SecureMedia] Decryption failed, triggering re-auth:', decryptError);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('remoteSessionAuthRequired', {
          detail: { source: 'secure-media', reason: 'no_encryption_key' },
        })
      );
    }
    throw new Error('Encryption key missing - please re-authenticate');
  }
  if (typeof decrypted === 'string') {
    return decrypted;
  }
  if (decrypted?._binary && typeof decrypted.data === 'string') {
    const binary = base64ToUint8Array(decrypted.data);
    return new TextDecoder().decode(binary);
  }
  console.error('[SecureMedia] Encrypted text payload missing data', {
    sourceUrl,
    hasBinaryFlag: !!decrypted?._binary,
    dataType: typeof decrypted?.data,
  });
  throw new Error('Encrypted payload missing data');
}

// ============================================================================
// SecureImage
// ============================================================================

export interface SecureImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  /** The image source URL to sign and load */
  src: string | undefined;
  /** Optional stable asset identifier to key the cache */
  assetId?: string;
  /** Retain decoded pixels only while frames belong to this same explicit preview target. */
  retainPreviousImageFor?: string;
  /** Optional fallback to show while signing/loading */
  fallback?: React.ReactNode;
  /** Distinguish a failed thumbnail from its loading placeholder. */
  errorFallback?: React.ReactNode;
  /** Enable the retry button in standalone viewers, outside clickable thumbnails. */
  showRetry?: boolean;
  /** Optional callback when the signed URL is ready */
  onSignedUrlReady?: (signedUrl: string) => void;
}

/**
 * An image component that automatically signs URLs for remote session requests.
 *
 * Use this instead of <img> for any images loaded from the API in remote chat mode.
 * In non-remote mode, it behaves exactly like a regular <img> tag.
 */
const SecureImageInner = forwardRef<HTMLImageElement, SecureImageProps>(function SecureImage(
  {
    src,
    assetId,
    retainPreviousImageFor,
    fallback,
    errorFallback,
    showRetry = false,
    onSignedUrlReady,
    alt = '',
    onError,
    loading = 'lazy',
    decoding = 'async',
    ...props
  }: SecureImageProps,
  ref
) {
  const isDocumentVisible = useDocumentVisibility();
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteScopeApiBasePath = useRemoteScopeStore(state => state.apiBasePath);
  const workspaceMediaAuthReady = isWorkspaceMediaRequestReady();
  const [dataSrc, setDataSrc] = useState<string | undefined>(undefined);
  const [retryNonce, setRetryNonce] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const mountedRef = useRef(true);
  const currentUrlRef = useRef<string | undefined>(undefined);
  const currentAssetKeyRef = useRef<string | undefined>(undefined);
  const onSignedUrlReadyRef = useRef(onSignedUrlReady);
  onSignedUrlReadyRef.current = onSignedUrlReady;
  const signedUrlFailedSourcesRef = useRef<Set<string>>(new Set());
  const signedUrlErrorCountsRef = useRef<Map<string, number>>(new Map());
  const secureFetchErrorCountsRef = useRef<Map<string, number>>(new Map());
  // Keep last good src to prevent flash - simple approach
  const lastGoodSrcRef = useRef<string | undefined>(undefined);
  const retainedScopeRef = useRef<string | null>(null);
  const retentionScope = retainPreviousImageFor
    ? JSON.stringify([retainPreviousImageFor, remoteScopeDeviceId, remoteScopeApiBasePath])
    : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A lazy image is fetched and decrypted from the device only when it nears the screen.
  // Long chat lists rendered every image at once, queueing ~200 device reads per load.
  const [nearViewport, setNearViewport] = useState(
    () => loading !== 'lazy' || typeof IntersectionObserver === 'undefined'
  );
  const placeholderRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (nearViewport) return;
    // The placeholder is display: contents, so observe the first ancestor with a box.
    let target: Element | null = placeholderRef.current?.parentElement ?? null;
    while (target && getComputedStyle(target).display === 'contents') target = target.parentElement;
    if (!target) {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          setNearViewport(true);
        }
      },
      { rootMargin: '800px 0px' }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [nearViewport]);

  useEffect(() => {
    let retryTimeout: number | null = null;
    setLoadError(false);
    const resolvedSrc = resolveSecureMediaRequestUrl(src) ?? src;

    if (!resolvedSrc) {
      setDataSrc(undefined);
      currentUrlRef.current = undefined;
      return () => {
        if (retryTimeout !== null) {
          window.clearTimeout(retryTimeout);
        }
      };
    }

    const cacheKey = getAssetCacheKey(resolvedSrc, assetId);
    const needsSecureFetch = urlNeedsSecureFetch(resolvedSrc);
    if (currentUrlRef.current !== resolvedSrc || retainedScopeRef.current !== retentionScope) {
      // A previous proof is not a fallback for a different file or device.
      if (!retentionScope || retainedScopeRef.current !== retentionScope) {
        lastGoodSrcRef.current = undefined;
        setDataSrc(undefined);
      }
      signedUrlFailedSourcesRef.current.clear();
      signedUrlErrorCountsRef.current.clear();
      secureFetchErrorCountsRef.current.clear();
    }
    currentUrlRef.current = resolvedSrc;
    currentAssetKeyRef.current = cacheKey;
    retainedScopeRef.current = retentionScope;

    const publishImage = async (nextSrc: string) => {
      if (retentionScope && lastGoodSrcRef.current) {
        try {
          await decodeImageSource(nextSrc);
        } catch {
          return; // Keep the last decoded frame if its replacement cannot decode.
        }
      }
      if (!mountedRef.current || currentUrlRef.current !== resolvedSrc ||
          retainedScopeRef.current !== retentionScope) return;
      setDataSrc(nextSrc);
      lastGoodSrcRef.current = nextSrc;
      onSignedUrlReadyRef.current?.(nextSrc);
    };

    if (!needsSecureFetch) {
      if (isHtmlDataUrl(resolvedSrc)) {
        setDataSrc(lastGoodSrcRef.current);
        return () => {
          if (retryTimeout !== null) {
            window.clearTimeout(retryTimeout);
          }
        };
      }
      void publishImage(resolvedSrc);
      return () => {
        if (retryTimeout !== null) {
          window.clearTimeout(retryTimeout);
        }
      };
    }

    // Off-screen lazy images wait for the observer above. Background tabs and live device
    // frames are not gated: they must still load without the page being scrolled or shown.
    if (!nearViewport && isDocumentVisible && !lastGoodSrcRef.current &&
        !isDeviceLatestFrameRequest(resolvedSrc)) {
      return () => {
        if (retryTimeout !== null) {
          window.clearTimeout(retryTimeout);
        }
      };
    }

    // Preserve an already rendered snapshot without refreshing it in a background tab. An image
    // that has never rendered must still be requested: tool dialogs and stream thumbnails are
    // intentionally created in background tabs, and otherwise remain blank until the whole tab is
    // foregrounded (which may never happen).
    if (!isDocumentVisible && lastGoodSrcRef.current) {
      return () => {
        if (retryTimeout !== null) {
          window.clearTimeout(retryTimeout);
        }
      };
    }

    if (!workspaceMediaAuthReady && !isDeviceLatestFrameRequest(resolvedSrc)) {
      setDataSrc(lastGoodSrcRef.current);
      return () => {
        if (retryTimeout !== null) {
          window.clearTimeout(retryTimeout);
        }
      };
    }

    const resolveImageSource = async () => {
      const signedUrlRetryKey = cacheKey ?? resolvedSrc;
      const useAuthenticatedSessionAssetFetch = shouldUseAuthenticatedSessionAssetFetch(
        resolvedSrc,
        getRemoteMediaRouting().isWorkspace
      );
      if (
        !resolvedSrc.includes('/session-assets/') &&
        !useAuthenticatedSessionAssetFetch &&
        !isDeviceLatestFrameRequest(resolvedSrc) &&
        !signedUrlFailedSourcesRef.current.has(signedUrlRetryKey)
      ) {
        try {
          const signedUrl = await runtimeAPI.signSecurityUrl(resolvedSrc);
          if (hasUrlSignature(signedUrl)) {
            if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
              await publishImage(signedUrl);
            }
            return;
          }
        } catch (error) {
          console.warn(
            '[SecureImage] Failed to sign image URL; falling back to secure fetch:',
            error
          );
        }
      }

      // If URL signing is unavailable, reuse a cached data URL for this asset.
      if (cacheKey) {
        const cached = getCachedAssetDataUrl(cacheKey);
        if (cached && !isHtmlDataUrl(cached)) {
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            await publishImage(cached);
          }
          return;
        }
      }

      try {
        const dataUrl = await fetchWithSignedHeaders(resolvedSrc, { assetId: cacheKey });
        if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
          await publishImage(dataUrl);
          secureFetchErrorCountsRef.current.delete(cacheKey ?? resolvedSrc);
        }
      } catch (error) {
        if (isAssetStillProcessingError(error)) {
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            setDataSrc(lastGoodSrcRef.current);
            retryTimeout = window.setTimeout(() => {
              if (!mountedRef.current || currentUrlRef.current !== resolvedSrc) {
                return;
              }
              setRetryNonce(current => current + 1);
            }, error.retryAfterMs);
          }
          return;
        }
        const shouldRetry = error instanceof SecureMediaHttpError
          ? shouldRetrySecureImageStatus(error.status, resolvedSrc)
          : shouldRetrySecureMediaFailure(error);
        if (!shouldRetry) {
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            setLoadError(true);
            setDataSrc(lastGoodSrcRef.current);
          }
          return;
        }
        const fetchRetryKey = cacheKey ?? resolvedSrc;
        const previousFetchFailures = secureFetchErrorCountsRef.current.get(fetchRetryKey) ?? 0;
        // Device aliases can need a minute to recover after a runtime handoff. Keep a
        // bounded recovery attempt after the quick retries instead of leaving recent
        // chat thumbnails blank until their menu is closed and reopened.
        const fetchRetryDelays = [2000, 10_000, 60_000];
        if (
          mountedRef.current &&
          currentUrlRef.current === resolvedSrc &&
          urlNeedsSecureFetch(resolvedSrc) &&
          previousFetchFailures < fetchRetryDelays.length
        ) {
          secureFetchErrorCountsRef.current.set(fetchRetryKey, previousFetchFailures + 1);
          setDataSrc(lastGoodSrcRef.current);
          retryTimeout = window.setTimeout(
            () => {
              if (!mountedRef.current || currentUrlRef.current !== resolvedSrc) {
                return;
              }
              setRetryNonce(current => current + 1);
            },
            fetchRetryDelays[previousFetchFailures]
          );
          return;
        }
        console.warn('[SecureImage] Failed to fetch with signed headers:', error);
        if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
          setLoadError(true);
          setDataSrc(urlNeedsSecureFetch(resolvedSrc) ? lastGoodSrcRef.current : resolvedSrc);
        }
      }
    };

    void resolveImageSource();
    return () => {
      if (retryTimeout !== null) {
        window.clearTimeout(retryTimeout);
      }
    };
  }, [
    src,
    assetId,
    retryNonce,
    remoteScopeAuthReady,
    remoteScopeDeviceId,
    remoteScopeApiBasePath,
    workspaceMediaAuthReady,
    isDocumentVisible,
    retentionScope,
    nearViewport,
  ]);

  // Show last good src while loading to prevent flash
  const displaySrc = dataSrc ?? lastGoodSrcRef.current;
  // Callers and caches keep the data URL; only the <img> element sees a revocable blob URL.
  const renderedSrc = useImageObjectUrl(displaySrc);

  const handleImageError = useCallback(
    (event: SyntheticEvent<HTMLImageElement, Event>) => {
      onError?.(event);
      const failedSrc = event.currentTarget.currentSrc || event.currentTarget.src || displaySrc;
      const sourceUrl = currentUrlRef.current;
      if (!failedSrc || !sourceUrl || !isSignedSessionAssetUrl(failedSrc)) {
        setLoadError(true);
        return;
      }
      const retryKey = getAssetCacheKey(sourceUrl, assetId) ?? sourceUrl;
      const previousFailures = signedUrlErrorCountsRef.current.get(retryKey) ?? 0;
      if (previousFailures >= 1) {
        setLoadError(true);
        return;
      }
      signedUrlErrorCountsRef.current.set(retryKey, previousFailures + 1);
      signedUrlFailedSourcesRef.current.add(retryKey);
      if (lastGoodSrcRef.current === failedSrc) {
        lastGoodSrcRef.current = undefined;
      }
      if (mountedRef.current) {
        setDataSrc(undefined);
        setRetryNonce(current => current + 1);
      }
    },
    [assetId, displaySrc, onError]
  );

  if (loadError && (!retentionScope || !displaySrc)) {
    if (errorFallback && !showRetry) {
      return <>{errorFallback}</>;
    }
    if (fallback && !showRetry) {
      return <>{fallback}</>;
    }
    return (
      <span
        role="alert"
        className="flex min-h-24 items-center justify-center gap-3 p-3 text-sm text-slate-400"
      >
        Image could not load.
        {showRetry ? (
          <button
            type="button"
            className="rounded border border-current px-3 py-1"
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              const key = currentAssetKeyRef.current;
              if (key && secureAssetDataUrlCache.has(key)) {
                secureAssetDataUrlCacheBytes -= estimateDataUrlBytes(
                  secureAssetDataUrlCache.get(key) ?? ''
                );
                secureAssetDataUrlCache.delete(key);
              }
              secureFetchErrorCountsRef.current.clear();
              signedUrlErrorCountsRef.current.clear();
              lastGoodSrcRef.current = undefined;
              setDataSrc(undefined);
              setLoadError(false);
              setRetryNonce(current => current + 1);
            }}
          >
            Retry image
          </button>
        ) : null}
      </span>
    );
  }

  if (!displaySrc) {
    return (
      <span ref={placeholderRef} className="contents" data-secure-image-loading>
        {fallback ?? null}
      </span>
    );
  }

  return (
    <img
      ref={ref}
      src={renderedSrc}
      alt={alt}
      loading={loading}
      decoding={decoding}
      onError={handleImageError}
      {...props}
    />
  );
});

export const SecureImage = memo(SecureImageInner);

// ============================================================================
// SecureVideo
// ============================================================================

export interface SecureVideoProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> {
  /** The video source URL to sign and load */
  src: string | undefined;
  /** Optional fallback to show while signing/loading */
  fallback?: React.ReactNode;
  /** Optional callback when the signed URL is ready */
  onSignedUrlReady?: (signedUrl: string) => void;
}

/**
 * A video component that automatically signs URLs for remote session requests.
 *
 * Use this instead of <video> for any videos loaded from the API in remote chat mode.
 * In non-remote mode, it behaves exactly like a regular <video> tag.
 */
export const SecureVideo = memo(function SecureVideo({
  src,
  fallback,
  onSignedUrlReady,
  children,
  onError: onVideoError,
  autoPlay,
  preload,
  className,
  poster,
  ...props
}: SecureVideoProps) {
  const isDocumentVisible = useDocumentVisibility();
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteScopeApiBasePath = useRemoteScopeStore(state => state.apiBasePath);
  const workspaceMediaAuthReady = isWorkspaceMediaRequestReady();
  // Timeline/session recordings are fetched as authenticated blobs. Loading every
  // visible player on mount keeps multiple 1440x900 movies in Chrome's media
  // decoder and eventually blanks the tab with no JS error.
  const loadEagerly = autoPlay === true || preload === 'auto';
  const [loadRequested, setLoadRequested] = useState(loadEagerly);
  const [dataSrc, setDataSrc] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(loadEagerly);
  const mountedRef = useRef(true);
  const currentUrlRef = useRef<string | undefined>(undefined);
  const dataSrcRef = useRef<string | undefined>(undefined);
  const authenticatedFallbackSourceRef = useRef<string | undefined>(undefined);
  const onSignedUrlReadyRef = useRef(onSignedUrlReady);
  dataSrcRef.current = dataSrc;
  onSignedUrlReadyRef.current = onSignedUrlReady;

  useEffect(() => {
    if (loadEagerly) {
      setLoadRequested(true);
    }
  }, [loadEagerly]);

  const replaceDataSrc = useCallback((nextSrc: string | undefined) => {
    setDataSrc(currentSrc => {
      if (currentSrc?.startsWith('blob:') && currentSrc !== nextSrc) {
        URL.revokeObjectURL(currentSrc);
      }
      return nextSrc;
    });
  }, []);

  const resolveWithAuthenticatedFetch = useCallback(
    (resolvedSrc: string) => {
      if (authenticatedFallbackSourceRef.current === resolvedSrc) {
        return;
      }
      authenticatedFallbackSourceRef.current = resolvedSrc;
      setIsLoading(true);
      fetchWithSignedHeaders(resolvedSrc, { preferObjectUrl: true })
        .then(fetchedSrc => {
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            replaceDataSrc(fetchedSrc);
            setIsLoading(false);
            onSignedUrlReadyRef.current?.(fetchedSrc);
            return;
          }
          if (fetchedSrc.startsWith('blob:')) {
            URL.revokeObjectURL(fetchedSrc);
          }
        })
        .catch(error => {
          console.warn('[SecureVideo] Failed to fetch with authenticated headers:', error);
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            authenticatedFallbackSourceRef.current = undefined;
            replaceDataSrc(undefined);
            setIsLoading(false);
          }
        });
    },
    [replaceDataSrc]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (dataSrcRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(dataSrcRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const resolvedSrc = resolveSecureMediaRequestUrl(src) ?? src;
    if (!resolvedSrc) {
      replaceDataSrc(undefined);
      setIsLoading(false);
      currentUrlRef.current = undefined;
      authenticatedFallbackSourceRef.current = undefined;
      return;
    }

    if (!loadRequested) {
      return;
    }

    // Hidden tabs must drop decoded video and blob object URLs. Keeping 1440x900
    // session recordings resident is what blanks production Chrome with no error.
    if (!isDocumentVisible) {
      if (dataSrcRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(dataSrcRef.current);
      }
      if (dataSrcRef.current) {
        replaceDataSrc(undefined);
      }
      authenticatedFallbackSourceRef.current = undefined;
      setIsLoading(true);
      return;
    }

    if (!workspaceMediaAuthReady) {
      // Session recordings can still stream through signed/authenticated fetch while
      // workspace token auth is settling. Do not wipe the player to an empty state.
      if (canStreamSessionAssetVideo(resolvedSrc)) {
        currentUrlRef.current = resolvedSrc;
        setIsLoading(!dataSrcRef.current);
        resolveWithAuthenticatedFetch(resolvedSrc);
        return;
      }
      const sourceChanged = currentUrlRef.current !== resolvedSrc;
      if (sourceChanged) {
        replaceDataSrc(undefined);
        authenticatedFallbackSourceRef.current = undefined;
      }
      setIsLoading(sourceChanged || !dataSrcRef.current);
      currentUrlRef.current = resolvedSrc;
      return;
    }

    if (!urlNeedsSecureFetch(resolvedSrc)) {
      replaceDataSrc(resolvedSrc);
      setIsLoading(false);
      currentUrlRef.current = resolvedSrc;
      onSignedUrlReadyRef.current?.(resolvedSrc);
      return;
    }

    // Keep the last successfully rendered media visible while revalidating after a tab return.
    // Only show the loading fallback for a new source or the initial load.
    setIsLoading(currentUrlRef.current !== resolvedSrc || !dataSrcRef.current);
    if (currentUrlRef.current !== resolvedSrc) {
      authenticatedFallbackSourceRef.current = undefined;
    }
    currentUrlRef.current = resolvedSrc;

    const resolveVideoSource = async () => {
      if (
        canStreamSessionAssetVideo(resolvedSrc) ||
        shouldUseAuthenticatedSessionAssetFetch(resolvedSrc, getRemoteMediaRouting().isWorkspace)
      ) {
        resolveWithAuthenticatedFetch(resolvedSrc);
        return;
      }
      // Prefer direct URL signing for videos so the media element can use byte-range requests.
      // This avoids loading large movies into memory as data URLs on mobile.
      try {
        const signedUrl = await runtimeAPI.signSecurityUrl(resolvedSrc);
        if (hasUrlSignature(signedUrl)) {
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            replaceDataSrc(signedUrl);
            setIsLoading(false);
            onSignedUrlReadyRef.current?.(signedUrl);
          }
          return;
        }
      } catch (error) {
        console.warn(
          '[SecureVideo] Failed to sign video URL; falling back to secure fetch:',
          error
        );
      }
      resolveWithAuthenticatedFetch(resolvedSrc);
    };

    void resolveVideoSource();
  }, [
    src,
    loadRequested,
    isDocumentVisible,
    remoteScopeAuthReady,
    remoteScopeDeviceId,
    remoteScopeApiBasePath,
    workspaceMediaAuthReady,
    replaceDataSrc,
    resolveWithAuthenticatedFetch,
  ]);

  if (!loadRequested) {
    return (
      <button
        type="button"
        className={[
          'relative flex min-h-36 w-full items-center justify-center overflow-hidden bg-black text-white',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          setLoadRequested(true);
        }}
        aria-label="Play video"
      >
        {poster ? (
          <SecureImage
            src={poster}
            alt=""
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : null}
        <span className="relative z-10 rounded-full bg-white/90 px-3 py-1.5 text-sm font-medium text-neutral-950">
          Play
        </span>
      </button>
    );
  }

  if (isLoading || !dataSrc) {
    return fallback ? <>{fallback}</> : null;
  }

  // Native poster requests cannot carry the private asset's authenticated headers.
  const nativePoster = poster && !urlNeedsSecureFetch(poster) ? poster : undefined;

  return (
    <video
      src={dataSrc}
      autoPlay={autoPlay || !loadEagerly}
      preload={preload}
      className={className}
      poster={nativePoster}
      {...props}
      onError={event => {
        onVideoError?.(event);
        const resolvedSrc = resolveSecureMediaRequestUrl(src) ?? src;
        if (resolvedSrc && urlNeedsSecureFetch(resolvedSrc)) {
          // console.aglit.app authenticates public API calls with a bearer header. A media element
          // cannot attach that header, so retry a rejected signed URL through the authenticated
          // fetch path and give the player a memory-efficient blob URL.
          resolveWithAuthenticatedFetch(resolvedSrc);
        }
      }}
    >
      {children}
    </video>
  );
});

// ============================================================================
// SecureAudio
// ============================================================================

export interface SecureAudioProps extends Omit<AudioHTMLAttributes<HTMLAudioElement>, 'src'> {
  /** The audio source URL to sign and load */
  src: string | undefined;
  /** Optional fallback to show while signing/loading */
  fallback?: React.ReactNode;
  /** Optional callback when the signed URL is ready */
  onSignedUrlReady?: (signedUrl: string) => void;
}

/**
 * An audio component that automatically signs URLs for remote session requests.
 *
 * Use this instead of <audio> for any audio loaded from the API in remote chat mode.
 * In non-remote mode, it behaves exactly like a regular <audio> tag.
 */
export const SecureAudio = memo(
  forwardRef<HTMLAudioElement, SecureAudioProps>(function SecureAudio(
    { src, fallback, onSignedUrlReady, ...props },
    ref
  ) {
    const isDocumentVisible = useDocumentVisibility();
    const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
    const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
    const remoteScopeApiBasePath = useRemoteScopeStore(state => state.apiBasePath);
    const workspaceMediaAuthReady = isWorkspaceMediaRequestReady();
    const [dataSrc, setDataSrc] = useState<string | undefined>(undefined);
    const [isLoading, setIsLoading] = useState(true);
    const mountedRef = useRef(true);
    const currentUrlRef = useRef<string | undefined>(undefined);
    const dataSrcRef = useRef<string | undefined>(undefined);
    const onSignedUrlReadyRef = useRef(onSignedUrlReady);
    dataSrcRef.current = dataSrc;
    onSignedUrlReadyRef.current = onSignedUrlReady;

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    useEffect(() => {
      const resolvedSrc = resolveSecureMediaRequestUrl(src) ?? src;
      if (!resolvedSrc) {
        setDataSrc(undefined);
        setIsLoading(false);
        currentUrlRef.current = undefined;
        return;
      }

      if (!isDocumentVisible) {
        return;
      }

      if (!workspaceMediaAuthReady) {
        const sourceChanged = currentUrlRef.current !== resolvedSrc;
        if (sourceChanged) {
          setDataSrc(undefined);
        }
        setIsLoading(sourceChanged || !dataSrcRef.current);
        currentUrlRef.current = resolvedSrc;
        return;
      }

      if (!urlNeedsSecureFetch(resolvedSrc)) {
        setDataSrc(resolvedSrc);
        setIsLoading(false);
        currentUrlRef.current = resolvedSrc;
        onSignedUrlReadyRef.current?.(resolvedSrc);
        return;
      }

      setIsLoading(currentUrlRef.current !== resolvedSrc || !dataSrcRef.current);
      currentUrlRef.current = resolvedSrc;

      fetchWithSignedHeaders(resolvedSrc)
        .then(dataUrl => {
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            setDataSrc(dataUrl);
            setIsLoading(false);
            onSignedUrlReadyRef.current?.(dataUrl);
          }
        })
        .catch(error => {
          console.warn('[SecureAudio] Failed to fetch with signed headers:', error);
          if (mountedRef.current && currentUrlRef.current === resolvedSrc) {
            setDataSrc(resolvedSrc);
            setIsLoading(false);
          }
        });
    }, [
      src,
      isDocumentVisible,
      remoteScopeAuthReady,
      remoteScopeDeviceId,
      remoteScopeApiBasePath,
      workspaceMediaAuthReady,
    ]);

    if (isLoading) {
      return fallback ? <>{fallback}</> : null;
    }

    if (!dataSrc) {
      return null;
    }

    return <audio ref={ref} src={dataSrc} {...props} />;
  })
);
SecureAudio.displayName = 'SecureAudio';

// ============================================================================
// SecureSource (for use inside <video> with multiple sources)
// ============================================================================

export interface SecureSourceProps {
  /** The source URL to sign */
  src: string | undefined;
  /** MIME type of the source */
  type?: string;
}

/**
 * A source element that automatically signs URLs for remote session requests.
 * Use this inside <video> elements that need multiple source formats.
 */
export const SecureSource = memo(function SecureSource({ src, type }: SecureSourceProps) {
  const [dataSrc, setDataSrc] = useState<string | undefined>(undefined);
  const mountedRef = useRef(true);
  const currentUrlRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!src) {
      setDataSrc(undefined);
      currentUrlRef.current = undefined;
      return;
    }

    if (src === currentUrlRef.current && dataSrc) {
      return;
    }

    if (!urlNeedsSecureFetch(src)) {
      setDataSrc(src);
      currentUrlRef.current = src;
      return;
    }

    currentUrlRef.current = src;

    fetchWithSignedHeaders(src)
      .then(dataUrl => {
        if (mountedRef.current && currentUrlRef.current === src) {
          setDataSrc(dataUrl);
        }
        // Data URLs don't need cleanup like blob URLs
      })
      .catch(() => {
        if (mountedRef.current && currentUrlRef.current === src) {
          setDataSrc(src);
        }
      });
  }, [src]);

  if (!dataSrc) {
    return null;
  }

  return <source src={dataSrc} type={type} />;
});

// ============================================================================
// SecureTrack (for use inside <video> for subtitles/captions)
// ============================================================================

export interface SecureTrackProps extends TrackHTMLAttributes<HTMLTrackElement> {
  /** Subtitle/caption source URL to load (session asset URLs are supported). */
  src: string | undefined;
}

const srtToVtt = (srt: string): string => {
  const normalized = srt.replace(/\r\n/g, '\n').trim();
  if (normalized.length === 0) {
    return 'WEBVTT\n\n';
  }
  // Basic SRT -> VTT:
  // - Add WEBVTT header
  // - Replace "," with "." in timestamps
  // - Keep cue numbering lines (they're allowed but not required)
  const withDotTimestamps = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );
  return `WEBVTT\n\n${withDotTimestamps}\n`;
};

const textToVttDataUrl = (text: string): string => {
  return `data:text/vtt;charset=utf-8,${encodeURIComponent(text)}`;
};

export const SecureTrack = memo(function SecureTrack({ src, ...props }: SecureTrackProps) {
  const [dataSrc, setDataSrc] = useState<string | undefined>(undefined);
  const mountedRef = useRef(true);
  const currentUrlRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!src) {
      setDataSrc(undefined);
      currentUrlRef.current = undefined;
      return;
    }

    if (src === currentUrlRef.current && dataSrc) {
      return;
    }

    currentUrlRef.current = src;

    // For data URLs, pass through as-is.
    if (src.startsWith('data:')) {
      setDataSrc(src);
      return;
    }

    const isSrt = /\.srt(\?|#|$)/i.test(src);

    fetchTextWithSignedHeaders(src)
      .then(text => {
        if (!mountedRef.current || currentUrlRef.current !== src) {
          return;
        }
        if (isSrt) {
          setDataSrc(textToVttDataUrl(srtToVtt(text)));
          return;
        }
        // If it already looks like VTT, keep it. Otherwise, still wrap as VTT data URL so
        // Chromium's <track> parser doesn't depend on server Content-Type.
        const trimmed = text.replace(/\r\n/g, '\n').trimStart();
        const vttText = trimmed.startsWith('WEBVTT') ? trimmed : `WEBVTT\n\n${trimmed}\n`;
        setDataSrc(textToVttDataUrl(vttText));
      })
      .catch(error => {
        console.warn('[SecureTrack] Failed to fetch track:', error);
        if (mountedRef.current && currentUrlRef.current === src) {
          setDataSrc(undefined);
        }
      });
  }, [src, dataSrc]);

  if (!dataSrc) {
    return null;
  }

  return <track src={dataSrc} {...props} />;
});

// ============================================================================
// useSignedUrl hook (for custom use cases)
// ============================================================================

/**
 * Hook to get a signed URL for any resource.
 * Useful when you need the signed URL for custom rendering or other purposes.
 * Now returns a data URL after fetching with signed headers.
 */
export function useSignedUrl(url: string | undefined): {
  signedUrl: string | undefined;
  isLoading: boolean;
} {
  const [signedUrl, setSignedUrl] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const lastResolvedUrlRef = useRef<string | undefined>(undefined);
  const currentUrlRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (url === currentUrlRef.current) {
      return;
    }

    const processingUrl = url;
    currentUrlRef.current = url;

    if (!url) {
      // Don't clear signedUrl - keep last good value to prevent flash
      setIsLoading(false);
      return;
    }

    if (!urlNeedsSecureFetch(url)) {
      setSignedUrl(url);
      lastResolvedUrlRef.current = url;
      setIsLoading(false);
      return;
    }

    setIsLoading(true);

    fetchWithSignedHeaders(url)
      .then(dataUrl => {
        if (mountedRef.current && currentUrlRef.current === processingUrl) {
          setSignedUrl(dataUrl);
          lastResolvedUrlRef.current = dataUrl;
          setIsLoading(false);
        }
      })
      .catch(error => {
        console.warn('[useSignedUrl] fetch failed:', error);
        if (mountedRef.current && currentUrlRef.current === processingUrl) {
          // Keep last good URL on error
          setSignedUrl(lastResolvedUrlRef.current ?? (url.includes('/session-assets/') ? undefined : url));
          setIsLoading(false);
        }
      });
  }, [url]);

  return { signedUrl, isLoading };
}
