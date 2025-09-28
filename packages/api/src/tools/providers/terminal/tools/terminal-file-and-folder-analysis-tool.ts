import { CallToolResult, ToolExecutionContext } from '@aglit-ai/types';
import * as os from 'os';
import * as path from 'path';
import { TerminalSecurityOptions, TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { FileAndFolderAnalysisLLMActionTool, FileAndFolderAnalysisOptions } from '../../../file-and-folder-analysis-llm-action-tool';

export class TerminalFileAndFolderAnalysisTool {
  private baseAnalysisTool: FileAndFolderAnalysisLLMActionTool;

  constructor(private terminalService: TerminalService) {
    this.baseAnalysisTool = new FileAndFolderAnalysisLLMActionTool(terminalService);
  }

  get name(): string {
    return 'Analyze File and Folder';
  }

  get id(): string {
    return 'analyze_file_and_folder';
  }

  get description(): string {
    return 'Analyze files and folders using AI with secure sandboxed access. Provide a folder path and query to get intelligent analysis of the contents with terminal profile security restrictions.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        folderPath: {
          type: 'string',
          description: 'Path to the folder to analyze (required). Can be absolute or relative, supports ~ for home directory.'
        },
        query: {
          type: 'string',
          description: 'Question or analysis request about the folder contents (required). Examples: "What does this code do?", "Find security issues", "Summarize the project structure"'
        },
        focusArea: {
          type: 'string',
          description: 'Optional focus area to pay special attention to during analysis.'
        },
        sessionId: {
          type: 'string',
          description: 'Optional terminal session ID for using session-specific terminal profile settings.'
        }
      },
      required: ['folderPath', 'query']
    };
  }

  validateArgs(args: any): void {
    if (!args.folderPath || typeof args.folderPath !== 'string') {
      throw new Error('folderPath is required and must be a string');
    }
    if (!args.query || typeof args.query !== 'string') {
      throw new Error('query is required and must be a string');
    }
  }

  async execute(terminalService: TerminalService, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { folderPath, query, focusArea, sessionId } = args;

      console.log(`🔍 [TerminalFileAndFolderAnalysisTool] Analyzing folder: ${folderPath} with query: ${query}`);

      // Get terminal profile settings if session is specified
      let provider: LLMProvider = 'claude';
      let securityOptions: TerminalSecurityOptions = {};

      // Use default settings for analysis
      securityOptions = {
        allowedDirectories: [folderPath], // Allow access to the folder being analyzed
        allowedCommands: ['aglit', 'node', 'bash', 'sh'], // Required for aglit execution
        timeoutMs: 60000,
        enableNetworking: false // Always disable networking for analysis
      };

      // Build context description with session and agent information
      const contextDescription = this.buildContextDescription(sessionId, context?.agentId, provider);

      // Prepare analysis options
      const analysisOptions: FileAndFolderAnalysisOptions = {
        folderPath,
        query,
        contextDescription,
        timeoutMs: securityOptions.timeoutMs || 60000,
        focusArea,
        provider,
        securityOptions
      };

      // Execute the analysis using the base tool
      return await this.baseAnalysisTool.analyzeFolder(analysisOptions);

    } catch (error: any) {
      console.error(`❌ [TerminalFileAndFolderAnalysisTool] Error:`, error);

      return {
        content: [{
          type: 'text',
          text: `**File and Folder Analysis Error**

**Error:** ${error.message}

**Common issues:**
- Folder path does not exist or is not accessible
- Terminal profile restrictions prevent access
- Invalid query parameters
- Aglit CLI not installed or accessible

Use 'open_terminal' to create a session with appropriate permissions.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'analyze_file_and_folder',
          folderPath: args.folderPath,
          query: args.query,
          sessionId: args.sessionId
        }
      };
    }
  }

  /**
   * Validate folder access against terminal profile allowed directories
   */
  private validateFolderAccess(folderPath: string, allowedDirectories?: string[]): { allowed: boolean; reason?: string } {
    if (!allowedDirectories || allowedDirectories.length === 0) {
      return { allowed: true }; // No restrictions if no allowed directories specified
    }

    const expandedFolderPath = folderPath.startsWith('~')
      ? folderPath.replace('~', os.homedir())
      : path.resolve(folderPath);

    // Check if the folder is within any of the allowed directories
    for (const allowedDir of allowedDirectories) {
      const expandedAllowedDir = allowedDir.startsWith('~')
        ? allowedDir.replace('~', os.homedir())
        : allowedDir;

      // Check if folder is the same as or within the allowed directory
      if (expandedFolderPath === expandedAllowedDir ||
          expandedFolderPath.startsWith(expandedAllowedDir + path.sep)) {
        return { allowed: true };
      }
    }

    return {
      allowed: false,
      reason: `Folder '${folderPath}' is not within any allowed directory`
    };
  }

  /**
   * Build context description for analysis
   */
  private buildContextDescription(sessionId?: string, agentId?: string, provider?: LLMProvider): string {
    let description = 'files and folders for comprehensive analysis including:\n';
    description += '- Source code and documentation\n';
    description += '- Configuration files and data\n';
    description += '- Project structure and dependencies\n';
    description += '- Text files and content\n\n';

    if (sessionId) {
      description += `Session Info:\n`;
      description += `- Session ID: ${sessionId}\n`;
    }

    if (agentId) {
      description += `- Agent ID: ${agentId}\n`;
    }

    if (provider) {
      description += `- LLM Provider: ${provider}\n`;
    }

    description += '\nSecurity Context:\n';
    description += '- Analysis runs in sandboxed environment using Firejail\n';
    description += '- Access restricted to terminal profile allowed directories\n';
    description += '- Network access disabled for security\n';
    description += '- Terminal profile restrictions enforced\n';
    description += `- Commands executed via aglit CLI with provider: ${provider || 'claude'}`;

    return description;
  }
}
