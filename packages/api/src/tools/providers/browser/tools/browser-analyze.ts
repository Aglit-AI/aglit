import { CallToolResult, ToolExecutionContext } from '@aglit-ai/types';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';
import { FileStorageManager } from '../../../../services/core/file-storage-manager';
import { TerminalSecurityOptions, TerminalService } from '../../../../services/core/terminal-service';
import { UserInformationService } from '../../../../services/user/user-information-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { BaseTool } from '../../../base-tool';
import { FileAndFolderAnalysisLLMActionTool, FileAndFolderAnalysisOptions } from '../../../file-and-folder-analysis-llm-action-tool';

@injectable()
export class BrowserAnalyzeTool extends BaseTool {
  private baseAnalysisTool: FileAndFolderAnalysisLLMActionTool;
  private storageManager: FileStorageManager;

  constructor(
    @inject('BrowserService') private browserService: BrowserService,
    @inject('UserInformationService') private userInformationService: UserInformationService
  ) {
    super();
    this.storageManager = new FileStorageManager();
    // Create TerminalService for the base analysis tool
    const terminalService = new TerminalService(this.storageManager);
    this.baseAnalysisTool = new FileAndFolderAnalysisLLMActionTool(terminalService, userInformationService);
  }

  get name(): string {
    return 'Analyze Page';
  }

  get id(): string {
    return 'browser_analyze';
  }

  get description(): string {
    return 'Provide a query to get intelligent analysis of the browser session data (i.e. find the X, Y coordinates of the Play button, find me the API for listing products as a CURL request, etc.). Some analysis might take longer than 30 seconds. In those situations, use the continueFromBefore flag with the same query';
  }

  get shortDescription(): string {
    return 'Analyze browser session data with AI';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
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
      required: ['query', 'sessionId']
    };
  }

  validateArgs(args: any): void {
    if (!args.query || typeof args.query !== 'string') {
      throw new Error('query is required and must be a string');
    }
  }

  /**
   * Get the session folder path for browser analysis
   * Works with existing session structure containing JSON files and trace data
   */
  private async getSessionFolderPath(sessionId: string, agentId: string): Promise<string> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    const sessionPath = await this.getBrowserSessionPath(sessionId, agentId);

    console.log(`🔍 [BrowserAnalyzeTool] Using session path for agent '${agentId}': ${sessionPath}`);
    return sessionPath;
  }

  /**
   * Get or create browser session directory path
   * @param sessionId Browser session ID
   * @param agentId Agent ID for session isolation
   * @returns Full path to the session directory
   */
  private async getBrowserSessionPath(sessionId: string, agentId: string): Promise<string> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session path');
    }

    // Get the base user data path from storage manager
    const baseUserDataPath = this.storageManager.userDataPath;
    const sessionPath = path.join(baseUserDataPath, 'browser-sessions', agentId, sessionId);

    // Ensure directory exists
    await fsPromises.mkdir(sessionPath, { recursive: true });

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

        // Capture fresh screenshot for analysis (especially important when recording)
        console.log(`📸 [BrowserAnalyzeTool] Capturing fresh screenshot for analysis...`);
        const screenshotPromise = browserService.captureScreenshot(sessionId, sessionPath);

        // Write all files in parallel including screenshot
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
          ),
          screenshotPromise
        ]);

        console.log(`📝 [BrowserAnalyzeTool] Saved ${session.networkLogs.length} network logs, ${session.consoleLogs.length} console logs, and fresh screenshot to ${sessionPath}`);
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

      console.log(`🔍 [BrowserAnalyzeTool] Analysis details:`, {
        sessionId,
        agentId,
        sessionPath: sessionFolderPath
      });

      // Save current session logs and capture fresh screenshot for analysis
      console.log(`🔄 [BrowserAnalyzeTool] Saving current session data and capturing fresh screenshot for session: ${sessionId}`);
      try {
        await this.saveCurrentSessionLogs(sessionId, sessionFolderPath);
        console.log(`✅ [BrowserAnalyzeTool] Session data and screenshot captured for session: ${sessionId}`);
      } catch (saveError) {
        console.warn(`⚠️ [BrowserAnalyzeTool] Failed to save current session data, continuing with existing data:`, saveError);
        // Continue anyway - might be analyzing existing session data
      }

      // Check what files exist in the session directory
      try {
        const files = await fsPromises.readdir(sessionFolderPath);
        console.log(`📁 [BrowserAnalyzeTool] Session files: ${files.join(', ')}`);

        if (files.length === 0) {
          return {
            content: [{
              type: 'text',
              text: `**No Session Data Found**\n\nNo files found in session '${sessionId}'. \n\n**Possible reasons:**\n- No browser automation has been performed yet\n- Session data hasn't been captured properly\n- Wrong session ID provided\n\n**Next steps:**\n- Use browser automation tools to navigate and capture data first\n- Verify the session ID is correct`
            }],
            isError: true,
            _meta: {
              toolName: 'browser_analyze',
              sessionId,
              agentId,
              error: 'No session data found'
            }
          };
        }
      } catch (error) {
        console.log(`📁 [BrowserAnalyzeTool] Session directory does not exist: ${sessionFolderPath}`);
        return {
          content: [{
            type: 'text',
            text: `**Session Directory Not Found**\n\nNo session directory found for session '${sessionId}'. \n\n**Error:** ${error instanceof Error ? error.message : 'Unknown error'}\n\n**Expected path:** ${sessionFolderPath}\n\n**Next steps:**\n- Use browser automation tools to navigate and capture data first\n- Verify the session ID and agent ID are correct`
          }],
          isError: true,
          _meta: {
            toolName: 'browser_analyze',
            sessionId,
            agentId,
            error: 'Session directory not found'
          }
        };
      }

      // Get LLM provider from terminal profile or use default
      let provider: LLMProvider = 'default'; // Will resolve to user's preferred provider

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

      // Build security options for sandboxed execution - allow access to session folder
      const allowedDirectories = [sessionFolderPath];

      // Handle symlinks if any directories are symlinks
      const fs = require('fs');
      if (fs.existsSync(sessionFolderPath)) {
        const stat = fs.lstatSync(sessionFolderPath);
        if (stat.isSymbolicLink()) {
          const targetPath = fs.readlinkSync(sessionFolderPath);
          const resolvedPath = path.resolve(path.dirname(sessionFolderPath), targetPath);
          allowedDirectories.push(resolvedPath);
          console.log(`🔍 [BrowserAnalyzeTool] Added symlink target to allowed directories: ${resolvedPath}`);
        }
      }

      // Import PathManager to get correct executable paths
      const { PathManager } = require('@aglit-ai/types');
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const aglitCliPath = PathManager.getAglitCliPath();

      console.log(`🔍 [BrowserAnalyzeTool] Using node: ${nodeExecutable}, aglit: ${aglitCliPath}`);

      const securityOptions: TerminalSecurityOptions = {
        allowedDirectories, // Allow access to session folder
        allowedCommands: [nodeExecutable, aglitCliPath, 'bash', 'sh', 'ls', 'cat', 'grep', 'find', 'head', 'tail', 'wc', 'sort', 'uniq', 'printf', 'echo'], // Use full paths for executables
        enableNetworking: false, // Always disable networking for security
        workingDirectory: sessionFolderPath // Set working directory to session folder
      };

      // Build context description for browser session data
      const contextDescription = `browser automation session data with ORGANIZED STRUCTURE:

      CURRENT PAGE (session root):
      - network-requests/ folder: Individual HTTP files with complete REQUEST/RESPONSE data (001-GET-example.com.txt, 002-POST-api.txt, etc.)
      - console-logs.json: Browser console messages as single manageable file
      - page-metadata.json: Page metadata and session info
      - screenshot.png: Visual capture of current page. Useful for getting x, y coordiantes for where to perform page clicks

      HISTORICAL PAGES:
      - history/ folder: Previous page visits in timestamped folders, each containing:
        - network-requests/ folder with individual HTTP files
        - console-logs.json for that visit
        - page-metadata.json for that visit
        - screenshot.png for that visit

      Network files contain complete HTTP data (URL, method, headers, body, status, response) ideal for API reconstruction. When reconstructing APIs, make sure to use all the same query params. Things like crumb, token, and etc. may often be required. You MUST include them`;

      // Prepare analysis options for session folder
      const analysisOptions: FileAndFolderAnalysisOptions = {
        folderPath: sessionFolderPath,
        query,
        contextDescription,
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
