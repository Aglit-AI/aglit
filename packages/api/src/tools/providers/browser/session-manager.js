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
Object.defineProperty(exports, "__esModule", { value: true });
exports.BrowserSessionManager = void 0;
const playwright_1 = require("playwright");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
class BrowserSessionManager {
    constructor(browserProfileService) {
        this.sessions = new Map();
        this.defaultSessionId = 'default';
        this.sessionPorts = new Map();
        this.browserProfileService = browserProfileService;
        console.log('🔧 [BrowserSessionManager] Initialized with persistent logging and remote debugging support');
    }
    /**
     * Add network log entry with circular buffer management (like Chrome DevTools "Preserve log")
     * Keeps the most recent requests while discarding oldest ones when limit is reached
     */
    addNetworkLog(session, logEntry) {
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
    addConsoleLog(session, logEntry) {
        session.consoleLogs.push(logEntry);
        // Implement circular buffer for console logs too
        if (session.consoleLogs.length > BrowserSessionManager.MAX_CONSOLE_LOGS) {
            const overflow = session.consoleLogs.length - BrowserSessionManager.MAX_CONSOLE_LOGS;
            session.consoleLogs.splice(0, overflow);
        }
    }
    getChromeProfilePath() {
        try {
            // Read Chrome's Local State to find the active profile
            const chromeDir = path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
            const localStatePath = path.join(chromeDir, 'Local State');
            if (fs.existsSync(localStatePath)) {
                const localStateContent = fs.readFileSync(localStatePath, 'utf8');
                const localState = JSON.parse(localStateContent);
                // Get the last used profile from Chrome's Local State
                const lastUsedProfile = localState?.profile?.last_used;
                if (lastUsedProfile) {
                    const activeProfilePath = path.join(chromeDir, lastUsedProfile);
                    // Validate that the active profile has session data
                    const cookiesPath = path.join(activeProfilePath, 'Cookies');
                    if (fs.existsSync(activeProfilePath) && fs.existsSync(cookiesPath)) {
                        console.log(`🎯 [BrowserSessionManager] Using active Chrome profile: ${lastUsedProfile}`);
                        return activeProfilePath;
                    }
                    else {
                        console.warn(`⚠️ [BrowserSessionManager] Active profile ${lastUsedProfile} exists but lacks session data`);
                    }
                }
            }
            // Fallback: search for profiles with actual data
            const profileCandidates = ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5', 'Profile 6', 'Profile 7', 'Profile 8', 'Profile 9'];
            for (const profileName of profileCandidates) {
                const profilePath = path.join(chromeDir, profileName);
                const cookiesPath = path.join(profilePath, 'Cookies');
                if (fs.existsSync(profilePath) && fs.existsSync(cookiesPath)) {
                    const stats = fs.statSync(cookiesPath);
                    // If cookies file has substantial size, likely contains session data
                    if (stats.size > 1024) { // More than 1KB suggests real data
                        console.log(`🔍 [BrowserSessionManager] Found profile with session data: ${profileName} (${Math.round(stats.size / 1024)}KB cookies)`);
                        return profilePath;
                    }
                }
            }
            // Final fallback to Default if nothing else works
            console.warn(`⚠️ [BrowserSessionManager] No profiles found with session data, falling back to Default`);
            return path.join(chromeDir, 'Default');
        }
        catch (error) {
            console.error(`❌ [BrowserSessionManager] Error detecting Chrome profile, using Default: ${error}`);
            return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
        }
    }
    getAutomationProfilePath() {
        // Dedicated automation profile path
        return path.join(os.homedir(), 'Library', 'Application Support', 'PlaywrightAutomation');
    }
    getChromePath() {
        // Standard Chrome installation path on macOS
        const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
        if (!fs.existsSync(chromePath)) {
            throw new Error(`Chrome not found at ${chromePath}. Please install Google Chrome to use browser automation.`);
        }
        return chromePath;
    }
    async createAutomationProfile() {
        const automationPath = this.getAutomationProfilePath();
        if (!fs.existsSync(automationPath)) {
            fs.mkdirSync(automationPath, { recursive: true });
            console.log(`🔧 [BrowserSessionManager] Created automation profile: ${automationPath}`);
        }
        return automationPath;
    }
    generateUniqueSessionId() {
        return `session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    }
    async isChromeRunning() {
        try {
            const { stdout } = await execAsync('pgrep -f "Google Chrome"');
            return stdout.trim().length > 0;
        }
        catch (error) {
            return false; // pgrep returns non-zero exit code when no processes found
        }
    }
    getNextDebuggingPort() {
        const port = BrowserSessionManager.nextAvailablePort;
        BrowserSessionManager.nextAvailablePort++;
        return port;
    }
    getSessionProfilePath(sessionId, profileMode) {
        const sessionDir = path.join(os.tmpdir(), 'browser-sessions', sessionId);
        switch (profileMode) {
            case 'existing':
                // Full copy of user Chrome profile to session-specific directory
                return path.join(sessionDir, 'chrome-profile-full');
            case 'dedicated':
                // Create dedicated automation profile for this session
                return path.join(sessionDir, 'automation-profile');
            case 'isolated':
                // Temporary profile specific to this session
                return path.join(sessionDir, 'isolated-profile');
            default:
                return path.join(sessionDir, 'default-profile');
        }
    }
    async prepareSessionProfile(sessionId, profileMode) {
        const sessionProfilePath = this.getSessionProfilePath(sessionId, profileMode);
        // Ensure session profile directory exists - Playwright will manage all profile data internally
        await fs.promises.mkdir(sessionProfilePath, { recursive: true });
        return sessionProfilePath;
    }
    async getOrCreateSession(sessionId = this.defaultSessionId, profileMode = 'existing', headless = false, browserProfileId) {
        const existingSession = this.sessions.get(sessionId);
        if (existingSession) {
            return existingSession;
        }
        console.log(`🚀 [BrowserSessionManager] Creating new concurrent browser session: ${sessionId} with profile: ${profileMode}${browserProfileId ? ` using managed profile: ${browserProfileId}` : ''} (headless: ${headless})`);
        // Always create a new independent browser instance for this session
        return await this.createConcurrentBrowserSession(sessionId, profileMode, headless, browserProfileId);
    }
    /**
     * Create a new concurrent browser session - each session gets its own independent browser process
     */
    async createConcurrentBrowserSession(sessionId, profileMode, headless = false, browserProfileId) {
        // Validate Chrome installation
        try {
            const chromePath = this.getChromePath();
            console.log(`🔗 [BrowserSessionManager] Using Chrome at: ${chromePath}`);
        }
        catch (error) {
            console.error(`❌ [BrowserSessionManager] Chrome validation failed: ${error}`);
            throw error;
        }
        // Load browser profile settings if provided
        let browserProfile = null;
        if (browserProfileId && this.browserProfileService) {
            try {
                browserProfile = await this.browserProfileService.getProfile(browserProfileId);
                if (browserProfile) {
                    console.log(`🎯 [BrowserSessionManager] Using managed browser profile: ${browserProfile.name} (${browserProfileId})`);
                    await this.browserProfileService.markProfileAsUsed(browserProfileId);
                }
                else {
                    console.warn(`⚠️ [BrowserSessionManager] Browser profile not found: ${browserProfileId}, using default settings`);
                }
            }
            catch (error) {
                console.warn(`⚠️ [BrowserSessionManager] Failed to load browser profile ${browserProfileId}: ${error}`);
            }
        }
        // Allocate unique debugging port for this session
        const debuggingPort = this.getNextDebuggingPort();
        this.sessionPorts.set(sessionId, debuggingPort);
        console.log(`🔢 [BrowserSessionManager] Allocated debugging port ${debuggingPort} for session: ${sessionId}`);
        // Prepare session-specific profile directory
        const sessionProfilePath = await this.prepareSessionProfile(sessionId, profileMode);
        console.log(`📂 [BrowserSessionManager] Session profile: ${sessionProfilePath}`);
        let browser;
        let context;
        let page;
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
                console.log(`🔗 [BrowserSessionManager] Creating persistent context for session: ${sessionId} (mode: ${profileMode})`);
                // Create automation-compatible profile instead of using original Chrome profile directly
                // This avoids Chrome security restrictions on automation of main profile
                const contextPath = sessionProfilePath;
                console.log(`🎯 [BrowserSessionManager] Using automation profile path for context: ${contextPath}`);
                context = await playwright_1.chromium.launchPersistentContext(contextPath, {
                    executablePath: chromePath,
                    headless: headless,
                    args: commonArgs,
                    viewport: { width: 1280, height: 720 }
                });
                console.log(`🌐 [BrowserSessionManager] Launched persistent context in ${headless ? 'headless' : 'headed'} mode`);
                page = context.pages()[0] || await context.newPage();
            }
            else {
                // Isolated mode - regular browser launch with temporary context
                console.log(`🔗 [BrowserSessionManager] Creating isolated browser for session: ${sessionId}`);
                browser = await playwright_1.chromium.launch({
                    executablePath: chromePath,
                    headless: headless,
                    args: commonArgs
                });
                console.log(`🌐 [BrowserSessionManager] Launched isolated browser in ${headless ? 'headless' : 'headed'} mode`);
                context = await browser.newContext({
                    viewport: { width: 1280, height: 720 }
                });
                page = await context.newPage();
            }
            // Create session object
            const session = {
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
                    startTime: undefined
                }
            };
            // Store session first so it's available in event listeners
            this.sessions.set(sessionId, session);
            // Set up network and console logging
            await this.setupNetworkLogging(session);
            await this.setupConsoleLogging(session);
            // Profile validation not needed - Playwright manages all profile data internally
            console.log(`✅ [BrowserSessionManager] Concurrent browser session ready: ${sessionId} (mode: ${profileMode}, port: ${debuggingPort})`);
            return session;
        }
        catch (error) {
            console.error(`❌ [BrowserSessionManager] Failed to create concurrent browser session: ${error}`);
            // Clean up allocated port on failure
            this.sessionPorts.delete(sessionId);
            throw error;
        }
    }
    async setupNetworkLogging(session) {
        const { page, sessionId } = session;
        page.on('request', async (request) => {
            const currentSession = this.sessions.get(sessionId);
            if (!currentSession)
                return;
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
                        requestBody = postData;
                    }
                }
            }
            catch (error) {
                // Some requests may not have accessible post data
            }
            const logEntry = {
                id: requestId,
                timestamp: Date.now(),
                url: request.url(),
                method: request.method() || 'GET',
                requestHeaders: request.headers(),
                resourceType: request.resourceType(),
                requestBody
            };
            // Store request ID on the request for response matching
            request.__logId = requestId;
            // Add to network logs with circular buffer management (preserve logs like Chrome DevTools)
            this.addNetworkLog(currentSession, logEntry);
        });
        page.on('response', async (response) => {
            const currentSession = this.sessions.get(sessionId);
            if (!currentSession)
                return;
            // Get the request ID from the request object for proper matching
            const request = response.request();
            const requestId = request.__logId;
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
                            if (body && body.length > 0) {
                                responseBody = body;
                            }
                        }
                        catch (bodyError) {
                            // Fallback to text() method
                            try {
                                const body = await response.text();
                                if (body && body.length > 0) {
                                    responseBody = body;
                                }
                            }
                            catch (textError) {
                                responseBody = `[Unable to read response - ${contentType}, encoding: ${contentEncoding}, ${contentLength} bytes]`;
                            }
                        }
                    }
                    catch (innerError) {
                        responseBody = `[Error reading response body: ${innerError}]`;
                    }
                }
                else {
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
                            ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined);
                        matchedRequest = true;
                    }
                    else {
                        console.warn(`⚠️ [BrowserSessionManager] No matching request found for response ID: ${requestId} ${response.request().method()} ${response.url()}`);
                    }
                }
                // Only create fallback entry if we couldn't match to existing request
                if (!matchedRequest) {
                    const logEntry = {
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
                            ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined),
                    };
                    this.addNetworkLog(currentSession, logEntry);
                }
            }
            catch (error) {
                console.error(`❌ [BrowserSessionManager] Error processing response: ${error}`);
            }
        });
    }
    async setupConsoleLogging(session) {
        const { page, sessionId } = session;
        page.on('console', (msg) => {
            const currentSession = this.sessions.get(sessionId);
            if (!currentSession)
                return;
            const logEntry = {
                timestamp: Date.now(),
                type: msg.type(),
                text: msg.text(),
                location: msg.location()?.url || undefined,
                args: msg.args().map(arg => arg.toString())
            };
            // Debug logging to see what console messages are being captured
            console.log(`📋 [ConsoleCapture] [${msg.type().toUpperCase()}] ${msg.text()}`);
            this.addConsoleLog(currentSession, logEntry);
        });
        page.on('pageerror', (error) => {
            const currentSession = this.sessions.get(sessionId);
            if (!currentSession)
                return;
            const logEntry = {
                timestamp: Date.now(),
                type: 'error',
                text: error.message,
                location: error.stack?.split('\n')[1] || undefined,
                args: [error.stack || '']
            };
            this.addConsoleLog(currentSession, logEntry);
        });
    }
    getSession(sessionId = this.defaultSessionId) {
        return this.sessions.get(sessionId);
    }
    async closeSession(sessionId) {
        const session = this.sessions.get(sessionId);
        if (session) {
            try {
                // Close browser/context
                if (session.browser) {
                    await session.browser.close();
                }
                else {
                    await session.context.close();
                }
                // Clean up session resources
                this.sessions.delete(sessionId);
                this.sessionPorts.delete(sessionId);
                // Clean up session profile directory
                const sessionDir = path.join(os.tmpdir(), 'browser-sessions', sessionId);
                if (fs.existsSync(sessionDir)) {
                    try {
                        await fs.promises.rm(sessionDir, { recursive: true, force: true });
                        console.log(`🗑️ [BrowserSessionManager] Cleaned up session profile: ${sessionDir}`);
                    }
                    catch (error) {
                        console.warn(`⚠️ [BrowserSessionManager] Failed to clean up session profile: ${error}`);
                    }
                }
                console.log(`🔄 [BrowserSessionManager] Closed concurrent session: ${sessionId}`);
            }
            catch (error) {
                console.warn(`⚠️ [BrowserSessionManager] Error closing session ${sessionId}: ${error}`);
            }
        }
    }
    async closeAllSessions() {
        const sessionIds = Array.from(this.sessions.keys());
        await Promise.all(sessionIds.map(id => this.closeSession(id)));
        // Reset port counter for clean slate
        BrowserSessionManager.nextAvailablePort = BrowserSessionManager.REMOTE_DEBUG_PORT;
        console.log(`🔄 [BrowserSessionManager] All concurrent sessions closed, port counter reset`);
    }
}
exports.BrowserSessionManager = BrowserSessionManager;
// Network logging constants - preserve logs like Chrome DevTools "Preserve log" option
BrowserSessionManager.MAX_NETWORK_LOGS = 50000; // Chrome DevTools typically shows ~1000-2000
BrowserSessionManager.MAX_CONSOLE_LOGS = 50000;
// Remote debugging configuration
BrowserSessionManager.REMOTE_DEBUG_PORT = 9222;
BrowserSessionManager.REMOTE_DEBUG_URL = `http://localhost:${BrowserSessionManager.REMOTE_DEBUG_PORT}`;
// Port management for concurrent browser instances
BrowserSessionManager.nextAvailablePort = BrowserSessionManager.REMOTE_DEBUG_PORT;
