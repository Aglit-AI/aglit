import { isSameHostedEnvironmentOrigin } from '../../auth/deployment';
import {
  getLocalAppPublicOrigin,
  isLocalDevHostname as isSharedLocalDevHostname,
} from '@aglit-ai/types';
import type { Context } from 'hono';

import type { RemoteChatEnv } from './contracts';
import { VOICE_WEBSOCKET_PATHS } from './voice-websocket-protocol';

type HonoRequestContext = Context;

export const PRODUCTION_SESSION_SYNC_ORIGINS = ['https://console.aglit.ai'];

export const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Allowed WebSocket paths for remote access.
 * WebSocket upgrades to paths not in this list will be rejected.
 */
export const ALLOWED_WEBSOCKET_PATHS = new Set([...VOICE_WEBSOCKET_PATHS, '/ssh/stream', '/remote-access/api/ssh/stream']);

/**
 * Check if a WebSocket path is allowed.
 * Handles paths with query strings by extracting just the pathname.
 */
export const isAllowedWebSocketPath = (pathname: string): boolean => {
  let normalizedPath = pathname.split('?')[0];
  while (normalizedPath.length > 1 && normalizedPath.endsWith('/')) {
    normalizedPath = normalizedPath.slice(0, -1);
  }
  if (ALLOWED_WEBSOCKET_PATHS.has(normalizedPath)) return true;
  return (
    normalizedPath === '/system/remote-desktop/realtime/publisher/presence' ||
    normalizedPath === '/remote-access/api/system/remote-desktop/realtime/publisher/presence'
  );
};

export const generateNonce = (): string => {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  let binary = '';
  array.forEach(byte => {
    binary += String.fromCharCode(byte);
  });
  let nonce = btoa(binary).replaceAll('+', '-').replaceAll('/', '_');
  while (nonce.endsWith('=')) {
    nonce = nonce.slice(0, -1);
  }
  return nonce;
};

/**
 * Parse DEV_ALLOWED_ORIGINS env var into an array of origin strings.
 * Returns empty array if not set (production mode).
 */
export const parseAllowedOrigins = (env: Pick<RemoteChatEnv, 'DEV_ALLOWED_ORIGINS'>): string[] => {
  if (!env.DEV_ALLOWED_ORIGINS) {
    return [];
  }
  return env.DEV_ALLOWED_ORIGINS.split(',')
    .map(o => o.trim())
    .filter(Boolean);
};

/**
 * Check if any of the allowed origins are localhost/development origins.
 */
export const hasDevOrigins = (allowedOrigins: string[]): boolean =>
  allowedOrigins.some(
    o =>
      o.includes('localhost') ||
      o.includes('127.0.0.1') ||
      o.includes('aglit.test') ||
      o.includes('aglit.app') ||
      o === 'https://dev.aglit.ai' ||
      o === 'https://metro.dev.aglit.ai'
  );

export const isLocalDevHostname = (hostname: string): boolean => isSharedLocalDevHostname(hostname);

/**
 * Get the app base URL for error action buttons.
 * In dev mode, redirect to the web-app dev server (port 6173).
 * In production, use the production app URL.
 */
export const getAppBaseUrl = (env: Pick<RemoteChatEnv, 'DEV_ALLOWED_ORIGINS' | 'DOMAIN_NAME'> & { AGLIT_APP_ORIGIN?: string; ENVIRONMENT?: string }): string => {
  if (env.AGLIT_APP_ORIGIN) {
    const configured = new URL(env.AGLIT_APP_ORIGIN);
    const loopbackDevelopment = env.ENVIRONMENT === 'development' && configured.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(configured.hostname);
    if ((configured.protocol !== 'https:' && !loopbackDevelopment) || configured.username || configured.password || configured.search || configured.hash || configured.pathname !== '/')
      throw new Error('AGLIT_APP_ORIGIN must be an HTTPS origin (or loopback HTTP in development)');
    return configured.origin;
  }
  const isDev = hasDevOrigins(parseAllowedOrigins(env));
  if (isDev) {
    // Keep browser auth and scoped app routes on the canonical local Public API surface.
    // The direct Vite origin is only a fallback for older local configurations.
    const allowedOrigins = parseAllowedOrigins(env);
    const webAppOrigin =
      allowedOrigins.find(o => o.includes('console.aglit.test')) ??
      allowedOrigins.find(o => o.includes('console.aglit.app')) ??
      allowedOrigins.find(o => o.includes('app.localhost:8788')) ??
      allowedOrigins.find(o => o.includes(':6173'));
    return webAppOrigin || getLocalAppPublicOrigin();
  }
  return `https://console.${env.DOMAIN_NAME || (env.ENVIRONMENT === 'development' ? 'aglit.app' : 'aglit.ai')}`;
};

export const buildSecurityHeaders = (
  nonce: string,
  allowedOrigins: string[] = []
): Record<string, string> => {
  const isDev = hasDevOrigins(allowedOrigins);

  // Build extra CSP sources from allowed dev origins
  const devOrigins = allowedOrigins.filter(o => {
    try {
      const parsed = new URL(o);
      return isSharedLocalDevHostname(parsed.hostname);
    } catch {
      return (
        o.includes('localhost') ||
        o.includes('127.0.0.1') ||
        o.includes('aglit.test') ||
        o.includes('aglit.app')
      );
    }
  });

  // For connect-src: add both http/ws and https/wss versions of local origins
  const extraConnectSrc =
    devOrigins.length > 0
      ? ' ' +
        devOrigins
          .flatMap(o => [o, o.replace('http://', 'ws://').replace('https://', 'wss://')])
          .join(' ')
      : '';

  // Local Dev hostnames are allowed only when the installation lists a Dev origin.
  const devHostConnectSrc = isDev
    ? ' https://console.aglit.test https://*.aglit.test https://console.aglit.app:* https://*.aglit.app:* https://*.aglit.app wss://*.aglit.test wss://console.aglit.test wss://*.aglit.app wss://console.aglit.app:*'
    : '';

  // For script-src: add dev origins so Vite HMR scripts can load cross-origin
  const extraScriptSrc = devOrigins.length > 0 ? ' ' + devOrigins.join(' ') : '';

  // For img-src: just the http origins
  const extraImgSrc = devOrigins.length > 0 ? ' ' + devOrigins.join(' ') : '';

  // For frame-ancestors: include dev origins or deny in production
  const frameAncestors = isDev ? `'self' ${allowedOrigins.join(' ')}` : "'none'";

  return {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
    'Content-Security-Policy': [
      "default-src 'self'",
      "media-src 'self' blob: data:",
      `script-src 'self' 'wasm-unsafe-eval' blob: 'nonce-${nonce}' https://accounts.google.com https://apis.google.com https://static.cloudflareinsights.com https://www.googletagmanager.com${extraScriptSrc}`,
      `connect-src 'self' blob: https://console.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com https://cloudflareinsights.com https://www.google-analytics.com https://region1.google-analytics.com https://stats.g.doubleclick.net https://www.googletagmanager.com wss://*.aglit.ai wss://*.trycloudflare.com${devHostConnectSrc}${extraConnectSrc}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      // Allow https images so markdown/rendered content can load external assets
      `img-src 'self' data: blob: https: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com https://console.aglit.ai https://www.google-analytics.com${extraImgSrc}`,
      // A project may show its own https page beside the live device (.aglit/surface.json).
      "frame-src 'self' https:",
      `frame-ancestors ${frameAncestors}`,
      "base-uri 'self'",
      "form-action 'self' https://accounts.google.com",
      "object-src 'none'",
      // Only upgrade insecure requests in production (no dev origins)
      ...(isDev ? [] : ['upgrade-insecure-requests']),
    ].join('; '),
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': isDev ? 'SAMEORIGIN' : 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=*, geolocation=()',
  };
};

export const getRemoteEnv = (c: HonoRequestContext): RemoteChatEnv => c.env as RemoteChatEnv;

export const applySecurityHeaders = (
  headers: Headers,
  nonce: string,
  allowedOrigins: string[] = []
) => {
  const securityHeaders = buildSecurityHeaders(nonce, allowedOrigins);
  Object.entries(securityHeaders).forEach(([key, value]) => {
    headers.set(key, value);
  });
};

/**
 * Apply CORS headers to a response if the origin is allowed.
 * Used for cross-origin API requests in local dev and production.
 */
export const applyCorsHeaders = (
  headers: Headers,
  origin: string | undefined,
  env: RemoteChatEnv
) => {
  if (!origin || !isSameHostedEnvironmentOrigin(origin, env)) return;

  // Build allowed origins: production + dev origins
  const devOrigins = parseAllowedOrigins(env);
  const allAllowedOrigins = new Set([...(env.AGLIT_APP_ORIGIN ? [env.AGLIT_APP_ORIGIN] : []), ...PRODUCTION_SESSION_SYNC_ORIGINS, ...devOrigins]);

  if (allAllowedOrigins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set(
      'Access-Control-Expose-Headers',
      [
        'X-Aglit-Encrypted',
        'X-Aglit-Device-Status',
        'Retry-After',
        'Server-Timing',
        'X-Aglit-Request-Nonce',
        'X-Aglit-Request-Signature',
        'X-Aglit-Remote-Session',
      ].join(', ')
    );
    headers.set('Vary', 'Origin');
  }
};
