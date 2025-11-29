/**
 * Agent Builder Tools Provider - Modular Architecture
 * Provides specialized tools for agent builders to discover, analyze, and create tools and agents
 */

import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { delay, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { LocalToolsProviderService } from '../../local-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { ToolsProviderService } from '../../tools-provider-service';
import { BaseAgentBuilderTool } from './base-agent-builder-tool';

// Import individual tool classes
import { ChatHistoryService } from '../../../chat/chat-history-service';
import { ClearEvaluationTool } from './tools/clear-evaluation';
import { CloneAgentTool } from './tools/clone-agent';
import { CreateAgentTool } from './tools/create-agent';
import { CreateAppToolTool } from './tools/create-app-tool';
import { CreateBrowserToolTool } from './tools/create-browser-tool';
import { CreateShellScriptToolTool } from './tools/create-shell-script-tool';
import { CreateToolTool } from './tools/create-tool';
import { ExecuteToolTool } from './tools/execute-tool';
import { GetAgentTool } from './tools/get-agent';
import { GetEvaluationTool } from './tools/get-evaluation';
import { GetToolDetailsTool } from './tools/get-tool-details';
import { IntegrateWithMcpTool } from './tools/integrate-with-mcp';
import { ListAgentsTool } from './tools/list-agents';
import { ListAppToolsTool } from './tools/list-app-tools';
import { ListBrowserToolsTool } from './tools/list-browser-tools';
import { ListShellScriptToolsTool } from './tools/list-shell-script-tools';
import { ListToolNamesTool } from './tools/list-tool-names';
import { SearchMcpServersTool } from './tools/search-mcp-servers';
import { SubmitEvaluationTool } from './tools/submit-evaluation';
import { TestAgentTool } from './tools/test-agent';
import { TestToolTool } from './tools/test-tool';
import { UpdateAgentTool } from './tools/update-agent';
import { UpdateAppToolTool } from './tools/update-app-tool';
import { UpdateBrowserToolTool } from './tools/update-browser-tool';
import { UpdateShellScriptToolTool } from './tools/update-shell-script-tool';
import { UpdateToolTool } from './tools/update-tool';
import { ViewSessionTool } from './tools/view-session';

const ensureObjectSchema = (
  schema?: ExtendedJSONSchema
): ExtendedJSONSchema & { type: 'object' } => {
  const normalized: ExtendedJSONSchema = {
    ...(schema ?? {}),
    type: 'object',
  };

  if (!normalized.properties) {
    normalized.properties = {};
  }

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

@singleton()
export class AgentBuilderProvider {
  name = 'AgentBuilder';
  requiresAuth = false;
  private tools: Map<string, BaseAgentBuilderTool> = new Map();

  // Dependencies
  private toolsProviderService?: ToolsProviderService;
  private agentManagementService?: any;
  private userToolsService?: LocalToolsProviderService;
  private evaluationService?: any;
  private sessionsService?: ChatHistoryService;

  constructor(
    @inject(delay(() => ToolsProviderService)) toolsProviderService?: ToolsProviderService,
    @inject('AgentManagementService') agentManagementService?: any,
    @inject(delay(() => LocalToolsProviderService)) userToolsService?: LocalToolsProviderService,
    @inject('EvaluationStorageService') evaluationService?: any,
    @inject(delay(() => ChatHistoryService)) sessionsService?: ChatHistoryService
  ) {
    this.toolsProviderService = toolsProviderService;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;
    this.evaluationService = evaluationService;
    this.sessionsService = sessionsService;

    // Register all agent builder tools dynamically
    this.registerTools([
      ListToolNamesTool,
      GetToolDetailsTool,
      ExecuteToolTool,
      CreateAgentTool,
      CloneAgentTool,
      UpdateAgentTool,
      ListAgentsTool,
      GetAgentTool,
      CreateToolTool,
      UpdateToolTool,
      TestToolTool,
      TestAgentTool,
      ViewSessionTool,
      IntegrateWithMcpTool,
      SearchMcpServersTool,
      SubmitEvaluationTool,
      GetEvaluationTool,
      ClearEvaluationTool,
      // Shell script specific tools
      CreateShellScriptToolTool,
      UpdateShellScriptToolTool,
      ListShellScriptToolsTool,
      // Browser automation specific tools
      CreateBrowserToolTool,
      UpdateBrowserToolTool,
      ListBrowserToolsTool,
      // App automation specific tools
      CreateAppToolTool,
      UpdateAppToolTool,
      ListAppToolsTool,
    ]);

    logger.log(`🔧 [AgentBuilderProvider] Initialized with ${this.tools.size} agent builder tools`);
  }

  /**
   * Register agent builder tools dynamically from tool classes
   */
  private registerTools(toolClasses: Array<new () => BaseAgentBuilderTool>) {
    for (const ToolClass of toolClasses) {
      try {
        const tool = new ToolClass();

        // Validate that tool implements the Tool interface properly
        if (
          !tool.name ||
          !tool.description ||
          !tool.inputSchema ||
          !tool.outputSchema ||
          typeof tool.execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement Tool interface properly. Missing: ${[
              !tool.name && 'name',
              !tool.description && 'description',
              !tool.inputSchema && 'inputSchema',
              !tool.outputSchema && 'outputSchema',
              typeof tool.execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        // Set dependencies for the tool
        tool.setDependencies?.(
          this.toolsProviderService,
          this.agentManagementService,
          this.userToolsService,
          this.evaluationService,
          this.sessionsService
        );

        // Register by both ID and name for compatibility
        this.tools.set(tool.id, tool);
        this.tools.set(tool.name, tool);
        // logger.log(`✅ [AgentBuilderProvider] Registered tool: ${tool.name} (${tool.id})`);
      } catch (error) {
        console.error(
          `❌ [AgentBuilderProvider] Failed to register tool ${ToolClass.name}:`,
          error
        );
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  getTools(): ProviderTool[] {
    const uniqueTools = Array.from(new Set(this.tools.values()));

    return uniqueTools.map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          tool.description.length > 100
            ? tool.description.substring(0, 97) + '...'
            : tool.description,
        categories: ['System'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: false,
        inputSchema: ensureObjectSchema(tool.inputSchema),
        outputSchema: tool.outputSchema ? ensureObjectSchema(tool.outputSchema) : undefined,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown agent builder tool: ${toolName}`);
      }

      // Ensure dependencies are set (in case delayed injection resolved after construction)
      tool.setDependencies?.(
        this.toolsProviderService,
        this.agentManagementService,
        this.userToolsService,
        this.evaluationService
      );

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
        content: [
          {
            type: 'text',
            text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          toolName,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  /**
   * Update dependencies for all registered tools
   * This allows for dependency injection updates at runtime
   */
  public updateDependencies(
    toolsProviderService?: ToolsProviderService,
    agentManagementService?: any,
    userToolsService?: LocalToolsProviderService,
    evaluationService?: any,
    sessionsService?: ChatHistoryService
  ): void {
    this.toolsProviderService = toolsProviderService;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;
    this.evaluationService = evaluationService;
    this.sessionsService = sessionsService;

    for (const tool of this.tools.values()) {
      if (typeof tool.setDependencies === 'function') {
        tool.setDependencies(
          this.toolsProviderService,
          this.agentManagementService,
          this.userToolsService,
          this.evaluationService,
          this.sessionsService
        );
      }
    }

    logger.log(`🔧 [AgentBuilderProvider] Updated dependencies for ${this.tools.size} tools`);
  }

  /**
   * Get available tools metadata (for dynamic tool discovery)
   */
  getAvailableTools() {
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
    }));
  }

  // Agent builder tools don't need setup - no setup methods implemented
}
