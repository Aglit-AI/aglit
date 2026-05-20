import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScrollView as ScrollViewType } from 'react-native';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  InteractionManager,
  Platform,
  SafeAreaView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import { HOME_PERSONALIZATION_SESSION_ID, buildRootAgentSession } from '@aglit-ai/types';
import { useFonts } from 'expo-font';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';

import { type MobileAnalyticsParams, initMobileAnalytics, trackMobileEvent } from './analytics';
import {
  type PendingFacebookBrowserOAuthState,
  type PendingGoogleBrowserOAuthState,
  type PendingXOAuthRequest,
} from './auth/mobileOAuth';
import { MobileChatOverlayPanel } from './components/chat/MobileChatOverlayPanel';
import { MobileRemoteSurfaceOverlay } from './components/chat/MobileRemoteSurfaceOverlay';
import { MobileAccountSettingsDrawer } from './components/dialogs/MobileAccountSettingsDrawer';
import { MobileAnywhereAccessDialog } from './components/dialogs/MobileAnywhereAccessDialog';
import { MobileApprovalsDialog } from './components/dialogs/MobileApprovalsDialog';
import { MobileChatHistoryDrawer } from './components/dialogs/MobileChatHistoryDrawer';
import { MobileChatLandingPickerDialog } from './components/dialogs/MobileChatLandingPickerDialog';
import { MobileInfoWebDialog } from './components/dialogs/MobileInfoWebDialog';
import { MobileRemoteDevicePickerDialog } from './components/dialogs/MobileRemoteDevicePickerDialog';
import { MobileStopAllConfirmDialog } from './components/dialogs/MobileStopAllConfirmDialog';
import { MOBILE_MYRA_PERSONALIZATION_AGENT_ID } from './components/home/mobilePersonalizationRefresh';
import { MobileAppShell } from './components/layout/MobileAppShell';
import { MobileHomePage } from './components/pages/MobileHomePage';
import { MobileLoginPage } from './components/pages/MobileLoginPage';
import { MobileNewChatPage } from './components/pages/MobileNewChatPage';
import { MobileBiometricGate } from './components/security/MobileBiometricGate';
import {
  ACTIVE_REMOTE_DEVICE_STORAGE_KEY,
  AGENTS_PER_ROW,
  ANDROID_STATUS_BAR_HEIGHT,
  APP_VERSION,
  BUILDER_AGENT_IDS,
  CHAT_FETCH_LIMIT,
  CHAT_FETCH_STEP,
  CHAT_LANDING_SUGGESTION_CARD_GAP,
  CHAT_LANDING_SUGGESTION_CARD_HEIGHT,
  CHAT_LANDING_SUGGESTION_CARD_WIDTH,
  CHAT_LANDING_SUGGESTION_LOOP_COPY_COUNT,
  CHAT_LANDING_SUGGESTION_SCROLL_SPEED_PX_PER_SECOND,
  CHAT_LANDING_SUGGESTION_TALL_CARD_HEIGHT,
  CHAT_LANDING_SUGGESTION_TALL_CARD_WIDTH,
  CHAT_OPEN_FALLBACK_DELAY_MS,
  CHAT_PAGE_SIZE,
  CHAT_WARM_OPEN_TIMEOUT_MS,
  CLIENT_INSTANCE_STORAGE_KEY,
  CSRF_TOKEN_STORAGE_KEY,
  DEFAULT_CHAT_LANDING_AGLIT_ID,
  DEFAULT_REMOTE_WORKSPACE_ID,
  DESKTOP_BODY_FONT_FAMILY,
  DESKTOP_CHAT_TITLE_FONT_FAMILY,
  DESKTOP_TITLE_FONT_FAMILY,
  DEVICE_SWIPE_ACTION_WIDTH,
  ENCRYPTION_KEYS_STORAGE_KEY,
  HOME_RESOURCE_SCOPE_ALL_VALUE,
  MAX_AGENT_EXAMPLE_PHRASE_RAIL_ITEMS,
  MAX_RAIL_EXAMPLE_PHRASE_CHARS,
  MOBILE_HOME_BACKGROUND_ROTATE_INTERVAL_MS,
  OAUTH_PROVIDER_STORAGE_KEY,
  PRIMARY_BUILD_SHORTCUT_KEYS,
  PUBLIC_SESSION_ID_STORAGE_KEY,
  PUSH_TOKEN_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_MAP_STORAGE_KEY,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  ROOT_AGENT_CONTEXT_IDS,
  ROOT_AGENT_ID,
  ROOT_AGENT_NAME,
  SIGNING_KEYS_STORAGE_KEY,
  SLIDE_OVER_ANIMATION_DURATION_MS,
  SharedKeychainModule,
  USER_EMAIL_STORAGE_KEY,
  X_OAUTH_REQUEST_STORAGE_KEY,
  inferSigningAlgorithm,
  registerDeviceWithBackend,
} from './config/mobileAppConstants';
import {
  API_BASE_URL,
  APP_HOST_URL,
  CONNECTION_LOST,
  DESKTOP_UNREACHABLE,
  DEVICE_SETUP_REQUIRED,
  REMOTE_ACCESS_API_URL,
  REMOTE_CREDENTIAL_RESET_REASONS,
  X_NATIVE_CALLBACK_URL,
  getMobileWebAppUrl,
  getRemoteSessionErrorReason,
  isDesktopUnreachableError,
  isEncryptionKeyMismatchError,
  isRemoteSessionSetupRequiredError,
} from './config/mobileRuntimeConfig';
import {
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
import {
  DEFAULT_FETCH_RETRY_ATTEMPTS,
  DEFAULT_FETCH_RETRY_DELAY_MS,
  fetchWithRetry,
} from './hooks/core/fetchWithRetry';
import { useAuthSession } from './hooks/core/useAuthSession';
import { useHomePageLifecycle } from './hooks/pages/useHomePageLifecycle';
import { useHomePageState } from './hooks/pages/useHomePageState';
import { useLoginPageState } from './hooks/pages/useLoginPageState';
import { useNewChatPageState } from './hooks/pages/useNewChatPageState';
import { useUserSettingsActions } from './hooks/settings/useUserSettingsActions';
import { useHomeResourceState } from './hooks/state/useHomeResourceState';
import { useActiveSessionsStream } from './hooks/useActiveSessionsStream';
import { useAnywhereAccessBridge } from './hooks/useAnywhereAccessBridge';
import { useAnywhereAccessDialogEntry } from './hooks/useAnywhereAccessDialogEntry';
import { useAnywhereAccessDialogHandlers } from './hooks/useAnywhereAccessDialogHandlers';
import { useAnywhereAccessRuntimeState } from './hooks/useAnywhereAccessRuntimeState';
import { useChatLandingComposerPlaceholder } from './hooks/useChatLandingComposerPlaceholder';
import { useChatLandingThemeStyles } from './hooks/useChatLandingThemeStyles';
import { useChatOverlayState } from './hooks/useChatOverlayState';
import { useHomePreferences } from './hooks/useHomePreferences';
import { useHomeResourcesScope } from './hooks/useHomeResourcesScope';
import { useMobileAccountActions } from './hooks/useMobileAccountActions';
import { useMobileAccountLinks } from './hooks/useMobileAccountLinks';
import { useMobileActiveSessionControls } from './hooks/useMobileActiveSessionControls';
import { useMobileAgentsAndChats } from './hooks/useMobileAgentsAndChats';
import { useMobileBiometricGate } from './hooks/useMobileBiometricGate';
import { useMobileBuildShortcuts } from './hooks/useMobileBuildShortcuts';
import { useMobileChatActivation } from './hooks/useMobileChatActivation';
import { useMobileChatHtmlPrefetch } from './hooks/useMobileChatHtmlPrefetch';
import { useMobileChatLandingPickerEffects } from './hooks/useMobileChatLandingPickerEffects';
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
import { useMobileRemoteSurfaceOverlayState } from './hooks/useMobileRemoteSurfaceOverlayState';
import { useMobileToolExecutors } from './hooks/useMobileToolExecutors';
import { useMobileWebViewRecovery } from './hooks/useMobileWebViewRecovery';
import { useMobileWorkspaceAndDevicePicker } from './hooks/useMobileWorkspaceAndDevicePicker';
import { useNewChatPage } from './hooks/useNewChatPage';
import { usePreviewAssets } from './hooks/usePreviewAssets';
import { usePushNotifications } from './hooks/usePushNotifications';
import { useRemoteSessionState } from './hooks/useRemoteSessionState';
import { useTypedTranslation } from './i18n';
import {
  buildHomeScopeValueForChatLandingAglit,
  firstNonEmptyString,
  parseCompositeAgentId,
  resolveAgentTarget,
  toTrimmedString,
} from './lib/mobileAppHelpers';
import {
  isProtectedSessionAssetUrl,
  resolveConversationPreviewFramePath,
  resolveConversationPreviewParts,
  toAbsoluteUrl,
  truncatePreviewDebugText,
} from './lib/mobilePreviewHelpers';
import {
  buildCanonicalRemoteDeviceViewPath,
  buildCanonicalRemoteWorkspaceSurfacePath,
  getMobileRemoteSurfacePathOverride,
  parseMobileRemoteSurfaceNavigationTarget,
} from './lib/mobileRemoteRoutes';
import {
  MOBILE_SPOOF_STATE_STORAGE_KEY,
  isAglitEmployeeEmail,
  normalizeMobileSpoofState,
  normalizeSpoofEmail,
} from './lib/mobileSpoofing';
import { createMobilePublicApiClient } from './lib/publicApiClient';
import { DEFAULT_TEXT_CHAT_MODE, type DeepLinkTarget } from './links/mobileDeepLinks';
import {
  normalizeAgentIdForMatch,
  shouldInterceptWebBackNavigation,
} from './links/mobileWebNavigation';
import { configureMobileNotificationSetup } from './notifications/mobileNotificationSetup';
import {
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
import { useMobileAccountDrawerStore } from './stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from './stores/mobile-account-settings-drawer-store';
import { useMobileChatHistoryStateStore } from './stores/mobile-chat-history-state-store';
import { useMobileHomeRefreshStore } from './stores/mobile-home-refresh-store';
import { useMobileInfoWebDialogStore } from './stores/mobile-info-web-dialog-store';
import { useMobileMainSectionStore } from './stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from './stores/mobile-nav-drawer-store';
import { useMobileRemoteAuthStore } from './stores/mobile-remote-auth-store';
import { useMobileRemoteSelectionStore } from './stores/mobile-remote-selection-store';
import { mobileAppStyles as styles } from './styles/mobileAppStyles';
import type {
  ActiveChatTarget,
  ActiveRemoteSurfaceTarget,
  AuthPayload,
  CompanyRoleRecord,
  MobileChatLandingFeedResponse,
  MobileHomeReferencesResponse,
  MobileManagedSource,
  TaskSummary,
} from './types/mobileApp';

configureMobileNotificationSetup();

const accessibleCompanyRolesCacheByUser = new Map<string, CompanyRoleRecord[]>();
const accessibleCompanyRolesRequestByUser = new Map<string, Promise<CompanyRoleRecord[]>>();

type MobileRgbColor = {
  r: number;
  g: number;
  b: number;
};

type MobileHslColor = {
  h: number;
  s: number;
  l: number;
};

const DARK_CHAT_LANDING_SURFACE: MobileRgbColor = { r: 2, g: 6, b: 23 };

const clampColorUnit = (value: number): number => Math.max(0, Math.min(1, value));
const clampColorByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

const parseMobileHexColor = (value: string | undefined): MobileRgbColor | null => {
  if (!value) {
    return null;
  }
  const normalized = value.trim().replace(/^#/, '');
  const expanded =
    normalized.length === 3
      ? normalized
          .split('')
          .map(channel => `${channel}${channel}`)
          .join('')
      : normalized;
  if (!/^[0-9a-f]{6}$/i.test(expanded)) {
    return null;
  }
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
  };
};

const mobileRgbToHex = (value: MobileRgbColor): string =>
  `#${[value.r, value.g, value.b]
    .map(channel => clampColorByte(channel).toString(16).padStart(2, '0'))
    .join('')}`;

const mobileRgbToHsl = (value: MobileRgbColor): MobileHslColor => {
  const r = clampColorUnit(value.r / 255);
  const g = clampColorUnit(value.g / 255);
  const b = clampColorUnit(value.b / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r) {
      h = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
    } else if (max === g) {
      h = ((b - r) / delta + 2) / 6;
    } else {
      h = ((r - g) / delta + 4) / 6;
    }
  }
  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h, s, l };
};

const mobileHslToRgb = (value: MobileHslColor): MobileRgbColor => {
  const h = ((value.h % 1) + 1) % 1;
  const s = clampColorUnit(value.s);
  const l = clampColorUnit(value.l);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hueToRgb = (t: number): number => {
    let local = t;
    if (local < 0) {
      local += 1;
    }
    if (local > 1) {
      local -= 1;
    }
    if (local < 1 / 6) {
      return p + (q - p) * 6 * local;
    }
    if (local < 1 / 2) {
      return q;
    }
    if (local < 2 / 3) {
      return p + (q - p) * (2 / 3 - local) * 6;
    }
    return p;
  };
  return {
    r: hueToRgb(h + 1 / 3) * 255,
    g: hueToRgb(h) * 255,
    b: hueToRgb(h - 1 / 3) * 255,
  };
};

const fitMobileColorForDarkSurface = (
  value: string,
  options: { minLightness: number; maxLightness: number }
): string => {
  const rgb = parseMobileHexColor(value);
  if (!rgb) {
    return value;
  }
  const hsl = mobileRgbToHsl(rgb);
  return mobileRgbToHex(
    mobileHslToRgb({
      h: hsl.h,
      s: clampColorUnit(Math.max(hsl.s * 0.9, hsl.s > 0.08 ? 0.34 : 0)),
      l: Math.min(Math.max(hsl.l, options.minLightness), options.maxLightness),
    })
  );
};

const getRelativeColorLuminance = (value: MobileRgbColor): number => {
  const channel = (component: number): number => {
    const normalized = clampColorUnit(component / 255);
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  return channel(value.r) * 0.2126 + channel(value.g) * 0.7152 + channel(value.b) * 0.0722;
};

const hasReadableContrastOnDarkLanding = (value: string | undefined): boolean => {
  const rgb = parseMobileHexColor(value);
  if (!rgb) {
    return false;
  }
  const foreground = getRelativeColorLuminance(rgb);
  const background = getRelativeColorLuminance(DARK_CHAT_LANDING_SURFACE);
  const contrast = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  return contrast >= 4.5;
};

const toEmailLocalPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');

const getTaskSequenceAgentId = (task: TaskSummary): string | null => {
  const sequenceTool = (task as any)?.sequence?.tool;
  const args = sequenceTool?.config?.arguments;
  return args && typeof args.agent_id === 'string' && args.agent_id.trim().length > 0
    ? args.agent_id.trim()
    : null;
};

const getTaskAssociatedAgentId = (task: TaskSummary): string | null => {
  const record = task as any;
  const directAgentId =
    typeof record.agentId === 'string' && record.agentId.trim().length > 0
      ? record.agentId.trim()
      : typeof record.agent_id === 'string' && record.agent_id.trim().length > 0
        ? record.agent_id.trim()
        : null;
  return directAgentId ?? getTaskSequenceAgentId(task);
};

const matchesTaskAgentId = (selectedAgentId: string, taskAgentId: string): boolean => {
  const normalizedSelectedAgentId = selectedAgentId.trim();
  const normalizedTaskAgentId = taskAgentId.trim();
  if (!normalizedSelectedAgentId || !normalizedTaskAgentId) {
    return false;
  }
  if (normalizedSelectedAgentId === normalizedTaskAgentId) {
    return true;
  }
  return (
    parseCompositeAgentId(normalizedSelectedAgentId).agentId ===
    parseCompositeAgentId(normalizedTaskAgentId).agentId
  );
};

const isTaskAssociatedWithAgent = (task: TaskSummary, selectedAgentId: string): boolean => {
  const taskAgentId = getTaskAssociatedAgentId(task);
  return taskAgentId ? matchesTaskAgentId(selectedAgentId, taskAgentId) : false;
};

const collectEmailTriggerMailboxes = (
  task: TaskSummary,
  selectedAgentId: string,
  selectedAgentName: string
): string[] => {
  if ((task as any)?.systemTaskKey === 'default-email-router') {
    return [];
  }
  const taskAgentId = getTaskAssociatedAgentId(task);
  if (taskAgentId && !matchesTaskAgentId(selectedAgentId, taskAgentId)) {
    return [];
  }
  const triggers = Array.isArray((task as any)?.trigger) ? ((task as any).trigger as any[]) : [];
  const agentLocalPart = toEmailLocalPart(selectedAgentName);
  return triggers
    .flatMap(trigger => {
      if (!trigger || typeof trigger !== 'object' || trigger.type !== 'email') {
        return [];
      }
      const mailbox =
        typeof trigger.mailbox === 'string' && trigger.mailbox.trim().length > 0
          ? trigger.mailbox.trim()
          : null;
      const fallbackTo =
        typeof trigger.to === 'string' && trigger.to.trim().length > 0 ? trigger.to.trim() : null;
      return mailbox ? [mailbox] : fallbackTo ? [fallbackTo] : [];
    })
    .filter(Boolean)
    .sort((left, right) => {
      const leftMatchesAgent = left.toLowerCase().startsWith(`${agentLocalPart}@`);
      const rightMatchesAgent = right.toLowerCase().startsWith(`${agentLocalPart}@`);
      return Number(rightMatchesAgent) - Number(leftMatchesAgent);
    });
};

const collectDeviceAgentEmailMailboxes = (
  devices: RemoteDesktopDevice[],
  activeDeviceId: string | null | undefined,
  selectedAgentId: string
): string[] => {
  const normalizedActiveDeviceId = typeof activeDeviceId === 'string' ? activeDeviceId.trim() : '';
  const candidateDevices = normalizedActiveDeviceId
    ? devices.filter(device => device.deviceId === normalizedActiveDeviceId)
    : devices;

  return candidateDevices.flatMap(device =>
    (device.agentEmailBoxes ?? []).flatMap(box => {
      const boxAgentId = typeof box.agentId === 'string' ? box.agentId.trim() : '';
      if (boxAgentId && !matchesTaskAgentId(selectedAgentId, boxAgentId)) {
        return [];
      }
      const emailAlias =
        typeof box.emailAlias === 'string' && box.emailAlias.trim().length > 0
          ? box.emailAlias.trim()
          : null;
      const actualEmail =
        typeof box.actualEmail === 'string' && box.actualEmail.trim().length > 0
          ? box.actualEmail.trim()
          : null;
      return emailAlias ? [emailAlias] : actualEmail ? [actualEmail] : [];
    })
  );
};

function AppContent(): React.JSX.Element {
  const { t } = useTypedTranslation();
  const accessTokenRef = useRef<string | null>(null);
  const [accessTokenVersion, setAccessTokenVersion] = useState(0);
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const oauthProviderRef = useRef<'google' | 'apple' | 'facebook' | 'x' | 'email'>('google');
  const publicSessionIdRef = useRef<string | null>(null);
  const csrfTokenRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const refreshAccessTokenRef = useRef<(() => Promise<void> | void) | undefined>(undefined);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const pendingChatTargetRef = useRef<ActiveChatTarget | null>(null);
  const selectedChatLandingAgentIdRef = useRef<string | null>(null);
  const selectedWorkspaceIdRef = useRef<string | null>(null);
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
  const closeChatModalRef = useRef<(() => void) | null>(null);
  const repairRemoteSessionAuth = useCallback(async (reason?: string): Promise<boolean> => {
    const repair = useAnywhereAccessStore.getState().dialogBindings.repairSessionAuth;
    if (typeof repair !== 'function') {
      return false;
    }
    return repair(reason);
  }, []);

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
  } = useHomeResourceState({
    defaultHomeScopeValue: HOME_RESOURCE_SCOPE_ALL_VALUE,
    defaultChatFetchLimit: CHAT_FETCH_LIMIT,
  });
  const resetChatPage = useMobileChatHistoryStateStore(state => state.resetChatPage);
  const setChatHistoryDrawerInputState = useMobileChatHistoryStateStore(
    state => state.setDrawerInputState
  );
  const [mainScrollEnabled, setMainScrollEnabled] = useState(true);
  const ignoreSuggestionPressUntilRef = useRef(0);
  const previewDebug = useCallback(
    (_message: string, _details?: Record<string, unknown>) => {},
    []
  );
  const { isBiometricUnlocked, isBiometricChecking, biometricError, requestBiometricUnlock } =
    useMobileBiometricGate({
      hasSession,
      isRestoringSession,
      t,
    });

  const anywhereAccess = useAnywhereAccessRuntimeState();
  const { forceNewChallengeRef, hadValidSessionRef, reconnectAttemptRef, reconnectTimeoutRef } =
    anywhereAccess;
  const remoteSessionTokenRef = useRef<string | null>(null);
  const remoteSessionIdRef = useRef<string | null>(null);
  const remoteSessionByDeviceRef = useRef<Record<string, RemoteSessionRecord>>({});
  const [remoteSessionByDevice, setRemoteSessionByDevice] = useState<
    Record<string, RemoteSessionRecord>
  >({});
  const remoteDevicesRef = useRef<RemoteDesktopDevice[]>([]);
  const activeRemoteDeviceId = useMobileRemoteSelectionStore(state => state.selectedDeviceId);
  const setActiveRemoteDeviceId = useMobileRemoteSelectionStore(state => state.setSelectedDeviceId);
  const activeRemoteDeviceIdRef = useRef<string | null>(null);
  const pinnedRemoteDeviceIdRef = useRef<string | null>(null);
  const twoFactorTargetDeviceIdRef = useRef<string | null>(null);
  const suppressAutoTwoFactorDialogRef = useRef(false);
  const clientInstanceIdRef = useRef<string | null>(null);
  const clearAuthStateRef = useRef<(message?: string) => Promise<void>>(async () => {});
  const spoofTokenRef = useRef<string | null>(null);
  const [spoofEmail, setSpoofEmail] = useState<string | null>(null);
  const [spoofEmailInput, setSpoofEmailInput] = useState('');

  const showNavDrawer = useMobileNavDrawerStore(state => state.showNavDrawer);
  const setShowNavDrawer = useMobileNavDrawerStore(state => state.setShowNavDrawer);
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const setInfoModal = useMobileInfoWebDialogStore(state => state.setInfoModal);
  const homeRefreshing = useMobileHomeRefreshStore(state => state.refreshing);
  const runHomeRefresh = useMobileHomeRefreshStore(state => state.runRefresh);
  const clearHomeRefreshState = useMobileHomeRefreshStore(state => state.clearRefreshState);
  const selectedMainSection = useMobileMainSectionStore(state => state.selectedMainSection);
  const [activeChat, setActiveChat] = useState<ActiveChatTarget | null>(null);
  const [warmingChatTarget, setWarmingChatTarget] = useState<ActiveChatTarget | null>(null);
  const [mountedChatTarget, setMountedChatTarget] = useState<ActiveChatTarget | null>(null);
  const [chatReady, setChatReady] = useState(false);
  const [activeRemoteSurface, setActiveRemoteSurface] = useState<ActiveRemoteSurfaceTarget | null>(
    null
  );
  const openRemoteOverlaySurfaceRef = useRef<
    | ((
        surface: 'computer' | 'terminal',
        requestedDeviceId?: string | null,
        options?: {
          workspaceId?: string | null;
          urlPath?: string | null;
        }
      ) => Promise<void>)
    | null
  >(null);
  const [remoteSurfaceReady, setRemoteSurfaceReady] = useState(false);
  const remoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.remoteAuthBootstrapReady
  );
  const setRemoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.setRemoteAuthBootstrapReady
  );
  const hasActiveRemoteSessionContext = useMobileRemoteAuthStore(
    state => state.hasActiveRemoteSessionContext
  );
  const setHasActiveRemoteSessionContext = useMobileRemoteAuthStore(
    state => state.setHasActiveRemoteSessionContext
  );
  const [appLifecycleState, setAppLifecycleState] = useState(AppState.currentState);
  const [loadedChatTargetKey, setLoadedChatTargetKey] = useState<string | null>(null);
  const [chatLandingDraft, setChatLandingDraft] = useState('');
  const [chatLandingSubmitting, setChatLandingSubmitting] = useState(false);
  const [agentsPage, setAgentsPage] = useState(0);
  const isAglitEmployee = isAglitEmployeeEmail(userEmail);

  const selectedWorkspaceId = useMobileRemoteSelectionStore(state => state.selectedWorkspaceId);
  const setSelectedWorkspaceId = useMobileRemoteSelectionStore(
    state => state.setSelectedWorkspaceId
  );
  const hasUserSelectedWorkspaceRef = useRef(false);
  const mainScrollViewRef = useRef<ScrollViewType | null>(null);
  const [webViewReloadKey, setWebViewReloadKey] = useState(0);
  const [remoteSurfaceWebViewReloadKey, setRemoteSurfaceWebViewReloadKey] = useState(0);
  const [remoteSessionCookieResetKey, setRemoteSessionCookieResetKey] = useState(0);
  const chatWebViewRef = useRef<any>(null);
  const remoteSurfaceWebViewRef = useRef<any>(null);
  const webViewAuthVersionRef = useRef(0);
  const webViewUserEmailRef = useRef<string | null>(null);
  const warmChatOpenTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatTransitionStartedAtRef = useRef<number | null>(null);
  const pendingRemoteOverlaySurfaceRef = useRef<{
    surface: 'computer' | 'terminal';
    requestedDeviceId?: string | null;
    workspaceId?: string | null;
    urlPath?: string | null;
    queuedAtMs: number;
  } | null>(null);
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

  const buildActorAuthHeadersForSpoofing = useCallback((): Record<string, string> => {
    const sessionId = publicSessionIdRef.current;
    const csrfToken = csrfTokenRef.current;
    if (sessionId && csrfToken) {
      const cookieParts = [`aglit_session_id=${encodeURIComponent(sessionId)}`];
      cookieParts.push(`aglit_csrf_token=${encodeURIComponent(csrfToken)}`);
      return {
        Cookie: cookieParts.join('; '),
        'X-AGLIT-CSRF': csrfToken,
      };
    }

    const token = accessTokenRef.current;
    if (token && token.length > 0) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      return {
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
    }

    return {};
  }, [accessTokenRef, csrfTokenRef, publicSessionIdRef]);

  const persistSpoofState = useCallback(
    async (
      nextState: {
        spoofToken: string;
        targetEmail: string;
        actorEmail?: string | null;
        expiresAt?: string | null;
      } | null
    ) => {
      if (nextState) {
        const normalizedTargetEmail = normalizeSpoofEmail(nextState.targetEmail);
        const normalizedActorEmail = normalizeSpoofEmail(nextState.actorEmail);
        if (!normalizedTargetEmail || !nextState.spoofToken.trim()) {
          throw new Error('Invalid spoof state');
        }
        const storedState = {
          spoofToken: nextState.spoofToken.trim(),
          targetEmail: normalizedTargetEmail,
          actorEmail: normalizedActorEmail,
          expiresAt: nextState.expiresAt ?? null,
          activatedAt: new Date().toISOString(),
        };
        await SecureStore.setItemAsync(MOBILE_SPOOF_STATE_STORAGE_KEY, JSON.stringify(storedState));
        spoofTokenRef.current = storedState.spoofToken;
        setSpoofEmail(storedState.targetEmail);
        setSpoofEmailInput(storedState.targetEmail);
      } else {
        await SecureStore.deleteItemAsync(MOBILE_SPOOF_STATE_STORAGE_KEY);
        spoofTokenRef.current = null;
        setSpoofEmail(null);
        setSpoofEmailInput('');
      }
      setAccessTokenVersion(version => version + 1);
      setWebViewReloadKey(version => version + 1);
    },
    [setAccessTokenVersion, setWebViewReloadKey]
  );

  const applySpoofing = useCallback(async () => {
    if (!hasSession || !isAglitEmployee) {
      return;
    }
    const normalized = normalizeSpoofEmail(spoofEmailInput);
    if (!normalized) {
      Alert.alert('Invalid email', 'Enter a valid email address to spoof.');
      return;
    }
    try {
      if (!publicSessionIdRef.current && !accessTokenRef.current) {
        const refreshFn = refreshAccessTokenRef.current;
        if (refreshFn) {
          await refreshFn();
        }
      }
      const actorHeaders = buildActorAuthHeadersForSpoofing();
      if (
        !actorHeaders.Authorization &&
        !actorHeaders['X-Aglit-Authorization'] &&
        !(actorHeaders.Cookie && actorHeaders['X-AGLIT-CSRF'])
      ) {
        throw new Error('Actor authentication expired. Sign in again and retry spoofing.');
      }
      const response = (await fetch(`${API_BASE_URL.replace(/\/$/, '')}/spoof/current`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...actorHeaders,
        },
        body: JSON.stringify({ targetEmail: normalized }),
      }).then(async res => ({
        ok: res.ok,
        status: res.status,
        body: (await res.json().catch(() => null)) as {
          success?: boolean;
          spoofToken?: string;
          expiresAt?: string | null;
          actor?: { email?: string };
          subject?: { email?: string };
          error?: string;
          message?: string;
        } | null,
      }))) as {
        ok: boolean;
        status: number;
        body: {
          success?: boolean;
          spoofToken?: string;
          expiresAt?: string | null;
          actor?: { email?: string };
          subject?: { email?: string };
          error?: string;
          message?: string;
        } | null;
      };
      const payload = response.body;
      if (!response.ok || !payload?.success || !payload.spoofToken || !payload.subject?.email) {
        throw new Error(
          payload?.error || payload?.message || `Failed to start spoofing (${response.status})`
        );
      }
      await persistSpoofState({
        spoofToken: payload.spoofToken,
        targetEmail: payload.subject.email,
        actorEmail: payload.actor?.email ?? userEmail,
        expiresAt: payload.expiresAt ?? null,
      });
    } catch (error) {
      Alert.alert(
        'Spoofing failed',
        error instanceof Error ? error.message : 'Failed to start spoofing.'
      );
    }
  }, [
    hasSession,
    isAglitEmployee,
    persistSpoofState,
    spoofEmailInput,
    userEmail,
    accessTokenRef,
    publicSessionIdRef,
    refreshAccessTokenRef,
    buildActorAuthHeadersForSpoofing,
  ]);

  const stopSpoofing = useCallback(async () => {
    try {
      if (spoofTokenRef.current) {
        await fetch(`${API_BASE_URL.replace(/\/$/, '')}/spoof/current`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${spoofTokenRef.current}`,
            'X-Aglit-Authorization': `Bearer ${spoofTokenRef.current}`,
          },
        });
      }
    } catch (error) {
      console.warn('[mobile-spoof] Failed to revoke spoof token:', error);
    } finally {
      await persistSpoofState(null);
    }
  }, [persistSpoofState]);

  useEffect(() => {
    let cancelled = false;
    const restoreSpoofing = async () => {
      const stored = await SecureStore.getItemAsync(MOBILE_SPOOF_STATE_STORAGE_KEY).catch(
        () => null
      );
      let parsedStored: unknown = null;
      if (stored) {
        try {
          parsedStored = JSON.parse(stored);
        } catch {
          parsedStored = null;
        }
      }
      const normalized = normalizeMobileSpoofState(parsedStored);
      if (cancelled) {
        return;
      }
      spoofTokenRef.current = normalized?.spoofToken ?? null;
      setSpoofEmail(normalized?.targetEmail ?? null);
      setSpoofEmailInput(normalized?.targetEmail ?? '');
    };
    void restoreSpoofing();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (hasSession || !spoofTokenRef.current) {
      return;
    }
    void persistSpoofState(null);
  }, [hasSession, persistSpoofState]);

  useEffect(() => {
    if (isAglitEmployee || !spoofEmail) {
      return;
    }
    void persistSpoofState(null);
  }, [isAglitEmployee, persistSpoofState, spoofEmail]);

  useEffect(() => {
    setAccountSettingsDrawerState({
      isAglitEmployee,
      spoofEmail,
      spoofEmailInput,
      setSpoofEmailInput,
      applySpoofing,
      stopSpoofing,
    });
  }, [
    applySpoofing,
    isAglitEmployee,
    setAccountSettingsDrawerState,
    spoofEmail,
    spoofEmailInput,
    stopSpoofing,
  ]);

  const renderChatLoadingScreen = useCallback(
    () => (
      <View style={styles.chatLoader} pointerEvents="none">
        <View style={styles.loaderBackground} />
        <View style={styles.loaderContent}>
          <Image source={require('./assets/icon-trimmed.png')} style={styles.loaderLogo} />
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

  const { notificationsEnabled, setNotificationsEnabled } = usePushNotifications({
    hasSession,
    userEmail,
    accessTokenVersion,
    accessTokenRef,
    encryptionKeysRef,
    pushTokenStorageKey: PUSH_TOKEN_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    apiBaseUrl: API_BASE_URL,
    appVersion: APP_VERSION,
  });

  const { handleTransientWebViewError, webViewRetryTimeoutRef } = useMobileWebViewRecovery({
    activeChat,
    chatWebViewRef,
    windowWidth,
    windowHeight,
    setWebViewReloadKey,
  });
  const {
    handleTransientWebViewError: handleRemoteSurfaceTransientWebViewError,
    webViewRetryTimeoutRef: remoteSurfaceWebViewRetryTimeoutRef,
  } = useMobileWebViewRecovery({
    activeChat: activeChat ?? (activeRemoteSurface as ActiveChatTarget | null),
    chatWebViewRef: remoteSurfaceWebViewRef,
    windowWidth,
    windowHeight,
    setWebViewReloadKey: setRemoteSurfaceWebViewReloadKey,
  });

  const {
    resetRemoteAccessCredentials,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
    syncRemoteSessionMapForActiveDevice,
  } = useRemoteSessionState({
    activeRemoteDeviceIdRef,
    setActiveRemoteDeviceId,
    remoteSessionByDeviceRef,
    setRemoteSessionByDevice,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    setRemoteSessionCookieResetKey,
    setWebViewReloadKey,
    chatWebViewRef,
    sharedKeychainModule: SharedKeychainModule,
    deriveAESKey,
    remoteSessionMapStorageKey: REMOTE_SESSION_MAP_STORAGE_KEY,
    activeRemoteDeviceStorageKey: ACTIVE_REMOTE_DEVICE_STORAGE_KEY,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
  });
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
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
  } = useMobileRemoteAuthTransport({
    accessTokenRef,
    spoofTokenRef,
    userEmail,
    oauthProviderRef,
    publicSessionIdRef,
    csrfTokenRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    derivedAesKeyRef,
    activeRemoteDeviceIdRef,
    syncRemoteSessionMapForActiveDevice,
    resetRemoteAccessCredentials,
    generateNonce,
    signRequestWithKey,
    encryptPayload,
    deriveAESKey,
    decryptPayload,
    isEncryptedEnvelope,
  });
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
  const { remoteDevices, setRemoteDevices, remoteDevicesLoading, loadRemoteDevices } =
    useMobileRemoteDevices({
      hasSession,
      remoteAuthBootstrapReady,
      refreshKey: accessTokenVersion,
      apiBaseUrl: API_BASE_URL,
      buildAuthHeaders,
      refreshAccessTokenSafely,
      activeRemoteDeviceIdRef,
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
  const [accessibleCompanyRoles, setAccessibleCompanyRoles] = useState<CompanyRoleRecord[]>([]);
  const activeRemoteDeviceShared = useMemo(() => {
    const activeDeviceId = activeRemoteDeviceId?.trim();
    if (!activeDeviceId) {
      return false;
    }
    return remoteDevices.some(
      device => device.deviceId === activeDeviceId && device.shared === true
    );
  }, [activeRemoteDeviceId, remoteDevices]);
  const derivedHasActiveRemoteSessionContext = useMemo(() => {
    const activeDeviceId = activeRemoteDeviceId?.trim();
    if (!activeDeviceId) {
      return true;
    }
    const storedSession = remoteSessionByDevice[activeDeviceId];
    const hasUsableRemoteCredentials = Boolean(
      remoteSessionIdRef.current &&
      remoteSessionTokenRef.current &&
      signingKeysRef.current?.privateKeyBase64 &&
      encryptionKeysRef.current?.privateKeyBase64 &&
      encryptionKeysRef.current?.serverPublicKeyBase64 &&
      derivedAesKeyRef.current
    );
    return Boolean(
      storedSession?.sessionId && storedSession?.sessionToken && hasUsableRemoteCredentials
    );
  }, [
    activeRemoteDeviceId,
    remoteSessionByDevice,
    remoteSessionCookieResetKey,
  ]);
  useEffect(() => {
    setHasActiveRemoteSessionContext(derivedHasActiveRemoteSessionContext);
  }, [derivedHasActiveRemoteSessionContext, setHasActiveRemoteSessionContext]);
  const mobilePublicApiClient = useMemo(() => createMobilePublicApiClient(API_BASE_URL), []);
  useEffect(() => {
    if (!hasSession) {
      setAccessibleCompanyRoles([]);
      return;
    }
    const normalizedUserEmail =
      typeof userEmail === 'string' && userEmail.trim().length > 0
        ? userEmail.trim().toLowerCase()
        : null;
    if (!remoteAuthBootstrapReady || !normalizedUserEmail) {
      return;
    }
    const cachedRoles = accessibleCompanyRolesCacheByUser.get(normalizedUserEmail);
    if (cachedRoles) {
      setAccessibleCompanyRoles(cachedRoles);
      return;
    }

    let cancelled = false;
    const loadAccessibleCompanyRoles = async () => {
      try {
        let request = accessibleCompanyRolesRequestByUser.get(normalizedUserEmail);
        if (!request) {
          request = (async () => {
            const response = await mobilePublicApiClient.request(
              '/companies/me/roles',
              {},
              {
                headers: (() => {
                  const headers: Record<string, string> = {
                    'Content-Type': 'application/json',
                    ...buildAuthHeaders(),
                  };
                  delete headers['x-aglit-request-nonce'];
                  delete headers['x-aglit-request-signature'];
                  return headers;
                })(),
              }
            );
            if (!response.ok) {
              throw new Error(`Failed to load company roles (${response.status})`);
            }
            const payload = await response.json().catch(() => null);
            return Array.isArray(payload?.roles) ? (payload.roles as CompanyRoleRecord[]) : [];
          })();
          accessibleCompanyRolesRequestByUser.set(normalizedUserEmail, request);
        }
        const roles = await request;
        accessibleCompanyRolesCacheByUser.set(normalizedUserEmail, roles);
        if (!cancelled) {
          console.log('[company-roles] Loaded accessible roles', {
            count: roles.length,
            sample: roles.slice(0, 5).map(role => ({
              companyId: role.companyId ?? null,
              organizationId: role.organizationId ?? null,
              teamId: role.teamId ?? null,
              scopeType: role.scopeType ?? null,
              scopeId: role.scopeId ?? null,
              role: role.role ?? null,
            })),
          });
          setAccessibleCompanyRoles(roles);
        }
      } catch (error) {
        console.warn('[company-roles] Failed to load accessible company roles:', error);
        accessibleCompanyRolesRequestByUser.delete(normalizedUserEmail);
        if (!cancelled) {
          setAccessibleCompanyRoles([]);
        }
      }
    };

    void loadAccessibleCompanyRoles();
    return () => {
      cancelled = true;
    };
  }, [buildAuthHeaders, hasSession, mobilePublicApiClient, remoteAuthBootstrapReady, userEmail]);
  useMobileProviderSettings({
    hasSession,
    loadRemoteDevices,
  });
  const {
    chatLandingPreviewImageHeaders,
    resolveChatLandingProtectedAssetCacheKey,
    resolveChatLandingRenderableAssetUrl,
    fetchChatPreviewDataUrl,
  } = usePreviewAssets({
    activeRemoteDeviceId,
    accessTokenVersion,
    remoteSessionCookieResetKey,
    appendRemoteAccessDeviceId,
    buildPreviewAssetHeaders,
    buildProtectedAssetImageHeaders,
    ensurePreviewAesKey,
    previewDebug,
  });

  const closeChatModalFromRef = useCallback(() => {
    closeChatModalRef.current?.();
  }, []);

  useMobileComputerMetrics({
    hasSession,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    resolveAgentTarget,
    rootAgentId: ROOT_AGENT_ID,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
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

  function resolveRemoteOverlayWorkspaceId(): string | undefined {
    const knownReferenceIds = new Set(
      [
        ...chatLandingAglitOptions
          .map((option: any) => (typeof option?.id === 'string' ? option.id.trim() : '')),
        ...availableHomeReferences.map(reference =>
          typeof reference?.id === 'string' ? reference.id.trim() : ''
        ),
      ].filter(value => value.length > 0)
    );
    const normalizeCandidate = (value: string | null | undefined): string | null => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) {
        return null;
      }
      if (trimmed === DEFAULT_CHAT_LANDING_AGLIT_ID) {
        return null;
      }
      if (knownReferenceIds.size > 0 && !knownReferenceIds.has(trimmed)) {
        return null;
      }
      return trimmed;
    };
    const selectedWorkspaceOption =
      selectedChatLandingAglit && typeof selectedChatLandingAglit.id === 'string'
        ? selectedChatLandingAglit.id
        : null;
    const explicitWorkspaceId = [
      selectedWorkspaceOption,
      typeof activeChat?.workspaceId === 'string' ? activeChat.workspaceId : null,
      typeof warmingChatTarget?.workspaceId === 'string' ? warmingChatTarget.workspaceId : null,
      typeof mountedChatTarget?.workspaceId === 'string' ? mountedChatTarget.workspaceId : null,
      useMobileRemoteSelectionStore.getState().selectedWorkspaceId,
      typeof selectedWorkspaceIdRef.current === 'string' ? selectedWorkspaceIdRef.current : null,
      typeof selectedWorkspaceId === 'string' ? selectedWorkspaceId : null,
    ]
      .map(normalizeCandidate)
      .find((value): value is string => Boolean(value));
    if (explicitWorkspaceId) {
      return explicitWorkspaceId;
    }
    return (
      chatLandingAglitOptions
        .map((option: any) =>
          typeof option?.id === 'string' && option.id.trim().length > 0 ? option.id.trim() : ''
        )
        .find((value: string) => value.length > 0) ||
      availableHomeReferences
        .map(reference => (typeof reference?.id === 'string' ? reference.id.trim() : ''))
        .find(value => value.length > 0) ||
      DEFAULT_REMOTE_WORKSPACE_ID
    );
  }

  const resumePendingChatTargetAfterAuth = useCallback((): boolean => {
    const pendingTarget = pendingChatTargetRef.current;
    if (!pendingTarget) {
      return false;
    }
    pendingChatTargetRef.current = null;
    const repairedDeviceId =
      typeof pendingTarget.deviceId === 'string' && pendingTarget.deviceId.trim().length > 0
        ? pendingTarget.deviceId.trim()
        : null;
    const repairedSessionId =
      (repairedDeviceId ? remoteSessionByDeviceRef.current[repairedDeviceId]?.sessionId : null) ??
      remoteSessionIdRef.current ??
      pendingTarget.sessionId;
    const repairedTarget =
      repairedSessionId && pendingTarget.sessionId !== repairedSessionId
        ? {
            ...pendingTarget,
            sessionId: repairedSessionId,
          }
        : pendingTarget;
    queueActiveChat(repairedTarget);
    return true;
  }, [pendingChatTargetRef, queueActiveChat, remoteSessionByDeviceRef, remoteSessionIdRef]);

  const {
    clearAuthState,
    handleAccountDeleted,
    handleSignIn,
    emailAddress,
    handleFacebookSignIn,
    handleAppleSignIn,
    handleRequestDemoAccess,
    handleEmailAddressChange,
    handleEmailLoginDismiss,
    handleEmailLoginStart,
    handleEmailVerificationCodeChange,
    handleRequestEmailCode,
    handleVerifyEmailCode,
    handleXSignIn,
    isEmailCodeSent,
    hasRequestedDemoAccess,
    isEmailIneligible,
    isEmailLoginVisible,
    verificationCode,
  } = useAuthSession({
    accessTokenRef,
    setAccessTokenVersion,
    refreshTimeoutRef,
    refreshTokenRef,
    accessExpiryRef,
    publicSessionIdRef,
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
    closeChatModal: closeChatModalFromRef,
    setInfoModal,
    setChatLandingDraft,
    hasUserSelectedWorkspaceRef,
    setAgentsPage,
    setAuthError,
    setHasSession,
    setIsRestoringSession,
    setRemoteAuthBootstrapReady,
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
  clearAuthStateRef.current = clearAuthState;
  const {
    chatHtmlContent,
    chatHtmlTargetKey,
    chatHtmlFailedTargetKey,
    chatHtmlSessionId,
    chatHtmlDeviceId,
    prefetchChatHtml,
  } = useMobileChatHtmlPrefetch({
    hasSession,
    activeChat,
    prefetchTarget: activeChat ?? mountedChatTarget ?? warmingChatTarget,
    activatePrefetchedTarget: openBuilderChat,
    accessTokenVersion,
    activeRemoteDeviceId,
    userEmail,
    buildAuthHeaders,
    fetchWithRetry,
    defaultFetchRetryAttempts: DEFAULT_FETCH_RETRY_ATTEMPTS,
    defaultFetchRetryDelayMs: DEFAULT_FETCH_RETRY_DELAY_MS,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    setMountedChatTarget,
    setLoadedChatTargetKey,
  });

  const {
    renderedChatTarget,
    renderedChatTargetKey,
    chatSource,
    webViewBridgeScript,
    closeChatModal,
  } = useChatOverlayState({
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    hasSession,
    chatReady,
    activeRemoteDeviceId,
    accessTokenVersion,
    accessTokenRef,
    publicSessionIdRef,
    csrfTokenRef,
    spoofTokenRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    remoteSessionByDeviceRef,
    remoteSessionByDevice,
    clientInstanceIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    userEmail,
    spoofEmail,
    loadedChatTargetKey,
    remoteSessionCookieResetKey,
    chatHtmlContent,
    chatHtmlTargetKey,
    chatHtmlFailedTargetKey,
    chatHtmlSessionId,
    chatHtmlDeviceId,
    openBuilderChat,
    setChatReady,
    setActiveChat,
    setMountedChatTarget,
    setWarmingChatTarget,
    warmChatOpenTimeoutRef,
    mainScrollViewRef,
    clearRefreshState: clearHomeRefreshState,
    setIsRestoringSession,
    setAgentsLoading,
    setChatsLoading,
    buildAuthHeaders,
    requestMicrophonePermission,
    requestCameraPermission,
    logAppEvent,
  });
  closeChatModalRef.current = closeChatModal;

  const closeRemoteSurface = useCallback(() => {
    logAppEvent('remote_surface_closed', {
      had_active_surface: Boolean(activeRemoteSurface),
      surface: activeRemoteSurface?.surface,
    });
    setActiveRemoteSurface(null);
    setRemoteSurfaceReady(false);
  }, [activeRemoteSurface, logAppEvent]);

  useEffect(() => {
    // Intentionally do not auto-close the remote surface when chat state changes.
    // Remote desktop/terminal pages can emit chat/session updates through the shared
    // WebView bridge, and tearing down the surface here causes the app to snap back
    // to the chat/new-chat WebView immediately after the stream starts.
  }, [activeChat, activeRemoteSurface]);

  const {
    remoteSurfaceSource,
    remoteSurfaceBridgeScript,
    remoteSurfaceTargetKey,
    closeRemoteSurface: closeRemoteSurfaceFromHook,
  } = useMobileRemoteSurfaceOverlayState({
    activeRemoteSurface,
    accessTokenVersion,
    accessTokenRef,
    publicSessionIdRef,
    csrfTokenRef,
    spoofTokenRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    clientInstanceIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    userEmail,
    spoofEmail,
    remoteSessionCookieResetKey,
    buildAuthHeaders,
    onCloseRemoteSurface: closeRemoteSurface,
  });

  const remoteSurfaceRuntime = useMemo(
    () => ({
      ...anywhereAccess,
      remoteSessionTokenRef,
      remoteSessionIdRef,
      signingKeysRef,
      encryptionKeysRef,
      derivedAesKeyRef,
      setAgentsError,
      setChatsError,
      setWebViewReloadKey: setRemoteSurfaceWebViewReloadKey,
      logAppEvent,
    }),
    [
      anywhereAccess,
      derivedAesKeyRef,
      encryptionKeysRef,
      logAppEvent,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      setAgentsError,
      setChatsError,
      signingKeysRef,
    ]
  );

  const { handleWebViewMessage: handleRemoteSurfaceWebViewMessage } = useMobileChatWebViewBridge({
    webViewRef: remoteSurfaceWebViewRef,
    renderedChatTargetKey: remoteSurfaceTargetKey,
    notificationsEnabled,
    sharedKeychainModule: SharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    signRawWithKey,
    signRequestWithKey,
    requestCameraPermission,
    requestMicrophonePermission,
    syncRemoteSessionMapForActiveDevice,
    closeChatModal,
    closeCurrentView: closeRemoteSurfaceFromHook,
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey: () => {},
    setChatReady: setRemoteSurfaceReady,
    setActiveChat,
    normalizeAgentIdForMatch,
    setNotificationsEnabled,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    runtime: remoteSurfaceRuntime,
    isRemoteSurface: true,
  });

  const { openAccountDrawer, deleteAccount } = useMobileAccountActions({
    clearAuthState,
    logAppEvent,
    hasSession,
    t,
    fetchWithRetry,
    apiBaseUrl: API_BASE_URL,
    buildAuthHeaders,
    refreshAccessTokenSafely,
  });

  const {
    parseToolExecutionResult,
    initializeChatSession,
    executeTaskTool,
    executeChatTool,
    executeAgentTool,
    executeSystemTool,
    executeFileTool,
  } = useMobileToolExecutors({
    hasSession,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    resolveAgentTarget,
    rootAgentId: ROOT_AGENT_ID,
    activeRemoteDeviceIdRef,
  });

  const {
    pickPreferredRemoteDeviceId,
    selectFallbackRemoteDeviceId,
    openTwoFactorDialogForDevice,
    applyChallengeTargetFromPayload,
    buildDefaultDeviceLabel,
  } = useAnywhereAccessDialogEntry({
    remoteDevicesRef,
    remoteSessionByDeviceRef,
    pickPreferredRemoteDesktopDeviceId,
    anywhereAccess,
    twoFactorTargetDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    logAppEvent,
    hasSession,
    isRestoringSession,
    remoteAuthBootstrapReady,
    selectedMainSection,
    remoteDevicesLoading,
    remoteDevicesCount: remoteDevices.length,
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
    hasOpenChatTarget: Boolean(
      activeChat || warmingChatTarget || mountedChatTarget || activeRemoteSurface
    ),
  });

  const { loadAgents, loadChats } = useMobileAgentsAndChats({
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    chatFetchLimit,
    chatFetchLimitDefault: CHAT_FETCH_LIMIT,
    builderAgentIds: BUILDER_AGENT_IDS,
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    decryptResponseData,
    parseRemoteJsonResponse,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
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
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    desktopUnreachable: DESKTOP_UNREACHABLE,
    deviceSetupRequired: DEVICE_SETUP_REQUIRED,
    hasOpenChatTarget: Boolean(activeChat || warmingChatTarget || mountedChatTarget),
    selectedWorkspaceIdRef,
    selectedWorkspaceId,
    defaultWorkspaceId: DEFAULT_CHAT_LANDING_AGLIT_ID,
  });

  const { loadTasks, loadHomeReferences, refreshChatLandingAglits } =
    useMobileHomeResources({
      hasSession,
      remoteAuthBootstrapReady,
      hasActiveRemoteSessionContext,
      executeTaskTool,
      fetchWithRetry,
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      decryptResponseData,
      parseRemoteJsonResponse,
      prepareRemoteSessionRequest,
      handleAccountDeleted,
      refreshAccessTokenSafely,
      repairRemoteSessionAuth,
      resetRemoteAccessCredentials,
      getRemoteSessionErrorReason,
      isEncryptionKeyMismatchError,
      remoteCredentialResetReasons: REMOTE_CREDENTIAL_RESET_REASONS,
      setTasks,
      setTasksLoading,
      setAvailableHomeReferences,
      setAgentsError,
      setChatsError,
      loadAgents,
      resolveAgentTarget,
      activeRemoteDeviceIdRef,
      remoteDevicesCount: remoteDevices.length,
      apiBaseUrl: API_BASE_URL,
      remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
      rootAgentId: ROOT_AGENT_ID,
      desktopUnreachable: DESKTOP_UNREACHABLE,
    });

  useHomePreferences({
    selectedHomeScopeValue,
    setSelectedHomeScopeValue,
    hasLoadedHomeScopePreferenceRef,
    hasLoadedChatLandingWorkspacePreferenceRef,
  });

  useUserSettingsActions({
    hasSession,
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

  const { runTaskFromHome } = useMobileHomeTaskRunner({
    runningTaskId,
    isRestoringSession,
    tasksLoading,
    setRunningTaskId,
    logAppEvent,
    executeTaskTool,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    rootAgentId: ROOT_AGENT_ID,
    queueActiveChat,
    loadTasks,
    loadHomeReferences,
    suppressAutoTwoFactorDialogRef,
    t,
  });
  const { openNavDrawer } = useMobileChatSearchNavigation({
    hasSession,
    logAppEvent,
    chats,
    totalChatCount,
    loadChats,
    chatFetchLimit,
    accessTokenVersion,
    remoteSessionCookieResetKey,
    activeRemoteDeviceId,
    activeRemoteDeviceShared,
    fetchChatPreviewDataUrl,
    previewDebug,
  });

  useActiveSessionsStream({
    hasSession,
    showNavDrawer,
    activeChatAgentId: activeChat?.agentId,
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    loadChats,
    chatFetchLimit,
    resolveAgentTarget,
  });

  useMobileActiveSessionControls({
    logAppEvent,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    loadChats,
    chatFetchLimit,
    hasSession,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    t,
  });

  const {
    chatLandingAglitOptions,
    chatLandingAglitSections,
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
    rootAgentId: ROOT_AGENT_ID,
    rootAgentName: ROOT_AGENT_NAME,
    defaultWorkspaceId: DEFAULT_CHAT_LANDING_AGLIT_ID,
    selectedWorkspaceId,
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    resolveAgentTarget,
    activeRemoteDeviceId,
    activeRemoteDeviceShared,
    accessibleCompanyRoles,
    activeRemoteDeviceIdRef,
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    setMountedChatTarget,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    chatLandingFeedRequestIdRef,
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    fetchWithRetry,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    handleAccountDeleted,
    decryptResponseData,
    parseRemoteJsonResponse,
    mobileMyraPersonalizationAgentId: MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
    homePersonalizationSessionId: HOME_PERSONALIZATION_SESSION_ID,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons: REMOTE_CREDENTIAL_RESET_REASONS,
    resetRemoteAccessCredentials,
  });

  const lastWorkspaceResourceRefreshKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!remoteAuthBootstrapReady || !hasSession || !selectedChatLandingAglit?.id) {
      console.log('[mobile workspace refresh] Skipping refresh effect', {
        remoteAuthBootstrapReady,
        hasSession,
        selectedWorkspaceId: selectedChatLandingAglit?.id ?? null,
      });
      return;
    }
    const refreshKey = `${activeRemoteDeviceId ?? ''}:${selectedChatLandingAglit.id}`;
    if (lastWorkspaceResourceRefreshKeyRef.current === refreshKey) {
      console.log('[mobile workspace refresh] Skipping refresh effect: unchanged key', {
        refreshKey,
      });
      return;
    }
    lastWorkspaceResourceRefreshKeyRef.current = refreshKey;
    console.log('[mobile workspace refresh] Running refresh effect', {
      refreshKey,
      activeRemoteDeviceId: activeRemoteDeviceId ?? null,
      selectedWorkspaceId: selectedChatLandingAglit.id,
    });
    void loadAgents();
    void loadTasks();
  }, [
    activeRemoteDeviceId,
    hasSession,
    loadAgents,
    loadTasks,
    remoteAuthBootstrapReady,
    selectedChatLandingAglit?.id,
  ]);

  const effectiveRemoteDevices = remoteDevices;
  const effectiveRemoteDevicesLoading = remoteDevicesLoading;
  const chatLandingComposerPlaceholder = useChatLandingComposerPlaceholder({
    phrases: selectedChatLandingAgentRotationExamplePhrases,
    fallbackPhrases: selectedChatLandingAgentExamplePhrases,
    selectedAgentName: selectedChatLandingAgentName,
  });

  const chatLandingWorkspaceTheme = useMemo(() => {
    const websiteBranding =
      selectedChatLandingAglit?.websiteBranding &&
      typeof selectedChatLandingAglit.websiteBranding === 'object'
        ? (selectedChatLandingAglit.websiteBranding as {
            brandColors?: {
              primary?: string;
              secondary?: string;
              accent?: string;
              textOnPrimary?: string;
            };
          })
        : null;
    const brandColors = websiteBranding?.brandColors;
    const primary = typeof brandColors?.primary === 'string' ? brandColors.primary.trim() : '';
    if (!primary) {
      return chatLandingPersonalization?.theme;
    }
    const liftedPrimary = fitMobileColorForDarkSurface(primary, {
      minLightness: 0.48,
      maxLightness: 0.58,
    });
    const secondary =
      typeof brandColors?.secondary === 'string' && brandColors.secondary.trim().length > 0
        ? brandColors.secondary.trim()
        : primary;
    const liftedSecondary = fitMobileColorForDarkSurface(secondary, {
      minLightness: 0.5,
      maxLightness: 0.6,
    });
    const accent =
      typeof brandColors?.accent === 'string' && brandColors.accent.trim().length > 0
        ? brandColors.accent.trim()
        : secondary;
    const liftedAccent = fitMobileColorForDarkSurface(accent, {
      minLightness: 0.54,
      maxLightness: 0.64,
    });
    const textOnPrimary =
      typeof brandColors?.textOnPrimary === 'string' && brandColors.textOnPrimary.trim().length > 0
        ? brandColors.textOnPrimary.trim()
        : undefined;
    return {
      ...chatLandingPersonalization?.theme,
      accentGradient: [liftedPrimary, liftedSecondary, liftedAccent],
      buttonGradient: [liftedPrimary, liftedSecondary, liftedAccent],
      borderColor: `${liftedPrimary}66`,
      composerBorderColor: `${liftedPrimary}66`,
      surfaceTint: `${liftedPrimary}24`,
      composerBackground: `${liftedSecondary}24`,
      ...(hasReadableContrastOnDarkLanding(textOnPrimary) ? { titleColor: textOnPrimary } : {}),
    };
  }, [chatLandingPersonalization?.theme, selectedChatLandingAglit]);

  const chatLandingThemeStyles = useChatLandingThemeStyles({
    theme: chatLandingWorkspaceTheme,
    desktopTitleFontFamily: DESKTOP_TITLE_FONT_FAMILY,
    desktopBodyFontFamily: DESKTOP_BODY_FONT_FAMILY,
    desktopChatTitleFontFamily: DESKTOP_CHAT_TITLE_FONT_FAMILY,
  });
  const chatLandingBackgroundGradientColors = useMemo<
    readonly [string, string, string] | null
  >(() => {
    const theme = chatLandingWorkspaceTheme;
    if (!theme) {
      return null;
    }
    if (Array.isArray(theme.buttonGradient) && theme.buttonGradient.length >= 3) {
      return [theme.buttonGradient[0]!, theme.buttonGradient[1]!, theme.buttonGradient[2]!];
    }
    if (Array.isArray(theme.accentGradient) && theme.accentGradient.length >= 3) {
      return [theme.accentGradient[0]!, theme.accentGradient[1]!, theme.accentGradient[2]!];
    }
    if (theme.accentPreset === 'ocean-mint') {
      return ['#0f766e', '#0891b2', '#14b8a6'];
    }
    if (theme.accentPreset === 'sunrise') {
      return ['#ea580c', '#f43f5e', '#f59e0b'];
    }
    return null;
  }, [chatLandingWorkspaceTheme]);
  const { displayedAgents, homeTasks, chatLandingSortedTasks } =
    useHomeResourcesScope({
      availableHomeReferences,
      selectedHomeScopeValue,
      setSelectedHomeScopeValue,
      agents,
      tasks,
      selectedChatLandingAglit,
      selectedChatLandingAgentId,
      buildHomeScopeValueForChatLandingAglit,
      rootAgentId: ROOT_AGENT_ID,
      allScopeValue: HOME_RESOURCE_SCOPE_ALL_VALUE,
    });
  const chatLandingEmailTriggerMailboxes = Array.from(
    new Set(
      [
        ...chatLandingSortedTasks.flatMap(task =>
          collectEmailTriggerMailboxes(
            task,
            selectedChatLandingAgentId,
            selectedChatLandingAgentName
          )
        ),
        ...(chatLandingSortedTasks.some(task =>
          isTaskAssociatedWithAgent(task, selectedChatLandingAgentId)
        )
          ? collectDeviceAgentEmailMailboxes(
              effectiveRemoteDevices,
              activeRemoteDeviceId,
              selectedChatLandingAgentId
            )
          : []),
      ]
        .map(value => value.trim())
        .filter(Boolean)
    )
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
  } = useMobileHomeLayout({
    windowWidth,
    agentsPage,
    setAgentsPage,
    displayedAgents,
  });

  const openRemoteSurfaceFromBridge = useCallback(
    (payload: {
      surface?: string | null;
      deviceId?: string | null;
      workspaceId?: string | null;
      urlPath?: string | null;
    }): boolean => {
      const surface = payload.surface === 'computer' || payload.surface === 'terminal'
        ? payload.surface
        : null;
      if (!surface) {
        return false;
      }
      const requestedDeviceId =
        typeof payload.deviceId === 'string' && payload.deviceId.trim().length > 0
          ? payload.deviceId.trim()
          : null;
      const workspaceId =
        typeof payload.workspaceId === 'string' && payload.workspaceId.trim().length > 0
          ? payload.workspaceId.trim()
          : null;
      const urlPath =
        typeof payload.urlPath === 'string' && payload.urlPath.trim().length > 0
          ? payload.urlPath.trim()
          : null;
      const openSurface = openRemoteOverlaySurfaceRef.current;
      if (!openSurface) {
        return false;
      }
      void openSurface(surface, requestedDeviceId, {
        workspaceId,
        urlPath,
      });
      return true;
    },
    []
  );

  const { handleWebViewMessage } = useAnywhereAccessBridge({
    anywhereAccess,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    setAgentsError,
    setChatsError,
    setWebViewReloadKey,
    logAppEvent,
    hasSession,
    agentsError,
    chatsError,
    accessTokenRef,
    publicSessionIdRef,
    clearAuthStateRef,
    buildAuthHeaders,
    clientInstanceIdRef,
    generateNonce,
    twoFactorTargetDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    userEmail,
    registerDeviceWithBackend,
    inferSigningAlgorithm,
    deriveAESKey,
    generateEd25519KeyPair,
    generateECDHKeyPair,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    setRemoteDevices,
    applyRemoteSessionForDevice,
    applyChallengeTargetFromPayload,
    buildDefaultDeviceLabel,
    persistRemoteSessionMap,
    pickPreferredRemoteDeviceId,
    chatWebViewRef,
    renderedChatTargetKey,
    notificationsEnabled,
    sharedKeychainModule: SharedKeychainModule,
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
    suppressAutoTwoFactorDialogRef,
    hasOpenChatTarget: Boolean(activeChat || warmingChatTarget || mountedChatTarget),
    resumePendingChatTargetAfterAuth,
    refreshAccessTokenSafely,
    resolveRemoteOverlayWorkspaceId,
    mountedChatTarget,
    openRemoteSurfaceFromBridge,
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
    currentComputerName,
    chatLandingTopBarLogoUri,
    chatLandingTopBarLogoSource,
    chatLandingTopBarUsesPersonalIcon,
    openWorkspaceComputerPicker,
  } = useMobileWorkspaceAndDevicePicker({
    remoteDevices: effectiveRemoteDevices,
    remoteSessionByDevice,
    activeRemoteDeviceId,
    hasSession,
    chatLandingAglitSections,
    chatLandingAglitOptions,
    selectedChatLandingAglit,
    chatLandingPreviewImageHeaders,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
    rootAgentId: ROOT_AGENT_ID,
    hasUserSelectedWorkspaceRef,
    selectedWorkspaceIdRef,
    setSelectedWorkspaceId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    styles,
    remoteDevicesLoading: effectiveRemoteDevicesLoading,
    selectedWorkspaceId,
    refreshChatLandingAglits,
    openTwoFactorDialogForDevice,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadChatLandingFeed,
    chatFetchLimit: CHAT_FETCH_LIMIT,
  });
  const agentsSectionTitle = t('home.agentsSection.title');
  const { deleteRemoteDevice, tryReuseServerSessionForDevice } =
    useMobileRemoteSessionDeviceActions({
      logAppEvent,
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
      setTasks,
      setAvailableHomeReferences,
      chatFetchLimit: CHAT_FETCH_LIMIT,
      clientInstanceIdRef,
      generateNonce,
      clientInstanceStorageKey: CLIENT_INSTANCE_STORAGE_KEY,
      remoteAccessApiUrl: REMOTE_ACCESS_API_URL,
      prepareRemoteSessionRequest,
      parseRemoteJsonResponse,
      refreshAccessTokenSafely,
      repairRemoteSessionAuth,
      applyChallengeTargetFromPayload,
      encryptionKeysRef,
      remoteSessionTokenRef,
      remoteSessionIdRef,
      derivedAesKeyRef,
      deriveAESKey,
      encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
      remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
      remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
    });

  const { handleDevicePickerPress } = useMobileRemoteDevicePickerHandlers({
    logAppEvent,
    suppressAutoTwoFactorDialogRef,
    tryReuseServerSessionForDevice,
    setAgentsError,
    setChatsError,
    openTwoFactorDialogForDevice,
    pinnedRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    deleteRemoteDevice,
    styles,
    devices: devicePickerDevices,
    remoteDevicesLoading,
    linkedDeviceIds,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    chatFetchLimit: CHAT_FETCH_LIMIT,
  });

  const { openAgentChat, openChatLandingAgent, handleSubmitChatLanding } = useMobileChatOpeners({
    remoteSessionByDeviceRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    persistRemoteSessionMap,
    resolveAgentTarget,
    tryReuseServerSessionForDevice,
    openTwoFactorDialogForDevice,
    queuePendingChatTargetAfterAuth: (target: ActiveChatTarget) => {
      pendingChatTargetRef.current = target;
    },
    logAppEvent,
    queueActiveChat,
    rootAgentId: ROOT_AGENT_ID,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
    chatLandingSubmitting,
    chatLandingDraft,
    setChatLandingSubmitting,
    setChatLandingDraft,
    initializeChatSession,
    executeChatTool,
    resolveSelectedWorkspaceId: resolveRemoteOverlayWorkspaceId,
    t,
    chats,
    agents,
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
    chatLandingRefreshingSuggestions,
    setChatLandingRefreshingSuggestions,
    setChatLandingPersonalizeDialogOpen,
    executeTaskTool,
    hasLoadedChatLandingWorkspacePreferenceRef,
    chatLandingAglitOptions,
    selectedWorkspaceId,
    hasUserSelectedWorkspaceRef,
    setSelectedWorkspaceId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    chatLandingPersonalizationWasRunningRef,
    loadChatLandingFeed,
  });
  const { handlePrivacyPress, handleTermsPress } = useMobileAccountLinks({
    agents,
    rootAgentId: ROOT_AGENT_ID,
    rootAgentName: ROOT_AGENT_NAME,
    logAppEvent,
    setInfoModal,
    appHostUrl: APP_HOST_URL,
    userEmail,
  });

  useAnywhereAccessDialogHandlers({
    anywhereAccess,
    suppressAutoTwoFactorDialogRef,
    setAgentsError,
    setChatsError,
    loadAgents,
    loadChats,
  });

  useLoginPageState({
    authError,
    isSigningIn,
    isAppleAuthAvailable,
    onSignIn: handleSignIn,
    isEmailLoginVisible,
    isEmailCodeSent,
    isEmailIneligible,
    hasRequestedDemoAccess,
    emailAddress,
    verificationCode,
    onShowEmailLogin: handleEmailLoginStart,
    onHideEmailLogin: handleEmailLoginDismiss,
    onEmailAddressChange: handleEmailAddressChange,
    onVerificationCodeChange: handleEmailVerificationCodeChange,
    onRequestEmailCode: handleRequestEmailCode,
    onVerifyEmailCode: handleVerifyEmailCode,
    onRequestDemoAccess: handleRequestDemoAccess,
    onXSignIn: handleXSignIn,
    onFacebookSignIn: handleFacebookSignIn,
    onAppleSignIn: handleAppleSignIn,
    onOpenTerms: handleTermsPress,
    onOpenPrivacy: handlePrivacyPress,
  });

  useHomePageState({
    sectionMaxWidth,
    chatLandingThemeStyles,
    homeTasks,
    taskCardWidth,
    taskIconRequestHeaders: chatLandingPreviewImageHeaders,
    agentsSectionTitle,
    agentsLoading,
    agentsError,
    displayedAgents,
    agentPages,
    agentsPagerRef,
    agentPageWidth,
    agentCardWidth,
    handleAgentsPagerMomentumEnd,
    openTwoFactorDialogForDevice,
    openAgentChat,
    homeBuildShortcuts,
    buildCardSize,
    chatsError,
  });

  useNewChatPageState({
    sectionMaxWidth,
    windowHeight,
    chatLandingTitleLabel,
    chatLandingDescription,
    canCycleWorkspaceAgents,
    cycleWorkspaceAgent,
    chatLandingThemeStyles,
    chatLandingDraft,
    setChatLandingDraft,
    selectedChatLandingAgentName,
    chatLandingEmailTriggerMailboxes,
    showDemoDeviceHint: activeRemoteDeviceShared,
    chatLandingComposerPlaceholder,
    chatLandingSubmitting,
    openChatLandingAgent,
    handleSubmitChatLanding,
    chatLandingDisplayedSuggestionItems,
    chatLandingPrimaryMusicPreview,
    chatLandingMusicPreviews,
    chatLandingPreviewImageHeaders,
    ignoreSuggestionPressUntilRef,
    setMainScrollEnabled,
    appendChatLandingSuggestionBatch,
    chatLandingUseWorkspaceTaskRailOnly,
    chatLandingRefreshingSuggestions,
    hasActiveChatLandingPersonalizationRun,
    chatLandingPersonalizeDialogOpen,
    setChatLandingPersonalizeDialogOpen,
    handleShuffleChatLandingSuggestions,
    handlePersonalizeChatLandingSuggestions,
    agentsError,
    chatsError,
    openTwoFactorDialogForDevice,
  });

  useHomePageLifecycle({
    hasSession,
    isRestoringSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    activeChat,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    chatFetchLimit,
    chatFetchLimitDefault: CHAT_FETCH_LIMIT,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    setAgents,
    setChats,
    setTasks,
    setAvailableHomeReferences,
    setAgentsPage,
    setTotalChatCount,
    setChatFetchLimit,
    resetChatPage,
    setIsRestoringSession,
    setAgentsLoading,
    setChatsLoading,
    logAppEvent,
  });

  const mainPageContent =
    selectedMainSection === 'chat' ? (
      <MobileNewChatPage
        sectionMaxWidth={sectionMaxWidth}
        windowHeight={windowHeight}
        chatLandingTitleLabel={chatLandingTitleLabel}
        chatLandingDescription={chatLandingDescription}
        canCycleWorkspaceAgents={canCycleWorkspaceAgents}
        cycleWorkspaceAgent={cycleWorkspaceAgent}
        chatLandingThemeStyles={chatLandingThemeStyles}
        chatLandingDraft={chatLandingDraft}
        setChatLandingDraft={setChatLandingDraft}
        selectedChatLandingAgentName={selectedChatLandingAgentName}
        chatLandingEmailTriggerMailboxes={chatLandingEmailTriggerMailboxes}
        showDemoDeviceHint={activeRemoteDeviceShared}
        chatLandingComposerPlaceholder={chatLandingComposerPlaceholder}
        chatLandingSubmitting={chatLandingSubmitting}
        openChatLandingAgent={openChatLandingAgent}
        handleSubmitChatLanding={handleSubmitChatLanding}
        chatLandingDisplayedSuggestionItems={chatLandingDisplayedSuggestionItems}
        chatLandingPrimaryMusicPreview={chatLandingPrimaryMusicPreview}
        chatLandingMusicPreviews={chatLandingMusicPreviews}
        chatLandingPreviewImageHeaders={chatLandingPreviewImageHeaders}
        ignoreSuggestionPressUntilRef={ignoreSuggestionPressUntilRef}
        setMainScrollEnabled={setMainScrollEnabled}
        appendChatLandingSuggestionBatch={appendChatLandingSuggestionBatch}
        chatLandingUseWorkspaceTaskRailOnly={chatLandingUseWorkspaceTaskRailOnly}
        chatLandingRefreshingSuggestions={chatLandingRefreshingSuggestions}
        hasActiveChatLandingPersonalizationRun={hasActiveChatLandingPersonalizationRun}
        chatLandingPersonalizeDialogOpen={chatLandingPersonalizeDialogOpen}
        setChatLandingPersonalizeDialogOpen={setChatLandingPersonalizeDialogOpen}
        handleShuffleChatLandingSuggestions={handleShuffleChatLandingSuggestions}
        handlePersonalizeChatLandingSuggestions={handlePersonalizeChatLandingSuggestions}
        agentsError={agentsError}
        chatsError={chatsError}
        openTwoFactorDialogForDevice={openTwoFactorDialogForDevice}
      />
    ) : (
      <MobileHomePage />
    );
  const dialogs = (
    <>
      <MobileChatHistoryDrawer />
      <MobileChatLandingPickerDialog />
      <MobileAccountSettingsDrawer />
      <MobileStopAllConfirmDialog />
      <MobileRemoteDevicePickerDialog />
      <MobileApprovalsDialog />
      <MobileAnywhereAccessDialog />
      <MobileInfoWebDialog />
    </>
  );

  const openRemoteOverlaySurface = useCallback(
    async (
      surface: 'computer' | 'terminal',
      requestedDeviceId?: string | null,
      options?: {
        workspaceId?: string | null;
        urlPath?: string | null;
      }
    ) => {
      try {
        setShowNavDrawer(false);
        cancelPendingChatSchedule();
        cancelWarmChatOpen();
        pendingChatTargetRef.current = null;

        if (isRestoringSession) {
          pendingRemoteOverlaySurfaceRef.current = {
            surface,
            requestedDeviceId,
            workspaceId: options?.workspaceId ?? null,
            urlPath: options?.urlPath ?? null,
            queuedAtMs: Date.now(),
          };
          return;
        }

        const anywhereAccessStore = useAnywhereAccessStore.getState();
        if (anywhereAccessStore.showAnywhereAccessDialog) {
          pendingRemoteOverlaySurfaceRef.current = {
            surface,
            requestedDeviceId,
            workspaceId: options?.workspaceId ?? null,
            urlPath: options?.urlPath ?? null,
            queuedAtMs: Date.now(),
          };
          return;
        }

        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
        reconnectAttemptRef.current = 0;
        hadValidSessionRef.current = false;
        setAgentsError(null);
        setChatsError(null);
        forceNewChallengeRef.current = false;

        const currentDeviceId =
          activeRemoteDeviceId?.trim() || activeRemoteDeviceIdRef.current?.trim() || '';
        const deviceId =
          (typeof requestedDeviceId === 'string' && requestedDeviceId.trim().length > 0
            ? requestedDeviceId.trim()
            : '') ||
          currentDeviceId ||
          pickPreferredRemoteDesktopDeviceId(
            effectiveRemoteDevices,
            remoteSessionByDeviceRef.current
          );
        if (!deviceId) {
          console.error('[remote-control] no device available for surface', {
            surface,
            currentDeviceId,
            effectiveRemoteDeviceCount: effectiveRemoteDevices.length,
          });
          openWorkspaceComputerPicker('computers');
          return;
        }
        applyRemoteSessionForDevice(deviceId, { reloadWebView: false });
        const currentChatTarget = activeChat ?? mountedChatTarget ?? warmingChatTarget;
        const currentChatSessionId =
          typeof currentChatTarget?.sessionId === 'string' &&
          currentChatTarget.sessionId.trim().length > 0
            ? currentChatTarget.sessionId.trim()
            : null;
        const currentChatAgentId =
          typeof currentChatTarget?.agentId === 'string' &&
          currentChatTarget.agentId.trim().length > 0
            ? currentChatTarget.agentId.trim()
            : ROOT_AGENT_ID;
        const currentChatWorkspaceId =
          typeof currentChatTarget?.workspaceId === 'string' &&
          currentChatTarget.workspaceId.trim().length > 0
            ? currentChatTarget.workspaceId.trim()
            : null;
        const resolvedRemoteWorkspaceId =
          (typeof options?.workspaceId === 'string' && options.workspaceId.trim().length > 0
            ? options.workspaceId.trim()
            : '') ||
          currentChatWorkspaceId ||
          resolveRemoteOverlayWorkspaceId();
        const overlayTarget: ActiveRemoteSurfaceTarget = {
          agentId: currentChatAgentId,
          title: surface === 'computer' ? 'Desktop' : 'Terminal',
          surface,
          deviceId,
          workspaceId: resolvedRemoteWorkspaceId ?? undefined,
          sessionId: undefined,
          urlPath:
            (typeof options?.urlPath === 'string' && options.urlPath.trim().length > 0
              ? options.urlPath.trim()
              : null) ??
            (resolvedRemoteWorkspaceId
              ? buildCanonicalRemoteWorkspaceSurfacePath({
                  deviceId,
                  workspaceId: resolvedRemoteWorkspaceId,
                  surface,
                })
              : buildCanonicalRemoteDeviceViewPath(deviceId, surface)),
        };
        const openSurfaceNow = (sessionId?: string | null) => {
          pendingRemoteOverlaySurfaceRef.current = null;
          setRemoteSurfaceReady(false);
          setActiveRemoteSurface(
            sessionId && overlayTarget.sessionId !== sessionId
              ? {
                  ...overlayTarget,
                  sessionId,
                }
              : overlayTarget
          );
        };
        const queuePendingSurfaceAfterAuth = () => {
          pendingRemoteOverlaySurfaceRef.current = {
            surface,
            requestedDeviceId: deviceId,
            workspaceId: resolvedRemoteWorkspaceId,
            urlPath: overlayTarget.urlPath ?? null,
            queuedAtMs: Date.now(),
          };
        };
        const hasStoredSession = hasStoredRemoteSessionForDevice(
          remoteSessionByDeviceRef.current,
          deviceId
        );
        const hasUsableCryptoContext = () =>
          Boolean(
            signingKeysRef.current?.privateKeyBase64 &&
            encryptionKeysRef.current?.privateKeyBase64 &&
            encryptionKeysRef.current?.serverPublicKeyBase64 &&
            derivedAesKeyRef.current
          );
        const waitForUsableCryptoContext = async (): Promise<boolean> => {
          if (hasUsableCryptoContext()) {
            return true;
          }
          const deadline = Date.now() + 1500;
          while (Date.now() < deadline) {
            applyRemoteSessionForDevice(deviceId, { reloadWebView: false });
            if (hasUsableCryptoContext()) {
              return true;
            }
            await new Promise(resolve => {
              setTimeout(resolve, 50);
            });
          }
          return hasUsableCryptoContext();
        };
        const canReuseActiveSession =
          activeRemoteDeviceIdRef.current === deviceId &&
          Boolean(remoteSessionIdRef.current) &&
          Boolean(remoteSessionTokenRef.current) &&
          Boolean(signingKeysRef.current?.privateKeyBase64) &&
          Boolean(encryptionKeysRef.current?.privateKeyBase64) &&
          Boolean(encryptionKeysRef.current?.serverPublicKeyBase64);
        if (canReuseActiveSession && remoteSessionIdRef.current && remoteSessionTokenRef.current) {
          persistRemoteSessionMap({
            ...remoteSessionByDeviceRef.current,
            [deviceId]: {
              sessionId: remoteSessionIdRef.current,
              sessionToken: remoteSessionTokenRef.current,
              serverPublicKey: encryptionKeysRef.current?.serverPublicKeyBase64,
            },
          });
        }
        if (hasStoredSession || canReuseActiveSession) {
          applyRemoteSessionForDevice(deviceId, { reloadWebView: false });
        }
        if ((!hasStoredSession && !canReuseActiveSession) || !remoteSessionTokenRef.current) {
          queuePendingSurfaceAfterAuth();
          openTwoFactorDialogForDevice(deviceId);
          return;
        }
        openSurfaceNow(currentChatSessionId);
        if (!(await waitForUsableCryptoContext())) {
          queuePendingSurfaceAfterAuth();
          openTwoFactorDialogForDevice(deviceId);
          return;
        }
        if (!accessTokenRef.current && hasSession) {
          void refreshAccessTokenSafely().catch(error => {
            console.warn('[remote-control] Failed to refresh access token before opening surface', {
              surface,
              deviceId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }
      } catch (error) {
        pendingRemoteOverlaySurfaceRef.current = null;
        console.warn('[remote-control] Failed to open remote overlay surface', {
          surface,
          requestedDeviceId,
          error,
        });
        setAuthError(error instanceof Error ? error.message : 'Failed to open remote surface.');
      }
    },
    [
      accessTokenRef,
      activeRemoteDeviceId,
      activeRemoteDeviceIdRef,
      activeChat,
      availableHomeReferences.length,
      applyRemoteSessionForDevice,
      cancelPendingChatSchedule,
      cancelWarmChatOpen,
      encryptionKeysRef,
      effectiveRemoteDevices,
      forceNewChallengeRef,
      hadValidSessionRef,
      hasStoredRemoteSessionForDevice,
      isRestoringSession,
      mountedChatTarget,
      openTwoFactorDialogForDevice,
      persistRemoteSessionMap,
      openWorkspaceComputerPicker,
      refreshAccessTokenSafely,
      reconnectAttemptRef,
      reconnectTimeoutRef,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      remoteSessionByDeviceRef,
      setAgentsError,
      setChatsError,
      signingKeysRef,
      setShowNavDrawer,
      hasSession,
      warmingChatTarget,
      resolveRemoteOverlayWorkspaceId,
    ]
  );

  const openRemoteSurfaceLink = useCallback(
    (url: string): boolean => {
      const target = parseMobileRemoteSurfaceNavigationTarget(url);
      if (!target) {
        return false;
      }
      void openRemoteOverlaySurface(target.surface, target.deviceId, {
        workspaceId: target.workspaceId,
        urlPath: getMobileRemoteSurfacePathOverride(target),
      });
      return true;
    },
    [openRemoteOverlaySurface]
  );
  openRemoteOverlaySurfaceRef.current = openRemoteOverlaySurface;

  useEffect(() => {
    if (isRestoringSession) {
      return;
    }
    const pendingSurface = pendingRemoteOverlaySurfaceRef.current;
    if (!pendingSurface) {
      return;
    }
    const resolvedWorkspaceId = resolveRemoteOverlayWorkspaceId();
    pendingRemoteOverlaySurfaceRef.current = null;
    const resumedWorkspaceId =
      (typeof pendingSurface.workspaceId === 'string' &&
      pendingSurface.workspaceId.trim().length > 0
        ? pendingSurface.workspaceId.trim()
        : '') ||
      resolvedWorkspaceId ||
      null;
    const resumedDeviceId =
      (typeof pendingSurface.requestedDeviceId === 'string' &&
      pendingSurface.requestedDeviceId.trim().length > 0
        ? pendingSurface.requestedDeviceId.trim()
        : '') ||
      activeRemoteDeviceId?.trim() ||
      activeRemoteDeviceIdRef.current?.trim() ||
      pickPreferredRemoteDesktopDeviceId(
        effectiveRemoteDevices,
        remoteSessionByDeviceRef.current
      ) ||
      null;
    const resumedUrlPath =
      (typeof pendingSurface.urlPath === 'string' && pendingSurface.urlPath.trim().length > 0
        ? pendingSurface.urlPath.trim()
        : '') ||
      (resumedWorkspaceId && resumedDeviceId
        ? buildCanonicalRemoteWorkspaceSurfacePath({
            deviceId: resumedDeviceId,
            workspaceId: resumedWorkspaceId,
            surface: pendingSurface.surface,
          })
        : resumedDeviceId
          ? buildCanonicalRemoteDeviceViewPath(resumedDeviceId, pendingSurface.surface)
          : null);
    void openRemoteOverlaySurface(pendingSurface.surface, pendingSurface.requestedDeviceId, {
      workspaceId: resumedWorkspaceId,
      urlPath: resumedUrlPath,
    });
  }, [
    activeRemoteDeviceId,
    effectiveRemoteDevices,
    availableHomeReferences.length,
    hasSession,
    isRestoringSession,
    openRemoteOverlaySurface,
    remoteSessionByDevice,
    selectedWorkspaceId,
  ]);

  useMobileDeepLinkNotifications({
    agents,
    rootAgentId: ROOT_AGENT_ID,
    rootAgentName: ROOT_AGENT_NAME,
    logAppEvent,
    queueActiveChat,
    defaultTextChatMode: DEFAULT_TEXT_CHAT_MODE,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    pendingXOAuthRequestRef,
    xOAuthRequestStorageKey: X_OAUTH_REQUEST_STORAGE_KEY,
    setAuthError,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    setIsSigningIn,
    hasSession,
    pendingDeepLinkRef,
    encryptionKeysRef,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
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
    openRemoteOverlaySurface,
  });

  useEffect(() => {
    const openScopedRemoteSurfaceFromNav = (surface: 'computer' | 'terminal') => {
      const workspaceId = resolveRemoteOverlayWorkspaceId();
      const deviceId =
        activeRemoteDeviceId?.trim() ||
        activeRemoteDeviceIdRef.current?.trim() ||
        pickPreferredRemoteDesktopDeviceId(
          effectiveRemoteDevices,
          remoteSessionByDeviceRef.current
        );
      const urlPath =
        workspaceId && deviceId
          ? buildCanonicalRemoteWorkspaceSurfacePath({
              deviceId,
              workspaceId,
              surface,
            })
          : deviceId
            ? buildCanonicalRemoteDeviceViewPath(deviceId, surface)
            : null;
      return openRemoteOverlaySurface(surface, deviceId, {
        workspaceId,
        urlPath,
      });
    };

    const hasKnownRemoteSurfaceTarget =
      Boolean(activeRemoteDeviceId?.trim()) || effectiveRemoteDevices.length > 0;
    setChatHistoryDrawerInputState({
      onOpenComputer: () => openScopedRemoteSurfaceFromNav('computer'),
      onOpenTerminal: () => openScopedRemoteSurfaceFromNav('terminal'),
      remoteControlsDisabled:
        !hasSession || (effectiveRemoteDevicesLoading && !hasKnownRemoteSurfaceTarget),
      resolveConversationPreviewFramePath,
    });
  }, [
    activeRemoteDeviceId,
    effectiveRemoteDevices,
    effectiveRemoteDevicesLoading,
    hasSession,
    openRemoteOverlaySurface,
    resolveRemoteOverlayWorkspaceId,
    resolveConversationPreviewFramePath,
    setChatHistoryDrawerInputState,
  ]);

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
          themeGradientColors={chatLandingBackgroundGradientColors}
          activeBackgroundDetails={chatLandingActiveBackgroundDetails}
          windowWidth={windowWidth}
          windowHeight={windowHeight}
          badgeTitle={chatLandingBadgeTitle}
          badgeSubtitle={chatLandingBadgeSubtitle}
          currentComputerName={currentComputerName}
          isRestoringSession={isRestoringSession}
          onOpenNav={openNavDrawer}
          onOpenWorkspacePicker={() => openWorkspaceComputerPicker('computers')}
          onOpenAccount={openAccountDrawer}
          accountAccessibilityLabel={t('webApp.appPortal.openAccountSettings')}
          authError={authError}
          mainScrollViewRef={mainScrollViewRef}
          mainScrollEnabled={mainScrollEnabled}
          refreshing={homeRefreshing}
          onRefresh={runHomeRefresh}
          topBarLogoSource={chatLandingTopBarLogoSource}
          topBarLogoUsesWorkspaceIcon={Boolean(chatLandingTopBarLogoUri)}
          topBarLogoUsesPersonalIcon={chatLandingTopBarUsesPersonalIcon}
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
        openRemoteSurfaceLink={openRemoteSurfaceLink}
        closeChatModal={closeChatModal}
        handleWebViewMessage={handleWebViewMessage}
        handleTransientWebViewError={handleTransientWebViewError}
        setLoadedChatTargetKey={setLoadedChatTargetKey}
        setChatReady={setChatReady}
        webViewRetryTimeoutRef={webViewRetryTimeoutRef}
        chatTransitionStartedAtRef={chatTransitionStartedAtRef}
        renderChatLoadingScreen={renderChatLoadingScreen}
      />
      <MobileRemoteSurfaceOverlay
        activeRemoteSurface={activeRemoteSurface}
        remoteSurfaceSource={remoteSurfaceSource}
        remoteSurfaceReady={remoteSurfaceReady}
        appLifecycleState={appLifecycleState}
        styles={styles}
        chatViewportWidth={chatViewportWidth}
        windowHeight={windowHeight}
        chatViewportHeight={chatViewportHeight}
        webViewReloadKey={remoteSurfaceWebViewReloadKey}
        remoteSurfaceWebViewRef={remoteSurfaceWebViewRef}
        remoteSurfaceBridgeScript={remoteSurfaceBridgeScript}
        remoteSurfaceTargetKey={remoteSurfaceTargetKey}
        shouldInterceptWebBackNavigation={shouldInterceptWebBackNavigation}
        onHandleWebViewMessage={handleRemoteSurfaceWebViewMessage}
        onHandleTransientWebViewError={handleRemoteSurfaceTransientWebViewError}
        onSetRemoteSurfaceReady={setRemoteSurfaceReady}
        onCloseRemoteSurface={closeRemoteSurface}
        webViewRetryTimeoutRef={remoteSurfaceWebViewRetryTimeoutRef}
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
