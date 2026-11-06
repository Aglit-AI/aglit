// Shared API types between frontend and backend
// import {
//   ContactSearchResult,
//   GoogleCalendarEvent,
//   GoogleDriveFile,
//   GoogleGmailMessage,
// } from './tool-types';

// Re-export MCP types from the official SDK
export type { CallToolResult as MCPCallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult as MCPCallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolResultMeta } from './tool-types';

/**
 * Extended CallToolResult that enforces ToolResultMeta structure for _meta.
 * This ensures all tools provide required fields like windowId.
 */
export interface CallToolResult extends Omit<MCPCallToolResult, '_meta'> {
  // The SDK result has an extension index signature. Omit maps that signature
  // to unknown, so retain the SDK's named fields explicitly.
  content: MCPCallToolResult['content'];
  isError?: MCPCallToolResult['isError'];
  structuredContent?: MCPCallToolResult['structuredContent'];
  _meta?: ToolResultMeta;
}

// Base response interface
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// Chat context update information
export interface UpdatedChatContext {
  chatId: string;
  chat: {
    contextVariables?: Record<string, string>;
    contextVectorSets?: Record<string, any>;
    [key: string]: any; // Allow other chat properties
  };
  hasContextVariables: boolean;
  variableNames: string[];
  vectorSetIds: string[];
}

// Use official MCP response types with _meta for audience annotations
// Following MCP specification examples for audience-specific content
export interface MCPAudienceMetadata {
  audience?: ('user' | 'assistant')[];
  priority?: number;
  lastModified?: string;
  [key: string]: unknown;
}

// Import TextContent at module level
import type { TextContent as MCPTextContent } from '@modelcontextprotocol/sdk/types.js';

// Extend MCP TextContent to include audience metadata
export interface AudienceTextContent extends MCPTextContent {
  _meta?: MCPAudienceMetadata;
}

// Custom content type for opening URLs (e.g., OAuth flows)
export interface OpenUrlContent {
  type: 'open_url';
  url: string;
  title?: string;
  description?: string;
  _meta?: MCPAudienceMetadata;
}

// Create union type for JSON-RPC responses that can handle both success and error
export type JSONRPCResponse =
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      result: { [x: string]: unknown; _meta?: { [x: string]: unknown } };
    }
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      error: {
        code: number;
        message: string;
        data?: any;
      };
    };

// Create our own streaming chunk type since MCP SDK doesn't export one
export interface CallToolResultChunk {
  type: 'progress' | 'result' | 'error';
  progress?: number;
  content?: Array<{ type: 'text'; text: string }>;
}

// Extended JSON Schema interfaces to support x-type field for variable optimization
export interface ExtendedJSONSchemaProperty {
  type?: string | string[];
  description?: string;
  'x-type'?: 'id' | 'url' | 'plaintext';
  items?: ExtendedJSONSchemaProperty;
  properties?: Record<string, ExtendedJSONSchemaProperty>;
  required?: string[];
  [key: string]: any;
}

export interface ExtendedJSONSchema {
  type?: string | string[];
  properties?: Record<string, ExtendedJSONSchemaProperty>;
  required?: string[];
  items?: ExtendedJSONSchemaProperty;
  'x-type'?: 'id' | 'url' | 'plaintext';
  [key: string]: any;
}

// Re-export commonly used types
export * from './tool-types';
