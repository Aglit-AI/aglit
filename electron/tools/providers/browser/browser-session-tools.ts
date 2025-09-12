import { Tool, ToolProvider, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult, TextContent } from '../../../../shared/types/api.js';
import * as path from 'path';
import * as os from 'os';
import { spawn, ChildProcess } from 'child_process';
import * as puppeteer from 'puppeteer';

// Access Electron shell for opening external browsers
let shell: any;
try {
  const electron = require('electron');
  shell = electron.shell;
} catch (error) {
  console.log('BrowserSessionTools: Running without Electron APIs');
}

export interface BrowserSession {
  id: string;
  chatId: string;
  browserProcess: ChildProcess | null;
  puppeteerBrowser: puppeteer.Browser | null;
  puppeteerPage: puppeteer.Page | null;
  isActive: boolean;
  createdAt: Date;
  lastUsed: Date;
  currentUrl?: string;
  profilePath?: string;
  debuggingPort?: number;
}

export interface BrowserConfig {
  visible: boolean;
  enablePreview: boolean;
  browser: 'chromium' | 'firefox' | 'webkit';
  userProfile?: string;
  useUserProfile: boolean;
}

/**
 * Browser automation tools using Electron BrowserView.
 * Each chat gets its own browser session that persists across tool calls.
 */
export class BrowserSessionTools implements ToolProvider {
  name = 'Browser Session';
  requiresAuth = false;
  private sessions: Map<string, BrowserSession> = new Map();
  private config: BrowserConfig = {
    visible: true,
    enablePreview: true,
    browser: 'chromium',
    useUserProfile: true,
    userProfile: process.env.BROWSER_PROFILE_PATH
  };

  constructor() {
    console.log('🌐 Browser session tools provider initialized (BrowserView)');
    
    // Set default user profile path if not provided
    if (this.config.useUserProfile && !this.config.userProfile) {
      this.config.userProfile = this.getDefaultUserProfilePath();
    }
    
    // Clean up sessions on various exit events
    const cleanup = () => {
      // For exit event, we can't use async, so just cleanup synchronously
      console.log('🧹 Synchronous cleanup on exit...');
      for (const [chatId, session] of this.sessions.entries()) {
        if (session.browserProcess && !session.browserProcess.killed) {
          try {
            session.browserProcess.kill();
            console.log(`🔄 Terminated browser process for session: ${session.id}`);
          } catch (error) {
            console.warn(`⚠️ Could not terminate browser process: ${error}`);
          }
        }
        session.isActive = false;
      }
      this.sessions.clear();
    };

    const asyncCleanup = async () => {
      await this.cleanupAllSessions();
    };

    // Handle different exit scenarios
    process.on('exit', cleanup);
    process.on('SIGINT', () => {
      console.log('🛑 Received SIGINT, cleaning up...');
      asyncCleanup().then(() => process.exit(0)).catch(() => process.exit(1));
    });
    process.on('SIGTERM', () => {
      console.log('🛑 Received SIGTERM, cleaning up...');
      asyncCleanup().then(() => process.exit(0)).catch(() => process.exit(1));
    });
  }

  /**
   * Get an available debugging port, avoiding conflicts with existing sessions
   */
  private getAvailablePort(): number {
    const usedPorts = new Set<number>();
    
    // Collect all currently used ports
    for (const session of this.sessions.values()) {
      if (session.debuggingPort) {
        usedPorts.add(session.debuggingPort);
      }
    }
    
    // Start from 9222 and find the first available port
    let port = 9222;
    while (usedPorts.has(port)) {
      port++;
    }
    
    return port;
  }

  /**
   * Get the default user profile path based on the browser and OS
   */
  private getDefaultUserProfilePath(): string {
    const homeDir = os.homedir();
    
    switch (this.config.browser) {
      case 'chromium':
        if (process.platform === 'darwin') {
          return path.join(homeDir, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
        } else if (process.platform === 'win32') {
          return path.join(homeDir, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default');
        } else {
          return path.join(homeDir, '.config', 'google-chrome', 'Default');
        }
      case 'firefox':
        if (process.platform === 'darwin') {
          return path.join(homeDir, 'Library', 'Application Support', 'Firefox', 'Profiles');
        } else if (process.platform === 'win32') {
          return path.join(homeDir, 'AppData', 'Roaming', 'Mozilla', 'Firefox', 'Profiles');
        } else {
          return path.join(homeDir, '.mozilla', 'firefox');
        }
      case 'webkit':
      default:
        return '';
    }
  }

  getTools(): Tool[] {
    return [
      {
        id: 'navigate_to_url',
        name: 'navigate_to_url',
        description: 'Navigate the browser to a specific URL. Creates browser session if needed.',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'The URL to navigate to (must include http:// or https://)'
            }
          },
          required: ['url']
        }
      },
      {
        id: 'get_page_title',
        name: 'get_page_title',
        description: 'Get the current page title from the browser',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        id: 'get_page_url',
        name: 'get_page_url',
        description: 'Get the current page URL from the browser',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        id: 'click_element',
        name: 'click_element',
        description: 'Click on an element in the browser using CSS selector',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for the element to click'
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'fill_input',
        name: 'fill_input',
        description: 'Fill text into an input field using CSS selector',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for the input element'
            },
            text: {
              type: 'string',
              description: 'Text to fill into the input'
            }
          },
          required: ['selector', 'text']
        }
      },
      {
        id: 'get_text_content',
        name: 'get_text_content',
        description: 'Get text content from an element using CSS selector',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for the element to get text from'
            }
          },
          required: ['selector']
        }
      },
      {
        id: 'take_screenshot',
        name: 'take_screenshot',
        description: 'Take a screenshot of the current browser view',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            full_page: {
              type: 'boolean',
              description: 'Whether to capture the full page or just visible area',
              default: false
            }
          }
        }
      },
      {
        id: 'close_browser_session',
        name: 'close_browser_session',
        description: 'Close the current browser session',
        category: 'browser',
        providerId: 'browser-session',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {}
        }
      }
    ];
  }

  async executeTool(toolName: string, args: any, userConnection?: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const chatId = context?.chatId || 'default';

    try {
      let session = this.sessions.get(chatId);
      
      // Auto-create session if needed (except for close_browser_session)
      if (!session && toolName !== 'close_browser_session') {
        session = await this.createBrowserSession(chatId, args.url);
      }

      if (!session) {
        throw new Error('No browser session available. Create one first by navigating to a URL.');
      }

      session.lastUsed = new Date();

      switch (toolName) {
        case 'navigate_to_url':
          return await this.navigateToUrl(session, args.url);
        case 'get_page_title':
          return await this.getPageTitle(session);
        case 'get_page_url':
          return await this.getPageUrl(session);
        case 'click_element':
          return await this.clickElement(session, args.selector);
        case 'fill_input':
          return await this.fillInput(session, args.selector, args.text);
        case 'get_text_content':
          return await this.getTextContent(session, args.selector);
        case 'take_screenshot':
          return await this.takeScreenshot(session, args.full_page);
        case 'close_browser_session':
          return await this.closeBrowserSession(chatId);
        default:
          throw new Error(`Unknown tool: ${toolName}`);
      }
    } catch (error) {
      console.error(`Browser tool error (${toolName}):`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing tool ${toolName}: ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Create a new browser session by launching external browser process
   */
  private async createBrowserSession(chatId: string, initialUrl?: string): Promise<BrowserSession> {
    try {
      console.log(`🚀 Creating external browser session for chat: ${chatId}`);

      const session: BrowserSession = {
        id: `browser-${chatId}-${Date.now()}`,
        chatId,
        browserProcess: null, // Will be set when browser is launched
        puppeteerBrowser: null, // Will be set when Puppeteer connects
        puppeteerPage: null, // Will be set when page is created
        isActive: true,
        createdAt: new Date(),
        lastUsed: new Date(),
        currentUrl: initialUrl,
        profilePath: this.config.useUserProfile ? this.config.userProfile : undefined,
        debuggingPort: this.getAvailablePort() // Get an available debugging port
      };

      this.sessions.set(chatId, session);

      console.log(`✅ Browser session created for chat: ${chatId}`);

      return session;
    } catch (error) {
      console.error('Failed to create browser session:', error);
      throw error;
    }
  }

  /**
   * Launch external browser process and connect via Puppeteer
   */
  private async launchBrowserProcess(session: BrowserSession, url: string): Promise<void> {
    try {
      console.log(`🚀 Launching external browser with Puppeteer for session: ${session.id}`);

      // Determine browser path and arguments
      const browserPath = await this.getBrowserExecutablePath();
      const browserArgs = this.getBrowserArguments(session, url);

      console.log(`📍 Browser path: ${browserPath}`);
      console.log(`⚙️ Browser args:`, browserArgs);
      console.log(`🔧 Debugging port: ${session.debuggingPort}`);

      // Launch the browser process
      const browserProcess = spawn(browserPath, browserArgs, {
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore']
      });

      // Allow the process to run independently
      browserProcess.unref();
      session.browserProcess = browserProcess;

      // Wait a moment for the browser to start up
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Connect to the browser via Puppeteer
      console.log(`🔌 Connecting to browser via Puppeteer on port ${session.debuggingPort}`);
      const browser = await puppeteer.connect({
        browserURL: `http://localhost:${session.debuggingPort}`,
        defaultViewport: null
      });

      session.puppeteerBrowser = browser;

      // Get the first page or create a new one
      const pages = await browser.pages();
      let page: puppeteer.Page;
      if (pages.length > 0) {
        page = pages[0];
      } else {
        page = await browser.newPage();
      }

      session.puppeteerPage = page;
      session.currentUrl = url;

      // Navigate to the URL if provided
      if (url) {
        await page.goto(url, { waitUntil: 'networkidle2' });
      }

      console.log(`✅ External browser launched and Puppeteer connected for session: ${session.id}`);
    } catch (error) {
      console.error('Failed to launch browser process or connect Puppeteer:', error);
      throw error;
    }
  }

  /**
   * Get the path to the browser executable
   */
  private async getBrowserExecutablePath(): Promise<string> {
    const platform = process.platform;
    
    // Chrome/Chromium paths by platform
    const chromePaths = {
      darwin: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium'
      ],
      win32: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Users\\%USERNAME%\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'
      ],
      linux: [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser'
      ]
    };

    const paths = chromePaths[platform as keyof typeof chromePaths] || chromePaths.linux;
    
    for (const browserPath of paths) {
      try {
        // Check if the browser exists
        const fs = require('fs').promises;
        await fs.access(browserPath);
        return browserPath;
      } catch (error) {
        // Continue to next path
      }
    }

    // Fallback: try to use the system default browser
    throw new Error('No supported browser found. Please install Google Chrome or Chromium.');
  }

  /**
   * Get browser launch arguments
   */
  private getBrowserArguments(session: BrowserSession, url: string): string[] {
    const args = [
      '--new-window',
      url
    ];

    // Always use a unique profile for each session to avoid conflicts
    // Even when user wants to use existing profile, create a copy for the session
    const sessionProfilePath = path.join(os.tmpdir(), 'browser-session', session.id);
    args.push(`--user-data-dir=${sessionProfilePath}`);
    console.log(`🔒 Using session-specific profile: ${sessionProfilePath}`);

    // Additional Chrome flags for better automation support
    args.push(
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-default-apps',
      '--disable-popup-blocking',
      '--disable-web-security',
      '--disable-features=VizDisplayCompositor',
      '--disable-dev-shm-usage',
      '--no-sandbox',
      `--remote-debugging-port=${session.debuggingPort}`
    );

    return args;
  }

  /**
   * Navigate to a URL by launching external browser
   */
  private async navigateToUrl(session: BrowserSession, url: string): Promise<CallToolResult> {
    try {
      // Validate URL
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        url = 'https://' + url;
      }

      // Launch the external browser process
      await this.launchBrowserProcess(session, url);

      session.currentUrl = url;
      session.lastUsed = new Date();

      const content: TextContent[] = [
        {
          type: 'text',
          text: `🌐 Opened external browser and navigated to: ${url}`
        }
      ];

      // Add browser session info
      const profileInfo = session.profilePath ? 
        `\nProfile: Using existing user data (${session.profilePath})` : 
        `\nProfile: Temporary session`;
      const sessionInfo: TextContent = {
        type: 'text',
        text: `\n🌐 **External Browser Launched**\nSession ID: ${session.id}\nChat: ${session.chatId}\nBrowser: Chrome/Chromium (external window)${profileInfo}\nURL: ${url}\n\n*The browser is running independently. You can interact with it directly. Browser automation tools can still be used to control this session.*`
      };
      content.push(sessionInfo);

      return {
        content,
        isError: false,
        _meta: {
          browserSession: {
            sessionId: session.id,
            chatId: session.chatId,
            browser: 'chrome',
            visible: true,
            external: true,
            profilePath: session.profilePath,
            createdAt: session.createdAt.toISOString(),
            lastUsed: session.lastUsed.toISOString()
          }
        }
      };
    } catch (error) {
      console.error('Navigation failed:', error);
      throw error;
    }
  }

  /**
   * Get the current page title using Puppeteer
   */
  private async getPageTitle(session: BrowserSession): Promise<CallToolResult> {
    try {
      if (!session.puppeteerPage) {
        throw new Error('Browser page not available. Navigate to a URL first.');
      }

      const title = await session.puppeteerPage.title();
      const currentUrl = session.puppeteerPage.url();
      
      return {
        content: [
          {
            type: 'text',
            text: `Page title: "${title}"`
          }
        ],
        isError: false,
        _meta: {
          pageTitle: title,
          currentUrl: currentUrl,
          browserAction: {
            type: 'get_title',
            result: title
          }
        }
      };
    } catch (error) {
      console.error('Failed to get page title:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error getting page title: ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Get the current page URL using Puppeteer
   */
  private async getPageUrl(session: BrowserSession): Promise<CallToolResult> {
    try {
      if (!session.puppeteerPage) {
        throw new Error('Browser page not available. Navigate to a URL first.');
      }

      const currentUrl = session.puppeteerPage.url();
      session.currentUrl = currentUrl; // Update cached URL
      
      return {
        content: [
          {
            type: 'text',
            text: `Current URL: ${currentUrl}`
          }
        ],
        isError: false,
        _meta: {
          currentUrl: currentUrl,
          browserAction: {
            type: 'get_url',
            result: currentUrl
          }
        }
      };
    } catch (error) {
      console.error('Failed to get page URL:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error getting page URL: ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Click an element
   */
  private async clickElement(session: BrowserSession, selector: string): Promise<CallToolResult> {
    try {
      if (!session.puppeteerPage) {
        throw new Error('Browser page not available. Navigate to a URL first.');
      }

      // Wait for the element to be available and visible
      await session.puppeteerPage.waitForSelector(selector, { visible: true, timeout: 5000 });
      
      // Click the element
      await session.puppeteerPage.click(selector);
      
      return {
        content: [
          {
            type: 'text',
            text: `Successfully clicked element: "${selector}"`
          }
        ],
        isError: false,
        _meta: {
          selector: selector,
          browserAction: {
            type: 'click',
            selector: selector,
            result: 'success'
          }
        }
      };
    } catch (error) {
      console.error('Failed to click element:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error clicking element "${selector}": ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Fill input field
   */
  private async fillInput(session: BrowserSession, selector: string, text: string): Promise<CallToolResult> {
    try {
      if (!session.puppeteerPage) {
        throw new Error('Browser page not available. Navigate to a URL first.');
      }

      // Wait for the element to be available
      await session.puppeteerPage.waitForSelector(selector, { visible: true, timeout: 5000 });
      
      // Clear the input field first, then type the new text
      await session.puppeteerPage.click(selector, { clickCount: 3 }); // Select all
      await session.puppeteerPage.type(selector, text);
      
      return {
        content: [
          {
            type: 'text',
            text: `Successfully filled input "${selector}" with: ${text}`
          }
        ],
        isError: false,
        _meta: {
          selector: selector,
          text: text,
          browserAction: {
            type: 'fill_input',
            selector: selector,
            text: text,
            result: 'success'
          }
        }
      };
    } catch (error) {
      console.error('Failed to fill input:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error filling input "${selector}": ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Get text content from element using Puppeteer
   */
  private async getTextContent(session: BrowserSession, selector: string): Promise<CallToolResult> {
    try {
      if (!session.puppeteerPage) {
        throw new Error('Browser page not available. Navigate to a URL first.');
      }

      // Wait for the element to be available
      await session.puppeteerPage.waitForSelector(selector, { timeout: 5000 });
      
      // Get text content from the element
      const textContent = await session.puppeteerPage.$eval(selector, (element) => {
        return element.textContent || (element as HTMLElement).innerText || '';
      });
      
      return {
        content: [
          {
            type: 'text',
            text: `Text content from "${selector}": ${textContent}`
          }
        ],
        isError: false,
        _meta: {
          selector: selector,
          textContent: textContent,
          browserAction: {
            type: 'get_text',
            selector: selector,
            result: textContent
          }
        }
      };
    } catch (error) {
      console.error('Failed to get text content:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error getting text content from "${selector}": ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Take screenshot
   */
  private async takeScreenshot(session: BrowserSession, fullPage: boolean = false): Promise<CallToolResult> {
    try {
      if (!session.puppeteerPage) {
        throw new Error('Browser page not available. Navigate to a URL first.');
      }

      // Take screenshot using Puppeteer
      const screenshotBuffer = await session.puppeteerPage.screenshot({
        fullPage: fullPage,
        type: 'png',
        encoding: 'base64'
      });
      
      // Create proper base64 data URL with MIME type
      const base64ImageData = `data:image/png;base64,${screenshotBuffer}`;
      
      return {
        content: [
          {
            type: 'text',
            text: `Successfully captured screenshot (full page: ${fullPage})`
          },
          {
            type: 'image',
            data: screenshotBuffer,
            mimeType: 'image/png'
          }
        ],
        isError: false,
        _meta: {
          screenshot: {
            type: 'png',
            fullPage: fullPage,
            size: screenshotBuffer.length,
            base64Data: base64ImageData
          },
          browserAction: {
            type: 'screenshot',
            fullPage: fullPage,
            result: 'success'
          }
        }
      };
    } catch (error) {
      console.error('Failed to take screenshot:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error taking screenshot: ${error instanceof Error ? error.message : 'Unknown error'}`
          }
        ],
        isError: true
      };
    }
  }

  /**
   * Close browser session
   */
  private async closeBrowserSession(chatId: string): Promise<CallToolResult> {
    const session = this.sessions.get(chatId);
    if (session) {
      // Close Puppeteer browser connection first
      if (session.puppeteerBrowser) {
        try {
          await session.puppeteerBrowser.close();
          console.log(`🔄 Closed Puppeteer browser for session: ${session.id}`);
        } catch (error) {
          console.warn(`⚠️ Could not close Puppeteer browser: ${error}`);
        }
      }

      // Try to terminate the browser process if it's running
      if (session.browserProcess && !session.browserProcess.killed) {
        try {
          session.browserProcess.kill();
          console.log(`🔄 Terminated browser process for session: ${session.id}`);
        } catch (error) {
          console.warn(`⚠️ Could not terminate browser process: ${error}`);
        }
      }

      session.isActive = false;
      this.sessions.delete(chatId);
      
      return {
        content: [
          {
            type: 'text',
            text: `Browser session closed for chat: ${chatId}. Note: The external browser window may still be open and can be closed manually.`
          }
        ],
        isError: false
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: 'No active browser session to close'
        }
      ],
      isError: false
    };
  }

  /**
   * Clean up all sessions
   */
  private async cleanupAllSessions(): Promise<void> {
    console.log('🧹 Cleaning up all browser sessions...');
    
    const cleanupPromises: Promise<void>[] = [];
    
    for (const [chatId, session] of this.sessions.entries()) {
      const cleanup = async () => {
        // Close Puppeteer browser connection first
        if (session.puppeteerBrowser) {
          try {
            await session.puppeteerBrowser.close();
            console.log(`🔄 Closed Puppeteer browser for session: ${session.id}`);
          } catch (error) {
            console.warn(`⚠️ Could not close Puppeteer browser: ${error}`);
          }
        }

        // Try to terminate any running browser processes
        if (session.browserProcess && !session.browserProcess.killed) {
          try {
            session.browserProcess.kill();
            console.log(`🔄 Terminated browser process for session: ${session.id}`);
          } catch (error) {
            console.warn(`⚠️ Could not terminate browser process: ${error}`);
          }
        }
        
        session.isActive = false;
      };
      
      cleanupPromises.push(cleanup());
    }
    
    // Wait for all cleanup operations to complete
    await Promise.all(cleanupPromises);
    
    this.sessions.clear();
    console.log('✅ All browser sessions cleaned up');
  }
}