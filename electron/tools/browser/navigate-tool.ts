import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseBrowserTool } from './base-browser-tool.js';
import { TOOL_DEFINITIONS } from '../tool-definitions.js';

export class BrowserNavigateTool extends BaseBrowserTool {
  name = TOOL_DEFINITIONS.navigate.name;
  description = TOOL_DEFINITIONS.navigate.description;
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'url',
      type: 'string',
      description: 'The URL to navigate to',
      required: true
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

      console.log('🔍 [browser_navigate] Received parameters:', JSON.stringify(parameters));
      const { url } = parameters;
      console.log('🔍 [browser_navigate] Extracted URL:', url);
      
      // Check if page is still valid before navigation
      try {
        await playwrightPage.waitForLoadState('domcontentloaded', { timeout: 5000 });
      } catch (error) {
        if (String(error).includes('Target page, context or browser has been closed') || 
            String(error).includes('Execution context was destroyed')) {
          return {
            success: false,
            content: 'Browser page was closed or destroyed. Please try again.',
            error: 'Page context destroyed'
          };
        }
      }
      
      // Navigate with smart waiting
      try {
        await playwrightPage.goto(url, { 
          waitUntil: 'domcontentloaded', 
          timeout: 8000 
        });
        
        // Wait for actual page content to be ready
        await playwrightPage.waitForFunction(() => {
          return document.readyState === 'complete' && 
                 document.body && 
                 document.body.children.length > 0;
        }, { timeout: 3000 });
        
      } catch (timeoutError) {
        // Handle page context destroyed error
        if (String(timeoutError).includes('Target page, context or browser has been closed') || 
            String(timeoutError).includes('Execution context was destroyed')) {
          return {
            success: false,
            content: 'Browser page was closed or destroyed. Please try again.',
            error: 'Page context destroyed'
          };
        }
        
        // Check if we actually navigated despite the timeout
        try {
          const currentUrl = playwrightPage.url();
          if (currentUrl === url || currentUrl.includes(url)) {
            return {
              success: true,
              content: `Navigated to ${url} (timeout occurred but navigation succeeded)`,
              metadata: { currentUrl }
            };
          }
        } catch (urlError) {
          // If we can't even get the URL, the page is definitely destroyed
          return {
            success: false,
            content: 'Browser page was closed or destroyed. Please try again.',
            error: 'Page context destroyed'
          };
        }
        throw timeoutError;
      }

      return {
        success: true,
        content: `Navigated to ${url}`,
        metadata: { url }
      };
    } catch (error) {
      return {
        success: false,
        content: `Navigation failed: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
