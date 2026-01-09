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

  constructor(private localToolsProviderService: LocalToolsProviderService) {}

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
   * Handle describe action - returns descriptions of all custom tools
   */
  private async handleDescribe(args: Record<string, any>): Promise<CallToolResult> {
    const category = args.category as string | undefined;
    const verbose = args.verbose as boolean | undefined;

    try {
      const customTools = await this.localToolsProviderService.getCustomTools();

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

      // Build tool descriptions
      const toolDescriptions: ToolDescription[] = filteredTools.map(tool =>
        this.buildToolDescription(tool, verbose)
      );

      // Generate human-readable description
      const description = this.generateDescriptionText(toolDescriptions);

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
                totalCount: toolDescriptions.length,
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
   * Build a tool description object from a CustomToolApiModel
   */
  private buildToolDescription(
    tool: CustomToolApiModel,
    verbose?: boolean
  ): ToolDescription {
    const description: ToolDescription = {
      id: tool.id,
      name: tool.tool.name,
      description: tool.tool.description || '',
      categories: tool.tool.categories || [],
    };

    // Extract parameters and actions from input schema
    const inputSchema = tool.tool.inputSchema as Record<string, any> | undefined;
    if (inputSchema) {
      // Extract actions if present
      if (inputSchema.properties?.action?.enum) {
        description.actions = inputSchema.properties.action.enum;
      }

      // Always extract parameters for LLM to understand how to invoke
      description.parameters = this.extractParameters(inputSchema);
    }

    // Add sample utterances
    if (Array.isArray(tool.tool.sampleUtterances)) {
      description.sampleUtterances = tool.tool.sampleUtterances.map(u =>
        typeof u === 'string' ? u : (u as any).utterance || String(u)
      );
    }

    // Add full schemas if verbose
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
   * Generate a human-readable description of all tools
   */
  private generateDescriptionText(tools: ToolDescription[]): string {
    if (tools.length === 0) {
      return 'No custom tools available.';
    }

    const lines: string[] = [
      `# Available Custom Tools (${tools.length} total)`,
      '',
      'To invoke a tool, use: `{ "action": "invoke", "x_aglit_tool_name": "<tool_id>", "payload": { ... } }`',
      '',
    ];

    // Group by category
    const byCategory = new Map<string, ToolDescription[]>();
    for (const tool of tools) {
      const categories = tool.categories?.length ? tool.categories : ['Uncategorized'];
      for (const category of categories) {
        if (!byCategory.has(category)) {
          byCategory.set(category, []);
        }
        byCategory.get(category)!.push(tool);
      }
    }

    // Generate description by category
    for (const [category, categoryTools] of byCategory) {
      lines.push(`## ${category}`);
      lines.push('');

      for (const tool of categoryTools) {
        lines.push(`### ${tool.name} (\`${tool.id}\`)`);
        if (tool.description) {
          // Truncate long descriptions
          const desc =
            tool.description.length > 300
              ? tool.description.substring(0, 300) + '...'
              : tool.description;
          lines.push(desc);
        }

        if (tool.actions?.length) {
          lines.push(`**Actions:** \`${tool.actions.join('`, `')}\``);
        }

        // Always show parameters so LLM knows how to invoke
        if (tool.parameters?.length) {
          lines.push('**Parameters:**');
          for (const param of tool.parameters) {
            const reqMarker = param.required ? ' (required)' : '';
            const enumInfo = param.enum ? ` [${param.enum.join(', ')}]` : '';
            const descInfo = param.description ? ` - ${param.description}` : '';
            lines.push(`- \`${param.name}\`: ${param.type}${enumInfo}${reqMarker}${descInfo}`);
          }
        }

        if (tool.sampleUtterances?.length) {
          const samples = tool.sampleUtterances.slice(0, 3);
          lines.push(`**Examples:** "${samples.join('", "')}"`);
        }

        lines.push('');
      }
    }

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
