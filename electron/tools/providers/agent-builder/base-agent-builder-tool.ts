import { CallToolResult } from '../../../../shared/types/api.js';
import { ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { AgentBuilderTool } from './agent-builder-tool.interface.js';

/**
 * Base class that provides common functionality for agent builder tools
 * Tools can extend this instead of implementing AgentBuilderTool directly
 */
export abstract class BaseAgentBuilderTool implements AgentBuilderTool {
  // Abstract getters that each tool must implement
  abstract get name(): string;
  abstract get description(): string;
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  abstract get outputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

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
   * Default validation that checks for required parameters
   * Tools can override this for custom validation logic
   */
  validateArgs(args: Record<string, any>): void {
    const schema = this.inputSchema;
    if (!schema.required) return;

    for (const requiredField of schema.required) {
      if (args[requiredField] === undefined || args[requiredField] === null || args[requiredField] === '') {
        throw new Error(`${requiredField} parameter is required`);
      }
    }
  }

  /**
   * Helper method to create successful tool result
   */
  protected createSuccessResult(data: any, message?: string): CallToolResult {
    return {
      content: [{
        type: 'text',
        text: message || `Tool execution successful:\n\n${JSON.stringify(data, null, 2)}`
      }],
      isError: false,
      _meta: {
        toolName: this.name,
        result: data
      }
    };
  }

  /**
   * Helper method to create error tool result
   */
  protected createErrorResult(error: string | Error, meta?: any): CallToolResult {
    const errorMessage = error instanceof Error ? error.message : error;
    return {
      content: [{
        type: 'text',
        text: errorMessage
      }],
      isError: true,
      _meta: {
        toolName: this.name,
        error: errorMessage,
        ...meta
      }
    };
  }

  /**
   * Helper method to log tool execution with consistent formatting
   */
  protected logExecution(action: string, details?: any): void {
    console.log(`🔧 [${this.name.toUpperCase().replace(/_/g, '-')}] ${action}`, details || '');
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