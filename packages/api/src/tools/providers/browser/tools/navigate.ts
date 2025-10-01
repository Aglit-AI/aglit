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
        // headless: false,  // Commented out - always run in headed mode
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

      // Always capture full page data (network requests, assets, screenshots, etc.) - this creates the organized folder structure
      console.log(`📄 [Navigate] Capturing page data for: ${currentUrl}`);
      capturePath = await this.browserService.saveFullPageCapture(sessionId, args.url);

      const metadata = await this.browserService.generateToolMetadata(sessionId, capturePath);

      console.log(`✅ [Navigate] Navigation completed: ${title}`);

      // Take trace snapshot after navigation
      await this.browserService.takeTraceSnapshot(sessionId);

      const pageOverviewText = metadata.pageOverview ? JSON.stringify(metadata.pageOverview, null, 2) : 'Page overview unavailable.';

      return {
        content: [{
          type: 'text',
          text: `Navigation completed

Page overview:
${pageOverviewText}`
        }],
        isError: false,
        _meta: {
          action: 'navigate',
          ...metadata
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
