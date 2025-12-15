import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class CloseBrowserProfileResourcesTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_close_browser_profile_resources';
  }

  get name(): string {
    return 'p1_close_browser_profile_resources';
  }

  get description(): string {
    return 'Close all active browser resources (windows, tabs) for a profile or specific session.';
  }

  get shortDescription(): string {
    return 'Close browser profile resources';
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
          description: 'ID of the browser profile to close resources for',
        },
        sessionId: {
          type: 'string',
          description: 'Optional session ID to close resources for a specific session only',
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
        success: { type: 'boolean' },
        closedCount: { type: 'integer' },
        closedResources: {
          type: 'array',
          items: { type: 'string' },
        },
        failedResources: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              resourceId: { type: 'string' },
              error: { type: 'string' },
            },
          },
        },
      },
      required: ['success', 'closedCount'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId, sessionId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to close browser profile resources.');
    }

    try {
      this.logExecution('Closing browser profile resources', { profileId, sessionId });

      const profileService = this.ensureService();
      const browserService = this.ensureBrowserService();

      let resources;
      if (sessionId && typeof sessionId === 'string') {
        // Get resources for specific session
        resources = profileService.getResourcesForSession(sessionId);
      } else {
        // Get all resources for the profile
        resources = profileService.getActiveResources(profileId);
      }

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          // Close browser session via browser service
          await browserService.closeSession(resource.sessionId, resource.resourceId);
          profileService.unregisterResource(profileId, resource.resourceId);
          closedResources.push(resource.resourceId);
        } catch (error) {
          failedResources.push({
            resourceId: resource.resourceId,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }

      const result = {
        success: failedResources.length === 0,
        closedCount: closedResources.length,
        closedResources,
        failedResources,
      };

      const message = failedResources.length === 0
        ? `Successfully closed ${closedResources.length} resource(s).`
        : `Closed ${closedResources.length} resource(s), ${failedResources.length} failed.`;

      return this.createSuccessResult(result, message);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to close browser profile resources: ${message}`);
    }
  }
}
