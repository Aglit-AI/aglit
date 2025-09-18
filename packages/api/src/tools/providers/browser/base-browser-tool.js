"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaseBrowserTool = void 0;
const base_tool_interface_1 = require("../../base-tool.interface");
const constants_1 = require("./constants");
const background_schema_utils_1 = require("../../utils/background-schema-utils");
/**
 * Base class that provides common functionality for browser tools
 * Tools can extend this instead of implementing BrowserTool directly
 */
class BaseBrowserTool extends base_tool_interface_1.BaseToolImplementation {
    // Category is always 'Browser Automation' for browser tools
    get category() {
        return 'Browser Automation';
    }
    // Default suggested timeout for browser operations (can be overridden)
    get suggestedTimeout() {
        return 5000; // 5 seconds default for browser operations
    }
    /**
     * Get environment-aware timeout for the given URL and operation type
     * @param url Target URL (optional)
     * @param operationType Type of operation (navigate, interact, record, etc.)
     * @returns Timeout in milliseconds
     */
    getEnvironmentAwareTimeout(url, operationType) {
        const baseTimeout = this.suggestedTimeout;
        if (!url)
            return baseTimeout;
        try {
            const urlObj = new URL(url);
            const isLocalhost = urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1';
            const isDevelopmentServer = isLocalhost &&
                (['5173', '3000', '8080', '4173', '8081'].includes(urlObj.port));
            // Development servers get extended timeouts due to hot reload and build processes
            if (isDevelopmentServer) {
                switch (operationType) {
                    case 'navigate':
                        return Math.max(baseTimeout * 2, 60000); // 60s minimum for navigation
                    case 'record':
                        return Math.max(baseTimeout * 2.5, 75000); // 75s for recording setup
                    case 'interact':
                        return Math.max(baseTimeout * 1.5, 45000); // 45s for interactions
                    default:
                        return Math.max(baseTimeout * 2, 60000);
                }
            }
            // Localhost but not dev server - moderate increase
            if (isLocalhost) {
                return Math.max(baseTimeout * 1.3, 40000);
            }
            // External URLs - use base timeout
            return baseTimeout;
        }
        catch (error) {
            // Invalid URL, return base timeout
            return baseTimeout;
        }
    }
    // Whether this tool supports background execution (most browser tools should)
    get supportsBackground() {
        return true;
    }
    /**
     * Enhanced error handling for development environments
     * Provides context-aware error messages and recovery suggestions
     */
    handleExecutionError(error, context) {
        const { url, operation, sessionId } = context;
        // Detect common development environment errors
        let errorType = 'Unknown';
        let suggestion = '';
        let retryable = false;
        if (error.message?.includes('Timeout')) {
            errorType = 'Timeout';
            if (url) {
                try {
                    const urlObj = new URL(url);
                    const isDevelopmentServer = urlObj.hostname === 'localhost' &&
                        ['5173', '3000', '8080', '4173'].includes(urlObj.port);
                    if (isDevelopmentServer) {
                        suggestion = `Development server at ${url} may be experiencing hot reload or build delays. Consider:\n` +
                            '• Checking if the development server is running\n' +
                            '• Waiting for any ongoing builds to complete\n' +
                            '• Refreshing the browser session\n' +
                            '• Using background execution for this operation';
                        retryable = true;
                    }
                    else {
                        suggestion = 'Network or server response timeout. Consider using background execution for this operation.';
                        retryable = true;
                    }
                }
                catch {
                    suggestion = 'Operation timed out. Consider using background execution for long-running operations.';
                    retryable = true;
                }
            }
        }
        else if (error.message?.includes('Target closed') || error.message?.includes('Session closed')) {
            errorType = 'Session Closed';
            suggestion = 'Browser session was closed. Create a new session with browse_website tool.';
            retryable = false;
        }
        else if (error.message?.includes('Navigation failed') || error.message?.includes('net::ERR_')) {
            errorType = 'Navigation Error';
            suggestion = url ?
                `Failed to navigate to ${url}. Check if the URL is accessible and the server is running.` :
                'Navigation failed. Check if the target URL is accessible.';
            retryable = true;
        }
        else if (error.message?.includes('Element not found') || error.message?.includes('No node')) {
            errorType = 'Element Not Found';
            suggestion = 'Element not found on page. Use get_page_elements to see available elements or wait for page to load completely.';
            retryable = true;
        }
        else if (error.message?.includes('ECONNREFUSED') || error.message?.includes('ENOTFOUND')) {
            errorType = 'Connection Error';
            suggestion = url ?
                `Cannot connect to ${url}. Ensure the server is running and accessible.` :
                'Connection failed. Check if the target server is running.';
            retryable = true;
        }
        const errorMessage = `${errorType}: ${error.message}${suggestion ? '\n\n💡 Suggestion: ' + suggestion : ''}`;
        console.error(`❌ [${this.name}] ${errorType} in session ${sessionId || 'unknown'}:`, error);
        return {
            content: [{
                    type: 'text',
                    text: errorMessage
                }],
            isError: true,
            _meta: {
                errorType,
                retryable,
                suggestion,
                operation,
                url,
                sessionId
            }
        };
    }
    /**
     * Enhance the tool's input schema with background execution options
     * Override this in specific tools to customize the options
     */
    enhanceSchemaWithBackground(baseSchema) {
        return (0, background_schema_utils_1.addBackgroundOptions)(baseSchema, this.suggestedTimeout, this.supportsBackground);
    }
    /**
     * Get all interactable elements with consistent filtering applied.
     * This ensures all browser tools see the same element indexing.
     *
     * @param session Browser session
     * @param options Filtering options
     * @returns Promise<FilteredElement[]> Filtered elements with consistent indexing
     */
    async getInteractableElements(session, options = {}) {
        const { includeHidden = false, maxResults = 50 } = options;
        return await session.page.evaluate((params) => {
            const { includeHidden, maxResults, selectors } = params;
            // Use shared selectors for consistency
            const allSelectors = selectors;
            const selector = allSelectors.join(', ');
            const foundElements = document.querySelectorAll(selector);
            // Helper function to determine element category
            const getElementCategory = (element) => {
                const tag = element.tagName.toLowerCase();
                const role = element.getAttribute('role');
                const type = element.getAttribute('type');
                if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type || '')) || role === 'button') {
                    return 'Button';
                }
                else if (tag === 'a' || role === 'link') {
                    return 'Link';
                }
                else if (['select', 'textarea'].includes(tag) ||
                    (tag === 'input' && ['text', 'email', 'password', 'search', 'url', 'tel', 'number', 'checkbox', 'radio', 'file'].includes(type || '')) ||
                    element.getAttribute('contenteditable') === 'true') {
                    return 'Form Control';
                }
                else if (['tab', 'menuitem'].includes(role || '')) {
                    return 'Navigation';
                }
                else if (tag === 'form' || element.hasAttribute('onclick')) {
                    return 'Container';
                }
                else {
                    return 'Other';
                }
            };
            // Helper function to check if element is truly clickable using elementFromPoint
            const isTrulyClickable = (element) => {
                try {
                    const rect = element.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0)
                        return false;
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
                    return !!(elementAtPoint && (elementAtPoint === element ||
                        element.contains(elementAtPoint) ||
                        elementAtPoint.contains(element)));
                }
                catch (error) {
                    return false; // If any error occurs, assume not clickable
                }
            };
            // Helper function to detect element context
            const getElementContext = (el) => {
                const contexts = [];
                let current = el.parentElement;
                while (current && contexts.length < 3) {
                    const role = current.getAttribute('role');
                    const className = current.className;
                    const tagName = current.tagName.toLowerCase();
                    // Detect common UI patterns
                    if (role === 'navigation' || className.includes('nav') || tagName === 'nav') {
                        contexts.unshift('Navigation');
                    }
                    else if (role === 'banner' || className.includes('header') || tagName === 'header') {
                        contexts.unshift('Header');
                    }
                    else if (role === 'main' || className.includes('main') || tagName === 'main') {
                        contexts.unshift('Main content');
                    }
                    else if (role === 'complementary' || className.includes('sidebar') || className.includes('aside')) {
                        contexts.unshift('Sidebar');
                    }
                    else if (role === 'contentinfo' || className.includes('footer') || tagName === 'footer') {
                        contexts.unshift('Footer');
                    }
                    else if (className.includes('menu') || className.includes('dropdown')) {
                        contexts.unshift('Menu');
                    }
                    else if (className.includes('modal') || className.includes('dialog')) {
                        contexts.unshift('Modal');
                    }
                    else if (className.includes('toolbar') || className.includes('actionbar')) {
                        contexts.unshift('Toolbar');
                    }
                    current = current.parentElement;
                }
                return contexts.length > 0 ? ` (${contexts.join(' > ')})` : '';
            };
            // Generate unique selector
            const generateSelector = (el) => {
                if (el.id)
                    return `#${el.id}`;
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
                    const siblings = Array.from(parent.children).filter(sibling => sibling.tagName === el.tagName &&
                        sibling.className === el.className);
                    if (siblings.length > 1) {
                        const index = siblings.indexOf(el);
                        selector += `:nth-of-type(${index + 1})`;
                    }
                }
                return selector;
            };
            // Collect all elements first for duplicate detection
            const elementData = [];
            for (const element of foundElements) {
                if (elementData.length >= maxResults)
                    break;
                const rect = element.getBoundingClientRect();
                const computedStyle = window.getComputedStyle(element);
                // Check visibility - CONSISTENT logic across all tools
                const isVisible = rect.width > 0 &&
                    rect.height > 0 &&
                    computedStyle.visibility !== 'hidden' &&
                    computedStyle.display !== 'none' &&
                    computedStyle.opacity !== '0';
                if (!includeHidden && !isVisible)
                    continue;
                // Get text content (trimmed)
                let text = '';
                if (element.tagName.toLowerCase() === 'input') {
                    const input = element;
                    text = input.placeholder || input.value || input.type || '';
                }
                else if (element.tagName.toLowerCase() === 'img') {
                    const img = element;
                    text = img.alt || img.title || '';
                }
                else {
                    text = element.textContent?.trim() || '';
                }
                // Get all attributes
                const attributes = {};
                for (const attr of element.attributes) {
                    attributes[attr.name] = attr.value;
                }
                elementData.push({ element, rect, computedStyle, isVisible, text, attributes });
            }
            // Process elements with duplicate detection and consistent indexing
            const results = [];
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
                        ['button', 'link', 'tab', 'menuitem'].includes(element.getAttribute('role')) ||
                    (element.tagName.toLowerCase() === 'input' &&
                        ['button', 'submit', 'reset', 'checkbox', 'radio'].includes(element.type)) ||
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
                    const duplicates = elementData.filter(item => item.text === text &&
                        item.element.tagName === element.tagName);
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
        }, { includeHidden, maxResults, selectors: constants_1.INTERACTIVE_ELEMENT_SELECTORS });
    }
    /**
     * Get a specific interactable element by index
     *
     * @param session Browser session
     * @param index Element index (0-based)
     * @param options Filtering options (should match getInteractableElements call)
     * @returns Promise<FilteredElement | null> The element at the specified index, or null if not found
     */
    async getInteractableElementByIndex(session, index, options = {}) {
        const elements = await this.getInteractableElements(session, options);
        if (index >= 0 && index < elements.length) {
            return elements[index];
        }
        return null;
    }
}
exports.BaseBrowserTool = BaseBrowserTool;
