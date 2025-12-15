import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class GetBrowserProfileSessionsTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_browser_profile_sessions';
  }

  get name(): string {
    return 'p1_get_browser_profile_sessions';
  }

  get description(): string {
    return 'Get all active browser sessions associated with a specific profile.';
  }

  get shortDescription(): string {
    return 'Get sessions for browser profile';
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
          description: 'ID of the browser profile to get sessions for',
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
        sessions: {
          type: 'array',
          description: 'Array of active browser sessions for this profile',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string' },
              browserProfileId: { type: 'string' },
              agentId: { type: 'string' },
              createdAt: { type: 'string', format: 'date-time' },
            },
          },
        },
        total: {
          type: 'integer',
          description: 'Total number of sessions',
        },
      },
      required: ['sessions', 'total'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to get browser profile sessions.');
    }

    try {
      this.logExecution('Getting browser profile sessions', { profileId });

      const profileService = this.ensureService();
      const browserService = this.ensureBrowserService();

      // Verify profile exists
      const profile = await profileService.getProfile(profileId);
      if (!profile) {
        return this.createErrorResult(`Browser profile not found: ${profileId}`);
      }

      // Get sessions for this profile from browser service
      const sessions = await browserService.getSessionsForProfile(profileId);

      return this.createSuccessResult(
        { sessions, total: sessions.length },
        `Found ${sessions.length} active session(s) for profile "${profile.name}".`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get browser profile sessions: ${message}`);
    }
  }
}
