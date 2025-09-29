import { exec } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { Browser, BrowserContext, chromium, Page } from 'playwright';
import { promisify } from 'util';
import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from './file-storage-manager';
import { BrowserProfileService } from '../profile/browser-profile-service';

const execAsync = promisify(exec);

export interface BrowserSecurityOptions {
  allowedOrigins?: string[];
  headless?: boolean;
  timeoutMs?: number;
  browserProfileId?: string;
}

export interface BrowserSession {
  browser?: Browser;
  context: BrowserContext;
  page: Page;
  sessionId: string;
  browserProfileId?: string;
  networkLogs: NetworkLogEntry[];
  consoleLogs: ConsoleLogEntry[];
  userActions: UserActionEntry[];
  agentId: string;
  createdAt: Date;
  traceDumpInterval?: NodeJS.Timeout;  // Periodic trace dump timer
}

export interface NetworkLogEntry {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  status?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
  resourceType?: string;
  size?: number;
  error?: string;
}

export interface ConsoleLogEntry {
  timestamp: number;
  type: string;
  text: string;
  location?: string;
  args: string[];
}

export interface UserActionEntry {
  timestamp: number;
  action: string;
  target?: string;
  value?: string;
  url?: string;
}

export interface BrowserNavigationResult {
  sessionId: string;
  url: string;
  title: string;
  success: boolean;
  error?: string;
  sessionPath?: string;
}

@injectable()
export class BrowserService {
  private sessions: Map<string, BrowserSession> = new Map();
  private storageManager: FileStorageManager;
  private defaultSessionId = 'default';

  // Memory management constants
  private static readonly MAX_TRACE_FILES = 50;        // Max trace files to keep
  private static readonly MAX_SCREENSHOT_FILES = 20;   // Max screenshots to keep
  private static readonly MAX_ACTION_FILES = 100;      // Max action files to keep
  private static readonly MAX_NETWORK_FILES = 200;     // Max network files to keep

  // Network logging constants
  private static readonly MAX_NETWORK_LOGS = 1000;
  private static readonly MAX_CONSOLE_LOGS = 1000;

  // Remote debugging configuration
  private static readonly REMOTE_DEBUG_PORT = 9222;
  private static nextAvailablePort = BrowserService.REMOTE_DEBUG_PORT;
  private sessionPorts: Map<string, number> = new Map();

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') private browserProfileService: BrowserProfileService
  ) {
    this.storageManager = storageManager;
    console.log('🔧 [BrowserService] Initialized with StorageManager integration');
  }

  /**
   * Generate a unique session ID
   */
  generateSessionId(): string {
    return `session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Get the next available debugging port
   */
  private getNextDebuggingPort(): number {
    const port = BrowserService.nextAvailablePort;
    BrowserService.nextAvailablePort++;
    return port;
  }

  /**
   * Get session folder path using StorageManager
   */
  private getSessionFolderPath(sessionId: string, agentId: string): string {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    const userData = this.storageManager.userDataPath;
    const baseDir = path.join(userData, 'browser-sessions', agentId, sessionId);
    return baseDir;
  }

  /**
   * Get Chrome executable path
   */
  private getChromePath(): string {
    const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

    if (!fs.existsSync(chromePath)) {
      throw new Error(`Chrome not found at ${chromePath}. Please install Google Chrome.`);
    }

    return chromePath;
  }

  /**
   * Check if domain is allowed based on security options
   */
  private isDomainAllowed(url: string, allowedOrigins?: string[]): boolean {
    if (!allowedOrigins || allowedOrigins.length === 0) {
      return true;
    }

    try {
      const requestUrl = new URL(url);
      const requestOrigin = `${requestUrl.protocol}//${requestUrl.hostname}${requestUrl.port ? ':' + requestUrl.port : ''}`;

      for (const allowedPattern of allowedOrigins) {
        if (allowedPattern.includes('*')) {
          const regexPattern = allowedPattern
            .replace(/\./g, '\\.')
            .replace(/\*/g, '.*');
          const regex = new RegExp(`^${regexPattern}$`);

          if (regex.test(requestOrigin) || regex.test(url)) {
            return true;
          }
        } else {
          if (requestOrigin === allowedPattern || url.startsWith(allowedPattern)) {
            return true;
          }
        }
      }

      return false;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Invalid URL for domain validation: ${url}`);
      return false;
    }
  }

  /**
   * Create or get existing browser session
   */
  async getOrCreateSession(
    sessionId: string = this.defaultSessionId,
    options: BrowserSecurityOptions = {},
    agentId: string
  ): Promise<BrowserSession> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    const existingSession = this.sessions.get(sessionId);
    if (existingSession) {
      // Update agentId if it's different from the requesting agent
      if (existingSession.agentId !== agentId) {
        console.log(`🔧 [BrowserService] Updating session ${sessionId} agentId: ${existingSession.agentId} → ${agentId}`);
        existingSession.agentId = agentId;
      }
      console.log(`🔗 [BrowserService] Reusing existing session: ${sessionId} (agent: ${agentId})`);
      return existingSession;
    }

    console.log(`🚀 [BrowserService] Creating new browser session: ${sessionId} (agent: ${agentId})`);

    const {
      headless = false,
      browserProfileId,
      timeoutMs = 30000
    } = options;

    // Get browser profile configuration
    let browserProfile = null;
    let allowedOrigins = options.allowedOrigins;

    if (browserProfileId) {
      try {
        browserProfile = await this.browserProfileService.getProfile(browserProfileId);
        if (browserProfile) {
          console.log(`🎯 [BrowserService] Using browser profile: ${browserProfile.name} (${browserProfileId})`);
          await this.browserProfileService.markProfileAsUsed(browserProfileId);
          // Override allowed origins from profile settings
          allowedOrigins = browserProfile.settings.securitySettings?.allowedOrigins || allowedOrigins;
        } else {
          console.warn(`⚠️ [BrowserService] Browser profile not found: ${browserProfileId}, using default settings`);
        }
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to load browser profile ${browserProfileId}: ${error}`);
      }
    }

    // Allocate debugging port
    const debuggingPort = this.getNextDebuggingPort();
    this.sessionPorts.set(sessionId, debuggingPort);

    // Prepare session profile directory (persistent if profile specified, temporary otherwise)
    const sessionProfilePath = await this.prepareSessionProfile(sessionId, agentId, browserProfileId);

    try {
      const chromePath = this.getChromePath();
      const commonArgs = [
        `--remote-debugging-port=${debuggingPort}`,
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ];

      let browser: Browser | undefined;
      let context: BrowserContext;
      let page: Page;

      // Always use persistent context for browser profiles (provides better session isolation)
      context = await chromium.launchPersistentContext(sessionProfilePath, {
        executablePath: chromePath,
        headless: headless,
        args: commonArgs,
        viewport: { width: 1280, height: 720 },
        timeout: timeoutMs,
        recordVideo: {
          dir: path.join(sessionProfilePath, 'recordings')
          // Size will match the viewport automatically
        }
      });
      page = context.pages()[0] || await context.newPage();

      // Create session object
      const session: BrowserSession = {
        browser,
        context,
        page,
        sessionId,
        browserProfileId,
        networkLogs: [],
        consoleLogs: [],
        userActions: [],
        agentId: agentId,
        createdAt: new Date()
      };

      // Store session
      this.sessions.set(sessionId, session);

      // Set up logging
      await this.setupConsoleLogging(session);

      // Start native Playwright tracing for comprehensive interaction capture
      await this.setupNativeTracing(session);

      // Periodic trace dumps disabled to prevent flickering and reduce CPU usage
      // Traces will be captured on-demand when browser_analyze tool is used
      console.log(`📋 [BrowserService] Session created with on-demand trace analysis mode`);

      // Set up domain blocking if configured
      if (options.allowedOrigins) {
        await this.setupNetworkBlocking(session, options.allowedOrigins);
      }

      console.log(`✅ [BrowserService] Browser session ready: ${sessionId} (port: ${debuggingPort})`);
      return session;

    } catch (error) {
      console.error(`❌ [BrowserService] Failed to create session: ${error}`);
      this.sessionPorts.delete(sessionId);
      throw error;
    }
  }

  /**
   * Navigate to a URL and return basic result
   */
  async navigateToUrl(
    sessionId: string,
    url: string,
    options: BrowserSecurityOptions = {},
    agentId: string
  ): Promise<BrowserNavigationResult> {
    try {
      const session = await this.getOrCreateSession(sessionId, options, agentId);

      // Sync to truly active page before navigating
      await this.syncToTrulyActivePage(session);

      console.log(`🌐 [BrowserService] Navigating to: ${url}`);

      await session.page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: options.timeoutMs || 30000
      });

      // Wait for page to stabilize
      await session.page.waitForTimeout(2000);

      const title = await session.page.title();
      const currentUrl = session.page.url();
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);

      // Create session folder if it doesn't exist
      await fs.promises.mkdir(sessionPath, { recursive: true });

      // Save basic page data including screenshot
      await this.saveBasicPageMetadata(session, sessionPath, url);

      // Save network logs and console logs to disk
      await this.saveSessionLogs(session, sessionPath);

      console.log(`✅ [BrowserService] Navigation completed: ${title}`);

      return {
        sessionId,
        url: currentUrl,
        title,
        success: true,
        sessionPath
      };

    } catch (error) {
      console.error(`❌ [BrowserService] Navigation failed: ${error}`);
      return {
        sessionId,
        url,
        title: '',
        success: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Save complete page capture with all assets and data
   */
  async saveFullPageCapture(sessionId: string, url?: string): Promise<string> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
    const captureUrl = url || session.page.url();

    // Move previous current logs to history if they exist
    await this.moveCurrentLogsToHistory(sessionPath, captureUrl);

    // Save current page data to session root for quick analysis
    await this.saveCurrentPageData(session, sessionPath, captureUrl);

    // Also create organized historical capture
    const capturePath = await this.createHistoricalCapture(sessionId, captureUrl, session.agentId);

    console.log(`✅ [BrowserService] Hybrid page capture completed: current logs in root, historical in ${path.basename(capturePath)}`);
    return capturePath;
  }

  /**
   * Save final trace data when session closes (stops tracing)
   */
  async saveTraceData(sessionId: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Ensure trace-data directory structure exists
      await fs.promises.mkdir(traceDataPath, { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'actions'), { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'network'), { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'screenshots'), { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'dom-snapshots'), { recursive: true });

      // Stop tracing and save final trace file
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
      const tempTracePath = path.join(traceDataPath, `trace-${timestamp}.zip`);

      await session.context.tracing.stop({ path: tempTracePath });

      // Extract trace data from zip and organize into folder structure
      await this.extractTraceZip(tempTracePath, traceDataPath);

      console.log(`🎬 [BrowserService] Final trace data saved and extracted: ${tempTracePath}`);
      return traceDataPath;

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save trace data:`, error);
      return null;
    }
  }

  /**
   * Trigger an on-demand trace dump for analysis (called by browser_analyze tool)
   */
  async triggerAnalysisTraceDump(sessionId: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found for analysis trace dump: ${sessionId}`);
      return null;
    }

    try {
      console.log(`🔍 [BrowserService] Triggering analysis trace dump for session: ${sessionId}`);

      // Take trace dump (creates trace files)
      await this.takePeriodicTraceDump(sessionId);

      // Extract network data directly to session root for analysis
      console.log(`📋 [BrowserService] Extracting network request files for analysis...`);
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      await this.saveNetworkRequests(session, sessionPath);

      // Return the session path which contains network-requests folder
      return sessionPath;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Analysis trace dump failed for ${sessionId}:`, error);
      return null;
    }
  }

  /**
   * Take a trace snapshot without stopping tracing (for intermediate saves)
   */
  async takeTraceSnapshot(sessionId: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found for trace snapshot: ${sessionId}`);
      return null;
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Ensure trace-data directory exists
      await fs.promises.mkdir(traceDataPath, { recursive: true });

      // Take a snapshot without stopping tracing
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
      const snapshotPath = path.join(traceDataPath, `snapshot-${timestamp}.zip`);

      // Use chunk() to get a partial trace without stopping
      await session.context.tracing.stop({ path: snapshotPath });

      // Extract the trace data into organized folders
      await this.extractTraceZip(snapshotPath, traceDataPath);

      // Restart tracing immediately to continue recording
      await session.context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: true,
        title: `Session-${session.sessionId}-Agent-${session.agentId}-Continued`
      });

      console.log(`📸 [BrowserService] Trace snapshot taken and extracted: ${snapshotPath}`);
      return snapshotPath;

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to take trace snapshot:`, error);
      return null;
    }
  }

  /**
   * Extract Playwright trace zip file into organized folder structure
   */
  private async extractTraceZip(zipPath: string, targetDir: string): Promise<void> {
    try {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(zipPath);

      // Create timestamp for this extraction
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];

      // Extract all files to a temporary directory first
      const tempExtractDir = path.join(targetDir, `temp-${timestamp}`);
      zip.extractAllTo(tempExtractDir, true);

      console.log(`📂 [BrowserService] Extracted trace to temp dir: ${tempExtractDir}`);

      // List what we extracted to debug
      try {
        const extractedFiles = await fs.promises.readdir(tempExtractDir);
        console.log(`📂 [BrowserService] Extracted files:`, extractedFiles);
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Could not list extracted files:`, error);
      }

      // Organize extracted files into proper structure
      await this.organizeTraceFiles(tempExtractDir, targetDir, timestamp);

      // Clean up temporary directory
      await fs.promises.rm(tempExtractDir, { recursive: true, force: true });

      console.log(`📂 [BrowserService] Trace data extracted and organized`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to extract trace zip:`, error);
    }
  }

  /**
   * Organize extracted trace files into LLM-friendly folder structure
   */
  private async organizeTraceFiles(sourceDir: string, targetDir: string, timestamp: string): Promise<void> {
    try {
      // First, let's see what files we have in the extracted directory
      const allFiles = await fs.promises.readdir(sourceDir);
      console.log(`📂 [BrowserService] All extracted files:`, allFiles);

      // Look for trace.json or other common Playwright trace files
      const traceJsonPath = path.join(sourceDir, 'trace.json');
      const traceNetworkPath = path.join(sourceDir, 'trace.network');

      if (await this.fileExists(traceJsonPath)) {
        console.log(`📂 [BrowserService] Found trace.json, parsing...`);
        const traceData = JSON.parse(await fs.promises.readFile(traceJsonPath, 'utf-8'));
        console.log(`📂 [BrowserService] Trace data keys:`, Object.keys(traceData));

        // Extract actions from trace data
        if (traceData.actions) {
          console.log(`📂 [BrowserService] Found ${traceData.actions.length} actions`);
          await this.extractActions(traceData.actions, targetDir, timestamp);
        }

        // Extract network data
        if (traceData.network) {
          console.log(`📂 [BrowserService] Found ${traceData.network.length} network entries`);
          await this.extractNetworkData(traceData.network, targetDir, timestamp);
        }
      } else {
        console.log(`📂 [BrowserService] No trace.json found, checking for other formats...`);
      }

      // Always try to copy screenshots and resources regardless of trace.json
      await this.organizeScreenshots(sourceDir, targetDir, timestamp);
      await this.organizeDomSnapshots(sourceDir, targetDir, timestamp);
      await this.organizeResources(sourceDir, targetDir, timestamp);

      // Apply memory management limits
      await this.cleanupOldTraceFiles(targetDir);

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize trace files:`, error);
    }
  }

  /**
   * Extract and save action data from trace
   */
  private async extractActions(actions: any[], targetDir: string, timestamp: string): Promise<void> {
    const actionsDir = path.join(targetDir, 'actions');
    await fs.promises.mkdir(actionsDir, { recursive: true });

    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const actionFile = path.join(actionsDir, `${String(i + 1).padStart(3, '0')}-${timestamp}-${action.type || 'unknown'}.json`);
      await fs.promises.writeFile(actionFile, JSON.stringify(action, null, 2), 'utf-8');
    }
  }

  /**
   * Extract and save network data from trace
   */
  private async extractNetworkData(network: any[], targetDir: string, timestamp: string): Promise<void> {
    const networkDir = path.join(targetDir, 'network');
    await fs.promises.mkdir(networkDir, { recursive: true });

    for (let i = 0; i < network.length; i++) {
      const request = network[i];
      const networkFile = path.join(networkDir, `${String(i + 1).padStart(3, '0')}-${timestamp}-${request.method || 'unknown'}.json`);
      await fs.promises.writeFile(networkFile, JSON.stringify(request, null, 2), 'utf-8');
    }
  }

  /**
   * Organize screenshot files
   */
  private async organizeScreenshots(sourceDir: string, targetDir: string, timestamp: string): Promise<void> {
    const screenshotsDir = path.join(targetDir, 'screenshots');
    await fs.promises.mkdir(screenshotsDir, { recursive: true });

    try {
      const files = await fs.promises.readdir(sourceDir);
      const screenshots = files.filter(file =>
        file.endsWith('.png') ||
        file.endsWith('.jpg') ||
        file.endsWith('.jpeg') ||
        file.includes('screenshot') ||
        file.includes('snapshot')
      );

      console.log(`📸 [BrowserService] Found ${screenshots.length} screenshots:`, screenshots);

      for (let i = 0; i < screenshots.length; i++) {
        const screenshot = screenshots[i];
        const sourcePath = path.join(sourceDir, screenshot);
        const targetPath = path.join(screenshotsDir, `${String(i + 1).padStart(3, '0')}-${timestamp}-${screenshot}`);
        await fs.promises.copyFile(sourcePath, targetPath);
        console.log(`📸 [BrowserService] Copied screenshot: ${screenshot} → ${path.basename(targetPath)}`);
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize screenshots:`, error);
    }
  }

  /**
   * Organize DOM snapshot files
   */
  private async organizeDomSnapshots(sourceDir: string, targetDir: string, timestamp: string): Promise<void> {
    const snapshotsDir = path.join(targetDir, 'dom-snapshots');
    await fs.promises.mkdir(snapshotsDir, { recursive: true });

    try {
      const files = await fs.promises.readdir(sourceDir);
      const htmlFiles = files.filter(file => file.endsWith('.html'));

      for (let i = 0; i < htmlFiles.length; i++) {
        const htmlFile = htmlFiles[i];
        const sourcePath = path.join(sourceDir, htmlFile);
        const targetPath = path.join(snapshotsDir, `${String(i + 1).padStart(3, '0')}-${timestamp}-${htmlFile}`);
        await fs.promises.copyFile(sourcePath, targetPath);
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize DOM snapshots:`, error);
    }
  }

  /**
   * Organize other resource files (CSS, JS, etc.)
   */
  private async organizeResources(sourceDir: string, targetDir: string, timestamp: string): Promise<void> {
    const resourcesDir = path.join(targetDir, 'resources');
    await fs.promises.mkdir(resourcesDir, { recursive: true });

    try {
      const files = await fs.promises.readdir(sourceDir);
      const resources = files.filter(file =>
        file.endsWith('.css') ||
        file.endsWith('.js') ||
        file.endsWith('.json') ||
        file.endsWith('.xml') ||
        file.endsWith('.txt') ||
        (file.includes('resource') && !file.endsWith('.zip'))
      );

      console.log(`📦 [BrowserService] Found ${resources.length} resources:`, resources);

      for (let i = 0; i < resources.length; i++) {
        const resource = resources[i];
        const sourcePath = path.join(sourceDir, resource);

        try {
          // Check if source is a regular file before copying
          const stat = await fs.promises.stat(sourcePath);
          if (stat.isFile()) {
            const targetPath = path.join(resourcesDir, `${String(i + 1).padStart(3, '0')}-${timestamp}-${resource}`);
            await fs.promises.copyFile(sourcePath, targetPath);
            console.log(`📦 [BrowserService] Copied resource: ${resource} → ${path.basename(targetPath)}`);
          } else if (stat.isSocket()) {
            console.log(`📦 [BrowserService] Skipping socket file: ${resource}`);
          } else if (stat.isDirectory()) {
            console.log(`📦 [BrowserService] Skipping directory: ${resource}`);
          } else {
            console.log(`📦 [BrowserService] Skipping non-regular file: ${resource}`);
          }
        } catch (error) {
          console.warn(`⚠️ [BrowserService] Failed to copy resource ${resource}:`, error);
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize resources:`, error);
    }
  }

  /**
   * Clean up old trace files to manage memory usage
   */
  private async cleanupOldTraceFiles(targetDir: string): Promise<void> {
    try {
      // Clean up old ZIP files
      const zipFiles = await this.getFilesByPattern(targetDir, /\.(zip)$/);
      if (zipFiles.length > BrowserService.MAX_TRACE_FILES) {
        const filesToDelete = zipFiles
          .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
          .slice(0, zipFiles.length - BrowserService.MAX_TRACE_FILES);

        for (const file of filesToDelete) {
          await fs.promises.unlink(file.path);
          console.log(`🗑️ [BrowserService] Cleaned up old trace file: ${path.basename(file.path)}`);
        }
      }

      // Clean up old screenshots
      const screenshotsDir = path.join(targetDir, 'screenshots');
      if (await this.fileExists(screenshotsDir)) {
        const screenshots = await this.getFilesByPattern(screenshotsDir, /\.(png|jpg|jpeg)$/);
        if (screenshots.length > BrowserService.MAX_SCREENSHOT_FILES) {
          const filesToDelete = screenshots
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, screenshots.length - BrowserService.MAX_SCREENSHOT_FILES);

          for (const file of filesToDelete) {
            await fs.promises.unlink(file.path);
            console.log(`🗑️ [BrowserService] Cleaned up old screenshot: ${path.basename(file.path)}`);
          }
        }
      }

      // Clean up old action files
      const actionsDir = path.join(targetDir, 'actions');
      if (await this.fileExists(actionsDir)) {
        const actionFiles = await this.getFilesByPattern(actionsDir, /\.json$/);
        if (actionFiles.length > BrowserService.MAX_ACTION_FILES) {
          const filesToDelete = actionFiles
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, actionFiles.length - BrowserService.MAX_ACTION_FILES);

          for (const file of filesToDelete) {
            await fs.promises.unlink(file.path);
            console.log(`🗑️ [BrowserService] Cleaned up old action file: ${path.basename(file.path)}`);
          }
        }
      }

      // Clean up old network files
      const networkDir = path.join(targetDir, 'network');
      if (await this.fileExists(networkDir)) {
        const networkFiles = await this.getFilesByPattern(networkDir, /\.json$/);
        if (networkFiles.length > BrowserService.MAX_NETWORK_FILES) {
          const filesToDelete = networkFiles
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, networkFiles.length - BrowserService.MAX_NETWORK_FILES);

          for (const file of filesToDelete) {
            await fs.promises.unlink(file.path);
            console.log(`🗑️ [BrowserService] Cleaned up old network file: ${path.basename(file.path)}`);
          }
        }
      }

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to cleanup old trace files:`, error);
    }
  }

  /**
   * Get files matching a pattern with their modification times
   */
  private async getFilesByPattern(dir: string, pattern: RegExp): Promise<{path: string, mtime: Date}[]> {
    try {
      const files = await fs.promises.readdir(dir);
      const matchedFiles = [];

      for (const file of files) {
        if (pattern.test(file)) {
          const filePath = path.join(dir, file);
          const stats = await fs.promises.stat(filePath);
          matchedFiles.push({ path: filePath, mtime: stats.mtime });
        }
      }

      return matchedFiles;
    } catch (error) {
      return [];
    }
  }

  /**
   * Check if file exists
   */
  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.promises.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Create capture folder with timestamp and URL info
   */
  private async createCaptureFolder(sessionId: string, url: string, agentId: string): Promise<string> {
    const sessionPath = this.getSessionFolderPath(sessionId, agentId);
    const captureNumber = this.getCaptureNumber(sessionPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
    const sanitizedUrl = this.sanitizeUrlForFilename(url);

    const captureFolderName = `${captureNumber}-${timestamp}-${sanitizedUrl}`;
    const capturePath = path.join(sessionPath, 'history', captureFolderName);

    // Ensure all necessary directories exist
    await fs.promises.mkdir(capturePath, { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'network-requests'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'styles'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'scripts'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'images'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'resources'), { recursive: true });

    return capturePath;
  }

  /**
   * Get capture number for sequential naming
   */
  private getCaptureNumber(sessionPath: string): string {
    const historyPath = path.join(sessionPath, 'history');
    if (!fs.existsSync(historyPath)) {
      return '001';
    }

    const captures = fs.readdirSync(historyPath)
      .filter(name => name.match(/^\d{3}-/))
      .sort();

    if (captures.length === 0) {
      return '001';
    }

    const lastNumber = parseInt(captures[captures.length - 1].substring(0, 3));
    return String(lastNumber + 1).padStart(3, '0');
  }

  /**
   * Get folder structure description for browser captures analysis
   * Returns a mapping of folder/file paths to their descriptions
   */
  getCapturesFolderStructureDescription(): Record<string, string> {
    return {
      'history/': 'Root history directory containing all page visit captures',
      'history/{number}-{timestamp}-{domain}/': 'Individual page capture folder with sequential number, timestamp, and domain',
      'history/{capture}/network-requests/': 'Directory containing individual HTTP request/response files',
      'history/{capture}/network-requests/{number}-{method}-{url}.txt': 'Individual network request file with complete REQUEST and RESPONSE sections plus metadata',
      'history/{capture}/index.html': 'Complete HTML content of the captured page',
      'history/{capture}/page-metadata.json': 'Page metadata including title, URL, timestamp, and viewport info',
      'history/{capture}/console-logs.json': 'JavaScript console logs and errors from the page',
      'history/{capture}/external-asset-references.json': 'References to external assets and resources',
      'history/{capture}/styles/': 'CSS files and stylesheets extracted from the page',
      'history/{capture}/scripts/': 'JavaScript files extracted from the page',
      'history/{capture}/images/': 'Image files referenced or embedded in the page',
      'history/{capture}/resources/': 'Other resources like fonts, manifests, etc.'
    };
  }

  /**
   * Sanitize URL for filename with length limits and hash uniqueness
   */
  private sanitizeUrlForFilename(url: string): string {
    try {
      const urlObj = new URL(url);
      let filename = urlObj.hostname;
      if (urlObj.pathname && urlObj.pathname !== '/') {
        filename += urlObj.pathname.replace(/\//g, '-');
      }

      // Add query parameters for uniqueness but truncate if too long
      if (urlObj.search) {
        filename += urlObj.search.replace(/[^a-zA-Z0-9.-]/g, '-');
      }

      // Sanitize the filename
      filename = filename.replace(/[^a-zA-Z0-9.-]/g, '');

      // Truncate if too long and add hash for uniqueness
      const maxLength = 100; // Conservative limit for most filesystems
      if (filename.length > maxLength) {
        // Create a hash of the original URL for uniqueness
        const hash = Math.abs(this.hashCode(url)).toString(36);
        const truncated = filename.substring(0, maxLength - hash.length - 1);
        filename = `${truncated}-${hash}`;
      }

      return filename;
    } catch {
      // Fallback for invalid URLs
      let sanitized = url.replace(/[^a-zA-Z0-9.-]/g, '');
      const maxLength = 100;
      if (sanitized.length > maxLength) {
        const hash = Math.abs(this.hashCode(url)).toString(36);
        const truncated = sanitized.substring(0, maxLength - hash.length - 1);
        sanitized = `${truncated}-${hash}`;
      }
      return sanitized;
    }
  }

  private hashCode(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return hash;
  }

  /**
   * Save network requests from Playwright trace to organized files
   */
  private async saveNetworkRequests(session: BrowserSession, capturePath: string): Promise<void> {
    const networkPath = path.join(capturePath, 'network-requests');
    await fs.promises.mkdir(networkPath, { recursive: true });

    try {
      // Extract network data from the most recent trace file
      await this.extractNetworkFromTrace(session, networkPath);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Network extraction error:`, error);

      // Fallback: create info file explaining the situation
      const infoContent = [
        '=== NETWORK DATA CAPTURE ===',
        '',
        'Network requests are captured via Playwright\'s native tracing system.',
        'Extraction failed - raw trace data contains the network information.',
        '',
        'Error: ' + (error instanceof Error ? error.message : String(error)),
        'Timestamp: ' + new Date().toISOString(),
        '',
        'Raw trace files in session folder contain complete network data.',
        'Use Playwright CLI for manual extraction: npx playwright show-trace <trace-file>'
      ].join('\n');

      await fs.promises.writeFile(
        path.join(networkPath, '_extraction_failed.txt'),
        infoContent,
        'utf-8'
      );
    }
  }

  /**
   * Extract network requests from trace data and create organized files
   */
  private async extractNetworkFromTrace(session: BrowserSession, networkPath: string): Promise<void> {
    try {
      console.log(`📄 [BrowserService] Extracting network data from trace files for session ${session.sessionId}`);

      // Find the most recent trace file with retry logic
      const sessionPath = this.getSessionFolderPath(session.sessionId, session.agentId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Wait for trace files to be available (up to 10 seconds)
      let zipFiles: string[] = [];
      let attempts = 0;
      const maxAttempts = 20; // 10 seconds total (500ms * 20)

      while (zipFiles.length === 0 && attempts < maxAttempts) {
        try {
          const traceFiles = await fs.promises.readdir(traceDataPath);
          zipFiles = traceFiles.filter(f => f.endsWith('.zip')).sort().reverse();

          if (zipFiles.length === 0) {
            console.log(`📄 [BrowserService] Waiting for trace files... attempt ${attempts + 1}/${maxAttempts}`);
            await new Promise(resolve => setTimeout(resolve, 500));
            attempts++;
          }
        } catch (error) {
          if (attempts === 0) {
            console.log(`📄 [BrowserService] Trace directory not yet available, waiting...`);
          }
          await new Promise(resolve => setTimeout(resolve, 500));
          attempts++;
        }
      }

      if (zipFiles.length === 0) {
        throw new Error(`No trace files found after ${attempts} attempts over ${attempts * 500}ms`);
      }

      const latestTraceFile = path.join(traceDataPath, zipFiles[0]);
      console.log(`📄 [BrowserService] Extracting from trace file: ${zipFiles[0]}`);

      // Extract trace.network from the zip file
      const { exec } = require('child_process');
      const { promisify } = require('util');
      const execAsync = promisify(exec);

      const tempDir = path.join(traceDataPath, 'temp-extract');
      await fs.promises.mkdir(tempDir, { recursive: true });

      try {
        // Extract just the trace.network file
        await execAsync(`unzip -j "${latestTraceFile}" trace.network -d "${tempDir}"`);

        const networkTraceFile = path.join(tempDir, 'trace.network');
        const exists = await fs.promises.access(networkTraceFile).then(() => true).catch(() => false);

        if (!exists) {
          throw new Error('trace.network file not found in trace archive');
        }

        // Parse the network trace file
        await this.parseNetworkTraceFile(networkTraceFile, networkPath);

        // Clean up temp directory
        await fs.promises.rm(tempDir, { recursive: true });

        // Clean up trace-data folder after successful extraction
        console.log(`🗑️ [BrowserService] Cleaning up trace-data folder after extraction`);
        await fs.promises.rm(traceDataPath, { recursive: true });

      } catch (error) {
        // Clean up temp directory on error
        await fs.promises.rm(tempDir, { recursive: true }).catch(() => {});
        throw error;
      }

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to extract network data from trace:`, error);

      // Fallback: create summary file
      const summaryContent = {
        note: "Network extraction failed - data available in trace files",
        sessionId: session.sessionId,
        timestamp: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
        fallback: "Use Playwright CLI to extract: npx playwright show-trace <trace-file>"
      };

      await fs.promises.writeFile(
        path.join(networkPath, '_extraction_failed.json'),
        JSON.stringify(summaryContent, null, 2),
        'utf-8'
      );
    }
  }

  /**
   * Parse network trace file and create individual request files
   */
  private async parseNetworkTraceFile(networkTraceFile: string, networkPath: string): Promise<void> {
    const requestsSummary: any[] = [];
    let requestIndex = 1;

    try {
      // Read the trace file line by line (each line is a JSON object)
      const traceContent = await fs.promises.readFile(networkTraceFile, 'utf-8');
      const lines = traceContent.trim().split('\n');

      console.log(`📄 [BrowserService] Processing ${lines.length} network trace entries`);

      for (const line of lines) {
        if (!line.trim()) continue;

        try {
          const entry = JSON.parse(line);

          // We're only interested in resource-snapshot entries
          if (entry.type === 'resource-snapshot' && entry.snapshot) {
            const snapshot = entry.snapshot;
            const request = snapshot.request;
            const response = snapshot.response;

            if (!request || !request.url) continue;

            // Create filename
            const url = new URL(request.url);
            const hostname = url.hostname.replace(/\./g, '-');
            const pathname = url.pathname.replace(/[^a-zA-Z0-9]/g, '-').substring(0, 50);
            const filename = `${String(requestIndex).padStart(3, '0')}-${request.method}-${hostname}${pathname}.txt`;
            const filePath = path.join(networkPath, filename);

            // Create request/response content
            const content = [
              `=== REQUEST ===`,
              `URL: ${request.url}`,
              `Method: ${request.method}`,
              `Resource Type: ${snapshot.resourceType || 'unknown'}`,
              `Timestamp: ${snapshot.startedDateTime}`,
              ``,
              `--- Request Headers ---`,
              JSON.stringify(this.formatHeaders(request.headers), null, 2),
              ``,
              `--- Request Body ---`,
              request.postData || '(no body)',
              ``,
              `=== RESPONSE ===`,
              `Status: ${response?.status || 'unknown'}`,
              response?.statusText ? `Status Text: ${response.statusText}` : '',
              ``,
              `--- Response Headers ---`,
              response?.headers ? JSON.stringify(this.formatHeaders(response.headers), null, 2) : '(no headers)',
              ``,
              `--- Response Body ---`,
              response?.content?.text || '(no body)',
              ``,
              `--- Metadata ---`,
              `Size: ${response?.bodySize || 'unknown'} bytes`,
              `Content Type: ${response?.content?.mimeType || 'unknown'}`,
              `Timing: ${JSON.stringify(snapshot.timings || {}, null, 2)}`,
              `ID: ${entry.snapshot._frameref || 'unknown'}`
            ].filter(line => line !== '').join('\n');

            await fs.promises.writeFile(filePath, content, 'utf-8');

            // Add to summary
            requestsSummary.push({
              sequence: requestIndex,
              filename,
              url: request.url,
              method: request.method,
              status: response?.status,
              resourceType: snapshot.resourceType,
              timestamp: snapshot.startedDateTime,
              size: response?.bodySize
            });

            requestIndex++;
          }
        } catch (parseError) {
          console.warn(`⚠️ [BrowserService] Failed to parse trace entry:`, parseError);
          continue;
        }
      }

      // Create summary file
      const summaryPath = path.join(networkPath, 'requests-summary.json');
      await fs.promises.writeFile(
        summaryPath,
        JSON.stringify(requestsSummary, null, 2),
        'utf-8'
      );

      console.log(`✅ [BrowserService] Extracted ${requestIndex - 1} network requests to ${networkPath}`);

    } catch (error) {
      console.error(`❌ [BrowserService] Failed to parse network trace file:`, error);
      throw error;
    }
  }

  /**
   * Format headers array to object for better readability
   */
  private formatHeaders(headers: any[]): Record<string, string> {
    if (!Array.isArray(headers)) return {};

    const formatted: Record<string, string> = {};
    for (const header of headers) {
      if (header.name && header.value !== undefined) {
        formatted[header.name] = header.value;
      }
    }
    return formatted;
  }

  /**
   * Save console logs
   */
  private async saveConsoleLogs(session: BrowserSession, capturePath: string): Promise<void> {
    const consoleLogs = session.consoleLogs.map(log => ({
      timestamp: new Date(log.timestamp).toISOString(),
      type: log.type,
      text: log.text,
      location: log.location,
      args: log.args
    }));

    await fs.promises.writeFile(
      path.join(capturePath, 'console-logs.json'),
      JSON.stringify(consoleLogs, null, 2),
      'utf-8'
    );
  }

  /**
   * Save page metadata
   */
  private async savePageMetadata(session: BrowserSession, capturePath: string, url: string): Promise<void> {
    try {
      const title = await session.page.title();
      const currentUrl = session.page.url();

      const metadata = {
        originalUrl: url,
        finalUrl: currentUrl,
        title,
        captureTime: new Date().toISOString(),
        sessionId: session.sessionId,
        networkRequestsCount: 'captured_via_tracing',
        consoleLogsCount: session.consoleLogs.length
      };

      await fs.promises.writeFile(
        path.join(capturePath, 'page-metadata.json'),
        JSON.stringify(metadata, null, 2),
        'utf-8'
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save metadata:`, error);
    }
  }


  /**
   * Save page assets (HTML, CSS, JS, etc.) without downloading external files
   */
  private async savePageAssets(session: BrowserSession, capturePath: string): Promise<void> {
    try {
      // Save current HTML
      const html = await session.page.content();
      await fs.promises.writeFile(path.join(capturePath, 'index.html'), html, 'utf-8');

      // Extract and save inline styles only (no external CSS downloads)
      const inlineStyles = await session.page.$$eval('style', styles =>
        styles.map((style: any, index: number) => ({ content: style.innerHTML, index }))
      );

      console.log(`📄 [BrowserService] Found ${inlineStyles.length} inline styles to capture`);

      for (const style of inlineStyles) {
        const filename = `inline-${String(style.index + 1).padStart(2, '0')}.css`;
        await fs.promises.writeFile(path.join(capturePath, 'styles', filename), style.content, 'utf-8');
      }

      // Extract and save inline scripts only (no external JS downloads)
      const inlineScripts = await session.page.$$eval('script:not([src])', scripts =>
        scripts.map((script: any, index: number) => ({ content: script.innerHTML, index }))
      );

      console.log(`📄 [BrowserService] Found ${inlineScripts.length} inline scripts to capture`);

      for (const script of inlineScripts) {
        const filename = `inline-${String(script.index + 1).padStart(2, '0')}.js`;
        await fs.promises.writeFile(path.join(capturePath, 'scripts', filename), script.content, 'utf-8');
      }

      // Save references to external assets without downloading them
      await this.saveAssetReferences(session, capturePath);

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Asset capture had issues:`, error);
    }
  }

  /**
   * Save references to external assets without downloading them
   */
  private async saveAssetReferences(session: BrowserSession, capturePath: string): Promise<void> {
    try {
      // Get references to external CSS files
      const cssLinks = await session.page.$$eval('link[rel="stylesheet"]', links =>
        links.map((link: any) => ({ href: link.href, media: link.media || 'all' }))
      );

      // Get references to external JavaScript files
      const scriptSrcs = await session.page.$$eval('script[src]', scripts =>
        scripts.map((script: any) => script.src).filter(Boolean)
      );

      // Get references to images
      const imageSrcs = await session.page.$$eval('img', imgs =>
        imgs.map((img: any) => ({
          src: img.src,
          alt: img.alt || '',
          width: img.width || 0,
          height: img.height || 0
        })).filter(img => img.src && !img.src.startsWith('data:'))
      );

      // Save references as JSON files
      const references = {
        cssFiles: cssLinks,
        jsFiles: scriptSrcs,
        images: imageSrcs,
        captureTime: new Date().toISOString(),
        note: "External asset references only. Files not downloaded to prevent browser instability."
      };

      await fs.promises.writeFile(
        path.join(capturePath, 'external-asset-references.json'),
        JSON.stringify(references, null, 2),
        'utf-8'
      );

      console.log(`📄 [BrowserService] Saved references to ${cssLinks.length} CSS files, ${scriptSrcs.length} JS files, and ${imageSrcs.length} images`);

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Asset reference extraction had issues:`, error);
    }
  }

  /**
   * Update session history
   */
  private async updateSessionHistory(sessionPath: string, url: string, capturePath: string): Promise<void> {
    const historyFile = path.join(sessionPath, 'session-history.json');
    let history: any = { visits: [], startTime: new Date().toISOString() };

    if (fs.existsSync(historyFile)) {
      try {
        history = JSON.parse(await fs.promises.readFile(historyFile, 'utf-8'));
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to read session history:`, error);
      }
    }

    history.visits.push({
      url,
      timestamp: new Date().toISOString(),
      capturePath: path.basename(capturePath)
    });

    await fs.promises.writeFile(historyFile, JSON.stringify(history, null, 2), 'utf-8');
  }

  /**
   * Generate Claude analysis guide
   */
  private async generateClaudeAnalysisGuide(sessionPath: string): Promise<void> {
    const claudeMdPath = path.join(sessionPath, 'claude.md');

    // Only generate if it doesn't exist (first capture in session)
    if (fs.existsSync(claudeMdPath)) {
      return;
    }

    const guide = `# Browser Session Analysis Guide

## Overview
This folder contains a complete capture of browser session activity including all page assets, network requests, and console logs.

## Folder Structure

### history/
Each subfolder represents a page navigation with timestamp and URL:
- \`index.html\` - Complete rendered HTML of the page
- \`network-requests/\` - Individual files for each HTTP request/response
- \`console-logs.json\` - Browser console output for this page
- \`styles/\` - Inline CSS styles from the page
- \`scripts/\` - Inline JavaScript code from the page
- \`external-asset-references.json\` - References to external assets (not downloaded)
- \`page-metadata.json\` - Page information and capture stats

### session-history.json
Timeline of all page navigations in this session with timestamps.

## Analysis Priorities

### 1. User Journey Analysis
- Check \`session-history.json\` for navigation timeline
- Compare page captures to understand user flow
- Look for patterns in page transitions

### 2. Network Activity Investigation
- Search \`network-requests/\` folders for specific API calls
- Check \`requests-summary.json\` files for quick overview
- Look for authentication flows, data submissions

### 3. Content and Functionality Analysis
- Examine \`index.html\` files for page structure
- Review \`scripts/\` for client-side functionality
- Check \`external-asset-references.json\` for dependencies

### 4. Debugging and Issues
- Review \`console-logs.json\` for errors and warnings
- Look for failed network requests in network logs
- Check for JavaScript errors or performance issues

## Search Tips

Use Claude Code's search tools to find specific information:
- \`grep -r "api/login" network-requests/\` - Find login API calls
- \`grep -r "error" */console-logs.json\` - Find console errors
- \`find . -name "*.html" -exec grep "keyword" {} +\` - Search page content

## Common Analysis Tasks

1. **Authentication Flow**: Look for login forms, auth tokens in network requests
2. **API Usage**: Search network requests for REST endpoints and GraphQL queries
3. **Error Investigation**: Check console logs and failed network requests
4. **Performance Analysis**: Review request timings and resource sizes
5. **Content Changes**: Compare HTML across different captures

Remember: This data persists until the browser session is closed. Use it to understand the complete context of the user's browsing activity.
`;

    await fs.promises.writeFile(claudeMdPath, guide, 'utf-8');
  }

  /**
   * Prepare session profile directory
   */
  private async prepareSessionProfile(sessionId: string, agentId: string, browserProfileId?: string): Promise<string> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }

    // If a browser profile is specified, use its persistent data directory
    if (browserProfileId) {
      try {
        const profileDataPath = this.browserProfileService.getProfileDataDirectory(browserProfileId);
        const browserProfilePath = path.join(profileDataPath, 'browser-data');
        await fs.promises.mkdir(browserProfilePath, { recursive: true });
        console.log(`🔄 [BrowserService] Using persistent profile directory: ${browserProfilePath}`);
        return browserProfilePath;
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to use browser profile directory, falling back to temporary: ${error}`);
      }
    }

    // Fallback to temporary session-specific profile (no persistence)
    const baseDir = path.join(os.tmpdir(), 'browser-sessions', agentId, sessionId);
    const sessionProfilePath = path.join(baseDir, 'profile');
    await fs.promises.mkdir(sessionProfilePath, { recursive: true });
    console.log(`🔄 [BrowserService] Using temporary profile directory: ${sessionProfilePath}`);
    return sessionProfilePath;
  }


  /**
   * Set up console logging for the session
   */
  private async setupConsoleLogging(session: BrowserSession): Promise<void> {
    session.page.on('console', (msg) => {
      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: msg.type(),
        text: msg.text(),
        location: msg.location()?.url || undefined,
        args: msg.args().map(arg => arg.toString())
      };

      session.consoleLogs.push(logEntry);

      // Maintain circular buffer
      if (session.consoleLogs.length > BrowserService.MAX_CONSOLE_LOGS) {
        session.consoleLogs.shift();
      }
    });
  }

  /**
   * Set up native Playwright tracing for comprehensive interaction capture
   */
  private async setupNativeTracing(session: BrowserSession): Promise<void> {
    try {
      // Start comprehensive tracing
      await session.context.tracing.start({
        screenshots: true,    // Screenshot at each action
        snapshots: true,      // DOM state at each step
        sources: true,        // Include source code context
        title: `Session-${session.sessionId}-Agent-${session.agentId}`
      });

      console.log(`🎬 [BrowserService] Native tracing started for session: ${session.sessionId}`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to start native tracing:`, error);
    }
  }

  /**
   * Start periodic trace dumps every 5 seconds for real-time analysis
   */
  private async startPeriodicTraceDumps(session: BrowserSession): Promise<void> {
    try {
      const DUMP_INTERVAL_MS = 5000; // 5 seconds

      // Clear any existing interval
      if (session.traceDumpInterval) {
        clearInterval(session.traceDumpInterval);
      }

      // Start periodic dumps
      session.traceDumpInterval = setInterval(async () => {
        try {
          console.log(`⏰ [BrowserService] Taking periodic trace dump for session: ${session.sessionId}`);
          await this.takePeriodicTraceDump(session.sessionId);
        } catch (error) {
          console.warn(`⚠️ [BrowserService] Periodic trace dump failed:`, error);
        }
      }, DUMP_INTERVAL_MS);

      console.log(`⏰ [BrowserService] Periodic trace dumps started for session: ${session.sessionId} (every ${DUMP_INTERVAL_MS}ms)`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to start periodic trace dumps:`, error);
    }
  }

  /**
   * Take a periodic trace dump (similar to snapshot but optimized for real-time use)
   */
  private async takePeriodicTraceDump(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return; // Session might have been closed
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Ensure trace-data directory exists
      await fs.promises.mkdir(traceDataPath, { recursive: true });

      // Take a snapshot without stopping tracing
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
      const dumpPath = path.join(traceDataPath, `periodic-${timestamp}.zip`);

      // Take an explicit screenshot first (before stopping tracing)
      const screenshotPath = await this.capturePeriodicScreenshot(sessionId, timestamp);

      // For on-demand analysis dumps, create a lightweight trace without extraction
      // This speeds up the process significantly since we don't need the full trace data
      try {
        await session.context.tracing.stopChunk({ path: dumpPath });
        console.log(`📝 [BrowserService] Trace chunk saved to: ${dumpPath} (${(await fs.promises.stat(dumpPath)).size} bytes)`);

        // Skip expensive trace extraction for analysis dumps - we'll use live network logs instead
        // This speeds up analysis significantly

        // Start a new chunk to continue recording without interruption
        await session.context.tracing.startChunk({
          title: `Session-${session.sessionId}-Agent-${session.agentId}-Analysis-${timestamp}`
        });
      } catch (chunkError) {
        // Fallback to stop/start if chunk method fails
        console.log(`📝 [BrowserService] Chunk method failed, using fallback stop/start:`, chunkError);

        await session.context.tracing.stop({ path: dumpPath });
        // Skip extraction here too for speed

        await session.context.tracing.start({
          screenshots: true,
          snapshots: true,
          sources: true,
          title: `Session-${session.sessionId}-Agent-${session.agentId}-Analysis-${timestamp}`
        });
      }

      // Save current network and console logs with screenshot info for immediate analysis
      await this.saveCurrentSessionLogs(session, screenshotPath);

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Periodic trace dump failed for ${sessionId}:`, error);
    }
  }

  /**
   * Capture a screenshot during periodic dumps
   */
  private async capturePeriodicScreenshot(sessionId: string, timestamp: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      const screenshotsDir = path.join(sessionPath, 'trace-data', 'screenshots');
      await fs.promises.mkdir(screenshotsDir, { recursive: true });

      const screenshotName = `periodic-${timestamp}.png`;
      const screenshotPath = path.join(screenshotsDir, screenshotName);

      // Capture screenshot
      await session.page.screenshot({
        path: screenshotPath,
        fullPage: false,  // Viewport only for faster capture
        type: 'png'
      });

      console.log(`📸 [BrowserService] Periodic screenshot captured: ${screenshotName}`);
      return screenshotPath;

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to capture periodic screenshot:`, error);
      return null;
    }
  }

  /**
   * Save current session logs immediately (for periodic dumps)
   */
  private async saveCurrentSessionLogs(session: BrowserSession, latestScreenshotPath?: string | null): Promise<void> {
    try {
      const sessionPath = this.getSessionFolderPath(session.sessionId, session.agentId);

      // Prepare file paths
      const networkLogsPath = path.join(sessionPath, 'network-logs.json');
      const consoleLogsPath = path.join(sessionPath, 'console-logs.json');
      const metadataPath = path.join(sessionPath, 'page-metadata.json');

      // Get current page metadata
      const title = await session.page.title();
      const currentUrl = session.page.url();
      const metadata = {
        sessionId: session.sessionId,
        agentId: session.agentId,
        title,
        url: currentUrl,
        timestamp: new Date().toISOString(),
        networkRequestsCount: 'captured_via_tracing',
        consoleLogsCount: session.consoleLogs.length,
        // Add screenshot hints for LLM
        latestScreenshot: latestScreenshotPath ? path.basename(latestScreenshotPath) : null,
        screenshotHint: latestScreenshotPath ?
          `The most recent screenshot is '${path.basename(latestScreenshotPath)}' in the trace-data/screenshots/ folder. This shows the current state of the page as of ${new Date().toISOString()}.` :
          null
      };

      // Write all files in parallel
      await Promise.all([
        fs.promises.writeFile(networkLogsPath, JSON.stringify([{note: "Network data captured via Playwright tracing"}], null, 2), 'utf-8'),
        fs.promises.writeFile(consoleLogsPath, JSON.stringify(session.consoleLogs, null, 2), 'utf-8'),
        fs.promises.writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8')
      ]);

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save current session logs:`, error);
    }
  }

  /**
   * Set up network blocking based on allowed origins
   */
  private async setupNetworkBlocking(session: BrowserSession, allowedOrigins: string[]): Promise<void> {
    await session.context.route('**/*', (route) => {
      const request = route.request();
      const url = request.url();

      if (this.isDomainAllowed(url, allowedOrigins)) {
        route.continue();
      } else {
        console.log(`🚫 [BrowserService] Blocked request to: ${new URL(url).hostname}`);
        route.abort();
      }
    });

    console.log(`🔒 [BrowserService] Network blocking active for session: ${session.sessionId}`);
  }

  /**
   * Get existing session
   */
  getSession(sessionId: string): BrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * List all active sessions
   */
  listSessions(): BrowserSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get sessions for a specific profile
   */
  async getSessionsForProfile(profileId: string): Promise<any[]> {
    // Filter sessions that are associated with this profile
    // Sessions created via browser profile launch include the profileId in their sessionId
    const profileSessions = Array.from(this.sessions.values())
      .filter(session => session.sessionId.startsWith(profileId))
      .map(session => ({
        sessionId: session.sessionId,
        agentId: session.agentId,
        browserProfileId: session.browserProfileId,
        createdAt: session.createdAt,
        currentUrl: session.page.url(),
        networkRequests: 'captured_via_tracing',
        consoleLogs: session.consoleLogs.length,
        isActive: true // All sessions in memory are active
      }));

    return profileSessions;
  }

  /**
   * Close a specific session
   */
  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found: ${sessionId}`);
      return;
    }

    try {
      // Clear periodic trace dump timer
      if (session.traceDumpInterval) {
        clearInterval(session.traceDumpInterval);
        session.traceDumpInterval = undefined;
      }

      // Save final trace data before closing context
      await this.saveTraceData(sessionId);

      if (session.browser) {
        await session.browser.close();
      } else {
        await session.context.close();
      }

      this.sessions.delete(sessionId);
      this.sessionPorts.delete(sessionId);

      console.log(`🔄 [BrowserService] Closed session: ${sessionId}`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Error closing session ${sessionId}: ${error}`);
    }
  }

  /**
   * Close all sessions
   */
  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map(id => this.closeSession(id)));

    // Reset port counter
    BrowserService.nextAvailablePort = BrowserService.REMOTE_DEBUG_PORT;
    console.log(`🔄 [BrowserService] All sessions closed, port counter reset`);
  }

  /**
   * Extract high-level page overview for analysis
   */
  async extractPageOverview(sessionId: string): Promise<any> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      const page = session.page;

      // Basic page information
      const title = await page.title();
      const url = page.url();
      const viewport = page.viewportSize();

      // Extract page structure
      const pageStructure = await page.evaluate(() => {
        const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map(h => ({
          tag: h.tagName.toLowerCase(),
          text: h.textContent?.trim().substring(0, 100) || '',
          id: h.id || undefined
        }));

        const links = Array.from(document.querySelectorAll('a[href]')).map(a => ({
          text: a.textContent?.trim().substring(0, 50) || '',
          href: (a as HTMLAnchorElement).href,
          internal: (a as HTMLAnchorElement).href.startsWith(window.location.origin)
        })).slice(0, 20); // Limit to first 20 links

        const forms = Array.from(document.querySelectorAll('form')).map(form => ({
          action: (form as HTMLFormElement).action || 'current page',
          method: (form as HTMLFormElement).method || 'get',
          inputs: Array.from(form.querySelectorAll('input, select, textarea')).map(input => ({
            type: (input as HTMLInputElement).type || 'text',
            name: (input as HTMLInputElement).name || '',
            placeholder: (input as HTMLInputElement).placeholder || ''
          }))
        }));

        const buttons = Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"]')).map(btn => ({
          text: btn.textContent?.trim().substring(0, 30) || '',
          type: (btn as HTMLButtonElement).type || 'button',
          id: btn.id || undefined,
          classes: Array.from(btn.classList)
        })).slice(0, 10); // Limit to first 10 buttons

        const images = Array.from(document.querySelectorAll('img')).map(img => ({
          src: (img as HTMLImageElement).src,
          alt: (img as HTMLImageElement).alt || '',
          width: (img as HTMLImageElement).width || 0,
          height: (img as HTMLImageElement).height || 0
        })).slice(0, 10); // Limit to first 10 images

        return {
          headings,
          links,
          forms,
          buttons,
          images,
          bodyText: document.body?.textContent?.trim().substring(0, 500) || ''
        };
      });

      // Get recent network activity
      const recentRequests = [{
        note: "Network requests captured via Playwright tracing",
        location: "See trace files in session folder"
      }];

      // Get recent console activity
      const recentConsole = session.consoleLogs.slice(-10).map(log => ({
        type: log.type,
        text: log.text.substring(0, 200),
        timestamp: new Date(log.timestamp).toISOString()
      }));

      return {
        page: {
          title,
          url,
          viewport
        },
        structure: pageStructure,
        activity: {
          networkRequests: recentRequests,
          consoleLogs: recentConsole
        },
        stats: {
          totalNetworkRequests: 'captured_via_tracing',
          totalConsoleLogs: session.consoleLogs.length,
          extractedAt: new Date().toISOString()
        }
      };

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to extract page overview: ${error}`);
      throw error;
    }
  }


  /**
   * Get clickable elements on the page
   */
  async getClickableElements(sessionId: string): Promise<any[]> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      const clickableElements = await session.page.evaluate(() => {
        const selectors = [
          'button',
          'a[href]',
          'input[type="button"]',
          'input[type="submit"]',
          '[onclick]',
          '[role="button"]',
          '.btn, .button',
          'select'
        ];

        const elements: any[] = [];

        selectors.forEach(selector => {
          document.querySelectorAll(selector).forEach((el, index) => {
            const rect = el.getBoundingClientRect();
            const isVisible = !!(rect.width && rect.height && (el as HTMLElement).offsetParent);

            if (isVisible && elements.length < 20) {
              elements.push({
                selector: selector,
                index,
                tagName: el.tagName.toLowerCase(),
                text: el.textContent?.trim().substring(0, 50) || '',
                id: el.id || undefined,
                className: el.className || undefined,
                href: (el as HTMLAnchorElement).href || undefined,
                type: (el as HTMLInputElement).type || undefined,
                position: {
                  x: Math.round(rect.x),
                  y: Math.round(rect.y),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height)
                }
              });
            }
          });
        });

        return elements.slice(0, 20); // Limit to 20 most relevant elements
      });

      return clickableElements;

    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to get clickable elements: ${error}`);
      return [];
    }
  }




  /**
   * Save basic page metadata including screenshot
   */
  private async saveBasicPageMetadata(session: BrowserSession, sessionPath: string, url: string): Promise<void> {
    try {
      const title = await session.page.title();
      const currentUrl = session.page.url();

      // Capture screenshot
      const screenshotPath = await this.captureScreenshot(session.sessionId, sessionPath);

      const metadata = {
        originalUrl: url,
        finalUrl: currentUrl,
        title,
        captureTime: new Date().toISOString(),
        sessionId: session.sessionId,
        networkRequestsCount: 'captured_via_tracing',
        consoleLogsCount: session.consoleLogs.length,
        screenshot: screenshotPath ? path.basename(screenshotPath) : undefined
      };

      await fs.promises.writeFile(
        path.join(sessionPath, 'page-metadata.json'),
        JSON.stringify(metadata, null, 2),
        'utf-8'
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save metadata:`, error);
    }
  }

  /**
   * Save network logs and console logs to disk for browser analysis
   */
  private async saveSessionLogs(session: BrowserSession, sessionPath: string): Promise<void> {
    try {
      // Save network logs
      const networkLogsPath = path.join(sessionPath, 'network-logs.json');
      await fs.promises.writeFile(
        networkLogsPath,
        JSON.stringify([{note: "Network data captured via Playwright tracing"}], null, 2),
        'utf-8'
      );

      // Save console logs
      const consoleLogsPath = path.join(sessionPath, 'console-logs.json');
      await fs.promises.writeFile(
        consoleLogsPath,
        JSON.stringify(session.consoleLogs, null, 2),
        'utf-8'
      );

      console.log(`📝 [BrowserService] Saved console logs (${session.consoleLogs.length}) to ${sessionPath}, network data captured via tracing`);
      console.log(`📝 [BrowserService] Session details: sessionId=${session.sessionId}, agentId=${session.agentId}`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save session logs:`, error);
    }
  }

  /**
   * Capture screenshot for a session and save to session folder
   */
  async captureScreenshot(sessionId: string, sessionPath?: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      const screenshotName = `screenshot.png`;
      const screenshotPath = path.join(
        sessionPath || this.getSessionFolderPath(sessionId, session.agentId),
        screenshotName
      );

      // Ensure directory exists
      await fs.promises.mkdir(path.dirname(screenshotPath), { recursive: true });

      // Capture visible viewport screenshot only
      await session.page.screenshot({
        path: screenshotPath,
        fullPage: false,
        type: 'png'
      });

      console.log(`📸 [BrowserService] Screenshot captured: ${screenshotName}`);
      return screenshotPath;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to capture screenshot: ${error}`);
      return null;
    }
  }

  /**
   * Capture and save screenshot in capture folder
   */
  private async captureAndSaveScreenshot(session: BrowserSession, capturePath: string): Promise<void> {
    try {
      const screenshotPath = path.join(capturePath, 'screenshot.png');

      await session.page.screenshot({
        path: screenshotPath,
        fullPage: true,
        type: 'png'
      });

      console.log(`📸 [BrowserService] Screenshot saved to capture folder: screenshot.png`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save screenshot to capture: ${error}`);
    }
  }

  /**
   * Click at specific coordinates
   */
  async clickAtCoordinates(sessionId: string, x: number, y: number): Promise<any> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      // Sync to truly active page before clicking
      await this.syncToTrulyActivePage(session);

      console.log(`🖱️ [BrowserService] Clicking at coordinates (${x}, ${y}) with human-like movement`);

      // Track pages before clicking to detect new tab creation
      const pagesBefore = session.context.pages();
      const pagesCountBefore = pagesBefore.length;

      // Simulate human-like mouse movement with jitter
      const jitterRadius = 3; // Small jitter radius for realism
      const steps = 3 + Math.floor(Math.random() * 3); // 3-5 movement steps

      // Get current mouse position (or use a random starting point near target)
      const startX = x + (Math.random() - 0.5) * 20; // Start within 20px of target
      const startY = y + (Math.random() - 0.5) * 20;

      // Move to starting position
      await session.page.mouse.move(startX, startY);

      // Create jittery path to target
      for (let i = 0; i < steps; i++) {
        const progress = (i + 1) / steps;
        const currentX = startX + (x - startX) * progress + (Math.random() - 0.5) * jitterRadius;
        const currentY = startY + (y - startY) * progress + (Math.random() - 0.5) * jitterRadius;

        await session.page.mouse.move(currentX, currentY);
        await session.page.waitForTimeout(50 + Math.random() * 100); // 50-150ms delay between moves
      }

      // Final precise move to target and click
      await session.page.mouse.move(x, y);
      await session.page.waitForTimeout(100 + Math.random() * 200); // Brief pause before click
      await session.page.mouse.click(x, y);

      // Wait for potential page changes
      await session.page.waitForTimeout(1000);

      // Check if new tabs were opened and switch to the most recently opened one
      const pagesAfter = session.context.pages();
      const pagesCountAfter = pagesAfter.length;

      if (pagesCountAfter > pagesCountBefore) {
        // New tab(s) were opened, switch to the newest one
        const newPage = pagesAfter[pagesCountAfter - 1];
        console.log(`🔄 [BrowserService] Click opened new tab, switching to it (${newPage.url()})`);

        // Update session to use the new page
        session.page = newPage;
        await newPage.bringToFront();

        // Set up event listeners for the new page
        this.setupPageEventListeners(newPage, session);

        // Wait for the new page to be ready
        await newPage.waitForTimeout(500);
      }

      // Capture screenshot after click (from the currently active page)
      const screenshotPath = await this.captureScreenshot(sessionId);

      return {
        success: true,
        action: 'click',
        coordinates: { x, y },
        screenshot: screenshotPath ? path.basename(screenshotPath) : undefined,
        currentUrl: session.page.url(),
        newTabOpened: pagesCountAfter > pagesCountBefore,
        totalTabs: pagesCountAfter
      };

    } catch (error) {
      console.error(`❌ [BrowserService] Click at coordinates failed: ${error}`);
      throw error;
    }
  }

  /**
   * Get current page screenshot as base64
   */
  async getPageScreenshot(sessionId: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      const screenshot = await session.page.screenshot({
        fullPage: true,
        type: 'png'
      });

      return screenshot.toString('base64');
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to get screenshot: ${error}`);
      return null;
    }
  }

  /**
   * Enhanced typing with support for special keys
   */
  async typeWithSpecialKeys(sessionId: string, text: string, options: { pressEnter?: boolean; specialKeys?: string[] } = {}): Promise<any> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    try {
      // Sync to truly active page before typing
      await this.syncToTrulyActivePage(session);

      const { pressEnter = false, specialKeys = [] } = options;

      // Process escape sequences in the text
      const processedText = this.processEscapeSequences(text);

      // Type character by character with small delays
      for (const char of processedText) {
        if (char === '\n') {
          await session.page.keyboard.press('Enter');
        } else if (char === '\t') {
          await session.page.keyboard.press('Tab');
        } else {
          await session.page.keyboard.type(char);
        }
        // Small delay between characters to allow for dynamic forms
        await session.page.waitForTimeout(50);
      }

      // Press Enter if requested
      if (pressEnter) {
        await session.page.keyboard.press('Enter');
      }

      // Press any additional special keys
      for (const key of specialKeys) {
        await session.page.keyboard.press(key);
      }

      // Wait for potential page changes
      await session.page.waitForTimeout(500);

      return {
        success: true,
        action: 'type',
        text,
        specialKeys: pressEnter ? ['Enter', ...specialKeys] : specialKeys,
        currentUrl: session.page.url()
      };

    } catch (error) {
      console.error(`❌ [BrowserService] Enhanced typing failed: ${error}`);
      throw error;
    }
  }

  /**
   * Get session statistics
   */
  getSessionStats(sessionId: string): any {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
      browserProfileId: session.browserProfileId,
      createdAt: session.createdAt,
      networkRequests: 'captured_via_tracing',
      consoleLogs: session.consoleLogs.length,
      currentUrl: session.page.url()
    };
  }

  /**
   * Get all pages/tabs in a browser session
   */
  /**
   * Sync session.page to the truly active page from browser
   */
  private async syncToTrulyActivePage(session: BrowserSession): Promise<void> {
    try {
      const allPages = session.context.pages();

      for (const page of allPages) {
        try {
          const isTrulyActive = await page.evaluate(() => {
            return document.visibilityState === 'visible' && !document.hidden;
          });

          if (isTrulyActive && page !== session.page) {
            console.log(`🔄 [BrowserService] Syncing to truly active page: ${page.url()}`);
            session.page = page;
            break;
          }
        } catch (error) {
          // Skip pages that can't be evaluated
          continue;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Could not sync to truly active page: ${error}`);
    }
  }

  async getAllPages(sessionId: string): Promise<{ index: number; url: string; title: string; isActive: boolean }[]> {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    // Sync to truly active page first
    await this.syncToTrulyActivePage(session);

    const allPages = session.context.pages();
    const currentPage = session.page;

    const pageInfo = await Promise.all(allPages.map(async (page, index) => {
      try {
        // Check if this page is truly active
        const isTrulyActive = await page.evaluate(() => {
          return document.visibilityState === 'visible' && !document.hidden;
        }).catch(() => false);

        return {
          index,
          url: page.url(),
          title: await page.title(),
          isActive: isTrulyActive
        };
      } catch (error) {
        return {
          index,
          url: 'about:blank',
          title: 'Loading...',
          isActive: false
        };
      }
    }));

    return pageInfo;
  }

  /**
   * Switch to a specific page/tab by index
   */
  async switchToPage(sessionId: string, pageIndex: number): Promise<{ success: boolean; url: string; title: string }> {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const allPages = session.context.pages();

    if (pageIndex < 0 || pageIndex >= allPages.length) {
      throw new Error(`Page index ${pageIndex} is out of range. Available pages: 0-${allPages.length - 1}`);
    }

    const targetPage = allPages[pageIndex];

    // Update the session to use the new page
    session.page = targetPage;

    // Bring the page to front
    await targetPage.bringToFront();

    // Wait for page to be ready
    await targetPage.waitForTimeout(500);

    return {
      success: true,
      url: targetPage.url(),
      title: await targetPage.title()
    };
  }

  /**
   * Create a new tab/page in the browser session
   */
  async createNewPage(sessionId: string, url?: string): Promise<{ success: boolean; pageIndex: number; url: string; title: string }> {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    // Create new page
    const newPage = await session.context.newPage();

    // Setup logging for the new page
    this.setupPageEventListeners(newPage, session);

    // Navigate if URL is provided
    if (url) {
      await newPage.goto(url, { waitUntil: 'domcontentloaded' });
    }

    // Update session to use the new page
    session.page = newPage;

    // Get the index of the new page
    const allPages = session.context.pages();
    const pageIndex = allPages.indexOf(newPage);

    return {
      success: true,
      pageIndex,
      url: newPage.url(),
      title: await newPage.title()
    };
  }

  /**
   * Close a specific page/tab by index
   */
  async closePage(sessionId: string, pageIndex: number): Promise<{ success: boolean; remainingPages: number }> {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const allPages = session.context.pages();

    if (pageIndex < 0 || pageIndex >= allPages.length) {
      throw new Error(`Page index ${pageIndex} is out of range. Available pages: 0-${allPages.length - 1}`);
    }

    if (allPages.length === 1) {
      throw new Error('Cannot close the last remaining page. Use close_browser to close the entire session.');
    }

    const targetPage = allPages[pageIndex];
    const isCurrentPage = targetPage === session.page;

    // Close the page
    await targetPage.close();

    // If we closed the current page, switch to another page
    if (isCurrentPage) {
      const remainingPages = session.context.pages();
      if (remainingPages.length > 0) {
        session.page = remainingPages[0];
        await session.page.bringToFront();
      }
    }

    return {
      success: true,
      remainingPages: session.context.pages().length
    };
  }

  /**
   * Setup event listeners for a page (for console logging)
   */
  private setupPageEventListeners(page: any, session: BrowserSession): void {
    // Setup console logging
    page.on('console', (msg: any) => {
      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: msg.type(),
        text: msg.text(),
        args: msg.args().map((arg: any) => arg.toString())
      };

      session.consoleLogs.push(logEntry);
      if (session.consoleLogs.length > BrowserService.MAX_CONSOLE_LOGS) {
        session.consoleLogs.shift();
      }
    });
  }

  /**
   * Process escape sequences in text
   */
  private processEscapeSequences(text: string): string {
    return text
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\r/g, '\r')
      .replace(/\\\\/g, '\\');
  }

  /**
   * Move current logs to history folder before saving new current logs
   */
  private async moveCurrentLogsToHistory(sessionPath: string, newUrl: string): Promise<void> {
    const currentNetworkRequestsPath = path.join(sessionPath, 'network-requests');
    const currentConsoleLogsPath = path.join(sessionPath, 'console-logs.json');
    const currentMetadataPath = path.join(sessionPath, 'page-metadata.json');
    const currentScreenshotPath = path.join(sessionPath, 'screenshot.png');

    // Check if current data exists (check for network-requests folder)
    const hasCurrentData = await fs.promises.access(currentNetworkRequestsPath).then(() => true).catch(() => false);

    if (!hasCurrentData) {
      return; // No current data to move
    }

    // Create history folder
    const historyPath = path.join(sessionPath, 'history');
    await fs.promises.mkdir(historyPath, { recursive: true });

    // Read current metadata to get the URL
    let previousUrl = 'unknown';
    try {
      const metadata = JSON.parse(await fs.promises.readFile(currentMetadataPath, 'utf-8'));
      previousUrl = metadata.url || 'unknown';
    } catch (error) {
      console.warn('⚠️ [BrowserService] Could not read previous metadata for history');
    }

    // Create timestamped history folder
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
    const sanitizedUrl = this.sanitizeUrlForFilename(previousUrl);
    const historyFolderName = `${timestamp}-${sanitizedUrl}`;
    const historyFolderPath = path.join(historyPath, historyFolderName);

    await fs.promises.mkdir(historyFolderPath, { recursive: true });

    // Move current data to history (folders and files)
    const itemsToMove = [
      { from: currentNetworkRequestsPath, to: path.join(historyFolderPath, 'network-requests'), isFolder: true },
      { from: currentConsoleLogsPath, to: path.join(historyFolderPath, 'console-logs.json'), isFolder: false },
      { from: currentMetadataPath, to: path.join(historyFolderPath, 'page-metadata.json'), isFolder: false },
      { from: currentScreenshotPath, to: path.join(historyFolderPath, 'screenshot.png'), isFolder: false }
    ];

    for (const { from, to, isFolder } of itemsToMove) {
      try {
        await fs.promises.access(from);
        await fs.promises.rename(from, to);
      } catch (error) {
        // File/folder doesn't exist, continue
      }
    }

    console.log(`📁 [BrowserService] Moved previous data to history: ${historyFolderName} (including network-requests/ folder)`);
  }

  /**
   * Save current page data to session root for quick analysis
   */
  private async saveCurrentPageData(session: BrowserSession, sessionPath: string, url: string): Promise<void> {
    // Create network-requests directory in session root (extraction happens during analysis)
    const networkRequestsPath = path.join(sessionPath, 'network-requests');
    await fs.promises.mkdir(networkRequestsPath, { recursive: true });

    await Promise.all([
      this.saveCurrentConsoleLogs(session, sessionPath),
      this.saveUserActions(session, sessionPath),
      this.captureScreenshot(session.sessionId, sessionPath)
    ]);

    console.log(`📄 [BrowserService] Saved current page data to session root: console-logs.json, user-actions.json, screenshot.png. Network extraction happens during analysis.`);
  }

  /**
   * Create historical capture in organized folder structure
   */
  private async createHistoricalCapture(sessionId: string, url: string, agentId: string): Promise<string> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const sessionPath = this.getSessionFolderPath(sessionId, agentId);
    const capturePath = await this.createCaptureFolder(sessionId, url, agentId);

    // Save organized historical data
    await Promise.all([
      this.saveNetworkRequests(session, capturePath),
      this.saveConsoleLogs(session, capturePath),
      this.captureScreenshot(sessionId, capturePath)
    ]);

    // Generate analysis guide (keep claude.md)
    await this.generateClaudeAnalysisGuide(sessionPath);

    return capturePath;
  }


  /**
   * Save current console logs as JSON file to session root
   */
  private async saveCurrentConsoleLogs(session: BrowserSession, sessionPath: string): Promise<void> {
    const consoleLogsPath = path.join(sessionPath, 'console-logs.json');
    await fs.promises.writeFile(
      consoleLogsPath,
      JSON.stringify(session.consoleLogs, null, 2),
      'utf-8'
    );
  }

  /**
   * Save user actions to session root
   */
  private async saveUserActions(session: BrowserSession, sessionPath: string): Promise<void> {
    const userActionsPath = path.join(sessionPath, 'user-actions.json');
    const userActions = {
      sessionId: session.sessionId,
      agentId: session.agentId,
      timestamp: new Date().toISOString(),
      actions: session.userActions || []
    };

    await fs.promises.writeFile(
      userActionsPath,
      JSON.stringify(userActions, null, 2),
      'utf-8'
    );
  }

  /**
   * Start video recording for a browser session
   */
  async startVideoRecording(sessionId: string): Promise<{ isRecording: boolean; recordingPath?: string; startTime?: number; video?: any }> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    // Check if already recording
    if (session.context && (session.context as any).videoRecording?.isRecording) {
      throw new Error(`Recording is already active for session: ${sessionId}`);
    }

    try {
      // Create recordings directory
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      const recordingsDir = path.join(sessionPath, 'recordings');
      await fs.promises.mkdir(recordingsDir, { recursive: true });

      // Generate unique recording filename
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const recordingPath = path.join(recordingsDir, `recording-${timestamp}.webm`);

      // Start video recording using Playwright's video feature
      const video = await session.page.video();

      // Store recording state in session context
      if (!session.context) {
        throw new Error('Browser context not available');
      }

      (session.context as any).videoRecording = {
        isRecording: true,
        recordingPath,
        startTime: Date.now(),
        video
      };

      console.log(`🎥 [BrowserService] Started video recording for session ${sessionId}: ${recordingPath}`);

      return {
        isRecording: true,
        recordingPath,
        startTime: Date.now(),
        video
      };

    } catch (error) {
      console.error(`❌ [BrowserService] Failed to start video recording for session ${sessionId}:`, error);
      throw new Error(`Failed to start video recording: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Stop video recording for a browser session
   */
  async stopVideoRecording(sessionId: string): Promise<{ isRecording: boolean; recordingPath?: string; startTime?: number } | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const recordingState = (session.context as any)?.videoRecording;
    if (!recordingState || !recordingState.isRecording) {
      console.warn(`⚠️ [BrowserService] No active recording found for session: ${sessionId}`);
      return null;
    }

    try {
      // Close the page to finalize the video recording
      // Note: We need to be careful not to close the entire session
      const video = recordingState.video;
      if (video) {
        // Wait for video to be saved
        const videoPath = await video.path();
        console.log(`🎥 [BrowserService] Video saved to: ${videoPath}`);

        // Move video to our desired location if different
        if (videoPath !== recordingState.recordingPath) {
          await fs.promises.copyFile(videoPath, recordingState.recordingPath);
          console.log(`🎥 [BrowserService] Video copied to: ${recordingState.recordingPath}`);
        }
      }

      // Update recording state
      const finalRecordingInfo = {
        isRecording: false,
        recordingPath: recordingState.recordingPath,
        startTime: recordingState.startTime
      };

      // Clear recording state
      (session.context as any).videoRecording = {
        isRecording: false,
        recordingPath: undefined,
        startTime: undefined,
        video: undefined
      };

      console.log(`✅ [BrowserService] Stopped video recording for session ${sessionId}`);

      return finalRecordingInfo;

    } catch (error) {
      console.error(`❌ [BrowserService] Failed to stop video recording for session ${sessionId}:`, error);
      throw new Error(`Failed to stop video recording: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Check if a session is currently recording
   */
  isRecording(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }

    return (session.context as any)?.videoRecording?.isRecording || false;
  }

  /**
   * Get recording status for a session
   */
  getRecordingStatus(sessionId: string): { isRecording: boolean; recordingPath?: string; startTime?: number } | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    const recordingState = (session.context as any)?.videoRecording;
    if (!recordingState) {
      return { isRecording: false };
    }

    return {
      isRecording: recordingState.isRecording,
      recordingPath: recordingState.recordingPath,
      startTime: recordingState.startTime
    };
  }

  /**
   * Clear session folder data for a fresh start
   * This removes all captured data (screenshots, network logs, traces, etc.) from the session folder
   */
  async clearSessionData(sessionId: string, agentId: string): Promise<void> {
    try {
      const sessionPath = this.getSessionFolderPath(sessionId, agentId);

      // Check if session folder exists
      if (!fs.existsSync(sessionPath)) {
        console.log(`📁 [BrowserService] No existing session data to clear for: ${sessionId}`);
        return;
      }

      // List of items to remove
      const itemsToRemove = [
        'network-logs.json',
        'console-logs.json',
        'page-metadata.json',
        'user-actions.json',
        'screenshot.png',
        'history',
        'network-requests',
        'trace-data',
        'recordings'
      ];

      console.log(`🧹 [BrowserService] Clearing session data for: ${sessionId}`);

      // Remove each item
      for (const item of itemsToRemove) {
        const itemPath = path.join(sessionPath, item);
        if (fs.existsSync(itemPath)) {
          const stat = fs.lstatSync(itemPath);
          if (stat.isDirectory()) {
            await fs.promises.rm(itemPath, { recursive: true, force: true });
            console.log(`🗑️ [BrowserService] Removed directory: ${item}`);
          } else {
            await fs.promises.unlink(itemPath);
            console.log(`🗑️ [BrowserService] Removed file: ${item}`);
          }
        }
      }

      // Clear in-memory session data if session exists
      const session = this.sessions.get(sessionId);
      if (session) {
        session.networkLogs = [];
        session.consoleLogs = [];
        session.userActions = [];
        console.log(`🧹 [BrowserService] Cleared in-memory session data for: ${sessionId}`);
      }

      console.log(`✅ [BrowserService] Session data cleared successfully for: ${sessionId}`);

    } catch (error) {
      console.error(`❌ [BrowserService] Failed to clear session data for ${sessionId}:`, error);
      throw new Error(`Failed to clear session data: ${error instanceof Error ? error.message : error}`);
    }
  }
}