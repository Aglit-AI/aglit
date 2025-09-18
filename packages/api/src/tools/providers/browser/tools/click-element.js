"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ClickElementTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const sharp_1 = __importDefault(require("sharp"));
class ClickElementTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'click_element';
    }
    get name() {
        return 'Click Element';
    }
    get description() {
        return 'Click on an element by ID number from get_page_elements';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                index: { type: 'number', description: 'Element ID number from get_page_elements (e.g., 1, 2, 3)' },
                waitForNavigation: { type: 'boolean', description: 'Wait for page navigation', default: true },
                button: { type: 'string', enum: ['left', 'right', 'middle'], default: 'left' }
            },
            required: ['index']
        };
    }
    async execute(session, args) {
        try {
            const { index, waitForNavigation = true, button = 'left', modifiers = [] } = args;
            console.log(`🖱️ [ClickElement] Clicking element with index: ${index}`);
            // Validate 0-based index
            if (index < 0) {
                throw new Error(`Invalid index ${index}. Element indices start at 0.`);
            }
            console.log(`🎯 [ClickElement] Finding element by index: ${index}`);
            // Use base class method to get the element with consistent filtering
            const element = await this.getInteractableElementByIndex(session, index);
            if (!element) {
                throw new Error(`Element with ID ${index} not found. Use get_page_elements to see available elements.`);
            }
            // Pre-click validation
            const warnings = [];
            if (!element.isClickable) {
                throw new Error(`Element ${index} is not marked as clickable. This element may not be interactive. Please verify with get_page_elements.`);
            }
            if (element.isTrulyClickable === false) {
                warnings.push(`Element appears to be obstructed or not truly clickable - another element may be on top`);
            }
            if (element.category === 'Container') {
                warnings.push(`Clicking a container element - this may trigger unexpected behavior`);
            }
            if (!element.isVisible) {
                throw new Error(`Element ${index} is not visible. Cannot click invisible elements.`);
            }
            // Calculate click position (center of element)
            const clickX = element.rect.x + element.rect.width / 2;
            const clickY = element.rect.y + element.rect.height / 2;
            await session.page.mouse.click(clickX, clickY, {
                button,
                clickCount: 1
            });
            const elementInfo = `Element [${index}] <${element.tag}> "${element.text.substring(0, 50)}..." (${element.category})`;
            // Wait for potential navigation if requested
            let navigationResult = '';
            if (waitForNavigation) {
                try {
                    await session.page.waitForLoadState('networkidle', { timeout: 3000 });
                    navigationResult = ' (waited for page load)';
                }
                catch (error) {
                    // Navigation wait timeout is not critical, continue
                    console.log(`ℹ️ [ClickElement] Navigation wait timeout (non-critical)`);
                }
            }
            // Take screenshot after click
            const screenshot = await session.page.screenshot({
                type: 'png',
                fullPage: false
            });
            const compressedBuffer = await (0, sharp_1.default)(screenshot).jpeg({ quality: 70 }).toBuffer();
            const screenshotBase64 = compressedBuffer.toString('base64');
            // Get current page info
            const currentUrl = session.page.url();
            const currentTitle = await session.page.title();
            const resultText = `🖱️ **Successfully clicked:** ${elementInfo}${navigationResult}\n\n` +
                `📄 **Current Page:** ${currentTitle}\n` +
                `🌐 **URL:** ${currentUrl}\n\n` +
                `✅ Click completed and screenshot captured.`;
            return {
                content: [{
                        type: 'text',
                        text: resultText
                    }],
                isError: false,
                _meta: {
                    screenshot: screenshotBase64,
                    clickedElement: elementInfo,
                    pageInfo: {
                        title: currentTitle,
                        url: currentUrl,
                        sessionId: session.sessionId
                    },
                    navigationOccurred: navigationResult.length > 0
                }
            };
        }
        catch (error) {
            console.error(`❌ [ClickElement] Error:`, error);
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
                        text: `❌ **Click failed:** ${error instanceof Error ? error.message : error}\n\n` +
                            `Please verify the element exists and is clickable. You can use the "get_page_elements" tool to find available elements.`
                    }],
                isError: true,
                _meta: {
                    screenshot,
                    error: error instanceof Error ? error.message : String(error)
                }
            };
        }
    }
}
exports.ClickElementTool = ClickElementTool;
