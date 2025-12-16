import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

/**
 * Close a browser session by its session ID or window ID.
 */
export class CloseBrowserSessionTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_close_browser_session';
  }

  get name(): string {
    return 'p1_close_browser_session';
  }

  get displayName(): string {
    return 'Close Browser Session';
  }

  get description(): string {
    return 'Close a specific browser session by session ID or window ID. This will close the browser window and clean up associated resources.';
  }

  get shortDescription(): string {
    return 'Close a browser session';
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
        sessionId: {
          type: 'string',
          description: 'Session ID to close',
        },
        windowId: {
          type: 'string',
          description: 'Window ID to close (alternative to sessionId)',
        },
      },
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        sessionId: { type: 'string' },
        windowId: { type: 'string' },
      },
      required: ['success'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { sessionId, windowId } = args;

    if (!sessionId && !windowId) {
      return this.createErrorResult(
        'Either sessionId or windowId is required to close a browser session.'
      );
    }

    try {
      this.logExecution('Closing browser session', { sessionId, windowId });

      const browserService = this.ensureBrowserService();

      // If windowId is provided, close by window ID
      if (windowId && typeof windowId === 'string') {
        const closed = await browserService.closeByWindowId(windowId);
        if (closed) {
          return this.createSuccessResult(
            { success: true, windowId },
            `Successfully closed browser session with window ID: ${windowId}`
          );
        } else {
          return this.createErrorResult(
            `No active browser session found with window ID: ${windowId}`
          );
        }
      }

      // Close by session ID
      if (sessionId && typeof sessionId === 'string') {
        // Find the session to get its details
        const sessions = browserService.listSessions();
        const session = sessions.find(s => s.sessionId === sessionId);

        if (!session) {
          return this.createErrorResult(
            `No active browser session found with session ID: ${sessionId}`
          );
        }

        await browserService.closeSession(sessionId, session.agentId, session.windowId);

        return this.createSuccessResult(
          { success: true, sessionId, windowId: session.windowId },
          `Successfully closed browser session: ${sessionId}`
        );
      }

      return this.createErrorResult('Invalid parameters provided.');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to close browser session: ${message}`);
    }
  }
}
