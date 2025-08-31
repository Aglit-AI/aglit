import { injectable } from 'tsyringe';

export interface Tool {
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
}

@injectable()
export class ToolRegistry {
  private tools = new Map<string, Tool>();
  private providers: ToolProvider[] = [];

  constructor(oauthManager?: any) {
    console.log('🔧 ToolRegistry initialized');
  }

  // Registry methods
  registerTool(tool: Tool): void {
    this.tools.set(tool.name, tool);
    console.log(`🔧 Registered tool: ${tool.name} (${tool.category})`);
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
      this.registerTool(tool);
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
    } catch (error) {
      console.error(`❌ Tool ${name} execution failed:`, error);
      return {
        success: false,
        content: `Tool execution failed: ${String(error)}`,
        error: String(error)
      };
    }
  }

  getToolNames(): string[] {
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
        prompt += `- ${tool.name}: ${tool.description}\n`;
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
