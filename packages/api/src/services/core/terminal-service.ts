import { ChildProcess, exec } from 'child_process';
import * as fsSynx from 'fs';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { promisify } from 'util';
import { ContainerBackendManager, ContainerSession } from './container-service';
import { FileStorageManager } from './file-storage-manager';

const execAsync = promisify(exec);

export interface TerminalSecurityOptions {
  allowedDirectories?: string[];
  allowedCommands?: string[]; // Use ["*"] for all commands
  timeoutMs?: number;
  workingDirectory?: string;
  enableNetworking?: boolean;
  environmentVariables?: Record<string, string>;
  executionMode?: 'container' | 'unrestricted';
  headless?: boolean; // Whether to open a visible terminal window
}

export interface TerminalSession {
  sessionId: string;
  process?: ChildProcess;
  containerSession?: ContainerSession;
  workingDirectory: string;
  executionMode: 'container' | 'unrestricted';
  commandHistory: CommandHistoryEntry[];
  environmentVariables: Record<string, string>;
  agentId?: string;
  createdAt: Date;
  lastActivity: Date;
  isActive: boolean;
  shell: string;
  headless: boolean; // Whether this session runs without a visible terminal window
}

export interface CommandHistoryEntry {
  id: string;
  timestamp: number;
  command: string;
  workingDirectory: string;
  exitCode?: number;
  output?: string;
  error?: string;
  duration?: number;
}

export interface TerminalExecutionResult {
  sessionId?: string;
  command?: string;
  output: string;
  error?: string;
  exitCode: number;
  duration: number;
  workingDirectory?: string;
  sessionPath?: string;
  success?: boolean;
}

@injectable()
export class TerminalService {
  private sessions: Map<string, TerminalSession> = new Map();
  private storageManager: FileStorageManager;
  private defaultSessionId = 'default';
  private sessionSandboxes: Map<string, string> = new Map(); // sessionId -> sandbox path
  private containerManager: ContainerBackendManager = new ContainerBackendManager();

  // Command history constants
  private static readonly MAX_COMMAND_HISTORY = 1000;

  // Default safe commands for LLM sandboxing
  private static readonly DEFAULT_SAFE_COMMANDS = [
    'ls', 'cat', 'grep', 'find', 'mkdir', 'cp', 'mv', 'echo', 'pwd',
    'head', 'tail', 'wc', 'sort', 'uniq', 'touch', 'file', 'du', 'df'
  ];

  constructor(@inject('StorageManager') storageManager: FileStorageManager) {
    this.storageManager = storageManager;
    console.log('🔧 [TerminalService] Initialized with StorageManager integration and session support');
  }

  /**
   * Generate a unique session ID
   */
  generateSessionId(): string {
    return `terminal-session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Create session-isolated sandbox directory with whitelisted commands
   */
  private async createSessionSandbox(sessionId: string, allowedCommands?: string[]): Promise<string> {
    const sandboxDir = `/tmp/llm-sandbox-${sessionId}`;

    try {
      // Create sandbox directory with owner-only permissions
      await fs.mkdir(sandboxDir, { mode: 0o700 });

      // Use provided commands or default safe commands
      const commands = allowedCommands?.includes('*')
        ? TerminalService.DEFAULT_SAFE_COMMANDS
        : (allowedCommands || TerminalService.DEFAULT_SAFE_COMMANDS);

      // Always include bash itself so rbash can work properly
      const allCommands = [...commands, 'bash'];

      console.log(`🛡️ [TerminalService] Creating sandbox for session ${sessionId} with commands: ${commands.join(', ')}`);

      // Create symlinks for each allowed command
      for (const cmd of allCommands) {
        try {
          // Find the actual command path
          const result = await execAsync(`which ${cmd}`);
          const cmdPath = result.stdout.trim();

          if (cmdPath) {
            const symlinkPath = path.join(sandboxDir, cmd);
            await fs.symlink(cmdPath, symlinkPath);
            console.log(`✅ [TerminalService] Symlinked ${cmd} -> ${cmdPath}`);
          }
        } catch (error) {
          console.warn(`⚠️ [TerminalService] Command '${cmd}' not found, skipping symlink`);
        }
      }

      // Store sandbox path for cleanup
      this.sessionSandboxes.set(sessionId, sandboxDir);

      console.log(`🔒 [TerminalService] Session sandbox created at: ${sandboxDir}`);
      return sandboxDir;

    } catch (error) {
      console.error(`❌ [TerminalService] Failed to create session sandbox: ${error}`);
      throw new Error(`Failed to create session sandbox: ${error}`);
    }
  }

  /**
   * Clean up session sandbox directory
   */
  private async cleanupSessionSandbox(sessionId: string): Promise<void> {
    const sandboxDir = this.sessionSandboxes.get(sessionId);
    if (!sandboxDir) {
      return;
    }

    try {
      await fs.rm(sandboxDir, { recursive: true, force: true });
      this.sessionSandboxes.delete(sessionId);
      console.log(`🧹 [TerminalService] Cleaned up sandbox: ${sandboxDir}`);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to cleanup sandbox ${sandboxDir}: ${error}`);
    }
  }

  /**
   * Execute command using container isolation
   */
  private async executeWithContainer(
    command: string,
    sessionId: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();

    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        throw new Error(`Session not found: ${sessionId}`);
      }

      // Get or create container session
      if (!session.containerSession) {
        const backend = await this.containerManager.getBackend();
        session.containerSession = await backend.createSession(sessionId, session.workingDirectory, options);
        console.log(`🐋 [TerminalService] Created container session: ${session.containerSession.containerId}`);
      }

      const { timeoutMs = 30000 } = options;

      console.log(`🔐 [TerminalService] Executing containerized command: ${command}`);
      console.log(`🔐 [TerminalService] Container: ${session.containerSession.containerId}`);
      console.log(`🔐 [TerminalService] Working directory: /workspace`);

      // Execute command in container
      const backend = await this.containerManager.getBackend();
      const result = await backend.executeCommand(session.containerSession.containerId, command);

      const duration = Date.now() - startTime;
      console.log(`✅ [TerminalService] Containerized command completed in ${duration}ms`);

      return {
        sessionId,
        command,
        workingDirectory: session.workingDirectory,
        output: result.output,
        error: result.error,
        exitCode: result.exitCode,
        duration
      };

    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ [TerminalService] Container execution failed: ${error}`);

      return {
        sessionId,
        command,
        output: '',
        error: error instanceof Error ? error.message : String(error),
        exitCode: 1,
        duration,
        workingDirectory: options.workingDirectory || process.cwd()
      };
    }
  }

  /**
   * Execute command using rbash with session-isolated sandbox (legacy/fallback)
   */
  private async executeWithRbash(
    command: string,
    sessionId: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();

    try {
      // Get or create session sandbox
      let sandboxDir = this.sessionSandboxes.get(sessionId);
      if (!sandboxDir || !fsSynx.existsSync(sandboxDir)) {
        sandboxDir = await this.createSessionSandbox(sessionId, options.allowedCommands);
      }

      const {
        workingDirectory = process.cwd(),
        timeoutMs = 30000
      } = options;

      // Build environment with restricted PATH
      const env = {
        PATH: sandboxDir,  // Only our whitelisted commands
        HOME: workingDirectory,  // Set HOME to working directory
        PWD: workingDirectory,
        // Don't inherit other environment variables that could be exploited
      };

      console.log(`🔐 [TerminalService] Executing sandboxed command: ${command}`);
      console.log(`🔐 [TerminalService] Sandbox PATH: ${sandboxDir}`);
      console.log(`🔐 [TerminalService] Working directory: ${workingDirectory}`);

      // Execute with regular bash and restricted PATH environment
      // Security comes from PATH restriction (only whitelisted commands) rather than rbash
      const result = await this.executeRaw(
        `bash -c "${command.replace(/"/g, '\\"')}"`,
        timeoutMs,
        {
          cwd: workingDirectory,
          env
        }
      );

      const duration = Date.now() - startTime;
      console.log(`✅ [TerminalService] Sandboxed command completed in ${duration}ms`);

      return {
        ...result,
        sessionId,
        command,
        workingDirectory,
        duration
      };

    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ [TerminalService] rbash execution failed: ${error}`);

      return {
        sessionId,
        command,
        output: '',
        error: error instanceof Error ? error.message : String(error),
        exitCode: 1,
        duration,
        workingDirectory: options.workingDirectory || process.cwd()
      };
    }
  }

  /**
   * Get session folder path using StorageManager
   */
  private getSessionFolderPath(sessionId: string, agentId?: string): string {
    const userData = this.storageManager.userDataPath;
    const baseDir = agentId
      ? path.join(userData, 'terminal-sessions', agentId, sessionId)
      : path.join(userData, 'terminal-sessions', 'default', sessionId);
    return baseDir;
  }

  /**
   * Get default shell for the platform
   */
  private getDefaultShell(): string {
    if (process.platform === 'win32') {
      return process.env.COMSPEC || 'cmd.exe';
    }
    return process.env.SHELL || '/bin/bash';
  }


  /**
   * Check if command is allowed based on security options
   */
  private isCommandAllowed(command: string, securityOptions?: TerminalSecurityOptions): boolean {
    if (!securityOptions) return true;

    const { allowedCommands } = securityOptions;

    // Check allowed commands if specified
    if (allowedCommands?.length) {
      // If wildcard (*) is present, allow all commands
      if (allowedCommands.includes('*')) {
        return true;
      }

      for (const allowed of allowedCommands) {
        if (command.toLowerCase().startsWith(allowed.toLowerCase())) {
          return true;
        }
      }
      return false; // If allowedCommands is specified, only those are allowed
    }

    return true;
  }

  /**
   * Create or get existing terminal session
   */
  async getOrCreateSession(
    sessionId: string = this.defaultSessionId,
    options: TerminalSecurityOptions = {},
    agentId?: string
  ): Promise<TerminalSession> {
    const existingSession = this.sessions.get(sessionId);
    if (existingSession && existingSession.isActive) {
      console.log(`🔗 [TerminalService] Reusing existing session: ${sessionId}`);
      existingSession.lastActivity = new Date();
      return existingSession;
    }

    console.log(`🚀 [TerminalService] Creating new terminal session: ${sessionId} (agent: ${agentId || 'default'})`);

    const {
      workingDirectory = process.cwd(),
      environmentVariables = {},
      executionMode = 'container',
      headless = true
    } = options;

    // Prepare session profile directory
    const sessionProfilePath = await this.prepareSessionProfile(sessionId, executionMode, agentId);

    try {
      const shell = this.getDefaultShell();
      const mergedEnv: Record<string, string> = {};

      // Copy process env, filtering out undefined values
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) {
          mergedEnv[key] = value;
        }
      }

      // Merge with provided environment variables
      Object.assign(mergedEnv, environmentVariables);

      // Create session object
      const session: TerminalSession = {
        sessionId,
        workingDirectory: workingDirectory,
        executionMode,
        commandHistory: [],
        environmentVariables: mergedEnv,
        agentId,
        createdAt: new Date(),
        lastActivity: new Date(),
        isActive: true,
        shell,
        headless
      };

      // Store session
      this.sessions.set(sessionId, session);

      // Create session folder
      const sessionPath = this.getSessionFolderPath(sessionId, agentId);
      await fs.mkdir(sessionPath, { recursive: true });

      // Save initial session metadata
      await this.saveSessionMetadata(session, sessionPath);

      // Open visible terminal window if not headless
      if (!headless) {
        console.log(`🖥️ [TerminalService] Opening visible terminal window for session: ${sessionId}`);
        try {
          await this.openVisibleTerminal(session.workingDirectory, sessionId);
          console.log(`✅ [TerminalService] Visible terminal window opened for session: ${sessionId}`);
        } catch (terminalError) {
          console.warn(`⚠️ [TerminalService] Failed to open terminal window (session still created):`, terminalError);
          // Don't fail the session creation if terminal opening fails
        }
      }

      console.log(`✅ [TerminalService] Terminal session ready: ${sessionId}`);
      return session;

    } catch (error) {
      console.error(`❌ [TerminalService] Failed to create session: ${error}`);
      throw error;
    }
  }

  /**
   * Execute command in terminal session with rbash sandboxing
   */
  async executeCommandInSession(
    sessionId: string,
    command: string,
    options: TerminalSecurityOptions = {}
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();

    try {
      const session = await this.getOrCreateSession(sessionId, options);

      console.log(`⚡ [TerminalService] Executing command in session ${sessionId}: ${command}`);

      // Check command security
      if (!this.isCommandAllowed(command, options)) {
        throw new Error(`Command not allowed: ${command}`);
      }

      // Create command history entry
      const commandEntry: CommandHistoryEntry = {
        id: `cmd_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        timestamp: Date.now(),
        command,
        workingDirectory: session.workingDirectory
      };

      // Execute command based on execution mode
      let execResult: TerminalExecutionResult;

      if (session.executionMode === 'container') {
        // Container mode - fail if container backend is not available
        try {
          execResult = await this.executeWithContainer(command, sessionId, {
            ...options,
            workingDirectory: session.workingDirectory
          });
        } catch (containerError) {
          // If container execution fails due to backend unavailability, fail the entire request
          throw new Error(`Container execution failed: ${containerError instanceof Error ? containerError.message : String(containerError)}`);
        }
      } else {
        // Unrestricted mode - use raw execution
        execResult = await this.executeRaw(command, options.timeoutMs || 30000, {
          cwd: session.workingDirectory,
          env: session.environmentVariables
        });
      }

      const duration = Date.now() - startTime;

      // Update command entry with results
      commandEntry.output = execResult.output;
      commandEntry.error = execResult.error;
      commandEntry.exitCode = execResult.exitCode;
      commandEntry.duration = duration;

      // Add to session history
      session.commandHistory.push(commandEntry);
      session.lastActivity = new Date();

      // Maintain circular buffer
      if (session.commandHistory.length > TerminalService.MAX_COMMAND_HISTORY) {
        session.commandHistory.shift();
      }

      // Save command to session folder
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      await this.saveCommandExecution(session, sessionPath, commandEntry);

      console.log(`✅ [TerminalService] Command completed successfully in ${duration}ms`);

      return {
        sessionId,
        command,
        success: true,
        output: execResult.output,
        error: execResult.error,
        exitCode: execResult.exitCode,
        workingDirectory: session.workingDirectory,
        duration,
        sessionPath
      };

    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ [TerminalService] Command execution failed: ${error}`);

      // Try to get session for error logging
      const session = this.sessions.get(sessionId);
      if (session) {
        const commandEntry: CommandHistoryEntry = {
          id: `cmd_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          timestamp: Date.now(),
          command,
          workingDirectory: session.workingDirectory,
          error: error instanceof Error ? error.message : String(error),
          exitCode: (error as any).code || 1,
          duration
        };

        session.commandHistory.push(commandEntry);
        session.lastActivity = new Date();

        // Save error to session folder
        const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
        await this.saveCommandExecution(session, sessionPath, commandEntry);
      }

      return {
        sessionId,
        command,
        success: false,
        output: '',
        error: error instanceof Error ? error.message : String(error),
        exitCode: (error as any).code || 1,
        workingDirectory: session?.workingDirectory || process.cwd(),
        duration
      };
    }
  }

  /**
   * Legacy execute command method (maintains backward compatibility)
   */
  async executeCommand(
    command: string,
    options: TerminalSecurityOptions = {}
  ): Promise<TerminalExecutionResult> {
    const {
      allowedDirectories = [],
      allowedCommands = [],
      timeoutMs = 30000,
      workingDirectory,
      enableNetworking = false
    } = options;

    // Validate command against allowed commands if specified
    // if (allowedCommands.length > 0) {
    //   const commandBase = command.split(' ')[0];
    //   const isAllowed = allowedCommands.some(allowed =>
    //     commandBase === allowed || command.startsWith(allowed + ' ')
    //   );

    //   if (!isAllowed) {
    //     throw new Error(`Command '${commandBase}' is not in the allowed commands list`);
    //   }
    // }

    return await this.executeBasic(command, options);
  }


  /**
   * Execute command without sandboxing (fallback)
   */
  private async executeBasic(
    command: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const { timeoutMs = 30000, workingDirectory } = options;

    console.log(`⚠️ [TerminalService] Executing basic command (no sandboxing): ${command}`);
    console.log(`🔍 [TerminalService] Working directory: ${workingDirectory}`);
    console.log(`⏱️ [TerminalService] Timeout: ${timeoutMs}ms`);

    const execOptions: any = {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024 // 10MB buffer (increased for large browser analysis output)
    };

    if (workingDirectory) {
      const expandedWorkingDir = workingDirectory.startsWith('~')
        ? workingDirectory.replace('~', os.homedir())
        : workingDirectory;
      execOptions.cwd = expandedWorkingDir;
    }

    return new Promise((resolve) => {
      const startTime = Date.now();

      exec(command, execOptions, (error, stdout, stderr) => {
        const duration = Date.now() - startTime;

        console.log(`📊 [TerminalService] Command completed in ${duration}ms`);
        console.log(`📤 [TerminalService] stdout length: ${stdout ? stdout.length : 0}`);
        console.log(`📤 [TerminalService] stderr length: ${stderr ? stderr.length : 0}`);
        console.log(`📤 [TerminalService] error: ${error ? error.message : 'none'}`);
        console.log(`📤 [TerminalService] exitCode: ${error ? error.code || 1 : 0}`);

        if (stdout && stdout.length > 100) {
          console.log(`📤 [TerminalService] stdout preview: ${String(stdout).substring(0, 200)}...`);
        } else {
          console.log(`📤 [TerminalService] stdout full: ${String(stdout)}`);
        }

        if (error) {
          resolve({
            output: String(stdout || ''),
            error: String(stderr || error.message),
            exitCode: error.code || 1,
            duration
          });
        } else {
          resolve({
            output: String(stdout || ''),
            error: stderr ? String(stderr) : undefined,
            exitCode: 0,
            duration
          });
        }
      });
    });
  }

  /**
   * Execute raw command (used internally)
   */
  private async executeRaw(command: string, timeoutMs: number, execOptions: any = {}): Promise<TerminalExecutionResult> {
    return new Promise((resolve) => {
      const startTime = Date.now();

      exec(command, {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024, // 1MB buffer
        ...execOptions
      }, (error, stdout, stderr) => {
        const duration = Date.now() - startTime;

        if (error) {
          resolve({
            output: String(stdout || ''),
            error: String(stderr || error.message),
            exitCode: error.code || 1,
            duration
          });
        } else {
          resolve({
            output: String(stdout || ''),
            error: stderr ? String(stderr) : undefined,
            exitCode: 0,
            duration
          });
        }
      });
    });
  }

  /**
   * Test if a folder path is safe and accessible
   */
  async validateFolderPath(folderPath: string): Promise<{ valid: boolean; reason?: string }> {
    try {
      const expandedPath = folderPath.startsWith('~')
        ? folderPath.replace('~', os.homedir())
        : folderPath;

      // Check if path exists
      await fs.access(expandedPath);

      // Check if it's a directory
      const stats = await fs.stat(expandedPath);
      if (!stats.isDirectory()) {
        return { valid: false, reason: 'Path is not a directory' };
      }

      // Basic security checks - prevent access to sensitive system directories
      const normalizedPath = path.normalize(expandedPath);
      const sensitiveDirectories = [
        '/etc', '/usr/bin', '/usr/sbin', '/sbin', '/bin',
        '/sys', '/proc', '/dev', '/root', '/boot'
      ];

      for (const sensitive of sensitiveDirectories) {
        if (normalizedPath.startsWith(sensitive)) {
          return { valid: false, reason: `Access to ${sensitive} is restricted` };
        }
      }

      return { valid: true };
    } catch (error) {
      return { valid: false, reason: `Path does not exist or is not accessible: ${error}` };
    }
  }


  /**
   * Change working directory for session
   */
  async changeDirectory(sessionId: string, directory: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    // Resolve the path
    const newPath = path.resolve(session.workingDirectory, directory);

    // Check if directory exists
    try {
      const stats = await fs.stat(newPath);
      if (!stats.isDirectory()) {
        throw new Error(`Not a directory: ${newPath}`);
      }
    } catch (error) {
      throw new Error(`Directory not found: ${newPath}`);
    }

    // Update session
    session.workingDirectory = newPath;
    session.lastActivity = new Date();

    console.log(`📁 [TerminalService] Changed working directory to: ${newPath}`);
  }

  /**
   * Get session command history
   */
  getSessionHistory(sessionId: string): CommandHistoryEntry[] {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    return [...session.commandHistory];
  }

  /**
   * Prepare session profile directory
   */
  private async prepareSessionProfile(sessionId: string, executionMode: string, agentId?: string): Promise<string> {
    const baseDir = agentId
      ? path.join(os.tmpdir(), 'terminal-sessions', agentId, sessionId)
      : path.join(os.tmpdir(), 'terminal-sessions', 'default', sessionId);

    const sessionProfilePath = path.join(baseDir, `${executionMode}-profile`);
    await fs.mkdir(sessionProfilePath, { recursive: true });
    return sessionProfilePath;
  }

  /**
   * Save session metadata
   */
  private async saveSessionMetadata(session: TerminalSession, sessionPath: string): Promise<void> {
    try {
      const metadata = {
        sessionId: session.sessionId,
        agentId: session.agentId,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive
      };

      await fs.writeFile(
        path.join(sessionPath, 'session-metadata.json'),
        JSON.stringify(metadata, null, 2),
        'utf-8'
      );
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to save session metadata:`, error);
    }
  }

  /**
   * Save command execution details
   */
  private async saveCommandExecution(session: TerminalSession, sessionPath: string, commandEntry: CommandHistoryEntry): Promise<void> {
    try {
      // Create commands directory if it doesn't exist
      const commandsPath = path.join(sessionPath, 'commands');
      await fs.mkdir(commandsPath, { recursive: true });

      // Save individual command file
      const commandFileName = `${commandEntry.id}.json`;
      const commandFilePath = path.join(commandsPath, commandFileName);

      await fs.writeFile(
        commandFilePath,
        JSON.stringify(commandEntry, null, 2),
        'utf-8'
      );

      // Update command history file
      const historyFilePath = path.join(sessionPath, 'command-history.json');
      await fs.writeFile(
        historyFilePath,
        JSON.stringify(session.commandHistory, null, 2),
        'utf-8'
      );

      // Generate analysis guide if it doesn't exist
      await this.generateClaudeAnalysisGuide(sessionPath);

    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to save command execution:`, error);
    }
  }

  /**
   * Generate Claude analysis guide
   */
  private async generateClaudeAnalysisGuide(sessionPath: string): Promise<void> {
    const claudeMdPath = path.join(sessionPath, 'claude.md');

    // Only generate if it doesn't exist (first command in session)
    if (fsSynx.existsSync(claudeMdPath)) {
      return;
    }

    const guide = `# Terminal Session Analysis Guide

## Overview
This folder contains a complete capture of terminal session activity including all command executions, outputs, and metadata.

## Folder Structure

### commands/
Each file represents a command execution with unique ID:
- \`cmd_*.json\` - Individual command execution details including output, errors, and timing

### session-metadata.json
Session information including agent ID, working directory, shell type, and session timing.

### command-history.json
Complete chronological list of all commands executed in this session.

## Analysis Priorities

### 1. Command Flow Analysis
- Check \`command-history.json\` for execution timeline
- Look for patterns in command sequences
- Identify successful vs failed operations

### 2. Output Investigation
- Search \`commands/\` folder for specific command outputs
- Check for error patterns across multiple commands
- Look for environment setup and configuration commands

### 3. Working Directory Analysis
- Track directory changes throughout the session
- Understand project structure and navigation patterns
- Identify file operations and modifications

### 4. Performance and Debugging
- Review command execution times and durations
- Look for failed commands and error messages
- Check for environment variable usage

## Search Tips

Use Claude Code's search tools to find specific information:
- \`grep -r "npm install" commands/\` - Find package installations
- \`grep -r "git" commands/\` - Find git operations
- \`find . -name "*.json" -exec grep "error" {} +\` - Search for errors

## Common Analysis Tasks

1. **Development Workflow**: Look for build, test, and deployment commands
2. **Error Investigation**: Check failed commands and their error outputs
3. **Environment Setup**: Review configuration and installation commands
4. **File Operations**: Track file creation, modification, and deletion
5. **Performance Analysis**: Review command execution times and resource usage

## Security Analysis

- **Command Validation**: Review allowed/blocked commands if security options were used
- **Directory Access**: Check working directory changes and file access patterns
- **Environment Variables**: Review environment variable usage and exposure
- **Permission Issues**: Look for permission-related errors and sudo usage

Remember: This data persists until the terminal session is closed. Use it to understand the complete context of the user's terminal activity.
`;

    await fs.writeFile(claudeMdPath, guide, 'utf-8');
  }

  /**
   * Get existing session
   */
  getSession(sessionId: string): TerminalSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * List all active sessions
   */
  listSessions(): TerminalSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Close a specific session
   */
  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`⚠️ [TerminalService] Session not found: ${sessionId}`);
      return;
    }

    try {
      // Kill process if it exists
      if (session.process && !session.process.killed) {
        session.process.kill();
      }

      // Clean up container session
      if (session.containerSession) {
        const backend = await this.containerManager.getBackend();
        await backend.destroySession(session.containerSession.containerId);
        console.log(`🐋 [TerminalService] Destroyed container: ${session.containerSession.containerId}`);
      }

      // Clean up session sandbox (legacy)
      await this.cleanupSessionSandbox(sessionId);

      // Mark session as inactive
      session.isActive = false;
      session.lastActivity = new Date();

      // Save final session state
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId);
      await this.saveSessionMetadata(session, sessionPath);

      this.sessions.delete(sessionId);

      console.log(`🔄 [TerminalService] Closed session: ${sessionId}`);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Error closing session ${sessionId}: ${error}`);
    }
  }

  /**
   * Close all sessions
   */
  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map(id => this.closeSession(id)));

    // Clean up any remaining containers
    await this.containerManager.cleanup();

    console.log(`🔄 [TerminalService] All sessions closed`);
  }

  /**
   * Get session statistics
   */
  getSessionStats(sessionId: string): any {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
      executionMode: session.executionMode,
      createdAt: session.createdAt,
      lastActivity: session.lastActivity,
      isActive: session.isActive,
      workingDirectory: session.workingDirectory,
      shell: session.shell,
      commandCount: session.commandHistory.length,
      successfulCommands: session.commandHistory.filter(cmd => cmd.exitCode === 0).length,
      failedCommands: session.commandHistory.filter(cmd => cmd.exitCode !== 0).length,
      hasContainer: !!session.containerSession
    };
  }

  /**
   * Get container manager for checking availability
   */
  getContainerManager() {
    return this.containerManager;
  }

  /**
   * Generate unique session ID for compatibility with terminal tools
   */
  generateUniqueSessionId(): string {
    return `terminal-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Open a visible terminal window using the same mechanism as browser_analyze
   * This method is reused across tools that need to open terminal windows
   */
  async openVisibleTerminal(workingDirectory: string, sessionId: string): Promise<void> {
    const { PathManager } = require('@aglit-ai/types');

    try {
      console.log(`🖥️ [TerminalService] Opening terminal window in: ${workingDirectory}`);

      // Step 1: Open terminal with cd to working directory
      const terminalCommand = `osascript -e 'tell application "Terminal" to do script "cd \\"${workingDirectory}\\""' -e 'tell application "Terminal" to activate'`;

      console.log(`🖥️ [TerminalService] Executing osascript command`);

      // Execute the terminal opening command
      await new Promise((resolve, reject) => {
        exec(terminalCommand, (error: any, stdout: string, stderr: string) => {
          if (error) {
            console.error(`❌ [TerminalService] osascript error:`, error.message);
            console.error(`❌ [TerminalService] osascript stderr:`, stderr);
            reject(error);
          } else {
            console.log(`✅ [TerminalService] Terminal opened successfully`);
            resolve(stdout);
          }
        });
      });

      // Step 2: Small delay to let terminal window open
      console.log(`⏳ [TerminalService] Waiting for terminal to be ready...`);
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Step 3: Create a tmux session for this terminal session
      const tmuxSessionName = `aglit-terminal-${sessionId}`;

      console.log(`📝 [TerminalService] Creating tmux session: ${tmuxSessionName}`);

      // Create a new tmux session in the working directory
      await new Promise((resolve, reject) => {
        exec(`tmux new-session -d -s "${tmuxSessionName}" -c "${workingDirectory}"`, (error: any, stdout: string, stderr: string) => {
          if (error) {
            console.warn(`⚠️ [TerminalService] tmux session creation failed (terminal still opened):`, error.message);
            // Don't reject - terminal window is still opened, just without tmux
            resolve(stdout);
          } else {
            console.log(`✅ [TerminalService] tmux session created successfully`);
            resolve(stdout);
          }
        });
      });

      // Step 4: Try to attach Terminal.app to the tmux session (optional)
      try {
        const attachCommand = `osascript -e 'tell application "Terminal" to do script "tmux attach-session -t \\"${tmuxSessionName}\\""' -e 'tell application "Terminal" to activate'`;

        await new Promise((resolve, reject) => {
          exec(attachCommand, (error: any, stdout: string, stderr: string) => {
            if (error) {
              console.warn(`⚠️ [TerminalService] tmux attach failed (basic terminal still available):`, error.message);
              // Don't reject - basic terminal is still available
              resolve(stdout);
            } else {
              console.log(`✅ [TerminalService] Terminal attached to tmux session`);
              resolve(stdout);
            }
          });
        });
      } catch (attachError) {
        console.warn(`⚠️ [TerminalService] tmux attach attempt failed, continuing with basic terminal:`, attachError);
      }

      console.log(`🎉 [TerminalService] Terminal window opened successfully for session: ${sessionId}`);

    } catch (error: any) {
      console.error(`❌ [TerminalService] Failed to open visible terminal:`, error);
      throw new Error(`Failed to open terminal window: ${error.message}`);
    }
  }
}
