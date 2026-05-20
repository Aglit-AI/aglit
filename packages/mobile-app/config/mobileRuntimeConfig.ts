import { Platform } from 'react-native';
import {
  getLocalPublicApiOrigin,
  LOCAL_APP_HOSTNAME,
  LOCAL_PUBLIC_API_PORT,
  REMOTE_ACCESS_SESSION_SYNC_PATH,
} from '@aglit-ai/types';

const normalizeDevLoopbackHost = (value: string): string => {
  if (!__DEV__) {
    return value;
  }
  try {
    const parsed = new URL(value);
    if (Platform.OS === 'ios') {
      // Prefer IPv4 loopback in the iOS simulator; local workerd can be flaky through localhost/IPv6.
      if (parsed.hostname === 'localhost' || parsed.hostname === '::1') {
        parsed.hostname = '127.0.0.1';
        return parsed.toString();
      }
      return value;
    }
    if (parsed.hostname === '::1') {
      parsed.hostname = '127.0.0.1';
      return parsed.toString();
    }
    if (parsed.hostname === 'localhost') {
      parsed.hostname = '127.0.0.1';
      return parsed.toString();
    }
  } catch {
    // ignore parse failures
  }
  return value;
};

const normalizeLocalhostForAndroid = (value: string): string => {
  if (Platform.OS !== 'android') {
    return value;
  }
  try {
    const parsed = new URL(value);
    if (__DEV__) {
      if (parsed.hostname === '10.0.2.2') {
        parsed.hostname = 'localhost';
        return parsed.toString();
      }
      return value;
    }
    if (['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
      parsed.hostname = '10.0.2.2';
      return parsed.toString();
    }
  } catch {
    // ignore parse failures (leave value as-is)
  }
  return value;
};

export const resolvePlatformEnv = (key: string, fallback?: string): string => {
  const suffix = Platform.OS.toUpperCase();
  const platformValue = process.env[`EXPO_PUBLIC_${key}_${suffix}`];
  if (platformValue && platformValue.trim().length > 0) {
    return platformValue.trim();
  }
  const baseValue = process.env[`EXPO_PUBLIC_${key}`];
  if (baseValue && baseValue.trim().length > 0) {
    return baseValue.trim();
  }
  return fallback ?? '';
};

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');

const replaceUrlPort = (value: string, port: string): string => {
  try {
    const parsed = new URL(value);
    parsed.port = port;
    return parsed.toString();
  } catch {
    return value;
  }
};

const forceLocalhostForAndroidDev = (value: string): string => {
  try {
    const parsed = new URL(value);
    if (parsed.hostname === '10.0.2.2') {
      parsed.hostname = 'localhost';
      return parsed.toString();
    }
  } catch {
    // ignore parse failures
  }
  return value;
};

const getRawEnvOverride = (key: string): string | undefined => {
  const value = process.env[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

const DEFAULT_LOCAL_PUBLIC_API_BASE_URL = `${
  getRawEnvOverride('AGLIT_LOCAL_PUBLIC_API_ORIGIN') ?? getLocalPublicApiOrigin('localhost')
}/api`;
const RAW_ENVIRONMENT = resolvePlatformEnv('ENVIRONMENT');
const IS_PRODUCTION_ENVIRONMENT = RAW_ENVIRONMENT.trim().toLowerCase() === 'production';
const RAW_API_BASE_URL = resolvePlatformEnv(
  'API_BASE_URL',
  __DEV__ && !IS_PRODUCTION_ENVIRONMENT
    ? DEFAULT_LOCAL_PUBLIC_API_BASE_URL
    : 'https://app.aglit.ai/api'
);
const localRemoteAccessOriginOverride = getRawEnvOverride('AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN');
const localAppPublicOriginOverride = getRawEnvOverride('AGLIT_LOCAL_APP_PUBLIC_ORIGIN');
const RAW_REMOTE_ACCESS_API_URL =
  resolvePlatformEnv('REMOTE_ACCESS_API_URL') ||
  (localRemoteAccessOriginOverride
    ? `${localRemoteAccessOriginOverride.replace(/\/+$/, '')}/remote-access/api`
    : undefined);

let resolvedApiBaseUrl = normalizeDevLoopbackHost(normalizeLocalhostForAndroid(RAW_API_BASE_URL));
let resolvedAppHostUrl = 'https://app.aglit.ai';
try {
  resolvedAppHostUrl = new URL(resolvedApiBaseUrl).origin;
} catch (error) {
  console.warn('[config] Failed to derive APP_HOST_URL from API_BASE_URL:', error);
}

const shouldForceAndroidLocalhost =
  process.env.EXPO_PUBLIC_ANDROID_FORCE_LOCALHOST === '1' ||
  process.env.AGLIT_ANDROID_FORCE_LOCALHOST === '1';
if (Platform.OS === 'android' && __DEV__ && shouldForceAndroidLocalhost) {
  resolvedApiBaseUrl = forceLocalhostForAndroidDev(resolvedApiBaseUrl);
  resolvedAppHostUrl = forceLocalhostForAndroidDev(resolvedAppHostUrl);
}
resolvedApiBaseUrl = stripTrailingSlashes(resolvedApiBaseUrl);
resolvedAppHostUrl = stripTrailingSlashes(resolvedAppHostUrl);

export const API_BASE_URL = resolvedApiBaseUrl;
export const APP_HOST_URL = resolvedAppHostUrl;
export const APP_DOMAIN = resolvePlatformEnv('DOMAIN', 'aglit.ai');
export const REMOTE_ACCESS_SESSION_SYNC_ENDPOINT = REMOTE_ACCESS_SESSION_SYNC_PATH;
export const LOCAL_PUBLIC_API_DEFAULT_PORT = LOCAL_PUBLIC_API_PORT;
export const LOCAL_APP_DEFAULT_HOSTNAME = LOCAL_APP_HOSTNAME;
const resolvePublicApiOrigin = (apiBaseUrl: string, appHostUrl: string): string => {
  try {
    return new URL(apiBaseUrl).origin.replace(/\/+$/, '');
  } catch {
    return appHostUrl.replace(/\/+$/, '');
  }
};
const resolveRemoteAccessApiUrl = (
  rawRemoteAccessApiUrl: string | undefined,
  apiBaseUrl: string,
  appHostUrl: string
): string => {
  if (rawRemoteAccessApiUrl && rawRemoteAccessApiUrl.trim().length > 0) {
    return stripTrailingSlashes(
      normalizeDevLoopbackHost(normalizeLocalhostForAndroid(rawRemoteAccessApiUrl.trim()))
    );
  }
  return `${resolvePublicApiOrigin(apiBaseUrl, appHostUrl)}/remote-access/api`;
};

const resolveRemoteSurfaceHostUrl = (remoteAccessApiUrl: string, appHostUrl: string): string => {
  const override = resolvePlatformEnv('REMOTE_SURFACE_HOST_URL');
  if (override && override.trim().length > 0) {
    return stripTrailingSlashes(
      normalizeDevLoopbackHost(normalizeLocalhostForAndroid(override.trim()))
    );
  }

  let origin = appHostUrl.replace(/\/+$/, '');
  try {
    origin = new URL(remoteAccessApiUrl).origin.replace(/\/+$/, '');
  } catch {
    // Use the app host fallback.
  }

  if (__DEV__ && !IS_PRODUCTION_ENVIRONMENT) {
    try {
      const parsed = new URL(origin);
      const isLocalHost =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '10.0.2.2' ||
        parsed.hostname === '::1' ||
        parsed.hostname.endsWith('.localhost');
      if (isLocalHost && (!parsed.port || parsed.port === '8787')) {
        const localAppPublicOrigin =
          resolvePlatformEnv('REMOTE_SURFACE_HOST_URL') || localAppPublicOriginOverride;
        if (localAppPublicOrigin) {
          origin = localAppPublicOrigin;
        } else {
          parsed.port =
            process.env.EXPO_PUBLIC_REMOTE_SURFACE_PORT ||
            process.env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT ||
            '8788';
          origin = parsed.toString();
        }
      }
    } catch {
      // Keep the derived origin.
    }
  }

  return stripTrailingSlashes(normalizeDevLoopbackHost(normalizeLocalhostForAndroid(origin)));
};

export const REMOTE_ACCESS_API_URL = resolveRemoteAccessApiUrl(
  RAW_REMOTE_ACCESS_API_URL,
  API_BASE_URL,
  APP_HOST_URL
);
export const REMOTE_SURFACE_HOST_URL = resolveRemoteSurfaceHostUrl(
  REMOTE_ACCESS_API_URL,
  APP_HOST_URL
);

const DEVICE_API_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const buildRemoteDeviceApiOrigin = (
  deviceId: string | null | undefined
): string | null => {
  const normalizedDeviceId =
    typeof deviceId === 'string' ? deviceId.trim().toLowerCase() : '';
  if (!normalizedDeviceId || !DEVICE_API_LABEL_PATTERN.test(normalizedDeviceId)) {
    return null;
  }
  const domain = APP_DOMAIN.trim().toLowerCase() || 'aglit.ai';
  return `https://${normalizedDeviceId}-api.${domain}`;
};

export const buildRemoteDeviceApiUrl = (
  deviceId: string | null | undefined
): string | null => {
  const origin = buildRemoteDeviceApiOrigin(deviceId);
  return origin ? `${origin}/remote-access/api` : null;
};

export const resolveRemoteAccessApiUrlForDevice = (
  deviceId: string | null | undefined
): string => buildRemoteDeviceApiUrl(deviceId) ?? REMOTE_ACCESS_API_URL;

export const resolveRemoteRuntimeBaseUrlForDevice = (
  deviceId: string | null | undefined
): string => {
  const deviceOrigin = buildRemoteDeviceApiOrigin(deviceId);
  if (deviceOrigin) {
    return deviceOrigin;
  }
  try {
    return new URL(REMOTE_ACCESS_API_URL).origin;
  } catch {
    return REMOTE_ACCESS_API_URL.replace(/\/remote-access\/api\/?$/i, '');
  }
};

export const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
export const GOOGLE_LOGIN_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID || GOOGLE_WEB_CLIENT_ID;
export const GOOGLE_IOS_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ||
  '457287340016-jq2uocq663hbpssls1ni2teokkgbdkn3.apps.googleusercontent.com';
export const GOOGLE_LOGIN_IOS_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID || GOOGLE_IOS_CLIENT_ID;
export const GOOGLE_ANDROID_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || GOOGLE_WEB_CLIENT_ID;
export const GOOGLE_ANDROID_NATIVE_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_NATIVE_CLIENT_ID ||
  '457287340016-3omr0jf3lfoeja2164ismgq2974531dg.apps.googleusercontent.com';
export const GOOGLE_LOGIN_ANDROID_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID || GOOGLE_ANDROID_NATIVE_CLIENT_ID;
export const GOOGLE_STRICT_ANDROID_NATIVE_AUTH =
  process.env.EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH !== '0';
export const WEB_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_WEB || 'G-9BD7CF7579';
export const IOS_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_IOS || WEB_GA_MEASUREMENT_ID;
export const ANDROID_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_ANDROID || WEB_GA_MEASUREMENT_ID;
export const GOOGLE_NATIVE_STATE_MARKER = '::native::';
export const GOOGLE_NATIVE_CALLBACK_URL = 'aglit-ai://oauth/google/callback';
export const GOOGLE_NATIVE_OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
export const FACEBOOK_NATIVE_STATE_MARKER = '::facebook-native::';
export const FACEBOOK_NATIVE_CALLBACK_URL = 'aglit-ai://oauth/facebook/callback';
export const FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
export const X_NATIVE_CALLBACK_URL = 'aglit-ai://oauth/x/callback';
export const X_OAUTH_REQUEST_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_FACEBOOK_APP_ID = '1457037565868722';
export const FACEBOOK_APP_ID =
  process.env.EXPO_PUBLIC_FACEBOOK_APP_ID ||
  process.env.EXPO_PUBLIC_META_APP_ID ||
  DEFAULT_FACEBOOK_APP_ID;
export const GOOGLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'GOOGLE_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/oauth/callback'
);
export const FACEBOOK_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'FACEBOOK_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/oauth/callback'
);
export const APPLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'APPLE_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/auth/apple/callback'
);
export const X_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'X_OAUTH_REDIRECT_URI',
  X_NATIVE_CALLBACK_URL
);

export const getMobileWebAppUrl = (): string => {
  const base = REMOTE_SURFACE_HOST_URL.replace(/\/$/, '');
  const url = new URL(`${base}/`);
  url.searchParams.set('embed', 'mobile');
  url.searchParams.set('client', 'mobile');
  return url.toString();
};

export const DEVICE_SETUP_REQUIRED = 'device_setup_required';
export const DESKTOP_UNREACHABLE = 'desktop_unreachable';
export const CONNECTION_LOST = 'connection_lost';

export const MAX_RECONNECT_ATTEMPTS = 3;
export const RECONNECT_BACKOFF_MS = [2000, 5000, 10000];
export const TWO_FACTOR_REQUEST_TIMEOUT_MS = 20000;

const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'request signing key is required for this session.',
  'invalid_signature',
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
]);

export const REMOTE_CREDENTIAL_RESET_REASONS = new Set([
  'invalid_signature',
  'signing_key_missing',
  'no_signing_key',
  'request signing key is required for this session.',
]);

const readErrorRecord = (error: unknown): Record<string, unknown> | null =>
  error && typeof error === 'object' ? (error as Record<string, unknown>) : null;

const readErrorBodyRecord = (error: unknown): Record<string, unknown> | null => {
  const top = readErrorRecord(error);
  return top && top.body && typeof top.body === 'object' && !Array.isArray(top.body)
    ? (top.body as Record<string, unknown>)
    : null;
};

export const getRemoteSessionErrorReason = (error: unknown): string | null => {
  const top = readErrorRecord(error);
  const body = readErrorBodyRecord(error);
  const reason = top?.code ?? body?.reason ?? body?.error ?? body?.message;
  return typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : null;
};

export const isRemoteSessionSetupRequiredError = (error: unknown): boolean => {
  const reason = getRemoteSessionErrorReason(error);
  if (reason && REMOTE_SESSION_SETUP_REASONS.has(reason)) {
    return true;
  }
  if (reason) {
    const normalized = reason.toLowerCase();
    if (normalized.includes('signing key') || normalized.includes('signature')) {
      return true;
    }
  }
  return false;
};

export const isDesktopUnreachableError = (error: unknown): boolean => {
  const top = readErrorRecord(error);
  const statusValue = top?.status;
  const status = typeof statusValue === 'number' ? statusValue : Number.NaN;
  return status >= 500 || status === 502 || status === 503 || status === 504;
};

export const isEncryptionKeyMismatchError = (error: unknown): boolean => {
  if (!error) return false;
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('invalid ghash tag') ||
    message.includes('Unsupported state or unable to authenticate data') ||
    message.includes('decryption key') ||
    message.includes('no decryption key') ||
    message.includes('Decryption failed')
  );
};
