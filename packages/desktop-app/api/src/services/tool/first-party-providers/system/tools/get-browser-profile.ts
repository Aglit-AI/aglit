import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class GetBrowserProfileTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_browser_profile';
  }

  get name(): string {
    return 'p1_get_browser_profile';
  }

  get description(): string {
    return 'Retrieve the full configuration for a browser profile by ID, including security settings and metadata.';
  }

  get shortDescription(): string {
    return 'Inspect browser profile configuration';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the browser profile to inspect',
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
          description: 'Serialized browser profile with ISO timestamps and version metadata',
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
      return this.createErrorResult('profileId is required to load a browser profile.');
    }

    try {
      this.logExecution('Fetching browser profile', { profileId });

      const service = this.ensureService();
      const profile = await service.getProfile(profileId);

      if (!profile) {
        return this.createErrorResult(`Browser profile not found: ${profileId}`);
      }

      const serialized = this.serializeProfile(profile);

      return this.createSuccessResult(
        { profile: serialized },
        `Browser profile details:\n\n${JSON.stringify(serialized, null, 2)}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get browser profile: ${message}`);
    }
  }
}
