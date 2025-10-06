import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../tool-provider-types';

/**
 * Abstract base class that provides common functionality for tools
 * All tools should extend this class for consistent behavior
 */
export abstract class BaseTool {
  constructor() {
    // Base constructor - can be overridden by subclasses
  }

  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get name(): string;
  abstract get description(): string;
  abstract get inputSchema(): ExtendedJSONSchema;

  // Optional getters with default implementations
  get outputSchema(): ExtendedJSONSchema | undefined {
    return undefined;
  }

  /**
   * Default autoExecute setting - read tools should be true, write tools should override to false
   */
  get autoExecute(): boolean {
    return true; // Default to true for read operations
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
