/**
 * @aglit-ai/api
 * Core API services and routers for Aglit AI
 */

// Export main routers
export { createAgentRouter } from './routers/agent-router';
export { createChatRouter } from './routers/chat-router';
export { createMCPHttpRouter } from './routers/mcp-http-router';
export { createModelRouter } from './routers/model-router';
export { createProxyRouter } from './routers/proxy-router';
export { createSystemRouter } from './routers/system-router';
export { createUserRouter } from './routers/user-router';
export { createSetupRouter } from './routers/setup-router';
export { createBrowserProfileRouter } from './routers/browser-profile-router';
export { createTerminalProfileRouter } from './routers/terminal-profile-router';
export { createOAuthRouter } from './routers/oauth-router';
export { createGeminiRouter } from './routers/gemini-router';
export { createOAuthServerRouter } from './routers/oauth-server-router';
export { createDomainRouter } from './routers/domain-router';

// Export core services
export { ChatService } from './services/chat-service';
export { MCPService } from './services/mcp-service';
export { OAuthCredentialService } from './services/oauth-credential-service';
export { ProxyService } from './services/proxy-service';
export { StorageManager } from './services/storage-manager';
export { BrowserProfileService } from './services/browser-profile-service';
export { TerminalProfileService } from './services/terminal-profile-service';
export { OAuthProxyService } from './services/oauth-proxy-service';
export { UserAuthService } from './services/user-auth-service';
export { AutoUpdaterService } from './services/auto-updater-service';
export { AgentManagementService } from './services/agent-management-service';
export { ClaudeDesktopManager } from './services/claude-desktop-manager';
export { ChatGPTDesktopManager } from './services/chatgpt-desktop-manager';
export { AgentChatService } from './services/agent-chat-service';
export { ModelManagementService } from './services/model-management-service';
export { UserToolsService } from './services/user-tools-service';
export { DomainVerificationService } from './services/domain-verification-service';
export { CloudflareTunnelService } from './services/cloudflare-tunnel-service';
// RSA services are now exported from the crypto package
// export { RSAKeyManagerService } from '@aglit-ai/crypto';
export { AgentRemoteStatusService } from './services/agent-remote-status-service';
export { RemoteMCPService } from './services/remote-mcp-service';
export { DynamicClientRegistry } from './services/dynamic-client-registry';
export { SubdomainMappingService } from './services/subdomain-mapping-service';
export { TunnelIntegrationService } from './services/tunnel-integration-service';

// Export tools and utilities
export { OAuthManager } from './tools/auth/oauth-manager';
export { ToolRegistry } from './tools/tool-registry';
export { BaseRouter } from './utils/base-router';

// Export middleware
export {
  createSubdomainResolver,
  requireResolvedAgent,
  getResolvedAgentId,
  hasVerifiedAgent,
  generateSubdomainForAgent,
  createAgentSubdomainUrl
} from './middleware/subdomain-resolver';

// Export LLM services
export { OllamaInstaller } from './llm/ollama-installer';

// Re-export all types from the shared types package
export * from '@aglit-ai/types';
