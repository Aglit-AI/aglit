import type { RequestMeta } from '@modelcontextprotocol/sdk/types.js';
import type { components as DesktopApiComponents } from './generated/desktop-api-types';

export type EmployeeTaskHandoffMetadata = DesktopApiComponents['schemas']['EmployeeTaskHandoff'];
import type { AgentToolContext } from './generated/tool-schemas';
import type { LiveStreamFrameEntry } from './live-stream-types';
import type { ToolPreviewNavigation } from './tool-presentation-types';

/**
 * Source of a tool invocation.
 * - 'user': Tool was invoked by direct user action (e.g., clicking in live stream)
 * - 'automation': Tool was invoked by the AI agent
 */
export type ToolInvocationSource = 'user' | 'automation';

/**
 * Extended MCP request metadata with Aglit-specific fields.
 * This extends the standard MCP `_meta` object with additional
 * properties used by Aglit's tool execution system.
 */
export interface AglitToolRequestMeta extends RequestMeta {
  /** Session ID for the tool execution context */
  sessionId?: string;
  /** Path to the session directory */
  sessionPath?: string;
  /** Agent version to use for tool execution */
  agentVersion?: string | number;
  /** Whether this tool execution should be hidden from the conversation UI */
  hiddenFromConversation?: boolean;
  /** Invocation source; mcp_stdio identifies the native provider MCP transport. */
  source?: ToolInvocationSource | 'mcp_stdio';
  /** Tool context containing agent-specific settings */
  toolContext?: AgentToolContext;
  /** Parent custom tool ID for internal child-tool calls emitted by a running custom tool */
  internalCustomToolId?: string;
  /** Internal marker for child calls dispatched by p1_system action=execute_tools */
  executeToolsChildCall?: boolean;
  /** Parent wrapper tool execution ID for execute_tools child calls */
  executeToolsParentExecutionId?: string;
  /** Optional caller-supplied execution ID for deterministic tool-use tracking */
  requestedToolExecutionId?: string;
  /**
   * Security settings fallback. Only used when toolContext exists but
   * doesn't have its own securitySettings. Prefer setting securitySettings
   * within toolContext instead.
   */
  securitySettings?: AgentToolContext['securitySettings'];
}

/**
 * Tool execution result metadata stored in CallToolResult._meta.
 * This provides strongly-typed access to execution context that tools
 * use for live streaming, annotation, and proof correlation.
 *
 * NOTE: windowId SHOULD be set by all tools for proper live stream correlation.
 * This is the source of truth for stream identification. If you're debugging
 * live stream issues where proofs aren't showing correctly, ensure windowId
 * is set. System tools that don't produce streams should use "system" as windowId.
 */
export interface ToolResultMeta {
  /** Durable event in the affected task's own timeline. Actor and source are trusted backend data. */
  taskLifecycle?: {
    eventId: string;
    action: 'created' | 'paused' | 'completed';
    actorLabel: string;
    taskId: string;
    ticketId?: string;
    navigation?: ToolPreviewNavigation;
  };
  /** Audited cross-chat message receipt; routing and sender identity are backend-owned. */
  taskMessage?: {
    senderName: string;
    destinationLabel: string;
    message: string;
  };
  /** Backend receipt rendered as a persistent task card on web and mobile. */
  employeeTask?: {
    handoff?: EmployeeTaskHandoffMetadata;
    /** Explicit manager scope; employee results never replace ambient manager identity. */
    manager?: {
      taskId: string;
      ticketId?: string;
      workspaceId: string;
      deviceId: string;
      agentId: string;
      sessionId: string;
    };
    /** Original employee scope and result retained for inspectable delegated evidence. */
    employee?: {
      employeeId: string;
      deviceId: string;
      workspaceId: string;
      agentId: string;
      taskId: string;
      result: Record<string, unknown>;
      metadata?: ToolResultMeta;
    };
  };
  /**
   * Window ID for window-scoped operations.
   * RECOMMENDED: This is the source of truth for stream identification.
   * Live stream controller uses windowId to derive streamId.
   * System tools that don't produce streams should use "system" as windowId.
   * If you're debugging live stream proof issues, ensure this is set correctly.
   */
  windowId?: string;
  /** Browser tab ID for tab-scoped browser operations (extension providers often emit numeric IDs) */
  tabId?: string | number;
  /** Browser tab title/name when available */
  tabName?: string;

  /** Unique identifier for this tool execution (matches ToolExecutionRecord.id) */
  executionId?: string;
  /** Human-readable display name for the tool */
  displayName?: string;
  /** Tool identifier (e.g., p1_browser) */
  toolId?: string;
  /** Tool name (legacy, prefer toolId) */
  toolName?: string;
  /** Reason/description for the tool action */
  toolReason?: string;
  /** LLM-provided risk score for Intelligent Approval mode (0-100) */
  riskScore?: number;
  /** Agent ID that initiated the execution */
  agentId?: string;
  /** Session ID for the execution context */
  sessionId?: string;
  /**
   * Stream ID for live stream correlation.
   * This is derived from windowId by the live stream controller.
   * Tools should set windowId; streamId is populated automatically.
   */
  streamId?: string;
  /** App/window identifier for desktop automation */
  appId?: string;
  /** Action type (e.g., click, navigate, type) */
  action?: string;
  /** Before frame captured prior to tool execution */
  beforeFrame?: LiveStreamFrameEntry | null;
  /** After frame captured after tool execution */
  afterFrame?: LiveStreamFrameEntry | null;
  /** App icon data URI for UI display */
  appIcon?: string;
  /** MCP audience metadata */
  audience?: ('user' | 'assistant')[];
  /** Background execution metadata */
  backgroundExecution?: unknown;
  /** Agent-facing operational hint attached by Aglit runtime/tooling */
  x_aglit_ai_hint?: string;
  /** Agent-facing warning attached by Aglit runtime/tooling */
  x_aglit_ai_warning?: string | Record<string, unknown>;
  /** Structured agent-facing warnings attached by Aglit runtime/tooling */
  x_aglit_ai_warnings?: string[];
  /** Resource-health hint text attached by Aglit runtime/tooling */
  x_aglit_resource_hint?: string;
  /** Flag indicating tool execution error from agent */
  agentToolError?: boolean;

  /** Allow additional tool-specific properties */
  [key: string]: unknown;
}

// Tool-specific types
export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ProposedAction {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  status?: 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
  result?: unknown;
  error?: string;
}

export interface ToolExecution {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
  result?: unknown;
  error?: string;
  startTime?: Date;
  endTime?: Date;
}

// Specific Google service result types
export interface GoogleDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  createdTime: string;
  modifiedTime: string;
  owners: Array<{
    displayName: string;
    emailAddress: string;
  }>;
}

export interface GoogleCalendarEvent {
  id: string;
  summary: string;
  description?: string;
  start: string | { dateTime: string; timeZone?: string };
  end: string | { dateTime: string; timeZone?: string };
  location?: string;
  attendees?: Array<{
    email: string;
    displayName?: string;
    responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted';
  }>;
}

export interface GoogleGmailMessage {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to?: string;
  date: string;
  snippet: string;
  body?: string;
  labels?: string[];
}

export interface GoogleContact {
  resourceName: string;
  name: string;
  emails: string[];
  phones: string[];
  organizations?: Array<{
    name?: string;
    title?: string;
  }>;
}

export interface ContactSearchResult {
  count: number;
  results: GoogleContact[];
  query: string;
  message?: string;
  error?: string;
  needsAuth?: boolean;
}

// Background execution types
export interface BackgroundToolExecution {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout';
  result?: unknown;
  error?: string;
  startTime: Date;
  endTime?: Date;
  timeoutMs?: number;
  processId?: string;
  output?: BackgroundToolOutput[];
  userId: string;
  sessionId?: string;
  agentId?: string;
}

export interface BackgroundToolOutput {
  timestamp: Date;
  type: 'progress' | 'result' | 'error' | 'log';
  content: string;
  data?: any;
}

export interface ToolExecutionOptions {
  run_in_background?: boolean;
  timeout_ms?: number;
  process_id?: string;
}

// System tools that represent completion/final actions (should not auto-continue)
// Note: These are now actions within p1_system: "get_system_prompt", "respond_to_user"
export const SYSTEM_TOOLS = ['p1_system'] as const;

export type SystemTool = (typeof SYSTEM_TOOLS)[number];

// The respond_to_user tool ID - always available to all agents
// Note: Responding is now done via p1_system with action: "respond_to_user"
export const FINALIZE_TOOL_ID = 'p1_system' as const;

// Todo tool - always available to all agents
// Note: Todo operations are now done via p1_todo with actions: "add", "mark_done", "view"
export const TODO_TOOL_IDS = ['p1_todo'] as const;

export type TodoToolId = (typeof TODO_TOOL_IDS)[number];

/** All always-enabled core tools that cannot be disabled by agent configuration */
export const ALWAYS_ENABLED_TOOL_IDS = [
  FINALIZE_TOOL_ID,
  'p1_livestream',
  'p1_android',
  'p1_iphone',
  ...TODO_TOOL_IDS,
] as const;

export type AlwaysEnabledToolId = (typeof ALWAYS_ENABLED_TOOL_IDS)[number];

/** Check if a tool ID is the finalization tool */
export function isFinalizationTool(toolId: string): boolean {
  return toolId === FINALIZE_TOOL_ID;
}

/** Check if a tool ID is always enabled (cannot be disabled) */
export function isAlwaysEnabledTool(toolId: string): boolean {
  return (ALWAYS_ENABLED_TOOL_IDS as readonly string[]).includes(toolId);
}

// =============================================================================
// Tool Category Icons
// =============================================================================
// Centralized icon definitions for tool categories.
// These are SVG icons encoded as base64 data URIs for consistent styling.
// Used by both the window management service (backend) and UI components (frontend).

/** Browser tool icon (globe with meridians) */
export const TOOL_ICON_BROWSER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48Y2lyY2xlIGN4PSIzMiIgY3k9IjMyIiByPSIyMCIgc3Ryb2tlPSIjMzhCREY4IiBzdHJva2Utd2lkdGg9IjQiIGZpbGw9Im5vbmUiLz48cGF0aCBkPSJNMTIgMzJoNDBNMzIgMTJ2NDBNMTggMjBoMjhNMTggNDRoMjgiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIyIiBmaWxsPSJub25lIi8+PC9zdmc+';

/** Terminal tool icon (command prompt) */
export const TOOL_ICON_TERMINAL =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMTYgMjJsMTIgMTAtMTIgMTAiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMzIgNDRoMTYiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4=';

/** Desktop tool icon (monitor) */
export const TOOL_ICON_DESKTOP =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxMiIgeT0iMTQiIHdpZHRoPSI0MCIgaGVpZ2h0PSIyOCIgcng9IjQiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSI0Ii8+PHJlY3QgeD0iMjIiIHk9IjQ4IiB3aWR0aD0iMjAiIGhlaWdodD0iNCIgcng9IjIiIGZpbGw9IiMzOEJERjgiLz48L3N2Zz4=';

/** File tool icon (document) */
export const TOOL_ICON_FILE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMTYgMTJoMjRsOCA4djMyYTQgNCAwIDAgMS00IDRIMTZBOCA0IDAgMCAxIDEyIDQ4VjE2YTQgNCAwIDAgMSA0LTR6IiBmaWxsPSIjMUUyOTNCIiBzdHJva2U9IiM2NEI1RjYiIHN0cm9rZS13aWR0aD0iMyIvPjxwYXRoIGQ9Ik00MCAxMnY4aDgiIHN0cm9rZT0iIzY0QjVGNiIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSJub25lIi8+PHBhdGggZD0iTTIwIDI4aDI0TTIwIDM2aDI0TTIwIDQ0aDE2IiBzdHJva2U9IiM2NEI1RjYiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+';

/** App tool icon (app window with circle) */
export const TOOL_ICON_APP =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxNCIgeT0iMTQiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjgiIHN0cm9rZT0iIzhCNUNGNiIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSIjMUUyOTNCIi8+PGNpcmNsZSBjeD0iMzIiIGN5PSIzMiIgcj0iOCIgZmlsbD0iIzhCNUNGNiIvPjwvc3ZnPg==';

/** System tool icon (gear/cog) */
export const TOOL_ICON_SYSTEM =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMzIgMTZhMTYgMTYgMCAxIDAgMCAzMiAxNiAxNiAwIDAgMCAwLTMyeiIgc3Ryb2tlPSIjOTRBM0I4IiBzdHJva2Utd2lkdGg9IjMiIGZpbGw9Im5vbmUiLz48Y2lyY2xlIGN4PSIzMiIgY3k9IjMyIiByPSI2IiBmaWxsPSIjOTRBM0I4Ii8+PHBhdGggZD0iTTMyIDEwdjZNMzIgNDh2Nk0xMCAzMmg2TTQ4IDMyaDZNMTggMThsNCA0TDQyIDQybDQgNE0xOCA0Nmw0LTRNNDIgMjJsNC00IiBzdHJva2U9IiM5NEEzQjgiIHN0cm9rZS13aWR0aD0iMyIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+';

/** Agent tools icon (robot) */
export const TOOL_ICON_AGENT =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cmVjdCB4PSIxNiIgeT0iMTgiIHdpZHRoPSIzMiIgaGVpZ2h0PSIyOCIgcng9IjYiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIi8+CiAgPGNpcmNsZSBjeD0iMjYiIGN5PSIzMiIgcj0iMyIgZmlsbD0iIzM4QkRGOCIvPgogIDxjaXJjbGUgY3g9IjM4IiBjeT0iMzIiIHI9IjMiIGZpbGw9IiMzOEJERjgiLz4KICA8cGF0aCBkPSJNMjYgNDBoMTIiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiLz4KICA8cGF0aCBkPSJNMzIgMTB2NiIgc3Ryb2tlPSIjMzhCREY4IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgogIDxjaXJjbGUgY3g9IjMyIiBjeT0iMTAiIHI9IjMiIGZpbGw9IiMzOEJERjgiLz4KPC9zdmc+';

/** Tool update icon (wrench) */
export const TOOL_ICON_TOOL_UPDATE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cGF0aCBkPSJNNDAgMThhMTAgMTAgMCAwIDEtMTIgMTJsLTkgOSA1IDUgOS05YTEwIDEwIDAgMCAxIDEyLTEybC01IDUiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz4KICA8Y2lyY2xlIGN4PSIyNCIgY3k9IjQwIiByPSI0IiBmaWxsPSIjMzhCREY4Ii8+Cjwvc3ZnPg==';

/** Browser profile icon (profile card + globe) */
export const TOOL_ICON_BROWSER_PROFILE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cmVjdCB4PSIxNCIgeT0iMTQiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjgiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIi8+CiAgPGNpcmNsZSBjeD0iMzIiIGN5PSIzMiIgcj0iMTAiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSJub25lIi8+CiAgPHBhdGggZD0iTTIyIDMyaDIwTTMyIDIydjIwIiBzdHJva2U9IiMzOEJERjgiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+Cjwvc3ZnPg==';

/** Terminal profile icon (profile card + prompt) */
export const TOOL_ICON_TERMINAL_PROFILE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+CiAgPHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz4KICA8cmVjdCB4PSIxNCIgeT0iMTQiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjgiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIi8+CiAgPHBhdGggZD0iTTI0IDMwbDYgNS02IDUiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz4KICA8cGF0aCBkPSJNMzQgNDBoOCIgc3Ryb2tlPSIjMzhCREY4IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgo8L3N2Zz4=';

/** Image tool icon (photo/picture) */
export const TOOL_ICON_IMAGE =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxMiIgeT0iMTYiIHdpZHRoPSI0MCIgaGVpZ2h0PSIzMiIgcng9IjQiIHN0cm9rZT0iIzEwQjk4MSIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSIjMUUyOTNCIi8+PGNpcmNsZSBjeD0iMjQiIGN5PSIyOCIgcj0iNCIgZmlsbD0iIzEwQjk4MSIvPjxwYXRoIGQ9Ik0xMiA0MGw4LTggNCA0IDE0LTE0IDEwIDEwIiBzdHJva2U9IiMxMEI5ODEiIHN0cm9rZS13aWR0aD0iMyIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+PC9zdmc+';

/** Debugger tool icon (bug) */
export const TOOL_ICON_DEBUGGER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48ZWxsaXBzZSBjeD0iMzIiIGN5PSIzNiIgcng9IjEyIiByeT0iMTQiIHN0cm9rZT0iI0Y0NzI1MyIgc3Ryb2tlLXdpZHRoPSIzIiBmaWxsPSIjMUUyOTNCIi8+PGNpcmNsZSBjeD0iMzIiIGN5PSIyMCIgcj0iNiIgc3Ryb2tlPSIjRjQ3MjUzIiBzdHJva2Utd2lkdGg9IjMiIGZpbGw9IiMxRTI5M0IiLz48cGF0aCBkPSJNMTYgMjhsMTAtNE0xNiA0NGwxMC00TTE2IDM2aDEwTTQ4IDI4bC0xMC00TTQ4IDQ0bC0xMC00TTQ4IDM2aC0xMCIgc3Ryb2tlPSIjRjQ3MjUzIiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==';

/** Asset tool icon (layers/collection) */
export const TOOL_ICON_ASSET =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMzIgMTRMMTIgMjZ2MTJsMjAgMTIgMjAtMTJWMjZMMzIgMTR6IiBzdHJva2U9IiNGQkJGMjQiIHN0cm9rZS13aWR0aD0iMyIgZmlsbD0iIzFFMjkzQiIvPjxwYXRoIGQ9Ik0xMiAyNmwyMCAxMiAyMC0xMk0zMiAzOHYxMiIgc3Ryb2tlPSIjRkJCRjI0IiBzdHJva2Utd2lkdGg9IjMiLz48L3N2Zz4=';

/** Task/todo tool icon (checklist) */
export const TOOL_ICON_TASK =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxNyIgeT0iMTYiIHdpZHRoPSIzMCIgaGVpZ2h0PSIzMiIgcng9IjYiIHN0cm9rZT0iIzM0RDM5OSIgc3Ryb2tlLXdpZHRoPSIzIi8+PHBhdGggZD0iTTI0IDI5bDMgM2w1LTYiIHN0cm9rZT0iIzM0RDM5OSIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMzYgMjhoNCIgc3Ryb2tlPSIjOTRBN0I4IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjxwYXRoIGQ9Ik0yNCAzOWwzIDNsNS02IiBzdHJva2U9IiMzNEQzOTkiIHN0cm9rZS13aWR0aD0iMyIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+PHBhdGggZD0iTTM2IDM4aDQiIHN0cm9rZT0iIzk0QTdCOCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4=';

/** JS Debug tool icon (code brackets with play) */
export const TOOL_ICON_CODE_DEBUGGER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMjAgMThsLTggMTQgOCAxNCIgc3Ryb2tlPSIjRkJCRjI0IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjxwYXRoIGQ9Ik00NCAxOGw4IDE0LTggMTQiIHN0cm9rZT0iI0ZCQkYyNCIgc3Ryb2tlLXdpZHRoPSIzIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMjggNDRsMTItOCIgc3Ryb2tlPSIjRkJCRjI0IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==';

/** Map of tool category to icon */
export const TOOL_CATEGORY_ICONS: Record<string, string> = {
  browser: TOOL_ICON_BROWSER,
  terminal: TOOL_ICON_TERMINAL,
  desktop: TOOL_ICON_DESKTOP,
  file: TOOL_ICON_FILE,
  app: TOOL_ICON_APP,
  system: TOOL_ICON_SYSTEM,
  image: TOOL_ICON_IMAGE,
  debugger: TOOL_ICON_DEBUGGER,
  asset: TOOL_ICON_ASSET,
  task: TOOL_ICON_TASK,
  'code-debugger': TOOL_ICON_CODE_DEBUGGER,
};

const resolveWebsiteFaviconUrl = (website?: string | null): string | null => {
  if (typeof website !== 'string') {
    return null;
  }
  const trimmed = website.trim();
  if (!trimmed) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return null;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return null;
  }
};

/**
 * Derive a tool category icon from the tool name/ID.
 * Returns null if no matching category is found.
 *
 * @param toolName - The tool name or ID (e.g., "p1_browser", "mcp__server__tool")
 * @returns Base64 data URI for the icon, or null if no match
 */
export function deriveToolIcon(toolName?: string | null): string | null {
  if (!toolName || typeof toolName !== 'string') {
    return null;
  }

  const normalized = toolName.toLowerCase();

  if (normalized.startsWith('p1_system_')) {
    if (
      normalized.includes('create_or_update_tool') ||
      normalized.includes('publish_local_agent_tool') ||
      normalized.includes('unpublish_local_agent_tool')
    ) {
      return TOOL_ICON_TOOL_UPDATE;
    }
    if (normalized.includes('browser_profile')) {
      return TOOL_ICON_BROWSER_PROFILE;
    }
    if (normalized.includes('terminal_profile') || normalized.includes('container_profile')) {
      return TOOL_ICON_TERMINAL_PROFILE;
    }
    if (normalized.includes('agent')) {
      return TOOL_ICON_AGENT;
    }
  }

  if (
    normalized === 'p1_todo' ||
    normalized.includes('todo') ||
    normalized.endsWith('_task') ||
    normalized.includes('_task_') ||
    normalized.includes('task')
  ) {
    return TOOL_ICON_TASK;
  }

  // Browser tools
  if (normalized.startsWith('p1_browser_') || normalized.includes('browser')) {
    return TOOL_ICON_BROWSER;
  }

  // Terminal tools
  if (normalized.startsWith('p1_terminal_') || normalized.includes('terminal')) {
    return TOOL_ICON_TERMINAL;
  }

  // Desktop tools
  if (normalized.startsWith('p1_desktop_') || normalized.includes('desktop')) {
    return TOOL_ICON_DESKTOP;
  }

  // File tools
  if (normalized.startsWith('p1_file_') || normalized.includes('file')) {
    return TOOL_ICON_FILE;
  }

  // System tools (including p1_todo, p1_wait)
  if (normalized.startsWith('p1_system_') || normalized === 'p1_todo' || normalized === 'p1_wait') {
    return TOOL_ICON_SYSTEM;
  }

  // Image analysis tools
  if (normalized.startsWith('p1_image_') || normalized.includes('image')) {
    return TOOL_ICON_IMAGE;
  }

  // Asset tools
  if (normalized.startsWith('p1_asset_') || normalized.includes('asset')) {
    return TOOL_ICON_ASSET;
  }

  // Debug tools
  if (normalized.includes('debug')) {
    return TOOL_ICON_DEBUGGER;
  }

  return null;
}

/**
 * Get icon for a tool, checking multiple sources in priority order:
 * 1. Explicit appIcon from metadata
 * 2. Result metadata appIcon
 * 3. Derived icon from tool name
 *
 * @param toolName - The tool name/ID
 * @param metadata - Optional metadata object that may contain appIcon
 * @param result - Optional result object that may contain _meta.appIcon
 * @returns Icon data URI or null
 */
export function resolveToolIcon(
  toolName: string,
  metadata?: Record<string, unknown> | null,
  result?: unknown
): string | null {
  // Extract icon from metadata
  const extractIcon = (record: Record<string, unknown> | null | undefined): string | null => {
    if (!record || typeof record !== 'object') return null;
    const rawIcon = record.appIcon;
    if (typeof rawIcon === 'string' && rawIcon.trim().length > 0) {
      return rawIcon.trim();
    }
    return null;
  };
  const extractString = (
    record: Record<string, unknown> | null | undefined,
    key: string
  ): string | null => {
    if (!record || typeof record !== 'object') {
      return null;
    }
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    return null;
  };

  // 1. Check metadata appIcon
  const metadataIcon = extractIcon(metadata);
  if (metadataIcon) {
    return metadataIcon;
  }
  const metadataWebsite = extractString(metadata, 'website');
  if (metadataWebsite) {
    const websiteIcon = resolveWebsiteFaviconUrl(metadataWebsite);
    if (websiteIcon) {
      return websiteIcon;
    }
  }

  // 2. Check result._meta appIcon
  const resultMeta =
    result &&
    typeof result === 'object' &&
    (result as Record<string, unknown>)?._meta &&
    typeof (result as Record<string, unknown>)._meta === 'object'
      ? ((result as Record<string, unknown>)._meta as Record<string, unknown>)
      : null;
  const resultIcon = extractIcon(resultMeta);
  if (resultIcon) {
    return resultIcon;
  }
  const resultWebsite = extractString(resultMeta, 'website');
  if (resultWebsite) {
    const websiteIcon = resolveWebsiteFaviconUrl(resultWebsite);
    if (websiteIcon) {
      return websiteIcon;
    }
  }

  const resolvedToolId =
    extractString(metadata, 'resolvedToolId') || extractString(resultMeta, 'resolvedToolId');
  if (resolvedToolId && resolvedToolId !== toolName) {
    const resolvedToolIcon = deriveToolIcon(resolvedToolId);
    if (resolvedToolIcon) {
      return resolvedToolIcon;
    }
  }

  // 3. Derive from tool name
  return deriveToolIcon(toolName);
}

// =============================================================================
// Tool Event Types (SSE)
// =============================================================================
// Strongly typed tool event payloads for SSE streams.
// These types enforce that all required fields are present in tool events.

/**
 * Status of a tool execution context
 */
export type ToolEventExecutionStatus = 'pending' | 'executing' | 'completed' | 'error';

/**
 * Tool execution context included in tool events
 */
export interface ToolEventExecutionContext {
  /** Unique ID for this tool execution (same as parent event id) */
  id: string;
  /** Current execution status */
  status: ToolEventExecutionStatus;
  /** Canonical tool identifier (e.g., p1_browser) */
  resolvedToolId?: string;
  /** Tool source (mcp, first-party, etc.) */
  source?: string;
}

/**
 * Base interface for all tool event payloads.
 * These fields are REQUIRED for all tool events.
 */
export interface ToolEventPayloadBase {
  /** Unique execution ID - REQUIRED for all tool events */
  id: string;
  /** Tool name (canonical ID) - REQUIRED for all tool events */
  toolName: string;
  /** Human-readable display name - REQUIRED for all tool events */
  displayName: string;
}

/**
 * Payload for tool_start events.
 * Emitted when a tool begins execution.
 */
export interface ToolStartEventPayload extends ToolEventPayloadBase {
  /** Tool arguments */
  arguments?: Record<string, unknown>;
  /** ISO timestamp when execution started */
  timestamp?: string;
  /** Additional metadata */
  metadata?: Record<string, unknown>;
  /** Execution context */
  toolExecutionContext?: ToolEventExecutionContext;
}

/**
 * Payload for tool_complete events.
 * Emitted when a tool finishes execution successfully.
 */
export interface ToolCompleteEventPayload extends ToolEventPayloadBase {
  /** Tool arguments */
  arguments?: Record<string, unknown>;
  /** Tool execution result */
  result?: unknown;
  /** Whether the result indicates an error */
  isError?: boolean;
  /** ISO timestamp when execution completed */
  timestamp?: string;
  /** Additional metadata */
  metadata?: Record<string, unknown>;
  /** Execution context */
  toolExecutionContext?: ToolEventExecutionContext;
}

/**
 * Payload for tool_error events.
 * Emitted when a tool execution fails.
 */
export interface ToolErrorEventPayload extends ToolEventPayloadBase {
  /** Tool arguments */
  arguments?: Record<string, unknown>;
  /** Error message */
  error?: string;
  /** ISO timestamp when error occurred */
  timestamp?: string;
  /** Additional metadata */
  metadata?: Record<string, unknown>;
  /** Execution context */
  toolExecutionContext?: ToolEventExecutionContext;
}

/**
 * Union type for all tool event payloads
 */
export type ToolEventPayload =
  | ToolStartEventPayload
  | ToolCompleteEventPayload
  | ToolErrorEventPayload;

/**
 * Tool event types - standardized to tool_start, tool_complete, tool_error
 */
export type ToolEventType = 'tool_start' | 'tool_complete' | 'tool_error';

/**
 * SSE tool event structure
 */
export interface ToolSSEEvent {
  type: ToolEventType;
  timestamp?: string | number;
  data: ToolEventPayload;
}

// Re-export schema-derived tool builder types for convenience
