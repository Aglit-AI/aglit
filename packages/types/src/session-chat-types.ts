/**
 * Session-based chat types for reconstructing conversation history
 * from filesystem session data.
 *
 * These types are used to build the recent conversations UI by scanning
 * ~/.aglit-ai/agents/<agent-id>/sessions/<session-id>/ directories.
 */

/**
 * Represents a complete conversation session reconstructed from filesystem data
 */
export interface SessionConversation {
  id: string;                          // session-id (e.g., "session-1759295727504-a9963ewue")
  agentId: string;                     // Agent this session belongs to
  agentName: string;                   // Display name of the agent
  sessionPath: string;                 // Full path to session directory
  startTime: Date;                     // When the session was created
  lastActivity: Date;                  // Last tool execution or message timestamp
  title: string;                       // Generated from first message or tool use
  messages: SessionMessage[];          // Chronological conversation messages
  toolExecutions: ToolExecutionRecord[]; // Tool execution history
  metadata: {                          // Session metadata
    project?: string;                  // Working directory/project path
    totalToolCalls?: number;           // Total number of tool executions
    hasError?: boolean;                // Whether any tool execution failed
    hasPendingApproval?: boolean;      // Whether any tool execution is awaiting approval
    provider: string;                  // LLM provider used (claude, codex, etc.)
    model?: string;                    // Model name (undefined = "default")
  };
}

/**
 * Individual message in a session conversation
 */
export interface SessionMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  toolUseId?: string;                  // Links to specific tool execution
  hidden?: boolean;                    // Whether message should be hidden by default
}

/**
 * Tool execution record from session tool-use logs
 */
export interface ToolExecutionRecord {
  id: string;                          // Unique ID (derived from filename)
  toolName: string;                    // Name of the tool executed
  arguments: Record<string, any>;      // Tool input arguments
  result: any;                         // Tool execution result
  isError: boolean;                    // Whether execution resulted in error
  timestamp: Date;                     // When tool was executed
  filePath: string;                    // Path to the JSON file
  duration?: number;                   // Execution time in milliseconds (if available)
  metadata?: Record<string, any>;      // Metadata captured alongside the tool execution
  fullToolData?: any;                  // Original tool-use payload for debugging/JSON view
  requiresApproval?: boolean;          // Whether this tool requires user approval before execution
  approvalStatus?: 'pending' | 'approved' | 'rejected';  // Approval state
  provider?: string;                   // Provider that emitted this tool execution (claude, mcp, etc.)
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
  preview?: string;                    // First user message preview
}

/**
 * Metadata extracted from session directory structure
 */
export interface SessionMetadata {
  sessionId: string;
  agentId: string;
  sessionPath: string;
  createdAt: Date;
  hasBrowserData: boolean;
  hasTerminalData: boolean;
  hasToolUseData: boolean;
  hasConversationLog: boolean;         // Whether conversation.jsonl exists
}

/**
 * Entry in the conversation.jsonl log file
 */
export interface ConversationLogEntry {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: string;                   // ISO 8601 timestamp
  // Tool-specific fields (when role === 'tool')
  tool_name?: string;                  // Name of the tool executed
  tool_use_id?: string;                // Unique ID for this tool execution
  arguments?: Record<string, any>;     // Tool arguments
  is_error?: boolean;                  // Whether the tool execution resulted in an error
  metadata?: {
    toolUse?: string;                  // Tool name if this message triggered tool use
    sessionId?: string;
    agentId?: string;
    provider?: string;                 // LLM provider (claude, codex, etc.)
    model?: string;                    // Model name
    mode?: string;                     // Execution mode (one-shot, interactive, etc.)
    exitCode?: number;                 // Exit code for completed sessions
    duration?: number;                 // Duration in milliseconds
  };
}

/**
 * Options for querying session history
 */
export interface SessionHistoryQuery {
  agentId?: string;                    // Filter by specific agent
  limit?: number;                      // Max number of conversations to return
  sortBy?: 'startTime' | 'lastActivity' | 'title';
  sortOrder?: 'asc' | 'desc';
  includeMessages?: boolean;           // Whether to include full message history
  includeToolExecutions?: boolean;     // Whether to include tool execution details
}

/**
 * Response from session history API
 */
export interface SessionHistoryResponse {
  conversations: SessionConversation[] | ConversationSummary[];
  totalCount: number;
  scannedPaths: string[];              // Session directories scanned
  lastScanTime: Date;
}
