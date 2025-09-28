import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { FileAndFolderAnalysisLLMActionTool } from '../../../file-and-folder-analysis-llm-action-tool';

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

  async execute(terminalService: TerminalService, args: any): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { sessionId, query } = args;

      console.log(`🔍 [AnalyzeTerminalHistoryTool] Analyzing history for session ${sessionId} with query: ${query}`);

      // Check if session exists
      const session = terminalService.getSession(sessionId);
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

      // Check if session has command history
      if (!session.commandHistory || session.commandHistory.length === 0) {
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

      // Get session storage directory for analysis
      const sessionPath = `/tmp/terminal-sessions/${session.agentId || 'default'}/${sessionId}`;

      // Ensure directory exists
      try {
        if (!fs.existsSync(sessionPath)) {
          fs.mkdirSync(sessionPath, { recursive: true });
        }
      } catch (error) {
        console.warn(`⚠️ [AnalyzeTerminalHistoryTool] Could not create session directory: ${error}`);
      }

      // Use default provider for now (can be enhanced later with profile support)
      let provider: LLMProvider = 'claude';

      // Build context description for terminal history
      const contextDescription = `terminal session history and output logs including:
- Raw terminal output with timestamps
- Command execution logs
- Session metadata and state information
- Command outcomes and error messages

Session Info:
- Session ID: ${sessionId}
- Created: ${session.createdAt.toISOString()}
- Last Activity: ${session.lastActivity.toISOString()}
- Status: ${session.isActive ? 'Active' : 'Inactive'}
- Shell: ${session.shell}
- Working Directory: ${session.workingDirectory}
- Execution Mode: ${session.executionMode}
- Command Count: ${session.commandHistory.length}
- LLM Provider: ${provider}

Available files:
- \`command-history.json\` - Complete command history with metadata
- \`commands/\` - Individual command execution logs
- \`session-metadata.json\` - Session configuration and state

Security Context:
- Analysis runs within TerminalService sandboxed environment
- Session execution mode: ${session.executionMode}
- Commands executed via aglit CLI with provider: ${provider}`;

      // Use the FileAndFolderAnalysisLLMActionTool to perform the analysis
      return await this.baseAnalysisTool.analyzeFolder({
        folderPath: sessionPath,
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
