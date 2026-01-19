import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { singleton } from 'tsyringe';

import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
    ProviderTool,
    ToolExecutionContext,
    deriveProviderMetadata,
} from '../../tool-provider-types';
import { TvTool } from './tools/tv-tool';

@singleton()
export class TvProvider implements FirstPartyToolProvider {
  name = 'tv';
  requiresAuth = false;

  private tools = new Map<string, TvTool>();

  constructor() {
    this.registerTools([TvTool]);
  }

  private registerTools(toolClasses: Array<new () => TvTool>) {
    for (const ToolClass of toolClasses) {
      const tool = new ToolClass();
      if (!tool.id || !tool.name) {
        throw new Error('TV tool missing id or name.');
      }
      this.tools.set(tool.id, tool);
    }
  }

  getTools(): ProviderTool[] {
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
        categories: tool.categories || ['TV'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: spec?.isReadOnly,
        inputSchema: (spec?.inputSchema ?? null) as any,
        outputSchema: (spec?.outputSchema ?? null) as any,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        content: [
          {
            type: 'text',
            text: `Unknown TV tool: ${toolName}`,
          },
        ],
        isError: true,
      };
    }

    return tool.execute(args, context);
  }
}
