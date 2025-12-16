import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

/**
 * List all active browser sessions across all profiles.
 * Each session is tracked by sessionId, profileId, and windowId.
 */
export class ListBrowserSessionsTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_list_browser_sessions';
  }

  get name(): string {
    return 'p1_list_browser_sessions';
  }

  get displayName(): string {
    return 'List Browser Sessions';
  }

  get description(): string {
    return 'List all active browser sessions across all profiles. Returns session IDs, profile IDs, window IDs, and current URLs.';
  }

  get shortDescription(): string {
    return 'List all browser sessions';
  }

  get categories(): string[] {
    return ['Sessions', 'Browser'];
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
          description: 'Optional profile ID to filter sessions by',
        },
        agentId: {
          type: 'string',
          description: 'Optional agent ID to filter sessions by',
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
          description: 'Array of active browser sessions',
          items: {
            type: 'object',
            properties: {
              sessionId: { type: 'string', description: 'Unique session identifier' },
              profileId: { type: 'string', description: 'Browser profile ID' },
              windowId: { type: 'string', description: 'Browser window identifier' },
              agentId: { type: 'string', description: 'Agent that owns this session' },
              url: { type: 'string', description: 'Current URL' },
              title: { type: 'string', description: 'Current page title' },
              createdAt: { type: 'string', description: 'When session was created' },
              runtime: { type: 'string', description: 'Browser runtime (chrome, safari, etc.)' },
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
    const { profileId, agentId } = args;

    try {
      this.logExecution('Listing browser sessions', { profileId, agentId });

      const browserService = this.ensureBrowserService();
      let sessions = browserService.listSessions();

      // Filter by profileId if provided
      if (profileId && typeof profileId === 'string') {
        sessions = sessions.filter(s => s.browserProfileId === profileId);
      }

      // Filter by agentId if provided
      if (agentId && typeof agentId === 'string') {
        sessions = sessions.filter(s => s.agentId === agentId);
      }

      // Map to response format
      const sessionList = sessions.map(s => ({
        sessionId: s.sessionId,
        profileId: s.browserProfileId || null,
        windowId: s.windowId,
        agentId: s.agentId,
        url: s.currentUrl || null,
        title: s.currentTitle || null,
        createdAt: s.createdAt.toISOString(),
        runtime: s.runtime,
      }));

      return this.createSuccessResult(
        { sessions: sessionList, total: sessionList.length },
        `Found ${sessionList.length} active browser session(s).`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list browser sessions: ${message}`);
    }
  }
}
