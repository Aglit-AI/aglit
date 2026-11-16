import { publicWebSetting, publicWebUrl } from './publicWebEnvironment';
import { privateDevAccountValue } from '../../types/src/private-dev-account';
import {
  isLegacyLocalDevHostname,
  isLocalAppHostname,
  isLocalDevHostname,
} from '../../types/src/local-dev-origins';
import { matchesConfiguredLocalAppHostname } from './utils/localAppHostname';

export { matchesConfiguredLocalAppHostname } from './utils/localAppHostname';

const apiBaseEnv =
  typeof import.meta !== 'undefined'
    ? publicWebUrl('VITE_PUBLIC_API_BASE_URL', '', true)
    : '';

const chatBaseEnv =
  typeof import.meta !== 'undefined'
    ? publicWebUrl('VITE_PUBLIC_CHAT_BASE_URL')
    : '';

export const LOCAL_DEV_APP_HOSTNAME =
  typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_LOCAL_APP_HOSTNAME ?? '').trim() : '';

// One deployment domain drives console navigation, callbacks and cookie scope.
export const DOMAIN_NAME = (publicWebSetting('VITE_DOMAIN_NAME') || privateDevAccountValue('domainRoot', 'aglit.ai')).trim().toLowerCase();
export const APP_ORIGIN = publicWebUrl('VITE_APP_HOST') || privateDevAccountValue('appOrigin', import.meta.env?.VITE_APP_HOST ||
  (typeof window !== 'undefined' && isLocalWebDevHost(window.location.hostname)
    ? window.location.origin : `https://console.${DOMAIN_NAME}`)).replace(/\/+$/, '');
export const HOME_ORIGIN = `https://${DOMAIN_NAME}`;
export const WEBSITE_ORIGIN = typeof window !== 'undefined' && isLocalWebDevHost(window.location.hostname)
  ? window.location.origin
  : HOME_ORIGIN;

/**
 * Detect if running on localhost and return appropriate default URLs.
 * In local dev, use relative URLs so Vite proxy can forward to localhost:8787.
 * In production, use console.aglit.ai absolute URLs.
 */
/** Check if the hostname is a local development address */
export function isLocalWebDevHost(hostname: string): boolean {
  return isLocalDevHostname(hostname) ||
    matchesConfiguredLocalAppHostname(hostname, LOCAL_DEV_APP_HOSTNAME);
}

export const isLocalWebAppHost = (hostname: string): boolean => {
  const app = new URL(APP_ORIGIN);
  // A same-origin Console may live under a path while / remains the website.
  const appPath = app.pathname.replace(/\/+$/, '');
  if (hostname === app.hostname && appPath && typeof window !== 'undefined' &&
      window.location.pathname !== appPath && !window.location.pathname.startsWith(appPath + '/')) {
    return false;
  }
  return (hostname !== DOMAIN_NAME || hostname === app.hostname) && (
    hostname === `app.${DOMAIN_NAME}` || hostname === app.hostname ||
    isLocalAppHostname(hostname) || isLegacyLocalDevHostname(hostname) ||
    matchesConfiguredLocalAppHostname(hostname, LOCAL_DEV_APP_HOSTNAME));
};

const isVanityWorkspaceHost = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    (normalized.endsWith(`.${DOMAIN_NAME}`) && normalized !== `console.${DOMAIN_NAME}` && normalized !== `app.${DOMAIN_NAME}`) ||
    (normalized.endsWith('.aglit.test') && normalized !== 'console.aglit.test') ||
    (normalized.endsWith('.aglit.app') && normalized !== 'console.aglit.app')
  );
};

const getDefaultApiBaseUrl = (): string => {
  if (typeof window !== 'undefined') {
    const { hostname } = window.location;
    if (isLocalWebDevHost(hostname)) {
      // Use relative URL - Vite proxy will forward to localhost:8787
      return '/api';
    }
    if (isVanityWorkspaceHost(hostname)) {
      // Vanity workspace hosts proxy authenticated API calls through the same origin.
      return '/api';
    }
  }
  return `${APP_ORIGIN}/api`;
};

const getDefaultChatBaseUrl = (): string => {
  if (typeof window !== 'undefined') {
    const { hostname } = window.location;
    if (isLocalWebDevHost(hostname)) {
      // Use empty string for relative URLs - Vite proxy will forward
      return '';
    }
    if (isVanityWorkspaceHost(hostname)) {
      // Keep vanity remote-app requests on the same origin so branding/auth/assets
      // are resolved through the subdomain/public-api layer instead of console.aglit.ai.
      return '';
    }
  }
  return APP_ORIGIN;
};

export const API_BASE_URL = apiBaseEnv || privateDevAccountValue('apiBaseUrl', getDefaultApiBaseUrl());

export const APP_CHAT_BASE_URL = chatBaseEnv || privateDevAccountValue('appOrigin', getDefaultChatBaseUrl());
