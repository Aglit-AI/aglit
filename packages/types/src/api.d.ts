export type { CallToolResult as MCPCallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult as MCPCallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolResultMeta } from './tool-types';
/**
 * Extended CallToolResult that enforces ToolResultMeta structure for _meta.
 * This ensures all tools provide required fields like windowId.
 */
export interface CallToolResult extends Omit<MCPCallToolResult, '_meta'> {
  _meta?: ToolResultMeta;
}
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}
export interface UpdatedChatContext {
  chatId: string;
  chat: {
    contextVariables?: Record<string, string>;
    contextVectorSets?: Record<string, any>;
    [key: string]: any;
  };
  hasContextVariables: boolean;
  variableNames: string[];
  vectorSetIds: string[];
}
export interface MCPAudienceMetadata {
  audience?: ('user' | 'assistant')[];
  priority?: number;
  lastModified?: string;
  [key: string]: unknown;
}
import type { TextContent as MCPTextContent } from '@modelcontextprotocol/sdk/types.js';
export interface AudienceTextContent extends MCPTextContent {
  _meta?: MCPAudienceMetadata;
}
export interface OpenUrlContent {
  type: 'open_url';
  url: string;
  title?: string;
  description?: string;
  _meta?: MCPAudienceMetadata;
}
export type JSONRPCResponse =
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      result: {
        [x: string]: unknown;
        _meta?: {
          [x: string]: unknown;
        };
      };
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
export interface CallToolResultChunk {
  type: 'progress' | 'result' | 'error';
  progress?: number;
  content?: Array<{
    type: 'text';
    text: string;
  }>;
}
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
export * from './tool-types';
