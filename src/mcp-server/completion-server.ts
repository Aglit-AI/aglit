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
import { createOllama } from 'ollama-ai-provider';
import { OAuthManager } from './auth/oauth-manager.js';
import { ToolRegistry } from './tools/tool-registry.js';
import { GoogleAuthProvider } from './providers/google-auth.js';
import { MicrosoftAuthProvider } from './providers/microsoft-auth.js';
import { GoogleToolsProvider } from './tools/google-tools.js';
import { MicrosoftToolsProvider } from './tools/microsoft-tools.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';

export class CompletionServer {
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
        name: 'completion-server',
        version: '2.0.0',
        description: 'AI Completion Server with Tool Integration for Enterprise Desktop'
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
      console.log('🔧 Total tools available after initialization:', allTools.map(t => t.name));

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
        console.log('🔧 All tools loaded:', availableTools.map(t => t.name));

        if (agentId && this.agentTools.has(agentId)) {
          const allowed = new Set(this.agentTools.get(agentId));
          availableTools = availableTools.filter(tool => allowed.has(tool.name));
          console.log('🔧 Filtered tools for agent:', availableTools.map(t => t.name));
        }
      } catch (error) {
        console.warn('Failed to load tools:', error);
      }

      // Create system message with tool instructions
      const systemMessage = this.createSystemMessage(availableTools);
      console.log('🔧 System message created with', availableTools.length, 'tools');
      console.log('🔧 First few tools:', availableTools.slice(0, 3).map(t => t.name));
      console.log('🔧 System message preview:', systemMessage.substring(0, 500) + '...');
      console.log('🔧 System message length:', systemMessage.length);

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
      // Create detailed tool specifications with API schemas
      const toolSpecs = tools.map(tool => {
        let spec = `- ${tool.name}: ${tool.description}`;
        
        if (tool.inputSchema?.properties) {
          spec += `\n  Parameters:`;
          Object.entries(tool.inputSchema.properties).forEach(([paramName, paramSchema]: [string, any]) => {
            const required = tool.inputSchema.required?.includes(paramName) ? ' (required)' : ' (optional)';
            spec += `\n    - ${paramName}${required}: ${paramSchema.type} - ${paramSchema.description || 'No description'}`;
          });
        }
        
        return spec;
      }).join('\n\n');
      
      systemMessage += `\n\nAvailable tools:\n${toolSpecs}\n\nWhen you need to use a tool, respond with the tool call in this exact JSON format:
{"name": "tool_name", "parameters": {"param_name": "value", ...}}

IMPORTANT RULES:
1. NEVER provide fake results or made-up data
2. NEVER pretend you have executed a tool
3. Only call tools when you have all the required parameters
4. If information is missing, ask the user for clarification
5. Use the exact JSON format shown above for tool calls

Example:
User: "Find Joe Smith"
You: I'll help you find Joe Smith's contact information.
{"name": "contacts_find_person", "parameters": {"query": "Joe Smith"}}

The system will automatically detect and execute the tool calls for you.`;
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
              // Format messages for Vercel AI SDK
              const formattedMessages = messages.map(msg => ({
                role: msg.role,
                content: msg.content
              }));

              // Convert tools to Vercel AI SDK format
              const aiTools = tools.reduce((acc: any, tool: any) => {
                acc[tool.name] = {
                  description: tool.description,
                  parameters: tool.inputSchema || {}
                };
                return acc;
              }, {});

              console.log("🔧 Using Vercel AI SDK with Ollama");
              console.log("🔧 Tools available:", Object.keys(aiTools));
              console.log("🔧 Full tool definitions:", JSON.stringify(aiTools, null, 2));
              console.log("🔧 Messages being sent:", JSON.stringify(formattedMessages, null, 2));

              // Create Ollama provider
              const ollama = createOllama({
                baseURL: 'http://localhost:11434/api',
              });

              // Use Vercel AI SDK generateText - this should handle tools automatically!
              const result = await generateText({
                model: ollama(model) as any, // Type assertion for compatibility
                messages: formattedMessages,
                tools: aiTools,
                temperature: 0.7
              });

              console.log('🔍 Full Vercel AI SDK result:');
              console.log('  - Text:', result.text.substring(0, 200) + '...');
              console.log('  - Tool calls count:', result.toolCalls?.length || 0);
              console.log('  - Raw tool calls:', JSON.stringify(result.toolCalls, null, 2));
              if (result.toolCalls && result.toolCalls.length > 0) {
                result.toolCalls.forEach((call, index) => {
                  console.log(`  - Tool call ${index}:`, {
                    toolName: call.toolName,
                    type: typeof call,
                    keys: Object.keys(call),
                    args: (call as any).args,
                    arguments: (call as any).arguments,
                    fullCall: call
                  });
                });
              }

              // Use native Gemma3 tool calls from Vercel AI SDK
              const toolCalls = result.toolCalls?.map(call => ({
                name: call.toolName,
                arguments: (call as any).args || (call as any).arguments || {}
              })) || [];
              
              // Return result with tool calls for frontend handling
              res.json({
                success: true,
                content: result.text,
                rawContent: result.text,
                toolCalls: toolCalls
              });
              
            } catch (error) {
              console.error('Ollama generation failed:', error);
              res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Ollama generation failed'
              });
            }
          }

          private extractArgumentsFromText(tool: any, text: string): Record<string, any> {
            // First, try to parse JSON format tool calls as per Gemma3 best practices
            const jsonPattern = /\{"name":\s*"([^"]+)",\s*"parameters":\s*(\{[^}]*\})\}/g;
            const matches = [...text.matchAll(jsonPattern)];
            
            for (const match of matches) {
              if (match[1] === tool.name) {
                try {
                  const parameters = JSON.parse(match[2]);
                  console.log(`🔧 Found JSON tool call for ${tool.name}:`, parameters);
                  return parameters;
                } catch (error) {
                  console.log(`🔧 Failed to parse JSON parameters for ${tool.name}:`, match[2]);
                }
              }
            }
            
            // Fallback to text extraction if no JSON found
            const args: Record<string, any> = {};
            const schema = tool.inputSchema;
            
            if (!schema?.properties) {
              return args;
            }

            // Simple but effective argument extraction patterns
            Object.entries(schema.properties).forEach(([paramName, paramSchema]: [string, any]) => {
              const paramType = (paramSchema as any).type;
              
              if (paramType === 'string') {
                // Try to find the parameter value in the text
                let value = null;
                
                if (paramName === 'query' || paramName.includes('name')) {
                  // Look for proper names (capitalized first and last names)
                  const namePattern = /\b([A-Z][a-z]+\s+[A-Z][a-z]+)\b/g;
                  const matches = [...text.matchAll(namePattern)];
                  if (matches.length > 0) {
                    value = matches[0][1];
                  }
                } else if (paramName === 'to' || paramName.includes('email')) {
                  // Look for email addresses
                  const emailPattern = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g;
                  const matches = [...text.matchAll(emailPattern)];
                  if (matches.length > 0) {
                    value = matches[0][0];
                  }
                } else if (paramName === 'subject') {
                  // Look for subject after "about", "regarding", etc.
                  const subjectPattern = /(?:about|regarding|concerning|subject:?)\s+([^.!?]+)/i;
                  const match = text.match(subjectPattern);
                  if (match) {
                    value = match[1].trim();
                  }
                } else if (paramName === 'body' || paramName === 'content') {
                  // Look for message content
                  const bodyPattern = /(?:message|content|body):?\s*["']([^"']+)["']/i;
                  const match = text.match(bodyPattern);
                  if (match) {
                    value = match[1];
                  } else {
                    // Fallback to subject if no explicit body found
                    const fallbackPattern = /(?:about|regarding|concerning)\s+([^.!?]+)/i;
                    const fallbackMatch = text.match(fallbackPattern);
                    if (fallbackMatch) {
                      value = fallbackMatch[1].trim();
                    }
                  }
                }
                
                if (value) {
                  args[paramName] = value.trim();
                }
              }
            });
            
            return args;
          }

          private cleanContent(content: string): string {
            return content
              .replace(/\\n/g, '\n') // Replace literal \n with actual line breaks
              // Remove various tool call text patterns
              .replace(/\*\*I'll use the ([a-z_]+) tool to ([^*]+)\*\*/g, '') // Remove bold tool call text
              .replace(/I'll use the `([a-z_]+)` tool to ([^.]+)\./g, '') // Remove backtick tool call text with period
              .replace(/I'll use the `([a-z_]+)` tool to ([^.\n]+)/g, '') // Remove backtick tool call text without period
              .replace(/I'll use the `([a-z_]+)` tool to ([^`]+)`/g, '') // Remove backtick tool call text ending with backtick
              .replace(/I'll use the ([a-z_]+) tool to ([^.]+)\./g, '') // Remove tool call text without backticks
              .replace(/I'll use the ([a-z_]+) tool to ([^.\n]+)/g, '') // Remove tool call text without backticks or period
              .replace(/\n\s*\n/g, '\n') // Remove extra blank lines
              .replace(/\n\s*\*\*/g, '\n') // Remove trailing **
              .replace(/\*\*\s*\n/g, '\n') // Remove leading **
              .trim();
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
        console.log(`Completion Server running on http://${host}:${port}`);
        
        // Start MCP server on stdio
        const transport = new StdioServerTransport();
        this.server.connect(transport);
        console.log('Completion Server connected via stdio');
        
        resolve();
      });
      
      this.httpServer.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    if (this.httpServer) {
      return new Promise((resolve) => {
        this.httpServer.close(() => {
          console.log('Completion Server stopped');
          resolve();
        });
      });
    }
  }
}
