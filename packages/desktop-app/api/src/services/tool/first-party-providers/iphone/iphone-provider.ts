import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { singleton } from 'tsyringe';
import { ProviderTool, ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { IphoneTool } from './tools/iphone-tool';

@singleton()
export class IphoneProvider {
  name = 'iphone';
  requiresAuth = false;
  private readonly tool = new IphoneTool();

  getTools(): ProviderTool[] {
    const spec = getToolSchema(this.tool.id);
    const { providerType, providerName } = deriveProviderMetadata(this.tool.id);
    const description = spec?.description || this.tool.description;
    const shortDescription =
      description
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean)[0] || '';

    return [
      {
        id: this.tool.id,
        name: this.tool.name,
        displayName: spec?.displayName || this.tool.displayName,
        description,
        shortDescription,
        categories: ['Device', 'Mobile', 'iPhone'],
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
        content: [{ type: 'text', text: `Unknown iPhone tool: ${toolName}` }],
        isError: true,
      };
    }
    return await this.tool.execute(args, context);
  }
}
