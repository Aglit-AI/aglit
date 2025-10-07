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
  abstract get description(): string;
  abstract get inputSchema(): ExtendedJSONSchema;

  // Optional getters with default implementations
  get outputSchema(): ExtendedJSONSchema | undefined {
    return undefined;
  }

  /**
   * Tool name defaults to the unique id. Subclasses can override as needed.
   */
  get name(): string {
    return this.id;
  }

  /**
   * Human-readable display name derived from the tool id. Subclasses can override
   * for custom branding if desired.
   */
  get displayName(): string {
    return BaseTool.formatDisplayName(this.id);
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

  private static formatDisplayName(toolId: string): string {
    if (!toolId) {
      return 'Tool';
    }

    const parts = toolId.split('_').filter(Boolean);
    if (parts.length === 0) {
      return 'Tool';
    }

    const titleCase = (value: string) =>
      value
        .split(/[-\s]+/)
        .filter(Boolean)
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');

    const GENERIC_SEGMENTS = new Set(['agent', 'builder', 'browser', 'tool', 'tools', 'system']);

    const formatAction = (actionParts: string[], providerSlug?: string) => {
      const filtered = actionParts.filter(segment => {
        const lower = segment.toLowerCase();
        if (providerSlug && lower === providerSlug.toLowerCase()) {
          return false;
        }
        return !GENERIC_SEGMENTS.has(lower);
      });

      const effectiveParts = filtered.length > 0 ? filtered : actionParts;

      return effectiveParts
        .map(segment => segment.split('-').map(titleCase).join('-'))
        .join(' ')
        .replace(/\bId\b/g, 'ID');
    };

    if (parts[0] === '1p' && parts.length >= 3) {
      const provider = titleCase(parts[1]);
      const action = formatAction(parts.slice(2), parts[1]);
      return action || provider;
    }

    if ((parts[0] === '3p' || parts[0] === '1p') && parts.length >= 2) {
      const provider = titleCase(parts[1]);
      const action = formatAction(parts.slice(2), parts[1]);
      return action || provider;
    }

    if (parts[0] === 'local' && parts.length >= 2) {
      return formatAction(parts.slice(1)) || 'Custom Tool';
    }

    return formatAction(parts) || 'Tool';
  }
}
