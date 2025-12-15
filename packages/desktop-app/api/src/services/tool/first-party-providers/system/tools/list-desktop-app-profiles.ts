import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from '../base-desktop-app-profile-builder-tool';

export class ListDesktopAppProfilesTool extends BaseDesktopAppProfileBuilderTool {
  get id(): string {
    return 'p1_system_list_desktop_app_profiles';
  }

  get name(): string {
    return 'p1_list_desktop_app_profiles';
  }

  get description(): string {
    return 'List all available desktop app profiles with their configurations and security settings.';
  }

  get shortDescription(): string {
    return 'List all desktop app profiles';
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
      properties: {},
      required: [],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profiles: {
          type: 'array',
          description: 'Array of desktop app profiles',
        },
        total: {
          type: 'integer',
          description: 'Total number of profiles',
        },
      },
      required: ['profiles', 'total'],
    };
    return schema;
  }

  async execute(
    _args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.logExecution('Listing desktop app profiles');

      const service = this.ensureService();
      const profiles = await service.listProfiles();

      const serializedProfiles = profiles.map(profile => this.serializeProfile(profile));

      return this.createSuccessResult(
        { profiles: serializedProfiles, total: serializedProfiles.length },
        `Found ${serializedProfiles.length} desktop app profile(s)`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list desktop app profiles: ${message}`);
    }
  }
}
