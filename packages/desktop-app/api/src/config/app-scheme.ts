/**
 * App URI scheme configuration.
 *
 * In development, use aglit-ai-dev:// to avoid conflicts with the production app.
 * In production, use aglit-ai://.
 *
 * Set via AGLIT_APP_SCHEME environment variable.
 */
export const APP_SCHEME = process.env.AGLIT_APP_SCHEME || 'aglit-ai';

/** Full scheme prefix for session assets (e.g., "aglit-ai://session/") */
export const SESSION_ASSET_SCHEME = `${APP_SCHEME}://session/`;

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
