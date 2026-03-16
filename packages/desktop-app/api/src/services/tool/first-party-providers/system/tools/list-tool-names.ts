import { ALWAYS_ENABLED_TOOL_IDS, CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { enforceReasonRequirementOnSchema } from '../../../../../utils/tool-reason-schema';
import { filterSchemaActionsForOs } from '../../../../../utils/tool-schema-os-filter';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Provider enum with descriptions for filtering tools by provider
 */
const PROVIDER_DEFINITIONS = {
  // First-party providers
  p1_browser: {
    prefix: 'p1_browser_',
    description: 'Browser automation: navigation, tabs, JavaScript execution, downloads',
  },
  p1_desktop: {
    prefix: 'p1_desktop_',
    description: 'Desktop automation: click, type, scroll, screenshot, window management',
  },
  p1_music: {
    prefix: 'p1_music',
    description:
      'Music generation/editing: background model setup, create tracks, edit source audio',
  },
  p1_video: {
    prefix: 'p1_video',
    description: 'Video generation: local ComfyUI/Wan setup and prompt-based video creation',
  },
  p1_file: {
    prefix: 'p1_file_',
    description: 'File operations: view, write, update, delete files',
  },
  p1_terminal: {
    prefix: 'p1_terminal_',
    description: 'Terminal/shell: session actions (open/type/list/view/close)',
  },
  p1_system: {
    prefix: 'p1_system_',
    description:
      'System tools: agent/tool/task management, speak, wait, respond_to_user, profiles, MCP integration',
  },
  p1_profile: {
    prefix: 'p1_profile',
    description: 'Profile management: browser, terminal, and desktop profiles',
  },
  p1_office: {
    prefix: 'p1_office',
    description: 'Office content: slides, spreadsheets, and plots',
  },
  p1_photos: {
    prefix: 'p1_photos',
    description: 'Photos app: browse, search, and export photos from the native library',
  },
  p1_device: {
    prefix: 'p1_device',
    description: 'Device control: smart home, TVs, and printers',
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
    return 'system_list_tools_internal';
  }

  get name(): string {
    return 'system_list_tools_internal';
  }

  get displayName(): string {
    return 'List Tools';
  }

  get description(): string {
    return `List available tools with schemas. Filter by provider. Returns inputSchema for calling execute_tool.`;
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
          const prefix = providerDef.prefix;
          if (prefix.endsWith('_')) {
            return id.startsWith(prefix);
          }
          return id === prefix || id.startsWith(`${prefix}_`);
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
        // Enforce reason on the input schema
        const osFilteredSchema = filterSchemaActionsForOs(tool.inputSchema, process.platform);
        const enhancedInputSchema = enforceReasonRequirementOnSchema(osFilteredSchema);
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
