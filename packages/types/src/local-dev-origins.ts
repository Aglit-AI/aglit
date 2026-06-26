const DEFAULT_LOCAL_PUBLIC_API_PORT = '8787';
const DEFAULT_LOCAL_SUBDOMAIN_PROXY_PORT = '8788';
const DEFAULT_LOCAL_WEB_VITE_PORT = '5173';
const DEFAULT_LOCAL_APP_VITE_PORT = '6173';
const DEFAULT_LOCAL_DESKTOP_VITE_PORT = '5174';
const DEFAULT_LOCAL_DESKTOP_RUNTIME_PORT = '49217';
const DEFAULT_LOCAL_APP_HOSTNAME = 'localhost';
const LEGACY_LOCAL_APP_HOSTNAME = 'app.localhost';
const DEFAULT_PRODUCTION_APP_HOST = 'app.aglit.ai';
const DEFAULT_REMOTE_ACCESS_SESSION_SYNC_PATH = '/remote-access/api/session/sync';

const trimEnvValue = (value: string | undefined | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readProcessEnv = (key: string): string | null => {
  try {
    if (typeof process !== 'undefined' && process?.env) {
      return trimEnvValue(process.env[key]);
    }
  } catch {
    // Ignore process access failures in browser contexts.
  }
  return null;
};

const readImportMetaEnv = (key: string): string | null => {
  try {
    const importMetaEnv = new Function(
      `try { return typeof import.meta !== 'undefined' ? import.meta.env : undefined; } catch { return undefined; }`
    )() as Record<string, unknown> | undefined;
    if (importMetaEnv && typeof importMetaEnv[key] === 'string') {
      return trimEnvValue(importMetaEnv[key] as string);
    }
  } catch {
    // Ignore import.meta access failures outside ESM-aware runtimes.
  }
  return null;
};

const readEnvValue = (keys: readonly string[], fallback: string): string => {
  for (const key of keys) {
    const importMetaValue = readImportMetaEnv(key);
    if (importMetaValue) {
      return importMetaValue;
    }
    const processValue = readProcessEnv(key);
    if (processValue) {
      return processValue;
    }
  }
  return fallback;
};

const readPortValue = (keys: readonly string[], fallback: string): string => {
  const candidate = readEnvValue(keys, fallback);
  return /^\d+$/.test(candidate) ? candidate : fallback;
};

const readHostnameValue = (keys: readonly string[], fallback: string): string =>
  readEnvValue(keys, fallback).toLowerCase();

export const LOCAL_PUBLIC_API_PORT = readPortValue(
  ['AGLIT_LOCAL_PUBLIC_API_PORT', 'PUBLIC_API_PORT'],
  DEFAULT_LOCAL_PUBLIC_API_PORT
);
export const LOCAL_SUBDOMAIN_PROXY_PORT = readPortValue(
  ['AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT', 'SUBDOMAIN_PROXY_PORT'],
  DEFAULT_LOCAL_SUBDOMAIN_PROXY_PORT
);
export const LOCAL_WEB_VITE_PORT = readPortValue(
  ['AGLIT_LOCAL_WEB_VITE_PORT', 'VITE_WEB_APP_PORT'],
  DEFAULT_LOCAL_WEB_VITE_PORT
);
export const LOCAL_APP_VITE_PORT = readPortValue(
  ['AGLIT_LOCAL_APP_VITE_PORT', 'VITE_APP_PORT'],
  DEFAULT_LOCAL_APP_VITE_PORT
);
const LOCAL_LEGACY_WEB_VITE_PORT = readPortValue(
  ['VITE_WEB_APP_PORT'],
  DEFAULT_LOCAL_WEB_VITE_PORT
);
export const LOCAL_DESKTOP_VITE_PORT = readPortValue(
  ['AGLIT_LOCAL_DESKTOP_VITE_PORT', 'VITE_DESKTOP_APP_PORT'],
  DEFAULT_LOCAL_DESKTOP_VITE_PORT
);
export const LOCAL_DESKTOP_RUNTIME_PORT = readPortValue(
  ['AGLIT_LOCAL_DESKTOP_RUNTIME_PORT', 'SERVER_PORT', 'VITE_API_PORT', 'PORT'],
  DEFAULT_LOCAL_DESKTOP_RUNTIME_PORT
);

export const LOCAL_APP_HOSTNAME = readHostnameValue(
  ['AGLIT_LOCAL_APP_HOSTNAME', 'VITE_LOCAL_APP_HOSTNAME'],
  DEFAULT_LOCAL_APP_HOSTNAME
);

export const APP_HOSTNAME = readHostnameValue(['APP_HOST'], DEFAULT_PRODUCTION_APP_HOST);
export const REMOTE_ACCESS_SESSION_SYNC_PATH = readEnvValue(
  ['AGLIT_REMOTE_ACCESS_SESSION_SYNC_PATH'],
  DEFAULT_REMOTE_ACCESS_SESSION_SYNC_PATH
);

export const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '0.0.0.0';
};

export const isLocalAppHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return normalized === LOCAL_APP_HOSTNAME || normalized === LEGACY_LOCAL_APP_HOSTNAME;
};

export const isProductionAppHostname = (hostname: string): boolean =>
  hostname.trim().toLowerCase() === APP_HOSTNAME;

export const isBrowserHostedAppHostname = (hostname: string): boolean =>
  isLocalAppHostname(hostname) || isProductionAppHostname(hostname);

export const isVanityWorkspaceHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  if (isLoopbackHostname(normalized) || isBrowserHostedAppHostname(normalized)) {
    return false;
  }
  return normalized.endsWith('.localhost') || normalized.endsWith('.aglit.ai');
};

const buildLocalHttpOrigin = (hostname: string, port: string): string =>
  `http://${hostname.trim()}:${port}`;

export const getLocalPublicApiOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_PUBLIC_API_PORT);

export const getLocalAppPublicOrigin = (hostname = LOCAL_APP_HOSTNAME): string =>
  buildLocalHttpOrigin(hostname, LOCAL_SUBDOMAIN_PROXY_PORT);

export const getProductionAppOrigin = (): string => `https://${APP_HOSTNAME}`;

export const getLocalAppViteOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_APP_VITE_PORT);

export const getLocalWebViteOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_WEB_VITE_PORT);

export const getLocalOAuthCallbackOrigin = (): string => getLocalAppViteOrigin('localhost');

export const getLocalDesktopViteOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_DESKTOP_VITE_PORT);

export const getLocalDesktopRuntimeOrigin = (hostname = '127.0.0.1'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_DESKTOP_RUNTIME_PORT);

export const getAllowedLocalPublicApiOrigins = (): string[] => [
  getLocalPublicApiOrigin('localhost'),
  getLocalPublicApiOrigin('127.0.0.1'),
  getLocalPublicApiOrigin('10.0.2.2'),
];

export const getAllowedLocalAppOrigins = (): string[] => [
  ...Array.from(
    new Set([
      getLocalAppViteOrigin('localhost'),
      getLocalAppPublicOrigin(),
      getLocalAppViteOrigin('127.0.0.1'),
      getLocalWebViteOrigin('localhost'),
      getLocalWebViteOrigin('127.0.0.1'),
      `http://localhost:${LOCAL_LEGACY_WEB_VITE_PORT}`,
      `http://127.0.0.1:${LOCAL_LEGACY_WEB_VITE_PORT}`,
    ])
  ),
];

export const getAllowedLocalDesktopOrigins = (): string[] => [
  getLocalDesktopRuntimeOrigin('localhost'),
  getLocalDesktopRuntimeOrigin('127.0.0.1'),
  getLocalDesktopViteOrigin('localhost'),
  getLocalDesktopViteOrigin('127.0.0.1'),
];

export const getAllowedLocalMicrosoftOAuthRedirectUris = (): string[] => [
  `${getLocalDesktopRuntimeOrigin('localhost')}/oauth/microsoft/callback`,
  `${getLocalDesktopRuntimeOrigin('127.0.0.1')}/oauth/microsoft/callback`,
  `${getLocalDesktopViteOrigin('localhost')}/oauth/microsoft/callback`,
  `${getLocalDesktopViteOrigin('127.0.0.1')}/oauth/microsoft/callback`,
  'aglit-ai://oauth/microsoft/callback',
  'aglit-ai-dev://oauth/microsoft/callback',
];
