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
    return 'Navigate to a URL. Creates a new browser session if one doesn\'t exist. Captures full page data including HTML, network requests, console logs, asset references, and a screenshot for visual analysis.';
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
        },
        captureData: {
          type: 'boolean',
          description: 'Whether to capture full page data after navigation',
          default: true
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
          profileMode: 'isolated'
        });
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

      // Capture screenshot first
      console.log(`📸 [Navigate] Capturing screenshot for: ${currentUrl}`);
      screenshotPath = await this.browserService.captureScreenshot(sessionId);

      // Extract page overview for analysis
      console.log(`🔍 [Navigate] Extracting page overview for: ${currentUrl}`);
      pageOverview = await this.browserService.extractPageOverview(sessionId);

      // Capture full page data if requested
      if (args.captureData !== false) {
        console.log(`📄 [Navigate] Capturing page data for: ${currentUrl}`);
        capturePath = await this.browserService.saveFullPageCapture(sessionId, args.url);
      }

      const sessionStats = this.browserService.getSessionStats(sessionId);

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
**Session**: ${sessionId}${screenshotText}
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
}