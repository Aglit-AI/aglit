import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../services/tool/tool-provider-types';
import { BrowserProfile, BrowserProfileService } from '../../../services/profile/browser-profile-service';

export abstract class BaseBrowserBuilderTool extends BaseTool {
  protected browserProfileService?: BrowserProfileService;

  public setDependencies(browserProfileService?: BrowserProfileService): void {
    this.browserProfileService = browserProfileService;
  }

  protected ensureService(): BrowserProfileService {
    if (!this.browserProfileService) {
      throw new Error('Browser profile service not available');
    }
    return this.browserProfileService;
  }

  protected serializeProfile(profile: BrowserProfile) {
    return {
      ...profile,
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastUsed: profile.lastUsed ? profile.lastUsed.toISOString() : null,
    };
  }

  abstract execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;
}
