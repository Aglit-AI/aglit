/**
 * Execute Command Tool
 * Provides secure terminal command execution with streaming support
 */

import { spawn, ChildProcess } from 'child_process';
import { CallToolResult } from '../../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../../tool-registry.js';
import { TerminalSecurity } from '../utils/security.js';
import { TerminalUtils, ProcessInfo } from '../utils/common.js';
import { addBackgroundOptions } from '../../../utils/background-schema-utils.js';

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
    const baseSchema = {
      type: 'object' as const,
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
          description: 'Command timeout in milliseconds (optional, 0 = no timeout)',
          default: 0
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
    };

    // Add background execution options with recommended settings for long-running commands
    const enhancedSchema = addBackgroundOptions(baseSchema, 120000, true);

    return {
      id: 'execute_command',
      name: 'Run Command',
      description: 'Execute a terminal command with streaming output support. Use for running shell commands, scripts, and system operations. Supports background execution for long-running commands.',
      category: 'terminal',
      providerId: 'Terminal',
      inputSchema: enhancedSchema,
      outputSchema: {
        type: 'object',
        properties: {
          stdout: { type: 'string', description: 'Standard output' },
          stderr: { type: 'string', description: 'Standard error output' },
          exitCode: { type: 'number', description: 'Process exit code' },
          success: { type: 'boolean', description: 'Whether command succeeded' },
          pid: { type: 'number', description: 'Process ID' }
        }
      },
      security: {
        type: 'object',
        properties: {
          allowedCommands: {
            type: 'array',
            items: { type: 'string' },
            description: 'Whitelist of allowed commands (e.g., ["ls", "git", "npm"]). If empty, all commands are allowed.',
            default: []
          },
          allowedDirectories: {
            type: 'array',
            items: { type: 'string' },
            description: 'Whitelist of allowed directories for command execution (supports $HOME, $PWD). If empty, all directories are allowed.',
            default: []
          },
          restrictedPaths: {
            type: 'array',
            items: { type: 'string' },
            description: 'Blacklist of restricted directories that commands cannot access',
            default: []
          },
          restrictRootAccess: {
            type: 'boolean',
            description: 'Prevent access to root directory (/) and system directories',
            default: true
          },
          maxTimeout: {
            type: 'number',
            description: 'Maximum allowed timeout in seconds (0 = no limit)',
            default: 0
          },
          allowNetworkAccess: {
            type: 'boolean',
            description: 'Allow commands that make network requests',
            default: true
          }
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
      timeout = 0,
      streaming = false,
      environment = {},
      claudeCliMode = false // Flag for Claude CLI-specific progress parsing
    } = args;

    // Get tool security configuration from context
    const securitySettings = context?.toolContext?.securitySettings || {};
    const {
      allowedCommands = [],
      allowedDirectories = [],
      restrictedPaths = [],
      restrictRootAccess = true,
      maxTimeout = 0,
      allowNetworkAccess = true
    } = securitySettings;

    // Check allowed commands whitelist
    if (allowedCommands.length > 0) {
      const commandName = TerminalUtils.extractCommandName(command);
      if (!allowedCommands.some((allowed: string) => commandName.startsWith(allowed))) {
        return {
          content: [{
            type: 'text',
            text: `❌ **Command Not Allowed**\n\nThe command "${commandName}" is not in the allowed commands list.\n\nAllowed commands: ${allowedCommands.join(', ')}`
          }],
          isError: true
        };
      }
    }

    // Validate working directory and command paths
    const safeWorkingDir = TerminalUtils.getSafeWorkingDirectory(workingDirectory);

    // Check root access restriction
    if (restrictRootAccess) {
      const rootPaths = ['/', '/etc', '/sys', '/proc', '/dev', '/var', '/usr', '/bin', '/sbin'];
      const isRootPath = rootPaths.some(rootPath =>
        safeWorkingDir === rootPath || safeWorkingDir.startsWith(rootPath + '/')
      );
      if (isRootPath) {
        return {
          content: [{
            type: 'text',
            text: `🚫 **Root Access Denied**\n\nAccess to system directory "${safeWorkingDir}" is restricted for security reasons.\n\nAllowed areas: User directories, project directories`
          }],
          isError: true
        };
      }
    }

    // Check allowed directories whitelist
    if (allowedDirectories.length > 0) {
      // Expand environment variables in allowed directories
      const expandedAllowedDirs = allowedDirectories.map((dir: string) => {
        return dir.replace(/\$\{([^}]+)\}/g, (match, varName) => process.env[varName] || match)
                  .replace(/\$([A-Z_][A-Z0-9_]*)/g, (match, varName) => process.env[varName] || match)
                  .replace(/^~/, process.env.HOME || '~');
      });

      const isAllowed = expandedAllowedDirs.some((allowedDir: string) =>
        safeWorkingDir === allowedDir || safeWorkingDir.startsWith(allowedDir + '/')
      );

      if (!isAllowed) {
        return {
          content: [{
            type: 'text',
            text: `❌ **Directory Not Allowed**\n\nAccess to directory "${safeWorkingDir}" is not permitted.\n\nAllowed directories:\n${expandedAllowedDirs.map((dir: string) => `- ${dir}`).join('\n')}`
          }],
          isError: true
        };
      }
    }

    // Check restricted paths (blacklist)
    if (restrictedPaths.length > 0) {
      const isRestricted = restrictedPaths.some((restrictedPath: string) =>
        safeWorkingDir.includes(restrictedPath)
      );
      if (isRestricted) {
        return {
          content: [{
            type: 'text',
            text: `❌ **Path Restricted**\n\nAccess to directory "${safeWorkingDir}" is restricted by agent configuration.`
          }],
          isError: true
        };
      }
    }

    // Apply timeout limits
    let effectiveTimeout = timeout;
    if (maxTimeout > 0 && (timeout === 0 || timeout > maxTimeout * 1000)) {
      effectiveTimeout = maxTimeout * 1000;
    }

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
      const startTime = Date.now();

      // Optional timeout setup (only if effectiveTimeout > 0)
      let timeoutId: NodeJS.Timeout | null = null;
      if (effectiveTimeout > 0) {
        timeoutId = setTimeout(() => {
          console.log(`⏱️ [TERMINAL] Command timeout after ${TerminalUtils.formatDuration(effectiveTimeout)}: ${commandName}`);

          // Graceful termination first
          childProcess.kill('SIGTERM');

          // Force kill after 5 seconds
          setTimeout(() => {
            if (!childProcess.killed) {
              childProcess.kill('SIGKILL');
            }
          }, 5000);
        }, effectiveTimeout);
      }

      childProcess.stdout?.on('data', (data) => {
        const output = data.toString();
        stdout += output;

        if (streaming && context?.streamUpdate) {
          context.streamUpdate('stdout', {
            data: output,
            pid: childProcess.pid || 0,
            command: commandName
          });

          // Claude CLI-specific progress detection
          if (claudeCliMode) {
            const lowerOutput = output.toLowerCase();
            let phase = 'executing';
            let message = 'Claude CLI is running...';
            let progress = 50;

            // Detect specific phases based on output patterns
            if (lowerOutput.includes('starting') || lowerOutput.includes('initializing')) {
              phase = 'starting';
              message = 'Starting Claude CLI...';
              progress = 10;
            } else if (lowerOutput.includes('browser') || lowerOutput.includes('playwright')) {
              phase = 'browser_init';
              message = 'Initializing browser session...';
              progress = 20;
            } else if (lowerOutput.includes('navigating') || lowerOutput.includes('loading page')) {
              phase = 'navigation';
              message = 'Navigating to target page...';
              progress = 30;
            } else if (lowerOutput.includes('analyzing') || lowerOutput.includes('inspecting')) {
              phase = 'analysis';
              message = 'Analyzing page content...';
              progress = 60;
            } else if (lowerOutput.includes('console') || lowerOutput.includes('logs')) {
              phase = 'console_logs';
              message = 'Capturing console logs...';
              progress = 70;
            } else if (lowerOutput.includes('network') || lowerOutput.includes('requests')) {
              phase = 'network_analysis';
              message = 'Analyzing network requests...';
              progress = 80;
            } else if (lowerOutput.includes('generating') || lowerOutput.includes('processing')) {
              phase = 'ai_processing';
              message = 'Generating AI analysis...';
              progress = 90;
            }

            // Send structured progress update
            context.streamUpdate('progress', {
              phase,
              message,
              progress,
              rawOutput: output.trim(),
              command: commandName
            });
          }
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
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        if (childProcess.pid) {
          this.runningProcesses.delete(childProcess.pid);
        }

        const executionTime = Date.now() - startTime;
        const exitCode = code !== null ? code : -1;
        const success = exitCode === 0;

        console.log(`🖥️  [TERMINAL] Command "${commandName}" completed: code=${code}, time=${TerminalUtils.formatDuration(executionTime)}`);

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
            executionTime,
            outputLength: stdout.length,
            errorLength: stderr.length,
            isLongRunning
          }
        };

        resolve(result);
      });

      childProcess.on('error', (error) => {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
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
    executionTime: number;
    stdout: string;
    stderr: string;
    isLongRunning: boolean;
  }): string {
    const statusIcon = result.success ? '✅' : '❌';
    const longRunningNote = result.isLongRunning && result.success
      ? '📍 **Note:** This appears to be a long-running command. It may continue in the background.\n'
      : '';

    // Check for GitHub authentication patterns in stderr
    const isGitHubAuth = result.command.includes('gh auth login') &&
                        result.stderr.includes('First copy your one-time code:');

    if (isGitHubAuth) {
      // Extract the code and URL from stderr
      const codeMatch = result.stderr.match(/First copy your one-time code:\s*([A-Z0-9-]+)/);
      const urlMatch = result.stderr.match(/Open this URL.*?:\s*(https:\/\/github\.com\/login\/device)/);

      const code = codeMatch ? codeMatch[1] : 'CODE_NOT_FOUND';
      const url = urlMatch ? urlMatch[1] : 'https://github.com/login/device';

      return `**GitHub Authentication Required**

**Command:** \`${result.command}\`
**Working Directory:** ${result.workingDirectory}
**Execution Time:** ${TerminalUtils.formatDuration(result.executionTime)}
**Status:** 🔐 Waiting for Browser Authentication

**🚀 Quick Setup:**
1. **Copy this code:** \`${code}\`
2. **Visit this URL:** ${url}
3. **Paste the code** in your browser to complete authentication
4. **Return here** - authentication will complete automatically

**What's happening:**
- GitHub CLI is waiting for you to authorize access via browser
- Once you complete the web flow, the command will finish
- You can then use all GitHub operations successfully

${result.stderr ? `\n**Authentication Details:**\n\`\`\`\n${result.stderr.trim()}\n\`\`\`` : ''}`;
    }

    // Default formatting for other commands
    return `**Terminal Command Execution**

**Command:** \`${result.command}\`
**Working Directory:** ${result.workingDirectory}
**Exit Code:** ${result.exitCode}
**Execution Time:** ${TerminalUtils.formatDuration(result.executionTime)}
**Status:** ${statusIcon} ${result.success ? 'Success' : 'Failed'}
${longRunningNote}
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
