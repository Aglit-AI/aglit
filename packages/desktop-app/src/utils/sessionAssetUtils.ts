import {
  REMOTE_ACCESS_PUBLIC_API_PREFIX,
  REMOTE_ACCESS_USER_API_PREFIX,
} from '@aglit-ai/types';

import { API_CONFIG, ensureRemoteAgentContext, getApiUrl } from '../config/api';

const SESSION_ASSET_SCHEME = 'aglit-ai://session/';
const SHARED_ASSET_PREFIX = '~/.aglit-ai/';

const ensureLeadingSlash = (value: string) => (value.startsWith('/') ? value : `/${value}`);

const getRemoteChatMode = (): 'public' | 'user' | null => {
  if (typeof window === 'undefined') return null;
  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'public') return 'public';
  if (chatMode === 'user') return 'user';
  return null;
};

const isRemoteChatMode = (): boolean => getRemoteChatMode() !== null;

const getRemoteChatAssetPrefix = (): string => {
  const mode = getRemoteChatMode();
  if (mode === 'public') {
    return REMOTE_ACCESS_PUBLIC_API_PREFIX;
  }
  if (mode === 'user') {
    return REMOTE_ACCESS_USER_API_PREFIX;
  }
  return '';
};

const buildFromSegments = (segments: string[]): string | undefined => {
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

const normalizeCandidate = (candidate: string): string => {
  // Handle already-prefixed remote access paths
  if (
    candidate.startsWith(`${REMOTE_ACCESS_PUBLIC_API_PREFIX}/session-assets/`) ||
    candidate.startsWith(`${REMOTE_ACCESS_USER_API_PREFIX}/session-assets/`)
  ) {
    return candidate;
  }

  if (candidate.startsWith('/api/session-assets/')) {
    return candidate;
  }

  // Add remote chat prefix if needed
  if (candidate.startsWith('/session-assets/')) {
    if (isRemoteChatMode()) {
      const prefix = getRemoteChatAssetPrefix();
      if (prefix) {
        return `${prefix}${candidate}`;
      }
    }
    return candidate;
  }

  if (candidate.startsWith(SESSION_ASSET_SCHEME)) {
    const relative = candidate.slice(SESSION_ASSET_SCHEME.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  // Legacy scheme support (aglit-session://)
  if (candidate.startsWith('aglit-session://')) {
    const relative = candidate.replace('aglit-session://', '');
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  if (candidate.startsWith('session-assets://')) {
    // Legacy scheme support
    const relative = candidate.replace('session-assets://', '');
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  if (candidate.startsWith(SHARED_ASSET_PREFIX) || candidate === '~/.aglit-ai') {
    const relative = candidate === '~/.aglit-ai' ? '' : candidate.slice(SHARED_ASSET_PREFIX.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  return candidate;
};

export function buildSessionAssetUrl(candidate: string | null | undefined): string | undefined {
  if (!candidate || typeof candidate !== 'string') {
    return undefined;
  }

  const normalized = normalizeCandidate(candidate.trim());
  if (
    normalized.startsWith('/session-assets/') ||
    normalized.startsWith('/api/session-assets/') ||
    normalized.startsWith(`${REMOTE_ACCESS_PUBLIC_API_PREFIX}/session-assets/`) ||
    normalized.startsWith(`${REMOTE_ACCESS_USER_API_PREFIX}/session-assets/`)
  ) {
    return normalized;
  }

  if (normalized.startsWith(SESSION_ASSET_SCHEME)) {
    const relative = normalized.slice(SESSION_ASSET_SCHEME.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built;
  }

  // Legacy scheme support (aglit-session://)
  if (normalized.startsWith('aglit-session://')) {
    const relative = normalized.replace('aglit-session://', '');
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built;
  }

  if (normalized.startsWith(SHARED_ASSET_PREFIX)) {
    const relative = normalized.slice(SHARED_ASSET_PREFIX.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built;
  }

  if (normalized.startsWith('/')) {
    return ensureLeadingSlash(normalized);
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
    path.startsWith(`${REMOTE_ACCESS_PUBLIC_API_PREFIX}/session-assets/`) ||
    path.startsWith(`${REMOTE_ACCESS_USER_API_PREFIX}/session-assets/`);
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

const rewriteForBrowserCsp = (src: string): string => {
  if (typeof src !== 'string' || !/^https?:\/\//i.test(src)) {
    return src;
  }

  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return src;
  }

  const { protocol: pageProtocol, hostname: pageHostname, origin: _pageOrigin } = window.location;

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

export const resolveSessionAssetSrc = (
  candidates: Array<string | null | undefined>,
  _options?: { cacheBust?: boolean }
): string | undefined => {
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string') {
      continue;
    }

    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }

    let resolved: string;
    if (/^https?:\/\//i.test(trimmed)) {
      resolved = rewriteForBrowserCsp(trimmed);
    } else {
      const built = buildSessionAssetUrl(trimmed);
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
