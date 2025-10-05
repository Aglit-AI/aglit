import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { TerminalService } from '../../../../../core/terminal-service';
import { LLMProvider } from '../../../../../profile/terminal-profile-service';
import { UserInformationService } from '../../../../../user/user-information-service';
import { FileAndFolderAnalysisLLMActionTool } from '../../../file-and-folder-analysis-llm-action-tool';

export class CodeImplementationTool {
  private baseImplementationTool: FileAndFolderAnalysisLLMActionTool;

  constructor(
    private terminalService: TerminalService,
    private userInformationService: UserInformationService
  ) {
    this.baseImplementationTool = new FileAndFolderAnalysisLLMActionTool(terminalService, userInformationService);
  }

  get name(): string {
    return '1p_terminal_code_feature';
  }

  get id(): string {
    return '1p_terminal_code_feature';
  }

  get description(): string {
    return 'Implement code features in the current directory using the configured LLM provider within the sandboxed terminal environment. Provide a feature description and get intelligent code implementation with file modifications.';
  }

  get shortDescription(): string {
    return 'Implement code features in directory';
  }

  get categories(): string[] {
    return ['Terminal', 'Code', 'Development'];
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
          description: 'Feature implementation request (required). Examples: "Add user authentication", "Create REST API endpoints", "Implement data validation", "Add error handling"'
        },
        headless: {
          type: 'boolean',
          description: 'Run in background mode (true) or show terminal window (false, default)',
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

  async execute(terminalService: TerminalService, args: any, context?: any): Promise<CallToolResult> {
    let sessionId: string | undefined;

    try {
      this.validateArgs(args);

      sessionId = context?.sessionId;
      if (!sessionId) {
        return {
          content: [{
            type: 'text',
            text: 'sessionId is required in MCP context. This should be provided automatically by the MCP server.'
          }],
          isError: true
        };
      }

      const { query, headless = false } = args;

      console.log(`💻 [CodeImplementationTool] Implementing feature for session ${sessionId} with query: ${query}`);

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

      // Get session working directory - this is where we'll implement the code
      const workingDirectory = session.workingDirectory;

      console.log(`📁 [CodeImplementationTool] Working directory: ${workingDirectory}`);

      // Check if directory exists
      try {
        if (!fs.existsSync(workingDirectory)) {
          return {
            content: [{
              type: 'text',
              text: `**Working Directory Not Found**

Session: \`${sessionId}\`
Directory: \`${workingDirectory}\`

The working directory for this session does not exist or is not accessible.`
            }],
            isError: true,
            _meta: {
              error: 'Working directory not found',
              sessionId,
              workingDirectory
            }
          };
        }

        // List directory contents for context
        const files = fs.readdirSync(workingDirectory);
        console.log(`📋 [CodeImplementationTool] Directory contents: ${files.length} items`);
        files.forEach(file => {
          const filePath = path.join(workingDirectory, file);
          const stats = fs.statSync(filePath);
          console.log(`  - ${file} (${stats.isDirectory() ? 'dir' : 'file'}, ${stats.size} bytes)`);
        });

        if (files.length === 0) {
          return {
            content: [{
              type: 'text',
              text: `**Empty Directory**

Session: \`${sessionId}\`
Directory: \`${workingDirectory}\`

The working directory is empty. Code implementation works best when there are existing files to understand the project structure.

**Suggested actions:**
1. Navigate to a project directory using terminal commands
2. Initialize a new project if needed
3. Try the implementation again with project files present`
            }],
            isError: false,
            _meta: {
              sessionId,
              workingDirectory,
              isEmpty: true,
              fileCount: 0
            }
          };
        }
      } catch (error) {
        console.warn(`⚠️ [CodeImplementationTool] Error with working directory: ${error}`);

        return {
          content: [{
            type: 'text',
            text: `**Directory Access Error**

Session: \`${sessionId}\`
Directory: \`${workingDirectory}\`
Error: ${error instanceof Error ? error.message : String(error)}

Could not access working directory for code implementation.`
          }],
          isError: true,
          _meta: {
            sessionId,
            workingDirectory,
            error: error instanceof Error ? error.message : String(error)
          }
        };
      }

      // Use default provider for now (can be enhanced later with profile support)
      let provider: LLMProvider = 'default';

      // Build context description for code implementation
      const contextDescription = `code project files and directory structure including:
- Source code files and modules
- Configuration files and dependencies
- Project structure and architecture
- Documentation and build files
- Development and deployment scripts

Session Info:
- Session ID: ${sessionId}
- Working Directory: ${workingDirectory}
- Created: ${session.createdAt.toISOString()}
- Last Activity: ${session.lastActivity.toISOString()}
- Status: ${session.isActive ? 'Active' : 'Inactive'}
- Shell: ${session.shell}
- Execution Mode: ${session.executionMode}
- LLM Provider: ${provider}

Implementation Context:
- The AI will analyze existing code structure and patterns
- Implementation will follow existing conventions and architecture
- Files will be created or modified as needed for the feature
- Code quality and best practices will be maintained

Security Context:
- Implementation runs within TerminalService sandboxed environment
- Session execution mode: ${session.executionMode}
- Code changes executed via aglit CLI with provider: ${provider}`;

      // Use the FileAndFolderAnalysisLLMActionTool to perform the implementation
      return await this.baseImplementationTool.analyzeFolder({
        folderPath: workingDirectory,
        query,
        contextDescription,
        provider,
        headless
      });

    } catch (error: any) {
      console.error(`❌ [CodeImplementationTool] Error:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Code Implementation Error**

**Error:** ${error.message}

**Common issues:**
- Session ID does not exist
- Working directory is not accessible
- Invalid implementation parameters
- Permission issues with file system

Use \`open_terminal\` to create a new session or check your parameters.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'code_implementation',
          sessionId,
          query: args.query
        }
      };
    }
  }
}
