import { CallToolResult } from '../../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../../tool-registry.js';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool.js';

/**
 * Tool for listing all available tool names, optionally filtered by category
 * Essential for discovering what tools are available for agent configuration
 */
export class ListToolNamesTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'list_tool_names';
  }

  get name(): string {
    return 'List Tool Names';
  }

  get description(): string {
    return 'Get a list of all available tool names, optionally filtered by category. Essential for discovering what tools are available for agent configuration.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        category: {
          type: 'string',
          description: 'Optional category filter (e.g., "google", "browser", "system")'
        }
      },
      required: [] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tools: {
          type: 'array',
          description: 'List of tool names',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Tool name' },
              category: { type: 'string', description: 'Tool category' }
            }
          }
        },
        total: { type: 'number', description: 'Total number of tools' },
        category: { type: 'string', description: 'Filter category used' }
      },
      required: ['tools', 'total', 'category'] as string[]
    };
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { category } = args;

      this.ensureToolRegistry();

      // Get all tools from the registry
      const allTools = this.toolRegistry!.getAllTools();

      // Filter by category if specified
      const filteredTools = category
        ? allTools.filter(tool => tool.category === category)
        : allTools;

      // Create lightweight tool name list
      const toolNames = filteredTools.map(tool => ({
        name: tool.id,
        category: tool.category
      }));

      this.logExecution('Listed tool names', {
        total: allTools.length,
        filtered: filteredTools.length,
        category: category || 'all'
      });

      const result = {
        tools: toolNames,
        total: filteredTools.length,
        category: category || 'all'
      };

      return this.createSuccessResult(
        result,
        `Found ${filteredTools.length} tools${category ? ` in category "${category}"` : ''}:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to list tool names: ${error}`);
    }
  }
}