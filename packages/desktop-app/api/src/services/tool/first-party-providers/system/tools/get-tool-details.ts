import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for getting detailed information about specific tools
 * Use this to understand tool capabilities for agent configuration
 */
export class GetToolDetailsTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_get_tool_details';
  }

  get name(): string {
    return 'p1_system_get_tool_details';
  }

  get description(): string {
    return 'Get detailed information about specific tools including schemas and descriptions. Use this to understand tool capabilities for agent configuration.';
  }

  get shortDescription(): string {
    return 'Get tool details and capabilities';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        toolNames: {
          type: 'array',
          description: 'Array of tool names to get details for',
          items: { type: 'string' },
        },
      },
      required: ['toolNames'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tools: {
          type: 'array',
          description: 'Detailed tool information',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Tool name' },
              description: { type: 'string', description: 'Tool description' },
              category: { type: 'string', description: 'Tool category' },
              inputSchema: { type: 'object', description: 'Input parameter schema' },
              outputSchema: { type: 'object', description: 'Output schema' },
              requiresAuth: {
                type: 'boolean',
                description: 'Whether tool requires authentication',
              },
            },
          },
        },
        requested: { type: 'number', description: 'Number of tools requested' },
        found: { type: 'number', description: 'Number of tools found' },
      },
      required: ['tools', 'requested', 'found'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolNames } = args;

      this.ensureToolsProviderService();

      if (!Array.isArray(toolNames)) {
        return this.createErrorResult('toolNames must be an array');
      }

      const toolDetails: any[] = [];
      const notFound: string[] = [];

      for (const toolName of toolNames) {
        const tool = await this.findTool(toolName);
        if (tool) {
          // Create detailed tool information (excluding execute function)
          const toolDetail = {
            name: tool.id,
            displayName: tool.displayName || tool.name,
            providerId: tool.providerId,
            description: tool.description,
            categories: tool.categories || [],
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
            requiresAuth: tool.requiresAuth || false,
          };
          toolDetails.push(toolDetail);
        } else {
          notFound.push(toolName);
        }
      }

      this.logExecution('Retrieved tool details', {
        requested: toolNames.length,
        found: toolDetails.length,
        notFound: notFound.length,
      });

      const result = {
        tools: toolDetails,
        requested: toolNames.length,
        found: toolDetails.length,
        notFound,
      };

      let message = `Retrieved details for ${toolDetails.length} out of ${toolNames.length} tools:\n\n${JSON.stringify(result, null, 2)}`;

      if (notFound.length > 0) {
        message += `\n\nTools not found: ${notFound.join(', ')}`;
      }

      return this.createSuccessResult(result, message);
    } catch (error) {
      return this.createErrorResult(`Failed to get tool details: ${error}`);
    }
  }
}
