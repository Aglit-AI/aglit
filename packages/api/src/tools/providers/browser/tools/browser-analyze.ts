import { CallToolResult, ToolExecutionContext } from '@aglit-ai/types';
import { FileStorageManager } from '../../../../services/core/file-storage-manager';
import { TerminalSecurityOptions, TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { FileAndFolderAnalysisLLMActionTool, FileAndFolderAnalysisOptions } from '../../../file-and-folder-analysis-llm-action-tool';
import { BaseTool } from '../../../base-tool';
import { BrowserSession } from '../types';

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
  private getSessionFolderPath(sessionId: string, agentId?: string): string {
    const userData = this.storageManager.userDataPath;
    const baseDir = agentId
      ? `${userData}/browser-sessions/${agentId}/${sessionId}`
      : `${userData}/browser-sessions/default/${sessionId}`;
    return baseDir;
  }

  async execute(session: BrowserSession, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { query, focusArea, sessionId = 'default' } = args;

      console.log(`🔍 [BrowserAnalyzeTool] Analyzing browser session: ${sessionId} with query: ${query}`);

      // Get agent ID from context for isolation
      const agentId = context?.agentId || session.agentId;

      // Get the session folder path where browser data is stored
      const sessionFolderPath = this.getSessionFolderPath(sessionId, agentId);

      // Use default provider (can be extended to use browser profile settings in the future)
      const provider: LLMProvider = 'claude';

      // Build security options for sandboxed execution
      const securityOptions: TerminalSecurityOptions = {
        allowedDirectories: [sessionFolderPath], // Only allow access to the session data folder
        allowedCommands: ['aglit', 'node', 'bash', 'sh'], // Essential commands for aglit execution
        timeoutMs: 60000, // 60 second timeout
        enableNetworking: false, // Always disable networking for security
        workingDirectory: sessionFolderPath // Set working directory to session folder
      };

      // Build context description with browser session information as one string
      const contextDescription = `browser automation session data including screenshots, network request/response logs with headers and bodies, console logs and JavaScript errors, page interaction history, and session metadata. Session ID: ${session.sessionId}, Profile Mode: ${session.profileMode}, Network Logs: ${session.networkLogs.length} entries, Console Logs: ${session.consoleLogs.length} entries${agentId ? `, Agent ID: ${agentId}` : ''}. Analysis runs in sandboxed environment using Firejail with access restricted to browser session data folder only, network access disabled for security, and commands executed via aglit CLI with provider: ${provider}.`;

      // Prepare analysis options
      const analysisOptions: FileAndFolderAnalysisOptions = {
        folderPath: sessionFolderPath,
        query,
        contextDescription,
        timeoutMs: securityOptions.timeoutMs,
        focusArea,
        provider,
        securityOptions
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
