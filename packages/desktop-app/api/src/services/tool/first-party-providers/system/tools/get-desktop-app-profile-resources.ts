import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from '../base-desktop-app-profile-builder-tool';

export class GetDesktopAppProfileResourcesTool extends BaseDesktopAppProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_desktop_app_profile_resources';
  }

  get name(): string {
    return 'p1_get_desktop_app_profile_resources';
  }

  get description(): string {
    return 'Get all active resources (app windows) associated with a desktop app profile.';
  }

  get shortDescription(): string {
    return 'Get desktop app profile resources';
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
          description: 'ID of the desktop app profile to get resources for',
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
        resources: {
          type: 'array',
          description: 'Array of active desktop app resources',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string' },
              resourceId: { type: 'string' },
              agentId: { type: 'string' },
              appId: { type: 'string' },
              windowId: { type: 'string' },
              windowName: { type: 'string' },
              appName: { type: 'string' },
              registeredAt: { type: 'number' },
            },
          },
        },
        total: {
          type: 'integer',
          description: 'Total number of resources',
        },
      },
      required: ['resources', 'total'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to get desktop app profile resources.');
    }

    try {
      this.logExecution('Getting desktop app profile resources', { profileId });

      const profileService = this.ensureService();

      // Get all resources for the profile
      const resources = profileService.getActiveResources(profileId);

      return this.createSuccessResult(
        { resources, total: resources.length },
        `Found ${resources.length} active resource(s) for profile "${profileId}".`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get desktop app profile resources: ${message}`);
    }
  }
}
