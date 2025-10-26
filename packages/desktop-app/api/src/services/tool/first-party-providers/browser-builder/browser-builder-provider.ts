import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { BrowserProfileService } from '../../../profile/browser-profile-service';
import { ProviderTool, ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { BaseBrowserBuilderTool } from './base-browser-builder-tool';
import { GetBrowserProfileTool } from './tools/get-browser-profile';
import { UpdateBrowserProfileTool } from './tools/update-browser-profile';
import { CreateBrowserProfileTool } from './tools/create-browser-profile';

const ensureObjectSchema = (schema?: ExtendedJSONSchema): ExtendedJSONSchema & { type: 'object' } => {
  const normalized: ExtendedJSONSchema = {
    ...(schema ?? {}),
    type: 'object',
  };

  if (!normalized.properties) {
    normalized.properties = {};
  }

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

@injectable()
export class BrowserBuilderProvider {
  public readonly name = 'BrowserBuilder';
  public readonly requiresAuth = false;

  private tools = new Map<string, BaseBrowserBuilderTool>();

  constructor(
    @inject('BrowserProfileService') private browserProfileService?: BrowserProfileService,
  ) {
    this.registerTools([
      GetBrowserProfileTool,
      UpdateBrowserProfileTool,
      CreateBrowserProfileTool,
    ]);
  }

  private registerTools(toolClasses: Array<new () => BaseBrowserBuilderTool>): void {
    for (const ToolClass of toolClasses) {
      const toolInstance = new ToolClass();
      toolInstance.setDependencies(this.browserProfileService);

      this.tools.set(toolInstance.id, toolInstance);
      this.tools.set(toolInstance.name, toolInstance);

      console.log(`✅ [BrowserBuilderProvider] Registered tool: ${toolInstance.name} (${toolInstance.id})`);
    }
  }

  public updateDependencies(browserProfileService?: BrowserProfileService): void {
    this.browserProfileService = browserProfileService;
    for (const tool of this.tools.values()) {
      tool.setDependencies(browserProfileService);
    }
  }

  getTools(): ProviderTool[] {
    const uniqueTools = Array.from(new Set(this.tools.values()));

    return uniqueTools.map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription: (tool as any).shortDescription || tool.description,
        categories: (tool as any).categories || ['Profiles'],
        providerId: `${providerType}_${providerName}`,
        providerType,
        providerName,
        requiresAuth: false,
        inputSchema: ensureObjectSchema(tool.inputSchema),
        outputSchema: tool.outputSchema ? ensureObjectSchema(tool.outputSchema) : undefined,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    _userConnection?: any,
    context?: ToolExecutionContext,
  ): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);

    if (!tool) {
      throw new Error(`Unknown browser builder tool: ${toolName}`);
    }

    tool.setDependencies(this.browserProfileService);

    return tool.execute(args, context);
  }
}
