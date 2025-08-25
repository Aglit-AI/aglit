import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseBrowserTool } from './base-browser-tool.js';
import { TOOL_DEFINITIONS } from '../tool-definitions.js';

export class BrowserClickTool extends BaseBrowserTool {
  name = TOOL_DEFINITIONS.click.name;
  description = TOOL_DEFINITIONS.click.description;
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'index',
      type: 'number',
      description: 'Index of element from get_visible_elements results',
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

      const { index } = parameters;
      
      if (index === undefined || index < 0) {
        return {
          success: false,
          content: 'Invalid index provided',
          error: 'Index must be a non-negative number'
        };
      }
      
      // Click element by index from get_visible_elements results
      const result = await playwrightPage.evaluate((targetIndex: number) => {
        // Get all actionable elements (same logic as get_visible_elements)
        const selector = 'button, a, input, textarea, select, [role="button"], [onclick], [tabindex], [contenteditable="true"]';
        const elements = Array.from(document.querySelectorAll(selector));
        const visibleElements: Element[] = [];
        
        for (const element of elements) {
          const rect = element.getBoundingClientRect();
          const style = window.getComputedStyle(element);
          const isVisible = rect.width > 0 && 
                           rect.height > 0 && 
                           style.display !== 'none' && 
                           style.visibility !== 'hidden' && 
                           style.opacity !== '0';
          
          if (isVisible) {
            visibleElements.push(element);
          }
        }
        
        // Click the element at the specified index
        if (targetIndex >= 0 && targetIndex < visibleElements.length) {
          const element = visibleElements[targetIndex] as HTMLElement;
          element.click();
          return { success: true, text: element.textContent?.trim() || '', tag: element.tagName.toLowerCase() };
        } else {
          return { success: false, error: `Index ${targetIndex} out of range. Found ${visibleElements.length} elements.` };
        }
      }, index);
      
      if (!result.success) {
        return {
          success: false,
          content: result.error,
          error: result.error
        };
      }

      return {
        success: true,
        content: `Clicked element at index ${index}: ${result.text} (${result.tag})`,
        metadata: { index, text: result.text, tag: result.tag }
      };
    } catch (error) {
      return {
        success: false,
        content: `Click failed: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
