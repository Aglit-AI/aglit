/**
 * @aglit-ai/types
 * Shared TypeScript types for Aglit AI
 */
export {
  PROVIDER_MODELS,
  PROVIDER_LOGO_FILES,
  getProviderModels,
  getDefaultModel,
  getVisionModels,
  getDefaultVisionModel,
  getProviderLogoFile,
  normalizeProviderInput,
  providerDisplayLabel,
  normalizeSessionProvider,
  TTS_MODELS,
  getTTSModels,
  getDefaultTTSModel,
  STT_MODELS,
  getSTTModels,
  getDefaultSTTModel,
  AVATAR_MODELS,
  AVATAR_SCENES,
  getAvatarModel,
  getDefaultAvatarModel,
  getAvatarScene,
  getDefaultAvatarScene,
  getAvatarForNewAgent,
  ROOT_AGENT_AVATAR_ID,
  DEFAULT_NEW_AGENT_AVATAR_ID,
  DEFAULT_NEW_AGENT_VOICE_ID,
} from './provider-types';
export type {
  ProviderModelInfo,
  TTSProvider,
  TTSModelInfo,
  STTProvider,
  STTModelInfo,
  AvatarModelInfo,
  AvatarSceneInfo,
  VoiceInfo,
  CustomTTSModelInfo,
  CustomSTTModelInfo,
  ModelProviderTransport,
  ModelProviderAuth,
  CustomTTSProvider,
  CustomSTTProvider,
  CustomVisionProvider,
  CustomEmbeddingProvider,
  CustomModelProvider,
} from './provider-types';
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
export type {
  CallToolRequest,
  Tool as MCPTool,
  TextContent,
  JSONRPCError,
} from '@modelcontextprotocol/sdk/types.js';
export * from './agent-types';
export * from './intro-phrase-assets';
export * from './generated/desktop-api-types';
export type {
  SessionId,
  InitSessionRequest,
  InitSessionResponse,
  GetChatResponse,
  ListAgentsResponse,
  GetAgentResponse,
  AgentChatConfig,
  ListChatsResponse,
  SessionEvent,
  LiveStreamEvent,
  InitSessionInput,
  GetChatInput,
  DeleteChatInput,
  DeleteChatOutput,
  StopChatOutput,
  UpdateChatTitleInput,
  UpdateChatTitleOutput,
  SendMessageInput,
  SendMessageOutput,
  SessionEventsStreamInput,
  ListChatsInput,
  ListChatsOutput,
  SearchChatsInput,
  SearchChatsOutput,
  ListAgentsOutput,
  GetAgentInput,
  GetAgentOutput,
  GetAgentChatConfigInput,
  GetAgentChatConfigOutput,
  CheckAuthOutput,
  AuthenticateInput,
  AuthenticateOutput,
  GetLiveStreamStateInput,
  GetLiveStreamStateOutput,
  GetSessionAssetInput,
  ChatApiEndpointType,
} from './generated/chat-api-types';
export {
  ChatApiEndpoint,
  CHAT_API_ENDPOINTS,
  BASE_ROUTES,
  USER_ROUTES,
  PUBLIC_ROUTES,
} from './generated/chat-api-types';
export * as ChatApi from './generated/chat-api-types';
export * from './generated/tool-builder-input';
export * from './generated/tool-ids';
export * from './generated/tool-schemas';
export * from './generated/docs-examples';
export * from './docs/docs-examples';
import type { paths } from './generated/desktop-api-types';
export type ApiPaths = keyof paths;
export type {
  TaskId,
  TaskStatus,
  TimeBasedTaskFrequency,
  TaskActionType,
  ToolActionConfig,
  Task,
  TaskRun,
  TaskRunLogEntry,
  TaskRunDetail,
  CreateTaskRequest,
  UpdateTaskRequest,
  TaskListResponse,
  TaskResponse,
  TaskRunListResponse,
  TaskRunResponse,
} from './task-types';
export { DEFAULT_WORKFLOW_CONTEXT_ENV } from './task-types';
export * from './drive-types';
export * from './terminal-types';
export * from './message-types';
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
export * from './tools/auth';
export * from './tools/setup';
export * from './tools/tools';
export * from './user-types';
export * from './subdomain-types';
export {
  REMOTE_ACCESS_BASE_PATH,
  REMOTE_ACCESS_PREFIXES,
  CHAT_API_ROUTE_DEFS,
  buildChatApiPath,
  matchRoute,
  getRoutesForContext,
} from './generated/chat-api-types';
export type { RemoteAccessContext, RouteDefinition, RouteParams } from './generated/chat-api-types';
export * from './subscription-types';
export * from './security-types';
export * from './security/cors';
export * from './storage-types';
export * from './memory/entity-memory-types';
export * from './html-templates';
export * from './defaults/agent-profiles';
export * from './defaults/browser-profiles';
export * from './defaults/container-profiles';
export * from './defaults/desktop-app-profiles';
export * from './defaults/terminal-profiles';
export * from './defaults/strings';
export * from './docs/docs-examples';
export * from './root-agent-contexts';
export * from './example-phrase-filterer';
export * from './chat-api-client';
export type {
  User,
  CreateUserRequest,
  UpdateUserRequest,
  CreateUserResponse,
  UpdateUserResponse,
  GetUserResponse,
  DeleteUserResponse,
} from './user-types';
export * from './session-chat-types';
export * from './stream-interaction-types';
export * from './live-stream-types';
export * from './avatar-types';
export * from './remote-access-errors';
export * from './validation/agent-validation';
export * from './validation/tool-validation';
export type {
  NullableProviderModelSettings,
  ToolApprovalMode,
  UpdateUserSettingsRequest,
} from './user-settings-types';
export * from './i18n';
