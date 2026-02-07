/**
 * Agent Builder Tools Provider - Modular Architecture
 * Provides specialized tools for agent builders to discover, analyze, and create tools and agents
 */

import { CallToolResult, ExtendedJSONSchema, getToolSchema } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { LocalToolsProviderService } from '../../local-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import type { ToolsProviderService } from '../../tools-provider-service';
import { BaseAgentBuilderTool } from './base-agent-builder-tool';

// Import individual tool classes - BUILDER tools only (CRUD operations)
// System runtime tools (list_tools, execute_tool, execute_tools) are in SystemToolsProvider
// NOTE: EvaluationTool merged into AgentTool (get_evaluation, clear_evaluation)
import { ChatHistoryService } from '../../../chat/chat-history-service';
import { AgentTool } from './tools/agent-tool';
import { McpTool } from './tools/mcp-tool';
import { ToolTool } from './tools/tool-tool';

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
    @inject('AgentManagementService') agentManagementService?: any,
    @inject(LocalToolsProviderService) userToolsService?: LocalToolsProviderService,
    @inject(ChatHistoryService) sessionsService?: ChatHistoryService
  ) {
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;
    this.sessionsService = sessionsService;
    // Optional in lightweight/dev API boot paths where the token is not registered.
    try {
      this.evaluationService = container.resolve<any>('EvaluationStorageService');
    } catch {
      this.evaluationService = undefined;
    }

    // Register BUILDER tools only (CRUD operations for agents, tools, profiles, etc.)
    // System runtime tools (list_tools, execute_tool, execute_tools) are in SystemToolsProvider
    // NOTE: Evaluation actions merged into AgentTool (get_evaluation, clear_evaluation)
    this.registerTools([
      AgentTool, // Unified: create, update, delete, clone, import, get, list, test, get_evaluation, clear_evaluation
      McpTool, // Unified: search, integrate, list, get, create, delete, status, status_summary, oauth, reconnect
      ToolTool, // Unified: create, update, delete, clone, test, list, get, list_versions, get_metadata, rollback, metrics, open_directory
    ]);

    logger.log(`🔧 [AgentBuilderProvider] Initialized with ${this.tools.size} agent builder tools`);
  }

  private resolveToolsProviderService(): ToolsProviderService | undefined {
    if (this.toolsProviderService) {
      return this.toolsProviderService;
    }
    try {
      this.toolsProviderService = container.resolve<ToolsProviderService>('ToolsProviderService');
    } catch (error) {
      logger.warn('⚠️ [AgentBuilderProvider] Failed to resolve ToolsProviderService:', error);
    }
    return this.toolsProviderService;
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
      const spec = getToolSchema(tool.id);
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
        isReadOnly: spec?.isReadOnly,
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
        this.resolveToolsProviderService(),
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
