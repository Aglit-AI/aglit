"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.InputTextTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const constants_1 = require("../constants");
const sharp_1 = __importDefault(require("sharp"));
class InputTextTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'input_text';
    }
    get name() {
        return 'Input Text';
    }
    get description() {
        return 'Type text into an input field, textarea, or editable element';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                text: { type: 'string', description: 'Text to input' },
                index: { type: 'number', description: 'Input element ID number from get_page_elements (e.g., 1, 2, 3)' },
                selector: { type: 'string', description: 'CSS selector or XPath for input element' },
                placeholder: { type: 'string', description: 'Find input by placeholder text' },
                clearFirst: { type: 'boolean', description: 'Clear existing content first', default: true },
                pressEnter: { type: 'boolean', description: 'Press Enter after typing', default: false },
                delay: { type: 'number', description: 'Delay between keystrokes (ms)', default: 100 }
            },
            required: ['text']
        };
    }
    async execute(session, args) {
        const { text, index, selector, placeholder, clearFirst = true, pressEnter = false, delay = 100 } = args;
        try {
            console.log(`⌨️ [InputText] Typing text: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`);
            let targetElement = null;
            let elementInfo = '';
            // Method 1: Input by element index (from get-page-elements)
            if (index !== undefined) {
                // Validate 1-based index
                if (index < 1) {
                    throw new Error(`Invalid index ${index}. Element indices start at 1.`);
                }
                // Convert 1-based user index to 0-based array index
                const arrayIndex = index - 1;
                console.log(`🎯 [InputText] Finding input element by index: ${index} (array index: ${arrayIndex})`);
                const elementData = await session.page.evaluate((args) => {
                    const { idx, selectors } = args;
                    // Use shared selectors passed from Node.js context
                    const inputSelectors = selectors;
                    const selector = inputSelectors.join(', ');
                    const elements = document.querySelectorAll(selector);
                    if (idx >= 0 && idx < elements.length) {
                        const element = elements[idx];
                        const rect = element.getBoundingClientRect();
                        return {
                            found: true,
                            tag: element.tagName.toLowerCase(),
                            type: element.getAttribute('type') || 'text',
                            placeholder: element.getAttribute('placeholder') || '',
                            value: element.value || element.textContent || '',
                            boundingBox: {
                                x: rect.x + rect.width / 2,
                                y: rect.y + rect.height / 2,
                                width: rect.width,
                                height: rect.height
                            }
                        };
                    }
                    return { found: false };
                }, { idx: arrayIndex, selectors: constants_1.INPUT_ELEMENT_SELECTORS });
                if (elementData.found && elementData.boundingBox) {
                    // Click to focus the element
                    await session.page.mouse.click(elementData.boundingBox.x, elementData.boundingBox.y);
                    elementInfo = `Input [${index}] <${elementData.tag}> type="${elementData.type}" placeholder="${elementData.placeholder}"`;
                }
                else {
                    throw new Error(`Input element with index ${index} not found`);
                }
            }
            // Method 2: Input by CSS selector or XPath
            else if (selector) {
                console.log(`🎯 [InputText] Finding input element by selector: ${selector}`);
                try {
                    // Try CSS selector first
                    targetElement = await session.page.waitForSelector(selector, { timeout: 5000 });
                    if (targetElement) {
                        await targetElement.click(); // Focus the element
                        const elementData = await targetElement.evaluate(el => ({
                            tag: el.tagName.toLowerCase(),
                            type: el.getAttribute('type') || 'text',
                            placeholder: el.getAttribute('placeholder') || '',
                            value: el.value || el.textContent || ''
                        }));
                        elementInfo = `Input "${selector}" <${elementData.tag}> type="${elementData.type}"`;
                    }
                }
                catch (error) {
                    // If CSS selector fails, try as XPath
                    if (selector.startsWith('//') || selector.startsWith('(')) {
                        targetElement = await session.page.waitForSelector(`xpath=${selector}`, { timeout: 5000 });
                        if (targetElement) {
                            await targetElement.click();
                            const elementData = await targetElement.evaluate(el => ({
                                tag: el.tagName.toLowerCase(),
                                type: el.getAttribute('type') || 'text',
                                placeholder: el.getAttribute('placeholder') || ''
                            }));
                            elementInfo = `Input "${selector}" <${elementData.tag}> type="${elementData.type}"`;
                        }
                    }
                    else {
                        throw error;
                    }
                }
            }
            // Method 3: Input by placeholder text
            else if (placeholder) {
                console.log(`🎯 [InputText] Finding input element by placeholder: "${placeholder}"`);
                const elementFound = await session.page.evaluate((placeholderText) => {
                    const inputs = document.querySelectorAll('input, textarea, [contenteditable="true"]');
                    for (const input of inputs) {
                        const inputPlaceholder = input.getAttribute('placeholder');
                        if (inputPlaceholder && inputPlaceholder.toLowerCase().includes(placeholderText.toLowerCase())) {
                            const rect = input.getBoundingClientRect();
                            if (rect.width > 0 && rect.height > 0) {
                                return {
                                    found: true,
                                    x: rect.x + rect.width / 2,
                                    y: rect.y + rect.height / 2,
                                    tag: input.tagName.toLowerCase(),
                                    type: input.getAttribute('type') || 'text',
                                    placeholder: inputPlaceholder
                                };
                            }
                        }
                    }
                    return { found: false };
                }, placeholder);
                if (elementFound.found && elementFound.x !== undefined && elementFound.y !== undefined) {
                    await session.page.mouse.click(elementFound.x, elementFound.y);
                    elementInfo = `Input with placeholder "${placeholder}" <${elementFound.tag}> type="${elementFound.type}"`;
                }
                else {
                    throw new Error(`Input element with placeholder "${placeholder}" not found`);
                }
            }
            else {
                throw new Error('Must provide either index, selector, or placeholder to identify the input element');
            }
            // Clear existing content if requested
            if (clearFirst) {
                // Select all content and delete it
                await session.page.keyboard.press('Control+a');
                await session.page.keyboard.press('Delete');
                await session.page.waitForTimeout(100);
            }
            // Type the text with optional delay between keystrokes
            if (delay > 0) {
                await session.page.keyboard.type(text, { delay });
            }
            else {
                await session.page.keyboard.type(text);
            }
            // Press Enter if requested
            if (pressEnter) {
                await session.page.keyboard.press('Enter');
                await session.page.waitForTimeout(500); // Wait for potential form submission
            }
            // Take screenshot after input
            const screenshot = await session.page.screenshot({
                type: 'png',
                fullPage: false
            });
            const compressedBuffer = await (0, sharp_1.default)(screenshot).jpeg({ quality: 70 }).toBuffer();
            const screenshotBase64 = compressedBuffer.toString('base64');
            // Get current page info
            const currentUrl = session.page.url();
            const currentTitle = await session.page.title();
            const actions = [
                clearFirst ? 'cleared field' : null,
                `typed "${text.length > 100 ? text.substring(0, 100) + '...' : text}"`,
                pressEnter ? 'pressed Enter' : null
            ].filter(Boolean).join(', ');
            const resultText = `⌨️ **Successfully input text:** ${elementInfo}\n\n` +
                `📝 **Actions:** ${actions}\n` +
                `📄 **Current Page:** ${currentTitle}\n` +
                `🌐 **URL:** ${currentUrl}\n\n` +
                `✅ Text input completed and screenshot captured.`;
            return {
                content: [{
                        type: 'text',
                        text: resultText
                    }],
                isError: false,
                _meta: {
                    screenshot: screenshotBase64,
                    inputElement: elementInfo,
                    textInput: text,
                    actions: {
                        cleared: clearFirst,
                        pressedEnter: pressEnter,
                        textLength: text.length
                    },
                    pageInfo: {
                        title: currentTitle,
                        url: currentUrl,
                        sessionId: session.sessionId
                    }
                }
            };
        }
        catch (error) {
            console.error(`❌ [InputText] Error:`, error);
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
                        text: `❌ **Text input failed:** ${error instanceof Error ? error.message : error}\n\n` +
                            `Please verify the input element exists and is editable. You can use the "get_page_elements" tool to find available input fields.`
                    }],
                isError: true,
                _meta: {
                    screenshot,
                    error: error instanceof Error ? error.message : String(error),
                    attemptedText: text
                }
            };
        }
    }
}
exports.InputTextTool = InputTextTool;
