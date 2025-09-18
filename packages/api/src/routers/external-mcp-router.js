"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createExternalMCPRouter = createExternalMCPRouter;
exports.createSecureExternalMCPRouter = createSecureExternalMCPRouter;
exports.createOpenExternalMCPRouter = createOpenExternalMCPRouter;
const express_1 = require("express");
const tsyringe_1 = require("tsyringe");
const mcp_service_1 = require("../services/mcp-service");
const oauth_manager_1 = require("../tools/auth/oauth-manager");
const mcp_auth_middleware_1 = require("../middleware/mcp-auth-middleware");
const tool_registry_1 = require("../tools/tool-registry");
const DEFAULT_CONFIG = {
    enableSecurity: true,
    allowedAgents: [], // Empty = all agents allowed
    maxRequestSize: '10mb',
    corsOrigins: [
        'https://claude.ai',
        'https://api.anthropic.com',
        'http://localhost:3000',
        'http://localhost:5173'
    ]
};
function createExternalMCPRouter(deps, config = {}) {
    const router = (0, express_1.Router)();
    const finalConfig = { ...DEFAULT_CONFIG, ...config };
    // Initialize authentication middleware
    const authMiddleware = new mcp_auth_middleware_1.MCPAuthMiddleware(deps.oauthManager);
    console.log(`🔐 [EXTERNAL-MCP] Initializing with security: ${finalConfig.enableSecurity ? 'ENABLED' : 'DISABLED'}`);
    // Health check endpoint (no auth required)
    router.get('/health', (req, res) => {
        res.json({
            status: 'healthy',
            timestamp: new Date().toISOString(),
            security: finalConfig.enableSecurity ? 'enabled' : 'disabled',
            allowedAgents: finalConfig.allowedAgents.length > 0 ? finalConfig.allowedAgents : 'all'
        });
    });
    // Authentication status endpoint
    router.get('/auth/status', authMiddleware.authenticate, (req, res) => {
        res.json({
            authenticated: !!req.user,
            user: req.user ? {
                id: req.user.id,
                provider: req.user.provider,
                permissions: req.user.permissions
            } : null,
            rateLimitStats: authMiddleware.getStats()
        });
    });
    // OAuth login redirect
    router.get('/auth/login', async (req, res) => {
        try {
            const provider = req.query.provider || 'google';
            const userId = req.query.userId || 'default-user';
            const authUrl = await deps.oauthManager.getAuthUrl(provider, userId);
            res.redirect(authUrl);
        }
        catch (error) {
            console.error('❌ [EXTERNAL-MCP] OAuth login error:', error);
            res.status(500).json({
                error: 'Authentication Error',
                message: 'Failed to initiate OAuth login'
            });
        }
    });
    // OAuth callback handler
    router.get('/auth/callback', async (req, res) => {
        try {
            const { code, state, error } = req.query;
            if (!code) {
                return res.status(400).json({
                    error: 'Missing Authorization Code',
                    message: 'OAuth callback missing authorization code'
                });
            }
            const connection = await deps.oauthManager.handleCallback(state, code, error);
            // Generate MCP session token
            const sessionToken = authMiddleware.generateToken({
                id: connection.userId,
                email: connection.metadata.email || connection.userId,
                provider: connection.providerId,
                permissions: ['mcp:read', 'mcp:execute']
            });
            // Set secure session cookie
            res.cookie('mcp-session', sessionToken, {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                maxAge: 24 * 60 * 60 * 1000, // 24 hours
                sameSite: 'lax'
            });
            // Redirect to success page
            res.redirect('/external/auth/success');
        }
        catch (error) {
            console.error('❌ [EXTERNAL-MCP] OAuth callback error:', error);
            res.status(500).json({
                error: 'Authentication Failed',
                message: 'OAuth callback processing failed'
            });
        }
    });
    // Logout endpoint
    router.post('/auth/logout', (req, res) => {
        res.clearCookie('mcp-session');
        res.json({ message: 'Logged out successfully' });
    });
    // Main MCP endpoints with authentication
    router.use('/mcp', authMiddleware.authenticate);
    // MCP tools list endpoint
    router.get('/mcp/tools', async (req, res) => {
        try {
            const tools = deps.toolRegistry.getAllTools().map(tool => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema || {}
            }));
            console.log(`✅ [EXTERNAL-MCP] Listed ${tools.length} tools (user: ${req.user?.id})`);
            res.json({
                tools,
                toolCount: tools.length,
                authenticated: true,
                userId: req.user?.id
            });
        }
        catch (error) {
            console.error(`❌ [EXTERNAL-MCP] Tools list error:`, error);
            res.status(500).json({
                error: 'Tools List Failed',
                message: 'Failed to retrieve tools'
            });
        }
    });
    // MCP tool execution endpoint
    router.post('/mcp/call-tool', async (req, res) => {
        try {
            const { name: toolName, arguments: toolArgs } = req.body;
            if (!toolName) {
                return res.status(400).json({
                    error: 'Missing Tool Name',
                    message: 'Tool name is required for execution'
                });
            }
            console.log(`🔧 [EXTERNAL-MCP] Executing tool ${toolName} (user: ${req.user?.id})`);
            // Use the tool registry for execution which handles all security and routing
            const result = await deps.toolRegistry.executeTool(toolName, toolArgs || {}, req.user?.id || 'external-user', undefined, undefined, undefined, 'external-agent');
            console.log(`✅ [EXTERNAL-MCP] Tool ${toolName} executed successfully`);
            res.json({
                toolName,
                result: result.content,
                isError: result.isError || false,
                authenticated: true,
                userId: req.user?.id,
                executedAt: new Date().toISOString()
            });
        }
        catch (error) {
            console.error(`❌ [EXTERNAL-MCP] Tool execution error:`, error);
            res.status(500).json({
                error: 'Tool Execution Failed',
                message: error instanceof Error ? error.message : 'Unknown execution error',
                toolName: req.body?.name
            });
        }
    });
    // MCP resources endpoint (currently not implemented)
    router.get('/mcp/resources', async (req, res) => {
        try {
            // Currently no resources are implemented in the tool registry
            res.json({
                resources: [],
                resourceCount: 0,
                authenticated: true,
                userId: req.user?.id,
                message: 'Resources not implemented in current tool registry'
            });
        }
        catch (error) {
            console.error(`❌ [EXTERNAL-MCP] Resources list error:`, error);
            res.status(500).json({
                error: 'Resources List Failed',
                message: 'Failed to retrieve resources'
            });
        }
    });
    // Security configuration endpoint (admin only)
    router.get('/config', authMiddleware.authenticate, (req, res) => {
        // TODO: Add admin role check
        res.json({
            config: {
                enableSecurity: finalConfig.enableSecurity,
                allowedAgents: finalConfig.allowedAgents,
                corsOrigins: finalConfig.corsOrigins,
                maxRequestSize: finalConfig.maxRequestSize
            },
            authStats: authMiddleware.getStats(),
            authenticated: true,
            userId: req.user?.id
        });
    });
    // Error handling middleware
    router.use((error, req, res, next) => {
        console.error('❌ [EXTERNAL-MCP] Unhandled error:', error);
        res.status(500).json({
            error: 'Internal Server Error',
            message: 'An unexpected error occurred',
            timestamp: new Date().toISOString()
        });
    });
    console.log(`🚀 [EXTERNAL-MCP] Router initialized with ${finalConfig.allowedAgents.length || 'all'} allowed agents`);
    return router;
}
function createSecureExternalMCPRouter(config) {
    const mcpService = tsyringe_1.container.resolve(mcp_service_1.MCPService);
    const oauthManager = tsyringe_1.container.resolve(oauth_manager_1.OAuthManager);
    const toolRegistry = tsyringe_1.container.resolve(tool_registry_1.ToolRegistry);
    return createExternalMCPRouter({ mcpService, oauthManager, toolRegistry }, { ...config, enableSecurity: true });
}
function createOpenExternalMCPRouter(config) {
    const mcpService = tsyringe_1.container.resolve(mcp_service_1.MCPService);
    const oauthManager = tsyringe_1.container.resolve(oauth_manager_1.OAuthManager);
    const toolRegistry = tsyringe_1.container.resolve(tool_registry_1.ToolRegistry);
    return createExternalMCPRouter({ mcpService, oauthManager, toolRegistry }, { ...config, enableSecurity: false });
}
