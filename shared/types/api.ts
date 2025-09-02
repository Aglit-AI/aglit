// Shared API types between frontend and backend

// Base response interface
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// Tool execution specific responses
export interface ToolExecutionSuccessResponse<T = unknown> extends ApiResponse<T> {
  success: true;
  data: T;
  message?: string;
}

export interface ToolExecutionErrorResponse extends ApiResponse<never> {
  success: false;
  error: string;
  message?: string;
  // OAuth-specific error fields
  requiredScope?: string;
  providerId?: string;
  authUrl?: string;
}

export type ToolExecutionResponse<T = unknown> = ToolExecutionSuccessResponse<T> | ToolExecutionErrorResponse;

// Specific tool result types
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
}

// Tool-specific response types
export type GoogleDriveListResponse = ToolExecutionResponse<GoogleDriveFile[]>;
export type GoogleCalendarListResponse = ToolExecutionResponse<GoogleCalendarEvent[]>;
export type GoogleGmailListResponse = ToolExecutionResponse<GoogleGmailMessage[]>;
export type GoogleGmailSendResponse = ToolExecutionResponse<{ messageId: string; success: boolean }>;
export type GoogleContactSearchResponse = ToolExecutionResponse<ContactSearchResult>;

// Generic tool execution request
export interface ToolExecutionRequest {
  toolName: string;
  arguments: Record<string, unknown>;
  userId: string;
  agentId?: string;
  provider?: string;
}