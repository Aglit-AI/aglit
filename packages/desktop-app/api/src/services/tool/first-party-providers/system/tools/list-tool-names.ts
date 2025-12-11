import { ALWAYS_ENABLED_TOOL_IDS, CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { enforceReasonRequirementOnSchema } from '../../../../../utils/tool-reason-schema';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Provider enum with descriptions for filtering tools by provider
 */
const PROVIDER_DEFINITIONS = {
  // First-party providers
  p1_browser: {
    prefix: 'p1_browser_',
    excludePrefix: 'p1_browser-debugger_',
    description: 'Browser automation: navigation, tabs, JavaScript execution, downloads',
  },
  'p1_browser-debugger': {
    prefix: 'p1_browser-debugger_',
    description: 'Chrome DevTools Protocol: breakpoints, stepping, call stack, variable inspection',
  },
  p1_app: {
    prefix: 'p1_app_',
    description: 'Apple macOS apps: Calendar, Reminders, Notes, Mail, Messages, Contacts, Photos',
  },
  p1_desktop: {
    prefix: 'p1_desktop_',
    description: 'Desktop automation: click, type, scroll, screenshot, window management',
  },
  p1_file: {
    prefix: 'p1_file_',
    description: 'File operations: view, write, update, delete files',
  },
  p1_terminal: {
    prefix: 'p1_terminal_',
    description: 'Terminal/shell: open, type commands, view output, close sessions',
  },
  'p1_code-debugger': {
    prefix: 'p1_code-debugger_',
    description: 'Node.js debugging: attach inspector, breakpoints, stepping, evaluate',
  },
  p1_system: {
    prefix: 'p1_system_',
    description:
      'System tools: agent/tool/task management, speak, wait, finalize, profiles, MCP integration',
  },
  p1_asset: {
    prefix: 'p1_asset_',
    description: 'Asset tools: annotate and cite from PDF/document assets',
  },
  // Aggregate types
  local: {
    prefix: 'local_',
    description: 'Custom user-created tools installed locally',
  },
  mcp: {
    prefix: 'mcp_',
    description: 'Third-party MCP server tools (Notion, GitHub, Slack, etc.)',
  },
} as const;

type ProviderKey = keyof typeof PROVIDER_DEFINITIONS;
const CORE_SYSTEM_TOOL_IDS = [...ALWAYS_ENABLED_TOOL_IDS] as const;

/**
 * Tool for listing all available tool names, optionally filtered by category or provider
 * Essential for discovering what tools are available for agent configuration
 */
export class ListToolNamesTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_list_tools';
  }

  get name(): string {
    return 'p1_system_list_tools';
  }

  get displayName(): string {
    return 'List Tools';
  }

  get description(): string {
    return `Discover available tools with full schemas, optionally filtered by provider.

Use the \`provider\` parameter to filter tools by type. Call this to find additional tools you may need to complete a task.

Returns complete tool information including inputSchema so you can immediately call p1_system_execute_tool with the correct parameters.`;
  }

  get shortDescription(): string {
    return 'Discover available tools with full schemas';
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
        category: {
          type: 'string',
          description: 'Optional category filter (e.g., "google", "browser", "system")',
        },
        provider: {
          type: 'string',
          enum: Object.keys(PROVIDER_DEFINITIONS),
          description: `Filter by provider. Available providers:\n${Object.entries(PROVIDER_DEFINITIONS)
            .map(([key, val]) => `• ${key}: ${val.description}`)
            .join('\n')}`,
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
          description: 'List of tools with full schemas',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Tool ID to use with execute_tool' },
              displayName: { type: 'string', description: 'Human-readable tool name' },
              description: { type: 'string', description: 'Tool description' },
              categories: {
                type: 'array',
                items: { type: 'string' },
                description: 'Tool categories',
              },
              inputSchema: { type: 'object', description: 'JSON schema for tool parameters' },
              outputSchema: { type: 'object', description: 'JSON schema for tool output' },
            },
          },
        },
        total: { type: 'number', description: 'Total number of tools' },
        category: { type: 'string', description: 'Filter category used' },
        provider: { type: 'string', description: 'Filter provider used' },
        availableProviders: {
          type: 'array',
          description: 'List of available provider filters',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Provider ID' },
              description: { type: 'string', description: 'Provider description' },
            },
          },
        },
      },
      required: ['tools', 'total'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { category, provider } = args;

      this.ensureToolsProviderService();

      // Get all tools from the provider service
      const allTools = await this.toolsProviderService!.getAllProviderTools();

      // Filter by provider if specified
      let filteredTools = allTools;
      if (provider && provider in PROVIDER_DEFINITIONS) {
        const providerDef = PROVIDER_DEFINITIONS[provider as ProviderKey];
        filteredTools = filteredTools.filter(tool => {
          const id = tool.id || '';
          // Check if matches prefix
          if (!id.startsWith(providerDef.prefix)) {
            return false;
          }
          // Check exclude prefix (e.g., exclude debugger tools from browser provider)
          if ('excludePrefix' in providerDef && providerDef.excludePrefix) {
            if (id.startsWith(providerDef.excludePrefix)) {
              return false;
            }
          }
          return true;
        });
      }

      // Filter by category if specified
      if (category) {
        filteredTools = filteredTools.filter(tool => tool.categories?.includes(category));
      }

      // Always include core system tools (finalize, todos, chat view) even when filtering
      const toolIdSet = new Set(filteredTools.map(tool => tool.id));
      for (const criticalToolId of CORE_SYSTEM_TOOL_IDS) {
        if (toolIdSet.has(criticalToolId)) {
          continue;
        }
        const coreTool = allTools.find(tool => tool.id === criticalToolId);
        if (coreTool) {
          filteredTools.push(coreTool);
          toolIdSet.add(criticalToolId);
        }
      }

      // Create full tool info including schemas
      const toolsWithSchemas = filteredTools.map(tool => {
        // Enforce x_aglit_ai_tool_reason on the input schema
        const enhancedInputSchema = enforceReasonRequirementOnSchema(tool.inputSchema);
        return {
          name: tool.id,
          displayName: tool.displayName || tool.name,
          description: tool.description,
          categories: tool.categories || [],
          inputSchema: enhancedInputSchema,
          outputSchema: tool.outputSchema,
        };
      });

      const filterDescription = [
        provider ? `provider "${provider}"` : null,
        category ? `category "${category}"` : null,
      ]
        .filter(Boolean)
        .join(' and ');

      this.logExecution('Listed tool names', {
        total: allTools.length,
        filtered: filteredTools.length,
        customTools: allTools.filter(tool => tool.providerType === 'local').length,
        category: category || 'all',
        provider: provider || 'all',
      });

      const result = {
        tools: toolsWithSchemas,
        total: filteredTools.length,
        category: category || 'all',
        provider: provider || 'all',
        availableProviders: Object.entries(PROVIDER_DEFINITIONS).map(([key, def]) => ({
          id: key,
          description: def.description,
        })),
      };

      return this.createSuccessResult(
        result,
        'system',
        `Found ${filteredTools.length} tools${filterDescription ? ` matching ${filterDescription}` : ''} with full schemas:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to list tool names: ${error}`, { windowId: 'system' });
    }
  }
}
