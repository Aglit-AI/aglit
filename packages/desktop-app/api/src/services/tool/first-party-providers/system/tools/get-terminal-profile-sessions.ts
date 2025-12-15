import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { TerminalSession } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

export class GetTerminalProfileSessionsTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_get_terminal_profile_sessions';
  }

  get name(): string {
    return 'p1_get_terminal_profile_sessions';
  }

  get description(): string {
    return 'Get all active terminal sessions associated with a specific profile.';
  }

  get shortDescription(): string {
    return 'Get sessions for terminal profile';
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
          description: 'ID of the terminal profile to get sessions for',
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
          description: 'Array of active terminal sessions for this profile',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string' },
              windowId: { type: 'string' },
              profileId: { type: 'string' },
              agentId: { type: 'string' },
              workingDirectory: { type: 'string' },
              shell: { type: 'string' },
              isActive: { type: 'boolean' },
              createdAt: { type: 'string', format: 'date-time' },
              lastActivity: { type: 'string', format: 'date-time' },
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
      return this.createErrorResult('profileId is required to get terminal profile sessions.');
    }

    try {
      this.logExecution('Getting terminal profile sessions', { profileId });

      const profileService = this.ensureService();
      const terminalService = this.ensureTerminalService();

      // Verify profile exists
      const profile = await profileService.getProfile(profileId);
      if (!profile) {
        return this.createErrorResult(`Terminal profile not found: ${profileId}`);
      }

      // Get all sessions and filter by profile
      const allSessions = terminalService.listSessions();
      const profileSessions = allSessions
        .filter((session: TerminalSession) => session.profileId === profileId)
        .map((session: TerminalSession) => ({
          sessionId: session.sessionId,
          windowId: session.windowId,
          profileId: session.profileId,
          agentId: session.agentId,
          workingDirectory: session.workingDirectory,
          shell: session.shell,
          isActive: session.isActive,
          createdAt: session.createdAt.toISOString(),
          lastActivity: session.lastActivity.toISOString(),
        }));

      return this.createSuccessResult(
        { sessions: profileSessions, total: profileSessions.length },
        `Found ${profileSessions.length} active session(s) for profile "${profile.name}".`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get terminal profile sessions: ${message}`);
    }
  }
}
