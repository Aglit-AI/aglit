"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GetPageElementsTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const sharp_1 = __importDefault(require("sharp"));
class GetPageElementsTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'get_page_elements';
    }
    get name() {
        return 'Get Page Elements';
    }
    get description() {
        return 'Find all interactable elements on the current page (buttons, links, inputs, etc.). Each element gets an ID number that can be used with click_element.';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                includeHidden: { type: 'boolean', description: 'Include hidden elements', default: false },
                maxResults: { type: 'number', description: 'Maximum number of elements to return', default: 50 },
                includeScreenshot: { type: 'boolean', description: 'Include page screenshot', default: true }
            }
        };
    }
    async execute(session, args) {
        try {
            const { includeHidden = false, maxResults = 50, includeScreenshot = true } = args;
            const elementTypes = ['button', 'a', 'input', 'select', 'textarea', 'form', '[onclick]', '[role="button"]'];
            console.log(`🔍 [GetPageElements] Finding interactable elements on page`);
            // Use base class method for consistent element filtering
            const rawElements = await this.getInteractableElements(session, {
                includeHidden,
                maxResults
            });
            // Convert to PageElement format for compatibility
            const elements = rawElements.map(el => ({
                index: el.index,
                tag: el.tag,
                type: el.type,
                text: el.text,
                attributes: el.attributes,
                boundingBox: {
                    x: el.rect.x,
                    y: el.rect.y,
                    width: el.rect.width,
                    height: el.rect.height
                },
                isVisible: el.isVisible,
                isClickable: el.isClickable,
                selector: el.selector,
                category: el.category,
                isTrulyClickable: el.isTrulyClickable
            }));
            // Take screenshot if requested
            let screenshot = null;
            if (includeScreenshot) {
                const screenshotBuffer = await session.page.screenshot({
                    type: 'png',
                    fullPage: false,
                    clip: undefined // Show current viewport
                });
                const compressedBuffer = await (0, sharp_1.default)(screenshotBuffer).jpeg({ quality: 70 }).toBuffer();
                screenshot = compressedBuffer.toString('base64');
            }
            // Format results
            const summary = {
                totalElements: elements.length,
                clickableElements: elements.filter(el => el.isClickable).length,
                visibleElements: elements.filter(el => el.isVisible).length,
                trulyClickableElements: elements.filter(el => el.isTrulyClickable === true).length,
                obstructedElements: elements.filter(el => el.isTrulyClickable === false).length,
                elementTypes: [...new Set(elements.map(el => el.tag))],
                categories: [...new Set(elements.map(el => el.category))],
                pageTitle: await session.page.title(),
                pageUrl: session.page.url()
            };
            // Create formatted text output
            let resultText = `🔍 **Found ${elements.length} interactable elements on page**\n\n`;
            resultText += `📊 **Summary:**\n`;
            resultText += `- Total elements: ${summary.totalElements}\n`;
            resultText += `- Clickable elements: ${summary.clickableElements}\n`;
            resultText += `- Visible elements: ${summary.visibleElements}\n`;
            resultText += `- Truly clickable: ${summary.trulyClickableElements} ✅\n`;
            resultText += `- Obstructed: ${summary.obstructedElements} ⚠️\n`;
            resultText += `- Categories: ${summary.categories.join(', ')}\n`;
            resultText += `- Page: ${summary.pageTitle} (${summary.pageUrl})\n\n`;
            if (elements.length > 0) {
                resultText += `📋 **Interactive Elements:**\n`;
                resultText += `*Use the ID number (e.g., "0", "1", "2") when clicking elements with click_element tool*\n\n`;
                elements.forEach((element, idx) => {
                    const visibility = element.isVisible ? '👁️' : '🙈';
                    const clickable = element.isClickable ? '🖱️' : '📄';
                    const type = element.type ? `[${element.type}]` : '';
                    // Truly clickable indicator
                    const trulyClickable = element.isTrulyClickable === true ? '✅' :
                        element.isTrulyClickable === false ? '⚠️' : '';
                    resultText += `**ID: ${element.index}** ${visibility}${clickable} \`<${element.tag}${type}>\` ${trulyClickable}\n`;
                    resultText += `   ${element.category}\n`;
                    if (element.text) {
                        resultText += `   Text: "${element.text}"\n`;
                    }
                    if (element.attributes.id) {
                        resultText += `   HTML ID: #${element.attributes.id}\n`;
                    }
                    if (element.attributes.class) {
                        resultText += `   Classes: .${element.attributes.class.split(' ').join('.')}\n`;
                    }
                    resultText += `   Position: (${element.boundingBox.x}, ${element.boundingBox.y})\n`;
                    resultText += `   Size: ${element.boundingBox.width}×${element.boundingBox.height}\n`;
                    resultText += `   Selector: ${element.selector}\n\n`;
                });
            }
            else {
                resultText += `No interactable elements found on this page.\n`;
            }
            return {
                content: [{
                        type: 'text',
                        text: resultText
                    }],
                isError: false,
                _meta: {
                    screenshot,
                    elements,
                    summary,
                    sessionId: session.sessionId
                }
            };
        }
        catch (error) {
            console.error(`❌ [GetPageElements] Error:`, error);
            return {
                content: [{
                        type: 'text',
                        text: `Error finding page elements: ${error instanceof Error ? error.message : error}`
                    }],
                isError: true
            };
        }
    }
}
exports.GetPageElementsTool = GetPageElementsTool;
