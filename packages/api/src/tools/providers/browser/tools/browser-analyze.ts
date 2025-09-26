import { CallToolResult, ToolExecutionContext } from '@aglit-ai/types';
import { FileStorageManager } from '../../../../services/core/file-storage-manager';
import { TerminalSecurityOptions, TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { BaseTool } from '../../../base-tool';
import { FileAndFolderAnalysisLLMActionTool, FileAndFolderAnalysisOptions } from '../../../file-and-folder-analysis-llm-action-tool';

export class BrowserAnalyzeTool extends BaseTool {
  private baseAnalysisTool: FileAndFolderAnalysisLLMActionTool;
  private storageManager: FileStorageManager;

  constructor() {
    super();
    this.storageManager = new FileStorageManager();
    // Create TerminalService for the base analysis tool
    const terminalService = new TerminalService(this.storageManager);
    this.baseAnalysisTool = new FileAndFolderAnalysisLLMActionTool(terminalService);
  }

  get name(): string {
    return 'Analyze Browser Session Data';
  }

  get id(): string {
    return 'browser_analyze';
  }

  get description(): string {
    return 'Analyze all captured browser session data including screenshots, network logs, console logs, and session files. Provide a query to get intelligent analysis of the browser automation session contents.';
  }

  get category(): string {
    return 'browser';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'Question or analysis request about the browser session data (required). Examples: "What errors occurred?", "Summarize the network activity", "What did the user do on this page?"'
        },
        focusArea: {
          type: 'string',
          description: 'Optional focus area to pay special attention to during analysis (e.g., "network errors", "console warnings", "user interactions").'
        },
        sessionId: {
          type: 'string',
          description: 'Browser session ID to analyze. If not provided, uses the default session.'
        },
        headless: {
          type: 'boolean',
          description: 'Run analysis in headless mode (background) or show terminal window for real-time analysis viewing',
          default: false
        }
      },
      required: ['query']
    };
  }

  validateArgs(args: any): void {
    if (!args.query || typeof args.query !== 'string') {
      throw new Error('query is required and must be a string');
    }
  }

  /**
   * Get the session folder path for browser captures with agent isolation
   */
  private async getSessionFolderPath(sessionId: string, agentId?: string): Promise<string> {
    return await this.storageManager.getBrowserSessionPath(sessionId, agentId);
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { query, focusArea, sessionId = 'default', headless = false } = args;

      console.log(`🔍 [BrowserAnalyzeTool] Analyzing browser session: ${sessionId} with query: ${query}`);

      // Get agent ID from context for isolation
      const agentId = context?.agentId;

      // Get the session folder path where browser data is stored
      const sessionFolderPath = await this.getSessionFolderPath(sessionId, agentId);

      // Get LLM provider from terminal profile or use default
      let provider: LLMProvider = 'claude'; // Default fallback

      // Try to get terminal profile from agent's security configuration
      if (context?.agentId) {
        try {
          // TODO: Get agent's security config containing terminalProfileId
          // For now, we'll need to implement agent service integration
          // const agentService = container.resolve(AgentService);
          // const agent = await agentService.getAgent(context.agentId);
          // const terminalProfileId = agent?.securityConfig?.terminalProfileId;

          // If terminalProfileId is available, get the LLM provider from terminal profile
          // const terminalProfileService = container.resolve(TerminalProfileService);
          // if (terminalProfileId) {
          //   const terminalProfile = await terminalProfileService.getProfile(terminalProfileId);
          //   if (terminalProfile?.settings?.securitySettings?.primaryProvider) {
          //     provider = terminalProfile.settings.securitySettings.primaryProvider;
          //   }
          // }

          console.log(`🔍 [BrowserAnalyzeTool] Using LLM provider: ${provider} for agent: ${context.agentId}`);
        } catch (error) {
          console.warn(`⚠️ [BrowserAnalyzeTool] Could not get terminal profile LLM provider, using default: ${provider}`, error);
        }
      }

      // Build security options for sandboxed execution
      const securityOptions: TerminalSecurityOptions = {
        allowedDirectories: [sessionFolderPath], // Only allow access to the session data folder
        allowedCommands: ['node', 'bash', 'sh', 'ls', 'cat', 'grep', 'find', 'head', 'tail', 'wc', 'sort', 'uniq', 'printf', 'echo'], // Essential commands for aglit execution and file analysis
        timeoutMs: 10000, // 30 second timeout for analysis
        enableNetworking: false, // Always disable networking for security
        workingDirectory: sessionFolderPath // Set working directory to session folder
      };

      // Build context description with browser session information as one string
      const contextDescription = `browser automation session data including screenshots, network request/response logs with headers and bodies, console logs and JavaScript errors, page interaction history, and session metadata. Session ID: ${sessionId}${agentId ? `, Agent ID: ${agentId}` : ''}. Analysis runs in sandboxed environment using Firejail with access restricted to browser session data folder only, network access disabled for security, and commands executed via aglit CLI with provider: ${provider}.`;

      // Prepare analysis options
      const analysisOptions: FileAndFolderAnalysisOptions = {
        folderPath: sessionFolderPath,
        query,
        contextDescription,
        timeoutMs: securityOptions.timeoutMs,
        focusArea,
        provider,
        securityOptions,
        headless
      };

      // Execute the analysis using the base tool
      return await this.baseAnalysisTool.analyzeFolder(analysisOptions);

    } catch (error: any) {
      console.error(`❌ [BrowserAnalyzeTool] Error:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Browser Session Analysis Error**

**Error:** ${error.message}

**Common issues:**
- Browser session does not exist or has no captured data
- Invalid query parameters
- Aglit CLI not installed or accessible
- Sandboxing restrictions

Use browser automation tools to capture data first, then analyze.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'browser_analyze',
          query: args.query,
          sessionId: args.sessionId,
          agentId: context?.agentId
        }
      };
    }
  }
}
