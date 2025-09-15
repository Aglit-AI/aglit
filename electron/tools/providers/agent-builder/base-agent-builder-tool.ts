import { CallToolResult, ExtendedJSONSchema } from '../../../../shared/types/api.js';
import { BaseToolImplementation } from '../../base-tool.interface.js';
import { ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { AgentBuilderTool } from './agent-builder-tool.interface.js';

/**
 * Base class that provides common functionality for agent builder tools
 * Tools can extend this instead of implementing AgentBuilderTool directly
 */
export abstract class BaseAgentBuilderTool extends BaseToolImplementation implements AgentBuilderTool {
  // Abstract getters that each tool must implement (id, name, description from BaseToolImplementation)
  abstract get id(): string;
  abstract get name(): string;
  abstract get description(): string;

  // Category is always 'agent-builder' for agent builder tools
  get category(): string {
    return 'agent-builder';
  }

  abstract get outputSchema(): ExtendedJSONSchema;

  abstract execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;

  // Dependencies available to all agent builder tools
  protected toolRegistry?: ToolRegistry;
  protected agentManagementService?: any;
  protected userToolsService?: any;

  /**
   * Initialize dependencies for this tool
   */
  public setDependencies(
    toolRegistry?: ToolRegistry,
    agentManagementService?: any,
    userToolsService?: any
  ): void {
    this.toolRegistry = toolRegistry;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;
  }


  /**
   * Helper method to convert string to PascalCase
   */
  protected toPascalCase(str: string): string {
    return str.replace(/(?:^|_)([a-z])/g, (_, char) => char.toUpperCase()).replace(/_/g, '');
  }

  /**
   * Helper method to validate tool registry is available
   */
  protected ensureToolRegistry(): void {
    if (!this.toolRegistry) {
      throw new Error('Tool registry not available');
    }
  }

  /**
   * Helper method to validate agent management service is available
   */
  protected ensureAgentManagementService(): void {
    if (!this.agentManagementService) {
      throw new Error('Agent management service not available');
    }
  }
}