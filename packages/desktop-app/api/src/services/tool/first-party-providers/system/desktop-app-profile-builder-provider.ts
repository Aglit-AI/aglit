import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { DesktopAppProfileService } from '../../../profile/desktop-app-profile-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from './base-desktop-app-profile-builder-tool';
import { CloseDesktopAppProfileResourcesTool } from './tools/close-desktop-app-profile-resources';
import { CreateOrUpdateDesktopAppProfileTool } from './tools/create-or-update-desktop-app-profile';
import { DeleteDesktopAppProfileTool } from './tools/delete-desktop-app-profile';
import { GetDesktopAppProfileResourcesTool } from './tools/get-desktop-app-profile-resources';
import { GetDesktopAppProfileTool } from './tools/get-desktop-app-profile';
import { ListDesktopAppProfilesTool } from './tools/list-desktop-app-profiles';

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
export class DesktopAppProfileBuilderProvider {
  public readonly name = 'DesktopAppProfileBuilder';
  public readonly requiresAuth = false;

  private tools = new Map<string, BaseDesktopAppProfileBuilderTool>();

  constructor(
    @inject('DesktopAppProfileService') private desktopAppProfileService?: DesktopAppProfileService
  ) {
    this.registerTools([
      ListDesktopAppProfilesTool,
      GetDesktopAppProfileTool,
      CreateOrUpdateDesktopAppProfileTool,
      DeleteDesktopAppProfileTool,
      GetDesktopAppProfileResourcesTool,
      CloseDesktopAppProfileResourcesTool,
    ]);
  }

  private registerTools(toolClasses: Array<new () => BaseDesktopAppProfileBuilderTool>): void {
    for (const ToolClass of toolClasses) {
      const toolInstance = new ToolClass();
      toolInstance.setDependencies(this.desktopAppProfileService);

      this.tools.set(toolInstance.id, toolInstance);
      this.tools.set(toolInstance.name, toolInstance);
    }
  }

  public updateDependencies(profileService?: DesktopAppProfileService): void {
    this.desktopAppProfileService = profileService;
    for (const tool of this.tools.values()) {
      tool.setDependencies(profileService);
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
      throw new Error(`Unknown desktop app profile builder tool: ${toolName}`);
    }

    tool.setDependencies(this.desktopAppProfileService);

    return tool.execute(args, context);
  }
}
