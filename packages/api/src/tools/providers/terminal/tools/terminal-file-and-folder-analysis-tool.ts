import { CallToolResult } from '@aglit-ai/types';
import * as os from 'os';
import * as path from 'path';
import { ToolExecutionContext } from '../../../../services/tool/tool-provider-types';
import { TerminalSecurityOptions, TerminalService } from '../../../../services/core/terminal-service';
import { LLMProvider } from '../../../../services/profile/terminal-profile-service';
import { UserInformationService } from '../../../../services/user/user-information-service';
import { FileAndFolderAnalysisLLMActionTool, FileAndFolderAnalysisOptions } from '../../../file-and-folder-analysis-llm-action-tool';

export class TerminalFileAndFolderAnalysisTool {
  private baseAnalysisTool: FileAndFolderAnalysisLLMActionTool;

  constructor(
    private terminalService: TerminalService,
    private userInformationService: UserInformationService
  ) {
    this.baseAnalysisTool = new FileAndFolderAnalysisLLMActionTool(terminalService, userInformationService);
  }

  get name(): string {
    return 'Analyze Directory';
  }

  get id(): string {
    return 'analyze_file_and_folder';
  }

  get description(): string {
    return 'Analyze files and folders using AI with secure sandboxed access. Provide a folder path and query to get intelligent analysis of the contents with terminal profile security restrictions.';
  }

  get shortDescription(): string {
    return 'Analyze files and folders using terminal';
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
        headless: {
          type: 'boolean',
          description: 'Run analysis in headless mode (background) or show terminal window for real-time analysis viewing',
          default: true
        },
        continueFromBefore: {
          type: 'boolean',
          description: 'Continue from a previous analysis session if it was interrupted or timed out',
          default: false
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
    if (args.headless !== undefined && typeof args.headless !== 'boolean') {
      throw new Error('headless must be a boolean');
    }
  }

  async execute(terminalService: TerminalService, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { folderPath, query, focusArea, headless = true, continueFromBefore = false } = args;

      console.log(`🔍 [TerminalFileAndFolderAnalysisTool] Analyzing folder: ${folderPath} with query: ${query}`);

      // Validate folder access (no restrictions by default for independent tool)
      const readDirectories = [folderPath];
      const writeDirectories = [folderPath];

      const accessValidation = this.validateFolderAccess(folderPath, readDirectories);
      if (!accessValidation.allowed) {
        return {
          content: [{
            type: 'text',
            text: `**Folder Access Denied**

${accessValidation.reason}

**Please check:**
- Folder path exists and is accessible
- You have permission to read the folder
- Path is correctly formatted (use ~ for home directory)`
          }],
          isError: true,
          _meta: {
            error: 'Folder access denied',
            folderPath,
            reason: accessValidation.reason
          }
        };
      }

      // Get terminal profile settings
      let provider: LLMProvider = 'default';
      let securityOptions: TerminalSecurityOptions = {
        allowedReadDirectories: readDirectories,
        allowedWriteDirectories: writeDirectories,
        allowedCommands: ['aglit', 'node', 'bash', 'sh'], // Required for aglit execution
        enableNetworking: false, // Always disable networking for analysis
        headless
      };

      // Build context description with agent information
      const contextDescription = this.buildContextDescription(undefined, context?.agentId, provider);

      // Modify query if continuing from before
      let analysisQuery = query;
      if (continueFromBefore) {
        analysisQuery = `CONTINUE FROM PREVIOUS ANALYSIS: ${query}

Previous analysis may have been interrupted or timed out. Please continue where you left off, picking up any incomplete analysis and building upon any previous findings. If you can identify where the previous analysis stopped, resume from that point.

Original query: ${query}`;
      }

      // Prepare analysis options
      const analysisOptions: FileAndFolderAnalysisOptions = {
        folderPath,
        query: analysisQuery,
        contextDescription,
        focusArea,
        provider,
        securityOptions,
        headless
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

Please verify the folder path and try again.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'analyze_file_and_folder',
          query: args.query,
          folderPath: args.folderPath
        }
      };
    }
  }

  /**
   * Validate folder access against terminal profile allowed directories
   */
  private validateFolderAccess(folderPath: string, allowedReadDirectories?: string[]): { allowed: boolean; reason?: string } {
    if (!allowedReadDirectories || allowedReadDirectories.length === 0) {
      return { allowed: true }; // No restrictions if no allowed directories specified
    }

    const expandedFolderPath = folderPath.startsWith('~')
      ? folderPath.replace('~', os.homedir())
      : path.resolve(folderPath);

    // Check if the folder is within any of the allowed directories
    for (const allowedDir of allowedReadDirectories) {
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

    return description;
  }
}
