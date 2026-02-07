import { getToolSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from '../../third-party-mcp-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { DrawTool } from './tools/draw-tool';

@singleton()
export class DrawProvider implements FirstPartyToolProvider {
  name = 'draw';
  requiresAuth = false;

  private readonly tools = new Map<string, DrawTool>();

  constructor(
    @inject(ThirdPartyMcpToolsProviderService)
    private readonly mcpToolsProvider: ThirdPartyMcpToolsProviderService
  ) {
    const drawTool = new DrawTool(this.mcpToolsProvider);
    this.tools.set(drawTool.id, drawTool);
  }

  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const schema = getToolSchema(tool.id);
      const description = schema?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map(line => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name,
        displayName: schema?.displayName || tool.displayName,
        description,
        shortDescription,
        categories: tool.categories || ['App'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        inputSchema: (schema?.inputSchema ?? null) as any,
        outputSchema: (schema?.outputSchema ?? null) as any,
      };
    });
  }

  async executeTool(toolName: string, args: Record<string, any>, context?: ToolExecutionContext) {
    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        content: [{ type: 'text', text: `Unknown draw tool: ${toolName}` }],
        isError: true,
      };
    }
    return tool.execute(args, context);
  }
}
