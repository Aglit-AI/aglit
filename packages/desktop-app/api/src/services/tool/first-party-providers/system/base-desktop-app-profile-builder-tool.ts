import { CallToolResult } from '@aglit-ai/types';
import {
  DesktopAppProfile,
  DesktopAppProfileService,
} from '../../../profile/desktop-app-profile-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';

export abstract class BaseDesktopAppProfileBuilderTool extends BaseTool {
  protected desktopAppProfileService?: DesktopAppProfileService;

  public setDependencies(profileService?: DesktopAppProfileService): void {
    this.desktopAppProfileService = profileService;
  }

  protected ensureService(): DesktopAppProfileService {
    if (!this.desktopAppProfileService) {
      throw new Error('Desktop app profile service not available');
    }
    return this.desktopAppProfileService;
  }

  protected serializeProfile(profile: DesktopAppProfile) {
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
