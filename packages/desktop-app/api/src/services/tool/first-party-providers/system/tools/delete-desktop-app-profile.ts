import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from '../base-desktop-app-profile-builder-tool';

export class DeleteDesktopAppProfileTool extends BaseDesktopAppProfileBuilderTool {
  get id(): string {
    return 'p1_system_delete_desktop_app_profile';
  }

  get name(): string {
    return 'p1_delete_desktop_app_profile';
  }

  get description(): string {
    return 'Delete a desktop app profile by ID. Managed/system profiles cannot be deleted.';
  }

  get shortDescription(): string {
    return 'Delete a desktop app profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Apps'];
  }

  get providerId(): string {
    return 'desktop-app-profile-builder';
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to delete a desktop app profile.');
    }

    try {
      this.logExecution('Deleting desktop app profile', { profileId });

      const service = this.ensureService();
      await service.deleteProfile(profileId);

      return this.createSuccessResult(
        { success: true, message: 'Profile deleted successfully' },
        `Desktop app profile "${profileId}" has been deleted.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('not found')) {
        return this.createErrorResult(`Desktop app profile not found: ${profileId}`);
      }
      return this.createErrorResult(`Failed to delete desktop app profile: ${message}`);
    }
  }
}
