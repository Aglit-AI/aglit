import { CallToolResult } from '@aglit-ai/types';
import { TerminalSecurityOptions, TerminalService } from '../services/core/terminal-service';
import { LLMProvider } from '../services/profile/terminal-profile-service';

/**
 * Base options for LLM action operations
 */
export interface LLMActionOptions {
  prompt: string;
  timeoutMs?: number;
  provider?: LLMProvider;
  securityOptions?: TerminalSecurityOptions;
  workingDirectory?: string;
}

/**
 * LLM Action Tool using aglit CLI with secure sandboxing
 *
 * This class provides a simple wrapper over the aglit CLI for invoking models
 * with proper security and error handling.
 */
export class LLMActionTool {
  protected terminalService: TerminalService;

  constructor(terminalService: TerminalService) {
    this.terminalService = terminalService;
  }

  /**
   * Execute LLM action using specified provider with sandboxing
   */
  async executeLLMAction(options: LLMActionOptions): Promise<CallToolResult> {
    const {
      prompt,
      timeoutMs = 60000,
      provider = 'claude',
      securityOptions = {},
      workingDirectory = process.cwd()
    } = options;

    try {
      // Validate inputs
      this.validatePrompt(prompt);

      // Create the aglit command
      const aglitCommand = this.createAglitCommand(prompt, provider);

      // Set up security options for sandboxed execution
      const executionOptions: TerminalSecurityOptions = {
        allowedDirectories: [workingDirectory, '/tmp'], // Allow access to working directory and tmp
        allowedCommands: ['aglit', 'node', 'bash', 'sh'], // Allow aglit CLI and required commands
        workingDirectory, // Set working directory
        enableNetworking: false, // Disable network access for security
        timeoutMs,
        ...securityOptions // Allow override of security options
      };

      console.log(`🤖 [BaseLLMActionTool] Running ${provider} analysis in: ${workingDirectory}`);
      console.log(`🔍 [BaseLLMActionTool] Prompt length: ${prompt.length} characters`);
      console.log(`🔒 [BaseLLMActionTool] Security: ${JSON.stringify(executionOptions)}`);

      // Execute the aglit command using the terminal service with sandboxing
      const result = await this.terminalService.executeCommand(aglitCommand, executionOptions);

      if (result.error || result.exitCode !== 0) {
        return this.createErrorResult({
          message: `**${provider.toUpperCase()} LLM Action Failed**

**Provider:** ${provider.toUpperCase()}
**Working Directory:** \`${workingDirectory}\`
**Error:** ${result.error || `Command exited with code ${result.exitCode}`}

${provider.toUpperCase()} could not process the request. This may be due to:
- Aglit CLI not being installed or accessible
- Permission issues with the working directory
- Invalid command syntax
- Sandboxing restrictions
- LLM provider authentication issues

**Raw Output:**
\`\`\`
${result.output}
\`\`\`

Please ensure Aglit CLI is installed and accessible in your environment.`,
          workingDirectory,
          error: result.error || `Exit code ${result.exitCode}`,
          rawOutput: result.output,
          provider
        });
      }

      return this.createSuccessResult({
        workingDirectory,
        output: result.output,
        duration: result.duration,
        exitCode: result.exitCode,
        provider
      });

    } catch (error: any) {
      console.error(`❌ [BaseLLMActionTool] ${provider} LLM action failed:`, error);

      return this.createErrorResult({
        message: `**LLM Action Error**

**Error:** ${error.message}

**Common issues:**
- Working directory does not exist or is not accessible
- Aglit CLI is not installed or not in PATH
- Permission issues with the working directory or files
- Command execution timeout
- Sandboxing restrictions
- LLM provider authentication or configuration issues

Please verify the working directory exists and Aglit CLI is properly installed.`,
        workingDirectory,
        error: error.message,
        provider
      });
    }
  }

  /**
   * Create the aglit CLI command with escaped prompt
   */
  private createAglitCommand(prompt: string, provider: LLMProvider): string {
    // Escape the prompt for shell safety using printf for better compatibility
    const escapedPrompt = prompt.replace(/\\/g, '\\\\').replace(/'/g, "'\"'\"'").replace(/"/g, '\\"');
    return `printf '%s' "${escapedPrompt}" | aglit --one-shot --provider ${provider}`;
  }

  /**
   * Create a success result
   */
  protected createSuccessResult(params: {
    workingDirectory: string;
    output: string;
    duration?: number;
    exitCode?: number;
    provider: LLMProvider;
  }): CallToolResult {
    const { workingDirectory, output, duration, exitCode, provider } = params;

    return {
      content: [{
        type: 'text',
        text: `**LLM Action Results** (${provider.toUpperCase()})

**Provider:** ${provider.toUpperCase()}
**Working Directory:** \`${workingDirectory}\`
**Execution Date:** ${new Date().toISOString()}

---

${output}

---

*Analysis performed by ${provider.toUpperCase()} via Aglit CLI with sandboxed access.*`
      }],
      isError: false,
      _meta: {
        provider,
        workingDirectory,
        actionPerformed: true,
        duration,
        exitCode,
        sandboxed: true
      }
    };
  }

  /**
   * Create an error result
   */
  protected createErrorResult(params: {
    message: string;
    workingDirectory?: string;
    error?: string;
    rawOutput?: string;
    provider: LLMProvider;
  }): CallToolResult {
    const { message, workingDirectory, error, rawOutput, provider } = params;

    return {
      content: [{
        type: 'text',
        text: message
      }],
      isError: true,
      _meta: {
        provider,
        workingDirectory,
        actionPerformed: false,
        error,
        rawOutput,
        sandboxed: true
      }
    };
  }

  /**
   * Validate that a prompt is not empty and meaningful
   */
  private validatePrompt(prompt: string): void {
    if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new Error('Prompt is required and must be a non-empty string');
    }

    if (prompt.trim().length < 3) {
      throw new Error('Prompt must be at least 3 characters long');
    }
  }
}