import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView as ScrollViewType,
} from 'react-native';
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
  PermissionsAndroid,
  PixelRatio,
  Platform,
  StatusBar as RNStatusBar,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  TouchableWithoutFeedback,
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
import { WebView } from 'react-native-webview';

import type { components } from '@aglit-ai/types';
import {
  ActiveSessionSnapshot,
  type BuilderShortcutKey,
  type ChatModeParam,
  type ChatUIMode,
  type ComputerMetricsSnapshot,
  type ComputerMetricsToolResult,
  ConversationSearchResult,
  type CreateUserWithOAuthRequest,
  type HomePersonalization,
  type HomePersonalizationTheme,
  PROVIDER_MODELS,
  type Provider,
  type ProviderModelInfo,
  type RootAgentContextId,
  SOCIAL_LINKS,
  type SessionConversation,
  type SocialLinkKey,
  buildRootAgentSession,
  isValidChatModeParam,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { useFonts } from 'expo-font';
import { LinearGradient } from 'expo-linear-gradient';
import * as Linking from 'expo-linking';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import type { LucideIcon } from 'lucide-react-native';
import {
  AlertTriangle,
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
  User,
  UserCircle2,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react-native';

import { type MobileAnalyticsParams, initMobileAnalytics, trackMobileEvent } from './analytics';
import { StartupSplash } from './components/StartupSplash';
import { ChatLandingSuggestionControls } from './components/home/ChatLandingSuggestionControls';
import { MobileChatLandingSuggestionRail as MobileChatLandingSuggestionRailView } from './components/home/MobileChatLandingSuggestionRail';
import {
  type MobileHomeWidgetItem,
  MobileHomeWidgetsSection,
} from './components/home/MobileHomeWidgetsSection';
import { type MobileChatLandingTaskItem } from './components/home/chatLandingSuggestions';
import {
  MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
  runMobilePersonalizationRefresh,
} from './components/home/mobilePersonalizationRefresh';
import { useChatLandingSuggestions } from './components/home/useChatLandingSuggestions';
import { AnywhereAccessDialog } from './components/remote-access/AnywhereAccessDialog';
import {
  type RemoteDevicePickerEntry,
  RemoteDevicePickerModal,
} from './components/remote-access/RemoteDevicePickerModal';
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
import {
  LANGUAGE_METADATA,
  type LanguagePreference,
  type PrimaryLanguageCode,
  SYSTEM_LANGUAGE,
  getDeviceLanguage,
  getLanguagePreference,
  setLanguagePreference,
  useTypedTranslation,
} from './i18n';
import { useAnywhereAccessStore } from './stores/anywhere-access-store';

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
const APP_VERSION =
  Constants.expoConfig?.version ||
  ((Constants.manifest2?.extra as { expoClient?: { version?: string } } | undefined)?.expoClient
    ?.version ??
    '0.1.0');

const GOOGLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'GOOGLE_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/oauth/callback'
);
const APPLE_OAUTH_REDIRECT_URI = resolvePlatformEnv(
  'APPLE_OAUTH_REDIRECT_URI',
  'https://app.aglit.ai/auth/apple/callback'
);
const DESKTOP_REQUIREMENT_COPY = 'Requires the Aglit desktop app to be running.';
const BIOMETRIC_UNLOCK_GRACE_MS = 15 * 60 * 1000;
const BIOMETRIC_PROMPT_TITLE = 'Unlock Aglit AI';
const BIOMETRIC_INITIAL_DELAY_MS = 800;
const BIOMETRIC_AUTH_TIMEOUT_MS = 15000;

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
const HOME_RESOURCE_SCOPE_STORAGE_KEY = 'aglit_home_resource_scope';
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
const DEFAULT_AGENTS_PER_PAGE = 1;
const DEVICE_SWIPE_ACTION_WIDTH = 86;

const PROVIDER_OPTIONS: Provider[] = ['claude', 'codex', 'gemini', 'qwen', 'ollama'];
const SHOW_VISION_PROVIDER_SETTINGS = process.env.EXPO_PUBLIC_SHOW_VISION_PROVIDER_SETTINGS === '1';
const SHOW_PROVIDER_SHORTCUTS = process.env.EXPO_PUBLIC_SHOW_PROVIDER_SHORTCUTS === '1';

const PROVIDER_ICONS: Record<Provider, ReturnType<typeof require>> = {
  claude: require('./assets/anthropic.png'),
  codex: require('./assets/chat-gpt.png'),
  gemini: require('./assets/google.png'),
  qwen: require('./assets/qwen.png'),
  mock: require('./assets/icon.png'),
  custom: require('./assets/icon.png'),
  ollama: require('./assets/ollama.png'),
};

type PushRegistration = {
  token: string;
  platform: 'ios' | 'android';
  service: 'apns' | 'fcm';
};

type RemoteDesktopDevice = {
  deviceId: string;
  deviceName: string;
  enabled?: boolean;
  registeredAt?: string;
  lastSeen?: string;
  lastUpdated?: string;
};

type RemoteSessionRecord = {
  sessionId: string;
  sessionToken: string;
  serverPublicKey?: string;
};

const hasStoredRemoteSessionForDevice = (
  sessionMap: Record<string, RemoteSessionRecord>,
  deviceId: string | null | undefined
): boolean => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return false;
  }
  const record = sessionMap[normalizedDeviceId];
  return Boolean(record?.sessionId && record?.sessionToken);
};

const pickPreferredRemoteDesktopDeviceId = (
  devices: RemoteDesktopDevice[],
  sessionMap: Record<string, RemoteSessionRecord>,
  excludeId?: string | null
): string | null => {
  const normalizedExcludeId = typeof excludeId === 'string' ? excludeId.trim() : '';
  const candidates = devices
    .filter(device => {
      const deviceId = device.deviceId?.trim();
      return Boolean(deviceId) && device.enabled !== false && deviceId !== normalizedExcludeId;
    })
    .sort((left, right) => {
      const leftHasSession = hasStoredRemoteSessionForDevice(sessionMap, left.deviceId);
      const rightHasSession = hasStoredRemoteSessionForDevice(sessionMap, right.deviceId);
      if (leftHasSession !== rightHasSession) {
        return rightHasSession ? 1 : -1;
      }
      const leftTime = new Date(
        left.lastSeen || left.lastUpdated || left.registeredAt || 0
      ).getTime();
      const rightTime = new Date(
        right.lastSeen || right.lastUpdated || right.registeredAt || 0
      ).getTime();
      return rightTime - leftTime;
    });

  return candidates[0]?.deviceId ?? null;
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

// Simple remote diagnostic logger for debugging push notifications in production
async function logPushDiagnostic(stage: string, data?: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/users/me/push/diagnostic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage,
        ...data,
        platform: Platform.OS,
        osVersion: Platform.Version?.toString() ?? 'unknown',
        appVersion: APP_VERSION,
        timestamp: Date.now(),
      }),
    });
  } catch {
    // Silently fail
  }
}

// Push notification registration helpers (iOS + Android)
async function registerForPushNotificationsAsync(): Promise<PushRegistration | null> {
  await logPushDiagnostic('fn_start');

  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    await logPushDiagnostic('platform_unsupported', { detectedPlatform: Platform.OS });
    console.log(
      `[PushNotifications] Platform ${Platform.OS} does not support native tokens in this build`
    );
    return null;
  }

  try {
    await logPushDiagnostic('checking_permissions');
    const { status: existingStatus, canAskAgain } = await Notifications.getPermissionsAsync();
    await logPushDiagnostic('got_existing_status', { existingStatus, canAskAgain });
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted') {
      if (canAskAgain !== false) {
        await logPushDiagnostic('requesting_permission');
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
        await logPushDiagnostic('permission_result', { finalStatus });
      } else {
        await logPushDiagnostic('cannot_ask_again');
      }
    }

    if (finalStatus !== 'granted') {
      await logPushDiagnostic('permission_denied', { finalStatus });
      console.log('[PushNotifications] Permission not granted');
      return null;
    }

    await logPushDiagnostic('getting_device_token');
    // Add timeout to prevent hanging on simulators
    const tokenPromise = Notifications.getDevicePushTokenAsync();
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Token fetch timeout after 10s')), 10000)
    );

    let token: string | null = null;
    try {
      const tokenData = await Promise.race([tokenPromise, timeoutPromise]);
      await logPushDiagnostic('got_token_data', {
        hasData: !!tokenData?.data,
        dataType: typeof tokenData?.data,
      });
      token = typeof tokenData?.data === 'string' ? tokenData.data : null;
    } catch (tokenError) {
      // On simulator, use a mock token for testing registration flow
      // This allows us to verify the backend registration works
      const isSimulator = !Device.isDevice;
      if (isSimulator && __DEV__) {
        await logPushDiagnostic('using_simulator_mock_token');
        console.log('[PushNotifications] Using mock token for simulator testing');
        // Use a consistent mock token that looks like a real APNs token (64 hex chars)
        token = 'simulator_mock_' + '0'.repeat(50);
      } else {
        throw tokenError;
      }
    }

    if (!token) {
      await logPushDiagnostic('token_empty');
      console.warn('[PushNotifications] Native push API returned an empty token');
      return null;
    }

    const platform = Platform.OS === 'ios' ? 'ios' : 'android';
    const service: PushRegistration['service'] = platform === 'ios' ? 'apns' : 'fcm';

    await logPushDiagnostic('token_success', { tokenLength: token.length, platform, service });
    console.log('[PushNotifications] Got native push token:', token);
    return { token, platform, service };
  } catch (error) {
    await logPushDiagnostic('exception', {
      error: error instanceof Error ? error.message : String(error),
    });
    console.error('[PushNotifications] Failed to get push token:', error);
    return null;
  }
}

async function requestCameraPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }

  try {
    const alreadyGranted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
    if (alreadyGranted) {
      return true;
    }

    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (error) {
    console.warn('[permissions] Failed to request camera permission', error);
    return false;
  }
}

async function requestMicrophonePermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }

  try {
    const alreadyGranted = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
    );
    if (alreadyGranted) {
      return true;
    }

    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (error) {
    console.warn('[permissions] Failed to request microphone permission', error);
    return false;
  }
}
async function registerDeviceWithBackend(
  registration: PushRegistration,
  accessToken: string,
  userEmail: string,
  encryptionPublicKey?: string | null
): Promise<boolean> {
  try {
    const deviceLabel =
      registration.platform === 'android' ? 'Android - Aglit Mobile' : 'iPhone - Aglit Mobile';

    console.log('[PushNotifications] Sending device registration request');
    // Note: Do NOT use credentials: 'include' here - we use Bearer token auth,
    // not session cookies, to avoid CSRF token requirements
    const response = await fetch(`${API_BASE_URL}/users/me/push/devices`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-cloudflare-oauth-email': userEmail,
        Authorization: accessToken.startsWith('Bearer ') ? accessToken : `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        pushToken: registration.token,
        platform: registration.platform,
        service: registration.service,
        deviceLabel,
        encryptionPublicKey: encryptionPublicKey ?? undefined,
        appVersion: APP_VERSION,
        osVersion: Platform.Version?.toString() ?? 'unknown',
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[PushNotifications] Registration failed:', response.status, errorText);
      return false;
    }

    const result = await response.json();
    console.log('[PushNotifications] Device registered:', result.deviceId);
    return true;
  } catch (error) {
    console.error('[PushNotifications] Failed to register device:', error);
    return false;
  }
}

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

type PendingGoogleBrowserOAuthState = {
  value: string;
  createdAtMs: number;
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

const createNativeGoogleOAuthState = () => {
  const nonce =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${nonce}${GOOGLE_NATIVE_STATE_MARKER}`;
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
const ROOT_AGENT_TAGLINE = 'Access every session and memory across your workspace.';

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
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
};

type ChatLandingAglitOption = {
  id: string;
  label: string;
  kind: 'default' | 'reference';
  scopeType?: 'company' | 'organization' | 'team';
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
  primaryAssistantExamplePhrases?: string[];
};

type ChatLandingAglitSection = {
  key: 'user' | 'team' | 'organization' | 'company';
  label: 'User' | 'Team' | 'Organization' | 'Company';
  options: ChatLandingAglitOption[];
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

const getChatLandingPrimaryWorkspaceName = (option: ChatLandingAglitOption): string => {
  if (option.kind === 'default') {
    return option.label;
  }

  return (
    firstNonEmptyString(
      option.teamName,
      option.teamId,
      option.organizationName,
      option.organizationId,
      option.companyName,
      option.companyId,
      option.label
    ) || option.label
  );
};

const getChatLandingWorkspaceHierarchyLine = (option: ChatLandingAglitOption): string | null => {
  if (option.kind === 'default') {
    return 'User';
  }

  const organizationLabel = firstNonEmptyString(option.organizationName, option.organizationId);
  const teamLabel = firstNonEmptyString(option.teamName, option.teamId);
  const hierarchyParts = [organizationLabel, teamLabel].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );

  if (hierarchyParts.length === 0) {
    return null;
  }

  return hierarchyParts.join(' > ');
};

const getChatLandingWorkspaceScopeLine = (option: ChatLandingAglitOption): string | null => {
  if (option.kind === 'default') {
    return 'Aglit AI';
  }

  return getChatLandingWorkspaceHierarchyLine(option);
};

const getChatLandingAglitSectionKey = (
  option: ChatLandingAglitOption
): ChatLandingAglitSection['key'] => {
  if (option.kind === 'default') {
    return 'user';
  }
  if (option.teamName || option.teamId || option.scopeType === 'team') {
    return 'team';
  }
  if (option.organizationName || option.organizationId || option.scopeType === 'organization') {
    return 'organization';
  }
  return 'company';
};

const getPreferredChatLandingAglitId = (options: readonly ChatLandingAglitOption[]): string => {
  const preferredTeamOption = options.find(
    option =>
      option.kind === 'reference' &&
      (option.teamName || option.teamId || option.scopeType === 'team')
  );

  return preferredTeamOption?.id || options[0]?.id || DEFAULT_CHAT_LANDING_AGLIT_ID;
};

const getChatLandingBadgeTitle = (option: ChatLandingAglitOption): string => {
  if (option.kind === 'default') {
    return 'Default';
  }

  return getChatLandingPrimaryWorkspaceName(option);
};

const getChatLandingBadgeSubtitle = (option: ChatLandingAglitOption): string => {
  if (option.kind === 'default') {
    return 'Default';
  }

  const companyLabel = firstNonEmptyString(option.companyName, option.companyId);
  const hierarchyLine = getChatLandingWorkspaceHierarchyLine(option);
  const parts = [companyLabel, hierarchyLine].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  return parts.join(' > ') || 'Workspace';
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

type SlideOverSide = 'left' | 'right' | 'bottom';

type SlideOverProps = {
  visible: boolean;
  onClose: () => void;
  side: SlideOverSide;
  width?: number;
  height?: number;
  scrimColor?: string;
  children: ReactNode;
};

const SlideOver = ({
  visible,
  onClose,
  side,
  width = 320,
  height = 360,
  scrimColor = 'rgba(2, 12, 32, 0.75)',
  children,
}: SlideOverProps) => {
  const [rendered, setRendered] = useState(visible);
  const progressRef = useRef(new Animated.Value(visible ? 0 : 1));
  const progress = progressRef.current;

  useEffect(() => {
    if (visible) {
      setRendered(true);
    }
    Animated.timing(progress, {
      toValue: visible ? 0 : 1,
      duration: SLIDE_OVER_ANIMATION_DURATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !visible) {
        setRendered(false);
      }
    });
  }, [visible, progress]);

  if (!rendered) {
    return null;
  }

  const scrimOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 0],
  });

  const panelTransform = (() => {
    if (side === 'left') {
      const translateX = progress.interpolate({
        inputRange: [0, 1],
        outputRange: [0, -width],
      });
      return [{ translateX }];
    }
    if (side === 'right') {
      const translateX = progress.interpolate({
        inputRange: [0, 1],
        outputRange: [0, width],
      });
      return [{ translateX }];
    }
    const translateY = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [0, height],
    });
    return [{ translateY }];
  })();

  const panelStyle = [
    styles.slideOverPanelBase,
    side === 'bottom'
      ? { left: 0, right: 0, bottom: 0, height }
      : side === 'left'
        ? { left: 0, top: 0, bottom: 0, width }
        : { right: 0, top: 0, bottom: 0, width },
  ];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={visible ? 'box-none' : 'none'}>
      <TouchableWithoutFeedback onPress={onClose}>
        <Animated.View
          pointerEvents={visible ? 'auto' : 'none'}
          style={[
            styles.slideOverScrim,
            {
              backgroundColor: scrimColor,
              opacity: scrimOpacity,
            },
          ]}
        />
      </TouchableWithoutFeedback>
      <Animated.View style={[panelStyle, { transform: panelTransform }]}>{children}</Animated.View>
    </View>
  );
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
  const oauthProviderRef = useRef<'google' | 'apple'>('google');
  const csrfTokenRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const refreshAccessTokenRef = useRef<(() => Promise<void> | void) | undefined>(undefined);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const pendingChatTargetRef = useRef<ActiveChatTarget | null>(null);
  const selectedChatLandingAgentIdRef = useRef<string | null>(null);
  const selectedChatLandingAglitIdRef = useRef<string | null>(null);
  const pendingChatInteractionRef = useRef<ReturnType<
    typeof InteractionManager.runAfterInteractions
  > | null>(null);
  const pendingChatTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeepLinkRef = useRef<DeepLinkTarget>(null);
  const finalizeWithAuthorizationCodeRef = useRef<
    | ((authorizationCode: string, options?: { includeWebRedirectUri?: boolean }) => Promise<void>)
    | null
  >(null);
  const pendingGoogleBrowserOAuthStateRef = useRef<PendingGoogleBrowserOAuthState | null>(null);
  const notificationResponseListenerRef = useRef<Notifications.EventSubscription | null>(null);
  const linkingListenerRef = useRef<{ remove: () => void } | null>(null);

  const [hasSession, setHasSession] = useState(false);
  const [isRestoringSession, setIsRestoringSession] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAppleAuthAvailable, setIsAppleAuthAvailable] = useState(false);
  const [isBiometricUnlocked, setIsBiometricUnlocked] = useState(
    Platform.OS !== 'ios' && Platform.OS !== 'android'
  );
  const [isBiometricChecking, setIsBiometricChecking] = useState(false);
  const [biometricError, setBiometricError] = useState<string | null>(null);
  const biometricTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const biometricInitialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const biometricHardTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const biometricAuthInFlightRef = useRef(false);
  const biometricInitialAttemptedRef = useRef(false);
  const biometricAutoRetryBlockedRef = useRef(false);
  const lastBiometricUnlockRef = useRef<number | null>(null);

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
  const [remoteDevices, setRemoteDevices] = useState<RemoteDesktopDevice[]>([]);
  const remoteDevicesRef = useRef<RemoteDesktopDevice[]>([]);
  const [remoteDevicesLoading, setRemoteDevicesLoading] = useState(false);
  const [remoteDevicesError, setRemoteDevicesError] = useState<string | null>(null);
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

  useEffect(() => {
    remoteDevicesRef.current = remoteDevices;
  }, [remoteDevices]);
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

  // Provider API settings state (chat and vision)
  const [selectedProvider, setSelectedProvider] = useState<Provider | null>(null);
  const [modelName, setModelName] = useState<string>('');
  const [showProviderDropdown, setShowProviderDropdown] = useState(false);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [visionProvider, setVisionProvider] = useState<Provider | null>(null);
  const [visionModelName, setVisionModelName] = useState<string>('');
  const [showVisionProviderDropdown, setShowVisionProviderDropdown] = useState(false);
  const [showVisionModelDropdown, setShowVisionModelDropdown] = useState(false);
  const [providerModels, setProviderModels] = useState<Record<Provider, ProviderModelInfo[]>>(
    {} as Record<Provider, ProviderModelInfo[]>
  );
  const [providerSettingsLoading, setProviderSettingsLoading] = useState(false);
  const [providerSettingsError, setProviderSettingsError] = useState<string | null>(null);
  const [computerMetrics, setComputerMetrics] = useState<ComputerMetricsSnapshot | null>(null);
  const [computerMetricsLoading, setComputerMetricsLoading] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isClearingSessionData, setIsClearingSessionData] = useState(false);
  const [isEmergencyKillInFlight, setIsEmergencyKillInFlight] = useState(false);
  const [languagePreference, setLanguagePref] = useState<LanguagePreference>(SYSTEM_LANGUAGE);
  const [showLanguageDropdown, setShowLanguageDropdown] = useState(false);
  const [selectedChatLandingAglitId, setSelectedChatLandingAglitId] = useState(
    DEFAULT_CHAT_LANDING_AGLIT_ID
  );
  const [showChatLandingAglitPicker, setShowChatLandingAglitPicker] = useState(false);
  const [chatLandingAglitRefreshing, setChatLandingAglitRefreshing] = useState(false);
  const hasUserSelectedChatLandingAglitRef = useRef(false);
  const refreshingRef = useRef(false);
  const mainScrollViewRef = useRef<ScrollViewType | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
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

  const renderChatLoadingScreen = useCallback(() => <StartupSplash />, []);

  const clearBiometricTimer = useCallback(() => {
    if (biometricTimerRef.current) {
      clearTimeout(biometricTimerRef.current);
      biometricTimerRef.current = null;
    }
  }, []);

  const authenticateBiometricWithTimeout = useCallback(
    async (options: LocalAuthentication.LocalAuthenticationOptions) => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<LocalAuthentication.LocalAuthenticationResult>(resolve => {
        timeoutId = setTimeout(() => {
          try {
            void LocalAuthentication.cancelAuthenticate();
          } catch {
            // Ignore cancellation errors.
          }
          resolve({ success: false, error: 'timeout' });
        }, BIOMETRIC_AUTH_TIMEOUT_MS);
      });

      try {
        const result = await Promise.race([
          LocalAuthentication.authenticateAsync(options),
          timeoutPromise,
        ]);
        return result;
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
    },
    []
  );

  const requestBiometricUnlock = useCallback(
    async (isManual = false) => {
      if (Platform.OS === 'web') {
        setIsBiometricUnlocked(true);
        return true;
      }
      if (!hasSession) {
        setIsBiometricUnlocked(true);
        setBiometricError(null);
        return true;
      }

      if (!isManual && biometricAutoRetryBlockedRef.current) {
        return false;
      }

      if (biometricAuthInFlightRef.current) {
        return false;
      }

      biometricAuthInFlightRef.current = true;
      setIsBiometricChecking(true);
      setBiometricError(null);
      if (biometricHardTimeoutRef.current) {
        clearTimeout(biometricHardTimeoutRef.current);
        biometricHardTimeoutRef.current = null;
      }
      biometricHardTimeoutRef.current = setTimeout(() => {
        if (!biometricAuthInFlightRef.current) {
          return;
        }
        console.warn('[biometric] hard timeout reached, resetting state');
        biometricAuthInFlightRef.current = false;
        setIsBiometricChecking(false);
        setIsBiometricUnlocked(false);
        setBiometricError('Unlock timed out. Tap Unlock to try again.');
        biometricAutoRetryBlockedRef.current = true;
      }, BIOMETRIC_AUTH_TIMEOUT_MS + 5000);
      if (isManual) {
        biometricAutoRetryBlockedRef.current = false;
      }

      try {
        const platformSupportsBiometrics = Platform.OS === 'ios' || Platform.OS === 'android';
        if (!platformSupportsBiometrics) {
          setIsBiometricUnlocked(true);
          return true;
        }
        let enrolledLevel: number | null = null;
        try {
          enrolledLevel = await LocalAuthentication.getEnrolledLevelAsync();
        } catch {
          enrolledLevel = null;
        }
        const hasDeviceCredential =
          enrolledLevel !== null && enrolledLevel >= LocalAuthentication.SecurityLevel.SECRET;
        const hasBiometrics =
          enrolledLevel !== null &&
          enrolledLevel >= LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK;
        console.info('[biometric] enrolledLevel', enrolledLevel, {
          hasDeviceCredential,
          hasBiometrics,
        });

        if (!hasDeviceCredential && !hasBiometrics) {
          // Brand new installs without device credentials can get stuck on the gate.
          // Allow access when no device security is configured.
          setIsBiometricUnlocked(true);
          setBiometricError(null);
          return true;
        }

        const result = await authenticateBiometricWithTimeout({
          promptMessage: hasBiometrics ? BIOMETRIC_PROMPT_TITLE : 'Enter device PIN',
          fallbackLabel: 'Use Passcode',
          cancelLabel: 'Cancel',
          disableDeviceFallback: false,
          biometricsSecurityLevel: 'weak',
          requireConfirmation: false,
        });
        console.info('[biometric] result', result);

        if (result.success) {
          lastBiometricUnlockRef.current = Date.now();
          setIsBiometricUnlocked(true);
          setBiometricError(null);
          biometricAutoRetryBlockedRef.current = false;
          return true;
        }

        setIsBiometricUnlocked(false);
        if (result.error === 'timeout') {
          setBiometricError('Unlock timed out. Tap Unlock to try again.');
        } else if (result.error === 'not_enrolled') {
          setBiometricError('Set a device PIN to unlock.');
        } else {
          setBiometricError(result.error ?? 'Unlock required');
        }
        if (!isManual) {
          biometricAutoRetryBlockedRef.current = true;
        }
        return false;
      } catch (error) {
        console.warn('[biometric] Unlock failed', error);
        setIsBiometricUnlocked(false);
        setBiometricError('Unlock required');
        if (!isManual) {
          biometricAutoRetryBlockedRef.current = true;
        }
        return false;
      } finally {
        if (biometricHardTimeoutRef.current) {
          clearTimeout(biometricHardTimeoutRef.current);
          biometricHardTimeoutRef.current = null;
        }
        biometricAuthInFlightRef.current = false;
        setIsBiometricChecking(false);
      }
    },
    [hasSession]
  );

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return;
    }
    if (!hasSession) {
      biometricInitialAttemptedRef.current = false;
      biometricAutoRetryBlockedRef.current = false;
      lastBiometricUnlockRef.current = Date.now();
      setIsBiometricUnlocked(true);
      setBiometricError(null);
      if (biometricInitialTimerRef.current) {
        clearTimeout(biometricInitialTimerRef.current);
        biometricInitialTimerRef.current = null;
      }
      return;
    }
    if (biometricInitialAttemptedRef.current) {
      return;
    }
    biometricInitialAttemptedRef.current = true;
    if (biometricInitialTimerRef.current) {
      clearTimeout(biometricInitialTimerRef.current);
    }
    biometricInitialTimerRef.current = setTimeout(() => {
      if (AppState.currentState !== 'active') {
        return;
      }
      void requestBiometricUnlock(false);
    }, BIOMETRIC_INITIAL_DELAY_MS);

    return () => {
      if (biometricInitialTimerRef.current) {
        clearTimeout(biometricInitialTimerRef.current);
        biometricInitialTimerRef.current = null;
      }
    };
  }, [hasSession, requestBiometricUnlock]);

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return undefined;
    }
    if (!hasSession) {
      clearBiometricTimer();
      return undefined;
    }
    if (!isBiometricUnlocked) {
      clearBiometricTimer();
      return undefined;
    }

    const unlockedAt = lastBiometricUnlockRef.current ?? Date.now();
    lastBiometricUnlockRef.current = unlockedAt;
    const elapsed = Date.now() - unlockedAt;
    const delay = Math.max(1000, BIOMETRIC_UNLOCK_GRACE_MS - elapsed);

    clearBiometricTimer();
    biometricTimerRef.current = setTimeout(() => {
      setIsBiometricUnlocked(false);
      setBiometricError(t('mobileApp.biometric.unlockRequired'));
    }, delay);

    return clearBiometricTimer;
  }, [clearBiometricTimer, hasSession, isBiometricUnlocked, t]);

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return undefined;
    }
    if (!hasSession) {
      return undefined;
    }
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState !== 'active') {
        if (biometricAuthInFlightRef.current) {
          try {
            void LocalAuthentication.cancelAuthenticate();
          } catch {
            // Ignore cancellation errors.
          }
          biometricAuthInFlightRef.current = false;
          setIsBiometricChecking(false);
          biometricAutoRetryBlockedRef.current = false;
        }
        return;
      }

      const lastUnlock = lastBiometricUnlockRef.current;
      const expired = !lastUnlock || Date.now() - lastUnlock >= BIOMETRIC_UNLOCK_GRACE_MS;
      if (!isBiometricUnlocked || expired) {
        void requestBiometricUnlock(false);
      }
    });

    return () => subscription.remove();
  }, [hasSession, isBiometricUnlocked, requestBiometricUnlock]);

  const renderBiometricGate = useCallback(() => {
    if (!hasSession || isBiometricUnlocked) {
      return null;
    }
    return (
      <View style={styles.biometricOverlayAbsolute} pointerEvents="auto">
        <View style={styles.biometricOverlay}>
          <LinearGradient
            colors={['rgba(2,6,23,0.98)', 'rgba(15,23,42,0.92)']}
            style={styles.biometricCard}
          >
            <Text style={styles.biometricTitle}>{t('mobileApp.biometric.unlockRequired')}</Text>
            <Text style={styles.biometricSubtitle}>{t('mobileApp.biometric.subtitle')}</Text>
            {biometricError ? <Text style={styles.biometricError}>{biometricError}</Text> : null}
            <TouchableOpacity
              style={styles.biometricButton}
              onPress={() => void requestBiometricUnlock(true)}
              disabled={isBiometricChecking}
            >
              {isBiometricChecking ? (
                <ActivityIndicator color="#0a1628" />
              ) : (
                <Text style={styles.biometricButtonText}>{t('mobileApp.biometric.unlock')}</Text>
              )}
            </TouchableOpacity>
          </LinearGradient>
        </View>
      </View>
    );
  }, [
    biometricError,
    hasSession,
    isBiometricChecking,
    isBiometricUnlocked,
    requestBiometricUnlock,
    t,
  ]);

  // Load provider settings and models from desktop API
  const loadProviderSettings = useCallback(async () => {
    if (!hasSession) {
      setSelectedProvider(null);
      setModelName('');
      setVisionProvider(null);
      setVisionModelName('');
      return;
    }

    setProviderSettingsLoading(true);
    setProviderSettingsError(null);

    try {
      const token = accessTokenRef.current;
      if (!token) {
        setProviderSettingsError(t('mobileApp.provider.notAuthenticated'));
        return;
      }

      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };

      // Fetch settings and models in parallel
      const [settingsResponse, modelsResponse] = await Promise.all([
        fetch(`${API_BASE_URL}/users/me/provider-settings`, { method: 'GET', headers }),
        fetch(`${API_BASE_URL}/users/me/provider-models`, { method: 'GET', headers }),
      ]);

      if (!settingsResponse.ok) {
        if (settingsResponse.status === 404 || settingsResponse.status >= 500) {
          setProviderSettingsError(t('webApp.appPortal.errors.desktopNotReachableSettings'));
          return;
        }
        throw new Error(`HTTP ${settingsResponse.status}`);
      }

      const settingsData = await settingsResponse.json();
      if (settingsData.success && settingsData.providerSettings) {
        const ps = settingsData.providerSettings;
        setSelectedProvider(ps.chatProvider || null);
        setModelName(ps.chatModel || '');
        setVisionProvider(ps.visionProvider || null);
        setVisionModelName(ps.visionModel || '');
      }

      // Load models if available
      if (modelsResponse.ok) {
        const modelsData = await modelsResponse.json();
        if (modelsData.success && modelsData.models) {
          setProviderModels(modelsData.models);
        }
      } else {
        setProviderModels(PROVIDER_MODELS as Record<Provider, ProviderModelInfo[]>);
      }
    } catch (error) {
      console.warn('Failed to load provider settings:', error);
      setProviderModels(PROVIDER_MODELS as Record<Provider, ProviderModelInfo[]>);
      setProviderSettingsError(t('webApp.appPortal.errors.unableLoadSettings'));
    } finally {
      setProviderSettingsLoading(false);
    }
  }, [hasSession, t]);

  // Save provider settings to desktop API
  const saveProviderSettings = useCallback(
    async (settings: {
      chatProvider?: Provider | null;
      chatModel?: string;
      visionProvider?: Provider | null;
      visionModel?: string;
    }) => {
      try {
        const token = accessTokenRef.current;
        if (!token) {
          return false;
        }

        // Build providerSettings with current state merged with updates
        const providerSettings = {
          chatProvider:
            settings.chatProvider !== undefined ? settings.chatProvider : selectedProvider,
          chatModel: settings.chatModel !== undefined ? settings.chatModel : modelName,
          visionProvider:
            settings.visionProvider !== undefined ? settings.visionProvider : visionProvider,
          visionModel: settings.visionModel !== undefined ? settings.visionModel : visionModelName,
        };

        const response = await fetch(`${API_BASE_URL}/users/me/provider-settings`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ providerSettings }),
        });

        if (!response.ok) {
          console.warn('Failed to save provider settings:', response.status);
          return false;
        }

        const data = await response.json();
        return data.success === true;
      } catch (error) {
        console.warn('Failed to save provider settings:', error);
        return false;
      }
    },
    [selectedProvider, modelName, visionProvider, visionModelName]
  );

  // Load provider settings when account drawer opens
  useEffect(() => {
    if (showAccountDrawer && hasSession) {
      void loadProviderSettings();
      void loadRemoteDevices();
    }
  }, [showAccountDrawer, hasSession, loadProviderSettings]);

  // Load language preference when account drawer opens
  useEffect(() => {
    if (showAccountDrawer) {
      void getLanguagePreference().then(setLanguagePref);
    }
  }, [showAccountDrawer]);

  // Handle language change
  const handleLanguageChange = useCallback(async (newPref: LanguagePreference) => {
    try {
      await setLanguagePreference(newPref);
      setLanguagePref(newPref);
      setShowLanguageDropdown(false);
    } catch (error) {
      console.error('[Language] Failed to change language:', error);
    }
  }, []);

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
      return;
    }

    const setupPushNotifications = async () => {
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
          console.log('[PushNotifications] Successfully registered device');
        } else {
          console.warn('[PushNotifications] Backend registration failed');
          // Still enable local notifications even if backend registration fails
          setNotificationsEnabled(true);
        }
      } catch (error) {
        console.error('[PushNotifications] Setup failed:', error);
        setNotificationsEnabled(false);
      }
    };

    void setupPushNotifications();
  }, [hasSession, userEmail, accessTokenVersion]);

  const resolveAgentTitle = useCallback(
    (agentId?: string | null) => {
      if (!agentId || agentId === ROOT_AGENT_ID) {
        return ROOT_AGENT_NAME;
      }
      const agent = agents.find(item => item.id === agentId);
      return agent?.name || 'Voice Chat';
    },
    [agents]
  );

  const openDeepLinkTarget = useCallback(
    (target: Exclude<DeepLinkTarget, null>) => {
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      if (target.type === 'session') {
        logAppEvent('deep_link_opened', { target_type: 'session' });
        setActiveChat({
          agentId: target.agentId,
          title: 'Session', // Will be updated by WebView
          sessionId: target.sessionId,
          mode: target.mode ?? undefined,
        });
        return;
      }

      const agentId = target.agentId || ROOT_AGENT_ID;
      const requestedMode = target.mode;
      const resolvedMode =
        requestedMode === 'voice' ||
        requestedMode === 'speak' ||
        requestedMode === 'text' ||
        requestedMode === 'chat'
          ? requestedMode
          : DEFAULT_TEXT_CHAT_MODE;
      logAppEvent('deep_link_opened', {
        target_type: 'agent',
        chat_mode: resolvedMode === 'voice' || resolvedMode === 'speak' ? 'voice' : 'text',
      });
      setActiveChat({
        agentId,
        title: resolveAgentTitle(agentId),
        mode: resolvedMode,
      });
    },
    [logAppEvent, resolveAgentTitle]
  );

  // Handle deep link navigation from push notifications or URL schemes
  const handleDeepLink = useCallback(
    (url: string | null) => {
      if (!url) return;

      const googleOAuthPayload = parseGoogleOAuthDeepLink(url);
      if (googleOAuthPayload) {
        const callbackState = googleOAuthPayload.state;
        const pendingBrowserOAuthState = pendingGoogleBrowserOAuthStateRef.current;
        const hasNativeMarker =
          typeof callbackState === 'string' && callbackState.includes(GOOGLE_NATIVE_STATE_MARKER);

        if (!callbackState || !hasNativeMarker) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In state was missing or invalid. Please try again.');
          return;
        }

        if (!pendingBrowserOAuthState) {
          setAuthError('Google Sign-In session expired. Please try signing in again.');
          return;
        }

        if (Date.now() - pendingBrowserOAuthState.createdAtMs > GOOGLE_NATIVE_OAUTH_STATE_TTL_MS) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In session expired. Please try signing in again.');
          return;
        }

        if (pendingBrowserOAuthState.value !== callbackState) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In state mismatch. Please try signing in again.');
          return;
        }

        if (googleOAuthPayload.error) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError(`Google Sign-In failed: ${googleOAuthPayload.error}`);
          return;
        }
        if (!googleOAuthPayload.authorizationCode) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In did not return an authorization code.');
          return;
        }

        const finalize = finalizeWithAuthorizationCodeRef.current;
        if (!finalize) {
          setAuthError('Google Sign-In is not ready yet. Please try again.');
          return;
        }

        pendingGoogleBrowserOAuthStateRef.current = null;
        setAuthError(null);
        setIsSigningIn(true);
        void finalize(googleOAuthPayload.authorizationCode, { includeWebRedirectUri: true })
          .catch(error => {
            console.error('[auth] Failed to finalize native OAuth callback', error);
            setAuthError(error instanceof Error ? error.message : 'Unable to complete sign-in.');
          })
          .finally(() => {
            setIsSigningIn(false);
          });
        return;
      }

      const target = parseDeepLink(url);
      if (!target) {
        console.log('[DeepLink] Could not parse URL:', url);
        logAppEvent('deep_link_failed', { reason: 'parse_failed' });
        return;
      }

      // If we don't have a session yet, store the deep link for later
      if (!hasSession) {
        console.log('[DeepLink] Storing pending deep link (no session yet)');
        logAppEvent('deep_link_deferred_no_session');
        pendingDeepLinkRef.current = target;
        return;
      }

      console.log('[DeepLink] Opening chat:', target);
      openDeepLinkTarget(target);
    },
    [hasSession, logAppEvent, openDeepLinkTarget]
  );

  const decryptNotificationPayload = useCallback(async (payload: Record<string, unknown>) => {
    const encryptedPayload = payload.encryptedPayload as
      | {
          senderPublicKey?: string;
          envelope?: unknown;
        }
      | undefined;
    if (!encryptedPayload || typeof encryptedPayload !== 'object') {
      return null;
    }

    const senderPublicKey =
      typeof encryptedPayload.senderPublicKey === 'string'
        ? encryptedPayload.senderPublicKey
        : null;
    const envelope = encryptedPayload.envelope;

    if (!senderPublicKey || !isEncryptedEnvelope(envelope)) {
      return null;
    }

    let privateKeyBase64: string | null = encryptionKeysRef.current?.privateKeyBase64 ?? null;
    if (!privateKeyBase64) {
      const storedEncryptionKeys = await SecureStore.getItemAsync(ENCRYPTION_KEYS_STORAGE_KEY);
      if (storedEncryptionKeys) {
        try {
          const parsed = JSON.parse(storedEncryptionKeys) as {
            privateKeyBase64?: string;
          };
          if (typeof parsed.privateKeyBase64 === 'string') {
            privateKeyBase64 = parsed.privateKeyBase64;
          }
        } catch (error) {
          console.warn('[Notifications] Failed to parse stored encryption keys:', error);
        }
      }
    }

    if (!privateKeyBase64) {
      console.warn('[Notifications] Missing device encryption key for notification decryption');
      return null;
    }

    try {
      const aesKey = deriveAESKey(privateKeyBase64, senderPublicKey);
      const decrypted = decryptPayload(aesKey, envelope);
      if (decrypted && typeof decrypted === 'object') {
        return decrypted as Record<string, unknown>;
      }
    } catch (error) {
      console.warn('[Notifications] Failed to decrypt notification payload:', error);
    }

    return null;
  }, []);

  // Process pending deep link once session is ready
  useEffect(() => {
    if (hasSession && pendingDeepLinkRef.current) {
      const target = pendingDeepLinkRef.current;
      pendingDeepLinkRef.current = null;
      console.log('[DeepLink] Processing pending deep link after session ready:', target);
      openDeepLinkTarget(target);
    }
  }, [hasSession, openDeepLinkTarget]);

  // Set up notification response and deep link listeners
  useEffect(() => {
    if (Platform.OS === 'web') return;

    // Handle notification tap or action button press
    notificationResponseListenerRef.current = Notifications.addNotificationResponseReceivedListener(
      async response => {
        console.log('[Notifications] Response received:', JSON.stringify(response, null, 2));

        // On iOS, custom APNs data is in trigger.payload, not content.data
        const trigger = response.notification.request.trigger as
          | {
              payload?: {
                deepLink?: string;
                id?: string;
                agentId?: string;
                sessionId?: string;
                type?: string;
                followUp1?: string;
                followUp2?: string;
                followUp3?: string;
              };
            }
          | undefined;
        const contentData = response.notification.request.content.data as
          | {
              deepLink?: string;
              id?: string;
              agentId?: string;
              sessionId?: string;
              type?: string;
              followUp1?: string;
              followUp2?: string;
              followUp3?: string;
            }
          | undefined;

        // Extract notification data
        const rawNotificationData = {
          ...contentData,
          ...trigger?.payload,
        };
        const decryptedData = await decryptNotificationPayload(rawNotificationData);
        const notificationData = decryptedData
          ? { ...rawNotificationData, ...decryptedData }
          : rawNotificationData;
        const agentId =
          typeof notificationData.agentId === 'string' ? notificationData.agentId : undefined;
        const sessionId =
          typeof notificationData.sessionId === 'string' ? notificationData.sessionId : undefined;
        const deepLink =
          typeof notificationData.deepLink === 'string'
            ? notificationData.deepLink
            : agentId && sessionId
              ? `aglit-ai://session/${agentId}/${sessionId}`
              : undefined;
        const toolExecutionId =
          typeof notificationData.id === 'string' ? notificationData.id : undefined;
        const notificationType =
          typeof notificationData.type === 'string' ? notificationData.type : undefined;

        // Check if this was an action button press (vs just tapping notification)
        const actionIdentifier = response.actionIdentifier;
        const userText = (response as any).userText; // Text input from reply action

        console.log('[Notifications] Action:', actionIdentifier, 'Text:', userText);

        // Handle actionable notification button presses
        if (
          actionIdentifier &&
          actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER &&
          toolExecutionId &&
          agentId
        ) {
          console.log(
            `[Notifications] Actionable notification: ${actionIdentifier} for tool ${toolExecutionId}`
          );

          // Handle tool approval actions
          if (
            notificationType === 'tool_approval_required' &&
            (actionIdentifier === 'approve' ||
              actionIdentifier === 'approve_all' ||
              actionIdentifier === 'reject')
          ) {
            try {
              // Get the access token for authentication
              const token = await SecureStore.getItemAsync('accessToken');
              if (!token) {
                console.warn('[Notifications] No access token for notification action');
                return;
              }
              if (!remoteSessionTokenRef.current) {
                const storedRemoteSessionToken = await SecureStore.getItemAsync(
                  REMOTE_SESSION_TOKEN_STORAGE_KEY
                );
                if (storedRemoteSessionToken) {
                  remoteSessionTokenRef.current = storedRemoteSessionToken;
                }
              }
              if (!signingKeysRef.current?.privateKeyBase64) {
                const storedSigningKeys = await SecureStore.getItemAsync(SIGNING_KEYS_STORAGE_KEY);
                if (storedSigningKeys) {
                  try {
                    const parsed = JSON.parse(storedSigningKeys) as {
                      privateKeyBase64?: string;
                      publicKeyBase64?: string;
                      algorithm?: string;
                    };
                    if (parsed.privateKeyBase64 && parsed.publicKeyBase64) {
                      const algorithm =
                        parsed.algorithm === 'RSA-SHA256'
                          ? 'RSA-SHA256'
                          : parsed.algorithm === 'Ed25519'
                            ? 'Ed25519'
                            : inferSigningAlgorithm(parsed.publicKeyBase64);
                      signingKeysRef.current = {
                        privateKeyBase64: parsed.privateKeyBase64,
                        publicKeyBase64: parsed.publicKeyBase64,
                        algorithm,
                      };
                    }
                  } catch (parseError) {
                    console.warn(
                      '[Notifications] Failed to parse stored signing keys for action:',
                      parseError
                    );
                  }
                }
              }
              if (
                !encryptionKeysRef.current?.privateKeyBase64 ||
                !encryptionKeysRef.current?.serverPublicKeyBase64 ||
                !derivedAesKeyRef.current
              ) {
                const storedEncryptionKeys = await SecureStore.getItemAsync(
                  ENCRYPTION_KEYS_STORAGE_KEY
                );
                if (storedEncryptionKeys) {
                  try {
                    const parsed = JSON.parse(storedEncryptionKeys) as {
                      privateKeyBase64?: string;
                      publicKeyBase64?: string;
                      serverPublicKeyBase64?: string;
                    };
                    if (
                      parsed.privateKeyBase64 &&
                      parsed.publicKeyBase64 &&
                      parsed.serverPublicKeyBase64
                    ) {
                      encryptionKeysRef.current = {
                        privateKeyBase64: parsed.privateKeyBase64,
                        publicKeyBase64: parsed.publicKeyBase64,
                        serverPublicKeyBase64: parsed.serverPublicKeyBase64,
                      };
                      derivedAesKeyRef.current = deriveAESKey(
                        parsed.privateKeyBase64,
                        parsed.serverPublicKeyBase64
                      );
                    }
                  } catch (parseError) {
                    console.warn(
                      '[Notifications] Failed to parse stored encryption keys for action:',
                      parseError
                    );
                  }
                }
              }

              const action = actionIdentifier === 'reject' ? 'reject' : 'approve';
              const resolvedAgent = resolveAgentTarget(agentId, activeRemoteDeviceIdRef.current);
              const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
              const withFallbackAuthHeaders = (headers: Record<string, string>) => {
                if (!headers.Authorization) {
                  headers.Authorization = bearerToken;
                }
                if (!headers['X-Aglit-Authorization']) {
                  headers['X-Aglit-Authorization'] = bearerToken;
                }
                return headers;
              };
              const approvalUrl = appendRemoteAccessDeviceId(
                `${REMOTE_ACCESS_API_URL}/agents/${encodeURIComponent(
                  resolvedAgent.baseAgentId
                )}/tools/execute`,
                resolvedAgent.deviceId
              );
              const approvalPayload = {
                params: {
                  name: 'p1_system',
                  arguments: {
                    action,
                    toolExecutionId,
                    ...(sessionId ? { targetSessionId: sessionId } : {}),
                    x_aglit_ai_tool_reason: `UI: ${
                      action === 'approve' ? 'Approve' : 'Reject'
                    } pending tool from mobile notification`,
                  },
                },
              };
              const signedApprovalRequest = buildSignedRequest('POST', approvalPayload, {
                encrypt: true,
              });

              console.log(`[Notifications] Calling approval API: ${approvalUrl}`);

              const apiResponse = await fetch(approvalUrl, {
                method: 'POST',
                headers: withFallbackAuthHeaders({ ...signedApprovalRequest.headers }),
                body: signedApprovalRequest.body,
              });

              if (apiResponse.ok) {
                console.log(`[Notifications] Tool ${action} successful for ${toolExecutionId}`);

                // For "Autopilot", also enable autopilot (auto-approve) for the session
                if (actionIdentifier === 'approve_all' && sessionId) {
                  const agentModeUrl = appendRemoteAccessDeviceId(
                    `${REMOTE_ACCESS_API_URL}/chats/${encodeURIComponent(sessionId)}/agent-mode`,
                    resolvedAgent.deviceId
                  );
                  const agentModePayload = {
                    agentId: resolvedAgent.baseAgentId,
                    autoApproveTools: true,
                  };
                  const signedAgentModeRequest = buildSignedRequest('PATCH', agentModePayload, {
                    encrypt: true,
                  });
                  console.log(`[Notifications] Enabling autopilot for session: ${agentModeUrl}`);

                  const agentModeResponse = await fetch(agentModeUrl, {
                    method: 'PATCH',
                    headers: withFallbackAuthHeaders({ ...signedAgentModeRequest.headers }),
                    body: signedAgentModeRequest.body,
                  });

                  if (agentModeResponse.ok) {
                    console.log(`[Notifications] Autopilot enabled for session ${sessionId}`);
                  } else {
                    const agentModeError = await agentModeResponse.text();
                    console.warn(
                      `[Notifications] Failed to enable autopilot: ${agentModeResponse.status} - ${agentModeError}`
                    );
                  }
                }
              } else {
                const errorText = await apiResponse.text();
                console.warn(
                  `[Notifications] Tool ${action} failed: ${apiResponse.status} - ${errorText}`
                );
              }
            } catch (error) {
              console.warn('[Notifications] Failed to handle approval action:', error);
            }
            return; // Don't navigate for background actions
          }

          // Handle session reply action - navigate to the session with the reply text
          // The reply text will be passed to the chat interface to continue the conversation
          if (
            notificationType === 'session_completed' &&
            (actionIdentifier === 'reply' || actionIdentifier === 'view') &&
            deepLink
          ) {
            console.log(
              `[Notifications] Session action: ${actionIdentifier}, navigating to session`,
              userText ? `with reply: "${userText}"` : ''
            );
            // For reply action, we could pass the text as a query param to pre-fill the input
            // For now, just navigate to the session - the user can continue the conversation there
            handleDeepLink(deepLink);
            return;
          }

          // Handle follow-up suggestion button presses
          // These open the session with the follow-up text pre-filled
          if (
            notificationType === 'session_completed' &&
            actionIdentifier?.startsWith('followup_') &&
            deepLink
          ) {
            // Get the follow-up text from the notification payload
            const followUpIndex = parseInt(actionIdentifier.replace('followup_', ''), 10);
            const followUpKey = `followUp${followUpIndex}` as
              | 'followUp1'
              | 'followUp2'
              | 'followUp3';
            const followUpText = notificationData[followUpKey];

            console.log(
              `[Notifications] Follow-up button pressed: ${actionIdentifier}, text: "${followUpText}"`
            );

            if (followUpText && typeof followUpText === 'string') {
              // Navigate to session with follow-up text as query param to pre-fill input
              const deepLinkWithFollowUp = `${deepLink}${deepLink.includes('?') ? '&' : '?'}followup=${encodeURIComponent(followUpText)}`;
              console.log(`[Notifications] Navigating with follow-up: ${deepLinkWithFollowUp}`);
              handleDeepLink(deepLinkWithFollowUp);
            } else {
              // Fall back to just opening the session
              handleDeepLink(deepLink);
            }
            return;
          }
        }

        // Default behavior: navigate to the session via deep link
        console.log('[Notifications] Extracted deepLink:', deepLink);
        if (deepLink) {
          console.log('[Notifications] Found deepLink, navigating:', deepLink);
          handleDeepLink(deepLink);
        } else {
          console.log('[Notifications] No deepLink found in notification');
        }
      }
    );

    // Handle URL deep links (when app is opened via URL scheme)
    linkingListenerRef.current = Linking.addEventListener('url', event => {
      console.log('[Linking] URL event:', event.url);
      handleDeepLink(event.url);
    });

    // Check for initial URL (app was opened via URL scheme while killed)
    void Linking.getInitialURL().then(url => {
      if (url) {
        console.log('[Linking] Initial URL:', url);
        handleDeepLink(url);
      }
    });

    // Check for notification that opened the app (while killed)
    void Notifications.getLastNotificationResponseAsync().then(async response => {
      if (response) {
        console.log(
          '[Notifications] Last response (app was killed):',
          JSON.stringify(response, null, 2)
        );
        // On iOS, custom APNs data is in trigger.payload, not content.data
        const trigger = response.notification.request.trigger as
          | { payload?: Record<string, unknown> }
          | undefined;
        const contentData = response.notification.request.content.data as
          | Record<string, unknown>
          | undefined;
        const rawNotificationData = {
          ...(contentData ?? {}),
          ...(trigger?.payload ?? {}),
        };
        const decryptedData = await decryptNotificationPayload(rawNotificationData);
        const notificationData = decryptedData
          ? { ...rawNotificationData, ...decryptedData }
          : rawNotificationData;
        const agentId =
          typeof notificationData.agentId === 'string' ? notificationData.agentId : undefined;
        const sessionId =
          typeof notificationData.sessionId === 'string' ? notificationData.sessionId : undefined;
        const deepLink =
          typeof notificationData.deepLink === 'string'
            ? notificationData.deepLink
            : agentId && sessionId
              ? `aglit-ai://session/${agentId}/${sessionId}`
              : undefined;
        console.log('[Notifications] Last response deepLink:', deepLink);
        if (deepLink) {
          console.log('[Notifications] Found deepLink in last response:', deepLink);
          handleDeepLink(deepLink);
        } else {
          console.log('[Notifications] No deepLink in last response');
        }
      }
    });

    return () => {
      if (notificationResponseListenerRef.current) {
        notificationResponseListenerRef.current.remove();
        notificationResponseListenerRef.current = null;
      }
      if (linkingListenerRef.current) {
        linkingListenerRef.current.remove();
        linkingListenerRef.current = null;
      }
    };
  }, [decryptNotificationPayload, handleDeepLink]);

  // Chat provider handlers
  const handleProviderSelect = useCallback(
    async (provider: Provider) => {
      setSelectedProvider(provider);
      setShowProviderDropdown(false);
      setModelName(''); // Clear model when provider changes
      await saveProviderSettings({ chatProvider: provider, chatModel: '' });
    },
    [saveProviderSettings]
  );

  const handleModelSelect = useCallback(
    async (modelId: string) => {
      setModelName(modelId);
      setShowModelDropdown(false);
      await saveProviderSettings({ chatModel: modelId });
    },
    [saveProviderSettings]
  );

  // Vision provider handlers
  const handleVisionProviderSelect = useCallback(
    async (provider: Provider) => {
      setVisionProvider(provider);
      setShowVisionProviderDropdown(false);
      setVisionModelName(''); // Clear model when provider changes
      await saveProviderSettings({ visionProvider: provider, visionModel: '' });
    },
    [saveProviderSettings]
  );

  const handleVisionModelSelect = useCallback(
    async (modelId: string) => {
      setVisionModelName(modelId);
      setShowVisionModelDropdown(false);
      await saveProviderSettings({ visionModel: modelId });
    },
    [saveProviderSettings]
  );

  // Get models for selected providers
  const chatModels = selectedProvider ? providerModels[selectedProvider] || [] : [];
  const visionModels = visionProvider
    ? (providerModels[visionProvider] || []).filter(m => m.supportsVision)
    : [];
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
      <SlideOver
        visible={showAccountDrawer}
        onClose={closeAccountDrawer}
        side="right"
        width={drawerWidth}
      >
        <View
          style={[styles.accountDrawerContainer, { width: drawerWidth, maxWidth: drawerWidth }]}
        >
          <View style={styles.accountDrawerHeader}>
            <Text style={styles.accountDrawerTitle}>{t('common.nav.profile')}</Text>
            <TouchableOpacity style={styles.menuCloseButton} onPress={closeAccountDrawer}>
              <X size={22} color="#94a3b8" strokeWidth={2.2} />
            </TouchableOpacity>
          </View>
          <ScrollView
            style={styles.accountDrawerScrollView}
            contentContainerStyle={styles.accountDrawerScrollContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.drawerAccountCard}>
              <View style={styles.userBadgeRow}>
                <View style={styles.userBadge}>
                  <UserCircle2 size={28} color="#38bdf8" strokeWidth={2.2} />
                  <View style={styles.userBadgeText}>
                    <Text style={styles.userBadgeLabel} numberOfLines={1}>
                      {userEmail || t('common.auth.signInWithGoogle')}
                    </Text>
                  </View>
                </View>
              </View>

              <View style={styles.socialLinksRow}>
                {SOCIAL_LINKS.map(link => (
                  <TouchableOpacity
                    key={link.key}
                    style={styles.socialIconButton}
                    onPress={() => handleSocialLinkPress(link.key, link.url)}
                    accessibilityRole="button"
                    accessibilityLabel={link.label}
                  >
                    <SocialBrandIconMobile linkKey={link.key} />
                  </TouchableOpacity>
                ))}
              </View>

              {/* Provider API Settings */}
              <View style={styles.providerSettingsSection}>
                <View style={styles.providerSettingsHeader}>
                  <Settings size={16} color="#38bdf8" strokeWidth={2.2} />
                  <Text style={styles.providerSettingsTitle}>{t('webApp.providerApi')}</Text>
                  {providerSettingsLoading && (
                    <Text style={styles.providerLoadingText}>{t('common.status.loading')}</Text>
                  )}
                </View>
                <Text style={styles.providerSettingsDescription}>
                  {t('webApp.appPortal.providerDescription')}
                </Text>

                {/* Error message when desktop is unreachable */}
                {providerSettingsError ? (
                  <Text style={styles.providerErrorText}>{providerSettingsError}</Text>
                ) : null}

                {/* Chat AI Section */}
                <Text style={styles.providerSectionLabel}>{t('settings.chatAi')}</Text>

                {/* Chat Provider Dropdown */}
                <View style={styles.providerFieldContainer}>
                  <Text style={styles.providerFieldLabel}>{t('webApp.provider')}</Text>
                  <TouchableOpacity
                    style={[
                      styles.providerDropdownButton,
                      providerSettingsLoading && styles.providerDisabled,
                    ]}
                    onPress={() =>
                      !providerSettingsLoading && setShowProviderDropdown(!showProviderDropdown)
                    }
                    disabled={providerSettingsLoading}
                  >
                    <View style={styles.providerDropdownContent}>
                      {selectedProvider && (
                        <Image
                          source={PROVIDER_ICONS[selectedProvider]}
                          style={styles.providerIcon}
                        />
                      )}
                      <Text style={styles.providerDropdownText}>
                        {selectedProvider
                          ? providerDisplayLabel(selectedProvider)
                          : t('webApp.appPortal.selectProvider')}
                      </Text>
                    </View>
                    <ChevronDown
                      size={16}
                      color="#94a3b8"
                      style={{ transform: [{ rotate: showProviderDropdown ? '180deg' : '0deg' }] }}
                    />
                  </TouchableOpacity>
                  {showProviderDropdown && (
                    <View style={styles.providerDropdownMenu}>
                      {PROVIDER_OPTIONS.map(provider => (
                        <TouchableOpacity
                          key={provider}
                          style={styles.providerDropdownItem}
                          onPress={() => handleProviderSelect(provider)}
                        >
                          <View style={styles.providerDropdownContent}>
                            <Image source={PROVIDER_ICONS[provider]} style={styles.providerIcon} />
                            <Text style={styles.providerDropdownItemText}>
                              {providerDisplayLabel(provider)}
                            </Text>
                          </View>
                          {selectedProvider === provider && (
                            <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                          )}
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>

                {/* Chat Model Dropdown */}
                <View style={styles.providerFieldContainer}>
                  <Text style={styles.providerFieldLabel}>{t('webApp.model')}</Text>
                  <TouchableOpacity
                    style={[
                      styles.providerDropdownButton,
                      (providerSettingsLoading || !selectedProvider) && styles.providerDisabled,
                    ]}
                    onPress={() =>
                      !providerSettingsLoading &&
                      selectedProvider &&
                      setShowModelDropdown(!showModelDropdown)
                    }
                    disabled={providerSettingsLoading || !selectedProvider}
                  >
                    <Text style={styles.providerDropdownText}>
                      {modelName
                        ? chatModels.find(m => m.id === modelName)?.name || modelName
                        : t('webApp.appPortal.selectModel')}
                    </Text>
                    <ChevronDown
                      size={16}
                      color="#94a3b8"
                      style={{ transform: [{ rotate: showModelDropdown ? '180deg' : '0deg' }] }}
                    />
                  </TouchableOpacity>
                  {showModelDropdown && chatModels.length > 0 && (
                    <View style={styles.providerDropdownMenu}>
                      {chatModels.map(model => (
                        <TouchableOpacity
                          key={model.id}
                          style={styles.providerDropdownItem}
                          onPress={() => handleModelSelect(model.id)}
                        >
                          <Text style={styles.providerDropdownItemText}>{model.name}</Text>
                          {modelName === model.id && (
                            <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                          )}
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>

                {SHOW_VISION_PROVIDER_SETTINGS ? (
                  <>
                    {/* Vision AI Section (hidden for now) */}
                    <Text style={styles.providerSectionLabel}>{t('settings.visionAi')}</Text>

                    {/* Vision Provider Dropdown */}
                    <View style={styles.providerFieldContainer}>
                      <Text style={styles.providerFieldLabel}>{t('webApp.provider')}</Text>
                      <TouchableOpacity
                        style={[
                          styles.providerDropdownButton,
                          providerSettingsLoading && styles.providerDisabled,
                        ]}
                        onPress={() =>
                          !providerSettingsLoading &&
                          setShowVisionProviderDropdown(!showVisionProviderDropdown)
                        }
                        disabled={providerSettingsLoading}
                      >
                        <View style={styles.providerDropdownContent}>
                          {visionProvider && (
                            <Image
                              source={PROVIDER_ICONS[visionProvider as Provider]}
                              style={styles.providerIcon}
                            />
                          )}
                          <Text style={styles.providerDropdownText}>
                            {visionProvider
                              ? providerDisplayLabel(visionProvider)
                              : t('webApp.appPortal.selectProvider')}
                          </Text>
                        </View>
                        <ChevronDown
                          size={16}
                          color="#94a3b8"
                          style={{
                            transform: [{ rotate: showVisionProviderDropdown ? '180deg' : '0deg' }],
                          }}
                        />
                      </TouchableOpacity>
                      {showVisionProviderDropdown && (
                        <View style={styles.providerDropdownMenu}>
                          {PROVIDER_OPTIONS.map(provider => (
                            <TouchableOpacity
                              key={provider}
                              style={styles.providerDropdownItem}
                              onPress={() => handleVisionProviderSelect(provider)}
                            >
                              <View style={styles.providerDropdownContent}>
                                <Image
                                  source={PROVIDER_ICONS[provider]}
                                  style={styles.providerIcon}
                                />
                                <Text style={styles.providerDropdownItemText}>
                                  {providerDisplayLabel(provider)}
                                </Text>
                              </View>
                              {visionProvider === provider && (
                                <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                              )}
                            </TouchableOpacity>
                          ))}
                        </View>
                      )}
                    </View>

                    {/* Vision Model Dropdown */}
                    <View style={styles.providerFieldContainer}>
                      <Text style={styles.providerFieldLabel}>{t('webApp.model')}</Text>
                      <TouchableOpacity
                        style={[
                          styles.providerDropdownButton,
                          (providerSettingsLoading || !visionProvider) && styles.providerDisabled,
                        ]}
                        onPress={() =>
                          !providerSettingsLoading &&
                          visionProvider &&
                          setShowVisionModelDropdown(!showVisionModelDropdown)
                        }
                        disabled={providerSettingsLoading || !visionProvider}
                      >
                        <Text style={styles.providerDropdownText}>
                          {visionModelName
                            ? visionModels.find(m => m.id === visionModelName)?.name ||
                              visionModelName
                            : t('webApp.appPortal.selectModel')}
                        </Text>
                        <ChevronDown
                          size={16}
                          color="#94a3b8"
                          style={{
                            transform: [{ rotate: showVisionModelDropdown ? '180deg' : '0deg' }],
                          }}
                        />
                      </TouchableOpacity>
                      {showVisionModelDropdown && visionModels.length > 0 && (
                        <View style={styles.providerDropdownMenu}>
                          {visionModels.map(model => (
                            <TouchableOpacity
                              key={model.id}
                              style={styles.providerDropdownItem}
                              onPress={() => handleVisionModelSelect(model.id)}
                            >
                              <Text style={styles.providerDropdownItemText}>{model.name}</Text>
                              {visionModelName === model.id && (
                                <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                              )}
                            </TouchableOpacity>
                          ))}
                        </View>
                      )}
                    </View>
                  </>
                ) : null}
              </View>

              <View style={styles.providerSettingsSection}>
                <View style={styles.providerSettingsHeader}>
                  <Hash size={16} color="#38bdf8" strokeWidth={2.2} />
                  <Text style={styles.providerSettingsTitle}>
                    {t('mobileApp.account.computerMetrics')}
                  </Text>
                  {computerMetricsLoading && !computerMetrics ? (
                    <Text style={styles.providerLoadingText}>{t('common.status.loading')}</Text>
                  ) : null}
                </View>
                <Text style={styles.providerMetricsSubtitle}>
                  {t('mobileApp.account.computerMetricsDescription')}
                </Text>
                <View style={styles.metricsColumn}>
                  {computerMetricCards.map(metric => {
                    const Icon = metric.icon;
                    return (
                      <View key={metric.key} style={styles.metricsCard}>
                        <View style={styles.metricsCardHeader}>
                          <Icon size={15} color="#7dd3fc" strokeWidth={2.2} />
                          <Text style={styles.metricsCardTitle}>{metric.title}</Text>
                        </View>
                        <View style={styles.metricsRow}>
                          <Text style={styles.metricsLabel}>{t('mobileApp.account.total')}</Text>
                          <Text style={styles.metricsValue}>{metric.total}</Text>
                        </View>
                        <View style={styles.metricsRow}>
                          <Text style={styles.metricsLabel}>{t('mobileApp.account.aglit')}</Text>
                          <Text style={styles.metricsValueAglit}>{metric.aglit}</Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
                <Text style={styles.providerMetricsSubtitle}>
                  {t('settingsDialog.emergencyKillSwitchDescription')}
                </Text>
                <TouchableOpacity
                  style={[
                    styles.emergencyKillSwitchButton,
                    isEmergencyKillInFlight && styles.deleteAccountButtonDisabled,
                  ]}
                  onPress={confirmEmergencyKillSwitch}
                  disabled={isEmergencyKillInFlight}
                >
                  {isEmergencyKillInFlight ? (
                    <ActivityIndicator size="small" color="#fee2e2" />
                  ) : (
                    <Text style={styles.emergencyKillSwitchButtonText}>
                      {t('settingsDialog.activateEmergencyKillSwitch')}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>

              {SHOW_PROVIDER_SHORTCUTS ? (
                <View style={styles.providerSettingsSection}>
                  {/* Shortcuts Section (hidden for now) */}
                  <View style={styles.providerSettingsHeader}>
                    <MessageSquare size={16} color="#38bdf8" strokeWidth={2.2} />
                    <Text style={styles.providerSettingsTitle}>
                      {t('mobileApp.account.shortcuts')}
                    </Text>
                  </View>
                  <Text style={styles.providerSettingsDescription}>
                    Use these URLs in the iPhone Action Button or Shortcuts app to start a chat with
                    an agent.
                  </Text>
                  {shortcutAgents.length === 0 ? (
                    <Text style={styles.providerErrorText}>
                      {t('mobileApp.account.noAgentsYet')}
                    </Text>
                  ) : (
                    shortcutAgents.map(agent => {
                      const voiceUrl = buildQuickLaunchUrl(agent.id, DEFAULT_VOICE_CHAT_MODE);
                      const textUrl = buildQuickLaunchUrl(agent.id, DEFAULT_TEXT_CHAT_MODE);
                      return (
                        <View key={agent.id} style={styles.shortcutCard}>
                          <Text style={styles.shortcutAgentName} numberOfLines={1}>
                            {agent.name}
                          </Text>
                          <Text style={styles.shortcutAgentId} numberOfLines={1}>
                            {agent.id}
                          </Text>

                          <View style={styles.shortcutLinkBlock}>
                            <View style={styles.shortcutLinkRow}>
                              <View style={styles.shortcutLinkLabel}>
                                <VoiceBarsIcon size={14} color="#38bdf8" strokeWidth={2} />
                                <Text style={styles.shortcutLinkLabelText}>
                                  {t('settingsDialog.voiceMode')}
                                </Text>
                              </View>
                              <TouchableOpacity
                                style={styles.shortcutOpenButton}
                                onPress={() => openShortcutUrl(voiceUrl)}
                              >
                                <Text style={styles.shortcutOpenButtonText}>
                                  {t('common.action.open')}
                                </Text>
                              </TouchableOpacity>
                            </View>
                            <Text selectable style={styles.shortcutUrlText}>
                              {voiceUrl}
                            </Text>
                          </View>

                          <View style={styles.shortcutLinkBlock}>
                            <View style={styles.shortcutLinkRow}>
                              <View style={styles.shortcutLinkLabel}>
                                <MessageSquare size={14} color="#38bdf8" strokeWidth={2} />
                                <Text style={styles.shortcutLinkLabelText}>
                                  {t('settingsDialog.textMode')}
                                </Text>
                              </View>
                              <TouchableOpacity
                                style={styles.shortcutOpenButton}
                                onPress={() => openShortcutUrl(textUrl)}
                              >
                                <Text style={styles.shortcutOpenButtonText}>
                                  {t('common.action.open')}
                                </Text>
                              </TouchableOpacity>
                            </View>
                            <Text selectable style={styles.shortcutUrlText}>
                              {textUrl}
                            </Text>
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              ) : null}

              {/* Language Section */}
              <View style={styles.providerSettingsSection}>
                <View style={styles.providerSettingsHeader}>
                  <Globe size={16} color="#38bdf8" strokeWidth={2.2} />
                  <Text style={styles.providerSettingsTitle}>{t('settings.language')}</Text>
                </View>
                <Text style={styles.providerSettingsDescription}>
                  {t('settings.languageDescription')}
                </Text>
                <View style={styles.providerFieldContainer}>
                  <TouchableOpacity
                    style={styles.providerDropdownButton}
                    onPress={() => setShowLanguageDropdown(!showLanguageDropdown)}
                  >
                    <Text style={styles.providerDropdownText}>
                      {languagePreference === SYSTEM_LANGUAGE
                        ? t('settings.languageSystem')
                        : (LANGUAGE_METADATA[languagePreference as PrimaryLanguageCode]
                            ?.nativeName ?? languagePreference)}
                    </Text>
                    <ChevronDown
                      size={16}
                      color="#94a3b8"
                      strokeWidth={2.2}
                      style={{
                        transform: [{ rotate: showLanguageDropdown ? '180deg' : '0deg' }],
                      }}
                    />
                  </TouchableOpacity>
                  {showLanguageDropdown && (
                    <View style={styles.providerDropdownMenu}>
                      {/* System Default Option */}
                      <TouchableOpacity
                        style={styles.providerDropdownItem}
                        onPress={() => handleLanguageChange(SYSTEM_LANGUAGE)}
                      >
                        <View>
                          <Text style={styles.providerDropdownItemText}>
                            {t('settings.languageSystem')}
                          </Text>
                          <Text
                            style={[
                              styles.providerDropdownItemText,
                              { fontSize: 11, opacity: 0.6 },
                            ]}
                          >
                            {LANGUAGE_METADATA[getDeviceLanguage()]?.nativeName ??
                              getDeviceLanguage()}
                          </Text>
                        </View>
                        {languagePreference === SYSTEM_LANGUAGE && (
                          <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                        )}
                      </TouchableOpacity>
                      {/* Language Options */}
                      {Object.entries(LANGUAGE_METADATA).map(([code, meta]) => (
                        <TouchableOpacity
                          key={code}
                          style={styles.providerDropdownItem}
                          onPress={() => handleLanguageChange(code as PrimaryLanguageCode)}
                        >
                          <View>
                            <Text style={styles.providerDropdownItemText}>{meta.nativeName}</Text>
                            <Text
                              style={[
                                styles.providerDropdownItemText,
                                { fontSize: 11, opacity: 0.6 },
                              ]}
                            >
                              {meta.englishName}
                            </Text>
                          </View>
                          {languagePreference === code && (
                            <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                          )}
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>
              </View>

              {/* Data Section */}
              <View style={styles.dataSection}>
                <View style={styles.dataSectionHeader}>
                  <AlertTriangle size={16} color="#38bdf8" strokeWidth={2.2} />
                  <Text style={styles.dataSectionTitle}>{t('webApp.data')}</Text>
                </View>
                <Text style={styles.providerMetricsSubtitle}>
                  {t('settingsDialog.clearSessionDataDescription')}
                </Text>
                <TouchableOpacity
                  style={[
                    styles.clearSessionDataButton,
                    isClearingSessionData && styles.deleteAccountButtonDisabled,
                  ]}
                  onPress={confirmClearSessionData}
                  disabled={isClearingSessionData}
                >
                  {isClearingSessionData ? (
                    <ActivityIndicator size="small" color="#fee2e2" />
                  ) : (
                    <Text style={styles.clearSessionDataButtonText}>
                      {t('settingsDialog.clearAllSessions')}
                    </Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.deleteAccountButton,
                    isDeletingAccount && styles.deleteAccountButtonDisabled,
                  ]}
                  onPress={confirmDeleteAccount}
                  disabled={isDeletingAccount}
                >
                  {isDeletingAccount ? (
                    <ActivityIndicator size="small" color="#fee2e2" />
                  ) : (
                    <Text style={styles.deleteAccountButtonText}>
                      {t('settings.deleteAccount')}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>

          {/* Fixed Footer with Sign Out */}
          <View style={styles.accountDrawerFooter}>
            <TouchableOpacity style={styles.signOutButton} onPress={handleAccountSignOut}>
              <LogOut size={18} color="#38bdf8" strokeWidth={2.2} />
              <Text style={styles.signOutButtonLabel}>{t('common.auth.signOut')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </SlideOver>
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

  const loadRemoteDevices = useCallback(async () => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    setRemoteDevicesLoading(true);
    setRemoteDevicesError(null);
    try {
      const token = accessTokenRef.current;
      if (!token) {
        setRemoteDevices([]);
        return;
      }
      const bearer = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      const response = await fetch(`${API_BASE_URL}/users/me/devices`, {
        method: 'GET',
        headers: {
          Authorization: bearer,
          'Content-Type': 'application/json',
        },
        credentials: 'include',
      });

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        setRemoteDevicesError(errorPayload?.message || 'Failed to load devices');
        setRemoteDevices([]);
        return;
      }

      const payload = await response.json().catch(() => null);
      const devices = Array.isArray(payload?.devices) ? payload.devices : [];
      setRemoteDevices(devices);

      const existingActive = activeRemoteDeviceIdRef.current;
      const pinnedDeviceId = pinnedRemoteDeviceIdRef.current;
      const hasExistingActive = existingActive
        ? devices.some((device: RemoteDesktopDevice) => device.deviceId === existingActive)
        : false;
      const hasPinnedDevice = pinnedDeviceId
        ? devices.some((device: RemoteDesktopDevice) => device.deviceId === pinnedDeviceId)
        : false;
      const existingActiveHasSession = hasStoredRemoteSessionForDevice(
        remoteSessionByDeviceRef.current,
        existingActive
      );
      const preferredDeviceId = pickPreferredRemoteDesktopDeviceId(
        devices,
        remoteSessionByDeviceRef.current,
        pinnedDeviceId ?? null
      );
      const preferredDeviceHasSession = hasStoredRemoteSessionForDevice(
        remoteSessionByDeviceRef.current,
        preferredDeviceId
      );
      const nextActiveDeviceId = hasPinnedDevice
        ? pinnedDeviceId
        : hasExistingActive && (existingActiveHasSession || !preferredDeviceHasSession)
          ? existingActive
          : (preferredDeviceId ??
            (pinnedDeviceId ? null : devices.length > 0 ? devices[0].deviceId : null));

      const legacySessionForNextActiveDevice =
        nextActiveDeviceId &&
        !remoteSessionByDeviceRef.current[nextActiveDeviceId] &&
        remoteSessionTokenRef.current &&
        remoteSessionIdRef.current
          ? {
              sessionId: remoteSessionIdRef.current,
              sessionToken: remoteSessionTokenRef.current,
              ...(encryptionKeysRef.current?.serverPublicKeyBase64
                ? { serverPublicKey: encryptionKeysRef.current.serverPublicKeyBase64 }
                : {}),
            }
          : null;

      if (nextActiveDeviceId && legacySessionForNextActiveDevice) {
        persistRemoteSessionMap({
          ...remoteSessionByDeviceRef.current,
          [nextActiveDeviceId]: legacySessionForNextActiveDevice,
        });
      }

      if (nextActiveDeviceId && nextActiveDeviceId !== activeRemoteDeviceIdRef.current) {
        applyRemoteSessionForDevice(nextActiveDeviceId, { reloadWebView: false });
      }

      // Migrate legacy session token to per-device map when we can identify the device
      if (
        nextActiveDeviceId &&
        !remoteSessionByDeviceRef.current[nextActiveDeviceId] &&
        remoteSessionTokenRef.current &&
        remoteSessionIdRef.current
      ) {
        const nextMap = {
          ...remoteSessionByDeviceRef.current,
          [nextActiveDeviceId]: {
            sessionId: remoteSessionIdRef.current,
            sessionToken: remoteSessionTokenRef.current,
          },
        };
        persistRemoteSessionMap(nextMap);
      }
    } catch (error) {
      console.warn('[remote-access] Failed to load devices:', error);
      setRemoteDevicesError('Failed to load devices');
    } finally {
      setRemoteDevicesLoading(false);
    }
  }, [applyRemoteSessionForDevice, hasSession, persistRemoteSessionMap]);

  const buildAuthHeaders = useCallback(
    (body?: unknown): Record<string, string> => {
      const token = accessTokenRef.current;
      const csrfToken = csrfTokenRef.current;
      const remoteSessionToken = remoteSessionTokenRef.current;
      const signingKeys = signingKeysRef.current;

      console.log('[buildAuthHeaders] Token:', token ? 'present' : 'missing');
      console.log('[buildAuthHeaders] CSRF token:', csrfToken ? csrfToken : 'missing');
      console.log(
        '[buildAuthHeaders] Remote session token:',
        remoteSessionToken ? 'present' : 'missing'
      );
      console.log('[buildAuthHeaders] Signing keys:', signingKeys ? 'present' : 'missing');

      if (!token || token.length === 0) {
        return {};
      }

      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      const headers: Record<string, string> = {
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };

      // Add CSRF token for non-GET requests
      if (csrfToken && csrfToken.length > 0) {
        headers['X-AGLIT-CSRF'] = csrfToken;
        console.log('[buildAuthHeaders] Added X-AGLIT-CSRF header');
      } else {
        console.warn('[buildAuthHeaders] No CSRF token available - request will fail!');
      }

      // Add 2FA remote session token if available (received from WebView after verification)
      if (remoteSessionToken && remoteSessionToken.length > 0) {
        headers['X-Aglit-Remote-Session'] = remoteSessionToken;
        console.log('[buildAuthHeaders] Added X-Aglit-Remote-Session header');
      }

      // Add request signing headers if signing keys are available
      if (signingKeys?.privateKeyBase64) {
        try {
          const nonce = generateNonce();
          const signature = signRequestWithKey(
            signingKeys.privateKeyBase64,
            body ?? {},
            nonce,
            signingKeys.algorithm ?? 'Ed25519'
          );
          headers['x-aglit-request-nonce'] = nonce;
          headers['x-aglit-request-signature'] = signature;
          console.log('[buildAuthHeaders] Added signing headers');
        } catch (error) {
          console.warn(
            '[buildAuthHeaders] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
            error
          );
          resetRemoteAccessCredentials('signing_failed');
        }
      }

      return headers;
    },
    [resetRemoteAccessCredentials]
  );

  const appendRemoteAccessDeviceId = useCallback(
    (url: string, overrideDeviceId?: string | null): string => {
      const deviceId = overrideDeviceId ?? activeRemoteDeviceIdRef.current;
      if (!deviceId) {
        return url;
      }
      const separator = url.includes('?') ? '&' : '?';
      return `${url}${separator}deviceId=${encodeURIComponent(deviceId)}`;
    },
    []
  );

  /**
   * Get signing headers for a mutating request.
   * Returns headers with nonce and signature if signing keys are available.
   */
  const getSigningHeaders = useCallback(
    (body: unknown): Record<string, string> => {
      const signingKeys = signingKeysRef.current;
      if (!signingKeys?.privateKeyBase64) {
        console.log('[getSigningHeaders] No signing keys available');
        return {};
      }

      try {
        const nonce = generateNonce();
        const signature = signRequestWithKey(
          signingKeys.privateKeyBase64,
          body,
          nonce,
          signingKeys.algorithm ?? 'Ed25519'
        );
        console.log('[getSigningHeaders] Generated signature for request');
        return {
          'x-aglit-request-nonce': nonce,
          'x-aglit-request-signature': signature,
        };
      } catch (error) {
        console.warn(
          '[getSigningHeaders] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
          error
        );
        resetRemoteAccessCredentials('signing_failed');
        return {};
      }
    },
    [resetRemoteAccessCredentials]
  );

  /**
   * Encrypt a request body for secure transmission.
   * Returns the encrypted envelope if encryption keys are available.
   */
  const encryptRequestBody = useCallback((body: unknown): unknown => {
    const encKeys = encryptionKeysRef.current;
    if (!encKeys?.privateKeyBase64 || !encKeys?.serverPublicKeyBase64) {
      console.log('[encryptRequestBody] No encryption keys available');
      return body;
    }

    try {
      // Get or derive the AES key
      let aesKey = derivedAesKeyRef.current;
      if (!aesKey) {
        aesKey = deriveAESKey(encKeys.privateKeyBase64, encKeys.serverPublicKeyBase64);
        derivedAesKeyRef.current = aesKey;
      }

      const encrypted = encryptPayload(aesKey, body);
      console.log('[encryptRequestBody] Encrypted request body');
      return encrypted;
    } catch (error) {
      console.warn('[encryptRequestBody] Failed to encrypt body:', error);
      return body;
    }
  }, []);

  /**
   * Decrypt response data if it's an encrypted envelope.
   * Returns the decrypted data or the original data if not encrypted.
   */
  const decryptResponseData = useCallback(<T,>(data: unknown): T => {
    if (!isEncryptedEnvelope(data)) {
      return data as T;
    }

    if (!derivedAesKeyRef.current) {
      console.warn('[decryptResponseData] Encrypted response but no AES key available');
      const error = new Error('no decryption key');
      throw error;
    }

    try {
      return decryptPayload(derivedAesKeyRef.current, data) as T;
    } catch (err) {
      // Re-throw with a message that isEncryptionKeyMismatchError can detect
      console.error('[decryptResponseData] Decryption failed - keys may be out of sync:', err);
      const error = new Error(
        `Decryption failed: ${err instanceof Error ? err.message : 'invalid ghash tag'}`
      );
      throw error;
    }
  }, []);

  const ensurePreviewAesKey = useCallback((): Uint8Array | null => {
    if (derivedAesKeyRef.current) {
      return derivedAesKeyRef.current;
    }
    const encryptionKeys = encryptionKeysRef.current;
    if (!encryptionKeys?.privateKeyBase64 || !encryptionKeys?.serverPublicKeyBase64) {
      return null;
    }
    try {
      const aesKey = deriveAESKey(
        encryptionKeys.privateKeyBase64,
        encryptionKeys.serverPublicKeyBase64
      );
      derivedAesKeyRef.current = aesKey;
      return aesKey;
    } catch (error) {
      console.warn('[preview] Failed to derive AES key for preview image:', error);
      return null;
    }
  }, []);

  const buildPreviewAssetHeaders = useCallback((): Record<string, string> => {
    const token = accessTokenRef.current;
    if (!token) {
      return {};
    }

    const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
    const headers: Record<string, string> = {
      Authorization: bearerToken,
      'X-Aglit-Authorization': bearerToken,
    };

    const remoteSessionToken = remoteSessionTokenRef.current;
    if (remoteSessionToken && remoteSessionToken.length > 0) {
      headers['X-Aglit-Remote-Session'] = remoteSessionToken;
    }

    const signingKeys = signingKeysRef.current;
    if (signingKeys?.privateKeyBase64) {
      try {
        const nonce = generateNonce();
        const signature = signRequestWithKey(
          signingKeys.privateKeyBase64,
          {},
          nonce,
          signingKeys.algorithm ?? 'Ed25519'
        );
        headers['x-aglit-request-nonce'] = nonce;
        headers['x-aglit-request-signature'] = signature;
      } catch (error) {
        console.warn('[preview] Failed to sign preview image request:', error);
      }
    }

    return headers;
  }, []);

  const fetchChatPreviewDataUrl = useCallback(
    async (previewUrl: string): Promise<string | null> => {
      if (!previewUrl) {
        return null;
      }

      const previewUrlWithDevice = appendRemoteAccessDeviceId(previewUrl);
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

  /**
   * Build a complete signed and optionally encrypted request.
   * Use for mutating requests to remote access endpoints.
   */
  const buildSignedRequest = useCallback(
    (
      method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
      body: unknown,
      options?: { encrypt?: boolean }
    ): { headers: Record<string, string>; body: string } => {
      const finalBody = options?.encrypt ? encryptRequestBody(body) : body;
      const signingHeaders = getSigningHeaders(finalBody);

      return {
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
          ...signingHeaders,
        },
        body: JSON.stringify(finalBody),
      };
    },
    [buildAuthHeaders, getSigningHeaders, encryptRequestBody]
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
        const token = accessTokenRef.current;
        if (!token) {
          throw new Error('Missing access token');
        }
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
        const headers = {
          ...signedRequest.headers,
          Authorization: signedRequest.headers.Authorization || bearerToken,
          'X-Aglit-Authorization': signedRequest.headers['X-Aglit-Authorization'] || bearerToken,
        };
        return fetch(toolUrl, {
          method: 'POST',
          headers,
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
          const token = accessTokenRef.current;
          const bearerToken = token
            ? token.startsWith('Bearer ')
              ? token
              : `Bearer ${token}`
            : '';
          return {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...(bearerToken ? { Authorization: bearerToken } : {}),
            },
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

  useEffect(() => {
    let cancelled = false;
    if (!hasSession) {
      setComputerMetrics(null);
      setComputerMetricsLoading(false);
      return () => {
        cancelled = true;
      };
    }
    if (!showAccountDrawer) {
      setComputerMetricsLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const refreshMetrics = async (initialLoad = false) => {
      if (initialLoad) {
        setComputerMetricsLoading(true);
      }
      try {
        const nextSnapshot = await fetchComputerMetricsSnapshot();
        if (!cancelled && nextSnapshot) {
          setComputerMetrics(nextSnapshot);
        }
      } catch {
        // Keep the last successful snapshot if a poll fails.
      } finally {
        if (initialLoad && !cancelled) {
          setComputerMetricsLoading(false);
        }
      }
    };

    void refreshMetrics(true);
    const interval = setInterval(() => {
      void refreshMetrics(false);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeRemoteDeviceId, fetchComputerMetricsSnapshot, hasSession, showAccountDrawer]);

  // State for pre-fetched HTML content (for faster loading like web app)
  const [chatHtmlContent, setChatHtmlContent] = useState<string | null>(null);
  const [chatHtmlTargetKey, setChatHtmlTargetKey] = useState<string | null>(null);
  const chatHtmlInFlightKeyRef = useRef<string | null>(null);
  const renderedChatTarget = activeChat ?? warmingChatTarget ?? mountedChatTarget;
  const activeChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(activeChat, activeRemoteDeviceId),
    [activeChat, activeRemoteDeviceId]
  );
  const renderedChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(renderedChatTarget, activeRemoteDeviceId),
    [renderedChatTarget, activeRemoteDeviceId]
  );

  const prefetchChatHtml = useCallback(
    async (target: ActiveChatTarget | null) => {
      if (!target || !hasSession) {
        return;
      }

      const targetKey = buildChatTargetCacheKey(target, activeRemoteDeviceId);
      if (!targetKey) {
        return;
      }

      if (chatHtmlTargetKey === targetKey && chatHtmlContent) {
        return;
      }

      if (chatHtmlInFlightKeyRef.current === targetKey) {
        return;
      }

      chatHtmlInFlightKeyRef.current = targetKey;
      try {
        const chatUrl = buildChatUrl(target.agentId, {
          sessionId: target.sessionId,
          context: target.context,
          examplePhraseFilter: target.examplePhraseFilter,
          mode: target.mode ?? undefined,
          deviceId: activeRemoteDeviceId,
        });

        console.log('[chatHtml] Prefetching HTML from:', chatUrl);

        const response = await fetchWithRetry(
          chatUrl,
          () => ({
            method: 'GET',
            headers: {
              Accept: 'text/html',
              'Cache-Control': 'no-cache',
              'X-Requested-With': 'XMLHttpRequest',
              ...buildAuthHeaders(),
            },
          }),
          {
            attempts: DEFAULT_FETCH_RETRY_ATTEMPTS,
            retryDelayMs: DEFAULT_FETCH_RETRY_DELAY_MS,
            onRetry: async (_, res) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
            onAccountDeleted: handleAccountDeleted,
          }
        );

        if (!response.ok) {
          throw new Error(`Failed to fetch chat HTML: ${response.status}`);
        }

        const html = await response.text();
        const sanitized = sanitizeRemoteChatHtml(html, target.agentId, {
          sessionId: target.sessionId,
          context: target.context,
          examplePhraseFilter: target.examplePhraseFilter,
          mode: target.mode ?? undefined,
          deviceId: activeRemoteDeviceId,
        });

        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }

        console.log('[chatHtml] Prefetch ready:', {
          target: target.title,
          sessionId: target.sessionId,
          length: html.length,
        });
        setChatHtmlTargetKey(targetKey);
        setChatHtmlContent(sanitized);
      } catch (error) {
        if (chatHtmlInFlightKeyRef.current !== targetKey) {
          return;
        }
        console.error('[chatHtml] Failed to prefetch HTML:', error);
      } finally {
        if (chatHtmlInFlightKeyRef.current === targetKey) {
          chatHtmlInFlightKeyRef.current = null;
        }
      }
    },
    [
      activeRemoteDeviceId,
      buildAuthHeaders,
      chatHtmlContent,
      chatHtmlTargetKey,
      hasSession,
      refreshAccessTokenSafely,
    ]
  );

  useEffect(() => {
    if (hasSession) {
      return;
    }
    chatHtmlInFlightKeyRef.current = null;
    setChatHtmlTargetKey(null);
    setChatHtmlContent(null);
    setMountedChatTarget(null);
    setLoadedChatTargetKey(null);
  }, [hasSession]);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      return;
    }
    if (!activeChat) {
      return;
    }
    void prefetchChatHtml(activeChat);
  }, [activeChat, prefetchChatHtml, accessTokenVersion]);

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

  const handleWebViewMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      if (!event?.nativeEvent?.data || Platform.OS === 'web') {
        return;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(event.nativeEvent.data);
      } catch (error) {
        console.warn('[notifications] Failed to parse message from WebView', error);
        return;
      }

      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        return;
      }

      // Forward WebView console logs to React Native console
      if (parsed.type === 'console') {
        const level = parsed.level || 'log';
        const message = parsed.message || '';
        const prefix = '[WebView]';
        switch (level) {
          case 'error':
            console.error(prefix, message);
            break;
          case 'warn':
            console.warn(prefix, message);
            break;
          case 'info':
            console.info(prefix, message);
            break;
          case 'debug':
            console.debug(prefix, message);
            break;
          default:
            console.log(prefix, message);
        }
        return;
      }

      if (parsed.type === 'remoteSessionCookiesCleared') {
        setRemoteSessionCookieResetKey(0);
        return;
      }

      if (parsed.type === 'analyticsEvent') {
        const eventName =
          typeof parsed.eventName === 'string' ? parsed.eventName : 'unknown_analytics_event';
        const params =
          parsed.params && typeof parsed.params === 'object'
            ? parsed.params
            : ({} as Record<string, unknown>);
        const timestamp = typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now();
        logAppEvent(eventName, {
          analytics_source: 'webview',
          webview_event_ts: timestamp,
          ...(params as MobileAnalyticsParams),
        });
        console.log('[WebViewAnalytics]', eventName, { timestamp, ...params });
        return;
      }

      if (parsed.type === 'requestCameraPermission') {
        const granted = await requestCameraPermission();
        logAppEvent('camera_permission_requested', { granted });
        if (chatWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          chatWebViewRef.current.injectJavaScript(
            `window.dispatchEvent(new CustomEvent('aglit-native-camera-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }
      if (parsed.type === 'requestMicrophonePermission') {
        const granted = await requestMicrophonePermission();
        logAppEvent('microphone_permission_requested', { granted });
        if (chatWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          chatWebViewRef.current.injectJavaScript(
            `window.dispatchEvent(new CustomEvent('aglit-native-microphone-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }

      if (parsed.type === 'REMOTE_CHAT_READY') {
        const transitionElapsedMs =
          typeof chatTransitionStartedAtRef.current === 'number'
            ? Date.now() - chatTransitionStartedAtRef.current
            : null;
        console.log('[chat] REMOTE_CHAT_READY received', {
          targetKey: renderedChatTargetKey,
          transitionElapsedMs,
        });
        if (renderedChatTargetKey) {
          setLoadedChatTargetKey(renderedChatTargetKey);
        }
        setChatReady(true);
        logAppEvent('chat_webview_ready');
        return;
      }

      if (parsed.type === 'mobileBackTapped') {
        logAppEvent('chat_mobile_back_tapped');
        closeChatModal();
        return;
      }

      if (parsed.type === 'openAnywhereAccessDialog') {
        console.log('[2FA] Opening native Anywhere Access dialog from WebView');
        if (!showAnywhereAccessDialog) {
          allowAnyDeviceForTwoFactorRef.current = true;
          twoFactorFlowRef.current = 'connect';
          setTwoFactorChallenge(null);
          setTwoFactorCode('');
          setTwoFactorError(null);
          autoTwoFactorRequestedRef.current = false;
          openedAnywhereAccessDialogRef.current = true;
          setShowAnywhereAccessDialog(true);
        }
        return;
      }

      if (parsed.type === 'remoteChatSessionChanged') {
        const nextSessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : '';
        const nextAgentId = normalizeAgentIdForMatch(
          typeof parsed.agentId === 'string' ? parsed.agentId : null
        );

        setActiveChat(previous => {
          if (!previous) {
            return previous;
          }
          const previousAgentId = normalizeAgentIdForMatch(previous.agentId);
          if (nextAgentId && previousAgentId && nextAgentId !== previousAgentId) {
            return previous;
          }
          if (!nextSessionId) {
            if (!previous.sessionId) {
              return previous;
            }
            return {
              ...previous,
              sessionId: undefined,
            };
          }
          if (previous.sessionId === nextSessionId) {
            return previous;
          }
          return {
            ...previous,
            sessionId: nextSessionId,
          };
        });
        return;
      }

      // Handle 2FA remote session token from WebView
      if (parsed.type === 'remoteSessionToken') {
        const token = typeof parsed.token === 'string' ? parsed.token.trim() : null;
        if (token && token.length > 0) {
          console.log('[2FA] Received remote session token from WebView');
          remoteSessionTokenRef.current = token;
          // Persist to secure storage for app restarts
          void SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, token).catch(err =>
            console.warn('[2FA] Failed to persist remote session token:', err)
          );
          syncRemoteSessionMapForActiveDevice(undefined, token);
        }
        return;
      }

      // Handle request signing from WebView (mobile bridge)
      if (parsed.type === 'signRequest') {
        const id = typeof parsed.id === 'string' ? parsed.id : null;
        const nonce = typeof parsed.nonce === 'string' ? parsed.nonce : null;
        const bodyJson = typeof parsed.bodyJson === 'string' ? parsed.bodyJson : '{}';
        const dataToSign =
          typeof parsed.dataToSign === 'string' && parsed.dataToSign.length > 0
            ? parsed.dataToSign
            : null;
        const signingKeys = signingKeysRef.current;
        let signature: string | null = null;
        let errorMessage: string | null = null;

        if (!id || !signingKeys?.privateKeyBase64) {
          errorMessage = 'missing_signing_keys';
        } else {
          try {
            if (dataToSign) {
              signature = signRawWithKey(
                signingKeys.privateKeyBase64,
                dataToSign,
                signingKeys.algorithm ?? 'Ed25519'
              );
            } else {
              if (!nonce) {
                throw new Error('missing_nonce');
              }
              let body: unknown = {};
              try {
                body = bodyJson ? JSON.parse(bodyJson) : {};
              } catch {
                body = bodyJson;
              }
              signature = signRequestWithKey(
                signingKeys.privateKeyBase64,
                body,
                nonce,
                signingKeys.algorithm ?? 'Ed25519'
              );
            }
          } catch (error) {
            errorMessage = String(error);
          }
        }

        if (chatWebViewRef.current?.injectJavaScript && id) {
          const payload = JSON.stringify({
            id,
            signature,
            error: errorMessage,
          });
          chatWebViewRef.current.injectJavaScript(
            `window.__AGLIT_HANDLE_SIGN_RESPONSE__ && window.__AGLIT_HANDLE_SIGN_RESPONSE__(${payload}); true;`
          );
        }
        return;
      }

      // Handle signing keys from WebView after successful 2FA
      // These keys enable request signing and are persisted for cross-reinstall authentication
      if (parsed.type === 'signingKeys') {
        const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : null;
        const privateKeyBase64 =
          typeof parsed.privateKeyBase64 === 'string' ? parsed.privateKeyBase64.trim() : null;
        const publicKeyBase64 =
          typeof parsed.publicKeyBase64 === 'string' ? parsed.publicKeyBase64.trim() : null;
        const algorithm =
          parsed.algorithm === 'RSA-SHA256'
            ? 'RSA-SHA256'
            : parsed.algorithm === 'Ed25519'
              ? 'Ed25519'
              : inferSigningAlgorithm(publicKeyBase64);

        if (privateKeyBase64 && publicKeyBase64) {
          console.log('[2FA] Received signing keys from WebView');
          signingKeysRef.current = { privateKeyBase64, publicKeyBase64, algorithm };
          // Persist to secure storage for cross-reinstall persistence
          void SecureStore.setItemAsync(
            SIGNING_KEYS_STORAGE_KEY,
            JSON.stringify({ privateKeyBase64, publicKeyBase64, algorithm })
          ).catch(err => console.warn('[2FA] Failed to persist signing keys:', err));
        }
        if (sessionId) {
          remoteSessionIdRef.current = sessionId;
          void SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, sessionId).catch(err =>
            console.warn('[2FA] Failed to persist remote session id:', err)
          );
        }
        syncRemoteSessionMapForActiveDevice(sessionId, undefined);
        return;
      }

      // Handle encryption key issues from WebView
      // Instead of immediately clearing keys, try to repair by re-injecting existing keys
      if (parsed.type === 'remoteSessionAuthRequired') {
        const reason = parsed.detail?.reason as string | undefined;
        console.warn('[2FA] Auth required from WebView, reason:', reason);

        // If no reason is provided (or signing is missing), let the WebView handle 2FA
        // to avoid reload loops while the user is verifying the device.
        if (!reason || reason === 'signing_key_missing' || reason === 'signature_required') {
          console.warn('[2FA] Auth event without actionable reason; skipping native repair');
          return;
        }

        // Guard against multiple simultaneous repair attempts
        if (authRepairInProgressRef.current) {
          console.log('[2FA] Auth repair already in progress, ignoring');
          return;
        }

        // Clear any pending reconnect timeout
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }

        // Check if this is a "connection lost" scenario (we had a valid session before)
        // vs a first-time setup scenario
        const isConnectionLost = hadValidSessionRef.current;
        const currentAttempt = reconnectAttemptRef.current;

        // If we've exceeded max reconnect attempts, show the connection lost dialog
        if (isConnectionLost && currentAttempt >= MAX_RECONNECT_ATTEMPTS) {
          console.warn(
            `[2FA] Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) exceeded, showing connection lost dialog`
          );
          // Clear keys and show connection lost error
          signingKeysRef.current = null;
          encryptionKeysRef.current = null;
          derivedAesKeyRef.current = null;
          forceNewChallengeRef.current = true;
          void SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
          remoteSessionTokenRef.current = null;
          setAgentsError(CONNECTION_LOST);
          setChatsError(CONNECTION_LOST);
          closeChatModal();
          return;
        }

        // If we have valid keys in memory, try re-injecting them into the WebView
        // This handles cases where the WebView lost state but keys are still valid
        const hasKeysInMemory =
          derivedAesKeyRef.current !== null && encryptionKeysRef.current !== null;

        if (hasKeysInMemory && reason === 'no_encryption_key') {
          // Only do immediate re-injection once, then count as reconnect attempt
          if (currentAttempt === 0) {
            console.log('[2FA] Attempting repair by re-injecting existing keys');
            reconnectAttemptRef.current = 1;
            // Force WebView remount to re-inject the keys via injectedJavaScriptBeforeContentLoaded
            setWebViewReloadKey(prev => prev + 1);
            return;
          }
          // If we're here again, the re-injected keys didn't work (desktop restarted)
          // Schedule a retry with backoff
          reconnectAttemptRef.current = currentAttempt + 1;
          const backoffDelay =
            RECONNECT_BACKOFF_MS[Math.min(currentAttempt, RECONNECT_BACKOFF_MS.length - 1)];
          console.log(
            `[2FA] Re-injected keys failed, scheduling retry ${currentAttempt + 1}/${MAX_RECONNECT_ATTEMPTS} in ${backoffDelay}ms`
          );
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;
            setWebViewReloadKey(prev => prev + 1);
          }, backoffDelay);
          return;
        }

        // Keys not in memory - try to load from SecureStore before giving up
        // This handles race condition where bootstrap hasn't completed yet
        console.log('[2FA] Keys not in memory, checking SecureStore...');
        authRepairInProgressRef.current = true;
        void (async () => {
          try {
            const storedEncryptionKeys = await SecureStore.getItemAsync(
              ENCRYPTION_KEYS_STORAGE_KEY
            );
            if (storedEncryptionKeys) {
              const storedParsed = JSON.parse(storedEncryptionKeys);
              if (
                storedParsed.privateKeyBase64 &&
                storedParsed.publicKeyBase64 &&
                storedParsed.serverPublicKeyBase64
              ) {
                console.log('[2FA] Found keys in SecureStore, restoring to memory');
                encryptionKeysRef.current = {
                  privateKeyBase64: storedParsed.privateKeyBase64,
                  publicKeyBase64: storedParsed.publicKeyBase64,
                  serverPublicKeyBase64: storedParsed.serverPublicKeyBase64,
                };
                derivedAesKeyRef.current = deriveAESKey(
                  storedParsed.privateKeyBase64,
                  storedParsed.serverPublicKeyBase64
                );
                // Sync private key to native storage for background notification decryption
                if (SharedKeychainModule) {
                  void SharedKeychainModule.storeEncryptionKey(storedParsed.privateKeyBase64).catch(
                    err =>
                      console.warn('[2FA] Failed to sync encryption key to shared keychain:', err)
                  );
                }
                // Also try to restore signing keys
                const storedSigningKeys = await SecureStore.getItemAsync(SIGNING_KEYS_STORAGE_KEY);
                if (storedSigningKeys) {
                  const signingParsed = JSON.parse(storedSigningKeys);
                  if (signingParsed.privateKeyBase64 && signingParsed.publicKeyBase64) {
                    const algorithm =
                      signingParsed.algorithm === 'RSA-SHA256'
                        ? 'RSA-SHA256'
                        : signingParsed.algorithm === 'Ed25519'
                          ? 'Ed25519'
                          : inferSigningAlgorithm(signingParsed.publicKeyBase64);
                    signingKeysRef.current = {
                      privateKeyBase64: signingParsed.privateKeyBase64,
                      publicKeyBase64: signingParsed.publicKeyBase64,
                      algorithm,
                    };
                    console.log('[2FA] Also restored signing keys');
                  }
                }
                // Force WebView remount with restored keys
                authRepairInProgressRef.current = false;
                reconnectAttemptRef.current = 1; // Count this as first attempt
                setWebViewReloadKey(prev => prev + 1);
                return;
              }
            }
            // Keys not in SecureStore either - check if this is connection lost or first-time
            authRepairInProgressRef.current = false;
            if (isConnectionLost) {
              console.warn('[2FA] Keys not in SecureStore but had valid session - connection lost');
              setAgentsError(CONNECTION_LOST);
              setChatsError(CONNECTION_LOST);
            } else {
              console.warn('[2FA] Keys not in SecureStore, forcing re-auth');
              forceNewChallengeRef.current = true;
            }
            signingKeysRef.current = null;
            encryptionKeysRef.current = null;
            derivedAesKeyRef.current = null;
            void SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY).catch(() => {});
            void SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY).catch(() => {});
            void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
            remoteSessionTokenRef.current = null;
            closeChatModal();
          } catch (err) {
            console.warn('[2FA] Failed to check SecureStore:', err);
            // On error, force re-auth as fallback
            authRepairInProgressRef.current = false;
            signingKeysRef.current = null;
            encryptionKeysRef.current = null;
            derivedAesKeyRef.current = null;
            forceNewChallengeRef.current = true;
            closeChatModal();
          }
        })();
        return;
      }

      if (parsed.type !== 'publicChatSessionStatus') {
        return;
      }

      const payload = parsed.payload ?? {};
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : null;
      if (!sessionId || payload.status !== 'completed') {
        return;
      }

      const handledSessions = handledSessionNotificationsRef.current;
      if (handledSessions.has(sessionId)) {
        return;
      }
      handledSessions.add(sessionId);

      try {
        let permissionStatus: string | null = notificationsEnabled ? 'granted' : null;
        if (!notificationsEnabled) {
          const existing = await Notifications.getPermissionsAsync();
          permissionStatus = existing.status;
          if (existing.status !== 'granted' && existing.canAskAgain) {
            const requested = await Notifications.requestPermissionsAsync();
            permissionStatus = requested.status;
            if (requested.status === 'granted') {
              setNotificationsEnabled(true);
            }
          } else if (existing.status === 'granted') {
            setNotificationsEnabled(true);
          }
        }

        if (permissionStatus !== 'granted') {
          return;
        }

        const agentName =
          typeof payload.agentName === 'string' ? payload.agentName.trim() : undefined;
        const title =
          typeof payload.title === 'string' && payload.title.trim().length > 0
            ? payload.title
            : agentName && agentName.length > 0
              ? `${agentName} conversation`
              : 'Conversation complete';

        const body =
          agentName && agentName.length > 0
            ? `${agentName} finished responding.`
            : 'Chat session finished. Tap to review the answer.';

        const thumbnailUrl =
          typeof payload.thumbnailUrl === 'string' ? payload.thumbnailUrl.trim() : null;
        const absoluteThumbnailUrl = toAbsoluteUrl(thumbnailUrl);
        const attachments =
          absoluteThumbnailUrl && Platform.OS === 'ios'
            ? [{ identifier: 'preview', url: absoluteThumbnailUrl, type: 'image' as const }]
            : undefined;

        await Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            data: {
              sessionId,
              agentId: payload.agentId ?? null,
              status: payload.status,
              thumbnailUrl: absoluteThumbnailUrl ?? null,
            },
            attachments,
          },
          trigger: null,
        });
      } catch (error) {
        console.warn('[notifications] Failed to schedule completion notification', error);
      }
    },
    [
      closeChatModal,
      logAppEvent,
      notificationsEnabled,
      renderedChatTargetKey,
      setShowAnywhereAccessDialog,
      setLoadedChatTargetKey,
      setNotificationsEnabled,
      setChatReady,
      showAnywhereAccessDialog,
      setTwoFactorChallenge,
      setTwoFactorCode,
      setTwoFactorError,
      syncRemoteSessionMapForActiveDevice,
    ]
  );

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

  const cancelPendingChatSchedule = useCallback(() => {
    const interactionHandle = pendingChatInteractionRef.current;
    if (interactionHandle && typeof interactionHandle.cancel === 'function') {
      interactionHandle.cancel();
    }
    pendingChatInteractionRef.current = null;
    if (pendingChatTimeoutRef.current) {
      clearTimeout(pendingChatTimeoutRef.current);
      pendingChatTimeoutRef.current = null;
    }
  }, []);

  const cancelWarmChatOpen = useCallback(() => {
    if (warmChatOpenTimeoutRef.current) {
      clearTimeout(warmChatOpenTimeoutRef.current);
      warmChatOpenTimeoutRef.current = null;
    }
  }, []);

  const openBuilderChat = useCallback(
    (target: ActiveChatTarget) => {
      cancelWarmChatOpen();
      chatTransitionStartedAtRef.current = Date.now();
      console.log('[chat] opening', target);
      logAppEvent('chat_overlay_opened', {
        chat_mode: target.mode ?? 'chat',
        has_session_id: Boolean(target.sessionId),
        has_context: Boolean(target.context),
      });
      setMountedChatTarget(target);
      setWarmingChatTarget(target);
      setActiveChat(target);
    },
    [cancelWarmChatOpen, logAppEvent]
  );

  const flushPendingChatTarget = useCallback(() => {
    const target = pendingChatTargetRef.current;
    if (!target) {
      return;
    }
    pendingChatTargetRef.current = null;
    openBuilderChat(target);
  }, [openBuilderChat]);

  const scheduleChatActivation = useCallback(
    (target: ActiveChatTarget, delayMs: number) => {
      pendingChatTargetRef.current = target;
      cancelPendingChatSchedule();
      if (!pendingChatTargetRef.current) {
        return;
      }

      pendingChatInteractionRef.current = InteractionManager.runAfterInteractions(() => {
        pendingChatInteractionRef.current = null;
        if (pendingChatTimeoutRef.current) {
          clearTimeout(pendingChatTimeoutRef.current);
          pendingChatTimeoutRef.current = null;
        }
        console.log('[chat] interaction complete, opening chat');
        flushPendingChatTarget();
      });

      pendingChatTimeoutRef.current = setTimeout(() => {
        if (
          pendingChatInteractionRef.current &&
          typeof pendingChatInteractionRef.current.cancel === 'function'
        ) {
          pendingChatInteractionRef.current.cancel();
          pendingChatInteractionRef.current = null;
        }
        console.log('[chat] fallback activation firing');
        flushPendingChatTarget();
        if (pendingChatTimeoutRef.current) {
          clearTimeout(pendingChatTimeoutRef.current);
          pendingChatTimeoutRef.current = null;
        }
      }, delayMs);
    },
    [cancelPendingChatSchedule, flushPendingChatTarget]
  );

  const createRootAgentChatTarget = useCallback(
    (
      contextId: RootAgentContextId,
      title: string,
      options?: { extraContext?: string | null; sessionId?: string | null }
    ): ActiveChatTarget => {
      const extraSegments = options?.extraContext ? [options.extraContext] : [];
      const session = buildRootAgentSession(contextId, extraSegments);
      console.log('[createRootAgentChatTarget] session:', {
        contextId,
        sessionContext: session.sessionContext?.slice(0, 50),
        examplePhraseTagFilter: session.examplePhraseTagFilter,
        definition: session.definition?.id,
      });
      const resolvedAgent = resolveAgentTarget(ROOT_AGENT_ID, activeRemoteDeviceIdRef.current);
      const target: ActiveChatTarget = {
        agentId: resolvedAgent.agentId,
        title,
        sessionId: options?.sessionId ?? undefined,
        context: session.sessionContext ?? null,
        examplePhraseFilter: session.examplePhraseTagFilter ?? null,
      };
      const builderType = contextId.startsWith('tool_builder')
        ? 'tool'
        : contextId.startsWith('agent_builder')
          ? 'agent'
          : contextId.startsWith('task_builder')
            ? 'task'
            : contextId.includes('browser')
              ? 'browser'
              : contextId.includes('container')
                ? 'container'
                : 'other';
      logAppEvent('builder_chat_started', {
        builder_context: contextId,
        builder_type: builderType,
      });
      if (builderType === 'tool') {
        logAppEvent('tool_builder_opened', {
          builder_context: contextId,
        });
      }
      console.log('[createRootAgentChatTarget] target:', {
        agentId: target.agentId,
        title: target.title,
        examplePhraseFilter: target.examplePhraseFilter,
      });
      return target;
    },
    [logAppEvent]
  );

  const queueActiveChat = useCallback(
    (target: ActiveChatTarget) => {
      const hadOverlay = showNavDrawer || showAccountDrawer;
      const targetKey = buildChatTargetCacheKey(target, activeRemoteDeviceId);
      const hasOptimisticSnapshot =
        Boolean(target.initialSessionSnapshot) &&
        ((target.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
          (target.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      setMountedChatTarget(target);
      setWarmingChatTarget(target);
      console.log('[chat] queue target', {
        agentId: target.agentId,
        sessionId: target.sessionId,
        examplePhraseFilter: target.examplePhraseFilter,
        context: target.context?.slice(0, 50),
        openLoadingImmediately: target.openLoadingImmediately === true,
        hadOverlay,
      });
      if (!hadOverlay) {
        cancelPendingChatSchedule();
        pendingChatTargetRef.current = null;
        if (hasOptimisticSnapshot || target.openLoadingImmediately === true) {
          openBuilderChat(target);
          return;
        }
        if (targetKey && loadedChatTargetKey === targetKey) {
          openBuilderChat(target);
          return;
        }
        cancelWarmChatOpen();
        setActiveChat(null);
        warmChatOpenTimeoutRef.current = setTimeout(() => {
          warmChatOpenTimeoutRef.current = null;
          console.log('[chat] warm fallback opening visible overlay', {
            agentId: target.agentId,
            sessionId: target.sessionId,
          });
          openBuilderChat(target);
        }, CHAT_WARM_OPEN_TIMEOUT_MS);
        return;
      }

      cancelPendingChatSchedule();
      pendingChatTargetRef.current = target;
    },
    [
      activeRemoteDeviceId,
      loadedChatTargetKey,
      openBuilderChat,
      cancelPendingChatSchedule,
      cancelWarmChatOpen,
      showAccountDrawer,
      showNavDrawer,
    ]
  );

  useEffect(() => {
    const pending = pendingChatTargetRef.current;
    if (!pending) {
      return;
    }
    if (showNavDrawer || showAccountDrawer) {
      return;
    }
    scheduleChatActivation(pending, CHAT_OPEN_FALLBACK_DELAY_MS);
  }, [showNavDrawer, showAccountDrawer, scheduleChatActivation]);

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

  const syncMountedWebViewBridgeState = useCallback(
    (reason: string): boolean => {
      if (!mountedChatTarget || !chatWebViewRef.current?.injectJavaScript) {
        return false;
      }

      const accessToken = accessTokenRef.current || '';
      const normalizedEmail = userEmail ? userEmail.trim().toLowerCase() : '';
      const signingKeys = signingKeysRef.current;
      const normalizedSigningKeys =
        signingKeys && signingKeys.publicKeyBase64
          ? {
              ...signingKeys,
              algorithm:
                signingKeys.algorithm ?? inferSigningAlgorithm(signingKeys.publicKeyBase64),
            }
          : null;
      const encryptionKeys = encryptionKeysRef.current;
      const aesKeyBase64 = derivedAesKeyRef.current
        ? arrayBufferToBase64(derivedAesKeyRef.current)
        : null;
      const mobileAppState = AppState.currentState;
      const runtimeUpdateScript = `
(function () {
  try {
    var accessToken = ${JSON.stringify(accessToken)};
    if (accessToken && accessToken.length > 0) {
      var rawAccessToken = accessToken.startsWith('Bearer ') ? accessToken.slice(7) : accessToken;
      window.__AGLIT_REMOTE_USER_TOKEN__ = rawAccessToken;
      document.cookie =
        'aglit_access_token=' + encodeURIComponent(rawAccessToken) + '; path=/; SameSite=Lax';
    }
    var userEmail = ${JSON.stringify(normalizedEmail)};
    if (userEmail && userEmail.length > 0) {
      window.__AGLIT_REMOTE_USER_EMAIL__ = userEmail;
      try {
        window.localStorage.setItem('aglit.remoteUser.email', userEmail);
      } catch (error) {
        // ignore storage failures
      }
    }
    var remoteSessionId = ${JSON.stringify(remoteSessionIdRef.current)};
    if (remoteSessionId) {
      window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = remoteSessionId;
    }
    var remoteSessionToken = ${JSON.stringify(remoteSessionTokenRef.current)};
    if (remoteSessionToken) {
      window.__AGLIT_REMOTE_SESSION_TOKEN__ = remoteSessionToken;
    }
    var remoteClientId = ${JSON.stringify(clientInstanceIdRef.current)};
    if (remoteClientId) {
      window.__AGLIT_REMOTE_CLIENT_ID__ = remoteClientId;
    }
    var signingKeys = ${JSON.stringify(normalizedSigningKeys)};
    if (signingKeys) {
      window.__AGLIT_RESTORED_SIGNING_KEYS__ = signingKeys;
    }
    var aesKeyBase64 = ${JSON.stringify(aesKeyBase64)};
    var encryptionKeys = ${JSON.stringify(encryptionKeys)};
    if (aesKeyBase64) {
      window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
        aesKeyBase64: aesKeyBase64,
        publicKeyBase64:
          encryptionKeys && encryptionKeys.publicKeyBase64
            ? encryptionKeys.publicKeyBase64
            : undefined,
      };
    }
    var mobileAppState = ${JSON.stringify(mobileAppState)};
    window.__AGLIT_MOBILE_APP_STATE__ = mobileAppState;
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
          detail: { reason: ${JSON.stringify(reason)} },
        })
      );
      window.dispatchEvent(
        new CustomEvent('aglitMobileAppStateChange', {
          detail: {
            state: mobileAppState,
            reason: ${JSON.stringify(reason)}
          },
        })
      );
    }
    console.log('[aglit-mobile] Synced runtime bridge state', ${JSON.stringify(reason)});
  } catch (error) {
    console.warn('aglit-mobile-runtime-sync-error', error);
  }
})();
true;
      `;

      chatWebViewRef.current.injectJavaScript(runtimeUpdateScript);
      return true;
    },
    [mountedChatTarget, userEmail]
  );

  const syncMountedWebViewAppState = useCallback(
    (nextState: string, reason: string): boolean => {
      if (!mountedChatTarget || !chatWebViewRef.current?.injectJavaScript) {
        return false;
      }

      const runtimeUpdateScript = `
(function () {
  try {
    var mobileAppState = ${JSON.stringify(nextState)};
    window.__AGLIT_MOBILE_APP_STATE__ = mobileAppState;
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('aglitMobileAppStateChange', {
          detail: {
            state: mobileAppState,
            reason: ${JSON.stringify(reason)}
          },
        })
      );
    }
    console.log('[aglit-mobile] Synced app state', mobileAppState, ${JSON.stringify(reason)});
  } catch (error) {
    console.warn('aglit-mobile-app-state-sync-error', error);
  }
})();
true;
      `;

      chatWebViewRef.current.injectJavaScript(runtimeUpdateScript);
      return true;
    },
    [mountedChatTarget]
  );

  useEffect(() => {
    if (!mountedChatTarget) {
      return;
    }
    if (!accessTokenRef.current) {
      return;
    }
    if (webViewAuthVersionRef.current === accessTokenVersion) {
      return;
    }
    webViewAuthVersionRef.current = accessTokenVersion;
    if (!syncMountedWebViewBridgeState('access-token-updated')) {
      setWebViewReloadKey(prev => prev + 1);
    }
  }, [accessTokenVersion, mountedChatTarget, syncMountedWebViewBridgeState]);

  useEffect(() => {
    if (!mountedChatTarget) {
      return;
    }
    const normalizedEmail = userEmail ? userEmail.trim().toLowerCase() : null;
    if (!normalizedEmail) {
      return;
    }
    if (webViewUserEmailRef.current === normalizedEmail) {
      return;
    }
    webViewUserEmailRef.current = normalizedEmail;
    if (!syncMountedWebViewBridgeState('user-email-updated')) {
      setWebViewReloadKey(prev => prev + 1);
    }
  }, [mountedChatTarget, syncMountedWebViewBridgeState, userEmail]);

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return undefined;
    }

    const subscription = AppState.addEventListener('change', nextState => {
      setAppLifecycleState(nextState);
      if (nextState !== 'active') {
        setChatReady(false);
      }
      void syncMountedWebViewAppState(nextState, 'app-state-change');
    });

    return () => subscription.remove();
  }, [syncMountedWebViewAppState]);

  useEffect(
    () => () => {
      cancelPendingChatSchedule();
      pendingChatTargetRef.current = null;
      refreshInFlightRef.current = null;
    },
    [cancelPendingChatSchedule]
  );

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

  useEffect(() => {
    const bootstrap = async () => {
      try {
        const storedRefreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_STORAGE_KEY);
        const storedEmail = await SecureStore.getItemAsync(USER_EMAIL_STORAGE_KEY);
        const storedProvider = await SecureStore.getItemAsync(OAUTH_PROVIDER_STORAGE_KEY);
        const storedCsrfToken = await SecureStore.getItemAsync(CSRF_TOKEN_STORAGE_KEY);
        const storedRemoteSessionToken = await SecureStore.getItemAsync(
          REMOTE_SESSION_TOKEN_STORAGE_KEY
        );
        const storedRemoteSessionId = await SecureStore.getItemAsync(REMOTE_SESSION_ID_STORAGE_KEY);
        const storedSessionMap = await SecureStore.getItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY);
        const storedActiveDeviceId = await SecureStore.getItemAsync(
          ACTIVE_REMOTE_DEVICE_STORAGE_KEY
        );
        const storedClientInstanceId = await SecureStore.getItemAsync(CLIENT_INSTANCE_STORAGE_KEY);

        if (storedEmail) {
          setUserEmail(storedEmail);
        }
        if (storedProvider === 'google' || storedProvider === 'apple') {
          oauthProviderRef.current = storedProvider;
        }
        if (storedCsrfToken) {
          csrfTokenRef.current = storedCsrfToken;
          console.log('[auth] Restored CSRF token from storage');
        }
        if (storedSessionMap) {
          try {
            const parsed = JSON.parse(storedSessionMap);
            if (parsed && typeof parsed === 'object') {
              remoteSessionByDeviceRef.current = parsed as Record<string, RemoteSessionRecord>;
              setRemoteSessionByDevice(remoteSessionByDeviceRef.current);
            }
          } catch (parseError) {
            console.warn('[auth] Failed to parse stored remote session map:', parseError);
          }
        }

        if (storedActiveDeviceId && storedActiveDeviceId.trim().length > 0) {
          activeRemoteDeviceIdRef.current = storedActiveDeviceId.trim();
          setActiveRemoteDeviceId(activeRemoteDeviceIdRef.current);
        }

        const activeSession =
          activeRemoteDeviceIdRef.current &&
          remoteSessionByDeviceRef.current[activeRemoteDeviceIdRef.current]
            ? remoteSessionByDeviceRef.current[activeRemoteDeviceIdRef.current]
            : null;
        const activeServerPublicKey =
          activeSession?.serverPublicKey && typeof activeSession.serverPublicKey === 'string'
            ? activeSession.serverPublicKey
            : null;

        if (activeSession?.sessionToken && activeSession.sessionId) {
          remoteSessionTokenRef.current = activeSession.sessionToken;
          remoteSessionIdRef.current = activeSession.sessionId;
          console.log('[auth] Restored remote session token for active device');
          if (!syncMountedWebViewBridgeState('bootstrap-restore-active-remote-session')) {
            setWebViewReloadKey(prev => prev + 1);
          }
        } else if (storedRemoteSessionToken) {
          remoteSessionTokenRef.current = storedRemoteSessionToken;
          console.log('[auth] Restored remote session token from legacy storage');
          if (!syncMountedWebViewBridgeState('bootstrap-restore-legacy-remote-session')) {
            setWebViewReloadKey(prev => prev + 1);
          }
        }
        if (storedClientInstanceId && storedClientInstanceId.trim().length > 0) {
          clientInstanceIdRef.current = storedClientInstanceId.trim();
        } else if (!clientInstanceIdRef.current) {
          const newClientId = generateNonce();
          clientInstanceIdRef.current = newClientId;
          void SecureStore.setItemAsync(CLIENT_INSTANCE_STORAGE_KEY, newClientId).catch(() => {});
        }
        // Load signing keys for device authentication
        const storedSigningKeys = await SecureStore.getItemAsync(SIGNING_KEYS_STORAGE_KEY);
        if (storedSigningKeys) {
          try {
            const parsed = JSON.parse(storedSigningKeys);
            if (parsed.privateKeyBase64 && parsed.publicKeyBase64) {
              const algorithm =
                parsed.algorithm === 'RSA-SHA256'
                  ? 'RSA-SHA256'
                  : parsed.algorithm === 'Ed25519'
                    ? 'Ed25519'
                    : inferSigningAlgorithm(parsed.publicKeyBase64);
              signingKeysRef.current = {
                privateKeyBase64: parsed.privateKeyBase64,
                publicKeyBase64: parsed.publicKeyBase64,
                algorithm,
              };
              console.log('[auth] Restored device signing keys from storage');
            }
          } catch (parseError) {
            console.warn('[auth] Failed to parse stored signing keys:', parseError);
          }
        }
        // Load encryption keys for e2e encryption
        const storedEncryptionKeys = await SecureStore.getItemAsync(ENCRYPTION_KEYS_STORAGE_KEY);
        if (storedEncryptionKeys) {
          try {
            const parsed = JSON.parse(storedEncryptionKeys);
            if (parsed.privateKeyBase64 && parsed.publicKeyBase64 && parsed.serverPublicKeyBase64) {
              encryptionKeysRef.current = {
                privateKeyBase64: parsed.privateKeyBase64,
                publicKeyBase64: parsed.publicKeyBase64,
                serverPublicKeyBase64: parsed.serverPublicKeyBase64,
              };
              // Pre-derive AES key for faster encryption
              derivedAesKeyRef.current = deriveAESKey(
                parsed.privateKeyBase64,
                parsed.serverPublicKeyBase64
              );
              console.log('[auth] Restored device encryption keys from storage');
              // Mark that we had a valid session (for connection lost detection)
              hadValidSessionRef.current = true;
              // Sync private key to native storage for background notification decryption
              if (SharedKeychainModule) {
                void SharedKeychainModule.storeEncryptionKey(parsed.privateKeyBase64).catch(err =>
                  console.warn('[auth] Failed to sync encryption key to shared keychain:', err)
                );
              }
              if (!syncMountedWebViewBridgeState('bootstrap-restore-encryption-keys')) {
                // Force WebView reload only when there is no mounted instance to update.
                setWebViewReloadKey(prev => prev + 1);
              }
            }
          } catch (parseError) {
            console.warn('[auth] Failed to parse stored encryption keys:', parseError);
          }
        }
        if (
          activeServerPublicKey &&
          encryptionKeysRef.current?.privateKeyBase64 &&
          encryptionKeysRef.current.serverPublicKeyBase64 !== activeServerPublicKey
        ) {
          encryptionKeysRef.current = {
            ...encryptionKeysRef.current,
            serverPublicKeyBase64: activeServerPublicKey,
          };
          derivedAesKeyRef.current = deriveAESKey(
            encryptionKeysRef.current.privateKeyBase64,
            activeServerPublicKey
          );
          void SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(encryptionKeysRef.current)
          ).catch(() => {});
          if (!syncMountedWebViewBridgeState('bootstrap-refresh-server-public-key')) {
            setWebViewReloadKey(prev => prev + 1);
          }
        }
        if (!remoteSessionIdRef.current && storedRemoteSessionId) {
          remoteSessionIdRef.current = storedRemoteSessionId;
          console.log('[auth] Restored remote session ID from legacy storage');
        }
        if (storedRefreshToken) {
          refreshTokenRef.current = storedRefreshToken;
          setHasSession(true);
          setAuthError(null);
          setIsRestoringSession(true);
          await refreshAccessToken();
        } else {
          setHasSession(false);
          setIsRestoringSession(false);
        }
      } catch (error) {
        console.warn('Failed to bootstrap auth tokens', error);
        setHasSession(false);
        setIsRestoringSession(false);
      }
    };

    void bootstrap();

    return () => {
      clearRefreshTimer();
    };
  }, [clearRefreshTimer, refreshAccessToken]);

  const finalizeWithAuthorizationCode = useCallback(
    async (
      authorizationCode: string,
      options?: {
        includeWebRedirectUri?: boolean;
      }
    ) => {
      console.log('[auth] finalizeWithAuthorizationCode starting...');
      console.log('[auth] API_BASE_URL:', API_BASE_URL);

      const oauthRequest: CreateUserWithOAuthRequest & { redirectUri?: string } = {
        provider: 'google',
        authorizationCode,
      };
      const shouldIncludeRedirectUri = Platform.OS === 'web' || options?.includeWebRedirectUri;
      // Browser-based OAuth (web + Android fallback) must include the same redirect URI used
      // during authorization. Native Google Sign-In should omit this field.
      if (shouldIncludeRedirectUri) {
        oauthRequest.redirectUri = GOOGLE_OAUTH_REDIRECT_URI;
      }

      console.log('[auth] Making OAuth exchange request...');
      const exchangeResponse = await fetchWithRetry(
        `${API_BASE_URL}/users/create-with-oauth`,
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        }),
        {
          onRetry: async (attempt, res) => {
            console.log(`[auth] OAuth exchange retry attempt ${attempt}, status: ${res?.status}`);
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      console.log('[auth] OAuth exchange response received, status:', exchangeResponse.status);

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error('[auth] OAuth exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete OAuth exchange.');
      }

      const payload: AuthPayload = await exchangeResponse.json();
      console.log('[auth] OAuth exchange successful, applying auth payload...');

      // Extract and store CSRF token from payload
      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(CSRF_TOKEN_STORAGE_KEY, payload.csrfToken);
        console.log('[auth] CSRF token extracted and stored');
      } else {
        console.warn('[auth] No CSRF token found in OAuth response');
      }

      // Store the OAuth provider for token refresh
      oauthProviderRef.current = 'google';
      await SecureStore.setItemAsync(OAUTH_PROVIDER_STORAGE_KEY, 'google');
      await applyAuthPayload(payload);
      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
      console.log('[auth] OAuth exchange completed, auth state updated.');
    },
    [applyAuthPayload, scheduleRefresh, buildAuthHeaders, refreshAccessTokenSafely]
  );

  useEffect(() => {
    finalizeWithAuthorizationCodeRef.current = finalizeWithAuthorizationCode;
  }, [finalizeWithAuthorizationCode]);

  const startAndroidGoogleBrowserOAuthFallback = useCallback(async () => {
    const state = createNativeGoogleOAuthState();
    pendingGoogleBrowserOAuthStateRef.current = {
      value: state,
      createdAtMs: Date.now(),
    };
    const authUrl = buildNativeGoogleOAuthAuthorizeUrl(state);
    console.warn('[auth] Falling back to browser OAuth flow for Google Sign-In', {
      redirectUri: GOOGLE_OAUTH_REDIRECT_URI,
      callbackUrl: GOOGLE_NATIVE_CALLBACK_URL,
    });
    try {
      await Linking.openURL(authUrl);
    } catch (error) {
      pendingGoogleBrowserOAuthStateRef.current = null;
      throw error;
    }
  }, []);

  // Apple Sign In - exchanges identity token for session
  const finalizeWithAppleAuth = useCallback(
    async (params: {
      identityToken: string;
      authorizationCode?: string;
      firstName?: string;
      lastName?: string;
    }) => {
      const oauthRequest: CreateUserWithOAuthRequest = {
        provider: 'apple',
        identityToken: params.identityToken,
        authorizationCode: params.authorizationCode,
        redirectUri: APPLE_OAUTH_REDIRECT_URI,
        firstName: params.firstName,
        lastName: params.lastName,
      };
      const exchangeResponse = await fetchWithRetry(
        `${API_BASE_URL}/users/create-with-oauth`,
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        }),
        {
          onRetry: async (_, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error('[auth] Apple OAuth exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete Apple Sign In.');
      }

      const payload: AuthPayload & { sessionId?: string } = await exchangeResponse.json();
      console.log('[auth] Apple OAuth exchange successful, applying auth payload...', {
        hasSessionId: !!payload.sessionId,
        hasRefreshToken: !!payload.refreshToken,
        hasCsrfToken: !!payload.csrfToken,
      });

      // Extract and store CSRF token from payload
      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(CSRF_TOKEN_STORAGE_KEY, payload.csrfToken);
        console.log('[auth] CSRF token extracted and stored');
      } else {
        console.warn('[auth] No CSRF token found in Apple OAuth response');
      }

      // Store the OAuth provider for token refresh
      oauthProviderRef.current = 'apple';
      await SecureStore.setItemAsync(OAUTH_PROVIDER_STORAGE_KEY, 'apple');
      await applyAuthPayload(payload);

      // For Apple Sign In, session is valid even without refresh token
      // (iOS native auth may not provide a refresh token, but sessionId indicates valid auth)
      if (payload.sessionId && !payload.refreshToken) {
        console.log('[auth] Apple Sign In: no refresh token, but session is valid via sessionId');
        setHasSession(true);
        setIsRestoringSession(false);
      }

      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
      if (__DEV__) {
        console.log('[auth] Apple OAuth exchange succeeded, auth state updated.');
      }
    },
    [applyAuthPayload, scheduleRefresh, buildAuthHeaders, refreshAccessTokenSafely]
  );

  const handleSignIn = useCallback(async () => {
    try {
      const isAndroid = Platform.OS === 'android';
      pendingGoogleBrowserOAuthStateRef.current = null;
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'google' });

      if (isAndroid && GoogleSignin.hasPlayServices) {
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      }

      const parseGoogleSignInResult = (
        value: unknown
      ): {
        serverAuthCode: string | null;
        email: string | null;
        hasRootServerAuthCode: boolean;
        hasNestedServerAuthCode: boolean;
        isCancelled: boolean;
      } => {
        const accountAny = value as {
          serverAuthCode?: unknown;
          type?: unknown;
          user?: { email?: string | null };
          data?: {
            serverAuthCode?: unknown;
            type?: unknown;
            user?: { email?: string | null };
          };
        } | null;

        const rawServerAuthCode =
          accountAny?.serverAuthCode ?? accountAny?.data?.serverAuthCode ?? null;
        const serverAuthCode =
          typeof rawServerAuthCode === 'string' && rawServerAuthCode.trim().length > 0
            ? rawServerAuthCode.trim()
            : null;
        const signedInUser = accountAny?.data?.user ?? accountAny?.user;
        const email =
          typeof signedInUser?.email === 'string' && signedInUser.email.trim().length > 0
            ? signedInUser.email
            : null;
        const signInType = accountAny?.type ?? accountAny?.data?.type;

        return {
          serverAuthCode,
          email,
          hasRootServerAuthCode: typeof accountAny?.serverAuthCode === 'string',
          hasNestedServerAuthCode: typeof accountAny?.data?.serverAuthCode === 'string',
          isCancelled: signInType === 'cancelled',
        };
      };

      const resetGoogleSignInState = async (): Promise<void> => {
        try {
          if (typeof (GoogleSignin as any).revokeAccess === 'function') {
            await (GoogleSignin as any).revokeAccess();
          }
        } catch (revokeError) {
          console.warn('[auth] revokeAccess failed during retry path', revokeError);
        }
        try {
          await GoogleSignin.signOut();
        } catch (signOutError) {
          console.warn('[auth] signOut failed during retry path', signOutError);
        }
      };

      const runGoogleSignIn = async () => {
        const account = await GoogleSignin.signIn();
        console.log('[auth] Google account result', account);
        return parseGoogleSignInResult(account);
      };

      let signInResult: ReturnType<typeof parseGoogleSignInResult>;
      try {
        signInResult = await runGoogleSignIn();
      } catch (initialError) {
        const diagnostics = describeGoogleSignInError(initialError);
        const shouldRetryWithReset =
          isAndroid && (diagnostics.isInternalError || diagnostics.isServiceInvalid);
        if (!shouldRetryWithReset) {
          throw initialError;
        }
        console.warn('[auth] Google sign-in failed on first attempt; retrying after reset', {
          code: diagnostics.code,
          message: diagnostics.message,
          isInternalError: diagnostics.isInternalError,
          isServiceInvalid: diagnostics.isServiceInvalid,
        });
        await resetGoogleSignInState();
        signInResult = await runGoogleSignIn();
      }

      if (signInResult.isCancelled) {
        const cancelError = new Error('Sign-in was cancelled before completion.') as Error & {
          code?: string;
        };
        cancelError.code = statusCodes.SIGN_IN_CANCELLED;
        throw cancelError;
      }

      if (!signInResult.serverAuthCode) {
        console.warn('[auth] Missing serverAuthCode on first attempt; retrying once');
        await resetGoogleSignInState();
        signInResult = await runGoogleSignIn();
      }

      if (signInResult.isCancelled) {
        const cancelError = new Error('Sign-in was cancelled before completion.') as Error & {
          code?: string;
        };
        cancelError.code = statusCodes.SIGN_IN_CANCELLED;
        throw cancelError;
      }

      if (!signInResult.serverAuthCode) {
        console.warn('[auth] Missing serverAuthCode in Google sign-in response', {
          hasServerAuthCode: signInResult.hasRootServerAuthCode,
          hasDataServerAuthCode: signInResult.hasNestedServerAuthCode,
        });
        const shouldBlockBrowserFallbackForParity =
          isAndroid && __DEV__ && !Device.isDevice && GOOGLE_STRICT_ANDROID_NATIVE_AUTH;
        if (isAndroid && !shouldBlockBrowserFallbackForParity) {
          await startAndroidGoogleBrowserOAuthFallback();
          logAppEvent('signin_fallback_started', {
            provider: 'google',
            reason: 'missing_server_auth_code',
          });
          return;
        }
        if (shouldBlockBrowserFallbackForParity) {
          throw new Error(
            'Strict Android native auth parity mode: missing server auth code from native Google Sign-In on emulator.'
          );
        }
        throw new Error('No authorization code returned from Google.');
      }

      if (signInResult.email) {
        setUserEmail(signInResult.email);
      }

      await finalizeWithAuthorizationCode(signInResult.serverAuthCode);
      logAppEvent('signin_completed', { provider: 'google' });
    } catch (error: any) {
      const diagnostics = describeGoogleSignInError(error);
      if (error?.code === statusCodes.SIGN_IN_CANCELLED) {
        setAuthError('Sign-in was cancelled before completion.');
        logAppEvent('signin_cancelled', { provider: 'google' });
      } else if (error?.code === statusCodes.IN_PROGRESS) {
        setAuthError('A sign-in attempt is already in progress.');
        logAppEvent('signin_blocked', { provider: 'google', reason: 'in_progress' });
      } else if (error?.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        setAuthError('Google Play Services are not available.');
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: 'play_services_unavailable',
        });
      } else if (diagnostics.isDeveloperError || diagnostics.isServiceInvalid) {
        const shouldBlockBrowserFallbackForParity =
          Platform.OS === 'android' &&
          __DEV__ &&
          !Device.isDevice &&
          GOOGLE_STRICT_ANDROID_NATIVE_AUTH;
        if (Platform.OS === 'android' && !shouldBlockBrowserFallbackForParity) {
          try {
            await startAndroidGoogleBrowserOAuthFallback();
            logAppEvent('signin_fallback_started', {
              provider: 'google',
              reason: diagnostics.isDeveloperError ? 'developer_error' : 'service_invalid',
            });
            return;
          } catch (fallbackError) {
            console.error('[auth] Browser OAuth fallback failed', fallbackError);
            logAppEvent('signin_failed', {
              provider: 'google',
              reason: 'fallback_open_failed',
            });
          }
        }
        if (shouldBlockBrowserFallbackForParity) {
          setAuthError(
            'Strict Android native auth parity mode blocked browser fallback after DEVELOPER_ERROR/SERVICE_INVALID. Fix Android OAuth client SHA fingerprints before release.'
          );
          logAppEvent('signin_failed', {
            provider: 'google',
            reason: diagnostics.isDeveloperError
              ? 'developer_error_strict_native'
              : 'service_invalid_strict_native',
          });
          return;
        }
        setAuthError(
          'Google Sign-In configuration error (DEVELOPER_ERROR). Check Play signing SHA-1/256 and Android OAuth client setup.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: diagnostics.isDeveloperError ? 'developer_error' : 'service_invalid',
        });
      } else if (diagnostics.isInternalError) {
        const shouldBlockBrowserFallbackForParity =
          Platform.OS === 'android' &&
          __DEV__ &&
          !Device.isDevice &&
          GOOGLE_STRICT_ANDROID_NATIVE_AUTH;
        if (Platform.OS === 'android' && !shouldBlockBrowserFallbackForParity) {
          try {
            await startAndroidGoogleBrowserOAuthFallback();
            logAppEvent('signin_fallback_started', {
              provider: 'google',
              reason: 'internal_error',
            });
            return;
          } catch (fallbackError) {
            console.error('[auth] Browser OAuth fallback failed', fallbackError);
            logAppEvent('signin_failed', {
              provider: 'google',
              reason: 'fallback_open_failed',
            });
          }
        }
        if (shouldBlockBrowserFallbackForParity) {
          setAuthError(
            'Strict Android native auth parity mode blocked browser fallback after INTERNAL_ERROR. Fix Play Services/OAuth config mismatch before release.'
          );
          logAppEvent('signin_failed', {
            provider: 'google',
            reason: 'internal_error_strict_native',
          });
          return;
        }
        setAuthError(
          'Google Sign-In failed with INTERNAL_ERROR. Verify Play Services and Google OAuth Android client/signing fingerprints.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: 'internal_error',
        });
      } else {
        console.error('Sign-in failed', error);
        setAuthError(
          error instanceof Error ? error.message : 'Unable to sign in. Please try again later.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    } finally {
      setIsSigningIn(false);
    }
  }, [finalizeWithAuthorizationCode, logAppEvent, startAndroidGoogleBrowserOAuthFallback]);

  // Apple Sign In - iOS only (Android uses web fallback or Google)
  const handleAppleSignIn = useCallback(async () => {
    console.log('[auth] handleAppleSignIn called');
    console.log('[auth] Platform.OS:', Platform.OS);

    // Apple Sign In is only supported on iOS
    if (Platform.OS !== 'ios') {
      console.log('[auth] Apple Sign In rejected: not iOS');
      setAuthError('Apple Sign In is only available on iOS. Please use Google Sign In.');
      logAppEvent('signin_failed', { provider: 'apple', reason: 'unsupported_platform' });
      return;
    }

    // Check if Apple Sign In is available on this device
    const isAvailable = await AppleAuthentication.isAvailableAsync();
    console.log('[auth] AppleAuthentication.isAvailableAsync:', isAvailable);

    if (!isAvailable) {
      console.log('[auth] Apple Sign In rejected: not available');
      setAuthError('Apple Sign In is not available on this device.');
      logAppEvent('signin_failed', { provider: 'apple', reason: 'not_available' });
      return;
    }

    try {
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'apple' });
      console.log('[auth] Calling AppleAuthentication.signInAsync...');

      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });

      console.log('[auth] AppleAuthentication.signInAsync returned');
      console.log('[auth] Apple Sign In response', {
        user: credential.user,
        email: credential.email,
        hasIdentityToken: !!credential.identityToken,
        hasAuthorizationCode: !!credential.authorizationCode,
      });

      if (!credential.identityToken) {
        throw new Error('No identity token returned from Apple Sign In.');
      }

      // Extract user info - Apple only provides this on FIRST sign-in
      const firstName = credential.fullName?.givenName ?? undefined;
      const lastName = credential.fullName?.familyName ?? undefined;

      // If we got an email from Apple, store it
      if (credential.email) {
        setUserEmail(credential.email);
      }

      // Exchange with backend
      await finalizeWithAppleAuth({
        identityToken: credential.identityToken,
        authorizationCode: credential.authorizationCode ?? undefined,
        firstName,
        lastName,
      });
      logAppEvent('signin_completed', { provider: 'apple' });
    } catch (error: any) {
      // Handle Apple-specific error codes
      if (error?.code === 'ERR_REQUEST_CANCELED') {
        setAuthError('Apple Sign In was cancelled.');
        logAppEvent('signin_cancelled', { provider: 'apple' });
      } else {
        console.error('[auth] Apple Sign In failed:', error);
        setAuthError(
          error instanceof Error ? error.message : 'Unable to sign in with Apple. Please try again.'
        );
        logAppEvent('signin_failed', {
          provider: 'apple',
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    } finally {
      setIsSigningIn(false);
    }
  }, [finalizeWithAppleAuth, logAppEvent]);

  const handleSignOut = useCallback(async () => {
    try {
      await GoogleSignin.signOut();
    } catch (error) {
      console.warn('Google sign-out failed', error);
    }
    await clearAuthState();
    setShowAccountDrawer(false);
    logAppEvent('signout_completed');
  }, [clearAuthState, logAppEvent]);

  const openAccountDrawer = useCallback(() => {
    setShowAccountDrawer(true);
    logAppEvent('account_drawer_opened');
  }, [logAppEvent]);

  const closeAccountDrawer = useCallback(() => {
    setShowAccountDrawer(false);
    logAppEvent('account_drawer_closed');
  }, [logAppEvent]);

  const handleAccountSignOut = useCallback(() => {
    closeAccountDrawer();
    void handleSignOut();
  }, [closeAccountDrawer, handleSignOut]);

  const deleteAccount = useCallback(async () => {
    if (!hasSession) {
      Alert.alert(t('settings.signInRequired'), t('settings.signInRequiredToDelete'));
      return;
    }
    if (isDeletingAccount) {
      return;
    }

    setIsDeletingAccount(true);
    try {
      const response = await fetchWithRetry(
        `${API_BASE_URL}/users/me/delete-account`,
        () => ({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(),
          },
          credentials: 'include',
          body: JSON.stringify({ reason: 'mobile-app-request' }),
        }),
        {
          onRetry: async (_attempt, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      const contentType = response.headers.get('content-type') || '';
      let message = t('webApp.appPortal.deleteAccountSuccess');

      if (contentType.includes('application/json')) {
        const data = await response.json();
        if (data?.message) {
          message = data.message;
        }
        if (!response.ok) {
          throw new Error(data?.error || message);
        }
      } else {
        const text = await response.text();
        if (text) {
          message = text;
        }
        if (!response.ok) {
          throw new Error(message || `HTTP ${response.status}`);
        }
      }

      // Sign out the user after successful deletion
      await clearAuthState();
      // Show success message after user is signed out
      setTimeout(() => {
        Alert.alert(t('settings.accountDeleted'), message);
      }, 300);
    } catch (error) {
      console.error('[Account] Failed to delete account', error);
      Alert.alert(
        t('settings.unableToDeleteAccount'),
        error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgainLater')
      );
      // Close the drawer even on error so user isn't stuck
      setShowAccountDrawer(false);
    } finally {
      setIsDeletingAccount(false);
    }
  }, [
    hasSession,
    isDeletingAccount,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    clearAuthState,
    t,
  ]);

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

  const loadAgents = useCallback(async () => {
    if (!hasSession) {
      setAgentsPage(0);
      setAgents([]);
      return;
    }

    setAgentsLoading(true);

    try {
      const fetchAgentsWithDevice = async (deviceIdOverride?: string | null) => {
        const agentsUrl = appendRemoteAccessDeviceId(
          `${API_BASE_URL}/users/me/agents`,
          deviceIdOverride ?? null
        );
        return await fetchWithRetry(
          agentsUrl,
          () => ({
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders(),
            },
            credentials: 'include',
          }),
          {
            onRetry: async (_, res) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
            onAccountDeleted: handleAccountDeleted,
          }
        );
      };

      const initialDeviceId = activeRemoteDeviceIdRef.current;
      let response = await fetchAgentsWithDevice(initialDeviceId);
      let errorBody: any = null;
      const allowFallbackDeviceSelection = !initialDeviceId;

      if (!response.ok) {
        errorBody = await response.json().catch(() => null);
        if (allowFallbackDeviceSelection && (response.status === 400 || response.status >= 500)) {
          const fallbackDeviceId = selectFallbackRemoteDeviceId(
            initialDeviceId,
            errorBody?.availableDevices
          );
          if (fallbackDeviceId && fallbackDeviceId !== initialDeviceId) {
            console.warn('[loadAgents] Switching active device after failure', {
              status: response.status,
              from: initialDeviceId,
              to: fallbackDeviceId,
            });
            applyRemoteSessionForDevice(fallbackDeviceId, { reloadWebView: false });
            response = await fetchAgentsWithDevice(fallbackDeviceId);
            if (!response.ok) {
              errorBody = await response.json().catch(() => null);
            }
          }
        }
      }

      if (!response.ok) {
        if (response.status === 404) {
          setAgents([]);
          return;
        }
        if (response.status >= 500) {
          setAgents([]);
          setAgentsError(DESKTOP_UNREACHABLE);
          return;
        }
        // Parse error body to detect 2FA/signing requirements
        if (!errorBody) {
          try {
            errorBody = await response.json();
          } catch {
            // Ignore JSON parse errors
          }
        }
        const error = new Error(
          errorBody?.message ||
            errorBody?.error ||
            `HTTP ${response.status}: ${response.statusText}`
        ) as Error & { status: number; body: any };
        error.status = response.status;
        error.body = errorBody;
        throw error;
      }

      const rawData = await response.json();
      const data = decryptResponseData<{
        agents?: AgentSummary[];
        publishedAgents?: AgentSummary[];
        availableAgents?: AgentSummary[];
      }>(rawData);

      const listCandidates =
        (Array.isArray(data?.agents) && data.agents) ||
        (Array.isArray(data?.publishedAgents) && data.publishedAgents) ||
        (Array.isArray(data?.availableAgents) && data.availableAgents) ||
        [];

      if (__DEV__) {
        console.log('[agents] fetched', {
          total: listCandidates.length,
          keys: Object.keys(data ?? {}),
        });
      }

      const filteredAgents = listCandidates.filter(agent => {
        const { agentId: baseId } = parseCompositeAgentId(agent.id);
        return !builderAgentIds.has(baseId);
      });

      setAgentsError(null);
      setAgents(filteredAgents);
      setAgentsPage(0);
    } catch (error) {
      console.error('Failed to load agents', error);
      applyChallengeTargetFromPayload((error as any)?.body, 'loadAgents');
      const requiresSetup = isRemoteSessionSetupRequiredError(error);
      // Check for invalid_signature or encryption errors which mean keys are corrupt/mismatched
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      const isRetryable = (error as any)?.body?.retryable === true;
      const hasRemoteCredentials =
        !!remoteSessionTokenRef.current ||
        !!remoteSessionIdRef.current ||
        !!signingKeysRef.current ||
        !!encryptionKeysRef.current ||
        !!derivedAesKeyRef.current;
      if (needsKeyReset && hasRemoteCredentials && isRetryable) {
        console.warn(
          '[loadAgents] Retryable signature mismatch detected, forcing fresh challenge without wiping credentials'
        );
        forceNewChallengeRef.current = true;
        setAgentsError(DEVICE_SETUP_REQUIRED);
        setAgents([]);
        return;
      }
      if (needsKeyReset && hasRemoteCredentials && !isRetryable) {
        console.warn(
          '[loadAgents] Remote auth mismatch detected, clearing credentials and forcing fresh 2FA'
        );
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
        // Trigger 2FA setup instead of showing error
        setAgentsError(DEVICE_SETUP_REQUIRED);
        setAgents([]);
        return;
      }
      if (requiresSetup) {
        setAgentsError(DEVICE_SETUP_REQUIRED);
      } else {
        setAgentsError(
          error instanceof Error ? error.message : 'Unable to load agents. Please try again.'
        );
      }
      setAgents([]);
    } finally {
      setAgentsLoading(false);
    }
  }, [
    hasSession,
    builderAgentIds,
    buildAuthHeaders,
    appendRemoteAccessDeviceId,
    refreshAccessTokenSafely,
    resetRemoteAccessCredentials,
    applyRemoteSessionForDevice,
  ]);

  const loadChats = useCallback(
    async (limit?: number, options: { incremental?: boolean; reset?: boolean } = {}) => {
      if (!hasSession) {
        setChats([]);
        setTotalChatCount(0);
        setChatFetchLimit(CHAT_FETCH_LIMIT);
        setChatsLoading(false);
        setIsLoadingMoreChats(false);
        chatFetchInFlightRef.current = false;
        return;
      }

      const effectiveLimit = typeof limit === 'number' ? limit : chatFetchLimit;
      const incremental = options.incremental === true;
      const reset = options.reset === true;

      if (chatFetchInFlightRef.current) {
        return;
      }

      chatFetchInFlightRef.current = true;
      logAppEvent('chat_list_load_started', {
        fetch_limit: effectiveLimit,
        incremental,
        reset,
      });

      if (reset) {
        setChatFetchLimit(effectiveLimit);
      } else {
        setChatFetchLimit(prev => (prev === effectiveLimit ? prev : effectiveLimit));
      }

      if (incremental) {
        setIsLoadingMoreChats(true);
      } else {
        setChatsLoading(true);
      }

      try {
        const fetchChatsWithDevice = async (deviceIdOverride?: string | null) => {
          const chatsUrl = appendRemoteAccessDeviceId(
            `${API_BASE_URL}/users/me/chats?limit=${effectiveLimit}`,
            deviceIdOverride ?? null
          );
          return await fetchWithRetry(
            chatsUrl,
            () => ({
              method: 'GET',
              headers: {
                'Content-Type': 'application/json',
                ...buildAuthHeaders(),
              },
              credentials: 'include',
            }),
            {
              onRetry: async (_, res) => {
                if (res?.status === 401) {
                  await refreshAccessTokenSafely();
                }
              },
              onAccountDeleted: handleAccountDeleted,
            }
          );
        };

        const chatsFetchTimeoutMs = 12000;
        const withTimeout = async (promise: Promise<Response>) => {
          const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Chats request timeout')), chatsFetchTimeoutMs)
          );
          return await Promise.race([promise, timeout]);
        };

        const initialDeviceId = activeRemoteDeviceIdRef.current;
        const preferredInitialDeviceId =
          initialDeviceId &&
          !hasStoredRemoteSessionForDevice(remoteSessionByDeviceRef.current, initialDeviceId)
            ? selectFallbackRemoteDeviceId(initialDeviceId)
            : initialDeviceId;
        if (preferredInitialDeviceId && preferredInitialDeviceId !== initialDeviceId) {
          applyRemoteSessionForDevice(preferredInitialDeviceId, { reloadWebView: false });
        }

        let attemptedDeviceId = preferredInitialDeviceId ?? initialDeviceId;
        let response = await withTimeout(fetchChatsWithDevice(attemptedDeviceId));
        let errorBody: any = null;
        const allowFallbackDeviceSelection = !attemptedDeviceId;
        if (!response.ok) {
          errorBody = await response.json().catch(() => null);
          const shouldRetryOnMissingSession =
            response.status === 401 && errorBody?.reason === 'missing_session';
          if (
            (allowFallbackDeviceSelection && (response.status === 400 || response.status >= 500)) ||
            shouldRetryOnMissingSession
          ) {
            const fallbackDeviceId = selectFallbackRemoteDeviceId(
              attemptedDeviceId,
              errorBody?.availableDevices
            );
            if (fallbackDeviceId && fallbackDeviceId !== attemptedDeviceId) {
              console.warn('[loadChats] Switching active device after failure', {
                status: response.status,
                from: attemptedDeviceId,
                to: fallbackDeviceId,
                reason: errorBody?.reason ?? null,
              });
              applyRemoteSessionForDevice(fallbackDeviceId, { reloadWebView: false });
              attemptedDeviceId = fallbackDeviceId;
              response = await withTimeout(fetchChatsWithDevice(fallbackDeviceId));
              if (!response.ok) {
                errorBody = await response.json().catch(() => null);
              }
            }
          }
        }

        if (!response.ok) {
          if (response.status === 404) {
            if (!incremental) {
              setChats([]);
              setTotalChatCount(0);
            }
            logAppEvent('chat_list_load_empty', {
              fetch_limit: effectiveLimit,
              incremental,
              status_code: response.status,
            });
            return;
          }
          if (response.status >= 500) {
            if (!incremental) {
              setChats([]);
              setTotalChatCount(0);
              setChatsError(DESKTOP_UNREACHABLE);
            }
            logAppEvent('chat_list_load_failed', {
              fetch_limit: effectiveLimit,
              incremental,
              status_code: response.status,
              error_type: 'server_error',
            });
            return;
          }
          // Parse error body to detect 2FA/signing requirements
          if (!errorBody) {
            try {
              errorBody = await response.json();
            } catch {
              // Ignore JSON parse errors
            }
          }
          const error = new Error(
            errorBody?.message ||
              errorBody?.error ||
              `HTTP ${response.status}: ${response.statusText}`
          ) as Error & { status: number; body: any };
          error.status = response.status;
          error.body = errorBody;
          throw error;
        }

        const rawData = await response.json();
        const data = decryptResponseData<{
          conversations?: components['schemas']['RemoteConversationSummary'][];
          summaries?: components['schemas']['RemoteConversationSummary'][];
          totalCount?: number;
        }>(rawData);

        const listRaw = Array.isArray(data?.conversations)
          ? data.conversations
          : Array.isArray(data?.summaries)
            ? data.summaries
            : [];
        previewDebug('recent chats raw payload', {
          requestedLimit: effectiveLimit,
          rawCount: listRaw.length,
          totalCount: typeof data?.totalCount === 'number' ? data.totalCount : null,
          usedConversationsArray: Array.isArray(data?.conversations),
          usedSummariesArray: Array.isArray(data?.summaries),
          withPreviewText: listRaw.filter(conv => typeof (conv as any)?.preview === 'string')
            .length,
          withRecentPreviewFramePath: listRaw.filter(
            conv =>
              typeof (conv as any)?.sessionContext?.recentPreviewFramePath === 'string' ||
              typeof (conv as any)?.recentPreviewFramePath === 'string'
          ).length,
          withLatestPreviewMessage: listRaw.filter(
            conv => typeof (conv as any)?.sessionContext?.recentPreviewLatestMessage === 'string'
          ).length,
        });

        const normalized: ConversationSummary[] = listRaw.map(conv => {
          const rawStatus = (conv as { status?: string }).status;
          const previewFramePath = firstNonEmptyString(
            (conv as any)?.sessionContext?.recentPreviewFramePath,
            (conv as any)?.recentPreviewFramePath,
            (conv as any)?.previewFramePath,
            (conv as any)?.latestPreviewFramePath,
            (conv as any)?.latestFramePath
          );
          const status =
            rawStatus === 'active' || rawStatus === 'paused' || rawStatus === 'completed'
              ? rawStatus
              : undefined;
          return {
            id: conv.id,
            agentId: conv.agentId,
            agentName: conv.agentName ?? '',
            title: conv.title ?? '',
            lastActivity: conv.lastActivity ?? new Date().toISOString(),
            messageCount: typeof conv.messageCount === 'number' ? conv.messageCount : 0,
            toolExecutionCount:
              typeof (conv as any).toolExecutionCount === 'number'
                ? (conv as any).toolExecutionCount
                : 0,
            hasPendingApproval: conv.hasPendingApproval,
            preview: (conv as any).preview ?? null,
            hasErrors: (conv as any).hasErrors ?? false,
            status,
            sessionContext: (conv as any).sessionContext ?? undefined,
            ...(previewFramePath ? { recentPreviewFramePath: previewFramePath } : {}),
          };
        });
        const normalizedPreviewSamples = normalized.slice(0, 12).map(conversation => {
          const previewParts = resolveConversationPreviewParts(conversation);
          const previewFramePath = resolveConversationPreviewFramePath(conversation);
          return {
            sessionId: conversation.id,
            title: truncatePreviewDebugText(conversation.title, 72),
            firstMessage: truncatePreviewDebugText(previewParts.firstMessage),
            latestMessage: truncatePreviewDebugText(previewParts.latestMessage),
            latestIsReasoning: previewParts.latestIsReasoning,
            fallbackPreview: truncatePreviewDebugText(previewParts.fallbackText),
            framePath: previewFramePath,
          };
        });
        previewDebug('recent chats normalized preview diagnostics', {
          normalizedCount: normalized.length,
          withLatestMessage: normalized.filter(conversation =>
            Boolean(resolveConversationPreviewParts(conversation).latestMessage)
          ).length,
          withFirstMessage: normalized.filter(conversation =>
            Boolean(resolveConversationPreviewParts(conversation).firstMessage)
          ).length,
          withFramePath: normalized.filter(conversation =>
            Boolean(resolveConversationPreviewFramePath(conversation))
          ).length,
          samples: normalizedPreviewSamples,
        });

        normalized.sort((a, b) => {
          const aTime = new Date(a.lastActivity).getTime();
          const bTime = new Date(b.lastActivity).getTime();
          return bTime - aTime;
        });

        const totalCount =
          typeof data?.totalCount === 'number'
            ? data.totalCount
            : Array.isArray(data?.conversations)
              ? data.conversations.length
              : normalized.length;
        setChatsError(null);
        setTotalChatCount(totalCount);
        setChats(normalized);
        logAppEvent('chat_list_loaded', {
          fetch_limit: effectiveLimit,
          incremental,
          result_count: normalized.length,
          total_count: totalCount,
        });
      } catch (error) {
        console.error('Failed to load chats', error);
        logAppEvent('chat_list_load_failed', {
          fetch_limit: effectiveLimit,
          incremental,
          error_type: isRemoteSessionSetupRequiredError(error) ? 'setup_required' : 'request_error',
          error_name: error instanceof Error ? error.name : 'unknown',
        });
        applyChallengeTargetFromPayload((error as any)?.body, 'loadChats');
        const requiresSetup = isRemoteSessionSetupRequiredError(error);
        // Check for invalid_signature or encryption errors which mean keys are corrupt/mismatched
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        const isRetryable = (error as any)?.body?.retryable === true;
        const hasRemoteCredentials =
          !!remoteSessionTokenRef.current ||
          !!remoteSessionIdRef.current ||
          !!signingKeysRef.current ||
          !!encryptionKeysRef.current ||
          !!derivedAesKeyRef.current;
        if (needsKeyReset && hasRemoteCredentials && isRetryable) {
          console.warn(
            '[loadChats] Retryable signature mismatch detected, forcing fresh challenge without wiping credentials'
          );
          forceNewChallengeRef.current = true;
          setChatsError(DEVICE_SETUP_REQUIRED);
          setChats([]);
          setTotalChatCount(0);
          return;
        }
        if (needsKeyReset && hasRemoteCredentials && !isRetryable) {
          console.warn(
            '[loadChats] Remote auth mismatch detected, clearing credentials and forcing fresh 2FA'
          );
          resetRemoteAccessCredentials(reason ?? 'remote_session_required');
          // Show device setup required to trigger 2FA
          setChatsError(DEVICE_SETUP_REQUIRED);
          setChats([]);
          setTotalChatCount(0);
          return;
        }
        const message = requiresSetup
          ? DEVICE_SETUP_REQUIRED
          : error instanceof Error
            ? error.message
            : 'Unable to load chats. Please try again.';
        if (!incremental) {
          setChatsError(message);
          setChats([]);
          setTotalChatCount(0);
        } else {
          setChatsError(prev => prev ?? message);
        }
      } finally {
        if (incremental) {
          setIsLoadingMoreChats(false);
        } else {
          setChatsLoading(false);
        }
        chatFetchInFlightRef.current = false;
      }
    },
    [
      buildAuthHeaders,
      appendRemoteAccessDeviceId,
      chatFetchLimit,
      hasSession,
      logAppEvent,
      refreshAccessTokenSafely,
      resetRemoteAccessCredentials,
      applyRemoteSessionForDevice,
      previewDebug,
    ]
  );

  const parseToolExecutionResult = useCallback(
    (payload: unknown): Record<string, unknown> | null => {
      const toRecord = (value: unknown): Record<string, unknown> | null =>
        value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
      const hasMeaningfulKeys = (
        value: Record<string, unknown> | null
      ): value is Record<string, unknown> => Boolean(value && Object.keys(value).length > 0);
      const isToolResultRecord = (
        value: Record<string, unknown> | null
      ): value is Record<string, unknown> =>
        Boolean(
          value &&
          (typeof value.success === 'boolean' ||
            typeof value.isError === 'boolean' ||
            Array.isArray(value.content) ||
            hasMeaningfulKeys(toRecord(value._meta)))
        );
      const parseTextContent = (value: unknown): Record<string, unknown> | null => {
        if (!Array.isArray(value)) {
          return null;
        }
        for (const item of value) {
          const record = toRecord(item);
          const text = typeof record?.text === 'string' ? record.text : null;
          if (!text || record?.type !== 'text') {
            continue;
          }
          try {
            const parsed = JSON.parse(text);
            const parsedRecord = toRecord(parsed);
            if (parsedRecord) {
              return parsedRecord;
            }
          } catch {
            continue;
          }
        }
        return null;
      };

      const topLevel = toRecord(payload);
      if (!topLevel) {
        return null;
      }

      const resultRecord = toRecord(topLevel.result);
      const metaRecord = toRecord(resultRecord?._meta);
      const metaResultRecord = toRecord(metaRecord?.result);
      const resultContent = resultRecord ? resultRecord.content : undefined;
      if (hasMeaningfulKeys(metaResultRecord)) {
        return metaResultRecord;
      }

      if (isToolResultRecord(resultRecord)) {
        return resultRecord;
      }

      if (metaRecord && typeof metaRecord.success === 'boolean') {
        return metaRecord;
      }

      const contentRecord = parseTextContent(resultContent);
      if (contentRecord) {
        return contentRecord;
      }

      const topMetaRecord = toRecord(topLevel._meta);
      const topMetaResultRecord = toRecord(topMetaRecord?.result);
      const topLevelContent = topLevel.content;
      if (hasMeaningfulKeys(topMetaResultRecord)) {
        return topMetaResultRecord;
      }

      if (isToolResultRecord(topLevel)) {
        return topLevel;
      }

      if (topMetaRecord && typeof topMetaRecord.success === 'boolean') {
        return topMetaRecord;
      }

      const topContentRecord = parseTextContent(topLevelContent);
      if (topContentRecord) {
        return topContentRecord;
      }

      return topLevel;
    },
    []
  );

  const executeTaskTool = useCallback(
    async (args: Record<string, unknown>, reason: string): Promise<Record<string, unknown>> => {
      if (!hasSession) {
        throw new Error('Sign in to run tasks.');
      }

      const getBearerToken = async (): Promise<string> => {
        let token = accessTokenRef.current;
        if (!token) {
          await refreshAccessTokenSafely();
          token = accessTokenRef.current;
        }
        if (!token) {
          throw new Error('Missing access token');
        }
        return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      };

      const executeOnce = async (): Promise<Response> => {
        const resolvedAgent = resolveAgentTarget(ROOT_AGENT_ID, activeRemoteDeviceIdRef.current);
        const taskToolUrl = appendRemoteAccessDeviceId(
          `${REMOTE_ACCESS_API_URL}/agents/${encodeURIComponent(
            resolvedAgent.baseAgentId
          )}/tools/execute`,
          resolvedAgent.deviceId
        );
        const requestPayload = {
          params: {
            name: 'p1_task',
            arguments: {
              ...args,
              x_aglit_ai_tool_reason: reason,
            },
          },
        };
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        const bearerToken = await getBearerToken();
        const headers = {
          ...signedRequest.headers,
          Authorization: signedRequest.headers.Authorization || bearerToken,
          'X-Aglit-Authorization': signedRequest.headers['X-Aglit-Authorization'] || bearerToken,
        };
        return fetch(taskToolUrl, {
          method: 'POST',
          headers,
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        if (response.status === 403) {
          await handleAccountDeleted();
        }
        const error = new Error(
          errorPayload?.message || errorPayload?.error || `Task request failed (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json();
      const decryptedData = decryptResponseData<unknown>(rawData);
      const parsedResult = parseToolExecutionResult(decryptedData);
      if (!parsedResult) {
        throw new Error('Invalid task tool response');
      }
      if (parsedResult.success === false || parsedResult.isError === true) {
        const detail = typeof parsedResult.error === 'string' ? parsedResult.error : null;
        throw new Error(detail || 'Task action failed');
      }
      return parsedResult;
    },
    [
      appendRemoteAccessDeviceId,
      buildSignedRequest,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      parseToolExecutionResult,
      refreshAccessTokenSafely,
    ]
  );

  const executeChatTool = useCallback(
    async (args: Record<string, unknown>, reason: string): Promise<Record<string, unknown>> => {
      if (!hasSession) {
        throw new Error('Sign in to manage sessions.');
      }

      const getBearerToken = async (): Promise<string> => {
        let token = accessTokenRef.current;
        if (!token) {
          await refreshAccessTokenSafely();
          token = accessTokenRef.current;
        }
        if (!token) {
          throw new Error('Missing access token');
        }
        return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      };

      const executeOnce = async (): Promise<Response> => {
        const resolvedAgent = resolveAgentTarget(ROOT_AGENT_ID, activeRemoteDeviceIdRef.current);
        const chatToolUrl = appendRemoteAccessDeviceId(
          `${REMOTE_ACCESS_API_URL}/agents/${encodeURIComponent(
            resolvedAgent.baseAgentId
          )}/tools/execute`,
          resolvedAgent.deviceId
        );
        const requestPayload = {
          params: {
            name: 'p1_chat',
            arguments: {
              ...args,
              x_aglit_ai_tool_reason: reason,
            },
          },
        };
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        const bearerToken = await getBearerToken();
        const headers = {
          ...signedRequest.headers,
          Authorization: signedRequest.headers.Authorization || bearerToken,
          'X-Aglit-Authorization': signedRequest.headers['X-Aglit-Authorization'] || bearerToken,
        };
        return fetch(chatToolUrl, {
          method: 'POST',
          headers,
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        if (response.status === 403) {
          await handleAccountDeleted();
        }
        const error = new Error(
          errorPayload?.message || errorPayload?.error || `Chat request failed (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json();
      const decryptedData = decryptResponseData<unknown>(rawData);
      const parsedResult = parseToolExecutionResult(decryptedData);
      if (!parsedResult) {
        throw new Error('Invalid chat tool response');
      }
      if (parsedResult.success === false || parsedResult.isError === true) {
        const detail = typeof parsedResult.error === 'string' ? parsedResult.error : null;
        throw new Error(detail || 'Chat action failed');
      }
      return parsedResult;
    },
    [
      appendRemoteAccessDeviceId,
      buildSignedRequest,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      parseToolExecutionResult,
      refreshAccessTokenSafely,
    ]
  );

  const executeAgentTool = useCallback(
    async (args: Record<string, unknown>, reason: string): Promise<Record<string, unknown>> => {
      if (!hasSession) {
        throw new Error('Sign in to load agent details.');
      }

      const getBearerToken = async (): Promise<string> => {
        let token = accessTokenRef.current;
        if (!token) {
          await refreshAccessTokenSafely();
          token = accessTokenRef.current;
        }
        if (!token) {
          throw new Error('Missing access token');
        }
        return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      };

      const executeOnce = async (): Promise<Response> => {
        const resolvedAgent = resolveAgentTarget(ROOT_AGENT_ID, activeRemoteDeviceIdRef.current);
        const agentToolUrl = appendRemoteAccessDeviceId(
          `${REMOTE_ACCESS_API_URL}/agents/${encodeURIComponent(
            resolvedAgent.baseAgentId
          )}/tools/execute`,
          resolvedAgent.deviceId
        );
        const requestPayload = {
          params: {
            name: 'p1_agent',
            arguments: {
              ...args,
              x_aglit_ai_tool_reason: reason,
            },
          },
        };
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        const bearerToken = await getBearerToken();
        const headers = {
          ...signedRequest.headers,
          Authorization: signedRequest.headers.Authorization || bearerToken,
          'X-Aglit-Authorization': signedRequest.headers['X-Aglit-Authorization'] || bearerToken,
        };
        return fetch(agentToolUrl, {
          method: 'POST',
          headers,
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        if (response.status === 403) {
          await handleAccountDeleted();
        }
        const error = new Error(
          errorPayload?.message ||
            errorPayload?.error ||
            `Agent request failed (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json();
      const decryptedData = decryptResponseData<unknown>(rawData);
      const parsedResult = parseToolExecutionResult(decryptedData);
      if (!parsedResult) {
        throw new Error('Invalid agent tool response');
      }
      if (parsedResult.success === false || parsedResult.isError === true) {
        const detail = typeof parsedResult.error === 'string' ? parsedResult.error : null;
        throw new Error(detail || 'Agent action failed');
      }
      return parsedResult;
    },
    [
      appendRemoteAccessDeviceId,
      buildSignedRequest,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      parseToolExecutionResult,
      refreshAccessTokenSafely,
    ]
  );

  const executeSystemTool = useCallback(
    async (args: Record<string, unknown>, reason: string): Promise<Record<string, unknown>> => {
      if (!hasSession) {
        throw new Error('Sign in to load personalization.');
      }

      const getBearerToken = async (): Promise<string> => {
        let token = accessTokenRef.current;
        if (!token) {
          await refreshAccessTokenSafely();
          token = accessTokenRef.current;
        }
        if (!token) {
          throw new Error('Missing access token');
        }
        return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      };

      const executeOnce = async (): Promise<Response> => {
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
              ...args,
              x_aglit_ai_tool_reason: reason,
            },
          },
        };
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        const bearerToken = await getBearerToken();
        const headers = {
          ...signedRequest.headers,
          Authorization: signedRequest.headers.Authorization || bearerToken,
          'X-Aglit-Authorization': signedRequest.headers['X-Aglit-Authorization'] || bearerToken,
        };
        return fetch(toolUrl, {
          method: 'POST',
          headers,
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        if (response.status === 403) {
          await handleAccountDeleted();
        }
        const error = new Error(
          errorPayload?.message ||
            errorPayload?.error ||
            `System request failed (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json();
      const decryptedData = decryptResponseData<unknown>(rawData);
      const parsedResult = parseToolExecutionResult(decryptedData);
      if (!parsedResult) {
        throw new Error('Invalid system tool response');
      }
      if (parsedResult.success === false) {
        const detail = typeof parsedResult.error === 'string' ? parsedResult.error : null;
        throw new Error(detail || 'System action failed');
      }
      return parsedResult;
    },
    [
      appendRemoteAccessDeviceId,
      buildSignedRequest,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      parseToolExecutionResult,
      refreshAccessTokenSafely,
    ]
  );

  const loadTasks = useCallback(async () => {
    if (!hasSession) {
      setTasks([]);
      return;
    }

    setTasksLoading(true);
    try {
      const result = await executeTaskTool({ action: 'list' }, 'UI: List mobile home tasks');
      const nextTasks = Array.isArray(result.tasks) ? (result.tasks as TaskSummary[]) : [];
      setTasks(nextTasks);
    } catch (error) {
      console.warn('Failed to load tasks', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }
      setTasks([]);
    } finally {
      setTasksLoading(false);
    }
  }, [executeTaskTool, hasSession, resetRemoteAccessCredentials]);

  const loadHomeReferences = useCallback(async () => {
    if (!hasSession) {
      setAvailableHomeReferences([]);
      return;
    }

    try {
      const referencesUrl = appendRemoteAccessDeviceId(
        `${REMOTE_ACCESS_API_URL}/system/package-resources/references`,
        activeRemoteDeviceIdRef.current
      );
      const response = await fetchWithRetry(
        referencesUrl,
        () => ({
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders({}),
          },
          credentials: 'include',
        }),
        {
          onRetry: async (_, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
          onAccountDeleted: handleAccountDeleted,
        }
      );

      if (!response.ok) {
        setAvailableHomeReferences([]);
        return;
      }

      const rawData = await response.json();
      const data = decryptResponseData<MobileHomeReferencesResponse>(rawData);
      const normalized = (Array.isArray(data?.references) ? data.references : [])
        .map(reference => {
          const id = toTrimmedString(reference?.id) || '';
          const slug = toTrimmedString(reference?.slug) || '';
          const scopeType =
            reference?.scopeType === 'company' ||
            reference?.scopeType === 'organization' ||
            reference?.scopeType === 'team'
              ? reference.scopeType
              : undefined;
          const scopeId = toTrimmedString(reference?.scopeId);
          const companyId =
            toTrimmedString(reference?.companyId) ||
            (scopeType === 'company' ? scopeId : undefined);
          const organizationId =
            toTrimmedString(reference?.organizationId) ||
            (scopeType === 'organization' ? scopeId : undefined);
          const teamId =
            toTrimmedString(reference?.teamId) || (scopeType === 'team' ? scopeId : undefined);
          const displayName = toTrimmedString(reference?.displayName);
          const companyName = toTrimmedString(reference?.companyName) || displayName;
          const organizationName = toTrimmedString(reference?.organizationName);
          const teamName = toTrimmedString(reference?.teamName);
          const primaryAssistantAgentId = toTrimmedString(reference?.primaryAssistantAgentId);
          const primaryAssistantName = toTrimmedString(reference?.primaryAssistantName);
          const primaryAssistantShortDescription = toTrimmedString(
            reference?.primaryAssistantShortDescription
          );
          const primaryAssistantExamplePhrases = Array.isArray(
            reference?.primaryAssistantExamplePhrases
          )
            ? reference.primaryAssistantExamplePhrases
                .filter((phrase): phrase is string => typeof phrase === 'string')
                .map(phrase => normalizeExamplePhrasePrompt(phrase))
                .filter(Boolean)
            : [];
          return {
            ...reference,
            id,
            slug,
            scopeType,
            scopeId,
            companyId,
            organizationId,
            teamId,
            displayName,
            companyName,
            organizationName,
            teamName,
            primaryAssistantAgentId,
            primaryAssistantName,
            primaryAssistantShortDescription,
            primaryAssistantExamplePhrases,
          };
        })
        .filter(reference => reference.id.length > 0 && reference.slug.length > 0)
        .sort((left, right) =>
          (left.displayName || left.slug || left.id).localeCompare(
            right.displayName || right.slug || right.id
          )
        );
      setAvailableHomeReferences(dedupeHomeReferences(normalized));
    } catch (error) {
      console.warn('Failed to load home references', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }
      setAvailableHomeReferences([]);
    }
  }, [
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    decryptResponseData,
    handleAccountDeleted,
    hasSession,
    refreshAccessTokenSafely,
    resetRemoteAccessCredentials,
  ]);

  const refreshChatLandingAglits = useCallback(async () => {
    if (!hasSession || chatLandingAglitRefreshing) {
      return;
    }

    setChatLandingAglitRefreshing(true);

    try {
      const requestBody = {};
      const syncUrl = appendRemoteAccessDeviceId(
        `${REMOTE_ACCESS_API_URL}/system/package-resources/references/sync-server`,
        activeRemoteDeviceIdRef.current
      );
      const response = await fetchWithRetry(
        syncUrl,
        () => ({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(requestBody),
          },
          credentials: 'include',
          body: JSON.stringify(requestBody),
        }),
        {
          onRetry: async (_, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
          onAccountDeleted: handleAccountDeleted,
        }
      );

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        const error = new Error(
          errorPayload?.message ||
            errorPayload?.error ||
            `Reference sync failed (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json().catch(() => null);
      const data = decryptResponseData<{ success?: boolean; error?: string }>(rawData);
      if (data?.success === false) {
        throw new Error(data.error || 'Failed to refresh Aglit workspaces.');
      }

      const [referencesResult, agentsResult] = await Promise.allSettled([
        loadHomeReferences(),
        loadAgents(),
      ]);

      if (referencesResult.status === 'rejected') {
        throw referencesResult.reason;
      }

      if (agentsResult.status === 'rejected') {
        console.warn(
          '[refreshChatLandingAglits] Failed to refresh agents after reference sync:',
          agentsResult.reason
        );
      }
    } catch (error) {
      console.warn('[refreshChatLandingAglits] Failed to refresh Aglit workspaces:', error);
      const reason = getRemoteSessionErrorReason(error);
      const needsKeyReset =
        (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
        isEncryptionKeyMismatchError(error);
      if (needsKeyReset) {
        resetRemoteAccessCredentials(reason ?? 'remote_session_required');
      }

      void loadHomeReferences().catch(reloadError => {
        console.warn(
          '[refreshChatLandingAglits] Failed to reload references after sync error:',
          reloadError
        );
      });
    } finally {
      setChatLandingAglitRefreshing(false);
    }
  }, [
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    chatLandingAglitRefreshing,
    decryptResponseData,
    handleAccountDeleted,
    hasSession,
    loadAgents,
    loadHomeReferences,
    refreshAccessTokenSafely,
    resetRemoteAccessCredentials,
  ]);

  const loadHomeWidgets = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!hasSession) {
        setHomeWidgets([]);
        setHomeWidgetsLoading(false);
        return;
      }
      if (homeWidgetsRefreshInFlightRef.current) {
        return;
      }

      homeWidgetsRefreshInFlightRef.current = true;
      const silent = options?.silent === true;

      if (!silent) {
        setHomeWidgetsLoading(true);
      }
      try {
        const resolvedAgent = resolveAgentTarget(ROOT_AGENT_ID, activeRemoteDeviceIdRef.current);
        const widgetsUrl = appendRemoteAccessDeviceId(
          `${REMOTE_ACCESS_API_URL}/system/package-resources/home-widgets?agentId=${encodeURIComponent(
            resolvedAgent.baseAgentId
          )}`,
          resolvedAgent.deviceId
        );
        const response = await fetchWithRetry(
          widgetsUrl,
          () => ({
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders({}),
            },
            credentials: 'include',
          }),
          {
            onRetry: async (_, res) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
            onAccountDeleted: handleAccountDeleted,
          }
        );

        if (!response.ok) {
          const errorPayload = await response.json().catch(() => null);
          const error = new Error(
            errorPayload?.message ||
              errorPayload?.error ||
              `Widget request failed (${response.status})`
          ) as Error & { status?: number; body?: unknown };
          error.status = response.status;
          error.body = errorPayload;
          throw error;
        }

        const rawData = await response.json();
        const data = decryptResponseData<MobileHomeWidgetsResponse>(rawData);
        const nextWidgets = Array.isArray(data?.widgets) ? data.widgets : [];
        if (__DEV__) {
          const primitiveCounts = nextWidgets.reduce<Record<string, number>>((acc, widget) => {
            const primitive = typeof widget?.primitive === 'string' ? widget.primitive : 'unknown';
            acc[primitive] = (acc[primitive] ?? 0) + 1;
            return acc;
          }, {});
          console.log('[home-widgets] Loaded widgets', {
            count: nextWidgets.length,
            primitiveCounts,
          });
        }
        setHomeWidgets(nextWidgets);
      } catch (error) {
        console.warn('Failed to load home widgets', error);
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          resetRemoteAccessCredentials(reason ?? 'remote_session_required');
        }
      } finally {
        if (!silent) {
          setHomeWidgetsLoading(false);
        }
        homeWidgetsRefreshInFlightRef.current = false;
      }
    },
    [
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      refreshAccessTokenSafely,
      resetRemoteAccessCredentials,
    ]
  );

  const loadChatLandingFeed = useCallback(
    async (agentId?: string | null, referenceId?: string | null) => {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      if (!hasSession || !normalizedAgentId) {
        setChatLandingPersonalization(null);
        setChatLandingFeedTaskItems([]);
        setChatLandingUseWorkspaceTaskRailOnly(false);
        return;
      }

      try {
        const resolvedAgent = resolveAgentTarget(
          normalizedAgentId,
          activeRemoteDeviceIdRef.current
        );
        const query = new URLSearchParams();
        query.set('agentId', resolvedAgent.baseAgentId);
        const normalizedReferenceId =
          typeof referenceId === 'string' && referenceId.trim().length > 0
            ? referenceId.trim()
            : '';
        if (normalizedReferenceId) {
          query.set('referenceId', normalizedReferenceId);
        }
        const feedUrl = appendRemoteAccessDeviceId(
          `${REMOTE_ACCESS_API_URL}/chats/rail-feed?${query.toString()}`,
          resolvedAgent.deviceId
        );
        const response = await fetchWithRetry(
          feedUrl,
          () => ({
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders({}),
            },
            credentials: 'include',
          }),
          {
            onRetry: async (_, res) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
            onAccountDeleted: handleAccountDeleted,
          }
        );

        if (!response.ok) {
          setChatLandingPersonalization(null);
          return;
        }

        const rawData = await response.json();
        const data = decryptResponseData<MobileChatLandingFeedResponse>(rawData);
        setChatLandingPersonalization(data?.personalization ?? null);
        setChatLandingFeedTaskItems(Array.isArray(data?.taskItems) ? data.taskItems : []);
        setChatLandingUseWorkspaceTaskRailOnly(data?.useWorkspaceTaskRailOnly === true);
      } catch (error) {
        console.warn('Failed to load chat landing feed', error);
        const reason = getRemoteSessionErrorReason(error);
        const needsKeyReset =
          (typeof reason === 'string' && REMOTE_CREDENTIAL_RESET_REASONS.has(reason)) ||
          isEncryptionKeyMismatchError(error);
        if (needsKeyReset) {
          resetRemoteAccessCredentials(reason ?? 'remote_session_required');
        }
        setChatLandingPersonalization(null);
        setChatLandingFeedTaskItems([]);
        setChatLandingUseWorkspaceTaskRailOnly(false);
      }
    },
    [
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      refreshAccessTokenSafely,
      resetRemoteAccessCredentials,
    ]
  );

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
    if (!hasLoadedHomeScopePreferenceRef.current) {
      return;
    }
    void SecureStore.setItemAsync(HOME_RESOURCE_SCOPE_STORAGE_KEY, selectedHomeScopeValue).catch(
      () => {
        // Ignore preference write failures.
      }
    );
  }, [selectedHomeScopeValue]);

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

  const runTaskFromHome = useCallback(
    async (task: TaskSummary) => {
      if (runningTaskId || isRestoringSession) {
        return;
      }
      setRunningTaskId(task.id);
      logAppEvent('task_launch_started', {
        source: 'mobile_home',
        task_id: task.id,
      });

      try {
        const runResult = await executeTaskTool(
          {
            action: 'run',
            taskId: task.id,
            triggerSource: 'manual',
            executionContext: {
              suppressDesktopFocus: true,
            },
          },
          `UI: Launch task ${task.id} from mobile home`
        );
        logAppEvent('task_launch_completed', {
          source: 'mobile_home',
          task_id: task.id,
        });
        let launchedSessionId = extractTaskRunSessionId(runResult);
        let launchedAgentId =
          extractTaskRunAgentId(runResult) ??
          toTrimmedString((task as Record<string, unknown>).agentId) ??
          selectedChatLandingAgentIdRef.current ??
          null;
        const runId = extractTaskRunId(runResult);
        if (!launchedSessionId && runId) {
          const runDetailResult = await executeTaskTool(
            {
              action: 'get_run',
              taskId: task.id,
              runId,
            },
            `UI: Resolve session for task run ${task.id}/${runId}`
          );
          launchedSessionId = extractTaskRunSessionId(runDetailResult);
          launchedAgentId = extractTaskRunAgentId(runDetailResult) ?? launchedAgentId;
        }
        if (!launchedSessionId) {
          const listRunsResult = await executeTaskTool(
            {
              action: 'list_runs',
              taskId: task.id,
            },
            `UI: Resolve latest run session for task ${task.id}`
          );
          launchedSessionId = extractTaskRunSessionId(listRunsResult);
          launchedAgentId = extractTaskRunAgentId(listRunsResult) ?? launchedAgentId;
        }
        if (launchedSessionId) {
          const taskName =
            typeof task.name === 'string' && task.name.trim().length > 0
              ? task.name.trim()
              : t('mobileApp.tasks.taskChat');
          console.log('[mobile task launch] resolved target', {
            taskId: task.id,
            sessionId: launchedSessionId,
            agentId: launchedAgentId,
            selectedChatLandingAgentId: selectedChatLandingAgentIdRef.current,
            selectedChatLandingAglitId: selectedChatLandingAglitIdRef.current,
          });
          const resolvedAgent = resolveAgentTarget(
            launchedAgentId || ROOT_AGENT_ID,
            activeRemoteDeviceIdRef.current
          );
          queueActiveChat({
            agentId: resolvedAgent.agentId,
            title: taskName,
            sessionId: launchedSessionId,
            mode: 'chat',
            openLoadingImmediately: true,
          });
          logAppEvent('task_launch_chat_opened', {
            source: 'mobile_home',
            task_id: task.id,
            session_id_present: true,
          });
        }
      } catch (error) {
        console.error('Failed to run task from mobile home', error);
        logAppEvent('task_launch_failed', {
          source: 'mobile_home',
          task_id: task.id,
          reason: error instanceof Error ? error.name : 'unknown',
        });
        Alert.alert(
          t('mobileApp.errors.unableLaunchTask'),
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setRunningTaskId(current => (current === task.id ? null : current));
        void loadTasks();
        void loadHomeReferences();
        void loadHomeWidgets();
      }
    },
    [
      executeTaskTool,
      extractTaskRunAgentId,
      extractTaskRunId,
      extractTaskRunSessionId,
      isRestoringSession,
      loadHomeReferences,
      loadHomeWidgets,
      loadTasks,
      logAppEvent,
      queueActiveChat,
      runningTaskId,
      t,
    ]
  );

  const deleteRemoteDevice = useCallback(
    async (deviceId: string) => {
      const token = accessTokenRef.current;
      if (!token) {
        Alert.alert(
          t('mobileApp.errors.unableRemoveComputer'),
          t('mobileApp.errors.signInAgainManageDevices')
        );
        return;
      }
      logAppEvent('remote_device_delete_started', { has_device_id: Boolean(deviceId) });

      setDeletingRemoteDeviceIds(prev => ({ ...prev, [deviceId]: true }));

      try {
        const bearer = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
        const response = await fetch(
          `${API_BASE_URL}/users/me/devices/${encodeURIComponent(deviceId)}`,
          {
            method: 'DELETE',
            headers: {
              Authorization: bearer,
              'Content-Type': 'application/json',
            },
            credentials: 'include',
          }
        );

        if (!response.ok) {
          const errorPayload = await response.json().catch(() => null);
          throw new Error(errorPayload?.message || t('mobileApp.errors.failedRemoveComputer'));
        }

        const nextDevices = remoteDevicesRef.current.filter(device => device.deviceId !== deviceId);
        remoteDevicesRef.current = nextDevices;
        setRemoteDevices(nextDevices);

        const nextSessionMap = { ...remoteSessionByDeviceRef.current };
        if (nextSessionMap[deviceId]) {
          delete nextSessionMap[deviceId];
          persistRemoteSessionMap(nextSessionMap);
        }

        if (pinnedRemoteDeviceIdRef.current === deviceId) {
          pinnedRemoteDeviceIdRef.current = null;
        }

        if (activeRemoteDeviceIdRef.current === deviceId) {
          const fallbackDeviceId = nextDevices[0]?.deviceId ?? null;
          applyRemoteSessionForDevice(fallbackDeviceId);
          if (fallbackDeviceId) {
            void loadAgents();
            void loadChats(CHAT_FETCH_LIMIT, { reset: true });
            void loadTasks();
            void loadHomeReferences();
            void loadHomeWidgets();
          } else {
            setTasks([]);
            setAvailableHomeReferences([]);
            setHomeWidgets([]);
          }
        }
        logAppEvent('remote_device_delete_completed', { has_device_id: Boolean(deviceId) });
      } catch (error) {
        console.warn('[remote-access] Failed to delete device:', error);
        logAppEvent('remote_device_delete_failed', {
          has_device_id: Boolean(deviceId),
          reason: error instanceof Error ? error.name : 'unknown',
        });
        Alert.alert(
          t('mobileApp.errors.unableRemoveComputer'),
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setDeletingRemoteDeviceIds(prev => {
          if (!prev[deviceId]) {
            return prev;
          }
          const next = { ...prev };
          delete next[deviceId];
          return next;
        });
      }
    },
    [
      applyRemoteSessionForDevice,
      loadAgents,
      loadChats,
      loadHomeReferences,
      loadHomeWidgets,
      loadTasks,
      logAppEvent,
      persistRemoteSessionMap,
      t,
    ]
  );

  // Search conversations
  const searchChats = useCallback(
    async (query: string) => {
      if (!hasSession) {
        return;
      }

      if (!query.trim()) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      setIsSearching(true);
      logAppEvent('chat_search_started', {
        query_length: query.trim().length,
      });

      try {
        const searchUrl = appendRemoteAccessDeviceId(
          `${API_BASE_URL}/users/me/chats/search?q=${encodeURIComponent(query)}&limit=20`
        );
        const response = await fetchWithRetry(
          searchUrl,
          () => ({
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders(),
            },
            credentials: 'include',
          }),
          {
            onRetry: async (_, res) => {
              if (res?.status === 401) {
                await refreshAccessTokenSafely();
              }
            },
          }
        );

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const rawData = await response.json();
        const data = decryptResponseData<{ results?: ConversationSearchResult[] }>(rawData);
        const results = Array.isArray(data?.results) ? data.results : [];
        console.log('[searchChats] Query:', query);
        console.log('[searchChats] Results:', results.length, results[0]?.title ?? 'none');
        setSearchResults(results);
        setShowSearchResults(true);
        logAppEvent('chat_search_completed', {
          query_length: query.trim().length,
          result_count: results.length,
        });
      } catch (error) {
        console.error('Failed to search chats', error);
        setSearchResults([]);
        logAppEvent('chat_search_failed', {
          query_length: query.trim().length,
          error_name: error instanceof Error ? error.name : 'unknown',
        });
      } finally {
        setIsSearching(false);
      }
    },
    [
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      hasSession,
      logAppEvent,
      refreshAccessTokenSafely,
    ]
  );

  const handleSearchChange = useCallback(
    (text: string) => {
      setSearchQuery(text);

      // Clear previous debounce
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }

      if (!text.trim()) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      // Debounce search requests
      searchDebounceRef.current = setTimeout(() => {
        void searchChats(text);
      }, 300);
    },
    [searchChats]
  );

  const clearSearch = useCallback(() => {
    setSearchQuery('');
    setSearchResults([]);
    setShowSearchResults(false);
    setIsSearching(false);
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }
    logAppEvent('chat_search_cleared');
  }, [logAppEvent]);

  const openNavDrawer = useCallback(() => {
    setChatPage(0);
    setSearchQuery('');
    setSearchResults([]);
    setShowSearchResults(false);
    setShowNavDrawer(true);
    logAppEvent('chat_list_viewed', {
      loaded_chat_count: chats.length,
      total_chat_count: totalChatCount,
    });
    void loadChats(chatFetchLimit);
  }, [chatFetchLimit, chats.length, loadChats, logAppEvent, totalChatCount]);

  const closeNavDrawer = useCallback(() => {
    setShowNavDrawer(false);
    clearSearch();
    logAppEvent('chat_list_closed');
  }, [clearSearch, logAppEvent]);

  const handleSelectMainSection = useCallback(
    (section: 'chat' | 'dashboard') => {
      setSelectedMainSection(section);
      closeNavDrawer();
    },
    [closeNavDrawer]
  );

  // Computed values for Stop All and Approvals (SSOT from active sessions stream)
  const hasActiveSessions = activeSessions.size > 0;
  const pendingApprovals = useMemo(() => {
    const approvals: Array<{
      sessionId: string;
      agentId: string;
      agentName: string;
      title: string;
    }> = [];
    for (const [sessionId, session] of activeSessions) {
      if (session.hasPendingApproval) {
        approvals.push({
          sessionId,
          agentId: session.agentId,
          agentName: session.agentName ?? 'Unknown Agent',
          title: session.title || session.agentName || 'Untitled',
        });
      }
    }
    return approvals;
  }, [activeSessions]);
  const hasPendingApprovals = pendingApprovals.length > 0;

  // Stop All Sessions handler
  const handleStopAllSessions = useCallback(async () => {
    if (activeSessions.size === 0) {
      setShowStopAllConfirm(false);
      return;
    }

    logAppEvent('stop_all_sessions_started', {
      active_session_count: activeSessions.size,
    });
    setIsStoppingAll(true);
    try {
      const cancelPromises = Array.from(activeSessions.entries()).map(async ([sessionId]) => {
        // Use the remote-access /chats/:sessionId/stop endpoint to stop the session
        const stopUrl = appendRemoteAccessDeviceId(
          `${REMOTE_ACCESS_API_URL}/chats/${encodeURIComponent(sessionId)}/stop`
        );
        await fetch(stopUrl, {
          method: 'POST',
          headers: buildAuthHeaders(),
        });
      });

      await Promise.allSettled(cancelPromises);
      // Refresh chats after stopping
      void loadChats(chatFetchLimit);
      logAppEvent('stop_all_sessions_completed', {
        stopped_session_count: activeSessions.size,
      });
    } catch (error) {
      console.warn('Failed to stop all sessions:', error);
      logAppEvent('stop_all_sessions_failed', {
        active_session_count: activeSessions.size,
      });
    } finally {
      setIsStoppingAll(false);
      setShowStopAllConfirm(false);
    }
  }, [
    activeSessions,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    chatFetchLimit,
    loadChats,
    logAppEvent,
  ]);

  const performEmergencyKillSwitch = useCallback(async () => {
    if (!hasSession || isEmergencyKillInFlight) {
      return;
    }

    setIsEmergencyKillInFlight(true);
    logAppEvent('emergency_kill_switch_started');

    try {
      const killUrl = appendRemoteAccessDeviceId(
        `${REMOTE_ACCESS_API_URL}/system/emergency-kill-switch`
      );
      const requestPayload = {
        trigger: 'mobile_emergency_kill_switch',
        requestedAt: new Date().toISOString(),
      };
      if (!accessTokenRef.current) {
        await refreshAccessTokenSafely();
      }
      const response = await fetchWithRetry(
        killUrl,
        () => {
          const signedRequest = buildSignedRequest('POST', requestPayload, {
            encrypt: true,
          });
          const bearerToken = accessTokenRef.current
            ? accessTokenRef.current.startsWith('Bearer ')
              ? accessTokenRef.current
              : `Bearer ${accessTokenRef.current}`
            : null;
          const headers = { ...signedRequest.headers };
          if (bearerToken) {
            if (!headers.Authorization) {
              headers.Authorization = bearerToken;
            }
            if (!headers['X-Aglit-Authorization']) {
              headers['X-Aglit-Authorization'] = bearerToken;
            }
          }
          return {
            method: 'POST',
            headers,
            body: signedRequest.body,
          };
        },
        {
          onRetry: async (_, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      Alert.alert(
        t('mobileApp.emergencyKill.activatedTitle'),
        t('mobileApp.emergencyKill.activatedMessage')
      );
      logAppEvent('emergency_kill_switch_completed');
    } catch (error) {
      console.warn('Failed to activate emergency kill switch:', error);
      Alert.alert(
        t('mobileApp.emergencyKill.failedTitle'),
        t('mobileApp.emergencyKill.failedMessage')
      );
      logAppEvent('emergency_kill_switch_failed', {
        error_name: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      setIsEmergencyKillInFlight(false);
    }
  }, [
    appendRemoteAccessDeviceId,
    buildSignedRequest,
    hasSession,
    isEmergencyKillInFlight,
    logAppEvent,
    refreshAccessTokenSafely,
    t,
  ]);

  const confirmEmergencyKillSwitch = useCallback(() => {
    Alert.alert(
      t('mobileApp.emergencyKill.confirmTitle'),
      t('mobileApp.emergencyKill.confirmMessage'),
      [
        {
          text: t('common.action.cancel'),
          style: 'cancel',
        },
        {
          text: t('settingsDialog.activateEmergencyKillSwitch'),
          style: 'destructive',
          onPress: () => {
            void performEmergencyKillSwitch();
          },
        },
      ]
    );
  }, [performEmergencyKillSwitch, t]);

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
  const chatLandingAglitOptions = useMemo<ChatLandingAglitOption[]>(() => {
    const byId = new Map<string, ChatLandingAglitOption>();
    byId.set(DEFAULT_CHAT_LANDING_AGLIT_ID, {
      id: DEFAULT_CHAT_LANDING_AGLIT_ID,
      label: 'Default',
      kind: 'default',
      primaryAssistantAgentId: rootChatLandingAssistant.id || ROOT_AGENT_ID,
      primaryAssistantName:
        firstNonEmptyString(rootChatLandingAssistant.name, ROOT_AGENT_NAME) ?? ROOT_AGENT_NAME,
      primaryAssistantShortDescription:
        firstNonEmptyString(
          rootChatLandingAssistant.shortDescription,
          rootChatLandingAssistant.description,
          ROOT_AGENT_TAGLINE
        ) ?? ROOT_AGENT_TAGLINE,
    });

    for (const reference of availableHomeReferences) {
      if (!reference.id || byId.has(reference.id)) {
        continue;
      }

      const explicitAssistantId = firstNonEmptyString(reference.primaryAssistantAgentId);
      const explicitAssistant = explicitAssistantId
        ? (agents.find(agent => matchesAgentId(explicitAssistantId, agent.id)) ?? null)
        : null;
      const scopedAssistant =
        explicitAssistant ??
        agents.find(agent => {
          const source = resolveMobileManagedAgentSource(agent);
          if (!referenceMatchesManagedSource(reference, source)) {
            return false;
          }
          const agentRecord = agent as Record<string, unknown>;
          return agentRecord.hidden !== true && agentRecord.disabled !== true;
        }) ??
        agents.find(agent =>
          referenceMatchesManagedSource(reference, resolveMobileManagedAgentSource(agent))
        ) ??
        null;
      const resolvedAssistant = scopedAssistant ?? rootChatLandingAssistant;
      const resolvedAssistantId =
        explicitAssistant?.id ??
        resolvedAssistant.id ??
        explicitAssistantId ??
        rootChatLandingAssistant.id ??
        ROOT_AGENT_ID;

      byId.set(reference.id, {
        id: reference.id,
        label:
          firstNonEmptyString(
            reference.displayName,
            reference.companyName,
            reference.organizationName,
            reference.teamName,
            reference.slug,
            reference.id
          ) ?? reference.id,
        kind: 'reference',
        scopeType: reference.scopeType,
        companyId: reference.companyId,
        organizationId: reference.organizationId,
        teamId: reference.teamId,
        companyName: reference.companyName,
        organizationName: reference.organizationName,
        teamName: reference.teamName,
        primaryAssistantAgentId: resolvedAssistantId,
        primaryAssistantName:
          firstNonEmptyString(
            reference.primaryAssistantName,
            explicitAssistant?.name,
            resolvedAssistant.name,
            ROOT_AGENT_NAME
          ) ?? ROOT_AGENT_NAME,
        primaryAssistantShortDescription:
          firstNonEmptyString(
            explicitAssistant?.shortDescription,
            explicitAssistant?.description,
            reference.primaryAssistantShortDescription,
            resolvedAssistant.shortDescription,
            resolvedAssistant.description,
            ROOT_AGENT_TAGLINE
          ) ?? ROOT_AGENT_TAGLINE,
        ...(Array.isArray(reference.primaryAssistantExamplePhrases) &&
        reference.primaryAssistantExamplePhrases.length > 0
          ? {
              primaryAssistantExamplePhrases: reference.primaryAssistantExamplePhrases.slice(0, 8),
            }
          : {}),
      });
    }

    return Array.from(byId.values()).sort((left, right) => {
      if (left.id === DEFAULT_CHAT_LANDING_AGLIT_ID) {
        return -1;
      }
      if (right.id === DEFAULT_CHAT_LANDING_AGLIT_ID) {
        return 1;
      }

      const sectionRank = ['user', 'team', 'organization', 'company'];
      const sectionDiff =
        sectionRank.indexOf(getChatLandingAglitSectionKey(left)) -
        sectionRank.indexOf(getChatLandingAglitSectionKey(right));
      if (sectionDiff !== 0) {
        return sectionDiff;
      }

      const companyDiff = (left.companyName || left.companyId || '').localeCompare(
        right.companyName || right.companyId || ''
      );
      if (companyDiff !== 0) {
        return companyDiff;
      }

      const organizationDiff = (left.organizationName || left.organizationId || '').localeCompare(
        right.organizationName || right.organizationId || ''
      );
      if (organizationDiff !== 0) {
        return organizationDiff;
      }

      const teamDiff = (left.teamName || left.teamId || '').localeCompare(
        right.teamName || right.teamId || ''
      );
      if (teamDiff !== 0) {
        return teamDiff;
      }

      return left.label.localeCompare(right.label);
    });
  }, [agents, availableHomeReferences, rootChatLandingAssistant]);
  const chatLandingAglitSections = useMemo<ChatLandingAglitSection[]>(() => {
    const definitions: Array<Pick<ChatLandingAglitSection, 'key' | 'label'>> = [
      { key: 'user', label: 'User' },
      { key: 'team', label: 'Team' },
      { key: 'organization', label: 'Organization' },
      { key: 'company', label: 'Company' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: chatLandingAglitOptions.filter(
          option => getChatLandingAglitSectionKey(option) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [chatLandingAglitOptions]);
  const preferredChatLandingAglitId = useMemo(
    () => getPreferredChatLandingAglitId(chatLandingAglitOptions),
    [chatLandingAglitOptions]
  );
  const selectedChatLandingAglit = useMemo<ChatLandingAglitOption>(
    () =>
      chatLandingAglitOptions.find(option => option.id === selectedChatLandingAglitId) ??
      chatLandingAglitOptions.find(option => option.id === preferredChatLandingAglitId) ??
      chatLandingAglitOptions[0] ?? {
        id: DEFAULT_CHAT_LANDING_AGLIT_ID,
        label: 'Default',
        kind: 'default',
        primaryAssistantAgentId: rootChatLandingAssistant.id || ROOT_AGENT_ID,
        primaryAssistantName: ROOT_AGENT_NAME,
        primaryAssistantShortDescription: ROOT_AGENT_TAGLINE,
      },
    [
      chatLandingAglitOptions,
      preferredChatLandingAglitId,
      rootChatLandingAssistant.id,
      selectedChatLandingAglitId,
    ]
  );
  const selectedChatLandingAgentSummary = useMemo(
    () =>
      agents.find(agent =>
        matchesAgentId(selectedChatLandingAglit.primaryAssistantAgentId, agent.id)
      ) ?? rootChatLandingAssistant,
    [agents, rootChatLandingAssistant, selectedChatLandingAglit.primaryAssistantAgentId]
  );
  const selectedChatLandingAgentId =
    firstNonEmptyString(
      selectedChatLandingAglit.primaryAssistantAgentId,
      selectedChatLandingAgentSummary.id,
      ROOT_AGENT_ID
    ) ?? ROOT_AGENT_ID;
  const [chatLandingPersonalization, setChatLandingPersonalization] =
    useState<HomePersonalization | null>(null);
  const [chatLandingFeedTaskItems, setChatLandingFeedTaskItems] = useState<
    MobileChatLandingFeedTaskItem[]
  >([]);
  const [chatLandingUseWorkspaceTaskRailOnly, setChatLandingUseWorkspaceTaskRailOnly] =
    useState(false);
  const [chatLandingPersonalizeDialogOpen, setChatLandingPersonalizeDialogOpen] = useState(false);
  const [chatLandingRefreshingSuggestions, setChatLandingRefreshingSuggestions] = useState(false);
  const chatLandingPersonalizationWasRunningRef = useRef(false);
  useEffect(() => {
    selectedChatLandingAgentIdRef.current = selectedChatLandingAgentId;
    selectedChatLandingAglitIdRef.current = selectedChatLandingAglit.id;
  }, [selectedChatLandingAgentId, selectedChatLandingAglit.id]);
  const selectedChatLandingAgentName = useMemo(
    () =>
      firstNonEmptyString(
        selectedChatLandingAglit.primaryAssistantName,
        selectedChatLandingAgentSummary?.name,
        ROOT_AGENT_NAME
      ) ?? ROOT_AGENT_NAME,
    [selectedChatLandingAgentSummary, selectedChatLandingAglit.primaryAssistantName]
  );
  const landingPrewarmChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!hasSession) {
      return null;
    }
    const resolvedAgent = resolveAgentTarget(selectedChatLandingAgentId, activeRemoteDeviceId);
    return {
      agentId: resolvedAgent.agentId,
      title: selectedChatLandingAgentName,
    };
  }, [activeRemoteDeviceId, hasSession, selectedChatLandingAgentId, selectedChatLandingAgentName]);

  useEffect(() => {
    if (activeChat || warmingChatTarget || mountedChatTarget || !landingPrewarmChatTarget) {
      return;
    }
    console.log('[chat] prewarming persistent WebView target', {
      agentId: landingPrewarmChatTarget.agentId,
      title: landingPrewarmChatTarget.title,
    });
    setMountedChatTarget(landingPrewarmChatTarget);
  }, [activeChat, landingPrewarmChatTarget, mountedChatTarget, warmingChatTarget]);

  const chatLandingTitleLabel = useMemo(
    () => selectedChatLandingAgentName,
    [selectedChatLandingAgentName]
  );
  const chatLandingBadgeTitle = useMemo(
    () => getChatLandingBadgeTitle(selectedChatLandingAglit),
    [selectedChatLandingAglit]
  );
  const chatLandingBadgeSubtitle = useMemo(
    () => getChatLandingBadgeSubtitle(selectedChatLandingAglit),
    [selectedChatLandingAglit]
  );
  const chatLandingDescription = useMemo(
    () =>
      firstNonEmptyString(
        selectedChatLandingAglit.primaryAssistantShortDescription,
        selectedChatLandingAgentSummary?.shortDescription,
        selectedChatLandingAgentSummary?.description,
        ROOT_AGENT_TAGLINE
      ) ?? ROOT_AGENT_TAGLINE,
    [selectedChatLandingAgentSummary, selectedChatLandingAglit.primaryAssistantShortDescription]
  );
  useEffect(() => {
    if (selectedMainSection !== 'chat') {
      return;
    }

    const matchingAgents = agents
      .filter(agent => matchesAgentId(selectedChatLandingAglit.primaryAssistantAgentId, agent.id))
      .map(agent => ({
        id: agent.id,
        name: agent.name,
        shortDescription:
          typeof agent.shortDescription === 'string' ? agent.shortDescription : undefined,
        importSource:
          (agent as { importSource?: { agentId?: string; sourceUrl?: string } }).importSource ??
          null,
      }));

    console.log('[mobile chat landing] assistant resolution', {
      selectedAglit: {
        id: selectedChatLandingAglit.id,
        label: selectedChatLandingAglit.label,
        kind: selectedChatLandingAglit.kind,
        primaryAssistantAgentId: selectedChatLandingAglit.primaryAssistantAgentId,
        primaryAssistantName: selectedChatLandingAglit.primaryAssistantName,
        primaryAssistantShortDescription: selectedChatLandingAglit.primaryAssistantShortDescription,
      },
      resolvedAgent: selectedChatLandingAgentSummary
        ? {
            id: selectedChatLandingAgentSummary.id,
            name: selectedChatLandingAgentSummary.name,
            shortDescription:
              typeof selectedChatLandingAgentSummary.shortDescription === 'string'
                ? selectedChatLandingAgentSummary.shortDescription
                : undefined,
            description:
              typeof selectedChatLandingAgentSummary.description === 'string'
                ? selectedChatLandingAgentSummary.description
                : undefined,
          }
        : null,
      rendered: {
        title: chatLandingTitleLabel,
        description: chatLandingDescription,
      },
      matchingAgents,
    });
  }, [
    agents,
    chatLandingDescription,
    chatLandingTitleLabel,
    selectedChatLandingAgentSummary,
    selectedChatLandingAglit,
    selectedMainSection,
  ]);

  useEffect(() => {
    if (!hasSession || !selectedChatLandingAgentId) {
      setChatLandingPersonalization(null);
      setChatLandingFeedTaskItems([]);
      setChatLandingUseWorkspaceTaskRailOnly(false);
      return;
    }
    void loadChatLandingFeed(
      selectedChatLandingAgentId,
      selectedChatLandingAglit.kind === 'reference' ? selectedChatLandingAglit.id : null
    );
  }, [
    hasSession,
    loadChatLandingFeed,
    selectedChatLandingAgentId,
    selectedChatLandingAglit.id,
    selectedChatLandingAglit.kind,
  ]);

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

  const handleHomeScopeChange = useCallback(
    (value: string) => {
      if (!homeScopeOptions.some(option => option.value === value)) {
        return;
      }
      setSelectedHomeScopeValue(value);
    },
    [homeScopeOptions]
  );

  const agentPages = useMemo(() => {
    if (displayedAgents.length === 0) {
      return [] as AgentSummary[][];
    }
    const pages: AgentSummary[][] = [];
    for (let i = 0; i < displayedAgents.length; i += DEFAULT_AGENTS_PER_PAGE) {
      pages.push(displayedAgents.slice(i, i + DEFAULT_AGENTS_PER_PAGE));
    }
    return pages;
  }, [displayedAgents]);

  const totalAgentPages = agentPages.length;

  const goToAgentsPage = useCallback(
    (index: number, animate = true) => {
      if (totalAgentPages === 0) {
        agentsShouldAnimateRef.current = false;
        if (agentsPage !== 0) {
          setAgentsPage(0);
        }
        return;
      }

      const maxIndex = totalAgentPages - 1;
      const clamped = Math.max(0, Math.min(index, maxIndex));

      if (clamped === agentsPage) {
        return;
      }

      agentsShouldAnimateRef.current = animate;
      setAgentsPage(clamped);
    },
    [agentsPage, totalAgentPages]
  );

  const sectionMaxWidth = useMemo(() => {
    // Use width-based detection for more reliable tablet sizing
    // iPads typically have 768px+ width
    if (windowWidth >= 768) {
      return windowWidth - 80; // Large tablet - use most of screen width
    } else if (windowWidth >= 600) {
      return windowWidth - 60; // Small tablet / large phone
    }
    return 400; // Phone
  }, [windowWidth]);

  const agentCardWidth = useMemo(() => {
    if (windowWidth >= 768) {
      // Large tablet - sized so 2-3 cards visible
      return Math.floor((sectionMaxWidth - 32) / 2.5);
    } else if (windowWidth >= 600) {
      // Small tablet
      return Math.floor((sectionMaxWidth - 24) / 2.2);
    }
    // Phone - single card, constrained width
    return Math.min(Math.max(windowWidth - 72, 280), 520);
  }, [windowWidth, sectionMaxWidth]);

  const agentPageWidth = useMemo(() => {
    // Page width = card width + gap for smooth snapping
    return agentCardWidth + 16;
  }, [agentCardWidth]);

  const agentsPagerRef = useRef<ScrollViewType | null>(null);
  const agentsShouldAnimateRef = useRef(false);

  const scrollAgentsToPage = useCallback(
    (pageIndex: number, animated = true) => {
      if (!agentsPagerRef.current) {
        return;
      }
      agentsPagerRef.current.scrollTo({
        x: pageIndex * agentPageWidth,
        animated,
      });
    },
    [agentPageWidth]
  );

  const handleAgentsPrevPage = useCallback(() => {
    goToAgentsPage(agentsPage - 1);
  }, [agentsPage, goToAgentsPage]);

  const handleAgentsNextPage = useCallback(() => {
    goToAgentsPage(agentsPage + 1);
  }, [agentsPage, goToAgentsPage]);

  const handleAgentsPagerMomentumEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetX = event.nativeEvent.contentOffset.x;
      const pageIndex = Math.round(offsetX / agentPageWidth);
      if (pageIndex !== agentsPage) {
        agentsShouldAnimateRef.current = false;
        setAgentsPage(pageIndex);
      }
    },
    [agentPageWidth, agentsPage]
  );

  useEffect(() => {
    const maxIndex = Math.max(0, totalAgentPages - 1);
    const targetIndex = Math.min(agentsPage, maxIndex);
    const animated = agentsShouldAnimateRef.current;

    if (targetIndex !== agentsPage) {
      setAgentsPage(targetIndex);
      scrollAgentsToPage(targetIndex, animated);
      agentsShouldAnimateRef.current = false;
      return;
    }

    scrollAgentsToPage(targetIndex, animated);
    agentsShouldAnimateRef.current = false;
  }, [agentsPage, totalAgentPages, scrollAgentsToPage]);

  useEffect(() => {
    if (hasSession) {
      void loadAgents();
      void loadChats(CHAT_FETCH_LIMIT, { reset: true });
      void loadTasks();
      void loadHomeReferences();
      void loadHomeWidgets();
    } else {
      setAgents([]);
      setChats([]);
      setTasks([]);
      setAvailableHomeReferences([]);
      setHomeWidgets([]);
      setAgentsPage(0);
      setTotalChatCount(0);
      setChatFetchLimit(CHAT_FETCH_LIMIT);
      setChatPage(0);
    }
  }, [hasSession, loadAgents, loadChats, loadHomeReferences, loadHomeWidgets, loadTasks]);

  useEffect(() => {
    if (hasSession && activeRemoteDeviceIdRef.current) {
      void loadAgents();
      void loadChats(CHAT_FETCH_LIMIT, { reset: true });
      void loadTasks();
      void loadHomeReferences();
      void loadHomeWidgets();
    }
  }, [
    activeRemoteDeviceId,
    hasSession,
    loadAgents,
    loadChats,
    loadHomeReferences,
    loadHomeWidgets,
    loadTasks,
  ]);

  const allowAnyDeviceForTwoFactorRef = useRef(false);
  const twoFactorFlowRef = useRef<'connect' | 'add'>('connect');
  const pickPreferredRemoteDeviceId = useCallback((excludeId?: string | null): string | null => {
    return pickPreferredRemoteDesktopDeviceId(
      remoteDevicesRef.current,
      remoteSessionByDeviceRef.current,
      excludeId ?? null
    );
  }, []);
  const selectFallbackRemoteDeviceId = useCallback(
    (excludeId?: string | null, availableDevices?: Array<{ deviceId: string }>): string | null => {
      const preferred = pickPreferredRemoteDeviceId(excludeId ?? null);
      if (preferred) {
        return preferred;
      }
      if (Array.isArray(availableDevices) && availableDevices.length > 0) {
        return availableDevices[0]?.deviceId ?? null;
      }
      return null;
    },
    [pickPreferredRemoteDeviceId]
  );

  const openTwoFactorDialogForDevice = useCallback(
    (deviceId: string | null, options?: { allowAnyDevice?: boolean; mode?: 'connect' | 'add' }) => {
      allowAnyDeviceForTwoFactorRef.current = Boolean(options?.allowAnyDevice);
      twoFactorFlowRef.current = options?.mode ?? 'connect';
      if (deviceId) {
        twoFactorTargetDeviceIdRef.current = deviceId;
        // Always pin explicit device choices so follow-up retries cannot drift to another machine.
        pinnedRemoteDeviceIdRef.current = deviceId;
        if (twoFactorFlowRef.current !== 'add') {
          applyRemoteSessionForDevice(deviceId, { reloadWebView: false });
        }
      } else {
        twoFactorTargetDeviceIdRef.current = null;
        if (allowAnyDeviceForTwoFactorRef.current) {
          const fallbackDeviceId =
            pinnedRemoteDeviceIdRef.current ||
            activeRemoteDeviceIdRef.current ||
            pickPreferredRemoteDeviceId(null);
          if (fallbackDeviceId) {
            twoFactorTargetDeviceIdRef.current = fallbackDeviceId;
          }
        }
      }
      setTwoFactorChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      autoTwoFactorRequestedRef.current = false;
      logAppEvent('two_factor_dialog_opened', {
        flow: twoFactorFlowRef.current,
        has_target_device: Boolean(deviceId),
        allow_any_device: Boolean(options?.allowAnyDevice),
      });
      setShowAnywhereAccessDialog(true);
      openedAnywhereAccessDialogRef.current = true;
    },
    [applyRemoteSessionForDevice, logAppEvent, pickPreferredRemoteDeviceId]
  );

  const applyChallengeTargetFromPayload = useCallback(
    (payload: unknown, context: string) => {
      const target = extractChallengeTarget(payload);
      if (!target?.deviceId) {
        return;
      }
      if (twoFactorTargetDeviceIdRef.current !== target.deviceId) {
        console.log(`[2FA] Using challenge device ${target.deviceId} from ${context}`);
      }
      twoFactorTargetDeviceIdRef.current = target.deviceId;
      if (twoFactorFlowRef.current !== 'add') {
        pinnedRemoteDeviceIdRef.current = target.deviceId;
        applyRemoteSessionForDevice(target.deviceId, { reloadWebView: false });
      }
    },
    [applyRemoteSessionForDevice]
  );

  // Show Anywhere Access setup dialog when device setup is required, desktop is unreachable, or connection lost
  const needsSetupDialog =
    agentsError === DEVICE_SETUP_REQUIRED ||
    agentsError === DESKTOP_UNREACHABLE ||
    agentsError === CONNECTION_LOST ||
    chatsError === DEVICE_SETUP_REQUIRED ||
    chatsError === DESKTOP_UNREACHABLE ||
    chatsError === CONNECTION_LOST;

  useEffect(() => {
    if (
      needsSetupDialog &&
      !openedAnywhereAccessDialogRef.current &&
      !suppressAutoTwoFactorDialogRef.current
    ) {
      openedAnywhereAccessDialogRef.current = true;
      openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
    }
  }, [needsSetupDialog, openTwoFactorDialogForDevice]);

  // Proactively show 2FA dialog if user has session but no signing keys
  useEffect(() => {
    if (
      hasSession &&
      !isRestoringSession &&
      !openedAnywhereAccessDialogRef.current &&
      !suppressAutoTwoFactorDialogRef.current &&
      !signingKeysRef.current &&
      !encryptionKeysRef.current
    ) {
      // Check if we actually need keys (i.e., remote access is enabled on desktop)
      // We'll detect this when API calls fail, so only show proactively if we have
      // a remote session token but no keys
      if (remoteSessionTokenRef.current && !signingKeysRef.current) {
        console.log('[2FA] Have session token but no signing keys - showing setup dialog');
        openedAnywhereAccessDialogRef.current = true;
        openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
      }
    }
  }, [hasSession, isRestoringSession, openTwoFactorDialogForDevice]);

  // Get or create a stable client instance ID for 2FA
  const getClientInstanceId = useCallback(async (): Promise<string> => {
    if (clientInstanceIdRef.current) {
      return clientInstanceIdRef.current;
    }
    try {
      const stored = await SecureStore.getItemAsync(CLIENT_INSTANCE_STORAGE_KEY);
      if (stored && stored.trim().length > 0) {
        clientInstanceIdRef.current = stored.trim();
        return stored.trim();
      }
    } catch {
      // ignore
    }
    const newId = generateNonce();
    clientInstanceIdRef.current = newId;
    void SecureStore.setItemAsync(CLIENT_INSTANCE_STORAGE_KEY, newId).catch(() => {});
    return newId;
  }, []);

  // Build default device label for 2FA
  const buildDefaultDeviceLabel = useCallback((): string => {
    const brand = Device.brand || '';
    const model = Device.modelName || Device.modelId || '';
    const os = Platform.OS === 'ios' ? 'iOS' : 'Android';
    const parts = [brand, model, os].filter(p => p && p.trim().length > 0);
    return parts.length > 0 ? parts.join(' ') : 'Mobile Device';
  }, []);

  const extractChallengeTarget = useCallback((payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      return null;
    }
    const record = payload as Record<string, unknown>;
    const candidate =
      typeof record._challengeDeviceId === 'string'
        ? record._challengeDeviceId
        : typeof record.challengeDeviceId === 'string'
          ? record.challengeDeviceId
          : null;
    let deviceId = candidate?.trim() ?? '';

    const challenge = record.challenge as Record<string, unknown> | undefined;
    if (!deviceId && challenge && typeof challenge.deviceId === 'string') {
      deviceId = challenge.deviceId.trim();
    }
    if (!deviceId && challenge && typeof challenge._challengeDeviceId === 'string') {
      deviceId = challenge._challengeDeviceId.trim();
    }

    const deviceName =
      typeof record._challengeDeviceName === 'string'
        ? record._challengeDeviceName
        : typeof record.challengeDeviceName === 'string'
          ? record.challengeDeviceName
          : typeof challenge?.deviceName === 'string'
            ? challenge.deviceName
            : undefined;

    if (!deviceId) {
      return null;
    }

    return {
      deviceId,
      deviceName,
    };
  }, []);

  const autoTwoFactorRequestedRef = useRef(false);

  // Handle Anywhere Access setup completion
  const handleAnywhereAccessComplete = useCallback(() => {
    setShowAnywhereAccessDialog(false);
    setAgentsError(null);
    setChatsError(null);
    openedAnywhereAccessDialogRef.current = false;
    allowAnyDeviceForTwoFactorRef.current = false;
    twoFactorFlowRef.current = 'connect';
    forceNewChallengeRef.current = false; // Reset force challenge flag on successful completion
    autoTwoFactorRequestedRef.current = false;
    hadValidSessionRef.current = true; // Mark that we now have a valid session
    reconnectAttemptRef.current = 0; // Reset reconnect attempts on success
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    setTwoFactorChallenge(null);
    setTwoFactorCode('');
    setTwoFactorError(null);
    twoFactorTargetDeviceIdRef.current = null;
    // Force WebView remount to pick up the new signing/encryption keys
    // The injectedJavaScriptBeforeContentLoaded only runs on initial load
    setWebViewReloadKey(prev => prev + 1);
    logAppEvent('two_factor_completed', {
      flow: twoFactorFlowRef.current,
      had_challenge: Boolean(twoFactorChallenge),
    });
    void loadAgents();
    void loadChats(CHAT_FETCH_LIMIT, { reset: true });
    void loadTasks();
    void loadHomeReferences();
    void loadHomeWidgets();
  }, [
    loadAgents,
    loadChats,
    loadHomeReferences,
    loadHomeWidgets,
    loadTasks,
    logAppEvent,
    twoFactorChallenge,
  ]);

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    void loadRemoteDevices();
  }, [hasSession, accessTokenVersion, loadRemoteDevices]);

  // Request 2FA challenge from desktop
  const requestTwoFactorChallenge = useCallback(async () => {
    setIsTwoFactorLoading(true);
    setTwoFactorError(null);
    setTwoFactorChallenge(null);
    logAppEvent('two_factor_challenge_requested', {
      flow: twoFactorFlowRef.current,
    });

    try {
      const token = accessTokenRef.current;
      if (!token) {
        setTwoFactorError('Sign in to request a verification code.');
        logAppEvent('two_factor_challenge_failed', {
          flow: twoFactorFlowRef.current,
          reason: 'missing_auth_token',
        });
        return;
      }

      const fetchWithTimeout = async (url: string, init: RequestInit) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TWO_FACTOR_REQUEST_TIMEOUT_MS);
        try {
          return await fetch(url, {
            ...init,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeoutId);
        }
      };

      const clientInstanceId = await getClientInstanceId();
      const isAddFlow = twoFactorFlowRef.current === 'add';
      const deviceLabel = twoFactorDeviceLabel.trim() || buildDefaultDeviceLabel();

      const challengeDeviceId =
        typeof twoFactorChallenge?.deviceId === 'string'
          ? twoFactorChallenge.deviceId.trim()
          : typeof (twoFactorChallenge as { _challengeDeviceId?: unknown })?._challengeDeviceId ===
              'string'
            ? String(
                (twoFactorChallenge as { _challengeDeviceId?: unknown })._challengeDeviceId
              ).trim()
            : '';
      const fallbackTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? (twoFactorTargetDeviceIdRef.current ??
          pinnedRemoteDeviceIdRef.current ??
          activeRemoteDeviceIdRef.current ??
          pickPreferredRemoteDeviceId(null))
        : (twoFactorTargetDeviceIdRef.current ??
          pinnedRemoteDeviceIdRef.current ??
          activeRemoteDeviceIdRef.current);
      if (fallbackTargetDeviceId && !twoFactorTargetDeviceIdRef.current) {
        twoFactorTargetDeviceIdRef.current = fallbackTargetDeviceId;
      }
      const targetDeviceId = challengeDeviceId || fallbackTargetDeviceId;
      const authUrl = targetDeviceId
        ? `${REMOTE_ACCESS_API_URL}/chats/auth?deviceId=${encodeURIComponent(targetDeviceId)}`
        : `${REMOTE_ACCESS_API_URL}/chats/auth`;

      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
        'X-Aglit-Client-Instance': clientInstanceId,
        'X-Aglit-Device-Label': deviceLabel,
      };

      // Add OAuth token
      headers.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;

      // Add existing session token only for connect flow, and prefer the token cached
      // for the target device so we don't accidentally authenticate against another machine.
      const activeDeviceId = activeRemoteDeviceIdRef.current;
      const targetDeviceToken = targetDeviceId
        ? (remoteSessionByDeviceRef.current[targetDeviceId]?.sessionToken ?? null)
        : null;
      const allowActiveDeviceTokenFallback =
        !targetDeviceId || (activeDeviceId && targetDeviceId === activeDeviceId);
      const existingToken = isAddFlow
        ? null
        : (targetDeviceToken ??
          (allowActiveDeviceTokenFallback ? remoteSessionTokenRef.current : null));
      if (existingToken) {
        headers['X-Aglit-Remote-Session'] = existingToken;
      }
      console.log('[2FA] Requesting challenge from:', authUrl);

      const requestResetChallenge = async (): Promise<boolean> => {
        const resetHeaders = {
          ...headers,
          'X-Aglit-Force-Challenge-Reset': '1',
        };
        delete (resetHeaders as any)['X-Aglit-Remote-Session'];

        const resetUrl = new URL(authUrl);
        resetUrl.searchParams.set('resetChallenge', '1');

        const resetResponse = await fetchWithTimeout(resetUrl.toString(), {
          method: 'GET',
          headers: resetHeaders,
        });

        if (!resetResponse.ok) {
          const resetErrorPayload = await resetResponse.json().catch(() => null);
          setTwoFactorError(
            resetErrorPayload?.message || 'Unable to start verification. Please try again.'
          );
          return false;
        }

        const resetPayload = await resetResponse.json().catch(() => null);
        applyChallengeTargetFromPayload(resetPayload, 'requestTwoFactorChallengeReset');
        if (resetPayload?.challenge) {
          setTwoFactorChallenge(resetPayload.challenge);
          logAppEvent('two_factor_challenge_received', {
            flow: twoFactorFlowRef.current,
            source: 'reset',
            has_target_device: Boolean(targetDeviceId),
          });
          if (!twoFactorDeviceLabel) {
            setTwoFactorDeviceLabel(
              resetPayload.challenge.deviceLabel || buildDefaultDeviceLabel()
            );
          }
          return true;
        }

        setTwoFactorError('Unable to start verification. Please try again.');
        return false;
      };

      const response = await fetchWithTimeout(authUrl, {
        method: 'GET',
        headers,
      });

      if (!response.ok) {
        if (response.status === 401) {
          setTwoFactorError('Session expired. Please sign in again.');
          return;
        }
        const errorPayload = await response.json().catch(() => null);
        applyChallengeTargetFromPayload(errorPayload, 'requestTwoFactorChallengeError');
        setTwoFactorError(
          errorPayload?.message || 'Unable to start verification. Please try again.'
        );
        return;
      }

      const payload = await response.json().catch(() => null);
      applyChallengeTargetFromPayload(payload, 'requestTwoFactorChallenge');
      console.log('[2FA] Auth response:', payload);

      if (payload?.authenticated) {
        logAppEvent('two_factor_already_authenticated', {
          flow: twoFactorFlowRef.current,
          has_target_device: Boolean(targetDeviceId),
        });
        if (isAddFlow) {
          const hasReusableDeviceKeys =
            !!signingKeysRef.current?.privateKeyBase64 &&
            !!signingKeysRef.current?.publicKeyBase64 &&
            !!encryptionKeysRef.current?.privateKeyBase64 &&
            !!encryptionKeysRef.current?.publicKeyBase64;
          const payloadSessionId =
            typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
          const payloadSessionToken =
            typeof payload?.sessionToken === 'string' ? payload.sessionToken.trim() : '';
          const payloadServerPublicKey =
            typeof payload?.serverEncryptionPublicKey === 'string'
              ? payload.serverEncryptionPublicKey.trim()
              : '';

          if (targetDeviceId && payloadSessionId && payloadSessionToken) {
            if (!hasReusableDeviceKeys || forceNewChallengeRef.current) {
              console.log(
                '[2FA] Add-device flow authenticated without reusable device keys; forcing new challenge'
              );
              forceNewChallengeRef.current = false;
              const forcedChallengeCreated = await requestResetChallenge();
              if (forcedChallengeCreated) {
                return;
              }
              setTwoFactorError(
                'Verification code required for this computer. Please send a new code.'
              );
              return;
            }
            const existingDeviceSession = remoteSessionByDeviceRef.current[targetDeviceId] as
              | (RemoteSessionRecord & { serverPublicKey?: string })
              | undefined;
            const nextMap = {
              ...remoteSessionByDeviceRef.current,
              [targetDeviceId]: {
                sessionId: payloadSessionId,
                sessionToken: payloadSessionToken,
                serverPublicKey:
                  payloadServerPublicKey ||
                  existingDeviceSession?.serverPublicKey ||
                  encryptionKeysRef.current?.serverPublicKeyBase64,
              },
            } as Record<string, RemoteSessionRecord>;
            persistRemoteSessionMap(nextMap);
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, { reloadWebView: false });

            if (payloadServerPublicKey && encryptionKeysRef.current?.privateKeyBase64) {
              encryptionKeysRef.current = {
                ...encryptionKeysRef.current,
                serverPublicKeyBase64: payloadServerPublicKey,
              };
              derivedAesKeyRef.current = deriveAESKey(
                encryptionKeysRef.current.privateKeyBase64,
                payloadServerPublicKey
              );
              void SecureStore.setItemAsync(
                ENCRYPTION_KEYS_STORAGE_KEY,
                JSON.stringify(encryptionKeysRef.current)
              ).catch(() => {});
            }

            forceNewChallengeRef.current = false;
            handleAnywhereAccessComplete();
            return;
          }

          console.log(
            '[2FA] Add-device flow received authenticated response; forcing new challenge'
          );
          const forcedChallengeCreated = await requestResetChallenge();
          if (forcedChallengeCreated) {
            return;
          }

          const linkedTargetSession = targetDeviceId
            ? remoteSessionByDeviceRef.current[targetDeviceId]
            : null;
          if (
            targetDeviceId &&
            linkedTargetSession?.sessionId &&
            linkedTargetSession?.sessionToken
          ) {
            console.log(
              '[2FA] Add-device flow falling back to cached linked session after challenge reset failed'
            );
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, { reloadWebView: false });
            forceNewChallengeRef.current = false;
            handleAnywhereAccessComplete();
            return;
          }

          if (payload?.requiresTwoFactor === false && !payload?.challenge) {
            setTwoFactorError(
              'Verification code required for this computer. Please send a new code.'
            );
            return;
          }

          // Keep the dialog open with the reset error if we failed to create a challenge.
          return;
        }

        // Already authenticated - check if we have valid keys
        const serverSessionId = payload.sessionId;

        if (payload?.requiresTwoFactor === false && !serverSessionId) {
          console.log('[2FA] 2FA not required for this session; completing setup.');
          forceNewChallengeRef.current = false;
          handleAnywhereAccessComplete();
          return;
        }

        // Skip "already authenticated" shortcut if we detected corrupt keys
        if (forceNewChallengeRef.current) {
          console.log(
            '[2FA] Force new challenge flag set - corrupt keys were detected, requesting fresh 2FA'
          );
          forceNewChallengeRef.current = false; // Reset flag
        } else if (signingKeysRef.current && encryptionKeysRef.current) {
          // Have device keys - complete
          console.log('[2FA] Already authenticated with device keys');
          handleAnywhereAccessComplete();
          return;
        }

        // Keys missing, session mismatch, or forced fresh 2FA - request new challenge
        console.log('[2FA] Requesting new challenge (keys missing, mismatched, or corrupt)');
        if (await requestResetChallenge()) {
          return;
        }
        return;
      }

      if (payload?.requiresTwoFactor && payload?.challenge) {
        setTwoFactorChallenge(payload.challenge);
        logAppEvent('two_factor_challenge_received', {
          flow: twoFactorFlowRef.current,
          source: 'primary',
          has_target_device: Boolean(targetDeviceId),
        });
        if (!twoFactorDeviceLabel) {
          setTwoFactorDeviceLabel(payload.challenge.deviceLabel || buildDefaultDeviceLabel());
        }
        return;
      }

      if (payload?.requiresTwoFactor && !payload?.challenge) {
        // Server indicated 2FA required but didn't include a challenge. Attempt a reset fallback.
        if (await requestResetChallenge()) {
          return;
        }
        setTwoFactorError('Unable to start verification. Please request a new code.');
        return;
      }

      setTwoFactorError('Unable to connect to desktop. Make sure Anywhere Access is enabled.');
    } catch (error) {
      console.warn('[2FA] Failed to request challenge:', error);
      logAppEvent('two_factor_challenge_failed', {
        flow: twoFactorFlowRef.current,
        reason: error instanceof Error ? error.name : 'unknown',
      });
      if (error instanceof Error && error.name === 'AbortError') {
        setTwoFactorError('Connection timed out. Check your desktop app and try again.');
      } else {
        setTwoFactorError('Failed to connect. Check your desktop app and try again.');
      }
    } finally {
      setIsTwoFactorLoading(false);
    }
  }, [
    getClientInstanceId,
    buildDefaultDeviceLabel,
    logAppEvent,
    twoFactorDeviceLabel,
    handleAnywhereAccessComplete,
    applyRemoteSessionForDevice,
    persistRemoteSessionMap,
    pickPreferredRemoteDeviceId,
  ]);

  // Verify 2FA code and register mobile keys
  const verifyTwoFactorCode = useCallback(async () => {
    if (!twoFactorChallenge?.challengeId) {
      setTwoFactorError('Requesting a new verification code...');
      logAppEvent('two_factor_verify_failed', {
        flow: twoFactorFlowRef.current,
        reason: 'missing_challenge',
      });
      await requestTwoFactorChallenge();
      return;
    }
    if (twoFactorCode.trim().length !== 6) {
      setTwoFactorError('Enter the 6-digit code shown on your desktop.');
      logAppEvent('two_factor_verify_failed', {
        flow: twoFactorFlowRef.current,
        reason: 'invalid_code_length',
      });
      return;
    }

    setIsTwoFactorVerifying(true);
    setTwoFactorError(null);
    logAppEvent('two_factor_verify_started', {
      flow: twoFactorFlowRef.current,
    });

    try {
      const clientInstanceId = await getClientInstanceId();
      const deviceLabel = twoFactorDeviceLabel.trim() || buildDefaultDeviceLabel();
      const challengeDeviceId =
        typeof twoFactorChallenge?.deviceId === 'string'
          ? twoFactorChallenge.deviceId.trim()
          : typeof (twoFactorChallenge as { _challengeDeviceId?: unknown })?._challengeDeviceId ===
              'string'
            ? String(
                (twoFactorChallenge as { _challengeDeviceId?: unknown })._challengeDeviceId
              ).trim()
            : '';
      const fallbackTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? (twoFactorTargetDeviceIdRef.current ??
          pinnedRemoteDeviceIdRef.current ??
          activeRemoteDeviceIdRef.current ??
          pickPreferredRemoteDeviceId(null))
        : (twoFactorTargetDeviceIdRef.current ??
          pinnedRemoteDeviceIdRef.current ??
          activeRemoteDeviceIdRef.current);
      if (fallbackTargetDeviceId && !twoFactorTargetDeviceIdRef.current) {
        twoFactorTargetDeviceIdRef.current = fallbackTargetDeviceId;
      }
      const targetDeviceId = challengeDeviceId || fallbackTargetDeviceId;

      // Generate or reuse native signing and ECDH keys (device-based).
      const existingSigningKeys = signingKeysRef.current;
      const existingEncryptionKeys = encryptionKeysRef.current;
      const inferredAlgorithm = existingSigningKeys?.publicKeyBase64
        ? inferSigningAlgorithm(existingSigningKeys.publicKeyBase64)
        : undefined;
      const shouldReuseKeys =
        !!existingSigningKeys?.privateKeyBase64 &&
        !!existingEncryptionKeys?.privateKeyBase64 &&
        !!existingEncryptionKeys?.publicKeyBase64 &&
        !forceNewChallengeRef.current;
      console.log(`[2FA] ${shouldReuseKeys ? 'Reusing' : 'Generating'} native crypto keys...`);
      const signingKeys = shouldReuseKeys ? existingSigningKeys! : generateEd25519KeyPair();
      const signingKeyAlgorithm = shouldReuseKeys
        ? (existingSigningKeys?.algorithm ?? inferredAlgorithm ?? 'Ed25519')
        : 'Ed25519';
      const encryptionKeys = shouldReuseKeys ? existingEncryptionKeys! : generateECDHKeyPair();
      console.log('[2FA] Keys ready:', {
        reusedKeys: shouldReuseKeys,
        signingPrivateKeyLength: signingKeys.privateKeyBase64.length,
        signingPublicKeyLength: signingKeys.publicKeyBase64.length,
        encryptionPrivateKeyLength: encryptionKeys.privateKeyBase64.length,
        encryptionPublicKeyLength: encryptionKeys.publicKeyBase64.length,
      });

      const authUrl = targetDeviceId
        ? `${REMOTE_ACCESS_API_URL}/chats/auth?deviceId=${encodeURIComponent(targetDeviceId)}`
        : `${REMOTE_ACCESS_API_URL}/chats/auth`;
      const body = {
        challengeId: twoFactorChallenge.challengeId,
        code: twoFactorCode.trim(),
        deviceLabel,
        clientInstanceId,
        signingPublicKey: signingKeys.publicKeyBase64,
        signingKeyAlgorithm: signingKeyAlgorithm,
        encryptionPublicKey: encryptionKeys.publicKeyBase64,
      };

      console.log('[2FA] Verifying code...');
      const response = await fetch(authUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: accessTokenRef.current
            ? accessTokenRef.current.startsWith('Bearer ')
              ? accessTokenRef.current
              : `Bearer ${accessTokenRef.current}`
            : '',
        },
        body: JSON.stringify(body),
      });

      const responseClone = response.clone();
      const payload = await response.json().catch(() => null);
      if (!payload) {
        const rawText = await responseClone.text().catch(() => '');
        console.warn('[2FA] Verify returned non-JSON response', {
          status: response.status,
          contentType: response.headers.get('content-type'),
          bodyPreview: rawText.slice(0, 200),
        });
      }
      console.log('[2FA] Verify response:', {
        status: response.status,
        authenticated: payload?.authenticated,
        requiresTwoFactor: payload?.requiresTwoFactor,
      });
      if (payload?.requiresTwoFactor && payload?.challenge) {
        applyChallengeTargetFromPayload(payload, 'verifyTwoFactorCode');
        setTwoFactorChallenge(payload.challenge);
        if (!twoFactorDeviceLabel && payload.challenge.deviceLabel) {
          setTwoFactorDeviceLabel(payload.challenge.deviceLabel);
        }
      }

      if (!payload?.authenticated || !payload?.sessionId || !payload?.sessionToken) {
        const errorMessage =
          payload?.message || payload?.error || 'Unable to verify the code. Please try again.';
        logAppEvent('two_factor_verify_failed', {
          flow: twoFactorFlowRef.current,
          reason: payload?.error || payload?.message || `status_${response.status}`,
        });
        if (payload?.requiresTwoFactor && payload?.challenge) {
          setTwoFactorCode('');
          setTwoFactorError(errorMessage);
          return;
        }
        if (response.status === 401) {
          setTwoFactorError('Session expired. Please sign in again.');
          return;
        }
        setTwoFactorError(errorMessage);
        return;
      }

      if (!payload.serverEncryptionPublicKey) {
        setTwoFactorError('Server did not provide encryption key material.');
        logAppEvent('two_factor_verify_failed', {
          flow: twoFactorFlowRef.current,
          reason: 'missing_server_key',
        });
        return;
      }

      const sessionId = String(payload.sessionId);
      const sessionToken = String(payload.sessionToken);
      const serverPublicKey = String(payload.serverEncryptionPublicKey);

      console.log('[2FA] Verification successful, storing keys...');
      const isAddFlow = twoFactorFlowRef.current === 'add';

      const shouldActivateSession =
        !isAddFlow ||
        !!targetDeviceId ||
        !activeRemoteDeviceIdRef.current ||
        !signingKeysRef.current ||
        !encryptionKeysRef.current;

      // Store session info only if we're activating this device.
      if (shouldActivateSession) {
        remoteSessionIdRef.current = sessionId;
        remoteSessionTokenRef.current = sessionToken;
      }

      if (targetDeviceId) {
        const nextMap = {
          ...remoteSessionByDeviceRef.current,
          [targetDeviceId]: {
            sessionId,
            sessionToken,
            serverPublicKey,
          },
        };
        persistRemoteSessionMap(nextMap);
        if (shouldActivateSession) {
          pinnedRemoteDeviceIdRef.current = targetDeviceId;
          applyRemoteSessionForDevice(targetDeviceId);
        }
      }

      // Store signing keys (device-based, no sessionId needed)
      if (!shouldReuseKeys || !existingSigningKeys?.algorithm) {
        signingKeysRef.current = {
          privateKeyBase64: signingKeys.privateKeyBase64,
          publicKeyBase64: signingKeys.publicKeyBase64,
          algorithm: signingKeyAlgorithm,
        };
      }

      // Update encryption keys for the active device only.
      const shouldUpdateEncryptionContext =
        shouldActivateSession || !encryptionKeysRef.current || !shouldReuseKeys;
      if (shouldUpdateEncryptionContext) {
        encryptionKeysRef.current = {
          privateKeyBase64: encryptionKeys.privateKeyBase64,
          publicKeyBase64: encryptionKeys.publicKeyBase64,
          serverPublicKeyBase64: serverPublicKey,
        };
        console.log('[2FA] Deriving AES key:', {
          privateKeyLength: encryptionKeys.privateKeyBase64.length,
          serverPublicKeyLength: serverPublicKey.length,
        });
        derivedAesKeyRef.current = deriveAESKey(encryptionKeys.privateKeyBase64, serverPublicKey);
        console.log('[2FA] AES key derived successfully');
      }
      console.log('[2FA] Stored device keys:', {
        hasSessionToken: !!sessionToken,
        hasSigningKeys: !!signingKeysRef.current,
        hasEncryptionKeys: !!encryptionKeysRef.current,
      });

      // Persist to SecureStore
      const persistTasks: Array<Promise<void>> = [];
      if (shouldActivateSession) {
        persistTasks.push(SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, sessionId));
        persistTasks.push(SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, sessionToken));
      }
      if (signingKeysRef.current) {
        persistTasks.push(
          SecureStore.setItemAsync(SIGNING_KEYS_STORAGE_KEY, JSON.stringify(signingKeysRef.current))
        );
      }
      if (shouldUpdateEncryptionContext && encryptionKeysRef.current) {
        persistTasks.push(
          SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(encryptionKeysRef.current)
          )
        );
      }
      if (persistTasks.length > 0) {
        await Promise.all(persistTasks).catch(err =>
          console.warn('[2FA] Failed to persist keys:', err)
        );
      }

      // Store private key in native storage for background notification decryption
      if (SharedKeychainModule && shouldUpdateEncryptionContext) {
        try {
          await SharedKeychainModule.storeEncryptionKey(encryptionKeys.privateKeyBase64);
          console.log('[2FA] Stored encryption key in shared keychain for NotificationService');
        } catch (err) {
          console.warn('[2FA] Failed to store encryption key in shared keychain:', err);
        }
      }

      // Refresh push registration with the device encryption public key
      try {
        const storedToken = await SecureStore.getItemAsync(PUSH_TOKEN_STORAGE_KEY);
        const accessToken = accessTokenRef.current;
        const encryptionPublicKey = encryptionKeysRef.current?.publicKeyBase64 ?? null;
        if (
          storedToken &&
          accessToken &&
          userEmail &&
          encryptionPublicKey &&
          shouldUpdateEncryptionContext
        ) {
          let storedRegistration: PushRegistration | null = null;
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

          if (storedRegistration) {
            const updated = await registerDeviceWithBackend(
              storedRegistration,
              accessToken,
              userEmail,
              encryptionPublicKey
            );
            if (updated) {
              await SecureStore.setItemAsync(
                PUSH_TOKEN_STORAGE_KEY,
                JSON.stringify(storedRegistration)
              );
            }
          }
        }
      } catch (error) {
        console.warn('[2FA] Failed to update push registration with encryption key:', error);
      }

      console.log('[2FA] Setup complete');
      logAppEvent('two_factor_verify_succeeded', {
        flow: twoFactorFlowRef.current,
        has_target_device: Boolean(targetDeviceId),
        reused_keys: shouldReuseKeys,
      });

      // Reset 2FA state
      setTwoFactorCode('');
      setTwoFactorChallenge(null);
      setTwoFactorError(null);

      // Complete setup
      handleAnywhereAccessComplete();
    } catch (error) {
      console.warn('[2FA] Verification failed:', error);
      setTwoFactorError('Unable to verify the code. Check your connection and try again.');
      logAppEvent('two_factor_verify_failed', {
        flow: twoFactorFlowRef.current,
        reason: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      setIsTwoFactorVerifying(false);
    }
  }, [
    twoFactorChallenge,
    twoFactorCode,
    twoFactorDeviceLabel,
    getClientInstanceId,
    buildDefaultDeviceLabel,
    applyChallengeTargetFromPayload,
    applyRemoteSessionForDevice,
    logAppEvent,
    persistRemoteSessionMap,
    handleAnywhereAccessComplete,
    pickPreferredRemoteDeviceId,
    requestTwoFactorChallenge,
    userEmail,
  ]);

  // Request challenge once when dialog opens (but not for "Desktop Unreachable" or "Connection Lost" cases)
  // When desktop is unreachable or connection lost, we don't auto-request a challenge since it will just fail
  // and cause infinite request spam. User must manually press "Retry" / "Reconnect" to try again.
  const isDialogForDesktopUnreachable =
    agentsError === DESKTOP_UNREACHABLE || chatsError === DESKTOP_UNREACHABLE;
  const isDialogForConnectionLost =
    agentsError === CONNECTION_LOST || chatsError === CONNECTION_LOST;

  useEffect(() => {
    // Don't auto-request if:
    // - Dialog is not open
    // - Already requested once (ref guard)
    // - Already have a challenge
    // - Currently loading
    // - Desktop is unreachable (would just fail)
    // - Connection lost (need user to manually reconnect)
    // - Previous request already failed (twoFactorError is set)
    const shouldRequest =
      showAnywhereAccessDialog &&
      !autoTwoFactorRequestedRef.current &&
      !twoFactorChallenge &&
      !isTwoFactorLoading &&
      !isDialogForDesktopUnreachable &&
      !isDialogForConnectionLost &&
      !twoFactorError; // Don't retry if previous request already failed

    console.log('[2FA-Effect] Running:', {
      showAnywhereAccessDialog,
      autoTwoFactorRequested: autoTwoFactorRequestedRef.current,
      hasTwoFactorChallenge: !!twoFactorChallenge,
      isTwoFactorLoading,
      isDialogForDesktopUnreachable,
      isDialogForConnectionLost,
      hasTwoFactorError: !!twoFactorError,
      shouldRequest,
    });

    if (shouldRequest) {
      console.log('[2FA-Effect] Calling requestTwoFactorChallenge');
      autoTwoFactorRequestedRef.current = true;
      void requestTwoFactorChallenge();
    }

    if (!showAnywhereAccessDialog) {
      autoTwoFactorRequestedRef.current = false;
    }
  }, [
    showAnywhereAccessDialog,
    twoFactorChallenge,
    isTwoFactorLoading,
    requestTwoFactorChallenge,
    isDialogForDesktopUnreachable,
    isDialogForConnectionLost,
    twoFactorError,
  ]);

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

  const tryReuseServerSessionForDevice = useCallback(
    async (deviceId: string): Promise<boolean> => {
      const trimmedDeviceId = deviceId.trim();
      if (!trimmedDeviceId) {
        return false;
      }
      const token = accessTokenRef.current;
      if (!token) {
        return false;
      }

      try {
        const clientInstanceId =
          clientInstanceIdRef.current && clientInstanceIdRef.current.trim().length > 0
            ? clientInstanceIdRef.current.trim()
            : generateNonce();
        if (!clientInstanceIdRef.current) {
          clientInstanceIdRef.current = clientInstanceId;
          void SecureStore.setItemAsync(CLIENT_INSTANCE_STORAGE_KEY, clientInstanceId).catch(
            () => {}
          );
        }
        const headers: Record<string, string> = {
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
          'X-Aglit-Client-Instance': clientInstanceId,
          Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`,
          ...getSigningHeaders({}),
        };
        const targetDeviceToken = remoteSessionByDeviceRef.current[trimmedDeviceId]?.sessionToken;
        if (targetDeviceToken) {
          headers['X-Aglit-Remote-Session'] = targetDeviceToken;
        }

        const authUrl = `${REMOTE_ACCESS_API_URL}/chats/auth?deviceId=${encodeURIComponent(trimmedDeviceId)}`;
        const response = await fetch(authUrl, {
          method: 'GET',
          headers,
        });
        if (!response.ok) {
          return false;
        }

        const payload = await response.json().catch(() => null);
        applyChallengeTargetFromPayload(payload, 'tryReuseServerSessionForDevice');
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
        const sessionToken =
          typeof payload?.sessionToken === 'string' ? payload.sessionToken.trim() : '';
        if (!payload?.authenticated || !sessionId || !sessionToken) {
          return false;
        }

        const existing = remoteSessionByDeviceRef.current[trimmedDeviceId];
        const serverPublicKey =
          typeof payload?.serverEncryptionPublicKey === 'string' &&
          payload.serverEncryptionPublicKey.trim().length > 0
            ? payload.serverEncryptionPublicKey.trim()
            : (existing?.serverPublicKey ?? encryptionKeysRef.current?.serverPublicKeyBase64);
        const nextMap: Record<string, RemoteSessionRecord> = {
          ...remoteSessionByDeviceRef.current,
          [trimmedDeviceId]: {
            sessionId,
            sessionToken,
            serverPublicKey,
          },
        };
        persistRemoteSessionMap(nextMap);
        pinnedRemoteDeviceIdRef.current = trimmedDeviceId;
        applyRemoteSessionForDevice(trimmedDeviceId);
        return true;
      } catch (error) {
        console.warn('[remote-access] Failed to reuse server session for device', {
          deviceId: trimmedDeviceId,
          error,
        });
        return false;
      }
    },
    [
      applyChallengeTargetFromPayload,
      applyRemoteSessionForDevice,
      getSigningHeaders,
      persistRemoteSessionMap,
    ]
  );

  const buildCardSize = useMemo(() => {
    const gap = 12;
    const columns = 2;
    // Use width-based detection for more reliable tablet sizing
    let maxCardSize = 160; // Phone default
    if (windowWidth >= 768) {
      maxCardSize = 300; // Large tablet
    } else if (windowWidth >= 600) {
      maxCardSize = 260; // Small tablet
    }
    const availableWidth = Math.max(windowWidth - 48, 280);
    const computed = (availableWidth - gap * (columns - 1)) / columns;
    return Math.max(120, Math.min(computed, maxCardSize));
  }, [windowWidth]);

  const taskCardWidth = useMemo(() => {
    // Keep horizontal scroll but give task cards materially more room for title text.
    return Math.max(272, Math.min(Math.round(buildCardSize * 2.02), 420));
  }, [buildCardSize]);

  const widgetCardWidth = useMemo(
    () => Math.max(200, Math.min(Math.round(buildCardSize * 1.2), 300)),
    [buildCardSize]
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
    const visibleChats = chats.slice(0, Math.max(chatFetchLimit, CHAT_FETCH_LIMIT));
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

  const ensureRemoteSessionForDevice = useCallback(
    (deviceId: string | null) => {
      if (!deviceId) {
        return true;
      }

      const existing = remoteSessionByDeviceRef.current[deviceId];
      if (existing?.sessionId && existing?.sessionToken) {
        if (deviceId !== activeRemoteDeviceIdRef.current) {
          applyRemoteSessionForDevice(deviceId);
        }
        return true;
      }

      const sessionId = remoteSessionIdRef.current;
      const sessionToken = remoteSessionTokenRef.current;
      const canReuseActiveSession =
        activeRemoteDeviceIdRef.current === deviceId && !!sessionToken && !!signingKeysRef.current;

      if (canReuseActiveSession) {
        if (sessionId) {
          const serverPublicKey = encryptionKeysRef.current?.serverPublicKeyBase64;
          const nextMap = {
            ...remoteSessionByDeviceRef.current,
            [deviceId]: {
              sessionId: sessionId as string,
              sessionToken: sessionToken as string,
              serverPublicKey,
            },
          };
          persistRemoteSessionMap(nextMap);
          if (deviceId !== activeRemoteDeviceIdRef.current) {
            applyRemoteSessionForDevice(deviceId);
          }
        }
        return true;
      }

      return false;
    },
    [applyRemoteSessionForDevice, persistRemoteSessionMap]
  );

  const openAgentChat = useCallback(
    (agent: AgentSummary, mode: ChatModeParam = 'chat') => {
      console.log('[openAgentChat] opening agent:', agent.id, agent.name);
      const resolvedAgent = resolveAgentTarget(agent.id, activeRemoteDeviceIdRef.current);
      const analyticsMode = mode === 'speak' || mode === 'voice' ? 'voice' : 'text';
      if (!ensureRemoteSessionForDevice(resolvedAgent.deviceId)) {
        console.log(
          '[openAgentChat] Missing session for device, requesting 2FA:',
          resolvedAgent.deviceId
        );
        logAppEvent('chat_create_blocked', {
          source: 'agent_card',
          chat_mode: analyticsMode,
          reason: 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }
      logAppEvent('chat_created', {
        source: 'agent_card',
        chat_mode: analyticsMode,
        agent_id: agent.id,
      });
      logAppEvent(analyticsMode === 'voice' ? 'voice_chat_created' : 'text_chat_created', {
        source: 'agent_card',
        agent_id: agent.id,
      });
      const examplePhraseFilter = resolvedAgent.baseAgentId === ROOT_AGENT_ID ? 'hero' : undefined;
      queueActiveChat({
        agentId: resolvedAgent.agentId,
        title: agent.name,
        examplePhraseFilter,
        mode,
      });
    },
    [ensureRemoteSessionForDevice, logAppEvent, openTwoFactorDialogForDevice, queueActiveChat]
  );

  const openChatLandingAgent = useCallback(
    (mode: ChatUIMode = 'text') => {
      console.log('[openChatLandingAgent] opening agent:', selectedChatLandingAgentId);
      const resolvedAgent = resolveAgentTarget(
        selectedChatLandingAgentId,
        activeRemoteDeviceIdRef.current
      );
      const analyticsMode = mode === 'voice' ? 'voice' : 'text';
      if (!ensureRemoteSessionForDevice(resolvedAgent.deviceId)) {
        console.log(
          '[openChatLandingAgent] Missing session for device, requesting 2FA:',
          resolvedAgent.deviceId
        );
        logAppEvent('chat_create_blocked', {
          source: 'chat_home',
          chat_mode: analyticsMode,
          reason: 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }
      logAppEvent('chat_created', {
        source: 'chat_home',
        chat_mode: analyticsMode,
        agent_id: selectedChatLandingAgentId,
      });
      logAppEvent(analyticsMode === 'voice' ? 'voice_chat_created' : 'text_chat_created', {
        source: 'chat_home',
        agent_id: selectedChatLandingAgentId,
      });
      queueActiveChat({
        agentId: resolvedAgent.agentId,
        title: selectedChatLandingAgentName,
        examplePhraseFilter: resolvedAgent.baseAgentId === ROOT_AGENT_ID ? 'hero' : undefined,
        mode,
      });
    },
    [
      ensureRemoteSessionForDevice,
      logAppEvent,
      openTwoFactorDialogForDevice,
      queueActiveChat,
      selectedChatLandingAgentId,
      selectedChatLandingAgentName,
    ]
  );

  const handleSubmitChatLanding = useCallback(
    async (messageOverride?: string) => {
      if (chatLandingSubmitting) {
        return;
      }

      const trimmedMessage =
        typeof messageOverride === 'string' ? messageOverride.trim() : chatLandingDraft.trim();
      if (!trimmedMessage) {
        openChatLandingAgent('text');
        return;
      }

      const resolvedAgent = resolveAgentTarget(
        selectedChatLandingAgentId,
        activeRemoteDeviceIdRef.current
      );
      if (!ensureRemoteSessionForDevice(resolvedAgent.deviceId)) {
        logAppEvent('chat_create_blocked', {
          source: 'chat_home',
          chat_mode: 'text',
          reason: 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }

      setChatLandingSubmitting(true);
      try {
        logAppEvent('chat_created', {
          source: 'chat_home',
          chat_mode: 'text',
          agent_id: selectedChatLandingAgentId,
        });
        logAppEvent('text_chat_created', {
          source: 'chat_home',
          agent_id: selectedChatLandingAgentId,
        });

        const result = await executeChatTool(
          {
            action: 'send_message',
            agent_id: selectedChatLandingAgentId,
            message: trimmedMessage,
            await_response: false,
          },
          'UI: Start chat from mobile chat home'
        );
        const resultMeta =
          result._meta && typeof result._meta === 'object'
            ? (result._meta as Record<string, unknown>)
            : null;
        const sessionId = firstNonEmptyString(
          result.sessionId,
          result.session_id,
          resultMeta?.sessionId
        );

        if (!sessionId) {
          throw new Error('Chat started, but no session ID was returned.');
        }

        const initialSessionSnapshot = buildOptimisticSessionSnapshot({
          agentId: selectedChatLandingAgentId,
          agentName: selectedChatLandingAgentName,
          message: trimmedMessage,
          sessionId,
          title: trimmedMessage,
        });
        setChatLandingDraft('');
        queueActiveChat({
          agentId: resolvedAgent.agentId,
          sessionId,
          title: trimmedMessage,
          mode: 'chat',
          initialSessionSnapshot,
        });
      } catch (error) {
        console.warn('Failed to start chat from mobile chat home', error);
        Alert.alert(
          'Unable to start chat',
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setChatLandingSubmitting(false);
      }
    },
    [
      chatLandingDraft,
      chatLandingSubmitting,
      ensureRemoteSessionForDevice,
      executeChatTool,
      logAppEvent,
      openChatLandingAgent,
      openTwoFactorDialogForDevice,
      queueActiveChat,
      selectedChatLandingAgentId,
      t,
    ]
  );
  const chatLandingTaskItems = useMemo<MobileChatLandingTaskItem[]>(
    () =>
      chatLandingFeedTaskItems.map(task => ({
        id: `task-${task.id}`,
        title:
          typeof task.title === 'string' && task.title.trim().length > 0
            ? task.title.trim()
            : t('mobileApp.tasks.untitledTask'),
        description: task.description,
        icon: ClipboardCheck as LucideIcon,
        imageUrl: resolveChatLandingSuggestionImageUrl(task.imageUrl),
        thumbUrl: resolveChatLandingSuggestionImageUrl(task.imageUrl),
        isPersonalized: task.isPersonalized === true,
        onPress: () => {
          const matchedTask = homeTasks.find(candidate => candidate.id === task.id);
          if (matchedTask) {
            void runTaskFromHome(matchedTask);
          }
        },
      })),
    [chatLandingFeedTaskItems, homeTasks, runTaskFromHome, t]
  );
  const resolvedChatLandingPersonalization = useMemo<HomePersonalization | null>(() => {
    if (!chatLandingPersonalization) {
      return null;
    }

    return {
      ...chatLandingPersonalization,
      backgrounds: (chatLandingPersonalization.backgrounds ?? [])
        .map(background => ({
          ...background,
          assetUrl: resolveChatLandingSuggestionImageUrl(background.assetUrl) ?? '',
          thumbnailAssetUrl: resolveChatLandingSuggestionImageUrl(background.thumbnailAssetUrl),
          originalPhotoAssetUrl: resolveChatLandingSuggestionImageUrl(
            background.originalPhotoAssetUrl
          ),
        }))
        .filter(background => background.assetUrl.trim().length > 0),
      music: (chatLandingPersonalization.music ?? []).map(track => ({
        ...track,
        assetUrl: resolveChatLandingSuggestionImageUrl(track.assetUrl),
        filePath: resolveChatLandingSuggestionImageUrl(track.filePath) ?? track.filePath,
        albumArtAssetUrl: resolveChatLandingSuggestionImageUrl(track.albumArtAssetUrl),
        albumArtUrl: resolveChatLandingSuggestionImageUrl(track.albumArtUrl),
        originalAudioAssetUrl: resolveChatLandingSuggestionImageUrl(track.originalAudioAssetUrl),
        originalAudioFilePath:
          resolveChatLandingSuggestionImageUrl(track.originalAudioFilePath) ??
          track.originalAudioFilePath,
      })),
    };
  }, [chatLandingPersonalization]);
  const chatLandingBackgroundSuggestions = useMemo(
    () =>
      (Array.isArray(resolvedChatLandingPersonalization?.backgrounds)
        ? resolvedChatLandingPersonalization.backgrounds
        : []
      ).filter(background => background.assetUrl.trim().length > 0),
    [resolvedChatLandingPersonalization?.backgrounds]
  );
  const {
    suggestionItems: chatLandingSuggestionItems,
    appendSuggestionBatch: appendChatLandingSuggestionBatch,
    refreshSuggestions: refreshChatLandingSuggestions,
  } = useChatLandingSuggestions({
    personalization: resolvedChatLandingPersonalization,
    photos: chatLandingBackgroundSuggestions,
    taskItems: chatLandingTaskItems,
    useWorkspaceTaskRailOnly: chatLandingUseWorkspaceTaskRailOnly,
    onSelectMessage: message => {
      void handleSubmitChatLanding(message);
    },
  });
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
    const hasSelectedOption = chatLandingAglitOptions.some(
      option => option.id === selectedChatLandingAglitId
    );
    if (!hasSelectedOption) {
      hasUserSelectedChatLandingAglitRef.current = false;
      setSelectedChatLandingAglitId(DEFAULT_CHAT_LANDING_AGLIT_ID);
      const preferredOption = chatLandingAglitOptions.find(
        option => option.id === DEFAULT_CHAT_LANDING_AGLIT_ID
      );
      if (preferredOption) {
        setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(preferredOption));
      }
    }
  }, [selectedChatLandingAglitId, chatLandingAglitOptions]);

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
  }, [selectedMainSection]);

  const renderChatLandingAglitPicker = () => {
    if (!showChatLandingAglitPicker) {
      return null;
    }

    return (
      <Modal
        transparent
        animationType="fade"
        visible
        onRequestClose={() => setShowChatLandingAglitPicker(false)}
      >
        <TouchableWithoutFeedback onPress={() => setShowChatLandingAglitPicker(false)}>
          <View style={styles.chatLandingPickerOverlay}>
            <TouchableWithoutFeedback>
              <View style={styles.chatLandingPickerSheet}>
                <View style={styles.chatLandingPickerHeader}>
                  <View style={styles.chatLandingPickerHeaderText}>
                    <Text style={styles.chatLandingPickerTitle}>Aglit Workspaces</Text>
                    <Text style={styles.chatLandingPickerSubtitle}>
                      Choose an Aglit workspace. Chat still opens with its primary assistant.
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.chatLandingPickerRefreshButton,
                      chatLandingAglitRefreshing && styles.chatLandingPickerRefreshButtonDisabled,
                    ]}
                    onPress={() => {
                      void refreshChatLandingAglits();
                    }}
                    disabled={chatLandingAglitRefreshing}
                    activeOpacity={0.82}
                    accessibilityRole="button"
                    accessibilityLabel="Refresh Aglit workspaces"
                  >
                    {chatLandingAglitRefreshing ? (
                      <ActivityIndicator size="small" color="#7dd3fc" />
                    ) : (
                      <RefreshCw size={15} color="#7dd3fc" strokeWidth={2.1} />
                    )}
                  </TouchableOpacity>
                </View>
                <ScrollView
                  style={styles.chatLandingPickerList}
                  contentContainerStyle={styles.chatLandingPickerListContent}
                  showsVerticalScrollIndicator={false}
                >
                  {chatLandingAglitSections.map(section => (
                    <View key={section.key} style={styles.chatLandingPickerSection}>
                      <Text style={styles.chatLandingPickerSectionLabel}>{section.label}</Text>
                      <View style={styles.chatLandingPickerSectionOptions}>
                        {section.options.map(option => {
                          const isSelected = option.id === selectedChatLandingAglit.id;
                          return (
                            <TouchableOpacity
                              key={option.id}
                              style={[
                                styles.chatLandingPickerOption,
                                isSelected && styles.chatLandingPickerOptionActive,
                              ]}
                              onPress={() => {
                                hasUserSelectedChatLandingAglitRef.current = true;
                                setSelectedChatLandingAglitId(option.id);
                                setSelectedHomeScopeValue(
                                  buildHomeScopeValueForChatLandingAglit(option)
                                );
                                setShowChatLandingAglitPicker(false);
                              }}
                              activeOpacity={0.88}
                            >
                              <View style={styles.chatLandingPickerOptionText}>
                                <Text style={styles.chatLandingPickerOptionTitle} numberOfLines={1}>
                                  {getChatLandingBadgeTitle(option)}
                                </Text>
                                <Text
                                  style={styles.chatLandingPickerOptionSubtitle}
                                  numberOfLines={1}
                                >
                                  {getChatLandingBadgeSubtitle(option)}
                                </Text>
                              </View>
                              {isSelected ? (
                                <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                              ) : null}
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  ))}
                </ScrollView>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    );
  };

  const openConversationChat = useCallback(
    (
      conversation: ConversationSummary,
      source: 'chat_list' | 'search' | 'approval' = 'chat_list'
    ) => {
      console.log('Opening conversation:', {
        agentId: conversation.agentId,
        sessionId: conversation.id,
        title: conversation.title || conversation.agentName,
      });
      const resolvedAgent = resolveAgentTarget(
        conversation.agentId,
        activeRemoteDeviceIdRef.current
      );
      if (!ensureRemoteSessionForDevice(resolvedAgent.deviceId)) {
        console.log(
          '[openConversationChat] Missing session for device, requesting 2FA:',
          resolvedAgent.deviceId
        );
        logAppEvent('chat_view_blocked', {
          source,
          reason: 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }
      logAppEvent('chat_viewed', {
        source,
        has_pending_approval: Boolean(conversation.hasPendingApproval),
        message_count: conversation.messageCount ?? 0,
      });
      queueActiveChat({
        agentId: resolvedAgent.agentId,
        sessionId: conversation.id,
        title: conversation.title || conversation.agentName,
        mode: 'chat',
      });
    },
    [ensureRemoteSessionForDevice, logAppEvent, openTwoFactorDialogForDevice, queueActiveChat]
  );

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
      <SlideOver visible={showNavDrawer} onClose={closeNavDrawer} side="left" width={drawerWidth}>
        <View style={[styles.drawerContainer, { width: drawerWidth, maxWidth: drawerWidth }]}>
          <View style={styles.drawerHeader}>
            <Text style={styles.drawerTitle}>Menu</Text>
            <View style={styles.drawerHeaderActions}>
              {/* TODO: Stop All and Approval buttons hidden until 2FA signing is implemented for mobile
              <TouchableOpacity
                onPress={() => setShowStopAllConfirm(true)}
                disabled={!hasActiveSessions}
                style={[
                  styles.drawerActionButton,
                  !hasActiveSessions && styles.drawerActionButtonDisabled,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Stop all sessions"
              >
                <StopCircle
                  size={18}
                  color={hasActiveSessions ? '#f87171' : '#475569'}
                  strokeWidth={2.2}
                />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  setApprovalPage(0);
                  setShowApprovalDialog(true);
                }}
                disabled={!hasPendingApprovals}
                style={[
                  styles.drawerActionButton,
                  !hasPendingApprovals && styles.drawerActionButtonDisabled,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Review pending approvals"
              >
                <ClipboardCheck
                  size={18}
                  color={hasPendingApprovals ? '#22d3ee' : '#475569'}
                  strokeWidth={2.2}
                />
                {hasPendingApprovals ? (
                  <View style={styles.approvalBadge}>
                    <Text style={styles.approvalBadgeText}>{pendingApprovals.length}</Text>
                  </View>
                ) : null}
              </TouchableOpacity>
              */}
              <TouchableOpacity style={styles.menuCloseButton} onPress={closeNavDrawer}>
                <X size={22} color="#94a3b8" strokeWidth={2.2} />
              </TouchableOpacity>
            </View>
          </View>
          {/* Use FlatList for chat list to enable infinite scroll, ScrollView for other states */}
          {!showSearchResults && !chatsLoading && !chatsError && chats.length > 0 ? (
            <FlatList
              data={chats}
              extraData={chatPreviewImageBySessionId}
              keyExtractor={item => `${item.agentId}:${item.id}`}
              contentContainerStyle={styles.drawerContent}
              showsVerticalScrollIndicator={false}
              onEndReached={handleChatListEndReached}
              onEndReachedThreshold={0.3}
              ListHeaderComponent={
                <View style={styles.drawerSection}>
                  <View style={styles.drawerPrimaryNav}>
                    <TouchableOpacity
                      style={[
                        styles.drawerPrimaryNavButton,
                        selectedMainSection === 'chat' && styles.drawerPrimaryNavButtonActive,
                      ]}
                      onPress={() => handleSelectMainSection('chat')}
                      activeOpacity={0.85}
                    >
                      <Plus
                        size={16}
                        color={selectedMainSection === 'chat' ? '#e0f2fe' : '#94a3b8'}
                        strokeWidth={2.2}
                      />
                      <Text
                        style={[
                          styles.drawerPrimaryNavLabel,
                          selectedMainSection === 'chat' && styles.drawerPrimaryNavLabelActive,
                        ]}
                      >
                        Chat
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.drawerPrimaryNavButton,
                        selectedMainSection === 'dashboard' && styles.drawerPrimaryNavButtonActive,
                      ]}
                      onPress={() => handleSelectMainSection('dashboard')}
                      activeOpacity={0.85}
                    >
                      <Home
                        size={16}
                        color={selectedMainSection === 'dashboard' ? '#e0f2fe' : '#94a3b8'}
                        strokeWidth={2.2}
                      />
                      <Text
                        style={[
                          styles.drawerPrimaryNavLabel,
                          selectedMainSection === 'dashboard' && styles.drawerPrimaryNavLabelActive,
                        ]}
                      >
                        Dashboard
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.drawerSectionHeading}>Recent Chats</Text>
                  <View style={styles.searchContainer}>
                    <View style={styles.searchInputWrapper}>
                      <Search size={16} color="#64748b" style={styles.searchIcon} />
                      <TextInput
                        style={styles.searchInput}
                        placeholder={t('webApp.searchConversations')}
                        placeholderTextColor="#64748b"
                        value={searchQuery}
                        onChangeText={handleSearchChange}
                        returnKeyType="search"
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      {searchQuery ? (
                        <TouchableOpacity onPress={clearSearch} style={styles.searchClearButton}>
                          <X size={16} color="#64748b" />
                        </TouchableOpacity>
                      ) : null}
                      {isSearching ? (
                        <ActivityIndicator
                          size="small"
                          color="#64748b"
                          style={styles.searchSpinner}
                        />
                      ) : null}
                    </View>
                  </View>
                </View>
              }
              ListFooterComponent={
                isLoadingMoreChats ? (
                  <View style={styles.infiniteScrollLoader}>
                    <ActivityIndicator size="small" color="#38bdf8" />
                  </View>
                ) : null
              }
              renderItem={({ item: conversation }) => {
                const sseSession = activeSessions.get(conversation.id);
                const isPaused = conversation.status === 'paused' || sseSession?.hasPendingApproval;
                const isActive =
                  conversation.status === 'active' || sseSession?.status === 'active';
                const previewFramePath = resolveConversationPreviewFramePath(conversation);
                const hasPreviewFrame = Boolean(previewFramePath);
                const previewImageDataUrl = chatPreviewImageBySessionId[conversation.id];
                const previewParts = resolveConversationPreviewParts(conversation);
                const hasPreviewText = Boolean(
                  previewParts.latestMessage || previewParts.fallbackText
                );
                const assistantPreviewText =
                  previewParts.latestMessage || previewParts.fallbackText;
                const agentMetaLabel =
                  stripPastedTags(
                    firstNonEmptyString(
                      conversation.agentName,
                      conversation.agentId,
                      t('mobileApp.preview.assistant')
                    ) ?? t('mobileApp.preview.assistant')
                  ) || t('mobileApp.preview.assistant');
                const toolExecutionCountLabel = formatToolExecutionCount(
                  resolveConversationToolExecutionCount(conversation)
                );
                return (
                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => openConversationChat(conversation)}
                  >
                    <View style={styles.menuItemContent}>
                      <View style={styles.menuItemTitleRow}>
                        <View style={styles.menuItemTitleIcon}>
                          {isPaused ? (
                            <AlertTriangle size={14} color="#fbbf24" strokeWidth={2.2} />
                          ) : isActive ? (
                            <View style={styles.activeIndicator}>
                              <View style={[styles.activeDot, styles.activeDot1]} />
                              <View style={[styles.activeDot, styles.activeDot2]} />
                              <View style={[styles.activeDot, styles.activeDot3]} />
                            </View>
                          ) : (
                            <MessageSquare size={14} color="#38bdf8" strokeWidth={2.2} />
                          )}
                        </View>
                        <Text style={styles.menuItemTitle} numberOfLines={1}>
                          {conversation.title ||
                            conversation.agentName ||
                            t('webApp.sidebar.untitled')}
                        </Text>
                      </View>
                      <View style={styles.menuItemMetaRow}>
                        <Text style={styles.menuItemMeta}>
                          {formatRelativeTime(conversation.lastActivity)} •{' '}
                          {toolExecutionCountLabel} • {agentMetaLabel}
                        </Text>
                        {isPaused && (
                          <Text style={styles.pendingLabel}>
                            {t('webApp.sidebar.pendingApproval')}
                          </Text>
                        )}
                        {isActive && !isPaused && (
                          <Text style={styles.runningLabel}>{t('webApp.sidebar.running')}</Text>
                        )}
                      </View>
                      {hasPreviewText ? (
                        <View style={styles.menuItemPreviewTextGroup}>
                          {assistantPreviewText ? (
                            <View style={styles.menuItemPreviewLine}>
                              <Bot
                                size={11}
                                color="#7dd3fc"
                                strokeWidth={2.1}
                                style={styles.menuItemPreviewLineIcon}
                              />
                              <Text
                                style={[
                                  styles.menuItemPreviewAssistantText,
                                  previewParts.latestIsReasoning
                                    ? styles.menuItemSubtitleItalic
                                    : undefined,
                                ]}
                                numberOfLines={1}
                              >
                                {stripPastedTags(assistantPreviewText)}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                    {hasPreviewFrame ? (
                      <View style={styles.menuItemPreview}>
                        {previewImageDataUrl ? (
                          <Image
                            source={{ uri: previewImageDataUrl }}
                            style={styles.menuItemPreviewImage}
                            resizeMode="cover"
                            onLoadStart={() => {
                              previewDebug('image load start', {
                                sessionId: conversation.id,
                                dataUrlLength: previewImageDataUrl.length,
                              });
                            }}
                            onLoad={() => {
                              previewDebug('image load success', {
                                sessionId: conversation.id,
                              });
                            }}
                            onError={event => {
                              console.warn('[preview] image load error', {
                                sessionId: conversation.id,
                                error: event.nativeEvent.error,
                                dataUrlLength: previewImageDataUrl.length,
                              });
                            }}
                          />
                        ) : (
                          <View style={styles.menuItemPreviewFallback}>
                            <MessageSquare size={14} color="#64748b" strokeWidth={2} />
                          </View>
                        )}
                      </View>
                    ) : null}
                  </TouchableOpacity>
                );
              }}
            />
          ) : (
            <ScrollView
              contentContainerStyle={styles.drawerContent}
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.drawerSection}>
                <View style={styles.drawerPrimaryNav}>
                  <TouchableOpacity
                    style={[
                      styles.drawerPrimaryNavButton,
                      selectedMainSection === 'chat' && styles.drawerPrimaryNavButtonActive,
                    ]}
                    onPress={() => handleSelectMainSection('chat')}
                    activeOpacity={0.85}
                  >
                    <Plus
                      size={16}
                      color={selectedMainSection === 'chat' ? '#e0f2fe' : '#94a3b8'}
                      strokeWidth={2.2}
                    />
                    <Text
                      style={[
                        styles.drawerPrimaryNavLabel,
                        selectedMainSection === 'chat' && styles.drawerPrimaryNavLabelActive,
                      ]}
                    >
                      Chat
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.drawerPrimaryNavButton,
                      selectedMainSection === 'dashboard' && styles.drawerPrimaryNavButtonActive,
                    ]}
                    onPress={() => handleSelectMainSection('dashboard')}
                    activeOpacity={0.85}
                  >
                    <Home
                      size={16}
                      color={selectedMainSection === 'dashboard' ? '#e0f2fe' : '#94a3b8'}
                      strokeWidth={2.2}
                    />
                    <Text
                      style={[
                        styles.drawerPrimaryNavLabel,
                        selectedMainSection === 'dashboard' && styles.drawerPrimaryNavLabelActive,
                      ]}
                    >
                      Dashboard
                    </Text>
                  </TouchableOpacity>
                </View>
                <Text style={styles.drawerSectionHeading}>Recent Chats</Text>
                <View style={styles.searchContainer}>
                  <View style={styles.searchInputWrapper}>
                    <Search size={16} color="#64748b" style={styles.searchIcon} />
                    <TextInput
                      style={styles.searchInput}
                      placeholder={t('webApp.searchConversations')}
                      placeholderTextColor="#64748b"
                      value={searchQuery}
                      onChangeText={handleSearchChange}
                      returnKeyType="search"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {searchQuery ? (
                      <TouchableOpacity onPress={clearSearch} style={styles.searchClearButton}>
                        <X size={16} color="#64748b" />
                      </TouchableOpacity>
                    ) : null}
                    {isSearching ? (
                      <ActivityIndicator
                        size="small"
                        color="#64748b"
                        style={styles.searchSpinner}
                      />
                    ) : null}
                  </View>
                </View>

                {showSearchResults ? (
                  searchResults.length > 0 ? (
                    <View style={styles.menuItems}>
                      <Text style={styles.searchResultsLabel}>
                        {t('webApp.sidebar.searchResultsCount', {
                          count: searchResults.length,
                          query: searchQuery,
                        })}
                      </Text>
                      {searchResults.map(result => {
                        const lastActivityValue =
                          typeof result.lastActivity === 'string'
                            ? result.lastActivity
                            : new Date(result.lastActivity as any).toISOString();

                        return (
                          <TouchableOpacity
                            key={`search-${result.sessionId}`}
                            style={styles.menuItem}
                            onPress={() => {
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
                          >
                            <View style={styles.menuItemIcon}>
                              <Search size={18} color="#38bdf8" strokeWidth={2.2} />
                            </View>
                            <View style={styles.menuItemContent}>
                              <Text style={styles.menuItemTitle}>{result.title}</Text>
                              <Text style={styles.menuItemSubtitle} numberOfLines={2}>
                                {stripPastedTags(result.snippet.replace(/<\/?mark>/g, ''))}
                              </Text>
                              <View style={styles.menuItemMetaRow}>
                                <Text style={styles.menuItemMeta}>
                                  {result.agentId} • {formatRelativeTime(lastActivityValue)}
                                </Text>
                              </View>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ) : !isSearching ? (
                    <View style={styles.menuEmpty}>
                      <Search size={24} color="#64748b" />
                      <Text style={styles.menuEmptyTitle}>{t('common.empty.noResults')}</Text>
                      <Text style={styles.menuEmptyBody}>
                        No conversations match "{searchQuery}"
                      </Text>
                    </View>
                  ) : null
                ) : chatsLoading ? (
                  <View style={styles.menuLoader}>
                    <ActivityIndicator size="small" color="#38bdf8" />
                    <Text style={styles.menuLoaderLabel}>{t('mobile.loadingChats')}</Text>
                  </View>
                ) : chatsError ? (
                  <TouchableOpacity
                    style={styles.menuError}
                    onPress={() => {
                      if (
                        chatsError === DEVICE_SETUP_REQUIRED ||
                        chatsError === DESKTOP_UNREACHABLE ||
                        chatsError === CONNECTION_LOST
                      ) {
                        openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
                      }
                    }}
                    activeOpacity={0.7}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <WifiOff size={16} color="#94a3b8" strokeWidth={2.2} />
                      <Text style={[styles.menuErrorText, { color: '#94a3b8' }]}>
                        {chatsError === CONNECTION_LOST
                          ? 'Connection lost — tap to reconnect'
                          : chatsError === DEVICE_SETUP_REQUIRED ||
                              chatsError === DESKTOP_UNREACHABLE
                            ? 'Desktop app unavailable — tap to set up Anywhere Access'
                            : chatsError}
                      </Text>
                    </View>
                  </TouchableOpacity>
                ) : (
                  <View style={styles.menuEmpty}>
                    <Text style={styles.menuEmptyTitle}>{t('mobile.noConversationsYet')}</Text>
                    <Text style={styles.menuEmptyBody}>{t('mobile.startConversation')}</Text>
                  </View>
                )}
              </View>
            </ScrollView>
          )}
        </View>
      </SlideOver>
    );
  };

  const renderStopAllConfirmDialog = () => {
    return (
      <Modal
        visible={showStopAllConfirm}
        transparent
        animationType="fade"
        onRequestClose={() => !isStoppingAll && setShowStopAllConfirm(false)}
      >
        <TouchableWithoutFeedback onPress={() => !isStoppingAll && setShowStopAllConfirm(false)}>
          <View style={styles.modalOverlay}>
            <TouchableWithoutFeedback>
              <View style={styles.confirmDialog}>
                <Text style={styles.confirmDialogTitle}>{t('mobile.stopAllTitle')}</Text>
                <Text style={styles.confirmDialogMessage}>{t('mobile.stopAllMessage')}</Text>
                <View style={styles.confirmDialogActions}>
                  <TouchableOpacity
                    style={styles.confirmDialogCancelButton}
                    onPress={() => setShowStopAllConfirm(false)}
                    disabled={isStoppingAll}
                  >
                    <Text style={styles.confirmDialogCancelText}>{t('common.action.cancel')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.confirmDialogConfirmButton,
                      isStoppingAll && styles.confirmDialogButtonDisabled,
                    ]}
                    onPress={() => void handleStopAllSessions()}
                    disabled={isStoppingAll}
                  >
                    {isStoppingAll ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={styles.confirmDialogConfirmText}>{t('mobile.stopAll')}</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    );
  };

  const handleDevicePickerPress = useCallback(
    (device: RemoteDevicePickerEntry, isLinked: boolean) => {
      setShowDevicePicker(false);
      logAppEvent('remote_device_selected', {
        picker_mode: devicePickerMode,
        was_linked: isLinked,
      });
      if (devicePickerMode === 'add' || !isLinked) {
        suppressAutoTwoFactorDialogRef.current = true;
        void (async () => {
          try {
            const reused = await tryReuseServerSessionForDevice(device.deviceId);
            if (reused) {
              setAgentsError(null);
              setChatsError(null);
              return;
            }
            suppressAutoTwoFactorDialogRef.current = false;
            InteractionManager.runAfterInteractions(() => {
              openTwoFactorDialogForDevice(device.deviceId, { mode: 'add' });
            });
          } finally {
            if (suppressAutoTwoFactorDialogRef.current) {
              suppressAutoTwoFactorDialogRef.current = false;
            }
          }
        })();
        return;
      }
      suppressAutoTwoFactorDialogRef.current = true;
      void (async () => {
        try {
          pinnedRemoteDeviceIdRef.current = device.deviceId;
          const reused = await tryReuseServerSessionForDevice(device.deviceId);
          if (reused) {
            setAgentsError(null);
            setChatsError(null);
            return;
          }
          applyRemoteSessionForDevice(device.deviceId);
          setAgentsError(null);
          setChatsError(null);
        } finally {
          if (suppressAutoTwoFactorDialogRef.current) {
            suppressAutoTwoFactorDialogRef.current = false;
          }
        }
      })();
    },
    [
      devicePickerMode,
      logAppEvent,
      openTwoFactorDialogForDevice,
      applyRemoteSessionForDevice,
      tryReuseServerSessionForDevice,
    ]
  );

  const handleDevicePickerDelete = useCallback(
    (deviceId: string) => {
      logAppEvent('remote_device_delete_tapped', { has_device_id: Boolean(deviceId) });
      void deleteRemoteDevice(deviceId);
    },
    [deleteRemoteDevice, logAppEvent]
  );

  const renderApprovalDialog = () => {
    const APPROVAL_PAGE_SIZE = 5;
    const totalPages = Math.max(1, Math.ceil(pendingApprovals.length / APPROVAL_PAGE_SIZE));
    const currentPage = Math.min(approvalPage, totalPages - 1);
    const pageStart = currentPage * APPROVAL_PAGE_SIZE;
    const pageApprovals = pendingApprovals.slice(pageStart, pageStart + APPROVAL_PAGE_SIZE);

    const handleApprove = async (sessionId: string, agentId: string) => {
      try {
        // For now, opening the chat is the best way to handle approvals on mobile
        // since the approval happens in-context with the full tool details
        const chat = chats.find(c => c.id === sessionId);
        if (chat) {
          openConversationChat(chat, 'approval');
          setShowApprovalDialog(false);
        }
      } catch (error) {
        console.warn('Failed to open approval:', error);
      }
    };

    return (
      <Modal
        visible={showApprovalDialog}
        transparent
        animationType="fade"
        onRequestClose={() => setShowApprovalDialog(false)}
      >
        <TouchableWithoutFeedback onPress={() => setShowApprovalDialog(false)}>
          <View style={styles.modalOverlay}>
            <TouchableWithoutFeedback>
              <View style={styles.approvalDialogContainer}>
                <View style={styles.approvalDialogHeader}>
                  <Text style={styles.approvalDialogTitle}>{t('mobile.pendingApprovals')}</Text>
                  <TouchableOpacity
                    style={styles.menuCloseButton}
                    onPress={() => setShowApprovalDialog(false)}
                  >
                    <X size={20} color="#94a3b8" strokeWidth={2.2} />
                  </TouchableOpacity>
                </View>

                {pendingApprovals.length === 0 ? (
                  <View style={styles.approvalEmptyState}>
                    <Text style={styles.approvalEmptyText}>{t('mobile.noPendingApprovals')}</Text>
                  </View>
                ) : (
                  <>
                    <ScrollView
                      style={styles.approvalList}
                      contentContainerStyle={styles.approvalListContent}
                      showsVerticalScrollIndicator={false}
                    >
                      {pageApprovals.map(approval => (
                        <TouchableOpacity
                          key={approval.sessionId}
                          style={styles.approvalItem}
                          onPress={() => handleApprove(approval.sessionId, approval.agentId)}
                        >
                          <View style={styles.approvalItemIcon}>
                            <AlertTriangle size={16} color="#fbbf24" strokeWidth={2.2} />
                          </View>
                          <View style={styles.approvalItemContent}>
                            <Text style={styles.approvalItemTitle} numberOfLines={1}>
                              {approval.title}
                            </Text>
                            <Text style={styles.approvalItemSubtitle} numberOfLines={1}>
                              {approval.agentName}
                            </Text>
                          </View>
                          <ChevronRight size={18} color="#475569" strokeWidth={2.2} />
                        </TouchableOpacity>
                      ))}
                    </ScrollView>

                    {totalPages > 1 && (
                      <View style={styles.approvalPagination}>
                        <Text style={styles.approvalPaginationLabel}>
                          Page {currentPage + 1} of {totalPages}
                        </Text>
                        <View style={styles.approvalPaginationControls}>
                          <TouchableOpacity
                            style={[
                              styles.approvalPaginationButton,
                              currentPage === 0 && styles.approvalPaginationButtonDisabled,
                            ]}
                            onPress={() => setApprovalPage(Math.max(0, currentPage - 1))}
                            disabled={currentPage === 0}
                          >
                            <Text
                              style={[
                                styles.approvalPaginationButtonText,
                                currentPage === 0 && styles.approvalPaginationButtonTextDisabled,
                              ]}
                            >
                              Prev
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[
                              styles.approvalPaginationButton,
                              currentPage >= totalPages - 1 &&
                                styles.approvalPaginationButtonDisabled,
                            ]}
                            onPress={() =>
                              setApprovalPage(Math.min(totalPages - 1, currentPage + 1))
                            }
                            disabled={currentPage >= totalPages - 1}
                          >
                            <Text
                              style={[
                                styles.approvalPaginationButtonText,
                                currentPage >= totalPages - 1 &&
                                  styles.approvalPaginationButtonTextDisabled,
                              ]}
                            >
                              Next
                            </Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )}

                    <Text style={styles.approvalHint}>
                      Tap a conversation to review and approve the pending tool.
                    </Text>
                  </>
                )}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    );
  };

  // Native 2FA dialog for Anywhere Access setup
  // Generates Ed25519 and ECDH keys locally and registers them with the server
  const renderAnywhereAccessDialog = () => {
    const handleClose = () => {
      setShowAnywhereAccessDialog(false);
      openedAnywhereAccessDialogRef.current = false;
      allowAnyDeviceForTwoFactorRef.current = false;
      setTwoFactorChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
    };

    const handleRetry = () => {
      // Clear the error states and challenge (to get a fresh one) before retrying
      setAgentsError(null);
      setChatsError(null);
      setTwoFactorChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      setShowAnywhereAccessDialog(false);
      openedAnywhereAccessDialogRef.current = false;
      allowAnyDeviceForTwoFactorRef.current = false;
      // Trigger a reload
      loadAgents();
      loadChats();
    };

    const handleReconnect = () => {
      // Reset reconnect attempts and clear error states
      reconnectAttemptRef.current = 0;
      hadValidSessionRef.current = false; // Reset so next attempt is treated as fresh setup
      setAgentsError(null);
      setChatsError(null);
      setTwoFactorChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      allowAnyDeviceForTwoFactorRef.current = false;
      forceNewChallengeRef.current = true;
      // Trigger a reload which will start fresh 2FA
      loadAgents();
      loadChats();
    };

    // Check if this is a desktop unreachable error (vs device setup required)
    const isDesktopUnreachable =
      agentsError === DESKTOP_UNREACHABLE || chatsError === DESKTOP_UNREACHABLE;
    // Check if this is a connection lost error (desktop restarted while connected)
    const isConnectionLost = agentsError === CONNECTION_LOST || chatsError === CONNECTION_LOST;

    return (
      <AnywhereAccessDialog
        visible={showAnywhereAccessDialog}
        isDesktopUnreachable={isDesktopUnreachable}
        isConnectionLost={isConnectionLost}
        onRequestChallenge={() => {
          void requestTwoFactorChallenge();
        }}
        onVerify={() => {
          void verifyTwoFactorCode();
        }}
        onClose={handleClose}
        onRetry={handleRetry}
        onReconnect={handleReconnect}
        t={t}
        styles={styles}
        pinInputRefs={pinInputRefs}
        setupImageSource={require('./assets/anywhere-access-setup.png')}
      />
    );
  };

  // Render chat as overlay instead of Modal to avoid iOS orientation issues
  const renderChatOverlay = () => {
    if (!renderedChatTarget || !chatSource) {
      return null;
    }
    const isVisible = Boolean(activeChat);
    const shouldMountChatWebView = appLifecycleState === 'active';
    const hasInitialSessionSnapshot =
      (renderedChatTarget.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
      (renderedChatTarget.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0;
    const shouldShowNativeChatLoading = isVisible && !chatReady;
    // Use reactive window dimensions to update on rotation
    return (
      <View
        style={[
          isVisible
            ? [
                styles.chatOverlay,
                {
                  width: chatViewportWidth,
                  height: windowHeight,
                },
              ]
            : styles.chatWarmupHost,
        ]}
        pointerEvents={isVisible ? 'auto' : 'none'}
      >
        <View
          style={[
            styles.chatContent,
            isVisible
              ? {
                  width: chatViewportWidth,
                  height: chatViewportHeight,
                }
              : null,
          ]}
        >
          {chatSource && shouldMountChatWebView ? (
            <>
              <WebView
                key={`chat-webview-${webViewReloadKey}`}
                ref={chatWebViewRef}
                source={chatSource}
                startInLoadingState={false}
                style={[
                  styles.chatWebView,
                  isVisible
                    ? {
                        width: chatViewportWidth,
                        height: chatViewportHeight,
                      }
                    : null,
                ]}
                injectedJavaScriptBeforeContentLoaded={webViewBridgeScript}
                injectedJavaScript={webViewBridgeScript}
                javaScriptEnabled
                domStorageEnabled
                allowsInlineMediaPlayback
                mediaPlaybackRequiresUserAction={false}
                mediaCapturePermissionGrantType="grant"
                sharedCookiesEnabled
                scrollEnabled
                bounces={false}
                originWhitelist={['https://*', 'http://*', 'blob:*', 'about:blank']}
                // Allow blob URL access for 3D model textures
                allowUniversalAccessFromFileURLs={true}
                allowFileAccess={true}
                allowFileAccessFromFileURLs={true}
                mixedContentMode="always"
                setSupportMultipleWindows={false}
                overScrollMode="never"
                contentInsetAdjustmentBehavior="never"
                automaticallyAdjustContentInsets={false}
                showsHorizontalScrollIndicator={false}
                showsVerticalScrollIndicator={false}
                textZoom={100}
                pullToRefreshEnabled={false}
                allowsBackForwardNavigationGestures={false}
                onLoadStart={syntheticEvent => {
                  const { nativeEvent } = syntheticEvent;
                  const transitionElapsedMs =
                    typeof chatTransitionStartedAtRef.current === 'number'
                      ? Date.now() - chatTransitionStartedAtRef.current
                      : null;
                  console.log('[chat] WebView load start', {
                    url: nativeEvent.url,
                    targetKey: renderedChatTargetKey,
                    hasInitialSessionSnapshot,
                    transitionElapsedMs,
                  });
                }}
                onShouldStartLoadWithRequest={request => {
                  const url = request?.url ?? '';
                  if (!url) {
                    return true;
                  }
                  if (shouldInterceptWebBackNavigation(url)) {
                    closeChatModal();
                    return false;
                  }
                  if (url.startsWith('devtools://') || url.startsWith('chrome://')) {
                    console.log('[chatWebView] blocked navigation to unsupported scheme', url);
                    return false;
                  }
                  if (Platform.OS === 'android' && url.startsWith('intent://')) {
                    console.log('[chatWebView] blocked intent:// navigation', url);
                    return false;
                  }
                  if (url.startsWith('about:blank')) {
                    return true;
                  }
                  if (!/^https?:/i.test(url)) {
                    console.log('[chatWebView] allowing custom scheme navigation', url);
                    return true;
                  }
                  return true;
                }}
                onMessage={handleWebViewMessage}
                onError={syntheticEvent => {
                  const { nativeEvent } = syntheticEvent;
                  console.error('WebView error:', nativeEvent);
                  handleTransientWebViewError(
                    nativeEvent?.code ? Number(nativeEvent.code) : undefined
                  );
                  if (renderedChatTargetKey) {
                    setLoadedChatTargetKey(renderedChatTargetKey);
                  }
                  console.log('[chat] WebView error forcing ready state', {
                    url: nativeEvent?.url,
                    code: nativeEvent?.code,
                  });
                  setChatReady(true);
                }}
                onHttpError={syntheticEvent => {
                  const { nativeEvent } = syntheticEvent;
                  console.error('WebView HTTP error:', nativeEvent.statusCode, nativeEvent.url);
                  handleTransientWebViewError(nativeEvent.statusCode);
                  if (renderedChatTargetKey) {
                    setLoadedChatTargetKey(renderedChatTargetKey);
                  }
                  console.log('[chat] WebView HTTP error forcing ready state', {
                    url: nativeEvent?.url,
                    statusCode: nativeEvent?.statusCode,
                  });
                  setChatReady(true);
                }}
                onLoadEnd={syntheticEvent => {
                  const { nativeEvent } = syntheticEvent;
                  if (webViewRetryTimeoutRef.current) {
                    clearTimeout(webViewRetryTimeoutRef.current);
                    webViewRetryTimeoutRef.current = null;
                  }
                  console.log(
                    'WebView loaded:',
                    nativeEvent.url,
                    'success:',
                    nativeEvent.loading === false
                  );
                  if (
                    nativeEvent.loading === false &&
                    renderedChatTargetKey &&
                    typeof nativeEvent.url === 'string' &&
                    nativeEvent.url.length > 0 &&
                    !nativeEvent.url.startsWith('about:blank')
                  ) {
                    const transitionElapsedMs =
                      typeof chatTransitionStartedAtRef.current === 'number'
                        ? Date.now() - chatTransitionStartedAtRef.current
                        : null;
                    console.log('[chat] WebView load end', {
                      url: nativeEvent.url,
                      targetKey: renderedChatTargetKey,
                      hasInitialSessionSnapshot,
                      transitionElapsedMs,
                    });
                    setLoadedChatTargetKey(renderedChatTargetKey);
                    if (!hasInitialSessionSnapshot) {
                      setChatReady(true);
                    }
                  }
                }}
              />
              {shouldShowNativeChatLoading ? renderChatLoadingScreen() : null}
            </>
          ) : shouldShowNativeChatLoading ? (
            renderChatLoadingScreen()
          ) : null}
        </View>
      </View>
    );
  };

  const renderInfoModal = () => (
    <Modal
      visible={!!infoModal}
      animationType="slide"
      onRequestClose={() => setInfoModal(null)}
      supportedOrientations={[
        'portrait',
        'portrait-upside-down',
        'landscape',
        'landscape-left',
        'landscape-right',
      ]}
    >
      <SafeAreaView style={styles.chatSafeArea}>
        <View style={styles.chatHeader}>
          <TouchableOpacity style={styles.chatBackButton} onPress={() => setInfoModal(null)}>
            <ChevronLeft size={20} color="#e2e8f0" strokeWidth={2.2} />
            <Text style={styles.chatBackLabel}>{t('common.action.back')}</Text>
          </TouchableOpacity>
          <Text style={styles.chatTitle} numberOfLines={1}>
            {infoModal?.title || ''}
          </Text>
          <View style={styles.chatHeaderSpacer} />
        </View>
        {infoModal ? (
          <WebView
            source={{ uri: infoModal.url }}
            startInLoadingState
            renderLoading={renderChatLoadingScreen}
            style={styles.chatWebView}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            sharedCookiesEnabled
          />
        ) : (
          renderChatLoadingScreen()
        )}
      </SafeAreaView>
    </Modal>
  );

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

  const statusBarColor = '#020617';

  const appContent = (
    <>
      <StatusBar style="light" backgroundColor={statusBarColor} />
      {/* Gradient background */}
      <View style={styles.gradientBackground} />

      <View pointerEvents="none" style={styles.cosmosAtmosphereLayer}>
        <Svg width={windowWidth} height={windowHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="cosmosGlowLeft" cx="14%" cy="12%" rx="58%" ry="46%">
              <Stop offset="0%" stopColor="#38bdf8" stopOpacity="0.14" />
              <Stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="cosmosGlowRight" cx="86%" cy="86%" rx="56%" ry="48%">
              <Stop offset="0%" stopColor="#2563eb" stopOpacity="0.16" />
              <Stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect width={windowWidth} height={windowHeight} fill="url(#cosmosGlowLeft)" />
          <Rect width={windowWidth} height={windowHeight} fill="url(#cosmosGlowRight)" />
        </Svg>
      </View>

      {/* Animated grid overlay - faint like desktop/web */}
      <View pointerEvents="none" style={styles.gridLayer}>
        <Svg width={windowWidth} height={windowHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            {/* Grid pattern */}
            <Pattern id="grid" width="100" height="100" patternUnits="userSpaceOnUse">
              {/* Vertical line */}
              <Line
                x1="0"
                y1="0"
                x2="0"
                y2="100"
                stroke="#7dd3fc"
                strokeWidth="1"
                opacity="0.035"
              />
              {/* Horizontal line */}
              <Line
                x1="0"
                y1="0"
                x2="100"
                y2="0"
                stroke="#7dd3fc"
                strokeWidth="1"
                opacity="0.035"
              />
            </Pattern>
          </Defs>

          {/* Apply grid pattern */}
          <Rect width={windowWidth} height={windowHeight} fill="url(#grid)" />
        </Svg>
      </View>

      <View style={styles.container}>
        {hasSession ? (
          <>
            <View style={styles.topBar}>
              <TouchableOpacity
                style={styles.menuTrigger}
                onPress={openNavDrawer}
                accessibilityRole="button"
                accessibilityLabel="Open navigation menu"
              >
                <Menu size={22} color="#e2e8f0" strokeWidth={2.2} />
              </TouchableOpacity>
              <View style={styles.topBarBrandWrapper}>
                <TouchableOpacity
                  style={styles.topBarAglitSelector}
                  onPress={() => setShowChatLandingAglitPicker(true)}
                  activeOpacity={0.88}
                  accessibilityRole="button"
                  accessibilityLabel="Select Aglit workspace"
                >
                  <Image
                    source={require('./assets/icon-trimmed.png')}
                    style={styles.topBarAglitSelectorLogo}
                    resizeMode="contain"
                  />
                  <View style={styles.topBarAglitSelectorText}>
                    <Text style={styles.topBarAglitSelectorTitle} numberOfLines={1}>
                      {chatLandingBadgeTitle}
                    </Text>
                    <Text style={styles.topBarAglitSelectorSubtitle} numberOfLines={1}>
                      {chatLandingBadgeSubtitle}
                    </Text>
                  </View>
                  <ChevronDown size={15} color="#7dd3fc" strokeWidth={2.2} />
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                style={[styles.accountTrigger, isRestoringSession && styles.menuTriggerDisabled]}
                onPress={openAccountDrawer}
                disabled={isRestoringSession}
                accessibilityRole="button"
                accessibilityLabel={t('webApp.appPortal.openAccountSettings')}
              >
                <UserCircle2 size={22} color="#e2e8f0" strokeWidth={2.2} />
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <View style={styles.topBarSpacer} />
        )}

        {authError && hasSession ? (
          <View style={styles.sessionAlert}>
            <AlertTriangle size={18} color="#facc15" strokeWidth={2.2} />
            <Text style={styles.sessionAlertText}>{authError}</Text>
          </View>
        ) : null}

        <ScrollView
          ref={mainScrollViewRef}
          style={styles.mainScrollView}
          scrollEnabled={mainScrollEnabled}
          contentContainerStyle={styles.content}
          refreshControl={
            hasSession ? (
              <RefreshControl
                refreshing={refreshing}
                enabled={!isRestoringSession}
                onRefresh={handlePullToRefresh}
                tintColor="#38bdf8"
                colors={['#38bdf8', '#2563eb']}
                progressBackgroundColor="#020617"
              />
            ) : undefined
          }
        >
          {!hasSession ? (
            <View style={styles.heroCard}>
              <View style={styles.heroCardGradient} />
              <View style={styles.heroCardAccent} />
              <View style={styles.heroContent}>
                <LogoBadge variant="hero" />
                <Text style={styles.heroTitle}>
                  {t('webApp.marketing.hero.titlePrefix')}{' '}
                  <Text style={styles.heroTitleAccent}>{t('mobileApp.hero.computer')}</Text>
                  {'\n'}
                  {t('mobileApp.hero.workForYou')}
                </Text>
                <Text style={styles.heroSubtitle}>
                  <Text style={styles.heroSubtitleAccent}>{t('mobileApp.hero.withLucas')}</Text>{' '}
                  {t('mobileApp.hero.anythingAnywhereAnytime')}
                </Text>
                <Text style={styles.requirementNote}>{DESKTOP_REQUIREMENT_COPY}</Text>

                {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

                <View style={styles.unauthenticatedSection}>
                  {/* Sign In Buttons Container */}
                  <View style={styles.signInButtonsContainer}>
                    {/* Google Sign In Button - White background with Google colors */}
                    <TouchableOpacity
                      style={[styles.googleButton, isSigningIn && styles.googleButtonDisabled]}
                      disabled={isSigningIn}
                      onPress={handleSignIn}
                      activeOpacity={0.85}
                    >
                      <View style={styles.googleButtonContent}>
                        {isSigningIn ? (
                          <ActivityIndicator color="#4285F4" />
                        ) : (
                          <>
                            <Svg width={20} height={20} viewBox="0 0 24 24">
                              <Path
                                fill="#4285F4"
                                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                              />
                              <Path
                                fill="#34A853"
                                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                              />
                              <Path
                                fill="#FBBC05"
                                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                              />
                              <Path
                                fill="#EA4335"
                                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                              />
                            </Svg>
                            <Text style={styles.googleButtonLabel}>
                              {t('common.auth.signInWithGoogle')}
                            </Text>
                          </>
                        )}
                      </View>
                    </TouchableOpacity>

                    {/* Apple Sign In - iOS only - Black background with white Apple logo */}
                    {Platform.OS === 'ios' && isAppleAuthAvailable ? (
                      <TouchableOpacity
                        style={[styles.appleButton, isSigningIn && styles.appleButtonDisabled]}
                        disabled={isSigningIn}
                        onPress={handleAppleSignIn}
                        activeOpacity={0.85}
                      >
                        <View style={styles.appleButtonContent}>
                          {isSigningIn ? (
                            <ActivityIndicator color="#ffffff" />
                          ) : (
                            <>
                              <Svg width={18} height={18} viewBox="0 0 24 24">
                                <Path
                                  fill="#ffffff"
                                  d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                                />
                              </Svg>
                              <Text style={styles.appleButtonLabel}>
                                {t('common.auth.signInWithApple')}
                              </Text>
                            </>
                          )}
                        </View>
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  <View style={styles.legalRow}>
                    <TouchableOpacity onPress={handleTermsPress}>
                      <Text style={styles.legalLink}>{t('settings.terms')}</Text>
                    </TouchableOpacity>
                    <Text style={styles.legalSeparator}>•</Text>
                    <TouchableOpacity onPress={handlePrivacyPress}>
                      <Text style={styles.legalLink}>{t('settings.privacy')}</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.footerCopyrightContainer}>
                    <Text style={styles.footerCopyright}>
                      {t('webApp.footer.copyright', { year: new Date().getFullYear() })}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          ) : null}

          {hasSession ? (
            selectedMainSection === 'chat' ? (
              <View
                style={[
                  styles.chatLandingShell,
                  {
                    maxWidth: Math.min(sectionMaxWidth, 380),
                    minHeight: Math.max(420, windowHeight - 280),
                  },
                ]}
              >
                <View style={styles.chatLandingTopSection}>
                  <Text style={[styles.chatLandingTitle, chatLandingThemeStyles.title]}>
                    {chatLandingTitleLabel}
                  </Text>
                  <Text style={[styles.chatLandingSubtitle, chatLandingThemeStyles.subtitle]}>
                    {chatLandingDescription}
                  </Text>
                </View>

                <View style={styles.chatLandingBottomSection}>
                  <View style={[styles.chatLandingComposerCard, chatLandingThemeStyles.composer]}>
                    <TextInput
                      style={[styles.chatLandingComposerInput, chatLandingThemeStyles.subtitle]}
                      value={chatLandingDraft}
                      onChangeText={setChatLandingDraft}
                      placeholder={`Message ${selectedChatLandingAgentName}`}
                      placeholderTextColor="#94a3b8"
                      multiline
                      textAlignVertical="top"
                      editable={!chatLandingSubmitting}
                    />
                    <View style={styles.chatLandingComposerFooter}>
                      <TouchableOpacity
                        style={styles.chatLandingSecondaryButton}
                        onPress={() => openChatLandingAgent('text')}
                        activeOpacity={0.9}
                        disabled={chatLandingSubmitting}
                        accessibilityLabel="Open chat attachments"
                      >
                        <Paperclip size={15} color="#e2e8f0" strokeWidth={2.2} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.chatLandingSecondaryButton}
                        onPress={() => openChatLandingAgent('voice')}
                        activeOpacity={0.9}
                        disabled={chatLandingSubmitting}
                        accessibilityLabel="Open voice chat"
                      >
                        <VoiceBarsIcon size={15} color="#e2e8f0" strokeWidth={2.2} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[
                          styles.chatLandingPrimaryButton,
                          chatLandingSubmitting && styles.chatLandingPrimaryButtonDisabled,
                        ]}
                        onPress={() => {
                          void handleSubmitChatLanding();
                        }}
                        activeOpacity={0.9}
                        disabled={chatLandingSubmitting}
                      >
                        {chatLandingSubmitting ? (
                          <ActivityIndicator size="small" color="#eff6ff" />
                        ) : (
                          <LinearGradient
                            colors={chatLandingThemeStyles.gradientColors}
                            start={{ x: 0, y: 0 }}
                            end={{ x: 1, y: 1 }}
                            style={styles.chatLandingPrimaryButtonGradient}
                          >
                            <Send size={13} color="#eff6ff" strokeWidth={2.2} />
                          </LinearGradient>
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>

                  {chatLandingSuggestionItems.length > 0 ? (
                    <>
                      <MobileChatLandingSuggestionRailView
                        items={chatLandingSuggestionItems}
                        ignorePressUntilRef={ignoreSuggestionPressUntilRef}
                        onInteractionStart={() => setMainScrollEnabled(false)}
                        onInteractionEnd={() => setMainScrollEnabled(true)}
                        onNeedMoreItems={() => appendChatLandingSuggestionBatch()}
                      />
                      {!chatLandingUseWorkspaceTaskRailOnly ? (
                        <ChatLandingSuggestionControls
                          refreshing={chatLandingRefreshingSuggestions}
                          personalizationRunning={hasActiveChatLandingPersonalizationRun}
                          personalizeDialogOpen={chatLandingPersonalizeDialogOpen}
                          onOpenPersonalizeDialog={() => setChatLandingPersonalizeDialogOpen(true)}
                          onClosePersonalizeDialog={() =>
                            setChatLandingPersonalizeDialogOpen(false)
                          }
                          onShuffle={handleShuffleChatLandingSuggestions}
                          onPersonalize={() => {
                            void handlePersonalizeChatLandingSuggestions();
                          }}
                        />
                      ) : null}
                    </>
                  ) : null}
                </View>
              </View>
            ) : (
              <>
                {homeScopeOptions.length > 1 ? (
                  <View
                    style={[
                      styles.section,
                      styles.homeResourceScopeSection,
                      { maxWidth: sectionMaxWidth },
                    ]}
                  >
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.homeResourceScopeScroller}
                      style={styles.homeResourceScopeScrollView}
                      accessibilityRole="scrollbar"
                      accessibilityLabel="Resource filters"
                    >
                      <View style={styles.homeResourceScopeRow}>
                        {homeScopeOptions.map(option => {
                          const isSelected = option.value === selectedHomeScope.value;
                          return (
                            <TouchableOpacity
                              key={option.value}
                              style={[
                                styles.homeResourceScopeChip,
                                isSelected && styles.homeResourceScopeChipActive,
                              ]}
                              onPress={() => handleHomeScopeChange(option.value)}
                              accessibilityRole="button"
                              accessibilityLabel={option.label}
                              accessibilityState={{ selected: isSelected }}
                              activeOpacity={0.85}
                            >
                              <Text
                                style={[
                                  styles.homeResourceScopeChipLabel,
                                  isSelected && styles.homeResourceScopeChipLabelActive,
                                ]}
                                numberOfLines={1}
                              >
                                {option.label}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </ScrollView>
                  </View>
                ) : null}

                <MobileHomeWidgetsSection
                  widgets={scopedHomeWidgets}
                  isLoading={homeWidgetsLoading}
                  maxWidth={sectionMaxWidth}
                  cardWidth={widgetCardWidth}
                  onOpenLink={handleOpenHomeWidgetLink}
                />

                {homeTasks.length > 0 ? (
                  <View
                    style={[styles.section, styles.homeTasksSection, { maxWidth: sectionMaxWidth }]}
                  >
                    <View style={styles.sectionHeader}>
                      <CalendarClock size={16} color="#38bdf8" strokeWidth={2.2} />
                      <View>
                        <Text style={styles.sectionTitle}>{t('mobileApp.tasks.title')}</Text>
                        <Text style={styles.sectionSubtitle}>{t('mobileApp.tasks.subtitle')}</Text>
                      </View>
                    </View>

                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.homeTasksScroller}
                      style={styles.homeTasksScrollView}
                      accessibilityRole="scrollbar"
                      accessibilityLabel={t('mobileApp.tasks.accessibilityLabel')}
                    >
                      <View style={styles.homeTasksRow}>
                        {homeTasks.map(task => {
                          const taskName =
                            typeof task.name === 'string' && task.name.trim().length > 0
                              ? task.name
                              : t('mobileApp.tasks.untitledTask');
                          const isRunning = runningTaskId === task.id;
                          const disableLaunch =
                            isRestoringSession || tasksLoading || Boolean(runningTaskId);
                          return (
                            <View
                              key={task.id}
                              style={[styles.homeTaskCard, { width: taskCardWidth }]}
                            >
                              <Text
                                style={styles.homeTaskTitle}
                                numberOfLines={1}
                                ellipsizeMode="tail"
                              >
                                {taskName}
                              </Text>
                              <TouchableOpacity
                                style={[
                                  styles.homeTaskRunButton,
                                  disableLaunch && styles.homeTaskRunButtonDisabled,
                                ]}
                                disabled={disableLaunch}
                                onPress={() => void runTaskFromHome(task)}
                                activeOpacity={0.85}
                                accessibilityRole="button"
                                accessibilityLabel={t('mobileApp.tasks.launchTask', {
                                  name: taskName,
                                })}
                                accessibilityHint={t('mobileApp.tasks.runNowHint')}
                              >
                                {isRunning ? (
                                  <ActivityIndicator size="small" color="#bae6fd" />
                                ) : (
                                  <ClipboardCheck size={14} color="#bae6fd" strokeWidth={2.3} />
                                )}
                              </TouchableOpacity>
                            </View>
                          );
                        })}
                      </View>
                    </ScrollView>
                  </View>
                ) : null}

                <View
                  style={[styles.section, styles.homeAgentsSection, { maxWidth: sectionMaxWidth }]}
                >
                  <View style={styles.sectionHeader}>
                    <SparklesIcon size={18} color="#38bdf8" strokeWidth={2.2} />
                    <View>
                      <Text style={styles.sectionTitle}>{agentsSectionTitle}</Text>
                      <Text style={styles.sectionSubtitle}>{t('home.agentsSection.subtitle')}</Text>
                    </View>
                  </View>

                  {isRestoringSession ? (
                    <View style={styles.agentsMessage}>
                      <ActivityIndicator size="small" color="#38bdf8" />
                      <Text style={styles.menuLoaderLabel}>{t('mobile.connectingToDesktop')}</Text>
                    </View>
                  ) : agentsLoading ? (
                    <View style={styles.agentsMessage}>
                      <ActivityIndicator size="small" color="#38bdf8" />
                      <Text style={styles.menuLoaderLabel}>{t('mobile.loadingAgents')}</Text>
                    </View>
                  ) : agentsError ? (
                    <TouchableOpacity
                      style={styles.menuError}
                      onPress={() => {
                        if (
                          agentsError === DEVICE_SETUP_REQUIRED ||
                          agentsError === DESKTOP_UNREACHABLE ||
                          agentsError === CONNECTION_LOST
                        ) {
                          openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
                        }
                      }}
                      activeOpacity={0.7}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <WifiOff size={16} color="#94a3b8" strokeWidth={2.2} />
                        <Text style={[styles.menuErrorText, { color: '#94a3b8' }]}>
                          {agentsError === CONNECTION_LOST
                            ? t('mobile.connectionLostTapReconnect')
                            : agentsError === DEVICE_SETUP_REQUIRED ||
                                agentsError === DESKTOP_UNREACHABLE
                              ? t('mobile.desktopUnavailableTapSetup')
                              : agentsError}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  ) : displayedAgents.length === 0 ? (
                    <View style={styles.menuEmpty}>
                      <Text style={styles.menuEmptyTitle}>{t('home.emptyAgents.title')}</Text>
                      <Text style={styles.menuEmptyBody}>{t('home.emptyAgents.description')}</Text>
                    </View>
                  ) : (
                    <>
                      <View style={styles.agentsCarouselContainer} pointerEvents="box-none">
                        <ScrollView
                          ref={agentsPagerRef}
                          horizontal
                          pagingEnabled
                          decelerationRate="fast"
                          snapToInterval={agentPageWidth}
                          snapToAlignment="start"
                          showsHorizontalScrollIndicator={false}
                          style={styles.agentsPager}
                          contentContainerStyle={styles.agentsPagerContent}
                          onMomentumScrollEnd={handleAgentsPagerMomentumEnd}
                          scrollEventThrottle={16}
                          accessibilityRole="scrollbar"
                          accessibilityLabel={t('mobileApp.accessibility.publishedAgentsCarousel')}
                        >
                          {agentPages.map((pageAgents, pageIndex) => (
                            <View
                              key={`agent-page-${pageIndex}`}
                              style={[styles.agentsPage, { width: agentPageWidth }]}
                            >
                              <View style={styles.agentWideCardWrapper}>
                                {pageAgents.map(agent => {
                                  return (
                                    <View
                                      key={agent.id}
                                      style={[
                                        styles.agentCard,
                                        {
                                          width: agentCardWidth,
                                        },
                                      ]}
                                    >
                                      <View
                                        style={[styles.menuItemContent, styles.agentCardContent]}
                                      >
                                        <Text
                                          style={styles.agentCardTitle}
                                          numberOfLines={1}
                                          ellipsizeMode="tail"
                                        >
                                          {agent.name}
                                        </Text>
                                        <Text style={styles.agentCardSubtitle} numberOfLines={3}>
                                          {agent.shortDescription ||
                                            agent.description ||
                                            t('home.defaultAgentDescription')}
                                        </Text>
                                      </View>
                                      <View style={styles.agentLaunchRow}>
                                        <TouchableOpacity
                                          style={[
                                            styles.agentLaunchButton,
                                            styles.agentLaunchMainButton,
                                            isRestoringSession && styles.agentLaunchButtonDisabled,
                                          ]}
                                          onPress={() => openAgentChat(agent, 'chat')}
                                          disabled={isRestoringSession}
                                          activeOpacity={0.9}
                                          accessibilityLabel={t('mobileApp.agents.openChatFor', {
                                            name: agent.name,
                                          })}
                                          accessibilityHint={t('mobileApp.agents.chatHint')}
                                        >
                                          <LinearGradient
                                            colors={
                                              isRestoringSession
                                                ? ['#1e3a8a', '#1d4ed8']
                                                : ['#38bdf8', '#2563eb', '#4f46e5']
                                            }
                                            start={{ x: 0, y: 0 }}
                                            end={{ x: 1, y: 1 }}
                                            style={styles.agentLaunchGradient}
                                          >
                                            <View style={styles.agentLaunchIconSlot}>
                                              <MessageSquare
                                                size={16}
                                                color="#f8fafc"
                                                strokeWidth={2.2}
                                              />
                                            </View>
                                            <Text style={styles.agentLaunchButtonLabel}>
                                              {t('toolRequest.chat')}
                                            </Text>
                                          </LinearGradient>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                          style={[
                                            styles.agentLaunchButton,
                                            styles.agentLaunchMainButton,
                                            isRestoringSession && styles.agentLaunchButtonDisabled,
                                          ]}
                                          onPress={() => openAgentChat(agent, 'speak')}
                                          disabled={isRestoringSession}
                                          activeOpacity={0.9}
                                          accessibilityLabel={t('mobileApp.agents.openSpeakFor', {
                                            name: agent.name,
                                          })}
                                          accessibilityHint={t('mobileApp.agents.speakHint')}
                                        >
                                          <LinearGradient
                                            colors={
                                              isRestoringSession
                                                ? ['#0f172a', '#1e293b']
                                                : ['#0f172a', '#1e293b']
                                            }
                                            start={{ x: 0, y: 0 }}
                                            end={{ x: 1, y: 1 }}
                                            style={styles.agentLaunchGradient}
                                          >
                                            <View style={styles.agentLaunchIconSlot}>
                                              <VoiceBarsIcon
                                                size={16}
                                                color="#f8fafc"
                                                strokeWidth={2.2}
                                              />
                                            </View>
                                            <Text style={styles.agentLaunchButtonLabel}>
                                              {t('webApp.appPortal.speak')}
                                            </Text>
                                          </LinearGradient>
                                        </TouchableOpacity>
                                      </View>
                                    </View>
                                  );
                                })}
                              </View>
                            </View>
                          ))}
                        </ScrollView>
                      </View>
                    </>
                  )}
                </View>

                <View
                  style={[styles.section, styles.homeBuildSection, { maxWidth: sectionMaxWidth }]}
                >
                  <View style={styles.sectionHeader}>
                    <SparklesIcon size={18} color="#38bdf8" strokeWidth={2.2} />
                    <View>
                      <Text style={styles.sectionTitle}>{t('home.buildSection.title')}</Text>
                      <Text style={styles.sectionSubtitle}>{t('home.buildSection.subtitle')}</Text>
                    </View>
                  </View>

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.buildButtonsScroller}
                    style={styles.buildButtonsScrollView}
                    accessibilityRole="scrollbar"
                    accessibilityLabel={t('mobileApp.accessibility.builderShortcuts')}
                  >
                    <View style={styles.buildButtonsRow}>
                      {homeBuildShortcuts.map(item => {
                        const Icon = item.icon;
                        return (
                          <TouchableOpacity
                            key={item.key}
                            style={[
                              styles.buildButton,
                              {
                                width: buildCardSize,
                                minHeight: Math.max(90, buildCardSize * 0.5),
                              },
                              isRestoringSession && styles.buildButtonDisabled,
                            ]}
                            onPress={item.onPress}
                            activeOpacity={0.9}
                            disabled={isRestoringSession}
                          >
                            <View
                              style={[
                                styles.buildButtonSurface,
                                isRestoringSession && styles.buildButtonSurfaceDisabled,
                              ]}
                            >
                              <View style={styles.buildButtonBody}>
                                <View style={styles.buildButtonHeader}>
                                  <Icon size={18} color="#f8fafc" strokeWidth={2.2} />
                                  <Text style={styles.buildButtonLabel}>{item.title}</Text>
                                </View>
                                <Text style={styles.buildButtonDescription} numberOfLines={3}>
                                  {item.description}
                                </Text>
                              </View>
                              <View style={styles.buildButtonAction}>
                                <Text style={styles.buildButtonActionLabel}>
                                  {t('common.action.build')}
                                </Text>
                                <ChevronRight size={14} color="#f8fafc" strokeWidth={2.2} />
                              </View>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </ScrollView>
                </View>
              </>
            )
          ) : null}
        </ScrollView>

        {hasPersistentComputerFooter ? (
          <View style={styles.homeSelectedComputerFooterContainer}>
            <View style={[styles.homeSelectedComputerRow, { maxWidth: sectionMaxWidth }]}>
              {currentComputerName ? (
                <View style={styles.homeSelectedComputerMeta}>
                  <Cpu size={14} color="#94a3b8" strokeWidth={2.2} />
                  <Text style={styles.homeSelectedComputerLabel} numberOfLines={1}>
                    {t('mobileApp.computer.selected', { name: currentComputerName })}
                  </Text>
                </View>
              ) : null}
              {canSwitchComputers ? (
                <TouchableOpacity
                  onPress={() => {
                    setDevicePickerMode('switch');
                    setShowDevicePicker(true);
                  }}
                >
                  <Text style={styles.homeSelectedComputerSwitchLink}>
                    {t('mobileApp.computer.tapToSwitch')}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      {renderNavigationDrawer()}
      {renderChatLandingAglitPicker()}
      {renderAccountDrawer()}
      {renderInfoModal()}
      {renderStopAllConfirmDialog()}
      <RemoteDevicePickerModal
        visible={showDevicePicker}
        mode={devicePickerMode}
        devices={devicePickerDevices}
        remoteDevicesLoading={remoteDevicesLoading}
        linkedDeviceIds={linkedDeviceIds}
        deletingRemoteDeviceIds={deletingRemoteDeviceIds}
        onClose={() => setShowDevicePicker(false)}
        onPressDevice={handleDevicePickerPress}
        onDeleteDevice={handleDevicePickerDelete}
        styles={styles}
      />
      {renderApprovalDialog()}
      {renderAnywhereAccessDialog()}
    </>
  );

  // Render chat overlay outside SafeAreaView for full-screen coverage
  return (
    <View style={styles.safeArea}>
      <SafeAreaView style={styles.safeAreaInset}>{appContent}</SafeAreaView>
      {renderChatOverlay()}
      {renderBiometricGate()}
    </View>
  );
}

export default function App(): React.JSX.Element {
  const [fontsLoaded] = useFonts({
    [DESKTOP_TITLE_FONT_FAMILY]: require('./assets/fonts/Sora-Variable.ttf'),
    [DESKTOP_BODY_FONT_FAMILY]: require('./assets/fonts/Manrope-Variable.ttf'),
  });

  if (!fontsLoaded) {
    return <View style={styles.safeArea} />;
  }

  return <AppContent />;
}

const ANDROID_STATUS_BAR_HEIGHT = Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 0) : 0;

const styles = StyleSheet.create({
  webViewOnlySafeArea: {
    flex: 1,
    backgroundColor: '#020617',
  },
  webViewOnly: {
    flex: 1,
    backgroundColor: '#020617',
  },
  safeArea: {
    flex: 1,
    backgroundColor: '#020617',
  },
  safeAreaInset: {
    flex: 1,
    backgroundColor: '#020617',
    paddingTop: ANDROID_STATUS_BAR_HEIGHT,
  },
  gradientBackground: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#020617',
  },
  cosmosAtmosphereLayer: {
    ...StyleSheet.absoluteFillObject,
    pointerEvents: 'none',
  },
  container: {
    flex: 1,
    paddingHorizontal: 24,
    paddingBottom: 16,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: 16,
    paddingBottom: 8,
  },
  topBarSpacer: {
    height: 48,
  },
  topBarBrandWrapper: {
    flex: 1,
    alignItems: 'center',
  },
  topBarAglitSelector: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
    paddingVertical: 6,
    paddingLeft: 10,
    paddingRight: 12,
  },
  topBarAglitSelectorLogo: {
    width: 18,
    height: 18,
    tintColor: '#38bdf8',
    opacity: 0.9,
  },
  topBarAglitSelectorText: {
    minWidth: 0,
    flexShrink: 1,
    alignItems: 'center',
  },
  topBarAglitSelectorTitle: {
    color: '#38bdf8',
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: -0.1,
    fontFamily: DESKTOP_TITLE_FONT_FAMILY,
    fontWeight: '700',
  },
  topBarAglitSelectorSubtitle: {
    marginTop: 1,
    color: '#e2e8f0',
    fontSize: 10,
    lineHeight: 13,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
    fontWeight: '700',
  },
  menuTrigger: {
    width: 44,
    height: 44,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(2,6,23,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuTriggerDisabled: {
    opacity: 0.4,
  },
  accountTrigger: {
    width: 44,
    height: 44,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(2,6,23,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuTriggerPlaceholder: {
    width: 44,
    height: 44,
  },
  gridLayer: {
    ...StyleSheet.absoluteFillObject,
    pointerEvents: 'none',
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    paddingTop: 24,
    paddingBottom: Platform.OS === 'android' ? 24 : 48,
    gap: 16,
  },
  mainScrollView: {
    flex: 1,
  },
  sessionAlert: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 10,
    marginBottom: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(250, 204, 21, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(250, 204, 21, 0.35)',
  },
  sessionAlertText: {
    flex: 1,
    color: '#facc15',
    fontSize: 13,
    lineHeight: 18,
  },
  heroCard: {
    position: 'relative',
    borderRadius: 28,
    paddingVertical: 32,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    marginBottom: 12,
    backgroundColor: 'rgba(10,25,47,0.85)',
    overflow: 'hidden',
    shadowColor: '#1d4ed8',
    shadowOpacity: 0.28,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: 24 },
    elevation: 8,
  },
  heroCardGradient: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 28,
    backgroundColor: 'rgba(2,6,23,0.92)',
    opacity: 0.96,
  },
  heroCardAccent: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 28,
    backgroundColor: 'rgba(37,99,235,0.18)',
    transform: [{ rotate: '-4deg' }],
    opacity: 0.75,
  },
  heroContent: {
    alignItems: 'center',
    gap: 14,
  },
  logoBadge: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  logoBadgeHero: {
    gap: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.25)',
    backgroundColor: 'rgba(15,23,42,0.65)',
    paddingVertical: 8,
    paddingHorizontal: 18,
  },
  logoBadgeTopBar: {
    gap: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  logoBadgeLogo: {
    tintColor: '#f8fafc',
  },
  logoBadgeLogoHero: {
    width: 22,
    height: 22,
    opacity: 0.92,
  },
  logoBadgeLogoTopBar: {
    width: 18,
    height: 18,
    opacity: 0.9,
  },
  logoBadgeText: {
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  logoBadgeTextHero: {
    color: '#38bdf8',
    fontSize: 12,
    letterSpacing: 4,
  },
  logoBadgeTextTopBar: {
    color: '#38bdf8',
    fontSize: 11,
    letterSpacing: 1.6,
  },
  heroTitle: {
    fontSize: 28,
    color: '#f8fafc',
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 34,
  },
  heroTitleAccent: {
    color: '#38bdf8',
  },
  heroSubtitle: {
    color: '#cbd5f5',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    maxWidth: 320,
  },
  heroSubtitleAccent: {
    color: '#7dd3fc',
    fontWeight: '700',
  },
  requirementNote: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    maxWidth: 320,
  },
  errorText: {
    marginTop: 12,
    color: '#fca5a5',
    fontSize: 13,
  },
  unauthenticatedSection: {
    marginTop: 0,
    gap: 20,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
    flexGrow: 1,
  },
  signInButtonsContainer: {
    gap: 10,
    alignSelf: 'stretch',
  },
  callout: {
    color: '#e2e8f0',
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: 320,
  },
  primaryButton: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderRadius: 16,
    alignSelf: 'stretch',
    shadowColor: '#38bdf8',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
    overflow: 'hidden',
  },
  primaryButtonDisabled: {
    opacity: 0.7,
  },
  primaryButtonGradient: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  primaryButtonLabel: {
    color: '#f8fafc',
    fontWeight: '700',
    fontSize: 15,
  },
  // Google Sign In Button - White background with Google colors
  googleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    alignSelf: 'stretch',
    backgroundColor: '#ffffff',
    shadowColor: '#000000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
    overflow: 'hidden',
  },
  googleButtonDisabled: {
    opacity: 0.7,
  },
  googleButtonContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  googleButtonLabel: {
    color: '#1f1f1f',
    fontWeight: '600',
    fontSize: 15,
  },
  // Apple Sign In Button - Black background with white Apple logo (Apple guidelines)
  appleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    alignSelf: 'stretch',
    backgroundColor: '#000000',
    shadowColor: '#000000',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
    overflow: 'hidden',
  },
  appleButtonDisabled: {
    opacity: 0.7,
  },
  appleButtonContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  appleButtonIcon: {
    fontSize: 18,
    color: '#ffffff',
  },
  appleButtonLabel: {
    color: '#ffffff',
    fontWeight: '600',
    fontSize: 15,
  },
  authenticatedSection: {
    marginTop: 18,
    gap: 14,
  },
  userBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.2)',
    backgroundColor: 'rgba(15,23,42,0.6)',
  },
  userBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  userBadgeText: {
    flex: 1,
    minWidth: 0,
  },
  userBadgeLabel: {
    color: '#e2e8f0',
    fontWeight: '600',
    fontSize: 14,
  },
  userBadgeCaption: {
    marginTop: 2,
    color: '#94a3b8',
    fontSize: 12,
  },
  socialLinksRow: {
    marginTop: 8,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  socialIconButton: {
    width: 30,
    height: 30,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.35)',
    backgroundColor: 'rgba(8,47,73,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  signOutButtonCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
    backgroundColor: 'rgba(248,113,113,0.1)',
  },
  signOutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.3)',
    backgroundColor: 'rgba(56,189,248,0.1)',
  },
  signOutButtonLabel: {
    color: '#38bdf8',
    fontWeight: '600',
    fontSize: 14,
  },
  signOutLabel: {
    color: '#fca5a5',
    fontWeight: '600',
    fontSize: 13,
  },
  accountDrawerFooter: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(71,85,105,0.4)',
    backgroundColor: 'rgba(2,6,23,0.95)',
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  dataSection: {
    marginTop: 16,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.4)',
    backgroundColor: 'rgba(15,23,42,0.6)',
    gap: 12,
  },
  dataSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dataSectionTitle: {
    color: '#f1f5f9',
    fontWeight: '700',
    fontSize: 14,
  },
  deleteAccountButton: {
    paddingVertical: 10,
    borderRadius: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.5)',
    backgroundColor: 'rgba(239,68,68,0.4)',
  },
  emergencyKillSwitchButton: {
    paddingVertical: 10,
    borderRadius: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.85)',
    backgroundColor: 'rgba(127,29,29,0.65)',
  },
  emergencyKillSwitchButtonText: {
    color: '#fee2e2',
    fontWeight: '700',
    fontSize: 13,
  },
  clearSessionDataButton: {
    paddingVertical: 10,
    borderRadius: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(251,191,36,0.5)',
    backgroundColor: 'rgba(120,53,15,0.55)',
  },
  clearSessionDataButtonText: {
    color: '#fde68a',
    fontWeight: '700',
    fontSize: 13,
  },
  deleteAccountButtonDisabled: {
    opacity: 0.6,
  },
  deleteAccountButtonText: {
    color: '#fee2e2',
    fontWeight: '700',
    fontSize: 13,
  },
  // Provider Settings Styles
  providerSettingsSection: {
    marginTop: 16,
    marginBottom: 16,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.4)',
    backgroundColor: 'rgba(15,23,42,0.6)',
    gap: 12,
  },
  providerSettingsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  providerSettingsTitle: {
    color: '#f1f5f9',
    fontWeight: '600',
    fontSize: 14,
  },
  providerSettingsDescription: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
  },
  providerFieldContainer: {
    gap: 6,
  },
  providerSectionLabel: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: 12,
    marginBottom: 4,
  },
  providerMetricsSubtitle: {
    color: '#94a3b8',
    fontSize: 11,
    lineHeight: 16,
    marginTop: -2,
    marginBottom: 2,
  },
  providerFieldLabel: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '500',
  },
  providerDropdownButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.5)',
    backgroundColor: 'rgba(30,41,59,0.5)',
  },
  providerDropdownText: {
    color: '#e2e8f0',
    fontSize: 14,
  },
  providerDropdownContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shortcutCard: {
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.5)',
    backgroundColor: 'rgba(2,6,23,0.45)',
    gap: 6,
  },
  shortcutAgentName: {
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 13,
  },
  shortcutAgentId: {
    color: '#94a3b8',
    fontSize: 11,
  },
  shortcutLinkBlock: {
    marginTop: 6,
    gap: 4,
  },
  shortcutLinkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  shortcutLinkLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  shortcutLinkLabelText: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '600',
  },
  shortcutUrlText: {
    color: '#e2e8f0',
    fontSize: 12,
  },
  shortcutOpenButton: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.4)',
    backgroundColor: 'rgba(56,189,248,0.12)',
  },
  shortcutOpenButtonText: {
    color: '#38bdf8',
    fontSize: 11,
    fontWeight: '600',
  },
  providerIcon: {
    width: 20,
    height: 20,
    borderRadius: 4,
  },
  providerDropdownMenu: {
    marginTop: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.5)',
    backgroundColor: 'rgba(30,41,59,0.95)',
    overflow: 'hidden',
  },
  providerDropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  providerDropdownItemText: {
    color: '#e2e8f0',
    fontSize: 14,
  },
  providerTextInput: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.5)',
    backgroundColor: 'rgba(30,41,59,0.5)',
    color: '#e2e8f0',
    fontSize: 14,
  },
  providerLoadingText: {
    color: '#64748b',
    fontSize: 12,
    marginLeft: 8,
  },
  providerErrorText: {
    color: '#fbbf24',
    fontSize: 12,
    opacity: 0.9,
  },
  providerDisabled: {
    opacity: 0.5,
  },
  legalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  legalLink: {
    color: '#7dd3fc',
    fontSize: 12,
    fontWeight: '600',
  },
  footerCopyrightContainer: {
    marginTop: 12,
    alignItems: 'center',
  },
  footerCopyright: {
    color: '#f8fafc',
    fontSize: 11,
    textAlign: 'center',
  },
  legalSeparator: {
    color: '#f8fafc',
    fontSize: 12,
  },
  section: {
    width: '100%',
    maxWidth: 400,
    marginBottom: 14,
    gap: 12,
  },
  chatLandingShell: {
    width: '100%',
    flex: 1,
    justifyContent: 'center',
    alignSelf: 'center',
    gap: 14,
    marginBottom: 10,
  },
  chatLandingTopSection: {
    width: '100%',
    alignItems: 'center',
    gap: 6,
  },
  chatLandingBottomSection: {
    width: '100%',
    gap: 10,
  },
  chatLandingTitle: {
    color: '#f8fafc',
    fontSize: 28,
    fontWeight: '700',
    lineHeight: 33,
    letterSpacing: -0.6,
    textAlign: 'center',
    fontFamily: DESKTOP_CHAT_TITLE_FONT_FAMILY,
  },
  chatLandingSubtitle: {
    color: '#94a3b8',
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
    maxWidth: 288,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingComposerCard: {
    width: '100%',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.55)',
    backgroundColor: 'rgba(51,65,85,0.26)',
    shadowColor: '#0f172a',
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 4,
  },
  chatLandingComposerInput: {
    minHeight: 72,
    borderRadius: 18,
    backgroundColor: 'transparent',
    color: '#f8fafc',
    fontSize: 15,
    lineHeight: 22,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingComposerFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  chatLandingSecondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: 36,
    height: 36,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.7)',
    backgroundColor: 'rgba(15,23,42,0.86)',
  },
  chatLandingPrimaryButton: {
    marginLeft: 'auto',
    width: 36,
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: 'rgba(125,211,252,0.55)',
    backgroundColor: 'rgba(37,99,235,0.18)',
    shadowColor: '#3b82f6',
    shadowOpacity: 0.38,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
    elevation: 6,
  },
  chatLandingPrimaryButtonDisabled: {
    opacity: 0.7,
  },
  chatLandingPrimaryButtonGradient: {
    width: '100%',
    height: '100%',
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatLandingSuggestionScrollView: {
    maxHeight: CHAT_LANDING_SUGGESTION_CARD_HEIGHT,
  },
  chatLandingSuggestionRow: {
    flexDirection: 'row',
    gap: CHAT_LANDING_SUGGESTION_CARD_GAP,
    paddingRight: CHAT_LANDING_SUGGESTION_CARD_GAP,
  },
  chatLandingPickerOverlay: {
    flex: 1,
    backgroundColor: 'rgba(2,6,23,0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  chatLandingPickerSheet: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.16)',
    backgroundColor: '#08111f',
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 14,
    shadowColor: '#020617',
    shadowOpacity: 0.32,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 18 },
    elevation: 12,
  },
  chatLandingPickerTitle: {
    color: '#f8fafc',
    fontSize: 18,
    lineHeight: 22,
    fontFamily: DESKTOP_CHAT_TITLE_FONT_FAMILY,
    fontWeight: '600',
  },
  chatLandingPickerHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  chatLandingPickerHeaderText: {
    flex: 1,
  },
  chatLandingPickerSubtitle: {
    marginTop: 6,
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingPickerRefreshButton: {
    width: 34,
    height: 34,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.26)',
    backgroundColor: 'rgba(15,23,42,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatLandingPickerRefreshButtonDisabled: {
    opacity: 0.72,
  },
  chatLandingPickerList: {
    maxHeight: 320,
    marginTop: 14,
  },
  chatLandingPickerListContent: {
    gap: 8,
  },
  chatLandingPickerSection: {
    gap: 8,
  },
  chatLandingPickerSectionLabel: {
    color: '#7dd3fc',
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    fontFamily: DESKTOP_TITLE_FONT_FAMILY,
    fontWeight: '700',
  },
  chatLandingPickerSectionOptions: {
    gap: 8,
  },
  chatLandingPickerOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.42)',
    backgroundColor: 'rgba(15,23,42,0.82)',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  chatLandingPickerOptionActive: {
    borderColor: 'rgba(56,189,248,0.52)',
    backgroundColor: 'rgba(2,132,199,0.14)',
  },
  chatLandingPickerOptionText: {
    flex: 1,
    gap: 2,
  },
  chatLandingPickerOptionTitle: {
    color: '#f8fafc',
    fontSize: 13,
    lineHeight: 17,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
    fontWeight: '700',
  },
  chatLandingPickerOptionSubtitle: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 16,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingSuggestionCardButton: {
    width: CHAT_LANDING_SUGGESTION_CARD_WIDTH,
  },
  chatLandingSuggestionCardButtonTall: {
    width: CHAT_LANDING_SUGGESTION_TALL_CARD_WIDTH,
  },
  chatLandingSuggestionCardFrame: {
    width: CHAT_LANDING_SUGGESTION_CARD_WIDTH,
    height: CHAT_LANDING_SUGGESTION_CARD_HEIGHT,
    borderRadius: 16,
    overflow: 'hidden',
  },
  chatLandingSuggestionTallCardFrame: {
    width: CHAT_LANDING_SUGGESTION_TALL_CARD_WIDTH,
    height: CHAT_LANDING_SUGGESTION_TALL_CARD_HEIGHT,
    borderRadius: 16,
    overflow: 'hidden',
  },
  chatLandingSuggestionCompactCard: {
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.52)',
    backgroundColor: 'rgba(2,6,23,0.86)',
    shadowColor: '#020617',
    shadowOpacity: 0.3,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 7,
  },
  chatLandingSuggestionCompactBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionMusicCard: {
    borderWidth: 1,
    borderColor: 'rgba(30,58,138,0.75)',
    backgroundColor: 'rgba(2,6,23,0.9)',
    shadowColor: '#020617',
    shadowOpacity: 0.32,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 16 },
    elevation: 7,
  },
  chatLandingSuggestionMusicBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionWaveRow: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 12,
    opacity: 0.72,
  },
  chatLandingSuggestionWaveBar: {
    width: 4,
    borderRadius: 999,
    backgroundColor: '#38bdf8',
    shadowColor: '#38bdf8',
    shadowOpacity: 0.45,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 0 },
  },
  chatLandingSuggestionWaveMask: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionNewsCard: {
    backgroundColor: 'rgba(2,6,23,0.9)',
    shadowColor: '#020617',
    shadowOpacity: 0.32,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 16 },
    elevation: 7,
  },
  chatLandingSuggestionNewsBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionNewsGlowTop: {
    position: 'absolute',
    right: -8,
    top: -10,
    width: 56,
    height: 56,
    borderRadius: 999,
    backgroundColor: 'rgba(56,189,248,0.1)',
  },
  chatLandingSuggestionNewsGlowBottom: {
    position: 'absolute',
    left: 40,
    bottom: -16,
    width: 48,
    height: 48,
    borderRadius: 999,
    backgroundColor: 'rgba(59,130,246,0.08)',
  },
  chatLandingSuggestionImageCard: {
    padding: 6,
    backgroundColor: 'rgba(2,6,23,0.92)',
    shadowColor: '#020617',
    shadowOpacity: 0.3,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 7,
  },
  chatLandingSuggestionImageBlur: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.42,
    transform: [{ scale: 1.1 }],
  },
  chatLandingSuggestionImageOverlay: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionImageInner: {
    position: 'relative',
    zIndex: 2,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chatLandingSuggestionImageThumbFrame: {
    width: 36,
    height: 36,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: 'rgba(15,23,42,0.8)',
    shadowColor: '#0f172a',
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  chatLandingSuggestionImageThumb: {
    width: '100%',
    height: '100%',
  },
  chatLandingSuggestionImageTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  chatLandingSuggestionImageTitle: {
    color: '#f8fafc',
    fontSize: 10,
    lineHeight: 14,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
    fontWeight: '500',
  },
  chatLandingSuggestionImageMetaRow: {
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  chatLandingSuggestionImageSubtitle: {
    flex: 1,
    color: 'rgba(224,242,254,0.9)',
    fontSize: 10,
    lineHeight: 12,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingSuggestionBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    zIndex: 4,
    width: 16,
    height: 16,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(2,6,23,0.82)',
    shadowColor: '#0ea5e9',
    shadowOpacity: 0.34,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  chatLandingSuggestionCardContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 12,
  },
  chatLandingSuggestionIconTile: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    backgroundColor: 'rgba(15,23,42,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatLandingSuggestionTileImage: {
    width: '100%',
    height: '100%',
    borderRadius: 9,
  },
  chatLandingSuggestionMusicIconTile: {
    borderColor: 'rgba(30,58,138,0.76)',
    backgroundColor: 'rgba(15,23,42,0.76)',
  },
  chatLandingSuggestionNewsIconTile: {
    borderColor: 'rgba(51,65,85,0.82)',
    backgroundColor: 'rgba(15,23,42,0.82)',
  },
  chatLandingSuggestionTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  chatLandingSuggestionIconTileImageOnly: {
    borderWidth: 0,
    backgroundColor: 'transparent',
    shadowOpacity: 0,
    elevation: 0,
  },
  chatLandingSuggestionTitleCompact: {
    flex: 1,
    color: '#f8fafc',
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 14,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingSuggestionSubtitleCompact: {
    marginTop: 2,
    color: '#cbd5e1',
    fontSize: 10,
    lineHeight: 12,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingSuggestionDefaultCard: {
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.16)',
    backgroundColor: 'rgba(15,23,42,0.62)',
    shadowColor: '#020617',
    shadowOpacity: 0.3,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 7,
  },
  chatLandingSuggestionCenteredCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    gap: 8,
  },
  chatLandingSuggestionDefaultImage: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionDefaultImageOverlay: {
    ...StyleSheet.absoluteFillObject,
  },
  chatLandingSuggestionDefaultContent: {
    position: 'relative',
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  chatLandingSuggestionDefaultContentCentered: {
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  chatLandingSuggestionEyebrowRow: {
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chatLandingSuggestionEyebrowText: {
    color: 'rgba(125,211,252,0.8)',
    fontSize: 9,
    lineHeight: 11,
    textTransform: 'uppercase',
    letterSpacing: 1.6,
    fontWeight: '700',
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingSuggestionLeadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chatLandingSuggestionLeadingRowCentered: {
    justifyContent: 'center',
  },
  chatLandingSuggestionDefaultTitle: {
    color: '#f8fafc',
    fontSize: 12,
    lineHeight: 19,
    fontWeight: '500',
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
    flexShrink: 1,
  },
  chatLandingSuggestionDefaultTitleCentered: {
    textAlign: 'center',
  },
  chatLandingSuggestionDefaultTitleOnImage: {
    color: '#ffffff',
    textShadowColor: 'rgba(2,6,23,0.65)',
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 1 },
  },
  chatLandingSuggestionItalicTitle: {
    fontStyle: 'italic',
  },
  chatLandingSuggestionDefaultDescription: {
    marginTop: 4,
    color: '#94a3b8',
    fontSize: 10,
    lineHeight: 16,
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  chatLandingSuggestionDefaultDescriptionOnImage: {
    color: 'rgba(241,245,249,0.88)',
  },
  chatLandingSuggestionDefaultDescriptionCentered: {
    textAlign: 'center',
  },
  chatLandingSuggestionActionPill: {
    marginTop: 'auto',
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.3)',
    backgroundColor: 'rgba(14,165,233,0.12)',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  chatLandingSuggestionActionPillCentered: {
    alignSelf: 'center',
  },
  chatLandingSuggestionActionText: {
    color: '#bae6fd',
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '700',
    fontFamily: DESKTOP_BODY_FONT_FAMILY,
  },
  homeResourceScopeSection: {
    marginBottom: 8,
    gap: 0,
  },
  homeResourceScopeScrollView: {
    marginHorizontal: -4,
  },
  homeResourceScopeScroller: {
    paddingHorizontal: 4,
  },
  homeResourceScopeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  homeResourceScopeChip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.6)',
    backgroundColor: 'rgba(15,23,42,0.65)',
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  homeResourceScopeChipActive: {
    borderColor: 'rgba(56,189,248,0.7)',
    backgroundColor: 'rgba(2,132,199,0.24)',
  },
  homeResourceScopeChipLabel: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '600',
  },
  homeResourceScopeChipLabelActive: {
    color: '#e0f2fe',
  },
  homeTasksSection: {
    marginTop: -4,
    marginBottom: 10,
  },
  homeAgentsSection: {
    marginBottom: 4,
  },
  homeBuildSection: {
    paddingTop: 8,
  },
  sectionSurface: {
    gap: 12,
    padding: 14,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.18)',
    backgroundColor: 'rgba(5,16,32,0.82)',
    shadowColor: '#0ea5e9',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 18 },
    elevation: 6,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sectionTitle: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '600',
  },
  sectionSubtitle: {
    color: '#94a3b8',
    fontSize: 11,
    maxWidth: 280,
  },
  sectionSubtitleLink: {
    color: '#7dd3fc',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 4,
  },
  buildButtonsScrollView: {
    marginHorizontal: -4,
  },
  buildButtonsScroller: {
    paddingHorizontal: 4,
    gap: 16,
  },
  buildButtonsRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    justifyContent: 'flex-start',
    alignItems: 'stretch',
    gap: 16,
  },
  buildButton: {
    borderRadius: 20,
    shadowColor: '#1d4ed8',
    shadowOpacity: 0.24,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 12 },
    elevation: 5,
    overflow: 'hidden',
  },
  buildButtonSurface: {
    flex: 1,
    width: '100%',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
    paddingVertical: 12,
    paddingHorizontal: 16,
    justifyContent: 'space-between',
    gap: 10,
  },
  buildButtonBody: {
    flexGrow: 1,
    gap: 6,
  },
  buildButtonHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  buildButtonLabel: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '700',
  },
  buildButtonDescription: {
    color: '#94a3b8',
    fontSize: 11,
    lineHeight: 15,
    flexShrink: 1,
  },
  buildButtonAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(148,163,244,0.5)',
    backgroundColor: 'rgba(56,189,248,0.15)',
  },
  buildButtonActionLabel: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  buildButtonDisabled: {
    shadowOpacity: 0,
    opacity: 0.65,
  },
  buildButtonSurfaceDisabled: {
    backgroundColor: 'rgba(11,18,37,0.9)',
    borderColor: 'rgba(56,189,248,0.12)',
  },
  homeTasksScrollView: {
    marginHorizontal: -4,
  },
  homeTasksScroller: {
    paddingHorizontal: 4,
    gap: 12,
  },
  homeTasksRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    justifyContent: 'flex-start',
    alignItems: 'stretch',
    gap: 12,
  },
  homeTaskCard: {
    flexShrink: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  homeTaskTitle: {
    flex: 1,
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '600',
  },
  homeTaskRunButton: {
    width: 28,
    height: 28,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.4)',
    backgroundColor: 'rgba(14,116,144,0.18)',
  },
  homeTaskRunButtonDisabled: {
    opacity: 0.6,
  },
  homeSelectedComputerFooterContainer: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: Platform.OS === 'android' ? 8 : 12,
  },
  homeSelectedComputerRow: {
    width: '100%',
    alignSelf: 'center',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(2,6,23,0.94)',
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 4,
  },
  homeSelectedComputerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    gap: 6,
  },
  homeSelectedComputerLabel: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    flexShrink: 1,
  },
  homeSelectedComputerSwitchLink: {
    color: '#7dd3fc',
    fontSize: 11,
    fontWeight: '600',
  },
  metricsColumn: {
    gap: 10,
  },
  metricsCard: {
    width: '100%',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(51,65,85,0.85)',
    backgroundColor: 'rgba(2,6,23,0.8)',
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 7,
  },
  metricsCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metricsCardTitle: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '600',
  },
  metricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  metricsLabel: {
    color: '#64748b',
    fontSize: 11,
  },
  metricsValue: {
    color: '#e2e8f0',
    fontSize: 11,
    fontWeight: '600',
  },
  metricsValueAglit: {
    color: '#bae6fd',
    fontSize: 11,
    fontWeight: '600',
  },
  metricsLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 2,
  },
  agentsMessage: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 16,
  },
  footer: {
    marginTop: 12,
    paddingVertical: 18,
    paddingHorizontal: 18,
    borderTopWidth: 1,
    borderTopColor: 'rgba(56,189,248,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(4,12,24,0.8)',
    borderRadius: 20,
  },
  footerNote: {
    color: '#64748b',
    fontSize: 12,
  },
  slideOverScrim: {
    ...StyleSheet.absoluteFillObject,
  },
  slideOverPanelBase: {
    position: 'absolute',
  },
  toolBuilderCard: {
    width: '100%',
    alignSelf: 'center',
    maxWidth: 600,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingVertical: 24,
    paddingHorizontal: 20,
    paddingBottom: Platform.OS === 'ios' ? 32 : 24,
    backgroundColor: 'rgba(4,11,23,0.97)',
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.2)',
    borderBottomWidth: 0,
    overflow: 'hidden',
  },
  toolBuilderHandle: {
    alignSelf: 'center',
    width: 48,
    height: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(148,163,184,0.6)',
    marginBottom: 18,
  },
  toolBuilderHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  toolBuilderHeaderText: {
    flex: 1,
    paddingRight: 12,
    gap: 6,
  },
  toolBuilderTitle: {
    color: '#f8fafc',
    fontSize: 20,
    fontWeight: '700',
  },
  toolBuilderSubtitle: {
    color: '#94a3b8',
    fontSize: 13,
    lineHeight: 20,
  },
  toolBuilderScroll: {
    maxHeight: 360,
  },
  toolBuilderList: {
    paddingBottom: 8,
  },
  toolBuilderOption: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
    borderWidth: 1,
    borderRadius: 22,
    paddingVertical: 16,
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  toolBuilderIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolBuilderContent: {
    flex: 1,
    gap: 6,
  },
  toolBuilderOptionTitle: {
    color: '#e2e8f0',
    fontSize: 16,
    fontWeight: '700',
  },
  toolBuilderOptionDescription: {
    color: '#cbd5f5',
    fontSize: 13,
    lineHeight: 19,
  },
  toolBuilderTagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 6,
  },
  toolBuilderTag: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginRight: 8,
    marginBottom: 6,
    backgroundColor: 'rgba(8,47,73,0.22)',
  },
  toolBuilderTagLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  toolBuilderFooterText: {
    marginTop: 16,
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
  },
  drawerContainer: {
    width: 320,
    maxWidth: 360,
    height: '100%',
    backgroundColor: 'rgba(4,11,23,0.97)',
    paddingHorizontal: 20,
    paddingTop: 64,
    paddingBottom: 28,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 18,
    gap: 16,
  },
  drawerTitle: {
    color: '#f8fafc',
    fontSize: 20,
    fontWeight: '700',
  },
  drawerSubtitle: {
    marginTop: 4,
    color: '#94a3b8',
    fontSize: 12,
    maxWidth: 240,
  },
  drawerHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  drawerActionButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  drawerActionButtonDisabled: {
    opacity: 0.5,
  },
  approvalBadge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#22d3ee',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  approvalBadgeText: {
    color: '#0f172a',
    fontSize: 9,
    fontWeight: '700',
  },
  drawerContent: {
    gap: 26,
    paddingBottom: 12,
  },
  drawerSection: {
    gap: 14,
  },
  drawerPrimaryNav: {
    gap: 8,
  },
  drawerPrimaryNavButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: 'rgba(15,23,42,0.72)',
    paddingVertical: 13,
    paddingHorizontal: 16,
  },
  drawerPrimaryNavButtonActive: {
    borderColor: 'rgba(56,189,248,0.55)',
    backgroundColor: 'rgba(8,47,73,0.62)',
  },
  drawerPrimaryNavLabel: {
    color: '#cbd5e1',
    fontSize: 14,
    fontWeight: '700',
  },
  drawerPrimaryNavLabelActive: {
    color: '#e0f2fe',
  },
  drawerSectionHeading: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  drawerSectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  drawerSectionHeader: {
    gap: 4,
  },
  drawerSectionTitle: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
  drawerSectionSubtitle: {
    color: '#94a3b8',
    fontSize: 12,
  },
  drawerRefreshButton: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.35)',
    backgroundColor: 'rgba(8,47,73,0.4)',
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  drawerRefreshButtonDisabled: {
    borderColor: 'rgba(71,85,105,0.6)',
    backgroundColor: 'rgba(15,23,42,0.5)',
    opacity: 0.65,
  },
  drawerRefreshLabel: {
    color: '#bae6fd',
    fontSize: 12,
    fontWeight: '600',
  },
  drawerPagination: {
    marginTop: 18,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(30,41,59,0.6)',
    backgroundColor: 'rgba(2,6,23,0.76)',
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 12,
  },
  drawerPaginationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  drawerPaginationLabel: {
    color: '#94a3b8',
    fontSize: 12,
  },
  drawerPaginationControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  drawerLoadingMore: {
    marginLeft: 8,
  },
  infiniteScrollLoader: {
    paddingVertical: 16,
    alignItems: 'center',
  },
  drawerPaginationButton: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.35)',
    paddingVertical: 6,
    paddingHorizontal: 18,
    backgroundColor: 'rgba(12,74,110,0.35)',
  },
  drawerPaginationButtonDisabled: {
    borderColor: 'rgba(71,85,105,0.6)',
    backgroundColor: 'rgba(15,23,42,0.55)',
  },
  drawerPaginationButtonLabel: {
    color: '#bae6fd',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  drawerPaginationButtonLabelDisabled: {
    color: '#64748b',
  },
  accountDrawerEmail: {
    color: '#e2e8f0',
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 16,
  },
  drawerFooterCopyright: {
    marginTop: 8,
    color: '#64748b',
    fontSize: 11,
  },
  accountBackdrop: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: 'rgba(2,6,23,0.85)',
    alignItems: 'stretch',
    justifyContent: 'flex-end',
  },
  accountDrawerContainer: {
    width: 300,
    maxWidth: 340,
    height: '100%',
    backgroundColor: 'rgba(4,11,23,0.97)',
    paddingHorizontal: 14,
    paddingTop: 48,
    paddingBottom: 16,
  },
  accountDrawerHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 12,
  },
  accountDrawerTitle: {
    color: '#f8fafc',
    fontSize: 20,
    fontWeight: '700',
  },
  accountDrawerContent: {
    flex: 1,
    paddingTop: 8,
  },
  accountDrawerScrollView: {
    flex: 1,
  },
  accountDrawerScrollContent: {
    paddingTop: 4,
    paddingBottom: 24,
  },
  drawerAccountCard: {
    gap: 14,
  },
  agentsScroller: {
    paddingVertical: 4,
    paddingHorizontal: 4,
    paddingRight: 16,
  },
  agentCard: {
    alignSelf: 'center',
    width: '100%',
    minHeight: 190,
    flexDirection: 'column',
    alignItems: 'stretch',
    justifyContent: 'space-between',
    gap: 14,
    paddingTop: 20,
    paddingBottom: Platform.OS === 'android' ? 14 : 20,
    paddingHorizontal: 22,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
  },
  agentCardContent: {
    flex: 1,
    gap: 12,
  },
  agentCardTitle: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  agentCardSubtitle: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 17,
  },
  agentLaunchButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 14,
    shadowColor: '#1e3a8a',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
    overflow: 'hidden',
    alignSelf: 'stretch',
  },
  agentLaunchRow: {
    flexDirection: 'row',
    gap: 10,
  },
  agentLaunchMainButton: {
    flex: 1,
  },
  agentLaunchButtonDisabled: {
    shadowOpacity: 0,
    opacity: 0.65,
  },
  agentLaunchGradient: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 14,
    width: '100%',
  },
  agentLaunchIconSlot: {
    width: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentLaunchButtonLabel: {
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 14,
    textAlign: 'center',
  },
  agentsCarouselContainer: {
    marginHorizontal: -4,
  },
  agentWideCardWrapper: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'flex-start',
    paddingVertical: 8,
  },
  agentsPager: {
    width: '100%',
  },
  agentsPagerContent: {
    paddingBottom: 8,
    paddingLeft: 0,
  },
  agentsPage: {
    paddingHorizontal: 0,
  },
  agentsPagination: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  agentsPaginationMeta: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
  },
  agentsPaginationButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(148,163,244,0.35)',
    backgroundColor: 'rgba(15,23,42,0.8)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentsPaginationButtonDisabled: {
    opacity: 0.4,
  },
  agentsPaginationLabel: {
    color: '#cbd5f5',
    fontSize: 12,
    textAlign: 'center',
  },
  agentsPaginationDots: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  agentsPaginationDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(148,163,184,0.35)',
  },
  agentsPaginationDotActive: {
    width: 20,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#38bdf8',
  },
  menuContainer: {
    backgroundColor: 'rgba(15,23,42,0.95)',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.15)',
    maxHeight: '80%',
    paddingBottom: 12,
  },
  menuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 12,
  },
  menuTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#e2e8f0',
  },
  menuCloseButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuLoader: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 28,
  },
  menuLoaderLabel: {
    color: '#94a3b8',
    fontSize: 13,
  },
  menuError: {
    paddingHorizontal: 20,
    paddingVertical: 18,
  },
  menuErrorText: {
    color: '#fda4af',
    fontSize: 13,
  },
  menuEmpty: {
    paddingHorizontal: 20,
    paddingVertical: 26,
    gap: 6,
  },
  menuEmptyTitle: {
    color: '#e2e8f0',
    fontSize: 16,
    fontWeight: '600',
  },
  menuEmptyBody: {
    color: '#94a3b8',
    fontSize: 13,
    lineHeight: 20,
  },
  menuItems: {
    paddingHorizontal: 10,
    paddingBottom: 12,
    gap: 6,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: 'rgba(15,23,42,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.12)',
  },
  menuItemTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingRight: 2,
  },
  menuItemTitleIcon: {
    width: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
    flexShrink: 0,
  },
  menuItemIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(56,189,248,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuItemContent: {
    flex: 1,
    paddingRight: 4,
  },
  menuItemPreview: {
    width: 72,
    height: 52,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.55)',
    backgroundColor: 'rgba(15,23,42,0.8)',
    marginLeft: 8,
    alignSelf: 'flex-start',
    marginTop: 1,
  },
  menuItemPreviewImage: {
    width: '100%',
    height: '100%',
  },
  menuItemPreviewFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15,23,42,0.8)',
  },
  menuItemTitle: {
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 14,
    flexShrink: 1,
    maxWidth: '84%',
  },
  menuItemSubtitle: {
    marginTop: 1,
    color: '#94a3b8',
    fontSize: 12,
  },
  menuItemPreviewTextGroup: {
    marginTop: 1,
    gap: 1,
  },
  menuItemPreviewLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 4,
  },
  menuItemPreviewLineIcon: {
    marginTop: 2,
    flexShrink: 0,
  },
  menuItemPreviewUserText: {
    color: '#64748b',
    fontSize: 11,
    flex: 1,
  },
  menuItemPreviewAssistantText: {
    color: '#cbd5e1',
    fontSize: 11,
    flex: 1,
  },
  menuItemSubtitleItalic: {
    fontStyle: 'italic',
  },
  menuItemMeta: {
    marginTop: 1,
    color: '#64748b',
    fontSize: 11,
  },
  menuItemMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 1,
  },
  pendingLabel: {
    fontSize: 10,
    color: '#fbbf24',
    fontWeight: '600',
  },
  runningLabel: {
    fontSize: 10,
    color: '#34d399',
    fontWeight: '600',
  },
  activeIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    width: 18,
    height: 18,
    justifyContent: 'center',
  },
  activeDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#34d399',
  },
  activeDot1: {},
  activeDot2: {},
  activeDot3: {},
  chatModalContainer: {
    flex: 1,
    backgroundColor: '#0b1224',
  },
  chatOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#0b1224',
    paddingTop: ANDROID_STATUS_BAR_HEIGHT,
    zIndex: 9999,
  },
  chatWarmupHost: {
    position: 'absolute',
    left: -9999,
    top: -9999,
    width: 1,
    height: 1,
    opacity: 0.01,
  },
  chatSafeArea: {
    flex: 1,
    backgroundColor: '#0b1224',
    paddingTop: ANDROID_STATUS_BAR_HEIGHT,
  },
  chatHeader: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(56,189,248,0.15)',
  },
  chatBackButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chatBackLabel: {
    color: '#e2e8f0',
    fontSize: 14,
  },
  chatTitle: {
    flex: 1,
    textAlign: 'center',
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 15,
    paddingHorizontal: 16,
  },
  chatHeaderSpacer: {
    width: 60,
  },
  chatContent: {
    flex: 1,
  },
  chatLoader: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#020617',
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 10,
    overflow: 'hidden',
  },
  loaderBackground: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#020617',
  },
  loaderGrid: {
    ...StyleSheet.absoluteFillObject,
  },
  loaderContent: {
    alignItems: 'center',
    gap: 20,
    zIndex: 1,
  },
  loaderLogoBox: {
    width: 64,
    height: 64,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#3b82f6',
    shadowOpacity: 0.3,
    shadowRadius: 25,
    shadowOffset: { width: 0, height: 10 },
    elevation: 10,
  },
  loaderLogo: {
    width: 36,
    height: 36,
    tintColor: '#ffffff',
  },
  loaderProgressTrack: {
    width: 192,
    height: 4,
    borderRadius: 9999,
    backgroundColor: 'rgba(51, 65, 85, 0.6)',
    overflow: 'hidden',
  },
  loaderProgressAnimated: {
    height: '100%',
    borderRadius: 9999,
    overflow: 'hidden',
  },
  loaderProgressBar: {
    width: '100%',
    height: '100%',
  },
  chatWebView: {
    flex: 1,
    backgroundColor: '#0b1224',
  },
  assistantFabWrapper: {
    position: 'absolute',
    right: 24,
    bottom: Platform.select({ ios: 32, android: 28 }),
    zIndex: 400,
  },
  assistantFabTouchable: {
    shadowColor: '#2563eb',
    shadowOpacity: 0.45,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 10,
  },
  assistantFabAnimated: {
    borderRadius: 28,
  },
  assistantFabGradient: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 3,
  },
  assistantFabInner: {
    width: '100%',
    height: '100%',
    borderRadius: 24,
    backgroundColor: 'rgba(2, 6, 23, 0.96)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  assistantFabLogo: {
    width: 30,
    height: 30,
    borderRadius: 15,
    tintColor: '#ffffff',
  },
  assistantFabGradientTablet: {
    width: 64,
    height: 64,
    borderRadius: 32,
  },
  assistantFabInnerTablet: {
    borderRadius: 28,
  },
  assistantFabLogoTablet: {
    width: 36,
    height: 36,
    borderRadius: 18,
  },
  // Search styles
  searchContainer: {
    paddingHorizontal: 0,
    paddingBottom: 12,
  },
  searchInputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15,23,42,0.75)',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.12)',
    paddingHorizontal: 16,
    height: 46,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    color: '#f8fafc',
    fontSize: 14,
    paddingVertical: 0,
    letterSpacing: 0,
    fontWeight: '600',
  },
  searchClearButton: {
    padding: 4,
    marginLeft: 4,
  },
  searchSpinner: {
    marginLeft: 8,
  },
  searchResultsLabel: {
    color: '#94a3b8',
    fontSize: 12,
    marginBottom: 8,
    paddingHorizontal: 2,
  },
  // Stop All Confirmation Dialog
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(2, 12, 32, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  devicePickerContainer: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.5)',
    padding: 20,
    maxWidth: 360,
    width: '100%',
    maxHeight: '70%',
  },
  devicePickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  devicePickerTitle: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700',
  },
  devicePickerList: {
    maxHeight: 320,
  },
  devicePickerListContent: {
    gap: 10,
    paddingBottom: 4,
  },
  deviceSwipeRow: {
    position: 'relative',
    borderRadius: 12,
    overflow: 'hidden',
  },
  deviceSwipeAction: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: DEVICE_SWIPE_ACTION_WIDTH,
    backgroundColor: 'rgba(239, 68, 68, 0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceSwipeDeleteButton: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  deviceSwipeDeleteText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 12,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  deviceSwipeContent: {
    flex: 1,
  },
  devicePickerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.4)',
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
  },
  devicePickerItemDisabled: {
    opacity: 0.6,
  },
  devicePickerItemText: {
    flex: 1,
    marginRight: 10,
  },
  devicePickerItemTitle: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '600',
  },
  devicePickerItemSubtitle: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 2,
  },
  devicePickerEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 20,
  },
  devicePickerEmptyText: {
    color: '#94a3b8',
    fontSize: 13,
    textAlign: 'center',
  },
  confirmDialog: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.5)',
    padding: 24,
    maxWidth: 360,
    width: '100%',
  },
  confirmDialogTitle: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
  },
  confirmDialogMessage: {
    color: '#94a3b8',
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 20,
  },
  confirmDialogActions: {
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'flex-end',
  },
  confirmDialogCancelButton: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.6)',
    backgroundColor: 'rgba(30, 41, 59, 0.5)',
  },
  confirmDialogCancelText: {
    color: '#cbd5e1',
    fontSize: 14,
    fontWeight: '500',
  },
  confirmDialogConfirmButton: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.5)',
    backgroundColor: 'rgba(248, 113, 113, 0.15)',
    minWidth: 140,
    alignItems: 'center',
  },
  confirmDialogConfirmText: {
    color: '#fca5a5',
    fontSize: 14,
    fontWeight: '600',
  },
  confirmDialogButtonDisabled: {
    opacity: 0.6,
  },
  // Approval Dialog
  approvalDialogContainer: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.5)',
    maxWidth: 400,
    width: '100%',
    maxHeight: '70%',
  },
  approvalDialogHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(71, 85, 105, 0.4)',
  },
  approvalDialogTitle: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '700',
  },
  approvalEmptyState: {
    padding: 32,
    alignItems: 'center',
  },
  approvalEmptyText: {
    color: '#94a3b8',
    fontSize: 14,
  },
  approvalList: {
    maxHeight: 280,
  },
  approvalListContent: {
    paddingVertical: 8,
  },
  approvalItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 20,
    gap: 12,
  },
  approvalItemIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(251, 191, 36, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  approvalItemContent: {
    flex: 1,
    gap: 2,
  },
  approvalItemTitle: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '500',
  },
  approvalItemSubtitle: {
    color: '#64748b',
    fontSize: 12,
  },
  approvalPagination: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(71, 85, 105, 0.4)',
  },
  approvalPaginationLabel: {
    color: '#64748b',
    fontSize: 12,
  },
  approvalPaginationControls: {
    flexDirection: 'row',
    gap: 8,
  },
  approvalPaginationButton: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.6)',
    backgroundColor: 'rgba(30, 41, 59, 0.5)',
  },
  approvalPaginationButtonDisabled: {
    opacity: 0.5,
  },
  approvalPaginationButtonText: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '500',
  },
  approvalPaginationButtonTextDisabled: {
    color: '#475569',
  },
  approvalHint: {
    color: '#64748b',
    fontSize: 11,
    textAlign: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  // Anywhere Access Setup Dialog
  anywhereAccessOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  anywhereAccessContainer: {
    backgroundColor: '#0f172a',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.2)',
    width: '100%',
    maxWidth: 480,
    height: '80%',
    maxHeight: 600,
    overflow: 'hidden',
  },
  anywhereAccessHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(71, 85, 105, 0.4)',
  },
  anywhereAccessHeaderContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  anywhereAccessHeaderText: {
    flex: 1,
  },
  anywhereAccessTitle: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '700',
  },
  anywhereAccessSubtitle: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 2,
  },
  anywhereAccessFooter: {
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderTopWidth: 1,
    borderTopColor: 'rgba(71, 85, 105, 0.4)',
    backgroundColor: '#0f172a',
  },
  anywhereAccessRetryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: 'rgba(14, 165, 233, 0.25)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.5)',
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  twoFactorScrollView: {
    flex: 1,
  },
  twoFactorContent: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 12,
    gap: 14,
  },
  twoFactorInstructions: {
    color: '#cbd5e1',
    fontSize: 14,
    lineHeight: 20,
  },
  screenshotContainer: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.4)',
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    overflow: 'hidden',
  },
  screenshotImage: {
    width: '100%',
    height: 180,
  },
  desktopUnreachableIconContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
  },
  setupStepsList: {
    gap: 12,
    marginTop: 4,
  },
  setupStep: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  setupStepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.4)',
    color: '#f59e0b',
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 22,
    overflow: 'hidden',
  },
  setupStepText: {
    flex: 1,
    color: '#cbd5e1',
    fontSize: 14,
    lineHeight: 20,
  },
  twoFactorLoadingContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 24,
  },
  twoFactorLoadingText: {
    color: '#94a3b8',
    fontSize: 13,
  },
  twoFactorInputGroup: {
    gap: 8,
  },
  pinInputContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  pinInputBox: {
    width: 44,
    height: 52,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.5)',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinInputDigit: {
    color: '#f8fafc',
    fontSize: 24,
    fontWeight: '600',
  },
  hiddenPinInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    zIndex: 1,
  },
  twoFactorLabel: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '600',
  },
  twoFactorInput: {
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.5)',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    color: '#f8fafc',
    fontSize: 14,
  },
  twoFactorHint: {
    color: '#64748b',
    fontSize: 11,
    marginTop: 4,
  },
  twoFactorErrorContainer: {
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.4)',
    borderRadius: 12,
    padding: 12,
  },
  twoFactorErrorText: {
    color: '#fca5a5',
    fontSize: 13,
  },
  twoFactorButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
  },
  twoFactorVerifyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(14, 165, 233, 0.25)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.5)',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minWidth: 120,
  },
  twoFactorVerifyButtonText: {
    color: '#e0f2fe',
    fontSize: 13,
    fontWeight: '600',
  },
  twoFactorButtonDisabled: {
    opacity: 0.6,
  },
  twoFactorResendButton: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  twoFactorResendButtonText: {
    color: '#cbd5e1',
    fontSize: 13,
    fontWeight: '600',
  },
  twoFactorResendButtonTextDisabled: {
    opacity: 0.6,
  },
  // New sleeker 2FA styles (matching RemoteTwoFactorPage)
  anywhereAccessHeaderBlue: {
    borderBottomWidth: 0,
    paddingBottom: 0,
  },
  anywhereAccessTitleBlue: {
    color: '#e0f2fe',
  },
  anywhereAccessSubtitleBlue: {
    color: 'rgba(147, 197, 253, 0.7)',
  },
  shieldIconContainer: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(59, 130, 246, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  twoFactorLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  twoFactorLabelBlue: {
    color: 'rgba(147, 197, 253, 0.7)',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.5,
  },
  twoFactorResendLink: {
    color: 'rgba(147, 197, 253, 0.8)',
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 2,
  },
  twoFactorCodeInput: {
    backgroundColor: 'rgba(2, 6, 23, 0.8)',
    borderWidth: 1,
    borderColor: 'rgba(96, 165, 250, 0.4)',
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
    color: '#e0f2fe',
    fontSize: 24,
    fontWeight: '600',
    textAlign: 'center',
    letterSpacing: 12,
  },
  twoFactorDeviceInput: {
    backgroundColor: 'rgba(2, 6, 23, 0.6)',
    borderWidth: 1,
    borderColor: 'rgba(96, 165, 250, 0.3)',
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    color: '#bfdbfe',
    fontSize: 14,
  },
  twoFactorHintBlue: {
    color: 'rgba(147, 197, 253, 0.6)',
    fontSize: 11,
    marginTop: 6,
  },
  twoFactorGradientButton: {
    borderRadius: 16,
    overflow: 'hidden',
    marginTop: 8,
    shadowColor: '#3b82f6',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.4,
    shadowRadius: 20,
    elevation: 8,
  },
  twoFactorGradientInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 20,
  },
  twoFactorGradientButtonText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  twoFactorFooterHint: {
    color: 'rgba(147, 197, 253, 0.6)',
    fontSize: 11,
    textAlign: 'center',
    marginTop: 8,
  },
  twoFactorRetryButton: {
    marginTop: 16,
    paddingVertical: 12,
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  twoFactorRetryButtonText: {
    color: '#60a5fa',
    fontSize: 14,
    fontWeight: '500',
    textDecorationLine: 'underline',
  },
  biometricOverlay: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  biometricOverlayAbsolute: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 2000,
    elevation: 2000,
  },
  biometricCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 24,
    paddingHorizontal: 24,
    paddingVertical: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.2)',
  },
  biometricTitle: {
    color: '#e2e8f0',
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 0.3,
    textAlign: 'center',
  },
  biometricSubtitle: {
    color: 'rgba(148, 163, 184, 0.9)',
    fontSize: 13,
    marginTop: 8,
    textAlign: 'center',
  },
  biometricError: {
    color: 'rgba(248, 113, 113, 0.9)',
    fontSize: 12,
    marginTop: 10,
    textAlign: 'center',
  },
  biometricButton: {
    marginTop: 20,
    backgroundColor: '#38bdf8',
    borderRadius: 999,
    paddingHorizontal: 24,
    paddingVertical: 12,
    minWidth: 200,
    alignItems: 'center',
  },
  biometricButtonText: {
    color: '#0a1628',
    fontSize: 14,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
});
