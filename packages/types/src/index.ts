/**
 * @aglit-ai/types
 * Shared TypeScript types for Aglit AI
 */

// API types (core only, avoiding conflicts)
export {
  CallToolResult,
  CallToolResultChunk,
  ApiResponse,
  UpdatedChatContext,
  MCPAudienceMetadata,
  AudienceTextContent,
  ExtendedJSONSchema,
  ExtendedJSONSchemaProperty,
  JSONRPCResponse
} from './api';

// Re-export MCP types
export type {
  CallToolRequest,
  Tool as MCPTool,
  TextContent,
  JSONRPCError
} from '@modelcontextprotocol/sdk/types.js';

// Agent types
export * from './agent-types';
export * from './generated/agent-interface';
export * from './generated/tool-builder-input';

// Task types
export * from './task-types';

// Drive types
export * from './drive-types';

// Terminal types
export * from './terminal-types';

// Message types (primary for ChatMessage)
export * from './message-types';

// Additional chat types (non-conflicting)
export {
  StreamData
} from './chat-types';


// Standard tool definition interface
export * from './tools/tool-definition';

// Network types (only non-conflicting ones)
export {
  RequestOptions
} from './network-types';

// Tool execution types from tool-types.ts
export {
  ToolCall,
  BackgroundToolExecution,
  BackgroundToolOutput,
  ToolExecutionOptions,
  SystemTool,
  SYSTEM_TOOLS,
  GoogleContact,
  ContactSearchResult
} from './tool-types';

// Tool-specific types
export * from './tools/auth';
export * from './tools/setup';
export * from './tools/tools';

// Path utilities
export { PathManager } from './path-utils';

// VM types
export * from './vm-types';

// User types
export * from './user-types';

// Subdomain types
export * from './subdomain-types';

// Subscription types
export * from './subscription-types';

// Storage types
export * from './storage-types';

// HTML templates
export * from './html-templates';

// Worker-safe exports (no Node.js dependencies)
export {
  User,
  CreateUserRequest,
  UpdateUserRequest,
  CreateUserResponse,
  UpdateUserResponse,
  GetUserResponse,
  DeleteUserResponse
} from './user-types';

// Session-based chat history types
export * from './session-chat-types';
