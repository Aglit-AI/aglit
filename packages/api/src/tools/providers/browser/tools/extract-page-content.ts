import { CallToolResult } from '@aglit-ai/types';
import { BrowserSession } from '../types';
import { BaseBrowserTool } from '../base-browser-tool';
// Import sharp dynamically to avoid bundling issues
let sharp: any;

export class ExtractPageContentTool extends BaseBrowserTool {
  get id(): string {
    return 'extract_page_content';
  }

  get name(): string {
    return 'Extract Page Content';
  }

  get description(): string {
    return 'Extract text content from the current page or a specific element';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
        selector: { type: 'string', description: 'CSS selector to extract text from specific element (optional - extracts from entire page if not provided)' },
        maxTextLength: { type: 'number', description: 'Maximum text length', default: 50000 },
        includeScreenshot: { type: 'boolean', description: 'Include screenshot', default: true }
      }
    };
  }
  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    const options = {
      selector: args.selector,
      maxTextLength: args.maxTextLength ?? 50000,
      includeScreenshot: args.includeScreenshot ?? true
    };
    try {
      const {
        selector,
        maxTextLength = 50000,
        includeScreenshot = true
      } = options;

      console.log(`📄 [ExtractPageContent] Extracting page content${selector ? ' for selector: ' + selector : ''}`);

      let extractedText: string;
      let elementInfo = '';

      if (selector) {
        // Extract text from specific element
        try {
          const element = await session.page.waitForSelector(selector, { timeout: 5000 });
          if (element) {
            extractedText = await element.textContent() || '';
            const tagName = await element.evaluate(el => el.tagName.toLowerCase());
            elementInfo = `from <${tagName}> element "${selector}"`;
          } else {
            throw new Error(`Element "${selector}" not found`);
          }
        } catch (error) {
          throw new Error(`Failed to find element "${selector}": ${error instanceof Error ? error.message : error}`);
        }
      } else {
        // Extract all visible text from page
        extractedText = await session.page.evaluate(() => {
          return document.body.innerText;
        });
        elementInfo = 'from entire page';
      }

      // Truncate if too long
      if (extractedText.length > maxTextLength) {
        extractedText = extractedText.substring(0, maxTextLength) + '... [truncated]';
      }

      // Take screenshot if requested
      let screenshot = null;
      if (includeScreenshot) {
        const screenshotBuffer = await session.page.screenshot({
          type: 'png',
          fullPage: false
        });
        // Load sharp dynamically and compress if available
        let compressedBuffer = screenshotBuffer;
        try {
          if (!sharp) {
            sharp = require('sharp');
          }
          compressedBuffer = await sharp(screenshotBuffer).jpeg({ quality: 70 }).toBuffer();
        } catch (error) {
          console.warn('⚠️ Sharp not available, using uncompressed screenshot');
        }
        screenshot = compressedBuffer.toString('base64');
      }

      // Get current page info
      const currentUrl = session.page.url();
      const currentTitle = await session.page.title();

      const resultText = `📄 **Page Content Extracted** ${elementInfo}\n\n` +
        `**Title:** ${currentTitle}\n` +
        `**URL:** ${currentUrl}\n\n` +
        `**Extracted Text:**\n${extractedText}\n\n` +
        `**Content Length:** ${extractedText.length} characters\n\n` +
        `✅ Content extraction completed and screenshot captured.`;

      return {
        content: [{
          type: 'text',
          text: resultText
        }],
        isError: false,
        _meta: {
          screenshot,
          extractedText,
          textLength: extractedText.length,
          pageInfo: {
            title: currentTitle,
            url: currentUrl,
            sessionId: session.sessionId
          },
          extractionOptions: options
        }
      };

    } catch (error) {
      console.error(`❌ [ExtractPageContent] Error:`, error);

      // Still try to take a screenshot for debugging
      let screenshot = null;
      try {
        const screenshotBuffer = await session.page.screenshot({ type: 'png', fullPage: false });
        // Load sharp dynamically and compress if available
        let compressedBuffer = screenshotBuffer;
        try {
          if (!sharp) {
            sharp = require('sharp');
          }
          compressedBuffer = await sharp(screenshotBuffer).jpeg({ quality: 70 }).toBuffer();
        } catch (error) {
          console.warn('⚠️ Sharp not available, using uncompressed screenshot');
        }
        screenshot = compressedBuffer.toString('base64');
      } catch (screenshotError) {
        console.error('Failed to capture error screenshot:', screenshotError);
      }

      return {
        content: [{
          type: 'text',
          text: `❌ **Page content extraction failed:** ${error instanceof Error ? error.message : error}\n\n` +
            `Please verify the page has loaded completely and try again.`
        }],
        isError: true,
        _meta: {
          screenshot,
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }
}