import express from 'express';
import { createOllama } from 'ollama-ai-provider';
import { generateText } from 'ai';
import { google } from 'googleapis';
import { UnifiedOAuthManager } from './providers/unified-oauth-manager.js';
import { GoogleToolsProvider } from './providers/google/google-tools.js';
import { ToolProvider, ExtendedTool } from './types/tools.js';
import { UserConnection } from './types/auth.js';


interface Config {
  port: number;
  ollamaUrl: string;
  google?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  microsoft?: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    tenantId: string;
  };
}

export class CompletionServer {
  private app: express.Application;
  private config: Config;
  private oauthManager: UnifiedOAuthManager;
  private providers: Map<string, ToolProvider> = new Map();
  private agentTools: Map<string, string[]> = new Map();

  constructor(config: Config) {
    this.config = config;
    this.app = express();
    this.oauthManager = new UnifiedOAuthManager();
    
    this.setupMiddleware();
    this.setupRoutes();
    this.initializeProviders();
  }

  private setupMiddleware(): void {
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true }));
  }

  private setupRoutes(): void {
    // Health check
    this.app.get('/health', (req, res) => {
      res.json({ status: 'ok', timestamp: new Date().toISOString() });
    });

    // Chat completion
    this.app.post('/chat', this.handleChat.bind(this));
    
    // Tool execution
    this.app.post('/tools/execute', this.handleExecuteTool.bind(this));
    
    // OAuth routes
    this.app.get('/auth/:provider/start', this.handleAuthStart.bind(this));
    this.app.get('/auth/:provider/callback', this.handleAuthCallback.bind(this));
    this.app.get('/auth/connections/:userId', this.handleListConnections.bind(this));
    this.app.delete('/auth/connections/:userId/:providerId', this.handleRevokeConnection.bind(this));
    
    // Tool discovery
    this.app.get('/tools', this.handleListTools.bind(this));
    this.app.get('/tools/available/:userId', this.handleListAvailableTools.bind(this));
    this.app.get('/tools/categories', this.handleListToolCategories.bind(this));
    
    // Health and diagnostics
    this.app.get('/health/detailed', this.handleHealthCheck.bind(this));
  }

  private async initializeProviders(): Promise<void> {
    try {
      console.log('🔧 Starting provider initialization...');
      console.log('🔧 OAuth manager providers:', Array.from(this.oauthManager.getAllProviders().map(p => p.id)));
      
      // Initialize Google tools if OAuth is configured
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        console.log('🔧 Google OAuth credentials found, getting provider...');
        const googleOAuth = this.oauthManager.getProvider('google');
        console.log('🔧 Google OAuth provider:', googleOAuth ? 'found' : 'NOT FOUND');
        
        if (googleOAuth) {
          console.log('🔧 Creating GoogleToolsProvider...');
          const googleTools = new GoogleToolsProvider(googleOAuth);
          console.log('🔧 GoogleToolsProvider created, calling initialize...');
          await googleTools.initialize();
          console.log('🔧 GoogleToolsProvider initialized, adding to providers map...');
          this.providers.set('google', googleTools);
          console.log('🔧 Google tools added to providers map');
          console.log('🔧 Current providers map size:', this.providers.size);
          console.log('🔧 Google tools count:', googleTools.getTools().length);
        } else {
          console.log('Google OAuth provider not found - skipping tools initialization');
        }
      } else {
        console.log('Google OAuth not configured - skipping tools initialization');
      }

      console.log('Provider initialization completed');
      console.log('🔧 Final providers map size:', this.providers.size);
      
      // Log all available tools
      const allTools = this.getAllTools();
      console.log('🔧 Total tools available after initialization:', allTools.map(t => t.name));

    } catch (error) {
      console.error('Failed to initialize providers:', error);
      throw error;
    }
  }

  private getAllTools(): ExtendedTool[] {
    const allTools: ExtendedTool[] = [];
    for (const provider of this.providers.values()) {
      allTools.push(...provider.getTools());
    }
    return allTools;
  }

  private getToolsByProvider(providerId: string): ExtendedTool[] {
    const provider = this.providers.get(providerId);
    return provider ? provider.getTools() : [];
  }

  private async executeTool(
    toolName: string, 
    args: Record<string, any>, 
    userId: string,
    providerId?: string
  ): Promise<any> {
    const tool = this.getAllTools().find(t => t.name === toolName);
    if (!tool) {
      throw new Error(`Tool '${toolName}' not found`);
    }

    // Use provided providerId if specified, otherwise use the tool's default providerId
    const targetProviderId = providerId || tool.providerId;
    const provider = this.providers.get(targetProviderId);
    if (!provider) {
      throw new Error(`Provider '${targetProviderId}' not found`);
    }

    // Check authentication if required
    let userConnection: UserConnection | undefined;
    if (provider.requiresAuth) {
      userConnection = this.oauthManager.getUserConnection(userId, provider.authProviderId!);
      if (!userConnection) {
        throw new Error(`Authentication required for ${provider.name}. Please connect your account first.`);
      }

      // Ensure token is valid
      try {
        await this.oauthManager.ensureValidToken(userId, provider.authProviderId!);
        userConnection = this.oauthManager.getUserConnection(userId, provider.authProviderId!);
      } catch (error) {
        throw new Error(`Authentication failed: ${error}`);
      }
    }

    // Execute the tool
    console.log(`Executing tool: ${toolName} for user: ${userId}`);
    const result = await provider.executeTool(toolName, args, userConnection);
    console.log(`Tool executed successfully: ${toolName}`);
    
    return result;
  }

  private async handleChat(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { messages, model, agentId, modelParams } = req.body;
      
      if (!messages || !Array.isArray(messages)) {
        res.status(400).json({ error: 'messages array is required' });
        return;
      }

      // Get available tools based on agent selection
      let availableTools: ExtendedTool[] = [];
      if (agentId && this.agentTools.has(agentId)) {
        const allowedToolNames = this.agentTools.get(agentId)!;
        availableTools = this.getAllTools().filter(tool => allowedToolNames.includes(tool.name));
      } else {
        availableTools = this.getAllTools();
      }

      // Format tools for AI
      const toolDescriptions = availableTools.map(tool => {
        const description = {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        };

        // Add dynamic examples from inputSchema if available
        if (tool.inputSchema?.properties) {
          const examples: string[] = [];
          Object.entries(tool.inputSchema.properties).forEach(([key, prop]: [string, any]) => {
            if (prop.example) {
              examples.push(`${key}: ${prop.example}`);
            } else if (prop.default) {
              examples.push(`${key}: ${prop.default}`);
            } else if (prop.type) {
              examples.push(`${key}: <${prop.type}>`);
            }
            if (prop.description) {
              examples.push(`(${prop.description})`);
            }
          });
          if (examples.length > 0) {
            description.description += `\nExample: ${examples.join(', ')}`;
          }
        }

        return description;
      });

      // Build system prompt with tool descriptions
      let systemPrompt = `You are a helpful AI assistant with access to various tools. You can use these tools to help users with their tasks.

Available tools:
${toolDescriptions.map(tool => `- ${tool.name}: ${tool.description}`).join('\n')}

Always respond in a helpful and conversational manner.`;

      // For now, use direct Ollama API with proper tool formatting
      // TODO: Fix Vercel AI SDK integration when compatibility issues are resolved
      
      // Prepare messages for Ollama
      const formattedMessages = [
        { role: 'system', content: systemPrompt },
        ...messages.map((msg: any) => ({
          role: msg.role,
          content: msg.content
        }))
      ];

      console.log('Sending to Ollama:', {
        model,
        messages: formattedMessages.length,
        tools: availableTools.length,
        modelParams
      });

      // Call Ollama directly
      const ollamaUrl = this.config.ollamaUrl;
      const ollamaOptions = modelParams?.ollamaParams || {
        temperature: 0.7,
        num_predict: 512,
        num_ctx: 4096,
        top_k: 40,
        top_p: 0.9,
        repeat_penalty: 1.1
      };

      // Convert messages to a single prompt for Ollama generate endpoint
      const prompt = formattedMessages.map(msg => `${msg.role}: ${msg.content}`).join('\n');
      
      const response = await fetch(`${ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          prompt,
          options: ollamaOptions,
          stream: false
        })
      });

      if (!response.ok) {
        throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      const aiResponse = result.response;

      // For now, return the response without tool parsing
      // TODO: Implement proper tool calling when Vercel AI SDK is working
      console.log('AI Response:', aiResponse);
      
      // Return the AI response
      res.json({ 
        response: aiResponse
      });

    } catch (error) {
      console.error('Chat error:', error);
      res.status(500).json({ 
        error: error instanceof Error ? error.message : 'Unknown error',
        details: error instanceof Error ? error.stack : undefined
      });
    }
  }

  private async handleExecuteTool(req: express.Request, res: express.Response): Promise<void> {
    const { toolName, arguments: args, userId, agentId, provider } = req.body;
    
    if (!toolName || !userId) {
      res.status(400).json({ error: 'toolName and userId are required' });
      return;
    }

    try {
      if (agentId && this.agentTools.has(agentId)) {
        const allowed = new Set(this.agentTools.get(agentId));
        if (!allowed.has(toolName)) {
          res.status(400).json({ error: `Unknown tool: ${toolName}` });
          return;
        }
      }

      // If provider is specified, use it directly; otherwise let the tool find its provider
      const result = await this.executeTool(toolName, args || {}, userId, provider);
      res.json({ success: true, result });
    } catch (error) {
      console.error('Tool execution error:', error);
      
      // Check if this is a scope-related error that requires re-authentication
      if (error instanceof Error && error.message.startsWith('SCOPE_REQUIRED:')) {
        const requiredScope = error.message.split(':')[1];
        const providerId = provider || 'google'; // Default to google for now
        
        // Generate a new auth URL with the required scope
        const authUrl = this.oauthManager.generateAuthUrl(providerId, userId);
        
        res.status(403).json({ 
          success: false, 
          error: 'SCOPE_REQUIRED',
          requiredScope,
          providerId,
          authUrl,
          message: `This tool requires the '${requiredScope}' scope. Please re-authenticate to grant access.`
        });
        return;
      }
      
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private handleAuthStart(req: express.Request, res: express.Response): void {
    const { provider } = req.params;
    const { userId } = req.query;

    if (!userId) {
      res.status(400).json({ error: 'userId is required' });
      return;
    }

    try {
      const authUrl = this.oauthManager.generateAuthUrl(provider, userId as string);
      res.json({ authUrl });
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(500).json({ error: 'Failed to generate auth URL' });
    }
  }

  private async handleAuthCallback(req: express.Request, res: express.Response): Promise<void> {
    const { provider } = req.params;
    const { state, code } = req.query;

    if (!state || !code) {
      res.status(400).json({ error: 'state and code are required' });
      return;
    }

    try {
      const result = await this.oauthManager.handleCallback(provider, state as string, code as string);
      res.json({ success: true, result });
    } catch (error) {
      console.error('Auth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  private handleListConnections(req: express.Request, res: express.Response): void {
    const { userId } = req.params;

    try {
      const connections = this.oauthManager.getUserConnections(userId);
      res.json({ connections });
    } catch (error) {
      console.error('List connections error:', error);
      res.status(500).json({ error: 'Failed to list connections' });
    }
  }

  private handleRevokeConnection(req: express.Request, res: express.Response): void {
    const { userId, providerId } = req.params;

    try {
      const success = this.oauthManager.revokeConnection(userId, providerId);
      res.json({ success });
    } catch (error) {
      console.error('Revoke connection error:', error);
      res.status(500).json({ error: 'Failed to revoke connection' });
    }
  }

  private handleListTools(req: express.Request, res: express.Response): void {
    try {
      let tools = this.getAllTools();
      
      // Apply filters if provided
      const { category, provider } = req.query;
      if (category) {
        tools = tools.filter(t => t.category === category);
      }
      if (provider) {
        tools = tools.filter(t => t.providerId === provider);
      }

      res.json({ tools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  }

  private handleListAvailableTools(req: express.Request, res: express.Response): void {
    const { userId } = req.params;

    try {
      const userConnections = this.oauthManager.getUserConnections(userId);
      const connectedProviderIds = new Set(userConnections.map(c => c.providerId));

      const availableTools: ExtendedTool[] = [];
      const unavailableTools: Array<ExtendedTool & { reason: string }> = [];

      for (const provider of this.providers.values()) {
        if (!provider.requiresAuth || connectedProviderIds.has(provider.authProviderId!)) {
          availableTools.push(...provider.getTools());
        } else {
          const tools = provider.getTools().map(tool => ({
            ...tool,
            reason: `Requires authentication with ${provider.name}`
          }));
          unavailableTools.push(...tools);
        }
      }

      res.json({ availableTools, unavailableTools });
    } catch (error) {
      console.error('List available tools error:', error);
      res.status(500).json({ error: 'Failed to list available tools' });
    }
  }

  private handleListToolCategories(req: express.Request, res: express.Response): void {
    try {
      const categories = new Map<string, number>();
      
      for (const tool of this.getAllTools()) {
        categories.set(tool.category, (categories.get(tool.category) || 0) + 1);
      }

      const result = Array.from(categories.entries()).map(([category, count]) => ({
        category,
        count
      }));

      res.json({ categories: result });
    } catch (error) {
      console.error('List tool categories error:', error);
      res.status(500).json({ error: 'Failed to list tool categories' });
    }
  }

  private handleHealthCheck(req: express.Request, res: express.Response): void {
    try {
      const now = Date.now();
      
      const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        providers: this.providers.size,
        totalTools: this.getAllTools().length,
        activeConnections: this.oauthManager.getAllProviders().length,
        uptime: process.uptime()
      };

      res.json(health);
    } catch (error) {
      console.error('Health check error:', error);
      res.status(500).json({ error: 'Health check failed' });
    }
  }

  // Agent management methods
  setAgentTools(agentId: string, toolNames: string[]): void {
    this.agentTools.set(agentId, toolNames);
  }

  getAgentTools(agentId: string): string[] {
    return this.agentTools.get(agentId) || [];
  }

  removeAgentTools(agentId: string): boolean {
    return this.agentTools.delete(agentId);
  }

  start(): void {
    this.app.listen(this.config.port, () => {
      console.log(`🚀 MCP Server running on port ${this.config.port}`);
      console.log(`📊 Health check: http://localhost:${this.config.port}/health`);
    });
  }
}
