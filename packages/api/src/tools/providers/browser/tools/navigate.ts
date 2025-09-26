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
    return 'Navigate to a URL in an existing browser session. Captures full page data including HTML, network requests, console logs, asset references, and a screenshot for visual analysis.';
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
          description: 'Browser session ID to use for navigation'
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to'
        },
        waitFor: {
          type: 'string',
          description: 'Wait condition: domcontentloaded, load, or networkidle',
          enum: ['domcontentloaded', 'load', 'networkidle'],
          default: 'load'
        },
        timeoutMs: {
          type: 'number',
          description: 'Navigation timeout in milliseconds (defaults to 10 seconds)',
          default: 10000
        },
        captureData: {
          type: 'boolean',
          description: 'Whether to capture full page data after navigation',
          default: true
        }
      },
      required: ['sessionId', 'url']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }

    if (!args.url) {
      throw new Error('url parameter is required');
    }

    try {
      new URL(args.url);
    } catch {
      throw new Error('url must be a valid URL');
    }

    if (args.waitFor && !['domcontentloaded', 'load', 'networkidle'].includes(args.waitFor)) {
      throw new Error('waitFor must be one of: domcontentloaded, load, networkidle');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const session = this.browserService.getSession(args.sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `❌ Browser session not found: ${args.sessionId}. Use \`open_browser\` first to create a session.`
          }],
          isError: true
        };
      }

      console.log(`🌐 [Navigate] Navigating to: ${args.url} (session: ${args.sessionId})`);

      const waitFor = args.waitFor || 'load'; // Changed from 'domcontentloaded' to 'load'
      const timeoutMs = args.timeoutMs || this.suggestedTimeout;

      // Navigate to the URL
      await session.page.goto(args.url, {
        waitUntil: waitFor as any,
        timeout: timeoutMs
      });

      // Wait for page to stabilize
      await session.page.waitForTimeout(2000);

      const title = await session.page.title();
      const currentUrl = session.page.url();

      let capturePath: string | undefined;
      let pageOverview: any = null;
      let screenshotPath: string | null = null;

      // Capture screenshot first
      console.log(`📸 [Navigate] Capturing screenshot for: ${currentUrl}`);
      screenshotPath = await this.browserService.captureScreenshot(args.sessionId);

      // Extract page overview for analysis
      console.log(`🔍 [Navigate] Extracting page overview for: ${currentUrl}`);
      pageOverview = await this.browserService.extractPageOverview(args.sessionId);

      // Capture full page data if requested
      if (args.captureData !== false) {
        console.log(`📄 [Navigate] Capturing page data for: ${currentUrl}`);
        capturePath = await this.browserService.saveFullPageCapture(args.sessionId, args.url);
      }

      const sessionStats = this.browserService.getSessionStats(args.sessionId);

      console.log(`✅ [Navigate] Navigation completed: ${title}`);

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
**Session**: ${args.sessionId}${screenshotText}
${overviewText}

${args.captureData !== false ? `**Page Data Captured**:
- HTML content saved
- Network requests: ${sessionStats?.networkRequests || 0}
- Console logs: ${sessionStats?.consoleLogs || 0}
- Inline styles and scripts extracted
- External asset references catalogued
- Screenshot captured

**Capture Location**: \`${capturePath}\`` : '**Note**: Page data capture was disabled'}

The page is now loaded and ready for interaction. Use \`browser-analyze\` to analyze the page visually and get clickable coordinates, then use \`click\` with x,y coordinates or \`type\` tools to interact.`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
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
}