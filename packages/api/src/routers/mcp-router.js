"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createMCPRouter = createMCPRouter;
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const express_1 = require("express");
const tsyringe_1 = require("tsyringe");
const storage_manager_1 = require("../services/storage-manager");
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
const system_tools_3p_1 = require("../tools/providers/system/system-tools-3p");
const terminal_provider_1 = require("../tools/providers/terminal/terminal-provider");
const tool_registry_1 = require("../tools/tool-registry");
const agent_management_service_1 = require("../services/agent-management-service");
const user_tools_service_1 = require("../services/user-tools-service");
// Generate OAuth completion page with app-consistent styling
function generateOAuthCompletePage(provider, success, error) {
    const providerName = provider.charAt(0).toUpperCase() + provider.slice(1);
    const title = success ? 'Authentication Successful' : 'Authentication Failed';
    const statusIcon = success
        ? '<svg class="w-16 h-16 text-green-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>'
        : '<svg class="w-16 h-16 text-red-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>';
    const message = success
        ? `You have successfully connected your ${providerName} account. You can now close this window and return to the application.`
        : `Failed to connect your ${providerName} account. ${error || 'Please try again.'}`;
    const bgColor = success ? 'bg-green-50' : 'bg-red-50';
    const borderColor = success ? 'border-green-200' : 'border-red-200';
    const textColor = success ? 'text-green-800' : 'text-red-800';
    const buttonColor = success ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700';
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title} - Aglit AI</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script>
        tailwind.config = {
            theme: {
                extend: {
                    colors: {
                        'warm': {
                            25: '#fefdfb',
                            50: '#fdf7f0',
                            100: '#faeee1',
                            200: '#f4dac3',
                            300: '#ebc094',
                            400: '#dfa071',
                            500: '#d08854',
                            600: '#c27948',
                            700: '#a1603e',
                            800: '#825038',
                            900: '#6b4330'
                        }
                    }
                }
            }
        }
    </script>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
        body { font-family: 'Inter', sans-serif; }

        .fade-in {
            animation: fadeIn 0.5s ease-in;
        }

        @keyframes fadeIn {
            from '{ opacity: 0'; transform: translateY(20px)'; }
            to { opacity: 1; transform: translateY(0); }
        }

        .pulse-once {
            animation: pulseOnce 0.6s ease-in-out;
        }

        @keyframes pulseOnce {
            0%, 100% { transform: scale(1); }
            50% { transform: scale(1.05); }
        }
    </style>
</head>
<body class="min-h-screen bg-warm-25 flex items-center justify-center p-4">
    <div class="max-w-md w-full">
        <div class="bg-white rounded-xl shadow-lg border border-warm-200 overflow-hidden fade-in">
            <!-- Header -->
            <div class="bg-warm-50 px-6 py-4 border-b border-warm-200">
                <div class="flex items-center space-x-3">
                    <div class="w-8 h-8 bg-warm-600 rounded-lg flex items-center justify-center">
                        <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-4m-5 0H3m2 0h-2m8-14v12"></path>
                        </svg>
                    </div>
                    <div>
                        <h1 class="text-lg font-semibold text-warm-900">Aglit AI</h1>
                        <p class="text-sm text-warm-600">${providerName} Authentication</p>
                    </div>
                </div>
            </div>

            <!-- Content -->
            <div class="p-6 text-center">
                <div class="pulse-once">
                    ${statusIcon}
                </div>

                <h2 class="text-xl font-semibold ${textColor} mb-3">${title}</h2>
                <p class="text-warm-700 mb-6 leading-relaxed">${message}</p>

                <div class="space-y-3">
                    <button onclick="window.close()" class="w-full ${buttonColor} text-white px-4 py-3 rounded-lg font-medium transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-opacity-50">
                        Close Window
                    </button>
                    ${!success
        ? `
                    <button onclick="window.history.back()" class="w-full bg-warm-100 hover:bg-warm-200 text-warm-800 px-4 py-3 rounded-lg font-medium transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-warm-500 focus:ring-offset-2 focus:ring-opacity-50">
                        Try Again
                    </button>
                    `
        : ''}
                </div>
            </div>

            <!-- Footer -->
            <div class="bg-warm-50 px-6 py-3 border-t border-warm-200">
                <p class="text-xs text-warm-500 text-center">
                    ${success ? 'Return to Aglit AI to continue.' : 'If you continue to have issues, please contact support.'}
                </p>
            </div>
        </div>
    </div>

    <script>
        // Auto-close after 5 seconds on success
        ${success
        ? `
        let countdown = 5;
        const button = document.querySelector('button');
        const originalText = button.textContent;

        function updateCountdown() {
            button.textContent = \`Close Window (\${countdown}s)\`;
            countdown--;

            if (countdown < 0) {
                window.close();
            } else {
                setTimeout(updateCountdown, 1000);
            }
        }

        setTimeout(() => {
            updateCountdown();
        }, 2000);
        `
        : ''}

        // Handle keyboard shortcuts
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape' || e.key === 'Enter') {
                window.close();
            }
        });
    </script>
</body>
</html>`;
}
function createMCPRouter(config) {
    const router = (0, express_1.Router)({ mergeParams: true });
    // Router-level middleware to capture agentId and version from parent route
    router.use((req, res, next) => {
        // The agentId should be available in the original URL
        const urlPath = req.originalUrl || req.url;
        // Check for versioned URL pattern: /agent-id/versions/version-id/mcp
        const versionedMatches = urlPath.match(/\/([^\/]+)\/versions\/([^\/]+)\/mcp/);
        if (versionedMatches) {
            req.agentId = versionedMatches[1];
            req.agentVersion = versionedMatches[2];
            console.log(`🔍 [MCP Middleware] Captured versioned route - Agent: ${req.agentId}, Version: ${req.agentVersion}`);
        }
        else {
            // Legacy URL pattern: /agent-id/mcp
            const legacyMatches = urlPath.match(/\/([^\/]+)\/mcp/);
            if (legacyMatches) {
                req.agentId = legacyMatches[1];
                req.agentVersion = req.agentVersion || 'latest'; // Use version from main middleware or default to latest
                console.log(`🔍 [MCP Middleware] Captured legacy route - Agent: ${req.agentId}, Version: ${req.agentVersion}`);
            }
        }
        next();
    });
    // Create and register StorageManager first (required by all other services)
    const storageManager = new storage_manager_1.StorageManager();
    tsyringe_1.container.registerInstance('StorageManager', storageManager);
    // Initialize OAuth manager and register in container
    const oauthManager = tsyringe_1.container.resolve(oauth_manager_1.OAuthManager);
    tsyringe_1.container.registerInstance('OAuthManager', oauthManager);
    // Initialize ToolRegistry with dependencies (not injectable due to Object param)
    const toolRegistry = new tool_registry_1.ToolRegistry({ oauthManager, chatService: config.chatService });
    tsyringe_1.container.registerInstance('ToolRegistry', toolRegistry);
    // Initialize AgentManagementService manually (needs ToolRegistry and StorageManager)
    const agentManagementService = new agent_management_service_1.AgentManagementService(toolRegistry, storageManager);
    tsyringe_1.container.registerInstance('AgentManagementService', agentManagementService);
    // Initialize MCP server
    const mcpServer = new index_js_1.Server({
        name: 'aglit-ai-mcp',
        version: '1.0.0',
        description: 'MCP Server for Aglit AI with Google and Microsoft integrations',
    }, {
        capabilities: {
            tools: {},
            resources: {},
        },
    });
    // Setup MCP handlers
    const setupMCPHandlers = () => {
        // MCP tool listing
        mcpServer.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => {
            const tools = toolRegistry.getAllTools();
            return {
                tools: tools.map(tool => ({
                    name: tool.id,
                    description: tool.description,
                    inputSchema: tool.inputSchema,
                })),
            };
        });
        // MCP tool execution - conditional based on mode
        mcpServer.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
            if (!config.enableToolExecution) {
                // HTTP mode: require manual approval
                throw new Error(`Tool execution blocked: ${request.params.name} requires manual approval`);
            }
            // MCP mode: execute tools directly
            try {
                const toolName = request.params.name;
                const args = request.params.arguments || {};
                // Find the tool in our registry
                const tool = toolRegistry.getTool(toolName);
                if (!tool || !tool.execute) {
                    throw new Error(`Tool not found or not executable: ${toolName}`);
                }
                // Execute the tool with default user context
                const context = { userId: 'default-user' };
                const result = await tool.execute(args, context);
                return result;
            }
            catch (error) {
                const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                throw new Error(`Tool execution failed: ${errorMessage}`);
            }
        });
        // MCP resource listing
        mcpServer.setRequestHandler(types_js_1.ListResourcesRequestSchema, async () => {
            return { resources: [] };
        });
        // MCP resource reading
        mcpServer.setRequestHandler(types_js_1.ReadResourceRequestSchema, async () => {
            throw new Error('Resource reading not implemented');
        });
    };
    // Initialize the router
    const initialize = async () => {
        try {
            console.log('🔧 Starting MCP router initialization...');
            // Initialize OAuth providers
            if (config.google?.clientId && config.google?.clientSecret) {
                const googleAuth = new google_auth_1.GoogleAuthProvider(config.google.clientId, config.google.clientSecret, config.google.redirectUri);
                oauthManager.registerProvider(googleAuth);
                console.log('✅ Google OAuth provider initialized');
            }
            // Register individual Google tools with custom execute functions that handle userConnection
            const driveListTool = google_drive_list_1.googleDriveListTool.getToolDefinition();
            driveListTool.execute = async (parameters, context) => {
                const userId = context?.userId;
                if (!userId) {
                    throw new Error('User ID is required for tool execution');
                }
                const userConnection = oauthManager?.getConnection(userId, 'google');
                return await google_drive_list_1.googleDriveListTool.execute(parameters, userConnection);
            };
            toolRegistry.registerTool(driveListTool);
            const driveReadTool = google_drive_read_1.googleDriveReadTool.getToolDefinition();
            driveReadTool.execute = async (parameters, context) => {
                const userId = context?.userId;
                if (!userId) {
                    throw new Error('User ID is required for tool execution');
                }
                const userConnection = oauthManager?.getConnection(userId, 'google');
                return await google_drive_read_1.googleDriveReadTool.execute(parameters, userConnection);
            };
            toolRegistry.registerTool(driveReadTool);
            const gmailListToolDefinition = google_gmail_list_1.gmailListTool.getToolDefinition();
            gmailListToolDefinition.execute = async (parameters, context) => {
                const userId = context?.userId;
                if (!userId) {
                    throw new Error('User ID is required for tool execution');
                }
                const userConnection = oauthManager?.getConnection(userId, 'google');
                return await google_gmail_list_1.gmailListTool.execute(parameters, userConnection);
            };
            toolRegistry.registerTool(gmailListToolDefinition);
            const gmailSendToolDefinition = google_gmail_send_1.gmailSendTool.getToolDefinition();
            gmailSendToolDefinition.execute = async (parameters, context) => {
                const userId = context?.userId;
                if (!userId) {
                    throw new Error('User ID is required for tool execution');
                }
                const userConnection = oauthManager?.getConnection(userId, 'google');
                return await google_gmail_send_1.gmailSendTool.execute(parameters, userConnection);
            };
            toolRegistry.registerTool(gmailSendToolDefinition);
            // Register System tools provider
            try {
                const systemToolsProvider = new system_tools_3p_1.SystemToolsProvider3P(agentManagementService, toolRegistry);
                await toolRegistry.registerProvider(systemToolsProvider);
                console.log('✅ System tools provider registered');
            }
            catch (error) {
                console.warn('⚠️ Failed to register System tools provider:', error);
                // Continue without system tools if initialization fails
            }
            // Register Agent Builder tools provider
            try {
                // Create UserToolsService for custom tool storage
                const userToolsService = tsyringe_1.container.resolve(user_tools_service_1.UserToolsService);
                const agentBuilderProvider = new agent_builder_provider_1.AgentBuilderProvider(toolRegistry, agentManagementService, userToolsService);
                await toolRegistry.registerProvider(agentBuilderProvider);
                console.log('✅ Agent Builder tools provider registered with custom tool storage');
            }
            catch (error) {
                console.warn('⚠️ Failed to register Agent Builder tools provider:', error);
                // Continue without agent builder tools if initialization fails
            }
            // Register Browser provider (modular architecture with enhanced network logging)
            try {
                const browserProvider = tsyringe_1.container.resolve(browser_provider_1.BrowserProvider);
                await toolRegistry.registerProvider(browserProvider);
                console.log('✅ Browser provider registered');
            }
            catch (error) {
                console.warn('⚠️ Failed to register Browser provider:', error);
                // Continue without browser tools if initialization fails
            }
            // Register Anthropic Claude Code tools provider
            try {
                const claudeCodeToolProvider = tsyringe_1.container.resolve(claude_code_tool_1.ClaudeCodeToolProvider);
                await toolRegistry.registerProvider(claudeCodeToolProvider);
                console.log('✅ Anthropic Claude Code tools provider registered');
            }
            catch (error) {
                console.warn('⚠️ Failed to register Anthropic Claude Code tools provider:', error);
                // Continue without Claude Code tools if initialization fails
            }
            // Register Terminal tools provider
            try {
                const terminalProvider = new terminal_provider_1.TerminalProvider();
                await toolRegistry.registerProvider(terminalProvider);
                console.log('✅ Terminal tools provider registered');
            }
            catch (error) {
                console.warn('⚠️ Failed to register Terminal tools provider:', error);
                // Continue without Terminal tools if initialization fails
            }
            // Register GitHub tools provider (with media upload support)
            try {
                const githubProvider = new github_provider_1.GitHubProvider();
                await toolRegistry.registerProvider(githubProvider);
                console.log('✅ GitHub tools provider registered');
            }
            catch (error) {
                console.warn('⚠️ Failed to register GitHub tools provider:', error);
                // Continue without GitHub tools if initialization fails
            }
            console.log('🔧 Final providers map size:', toolRegistry.getProviders().length);
            // Setup MCP handlers
            setupMCPHandlers();
            console.log('✅ MCP router initialized successfully');
        }
        catch (error) {
            console.error('Failed to initialize MCP router:', error);
            throw error;
        }
    };
    // Start MCP server
    const startMCPServer = async () => {
        try {
            const transport = new stdio_js_1.StdioServerTransport();
            await mcpServer.connect(transport);
            console.log('✅ MCP Server connected via stdio');
        }
        catch (error) {
            console.error('Failed to start MCP server:', error);
            throw error;
        }
    };
    // Stop MCP server
    const stopMCPServer = async () => {
        try {
            console.log('🛑 MCP server stopping');
        }
        catch (error) {
            console.error('Error stopping MCP server:', error);
        }
    };
    // Initialize the router immediately
    initialize().catch(console.error);
    // OAuth routes (following MCP specifications)
    router.get('/auth/:provider', async (req, res) => {
        try {
            const { provider } = req.params;
            const { userId } = req.query;
            if (!userId) {
                res.status(400).json({ error: 'userId is required' });
                return;
            }
            const authUrl = await oauthManager.getAuthUrl(provider, userId);
            res.redirect(authUrl);
        }
        catch (error) {
            console.error('Auth start error:', error);
            res.status(500).json({ error: 'Failed to start authentication' });
        }
    });
    router.get('/auth/:provider/callback', async (req, res) => {
        const { provider } = req.params;
        try {
            const { code, state } = req.query;
            if (!code || !state) {
                const errorPage = generateOAuthCompletePage(provider, false, 'Missing authentication code or state parameter');
                res.status(400).send(errorPage);
                return;
            }
            const connection = await oauthManager.handleCallbackForProvider(provider, code, state);
            const successPage = generateOAuthCompletePage(provider, true);
            res.send(successPage);
        }
        catch (error) {
            console.error('Auth callback error:', error);
            const errorPage = generateOAuthCompletePage(provider, false, error instanceof Error ? error.message : 'Authentication failed');
            res.status(500).send(errorPage);
        }
    });
    router.get('/auth/connections/:userId', async (req, res) => {
        try {
            const { userId } = req.params;
            const connections = oauthManager.getConnections(userId);
            res.json({ connections });
        }
        catch (error) {
            console.error('Get connections error:', error);
            res.status(500).json({ error: 'Failed to get connections' });
        }
    });
    router.delete('/auth/connections/:userId/:provider', async (req, res) => {
        try {
            const { userId, provider } = req.params;
            const success = await oauthManager.revokeConnection(userId, provider);
            res.json({ success });
        }
        catch (error) {
            console.error('Revoke connection error:', error);
            res.status(500).json({ error: 'Failed to revoke connection' });
        }
    });
    // MCP specification routes
    router.get('/tools/:agentId', async (req, res) => {
        try {
            console.log('🎯 [MCP Debug] PARAM /tools/:agentId route hit - URL:', req.url, 'originalUrl:', req.originalUrl);
            const { agentId } = req.params;
            const allTools = toolRegistry.getAllTools();
            // Get agent configuration to filter tools
            const agent = await agentManagementService.getAgent(agentId);
            if (!agent) {
                return res.status(404).json({ error: 'Agent not found' });
            }
            // Filter tools based on agent configuration
            const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id));
            // System tools have been moved to frontend - no backend tools to exclude
            const systemTools = [];
            // Filter out system tools from MCP exposure (keep them internal only)
            const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));
            // Convert to MCP format
            const mcpTools = externalTools.map(tool => ({
                name: tool.id,
                description: tool.description,
                inputSchema: tool.inputSchema,
            }));
            res.json({ tools: mcpTools });
        }
        catch (error) {
            console.error('List tools error:', error);
            res.status(500).json({ error: 'Failed to list tools' });
        }
    });
    // Main tools endpoint with version support: /agent-id/mcp/tools or /agent-id/versions/version/mcp/tools
    router.get('/tools', async (req, res) => {
        try {
            console.log('🎯 [MCP Debug] MAIN /tools route hit - URL:', req.url, 'originalUrl:', req.originalUrl);
            // AgentId and version come from router middleware that parses the URL
            const agentId = req.agentId || req.params.agentId || 'executive-assistant-default';
            const version = req.agentVersion;
            console.log('🔍 [MCP] Tools for agent:', agentId, 'version:', version || 'latest');
            const allTools = toolRegistry.getAllTools();
            // Get agent configuration (versioned or current)
            const agent = version && version !== 'latest' && version !== 'current'
                ? await agentManagementService.getAgentByVersion(agentId, version)
                : await agentManagementService.getAgent(agentId);
            if (!agent) {
                const versionInfo = version ? ` version ${version}` : '';
                return res.status(404).json({ error: `Agent ${agentId}${versionInfo} not found` });
            }
            // Filter tools based on agent configuration
            console.log(`🔍 [MCP Debug] Agent ${agentId} has toolIds:`, agent.toolIds.slice(0, 3));
            console.log(`🔍 [MCP Debug] First 3 registry tools:`, allTools.slice(0, 3).map(t => ({ id: t.id, name: t.name })));
            const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id));
            console.log(`🔍 [MCP Debug] Filtered to ${agentTools.length} tools from ${allTools.length} total`);
            // System tools have been moved to frontend - no backend tools to exclude
            const systemTools = [];
            // Filter out system tools from MCP exposure (keep them internal only)
            const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));
            // Convert to MCP format
            const mcpTools = externalTools.map(tool => ({
                name: tool.id,
                description: tool.description,
                inputSchema: tool.inputSchema,
            }));
            // Include version metadata in response
            res.json({
                tools: mcpTools,
                version: agent.version || version || 'latest',
                agentId: agentId
            });
        }
        catch (error) {
            console.error('List tools error:', error);
            res.status(500).json({ error: 'Failed to list tools' });
        }
    });
    // Version listing endpoint: /agent-id/versions
    router.get('/versions', async (req, res) => {
        try {
            const agentId = req.agentId || req.params.agentId || 'executive-assistant-default';
            console.log('🔍 [MCP] Listing versions for agent:', agentId);
            const versionHistory = agentManagementService.getAgentVersionHistory(agentId);
            if (!versionHistory) {
                return res.status(404).json({ error: `No version history found for agent ${agentId}` });
            }
            // Return version metadata
            res.json({
                agentId: versionHistory.agentId,
                currentVersion: versionHistory.currentVersion,
                availableVersions: versionHistory.versions.map(v => ({
                    version: v.version,
                    createdAt: v.createdAt,
                    changelog: v.changelog,
                    toolCount: v.toolIds.length
                }))
            });
        }
        catch (error) {
            console.error('List versions error:', error);
            res.status(500).json({ error: 'Failed to list versions' });
        }
    });
    router.post('/tools/execute', async (req, res) => {
        // NEVER auto-execute tools - all tools require manual approval
        res.status(403).json({
            success: false,
            error: 'Tool execution blocked - all tools require manual approval',
        });
    });
    // Health and diagnostics
    router.get('/health', async (req, res) => {
        res.json({ status: 'ok', timestamp: new Date().toISOString() });
    });
    router.get('/health/detailed', async (req, res) => {
        try {
            const health = {
                status: 'ok',
                timestamp: new Date().toISOString(),
                providers: toolRegistry.getProviders().length,
                totalTools: toolRegistry.getAllTools().length,
                uptime: process.uptime(),
            };
            res.json(health);
        }
        catch (error) {
            console.error('Detailed health check error:', error);
            res.status(500).json({ error: 'Health check failed' });
        }
    });
    // Start MCP server for a specific agent (stdio mode)
    const startMCPServerForAgent = async (agentId) => {
        try {
            // Filter tools for the specific agent
            const agent = await agentManagementService.getAgent(agentId);
            if (!agent) {
                throw new Error(`Agent not found: ${agentId}`);
            }
            // Override the tool list handler to filter for this agent only
            mcpServer.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => {
                const allTools = toolRegistry.getAllTools();
                // Filter tools based on agent configuration (this is already correct)
                const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id));
                // System tools have been moved to frontend - no backend tools to exclude
                const systemTools = [];
                const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));
                // Convert to MCP format
                const mcpTools = externalTools.map(tool => ({
                    name: tool.id,
                    description: tool.description,
                    inputSchema: tool.inputSchema,
                }));
                return { tools: mcpTools };
            });
            // Start with stdio transport
            const transport = new stdio_js_1.StdioServerTransport();
            await mcpServer.connect(transport);
            process.stderr.write(`✅ MCP server connected via stdio for agent: ${agent.name}\n`);
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            process.stderr.write(`❌ Failed to start MCP server for agent: ${errorMessage}\n`);
            throw error;
        }
    };
    // Expose MCP service methods
    router.getOAuthManager = () => oauthManager;
    router.getToolRegistry = () => toolRegistry;
    router.getAgentManagementService = () => agentManagementService;
    router.getMCPServer = () => mcpServer;
    router.startMCPServer = startMCPServer;
    router.startMCPServerForAgent = startMCPServerForAgent;
    router.stopMCPServer = stopMCPServer;
    router.isServiceInitialized = () => true; // Router is always initialized
    return router;
}
