import { BaseBrowserTool } from './base-browser-tool.js';
import { ToolResult, ToolCategory } from '../../types/tools.js';

export interface VisibleElement {
  index: number;
  text: string;
  tag: string;
  role?: string;
  href?: string;
  boundingBox: { x: number; y: number; width: number; height: number };
}

export class BrowserGetVisibleElementsTool extends BaseBrowserTool {
  name = 'get_visible_elements';
  description = 'Return a compact list of currently actionable DOM nodes (text, tag/role, href, bounding box, index)';
  category = ToolCategory.BROWSER;

  parameters = [
    { name: 'maxElements', type: 'number' as const, required: false, description: 'Maximum number of elements to return (default: 50)' }
  ];

  async execute(parameters: any, page: any): Promise<ToolResult> {
    try {
      const { maxElements = 50 } = parameters;

      // Execute JavaScript to get all visible elements
      const elements = await page.evaluate((params: any) => {
        const { maxElements } = params;
        
        const getElements = () => {
          // Get all actionable elements
          const selector = 'button, a, input, textarea, select, [role="button"], [onclick], [tabindex], [contenteditable="true"]';
          return Array.from(document.querySelectorAll(selector));
        };

        const elements = getElements();
        const visibleElements: any[] = [];
        let index = 0;

        for (const element of elements) {
          if (index >= maxElements) break;

          // Check visibility
          const rect = element.getBoundingClientRect();
          const style = window.getComputedStyle(element);
          const isVisible = rect.width > 0 && 
                           rect.height > 0 && 
                           style.display !== 'none' && 
                           style.visibility !== 'hidden' && 
                           style.opacity !== '0';

          if (!isVisible) continue;

          // Get basic element info
          const tag = element.tagName.toLowerCase();
          const text = element.textContent?.trim() || '';
          const role = element.getAttribute('role');
          const href = element.tagName === 'A' ? (element as HTMLAnchorElement).href : undefined;

          const elementData = {
            index: index++,
            text: text.substring(0, 50), // Limit text length
            tag,
            role,
            href,
            boundingBox: {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            }
          };

          visibleElements.push(elementData);
        }

        return visibleElements;
      }, { maxElements });

      return {
        success: true,
        content: `Found ${elements.length} visible elements`,
        metadata: {
          elements,
          count: elements.length
        }
      };

    } catch (error) {
      return {
        success: false,
        content: `Failed to get visible elements: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
