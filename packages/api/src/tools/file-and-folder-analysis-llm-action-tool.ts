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

      const result = await this.executeLLMAction(llmOptions);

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
1. Use the available search and file reading tools to explore the folder contents
2. Look for relevant files based on the query and context
3. Provide specific findings with file references and line numbers where applicable
4. Include relevant code snippets, data, or content as evidence
5. Focus on answering the user's specific question

## User Query
${query}

## Available Tools
- You have access to all standard Claude Code tools for reading, searching, and analyzing files
- All files in the current directory and subdirectories are accessible
- Use search tools to find relevant content efficiently

Please provide a thorough analysis addressing the user's query with specific evidence from the files.`;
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
}
