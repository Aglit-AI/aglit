import { exec, spawn, ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import * as fsSynx from 'fs';
import * as path from 'path';
import * as os from 'os';
import { injectable, inject } from 'tsyringe';
import { StorageManager } from './storage-manager';

export interface TerminalSecurityOptions {
  allowedFolders?: string[];
  allowedCommands?: string[];
  blockedCommands?: string[];
  timeoutMs?: number;
  workingDirectory?: string;
  enableNetworking?: boolean;
  environmentVariables?: Record<string, string>;
  profileMode?: 'existing' | 'dedicated' | 'isolated';
}

export interface TerminalSession {
  sessionId: string;
  process?: ChildProcess;
  workingDirectory: string;
  profileMode: 'existing' | 'dedicated' | 'isolated';
  commandHistory: CommandHistoryEntry[];
  environmentVariables: Record<string, string>;
  agentId?: string;
  createdAt: Date;
  lastActivity: Date;
  isActive: boolean;
  shell: string;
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
  private firejailAvailable: boolean | null = null;
  private sessions: Map<string, TerminalSession> = new Map();
  private storageManager: StorageManager;
  private defaultSessionId = 'default';

  // Command history constants
  private static readonly MAX_COMMAND_HISTORY = 1000;

  constructor(@inject('StorageManager') storageManager: StorageManager) {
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
   * Check if Firejail is available on the system
   */
  private async checkFirejailAvailability(): Promise<boolean> {
    if (this.firejailAvailable !== null) {
      return this.firejailAvailable;
    }

    try {
      await this.executeRaw('which firejail', 5000);
      this.firejailAvailable = true;
      console.log('✅ [TerminalService] Firejail is available for sandboxing');
      return true;
    } catch (error) {
      this.firejailAvailable = false;
      console.warn('⚠️ [TerminalService] Firejail not available, falling back to basic execution');
      return false;
    }
  }

  /**
   * Check if command is allowed based on security options
   */
  private isCommandAllowed(command: string, securityOptions?: TerminalSecurityOptions): boolean {
    if (!securityOptions) return true;

    const { allowedCommands, blockedCommands } = securityOptions;

    // Check blocked commands first
    if (blockedCommands?.length) {
      for (const blocked of blockedCommands) {
        if (command.toLowerCase().startsWith(blocked.toLowerCase())) {
          return false;
        }
      }
    }

    // Check allowed commands if specified
    if (allowedCommands?.length) {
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
      profileMode = 'isolated'
    } = options;

    // Prepare session profile directory
    const sessionProfilePath = await this.prepareSessionProfile(sessionId, profileMode, agentId);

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
        profileMode,
        commandHistory: [],
        environmentVariables: mergedEnv,
        agentId,
        createdAt: new Date(),
        lastActivity: new Date(),
        isActive: true,
        shell
      };

      // Store session
      this.sessions.set(sessionId, session);

      // Create session folder
      const sessionPath = this.getSessionFolderPath(sessionId, agentId);
      await fs.mkdir(sessionPath, { recursive: true });

      // Save initial session metadata
      await this.saveSessionMetadata(session, sessionPath);

      console.log(`✅ [TerminalService] Terminal session ready: ${sessionId}`);
      return session;

    } catch (error) {
      console.error(`❌ [TerminalService] Failed to create session: ${error}`);
      throw error;
    }
  }

  /**
   * Execute command in terminal session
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

      // Execute command
      const execResult = await this.executeRaw(command, options.timeoutMs || 30000, {
        cwd: session.workingDirectory,
        env: session.environmentVariables
      });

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
      allowedFolders = [],
      allowedCommands = [],
      timeoutMs = 30000,
      workingDirectory,
      enableNetworking = false
    } = options;

    // Validate command against allowed commands if specified
    if (allowedCommands.length > 0) {
      const commandBase = command.split(' ')[0];
      const isAllowed = allowedCommands.some(allowed =>
        commandBase === allowed || command.startsWith(allowed + ' ')
      );

      if (!isAllowed) {
        throw new Error(`Command '${commandBase}' is not in the allowed commands list`);
      }
    }

    const firejailAvailable = await this.checkFirejailAvailability();

    if (firejailAvailable && (allowedFolders.length > 0 || !enableNetworking)) {
      return await this.executeWithFirejail(command, options);
    } else {
      return await this.executeBasic(command, options);
    }
  }

  /**
   * Execute command with Firejail sandboxing
   */
  private async executeWithFirejail(
    command: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const {
      allowedFolders = [],
      timeoutMs = 30000,
      workingDirectory,
      enableNetworking = false
    } = options;

    // Build Firejail command
    const firejailArgs = ['firejail'];

    // Network isolation (default: no network)
    if (!enableNetworking) {
      firejailArgs.push('--net=none');
    }

    // File system isolation
    if (allowedFolders.length > 0) {
      // Start with private filesystem
      firejailArgs.push('--private');

      // Whitelist only allowed folders
      for (const folder of allowedFolders) {
        const expandedFolder = folder.startsWith('~')
          ? folder.replace('~', os.homedir())
          : folder;

        // Check if folder exists before whitelisting
        try {
          await fs.access(expandedFolder);
          firejailArgs.push(`--whitelist=${expandedFolder}`);
        } catch (error) {
          console.warn(`⚠️ [TerminalService] Skipping non-existent folder: ${expandedFolder}`);
        }
      }
    } else {
      // No specific folders, use read-only root
      firejailArgs.push('--read-only=/');

      // Allow writing to tmp for command execution
      firejailArgs.push('--read-write=/tmp');
    }

    // Working directory
    if (workingDirectory) {
      const expandedWorkingDir = workingDirectory.startsWith('~')
        ? workingDirectory.replace('~', os.homedir())
        : workingDirectory;

      try {
        await fs.access(expandedWorkingDir);
        firejailArgs.push(`--chdir=${expandedWorkingDir}`);
      } catch (error) {
        console.warn(`⚠️ [TerminalService] Working directory does not exist: ${expandedWorkingDir}`);
      }
    }

    // Disable unnecessary features for security
    firejailArgs.push('--disable-mnt');
    firejailArgs.push('--disable-dbus');
    firejailArgs.push('--seccomp');
    firejailArgs.push('--caps.drop=all');

    // Add the actual command
    firejailArgs.push('--');
    firejailArgs.push('/bin/bash');
    firejailArgs.push('-c');
    firejailArgs.push(command);

    const fullCommand = firejailArgs.join(' ');

    console.log(`🛡️ [TerminalService] Executing sandboxed command: ${command}`);
    console.log(`🔒 [TerminalService] Firejail args: ${firejailArgs.slice(0, -3).join(' ')}`);

    return await this.executeRaw(fullCommand, timeoutMs);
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

    const execOptions: any = {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 // 1MB buffer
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
   * Get Firejail version info for debugging
   */
  async getFirejailInfo(): Promise<{ available: boolean; version?: string; error?: string }> {
    try {
      const result = await this.executeRaw('firejail --version', 5000);
      if (result.exitCode === 0) {
        return {
          available: true,
          version: result.output.trim()
        };
      } else {
        return {
          available: false,
          error: result.error || 'Firejail command failed'
        };
      }
    } catch (error: any) {
      return {
        available: false,
        error: error.message
      };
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
  private async prepareSessionProfile(sessionId: string, profileMode: string, agentId?: string): Promise<string> {
    const baseDir = agentId
      ? path.join(os.tmpdir(), 'terminal-sessions', agentId, sessionId)
      : path.join(os.tmpdir(), 'terminal-sessions', 'default', sessionId);

    const sessionProfilePath = path.join(baseDir, `${profileMode}-profile`);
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
        profileMode: session.profileMode,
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
      profileMode: session.profileMode,
      createdAt: session.createdAt,
      lastActivity: session.lastActivity,
      isActive: session.isActive,
      workingDirectory: session.workingDirectory,
      shell: session.shell,
      commandCount: session.commandHistory.length,
      successfulCommands: session.commandHistory.filter(cmd => cmd.exitCode === 0).length,
      failedCommands: session.commandHistory.filter(cmd => cmd.exitCode !== 0).length
    };
  }
}