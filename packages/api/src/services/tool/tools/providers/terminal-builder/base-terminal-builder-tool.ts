import { CallToolResult } from '@aglit-ai/types';
import { TerminalProfile, TerminalProfileService } from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

export abstract class BaseTerminalBuilderTool extends BaseTool {
  protected terminalProfileService?: TerminalProfileService;

  public setDependencies(terminalProfileService?: TerminalProfileService): void {
    this.terminalProfileService = terminalProfileService;
  }

  protected ensureService(): TerminalProfileService {
    if (!this.terminalProfileService) {
      throw new Error('Terminal profile service not available');
    }
    return this.terminalProfileService;
  }

  protected serializeProfile(profile: TerminalProfile) {
    return {
      ...profile,
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : null,
    };
  }

  abstract execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;
}
