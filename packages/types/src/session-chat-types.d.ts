import type { LiveStream, WindowIdentity } from './live-stream-types';
import type { ProviderModelSettings } from './provider-types';
/**
 * Session ID used for ephemeral/hidden sessions that should not appear
 * in conversation history. Used by voice intent classifier, approval handler, etc.
 */
export declare const HIDDEN_SESSION_ID = 'hidden';
/**
 * Agent ID prefix for voice intent classifier agents.
 * These agents and their sessions should be filtered from UI.
 */
export declare const INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-intent-classifier';
/**
 * Agent ID prefix for voice approval intent classifier agents.
 */
export declare const APPROVAL_CLASSIFIER_AGENT_PREFIX = 'voice-approval-intent-classifier';
/**
 * Check if a session ID represents a hidden/ephemeral session.
 */
export declare function isHiddenSessionId(sessionId: string | null | undefined): boolean;
/**
 * Check if an agent ID represents a hidden/ephemeral agent.
 */
export declare function isHiddenAgentId(agentId: string | null | undefined): boolean;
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
export declare const CHAT_MODE_PARAM_VALUES: readonly ['text', 'voice', 'chat', 'speak'];
/**
 * Normalize a chat mode parameter to the canonical ChatUIMode.
 * 'speak' -> 'voice', 'chat' -> 'text'
 */
export declare function normalizeChatModeParam(
  mode: ChatModeParam | string | null | undefined
): ChatUIMode | null;
/**
 * Check if a value is a valid chat mode parameter.
 */
export declare function isValidChatModeParam(value: unknown): value is ChatModeParam;
/**
 * Session-based chat types for reconstructing conversation history
 * from filesystem session data.
 *
 * These types are used to build the recent conversations UI by scanning
 * ~/.aglit-ai/agents/<agent-id>/sessions/<session-id>/ directories.
 */
/**
 * Represents an active provider invocation session.
 * This type is used for the real-time active sessions stream.
 */
export interface ActiveSessionSnapshot {
  streamId: string;
  agentId: string;
  sessionId?: string;
  startTime: number;
  status?: 'active' | 'stopped' | 'ended';
  lastActivity?: number;
  agentName?: string;
  title?: string;
  provider?: string;
  /** Whether the session is waiting for user approval (tool or permission) */
  hasPendingApproval?: boolean;
  /** Whether the session has encountered errors */
  hasErrors?: boolean;
}
type AttachmentIdentity = Partial<
  Pick<WindowIdentity, 'appId' | 'appName' | 'windowId' | 'windowName' | 'appIcon'>
>;
/**
 * Represents a pending or recently resolved action that paused the session flow
 */
export interface SessionPausedAction extends AttachmentIdentity {
  id: string;
  type: 'tool' | 'permission' | 'manual';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: Date;
  updatedAt?: Date;
  agentId: string;
  sessionId?: string;
  tool?: {
    name: string;
    displayName?: string;
    resolvedId?: string | null;
    arguments: Record<string, any>;
  };
  streamId?: string;
  manualActions?: Array<{
    id: string;
    label: string;
    payload?: Record<string, any>;
  }>;
  chosenActionId?: string;
  permission?: {
    permissionType: 'accessibility' | 'screen_recording' | 'microphone' | 'camera' | 'location';
    title: string;
    description: string;
    instructions?: string;
  };
  message?: string;
}
/**
 * Recording information for browser/desktop sessions
 */
export interface SessionRecording {
  streamId: string;
  streamType: 'browser' | 'app' | 'desktop';
  recordingPath: string;
  startTime: Date;
  endTime?: Date;
  duration?: number;
  thumbnail?: string;
}
/**
 * Session-level context information
 */
export interface SessionContext {
  project?: string;
  totalToolCalls?: number;
  hasError?: boolean;
  hasPendingApproval?: boolean;
  providerSettings?: ProviderModelSettings;
  agentVersion?: number;
  toolIds?: string[];
  securitySnapshot?: SessionSecuritySnapshot;
  profiles?: {
    browserProfileId?: string;
    terminalProfileId?: string;
    desktopAppProfileId?: string;
  };
  channel?: 'local' | 'public-chat' | 'user-chat' | 'remote-mcp' | 'task';
  /** Agent mode: auto-approve tools without user confirmation */
  autoApproveTools?: boolean;
  /** Voice mode: session uses voice/avatar mode */
  voiceMode?: boolean;
  /** Scene state for avatar mode (3D objects, background, lighting) */
  sceneState?: SessionSceneState;
  /** Last displayed dialog content in avatar mode (for persistence across session reopen) */
  lastDialogContent?: string | null;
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
    ambient?: {
      color?: string;
      intensity?: number;
    };
    directional?: {
      color?: string;
      intensity?: number;
      position?: {
        x: number;
        y: number;
        z: number;
      };
    };
  } | null;
  spawnedObjects: Array<{
    id: string;
    type: 'box' | 'sphere' | 'cylinder' | 'plane' | 'model';
    modelUrl?: string;
    position?: {
      x: number;
      y: number;
      z: number;
    };
    scale?: {
      x: number;
      y: number;
      z: number;
    };
    rotation?: {
      x: number;
      y: number;
      z: number;
    };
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
  agentId?: string;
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
  id: string;
  agentId: string;
  agentName: string;
  sessionPath: string;
  startTime: Date;
  lastActivity: Date;
  title: string;
  messages: SessionMessage[];
  toolExecutions: ToolExecutionRecord[];
  pausedAction?: SessionPausedAction | null;
  recordings?: SessionRecording[];
  sessionContext: SessionContext;
  /** @deprecated Use sessionContext instead */
  metadata?: SessionContext;
  liveStreamSnapshots?: Record<string, LiveStream>;
  /** Follow-up suggestions from p1_system_finalize_message */
  followUpSuggestions?: string[];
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
  sessionAssetUri?: string;
  relativePath?: string;
  localUri?: string | null;
}
export interface SessionMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  toolUseId?: string;
  hidden?: boolean;
  attachments?: SessionMessageAttachment[];
  metadata?: Record<string, unknown>;
  /**
   * Message type for rendering:
   * - 'thought': LLM direct output (shown with gradient effect while streaming)
   * - 'message': Final answer from p1_system_finalize_message (white text, no animation)
   * If not specified, defaults to 'thought' for assistant messages
   */
  messageType?: 'thought' | 'message';
  /** @deprecated Use messageType instead. True if this is the finalized message. */
  finalized?: boolean;
  /** Unique identifier for this message */
  id?: string;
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
  | 'not_possible'
  | 'no_longer_needed'
  | 'user_cancelled'
  | 'blocked'
  | 'error'
  | 'other';
/**
 * Proof that a todo was completed.
 * Since tools already include frames (visual/terminal) in their result._meta.latestFrame,
 * proof is simply a reference to a ToolExecutionRecord. The UI can reuse ToolDetailDialog
 * to display the proof, including any frames captured during execution.
 */
export interface SessionTodoProof {
  /** Tool execution ID (ToolExecutionRecord.id) */
  id: string;
  /** Tool name for display */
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
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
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
   * Category of cancellation (for status='cancelled')
   */
  cancelledType?: SessionTodoCancelledType;
  /**
   * Human-readable reason for cancellation (for status='cancelled')
   */
  cancelledReason?: string;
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
  /** Canonical tool identifier (e.g., p1_browser_session) */
  resolvedToolId?: string;
  /** Current execution status */
  status: ToolExecutionStatus;
  /** Tool source (mcp, first-party, etc.) */
  source?: string;
}
/**
 * Tool execution record from session tool-use logs
 */
export interface ToolExecutionRecord {
  id: string;
  toolName: string;
  arguments: Record<string, any>;
  result: any;
  isError: boolean;
  timestamp: Date;
  filePath: string;
  duration?: number;
  toolExecutionContext?: ToolExecutionContext;
  displayName: string;
  metadata?: Record<string, any>;
  fullToolData?: any;
  requiresApproval?: boolean;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  provider?: string;
  hiddenFromConversation?: boolean;
  source?: 'user' | 'automation';
  [key: string]: unknown;
}
/**
 * Sanitized session context for remote list views - strips sensitive paths and profile info
 */
export interface SanitizedSessionContext {
  providerSettings?: ProviderModelSettings;
  hasPendingApproval?: boolean;
  hasError?: boolean;
  channel?: 'local' | 'public-chat' | 'user-chat' | 'remote-mcp' | 'task';
}
/**
 * Summary for remote conversation list - uses sanitized types to avoid exposing sensitive data
 */
export interface RemoteConversationSummary {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  lastActivity: Date;
  messageCount?: number;
  toolExecutionCount?: number;
  hasErrors?: boolean;
  preview?: string;
  hasPendingApproval?: boolean;
  status?: 'active' | 'paused' | 'completed';
  sessionContext?: SanitizedSessionContext;
}
/**
 * Summary information for recent conversations list
 */
export interface ConversationSummary {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  lastActivity: Date;
  messageCount: number;
  toolExecutionCount: number;
  hasErrors: boolean;
  hasPendingApproval?: boolean;
  pausedAction?: SessionPausedAction | null;
  preview?: string;
  /** Session status: 'active' (running), 'paused' (awaiting approval), 'completed' (finished) */
  status?: 'active' | 'paused' | 'completed';
  sessionContext?: SessionContext;
}
/**
 * Metadata extracted from session directory structure
 */
export interface SessionMetadata {
  sessionId: string;
  agentId: string;
  sessionPath: string;
  createdAt: Date;
  lastActivity: Date;
  hasBrowserData: boolean;
  hasTerminalData: boolean;
  hasToolUseData: boolean;
  hasConversationLog: boolean;
}
/**
 * Entry in the conversation.jsonl log file.
 * Note: The file format uses camelCase for some fields (toolName, toolUseId, isError)
 * but snake_case for others. Both variants are supported for backwards compatibility.
 */
export interface ConversationLogEntry {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: string;
  hidden_from_conversation?: boolean;
  hiddenFromConversation?: boolean;
  tool_name?: string;
  tool_use_id?: string;
  is_error?: boolean;
  toolName?: string;
  toolUseId?: string;
  isError?: boolean;
  arguments?: Record<string, unknown>;
  metadata?: {
    toolUse?: string;
    sessionId?: string;
    agentId?: string;
    provider?: string;
    model?: string;
    mode?: string;
    exitCode?: number;
    duration?: number;
    attachments?: SessionMessageAttachment[];
    /** Message type: 'thought' for LLM output, 'message' for final answer */
    messageType?: 'thought' | 'message';
  };
}
/**
 * Arguments for the p1_system finalize action.
 * Used when extracting results from completed sessions.
 */
export interface SystemFinalizeArguments {
  action: 'finalize';
  finalMessage: string;
  summary: string;
  feedback: string;
  overallScore: number;
  followUpSuggestions: string[];
  bugs: SessionBugReport[];
  memories?: string;
  x_aglit_tool_reason?: string;
}
/**
 * Options for querying session history
 */
export interface SessionHistoryQuery {
  agentId?: string;
  limit?: number;
  sortBy?: 'startTime' | 'lastActivity' | 'title';
  sortOrder?: 'asc' | 'desc';
  includeMessages?: boolean;
  includeToolExecutions?: boolean;
}
/**
 * Response from session history API
 */
export interface SessionHistoryResponse {
  conversations: SessionConversation[] | ConversationSummary[];
  totalCount: number;
  scannedPaths: string[];
  lastScanTime: Date;
}
/**
 * Search result from full-text conversation search
 */
export interface ConversationSearchResult {
  sessionId: string;
  agentId: string;
  title: string;
  snippet: string;
  lastActivity: Date;
  score: number;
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
export declare function sanitizeBugReports(
  value: unknown,
  options?: {
    required?: boolean;
  }
): {
  bugs?: SessionBugReport[];
  error?: string;
};
export {};
