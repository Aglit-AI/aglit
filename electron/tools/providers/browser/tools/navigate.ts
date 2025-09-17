import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';
import { BaseBrowserTool } from '../base-browser-tool.js';
import * as path from 'path';
import * as os from 'os';
import sharp from 'sharp';

/**
 * Timeout wrapper for operations that might hang
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`${operation} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    })
  ]);
}

export class NavigateTool extends BaseBrowserTool {
  get id(): string {
    return 'browse_website';
  }

  get name(): string {
    return 'Browse Website';
  }

  get description(): string {
    return 'Navigate to a website and capture a screenshot. Entry point that creates a browser session and returns session ID for use with other browser tools. HINT: For persistent login sessions, configure a browser profile in the Browser tab of the application first, then use the browserProfile parameter.';
  }

  // Navigation can take longer, especially for slow sites
  get suggestedTimeout(): number {
    return 60000; // 60 seconds for navigation
  }

  get inputSchema() {
    return {
      type: 'object' as const,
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
          default: false
        },
        browserProfile: {
          type: 'string',
          description: 'ID of the managed browser profile to use. If provided, uses the configured profile with its network access controls and persistent data. If not provided, creates an isolated session.'
        }
      },
      required: ['url']
    };
  }

  private screenshotDir: string;

  constructor() {
    super();
    // Create screenshots directory
    this.screenshotDir = path.join(os.tmpdir(), 'enterprise-desktop-screenshots');
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    // Get user-specified timeout or use environment-aware default
    const userTimeout = args.timeout_ms;
    const environmentTimeout = this.getEnvironmentAwareTimeout(args.url, 'navigate');
    const overallTimeout = userTimeout || environmentTimeout;

    console.log(`🌐 [Navigate] Starting navigation with ${overallTimeout}ms overall timeout`);

    try {
      // Wrap entire execution in timeout to prevent indefinite hanging
      return await withTimeout(this.executeNavigation(session, args), overallTimeout, 'Overall navigation');
    } catch (error) {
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

  private async executeNavigation(session: BrowserSession, args: any): Promise<CallToolResult> {
    try {
      console.log(`🌐 [Navigate] Navigating to: ${args.url}`);

      // Use environment-aware timeout for this URL
      const environmentTimeout = this.getEnvironmentAwareTimeout(args.url, 'navigate');
      console.log(`⏰ [Navigate] Using environment-aware timeout: ${environmentTimeout}ms`);

    // Smart wait strategy based on URL type
    const url = new URL(args.url);
    const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const isDevelopmentServer = isLocalhost && (url.port === '5173' || url.port === '3000' || url.port === '8080' || url.port === '4173');

    let strategies: Array<{strategy: 'load' | 'domcontentloaded' | 'networkidle', timeout: number}> = [];

    if (isDevelopmentServer) {
      // Development servers: Use progressive fallback strategies with environment-aware timeouts
      const baseTimeout = Math.min(environmentTimeout, 30000); // Cap individual strategy timeouts
      strategies = [
        { strategy: 'domcontentloaded', timeout: Math.max(baseTimeout * 0.3, 8000) },   // Quick first attempt
        { strategy: 'load', timeout: Math.max(baseTimeout * 0.6, 15000) },              // Medium fallback
        { strategy: 'networkidle', timeout: environmentTimeout }                        // Full timeout as last resort
      ];
      console.log(`🚀 [Navigate] Using progressive strategy for development server: ${args.url}`);
    } else if (isLocalhost) {
      // Other localhost URLs - more conservative but still fast
      const baseTimeout = Math.min(environmentTimeout, 25000);
      strategies = [
        { strategy: 'load', timeout: Math.max(baseTimeout * 0.6, 12000) },
        { strategy: 'networkidle', timeout: environmentTimeout }
      ];
      console.log(`🏠 [Navigate] Using localhost strategy: ${args.url}`);
    } else {
      // External URLs - use standard approach with environment timeout
      strategies = [
        { strategy: 'networkidle', timeout: environmentTimeout }
      ];
      console.log(`🌍 [Navigate] Using standard strategy for external URL: ${args.url}`);
    }

    let lastError: Error | null = null;

    // Try each strategy until one succeeds
    for (let i = 0; i < strategies.length; i++) {
      const {strategy, timeout} = strategies[i];
      try {
        console.log(`⏰ [Navigate] Attempting ${strategy} strategy with ${timeout}ms timeout (${i + 1}/${strategies.length})`);
        await session.page.goto(args.url, {
          waitUntil: strategy,
          timeout: timeout
        });
        console.log(`✅ [Navigate] Successfully navigated using ${strategy} strategy`);
        break; // Success, exit the loop
      } catch (error) {
        lastError = error as Error;
        console.warn(`⚠️ [Navigate] ${strategy} strategy failed: ${lastError.message}`);

        // If this isn't the last strategy, continue to next one
        if (i < strategies.length - 1) {
          console.log(`🔄 [Navigate] Trying next strategy...`);
          continue;
        }

        // If all strategies failed, use enhanced error handling
        console.error(`❌ [Navigate] All navigation strategies failed for: ${args.url}`);
        return this.handleExecutionError(lastError || new Error('All navigation strategies failed'), {
          url: args.url,
          operation: 'navigate',
          sessionId: session.sessionId
        });
      }
    }

    // Adaptive wait for JavaScript execution and dynamic content
    console.log(`🔄 [Navigate] Waiting for page to stabilize...`);
    try {
      if (isDevelopmentServer) {
        // For dev servers, use a shorter networkidle timeout since they're fast
        await withTimeout(
          session.page.waitForLoadState('networkidle', { timeout: 3000 }),
          3000,
          'Network idle wait (dev server)'
        );
      } else {
        // For external sites, try networkidle first, fallback to fixed timeout
        try {
          await withTimeout(
            session.page.waitForLoadState('networkidle', { timeout: 2000 }),
            2000,
            'Network idle wait'
          );
        } catch {
          // Fallback to domcontentloaded if networkidle times out
          await withTimeout(
            session.page.waitForLoadState('domcontentloaded', { timeout: 1000 }),
            1000,
            'DOM content loaded wait'
          );
        }
      }
      console.log(`✅ [Navigate] Page stabilized`);
    } catch (error) {
      console.warn(`⚠️ [Navigate] Page stabilization timeout, continuing: ${error}`);
      // Continue anyway - page might still be functional
    }

    // Get page information with timeout protection
    let title = 'Unknown Title';
    let currentUrl = args.url;
    let screenshotBase64 = '';

    try {
      title = await withTimeout(session.page.title(), 5000, 'Page title retrieval');
    } catch (error) {
      console.warn(`⚠️ [Navigate] Failed to get page title: ${error}`);
      title = 'Title unavailable';
    }

    try {
      currentUrl = session.page.url();
    } catch (error) {
      console.warn(`⚠️ [Navigate] Failed to get current URL: ${error}`);
      // currentUrl already set to args.url as fallback
    }

    // Log how many console logs have been captured so far
    console.log(`📊 [Navigate] Captured ${session.consoleLogs.length} console logs so far`);

    // Take a screenshot for context with timeout protection
    try {
      console.log(`📸 [Navigate] Taking screenshot...`);
      const screenshot = await withTimeout(
        session.page.screenshot({ type: 'png', fullPage: false }),
        15000,
        'Screenshot capture'
      );
      const compressedBuffer = await withTimeout(
        sharp(screenshot).jpeg({ quality: 70 }).toBuffer(),
        10000,
        'Screenshot compression'
      );
      screenshotBase64 = compressedBuffer.toString('base64');
      console.log(`✅ [Navigate] Screenshot captured successfully`);
    } catch (error) {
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
    } catch (error) {
      // Use enhanced error handling for any unexpected errors
      return this.handleExecutionError(error, {
        url: args.url,
        operation: 'navigate',
        sessionId: session.sessionId
      });
    }
  }
}