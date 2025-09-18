"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BrowserProvider = void 0;
const tsyringe_1 = require("tsyringe");
const session_manager_1 = require("./session-manager");
const background_execution_manager_1 = require("../../../services/background-execution-manager");
const browser_profile_service_1 = require("../../../services/browser-profile-service");
const browse_website_1 = require("./tools/browse-website");
const search_network_logs_1 = require("./tools/search-network-logs");
const get_page_elements_1 = require("./tools/get-page-elements");
const click_element_1 = require("./tools/click-element");
const input_text_1 = require("./tools/input-text");
const scroll_actions_1 = require("./tools/scroll-actions");
const extract_page_content_1 = require("./tools/extract-page-content");
const execute_javascript_1 = require("./tools/execute-javascript");
const get_console_logs_1 = require("./tools/get-console-logs");
const start_record_1 = require("./tools/start-record");
const end_record_1 = require("./tools/end-record");
let BrowserProvider = class BrowserProvider {
    constructor(browserProfileService) {
        this.browserProfileService = browserProfileService;
        this.name = 'browser-provider';
        this.requiresAuth = false;
        this.tools = new Map();
        this.sessionManager = new session_manager_1.BrowserSessionManager(this.browserProfileService);
        this.backgroundManager = new background_execution_manager_1.BackgroundExecutionManager({
            defaultTimeout: 5000, // 5 seconds default for browser operations
            maxConcurrentExecutions: 5, // Allow multiple browser operations concurrently
            cleanupInterval: 300000 // 5 minutes cleanup interval
        });
        // Register all browser tools dynamically
        this.registerTools([
            browse_website_1.NavigateTool,
            search_network_logs_1.SearchNetworkLogsTool,
            get_page_elements_1.GetPageElementsTool,
            click_element_1.ClickElementTool,
            input_text_1.InputTextTool,
            scroll_actions_1.ScrollActionsTool,
            extract_page_content_1.ExtractPageContentTool,
            execute_javascript_1.ExecuteJavaScriptTool,
            get_console_logs_1.GetConsoleLogsTool,
            start_record_1.StartRecordTool,
            end_record_1.EndRecordTool
        ]);
        console.log(`🔧 [ModularBrowserProvider] Initialized with ${this.tools.size} browser automation tools`);
    }
    /**
     * Register browser tools dynamically from tool classes
     */
    registerTools(toolClasses) {
        for (const ToolClass of toolClasses) {
            try {
                const tool = new ToolClass();
                // Validate that tool implements the BrowserTool interface properly
                if (!tool.name || !tool.description || !tool.inputSchema || typeof tool.execute !== 'function') {
                    throw new Error(`Tool ${ToolClass.name} does not implement BrowserTool interface properly. Missing: ${[
                        !tool.name && 'name',
                        !tool.description && 'description',
                        !tool.inputSchema && 'inputSchema',
                        typeof tool.execute !== 'function' && 'execute method'
                    ].filter(Boolean).join(', ')}`);
                }
                this.tools.set(tool.id, tool);
                console.log(`✅ [ModularBrowserProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
            }
            catch (error) {
                console.error(`❌ [ModularBrowserProvider] Failed to register tool ${ToolClass.name}:`, error);
                throw error; // Fail fast - don't allow improperly implemented tools
            }
        }
    }
    async callTool(toolName, args, context) {
        try {
            // Extract execution options from args
            const executionOptions = {
                run_in_background: args.run_in_background,
                timeout_ms: args.timeout_ms,
                process_id: args.process_id
            };
            // Remove execution options from tool args
            const toolArgs = { ...args };
            delete toolArgs.run_in_background;
            delete toolArgs.timeout_ms;
            delete toolArgs.process_id;
            // Special handling for browse_website as it creates sessions
            if (toolName === 'browse_website') {
                const tool = this.tools.get(toolName);
                if (!tool) {
                    throw new Error(`Tool '${toolName}' not found`);
                }
                // Validate arguments using tool's validation
                tool.validateArgs?.(toolArgs);
                // Check if should run in background
                if (executionOptions.run_in_background && context?.userId) {
                    const executeFunction = async () => {
                        const sessionId = toolArgs.sessionId || this.sessionManager.generateUniqueSessionId();
                        const profileMode = toolArgs.profileMode || 'existing';
                        const headless = toolArgs.headless !== undefined ? toolArgs.headless : true;
                        const browserProfile = toolArgs.browserProfile;
                        const session = await this.sessionManager.getOrCreateSession(sessionId, profileMode, headless, browserProfile);
                        return await tool.execute(session, toolArgs);
                    };
                    const execution = await this.backgroundManager.startBackgroundExecution(toolName, toolArgs, executeFunction, {
                        ...executionOptions,
                        userId: context.userId,
                        chatId: context.chatId,
                        agentId: context.agentId,
                        timeout_ms: executionOptions.timeout_ms || tool.suggestedTimeout || 5000
                    });
                    return {
                        content: [{
                                type: 'text',
                                text: `🔄 ${tool.name} started in background\n\nExecution ID: ${execution.id}\nStatus: ${execution.status}\nUse tool_output to monitor progress.`
                            }],
                        isError: false,
                        _meta: {
                            backgroundExecution: execution,
                            executionId: execution.id
                        }
                    };
                }
                // Handle session creation for browse_website (synchronous execution)
                const sessionId = toolArgs.sessionId || this.sessionManager.generateUniqueSessionId();
                const profileMode = toolArgs.profileMode || 'existing';
                const headless = toolArgs.headless !== undefined ? toolArgs.headless : true;
                const browserProfile = toolArgs.browserProfile;
                const session = await this.sessionManager.getOrCreateSession(sessionId, profileMode, headless, browserProfile);
                return await tool.execute(session, toolArgs);
            }
            // Handle close_browser_session specially as it doesn't need a tool
            if (toolName === 'close_browser_session') {
                const sessionId = args.sessionId;
                if (!sessionId) {
                    throw new Error('sessionId parameter is required for close_browser_session');
                }
                await this.sessionManager.closeSession(sessionId);
                return {
                    content: [{
                            type: 'text',
                            text: `🔄 Browser session '${sessionId}' closed successfully.`
                        }],
                    isError: false
                };
            }
            // Handle close_all_browser_sessions specially
            if (toolName === 'close_all_browser_sessions') {
                const sessionIds = Array.from(this.sessionManager.sessions.keys());
                await this.sessionManager.closeAllSessions();
                return {
                    content: [{
                            type: 'text',
                            text: `🔄 All browser sessions closed successfully. Closed ${sessionIds.length} session(s).`
                        }],
                    isError: false
                };
            }
            // Dynamic tool lookup and execution
            const tool = this.tools.get(toolName);
            if (!tool) {
                throw new Error(`Unknown tool: ${toolName}`);
            }
            // Validate arguments using tool's validation method
            tool.validateArgs?.(toolArgs);
            // Check if should run in background
            if (executionOptions.run_in_background && context?.userId) {
                const executeFunction = async () => {
                    // Get session for the tool (all other tools require an existing session)
                    const browserSession = toolArgs.sessionId
                        ? this.sessionManager.getSession(toolArgs.sessionId)
                        : Array.from(this.sessionManager.sessions.values())[0]; // Fallback to any available session
                    if (!browserSession) {
                        throw new Error(`Session not found. Use 'browse_website' first to create a browser session${toolArgs.sessionId ? ` or provide a valid sessionId` : ''}`);
                    }
                    return await tool.execute(browserSession, toolArgs);
                };
                const execution = await this.backgroundManager.startBackgroundExecution(toolName, toolArgs, executeFunction, {
                    ...executionOptions,
                    userId: context.userId,
                    chatId: context.chatId,
                    agentId: context.agentId,
                    timeout_ms: executionOptions.timeout_ms || tool.suggestedTimeout || 5000
                });
                return {
                    content: [{
                            type: 'text',
                            text: `🔄 ${tool.name} started in background\n\nExecution ID: ${execution.id}\nStatus: ${execution.status}\nUse tool_output to monitor progress.`
                        }],
                    isError: false,
                    _meta: {
                        backgroundExecution: execution,
                        executionId: execution.id
                    }
                };
            }
            // Synchronous execution
            // Get session for the tool (all other tools require an existing session)
            const browserSession = toolArgs.sessionId
                ? this.sessionManager.getSession(toolArgs.sessionId)
                : Array.from(this.sessionManager.sessions.values())[0]; // Fallback to any available session
            if (!browserSession) {
                throw new Error(`Session not found. Use 'browse_website' first to create a browser session${toolArgs.sessionId ? ` or provide a valid sessionId` : ''}`);
            }
            return await tool.execute(browserSession, toolArgs);
        }
        catch (error) {
            console.error(`❌ [ModularBrowserProvider] Error in ${toolName}:`, error);
            return {
                content: [{
                        type: 'text',
                        text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`
                    }],
                isError: true
            };
        }
    }
    getAvailableTools() {
        // Generate tools list dynamically from registered tools
        const toolsList = Array.from(this.tools.values()).map(tool => ({
            name: tool.id, // Use tool id for consistency with agent tool lists
            description: tool.description,
            inputSchema: tool.inputSchema
        }));
        // Add close_browser_session as it's handled specially
        toolsList.push({
            name: 'close_browser_session',
            description: 'Close a browser session',
            inputSchema: {
                type: 'object',
                properties: {
                    sessionId: {
                        type: 'string',
                        description: 'Session ID to close (required)'
                    }
                },
                required: ['sessionId']
            }
        });
        // Add close_all_browser_sessions as it's handled specially
        toolsList.push({
            name: 'close_all_browser_sessions',
            description: 'Close all active browser sessions',
            inputSchema: {
                type: 'object',
                properties: {},
                required: []
            }
        });
        return toolsList;
    }
    async cleanup() {
        await this.sessionManager.closeAllSessions();
        this.backgroundManager.shutdown();
    }
    /**
     * Cleanup background executions for a specific conversation
     */
    async cleanupConversation(chatId) {
        this.backgroundManager.cleanupConversation(chatId);
    }
    /**
     * Get background execution manager for monitoring tools
     */
    getBackgroundManager() {
        return this.backgroundManager;
    }
    // ToolProvider interface implementation
    getTools() {
        const tools = Array.from(this.tools.values()).map(tool => ({
            id: tool.id, // Use the tool's id (e.g., 'browse_website')
            name: tool.name, // Use the tool's display name (e.g., 'Browse Website')
            description: tool.description,
            category: 'Browser Automation',
            inputSchema: tool.inputSchema, // Cast to avoid complex schema type issues
            providerId: this.name
        }));
        // Add close_browser_session as it's handled specially
        tools.push({
            id: 'close_browser_session',
            name: 'close_browser_session',
            description: 'Close a browser session',
            category: 'Browser Automation',
            inputSchema: {
                type: 'object',
                properties: {
                    sessionId: {
                        type: 'string',
                        description: 'Session ID to close (required)'
                    }
                },
                required: ['sessionId']
            },
            providerId: this.name
        });
        // Add close_all_browser_sessions as it's handled specially
        tools.push({
            id: 'close_all_browser_sessions',
            name: 'close_all_browser_sessions',
            description: 'Close all active browser sessions',
            category: 'Browser Automation',
            inputSchema: {
                type: 'object',
                properties: {},
                required: []
            },
            providerId: this.name
        });
        return tools;
    }
    async executeTool(toolName, args, userConnection, context) {
        return await this.callTool(toolName, args, context);
    }
    // Setup system implementation
    getSetupConfig() {
        return {
            type: 'manual',
            name: 'Browser Automation',
            description: 'Browser automation tools with Playwright integration',
            guide: `Browser automation tools are ready to use immediately with no additional setup required!

**What's included:**
- Website navigation and screenshot capture
- Element interaction (clicking, typing, scrolling)
- Page content extraction and analysis
- Network request monitoring and analysis
- JavaScript execution within pages
- Console log capture and debugging
- Session recording capabilities
- Multi-tab and session management
- Browser profile management with persistent logins
- Network access controls and security settings

**No authentication needed:**
- All browser tools work locally without external accounts
- Uses Playwright for reliable browser automation
- Supports Chrome, Firefox, and Safari engines
- Automatic browser binary management
- No API keys or credentials required

**Ready-to-use features:**
- Headless or headed browser modes
- Mobile device emulation
- Custom user agents and viewport sizes
- Cookie and session persistence
- File upload and download handling
- PDF generation from web pages

**Performance optimizations:**
- Session reuse for efficiency
- Automatic resource cleanup
- Configurable timeouts and retry logic
- Memory-efficient page management`,
            steps: [
                {
                    title: 'Verify System Requirements',
                    description: 'Ensure your system has sufficient memory (4GB+ recommended) and disk space for browser automation',
                    optional: false
                },
                {
                    title: 'Browser Binary Check',
                    description: 'Playwright will automatically download browser binaries if needed on first use',
                    optional: true
                },
                {
                    title: 'Network Configuration',
                    description: 'If using corporate networks, ensure browser automation is allowed through firewalls',
                    optional: true
                },
                {
                    title: 'Configure Browser Profiles (Optional)',
                    description: 'Set up browser profiles for persistent logins and network access controls in the Browser tab',
                    optional: true
                },
                {
                    title: 'Test Basic Navigation',
                    description: 'Try navigating to a simple website to verify browser automation is working',
                    optional: false
                }
            ],
            verificationSteps: [
                'Test navigation to https://example.com',
                'Verify screenshot capture works',
                'Check element interaction functionality',
                'Confirm session management operates correctly',
                'Test browser profile creation and usage (if configured)'
            ],
            troubleshootingSteps: [
                'Check system memory availability (browser automation is memory-intensive)',
                'Verify disk space for browser binary downloads',
                'Check firewall settings allow browser processes',
                'For corporate networks: verify proxy settings',
                'Try clearing browser automation cache',
                'Restart the application if browser sessions seem stuck',
                'Check console logs for specific browser automation errors'
            ]
        };
    }
    async checkSetupStatus(context) {
        try {
            // Browser tools don't require external setup, so we check internal capabilities
            const activeSessions = this.sessionManager.sessions.size;
            // Test basic functionality by checking if we can create a session manager
            const canCreateSessions = !!this.sessionManager;
            // Get browser profile information
            const profiles = await this.browserProfileService.listProfiles();
            const profileCount = profiles.length;
            return {
                isConfigured: true, // Always configured - no external dependencies
                isAuthenticated: true, // No authentication required
                lastChecked: new Date(),
                capabilities: [
                    'Website Navigation',
                    'Element Interaction',
                    'Screenshot Capture',
                    'Content Extraction',
                    'Network Monitoring',
                    'JavaScript Execution',
                    'Console Log Capture',
                    'Session Management',
                    'Multi-tab Support',
                    'Recording Capabilities',
                    'Browser Profile Management',
                    'Network Access Controls'
                ],
                connectionInfo: {
                    activeSessions,
                    availableTools: this.tools.size,
                    sessionManagerReady: canCreateSessions,
                    browserProfiles: profileCount,
                    profileServiceReady: !!this.browserProfileService
                }
            };
        }
        catch (error) {
            return {
                isConfigured: false,
                isAuthenticated: false,
                lastChecked: new Date(),
                errors: [error instanceof Error ? error.message : 'Unknown browser setup error']
            };
        }
    }
    async initiateSetup(params, context) {
        try {
            const status = await this.checkSetupStatus(context);
            return {
                success: true,
                message: 'Browser automation tools are ready to use immediately! No additional setup required.',
                nextSteps: [
                    'Try navigating to a website using the browse_website tool',
                    'Capture a screenshot to verify functionality',
                    'Explore element interaction capabilities',
                    'Test content extraction features'
                ],
                status
            };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
            return {
                success: false,
                message: `Failed to verify browser setup: ${errorMessage}`,
                errors: [errorMessage],
                status: await this.checkSetupStatus(context)
            };
        }
    }
    async completeSetup(params, context) {
        try {
            // Test the browser automation by creating a temporary session
            const testSessionId = 'setup-verification-' + Date.now();
            try {
                const testSession = await this.sessionManager.getOrCreateSession(testSessionId, 'existing', false);
                // Clean up test session
                await this.sessionManager.closeSession(testSessionId);
                const status = await this.checkSetupStatus(context);
                return {
                    success: true,
                    message: 'Browser automation setup verified successfully! All tools are ready for use.',
                    status
                };
            }
            catch (error) {
                return {
                    success: false,
                    message: 'Browser automation test failed',
                    errors: [error instanceof Error ? error.message : 'Unknown test error'],
                    status: await this.checkSetupStatus(context)
                };
            }
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
            return {
                success: false,
                message: `Failed to complete browser setup: ${errorMessage}`,
                errors: [errorMessage],
                status: await this.checkSetupStatus(context)
            };
        }
    }
    async resetSetup(context) {
        try {
            // Close all active browser sessions
            await this.sessionManager.closeAllSessions();
            const status = await this.checkSetupStatus(context);
            return {
                success: true,
                message: 'Browser automation has been reset. All sessions have been closed and tools are ready for use.',
                status
            };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
            return {
                success: false,
                message: `Failed to reset browser setup: ${errorMessage}`,
                errors: [errorMessage],
                status: await this.checkSetupStatus(context)
            };
        }
    }
};
exports.BrowserProvider = BrowserProvider;
exports.BrowserProvider = BrowserProvider = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('BrowserProfileService')),
    __metadata("design:paramtypes", [browser_profile_service_1.BrowserProfileService])
], BrowserProvider);
