import { BaseBrowserTool } from './base-browser-tool.js';
import { ToolResult, ToolCategory } from '../../types/tools.js';

export class BrowserScrollTool extends BaseBrowserTool {
  name = 'scroll';
  description = 'Scroll viewport or target element to reveal more elements';
  category = ToolCategory.BROWSER;

  parameters = [
    { name: 'direction', type: 'string' as const, required: false, description: 'Scroll direction: up, down, left, right' },
    { name: 'amount', type: 'number' as const, required: false, description: 'Scroll amount in pixels' }
  ];

  async execute(parameters: any, page: any): Promise<ToolResult> {
    try {
      const { direction = 'down', amount = 500 } = parameters;

      const scrollResult = await page.evaluate((dir: string, pixels: number) => {
        const currentScrollY = window.scrollY;
        const currentScrollX = window.scrollX;
        let newScrollY = currentScrollY;
        let newScrollX = currentScrollX;

        switch (dir.toLowerCase()) {
          case 'down':
            newScrollY = currentScrollY + pixels;
            break;
          case 'up':
            newScrollY = Math.max(0, currentScrollY - pixels);
            break;
          case 'right':
            newScrollX = currentScrollX + pixels;
            break;
          case 'left':
            newScrollX = Math.max(0, currentScrollX - pixels);
            break;
          default:
            throw new Error(`Invalid scroll direction: ${dir}`);
        }

        window.scrollTo({
          top: newScrollY,
          left: newScrollX,
          behavior: 'auto'
        });
        
        return { newScrollY, newScrollX, direction: dir };
      }, direction, amount);

      return {
        success: true,
        content: `Scrolled ${direction} by ${amount} pixels`
      };

    } catch (error) {
      return {
        success: false,
        content: `Scroll failed: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
