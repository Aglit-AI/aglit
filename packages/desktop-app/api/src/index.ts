import 'reflect-metadata';

const MANAGED_FAST_DEPLOY_PROBE = '2026-05-06T10:26:00Z';
void MANAGED_FAST_DEPLOY_PROBE;

/**
 * Core API services and routers for Aglit AI
 */

// Export standalone server and bootstrap
export {
  startServer,
  createApp,
  createCanonicalUserApiRouter,
  type ServerOptions,
  type ServerInstance,
} from './server';
export {
  bootstrapServices,
  getBootstrapResult,
  isBootstrapped,
  resetBootstrap,
  type BootstrapOptions,
  type BootstrapResult,
} from './bootstrap';

// Export main routers
export { createAgentRouter } from './routers/agent-router';
// Note: browser-profile-router, terminal-profile-router, desktop-app-profile-router removed
// Functionality migrated to first-party tools (see tool-schemas/system.yaml)
export { createBugReportRouter } from './routers/bug-report-router';
export { createDesktopSessionRouter } from './routers/desktop-session-router';
export { createGeminiRouter } from './routers/gemini-router';
export { createChatsRouter } from './routers/chats-router';
export { createRemoteAccessMCPHttpRouter as createMCPHttpRouter } from './routers/remote-access-mcp-http-router';
export { killProviderInvocation } from './services/provider/provider-process-manager-service';
// MCP SDK OAuth integration completed - files removed
export { createRemoteAccessServer, startRemoteAccessServer } from './remote-access-server';
export { createRemoteChatServer, startRemoteChatServer } from './remote-chat-server';
export { createRemoteWebhookServer, startRemoteWebhookServer } from './remote-webhook-server';
export { createRemoteAccessManagementRouter } from './routers/remote-access-management-router';
export {
  createRemoteAccessMcpRouter,
  getMCPRouterManager,
} from './routers/remote-access-mcp-router';
export { createRemoteAccessRouter } from './routers/remote-access-router';
export { createPerformanceMetricsRouter } from './routers/performance-metrics-router';
export { createWorkspaceRouter } from './routers/workspaces-router';
export { createPublicApiRouter } from './routers/public-api-router';
export { createPushNotificationRouter } from './routers/push-notification-router';
export { createRemoteUserAccessRouter } from './routers/remote-user-access-router';
export { createSessionAssetsRouter } from './routers/session-assets-router';
export { createSessionLiveStreamRouter } from './routers/session-live-stream-router';
export { createSetupRouter } from './routers/setup-router';
export { createSkillsRouter } from './routers/skills-router';
export { createSubscriptionRouter } from './routers/subscription-router';
export { createSystemRouter } from './routers/system-router';
export { createTerminalSessionsRouter } from './routers/terminal-sessions-router';
export { createToolProvidersRouter } from './routers/tool-providers-router';
export { createUserOAuthRouter } from './routers/user-oauth-router';
export { createUserSettingsRouter } from './routers/user-settings-router';
export { createUserToolsRouter as createUserRouter } from './routers/user-tools-router';

// Export core services
export { AgentManagementService } from './services/agent/agent-management-service';
export { ChatGPTDesktopAgentManager as ChatGPTDesktopManager } from './services/agent/chatgpt-desktop-agent-manager';
export { ClaudeDesktopAgentManager as ClaudeDesktopManager } from './services/agent/claude-desktop-agent-manager';
export { EvaluationStorageService } from './services/agent/evaluation-storage-service';
export { PdfConversionService } from './services/asset/pdf-conversion-service';
export { ApiKeyOAuthProvider } from './services/auth/api-key-oauth-provider';
export { ApiKeyService } from './services/auth/api-key-service';
export { AutoUpdaterService } from './services/core/auto-updater-service';
export { BrowserService } from './services/core/browser/browser-automation-service';
export { BugReportService } from './services/bug/bug-report-service';
export { BugReportStorageService } from './services/bug/bug-report-storage-service';
export { ContainerBackendManager } from './services/core/container-service';
export { HomeAssistantService } from './services/core/home-assistant-service';
export { WindowRecordingService } from './services/core/window';
export { DesktopService } from './services/core/desktop-automation-service';
export { DesktopAppSecurityService } from './services/core/desktop/desktop-app-security-service';
export { PerformanceMetricsService } from './services/core/performance-metrics-service';
export { SessionManager } from './services/core/session-manager';
export { TerminalService } from './services/core/terminal/terminal-automation-service';
export { WarmSessionManager } from './services/core/warm-session-manager';
export { LiveStreamControllerService } from './services/live-stream/live-stream-controller-service';
export { LiveStreamEventStore } from './services/live-stream/live-stream-event-store';
export { StreamStateRepository } from './services/live-stream/stream-state-repository';
export { BrowserProfileService } from './services/profile/browser-profile-service';
export { TerminalProfileService } from './services/profile/terminal-profile-service';
export { DesktopAppProfileService } from './services/profile/desktop-app-profile-service';
export { OAuthCredentialService } from './services/remote/oauth-credential-service';
export {
  ChatOrchestratorService,
  recoverStaleCodexProviderInvocations,
} from './services/chat/chat-orchestrator-service';
export { ChatHistoryService } from './services/chat/chat-history-service';
export { ConversationSearchService } from './services/chat/conversation-search-service';
export { SubscriptionProxyService as SubscriptionService } from './services/subscription/subscription-proxy-service';
export { SystemSettingsService } from './services/system-settings-service';
export { TaskSchedulerService } from './services/task/task-scheduler-service';
export { TaskService } from './services/task/task-service';
export { WorkspaceStartStreamHeartbeatService } from './services/workspace/workspace-start-stream-heartbeat-service';
export { OAuthManager } from './services/tool/auth/oauth-manager';
export { BrowserProvider } from './services/tool/first-party-providers/browser/browser-provider';
export { LocalToolsProviderService } from './services/tool/local-tools-provider-service';
export { ToolsProviderService } from './services/tool/tools-provider-service';
export { ToolMetricsService } from './services/tool/tool-metrics-service';
export { UserInformationService } from './services/user/user-information-service';
export { AgentSyncService } from './services/default/agent-sync-service';
export {
  GLOBAL_SKILL_LIMITS,
  type GlobalSkillRecord,
  type GlobalSkillKind,
} from './services/skills/global-skills-service';
// RSA services
export { DynamicClientRegistry } from './services/remote/dynamic-client-registry';
export { PushNotificationService } from './services/remote/push-notification-service';
export { RemoteAccessService } from './services/remote/remote-access-service';
export { RemoteSessionService } from './services/remote/remote-session-service';
export {
  RSAKeyManagerService,
  type LoadPrivateKeyResult,
  type RSAKeypair,
  type SecureStoreResult,
  type SignatureResult,
  type VerificationResult,
} from './services/remote/rsa-key-manager-service';

// Export storage services
export {
  FileStorageManager,
  FileStorageManager as StorageManager,
} from './services/core/file-storage-manager';
export { StorageFactory } from './services/core/storage-factory';
// Storage interfaces now exported from @aglit-ai/types package

// Export tools and utilities
export { BaseRouter } from './utils/base-router';
export { PathManager } from './utils/path-manager';
export { PermissionManager } from './utils/permission-manager';
export { RouteRegistry } from './utils/route-registry';

// Export middleware
export { csrfMiddleware, setupCSRFMiddleware } from './middleware/csrf-middleware';
export {
  createAgentSubdomainUrl,
  createSubdomainResolver,
  generateSubdomainForAgent,
  getResolvedAgentId,
  hasVerifiedAgent,
} from './middleware/subdomain-resolver-middleware';

// Re-export all types from the shared types package
export * from '@aglit-ai/types';
