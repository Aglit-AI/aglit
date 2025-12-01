import { CallToolResult } from '@aglit-ai/types';
import {
  TerminalProfile as ContainerProfile,
  TerminalProfileService,
} from '../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';

export abstract class BaseContainerBuilderTool extends BaseTool {
  protected containerProfileService?: TerminalProfileService;

  public setDependencies(profileService?: TerminalProfileService): void {
    this.containerProfileService = profileService;
  }

  protected ensureService(): TerminalProfileService {
    if (!this.containerProfileService) {
      throw new Error('Container profile service not available');
    }
    return this.containerProfileService;
  }

  protected serializeProfile(profile: ContainerProfile) {
    return {
      ...profile,
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : null,
    };
  }

  abstract execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
}
