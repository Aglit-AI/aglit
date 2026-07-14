import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { singleton } from 'tsyringe';

import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { AndroidTool } from './tools/android-tool';

@singleton()
export class AndroidProvider {
  name = 'android';
  requiresAuth = false;
  private readonly tool = new AndroidTool();

  getTools(): ProviderTool[] {
    const spec = getToolSchema(this.tool.id);
    const { providerType, providerName } = deriveProviderMetadata(this.tool.id);
    const description = spec?.description || this.tool.description;
    return [
      {
        id: this.tool.id,
        name: this.tool.name,
        displayName: spec?.displayName || this.tool.displayName,
        description,
        shortDescription:
          description
            .split(/\r?\n/)
            .map(line => line.trim())
            .find(Boolean) || '',
        categories: this.tool.categories,
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: spec?.isReadOnly,
        inputSchema: (spec?.inputSchema ?? this.tool.inputSchema) as any,
        outputSchema: (spec?.outputSchema ?? this.tool.outputSchema) as any,
      },
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (toolName !== this.tool.id) {
      return {
        content: [{ type: 'text', text: `Unknown Android tool: ${toolName}` }],
        isError: true,
      };
    }
    return await this.tool.execute(args, context);
  }
}
