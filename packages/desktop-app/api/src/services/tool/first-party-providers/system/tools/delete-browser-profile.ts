import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class DeleteBrowserProfileTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_delete_browser_profile';
  }

  get name(): string {
    return 'p1_delete_browser_profile';
  }

  get description(): string {
    return 'Delete a browser profile by ID. Managed/system profiles cannot be deleted.';
  }

  get shortDescription(): string {
    return 'Delete a browser profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-profile-builder';
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to delete a browser profile.');
    }

    try {
      this.logExecution('Deleting browser profile', { profileId });

      const service = this.ensureService();
      await service.deleteProfile(profileId);

      return this.createSuccessResult(
        { success: true, message: 'Profile deleted successfully' },
        `Browser profile "${profileId}" has been deleted.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('not found')) {
        return this.createErrorResult(`Browser profile not found: ${profileId}`);
      }
      return this.createErrorResult(`Failed to delete browser profile: ${message}`);
    }
  }
}
