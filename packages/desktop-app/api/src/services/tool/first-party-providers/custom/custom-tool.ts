/**
 * Custom Tool - Unified interface for custom tool discovery and execution
 *
 * This tool provides:
 * - Auto-generated descriptions of all custom tools
 * - Routing to any custom tool by name
 * - Schema introspection for specific tools
 */

import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../tool-provider-types';
import { LocalToolsProviderService, CustomToolApiModel } from '../../local-tools-provider-service';
import { ToolMetricsService, ToolMetricsSummary } from '../../tool-metrics-service';

export const CUSTOM_TOOL_ID = 'p1_custom';

type Action = 'describe' | 'invoke' | 'get_schema';

interface ParameterInfo {
  name: string;
  type: string;
  description?: string;
  required: boolean;
  enum?: string[];
}

interface ToolDescription {
  id: string;
  name: string;
  description: string;
  categories?: string[];
  actions?: string[];
  parameters?: ParameterInfo[];
  sampleUtterances?: string[];
  inputSchema?: Record<string, any>;
  outputSchema?: Record<string, any>;
}

export class CustomTool {
  id = CUSTOM_TOOL_ID;
  name = 'p1_custom';
  displayName = 'Custom Tool';
  description = 'Unified interface for executing any custom tool with auto-generated descriptions.';
  categories = ['System'];
  autoExecute = false;

  inputSchema = {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['describe', 'invoke', 'get_schema'],
        description: 'Action to perform',
      },
      x_aglit_tool_name: {
        type: 'string',
        description: 'Tool ID for invoke/get_schema actions',
      },
      payload: {
        type: 'object',
        description: 'Arguments to pass to the tool (for invoke action)',
      },
      category: {
        type: 'string',
        description: 'Filter tools by category (for describe action)',
      },
      search: {
        type: 'string',
        description: 'Search tools by name or description (for describe action)',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of tools to return (default: 15, for describe action)',
      },
      offset: {
        type: 'number',
        description: 'Number of tools to skip for pagination (default: 0, for describe action)',
      },
      verbose: {
        type: 'boolean',
        description: 'Include full schemas in describe output',
      },
    },
    required: ['action'],
  };

  outputSchema = {
    type: 'object',
    properties: {
      success: { type: 'boolean' },
      action: { type: 'string' },
    },
  };

  constructor(
    private localToolsProviderService: LocalToolsProviderService,
    private toolMetricsService: ToolMetricsService
  ) {}

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    console.log('[CustomTool] execute called with args:', JSON.stringify(args));
    const action = args.action as Action;

    if (!action) {
      console.log('[CustomTool] No action provided');
      return this.errorResult('action is required');
    }
    console.log('[CustomTool] Action:', action);

    switch (action) {
      case 'describe':
        return this.handleDescribe(args);
      case 'invoke':
        return this.handleInvoke(args, context);
      case 'get_schema':
        return this.handleGetSchema(args);
      default:
        return this.errorResult(`Unknown action: ${action}`);
    }
  }

  /**
   * Handle describe action - returns descriptions of custom tools with pagination
   * Tools are sorted by most recently used first (based on lastInvocation from metrics)
   * Default limit is 10 to keep payload minimal for LLM context
   */
  private async handleDescribe(args: Record<string, any>): Promise<CallToolResult> {
    const category = args.category as string | undefined;
    const search = args.search as string | undefined;
    const limit = Math.min(Math.max((args.limit as number) || 10, 1), 100);
    const offset = Math.max((args.offset as number) || 0, 0);
    // verbose is false by default - only include full schemas when explicitly requested
    const verbose = args.verbose === true;

    try {
      const customTools = await this.localToolsProviderService.getCustomTools();
      const metrics = await this.toolMetricsService.getAllMetrics();

      // Build a map of toolId -> lastInvocation for sorting
      const metricsMap = new Map<string, number>();
      for (const metric of metrics) {
        if (metric.lastInvocation !== null) {
          metricsMap.set(metric.toolId, metric.lastInvocation);
        }
      }

      // Filter by category if specified
      let filteredTools = customTools;
      if (category) {
        const normalizedCategory = category.toLowerCase();
        filteredTools = customTools.filter(tool =>
          tool.tool.categories?.some(
            c => c.toLowerCase() === normalizedCategory
          )
        );
      }

      // Filter by search term if specified (searches name and description)
      if (search) {
        const searchLower = search.toLowerCase();
        filteredTools = filteredTools.filter(tool => {
          const name = (tool.tool.name || '').toLowerCase();
          const description = (tool.tool.description || '').toLowerCase();
          return name.includes(searchLower) || description.includes(searchLower);
        });
      }

      // Sort by most recently used first (tools with metrics first, then by lastInvocation desc)
      filteredTools.sort((a, b) => {
        const aLast = metricsMap.get(a.id) ?? 0;
        const bLast = metricsMap.get(b.id) ?? 0;
        return bLast - aLast; // Descending order (most recent first)
      });

      // Track total before pagination
      const totalCount = filteredTools.length;

      // Apply pagination
      const paginatedTools = filteredTools.slice(offset, offset + limit);

      // Build tool descriptions (compact format for pagination)
      const toolDescriptions: ToolDescription[] = paginatedTools.map(tool =>
        this.buildToolDescription(tool, verbose)
      );

      const hasMore = offset + limit < totalCount;

      // Generate human-readable description with pagination info
      const description = this.generateDescriptionText(toolDescriptions, {
        totalCount,
        limit,
        offset,
        hasMore,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                action: 'describe',
                success: true,
                description,
                tools: toolDescriptions,
                totalCount,
                limit,
                offset,
                hasMore,
              },
              null,
              2
            ),
          },
        ],
        isError: false,
      };
    } catch (error: any) {
      return this.errorResult(`Failed to describe tools: ${error.message}`);
    }
  }

  /**
   * Handle invoke action - executes a custom tool by name
   */
  private async handleInvoke(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const toolName = args.x_aglit_tool_name as string;
    const payload = (args.payload as Record<string, any>) || {};

    console.log('[CustomTool] handleInvoke called with:', { toolName, payload });

    if (!toolName) {
      return this.errorResult('x_aglit_tool_name is required for invoke action');
    }

    try {
      console.log('[CustomTool] Calling localToolsProviderService.executeTool...');
      // Execute the custom tool through LocalToolsProviderService
      const result = await this.localToolsProviderService.executeTool(
        'custom',
        toolName,
        payload,
        context
      );
      console.log('[CustomTool] executeTool returned:', { isError: result.isError, hasContent: !!result.content });

      // Wrap the result with our action metadata
      const contentArray = Array.isArray(result.content) ? result.content : [];
      const resultContent = contentArray[0] as { type: string; text?: string } | undefined;
      const resultText =
        resultContent?.type === 'text' && resultContent.text
          ? resultContent.text
          : JSON.stringify(result);

      let parsedResult: any;
      try {
        parsedResult = JSON.parse(resultText);
      } catch {
        parsedResult = resultText;
      }

      const invokeOutput: Record<string, unknown> = {
        action: 'invoke',
        success: !result.isError,
        toolId: toolName,
        result: parsedResult,
      };
      if (result.isError) {
        invokeOutput.error = resultText;
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(invokeOutput, null, 2),
          },
        ],
        isError: result.isError,
        _meta: result._meta,
      };
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                action: 'invoke',
                success: false,
                toolId: toolName,
                error: error.message,
              },
              null,
              2
            ),
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle get_schema action - returns full schema for a specific tool
   */
  private async handleGetSchema(args: Record<string, any>): Promise<CallToolResult> {
    const toolName = args.x_aglit_tool_name as string;

    if (!toolName) {
      return this.errorResult('x_aglit_tool_name is required for get_schema action');
    }

    try {
      const tool = await this.localToolsProviderService.getCustomTool(toolName);

      if (!tool) {
        return this.errorResult(`Tool not found: ${toolName}`);
      }

      const sampleUtterances = Array.isArray(tool.tool.sampleUtterances)
        ? tool.tool.sampleUtterances.map(u =>
            typeof u === 'string' ? u : (u as any).utterance || String(u)
          )
        : [];

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                action: 'get_schema',
                success: true,
                toolId: tool.id,
                name: tool.tool.name,
                description: tool.tool.description,
                inputSchema: tool.tool.inputSchema,
                outputSchema: tool.tool.outputSchema,
                sampleUtterances,
              },
              null,
              2
            ),
          },
        ],
        isError: false,
      };
    } catch (error: any) {
      return this.errorResult(`Failed to get schema: ${error.message}`);
    }
  }

  /**
   * Build a compact tool description object from a CustomToolApiModel
   * Keeps output small to stay under response size limits
   */
  private buildToolDescription(
    tool: CustomToolApiModel,
    verbose?: boolean
  ): ToolDescription {
    // Truncate description to first sentence or 100 chars
    const rawDesc = this.sanitizeText(tool.tool.description || '');
    const firstSentence = rawDesc.split(/[.!?]\s/)[0];
    const truncatedDesc = firstSentence.length > 100
      ? firstSentence.substring(0, 100) + '...'
      : firstSentence;

    const description: ToolDescription = {
      id: tool.id,
      name: this.sanitizeText(tool.tool.name || ''),
      description: truncatedDesc,
    };

    // Only include categories if verbose
    if (verbose && tool.tool.categories?.length) {
      description.categories = tool.tool.categories;
    }

    // Extract actions from input schema (compact: just the enum values)
    const inputSchema = tool.tool.inputSchema as Record<string, any> | undefined;
    if (inputSchema?.properties?.action?.enum) {
      description.actions = inputSchema.properties.action.enum;
    }

    // Only include parameters in verbose mode (use get_schema for full details)
    if (verbose && inputSchema) {
      description.parameters = this.extractParameters(inputSchema);
    }

    // Skip sample utterances in compact mode
    if (verbose && Array.isArray(tool.tool.sampleUtterances)) {
      description.sampleUtterances = tool.tool.sampleUtterances
        .slice(0, 3)
        .map(u => typeof u === 'string' ? u : (u as any).utterance || String(u));
    }

    // Add full schemas only if verbose
    if (verbose) {
      description.inputSchema = tool.tool.inputSchema as Record<string, any>;
      description.outputSchema = tool.tool.outputSchema as Record<string, any>;
    }

    return description;
  }

  /**
   * Extract parameter information from a JSON schema
   */
  private extractParameters(schema: Record<string, any>): ParameterInfo[] {
    const parameters: ParameterInfo[] = [];
    const properties = schema.properties || {};
    const required = new Set(schema.required || []);

    for (const [name, prop] of Object.entries(properties)) {
      const propSchema = prop as Record<string, any>;
      const param: ParameterInfo = {
        name,
        type: this.resolveType(propSchema),
        required: required.has(name),
      };

      if (propSchema.description) {
        param.description = propSchema.description;
      }

      if (propSchema.enum) {
        param.enum = propSchema.enum;
      }

      parameters.push(param);
    }

    return parameters;
  }

  /**
   * Resolve a human-readable type from a JSON schema property
   */
  private resolveType(prop: Record<string, any>): string {
    if (prop.type) {
      if (prop.type === 'array' && prop.items) {
        const itemType = this.resolveType(prop.items);
        return `${itemType}[]`;
      }
      return prop.type;
    }
    if (prop.oneOf || prop.anyOf) {
      return 'union';
    }
    if (prop.$ref) {
      return 'object';
    }
    return 'any';
  }

  /**
   * Sanitize text to remove control characters that would break JSON
   */
  private sanitizeText(text: string): string {
    // Remove control characters except \t, \n, \r which are valid in JSON strings
    return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  }

  /**
   * Generate a compact human-readable description of tools
   */
  private generateDescriptionText(
    tools: ToolDescription[],
    pagination?: { totalCount: number; limit: number; offset: number; hasMore: boolean }
  ): string {
    if (tools.length === 0) {
      return 'No custom tools available.';
    }

    const lines: string[] = [];

    // Simple header with pagination
    if (pagination) {
      lines.push(`Custom Tools (${pagination.offset + 1}-${pagination.offset + tools.length} of ${pagination.totalCount}):`);
      if (pagination.hasMore) {
        lines.push(`Use offset=${pagination.offset + pagination.limit} for more.`);
      }
    } else {
      lines.push(`Custom Tools (${tools.length}):`);
    }

    lines.push('');

    // Compact list: id - description [actions]
    for (const tool of tools) {
      const actions = tool.actions?.length ? ` [${tool.actions.join(', ')}]` : '';
      lines.push(`• ${tool.id}: ${tool.description}${actions}`);
    }

    lines.push('');
    lines.push('Use get_schema for full params. Invoke: { action: "invoke", x_aglit_tool_name: "<id>", payload: {...} }');

    return lines.join('\n');
  }

  /**
   * Create an error result
   */
  private errorResult(message: string): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              success: false,
              error: message,
            },
            null,
            2
          ),
        },
      ],
      isError: true,
    };
  }
}
