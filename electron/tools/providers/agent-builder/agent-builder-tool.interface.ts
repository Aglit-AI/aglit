import { CallToolResult, ExtendedJSONSchema } from '../../../../shared/types/api.js';
import { BaseTool } from '../../base-tool.interface.js';
import { ToolExecutionContext } from '../../tool-registry.js';

/**
 * Agent builder-specific tool interface that extends the unified BaseTool
 * Adds agent-specific context and dependency injection
 */
export interface AgentBuilderTool extends BaseTool {
  /** JSON Schema definition for the tool's output format */
  readonly outputSchema: ExtendedJSONSchema;

  /**
   * Execute the tool with the given arguments and context
   * @param args - Tool-specific arguments (should match inputSchema)
   * @param context - Tool execution context with user info, chat context, etc.
   * @returns Promise resolving to tool execution result
   */
  execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;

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