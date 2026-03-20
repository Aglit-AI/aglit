import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ImageSourcePropType, ScrollView as ScrollViewType } from 'react-native';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  BackHandler,
  Dimensions,
  Easing,
  FlatList,
  Image,
  InteractionManager,
  Modal,
  NativeModules,
  PixelRatio,
  Platform,
  StatusBar as RNStatusBar,
  SafeAreaView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  Line,
  Path,
  Pattern,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import type { WebViewMessageEvent } from 'react-native-webview';

import type { components } from '@aglit-ai/types';
import {
  ActiveSessionSnapshot,
  type BuilderShortcutKey,
  type ChatModeParam,
  type ChatUIMode,
  type ComputerMetricsSnapshot,
  type ComputerMetricsToolResult,
  ConversationSearchResult,
  HOME_PERSONALIZATION_SESSION_ID,
  type HomeBackgroundPersonalization,
  type HomeMusicPersonalization,
  type HomePersonalization,
  type HomePersonalizationTheme,
  type Provider,
  type RootAgentContextId,
  SOCIAL_LINKS,
  type SessionConversation,
  type SocialLinkKey,
  buildRootAgentSession,
  isValidChatModeParam,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import Constants from 'expo-constants';
import { useFonts } from 'expo-font';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import type { LucideIcon } from 'lucide-react-native';
import {
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Container,
  Cpu,
  Globe,
  HardDrive,
  Hash,
  Home,
  LogOut,
  Menu,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings,
  Sparkles as SparklesIcon,
  Terminal,
  User,
  UserCircle2,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react-native';

import { type MobileAnalyticsParams, initMobileAnalytics, trackMobileEvent } from './analytics';
import { MobileAccountDrawer } from './components/account/MobileAccountDrawer';
import { MobileChatOverlay } from './components/chat/MobileChatOverlay';
import { type MobileHomeWidgetItem } from './components/home/MobileHomeWidgetsSection';
import { MobileUnauthenticatedHero } from './components/home/MobileUnauthenticatedHero';
import type {
  MobileChatLandingSuggestionItem,
  MobileChatLandingTaskItem,
} from './components/home/chatLandingSuggestions';
import { normalizeHomePersonalizationSources } from './components/home/homePersonalizationSourceDisplay';
import {
  MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
  runMobilePersonalizationRefresh,
} from './components/home/mobilePersonalizationRefresh';
import { useChatLandingSuggestions } from './components/home/useChatLandingSuggestions';
import { MobileAppOverlays } from './components/layout/MobileAppOverlays';
import { MobileAppShell } from './components/layout/MobileAppShell';
import { MobileNavigationDrawer } from './components/navigation/MobileNavigationDrawer';
import { MobileHomePage } from './components/pages/MobileHomePage';
import { MobileNewChatPage } from './components/pages/MobileNewChatPage';
import { MobileBiometricGate } from './components/security/MobileBiometricGate';
import {
  arrayBufferToBase64,
  decryptPayload,
  deriveAESKey,
  encryptPayload,
  generateECDHKeyPair,
  generateEd25519KeyPair,
  generateNonce,
  isEncryptedEnvelope,
  signRaw as signRawWithKey,
  signRequest as signRequestWithKey,
} from './crypto';
import { setMobileTelemetryAccessToken } from './datadog';
import { useAnywhereAccessDialogEntry } from './hooks/useAnywhereAccessDialogEntry';
import { useAnywhereAccessDialogHandlers } from './hooks/useAnywhereAccessDialogHandlers';
import { useAnywhereAccessVerification } from './hooks/useAnywhereAccessVerification';
import { useIntervalRotation } from './hooks/useIntervalRotation';
import { useMobileAccountActions } from './hooks/useMobileAccountActions';
import { useMobileActiveSessionControls } from './hooks/useMobileActiveSessionControls';
import { useMobileAgentsAndChats } from './hooks/useMobileAgentsAndChats';
import { useMobileAuthSignIn } from './hooks/useMobileAuthSignIn';
import { useMobileBiometricGate } from './hooks/useMobileBiometricGate';
import { useMobileBootstrapAndWebViewRuntime } from './hooks/useMobileBootstrapAndWebViewRuntime';
import { useMobileChatActivation } from './hooks/useMobileChatActivation';
import { useMobileChatHtmlPrefetch } from './hooks/useMobileChatHtmlPrefetch';
import { useMobileChatLandingBackgroundSelection } from './hooks/useMobileChatLandingBackgroundSelection';
import { useMobileChatLandingMediaAssets } from './hooks/useMobileChatLandingMediaAssets';
import { useMobileChatLandingSelection } from './hooks/useMobileChatLandingSelection';
import { useMobileChatOpeners } from './hooks/useMobileChatOpeners';
import { useMobileChatSearchNavigation } from './hooks/useMobileChatSearchNavigation';
import { useMobileChatWebViewBridge } from './hooks/useMobileChatWebViewBridge';
import { useMobileComputerMetrics } from './hooks/useMobileComputerMetrics';
import { useMobileDeepLinkNotifications } from './hooks/useMobileDeepLinkNotifications';
import { useMobileHomeLayout } from './hooks/useMobileHomeLayout';
import { useMobileHomeResources } from './hooks/useMobileHomeResources';
import { useMobileHomeTaskRunner } from './hooks/useMobileHomeTaskRunner';
import { useMobileProviderSettings } from './hooks/useMobileProviderSettings';
import { useMobileRemoteAuthTransport } from './hooks/useMobileRemoteAuthTransport';
import { useMobileRemoteDevicePickerHandlers } from './hooks/useMobileRemoteDevicePickerHandlers';
import { useMobileRemoteDevices } from './hooks/useMobileRemoteDevices';
import { useMobileRemoteSessionDeviceActions } from './hooks/useMobileRemoteSessionDeviceActions';
import { useMobileToolExecutors } from './hooks/useMobileToolExecutors';
import { useTypedTranslation } from './i18n';
import {
  type PushRegistration,
  registerDeviceWithBackend as registerDeviceWithBackendWithContext,
  registerForPushNotificationsAsync as registerForPushNotificationsAsyncWithContext,
  requestCameraPermission,
  requestMicrophonePermission,
} from './notifications/mobilePushRegistration';
import {
  type RemoteDesktopDevice,
  type RemoteSessionRecord,
  hasStoredRemoteSessionForDevice,
  pickPreferredRemoteDesktopDeviceId,
} from './remote-access/deviceSessionSelection';
import { useAnywhereAccessStore } from './stores/anywhere-access-store';
import { mobileAppStyles as styles } from './styles/mobileAppStyles';

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });

  if (Platform.OS === 'android') {
    void Notifications.setNotificationChannelAsync('default', {
      name: 'Default',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  // Set up notification categories for actionable notifications
  // These enable action buttons on notifications when actionable mode is enabled in desktop settings
  void Notifications.setNotificationCategoryAsync('tool_approval', [
    {
      identifier: 'approve',
      buttonTitle: 'Approve',
      options: {
        opensAppToForeground: false,
      },
    },
    {
      identifier: 'approve_all',
      buttonTitle: 'Autopilot',
      options: {
        opensAppToForeground: false,
      },
    },
    {
      identifier: 'reject',
      buttonTitle: 'Reject',
      options: {
        isDestructive: true,
        opensAppToForeground: false,
      },
    },
  ]);

  // Basic session reply (no follow-ups)
  void Notifications.setNotificationCategoryAsync('session_reply', [
    {
      identifier: 'reply',
      buttonTitle: 'Reply',
      options: {
        opensAppToForeground: true,
      },
      textInput: {
        submitButtonTitle: 'Send',
        placeholder: 'Type your reply...',
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);

  // Session reply with 1 follow-up suggestion
  void Notifications.setNotificationCategoryAsync('session_reply_1', [
    {
      identifier: 'followup_1',
      buttonTitle: 'Follow-up',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);

  // Session reply with 2 follow-up suggestions
  void Notifications.setNotificationCategoryAsync('session_reply_2', [
    {
      identifier: 'followup_1',
      buttonTitle: 'Option 1',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'followup_2',
      buttonTitle: 'Option 2',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);

  // Session reply with 3 follow-up suggestions
  void Notifications.setNotificationCategoryAsync('session_reply_3', [
    {
      identifier: 'followup_1',
      buttonTitle: 'Option 1',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'followup_2',
      buttonTitle: 'Option 2',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'followup_3',
      buttonTitle: 'Option 3',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'view',
      buttonTitle: 'View',
      options: {
        opensAppToForeground: true,
      },
    },
  ]);
}

// API Configuration - loaded from environment variables with production defaults
// Set EXPO_PUBLIC_* variables in .env.development or .env.production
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

const resolvePlatformEnv = (key: string, fallback?: string): string => {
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

const RAW_API_BASE_URL = resolvePlatformEnv('API_BASE_URL', 'https://app.aglit.ai/api');
const RAW_CHAT_HOST_URL = resolvePlatformEnv('CHAT_HOST_URL') || undefined;
const RAW_DOMAIN = resolvePlatformEnv('DOMAIN', 'aglit.ai');
const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');
let API_BASE_URL = normalizeLocalhostForAndroid(RAW_API_BASE_URL);
let CHAT_HOST_URL = RAW_CHAT_HOST_URL
  ? normalizeLocalhostForAndroid(RAW_CHAT_HOST_URL)
  : 'https://app.aglit.ai';
if (!RAW_CHAT_HOST_URL) {
  try {
    CHAT_HOST_URL = new URL(API_BASE_URL).origin;
  } catch (error) {
    console.warn('[config] Failed to derive CHAT_HOST_URL from API_BASE_URL:', error);
  }
}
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
const shouldForceAndroidLocalhost =
  process.env.EXPO_PUBLIC_ANDROID_FORCE_LOCALHOST === '1' ||
  process.env.AGLIT_ANDROID_FORCE_LOCALHOST === '1';
if (Platform.OS === 'android' && __DEV__ && shouldForceAndroidLocalhost) {
  API_BASE_URL = forceLocalhostForAndroidDev(API_BASE_URL);
  CHAT_HOST_URL = forceLocalhostForAndroidDev(CHAT_HOST_URL);
}
API_BASE_URL = stripTrailingSlashes(API_BASE_URL);
CHAT_HOST_URL = stripTrailingSlashes(CHAT_HOST_URL);
if (__DEV__ && (process.env.EXPO_PUBLIC_ENVIRONMENT || 'development') === 'development') {
  try {
    const apiOrigin = new URL(API_BASE_URL).origin;
    const chatOrigin = new URL(CHAT_HOST_URL).origin;
    if (apiOrigin !== chatOrigin) {
      console.warn(
        `[config] Dev parity: forcing CHAT_HOST_URL to API_BASE_URL origin (${apiOrigin}) from ${chatOrigin}`
      );
      CHAT_HOST_URL = apiOrigin;
    }
  } catch (error) {
    console.warn('[config] Failed to enforce dev parity for CHAT_HOST_URL:', error);
  }
}
// Remote access API uses a different path prefix that routes to the desktop app's API server
const REMOTE_ACCESS_API_URL = `${CHAT_HOST_URL}/remote-access/user/api`;

const getMobileWebAppUrl = (): string => {
  const base = CHAT_HOST_URL.replace(/\/$/, '');
  const url = new URL(`${base}/`);
  url.searchParams.set('embed', 'mobile');
  url.searchParams.set('client', 'mobile');
  return url.toString();
};

// Anywhere Access setup detection
const DEVICE_SETUP_REQUIRED = 'device_setup_required';
const DESKTOP_UNREACHABLE = 'desktop_unreachable';
const CONNECTION_LOST = 'connection_lost'; // Desktop restarted or session expired

// Max reconnection attempts before showing manual reconnect button
const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_BACKOFF_MS = [2000, 5000, 10000]; // Exponential backoff delays
const TWO_FACTOR_REQUEST_TIMEOUT_MS = 20000;
const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'request signing key is required for this session.',
  'invalid_signature', // Server rejected signature - keys are corrupt/mismatched
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
]);

const REMOTE_CREDENTIAL_RESET_REASONS = new Set([
  'invalid_signature',
  'signing_key_missing',
  'no_signing_key',
  'request signing key is required for this session.',
]);

const getRemoteSessionErrorReason = (error: unknown): string | null => {
  const reason =
    (error as any)?.code ||
    (error as any)?.body?.reason ||
    (error as any)?.body?.error ||
    (error as any)?.body?.message;
  return typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : null;
};

const isRemoteSessionSetupRequiredError = (error: unknown): boolean => {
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

const isDesktopUnreachableError = (error: unknown): boolean => {
  const status = (error as any)?.status;
  return status >= 500 || status === 502 || status === 503 || status === 504;
};

/**
 * Detect encryption/decryption errors that require re-auth (key regeneration).
 * These errors indicate the encryption keys are out of sync with the server.
 */
const isEncryptionKeyMismatchError = (error: unknown): boolean => {
  if (!error) return false;
  const message = error instanceof Error ? error.message : String(error);
  // Common AES-GCM decryption failure messages
  return (
    message.includes('invalid ghash tag') ||
    message.includes('Unsupported state or unable to authenticate data') ||
    message.includes('decryption key') ||
    message.includes('no decryption key') ||
    message.includes('Decryption failed')
  );
};

const inferSigningAlgorithm = (
  publicKeyBase64?: string | null
): 'Ed25519' | 'RSA-SHA256' | undefined => {
  if (!publicKeyBase64) {
    return undefined;
  }
  const trimmed = publicKeyBase64.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('MCowBQYDK2Vw')) {
    return 'Ed25519';
  }
  if (trimmed.startsWith('MIIBIjANBgkq')) {
    return 'RSA-SHA256';
  }
  return undefined;
};

const describeGoogleSignInError = (
  error: unknown
): {
  code: string;
  message: string;
  raw: string;
  isDeveloperError: boolean;
  isInternalError: boolean;
  isServiceInvalid: boolean;
} => {
  const maybeCode = (error as { code?: unknown } | null)?.code;
  const maybeMessage = (error as { message?: unknown } | null)?.message;
  const code = typeof maybeCode === 'string' ? maybeCode.trim() : '';
  const message = typeof maybeMessage === 'string' ? maybeMessage.trim() : '';
  let raw = '';
  try {
    raw = JSON.stringify(error);
  } catch {
    raw = String(error ?? '');
  }
  const normalized = `${code} ${message} ${raw}`.toUpperCase();
  return {
    code,
    message,
    raw,
    isDeveloperError:
      normalized.includes('DEVELOPER_ERROR') || normalized.includes('STATUSCODE=10'),
    isInternalError:
      normalized.includes('INTERNAL_ERROR') ||
      normalized.includes('STATUSCODE=8') ||
      code.toUpperCase().includes('INTERNAL_ERROR'),
    isServiceInvalid: normalized.includes('SERVICE_INVALID') || normalized.includes('STATUSCODE=9'),
  };
};

const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
const GOOGLE_IOS_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ||
  '457287340016-jq2uocq663hbpssls1ni2teokkgbdkn3.apps.googleusercontent.com';
const GOOGLE_ANDROID_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || GOOGLE_WEB_CLIENT_ID;
const GOOGLE_STRICT_ANDROID_NATIVE_AUTH =
  process.env.EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH !== '0';
const WEB_GA_MEASUREMENT_ID = process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_WEB || 'G-9BD7CF7579';
const IOS_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_IOS || WEB_GA_MEASUREMENT_ID;
const ANDROID_GA_MEASUREMENT_ID =
  process.env.EXPO_PUBLIC_GA_MEASUREMENT_ID_ANDROID || WEB_GA_MEASUREMENT_ID;
const GOOGLE_NATIVE_STATE_MARKER = '::native::';
const GOOGLE_NATIVE_CALLBACK_URL = 'aglit-ai://oauth/google/callback';
const GOOGLE_NATIVE_OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
const FACEBOOK_NATIVE_STATE_MARKER = '::facebook-native::';
const FACEBOOK_NATIVE_CALLBACK_URL = 'aglit-ai://oauth/facebook/callback';
const FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
const X_NATIVE_CALLBACK_URL = 'aglit-ai://oauth/x/callback';
const X_OAUTH_REQUEST_TTL_MS = 5 * 60 * 1000;
const DEFAULT_FACEBOOK_APP_ID = '1457037565868722';
const FACEBOOK_APP_ID =
  process.env.EXPO_PUBLIC_FACEBOOK_APP_ID ||
  process.env.EXPO_PUBLIC_META_APP_ID ||
  DEFAULT_FACEBOOK_APP_ID;
const APP_VERSION =
  Constants.expoConfig?.version ||
  ((Constants.manifest2?.extra as { expoClient?: { version?: string } } | undefined)?.expoClient
    ?.version ??
    '0.1.0');

const GOOGLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'GOOGLE_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/oauth/callback'
);
const FACEBOOK_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'FACEBOOK_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/oauth/callback'
);
const APPLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'APPLE_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/auth/apple/callback'
);
const X_OAUTH_REDIRECT_URI = resolvePlatformEnv('X_OAUTH_REDIRECT_URI', X_NATIVE_CALLBACK_URL);
const DESKTOP_REQUIREMENT_COPY = 'Requires the Aglit desktop app to be running.';

const REFRESH_TOKEN_STORAGE_KEY = 'aglit_refresh_token_secure';
const USER_EMAIL_STORAGE_KEY = 'aglit_user_email';
const PUSH_TOKEN_STORAGE_KEY = 'aglit_push_token';
const OAUTH_PROVIDER_STORAGE_KEY = 'aglit_oauth_provider';
const CSRF_TOKEN_STORAGE_KEY = 'aglit_csrf_token';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit_remote_session_token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit_remote_session_id';
const REMOTE_SESSION_MAP_STORAGE_KEY = 'aglit_remote_session_by_device';
const ACTIVE_REMOTE_DEVICE_STORAGE_KEY = 'aglit_active_remote_device_id';
const SIGNING_KEYS_STORAGE_KEY = 'aglit_signing_keys';
const ENCRYPTION_KEYS_STORAGE_KEY = 'aglit_encryption_keys';
const CLIENT_INSTANCE_STORAGE_KEY = 'aglit_client_instance_id';
const X_OAUTH_REQUEST_STORAGE_KEY = 'aglit_x_oauth_request';
const HOME_RESOURCE_SCOPE_STORAGE_KEY = 'aglit_home_resource_scope';
const CHAT_LANDING_WORKSPACE_STORAGE_KEY = 'aglit_chat_landing_workspace_id';
const HOME_RESOURCE_SCOPE_ALL_VALUE = '__all_resources__';

// Native module for storing encryption keys for background notification decryption.
// iOS uses shared keychain; Android uses encrypted shared preferences.
interface SharedKeychainModuleInterface {
  storeEncryptionKey(privateKeyBase64: string): Promise<boolean>;
  getEncryptionKey(): Promise<string | null>;
  deleteEncryptionKey(): Promise<boolean>;
  hasEncryptionKey(): Promise<boolean>;
}
const SharedKeychainModule: SharedKeychainModuleInterface | undefined =
  Platform.OS === 'ios' || Platform.OS === 'android'
    ? NativeModules.SharedKeychainModule
    : undefined;

const FALLBACK_ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000; // 55 minutes
const REFRESH_MARGIN_MS = 60 * 1000; // refresh one minute before expiry
const AGENTS_PER_ROW = 2;
const DEVICE_SWIPE_ACTION_WIDTH = 86;

const PROVIDER_OPTIONS: Provider[] = [
  'aglit',
  'gemini',
  'codex',
  'claude',
  'qwen',
  'copilot',
  'ollama',
];
const SHOW_VISION_PROVIDER_SETTINGS = process.env.EXPO_PUBLIC_SHOW_VISION_PROVIDER_SETTINGS === '1';
const SHOW_PROVIDER_SHORTCUTS = process.env.EXPO_PUBLIC_SHOW_PROVIDER_SHORTCUTS === '1';

const PROVIDER_ICONS: Record<Provider, ReturnType<typeof require>> = {
  aglit: require('./assets/icon.png'),
  claude: require('./assets/anthropic.png'),
  codex: require('./assets/chat-gpt.png'),
  gemini: require('./assets/google.png'),
  qwen: require('./assets/qwen.png'),
  copilot: require('./assets/copilot.png'),
  mock: require('./assets/icon.png'),
  custom: require('./assets/icon.png'),
  ollama: require('./assets/ollama.png'),
};

type HomeScopeKind = 'all' | 'team' | 'organization' | 'company';

type HomeScopeOption = {
  value: string;
  label: string;
  kind: HomeScopeKind;
  scopeId?: string;
};

type ManagedScopeSource = {
  referenceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
};

// Strip <x_aglit_ai_pasted> tags from text (used in chat input for pill rendering)
const stripPastedTags = (text: string): string => {
  if (!text) return text;
  return text.replace(/<x_aglit_ai_pasted>/g, '').replace(/<\/x_aglit_ai_pasted>/g, '');
};

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toManagedScopeSource = (value: unknown): ManagedScopeSource | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  return {
    referenceId: toTrimmedString(record.referenceId),
    companyId: toTrimmedString(record.companyId),
    organizationId: toTrimmedString(record.organizationId),
    teamId: toTrimmedString(record.teamId),
    companyName: toTrimmedString(record.companyName),
    organizationName: toTrimmedString(record.organizationName),
    teamName: toTrimmedString(record.teamName),
  };
};

const normalizeScopeToken = (value: string | undefined | null): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const hasManagedScopeIdentity = (source: ManagedScopeSource | null | undefined): boolean =>
  Boolean(source?.referenceId || source?.companyId || source?.organizationId || source?.teamId);

const matchesChatLandingAglitScope = (
  source: ManagedScopeSource | null | undefined,
  option: ChatLandingAglitOption
): boolean => {
  if (!source) {
    return option.kind === 'default';
  }

  if (option.kind !== 'reference') {
    return !hasManagedScopeIdentity(source);
  }

  if (normalizeScopeToken(source.referenceId) === normalizeScopeToken(option.id)) {
    return true;
  }

  if (option.scopeType === 'team' && option.teamId) {
    return normalizeScopeToken(source.teamId) === normalizeScopeToken(option.teamId);
  }
  if (option.scopeType === 'organization' && option.organizationId) {
    return (
      normalizeScopeToken(source.organizationId) === normalizeScopeToken(option.organizationId)
    );
  }
  if (option.scopeType === 'company' && option.companyId) {
    return normalizeScopeToken(source.companyId) === normalizeScopeToken(option.companyId);
  }

  return false;
};

const buildHomeScopeValueForChatLandingAglit = (option: ChatLandingAglitOption): string => {
  if (option.kind !== 'reference') {
    return HOME_RESOURCE_SCOPE_ALL_VALUE;
  }
  if (option.scopeType === 'team' && option.teamId) {
    return `team:${option.teamId}`;
  }
  if (option.scopeType === 'organization' && option.organizationId) {
    return `organization:${option.organizationId}`;
  }
  if (option.scopeType === 'company' && option.companyId) {
    return `company:${option.companyId}`;
  }
  return HOME_RESOURCE_SCOPE_ALL_VALUE;
};

const buildOptimisticSessionSnapshot = ({
  agentId,
  agentName,
  message,
  sessionId,
  title,
}: {
  agentId: string;
  agentName: string;
  message: string;
  sessionId: string;
  title: string;
}): SessionConversation => {
  const now = new Date();
  return {
    id: sessionId,
    agentId,
    agentName,
    sessionPath: '',
    startTime: now,
    lastActivity: now,
    title,
    messages: [
      {
        role: 'user',
        content: message,
        timestamp: now,
        status: 'sent',
      },
    ],
    toolExecutions: [],
    pausedAction: null,
    sessionContext: {},
  };
};

const normalizeExamplePhrasePrompt = (value: string): string => {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return '';
  }
  const withoutQuestion = trimmed.replace(/\?+$/g, '').trim();
  const rewrites: Array<[RegExp, string]> = [
    [/^ask me to\s+/i, ''],
    [/^ask me\s+/i, ''],
    [/^help me\s+/i, ''],
    [/^can you\s+/i, ''],
    [/^could you\s+/i, ''],
    [/^would you\s+/i, ''],
    [/^please\s+/i, ''],
  ];

  let normalized = withoutQuestion;
  for (const [pattern, replacement] of rewrites) {
    normalized = normalized.replace(pattern, replacement).trim();
  }
  if (!normalized) {
    return '';
  }
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

const parsePackageSlug = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
  return match?.[1]?.toLowerCase() ?? null;
};

const readManagedString = (
  record: Record<string, unknown> | null,
  key: string
): string | undefined => {
  if (!record) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseManagedSourceUrl = (value: unknown): MobileManagedSource | null => {
  if (typeof value !== 'string') {
    return null;
  }

  try {
    const url = new URL(value);
    const read = (key: string): string | undefined => {
      const raw = url.searchParams.get(key);
      if (typeof raw !== 'string') {
        return undefined;
      }
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    return {
      referenceId: read('referenceId'),
      slug: read('slug'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
    };
  } catch {
    return null;
  }
};

const buildMobileScopeIdentity = (parts: {
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
}): string | null => {
  const slug = (parts.slug ?? '').trim().toLowerCase();
  const companyId = (parts.companyId ?? '').trim().toLowerCase();
  const organizationId = (parts.organizationId ?? '').trim().toLowerCase();
  const teamId = (parts.teamId ?? '').trim().toLowerCase();

  if (!slug && !companyId && !organizationId && !teamId) {
    return null;
  }

  return `slug=${slug}|company=${companyId}|organization=${organizationId}|team=${teamId}`;
};

const resolveMobileManagedAgentSource = (agent: AgentSummary): MobileManagedSource | null => {
  const agentRecord = agent as Record<string, unknown>;
  const managedSource =
    agentRecord.managedSource && typeof agentRecord.managedSource === 'object'
      ? (agentRecord.managedSource as Record<string, unknown>)
      : null;
  const importSource =
    agentRecord.importSource && typeof agentRecord.importSource === 'object'
      ? (agentRecord.importSource as Record<string, unknown>)
      : null;
  const sourceUrl =
    readManagedString(managedSource, 'sourceUrl') || readManagedString(importSource, 'sourceUrl');
  const parsedSourceUrl = parseManagedSourceUrl(sourceUrl);
  const slug =
    readManagedString(managedSource, 'slug') ||
    parsedSourceUrl?.slug ||
    parsePackageSlug(sourceUrl) ||
    undefined;

  if (
    !readManagedString(managedSource, 'referenceId') &&
    !parsedSourceUrl?.referenceId &&
    !slug &&
    !readManagedString(managedSource, 'companyId') &&
    !parsedSourceUrl?.companyId &&
    !readManagedString(managedSource, 'organizationId') &&
    !parsedSourceUrl?.organizationId &&
    !readManagedString(managedSource, 'teamId') &&
    !parsedSourceUrl?.teamId
  ) {
    return null;
  }

  return {
    referenceId: readManagedString(managedSource, 'referenceId') || parsedSourceUrl?.referenceId,
    slug,
    companyId: readManagedString(managedSource, 'companyId') || parsedSourceUrl?.companyId,
    organizationId:
      readManagedString(managedSource, 'organizationId') || parsedSourceUrl?.organizationId,
    teamId: readManagedString(managedSource, 'teamId') || parsedSourceUrl?.teamId,
  };
};

const referenceMatchesManagedSource = (
  reference: HomeTrackedReference,
  source: MobileManagedSource | null
): boolean => {
  if (!source) {
    return false;
  }

  const referenceId = (reference.id ?? '').trim().toLowerCase();
  const sourceReferenceId = (source.referenceId ?? '').trim().toLowerCase();
  if (referenceId && sourceReferenceId && referenceId === sourceReferenceId) {
    return true;
  }

  const referenceScope = buildMobileScopeIdentity(reference);
  const sourceScope = buildMobileScopeIdentity(source);
  return Boolean(referenceScope && sourceScope && referenceScope === sourceScope);
};

const shouldPreferHomeReference = (
  candidate: HomeTrackedReference,
  current: HomeTrackedReference
): boolean => {
  const candidateHasPrimaryAssistant = Boolean(candidate.primaryAssistantAgentId?.trim());
  const currentHasPrimaryAssistant = Boolean(current.primaryAssistantAgentId?.trim());
  if (candidateHasPrimaryAssistant !== currentHasPrimaryAssistant) {
    return candidateHasPrimaryAssistant;
  }

  const candidateSpecificity =
    Number(Boolean(candidate.teamId || candidate.teamName)) * 4 +
    Number(Boolean(candidate.organizationId || candidate.organizationName)) * 2 +
    Number(Boolean(candidate.companyId || candidate.companyName));
  const currentSpecificity =
    Number(Boolean(current.teamId || current.teamName)) * 4 +
    Number(Boolean(current.organizationId || current.organizationName)) * 2 +
    Number(Boolean(current.companyId || current.companyName));
  if (candidateSpecificity !== currentSpecificity) {
    return candidateSpecificity > currentSpecificity;
  }

  return candidate.id.localeCompare(current.id) > 0;
};

const dedupeHomeReferences = (references: HomeTrackedReference[]): HomeTrackedReference[] => {
  const deduped = new Map<string, HomeTrackedReference>();

  for (const reference of references) {
    const scopeIdentity = buildMobileScopeIdentity(reference) || reference.id;
    const existing = deduped.get(scopeIdentity);
    if (!existing || shouldPreferHomeReference(reference, existing)) {
      deduped.set(scopeIdentity, reference);
    }
  }

  return Array.from(deduped.values());
};

const formatMetricPercent = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : '--';

const formatMetricBytes = (value: number | null | undefined): string => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return '--';
  }
  if (value === 0) {
    return '0 B';
  }

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[unitIndex]}`;
};

const parseCompositeAgentId = (agentId: string): { agentId: string; deviceId: string | null } => {
  const atIndex = agentId.lastIndexOf('@');
  if (atIndex === -1 || atIndex === agentId.length - 1) {
    return { agentId, deviceId: null };
  }
  return {
    agentId: agentId.slice(0, atIndex),
    deviceId: agentId.slice(atIndex + 1),
  };
};

const resolveAgentTarget = (
  agentId: string,
  fallbackDeviceId: string | null
): { agentId: string; baseAgentId: string; deviceId: string | null } => {
  const parsed = parseCompositeAgentId(agentId);
  const resolvedDeviceId = parsed.deviceId ?? fallbackDeviceId;
  const compositeAgentId = resolvedDeviceId
    ? `${parsed.agentId}@${resolvedDeviceId}`
    : parsed.agentId;
  return {
    agentId: compositeAgentId,
    baseAgentId: parsed.agentId,
    deviceId: resolvedDeviceId ?? null,
  };
};

// Function to detect if we're on a tablet
const isTablet = () => {
  const { width, height } = Dimensions.get('window');
  // Using screen diagonal to determine tablet (iPad is typically 9.7" or larger)
  const screenDiagonalInches = Math.sqrt(width * width + height * height) / PixelRatio.get() / 160;
  return screenDiagonalInches >= 7; // Consider devices with >= 7" diagonal as tablets
};

const registerForPushNotificationsAsync = (): Promise<PushRegistration | null> =>
  registerForPushNotificationsAsyncWithContext({
    apiBaseUrl: API_BASE_URL,
    appVersion: APP_VERSION,
  });

const registerDeviceWithBackend = (
  registration: PushRegistration,
  accessToken: string,
  userEmail: string,
  encryptionPublicKey?: string | null
): Promise<boolean> =>
  registerDeviceWithBackendWithContext({
    registration,
    accessToken,
    userEmail,
    encryptionPublicKey,
    apiBaseUrl: API_BASE_URL,
    appVersion: APP_VERSION,
  });

// Parse deep link URL to extract navigation target
// Formats:
// - aglit-ai://session/{agentId}/{sessionId}
// - aglit-ai://voice?agentId={agentId}
// - aglit-ai://chat?agentId={agentId}
type DeepLinkTarget =
  | {
      type: 'session';
      agentId: string;
      sessionId: string;
      mode?: ChatModeParam | null;
    }
  | {
      type: 'start';
      agentId?: string | null;
      mode: ChatModeParam;
    }
  | null;

const AGLIT_DEEP_LINK_PREFIXES = ['aglit-ai://'];
const PRIMARY_DEEP_LINK_SCHEME = 'aglit-ai';
const DEFAULT_VOICE_CHAT_MODE: ChatModeParam = 'voice';
const DEFAULT_TEXT_CHAT_MODE: ChatModeParam = 'chat';

const readQueryParam = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : undefined;
  }
  return undefined;
};

type GoogleOAuthDeepLinkPayload = {
  authorizationCode: string | null;
  error: string | null;
  state: string | null;
};

type FacebookOAuthDeepLinkPayload = {
  authorizationCode: string | null;
  error: string | null;
  state: string | null;
};

type XOAuthDeepLinkPayload = {
  authorizationCode: string | null;
  state: string | null;
  error: string | null;
  oauthToken: string | null;
  oauthVerifier: string | null;
  denied: string | null;
};

type PendingGoogleBrowserOAuthState = {
  value: string;
  createdAtMs: number;
};

type PendingFacebookBrowserOAuthState = {
  value: string;
  createdAtMs: number;
};

type PendingXOAuthRequest =
  | {
      flow: 'oauth1';
      oauthToken: string;
      oauthTokenSecret: string;
      createdAtMs: number;
      apiBaseUrl?: string;
    }
  | {
      flow: 'pkce';
      state: string;
      codeVerifier: string;
      createdAtMs: number;
      apiBaseUrl?: string;
    };

const parseGoogleOAuthDeepLink = (url: string): GoogleOAuthDeepLinkPayload | null => {
  if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
    return null;
  }

  try {
    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const path = (parsed.path || '').replace(/^\/+/, '').toLowerCase();
    const isGoogleOAuthPath =
      (host === 'oauth' && path === 'google/callback') || path === 'oauth/google/callback';

    if (!isGoogleOAuthPath) {
      return null;
    }

    const queryParams = parsed.queryParams ?? {};
    const authorizationCode = readQueryParam(queryParams.code)?.trim() || null;
    const error = readQueryParam(queryParams.error)?.trim() || null;
    const state = readQueryParam(queryParams.state)?.trim() || null;
    return { authorizationCode, error, state };
  } catch (error) {
    console.warn('[auth] Failed to parse Google OAuth deep link', error);
    return null;
  }
};

const parseFacebookOAuthDeepLink = (url: string): FacebookOAuthDeepLinkPayload | null => {
  if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
    return null;
  }

  try {
    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const path = (parsed.path || '').replace(/^\/+/, '').toLowerCase();
    const isFacebookOAuthPath =
      (host === 'oauth' && path === 'facebook/callback') || path === 'oauth/facebook/callback';

    if (!isFacebookOAuthPath) {
      return null;
    }

    const queryParams = parsed.queryParams ?? {};
    const authorizationCode = readQueryParam(queryParams.code)?.trim() || null;
    const error = readQueryParam(queryParams.error)?.trim() || null;
    const state = readQueryParam(queryParams.state)?.trim() || null;
    return { authorizationCode, error, state };
  } catch (error) {
    console.warn('[auth] Failed to parse Facebook OAuth deep link', error);
    return null;
  }
};

const parseXOAuthDeepLink = (url: string): XOAuthDeepLinkPayload | null => {
  if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
    return null;
  }

  try {
    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const path = (parsed.path || '').replace(/^\/+/, '').toLowerCase();
    const isXOAuthPath = (host === 'oauth' && path === 'x/callback') || path === 'oauth/x/callback';

    if (!isXOAuthPath) {
      return null;
    }

    const queryParams = parsed.queryParams ?? {};
    const authorizationCode = readQueryParam(queryParams.code)?.trim() || null;
    const state = readQueryParam(queryParams.state)?.trim() || null;
    const error = readQueryParam(queryParams.error)?.trim() || null;
    const oauthToken = readQueryParam(queryParams.oauth_token)?.trim() || null;
    const oauthVerifier = readQueryParam(queryParams.oauth_verifier)?.trim() || null;
    const denied = readQueryParam(queryParams.denied)?.trim() || null;
    return { authorizationCode, state, error, oauthToken, oauthVerifier, denied };
  } catch (error) {
    console.warn('[auth] Failed to parse X OAuth deep link', error);
    return null;
  }
};

const createNativeGoogleOAuthState = () => {
  const nonce =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${nonce}${GOOGLE_NATIVE_STATE_MARKER}`;
};

const createNativeFacebookOAuthState = () => {
  const nonce =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${nonce}${FACEBOOK_NATIVE_STATE_MARKER}`;
};

const buildNativeGoogleOAuthAuthorizeUrl = (state: string) => {
  const params = new URLSearchParams({
    client_id: GOOGLE_WEB_CLIENT_ID,
    redirect_uri: GOOGLE_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
};

const buildNativeFacebookOAuthAuthorizeUrl = (state: string) => {
  const params = new URLSearchParams({
    client_id: FACEBOOK_APP_ID,
    redirect_uri: FACEBOOK_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: 'email,public_profile',
    state,
  });
  return `https://www.facebook.com/v22.0/dialog/oauth?${params.toString()}`;
};

const buildQuickLaunchUrl = (agentId: string, mode: ChatModeParam) => {
  const params = new URLSearchParams();
  if (agentId) {
    params.set('agentId', agentId);
  }
  const host = mode === 'voice' || mode === 'speak' ? 'voice' : 'chat';
  return `${PRIMARY_DEEP_LINK_SCHEME}://${host}?${params.toString()}`;
};

function parseDeepLink(url: string): DeepLinkTarget {
  try {
    // Handle aglit-ai:// scheme
    if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
      return null;
    }

    // Use expo-linking's parse which works across RN environments
    const parsed = Linking.parse(url);
    const queryParams = parsed.queryParams ?? {};
    const pathParts = (parsed.path || '').split('/').filter(Boolean);
    const modeParam = readQueryParam(queryParams.mode);
    const mode = isValidChatModeParam(modeParam) ? modeParam : null;

    if (parsed.hostname === 'voice') {
      const agentIdFromPath = pathParts[0];
      const agentIdFromQuery = readQueryParam(queryParams.agentId);
      return {
        type: 'start',
        agentId: agentIdFromPath || agentIdFromQuery || null,
        mode: mode ?? DEFAULT_VOICE_CHAT_MODE,
      };
    }

    if (parsed.hostname === 'chat' || parsed.hostname === 'text') {
      const agentIdFromPath = pathParts[0];
      const agentIdFromQuery = readQueryParam(queryParams.agentId);
      return {
        type: 'start',
        agentId: agentIdFromPath || agentIdFromQuery || null,
        mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
      };
    }

    // In aglit-ai://session/agentId/sessionId, Linking.parse() treats:
    // - "session" as the hostname
    // - "agentId/sessionId" as the path
    // So we check hostname for "session" and expect 2 path parts
    if (parsed.hostname !== 'session' || pathParts.length < 2) {
      console.log('[DeepLink] Invalid format:', { hostname: parsed.hostname, path: parsed.path });
      return null;
    }

    const agentId = pathParts[0];
    const sessionId = pathParts[1];

    console.log('[DeepLink] Parsed:', { agentId, sessionId, mode });
    return { type: 'session', agentId, sessionId, mode };
  } catch (error) {
    console.error('[DeepLink] Failed to parse URL:', error);
    return null;
  }
}

const CHAT_PAGE_SIZE = 10;
const CHAT_FETCH_LIMIT = 20;
const CHAT_FETCH_STEP = 20;
const PRIMARY_BUILD_SHORTCUT_KEYS: BuilderShortcutKey[] = [
  'build-agents',
  'build-tools',
  'build-tasks',
];
const ROOT_AGENT_ID = 'root-agent';
const ROOT_AGENT_NAME = 'Lucas';
const DEFAULT_CHAT_LANDING_AGLIT_ID = '__default__';
const DESKTOP_TITLE_FONT_FAMILY = 'Sora';
const DESKTOP_BODY_FONT_FAMILY = 'Manrope';
const DESKTOP_CHAT_TITLE_FONT_FAMILY = DESKTOP_TITLE_FONT_FAMILY;
const CHAT_LANDING_SUGGESTION_CARD_WIDTH = 232;
const CHAT_LANDING_SUGGESTION_CARD_HEIGHT = 60;
const CHAT_LANDING_SUGGESTION_TALL_CARD_WIDTH = 224;
const CHAT_LANDING_SUGGESTION_TALL_CARD_HEIGHT = 88;
const CHAT_LANDING_SUGGESTION_CARD_GAP = 10;
const CHAT_LANDING_SUGGESTION_LOOP_COPY_COUNT = 3;
const CHAT_LANDING_SUGGESTION_SCROLL_SPEED_PX_PER_SECOND = 30;
const MOBILE_HOME_BACKGROUND_ROTATE_INTERVAL_MS = 12000;
const EXAMPLE_PHRASE_ROTATION_INTERVAL_MS = 9000;
const MAX_AGENT_EXAMPLE_PHRASE_RAIL_ITEMS = 6;
const MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS = 72;
const MAX_RAIL_EXAMPLE_PHRASE_CHARS = 80;
const ROOT_AGENT_TAGLINE = 'Access every session and memory across your workspace.';
const ANDROID_STATUS_BAR_HEIGHT = Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 0) : 0;

const truncatePhrase = (phrase: string, maxChars: number): string => {
  const normalized = phrase.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
};

const buildTryPhraseLabel = (
  prefix: 'Try asking' | 'Try saying',
  phrase: string,
  maxPhraseChars: number
): string => `${prefix} "${truncatePhrase(phrase, maxPhraseChars).replace(/"/g, "'")}"`;

const resolveProviderOverrideFromPhrase = (
  phrase: string
): 'codex' | 'claude' | 'gemini' | null => {
  const normalized = phrase.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.includes('use codex')) {
    return 'codex';
  }
  if (normalized.includes('use claude')) {
    return 'claude';
  }
  if (normalized.includes('use gemini')) {
    return 'gemini';
  }
  return null;
};

const shuffleItems = <T,>(items: readonly T[]): T[] => {
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
};

type AuthPayload = {
  accessToken?: string | null;
  accessTokenExpiresAt?: number | string | null;
  refreshToken?: string | null;
  csrfToken?: string | null;
  user?: { email?: string | null };
  userEmail?: string | null;
};

type AgentSummary = components['schemas']['RemoteAgentSummary'] & {};

type TaskSummary = components['schemas']['Task'];

type MobileHomeWidgetsResponse = {
  success?: boolean;
  widgets?: MobileHomeWidgetItem[];
  generatedAt?: string;
};

type MobileChatLandingFeedTaskItem = {
  id: string;
  title: string;
  description?: string;
  imageUrl?: string;
  isPersonalized?: boolean;
};

type MobileChatLandingFeedResponse = {
  success?: boolean;
  useWorkspaceTaskRailOnly?: boolean;
  personalization?: HomePersonalization | null;
  taskItems?: MobileChatLandingFeedTaskItem[];
};

type HomeTrackedReference = {
  id: string;
  slug: string;
  displayName?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
};

type ChatLandingAglitOption = {
  id: string;
  label: string;
  primaryLabel?: string;
  scopeLabel?: string;
  kind: 'default' | 'reference';
  scopeType?: 'company' | 'organization' | 'team';
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
  primaryAssistantExamplePhrases?: string[];
};

type MobileManagedSource = {
  referenceId?: string;
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

type MobileHomeReferencesResponse = {
  success?: boolean;
  references?: HomeTrackedReference[];
};

type ConversationSummary = components['schemas']['RemoteConversationSummary'] & {
  preview?: string | null;
  agentName: string;
  lastActivity: string;
  toolExecutionCount?: number;
  hasErrors?: boolean;
  recentPreviewFramePath?: string;
  previewFramePath?: string;
  status?: 'active' | 'paused' | 'completed';
  sessionContext?: {
    recentPreviewFramePath?: string;
    recentPreviewFirstMessage?: string;
    recentPreviewLatestMessage?: string;
    recentPreviewLatestKind?: string;
    recentPreviewLatestIsReasoning?: boolean;
    [key: string]: unknown;
  };
};

type BuildShortcut = {
  key: BuilderShortcutKey;
  title: string;
  description: string;
  icon: LucideIcon;
  onPress: () => void;
};

type ActiveChatTarget = {
  agentId: string;
  title: string;
  sessionId?: string;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  initialSessionSnapshot?: SessionConversation | null;
  openLoadingImmediately?: boolean;
};

const ROOT_AGENT_CONTEXT_IDS = {
  agentBuilder: 'agent_builder' as RootAgentContextId,
  taskBuilder: 'task_builder' as RootAgentContextId,
  toolBuilder: 'tool_builder' as RootAgentContextId,
  toolBuilderShell: 'tool_builder_shell' as RootAgentContextId,
  toolBuilderBrowser: 'tool_builder_browser' as RootAgentContextId,
  toolBuilderApp: 'tool_builder_app' as RootAgentContextId,
  toolBuilderMcp: 'tool_builder_mcp' as RootAgentContextId,
  browserProfile: 'browser_profile_builder' as RootAgentContextId,
  terminalProfile: 'container_profile_builder' as RootAgentContextId,
  chatBuilder: 'chat_builder' as RootAgentContextId,
  agentEvaluator: 'agent_evaluator' as RootAgentContextId,
  mcpIntegrator: 'mcp_tool_integrator' as RootAgentContextId,
} as const;

// Build WEB_BACK_HOSTS dynamically based on environment
const WEB_BACK_HOSTS = (() => {
  const domain = RAW_DOMAIN;
  if (domain.includes('localhost')) {
    return new Set([domain, 'localhost']);
  }
  return new Set([domain, `www.${domain}`, `app.${domain}`]);
})();

const shouldInterceptWebBackNavigation = (url: string): boolean => {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname?.toLowerCase();
    if (!hostname || !WEB_BACK_HOSTS.has(hostname)) {
      return false;
    }
    const pathname = parsed.pathname || '/';
    return pathname === '/' || pathname === '';
  } catch (error) {
    console.warn('[chatWebView] Failed to parse navigation URL', error);
    return false;
  }
};

const normalizeAgentIdForMatch = (agentId?: string | null): string | null => {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  if (!trimmed) {
    return null;
  }
  const atIndex = trimmed.indexOf('@');
  return atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed;
};

type FetchRetryOptions = {
  attempts?: number;
  retryDelayMs?: number;
  retryOnStatuses?: number[];
  skipStatuses?: number[];
  onRetry?: (attempt: number, response?: Response | null, error?: unknown) => Promise<void> | void;
  onAccountDeleted?: () => Promise<void> | void;
};

const DEFAULT_FETCH_RETRY_ATTEMPTS = 3;
const DEFAULT_FETCH_RETRY_DELAY_MS = 600;
const DEFAULT_FETCH_RETRY_STATUSES = [401];
const CHAT_OPEN_FALLBACK_DELAY_MS = 320;

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type FetchInit = Parameters<typeof fetch>[1];
type FetchInitFactory = (() => FetchInit) | FetchInit;

const fetchWithRetry = async (
  input: Parameters<typeof fetch>[0],
  init?: FetchInitFactory,
  options: FetchRetryOptions = {}
) => {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_FETCH_RETRY_ATTEMPTS);
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_FETCH_RETRY_DELAY_MS;
  const hasExplicitRetryStatuses =
    Array.isArray(options.retryOnStatuses) && options.retryOnStatuses.length > 0;
  const retryOnStatuses = new Set(
    hasExplicitRetryStatuses ? options.retryOnStatuses : DEFAULT_FETCH_RETRY_STATUSES
  );
  retryOnStatuses.add(401);
  const skipStatuses = new Set(options.skipStatuses ?? []);

  const initFactory: (() => FetchInit | undefined) | null =
    typeof init === 'function' ? (init as () => FetchInit | undefined) : init ? () => init : null;

  let lastError: unknown = null;
  let response: Response | null = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const rawInit = initFactory ? initFactory() : undefined;
      let headers = rawInit?.headers;
      if (headers && !(headers instanceof Headers) && !Array.isArray(headers)) {
        headers = { ...(headers as Record<string, any>) };
      }
      const requestInit = rawInit ? { ...rawInit, headers } : undefined;

      response = await fetch(input as any, requestInit);

      // Check if account was explicitly deleted (specific error code, not any 403).
      // A 403 can also mean Anywhere Access is disabled, CSRF failure, tunnel auth, etc.
      if (response.status === 403 && typeof options.onAccountDeleted === 'function') {
        try {
          const cloned = response.clone();
          const body = await cloned.json().catch(() => null);
          if (body?.error === 'account_deleted' || body?.code === 'account_deleted') {
            console.warn('[fetchWithRetry] Account deleted, triggering logout...');
            await options.onAccountDeleted();
            return response;
          }
        } catch {
          // Not JSON or parse failure - not an account deletion
        }
      }

      const shouldRetryStatus =
        response.status >= 400 &&
        response.status <= 599 &&
        !skipStatuses.has(response.status) &&
        retryOnStatuses.has(response.status);

      if (!shouldRetryStatus || attempt === attempts - 1) {
        return response;
      }

      if (typeof options.onRetry === 'function') {
        await options.onRetry(attempt + 1, response, null);
      }

      console.warn(
        `[fetchWithRetry] Attempt ${attempt + 1} for ${typeof input === 'string' ? input : 'request'} failed with status ${response.status}, retrying...`
      );
    } catch (error) {
      lastError = error;
      const isLastAttempt = attempt === attempts - 1;
      if (isLastAttempt) {
        throw error;
      }
      if (typeof options.onRetry === 'function') {
        await options.onRetry(attempt + 1, response, error);
      }
      console.warn(
        `[fetchWithRetry] Attempt ${attempt + 1} for ${
          typeof input === 'string' ? input : 'request'
        } threw:`,
        error
      );
    }

    await delay(retryDelayMs);
  }

  if (response) {
    return response;
  }

  throw (lastError as Error) ?? new Error('fetchWithRetry failed without a response.');
};

const clampExpiryToFallbackWindow = (expiresAt: number | null) => {
  if (!expiresAt || Number.isNaN(expiresAt)) {
    return null;
  }
  const maxAllowed = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
  return Math.min(expiresAt, maxAllowed);
};

const formatRelativeTime = (isoString: string) => {
  const target = new Date(isoString).getTime();
  if (Number.isNaN(target)) {
    return '';
  }

  const diffMs = target - Date.now();
  const diffMinutes = Math.round(diffMs / 60_000);

  if (Math.abs(diffMinutes) < 60) {
    return `${Math.abs(diffMinutes)} minute${Math.abs(diffMinutes) === 1 ? '' : 's'} ${
      diffMinutes >= 0 ? 'from now' : 'ago'
    }`;
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) {
    return `${Math.abs(diffHours)} hour${Math.abs(diffHours) === 1 ? '' : 's'} ${
      diffHours >= 0 ? 'from now' : 'ago'
    }`;
  }

  const diffDays = Math.round(diffHours / 24);
  return `${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'} ${
    diffDays >= 0 ? 'from now' : 'ago'
  }`;
};

const VoiceBarsIcon = ({
  size = 16,
  color = '#f8fafc',
  strokeWidth = 2,
}: {
  size?: number;
  color?: string;
  strokeWidth?: number;
}) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <Line
      x1="4"
      y1="14"
      x2="4"
      y2="10"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    />
    <Line
      x1="8"
      y1="16"
      x2="8"
      y2="8"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    />
    <Line
      x1="12"
      y1="18"
      x2="12"
      y2="6"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    />
    <Line
      x1="16"
      y1="16"
      x2="16"
      y2="8"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    />
    <Line
      x1="20"
      y1="14"
      x2="20"
      y2="10"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    />
  </Svg>
);

const SocialBrandIconMobile = ({
  linkKey,
  size = 14,
  color = '#dbeafe',
}: {
  linkKey: SocialLinkKey;
  size?: number;
  color?: string;
}) => {
  switch (linkKey) {
    case 'discord':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M18.9 5.8a15.8 15.8 0 0 0-3.9-1.2l-.2.4-.4 1c-1.6-.2-3.2-.2-4.8 0l-.4-1-.2-.4A15.8 15.8 0 0 0 5.1 5.8C2.8 9.3 2.2 12.8 2.5 16.3a16 16 0 0 0 4.8 2.4l1-1.6c-.6-.2-1.2-.6-1.8-.9l.4-.3.3-.2c3.2 1.5 6.6 1.5 9.8 0l.3.3.4.2c-.6.4-1.2.7-1.8 1l1 1.5a16 16 0 0 0 4.8-2.4c.4-4-.7-7.5-3-10.5ZM9.6 14.3c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Zm4.8 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Z"
            fill={color}
          />
        </Svg>
      );
    case 'reddit':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M19.2 10.2a2.2 2.2 0 0 0-1.5.6 6.8 6.8 0 0 0-4.9-1.8l1-3.1 2.6.6a1.7 1.7 0 1 0 .3-1.2l-3.3-.8a.7.7 0 0 0-.9.5l-1.2 3.8a6.8 6.8 0 0 0-5 1.8 2.2 2.2 0 1 0-.8 4.3v.2c0 2.6 2.9 4.7 6.5 4.7s6.5-2.1 6.5-4.7v-.2a2.2 2.2 0 1 0 .7-4.4Zm-8.3 5.1c-.5 0-.9-.4-.9-.9s.4-.8.9-.8.9.4.9.8-.4.9-.9.9Zm3.3 2c-.6.6-1.4.8-2.2.8-.9 0-1.7-.2-2.2-.8a.6.6 0 0 1 .9-.9c.3.3.8.5 1.3.5s1-.2 1.4-.5a.6.6 0 0 1 .8 0c.2.3.2.7 0 .9Zm-.1-2c-.5 0-.9-.4-.9-.9s.4-.8.9-.8.9.4.9.8-.4.9-.9.9Z"
            fill={color}
          />
        </Svg>
      );
    case 'tiktok':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M14.7 3h2.4a4.6 4.6 0 0 0 3 3v2.5a6.7 6.7 0 0 1-3-.9v6.3a5.8 5.8 0 1 1-5.8-5.8l.7.1v2.4h-.7a3.3 3.3 0 1 0 3.3 3.3V3Z"
            fill={color}
          />
        </Svg>
      );
    case 'instagram':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect x="4" y="4" width="16" height="16" rx="4.5" stroke={color} strokeWidth="1.8" />
          <Circle cx="12" cy="12" r="3.5" stroke={color} strokeWidth="1.8" />
          <Circle cx="16.8" cy="7.3" r="1" fill={color} />
        </Svg>
      );
    case 'youtube':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M21.3 8.5a2.7 2.7 0 0 0-1.9-1.9C17.8 6.2 12 6.2 12 6.2s-5.8 0-7.4.4a2.7 2.7 0 0 0-1.9 1.9C2.3 10.1 2.3 12 2.3 12s0 1.9.4 3.5a2.7 2.7 0 0 0 1.9 1.9c1.6.4 7.4.4 7.4.4s5.8 0 7.4-.4a2.7 2.7 0 0 0 1.9-1.9c.4-1.6.4-3.5.4-3.5s0-1.9-.4-3.5ZM10.2 14.8V9.2l4.8 2.8-4.8 2.8Z"
            fill={color}
          />
        </Svg>
      );
    default:
      return null;
  }
};

type ChatPathOptions = {
  sessionId?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  deviceId?: string | null;
};

const normalizeChatOptions = (sessionIdOrOptions?: string | ChatPathOptions): ChatPathOptions => {
  if (!sessionIdOrOptions) {
    return {};
  }
  if (typeof sessionIdOrOptions === 'string') {
    return { sessionId: sessionIdOrOptions };
  }
  return sessionIdOrOptions;
};

const appendContextParams = (params: URLSearchParams, options: ChatPathOptions) => {
  const { context, examplePhraseFilter, mode } = options;
  if (typeof context === 'string' && context.trim().length > 0) {
    params.set('context', context.trim());
  }
  if (isValidChatModeParam(mode)) {
    params.set('mode', mode);
  }
  if (!examplePhraseFilter) {
    return;
  }
  const filters = Array.isArray(examplePhraseFilter) ? examplePhraseFilter : [examplePhraseFilter];
  filters
    .map(filter => (typeof filter === 'string' ? filter.trim() : ''))
    .filter(Boolean)
    .forEach(filter => params.append('examplePhraseFilter', filter));
};

const buildRemoteChatPath = (agentId: string, sessionIdOrOptions?: string | ChatPathOptions) => {
  const params = new URLSearchParams();
  const { agentId: baseAgentId } = parseCompositeAgentId(agentId);
  params.set('agentId', baseAgentId);
  const options = normalizeChatOptions(sessionIdOrOptions);
  console.log('[buildRemoteChatPath] options:', {
    agentId: baseAgentId,
    sessionId: options.sessionId,
    context: options.context?.slice(0, 50),
    examplePhraseFilter: options.examplePhraseFilter,
  });
  if (options.sessionId && options.sessionId.trim().length > 0) {
    params.set('sessionId', options.sessionId.trim());
  }
  if (typeof options.deviceId === 'string' && options.deviceId.trim().length > 0) {
    params.set('deviceId', options.deviceId.trim());
  }
  appendContextParams(params, options);
  params.set('client', 'mobile');
  const path = `/remote-access/user?${params.toString()}`;
  console.log('[buildRemoteChatPath] result:', path);
  return path;
};

const buildChatUrl = (agentId: string, options?: string | ChatPathOptions) => {
  return `${CHAT_HOST_URL}${buildRemoteChatPath(agentId, options)}`;
};

const buildChatTargetCacheKey = (
  target: ActiveChatTarget | null,
  deviceId: string | null
): string | null => {
  if (!target) {
    return null;
  }
  return JSON.stringify({
    agentId: target.agentId,
    sessionId: target.sessionId ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    deviceId: typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null,
  });
};

const sanitizeRemoteChatHtml = (
  rawHtml: string,
  agentId: string,
  options?: string | ChatPathOptions
) => {
  const cspMetaPattern =
    /<meta\b[^>]*http-equiv\s*=\s*['"]?\s*content-security-policy\s*['"]?[^>]*>/gi;
  const stripped = rawHtml.replace(cspMetaPattern, '');

  const targetPath = buildRemoteChatPath(agentId, options);
  const targetUrl = `${CHAT_HOST_URL.replace(/\/$/, '')}${targetPath}`;
  const bootstrapScript = `\n<script>(function(){\n  try {\n    history.replaceState(null,'','${targetUrl.replace(/'/g, '\\u0027')}');\n    window.__AGLIT_EMBEDDED_REMOTE_CHAT__ = true;\n    var blockedPrefixes = ['devtools://', 'chrome://', 'intent://'];\n    var originalOpen = window.open;\n    window.open = function(url){\n      if (url && typeof url === 'string') {\n        for (var i = 0; i < blockedPrefixes.length; i += 1) {\n          if (url.startsWith(blockedPrefixes[i])) {\n            console.log('[mobile-remote-chat] blocked window.open for', url);\n            return null;\n          }\n        }\n      }\n      return originalOpen ? originalOpen.apply(this, arguments) : null;\n    };\n    if (typeof window.__AGLIT_OPEN_DEVTOOLS__ === 'function') {\n      window.__AGLIT_OPEN_DEVTOOLS__ = function(){\n        console.log('[mobile-remote-chat] suppressed devtools opener');\n      };\n    }\n  } catch (error) {\n    console.warn('remote chat bootstrap failed', error);\n  }\n})();</script>\n`;
  const viewportPatch = `\n<style>html,body{width:100vw;max-width:100vw;height:100svh;min-height:100svh;} .remote-chat-page{width:100vw;max-width:100vw;min-height:100svh;height:100svh;max-height:100svh;}</style>\n`;

  if (stripped.includes('</head>')) {
    return stripped.replace('</head>', `${bootstrapScript}${viewportPatch}</head>`);
  }
  return `${bootstrapScript}${viewportPatch}${stripped}`;
};

const SLIDE_OVER_ANIMATION_DURATION_MS = 240;
const CHAT_WARM_OPEN_TIMEOUT_MS = 8000;

const toAbsoluteUrl = (value?: string | null): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  try {
    return new URL(value, CHAT_HOST_URL).toString();
  } catch {
    try {
      return new URL(value, `${CHAT_HOST_URL}/`).toString();
    } catch {
      return null;
    }
  }
};

const SESSION_ASSET_URI_PREFIX_REGEX = /^aglit-ai(?:-dev)?:\/\/session\//i;
const REMOTE_USER_API_SESSION_ASSET_PREFIX_REGEX = /^\/remote-access\/user\/api\/session-assets\//i;
const REMOTE_USER_SESSION_ASSET_PREFIX_REGEX = /^\/remote-access\/user\/session-assets\//i;
const ROOT_SESSION_ASSET_PREFIX_REGEX = /^\/session-assets\//i;
const SESSION_ASSET_AGENT_PATH_REGEX = /\/session-assets\/([^/]+)\/([^/]+)\/.+/i;

const firstNonEmptyString = (...candidates: unknown[]): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const readTaskPreviewString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined => {
  const value = record?.[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractTaskPreviewMetadata = (
  task: Record<string, unknown>
): { title?: string; subtitle?: string; imageUrl?: string } => {
  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const preview =
    metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null;

  return {
    title: readTaskPreviewString(preview, 'title'),
    subtitle:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};

const resolveChatLandingSuggestionImageUrl = (value?: string): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return undefined;
  }
  if (
    SESSION_ASSET_URI_PREFIX_REGEX.test(trimmed) ||
    ROOT_SESSION_ASSET_PREFIX_REGEX.test(trimmed) ||
    REMOTE_USER_SESSION_ASSET_PREFIX_REGEX.test(trimmed) ||
    REMOTE_USER_API_SESSION_ASSET_PREFIX_REGEX.test(trimmed)
  ) {
    return toMobileSessionPreviewUrl(trimmed) ?? undefined;
  }
  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('content://')
  ) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    return `file://${trimmed}`;
  }
  return toAbsoluteUrl(trimmed) ?? undefined;
};

const isProtectedSessionAssetUrl = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }

  if (
    SESSION_ASSET_URI_PREFIX_REGEX.test(trimmed) ||
    ROOT_SESSION_ASSET_PREFIX_REGEX.test(trimmed) ||
    REMOTE_USER_SESSION_ASSET_PREFIX_REGEX.test(trimmed) ||
    REMOTE_USER_API_SESSION_ASSET_PREFIX_REGEX.test(trimmed)
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed, CHAT_HOST_URL);
    return (
      REMOTE_USER_API_SESSION_ASSET_PREFIX_REGEX.test(parsed.pathname) ||
      REMOTE_USER_SESSION_ASSET_PREFIX_REGEX.test(parsed.pathname) ||
      ROOT_SESSION_ASSET_PREFIX_REGEX.test(parsed.pathname)
    );
  } catch {
    return false;
  }
};

const mergeHomePersonalizations = (
  primary: HomePersonalization | null,
  fallback: HomePersonalization | null
): HomePersonalization | null => {
  if (!primary && !fallback) {
    return null;
  }
  const resolvedBackgrounds =
    primary?.backgrounds && primary.backgrounds.length > 0
      ? [...primary.backgrounds]
      : fallback?.backgrounds
        ? [...fallback.backgrounds]
        : undefined;
  const resolvedMusic =
    primary?.music && primary.music.length > 0
      ? [...primary.music]
      : fallback?.music
        ? [...fallback.music]
        : undefined;
  const primaryTheme =
    primary?.theme && Object.keys(primary.theme).length > 0 ? primary.theme : undefined;
  const fallbackTheme =
    fallback?.theme && Object.keys(fallback.theme).length > 0 ? fallback.theme : undefined;

  return normalizeHomePersonalizationSources({
    version: primary?.version ?? fallback?.version ?? 1,
    updatedAt:
      [primary?.updatedAt, fallback?.updatedAt]
        .filter((value): value is string => Boolean(value))
        .sort()
        .at(-1) ?? new Date().toISOString(),
    ...(resolvedBackgrounds ? { backgrounds: resolvedBackgrounds } : {}),
    ...(resolvedMusic ? { music: resolvedMusic } : {}),
    ...(primaryTheme || fallbackTheme ? { theme: primaryTheme ?? fallbackTheme } : {}),
  });
};

const parseHomePersonalizationPayload = (value: unknown): HomePersonalization | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const updatedAt =
    typeof candidate.updatedAt === 'string' && candidate.updatedAt.trim().length > 0
      ? candidate.updatedAt
      : null;
  const version =
    typeof candidate.version === 'number'
      ? candidate.version
      : typeof candidate.version === 'string' && candidate.version.trim().length > 0
        ? Number(candidate.version)
        : null;
  if (updatedAt === null && version === null && !Array.isArray(candidate.backgrounds)) {
    return null;
  }
  return normalizeHomePersonalizationSources(candidate as unknown as HomePersonalization);
};

const parseHomePersonalizationText = (text: string): HomePersonalization | null => {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return parseHomePersonalizationPayload(JSON.parse(trimmed));
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return null;
    }
    try {
      return parseHomePersonalizationPayload(JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)));
    } catch {
      return null;
    }
  }
};

const resolveChatLandingWorkspaceLogoUri = (
  option: ChatLandingAglitOption,
  remoteAccessApiUrl: string,
  activeRemoteDeviceId: string | null,
  appendRemoteAccessDeviceId: (url: string, deviceId?: string | null) => string
): string | null => {
  if (option.kind !== 'reference') {
    return null;
  }

  const rawLogo = option.companyLogoUrl?.trim() || '';
  if (/^https?:\/\//i.test(rawLogo)) {
    return rawLogo;
  }

  if (rawLogo) {
    const normalizedLogoPath = rawLogo.startsWith('/') ? rawLogo : `/${rawLogo}`;
    return appendRemoteAccessDeviceId(
      `${remoteAccessApiUrl}${normalizedLogoPath}`,
      activeRemoteDeviceId
    );
  }

  return appendRemoteAccessDeviceId(
    `${remoteAccessApiUrl}/system/package-resources/references/${encodeURIComponent(option.id)}/icon`,
    activeRemoteDeviceId
  );
};

const matchesAgentId = (agentId: string, candidateId: string): boolean => {
  const normalizedAgentId = agentId.trim();
  const normalizedCandidateId = candidateId.trim();
  if (!normalizedAgentId || !normalizedCandidateId) {
    return false;
  }

  if (normalizedAgentId === normalizedCandidateId) {
    return true;
  }

  return parseCompositeAgentId(normalizedCandidateId).agentId === normalizedAgentId;
};

const truncatePreviewDebugText = (value: unknown, maxLength = 96): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return undefined;
  }
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
};

const normalizeSessionAssetPathForMobile = (value: string): string => {
  if (REMOTE_USER_API_SESSION_ASSET_PREFIX_REGEX.test(value)) {
    return value;
  }
  if (REMOTE_USER_SESSION_ASSET_PREFIX_REGEX.test(value)) {
    return value.replace(
      REMOTE_USER_SESSION_ASSET_PREFIX_REGEX,
      '/remote-access/user/api/session-assets/'
    );
  }
  if (ROOT_SESSION_ASSET_PREFIX_REGEX.test(value)) {
    return `/remote-access/user/api${value}`;
  }
  return value;
};

const decodeUriComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const resolveSessionAssetAgentIdFromUrl = (value: string): string | null => {
  try {
    const parsed = new URL(value, CHAT_HOST_URL);
    const match = parsed.pathname.match(SESSION_ASSET_AGENT_PATH_REGEX);
    if (!match || !match[1]) {
      return null;
    }
    const decoded = decodeUriComponentSafe(match[1]).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
};

const toMobileSessionPreviewUrl = (value?: string | null): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  let normalized = trimmed;
  if (SESSION_ASSET_URI_PREFIX_REGEX.test(normalized)) {
    normalized = `/session-assets/${normalized.replace(SESSION_ASSET_URI_PREFIX_REGEX, '')}`;
  }
  normalized = normalizeSessionAssetPathForMobile(normalized);

  try {
    const url = new URL(normalized, CHAT_HOST_URL);
    url.pathname = normalizeSessionAssetPathForMobile(url.pathname);
    return url.toString();
  } catch {
    return toAbsoluteUrl(normalized);
  }
};

const resolveConversationPreviewFramePath = (
  conversation?: ConversationSummary | null
): string | null => {
  if (!conversation) {
    return null;
  }
  const record = conversation as Record<string, unknown>;
  return firstNonEmptyString(
    conversation.sessionContext?.recentPreviewFramePath,
    conversation.recentPreviewFramePath,
    conversation.previewFramePath,
    record.latestPreviewFramePath,
    record.latestFramePath
  );
};

const RECENT_CHAT_PREVIEW_IMAGE_PATH_REGEX = /\.(png|jpe?g|webp|gif|heic|heif)$/i;

const isRenderableRecentPreviewFramePath = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase();
  if (!normalized) {
    return false;
  }
  if (normalized.endsWith('.ansi')) {
    return false;
  }
  if (normalized.includes('/session-assets/') && normalized.includes('/host-file')) {
    try {
      const parsed = new URL(trimmed, CHAT_HOST_URL);
      const hostFilePath = parsed.searchParams.get('path')?.trim();
      if (hostFilePath && RECENT_CHAT_PREVIEW_IMAGE_PATH_REGEX.test(hostFilePath.toLowerCase())) {
        return true;
      }
    } catch {
      const hostFileMatch = trimmed.match(/[?&]path=([^&]+)/i);
      const decodedHostFilePath = hostFileMatch?.[1]
        ? decodeURIComponent(hostFileMatch[1]).trim()
        : '';
      if (
        decodedHostFilePath &&
        RECENT_CHAT_PREVIEW_IMAGE_PATH_REGEX.test(decodedHostFilePath.toLowerCase())
      ) {
        return true;
      }
    }
  }
  // Live-stream preview frames are stored under live-stream directories but are still normal
  // image files; only reject non-image artifacts like terminal ANSI captures.
  return RECENT_CHAT_PREVIEW_IMAGE_PATH_REGEX.test(normalized);
};

type RecentConversationPreviewParts = {
  firstMessage: string | null;
  latestMessage: string | null;
  latestIsReasoning: boolean;
  fallbackText: string | null;
};

const resolveConversationPreviewParts = (
  conversation?: ConversationSummary | null
): RecentConversationPreviewParts => {
  if (!conversation) {
    return {
      firstMessage: null,
      latestMessage: null,
      latestIsReasoning: false,
      fallbackText: null,
    };
  }

  const sessionContextRecord =
    conversation.sessionContext && typeof conversation.sessionContext === 'object'
      ? (conversation.sessionContext as Record<string, unknown>)
      : undefined;
  let firstMessage = firstNonEmptyString(conversation.sessionContext?.recentPreviewFirstMessage);
  let latestMessage = firstNonEmptyString(
    conversation.sessionContext?.recentPreviewLatestMessage,
    typeof sessionContextRecord?.lastDialogContent === 'string'
      ? sessionContextRecord.lastDialogContent
      : null
  );
  const fallbackText = firstNonEmptyString(conversation.preview);
  if ((!firstMessage || !latestMessage) && fallbackText && fallbackText.includes('->')) {
    const separatorIndex = fallbackText.indexOf('->');
    if (separatorIndex > 0 && separatorIndex < fallbackText.length - 2) {
      const parsedFirst = fallbackText.slice(0, separatorIndex).trim();
      const parsedLatest = fallbackText.slice(separatorIndex + 2).trim();
      if (!firstMessage && parsedFirst.length > 0) {
        firstMessage = parsedFirst;
      }
      if (!latestMessage && parsedLatest.length > 0) {
        latestMessage = parsedLatest;
      }
    }
  }

  return {
    firstMessage,
    latestMessage,
    latestIsReasoning: conversation.sessionContext?.recentPreviewLatestIsReasoning === true,
    fallbackText,
  };
};

const parseNonNegativeCount = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.floor(value));
};

const resolveConversationToolExecutionCount = (
  conversation?: ConversationSummary | null
): number => {
  if (!conversation) {
    return 0;
  }
  const fromSummary = parseNonNegativeCount(conversation.toolExecutionCount);
  if (fromSummary !== null) {
    return fromSummary;
  }
  const contextRecord =
    conversation.sessionContext && typeof conversation.sessionContext === 'object'
      ? (conversation.sessionContext as Record<string, unknown>)
      : undefined;
  const fromContext = parseNonNegativeCount(contextRecord?.totalToolCalls);
  if (fromContext !== null) {
    return fromContext;
  }
  return 0;
};

const formatToolExecutionCount = (count: number): string => {
  return `${count} tool${count === 1 ? '' : 's'}`;
};

type LogoBadgeVariant = 'hero' | 'topbar';

const LogoBadge = ({ variant = 'hero' }: { variant?: LogoBadgeVariant }) => (
  <View
    style={[styles.logoBadge, variant === 'hero' ? styles.logoBadgeHero : styles.logoBadgeTopBar]}
  >
    <Image
      source={require('./assets/icon-trimmed.png')}
      style={[
        styles.logoBadgeLogo,
        variant === 'hero' ? styles.logoBadgeLogoHero : styles.logoBadgeLogoTopBar,
      ]}
      resizeMode="contain"
    />
    <Text
      style={[
        styles.logoBadgeText,
        variant === 'hero' ? styles.logoBadgeTextHero : styles.logoBadgeTextTopBar,
      ]}
    >
      Aglit AI
    </Text>
  </View>
);

function AppContent(): React.JSX.Element {
  const { t } = useTypedTranslation();
  const renderCount = useRef(0);
  const accessTokenRef = useRef<string | null>(null);
  const [accessTokenVersion, setAccessTokenVersion] = useState(0);
  renderCount.current += 1;
  console.log(`[app] render #${renderCount.current}`);
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const oauthProviderRef = useRef<'google' | 'apple' | 'facebook' | 'x'>('google');
  const csrfTokenRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const refreshAccessTokenRef = useRef<(() => Promise<void> | void) | undefined>(undefined);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const pendingChatTargetRef = useRef<ActiveChatTarget | null>(null);
  const selectedChatLandingAgentIdRef = useRef<string | null>(null);
  const selectedChatLandingAglitIdRef = useRef<string | null>(null);
  const chatLandingFeedRequestIdRef = useRef(0);
  const pendingChatInteractionRef = useRef<ReturnType<
    typeof InteractionManager.runAfterInteractions
  > | null>(null);
  const pendingChatTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeepLinkRef = useRef<DeepLinkTarget>(null);
  const finalizeWithAuthorizationCodeRef = useRef<
    | ((authorizationCode: string, options?: { includeWebRedirectUri?: boolean }) => Promise<void>)
    | null
  >(null);
  const finalizeWithFacebookAuthorizationCodeRef = useRef<
    ((authorizationCode: string) => Promise<void>) | null
  >(null);
  const finalizeWithXOAuth1Ref = useRef<
    | ((params: {
        oauthToken: string;
        oauthVerifier: string;
        oauthTokenSecret: string;
      }) => Promise<void>)
    | null
  >(null);
  const finalizeWithXAuthorizationCodeRef = useRef<
    ((params: { authorizationCode: string; codeVerifier: string }) => Promise<void>) | null
  >(null);
  const pendingGoogleBrowserOAuthStateRef = useRef<PendingGoogleBrowserOAuthState | null>(null);
  const pendingFacebookBrowserOAuthStateRef = useRef<PendingFacebookBrowserOAuthState | null>(null);
  const pendingXOAuthRequestRef = useRef<PendingXOAuthRequest | null>(null);

  const [hasSession, setHasSession] = useState(false);
  const [isRestoringSession, setIsRestoringSession] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAppleAuthAvailable, setIsAppleAuthAvailable] = useState(false);

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [availableHomeReferences, setAvailableHomeReferences] = useState<HomeTrackedReference[]>(
    []
  );
  const [selectedHomeScopeValue, setSelectedHomeScopeValue] = useState(
    HOME_RESOURCE_SCOPE_ALL_VALUE
  );
  const hasLoadedHomeScopePreferenceRef = useRef(false);
  const hasLoadedChatLandingWorkspacePreferenceRef = useRef(false);

  const [chats, setChats] = useState<ConversationSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [totalChatCount, setTotalChatCount] = useState(0);
  const [chatFetchLimit, setChatFetchLimit] = useState(CHAT_FETCH_LIMIT);
  const [isLoadingMoreChats, setIsLoadingMoreChats] = useState(false);
  const chatFetchInFlightRef = useRef(false);
  const [chatPage, setChatPage] = useState(0);
  const [chatPreviewImageBySessionId, setChatPreviewImageBySessionId] = useState<
    Record<string, string>
  >({});
  const [mainScrollEnabled, setMainScrollEnabled] = useState(true);
  const ignoreSuggestionPressUntilRef = useRef(0);
  const chatPreviewImageCacheRef = useRef<Record<string, string>>({});
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [homeWidgets, setHomeWidgets] = useState<MobileHomeWidgetItem[]>([]);
  const [homeWidgetsLoading, setHomeWidgetsLoading] = useState(false);
  const homeWidgetsRefreshInFlightRef = useRef(false);
  const previewDebug = useCallback((message: string, details?: Record<string, unknown>) => {
    if (!__DEV__) {
      return;
    }
    if (details) {
      console.log(`[preview] ${message}`, details);
      return;
    }
    console.log(`[preview] ${message}`);
  }, []);
  const { isBiometricUnlocked, isBiometricChecking, biometricError, requestBiometricUnlock } =
    useMobileBiometricGate({
      hasSession,
      t,
    });

  // Anywhere Access setup dialog state (native 2FA)
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  const setShowAnywhereAccessDialog = useAnywhereAccessStore(
    state => state.setShowAnywhereAccessDialog
  );
  const openedAnywhereAccessDialogRef = useRef(false);
  const remoteSessionTokenRef = useRef<string | null>(null);
  const remoteSessionIdRef = useRef<string | null>(null);
  const remoteSessionByDeviceRef = useRef<Record<string, RemoteSessionRecord>>({});
  const [remoteSessionByDevice, setRemoteSessionByDevice] = useState<
    Record<string, RemoteSessionRecord>
  >({});
  const remoteDevicesRef = useRef<RemoteDesktopDevice[]>([]);
  const [deletingRemoteDeviceIds, setDeletingRemoteDeviceIds] = useState<Record<string, boolean>>(
    {}
  );
  const [activeRemoteDeviceId, setActiveRemoteDeviceId] = useState<string | null>(null);
  const activeRemoteDeviceIdRef = useRef<string | null>(null);
  const pinnedRemoteDeviceIdRef = useRef<string | null>(null);
  const twoFactorTargetDeviceIdRef = useRef<string | null>(null);
  const [showDevicePicker, setShowDevicePicker] = useState(false);
  const [devicePickerMode, setDevicePickerMode] = useState<'add' | 'switch'>('add');
  // Track when corrupt keys were detected - forces fresh 2FA even if server says "authenticated"
  const forceNewChallengeRef = useRef(false);
  // Guard against multiple simultaneous auth repair attempts
  const authRepairInProgressRef = useRef(false);
  // Track if we ever had a valid remote session (to distinguish connection lost vs first-time setup)
  const hadValidSessionRef = useRef(false);
  // Track reconnection attempts (resets when user manually reconnects or succeeds)
  const reconnectAttemptRef = useRef(0);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressAutoTwoFactorDialogRef = useRef(false);
  // Native 2FA form state
  const twoFactorChallenge = useAnywhereAccessStore(state => state.twoFactorChallenge);
  const setTwoFactorChallenge = useAnywhereAccessStore(state => state.setTwoFactorChallenge);
  const twoFactorCode = useAnywhereAccessStore(state => state.twoFactorCode);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const pinInputRefs = useRef<Array<TextInput | null>>([null, null, null, null, null, null]);
  const twoFactorDeviceLabel = useAnywhereAccessStore(state => state.twoFactorDeviceLabel);
  const setTwoFactorDeviceLabel = useAnywhereAccessStore(state => state.setTwoFactorDeviceLabel);
  const twoFactorError = useAnywhereAccessStore(state => state.twoFactorError);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);
  const isTwoFactorLoading = useAnywhereAccessStore(state => state.isTwoFactorLoading);
  const setIsTwoFactorLoading = useAnywhereAccessStore(state => state.setIsTwoFactorLoading);
  const isTwoFactorVerifying = useAnywhereAccessStore(state => state.isTwoFactorVerifying);
  const setIsTwoFactorVerifying = useAnywhereAccessStore(state => state.setIsTwoFactorVerifying);
  const clientInstanceIdRef = useRef<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ConversationSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showSearchResults, setShowSearchResults] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Active sessions state for real-time status indicators
  const [activeSessions, setActiveSessions] = useState<Map<string, ActiveSessionSnapshot>>(
    new Map()
  );
  const sseAbortControllerRef = useRef<AbortController | null>(null);
  const sseRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showNavDrawer, setShowNavDrawer] = useState(false);
  const [selectedMainSection, setSelectedMainSection] = useState<'chat' | 'dashboard'>('chat');
  const [activeChat, setActiveChat] = useState<ActiveChatTarget | null>(null);
  const [warmingChatTarget, setWarmingChatTarget] = useState<ActiveChatTarget | null>(null);
  const [mountedChatTarget, setMountedChatTarget] = useState<ActiveChatTarget | null>(null);
  const [chatReady, setChatReady] = useState(false);
  const [appLifecycleState, setAppLifecycleState] = useState(AppState.currentState);
  const [loadedChatTargetKey, setLoadedChatTargetKey] = useState<string | null>(null);
  const [chatLandingDraft, setChatLandingDraft] = useState('');
  const [chatLandingSubmitting, setChatLandingSubmitting] = useState(false);
  const [infoModal, setInfoModal] = useState<{ title: string; url: string } | null>(null);
  const [showAccountDrawer, setShowAccountDrawer] = useState(false);
  const [showStopAllConfirm, setShowStopAllConfirm] = useState(false);
  const [isStoppingAll, setIsStoppingAll] = useState(false);
  const [showApprovalDialog, setShowApprovalDialog] = useState(false);
  const [approvalPage, setApprovalPage] = useState(0);
  const [agentsPage, setAgentsPage] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isClearingSessionData, setIsClearingSessionData] = useState(false);
  const [isEmergencyKillInFlight, setIsEmergencyKillInFlight] = useState(false);
  const [selectedChatLandingAglitId, setSelectedChatLandingAglitId] = useState(
    DEFAULT_CHAT_LANDING_AGLIT_ID
  );
  const [showChatLandingAglitPicker, setShowChatLandingAglitPicker] = useState(false);
  const [chatLandingPickerTab, setChatLandingPickerTab] = useState<'workspaces' | 'computers'>(
    'workspaces'
  );
  const [chatLandingAglitRefreshing, setChatLandingAglitRefreshing] = useState(false);
  const hasUserSelectedChatLandingAglitRef = useRef(false);
  const refreshingRef = useRef(false);
  const mainScrollViewRef = useRef<ScrollViewType | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const pushRegistrationStateRef = useRef<{
    inFlight: boolean;
    completedKey: string | null;
  }>({
    inFlight: false,
    completedKey: null,
  });
  const [webViewReloadKey, setWebViewReloadKey] = useState(0);
  const [remoteSessionCookieResetKey, setRemoteSessionCookieResetKey] = useState(0);
  const chatWebViewRef = useRef<any>(null);
  const webViewAuthVersionRef = useRef(0);
  const webViewUserEmailRef = useRef<string | null>(null);
  const webViewRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warmChatOpenTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatTransitionStartedAtRef = useRef<number | null>(null);
  // Signing and encryption keys for request authentication (native crypto)
  // Device-based keys - one keypair per device
  const signingKeysRef = useRef<{
    privateKeyBase64: string;
    publicKeyBase64: string;
    algorithm?: 'Ed25519' | 'RSA-SHA256';
  } | null>(null);
  const encryptionKeysRef = useRef<{
    privateKeyBase64: string;
    publicKeyBase64: string;
    serverPublicKeyBase64: string;
  } | null>(null);
  // Cached derived AES key for encryption (computed from ECDH)
  const derivedAesKeyRef = useRef<Uint8Array | null>(null);

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const chatViewportWidth = Math.max(windowWidth, 1);
  const chatViewportHeight = Math.max(windowHeight - ANDROID_STATUS_BAR_HEIGHT, 1);
  const handledSessionNotificationsRef = useRef<Set<string>>(new Set());
  const lastChatViewportRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const mobileAnalyticsPlatform = Platform.OS === 'android' ? 'android' : 'ios';
  const logAppEvent = useCallback(
    (eventName: string, params: MobileAnalyticsParams = {}) => {
      void trackMobileEvent(eventName, {
        app_version: APP_VERSION,
        has_session: hasSession,
        ...params,
      });
    },
    [hasSession]
  );

  useEffect(() => {
    void initMobileAnalytics({
      app_version: APP_VERSION,
      analytics_platform: mobileAnalyticsPlatform,
    });
    void trackMobileEvent('mobile_app_opened', {
      app_version: APP_VERSION,
      analytics_platform: mobileAnalyticsPlatform,
    });
  }, [mobileAnalyticsPlatform]);

  // Force a WebView reflow on device rotation (iOS can get "stuck" in portrait layout).
  useEffect(() => {
    if (Platform.OS !== 'ios') {
      return;
    }
    if (!activeChat) {
      lastChatViewportRef.current = { width: 0, height: 0 };
      return;
    }

    const prev = lastChatViewportRef.current;
    if (prev.width === windowWidth && prev.height === windowHeight) {
      return;
    }
    lastChatViewportRef.current = { width: windowWidth, height: windowHeight };

    const js = `
      try {
        if (window.__aglitMobileBridgeApply) window.__aglitMobileBridgeApply();
        if (window.dispatchEvent) window.dispatchEvent(new Event('resize'));
      } catch (e) {}
      true;
    `;
    try {
      chatWebViewRef.current &&
        chatWebViewRef.current.injectJavaScript &&
        chatWebViewRef.current.injectJavaScript(js);
    } catch {}
  }, [activeChat?.agentId, activeChat?.sessionId, windowWidth, windowHeight]);

  const renderChatLoadingScreen = useCallback(
    () => (
      <View style={styles.chatLoader} pointerEvents="none">
        <View style={styles.loaderBackground} />
        <View style={styles.loaderContent}>
          <View style={styles.loaderLogoBox}>
            <Image source={require('./assets/icon.png')} style={styles.loaderLogo} />
          </View>
          <ActivityIndicator size="small" color="#38bdf8" />
        </View>
      </View>
    ),
    []
  );

  const renderBiometricGate = useCallback(() => {
    return (
      <MobileBiometricGate
        hasSession={hasSession}
        isBiometricUnlocked={isBiometricUnlocked}
        styles={styles}
        t={t}
        biometricError={biometricError}
        onUnlock={requestBiometricUnlock}
        isBiometricChecking={isBiometricChecking}
      />
    );
  }, [
    biometricError,
    hasSession,
    isBiometricChecking,
    isBiometricUnlocked,
    requestBiometricUnlock,
    t,
  ]);

  // Register for push notifications when user has a session
  useEffect(() => {
    console.log('[PushNotifications] useEffect triggered', {
      hasSession,
      userEmail: userEmail?.substring(0, 5) + '...',
      accessTokenVersion,
      hasAccessToken: !!accessTokenRef.current,
    });

    if (!hasSession || !userEmail) {
      console.log('[PushNotifications] Skipping - no session or email');
      pushRegistrationStateRef.current.completedKey = null;
      return;
    }

    const registrationKey = `${userEmail}::${Platform.OS}`;
    if (pushRegistrationStateRef.current.inFlight) {
      console.log('[PushNotifications] Skipping - registration already in flight');
      return;
    }
    if (pushRegistrationStateRef.current.completedKey === registrationKey) {
      console.log('[PushNotifications] Skipping - already registered for current session');
      return;
    }

    const setupPushNotifications = async () => {
      pushRegistrationStateRef.current.inFlight = true;
      try {
        // Check if we already have a stored push token
        const storedToken = await SecureStore.getItemAsync(PUSH_TOKEN_STORAGE_KEY);
        let storedRegistration: PushRegistration | null = null;
        if (storedToken) {
          try {
            const parsed = JSON.parse(storedToken) as Partial<PushRegistration>;
            if (
              typeof parsed?.token === 'string' &&
              (parsed.platform === 'ios' || parsed.platform === 'android')
            ) {
              storedRegistration = {
                token: parsed.token,
                platform: parsed.platform,
                service: parsed.service === 'fcm' && parsed.platform === 'android' ? 'fcm' : 'apns',
              };
            } else {
              storedRegistration = {
                token: storedToken,
                platform: 'ios',
                service: 'apns',
              };
            }
          } catch {
            storedRegistration = {
              token: storedToken,
              platform: 'ios',
              service: 'apns',
            };
          }
        }
        const accessToken = accessTokenRef.current;

        if (!accessToken) {
          console.log('[PushNotifications] No access token, skipping registration');
          return;
        }

        // Get push notification permission and token
        const registration = await registerForPushNotificationsAsync();
        if (!registration) {
          console.log('[PushNotifications] Could not get push token');
          setNotificationsEnabled(false);
          return;
        }

        let encryptionPublicKey: string | null = encryptionKeysRef.current?.publicKeyBase64 ?? null;
        if (!encryptionPublicKey) {
          const storedEncryptionKeys = await SecureStore.getItemAsync(ENCRYPTION_KEYS_STORAGE_KEY);
          if (storedEncryptionKeys) {
            try {
              const parsed = JSON.parse(storedEncryptionKeys) as {
                publicKeyBase64?: string;
              };
              if (typeof parsed.publicKeyBase64 === 'string') {
                encryptionPublicKey = parsed.publicKeyBase64;
              }
            } catch (error) {
              console.warn('[PushNotifications] Failed to parse stored encryption keys:', error);
            }
          }
        }

        // Always register with backend - it handles deduplication
        // This ensures we don't miss registration due to stale stored tokens
        console.log('[PushNotifications] Registering token with backend:', {
          tokenPreview: registration.token.substring(0, 20) + '...',
          platform: registration.platform,
          hasStoredToken: !!storedRegistration,
          storedTokenPreview: storedRegistration?.token?.substring(0, 20),
        });

        const success = await registerDeviceWithBackend(
          registration,
          accessToken,
          userEmail,
          encryptionPublicKey
        );
        if (success) {
          await SecureStore.setItemAsync(PUSH_TOKEN_STORAGE_KEY, JSON.stringify(registration));
          setNotificationsEnabled(true);
          pushRegistrationStateRef.current.completedKey = registrationKey;
          console.log('[PushNotifications] Successfully registered device');
        } else {
          console.warn('[PushNotifications] Backend registration failed');
          // Still enable local notifications even if backend registration fails
          setNotificationsEnabled(true);
        }
      } catch (error) {
        console.error('[PushNotifications] Setup failed:', error);
        setNotificationsEnabled(false);
      } finally {
        pushRegistrationStateRef.current.inFlight = false;
      }
    };

    void setupPushNotifications();
  }, [hasSession, userEmail, accessTokenVersion]);

  const shortcutAgents = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string }> = [];
    list.push({ id: ROOT_AGENT_ID, name: ROOT_AGENT_NAME });
    seen.add(ROOT_AGENT_ID);
    agents.forEach(agent => {
      if (seen.has(agent.id)) {
        return;
      }
      list.push({ id: agent.id, name: agent.name || agent.id });
      seen.add(agent.id);
    });
    return list;
  }, [agents]);
  const openShortcutUrl = useCallback(
    (url: string) => {
      const shortcutType = url.includes('://voice')
        ? 'voice'
        : url.includes('://chat')
          ? 'text'
          : 'unknown';
      logAppEvent('shortcut_url_opened', { shortcut_type: shortcutType });
      void Linking.openURL(url).catch(error => {
        console.warn('[Shortcuts] Failed to open URL:', url, error);
        logAppEvent('shortcut_url_failed', {
          shortcut_type: shortcutType,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      });
    },
    [logAppEvent]
  );

  const renderAccountDrawer = () => {
    const isTabletDevice = isTablet();
    const drawerWidth = Math.min(
      windowWidth * (isTabletDevice ? 0.6 : 0.8),
      isTabletDevice ? 400 : 320
    );
    return (
      <MobileAccountDrawer
        visible={showAccountDrawer}
        onClose={closeAccountDrawer}
        drawerWidth={drawerWidth}
        styles={styles}
        t={t}
        userEmail={userEmail}
        onSocialLinkPress={handleSocialLinkPress}
        SocialBrandIconComponent={SocialBrandIconMobile}
        providerSettingsLoading={providerSettingsLoading}
        providerSettingsError={providerSettingsError}
        selectedProvider={selectedProvider}
        providerIcons={PROVIDER_ICONS}
        providerOptions={PROVIDER_OPTIONS}
        providerDisplayLabel={providerDisplayLabel}
        showProviderDropdown={showProviderDropdown}
        setShowProviderDropdown={setShowProviderDropdown}
        onProviderSelect={handleProviderSelect}
        modelName={modelName}
        chatModels={chatModels}
        showModelDropdown={showModelDropdown}
        setShowModelDropdown={setShowModelDropdown}
        onModelSelect={handleModelSelect}
        showVisionProviderSettings={SHOW_VISION_PROVIDER_SETTINGS}
        visionProvider={visionProvider}
        aglitRouteTargets={aglitRouteTargets}
        showVisionProviderDropdown={showVisionProviderDropdown}
        setShowVisionProviderDropdown={setShowVisionProviderDropdown}
        onVisionProviderSelect={handleVisionProviderSelect}
        visionModelName={visionModelName}
        visionModels={visionModels}
        showVisionModelDropdown={showVisionModelDropdown}
        setShowVisionModelDropdown={setShowVisionModelDropdown}
        onVisionModelSelect={handleVisionModelSelect}
        onAglitRouteTargetToggle={handleAglitRouteTargetToggle}
        computerMetricsLoading={computerMetricsLoading}
        hasComputerMetrics={Boolean(computerMetrics)}
        computerMetricCards={computerMetricCards}
        isEmergencyKillInFlight={isEmergencyKillInFlight}
        onEmergencyKill={confirmEmergencyKillSwitch}
        showProviderShortcuts={SHOW_PROVIDER_SHORTCUTS}
        shortcutAgents={shortcutAgents}
        buildQuickLaunchUrl={buildQuickLaunchUrl}
        defaultVoiceChatMode={DEFAULT_VOICE_CHAT_MODE}
        defaultTextChatMode={DEFAULT_TEXT_CHAT_MODE}
        VoiceIconComponent={VoiceBarsIcon}
        onOpenShortcut={openShortcutUrl}
        showLanguageDropdown={showLanguageDropdown}
        setShowLanguageDropdown={setShowLanguageDropdown}
        languagePreference={languagePreference}
        onLanguageChange={handleLanguageChange}
        isClearingSessionData={isClearingSessionData}
        onClearSessionData={confirmClearSessionData}
        isDeletingAccount={isDeletingAccount}
        onDeleteAccount={confirmDeleteAccount}
        onSignOut={handleAccountSignOut}
      />
    );
  };

  // Grid pulse animation
  const gridPulseAnim = useRef(new Animated.Value(0)).current;
  const assistantPulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    // Animate the grid with subtle pulsing (4s duration like desktop)
    const gridLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(gridPulseAnim, {
          toValue: 1,
          duration: 2000,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(gridPulseAnim, {
          toValue: 0,
          duration: 2000,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    );

    gridLoop.start();

    return () => {
      gridLoop.stop();
    };
  }, [gridPulseAnim]);

  useEffect(() => {
    const assistantLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(assistantPulse, {
          toValue: 1,
          duration: 1400,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(assistantPulse, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );

    assistantLoop.start();
    return () => {
      assistantLoop.stop();
    };
  }, [assistantPulse]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    const initializeNotifications = async () => {
      try {
        const { status: existingStatus, canAskAgain } = await Notifications.getPermissionsAsync();
        let finalStatus = existingStatus;
        if (existingStatus !== 'granted' && canAskAgain) {
          const { status: requestedStatus } = await Notifications.requestPermissionsAsync();
          finalStatus = requestedStatus;
        }
        setNotificationsEnabled(finalStatus === 'granted');
      } catch (error) {
        console.warn('[notifications] Failed to initialize notification permissions', error);
        setNotificationsEnabled(false);
      }
    };

    void initializeNotifications();
  }, []);

  useEffect(() => {
    return () => {
      if (webViewRetryTimeoutRef.current) {
        clearTimeout(webViewRetryTimeoutRef.current);
        webViewRetryTimeoutRef.current = null;
      }
    };
  }, []);

  const scheduleWebViewReload = useCallback((delayMs = 2000) => {
    if (webViewRetryTimeoutRef.current) {
      clearTimeout(webViewRetryTimeoutRef.current);
    }
    webViewRetryTimeoutRef.current = setTimeout(() => {
      webViewRetryTimeoutRef.current = null;
      setWebViewReloadKey(prev => prev + 1);
    }, delayMs);
  }, []);

  const handleTransientWebViewError = useCallback(
    (statusCode?: number) => {
      if (typeof statusCode !== 'number') {
        scheduleWebViewReload();
        return;
      }
      const transientStatuses = new Set([
        0, 408, 425, 429, 500, 502, 503, 504, 522, 523, 524, 525, 530,
      ]);
      if (transientStatuses.has(statusCode)) {
        scheduleWebViewReload();
      }
    },
    [scheduleWebViewReload]
  );

  const resetRemoteAccessCredentials = useCallback((reason?: string) => {
    const hasCredentials =
      !!remoteSessionTokenRef.current ||
      !!remoteSessionIdRef.current ||
      !!signingKeysRef.current ||
      !!encryptionKeysRef.current ||
      !!derivedAesKeyRef.current;

    if (!hasCredentials) {
      return false;
    }
    console.warn('[remote-access] Clearing device credentials to re-run 2FA', {
      reason,
    });
    signingKeysRef.current = null;
    encryptionKeysRef.current = null;
    derivedAesKeyRef.current = null;
    remoteSessionTokenRef.current = null;
    remoteSessionIdRef.current = null;
    const activeDeviceId = activeRemoteDeviceIdRef.current;
    if (activeDeviceId && remoteSessionByDeviceRef.current[activeDeviceId]) {
      const nextMap = { ...remoteSessionByDeviceRef.current };
      delete nextMap[activeDeviceId];
      remoteSessionByDeviceRef.current = nextMap;
      setRemoteSessionByDevice(nextMap);
      if (Object.keys(nextMap).length > 0) {
        void SecureStore.setItemAsync(
          REMOTE_SESSION_MAP_STORAGE_KEY,
          JSON.stringify(nextMap)
        ).catch(() => {});
      } else {
        void SecureStore.deleteItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY).catch(() => {});
      }
    }
    forceNewChallengeRef.current = true;
    setRemoteSessionCookieResetKey(prev => prev + 1);
    setWebViewReloadKey(prev => prev + 1);
    void SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY).catch(() => {});
    void SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY).catch(() => {});
    void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
    void SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY).catch(() => {});
    return true;
  }, []);

  const persistRemoteSessionMap = useCallback((nextMap: Record<string, RemoteSessionRecord>) => {
    remoteSessionByDeviceRef.current = nextMap;
    setRemoteSessionByDevice(nextMap);
    void SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(nextMap)).catch(
      err => console.warn('[remote-access] Failed to persist session map:', err)
    );
  }, []);

  const applyRemoteSessionForDevice = useCallback(
    (deviceId: string | null, options?: { reloadWebView?: boolean }) => {
      activeRemoteDeviceIdRef.current = deviceId;
      setActiveRemoteDeviceId(deviceId);
      if (deviceId && deviceId.trim().length > 0) {
        void SecureStore.setItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY, deviceId).catch(err =>
          console.warn('[remote-access] Failed to persist active device id:', err)
        );
      } else {
        void SecureStore.deleteItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY).catch(() => {});
      }

      const session = deviceId ? remoteSessionByDeviceRef.current[deviceId] : null;
      if (session?.sessionToken && session.sessionId) {
        remoteSessionTokenRef.current = session.sessionToken;
        remoteSessionIdRef.current = session.sessionId;
        void SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, session.sessionToken).catch(
          () => {}
        );
        void SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, session.sessionId).catch(
          () => {}
        );
      } else {
        remoteSessionTokenRef.current = null;
        remoteSessionIdRef.current = null;
        void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
        void SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY).catch(() => {});
      }

      const serverPublicKey = session?.serverPublicKey;
      if (serverPublicKey && encryptionKeysRef.current?.privateKeyBase64) {
        if (encryptionKeysRef.current.serverPublicKeyBase64 !== serverPublicKey) {
          encryptionKeysRef.current = {
            ...encryptionKeysRef.current,
            serverPublicKeyBase64: serverPublicKey,
          };
          derivedAesKeyRef.current = deriveAESKey(
            encryptionKeysRef.current.privateKeyBase64,
            serverPublicKey
          );
          void SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(encryptionKeysRef.current)
          ).catch(() => {});
        }
      }

      if (options?.reloadWebView !== false) {
        setWebViewReloadKey(prev => prev + 1);
      }
    },
    []
  );

  const syncRemoteSessionMapForActiveDevice = useCallback(
    (sessionIdOverride?: string | null, sessionTokenOverride?: string | null) => {
      const deviceId = activeRemoteDeviceIdRef.current;
      if (!deviceId) {
        return false;
      }
      const sessionId = sessionIdOverride ?? remoteSessionIdRef.current;
      const sessionToken = sessionTokenOverride ?? remoteSessionTokenRef.current;
      if (!sessionId || !sessionToken) {
        return false;
      }
      const existing = remoteSessionByDeviceRef.current[deviceId];
      if (existing?.sessionId === sessionId && existing?.sessionToken === sessionToken) {
        return true;
      }
      const serverPublicKey =
        encryptionKeysRef.current?.serverPublicKeyBase64 ?? existing?.serverPublicKey;
      const nextMap = {
        ...remoteSessionByDeviceRef.current,
        [deviceId]: {
          sessionId,
          sessionToken,
          serverPublicKey,
        },
      };
      persistRemoteSessionMap(nextMap);
      return true;
    },
    [persistRemoteSessionMap]
  );
  const {
    buildAuthHeaders,
    appendRemoteAccessDeviceId,
    getSigningHeaders,
    encryptRequestBody,
    decryptResponseData,
    ensurePreviewAesKey,
    buildPreviewAssetHeaders,
    buildProtectedAssetImageHeaders,
    buildSignedRequest,
  } = useMobileRemoteAuthTransport({
    accessTokenRef,
    oauthProviderRef,
    csrfTokenRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    activeRemoteDeviceIdRef,
    resetRemoteAccessCredentials,
    generateNonce,
    signRequestWithKey,
    encryptPayload,
    deriveAESKey,
    decryptPayload,
    isEncryptedEnvelope,
  });
  const { remoteDevices, setRemoteDevices, remoteDevicesLoading, loadRemoteDevices } =
    useMobileRemoteDevices({
      hasSession,
      apiBaseUrl: API_BASE_URL,
      buildAuthHeaders,
      activeRemoteDeviceIdRef,
      pinnedRemoteDeviceIdRef,
      remoteSessionByDeviceRef,
      remoteSessionTokenRef,
      remoteSessionIdRef,
      encryptionKeysRef,
      persistRemoteSessionMap,
      applyRemoteSessionForDevice,
    });
  useEffect(() => {
    remoteDevicesRef.current = remoteDevices;
  }, [remoteDevices]);
  const {
    selectedProvider,
    modelName,
    showProviderDropdown,
    setShowProviderDropdown,
    showModelDropdown,
    setShowModelDropdown,
    visionProvider,
    aglitRouteTargets,
    visionModelName,
    showVisionProviderDropdown,
    setShowVisionProviderDropdown,
    showVisionModelDropdown,
    setShowVisionModelDropdown,
    providerSettingsLoading,
    providerSettingsError,
    languagePreference,
    showLanguageDropdown,
    setShowLanguageDropdown,
    chatModels,
    visionModels,
    handleLanguageChange,
    handleProviderSelect,
    handleModelSelect,
    handleVisionProviderSelect,
    handleVisionModelSelect,
    handleAglitRouteTargetToggle,
  } = useMobileProviderSettings({
    apiBaseUrl: API_BASE_URL,
    hasSession,
    showAccountDrawer,
    buildAuthHeaders,
    t,
    loadRemoteDevices,
  });
  const chatLandingPreviewImageHeaders = useMemo(
    () => buildProtectedAssetImageHeaders(),
    [
      activeRemoteDeviceId,
      accessTokenVersion,
      buildProtectedAssetImageHeaders,
      remoteSessionCookieResetKey,
    ]
  );
  const resolveChatLandingProtectedAssetCacheKey = useCallback(
    (value?: string | null): string | null => {
      const normalized = resolveChatLandingSuggestionImageUrl(value ?? undefined);
      if (!normalized || !isProtectedSessionAssetUrl(normalized)) {
        return null;
      }

      try {
        const parsed = new URL(normalized, CHAT_HOST_URL);
        parsed.pathname = normalizeSessionAssetPathForMobile(parsed.pathname);

        const nextSearchParams = new URLSearchParams();
        const agentId =
          parsed.searchParams.get('agentId') ||
          resolveSessionAssetAgentIdFromUrl(parsed.toString());
        if (agentId) {
          nextSearchParams.set('agentId', agentId);
        }
        const previewSource = parsed.searchParams.get('previewSource');
        if (previewSource) {
          nextSearchParams.set('previewSource', previewSource);
        }

        const query = nextSearchParams.toString();
        return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}`;
      } catch {
        return normalized;
      }
    },
    []
  );
  const resolveChatLandingRenderableAssetUrl = useCallback(
    (value?: string | null): string | undefined => {
      const normalized = resolveChatLandingSuggestionImageUrl(value ?? undefined);
      if (!normalized) {
        return undefined;
      }
      if (!isProtectedSessionAssetUrl(normalized)) {
        return normalized;
      }

      const urlWithDeviceId = appendRemoteAccessDeviceId(normalized);
      try {
        const parsed = new URL(urlWithDeviceId);
        if (!parsed.searchParams.has('agentId')) {
          const agentId = resolveSessionAssetAgentIdFromUrl(urlWithDeviceId);
          if (agentId) {
            parsed.searchParams.set('agentId', agentId);
          }
        }
        if (!parsed.searchParams.has('previewSource')) {
          parsed.searchParams.set('previewSource', 'mobile_chat_landing');
        }
        return parsed.toString();
      } catch {
        return urlWithDeviceId;
      }
    },
    [appendRemoteAccessDeviceId]
  );

  const fetchChatPreviewDataUrl = useCallback(
    async (previewUrl: string): Promise<string | null> => {
      if (!previewUrl) {
        return null;
      }

      const previewUrlWithDevice = (() => {
        try {
          const parsed = new URL(previewUrl, CHAT_HOST_URL);
          if (parsed.searchParams.has('deviceId')) {
            return parsed.toString();
          }
        } catch {
          // Fall through to the existing helper for non-URL inputs.
        }
        return appendRemoteAccessDeviceId(previewUrl);
      })();
      const previewUrlWithRouting = (() => {
        try {
          const parsed = new URL(previewUrlWithDevice);
          if (!parsed.searchParams.has('agentId')) {
            const agentId = resolveSessionAssetAgentIdFromUrl(previewUrlWithDevice);
            if (agentId) {
              parsed.searchParams.set('agentId', agentId);
            }
          }
          if (!parsed.searchParams.has('previewSource')) {
            parsed.searchParams.set('previewSource', 'mobile_recent_chats');
          }
          return parsed.toString();
        } catch {
          return previewUrlWithDevice;
        }
      })();
      const requestHeaders = buildPreviewAssetHeaders();

      previewDebug('requesting preview asset', {
        url: previewUrlWithRouting,
        hasAuthHeader: Boolean(requestHeaders.Authorization),
        hasRemoteSession: Boolean(requestHeaders['X-Aglit-Remote-Session']),
      });

      let response: Response;
      try {
        response = await fetch(previewUrlWithRouting, {
          method: 'GET',
          headers: requestHeaders,
        });
      } catch (error) {
        console.warn('[preview] Failed to fetch preview image:', error, previewUrlWithRouting);
        return null;
      }

      if (!response.ok) {
        console.warn('[preview] Preview image request failed', {
          status: response.status,
          url: previewUrlWithRouting,
        });
        return null;
      }

      const responseClone = response.clone();
      const responseEncrypted = response.headers.get('x-aglit-encrypted') === '1';
      const contentTypeHeader = response.headers.get('content-type') ?? '';
      const normalizedContentType = contentTypeHeader.split(';')[0]?.trim() || 'image/png';
      previewDebug('preview asset response', {
        url: previewUrlWithRouting,
        status: response.status,
        encrypted: responseEncrypted,
        contentType: contentTypeHeader || null,
      });

      if (responseEncrypted || contentTypeHeader.includes('application/json')) {
        const payload = await response.json().catch(() => null);
        const decryptedPayload = isEncryptedEnvelope(payload)
          ? (() => {
              const aesKey = ensurePreviewAesKey();
              if (!aesKey) {
                console.warn('[preview] Missing AES key for encrypted preview payload', {
                  url: previewUrlWithRouting,
                });
                return null;
              }
              try {
                return decryptPayload(aesKey, payload);
              } catch (error) {
                console.warn('[preview] Failed to decrypt preview image payload:', error);
                return null;
              }
            })()
          : payload;

        const binaryPayload =
          decryptedPayload && typeof decryptedPayload === 'object'
            ? (decryptedPayload as Record<string, unknown>)
            : null;
        if (
          !binaryPayload ||
          binaryPayload._binary !== true ||
          typeof binaryPayload.data !== 'string'
        ) {
          try {
            const arrayBuffer = await responseClone.arrayBuffer();
            if (arrayBuffer.byteLength > 0) {
              return `data:${normalizedContentType};base64,${arrayBufferToBase64(arrayBuffer)}`;
            }
          } catch (fallbackError) {
            console.warn('[preview] Binary fallback failed for preview payload:', fallbackError, {
              url: previewUrlWithRouting,
              responseEncrypted,
              contentTypeHeader,
            });
          }
          console.warn('[preview] Preview payload missing binary frame data', {
            url: previewUrlWithRouting,
            responseEncrypted,
            contentTypeHeader,
            hasPayload: !!payload,
            decryptedType: decryptedPayload === null ? 'null' : typeof decryptedPayload,
          });
          return null;
        }

        const payloadContentType =
          typeof binaryPayload.contentType === 'string' &&
          binaryPayload.contentType.trim().length > 0
            ? binaryPayload.contentType.trim()
            : normalizedContentType;
        const dataUrl = `data:${payloadContentType};base64,${binaryPayload.data}`;
        previewDebug('decoded preview payload', {
          url: previewUrlWithRouting,
          payloadContentType,
          dataLength: binaryPayload.data.length,
          dataUrlLength: dataUrl.length,
          fromEncryptedEnvelope: isEncryptedEnvelope(payload),
        });
        return dataUrl;
      }

      try {
        const arrayBuffer = await response.arrayBuffer();
        if (arrayBuffer.byteLength === 0) {
          return null;
        }
        const base64 = arrayBufferToBase64(arrayBuffer);
        const dataUrl = `data:${normalizedContentType};base64,${base64}`;
        previewDebug('decoded raw preview bytes', {
          url: previewUrlWithRouting,
          contentType: normalizedContentType,
          byteLength: arrayBuffer.byteLength,
          dataUrlLength: dataUrl.length,
        });
        return dataUrl;
      } catch (error) {
        console.warn('[preview] Failed to read preview image bytes:', error);
        return null;
      }
    },
    [appendRemoteAccessDeviceId, buildPreviewAssetHeaders, ensurePreviewAesKey, previewDebug]
  );

  const refreshAccessTokenSafely = useCallback(async () => {
    const refreshFn = refreshAccessTokenRef.current;
    if (!refreshFn) {
      return;
    }
    if (!refreshInFlightRef.current) {
      refreshInFlightRef.current = Promise.resolve(refreshFn()).finally(() => {
        refreshInFlightRef.current = null;
      });
    }
    await refreshInFlightRef.current;
  }, []);

  const fetchComputerMetricsSnapshot =
    useCallback(async (): Promise<ComputerMetricsSnapshot | null> => {
      const resolvedAgent = resolveAgentTarget(ROOT_AGENT_ID, activeRemoteDeviceIdRef.current);
      const toolUrl = appendRemoteAccessDeviceId(
        `${REMOTE_ACCESS_API_URL}/agents/${encodeURIComponent(
          resolvedAgent.baseAgentId
        )}/tools/execute`,
        resolvedAgent.deviceId
      );
      const requestPayload = {
        params: {
          name: 'p1_system',
          arguments: {
            action: 'computer_metrics',
            x_aglit_ai_tool_reason: 'UI: Fetch mobile provider sidebar computer metrics snapshot',
          },
        },
      };

      const toSnapshot = (
        result: ComputerMetricsToolResult | ComputerMetricsSnapshot | null | undefined
      ): ComputerMetricsSnapshot | null => {
        if (!result || typeof result !== 'object') {
          return null;
        }
        if (
          typeof (result as ComputerMetricsSnapshot).capturedAt === 'string' &&
          typeof (result as ComputerMetricsSnapshot).system === 'object' &&
          typeof (result as ComputerMetricsSnapshot).aglit === 'object'
        ) {
          const snapshot = result as ComputerMetricsSnapshot;
          return {
            capturedAt: snapshot.capturedAt,
            system: snapshot.system,
            aglit: snapshot.aglit,
          };
        }
        return null;
      };

      const parseToolResponse = (payload: unknown): ComputerMetricsSnapshot | null => {
        const record =
          payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
        const resultRecord =
          record?.result && typeof record.result === 'object'
            ? (record.result as Record<string, unknown>)
            : null;
        const metaRecord =
          resultRecord?._meta && typeof resultRecord._meta === 'object'
            ? (resultRecord._meta as Record<string, unknown>)
            : null;
        const metaResult = metaRecord?.result as ComputerMetricsToolResult | undefined;
        const directMeta = metaRecord as ComputerMetricsToolResult | null;
        const directResult = resultRecord as ComputerMetricsToolResult | null;

        const contentArray = Array.isArray(resultRecord?.content)
          ? (resultRecord?.content as Array<Record<string, unknown>>)
          : [];
        const firstText = contentArray.find(
          item => item && item.type === 'text' && typeof item.text === 'string'
        ) as { text?: string } | undefined;
        const fromText = (() => {
          if (!firstText?.text) {
            return null;
          }
          try {
            return JSON.parse(firstText.text) as ComputerMetricsToolResult;
          } catch {
            return null;
          }
        })();

        const candidates = [metaResult, directMeta, directResult, fromText];
        for (const candidate of candidates) {
          const snapshot = toSnapshot(
            candidate as ComputerMetricsToolResult | ComputerMetricsSnapshot
          );
          if (snapshot) {
            return snapshot;
          }
        }
        return null;
      };

      const executeOnce = async (): Promise<Response> => {
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        return fetch(toolUrl, {
          method: 'POST',
          headers: signedRequest.headers,
          credentials: 'include',
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }
      let parsedToolSnapshot: ComputerMetricsSnapshot | null = null;
      if (response.ok) {
        const raw = await response.json();
        const payload = decryptResponseData<unknown>(raw);
        parsedToolSnapshot = parseToolResponse(payload);
      } else {
        console.warn('[computer-metrics] tool execution failed, trying fallback endpoint', {
          status: response.status,
        });
      }
      if (parsedToolSnapshot) {
        return parsedToolSnapshot;
      }

      // Fallback path for environments where tool metadata is stripped in transit
      // or when the remote 2FA route is unavailable.
      const fallbackResponse = await fetchWithRetry(
        `${API_BASE_URL}/users/me/computer-metrics`,
        () => {
          return {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders(),
            },
            credentials: 'include',
          };
        },
        {
          attempts: 2,
          retryDelayMs: 400,
          onRetry: async (_, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );
      if (!fallbackResponse.ok) {
        return null;
      }
      const fallbackPayload = (await fallbackResponse.json()) as {
        success?: boolean;
        capturedAt?: string;
        system?: ComputerMetricsSnapshot['system'];
        aglit?: ComputerMetricsSnapshot['aglit'];
      };
      if (fallbackPayload?.success !== true) {
        return null;
      }
      return toSnapshot(fallbackPayload as ComputerMetricsSnapshot);
    }, [
      appendRemoteAccessDeviceId,
      buildSignedRequest,
      decryptResponseData,
      refreshAccessTokenSafely,
    ]);
  useMobileDeepLinkNotifications({
    agents,
    rootAgentId: ROOT_AGENT_ID,
    rootAgentName: ROOT_AGENT_NAME,
    setShowNavDrawer,
    setShowAccountDrawer,
    logAppEvent,
    setActiveChat,
    defaultTextChatMode: DEFAULT_TEXT_CHAT_MODE,
    parseGoogleOAuthDeepLink,
    parseFacebookOAuthDeepLink,
    parseXOAuthDeepLink,
    googleNativeStateMarker: GOOGLE_NATIVE_STATE_MARKER,
    googleNativeOauthStateTtlMs: GOOGLE_NATIVE_OAUTH_STATE_TTL_MS,
    facebookNativeStateMarker: FACEBOOK_NATIVE_STATE_MARKER,
    facebookNativeOauthStateTtlMs: FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    xOauthRequestTtlMs: X_OAUTH_REQUEST_TTL_MS,
    pendingXOAuthRequestRef,
    xOAuthRequestStorageKey: X_OAUTH_REQUEST_STORAGE_KEY,
    setAuthError,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    setIsSigningIn,
    parseDeepLink,
    hasSession,
    pendingDeepLinkRef,
    encryptionKeysRef,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    deriveAESKey,
    decryptPayload,
    isEncryptedEnvelope,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    buildSignedRequest,
    remoteSessionTokenRef,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    signingKeysRef,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    inferSigningAlgorithm,
    setShowAnywhereAccessDialog,
    openedAnywhereAccessDialogRef,
  });
  const { computerMetrics, computerMetricsLoading } = useMobileComputerMetrics({
    hasSession,
    showAccountDrawer,
    activeRemoteDeviceId,
    fetchComputerMetricsSnapshot,
  });

  const renderedChatTarget = activeChat ?? warmingChatTarget ?? mountedChatTarget;
  const activeChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(activeChat, activeRemoteDeviceId),
    [activeChat, activeRemoteDeviceId]
  );
  const renderedChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(renderedChatTarget, activeRemoteDeviceId),
    [renderedChatTarget, activeRemoteDeviceId]
  );

  const chatSource = useMemo(() => {
    console.log(
      '[chatSource] computing, renderedChat:',
      renderedChatTarget?.agentId,
      renderedChatTarget?.sessionId
    );
    if (!renderedChatTarget || !hasSession) {
      return null;
    }

    // Keep WebView auth headers stable across re-renders so the warmed page
    // is reused instead of triggering a fresh navigation with new signatures.
    const token = accessTokenRef.current;
    const remoteSessionToken = remoteSessionTokenRef.current;
    const uri = buildChatUrl(renderedChatTarget.agentId, {
      sessionId: renderedChatTarget.sessionId,
      context: renderedChatTarget.context,
      examplePhraseFilter: renderedChatTarget.examplePhraseFilter,
      mode: renderedChatTarget.mode ?? undefined,
      deviceId: activeRemoteDeviceId,
    });
    let source: { uri: string; headers?: Record<string, string> } = { uri };
    if (token && token.length > 0) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      const headers: Record<string, string> = {
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
      if (remoteSessionToken && remoteSessionToken.length > 0) {
        headers['X-Aglit-Remote-Session'] = remoteSessionToken;
      }
      source = { uri, headers };
    }
    console.log('[chatSource] Fallback to URL loading:', source.uri);
    return source;
  }, [
    renderedChatTarget?.agentId,
    renderedChatTarget?.context,
    renderedChatTarget?.examplePhraseFilter,
    renderedChatTarget?.mode,
    renderedChatTarget?.sessionId,
    hasSession,
    accessTokenVersion,
    activeRemoteDeviceId,
  ]);

  // Get the current access token for cookie injection
  const currentAccessToken = accessTokenRef.current;

  // Get signing keys for restoration in WebView
  const signingKeysToRestore = signingKeysRef.current;

  // Get remote session ID and token for WebView (separate from signing keys)
  const remoteSessionIdToRestore = remoteSessionIdRef.current;
  const remoteSessionTokenToRestore = remoteSessionTokenRef.current;
  const clientInstanceIdToRestore = clientInstanceIdRef.current;

  // Get encryption key material for WebView
  // The WebView needs this to encrypt/decrypt API payloads
  const encryptionKeysToRestore = encryptionKeysRef.current;
  const derivedAesKeyBase64 = derivedAesKeyRef.current
    ? arrayBufferToBase64(derivedAesKeyRef.current)
    : null;

  const webViewBridgeScript = useMemo(() => {
    // Inject the access token as a cookie so <img> tags can authenticate
    // The security middleware checks for 'aglit_access_token' cookie
    const tokenToInject = currentAccessToken || '';
    const userEmailToInject = userEmail || '';

    // Remote access API path prefix - required for proper URL prefixing in WebView
    // These globals are checked by detectContext() in chat-api.ts and getRemoteChatApiBase() in config/api.ts
    const remoteApiBasePath = '/remote-access/user/api';
    const analyticsPlatform = Platform.OS === 'android' ? 'android' : 'ios';
    const analyticsMeasurementIds = {
      web: WEB_GA_MEASUREMENT_ID,
      ios: IOS_GA_MEASUREMENT_ID,
      android: ANDROID_GA_MEASUREMENT_ID,
    };
    const analyticsMeasurementId =
      analyticsPlatform === 'android'
        ? analyticsMeasurementIds.android
        : analyticsMeasurementIds.ios;
    const embeddedSnapshotAgentId = renderedChatTarget
      ? parseCompositeAgentId(renderedChatTarget.agentId).agentId
      : null;
    const embeddedSnapshotSessionId = renderedChatTarget?.sessionId ?? null;
    const embeddedSnapshotChatMode =
      renderedChatTarget?.mode === 'voice' || renderedChatTarget?.mode === 'speak'
        ? 'voice'
        : 'text';
    const embeddedInitialSessionSnapshot = renderedChatTarget?.initialSessionSnapshot ?? null;
    const mobileAppState = AppState.currentState;

    return `
(function () {
  const apply = () => {
    // Forward console logs + errors to React Native for easier debugging
    try {
      if (!window.__AGLIT_CONSOLE_PATCHED__) {
        window.__AGLIT_CONSOLE_PATCHED__ = true;
        const safeStringify = value => {
          try {
            if (typeof value === 'string') {
              return value;
            }
            return JSON.stringify(value);
          } catch (error) {
            return String(value);
          }
        };
        const postConsole = (level, args) => {
          try {
            if (level !== 'warn' && level !== 'error') {
              return;
            }
            const message = Array.from(args || [])
              .map(arg => safeStringify(arg))
              .join(' ');
            if (
              message.includes('/remote-desktop/webrtc/sessions/') &&
              message.includes('/events?role=viewer')
            ) {
              return;
            }
            if (message.includes('[VisualLiveStreamWindow] WebRTC event polling failed:')) {
              return;
            }
            const truncatedMessage =
              message.length > 1500 ? message.slice(0, 1500) + '…' : message;
            if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
              window.ReactNativeWebView.postMessage(
                JSON.stringify({ type: 'console', level: level, message: truncatedMessage })
              );
            }
          } catch (error) {
            // swallow
          }
        };
        ['log', 'info', 'warn', 'error', 'debug'].forEach(level => {
          const original = console[level];
          console[level] = function () {
            postConsole(level, arguments);
            if (original) {
              try {
                return original.apply(console, arguments);
              } catch (error) {
                // ignore console failures
              }
            }
          };
        });
        window.addEventListener('error', event => {
          postConsole('error', [
            event && event.message ? event.message : 'window.error',
            event && event.filename ? event.filename : '',
            event && typeof event.lineno === 'number' ? event.lineno : '',
          ]);
        });
        window.addEventListener('unhandledrejection', event => {
          const reason = event && event.reason ? event.reason : 'unhandledrejection';
          postConsole('error', ['unhandledrejection', reason]);
        });
      }
    } catch (error) {
      // swallow
    }

    // Seed the embedded remote chat with the first known session state so the
    // page can render immediately instead of waiting on its initial getChat call.
    try {
      var embeddedSnapshotAgentId = ${JSON.stringify(embeddedSnapshotAgentId)};
      var embeddedSnapshotSessionId = ${JSON.stringify(embeddedSnapshotSessionId)};
      var embeddedSnapshotChatMode = ${JSON.stringify(embeddedSnapshotChatMode)};
      var embeddedInitialSessionSnapshot = ${JSON.stringify(embeddedInitialSessionSnapshot)};
      if (
        embeddedSnapshotAgentId &&
        embeddedSnapshotSessionId &&
        embeddedInitialSessionSnapshot &&
        window.localStorage
      ) {
        var remoteChatCacheKey =
          'aglit:remote-chat-cache:v1:user:' +
          embeddedSnapshotAgentId +
          ':' +
          embeddedSnapshotSessionId;
        var remoteChatCachedState = {
          version: 1,
          scope: 'user',
          savedAt: Date.now(),
          agentId: embeddedSnapshotAgentId,
          sessionId: embeddedSnapshotSessionId,
          chatMode: embeddedSnapshotChatMode,
          agent: null,
          config: null,
          initialSessionSnapshot: embeddedInitialSessionSnapshot,
        };
        window.__AGLIT_EMBEDDED_INITIAL_SESSION_SNAPSHOT__ = embeddedInitialSessionSnapshot;
        window.localStorage.setItem(remoteChatCacheKey, JSON.stringify(remoteChatCachedState));
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-initial-session-snapshot-error', error);
    }

    // Mobile signing bridge: allow WebView to request signatures from native keys.
    try {
        if (!window.__AGLIT_MOBILE_SIGN_REQUEST__) {
          const pending = {};
          let counter = 0;
          window.__AGLIT_MOBILE_SIGN_REQUEST__ = function (payload) {
            return new Promise((resolve, reject) => {
              const id = String(++counter);
            pending[id] = { resolve, reject };
            try {
              const bridge = window.ReactNativeWebView;
              if (!bridge || typeof bridge.postMessage !== 'function') {
                reject(new Error('ReactNativeWebView bridge missing'));
                return;
              }
                bridge.postMessage(
                  JSON.stringify({
                    type: 'signRequest',
                    id,
                    bodyJson: payload && payload.bodyJson ? payload.bodyJson : '{}',
                    nonce: payload && payload.nonce ? payload.nonce : '',
                    dataToSign: payload && payload.dataToSign ? payload.dataToSign : null,
                  })
                );
              } catch (error) {
                reject(error);
              }
            });
          };
          try {
            if (typeof globalThis !== 'undefined') {
              globalThis.__AGLIT_MOBILE_SIGN_REQUEST__ = window.__AGLIT_MOBILE_SIGN_REQUEST__;
            }
          } catch {
            // ignore
          }
          window.__AGLIT_HANDLE_SIGN_RESPONSE__ = function (response) {
            try {
              const entry = pending[response && response.id ? response.id : ''];
              if (!entry) {
              return;
            }
            delete pending[response.id];
            if (response.error) {
              entry.reject(response.error);
            } else {
              entry.resolve(response.signature);
            }
          } catch (error) {
            // swallow
          }
        };
        console.log('[aglit-mobile] Installed signing bridge');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-signing-error', error);
    }

    // Configure remote access API globals (required for proper URL prefixing)
    // Without these, the WebView would use unprefixed paths like /chats/... instead of /remote-access/user/api/chats/...
    try {
      window.__CHAT_MODE__ = 'user'; // Set context mode for proper API routing (user-remote vs desktop)
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${JSON.stringify(remoteApiBasePath)};
      window.__AGLIT_MOBILE_CLIENT__ = true; // Flag for mobile-specific UI adaptations
      window.__AGLIT_MOBILE_APP_STATE__ = ${JSON.stringify(mobileAppState)};
      window.__AGLIT_MOBILE_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_ANALYTICS_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_ANALYTICS_MEASUREMENT_IDS__ = ${JSON.stringify(analyticsMeasurementIds)};
      window.__AGLIT_ANALYTICS_MEASUREMENT_ID__ = ${JSON.stringify(analyticsMeasurementId)};
      window.__AGLIT_ANALYTICS_FORWARD_ONLY__ = true;
      console.log('[aglit-mobile] Set remote access API base path and chat mode');
    } catch (error) {
      console.warn('aglit-mobile-bridge-globals-error', error);
    }

    // Inject OAuth access token + email for remote user auth headers
    try {
      var accessToken = ${JSON.stringify(tokenToInject)};
      if (accessToken && accessToken.length > 0) {
        var rawAccessToken = accessToken.startsWith('Bearer ') ? accessToken.slice(7) : accessToken;
        window.__AGLIT_REMOTE_USER_TOKEN__ = rawAccessToken;
        console.log('[aglit-mobile] Injected remote user token for auth headers');
      }
      var userEmail = ${JSON.stringify(userEmailToInject)};
      if (userEmail && userEmail.length > 0) {
        window.__AGLIT_REMOTE_USER_EMAIL__ = userEmail;
        try {
          window.localStorage.setItem('aglit.remoteUser.email', userEmail);
        } catch (error) {
          // ignore storage failures
        }
        console.log('[aglit-mobile] Injected remote user email for auth headers');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-remote-user-error', error);
    }

    // Inject signing keys for cross-reinstall authentication restoration
    // These keys are restored from SecureStore and will be imported by RemoteChatPage
    // Signing keys are device-based - no sessionId required
    try {
      var isAndroid = ${JSON.stringify(Platform.OS === 'android')};
      var signingKeys = ${JSON.stringify(signingKeysToRestore)};
      if (signingKeys && signingKeys.privateKeyBase64 && signingKeys.publicKeyBase64) {
        const signingAlgorithm =
          signingKeys.algorithm ?? inferSigningAlgorithm(signingKeys.publicKeyBase64);
        if (!isAndroid) {
          window.__AGLIT_RESTORED_SIGNING_KEYS__ = {
            ...signingKeys,
            algorithm: signingAlgorithm,
          };
          console.log('[aglit-mobile] Injected signing keys');
        } else {
          // On Android, only pass the public key/algorithm to avoid WebView import issues.
          window.__AGLIT_RESTORED_SIGNING_KEYS__ = {
            publicKeyBase64: signingKeys.publicKeyBase64,
            algorithm: signingAlgorithm,
          };
          console.log('[aglit-mobile] Injected signing public key (Android)');
        }
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-signing-keys-error', error);
    }

    // Inject remote session ID separately (for signing header generation)
    try {
      var remoteSessionId = ${JSON.stringify(remoteSessionIdToRestore)};
      if (remoteSessionId) {
        window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = remoteSessionId;
        console.log('[aglit-mobile] Injected remote session ID:', remoteSessionId.slice(0, 8));
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-session-id-error', error);
    }

    // Inject remote session token (for WebSocket authentication)
    try {
      var remoteSessionToken = ${JSON.stringify(remoteSessionTokenToRestore)};
      if (remoteSessionToken) {
        window.__AGLIT_REMOTE_SESSION_TOKEN__ = remoteSessionToken;
        console.log('[aglit-mobile] Injected remote session token');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-session-token-error', error);
    }

    // Clear stale remote session cookies when we intentionally reset device auth
    try {
      var remoteSessionCookieResetKey = ${JSON.stringify(remoteSessionCookieResetKey)};
      if (remoteSessionCookieResetKey) {
        document.cookie = 'aglit_remote_session=; path=/; Max-Age=0; SameSite=Lax';
        document.cookie = 'aglit_remote_session_token=; path=/; Max-Age=0; SameSite=Lax';
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(
            JSON.stringify({
              type: 'remoteSessionCookiesCleared',
              resetKey: remoteSessionCookieResetKey
            })
          );
        }
        console.log('[aglit-mobile] Cleared remote session cookies');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-remote-session-cookie-error', error);
    }

    // Inject remote client instance ID (device fingerprinting)
    try {
      var remoteClientId = ${JSON.stringify(clientInstanceIdToRestore)};
      if (remoteClientId) {
        window.__AGLIT_REMOTE_CLIENT_ID__ = remoteClientId;
        try {
          window.localStorage.setItem('aglit.remoteSession.clientId', remoteClientId);
        } catch (error) {
          // ignore storage failures
        }
        console.log('[aglit-mobile] Injected remote client ID');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-client-id-error', error);
    }

    // Inject encryption keys for end-to-end encrypted API payloads
    // The WebView uses these to encrypt requests and decrypt responses
    try {
      var encryptionKeys = ${JSON.stringify(encryptionKeysToRestore)};
      var aesKeyBase64 = ${JSON.stringify(derivedAesKeyBase64)};
      // Only require aesKeyBase64 - the WebView's requestEncryption.ts only uses that
      if (aesKeyBase64) {
        window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
          aesKeyBase64: aesKeyBase64,
          publicKeyBase64: encryptionKeys && encryptionKeys.publicKeyBase64
            ? encryptionKeys.publicKeyBase64
            : undefined
        };
        console.log('[aglit-mobile] Injected encryption AES key for WebView');
      } else if (encryptionKeys) {
        console.log('[aglit-mobile] Encryption keys present but AES key not derived yet');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-encryption-keys-error', error);
    }

    // Set access token cookie for image authentication
    // This allows <img> tags to authenticate without JavaScript headers
    try {
      var token = ${JSON.stringify(tokenToInject)};
      if (token && token.length > 0) {
        // Remove 'Bearer ' prefix if present - cookie should be raw token
        var rawToken = token.startsWith('Bearer ') ? token.slice(7) : token;
        // Set cookie with path=/ so it's sent with all requests
        // Use SameSite=Lax for security while allowing same-origin requests
        document.cookie = 'aglit_access_token=' + encodeURIComponent(rawToken) + '; path=/; SameSite=Lax';
        console.log('[aglit-mobile] Set aglit_access_token cookie for image auth');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-cookie-error', error);
    }

    // Signal that the mobile bridge is ready so the WebView app can safely validate sessions.
    try {
      if (!window.__AGLIT_MOBILE_BRIDGE_READY__) {
        window.__AGLIT_MOBILE_BRIDGE_READY__ = true;
        if (typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new Event('aglitMobileBridgeReady'));
        }
        console.log('[aglit-mobile] Mobile bridge ready');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-ready-error', error);
    }

    try {
      let viewport = document.querySelector('meta[name=\"viewport\"]');
      if (!viewport) {
        const parent = document.head || document.documentElement || document.body;
        if (parent) {
          viewport = document.createElement('meta');
          viewport.setAttribute('name', 'viewport');
          parent.appendChild(viewport);
        }
      }
      viewport?.setAttribute(
        'content',
        'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
      );
      const prevent = event => {
        if (event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
      };
      document.addEventListener('gesturestart', prevent, { passive: false });
      document.addEventListener('gesturechange', prevent, { passive: false });
      document.addEventListener('gestureend', prevent, { passive: false });
      document.addEventListener(
        'wheel',
        event => {
          if (event && event.ctrlKey) {
            event.preventDefault();
          }
        },
        { passive: false }
      );
    } catch (error) {
      console.warn('aglit-mobile-bridge-disable-zoom-error', error);
    }

    // iOS WKWebView sometimes fails to reflow vh/vw on rotation inside a WebView.
    // Use a JS-driven viewport unit and apply it to the main chat container.
    try {
      var setVhVar = function () {
        try {
          var w = window.innerWidth;
          var h = window.innerHeight;
          var vh = window.innerHeight * 0.01;
          var vw = window.innerWidth * 0.01;
          document.documentElement && document.documentElement.style.setProperty('--aglit-vh', vh + 'px');
          document.documentElement && document.documentElement.style.setProperty('--aglit-vw', vw + 'px');
          if (
            !window.__aglitLastViewport ||
            window.__aglitLastViewport.w !== w ||
            window.__aglitLastViewport.h !== h
          ) {
            window.__aglitLastViewport = { w: w, h: h };
            console.log('[aglit-mobile] viewport resize', w, h);
          }
        } catch {}
      };

      var ensureViewportStyle = function () {
        try {
          // Only add once - don't remove and recreate to avoid layout thrashing
          if (document.getElementById('aglit-mobile-viewport-style')) {
            return;
          }
          var style = document.createElement('style');
          style.id = 'aglit-mobile-viewport-style';
          // Pin the embedded page to the WebView viewport so rotation cannot leave
          // transparent gaps or stale portrait-sized containers behind.
          style.textContent =
            ':root{--safe-area-inset-top:0px;--safe-area-inset-right:0px;--safe-area-inset-bottom:0px;--safe-area-inset-left:0px;background:#0b1224!important;}' +
            'html,body{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;max-width:100%!important;margin:0!important;padding:0!important;overflow-x:hidden!important;background:#0b1224!important;}' +
            'body{min-width:calc(var(--aglit-vw, 1vw) * 100)!important;}' +
            '.remote-chat-page,.safe-area-container,#root{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;max-width:100%!important;padding:0!important;margin:0!important;background:#0b1224!important;overflow-x:hidden!important;}' +
            '.safe-area-inset-top,.safe-area-inset-bottom,.safe-area-inset-left,.safe-area-inset-right{padding:0!important;}' +
            '.min-h-screen,.h-screen{height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;}';
          (document.head || document.documentElement)?.appendChild(style);
        } catch {}
      };

      ensureViewportStyle();
      setVhVar();

      if (!window.__aglitViewportHandlersInstalled) {
        window.__aglitViewportHandlersInstalled = true;
        window.addEventListener('resize', setVhVar, { passive: true });
        window.addEventListener(
          'orientationchange',
          function () {
            setTimeout(setVhVar, 50);
            setTimeout(setVhVar, 250);
          },
          { passive: true }
        );
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-viewport-resize-error', error);
    }

    try {
      if (document.documentElement) {
        document.documentElement.style.overflowX = 'hidden';
      }
      if (document.body) {
        document.body.style.overflowX = 'hidden';
        document.body.style.overscrollBehavior = 'contain';
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-overscroll-error', error);
    }

    try {
      if (!window.__aglitAnalyticsForwardInstalled) {
        window.__aglitAnalyticsForwardInstalled = true;
        var forwardAnalyticsEvent = function(detail) {
          try {
            if (!window.ReactNativeWebView || typeof window.ReactNativeWebView.postMessage !== 'function') {
              return;
            }
            if (!detail || typeof detail !== 'object') {
              return;
            }
            window.ReactNativeWebView.postMessage(
              JSON.stringify({
                type: 'analyticsEvent',
                eventName: typeof detail.eventName === 'string' ? detail.eventName : 'unknown',
                params: detail.params && typeof detail.params === 'object' ? detail.params : {},
                timestamp: typeof detail.timestamp === 'number' ? detail.timestamp : Date.now(),
              })
            );
          } catch (forwardError) {
            console.warn('aglit-mobile-bridge-analytics-forward-error', forwardError);
          }
        };
        window.addEventListener('aglit-analytics-event', function(event) {
          forwardAnalyticsEvent(event && event.detail ? event.detail : null);
        });
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-analytics-listener-error', error);
    }

  };

  // Forward WebView console logs to React Native
  if (!window.__aglitConsoleForwarded) {
    window.__aglitConsoleForwarded = true;
    const originalConsole = {
      log: console.log,
      warn: console.warn,
      error: console.error,
      info: console.info,
      debug: console.debug,
    };
    const forwardLog = (level, args) => {
      if (level !== 'warn' && level !== 'error') {
        return;
      }
      try {
        const message = args.map(arg => {
          if (arg === null) return 'null';
          if (arg === undefined) return 'undefined';
          if (arg instanceof Error) {
            return arg.message || arg.name || 'Error';
          }
          if (typeof arg === 'object') {
            try { return JSON.stringify(arg); } catch { return String(arg); }
          }
          return String(arg);
        }).join(' ');
        if (
          message.includes('/remote-desktop/webrtc/sessions/') &&
          message.includes('/events?role=viewer')
        ) {
          return;
        }
        if (message.includes('[VisualLiveStreamWindow] WebRTC event polling failed:')) {
          return;
        }
        const truncatedMessage = message.length > 1500 ? message.slice(0, 1500) + '…' : message;
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'console',
            level: level,
            message: truncatedMessage,
          }));
        }
      } catch {}
    };
    console.log = (...args) => { originalConsole.log.apply(console, args); forwardLog('log', args); };
    console.warn = (...args) => { originalConsole.warn.apply(console, args); forwardLog('warn', args); };
    console.error = (...args) => { originalConsole.error.apply(console, args); forwardLog('error', args); };
    console.info = (...args) => { originalConsole.info.apply(console, args); forwardLog('info', args); };
    console.debug = (...args) => { originalConsole.debug.apply(console, args); forwardLog('debug', args); };
  }

  // Listen for auth required events from the WebView app and forward to native
  if (!window.__aglitAuthEventListenerInstalled) {
    window.__aglitAuthEventListenerInstalled = true;
    window.addEventListener('remoteSessionAuthRequired', function(event) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'remoteSessionAuthRequired',
          detail: event.detail || {}
        }));
      }
    });
  }

  if (window.__aglitMobileBridgeInitialized) {
    apply();
    return true;
  }
  window.__aglitMobileBridgeInitialized = true;
  window.__aglitMobileBridgeApply = apply;
  apply();

  if (!window.__aglitMobileBridgeObserver) {
    window.__aglitMobileBridgeObserver = new MutationObserver(() => apply());
    window.__aglitMobileBridgeObserver.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  }

  return true;
})();
true;
      `;
  }, [
    currentAccessToken,
    userEmail,
    signingKeysToRestore,
    renderedChatTarget?.agentId,
    renderedChatTarget?.initialSessionSnapshot,
    renderedChatTarget?.mode,
    renderedChatTarget?.sessionId,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    remoteSessionCookieResetKey,
    encryptionKeysToRestore,
    derivedAesKeyBase64,
    accessTokenVersion, // Trigger re-render when auth changes
  ]);

  const closeChatModal = useCallback(() => {
    logAppEvent('chat_overlay_closed', {
      had_active_chat: Boolean(activeChat),
    });
    if (warmChatOpenTimeoutRef.current) {
      clearTimeout(warmChatOpenTimeoutRef.current);
      warmChatOpenTimeoutRef.current = null;
    }
    setActiveChat(null);
    setWarmingChatTarget(null);
    setChatReady(false);
    // Reset refreshing state and scroll to top to unstick RefreshControl on iPad
    refreshingRef.current = false;
    setRefreshing(false);
    setIsRestoringSession(false);
    setAgentsLoading(false);
    setChatsLoading(false);
    // Scroll to top after modal closes to reset RefreshControl visual state
    setTimeout(() => {
      mainScrollViewRef.current?.scrollTo({ y: 0, animated: false });
    }, 100);
  }, [activeChat, logAppEvent]);

  // Handle Android back button for chat overlay
  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }
    if (!activeChat) {
      return;
    }
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      closeChatModal();
      return true; // Prevent default back behavior
    });
    return () => backHandler.remove();
  }, [activeChat, closeChatModal]);

  const updateAccessToken = useCallback(
    (token: string | null | undefined) => {
      const normalized = typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
      setMobileTelemetryAccessToken(normalized);
      if (accessTokenRef.current !== normalized) {
        accessTokenRef.current = normalized;
        setAccessTokenVersion(version => version + 1);
      }
    },
    [setAccessTokenVersion]
  );

  const {
    cancelPendingChatSchedule,
    cancelWarmChatOpen,
    createRootAgentChatTarget,
    openBuilderChat,
    queueActiveChat,
  } = useMobileChatActivation({
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    loadedChatTargetKey,
    pendingChatTargetRef,
    pendingChatInteractionRef,
    pendingChatTimeoutRef,
    warmChatOpenTimeoutRef,
    chatTransitionStartedAtRef,
    showNavDrawer,
    showAccountDrawer,
    chatWarmOpenTimeoutMs: CHAT_WARM_OPEN_TIMEOUT_MS,
    chatOpenFallbackDelayMs: CHAT_OPEN_FALLBACK_DELAY_MS,
    rootAgentId: ROOT_AGENT_ID,
    buildChatTargetCacheKey,
    buildRootAgentSession,
    resolveAgentTarget,
    logAppEvent,
    setShowNavDrawer,
    setShowAccountDrawer,
    setMountedChatTarget,
    setWarmingChatTarget,
    setActiveChat,
  });

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimeoutRef.current) {
      clearTimeout(refreshTimeoutRef.current);
      refreshTimeoutRef.current = null;
    }
  }, []);

  const clearAuthState = useCallback(
    async (message?: string) => {
      refreshTokenRef.current = null;
      accessExpiryRef.current = null;
      csrfTokenRef.current = null;
      clearRefreshTimer();
      cancelPendingChatSchedule();
      pendingChatTargetRef.current = null;
      refreshInFlightRef.current = null;
      setUserEmail(null);
      setAgentsError(null);
      setChatsError(null);
      setAgents([]);
      setChats([]);
      setTasks([]);
      closeChatModal();
      setInfoModal(null);
      setSelectedMainSection('chat');
      setChatLandingDraft('');
      hasUserSelectedChatLandingAglitRef.current = false;
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      setAgentsPage(0);
      setAuthError(message ?? null);
      setHasSession(false);
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(USER_EMAIL_STORAGE_KEY);
      await SecureStore.deleteItemAsync(OAUTH_PROVIDER_STORAGE_KEY);
      await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY);
      await SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY);
      await SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY);
      await SecureStore.deleteItemAsync(X_OAUTH_REQUEST_STORAGE_KEY);
      // Also delete from native storage used by background notification decryption
      if (SharedKeychainModule) {
        void SharedKeychainModule.deleteEncryptionKey().catch(() => {});
      }
      oauthProviderRef.current = 'google';
      remoteSessionTokenRef.current = null;
      remoteSessionIdRef.current = null;
      signingKeysRef.current = null;
      encryptionKeysRef.current = null;
      derivedAesKeyRef.current = null;
      updateAccessToken(null);
    },
    [
      cancelPendingChatSchedule,
      clearRefreshTimer,
      closeChatModal,
      hasUserSelectedChatLandingAglitRef,
      updateAccessToken,
    ]
  );

  // Global handler for when account no longer exists (triggered by 403 Forbidden)
  const handleAccountDeleted = useCallback(async () => {
    console.warn('[handleAccountDeleted] Account no longer exists, logging out...');
    await clearAuthState('Your account no longer exists. Please sign in again.');
  }, [clearAuthState]);
  const { chatHtmlContent, chatHtmlTargetKey, prefetchChatHtml } = useMobileChatHtmlPrefetch({
    hasSession,
    activeChat,
    accessTokenVersion,
    activeRemoteDeviceId,
    buildChatTargetCacheKey,
    buildChatUrl,
    buildAuthHeaders,
    fetchWithRetry,
    defaultFetchRetryAttempts: DEFAULT_FETCH_RETRY_ATTEMPTS,
    defaultFetchRetryDelayMs: DEFAULT_FETCH_RETRY_DELAY_MS,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    sanitizeRemoteChatHtml,
    setMountedChatTarget,
    setLoadedChatTargetKey,
  });

  const applyAuthPayload = useCallback(
    async (payload: AuthPayload) => {
      if (payload.userEmail || payload.user?.email) {
        const email = payload.userEmail ?? payload.user?.email ?? null;
        setUserEmail(email ?? null);
        if (email) {
          await SecureStore.setItemAsync(USER_EMAIL_STORAGE_KEY, email);
        }
      }

      if (payload.refreshToken === null) {
        refreshTokenRef.current = null;
        setHasSession(false);
        setIsRestoringSession(false);
        await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      } else if (typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0) {
        refreshTokenRef.current = payload.refreshToken;
        setHasSession(true);
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, payload.refreshToken);
      }

      if (payload.accessToken !== undefined) {
        updateAccessToken(payload.accessToken);
      }

      let expiresAt: number | null = null;
      if (typeof payload.accessTokenExpiresAt === 'number') {
        expiresAt = payload.accessTokenExpiresAt;
      } else if (typeof payload.accessTokenExpiresAt === 'string') {
        const parsed = Number(payload.accessTokenExpiresAt);
        expiresAt = Number.isFinite(parsed) ? parsed : null;
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);

      setIsRestoringSession(false);
    },
    [updateAccessToken]
  );

  const scheduleRefresh = useCallback(
    (maybeExpiresAt: number | null | undefined) => {
      clearRefreshTimer();
      const refreshToken = refreshTokenRef.current;
      if (!refreshToken) {
        return;
      }

      let delay = FALLBACK_ACCESS_TOKEN_TTL_MS - REFRESH_MARGIN_MS;
      const expiresAt =
        typeof maybeExpiresAt === 'number' ? maybeExpiresAt : (accessExpiryRef.current ?? null);
      if (expiresAt && !Number.isNaN(expiresAt)) {
        delay = Math.max(5_000, expiresAt - Date.now() - REFRESH_MARGIN_MS);
      }

      refreshTimeoutRef.current = setTimeout(() => {
        const fn = refreshAccessTokenRef.current;
        if (fn) {
          void fn();
        }
      }, delay);
    },
    [clearRefreshTimer]
  );

  const refreshAccessToken = useCallback(async () => {
    const refreshToken = refreshTokenRef.current;
    if (!refreshToken) {
      setIsRestoringSession(false);
      return;
    }

    setIsRestoringSession(true);

    try {
      // Add 10-second timeout to prevent hanging on 502 errors
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Token refresh timeout')), 10000)
      );

      const fetchPromise = fetchWithRetry(`${API_BASE_URL}/users/refresh-token`, () => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
        credentials: 'include',
        body: JSON.stringify({
          refreshToken,
          provider: oauthProviderRef.current,
          userEmail: userEmail ?? undefined,
        }),
      }));

      const response = await Promise.race([fetchPromise, timeout]);

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          console.warn('Refresh token is no longer valid, signing out.');
          await clearAuthState('Your session expired. Please sign in again.');
          return;
        }
        throw new Error(`Refresh failed (${response.status})`);
      }

      const data: AuthPayload & { expiresIn?: number } = await response.json();

      let expiresAt: number | null = null;
      if (typeof data.accessTokenExpiresAt === 'number') {
        expiresAt = data.accessTokenExpiresAt;
      } else if (typeof data.accessTokenExpiresAt === 'string') {
        const parsed = Number(data.accessTokenExpiresAt);
        expiresAt = Number.isFinite(parsed) ? parsed : null;
      } else if (typeof data.expiresIn === 'number' && Number.isFinite(data.expiresIn)) {
        expiresAt = Date.now() + data.expiresIn * 1000;
      } else {
        expiresAt = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);

      await applyAuthPayload({
        ...data,
        accessTokenExpiresAt: accessExpiryRef.current,
      });
      scheduleRefresh(accessExpiryRef.current);
      setIsRestoringSession(false);
    } catch (error) {
      console.warn('Failed to refresh access token', error);
      setIsRestoringSession(false);
      refreshTimeoutRef.current = setTimeout(() => {
        const fn = refreshAccessTokenRef.current;
        if (fn) {
          void fn();
        }
      }, 30_000);
    }
  }, [applyAuthPayload, scheduleRefresh, userEmail, clearAuthState, buildAuthHeaders]);

  useEffect(() => {
    refreshAccessTokenRef.current = refreshAccessToken;
  }, [refreshAccessToken]);

  useEffect(() => {
    console.log('[auth] GoogleSignin module', GoogleSignin ? Object.keys(GoogleSignin) : null);
    try {
      const googleSignInConfig = {
        iosClientId: GOOGLE_IOS_CLIENT_ID,
        webClientId: GOOGLE_WEB_CLIENT_ID,
        ...(GOOGLE_ANDROID_CLIENT_ID ? { androidClientId: GOOGLE_ANDROID_CLIENT_ID } : {}),
        scopes: ['openid', 'email', 'profile'],
        offlineAccess: true,
        forceCodeForRefreshToken: true,
      };
      GoogleSignin.configure(googleSignInConfig as Parameters<typeof GoogleSignin.configure>[0]);
    } catch (error) {
      console.error('[auth] GoogleSignin configure failed', error);
    }

    // Check Apple Auth availability on iOS
    if (Platform.OS === 'ios') {
      AppleAuthentication.isAvailableAsync().then(available => {
        console.log('[auth] Apple Authentication available:', available);
        setIsAppleAuthAvailable(available);
      });
    }
  }, []);

  useMobileBootstrapAndWebViewRuntime({
    mountedChatTarget,
    userEmail,
    accessTokenVersion,
    chatWebViewRef,
    accessTokenRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    clientInstanceIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    activeRemoteDeviceIdRef,
    oauthProviderRef,
    refreshTokenRef,
    refreshInFlightRef,
    webViewAuthVersionRef,
    webViewUserEmailRef,
    sharedKeychainModule: SharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    arrayBufferToBase64,
    generateNonce,
    clearRefreshTimer,
    refreshAccessToken,
    setUserEmail,
    setRemoteSessionByDevice,
    setActiveRemoteDeviceId,
    setHasSession,
    setAuthError,
    setIsRestoringSession,
    setWebViewReloadKey,
    setAppLifecycleState,
    setChatReady,
    refreshTokenStorageKey: REFRESH_TOKEN_STORAGE_KEY,
    userEmailStorageKey: USER_EMAIL_STORAGE_KEY,
    oauthProviderStorageKey: OAUTH_PROVIDER_STORAGE_KEY,
    csrfTokenStorageKey: CSRF_TOKEN_STORAGE_KEY,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
    remoteSessionMapStorageKey: REMOTE_SESSION_MAP_STORAGE_KEY,
    activeRemoteDeviceStorageKey: ACTIVE_REMOTE_DEVICE_STORAGE_KEY,
    clientInstanceStorageKey: CLIENT_INSTANCE_STORAGE_KEY,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    csrfTokenRef,
  });

  const { handleSignIn, handleFacebookSignIn, handleAppleSignIn, handleXSignIn } =
    useMobileAuthSignIn({
      apiBaseUrl: API_BASE_URL,
      buildAuthHeaders,
      fetchWithRetry,
      refreshAccessTokenSafely,
      applyAuthPayload,
      scheduleRefresh,
      accessExpiryRef,
      csrfTokenRef,
      oauthProviderRef,
      setAuthError,
      setIsSigningIn,
      setUserEmail,
      setHasSession,
      setIsRestoringSession,
      finalizeWithAuthorizationCodeRef,
      finalizeWithFacebookAuthorizationCodeRef,
      finalizeWithXOAuth1Ref,
      finalizeWithXAuthorizationCodeRef,
      pendingGoogleBrowserOAuthStateRef,
      pendingFacebookBrowserOAuthStateRef,
      pendingXOAuthRequestRef,
      csrfTokenStorageKey: CSRF_TOKEN_STORAGE_KEY,
      oauthProviderStorageKey: OAUTH_PROVIDER_STORAGE_KEY,
      xOauthRequestStorageKey: X_OAUTH_REQUEST_STORAGE_KEY,
      googleOauthRedirectUri: GOOGLE_OAUTH_REDIRECT_URI,
      facebookOauthRedirectUri: FACEBOOK_OAUTH_REDIRECT_URI,
      facebookAppId: FACEBOOK_APP_ID,
      appleOauthRedirectUri: APPLE_OAUTH_REDIRECT_URI,
      xOauthRedirectUri: X_OAUTH_REDIRECT_URI,
      googleNativeCallbackUrl: GOOGLE_NATIVE_CALLBACK_URL,
      googleStrictAndroidNativeAuth: GOOGLE_STRICT_ANDROID_NATIVE_AUTH,
      logAppEvent,
      describeGoogleSignInError,
      createNativeGoogleOAuthState,
      buildNativeGoogleOAuthAuthorizeUrl,
      createNativeFacebookOAuthState,
      buildNativeFacebookOAuthAuthorizeUrl,
    });

  const { openAccountDrawer, closeAccountDrawer, handleAccountSignOut, deleteAccount } =
    useMobileAccountActions({
      clearAuthState,
      setShowAccountDrawer,
      logAppEvent,
      hasSession,
      t,
      isDeletingAccount,
      setIsDeletingAccount,
      fetchWithRetry,
      apiBaseUrl: API_BASE_URL,
      buildAuthHeaders,
      refreshAccessTokenSafely,
    });

  const confirmDeleteAccount = useCallback(() => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }

    Alert.alert(t('settings.deleteAccountTitle'), t('settings.deleteAccountMessage'), [
      { text: t('common.action.cancel'), style: 'cancel' },
      {
        text: t('settings.deleteAccount'),
        style: 'destructive',
        onPress: () => void deleteAccount(),
      },
    ]);
  }, [deleteAccount, hasSession, t]);

  const AGENT_BUILDER_ID = 'agent-builder';
  const TASK_BUILDER_ID = 'task-builder';
  const TOOL_BUILDER_ID = 'tool-builder';
  const BROWSER_PROFILE_BUILDER_ID = 'browser-profile-builder';
  const CONTAINER_PROFILE_BUILDER_ID = 'container-profile-builder';
  const BROWSER_TOOL_BUILDER_ID = 'browser-tool-builder';
  const CONTAINER_BUILDER_ID = 'container-builder';
  const MCP_TOOL_BUILDER_ID = 'mcp-tool-builder';
  const CHAT_BUILDER_ID = 'chat-builder';
  const APP_TOOL_BUILDER_ID = 'app-tool-builder';
  const SHELL_SCRIPT_TOOL_BUILDER_ID = 'shell-script-tool-builder';

  const builderAgentIds = useMemo(
    () =>
      new Set([
        AGENT_BUILDER_ID,
        TASK_BUILDER_ID,
        TOOL_BUILDER_ID,
        BROWSER_PROFILE_BUILDER_ID,
        CONTAINER_PROFILE_BUILDER_ID,
        BROWSER_TOOL_BUILDER_ID,
        CONTAINER_BUILDER_ID,
        MCP_TOOL_BUILDER_ID,
        CHAT_BUILDER_ID,
        APP_TOOL_BUILDER_ID,
        SHELL_SCRIPT_TOOL_BUILDER_ID,
      ]),
    []
  );

  const {
    parseToolExecutionResult,
    executeTaskTool,
    executeChatTool,
    executeAgentTool,
    executeSystemTool,
    executeFileTool,
  } = useMobileToolExecutors({
    hasSession,
    refreshAccessTokenSafely,
    resolveAgentTarget,
    rootAgentId: ROOT_AGENT_ID,
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    buildSignedRequest,
    decryptResponseData,
    handleAccountDeleted,
  });

  const allowAnyDeviceForTwoFactorRef = useRef(false);
  const twoFactorFlowRef = useRef<'connect' | 'add'>('connect');
  const {
    autoTwoFactorRequestedRef,
    pickPreferredRemoteDeviceId,
    selectFallbackRemoteDeviceId,
    openTwoFactorDialogForDevice,
    applyChallengeTargetFromPayload,
    buildDefaultDeviceLabel,
  } = useAnywhereAccessDialogEntry({
    remoteDevicesRef,
    remoteSessionByDeviceRef,
    pickPreferredRemoteDesktopDeviceId,
    allowAnyDeviceForTwoFactorRef,
    twoFactorFlowRef,
    twoFactorTargetDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    logAppEvent,
    setShowAnywhereAccessDialog,
    openedAnywhereAccessDialogRef,
    hasSession,
    isRestoringSession,
    suppressAutoTwoFactorDialogRef,
    signingKeysRef,
    encryptionKeysRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    derivedAesKeyRef,
    agentsError,
    chatsError,
    deviceSetupRequired: DEVICE_SETUP_REQUIRED,
    desktopUnreachable: DESKTOP_UNREACHABLE,
    connectionLost: CONNECTION_LOST,
  });

  const { loadAgents, loadChats } = useMobileAgentsAndChats({
    hasSession,
    chatFetchLimit,
    chatFetchLimitDefault: CHAT_FETCH_LIMIT,
    builderAgentIds,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    decryptResponseData,
    fetchWithRetry,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    applyRemoteSessionForDevice,
    activeRemoteDeviceIdRef,
    selectFallbackRemoteDeviceId,
    parseCompositeAgentId,
    logAppEvent,
    previewDebug,
    firstNonEmptyString,
    truncatePreviewDebugText,
    resolveConversationPreviewParts,
    resolveConversationPreviewFramePath,
    isRemoteSessionSetupRequiredError,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons: REMOTE_CREDENTIAL_RESET_REASONS,
    resetRemoteAccessCredentials,
    applyChallengeTargetFromPayload,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    remoteSessionByDeviceRef,
    hasStoredRemoteSessionForDevice,
    setAgentsPage,
    setAgents,
    setAgentsLoading,
    setAgentsError,
    chats,
    setChats,
    setTotalChatCount,
    setChatFetchLimit,
    setChatsLoading,
    setIsLoadingMoreChats,
    setChatsError,
    chatFetchInFlightRef,
    apiBaseUrl: API_BASE_URL,
    desktopUnreachable: DESKTOP_UNREACHABLE,
    deviceSetupRequired: DEVICE_SETUP_REQUIRED,
  });

  const { loadTasks, loadHomeReferences, refreshChatLandingAglits, loadHomeWidgets } =
    useMobileHomeResources({
      hasSession,
      chatLandingAglitRefreshing,
      executeTaskTool,
      fetchWithRetry,
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      handleAccountDeleted,
      refreshAccessTokenSafely,
      resetRemoteAccessCredentials,
      getRemoteSessionErrorReason,
      isEncryptionKeyMismatchError,
      remoteCredentialResetReasons: REMOTE_CREDENTIAL_RESET_REASONS,
      setTasks,
      setTasksLoading,
      setAvailableHomeReferences,
      setChatLandingAglitRefreshing,
      setHomeWidgets,
      setHomeWidgetsLoading,
      homeWidgetsRefreshInFlightRef,
      loadAgents,
      resolveAgentTarget,
      dedupeHomeReferences,
      normalizeExamplePhrasePrompt,
      toTrimmedString,
      activeRemoteDeviceIdRef,
      remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
      rootAgentId: ROOT_AGENT_ID,
    });

  useEffect(() => {
    let cancelled = false;
    const loadStoredScope = async () => {
      try {
        const stored = await SecureStore.getItemAsync(HOME_RESOURCE_SCOPE_STORAGE_KEY);
        if (!cancelled && typeof stored === 'string' && stored.trim().length > 0) {
          setSelectedHomeScopeValue(stored.trim());
        }
      } catch {
        // Ignore preference read failures.
      } finally {
        if (!cancelled) {
          hasLoadedHomeScopePreferenceRef.current = true;
        }
      }
    };
    void loadStoredScope();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadStoredWorkspace = async () => {
      try {
        const stored = await SecureStore.getItemAsync(CHAT_LANDING_WORKSPACE_STORAGE_KEY);
        if (!cancelled && typeof stored === 'string' && stored.trim().length > 0) {
          setSelectedChatLandingAglitId(stored.trim());
          hasUserSelectedChatLandingAglitRef.current = true;
        }
      } catch {
        // Ignore preference read failures.
      } finally {
        if (!cancelled) {
          hasLoadedChatLandingWorkspacePreferenceRef.current = true;
        }
      }
    };
    void loadStoredWorkspace();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hasLoadedHomeScopePreferenceRef.current) {
      return;
    }
    void SecureStore.setItemAsync(HOME_RESOURCE_SCOPE_STORAGE_KEY, selectedHomeScopeValue).catch(
      () => {
        // Ignore preference write failures.
      }
    );
  }, [selectedHomeScopeValue]);

  useEffect(() => {
    if (!hasLoadedChatLandingWorkspacePreferenceRef.current) {
      return;
    }
    void SecureStore.setItemAsync(
      CHAT_LANDING_WORKSPACE_STORAGE_KEY,
      selectedChatLandingAglitId
    ).catch(() => {
      // Ignore preference write failures.
    });
  }, [selectedChatLandingAglitId]);

  const clearSessionData = useCallback(async () => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }
    if (isClearingSessionData) {
      return;
    }

    setIsClearingSessionData(true);
    try {
      await executeChatTool(
        { action: 'delete_all' },
        'UI: Clear all sessions from mobile settings data section'
      );
      cancelPendingChatSchedule();
      closeChatModal();
      setChats([]);
      setSearchResults([]);
      setShowSearchResults(false);
      setTotalChatCount(0);
      setChatFetchLimit(CHAT_FETCH_LIMIT);
      setChatPage(0);
      setActiveChat(null);
      Alert.alert(t('settingsDialog.clearSessionData'), t('settingsDialog.sessionDataCleared'));
    } catch (error) {
      console.warn('Failed to clear session data:', error);
      Alert.alert(
        t('settingsDialog.clearSessionData'),
        error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
      );
    } finally {
      setIsClearingSessionData(false);
    }
  }, [
    cancelPendingChatSchedule,
    closeChatModal,
    executeChatTool,
    hasSession,
    isClearingSessionData,
    t,
  ]);

  const confirmClearSessionData = useCallback(() => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }
    Alert.alert(t('settingsDialog.clearSessionData'), t('settingsDialog.clearSessionDataConfirm'), [
      { text: t('common.action.cancel'), style: 'cancel' },
      {
        text: t('settingsDialog.clearAllSessions'),
        style: 'destructive',
        onPress: () => {
          void clearSessionData();
        },
      },
    ]);
  }, [clearSessionData, hasSession, t]);

  const extractTaskRunSessionId = useCallback((payload: Record<string, unknown>): string | null => {
    const readString = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const isTaskSessionId = (value: string | null): value is string =>
      Boolean(value && value.startsWith('task-'));
    const readRecord = (value: unknown): Record<string, unknown> | null =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;

    const top = readRecord(payload);
    if (!top) {
      return null;
    }
    const run = readRecord(top.run);
    const actionSnapshot = readRecord(top.actionSnapshot);
    const triggerSnapshot = readRecord(top.triggerSnapshot);
    const topMeta = readRecord(top._meta);

    const directCandidates = [
      readString(run?.sessionId),
      readString(run?.session_id),
      readString(run?.taskSessionId),
      readString(run?.task_session_id),
      readString(actionSnapshot?.sessionId),
      readString(actionSnapshot?.session_id),
      readString(triggerSnapshot?.sessionId),
      readString(triggerSnapshot?.session_id),
      readString(topMeta?.sessionId),
      readString(topMeta?.session_id),
      readString(top.sessionId),
      readString(top.session_id),
    ];
    for (const candidate of directCandidates) {
      if (isTaskSessionId(candidate)) {
        return candidate;
      }
    }

    const taskId =
      readString(top.taskId) ??
      readString(top.task_id) ??
      readString(run?.taskId) ??
      readString(run?.task_id);
    const runId =
      readString(top.runId) ??
      readString(top.run_id) ??
      readString(run?.runId) ??
      readString(run?.run_id) ??
      readString(run?.id);
    if (taskId && runId) {
      return `task-${taskId}-${runId}`;
    }

    // Last-resort walk: only accept task-prefixed session ids to avoid opening unrelated chats.
    const seen = new Set<unknown>();
    const walk = (value: unknown, depth: number): string | null => {
      if (depth > 7 || value == null) {
        return null;
      }
      const direct = readString(value);
      if (isTaskSessionId(direct)) {
        return direct;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          const nested = walk(item, depth + 1);
          if (nested) {
            return nested;
          }
        }
        return null;
      }
      if (typeof value !== 'object') {
        return null;
      }
      if (seen.has(value)) {
        return null;
      }
      seen.add(value);

      const record = value as Record<string, unknown>;
      const nestedPriority = [
        record.run,
        record.actionSnapshot,
        record.triggerSnapshot,
        record._meta,
        record.result,
        record.metadata,
      ];
      for (const item of nestedPriority) {
        const nested = walk(item, depth + 1);
        if (nested) {
          return nested;
        }
      }
      for (const item of Object.values(record)) {
        const nested = walk(item, depth + 1);
        if (nested) {
          return nested;
        }
      }
      return null;
    };

    return walk(payload, 0);
  }, []);

  const extractTaskRunId = useCallback((payload: Record<string, unknown>): string | null => {
    const readString = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const readRecord = (value: unknown): Record<string, unknown> | null =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;

    const top = readRecord(payload);
    if (!top) {
      return null;
    }
    const run = readRecord(top.run);
    return (
      readString(top.runId) ??
      readString(top.run_id) ??
      readString(run?.runId) ??
      readString(run?.run_id) ??
      readString(run?.id)
    );
  }, []);

  const extractTaskRunAgentId = useCallback((payload: Record<string, unknown>): string | null => {
    const readString = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const readRecord = (value: unknown): Record<string, unknown> | null =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;

    const top = readRecord(payload);
    if (!top) {
      return null;
    }
    const run = readRecord(top.run);
    const actionSnapshot = readRecord(top.actionSnapshot);
    const triggerSnapshot = readRecord(top.triggerSnapshot);
    const topMeta = readRecord(top._meta);

    return (
      readString(run?.agentId) ??
      readString(run?.agent_id) ??
      readString(actionSnapshot?.agentId) ??
      readString(actionSnapshot?.agent_id) ??
      readString(triggerSnapshot?.agentId) ??
      readString(triggerSnapshot?.agent_id) ??
      readString(topMeta?.agentId) ??
      readString(topMeta?.agent_id) ??
      readString(top.agentId) ??
      readString(top.agent_id)
    );
  }, []);

  const { runTaskFromHome } = useMobileHomeTaskRunner({
    runningTaskId,
    isRestoringSession,
    setRunningTaskId,
    logAppEvent,
    executeTaskTool,
    extractTaskRunSessionId,
    extractTaskRunAgentId,
    extractTaskRunId,
    toTrimmedString,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglitIdRef,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    rootAgentId: ROOT_AGENT_ID,
    queueActiveChat,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    t,
  });
  const {
    handleSearchChange,
    clearSearch,
    openNavDrawer,
    closeNavDrawer,
    handleSelectMainSection,
  } = useMobileChatSearchNavigation({
    hasSession,
    appendRemoteAccessDeviceId,
    apiBaseUrl: API_BASE_URL,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    decryptResponseData,
    logAppEvent,
    setSearchResults,
    setShowSearchResults,
    setIsSearching,
    searchDebounceRef,
    setSearchQuery,
    setChatPage,
    setShowNavDrawer,
    chats,
    totalChatCount,
    loadChats,
    chatFetchLimit,
    setSelectedMainSection,
  });

  const {
    hasActiveSessions,
    pendingApprovals,
    hasPendingApprovals,
    handleStopAllSessions,
    confirmEmergencyKillSwitch,
  } = useMobileActiveSessionControls({
    activeSessions,
    setShowStopAllConfirm,
    logAppEvent,
    setIsStoppingAll,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    buildAuthHeaders,
    loadChats,
    chatFetchLimit,
    hasSession,
    isEmergencyKillInFlight,
    setIsEmergencyKillInFlight,
    accessTokenRef,
    refreshAccessTokenSafely,
    fetchWithRetry,
    buildSignedRequest,
    t,
  });

  // SSE connection for active sessions - provides real-time status for conversations
  const connectToActiveSessionsStream = useCallback(async () => {
    if (!hasSession) {
      return;
    }

    const rawAgentId = activeChat?.agentId?.trim();
    if (!rawAgentId) {
      // No agent selected, ensure previous stream is cleaned up and clear stale state
      if (sseAbortControllerRef.current) {
        sseAbortControllerRef.current.abort();
        sseAbortControllerRef.current = null;
      }
      if (sseRetryTimerRef.current) {
        clearTimeout(sseRetryTimerRef.current);
        sseRetryTimerRef.current = null;
      }
      setActiveSessions(new Map());
      return;
    }

    // Clean up any existing connection
    if (sseAbortControllerRef.current) {
      sseAbortControllerRef.current.abort();
    }
    if (sseRetryTimerRef.current) {
      clearTimeout(sseRetryTimerRef.current);
      sseRetryTimerRef.current = null;
    }

    const controller = new AbortController();
    sseAbortControllerRef.current = controller;

    try {
      const resolvedAgent = resolveAgentTarget(rawAgentId, activeRemoteDeviceIdRef.current);
      const query = `agentId=${encodeURIComponent(resolvedAgent.agentId)}`;
      const streamUrl = appendRemoteAccessDeviceId(
        `${REMOTE_ACCESS_API_URL}/chats/active?${query}`,
        resolvedAgent.deviceId
      );
      const response = await fetch(streamUrl, {
        signal: controller.signal,
        headers: {
          Accept: 'text/event-stream',
          ...buildAuthHeaders(),
        },
      });

      if (!response.ok || !response.body) {
        throw new Error(`Failed to connect: ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          // Stream ended, schedule reconnect
          sseRetryTimerRef.current = setTimeout(() => {
            void connectToActiveSessionsStream();
          }, 15000);
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const segments = buffer.split('\n\n');
        buffer = segments.pop() || '';

        for (const segment of segments) {
          const trimmed = segment.trim();
          if (!trimmed.startsWith('data: ')) {
            continue;
          }

          try {
            const event = JSON.parse(trimmed.slice(6));
            if (event.type === 'sessions' && Array.isArray(event.sessions)) {
              const newSessions = new Map<string, ActiveSessionSnapshot>();
              for (const snapshot of event.sessions) {
                const sessionId = snapshot.sessionId ?? snapshot.streamId;
                const normalizedStatus =
                  snapshot.status === 'completed' ? 'ended' : snapshot.status;

                // Only include active sessions
                if (normalizedStatus === 'ended' || normalizedStatus === 'stopped') {
                  continue;
                }

                newSessions.set(sessionId, {
                  streamId: snapshot.streamId,
                  agentId: snapshot.agentId,
                  sessionId: snapshot.sessionId,
                  startTime: snapshot.startTime,
                  status: normalizedStatus ?? 'active',
                  lastActivity: snapshot.lastActivity ?? Date.now(),
                  agentName: snapshot.agentName,
                  title: snapshot.title,
                  provider: snapshot.provider,
                  hasPendingApproval: snapshot.hasPendingApproval ?? false,
                });
              }
              setActiveSessions(newSessions);
            } else if (event.type === 'session_event' && event.event) {
              // Handle global session events (tool approvals, session stops, etc.)
              const innerEvent = event.event as Record<string, unknown>;
              const sessionId = event.sessionId as string;
              if (
                innerEvent.type === 'tool_start' ||
                innerEvent.type === 'tool_complete' ||
                innerEvent.type === 'tool_error'
              ) {
                const toolData =
                  innerEvent.data && typeof innerEvent.data === 'object'
                    ? (innerEvent.data as Record<string, unknown>)
                    : null;
                const toolMeta =
                  toolData?.metadata && typeof toolData.metadata === 'object'
                    ? (toolData.metadata as Record<string, unknown>)
                    : {};
                const approvalStatus =
                  typeof toolMeta.approvalStatus === 'string'
                    ? toolMeta.approvalStatus.trim().toLowerCase()
                    : null;
                const requiresApproval =
                  toolData?.requiresApproval === true ||
                  toolMeta.requiresApprovalConfigured === true ||
                  toolMeta.requiresApproval === true;
                const shouldSetPending =
                  innerEvent.type === 'tool_start' &&
                  (approvalStatus === 'pending' ||
                    (requiresApproval && approvalStatus !== 'approved'));
                const shouldClearPending =
                  innerEvent.type === 'tool_complete' || innerEvent.type === 'tool_error';

                if (!shouldSetPending && !shouldClearPending) {
                  continue;
                }

                setActiveSessions(prev => {
                  const updated = new Map(prev);
                  const session = updated.get(sessionId);
                  if (session) {
                    updated.set(sessionId, {
                      ...session,
                      hasPendingApproval: shouldSetPending ? true : false,
                    });
                  }
                  return updated;
                });
              } else if (
                innerEvent.type === 'session_stop' ||
                innerEvent.type === 'session_finalized'
              ) {
                // Session ended - remove from active sessions and refresh chat list
                setActiveSessions(prev => {
                  const updated = new Map(prev);
                  updated.delete(sessionId);
                  return updated;
                });
                void loadChats(chatFetchLimit);
              }
            }
          } catch {
            // Ignore parse errors
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        // Schedule reconnect on error
        sseRetryTimerRef.current = setTimeout(() => {
          void connectToActiveSessionsStream();
        }, 15000);
      }
    }
  }, [
    activeChat?.agentId,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    chatFetchLimit,
    hasSession,
    loadChats,
  ]);

  // Connect to SSE when nav drawer opens, disconnect when it closes
  useEffect(() => {
    if (showNavDrawer && hasSession) {
      void connectToActiveSessionsStream();
    }

    return () => {
      if (sseAbortControllerRef.current) {
        sseAbortControllerRef.current.abort();
        sseAbortControllerRef.current = null;
      }
      if (sseRetryTimerRef.current) {
        clearTimeout(sseRetryTimerRef.current);
        sseRetryTimerRef.current = null;
      }
    };
  }, [connectToActiveSessionsStream, hasSession, showNavDrawer]);

  const companyScopedHomeReferences = useMemo(
    () =>
      availableHomeReferences.filter(
        reference =>
          typeof reference.companyId === 'string' && reference.companyId.trim().length > 0
      ),
    [availableHomeReferences]
  );

  const teamHomeScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byTeam = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedHomeReferences) {
      const teamId = toTrimmedString(reference.teamId);
      if (!teamId || byTeam.has(teamId)) {
        continue;
      }
      byTeam.set(teamId, {
        value: `team:${teamId}`,
        label: toTrimmedString(reference.teamName) || teamId,
        kind: 'team',
        scopeId: teamId,
      });
    }
    return Array.from(byTeam.values()).sort((left, right) => left.label.localeCompare(right.label));
  }, [companyScopedHomeReferences]);

  const organizationHomeScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byOrganization = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedHomeReferences) {
      const organizationId = toTrimmedString(reference.organizationId);
      if (!organizationId || byOrganization.has(organizationId)) {
        continue;
      }
      byOrganization.set(organizationId, {
        value: `organization:${organizationId}`,
        label: toTrimmedString(reference.organizationName) || organizationId,
        kind: 'organization',
        scopeId: organizationId,
      });
    }
    return Array.from(byOrganization.values()).sort((left, right) =>
      left.label.localeCompare(right.label)
    );
  }, [companyScopedHomeReferences]);

  const companyHomeScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byCompany = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedHomeReferences) {
      const companyId = toTrimmedString(reference.companyId);
      if (!companyId || byCompany.has(companyId)) {
        continue;
      }
      byCompany.set(companyId, {
        value: `company:${companyId}`,
        label: toTrimmedString(reference.companyName) || companyId,
        kind: 'company',
        scopeId: companyId,
      });
    }
    return Array.from(byCompany.values()).sort((left, right) =>
      left.label.localeCompare(right.label)
    );
  }, [companyScopedHomeReferences]);

  const homeScopeOptions = useMemo<HomeScopeOption[]>(
    () => [
      {
        value: HOME_RESOURCE_SCOPE_ALL_VALUE,
        label: 'View All',
        kind: 'all',
      },
      ...teamHomeScopeOptions,
      ...organizationHomeScopeOptions,
      ...companyHomeScopeOptions,
    ],
    [companyHomeScopeOptions, organizationHomeScopeOptions, teamHomeScopeOptions]
  );

  useEffect(() => {
    if (homeScopeOptions.some(option => option.value === selectedHomeScopeValue)) {
      return;
    }
    setSelectedHomeScopeValue(HOME_RESOURCE_SCOPE_ALL_VALUE);
  }, [homeScopeOptions, selectedHomeScopeValue]);

  const selectedHomeScope = useMemo<HomeScopeOption>(() => {
    const found = homeScopeOptions.find(option => option.value === selectedHomeScopeValue);
    if (found) {
      return found;
    }
    return {
      value: HOME_RESOURCE_SCOPE_ALL_VALUE,
      label: 'View All',
      kind: 'all',
    };
  }, [homeScopeOptions, selectedHomeScopeValue]);

  const scopeMatchesManagedSource = useCallback(
    (source: ManagedScopeSource | null | undefined): boolean => {
      if (selectedHomeScope.kind === 'all') {
        return true;
      }
      if (!source) {
        return false;
      }
      if (selectedHomeScope.kind === 'team') {
        return (
          normalizeScopeToken(source.teamId) === normalizeScopeToken(selectedHomeScope.scopeId)
        );
      }
      if (selectedHomeScope.kind === 'organization') {
        return (
          normalizeScopeToken(source.organizationId) ===
          normalizeScopeToken(selectedHomeScope.scopeId)
        );
      }
      return (
        normalizeScopeToken(source.companyId) === normalizeScopeToken(selectedHomeScope.scopeId)
      );
    },
    [selectedHomeScope]
  );

  const displayedAgents = useMemo<AgentSummary[]>(() => {
    if (selectedHomeScope.kind === 'all') {
      return agents;
    }
    return agents.filter(agent => {
      const record = agent as unknown as Record<string, unknown>;
      return scopeMatchesManagedSource(toManagedScopeSource(record.managedSource));
    });
  }, [agents, scopeMatchesManagedSource, selectedHomeScope.kind]);
  const rootAgentSummary = useMemo(
    () => agents.find(agent => agent.id === ROOT_AGENT_ID) ?? null,
    [agents]
  );
  const rootChatLandingAssistant = useMemo(
    () =>
      rootAgentSummary ??
      ({
        id: ROOT_AGENT_ID,
        name: ROOT_AGENT_NAME,
        shortDescription: ROOT_AGENT_TAGLINE,
        description: ROOT_AGENT_TAGLINE,
      } as AgentSummary),
    [rootAgentSummary]
  );
  const {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredChatLandingAglitId,
    selectedChatLandingAglit,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
    selectedChatLandingAgentExamplePhrases,
    selectedChatLandingAgentRotationExamplePhrases,
    chatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    chatLandingFeedTaskItems,
    chatLandingUseWorkspaceTaskRailOnly,
    chatLandingPersonalizeDialogOpen,
    setChatLandingPersonalizeDialogOpen,
    chatLandingRefreshingSuggestions,
    setChatLandingRefreshingSuggestions,
    chatLandingPersonalizationWasRunningRef,
    loadChatLandingFeed,
    chatLandingTitleLabel,
    chatLandingMobilePhotos,
    loadMoreChatLandingMobilePhotos,
    chatLandingBadgeTitle,
    chatLandingBadgeSubtitle,
    chatLandingDescription,
    canCycleWorkspaceAgents,
    cycleWorkspaceAgent,
  } = useMobileChatLandingSelection({
    agents,
    availableHomeReferences,
    rootChatLandingAssistant,
    rootAgentId: ROOT_AGENT_ID,
    rootAgentName: ROOT_AGENT_NAME,
    rootAgentTagline: ROOT_AGENT_TAGLINE,
    defaultChatLandingAglitId: DEFAULT_CHAT_LANDING_AGLIT_ID,
    selectedChatLandingAglitId,
    hasSession,
    resolveAgentTarget,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    setMountedChatTarget,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglitIdRef,
    chatLandingFeedRequestIdRef,
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    mergeHomePersonalizations,
    parseHomePersonalizationPayload,
    parseHomePersonalizationText,
    mobileMyraPersonalizationAgentId: MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
    homePersonalizationSessionId: HOME_PERSONALIZATION_SESSION_ID,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons: REMOTE_CREDENTIAL_RESET_REASONS,
    resetRemoteAccessCredentials,
    matchesAgentId,
    resolveMobileManagedAgentSource,
    referenceMatchesManagedSource,
    firstNonEmptyString,
  });
  const rotatingChatLandingExamplePhrase = useIntervalRotation(
    selectedChatLandingAgentRotationExamplePhrases,
    EXAMPLE_PHRASE_ROTATION_INTERVAL_MS
  );
  const chatLandingComposerPlaceholder = useMemo(() => {
    if (rotatingChatLandingExamplePhrase) {
      return buildTryPhraseLabel(
        'Try asking',
        rotatingChatLandingExamplePhrase,
        MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS
      );
    }
    return `Message ${selectedChatLandingAgentName}`;
  }, [rotatingChatLandingExamplePhrase, selectedChatLandingAgentName]);

  const chatLandingTheme = chatLandingPersonalization?.theme;
  const chatLandingThemeStyles = useMemo(() => {
    const scriptFontFamily = Platform.select({
      ios: 'Snell Roundhand',
      android: 'serif',
      default: DESKTOP_CHAT_TITLE_FONT_FAMILY,
    });
    const titleFontFamily = chatLandingTheme?.titleFontFamily
      ? chatLandingTheme.titleFontFamily
      : chatLandingTheme?.titleFont === 'script'
        ? scriptFontFamily
        : chatLandingTheme?.titleFont === 'sans'
          ? DESKTOP_BODY_FONT_FAMILY
          : DESKTOP_CHAT_TITLE_FONT_FAMILY;
    const bodyFontFamily = chatLandingTheme?.bodyFontFamily
      ? chatLandingTheme.bodyFontFamily
      : chatLandingTheme?.bodyFont === 'script'
        ? scriptFontFamily
        : chatLandingTheme?.bodyFont === 'sans'
          ? DESKTOP_TITLE_FONT_FAMILY
          : DESKTOP_BODY_FONT_FAMILY;

    const gradientColors: [string, string, string] =
      Array.isArray(chatLandingTheme?.buttonGradient) && chatLandingTheme.buttonGradient.length >= 3
        ? [
            chatLandingTheme.buttonGradient[0]!,
            chatLandingTheme.buttonGradient[1]!,
            chatLandingTheme.buttonGradient[2]!,
          ]
        : Array.isArray(chatLandingTheme?.accentGradient) &&
            chatLandingTheme.accentGradient.length >= 3
          ? [
              chatLandingTheme.accentGradient[0]!,
              chatLandingTheme.accentGradient[1]!,
              chatLandingTheme.accentGradient[2]!,
            ]
          : chatLandingTheme?.accentPreset === 'ocean-mint'
            ? ['#0f766e', '#0891b2', '#14b8a6']
            : chatLandingTheme?.accentPreset === 'sunrise'
              ? ['#ea580c', '#f43f5e', '#f59e0b']
              : ['#2563eb', '#3b82f6', '#38bdf8'];

    const heroBorderColor = chatLandingTheme?.borderColor
      ? chatLandingTheme.borderColor
      : chatLandingTheme?.composerBorderColor
        ? chatLandingTheme.composerBorderColor
        : chatLandingTheme?.tintPreset === 'emerald'
          ? 'rgba(45,212,191,0.32)'
          : chatLandingTheme?.tintPreset === 'rose'
            ? 'rgba(251,113,133,0.28)'
            : chatLandingTheme?.tintPreset === 'amber'
              ? 'rgba(251,191,36,0.3)'
              : 'rgba(96,165,250,0.28)';
    const heroBackgroundColor = chatLandingTheme?.surfaceTint
      ? chatLandingTheme.surfaceTint
      : chatLandingTheme?.composerBackground
        ? chatLandingTheme.composerBackground
        : chatLandingTheme?.tintPreset === 'emerald'
          ? 'rgba(6,78,59,0.22)'
          : chatLandingTheme?.tintPreset === 'rose'
            ? 'rgba(76,5,25,0.2)'
            : chatLandingTheme?.tintPreset === 'amber'
              ? 'rgba(120,53,15,0.22)'
              : 'rgba(30,41,59,0.24)';

    return {
      gradientColors,
      heroCard: {
        borderWidth: 1,
        borderColor: heroBorderColor,
        backgroundColor: heroBackgroundColor,
        borderRadius: 26,
        paddingVertical: 10,
        paddingHorizontal: 12,
      } as const,
      title: {
        fontFamily: titleFontFamily,
        letterSpacing:
          chatLandingTheme?.titleFontFamily || chatLandingTheme?.titleFont === 'script'
            ? 0.1
            : -0.6,
        ...(chatLandingTheme?.titleColor ? { color: chatLandingTheme.titleColor } : {}),
      } as const,
      subtitle: {
        fontFamily: bodyFontFamily,
        ...(chatLandingTheme?.subtitleColor ? { color: chatLandingTheme.subtitleColor } : {}),
      } as const,
      composer: {
        borderColor: chatLandingTheme?.composerBorderColor ?? heroBorderColor,
        backgroundColor: chatLandingTheme?.composerBackground ?? heroBackgroundColor,
      } as const,
    };
  }, [chatLandingTheme]);
  const scopedTasks = useMemo<TaskSummary[]>(() => {
    if (selectedHomeScope.kind === 'all') {
      return tasks;
    }

    const selectedWorkspaceScopeValue =
      buildHomeScopeValueForChatLandingAglit(selectedChatLandingAglit);
    const shouldApplyWorkspaceTaskFallback =
      selectedChatLandingAglit.kind === 'reference' &&
      selectedWorkspaceScopeValue === selectedHomeScopeValue;

    return tasks.filter(task => {
      const record = task as unknown as Record<string, unknown>;
      const managedSource = toManagedScopeSource(record.managedSource);
      if (scopeMatchesManagedSource(managedSource)) {
        return true;
      }
      if (!shouldApplyWorkspaceTaskFallback) {
        return false;
      }

      if (managedSource?.referenceId && managedSource.referenceId === selectedChatLandingAglit.id) {
        return true;
      }

      const taskAgentId = toTrimmedString(record.agentId);
      return Boolean(taskAgentId && matchesAgentId(selectedChatLandingAgentId, taskAgentId));
    });
  }, [
    scopeMatchesManagedSource,
    selectedChatLandingAgentId,
    selectedChatLandingAglit,
    selectedHomeScope.kind,
    selectedHomeScopeValue,
    tasks,
  ]);

  const scopedHomeWidgets = useMemo<MobileHomeWidgetItem[]>(() => {
    if (selectedHomeScope.kind === 'all') {
      return homeWidgets;
    }
    return homeWidgets.filter(widget =>
      scopeMatchesManagedSource(toManagedScopeSource(widget.managedSource))
    );
  }, [homeWidgets, scopeMatchesManagedSource, selectedHomeScope.kind]);

  const homeTasks = useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...scopedTasks].sort((a, b) => {
      const aRank = statusRank[a.status ?? ''] ?? 99;
      const bRank = statusRank[b.status ?? ''] ?? 99;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return (a.name ?? '').localeCompare(b.name ?? '');
    });
  }, [scopedTasks]);
  const chatLandingScopedTasks = useMemo<TaskSummary[]>(() => {
    return tasks.filter(task => {
      const record = task as unknown as Record<string, unknown>;
      const managedSource = toManagedScopeSource(record.managedSource);
      const taskAgentId = toTrimmedString(record.agentId);

      if (selectedChatLandingAglit.kind === 'default') {
        if (hasManagedScopeIdentity(managedSource)) {
          return false;
        }
        if (!taskAgentId) {
          return matchesChatLandingAglitScope(managedSource, selectedChatLandingAglit);
        }
        return (
          matchesAgentId(ROOT_AGENT_ID, taskAgentId) ||
          matchesAgentId(selectedChatLandingAgentId, taskAgentId)
        );
      }

      if (matchesChatLandingAglitScope(managedSource, selectedChatLandingAglit)) {
        return true;
      }

      return Boolean(taskAgentId && matchesAgentId(selectedChatLandingAgentId, taskAgentId));
    });
  }, [selectedChatLandingAgentId, selectedChatLandingAglit, tasks]);
  const chatLandingSortedTasks = useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...chatLandingScopedTasks].sort((a, b) => {
      const aRank = statusRank[a.status ?? ''] ?? 99;
      const bRank = statusRank[b.status ?? ''] ?? 99;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return (a.name ?? '').localeCompare(b.name ?? '');
    });
  }, [chatLandingScopedTasks]);

  const handleHomeScopeChange = useCallback(
    (value: string) => {
      if (!homeScopeOptions.some(option => option.value === value)) {
        return;
      }
      setSelectedHomeScopeValue(value);
    },
    [homeScopeOptions]
  );

  const {
    agentPages,
    sectionMaxWidth,
    agentCardWidth,
    agentPageWidth,
    agentsPagerRef,
    handleAgentsPagerMomentumEnd,
    buildCardSize,
    taskCardWidth,
    widgetCardWidth,
  } = useMobileHomeLayout({
    windowWidth,
    agentsPage,
    setAgentsPage,
    displayedAgents,
  });

  const homeResourceLoadersRef = useRef({
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
  });
  const lastHomeBootstrapKeyRef = useRef<string | null>(null);

  useEffect(() => {
    homeResourceLoadersRef.current = {
      loadAgents,
      loadChats,
      loadTasks,
      loadHomeReferences,
      loadHomeWidgets,
    };
  }, [loadAgents, loadChats, loadHomeReferences, loadHomeWidgets, loadTasks]);

  useEffect(() => {
    if (!hasSession) {
      setAgents([]);
      setChats([]);
      setTasks([]);
      setAvailableHomeReferences([]);
      setHomeWidgets([]);
      setAgentsPage(0);
      setTotalChatCount(0);
      setChatFetchLimit(CHAT_FETCH_LIMIT);
      setChatPage(0);
      lastHomeBootstrapKeyRef.current = null;
      return;
    }

    if (isRestoringSession) {
      return;
    }

    const bootstrapKey = `${activeRemoteDeviceId ?? activeRemoteDeviceIdRef.current ?? 'no-device'}`;
    if (lastHomeBootstrapKeyRef.current === bootstrapKey) {
      return;
    }
    lastHomeBootstrapKeyRef.current = bootstrapKey;

    const {
      loadAgents: runLoadAgents,
      loadChats: runLoadChats,
      loadTasks: runLoadTasks,
      loadHomeReferences: runLoadHomeReferences,
      loadHomeWidgets: runLoadHomeWidgets,
    } = homeResourceLoadersRef.current;

    void runLoadAgents();
    void runLoadChats(CHAT_FETCH_LIMIT, { reset: true });
    void runLoadTasks();
    void runLoadHomeReferences();
    void runLoadHomeWidgets();
  }, [activeRemoteDeviceId, hasSession, isRestoringSession]);

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    void loadRemoteDevices();
  }, [hasSession, accessTokenVersion, loadRemoteDevices]);

  const { requestTwoFactorChallenge, verifyTwoFactorCode } = useAnywhereAccessVerification({
    hasSession,
    showAnywhereAccessDialog,
    agentsError,
    chatsError,
    desktopUnreachable: DESKTOP_UNREACHABLE,
    connectionLost: CONNECTION_LOST,
    accessTokenRef,
    buildAuthHeaders,
    clientInstanceIdRef,
    clientInstanceStorageKey: CLIENT_INSTANCE_STORAGE_KEY,
    generateNonce,
    twoFactorFlowRef,
    twoFactorTargetDeviceIdRef,
    allowAnyDeviceForTwoFactorRef,
    autoTwoFactorRequestedRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    openedAnywhereAccessDialogRef,
    hadValidSessionRef,
    reconnectAttemptRef,
    reconnectTimeoutRef,
    sharedKeychainModule: SharedKeychainModule,
    pushTokenStorageKey: PUSH_TOKEN_STORAGE_KEY,
    userEmail,
    registerDeviceWithBackend,
    inferSigningAlgorithm,
    deriveAESKey,
    generateEd25519KeyPair,
    generateECDHKeyPair,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    twoFactorRequestTimeoutMs: TWO_FACTOR_REQUEST_TIMEOUT_MS,
    remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    chatFetchLimit: CHAT_FETCH_LIMIT,
    setShowAnywhereAccessDialog,
    setAgentsError,
    setChatsError,
    setRemoteDevices,
    setWebViewReloadKey,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    setTwoFactorDeviceLabel,
    setIsTwoFactorLoading,
    setIsTwoFactorVerifying,
    isTwoFactorLoading,
    twoFactorError,
    applyRemoteSessionForDevice,
    applyChallengeTargetFromPayload,
    buildDefaultDeviceLabel,
    persistRemoteSessionMap,
    pickPreferredRemoteDeviceId,
    logAppEvent,
    twoFactorChallenge,
    twoFactorCode,
    twoFactorDeviceLabel,
  });

  const { handleWebViewMessage } = useMobileChatWebViewBridge({
    chatWebViewRef,
    renderedChatTargetKey,
    notificationsEnabled,
    showAnywhereAccessDialog,
    allowAnyDeviceForTwoFactorRef,
    twoFactorFlowRef,
    autoTwoFactorRequestedRef,
    openedAnywhereAccessDialogRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    authRepairInProgressRef,
    reconnectTimeoutRef,
    hadValidSessionRef,
    reconnectAttemptRef,
    forceNewChallengeRef,
    handledSessionNotificationsRef,
    sharedKeychainModule: SharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    signRawWithKey,
    signRequestWithKey,
    requestCameraPermission,
    requestMicrophonePermission,
    syncRemoteSessionMapForActiveDevice,
    closeChatModal,
    logAppEvent,
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey,
    setChatReady,
    setShowAnywhereAccessDialog,
    setActiveChat,
    normalizeAgentIdForMatch,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    setNotificationsEnabled,
    setAgentsError,
    setChatsError,
    setWebViewReloadKey,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
    connectionLost: CONNECTION_LOST,
    maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS,
    reconnectBackoffMs: RECONNECT_BACKOFF_MS,
  });

  // Reset loading states when returning from chat modal to fix stuck indicators
  const prevActiveChatRef = useRef(activeChat);
  useEffect(() => {
    // Only reset when transitioning from chat open -> closed
    if (prevActiveChatRef.current && !activeChat) {
      setRefreshing(false);
      refreshingRef.current = false;
      setIsRestoringSession(false);
      setAgentsLoading(false);
      setChatsLoading(false);
    }
    prevActiveChatRef.current = activeChat;
  }, [activeChat]);

  const totalChatPages = useMemo(
    () => Math.max(1, Math.ceil(Math.max(chats.length, 1) / CHAT_PAGE_SIZE)),
    [chats.length]
  );

  useEffect(() => {
    if (chatFetchInFlightRef.current) {
      return;
    }
    const maxPageIndex = Math.max(0, totalChatPages - 1);
    setChatPage(prev => (prev > maxPageIndex ? maxPageIndex : prev));
  }, [totalChatPages]);

  const handlePullToRefresh = useCallback(async () => {
    if (!hasSession || isRestoringSession || refreshingRef.current) {
      return;
    }
    logAppEvent('pull_to_refresh_triggered');
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Refresh timeout')), 10000)
      );
      await Promise.race([
        Promise.all([
          loadAgents().catch(err => {
            console.warn('[handlePullToRefresh] loadAgents failed:', err);
          }),
          loadChats(chatFetchLimit).catch(err => {
            console.warn('[handlePullToRefresh] loadChats failed:', err);
          }),
          loadTasks().catch(err => {
            console.warn('[handlePullToRefresh] loadTasks failed:', err);
          }),
          loadHomeReferences().catch(err => {
            console.warn('[handlePullToRefresh] loadHomeReferences failed:', err);
          }),
          loadHomeWidgets().catch(err => {
            console.warn('[handlePullToRefresh] loadHomeWidgets failed:', err);
          }),
        ]),
        timeout,
      ]).catch(err => {
        console.warn('[handlePullToRefresh] timed out or failed:', err);
      });
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [
    chatFetchLimit,
    hasSession,
    isRestoringSession,
    loadAgents,
    loadChats,
    loadHomeReferences,
    loadHomeWidgets,
    loadTasks,
    logAppEvent,
  ]);

  const buildShortcuts = useMemo<BuildShortcut[]>(
    () => [
      {
        key: 'build-agents',
        title: t('builder.agents.title'),
        description: t('builder.agents.description'),
        icon: Bot,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_agents' });
          queueActiveChat(
            createRootAgentChatTarget(ROOT_AGENT_CONTEXT_IDS.agentBuilder, 'Agent Builder')
          );
        },
      },
      {
        key: 'build-tools',
        title: t('builder.tools.title'),
        description: t('builder.tools.description'),
        icon: Wrench,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_tools' });
          logAppEvent('tool_create_started', { source: 'shortcut' });
          queueActiveChat(
            createRootAgentChatTarget(ROOT_AGENT_CONTEXT_IDS.toolBuilder, 'Tool Builder')
          );
        },
      },
      {
        key: 'build-tasks',
        title: t('builder.tasks.title'),
        description: t('builder.tasks.description'),
        icon: CalendarClock,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_tasks' });
          queueActiveChat(
            createRootAgentChatTarget(ROOT_AGENT_CONTEXT_IDS.taskBuilder, 'Task Builder')
          );
        },
      },
      {
        key: 'build-browsers',
        title: t('builder.browsers.title'),
        description: t('builder.browsers.description'),
        icon: Globe,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_browsers' });
          queueActiveChat(
            createRootAgentChatTarget(
              ROOT_AGENT_CONTEXT_IDS.browserProfile,
              'Browser Profile Builder'
            )
          );
        },
      },
      {
        key: 'build-containers',
        title: t('builder.containers.title'),
        description: t('builder.containers.description'),
        icon: Container,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_containers' });
          queueActiveChat(
            createRootAgentChatTarget(
              ROOT_AGENT_CONTEXT_IDS.terminalProfile,
              'Terminal Profile Builder'
            )
          );
        },
      },
    ],
    [createRootAgentChatTarget, logAppEvent, queueActiveChat, t]
  );

  const homeBuildShortcuts = useMemo(() => {
    const shortcutsByKey = new Map(buildShortcuts.map(item => [item.key, item]));
    return PRIMARY_BUILD_SHORTCUT_KEYS.map(key => shortcutsByKey.get(key)).filter(
      (item): item is BuildShortcut => Boolean(item)
    );
  }, [buildShortcuts]);

  const unlinkedRemoteDevices = useMemo(
    () => remoteDevices.filter(device => !remoteSessionByDevice[device.deviceId]),
    [remoteDevices, remoteSessionByDevice]
  );
  const devicePickerDevices = useMemo(
    () => (devicePickerMode === 'add' ? unlinkedRemoteDevices : remoteDevices),
    [devicePickerMode, unlinkedRemoteDevices, remoteDevices]
  );
  const linkedDeviceIds = useMemo(() => {
    const linked: Record<string, boolean> = {};
    for (const deviceId of Object.keys(remoteSessionByDevice)) {
      linked[deviceId] = true;
    }
    return linked;
  }, [remoteSessionByDevice]);
  const canSwitchComputers = remoteDevices.length > 1;
  const activeRemoteDeviceName = useMemo(() => {
    const activeId = activeRemoteDeviceId?.trim();
    if (!activeId) {
      return null;
    }
    const activeDevice = remoteDevices.find(device => device.deviceId === activeId);
    const name = activeDevice?.deviceName?.trim();
    return name && name.length > 0 ? name : null;
  }, [activeRemoteDeviceId, remoteDevices]);
  const currentComputerName = useMemo(() => {
    const fallbackName = remoteDevices[0]?.deviceName?.trim();
    return (
      activeRemoteDeviceName ?? (fallbackName && fallbackName.length > 0 ? fallbackName : null)
    );
  }, [activeRemoteDeviceName, remoteDevices]);
  const hasPersistentComputerFooter =
    hasSession && (Boolean(currentComputerName) || canSwitchComputers);
  const agentsSectionTitle = t('home.agentsSection.title');
  const { deleteRemoteDevice, tryReuseServerSessionForDevice } =
    useMobileRemoteSessionDeviceActions({
      accessTokenRef,
      buildAuthHeaders,
      t,
      logAppEvent,
      setDeletingRemoteDeviceIds,
      apiBaseUrl: API_BASE_URL,
      remoteDevicesRef,
      setRemoteDevices,
      remoteSessionByDeviceRef,
      persistRemoteSessionMap,
      pinnedRemoteDeviceIdRef,
      activeRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      loadAgents,
      loadChats,
      loadTasks,
      loadHomeReferences,
      loadHomeWidgets,
      setTasks,
      setAvailableHomeReferences,
      setHomeWidgets,
      chatFetchLimit: CHAT_FETCH_LIMIT,
      clientInstanceIdRef,
      generateNonce,
      clientInstanceStorageKey: CLIENT_INSTANCE_STORAGE_KEY,
      getSigningHeaders,
      remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
      applyChallengeTargetFromPayload,
      encryptionKeysRef,
      remoteSessionTokenRef,
    });

  const { handleDevicePickerPress, handleDevicePickerDelete } = useMobileRemoteDevicePickerHandlers(
    {
      setShowDevicePicker,
      logAppEvent,
      devicePickerMode,
      suppressAutoTwoFactorDialogRef,
      tryReuseServerSessionForDevice,
      setAgentsError,
      setChatsError,
      openTwoFactorDialogForDevice,
      pinnedRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      deleteRemoteDevice,
    }
  );

  const handleOpenHomeWidgetLink = useCallback((url: string) => {
    const resolved = toAbsoluteUrl(url);
    if (!resolved) {
      return;
    }
    void Linking.openURL(resolved).catch(error => {
      console.warn('[home-widgets] Failed to open widget link:', error);
    });
  }, []);

  const computerMetricCards = useMemo(
    () => [
      {
        key: 'cpu',
        title: 'CPU',
        icon: Cpu,
        total: formatMetricPercent(computerMetrics?.system.cpuPercent),
        aglit: formatMetricPercent(computerMetrics?.aglit.cpuPercent),
      },
      {
        key: 'memory',
        title: 'Memory',
        icon: Server,
        total:
          typeof computerMetrics?.system.memoryUsedBytes === 'number' &&
          typeof computerMetrics?.system.memoryTotalBytes === 'number'
            ? `${formatMetricBytes(computerMetrics.system.memoryUsedBytes)} / ${formatMetricBytes(
                computerMetrics.system.memoryTotalBytes
              )}`
            : '--',
        aglit: formatMetricBytes(computerMetrics?.aglit.memoryUsedBytes),
      },
      {
        key: 'disk',
        title: 'Disk',
        icon: HardDrive,
        total:
          typeof computerMetrics?.system.diskUsedBytes === 'number' &&
          typeof computerMetrics?.system.diskTotalBytes === 'number'
            ? `${formatMetricBytes(computerMetrics.system.diskUsedBytes)} / ${formatMetricBytes(
                computerMetrics.system.diskTotalBytes
              )}`
            : '--',
        aglit: formatMetricBytes(computerMetrics?.aglit.diskUsedBytes),
      },
    ],
    [computerMetrics]
  );

  const assistantPulseScale = useMemo(
    () =>
      assistantPulse.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 1.08],
      }),
    [assistantPulse]
  );

  const paginatedChats = useMemo(() => {
    if (chats.length === 0) {
      return [];
    }
    const start = chatPage * CHAT_PAGE_SIZE;
    return chats.slice(start, start + CHAT_PAGE_SIZE);
  }, [chats, chatPage]);
  const chatRangeStart = paginatedChats.length === 0 ? 0 : chatPage * CHAT_PAGE_SIZE + 1;
  const chatRangeEnd =
    paginatedChats.length === 0 ? 0 : chatPage * CHAT_PAGE_SIZE + paginatedChats.length;
  const isOnFirstChatPage = chatPage === 0;
  const hasMoreChatsAvailable = useMemo(() => {
    if (totalChatCount > 0) {
      return chats.length < totalChatCount;
    }
    return chats.length >= chatFetchLimit;
  }, [chatFetchLimit, chats.length, totalChatCount]);
  const reachedLastLoadedChatPage = chatPage >= totalChatPages - 1 || paginatedChats.length === 0;
  const isOnLastChatPage = reachedLastLoadedChatPage && !hasMoreChatsAvailable;

  useEffect(() => {
    chatPreviewImageCacheRef.current = {};
    setChatPreviewImageBySessionId({});
  }, [accessTokenVersion, remoteSessionCookieResetKey, activeRemoteDeviceId]);

  useEffect(() => {
    let cancelled = false;
    const visibleChats = chats.slice(0, Math.min(Math.max(chatFetchLimit, CHAT_FETCH_LIMIT), 8));
    if (visibleChats.length === 0) {
      setChatPreviewImageBySessionId({});
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      previewDebug('recent chats preview-image batch start', {
        visibleChats: visibleChats.length,
        chatFetchLimit,
      });
      const updates = await Promise.all(
        visibleChats.map(async conversation => {
          const recentPreviewFramePath = resolveConversationPreviewFramePath(conversation);
          if (!isRenderableRecentPreviewFramePath(recentPreviewFramePath)) {
            return {
              sessionId: conversation.id,
              dataUrl: null as string | null,
              framePath: recentPreviewFramePath,
              previewImageUrl: null as string | null,
            };
          }
          const previewImageUrl = toMobileSessionPreviewUrl(recentPreviewFramePath);
          if (!previewImageUrl) {
            return {
              sessionId: conversation.id,
              dataUrl: null as string | null,
              framePath: recentPreviewFramePath,
              previewImageUrl: null as string | null,
            };
          }

          const cached = chatPreviewImageCacheRef.current[previewImageUrl];
          if (cached) {
            return {
              sessionId: conversation.id,
              dataUrl: cached,
              framePath: recentPreviewFramePath,
              previewImageUrl,
              source: 'cache' as const,
            };
          }

          const fetched = await fetchChatPreviewDataUrl(previewImageUrl);
          if (fetched) {
            chatPreviewImageCacheRef.current[previewImageUrl] = fetched;
          }
          return {
            sessionId: conversation.id,
            dataUrl: fetched,
            framePath: recentPreviewFramePath,
            previewImageUrl,
            source: 'network' as const,
          };
        })
      );

      if (cancelled) {
        return;
      }

      const nextBySessionId: Record<string, string> = {};
      for (const update of updates) {
        if (update.dataUrl) {
          nextBySessionId[update.sessionId] = update.dataUrl;
        }
      }
      const missingPreviewUpdates = updates
        .filter(update => !update.dataUrl)
        .slice(0, 12)
        .map(update => ({
          sessionId: update.sessionId,
          framePath: update.framePath,
          previewImageUrl: update.previewImageUrl,
        }));
      previewDebug('recent chats preview-image batch done', {
        visibleChats: visibleChats.length,
        resolvedImages: Object.keys(nextBySessionId).length,
        missingImages: updates.length - Object.keys(nextBySessionId).length,
        missingSamples: missingPreviewUpdates,
      });
      setChatPreviewImageBySessionId(nextBySessionId);
    })();

    return () => {
      cancelled = true;
    };
  }, [chats, chatFetchLimit, fetchChatPreviewDataUrl, previewDebug]);

  const {
    ensureRemoteSessionForDevice,
    openAgentChat,
    openChatLandingAgent,
    handleSubmitChatLanding,
    openConversationChat,
    handleOpenApproval,
  } = useMobileChatOpeners({
    remoteSessionByDeviceRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    persistRemoteSessionMap,
    resolveAgentTarget,
    openTwoFactorDialogForDevice,
    logAppEvent,
    queueActiveChat,
    rootAgentId: ROOT_AGENT_ID,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
    chatLandingSubmitting,
    chatLandingDraft,
    setChatLandingSubmitting,
    setChatLandingDraft,
    executeChatTool,
    firstNonEmptyString,
    buildOptimisticSessionSnapshot,
    t,
    chats,
    setShowApprovalDialog,
  });
  const chatLandingTaskItems = useMemo<MobileChatLandingTaskItem[]>(() => {
    const itemsById = new Map<string, MobileChatLandingTaskItem>();

    for (const task of chatLandingFeedTaskItems) {
      itemsById.set(`task-${task.id}`, {
        id: `task-${task.id}`,
        title:
          typeof task.title === 'string' && task.title.trim().length > 0
            ? task.title.trim()
            : t('mobileApp.tasks.untitledTask'),
        description: task.description,
        icon: ClipboardCheck as LucideIcon,
        imageUrl: resolveChatLandingRenderableAssetUrl(task.imageUrl),
        thumbUrl: resolveChatLandingRenderableAssetUrl(task.imageUrl),
        isPersonalized: task.isPersonalized === true,
        onPress: () => {
          const matchedTask = chatLandingSortedTasks.find(candidate => candidate.id === task.id);
          if (matchedTask) {
            void runTaskFromHome(matchedTask);
          }
        },
      });
    }

    for (const task of chatLandingSortedTasks) {
      if (itemsById.has(`task-${task.id}`)) {
        continue;
      }
      const taskRecord = task as unknown as Record<string, unknown>;
      const preview = extractTaskPreviewMetadata(taskRecord);
      const taskName =
        typeof task.name === 'string' && task.name.trim().length > 0
          ? task.name.trim()
          : preview.title || t('mobileApp.tasks.untitledTask');
      const previewImageUrl = firstNonEmptyString(
        preview.imageUrl,
        typeof taskRecord.imageUrl === 'string' ? taskRecord.imageUrl : null
      );
      itemsById.set(`task-${task.id}`, {
        id: `task-${task.id}`,
        title: taskName,
        description: preview.subtitle || task.description,
        icon: ClipboardCheck as LucideIcon,
        imageUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        thumbUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        isPersonalized: false,
        onPress: () => {
          void runTaskFromHome(task);
        },
      });
    }

    return Array.from(itemsById.values());
  }, [
    chatLandingFeedTaskItems,
    chatLandingSortedTasks,
    resolveChatLandingRenderableAssetUrl,
    runTaskFromHome,
    t,
  ]);
  const resolvedChatLandingPersonalization = useMemo<HomePersonalization | null>(() => {
    if (!chatLandingPersonalization) {
      return null;
    }

    return {
      ...chatLandingPersonalization,
      backgrounds: (chatLandingPersonalization.backgrounds ?? [])
        .map((background: HomeBackgroundPersonalization) => ({
          ...background,
          assetUrl: resolveChatLandingRenderableAssetUrl(background.assetUrl) ?? '',
          thumbnailAssetUrl: resolveChatLandingRenderableAssetUrl(background.thumbnailAssetUrl),
          originalPhotoAssetUrl: resolveChatLandingRenderableAssetUrl(
            background.originalPhotoAssetUrl
          ),
        }))
        .filter(
          (background: HomeBackgroundPersonalization) => background.assetUrl.trim().length > 0
        ),
      music: (chatLandingPersonalization.music ?? []).map((track: HomeMusicPersonalization) => ({
        ...track,
        assetUrl: resolveChatLandingRenderableAssetUrl(track.assetUrl),
        filePath: resolveChatLandingRenderableAssetUrl(track.filePath) ?? track.filePath,
        albumArtAssetUrl: resolveChatLandingRenderableAssetUrl(track.albumArtAssetUrl),
        albumArtUrl: resolveChatLandingRenderableAssetUrl(track.albumArtUrl),
        originalAudioAssetUrl: resolveChatLandingRenderableAssetUrl(track.originalAudioAssetUrl),
        originalAudioFilePath:
          resolveChatLandingRenderableAssetUrl(track.originalAudioFilePath) ??
          track.originalAudioFilePath,
      })),
    };
  }, [chatLandingPersonalization, resolveChatLandingRenderableAssetUrl]);
  const resolvedChatLandingBackgroundPersonalization = useMobileChatLandingBackgroundSelection({
    chatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    selectedChatLandingAglitKind: selectedChatLandingAglit.kind,
    resolveChatLandingRenderableAssetUrl,
  });
  const handleSelectChatLandingSuggestionMessage = useCallback(
    (message: string) => {
      const providerOverride = resolveProviderOverrideFromPhrase(message);
      void handleSubmitChatLanding(
        message,
        providerOverride ? { provider: providerOverride } : undefined
      );
    },
    [handleSubmitChatLanding]
  );
  const chatLandingExamplePhraseSuggestionItems = useMemo<MobileChatLandingSuggestionItem[]>(() => {
    const basePhrases = selectedChatLandingAgentExamplePhrases.slice(
      0,
      MAX_AGENT_EXAMPLE_PHRASE_RAIL_ITEMS
    );
    const seen = new Set(basePhrases.map(phrase => phrase.trim().toLowerCase()));
    const extraProviderPhrases = selectedChatLandingAgentExamplePhrases
      .slice(MAX_AGENT_EXAMPLE_PHRASE_RAIL_ITEMS)
      .filter(phrase => {
        const normalized = phrase.trim().toLowerCase();
        if (!normalized || seen.has(normalized)) {
          return false;
        }
        if (!resolveProviderOverrideFromPhrase(phrase)) {
          return false;
        }
        seen.add(normalized);
        return true;
      });
    const phrases = [...basePhrases, ...extraProviderPhrases];
    return phrases.map((phrase, index) => {
      const providerOverride = resolveProviderOverrideFromPhrase(phrase);
      return {
        id: `chat-landing-example-phrase-${selectedChatLandingAgentId}-${index}`,
        title: buildTryPhraseLabel('Try saying', phrase, MAX_RAIL_EXAMPLE_PHRASE_CHARS),
        icon: (providerOverride ? Terminal : MessageSquare) as LucideIcon,
        compact: true,
        variant: 'compact' as const,
        onPress: () => {
          handleSelectChatLandingSuggestionMessage(phrase);
        },
      };
    });
  }, [
    handleSelectChatLandingSuggestionMessage,
    selectedChatLandingAgentExamplePhrases,
    selectedChatLandingAgentId,
  ]);
  const {
    suggestionItems: chatLandingSuggestionItems,
    appendSuggestionBatch: appendChatLandingSuggestionBatch,
    refreshSuggestions: refreshChatLandingSuggestions,
  } = useChatLandingSuggestions({
    personalization: resolvedChatLandingPersonalization,
    photos: chatLandingMobilePhotos,
    taskItems: chatLandingUseWorkspaceTaskRailOnly ? chatLandingTaskItems : [],
    useWorkspaceTaskRailOnly: chatLandingUseWorkspaceTaskRailOnly,
    onSelectMessage: handleSelectChatLandingSuggestionMessage,
    onRequestMorePhotos: loadMoreChatLandingMobilePhotos,
  });
  const {
    pageBackgroundSource: chatLandingPageBackgroundSource,
    pageBackgroundKey: chatLandingPageBackgroundKey,
    pageBackgroundMediaType: chatLandingPageBackgroundMediaType,
    pageBackgroundVideoUri: chatLandingPageBackgroundVideoUri,
    isPageBackgroundLoading: chatLandingPageBackgroundLoading,
    activeBackgroundDetails: chatLandingActiveBackgroundDetails,
    primaryMusicPreview: chatLandingPrimaryMusicPreview,
    musicPreviews: chatLandingMusicPreviews,
    renderableSuggestionItems: renderableChatLandingSuggestionItems,
  } = useMobileChatLandingMediaAssets({
    personalization: resolvedChatLandingBackgroundPersonalization,
    devicePhotos: chatLandingMobilePhotos,
    suggestionItems: chatLandingSuggestionItems,
    hasSession,
    rotateIntervalMs: MOBILE_HOME_BACKGROUND_ROTATE_INTERVAL_MS,
    previewImageHeaders: chatLandingPreviewImageHeaders,
    fetchChatPreviewDataUrl,
    resolveProtectedAssetCacheKey: resolveChatLandingProtectedAssetCacheKey,
    isProtectedSessionAssetUrl,
    firstNonEmptyString,
  });
  const chatLandingDisplayedSuggestionItems = useMemo<MobileChatLandingSuggestionItem[]>(() => {
    if (chatLandingExamplePhraseSuggestionItems.length === 0) {
      return renderableChatLandingSuggestionItems;
    }
    return shuffleItems([
      ...renderableChatLandingSuggestionItems,
      ...chatLandingExamplePhraseSuggestionItems,
    ]);
  }, [chatLandingExamplePhraseSuggestionItems, renderableChatLandingSuggestionItems]);
  const hasActiveChatLandingPersonalizationRun = useMemo(
    () =>
      Array.from(activeSessions.values()).some(
        session => session.agentId === MOBILE_MYRA_PERSONALIZATION_AGENT_ID
      ),
    [activeSessions]
  );
  const handleShuffleChatLandingSuggestions = useCallback(() => {
    if (chatLandingRefreshingSuggestions || chatLandingUseWorkspaceTaskRailOnly) {
      return;
    }
    setChatLandingRefreshingSuggestions(true);
    requestAnimationFrame(() => {
      try {
        refreshChatLandingSuggestions();
      } finally {
        setChatLandingRefreshingSuggestions(false);
      }
    });
  }, [
    chatLandingRefreshingSuggestions,
    chatLandingUseWorkspaceTaskRailOnly,
    refreshChatLandingSuggestions,
  ]);
  const handlePersonalizeChatLandingSuggestions = useCallback(async () => {
    if (chatLandingRefreshingSuggestions || hasActiveChatLandingPersonalizationRun) {
      return;
    }
    setChatLandingPersonalizeDialogOpen(false);
    setChatLandingRefreshingSuggestions(true);
    try {
      await runMobilePersonalizationRefresh(executeTaskTool, selectedChatLandingAgentId);
      Alert.alert('Personalization started', 'Refreshing personalized backgrounds and music now.');
    } catch (error) {
      console.warn('Failed to start mobile personalization refresh', error);
      Alert.alert(
        'Unable to personalize suggestions',
        error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
      );
    } finally {
      setChatLandingRefreshingSuggestions(false);
    }
  }, [
    chatLandingRefreshingSuggestions,
    executeTaskTool,
    hasActiveChatLandingPersonalizationRun,
    selectedChatLandingAgentId,
    t,
  ]);
  useEffect(() => {
    if (!hasLoadedChatLandingWorkspacePreferenceRef.current) {
      return;
    }
    const hasSelectedOption = chatLandingAglitOptions.some(
      option => option.id === selectedChatLandingAglitId
    );
    const preferredOption =
      chatLandingAglitOptions.find(option => option.id === preferredChatLandingAglitId) ?? null;
    if (!hasSelectedOption) {
      hasUserSelectedChatLandingAglitRef.current = false;
      setSelectedChatLandingAglitId(preferredChatLandingAglitId);
      if (preferredOption) {
        setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(preferredOption));
      }
    }
  }, [chatLandingAglitOptions, preferredChatLandingAglitId, selectedChatLandingAglitId]);

  useEffect(() => {
    if (!hasSession || !hasActiveChatLandingPersonalizationRun) {
      if (chatLandingPersonalizationWasRunningRef.current) {
        chatLandingPersonalizationWasRunningRef.current = false;
        void loadChatLandingFeed(
          selectedChatLandingAgentId,
          selectedChatLandingAglit.kind === 'reference' ? selectedChatLandingAglit.id : null
        );
      }
      return;
    }
    chatLandingPersonalizationWasRunningRef.current = true;
    const interval = setInterval(() => {
      void loadChatLandingFeed(
        selectedChatLandingAgentId,
        selectedChatLandingAglit.kind === 'reference' ? selectedChatLandingAglit.id : null
      );
    }, 12000);
    return () => clearInterval(interval);
  }, [
    hasActiveChatLandingPersonalizationRun,
    hasSession,
    loadChatLandingFeed,
    selectedChatLandingAgentId,
    selectedChatLandingAglit.id,
    selectedChatLandingAglit.kind,
  ]);

  useEffect(() => {
    if (selectedMainSection === 'chat') {
      return;
    }
    setShowChatLandingAglitPicker(false);
    setChatLandingPickerTab('workspaces');
  }, [selectedMainSection]);
  const chatLandingPickerSections = useMemo(
    () =>
      chatLandingAglitSections.map(section => ({
        key: section.key,
        label: section.label,
        options: section.options.map(option => ({
          id: option.id,
          title: option.scopeLabel ?? 'Personal',
          subtitle: option.primaryLabel ?? option.label,
          kind: option.kind,
          logoSource: (() => {
            const uri = resolveChatLandingWorkspaceLogoUri(
              option,
              REMOTE_ACCESS_API_URL,
              activeRemoteDeviceId,
              appendRemoteAccessDeviceId
            );
            if (!uri) {
              return null;
            }
            return {
              uri,
              headers: chatLandingPreviewImageHeaders,
            } as ImageSourcePropType;
          })(),
        })),
      })),
    [
      activeRemoteDeviceId,
      appendRemoteAccessDeviceId,
      chatLandingAglitSections,
      chatLandingPreviewImageHeaders,
      REMOTE_ACCESS_API_URL,
    ]
  );
  const chatLandingTopBarLogoUri = useMemo(
    () =>
      resolveChatLandingWorkspaceLogoUri(
        selectedChatLandingAglit,
        REMOTE_ACCESS_API_URL,
        activeRemoteDeviceId,
        appendRemoteAccessDeviceId
      ),
    [
      activeRemoteDeviceId,
      appendRemoteAccessDeviceId,
      REMOTE_ACCESS_API_URL,
      selectedChatLandingAglit,
    ]
  );
  const chatLandingTopBarLogoSource = useMemo<ImageSourcePropType>(() => {
    if (!chatLandingTopBarLogoUri) {
      return require('./assets/icon-trimmed.png');
    }
    return {
      uri: chatLandingTopBarLogoUri,
      headers: chatLandingPreviewImageHeaders,
    };
  }, [chatLandingPreviewImageHeaders, chatLandingTopBarLogoUri]);
  const handleSelectChatLandingAglit = useCallback(
    (id: string) => {
      const option = chatLandingAglitOptions.find(candidate => candidate.id === id);
      if (!option) {
        return;
      }
      hasUserSelectedChatLandingAglitRef.current = true;
      setSelectedChatLandingAglitId(option.id);
      setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(option));
      setShowChatLandingAglitPicker(false);
    },
    [chatLandingAglitOptions]
  );
  const openWorkspaceComputerPicker = useCallback((tab: 'workspaces' | 'computers') => {
    setDevicePickerMode('switch');
    setShowDevicePicker(false);
    setChatLandingPickerTab(tab);
    setShowChatLandingAglitPicker(true);
  }, []);

  const handleChatPagePrev = useCallback(() => {
    setChatPage(prev => Math.max(0, prev - 1));
    logAppEvent('chat_page_changed', { direction: 'prev' });
  }, [logAppEvent]);

  const handleChatPageNext = useCallback(() => {
    const maxLoadedPage = Math.max(0, totalChatPages - 1);
    if (!hasMoreChatsAvailable && chatPage >= maxLoadedPage) {
      return;
    }

    const nextPage = chatPage + 1;
    const itemsNeededForNextPage = (nextPage + 1) * CHAT_PAGE_SIZE;

    if (
      hasMoreChatsAvailable &&
      !chatFetchInFlightRef.current &&
      itemsNeededForNextPage > chats.length
    ) {
      const nextLimit =
        totalChatCount > 0
          ? Math.min(
              totalChatCount,
              Math.max(itemsNeededForNextPage, chatFetchLimit + CHAT_FETCH_STEP)
            )
          : Math.max(itemsNeededForNextPage, chatFetchLimit + CHAT_FETCH_STEP);
      void loadChats(nextLimit, { incremental: true });
    }

    setChatPage(nextPage);
    logAppEvent('chat_page_changed', { direction: 'next' });
  }, [
    chatFetchInFlightRef,
    chatFetchLimit,
    chatPage,
    chats.length,
    hasMoreChatsAvailable,
    loadChats,
    logAppEvent,
    totalChatCount,
    totalChatPages,
  ]);

  // Infinite scroll handler for chat list
  const handleChatListEndReached = useCallback(() => {
    if (!hasMoreChatsAvailable || chatFetchInFlightRef.current || isLoadingMoreChats) {
      return;
    }
    const nextLimit = chatFetchLimit + CHAT_FETCH_STEP;
    logAppEvent('chat_list_load_more', { next_limit: nextLimit });
    void loadChats(nextLimit, { incremental: true });
  }, [chatFetchLimit, hasMoreChatsAvailable, isLoadingMoreChats, loadChats, logAppEvent]);

  const handlePrivacyPress = useCallback(() => {
    logAppEvent('policy_opened', { policy_type: 'privacy' });
    setInfoModal({
      title: 'Privacy Policy',
      url: `${CHAT_HOST_URL}/privacy?client=mobile`,
    });
  }, [logAppEvent]);

  const handleTermsPress = useCallback(() => {
    logAppEvent('policy_opened', { policy_type: 'terms' });
    setInfoModal({
      title: 'Terms of Service',
      url: `${CHAT_HOST_URL}/terms?client=mobile`,
    });
  }, [logAppEvent]);

  const handleSocialLinkPress = useCallback(
    (key: string, url: string) => {
      logAppEvent('social_link_opened', { link_key: key, surface: 'account_drawer' });
      void Linking.openURL(url).catch(error => {
        console.warn('[social] Failed to open URL:', url, error);
        logAppEvent('social_link_failed', {
          link_key: key,
          surface: 'account_drawer',
          reason: error instanceof Error ? error.name : 'unknown',
        });
      });
    },
    [logAppEvent]
  );

  const renderNavigationDrawer = () => {
    const isTabletDevice = isTablet();
    const drawerWidth = Math.min(
      windowWidth * (isTabletDevice ? 0.5 : 0.88),
      isTabletDevice ? 420 : 360
    );
    return (
      <MobileNavigationDrawer
        visible={showNavDrawer}
        onClose={closeNavDrawer}
        drawerWidth={drawerWidth}
        styles={styles}
        showSearchResults={showSearchResults}
        chatsLoading={chatsLoading}
        chatsError={chatsError}
        chats={chats}
        chatPreviewImageBySessionId={chatPreviewImageBySessionId}
        onEndReached={handleChatListEndReached}
        selectedMainSection={selectedMainSection}
        onSelectMainSection={handleSelectMainSection}
        t={t}
        searchQuery={searchQuery}
        onSearchChange={handleSearchChange}
        onClearSearch={clearSearch}
        isSearching={isSearching}
        isLoadingMoreChats={isLoadingMoreChats}
        activeSessions={activeSessions}
        resolveConversationPreviewFramePath={resolveConversationPreviewFramePath}
        resolveConversationPreviewParts={resolveConversationPreviewParts}
        stripPastedTags={stripPastedTags}
        firstNonEmptyString={firstNonEmptyString}
        formatToolExecutionCount={formatToolExecutionCount}
        resolveConversationToolExecutionCount={resolveConversationToolExecutionCount}
        formatRelativeTime={formatRelativeTime}
        previewDebug={previewDebug}
        onOpenConversationChat={openConversationChat}
        searchResults={searchResults}
        onOpenSearchResult={(result: ConversationSearchResult) => {
          const lastActivityValue =
            typeof result.lastActivity === 'string'
              ? result.lastActivity
              : new Date(result.lastActivity as any).toISOString();
          const summary: ConversationSummary = {
            id: result.sessionId,
            agentId: result.agentId,
            agentName: result.agentId,
            title: result.title,
            lastActivity: lastActivityValue,
            messageCount: 0,
            preview: stripPastedTags(result.snippet.replace(/<\/?mark>/g, '')),
            toolExecutionCount: 0,
            hasErrors: false,
          };
          openConversationChat(summary, 'search');
          clearSearch();
        }}
        onReconnect={() => {
          if (
            chatsError === DEVICE_SETUP_REQUIRED ||
            chatsError === DESKTOP_UNREACHABLE ||
            chatsError === CONNECTION_LOST
          ) {
            openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
          }
        }}
        deviceSetupRequiredReason={DEVICE_SETUP_REQUIRED}
        desktopUnreachableReason={DESKTOP_UNREACHABLE}
        connectionLostReason={CONNECTION_LOST}
      />
    );
  };

  const {
    handleCloseAnywhereAccessDialog,
    handleRetryAnywhereAccessDialog,
    handleReconnectAnywhereAccessDialog,
  } = useAnywhereAccessDialogHandlers({
    setShowAnywhereAccessDialog,
    openedAnywhereAccessDialogRef,
    suppressAutoTwoFactorDialogRef,
    allowAnyDeviceForTwoFactorRef,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    setAgentsError,
    setChatsError,
    loadAgents,
    loadChats,
    reconnectAttemptRef,
    hadValidSessionRef,
    forceNewChallengeRef,
  });

  // Render chat as overlay instead of Modal to avoid iOS orientation issues
  const renderChatOverlay = () => {
    return (
      <MobileChatOverlay
        renderedChatTarget={renderedChatTarget}
        chatSource={chatSource}
        activeChat={activeChat}
        chatReady={chatReady}
        appLifecycleState={appLifecycleState}
        styles={styles}
        chatViewportWidth={chatViewportWidth}
        windowHeight={windowHeight}
        chatViewportHeight={chatViewportHeight}
        webViewReloadKey={webViewReloadKey}
        chatWebViewRef={chatWebViewRef}
        webViewBridgeScript={webViewBridgeScript}
        renderedChatTargetKey={renderedChatTargetKey}
        shouldInterceptWebBackNavigation={shouldInterceptWebBackNavigation}
        onCloseChatModal={closeChatModal}
        onHandleWebViewMessage={handleWebViewMessage}
        onHandleTransientWebViewError={handleTransientWebViewError}
        onSetLoadedChatTargetKey={setLoadedChatTargetKey}
        onSetChatReady={setChatReady}
        webViewRetryTimeoutRef={webViewRetryTimeoutRef}
        chatTransitionStartedAtRef={chatTransitionStartedAtRef}
        renderChatLoadingScreen={renderChatLoadingScreen}
      />
    );
  };

  const [didRequestChatPermissions, setDidRequestChatPermissions] = useState(false);

  useEffect(() => {
    if (!activeChatTargetKey) {
      setChatReady(false);
      return;
    }
    const activeChatHasInitialSnapshot =
      Boolean(activeChat?.initialSessionSnapshot) &&
      ((activeChat?.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
        (activeChat?.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
    if (activeChatHasInitialSnapshot) {
      if (loadedChatTargetKey !== activeChatTargetKey) {
        setChatReady(false);
      }
      return;
    }
    setChatReady(loadedChatTargetKey === activeChatTargetKey);
  }, [activeChat, activeChatTargetKey, loadedChatTargetKey]);

  useEffect(() => {
    if (activeChat || !warmingChatTarget) {
      return;
    }
    const warmingTargetKey = buildChatTargetCacheKey(warmingChatTarget, activeRemoteDeviceId);
    if (!warmingTargetKey || loadedChatTargetKey !== warmingTargetKey) {
      return;
    }
    openBuilderChat(warmingChatTarget);
  }, [activeChat, activeRemoteDeviceId, loadedChatTargetKey, openBuilderChat, warmingChatTarget]);

  useEffect(() => {
    if (!activeChat || Platform.OS !== 'android' || didRequestChatPermissions) {
      return;
    }
    setDidRequestChatPermissions(true);
    Promise.all([requestMicrophonePermission(), requestCameraPermission()]).then(
      ([micGranted, cameraGranted]) => {
        if (!micGranted) {
          console.warn('[permissions] Microphone permission denied for WebView');
        }
        if (!cameraGranted) {
          console.warn('[permissions] Camera permission denied for WebView');
        }
      }
    );
  }, [activeChat, didRequestChatPermissions]);

  useEffect(() => {
    if (chatReady) {
      return;
    }
    const timer = setTimeout(() => {
      setChatReady(true);
    }, 15000);
    return () => clearTimeout(timer);
  }, [chatReady]);

  const unauthenticatedContent = (
    <MobileUnauthenticatedHero
      styles={styles}
      titlePrefix={t('webApp.marketing.hero.titlePrefix')}
      computerLabel={t('mobileApp.hero.computer')}
      workForYouLabel={t('mobileApp.hero.workForYou')}
      withLucasLabel={t('mobileApp.hero.withLucas')}
      subtitle={t('mobileApp.hero.anythingAnywhereAnytime')}
      requirementNote={DESKTOP_REQUIREMENT_COPY}
      authError={authError}
      isSigningIn={isSigningIn}
      isAppleAuthAvailable={isAppleAuthAvailable}
      onSignIn={handleSignIn}
      onXSignIn={handleXSignIn}
      onFacebookSignIn={handleFacebookSignIn}
      onAppleSignIn={handleAppleSignIn}
      onOpenTerms={handleTermsPress}
      onOpenPrivacy={handlePrivacyPress}
      termsLabel={t('settings.terms')}
      privacyLabel={t('settings.privacy')}
      googleLabel={t('common.auth.signInWithGoogle')}
      xLabel="Continue with X"
      facebookLabel="Continue with Facebook"
      appleLabel={t('common.auth.signInWithApple')}
      copyrightLabel={t('webApp.footer.copyright', {
        year: new Date().getFullYear(),
      })}
      logoBadge={<LogoBadge variant="hero" />}
    />
  );

  const mainPageContent =
    selectedMainSection === 'chat' ? (
      <MobileNewChatPage
        styles={styles}
        sectionMaxWidth={sectionMaxWidth}
        windowHeight={windowHeight}
        title={chatLandingTitleLabel}
        description={chatLandingDescription}
        canCycleAgents={canCycleWorkspaceAgents}
        onSelectPreviousAgent={() => cycleWorkspaceAgent(-1)}
        onSelectNextAgent={() => cycleWorkspaceAgent(1)}
        themeStyles={chatLandingThemeStyles}
        draft={chatLandingDraft}
        onDraftChange={setChatLandingDraft}
        agentName={selectedChatLandingAgentName}
        placeholderText={chatLandingComposerPlaceholder}
        submitting={chatLandingSubmitting}
        onOpenAttachments={() => openChatLandingAgent('text')}
        onOpenVoice={() => openChatLandingAgent('voice')}
        onSubmit={() => {
          void handleSubmitChatLanding();
        }}
        VoiceIconComponent={VoiceBarsIcon}
        suggestionItems={chatLandingDisplayedSuggestionItems}
        musicPreview={chatLandingPrimaryMusicPreview}
        musicPlaylist={chatLandingMusicPreviews}
        imageRequestHeaders={chatLandingPreviewImageHeaders}
        ignorePressUntilRef={ignoreSuggestionPressUntilRef}
        onRailInteractionStart={() => setMainScrollEnabled(false)}
        onRailInteractionEnd={() => setMainScrollEnabled(true)}
        onNeedMoreItems={() => appendChatLandingSuggestionBatch()}
        showSuggestionControls={!chatLandingUseWorkspaceTaskRailOnly}
        refreshingSuggestions={chatLandingRefreshingSuggestions}
        personalizationRunning={hasActiveChatLandingPersonalizationRun}
        personalizeDialogOpen={chatLandingPersonalizeDialogOpen}
        onOpenPersonalizeDialog={() => setChatLandingPersonalizeDialogOpen(true)}
        onClosePersonalizeDialog={() => setChatLandingPersonalizeDialogOpen(false)}
        onShuffleSuggestions={handleShuffleChatLandingSuggestions}
        onPersonalizeSuggestions={() => {
          void handlePersonalizeChatLandingSuggestions();
        }}
        t={t}
        statusReason={agentsError ?? chatsError}
        onOpenReconnect={() => openTwoFactorDialogForDevice(null, { allowAnyDevice: true })}
        connectionLostReason={CONNECTION_LOST}
        deviceSetupRequiredReason={DEVICE_SETUP_REQUIRED}
        desktopUnreachableReason={DESKTOP_UNREACHABLE}
        hasPersistentComputerFooter={hasPersistentComputerFooter}
        currentComputerName={currentComputerName}
        canSwitchComputers={canSwitchComputers}
        onSwitchComputers={() => openWorkspaceComputerPicker('computers')}
      />
    ) : (
      <MobileHomePage
        styles={styles}
        t={t}
        sectionMaxWidth={sectionMaxWidth}
        scopedHomeWidgets={scopedHomeWidgets}
        homeWidgetsLoading={homeWidgetsLoading}
        widgetCardWidth={widgetCardWidth}
        onOpenHomeWidgetLink={handleOpenHomeWidgetLink}
        homeTasks={homeTasks}
        runningTaskId={runningTaskId}
        isRestoringSession={isRestoringSession}
        tasksLoading={tasksLoading}
        taskCardWidth={taskCardWidth}
        onRunTask={task => {
          void runTaskFromHome(task as TaskSummary);
        }}
        agentsSectionTitle={agentsSectionTitle}
        agentsLoading={agentsLoading}
        agentsError={agentsError}
        displayedAgents={displayedAgents}
        agentPages={agentPages}
        agentsPagerRef={agentsPagerRef}
        agentPageWidth={agentPageWidth}
        agentCardWidth={agentCardWidth}
        onAgentsMomentumScrollEnd={handleAgentsPagerMomentumEnd}
        onOpenReconnect={() => openTwoFactorDialogForDevice(null, { allowAnyDevice: true })}
        onOpenAgentChat={(agent, mode) => openAgentChat(agent as AgentSummary, mode)}
        VoiceIconComponent={VoiceBarsIcon}
        homeBuildShortcuts={homeBuildShortcuts}
        buildCardSize={buildCardSize}
        hasPersistentComputerFooter={hasPersistentComputerFooter}
        currentComputerName={currentComputerName}
        canSwitchComputers={canSwitchComputers}
        onSwitchComputers={() => openWorkspaceComputerPicker('computers')}
        connectionLostReason={CONNECTION_LOST}
        deviceSetupRequiredReason={DEVICE_SETUP_REQUIRED}
        desktopUnreachableReason={DESKTOP_UNREACHABLE}
        chatsError={chatsError}
      />
    );

  const overlays = (
    <MobileAppOverlays
      navigationDrawer={renderNavigationDrawer()}
      accountDrawer={renderAccountDrawer()}
      showChatLandingAglitPicker={showChatLandingAglitPicker}
      styles={styles}
      chatLandingAglitRefreshing={chatLandingAglitRefreshing}
      chatLandingPickerSections={chatLandingPickerSections}
      chatLandingPickerTab={chatLandingPickerTab}
      selectedChatLandingAglit={selectedChatLandingAglit}
      currentComputerName={currentComputerName}
      activeRemoteDeviceId={activeRemoteDeviceId}
      onCloseChatLandingAglitPicker={() => setShowChatLandingAglitPicker(false)}
      onChangeChatLandingPickerTab={setChatLandingPickerTab}
      onRefreshChatLandingAglits={() => {
        void refreshChatLandingAglits();
      }}
      onSelectChatLandingAglit={handleSelectChatLandingAglit}
      infoModal={infoModal}
      t={t}
      renderChatLoadingScreen={renderChatLoadingScreen}
      onCloseInfoModal={() => setInfoModal(null)}
      showStopAllConfirm={showStopAllConfirm}
      isStoppingAll={isStoppingAll}
      onCloseStopAllConfirm={() => setShowStopAllConfirm(false)}
      onConfirmStopAll={() => {
        void handleStopAllSessions();
      }}
      showDevicePicker={showDevicePicker}
      devicePickerMode={devicePickerMode}
      devicePickerDevices={devicePickerDevices}
      remoteDevicesLoading={remoteDevicesLoading}
      linkedDeviceIds={linkedDeviceIds}
      deletingRemoteDeviceIds={deletingRemoteDeviceIds}
      onCloseDevicePicker={() => setShowDevicePicker(false)}
      onPressDevice={(device: { deviceId: string; deviceName: string }, isLinked: boolean) => {
        setShowChatLandingAglitPicker(false);
        handleDevicePickerPress(device, isLinked);
      }}
      onDeleteDevice={handleDevicePickerDelete}
      showApprovalDialog={showApprovalDialog}
      pendingApprovals={pendingApprovals}
      approvalPage={approvalPage}
      onCloseApprovalDialog={() => setShowApprovalDialog(false)}
      onSelectApproval={(approval: { sessionId: string; agentId: string }) => {
        void handleOpenApproval(approval);
      }}
      onPrevApprovalPage={() => setApprovalPage(current => Math.max(0, current - 1))}
      onNextApprovalPage={() => setApprovalPage(current => current + 1)}
      showAnywhereAccessDialog={showAnywhereAccessDialog}
      isDesktopUnreachable={
        agentsError === DESKTOP_UNREACHABLE || chatsError === DESKTOP_UNREACHABLE
      }
      isConnectionLost={agentsError === CONNECTION_LOST || chatsError === CONNECTION_LOST}
      onRequestTwoFactorChallenge={() => {
        void requestTwoFactorChallenge();
      }}
      onVerifyTwoFactor={() => {
        void verifyTwoFactorCode();
      }}
      onCloseAnywhereAccessDialog={handleCloseAnywhereAccessDialog}
      onRetryAnywhereAccessDialog={handleRetryAnywhereAccessDialog}
      onReconnectAnywhereAccessDialog={handleReconnectAnywhereAccessDialog}
      pinInputRefs={pinInputRefs}
      setupImageSource={require('./assets/anywhere-access-setup.png')}
    />
  );

  // Render chat overlay outside SafeAreaView for full-screen coverage
  return (
    <View style={styles.safeArea}>
      <SafeAreaView style={styles.safeAreaInset}>
        <MobileAppShell
          hasSession={hasSession}
          styles={styles}
          backgroundSource={chatLandingPageBackgroundSource}
          backgroundKey={chatLandingPageBackgroundKey}
          backgroundMediaType={chatLandingPageBackgroundMediaType}
          backgroundVideoUri={chatLandingPageBackgroundVideoUri}
          backgroundLoading={chatLandingPageBackgroundLoading}
          activeBackgroundDetails={chatLandingActiveBackgroundDetails}
          windowWidth={windowWidth}
          windowHeight={windowHeight}
          badgeTitle={chatLandingBadgeTitle}
          badgeSubtitle={chatLandingBadgeSubtitle}
          currentComputerName={currentComputerName}
          isRestoringSession={isRestoringSession}
          onOpenNav={openNavDrawer}
          onOpenWorkspacePicker={() => openWorkspaceComputerPicker('workspaces')}
          onOpenAccount={openAccountDrawer}
          accountAccessibilityLabel={t('webApp.appPortal.openAccountSettings')}
          authError={authError}
          mainScrollViewRef={mainScrollViewRef}
          mainScrollEnabled={mainScrollEnabled}
          refreshing={refreshing}
          onRefresh={handlePullToRefresh}
          topBarLogoSource={chatLandingTopBarLogoSource}
          topBarLogoUsesWorkspaceIcon={Boolean(chatLandingTopBarLogoUri)}
          topBarSpacer={<View style={styles.topBarSpacer} />}
          unauthenticatedContent={unauthenticatedContent}
          mainPageContent={mainPageContent}
          overlays={overlays}
        />
      </SafeAreaView>
      {renderChatOverlay()}
      {renderBiometricGate()}
    </View>
  );
}

export default function App(): React.JSX.Element {
  const [, fontLoadError] = useFonts({
    [DESKTOP_TITLE_FONT_FAMILY]: require('./assets/fonts/Sora-Variable.ttf'),
    [DESKTOP_BODY_FONT_FAMILY]: require('./assets/fonts/Manrope-Variable.ttf'),
  });

  useEffect(() => {
    if (fontLoadError) {
      console.warn('[startup] Failed to load custom fonts; continuing with system fonts');
    }
  }, [fontLoadError]);

  return <AppContent />;
}
