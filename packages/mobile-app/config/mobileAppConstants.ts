import { type BuilderShortcutKey, type RootAgentContextId } from '@aglit-ai/types';
import Constants from 'expo-constants';
import { NativeModules, Platform, StatusBar as RNStatusBar } from 'react-native';

import { API_BASE_URL } from './mobileRuntimeConfig';
import { DEFAULT_PUBLIC_API_BASE_URL } from '@aglit-ai/public-api-client';
import { mobileStorageKey } from './mobileStorageScope';

const storageKey = (name: string) => mobileStorageKey(name, API_BASE_URL, DEFAULT_PUBLIC_API_BASE_URL);
import {
  type PushRegistration,
  registerDeviceWithBackend as registerDeviceWithBackendWithContext,
} from '../notifications/mobilePushRegistration';

export const APP_VERSION =
  Constants.expoConfig?.version ||
  ((Constants.manifest2?.extra as { expoClient?: { version?: string } } | undefined)?.expoClient
    ?.version ??
    '0.1.0');

export const REFRESH_TOKEN_STORAGE_KEY = storageKey('aglit_refresh_token_secure');
export const USER_EMAIL_STORAGE_KEY = storageKey('aglit_user_email');
export const PUSH_TOKEN_STORAGE_KEY = storageKey('aglit_push_token');
export const OAUTH_PROVIDER_STORAGE_KEY = storageKey('aglit_oauth_provider');
export const PUBLIC_SESSION_ID_STORAGE_KEY = storageKey('aglit_public_session_id');
export const CSRF_TOKEN_STORAGE_KEY = storageKey('aglit_csrf_token');
export const REMOTE_SESSION_TOKEN_STORAGE_KEY = storageKey('aglit_remote_session_token');
export const REMOTE_SESSION_ID_STORAGE_KEY = storageKey('aglit_remote_session_id');
export const REMOTE_SESSION_MAP_STORAGE_KEY = storageKey('aglit_remote_session_by_device');
export const ACTIVE_REMOTE_DEVICE_STORAGE_KEY = storageKey('aglit_active_remote_device_id');
export const ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY = storageKey('aglit_active_remote_chat_target_v1');
export const SIGNING_KEYS_STORAGE_KEY = storageKey('aglit_signing_keys');
export const ENCRYPTION_KEYS_STORAGE_KEY = storageKey('aglit_encryption_keys');
export const CLIENT_INSTANCE_STORAGE_KEY = storageKey('aglit_client_instance_id');
export const X_OAUTH_REQUEST_STORAGE_KEY = storageKey('aglit_x_oauth_request');
export const HOME_RESOURCE_SCOPE_ALL_VALUE = '__all_resources__';

interface SharedKeychainModuleInterface {
  setNotificationTrust(userEmail: string, deviceId: string, managedPublicKeyPem: string): Promise<boolean>;
  clearNotificationTrust(): Promise<boolean>;
  activateNotificationAccount?(userEmail: string): Promise<boolean>;
  setNotificationKeyFingerprint(publicKeyBase64: string): Promise<boolean>;
  storeEncryptionKey(privateKeyBase64: string): Promise<boolean>;
  getEncryptionKey(): Promise<string | null>;
  deleteEncryptionKey(): Promise<boolean>;
  hasEncryptionKey(): Promise<boolean>;
}

interface OrientationLockModuleInterface {
  lockLandscape(): Promise<boolean>;
  lockPortrait?: () => Promise<boolean>;
  unlockAll(): Promise<boolean>;
  lockLandscapeForView?: (viewTag: number) => Promise<boolean>;
  lockPortraitForView?: (viewTag: number) => Promise<boolean>;
  unlockAllForView?: (viewTag: number) => Promise<boolean>;
}

interface MobileVoiceSessionModuleInterface {
  startVoiceSession(options: {
    agentId: string;
    sessionId: string;
    title?: string | null;
    deviceId?: string | null;
  }): Promise<{
    active: boolean;
    platform: string;
    sessionId?: string;
  }>;
  updateVoiceSessionState?(options: {
    sessionId: string;
    speaking: boolean;
    previewJpeg?: string;
  }): Promise<boolean>;
  stopVoiceSession(): Promise<boolean>;
  getCurrentVoiceSession(): Promise<{
    active: boolean;
    agentId?: string | null;
    sessionId?: string | null;
    title?: string | null;
  }>;
  startVoiceTransport(options: {
    wsUrl: string;
    configJson: string;
    headers?: Record<string, string> | null;
    aesKeyBase64?: string | null;
    agentId?: string | null;
    sessionId?: string | null;
    title?: string | null;
  }): Promise<{
    active: boolean;
    platform: string;
    sessionId?: string;
  }>;
  stopVoiceTransport(): Promise<boolean>;
  sendVoiceTransportMessage(messageJson: string): Promise<boolean>;
}

export const SharedKeychainModule: SharedKeychainModuleInterface | undefined =
  Platform.OS === 'ios' || Platform.OS === 'android'
    ? NativeModules.SharedKeychainModule
    : undefined;

export const OrientationLockModule: OrientationLockModuleInterface | undefined =
  Platform.OS === 'ios' ? NativeModules.OrientationLockModule : undefined;

export const MobileVoiceSessionModule: MobileVoiceSessionModuleInterface | undefined =
  Platform.OS === 'ios' || Platform.OS === 'android'
    ? NativeModules.MobileVoiceSessionModule
    : undefined;

export const AGENTS_PER_ROW = 2;
export const DEVICE_SWIPE_ACTION_WIDTH = 86;

export const registerDeviceWithBackend = (
  registration: PushRegistration,
  authHeaders: Record<string, string>,
  userEmail: string,
  encryptionPublicKey?: string | null
): Promise<boolean> =>
  registerDeviceWithBackendWithContext({
    registration,
    authHeaders,
    userEmail,
    encryptionPublicKey,
    apiBaseUrl: API_BASE_URL,
    appVersion: APP_VERSION,
  });

export const CHAT_PAGE_SIZE = 10;
export const CHAT_FETCH_LIMIT = 20;
export const CHAT_FETCH_STEP = 20;
export const PRIMARY_BUILD_SHORTCUT_KEYS: BuilderShortcutKey[] = [
  'build-agents',
  'build-tools',
  'build-tasks',
];
export const ROOT_AGENT_ID = 'root-agent';
export const ROOT_AGENT_NAME = 'Lucas';
export const DEFAULT_CHAT_LANDING_AGLIT_ID = '__default__';
export const DESKTOP_TITLE_FONT_FAMILY = 'Sora';
export const DESKTOP_BODY_FONT_FAMILY = 'Manrope';
export const DESKTOP_CHAT_TITLE_FONT_FAMILY = DESKTOP_TITLE_FONT_FAMILY;
export const CHAT_LANDING_SUGGESTION_CARD_WIDTH = 232;
export const CHAT_LANDING_SUGGESTION_CARD_HEIGHT = 60;
export const CHAT_LANDING_SUGGESTION_TALL_CARD_WIDTH = 224;
export const CHAT_LANDING_SUGGESTION_TALL_CARD_HEIGHT = 88;
export const CHAT_LANDING_SUGGESTION_CARD_GAP = 10;
export const CHAT_LANDING_SUGGESTION_LOOP_COPY_COUNT = 3;
export const CHAT_LANDING_SUGGESTION_SCROLL_SPEED_PX_PER_SECOND = 30;
export const MOBILE_HOME_BACKGROUND_ROTATE_INTERVAL_MS = 12000;
export const MAX_AGENT_EXAMPLE_PHRASE_RAIL_ITEMS = 6;
export const MAX_RAIL_EXAMPLE_PHRASE_CHARS = 80;
export const ANDROID_STATUS_BAR_HEIGHT =
  Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 0) : 0;

export const ROOT_AGENT_CONTEXT_IDS = {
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

export const BUILDER_AGENT_IDS = new Set([
  'agent-builder',
  'task-builder',
  'tool-builder',
  'browser-profile-builder',
  'container-profile-builder',
  'browser-tool-builder',
  'container-builder',
  'mcp-tool-builder',
  'chat-builder',
  'app-tool-builder',
  'shell-script-tool-builder',
]);

export const CHAT_OPEN_FALLBACK_DELAY_MS = 80;
export const SLIDE_OVER_ANIMATION_DURATION_MS = 240;
export const CHAT_WARM_OPEN_TIMEOUT_MS = 1200;

export const inferSigningAlgorithm = (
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
