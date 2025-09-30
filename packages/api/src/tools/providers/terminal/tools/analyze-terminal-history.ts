import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { UserInformationService } from '../../../../services/user/user-information-service';
import { FileAndFolderAnalysisLLMActionTool } from '../../../file-and-folder-analysis-llm-action-tool';

export class AnalyzeTerminalHistoryTool {
  private baseAnalysisTool: FileAndFolderAnalysisLLMActionTool;

  constructor(
    private terminalService: TerminalService,
    private userInformationService: UserInformationService
  ) {
    this.baseAnalysisTool = new FileAndFolderAnalysisLLMActionTool(terminalService, userInformationService);
  }
  get name(): string {
    return 'Analyze Session';
  }

  get id(): string {
    return 'analyze_terminal_history';
  }

  get description(): string {
    return 'Analyze terminal session history using the configured LLM provider within the sandboxed terminal environment. Provide a query about the terminal history and get intelligent analysis.';
  }

  get shortDescription(): string {
    return 'Analyze terminal command history';
  }

  get categories(): string[] {
    return ['Terminal', 'Command Line', 'System'];
  }

  get providerId(): string {
    return 'system';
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
        },
        continueFromBefore: {
          type: 'boolean',
          description: 'Continue from a previous analysis session if it was interrupted or timed out',
          default: false
        },
        headless: {
          type: 'boolean',
          description: 'Run the analysis in headless mode without opening a terminal window',
          default: true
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
    if (args.continueFromBefore !== undefined && typeof args.continueFromBefore !== 'boolean') {
      throw new Error('continueFromBefore must be a boolean');
    }
    if (args.headless !== undefined && typeof args.headless !== 'boolean') {
      throw new Error('headless must be a boolean');
    }
  }

  async execute(terminalService: TerminalService, args: any): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { sessionId, query, continueFromBefore = false, headless = true } = args;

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

      // Get session storage directory for analysis (same path as TerminalService uses)
      const sessionPath = terminalService.getSessionFolderPath(sessionId, session.agentId);

      console.log(`📁 [AnalyzeTerminalHistoryTool] Session path: ${sessionPath}`);

      // Check if directory exists and list contents for debugging
      try {
        if (!fs.existsSync(sessionPath)) {
          console.log(`📂 [AnalyzeTerminalHistoryTool] Session directory does not exist, creating: ${sessionPath}`);
          fs.mkdirSync(sessionPath, { recursive: true });

          // Create basic session structure
          console.log(`📂 [AnalyzeTerminalHistoryTool] Created empty session directory`);
        }

        // List directory contents for debugging
        const files = fs.readdirSync(sessionPath);
        console.log(`📋 [AnalyzeTerminalHistoryTool] Session directory contents: ${files.length} items`);
        files.forEach(file => {
          const filePath = path.join(sessionPath, file);
          const stats = fs.statSync(filePath);
          console.log(`  - ${file} (${stats.isDirectory() ? 'dir' : 'file'}, ${stats.size} bytes)`);
        });

        if (files.length === 0) {
          return {
            content: [{
              type: 'text',
              text: `**Empty Session Directory**

Session: \`${sessionId}\`
Path: \`${sessionPath}\`

The session directory exists but contains no analysis files yet. This happens when:
- Session was just created
- No commands have been executed yet
- Session data hasn't been saved to disk

**Suggested actions:**
1. Use \`execute_command\` or \`type\` tool to run commands in this session
2. Commands and their output will be saved for analysis
3. Try the analysis again after running some commands`
            }],
            isError: false,
            _meta: {
              sessionId,
              sessionPath,
              isEmpty: true,
              directoryExists: true,
              fileCount: 0
            }
          };
        }
      } catch (error) {
        console.warn(`⚠️ [AnalyzeTerminalHistoryTool] Error with session directory: ${error}`);

        return {
          content: [{
            type: 'text',
            text: `**Session Directory Error**

Session: \`${sessionId}\`
Path: \`${sessionPath}\`
Error: ${error instanceof Error ? error.message : String(error)}

Could not access session directory for analysis.`
          }],
          isError: true,
          _meta: {
            sessionId,
            sessionPath,
            error: error instanceof Error ? error.message : String(error)
          }
        };
      }

      // Use default provider for now (can be enhanced later with profile support)
      let provider: LLMProvider = 'default';

      // Modify query if continuing from before
      let analysisQuery = query;
      if (continueFromBefore) {
        analysisQuery = `CONTINUE FROM PREVIOUS ANALYSIS: ${query}

Previous analysis may have been interrupted or timed out. Please continue where you left off, picking up any incomplete analysis and building upon any previous findings. If you can identify where the previous analysis stopped, resume from that point.

Original query: ${query}`;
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
- \`session-metadata.json\` - Session configuration and state`;

      // Use the FileAndFolderAnalysisLLMActionTool to perform the analysis
      return await this.baseAnalysisTool.analyzeFolder({
        folderPath: sessionPath,
        query: analysisQuery,
        contextDescription,
        provider,
        headless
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
