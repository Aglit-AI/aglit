import 'reflect-metadata';

/**
 * Core API services and routers for Aglit AI
 */

// Export main routers
export { createAgentRouter } from './routers/agent-router';
export { createBrowserProfileRouter } from './routers/browser-profile-router';
export { createDesktopSessionRouter } from './routers/desktop-session-router';
export { createGeminiRouter } from './routers/gemini-router';
export { createProviderInvocationRouter } from './routers/provider-invocation-router';
export { createRemoteAccessMCPHttpRouter as createMCPHttpRouter } from './routers/remote-access-mcp-http-router';
export { killProviderInvocation } from './services/provider/provider-process-manager-service';
// MCP SDK OAuth integration completed - files removed
export { createRemoteAccessServer, startRemoteAccessServer } from './remote-access-server';
export { createRemoteChatServer, startRemoteChatServer } from './remote-chat-server';
export { createRemoteAccessManagementRouter } from './routers/remote-access-management-router';
export {
  createRemoteAccessMcpRouter,
  getMCPRouterManager,
} from './routers/remote-access-mcp-router';
export { createRemoteAccessPublicChatRouters } from './routers/remote-access-public-chat-router';
export { createRemoteAccessUserChatRouters } from './routers/remote-access-user-chat-router';
// Deprecated - kept for rollback capability
export { createLiveStreamInteractionRouter } from './routers/live-stream-interaction-router';
export { createPerformanceMetricsRouter } from './routers/performance-metrics-router';
export { createPublicApiRouter } from './routers/public-api-router';
export { createPushNotificationRouter } from './routers/push-notification-router';
export { createRemoteAccessChatRouter } from './routers/remote-access-chat-router';
export { createRemoteUserAccessRouter } from './routers/remote-user-access-router';
export { createSessionAssetsRouter } from './routers/session-assets-router';
export { createSessionLayoutRouter } from './routers/session-layout-router';
export { createSessionLiveStreamRouter } from './routers/session-live-stream-router';
export { createSessionHistoryRouter } from './routers/sessions-router';
export { createSetupRouter } from './routers/setup-router';
export { createSubscriptionRouter } from './routers/subscription-router';
export { createSystemRouter } from './routers/system-router';
export { createTaskRouter } from './routers/task-router';
export { createTerminalProfileRouter } from './routers/terminal-profile-router';
export { createTerminalSessionsRouter } from './routers/terminal-sessions-router';
export { createToolProvidersRouter } from './routers/tool-providers-router';
export { createUserOAuthRouter } from './routers/user-oauth-router';
export { createUserSettingsRouter } from './routers/user-settings-router';
export { createUserToolsRouter as createUserRouter } from './routers/user-tools-router';
export {
  createVMInstallationRouter,
  createVMProfileRouter,
  createVMRouter,
} from './routers/vm-router';

// Export core services
export { AgentManagementService } from './services/agent/agent-management-service';
export { AgentMemoryService } from './services/agent/agent-memory-service';
export { ChatGPTDesktopAgentManager as ChatGPTDesktopManager } from './services/agent/chatgpt-desktop-agent-manager';
export { ClaudeDesktopAgentManager as ClaudeDesktopManager } from './services/agent/claude-desktop-agent-manager';
export { EvaluationStorageService } from './services/agent/evaluation-storage-service';
export { PdfConversionService } from './services/asset/pdf-conversion-service';
export { ApiKeyOAuthProvider } from './services/auth/api-key-oauth-provider';
export { ApiKeyService } from './services/auth/api-key-service';
export { AutoUpdaterService } from './services/core/auto-updater-service';
export { BrowserService } from './services/core/browser-service';
export { ContainerBackendManager } from './services/core/container-service';
export { DesktopCapturerService } from './services/core/desktop-capturer-service';
export { DesktopService } from './services/core/desktop-service';
export { PerformanceMetricsService } from './services/core/performance-metrics-service';
export { SessionManager } from './services/core/session-manager';
export { TerminalService } from './services/core/terminal-service';
export { WarmSessionManager } from './services/core/warm-session-manager';
export { LiveStreamControllerService } from './services/live-stream/live-stream-controller-service';
export { LiveStreamEventStore } from './services/live-stream/live-stream-event-store';
export { StreamStateRepository } from './services/live-stream/stream-state-repository';
export { BrowserCredentialService } from './services/profile/browser-credential-service';
export { BrowserProfileService } from './services/profile/browser-profile-service';
export { TerminalProfileService } from './services/profile/terminal-profile-service';
export { OAuthCredentialService } from './services/remote/oauth-credential-service';
export { ChatOrchestratorService } from './services/chat/chat-orchestrator-service';
export { ChatHistoryService } from './services/chat/chat-history-service';
export { ConversationSearchService } from './services/chat/conversation-search-service';
export { SubscriptionProxyService as SubscriptionService } from './services/subscription/subscription-proxy-service';
export { SystemSettingsService } from './services/system-settings-service';
export { TaskSchedulerService } from './services/task/task-scheduler-service';
export { TaskService } from './services/task/task-service';
export { OAuthManager } from './services/tool/auth/oauth-manager';
export { BrowserProvider } from './services/tool/first-party-providers/browser/browser-provider';
export { LocalToolsProviderService } from './services/tool/local-tools-provider-service';
export { ToolsProviderService } from './services/tool/tools-provider-service';
export { UserInformationService } from './services/user/user-information-service';
export { AgentSyncService } from './services/default/agent-sync-service';
export { VMProfileService } from './services/vm-profile-service';
export { VMService } from './services/vm-service';
export { VmRemoteExecutionService } from './services/vm/vm-remote-execution-service';
export { VmTunnelManager } from './services/vm/vm-tunnel-manager';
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
export { RemoteTunnelService } from './services/remote/remote-tunnel-service';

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
