import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from '../base-desktop-app-profile-builder-tool';

export class CloseDesktopAppProfileResourcesTool extends BaseDesktopAppProfileBuilderTool {
  get id(): string {
    return 'p1_system_close_desktop_app_profile_resources';
  }

  get name(): string {
    return 'p1_close_desktop_app_profile_resources';
  }

  get description(): string {
    return 'Close active desktop app resources for a profile. Note: This only clears the tracking of resources; actual app windows may remain open.';
  }

  get shortDescription(): string {
    return 'Close desktop app profile resources';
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
          description: 'ID of the desktop app profile to close resources for',
        },
        resourceIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific resource IDs to close (all if omitted)',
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
    const { profileId, resourceIds } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to close desktop app profile resources.');
    }

    try {
      this.logExecution('Closing desktop app profile resources', { profileId, resourceIds });

      const profileService = this.ensureService();

      // Get resources to close
      let resources = profileService.getActiveResources(profileId);

      if (resourceIds && Array.isArray(resourceIds) && resourceIds.length > 0) {
        resources = resources.filter(r => resourceIds.includes(r.resourceId));
      }

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          // Unregister the resource from tracking
          // Note: Desktop app resources don't have a direct "close" mechanism like browsers/terminals
          // The profile service tracks resources but doesn't control the actual apps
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
        ? `Successfully cleared ${closedResources.length} resource(s) from tracking.`
        : `Cleared ${closedResources.length} resource(s), ${failedResources.length} failed.`;

      return this.createSuccessResult(result, message);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to close desktop app profile resources: ${message}`);
    }
  }
}
