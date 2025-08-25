import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseBrowserTool } from './base-browser-tool.js';
import { TOOL_DEFINITIONS } from '../tool-definitions.js';

export class BrowserTypeTool extends BaseBrowserTool {
  name = TOOL_DEFINITIONS.type.name;
  description = TOOL_DEFINITIONS.type.description;
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'index',
      type: 'number',
      description: 'Index of input field from get_visible_elements results',
      required: true
    },
    {
      name: 'text',
      type: 'string',
      description: 'Text to type into the input field',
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

      const { index, text } = parameters;
      
      if (index === undefined || index < 0) {
        return {
          success: false,
          content: 'Invalid index provided',
          error: 'Index must be a non-negative number'
        };
      }
      
      if (!text) {
        return {
          success: false,
          content: 'No text provided to type',
          error: 'Missing text parameter'
        };
      }
      
      // Type into input field by index from get_visible_elements results
      const result = await playwrightPage.evaluate((targetIndex: number, textToType: string) => {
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
        
        // Find input element at the specified index
        if (targetIndex >= 0 && targetIndex < visibleElements.length) {
          const element = visibleElements[targetIndex] as HTMLElement;
          
          // Check if it's an input field
          const isInput = element.tagName === 'INPUT' || 
                         element.tagName === 'TEXTAREA' || 
                         element.getAttribute('contenteditable') === 'true';
          
          if (!isInput) {
            return { success: false, error: `Element at index ${targetIndex} is not an input field (${element.tagName.toLowerCase()})` };
          }
          
          // Focus and type
          element.focus();
          if (element.getAttribute('contenteditable') === 'true') {
            element.textContent = textToType;
          } else {
            (element as HTMLInputElement).value = textToType;
          }
          
          // Trigger input event
          element.dispatchEvent(new Event('input', { bubbles: true }));
          
          return { 
            success: true, 
            text: element.textContent?.trim() || (element as HTMLInputElement).value || '',
            tag: element.tagName.toLowerCase(),
            placeholder: element.getAttribute('placeholder') || ''
          };
        } else {
          return { success: false, error: `Index ${targetIndex} out of range. Found ${visibleElements.length} elements.` };
        }
      }, index, text);
      
      if (!result.success) {
        return {
          success: false,
          content: result.error,
          error: result.error
        };
      }

      return {
        success: true,
        content: `Typed "${text}" into input at index ${index}: ${result.text} (${result.tag})`,
        metadata: { index, text, tag: result.tag, placeholder: result.placeholder }
      };
    } catch (error) {
      return {
        success: false,
        content: `Type failed: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
