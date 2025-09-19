/**
 * @aglit-ai/api
 * Core API services and routers for Aglit AI
 */

// Export main routers
export { createAgentRouter } from './routers/agent-router';
export { createBrowserProfileRouter } from './routers/browser-profile-router';
export { createChatRouter } from './routers/chat-router';
export { createDomainRouter } from './routers/domain-router';
export { createGeminiRouter } from './routers/gemini-router';
export { createMCPHttpRouter } from './routers/mcp-http-router';
export { createModelRouter } from './routers/model-router';
export { createOAuthRouter } from './routers/oauth-router';
export { createOAuthServerRouter } from './routers/oauth-server-router';
export { createProxyRouter } from './routers/proxy-router';
export { createSetupRouter } from './routers/setup-router';
export { createSystemRouter } from './routers/system-router';
export { createTerminalProfileRouter } from './routers/terminal-profile-router';
export { createUserRouter } from './routers/user-router';

// Export core services
export { AgentChatService } from './services/agent-chat-service';
export { AgentManagementService } from './services/agent-management-service';
export { AutoUpdaterService } from './services/auto-updater-service';
export { BrowserProfileService } from './services/browser-profile-service';
export { ChatService } from './services/chat-service';
export { ChatGPTDesktopManager } from './services/chatgpt-desktop-manager';
export { ClaudeDesktopManager } from './services/claude-desktop-manager';
export { MCPService } from './services/mcp-service';
export { ModelManagementService } from './services/model-management-service';
export { OAuthCredentialService } from './services/oauth-credential-service';
export { OAuthProxyService } from './services/oauth-proxy-service';
export { ProxyService } from './services/proxy-service';
export { StorageManager } from './services/storage-manager';
export { TerminalProfileService } from './services/terminal-profile-service';
export { UserAuthService } from './services/user-auth-service';
export { UserToolsService } from './services/user-tools-service';
// RSA services are now exported from the crypto package
// export { RSAKeyManagerService } from '@aglit-ai/crypto';
export { AgentRemoteStatusService } from './services/agent-remote-status-service';
export { DynamicClientRegistry } from './services/dynamic-client-registry';
export { RemoteAccessService } from './services/remote-access-service';
export { RemoteMCPService } from './services/remote-mcp-service';

// Export tools and utilities
export { OAuthManager } from './tools/auth/oauth-manager';
export { ToolRegistry } from './tools/tool-registry';
export { BaseRouter } from './utils/base-router';

// Export middleware
export {
  createAgentSubdomainUrl, createSubdomainResolver, generateSubdomainForAgent, getResolvedAgentId,
  hasVerifiedAgent
} from './middleware/subdomain-resolver';

// Export LLM services
export { OllamaInstaller } from './llm/ollama-installer';

// Re-export all types from the shared types package
export * from '@aglit-ai/types';
