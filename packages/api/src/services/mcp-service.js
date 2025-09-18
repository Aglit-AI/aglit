"use strict";
/**
 * Injectable MCP Router Service
 * Manages MCP server initialization and tool provider registration using dependency injection
 */
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MCPService = void 0;
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const express_1 = require("express");
const tsyringe_1 = require("tsyringe");
const oauth_manager_1 = require("../tools/auth/oauth-manager");
const agent_builder_provider_1 = require("../tools/providers/agent-builder/agent-builder-provider");
const claude_code_tool_1 = require("../tools/providers/anthropic/claude-code-tool");
const browser_provider_1 = require("../tools/providers/browser/browser-provider");
const github_provider_1 = require("../tools/providers/github/github-provider");
const google_auth_1 = require("../tools/providers/google/google-auth");
const google_drive_list_1 = require("../tools/providers/google/google-drive-list");
const google_drive_read_1 = require("../tools/providers/google/google-drive-read");
const google_gmail_list_1 = require("../tools/providers/google/google-gmail-list");
const google_gmail_send_1 = require("../tools/providers/google/google-gmail-send");
const background_monitoring_tools_1 = require("../tools/providers/system/background-monitoring-tools");
const system_tools_3p_1 = require("../tools/providers/system/system-tools-3p");
const terminal_provider_1 = require("../tools/providers/terminal/terminal-provider");
const tool_registry_1 = require("../tools/tool-registry");
const agent_management_service_1 = require("./agent-management-service");
const user_tools_service_1 = require("./user-tools-service");
let MCPService = class MCPService {
    constructor(oauthManager, toolRegistry, agentManagementService, config) {
        this.oauthManager = oauthManager;
        this.toolRegistry = toolRegistry;
        this.agentManagementService = agentManagementService;
        this.config = config;
        this.router = (0, express_1.Router)();
    }
    async initialize() {
        console.log('🔧 Starting MCP router service initialization...');
        // Initialize MCP server
        await this.initializeMCPServer();
        // Register all tool providers
        await this.registerAllProviders();
        // Setup express routes
        this.setupExpressRoutes();
        console.log('✅ MCP router service initialized successfully');
        return {
            router: this.router,
            mcpServer: this.mcpServer,
            oauthManager: this.oauthManager,
            toolRegistry: this.toolRegistry,
            agentManagementService: this.agentManagementService
        };
    }
    async initializeMCPServer() {
        this.mcpServer = new index_js_1.Server({
            name: 'aglit-ai-mcp',
            version: '1.0.0',
            description: 'MCP Server for Aglit AI with Google and Microsoft integrations',
        }, {
            capabilities: {
                tools: {},
                resources: {},
            },
        });
        // Set up MCP request handlers
        this.mcpServer.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => {
            const tools = this.toolRegistry.getAllTools().map(tool => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema || {}
            }));
            return { tools };
        });
        this.mcpServer.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
            const { name, arguments: args } = request.params;
            const result = await this.toolRegistry.executeTool(name, args, 'mcp-user', undefined, undefined, undefined, 'executive-assistant-default');
            return result;
        });
        this.mcpServer.setRequestHandler(types_js_1.ListResourcesRequestSchema, async () => {
            return { resources: [] };
        });
        this.mcpServer.setRequestHandler(types_js_1.ReadResourceRequestSchema, async (request) => {
            throw new Error(`Resource not found: ${request.params.uri}`);
        });
        // Connect via stdio if enabled
        if (this.config.enableStdio !== false) {
            const transport = new stdio_js_1.StdioServerTransport();
            await this.mcpServer.connect(transport);
            console.log('✅ MCP Server connected via stdio');
        }
    }
    async registerAllProviders() {
        try {
            // Register Google OAuth provider if credentials are available
            if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
                const googleAuth = new google_auth_1.GoogleAuthProvider(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8081/auth/google/callback');
                this.oauthManager.registerProvider(googleAuth);
                console.log('Registered OAuth provider: Google');
                // Register individual Google tools with custom execute functions that handle userConnection
                const driveListTool = google_drive_list_1.googleDriveListTool.getToolDefinition();
                driveListTool.execute = async (parameters, context) => {
                    const userId = context?.userId;
                    if (!userId) {
                        throw new Error('User ID is required for tool execution');
                    }
                    const userConnection = this.oauthManager?.getConnection(userId, 'google');
                    return await google_drive_list_1.googleDriveListTool.execute(parameters, userConnection);
                };
                this.toolRegistry.registerTool(driveListTool);
                const driveReadTool = google_drive_read_1.googleDriveReadTool.getToolDefinition();
                driveReadTool.execute = async (parameters, context) => {
                    const userId = context?.userId;
                    if (!userId) {
                        throw new Error('User ID is required for tool execution');
                    }
                    const userConnection = this.oauthManager?.getConnection(userId, 'google');
                    return await google_drive_read_1.googleDriveReadTool.execute(parameters, userConnection);
                };
                this.toolRegistry.registerTool(driveReadTool);
                const gmailList = google_gmail_list_1.gmailListTool.getToolDefinition();
                gmailList.execute = async (parameters, context) => {
                    const userId = context?.userId;
                    if (!userId) {
                        throw new Error('User ID is required for tool execution');
                    }
                    const userConnection = this.oauthManager?.getConnection(userId, 'google');
                    return await google_gmail_list_1.gmailListTool.execute(parameters, userConnection);
                };
                this.toolRegistry.registerTool(gmailList);
                const gmailSend = google_gmail_send_1.gmailSendTool.getToolDefinition();
                gmailSend.execute = async (parameters, context) => {
                    const userId = context?.userId;
                    if (!userId) {
                        throw new Error('User ID is required for tool execution');
                    }
                    const userConnection = this.oauthManager?.getConnection(userId, 'google');
                    return await google_gmail_send_1.gmailSendTool.execute(parameters, userConnection);
                };
                this.toolRegistry.registerTool(gmailSend);
                console.log('✅ Google OAuth provider initialized');
            }
            else {
                console.log('⚠️ Google OAuth credentials not found, skipping Google providers');
            }
            // Register Browser provider first (needed for system tools cleanup)
            const browserProvider = tsyringe_1.container.resolve(browser_provider_1.BrowserProvider);
            await this.toolRegistry.registerProvider(browserProvider);
            console.log('✅ Browser provider registered');
            // Register System tools provider (with browser provider for cleanup)
            const systemToolsProvider = new system_tools_3p_1.SystemToolsProvider3P(this.agentManagementService, this.toolRegistry, browserProvider);
            await this.toolRegistry.registerProvider(systemToolsProvider);
            console.log('✅ System tools provider registered');
            // Register Agent Builder tools provider
            const userToolsService = tsyringe_1.container.resolve(user_tools_service_1.UserToolsService);
            const agentBuilderProvider = new agent_builder_provider_1.AgentBuilderProvider(this.toolRegistry, this.agentManagementService, userToolsService);
            await this.toolRegistry.registerProvider(agentBuilderProvider);
            console.log('✅ Agent Builder tools provider registered with custom tool storage');
            // Browser provider already registered above
            // Register Background Monitoring provider (for universal tool monitoring)
            const backgroundMonitoringProvider = new background_monitoring_tools_1.BackgroundMonitoringProvider(this.agentManagementService.getBackgroundManager());
            await this.toolRegistry.registerProvider(backgroundMonitoringProvider);
            console.log('✅ Background monitoring tools provider registered');
            // Register Anthropic Claude Code tools provider (uses DI)
            const claudeCodeToolProvider = tsyringe_1.container.resolve(claude_code_tool_1.ClaudeCodeToolProvider);
            await this.toolRegistry.registerProvider(claudeCodeToolProvider);
            console.log('✅ Anthropic Claude Code tools provider registered');
            // Register Terminal tools provider
            const terminalProvider = tsyringe_1.container.resolve(terminal_provider_1.TerminalProvider);
            await this.toolRegistry.registerProvider(terminalProvider);
            console.log('✅ Terminal tools provider registered');
            // Register GitHub tools provider (with media upload support)
            const githubProvider = tsyringe_1.container.resolve(github_provider_1.GitHubProvider);
            await this.toolRegistry.registerProvider(githubProvider);
            console.log('✅ GitHub tools provider registered');
            console.log(`🔧 Final providers map size: ${this.toolRegistry.getProviders().length}`);
        }
        catch (error) {
            console.error('❌ Error registering providers:', error);
            throw error;
        }
    }
    setupExpressRoutes() {
        // Health check endpoint
        this.router.get('/health', (req, res) => {
            res.json({
                status: 'healthy',
                timestamp: new Date().toISOString(),
                service: 'mcp-router-service'
            });
        });
        // MCP tools endpoint
        this.router.get('/tools', async (req, res) => {
            try {
                const allTools = this.toolRegistry.getAllTools();
                // Get agent ID from request (set by middleware)
                const agentId = req.agentId || 'executive-assistant-default';
                console.log('🔍 [MCP-SERVICE] Tools request for agent:', agentId);
                console.log('🔍 [MCP-SERVICE] Request object agentId:', req.agentId);
                console.log('🔍 [MCP-SERVICE] Request params:', req.params);
                console.log('🔍 [MCP-SERVICE] Request url:', req.url);
                // Get agent configuration to filter tools
                const agent = await this.agentManagementService.getAgent(agentId);
                if (!agent) {
                    return res.status(404).json({ error: `Agent ${agentId} not found` });
                }
                console.log(`🔍 [MCP-SERVICE Debug] Agent ${agentId} has toolIds:`, agent.toolIds.slice(0, 3));
                console.log(`🔍 [MCP-SERVICE Debug] First 3 registry tools:`, allTools.slice(0, 3).map(t => ({ id: t.id, name: t.name })));
                // Filter tools based on agent configuration
                const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id));
                console.log(`🔍 [MCP-SERVICE Debug] Filtered to ${agentTools.length} tools from ${allTools.length} total`);
                const tools = agentTools.map(tool => ({
                    name: tool.id, // Use tool.id as name for MCP protocol compatibility
                    description: tool.description,
                    category: tool.category,
                    inputSchema: tool.inputSchema
                }));
                res.json({ tools, total: tools.length });
            }
            catch (error) {
                console.error('Error getting tools:', error);
                res.status(500).json({ error: 'Failed to get tools' });
            }
        });
        // MCP tool execution endpoint
        this.router.post('/tools/:toolName/execute', async (req, res) => {
            try {
                const { toolName } = req.params;
                const { arguments: args = {}, userId = 'mcp-user' } = req.body;
                const result = await this.toolRegistry.executeTool(toolName, args, userId, undefined, undefined, undefined, 'executive-assistant-default');
                res.json(result);
            }
            catch (error) {
                console.error(`Error executing tool ${req.params.toolName}:`, error);
                res.status(500).json({ error: 'Tool execution failed' });
            }
        });
    }
    // Getter methods for compatibility with existing code
    getRouter() {
        return this.router;
    }
    getMCPServer() {
        return this.mcpServer;
    }
    getOAuthManager() {
        return this.oauthManager;
    }
    getToolRegistry() {
        return this.toolRegistry;
    }
    getAgentManagementService() {
        return this.agentManagementService;
    }
    async stopMCPServer() {
        if (this.mcpServer) {
            try {
                // Close the MCP server connection
                await this.mcpServer.close?.();
                console.log('✅ MCP Server stopped successfully');
            }
            catch (error) {
                console.error('❌ Error stopping MCP Server:', error);
            }
        }
    }
};
exports.MCPService = MCPService;
exports.MCPService = MCPService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('OAuthManager')),
    __param(1, (0, tsyringe_1.inject)('ToolRegistry')),
    __param(2, (0, tsyringe_1.inject)('AgentManagementService')),
    __param(3, (0, tsyringe_1.inject)('MCPServiceConfig')),
    __metadata("design:paramtypes", [oauth_manager_1.OAuthManager,
        tool_registry_1.ToolRegistry,
        agent_management_service_1.AgentManagementService, Object])
], MCPService);
