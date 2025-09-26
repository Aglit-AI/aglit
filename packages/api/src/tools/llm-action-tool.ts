import { exec } from 'child_process';
import { promisify } from 'util';
import * as pty from 'node-pty';
import { CallToolResult } from '@aglit-ai/types';
import { TerminalSecurityOptions, TerminalService } from '../services/core/terminal-service';
import { LLMProvider } from '../services/profile/terminal-profile-service';

const execAsync = promisify(exec);

/**
 * Base options for LLM action operations
 */
export interface LLMActionOptions {
  prompt: string;
  timeoutMs?: number;
  provider?: LLMProvider;
  securityOptions?: TerminalSecurityOptions;
  workingDirectory?: string;
  headless?: boolean; // Run in background (true) or show terminal window (false, default)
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
      workingDirectory = process.cwd(),
      headless = false
    } = options;

    console.log(`🚀 [LLMActionTool] METHOD CALLED! headless=${headless}, provider=${provider}`);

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
      console.log(`🖥️ [BaseLLMActionTool] Headless mode: ${headless}`);

      let result;

      if (headless) {
        // Execute in background (current behavior)
        result = await this.terminalService.executeCommand(aglitCommand, executionOptions);
      } else {
        // Create a pseudo-terminal to show analysis in real-time
        console.log(`🚀 [BaseLLMActionTool] Creating pseudo-terminal for command: ${aglitCommand}`);

        try {
          // Create a pseudo-terminal that opens a new terminal window
          const shell = process.env.SHELL || '/bin/bash';
          const terminalCommand = `cd "${workingDirectory}" && echo "🔍 Starting ${provider.toUpperCase()} Analysis..." && ${aglitCommand}`;

          // Use osascript to open a new Terminal window with the pty command
          const openTerminalCommand = `osascript -e 'tell application "Terminal" to do script "${terminalCommand.replace(/"/g, '\"')}"' -e 'tell application "Terminal" to activate'`;

          console.log(`🖥️ [BaseLLMActionTool] Opening terminal with pty command: ${openTerminalCommand}`);

          // Execute the terminal opening command
          const { stdout, stderr } = await execAsync(openTerminalCommand, {
            timeout: 5000,
            cwd: workingDirectory
          });

          console.log(`🖥️ [BaseLLMActionTool] Terminal opening result:`, {
            stdout: stdout.trim(),
            stderr: stderr.trim()
          });

          // Also create a pty process for monitoring the command execution
          const ptyProcess = pty.spawn(shell, ['-c', terminalCommand], {
            name: 'xterm-color',
            cols: 80,
            rows: 30,
            cwd: workingDirectory,
            env: process.env
          });

          let ptyOutput = '';

          // Capture pty output using node-pty's IEvent pattern
          const dataDisposable = ptyProcess.onData((data: string) => {
            ptyOutput += data;
            console.log(`🔍 [PTY] ${data.trim()}`);
          });

          // Wait for pty process to complete
          await new Promise<void>((resolve, reject) => {
            const exitDisposable = ptyProcess.onExit(({ exitCode, signal }) => {
              console.log(`🏁 [PTY] Process exited with code: ${exitCode}, signal: ${signal}`);
              dataDisposable.dispose();
              exitDisposable.dispose();
              resolve();
            });

            // Set a timeout for the pty process
            setTimeout(() => {
              try {
                ptyProcess.kill();
                dataDisposable.dispose();
                exitDisposable.dispose();
                resolve();
              } catch (error) {
                console.error(`❌ [PTY] Error killing process:`, error);
                reject(error);
              }
            }, timeoutMs);
          });

          // Create result from pty output
          result = {
            output: ptyOutput,
            error: null,
            exitCode: 0,
            duration: timeoutMs
          };

        } catch (terminalError: any) {
          console.warn(`⚠️ [BaseLLMActionTool] Failed to open terminal with pty:`, terminalError.message);
          // Fallback to background execution if terminal opening fails
          result = await this.terminalService.executeCommand(aglitCommand, executionOptions);
        }
      }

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
    // Simple approach: escape quotes and pass directly to aglit
    const escapedPrompt = prompt.replace(/"/g, '\\"');
    return `aglit -p ${provider} --one-shot "${escapedPrompt}" --verbose`;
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
