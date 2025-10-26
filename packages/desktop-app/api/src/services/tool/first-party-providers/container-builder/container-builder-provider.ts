import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { TerminalProfileService } from '../../../profile/terminal-profile-service';
import { ProviderTool, ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { BaseContainerBuilderTool } from './base-container-builder-tool';
import * as logger from '../../../../utils/mcp-logger';
import { GetContainerProfileTool } from './tools/get-container-profile';
import { UpdateContainerProfileTool } from './tools/update-container-profile';
import { CreateContainerProfileTool } from './tools/create-container-profile';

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
export class ContainerBuilderProvider {
  public readonly name = 'ContainerBuilder';
  public readonly requiresAuth = false;

  private tools = new Map<string, BaseContainerBuilderTool>();

  constructor(
    @inject('TerminalProfileService') private containerProfileService?: TerminalProfileService,
  ) {
    this.registerTools([
      GetContainerProfileTool,
      UpdateContainerProfileTool,
      CreateContainerProfileTool,
    ]);
  }

  private registerTools(toolClasses: Array<new () => BaseContainerBuilderTool>): void {
    for (const ToolClass of toolClasses) {
      const toolInstance = new ToolClass();
      toolInstance.setDependencies(this.containerProfileService);

      this.tools.set(toolInstance.id, toolInstance);
      this.tools.set(toolInstance.name, toolInstance);

      logger.log(`✅ [ContainerBuilderProvider] Registered tool: ${toolInstance.name} (${toolInstance.id})`);
    }
  }

  public updateDependencies(profileService?: TerminalProfileService): void {
    this.containerProfileService = profileService;
    for (const tool of this.tools.values()) {
      tool.setDependencies(profileService);
    }
  }

  getTools(): ProviderTool[] {
    const uniqueTools = Array.from(new Set(this.tools.values()));

    return uniqueTools.map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const providerId = `${providerType}_${providerName}`;

      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription: (tool as any).shortDescription || tool.description,
        categories: (tool as any).categories || ['Profiles'],
        providerId,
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
      throw new Error(`Unknown container builder tool: ${toolName}`);
    }

    tool.setDependencies(this.containerProfileService);

    return tool.execute(args, context);
  }
}
