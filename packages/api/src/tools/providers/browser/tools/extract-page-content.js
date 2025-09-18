"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExtractPageContentTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const sharp_1 = __importDefault(require("sharp"));
class ExtractPageContentTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'extract_page_content';
    }
    get name() {
        return 'Extract Page Content';
    }
    get description() {
        return 'Extract text content from the current page or a specific element';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                selector: { type: 'string', description: 'CSS selector to extract text from specific element (optional - extracts from entire page if not provided)' },
                maxTextLength: { type: 'number', description: 'Maximum text length', default: 50000 },
                includeScreenshot: { type: 'boolean', description: 'Include screenshot', default: true }
            }
        };
    }
    async execute(session, args) {
        const options = {
            selector: args.selector,
            maxTextLength: args.maxTextLength ?? 50000,
            includeScreenshot: args.includeScreenshot ?? true
        };
        try {
            const { selector, maxTextLength = 50000, includeScreenshot = true } = options;
            console.log(`📄 [ExtractPageContent] Extracting page content${selector ? ' for selector: ' + selector : ''}`);
            let extractedText;
            let elementInfo = '';
            if (selector) {
                // Extract text from specific element
                try {
                    const element = await session.page.waitForSelector(selector, { timeout: 5000 });
                    if (element) {
                        extractedText = await element.textContent() || '';
                        const tagName = await element.evaluate(el => el.tagName.toLowerCase());
                        elementInfo = `from <${tagName}> element "${selector}"`;
                    }
                    else {
                        throw new Error(`Element "${selector}" not found`);
                    }
                }
                catch (error) {
                    throw new Error(`Failed to find element "${selector}": ${error instanceof Error ? error.message : error}`);
                }
            }
            else {
                // Extract all visible text from page
                extractedText = await session.page.evaluate(() => {
                    return document.body.innerText;
                });
                elementInfo = 'from entire page';
            }
            // Truncate if too long
            if (extractedText.length > maxTextLength) {
                extractedText = extractedText.substring(0, maxTextLength) + '... [truncated]';
            }
            // Take screenshot if requested
            let screenshot = null;
            if (includeScreenshot) {
                const screenshotBuffer = await session.page.screenshot({
                    type: 'png',
                    fullPage: false
                });
                const compressedBuffer = await (0, sharp_1.default)(screenshotBuffer).jpeg({ quality: 70 }).toBuffer();
                screenshot = compressedBuffer.toString('base64');
            }
            // Get current page info
            const currentUrl = session.page.url();
            const currentTitle = await session.page.title();
            const resultText = `📄 **Page Content Extracted** ${elementInfo}\n\n` +
                `**Title:** ${currentTitle}\n` +
                `**URL:** ${currentUrl}\n\n` +
                `**Extracted Text:**\n${extractedText}\n\n` +
                `**Content Length:** ${extractedText.length} characters\n\n` +
                `✅ Content extraction completed and screenshot captured.`;
            return {
                content: [{
                        type: 'text',
                        text: resultText
                    }],
                isError: false,
                _meta: {
                    screenshot,
                    extractedText,
                    textLength: extractedText.length,
                    pageInfo: {
                        title: currentTitle,
                        url: currentUrl,
                        sessionId: session.sessionId
                    },
                    extractionOptions: options
                }
            };
        }
        catch (error) {
            console.error(`❌ [ExtractPageContent] Error:`, error);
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
                        text: `❌ **Page content extraction failed:** ${error instanceof Error ? error.message : error}\n\n` +
                            `Please verify the page has loaded completely and try again.`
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
exports.ExtractPageContentTool = ExtractPageContentTool;
