"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ScrollActionsTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const constants_1 = require("../constants");
const sharp_1 = __importDefault(require("sharp"));
class ScrollActionsTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'scroll_page';
    }
    get name() {
        return 'Scroll Page';
    }
    get description() {
        return 'Scroll the page in various ways (top, bottom, percentage, to element, etc.)';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                action: {
                    type: 'string',
                    enum: ['scroll_to_top', 'scroll_to_bottom', 'scroll_to_percent', 'scroll_to_element', 'scroll_to_text', 'scroll_by_pixels'],
                    description: 'Type of scroll action to perform'
                },
                percent: { type: 'number', description: 'Percentage (0-100) for scroll_to_percent', minimum: 0, maximum: 100 },
                elementIndex: { type: 'number', description: 'Element ID number from get_page_elements for scroll_to_element (e.g., 1, 2, 3)' },
                elementSelector: { type: 'string', description: 'CSS selector for scroll_to_element' },
                searchText: { type: 'string', description: 'Text to find for scroll_to_text' },
                pixels: {
                    type: 'object',
                    description: 'Pixel offset for scroll_by_pixels',
                    properties: { x: { type: 'number' }, y: { type: 'number' } }
                },
                smooth: { type: 'boolean', description: 'Use smooth scrolling', default: true }
            },
            required: ['action']
        };
    }
    async execute(session, args) {
        const { action, percent, elementIndex, elementSelector, searchText, pixels, smooth = true, waitForLoad = true } = args;
        try {
            console.log(`📜 [ScrollActions] Performing scroll action: ${action}`);
            let scrollResult = '';
            switch (action) {
                case 'scroll_to_top':
                    await session.page.evaluate((smoothScroll) => {
                        window.scrollTo({
                            top: 0,
                            left: 0,
                            behavior: smoothScroll ? 'smooth' : 'instant'
                        });
                    }, smooth);
                    scrollResult = 'Scrolled to top of page';
                    break;
                case 'scroll_to_bottom':
                    await session.page.evaluate((smoothScroll) => {
                        const documentHeight = Math.max(document.body.scrollHeight, document.body.offsetHeight, document.documentElement.clientHeight, document.documentElement.scrollHeight, document.documentElement.offsetHeight);
                        window.scrollTo({
                            top: documentHeight,
                            left: 0,
                            behavior: smoothScroll ? 'smooth' : 'instant'
                        });
                    }, smooth);
                    scrollResult = 'Scrolled to bottom of page';
                    break;
                case 'scroll_to_percent':
                    if (percent === undefined || percent < 0 || percent > 100) {
                        throw new Error('Percent parameter must be between 0 and 100');
                    }
                    await session.page.evaluate((args) => {
                        const [percentage, smoothScroll] = args;
                        const documentHeight = Math.max(document.body.scrollHeight, document.body.offsetHeight, document.documentElement.clientHeight, document.documentElement.scrollHeight, document.documentElement.offsetHeight);
                        const viewportHeight = window.innerHeight;
                        const maxScrollTop = documentHeight - viewportHeight;
                        const targetScrollTop = (percentage / 100) * maxScrollTop;
                        window.scrollTo({
                            top: targetScrollTop,
                            left: 0,
                            behavior: smoothScroll ? 'smooth' : 'instant'
                        });
                    }, [percent, smooth]);
                    scrollResult = `Scrolled to ${percent}% of page`;
                    break;
                case 'scroll_to_element':
                    if (!elementIndex && !elementSelector) {
                        throw new Error('Either elementIndex or elementSelector must be provided');
                    }
                    if (elementIndex !== undefined) {
                        // Validate 1-based index
                        if (elementIndex < 1) {
                            throw new Error(`Invalid elementIndex ${elementIndex}. Element indices start at 1.`);
                        }
                        // Convert 1-based user index to 0-based array index
                        const arrayIndex = elementIndex - 1;
                        // Scroll to element by index from get-page-elements
                        const scrolled = await session.page.evaluate((args) => {
                            const { idx, smoothScroll, selectors } = args;
                            // Use shared selectors passed from Node.js context
                            const allSelectors = selectors;
                            const selector = allSelectors.join(', ');
                            const elements = document.querySelectorAll(selector);
                            if (idx >= 0 && idx < elements.length) {
                                const element = elements[idx];
                                element.scrollIntoView({
                                    behavior: smoothScroll ? 'smooth' : 'instant',
                                    block: 'center',
                                    inline: 'nearest'
                                });
                                return {
                                    success: true,
                                    tag: element.tagName.toLowerCase(),
                                    text: element.textContent?.trim() || ''
                                };
                            }
                            return { success: false };
                        }, { idx: arrayIndex, smoothScroll: smooth, selectors: constants_1.INTERACTIVE_ELEMENT_SELECTORS });
                        if (scrolled.success) {
                            scrollResult = `Scrolled to element [${elementIndex}] <${scrolled.tag}> "${scrolled.text}"`;
                        }
                        else {
                            throw new Error(`Element with index ${elementIndex} not found`);
                        }
                    }
                    else if (elementSelector) {
                        // Scroll to element by selector
                        try {
                            const element = await session.page.waitForSelector(elementSelector, { timeout: 5000 });
                            if (element) {
                                await element.evaluate((el, smoothScrolling) => {
                                    el.scrollIntoView({
                                        behavior: smoothScrolling ? 'smooth' : 'instant',
                                        block: 'center',
                                        inline: 'nearest'
                                    });
                                }, smooth);
                                const elementInfo = await element.evaluate(el => ({
                                    tag: el.tagName.toLowerCase(),
                                    text: el.textContent?.trim() || ''
                                }));
                                scrollResult = `Scrolled to element "${elementSelector}" <${elementInfo.tag}> "${elementInfo.text}"`;
                            }
                        }
                        catch (error) {
                            throw new Error(`Element "${elementSelector}" not found`);
                        }
                    }
                    break;
                case 'scroll_to_text':
                    if (!searchText) {
                        throw new Error('searchText parameter is required for scroll_to_text action');
                    }
                    const textScrolled = await session.page.evaluate((args) => {
                        const [text, smoothScroll] = args;
                        // Find all elements containing the text
                        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
                        let textNode;
                        while (textNode = walker.nextNode()) {
                            if (textNode.textContent?.toLowerCase().includes(text.toLowerCase())) {
                                const element = textNode.parentElement;
                                if (element) {
                                    element.scrollIntoView({
                                        behavior: smoothScroll ? 'smooth' : 'instant',
                                        block: 'center',
                                        inline: 'nearest'
                                    });
                                    return {
                                        success: true,
                                        tag: element.tagName.toLowerCase(),
                                        text: textNode.textContent.trim()
                                    };
                                }
                            }
                        }
                        return { success: false };
                    }, [searchText, smooth]);
                    if (textScrolled.success) {
                        scrollResult = `Scrolled to text "${searchText}" in <${textScrolled.tag}> element`;
                    }
                    else {
                        throw new Error(`Text "${searchText}" not found on page`);
                    }
                    break;
                case 'scroll_by_pixels':
                    if (!pixels) {
                        throw new Error('pixels parameter is required for scroll_by_pixels action');
                    }
                    await session.page.evaluate((args) => {
                        const [pixelOffset, smoothScroll] = args;
                        window.scrollBy({
                            top: pixelOffset.y,
                            left: pixelOffset.x,
                            behavior: smoothScroll ? 'smooth' : 'instant'
                        });
                    }, [pixels, smooth]);
                    scrollResult = `Scrolled by ${pixels.x}px horizontally and ${pixels.y}px vertically`;
                    break;
                default:
                    throw new Error(`Unknown scroll action: ${action}`);
            }
            // Wait for content to load after scrolling if requested
            if (waitForLoad) {
                try {
                    await session.page.waitForLoadState('networkidle', { timeout: 2000 });
                }
                catch (error) {
                    // Timeout is not critical, continue
                    console.log(`ℹ️ [ScrollActions] Network idle timeout (non-critical)`);
                }
            }
            // Get current scroll position
            const scrollInfo = await session.page.evaluate(() => {
                const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
                const scrollLeft = window.pageXOffset || document.documentElement.scrollLeft;
                const documentHeight = Math.max(document.body.scrollHeight, document.body.offsetHeight, document.documentElement.clientHeight, document.documentElement.scrollHeight, document.documentElement.offsetHeight);
                const viewportHeight = window.innerHeight;
                const maxScrollTop = documentHeight - viewportHeight;
                const scrollPercent = maxScrollTop > 0 ? (scrollTop / maxScrollTop) * 100 : 0;
                return {
                    scrollTop,
                    scrollLeft,
                    documentHeight,
                    viewportHeight,
                    scrollPercent: Math.round(scrollPercent * 10) / 10
                };
            });
            // Take screenshot after scrolling
            const screenshot = await session.page.screenshot({
                type: 'png',
                fullPage: false
            });
            const compressedBuffer = await (0, sharp_1.default)(screenshot).jpeg({ quality: 70 }).toBuffer();
            const screenshotBase64 = compressedBuffer.toString('base64');
            // Get current page info
            const currentUrl = session.page.url();
            const currentTitle = await session.page.title();
            const resultText = `📜 **Scroll completed:** ${scrollResult}\n\n` +
                `📍 **Current Position:** ${scrollInfo.scrollPercent}% down the page\n` +
                `📏 **Scroll Offset:** ${scrollInfo.scrollTop}px from top, ${scrollInfo.scrollLeft}px from left\n` +
                `📄 **Page Height:** ${scrollInfo.documentHeight}px (viewport: ${scrollInfo.viewportHeight}px)\n\n` +
                `📄 **Current Page:** ${currentTitle}\n` +
                `🌐 **URL:** ${currentUrl}\n\n` +
                `✅ Scroll completed and screenshot captured.`;
            return {
                content: [{
                        type: 'text',
                        text: resultText
                    }],
                isError: false,
                _meta: {
                    screenshot: screenshotBase64,
                    scrollAction: action,
                    scrollResult,
                    scrollInfo,
                    pageInfo: {
                        title: currentTitle,
                        url: currentUrl,
                        sessionId: session.sessionId
                    }
                }
            };
        }
        catch (error) {
            console.error(`❌ [ScrollActions] Error:`, error);
            // Still try to take a screenshot for debugging
            let screenshot = null;
            try {
                const screenshotBuffer = await session.page.screenshot({ type: 'png', fullPage: false });
                const compressedBuffer = await (0, sharp_1.default)(screenshotBuffer).jpeg({ quality: 70 }).toBuffer();
                screenshot = compressedBuffer.toString('base64');
            }
            catch (screenshotError) {
                console.error('Failed to capture error screenshot:', screenshotError);
            }
            return {
                content: [{
                        type: 'text',
                        text: `❌ **Scroll action failed:** ${error instanceof Error ? error.message : error}\n\n` +
                            `Action attempted: ${action}\n` +
                            `Please verify the scroll parameters and try again.`
                    }],
                isError: true,
                _meta: {
                    screenshot,
                    error: error instanceof Error ? error.message : String(error),
                    attemptedAction: action
                }
            };
        }
    }
}
exports.ScrollActionsTool = ScrollActionsTool;
