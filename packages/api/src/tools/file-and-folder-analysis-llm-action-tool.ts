import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TerminalSecurityOptions, TerminalService } from '../services/core/terminal-service';
import { LLMProvider } from '../services/profile/terminal-profile-service';
import { LLMActionOptions, LLMActionTool } from './llm-action-tool';

/**
 * Analysis options for file and folder analysis operations
 */
export interface FileAndFolderAnalysisOptions {
  folderPath: string;
  query: string;
  contextDescription: string;
  timeoutMs?: number;
  focusArea?: string;
  provider?: LLMProvider;
  securityOptions?: TerminalSecurityOptions;
  headless?: boolean; // Run in background (true) or show terminal window (false, default)
}

/**
 * File and Folder Analysis LLM Action Tool using aglit CLI with secure sandboxing
 *
 * This class extends LLMActionTool to provide specialized file and folder analysis
 * functionality while leveraging the common LLM action infrastructure.
 */
export class FileAndFolderAnalysisLLMActionTool extends LLMActionTool {
  constructor(terminalService: TerminalService) {
    super(terminalService);
  }

  /**
   * Execute file and folder analysis using specified LLM provider with sandboxing
   */
  async analyzeFolder(options: FileAndFolderAnalysisOptions): Promise<CallToolResult> {
    console.log(`🔍 [FileAndFolderAnalysisLLMActionTool] analyzeFolder called with headless=${options.headless}`);

    const {
      folderPath,
      query,
      contextDescription,
      timeoutMs = 60000,
      focusArea,
      provider = 'claude',
      securityOptions = {},
      headless = false
    } = options;

    console.log(`🔍 [FileAndFolderAnalysisLLMActionTool] Extracted headless=${headless} from options`);


    try {
      // Validate inputs
      this.validateQuery(query);

      // Validate and expand folder path
      const expandedFolderPath = this.expandPath(folderPath);
      const folderValidation = await this.terminalService.validateFolderPath(expandedFolderPath);

      if (!folderValidation.valid) {
        return this.createErrorResult({
          message: `❌ **Folder Validation Failed**\n\nThe specified folder is not accessible: \`${folderPath}\`\n\nReason: ${folderValidation.reason}\n\nPlease ensure the folder exists and is accessible.`,
          workingDirectory: folderPath,
          error: folderValidation.reason || 'Folder validation failed',
          provider
        });
      }

      // Build analysis prompt
      const analysisPrompt = this.buildPrompt(query, contextDescription, focusArea);

      // Set up security options for sandboxed execution
      const executionOptions: TerminalSecurityOptions = {
        allowedDirectories: [expandedFolderPath, '/tmp'], // Allow access to analysis folder and tmp
        allowedCommands: ['node', 'bash', 'sh'], // Allow aglit CLI and required commands
        workingDirectory: expandedFolderPath, // Set working directory to the folder being analyzed
        enableNetworking: false, // Disable network access for security
        timeoutMs,
        ...securityOptions // Allow override of security options
      };

      // Execute LLM action using the base class
      const llmOptions: LLMActionOptions = {
        prompt: analysisPrompt,
        timeoutMs,
        provider,
        securityOptions: executionOptions,
        workingDirectory: expandedFolderPath,
        headless
      };

      console.log(`🔍 [FileAndFolderAnalysisLLMActionTool] About to call executeLLMAction with headless=${headless}`);
      console.log(`🔍 [FileAndFolderAnalysisLLMActionTool] LLM options:`, JSON.stringify({
        promptLength: llmOptions.prompt.length,
        timeoutMs: llmOptions.timeoutMs,
        provider: llmOptions.provider,
        headless: llmOptions.headless,
        workingDirectory: llmOptions.workingDirectory
      }));

      // For headless mode, use direct aglit CLI execution (same command that works manually)
      if (headless) {
        console.log(`💻 [FileAndFolderAnalysisLLMActionTool] Using direct aglit CLI execution for headless mode`);
        return await this.executeDirectAglitCli(llmOptions);
      }

      const result = await this.executeLLMAction(llmOptions);

      console.log(`🔍 [FileAndFolderAnalysisLLMActionTool] executeLLMAction returned, isError=${result.isError}`);

      // If the base execution was successful, enhance the result with folder-specific metadata
      if (!result.isError) {
        const baseOutput = result.content[0]?.text as string || '';
        // Extract just the LLM output from the formatted result
        const outputParts = baseOutput.split('---');
        const llmOutput = outputParts.length >= 3 ? outputParts[1].trim() : baseOutput;

        return this.createFolderAnalysisSuccessResult({
          folderPath,
          query,
          focusArea,
          output: llmOutput,
          duration: (result._meta as any)?.duration,
          exitCode: (result._meta as any)?.exitCode,
          provider
        });
      }

      // If there was an error, enhance it with folder-specific context
      return this.createFolderAnalysisErrorResult({
        message: result.content[0]?.text as string || 'Unknown error',
        folderPath,
        query,
        error: (result._meta as any)?.error,
        rawOutput: (result._meta as any)?.rawOutput,
        provider
      });

    } catch (error: any) {
      console.error(`❌ [BaseFileAndFolderAnalysisLLMActionTool] ${provider} analysis failed:`, error);

      return this.createFolderAnalysisErrorResult({
        message: `**Folder Analysis Error**

**Error:** ${error.message}

**Common issues:**
- Folder path does not exist or is not accessible
- Aglit CLI is not installed or not in PATH
- Permission issues with the folder or files
- Command execution timeout
- Sandboxing restrictions

Please verify the folder exists and Aglit CLI is properly installed.`,
        folderPath,
        query,
        error: error.message,
        provider
      });
    }
  }

  /**
   * Expand path to handle ~ and relative paths
   */
  private expandPath(folderPath: string): string {
    if (folderPath.startsWith('~')) {
      return folderPath.replace('~', os.homedir());
    }
    return path.resolve(folderPath);
  }

  /**
   * Build the analysis prompt
   */
  private buildPrompt(query: string, contextDescription: string, focusArea?: string): string {
    const focusGuidance = focusArea ? `

## Focus Area
Please pay special attention to: ${focusArea}` : '';

    return `# Folder Analysis Task

## Context
You are analyzing the contents of a folder with ${contextDescription}.${focusGuidance}

## Analysis Instructions
1. **FIRST**: Use 'ls -la' to see what files and directories are available in the current directory
2. **THEN**: Use 'find . -type f -name "*.json" -o -name "*.html" -o -name "*.txt" -o -name "*.png"' to locate data files
3. **EXPLORE**: Use the Read tool to examine JSON files, HTML content, and any captured data
4. **ANALYZE**: Look for page content, network responses, and metadata files
5. **EXTRACT**: Find headlines, article content, and relevant information to answer the user's query
6. **RESPOND**: Provide specific findings with file references and evidence

## Current Directory Context
You are analyzing browser session data stored in a unified agent-specific directory. All session files are organized in the current directory. Common file types you'll find:
- **page-content.json**: Main page data with HTML, text content, and metadata
- **network-logs.json**: Network requests and responses
- **screenshot-*.png**: Visual captures of the page viewport (only visible area, not full page)
- **console-logs.json**: JavaScript console output
- **session-metadata.json**: Session information and statistics

## Screenshot Location
Screenshots are located in the current directory as screenshot-*.png files

## User Query
${query}

## Step-by-Step Approach
1. Start with 'ls -la' to see the directory structure
2. Use 'find' commands to locate specific file types
3. Read JSON files with the Read tool to access structured data
4. **IMPORTANT**: Look for screenshot PNG files and use the Read tool to view them visually for UI element analysis
5. For clickable elements, analyze screenshots to determine precise x,y coordinates for clicking
6. Look for page content, headlines, and article data
7. Extract and summarize the requested information with specific coordinates when applicable

Please provide a thorough analysis addressing the user's query with specific evidence from the files. If looking for clickable elements, provide exact x,y pixel coordinates based on screenshot analysis.`;
  }

  /**
   * Create a folder analysis success result
   */
  private createFolderAnalysisSuccessResult(params: {
    folderPath: string;
    query: string;
    focusArea?: string;
    output: string;
    duration?: number;
    exitCode?: number;
    provider: LLMProvider;
  }): CallToolResult {
    const { folderPath, query, focusArea, output, duration, exitCode, provider } = params;

    return {
      content: [{
        type: 'text',
        text: `**Folder Analysis Results** (${provider.toUpperCase()})

**Folder:** \`${folderPath}\`
**Query:** "${query}"
${focusArea ? `**Focus Area:** ${focusArea}` : ''}
**Analysis Date:** ${new Date().toISOString()}

---

${output}

---

*Analysis performed by ${provider.toUpperCase()} via Aglit CLI with sandboxed access to the folder.*`
      }],
      isError: false,
      _meta: {
        provider,
        folderPath,
        query,
        focusArea,
        analysisPerformed: true,
        duration,
        exitCode,
        sandboxed: true
      }
    };
  }

  /**
   * Create a folder analysis error result
   */
  private createFolderAnalysisErrorResult(params: {
    message: string;
    folderPath?: string;
    query?: string;
    error?: string;
    rawOutput?: string;
    provider: LLMProvider;
  }): CallToolResult {
    const { message, folderPath, query, error, rawOutput, provider } = params;

    return {
      content: [{
        type: 'text',
        text: message
      }],
      isError: true,
      _meta: {
        provider,
        folderPath,
        query,
        analysisPerformed: false,
        error,
        rawOutput,
        sandboxed: true
      }
    };
  }

  /**
   * Get a summary of folder contents (for validation and context)
   */
  static getFolderSummary(folderPath: string): string {
    try {
      const expandedPath = folderPath.startsWith('~')
        ? folderPath.replace('~', os.homedir())
        : folderPath;

      if (!fs.existsSync(expandedPath)) {
        return 'Folder does not exist';
      }

      const stats = fs.statSync(expandedPath);
      if (!stats.isDirectory()) {
        return 'Path is not a directory';
      }

      const files = fs.readdirSync(expandedPath);
      const fileCount = files.length;

      // Get a few example files for context
      const sampleFiles = files.slice(0, 5).join(', ');
      const hasMore = files.length > 5 ? ` (and ${files.length - 5} more)` : '';

      return `Folder contains ${fileCount} items. Examples: ${sampleFiles}${hasMore}`;
    } catch (error) {
      return `Error reading folder: ${error}`;
    }
  }

  /**
   * Extract base file name without extension for session ID type naming
   */
  static extractBaseName(filePath: string): string {
    return path.basename(filePath, path.extname(filePath));
  }

  /**
   * Validate that a query is not empty and meaningful
   */
  private validateQuery(query: string): void {
    if (!query || typeof query !== 'string' || query.trim().length === 0) {
      throw new Error('Query is required and must be a non-empty string');
    }

    if (query.trim().length < 3) {
      throw new Error('Query must be at least 3 characters long');
    }
  }

  /**
   * Execute aglit CLI directly using the same command that works manually
   */
  private async executeDirectAglitCli(options: LLMActionOptions): Promise<CallToolResult> {
    const { spawn } = require('child_process');
    const { PathManager } = require('@aglit-ai/types');

    try {
      const { prompt, timeoutMs = 60000, provider = 'claude', workingDirectory } = options;

      console.log(`🚀 [FileAndFolderAnalysisLLMActionTool] Direct aglit CLI execution`);
      console.log(`📂 [FileAndFolderAnalysisLLMActionTool] Working directory: ${workingDirectory}`);
      console.log(`⏰ [FileAndFolderAnalysisLLMActionTool] Timeout: ${timeoutMs}ms`);

      // Get aglit CLI path
      const aglitCliPath = PathManager.getAglitCliPath();
      const nodeExecutable = PathManager.getNodeExecutablePath();

      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let finished = false;

      return new Promise((resolve) => {
        // Set up timeout
        const timeout = setTimeout(() => {
          if (!finished) {
            finished = true;
            console.log(`⏰ [FileAndFolderAnalysisLLMActionTool] Command timed out after ${timeoutMs}ms`);
            resolve({
              content: [{
                type: 'text',
                text: `**Headless Analysis Timeout**\n\nThe headless analysis timed out after ${timeoutMs}ms. This may be due to:\n- Complex analysis requiring more time\n- Large dataset in the session folder\n- System resource constraints\n\nYou can try:\n- Using a simpler query\n- Running analysis in non-headless mode\n- Increasing the timeout setting`
              }],
              isError: true,
              _meta: {
                error: 'timeout',
                duration: Date.now() - startTime,
                provider,
                headless: true
              }
            });
          }
        }, timeoutMs);

        // For headless mode, use stdin to pass the prompt safely
        let child: any;

        try {
          // Execute with stdin approach to avoid command line length/interpretation issues
          child = spawn(nodeExecutable, [
            aglitCliPath,
            '-p', provider,
            '--one-shot', '-',  // Use stdin for prompt
            '--verbose'
          ], {
            cwd: workingDirectory,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: process.env
          });

          // Write prompt to stdin
          child.stdin.write(prompt);
          child.stdin.end();

          console.log(`🔍 [FileAndFolderAnalysisLLMActionTool] Spawned process: ${nodeExecutable} ${aglitCliPath} -p ${provider} --one-shot [stdin] --verbose`);

        } catch (spawnError: any) {
          console.error(`❌ [FileAndFolderAnalysisLLMActionTool] Error spawning process:`, spawnError);
          return {
            content: [{
              type: 'text',
              text: `**Process Spawn Error**\n\nCould not start the analysis process: ${spawnError.message}\n\nThis may be due to:\n- Node.js executable issues\n- Aglit CLI not found\n- System permission problems`
            }],
            isError: true,
            _meta: {
              error: spawnError.message,
              toolName: 'file_and_folder_analysis_llm_action_tool'
            }
          };
        }

        // Collect output (only if child process was created successfully)
        if (child) {
          child.stdout.on('data', (data: any) => {
            stdout += data.toString();
          });

          child.stderr.on('data', (data: any) => {
            stderr += data.toString();
          });

          // Handle completion
          child.on('close', (code: any) => {
          if (!finished) {
            finished = true;
            clearTimeout(timeout);

            const duration = Date.now() - startTime;
            console.log(`✅ [FileAndFolderAnalysisLLMActionTool] Direct execution completed in ${duration}ms with exit code ${code}`);

            if (code === 0 && stdout.trim()) {
              // Extract the analysis from aglit CLI output
              const lines = stdout.split('\n');
              let analysisStart = -1;
              let analysisEnd = -1;

              // Find the actual Claude analysis output
              for (let i = 0; i < lines.length; i++) {
                if (lines[i].includes('✅ [Aglit CLI] Successfully ran claude')) {
                  analysisStart = i + 1;
                }
                if (lines[i].includes('✅ Claude CLI session ended successfully')) {
                  analysisEnd = i;
                  break;
                }
              }

              let analysisOutput = '';
              if (analysisStart >= 0 && analysisEnd >= 0) {
                analysisOutput = lines.slice(analysisStart, analysisEnd).join('\n').trim();
              } else if (analysisStart >= 0) {
                analysisOutput = lines.slice(analysisStart).join('\n').trim();
              } else {
                // Fallback: use all output if we can't parse it
                analysisOutput = stdout.trim();
              }

              if (analysisOutput) {
                resolve({
                  content: [{
                    type: 'text',
                    text: `**Folder Analysis Results** (${provider.toUpperCase()})\n\n${analysisOutput}\n\n---\n\n*Analysis performed by ${provider.toUpperCase()} via direct Aglit CLI execution in headless mode.*`
                  }],
                  isError: false,
                  _meta: {
                    provider,
                    duration,
                    exitCode: code,
                    analysisPerformed: true,
                    headless: true,
                    sandboxed: true
                  }
                });
              } else {
                resolve({
                  content: [{
                    type: 'text',
                    text: `**Analysis Completed but No Output**\n\nThe analysis completed successfully but no output was captured.\n\nRaw output:\n\`\`\`\n${stdout}\n\`\`\``
                  }],
                  isError: true,
                  _meta: {
                    error: 'No analysis output',
                    rawOutput: stdout,
                    exitCode: code,
                    duration
                  }
                });
              }
            } else {
              // Error case
              resolve({
                content: [{
                  type: 'text',
                  text: `**Headless Analysis Failed**\n\n**Exit Code**: ${code}\n**Error Output**: ${stderr || 'No error output'}\n**Standard Output**: ${stdout || 'No output'}\n\nThis may indicate:\n- Issues with the aglit CLI installation\n- Problems with the analysis prompt\n- Environment or permission issues\n\nTry running the analysis in non-headless mode for more detailed debugging.`
                }],
                isError: true,
                _meta: {
                  error: stderr || `Command failed with exit code ${code}`,
                  rawOutput: stdout,
                  exitCode: code,
                  duration
                }
              });
            }
          }
        });

          // Handle process errors
          child.on('error', (error: any) => {
            if (!finished) {
              finished = true;
              clearTimeout(timeout);

              console.error(`❌ [FileAndFolderAnalysisLLMActionTool] Process error:`, error);
              resolve({
                content: [{
                  type: 'text',
                  text: `**Process Error**\n\nFailed to start the analysis process: ${error.message}\n\nThis may be due to:\n- Aglit CLI not installed or not in PATH\n- Node.js executable issues\n- System permission problems\n\nPlease ensure the aglit CLI is properly installed and accessible.`
                }],
                isError: true,
                _meta: {
                  error: error.message,
                  duration: Date.now() - startTime
                }
              });
            }
          });
        } else {
          // If child process creation failed, resolve immediately with error
          resolve({
            content: [{
              type: 'text',
              text: `**Process Creation Failed**\n\nFailed to create the analysis process. This may be due to temporary file creation issues.`
            }],
            isError: true,
            _meta: {
              error: 'Child process creation failed',
              duration: Date.now() - startTime
            }
          });
        }
      });

    } catch (error: any) {
      console.error(`❌ [FileAndFolderAnalysisLLMActionTool] Setup error:`, error);
      return {
        content: [{
          type: 'text',
          text: `**Setup Error**\n\nFailed to set up the analysis: ${error.message}`
        }],
        isError: true,
        _meta: {
          error: error.message
        }
      };
    }
  }

}
