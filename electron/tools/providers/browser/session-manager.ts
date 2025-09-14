import { chromium, Browser, BrowserContext, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { BrowserSession, NetworkLogEntry, ConsoleLogEntry } from './types.js';

export class BrowserSessionManager {
  private sessions: Map<string, BrowserSession> = new Map();
  private defaultSessionId = 'default';
  
  // Network logging constants - preserve logs like Chrome DevTools "Preserve log" option
  private static readonly MAX_NETWORK_LOGS = 2000; // Chrome DevTools typically shows ~1000-2000
  private static readonly MAX_CONSOLE_LOGS = 1000;

  constructor() {
    console.log('🔧 [BrowserSessionManager] Initialized with persistent logging enabled');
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
        console.log(`📝 [BrowserSessionManager] Network log buffer reached limit (${BrowserSessionManager.MAX_NETWORK_LOGS}), starting to discard oldest entries`);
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

  private getChromeProfilePath(): string {
    // Default Chrome profile path on macOS (nested Default directory)
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'Default');
  }

  private getAutomationProfilePath(): string {
    // Dedicated automation profile path
    return path.join(os.homedir(), 'Library', 'Application Support', 'PlaywrightAutomation');
  }

  private async createAutomationProfile(): Promise<string> {
    const automationPath = this.getAutomationProfilePath();
    if (!fs.existsSync(automationPath)) {
      fs.mkdirSync(automationPath, { recursive: true });
      console.log(`🔧 [BrowserSessionManager] Created automation profile: ${automationPath}`);
    }
    return automationPath;
  }

  async getOrCreateSession(sessionId: string = this.defaultSessionId, profileMode: 'existing' | 'dedicated' | 'isolated' = 'existing'): Promise<BrowserSession> {
    const existingSession = this.sessions.get(sessionId);
    if (existingSession) {
      return existingSession;
    }

    console.log(`🚀 [BrowserSessionManager] Creating new session: ${sessionId} with profile: ${profileMode}`);

    let browser: Browser | undefined;
    let context: BrowserContext;
    let page: Page;

    try {
      if (profileMode === 'existing') {
        // Use existing Chrome profile
        const chromeProfilePath = this.getChromeProfilePath();
        
        if (!fs.existsSync(chromeProfilePath)) {
          console.warn(`⚠️ [BrowserSessionManager] Chrome profile not found at ${chromeProfilePath}, falling back to isolated mode`);
          profileMode = 'isolated';
        } else {
          console.log(`🔗 [BrowserSessionManager] Using existing Chrome profile: ${chromeProfilePath}`);
          context = await chromium.launchPersistentContext(chromeProfilePath, {
            headless: false,
            args: [
              '--no-first-run',
              '--no-default-browser-check',
              '--disable-blink-features=AutomationControlled',
              '--disable-web-security',
              '--disable-features=VizDisplayCompositor',
              '--remote-debugging-port=9222'
            ],
            viewport: { width: 1280, height: 720 }
          });
          page = context.pages()[0] || await context.newPage();
        }
      }

      if (profileMode === 'dedicated') {
        // Create dedicated automation profile
        const automationPath = await this.createAutomationProfile();
        context = await chromium.launchPersistentContext(automationPath, {
          headless: false,
          args: ['--no-first-run', '--no-default-browser-check'],
          viewport: { width: 1280, height: 720 }
        });
        page = context.pages()[0] || await context.newPage();
      } else if (profileMode === 'isolated') {
        // Create isolated browser instance
        browser = await chromium.launch({
          headless: false,
          args: ['--no-first-run', '--no-default-browser-check'],
        });
        context = await browser.newContext({
          viewport: { width: 1280, height: 720 }
        });
        page = await context.newPage();
      }

      // Create session object
      const session: BrowserSession = {
        browser,
        context: context!,
        page: page!,
        sessionId,
        profileMode,
        networkLogs: [],
        consoleLogs: []
      };

      // Store session first so it's available in event listeners
      this.sessions.set(sessionId, session);

      // Set up network logging - capture ALL requests like Chrome DevTools
      await this.setupNetworkLogging(session);
      
      // Set up console logging
      await this.setupConsoleLogging(session);

      console.log(`✅ [BrowserSessionManager] Session ready: ${sessionId}`);
      return session;

    } catch (error) {
      console.error(`❌ [BrowserSessionManager] Failed to create session: ${error}`);
      throw error;
    }
  }

  private async setupNetworkLogging(session: BrowserSession): Promise<void> {
    const { page, sessionId } = session;
    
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
        
        // Skip binary content types that are unlikely to contain searchable text
        const isBinary = contentType.includes('image/') || 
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
          } catch (innerError) {
            responseBody = `[Error reading response body: ${innerError}]`;
          }
        } else {
          // For binary content, still provide searchable metadata
          responseBody = `[Binary content - ${contentType}, encoding: ${contentEncoding}, ${response.headers()['content-length'] || 'unknown size'}]`;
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

        // Fallback: Create a standalone response entry if no matching request found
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
          size: response.headers()['content-length']
            ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined),
        };
        this.addNetworkLog(currentSession, logEntry);
      } catch (error) {
        console.error(`❌ [BrowserSessionManager] Error processing response: ${error}`);
      }
    });
  }

  private async setupConsoleLogging(session: BrowserSession): Promise<void> {
    const { page, sessionId } = session;
    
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
        args: [error.stack || '']
      };
      this.addConsoleLog(currentSession, logEntry);
    });
  }

  getSession(sessionId: string = this.defaultSessionId): BrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      try {
        if (session.browser) {
          await session.browser.close();
        } else {
          await session.context.close();
        }
        this.sessions.delete(sessionId);
        console.log(`🔄 [BrowserSessionManager] Closed session: ${sessionId}`);
      } catch (error) {
        console.warn(`⚠️ [BrowserSessionManager] Error closing session ${sessionId}: ${error}`);
      }
    }
  }

  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map(id => this.closeSession(id)));
  }
}