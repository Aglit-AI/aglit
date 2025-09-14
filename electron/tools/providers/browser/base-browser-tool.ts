import { CallToolResult } from '../../../../shared/types/api.js';
import { BrowserSession } from './types.js';
import { INTERACTIVE_ELEMENT_SELECTORS } from './constants.js';

/**
 * Filtered element data that matches the get-page-elements processing
 */
export interface FilteredElement {
  element: Element;
  index: number;
  rect: DOMRect;
  computedStyle: CSSStyleDeclaration;
  isVisible: boolean;
  text: string;
  attributes: Record<string, string>;
  tag: string;
  type?: string;
  isClickable: boolean;
  selector: string;
  category: 'Button' | 'Link' | 'Form Control' | 'Navigation' | 'Container' | 'Other';
  isTrulyClickable?: boolean;
}

/**
 * Standard interface that all browser tools must implement
 * This ensures consistency and allows for dynamic tool registration
 */
export interface BrowserTool {
  /** Unique identifier for this tool (e.g., 'browse_website', 'search_network_logs') */
  readonly name: string;

  /** Human-readable description of what this tool does */
  readonly description: string;

  /** JSON Schema definition for the tool's input parameters */
  readonly inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  /**
   * Execute the tool with the given session and arguments
   * @param session - The browser session to operate on
   * @param args - Tool-specific arguments (should match inputSchema)
   * @returns Promise resolving to tool execution result
   */
  execute(session: BrowserSession, args: any): Promise<CallToolResult>;

  /**
   * Optional method to validate arguments before execution
   * Should throw an Error with descriptive message if validation fails
   * @param args - Arguments to validate
   */
  validateArgs?(args: any): void;
}

/**
 * Base class that provides common functionality for browser tools
 * Tools can extend this instead of implementing BrowserTool directly
 */
export abstract class BaseBrowserTool implements BrowserTool {
  // Abstract getters that each tool must implement
  abstract get name(): string;
  abstract get description(): string;
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  abstract execute(session: BrowserSession, args: any): Promise<CallToolResult>;

  /**
   * Default validation that checks for required parameters
   * Tools can override this for custom validation logic
   */
  validateArgs(args: any): void {
    const schema = this.inputSchema;
    if (!schema.required) return;

    for (const requiredField of schema.required) {
      if (args[requiredField] === undefined || args[requiredField] === null || args[requiredField] === '') {
        throw new Error(`${requiredField} parameter is required`);
      }
    }
  }

  /**
   * Get all interactable elements with consistent filtering applied.
   * This ensures all browser tools see the same element indexing.
   *
   * @param session Browser session
   * @param options Filtering options
   * @returns Promise<FilteredElement[]> Filtered elements with consistent indexing
   */
  protected async getInteractableElements(
    session: BrowserSession,
    options: {
      includeHidden?: boolean;
      maxResults?: number;
    } = {}
  ): Promise<FilteredElement[]> {

    const {
      includeHidden = false,
      maxResults = 50
    } = options;

    return await session.page.evaluate((params) => {
      const { includeHidden, maxResults, selectors } = params;

      // Use shared selectors for consistency
      const allSelectors = selectors;
      const selector = allSelectors.join(', ');
      const foundElements = document.querySelectorAll(selector);

      // Helper function to determine element category
      const getElementCategory = (element: Element): string => {
        const tag = element.tagName.toLowerCase();
        const role = element.getAttribute('role');
        const type = element.getAttribute('type');

        if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type || '')) || role === 'button') {
          return 'Button';
        } else if (tag === 'a' || role === 'link') {
          return 'Link';
        } else if (['select', 'textarea'].includes(tag) ||
                   (tag === 'input' && ['text', 'email', 'password', 'search', 'url', 'tel', 'number', 'checkbox', 'radio', 'file'].includes(type || '')) ||
                   element.getAttribute('contenteditable') === 'true') {
          return 'Form Control';
        } else if (['tab', 'menuitem'].includes(role || '')) {
          return 'Navigation';
        } else if (tag === 'form' || element.hasAttribute('onclick')) {
          return 'Container';
        } else {
          return 'Other';
        }
      };

      // Helper function to check if element is truly clickable using elementFromPoint
      const isTrulyClickable = (element: Element): boolean => {
        try {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;

          // Check center point
          const centerX = rect.left + rect.width / 2;
          const centerY = rect.top + rect.height / 2;

          // Make sure point is within viewport
          if (centerX < 0 || centerY < 0 || centerX > window.innerWidth || centerY > window.innerHeight) {
            return false;
          }

          const elementAtPoint = document.elementFromPoint(centerX, centerY);

          // Element is truly clickable if:
          // 1. The element at the point is the element itself, OR
          // 2. The element at the point is a child of our element, OR
          // 3. Our element is a child of the element at the point (for nested clickable areas)
          return !!(elementAtPoint && (
            elementAtPoint === element ||
            element.contains(elementAtPoint) ||
            elementAtPoint.contains(element)
          ));
        } catch (error) {
          return false; // If any error occurs, assume not clickable
        }
      };

      // Helper function to detect element context
      const getElementContext = (el: Element): string => {
        const contexts: string[] = [];
        let current = el.parentElement;

        while (current && contexts.length < 3) {
          const role = current.getAttribute('role');
          const className = current.className;
          const tagName = current.tagName.toLowerCase();

          // Detect common UI patterns
          if (role === 'navigation' || className.includes('nav') || tagName === 'nav') {
            contexts.unshift('Navigation');
          } else if (role === 'banner' || className.includes('header') || tagName === 'header') {
            contexts.unshift('Header');
          } else if (role === 'main' || className.includes('main') || tagName === 'main') {
            contexts.unshift('Main content');
          } else if (role === 'complementary' || className.includes('sidebar') || className.includes('aside')) {
            contexts.unshift('Sidebar');
          } else if (role === 'contentinfo' || className.includes('footer') || tagName === 'footer') {
            contexts.unshift('Footer');
          } else if (className.includes('menu') || className.includes('dropdown')) {
            contexts.unshift('Menu');
          } else if (className.includes('modal') || className.includes('dialog')) {
            contexts.unshift('Modal');
          } else if (className.includes('toolbar') || className.includes('actionbar')) {
            contexts.unshift('Toolbar');
          }

          current = current.parentElement;
        }

        return contexts.length > 0 ? ` (${contexts.join(' > ')})` : '';
      };

      // Generate unique selector
      const generateSelector = (el: Element): string => {
        if (el.id) return `#${el.id}`;

        let selector = el.tagName.toLowerCase();
        if (el.className) {
          const classes = el.className.split(' ').filter(c => c.trim());
          if (classes.length > 0) {
            selector += '.' + classes.join('.');
          }
        }

        // Add index if needed to make unique
        const parent = el.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter(sibling =>
            sibling.tagName === el.tagName &&
            sibling.className === el.className
          );
          if (siblings.length > 1) {
            const index = siblings.indexOf(el);
            selector += `:nth-of-type(${index + 1})`;
          }
        }

        return selector;
      };

      // Collect all elements first for duplicate detection
      const elementData: Array<{
        element: Element;
        rect: DOMRect;
        computedStyle: CSSStyleDeclaration;
        isVisible: boolean;
        text: string;
        attributes: Record<string, string>;
      }> = [];

      for (const element of foundElements) {
        if (elementData.length >= maxResults) break;

        const rect = element.getBoundingClientRect();
        const computedStyle = window.getComputedStyle(element);

        // Check visibility - CONSISTENT logic across all tools
        const isVisible = rect.width > 0 &&
                         rect.height > 0 &&
                         computedStyle.visibility !== 'hidden' &&
                         computedStyle.display !== 'none' &&
                         computedStyle.opacity !== '0';

        if (!includeHidden && !isVisible) continue;

        // Get text content (trimmed)
        let text = '';
        if (element.tagName.toLowerCase() === 'input') {
          const input = element as HTMLInputElement;
          text = input.placeholder || input.value || input.type || '';
        } else if (element.tagName.toLowerCase() === 'img') {
          const img = element as HTMLImageElement;
          text = img.alt || img.title || '';
        } else {
          text = element.textContent?.trim() || '';
        }

        // Get all attributes
        const attributes: Record<string, string> = {};
        for (const attr of element.attributes) {
          attributes[attr.name] = attr.value;
        }

        elementData.push({ element, rect, computedStyle, isVisible, text, attributes });
      }

      // Process elements with duplicate detection and consistent indexing
      const results: any[] = [];
      let index = 0;

      for (let i = 0; i < elementData.length; i++) {
        const { element, rect, computedStyle, isVisible, text, attributes } = elementData[i];

        // Get element category
        const category = getElementCategory(element);

        // Determine if element is clickable (using original logic)
        const isClickable = element.tagName.toLowerCase() === 'button' ||
                           element.tagName.toLowerCase() === 'a' ||
                           element.hasAttribute('onclick') ||
                           element.hasAttribute('role') &&
                             ['button', 'link', 'tab', 'menuitem'].includes(element.getAttribute('role')!) ||
                           (element.tagName.toLowerCase() === 'input' &&
                             ['button', 'submit', 'reset', 'checkbox', 'radio'].includes((element as HTMLInputElement).type)) ||
                           element.tagName.toLowerCase() === 'select' ||
                           element.tagName.toLowerCase() === 'summary' ||
                           computedStyle.cursor === 'pointer';

        // Check if element is truly clickable (only for clickable elements)
        let trulyClickable = undefined;
        if (isClickable) {
          trulyClickable = isTrulyClickable(element);
        }

        // Find duplicates for numbering
        let duplicateInfo = '';
        if (text.length > 0) {
          const duplicates = elementData.filter(item =>
            item.text === text &&
            item.element.tagName === element.tagName
          );
          if (duplicates.length > 1) {
            const duplicateIndex = duplicates.findIndex(item => item.element === element);
            duplicateInfo = ` (${duplicateIndex + 1} of ${duplicates.length})`;
          }
        }

        // Get context information
        const context = getElementContext(element);

        // Enhanced text with context and duplicate info
        let enhancedText = text;
        if (context || duplicateInfo) {
          enhancedText = text + context + duplicateInfo;
        }

        results.push({
          index: index,
          tag: element.tagName.toLowerCase(),
          type: element.getAttribute('type') || undefined,
          text: enhancedText.substring(0, 300),
          attributes,
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          },
          isVisible,
          isClickable,
          category,
          isTrulyClickable: trulyClickable,
          selector: generateSelector(element)
        });
        index++;
      }

      return results;
    }, { includeHidden, maxResults, selectors: INTERACTIVE_ELEMENT_SELECTORS });
  }

  /**
   * Get a specific interactable element by index
   *
   * @param session Browser session
   * @param index Element index (0-based)
   * @param options Filtering options (should match getInteractableElements call)
   * @returns Promise<FilteredElement | null> The element at the specified index, or null if not found
   */
  protected async getInteractableElementByIndex(
    session: BrowserSession,
    index: number,
    options: {
      includeHidden?: boolean;
      maxResults?: number;
    } = {}
  ): Promise<FilteredElement | null> {

    const elements = await this.getInteractableElements(session, options);

    if (index >= 0 && index < elements.length) {
      return elements[index];
    }

    return null;
  }
}