import { singleton } from 'tsyringe';
import { Tool, ToolRegistry as IToolRegistry, ToolCategory, ToolResult } from '../types/tools.js';

// Browser tools
import {
  BrowserNavigateTool,
  BrowserEvaluateTool,
  BrowserClickTool,
  BrowserTypeTool,
  BrowserGetVisibleElementsTool,
  BrowserScrollTool,
} from './browser/index.js';

// Storage for intermediate results
@singleton()
class IntermediateStorage {
  private storage = new Map<string, any>();
  private metadata = new Map<string, { timestamp: number; description: string }>();

  store(key: string, data: any, description: string = ''): void {
    this.storage.set(key, data);
    this.metadata.set(key, {
      timestamp: Date.now(),
      description
    });
    console.log(`💾 Stored intermediate result: ${key} (${description})`);
  }

  retrieve(key: string): any | null {
    const data = this.storage.get(key);
    if (data) {
      console.log(`📂 Retrieved intermediate result: ${key}`);
    }
    return data || null;
  }

  list(): Array<{ key: string; description: string; timestamp: number }> {
    return Array.from(this.metadata.entries()).map(([key, meta]) => ({
      key,
      description: meta.description,
      timestamp: meta.timestamp
    }));
  }

  clear(): void {
    this.storage.clear();
    this.metadata.clear();
    console.log('🗑️ Cleared all intermediate results');
  }

  remove(key: string): boolean {
    const existed = this.storage.has(key);
    this.storage.delete(key);
    this.metadata.delete(key);
    if (existed) {
      console.log(`🗑️ Removed intermediate result: ${key}`);
    }
    return existed;
  }
}

export const intermediateStorage = new IntermediateStorage();

@singleton()
export class ToolRegistry implements IToolRegistry {
  private tools = new Map<string, Tool>();

  constructor() {
    this.registerTool(new BrowserNavigateTool());
    this.registerTool(new BrowserEvaluateTool());
    this.registerTool(new BrowserClickTool());
    this.registerTool(new BrowserTypeTool());
    this.registerTool(new BrowserGetVisibleElementsTool());
    this.registerTool(new BrowserScrollTool());

    console.log(`🔧 Registered ${this.getToolCount()} total tools (including browser tools)`);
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

  getToolsByCategory(category: ToolCategory): Tool[] {
    return this.getAllTools().filter(tool => tool.category === category);
  }

  toPrompt(): string {
    const toolsByCategory = new Map<ToolCategory, Tool[]>();
    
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
        if (tool.parameters.length > 0) {
          prompt += `  Parameters: ${tool.parameters.map(p => 
            `${p.name} (${p.type})${p.required ? '' : '?'}`
          ).join(', ')}\n`;
        }
      });
      prompt += '\n';
    }

    return prompt;
  }

  async executeTool(name: string, parameters: any, playwrightPage?: any): Promise<ToolResult> {
    const tool = this.getTool(name);
    if (!tool) {
      return {
        success: false,
        content: `Tool '${name}' not found`,
        error: 'Tool not registered'
      };
    }

    try {
      console.log(`🔧 Executing tool: ${name}`);
      console.log(`🔧 Tool ${name} playwright page:`, playwrightPage ? 'available' : 'null');
      const result = await tool.execute(parameters, playwrightPage);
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
  getToolPrompt() {
    return this.toPrompt();
  }
}

export const toolManager = new ToolRegistry();
