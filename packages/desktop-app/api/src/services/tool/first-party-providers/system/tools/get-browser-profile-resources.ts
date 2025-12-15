import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class GetBrowserProfileResourcesTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_browser_profile_resources';
  }

  get name(): string {
    return 'p1_get_browser_profile_resources';
  }

  get description(): string {
    return 'Get all active resources (browser windows, tabs) associated with a browser profile or session.';
  }

  get shortDescription(): string {
    return 'Get browser profile resources';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the browser profile to get resources for',
        },
        sessionId: {
          type: 'string',
          description: 'Optional session ID to filter resources by specific session',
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
          description: 'Array of active browser resources',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string' },
              resourceId: { type: 'string' },
              agentId: { type: 'string' },
              url: { type: 'string' },
              windowId: { type: 'string' },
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
    const { profileId, sessionId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to get browser profile resources.');
    }

    try {
      this.logExecution('Getting browser profile resources', { profileId, sessionId });

      const profileService = this.ensureService();

      let resources;
      if (sessionId && typeof sessionId === 'string') {
        // Get resources for specific session
        resources = profileService.getResourcesForSession(sessionId);
      } else {
        // Get all resources for the profile
        resources = profileService.getActiveResources(profileId);
      }

      return this.createSuccessResult(
        { resources, total: resources.length },
        `Found ${resources.length} active resource(s) for profile "${profileId}"${sessionId ? ` (session: ${sessionId})` : ''}.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get browser profile resources: ${message}`);
    }
  }
}
