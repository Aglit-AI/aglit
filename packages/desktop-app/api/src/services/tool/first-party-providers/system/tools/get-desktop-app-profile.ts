import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from '../base-desktop-app-profile-builder-tool';

export class GetDesktopAppProfileTool extends BaseDesktopAppProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_desktop_app_profile';
  }

  get name(): string {
    return 'p1_get_desktop_app_profile';
  }

  get description(): string {
    return 'Return the current configuration for a desktop app profile, including allowed app IDs and metadata.';
  }

  get shortDescription(): string {
    return 'Inspect desktop app profile settings';
  }

  get categories(): string[] {
    return ['Profiles', 'Apps'];
  }

  get providerId(): string {
    return 'desktop-app-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the desktop app profile to inspect',
        },
      },
      required: ['profileId'],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profile: {
          type: 'object',
          description: 'Serialized desktop app profile with ISO timestamps',
        },
      },
      required: ['profile'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to load a desktop app profile.');
    }

    try {
      this.logExecution('Fetching desktop app profile', { profileId });

      const service = this.ensureService();
      const profile = await service.getProfile(profileId);

      if (!profile) {
        return this.createErrorResult(`Desktop app profile not found: ${profileId}`);
      }

      const serialized = this.serializeProfile(profile);

      return this.createSuccessResult(
        { profile: serialized },
        `Desktop app profile details:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get desktop app profile: ${message}`);
    }
  }
}
