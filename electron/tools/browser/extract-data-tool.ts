import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseBrowserTool } from './base-browser-tool.js';
import { TOOL_DEFINITIONS } from '../tool-definitions.js';
import { intermediateStorage } from '../tool-registry.js';

export class BrowserExtractDataTool extends BaseBrowserTool {
  name = TOOL_DEFINITIONS.extract_data.name;
  description = TOOL_DEFINITIONS.extract_data.description;
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'highlightClickable',
      type: 'boolean',
      description: 'Whether to highlight clickable elements (default: true)',
      required: false,
      default: true
    }
  ];

  async execute(parameters: any, playwrightPage: any): Promise<ToolResult> {
    try {
      if (!playwrightPage) {
        return {
          success: false,
          content: 'No Playwright page available',
          error: 'Page not initialized'
        };
      }

      // Wait for page to be ready
      try {
        await playwrightPage.waitForLoadState('domcontentloaded', { timeout: 10000 });
      } catch (error) {
        console.log('⚠️ Page not fully loaded, attempting to extract data anyway');
      }

      // Optional: Wait a bit for any dynamic content
      //   await playwrightPage.waitForTimeout(500);

      // Extract data from the page
      const extractedData = await playwrightPage.evaluate(() => {
        return {
          url: window.location.href,
          title: document.title,
          headings: Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map(h => ({
            level: h.tagName.toLowerCase(),
            text: h.textContent?.trim()
          })),
          links: Array.from(document.querySelectorAll('a')).map(a => ({
            text: a.textContent?.trim(),
            href: a.href
          })).slice(0, 20), // Limit to first 20 links
          forms: Array.from(document.querySelectorAll('form')).map(form => ({
            action: form.action,
            method: form.method,
            inputs: Array.from(form.querySelectorAll('input, textarea, select')).map(input => ({
              type: (input as HTMLInputElement).type || input.tagName.toLowerCase(),
              name: (input as HTMLInputElement).name,
              placeholder: (input as HTMLInputElement).placeholder
            }))
          })),
          text: document.body ? document.body.innerText.substring(0, 2000) : '',
          timestamp: new Date().toISOString()
        };
      });

      // Store the extracted data
      const dataKey = `extracted_data_${Date.now()}_${playwrightPage.url().replace(/[^a-zA-Z0-9]/g, '_')}`;
      intermediateStorage.store(dataKey, extractedData, `Extracted data from ${playwrightPage.url()}`);

      return {
        success: true,
        content: `Data extracted and stored as ${dataKey}`,
        metadata: {
          dataKey,
          url: playwrightPage.url(),
          title: extractedData.title,
          headingsCount: extractedData.headings.length,
          linksCount: extractedData.links.length,
          formsCount: extractedData.forms.length,
          timestamp: extractedData.timestamp
        }
      };
    } catch (error) {
      return {
        success: false,
        content: `Data extraction failed: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
