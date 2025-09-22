/**
 * @aglit-ai/api
 * Core API services and routers for Aglit AI
 */

// Export main routers
export { createAgentRouter } from './routers/agent-router';
export { createBrowserProfileRouter } from './routers/browser-profile-router';
export { createChatRouter } from './routers/legacy/chat-router';
export { createGeminiRouter } from './routers/gemini-router';
export { createModelRouter } from './routers/legacy/model-router';
export { createMCPHttpRouter } from './routers/mcp-http-router';
// New MCP SDK OAuth provider services
export { MCPOAuthProvider } from './services/auth/mcp-oauth-provider';
export { MCPClientStore } from './services/auth/mcp-client-store';
export { createProxyRouter } from './routers/proxy-router';
export { createSetupRouter } from './routers/setup-router';
export { createSystemRouter } from './routers/system-router';
export { createTerminalProfileRouter } from './routers/terminal-profile-router';
export { createUserRouter } from './routers/user-router';
export { createVMRouter, createVMProfileRouter, createVMInstallationRouter } from './routers/vm-router';

// Export core services
export { AgentManagementService } from './services/agent/agent-management-service';
export { ChatGPTDesktopAgentManager as ChatGPTDesktopManager } from './services/agent/chatgpt-desktop-agent-manager';
export { ClaudeDesktopAgentManager as ClaudeDesktopManager } from './services/agent/claude-desktop-agent-manager';
export { AutoUpdaterService } from './services/core/auto-updater-service';
export { BrowserService } from './services/core/browser-service';
export { StorageManager } from './services/core/storage-manager';
export { TerminalService } from './services/core/terminal-service';
export { AgentChatService } from './services/legacy/agent-chat-service';
export { ChatService } from './services/legacy/chat-service';
export { ModelManagementService } from './services/legacy/model-management-service';
export { ProxyService } from './services/legacy/proxy-service';
export { BrowserProfileService } from './services/profile/browser-profile-service';
export { TerminalProfileService } from './services/profile/terminal-profile-service';
export { VMService } from './services/vm-service';
export { VMProfileService } from './services/vm-profile-service';
export { ApiKeyService } from './services/auth/api-key-service';
// export { OAuthTokenService } from './services/auth/oauth-token-service'; // DEPRECATED: Replaced by MCP SDK OAuth implementation
export { OAuthCredentialService } from './services/remote/oauth-credential-service';
export { UserToolsService } from './services/tool/user-tools-service';
// RSA services
export {
  RSAKeyManagerService,
  type RSAKeypair,
  type SignatureResult,
  type VerificationResult,
  type SecureStoreResult,
  type LoadPrivateKeyResult
} from './services/remote/rsa-key-manager-service';
export { AgentRemoteStatusService } from './services/agent/agent-remote-status-service';
export { DynamicClientRegistry } from './services/remote/dynamic-client-registry';
export { RemoteAccessService } from './services/remote/remote-access-service';

// Export tools and utilities
export { OAuthManager } from './tools/auth/oauth-manager';
export { ToolRegistry } from './tools/tool-registry';
export { BaseRouter } from './utils/base-router';
export { RouteRegistry } from './utils/route-registry';

// Export middleware
export {
  createAgentSubdomainUrl, createSubdomainResolver, generateSubdomainForAgent, getResolvedAgentId,
  hasVerifiedAgent
} from './middleware/subdomain-resolver';
export { setupCSRFMiddleware, csrfMiddleware } from './middleware/csrf-middleware';

// Export LLM services
export { OllamaInstaller } from './llm/ollama-installer';

// Re-export all types from the shared types package
export * from '@aglit-ai/types';
