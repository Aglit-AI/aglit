/**
 * @aglit-ai/types
 * Shared TypeScript types for Aglit AI
 */
export type { RemoteClientEnrollment, RemoteClientEnrollmentRequest, TeamEnrollmentProposal } from './generated/runtime-api-types';
export {
  buildEmployeeChatPath, buildNativeEmployeeChatLink,
  buildChatSessionPath, buildNativeChatSessionLink, readChatSessionTarget,
  CHAT_ROUTE_PATH,
  isChatRoutePath,
  parseChatRoute,
} from './chat-routes';
export type { ChatSessionTarget } from './chat-routes';
export { DEFAULT_AGENT_HINTS, LIVE_STREAM_THUMBNAIL_GUIDANCE, resolveAgentHints, validateAgentHints, matchesAgentHintCondition } from './agent-hints';
export type { AgentHint, AgentHintTrigger, AgentHintCondition } from './agent-hints';
export { buildTaskChatRouteLink } from './task-chat-route-link';
export {
  selectEmployeeRealtimeVoice,
  normalizeVoiceGender,
  normalizeEmployeeVoiceSettings,
  selectProviderRealtimeVoice,
  realtimeVoiceCatalogForProvider,
  GROK_REALTIME_VOICES,
  GROK_REALTIME_VOICE_CATALOG,
  SUPPORTED_REALTIME_VOICES,
  OPENAI_CODEX_REALTIME_VOICES,
  OPENAI_CODEX_REALTIME_VOICE_CATALOG,
} from './realtime-voice-selection';
export type {
  EmployeeVoiceGender,
  RealtimeVoiceCatalog,
  EmployeeRealtimeVoiceSelection,
  OpenAiCodexRealtimeVoice,
} from './realtime-voice-selection';

// Provider types and helpers (Provider & ProviderModelSettings types come from tool-schemas)
export {
  PROVIDER_MODELS,
  PROVIDER_LOGO_FILES,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CHAT_PROVIDER,
  DEFAULT_TTS_PROVIDER,
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_VOICE,
  withAglitProviderDefaults,
  getProviderModels,
  getDefaultModel,
  PROVIDER_DEFAULT_MODEL_SELECTION,
  isProviderDefaultModelSelection,
  getProviderModelCandidates,
  resolveProviderModelSelection,
  getProviderLogoFile,
  normalizeProviderInput,
  normalizeProviderReasoningEffort,
  providerDisplayLabel,
  normalizeSessionProvider,
  PROVIDER_REASONING_EFFORTS,
  // TTS types and helpers
  TTS_MODELS,
  getTTSModels,
  getDefaultTTSModel,
  // STT types and helpers
  STT_MODELS,
  getSTTModels,
  getDefaultSTTModel,
  CARTESIA_VOICE_AGENT_VOICE_IDS,
} from './provider-types';
export type {
  WorkspaceModelConfig,
  ModelPolicy,
  ProviderReasoningEffort,
  ProviderModelInfo,
  TTSProvider,
  TTSModelInfo,
  STTProvider,
  STTModelInfo,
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
export * from './intro-phrase-assets';
export type * from './generated/desktop-api-types';
export * as PublicApiSchema from './generated/public-api-types';
// Runtime API types - exported selectively to avoid conflicts with message-types
export type {
  // Schema types (unique to Runtime API)
  SessionId,
  InitSessionRequest,
  InitSessionResponse,
  GetChatResponse,
  ListAgentsResponse,
  GetAgentResponse,
  AgentChatConfig,
  ListChatsResponse,
  SessionEvent,
  TaskChatReadyData,
  ChatAttentionData,
  LiveStreamEvent,
  // Note: ToolCall conflicts with tool-types.ts, use RuntimeApi.ToolCall if needed
  // Operation input/output types
  InitSessionInput,
  GetChatInput,
  DeleteChatInput,
  DeleteChatOutput,
  StopChatOutput,
  UpdateChatTitleInput,
  UpdateChatTitleOutput,
  ProviderStreamPublicInput,
  SessionEventsStreamInput,
  ListChatsInput,
  ListChatsOutput,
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
  // Endpoint type
  RuntimeApiEndpointType,
  MessageOrigin,
} from './generated/runtime-api-types';
// Endpoint constants and route lists (runtime values)
export {
  RuntimeApiEndpoint,
  RUNTIME_API_ENDPOINTS,
  BASE_ROUTES,
  REMOTE_ROUTES,
  REMOTE_ROUTE_PATTERNS,
  REMOTE_BROWSER_ROUTE_DEFS,
  buildRemoteBrowserRoutePath,
  matchRemoteBrowserRoute,
} from './generated/runtime-api-types';
export type { RemoteBrowserRoutePage, RemoteBrowserRouteId } from './generated/runtime-api-types';
// Re-export Runtime API types under namespace for full access
export * as RuntimeApi from './generated/runtime-api-types';
export * from './generated/tool-builder-input';
export * from './generated/tool-ids';
export * from './generated/tool-schemas';
export { getToolDisplayMetadata, getToolActionDisplayMetadata } from './generated/tool-display-metadata';
export * from './generated/docs-examples';
export * from './docs/docs-examples';

// Type alias for all valid API paths (used in typed-handler.ts)
import type { paths } from './generated/desktop-api-types';
export type ApiPaths = keyof paths;

// Task types (avoiding duplicates with tool-schemas.ts)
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
export { parseTaskCompletionArtifacts } from './task-completion-artifacts';
export type { TaskCompletionArtifact } from './task-completion-artifacts';

// Drive types
export * from './drive-types';

// Terminal types
export * from './terminal-types';

// Message types (primary for ChatMessage)
export * from './message-types';

// Network types removed – prefer local definitions in consumers

// Computer metrics types
export * from './computer-metrics-types';
export * from './aglit-widget-types';
export * from './personalization-inspirations';
export * from './local-dev-origins';
export * from './mobile-remote-route-types';

// i18n exports (translations, language utilities)
export {
  SUPPORTED_LANGUAGE_CODES,
  PRIMARY_LANGUAGE_CODES,
  DEFAULT_LANGUAGE,
  normalizeLanguageCode,
  isSupportedLanguage,
  isPrimaryLanguage,
  asLanguageCode,
  type SupportedLanguageCode,
  type PrimaryLanguageCode,
  type BrandedLanguageCode,
} from './i18n/language-codes';
export {
  LANGUAGE_METADATA,
  getLanguageOptions,
  getAllLanguageOptions,
  type LanguageMetadata,
  type PrimaryLanguageOption,
} from './i18n/language-metadata';
export {
  translations,
  type TranslationKeys,
  type TranslationKey,
  type TranslationValue,
  en,
  enUS,
  enGB,
  zh,
  ja,
  ko,
  hi,
  es,
  fr,
  de,
  it,
  pt,
  ru,
  pl,
  nl,
  yue,
} from './i18n/translations';
export {
  getLocalizedString,
  getLocalizedEntity,
  createLocalizedString,
} from './i18n/localization-utils';
export {
  LANGUAGE_PREFERENCE_KEY,
  SYSTEM_LANGUAGE,
  parseLanguagePreference,
  getEffectiveLanguage,
  type LanguagePreference,
} from './i18n/language-preference';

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
  IC_TOOL_ACTIONS,
  GOOGLE_WORKSPACE_TOOL_IDS,
  MANAGER_TOOL_ACTIONS,
  resolveOrgRole,
  getRoleToolActions,
} from './roles';
export type { OrgRole } from './roles';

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

// Note: tool-schemas already exported above (line 34)

// User types
export * from './user-types';
export * from './social-links';

// Subdomain types
export * from './subdomain-types';

// Remote access routes (generated from OpenAPI schemas)
export {
  REMOTE_ACCESS_BASE_PATH,
  REMOTE_ACCESS_API_PREFIX,
  REMOTE_ACCESS_PREFIXES,
  RUNTIME_API_ROUTE_DEFS,
  buildRuntimeApiPath,
  buildRuntimeApiPathFromInput,
  buildRuntimeApiUrl,
  buildRuntimeApiUrlFromInput,
  createRuntimeApiClient,
  getRuntimeApiRequestBodyFromInput,
  matchRoute,
  getRoutesForContext,
} from './generated/runtime-api-types';
export type {
  RemoteAccessContext,
  RouteDefinition,
  RouteParams,
  RuntimeApiInput,
  RuntimeApiInputMap,
  RuntimeApiOutput,
  RuntimeApiOutputMap,
  RuntimeApiPreparedRequest,
  RuntimeApiQueryParams,
  RuntimeApiTransport,
} from './generated/runtime-api-types';

// Subscription types
export * from './subscription-types';

// Security types
export * from './security-types';
export * from './approval-resource';
export * from './security/cors';

// Storage types
export * from './storage-types';

// Memory types (app and website memories)
export * from './memory/entity-memory-types';

// HTML templates
export * from './html-templates';
export * from './account-passkeys';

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
export * from './runtime-api-client';
export * from './session-asset-reference';
export * from './device-settings-request';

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
export * from './utils/sessionParticipants';
export * from './tool-presentation-types';

// Live stream + interaction types
export * from './stream-interaction-types';
export * from './live-stream-types';
export * from './avatar-types';

// Remote access error constants
export * from './remote-access-errors';

// Agent validation utilities
export * from './validation/agent-validation';

// Tool validation utilities
export * from './validation/tool-validation';

// User/system settings
export type {
  NullableProviderModelSettings,
  ToolApprovalMode,
  UpdateUserSettingsRequest,
} from './user-settings-types';

// Internationalization (i18n) - centralized translations and language utilities

export { isTextProofPath } from './proof-path-policy';

export { normalizePrimaryDesktopStreamId } from './remote-desktop-stream-identity';

export {
  RealtimeVoiceSession,
  RealtimeVoiceTurnDispatcher,
  voiceUtf8Length,
} from './realtime-voice-session';
export type {
  RealtimeVoiceEvent,
  RealtimeVoiceEnvironment,
  RealtimeVoiceOutput,
  RealtimeVoicePeer,
  RealtimeVoiceStream,
  RealtimeVoiceTrackEvent,
  RealtimeVoiceTrack,
  RealtimeVoiceChannel,
  RealtimeVoiceDescription,
} from './realtime-voice-session';

export { getVoiceSpeechEntries, type VoiceSpeechEntry } from './realtime-voice-speech';

export * from './task-email-template';

export * from './team-invitation-links';
export * from './team-role';

export { RETIRED_WEBSITE_TOOL_IDS, isRetiredWebsiteTool } from './retired-website-tools';

export { RETIRED_CUSTOM_TOOL_IDS, isRetiredCustomTool, retiredCustomToolMessage } from './retired-custom-tools';
export * from './private-sites';

export { isPipelineDeviceId } from './pipeline-native-execution';

export * from './storybook-avatar';

export * from './employee-persona-defaults';
