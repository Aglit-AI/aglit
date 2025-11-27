import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type AppToolSummary = {
  id: string;
  name: string;
  description: string;
  categories: string[];
  bundleId: string;
  applescriptSupport: { available: boolean; commands?: string[] };
  requiresAuth: boolean;
  actionCount: number;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
};

/**
 * Lists all macOS app automation tools (type='actions' with bundleId)
 * Provides details about bundle IDs, AppleScript support, authentication requirements, and action counts
 */
export class ListAppToolsTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_agent_builder_list_app_tools';
  }

  get name(): string {
    return 'p1_agent_builder_list_app_tools';
  }

  get description(): string {
    return 'List all macOS app automation tools with their bundle IDs, AppleScript support, authentication requirements, and action sequences. Shows only app-based tools with bundleId.';
  }

  get shortDescription(): string {
    return 'List app automation tools';
  }

  get categories(): string[] {
    return ['System'];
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
        bundleId: {
          type: 'string',
          description: 'Optional: Filter tools by bundle ID (e.g., "com.apple.reminders").',
        },
        applescriptSupport: {
          type: 'boolean',
          description: 'Optional: Filter by AppleScript support availability.',
        },
        requiresAuth: {
          type: 'boolean',
          description: 'Optional: Filter by authentication requirement.',
        },
      },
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
              bundleId: { type: 'string' },
              applescriptSupport: {
                type: 'object',
                properties: {
                  available: { type: 'boolean' },
                  commands: { type: 'array', items: { type: 'string' } },
                },
              },
              requiresAuth: { type: 'boolean' },
              actionCount: { type: 'number' },
              inputSchema: { type: 'object' },
              outputSchema: { type: 'object' },
            },
          },
        },
        totalCount: { type: 'number', description: 'Total number of app automation tools' },
        filteredCount: { type: 'number', description: 'Number of tools after filtering' },
      },
      required: ['tools', 'totalCount', 'filteredCount'],
    };
  }

  async execute(
    rawArgs: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { bundleId, applescriptSupport, requiresAuth } = rawArgs;

      // Get custom tools from database
      let customTools: any[] = [];
      if (this.userToolsService && typeof this.userToolsService.getCustomTools === 'function') {
        try {
          customTools = await this.userToolsService.getCustomTools('default-user');
        } catch (error) {
          console.warn('[ListAppToolsTool] Failed to load custom tools:', error);
        }
      }

      // Filter for app automation tools (type='actions' with bundleId)
      const appTools = customTools.filter((tool: any) => tool?.tool?.type === 'actions');

      // Build tool summaries
      const toolSummaries: AppToolSummary[] = [];

      for (const customTool of appTools) {
        const toolData = customTool.tool;
        if (!toolData) continue;

        // Get metadata for action count and bundle ID
        let actionCount = 0;
        let toolBundleId = '';
        let toolRequiresAuth = false;
        let toolApplescriptSupport = { available: false, commands: [] as string[] };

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
            path.join(toolsRoot, toolData.id, 'main.actions'),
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
            toolBundleId = actionsContent.bundleId || '';
            toolRequiresAuth = actionsContent.requiresAuth || false;
            toolApplescriptSupport = actionsContent.applescriptSupport || {
              available: false,
              commands: [],
            };
          }
        } catch (error) {
          console.warn(`[ListAppToolsTool] Could not read actions for ${toolData.id}:`, error);
        }

        // Skip tools without bundle IDs (these are browser tools)
        if (!toolBundleId) {
          continue;
        }

        // Apply filters
        if (bundleId && toolBundleId !== bundleId) {
          continue;
        }

        if (
          applescriptSupport !== undefined &&
          toolApplescriptSupport.available !== applescriptSupport
        ) {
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
          bundleId: toolBundleId,
          applescriptSupport: toolApplescriptSupport,
          requiresAuth: toolRequiresAuth,
          actionCount: actionCount,
          inputSchema: toolData.inputSchema || {},
          outputSchema: toolData.outputSchema || {},
        });
      }

      const totalCount = toolSummaries.length;
      const filteredCount = toolSummaries.length;

      // Build response message
      let message = `Found ${filteredCount} app automation tool${filteredCount !== 1 ? 's' : ''}`;

      if (bundleId) {
        message += ` for bundle ID "${bundleId}"`;
      }

      if (applescriptSupport !== undefined) {
        message += ` with${applescriptSupport ? '' : 'out'} AppleScript support`;
      }

      if (requiresAuth !== undefined) {
        message += ` that ${requiresAuth ? 'require' : 'do not require'} authentication`;
      }

      if (toolSummaries.length > 0) {
        message += '\n\n';
        toolSummaries.forEach((tool, index) => {
          message += `${index + 1}. ${tool.name} (${tool.id})\n`;
          message += `   Description: ${tool.description}\n`;
          message += `   Bundle ID: ${tool.bundleId}\n`;
          message += `   Actions: ${tool.actionCount} steps\n`;
          if (tool.applescriptSupport.available) {
            message += `   AppleScript: Supported`;
            if (tool.applescriptSupport.commands && tool.applescriptSupport.commands.length > 0) {
              message += ` (${tool.applescriptSupport.commands.join(', ')})`;
            }
            message += '\n';
          }
          if (tool.requiresAuth) {
            message += `   Authentication: Required\n`;
          }
          if (tool.categories.length > 0) {
            message += `   Categories: ${tool.categories.join(', ')}\n`;
          }
          message += '\n';
        });
      } else {
        message += '\n\nNo app automation tools found.';
        if (bundleId || applescriptSupport !== undefined || requiresAuth !== undefined) {
          message += ' Try adjusting your filters.';
        }
      }

      return this.createSuccessResult(
        {
          tools: toolSummaries,
          totalCount,
          filteredCount,
        },
        message
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list app tools: ${message}`);
    }
  }
}
