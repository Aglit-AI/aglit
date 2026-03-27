/**
 * Session Asset URL utilities
 *
 * This module handles resolution of session asset URLs using the app scheme.
 * Format: {scheme}://session/agents/{agentId}/sessions/{sessionId}/{path}
 *
 * The scheme is configurable via VITE_APP_SCHEME env var (defaults to aglit-ai-dev in development).
 * Use aglit-ai-dev in development to avoid conflicts with production app.
 *
 * This scheme is the single source of truth for session assets and works across:
 * - Desktop app (resolves to localhost API)
 * - Remote chat page (resolves to remote access API)
 */

import { REMOTE_ACCESS_PREFIXES } from '@aglit-ai/types';

import {
  API_CONFIG,
  ensureRemoteAgentContext,
  getApiUrl,
  getPublicChatSessionOwnerToken,
  readMetaContent,
} from '../config/api';

// App scheme from environment, defaults to aglit-ai-dev in development.
export const APP_SCHEME =
  import.meta.env.VITE_APP_SCHEME || (import.meta.env.DEV ? 'aglit-ai-dev' : 'aglit-ai');
export const SESSION_ASSET_SCHEME = `${APP_SCHEME}://session/`;

// Both possible session asset schemes (for parsing URIs that may have been created in different environments)
const SESSION_ASSET_SCHEME_PROD = 'aglit-ai://session/';
const SESSION_ASSET_SCHEME_DEV = 'aglit-ai-dev://session/';

/**
 * Check if a URI is a session asset URI (either prod or dev scheme).
 * This is more permissive than checking against SESSION_ASSET_SCHEME,
 * allowing us to parse URIs created in any environment.
 */
export const isAnySessionAssetUri = (uri: string): boolean => {
  return uri.startsWith(SESSION_ASSET_SCHEME_PROD) || uri.startsWith(SESSION_ASSET_SCHEME_DEV);
};

/**
 * Strip either session asset scheme from a URI.
 * Returns undefined if the URI doesn't start with a known scheme.
 */
export const stripAnySessionAssetScheme = (uri: string): string | undefined => {
  if (uri.startsWith(SESSION_ASSET_SCHEME_PROD)) {
    return uri.slice(SESSION_ASSET_SCHEME_PROD.length);
  }
  if (uri.startsWith(SESSION_ASSET_SCHEME_DEV)) {
    return uri.slice(SESSION_ASSET_SCHEME_DEV.length);
  }
  return undefined;
};

const ensureLeadingSlash = (value: string) => (value.startsWith('/') ? value : `/${value}`);

const absoluteSessionPathToSessionAssets = (value: string): string | undefined => {
  const normalized = value.replace(/\\/g, '/');
  const marker = '/agents/';
  const markerIndex = normalized.indexOf(marker);
  if (markerIndex < 0) {
    return undefined;
  }

  const tail = normalized.slice(markerIndex + 1); // strip leading slash
  const segments = tail.split('/').filter(Boolean);
  // Expected: agents/{agentId}/sessions/{sessionId}/{...rest}
  if (segments.length < 5) {
    return undefined;
  }
  if (segments[0] !== 'agents' || segments[2] !== 'sessions') {
    return undefined;
  }

  const [, agentId, , sessionId, ...rest] = segments;
  if (!agentId || !sessionId || rest.length === 0) {
    return undefined;
  }

  const encodedAgent = encodeURIComponent(agentId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = rest.map(part => encodeURIComponent(part)).join('/');

  const prefix = isRemoteChatMode() ? getRemoteChatAssetPrefix() : '';
  return `${prefix}/session-assets/${encodedAgent}/${encodedSession}/${encodedRest}`;
};

const getRemoteChatMode = (): 'public' | 'workspace' | 'user' | null => {
  if (typeof window === 'undefined') return null;
  const remoteScope = (window as any).__REMOTE_CHAT_SCOPE__;
  if (remoteScope === 'workspace') return 'workspace';
  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'public') return 'public';
  if (chatMode === 'user') return 'user';
  const pathname = window.location?.pathname ?? '';
  if (pathname === '/remote-access/workspace' || pathname.startsWith('/remote-access/workspace/')) {
    return 'workspace';
  }
  return null;
};

const isRemoteChatMode = (): boolean => getRemoteChatMode() !== null;

const getRemoteChatAssetPrefix = (): string => {
  const mode = getRemoteChatMode();
  if (mode === 'public') {
    return REMOTE_ACCESS_PREFIXES.public;
  }
  if (mode === 'workspace') {
    return REMOTE_ACCESS_PREFIXES.workspace;
  }
  if (mode === 'user') {
    return REMOTE_ACCESS_PREFIXES.user;
  }
  return '';
};

const getCurrentRemoteAssetAgentId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected =
    typeof (window as any).__AGENT_ID__ === 'string' ? (window as any).__AGENT_ID__ : null;
  const meta = readMetaContent('aglit-remote-agent-id');
  const candidate = typeof injected === 'string' && injected.trim().length > 0 ? injected : meta;
  if (typeof candidate !== 'string') {
    return null;
  }
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const rescopeRemoteSessionAssetAgent = (value: string): string => {
  if (!isRemoteChatMode()) {
    return value;
  }

  const currentAgentId = getCurrentRemoteAssetAgentId();
  if (!currentAgentId) {
    return value;
  }

  const match = value.match(
    /^((?:\/remote-access\/(?:public|workspace|user)(?:\/api)?)?)\/session-assets\/([^/]+)\/([^/]+)(\/.+)?$/i
  );
  if (!match) {
    return value;
  }

  const [, prefix = '', sourceAgentId, sessionId, suffix = ''] = match;
  let decodedSourceAgentId = sourceAgentId;
  try {
    decodedSourceAgentId = decodeURIComponent(sourceAgentId);
  } catch {
    decodedSourceAgentId = sourceAgentId;
  }

  if (!decodedSourceAgentId || decodedSourceAgentId === currentAgentId) {
    return value;
  }

  return `${prefix}/session-assets/${encodeURIComponent(currentAgentId)}/${sessionId}${suffix}`;
};

const SESSION_OWNER_QUERY_PARAM = 'sessionOwnerToken';

const extractSessionIdFromSessionAssetPath = (path: string): string | null => {
  const match = path.match(/\/session-assets\/[^/]+\/([^/?#]+)/i);
  if (!match || !match[1]) {
    return null;
  }
  return decodeURIComponent(match[1]);
};

const appendSessionOwnerTokenIfNeeded = (path: string): string => {
  const mode = getRemoteChatMode();
  if (mode !== 'public') {
    return path;
  }

  const sessionId = extractSessionIdFromSessionAssetPath(path);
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

/**
 * Parse session asset URI and convert to /session-assets/ path.
 * Format: {scheme}://session/agents/{agentId}/sessions/{sessionId}/{path}
 * Output: /session-assets/{agentId}/{sessionId}/{path}
 *
 * Handles both aglit-ai:// and aglit-ai-dev:// schemes.
 */
const parseSessionAssetUri = (uri: string): string | undefined => {
  const relative = stripAnySessionAssetScheme(uri);
  if (relative === undefined) {
    return undefined;
  }

  const segments = relative.split('/').filter(Boolean);

  // Expected: agents/{agentId}/sessions/{sessionId}/{...rest}
  if (segments.length < 4) {
    return undefined;
  }

  const [scope, agentId, sessionsLabel, sessionId, ...rest] = segments;
  if (scope !== 'agents' || sessionsLabel !== 'sessions') {
    return undefined;
  }

  const encodedAgent = encodeURIComponent(agentId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = rest.map(part => encodeURIComponent(part)).join('/');

  const prefix = isRemoteChatMode() ? getRemoteChatAssetPrefix() : '';
  const basePath = `${prefix}/session-assets/${encodedAgent}/${encodedSession}`;

  return encodedRest ? `${basePath}/${encodedRest}` : basePath;
};

/**
 * Normalize a candidate URL to a /session-assets/ path.
 */
const normalizeCandidate = (candidate: string): string => {
  // Handle already-prefixed remote access paths
  if (
    candidate.startsWith(`${REMOTE_ACCESS_PREFIXES.public}/session-assets/`) ||
    candidate.startsWith(`${REMOTE_ACCESS_PREFIXES.workspace}/session-assets/`) ||
    candidate.startsWith(`${REMOTE_ACCESS_PREFIXES.user}/session-assets/`)
  ) {
    return candidate;
  }

  if (candidate.startsWith('/api/session-assets/')) {
    return candidate;
  }

  // Add remote chat prefix if needed for /session-assets/ paths
  if (candidate.startsWith('/session-assets/')) {
    if (isRemoteChatMode()) {
      const prefix = getRemoteChatAssetPrefix();
      if (prefix) {
        return `${prefix}${candidate}`;
      }
    }
    return candidate;
  }

  // Parse session asset URI scheme (handles both aglit-ai://session/ and aglit-ai-dev://session/)
  if (isAnySessionAssetUri(candidate)) {
    const parsed = parseSessionAssetUri(candidate);
    return parsed ?? candidate;
  }

  // Convert absolute local session paths into /session-assets URLs.
  const parsedAbsoluteSessionPath = absoluteSessionPathToSessionAssets(candidate);
  if (parsedAbsoluteSessionPath) {
    return parsedAbsoluteSessionPath;
  }

  return candidate;
};

/**
 * Build a session asset URL from a candidate path.
 * Returns undefined if the candidate cannot be resolved to a valid session-assets URL.
 */
type SessionAssetHostFileContext = {
  agentId?: string | null;
  sessionId?: string | null;
};

const isLikelyHostFilePath = (value: string): boolean => {
  if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')) {
    return true;
  }
  // Restrict unix-style absolute host paths to known local roots so we don't
  // accidentally rewrite normal app routes.
  return /^\/(?:Users|home|var|tmp|private|Volumes|mnt|opt|Library)\//.test(value);
};

const absoluteHostFilePathToSessionAssets = (
  value: string,
  hostFileContext?: SessionAssetHostFileContext
): string | undefined => {
  if (!isLikelyHostFilePath(value) || isRemoteChatMode()) {
    return undefined;
  }

  const agentId =
    typeof hostFileContext?.agentId === 'string' ? hostFileContext.agentId.trim() : '';
  const sessionId =
    typeof hostFileContext?.sessionId === 'string' ? hostFileContext.sessionId.trim() : '';
  if (!agentId || !sessionId) {
    return undefined;
  }

  return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/host-file?path=${encodeURIComponent(
    value
  )}`;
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
  const effectiveCandidate = hostFilePath ?? normalized;

  // Check if it's now a valid session-assets path
  if (
    effectiveCandidate.startsWith('/session-assets/') ||
    effectiveCandidate.startsWith('/api/session-assets/') ||
    effectiveCandidate.startsWith(`${REMOTE_ACCESS_PREFIXES.public}/session-assets/`) ||
    effectiveCandidate.startsWith(`${REMOTE_ACCESS_PREFIXES.workspace}/session-assets/`) ||
    effectiveCandidate.startsWith(`${REMOTE_ACCESS_PREFIXES.user}/session-assets/`)
  ) {
    return appendSessionOwnerTokenIfNeeded(rescopeRemoteSessionAssetAgent(effectiveCandidate));
  }

  // If it starts with /, treat it as a relative path
  if (effectiveCandidate.startsWith('/')) {
    return appendSessionOwnerTokenIfNeeded(
      rescopeRemoteSessionAssetAgent(ensureLeadingSlash(effectiveCandidate))
    );
  }

  return undefined;
}

const isElectronEnvironment = typeof window !== 'undefined' && Boolean((window as any).electronAPI);

const getPortForProtocol = (protocol: string, explicitPort?: string): string => {
  if (explicitPort && explicitPort.length > 0) {
    return explicitPort;
  }
  return protocol === 'https:' ? '443' : '80';
};

const parsedApiBaseUrl = (() => {
  try {
    const value = API_CONFIG.BASE_URL;
    if (typeof value !== 'string' || value.length === 0) {
      return null;
    }
    if (!/^https?:\/\//i.test(value)) {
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
  const apiPort = getPortForProtocol(parsedApiBaseUrl.protocol, parsedApiBaseUrl.port);
  const windowPort = getPortForProtocol(protocol, port);
  return (
    parsedApiBaseUrl.hostname === hostname &&
    apiPort === windowPort &&
    parsedApiBaseUrl.protocol === protocol
  );
};

const shouldPreferRelativeSessionAssetPath = (path: string): boolean => {
  const startsWithSessionAsset =
    path.startsWith('/session-assets/') ||
    path.startsWith('/api/session-assets/') ||
    path.startsWith(`${REMOTE_ACCESS_PREFIXES.public}/session-assets/`) ||
    path.startsWith(`${REMOTE_ACCESS_PREFIXES.workspace}/session-assets/`) ||
    path.startsWith(`${REMOTE_ACCESS_PREFIXES.user}/session-assets/`);
  if (!startsWithSessionAsset) {
    return false;
  }

  if (isElectronEnvironment) {
    const protocol = typeof window !== 'undefined' ? window.location.protocol : undefined;
    // Packaged app runs with file:// protocol and needs full API URLs
    if (protocol === 'file:') {
      return false;
    }

    // During development the renderer runs on the Vite dev server (different port)
    if (!isSameOriginAsApi()) {
      return false;
    }
  }

  return true;
};

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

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

    if (url.protocol !== 'http:') {
      return src;
    }

    const shouldRewriteForHttpsPage =
      pageProtocol === 'https:' && (isLocalHost || sameHost || matchesApiHost);

    if (!shouldRewriteForHttpsPage) {
      return src;
    }

    const relativePath = `${url.pathname}${url.search}${url.hash}`;
    if (!relativePath.startsWith('/')) {
      return `/${relativePath}`;
    }
    return relativePath;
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

/**
 * Resolve a session asset URL from a list of candidates.
 * Returns the first valid URL found.
 */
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

    if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
      return trimmed;
    }

    let resolved: string;
    if (/^https?:\/\//i.test(trimmed)) {
      resolved = rewriteForBrowserCsp(trimmed);
    } else {
      const built = buildSessionAssetUrl(trimmed, options);
      if (!built) {
        continue;
      }
      resolved = toAbsolutePath(built);
    }

    // Add cache control for remote chat mode to ensure images are properly cached
    resolved = ensureRemoteAgentContext(resolved);

    if (isRemoteChatMode() && resolved) {
      const joiner = resolved.includes('?') ? '&' : '?';
      // Use stale-while-revalidate pattern - browser will cache but check for updates
      resolved = `${resolved}${joiner}cache=swr`;
    }

    return resolved;
  }
  return undefined;
};
