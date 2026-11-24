/**
 * App URI scheme configuration.
 *
 * In development, use aglit-ai-dev:// to avoid conflicts with the production app.
 * In production, use aglit-ai://.
 *
 * Set via AGLIT_APP_SCHEME environment variable.
 */
export const APP_SCHEME =
  process.env.AGLIT_APP_SCHEME ||
  (process.env.NODE_ENV === 'development' ? 'aglit-ai-dev' : 'aglit-ai');

/**
 * Mobile notifications always target the installed mobile app. Keep that scheme
 * independent from the desktop development scheme so notifications sent by a
 * local desktop runtime still open the physical mobile app.
 */
export const MOBILE_APP_SCHEME = process.env.AGLIT_MOBILE_APP_SCHEME || 'aglit-ai';

/** Full scheme prefix for session assets (e.g., "aglit-ai://session/") */
export const SESSION_ASSET_SCHEME = `${APP_SCHEME}://session/`;

// Every environment's app scheme (aglit-ai, aglit-ai-dev, aglit-ai-staging, …),
// so URIs created by any environment still parse.
const ANY_SESSION_ASSET_SCHEME = /^aglit-ai(?:-[a-z]+)?:\/\/session\//;

/**
 * Check if a URI is a session asset URI in any environment's scheme.
 * This is more permissive than checking against SESSION_ASSET_SCHEME,
 * allowing us to parse URIs created in any environment.
 */
export function isAnySessionAssetUri(uri: string): boolean {
  return ANY_SESSION_ASSET_SCHEME.test(uri);
}

/**
 * Strip any environment's session asset scheme from a URI.
 * Returns undefined if the URI doesn't start with a known scheme.
 */
export function stripAnySessionAssetScheme(uri: string): string | undefined {
  const scheme = ANY_SESSION_ASSET_SCHEME.exec(uri)?.[0];
  return scheme ? uri.slice(scheme.length) : undefined;
}

/** Build a session asset URI */
export function buildSessionAssetUri(relativePath: string): string {
  return `${SESSION_ASSET_SCHEME}${relativePath}`;
}

/** Check if a URI uses the app scheme */
export function isAppSchemeUri(uri: string): boolean {
  return uri.startsWith(`${APP_SCHEME}://`);
}

/** Check if a URI is a session asset URI */
export function isSessionAssetUri(uri: string): boolean {
  return uri.startsWith(SESSION_ASSET_SCHEME);
}

/** Strip the session asset scheme prefix from a URI */
export function stripSessionAssetScheme(uri: string): string {
  if (uri.startsWith(SESSION_ASSET_SCHEME)) {
    return uri.slice(SESSION_ASSET_SCHEME.length);
  }
  return uri;
}
