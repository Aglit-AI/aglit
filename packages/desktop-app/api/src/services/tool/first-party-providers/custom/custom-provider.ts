/**
 * Custom Tool Provider
 * Provides a unified interface for discovering and executing custom tools.
 * Auto-generates descriptions of all available custom tools.
 */

import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { LocalToolsProviderService } from '../../local-tools-provider-service';
import { ToolMetricsService } from '../../tool-metrics-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import {
  areCustomToolsEnabled,
  CUSTOM_TOOLS_DISABLED_MESSAGE,
} from '../../custom-tools-feature-flag';
import { CUSTOM_TOOL_ID, CustomTool } from './custom-tool';

/**
 * Custom Provider - Provides unified access to all custom tools
 * This provider exposes p1_custom which can describe and invoke any custom tool.
 */
@singleton()
export class CustomProvider implements FirstPartyToolProvider {
  name = 'custom';
  requiresAuth = false;
  private tools: Map<string, CustomTool> = new Map();

  constructor(
    @inject(LocalToolsProviderService)
    private localToolsProviderService: LocalToolsProviderService,
    @inject(ToolMetricsService)
    private toolMetricsService: ToolMetricsService
  ) {
    // Register the custom tool
    const customTool = new CustomTool(this.localToolsProviderService, this.toolMetricsService);
    this.tools.set(CUSTOM_TOOL_ID, customTool);

    logger.log(
      `[CustomProvider] Initialized with ${this.tools.size} tool(s)`
    );
  }

  /**
   * Get all registered tools
   */
  getTools(): ProviderTool[] {
    if (!areCustomToolsEnabled()) {
      return [];
    }

    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const spec = getToolSchema(tool.id);
      const description = spec?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map(line => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name,
        displayName: spec?.displayName || tool.displayName,
        description,
        shortDescription,
        categories: tool.categories || ['System'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: spec?.isReadOnly,
        inputSchema: (spec?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (spec?.outputSchema ?? tool.outputSchema) as any,
      };
    });
  }

  /**
   * Execute a custom tool
   */
  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!areCustomToolsEnabled()) {
      return {
        content: [
          {
            type: 'text',
            text: CUSTOM_TOOLS_DISABLED_MESSAGE,
          },
        ],
        isError: true,
        _meta: {
          code: 'CUSTOM_TOOLS_DISABLED',
        },
      };
    }

    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        content: [
          {
            type: 'text',
            text: `Unknown custom tool: ${toolName}`,
          },
        ],
        isError: true,
      };
    }

    logger.log(`[CustomProvider] Executing tool ${toolName} with args:`, args);

    try {
      const result = await tool.execute(args, context);
      return result;
    } catch (error: any) {
      logger.error(`[CustomProvider] Tool execution failed for ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Custom tool execution failed: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          error: error?.message ?? String(error),
        },
      };
    }
  }

  async setup(): Promise<any> {
    return {
      status: 'ready' as const,
      message: 'Custom tool provider is ready',
    };
  }

  async teardown(): Promise<void> {
    logger.log('[CustomProvider] Teardown called');
  }
}
