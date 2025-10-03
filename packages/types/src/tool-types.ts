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
export const SYSTEM_TOOLS = [
  'conversation_complete',
] as const;

export type SystemTool = typeof SYSTEM_TOOLS[number];

// Re-export schema-derived tool builder types for convenience
export type {
  ToolBuilderRequest,
  ScriptConfig,
  WebAutomationConfig,
  ImplementationFile,
} from './generated/tool-builder-input';

export {
  TOOL_BUILDER_INPUT_SCHEMA,
  CREATE_TOOL_INPUT_SCHEMA,
  UPDATE_TOOL_INPUT_SCHEMA,
} from './generated/tool-builder-input';
