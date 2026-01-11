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
    description: 'Browser automation: navigation, tabs, JavaScript execution, downloads',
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
    description: 'Terminal/shell: session CRUD (open/type/list/close)',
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
  p1_tv: {
    prefix: 'p1_tv',
    description: 'Android TV control over ADB (launch apps, key events, text input)',
  },
  p1_printers: {
    prefix: 'p1_printers',
    description: 'Printer discovery and print job submission',
  },
  p1_smart_home: {
    prefix: 'p1_smart_home',
    description: 'Smart home control via Home Assistant (list entities, read state, call services)',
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

  get autoExecute(): boolean {
    return true;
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
          return id.startsWith(providerDef.prefix);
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
