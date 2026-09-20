import * as fs from 'fs';
import * as net from 'net';
import { Browser, BrowserContext, chromium, Page } from 'playwright';
import { BrowserProfile, BrowserProfileService } from '../../../profile/browser-profile-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { getPreparedChromeExtensionLoadArgs } from '../../../deploy/managed-chrome-extension';
import { PathManager } from '../../../../utils/path-manager';
import { BrowserSession, ConsoleLogEntry, NetworkLogEntry } from './types';

export const PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED = [
  '--enable-unsafe-swiftshader',
  '--disable-extensions',
] as const;

export class BrowserSessionManager {
  public sessions: Map<string, BrowserSession> = new Map();
  private defaultSessionId = 'default';
  private browserProfileService?: BrowserProfileService;
  private storageManager: FileStorageManager;

  // Network logging constants - preserve logs like Chrome DevTools "Preserve log" option
  private static readonly MAX_NETWORK_LOGS = 50000; // Chrome DevTools typically shows ~1000-2000
  private static readonly MAX_CONSOLE_LOGS = 50000;

  // Remote debugging configuration (shift away from Electron's default debugging port)
  private static readonly REMOTE_DEBUG_PORT = 9422;
  private static readonly MAX_DEBUG_PORT = 65535;

  /**
   * Check if a domain is allowed based on allowedOrigins patterns
   * Supports wildcard patterns like https://*.company.com and port specifications like https://localhost:*
   */
  private isDomainAllowed(url: string, allowedOrigins?: string[]): boolean {
    // If no allowed origins specified, allow all (default behavior)
    if (!allowedOrigins || allowedOrigins.length === 0) {
      return true;
    }

    try {
      const requestUrl = new URL(url);
      const requestOrigin = `${requestUrl.protocol}//${requestUrl.hostname}${requestUrl.port ? ':' + requestUrl.port : ''}`;

      for (const allowedPattern of allowedOrigins) {
        // Handle wildcard patterns
        if (allowedPattern.includes('*')) {
          // Convert pattern to regex
          const regexPattern = allowedPattern
            .replace(/\./g, '\\.') // Escape dots
            .replace(/\*/g, '.*'); // Convert * to .*

          const regex = new RegExp(`^${regexPattern}$`);

          // Test against full origin or just the pattern part
          if (regex.test(requestOrigin) || regex.test(url)) {
            return true;
          }
        } else {
          // Exact match for non-wildcard patterns
          if (requestOrigin === allowedPattern || url.startsWith(allowedPattern)) {
            return true;
          }
        }
      }

      return false;
    } catch (error) {
      console.warn(`⚠️ [BrowserSessionManager] Invalid URL for domain validation: ${url}`);
      return false; // Block invalid URLs
    }
  }

  constructor(browserProfileService?: BrowserProfileService) {
    this.browserProfileService = browserProfileService;
    this.storageManager = new FileStorageManager();
    console.log(
      '🔧 [BrowserSessionManager] Initialized with persistent logging and remote debugging support'
    );
  }

  /**
   * Add network log entry with circular buffer management (like Chrome DevTools "Preserve log")
   * Keeps the most recent requests while discarding oldest ones when limit is reached
   */
  addNetworkLog(session: BrowserSession, logEntry: NetworkLogEntry): void {
    session.networkLogs.push(logEntry);

    // Implement circular buffer - remove oldest entries if we exceed the limit
    if (session.networkLogs.length > BrowserSessionManager.MAX_NETWORK_LOGS) {
      const overflow = session.networkLogs.length - BrowserSessionManager.MAX_NETWORK_LOGS;
      session.networkLogs.splice(0, overflow);

      // Log when we start discarding old logs (for debugging)
      if (overflow === 1) {
        console.log(
          `📝 [BrowserSessionManager] Network log buffer reached limit (${BrowserSessionManager.MAX_NETWORK_LOGS}), starting to discard oldest entries`
        );
      }
    }
  }

  /**
   * Add console log entry with circular buffer management
   */
  addConsoleLog(session: BrowserSession, logEntry: ConsoleLogEntry): void {
    session.consoleLogs.push(logEntry);

    // Implement circular buffer for console logs too
    if (session.consoleLogs.length > BrowserSessionManager.MAX_CONSOLE_LOGS) {
      const overflow = session.consoleLogs.length - BrowserSessionManager.MAX_CONSOLE_LOGS;
      session.consoleLogs.splice(0, overflow);
    }
  }

  private getChromePath(): string {
    // Standard Chrome installation path on macOS
    const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

    if (!fs.existsSync(chromePath)) {
      throw new Error(
        `Chrome not found at ${chromePath}. Please install Google Chrome to use browser automation.`
      );
    }

    return chromePath;
  }

  generateUniqueSessionId(): string {
    return `session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Utility to scope storage paths under the agent namespace.
   */
  private buildAgentPath(agentId: string, ...segments: string[]): string[] {
    return ['agents', agentId, ...segments];
  }

  /**
   * Get the session folder path for browser captures with agent isolation
   */
  private getSessionFolderPath(sessionId: string, agentId?: string): string {
    const resolvedAgent = agentId || 'default';
    return this.storageManager.getFullFilePath(
      this.buildAgentPath(resolvedAgent, 'sessions', sessionId, 'browser'),
      { ensureDirectory: true }
    );
  }

  // Port management for concurrent browser instances
  private static nextAvailablePort = BrowserSessionManager.REMOTE_DEBUG_PORT;
  private static readonly activeDebuggingPorts: Set<number> = new Set();
  private static portLock: Promise<void> = Promise.resolve();
  private sessionPorts: Map<string, number> = new Map();

  private async acquireDebuggingPort(sessionId: string): Promise<number> {
    return BrowserSessionManager.runWithPortLock(async () => {
      let port = BrowserSessionManager.nextAvailablePort;
      const maxAttempts =
        BrowserSessionManager.MAX_DEBUG_PORT - BrowserSessionManager.REMOTE_DEBUG_PORT + 1;

      for (let attempts = 0; attempts < maxAttempts; attempts++) {
        if (port > BrowserSessionManager.MAX_DEBUG_PORT) {
          port = BrowserSessionManager.REMOTE_DEBUG_PORT;
        }

        if (BrowserSessionManager.activeDebuggingPorts.has(port)) {
          port++;
          continue;
        }

        if (!(await this.isPortAvailable(port))) {
          port++;
          continue;
        }

        BrowserSessionManager.activeDebuggingPorts.add(port);
        BrowserSessionManager.nextAvailablePort = port + 1;
        this.sessionPorts.set(sessionId, port);
        return port;
      }

      throw new Error('No available debugging ports found for browser session');
    });
  }

  private static async runWithPortLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const waitForRelease = new Promise<void>(resolve => {
      release = resolve;
    });
    const previousLock = BrowserSessionManager.portLock;
    BrowserSessionManager.portLock = previousLock.then(() => waitForRelease);
    await previousLock;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async isPortAvailable(port: number): Promise<boolean> {
    return new Promise(resolve => {
      const server = net.createServer();
      server.unref();
      server.once('error', () => resolve(false));
      server.once('listening', () => {
        server.close(() => resolve(true));
      });
      server.listen(port, '127.0.0.1');
    });
  }

  private releaseDebuggingPort(sessionId: string): void {
    const port = this.sessionPorts.get(sessionId);
    if (port === undefined) {
      return;
    }

    BrowserSessionManager.activeDebuggingPorts.delete(port);
    this.sessionPorts.delete(sessionId);

    if (port < BrowserSessionManager.nextAvailablePort) {
      BrowserSessionManager.nextAvailablePort = Math.max(
        port,
        BrowserSessionManager.REMOTE_DEBUG_PORT
      );
    }
  }

  private getSessionProfilePath(
    sessionId: string,
    profileMode: 'existing' | 'dedicated' | 'isolated',
    agentId?: string
  ): string {
    // All browser session artifacts live under agentId/sessions/<sessionId>/browser
    const resolvedAgent = agentId || 'default';
    switch (profileMode) {
      case 'existing':
        return this.storageManager.getFullFilePath(
          this.buildAgentPath(
            resolvedAgent,
            'sessions',
            sessionId,
            'browser',
            'profiles',
            'chrome'
          ),
          { ensureDirectory: true }
        );
      case 'dedicated':
        return this.storageManager.getFullFilePath(
          this.buildAgentPath(
            resolvedAgent,
            'sessions',
            sessionId,
            'browser',
            'profiles',
            'automation'
          ),
          { ensureDirectory: true }
        );
      case 'isolated':
        return this.storageManager.getFullFilePath(
          this.buildAgentPath(
            resolvedAgent,
            'sessions',
            sessionId,
            'browser',
            'profiles',
            'isolated'
          ),
          { ensureDirectory: true }
        );
      default:
        return this.storageManager.getFullFilePath(
          this.buildAgentPath(
            resolvedAgent,
            'sessions',
            sessionId,
            'browser',
            'profiles',
            'default'
          ),
          { ensureDirectory: true }
        );
    }
  }

  private async prepareSessionProfile(
    sessionId: string,
    profileMode: 'existing' | 'dedicated' | 'isolated',
    agentId?: string
  ): Promise<string> {
    return this.getSessionProfilePath(sessionId, profileMode, agentId);
  }

  async getOrCreateSession(
    sessionId: string = this.defaultSessionId,
    profileMode: 'existing' | 'dedicated' | 'isolated' = 'existing',
    _headless: boolean = false,
    browserProfileId?: string,
    agentId?: string
  ): Promise<BrowserSession> {
    const existingSession = this.sessions.get(sessionId);
    if (existingSession) {
      return existingSession;
    }

    console.log(
      `🚀 [BrowserSessionManager] Creating new concurrent browser session: ${sessionId} with profile: ${profileMode}${browserProfileId ? ` using managed profile: ${browserProfileId}` : ''} (headed mode - headless disabled) for agent: ${agentId || 'default'}`
    );

    // Always create a new independent browser instance for this session
    // Headless parameter ignored - always run in headed mode
    return await this.createConcurrentBrowserSession(
      sessionId,
      profileMode,
      false,
      browserProfileId,
      agentId
    );
  }

  /**
   * Create a new concurrent browser session - each session gets its own independent browser process
   */
  private async createConcurrentBrowserSession(
    sessionId: string,
    profileMode: 'existing' | 'dedicated' | 'isolated',
    _headless: boolean = false,
    browserProfileId?: string,
    agentId?: string
  ): Promise<BrowserSession> {
    // Validate Chrome installation
    try {
      const chromePath = this.getChromePath();
      console.log(`🔗 [BrowserSessionManager] Using Chrome at: ${chromePath}`);
    } catch (error) {
      console.error(`❌ [BrowserSessionManager] Chrome validation failed: ${error}`);
      throw error;
    }

    // Load browser profile settings if provided
    let browserProfile: BrowserProfile | null = null;
    if (browserProfileId && this.browserProfileService) {
      try {
        browserProfile = await this.browserProfileService.getProfile(browserProfileId);
        if (browserProfile) {
          console.log(
            `🎯 [BrowserSessionManager] Using managed browser profile: ${browserProfile.name} (${browserProfileId})`
          );
          await this.browserProfileService.markProfileAsUsed(browserProfileId);
        } else {
          console.warn(
            `⚠️ [BrowserSessionManager] Browser profile not found: ${browserProfileId}, using default settings`
          );
        }
      } catch (error) {
        console.warn(
          `⚠️ [BrowserSessionManager] Failed to load browser profile ${browserProfileId}: ${error}`
        );
      }
    }

    // Allocate unique debugging port for this session
    const debuggingPort = await this.acquireDebuggingPort(sessionId);
    console.log(
      `🔢 [BrowserSessionManager] Allocated debugging port ${debuggingPort} for session: ${sessionId}`
    );

    // Prepare session-specific profile directory
    const sessionProfilePath = await this.prepareSessionProfile(sessionId, profileMode, agentId);
    console.log(`📂 [BrowserSessionManager] Session profile: ${sessionProfilePath}`);

    let browser: Browser | undefined;
    let context: BrowserContext;
    let page: Page;

    try {
      const chromePath = this.getChromePath();
      const commonArgs = [
        // Essential debugging for Playwright
        `--remote-debugging-port=${debuggingPort}`,
        // Hide automation indicators while preserving functionality
        '--disable-blink-features=AutomationControlled',
        // Session-preserving arguments - keep minimal set
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        ...getPreparedChromeExtensionLoadArgs(PathManager.getUserDataPath()),
        // REMOVED session-breaking flags:
        // --no-first-run (can interfere with session initialization)
        // --no-default-browser-check (safe to remove)
        // --disable-features=TranslateUI,BlinkGenPropertyTrees (may break login flows)
        // --disable-ipc-flooding-protection (may affect communication)
        // --disable-default-apps (can break Google services integration)
        // --disable-extensions-file-access-check (may interfere with auth extensions)
      ];

      // Add security arguments from browser profile
      if (browserProfile && this.browserProfileService) {
        const securityArgs = this.browserProfileService.getSecurityArguments(browserProfile.id);
        commonArgs.push(...securityArgs);
        console.log(`🔒 [BrowserSessionManager] Applied security restrictions:`, securityArgs);
      }

      if (profileMode === 'existing' || profileMode === 'dedicated') {
        // Use persistent context with profile access
        console.log(
          `🔗 [BrowserSessionManager] Creating persistent context for session: ${sessionId} (mode: ${profileMode})`
        );

        // Create automation-compatible profile instead of using original Chrome profile directly
        // This avoids Chrome security restrictions on automation of main profile
        const contextPath = sessionProfilePath;
        console.log(
          `🎯 [BrowserSessionManager] Using automation profile path for context: ${contextPath}`
        );

        context = await chromium.launchPersistentContext(contextPath, {
          executablePath: chromePath,
          headless: false, // Always run in headed (visible) mode
          args: commonArgs,
          viewport: { width: 1280, height: 720 },
          // Disable SwiftShader software rendering - use real GPU to reduce CPU usage
          // SwiftShader causes 60%+ CPU on idle pages with animations
          // Playwright disables extensions by default. Keeping that flag while also
          // passing --load-extension starts a visible Chrome window whose Aglit
          // bridge can never connect and which eventually degrades to an empty tab.
          ignoreDefaultArgs: [...PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED],
        });
        console.log(
          `🌐 [BrowserSessionManager] Launched persistent context in headed (visible) mode`
        );
        page = context.pages()[0] || (await context.newPage());
      } else {
        // Isolated mode - regular browser launch with temporary context
        console.log(
          `🔗 [BrowserSessionManager] Creating isolated browser for session: ${sessionId}`
        );
        browser = await chromium.launch({
          executablePath: chromePath,
          headless: false, // Always run in headed (visible) mode
          args: commonArgs,
          // Disable SwiftShader software rendering - use real GPU to reduce CPU usage
          ignoreDefaultArgs: [...PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED],
        });
        console.log(
          `🌐 [BrowserSessionManager] Launched isolated browser in headed (visible) mode`
        );
        context = await browser.newContext({
          viewport: { width: 1280, height: 720 },
        });
        page = await context.newPage();
      }

      // Create session object
      const session: BrowserSession = {
        browser,
        context,
        page,
        sessionId,
        profileMode,
        networkLogs: [],
        consoleLogs: [],
        videoRecording: {
          isRecording: false,
          recordingPath: undefined,
          startTime: undefined,
        },
        agentId,
      };

      // Store session first so it's available in event listeners
      this.sessions.set(sessionId, session);

      // Set up network and console logging
      await this.setupNetworkLogging(session);
      await this.setupConsoleLogging(session);

      // Set up network domain blocking based on browser profile settings
      await this.setupNetworkBlocking(session, browserProfile);

      // Profile validation not needed - Playwright manages all profile data internally

      console.log(
        `✅ [BrowserSessionManager] Concurrent browser session ready: ${sessionId} (mode: ${profileMode}, port: ${debuggingPort})`
      );
      return session;
    } catch (error) {
      console.error(
        `❌ [BrowserSessionManager] Failed to create concurrent browser session: ${error}`
      );
      // Clean up allocated port on failure
      this.releaseDebuggingPort(sessionId);
      throw error;
    }
  }

  private async setupNetworkLogging(session: BrowserSession): Promise<void> {
    const { page, sessionId } = session;

    page.on('request', async request => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      // Generate unique ID for proper request/response matching
      const requestId = `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      let requestBody = undefined;
      try {
        // Capture request body for ALL methods that may have bodies
        const method = request.method() || 'GET';
        // Include more HTTP methods to capture everything like Chrome DevTools
        if (
          ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'CONNECT', 'TRACE'].includes(method)
        ) {
          const postData = request.postData();
          if (postData) {
            requestBody = postData;
          }
        }
      } catch (error) {
        // Some requests may not have accessible post data
      }

      const logEntry: NetworkLogEntry = {
        id: requestId,
        timestamp: Date.now(),
        url: request.url(),
        method: request.method() || 'GET',
        requestHeaders: request.headers(),
        resourceType: request.resourceType(),
        requestBody,
      };

      // Store request ID on the request for response matching
      (request as any).__logId = requestId;

      // Add to network logs with circular buffer management (preserve logs like Chrome DevTools)
      this.addNetworkLog(currentSession, logEntry);
    });

    page.on('response', async response => {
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

        // Skip binary content types that are unlikely to contain searchable text
        const isBinary =
          contentType.includes('image/') ||
          contentType.includes('video/') ||
          contentType.includes('audio/') ||
          contentType.includes('application/pdf') ||
          contentType.includes('application/zip') ||
          contentType.includes('application/octet-stream');

        // Also skip very large responses to avoid memory issues
        const isTooBig = contentLength > 100 * 1024 * 1024; // 100MB limit

        if (!isBinary && !isTooBig) {
          try {
            // Try to get body as buffer first for better encoding handling
            try {
              const body = (await response.body()).toString('utf-8');

              if (body && body.length > 0) {
                responseBody = body;
              }
            } catch (bodyError) {
              // Fallback to text() method
              try {
                const body = await response.text();
                if (body && body.length > 0) {
                  responseBody = body;
                }
              } catch (textError) {
                responseBody = `[Unable to read response - ${contentType}, encoding: ${contentEncoding}, ${contentLength} bytes]`;
              }
            }
          } catch (innerError) {
            responseBody = `[Error reading response body: ${innerError}]`;
          }
        } else {
          // For binary content, still provide searchable metadata
          responseBody = `[Binary content - ${contentType}, encoding: ${contentEncoding}, ${response.headers()['content-length'] || 'unknown size'}]`;
        }

        // Find the corresponding request log entry using the unique request ID
        let matchedRequest = false;
        if (requestId) {
          const requestIndex = currentSession.networkLogs.findIndex(log => log.id === requestId);
          if (requestIndex !== -1) {
            // Successfully found the matching request - update it with response data
            currentSession.networkLogs[requestIndex].status = response.status();
            currentSession.networkLogs[requestIndex].responseHeaders = response.headers();
            currentSession.networkLogs[requestIndex].responseBody = responseBody;
            currentSession.networkLogs[requestIndex].size = response.headers()['content-length']
              ? parseInt(response.headers()['content-length'])
              : responseBody
                ? responseBody.length
                : undefined;
            matchedRequest = true;
          } else {
            console.warn(
              `⚠️ [BrowserSessionManager] No matching request found for response ID: ${requestId} ${response.request().method()} ${response.url()}`
            );
          }
        }

        // Only create fallback entry if we couldn't match to existing request
        if (!matchedRequest) {
          const logEntry: NetworkLogEntry = {
            id: `resp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            timestamp: Date.now(),
            url: response.url(),
            method: response.request().method() || 'GET',
            status: response.status(),
            responseHeaders: response.headers(),
            resourceType: response.request().resourceType(),
            responseBody,
            requestBody: response.request().postData() || undefined, // Include request data for fallback entries
            requestHeaders: response.request().headers(), // Preserve request headers for searchability
            size: response.headers()['content-length']
              ? parseInt(response.headers()['content-length'])
              : responseBody
                ? responseBody.length
                : undefined,
          };
          this.addNetworkLog(currentSession, logEntry);
        }
      } catch (error) {
        console.error(`❌ [BrowserSessionManager] Error processing response: ${error}`);
      }
    });
  }

  private async setupConsoleLogging(session: BrowserSession): Promise<void> {
    const { page, sessionId } = session;

    page.on('console', msg => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: msg.type(),
        text: msg.text(),
        location: msg.location()?.url || undefined,
        args: msg.args().map(arg => arg.toString()),
      };

      // Debug logging to see what console messages are being captured
      console.log(`📋 [ConsoleCapture] [${msg.type().toUpperCase()}] ${msg.text()}`);

      this.addConsoleLog(currentSession, logEntry);
    });

    page.on('pageerror', error => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: 'error',
        text: error.message,
        location: error.stack?.split('\n')[1] || undefined,
        args: [error.stack || ''],
      };
      this.addConsoleLog(currentSession, logEntry);
    });
  }

  private async setupNetworkBlocking(
    session: BrowserSession,
    browserProfile?: BrowserProfile | null
  ): Promise<void> {
    const { context, sessionId } = session;

    // Get security settings from browser profile
    const securitySettings = browserProfile?.settings?.securitySettings;
    if (!securitySettings?.allowedOrigins?.length) {
      console.log(
        `🔓 [BrowserSessionManager] No domain restrictions for session: ${sessionId} (allowing all domains)`
      );
      return; // No restrictions needed
    }

    const allowedOrigins = securitySettings.allowedOrigins;
    console.log(`🔒 [BrowserSessionManager] Setting up domain blocking for session: ${sessionId}`);
    console.log(`   Allowed domains: ${allowedOrigins.join(', ')}`);

    // Set up route interception at context level (affects all pages in this session)
    await context.route('**/*', route => {
      const request = route.request();
      const url = request.url();

      // Check if domain is allowed
      if (this.isDomainAllowed(url, allowedOrigins)) {
        // Allow the request to continue
        route.continue();
      } else {
        // Block the request
        const domain = new URL(url).hostname;
        console.log(
          `🚫 [BrowserSessionManager] Blocked request to unauthorized domain: ${domain} (${request.method()} ${url})`
        );

        // Log blocked request for security monitoring
        const currentSession = this.sessions.get(sessionId);
        if (currentSession) {
          const blockedLogEntry: NetworkLogEntry = {
            id: `blocked_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            timestamp: Date.now(),
            url: url,
            method: request.method(),
            requestHeaders: request.headers(),
            resourceType: request.resourceType(),
            requestBody: request.postData() || undefined,
            error: `Blocked by domain policy - ${domain} not in allowed origins`,
            status: 0, // Indicate blocked request
          };
          this.addNetworkLog(currentSession, blockedLogEntry);
        }

        // Abort the request
        route.abort();
      }
    });

    console.log(
      `✅ [BrowserSessionManager] Network domain blocking active for session: ${sessionId}`
    );
  }

  getSession(sessionId: string = this.defaultSessionId): BrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      try {
        // Close browser/context
        if (session.browser) {
          await session.browser.close();
        } else {
          await session.context.close();
        }

        // Clean up session resources
        this.sessions.delete(sessionId);

        // Clean up session profile directory using agentId from session
        const agentId = session.agentId || 'default';
        const profileDir = this.storageManager.getFullFilePath(
          this.buildAgentPath(agentId, 'sessions', sessionId, 'browser', 'profiles'),
          { ensureParent: false }
        );
        if (fs.existsSync(profileDir)) {
          try {
            await fs.promises.rm(profileDir, { recursive: true, force: true });
            console.log(`🗑️ [BrowserSessionManager] Cleaned up session profile: ${profileDir}`);
          } catch (error) {
            console.warn(`⚠️ [BrowserSessionManager] Failed to clean up session profile: ${error}`);
          }
        }

        // Clean up browser session capture folder
        const sessionCaptureFolder = this.getSessionFolderPath(sessionId, agentId);
        if (fs.existsSync(sessionCaptureFolder)) {
          try {
            await fs.promises.rm(sessionCaptureFolder, { recursive: true, force: true });
            console.log(
              `🗑️ [BrowserSessionManager] Cleaned up session captures: ${sessionCaptureFolder}`
            );
          } catch (error) {
            console.warn(
              `⚠️ [BrowserSessionManager] Failed to clean up session captures: ${error}`
            );
          }
        }

        console.log(`🔄 [BrowserSessionManager] Closed concurrent session: ${sessionId}`);
      } catch (error) {
        console.warn(`⚠️ [BrowserSessionManager] Error closing session ${sessionId}: ${error}`);
      } finally {
        this.releaseDebuggingPort(sessionId);
      }
    } else {
      console.warn(`⚠️ [BrowserSessionManager] Session not found: ${sessionId}`);
    }
  }

  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map(id => this.closeSession(id)));

    // Reset port counter for clean slate
    BrowserSessionManager.activeDebuggingPorts.clear();
    this.sessionPorts.clear();
    BrowserSessionManager.nextAvailablePort = BrowserSessionManager.REMOTE_DEBUG_PORT;
    console.log(`🔄 [BrowserSessionManager] All concurrent sessions closed, port counter reset`);
  }
}
