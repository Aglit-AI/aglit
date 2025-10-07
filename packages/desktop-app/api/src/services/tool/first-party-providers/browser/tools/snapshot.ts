import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Snapshot tool - captures complete browser state for user flow recreation
 */
@injectable()
export class SnapshotTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService
  ) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_snapshot';
  }

  get name(): string {
    return '1p_browser_snapshot';
  }

  get description(): string {
    return 'Capture a complete snapshot of the current browser state including all page data, network activity, console logs, and user actions timeline. Use this to create a comprehensive checkpoint for recreating user flows, debugging, or sharing complete browser context. This captures everything not automatically saved by other tools.';
  }

  get shortDescription(): string {
    return 'Capture complete browser state snapshot';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Debugging'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        description: {
          type: 'string',
          description: 'Optional description of what this snapshot captures (e.g., "Before login", "After form submission")'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // sessionId derived from MCP context
  }

  protected async executeWithBrowser(args: any, context?: ToolExecutionContext): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;

    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required via MCP context to capture a snapshot.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        const result: CallToolResult = {
          content: [{
            type: 'text',
            text: `❌ ${missingIdText} Use 'open_browser' or 'navigate' to create a session before taking a snapshot.`
          }],
          isError: true
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      const { description } = args;

      console.log(`📸 [Snapshot] Creating comprehensive snapshot for session: ${sessionId}`);
      if (description) {
        console.log(`📝 [Snapshot] Description: ${description}`);
      }

      // Capture current page state
      const title = await session.page.title();
      const currentUrl = session.page.url();

      // Extract detailed page overview
      console.log(`🔍 [Snapshot] Extracting page overview...`);
      const pageOverview = await this.browserService.extractPageOverview(sessionId);
      const humanReadableContent = typeof pageOverview?.pageText === 'string'
        ? pageOverview.pageText.slice(0, 2000)
        : undefined;

      const structure = pageOverview?.structure ?? {
        headings: [],
        links: [],
        forms: [],
        buttons: [],
        images: []
      };

      // Get session statistics
      const sessionStats = this.browserService.getSessionStats(sessionId);

      // Get video recording status if available
      const isRecording = session.page.video() !== null;

      console.log(`✅ [Snapshot] Snapshot created successfully`);

      // Format snapshot summary
      const snapshotSummary = {
        timestamp: new Date().toISOString(),
        description: description || 'Manual snapshot',
        session: {
          id: sessionId,
          createdAt: session.createdAt.toISOString(),
          agentId: session.agentId,
          browserProfile: session.browserProfileId || 'default'
        },
        page: {
          url: currentUrl,
          title: title,
          headings: structure.headings.length,
          links: structure.links.length,
          forms: structure.forms.length,
          buttons: structure.buttons.length,
          images: structure.images.length
        },
        activity: {
          networkRequests: sessionStats.networkRequests,
          consoleLogs: sessionStats.consoleLogs,
          userActions: session.userActions.length,
          videoRecording: isRecording ? 'active' : 'inactive'
        },
        capturePath: 'Attached via capture metadata'
      };

      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `📸 **Snapshot Created Successfully!**

**Snapshot Details**:
- **Timestamp**: ${snapshotSummary.timestamp}
- **Description**: ${snapshotSummary.description}
- **Session**: ${snapshotSummary.session.id} (agent: ${snapshotSummary.session.agentId})

**Page State**:
- **URL**: ${snapshotSummary.page.url}
- **Title**: ${snapshotSummary.page.title}
- **Elements**: ${snapshotSummary.page.headings} headings, ${snapshotSummary.page.links} links, ${snapshotSummary.page.forms} forms, ${snapshotSummary.page.buttons} buttons

**Activity Captured**:
- **Network Requests**: ${snapshotSummary.activity.networkRequests} total
- **Console Logs**: ${snapshotSummary.activity.consoleLogs} total
- **User Actions**: ${snapshotSummary.activity.userActions} total
- **Video Recording**: ${snapshotSummary.activity.videoRecording}

This snapshot contains:
✅ Full page HTML and assets
✅ Screenshot of current state
✅ Complete network request logs
✅ Console output
✅ User interaction timeline
✅ Trace data for replay

**Use Cases**:
- 🔄 Recreate user flows from captured data
- 🐛 Debug issues with complete context
- 📤 Share complete browser state
- 🎯 Resume work from exact checkpoint`
        }],
        isError: false,
        _meta: {
          snapshot: snapshotSummary,
          sessionId,
          timestamp: snapshotSummary.timestamp,
          humanReadableContent
        }
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl
      };

    } catch (error) {
      console.error(`❌ [Snapshot] Error: ${error}`);
      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `Error creating snapshot: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true
      };
    }
  }
}
