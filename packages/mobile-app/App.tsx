import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScrollView as ScrollViewType } from 'react-native';
import {
    ActivityIndicator,
    Alert,
    Animated,
    AppState,
    Dimensions,
    Easing,
    Image,
    InteractionManager,
    NativeModules,
    PixelRatio,
    Platform,
    StatusBar as RNStatusBar,
    SafeAreaView,
    Text,
    TextInput,
    View,
    useWindowDimensions
} from 'react-native';
import {
    ActiveSessionSnapshot,
    type BuilderShortcutKey,
    type ComputerMetricsSnapshot,
    type ComputerMetricsToolResult,
    HOME_PERSONALIZATION_SESSION_ID,
    type Provider,
    type RootAgentContextId,
    buildRootAgentSession,
    providerDisplayLabel
} from '@aglit-ai/types';
import Constants from 'expo-constants';
import { useFonts } from 'expo-font';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import {
    Cpu,
    HardDrive,
    Server,
} from 'lucide-react-native';

import { type MobileAnalyticsParams, initMobileAnalytics, trackMobileEvent } from './analytics';
import {
    type PendingFacebookBrowserOAuthState,
    type PendingGoogleBrowserOAuthState,
    type PendingXOAuthRequest,
    parseFacebookOAuthDeepLink,
    parseGoogleOAuthDeepLink,
    parseXOAuthDeepLink,
} from './auth/mobileOAuth';
import { MobileChatOverlayPanel } from './components/chat/MobileChatOverlayPanel';
import { LogoBadge } from './components/common/LogoBadge';
import { MobileDialogs } from './components/dialogs/MobileDialogs';
import { SocialBrandIconMobile } from './components/icons/SocialBrandIconMobile';
import { VoiceBarsIcon } from './components/icons/VoiceBarsIcon';
import { MOBILE_MYRA_PERSONALIZATION_AGENT_ID } from './components/home/mobilePersonalizationRefresh';
import { MobileAppShell } from './components/layout/MobileAppShell';
import { MobileLoginPage } from './components/pages/MobileLoginPage';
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
import { useAnywhereAccessDialogEntry } from './hooks/useAnywhereAccessDialogEntry';
import { useAnywhereAccessDialogHandlers } from './hooks/useAnywhereAccessDialogHandlers';
import { useAnywhereAccessVerification } from './hooks/useAnywhereAccessVerification';
import { useChatOverlayState } from './hooks/useChatOverlayState';
import { useAuthSession } from './hooks/core/useAuthSession';
import { useIntervalRotation } from './hooks/useIntervalRotation';
import { useMobileAccountActions } from './hooks/useMobileAccountActions';
import { useMobileActiveSessionControls } from './hooks/useMobileActiveSessionControls';
import { useMobileAgentsAndChats } from './hooks/useMobileAgentsAndChats';
import { useMobileBiometricGate } from './hooks/useMobileBiometricGate';
import { useMobileBuildShortcuts } from './hooks/useMobileBuildShortcuts';
import { useMobileChatActivation } from './hooks/useMobileChatActivation';
import { useMobileChatHtmlPrefetch } from './hooks/useMobileChatHtmlPrefetch';
import { useMobileChatLandingSelection } from './hooks/useMobileChatLandingSelection';
import { useMobileChatOpeners } from './hooks/useMobileChatOpeners';
import { useMobileChatSearchNavigation } from './hooks/useMobileChatSearchNavigation';
import { useMobileChatWebViewBridge } from './hooks/useMobileChatWebViewBridge';
import { useMobileComputerMetrics } from './hooks/useMobileComputerMetrics';
import { useMobileDeepLinkNotifications } from './hooks/useMobileDeepLinkNotifications';
import { useMobileHomeLayout } from './hooks/useMobileHomeLayout';
import { useMobileHomeResources } from './hooks/useMobileHomeResources';
import { useHomeResourcesScope } from './hooks/useHomeResourcesScope';
import { useMobileHomeTaskRunner } from './hooks/useMobileHomeTaskRunner';
import { useMobileProviderSettings } from './hooks/useMobileProviderSettings';
import { useMobileRemoteAuthTransport } from './hooks/useMobileRemoteAuthTransport';
import { useMobileRemoteDevicePickerHandlers } from './hooks/useMobileRemoteDevicePickerHandlers';
import { useMobileRemoteDevices } from './hooks/useMobileRemoteDevices';
import { useMobileRemoteSessionDeviceActions } from './hooks/useMobileRemoteSessionDeviceActions';
import { useAccountSettingsDrawerStore } from './hooks/dialogs/useAccountSettingsDrawerStore';
import { useAnywhereAccessDialogStore } from './hooks/dialogs/useAnywhereAccessDialogStore';
import { useApprovalsDialogStore } from './hooks/dialogs/useApprovalsDialogStore';
import { useChatLandingPickerDialogStore } from './hooks/dialogs/useChatLandingPickerDialogStore';
import { useChatHistoryDrawerStore } from './hooks/dialogs/useChatHistoryDrawerStore';
import { useInfoWebDialogStore } from './hooks/dialogs/useInfoWebDialogStore';
import { useRemoteDevicePickerDialogStore } from './hooks/dialogs/useRemoteDevicePickerDialogStore';
import { useStopAllConfirmDialogStore } from './hooks/dialogs/useStopAllConfirmDialogStore';
import { useHomePageLifecycle } from './hooks/pages/useHomePageLifecycle';
import { useHomePageStore } from './hooks/pages/useHomePageStore';
import { useLoginPageStore } from './hooks/pages/useLoginPageStore';
import { useNewChatPageStore } from './hooks/pages/useNewChatPageStore';
import { useUserSettingsActions } from './hooks/settings/useUserSettingsActions';
import { useHomeResourceState } from './hooks/state/useHomeResourceState';
import { useMobileToolExecutors } from './hooks/useMobileToolExecutors';
import { useMobileWorkspaceAndDevicePicker } from './hooks/useMobileWorkspaceAndDevicePicker';
import { useNewChatPage } from './hooks/useNewChatPage';
import { useTypedTranslation } from './i18n';
import {
    buildHomeScopeValueForChatLandingAglit,
    firstNonEmptyString,
    formatRelativeTime,
    formatToolExecutionCount,
    formatMetricBytes,
    formatMetricPercent,
    parseCompositeAgentId,
    resolveConversationToolExecutionCount,
    resolveAgentTarget,
    stripPastedTags,
    toTrimmedString,
} from './lib/mobileAppHelpers';
import {
    normalizeSessionAssetPathForMobile,
    isProtectedSessionAssetUrl,
    isRenderableRecentPreviewFramePath,
    resolveChatLandingSuggestionImageUrl,
    resolveConversationPreviewFramePath,
    resolveConversationPreviewParts,
    resolveSessionAssetAgentIdFromUrl,
    toAbsoluteUrl,
    toMobileSessionPreviewUrl,
    truncatePreviewDebugText,
} from './lib/mobilePreviewHelpers';
import {
    DEFAULT_TEXT_CHAT_MODE,
    DEFAULT_VOICE_CHAT_MODE,
    type DeepLinkTarget,
    buildQuickLaunchUrl,
    parseDeepLink,
} from './links/mobileDeepLinks';
import {
    type PushRegistration,
    registerDeviceWithBackend as registerDeviceWithBackendWithContext,
    registerForPushNotificationsAsync as registerForPushNotificationsAsyncWithContext,
    requestCameraPermission,
    requestMicrophonePermission,
} from './notifications/mobilePushRegistration';
import {
    API_BASE_URL,
    APP_DOMAIN,
    CHAT_HOST_URL,
    CONNECTION_LOST,
    DESKTOP_UNREACHABLE,
    DEVICE_SETUP_REQUIRED,
    FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS,
    FACEBOOK_NATIVE_STATE_MARKER,
    GOOGLE_NATIVE_OAUTH_STATE_TTL_MS,
    GOOGLE_NATIVE_STATE_MARKER,
    MAX_RECONNECT_ATTEMPTS,
    RECONNECT_BACKOFF_MS,
    REMOTE_ACCESS_API_URL,
    REMOTE_CREDENTIAL_RESET_REASONS,
    TWO_FACTOR_REQUEST_TIMEOUT_MS,
    X_NATIVE_CALLBACK_URL,
    X_OAUTH_REQUEST_TTL_MS,
    getMobileWebAppUrl,
    getRemoteSessionErrorReason,
    isDesktopUnreachableError,
    isEncryptionKeyMismatchError,
    isRemoteSessionSetupRequiredError,
} from './config/mobileRuntimeConfig';
import type {
    ActiveChatTarget,
    AgentSummary,
    AuthPayload,
    MobileChatLandingFeedResponse,
    MobileHomeReferencesResponse,
    MobileHomeWidgetsResponse,
    MobileManagedSource,
    TaskSummary,
} from './types/mobileApp';
import {
    type RemoteDesktopDevice,
    type RemoteSessionRecord,
    hasStoredRemoteSessionForDevice,
    pickPreferredRemoteDesktopDeviceId,
} from './remote-access/deviceSessionSelection';
import { useAnywhereAccessStore } from './stores/anywhere-access-store';
import { useMobileChatHistoryStateStore } from './stores/mobile-chat-history-state-store';
import { useMobileHomeRefreshStore } from './stores/mobile-home-refresh-store';
import { useMobileMainSectionStore } from './stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from './stores/mobile-nav-drawer-store';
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

const APP_VERSION =
  Constants.expoConfig?.version ||
  ((Constants.manifest2?.extra as { expoClient?: { version?: string } } | undefined)?.expoClient
    ?.version ??
    '0.1.0');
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
  const domain = APP_DOMAIN;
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

const SLIDE_OVER_ANIMATION_DURATION_MS = 240;
const CHAT_WARM_OPEN_TIMEOUT_MS = 8000;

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

  const {
    agents,
    setAgents,
    agentsLoading,
    setAgentsLoading,
    agentsError,
    setAgentsError,
    availableHomeReferences,
    setAvailableHomeReferences,
    selectedHomeScopeValue,
    setSelectedHomeScopeValue,
    hasLoadedHomeScopePreferenceRef,
    hasLoadedChatLandingWorkspacePreferenceRef,
    chats,
    setChats,
    chatsLoading,
    setChatsLoading,
    chatsError,
    setChatsError,
    totalChatCount,
    setTotalChatCount,
    chatFetchLimit,
    setChatFetchLimit,
    isLoadingMoreChats,
    setIsLoadingMoreChats,
    chatFetchInFlightRef,
    tasks,
    setTasks,
    tasksLoading,
    setTasksLoading,
    runningTaskId,
    setRunningTaskId,
    homeWidgets,
    setHomeWidgets,
    homeWidgetsLoading,
    setHomeWidgetsLoading,
    homeWidgetsRefreshInFlightRef,
  } = useHomeResourceState({
    defaultHomeScopeValue: HOME_RESOURCE_SCOPE_ALL_VALUE,
    defaultChatFetchLimit: CHAT_FETCH_LIMIT,
  });
  const resetChatPage = useMobileChatHistoryStateStore(state => state.resetChatPage);
  const [mainScrollEnabled, setMainScrollEnabled] = useState(true);
  const ignoreSuggestionPressUntilRef = useRef(0);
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
  const [activeRemoteDeviceId, setActiveRemoteDeviceId] = useState<string | null>(null);
  const activeRemoteDeviceIdRef = useRef<string | null>(null);
  const pinnedRemoteDeviceIdRef = useRef<string | null>(null);
  const twoFactorTargetDeviceIdRef = useRef<string | null>(null);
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
  // Active sessions state for real-time status indicators
  const [activeSessions, setActiveSessions] = useState<Map<string, ActiveSessionSnapshot>>(
    new Map()
  );
  const sseAbortControllerRef = useRef<AbortController | null>(null);
  const sseRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNavDrawer = useMobileNavDrawerStore(state => state.showNavDrawer);
  const setShowNavDrawer = useMobileNavDrawerStore(state => state.setShowNavDrawer);
  const homeRefreshing = useMobileHomeRefreshStore(state => state.refreshing);
  const runHomeRefresh = useMobileHomeRefreshStore(state => state.runRefresh);
  const clearHomeRefreshState = useMobileHomeRefreshStore(state => state.clearRefreshState);
  const selectedMainSection = useMobileMainSectionStore(state => state.selectedMainSection);
  const [activeChat, setActiveChat] = useState<ActiveChatTarget | null>(null);
  const [warmingChatTarget, setWarmingChatTarget] = useState<ActiveChatTarget | null>(null);
  const [mountedChatTarget, setMountedChatTarget] = useState<ActiveChatTarget | null>(null);
  const [chatReady, setChatReady] = useState(false);
  const [appLifecycleState, setAppLifecycleState] = useState(AppState.currentState);
  const [loadedChatTargetKey, setLoadedChatTargetKey] = useState<string | null>(null);
  const [chatLandingDraft, setChatLandingDraft] = useState('');
  const [chatLandingSubmitting, setChatLandingSubmitting] = useState(false);
  const [infoModal, setInfoModal] = useState<{ title: string; url: string } | null>(null);
  const [agentsPage, setAgentsPage] = useState(0);

  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isClearingSessionData, setIsClearingSessionData] = useState(false);
  const [isEmergencyKillInFlight, setIsEmergencyKillInFlight] = useState(false);
  const [selectedChatLandingAglitId, setSelectedChatLandingAglitId] = useState(
    DEFAULT_CHAT_LANDING_AGLIT_ID
  );
  const hasUserSelectedChatLandingAglitRef = useRef(false);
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
    activeRemoteDeviceId,
    fetchComputerMetricsSnapshot,
  });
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
    chatWarmOpenTimeoutMs: CHAT_WARM_OPEN_TIMEOUT_MS,
    chatOpenFallbackDelayMs: CHAT_OPEN_FALLBACK_DELAY_MS,
    rootAgentId: ROOT_AGENT_ID,
    buildRootAgentSession,
    resolveAgentTarget,
    logAppEvent,
    setMountedChatTarget,
    setWarmingChatTarget,
    setActiveChat,
  });

  const { renderedChatTarget, renderedChatTargetKey, chatSource, webViewBridgeScript, closeChatModal } =
    useChatOverlayState({
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    hasSession,
    chatReady,
    activeRemoteDeviceId,
    accessTokenVersion,
    accessTokenRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    clientInstanceIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    userEmail,
    loadedChatTargetKey,
    remoteSessionCookieResetKey,
    openBuilderChat,
    setChatReady,
    setActiveChat,
    setWarmingChatTarget,
    warmChatOpenTimeoutRef,
    mainScrollViewRef,
    clearRefreshState: clearHomeRefreshState,
    setIsRestoringSession,
    setAgentsLoading,
    setChatsLoading,
    requestMicrophonePermission,
    requestCameraPermission,
    logAppEvent,
  });

  const {
    clearAuthState,
    handleAccountDeleted,
    handleSignIn,
    handleFacebookSignIn,
    handleAppleSignIn,
    handleXSignIn,
  } = useAuthSession({
    accessTokenRef,
    setAccessTokenVersion,
    refreshTimeoutRef,
    refreshTokenRef,
    accessExpiryRef,
    csrfTokenRef,
    cancelPendingChatSchedule,
    pendingChatTargetRef,
    refreshInFlightRef,
    setUserEmail,
    setAgentsError,
    setChatsError,
    setAgents,
    setChats,
    setTasks,
    closeChatModal,
    setInfoModal,
    setChatLandingDraft,
    hasUserSelectedChatLandingAglitRef,
    setAgentsPage,
    setAuthError,
    setHasSession,
    setIsRestoringSession,
    setIsSigningIn,
    setIsAppleAuthAvailable,
    oauthProviderRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    sharedKeychainModule: SharedKeychainModule,
    buildAuthHeaders,
    fetchWithRetry,
    userEmail,
    refreshAccessTokenRef,
    mountedChatTarget,
    accessTokenVersion,
    chatWebViewRef,
    clientInstanceIdRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    setRemoteSessionByDevice,
    activeRemoteDeviceIdRef,
    setActiveRemoteDeviceId,
    webViewAuthVersionRef,
    webViewUserEmailRef,
    setWebViewReloadKey,
    setAppLifecycleState,
    setChatReady,
    refreshAccessTokenSafely,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    pendingXOAuthRequestRef,
    logAppEvent,
  });
  const { chatHtmlContent, chatHtmlTargetKey, prefetchChatHtml } = useMobileChatHtmlPrefetch({
    hasSession,
    activeChat,
    accessTokenVersion,
    activeRemoteDeviceId,
    buildAuthHeaders,
    fetchWithRetry,
    defaultFetchRetryAttempts: DEFAULT_FETCH_RETRY_ATTEMPTS,
    defaultFetchRetryDelayMs: DEFAULT_FETCH_RETRY_DELAY_MS,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    setMountedChatTarget,
    setLoadedChatTargetKey,
  });

  const { openAccountDrawer, closeAccountDrawer, handleAccountSignOut, deleteAccount } =
    useMobileAccountActions({
      clearAuthState,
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
      setHomeWidgets,
      setHomeWidgetsLoading,
      homeWidgetsRefreshInFlightRef,
      loadAgents,
      resolveAgentTarget,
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

  const { confirmClearSessionData, confirmDeleteAccount } = useUserSettingsActions({
    hasSession,
    isClearingSessionData,
    setIsClearingSessionData,
    t,
    deleteAccount,
    executeChatTool,
    cancelPendingChatSchedule,
    closeChatModal,
    setChats,
    setTotalChatCount,
    setChatFetchLimit,
    setActiveChat,
    chatFetchLimitDefault: CHAT_FETCH_LIMIT,
  });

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
    tasksLoading,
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
    chats,
    totalChatCount,
    loadChats,
    chatFetchLimit,
  });

  const {
    hasActiveSessions,
    pendingApprovals,
    hasPendingApprovals,
    handleStopAllSessions,
    confirmEmergencyKillSwitch,
  } = useMobileActiveSessionControls({
    activeSessions,
    logAppEvent,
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
    mobileMyraPersonalizationAgentId: MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
    homePersonalizationSessionId: HOME_PERSONALIZATION_SESSION_ID,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons: REMOTE_CREDENTIAL_RESET_REASONS,
    resetRemoteAccessCredentials,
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
  const { displayedAgents, homeTasks, scopedHomeWidgets, chatLandingSortedTasks } =
    useHomeResourcesScope({
      availableHomeReferences,
      selectedHomeScopeValue,
      setSelectedHomeScopeValue,
      agents,
      tasks,
      homeWidgets,
      selectedChatLandingAglit,
      selectedChatLandingAgentId,
      buildHomeScopeValueForChatLandingAglit,
      rootAgentId: ROOT_AGENT_ID,
      allScopeValue: HOME_RESOURCE_SCOPE_ALL_VALUE,
    });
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

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
    void loadRemoteDevices();
  }, [hasSession, accessTokenVersion, loadRemoteDevices]);

  const anywhereAccessRuntime = {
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
    forceNewChallengeRef,
    reconnectAttemptRef,
    reconnectTimeoutRef,
    hadValidSessionRef,
    setShowAnywhereAccessDialog,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    setAgentsError,
    setChatsError,
    setWebViewReloadKey,
    logAppEvent,
  };

  const { requestTwoFactorChallenge, verifyTwoFactorCode } = useAnywhereAccessVerification({
    hasSession,
    agentsError,
    chatsError,
    desktopUnreachable: DESKTOP_UNREACHABLE,
    connectionLost: CONNECTION_LOST,
    accessTokenRef,
    buildAuthHeaders,
    clientInstanceIdRef,
    clientInstanceStorageKey: CLIENT_INSTANCE_STORAGE_KEY,
    generateNonce,
    twoFactorTargetDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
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
    setRemoteDevices,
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
    twoFactorChallenge,
    twoFactorCode,
    twoFactorDeviceLabel,
    runtime: anywhereAccessRuntime,
  });

  const { handleWebViewMessage } = useMobileChatWebViewBridge({
    chatWebViewRef,
    renderedChatTargetKey,
    notificationsEnabled,
    authRepairInProgressRef,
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
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey,
    setChatReady,
    setActiveChat,
    normalizeAgentIdForMatch,
    setNotificationsEnabled,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
    connectionLost: CONNECTION_LOST,
    maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS,
    reconnectBackoffMs: RECONNECT_BACKOFF_MS,
    runtime: anywhereAccessRuntime,
  });

  const { homeBuildShortcuts } = useMobileBuildShortcuts({
    t,
    logAppEvent,
    queueActiveChat,
    createRootAgentChatTarget,
    rootAgentContextIds: ROOT_AGENT_CONTEXT_IDS,
    primaryBuildShortcutKeys: PRIMARY_BUILD_SHORTCUT_KEYS,
  });

  const {
    devicePickerDevices,
    linkedDeviceIds,
    canSwitchComputers,
    currentComputerName,
    hasPersistentComputerFooter,
    chatLandingPickerSections,
    chatLandingTopBarLogoUri,
    chatLandingTopBarLogoSource,
    handleSelectChatLandingAglit,
    openWorkspaceComputerPicker,
  } = useMobileWorkspaceAndDevicePicker({
    remoteDevices,
    remoteSessionByDevice,
    activeRemoteDeviceId,
    hasSession,
    chatLandingAglitSections,
    chatLandingAglitOptions,
    selectedChatLandingAglit,
    chatLandingPreviewImageHeaders,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    hasUserSelectedChatLandingAglitRef,
    setSelectedChatLandingAglitId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
  });
  const agentsSectionTitle = t('home.agentsSection.title');
  const { deleteRemoteDevice, tryReuseServerSessionForDevice } =
    useMobileRemoteSessionDeviceActions({
      accessTokenRef,
      buildAuthHeaders,
      t,
      logAppEvent,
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
      logAppEvent,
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
    t,
    chats,
  });
  const {
    chatLandingDisplayedSuggestionItems,
    appendChatLandingSuggestionBatch,
    chatLandingPageBackgroundSource,
    chatLandingPageBackgroundKey,
    chatLandingPageBackgroundMediaType,
    chatLandingPageBackgroundVideoUri,
    chatLandingPageBackgroundLoading,
    chatLandingActiveBackgroundDetails,
    chatLandingPrimaryMusicPreview,
    chatLandingMusicPreviews,
    hasActiveChatLandingPersonalizationRun,
    handleShuffleChatLandingSuggestions,
    handlePersonalizeChatLandingSuggestions,
  } = useNewChatPage({
    chatLandingFeedTaskItems,
    chatLandingSortedTasks,
    resolveChatLandingRenderableAssetUrl,
    runTaskFromHome,
    t,
    chatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    selectedChatLandingAglit,
    handleSubmitChatLanding,
    selectedChatLandingAgentExamplePhrases,
    selectedChatLandingAgentId,
    maxAgentExamplePhraseRailItems: MAX_AGENT_EXAMPLE_PHRASE_RAIL_ITEMS,
    maxRailExamplePhraseChars: MAX_RAIL_EXAMPLE_PHRASE_CHARS,
    chatLandingMobilePhotos,
    chatLandingUseWorkspaceTaskRailOnly,
    loadMoreChatLandingMobilePhotos,
    hasSession,
    mobileHomeBackgroundRotateIntervalMs: MOBILE_HOME_BACKGROUND_ROTATE_INTERVAL_MS,
    chatLandingPreviewImageHeaders,
    fetchChatPreviewDataUrl,
    resolveChatLandingProtectedAssetCacheKey,
    isProtectedSessionAssetUrl,
    activeSessions,
    chatLandingRefreshingSuggestions,
    setChatLandingRefreshingSuggestions,
    setChatLandingPersonalizeDialogOpen,
    executeTaskTool,
    hasLoadedChatLandingWorkspacePreferenceRef,
    chatLandingAglitOptions,
    selectedChatLandingAglitId,
    preferredChatLandingAglitId,
    hasUserSelectedChatLandingAglitRef,
    setSelectedChatLandingAglitId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    chatLandingPersonalizationWasRunningRef,
    loadChatLandingFeed,
  });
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

  useLoginPageStore({
    styles,
    t,
    auth: {
      authError,
      isSigningIn,
      isAppleAuthAvailable,
    },
    actions: {
      handleSignIn,
      handleXSignIn,
      handleFacebookSignIn,
      handleAppleSignIn,
      handleTermsPress,
      handlePrivacyPress,
    },
    desktopRequirementCopy: DESKTOP_REQUIREMENT_COPY,
    logoBadge: <LogoBadge variant="hero" />,
  });

  useNewChatPageStore({
    layout: {
      styles,
      sectionMaxWidth,
      windowHeight,
      themeStyles: chatLandingThemeStyles,
    },
    copy: {
      titleLabel: chatLandingTitleLabel,
      description: chatLandingDescription,
      selectedAgentName: selectedChatLandingAgentName,
      composerPlaceholder: chatLandingComposerPlaceholder,
    },
    workspaceAgent: {
      canCycle: canCycleWorkspaceAgents,
      cycle: cycleWorkspaceAgent,
    },
    composer: {
      draft: chatLandingDraft,
      setDraft: setChatLandingDraft,
      submitting: chatLandingSubmitting,
      openAgent: openChatLandingAgent,
      submit: handleSubmitChatLanding,
    },
    suggestions: {
      items: chatLandingDisplayedSuggestionItems,
      primaryMusicPreview: chatLandingPrimaryMusicPreview,
      musicPreviews: chatLandingMusicPreviews,
      previewImageHeaders: chatLandingPreviewImageHeaders,
      ignoreSuggestionPressUntilRef,
      setMainScrollEnabled,
      appendBatch: appendChatLandingSuggestionBatch,
      useWorkspaceTaskRailOnly: chatLandingUseWorkspaceTaskRailOnly,
      refreshing: chatLandingRefreshingSuggestions,
      hasPersonalizationRun: hasActiveChatLandingPersonalizationRun,
      personalizeDialogOpen: chatLandingPersonalizeDialogOpen,
      setPersonalizeDialogOpen: setChatLandingPersonalizeDialogOpen,
      shuffle: handleShuffleChatLandingSuggestions,
      personalize: handlePersonalizeChatLandingSuggestions,
    },
    desktopStatus: {
      t,
      agentsError,
      chatsError,
      openTwoFactorDialogForDevice,
      connectionLost: CONNECTION_LOST,
      deviceSetupRequired: DEVICE_SETUP_REQUIRED,
      desktopUnreachable: DESKTOP_UNREACHABLE,
    },
    computerFooter: {
      hasPersistentComputerFooter,
      currentComputerName,
      canSwitchComputers,
      openWorkspaceComputerPicker,
    },
    voiceBarsIcon: VoiceBarsIcon,
  });

  useHomePageStore({
    layout: {
      styles,
      sectionMaxWidth,
      widgetCardWidth,
      taskCardWidth,
      agentPageWidth,
      agentCardWidth,
      buildCardSize,
      agentsPagerRef,
    },
    desktopStatus: {
      t,
      agentsError,
      chatsError,
      agentsLoading,
      openTwoFactorDialogForDevice,
      connectionLost: CONNECTION_LOST,
      deviceSetupRequired: DEVICE_SETUP_REQUIRED,
      desktopUnreachable: DESKTOP_UNREACHABLE,
    },
    resources: {
      scopedHomeWidgets,
      homeWidgetsLoading,
      homeTasks,
      displayedAgents,
      agentPages,
      agentsSectionTitle,
      homeBuildShortcuts,
    },
    actions: {
      handleOpenHomeWidgetLink,
      handleAgentsPagerMomentumEnd,
      openAgentChat,
    },
    computerFooter: {
      hasPersistentComputerFooter,
      currentComputerName,
      canSwitchComputers,
      openWorkspaceComputerPicker,
    },
    voiceBarsIcon: VoiceBarsIcon,
  });

  useHomePageLifecycle({
    hasSession,
    isRestoringSession,
    activeChat,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    chatFetchLimit,
    chatFetchLimitDefault: CHAT_FETCH_LIMIT,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    setAgents,
    setChats,
    setTasks,
    setAvailableHomeReferences,
    setHomeWidgets,
    setAgentsPage,
    setTotalChatCount,
    setChatFetchLimit,
    resetChatPage,
    setIsRestoringSession,
    setAgentsLoading,
    setChatsLoading,
    logAppEvent,
  });

  useChatHistoryDrawerStore({
    drawer: {
      showNavDrawer,
      closeNavDrawer,
      windowWidth,
      isTablet,
      styles,
      selectedMainSection,
      handleSelectMainSection,
    },
    chatData: {
      chatsLoading,
      chatsError,
      chats,
      totalChatCount,
      chatFetchLimit,
      chatFetchInFlightRef,
      isLoadingMoreChats,
      chatPageSize: CHAT_PAGE_SIZE,
      chatFetchStep: CHAT_FETCH_STEP,
      chatFetchLimitDefault: CHAT_FETCH_LIMIT,
      loadChats,
      logAppEvent,
      accessTokenVersion,
      remoteSessionCookieResetKey,
      activeRemoteDeviceId,
    },
    search: {
      t,
      handleSearchChange,
      clearSearch,
      activeSessions,
      openConversationChat,
      openTwoFactorDialogForDevice,
      DEVICE_SETUP_REQUIRED,
      DESKTOP_UNREACHABLE,
      CONNECTION_LOST,
    },
    preview: {
      isRenderableRecentPreviewFramePath,
      toMobileSessionPreviewUrl,
      fetchChatPreviewDataUrl,
      resolveConversationPreviewFramePath,
      resolveConversationPreviewParts,
      previewDebug,
    },
    formatters: {
      stripPastedTags,
      firstNonEmptyString,
      formatToolExecutionCount,
      resolveConversationToolExecutionCount,
      formatRelativeTime,
    },
  });

  useAccountSettingsDrawerStore({
    shell: {
      closeAccountDrawer,
      windowWidth,
      isTablet,
      styles,
      t,
      userEmail,
    },
    social: {
      handleSocialLinkPress,
      SocialBrandIconMobile,
    },
    providers: {
      providerSettingsLoading,
      providerSettingsError,
      selectedProvider,
      providerIcons: PROVIDER_ICONS,
      providerOptions: PROVIDER_OPTIONS,
      providerDisplayLabel,
      showProviderDropdown,
      setShowProviderDropdown,
      handleProviderSelect,
      modelName,
      chatModels,
      showModelDropdown,
      setShowModelDropdown,
      handleModelSelect,
      showVisionProviderSettings: SHOW_VISION_PROVIDER_SETTINGS,
      visionProvider,
      aglitRouteTargets,
      showVisionProviderDropdown,
      setShowVisionProviderDropdown,
      handleVisionProviderSelect,
      visionModelName,
      visionModels,
      showVisionModelDropdown,
      setShowVisionModelDropdown,
      handleVisionModelSelect,
      handleAglitRouteTargetToggle,
    },
    metrics: {
      computerMetricsLoading,
      computerMetrics,
      computerMetricCards,
      isEmergencyKillInFlight,
      confirmEmergencyKillSwitch,
    },
    shortcuts: {
      showProviderShortcuts: SHOW_PROVIDER_SHORTCUTS,
      shortcutAgents,
      buildQuickLaunchUrl,
      DEFAULT_VOICE_CHAT_MODE,
      DEFAULT_TEXT_CHAT_MODE,
      VoiceBarsIcon,
      openShortcutUrl,
    },
    languageAndAccount: {
      showLanguageDropdown,
      setShowLanguageDropdown,
      languagePreference,
      handleLanguageChange,
      isClearingSessionData,
      confirmClearSessionData,
      isDeletingAccount,
      confirmDeleteAccount,
      handleAccountSignOut,
    },
  });

  useInfoWebDialogStore({
    infoModal,
    styles,
    t,
    renderChatLoadingScreen,
    setInfoModal,
  });

  useChatLandingPickerDialogStore({
    styles,
    sections: chatLandingPickerSections,
    selectedId: selectedChatLandingAglit.id,
    devices: devicePickerDevices,
    remoteDevicesLoading,
    activeDeviceId: activeRemoteDeviceId,
    linkedDeviceIds,
    currentComputerName,
    refresh: refreshChatLandingAglits,
    selectWorkspace: handleSelectChatLandingAglit,
    selectDevice: handleDevicePickerPress,
  });

  useStopAllConfirmDialogStore({
    styles,
    t,
    confirm: handleStopAllSessions,
  });

  useRemoteDevicePickerDialogStore({
    styles,
    devices: devicePickerDevices,
    remoteDevicesLoading,
    linkedDeviceIds,
    onPressDevice: handleDevicePickerPress,
    onDeleteDevice: handleDevicePickerDelete,
  });

  useApprovalsDialogStore({
    styles,
    t,
    pendingApprovals,
    openApproval: approval => {
      void handleOpenApproval(approval);
    },
  });

  useAnywhereAccessDialogStore({
    styles,
    t,
    visible: showAnywhereAccessDialog,
    agentsError,
    chatsError,
    requestChallenge: requestTwoFactorChallenge,
    verifyCode: verifyTwoFactorCode,
    onClose: handleCloseAnywhereAccessDialog,
    onRetry: handleRetryAnywhereAccessDialog,
    onReconnect: handleReconnectAnywhereAccessDialog,
    pinInputRefs,
    desktopUnreachableError: DESKTOP_UNREACHABLE,
    connectionLostError: CONNECTION_LOST,
  });

  const mainPageContent = selectedMainSection === 'chat' ? <MobileNewChatPage /> : <MobileHomePage />;
  const dialogs = <MobileDialogs />;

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
          refreshing={homeRefreshing}
          onRefresh={runHomeRefresh}
          topBarLogoSource={chatLandingTopBarLogoSource}
          topBarLogoUsesWorkspaceIcon={Boolean(chatLandingTopBarLogoUri)}
          topBarSpacer={<View style={styles.topBarSpacer} />}
          unauthenticatedContent={<MobileLoginPage />}
          mainPageContent={mainPageContent}
          dialogs={dialogs}
        />
      </SafeAreaView>
      <MobileChatOverlayPanel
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
        closeChatModal={closeChatModal}
        handleWebViewMessage={handleWebViewMessage}
        handleTransientWebViewError={handleTransientWebViewError}
        setLoadedChatTargetKey={setLoadedChatTargetKey}
        setChatReady={setChatReady}
        webViewRetryTimeoutRef={webViewRetryTimeoutRef}
        chatTransitionStartedAtRef={chatTransitionStartedAtRef}
        renderChatLoadingScreen={renderChatLoadingScreen}
      />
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
