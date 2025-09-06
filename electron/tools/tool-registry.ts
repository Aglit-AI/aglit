import { injectable } from 'tsyringe';
import { ContextMiddleware } from './middleware/context-middleware.js';
import { ContextManager } from '../services/context-manager.js';
import { OAuthManager } from './auth/oauth-manager.js';
import { ChatService } from '../services/chat-service.js';

export interface Tool {
  id: string;
  name: string;
  description: string;
  category: string;
  inputSchema?: any;
  providerId?: string;
  requiresAuth?: boolean;
  parameters?: Array<{
    name: string;
    type: string;
    required: boolean;
  }>;
  execute?: (parameters: any, context?: any) => Promise<any>;
}

export interface ToolExecutionContext {
  userId: string;
  contextMiddleware?: any;
  chatId?: string;
  chat?: any; // The actual chat object with contextVariables and contextVectorSets
}

export interface ToolProvider {
  name: string;
  requiresAuth: boolean;
  getTools(): Tool[];
  executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<any>;
  executeToolsWithContext?(toolName: string, args: Record<string, any>, userConnection?: any, chat?: any, contextMiddleware?: any): Promise<any>;
}

export interface ToolRegistryDependencies {
  oauthManager?: OAuthManager;
  chatService?: ChatService;
}

@injectable()
export class ToolRegistry {
  private tools = new Map<string, Tool>();
  private providers: ToolProvider[] = [];
  private oauthManager?: OAuthManager;
  private contextMiddleware?: ContextMiddleware;
  private chatService?: ChatService;

  constructor(dependencies: ToolRegistryDependencies = {}) {
    this.oauthManager = dependencies.oauthManager;
    this.chatService = dependencies.chatService;
    
    // Initialize context optimization
    const contextManager = new ContextManager();
    this.contextMiddleware = new ContextMiddleware(contextManager);
    
    console.log('🔧 ToolRegistry initialized with context optimization');
  }

  private getUserConnection(userId: string, providerId: string) {
    return this.oauthManager?.getConnection(userId, providerId);
  }

  // Registry methods
  registerTool(tool: Tool): void {
    this.tools.set(tool.id, tool);
    console.log(`🔧 Registered tool: ${tool.id} (${tool.category})`);
  }

  getTool(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  getAllTools(): Tool[] {
    return Array.from(this.tools.values());
  }

  getToolsByCategory(category: string): Tool[] {
    return this.getAllTools().filter(tool => tool.category === category);
  }

  async registerProvider(provider: ToolProvider): Promise<void> {
    this.providers.push(provider);

    // Register all tools from the provider
    const tools = provider.getTools();
    for (const tool of tools) {
      // Create a tool with execute method that delegates to the provider
      // Map ExtendedTool fields to Tool fields for compatibility
      const toolWithExecute: Tool = {
        ...tool,
        id: (tool as any).id || (tool as any).name, // Handle both ExtendedTool (id) and Tool (name) interfaces
        name: (tool as any).name || (tool as any).id, // Use name if available, fallback to id
        execute: async (parameters: any, context?: any) => {
          const userId = context?.userId;
          if (!userId) {
            throw new Error('User ID is required for tool execution');
          }

          // Get the user connection for this provider
          const userConnection = this.getUserConnection(userId, tool.providerId || '');

          // Use the tool name for execution (whether it came from id or name field)
          const toolName = (tool as any).id || (tool as any).name;
          
          // Use executeToolsWithContext if available (for variable substitution support)
          if (typeof (provider as any).executeToolsWithContext === 'function') {
            return await (provider as any).executeToolsWithContext(
              toolName, 
              parameters, 
              userConnection, 
              context?.chat,
              context?.contextMiddleware,
              userId
            );
          }
          
          // Fallback to original method for providers that haven't been updated
          return await provider.executeTool(toolName, parameters, userConnection, context);
        }
      };

      this.registerTool(toolWithExecute);
    }

    console.log(`🔧 Registered provider: ${provider.name} with ${tools.length} tools`);
  }

  getProviders(): ToolProvider[] {
    return this.providers;
  }

  /**
   * Get context optimization stats
   */
  getContextStats(): any {
    // Since variables are now stored per-chat, return empty stats for now
    return { variables: 0, vectorSets: 0, totalCharsSaved: 0 };
  }

  /**
   * Get the context middleware for tools to use
   */
  getContextMiddleware(): ContextMiddleware | undefined {
    return this.contextMiddleware;
  }

  async executeTool(name: string, parameters: any, userId: string, chatId?: string, chat?: any): Promise<any> {
    const tool = this.getTool(name);
    if (!tool) {
      return {
        success: false,
        content: `Tool '${name}' not found`,
        error: 'Tool not registered'
      };
    }

    if (!tool.execute) {
      return {
        success: false,
        content: `Tool '${name}' does not have an execute method`,
        error: 'Tool execution not implemented'
      };
    }

    // Load chat if chatId is provided but chat object isn't
    let chatContext = chat;
    if (chatId && !chatContext && this.chatService) {
      try {
        chatContext = await this.chatService.getChat(userId, chatId);
        console.log(`📋 Loaded chat ${chatId} for context optimization`);
      } catch (error) {
        console.warn(`⚠️ Failed to load chat ${chatId} for context:`, error);
        // Continue without chat context
      }
    }

    try {
      const result = await tool.execute(parameters, { 
        userId, 
        contextMiddleware: this.contextMiddleware, 
        chatId, 
        chat: chatContext 
      });
      return result;
    } catch (error: any) {
      console.error(`❌ Tool ${name} execution failed:`, error);

      // Handle OAuth/scope errors specially
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        return {
          success: false,
          error: 'SCOPE_REQUIRED',
          requiredScope: error.scopeError.requiredScope,
          providerId: error.scopeError.providerId,
          authUrl: error.scopeError.authUrl,
          message: error.scopeError.message,
          content: `Authentication required: ${error.scopeError.message}`,
          fixTool: {
            type: 'restart_auth',
            providerId: error.scopeError.providerId,
            message: 'Click to authenticate with your account'
          }
        };
      }

      return {
        success: false,
        content: `Tool execution failed: ${String(error)}`,
        error: String(error)
      };
    }
  }

  gettoolIds(): string[] {
    return Array.from(this.tools.keys());
  }

  getToolCount(): number {
    return this.tools.size;
  }

  // Convenience methods for backward compatibility
  toPrompt(): string {
    const toolsByCategory = new Map<string, Tool[]>();

    // Group tools by category
    this.getAllTools().forEach(tool => {
      if (!toolsByCategory.has(tool.category)) {
        toolsByCategory.set(tool.category, []);
      }
      toolsByCategory.get(tool.category)!.push(tool);
    });

    // Build prompt string
    let prompt = 'Available tools:\n\n';
    for (const [category, tools] of toolsByCategory) {
      prompt += `${category.toUpperCase()} TOOLS:\n`;
      tools.forEach(tool => {
        prompt += `- ${tool.id}: ${tool.description}\n`;
        if (tool.parameters && tool.parameters.length > 0) {
          prompt += `  Parameters: ${tool.parameters.map(p => `${p.name} (${p.type})${p.required ? '' : '?'}`).join(', ')}\n`;
        }
      });
      prompt += '\n';
    }
    return prompt;
  }

  getToolPrompt(): string {
    return this.toPrompt();
  }
}
