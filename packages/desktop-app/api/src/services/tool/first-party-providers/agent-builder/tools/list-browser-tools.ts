import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext, ProviderTool } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type BrowserToolSummary = {
  id: string;
  name: string;
  description: string;
  categories: string[];
  domains: string[];
  requiresAuth: boolean;
  actionCount: number;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
};

/**
 * Lists all browser automation tools (type='actions')
 * Provides details about domains, authentication requirements, and action counts
 */
export class ListBrowserToolsTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_list_browser_tools';
  }

  get name(): string {
    return '1p_agent_builder_list_browser_tools';
  }

  get description(): string {
    return 'List all browser automation tools with their domains, authentication requirements, and action sequences. Shows only tools with type="actions".';
  }

  get shortDescription(): string {
    return 'List browser automation tools';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'Browser', 'Automation'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true; // Read-only operation
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        domain: {
          type: 'string',
          description: 'Optional: Filter tools by domain (e.g., "linkedin.com").'
        },
        requiresAuth: {
          type: 'boolean',
          description: 'Optional: Filter by authentication requirement.'
        }
      }
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tools: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              categories: { type: 'array', items: { type: 'string' } },
              domains: { type: 'array', items: { type: 'string' } },
              requiresAuth: { type: 'boolean' },
              actionCount: { type: 'number' },
              inputSchema: { type: 'object' },
              outputSchema: { type: 'object' }
            }
          }
        },
        totalCount: { type: 'number', description: 'Total number of browser automation tools' },
        filteredCount: { type: 'number', description: 'Number of tools after filtering' }
      },
      required: ['tools', 'totalCount', 'filteredCount']
    };
  }

  async execute(rawArgs: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { domain, requiresAuth } = rawArgs;

      // Get all tools from the provider
      const allTools = this.toolsProviderService ? await this.toolsProviderService.getAllProviderTools() : [];

      // Get custom tools from database
      let customTools: any[] = [];
      if (this.userToolsService && typeof this.userToolsService.getCustomTools === 'function') {
        try {
          customTools = await this.userToolsService.getCustomTools('default-user');
        } catch (error) {
          console.warn('[ListBrowserToolsTool] Failed to load custom tools:', error);
        }
      }

      // Filter for browser automation tools (type='actions')
      const browserTools = customTools.filter((tool: any) => tool?.tool?.type === 'actions');

      // Build tool summaries
      const toolSummaries: BrowserToolSummary[] = [];

      for (const customTool of browserTools) {
        const toolData = customTool.tool;
        if (!toolData) continue;

        // Get metadata for action count and domains
        let actionCount = 0;
        let domains: string[] = [];
        let toolRequiresAuth = false;

        // Try to read main.actions file for detailed info
        try {
          const fs = require('fs');
          const path = require('path');
          const os = require('os');
          const homeDir = os.homedir();
          const toolsRoot = path.join(homeDir, '.aglit-ai', 'tools');

          // Try to find the tool directory
          let actionsPath = '';
          const possiblePaths = [
            path.join(toolsRoot, customTool.id, 'main.actions'),
            path.join(toolsRoot, toolData.id, 'main.actions')
          ];

          for (const possiblePath of possiblePaths) {
            if (fs.existsSync(possiblePath)) {
              actionsPath = possiblePath;
              break;
            }
          }

          if (actionsPath) {
            const actionsContent = JSON.parse(fs.readFileSync(actionsPath, 'utf-8'));
            actionCount = actionsContent.actions?.length || 0;
            domains = actionsContent.domains || [];
            toolRequiresAuth = actionsContent.requiresAuth || false;
          }
        } catch (error) {
          console.warn(`[ListBrowserToolsTool] Could not read actions for ${toolData.id}:`, error);
        }

        // Apply filters
        if (domain && !domains.includes(domain)) {
          continue;
        }

        if (requiresAuth !== undefined && toolRequiresAuth !== requiresAuth) {
          continue;
        }

        toolSummaries.push({
          id: toolData.id,
          name: toolData.name,
          description: toolData.description || '',
          categories: toolData.categories || [],
          domains: domains,
          requiresAuth: toolRequiresAuth,
          actionCount: actionCount,
          inputSchema: toolData.inputSchema || {},
          outputSchema: toolData.outputSchema || {}
        });
      }

      const totalCount = browserTools.length;
      const filteredCount = toolSummaries.length;

      // Build response message
      let message = `Found ${filteredCount} browser automation tool${filteredCount !== 1 ? 's' : ''}`;

      if (domain) {
        message += ` for domain "${domain}"`;
      }

      if (requiresAuth !== undefined) {
        message += ` that ${requiresAuth ? 'require' : 'do not require'} authentication`;
      }

      if (filteredCount !== totalCount) {
        message += ` (${totalCount} total)`;
      }

      if (toolSummaries.length > 0) {
        message += '\n\n';
        toolSummaries.forEach((tool, index) => {
          message += `${index + 1}. ${tool.name} (${tool.id})\n`;
          message += `   Description: ${tool.description}\n`;
          if (tool.domains.length > 0) {
            message += `   Domains: ${tool.domains.join(', ')}\n`;
          }
          message += `   Actions: ${tool.actionCount} steps\n`;
          if (tool.requiresAuth) {
            message += `   Authentication: Required\n`;
          }
          if (tool.categories.length > 0) {
            message += `   Categories: ${tool.categories.join(', ')}\n`;
          }
          message += '\n';
        });
      } else {
        message += '\n\nNo browser automation tools found.';
        if (domain || requiresAuth !== undefined) {
          message += ' Try adjusting your filters.';
        }
      }

      return this.createSuccessResult(
        {
          tools: toolSummaries,
          totalCount,
          filteredCount
        },
        message
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list browser tools: ${message}`);
    }
  }
}
