import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { TerminalProfileService } from '../../../profile/terminal-profile-service';
import { ProviderTool, ToolExecutionContext } from '../../tool-provider-types';
import { BaseTerminalBuilderTool } from './base-terminal-builder-tool';
import { GetTerminalProfileTool } from './tools/get-terminal-profile';
import { UpdateTerminalProfileTool } from './tools/update-terminal-profile';
import { CreateTerminalProfileTool } from './tools/create-terminal-profile';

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
export class TerminalBuilderProvider {
  public readonly name = 'TerminalBuilder';
  public readonly requiresAuth = false;

  private tools = new Map<string, BaseTerminalBuilderTool>();

  constructor(
    @inject('TerminalProfileService') private terminalProfileService?: TerminalProfileService,
  ) {
    this.registerTools([
      GetTerminalProfileTool,
      UpdateTerminalProfileTool,
      CreateTerminalProfileTool,
    ]);
  }

  private registerTools(toolClasses: Array<new () => BaseTerminalBuilderTool>): void {
    for (const ToolClass of toolClasses) {
      const toolInstance = new ToolClass();
      toolInstance.setDependencies(this.terminalProfileService);

      this.tools.set(toolInstance.id, toolInstance);
      this.tools.set(toolInstance.name, toolInstance);

      console.log(`✅ [TerminalBuilderProvider] Registered tool: ${toolInstance.name} (${toolInstance.id})`);
    }
  }

  public updateDependencies(terminalProfileService?: TerminalProfileService): void {
    this.terminalProfileService = terminalProfileService;
    for (const tool of this.tools.values()) {
      tool.setDependencies(terminalProfileService);
    }
  }

  getTools(): ProviderTool[] {
    const uniqueTools = Array.from(new Set(this.tools.values()));

    return uniqueTools.map(tool => ({
      id: tool.id,
      name: tool.name,
      displayName: tool.displayName,
      description: tool.description,
      shortDescription: (tool as any).shortDescription || tool.description,
      categories: (tool as any).categories || ['Profiles'],
      providerId: '1p-tools',
      requiresAuth: false,
      inputSchema: ensureObjectSchema(tool.inputSchema),
      outputSchema: tool.outputSchema ? ensureObjectSchema(tool.outputSchema) : undefined,
    }));
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    _userConnection?: any,
    context?: ToolExecutionContext,
  ): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);

    if (!tool) {
      throw new Error(`Unknown terminal builder tool: ${toolName}`);
    }

    tool.setDependencies(this.terminalProfileService);

    return tool.execute(args, context);
  }
}
