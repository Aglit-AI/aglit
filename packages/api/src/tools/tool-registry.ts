import { container, injectable, inject } from 'tsyringe';
import { AgentToolContext, ExtendedJSONSchema, SetupConfig, SetupContext, SetupResult, SetupStatus } from '@aglit-ai/types';
import { ChatService } from '../services/legacy/chat-service';
import { OAuthManager } from './auth/oauth-manager';
// Import all tool providers statically
import { BrowserProvider } from '../tools/providers/browser/browser-provider';
import { GoogleProvider } from '../tools/providers/google/google-provider';
import { GitHubProvider } from '../tools/providers/github/github-provider';
import { AppleProvider } from '../tools/providers/apple/apple-provider';
import { TerminalProvider } from '../tools/providers/terminal/terminal-provider';
import { AgentBuilderProvider } from '../tools/providers/agent-builder/agent-builder-provider';
import { CodexToolProvider } from '../tools/providers/codex/codex-tool-provider';

export interface Tool {
  id: string;
  name: string;
  description: string;
  category: string;
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  security?: ExtendedJSONSchema;
  providerId?: string;
  requiresAuth?: boolean;
  maxTimeout?: number; // Maximum execution timeout in milliseconds
  defaultTimeout?: number; // Default execution timeout in milliseconds (fallback if maxTimeout not set)
  execute?: (parameters: any, context?: any) => Promise<any>;
  validateArgs?: (args: Record<string, any>) => void;
}

export interface ToolExecutionContext {
  userId: string;
  chatId?: string;
  chat?: any; // The actual chat object with contextVariables and contextVectorSets
  agentId?: string; // The agent ID for context-specific tool execution
  toolContext?: AgentToolContext; // Tool-specific configuration overrides including security settings
  streamUpdate?: (type: string, data: any) => void;
  // Codex-specific properties
  selectedCodexAgent?: any; // Currently selected Codex agent configuration
  codexSessionConfig?: any; // Codex session configuration
}

export interface ToolExecutionParams {
  name: string;
  arguments: Record<string, any>;
  context: ToolExecutionContext;
}

// Import CallToolResult from the shared API types (which re-exports from MCP SDK)
import { CallToolResult } from '@aglit-ai/types';

export interface ToolProvider {
  name: string;
  requiresAuth: boolean;
  getTools(): Tool[];
  executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<any>;

  // Setup methods for standardized tool configuration (optional - only implement if setup is needed)
  getSetupConfig?(): SetupConfig | undefined;
  checkSetupStatus?(context?: SetupContext): Promise<SetupStatus>;
  initiateSetup?(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult>;
  completeSetup?(params: Record<string, any>, context?: SetupContext): Promise<SetupResult>;
  resetSetup?(context?: SetupContext): Promise<SetupResult>;
}

export interface ToolRegistryDependencies {
  oauthManager?: OAuthManager;
  chatService?: ChatService;
  agentManagementService?: any; // Import would be circular, use any for now
}

const CHAT_ID_DESCRIPTION = "Current chat ID for conversation context. This is a required field. You should have obtained it from get_sytem_prompt tool."

// Tool provider tokens for DI registration
export const TOOL_PROVIDERS = Symbol('TOOL_PROVIDERS');

@injectable()
export class ToolRegistry {
  private tools = new Map<string, Tool>();
  private providers: ToolProvider[] = [];
  private oauthManager?: OAuthManager;
  private chatService?: ChatService;
  private agentManagementService?: any;

  constructor(
    @inject('OAuthManager') oauthManager?: OAuthManager,
    @inject('ChatService') chatService?: ChatService
  ) {
    this.oauthManager = oauthManager;
    this.chatService = chatService;

    console.log('🔧 ToolRegistry initialized with DI');
  }

  // Explicit async initialization method that can be awaited
  async initialize(): Promise<void> {
    console.log('🔧 ToolRegistry starting provider initialization...');
    await this.initializeProviders();
    console.log('✅ ToolRegistry initialization complete');
  }

  // Alternative constructor for manual initialization (backward compatibility)
  static createWithDependencies(dependencies: ToolRegistryDependencies): ToolRegistry {
    const registry = new ToolRegistry();
    registry.oauthManager = dependencies.oauthManager;
    registry.chatService = dependencies.chatService;
    registry.agentManagementService = dependencies.agentManagementService;

    // Re-initialize providers with correct dependencies
    registry.initializeProviders();

    return registry;
  }

  private async initializeProviders(): Promise<void> {
    try {
      console.log('🔍 Initializing tool providers with static imports...');

      // Use static imports instead of dynamic imports
      const providerClasses = [
        BrowserProvider,
        GoogleProvider,
        GitHubProvider,
        AppleProvider,
        TerminalProvider,
        AgentBuilderProvider,
        CodexToolProvider,
      ];

      // Register each provider with the DI container and tool registry
      for (const ProviderClass of providerClasses) {
        try {
          console.log(`🔧 [ToolRegistry] Attempting to resolve provider: ${ProviderClass.name}`);
          const providerInstance = container.resolve(ProviderClass as any) as ToolProvider;
          console.log(`🔧 [ToolRegistry] Successfully resolved provider: ${providerInstance.name}`);
          await this.registerProvider(providerInstance);
          console.log(`✅ Registered provider: ${providerInstance.name} with ${providerInstance.getTools().length} tools`);
        } catch (error) {
          console.error(`❌ Failed to register provider ${ProviderClass.name}:`, error);
          console.error(`❌ Error details:`, error);
        }
      }

      console.log(`✅ Provider initialization complete: ${this.providers.length} providers registered`);
    } catch (error) {
      console.error('❌ Failed to initialize providers:', error);
    }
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

  /**
   * Auto-inject _x_chat_id parameter into tool input schema
   * Excludes get_system_prompt which returns _x_chat_id instead
   */
  private enhanceToolSchemaWithChatId(tool: Tool): Tool {
    const toolId = (tool as any).id || (tool as any).name;

    // Skip get_system_prompt - it returns _x_chat_id, doesn't need it as input
    if (toolId === 'get_system_prompt') {
      return tool;
    }

    // Clone the tool to avoid modifying the original
    const enhancedTool = { ...tool };

    // Add _x_chat_id to input schema if it exists
    if (enhancedTool.inputSchema && enhancedTool.inputSchema.properties) {
      enhancedTool.inputSchema = {
        ...enhancedTool.inputSchema,
        properties: {
          ...enhancedTool.inputSchema.properties,
          _x_chat_id: {
            type: 'string',
            description: CHAT_ID_DESCRIPTION
          }
        }
      };
    } else if (enhancedTool.inputSchema) {
      // If inputSchema exists but no properties, add them
      enhancedTool.inputSchema = {
        ...enhancedTool.inputSchema,
        properties: {
          _x_chat_id: {
            type: 'string',
            description: CHAT_ID_DESCRIPTION
          }
        }
      };
    } else {
      // Create inputSchema if it doesn't exist
      enhancedTool.inputSchema = {
        type: 'object',
        properties: {
          _x_chat_id: {
            type: 'string',
            description: CHAT_ID_DESCRIPTION
          }
        },
        required: []
      };
    }

    return enhancedTool;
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

      // Enhance tool schema with auto-injected chatId parameter
      const enhancedTool = this.enhanceToolSchemaWithChatId(tool);

      // Create a tool with execute method that delegates to the provider
      // Map ExtendedTool fields to Tool fields for compatibility
      const toolWithExecute: Tool = {
        ...enhancedTool,
        id: (enhancedTool as any).id || (enhancedTool as any).name, // Handle both ExtendedTool (id) and Tool (name) interfaces
        name: (enhancedTool as any).name || (enhancedTool as any).id, // Use name if available, fallback to id
        execute: async (parameters: any, context?: any) => {
          const userId = context?.userId;
          if (!userId) {
            throw new Error('User ID is required for tool execution');
          }

          // Validate arguments using the tool's validation method
          if (enhancedTool.validateArgs) {
            try {
              enhancedTool.validateArgs(parameters);
            } catch (error) {
              throw new Error(`Tool argument validation failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          }

          // Auto-inject _x_chat_id parameter for all tools except get_system_prompt
          const toolName = (enhancedTool as any).id || (enhancedTool as any).name;
          const enhancedParameters = toolName === 'get_system_prompt'
            ? parameters
            : { ...parameters, _x_chat_id: context?.chatId };

          // Get the user connection for this provider
          const userConnection = this.getUserConnection(userId, enhancedTool.providerId || '');

          // Execute tool with context
          return await provider.executeTool(toolName, enhancedParameters, userConnection, context);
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
      // Get tool context from agent configuration
      let toolContext: AgentToolContext | undefined;
      if (agentId && this.agentManagementService) {
        try {
          const agentConfig = await this.agentManagementService.getAgent(agentId);
          if (agentConfig?.toolIdToAgentSpecificToolContext) {
            toolContext = agentConfig.toolIdToAgentSpecificToolContext[name];
          }
        } catch (error) {
          console.warn(`⚠️ [TOOL REGISTRY] Failed to get agent config for ${agentId}:`, error);
        }
      }

      // Auto-inject _x_chat_id parameter for all tools except get_system_prompt
      const enhancedParameters = name === 'get_system_prompt'
        ? parameters
        : { ...parameters, _x_chat_id: chatId };

      // Execute tool with typed context
      const result = await tool.execute(enhancedParameters, {
        userId,
        chatId,
        chat: chatContext,
        agentId,
        toolContext,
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
        if (tool.security && tool.security.properties) {
          const flagFields = Object.entries(tool.security.properties).map(([name, prop]: [string, any]) => {
            const description = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${description}`;
          });
          if (flagFields.length > 0) {
            prompt += `  Security Configuration:\n${flagFields.map(f => `    • ${f}`).join('\n')}\n`;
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
