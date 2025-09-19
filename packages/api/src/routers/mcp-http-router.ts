import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ServerCapabilities,
} from '@modelcontextprotocol/sdk/types.js';
import { Request, Response, Router, json } from 'express';
import { container } from 'tsyringe';

import { ChatService } from '../services/chat-service';
import { StorageManager } from '../services/storage-manager';
import { OAuthManager } from '../tools/auth/oauth-manager';
import { AgentBuilderProvider } from '../tools/providers/agent-builder/agent-builder-provider';
import { ClaudeCodeToolProvider } from '../tools/providers/anthropic/claude-code-tool';
import { BrowserProvider } from '../tools/providers/browser/browser-provider';
import { GitHubProvider } from '../tools/providers/github/github-provider';
import { GoogleAuthProvider } from '../tools/providers/google/google-auth';
import { googleDriveListTool } from '../tools/providers/google/google-drive-list';
import { googleDriveReadTool } from '../tools/providers/google/google-drive-read';
import { gmailListTool } from '../tools/providers/google/google-gmail-list';
import { gmailSendTool } from '../tools/providers/google/google-gmail-send';
import { SystemToolsProvider3P } from '../tools/providers/system/system-tools-3p';
import { TerminalProvider } from '../tools/providers/terminal/terminal-provider';
import { ToolRegistry } from '../tools/tool-registry';
import { AgentManagementService } from '../services/agent-management-service';
import { UserToolsService } from '../services/user-tools-service';

// Generate OAuth completion page with app-consistent styling
function generateOAuthCompletePage(provider: string, success: boolean, error?: string): string {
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
      : ''
    }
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
      : ''
    }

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

export interface MCPRouterConfig {
  google?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  chatService?: ChatService;
  enableToolExecution?: boolean; // Enable tool execution for MCP mode
}

export interface MCPRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  mcpServer: Server;
}

export function createMCPHttpRouter(config: MCPRouterConfig) {
  const router = Router({ mergeParams: true });

  // Ensure JSON bodies are parsed for JSON-RPC over HTTP requests
  router.use(json({ limit: '2mb' }));

  const SERVER_INFO = {
    name: 'aglit-ai-mcp',
    version: '1.0.0',
    description: 'MCP Server for Aglit AI with Google and Microsoft integrations',
  } as const;

  const HTTP_CAPABILITIES: ServerCapabilities = {
    tools: {
      listChanged: true,
    },
  };

  // Router-level middleware to capture agentId and version from parent route
  router.use((req: any, res: any, next: any) => {
    // The agentId should be available in the original URL
    const urlPath = req.originalUrl || req.url;

    // Check for versioned URL pattern: /agent-id/versions/version-id/mcp
    const versionedMatches = urlPath.match(/\/([^\/]+)\/versions\/([^\/]+)\/mcp/);
    if (versionedMatches) {
      req.agentId = versionedMatches[1];
      req.agentVersion = versionedMatches[2];
      console.log(`🔍 [MCP Middleware] Captured versioned route - Agent: ${req.agentId}, Version: ${req.agentVersion}`);
    } else {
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

  const sendRootStatus = (req: Request, res: Response) => {
    const agentId = (req as any).agentId || req.params.agentId || 'executive-assistant-default';
    const version = (req as any).agentVersion || 'latest';

    res.json({
      status: 'ok',
      message: 'Aglit AI MCP endpoint ready',
      agentId,
      version,
      endpoints: {
        health: `${req.baseUrl}/health`,
        tools: `${req.baseUrl}/tools`,
        versions: `${req.baseUrl}/versions`
      },
      timestamp: new Date().toISOString()
    });
  };

  // Friendly root endpoint so HTTP clients (e.g., Claude web) receive a 200 instead of Express 404
  router.get('/', sendRootStatus);
  router.get('', sendRootStatus);
  router.head('/', (req: Request, res: Response) => {
    sendRootStatus(req, res);
  });
  router.head('', (req: Request, res: Response) => {
    sendRootStatus(req, res);
  });
  const JSONRPC_VERSION = '2.0';

  const createJsonRpcError = (id: any, code: number, message: string, data?: Record<string, unknown>) => ({
    jsonrpc: JSONRPC_VERSION,
    id: id ?? null,
    error: {
      code,
      message,
      ...(data ? { data } : {}),
    },
  });

  const handleJsonRpcRequest = async (
    payload: any,
    agentId: string,
    version: string | undefined,
  ) => {
    if (!payload || payload.jsonrpc !== JSONRPC_VERSION || typeof payload.method !== 'string') {
      return createJsonRpcError(payload?.id ?? null, -32600, 'Invalid Request');
    }

    const hasId = Object.prototype.hasOwnProperty.call(payload, 'id');
    const method = payload.method;

    const respond = (result: any) => ({
      jsonrpc: JSONRPC_VERSION,
      id: payload.id,
      result,
    });

    try {
      switch (method) {
        case 'initialize': {
          const result = {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: HTTP_CAPABILITIES,
            serverInfo: SERVER_INFO,
          };
          return respond(result);
        }
        case 'ping': {
          return respond({});
        }
        case 'tools/list': {
          const { tools } = await buildToolList(agentId, version);
          return respond({ tools });
        }
        case 'tools/call': {
          const name = payload.params?.name;
          const args = payload.params?.arguments || {};
          if (!name || typeof name !== 'string') {
            return createJsonRpcError(payload.id, -32602, 'Invalid params: missing tool name');
          }
          const result = await executeToolForAgent(agentId, version, name, args);
          return respond(result);
        }
        case 'resources/list': {
          return respond({ resources: [] });
        }
        case 'prompts/list': {
          return respond({ prompts: [] });
        }
        default: {
          // Notifications we silently ignore
          if (!hasId) {
            return undefined;
          }
          return createJsonRpcError(payload.id, -32601, `Method not found: ${method}`);
        }
      }
    } catch (error) {
      if (!hasId) {
        return undefined;
      }
      const message = error instanceof Error ? error.message : 'Internal error';
      return createJsonRpcError(payload.id, -32000, message);
    }
  };

  router.post(['/', ''], async (req: Request, res: Response) => {
    const agentId = (req as any).agentId || req.params.agentId || 'executive-assistant-default';
    const version = (req as any).agentVersion;

    const body = req.body;

    const handlePayload = async (payload: any) => handleJsonRpcRequest(payload, agentId, version);

    try {
      if (Array.isArray(body)) {
        const responses = await Promise.all(body.map(handlePayload));
        const filtered = responses.filter(response => response !== undefined);
        if (filtered.length === 0) {
          res.status(204).end();
        } else {
          res.json(filtered);
        }
      } else {
        const response = await handlePayload(body);
        if (!response) {
          res.status(204).end();
        } else {
          res.json(response);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      res.status(500).json(createJsonRpcError(null, -32603, message));
    }
  });

  // Create and register StorageManager first (required by all other services)
  const storageManager = new StorageManager();
  container.registerInstance('StorageManager', storageManager);

  // Initialize OAuth manager and register in container
  const oauthManager = container.resolve(OAuthManager);
  container.registerInstance('OAuthManager', oauthManager);

  // Initialize ToolRegistry with dependencies (not injectable due to Object param)
  const toolRegistry = new ToolRegistry({ oauthManager, chatService: config.chatService });
  container.registerInstance('ToolRegistry', toolRegistry);

  // Initialize AgentManagementService manually (needs ToolRegistry and StorageManager)
  const agentManagementService = new AgentManagementService(toolRegistry, storageManager);
  container.registerInstance('AgentManagementService', agentManagementService);

  const resolveAgent = async (agentId: string, version?: string) => {
    const normalizedVersion = version && version !== 'latest' && version !== 'current'
      ? version
      : undefined;

    if (normalizedVersion) {
      return agentManagementService.getAgentByVersion(agentId, normalizedVersion);
    }

    return agentManagementService.getAgent(agentId);
  };

  const buildToolList = async (agentId: string, version?: string) => {
    const allTools = toolRegistry.getAllTools();
    const agent = await resolveAgent(agentId, version);

    if (!agent) {
      throw new Error(`Agent ${agentId}${version ? ` version ${version}` : ''} not found`);
    }

    const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id as any));

    const systemTools: string[] = [];
    const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));

    const mcpTools = externalTools.map(tool => ({
      name: tool.id,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));

    return {
      tools: mcpTools,
      agent,
    };
  };

  const executeToolForAgent = async (
    agentId: string,
    version: string | undefined,
    toolName: string,
    args: Record<string, any>,
  ) => {
    const { agent } = await buildToolList(agentId, version);

    if (!agent.toolIds.includes(toolName as any)) {
      throw new Error(`Tool ${toolName} is not available for agent ${agentId}`);
    }

    const tool = toolRegistry.getTool(toolName);
    if (!tool || !tool.execute) {
      throw new Error(`Tool not found or not executable: ${toolName}`);
    }

    const context = { userId: 'default-user', agentId };
    return await tool.execute(args, context);
  };

  // Initialize MCP server
  const mcpServer = new Server(
    SERVER_INFO,
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // Setup MCP handlers
  const setupMCPHandlers = (): void => {
    // MCP tool listing
    mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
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
    mcpServer.setRequestHandler(CallToolRequestSchema, async (request: any) => {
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
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        throw new Error(`Tool execution failed: ${errorMessage}`);
      }
    });

    // MCP resource listing
    mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => {
      return { resources: [] };
    });

    // MCP resource reading
    mcpServer.setRequestHandler(ReadResourceRequestSchema, async () => {
      throw new Error('Resource reading not implemented');
    });
  };

  // Initialize the router
  const initialize = async (): Promise<void> => {
    try {
      console.log('🔧 Starting MCP router initialization...');

      // Initialize OAuth providers
      if (config.google?.clientId && config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          config.google.clientId,
          config.google.clientSecret,
          config.google.redirectUri
        );
        oauthManager.registerProvider(googleAuth);
        console.log('✅ Google OAuth provider initialized');
      }

      // Register individual Google tools with custom execute functions that handle userConnection
      const driveListTool = googleDriveListTool.getToolDefinition();
      driveListTool.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await googleDriveListTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(driveListTool);

      const driveReadTool = googleDriveReadTool.getToolDefinition();
      driveReadTool.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await googleDriveReadTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(driveReadTool);

      const gmailListToolDefinition = gmailListTool.getToolDefinition();
      gmailListToolDefinition.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await gmailListTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(gmailListToolDefinition);

      const gmailSendToolDefinition = gmailSendTool.getToolDefinition();
      gmailSendToolDefinition.execute = async (parameters: any, context?: any) => {
        const userId = context?.userId;
        if (!userId) {
          throw new Error('User ID is required for tool execution');
        }
        const userConnection = oauthManager?.getConnection(userId, 'google');
        return await gmailSendTool.execute(parameters, userConnection);
      };
      toolRegistry.registerTool(gmailSendToolDefinition);

      // Register System tools provider
      try {
        const systemToolsProvider = new SystemToolsProvider3P(agentManagementService, toolRegistry);
        await toolRegistry.registerProvider(systemToolsProvider);
        console.log('✅ System tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register System tools provider:', error);
        // Continue without system tools if initialization fails
      }

      // Register Agent Builder tools provider
      try {
        // Create UserToolsService for custom tool storage
        const userToolsService = container.resolve(UserToolsService);
        const agentBuilderProvider = new AgentBuilderProvider(toolRegistry, agentManagementService, userToolsService);
        await toolRegistry.registerProvider(agentBuilderProvider);
        console.log('✅ Agent Builder tools provider registered with custom tool storage');
      } catch (error) {
        console.warn('⚠️ Failed to register Agent Builder tools provider:', error);
        // Continue without agent builder tools if initialization fails
      }

      // Register Browser provider (modular architecture with enhanced network logging)
      try {
        const browserProvider = container.resolve(BrowserProvider);
        await toolRegistry.registerProvider(browserProvider);
        console.log('✅ Browser provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register Browser provider:', error);
        // Continue without browser tools if initialization fails
      }

      // Register Anthropic Claude Code tools provider
      try {
        const claudeCodeToolProvider = container.resolve(ClaudeCodeToolProvider);
        await toolRegistry.registerProvider(claudeCodeToolProvider);
        console.log('✅ Anthropic Claude Code tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register Anthropic Claude Code tools provider:', error);
        // Continue without Claude Code tools if initialization fails
      }

      // Register Terminal tools provider
      try {
        const terminalProvider = new TerminalProvider();
        await toolRegistry.registerProvider(terminalProvider);
        console.log('✅ Terminal tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register Terminal tools provider:', error);
        // Continue without Terminal tools if initialization fails
      }

      // Register GitHub tools provider (with media upload support)
      try {
        const githubProvider = new GitHubProvider();
        await toolRegistry.registerProvider(githubProvider);
        console.log('✅ GitHub tools provider registered');
      } catch (error) {
        console.warn('⚠️ Failed to register GitHub tools provider:', error);
        // Continue without GitHub tools if initialization fails
      }

      console.log('🔧 Final providers map size:', toolRegistry.getProviders().length);

      // Setup MCP handlers
      setupMCPHandlers();

      console.log('✅ MCP router initialized successfully');
    } catch (error) {
      console.error('Failed to initialize MCP router:', error);
      throw error;
    }
  };

  // Start MCP server
  const startMCPServer = async (): Promise<void> => {
    try {
      const transport = new StdioServerTransport();
      await mcpServer.connect(transport);
      console.log('✅ MCP Server connected via stdio');
    } catch (error) {
      console.error('Failed to start MCP server:', error);
      throw error;
    }
  };

  // Stop MCP server
  const stopMCPServer = async (): Promise<void> => {
    try {
      console.log('🛑 MCP server stopping');
    } catch (error) {
      console.error('Error stopping MCP server:', error);
    }
  };

  // Initialize the router immediately
  initialize().catch(console.error);

  // OAuth routes (following MCP specifications)
  router.get('/auth/:provider', async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { userId } = req.query;

      if (!userId) {
        res.status(400).json({ error: 'userId is required' });
        return;
      }

      const authUrl = await oauthManager.getAuthUrl(provider, userId as string);
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(500).json({ error: 'Failed to start authentication' });
    }
  });

  router.get('/auth/:provider/callback', async (req: Request, res: Response) => {
    const { provider } = req.params;
    try {
      const { code, state } = req.query;

      if (!code || !state) {
        const errorPage = generateOAuthCompletePage(
          provider,
          false,
          'Missing authentication code or state parameter'
        );
        res.status(400).send(errorPage);
        return;
      }

      const connection = await oauthManager.handleCallbackForProvider(
        provider,
        code as string,
        state as string
      );
      const successPage = generateOAuthCompletePage(provider, true);
      res.send(successPage);
    } catch (error) {
      console.error('Auth callback error:', error);
      const errorPage = generateOAuthCompletePage(
        provider,
        false,
        error instanceof Error ? error.message : 'Authentication failed'
      );
      res.status(500).send(errorPage);
    }
  });

  router.get('/auth/connections/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const connections = oauthManager.getConnections(userId);
      res.json({ connections });
    } catch (error) {
      console.error('Get connections error:', error);
      res.status(500).json({ error: 'Failed to get connections' });
    }
  });

  router.delete('/auth/connections/:userId/:provider', async (req: Request, res: Response) => {
    try {
      const { userId, provider } = req.params;
      const success = await oauthManager.revokeConnection(userId, provider);
      res.json({ success });
    } catch (error) {
      console.error('Revoke connection error:', error);
      res.status(500).json({ error: 'Failed to revoke connection' });
    }
  });

  // MCP specification routes
  router.get('/tools/:agentId', async (req: Request, res: Response) => {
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
      const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id as any));

      // System tools have been moved to frontend - no backend tools to exclude
      const systemTools: string[] = [];

      // Filter out system tools from MCP exposure (keep them internal only)
      const externalTools = agentTools.filter(tool => !systemTools.includes(tool.id));

      // Convert to MCP format
      const mcpTools = externalTools.map(tool => ({
        name: tool.id,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }));

      res.json({ tools: mcpTools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  });

  // Main tools endpoint with version support: /agent-id/mcp/tools or /agent-id/versions/version/mcp/tools
  router.get('/tools', async (req: Request, res: Response) => {
    try {
      console.log('🎯 [MCP Debug] MAIN /tools route hit - URL:', req.url, 'originalUrl:', req.originalUrl);
      // AgentId and version come from router middleware that parses the URL
      const agentId = (req as any).agentId || req.params.agentId || 'executive-assistant-default';
      const version = (req as any).agentVersion;
      console.log('🔍 [MCP] Tools for agent:', agentId, 'version:', version || 'latest');

      const { tools, agent } = await buildToolList(agentId, version);

      console.log(`🔍 [MCP Debug] Agent ${agentId} has toolIds:`, agent.toolIds.slice(0, 3));
      console.log(`🔍 [MCP Debug] Returning ${tools.length} tools`);

      // Include version metadata in response
      res.json({
        tools,
        version: agent.version || version || 'latest',
        agentId: agentId
      });
    } catch (error) {
      console.error('List tools error:', error);
      const message = error instanceof Error ? error.message : 'Failed to list tools';
      if (message.includes('not found')) {
        res.status(404).json({ error: message });
      } else {
        res.status(500).json({ error: message });
      }
    }
  });


  // Version listing endpoint: /agent-id/versions
  router.get('/versions', async (req: Request, res: Response) => {
    try {
      const agentId = (req as any).agentId || req.params.agentId || 'executive-assistant-default';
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
    } catch (error) {
      console.error('List versions error:', error);
      res.status(500).json({ error: 'Failed to list versions' });
    }
  });

  router.post('/tools/execute', async (req: Request, res: Response) => {
    // NEVER auto-execute tools - all tools require manual approval
    res.status(403).json({
      success: false,
      error: 'Tool execution blocked - all tools require manual approval',
    });
  });

  // Health and diagnostics
  router.get('/health', async (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  router.get('/health/detailed', async (req: Request, res: Response) => {
    try {
      const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        providers: toolRegistry.getProviders().length,
        totalTools: toolRegistry.getAllTools().length,
        uptime: process.uptime(),
      };

      res.json(health);
    } catch (error) {
      console.error('Detailed health check error:', error);
      res.status(500).json({ error: 'Health check failed' });
    }
  });

  // Start MCP server for a specific agent (stdio mode)
  const startMCPServerForAgent = async (agentId: string): Promise<void> => {
    try {
      // Filter tools for the specific agent
      const agent = await agentManagementService.getAgent(agentId);

      if (!agent) {
        throw new Error(`Agent not found: ${agentId}`);
      }

      // Override the tool list handler to filter for this agent only
      mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
        const allTools = toolRegistry.getAllTools();

        // Filter tools based on agent configuration (this is already correct)
        const agentTools = allTools.filter(tool => agent.toolIds.includes(tool.id as any));

        // System tools have been moved to frontend - no backend tools to exclude
        const systemTools: string[] = [];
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
      const transport = new StdioServerTransport();
      await mcpServer.connect(transport);

      process.stderr.write(`✅ MCP server connected via stdio for agent: ${agent.name}\n`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      process.stderr.write(`❌ Failed to start MCP server for agent: ${errorMessage}\n`);
      throw error;
    }
  };

  // Expose MCP service methods
  (router as any).getOAuthManager = () => oauthManager;
  (router as any).getToolRegistry = () => toolRegistry;
  (router as any).getAgentManagementService = () => agentManagementService;
  (router as any).getMCPServer = () => mcpServer;
  (router as any).startMCPServer = startMCPServer;
  (router as any).startMCPServerForAgent = startMCPServerForAgent;
  (router as any).stopMCPServer = stopMCPServer;
  (router as any).isServiceInitialized = () => true; // Router is always initialized

  return router;
}
