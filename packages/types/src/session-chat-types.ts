import type { FileStreamHistoryEntry } from './live-stream-types';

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
}

/**
 * Represents a pending or recently resolved action that paused the session flow
 */
export interface SessionPausedAction {
  id: string; // Unique identifier for the paused action (tool execution id)
  type: 'tool'; // Kind of action that is paused (currently only tool execution)
  status: 'pending' | 'approved' | 'rejected'; // Current status for the paused action lifecycle
  createdAt: Date; // When the action was paused awaiting user input
  updatedAt?: Date; // When the action was resolved (approved/rejected)
  agentId: string; // Agent owning the paused action
  sessionId?: string; // Session that contains the paused action (may be absent for detached flows)
  tool: {
    name: string; // Requested tool name (as emitted by the provider)
    resolvedId?: string | null; // Canonical tool identifier once resolved
    arguments: Record<string, any>; // Tool arguments payload captured when paused
  };
  message?: string; // Optional human readable description surfaced to the UI
}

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
 * Represents a complete conversation session reconstructed from filesystem data
 */
export interface SessionConversation {
  id: string; // session-id (e.g., "session-1759295727504-a9963ewue")
  agentId: string; // Agent this session belongs to
  agentName: string; // Display name of the agent
  sessionPath: string; // Full path to session directory
  startTime: Date; // When the session was created
  lastActivity: Date; // Last tool execution or message timestamp
  title: string; // Generated from first message or tool use
  messages: SessionMessage[]; // Chronological conversation messages
  toolExecutions: ToolExecutionRecord[]; // Tool execution history
  pausedAction?: SessionPausedAction | null; // Currently paused action awaiting approval (if any)
  recordings?: SessionRecording[]; // Video recordings from browser/desktop sessions
  metadata: {
    // Session metadata
    project?: string; // Working directory/project path
    totalToolCalls?: number; // Total number of tool executions
    hasError?: boolean; // Whether any tool execution failed
    hasPendingApproval?: boolean; // Whether any tool execution is awaiting approval
    provider: string; // LLM provider used (claude, codex, etc.)
    model?: string; // Model name (undefined = "default")
    agentVersion?: number; // Agent version used in this session
    profiles?: {
      browserProfileId?: string;
      terminalProfileId?: string;
    };
  };
  liveStreamSnapshots?: Record<string, SessionLiveStreamSnapshot>;
}

/**
 * Individual message in a session conversation
 */
export interface SessionMessageAttachment {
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
  toolUseId?: string; // Links to specific tool execution
  hidden?: boolean; // Whether message should be hidden by default
  attachments?: SessionMessageAttachment[];
}

export interface SessionQueuedMessage {
  id: string;
  content: string;
  status: 'pending' | 'processing';
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
  metadata?: Record<string, unknown>;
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
  metadata?: Record<string, any>; // Metadata captured alongside the tool execution
  fullToolData?: any; // Original tool-use payload for debugging/JSON view
  requiresApproval?: boolean; // Whether this tool requires user approval before execution
  approvalStatus?: 'pending' | 'approved' | 'rejected'; // Approval state
  provider?: string; // Provider that emitted this tool execution (claude, mcp, etc.)
}

export type SessionLiveStreamMediaSnapshot =
  | {
      kind: 'text';
      text: string;
      label?: string | null;
      format?: string;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'image' | 'video';
      path: string;
      localPath?: string;
      mimeType?: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
    };

/**
 * Live stream types for session streaming.
 * This is the canonical definition - use this type everywhere.
 */
export type LiveStreamType =
  | 'browser'
  | 'app'
  | 'desktop'
  | 'terminal'
  | 'file'
  | 'image'
  | 'video'
  | 'image_annotation';

export interface SessionLiveStreamSnapshot {
  streamId: string;
  streamType: LiveStreamType;
  title: string;
  toolName?: string | null;
  status?: 'running' | 'ended' | 'error';
  updatedAt?: string;
  recordingPath?: string | null;
  thumbnailPath?: string | null;
  media: SessionLiveStreamMediaSnapshot;
  recording?: {
    current?: {
      src: string;
      thumbnail?: string | null;
      updatedAt?: number;
      durationMs?: number;
    } | null;
    history?: Array<{
      src: string;
      thumbnail?: string | null;
      updatedAt?: number;
      durationMs?: number;
    }>;
    pending?: boolean;
  } | null;
  fileHistory?: FileStreamHistoryEntry[];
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
  preview?: string; // First user message preview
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
  hasConversationLog: boolean; // Whether conversation.jsonl exists
}

/**
 * Entry in the conversation.jsonl log file
 */
export interface ConversationLogEntry {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: string; // ISO 8601 timestamp
  // Tool-specific fields (when role === 'tool')
  tool_name?: string; // Name of the tool executed
  tool_use_id?: string; // Unique ID for this tool execution
  arguments?: Record<string, any>; // Tool arguments
  is_error?: boolean; // Whether the tool execution resulted in an error
  metadata?: {
    toolUse?: string; // Tool name if this message triggered tool use
    sessionId?: string;
    agentId?: string;
    provider?: string; // LLM provider (claude, codex, etc.)
    model?: string; // Model name
    mode?: string; // Execution mode (one-shot, interactive, etc.)
    exitCode?: number; // Exit code for completed sessions
    duration?: number; // Duration in milliseconds
    attachments?: SessionMessageAttachment[];
  };
}

/**
 * Options for querying session history
 */
export interface SessionHistoryQuery {
  agentId?: string; // Filter by specific agent
  limit?: number; // Max number of conversations to return
  sortBy?: 'startTime' | 'lastActivity' | 'title';
  sortOrder?: 'asc' | 'desc';
  includeMessages?: boolean; // Whether to include full message history
  includeToolExecutions?: boolean; // Whether to include tool execution details
}

/**
 * Response from session history API
 */
export interface SessionHistoryResponse {
  conversations: SessionConversation[] | ConversationSummary[];
  totalCount: number;
  scannedPaths: string[]; // Session directories scanned
  lastScanTime: Date;
}
