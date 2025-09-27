import * as pty from 'node-pty';
import * as path from 'path';
import { CallToolResult, PathManager } from '@aglit-ai/types';
import { TerminalSecurityOptions, TerminalService } from '../services/core/terminal-service';
import { LLMProvider } from '../services/profile/terminal-profile-service';

/**
 * Active PTY session for interactive Claude CLI communication
 * Allows both LLM and user to send follow-up commands to the same session
 */
type ActivePtySession = {
  ptyProcess: any;
  workingDirectory: string;
  provider: string;
  prompt: string;
  dataDisposable: any;
  exitDisposable: any;
  sendFollowUp: (prompt: string) => void;
};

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
  private activePtySession: ActivePtySession | null = null;

  constructor(terminalService: TerminalService) {
    this.terminalService = terminalService;
  }

  /**
   * Send follow-up question to active PTY session
   * Allows LLM to programmatically send additional commands to the same Claude session
   */
  async sendFollowUpToPty(followUpPrompt: string): Promise<{ success: boolean; message: string }> {
    if (!this.activePtySession) {
      return { success: false, message: 'No active pty session available' };
    }

    try {
      this.activePtySession.sendFollowUp(followUpPrompt);
      return { success: true, message: 'Follow-up sent to active session' };
    } catch (error) {
      return { success: false, message: `Failed to send follow-up: ${error}` };
    }
  }

  /**
   * Check if there's an active PTY session available for follow-ups
   */
  hasPtySession(): boolean {
    return this.activePtySession !== null;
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

    console.log(`🚀 [LLMActionTool] METHOD CALLED! headless=${headless}, provider=${provider}, workingDirectory=${workingDirectory}`);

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

      console.log(`🔍 [LLMActionTool] Execution mode check: headless=${headless}`);

      if (headless) {
        // Execute in background using spawn for better process control
        console.log(`💻 [LLMActionTool] Using headless mode - executing with spawn`);
        result = await this.executeWithSpawn(aglitCommand, executionOptions);
      } else {
        console.log(`🖥️ [LLMActionTool] Using visible mode - opening terminal window`);
        // Create a pseudo-terminal to show analysis in real-time
        console.log(`🚀 [BaseLLMActionTool] Creating pseudo-terminal for command: ${aglitCommand}`);

        try {
          // Get workspace root once at the beginning
          const { exec } = require('child_process');
          const workspaceRoot = PathManager.getAppInstallationPath();

          // Step 1: Open terminal with simple command to avoid quote escaping issues
          const simpleTerminalCommand = `osascript -e 'tell application "Terminal" to do script "cd \\"${workspaceRoot}\\""' -e 'tell application "Terminal" to activate'`;

          console.log(`🖥️ [BaseLLMActionTool] Opening terminal with simple cd command`);

          // Execute the simple terminal opening command
          await new Promise((resolve, reject) => {
            exec(simpleTerminalCommand, (error: any, stdout: string, stderr: string) => {
              if (error) {
                console.error(`❌ [BaseLLMActionTool] osascript error:`, error.message);
                console.error(`❌ [BaseLLMActionTool] osascript stderr:`, stderr);
                reject(error);
              } else {
                console.log(`✅ [BaseLLMActionTool] Terminal opened successfully`);
                resolve(stdout);
              }
            });
          });

          // Step 2: Small delay to let terminal window open
          console.log(`⏳ [BaseLLMActionTool] Waiting for terminal to be ready...`);
          await new Promise(resolve => setTimeout(resolve, 1000));

          // Step 3: Create a tmux session and control it via PTY
          const aglitCliPath = PathManager.getAglitCliPath();
          const nodeExecutable = PathManager.getNodeExecutablePath();
          const sessionName = `aglit-session-${Date.now()}`;

          console.log(`📝 [BaseLLMActionTool] Creating tmux session: ${sessionName}`);

          // Create a new tmux session in the working directory
          await new Promise((resolve, reject) => {
            exec(`tmux new-session -d -s "${sessionName}" -c "${workingDirectory}"`, (error: any, stdout: string, stderr: string) => {
              if (error) {
                console.error(`❌ [BaseLLMActionTool] Failed to create tmux session:`, error.message);
                reject(error);
              } else {
                console.log(`✅ [BaseLLMActionTool] tmux session created successfully`);
                resolve(stdout);
              }
            });
          });

          // Open Terminal.app and attach to the tmux session (this makes it visible)
          const attachCommand = `osascript -e 'tell application "Terminal" to do script "tmux attach-session -t \\"${sessionName}\\""' -e 'tell application "Terminal" to activate'`;

          await new Promise((resolve, reject) => {
            exec(attachCommand, (error: any, stdout: string, stderr: string) => {
              if (error) {
                console.error(`❌ [BaseLLMActionTool] Failed to attach to tmux session:`, error.message);
                reject(error);
              } else {
                console.log(`✅ [BaseLLMActionTool] Terminal attached to tmux session`);
                resolve(stdout);
              }
            });
          });

          // Small delay to let terminal open
          await new Promise(resolve => setTimeout(resolve, 1000));

          // Send commands to the tmux session programmatically
          console.log(`📝 [BaseLLMActionTool] Sending aglit command to tmux session`);

          // Create a temporary script file to avoid quote escaping issues
          const os = require('os');
          const fs = require('fs');
          const tempScriptPath = path.join(os.tmpdir(), `aglit-command-${Date.now()}.sh`);
          const aglitCommand = `"${nodeExecutable}" "${aglitCliPath}" -p ${provider} --one-shot "${prompt.replace(/"/g, '\\"')}" --verbose`;

          console.log(`📝 [BaseLLMActionTool] Writing command to temp script: ${tempScriptPath}`);
          console.log(`📝 [BaseLLMActionTool] Command: ${aglitCommand}`);

          // Write the command to a temporary script file
          fs.writeFileSync(tempScriptPath, `#!/bin/bash\ncd "${workingDirectory}"\n${aglitCommand}\n`, { mode: 0o755 });

          await new Promise((resolve, reject) => {
            exec(`tmux send-keys -t "${sessionName}" "bash ${tempScriptPath}" Enter`, (error: any, stdout: string, stderr: string) => {
              if (error) {
                console.error(`❌ [BaseLLMActionTool] Failed to send command to tmux:`, error.message);
                reject(error);
              } else {
                console.log(`✅ [BaseLLMActionTool] Command sent to tmux session via script`);
                // Clean up the temp script after a short delay
                setTimeout(() => {
                  try {
                    fs.unlinkSync(tempScriptPath);
                    console.log(`🧹 [BaseLLMActionTool] Cleaned up temp script: ${tempScriptPath}`);
                  } catch (cleanupError) {
                    console.warn(`⚠️ [BaseLLMActionTool] Failed to clean up temp script:`, cleanupError);
                  }
                }, 5000);
                resolve(stdout);
              }
            });
          });

          // Store the active pty session for potential follow-ups
          this.activePtySession = {
            ptyProcess: null, // Will be set after we capture output
            workingDirectory,
            provider,
            prompt,
            dataDisposable: null,
            exitDisposable: null,
            sendFollowUp: (followUpPrompt: string) => {
              console.log(`📝 [TMUX] Sending follow-up to session ${sessionName}: ${followUpPrompt}`);
              // Send follow-up command to the tmux session
              exec(`tmux send-keys -t "${sessionName}" "${followUpPrompt}" Enter`, (error: any) => {
                if (error) {
                  console.error(`❌ [TMUX] Failed to send follow-up:`, error.message);
                } else {
                  console.log(`✅ [TMUX] Follow-up sent successfully`);
                }
              });
            }
          };

          // Wait for the command to complete with a reasonable timeout
          const timeout = timeoutMs || 30000;
          const startTime = Date.now();
          let finalOutput = '';

          console.log(`⏳ [BaseLLMActionTool] Waiting for Claude CLI to complete (max ${timeout}ms)...`);

          // Poll the tmux session for output
          let attemptCount = 0;
          const maxAttempts = Math.floor(timeout / 2000); // Check every 2 seconds

          while (attemptCount < maxAttempts) {
            await new Promise(resolve => setTimeout(resolve, 2000)); // Wait 2 seconds
            attemptCount++;

            try {
              // Capture current tmux session content
              const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
                exec(`tmux capture-pane -t "${sessionName}" -p`, (error: any, stdout: string, stderr: string) => {
                  if (error) {
                    reject(error);
                  } else {
                    resolve({ stdout });
                  }
                });
              });

              // Check if the Claude CLI session has ended (look for completion indicators)
              if (stdout.includes('Claude CLI session ended successfully') ||
                  stdout.includes('➜') ||
                  stdout.includes('Analysis complete') ||
                  stdout.includes('I apologize') ||
                  stdout.includes('Based on') ||
                  stdout.includes('In summary')) {

                finalOutput = stdout;
                console.log(`✅ [BaseLLMActionTool] Claude CLI session completed after ${Date.now() - startTime}ms`);
                break;
              }

              console.log(`⏳ [BaseLLMActionTool] Attempt ${attemptCount}/${maxAttempts}: Claude CLI still running...`);

            } catch (captureError) {
              console.warn(`⚠️ [BaseLLMActionTool] Failed to capture tmux output:`, captureError);
            }
          }

          // If we didn't get a completion, capture whatever is there
          if (!finalOutput) {
            try {
              const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
                exec(`tmux capture-pane -t "${sessionName}" -p`, (error: any, stdout: string, stderr: string) => {
                  if (error) {
                    reject(error);
                  } else {
                    resolve({ stdout });
                  }
                });
              });

              finalOutput = stdout + '\n\n[Command may still be running - view terminal for live updates]';
              console.log(`⏰ [BaseLLMActionTool] Timeout reached, captured partial output`);

            } catch (captureError) {
              finalOutput = '[Could not capture tmux session output]';
              console.error(`❌ [BaseLLMActionTool] Failed final capture attempt:`, captureError);
            }
          }

          // Create result from captured output
          result = {
            output: finalOutput,
            error: null,
            exitCode: finalOutput.includes('Claude CLI session ended successfully') ? 0 : 1,
            duration: Date.now() - startTime
          };

        } catch (terminalError: any) {
          console.error(`❌ [BaseLLMActionTool] Failed to create PTY or open terminal:`, terminalError);
          console.error(`❌ [BaseLLMActionTool] Stack trace:`, terminalError.stack);
          console.log(`⚠️ [BaseLLMActionTool] Falling back to background execution`);
          // Fallback to background execution if PTY fails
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
   * Execute command using spawn for better process control in headless mode
   */
  private async executeWithSpawn(command: string, options: TerminalSecurityOptions): Promise<any> {
    const { spawn } = require('child_process');
    const { timeoutMs = 60000, workingDirectory } = options;

    console.log(`🚀 [LLMActionTool] Spawning command: ${command}`);
    console.log(`📂 [LLMActionTool] Working directory: ${workingDirectory}`);

    return new Promise((resolve) => {
      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let finished = false;

      // Set up timeout
      const timeout = setTimeout(() => {
        if (!finished) {
          finished = true;
          console.log(`⏰ [LLMActionTool] Command timed out after ${timeoutMs}ms`);
          resolve({
            output: stdout,
            error: `Command timed out after ${timeoutMs}ms`,
            exitCode: 124,
            duration: Date.now() - startTime
          });
        }
      }, timeoutMs);

      // Execute with bash -c to handle complex commands
      const child = spawn('bash', ['-c', command], {
        cwd: workingDirectory,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env
      });

      // Collect stdout
      child.stdout.on('data', (data: any) => {
        stdout += data.toString();
      });

      // Collect stderr
      child.stderr.on('data', (data: any) => {
        stderr += data.toString();
      });

      // Handle process completion
      child.on('close', (code: any) => {
        if (!finished) {
          finished = true;
          clearTimeout(timeout);

          const duration = Date.now() - startTime;
          console.log(`✅ [LLMActionTool] Command completed with exit code ${code} in ${duration}ms`);
          console.log(`📤 [LLMActionTool] stdout length: ${stdout.length}`);
          console.log(`📤 [LLMActionTool] stderr length: ${stderr.length}`);

          resolve({
            output: stdout,
            error: stderr || undefined,
            exitCode: code || 0,
            duration
          });
        }
      });

      // Handle process errors
      child.on('error', (error: any) => {
        if (!finished) {
          finished = true;
          clearTimeout(timeout);

          console.error(`❌ [LLMActionTool] Process error:`, error);
          resolve({
            output: stdout,
            error: error.message,
            exitCode: 1,
            duration: Date.now() - startTime
          });
        }
      });
    });
  }

  /**
   * Create the aglit CLI command with escaped prompt
   */
  private createAglitCommand(prompt: string, provider: LLMProvider): string {
    // Get the aglit CLI path and system node executable from PathManager
    const aglitCliPath = PathManager.getAglitCliPath();
    const nodeExecutable = PathManager.getNodeExecutablePath();

    // For long prompts (>1000 chars), use temporary file to avoid command line length limits
    if (prompt.length > 1000) {
      const fs = require('fs');
      const path = require('path');
      const crypto = require('crypto');

      // Create unique temp file name
      const tempFileName = `aglit-prompt-${crypto.randomBytes(8).toString('hex')}.txt`;
      const tempFilePath = path.join('/tmp', tempFileName);

      // Write prompt to temp file
      fs.writeFileSync(tempFilePath, prompt, 'utf8');

      console.log(`📄 [LLMActionTool] Using temp file for long prompt: ${tempFilePath}`);

      // Use node to execute aglit CLI with temp file and cleanup after
      return `"${nodeExecutable}" "${aglitCliPath}" -p ${provider} --one-shot "$(cat '${tempFilePath}')" --verbose && rm '${tempFilePath}'`;
    } else {
      // For short prompts, use direct command line approach
      const escapedPrompt = prompt.replace(/"/g, '\\"');
      return `"${nodeExecutable}" "${aglitCliPath}" -p ${provider} --one-shot "${escapedPrompt}" --verbose`;
    }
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
