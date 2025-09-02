import { injectable } from 'tsyringe';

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

export interface ToolProvider {
  name: string;
  requiresAuth: boolean;
  getTools(): Tool[];
  executeTool(toolName: string, args: Record<string, any>, userConnection?: any): Promise<any>;
}

@injectable()
export class ToolRegistry {
  private tools = new Map<string, Tool>();
  private providers: ToolProvider[] = [];
  private oauthManager?: any;

  constructor(oauthManager?: any) {
    this.oauthManager = oauthManager;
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
          const userConnection = this.getUserConnection ? this.getUserConnection(userId, tool.providerId || '') : undefined;

          // Use the tool name for execution (whether it came from id or name field)
          const toolName = (tool as any).id || (tool as any).name;
          return await provider.executeTool(toolName, parameters, userConnection);
        }
      };

      this.registerTool(toolWithExecute);
    }

    console.log(`🔧 Registered provider: ${provider.name} with ${tools.length} tools`);
  }

  getProviders(): ToolProvider[] {
    return this.providers;
  }

  async executeTool(name: string, parameters: any, userId: string): Promise<any> {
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

    try {
      console.log(`🔧 Executing tool: ${name} for user: ${userId}`);
      const result = await tool.execute(parameters, { userId });
      console.log(`✅ Tool ${name} executed successfully`);
      return result;
    } catch (error: any) {
      console.error(`❌ Tool ${name} execution failed:`, error);

      // Handle OAuth/scope errors specially
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        console.log(`🔐 OAuth authentication required for tool: ${name}`);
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
