import type { ReactNode } from 'react';
import type {
  AgentExamplePhrase,
  ChatUIMode,
  Provider,
  ProviderModelSettings,
  RuntimeApi,
  SessionConversation,
  SessionMessageAttachment,
  ToolId,
} from '@aglit-ai/types';
import type { ApiAgent } from '../../../types/api';
import type { Agent } from '../../../stores/agentStore';

export const ROOT_EMPLOYEE_ID = 'root-agent';

// Re-export ChatUIMode from @aglit-ai/types for backwards compatibility
export type { ChatUIMode } from '@aglit-ai/types';

/** @deprecated Use ChatUIMode instead */
export type ChatDialogMode = ChatUIMode;

export type StreamPreferences = {
  browser: boolean;
  app: boolean;
  desktop: boolean;
  terminal: boolean;
};

export type InitialRemoteSurface = 'computer' | 'terminal' | 'file-editor';

type ChatDialogApiConfig = {
  /**
   * Build the REST path for creating a new session.
   * Return a truthy string to override the default `/sessions/init` endpoint.
   */
  buildInitSessionPath?: (
    employeeId: string | null | undefined,
    provider?: Provider
  ) => string | null | undefined;
  /**
   * Build the REST path for stopping a running chat session.
   */
  buildStopChatPath?: (sessionId: string, employeeId: string) => string | null | undefined;
};

export const remoteChatSessionApi: ChatDialogApiConfig = {
  buildInitSessionPath: employeeId => employeeId ? '/chats/init' : null,
  buildStopChatPath: sessionId => `/chats/${encodeURIComponent(sessionId)}/stop`,
};

export type ChatDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  employeeId: string;
  deviceId?: string | null;
  mode?: ChatUIMode;
  /**
   * When true, renders in compact floating window mode with a simplified header.
   * Used by the windowed mode overlay window.
   */
  windowed?: boolean;
  initialMessage?: string;
  initialClientMessageId?: string | null;
  initialAttachments?: ChatAttachmentPayload[] | null;
  initialAutopilotEnabled?: boolean;
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
  sessionId?: string | null;
  initialSession?: SessionConversation | null;
  /** Keep the empty timeline non-interactive while an existing conversation hydrates. */
  conversationLoading?: boolean;
  /** Render the cached/empty chat surface immediately while hydration continues in the background. */
  suppressConversationLoadingState?: boolean;
  /** Keeps docked readers on their current page while the card is offscreen. */
  onReadingHistoryChange?: (readingHistory: boolean) => void;
  messagePlaceholder?: string;
  allowSessionActions?: boolean;
  inlineModeOverride?: boolean;
  streamPreferencesOverride?: Partial<StreamPreferences>;
  agentConfigOverride?: ApiAgent | Agent | null;
  hideToolEvents?: boolean;
  /** Show conversation and task references while keeping internal thoughts in the audit view. */
  conversationOnly?: boolean;
  showHiddenMessagesOverride?: boolean;
  useOverlayChrome?: boolean;
  /**
   * Applies chrome styling (border, background, shadow) around the chat container.
   * Disable for full-page remote chat surfaces where the dialog shell is redundant.
   */
  useCardChrome?: boolean;
  /** Hide the standard session header (agent avatar + metadata). */
  hideHeader?: boolean;
  /** Optional header rendered only inside the chat pane, not across the stream row. */
  draftWorkingDirectory?: string;
  draftModelPicker?: import('../shared/ChatModelPicker').ChatModelPickerProps;
  headerOverride?: ReactNode | ((controls: {
    settingsId: string | null;
    blank: boolean;
    modelPicker?: import('../shared/ChatModelPicker').ChatModelPickerProps;
  }) => ReactNode);
  /**
   * Dialog layout preset.
   * - `desktop`: default desktop chat layout
   * - `workspace`: remote/workspace layout that supports wide split stream + chat UI
   * - `public`: legacy alias for `workspace`
   */
  layout?: 'desktop' | 'workspace' | 'public';
  allowAgentNavigation?: boolean;
  headerVariant?: 'default' | 'publicChat';
  suppressHeaderBorder?: boolean;
  onBack?: (() => void) | null;
  sessionApiConfig?: ChatDialogApiConfig;
  forkSessionId?: string | null;
  sessionContext?: string | null;
  providerArgs?: string[];
  containerClassName?: string;
  onSessionIdChange?: (sessionId: string | null) => void;
  /** Keep a blank composer mounted until the first turn reaches the provider. */
  waitForFirstTurn?: boolean;
  /**
   * Callback fired after a chat is successfully deleted.
   * Use this to handle navigation (e.g., close webview on mobile, redirect on web).
   */
  onChatDeleted?: () => void;
  /**
   * When true, skip auto-enabling overlay mode when the dialog opens.
   * Used when restoring dialog from overlay (e.g., stream click or expand button).
   */
  skipAutoOverlay?: boolean;
  /**
   * When true, skip playing the intro phrase when avatar loads.
   * Used when summoned via wake word with a message - user already spoke.
   */
  skipIntroPhrase?: boolean;
  /**
   * Wake word summon message to dispatch immediately when windowed mode opens.
   * Used when summoned via wake word - bypasses store to avoid timing issues.
   */
  summonMessage?: string;
  /**
   * True when the session is opened via wake word summon (avoid prewarm greeting).
   */
  summonedViaWakeWord?: boolean;
  /**
   * Stream ID to expand when dialog opens.
   * Used when opening from overlay stream click.
   */
  initialActiveStreamId?: string | null;
  /**
   * Session that owns the visible stream when it differs from the chat session.
   * Used by remote desktop pages so hidden WebRTC stream sessions do not become
   * the user-visible chat session.
   */
  publicStreamSessionId?: string | null;
  /**
   * Controls whether the public/remote split layout shows the chat pane.
   * When false, the stream pane stays mounted full-screen so remote desktop
   * pages can reveal chat without recreating the WebRTC viewer.
   */
  publicChatPaneOpen?: boolean;
  /**
   * Show the stream header Chat action in public/remote stream panes.
   */
  allowPublicStreamChatButton?: boolean;
  /**
   * Render only the chat UI even when using public chrome. Dedicated desktop
   * and terminal pages use this to keep their existing stream host mounted.
   */
  suppressPublicStreamPane?: boolean;
  /** Fit the page-owned desktop viewer into this presentation slot without another peer. */
  onAvatarMonitorTargetChange?: (target: HTMLElement | null) => void;
  /** Preview owned by the surrounding stream stage, sharing the normal thumbnail row. */
  additionalStreamPreview?: ReactNode;
  /** Device participants already read by the enclosing chat dock. */
  streamParticipants?: RuntimeApi.ChatDesktopParticipant[];
  /**
   * Select the outer desktop stage, optionally for a different stream owner.
   */
  onRequestStreamSelect?: (owner?: { employeeId: string; deviceId: string }) => void;
  /**
   * Keep the selected live-media subtree mounted while a dock-owned chat changes presentation.
   * Route updates can transiently clear public-pane selection during mini/fullscreen handoff.
   */
  preserveLiveStreamOnPresentationChange?: boolean;
  /**
   * Opens the shared remote chat dialog with a remote surface already selected.
   * This is used by `/computer` and `/terminal` compatibility routes so those
   * routes do not maintain separate stream page implementations.
   */
  initialRemoteSurface?: InitialRemoteSurface | null;
  /**
   * Callback fired when the UI mode (text/voice) changes.
   * Used by remote chat to persist the default mode preference.
   */
  onModeChange?: (mode: ChatUIMode) => void;
  /**
   * Override the microphone button behavior in the input panel.
   * - "voice": mic toggles full voice mode
   * - "dictation": mic toggles dictation in text mode
   */
  voiceInputModeOverride?: 'voice' | 'dictation';
  /**
   * When false, hide the "capture app" option in the attachment menu.
   * Useful for remote/mobile embeds where desktop app capture is unavailable.
   */
  allowAppCapture?: boolean;
  /**
   * When false, hide the "capture camera" option in the attachment menu.
   */
  allowCameraCapture?: boolean;
  /**
   * When false, hide the "capture audio" option in the attachment menu.
   */
  allowAudioCapture?: boolean;
  /**
   * When false, hide the "record video" option in the attachment menu.
   */
  allowVideoCapture?: boolean;
  /**
   * When false, hide the "sketch" option in the attachment menu.
   */
  allowSketchCapture?: boolean;
  /**
   * Wake words for voice activation.
   * Passed from overlay init to ensure wake words are available immediately.
   */
  wakeWords?: string[];
};

export type ChatAgentSummary = {
  id: string;
  name?: string;
  shortDescription?: string;
  description?: string;
  systemPrompt?: string;
  memoryEnabled?: boolean;
  riskInstructions?: string;
  picture?: string | null;
  examplePhrases?: AgentExamplePhrase[];
  introductionPhrases?: string[];
  fillerPhrases?: string[];
  version?: number | null;
  toolIds?: ToolId[];
  tools?: unknown[];
  permissions?: unknown;
  devices?: unknown;
  equipment?: unknown;
  deviceAccess?: unknown;
  /** Security config with profile IDs for browser, terminal, and desktop app */
  securityConfig?: {
    browserProfileId?: string;
    desktopAppProfileId?: string;
  };
  /** Provider settings (chat/vision provider and model) */
  providerSettings?: ProviderModelSettings;
  /** Wake words for voice activation */
  wakeWords?: string[];
};

// ============================================================================
// Types extracted from ChatDialog.tsx
// ============================================================================

/** Pending attachment with file and preview URL */
export type PendingAttachmentState = SessionMessageAttachment & {
  file: File;
  previewUrl: string | null;
};

export type ChatAttachmentPayload = SessionMessageAttachment & {
  mimeType: string;
  size: number;
  base64: string;
  localUri?: string | null;
};

export type AttachmentPayload = ChatAttachmentPayload;

/** Phoneme timing for TTS lip sync */
export interface TTSPhoneme {
  phoneme: string;
  start: number;
  end: number;
}

/** Coordinates for tool annotations (click positions, window bounds) */
export type AnnotationCoordinates = {
  x?: number;
  y?: number;
  windowCoordinates?: { x?: number; y?: number };
  windowBounds?: { x?: number; y?: number; width?: number; height?: number };
};

/** Bounds with required size dimensions */
export type BoundsWithSize = {
  x?: number;
  y?: number;
  width: number;
  height: number;
};

/** Flexible bounds type for parsing */
export type BoundsLike =
  | {
      x?: number | null;
      y?: number | null;
      width?: number | null;
      height?: number | null;
    }
  | undefined
  | null;
