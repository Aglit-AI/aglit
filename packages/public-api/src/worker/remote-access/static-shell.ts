const VITE_DEV_PATH_PATTERN = /^\/(?:src\/|@vite|@react-refresh|@fs\/|node_modules\/\.vite\/)/;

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
