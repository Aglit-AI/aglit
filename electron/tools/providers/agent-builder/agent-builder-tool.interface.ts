import { CallToolResult } from '../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../tool-registry.js';

/**
 * Standard interface that all agent builder tools must implement
 * This ensures consistency and allows for dynamic tool registration
 */
export interface AgentBuilderTool {
  /** Unique identifier for this tool (e.g., 'list_tool_names', 'create_agent') */
  readonly name: string;

  /** Human-readable description of what this tool does */
  readonly description: string;

  /** JSON Schema definition for the tool's input parameters */
  readonly inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  /** JSON Schema definition for the tool's output format */
  readonly outputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  /**
   * Execute the tool with the given arguments and context
   * @param args - Tool-specific arguments (should match inputSchema)
   * @param context - Tool execution context with user info, chat context, etc.
   * @returns Promise resolving to tool execution result
   */
  execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;

  /**
   * Optional method to validate arguments before execution
   * Should throw an Error with descriptive message if validation fails
   * @param args - Arguments to validate
   */
  validateArgs?(args: Record<string, any>): void;

  /**
   * Set dependencies for this tool (for dependency injection)
   * @param toolRegistry - Tool registry instance
   * @param agentManagementService - Agent management service instance
   * @param userToolsService - User tools service instance
   */
  setDependencies?(
    toolRegistry?: any,
    agentManagementService?: any,
    userToolsService?: any
  ): void;
}