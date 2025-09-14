import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';
import * as path from 'path';
import * as os from 'os';
import sharp from 'sharp';

export class NavigateTool {
  private screenshotDir: string;

  constructor() {
    // Create screenshots directory
    this.screenshotDir = path.join(os.tmpdir(), 'enterprise-desktop-screenshots');
  }

  async execute(session: BrowserSession, url: string): Promise<CallToolResult> {
    console.log(`🌐 [Navigate] Navigating to: ${url}`);
    await session.page.goto(url, { waitUntil: 'domcontentloaded' });

    const title = await session.page.title();
    const currentUrl = session.page.url();

    // Take a screenshot for context
    const screenshot = await session.page.screenshot({ type: 'png', fullPage: false });
    const compressedBuffer = await sharp(screenshot).jpeg({ quality: 70 }).toBuffer();
    const screenshotBase64 = compressedBuffer.toString('base64');

    return {
      content: [{
        type: 'text',
        text: `🌐 Successfully navigated to ${url}\n\nPage Title: ${title}\nCurrent URL: ${currentUrl}\n\nSession ID: ${session.sessionId}\nPlaywright browser is now controlling the page and ready for automation.`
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