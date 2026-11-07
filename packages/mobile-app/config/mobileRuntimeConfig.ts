import {MOBILE_OAUTH_DEEP_LINK_PREFIX, MOBILE_PINNED_APP_ORIGIN} from './mobileAppIdentity';
import {readMobileAccountServer} from './accountServerSelection';
import * as Device from 'expo-device';
import { NativeModules, Platform } from 'react-native';
import {
  resolvePublicRuntimeEnvironment,
  type PublicRuntimeEnvironmentKey,
} from './publicRuntimeEnvironment';
import {
  getLocalPublicApiOrigin,
  LOCAL_APP_HOSTNAME,
  LOCAL_PUBLIC_API_PORT,
} from '@aglit-ai/types';
import {
  DEFAULT_PUBLIC_API_BASE_URL,
  DEFAULT_PUBLIC_API_REMOTE_ACCESS_API_URL,
  DEFAULT_PUBLIC_API_ROOT_URL,
} from '@aglit-ai/public-api-client';
import {
  getRemoteSessionErrorReason,
  isRemoteSessionSetupRequiredError,
  shouldClearRemoteSessionDeviceKeys,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import {
  preferDevClientLocalSurfaceHost,
  resolveRemoteSurfaceHostOverride,
  rewritePhysicalIosViteSurfaceHost,
} from './remoteSurfaceHostOverride';

const normalizeDevLoopbackHost = (value: string): string => {
  if (!__DEV__) {
    return value;
  }
  try {
    const parsed = new URL(value);
    if (Platform.OS === 'ios') {
      // Keep iOS Simulator traffic on localhost so it matches the ATS exception domain.
      if (parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') {
        parsed.hostname = 'localhost';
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

const pinnedDevEnvironment: Partial<Record<PublicRuntimeEnvironmentKey, string>> = MOBILE_PINNED_APP_ORIGIN ? {
  ENVIRONMENT: 'development',
  DOMAIN: 'dev.aglit.ai',
  API_BASE_URL: `${MOBILE_PINNED_APP_ORIGIN}/api`,
  REMOTE_ACCESS_API_URL: `${MOBILE_PINNED_APP_ORIGIN}/remote-access/api`,
  REMOTE_SURFACE_HOST_URL: MOBILE_PINNED_APP_ORIGIN,
  GOOGLE_OAUTH_REDIRECT_URI: `${MOBILE_PINNED_APP_ORIGIN}/oauth/callback`,
  FACEBOOK_OAUTH_REDIRECT_URI: `${MOBILE_PINNED_APP_ORIGIN}/oauth/callback`,
  APPLE_OAUTH_REDIRECT_URI: `${MOBILE_PINNED_APP_ORIGIN}/auth/apple/callback`,
} : {};
export const resolvePlatformEnv = (key: PublicRuntimeEnvironmentKey, fallback?: string): string =>
  pinnedDevEnvironment[key] ?? resolvePublicRuntimeEnvironment(key, Platform.OS, fallback);

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');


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

const resolveIosUsbTunnelHost = (): string => {
  if (!__DEV__ || Platform.OS !== 'ios') {
    return '';
  }
  const fromEnv = process.env.EXPO_PUBLIC_IOS_USB_TUNNEL_HOST?.trim() || '';
  const normalizedEnv = fromEnv.replace(/^\[/, '').replace(/\]$/, '');
  if (normalizedEnv) {
    if (normalizedEnv === 'localhost') {
      return '127.0.0.1';
    }
    return normalizedEnv;
  }
  // Host-bridge Vite proxy listens on USB NCM IPv4 :6173 and forwards to guest Vite.
  return '169.254.102.237';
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
    : DEFAULT_PUBLIC_API_BASE_URL
);
const localRemoteAccessOriginOverride = getRawEnvOverride('AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN');
const localAppPublicOriginOverride = getRawEnvOverride('AGLIT_LOCAL_APP_PUBLIC_ORIGIN');
const RAW_REMOTE_ACCESS_API_URL =
  resolvePlatformEnv('REMOTE_ACCESS_API_URL') ||
  (localRemoteAccessOriginOverride
    ? `${localRemoteAccessOriginOverride.replace(/\/+$/, '')}/remote-access/api`
    : undefined);

export const DEFAULT_ACCOUNT_SERVER_ORIGIN=new URL(RAW_API_BASE_URL).origin;
const savedAccountServer=readMobileAccountServer().origin;
const defaultApiBaseUrl = normalizeDevLoopbackHost(normalizeLocalhostForAndroid(RAW_API_BASE_URL));
let resolvedApiBaseUrl = savedAccountServer ? savedAccountServer+'/api' : defaultApiBaseUrl;
let resolvedAppHostUrl = DEFAULT_PUBLIC_API_ROOT_URL;
try {
  // An account endpoint does not grant native-renderer authority to that server.
  resolvedAppHostUrl = new URL(defaultApiBaseUrl).origin;
} catch (error) {
  console.warn('[config] Failed to derive APP_HOST_URL from API_BASE_URL:', error);
}

const shouldForceAndroidLocalhost =
  process.env.EXPO_PUBLIC_ANDROID_FORCE_LOCALHOST === '1' ||
  process.env.AGLIT_ANDROID_FORCE_LOCALHOST === '1';
if (!MOBILE_PINNED_APP_ORIGIN && Platform.OS === 'android' && __DEV__ && shouldForceAndroidLocalhost) {
  resolvedApiBaseUrl = forceLocalhostForAndroidDev(resolvedApiBaseUrl);
  resolvedAppHostUrl = forceLocalhostForAndroidDev(resolvedAppHostUrl);
}
resolvedApiBaseUrl = stripTrailingSlashes(resolvedApiBaseUrl);
resolvedAppHostUrl = stripTrailingSlashes(resolvedAppHostUrl);

export const API_BASE_URL = resolvedApiBaseUrl;
export const APP_HOST_URL = resolvedAppHostUrl;
export const APP_DOMAIN = resolvePlatformEnv('DOMAIN', 'aglit.ai');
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
  appHostUrl: string,
  useSelectedAccountServer = true
): string => {
  if(useSelectedAccountServer&&savedAccountServer)return savedAccountServer+'/remote-access/api';
  if (rawRemoteAccessApiUrl && rawRemoteAccessApiUrl.trim().length > 0) {
    return stripTrailingSlashes(
      normalizeDevLoopbackHost(normalizeLocalhostForAndroid(rawRemoteAccessApiUrl.trim()))
    );
  }
  if (!__DEV__ || IS_PRODUCTION_ENVIRONMENT) {
    return DEFAULT_PUBLIC_API_REMOTE_ACCESS_API_URL;
  }
  return `${resolvePublicApiOrigin(apiBaseUrl, appHostUrl)}/remote-access/api`;
};

const resolveRemoteSurfaceHostUrl = (remoteAccessApiUrl: string, appHostUrl: string): string => {
  if (MOBILE_PINNED_APP_ORIGIN) return MOBILE_PINNED_APP_ORIGIN;
  // Expo only replaces EXPO_PUBLIC_* references when they use static dot notation.
  // Keep these accesses explicit so a physical dev client honors the local shared-UI
  // origin instead of silently falling back to production.
  const override = resolveRemoteSurfaceHostOverride({
    platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other',
    ios: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS,
    android: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID,
    shared: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL,
    fallback: resolvePlatformEnv('REMOTE_SURFACE_HOST_URL'),
  });
  const isPhysicalIos = Platform.OS === 'ios' && Device.isDevice === true;
  const finalizeRemoteSurfaceHostUrl = (value: string): string =>
    rewritePhysicalIosViteSurfaceHost({
      isDev: Boolean(__DEV__),
      isIos: Platform.OS === 'ios',
      hostUrl: preferDevClientLocalSurfaceHost({
        isDev: Boolean(__DEV__) && !IS_PRODUCTION_ENVIRONMENT,
        hostUrl: stripTrailingSlashes(
          normalizeDevLoopbackHost(normalizeLocalhostForAndroid(value))
        ),
        localSurfaceHostUrl: localAppPublicOriginOverride,
      }),
      usbTunnelHost: isPhysicalIos ? undefined : resolveIosUsbTunnelHost(),
    });
  if (override && override.trim().length > 0) {
    return finalizeRemoteSurfaceHostUrl(override.trim());
  }

  let origin = appHostUrl.replace(/\/+$/, '');
  try {
    const uiApiUrl = savedAccountServer
      ? resolveRemoteAccessApiUrl(RAW_REMOTE_ACCESS_API_URL, defaultApiBaseUrl, appHostUrl, false)
      : remoteAccessApiUrl;
    origin = new URL(uiApiUrl).origin.replace(/\/+$/, '');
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
        parsed.hostname.endsWith('.localhost') ||
        parsed.hostname === 'aglit.app' ||
        parsed.hostname.endsWith('.aglit.app');
      if (isLocalHost && (!parsed.port || parsed.port === '8787')) {
        const localAppPublicOrigin = override || localAppPublicOriginOverride;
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

  return finalizeRemoteSurfaceHostUrl(origin);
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
export const getRemoteSurfaceHostUrl = (): string =>
  resolveRemoteSurfaceHostUrl(REMOTE_ACCESS_API_URL, APP_HOST_URL);

export const buildRemoteDeviceApiOrigin = (deviceId: string | null | undefined): string | null => {
  void deviceId;
  return null;
};

export const buildRemoteDeviceApiUrl = (deviceId: string | null | undefined): string | null => {
  void deviceId;
  return null;
};

export const resolveRemoteAccessApiUrlForDevice = (deviceId: string | null | undefined): string => {
  void deviceId;
  return REMOTE_ACCESS_API_URL;
};

export const resolveRemoteRuntimeBaseUrlForDevice = (
  deviceId: string | null | undefined
): string => {
  void deviceId;
  try {
    return new URL(REMOTE_ACCESS_API_URL).origin;
  } catch {
    return REMOTE_ACCESS_API_URL.replace(/\/remote-access\/api\/?$/i, '');
  }
};

// Dev22 uses the public registrations compiled into its native shell even when
// the shared Metro process retains the legacy Dev21 environment.
const pinnedDevGoogle = MOBILE_PINNED_APP_ORIGIN ? {
  "loginWeb": "457287340016-ntr8frigtmufmc7ha60f485njqfrp2qk.apps.googleusercontent.com",
  "toolsWeb": "457287340016-0a5efel5gcvvn41d1fkmlg5a7dl145h5.apps.googleusercontent.com",
  "loginIos": "457287340016-f4hdqitv8td2mflquvcvcn0ipib458oi.apps.googleusercontent.com",
  "toolsIos": "457287340016-scdqvdcpqillhhfp0bog5uq0nc3ekpe7.apps.googleusercontent.com"
} : null;

export const GOOGLE_WEB_CLIENT_ID =
  pinnedDevGoogle?.toolsWeb ||
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
export const GOOGLE_LOGIN_WEB_CLIENT_ID = pinnedDevGoogle?.loginWeb || process.env.EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID || '';
export const GOOGLE_IOS_CLIENT_ID =
  pinnedDevGoogle?.toolsIos ||
  process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ||
  '457287340016-jq2uocq663hbpssls1ni2teokkgbdkn3.apps.googleusercontent.com';
// Public login-only client registered for this bundle and its native callback.
// Releases must not depend on a private env backup containing this public ID.
export const GOOGLE_LOGIN_IOS_CLIENT_ID =
  pinnedDevGoogle?.loginIos ||
  process.env.EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID ||
  '457287340016-t3q5764gajh0ra0rs3psj9tosltjpn92.apps.googleusercontent.com';
export const GOOGLE_ANDROID_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || GOOGLE_WEB_CLIENT_ID;
export const GOOGLE_ANDROID_NATIVE_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_NATIVE_CLIENT_ID ||
  '457287340016-3omr0jf3lfoeja2164ismgq2974531dg.apps.googleusercontent.com';
// Dedicated Web server audience for native Android ID-token login, independent
// of the browser login client and Google's Android package/certificate binding.
export const GOOGLE_LOGIN_ANDROID_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID ||
  '457287340016-6av0a2tsi110dtuna447e3arksd8b42t.apps.googleusercontent.com';
export const GOOGLE_STRICT_ANDROID_NATIVE_AUTH =
  process.env.EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH !== '0';
export const WEB_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_WEB || 'G-9BD7CF7579';
export const IOS_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_IOS || WEB_GA_MEASUREMENT_ID;
export const ANDROID_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_ANDROID || WEB_GA_MEASUREMENT_ID;
export const GOOGLE_NATIVE_STATE_MARKER = '::native::';
export const GOOGLE_NATIVE_CALLBACK_URL = `${MOBILE_OAUTH_DEEP_LINK_PREFIX}oauth/google/callback`;
export const GOOGLE_NATIVE_OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
export const FACEBOOK_NATIVE_STATE_MARKER = '::facebook-native::';
export const FACEBOOK_NATIVE_CALLBACK_URL = `${MOBILE_OAUTH_DEEP_LINK_PREFIX}oauth/facebook/callback`;
export const FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
export const X_NATIVE_CALLBACK_URL = `${MOBILE_OAUTH_DEEP_LINK_PREFIX}oauth/x/callback`;
export const X_OAUTH_REQUEST_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_FACEBOOK_APP_ID = '1457037565868722';
export const FACEBOOK_APP_ID =
  process.env.EXPO_PUBLIC_FACEBOOK_APP_ID ||
  process.env.EXPO_PUBLIC_META_APP_ID ||
  DEFAULT_FACEBOOK_APP_ID;
export const GOOGLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'GOOGLE_OAUTH_REDIRECT_URI',
  new URL('/oauth/callback', APP_HOST_URL).href
);
export const FACEBOOK_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'FACEBOOK_OAUTH_REDIRECT_URI',
  new URL('/oauth/callback', APP_HOST_URL).href
);
export const APPLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'APPLE_OAUTH_REDIRECT_URI',
  new URL('/auth/apple/callback', APP_HOST_URL).href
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

export const REMOTE_CREDENTIAL_RESET_REASONS = {
  has: shouldClearRemoteSessionDeviceKeys,
};

export { getRemoteSessionErrorReason, isRemoteSessionSetupRequiredError };

const readErrorRecord = (error: unknown): Record<string, unknown> | null =>
  error && typeof error === 'object' ? (error as Record<string, unknown>) : null;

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
