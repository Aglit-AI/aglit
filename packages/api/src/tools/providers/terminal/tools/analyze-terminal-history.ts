import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { FileAndFolderAnalysisLLMActionTool } from '../../../file-and-folder-analysis-llm-action-tool';
import { TerminalSessionManager } from '../terminal-session-manager';

export class AnalyzeTerminalHistoryTool {
  private baseAnalysisTool: FileAndFolderAnalysisLLMActionTool;

  constructor(private terminalService: TerminalService) {
    this.baseAnalysisTool = new FileAndFolderAnalysisLLMActionTool(terminalService);
  }
  get name(): string {
    return 'Analyze Terminal History';
  }

  get id(): string {
    return 'analyze_terminal_history';
  }

  get description(): string {
    return 'Analyze terminal session history using the configured LLM provider within the sandboxed terminal environment. Provide a query about the terminal history and get intelligent analysis.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Terminal session ID from open_terminal tool (required).'
        },
        query: {
          type: 'string',
          description: 'Question or analysis request about the terminal history (required). Examples: "What errors occurred?", "Summarize the commands run", "What was the last successful command?"'
        }
      },
      required: ['sessionId', 'query']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId || typeof args.sessionId !== 'string') {
      throw new Error('sessionId is required and must be a string');
    }
    if (!args.query || typeof args.query !== 'string') {
      throw new Error('query is required and must be a string');
    }
  }

  async execute(sessionManager: TerminalSessionManager, args: any): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { sessionId, query } = args;

      console.log(`🔍 [AnalyzeTerminalHistoryTool] Analyzing history for session ${sessionId} with query: ${query}`);

      // Check if session exists
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `**Session Not Found**

Session ID \`${sessionId}\` does not exist or has been closed.

Use \`open_terminal\` to create a new session first.`
          }],
          isError: true,
          _meta: {
            error: 'Session not found',
            sessionId
          }
        };
      }

      // Check if history file exists
      if (!fs.existsSync(session.historyFilePath)) {
        return {
          content: [{
            type: 'text',
            text: `**No History Available**

Session: \`${sessionId}\`
Status: ${session.isActive ? 'Active' : 'Inactive'}

No command history available yet. Use \`execute_command\` to run commands in this session first.`
          }],
          isError: false,
          _meta: {
            sessionId,
            isEmpty: true
          }
        };
      }

      // Get the directory containing the history file for analysis
      const historyDir = path.dirname(session.historyFilePath);

      // Get LLM provider from terminal profile (default to claude if not set)
      let provider: LLMProvider = 'claude';
      if (session.terminalProfile && sessionManager.getTerminalProfileService()) {
        try {
          const profileService = sessionManager.getTerminalProfileService()!;
          const profile = await profileService.getProfile(session.terminalProfile);
          if (profile?.settings?.securitySettings?.primaryProvider) {
            provider = profile.settings.securitySettings.primaryProvider;
          }
        } catch (error) {
          console.warn(`⚠️ [AnalyzeTerminalHistoryTool] Failed to get terminal profile provider: ${error}`);
        }
      }

      // Build context description for terminal history
      const contextDescription = `terminal session history and output logs including:
- Raw terminal output with timestamps
- Command execution logs
- Session metadata and state information
- Command outcomes and error messages

Session Info:
- Session ID: ${sessionId}
- Created: ${session.createdAt.toISOString()}
- Last Used: ${session.lastUsed.toISOString()}
- Status: ${session.isActive ? 'Active' : 'Inactive'}
- Shell: ${session.shell}
- Working Directory: ${session.workingDirectory}
- LLM Provider: ${provider}

Available files:
- \`history.log\` - Complete terminal session output with timestamps
- \`*.bash_history\` - Command history files (if available)

Security Context:
- Analysis runs within Firejail-secured terminal session
- Access limited to allowed directories per terminal profile
- Commands executed via aglit CLI with provider: ${provider}`;

      // Create execution function that uses the terminal session manager
      const executeFn = async (command: string, timeout: number) => {
        try {
          const result = await sessionManager.executeCommand(sessionId, command, timeout);
          return {
            output: result.output,
            error: result.error,
            duration: result.duration,
            exitCode: result.exitCode
          };
        } catch (executionError: any) {
          return {
            output: '',
            error: executionError.message,
            duration: 0,
            exitCode: 1
          };
        }
      };

      // Use the FileAndFolderAnalysisLLMActionTool to perform the analysis with terminal profile settings
      return await this.baseAnalysisTool.analyzeFolder({
        folderPath: historyDir,
        query,
        contextDescription,
        timeoutMs: 60000, // 60 second timeout
        provider
      });

    } catch (error: any) {
      console.error(`❌ [AnalyzeTerminalHistoryTool] Error:`, error);

      return {
        content: [{
          type: 'text',
          text: `**History Analysis Error**

**Error:** ${error.message}

**Common issues:**
- Session ID does not exist
- History file cannot be read
- Invalid query parameters

Use \`open_terminal\` to create a new session or check your parameters.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'analyze_terminal_history',
          sessionId: args.sessionId,
          query: args.query
        }
      };
    }
  }
}
