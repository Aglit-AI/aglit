import { chromium, Browser, BrowserContext, Page, ElementHandle } from 'playwright';
import { Tool, ToolProvider, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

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
        id: 'browser_action',
        name: 'browser_action',
        description: 'Perform browser actions like click, type, screenshot, etc.',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['click', 'type', 'scroll', 'extract_text', 'screenshot', 'navigate'],
              description: 'The browser action to perform'
            },
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            },
            url: {
              type: 'string',
              description: 'URL to navigate to (for navigate action)'
            },
            target: {
              type: 'string',
              description: 'CSS selector or XPath for the target element (for click, type actions)'
            },
            text: {
              type: 'string',
              description: 'Text to type or search for'
            },
            element: {
              type: 'string',
              description: 'Human-readable element description'
            }
          },
          required: ['action']
        }
      },
      {
        id: 'get_interactable_elements',
        name: 'get_interactable_elements',
        description: 'Discover all interactable elements on the page (buttons, links, inputs, etc.) with their selectors and context information',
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
              description: 'Include hidden elements in the results (default: false)',
              default: false
            }
          }
        }
      },
      {
        id: 'get_page_structure',
        name: 'get_page_structure',
        description: 'Get semantic structure of the page including main sections, forms, navigation, and content hierarchy',
        category: 'browser',
        providerId: 'playwright-browser',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: 'Browser session ID (optional, uses default if not provided)'
            }
          }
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
        description: 'Capture a screenshot of the current page',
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
        id: 'get_network_logs',
        name: 'get_network_logs',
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
        
        case 'browser_action':
          return await this.performBrowserAction(args);
        
        case 'close_browser_mcp':
          return await this.closeBrowserSession(sessionId);

        case 'get_interactable_elements':
          return await this.getInteractableElements(sessionId, args.includeHidden || false);
        
        case 'get_page_structure':
          return await this.getPageStructure(sessionId);
        
        case 'click_element':
          return await this.clickElement(sessionId, args.selector, args.elementText);
        
        case 'type_text':
          return await this.typeText(sessionId, args.selector, args.text, args.clearFirst !== false);
        
        case 'wait_for_element':
          return await this.waitForElement(sessionId, args.selector, args.state || 'visible', args.timeout || 30000);
        
        case 'screenshot':
          return await this.takeScreenshot(sessionId, args.fullPage !== false);
        
        case 'get_network_logs':
          return await this.getNetworkLogs(sessionId, args.filter, args.limit || 50, args.since);
        
        case 'get_console_logs':
          return await this.getConsoleLogs(sessionId, args.level, args.limit || 50, args.since);
        
        case 'get_network_log_details':
          return await this.getNetworkLogDetails(sessionId, args.logId);
        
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
      
      // Set up network logging
      page.on('request', (request) => {
        const currentSession = this.sessions.get(sessionId);
        if (!currentSession) return;
        
        const logEntry: NetworkLogEntry = {
          id: `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          timestamp: Date.now(),
          url: request.url(),
          method: request.method(),
          requestHeaders: request.headers(),
          resourceType: request.resourceType(),
        };
        currentSession.networkLogs.push(logEntry);
      });

      page.on('response', (response) => {
        const currentSession = this.sessions.get(sessionId);
        if (!currentSession) return;
        
        // Find the corresponding request log entry
        const requestIndex = currentSession.networkLogs.findIndex(
          log => log.url === response.url() && !log.status
        );
        if (requestIndex !== -1) {
          currentSession.networkLogs[requestIndex].status = response.status();
          currentSession.networkLogs[requestIndex].responseHeaders = response.headers();
          currentSession.networkLogs[requestIndex].size = response.headers()['content-length'] 
            ? parseInt(response.headers()['content-length']) : undefined;
        } else {
          // Create a new entry for responses without matching requests
          const logEntry: NetworkLogEntry = {
            id: `resp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            timestamp: Date.now(),
            url: response.url(),
            method: 'RESPONSE',
            status: response.status(),
            responseHeaders: response.headers(),
            resourceType: 'other',
            size: response.headers()['content-length'] 
              ? parseInt(response.headers()['content-length']) : undefined,
          };
          currentSession.networkLogs.push(logEntry);
        }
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
        currentSession.consoleLogs.push(logEntry);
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
        currentSession.consoleLogs.push(logEntry);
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
    const screenshotBase64 = screenshot.toString('base64');
    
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
              text: `📸 Screenshot captured from ${page.url()}\nPage title: ${screenshotTitle}\nScreenshot URL: ${screenshotUrl}`
            },
            {
              type: 'image',
              data: screenshotData,
              mimeType: 'image/png'  // Keep as PNG for MCP compatibility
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
          text: `📸 Screenshot captured from ${page.url()}\nPage title: ${screenshotTitle}\nScreenshot URL: ${screenshotUrl}`
        },
        {
          type: 'image',
          data: screenshotData,
          mimeType: 'image/png'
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
    
    // Save to filesystem for direct URL access
    fs.writeFileSync(filePath, screenshot);
    
    console.log(`📸 [Playwright] Screenshot saved: ${filename}`);
    
    // Return both URL and base64 data
    return {
      screenshotUrl: `http://localhost:8081/screenshots/${filename}`,
      screenshotData: screenshot.toString('base64')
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

  private async getNetworkLogs(sessionId: string, filter?: string, limit: number = 50, since?: number): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);

    console.log(`📊 [Playwright] Getting network logs for session: ${sessionId}`);

    let logs = session.networkLogs;

    // Apply filters
    if (since) {
      logs = logs.filter(log => log.timestamp >= since);
    }

    if (filter) {
      const filterRegex = new RegExp(filter, 'i');
      logs = logs.filter(log => filterRegex.test(log.url));
    }

    // Sort by timestamp (newest first) and limit
    logs = logs.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);

    const formatLogSummary = (log: NetworkLogEntry, index: number) => {
      const status = log.status ? ` [${log.status}]` : ' [pending]';
      const domain = new URL(log.url).hostname;
      const path = new URL(log.url).pathname;
      const displayPath = path.length > 40 ? path.substring(0, 37) + '...' : path;
      return `${index + 1}. ${log.id}${status} ${log.method} ${domain}${displayPath}`;
    };

    const logSummary = logs.length > 0 
      ? logs.map(formatLogSummary).join('\n')
      : 'No network logs found matching criteria';

    return {
      content: [{
        type: 'text',
        text: `📊 Network Logs (${logs.length}/${session.networkLogs.length} total)\n` +
              `Session: ${sessionId}\n` +
              `Filter: ${filter || 'none'}\n` +
              `Since: ${since ? new Date(since).toISOString() : 'beginning'}\n\n` +
              logSummary
      }],
      isError: false,
      _meta: { 
        sessionId,
        totalLogs: session.networkLogs.length,
        filteredLogs: logs.length,
        filter,
        since
      }
    };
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

    const details = `🔍 Network Request Details

ID: ${logEntry.id}
Timestamp: ${timestamp}
Method: ${logEntry.method}
Status: ${statusText}${sizeText}
Resource Type: ${logEntry.resourceType}

URL: ${logEntry.url}
Domain: ${url.hostname}
Path: ${url.pathname}
Query: ${url.search || 'None'}

Request Headers:
${formatHeaders(logEntry.requestHeaders)}

Response Headers:
${formatHeaders(logEntry.responseHeaders)}`;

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
        url: logEntry.url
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
        
        selectors.forEach((selector: string) => {
          const elements = document.querySelectorAll(selector);
          elements.forEach((element) => {
            const rect = element.getBoundingClientRect();
            const styles = window.getComputedStyle(element);
            
            // Check if element is visible
            const isVisible = styles.display !== 'none' && 
                            styles.visibility !== 'hidden' && 
                            styles.opacity !== '0' &&
                            rect.width > 0 && 
                            rect.height > 0;

            if (!isVisible && !includeHidden) return;

            // Generate a unique selector for this element
            let uniqueSelector = '';
            if (element.id) {
              uniqueSelector = `#${element.id}`;
            } else if (element.className) {
              const classes = Array.from(element.classList).join('.');
              uniqueSelector = `${element.tagName.toLowerCase()}.${classes}`;
            } else {
              // Fallback to nth-child selector
              const siblings = Array.from(element.parentNode?.children || []);
              const index = siblings.indexOf(element);
              uniqueSelector = `${element.tagName.toLowerCase()}:nth-child(${index + 1})`;
            }

            // Get text content
            let textContent = '';
            if (element.tagName === 'INPUT') {
              textContent = (element as any).placeholder || (element as any).value || (element as any).name || '';
            } else if (element.tagName === 'IMG') {
              textContent = (element as any).alt || '';
            } else {
              textContent = (element.textContent || '').trim().substring(0, 100);
            }

            allElements.push({
              tagName: element.tagName.toLowerCase(),
              type: (element as any).type || '',
              selector: uniqueSelector,
              text: textContent,
              ariaLabel: element.getAttribute('aria-label') || '',
              title: element.getAttribute('title') || '',
              href: element.getAttribute('href') || '',
              name: element.getAttribute('name') || '',
              id: element.getAttribute('id') || '',
              className: element.className || '',
              isVisible: isVisible,
              bounds: {
                x: Math.round(rect.x),
                y: Math.round(rect.y), 
                width: Math.round(rect.width),
                height: Math.round(rect.height)
              }
            });
          });
        });

        return allElements;
      }, [interactableSelectors, includeHidden]) as any[];

      const elementCount = elements.length;
      const visibleCount = elements.filter((el: any) => el.isVisible).length;

      return {
        content: [{
          type: 'text',
          text: `🔍 Found ${elementCount} interactable elements (${visibleCount} visible)\n\n` +
                `**Available Elements:**\n\n` +
                elements.slice(0, 50).map((el: any, index: number) => 
                  `${index + 1}. **${el.tagName.toUpperCase()}** ${el.type ? `(${el.type})` : ''}\n` +
                  `   • Selector: \`${el.selector}\`\n` +
                  `   • Text: "${el.text || el.ariaLabel || el.title || 'No text'}"\n` +
                  `   • ${el.isVisible ? '✅ Visible' : '❌ Hidden'}\n`
                ).join('\n') +
                (elements.length > 50 ? `\n\n... and ${elements.length - 50} more elements` : '')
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

  private async clickElement(sessionId: string, selector: string, elementText?: string): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`🖱️ [Playwright] Clicking element: ${selector}`);

    try {
      // Wait for element and verify it exists
      await page.waitForSelector(selector, { state: 'visible', timeout: 5000 });
      
      // Verify element text if provided
      if (elementText) {
        const actualText = await page.locator(selector).textContent();
        if (!actualText?.includes(elementText)) {
          console.warn(`⚠️ Element text mismatch. Expected: "${elementText}", Found: "${actualText}"`);
        }
      }

      // Click the element
      await page.click(selector);
      
      // Give the page a moment to respond
      await page.waitForTimeout(1000);

      const currentUrl = page.url();
      
      return {
        content: [{
          type: 'text',
          text: `✅ Successfully clicked element\n` +
                `• Selector: \`${selector}\`\n` +
                `• Current URL: ${currentUrl}\n` +
                (elementText ? `• Expected text: "${elementText}"` : '')
        }],
        isError: false,
        _meta: { 
          selector, 
          elementText,
          url: currentUrl
        }
      };
    } catch (error) {
      console.error('🖱️ [Playwright] Click failed:', error);
      
      // Try to provide helpful error information
      const elementExists = await page.locator(selector).count() > 0;
      const isVisible = elementExists ? await page.locator(selector).isVisible() : false;
      
      return {
        content: [{
          type: 'text',
          text: `❌ Failed to click element\n` +
                `• Selector: \`${selector}\`\n` +
                `• Element exists: ${elementExists}\n` +
                `• Element visible: ${isVisible}\n` +
                `• Error: ${error instanceof Error ? error.message : error}\n\n` +
                `💡 **Suggestions:**\n` +
                `• Try using get_interactable_elements first to find the correct selector\n` +
                `• Use wait_for_element if the element appears dynamically\n` +
                `• Check if the element is inside a frame or modal`
        }],
        isError: true,
        _meta: { 
          selector, 
          elementExists,
          isVisible,
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  private async typeText(sessionId: string, selector: string, text: string, clearFirst: boolean = true): Promise<CallToolResult> {
    const session = await this.getOrCreateSession(sessionId);
    const { page } = session;

    console.log(`⌨️ [Playwright] Typing into element: ${selector}`);

    try {
      // Wait for element and verify it exists
      await page.waitForSelector(selector, { state: 'visible', timeout: 5000 });
      
      // Clear existing content if requested
      if (clearFirst) {
        await page.fill(selector, '');
      }
      
      // Type the text
      await page.type(selector, text);
      
      // Verify the text was entered
      const currentValue = await page.inputValue(selector).catch(() => 
        page.locator(selector).textContent()
      );

      return {
        content: [{
          type: 'text',
          text: `✅ Successfully typed text\n` +
                `• Selector: \`${selector}\`\n` +
                `• Text: "${text}"\n` +
                `• Current value: "${currentValue}"\n` +
                `• Cleared first: ${clearFirst}`
        }],
        isError: false,
        _meta: { 
          selector, 
          text,
          currentValue,
          clearFirst
        }
      };
    } catch (error) {
      console.error('⌨️ [Playwright] Type failed:', error);
      
      const elementExists = await page.locator(selector).count() > 0;
      const isVisible = elementExists ? await page.locator(selector).isVisible() : false;
      const isEditable = elementExists ? await page.locator(selector).isEditable() : false;
      
      return {
        content: [{
          type: 'text',
          text: `❌ Failed to type text\n` +
                `• Selector: \`${selector}\`\n` +
                `• Text: "${text}"\n` +
                `• Element exists: ${elementExists}\n` +
                `• Element visible: ${isVisible}\n` +
                `• Element editable: ${isEditable}\n` +
                `• Error: ${error instanceof Error ? error.message : error}\n\n` +
                `💡 **Suggestions:**\n` +
                `• Ensure the element is an input, textarea, or contenteditable\n` +
                `• Try clicking the element first to focus it\n` +
                `• Use get_interactable_elements to find input fields`
        }],
        isError: true,
        _meta: { 
          selector, 
          text,
          elementExists,
          isVisible,
          isEditable,
          error: error instanceof Error ? error.message : String(error)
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
                `• Use get_interactable_elements to verify the selector\n` +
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