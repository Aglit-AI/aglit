import { CallToolResult } from '@aglit-ai/types';
import { ProviderTool, ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for listing all available shell script tools, optionally filtered by category
 * Only shows script-based tools (filters out browser automation tools)
 */
export class ListShellScriptToolsTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_list_shell_script_tools';
  }

  get name(): string {
    return '1p_agent_builder_list_shell_script_tools';
  }

  get description(): string {
    return 'Get a list of all available shell script tool names, optionally filtered by category. Only shows script-based tools (not browser automation tools).';
  }

  get shortDescription(): string {
    return 'List all available shell script tool names';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        category: {
          type: 'string',
          description: 'Optional category filter (e.g., "shell", "api", "automation")',
        },
      },
      required: [] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tools: {
          type: 'array',
          description: 'List of shell script tool names',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Tool name' },
              category: { type: 'string', description: 'Tool category' },
            },
          },
        },
        total: { type: 'number', description: 'Total number of shell script tools' },
        category: { type: 'string', description: 'Filter category used' },
      },
      required: ['tools', 'total', 'category'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { category } = args;

      this.ensureToolsProviderService();

      // Get all tools from the provider service
      const allTools = await this.toolsProviderService!.getAllProviderTools();

      // Filter to only script-based tools
      let scriptTools = allTools;

      // If we have access to user tools service, filter by type
      if (this.userToolsService && typeof this.userToolsService.getCustomTools === 'function') {
        try {
          const customTools = await this.userToolsService.getCustomTools('default-user');
          const scriptToolIds = new Set(
            customTools
              .filter((tool: any) => tool?.tool?.type === 'script')
              .map((tool: any) => tool.id)
          );

          // Only include tools that are either:
          // 1. Not custom tools (built-in tools)
          // 2. Custom tools with type === 'script'
          scriptTools = allTools.filter((tool: ProviderTool) => {
            const isCustomTool = tool.providerId === 'local-tools';
            if (isCustomTool) {
              return scriptToolIds.has(tool.id);
            }
            // Include built-in tools that aren't browser automation related
            return !tool.categories?.some((cat: string) =>
              ['Browser', 'Terminal', 'Desktop'].includes(cat)
            );
          });
        } catch (error) {
          console.warn('[ListShellScriptToolsTool] Could not filter by tool type:', error);
        }
      }

      // Filter by category if specified
      const filteredTools = category
        ? scriptTools.filter((tool: ProviderTool) => tool.categories?.includes(category))
        : scriptTools;

      // Create lightweight tool name list
      const toolNames = filteredTools.map((tool: ProviderTool) => ({
        name: tool.id,
        categories: tool.categories || [],
      }));

      this.logExecution('Listed shell script tool names', {
        total: allTools.length,
        scriptTools: scriptTools.length,
        filtered: filteredTools.length,
        customTools: filteredTools.filter((tool: ProviderTool) => tool.providerId === 'local-tools')
          .length,
        category: category || 'all',
      });

      const result = {
        tools: toolNames,
        total: filteredTools.length,
        category: category || 'all',
      };

      return this.createSuccessResult(
        result,
        `Found ${filteredTools.length} shell script tools${category ? ` in category "${category}"` : ''}:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to list shell script tool names: ${error}`);
    }
  }
}
