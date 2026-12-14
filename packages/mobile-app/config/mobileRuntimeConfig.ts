import { publicEnv } from './embeddedPublicEnv';
import { mobileComputerTerms } from '../../host-setup-shared/src/contracts/mobile-computer-terms';
import {MOBILE_DEEP_LINK_SCHEME, MOBILE_OAUTH_DEEP_LINK_PREFIX, MOBILE_PINNED_APP_ORIGIN} from './mobileAppIdentity';
import {mobileAccountServerAllowsLoopback, readMobileAccountServer} from './accountServerSelection';
import { NativeModules, Platform } from 'react-native';
import { resolvePublicRuntimeEnvironment, type PublicRuntimeEnvironmentKey } from './publicRuntimeEnvironment';
import { resolveTrustedMobileWebOrigin } from '../utils/mobileWebViewSecurity';
import { DEFAULT_PUBLIC_API_BASE_URL } from '@aglit-ai/public-api-client';
import {
  getRemoteSessionErrorReason,
  isRemoteSessionSetupRequiredError,
  shouldClearRemoteSessionDeviceKeys,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

// One native-owned endpoint resolution path. Public env values are statically
// referenced in publicRuntimeEnvironment so Metro also substitutes release values.
const pinnedDevEnvironment: Partial<Record<PublicRuntimeEnvironmentKey, string>> = MOBILE_PINNED_APP_ORIGIN ? {
  ENVIRONMENT: 'development',
  DOMAIN: new URL(MOBILE_PINNED_APP_ORIGIN).hostname,
  API_BASE_URL: `${MOBILE_PINNED_APP_ORIGIN}/api`,
  REMOTE_ACCESS_API_URL: `${MOBILE_PINNED_APP_ORIGIN}/remote-access/api`,
  REMOTE_SURFACE_HOST_URL: MOBILE_PINNED_APP_ORIGIN,
  NATIVE_RUNTIME_UI_URL: MOBILE_PINNED_APP_ORIGIN,
  GOOGLE_OAUTH_REDIRECT_URI: `${MOBILE_PINNED_APP_ORIGIN}/oauth/callback`,
  FACEBOOK_OAUTH_REDIRECT_URI: `${MOBILE_PINNED_APP_ORIGIN}/oauth/callback`,
  APPLE_OAUTH_REDIRECT_URI: `${MOBILE_PINNED_APP_ORIGIN}/auth/apple/callback`,
} : {};
export const resolvePlatformEnv = (key: PublicRuntimeEnvironmentKey, fallback?: string): string =>
  pinnedDevEnvironment[key] ?? resolvePublicRuntimeEnvironment(key, Platform.OS, fallback);
const development = typeof __DEV__ !== 'undefined' && __DEV__;
function endpoint(value: string, allowDevelopmentHttp = development): string {
  const url = new URL(value);
  resolveTrustedMobileWebOrigin(value, allowDevelopmentHttp);
  if (url.search || url.hash) throw new Error('Mobile endpoint URLs cannot contain a query or fragment');
  return url.href.replace(/\/+$/, '');
}
function origin(value: string): string {
  const result = endpoint(value);
  if (new URL(result).pathname !== '/') throw new Error('Mobile renderer URL must be an origin');
  return new URL(result).origin;
}
const configuredApi = endpoint(resolvePlatformEnv('API_BASE_URL', DEFAULT_PUBLIC_API_BASE_URL));
export const DEFAULT_ACCOUNT_SERVER_ORIGIN = new URL(configuredApi).origin;
const selectedAccountServer = readMobileAccountServer().origin;
export const API_BASE_URL = selectedAccountServer
  ? endpoint(`${selectedAccountServer}/api`, mobileAccountServerAllowsLoopback) : configuredApi;
// Account selection controls authenticated APIs, never native renderer trust.
export const APP_HOST_URL = DEFAULT_ACCOUNT_SERVER_ORIGIN;
export const APP_DOMAIN = resolvePlatformEnv('DOMAIN', new URL(APP_HOST_URL).hostname);
export const REMOTE_ACCESS_API_URL = selectedAccountServer
  ? endpoint(`${selectedAccountServer}/remote-access/api`, mobileAccountServerAllowsLoopback)
  : endpoint(resolvePlatformEnv('REMOTE_ACCESS_API_URL', `${APP_HOST_URL}/remote-access/api`));
export const REMOTE_SURFACE_HOST_URL = origin(resolvePlatformEnv('REMOTE_SURFACE_HOST_URL', APP_HOST_URL));
// A Dev app whose bundle lacks Dev endpoints (e.g. Android Metro started
// without the Dev env) must fail clearly instead of silently using production,
// where its sign-in approvals reach production devices, never Dev computers.
if (MOBILE_DEEP_LINK_SCHEME === 'aglit-ai-dev' && !MOBILE_PINNED_APP_ORIGIN &&
    [DEFAULT_ACCOUNT_SERVER_ORIGIN, REMOTE_SURFACE_HOST_URL].includes(new URL(DEFAULT_PUBLIC_API_BASE_URL).origin)) {
  throw new Error('Aglit (Dev) was bundled with production endpoints. Restart Metro with the Dev environment (EXPO_PUBLIC_* from the Dev metro.env).');
}
export const getRemoteSurfaceHostUrl = (): string => REMOTE_SURFACE_HOST_URL;
export const MOBILE_TERMS_URL = mobileComputerTerms.documents.find(document => document.id === 'terms')!.url;
export const MOBILE_PRIVACY_URL = mobileComputerTerms.documents.find(document => document.id === 'privacy')!.url;

// An admitted native QA shell may pin its renderer independently of public env.
const nativeQaOrigin: unknown = NativeModules.MobileRuntimeUiSourceModule?.qaSourceOrigin;
export const QA_NATIVE_RUNTIME_UI_ORIGIN = nativeQaOrigin === undefined || nativeQaOrigin === ''
  ? undefined : (() => {
    if (typeof nativeQaOrigin !== 'string' || new URL(nativeQaOrigin).protocol !== 'https:')
      throw new Error('Native QA renderer requires an HTTPS origin');
    return origin(nativeQaOrigin);
  })();
export const NATIVE_RUNTIME_UI_HOST_URL = origin(QA_NATIVE_RUNTIME_UI_ORIGIN ||
  resolvePlatformEnv('NATIVE_RUNTIME_UI_URL', REMOTE_SURFACE_HOST_URL));

// Diagnostics/HMR use only the native loader's actual source, never a second
// hardcoded server or a webpage/route-selected destination. Disabled in releases.
export function getMobileDevelopmentSourceUrl(): URL | null {
  if (!development) return null;
  const raw = NativeModules.SourceCode?.scriptURL ?? NativeModules.SourceCode?.getConstants?.()?.scriptURL;
  try {
    const url = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
    if (url.username || url.password || url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    return url;
  } catch { return null; }
}

export const buildRemoteDeviceApiOrigin = (_deviceId: string | null | undefined): string | null => null;
export const buildRemoteDeviceApiUrl = (_deviceId: string | null | undefined): string | null => null;
export const resolveRemoteAccessApiUrlForDevice = (_deviceId: string | null | undefined): string => REMOTE_ACCESS_API_URL;
export const resolveRemoteRuntimeBaseUrlForDevice = (_deviceId: string | null | undefined): string => new URL(REMOTE_ACCESS_API_URL).origin;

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
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID') ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
export const GOOGLE_LOGIN_WEB_CLIENT_ID = pinnedDevGoogle?.loginWeb || publicEnv(process.env.EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID') || '';
export const GOOGLE_IOS_CLIENT_ID =
  pinnedDevGoogle?.toolsIos ||
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID') ||
  '457287340016-jq2uocq663hbpssls1ni2teokkgbdkn3.apps.googleusercontent.com';
// Public login-only client registered for this bundle and its native callback.
// Releases must not depend on a private env backup containing this public ID.
export const GOOGLE_LOGIN_IOS_CLIENT_ID =
  pinnedDevGoogle?.loginIos ||
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID') ||
  '457287340016-t3q5764gajh0ra0rs3psj9tosltjpn92.apps.googleusercontent.com';
export const GOOGLE_ANDROID_CLIENT_ID =
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID') || GOOGLE_WEB_CLIENT_ID;
export const GOOGLE_ANDROID_NATIVE_CLIENT_ID =
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_ANDROID_NATIVE_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_ANDROID_NATIVE_CLIENT_ID') ||
  '457287340016-3omr0jf3lfoeja2164ismgq2974531dg.apps.googleusercontent.com';
// Dedicated Web server audience for native Android ID-token login, independent
// of the browser login client and Google's Android package/certificate binding.
export const GOOGLE_LOGIN_ANDROID_CLIENT_ID =
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID, 'EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID') ||
  '457287340016-6av0a2tsi110dtuna447e3arksd8b42t.apps.googleusercontent.com';
export const GOOGLE_STRICT_ANDROID_NATIVE_AUTH =
  publicEnv(process.env.EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH, 'EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH') !== '0';
export const WEB_GA_MEASUREMENT_ID =
  publicEnv(process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_WEB, 'EXPO_PUBLIC_GA_MEASUREMENT_ID_WEB') || 'G-9BD7CF7579';
export const IOS_GA_MEASUREMENT_ID =
  publicEnv(process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_IOS, 'EXPO_PUBLIC_GA_MEASUREMENT_ID_IOS') || WEB_GA_MEASUREMENT_ID;
export const ANDROID_GA_MEASUREMENT_ID =
  publicEnv(process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_ANDROID, 'EXPO_PUBLIC_GA_MEASUREMENT_ID_ANDROID') || WEB_GA_MEASUREMENT_ID;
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
  publicEnv(process.env.EXPO_PUBLIC_FACEBOOK_APP_ID, 'EXPO_PUBLIC_FACEBOOK_APP_ID') ||
  publicEnv(process.env.EXPO_PUBLIC_META_APP_ID, 'EXPO_PUBLIC_META_APP_ID') ||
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
