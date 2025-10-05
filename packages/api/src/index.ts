/**
 * @aglit-ai/api
 * Core API services and routers for Aglit AI
 */

// Export main routers
export { createAgentRouter, killExecuteOneShotProcess } from './routers/agent-router';
export { createBrowserProfileRouter } from './routers/browser-profile-router';
export { createGeminiRouter } from './routers/gemini-router';
export { createChatRouter } from './routers/legacy/chat-router';
export { createModelRouter } from './routers/legacy/model-router';
export { createMCPHttpRouter } from './routers/mcp-http-router';
// MCP SDK OAuth integration completed - files removed
export { createProxyRouter } from './routers/proxy-router';
export { createRemoteAccessRouter } from './routers/remote-access-router';
export { createSessionHistoryRouter } from './routers/session-history-router';
export { createSetupRouter } from './routers/setup-router';
export { createSubscriptionRouter } from './routers/subscription-router';
export { createSystemRouter } from './routers/system-router';
export { createTaskRouter } from './routers/task-router';
export { createTerminalProfileRouter } from './routers/terminal-profile-router';
export { createTerminalSessionsRouter } from './routers/terminal-sessions-router';
export { createToolProvidersRouter } from './routers/tool-providers-router';
export { createUserOAuthRouter } from './routers/user-oauth-router';
export { createUserToolsRouter as createUserRouter } from './routers/user-tools-router';
export { createVMInstallationRouter, createVMProfileRouter, createVMRouter } from './routers/vm-router';

// Export core services
export { AgentManagementService } from './services/agent/agent-management-service';
export { ChatGPTDesktopAgentManager as ChatGPTDesktopManager } from './services/agent/chatgpt-desktop-agent-manager';
export { ClaudeDesktopAgentManager as ClaudeDesktopManager } from './services/agent/claude-desktop-agent-manager';
export { EvaluationStorageService } from './services/agent/evaluation-storage-service';
export { ApiKeyOAuthProvider } from './services/auth/api-key-oauth-provider';
export { ApiKeyService } from './services/auth/api-key-service';
export { AutoUpdaterService } from './services/core/auto-updater-service';
export { BrowserService } from './services/core/browser-service';
export { SessionManager } from './services/core/session-manager';
export { TerminalService } from './services/core/terminal-service';
export { AgentChatService } from './services/legacy/agent-chat-service';
export { ChatService } from './services/legacy/chat-service';
export { ModelManagementService } from './services/legacy/model-management-service';
export { ProxyService } from './services/legacy/proxy-service';
export { BrowserProfileService } from './services/profile/browser-profile-service';
export { TerminalProfileService } from './services/profile/terminal-profile-service';
export { OAuthCredentialService } from './services/remote/oauth-credential-service';
export { SessionHistoryService } from './services/session-history-service';
export { SubscriptionProxyService as SubscriptionService } from './services/subscription/subscription-proxy-service';
export { TaskService } from './services/task/task-service';
export { LocalToolsProviderService } from './services/tool/local-tools-provider-service';
export { ToolsProviderService } from './services/tool/tools-provider-service';
export { UserInformationService } from './services/user/user-information-service';
export { VMProfileService } from './services/vm-profile-service';
export { VMService } from './services/vm-service';
// RSA services
export { AgentRemoteStatusService } from './services/agent/agent-remote-status-service';
export { DynamicClientRegistry } from './services/remote/dynamic-client-registry';
export { RemoteAccessService } from './services/remote/remote-access-service';
export {
  RSAKeyManagerService, type LoadPrivateKeyResult, type RSAKeypair, type SecureStoreResult, type SignatureResult,
  type VerificationResult
} from './services/remote/rsa-key-manager-service';

// Export storage services
export { CloudflareKVStorage } from './services/core/cloudflare-kv-storage';
export { FileStorageManager, FileStorageManager as StorageManager } from './services/core/file-storage-manager';
export { StorageFactory } from './services/core/storage-factory';
// Storage interfaces now exported from @aglit-ai/types package


// Export tools and utilities
export { BrowserBuilderProvider } from './services/tool/tools/providers/browser-builder/browser-builder-provider';
export { BrowserProvider } from './services/tool/tools/providers/browser/browser-provider';

export { OAuthManager } from './services/tool/tools/auth/oauth-manager';
export { TerminalBuilderProvider } from './services/tool/tools/providers/terminal-builder/terminal-builder-provider';
export { TerminalProvider } from './services/tool/tools/providers/terminal/terminal-provider';
export { BaseRouter } from './utils/base-router';
export { RouteRegistry } from './utils/route-registry';

// Export middleware
export { csrfMiddleware, setupCSRFMiddleware } from './middleware/csrf-middleware';
export {
  createAgentSubdomainUrl, createSubdomainResolver, generateSubdomainForAgent, getResolvedAgentId,
  hasVerifiedAgent
} from './middleware/subdomain-resolver';

// Export LLM services
export { OllamaInstaller } from './llm/ollama-installer';

// Re-export all types from the shared types package
export * from '@aglit-ai/types';
