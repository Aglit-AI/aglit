import { CallToolResult, ToolExecutionContext } from '@aglit-ai/types';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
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
    return 'Analyze Page';
  }

  get id(): string {
    return 'browser_analyze';
  }

  get description(): string {
    return 'Analyze all captured browser session data including screenshots, network logs with complete request/response data, console logs, and session files. Network logs individual files with complete HTTP request/response data including headers, bodies, and metadata - perfect for reconstructing API calls as CURL commands or fiding where to click on page. Provide a query to get intelligent analysis of the browser automation session contents. Some analysis might take longer than 30 seconds. In those situations, use the continueFromBefore flag with the same query';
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
        sessionId: {
          type: 'string',
          description: 'Browser session ID to analyze. If not provided, uses the default session.'
        },
        headless: {
          type: 'boolean',
          description: 'Run analysis in headless mode (background) or show terminal window for real-time analysis viewing',
          default: true
        },
        continueFromBefore: {
          type: 'boolean',
          description: 'Check the status of a previous analysis session instead of running a new analysis. Use with sessionId and the same query to view results.',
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
   * Falls back to default when agentId is not provided
   */
  private async getSessionFolderPath(sessionId: string, agentId: string): Promise<string> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    const sessionPath = await this.storageManager.getBrowserSessionPath(sessionId, agentId);

    console.log(`🔍 [BrowserAnalyzeTool] Using session path for agent '${agentId}': ${sessionPath}`);
    return sessionPath;
  }

  /**
   * Save current browser session logs to disk for analysis
   */
  private async saveCurrentSessionLogs(sessionId: string, sessionPath: string): Promise<void> {
    try {
      // Get the browser service from the container to access session data
      const { container } = require('tsyringe');
      const browserService = container.resolve('BrowserService');

      // Trigger on-demand trace dump for comprehensive analysis
      console.log(`🔍 [BrowserAnalyzeTool] Triggering trace dump for comprehensive analysis...`);
      await browserService.triggerAnalysisTraceDump(sessionId);

      // Get the current session
      const session = browserService.getSession(sessionId);
      if (session) {
        // Ensure session directory exists
        await fsPromises.mkdir(sessionPath, { recursive: true });

        // Prepare file paths
        const networkLogsPath = path.join(sessionPath, 'network-logs.json');
        const consoleLogsPath = path.join(sessionPath, 'console-logs.json');

        // Write both files in parallel
        await Promise.all([
          fsPromises.writeFile(
            networkLogsPath,
            JSON.stringify(session.networkLogs, null, 2),
            'utf-8'
          ),
          fsPromises.writeFile(
            consoleLogsPath,
            JSON.stringify(session.consoleLogs, null, 2),
            'utf-8'
          )
        ]);

        console.log(`📝 [BrowserAnalyzeTool] Saved ${session.networkLogs.length} network logs and ${session.consoleLogs.length} console logs to ${sessionPath}`);
      } else {
        console.log(`⚠️ [BrowserAnalyzeTool] No active session found for ${sessionId}, will check for existing files in ${sessionPath}`);
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserAnalyzeTool] Failed to save session logs:`, error);
    }
  }

  /**
   * Check the status of a previous analysis session by looking at tmux sessions
   */
  private async checkAnalysisStatus(sessionId: string, query: string, agentId: string): Promise<CallToolResult> {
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
- Run \`browser_analyze\` without \`continueFromBefore: true\` to start a new analysis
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
    // Get agent ID from context for isolation (define outside try block for catch access)
    const agentId = context?.agentId;
    if (!agentId) {
      throw new Error('Agent ID is required for browser analysis tool');
    }

    try {
      this.validateArgs(args);

      const { query, focusArea, sessionId = 'default', headless = false, continueFromBefore = false } = args;

      // If continueFromBefore is true, check the terminal session status instead of running new analysis
      if (continueFromBefore) {
        return await this.checkAnalysisStatus(sessionId, query, agentId);
      }

      console.log(`🔍 [BrowserAnalyzeTool] Analyzing browser session: ${sessionId} with query: ${query}`);

      // Get session folder path (agent-specific)
      const sessionFolderPath = await this.getSessionFolderPath(sessionId, agentId);

      console.log(`🔍 [BrowserAnalyzeTool] Session details:`, {
        sessionId,
        agentId,
        sessionPath: sessionFolderPath
      });

      // Save current session logs to disk before analysis
      await this.saveCurrentSessionLogs(sessionId, sessionFolderPath);

      // Check what files exist in the session directory
      try {
        const files = await fsPromises.readdir(sessionFolderPath);
        console.log(`📁 [BrowserAnalyzeTool] Files in session directory: ${files.join(', ')}`);
      } catch (error) {
        console.log(`📁 [BrowserAnalyzeTool] Session directory does not exist or is empty: ${sessionFolderPath}`);
      }

      // Get LLM provider from terminal profile or use default
      let provider: LLMProvider = 'claude'; // Default fallback

      // Try to get terminal profile from agent's security configuration
      if (agentId) {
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

      // Build security options for sandboxed execution - allow access to agent-specific session path
      const allowedDirectories = [sessionFolderPath];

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

      // Import PathManager to get correct executable paths
      const { PathManager } = require('@aglit-ai/types');
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const aglitCliPath = PathManager.getAglitCliPath();

      console.log(`🔍 [BrowserAnalyzeTool] Using node: ${nodeExecutable}, aglit: ${aglitCliPath}`);

      const securityOptions: TerminalSecurityOptions = {
        allowedDirectories, // Allow access to agent-specific session path
        allowedCommands: [nodeExecutable, aglitCliPath, 'bash', 'sh', 'ls', 'cat', 'grep', 'find', 'head', 'tail', 'wc', 'sort', 'uniq', 'printf', 'echo'], // Use full paths for executables
        timeoutMs: 60000, // 60 second timeout for analysis
        enableNetworking: false, // Always disable networking for security
        workingDirectory: sessionFolderPath // Set working directory to session folder
      };

      // Build context description with browser session information as one string
      const contextDescription = `browser automation session data including screenshots, network request/response logs with complete HTTP data, console logs and JavaScript errors, page interaction history, and session metadata. Network logs contain 1000+ individual files in structured format with complete REQUEST (URL, method, headers, body) and RESPONSE (status, headers, body) sections plus metadata - ideal for reconstructing API calls as CURL commands. Each network request file follows format: REQUEST section with full URL/method/headers/body, RESPONSE section with status/headers/body, and metadata with size/ID. Session ID: ${sessionId}, Agent ID: ${agentId}. Analysis runs in sandboxed environment using Firejail with access restricted to browser session data folder only, network access disabled for security, and commands executed via aglit CLI with provider: ${provider}.`;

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
          agentId: agentId
        }
      };
    }
  }
}
