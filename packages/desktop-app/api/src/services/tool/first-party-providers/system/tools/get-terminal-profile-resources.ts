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
