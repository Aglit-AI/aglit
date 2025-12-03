import type { RequestMeta } from '@modelcontextprotocol/sdk/types.js';
import type { AgentToolContext } from './agent-types';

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
  /** Source of the tool invocation */
  source?: ToolInvocationSource;
  /** Tool context containing agent-specific settings */
  toolContext?: AgentToolContext;
  /**
   * Security settings fallback. Only used when toolContext exists but
   * doesn't have its own securitySettings. Prefer setting securitySettings
   * within toolContext instead.
   */
  securitySettings?: AgentToolContext['securitySettings'];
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
export const SYSTEM_TOOLS = ['p1_system_get_system_prompt', 'p1_system_finalize_task'] as const;

export type SystemTool = (typeof SYSTEM_TOOLS)[number];

// Tools that indicate proper task completion (used for requireFinalization checks)
export const FINALIZATION_TOOLS = ['p1_system_finalize_task'] as const;

export type FinalizationTool = (typeof FINALIZATION_TOOLS)[number];

/** Check if a tool ID is a finalization tool */
export function isFinalizationTool(toolId: string): boolean {
  return FINALIZATION_TOOLS.includes(toolId as FinalizationTool);
}

// Re-export schema-derived tool builder types for convenience
