/**
 * Agent Builder Tools Provider - Modular Architecture
 * Provides specialized tools for agent builders to discover, analyze, and create tools and agents
 */

import { injectable, delay, inject } from 'tsyringe';
import { CallToolResult } from '@aglit-ai/types';
import { UserToolsService } from '../../../services/tool/user-tools-service';
import { Tool, ToolExecutionContext, ToolProvider, ToolRegistry } from '../../tool-registry';
import { BaseTool } from '../../base-tool';

// Import individual tool classes
import { CreateAgentTool } from './tools/create-agent';
import { CreateToolTool } from './tools/create-tool';
import { ExecuteToolTool } from './tools/execute-tool';
import { GetAgentTool } from './tools/get-agent';
import { GetToolDetailsTool } from './tools/get-tool-details';
import { ListAgentsTool } from './tools/list-agents';
import { ListToolNamesTool } from './tools/list-tool-names';
import { UpdateAgentTool } from './tools/update-agent';
import { UpdateToolTool } from './tools/update-tool';
import { TestToolTool } from './tools/test-tool';

@injectable()
export class AgentBuilderProvider implements ToolProvider {
  name = 'AgentBuilder';
  requiresAuth = false;
  private tools: Map<string, BaseTool> = new Map();

  // Dependencies
  private toolRegistry?: ToolRegistry;
  private agentManagementService?: any;
  private userToolsService?: UserToolsService;

  constructor(
    @inject(delay(() => ToolRegistry)) toolRegistry?: ToolRegistry,
    @inject('AgentManagementService') agentManagementService?: any,
    @inject('UserToolsService') userToolsService?: UserToolsService
  ) {
    this.toolRegistry = toolRegistry;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;

    // Register all agent builder tools dynamically
    this.registerTools([
      ListToolNamesTool,
      GetToolDetailsTool,
      ExecuteToolTool,
      CreateAgentTool,
      UpdateAgentTool,
      ListAgentsTool,
      GetAgentTool,
      CreateToolTool,
      UpdateToolTool,
      TestToolTool
    ]);

    console.log(`🔧 [AgentBuilderProvider] Initialized with ${this.tools.size} agent builder tools`);
  }

  /**
   * Register agent builder tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        const tool = new ToolClass();

        // Validate that tool implements the Tool interface properly
        if (!tool.name || !tool.description || !tool.inputSchema || !tool.outputSchema || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} does not implement Tool interface properly. Missing: ${[
            !tool.name && 'name',
            !tool.description && 'description',
            !tool.inputSchema && 'inputSchema',
            !tool.outputSchema && 'outputSchema',
            typeof tool.execute !== 'function' && 'execute method'
          ].filter(Boolean).join(', ')}`);
        }

        // Set dependencies for the tool
        if (typeof tool.setDependencies === 'function') {
          tool.setDependencies(this.toolRegistry, this.agentManagementService, this.userToolsService);
        }

        // Register by both ID and name for compatibility
        this.tools.set(tool.id, tool);
        this.tools.set(tool.name, tool);
        console.log(`✅ [AgentBuilderProvider] Registered tool: ${tool.name} (${tool.id})`);
      } catch (error) {
        console.error(`❌ [AgentBuilderProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  getTools(): Tool[] {
    return Array.from(this.tools.values()).map(tool => ({
      id: tool.id || tool.name,
      name: tool.name || (tool.id || '').split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' '),
      description: tool.description,
      shortDescription: tool.description.length > 100 ? tool.description.substring(0, 97) + '...' : tool.description,
      categories: ['agent-builder'],
      providerId: 'AgentBuilder',
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema
    }));
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown agent builder tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      if (tool.validateArgs) {
        tool.validateArgs(args);
      }

      // Execute the tool
      const result = await tool.execute(args, context);
      return result;

    } catch (error) {
      console.error(`❌ [AgentBuilderProvider] Error in ${toolName}:`, error);
      return {
        content: [{
          type: 'text',
          text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`
        }],
        isError: true,
        _meta: {
          toolName,
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  /**
   * Update dependencies for all registered tools
   * This allows for dependency injection updates at runtime
   */
  public updateDependencies(
    toolRegistry?: ToolRegistry,
    agentManagementService?: any,
    userToolsService?: UserToolsService
  ): void {
    this.toolRegistry = toolRegistry;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;

    // Dependencies are now managed directly by the tools themselves

    console.log(`🔧 [AgentBuilderProvider] Updated dependencies for ${this.tools.size} tools`);
  }

  /**
   * Get available tools metadata (for dynamic tool discovery)
   */
  getAvailableTools() {
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema
    }));
  }

  // Agent builder tools don't need setup - no setup methods implemented
}
