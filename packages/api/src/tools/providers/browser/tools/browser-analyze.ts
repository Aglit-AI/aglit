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
    return 'Analyze all captured browser session data including screenshots, network logs with complete request/response data, console logs, and session files. Network logs contain 1000+ individual files with complete HTTP request/response data including headers, bodies, and metadata - perfect for reconstructing API calls as CURL commands. Provide a query to get intelligent analysis of the browser automation session contents.';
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
        },
        checkStatus: {
          type: 'boolean',
          description: 'Check the status of a previous analysis session instead of running a new analysis. Use with sessionId to view results.',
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
   * Falls back to default path if agent-specific path doesn't have capture data
   */
  private async getSessionFolderPath(sessionId: string, agentId?: string): Promise<string> {
    // If no agentId provided, use default path
    if (!agentId) {
      return await this.storageManager.getBrowserSessionPath(sessionId, agentId);
    }

    // Try both agent-specific and default paths to see which has data
    const agentPath = await this.storageManager.getBrowserSessionPath(sessionId, agentId);
    const defaultPath = await this.storageManager.getBrowserSessionPath(sessionId, undefined);

    // Check if default path has capture data
    const fs = require('fs');
    const path = require('path');
    const defaultCapturesPath = path.join(defaultPath, 'captures');
    const hasDefaultData = fs.existsSync(defaultCapturesPath) && fs.readdirSync(defaultCapturesPath).length > 0;

    // Check if agent path has real capture data (not just symlinks)
    const agentCapturesPath = path.join(agentPath, 'captures');
    let hasAgentData = false;
    if (fs.existsSync(agentCapturesPath)) {
      const stat = fs.lstatSync(agentCapturesPath);
      hasAgentData = !stat.isSymbolicLink() && fs.readdirSync(agentCapturesPath).length > 0;
    }

    // Use the path that actually has capture data
    if (hasDefaultData && !hasAgentData) {
      console.log(`🔍 [BrowserAnalyzeTool] Using default path (has capture data): ${defaultPath}`);
      return defaultPath;
    } else if (hasAgentData) {
      console.log(`🔍 [BrowserAnalyzeTool] Using agent-specific path (has capture data): ${agentPath}`);
      return agentPath;
    } else {
      // No capture data found, prefer default path for consistency
      console.log(`🔍 [BrowserAnalyzeTool] No capture data found, using default path: ${defaultPath}`);
      return defaultPath;
    }
  }

  /**
   * Check the status of a previous analysis session by looking at tmux sessions
   */
  private async checkAnalysisStatus(sessionId: string, query: string, agentId?: string): Promise<CallToolResult> {
    const { exec } = require('child_process');

    try {
      console.log(`🔍 [BrowserAnalyzeTool] Checking analysis status for session: ${sessionId}`);

      // Look for tmux sessions related to this analysis
      const tmuxSessions = await new Promise<string[]>((resolve, reject) => {
        exec('tmux list-sessions', (error: any, stdout: string, stderr: string) => {
          if (error) {
            resolve([]); // No sessions found
          } else {
            const sessions = stdout.trim().split('\n')
              .filter(line => line.length > 0)
              .map(line => line.split(':')[0]);
            resolve(sessions);
          }
        });
      });

      // Find sessions that might be related to this analysis
      const relatedSessions = tmuxSessions.filter(session =>
        session.includes('aglit-session') || session.includes(sessionId)
      );

      if (relatedSessions.length === 0) {
        return {
          content: [{
            type: 'text',
            text: `**No Active Analysis Sessions Found**

**Session ID:** ${sessionId}
**Query:** "${query}"

**Status:** No terminal sessions are currently running for this analysis.

**Possible reasons:**
- Analysis has completed and terminal was closed
- No analysis has been started yet for this session
- Analysis failed to start

**Next steps:**
- Run \`browser_analyze\` without \`checkStatus: true\` to start a new analysis
- Use \`headless: false\` to open a terminal window for real-time viewing`
          }],
          isError: false,
          _meta: {
            toolName: 'browser_analyze',
            action: 'check_status',
            sessionId,
            query,
            agentId,
            activeSessions: 0
          }
        };
      }

      // Get content from the most recent session
      const latestSession = relatedSessions[relatedSessions.length - 1];

      const sessionContent = await new Promise<string>((resolve, reject) => {
        exec(`tmux capture-pane -t "${latestSession}" -p`, (error: any, stdout: string, stderr: string) => {
          if (error) {
            reject(error);
          } else {
            resolve(stdout.trim());
          }
        });
      });

      // Analyze the session content to determine status
      const isCompleted = sessionContent.includes('Claude CLI session ended successfully') ||
                         sessionContent.includes('✅') ||
                         sessionContent.includes('Analysis complete');

      const isRunning = sessionContent.includes('🚀 Starting Claude CLI') && !isCompleted;

      const hasError = sessionContent.includes('❌') ||
                      sessionContent.includes('Error') ||
                      sessionContent.includes('Failed');

      let status = 'unknown';
      let statusEmoji = '❓';
      let statusDescription = '';

      if (isCompleted && !hasError) {
        status = 'completed';
        statusEmoji = '✅';
        statusDescription = 'Analysis completed successfully';
      } else if (isRunning) {
        status = 'running';
        statusEmoji = '🔄';
        statusDescription = 'Analysis is currently running';
      } else if (hasError) {
        status = 'error';
        statusEmoji = '❌';
        statusDescription = 'Analysis encountered an error';
      } else {
        status = 'unknown';
        statusEmoji = '❓';
        statusDescription = 'Analysis status unclear';
      }

      // Extract any analysis results if completed
      let analysisResults = '';
      if (isCompleted) {
        // Try to extract the analysis content between the prompt and completion
        const lines = sessionContent.split('\n');
        let captureResults = false;
        const resultLines: string[] = [];

        for (const line of lines) {
          if (line.includes('🚀 Starting Claude CLI')) {
            captureResults = true;
            continue;
          }
          if (line.includes('Claude CLI session ended successfully')) {
            captureResults = false;
            break;
          }
          if (captureResults && line.trim() && !line.includes('[Aglit CLI]')) {
            resultLines.push(line);
          }
        }

        if (resultLines.length > 0) {
          analysisResults = resultLines.join('\n').trim();
        }
      }

      return {
        content: [{
          type: 'text',
          text: `**Analysis Session Status** ${statusEmoji}

**Session ID:** ${sessionId}
**Query:** "${query}"
**Terminal Session:** ${latestSession}
**Status:** ${statusDescription}

---

${isCompleted && analysisResults ? `**Analysis Results:**

${analysisResults}

---

` : ''}**Current Terminal Output:**

\`\`\`
${sessionContent}
\`\`\`

---

**Session Info:**
- **Active terminal sessions:** ${relatedSessions.length}
- **Latest session:** ${latestSession}
- **Status:** ${status}
- **Last checked:** ${new Date().toISOString()}

${isRunning ? '💡 **Tip:** Analysis is still running. Check again in a moment for updates.' : ''}
${isCompleted ? '💬 **Tip:** You can send follow-up commands by typing in the terminal window.' : ''}
${status === 'unknown' ? '🔍 **Tip:** Run a new analysis if needed with \`headless: false\` to see progress.' : ''}`
        }],
        isError: false,
        _meta: {
          toolName: 'browser_analyze',
          action: 'check_status',
          sessionId,
          query,
          agentId,
          status,
          isCompleted,
          isRunning,
          hasError,
          activeSessions: relatedSessions.length,
          latestSession,
          analysisResults: analysisResults.substring(0, 500)
        }
      };

    } catch (error: any) {
      console.error(`❌ [BrowserAnalyzeTool] Error checking analysis status:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Status Check Error**

**Error:** ${error.message}

**Session ID:** ${sessionId}
**Query:** "${query}"

Could not check the analysis status. This may be due to:
- Terminal session access issues
- Tmux not available
- Permission problems

**Next steps:**
- Try running a new analysis with \`browser_analyze\`
- Use \`headless: false\` to see the analysis in real-time`
        }],
        isError: true,
        _meta: {
          toolName: 'browser_analyze',
          action: 'check_status',
          sessionId,
          query,
          agentId,
          error: error.message
        }
      };
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { query, focusArea, sessionId = 'default', headless = false, checkStatus = false } = args;

      // If checkStatus is true, check the terminal session status instead of running new analysis
      if (checkStatus) {
        return await this.checkAnalysisStatus(sessionId, query, context?.agentId);
      }

      console.log(`🔍 [BrowserAnalyzeTool] Analyzing browser session: ${sessionId} with query: ${query}`);

      // Get agent ID from context for isolation
      const agentId = context?.agentId;

      // Get both potential session folder paths for security allowlist
      const agentSessionPath = await this.storageManager.getBrowserSessionPath(sessionId, agentId);
      const defaultSessionPath = await this.storageManager.getBrowserSessionPath(sessionId, undefined);

      // Get the actual session folder path where browser data is stored
      const sessionFolderPath = await this.getSessionFolderPath(sessionId, agentId);

      console.log(`🔍 [BrowserAnalyzeTool] Session paths:`, {
        agentPath: agentSessionPath,
        defaultPath: defaultSessionPath,
        actualPath: sessionFolderPath
      });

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

      // Build security options for sandboxed execution - allow access to both potential session paths
      const allowedDirectories = [sessionFolderPath];
      if (agentSessionPath !== sessionFolderPath) {
        allowedDirectories.push(agentSessionPath);
      }
      if (defaultSessionPath !== sessionFolderPath) {
        allowedDirectories.push(defaultSessionPath);
      }

      // Also allow access to captures directories to handle symlinks
      const fs = require('fs');
      const path = require('path');
      const capturesPath = path.join(sessionFolderPath, 'captures');
      if (fs.existsSync(capturesPath)) {
        // If it's a symlink, resolve and add the target
        const stat = fs.lstatSync(capturesPath);
        if (stat.isSymbolicLink()) {
          const targetPath = fs.readlinkSync(capturesPath);
          const resolvedPath = path.resolve(path.dirname(capturesPath), targetPath);
          allowedDirectories.push(resolvedPath);
          console.log(`🔍 [BrowserAnalyzeTool] Added symlink target to allowed directories: ${resolvedPath}`);
        }
        allowedDirectories.push(capturesPath);
      }

      // Add the captures directory from default path as well
      const defaultCapturesPath = path.join(defaultSessionPath, 'captures');
      if (fs.existsSync(defaultCapturesPath) && !allowedDirectories.includes(defaultCapturesPath)) {
        allowedDirectories.push(defaultCapturesPath);
      }

      // Import PathManager to get correct executable paths
      const { PathManager } = require('@aglit-ai/types');
      const nodeExecutable = PathManager.getSystemNodeExecutablePath();
      const aglitCliPath = PathManager.getAglitCliPath();

      console.log(`🔍 [BrowserAnalyzeTool] Using node: ${nodeExecutable}, aglit: ${aglitCliPath}`);

      const securityOptions: TerminalSecurityOptions = {
        allowedDirectories, // Allow access to both agent and default session paths
        allowedCommands: [nodeExecutable, aglitCliPath, 'bash', 'sh', 'ls', 'cat', 'grep', 'find', 'head', 'tail', 'wc', 'sort', 'uniq', 'printf', 'echo'], // Use full paths for executables
        timeoutMs: 30000, // 30 second timeout for analysis
        enableNetworking: false, // Always disable networking for security
        workingDirectory: sessionFolderPath // Set working directory to session folder
      };

      // Build context description with browser session information as one string
      const contextDescription = `browser automation session data including screenshots, network request/response logs with complete HTTP data, console logs and JavaScript errors, page interaction history, and session metadata. Network logs contain 1000+ individual files in structured format with complete REQUEST (URL, method, headers, body) and RESPONSE (status, headers, body) sections plus metadata - ideal for reconstructing API calls as CURL commands. Each network request file follows format: REQUEST section with full URL/method/headers/body, RESPONSE section with status/headers/body, and metadata with size/ID. Session ID: ${sessionId}${agentId ? `, Agent ID: ${agentId}` : ''}. Analysis runs in sandboxed environment using Firejail with access restricted to browser session data folder only, network access disabled for security, and commands executed via aglit CLI with provider: ${provider}.`;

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
