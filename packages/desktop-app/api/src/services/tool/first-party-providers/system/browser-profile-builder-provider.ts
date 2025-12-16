import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../core/browser/browser-automation-service';
import { BrowserProfileService } from '../../../profile/browser-profile-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from './base-browser-profile-builder-tool';
import { CloseBrowserProfileResourcesTool } from './tools/close-browser-profile-resources';
import { CloseBrowserSessionTool } from './tools/close-browser-session';
import { CreateOrUpdateBrowserProfileTool } from './tools/create-or-update-browser-profile';
import { DeleteBrowserProfileTool } from './tools/delete-browser-profile';
import { GetBrowserProfileTool } from './tools/get-browser-profile';
import { GetBrowserProfileResourcesTool } from './tools/get-browser-profile-resources';
import { GetBrowserProfileSessionsTool } from './tools/get-browser-profile-sessions';
import { LaunchBrowserProfileTool } from './tools/launch-browser-profile';
import { ListBrowserProfilesTool } from './tools/list-browser-profiles';
import { ListBrowserSessionsTool } from './tools/list-browser-sessions';

const ensureObjectSchema = (
  schema?: ExtendedJSONSchema
): ExtendedJSONSchema & { type: 'object' } => {
  const normalized: ExtendedJSONSchema = {
    ...(schema ?? {}),
    type: 'object',
  };

  if (!normalized.properties) {
    normalized.properties = {};
  }

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

@singleton()
export class BrowserProfileBuilderProvider {
  public readonly name = 'BrowserProfileBuilder';
  public readonly requiresAuth = false;

  private tools = new Map<string, BaseBrowserProfileBuilderTool>();

  constructor(
    @inject('BrowserProfileService') private browserProfileService?: BrowserProfileService,
    @inject('BrowserService') private browserService?: BrowserService
  ) {
    this.registerTools([
      // Existing tools
      GetBrowserProfileTool,
      CreateOrUpdateBrowserProfileTool,
      // Profile tools
      ListBrowserProfilesTool,
      DeleteBrowserProfileTool,
      LaunchBrowserProfileTool,
      GetBrowserProfileSessionsTool,
      GetBrowserProfileResourcesTool,
      CloseBrowserProfileResourcesTool,
      // Session tools
      ListBrowserSessionsTool,
      CloseBrowserSessionTool,
    ]);
  }

  private registerTools(toolClasses: Array<new () => BaseBrowserProfileBuilderTool>): void {
    for (const ToolClass of toolClasses) {
      const toolInstance = new ToolClass();
      toolInstance.setDependencies(this.browserProfileService, this.browserService);

      this.tools.set(toolInstance.id, toolInstance);
      this.tools.set(toolInstance.name, toolInstance);

      // console.log(`✅ [BrowserProfileBuilderProvider] Registered tool: ${toolInstance.name} (${toolInstance.id})`);
    }
  }

  public updateDependencies(
    browserProfileService?: BrowserProfileService,
    browserService?: BrowserService
  ): void {
    this.browserProfileService = browserProfileService;
    this.browserService = browserService;
    for (const tool of this.tools.values()) {
      tool.setDependencies(browserProfileService, browserService);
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
        providerId: providerType,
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
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);

    if (!tool) {
      throw new Error(`Unknown browser profile builder tool: ${toolName}`);
    }

    tool.setDependencies(this.browserProfileService, this.browserService);

    return tool.execute(args, context);
  }
}
