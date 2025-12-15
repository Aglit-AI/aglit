import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { TerminalSession } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

export class CloseTerminalProfileResourcesTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_close_terminal_profile_resources';
  }

  get name(): string {
    return 'p1_close_terminal_profile_resources';
  }

  get description(): string {
    return 'Close all active terminal resources (windows, processes) for a profile or specific session.';
  }

  get shortDescription(): string {
    return 'Close terminal profile resources';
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
          description: 'ID of the terminal profile to close resources for',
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
      return this.createErrorResult('profileId is required to close terminal profile resources.');
    }

    try {
      this.logExecution('Closing terminal profile resources', { profileId, sessionId });

      const profileService = this.ensureService();
      const terminalService = this.ensureTerminalService();

      // Get sessions to close - either all for profile or filtered by sessionId
      const allSessions = terminalService.listSessions();
      let sessionsToClose = allSessions.filter((s: TerminalSession) => s.profileId === profileId);

      if (sessionId && typeof sessionId === 'string') {
        sessionsToClose = sessionsToClose.filter((s: TerminalSession) => s.sessionId === sessionId);
      }

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const session of sessionsToClose) {
        try {
          // Close terminal session via terminal service
          await terminalService.closeTerminal(session.windowId);
          profileService.unregisterResource(profileId, session.windowId);
          closedResources.push(session.windowId);
        } catch (error) {
          failedResources.push({
            resourceId: session.windowId,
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
      return this.createErrorResult(`Failed to close terminal profile resources: ${message}`);
    }
  }
}
