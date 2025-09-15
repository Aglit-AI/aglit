import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';
import { BaseBrowserTool } from '../base-browser-tool.js';
import * as path from 'path';
import * as os from 'os';
import sharp from 'sharp';

export class NavigateTool extends BaseBrowserTool {
  get id(): string {
    return 'browse_website';
  }

  get name(): string {
    return 'Browse Website';
  }

  get description(): string {
    return 'Navigate to a website and capture a screenshot. Entry point that creates a browser session and returns session ID for use with other browser tools.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'The URL to navigate to'
        },
        sessionId: {
          type: 'string',
          description: 'Optional session ID to reuse existing session. If not provided, generates unique session ID.'
        },
        profileMode: {
          type: 'string',
          enum: ['existing', 'dedicated', 'isolated'],
          description: 'Profile mode: "existing" uses your Chrome profile (cookies, logins), "dedicated" creates persistent automation profile, "isolated" creates temporary session',
          default: 'existing'
        }
      },
      required: ['url']
    };
  }

  private screenshotDir: string;

  constructor() {
    super();
    // Create screenshots directory
    this.screenshotDir = path.join(os.tmpdir(), 'enterprise-desktop-screenshots');
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    console.log(`🌐 [Navigate] Navigating to: ${args.url}`);
    await session.page.goto(args.url, { waitUntil: 'networkidle' });

    // Wait additional time for JavaScript to execute and console logs to be generated
    console.log(`🔄 [Navigate] Waiting for JavaScript execution and console logs...`);
    await session.page.waitForTimeout(3000); // Wait 3 seconds for JS to execute

    const title = await session.page.title();
    const currentUrl = session.page.url();

    // Log how many console logs have been captured so far
    console.log(`📊 [Navigate] Captured ${session.consoleLogs.length} console logs so far`);

    // Take a screenshot for context
    const screenshot = await session.page.screenshot({ type: 'png', fullPage: false });
    const compressedBuffer = await sharp(screenshot).jpeg({ quality: 70 }).toBuffer();
    const screenshotBase64 = compressedBuffer.toString('base64');

    return {
      content: [{
        type: 'text',
        text: `🌐 Successfully navigated to ${args.url}\n\nPage Title: ${title}\nCurrent URL: ${currentUrl}\n\nSession ID: ${session.sessionId}\nPlaywright browser is now controlling the page and ready for automation.`
      }],
      isError: false,
      _meta: {
        screenshot: screenshotBase64,
        pageInfo: {
          title,
          url: currentUrl,
          sessionId: session.sessionId
        }
      }
    };
  }
}