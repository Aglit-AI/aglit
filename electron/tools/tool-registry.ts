import { injectable } from 'tsyringe';
import { OAuthManager } from './auth/oauth-manager.js';
import { ChatService } from '../services/chat-service.js';
import { ExtendedJSONSchema } from '../../shared/types/api.js';

export interface Tool {
  id: string;
  name: string;
  description: string;
  category: string;
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  flagsSchema?: ExtendedJSONSchema;
  providerId?: string;
  requiresAuth?: boolean;
  maxTimeout?: number; // Maximum execution timeout in milliseconds
  defaultTimeout?: number; // Default execution timeout in milliseconds (fallback if maxTimeout not set)
  execute?: (parameters: any, context?: any) => Promise<any>;
}

export interface ToolExecutionContext {
  userId: string;
  chatId?: string;
  chat?: any; // The actual chat object with contextVariables and contextVectorSets
  agentId?: string; // The agent ID for context-specific tool execution
  toolFlags?: Record<string, any>; // Tool-specific configuration flags
  streamUpdate?: (type: string, data: any) => void;
}

export interface ToolExecutionParams {
  name: string;
  arguments: Record<string, any>;
  context: ToolExecutionContext;
}

// Import CallToolResult from the shared API types (which re-exports from MCP SDK)
import { CallToolResult } from '../../shared/types/api.js';

export interface ToolProvider {
  name: string;
  requiresAuth: boolean;
  getTools(): Tool[];
  executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<any>;
  executeToolsWithContext?(toolName: string, args: Record<string, any>, userConnection?: any, chat?: any): Promise<any>;
}

export interface ToolRegistryDependencies {
  oauthManager?: OAuthManager;
  chatService?: ChatService;
  agentManagementService?: any; // Import would be circular, use any for now
}

@injectable()
export class ToolRegistry {
  private tools = new Map<string, Tool>();
  private providers: ToolProvider[] = [];
  private oauthManager?: OAuthManager;
  private chatService?: ChatService;
  private agentManagementService?: any;

  constructor(dependencies: ToolRegistryDependencies = {}) {
    this.oauthManager = dependencies.oauthManager;
    this.chatService = dependencies.chatService;
    this.agentManagementService = dependencies.agentManagementService;
    
    console.log('🔧 ToolRegistry initialized');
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
      // Validate that tool has a category
      if (!tool.category) {
        console.warn(`Warning: Tool '${tool.id || tool.name}' from provider '${provider.name}' is missing a category. This may affect filtering.`);
      }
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
          
          // Use executeToolsWithContext if available
          if (typeof (provider as any).executeToolsWithContext === 'function') {
            return await (provider as any).executeToolsWithContext(
              toolName, 
              parameters, 
              userConnection, 
              context?.chat,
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
   * Format tool response for consistent MCP format
   * Ensures both frontend and Claude Desktop get the same structured response
   */
  private formatMCPResponse(result: any): CallToolResult {
    // If the result is already in proper MCP format, return as-is
    if (result && result.content && Array.isArray(result.content)) {
      return result;
    }

    // Convert various response formats to MCP format
    let textContent = '';
    let isError = false;

    if (typeof result === 'string') {
      textContent = result;
    } else if (result && typeof result === 'object') {
      if (result.isError) {
        isError = true;
      }
      
      // Extract text from various possible formats
      if (result.text) {
        textContent = result.text;
      } else if (result.message) {
        textContent = result.message;
      } else if (result.result) {
        textContent = typeof result.result === 'string' ? result.result : JSON.stringify(result.result, null, 2);
      } else {
        // Fallback to JSON representation
        textContent = JSON.stringify(result, null, 2);
      }
    } else {
      textContent = String(result || 'No content');
    }

    return {
      content: [
        {
          type: 'text',
          text: textContent,
          mimeType: 'text/markdown'
        }
      ],
      isError,
      // Preserve any existing metadata
      ...(result && typeof result === 'object' && result._meta ? { _meta: result._meta } : {}),
      ...(result && typeof result === 'object' && result.updatedContext ? { updatedContext: result.updatedContext } : {})
    };
  }



  // New type-safe method that accepts a JSON object
  async executeToolTyped(params: ToolExecutionParams): Promise<CallToolResult> {
    const result = await this.executeTool(
      params.name,
      params.arguments,
      params.context.userId,
      params.context.chatId,
      params.context.chat,
      params.context.streamUpdate,
      params.context.agentId
    );
    
    // Format the response consistently for both frontend and Claude Desktop
    return this.formatMCPResponse(result);
  }

  // Keep legacy method for backward compatibility
  async executeTool(name: string, parameters: any, userId: string, chatId?: string, chat?: any, streamUpdate?: (type: string, data: any) => void, agentId?: string): Promise<any> {
    const tool = this.getTool(name);
    if (!tool) {
      return {
        content: [{ type: 'text', text: `Tool '${name}' not found`, mimeType: 'text/markdown' }],
        isError: true
      };
    }

    if (!tool.execute) {
      return {
        content: [{ type: 'text', text: `Tool '${name}' does not have an execute method`, mimeType: 'text/markdown' }],
        isError: true
      };
    }

    // Load chat if chatId is provided but chat object isn't
    let chatContext = chat;
    if (chatId && !chatContext && this.chatService) {
      try {
        chatContext = await this.chatService.getChat(userId, chatId);
        console.log(`📋 Loaded chat ${chatId} for context:`, {
          found: !!chatContext,
          hasContextVariables: !!(chatContext?.contextVariables),
          variableCount: Object.keys(chatContext?.contextVariables || {}).length,
          chatExists: !!chatContext
        });
      } catch (error) {
        console.warn(`⚠️ Failed to load chat ${chatId} for context:`, error);
        // Continue without chat context
      }
    } else if (chatId && chatContext) {
      console.log(`📋 Using provided chat ${chatId} for context:`, {
        hasContextVariables: !!(chatContext?.contextVariables),
        variableCount: Object.keys(chatContext?.contextVariables || {}).length
      });
    }

    try {
      // Get tool flags from agent configuration
      let toolFlags: Record<string, any> = {};
      if (agentId && this.agentManagementService) {
        try {
          const agentConfig = await this.agentManagementService.getAgent(agentId);
          toolFlags = agentConfig?.toolFlags?.[name] || {};
        } catch (error) {
          console.warn(`⚠️ [TOOL REGISTRY] Failed to get agent config for ${agentId}:`, error);
        }
      }

      // Execute tool with typed context
      const result = await tool.execute(parameters, {
        userId,
        chatId,
        chat: chatContext,
        agentId,
        toolFlags,
        streamUpdate
      });
      
      // Include updated chat context in the result if it was modified
      if (result && typeof result === 'object' && chatContext) {
        console.log(`🔄 [TOOL REGISTRY] Tool execution result for chat ${chatId}:`, {
          hasChatContext: !!chatContext,
          hasContextVariables: !!(chatContext.contextVariables),
          variableCount: Object.keys(chatContext.contextVariables || {}).length
        });
        
        result.updatedContext = {
          chatId,
          chat: chatContext
        };
      }
      
      return result;
    } catch (error: any) {
      console.error(`❌ Tool ${name} execution failed:`, error);

      // Handle OAuth/scope errors specially
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        return {
          content: [{ type: 'text', text: `Authentication required: ${error.scopeError.message}`, mimeType: 'text/markdown' }],
          isError: true,
          _meta: {
            error: 'SCOPE_REQUIRED',
            requiredScope: error.scopeError.requiredScope,
            providerId: error.scopeError.providerId,
            authUrl: error.scopeError.authUrl,
            fixTool: {
              type: 'restart_auth',
              providerId: error.scopeError.providerId,
              message: 'Click to authenticate with your account'
            }
          }
        };
      }

      return {
        content: [{ type: 'text', text: `Tool execution failed: ${String(error)}`, mimeType: 'text/markdown' }],
        isError: true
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
        if (tool.inputSchema && tool.inputSchema.properties) {
          const params = Object.entries(tool.inputSchema.properties).map(([name, prop]: [string, any]) => {
            const isRequired = tool.inputSchema?.required?.includes(name);
            const description = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${isRequired ? '' : '?'}${description}`;
          });
          if (params.length > 0) {
            prompt += `  Parameters:\n${params.map(p => `    • ${p}`).join('\n')}\n`;
          }
        }
        if (tool.outputSchema && tool.outputSchema.properties) {
          const outputFields = Object.entries(tool.outputSchema.properties).map(([name, prop]: [string, any]) => {
            const description = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${description}`;
          });
          if (outputFields.length > 0) {
            prompt += `  Returns:\n${outputFields.map(f => `    • ${f}`).join('\n')}\n`;
          }
        }
        if (tool.flagsSchema && tool.flagsSchema.properties) {
          const flagFields = Object.entries(tool.flagsSchema.properties).map(([name, prop]: [string, any]) => {
            const description = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${description}`;
          });
          if (flagFields.length > 0) {
            prompt += `  Configuration Flags:\n${flagFields.map(f => `    • ${f}`).join('\n')}\n`;
          }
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
