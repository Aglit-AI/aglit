/**
 * Execute Command Tool
 * Provides secure terminal command execution with streaming support
 */

import { spawn, ChildProcess } from 'child_process';
import { CallToolResult } from '../../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../../tool-registry.js';
import { TerminalSecurity } from '../utils/security.js';
import { TerminalUtils, ProcessInfo } from '../utils/common.js';

export class ExecuteCommandTool {
  private runningProcesses: Map<number, ProcessInfo> = new Map();

  constructor() {
    // Clean up processes on exit
    process.on('exit', () => {
      this.cleanup();
    });
    process.on('SIGINT', () => {
      this.cleanup();
      process.exit(0);
    });
  }

  public getToolDefinition() {
    return {
      id: 'execute_command',
      name: 'execute_command',
      description: 'Execute a terminal command with streaming output support. Use for running shell commands, scripts, and system operations.',
      category: 'terminal',
      inputSchema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'The command to execute (e.g., "ls -la", "npm install", "git status")'
          },
          workingDirectory: {
            type: 'string',
            description: 'Working directory for command execution. Defaults to current directory.',
            default: process.cwd()
          },
          timeout: {
            type: 'number',
            description: 'Command timeout in milliseconds (default: 30000, max: 300000)',
            default: 30000,
            maximum: 300000
          },
          streaming: {
            type: 'boolean',
            description: 'Enable streaming output for long-running commands',
            default: false
          },
          environment: {
            type: 'object',
            description: 'Additional environment variables',
            additionalProperties: { type: 'string' }
          }
        },
        required: ['command']
      },
      outputSchema: {
        type: 'object',
        properties: {
          stdout: { type: 'string', description: 'Standard output' },
          stderr: { type: 'string', description: 'Standard error output' },
          exitCode: { type: 'number', description: 'Process exit code' },
          success: { type: 'boolean', description: 'Whether command succeeded' },
          pid: { type: 'number', description: 'Process ID' }
        }
      }
    };
  }

  public async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      command,
      workingDirectory,
      timeout = 30000,
      streaming = false,
      environment = {}
    } = args;

    // Security check
    if (TerminalSecurity.isDangerousCommand(command)) {
      return {
        content: [{
          type: 'text',
          text: TerminalSecurity.getSecurityWarning(command)
        }],
        isError: true
      };
    }

    const safeWorkingDir = TerminalUtils.getSafeWorkingDirectory(workingDirectory);
    const validTimeout = TerminalUtils.validateTimeout(timeout);
    const commandName = TerminalUtils.extractCommandName(command);
    const isLongRunning = TerminalUtils.isLongRunningCommand(command);

    console.log(`🖥️  [TERMINAL] Executing: "${TerminalSecurity.sanitizeForLogging(command)}" in ${safeWorkingDir}`);

    return new Promise((resolve) => {
      const { shell, flag } = TerminalUtils.getShellCommand();
      const childProcess = spawn(shell, [flag, command], {
        cwd: safeWorkingDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: TerminalUtils.buildEnvironment(environment)
      });

      if (!childProcess.pid) {
        resolve({
          content: [{
            type: 'text',
            text: `❌ **Process Start Failed**\n\nUnable to get process ID for command: ${command}`
          }],
          isError: true
        });
        return;
      }

      const processInfo: ProcessInfo = {
        pid: childProcess.pid,
        command: commandName,
        startTime: new Date(),
        process: childProcess
      };

      this.runningProcesses.set(childProcess.pid, processInfo);

      let stdout = '';
      let stderr = '';
      let isTimeout = false;
      const startTime = Date.now();

      // Set up timeout
      const timeoutId = setTimeout(() => {
        isTimeout = true;
        console.log(`⏱️ [TERMINAL] Command timeout after ${TerminalUtils.formatDuration(validTimeout)}: ${commandName}`);

        // Graceful termination first
        childProcess.kill('SIGTERM');

        // Force kill after 5 seconds
        setTimeout(() => {
          if (!childProcess.killed) {
            childProcess.kill('SIGKILL');
          }
        }, 5000);
      }, validTimeout);

      childProcess.stdout?.on('data', (data) => {
        const output = data.toString();
        stdout += output;

        if (streaming && context?.streamUpdate) {
          context.streamUpdate('stdout', {
            data: output,
            pid: childProcess.pid || 0,
            command: commandName
          });
        }
      });

      childProcess.stderr?.on('data', (data) => {
        const output = data.toString();
        stderr += output;

        if (streaming && context?.streamUpdate) {
          context.streamUpdate('stderr', {
            data: output,
            pid: childProcess.pid || 0,
            command: commandName
          });
        }
      });

      childProcess.on('close', (code) => {
        clearTimeout(timeoutId);
        if (childProcess.pid) {
          this.runningProcesses.delete(childProcess.pid);
        }

        const executionTime = Date.now() - startTime;
        const exitCode = code !== null ? code : -1;
        const success = exitCode === 0 && !isTimeout;

        console.log(`🖥️  [TERMINAL] Command "${commandName}" completed: code=${code}, time=${TerminalUtils.formatDuration(executionTime)}, timeout=${isTimeout}`);

        // Sanitize outputs
        const sanitizedStdout = TerminalUtils.sanitizeOutput(stdout);
        const sanitizedStderr = TerminalUtils.sanitizeOutput(stderr);

        const result: CallToolResult = {
          content: [{
            type: 'text',
            text: this.formatExecutionResult({
              command,
              workingDirectory: safeWorkingDir,
              exitCode,
              success,
              isTimeout,
              executionTime,
              stdout: sanitizedStdout,
              stderr: sanitizedStderr,
              isLongRunning
            })
          }],
          isError: !success,
          _meta: {
            toolName: 'execute_command',
            command: TerminalSecurity.sanitizeForLogging(command),
            workingDirectory: safeWorkingDir,
            exitCode,
            success,
            pid: childProcess.pid || 0,
            timeout: isTimeout,
            executionTime,
            outputLength: stdout.length,
            errorLength: stderr.length,
            isLongRunning
          }
        };

        resolve(result);
      });

      childProcess.on('error', (error) => {
        clearTimeout(timeoutId);
        if (childProcess.pid) {
          this.runningProcesses.delete(childProcess.pid);
        }

        const executionTime = Date.now() - startTime;
        console.error(`🖥️  [TERMINAL] Process error after ${TerminalUtils.formatDuration(executionTime)}:`, error);

        resolve({
          content: [{
            type: 'text',
            text: `**Terminal Command Failed**

**Command:** \`${command}\`
**Working Directory:** ${safeWorkingDir}
**Error:** ${error.message}
**Execution Time:** ${TerminalUtils.formatDuration(executionTime)}

**Common Issues:**
- Command not found in PATH
- Invalid command syntax
- Working directory doesn't exist
- Permission denied
- Required dependencies not installed`
          }],
          isError: true,
          _meta: {
            toolName: 'execute_command',
            command: TerminalSecurity.sanitizeForLogging(command),
            workingDirectory: safeWorkingDir,
            error: error.message,
            executionTime
          }
        });
      });
    });
  }

  private formatExecutionResult(result: {
    command: string;
    workingDirectory: string;
    exitCode: number;
    success: boolean;
    isTimeout: boolean;
    executionTime: number;
    stdout: string;
    stderr: string;
    isLongRunning: boolean;
  }): string {
    const statusIcon = result.success ? '✅' : '❌';
    const timeoutWarning = result.isTimeout ? '⏱️ **Timeout:** Command exceeded time limit\n' : '';
    const longRunningNote = result.isLongRunning && result.success
      ? '📍 **Note:** This appears to be a long-running command. It may continue in the background.\n'
      : '';

    return `**Terminal Command Execution**

**Command:** \`${result.command}\`
**Working Directory:** ${result.workingDirectory}
**Exit Code:** ${result.exitCode}
**Execution Time:** ${TerminalUtils.formatDuration(result.executionTime)}
**Status:** ${statusIcon} ${result.success ? 'Success' : 'Failed'}
${timeoutWarning}${longRunningNote}
${result.stdout ? `**Output:**\n\`\`\`\n${result.stdout.trim()}\n\`\`\`` : ''}
${result.stderr ? `\n**Error Output:**\n\`\`\`\n${result.stderr.trim()}\n\`\`\`` : ''}`;
  }

  /**
   * Get currently running processes
   */
  public getRunningProcesses(): ProcessInfo[] {
    return Array.from(this.runningProcesses.values());
  }

  /**
   * Kill a specific running process
   */
  public killProcess(pid: number, signal: string = 'SIGTERM'): boolean {
    const processInfo = this.runningProcesses.get(pid);
    if (!processInfo) {
      return false;
    }

    try {
      processInfo.process.kill(signal as NodeJS.Signals);
      return true;
    } catch (error) {
      console.error(`Failed to kill process ${pid}:`, error);
      return false;
    }
  }

  /**
   * Clean up all running processes
   */
  public cleanup(): void {
    const processCount = this.runningProcesses.size;
    if (processCount > 0) {
      console.log(`🧹 [TERMINAL] Cleaning up ${processCount} running processes`);
    }

    for (const [pid, processInfo] of this.runningProcesses) {
      try {
        if (!processInfo.process.killed) {
          processInfo.process.kill('SIGTERM');

          // Force kill after 5 seconds
          setTimeout(() => {
            if (!processInfo.process.killed) {
              processInfo.process.kill('SIGKILL');
            }
          }, 5000);
        }
      } catch (error) {
        console.warn(`⚠️ [TERMINAL] Failed to cleanup process ${pid}:`, error);
      }
    }

    this.runningProcesses.clear();
  }
}