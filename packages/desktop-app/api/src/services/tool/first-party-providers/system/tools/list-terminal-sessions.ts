import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

/**
 * List all active terminal sessions across all profiles.
 * Each session is tracked by sessionId, profileId, and windowId.
 */
export class ListTerminalSessionsTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_list_terminal_sessions';
  }

  get name(): string {
    return 'p1_list_terminal_sessions';
  }

  get displayName(): string {
    return 'List Terminal Sessions';
  }

  get description(): string {
    return 'List all active terminal sessions across all profiles. Returns session IDs, profile IDs, window IDs, and working directories.';
  }

  get shortDescription(): string {
    return 'List all terminal sessions';
  }

  get categories(): string[] {
    return ['Sessions', 'Terminal'];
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
          description: 'Optional profile ID to filter sessions by',
        },
        agentId: {
          type: 'string',
          description: 'Optional agent ID to filter sessions by',
        },
        activeOnly: {
          type: 'boolean',
          description: 'Only return active sessions (default: true)',
          default: true,
        },
      },
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        sessions: {
          type: 'array',
          description: 'Array of terminal sessions',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string', description: 'Unique session identifier' },
              profileId: { type: 'string', description: 'Terminal profile ID' },
              windowId: { type: 'string', description: 'Terminal window identifier' },
              agentId: { type: 'string', description: 'Agent that owns this session' },
              workingDirectory: { type: 'string', description: 'Current working directory' },
              shell: { type: 'string', description: 'Shell being used' },
              executionMode: {
                type: 'string',
                description: 'Execution mode (native or container)',
              },
              isActive: { type: 'boolean', description: 'Whether session is active' },
              createdAt: { type: 'string', description: 'When session was created' },
              lastActivity: { type: 'string', description: 'Last activity timestamp' },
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
    const { profileId, agentId, activeOnly = true } = args;

    try {
      this.logExecution('Listing terminal sessions', { profileId, agentId, activeOnly });

      const terminalService = this.ensureTerminalService();
      let sessions = terminalService.listSessions();

      // Filter by activeOnly if requested
      if (activeOnly) {
        sessions = sessions.filter(s => s.isActive);
      }

      // Filter by profileId if provided
      if (profileId && typeof profileId === 'string') {
        sessions = sessions.filter(s => s.profileId === profileId);
      }

      // Filter by agentId if provided
      if (agentId && typeof agentId === 'string') {
        sessions = sessions.filter(s => s.agentId === agentId);
      }

      // Map to response format
      const sessionList = sessions.map(s => ({
        sessionId: s.sessionId,
        profileId: s.profileId || null,
        windowId: s.windowId,
        agentId: s.agentId || null,
        workingDirectory: s.workingDirectory,
        shell: s.shell,
        executionMode: s.executionMode,
        isActive: s.isActive,
        createdAt: s.createdAt.toISOString(),
        lastActivity: s.lastActivity.toISOString(),
      }));

      return this.createSuccessResult(
        { sessions: sessionList, total: sessionList.length },
        `Found ${sessionList.length} terminal session(s).`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list terminal sessions: ${message}`);
    }
  }
}
