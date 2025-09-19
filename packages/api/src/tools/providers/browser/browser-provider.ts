import { CallToolResult } from '@aglit-ai/types';
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry';
import { SetupConfig, SetupStatus, SetupResult, SetupContext, ManualSetupConfig } from '@aglit-ai/types';
import { injectable, inject } from 'tsyringe';
import { BrowserSessionManager } from './session-manager';
import { BrowserSession } from './types';
import { BrowserTool } from './base-browser-tool';
import { BackgroundExecutionManager } from '../../../services/background-execution-manager';
import { BrowserProfileService } from '../../../services/browser-profile-service';
import { AgentManagementService } from '../../../services/agent-management-service';
import { ToolExecutionOptions } from '@aglit-ai/types';
import { BrowseWebsiteTool } from './tools/browse-website';
import { BrowserAnalysisTool } from './tools/browser-analysis';
import { SearchNetworkLogsTool } from './tools/search-network-logs';
import { ExtractPageContentTool } from './tools/extract-page-content';
import { ExecuteJavaScriptTool } from './tools/execute-javascript';
import { GetConsoleLogsTool } from './tools/get-console-logs';

@injectable()
export class BrowserProvider implements ToolProvider {
  name = 'browser-provider';
  requiresAuth = false;
  private sessionManager: BrowserSessionManager;
  private backgroundManager: BackgroundExecutionManager;
  private tools: Map<string, BrowserTool> = new Map();

  constructor(
    @inject('BrowserProfileService') private browserProfileService: BrowserProfileService,
    @inject('AgentManagementService') private agentManagementService: AgentManagementService
  ) {
    this.sessionManager = new BrowserSessionManager(this.browserProfileService);
    this.backgroundManager = new BackgroundExecutionManager({
      defaultTimeout: 5000, // 5 seconds default for browser operations
      maxConcurrentExecutions: 5, // Allow multiple browser operations concurrently
      cleanupInterval: 300000 // 5 minutes cleanup interval
    });

    // Register all browser tools dynamically
    this.registerTools([
      BrowseWebsiteTool,
      BrowserAnalysisTool,
      SearchNetworkLogsTool,
      ExtractPageContentTool,
      ExecuteJavaScriptTool,
      GetConsoleLogsTool
    ]);

    console.log(`🔧 [ModularBrowserProvider] Initialized with ${this.tools.size} browser automation tools`);
  }

  /**
   * Get browser profile from agent security configuration
   */
  private async getBrowserProfileFromAgent(context?: ToolExecutionContext, userSpecifiedProfile?: string): Promise<string | undefined> {
    // If user explicitly specified a profile, use that
    if (userSpecifiedProfile) {
      return userSpecifiedProfile;
    }

    // If no agent context, fall back to default
    if (!context?.agentId) {
      return undefined;
    }

    try {
      const agent = await this.agentManagementService.getAgent(context.agentId);
      return agent?.securityConfig?.browserProfileId;
    } catch (error) {
      console.warn(`⚠️ [BrowserProvider] Failed to get agent security config for ${context.agentId}:`, error);
      return undefined;
    }
  }

  /**
   * Register browser tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        console.log(`🔧 [BrowserProvider] Attempting to register tool class:`, ToolClass?.name || 'undefined');
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }
        const tool = new ToolClass();

        // Validate that tool implements the BrowserTool interface properly
        if (!tool.name || !tool.description || !tool.inputSchema || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} does not implement BrowserTool interface properly. Missing: ${[
            !tool.name && 'name',
            !tool.description && 'description',
            !tool.inputSchema && 'inputSchema',
            typeof tool.execute !== 'function' && 'execute method'
          ].filter(Boolean).join(', ')
            }`);
        }

        this.tools.set(tool.id, tool);
        console.log(`✅ [ModularBrowserProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(`❌ [ModularBrowserProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(toolName: string, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Extract execution options from args
      const executionOptions: ToolExecutionOptions = {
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
            const headless = toolArgs.headless !== undefined ? toolArgs.headless : true;
            const browserProfile = await this.getBrowserProfileFromAgent(context, toolArgs.browserProfile);
            const session = await this.sessionManager.getOrCreateSession(sessionId, 'existing', headless, browserProfile);
            return await tool.execute(session, toolArgs);
          };

          const execution = await this.backgroundManager.startBackgroundExecution(
            toolName,
            toolArgs,
            executeFunction,
            {
              ...executionOptions,
              userId: context.userId,
              chatId: context.chatId,
              agentId: context.agentId,
              timeout_ms: executionOptions.timeout_ms || (tool as any).suggestedTimeout || 5000
            }
          );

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
        const headless = toolArgs.headless !== undefined ? toolArgs.headless : true;
        const browserProfile = await this.getBrowserProfileFromAgent(context, toolArgs.browserProfile);
        const session = await this.sessionManager.getOrCreateSession(sessionId, 'existing', headless, browserProfile);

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

        const execution = await this.backgroundManager.startBackgroundExecution(
          toolName,
          toolArgs,
          executeFunction,
          {
            ...executionOptions,
            userId: context.userId,
            chatId: context.chatId,
            agentId: context.agentId,
            timeout_ms: executionOptions.timeout_ms || (tool as any).suggestedTimeout || 5000
          }
        );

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

    } catch (error) {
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
  async cleanupConversation(chatId: string) {
    this.backgroundManager.cleanupConversation(chatId);
  }

  /**
   * Get background execution manager for monitoring tools
   */
  getBackgroundManager(): BackgroundExecutionManager {
    return this.backgroundManager;
  }

  // ToolProvider interface implementation
  getTools(): Tool[] {
    const tools = Array.from(this.tools.values()).map(tool => ({
      id: tool.id, // Use the tool's id (e.g., 'browse_website')
      name: tool.name, // Use the tool's display name (e.g., 'Browse Website')
      description: tool.description,
      category: 'Browser Automation',
      inputSchema: tool.inputSchema as any, // Cast to avoid complex schema type issues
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
      } as any,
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
      } as any,
      providerId: this.name
    });

    return tools;
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  // Setup system implementation
  getSetupConfig(): ManualSetupConfig {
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

  async checkSetupStatus(context?: SetupContext): Promise<SetupStatus> {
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
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown browser setup error']
      };
    }
  }

  async initiateSetup(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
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
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to verify browser setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }

  async completeSetup(params: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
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
      } catch (error) {
        return {
          success: false,
          message: 'Browser automation test failed',
          errors: [error instanceof Error ? error.message : 'Unknown test error'],
          status: await this.checkSetupStatus(context)
        };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete browser setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Close all active browser sessions
      await this.sessionManager.closeAllSessions();

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'Browser automation has been reset. All sessions have been closed and tools are ready for use.',
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset browser setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }
}