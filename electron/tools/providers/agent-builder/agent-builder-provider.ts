/**
 * Agent Builder Tools Provider - Modular Architecture
 * Provides specialized tools for agent builders to discover, analyze, and create tools and agents
 */

import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { UserToolsService } from '../../../routers/services/user-tools-service.js';
import { AgentBuilderTool } from './agent-builder-tool.interface.js';

// Import individual tool classes
import { ListToolNamesTool } from './tools/list-tool-names.js';
import { GetToolDetailsTool } from './tools/get-tool-details.js';
import { ExecuteToolTool } from './tools/execute-tool.js';
import { CreateAgentTool } from './tools/create-agent.js';
import { UpdateAgentTool } from './tools/update-agent.js';
import { ListAgentsTool } from './tools/list-agents.js';
import { GetAgentTool } from './tools/get-agent.js';
import { CreateToolTool } from './tools/create-tool.js';

export class AgentBuilderProvider implements ToolProvider {
  name = 'AgentBuilder';
  requiresAuth = false;
  private tools: Map<string, AgentBuilderTool> = new Map();

  // Dependencies
  private toolRegistry?: ToolRegistry;
  private agentManagementService?: any;
  private userToolsService?: UserToolsService;

  constructor(toolRegistry?: ToolRegistry, agentManagementService?: any, userToolsService?: UserToolsService) {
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
      CreateToolTool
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

        // Validate that tool implements the AgentBuilderTool interface properly
        if (!tool.name || !tool.description || !tool.inputSchema || !tool.outputSchema || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} does not implement AgentBuilderTool interface properly. Missing: ${[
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

        this.tools.set(tool.name, tool);
        console.log(`✅ [AgentBuilderProvider] Registered tool: ${tool.name}`);
      } catch (error) {
        console.error(`❌ [AgentBuilderProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  getTools(): Tool[] {
    return Array.from(this.tools.values()).map(tool => ({
      id: tool.name,
      name: tool.name.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' '),
      description: tool.description,
      category: 'agent-builder',
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      providerId: this.name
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
      tool.validateArgs?.(args);

      // Execute the tool
      return await tool.execute(args, context);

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

    // Update dependencies for all tools
    for (const tool of this.tools.values()) {
      if (typeof tool.setDependencies === 'function') {
        tool.setDependencies(this.toolRegistry, this.agentManagementService, this.userToolsService);
      }
    }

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