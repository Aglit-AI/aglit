import { getToolSchema } from '@aglit-ai/types';
import { singleton } from 'tsyringe';

import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { ComfyTool } from './tools/comfy-tool';
import { ImageTool } from './tools/image-tool';

@singleton()
export class ImageProvider implements FirstPartyToolProvider {
  name = 'image';
  requiresAuth = false;

  private readonly imageTool: ImageTool;
  private readonly comfyTool: ComfyTool;

  constructor() {
    this.imageTool = new ImageTool();
    this.comfyTool = new ComfyTool();
  }

  getTools(): ProviderTool[] {
    const build = (tool: {
      id: string;
      name: string;
      displayName?: string;
      description?: string;
      categories?: string[];
      inputSchema?: any;
      outputSchema?: any;
    }) => {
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
        categories: schema?.categories || tool.categories || ['App', 'Image'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: schema?.isReadOnly,
        inputSchema: (schema?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (schema?.outputSchema ?? tool.outputSchema) as any,
      } satisfies ProviderTool;
    };

    return [build(this.imageTool), build(this.comfyTool)];
  }

  async executeTool(toolName: string, args: Record<string, any>, context?: ToolExecutionContext) {
    if (toolName === this.imageTool.id) {
      return this.imageTool.execute(args, context);
    }
    if (toolName === this.comfyTool.id) {
      return this.comfyTool.execute(args, context);
    }
    {
      return {
        content: [{ type: 'text', text: `Unknown image tool: ${toolName}` }],
        isError: true,
      };
    }
  }
}
