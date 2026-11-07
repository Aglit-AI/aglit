// Hosted local apps use the public account bootstrap instead of a Desktop bridge.
declare const __AGLIT_HOSTED_LOCAL_APP__: boolean | undefined;

const DEFAULT_LOCAL_PUBLIC_API_PORT = '8787';
const DEFAULT_LOCAL_SUBDOMAIN_PROXY_PORT = '8788';
const DEFAULT_LOCAL_WEB_VITE_PORT = '5173';
const DEFAULT_LOCAL_APP_VITE_PORT = '6173';
const DEFAULT_LOCAL_DESKTOP_VITE_PORT = '5174';
// Match the isolated desktop-only launcher; 492xx belongs to managed generations.
const DEFAULT_LOCAL_DESKTOP_RUNTIME_PORT = '55217';
const DEFAULT_LOCAL_DEV_DOMAIN_ROOT = 'aglit.app';
const DEFAULT_LOCAL_APP_HOSTNAME = `console.${DEFAULT_LOCAL_DEV_DOMAIN_ROOT}`;
export const LEGACY_LOCAL_APP_HOSTNAME = 'app.localhost';
const LEGACY_LOCAL_DEV_DOMAIN_ROOT = 'aglit.test';
const DEFAULT_PRODUCTION_APP_HOST = 'console.aglit.ai';
const HOSTED_ENVIRONMENT_APP_HOSTNAMES = ['dev.aglit.ai', 'console.dev.aglit.ai', 'staging.aglit.ai', 'console.staging.aglit.ai'];
export const ACCOUNT_SESSION_SYNC_PATH = '/auth/session/sync';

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

export const LOCAL_DEV_DOMAIN_ROOT = readHostnameValue(
  ['AGLIT_LOCAL_DEV_DOMAIN_ROOT', 'VITE_LOCAL_DEV_DOMAIN_ROOT'],
  DEFAULT_LOCAL_DEV_DOMAIN_ROOT
);

export const LOCAL_APP_HOSTNAME = readHostnameValue(
  ['AGLIT_LOCAL_APP_HOSTNAME', 'VITE_LOCAL_APP_HOSTNAME'],
  DEFAULT_LOCAL_APP_HOSTNAME
);

export const APP_HOSTNAME = readHostnameValue(
  ['APP_HOST', 'VITE_APP_HOST', 'AGLIT_APP_HOST', 'PUBLIC_APP_HOST'],
  DEFAULT_PRODUCTION_APP_HOST
);
const normalizeHostname = (hostname: string): string =>
  hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

export const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
};

export const isLocalDevDomainHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  const domainRoot = LOCAL_DEV_DOMAIN_ROOT.trim().toLowerCase();
  return (
    normalized === 'dev.aglit.ai' ||
    normalized.endsWith('.dev.aglit.ai') ||
    normalized === DEFAULT_LOCAL_DEV_DOMAIN_ROOT ||
    normalized.endsWith(`.${DEFAULT_LOCAL_DEV_DOMAIN_ROOT}`) ||
    normalized === domainRoot ||
    normalized.endsWith(`.${domainRoot}`) ||
    normalized === LEGACY_LOCAL_DEV_DOMAIN_ROOT ||
    normalized.endsWith(`.${LEGACY_LOCAL_DEV_DOMAIN_ROOT}`)
  );
};

export const isLegacyLocalDevHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  return isLoopbackHostname(normalized) || normalized.endsWith('.localhost');
};

export const isLocalAppHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  return (
    normalized === LOCAL_APP_HOSTNAME ||
    normalized === LEGACY_LOCAL_APP_HOSTNAME ||
    normalized === DEFAULT_LOCAL_APP_HOSTNAME ||
    normalized === 'dev.aglit.ai'
  );
};

export const isLocalDevHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  if (
    typeof __AGLIT_HOSTED_LOCAL_APP__ !== 'undefined' &&
    __AGLIT_HOSTED_LOCAL_APP__ === true &&
    isLocalAppHostname(normalized)
  ) {
    return false;
  }
  return (
    isLegacyLocalDevHostname(normalized) ||
    isLocalDevDomainHostname(normalized) ||
    isLocalAppHostname(normalized)
  );
};

export const isProductionAppHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  return normalized === APP_HOSTNAME || normalized === DEFAULT_PRODUCTION_APP_HOST;
};

export const isHostedEnvironmentAppHostname = (hostname: string): boolean =>
  HOSTED_ENVIRONMENT_APP_HOSTNAMES.includes(normalizeHostname(hostname));

export const isBrowserHostedAppHostname = (hostname: string): boolean =>
  isLocalAppHostname(hostname) || isProductionAppHostname(hostname) ||
  isHostedEnvironmentAppHostname(hostname);

export const isVanityWorkspaceHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  if (isLoopbackHostname(normalized) || isBrowserHostedAppHostname(normalized)) {
    return false;
  }
  if (
    normalized === LOCAL_DEV_DOMAIN_ROOT ||
    normalized === `www.${LOCAL_DEV_DOMAIN_ROOT}` ||
    normalized === LEGACY_LOCAL_DEV_DOMAIN_ROOT ||
    normalized === `www.${LEGACY_LOCAL_DEV_DOMAIN_ROOT}` ||
    normalized === 'aglit.ai' ||
    normalized === 'www.aglit.ai'
  ) {
    return false;
  }
  return (
    normalized.endsWith('.localhost') ||
    isLocalDevDomainHostname(normalized) ||
    normalized.endsWith('.aglit.ai')
  );
};

export const isLocalDeviceApiHostname = (hostname: string): boolean => {
  const normalized = normalizeHostname(hostname);
  return (
    normalized.endsWith('-api.localhost') || normalized.endsWith('-api.dev.aglit.ai') ||
    normalized.endsWith('-api.aglit.app') || normalized.endsWith(`-api.${LOCAL_DEV_DOMAIN_ROOT}`)
  );
};

const usesHttpsLocalOrigin = (hostname: string): boolean => isLocalDevDomainHostname(hostname);

const isDefaultPortForProtocol = (protocol: 'http' | 'https', port: string): boolean =>
  (protocol === 'https' && port === '443') || (protocol === 'http' && port === '80');

const buildLocalOrigin = (hostname: string, port: string): string => {
  const normalizedHost = hostname.trim() || LOCAL_APP_HOSTNAME;
  const protocol = usesHttpsLocalOrigin(normalizedHost) ? 'https' : 'http';
  if (isDefaultPortForProtocol(protocol, port)) {
    return `${protocol}://${normalizedHost}`;
  }
  return `${protocol}://${normalizedHost}:${port}`;
};

export const getLocalPublicApiOrigin = (hostname = 'localhost'): string =>
  buildLocalOrigin(hostname, LOCAL_PUBLIC_API_PORT);

export const LOCAL_APP_PUBLIC_PORT = '443';

export const getLocalAppPublicOrigin = (hostname = LOCAL_APP_HOSTNAME): string =>
  buildLocalOrigin(
    hostname,
    usesHttpsLocalOrigin(hostname) ? LOCAL_APP_PUBLIC_PORT : LOCAL_SUBDOMAIN_PROXY_PORT
  );

export const getProductionAppOrigin = (): string => `https://${APP_HOSTNAME}`;

export const getAppOrigin = (hostname?: string): string => {
  let targetHost = hostname;
  if (
    !targetHost &&
    typeof globalThis !== 'undefined' &&
    (globalThis as { location?: { hostname?: string } }).location?.hostname
  ) {
    targetHost = String(
      (globalThis as { location?: { hostname?: string } }).location?.hostname || ''
    );
  }
  const normalized = normalizeHostname(targetHost || '');
  if (!normalized) {
    return getProductionAppOrigin();
  }
  if (isHostedEnvironmentAppHostname(normalized)) {
    return `https://${normalized}`;
  }
  if (isLocalAppHostname(normalized)) {
    return getLocalAppPublicOrigin(normalized);
  }
  if (isLegacyLocalDevHostname(normalized)) {
    return getLocalAppPublicOrigin(LEGACY_LOCAL_APP_HOSTNAME);
  }
  if (isLocalDevDomainHostname(normalized)) {
    return getLocalAppPublicOrigin(LOCAL_APP_HOSTNAME);
  }
  return getProductionAppOrigin();
};

export const getLocalAppViteOrigin = (hostname = 'localhost'): string =>
  buildLocalOrigin(hostname, LOCAL_APP_VITE_PORT);

export const getLocalWebViteOrigin = (hostname = 'localhost'): string =>
  buildLocalOrigin(hostname, LOCAL_WEB_VITE_PORT);

export const getLocalOAuthCallbackOrigin = (): string => getLocalAppPublicOrigin();

export const getLocalDesktopViteOrigin = (hostname = 'localhost'): string =>
  buildLocalOrigin(hostname, LOCAL_DESKTOP_VITE_PORT);

export const getLocalDesktopRuntimeOrigin = (hostname = '127.0.0.1'): string =>
  buildLocalOrigin(hostname, LOCAL_DESKTOP_RUNTIME_PORT);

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
      `https://${LOCAL_APP_HOSTNAME}:${LOCAL_SUBDOMAIN_PROXY_PORT}`,
      'https://console.aglit.app',
      'https://dev.aglit.ai',
      'https://console.aglit.test',
      getLocalAppPublicOrigin(LEGACY_LOCAL_APP_HOSTNAME),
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
