import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

export class GetTerminalProfileResourcesTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_terminal_profile_resources';
  }

  get name(): string {
    return 'p1_get_terminal_profile_resources';
  }

  get description(): string {
    return 'Get all active resources (terminal windows, processes) associated with a terminal profile or session.';
  }

  get shortDescription(): string {
    return 'Get terminal profile resources';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'terminal-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the terminal profile to get resources for',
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
          description: 'Array of active terminal resources',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string' },
              resourceId: { type: 'string' },
              agentId: { type: 'string' },
              windowId: { type: 'string' },
              workingDirectory: { type: 'string' },
              shell: { type: 'string' },
              isActive: { type: 'boolean' },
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
      return this.createErrorResult('profileId is required to get terminal profile resources.');
    }

    try {
      this.logExecution('Getting terminal profile resources', { profileId, sessionId });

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
      return this.createErrorResult(`Failed to get terminal profile resources: ${message}`);
    }
  }
}
