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
}

/**
 * Base class for browser tools that provides shared functionality
 * for consistent element querying and filtering across all tools
 */
export abstract class BaseBrowserTool {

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

        // Determine if element is clickable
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