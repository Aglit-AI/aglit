import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../core/terminal/terminal-automation-service';
import {
  TerminalProfile,
  TerminalProfileService,
} from '../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';

export abstract class BaseTerminalProfileBuilderTool extends BaseTool {
  protected terminalProfileService?: TerminalProfileService;
  protected terminalService?: TerminalService;

  public setDependencies(
    profileService?: TerminalProfileService,
    terminalService?: TerminalService
  ): void {
    this.terminalProfileService = profileService;
    this.terminalService = terminalService;
  }

  protected ensureService(): TerminalProfileService {
    if (!this.terminalProfileService) {
      throw new Error('Terminal profile service not available');
    }
    return this.terminalProfileService;
  }

  protected ensureTerminalService(): TerminalService {
    if (!this.terminalService) {
      throw new Error('Terminal automation service not available');
    }
    return this.terminalService;
  }

  protected serializeProfile(profile: TerminalProfile) {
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
