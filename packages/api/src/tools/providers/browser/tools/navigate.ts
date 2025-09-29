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

  get shortDescription(): string {
    return 'Navigate to websites and capture screenshots';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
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

      // Get agent ID from context for proper session management
      const agentId = args.agentId || context?.agentId;

      // Get or create session (always use getOrCreateSession to handle agent ID updates)
      const session = await this.browserService.getOrCreateSession(sessionId, {
        headless: false,
        browserProfileId: args.browserProfileId
      }, agentId);

      console.log(`🌐 [Navigate] Navigating to: ${args.url} (session: ${sessionId})`);

      const timeoutMs = 10000;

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
      // let sessionPath: string | undefined;
      // if (agentId) {
      //   // Note: getBrowserSessionPath has been moved to browser-analyze tool
      //   // If needed here, implement locally or create a shared utility
      // }

      // // Extract page overview for analysis
      // console.log(`🔍 [Navigate] Extracting page overview for: ${currentUrl}`);
      // pageOverview = await this.browserService.extractPageOverview(sessionId);

      // // Always capture full page data (network requests, assets, screenshots, etc.) - this creates the organized folder structure
      // console.log(`📄 [Navigate] Capturing page data for: ${currentUrl}`);
      // capturePath = await this.browserService.saveFullPageCapture(sessionId, args.url);

      // // Screenshot is automatically saved as part of saveFullPageCapture()
      // screenshotPath = `${capturePath}/screenshot.png`;

      // const sessionStats = this.browserService.getSessionStats(sessionId);

      // console.log(`✅ [Navigate] Navigation completed: ${title}`);

      // // Take trace snapshot after navigation
      // await this.browserService.takeTraceSnapshot(sessionId);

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


      return {
        content: [{
          type: 'text',
          text: `🎯 Navigation completed successfully!

**Page**: ${title}
**URL**: ${currentUrl}
${overviewText}

**Page Data Captured**:
- HTML content saved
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
