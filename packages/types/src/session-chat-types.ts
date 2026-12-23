import type { LiveStream, WindowIdentity } from './live-stream-types';
import type { GlobalMemoryOperation } from './memory/entity-memory-types';
import type { ProviderModelSettings, ProviderReasoningEffort } from './provider-types';
import type { MessageAuthor, NativeUserInputRequest, NativeUserInputAnswers } from './generated/runtime-api-types';
export type { NativeUserInputRequest, NativeUserInputAnswers } from './generated/runtime-api-types';

// ============================================================================
// Branded Session ID Type
// ============================================================================

/**
 * Branded chat session ID type - prevents accidental mixing with language codes or other strings.
 * Use `asChatSessionId()` to create branded values from validated strings.
 */
export type BrandedChatSessionId = string & { readonly __brand: 'ChatSessionId' };

/**
 * Convert a validated session ID string to a branded type.
 * Only use after validation - this is a type assertion helper.
 */
export function asChatSessionId(sessionId: string): BrandedChatSessionId {
  return sessionId as BrandedChatSessionId;
}

// ============================================================================
// Hidden Session Constants
// ============================================================================

/**
 * Session ID used for ephemeral/hidden sessions that should not appear
 * in conversation history. Used by voice intent classifier, approval handler, etc.
 */
export const HIDDEN_SESSION_ID = 'hidden';

/**
 * Agent ID prefix for voice intent classifier agents.
 * These agents and their sessions should be filtered from UI.
 */
export const INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-intent-classifier';

/**
 * Agent ID prefix for voice approval intent classifier agents.
 */
export const APPROVAL_CLASSIFIER_AGENT_PREFIX = 'voice-approval-intent-classifier';

/**
 * Agent ID prefix for agent learning agents (session learning, tool builder).
 * These agents and their sessions should be filtered from UI unless showHiddenChats is enabled.
 */
export const AGENT_LEARNING_AGENT_PREFIX = 'agent-learning-';

/**
 * Check if a session ID represents a hidden/ephemeral session.
 */
export function isHiddenSessionId(sessionId: string | null | undefined): boolean {
  if (!sessionId) return sessionId === '';
  return (
    sessionId === HIDDEN_SESSION_ID || sessionId === '' || sessionId.startsWith('proof-verifier-')
  );
}

/**
 * Check if an agent ID represents a hidden/ephemeral agent.
 */
export function isHiddenEmployeeId(employeeId: string | null | undefined): boolean {
  if (!employeeId) return false;
  return (
    employeeId.startsWith(INTENT_CLASSIFIER_AGENT_PREFIX) ||
    employeeId.startsWith(APPROVAL_CLASSIFIER_AGENT_PREFIX) ||
    employeeId.startsWith(AGENT_LEARNING_AGENT_PREFIX) ||
    employeeId === 'completion-proof-verifier' ||
    employeeId.startsWith('completion-proof-verifier')
  );
}

// ============================================================================
// Chat UI Mode Types
// ============================================================================

/**
 * Chat UI mode - the actual mode used by the UI.
 * 'text' = text chat mode
 * 'voice' = voice mode with avatar
 */
export type ChatUIMode = 'text' | 'voice';

/**
 * Chat mode parameter - used for URL parameters and API calls.
 * Includes legacy values for backwards compatibility.
 * 'text' | 'chat' = text chat mode (chat is legacy)
 * 'voice' | 'speak' = voice mode with avatar (speak is legacy)
 */
export type ChatModeParam = 'text' | 'voice' | 'chat' | 'speak';

/**
 * All valid chat mode values (union of UI mode and legacy params).
 */
export const CHAT_MODE_PARAM_VALUES = ['text', 'voice', 'chat', 'speak'] as const;

/**
 * Normalize a chat mode parameter to the canonical ChatUIMode.
 * 'speak' -> 'voice', 'chat' -> 'text'
 */
export function normalizeChatModeParam(
  mode: ChatModeParam | string | null | undefined
): ChatUIMode | null {
  if (mode === 'voice' || mode === 'speak') {
    return 'voice';
  }
  if (mode === 'text' || mode === 'chat') {
    return 'text';
  }
  return null;
}

/**
 * Check if a value is a valid chat mode parameter.
 */
export function isValidChatModeParam(value: unknown): value is ChatModeParam {
  return typeof value === 'string' && CHAT_MODE_PARAM_VALUES.includes(value as ChatModeParam);
}

// ============================================================================
// Session Types
// ============================================================================

/**
 * Session-based chat types for reconstructing conversation history
 * from filesystem session data.
 *
 * These types are used to build the recent conversations UI by scanning
 * ~/.aglit-ai/sessions/<session-id>/ directories.
 */

/**
 * Represents an active provider invocation session.
 * This type is used for the real-time active sessions stream.
 */
export interface ActiveSessionSnapshot {
  /** Persisted scheduler task owning this invocation, when present. */
  taskId?: string;
  streamId: string;
  employeeId: string;
  sessionId?: string;
  startTime: number;
  status?: 'starting' | 'active' | 'stopped' | 'ended';
  executionStatus?: ConversationSummary['executionStatus'];
  lastActivity?: number;
  agentName?: string;
  title?: string;
  provider?: string;
  /** Whether the provider process backing this invocation is currently alive */
  providerProcessAlive?: boolean;
  /** Whether the session is waiting for user approval (tool or permission) */
  hasPendingApproval?: boolean;
  /** Pending approval payload used to rebuild approval UI after refresh/reconnect */
  pausedAction?: SessionPausedAction | null;
  /** Whether the session has encountered errors */
  hasErrors?: boolean;
  /** Prewarm invocation awaiting its first user message */
  prewarm?: boolean;
  /** Whether the session is paused awaiting the next user message */
  awaitingUserMessage?: boolean;
  /** Whether the session is paused awaiting user input */
  pausedByUser?: boolean;
  /** Why a started turn has produced nothing yet, in plain words. Absent once output arrives. */
  startupStatus?: {
    code: 'starting' | 'waiting_history' | 'waiting_model' | 'model_retry';
    text: string;
    since: number;
  };
  /** Latest preview/proof frame for active task/session cards */
  recentPreviewFramePath?: string | null;
  previewFramePath?: string | null;
  screenshotPath?: string | null;
}

/** Current invocation state delivered when an authenticated per-chat stream connects. */
export interface SessionActivitySnapshotEvent {
  type: 'session_activity';
  sessionId: string;
  snapshot: ActiveSessionSnapshot;
}

type AttachmentIdentity = Partial<
  Pick<
    WindowIdentity,
    'appId' | 'appName' | 'windowId' | 'tabId' | 'windowName' | 'tabName' | 'appIcon'
  >
>;

/**
 * Canonical, strongly-typed presentation payload for tool UI rendering.
 * Backend should populate this shape; UI should render from this shape directly.
 */
export interface ToolPresentation {
  /** Backend-selected visual body; diagnostics remain in the audited tool result. */
  previewKind?: 'live_stream';
  /** Canonical tool identifier (for example: p1_browser, custom_web_google_sheets) */
  resolvedToolId: string;
  /** Human-friendly display label for the tool (for example: Google, Photos) */
  displayName: string;
  /** Optional action label (for example: Type in Google, View Recent Photos) */
  actionLabel?: string | null;
  /** Optional icon source (data URI, asset path, or URL) */
  appIcon?: string | null;
  /** Optional application identifier (bundle id/app id) */
  appId?: string | null;
}

/** An audited destination for a tool receipt. Presence never executes the task. */
export interface ToolPreviewNavigation {
  kind: 'chat';
  path: string;
  sessionId: string;
  employeeId: string;
  deviceId: string;
}

/**
 * Represents a pending or recently resolved action that paused the session flow
 */
export interface SessionPausedAction extends AttachmentIdentity {
  /** The original tool call ended. The pending record can still be rejected. */
  executionDisconnected?: boolean;
  id: string; // Unique identifier for the paused action (tool execution id or permission request id)
  type: 'tool' | 'permission' | 'manual'; // Kind of action that is paused
  status: 'pending' | 'approved' | 'rejected'; // Current status for the paused action lifecycle
  createdAt: Date; // When the action was paused awaiting user input
  updatedAt?: Date; // When the action was resolved (approved/rejected)
  employeeId: string; // Agent owning the paused action
  sessionId?: string; // Session that contains the paused action (may be absent for detached flows)
  tool?: {
    name: string; // Requested tool name (as emitted by the provider)
    presentation: ToolPresentation; // Canonical UI presentation payload
    arguments: Record<string, any>; // Tool arguments payload captured when paused
    metadata?: Record<string, any>; // Normalized preview metadata for paused tool rendering
  };
  streamId?: string; // Optional stream identifier associated with the pending action
  manualActions?: Array<{ id: string; label: string; payload?: Record<string, any> }>; // Manual action choices
  chosenActionId?: string; // Selected manual action id (after resolution)
  userInputRequest?: NativeUserInputRequest;
  userInputAnswers?: NativeUserInputAnswers;
  permission?: {
    permissionType: 'accessibility' | 'screen_recording' | 'microphone' | 'camera' | 'location';
    title: string; // Title for the permission dialog
    description: string; // Description explaining why the permission is needed
    instructions?: string; // Instructions on how to grant the permission
  };
  message?: string; // Optional human readable description surfaced to the UI
  approvalRequest?: string; // LLM-generated natural approval request (e.g., "Let me open Chrome — sound good?")
  riskScore?: number; // LLM-generated risk score used by Intelligent Approval (0-100)
  /** Optional session-scoped image chosen by the caller to explain an opaque approval action. */
  approvalImage?: string;
  approvalResource?: import('./approval-resource').ApprovalResource;
}

/**
 * Native approvals are the only paused actions that may render approval controls.
 * Manual actions are durable user-input waiters and must stay on the normal chat-input path.
 */
export const isNativeApprovalPausedAction = (
  action: SessionPausedAction | null | undefined
): action is SessionPausedAction & { type: 'tool' | 'permission' } =>
  action?.type === 'tool' || action?.type === 'permission';

/**
 * Recording information for browser/desktop sessions
 */
export interface SessionRecording {
  streamId: string; // Stream ID this recording belongs to
  streamType: 'browser' | 'app' | 'desktop'; // Type of stream recorded
  recordingPath: string; // Path to the video file
  startTime: Date; // When recording started
  endTime?: Date; // When recording ended
  duration?: number; // Duration in milliseconds
  thumbnail?: string; // Path to thumbnail image (screenshot with play button overlay)
}

/**
 * Session-level context information
 */
/** One side of a task hand-off. `model` and `reasoningEffort` name what that agent ran
 * when the task moved; older records omit them and readers fall back to message metadata. */
export type TaskReassignmentParty = {
  sessionId: string; employeeId: string; deviceId: string; name?: string;
  model?: string; reasoningEffort?: string;
};
export type TaskReassignmentActivity = {
  id: string;
  at: number;
  source: TaskReassignmentParty;
  destination: TaskReassignmentParty;
};

export interface SessionModelUsage {
  turns?: number;
  questions?: number;
  failedTurns?: number;
  stuckIncidents?: number;
  toolCalls?: number;
  failedToolCalls?: number;
  approvalsRequested?: number;
  approvalsApproved?: number;
  approvalsRejected?: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | null;
  estimatedCostUsd: number | null;
  models: string[];
}

/** A page a project commits in `.aglit/surface.json` to show beside the live device. */
export interface ProjectSurface {
  title: string;
  /** HTTPS page shown in an iframe. A display destination only: it grants no access. */
  url: string;
  /** The project's page per environment, when it lists them. `url` is then the first of these. */
  environments?: { dev?: string; staging?: string; production?: string };
  /** Set when an address is this computer's own `http://localhost` page, which Aglit carries to the viewer. */
  local?: { id: string; deviceId: string; employeeId: string };
}

export interface SessionContext {
  usage?: SessionModelUsage;
  /** The project's own page, or null when the project has none. */
  projectSurface?: ProjectSurface | null;
  /** Folder name for the saved project binding, or null when no project was selected. */
  projectFolderName?: string | null;
  /** The initial messages and latest tool preview were read together. */
  compactHistory?: boolean;
  /** Authenticated routing hint; the destination must be independently authorized. */
  /** `name` is the receiving computer's display name, when the handoff recorded it. */
  reassignmentTarget?: { sessionId: string; employeeId: string; deviceId: string; name?: string };
  /** Set on a team hand-off view read through another computer that held this task. */
  handoffRelayDeviceId?: string;
  taskReassignmentHistory?: TaskReassignmentActivity[];
  /** Verified receipt returned only by a historical handoff read. */
  historyHandoffId?: string;
  /** Authenticated history-reader metadata; these fields grant no access or resume authority. */
  nativeHistory?: boolean;
  nativeHistoryReadOnly?: boolean;
  nativeThreadId?: string;
  nativeSourceSessionId?: string;
  nextMessageCursor?: string | null;
  /** Persistent session-scoped cover. Takes precedence over automatic tool previews. */
  coverImageAssetUri?: string | null;
  /** Latest persisted tool preview, used when no explicit cover is selected. */
  recentPreviewFramePath?: string | null;
  /** Canonical stand-up designation; an explicit user star choice takes precedence. */
  defaultStarred?: boolean;
  /** Explicit session reasoning choice; null resets inheritance to the current agent default. */
  reasoningEffortOverride?: ProviderReasoningEffort | null;
  /** Provenance for the displayed conversation title. Only `explicit` was persisted intentionally. */
  titleSource?: 'explicit' | 'first_message' | 'external_mcp' | 'tool' | 'session_id';
  workspaceId?: string; // Workspace reference this session was started under
  /** Runtime routing identity projected by the authenticated reader; grants no access. */
  deviceId?: string;
  /** Linked task identity projected by the session history reader. Not authorization. */
  taskId?: string;
  project?: string; // Working directory/project path
  totalMessages?: number; // Total number of persisted conversation messages
  loadedMessageCount?: number; // Number of messages loaded in the current response window
  hasOlderMessages?: boolean; // Whether older messages are available beyond the current window
  nextMessageOffset?: number; // Newest-offset to request for older messages
  totalToolCalls?: number; // Total number of tool executions
  loadedToolExecutionCount?: number; // Number of tool executions loaded in the current response window
  hasOlderToolExecutions?: boolean; // Whether older tool executions are available beyond the current window
  nextToolExecutionOffset?: number; // Newest-offset to request for older tool executions
  hasError?: boolean; // Whether any tool execution failed
  hasPendingApproval?: boolean; // Whether any tool execution is awaiting approval
  providerSettings?: ProviderModelSettings; // Preferred chat/vision provider+model for this session
  agentVersion?: number; // Agent version used in this session
  toolIds?: string[]; // Tool IDs snapshot captured at session start
  securitySnapshot?: SessionSecuritySnapshot; // Security profile snapshot for this session
  profiles?: {
    browserProfileId?: string;
    terminalProfileId?: string;
    desktopAppProfileId?: string;
  };
  remoteAuth?: {
    authMode?: 'email' | 'user';
    userEmail?: string;
    /** Explicit user preference for email copies of non-email-originated responses. */
    emailNotificationsEnabled?: boolean;
  };
  /** Email of the user who originally requested this chat or task. */
  requestedByEmail?: string;
  channel?: 'local' | 'public-chat' | 'user-chat' | 'remote-mcp' | 'task';
  /** Agent mode: auto-approve tools without user confirmation */
  autoApproveTools?: boolean;
  toolApprovalMode?: 'intelligent' | 'read_only' | 'all';
  /** Voice mode: session uses voice/avatar mode */
  voiceMode?: boolean;
  /** Scene state for avatar mode (3D objects, background, lighting) */
  sceneState?: SessionSceneState;
  /** Last displayed dialog content in avatar mode (for persistence across session reopen) */
  lastDialogContent?: string | null;
  /** Audio path for the last spoken dialog (if available) */
  lastDialogAudioPath?: string | null;
  /** Last dialog content classification for styling/presentation */
  lastDialogKind?: 'assistant' | 'tool' | 'reasoning' | 'spoken' | 'system' | 'other';
  /** Timestamp (ms) when lastDialogContent was last updated */
  lastDialogUpdatedAt?: number;
  /** Hide session from conversation lists until a user message is logged. */
  hiddenUntilUserMessage?: boolean;
  /** Prewarm flag indicating the session is waiting for its first user message. */
  awaitingUserMessage?: boolean;
  /** Optional greeting to show while awaiting the first user message. */
  prewarmGreeting?: string | null;
  /** Suggested example phrases to show while awaiting the first user message. */
  prewarmExamplePhrases?: string[];
  /** Current tool-authored follow-ups; each update replaces the prior list. */
  followUpSuggestions?: string[];
  followUpSuggestionsUpdatedAt?: string;
  /** Last visible user/assistant message timestamp in epoch ms. */
  lastMessageActivity?: number;
  /** First user message snippet used for recent-conversation preview text. */
  recentPreviewFirstMessage?: string;
  /** Latest assistant/reason/final message snippet used for recent-conversation preview text. */
  recentPreviewLatestMessage?: string;
  /** Kind of latest preview snippet (thought/reason/message/respond_to_user). */
  recentPreviewLatestKind?: string;
  /** Whether the latest preview snippet should be rendered as reasoning (italic). */
  recentPreviewLatestIsReasoning?: boolean;
  /** All agents that contributed entries to this shared session. */
  participantEmployeeIds?: string[];
  /** Display names for the agents that contributed entries to this shared session. */
  participantAgentNames?: string[];
  /** Emails invited to send messages in this chat. */
  participantEmails?: string[];
  /** Live team memberships, separate from invitations and never persisted as grants. */
  squadParticipantEmails?: string[];
  /** UI-only marker for placeholder session snapshots while explicit session hydration is pending. */
  __aglitPlaceholderSnapshot?: boolean;
}

/**
 * Persisted scene state for avatar sessions
 */
export interface SessionSceneState {
  background?: {
    type: 'color' | 'image';
    color?: string;
    imageUrl?: string;
  } | null;
  lighting?: {
    ambient?: { color?: string; intensity?: number };
    directional?: {
      color?: string;
      intensity?: number;
      position?: { x: number; y: number; z: number };
    };
  } | null;
  spawnedObjects: Array<{
    id: string;
    type: 'box' | 'sphere' | 'cylinder' | 'plane' | 'model';
    modelUrl?: string;
    position?: { x: number; y: number; z: number };
    scale?: { x: number; y: number; z: number };
    rotation?: { x: number; y: number; z: number };
    color?: string;
    texture?: string;
  }>;
}

export interface SessionSecurityProfileSnapshot {
  id?: string;
  name?: string;
  description?: string;
  allowedOrigins?: string[];
  allowedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedAppIds?: string[];
}

export interface SessionSecuritySnapshot {
  browserProfile?: SessionSecurityProfileSnapshot;
  terminalProfile?: SessionSecurityProfileSnapshot;
  desktopAppProfile?: SessionSecurityProfileSnapshot;
}

export interface SessionBugReport {
  name: string;
  description: string;
  date: string;
  stacktrace: string;
}

export type BugReportSource = 'agent-finalize' | 'user-submitted';

export interface AggregatedBugReport {
  id: string;
  bug: SessionBugReport;
  recordedAt: string;
  source: BugReportSource;
  employeeId?: string;
  agentName?: string;
  sessionId?: string;
  sessionTitle?: string;
  provider?: string | null;
  model?: string | null;
  reporterEmail?: string | null;
  reporterName?: string | null;
}

/**
 * Represents a complete conversation session reconstructed from filesystem data
 */
export interface SessionConversation {
  id: string; // session-id (e.g., "session-1759295727504-a9963ewue")
  employeeId: string; // Agent this session belongs to
  agentName: string; // Display name of the agent
  sessionPath: string; // Full path to session directory
  startTime: Date; // When the session was created
  lastActivity: Date; // Last tool execution or message timestamp
  title: string; // Generated from first message or tool use
  taskId?: string; // Optional task identifier associated with the session
  messages: SessionMessage[]; // Chronological conversation messages
  toolExecutions: ToolExecutionRecord[]; // Tool execution history
  pausedAction?: SessionPausedAction | null; // Currently paused action awaiting approval (if any)
  pendingApprovals?: SessionPausedAction[]; // All unresolved native tool approvals in this chat
  recordings?: SessionRecording[]; // Video recordings from browser/desktop sessions
  sessionContext: SessionContext;
  /** @deprecated Use sessionContext instead */
  metadata?: SessionContext;
  liveStreamSnapshots?: Record<string, LiveStream>;
  /** Agent-reported bugs captured during session finalization */
  bugs?: SessionBugReport[];
}

/**
 * Individual message in a session conversation
 */
export interface SessionMessageAttachment extends AttachmentIdentity {
  name: string;
  mimeType?: string;
  size?: number;
  renderAs?: 'image' | 'audio' | 'video' | 'html' | 'model3d' | 'file';
  previewUrl?: string;
  previewPath?: string;
  previewSessionAssetUri?: string;
  previewRelativePath?: string;
  sessionAssetUri?: string;
  relativePath?: string;
  localUri?: string | null;
  url?: string;
}

export interface RespondToUserAttachmentInput {
  path?: string;
  url?: string;
  name?: string;
  label?: string;
  mimeType?: string;
  renderAs?: 'image' | 'audio' | 'video' | 'html' | 'model3d' | 'file';
  previewUrl?: string;
  previewPath?: string;
}

/**
 * Status for user messages in the conversation
 * - 'queued': Message is waiting to be sent (follow-up during active response)
 * - 'sent': Message has been sent to the agent
 */
export type SessionMessageStatus = 'queued' | 'sent';

/** Shape validation only: an author record never supplies authentication or authority. */
export function isMessageAuthor(value: unknown): value is MessageAuthor {
  if (!value || typeof value !== 'object') return false;
  const author = value as Record<string, unknown>;
  return ['agent', 'user', 'system', 'unknown'].includes(String(author.kind)) &&
    typeof author.id === 'string' && Boolean(author.id.trim()) &&
    typeof author.displayName === 'string' && Boolean(author.displayName.trim());
}

/** New user-role timeline writes must identify their actual sender.
 * Historical reads remain compatible with messages that predate attribution.
 * System and unknown authors are explicit; a provider role is not a human identity.
 */
export interface UserMessageInput {
  content: string;
  timestamp: Date;
  metadata: Record<string, unknown> & { author: MessageAuthor };
}

export interface SessionMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  sessionId?: string; // Session that owns this message
  toolUseId?: string; // Links to specific tool execution
  hidden?: boolean; // Whether message should be hidden by default
  attachments?: SessionMessageAttachment[];
  metadata?: Record<string, unknown> & { author?: MessageAuthor };
  /**
   * Message type for rendering:
   * - 'thought': LLM direct output (shown with gradient effect while streaming)
   * - 'message': Final answer from p1_system respond_to_user (white text, no animation)
   * If not specified, defaults to 'thought' for assistant messages
   */
  messageType?: 'thought' | 'message';
  /** @deprecated Use messageType instead. True if this is the finalized message. */
  finalized?: boolean;
  /** Unique identifier for this message */
  id?: string;
  /**
   * Client-generated unique ID for deduplication and status tracking.
   * Used to match queued messages when they are sent.
   */
  clientMessageId?: string;
  /**
   * Status of user messages:
   * - 'queued': Follow-up message waiting for current response to finish
   * - 'sent': Message has been sent to the agent
   * Only relevant for user messages. Defaults to 'sent' if not specified.
   */
  status?: SessionMessageStatus;
  /** Child chat sessions spawned from this message via p1_chat. */
  subtasks?: SubsessionSummary[];
}

export interface SubsessionSummary {
  parentSessionId: string;
  parentMessageId?: string;
  parentToolExecutionId: string;
  toolPresentation?: ToolPresentation;
  childSessionId: string;
  childEmployeeId: string;
  childDeviceId?: string;
  taskId?: string;
  ticketId?: string;
  taskStatus?: string;
  title: string;
  status: 'queued' | 'active' | 'paused' | 'completed' | 'error';
  createdAt: string;
  lastActivity: string;
  messageCount: number;
  toolExecutionCount: number;
  preview?: string;
}

/**
 * Type of item in the session todo list
 */
export type SessionTodoItemType = 'message' | 'todo';

/**
 * Status for session todo items
 */
export type SessionTodoItemStatus =
  | 'pending'
  | 'processing'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

/**
 * Reason category for cancelled todo items
 */
export type SessionTodoCancelledType =
  | 'not_possible' // Task cannot be done (missing permissions, external blocker, etc.)
  | 'no_longer_needed' // Task is obsolete or superseded
  | 'user_cancelled' // User explicitly cancelled the task
  | 'blocked' // Blocked by another task/dependency
  | 'error' // Failed due to an error
  | 'other'; // Other reason

/**
 * Proof that a todo was completed.
 * The primary proof may be image, video, audio, or another scoped session asset.
 * A separate image thumbnail is retained for image-only notifications and compact proof cards.
 * Legacy fields remain so existing stored todos can still render without migration.
 */
export interface SessionTodoProof {
  /** Stable proof identifier: the source tool execution ID or the primary media asset URI. */
  id: string;
  /** Proof source label for display. */
  toolName: string;
  /** Human-readable display name for the tool */
  displayName?: string;
  /** Timestamp when the proof was captured (ms since epoch) */
  timestamp: number;
  /** Human-readable description of how this proves completion */
  description?: string;
  /** Whether the tool execution was successful */
  success?: boolean;
  /**
   * Optional screenshot/frame path proving completion.
   * Can be a session asset URI/path or absolute host path that resolves to a session asset.
   */
  framePath?: string;
  /** Original image asset selected before an optional proof crop (legacy). */
  sourceFramePath?: string;
  /** Canonical primary proof asset URI. */
  assetUri?: string;
  /** MIME type of the primary proof asset. */
  mimeType?: string;
  /** Image used for compact proof cards and image-only notification transports. */
  thumbnailAssetUri?: string;
  /** Optional normalized crop applied to framePath. */
  boundingBox?: { x: number; y: number; width: number; height: number };
  /**
   * Stream ID for finding the associated live stream.
   * This is persisted so the proof can still display the stream after session reload.
   * Typically the same as windowId for terminal/browser tools.
   */
  streamId?: string;
}

/**
 * A session todo item - can be a queued message or a task.
 * All items are displayed in FIFO order with their proof of completion.
 */
export interface SessionTodoItem {
  id: string;
  content: string;
  status: SessionTodoItemStatus;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
  completedAt?: string; // ISO timestamp - when completed or marked not_possible
  metadata?: Record<string, unknown>;
  /**
   * Type of item: 'message' (queued follow-up) or 'todo' (task to complete)
   * Defaults to 'message' for backwards compatibility
   */
  type?: SessionTodoItemType;
  /**
   * Proof that the item was completed (for status='completed').
   * References a ToolExecutionRecord which contains any frames/results.
   */
  proof?: SessionTodoProof;
  /**
   * Agent-authored explanation of what changed and how this todo was completed.
   * Required for newly completed todos and used as the completion notification body.
   */
  completionSummary?: string;
  /**
   * Category of cancellation (for status='cancelled')
   */
  cancelledType?: SessionTodoCancelledType;
  /**
   * Human-readable reason for cancellation (for status='cancelled')
   */
  cancelledReason?: string;
  /** Most recent user-provided reason for reopening a resolved todo. */
  reopenReason?: string;
  /** ISO timestamp of the most recent reopen action. */
  reopenedAt?: string;
  /**
   * @deprecated Use cancelledReason instead
   * Reason why the task cannot be completed (for status='not_possible')
   */
  reasonNotPossible?: string;
  /**
   * Order index for FIFO sorting
   */
  order?: number;
}

/**
 * Status of a tool execution
 */
export type ToolExecutionStatus = 'pending' | 'executing' | 'completed' | 'error';

/**
 * Context for tool execution state tracking
 */
export interface ToolExecutionContext {
  /** Canonical tool identifier (e.g., p1_browser) */
  resolvedToolId?: string;
  /** Current execution status */
  status: ToolExecutionStatus;
  /** Tool source (mcp, first-party, etc.) */
  source?: string;
  /** Suppress local visual control indicators for remote-surface tool calls. */
  suppressControlIndicator?: boolean;
}

/**
 * Tool execution record from session tool-use logs
 */
export interface ToolExecutionRecord {
  id: string; // Unique ID (derived from filename)
  toolName: string; // Name of the tool executed
  arguments: Record<string, any>; // Tool input arguments
  result: any; // Tool execution result
  isError: boolean; // Whether execution resulted in error
  timestamp: Date; // When tool was executed
  filePath: string; // Path to the JSON file
  duration?: number; // Execution time in milliseconds (if available)
  toolExecutionContext?: ToolExecutionContext; // Execution state context
  presentation: ToolPresentation; // Canonical UI presentation payload
  metadata?: Record<string, any>; // Additional metadata captured during execution
  fullToolData?: any; // Original tool-use payload for debugging/JSON view
  requiresApproval?: boolean; // Whether this tool requires user approval before execution
  approvalStatus?: 'pending' | 'approved' | 'rejected'; // Approval state
  provider?: string; // Provider that emitted this tool execution (claude, mcp, etc.)
  source?: 'user' | 'automation'; // Origin of the tool execution (user = interact mode, automation = agent)
  [key: string]: unknown;
}

/**
 * Sanitized session context for remote list views - strips sensitive paths and profile info
 */
export interface SanitizedSessionContext {
  coverImageAssetUri?: string | null;
  providerSettings?: ProviderModelSettings;
  hasPendingApproval?: boolean;
  hasError?: boolean;
  remoteAuth?: {
    authMode?: 'email' | 'user';
    userEmail?: string;
    emailNotificationsEnabled?: boolean;
  };
  requestedByEmail?: string;
  channel?: 'local' | 'public-chat' | 'user-chat' | 'remote-mcp' | 'task';
  recentPreviewFramePath?: string;
  recentPreviewFirstMessage?: string;
  recentPreviewLatestMessage?: string;
  recentPreviewLatestKind?: string;
  recentPreviewLatestIsReasoning?: boolean;
  participantEmployeeIds?: string[];
  participantAgentNames?: string[];
}

/**
 * Summary for remote conversation list - uses sanitized types to avoid exposing sensitive data
 */
export interface RemoteConversationSummary {
  id: string;
  employeeId: string;
  agentName: string;
  title: string;
  lastActivity: Date;
  /** Last visible user/assistant message timestamp. */
  lastMessageActivity?: Date;
  messageCount?: number;
  toolExecutionCount?: number;
  hasErrors?: boolean;
  preview?: string; // First user message preview
  hasPendingApproval?: boolean;
  status?: 'active' | 'paused' | 'completed';
  sessionContext?: SanitizedSessionContext;
}

/**
 * Summary information for recent conversations list
 */
export interface ConversationSummary {
  id: string;
  employeeId: string;
  agentName: string;
  title: string;
  lastActivity: Date;
  /** Last visible user/assistant message timestamp. */
  lastMessageActivity?: Date;
  messageCount: number;
  toolExecutionCount: number;
  hasErrors: boolean;
  hasPendingApproval?: boolean;
  pausedAction?: SessionPausedAction | null;
  preview?: string; // First user message preview
  /** Session status: 'active' (running), 'paused' (awaiting approval), 'completed' (finished) */
  status?: 'active' | 'paused' | 'completed';
  /** Durable execution state; unlike status, this survives provider-process interruption. */
  executionStatus?: 'running' | 'queued' | 'resuming' | 'interrupted' | 'unfinished' | 'blocked' | 'completed';
  /** True while request_clarification is waiting for a user reply. */
  awaitingUserMessage?: boolean;
  sessionContext?: SessionContext;
}

/**
 * Metadata extracted from session directory structure
 */
export interface SessionMetadata {
  sessionId: string;
  employeeId: string;
  sessionPath: string;
  createdAt: Date;
  lastActivity: Date;
  hasBrowserData: boolean;
  hasTerminalData: boolean;
  hasToolUseData: boolean;
  hasConversationLog: boolean; // Whether the session timeline has any entries
}

/**
 * Entry in the session timeline log.
 * Note: the stored payload still supports both snake_case and camelCase tool fields.
 */
export interface ConversationLogEntry {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: string; // ISO 8601 timestamp
  hidden?: boolean;
  // Tool-specific fields (when role === 'tool')
  // snake_case variants (original schema)
  tool_name?: string; // Name of the tool executed
  tool_use_id?: string; // Unique ID for this tool execution
  is_error?: boolean; // Whether the tool execution resulted in an error
  // camelCase variants (used in session timeline entries)
  toolName?: string; // Name of the tool executed (camelCase variant)
  toolUseId?: string; // Unique ID for this tool execution (camelCase variant)
  isError?: boolean; // Whether the tool execution resulted in an error (camelCase variant)
  // Shared fields
  arguments?: Record<string, unknown>; // Tool arguments
  metadata?: {
    /** Authenticated sender retained when a hidden request is projected for display. */
    author?: MessageAuthor;
    /** Persisted clarification presentation and its validated session proof. */
    fromRequestClarificationTool?: boolean;
    /** Audited final reply produced by the respond_to_user tool. */
    fromRespondToUserTool?: boolean;
    /** Provider history and tool lifecycle presentation; these fields grant no approval. */
    fromProviderFinalAnswer?: boolean;
    providerThreadId?: string;
    providerTurnId?: string;
    providerItemId?: string;
    clientMessageId?: string;
    /** Original native input receipt identity; exact joins only, never authorization. */
    messageId?: string;
    nativeThreadId?: string;
    nativeTurnId?: string;
    nativeUserInputItemId?: string;
    isExecuting?: boolean;
    approvalStatus?: string;
    proof?: SessionTodoProof;
    /** Stable producer classification used by lifecycle and presentation filters. */
    source?: string;
    /** Exclude internal bookkeeping entries from provider conversation context. */
    excludeFromLLM?: boolean;
    /** Exclude internal bookkeeping entries from user-visible conversation history. */
    toolUse?: string; // Tool name if this message triggered tool use
    sessionId?: string;
    employeeId?: string;
    provider?: string; // LLM provider (claude, codex, etc.)
    model?: string; // Model name
    mode?: string; // Execution mode (one-shot, interactive, etc.)
    exitCode?: number; // Exit code for completed sessions
    duration?: number; // Duration in milliseconds
    attachments?: SessionMessageAttachment[];
    /** Message type: 'thought' for LLM output, 'message' for final answer */
    messageType?: 'thought' | 'message';
    /** Optional audio path for spoken responses (session asset path) */
    audioPath?: string;
  };
}

/**
 * Arguments for the p1_system respond_to_user action.
 * Used when extracting results from completed sessions.
 */
export interface SystemFinalizeArguments {
  action: 'respond_to_user';
  finalMessage: string;
  toolExecutionId?: string;
  tool_execution_id?: string;
  summary: string;
  feedback: string;
  overallScore: number;
  attachments?: RespondToUserAttachmentInput[];
  bugs: SessionBugReport[];
  globalMemoryUpdates?: GlobalMemoryOperation[];
  memories?: string;
  x_aglit_ai_tool_reason?: string;
  x_aglit_ai_tool_approval_image?: string;
  x_aglit_ai_risk_score?: number;
}

/**
 * Options for querying session history
 */
export interface SessionHistoryQuery {
  employeeId?: string; // Filter by specific agent
  limit?: number; // Max number of conversations to return
  offset?: number; // Number of newest matching conversations to skip
  sortBy?: 'startTime' | 'lastActivity' | 'title';
  sortOrder?: 'asc' | 'desc';
  includeMessages?: boolean; // Whether to include full message history
  includeToolExecutions?: boolean; // Whether to include tool execution details
  includeHidden?: boolean; // Include hidden/ephemeral sessions and agents
  workspaceId?: string; // Filter by workspace/reference id
  remoteAuthUserEmail?: string; // Filter by remote auth user email
}

/**
 * Response from session history API
 */
export interface SessionHistoryResponse {
  conversations: SessionConversation[] | ConversationSummary[];
  /** Authorized indexed defaults, independent of recent-history pagination. */
  defaultConversations?: SessionConversation[];
  totalCount: number;
  hasMore: boolean;
  scannedPaths: string[]; // Session directories scanned
  lastScanTime: Date;
}

/**
 * Search result from full-text conversation search
 */
export interface ConversationSearchResult {
  sessionId: string;
  employeeId: string;
  agentName?: string;
  ticketId?: string;
  title: string;
  snippet: string; // Text snippet with match highlighted
  lastActivity: Date;
  score: number; // BM25 relevance score (lower is better)
}


/**
 * Response from conversation search API
 */
export interface ConversationSearchResponse {
  success: boolean;
  results: ConversationSearchResult[];
  query: string;
  count: number;
}

export function sanitizeBugReports(
  value: unknown,
  options: { required?: boolean } = {}
): { bugs?: SessionBugReport[]; error?: string } {
  const { required = true } = options;

  if (typeof value === 'undefined') {
    return required
      ? {
          error:
            'bugs is required when finalizing the task. Provide [] if no bugs were encountered.',
        }
      : { bugs: undefined };
  }

  if (!Array.isArray(value)) {
    return {
      error: 'bugs must be an array of bug objects with name, description, date, and stacktrace.',
    };
  }

  const sanitized: SessionBugReport[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const rawEntry = value[index];
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      return {
        error: `Bug entry at index ${index} must be an object containing name, description, date, and stacktrace.`,
      };
    }

    const entry = rawEntry as Record<string, unknown>;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const description = typeof entry.description === 'string' ? entry.description.trim() : '';
    const date = typeof entry.date === 'string' ? entry.date.trim() : '';
    const stacktrace = typeof entry.stacktrace === 'string' ? entry.stacktrace.trim() : '';

    if (!name || !description || !date || !stacktrace) {
      return {
        error: `Bug entry ${index + 1} must include non-empty name, description, date, and stacktrace strings.`,
      };
    }

    sanitized.push({
      name,
      description,
      date,
      stacktrace,
    });
  }

  return { bugs: sanitized };
}
