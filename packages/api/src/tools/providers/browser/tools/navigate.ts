import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Navigate tool - navigates to a URL and captures page data
 */
@injectable()
export class NavigateTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'navigate';
  }

  get name(): string {
    return 'Navigate';
  }

  get description(): string {
    return 'Navigate to a URL. Creates a new browser session if one doesn\'t exist. Always captures full page data including HTML, network requests, console logs, asset references, and a screenshot for visual analysis.';
  }

  get suggestedTimeout(): number {
    return 10000; // 10 seconds
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to use for navigation (will create if doesn\'t exist)',
          default: 'default'
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to'
        },
        timeoutMs: {
          type: 'number',
          description: 'Navigation timeout in milliseconds (defaults to 10 seconds)',
          default: 10000
        }
      },
      required: ['url']
    };
  }

  validateArgs(args: any): void {
    if (!args.url) {
      throw new Error('url parameter is required');
    }

    try {
      new URL(args.url);
    } catch {
      throw new Error('url must be a valid URL');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      // Use default session ID if not provided
      const sessionId = args.sessionId || 'default';

      // Get or create session
      let session = this.browserService.getSession(sessionId);

      if (!session) {
        console.log(`🔧 [Navigate] Session ${sessionId} not found, creating new browser session`);
        session = await this.browserService.getOrCreateSession(sessionId, {
          headless: false,
          browserProfileId: args.browserProfileId
        }, args.agentId);
        console.log(`✅ [Navigate] Created new browser session: ${sessionId}`);
      }

      console.log(`🌐 [Navigate] Navigating to: ${args.url} (session: ${sessionId})`);

      const timeoutMs = args.timeoutMs || this.suggestedTimeout;

      // Navigate to the URL using fastest wait condition
      await session.page.goto(args.url, {
        waitUntil: 'domcontentloaded',
        timeout: timeoutMs
      });

      // Wait for page to stabilize
      await session.page.waitForTimeout(2000);

      const title = await session.page.title();
      const currentUrl = session.page.url();

      let capturePath: string | undefined;
      let pageOverview: any = null;
      let screenshotPath: string | null = null;

      // Get session path for proper file organization
      const agentId = args.agentId || context?.agentId;
      let sessionPath: string | undefined;
      if (agentId) {
        const { container } = require('tsyringe');
        const storageManager = container.resolve('StorageManager');
        sessionPath = await storageManager.getBrowserSessionPath(sessionId, agentId);
      }

      // Capture screenshot first (with correct session path)
      console.log(`📸 [Navigate] Capturing screenshot for: ${currentUrl}`);
      screenshotPath = await this.browserService.captureScreenshot(sessionId, sessionPath);

      // Extract page overview for analysis
      console.log(`🔍 [Navigate] Extracting page overview for: ${currentUrl}`);
      pageOverview = await this.browserService.extractPageOverview(sessionId);

      // Always capture full page data (network requests, assets, etc.)
      console.log(`📄 [Navigate] Capturing page data for: ${currentUrl}`);
      capturePath = await this.browserService.saveFullPageCapture(sessionId, args.url);

      const sessionStats = this.browserService.getSessionStats(sessionId);

      console.log(`✅ [Navigate] Navigation completed: ${title}`);

      // Save session logs to disk for analysis
      await this.saveNavigationLogs(session, args.agentId, sessionPath);

      // Take trace snapshot after navigation
      await this.browserService.takeTraceSnapshot(sessionId);

      // Format page overview for display
      const overviewText = pageOverview ? `
**Page Overview**:
- **Headings**: ${pageOverview.structure.headings.length} found (${pageOverview.structure.headings.slice(0, 3).map((h: any) => `${h.tag}: "${h.text}"`).join(', ')})
- **Links**: ${pageOverview.structure.links.length} found (${pageOverview.structure.links.slice(0, 2).map((l: any) => `"${l.text}"`).join(', ')})
- **Forms**: ${pageOverview.structure.forms.length} found
- **Buttons**: ${pageOverview.structure.buttons.length} found (${pageOverview.structure.buttons.slice(0, 3).map((b: any) => `"${b.text}"`).join(', ')})
- **Images**: ${pageOverview.structure.images.length} found
- **Body Text Preview**: "${pageOverview.structure.bodyText.substring(0, 200)}..."

**Recent Activity**:
- Network requests: ${pageOverview.activity.networkRequests.length} recent
- Console logs: ${pageOverview.activity.consoleLogs.length} recent` : '';

      const screenshotText = screenshotPath ? `\n**Screenshot**: ${screenshotPath.split('/').pop()} (captured for visual analysis)` : '';

      return {
        content: [{
          type: 'text',
          text: `🎯 Navigation completed successfully!

**Page**: ${title}
**URL**: ${currentUrl}
**Session**: ${sessionId}${screenshotText}
${overviewText}

**Page Data Captured**:
- HTML content saved
- Network requests: ${sessionStats?.networkRequests || 0}
- Console logs: ${sessionStats?.consoleLogs || 0}
- Inline styles and scripts extracted
- External asset references catalogued
- Screenshot captured

**Capture Location**: \`${capturePath}\`

The page is now loaded and ready for interaction. Use \`browser-analyze\` to analyze the page visually and get clickable coordinates, then use \`click\` with x,y coordinates or \`type\` tools to interact.`
        }],
        isError: false,
        _meta: {
          sessionId: sessionId,
          url: currentUrl,
          title,
          capturePath,
          screenshotPath,
          sessionStats,
          pageOverview
        }
      };

    } catch (error) {
      console.error(`❌ [Navigate] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error during navigation: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

  /**
   * Save navigation session logs to disk for analysis
   */
  private async saveNavigationLogs(session: any, agentId: string, sessionPath?: string): Promise<void> {
    try {
      if (!agentId) {
        console.warn(`⚠️ [Navigate] No agentId provided, skipping log save`);
        return;
      }

      // Get session folder path if not provided
      let resolvedSessionPath = sessionPath;
      if (!resolvedSessionPath) {
        const { container } = require('tsyringe');
        const storageManager = container.resolve('StorageManager');
        resolvedSessionPath = await storageManager.getBrowserSessionPath(session.sessionId, agentId);
      }

      // Ensure directory exists
      await require('fs').promises.mkdir(resolvedSessionPath, { recursive: true });

      // Prepare all file operations
      const networkLogsPath = require('path').join(resolvedSessionPath, 'network-logs.json');
      const consoleLogsPath = require('path').join(resolvedSessionPath, 'console-logs.json');
      const metadataPath = require('path').join(resolvedSessionPath, 'page-metadata.json');

      // Get page metadata (need to await these first)
      const title = await session.page.title();
      const currentUrl = session.page.url();
      const metadata = {
        sessionId: session.sessionId,
        agentId: agentId,
        title,
        url: currentUrl,
        timestamp: new Date().toISOString(),
        networkRequestsCount: session.networkLogs.length,
        consoleLogsCount: session.consoleLogs.length
      };

      // Write all files in parallel
      await Promise.all([
        require('fs').promises.writeFile(
          networkLogsPath,
          JSON.stringify(session.networkLogs, null, 2),
          'utf-8'
        ),
        require('fs').promises.writeFile(
          consoleLogsPath,
          JSON.stringify(session.consoleLogs, null, 2),
          'utf-8'
        ),
        require('fs').promises.writeFile(
          metadataPath,
          JSON.stringify(metadata, null, 2),
          'utf-8'
        )
      ]);

      console.log(`📝 [Navigate] Saved session logs: ${session.networkLogs.length} network logs, ${session.consoleLogs.length} console logs to ${resolvedSessionPath}`);
    } catch (error) {
      console.warn(`⚠️ [Navigate] Failed to save session logs:`, error);
    }
  }
}