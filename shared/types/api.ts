// Shared API types between frontend and backend
import {
  ContactSearchResult,
  GoogleCalendarEvent,
  GoogleDriveFile,
  GoogleGmailMessage,
} from './tool-types';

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
  executionId: string;
}

export interface ToolExecutionErrorResponse extends ApiResponse<never> {
  success: false;
  error: string;
  errorType?: 'auth' | 'validation' | 'network' | 'unknown';
  message?: string;
  executionId: string;
  // OAuth-specific error fields
  requiredScope?: string;
  providerId?: string;
  authUrl?: string;
}

export type ToolExecutionResponse<T = unknown> =
  | ToolExecutionSuccessResponse<T>
  | ToolExecutionErrorResponse;

// Tool-specific response types
export type GoogleDriveListResponse = ToolExecutionResponse<GoogleDriveFile[]>;
export type GoogleCalendarListResponse = ToolExecutionResponse<GoogleCalendarEvent[]>;
export type GoogleGmailListResponse = ToolExecutionResponse<GoogleGmailMessage[]>;
export type GoogleGmailSendResponse = ToolExecutionResponse<{
  messageId: string;
  success: boolean;
}>;
export type GoogleContactSearchResponse = ToolExecutionResponse<ContactSearchResult>;

// Re-export commonly used types
export * from './tool-types';
export * from './chat-types';
export * from './network-types';
