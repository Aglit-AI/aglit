"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.NavigateTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const sharp_1 = __importDefault(require("sharp"));
/**
 * Timeout wrapper for operations that might hang
 */
function withTimeout(promise, timeoutMs, operation) {
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            setTimeout(() => {
                reject(new Error(`${operation} timed out after ${timeoutMs}ms`));
            }, timeoutMs);
        })
    ]);
}
class NavigateTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'browse_website';
    }
    get name() {
        return 'Browse Website';
    }
    get description() {
        return 'Navigate to a website and capture a screenshot. Entry point that creates a browser session and returns session ID for use with other browser tools. HINT: For persistent login sessions, configure a browser profile in the Browser tab of the application first, then use the browserProfile parameter.';
    }
    // Fast navigation timeout
    get suggestedTimeout() {
        return 5000; // 5 seconds for navigation
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                url: {
                    type: 'string',
                    description: 'The URL to navigate to'
                },
                sessionId: {
                    type: 'string',
                    description: 'Optional session ID to reuse existing session. If not provided, generates unique session ID.'
                },
                profileMode: {
                    type: 'string',
                    enum: ['existing', 'dedicated', 'isolated'],
                    description: 'Profile mode: "existing" copies complete Chrome profile data (cookies, history, bookmarks, extensions, logins), "dedicated" creates persistent automation profile, "isolated" creates temporary session',
                    default: 'existing'
                },
                run_in_background: {
                    type: 'boolean',
                    description: 'Whether to run this tool in the background. Recommended for potentially slow navigation.'
                },
                timeout_ms: {
                    type: 'number',
                    description: 'Timeout in milliseconds (defaults to 60 seconds for navigation)'
                },
                process_id: {
                    type: 'string',
                    description: 'Optional custom process ID for tracking this background execution'
                },
                headless: {
                    type: 'boolean',
                    description: 'Run browser in headless mode (recommended for most tasks unless debugging). Headless mode is faster and more resource efficient.',
                    default: true
                },
                browserProfile: {
                    type: 'string',
                    description: 'ID of the managed browser profile to use. If provided, uses the configured profile with its network access controls and persistent data. If not provided, creates an isolated session.'
                }
            },
            required: ['url']
        };
    }
    constructor() {
        super();
        // Create screenshots directory
        this.screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
    }
    async execute(session, args) {
        // Get user-specified timeout or use environment-aware default
        const userTimeout = args.timeout_ms;
        const environmentTimeout = this.getEnvironmentAwareTimeout(args.url, 'navigate');
        const overallTimeout = userTimeout || environmentTimeout;
        console.log(`🌐 [Navigate] Starting navigation with ${overallTimeout}ms overall timeout`);
        try {
            // Wrap entire execution in timeout to prevent indefinite hanging
            return await withTimeout(this.executeNavigation(session, args), overallTimeout, 'Overall navigation');
        }
        catch (error) {
            console.error(`❌ [Navigate] Overall navigation timeout or error for: ${args.url}`);
            console.error(`🔍 [Navigate] Error details: ${error}`);
            // Return enhanced error with timeout context
            return this.handleExecutionError(error, {
                url: args.url,
                operation: `navigate_with_timeout_${overallTimeout}ms`,
                sessionId: session.sessionId
            });
        }
    }
    async executeNavigation(session, args) {
        try {
            console.log(`🌐 [Navigate] Navigating to: ${args.url}`);
            // Simple, fast navigation with 5-second timeout
            console.log(`⏰ [Navigate] Using fast navigation with 5-second timeout`);
            try {
                await session.page.goto(args.url, {
                    waitUntil: 'domcontentloaded', // Fast and reliable strategy
                    timeout: 5000
                });
                console.log(`✅ [Navigate] Successfully navigated to ${args.url}`);
            }
            catch (error) {
                console.error(`❌ [Navigate] Navigation failed for: ${args.url}`);
                return this.handleExecutionError(error, {
                    url: args.url,
                    operation: 'navigate',
                    sessionId: session.sessionId
                });
            }
            // Get page information with timeout protection
            let title = 'Unknown Title';
            let currentUrl = args.url;
            let screenshotBase64 = '';
            try {
                title = await withTimeout(session.page.title(), 5000, 'Page title retrieval');
            }
            catch (error) {
                console.warn(`⚠️ [Navigate] Failed to get page title: ${error}`);
                title = 'Title unavailable';
            }
            try {
                currentUrl = session.page.url();
            }
            catch (error) {
                console.warn(`⚠️ [Navigate] Failed to get current URL: ${error}`);
                // currentUrl already set to args.url as fallback
            }
            // Log how many console logs have been captured so far
            console.log(`📊 [Navigate] Captured ${session.consoleLogs.length} console logs so far`);
            // Take a screenshot for context with timeout protection
            try {
                console.log(`📸 [Navigate] Taking screenshot...`);
                const screenshot = await withTimeout(session.page.screenshot({ type: 'png', fullPage: false }), 15000, 'Screenshot capture');
                const compressedBuffer = await withTimeout((0, sharp_1.default)(screenshot).jpeg({ quality: 70 }).toBuffer(), 10000, 'Screenshot compression');
                screenshotBase64 = compressedBuffer.toString('base64');
                console.log(`✅ [Navigate] Screenshot captured successfully`);
            }
            catch (error) {
                console.warn(`⚠️ [Navigate] Screenshot failed: ${error}`);
                // screenshotBase64 remains empty string, tool continues without screenshot
            }
            console.log(`✅ [Navigate] Navigation completed successfully for: ${args.url}`);
            console.log(`📊 [Navigate] Final status - Title: "${title}", URL: ${currentUrl}, Screenshot: ${screenshotBase64 ? 'captured' : 'unavailable'}`);
            return {
                content: [{
                        type: 'text',
                        text: `🌐 Successfully navigated to ${args.url}\n\nPage Title: ${title}\nCurrent URL: ${currentUrl}\n\nSession ID: ${session.sessionId}\nPlaywright browser is now controlling the page and ready for automation.${screenshotBase64 ? '\n\n📸 Screenshot captured for context.' : '\n\n⚠️ Screenshot unavailable due to page loading issues.'}`
                    }],
                isError: false,
                _meta: {
                    screenshot: screenshotBase64,
                    pageInfo: {
                        title,
                        url: currentUrl,
                        sessionId: session.sessionId
                    }
                }
            };
        }
        catch (error) {
            // Use enhanced error handling for any unexpected errors
            return this.handleExecutionError(error, {
                url: args.url,
                operation: 'navigate',
                sessionId: session.sessionId
            });
        }
    }
}
exports.NavigateTool = NavigateTool;
