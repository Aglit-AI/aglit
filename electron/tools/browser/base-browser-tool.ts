import { Tool, ToolParameter, ToolCategory } from '../../types/tools.js';

export abstract class BaseBrowserTool implements Tool {
  abstract name: string;
  abstract description: string;
  abstract parameters: ToolParameter[];
  abstract category: ToolCategory;

  abstract execute(parameters: any, playwrightPage: any): Promise<any>;

  // Helper method to highlight all clickable elements
  protected async highlightClickableElements(playwrightPage: any): Promise<void> {
    if (!playwrightPage) return;
    
    await playwrightPage.evaluate(() => {
      // Find all clickable elements
      const clickableSelectors = [
        'button', 'a', '[role="button"]', 'input[type="submit"]', 'input[type="button"]',
        '[onclick]', '[onmousedown]', '[onmouseup]', '[data-testid*="button"]',
        '.btn', '.button', '[tabindex="0"]', 'select', 'input[type="checkbox"]', 'input[type="radio"]'
      ];
      
      const clickableElements: HTMLElement[] = [];
      
      // Collect all clickable elements (optimized)
      const elementMap = new Map<Element, boolean>();
      
      clickableSelectors.forEach(selector => {
        const elements = document.querySelectorAll(selector) as NodeListOf<HTMLElement>;
        elements.forEach(element => {
          // Skip if already processed
          if (elementMap.has(element)) return;
          elementMap.set(element, true);
          
          const rect = element.getBoundingClientRect();
          const style = window.getComputedStyle(element);
          
          // Only highlight visible, interactive elements
          if (rect.width > 0 && rect.height > 0 && 
              style.display !== 'none' && style.visibility !== 'hidden' &&
              !(element as any).disabled) {
            clickableElements.push(element);
          }
        });
      });
      
      // Elements are already unique from the Map, no need for Set operation
      const uniqueElements = clickableElements;
      uniqueElements.forEach((element, index) => {
        // Add highlighting with different colors for visibility
        const colors = [
          '#4CAF50', '#2196F3', '#FF9800', '#9C27B0', '#F44336', '#00BCD4', '#795548', '#607D8B'
        ];
        const color = colors[index % colors.length];
        
        const originalStyle = element.style.cssText;
        element.style.cssText += `; border: 2px solid ${color} !important; box-shadow: 0 0 8px ${color}40 !important; position: relative !important;`;
        
        // Add a small numbered badge
        const badge = document.createElement('div');
        badge.textContent = (index + 1).toString();
        badge.style.cssText = `
          position: absolute !important;
          top: -8px !important;
          left: -8px !important;
          background: ${color} !important;
          color: white !important;
          border-radius: 50% !important;
          width: 20px !important;
          height: 20px !important;
          font-size: 12px !important;
          font-weight: bold !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
          z-index: 9999 !important;
          pointer-events: none !important;
        `;
        badge.className = 'clickable-highlight-badge';
        
        // Position the badge
        if (element.style.position === '' || element.style.position === 'static') {
          element.style.position = 'relative';
        }
        element.appendChild(badge);
        
        // Store original style for cleanup
        element.setAttribute('data-original-style', originalStyle);
      });
      
      console.log(`🎯 Highlighted ${uniqueElements.length} clickable elements`);
    });
  }

  // Helper method to remove highlighting
  protected async removeClickableHighlights(playwrightPage: any): Promise<void> {
    if (!playwrightPage) return;
    
    await playwrightPage.evaluate(() => {
      // Remove all highlight badges
      const badges = document.querySelectorAll('.clickable-highlight-badge');
      badges.forEach(badge => badge.remove());
      
      // Restore original styles
      const highlightedElements = document.querySelectorAll('[data-original-style]');
      highlightedElements.forEach((element: any) => {
        element.style.cssText = element.getAttribute('data-original-style') || '';
        element.removeAttribute('data-original-style');
      });
    });
  }

  toPrompt(): string {
    const paramStr = this.parameters.map(p => 
      `${p.name} (${p.type})${p.required ? '' : '?'}`
    ).join(', ');
    
    return `${this.name}(${paramStr}): ${this.description}`;
  }
}
