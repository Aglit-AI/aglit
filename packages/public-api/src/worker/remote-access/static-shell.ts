const VITE_DEV_PATH_PATTERN = /^\/(?:src\/|@vite|@react-refresh|@fs\/|node_modules\/\.vite\/)/;

const normalizeHostname = (hostname: string): string =>
  hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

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
  return (
    normalized === 'localhost' ||
    normalized === 'app.localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0'
  );
};

export const resolveDevelopmentRemoteApiBaseUrl = (
  requestHostname: string,
  loopbackPublicApiOrigin: string,
  apiPath: string
): string => {
  const normalized = normalizeHostname(requestHostname);
  if (normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '0.0.0.0') {
    return `${loopbackPublicApiOrigin.replace(/\/$/, '')}${apiPath}`;
  }
  return apiPath;
};

export const rewriteViteDevUrls = (html: string, viteServerUrl: string): string => {
  const normalizedViteOrigin = viteServerUrl.replace(/\/$/, '');
  const escapedOrigin = normalizedViteOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const absoluteVitePathPattern = new RegExp(
    `(["'])${escapedOrigin}(\\/(?:src\\/|@vite|@react-refresh|@fs\\/|node_modules\\/\\.vite\\/))`,
    'g'
  );
  return html.replace(absoluteVitePathPattern, '$1$2');
};

export const absolutizeViteDevUrls = (html: string, viteServerUrl: string): string => {
  const normalizedViteOrigin = viteServerUrl.replace(/\/$/, '');
  return html.replace(
    /\b(src|href)=("|')([^"']+)("|')/g,
    (match, attr: string, quote: string, rawUrl: string, closingQuote: string) => {
      if (!VITE_DEV_PATH_PATTERN.test(rawUrl)) {
        return match;
      }
      return `${attr}=${quote}${normalizedViteOrigin}${rawUrl}${closingQuote}`;
    }
  );
};

export const isVersionedRemoteAssetPath = (assetKey: string): boolean => {
  const normalizedKey = assetKey.replace(/^\/+/, '');
  if (!normalizedKey.startsWith('assets/') || normalizedKey.startsWith('assets/company-assets/')) {
    return false;
  }
  const filename = normalizedKey.split('/').pop() ?? '';
  const extensionIndex = filename.lastIndexOf('.');
  if (extensionIndex <= 0) {
    return false;
  }
  return /^[A-Za-z0-9_-]{8,}$/.test(filename.slice(0, extensionIndex));
};

export const getRemoteAssetCacheControl = (assetKey: string): string =>
  isVersionedRemoteAssetPath(assetKey)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=300';
