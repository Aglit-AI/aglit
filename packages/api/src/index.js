"use strict";
/**
 * @aglit-ai/api
 * Core API services and routers for Aglit AI
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OllamaInstaller = exports.BaseRouter = exports.ToolRegistry = exports.OAuthManager = exports.AgentRemoteStatusService = exports.RSAKeyManager = exports.CloudflareTunnelService = exports.DomainVerificationService = exports.UserToolsService = exports.ModelManagementService = exports.AgentChatService = exports.ChatGPTDesktopManager = exports.ClaudeDesktopManager = exports.AgentManagementService = exports.AutoUpdaterService = exports.UserAuthService = exports.OAuthProxyService = exports.TerminalProfileService = exports.BrowserProfileService = exports.StorageManager = exports.ProxyService = exports.OAuthCredentialService = exports.MCPService = exports.ChatService = exports.createTunnelRouter = exports.createDomainRouter = exports.createOAuthServerRouter = exports.createSecureExternalMCPRouter = exports.createGeminiRouter = exports.createRemoteMCPRouter = exports.createOAuthRouter = exports.createTerminalProfileRouter = exports.createBrowserProfileRouter = exports.createSetupRouter = exports.createUserRouter = exports.createSystemRouter = exports.createProxyRouter = exports.createModelRouter = exports.createMCPRouter = exports.createChatRouter = exports.createAgentRouter = void 0;
// Export main routers
var agent_router_1 = require("./routers/agent-router");
Object.defineProperty(exports, "createAgentRouter", { enumerable: true, get: function () { return agent_router_1.createAgentRouter; } });
var chat_router_1 = require("./routers/chat-router");
Object.defineProperty(exports, "createChatRouter", { enumerable: true, get: function () { return chat_router_1.createChatRouter; } });
var mcp_router_1 = require("./routers/mcp-router");
Object.defineProperty(exports, "createMCPRouter", { enumerable: true, get: function () { return mcp_router_1.createMCPRouter; } });
var model_router_1 = require("./routers/model-router");
Object.defineProperty(exports, "createModelRouter", { enumerable: true, get: function () { return model_router_1.createModelRouter; } });
var proxy_router_1 = require("./routers/proxy-router");
Object.defineProperty(exports, "createProxyRouter", { enumerable: true, get: function () { return proxy_router_1.createProxyRouter; } });
var system_router_1 = require("./routers/system-router");
Object.defineProperty(exports, "createSystemRouter", { enumerable: true, get: function () { return system_router_1.createSystemRouter; } });
var user_router_1 = require("./routers/user-router");
Object.defineProperty(exports, "createUserRouter", { enumerable: true, get: function () { return user_router_1.createUserRouter; } });
var setup_router_1 = require("./routers/setup-router");
Object.defineProperty(exports, "createSetupRouter", { enumerable: true, get: function () { return setup_router_1.createSetupRouter; } });
var browser_profile_router_1 = require("./routers/browser-profile-router");
Object.defineProperty(exports, "createBrowserProfileRouter", { enumerable: true, get: function () { return browser_profile_router_1.createBrowserProfileRouter; } });
var terminal_profile_router_1 = require("./routers/terminal-profile-router");
Object.defineProperty(exports, "createTerminalProfileRouter", { enumerable: true, get: function () { return terminal_profile_router_1.createTerminalProfileRouter; } });
var oauth_router_1 = require("./routers/oauth-router");
Object.defineProperty(exports, "createOAuthRouter", { enumerable: true, get: function () { return oauth_router_1.createOAuthRouter; } });
var remote_mcp_router_1 = require("./routers/remote-mcp-router");
Object.defineProperty(exports, "createRemoteMCPRouter", { enumerable: true, get: function () { return remote_mcp_router_1.createRemoteMCPRouter; } });
var gemini_router_1 = require("./routers/gemini-router");
Object.defineProperty(exports, "createGeminiRouter", { enumerable: true, get: function () { return gemini_router_1.createGeminiRouter; } });
var external_mcp_router_1 = require("./routers/external-mcp-router");
Object.defineProperty(exports, "createSecureExternalMCPRouter", { enumerable: true, get: function () { return external_mcp_router_1.createSecureExternalMCPRouter; } });
var oauth_server_router_1 = require("./routers/oauth-server-router");
Object.defineProperty(exports, "createOAuthServerRouter", { enumerable: true, get: function () { return oauth_server_router_1.createOAuthServerRouter; } });
var domain_router_1 = require("./routers/domain-router");
Object.defineProperty(exports, "createDomainRouter", { enumerable: true, get: function () { return domain_router_1.createDomainRouter; } });
var tunnel_router_1 = require("./routers/tunnel-router");
Object.defineProperty(exports, "createTunnelRouter", { enumerable: true, get: function () { return tunnel_router_1.createTunnelRouter; } });
// Export core services
var chat_service_1 = require("./services/chat-service");
Object.defineProperty(exports, "ChatService", { enumerable: true, get: function () { return chat_service_1.ChatService; } });
var mcp_service_1 = require("./services/mcp-service");
Object.defineProperty(exports, "MCPService", { enumerable: true, get: function () { return mcp_service_1.MCPService; } });
var oauth_credential_service_1 = require("./services/oauth-credential-service");
Object.defineProperty(exports, "OAuthCredentialService", { enumerable: true, get: function () { return oauth_credential_service_1.OAuthCredentialService; } });
var proxy_service_1 = require("./services/proxy-service");
Object.defineProperty(exports, "ProxyService", { enumerable: true, get: function () { return proxy_service_1.ProxyService; } });
var storage_manager_1 = require("./services/storage-manager");
Object.defineProperty(exports, "StorageManager", { enumerable: true, get: function () { return storage_manager_1.StorageManager; } });
var browser_profile_service_1 = require("./services/browser-profile-service");
Object.defineProperty(exports, "BrowserProfileService", { enumerable: true, get: function () { return browser_profile_service_1.BrowserProfileService; } });
var terminal_profile_service_1 = require("./services/terminal-profile-service");
Object.defineProperty(exports, "TerminalProfileService", { enumerable: true, get: function () { return terminal_profile_service_1.TerminalProfileService; } });
var oauth_proxy_service_1 = require("./services/oauth-proxy-service");
Object.defineProperty(exports, "OAuthProxyService", { enumerable: true, get: function () { return oauth_proxy_service_1.OAuthProxyService; } });
var user_auth_service_1 = require("./services/user-auth-service");
Object.defineProperty(exports, "UserAuthService", { enumerable: true, get: function () { return user_auth_service_1.UserAuthService; } });
var auto_updater_service_1 = require("./services/auto-updater-service");
Object.defineProperty(exports, "AutoUpdaterService", { enumerable: true, get: function () { return auto_updater_service_1.AutoUpdaterService; } });
var agent_management_service_1 = require("./services/agent-management-service");
Object.defineProperty(exports, "AgentManagementService", { enumerable: true, get: function () { return agent_management_service_1.AgentManagementService; } });
var claude_desktop_manager_1 = require("./services/claude-desktop-manager");
Object.defineProperty(exports, "ClaudeDesktopManager", { enumerable: true, get: function () { return claude_desktop_manager_1.ClaudeDesktopManager; } });
var chatgpt_desktop_manager_1 = require("./services/chatgpt-desktop-manager");
Object.defineProperty(exports, "ChatGPTDesktopManager", { enumerable: true, get: function () { return chatgpt_desktop_manager_1.ChatGPTDesktopManager; } });
var agent_chat_service_1 = require("./services/agent-chat-service");
Object.defineProperty(exports, "AgentChatService", { enumerable: true, get: function () { return agent_chat_service_1.AgentChatService; } });
var model_management_service_1 = require("./services/model-management-service");
Object.defineProperty(exports, "ModelManagementService", { enumerable: true, get: function () { return model_management_service_1.ModelManagementService; } });
var user_tools_service_1 = require("./services/user-tools-service");
Object.defineProperty(exports, "UserToolsService", { enumerable: true, get: function () { return user_tools_service_1.UserToolsService; } });
var domain_verification_service_1 = require("./services/domain-verification-service");
Object.defineProperty(exports, "DomainVerificationService", { enumerable: true, get: function () { return domain_verification_service_1.DomainVerificationService; } });
var cloudflare_tunnel_service_1 = require("./services/cloudflare-tunnel-service");
Object.defineProperty(exports, "CloudflareTunnelService", { enumerable: true, get: function () { return cloudflare_tunnel_service_1.CloudflareTunnelService; } });
var rsa_key_manager_service_1 = require("./services/rsa-key-manager-service");
Object.defineProperty(exports, "RSAKeyManager", { enumerable: true, get: function () { return rsa_key_manager_service_1.RSAKeyManager; } });
var agent_remote_status_service_1 = require("./services/agent-remote-status-service");
Object.defineProperty(exports, "AgentRemoteStatusService", { enumerable: true, get: function () { return agent_remote_status_service_1.AgentRemoteStatusService; } });
// Export tools and utilities
var oauth_manager_1 = require("./tools/auth/oauth-manager");
Object.defineProperty(exports, "OAuthManager", { enumerable: true, get: function () { return oauth_manager_1.OAuthManager; } });
var tool_registry_1 = require("./tools/tool-registry");
Object.defineProperty(exports, "ToolRegistry", { enumerable: true, get: function () { return tool_registry_1.ToolRegistry; } });
var base_router_1 = require("./utils/base-router");
Object.defineProperty(exports, "BaseRouter", { enumerable: true, get: function () { return base_router_1.BaseRouter; } });
// Export LLM services
var ollama_installer_1 = require("./llm/ollama-installer");
Object.defineProperty(exports, "OllamaInstaller", { enumerable: true, get: function () { return ollama_installer_1.OllamaInstaller; } });
// Re-export all types from the shared types package
__exportStar(require("@aglit-ai/types"), exports);
