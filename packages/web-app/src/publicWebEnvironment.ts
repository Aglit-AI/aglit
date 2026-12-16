import installerCommands from './installerCommands.json';

type PublicWebKey =
  | 'VITE_DOMAIN_NAME' | 'VITE_APP_HOST' | 'VITE_PUBLIC_API_BASE_URL'
  | 'VITE_PUBLIC_CHAT_BASE_URL' | 'VITE_OAUTH_CALLBACK_ORIGIN' | 'VITE_GOOGLE_WEB_CLIENT_ID' | 'VITE_APPLE_CLIENT_ID'
  | 'VITE_CLI_INSTALL_COMMAND' | 'VITE_MAC_DOWNLOAD_URL'
  | 'VITE_WINDOWS_DOWNLOAD_URL' | 'VITE_IOS_DOWNLOAD_URL' | 'VITE_ANDROID_DOWNLOAD_URL';

declare global {
  interface Window { __AGLIT_PUBLIC_WEB_ENV__?: Partial<Record<PublicWebKey, string>> }
}

/** Public deployment settings only. Authentication material never belongs here. */
export function publicWebSetting(key: PublicWebKey): string {
  const runtime = typeof window === 'undefined' ? undefined : window.__AGLIT_PUBLIC_WEB_ENV__?.[key];
  const value = (runtime ?? import.meta.env[key] ?? '').trim();
  if (/[\u0000-\u001f\u007f]/.test(value) || value.length > 2048) throw Error('Invalid public web setting');
  return value;
}

export function publicWebUrl(key: PublicWebKey, fallback = '', relative = false): string {
  const value = publicWebSetting(key) || fallback;
  if (!value) return '';
  if (relative && /^\/(?!\/)/.test(value)) return value;
  const url = new URL(value);
  if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw Error('Public web URLs require HTTPS or loopback');
  }
  return url.toString().replace(/\/$/, '');
}

const installOverride = publicWebSetting('VITE_CLI_INSTALL_COMMAND');
const stagingOverride = /^npm install -g @aglit-ai\/cli@staging$/.test(installOverride);
const staging = stagingOverride || publicWebSetting('VITE_DOMAIN_NAME') === 'staging.aglit.ai' ||
  (typeof window !== 'undefined' && window.location.hostname === 'staging.aglit.ai');

/** The one install command per platform and channel; Aglit Setup downloads embed the same strings. */
export function installerCommand(platform: 'windows' | 'mac', stagingRelease = staging): string {
  return installerCommands[platform][stagingRelease ? 'staging' : 'production'];
}

/**
 * Aglit Setup: a signed Mac app (in a DMG) or Windows program that opens Terminal or
 * PowerShell and runs installerCommand(platform). Built by packages/setup-launcher.
 * Only offered while the page shows that same command (not on custom installs).
 */
export function setupDownloadUrl(platform: 'windows' | 'mac', stagingRelease = staging): string | null {
  if (installOverride && !stagingOverride) return null;
  return `/downloads/Aglit-Setup${stagingRelease ? '-Staging' : ''}.${platform === 'mac' ? 'dmg' : 'exe'}`;
}

const platform = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'windows' : 'mac';
export const CLI_INSTALL_COMMAND = installOverride && !stagingOverride ? installOverride : installerCommand(platform);
