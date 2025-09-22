import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'node-pty';
import { TerminalSession, TerminalExecutionResult } from './types';
import { TerminalProfileService } from '../../../services/profile/terminal-profile-service';
import { StorageManager } from '../../../services/core/storage-manager';

export class TerminalSessionManager {
  public sessions: Map<string, TerminalSession> = new Map();
  private storageManager: StorageManager;
  private terminalProfileService?: TerminalProfileService;

  constructor(terminalProfileService?: TerminalProfileService) {
    this.terminalProfileService = terminalProfileService;
    this.storageManager = new StorageManager();
    console.log('🔧 [TerminalSessionManager] Initialized with session management and history isolation');
  }

  /**
   * Generate unique session ID
   */
  generateUniqueSessionId(): string {
    return `terminal-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Get session history file path (isolated per agent/session)
   */
  private getHistoryFilePath(sessionId: string, agentId?: string): string {
    const userData = this.storageManager.userDataPath;
    const baseDir = agentId
      ? path.join(userData, 'terminal-history', agentId, sessionId)
      : path.join(userData, 'terminal-history', 'default', sessionId);

    // Ensure directory exists
    fs.mkdirSync(baseDir, { recursive: true });

    return path.join(baseDir, 'history.log');
  }

  /**
   * Append to history file (raw terminal output for LLM consumption)
   */
  private appendToHistory(historyFilePath: string, content: string): void {
    try {
      const timestamp = new Date().toISOString();
      const entry = `[${timestamp}] ${content}\n`;
      fs.appendFileSync(historyFilePath, entry, 'utf8');
    } catch (error) {
      console.error('❌ [TerminalSessionManager] Failed to write history:', error);
    }
  }

  /**
   * Detect available terminal applications
   */
  private getAvailableTerminalApps(): string[] {
    const apps = [];

    // Check for common macOS terminal apps
    if (process.platform === 'darwin') {
      if (fs.existsSync('/Applications/iTerm.app')) {
        apps.push('iterm2');
      }
      if (fs.existsSync('/System/Applications/Utilities/Terminal.app')) {
        apps.push('terminal');
      }
    }

    // Default to system terminal
    apps.push('system');

    return apps;
  }

  /**
   * Get default terminal app
   */
  private getDefaultTerminalApp(): string {
    if (process.platform === 'darwin') {
      // Prefer iTerm2 if available, fallback to Terminal.app
      if (fs.existsSync('/Applications/iTerm.app')) {
        return 'iterm2';
      }
      if (fs.existsSync('/System/Applications/Utilities/Terminal.app')) {
        return 'terminal';
      }
    }

    return 'system';
  }

  /**
   * Get shell from terminal profile or system default
   */
  private async getShellForProfile(terminalProfile?: string): Promise<string> {
    if (terminalProfile && this.terminalProfileService) {
      try {
        const profile = await this.terminalProfileService.getProfile(terminalProfile);
        const securitySettings = profile?.settings?.securitySettings;

        if (securitySettings?.shell) {
          return securitySettings.shell;
        }

        // Use restricted shell if configured
        if (securitySettings?.useRestrictedShell) {
          return 'rbash';
        }
      } catch (error) {
        console.warn(`⚠️ [TerminalSessionManager] Failed to get profile shell: ${error}`);
      }
    }

    // Default to system shell
    return process.env.SHELL || '/bin/bash';
  }

  /**
   * Get working directory from terminal profile or default
   */
  private async getWorkingDirectoryForProfile(terminalProfile?: string): Promise<string> {
    if (terminalProfile && this.terminalProfileService) {
      try {
        const profile = await this.terminalProfileService.getProfile(terminalProfile);
        const securitySettings = profile?.settings?.securitySettings;

        if (securitySettings?.workingDirectory) {
          // Expand ~ to home directory
          return securitySettings.workingDirectory.replace(/^~/, os.homedir());
        }
      } catch (error) {
        console.warn(`⚠️ [TerminalSessionManager] Failed to get profile working directory: ${error}`);
      }
    }

    // Default to home directory
    return os.homedir();
  }

  /**
   * Create new terminal session
   */
  async createSession(options: {
    sessionId?: string;
    terminalProfile?: string;
    workingDirectory?: string;
    shell?: string;
    terminalApp?: string;
    cols?: number;
    rows?: number;
    env?: Record<string, string>;
    agentId?: string;
  }): Promise<TerminalSession> {
    const sessionId = options.sessionId || this.generateUniqueSessionId();
    const terminalApp = options.terminalApp || this.getDefaultTerminalApp();
    const shell = options.shell || await this.getShellForProfile(options.terminalProfile);
    const workingDirectory = options.workingDirectory || await this.getWorkingDirectoryForProfile(options.terminalProfile);
    const historyFilePath = this.getHistoryFilePath(sessionId, options.agentId);

    console.log(`🚀 [TerminalSessionManager] Creating terminal session: ${sessionId}`);
    console.log(`📂 Working directory: ${workingDirectory}`);
    console.log(`🐚 Shell: ${shell}`);
    console.log(`📱 Terminal app: ${terminalApp}`);
    console.log(`📝 History file: ${historyFilePath}`);

    // Create PTY process
    const ptyOptions = {
      name: 'xterm-color',
      cols: options.cols || 80,
      rows: options.rows || 24,
      cwd: workingDirectory,
      env: {
        ...process.env,
        ...options.env,
        // Ensure clean environment for security
        HISTFILE: historyFilePath + '.bash_history', // Separate bash history
      }
    };

    const pty = spawn(shell, [], ptyOptions);

    const session: TerminalSession = {
      sessionId,
      pty,
      terminalProfile: options.terminalProfile,
      workingDirectory,
      shell,
      terminalApp,
      createdAt: new Date(),
      lastUsed: new Date(),
      isActive: true,
      agentId: options.agentId,
      historyFilePath
    };

    // Set up data logging
    pty.onData((data) => {
      this.appendToHistory(historyFilePath, data);
    });

    // Handle exit
    pty.onExit((event) => {
      console.log(`🔄 [TerminalSessionManager] Session ${sessionId} exited with code: ${event.exitCode}`);
      this.appendToHistory(historyFilePath, `\n[EXIT] Process exited with code: ${event.exitCode}\n`);
      session.isActive = false;
    });

    // Store session
    this.sessions.set(sessionId, session);

    // Log session creation
    this.appendToHistory(historyFilePath, `[SESSION STARTED] Shell: ${shell}, Working Directory: ${workingDirectory}\n`);

    console.log(`✅ [TerminalSessionManager] Terminal session created: ${sessionId}`);
    return session;
  }

  /**
   * Get session by ID
   */
  getSession(sessionId: string): TerminalSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * Execute command in session
   */
  async executeCommand(sessionId: string, command: string, timeout: number = 30000): Promise<TerminalExecutionResult> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Terminal session not found: ${sessionId}`);
    }

    if (!session.isActive) {
      throw new Error(`Terminal session is not active: ${sessionId}`);
    }

    // Validate command against terminal profile
    if (session.terminalProfile && this.terminalProfileService) {
      const validation = this.terminalProfileService.validateCommandExecution(session.terminalProfile, command);
      if (!validation.allowed) {
        throw new Error(`Command blocked by security policy: ${validation.reason}`);
      }
    }

    console.log(`📝 [TerminalSessionManager] Executing command in ${sessionId}: ${command}`);

    const startTime = Date.now();
    session.lastUsed = new Date();

    // Log command to history
    this.appendToHistory(session.historyFilePath, `$ ${command}\n`);

    return new Promise((resolve, reject) => {
      let output = '';
      let hasResponded = false;

      const timeoutId = setTimeout(() => {
        if (!hasResponded) {
          hasResponded = true;
          const duration = Date.now() - startTime;
          this.appendToHistory(session.historyFilePath, `[TIMEOUT] Command timed out after ${duration}ms\n`);
          reject(new Error(`Command timed out after ${timeout}ms`));
        }
      }, timeout);

      // Capture output
      const onData = (data: string) => {
        output += data;
      };

      const onExit = (event: { exitCode: number; signal?: number }) => {
        if (!hasResponded) {
          hasResponded = true;
          clearTimeout(timeoutId);

          const duration = Date.now() - startTime;
          const result: TerminalExecutionResult = {
            output: output.trim(),
            exitCode: event.exitCode,
            duration,
            error: event.exitCode !== 0 ? `Command exited with code ${event.exitCode}` : undefined
          };

          resolve(result);
        }
      };

      // Add listeners - node-pty returns disposables
      const dataDisposable = session.pty.onData(onData);
      const exitDisposable = session.pty.onExit(onExit);

      // Clean up disposables when done
      const originalResolve = resolve;
      const originalReject = reject;

      resolve = (value) => {
        dataDisposable.dispose();
        exitDisposable.dispose();
        originalResolve(value);
      };

      reject = (reason) => {
        dataDisposable.dispose();
        exitDisposable.dispose();
        originalReject(reason);
      };

      // Write command to PTY
      session.pty.write(command + '\r');
    });
  }

  /**
   * Get terminal history
   */
  getHistory(sessionId: string, options?: { limit?: number; tailLines?: number }): string {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Terminal session not found: ${sessionId}`);
    }

    try {
      if (!fs.existsSync(session.historyFilePath)) {
        return '';
      }

      const content = fs.readFileSync(session.historyFilePath, 'utf8');

      if (options?.tailLines) {
        const lines = content.split('\n');
        return lines.slice(-options.tailLines).join('\n');
      }

      if (options?.limit) {
        const lines = content.split('\n');
        return lines.slice(0, options.limit).join('\n');
      }

      return content;
    } catch (error) {
      console.error(`❌ [TerminalSessionManager] Failed to read history: ${error}`);
      return '';
    }
  }

  /**
   * Close terminal session
   */
  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      try {
        console.log(`🔄 [TerminalSessionManager] Closing terminal session: ${sessionId}`);

        // Log session end
        this.appendToHistory(session.historyFilePath, `[SESSION ENDED] ${new Date().toISOString()}\n`);

        // Kill PTY process
        session.pty.kill();
        session.isActive = false;

        // Remove from sessions
        this.sessions.delete(sessionId);

        console.log(`✅ [TerminalSessionManager] Terminal session closed: ${sessionId}`);
      } catch (error) {
        console.warn(`⚠️ [TerminalSessionManager] Error closing session ${sessionId}: ${error}`);
      }
    }
  }

  /**
   * Close all terminal sessions
   */
  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map(id => this.closeSession(id)));
    console.log(`✅ [TerminalSessionManager] All terminal sessions closed`);
  }

  /**
   * Get available terminal apps
   */
  getAvailableApps(): string[] {
    return this.getAvailableTerminalApps();
  }

  /**
   * Get terminal profile service (for accessing LLM provider settings)
   */
  getTerminalProfileService(): TerminalProfileService | undefined {
    return this.terminalProfileService;
  }
}