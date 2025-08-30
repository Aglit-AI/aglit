import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { 
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { OAuthManager } from './auth/oauth-manager.js';
import { ToolRegistry } from './tools/tool-registry.js';
import { GoogleAuthProvider } from './providers/google-auth.js';
import { MicrosoftAuthProvider } from './providers/microsoft-auth.js';
import { GoogleToolsProvider } from './tools/google-tools.js';
import { MicrosoftToolsProvider } from './tools/microsoft-tools.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';

export class AIMCPServer {
  private server: Server;
  private oauthManager: OAuthManager;
  private toolRegistry: ToolRegistry;
  private expressApp: express.Application;
  private httpServer: any;
  private agentTools: Map<string, string[]> = new Map();
  private agentContexts: Map<string, Record<string, string>> = new Map();

  constructor(
    private config: {
      google?: {
        clientId: string;
        clientSecret: string;
        redirectUri: string;
      };
      microsoft?: {
        clientId: string;
        clientSecret: string;
        redirectUri: string;
        tenantId?: string;
      };
      serverPort?: number;
      serverHost?: string;
    }
  ) {
    this.oauthManager = new OAuthManager();
    this.toolRegistry = new ToolRegistry(this.oauthManager);
    this.expressApp = express();
    
    this.server = new Server(
      {
        name: 'ai-enterprise-desktop-mcp',
        version: '2.0.0',
        description: 'AI-powered MCP Server for Enterprise Desktop with Vercel AI SDK'
      },
      {
        capabilities: {
          tools: {},
          resources: {}
        }
      }
    );

    this.setupExpress();
    this.setupMCPHandlers();
    this.initializeProviders();
  }

  private setupExpress(): void {
    this.expressApp.use(helmet({
      contentSecurityPolicy: false
    }));
    this.expressApp.use(cors({
      origin: ['http://localhost:5173', 'http://localhost:3000'],
      credentials: true
    }));
    this.expressApp.use(express.json());
    this.expressApp.use(express.urlencoded({ extended: true }));

    // OAuth routes
    this.expressApp.get('/auth/:provider', this.handleAuthStart.bind(this));
    this.expressApp.get('/auth/:provider/callback', this.handleAuthCallback.bind(this));
    this.expressApp.get('/auth/connections/:userId', this.handleGetConnections.bind(this));
    this.expressApp.delete('/auth/connections/:userId/:provider', this.handleRevokeConnection.bind(this));
    
    // Tool discovery routes
    this.expressApp.get('/tools', this.handleListTools.bind(this));
    this.expressApp.get('/mcp/agents/:agentId', (req, res) => {
      (req as any).query = { ...(req as any).query, agentId: req.params.agentId };
      this.handleListTools(req, res);
    });
    this.expressApp.get('/tools/agent/:agentId', (req, res) => {
      (req as any).query = { ...(req as any).query, agentId: req.params.agentId };
      this.handleListTools(req, res);
    });
    this.expressApp.get('/tools/available/:userId', this.handleListAvailableTools.bind(this));
    this.expressApp.get('/tools/categories', this.handleGetToolCategories.bind(this));
    this.expressApp.get('/providers', this.handleListProviders.bind(this));
    
    // Tool execution endpoint
    this.expressApp.post('/tools/execute', this.handleExecuteTool.bind(this));
    
    // AI Chat endpoint
    this.expressApp.post('/ai/chat', this.handleAIChat.bind(this));
    
    // Agent tool configuration
    this.expressApp.get('/agents/:agentId/tools', (req, res) => {
      const { agentId } = req.params;
      res.json({ success: true, tools: this.agentTools.get(agentId) || [] });
    });
    this.expressApp.post('/agents/:agentId/tools', (req, res) => {
      const { agentId } = req.params;
      const tools = Array.isArray(req.body?.tools) ? req.body.tools : [];
      const contexts = (req.body?.contexts && typeof req.body.contexts === 'object') ? req.body.contexts : {};
      this.agentTools.set(agentId, tools);
      this.agentContexts.set(agentId, contexts);
      res.json({ success: true, tools, contexts });
    });
    this.expressApp.get('/agents/:agentId/contexts', (req, res) => {
      const { agentId } = req.params;
      res.json({ success: true, contexts: this.agentContexts.get(agentId) || {} });
    });
    
    // Health check
    this.expressApp.get('/health', this.handleHealthCheck.bind(this));
  }

  private async initializeProviders(): Promise<void> {
    try {
      // Initialize Google provider only if credentials are provided
      if (this.config.google?.clientId && this.config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          this.config.google.clientId,
          this.config.google.clientSecret,
          this.config.google.redirectUri || 'http://localhost:8080/auth/google/callback'
        );
        
        this.oauthManager.registerProvider(googleAuth);
        const googleTools = new GoogleToolsProvider(googleAuth);
        await this.toolRegistry.registerProvider(googleTools);
        console.log('Google provider initialized successfully');

      } else {
        console.log('Google provider not configured - skipping initialization');
      }

      // Initialize Microsoft provider only if credentials are provided
      if (this.config.microsoft?.clientId && this.config.microsoft?.clientSecret) {
        const microsoftAuth = new MicrosoftAuthProvider(
          this.config.microsoft.clientId,
          this.config.microsoft.clientSecret,
          this.config.microsoft.redirectUri || 'http://localhost:8080/auth/microsoft/callback',
          this.config.microsoft.tenantId || 'common'
        );
        
        this.oauthManager.registerProvider(microsoftAuth);
        const microsoftTools = new MicrosoftToolsProvider(microsoftAuth);
        await this.toolRegistry.registerProvider(microsoftTools);
        console.log('Microsoft provider initialized successfully');

      } else {
        console.log('Microsoft provider not configured - skipping initialization');
      }

      console.log('Provider initialization completed');
      
      // Log all available tools
      const allTools = await this.toolRegistry.getAllTools();

    } catch (error) {
      console.error('Failed to initialize providers:', error);
      throw error;
    }
  }

  private async handleAIChat(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { messages, agentId, provider = 'openai', model } = req.body;
      
      if (!messages || !Array.isArray(messages)) {
        res.status(400).json({ error: 'messages array is required' });
        return;
      }

      // Get available tools for this agent
      let availableTools: any[] = [];
      try {
        availableTools = await this.toolRegistry.getAllTools();

        if (agentId && this.agentTools.has(agentId)) {
          const allowed = new Set(this.agentTools.get(agentId));
          availableTools = availableTools.filter(tool => allowed.has(tool.name));

        }
      } catch (error) {
        console.warn('Failed to load tools:', error);
      }

      // Create system message with tool instructions
      const systemMessage = this.createSystemMessage(availableTools);

      // Prepare messages for AI
      const aiMessages = [
        { role: 'system' as const, content: systemMessage },
        ...messages
      ];

                              // Select model and provider - default to Ollama
            const targetProvider = provider || 'ollama';
            const targetModel = model || this.getDefaultModel(targetProvider);
            
            // For Ollama, use a different approach
            if (targetProvider === 'ollama') {
              return this.handleOllamaChat(messages, targetModel, availableTools, res);
            }

            try {
              // Generate response with tool calling for other providers
              const result = await generateText({
                model: this.getModel(targetProvider, targetModel),
                messages: aiMessages,
                tools: this.formatToolsForAI(availableTools),
                temperature: 0.7
              });

        res.json({
          success: true,
          content: result.text,
          toolCalls: result.toolCalls?.map(call => ({
            name: call.toolName,
            arguments: (call as any).args || {}
          }))
        });

      } catch (error) {
        console.error('AI generation failed:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'AI generation failed'
        });
      }

    } catch (error) {
      console.error('AI chat error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private createSystemMessage(tools: any[]): string {
    let systemMessage = `You are an intelligent assistant that can help with various tasks.`;

    if (tools.length > 0) {
      const toolList = tools.slice(0, 5).map(tool => `- ${tool.name}: ${tool.description}`).join('\n');
      systemMessage += `\n\nAvailable tools:\n${toolList}\n\nUse tools when appropriate to help the user.`;
    }

    return systemMessage;
  }

  private formatToolsForAI(tools: any[]): Record<string, any> {
    const toolSet: Record<string, any> = {};
    tools.forEach(tool => {
      toolSet[tool.name] = {
        type: 'function' as const,
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema || {}
      };
    });
    return toolSet;
  }

  private getModel(provider: string, model: string) {
    switch (provider) {
      case 'openai':
        return openai(model);
      case 'anthropic':
        return anthropic(model);
      default:
        return openai(model);
    }
  }

            private async handleOllamaChat(messages: any[], model: string, tools: any[], res: any): Promise<void> {
            try {
              // Format messages for Ollama
              const formattedMessages = messages.map(msg => ({
                role: msg.role,
                content: msg.content
              }));

              // Add tool information to the system message
              let systemMessage = formattedMessages.find(m => m.role === 'system');
              if (!systemMessage) {
                systemMessage = { role: 'system', content: 'You are a helpful assistant.' };
                formattedMessages.unshift(systemMessage);
              }

              if (tools.length > 0) {
                const toolList = tools.slice(0, 5).map(tool => `- ${tool.name}: ${tool.description}`).join('\n');
                systemMessage.content += `\n\nAvailable tools:\n${toolList}\n\nUse tools when appropriate to help the user.`;
              }

              // Call Ollama API
              const response = await fetch('http://localhost:11434/api/chat', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  model,
                  messages: formattedMessages,
                  stream: false,
                  options: {
                    temperature: 0.7,
                    num_predict: 2048
                  }
                })
              });

              if (!response.ok) {
                throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
              }

              const data = await response.json();
              
              // Parse tool calls from the response
              const toolCalls = this.parseToolCallsFromResponse(data.message.content, tools);
              
              res.json({
                success: true,
                content: data.message.content,
                toolCalls: toolCalls.map(call => ({
                  name: call.toolName,
                  arguments: call.args
                }))
              });
            } catch (error) {
              console.error('Ollama generation failed:', error);
              res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Ollama generation failed'
              });
            }
          }

          private parseToolCallsFromResponse(content: string, tools: any[]): any[] {
            // Simple tool call parsing - look for patterns like "I'll use the [tool_name] tool"
            const toolCalls: any[] = [];
            
            for (const tool of tools) {
              const toolPattern = new RegExp(`I'll use the ${tool.name} tool|I'll use ${tool.name}|using ${tool.name}`, 'i');
              if (toolPattern.test(content)) {
                // Extract arguments from the content
                const args = this.extractToolArguments(content, tool);
                if (Object.keys(args).length > 0) {
                  toolCalls.push({
                    toolName: tool.name,
                    args
                  });
                }
              }
            }
            
            return toolCalls;
          }

          private extractToolArguments(content: string, tool: any): Record<string, any> {
            const args: Record<string, any> = {};
            
            // Simple argument extraction based on tool type
            if (tool.name.includes('email') || tool.name.includes('send_message')) {
              // Extract email arguments
              const toMatch = content.match(/to\s+([^\s,]+@[^\s,]+)/i);
              if (toMatch) args.to = toMatch[1];
              
              const subjectMatch = content.match(/subject[:\s]+([^.\n]+)/i);
              if (subjectMatch) args.subject = subjectMatch[1].trim();
              
              const bodyMatch = content.match(/body[:\s]+([^.\n]+)/i);
              if (bodyMatch) args.body = bodyMatch[1].trim();
            }
            
            return args;
          }

          private getDefaultModel(provider: string): string {
            switch (provider) {
              case 'openai':
                return 'gpt-4o';
              case 'anthropic':
                return 'claude-3-5-sonnet-20241022';
              case 'ollama':
                return 'gemma3:4b';
              default:
                return 'gemma3:4b';
            }
          }

  // ... rest of the server methods (handleAuthStart, handleExecuteTool, etc.) would be the same as the original server
  // For brevity, I'll include just the essential ones

  private async handleAuthStart(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { provider } = req.params;
      const { userId, redirectUrl } = req.query;
      const authUrl = this.oauthManager.generateAuthUrl(provider, userId as string, redirectUrl as string);
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(400).json({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  private async handleAuthCallback(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { provider } = req.params;
      const { code, state, error } = req.query;
      if (error) {
        throw new Error(`OAuth error: ${error}`);
      }
      const connection = await this.oauthManager.handleCallback(state as string, code as string);
      res.json({
        success: true,
        connection: {
          id: connection.id,
          providerId: connection.providerId,
          providerName: connection.providerName,
          createdAt: connection.createdAt
        }
      });
    } catch (error) {
      console.error('Auth callback error:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  private handleGetConnections(req: express.Request, res: express.Response): void {
    const { userId } = req.params;
    const connections = this.oauthManager.getUserConnections(userId);
    res.json({
      connections: connections.map(conn => ({
        id: conn.id,
        providerId: conn.providerId,
        providerName: conn.providerName,
        createdAt: conn.createdAt,
        updatedAt: conn.updatedAt
      }))
    });
  }

  private handleRevokeConnection(req: express.Request, res: express.Response): void {
    const { userId, provider } = req.params;
    const revoked = this.oauthManager.revokeConnection(userId, provider);
    res.json({ success: revoked });
  }

  private handleListTools(req: express.Request, res: express.Response): void {
    const agentId = (req as any).query?.agentId || undefined;
    let tools = this.toolRegistry.getAllTools();
    if (agentId && this.agentTools.has(agentId)) {
      const allowed = new Set(this.agentTools.get(agentId));
      tools = tools.filter(t => allowed.has(t.name));
    }
    res.json({ tools });
  }

  private handleListAvailableTools(req: express.Request, res: express.Response): void {
    const { userId } = req.params;
    const availableTools = this.toolRegistry.getAvailableTools(userId);
    const unavailableTools = this.toolRegistry.getUnavailableTools(userId);
    
    res.json({ 
      available: availableTools,
      unavailable: unavailableTools
    });
  }

  private handleGetToolCategories(req: express.Request, res: express.Response): void {
    const categories = this.toolRegistry.getToolCategories();
    res.json({ categories });
  }

  private handleListProviders(req: express.Request, res: express.Response): void {
    const providers = this.oauthManager.getAllProviders();
    res.json({
      providers: providers.map(provider => ({
        id: provider.id,
        name: provider.name,
        scopes: provider.config.scopes
      }))
    });
  }

  private async handleExecuteTool(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { toolName, arguments: args, userId, agentId, provider } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }

      if (agentId && this.agentTools.has(agentId)) {
        const allowed = new Set(this.agentTools.get(agentId));
        if (!allowed.has(toolName)) {
          res.status(400).json({ error: `Unknown tool: ${toolName}` });
          return;
        }
      }

      // If provider is specified, use it directly; otherwise let the tool registry find it
      const result = await this.toolRegistry.executeTool(toolName, args || {}, userId, provider);
      res.json({ success: true, result });
    } catch (error) {
      console.error('Tool execution error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private handleHealthCheck(req: express.Request, res: express.Response): void {
    const health = this.toolRegistry.getHealthStatus();
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      ...health
    });
  }

  private setupMCPHandlers(): void {
    // List available tools
    this.server.setRequestHandler(ListToolsRequestSchema, async (request) => {
      const userId = request.params?.userId as string || 'anonymous';
      const availableTools = this.toolRegistry.getAvailableTools(userId);
      
      return {
        tools: availableTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        }))
      };
    });

    // Execute tools
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const userId = (request as any).meta?.userId as string || 'anonymous';

      try {
        const result = await this.toolRegistry.executeTool(name, args || {}, userId);
        
        return {
          content: [
            {
              type: 'text',
              text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`
            }
          ]
        };
      }
    });

    // List resources
    this.server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
      return {
        resources: []
      };
    });

    // Read resource
    this.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params;
      
      if (uri.startsWith('file://')) {
        // Handle file resources
        const filePath = uri.replace('file://', '');
        try {
          const fs = await import('fs/promises');
          const content = await fs.readFile(filePath, 'utf-8');
          return {
            contents: [
              {
                uri,
                mimeType: 'text/plain',
                text: content
              }
            ]
          };
        } catch (error) {
          throw new Error(`Failed to read file: ${error}`);
        }
      }
      
      throw new Error(`Unknown resource: ${uri}`);
    });
  }

  async start(): Promise<void> {
    const port = this.config.serverPort || 8080;
    const host = this.config.serverHost || 'localhost';
    
    return new Promise((resolve, reject) => {
      this.httpServer = this.expressApp.listen(port, host, () => {
        console.log(`AI MCP Integration Server running on http://${host}:${port}`);
        
        // Start MCP server on stdio
        const transport = new StdioServerTransport();
        this.server.connect(transport);
        console.log('AI MCP Server connected via stdio');
        
        resolve();
      });
      
      this.httpServer.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    if (this.httpServer) {
      return new Promise((resolve) => {
        this.httpServer.close(() => {
          console.log('AI MCP Integration Server stopped');
          resolve();
        });
      });
    }
  }
}
