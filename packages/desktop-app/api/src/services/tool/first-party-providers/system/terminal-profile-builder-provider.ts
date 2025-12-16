import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { TerminalService } from '../../../core/terminal/terminal-automation-service';
import { TerminalProfileService } from '../../../profile/terminal-profile-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from './base-terminal-profile-builder-tool';
import { CloseTerminalProfileResourcesTool } from './tools/close-terminal-profile-resources';
import { CloseTerminalSessionTool } from './tools/close-terminal-session';
import { CreateOrUpdateTerminalProfileTool } from './tools/create-or-update-terminal-profile';
import { DeleteTerminalProfileTool } from './tools/delete-terminal-profile';
import { GetTerminalProfileResourcesTool } from './tools/get-terminal-profile-resources';
import { GetTerminalProfileSessionsTool } from './tools/get-terminal-profile-sessions';
import { GetTerminalProfileTool } from './tools/get-terminal-profile';
import { LaunchTerminalProfileTool } from './tools/launch-terminal-profile';
import { ListTerminalProfilesTool } from './tools/list-terminal-profiles';
import { ListTerminalSessionsTool } from './tools/list-terminal-sessions';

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
export class TerminalProfileBuilderProvider {
  public readonly name = 'TerminalProfileBuilder';
  public readonly requiresAuth = false;

  private tools = new Map<string, BaseTerminalProfileBuilderTool>();

  constructor(
    @inject('TerminalProfileService') private terminalProfileService?: TerminalProfileService,
    @inject('TerminalService') private terminalService?: TerminalService
  ) {
    this.registerTools([
      // Profile tools
      GetTerminalProfileTool,
      CreateOrUpdateTerminalProfileTool,
      ListTerminalProfilesTool,
      DeleteTerminalProfileTool,
      LaunchTerminalProfileTool,
      GetTerminalProfileSessionsTool,
      GetTerminalProfileResourcesTool,
      CloseTerminalProfileResourcesTool,
      // Session tools
      ListTerminalSessionsTool,
      CloseTerminalSessionTool,
    ]);
  }

  private registerTools(toolClasses: Array<new () => BaseTerminalProfileBuilderTool>): void {
    for (const ToolClass of toolClasses) {
      const toolInstance = new ToolClass();
      toolInstance.setDependencies(this.terminalProfileService, this.terminalService);

      this.tools.set(toolInstance.id, toolInstance);
      this.tools.set(toolInstance.name, toolInstance);

      // logger.log(`✅ [TerminalProfileBuilderProvider] Registered tool: ${toolInstance.name} (${toolInstance.id})`);
    }
  }

  public updateDependencies(
    profileService?: TerminalProfileService,
    terminalService?: TerminalService
  ): void {
    this.terminalProfileService = profileService;
    this.terminalService = terminalService;
    for (const tool of this.tools.values()) {
      tool.setDependencies(profileService, terminalService);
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
      throw new Error(`Unknown terminal profile builder tool: ${toolName}`);
    }

    tool.setDependencies(this.terminalProfileService, this.terminalService);

    return tool.execute(args, context);
  }
}
