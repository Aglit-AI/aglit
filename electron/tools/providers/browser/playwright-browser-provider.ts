import { chromium, Browser, BrowserContext, Page, ElementHandle } from 'playwright';
import { Tool, ToolProvider, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import sharp from 'sharp';

interface NetworkLogEntry {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  status?: number;
  requestHeaders?: any;
  responseHeaders?: any;
  resourceType: string;
  size?: number;
  timing?: any;
  requestBody?: string;
  responseBody?: string;
  error?: string;
}

interface ConsoleLogEntry {
  timestamp: number;
  type: string;
  text: string;
  location?: string;
  args?: any[];
}

interface BrowserSession {
  browser?: Browser;  // Optional for persistent context mode
  context: BrowserContext;
  page: Page;
  sessionId: string;
  profileMode: 'existing' | 'dedicated' | 'isolated';
  networkLogs: NetworkLogEntry[];
  consoleLogs: ConsoleLogEntry[];
}

export class PlaywrightBrowserProvider implements ToolProvider {
  name = 'PlaywrightBrowser';
  requiresAuth = false;
  private sessions: Map<string, BrowserSession> = new Map();
  private defaultSessionId = 'default';
  private screenshotDir: string;
  
  // Network logging constants - preserve logs like Chrome DevTools "Preserve log" option
  private static readonly MAX_NETWORK_LOGS = 2000; // Chrome DevTools typically shows ~1000-2000
  private static readonly MAX_CONSOLE_LOGS = 1000;

  constructor() {
    // Create screenshots directory
    this.screenshotDir = path.join(os.tmpdir(), 'enterprise-desktop-screenshots');
    if (!fs.existsSync(this.screenshotDir)) {
      fs.mkdirSync(this.screenshotDir, { recursive: true });
    }

    // Clean up old screenshots on startup
    this.cleanupOldScreenshots();
  }

  private getChromeProfilePath(): string {
    // Default Chrome profile path on macOS
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  }

  private getAutomationProfilePath(): string {
    // Dedicated automation profile path
    return path.join(os.homedir(), 'Library', 'Application Support', 'PlaywrightAutomation');
  }

  private async createAutomationProfile(): Promise<string> {
    const automationPath = this.getAutomationProfilePath();
    if (!fs.existsSync(automationPath)) {
      fs.mkdirSync(automationPath, { recursive: true });
      console.log(`🔧 [Playwright] Created automation profile: ${automationPath}`);
    }
    return automationPath;
  }

  /**
   * Add network log entry with circular buffer management (like Chrome DevTools "Preserve log")
   * Keeps the most recent requests while discarding oldest ones when limit is reached
   */
  private addNetworkLog(session: BrowserSession, logEntry: NetworkLogEntry): void {
    session.networkLogs.push(logEntry);
    
    // Implement circular buffer - remove oldest entries if we exceed the limit
    if (session.networkLogs.length > PlaywrightBrowserProvider.MAX_NETWORK_LOGS) {
      const overflow = session.networkLogs.length - PlaywrightBrowserProvider.MAX_NETWORK_LOGS;
      session.networkLogs.splice(0, overflow);
      
      // Log when we start discarding old logs (for debugging)
      if (overflow === 1) {
        console.log(`📝 [Playwright] Network log buffer reached limit (${PlaywrightBrowserProvider.MAX_NETWORK_LOGS}), starting to discard oldest entries`);
      }
    }
  }

  /**
   * Add console log entry with circular buffer management
   */
  private addConsoleLog(session: BrowserSession, logEntry: ConsoleLogEntry): void {
    session.consoleLogs.push(logEntry);
    
    // Implement circular buffer for console logs too
    if (session.consoleLogs.length > PlaywrightBrowserProvider.MAX_CONSOLE_LOGS) {
      const overflow = session.consoleLogs.length - PlaywrightBrowserProvider.MAX_CONSOLE_LOGS;
      session.consoleLogs.splice(0, overflow);
    }
  }

  getTools(): Tool[] {
    return [
      {
        id: 'browse_website',
        name: 'browse_website',
        description: 'Navigate to a website using Playwright browser automation',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL to navigate to'
            },
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            profileMode: {
              type: 'string',
              enum: ['existing', 'dedicated', 'isolated'],
              description: 'Browser profile mode: existing (use Chrome profile), dedicated (automation profile), isolated (fresh context)',
              default: 'existing'
            }
          },
          required: ['url']
        }
      },
      {
        id: 'click_element',
        name: 'click_element',
        description: 'Click a specific element using CSS selector or element information',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            selector: {
              type: 'string',
              description: 'CSS selector of the element to click'
            },
            elementText: {
              type: 'string',
              description: 'Text content of the element (for verification)'
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'type_text',
        name: 'type_text',
        description: 'Type text into an input field or text area',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            selector: {
              type: 'string',
              description: 'CSS selector of the input element'
            },
            text: {
              type: 'string',
              description: 'Text to type into the element'
            },
            clearFirst: {
              type: 'boolean',
              description: 'Clear existing content before typing (default: true)',
              default: true
            }
          },
          required: ['selector', 'text']
        }
      },
      {
        id: 'wait_for_element',
        name: 'wait_for_element',
        description: 'Wait for an element to appear, disappear, or change state on the page',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            selector: {
              type: 'string',
              description: 'CSS selector of the element to wait for'
            },
            state: {
              type: 'string',
              enum: ['attached', 'detached', 'visible', 'hidden'],
              description: 'State to wait for',
              default: 'visible'
            },
            timeout: {
              type: 'number',
              description: 'Maximum time to wait in milliseconds (default: 30000)',
              default: 30000
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'screenshot',
        name: 'screenshot',
        description: 'Capture a screenshot of the current page and return a URL to the user. The LLM cannot see this so only use it if requested by the user.',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            fullPage: {
              type: 'boolean',
              description: 'Capture full page screenshot (default: true)',
              default: true
            }
          }
        }
      },
      {
        id: 'get_console_logs',
        name: 'get_console_logs',
        description: 'Get console logs including errors, warnings, and debug messages',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            level: {
              type: 'string',
              enum: ['error', 'warning', 'log', 'info', 'debug'],
              description: 'Filter by log level (optional)'
            },
            limit: {
              type: 'number',
              description: 'Maximum number of log entries to return (default: 50)',
              default: 50
            },
            since: {
              type: 'number',
              description: 'Only return logs since this timestamp (optional)'
            }
          }
        }
      },
      {
        id: 'search_network_logs',
        name: 'search_network_logs',
        description: 'Get network logs including requests, responses, and performance data',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            filter: {
              type: 'string',
              description: 'Filter logs by URL pattern (optional)'
            },
            limit: {
              type: 'number',
              description: 'Maximum number of log entries to return (default: 50)',
              default: 50
            },
            since: {
              type: 'number',
              description: 'Only return logs since this timestamp (optional)'
            }
          }
        }
      },
      {
        id: 'get_network_log_details',
        name: 'get_network_log_details',
        description: 'Get detailed information about a specific network request including headers, payload, and timing',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            logId: {
              type: 'string',
              description: 'Network log ID from get_network_logs output'
            }
          },
          required: ['logId']
        }
      },
      {
        id: 'get_accessibility_tree',
        name: 'get_accessibility_tree',
        description: 'Get the accessibility tree of the current page for semantic understanding of structure and accessible elements',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            includeHidden: {
              type: 'boolean',
              description: 'Include hidden accessibility elements (default: false)',
              default: false
            }
          }
        }
      },
      {
        id: 'execute_javascript',
        name: 'execute_javascript',
        description: 'Execute JavaScript code in the current browser context and return results',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            script: {
              type: 'string',
              description: 'JavaScript code to execute'
            },
            returnResult: {
              type: 'boolean',
              description: 'Whether to return the result of the script execution (default: true)',
              default: true
            }
          },
          required: ['script']
        }
      },
      {
        id: 'find_element_by_description',
        name: 'find_element_by_description',
        description: 'Find elements using natural language descriptions like "messaging link" or "inbox navigation" - uses smart semantic analysis',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            description: {
              type: 'string',
              description: 'Natural language description of the element to find (e.g., "messaging navigation", "send button", "file attachment")'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of matching elements to return (default: 5)',
              default: 5
            }
          },
          required: ['description']
        }
      },
      {
        id: 'close_browser_mcp',
        name: 'close_browser_mcp',
        description: 'Close browser session and cleanup resources',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID to close (optional, closes default if not provided)'
            }
          }
        }
      }
    ];
  }

  async executeTool(toolName: string, args: any, userConnection?: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || this.defaultSessionId;

      switch (toolName) {
        case 'browse_website':
          const profileMode = args.profileMode || 'existing';
          return await this.navigateToWebsite(args.url, sessionId, profileMode);

        case 'close_browser_mcp':
          return await this.closeBrowserSession(sessionId);

        case 'find_element_by_description':
          return await this.findElementByDescription(sessionId, args.description, args.maxResults || 5);

        case 'click_element':
          return await this.clickElement(sessionId, args.selector, args.elementText);

        case 'type_text':
          return await this.typeText(sessionId, args.selector, args.text, args.clearFirst !== false);

        case 'wait_for_element':
          return await this.waitForElement(sessionId, args.selector, args.state || 'visible', args.timeout || 30000);

        case 'screenshot':
          return await this.takeScreenshot(sessionId, args.fullPage !== false);

        case 'get_accessibility_tree':
          return await this.getAccessibilityTree(sessionId, args.includeHidden || false);

        case 'get_console_logs':
          return await this.getConsoleLogs(sessionId, args.level, args.limit || 50, args.since);

        case 'search_network_logs':
          return await this.searchNetworkLogs(sessionId, args.filter, args.limit || 50, args.since);

        case 'get_network_log_details':
          return await this.getNetworkLogDetails(sessionId, args.logId);

        case 'execute_javascript':
          return await this.executeJavaScript(sessionId, args.script, args.returnResult !== false);

        default:
          throw new Error(`Unknown tool: ${toolName}`);
      }
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Browser tool execution failed: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

  private async getOrCreateSession(sessionId: string, profileMode: 'existing' | 'dedicated' | 'isolated' = 'existing'): Promise<BrowserSession> {
    let session = this.sessions.get(sessionId);

    if (!session) {
      console.log(`🌐 [Playwright] Creating new browser session: ${sessionId} (mode: ${profileMode})`);

      let context: BrowserContext;
      let browser: Browser | undefined;

      try {
        if (profileMode === 'existing') {
          // Use existing Chrome profile
          const chromeProfilePath = this.getChromeProfilePath();
          console.log(`🔧 [Playwright] Using Chrome profile: ${chromeProfilePath}`);

          context = await chromium.launchPersistentContext(chromeProfilePath, {
            headless: false,
            viewport: { width: 1280, height: 720 },
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
            args: [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-web-security',
              '--disable-blink-features=AutomationControlled',
              '--disable-infobars'
            ],
            slowMo: 100
          });

          console.log(`✅ [Playwright] Connected to existing Chrome profile with history and bookmarks`);

        } else if (profileMode === 'dedicated') {
          // Use dedicated automation profile
          const automationProfilePath = await this.createAutomationProfile();
          console.log(`🔧 [Playwright] Using automation profile: ${automationProfilePath}`);

          context = await chromium.launchPersistentContext(automationProfilePath, {
            headless: false,
            viewport: { width: 1280, height: 720 },
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
            args: [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-web-security',
              '--disable-blink-features=AutomationControlled',
              '--disable-infobars'
            ],
            slowMo: 100
          });

          console.log(`✅ [Playwright] Using dedicated automation profile`);

        } else {
          // Isolated mode - fresh browser context
          browser = await chromium.launch({
            headless: false,
            args: [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-web-security',
              '--disable-blink-features=AutomationControlled',
              '--disable-infobars'
            ],
            slowMo: 100
          });

          context = await browser.newContext({
            viewport: { width: 1280, height: 720 },
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
          });

          console.log(`✅ [Playwright] Using isolated browser context`);
        }

      } catch (error) {
        console.warn(`⚠️ [Playwright] Failed to use ${profileMode} mode, falling back to isolated:`, error);

        // Fallback to isolated mode
        browser = await chromium.launch({
          headless: false,
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-web-security',
            '--disable-blink-features=AutomationControlled',
            '--disable-infobars'
          ],
          slowMo: 100
        });

        context = await browser.newContext({
          viewport: { width: 1280, height: 720 },
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
        });

        profileMode = 'isolated';
        console.log(`🔄 [Playwright] Fallback to isolated mode successful`);
      }

      const page = await context.newPage();

      session = {
        browser, // Optional for persistent context mode
        context,
        page,
        sessionId,
        profileMode,
        networkLogs: [],
        consoleLogs: []
      };

      // Store session first so it's available in event listeners
      this.sessions.set(sessionId, session);

      // Set up network logging - capture ALL requests like Chrome DevTools
      page.on('request', async (request) => {
        const currentSession = this.sessions.get(sessionId);
        if (!currentSession) return;

        // Generate unique ID for proper request/response matching
        const requestId = `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        let requestBody = undefined;
        try {
          // Capture request body for ALL methods that may have bodies
          const method = request.method() || 'GET';
          // Include more HTTP methods to capture everything like Chrome DevTools
          if (['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'CONNECT', 'TRACE'].includes(method)) {
            const postData = request.postData();
            if (postData) {
              // Truncate large request bodies but keep GraphQL queries readable
              requestBody = postData.length > 10000 ?
                `${postData.substring(0, 10000)}... [truncated, total: ${postData.length} chars]` :
                postData;
            }
          }
        } catch (error) {
          // Some requests may not have accessible post data
          requestBody = `[Error reading request body: ${error}]`;
        }

        const logEntry: NetworkLogEntry = {
          id: requestId,
          timestamp: Date.now(),
          url: request.url(),
          method: request.method() || 'GET',
          requestHeaders: request.headers(),
          resourceType: request.resourceType(),
          requestBody
        };

        // Store request ID on the request for response matching
        (request as any).__logId = requestId;
        
        // Add to network logs with circular buffer management (preserve logs like Chrome DevTools)
        this.addNetworkLog(currentSession, logEntry);
      });

      page.on('response', async (response) => {
        const currentSession = this.sessions.get(sessionId);
        if (!currentSession) return;

        // Get the request ID from the request object for proper matching
        const request = response.request();
        const requestId = (request as any).__logId;

        let responseBody = undefined;
        try {
          // More comprehensive response body capture like Chrome DevTools
          const contentType = response.headers()['content-type'] || '';
          const contentLength = parseInt(response.headers()['content-length'] || '0');
          const contentEncoding = response.headers()['content-encoding'] || '';

          // Determine if we should try to capture the response body
          const isLikelyTextBased = contentType.includes('text/') ||
            contentType.includes('application/json') ||
            contentType.includes('application/xml') ||
            contentType.includes('application/javascript') ||
            contentType.includes('application/graphql') ||
            contentType.includes('application/x-www-form-urlencoded') ||
            contentType.includes('application/ld+json') ||
            contentType.includes('application/hal+json') ||
            contentType === '' || // No content-type often means text
            contentLength < 50000; // Small responses might be searchable even if binary

          // Be more aggressive about capturing responses that might contain search terms
          // Especially for GraphQL and API endpoints
          const shouldCapture = isLikelyTextBased ||
            response.status() >= 400 ||
            contentLength < 50000 ||
            response.url().includes('graphql') ||
            response.url().includes('api') ||
            (request.postData() && request.postData()!.includes('query'));

          if (shouldCapture) {
            try {
              // Use buffer() for better handling of compressed/encoded responses
              const buffer = await response.body();
              let body = buffer.toString('utf8');

              // Keep more content for GraphQL responses since they often contain search terms
              const maxLength = (response.url().includes('graphql') ||
                (request.postData() && request.postData()!.includes('query'))) ? 50000 : 15000;

              if (body && body.length > 0) {
                responseBody = body.length > maxLength ?
                  `${body.substring(0, maxLength)}... [truncated, total: ${body.length} chars]` : body;
              }
            } catch (bodyError) {
              // Fallback to text() method
              try {
                const body = await response.text();
                if (body && body.length > 0) {
                  responseBody = body.length > 15000 ?
                    `${body.substring(0, 15000)}... [truncated, total: ${body.length} chars]` : body;
                }
              } catch (textError) {
                responseBody = `[Unable to read response - ${contentType}, encoding: ${contentEncoding}, ${contentLength} bytes]`;
              }
            }
          } else {
            // For binary content, still provide searchable metadata
            responseBody = `[Binary content - ${contentType}, encoding: ${contentEncoding}, ${response.headers()['content-length'] || 'unknown size'}]`;
          }
        } catch (error) {
          responseBody = `[Error reading response body: ${error}]`;
        }

        // Find the corresponding request log entry using the unique request ID
        if (requestId) {
          const requestIndex = currentSession.networkLogs.findIndex(log => log.id === requestId);
          if (requestIndex !== -1) {
            currentSession.networkLogs[requestIndex].status = response.status();
            currentSession.networkLogs[requestIndex].responseHeaders = response.headers();
            currentSession.networkLogs[requestIndex].responseBody = responseBody;
            currentSession.networkLogs[requestIndex].size = response.headers()['content-length']
              ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined);
            return; // Successfully matched request and response
          }
        }

        // Fallback: create a new entry for responses without matching requests  
        // This preserves the response data even if request matching fails
        const logEntry: NetworkLogEntry = {
          id: `resp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          timestamp: Date.now(),
          url: response.url(),
          method: `RESPONSE_${response.request().method()}`,
          status: response.status(),
          responseHeaders: response.headers(),
          responseBody,
          resourceType: response.request().resourceType(),
          requestBody: response.request().postData() || undefined, // Include request data for fallback entries
          size: response.headers()['content-length']
            ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined),
        };
        this.addNetworkLog(currentSession, logEntry);
      });

      // Set up console logging
      page.on('console', (msg) => {
        const currentSession = this.sessions.get(sessionId);
        if (!currentSession) return;

        const logEntry: ConsoleLogEntry = {
          timestamp: Date.now(),
          type: msg.type(),
          text: msg.text(),
          location: msg.location()?.url || undefined,
          args: msg.args().map(arg => arg.toString())
        };
        this.addConsoleLog(currentSession, logEntry);
      });

      page.on('pageerror', (error) => {
        const currentSession = this.sessions.get(sessionId);
        if (!currentSession) return;

        const logEntry: ConsoleLogEntry = {
          timestamp: Date.now(),
          type: 'error',
          text: error.message,
          location: error.stack?.split('\n')[1] || undefined,
        };
        this.addConsoleLog(currentSession, logEntry);
      });
    }

    return session;
  }

  private async navigateToWebsite(url: string, sessionId: string, profileMode: 'existing' | 'dedicated' | 'isolated' = 'existing'): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId, profileMode);

    console.log(`🌐 [Playwright] Navigating to: ${url}`);
    await session.page.goto(url, { waitUntil: 'domcontentloaded' });

    const title = await session.page.title();
    const currentUrl = session.page.url();

    // Take a screenshot for context
    const screenshot = await session.page.screenshot({ type: 'png' });
    const { compressedBuffer } = await this.compressScreenshot(screenshot);
    const screenshotBase64 = compressedBuffer.toString('base64');

    return {
      content: [{
        type: 'text',
        text: `🌐 Successfully navigated to ${url}\n\nPage Title: ${title}\nCurrent URL: ${currentUrl}\n\nSession ID: ${sessionId}\nPlaywright browser is now controlling the page and ready for automation.`
      }]
    };
  }

  private async performBrowserAction(parameters: any): Promise<CallToolResult> {
    const { action, sessionId = this.defaultSessionId } = parameters;
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`🔧 [Playwright] Performing action: ${action}`);

    switch (action) {
      case 'navigate':
        await page.goto(parameters.url, { waitUntil: 'domcontentloaded' });
        const navTitle = await page.title();
        return {
          content: [{
            type: 'text',
            text: `✅ Navigated to ${parameters.url}\nPage title: ${navTitle}\nCurrent URL: ${page.url()}`
          }],
          isError: false
        };

      case 'screenshot':
        const screenshotTitle = await page.title();
        const { screenshotUrl, screenshotData } = await this.captureScreenshot(page, sessionId);

        return {
          content: [
            {
              type: 'text',
              text: `📸 Screenshot captured from ${page.url()}\nPage title: ${screenshotTitle}\nScreenshot URL: ${screenshotUrl}\n\nThe screenshot has been saved and is accessible via the URL above.`
            }
          ],
          isError: false,
          _meta: {
            url: page.url(),
            title: screenshotTitle,
            screenshotUrl: screenshotUrl
          }
        };


      case 'click':
        const clickTarget = parameters.target;
        if (!clickTarget) throw new Error('No target provided for click action');

        await page.click(clickTarget);
        // Let Playwright naturally handle any page changes after the click

        return {
          content: [{
            type: 'text',
            text: `🖱️ Clicked element: ${parameters.element || clickTarget}\nCurrent URL: ${page.url()}`
          }],
          isError: false,
          _meta: { target: clickTarget, url: page.url() }
        };

      case 'type':
        const typeTarget = parameters.target;
        if (!typeTarget || !parameters.text) {
          throw new Error('Target and text are required for type action');
        }

        await page.fill(typeTarget, parameters.text);

        return {
          content: [{
            type: 'text',
            text: `⌨️ Typed "${parameters.text}" into ${parameters.element || typeTarget}`
          }],
          isError: false,
          _meta: { target: typeTarget, text: parameters.text }
        };

      case 'scroll':
        const scrollDistance = parameters.text ? parseInt(parameters.text) : 500;
        await page.evaluate((distance) => {
          window.scrollBy(0, distance);
        }, scrollDistance);

        return {
          content: [{
            type: 'text',
            text: `📜 Scrolled page by ${scrollDistance} pixels`
          }],
          isError: false,
          _meta: { scrollDistance }
        };

      case 'extract_text':
        let extractedText = '';
        if (parameters.target) {
          // Extract text from specific element
          try {
            extractedText = await page.locator(parameters.target).textContent() || '';
          } catch (error) {
            throw new Error(`Could not find element with selector: ${parameters.target}`);
          }
        } else {
          // Extract all visible text from the page
          extractedText = await page.evaluate(() => {
            return document.body.innerText || '';
          });
        }

        return {
          content: [{
            type: 'text',
            text: `📝 Extracted text ${parameters.target ? `from ${parameters.target}` : 'from page'}:\n\n${extractedText.substring(0, 2000)}${extractedText.length > 2000 ? '...' : ''}`
          }],
          isError: false,
          _meta: {
            target: parameters.target || 'page',
            textLength: extractedText.length,
            fullText: extractedText
          }
        };

      default:
        throw new Error(`Unknown browser action: ${action}`);
    }
  }

  private async closeBrowserSession(sessionId: string): Promise<CallToolResult> {
    const session = this.sessions.get(sessionId);

    if (session) {
      console.log(`🛑 [Playwright] Closing browser session: ${sessionId} (mode: ${session.profileMode})`);

      try {
        await session.context.close();
        // Only close browser if it exists (not in persistent context mode)
        if (session.browser) {
          await session.browser.close();
        }
      } catch (error) {
        console.warn(`⚠️ [Playwright] Error closing session ${sessionId}:`, error);
      }

      this.sessions.delete(sessionId);

      return {
        content: [{
          type: 'text',
          text: `🛑 Browser session ${sessionId} closed successfully`
        }],
        isError: false,
        _meta: { sessionId, closed: true }
      };
    } else {
      return {
        content: [{
          type: 'text',
          text: `⚠️ Browser session ${sessionId} not found`
        }],
        isError: true,
        _meta: { sessionId, found: false }
      };
    }
  }

  private async takeScreenshot(sessionId: string, fullPage: boolean = true): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`📸 [Playwright] Taking screenshot (fullPage: ${fullPage}) for session: ${sessionId}`);

    const screenshotTitle = await page.title();
    const { screenshotUrl, screenshotData } = await this.captureScreenshot(page, sessionId, fullPage);

    return {
      content: [
        {
          type: 'text',
          text: `📸 Screenshot captured from ${page.url()}\nPage title: ${screenshotTitle}\nScreenshot URL: ${screenshotUrl}\n\nThe screenshot has been saved and is accessible via the URL above.`
        }
      ],
      isError: false,
      _meta: {
        url: page.url(),
        title: screenshotTitle,
        screenshotUrl: screenshotUrl,
        sessionId: sessionId
      }
    };
  }

  private async captureScreenshot(page: Page, sessionId: string, fullPage: boolean = true): Promise<{ screenshotUrl: string; screenshotData: string }> {
    // Generate unique filename with timestamp and session ID
    const timestamp = Date.now();
    const filename = `screenshot_${timestamp}_${sessionId}.png`;  // Use .png for compatibility
    const filePath = path.join(this.screenshotDir, filename);

    // Capture screenshot as PNG (quality option not supported for PNG)
    const screenshot = await page.screenshot({
      type: 'png',
      fullPage: fullPage
    });

    // Save screenshot to filesystem for URL access
    fs.writeFileSync(filePath, screenshot);

    console.log(`📸 [Playwright] Screenshot saved: ${filename} (${Math.round(screenshot.length / 1024)}KB)`);

    // Return only URL - no base64 data needed to save context tokens
    return {
      screenshotUrl: `http://localhost:8081/screenshots/${filename}`,
      screenshotData: '' // Keeping for compatibility but not used
    };
  }

  private cleanupOldScreenshots(): void {
    try {
      if (!fs.existsSync(this.screenshotDir)) {
        return;
      }

      const files = fs.readdirSync(this.screenshotDir);
      const twentyFourHoursAgo = Date.now() - (24 * 60 * 60 * 1000);

      files.forEach(file => {
        const filePath = path.join(this.screenshotDir, file);
        const stats = fs.statSync(filePath);

        if (stats.mtime.getTime() < twentyFourHoursAgo) {
          fs.unlinkSync(filePath);
          console.log(`🗑️ [Playwright] Cleaned up old screenshot: ${file}`);
        }
      });
    } catch (error) {
      console.warn('⚠️ [Playwright] Error cleaning up old screenshots:', error);
    }
  }

  private async compressScreenshot(imageBuffer: Buffer): Promise<{ compressedBuffer: Buffer; originalSize: number; compressedSize: number; compressionRatio: number }> {
    try {
      const originalSize = imageBuffer.length;

      // Use Sharp to compress the PNG
      let compressedBuffer = await sharp(imageBuffer)
        .png({
          quality: 75,           // 75% quality for good balance
          compressionLevel: 9,   // Maximum compression
          progressive: true,     // Progressive encoding for better compression
          palette: true,         // Use palette when possible
          colors: 256           // Limit colors to reduce size
        })
        .toBuffer();

      let compressedSize = compressedBuffer.length;
      const targetSize = 500 * 1024; // Target 500KB max

      // If still too large, downscale the image
      if (compressedSize > targetSize) {
        console.log(`🖼️ [Playwright] Screenshot still large (${Math.round(compressedSize / 1024)}KB), downscaling...`);

        // Get image metadata to calculate downscale ratio
        const metadata = await sharp(imageBuffer).metadata();
        const currentWidth = metadata.width || 1920;
        const currentHeight = metadata.height || 1080;

        // Calculate scale factor to get under target size
        const scaleFactor = Math.min(0.8, Math.sqrt(targetSize / compressedSize));
        const newWidth = Math.round(currentWidth * scaleFactor);
        const newHeight = Math.round(currentHeight * scaleFactor);

        compressedBuffer = await sharp(imageBuffer)
          .resize(newWidth, newHeight, {
            kernel: sharp.kernel.lanczos3,
            withoutEnlargement: true
          })
          .png({
            quality: 70,
            compressionLevel: 9,
            progressive: true,
            palette: true,
            colors: 256
          })
          .toBuffer();

        compressedSize = compressedBuffer.length;
        console.log(`🔽 [Playwright] Downscaled to ${newWidth}x${newHeight}, new size: ${Math.round(compressedSize / 1024)}KB`);
      }

      const compressionRatio = ((originalSize - compressedSize) / originalSize) * 100;

      console.log(`🗜️ [Playwright] PNG compression: ${Math.round(originalSize / 1024)}KB → ${Math.round(compressedSize / 1024)}KB (${compressionRatio.toFixed(1)}% reduction)`);

      return {
        compressedBuffer,
        originalSize,
        compressedSize,
        compressionRatio
      };
    } catch (error) {
      console.warn('⚠️ [Playwright] PNG compression failed, using original:', error);
      // Return original buffer if compression fails
      return {
        compressedBuffer: imageBuffer,
        originalSize: imageBuffer.length,
        compressedSize: imageBuffer.length,
        compressionRatio: 0
      };
    }
  }

  private async getAccessibilityTree(sessionId: string, includeHidden: boolean = false): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);

    console.log(`🌳 [Playwright] Getting accessibility tree for session: ${sessionId}`);

    try {
      // Get the accessibility tree from the current page
      const accessibilityTree = await session.page.accessibility.snapshot({
        interestingOnly: !includeHidden
      });

      if (!accessibilityTree) {
        return {
          content: [{
            type: 'text',
            text: '🌳 No accessibility tree found - page may not be fully loaded or may have accessibility issues'
          }],
          isError: false,
          _meta: {
            sessionId,
            includeHidden,
            nodeCount: 0
          }
        };
      }

      // Count total nodes
      const countNodes = (node: any): number => {
        let count = 1;
        if (node.children) {
          count += node.children.reduce((sum: number, child: any) => sum + countNodes(child), 0);
        }
        return count;
      };

      const nodeCount = countNodes(accessibilityTree);

      // Format the accessibility tree for readable output
      const formatNode = (node: any, depth: number = 0): string => {
        const indent = '  '.repeat(depth);
        let result = `${indent}${node.role || 'unknown'}`;

        if (node.name) {
          result += `: "${node.name}"`;
        }

        if (node.value) {
          result += ` (value: "${node.value}")`;
        }

        if (node.description) {
          result += ` [${node.description}]`;
        }

        if (node.children && node.children.length > 0) {
          result += `\n${node.children.map((child: any) => formatNode(child, depth + 1)).join('\n')}`;
        }

        return result;
      };

      const formattedTree = formatNode(accessibilityTree);

      return {
        content: [{
          type: 'text',
          text: `🌳 Accessibility Tree (${nodeCount} nodes)\n` +
            `Session: ${sessionId}\n` +
            `Include Hidden: ${includeHidden}\n\n` +
            formattedTree
        }],
        isError: false,
        _meta: {
          sessionId,
          includeHidden,
          nodeCount,
          rawTree: accessibilityTree
        }
      };

    } catch (error) {
      console.error(`❌ [Playwright] Failed to get accessibility tree: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `❌ Failed to get accessibility tree: ${error instanceof Error ? error.message : error}`
        }],
        isError: true,
        _meta: {
          sessionId,
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  private async executeJavaScript(sessionId: string, script: string, returnResult: boolean = true): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);

    console.log(`⚡ [Playwright] Executing JavaScript in session: ${sessionId}`);
    console.log(`📝 [Playwright] Script: ${script.substring(0, 100)}${script.length > 100 ? '...' : ''}`);

    try {
      // Capture timestamp before execution to get console logs from execution timeframe
      const executionStartTime = Date.now();

      // Execute the script in the browser context
      const result = await session.page.evaluate(script);

      // Get console logs that occurred during/after execution (last 2 seconds)
      const recentLogs = session.consoleLogs.filter(log => log.timestamp >= executionStartTime - 500);

      let formattedResult = '';
      let resultType: string = typeof result;

      if (result === undefined) {
        formattedResult = 'undefined';
        resultType = 'undefined';
      } else if (result === null) {
        formattedResult = 'null';
        resultType = 'null';
      } else if (typeof result === 'object') {
        try {
          formattedResult = JSON.stringify(result, null, 2);
          resultType = 'object';
        } catch (jsonError) {
          formattedResult = result.toString();
          resultType = 'object (non-serializable)';
        }
      } else {
        formattedResult = String(result);
      }

      const currentUrl = session.page.url();
      const pageTitle = await session.page.title();

      // Format console output if any
      let consoleOutput = '';
      if (recentLogs.length > 0) {
        const formatLog = (log: ConsoleLogEntry) => {
          const time = new Date(log.timestamp).toLocaleTimeString();
          return `[${time}] ${log.type}: ${log.text}`;
        };

        consoleOutput = `\n\n**Console Output During Execution**:\n` +
          recentLogs.map(formatLog).join('\n');
      }

      // Provide context for undefined results
      let resultContext = '';
      if (result === undefined && recentLogs.length === 0) {
        resultContext = '\n\n*Note: JavaScript executed successfully but returned undefined. This is normal for operations like DOM manipulation, event handling, or statements without return values.*';
      }

      return {
        content: [{
          type: 'text',
          text: `⚡ JavaScript Execution Result\n\n` +
            `**Page**: ${pageTitle}\n` +
            `**URL**: ${currentUrl}\n` +
            `**Return Type**: ${resultType}\n` +
            `**Execution**: ✅ Successful\n\n` +
            `**Return Value**:\n${formattedResult}${consoleOutput}${resultContext}`
        }],
        isError: false,
        _meta: {
          sessionId,
          script: script.length > 200 ? script.substring(0, 200) + '...' : script,
          resultType,
          url: currentUrl,
          title: pageTitle,
          executionTime: new Date().toISOString(),
          consoleLogsCount: recentLogs.length,
          consoleLogTypes: recentLogs.reduce((acc, log) => {
            acc[log.type] = (acc[log.type] || 0) + 1;
            return acc;
          }, {} as Record<string, number>)
        }
      };

    } catch (error) {
      console.error(`❌ [Playwright] JavaScript execution failed:`, error);

      const currentUrl = session.page.url();

      return {
        content: [{
          type: 'text',
          text: `❌ JavaScript Execution Failed\n\n` +
            `**Error**: ${error instanceof Error ? error.message : String(error)}\n` +
            `**Page URL**: ${currentUrl}\n\n` +
            `**Script**: ${script}`
        }],
        isError: true,
        _meta: {
          sessionId,
          script,
          error: error instanceof Error ? error.message : String(error),
          url: currentUrl
        }
      };
    }
  }

  private async getConsoleLogs(sessionId: string, level?: string, limit: number = 50, since?: number): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);

    console.log(`📋 [Playwright] Getting console logs for session: ${sessionId}`);

    let logs = session.consoleLogs;

    // Apply filters
    if (since) {
      logs = logs.filter(log => log.timestamp >= since);
    }

    if (level) {
      logs = logs.filter(log => log.type === level);
    }

    // Sort by timestamp (newest first) and limit
    logs = logs.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);

    const formatLog = (log: ConsoleLogEntry) => {
      const date = new Date(log.timestamp).toISOString();
      const location = log.location ? ` [${log.location}]` : '';
      return `${date} [${log.type.toUpperCase()}]${location} - ${log.text}`;
    };

    const logSummary = logs.length > 0
      ? logs.map(formatLog).join('\n')
      : 'No console logs found matching criteria';

    // Count by type for summary
    const logCounts = session.consoleLogs.reduce((counts, log) => {
      counts[log.type] = (counts[log.type] || 0) + 1;
      return counts;
    }, {} as Record<string, number>);

    const countsText = Object.entries(logCounts)
      .map(([type, count]) => `${type}: ${count}`)
      .join(', ');

    return {
      content: [{
        type: 'text',
        text: `📋 Console Logs (${logs.length}/${session.consoleLogs.length} total)\n` +
          `Session: ${sessionId}\n` +
          `Level filter: ${level || 'all'}\n` +
          `Since: ${since ? new Date(since).toISOString() : 'beginning'}\n` +
          `Breakdown: ${countsText}\n\n` +
          logSummary
      }],
      isError: false,
      _meta: {
        sessionId,
        totalLogs: session.consoleLogs.length,
        filteredLogs: logs.length,
        level,
        since,
        logCounts
      }
    };
  }

  private async searchNetworkLogs(sessionId: string, filter?: string, limit: number = 50, since?: number): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);

    console.log(`📊 [Playwright] Searching network logs: "${filter}" in session: ${sessionId}`);

    let logs = session.networkLogs;
    for (const log of logs) {
      if (log.url.includes("graphql")) {
        console.log(log)
      }
    }
    // Apply since filter
    if (since) {
      logs = logs.filter(log => log.timestamp >= since);
    }

    interface SearchMatch {
      log: typeof logs[0];
      matches: Array<{
        location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
        context: string;
        matchText: string;
      }>;
      score: number;
    }

    let searchResults: SearchMatch[] = [];

    if (filter) {
      // Create enhanced search patterns with smart matching for resume/cv etc.
      const searchPatterns = this.createSearchPatterns(filter);

      // Search through all logs with context extraction
      searchResults = logs.map(log => {
        const matches: SearchMatch['matches'] = [];
        let score = 0;

        // Search each location and extract context
        for (const pattern of searchPatterns) {
          // Search URL
          const urlMatches = this.findMatchesWithContext(log.url, pattern, 'url');
          matches.push(...urlMatches);
          score += urlMatches.length * (pattern.weight || 1);

          // Search request body
          if (log.requestBody) {
            const reqMatches = this.findMatchesWithContext(log.requestBody, pattern, 'requestBody');
            matches.push(...reqMatches);
            score += reqMatches.length * (pattern.weight || 1);
          }

          // Search response body
          if (log.responseBody) {
            const respMatches = this.findMatchesWithContext(log.responseBody, pattern, 'responseBody');
            matches.push(...respMatches);
            score += respMatches.length * (pattern.weight || 1);
          }

          // Search request headers
          if (log.requestHeaders) {
            const headersString = JSON.stringify(log.requestHeaders, null, 2);
            const headerMatches = this.findMatchesWithContext(headersString, pattern, 'requestHeaders');
            matches.push(...headerMatches);
            score += headerMatches.length * (pattern.weight || 1) * 0.5; // Headers are less important
          }

          // Search response headers
          if (log.responseHeaders) {
            const headersString = JSON.stringify(log.responseHeaders, null, 2);
            const headerMatches = this.findMatchesWithContext(headersString, pattern, 'responseHeaders');
            matches.push(...headerMatches);
            score += headerMatches.length * (pattern.weight || 1) * 0.5;
          }
        }

        return {
          log,
          matches,
          score
        };
      })
        .filter(result => result.matches.length > 0)
        .sort((a, b) => b.score - a.score); // Sort by relevance score
    } else {
      // No filter - return all logs as simple results
      searchResults = logs.map(log => ({ log, matches: [], score: 0 }));
    }

    // Apply limit
    const limitedResults = searchResults.slice(0, limit);

    // Format results with context preview
    const formattedResults = limitedResults.map((result, index) => {
      const { log, matches } = result;
      const timestamp = new Date(log.timestamp).toLocaleTimeString();
      const statusText = log.status ? `[${log.status}]` : '';
      const url = new URL(log.url);

      let logSummary = `${index + 1}. **${log.method} ${statusText}** \`${url.hostname}${url.pathname}\``;

      if (matches.length > 0) {
        logSummary += `\n   🎯 **${matches.length} match${matches.length > 1 ? 'es' : ''}:**`;

        // Show top 3 most relevant matches with context
        const topMatches = matches.slice(0, 3);
        for (const match of topMatches) {
          const locationIcon = this.getLocationIcon(match.location);
          logSummary += `\n   ${locationIcon} **${match.location}**: \`${match.context}\``;
        }

        if (matches.length > 3) {
          logSummary += `\n   📋 *(and ${matches.length - 3} more matches)*`;
        }
      }

      logSummary += `\n   🕐 ${timestamp} | 📄 ${log.id}`;

      return logSummary;
    }).join('\n\n');

    const filterText = filter ? `"${filter}"` : 'none';
    const sinceText = since ? new Date(since).toLocaleTimeString() : 'session start';
    const totalMatches = limitedResults.reduce((sum, r) => sum + r.matches.length, 0);

    return {
      content: [{
        type: 'text',
        text: `🔍 **Network Search Results**\n\n` +
          `📊 **Summary**: ${limitedResults.length} requests with ${totalMatches} matches\n` +
          `🔎 **Query**: ${filterText}\n` +
          `⏰ **Since**: ${sinceText}\n` +
          `📈 **Total logs**: ${logs.length}\n\n` +
          `---\n\n${formattedResults || '❌ No network requests found matching your search'}`
      }],
      isError: false,
      _meta: {
        sessionId,
        totalLogs: logs.length,
        matchingRequests: limitedResults.length,
        totalMatches,
        filter,
        since,
        limit,
        results: limitedResults.map(r => ({
          logId: r.log.id,
          url: r.log.url,
          method: r.log.method,
          matches: r.matches.length,
          score: r.score
        }))
      }
    };
  }

  /**
   * Create smart search patterns including regex support and synonym expansion
   */
  private createSearchPatterns(query: string): Array<{ regex: RegExp, weight: number, description: string }> {
    const patterns: Array<{ regex: RegExp, weight: number, description: string }> = [];

    // If query looks like regex (starts with / or contains regex special chars), treat as regex
    const isRegexPattern = query.startsWith('/') && query.endsWith('/') || /[.*+?^${}()|[\]\\]/.test(query);

    if (isRegexPattern) {
      try {
        const regexQuery = query.startsWith('/') && query.endsWith('/') ?
          query.slice(1, -1) : query;
        patterns.push({
          regex: new RegExp(regexQuery, 'gi'),
          weight: 2,
          description: 'Regex pattern'
        });
      } catch (error) {
        console.warn(`Invalid regex pattern: ${query}, falling back to literal search`);
        patterns.push({
          regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
          weight: 1,
          description: 'Escaped literal'
        });
      }
    } else {
      // Smart synonym expansion for common terms
      const synonymGroups = this.getSynonymGroups(query);

      for (const group of synonymGroups) {
        const synonymPattern = group.terms.join('|');
        patterns.push({
          regex: new RegExp(`\\b(${synonymPattern})\\b`, 'gi'),
          weight: group.weight,
          description: group.description
        });
      }

      // Add exact phrase search (highest priority for literal matches)
      patterns.push({
        regex: new RegExp(`\\b${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
        weight: 3, // Higher weight than synonyms
        description: 'Exact word match'
      });

      // Also add simple literal search without word boundaries (critical for underscored terms)
      patterns.push({
        regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
        weight: 4, // Higher weight - simple literal matching
        description: 'Literal match'
      });

      // Also add case-sensitive exact phrase search for even higher precision
      patterns.push({
        regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'),
        weight: 5,
        description: 'Exact case match'
      });
    }

    return patterns;
  }

  /**
   * Get synonym groups for smart matching
   */
  private getSynonymGroups(query: string): Array<{ terms: string[], weight: number, description: string }> {
    const groups: Array<{ terms: string[], weight: number, description: string }> = [];
    const lowerQuery = query.toLowerCase();

    // Resume/CV synonyms - be more selective about "profile" 
    if (/\b(resume|cv|curriculum vitae)\b/i.test(query)) {
      groups.push({
        terms: ['resume', 'cv', 'curriculum.?vitae'],
        weight: 2,
        description: 'Resume/CV synonyms'
      });
    }

    // Portfolio only if specifically mentioned
    if (/\bportfolio\b/i.test(query)) {
      groups.push({
        terms: ['portfolio'],
        weight: 1.5,
        description: 'Portfolio'
      });
    }

    // Job/Career synonyms  
    if (/\b(job|work|career|position|role|employment)\b/i.test(query)) {
      groups.push({
        terms: ['job', 'work', 'career', 'position', 'role', 'employment', 'occupation'],
        weight: 1.8,
        description: 'Job/Career synonyms'
      });
    }

    // Experience synonyms
    if (/\b(experience|background|history|track.record)\b/i.test(query)) {
      groups.push({
        terms: ['experience', 'background', 'history', 'track.record', 'expertise'],
        weight: 1.6,
        description: 'Experience synonyms'
      });
    }

    // Education synonyms
    if (/\b(education|degree|diploma|certification|qualification)\b/i.test(query)) {
      groups.push({
        terms: ['education', 'degree', 'diploma', 'certification', 'qualification', 'academic'],
        weight: 1.7,
        description: 'Education synonyms'
      });
    }

    // Skills synonyms
    if (/\b(skills|abilities|competenc|talent|expertise)\b/i.test(query)) {
      groups.push({
        terms: ['skills', 'abilities', 'competenc\\w*', 'talent', 'expertise', 'capabilities'],
        weight: 1.5,
        description: 'Skills synonyms'
      });
    }

    return groups;
  }

  /**
   * Find matches with surrounding context preview
   */
  private findMatchesWithContext(text: string, pattern: { regex: RegExp }, location: string): Array<{
    location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
    context: string;
    matchText: string;
  }> {
    const matches: Array<{
      location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
      context: string;
      matchText: string;
    }> = [];

    // Extract the search term from the regex pattern for efficient string searching
    const regexSource = pattern.regex.source;

    // For simple patterns, use fast indexOf search
    // This covers most cases and is O(n) instead of O(n²) regex
    if (!regexSource.includes('|') && !regexSource.includes('(') && !regexSource.includes('[')) {
      // Simple case - extract the literal search term
      const searchTerm = regexSource
        .replace(/\\\./g, '.') // Unescape dots
        .replace(/\\\*/g, '*') // Unescape asterisks  
        .replace(/\\\+/g, '+') // Unescape plus
        .replace(/\\\?/g, '?') // Unescape question marks
        .replace(/\\\^/g, '^') // Unescape carets
        .replace(/\\\$/g, '$') // Unescape dollars
        .replace(/\\\{/g, '{') // Unescape braces
        .replace(/\\\}/g, '}') // Unescape braces
        .replace(/\\\(/g, '(') // Unescape parens
        .replace(/\\\)/g, ')') // Unescape parens
        .replace(/\\\|/g, '|') // Unescape pipes
        .replace(/\\\[/g, '[') // Unescape brackets
        .replace(/\\\]/g, ']') // Unescape brackets
        .replace(/\\\\/g, '\\'); // Unescape backslashes

      // Use fast case-insensitive string search
      const lowerText = text.toLowerCase();
      const lowerSearchTerm = searchTerm.toLowerCase();

      let searchIndex = 0;
      let matchIndex = lowerText.indexOf(lowerSearchTerm, searchIndex);

      while (matchIndex !== -1) {
        const matchText = text.substring(matchIndex, matchIndex + searchTerm.length);

        // Extract context around the match (like Chrome DevTools does)
        const contextLength = location === 'url' ? 100 : 150; // Longer context for bodies
        const start = Math.max(0, matchIndex - contextLength / 2);
        const end = Math.min(text.length, matchIndex + searchTerm.length + contextLength / 2);

        let context = text.substring(start, end);

        // Clean up context for readability
        if (location === 'responseBody' || location === 'requestBody') {
          // For JSON/text content, try to extract meaningful snippets
          context = this.cleanContextForDisplay(context, matchText);
        } else if (location === 'url') {
          // For URLs, show the relevant part
          context = context.replace(/https?:\/\//, '');
        }

        // Highlight the match within context (case-insensitive)
        const highlightedContext = context.replace(
          new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
          '**$1**'
        );

        matches.push({
          location: location as any,
          context: highlightedContext,
          matchText
        });

        // Find next match
        searchIndex = matchIndex + 1;
        matchIndex = lowerText.indexOf(lowerSearchTerm, searchIndex);
      }
    } else {
      // Complex regex pattern - fall back to regex but with safety limits
      pattern.regex.lastIndex = 0;
      let match;
      let matchCount = 0;
      const maxMatches = 100; // Prevent runaway regex

      while ((match = pattern.regex.exec(text)) !== null && matchCount < maxMatches) {
        const matchText = match[0];
        const matchIndex = match.index;

        // Extract context around the match (like Chrome DevTools does)
        const contextLength = location === 'url' ? 100 : 150; // Longer context for bodies
        const start = Math.max(0, matchIndex - contextLength / 2);
        const end = Math.min(text.length, matchIndex + matchText.length + contextLength / 2);

        let context = text.substring(start, end);

        // Clean up context for readability
        if (location === 'responseBody' || location === 'requestBody') {
          // For JSON/text content, try to extract meaningful snippets
          context = this.cleanContextForDisplay(context, matchText);
        } else if (location === 'url') {
          // For URLs, show the relevant part
          context = context.replace(/https?:\/\//, '');
        }

        // Highlight the match within context
        const highlightedContext = context.replace(
          new RegExp(`(${matchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
          '**$1**'
        );

        matches.push({
          location: location as any,
          context: highlightedContext,
          matchText
        });

        matchCount++;

        // Prevent infinite loops
        if (!pattern.regex.global) break;
        if (pattern.regex.lastIndex <= matchIndex) break;
      }
    }

    return matches;
  }

  /**
   * Clean context text for better display
   */
  private cleanContextForDisplay(context: string, matchText: string): string {
    // Remove excessive whitespace and newlines
    context = context.replace(/\s+/g, ' ').trim();

    // Skip URNs and technical IDs - they're not useful for humans
    if (context.includes('urn:li:') || context.match(/[A-Za-z0-9]{20,}/)) {
      // Try to find more meaningful content around the match
      const sentences = context.split(/[.!?]/);
      for (const sentence of sentences) {
        if (sentence.includes(matchText) && sentence.length > 20 && !sentence.includes('urn:li:')) {
          return sentence.trim();
        }
      }
    }

    // If context is JSON-like, try to extract meaningful fields with actual text content
    if (context.includes('"') && context.includes(':')) {

      // Special handling for LinkedIn GraphQL message responses
      try {
        // Look for message text in LinkedIn's GraphQL structure
        const escapedMatch = matchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const messageTextPatterns = [
          new RegExp(`"text"\\s*:\\s*"([^"]{20,}[^"]*${escapedMatch}[^"]*[^"]*)"`, 'gi'),
          new RegExp(`"body"\\s*:\\s*{\\s*"text"\\s*:\\s*"([^"]{20,}[^"]*${escapedMatch}[^"]*[^"]*)"`, 'gi'),
          new RegExp(`"text"\\s*:\\s*"([^"]*${escapedMatch}[^"]*[^"]*)"`, 'gi')
        ];

        for (const pattern of messageTextPatterns) {
          const match = pattern.exec(context);
          if (match && match[1] && match[1].length > 10) {
            return match[1].replace(/\\n/g, ' ').trim();
          }
        }
      } catch (e) {
        // Continue with fallback logic
      }

      // Look for text-like fields with actual words (not just IDs)
      const jsonFields = context.split(/[,{}]/);
      let bestField = '';

      for (const field of jsonFields) {
        if (field.includes(matchText)) {
          const cleanField = field.trim().replace(/^["']+|["']+$/g, '');

          // Prefer fields that look like actual text (have spaces, common words)
          if (cleanField.includes(' ') || /\b(the|and|or|in|on|at|to|for|with|my|I|attached|sent|message|Hi|Hello)\b/i.test(cleanField)) {
            bestField = cleanField;
            break;
          } else if (!bestField && cleanField.length > 10 && !cleanField.includes('urn:li:')) {
            bestField = cleanField; // Fallback to any non-URN field with match
          }
        }
      }

      if (bestField) {
        return bestField.replace(/[",]/g, '').replace(/\\n/g, ' ').substring(0, 200);
      }
    }

    // For long context, intelligently extract around the match
    if (context.length > 100) {
      const matchIndex = context.toLowerCase().indexOf(matchText.toLowerCase());

      if (matchIndex > 50) {
        // Try to find sentence boundaries around the match
        const beforeMatch = context.substring(0, matchIndex);
        const afterMatch = context.substring(matchIndex);

        // Find the start of the sentence containing the match
        const sentenceStart = Math.max(
          beforeMatch.lastIndexOf('. '),
          beforeMatch.lastIndexOf('! '),
          beforeMatch.lastIndexOf('? '),
          0
        );

        // Find the end of the sentence containing the match
        const sentenceEnd = Math.min(
          afterMatch.indexOf('. ') !== -1 ? matchIndex + afterMatch.indexOf('. ') : context.length,
          afterMatch.indexOf('! ') !== -1 ? matchIndex + afterMatch.indexOf('! ') : context.length,
          afterMatch.indexOf('? ') !== -1 ? matchIndex + afterMatch.indexOf('? ') : context.length,
          matchIndex + 150
        );

        const sentence = context.substring(sentenceStart, sentenceEnd).trim();
        if (sentence.length > 20) {
          return sentence.startsWith('. ') ? sentence.substring(2) : sentence;
        }

        // Fallback to simple truncation
        const start = context.substring(matchIndex - 50, matchIndex);
        const end = context.substring(matchIndex, matchIndex + 50);
        return `...${start}${end}...`;
      }
    }

    return context;
  }

  /**
   * Get icon for different match locations
   */
  private getLocationIcon(location: string): string {
    const icons: Record<string, string> = {
      url: '🔗',
      requestBody: '📤',
      responseBody: '📥',
      requestHeaders: '📋',
      responseHeaders: '📄'
    };
    return icons[location] || '📍';
  }

  private async getNetworkLogDetails(sessionId: string, logId: string): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);

    console.log(`🔍 [Playwright] Getting network log details for ID: ${logId}`);

    const logEntry = session.networkLogs.find(log => log.id === logId);

    if (!logEntry) {
      return {
        content: [{
          type: 'text',
          text: `❌ Network log not found: ${logId}\n\nAvailable log IDs:\n${session.networkLogs.map(log => `- ${log.id}`).join('\n')}`
        }],
        isError: true,
        _meta: { sessionId, logId, found: false }
      };
    }

    const formatHeaders = (headers: any) => {
      if (!headers || Object.keys(headers).length === 0) return 'None';
      return Object.entries(headers)
        .map(([key, value]) => `  ${key}: ${value}`)
        .join('\n');
    };

    const url = new URL(logEntry.url);
    const statusText = logEntry.status ? ` (${logEntry.status})` : ' (pending)';
    const sizeText = logEntry.size ? ` - ${logEntry.size} bytes` : '';
    const timestamp = new Date(logEntry.timestamp).toISOString();

    // Format request body if present
    const formatBody = (body: string | undefined, type: 'request' | 'response') => {
      if (!body) return 'None';
      if (body.startsWith('[') && (body.includes('Error') || body.includes('Binary content'))) {
        return body; // Already formatted error or binary content message
      }
      // Try to format JSON for better readability
      try {
        const parsed = JSON.parse(body);
        return JSON.stringify(parsed, null, 2);
      } catch {
        return body; // Not JSON, return as-is
      }
    };

    const details = `🔍 **Network Request & Response Details**

**Basic Information:**
• ID: ${logEntry.id}
• Timestamp: ${timestamp}
• Method: ${logEntry.method}
• Status: ${statusText}${sizeText}
• Resource Type: ${logEntry.resourceType}

**URL Details:**
• Full URL: ${logEntry.url}
• Domain: ${url.hostname}
• Path: ${url.pathname}
• Query: ${url.search || 'None'}

**Request Headers:**
${formatHeaders(logEntry.requestHeaders)}

**Request Body:**
${formatBody(logEntry.requestBody, 'request')}

**Response Headers:**
${formatHeaders(logEntry.responseHeaders)}

**Response Body:**
${formatBody(logEntry.responseBody, 'response')}`;

    return {
      content: [{
        type: 'text',
        text: details
      }],
      isError: false,
      _meta: {
        sessionId,
        logId,
        found: true,
        timestamp: logEntry.timestamp,
        method: logEntry.method,
        status: logEntry.status,
        url: logEntry.url,
        hasRequestBody: !!logEntry.requestBody,
        hasResponseBody: !!logEntry.responseBody
      }
    };
  }

  async cleanup(): Promise<void> {
    console.log('🧹 [Playwright] Cleaning up all browser sessions');

    for (const [sessionId, session] of this.sessions) {
      try {
        await session.context.close();
        // Only close browser if it exists (not in persistent context mode)
        if (session.browser) {
          await session.browser.close();
        }
      } catch (error) {
        console.warn(`⚠️ [Playwright] Error closing session ${sessionId}:`, error);
      }
    }

    this.sessions.clear();
  }

  // Smart selector generation with uniqueness validation
  private async generateSmartSelector(page: Page, targetElement: any): Promise<string[]> {
    return await page.evaluate((element) => {
      const selectors: string[] = [];

      // Strategy 1: ID selector (most reliable if present)
      if (element.id && element.id.length > 0) {
        const idSelector = `#${element.id}`;
        if (document.querySelectorAll(idSelector).length === 1) {
          selectors.push(idSelector);
        }
      }

      // Strategy 2: Data attributes (stable for dynamic content)
      const dataAttrs = Array.from(element.attributes as any)
        .filter((attr: any) => attr.name.startsWith('data-'))
        .filter((attr: any) => attr.value && attr.value.length > 0);

      for (const attr of dataAttrs) {
        const dataSelector = `[${(attr as any).name}="${(attr as any).value}"]`;
        if (document.querySelectorAll(dataSelector).length === 1) {
          selectors.push(dataSelector);
        }
      }

      // Strategy 3: Aria labels and roles (semantic selectors)
      const ariaLabel = element.getAttribute('aria-label');
      const role = element.getAttribute('role');

      if (ariaLabel) {
        const ariaSelector = `[aria-label="${ariaLabel}"]`;
        if (document.querySelectorAll(ariaSelector).length === 1) {
          selectors.push(ariaSelector);
        }
      }

      if (role) {
        const roleSelector = `[role="${role}"]`;
        const roleElements = document.querySelectorAll(roleSelector);
        if (roleElements.length === 1) {
          selectors.push(roleSelector);
        } else if (ariaLabel) {
          const combinedSelector = `[role="${role}"][aria-label="${ariaLabel}"]`;
          if (document.querySelectorAll(combinedSelector).length === 1) {
            selectors.push(combinedSelector);
          }
        }
      }

      // Strategy 4: Text content selector (for elements with unique text)
      const textContent = element.textContent?.trim();
      if (textContent && textContent.length > 0 && textContent.length < 100) {
        // Use text content for buttons, links, etc.
        if (['BUTTON', 'A', 'SPAN'].includes(element.tagName)) {
          const textSelector = `${element.tagName.toLowerCase()}:has-text("${textContent}")`;
          // Note: :has-text is Playwright-specific, will handle this in the calling code
          selectors.push(textSelector);
        }
      }

      // Strategy 5: Stable class combinations (avoid generated classes)
      if (element.className) {
        const classes = Array.from(element.classList as any)
          .filter((cls: any) =>
            // Filter out generated/dynamic class names
            !cls.match(/^[a-z0-9_-]*[0-9]{3,}/) && // Contains 3+ consecutive digits
            !cls.match(/^[A-Z][a-z]*[A-Z][a-z]*[0-9]+/) && // CamelCase with numbers
            !cls.includes('__') && // BEM modifier pattern
            cls.length > 2 // Meaningful class names
          );

        if (classes.length > 0) {
          const classSelector = `${element.tagName.toLowerCase()}.${classes.join('.')}`;
          if (document.querySelectorAll(classSelector).length === 1) {
            selectors.push(classSelector);
          }
        }
      }

      // Strategy 6: Positional selector with context (last resort)
      const parent = element.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children as any).filter((child: any) =>
          child.tagName === element.tagName
        );
        const index = siblings.indexOf(element);

        if (index !== -1) {
          let parentSelector = '';
          if (parent.id) {
            parentSelector = `#${parent.id}`;
          } else if (parent.className) {
            const parentClasses = Array.from(parent.classList as any)
              .filter((cls: any) => !cls.match(/^[a-z0-9_-]*[0-9]{3,}/))
              .slice(0, 2); // Use first 2 stable classes
            if (parentClasses.length > 0) {
              parentSelector = `${parent.tagName.toLowerCase()}.${parentClasses.join('.')}`;
            }
          }

          if (parentSelector) {
            const positionalSelector = `${parentSelector} > ${element.tagName.toLowerCase()}:nth-child(${index + 1})`;
            selectors.push(positionalSelector);
          }
        }
      }

      return selectors;
    }, targetElement);
  }

  // Robust element interaction with automatic retry and selector validation
  private async safeElementInteraction(
    page: Page,
    selector: string,
    action: 'click' | 'type' | 'fill',
    options: { text?: string, timeout?: number } = {}
  ): Promise<{ success: boolean, selector: string, error?: string }> {
    const timeout = options.timeout || 10000;
    const maxRetries = 3;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        // Wait for element with network idle for dynamic content
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {
          // Network idle is optional, continue if it times out
        });

        // Check if selector targets exactly one element
        const elementCount = await page.locator(selector).count();

        if (elementCount === 0) {
          if (attempt < maxRetries) {
            console.log(`🔄 [Playwright] Attempt ${attempt}: Element not found, retrying...`);
            await page.waitForTimeout(1000 * attempt); // Exponential backoff
            continue;
          }
          return { success: false, selector, error: 'Element not found' };
        }

        if (elementCount > 1) {
          console.warn(`⚠️ [Playwright] Multiple elements (${elementCount}) found for selector: ${selector}`);
          // Use first() to handle strict mode violations
          const locator = page.locator(selector).first();
          await locator.waitFor({ state: 'visible', timeout });

          if (action === 'click') {
            await locator.click();
          } else if (action === 'type' && options.text) {
            await locator.fill('');
            await locator.type(options.text);
          } else if (action === 'fill' && options.text) {
            await locator.fill(options.text);
          }
        } else {
          // Single element - safe to interact
          const locator = page.locator(selector);
          await locator.waitFor({ state: 'visible', timeout });

          if (action === 'click') {
            await locator.click();
          } else if (action === 'type' && options.text) {
            await locator.fill('');
            await locator.type(options.text);
          } else if (action === 'fill' && options.text) {
            await locator.fill(options.text);
          }
        }

        // Wait for any resulting navigation or dynamic changes
        await page.waitForTimeout(500);

        return { success: true, selector };

      } catch (error) {
        console.log(`🔄 [Playwright] Attempt ${attempt} failed: ${error}`);

        if (attempt < maxRetries) {
          await page.waitForTimeout(1000 * attempt); // Exponential backoff
        } else {
          return {
            success: false,
            selector,
            error: error instanceof Error ? error.message : String(error)
          };
        }
      }
    }

    return { success: false, selector, error: 'Max retries exceeded' };
  }

  private async getInteractableElements(sessionId: string, includeHidden: boolean = false): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`🔍 [Playwright] Getting interactable elements (includeHidden: ${includeHidden})`);

    try {
      // Comprehensive selector for all interactable elements
      const interactableSelectors = [
        'a[href]',
        'button',
        'input',
        'textarea',
        'select',
        '[onclick]',
        '[role="button"]',
        '[role="link"]',
        '[role="tab"]',
        '[role="menuitem"]',
        '[tabindex]:not([tabindex="-1"])',
        '[contenteditable="true"]'
      ];

      const elements = await page.evaluate((args: any) => {
        const [selectors, includeHidden] = args;
        const allElements: any[] = [];
        const seenElements = new Set<Element>();

        // Helper function to generate smart selectors within browser context
        const generateElementSelectors = (element: Element): { primary: string, alternatives: string[] } => {
          const selectors: string[] = [];

          // Strategy 1: ID selector (most reliable if present)
          if (element.id && element.id.length > 0) {
            const idSelector = `#${element.id}`;
            if (document.querySelectorAll(idSelector).length === 1) {
              selectors.push(idSelector);
            }
          }

          // Strategy 2: Data attributes (stable for dynamic content)  
          const dataAttrs = Array.from(element.attributes as any)
            .filter((attr: any) => attr.name.startsWith('data-'))
            .filter((attr: any) => attr.value && attr.value.length > 0);

          for (const attr of dataAttrs) {
            const dataSelector = `[${(attr as any).name}="${(attr as any).value}"]`;
            if (document.querySelectorAll(dataSelector).length === 1) {
              selectors.push(dataSelector);
            }
          }

          // Strategy 3: Aria labels and roles (semantic selectors)
          const ariaLabel = element.getAttribute('aria-label');
          const role = element.getAttribute('role');

          if (ariaLabel) {
            const ariaSelector = `[aria-label="${ariaLabel}"]`;
            if (document.querySelectorAll(ariaSelector).length === 1) {
              selectors.push(ariaSelector);
            }
          }

          if (role) {
            const roleSelector = `[role="${role}"]`;
            const roleElements = document.querySelectorAll(roleSelector);
            if (roleElements.length === 1) {
              selectors.push(roleSelector);
            } else if (ariaLabel) {
              const combinedSelector = `[role="${role}"][aria-label="${ariaLabel}"]`;
              if (document.querySelectorAll(combinedSelector).length === 1) {
                selectors.push(combinedSelector);
              }
            }
          }

          // Strategy 4: Text content for buttons/links with unique text
          const textContent = element.textContent?.trim();
          if (textContent && textContent.length > 0 && textContent.length < 50) {
            if (['BUTTON', 'A', 'SPAN'].includes(element.tagName)) {
              // We'll use text() in Playwright locators
              selectors.push(`${element.tagName.toLowerCase()}:has-text("${textContent.replace(/"/g, '\\"')}")`);
            }
          }

          // Strategy 5: Stable class combinations (avoid generated classes)
          if (element.className) {
            const classes = Array.from(element.classList as any)
              .filter((cls: any) =>
                // Filter out generated/dynamic class names
                !cls.match(/^[a-z0-9_-]*[0-9]{3,}/) && // Contains 3+ consecutive digits
                !cls.match(/^[A-Z][a-z]*[A-Z][a-z]*[0-9]+/) && // CamelCase with numbers
                !cls.includes('__') && // BEM modifier pattern
                cls.length > 2 // Meaningful class names
              );

            if (classes.length > 0 && classes.length <= 3) { // Limit to avoid overly complex selectors
              const classSelector = `${element.tagName.toLowerCase()}.${classes.join('.')}`;
              if (document.querySelectorAll(classSelector).length <= 3) { // Allow some duplication
                selectors.push(classSelector);
              }
            }
          }

          // Strategy 6: Name, type, and other stable attributes
          const name = element.getAttribute('name');
          const type = element.getAttribute('type');

          if (name) {
            const nameSelector = `[name="${name}"]`;
            if (document.querySelectorAll(nameSelector).length === 1) {
              selectors.push(nameSelector);
            }
          }

          if (type && ['INPUT', 'BUTTON'].includes(element.tagName)) {
            const typeSelector = `${element.tagName.toLowerCase()}[type="${type}"]`;
            const typeElements = document.querySelectorAll(typeSelector);
            if (typeElements.length <= 5) { // Allow some duplication for form inputs
              selectors.push(typeSelector);
            }
          }

          return {
            primary: selectors[0] || `${element.tagName.toLowerCase()}`,
            alternatives: selectors.slice(1)
          };
        };

        // Semantic element analysis function
        const analyzeElementSemantically = (element: Element): {
          semanticRole: string;
          functionalPurpose: string;
          contentContext: string;
          visualHierarchy: string;
          description: string;
        } => {
          const text = (element.textContent || '').trim().toLowerCase();
          const tagName = element.tagName.toLowerCase();
          const className = element.className || '';
          const ariaLabel = element.getAttribute('aria-label') || '';
          const title = element.getAttribute('title') || '';
          const role = element.getAttribute('role') || '';

          // Combined text for analysis (includes aria-label, title, text content)
          const allText = `${text} ${ariaLabel} ${title}`.toLowerCase();

          // File/Attachment Detection
          if (isAttachmentElement(element, allText, className)) {
            return {
              semanticRole: 'attachment',
              functionalPurpose: 'view_or_download_file',
              contentContext: 'document_or_media',
              visualHierarchy: 'content_item',
              description: generateAttachmentDescription(element, allText)
            };
          }

          // Upload Interface Detection
          if (isUploadElement(element, allText, className, tagName)) {
            return {
              semanticRole: 'upload_interface',
              functionalPurpose: 'file_upload',
              contentContext: 'form_control',
              visualHierarchy: 'primary_action',
              description: 'File upload control - for adding new files'
            };
          }

          // Navigation Elements
          if (isNavigationElement(element, allText, className, tagName)) {
            return {
              semanticRole: 'navigation',
              functionalPurpose: 'page_navigation',
              contentContext: 'site_structure',
              visualHierarchy: 'navigation_item',
              description: `Navigation: ${text || ariaLabel || 'navigate'}`
            };
          }

          // Message/Communication Elements
          if (isMessageElement(element, allText, className)) {
            return {
              semanticRole: 'message',
              functionalPurpose: 'communication',
              contentContext: 'conversation',
              visualHierarchy: 'content_item',
              description: `Message: ${text.substring(0, 50)}${text.length > 50 ? '...' : ''}`
            };
          }

          // Form Controls
          if (isFormControlElement(element, tagName)) {
            const inputType = element.getAttribute('type') || '';
            return {
              semanticRole: 'form_control',
              functionalPurpose: 'data_input',
              contentContext: 'form',
              visualHierarchy: 'input_field',
              description: `${inputType || tagName} input: ${text || ariaLabel || 'input field'}`
            };
          }

          // Action Buttons
          if (isActionButton(element, allText, tagName)) {
            return {
              semanticRole: 'action_button',
              functionalPurpose: 'trigger_action',
              contentContext: 'interface_control',
              visualHierarchy: 'primary_action',
              description: `Action: ${text || ariaLabel || 'button'}`
            };
          }

          // Default classification
          return {
            semanticRole: 'interactive_element',
            functionalPurpose: 'user_interaction',
            contentContext: 'page_element',
            visualHierarchy: 'secondary_item',
            description: text || tagName || 'interactive element'
          };
        };

        // Helper functions for semantic analysis
        const isAttachmentElement = (element: Element, allText: string, className: string): boolean => {
          // File extension patterns
          const fileExtensions = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|jpg|jpeg|png|gif|mp4|mp3|zip|rar|txt)(\s|$)/i;
          if (fileExtensions.test(allText)) return true;

          // File size indicators
          const fileSizePattern = /\b\d+(\.\d+)?\s*(kb|mb|gb|bytes?)\b/i;
          if (fileSizePattern.test(allText)) return true;

          // Attachment-related keywords
          const attachmentKeywords = /\b(attachment|download|file|document|image|photo|video|audio)\b/i;
          if (attachmentKeywords.test(allText) && !isUploadKeyword(allText)) return true;

          // Common attachment class patterns
          const attachmentClasses = /attachment|file-item|document|media-item/i;
          if (attachmentClasses.test(className)) return true;

          // Icons that typically indicate files
          const hasFileIcon = element.querySelector('svg, i, img') !== null;
          const iconKeywords = /icon|fa-file|material-icons/i;
          if (hasFileIcon && (iconKeywords.test(className) || attachmentKeywords.test(allText))) return true;

          return false;
        };

        const isUploadElement = (element: Element, allText: string, className: string, tagName: string): boolean => {
          if (tagName === 'input' && element.getAttribute('type') === 'file') return true;

          const uploadKeywords = /\b(upload|choose file|select file|browse|add file|attach file|drop file)\b/i;
          if (uploadKeywords.test(allText)) return true;

          const uploadClasses = /upload|file-input|drop-zone|attach/i;
          if (uploadClasses.test(className)) return true;

          return false;
        };

        const isUploadKeyword = (text: string): boolean => {
          return /\b(upload|choose file|select file|browse|add file|attach file|drop file)\b/i.test(text);
        };

        const isNavigationElement = (element: Element, allText: string, className: string, tagName: string): boolean => {
          if (element.getAttribute('role') === 'navigation') return true;
          if (tagName === 'nav') return true;

          const navKeywords = /\b(home|menu|back|forward|next|previous|profile|settings|logout|login|dashboard|inbox)\b/i;
          if (navKeywords.test(allText)) return true;

          const navClasses = /nav|menu|breadcrumb|tab|header|sidebar/i;
          if (navClasses.test(className)) return true;

          return false;
        };

        const isMessageElement = (element: Element, allText: string, className: string): boolean => {
          const messageKeywords = /\b(message|chat|conversation|reply|comment|post)\b/i;
          if (messageKeywords.test(allText)) return true;

          const messageClasses = /message|chat|conversation|post|comment|thread/i;
          if (messageClasses.test(className)) return true;

          // Messages typically have timestamps
          const timestampPattern = /\b\d{1,2}:\d{2}|\b(am|pm|ago|yesterday|today)\b/i;
          if (timestampPattern.test(allText) && allText.length > 20) return true;

          return false;
        };

        const isFormControlElement = (element: Element, tagName: string): boolean => {
          return ['input', 'textarea', 'select', 'button'].includes(tagName) ||
            element.getAttribute('contenteditable') === 'true';
        };

        const isActionButton = (element: Element, allText: string, tagName: string): boolean => {
          if (tagName === 'button') return true;
          if (element.getAttribute('role') === 'button') return true;

          const actionKeywords = /\b(submit|send|save|delete|edit|cancel|ok|yes|no|confirm|apply|search)\b/i;
          if (actionKeywords.test(allText)) return true;

          return false;
        };

        const generateAttachmentDescription = (element: Element, allText: string): string => {
          // Extract filename if present
          const filenameMatch = allText.match(/([^\/\\]+\.(pdf|doc|docx|xls|xlsx|ppt|pptx|jpg|jpeg|png|gif|mp4|mp3|zip|rar|txt))/i);
          if (filenameMatch) {
            const filename = filenameMatch[1];

            // Extract file size if present
            const sizeMatch = allText.match(/\b(\d+(?:\.\d+)?)\s*(kb|mb|gb|bytes?)\b/i);
            const sizeInfo = sizeMatch ? ` (${sizeMatch[1]}${sizeMatch[2].toUpperCase()})` : '';

            return `Attachment: ${filename}${sizeInfo}`;
          }

          // Fallback to generic attachment description
          const textSnippet = allText.substring(0, 30).replace(/\s+/g, ' ').trim();
          return `Attachment: ${textSnippet || 'downloadable file'}`;
        };

        selectors.forEach((selector: string) => {
          const elements = document.querySelectorAll(selector);
          elements.forEach((element) => {
            if (seenElements.has(element)) return; // Avoid duplicates
            seenElements.add(element);

            const rect = element.getBoundingClientRect();
            const styles = window.getComputedStyle(element);

            // Check if element is visible
            const isVisible = styles.display !== 'none' &&
              styles.visibility !== 'hidden' &&
              styles.opacity !== '0' &&
              rect.width > 0 &&
              rect.height > 0 &&
              rect.top < window.innerHeight && // Element is in viewport
              rect.left < window.innerWidth &&
              rect.bottom > 0 &&
              rect.right > 0;

            if (!isVisible && !includeHidden) return;

            // Generate smart selectors for this element
            const selectorData = generateElementSelectors(element);

            // Get comprehensive text content
            let textContent = '';
            let displayText = '';

            if (element.tagName === 'INPUT') {
              const inputElement = element as HTMLInputElement;
              textContent = inputElement.placeholder || inputElement.value || inputElement.name || '';
              displayText = `${inputElement.type} input` + (textContent ? `: ${textContent}` : '');
            } else if (element.tagName === 'IMG') {
              textContent = (element as HTMLImageElement).alt || '';
              displayText = `Image: ${textContent}`;
            } else {
              textContent = (element.textContent || '').trim();
              displayText = textContent.length > 50 ? textContent.substring(0, 47) + '...' : textContent;
            }

            // Perform semantic analysis
            const semanticInfo = analyzeElementSemantically(element);

            // Inject unique automation ID to ensure reliable clicking
            const automationId = `element_${Date.now()}_${allElements.length}`;
            (element as any).setAttribute('data-automation-id', automationId);

            allElements.push({
              tagName: element.tagName.toLowerCase(),
              type: element.getAttribute('type') || '',
              selector: `[data-automation-id="${automationId}"]`, // Primary selector is now unique
              originalSelector: selectorData.primary, // Keep original for reference
              alternativeSelectors: selectorData.alternatives,
              automationId: automationId,
              text: displayText,
              fullText: textContent,
              ariaLabel: element.getAttribute('aria-label') || '',
              ariaRole: element.getAttribute('role') || '',
              title: element.getAttribute('title') || '',
              href: element.getAttribute('href') || '',
              name: element.getAttribute('name') || '',
              id: element.getAttribute('id') || '',
              className: element.className || '',
              dataAttributes: Array.from(element.attributes)
                .filter(attr => attr.name.startsWith('data-'))
                .reduce((acc: any, attr) => {
                  acc[attr.name] = attr.value;
                  return acc;
                }, {}),
              isVisible: isVisible,
              bounds: {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height)
              },
              // Enhanced semantic information
              semantic: {
                role: semanticInfo.semanticRole,
                purpose: semanticInfo.functionalPurpose,
                context: semanticInfo.contentContext,
                hierarchy: semanticInfo.visualHierarchy,
                description: semanticInfo.description
              }
            });
          });
        });

        // Sort elements by visibility, then by position (top to bottom, left to right)
        return allElements.sort((a, b) => {
          if (a.isVisible !== b.isVisible) return b.isVisible ? 1 : -1;
          if (a.bounds.y !== b.bounds.y) return a.bounds.y - b.bounds.y;
          return a.bounds.x - b.bounds.x;
        });
      }, [interactableSelectors, includeHidden]) as any[];

      const elementCount = elements.length;
      const visibleCount = elements.filter((el: any) => el.isVisible).length;

      return {
        content: [{
          type: 'text',
          text: `🔍 Found ${elementCount} interactable elements (${visibleCount} visible)\n\n` +
            `**Smart Elements Analysis (showing top 30, sorted by semantic relevance):**\n\n` +
            // Group elements by semantic role for better organization
            this.groupAndFormatElementsBySemantic(elements.slice(0, 30)) +
            (elements.length > 30 ? `\n\n... and ${elements.length - 30} more elements` : '')
        }],
        isError: false,
        _meta: {
          elements: elements,
          totalCount: elementCount,
          visibleCount: visibleCount,
          url: page.url()
        }
      };
    } catch (error) {
      console.error('🔍 [Playwright] Error getting interactable elements:', error);
      throw new Error(`Failed to get interactable elements: ${error instanceof Error ? error.message : error}`);
    }
  }

  private groupAndFormatElementsBySemantic(elements: any[]): string {
    // Group elements by semantic role
    const groups: { [key: string]: any[] } = {};
    elements.forEach(el => {
      const role = el.semantic?.role || 'interactive_element';
      if (!groups[role]) groups[role] = [];
      groups[role].push(el);
    });

    // Define priority order for semantic roles (most important first)
    const priorityOrder = [
      'attachment',
      'message',
      'navigation',
      'action_button',
      'form_control',
      'upload_interface',
      'interactive_element'
    ];

    let result = '';
    let elementIndex = 0;

    // Format each group with semantic context
    priorityOrder.forEach(role => {
      if (!groups[role] || groups[role].length === 0) return;

      const roleTitle = this.getRoleDisplayTitle(role);
      const roleEmoji = this.getRoleEmoji(role);

      result += `${roleEmoji} **${roleTitle}** (${groups[role].length} found):\n`;

      groups[role].forEach((el: any) => {
        elementIndex++;
        const visibilityIcon = el.isVisible ? '✅' : '❌';
        const altSelectors = el.alternativeSelectors && el.alternativeSelectors.length > 0
          ? ` | Alt: \`${el.alternativeSelectors[0]}\`` : '';

        result += `${elementIndex}. ${visibilityIcon} **${el.semantic?.description || el.text || 'Element'}**\n`;
        result += `   📍 Selector: \`${el.selector}\`${altSelectors}\n`;
        result += `   🎯 Purpose: ${el.semantic?.purpose || 'user_interaction'}\n`;
        result += `   📄 Context: ${el.semantic?.context || 'page_element'}\n`;

        if (el.text && el.text !== el.semantic?.description) {
          result += `   📝 Text: "${el.text}"\n`;
        }

        if (el.href) {
          result += `   🔗 Link: ${el.href}\n`;
        }

        result += `   📐 Position: (${el.bounds.x}, ${el.bounds.y}) ${el.bounds.width}×${el.bounds.height}\n`;
        result += '\n';
      });

      result += '\n';
    });

    // Add any remaining elements not in priority list
    Object.keys(groups).forEach(role => {
      if (!priorityOrder.includes(role)) {
        const roleTitle = this.getRoleDisplayTitle(role);
        const roleEmoji = this.getRoleEmoji(role);

        result += `${roleEmoji} **${roleTitle}** (${groups[role].length} found):\n`;

        groups[role].forEach((el: any) => {
          elementIndex++;
          result += `${elementIndex}. ${el.isVisible ? '✅' : '❌'} ${el.semantic?.description || el.text || 'Element'}\n`;
          result += `   📍 \`${el.selector}\`\n\n`;
        });
      }
    });

    return result;
  }

  private getRoleDisplayTitle(role: string): string {
    const titles: { [key: string]: string } = {
      'attachment': 'File Attachments & Downloads',
      'message': 'Messages & Communication',
      'navigation': 'Navigation & Links',
      'action_button': 'Action Buttons',
      'form_control': 'Form Controls & Inputs',
      'upload_interface': 'Upload Controls',
      'interactive_element': 'Other Interactive Elements'
    };
    return titles[role] || role.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  private getRoleEmoji(role: string): string {
    const emojis: { [key: string]: string } = {
      'attachment': '📎',
      'message': '💬',
      'navigation': '🧭',
      'action_button': '🔘',
      'form_control': '📝',
      'upload_interface': '⬆️',
      'interactive_element': '🔗'
    };
    return emojis[role] || '🔹';
  }

  private async findElementByDescription(sessionId: string, description: string, maxResults: number = 5): Promise<CallToolResult> {
    console.log(`🎯 [Playwright] Finding elements by description: "${description}"`);

    try {
      // Get all elements with semantic analysis (reuse existing logic)
      const elementsResult = await this.getInteractableElements(sessionId, true); // Include hidden elements for broader search
      const allElements = (elementsResult._meta as any)?.elements || [];

      if (allElements.length === 0) {
        return {
          content: [{
            type: 'text',
            text: `🔍 No interactable elements found on the page.`
          }],
          isError: false,
          _meta: { matches: [], query: description }
        };
      }

      // Smart matching logic
      const matches = this.findSemanticMatches(allElements, description, maxResults);

      if (matches.length === 0) {
        return {
          content: [{
            type: 'text',
            text: `🔍 No elements found matching "${description}"\n\n` +
              `💡 **Suggestions:**\n` +
              `• Try broader terms like "navigation", "button", "link"\n` +
              `• Use find_element_by_description with broader terms\n` +
              `• Consider if the element might be in a different section of the page`
          }],
          isError: false,
          _meta: { matches: [], query: description, totalElements: allElements.length }
        };
      }

      // Format results
      const resultText = `🎯 Found ${matches.length} element${matches.length > 1 ? 's' : ''} matching "${description}":\n\n` +
        matches.map((match: any, index: number) => {
          const emoji = this.getRoleEmoji(match.element.semantic?.role || 'interactive_element');
          return `${index + 1}. ${emoji} **${match.element.semantic?.description || match.element.text || 'Element'}** (${Math.round(match.confidence * 100)}% match)\n` +
            `   📍 Selector: \`${match.element.selector}\`\n` +
            `   🎯 Purpose: ${match.element.semantic?.purpose || 'user_interaction'}\n` +
            `   📄 Context: ${match.element.semantic?.context || 'page_element'}\n` +
            `   👁️ Visible: ${match.element.isVisible ? 'Yes' : 'No'}\n` +
            `   📐 Position: (${match.element.bounds.x}, ${match.element.bounds.y}) ${match.element.bounds.width}×${match.element.bounds.height}\n` +
            (match.reasons.length > 0 ? `   🔍 Match reasons: ${match.reasons.join(', ')}\n` : '');
        }).join('\n') +
        `\n💡 **Usage:** Use the selector from the best match with click_element or other browser actions.`;

      return {
        content: [{
          type: 'text',
          text: resultText
        }],
        isError: false,
        _meta: {
          matches: matches,
          query: description,
          totalElements: allElements.length,
          bestMatch: matches[0] // For programmatic access
        }
      };

    } catch (error) {
      console.error('🎯 [Playwright] Error finding elements by description:', error);
      throw new Error(`Failed to find elements by description: ${error instanceof Error ? error.message : error}`);
    }
  }

  private findSemanticMatches(elements: any[], description: string, maxResults: number): any[] {
    const query = description.toLowerCase().trim();
    const matches: any[] = [];

    // Define keyword mappings for different types of elements
    const semanticKeywords = {
      messaging: /\b(messag|inbox|mail|chat|conversation|dm|direct)\b/i,
      navigation: /\b(nav|menu|home|back|forward|go to|navigate)\b/i,
      attachment: /\b(attach|file|download|document|pdf|doc|image|photo)\b/i,
      upload: /\b(upload|choose file|browse|select file|add file)\b/i,
      button: /\b(button|btn|click|press|submit|send|save)\b/i,
      form: /\b(input|form|field|text|search|enter)\b/i,
      link: /\b(link|url|href|visit|open)\b/i
    };

    elements.forEach((element: any) => {
      const confidence = this.calculateElementMatchConfidence(element, query, semanticKeywords);

      if (confidence.score > 0) {
        matches.push({
          element: element,
          confidence: confidence.score,
          reasons: confidence.reasons
        });
      }
    });

    // Sort by confidence (highest first) and return top results
    return matches
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, maxResults);
  }

  private calculateElementMatchConfidence(element: any, query: string, semanticKeywords: any): { score: number, reasons: string[] } {
    let score = 0;
    const reasons: string[] = [];

    // Get element text content for matching
    const elementText = (element.text || '').toLowerCase();
    const elementDescription = (element.semantic?.description || '').toLowerCase();
    const ariaLabel = (element.ariaLabel || '').toLowerCase();
    const allText = `${elementText} ${elementDescription} ${ariaLabel} ${element.semantic?.role || ''}`.toLowerCase();

    // Exact text match (highest priority)
    if (allText.includes(query)) {
      score += 1.0;
      reasons.push('exact text match');
    }

    // Semantic role matching
    Object.entries(semanticKeywords).forEach(([concept, pattern]) => {
      const regex = pattern as RegExp;
      if (regex.test(query)) {
        // Query mentions this concept, check if element matches
        if (element.semantic?.role === concept || regex.test(allText)) {
          score += 0.8;
          reasons.push(`${concept} concept match`);
        }
      }
    });

    // Word overlap scoring
    const queryWords = query.split(/\s+/);
    const textWords = allText.split(/\s+/);
    const overlap = queryWords.filter(word => textWords.some(textWord => textWord.includes(word) || word.includes(textWord)));
    if (overlap.length > 0) {
      score += (overlap.length / queryWords.length) * 0.6;
      reasons.push(`word overlap (${overlap.length}/${queryWords.length})`);
    }

    // Boost visible elements
    if (element.isVisible) {
      score += 0.1;
      reasons.push('visible element');
    }

    // Purpose alignment bonus
    if (element.semantic?.purpose && query.includes(element.semantic.purpose.replace('_', ' '))) {
      score += 0.3;
      reasons.push('purpose alignment');
    }

    return { score: Math.min(score, 1.0), reasons }; // Cap at 1.0
  }

  private async getPageStructure(sessionId: string): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`🏗️ [Playwright] Getting page structure`);

    try {
      const structure = await page.evaluate(() => {
        const getElementInfo = (element: any) => {
          const rect = element.getBoundingClientRect();
          return {
            tagName: element.tagName.toLowerCase(),
            id: element.id || '',
            className: element.className || '',
            text: (element.textContent || '').trim().substring(0, 200),
            bounds: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            }
          };
        };

        const structure: any = {
          title: document.title,
          url: window.location.href,
          sections: {
            header: null,
            nav: null,
            main: null,
            footer: null,
            aside: null
          },
          forms: [],
          lists: [],
          headings: []
        };

        // Get semantic sections
        const header = document.querySelector('header');
        if (header) structure.sections.header = getElementInfo(header);

        const nav = document.querySelector('nav');
        if (nav) structure.sections.nav = getElementInfo(nav);

        const main = document.querySelector('main') || document.querySelector('[role="main"]');
        if (main) structure.sections.main = getElementInfo(main);

        const footer = document.querySelector('footer');
        if (footer) structure.sections.footer = getElementInfo(footer);

        const aside = document.querySelector('aside');
        if (aside) structure.sections.aside = getElementInfo(aside);

        // Get forms
        document.querySelectorAll('form').forEach((form: any, index: number) => {
          const formData: any = getElementInfo(form);
          formData.fields = [];

          form.querySelectorAll('input, textarea, select').forEach((field: any) => {
            formData.fields.push({
              type: field.type || field.tagName.toLowerCase(),
              name: field.name || '',
              id: field.id || '',
              placeholder: field.placeholder || '',
              label: field.labels?.[0]?.textContent?.trim() || ''
            });
          });

          structure.forms.push(formData);
        });

        // Get lists
        document.querySelectorAll('ul, ol').forEach((list: any, index: number) => {
          const listData: any = getElementInfo(list);
          listData.items = Array.from(list.querySelectorAll('li')).slice(0, 10).map((li: any) =>
            (li.textContent || '').trim().substring(0, 100)
          );
          structure.lists.push(listData);
        });

        // Get headings
        document.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading: any) => {
          structure.headings.push({
            level: parseInt(heading.tagName[1]),
            text: (heading.textContent || '').trim(),
            id: heading.id || ''
          });
        });

        return structure;
      });

      return {
        content: [{
          type: 'text',
          text: `🏗️ **Page Structure Analysis**\n\n` +
            `**Title:** ${structure.title}\n` +
            `**URL:** ${structure.url}\n\n` +
            `**Sections:**\n` +
            Object.entries(structure.sections).map(([name, section]: [string, any]) =>
              section ? `• **${name.toUpperCase()}:** ${section.text ? section.text.substring(0, 100) : 'Present'}` : `• **${name.toUpperCase()}:** Not found`
            ).join('\n') + '\n\n' +
            `**Forms (${structure.forms.length}):**\n` +
            structure.forms.slice(0, 3).map((form: any, i: number) =>
              `${i + 1}. Form with ${form.fields ? form.fields.length : 0} fields: ${form.fields ? form.fields.map((f: any) => f.type).join(', ') : ''}`
            ).join('\n') + '\n\n' +
            `**Headings (${structure.headings.length}):**\n` +
            structure.headings.slice(0, 10).map((h: any) =>
              `${'  '.repeat(Math.max(0, (h.level || 1) - 1))}H${h.level || 1}: ${h.text || ''}`
            ).join('\n') + '\n\n' +
            `**Lists (${structure.lists.length}):**\n` +
            structure.lists.slice(0, 3).map((list: any, i: number) =>
              `${i + 1}. ${list.tagName ? list.tagName.toUpperCase() : 'LIST'} with ${list.items ? list.items.length : 0} items`
            ).join('\n')
        }],
        isError: false,
        _meta: {
          structure: structure,
          url: page.url()
        }
      };
    } catch (error) {
      console.error('🏗️ [Playwright] Error getting page structure:', error);
      throw new Error(`Failed to get page structure: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Detect if a selector looks like natural language rather than a valid CSS selector
   */
  private isNaturalLanguageSelector(selector: string): boolean {
    // Check for common patterns that indicate natural language vs CSS selectors

    // Valid CSS selector patterns that should NOT be converted
    const validCssPatterns = [
      /^[a-zA-Z][\w-]*$/, // Simple tag names: button, div, span
      /^#[\w-]+$/, // ID selectors: #myId  
      /^\.[\w-]+$/, // Class selectors: .myClass
      /^\[[\w-]+/, // Attribute selectors: [data-id], [aria-label]
      /^:[\w-]+/, // Pseudo selectors: :first-child, :hover
      /^>>/, // Playwright shadow DOM selectors
      /^text=/, // Playwright text selectors
    ];

    // If it matches valid CSS patterns, don't convert
    for (const pattern of validCssPatterns) {
      if (pattern.test(selector.trim())) {
        return false;
      }
    }

    // Natural language indicators
    const naturalLanguagePatterns = [
      /aria-label.*=.*["'][^"']*\b(with|conversation|select|click|button|menu|link)\b/i, // AI-generated aria-label selectors
      /\b(with|conversation|select|click|button|menu|link|navigate|go to|find|search)\b/i, // Common natural language terms
      /\s+/, // Contains spaces (most CSS selectors don't have spaces except in attribute values)
      /["'][^"']*\b(conversation|message|chat|inbox|profile|settings|menu|notification)\b/i, // Quoted natural language terms
    ];

    // If it matches natural language patterns, convert it
    for (const pattern of naturalLanguagePatterns) {
      if (pattern.test(selector)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Extract meaningful description from a selector that looks like natural language
   */
  private extractDescriptionFromSelector(selector: string): string {
    // Remove CSS syntax artifacts and extract meaningful terms
    let description = selector;

    // Remove common CSS selector syntax
    description = description
      .replace(/^(button|div|span|a|input|select)\s*\[/i, '') // Remove tag name prefix
      .replace(/\[aria-label\s*[*^$|~]?=\s*["']([^"']+)["']\]/gi, '$1') // Extract aria-label content
      .replace(/\[.*?["']([^"']+)["'].*?\]/g, '$1') // Extract quoted content from attributes
      .replace(/[[\](){}]/g, ' ') // Remove brackets and braces
      .replace(/[*^$|~=]/g, ' ') // Remove CSS attribute operators
      .replace(/\s+/g, ' ') // Normalize whitespace
      .trim();

    // If still looks like CSS after cleanup, try to extract meaningful parts
    if (description.includes('button') || description.includes('aria-label')) {
      // Extract words that are likely meaningful for element description
      const words = description.split(/\s+/)
        .filter(word => word.length > 2) // Remove short words
        .filter(word => !['button', 'aria', 'label', 'data', 'class'].includes(word.toLowerCase())) // Remove CSS-specific terms
        .join(' ');

      if (words) {
        description = words;
      }
    }

    // Final cleanup and fallback
    if (!description || description.length < 3) {
      description = selector; // Use original if extraction failed
    }

    return description;
  }

  private async clickElement(sessionId: string, selector: string, elementText?: string): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`🖱️ [Playwright] Clicking element: ${selector}`);

    // 🧠 AUTO-DETECT: Check if selector looks like natural language description
    const isNaturalLanguage = this.isNaturalLanguageSelector(selector);

    if (isNaturalLanguage) {
      console.log(`🔄 [Playwright] Auto-converting natural language to smart finder: "${selector}"`);

      // Extract the description from the selector
      const description = this.extractDescriptionFromSelector(selector);

      // Use find_element_by_description to find the actual element
      try {
        const smartResult = await this.findElementByDescription(sessionId, description, 3);

        // Check if we found any matches
        if (smartResult._meta?.matches && Array.isArray(smartResult._meta.matches) && smartResult._meta.matches.length > 0) {
          const bestMatch = (smartResult._meta.matches as any[])[0];
          console.log(`✅ [Playwright] Smart finder found element: ${bestMatch.element.selector}`);

          // Use the smart finder's selector instead
          return await this.clickElement(sessionId, bestMatch.element.selector, elementText);
        } else {
          // No matches found with smart finder
          return {
            content: [{
              type: 'text',
              text: `❌ No elements found matching "${description}"\n\n` +
                `🤖 **Auto-converted from CSS selector to natural language search**\n` +
                `• Original input: \`${selector}\`\n` +
                `• Extracted description: "${description}"\n` +
                `• Smart finder result: No matches\n\n` +
                `💡 **Try:**\n` +
                `• More general terms like "button", "link", "menu"\n` +
                `• Check if the element is in a different section of the page\n` +
                `• Use screenshot to verify the page state`
            }],
            isError: true,
            _meta: {
              originalSelector: selector,
              convertedDescription: description,
              conversionType: 'natural_language_auto_detect'
            }
          };
        }
      } catch (error) {
        console.error(`❌ [Playwright] Smart finder failed for auto-converted description: ${error}`);
        // Fall back to original selector attempt
      }
    }

    // Priority 1: Use automation ID if provided (guaranteed unique)
    let actualSelector = selector;
    let isAutomationId = selector.includes('data-automation-id');

    // Priority 2: If not automation ID, check for ambiguity and try to resolve
    if (!isAutomationId) {
      console.log(`🔍 [Playwright] Checking selector uniqueness: ${selector}`);
      const elementCount = await page.locator(selector).count();

      if (elementCount > 1) {
        console.warn(`⚠️ [Playwright] Selector ${selector} matches ${elementCount} elements, this may cause wrong clicks!`);
        // Try to find the element with matching text and get its automation ID
        if (elementText) {
          try {
            const elements = await page.locator(selector).all();
            for (const element of elements) {
              const text = await element.textContent();
              if (text?.includes(elementText)) {
                const automationId = await element.getAttribute('data-automation-id');
                if (automationId) {
                  actualSelector = `[data-automation-id="${automationId}"]`;
                  isAutomationId = true;
                  console.log(`✅ [Playwright] Found matching element with automation ID: ${automationId}`);
                  break;
                }
              }
            }
          } catch (error) {
            console.warn(`⚠️ [Playwright] Could not find automation ID for ambiguous selector: ${error}`);
          }
        }
      } else if (elementCount === 1) {
        console.log(`✅ [Playwright] Selector ${selector} is unique (${elementCount} match)`);
      }
    }

    // Handle text-based selectors (Playwright specific)  
    if (!isAutomationId && selector.includes(':has-text(')) {
      // Convert :has-text to Playwright locator
      const match = selector.match(/^(\w+):has-text\("(.+)"\)$/);
      if (match) {
        const [, tag, text] = match;
        try {
          // Use Playwright's text locator
          const locator = page.locator(tag).filter({ hasText: text });
          const count = await locator.count();

          if (count === 0) {
            return {
              content: [{
                type: 'text',
                text: `❌ No elements found with text: "${text}"\n\n` +
                  `💡 **Try using find_element_by_description to find available options**`
              }],
              isError: true,
              _meta: { selector, elementText, error: 'Element with text not found' }
            };
          }

          if (count > 1) {
            console.warn(`⚠️ Multiple elements (${count}) found with text: "${text}"`);
          }

          // Use the first matching element
          await locator.first().click();
          const currentUrl = page.url();

          return {
            content: [{
              type: 'text',
              text: `✅ Successfully clicked element by text\n` +
                `• Text: "${text}"\n` +
                `• Elements found: ${count}\n` +
                `• Current URL: ${currentUrl}`
            }],
            isError: false,
            _meta: { selector, elementText, url: currentUrl, elementsFound: count }
          };

        } catch (error) {
          console.error('🖱️ [Playwright] Text-based click failed:', error);
        }
      }
    }

    // Use the robust interaction system
    const result = await this.safeElementInteraction(page, actualSelector, 'click', { timeout: 10000 });

    if (result.success) {
      // Verify element text if provided
      if (elementText) {
        try {
          const actualText = await page.locator(result.selector).textContent();
          if (!actualText?.includes(elementText)) {
            console.warn(`⚠️ Element text mismatch. Expected: "${elementText}", Found: "${actualText}"`);
          }
        } catch (textError) {
          console.warn('Could not verify element text:', textError);
        }
      }

      const currentUrl = page.url();
      return {
        content: [{
          type: 'text',
          text: `✅ Successfully clicked element\n` +
            `• Selector: \`${result.selector}\`\n` +
            `• Current URL: ${currentUrl}\n` +
            (elementText ? `• Expected text: "${elementText}"` : '')
        }],
        isError: false,
        _meta: {
          selector: result.selector,
          originalSelector: selector,
          elementText,
          url: currentUrl
        }
      };
    } else {
      // Enhanced error reporting with automation ID suggestions
      const elementCount = await page.locator(selector).count();
      const elementExists = elementCount > 0;
      const isVisible = elementExists ? await page.locator(selector).isVisible() : false;

      // Build detailed suggestions with focus on automation IDs
      let suggestions = '';
      const isUsingAutomationId = selector.includes('data-automation-id');

      if (!isUsingAutomationId && elementCount > 1) {
        suggestions += `\n• ⚠️  SELECTOR AMBIGUITY: This selector matches ${elementCount} elements!`;
        suggestions += `\n• 💡 Use find_element_by_description to get unique automation IDs`;
        suggestions += `\n• 🎯 Automation IDs guarantee single-element targeting`;
      }

      try {
        // Look for similar elements by tag name
        const tagName = selector.split(/[.#\[\]:]/)[0];
        if (tagName) {
          const similarElements = await page.locator(tagName).count();
          if (similarElements > 0) {
            suggestions += `\n• Found ${similarElements} similar ${tagName} elements - use find_element_by_description for unique selectors`;
          }
        }

        // Look for elements with similar text if elementText was provided
        if (elementText) {
          const textMatches = await page.locator(`text=${elementText}`).count();
          if (textMatches > 0) {
            suggestions += `\n• Found ${textMatches} elements containing "${elementText}" - consider using automation IDs`;
          }
        }
      } catch (suggestionError) {
        // Ignore suggestion errors
      }

      return {
        content: [{
          type: 'text',
          text: `❌ Failed to click element after multiple attempts\n` +
            `• Selector: \`${selector}\`\n` +
            `• Element exists: ${elementExists}\n` +
            `• Element visible: ${isVisible}\n` +
            `• Error: ${result.error}\n\n` +
            `💡 **Suggestions:**\n` +
            `• Use find_element_by_description first to find reliable selectors\n` +
            `• Try wait_for_element if content loads dynamically\n` +
            `• Check for frames, modals, or overlays blocking interaction${suggestions}`
        }],
        isError: true,
        _meta: {
          selector,
          elementExists,
          isVisible,
          error: result.error
        }
      };
    }
  }

  private async typeText(sessionId: string, selector: string, text: string, clearFirst: boolean = true): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`⌨️ [Playwright] Typing into element: ${selector}`);

    // Use the robust interaction system for typing
    const action = clearFirst ? 'fill' : 'type';
    const result = await this.safeElementInteraction(page, selector, action, { text, timeout: 10000 });

    if (result.success) {
      // Verify the text was entered
      let currentValue = '';
      try {
        currentValue = await page.inputValue(result.selector).catch(() =>
          page.locator(result.selector).textContent()
        ) || '';
      } catch (valueError) {
        console.warn('Could not verify typed text:', valueError);
      }

      return {
        content: [{
          type: 'text',
          text: `✅ Successfully typed text\n` +
            `• Selector: \`${result.selector}\`\n` +
            `• Text: "${text}"\n` +
            `• Current value: "${currentValue}"\n` +
            `• Method: ${clearFirst ? 'fill (clear first)' : 'type (append)'}`
        }],
        isError: false,
        _meta: {
          selector: result.selector,
          originalSelector: selector,
          text,
          currentValue,
          clearFirst,
          method: action
        }
      };
    } else {
      // Enhanced error reporting for typing failures
      const elementExists = await page.locator(selector).count() > 0;
      const isVisible = elementExists ? await page.locator(selector).isVisible() : false;
      const isEditable = elementExists ? await page.locator(selector).isEditable() : false;

      // Look for input fields as suggestions
      let suggestions = '';
      try {
        const inputCount = await page.locator('input, textarea, [contenteditable="true"]').count();
        if (inputCount > 0) {
          suggestions += `\n• Found ${inputCount} input fields on page - try find_element_by_description to see them`;
        }

        // Check if element is not an input but has similar elements
        const tagName = selector.split(/[.#\[\]:]/)[0];
        if (tagName && !['input', 'textarea'].includes(tagName.toLowerCase())) {
          suggestions += `\n• Element type "${tagName}" may not be editable - look for input/textarea elements`;
        }
      } catch (suggestionError) {
        // Ignore suggestion errors
      }

      return {
        content: [{
          type: 'text',
          text: `❌ Failed to type text after multiple attempts\n` +
            `• Selector: \`${selector}\`\n` +
            `• Text: "${text}"\n` +
            `• Element exists: ${elementExists}\n` +
            `• Element visible: ${isVisible}\n` +
            `• Element editable: ${isEditable}\n` +
            `• Error: ${result.error}\n\n` +
            `💡 **Suggestions:**\n` +
            `• Use find_element_by_description to find input fields\n` +
            `• Try clicking the element first to focus it\n` +
            `• Ensure target is an input, textarea, or contenteditable element${suggestions}`
        }],
        isError: true,
        _meta: {
          selector,
          text,
          elementExists,
          isVisible,
          isEditable,
          error: result.error
        }
      };
    }
  }

  private async waitForElement(sessionId: string, selector: string, state: string = 'visible', timeout: number = 30000): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`⏳ [Playwright] Waiting for element: ${selector} (state: ${state})`);

    try {
      const startTime = Date.now();

      await page.waitForSelector(selector, {
        state: state as 'attached' | 'detached' | 'visible' | 'hidden',
        timeout
      });

      const endTime = Date.now();
      const waitTime = endTime - startTime;

      return {
        content: [{
          type: 'text',
          text: `✅ Element appeared successfully\n` +
            `• Selector: \`${selector}\`\n` +
            `• State: ${state}\n` +
            `• Wait time: ${waitTime}ms\n` +
            `• Current URL: ${page.url()}`
        }],
        isError: false,
        _meta: {
          selector,
          state,
          waitTime,
          url: page.url()
        }
      };
    } catch (error) {
      console.error('⏳ [Playwright] Wait failed:', error);

      const elementExists = await page.locator(selector).count() > 0;

      return {
        content: [{
          type: 'text',
          text: `❌ Element wait timeout\n` +
            `• Selector: \`${selector}\`\n` +
            `• Expected state: ${state}\n` +
            `• Timeout: ${timeout}ms\n` +
            `• Element exists: ${elementExists}\n` +
            `• Error: ${error instanceof Error ? error.message : error}\n\n` +
            `💡 **Suggestions:**\n` +
            `• Try increasing the timeout value\n` +
            `• Use find_element_by_description to verify the selector\n` +
            `• Check if the element appears after an action (click, scroll, etc.)`
        }],
        isError: true,
        _meta: {
          selector,
          state,
          timeout,
          elementExists,
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }
}