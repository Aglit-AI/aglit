import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * Snapshot tool - captures complete browser state for user flow recreation
 */
@singleton()
export class SnapshotTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_snapshot';
  }

  get name(): string {
    return 'p1_browser_snapshot';
  }

  get displayName(): string {
    return 'Take Browser Snapshot';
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
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are capturing this snapshot (e.g. "checkpoint before login", "verifying form submission").',
        },
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        description: {
          type: 'string',
          description:
            'Optional description of what this snapshot captures (e.g., "Before login", "After form submission")',
        },
      },
      required: [],
    };
  }

  validateArgs(_args: any): void {
    // No required args - reason is optional
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    let sessionId: string | undefined;

    try {
      const agentId = this.resolveAgentId(args, context);
      const session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for browserId "${browserId}". Run the navigate tool first to create one before capturing snapshots.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'snapshot',
            agentId,
            browserId,
          },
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
      const humanReadableContent =
        typeof pageOverview?.pageText === 'string'
          ? pageOverview.pageText.slice(0, 2000)
          : undefined;

      const structure = pageOverview?.structure ?? {
        headings: [],
        links: [],
        forms: [],
        buttons: [],
        images: [],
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
          browserProfile: session.browserProfileId || 'default',
          browserId,
        },
        page: {
          url: currentUrl,
          title: title,
          headings: structure.headings.length,
          links: structure.links.length,
          forms: structure.forms.length,
          buttons: structure.buttons.length,
          images: structure.images.length,
        },
        activity: {
          networkRequests: sessionStats.networkRequests,
          consoleLogs: sessionStats.consoleLogs,
          userActions: session.userActions.length,
          videoRecording: isRecording ? 'active' : 'inactive',
        },
        capturePath: 'Attached via capture metadata',
      };

      const snapshotTimeLabel = snapshotSummary.timestamp.substring(11, 19);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `📸 **Snapshot Created Successfully!**

**Snapshot Details**:
- **Timestamp**: ${snapshotSummary.timestamp}
- **Description**: ${snapshotSummary.description}
- **Session**: ${snapshotSummary.session.id} (agent: ${snapshotSummary.session.agentId})
 - **Session**: ${snapshotSummary.session.id} (agent: ${snapshotSummary.session.agentId})
 - **Browser ID**: ${browserId}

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
- 🎯 Resume work from exact checkpoint`,
          },
        ],
        isError: false,
        metadata: {
          streamLabel: snapshotTimeLabel,
          timestamp: snapshotSummary.timestamp,
        },
        _meta: {
          action: 'snapshot',
          reason: extractReasonFromArgs(args, 'Browser snapshot requested'),
          snapshot: snapshotSummary,
          sessionId,
          browserId,
          timestamp: snapshotSummary.timestamp,
          humanReadableContent,
          streamLabel: snapshotTimeLabel,
        },
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
      };
    } catch (error) {
      console.error(`❌ [Snapshot] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error creating snapshot: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'snapshot',
          browserId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}
