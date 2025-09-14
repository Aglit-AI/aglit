import { BrowserSession } from './types.js';
import {
  INTERACTIVE_ELEMENT_SELECTORS,
  HIGH_CONFIDENCE_SELECTORS,
  MEDIUM_CONFIDENCE_SELECTORS,
  LOW_CONFIDENCE_SELECTORS
} from './constants.js';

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
  confidence: number;
  category: 'Button' | 'Link' | 'Form Control' | 'Navigation' | 'Container' | 'Other';
  isTrulyClickable?: boolean;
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
      const { includeHidden, maxResults, selectors, highConfidenceSelectors, mediumConfidenceSelectors, lowConfidenceSelectors } = params;

      // Use shared selectors for consistency
      const allSelectors = selectors;
      const selector = allSelectors.join(', ');
      const foundElements = document.querySelectorAll(selector);

      // Helper function to calculate confidence score
      const calculateConfidence = (element: Element): { confidence: number; category: string } => {
        const tag = element.tagName.toLowerCase();
        const role = element.getAttribute('role');
        const type = element.getAttribute('type');
        const hasOnClick = element.hasAttribute('onclick');
        const classes = element.className.toLowerCase();
        const rect = element.getBoundingClientRect();

        // Check which selector category this element matches
        const matchesHighConfidence = highConfidenceSelectors.some(sel => {
          if (sel === 'button') return tag === 'button';
          if (sel === 'a[href]') return tag === 'a' && element.hasAttribute('href');
          if (sel.startsWith('input[type=')) {
            const inputType = sel.match(/input\[type="([^"]+)"\]/)?.[1];
            return tag === 'input' && type === inputType;
          }
          if (sel === 'select') return tag === 'select';
          if (sel === 'summary') return tag === 'summary';
          return false;
        });

        const matchesMediumConfidence = mediumConfidenceSelectors.some(sel => {
          if (sel.startsWith('[role=')) {
            const expectedRole = sel.match(/\[role="([^"]+)"\]/)?.[1];
            return role === expectedRole;
          }
          if (sel.startsWith('input[type=')) {
            const inputType = sel.match(/input\[type="([^"]+)"\]/)?.[1];
            return tag === 'input' && type === inputType;
          }
          if (sel === 'textarea') return tag === 'textarea';
          if (sel === '[contenteditable="true"]') return element.getAttribute('contenteditable') === 'true';
          return false;
        });

        // Determine base confidence and category
        let baseConfidence = 50;
        let category = 'Other';

        if (matchesHighConfidence) {
          baseConfidence = 95;
          if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type || ''))) {
            category = 'Button';
          } else if (tag === 'a') {
            category = 'Link';
          } else if (['select', 'textarea'].includes(tag)) {
            category = 'Form Control';
          }
        } else if (matchesMediumConfidence) {
          baseConfidence = 80;
          if (role === 'button') {
            category = 'Button';
          } else if (role === 'link') {
            category = 'Link';
          } else if (['tab', 'menuitem'].includes(role || '')) {
            category = 'Navigation';
          } else if (['checkbox', 'radio'].includes(role || '') || ['checkbox', 'radio', 'file'].includes(type || '')) {
            category = 'Form Control';
          } else if (tag === 'textarea' || element.getAttribute('contenteditable') === 'true') {
            category = 'Form Control';
          }
        } else {
          // Low confidence elements
          baseConfidence = 65;
          if (tag === 'form') {
            category = 'Container';
            baseConfidence = 40; // Forms are usually containers
          } else if (tag === 'input') {
            category = 'Form Control';
          } else if (hasOnClick) {
            category = 'Container'; // Likely a container with click handler
          }
        }

        // Apply size-based adjustments
        const area = rect.width * rect.height;
        const isLarge = rect.width > 300 || rect.height > 100;
        const isTiny = rect.width < 20 || rect.height < 20;

        if (isLarge && category === 'Container') {
          baseConfidence -= 20; // Large containers are less likely to be truly clickable
        }
        if (isTiny && !['checkbox', 'radio'].includes(type || '')) {
          baseConfidence -= 15; // Tiny elements are harder to click intentionally
        }

        // Adjust based on text content
        const text = element.textContent?.trim().toLowerCase() || '';
        const actionWords = ['click', 'submit', 'send', 'save', 'delete', 'edit', 'add', 'remove', 'login', 'signup', 'register', 'buy', 'purchase', 'download', 'upload'];
        const statusWords = ['status', 'offline', 'online', 'loading', 'error', 'success', 'warning'];

        if (actionWords.some(word => text.includes(word))) {
          baseConfidence += 5;
        }
        if (statusWords.some(word => text.includes(word))) {
          baseConfidence -= 10; // Status text is less likely to be clickable
        }

        // Adjust based on CSS
        const computedStyle = window.getComputedStyle(element);
        if (computedStyle.cursor === 'pointer') {
          baseConfidence += 5;
        }
        if (computedStyle.cursor === 'default') {
          baseConfidence -= 5;
        }

        return {
          confidence: Math.max(0, Math.min(100, baseConfidence)),
          category
        };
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
          return elementAtPoint === element ||
                 element.contains(elementAtPoint) ||
                 (elementAtPoint && elementAtPoint.contains(element));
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

        // Calculate confidence and category for this element
        const { confidence, category } = calculateConfidence(element);

        // Determine if element is clickable (confidence > 50)
        const isClickable = confidence > 50;

        // Check if element is truly clickable (only for elements with confidence > 60)
        let trulyClickable = undefined;
        if (confidence > 60) {
          trulyClickable = isTrulyClickable(element);
          // If element is not truly clickable, reduce confidence significantly
          if (trulyClickable === false && confidence > 70) {
            // Don't modify the original confidence, but store the adjusted value
            const adjustedConfidence = Math.max(40, confidence - 30);
          }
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
          confidence,
          category,
          isTrulyClickable: trulyClickable,
          selector: generateSelector(element)
        });
        index++;
      }

      return results;
    }, {
      includeHidden,
      maxResults,
      selectors: INTERACTIVE_ELEMENT_SELECTORS,
      highConfidenceSelectors: HIGH_CONFIDENCE_SELECTORS,
      mediumConfidenceSelectors: MEDIUM_CONFIDENCE_SELECTORS,
      lowConfidenceSelectors: LOW_CONFIDENCE_SELECTORS
    });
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