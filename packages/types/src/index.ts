/**
 * @aglit-ai/types
 * Shared TypeScript types for Aglit AI
 */

export * from './provider-types';

// API types (core only, avoiding conflicts)
export type {
  CallToolResult,
  CallToolResultChunk,
  ApiResponse,
  UpdatedChatContext,
  MCPAudienceMetadata,
  AudienceTextContent,
  ExtendedJSONSchema,
  ExtendedJSONSchemaProperty,
  JSONRPCResponse,
} from './api';

// Re-export MCP types
export type {
  CallToolRequest,
  Tool as MCPTool,
  TextContent,
  JSONRPCError,
} from '@modelcontextprotocol/sdk/types.js';

// Agent types
export * from './agent-types';
export * from './generated/agent-interface';
export * from './generated/api-types';
export * from './generated/tool-builder-input';
export * from './generated/tool-ids';
export * from './generated/tool-schemas';
export * from './generated/docs-examples';
export * from './docs/docs-examples';

// Type alias for all valid API paths (used in typed-handler.ts)
import type { paths } from './generated/api-types';
export type ApiPaths = keyof paths;

// Task types
export * from './task-types';

// Drive types
export * from './drive-types';

// Terminal types
export * from './terminal-types';

// Message types (primary for ChatMessage)
export * from './message-types';

// Network types removed – prefer local definitions in consumers

// Tool execution types from tool-types.ts
export type {
  AglitToolRequestMeta,
  ToolResultMeta,
  ToolInvocationSource,
  ToolCall,
  BackgroundToolExecution,
  BackgroundToolOutput,
  ToolExecutionOptions,
  SystemTool,
  GoogleContact,
  ContactSearchResult,
  // Tool event types (SSE)
  ToolEventExecutionStatus,
  ToolEventExecutionContext,
  ToolEventPayloadBase,
  ToolStartEventPayload,
  ToolCompleteEventPayload,
  ToolErrorEventPayload,
  ToolEventPayload,
  ToolEventType,
  ToolSSEEvent,
} from './tool-types';

export {
  FINALIZE_TOOL_ID,
  TODO_TOOL_IDS,
  ALWAYS_ENABLED_TOOL_IDS,
  isFinalizationTool,
  isAlwaysEnabledTool,
  SYSTEM_TOOLS,
  // Tool category icons
  TOOL_ICON_BROWSER,
  TOOL_ICON_BROWSER_PROFILE,
  TOOL_ICON_TERMINAL,
  TOOL_ICON_TERMINAL_PROFILE,
  TOOL_ICON_DESKTOP,
  TOOL_ICON_FILE,
  TOOL_ICON_APP,
  TOOL_ICON_AGENT,
  TOOL_ICON_SYSTEM,
  TOOL_ICON_TOOL_UPDATE,
  TOOL_ICON_IMAGE,
  TOOL_ICON_DEBUGGER,
  TOOL_ICON_ASSET,
  TOOL_ICON_CODE_DEBUGGER,
  TOOL_CATEGORY_ICONS,
  deriveToolIcon,
  resolveToolIcon,
} from './tool-types';

// Tool-specific types
export * from './tools/auth';
export * from './tools/setup';
export * from './tools/tools';

// Auto-generated tool schemas and types
export * from './generated/tool-schemas';

// User types
export * from './user-types';

// Subdomain types
export * from './subdomain-types';

// Remote access routes
export * from './remote-access-routes';

// Subscription types
export * from './subscription-types';

// Security types
export * from './security-types';
export * from './security/cors';

// Storage types
export * from './storage-types';

// Memory types (app and website memories)
export * from './memory/entity-memory-types';

// HTML templates
export * from './html-templates';

// Shared defaults
export * from './defaults/agent-profiles';
export * from './defaults/browser-profiles';
export * from './defaults/container-profiles';
export * from './defaults/desktop-app-profiles';
export * from './defaults/terminal-profiles';
export * from './defaults/strings';
export * from './docs/docs-examples';
export * from './root-agent-contexts';
export * from './example-phrase-filterer';

// Worker-safe exports (no Node.js dependencies)
export type {
  User,
  CreateUserRequest,
  UpdateUserRequest,
  CreateUserResponse,
  UpdateUserResponse,
  GetUserResponse,
  DeleteUserResponse,
} from './user-types';

// Session-based chat history types (includes todo types)
export * from './session-chat-types';

// Live stream + interaction types
export * from './stream-interaction-types';
export * from './live-stream-types';

// Remote access error constants
export * from './remote-access-errors';

// Agent validation utilities
export * from './validation/agent-validation';

// Tool validation utilities
export * from './validation/tool-validation';

// User/system settings
export type {
  NullableProviderModelSettings,
  UpdateUserSettingsRequest,
} from './user-settings-types';
