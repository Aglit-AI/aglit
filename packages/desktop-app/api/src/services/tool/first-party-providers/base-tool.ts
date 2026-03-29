import { CallToolResult, ExtendedJSONSchema, getToolSchema } from '@aglit-ai/types';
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
  /**
   * Tool description shown in the UI and sent to providers.
   *
   * Defaults to the generated schema description in `@aglit-ai/types` when available,
   * so tool implementations don't need to duplicate descriptions in code.
   */
  get description(): string {
    const schema = getToolSchema(this.id) as any;
    if (typeof schema?.description === 'string' && schema.description.trim().length > 0) {
      return schema.description.trim();
    }
    return 'No description provided.';
  }

  /**
   * Input schema for this tool.
   *
   * Defaults to the generated schema in `@aglit-ai/types` when available.
   */
  get inputSchema(): ExtendedJSONSchema {
    return (
      (getToolSchema(this.id)?.inputSchema as ExtendedJSONSchema | null) ?? {
        type: 'object',
        properties: {},
      }
    );
  }

  /**
   * Output schema for this tool.
   *
   * Defaults to the generated schema in `@aglit-ai/types` when available.
   */
  get outputSchema(): ExtendedJSONSchema | undefined {
    return (getToolSchema(this.id)?.outputSchema as ExtendedJSONSchema | null) ?? undefined;
  }

  // Optional getters with default implementations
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
    return getToolSchema(this.id)?.displayName ?? BaseTool.formatDisplayName(this.id);
  }

  /**
   * Default isReadOnly setting - require explicit opt-in for read-only tools
   */
  get isReadOnly(): boolean | string[] {
    const schemaAutoExecute = getToolSchema(this.id)?.isReadOnly;
    if (schemaAutoExecute !== undefined) {
      return schemaAutoExecute as boolean | string[];
    }
    return false;
  }

  abstract execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;

  /**
   * Optional method to compute preview payload metadata before tool execution.
   * Used to show users what will change (e.g., file diffs) before approval.
   * Returns previewPayload plus any additional fields to merge into the tool arguments for display.
   */
  getToolPreview?(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<Record<string, any> | null> | Record<string, any> | null;

  /**
   * Default validation that checks for required parameters
   * Tools can override this for custom validation logic
   */
  validateArgs(args: Record<string, any>): void {
    const schema = this.inputSchema;
    if (!schema.required) return;

    for (const requiredField of schema.required) {
      if (
        args[requiredField] === undefined ||
        args[requiredField] === null ||
        args[requiredField] === ''
      ) {
        throw new Error(`${requiredField} parameter is required`);
      }
    }
  }

  /**
   * Helper method to create successful tool result
   * @param data - The result data
   * @param messageOrWindowId - Either a message string (legacy) or windowId for stream correlation
   * @param message - Optional message if second arg is windowId
   *
   * NOTE: For proper live stream correlation, provide windowId as second argument.
   * System tools should use 'system'. If debugging live stream issues, ensure windowId is set.
   */
  protected createSuccessResult(
    data: any,
    messageOrWindowId?: string,
    message?: string
  ): CallToolResult {
    // Determine if second arg is windowId or message based on whether third arg exists
    const hasWindowId = message !== undefined;
    const windowId = hasWindowId ? messageOrWindowId : undefined;
    const resultMessage = hasWindowId ? message : messageOrWindowId;
    const sanitizedData = this.stripOperationField(data);

    return {
      content: [
        {
          type: 'text',
          text:
            resultMessage ||
            `Tool execution successful:\n\n${JSON.stringify(sanitizedData, null, 2)}`,
        },
      ],
      isError: false,
      _meta: {
        ...(windowId && { windowId }),
        toolName: this.name,
        result: sanitizedData,
      },
    };
  }

  /**
   * Helper method to create error tool result
   * @param error - Error message or Error object
   * @param meta - Optional metadata. For live stream correlation, include windowId.
   *               System tools should use { windowId: 'system' }.
   *
   * NOTE: If debugging live stream issues, ensure windowId is set in meta.
   */
  protected createErrorResult(error: string | Error, meta?: Record<string, any>): CallToolResult {
    const errorMessage = error instanceof Error ? error.message : error;
    return {
      content: [
        {
          type: 'text',
          text: errorMessage,
        },
      ],
      isError: true,
      _meta: {
        toolName: this.name,
        error: errorMessage,
        ...(meta || {}),
      },
    };
  }

  /**
   * Helper method to log tool execution with consistent formatting
   */
  protected logExecution(action: string, details?: any): void {
    console.log(`🔧 [${this.name.toUpperCase().replace(/ /g, '-')}] ${action}`, details || '');
  }

  protected stripOperationField<T>(data: T): T {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return data;
    }
    const { operation, ...rest } = data as Record<string, unknown>;
    return rest as T;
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

    if (parts[0] === 'p1' && parts.length >= 3) {
      const provider = titleCase(parts[1]);
      const action = formatAction(parts.slice(2), parts[1]);
      return action || provider;
    }

    if ((parts[0] === 'p3' || parts[0] === 'p1') && parts.length >= 2) {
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
