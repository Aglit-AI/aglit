import { CallToolResult } from '@aglit-ai/types';
import { BrowserService } from '../../../core/browser/browser-automation-service';
import { BrowserProfile, BrowserProfileService } from '../../../profile/browser-profile-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';

export abstract class BaseBrowserProfileBuilderTool extends BaseTool {
  protected browserProfileService?: BrowserProfileService;
  protected browserService?: BrowserService;

  public setDependencies(
    browserProfileService?: BrowserProfileService,
    browserService?: BrowserService
  ): void {
    this.browserProfileService = browserProfileService;
    this.browserService = browserService;
  }

  protected ensureService(): BrowserProfileService {
    if (!this.browserProfileService) {
      throw new Error('Browser profile service not available');
    }
    return this.browserProfileService;
  }

  protected ensureBrowserService(): BrowserService {
    if (!this.browserService) {
      throw new Error('Browser service not available');
    }
    return this.browserService;
  }

  protected serializeProfile(profile: BrowserProfile) {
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
