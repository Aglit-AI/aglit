import {
  isLegacyLocalDevHostname,
  isLocalAppHostname,
  isLocalDevHostname,
} from '../../types/src/local-dev-origins';
import { matchesConfiguredLocalAppHostname } from './utils/localAppHostname';

export { matchesConfiguredLocalAppHostname } from './utils/localAppHostname';

const apiBaseEnv =
  typeof import.meta !== 'undefined'
    ? (import.meta.env?.VITE_PUBLIC_API_BASE_URL ?? '').trim()
    : '';

const chatBaseEnv =
  typeof import.meta !== 'undefined'
    ? (import.meta.env?.VITE_PUBLIC_CHAT_BASE_URL ?? '').trim()
    : '';

export const LOCAL_DEV_APP_HOSTNAME =
  typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_LOCAL_APP_HOSTNAME ?? '').trim() : '';

/**
 * Detect if running on localhost and return appropriate default URLs.
 * In local dev, use relative URLs so Vite proxy can forward to localhost:8787.
 * In production, use console.aglit.ai absolute URLs.
 */
/** Check if the hostname is a local development address */
export const isLocalWebDevHost = (hostname: string): boolean =>
  isLocalDevHostname(hostname) ||
  matchesConfiguredLocalAppHostname(hostname, LOCAL_DEV_APP_HOSTNAME);

export const isLocalWebAppHost = (hostname: string): boolean =>
  hostname === 'app.aglit.ai' || hostname === 'console.aglit.ai' ||
  isLocalAppHostname(hostname) || isLegacyLocalDevHostname(hostname) ||
  matchesConfiguredLocalAppHostname(hostname, LOCAL_DEV_APP_HOSTNAME);

const isVanityWorkspaceHost = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    (normalized.endsWith('.aglit.ai') && normalized !== 'console.aglit.ai' && normalized !== 'app.aglit.ai') ||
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
  return 'https://console.aglit.ai/api';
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
  return 'https://console.aglit.ai';
};

export const API_BASE_URL = apiBaseEnv.length > 0 ? apiBaseEnv : getDefaultApiBaseUrl();

export const APP_CHAT_BASE_URL = chatBaseEnv.length > 0 ? chatBaseEnv : getDefaultChatBaseUrl();
