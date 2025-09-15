import { CallToolResult, ExtendedJSONSchema } from '../../shared/types/api.js';
import { ToolExecutionContext } from './tool-registry.js';

/**
 * Unified base interface that all tools must implement
 * This ensures consistency across all tool providers
 */
export interface BaseTool {
  /** Unique snake_case identifier (e.g., 'browse_website', 'execute_command') */
  readonly id: string;

  /** Human-readable display name (e.g., 'Browse Website', 'Execute Command') */
  readonly name: string;

  /** Human-readable description of what this tool does */
  readonly description: string;

  /** Tool category for organization */
  readonly category: string;

  /** JSON Schema definition for the tool's input parameters */
  readonly inputSchema: ExtendedJSONSchema;

  /** Optional JSON Schema definition for the tool's output format */
  readonly outputSchema?: ExtendedJSONSchema;

  /** Optional security/configuration schema */
  readonly security?: ExtendedJSONSchema;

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
}

/**
 * Abstract base class that provides common functionality for tools
 * Tools can extend this instead of implementing BaseTool directly
 */
export abstract class BaseToolImplementation implements BaseTool {
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get name(): string;
  abstract get description(): string;
  abstract get category(): string;
  abstract get inputSchema(): ExtendedJSONSchema;

  // Optional getters with default implementations
  get outputSchema(): ExtendedJSONSchema | undefined {
    return undefined;
  }

  get security(): ExtendedJSONSchema | undefined {
    return undefined;
  }

  abstract execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;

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
    console.log(`🔧 [${this.name.toUpperCase().replace(/ /g, '-')}] ${action}`, details || '');
  }
}