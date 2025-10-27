import { ChildProcess, exec, spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable, container } from 'tsyringe';
import { promisify } from 'util';
import { ContainerBackendManager, ContainerRuntime, ContainerSession } from './container-service';
import { FileStorageManager } from './file-storage-manager';
import { SessionManager } from './session-manager';
import { AgentManagementService } from '../agent/agent-management-service';
import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import { WarmSessionManager } from './warm-session-manager';

const execAsync = promisify(exec);

type PtyProcess = {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: (signal?: string) => void;
  onData: (handler: (data: string) => void) => { dispose(): void };
  onExit: (handler: (event: { exitCode: number; signal: number }) => void) => void;
};

type NodePtyModule = {
  spawn: (
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: NodeJS.ProcessEnv;
    }
  ) => PtyProcess;
};

let cachedNodePty: NodePtyModule | null = null;

const loadNodePty = (): NodePtyModule => {
  if (!cachedNodePty) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      cachedNodePty = require('node-pty');
    } catch (error) {
      console.warn(
        '⚠️ [TerminalService] node-pty module not available – interactive terminal features disabled.',
        error
      );
      throw new Error('node-pty module not available');
    }
  }
  return cachedNodePty!;
};

export interface TerminalSecurityOptions {
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedCommands?: string[]; // Use ["*"] for all commands
  workingDirectory?: string;
  enableNetworking?: boolean;
  environmentVariables?: Record<string, string>;
  executionMode?: 'container' | 'unrestricted';
  containerRuntime?: ContainerRuntime;
  headless?: boolean; // Whether to open a visible terminal window
  autoRunCommand?: string; // Command to run automatically when terminal opens
  profileId?: string; // Terminal profile identifier for security enforcement
  portMappings?: PortMapping[];
  networkAccess?: 'proxy' | 'host' | 'none';
}

/**
 * Port mapping configuration - supports both specific ports and ranges
 */
export interface PortMapping {
  // For specific single port mapping:
  hostPort?: number;
  containerPort?: number;

  // For port range mapping:
  hostPortRange?: { start: number; end: number };
  containerPortRange?: { start: number; end: number };

  // Protocol (defaults to tcp)
  protocol?: 'tcp' | 'udp';
}

export interface TerminalSession {
  sessionId: string;
  process?: ChildProcess;
  pty?: PtyProcess;
  containerSession?: ContainerSession;
  workingDirectory: string;
  executionMode: 'container' | 'unrestricted';
  commandHistory: CommandHistoryEntry[];
  environmentVariables: Record<string, string>;
  agentId?: string;
  agentVersion?: string | number | null;
  profileId?: string;
  createdAt: Date;
  lastActivity: Date;
  isActive: boolean;
  shell: string;
  headless: boolean; // Whether this session runs without a visible terminal window
  allowedReadDirectories: string[];
  allowedWriteDirectories: string[];
  allowedCommands?: string[];
  sandboxProfilePath?: string;
  ptyBacklog: string;
  streamSubscribers?: Map<string, (data: string) => void>;
  pendingOperations: number; // Number of operations currently in progress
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

  // Command history constants
  private static readonly MAX_COMMAND_HISTORY = 1000;

  // Default safe commands for LLM sandboxing
  private static readonly DEFAULT_SAFE_COMMANDS = [
    'ls',
    'cat',
    'grep',
    'find',
    'mkdir',
    'cp',
    'mv',
    'echo',
    'pwd',
    'head',
    'tail',
    'wc',
    'sort',
    'uniq',
    'touch',
    'file',
    'du',
    'df',
    'node',
    'npm',
    'claude',
    'codex',
    'aglit',
  ];

  private static readonly SYSTEM_READONLY_PATHS: string[] = [
    '/bin',
    '/sbin',
    '/usr',
    '/System',
    '/Library',
    '/Applications',
    '/private/var',
    '/private/etc',
  ];

  private static readonly SYSTEM_DEVICE_PATHS: string[] = [
    '/dev/null',
    '/dev/urandom',
    '/dev/random',
    '/dev/dtracehelper',
  ];

  private static readonly SYSTEM_TMP_PATHS: string[] = ['/tmp', '/private/tmp'];
  private static readonly MAX_PTY_BACKLOG_CHARS = 200000;

  private async resolveAgentName(agentId: string): Promise<string> {
    try {
      const agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
      const agent = await agentManagementService.getAgent(agentId);
      return agent?.name || agentId;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`⚠️ [TerminalService] Unable to resolve agent name for ${agentId}: ${message}`);
      return agentId;
    }
  }

  private getSessionStorageBase(agentId: string | undefined, sessionId: string): string {
    const resolvedAgentId = agentId || 'default';
    return `agents/${resolvedAgentId}/sessions/${sessionId}/terminal`;
  }

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('ContainerBackendManager') private containerManager: ContainerBackendManager,
    @inject('WarmSessionManager') private warmSessionManager: WarmSessionManager
  ) {
    this.storageManager = storageManager;
    console.log(
      '🔧 [TerminalService] Initialized with StorageManager integration and session support'
    );
  }

  private runtimeEmoji(runtime: ContainerRuntime | undefined): string {
    if (runtime === 'docker') {
      return '🐋';
    }
    return '🫙';
  }

  private normalizePath(target: string, base?: string): string {
    if (!target) {
      return '';
    }

    let resolved = target.trim();
    if (!resolved) {
      return '';
    }

    if (resolved.startsWith('~')) {
      resolved = resolved.replace('~', os.homedir());
    }

    if (base && !path.isAbsolute(resolved)) {
      resolved = path.resolve(base, resolved);
    }

    return path.resolve(resolved);
  }

  private resolveDirectoryAllowLists(
    sessionId: string,
    workingDirectory: string,
    requestedRead?: string[],
    requestedWrite?: string[],
    agentSessionPath?: string
  ): { read: string[]; write: string[]; combined: string[] } {
    const readSet = new Set<string>();
    const writeSet = new Set<string>();

    const sessionToolsPath = this.normalizePath(
      path.join(os.homedir(), '.aglit-ai', 'tools', sessionId)
    );

    const expandPath = (candidate?: string): string | null => {
      if (!candidate) {
        return null;
      }

      if (candidate === '*') {
        return '*';
      }

      if (candidate === '${session}') {
        return agentSessionPath ? this.normalizePath(agentSessionPath) : null;
      }

      if (
        candidate === '${session_tools}' ||
        candidate === '${sessionTools}' ||
        candidate === '${tool_builder_tools}'
      ) {
        return sessionToolsPath;
      }

      if (candidate === '${workspace}') {
        return this.normalizePath(process.cwd());
      }

      if (candidate === '${home}' || candidate === '${user_home}' || candidate === '${userHome}') {
        return this.normalizePath(os.homedir());
      }

      return this.normalizePath(candidate, workingDirectory);
    };

    const pushToSet = (set: Set<string>, candidate?: string) => {
      const expanded = expandPath(candidate);
      if (!expanded) {
        return;
      }
      set.add(expanded);
    };

    // Always include working directory and agent session path for baseline access
    pushToSet(readSet, workingDirectory);
    pushToSet(writeSet, workingDirectory);
    pushToSet(readSet, agentSessionPath);
    pushToSet(writeSet, agentSessionPath);

    // System temp directories are always accessible
    TerminalService.SYSTEM_TMP_PATHS.forEach(tmp => {
      pushToSet(readSet, tmp);
      pushToSet(writeSet, tmp);
    });

    const hasWildcard = (values?: string[]) => Array.isArray(values) && values.includes('*');

    if (hasWildcard(requestedRead) || hasWildcard(requestedWrite)) {
      return {
        read: ['*'],
        write: hasWildcard(requestedWrite) ? ['*'] : Array.from(writeSet),
        combined: ['*'],
      };
    }

    requestedRead?.forEach(dir => pushToSet(readSet, dir));
    requestedWrite?.forEach(dir => {
      pushToSet(writeSet, dir);
      pushToSet(readSet, dir);
    });

    const read = Array.from(readSet).filter(Boolean);
    const write = Array.from(writeSet).filter(Boolean);
    const combined = Array.from(new Set([...read, ...write]));

    return { read, write, combined };
  }

  private getCombinedDirectories(
    session: Pick<TerminalSession, 'allowedReadDirectories' | 'allowedWriteDirectories'>
  ): string[] {
    const combined = new Set<string>();
    (session.allowedReadDirectories || []).forEach(dir => combined.add(dir));
    (session.allowedWriteDirectories || []).forEach(dir => combined.add(dir));
    return Array.from(combined);
  }

  private isPathWithinAllowed(target: string, allowedDirectories: string[]): boolean {
    if (!target) {
      return true;
    }

    // Check for wildcard - allow all paths
    if (allowedDirectories.includes('*')) {
      return true;
    }

    const normalizedTarget = this.normalizePath(target);
    if (!normalizedTarget) {
      return true;
    }

    return allowedDirectories.some(dir => {
      const normalizedDir = this.normalizePath(dir);
      if (!normalizedDir) {
        return false;
      }

      if (normalizedTarget === normalizedDir) {
        return true;
      }

      const withSep = normalizedDir.endsWith(path.sep) ? normalizedDir : normalizedDir + path.sep;
      return normalizedTarget.startsWith(withSep);
    });
  }

  private extractCandidatePaths(command: string): string[] {
    if (!command) {
      return [];
    }

    const tokens = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
    const candidates: string[] = [];

    const considerToken = (token: string) => {
      if (!token) return;

      const cleaned = token.replace(/^['"]|['"]$/g, '').replace(/[;,]$/, '');
      if (!cleaned) return;

      const parts = cleaned.split('=');
      for (const part of parts) {
        const value = part.trim();
        if (!value) continue;

        if (this.looksLikePath(value)) {
          candidates.push(value);
        }
      }
    };

    tokens.forEach(considerToken);
    return candidates;
  }

  private looksLikePath(value: string): boolean {
    if (!value) {
      return false;
    }

    if (value === '.' || value === '..') {
      return false;
    }

    return (
      value.startsWith('/') ||
      value.startsWith('~') ||
      value.startsWith('./') ||
      value.startsWith('../')
    );
  }

  private validateCommandPaths(command: string, session: TerminalSession): void {
    const allowedDirectories = this.getCombinedDirectories(session);
    if (!allowedDirectories.length) {
      return;
    }

    const candidates = this.extractCandidatePaths(command);
    if (!candidates.length) {
      return;
    }

    for (const candidate of candidates) {
      let resolvedPath: string;

      if (candidate.startsWith('~/')) {
        resolvedPath = this.normalizePath(candidate.replace('~', os.homedir()));
      } else if (candidate.startsWith('/')) {
        resolvedPath = this.normalizePath(candidate);
      } else {
        resolvedPath = this.normalizePath(candidate, session.workingDirectory);
      }

      if (!this.isPathWithinAllowed(resolvedPath, allowedDirectories)) {
        throw new Error(
          `Directory access denied: ${resolvedPath}. Allowed directories: ${allowedDirectories.join(', ')}`
        );
      }
    }
  }

  private ensureWorkingDirectoryAllowed(session: TerminalSession): void {
    const allowedDirectories = this.getCombinedDirectories(session);
    if (!allowedDirectories.length) {
      return;
    }

    if (!this.isPathWithinAllowed(session.workingDirectory, allowedDirectories)) {
      throw new Error(
        `Working directory ${session.workingDirectory} is not within allowed directories.`
      );
    }
  }

  private async fileExists(target: string): Promise<boolean> {
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  private escapeForSandbox(pathValue: string): string {
    return pathValue.replace(/"/g, '\\"');
  }

  private async ensureSandboxProfile(session: TerminalSession): Promise<string | null> {
    return null;
  }

  private async wrapCommandInSandbox(command: string, session: TerminalSession): Promise<string> {
    if (process.platform !== 'darwin') {
      return command;
    }

    return command;
  }

  private async executeSandboxedCommand(
    command: string,
    session: TerminalSession,
    options: TerminalSecurityOptions,
    timeoutMs: number
  ): Promise<TerminalExecutionResult> {
    const commandToRun = await this.wrapCommandInSandbox(command, session);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...session.environmentVariables,
      ...(options.environmentVariables ?? {}),
      AGLIT_SANDBOX_ALLOWED_READ_DIRECTORIES:
        session.allowedReadDirectories?.join(path.delimiter) || '',
      AGLIT_SANDBOX_ALLOWED_WRITE_DIRECTORIES:
        session.allowedWriteDirectories?.join(path.delimiter) || '',
      AGLIT_SANDBOX_ALLOWED_COMMANDS: session.allowedCommands?.join(',') || '',
    };

    return this.executeWithStreaming(commandToRun, session, timeoutMs, env);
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
  private async createSessionSandbox(
    sessionId: string,
    allowedCommands?: string[]
  ): Promise<string> {
    const sandboxDir = this.storageManager.getFullFilePath(['tmp', `llm-sandbox-${sessionId}`], {
      ensureDirectory: true,
    });

    try {
      // Directory already created by getFullFilePath with ensureDirectory: true

      // Use provided commands or default safe commands
      const commands = allowedCommands?.includes('*')
        ? TerminalService.DEFAULT_SAFE_COMMANDS
        : allowedCommands || TerminalService.DEFAULT_SAFE_COMMANDS;

      // Always include bash itself so rbash can work properly
      const allCommands = [...commands, 'bash'];

      console.log(
        `🛡️ [TerminalService] Creating sandbox for session ${sessionId} with commands: ${commands.join(', ')}`
      );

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

      const runtimePreference = options.containerRuntime;

      if (!session.containerSession) {
        const backend = await this.containerManager.getBackend(runtimePreference);
        // Get profile version for container compatibility
        let profileVersion: number | undefined;
        if (options.profileId) {
          try {
            const { DEFAULT_TERMINAL_PROFILE_IDS } = require('@aglit-ai/types');
            const {
              MANAGED_TERMINAL_PROFILE_DEFINITIONS,
            } = require('../profile/defaults/terminal-profile-defaults');
            const profileDef = MANAGED_TERMINAL_PROFILE_DEFINITIONS.find(
              (p: any) => p.id === options.profileId
            );
            profileVersion = profileDef?.version;
          } catch (error) {
            console.warn(
              `⚠️ [TerminalService] Failed to get profile version for ${options.profileId}:`,
              error
            );
          }
        }

        session.containerSession = await backend.createSession(
          session.agentId || 'default',
          sessionId,
          session.workingDirectory,
          options,
          options.profileId,
          profileVersion
        );
        session.containerSession.runtime = backend.name;
        console.log(
          `${this.runtimeEmoji(backend.name)} [TerminalService] Created container session: ${session.containerSession.containerId}`
        );
      }

      const containerRuntime = session.containerSession.runtime || runtimePreference || 'podman';
      session.containerSession.runtime = containerRuntime;
      const timeoutMs = 20000; // Universal 20-second timeout

      console.log(`🔐 [TerminalService] Executing containerized command: ${command}`);
      console.log(`🔐 [TerminalService] Container: ${session.containerSession.containerId}`);
      console.log(`🔐 [TerminalService] Runtime: ${containerRuntime}`);
      console.log(`🔐 [TerminalService] Working directory: /workspace`);

      const backend = await this.containerManager.getBackend(containerRuntime);
      options.containerRuntime = containerRuntime;
      const result = await backend.executeCommand(session.containerSession, command);

      const duration = Date.now() - startTime;
      console.log(
        `✅ [TerminalService] Containerized command completed in ${duration}ms using ${containerRuntime}`
      );

      return {
        sessionId,
        command,
        workingDirectory: session.workingDirectory,
        output: result.output,
        error: result.error,
        exitCode: result.exitCode,
        duration,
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
        workingDirectory: options.workingDirectory || process.cwd(),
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
      if (!sandboxDir) {
        sandboxDir = await this.createSessionSandbox(sessionId, options.allowedCommands);
      }

      const { workingDirectory = process.cwd() } = options;

      const timeoutMs = 20000; // Universal 20-second timeout

      // Build environment with restricted PATH
      const env = {
        PATH: sandboxDir, // Only our whitelisted commands
        HOME: workingDirectory, // Set HOME to working directory
        PWD: workingDirectory,
        // Don't inherit other environment variables that could be exploited
      };

      console.log(`🔐 [TerminalService] Executing sandboxed command: ${command}`);
      console.log(`🔐 [TerminalService] Sandbox PATH: ${sandboxDir}`);
      console.log(`🔐 [TerminalService] Working directory: ${workingDirectory}`);

      // Execute with regular bash and restricted PATH environment
      // Security comes from PATH restriction (only whitelisted commands) rather than rbash
      let shellBinary = path.join(sandboxDir, 'bash');
      try {
        await fs.access(shellBinary);
      } catch {
        shellBinary = '/bin/bash';
      }

      const sanitizedCommand = command.replace(/"/g, '\\"');

      const result = await this.executeRaw(`${shellBinary} -c "${sanitizedCommand}"`, timeoutMs, {
        cwd: workingDirectory,
        env,
      });

      const duration = Date.now() - startTime;
      console.log(`✅ [TerminalService] Sandboxed command completed in ${duration}ms`);

      return {
        ...result,
        sessionId,
        command,
        workingDirectory,
        duration,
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
        workingDirectory: options.workingDirectory || process.cwd(),
      };
    }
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
    const {
      environmentVariables = {},
      executionMode = 'unrestricted',
      headless = true,
      profileId,
    } = options;

    const existingSession = this.sessions.get(sessionId);
    if (existingSession && existingSession.isActive) {
      console.log(`🔗 [TerminalService] Reusing existing session: ${sessionId}`);
      existingSession.lastActivity = new Date();

      if (profileId && !existingSession.profileId) {
        existingSession.profileId = profileId;
      }

      if (options.environmentVariables) {
        existingSession.environmentVariables = {
          ...existingSession.environmentVariables,
          ...options.environmentVariables,
        };
      }

      if (options.headless === false && existingSession.headless) {
        await this.upgradeSessionToVisible(existingSession, sessionId, options, agentId);
      }

      return existingSession;
    }

    console.log(
      `🚀 [TerminalService] Creating new terminal session: ${sessionId} (agent: ${agentId || 'default'})`
    );
    console.log(
      `🔍 [TerminalService] Session options - profileId: ${profileId}, executionMode: ${executionMode}`
    );
    console.log(
      `🔍 [TerminalService] Expected Session Sandbox ID: ${DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX}`
    );

    // Security override: Force isolation for Session Sandbox profile only
    let resolvedWorkingDirectory: string | undefined;
    let agentSessionDir: string | undefined;
    let resolvedAgentVersion: string | number | null | undefined;

    // Check if this is the "No Sandbox" profile
    const isNoSandbox = profileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;

    if (profileId === DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX) {
      const sessionWorkspace = this.storageManager.getFullFilePath(
        ['tmp', `session-workspace-${sessionId}`],
        { ensureDirectory: true }
      );
      resolvedWorkingDirectory = this.normalizePath(sessionWorkspace);
      console.log(
        `🔒 [TerminalService] Session Sandbox security override - using isolated workspace: ${resolvedWorkingDirectory}`
      );
    } else {
      // Normal working directory resolution for non-Session Sandbox profiles
      resolvedWorkingDirectory = options.workingDirectory
        ? this.normalizePath(options.workingDirectory)
        : undefined;

      if (agentId) {
        agentSessionDir = this.sessionManager.getSessionPath(agentId, sessionId);

        if (!resolvedWorkingDirectory) {
          try {
            const agentManagementService =
              container.resolve<AgentManagementService>('AgentManagementService');
            const agentConfig = await agentManagementService.getAgent(agentId);
            resolvedAgentVersion = agentConfig?.version ?? null;
            const startDirectory = agentConfig?.startDirectory;
            if (startDirectory) {
              resolvedWorkingDirectory = this.normalizePath(startDirectory, process.cwd());
              console.log(
                `📁 [TerminalService] Using agent start directory for ${agentId}: ${resolvedWorkingDirectory}`
              );
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(
              `⚠️ [TerminalService] Unable to resolve start directory for ${agentId}: ${message}`
            );
          }
        }
      }

      if (!resolvedWorkingDirectory && agentSessionDir && !isNoSandbox) {
        resolvedWorkingDirectory = this.normalizePath(agentSessionDir);
      }

      if (!resolvedWorkingDirectory) {
        // For container execution mode with sandboxed profiles, create an isolated session directory
        if (executionMode === 'container' && !isNoSandbox) {
          const sessionWorkspace = this.storageManager.getFullFilePath(
            ['tmp', `session-workspace-${sessionId}`],
            { ensureDirectory: true }
          );
          resolvedWorkingDirectory = this.normalizePath(sessionWorkspace);
          console.log(
            `📁 [TerminalService] Created isolated session workspace for container: ${resolvedWorkingDirectory}`
          );
        } else if (executionMode === 'unrestricted' && agentSessionDir && !isNoSandbox) {
          // For unrestricted sandboxed profiles, prefer agent session directory if available
          resolvedWorkingDirectory = this.normalizePath(agentSessionDir);
          console.log(
            `📁 [TerminalService] Using agent session directory for ${isNoSandbox ? 'No Sandbox' : 'unrestricted'} mode: ${resolvedWorkingDirectory}`
          );
        } else {
          // Final fallback: use HOME for no-sandbox, otherwise current directory
          const fallback =
            isNoSandbox && typeof process.env.HOME === 'string' && process.env.HOME.length > 0
              ? process.env.HOME
              : process.cwd();
          resolvedWorkingDirectory = this.normalizePath(fallback);
          console.log(
            `📁 [TerminalService] Using fallback working directory: ${resolvedWorkingDirectory}`
          );
        }
      }
    }

    // At this point resolvedWorkingDirectory should always be defined
    if (!resolvedWorkingDirectory) {
      throw new Error('Failed to resolve working directory for terminal session');
    }

    try {
      await fs.mkdir(resolvedWorkingDirectory, { recursive: true });
    } catch (mkdirError) {
      console.warn(
        `⚠️ [TerminalService] Failed to ensure working directory ${resolvedWorkingDirectory}:`,
        mkdirError
      );
    }

    // Propagate resolved directory for downstream consumers
    options.workingDirectory = resolvedWorkingDirectory;

    // Prepare session profile directory
    try {
      const shell = this.getDefaultShell();
      const mergedEnv: Record<string, string> = {};

      // Merge with provided environment variables only
      Object.assign(mergedEnv, environmentVariables);

      // Ensure basic directory-related environment variables match the resolved working directory
      if (!isNoSandbox) {
        mergedEnv.HOME = resolvedWorkingDirectory;
      } else if (!mergedEnv.HOME && typeof process.env.HOME === 'string') {
        mergedEnv.HOME = process.env.HOME;
      }
      mergedEnv.PWD = resolvedWorkingDirectory;
      if (!mergedEnv.PATH && typeof process.env.PATH === 'string') {
        mergedEnv.PATH = process.env.PATH;
      }

      if (!options.networkAccess) {
        options.networkAccess = 'proxy';
      }
      if (Array.isArray(options.portMappings)) {
        options.portMappings = options.portMappings
          .map(mapping => {
            const hostPort = Number(mapping.hostPort);
            const containerPort = Number(mapping.containerPort);
            if (!Number.isFinite(hostPort) || !Number.isFinite(containerPort)) {
              return null;
            }
            const protocol = (mapping.protocol ?? 'tcp').toLowerCase() === 'udp' ? 'udp' : 'tcp';
            return { hostPort, containerPort, protocol };
          })
          .filter(
            (
              value
            ): value is { hostPort: number; containerPort: number; protocol: 'tcp' | 'udp' } =>
              value !== null
          );
      }

      const directoryAllowLists = this.resolveDirectoryAllowLists(
        sessionId,
        resolvedWorkingDirectory,
        options.allowedReadDirectories,
        options.allowedWriteDirectories,
        agentSessionDir
      );

      // Create session object
      const session: TerminalSession = {
        sessionId,
        workingDirectory: resolvedWorkingDirectory,
        executionMode,
        commandHistory: [],
        environmentVariables: mergedEnv,
        agentId,
        agentVersion: resolvedAgentVersion ?? null,
        profileId,
        createdAt: new Date(),
        lastActivity: new Date(),
        isActive: true,
        shell,
        headless,
        allowedReadDirectories: directoryAllowLists.read,
        allowedWriteDirectories: directoryAllowLists.write,
        allowedCommands:
          options.allowedCommands && options.allowedCommands.length
            ? Array.from(new Set(options.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
            : undefined,
        ptyBacklog: '',
        pendingOperations: 0,
      };

      session.environmentVariables.AGLIT_ALLOWED_READ_DIRECTORIES =
        session.allowedReadDirectories.join(path.delimiter);
      session.environmentVariables.AGLIT_ALLOWED_WRITE_DIRECTORIES =
        session.allowedWriteDirectories.join(path.delimiter);
      if (session.allowedCommands?.length) {
        session.environmentVariables.AGLIT_ALLOWED_COMMANDS = session.allowedCommands.join(',');
      }
      options.allowedReadDirectories = session.allowedReadDirectories;
      options.allowedWriteDirectories = session.allowedWriteDirectories;
      options.allowedCommands = session.allowedCommands;

      // Store session
      this.sessions.set(sessionId, session);

      // Initialize PTY for unrestricted sessions (both headless and visible)
      // Headless sessions still need a PTY backend to execute commands
      if (session.executionMode === 'unrestricted') {
        try {
          this.ensurePty(session, options);
        } catch (ptyError) {
          console.warn(
            `⚠️ [TerminalService] Failed to initialize PTY for session ${sessionId}:`,
            ptyError instanceof Error ? ptyError.message : ptyError
          );
        }
      }

      if (executionMode === 'container') {
        try {
          const warmContainer = await this.warmSessionManager.claimSession(
            sessionId,
            agentId,
            resolvedAgentVersion ?? null
          );
          if (warmContainer) {
            warmContainer.isActive = true;
            warmContainer.workingDirectory = session.workingDirectory;
            session.containerSession = warmContainer;
            options.containerRuntime = warmContainer.runtime;
            if (warmContainer.agentVersion !== undefined) {
              session.agentVersion = warmContainer.agentVersion;
            }
            console.log(
              `${this.runtimeEmoji(warmContainer.runtime)} [TerminalService] Adopted pre-warmed container ${warmContainer.containerId} for session ${sessionId}`
            );
          } else {
            console.log(
              `🥶 [TerminalService] No warm container available for session ${sessionId} (agent: ${agentId ?? 'unknown'})`
            );
          }
        } catch (error) {
          console.warn('⚠️ [TerminalService] Failed to claim pre-warmed container:', error);
        }
      }

      // If container mode, create container session immediately before opening terminal
      if (executionMode === 'container' && !session.containerSession) {
        try {
          const backend = await this.containerManager.getBackend(options.containerRuntime);
          // Get profile version for container compatibility
          let profileVersion: number | undefined;
          if (options.profileId) {
            try {
              const { DEFAULT_TERMINAL_PROFILE_IDS } = require('@aglit-ai/types');
              const {
                MANAGED_TERMINAL_PROFILE_DEFINITIONS,
              } = require('../profile/defaults/terminal-profile-defaults');
              const profileDef = MANAGED_TERMINAL_PROFILE_DEFINITIONS.find(
                (p: any) => p.id === options.profileId
              );
              profileVersion = profileDef?.version;
            } catch (error) {
              console.warn(
                `⚠️ [TerminalService] Failed to get profile version for ${options.profileId}:`,
                error
              );
            }
          }

          session.containerSession = await backend.createSession(
            session.agentId || 'default',
            sessionId,
            session.workingDirectory,
            options,
            options.profileId,
            profileVersion,
            session.agentVersion ?? null
          );
          session.containerSession.runtime = backend.name;
          options.containerRuntime = backend.name;
          console.log(
            `${this.runtimeEmoji(backend.name)} [TerminalService] Created container session: ${session.containerSession.containerId}`
          );
        } catch (containerError) {
          this.sessions.delete(sessionId);
          const message =
            containerError instanceof Error ? containerError.message : String(containerError);
          console.error(`❌ [TerminalService] Failed to create container for session: ${message}`);
          throw new Error(`Failed to create container session: ${message}`);
        }
      }

      // OPTIMIZATION: Parallelize all I/O operations to avoid blocking
      const asyncOperations: Promise<void>[] = [];

      // Initialize session folder with claude.md and agents.md (non-blocking)
      if (agentId && agentSessionDir) {
        try {
          await fs.mkdir(agentSessionDir, { recursive: true });
        } catch (dirError) {
          console.warn(
            `⚠️ [TerminalService] Failed to ensure session directory ${agentSessionDir}:`,
            dirError
          );
        }
      }

      // Persist initial session metadata via StorageManager (non-blocking)
      asyncOperations.push(
        this.saveSessionMetadata(session).catch(err => {
          console.warn(`⚠️ [TerminalService] Session metadata save failed:`, err);
        })
      );

      // Open visible terminal window if not headless
      if (!headless) {
        console.log(
          `🖥️ [TerminalService] Opening visible terminal window for session: ${sessionId}`
        );
        console.log(`🖥️ [TerminalService] Session headless setting: ${session.headless}`);
        console.log(`🖥️ [TerminalService] Execution mode: ${executionMode}`);

        if (executionMode === 'container') {
          // For container mode, container session MUST exist at this point
          if (!session.containerSession) {
            this.sessions.delete(sessionId);
            throw new Error('Container session was not created - cannot open terminal');
          }

          const containerRuntime =
            session.containerSession.runtime || options.containerRuntime || 'podman';
          session.containerSession.runtime = containerRuntime;

          // Use the container backend's terminal opening method
          asyncOperations.push(
            (async () => {
              try {
                const backend = await this.containerManager.getBackend(containerRuntime);
                const agentName = agentId ? await this.resolveAgentName(agentId) : 'Terminal';
                await backend.openTerminalWindow(
                  session.containerSession!,
                  agentName,
                  sessionId,
                  options,
                  options.autoRunCommand
                );
                console.log(
                  `✅ [TerminalService] Container terminal window opened for session: ${sessionId} using ${containerRuntime}`
                );
              } catch (terminalError) {
                // For container mode, terminal failure is critical - cleanup and rethrow
                this.sessions.delete(sessionId);
                const message =
                  terminalError instanceof Error ? terminalError.message : String(terminalError);
                console.error(`❌ [TerminalService] Failed to open container terminal: ${message}`);
                throw new Error(`Failed to open container terminal: ${message}`);
              }
            })()
          );
        } else if (executionMode === 'unrestricted') {
          // For unrestricted mode, use regular tmux terminal
          asyncOperations.push(
            this.openVisibleTerminal(session.workingDirectory, sessionId)
              .then(() =>
                console.log(
                  `✅ [TerminalService] Visible terminal window opened for session: ${sessionId}`
                )
              )
              .catch(terminalError => {
                console.warn(
                  `⚠️ [TerminalService] Failed to open terminal window (session still created):`,
                  terminalError
                );
              })
          );
        } else {
          // Unknown execution mode - fail explicitly
          this.sessions.delete(sessionId);
          throw new Error(`Unknown execution mode: ${executionMode}`);
        }
      }

      // For container mode with visible terminal, wait for terminal to open or fail
      if (executionMode === 'container' && !headless) {
        await Promise.all(asyncOperations);
        console.log(`✅ [TerminalService] Container session fully initialized: ${sessionId}`);
      } else {
        // Fire and forget all async operations for other modes
        Promise.allSettled(asyncOperations).then(() => {
          console.log(
            `✅ [TerminalService] All async session operations completed for: ${sessionId}`
          );
        });
      }

      console.log(`✅ [TerminalService] Terminal session ready: ${sessionId}`);
      return session;
    } catch (error) {
      console.error(`❌ [TerminalService] Failed to create session: ${error}`);
      throw error;
    }
  }

  private async upgradeSessionToVisible(
    session: TerminalSession,
    sessionId: string,
    options: TerminalSecurityOptions,
    agentId?: string
  ): Promise<void> {
    console.log(`🖥️ [TerminalService] Upgrading session to visible terminal: ${sessionId}`);
    session.headless = false;

    try {
      this.ensurePty(session, options);
    } catch (ptyError) {
      console.warn(
        `⚠️ [TerminalService] Failed to initialize PTY while upgrading session ${sessionId}:`,
        ptyError instanceof Error ? ptyError.message : ptyError
      );
    }

    if (options.environmentVariables) {
      session.environmentVariables = {
        ...session.environmentVariables,
        ...options.environmentVariables,
      };
    }

    if (session.executionMode === 'container') {
      if (!session.containerSession) {
        throw new Error('Container session not initialized for visible terminal upgrade');
      }

      const runtime = session.containerSession.runtime || options.containerRuntime || 'podman';
      session.containerSession.runtime = runtime;

      const backend = await this.containerManager.getBackend(runtime);
      const agentName = agentId ? await this.resolveAgentName(agentId) : 'Terminal';

      const securityOptions: TerminalSecurityOptions = {
        ...options,
        containerRuntime: runtime,
        allowedReadDirectories: session.allowedReadDirectories,
        allowedWriteDirectories: session.allowedWriteDirectories,
        allowedCommands: session.allowedCommands,
        workingDirectory: session.workingDirectory,
        environmentVariables: session.environmentVariables,
        headless: false,
      };

      await backend.openTerminalWindow(
        session.containerSession,
        agentName,
        sessionId,
        securityOptions,
        options.autoRunCommand
      );
      console.log(
        `✅ [TerminalService] Container terminal window opened for upgraded session: ${sessionId}`
      );
    } else {
      await this.openVisibleTerminal(session.workingDirectory, sessionId);
      console.log(
        `✅ [TerminalService] Visible terminal window opened for upgraded session: ${sessionId}`
      );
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
      // Get existing session first, don't create a new one
      let session = this.getSession(sessionId);
      if (!session) {
        // Only create if it doesn't exist
        session = await this.getOrCreateSession(sessionId, options);
      }

      // Increment pending operations
      session.pendingOperations++;
      console.log(
        `⚡ [TerminalService] Executing command in session ${sessionId} (pending ops: ${session.pendingOperations}): ${command}`
      );

      // Check command security
      const commandSecurityOptions: TerminalSecurityOptions = {
        allowedCommands: session.allowedCommands || options.allowedCommands,
      };

      if (!this.isCommandAllowed(command, commandSecurityOptions)) {
        throw new Error(`Command not allowed: ${command}`);
      }

      this.ensureWorkingDirectoryAllowed(session);
      this.validateCommandPaths(command, session);

      // Create command history entry
      const commandEntry: CommandHistoryEntry = {
        id: `cmd_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        timestamp: Date.now(),
        command,
        workingDirectory: session.workingDirectory,
      };

      // Execute command based on execution mode
      let execResult: TerminalExecutionResult;

      if (!session.pty) {
        const promptPath = session.workingDirectory || '';
        const promptLine = promptPath ? `${promptPath} $ ${command}` : `$ ${command}`;
        this.emitVirtualTerminalChunk(session, `\n${promptLine}\n`);
      }

      if (session.executionMode === 'container') {
        // Container mode - fail if container backend is not available
        try {
          execResult = await this.executeWithContainer(command, sessionId, {
            ...options,
            workingDirectory: session.workingDirectory,
            containerRuntime: session.containerSession?.runtime || options.containerRuntime,
          });
        } catch (containerError) {
          // If container execution fails due to backend unavailability, fail the entire request
          throw new Error(
            `Container execution failed: ${containerError instanceof Error ? containerError.message : String(containerError)}`
          );
        }
      } else {
        // Unrestricted mode - check if session has visible terminal
        if (!session.headless) {
          // Send command to visible tmux session
          execResult = await this.executeInVisibleTerminal(command, sessionId, session, 20000);
        } else {
          // Use raw execution for headless mode
          execResult = await this.executeSandboxedCommand(command, session, options, 20000);
        }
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
      await this.saveCommandExecution(session, commandEntry);

      // Decrement pending operations
      session.pendingOperations--;
      console.log(
        `✅ [TerminalService] Command completed successfully in ${duration}ms (pending ops: ${session.pendingOperations})`
      );

      const storageNamespace = this.getSessionStorageBase(session.agentId, session.sessionId);

      return {
        sessionId,
        command,
        success: true,
        output: execResult.output,
        error: execResult.error,
        exitCode: execResult.exitCode,
        workingDirectory: session.workingDirectory,
        duration,
        sessionPath: storageNamespace,
      };
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ [TerminalService] Command execution failed: ${error}`);

      // Try to get session for error logging
      const session = this.sessions.get(sessionId);
      if (session) {
        // Decrement pending operations on error
        session.pendingOperations--;
        const commandEntry: CommandHistoryEntry = {
          id: `cmd_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          timestamp: Date.now(),
          command,
          workingDirectory: session.workingDirectory,
          error: error instanceof Error ? error.message : String(error),
          exitCode: (error as any).code || 1,
          duration,
        };

        session.commandHistory.push(commandEntry);
        session.lastActivity = new Date();

        // Save error to session folder
        await this.saveCommandExecution(session, commandEntry);
      }

      const fallbackNamespace = this.getSessionStorageBase(
        session?.agentId,
        session?.sessionId ?? sessionId
      );

      return {
        sessionId,
        command,
        success: false,
        output: '',
        error: error instanceof Error ? error.message : String(error),
        exitCode: (error as any).code || 1,
        workingDirectory: session?.workingDirectory || process.cwd(),
        duration,
        sessionPath: fallbackNamespace,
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
    const timeoutMs = 20000; // Universal 20-second timeout

    const resolvedWorkingDirectory = options.workingDirectory
      ? this.normalizePath(options.workingDirectory)
      : process.cwd();

    const pseudoSessionId = this.generateUniqueSessionId();

    const directoryAllowLists = this.resolveDirectoryAllowLists(
      pseudoSessionId,
      resolvedWorkingDirectory,
      options.allowedReadDirectories,
      options.allowedWriteDirectories
    );

    const allowedCommands =
      options.allowedCommands && options.allowedCommands.length
        ? Array.from(new Set(options.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
        : undefined;

    const pseudoSession: TerminalSession = {
      sessionId: pseudoSessionId,
      workingDirectory: resolvedWorkingDirectory,
      executionMode: 'unrestricted',
      commandHistory: [],
      environmentVariables: {
        ...process.env,
        ...(options.environmentVariables || {}),
        HOME: resolvedWorkingDirectory,
        PWD: resolvedWorkingDirectory,
        AGLIT_ALLOWED_READ_DIRECTORIES: directoryAllowLists.read.join(path.delimiter),
        AGLIT_ALLOWED_WRITE_DIRECTORIES: directoryAllowLists.write.join(path.delimiter),
        AGLIT_ALLOWED_COMMANDS: allowedCommands?.join(',') || '',
      },
      agentId: undefined,
      createdAt: new Date(),
      lastActivity: new Date(),
      isActive: true,
      shell: this.getDefaultShell(),
      headless: true,
      allowedReadDirectories: directoryAllowLists.read,
      allowedWriteDirectories: directoryAllowLists.write,
      allowedCommands,
      sandboxProfilePath: undefined,
      ptyBacklog: '',
      pendingOperations: 0,
    };

    this.ensureWorkingDirectoryAllowed(pseudoSession);
    this.validateCommandPaths(command, pseudoSession);

    const commandSecurityOptions: TerminalSecurityOptions = {
      allowedCommands: allowedCommands,
    };

    if (!this.isCommandAllowed(command, commandSecurityOptions)) {
      throw new Error(`Command not allowed: ${command}`);
    }

    options.allowedReadDirectories = directoryAllowLists.read;
    options.allowedWriteDirectories = directoryAllowLists.write;
    options.allowedCommands = allowedCommands;

    try {
      const executionMode = options.executionMode === 'unrestricted' ? 'unrestricted' : 'container';

      if (executionMode === 'unrestricted') {
        const basicExecutionOptions: TerminalSecurityOptions = {
          ...options,
          workingDirectory: resolvedWorkingDirectory,
          environmentVariables: pseudoSession.environmentVariables,
        };

        return await this.executeBasic(command, basicExecutionOptions);
      }

      return await this.executeSandboxedCommand(command, pseudoSession, options, timeoutMs);
    } finally {
      if (pseudoSession.sandboxProfilePath) {
        try {
          await fs.unlink(pseudoSession.sandboxProfilePath);
        } catch (error) {
          console.warn(`⚠️ [TerminalService] Failed to remove temporary sandbox profile:`, error);
        }
      }
    }
  }

  /**
   * Execute command without sandboxing (fallback)
   */
  private async executeBasic(
    command: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const { workingDirectory } = options;
    const timeoutMs = 20000; // Universal 20-second timeout

    console.log(`⚠️ [TerminalService] Executing basic command (no sandboxing): ${command}`);
    console.log(`🔍 [TerminalService] Working directory: ${workingDirectory}`);
    console.log(`⏱️ [TerminalService] Timeout: ${timeoutMs}ms`);

    const execOptions: any = {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024, // 10MB buffer (increased for large browser analysis output)
    };

    if (workingDirectory) {
      const expandedWorkingDir = workingDirectory.startsWith('~')
        ? workingDirectory.replace('~', os.homedir())
        : workingDirectory;
      execOptions.cwd = expandedWorkingDir;
    }

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (options.environmentVariables) {
      for (const [key, value] of Object.entries(options.environmentVariables)) {
        if (value !== undefined && value !== null) {
          env[key] = String(value);
        }
      }
    }
    execOptions.env = env;

    return new Promise(resolve => {
      const startTime = Date.now();

      exec(command, execOptions, (error, stdout, stderr) => {
        const duration = Date.now() - startTime;

        console.log(`📊 [TerminalService] Command completed in ${duration}ms`);
        console.log(`📤 [TerminalService] stdout length: ${stdout ? stdout.length : 0}`);
        console.log(`📤 [TerminalService] stderr length: ${stderr ? stderr.length : 0}`);
        console.log(`📤 [TerminalService] error: ${error ? error.message : 'none'}`);
        console.log(`📤 [TerminalService] exitCode: ${error ? error.code || 1 : 0}`);

        if (stdout && stdout.length > 100) {
          console.log(
            `📤 [TerminalService] stdout preview: ${String(stdout).substring(0, 200)}...`
          );
        } else {
          console.log(`📤 [TerminalService] stdout full: ${String(stdout)}`);
        }

        if (error) {
          resolve({
            output: String(stdout || ''),
            error: String(stderr || error.message),
            exitCode: error.code || 1,
            duration,
          });
        } else {
          resolve({
            output: String(stdout || ''),
            error: stderr ? String(stderr) : undefined,
            exitCode: 0,
            duration,
          });
        }
      });
    });
  }

  /**
   * Execute raw command (used internally)
   */
  private async executeRaw(
    command: string,
    timeoutMs: number,
    execOptions: any = {}
  ): Promise<TerminalExecutionResult> {
    return new Promise(resolve => {
      const startTime = Date.now();

      exec(
        command,
        {
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024, // 1MB buffer
          ...execOptions,
        },
        (error, stdout, stderr) => {
          const duration = Date.now() - startTime;

          if (error) {
            resolve({
              output: String(stdout || ''),
              error: String(stderr || error.message),
              exitCode: error.code || 1,
              duration,
            });
          } else {
            resolve({
              output: String(stdout || ''),
              error: stderr ? String(stderr) : undefined,
              exitCode: 0,
              duration,
            });
          }
        }
      );
    });
  }

  private async executeWithStreaming(
    command: string,
    session: TerminalSession,
    timeoutMs: number,
    env: NodeJS.ProcessEnv
  ): Promise<TerminalExecutionResult> {
    if (!session.streamSubscribers) {
      session.streamSubscribers = new Map();
    }

    const cwd = session.workingDirectory;
    const shellBinary = this.getDefaultShell();
    const spawnArgs =
      process.platform === 'win32'
        ? ['/d', '/s', '/c', command]
        : ['-l', '-c', command];

    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const child = spawn(shellBinary, spawnArgs, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: process.platform === 'win32',
      });

      const cleanup = () => {
        child.stdout?.off('data', handleStdout);
        child.stderr?.off('data', handleStderr);
        child.off('error', handleError);
        child.off('close', handleClose);
        clearTimeout(timeoutHandle);
      };

      const handleStdout = (data: Buffer) => {
        const text = data.toString('utf8');
        stdout += text;
        this.emitVirtualTerminalChunk(session, text);
      };

      const handleStderr = (data: Buffer) => {
        const text = data.toString('utf8');
        stderr += text;
        this.emitVirtualTerminalChunk(session, text);
      };

      const handleError = (error: Error) => {
        cleanup();
        const duration = Date.now() - startTime;
        const message = error.message || 'Terminal command failed to start.';
        this.emitVirtualTerminalChunk(session, `\n${message}\n`);
        reject(
          new Error(
            `Failed to start terminal command: ${message}${
              existsSyncSafe(command) ? '' : ` (command: ${command})`
            }`
          )
        );
      };

      const handleClose = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        const duration = Date.now() - startTime;

        if (timedOut) {
          const timeoutMessage = `Command timed out after ${timeoutMs}ms`;
          if (!stderr.includes(timeoutMessage)) {
            stderr = stderr ? `${stderr}\n${timeoutMessage}` : timeoutMessage;
          }
        }

        resolve({
          output: stdout,
          error: stderr ? stderr : undefined,
          exitCode:
            typeof code === 'number'
              ? code
              : timedOut
                ? 124
                : signal
                  ? this.signalToExitCode(signal)
                  : 1,
          duration,
        });
      };

      const timeoutHandle = setTimeout(() => {
        if (!child.killed) {
          timedOut = true;
          this.emitVirtualTerminalChunk(
            session,
            `\n[Command timed out after ${timeoutMs}ms]\n`
          );
          child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
        }
      }, timeoutMs);

      child.stdout?.on('data', handleStdout);
      child.stderr?.on('data', handleStderr);
      child.on('error', handleError);
      child.on('close', handleClose);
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
        '/etc',
        '/usr/bin',
        '/usr/sbin',
        '/sbin',
        '/bin',
        '/sys',
        '/proc',
        '/dev',
        '/root',
        '/boot',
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
    const newPath = directory.startsWith('/')
      ? this.normalizePath(directory)
      : path.resolve(session.workingDirectory, directory);

    // Check if directory exists
    try {
      const stats = await fs.stat(newPath);
      if (!stats.isDirectory()) {
        throw new Error(`Not a directory: ${newPath}`);
      }
    } catch (error) {
      throw new Error(`Directory not found: ${newPath}`);
    }

    const allowedDirectories = this.getCombinedDirectories(session);
    if (!this.isPathWithinAllowed(newPath, allowedDirectories)) {
      throw new Error(`Directory change denied: ${newPath} is outside the allowed directories.`);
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
   * Save session metadata
   */
  private async saveSessionMetadata(session: TerminalSession): Promise<void> {
    try {
      const metadata = {
        sessionId: session.sessionId,
        agentId: session.agentId,
        profileId: session.profileId,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive,
        executionMode: session.executionMode,
        headless: session.headless,
        allowedReadDirectories: session.allowedReadDirectories,
        allowedWriteDirectories: session.allowedWriteDirectories,
        allowedCommands: session.allowedCommands,
      };

      const baseKey = this.getSessionStorageBase(session.agentId, session.sessionId);
      await this.storageManager.put(baseKey, 'metadata', metadata);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to save session metadata:`, error);
    }
  }

  /**
   * Save command execution details
   */
  private async saveCommandExecution(
    session: TerminalSession,
    commandEntry: CommandHistoryEntry
  ): Promise<void> {
    try {
      const baseKey = this.getSessionStorageBase(session.agentId, session.sessionId);

      await this.storageManager.put(`${baseKey}/commands`, commandEntry.id, {
        ...commandEntry,
        savedAt: new Date().toISOString(),
      });

      await this.storageManager.put(baseKey, 'commandHistory', session.commandHistory);

      // Generate analysis guide if it doesn't exist
      await this.generateClaudeAnalysisGuide(session);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to save command execution:`, error);
    }
  }

  /**
   * Generate Terminal README.md guide
   */
  private async generateClaudeAnalysisGuide(session: TerminalSession): Promise<void> {
    try {
      const sessionPath = this.sessionManager.getSessionPath(
        session.agentId || 'default',
        session.sessionId
      );
      const terminalPath = path.join(sessionPath, 'terminal');
      const readmePath = path.join(terminalPath, 'README.md');

      // Only generate if it doesn't exist
      if (
        await fs
          .access(readmePath)
          .then(() => true)
          .catch(() => false)
      ) {
        return;
      }

      // Ensure terminal directory exists
      await fs.mkdir(terminalPath, { recursive: true });

      const namespace = `agents/${session.agentId || 'default'}/sessions/${session.sessionId}/terminal`;
      const baseKey = this.getSessionStorageBase(session.agentId, session.sessionId);

      const guide = `# Terminal Session Analysis Guide

## Overview
This folder contains complete terminal session data for session **${session.sessionId}**.

All terminal commands, outputs, and interactions are preserved here with full context.

## Data Collections

### Session Metadata
- **File**: \`metadata.json\`
- **StorageManager**: \`storageManager.get('${baseKey}', 'metadata')\`
- **Contains**: Session configuration, working directory, shell, creation time

### Command History
- **File**: \`commandHistory.json\`
- **StorageManager**: \`storageManager.get('${baseKey}', 'commandHistory')\`
- **Contains**: Complete chronological list of all commands executed

### Individual Commands
- **Folder**: \`commands/\`
- **StorageManager**: \`storageManager.list('${baseKey}/commands')\`
- **Contains**: Detailed execution data for each command (output, error, duration, exit code)

### Terminal Buffer
- **Folder**: \`terminalBuffer/\`
- **StorageManager**: \`storageManager.list('${baseKey}/terminalBuffer')\`
- **Contains**: Interactive terminal input/output (when using visible terminal)

### Continuous Logs
- **Folder**: \`logs/\`
- **StorageManager**: \`storageManager.list('${baseKey}/logs')\`
- **Contains**: Real-time log entries of terminal activity

### Snapshots
- **Folder**: \`snapshots/\`
- **StorageManager**: \`storageManager.list('${baseKey}/snapshots')\`
- **Contains**: Saved terminal state snapshots

## Recommended Analysis Workflow

### 1. Start with Command History
\`\`\`bash
# View all commands in chronological order
cat commandHistory.json | jq '.'

# Find commands that failed
cat commandHistory.json | jq '.[] | select(.exitCode != 0)'

# Find long-running commands
cat commandHistory.json | jq '.[] | select(.duration > 5000)'
\`\`\`

### 2. Investigate Individual Commands
\`\`\`bash
# List all command execution files
ls -la commands/

# View specific command details
cat commands/<command-id>.json | jq '.'
\`\`\`

### 3. Review Terminal Interactions
\`\`\`bash
# For visible terminal sessions, check terminal buffer
ls -t terminalBuffer/ | head -10

# View continuous log stream
ls -t logs/ | head -20
\`\`\`

### 4. Cross-Reference with Browser Data
If browser tools were also used:
\`\`\`bash
# Compare timestamps
jq '.timestamp' commandHistory.json
jq '.timestamp' ../browser/history/*/page-metadata.json
\`\`\`

## Common Analysis Tasks

### Find Specific Commands
\`\`\`bash
# Search for git commands
jq '.[] | select(.command | contains("git"))' commandHistory.json

# Find npm install commands
jq '.[] | select(.command | contains("npm install"))' commandHistory.json
\`\`\`

### Analyze Command Patterns
\`\`\`bash
# Count commands by exit code
jq 'group_by(.exitCode) | .[] | {exitCode: .[0].exitCode, count: length}' commandHistory.json

# Calculate average command duration
jq '[.[] | .duration] | add / length' commandHistory.json
\`\`\`

### Debug Failed Operations
\`\`\`bash
# Show all errors from failed commands
jq '.[] | select(.exitCode != 0) | {command, error, exitCode}' commandHistory.json

# Find commands with specific errors
grep -r "permission denied" commands/
\`\`\`

## StorageManager Access Patterns

All data in this folder is accessible via the StorageManager service:

\`\`\`typescript
// Get session metadata
const metadata = await storageManager.get('${baseKey}', 'metadata');

// List all commands
const commandIds = await storageManager.list('${baseKey}/commands');

// Get specific command
const cmd = await storageManager.get('${baseKey}/commands', '<commandId>');

// Get full command history
const history = await storageManager.get('${baseKey}', 'commandHistory');
\`\`\`

## Session Context

- **Session ID**: ${session.sessionId}
- **Agent ID**: ${session.agentId || 'default'}
- **Working Directory**: ${session.workingDirectory}
- **Shell**: ${session.shell}
- **Execution Mode**: ${session.executionMode}
- **Headless**: ${session.headless ? 'Yes' : 'No (visible terminal)'}

## Tips for Claude Code

When analyzing this terminal session:
1. Use \`Read\` tool to examine JSON files
2. Use \`Bash\` tool with \`jq\` for complex queries
3. Use \`Grep\` tool to search across command outputs
4. Check \`../claude.md\` for overall session structure
5. Cross-reference with browser data if available

This README is generated once per session and provides guidance for analyzing terminal activity.
`;

      await fs.writeFile(readmePath, guide, 'utf-8');
      console.log(`📄 [TerminalService] Generated README.md at: ${readmePath}`);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to generate analysis guide:`, error);
    }
  }

  /**
   * Get existing session
   */
  getSession(sessionId: string): TerminalSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * List all sessions (both active and inactive)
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

    // Check for pending operations
    if (session.pendingOperations > 0) {
      const errorMsg = `Cannot close session ${sessionId}: ${session.pendingOperations} operation(s) still in progress. Wait for operations to complete before closing.`;
      console.warn(`⚠️ [TerminalService] ${errorMsg}`);
      throw new Error(errorMsg);
    }

    try {
      // Kill process if it exists
      if (session.process && !session.process.killed) {
        session.process.kill();
      }
      if (session.pty) {
        try {
          session.pty.kill();
        } catch (ptyError) {
          console.warn(
            `⚠️ [TerminalService] Failed to kill PTY for session ${sessionId}:`,
            ptyError instanceof Error ? ptyError.message : ptyError
          );
        }
        session.pty = undefined;
      }
      if (session.streamSubscribers) {
        session.streamSubscribers.clear();
      }

      // Clean up container session
      let releasedToPool = false;
      if (session.containerSession) {
        try {
          releasedToPool = await this.warmSessionManager.releaseSession(
            session.agentId,
            session.containerSession.sessionId
          );
        } catch (releaseError) {
          console.warn(
            `⚠️ [TerminalService] Failed to return container session to warm pool:`,
            releaseError
          );
        }

        if (!releasedToPool) {
          const containerRuntime = session.containerSession.runtime ?? 'podman';
          const backend = await this.containerManager.getBackend(containerRuntime);
          await backend.destroySession(
            session.agentId || 'default',
            session.containerSession.sessionId
          );
          console.log(
            `${this.runtimeEmoji(containerRuntime)} [TerminalService] Destroyed container: ${session.containerSession.containerId}`
          );
          await this.warmSessionManager.notifySessionDestroyed(
            session.agentId,
            session.agentVersion ?? null
          );
        }
      } else {
        await this.warmSessionManager.notifySessionDestroyed(
          session.agentId,
          session.agentVersion ?? null
        );
      }

      // Clean up session sandbox (legacy)
      await this.cleanupSessionSandbox(sessionId);

      if (session.sandboxProfilePath) {
        try {
          await fs.unlink(session.sandboxProfilePath);
        } catch (profileError) {
          console.warn(
            `⚠️ [TerminalService] Failed to remove sandbox profile for ${sessionId}:`,
            profileError
          );
        }
      }

      // Mark session as inactive
      session.isActive = false;
      session.lastActivity = new Date();

      // Save final session state
      await this.saveSessionMetadata(session);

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
      hasContainer: !!session.containerSession,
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
   * Execute command in visible terminal tmux session
   */
  private async executeInVisibleTerminal(
    command: string,
    sessionId: string,
    session: TerminalSession,
    timeoutMs: number
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();
    const tmuxSessionName = `aglit-terminal-${sessionId}`;

    console.log(`🖥️ [TerminalService] Sending command to visible tmux session: ${tmuxSessionName}`);
    console.log(`📝 [TerminalService] Command: ${command}`);

    // Send the command to the tmux session
    await new Promise((resolve, reject) => {
      exec(
        `tmux send-keys -t "${tmuxSessionName}" "${command}" Enter`,
        (error: any, stdout: string, stderr: string) => {
          if (error) {
            console.error(`❌ [TerminalService] Failed to send command to tmux:`, error.message);
            reject(new Error(`Failed to send command to visible terminal: ${error.message}`));
          } else {
            console.log(`✅ [TerminalService] Command sent to tmux session successfully`);
            resolve(stdout);
          }
        }
      );
    });

    // Wait 2 seconds for command to execute, then capture output
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Capture the actual command output from tmux session
    let commandOutput = '';
    const exitCode = 0;

    try {
      // Get the tmux session content
      const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
        exec(
          `tmux capture-pane -t "${tmuxSessionName}" -p`,
          (error: any, stdout: string, stderr: string) => {
            if (error) {
              reject(error);
            } else {
              resolve({ stdout });
            }
          }
        );
      });

      // Parse the output to extract just the command result
      const lines = stdout.split('\n');

      // Find the line with our command (search from bottom up for most recent)
      let commandLineIndex = -1;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].includes(command)) {
          commandLineIndex = i;
          break;
        }
      }

      if (commandLineIndex !== -1) {
        // Extract output between command line and next prompt
        const outputLines = [];
        for (let i = commandLineIndex + 1; i < lines.length; i++) {
          const line = lines[i].trim();
          // Stop at next prompt (contains $ or ➜ or similar prompt indicators)
          if (
            line.includes('$') ||
            line.includes('➜') ||
            line.includes('#') ||
            line.match(/^\w+@\w+:/)
          ) {
            break;
          }
          if (line) {
            outputLines.push(line);
          }
        }
        commandOutput = outputLines.join('\n');
      }

      // If we didn't capture meaningful output, show a helpful message
      if (!commandOutput.trim()) {
        commandOutput = '(command executed in visible terminal - check terminal window for output)';
      }
    } catch (captureError) {
      console.warn(`⚠️ [TerminalService] Failed to capture command output:`, captureError);
      commandOutput = '(command executed in visible terminal - unable to capture output)';
    }

    const duration = Date.now() - startTime;

    return {
      output: commandOutput,
      error: undefined,
      exitCode,
      duration,
      sessionId,
      command,
      workingDirectory: session.workingDirectory,
    };
  }

  /**
   * Open a visible terminal window using the same mechanism as browser_analyze
   * This method is reused across tools that need to open terminal windows
   */
  async openVisibleTerminal(workingDirectory: string, sessionId: string): Promise<void> {
    try {
      console.log(`🖥️ [TerminalService] ========== openVisibleTerminal CALLED ==========`);
      console.log(`🖥️ [TerminalService] sessionId: ${sessionId}`);
      console.log(`🖥️ [TerminalService] workingDirectory: ${workingDirectory}`);
      console.log(`🖥️ [TerminalService] Stack trace:`, new Error().stack);

      // Create a tmux session for this terminal session
      const tmuxSessionName = `aglit-terminal-${sessionId}`;

      console.log(`📝 [TerminalService] Creating tmux session: ${tmuxSessionName}`);

      // Create a new tmux session in the working directory
      let sessionAlreadyExists = false;
      let tmuxAvailable = true;
      await new Promise<void>((resolve, reject) => {
        exec(
          `tmux new-session -d -s "${tmuxSessionName}" -c "${workingDirectory}"`,
          (error: any, stdout: string, stderr: string) => {
            if (error) {
              const message = typeof error.message === 'string' ? error.message : String(error);
              const combined = `${message}\n${stderr || ''}`;
              if (combined.includes('command not found') || combined.includes('not found: tmux')) {
                console.warn(
                  '⚠️ [TerminalService] tmux not available, falling back to bundled terminal launcher'
                );
                tmuxAvailable = false;
                resolve();
                return;
              }
              if (message.includes('duplicate session')) {
                console.log(
                  `ℹ️  [TerminalService] tmux session already exists, reusing: ${tmuxSessionName}`
                );
                sessionAlreadyExists = true;
                resolve();
                return;
              }
              console.error(`❌ [TerminalService] tmux session creation failed:`, message);
              reject(error);
            } else {
              console.log(`✅ [TerminalService] tmux session created successfully`);
              resolve();
            }
          }
        );
      });

      if (!tmuxAvailable) {
        await this.openTerminalFallback(workingDirectory);
        return;
      }

      // Only open a new Terminal.app window if this is a new tmux session
      // If the session already existed, assume a terminal window is already attached
      if (sessionAlreadyExists) {
        console.log(
          `ℹ️  [TerminalService] Skipping terminal window creation - session already has a window attached`
        );
        return;
      }

      // Get current frontmost app for focus restoration
      let previousApp: string | null = null;
      try {
        const { stdout } = await execAsync(
          `osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`
        );
        previousApp = stdout.trim();
      } catch (e) {
        // Ignore errors getting frontmost app
      }

      // Open Terminal.app and attach to the tmux session (without activating)
      const attachCommand = `osascript -e 'tell application "Terminal" to do script "tmux attach-session -t \\"${tmuxSessionName}\\""'`;

      await new Promise<void>((resolve, reject) => {
        exec(attachCommand, (error: any, stdout: string, stderr: string) => {
          if (error) {
            console.error(`❌ [TerminalService] Failed to attach terminal to tmux:`, error.message);
            reject(error);
          } else {
            console.log(`✅ [TerminalService] Terminal attached to tmux session`);
            resolve();
          }
        });
      });

      // Restore previous focus immediately
      if (previousApp && previousApp !== 'Aglit AI' && previousApp !== 'Terminal') {
        try {
          await execAsync(`osascript -e 'tell application "${previousApp}" to activate'`);
        } catch (e) {
          // Ignore errors restoring focus
        }
      }

      console.log(
        `🎉 [TerminalService] Terminal window opened successfully for session: ${sessionId}`
      );
    } catch (error: any) {
      console.error(`❌ [TerminalService] Failed to open visible terminal:`, error);
      throw new Error(`Failed to open terminal window: ${error.message}`);
    }
  }

  private async openTerminalFallback(workingDirectory: string): Promise<void> {
    const expandedWorkingDir = this.normalizePath(workingDirectory) || process.cwd();

    if (process.platform === 'darwin') {
      const tempDir = path.join(os.tmpdir(), 'aglit-terminal-launcher');
      await fs.mkdir(tempDir, { recursive: true });
      const scriptId = `launch-${Date.now()}-${Math.random().toString(36).substr(2, 6)}.sh`;
      const scriptPath = path.join(tempDir, scriptId);
      const scriptContents = `#!/bin/bash
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
cd "${expandedWorkingDir}"
exec bash
`;
      await fs.writeFile(scriptPath, scriptContents, { mode: 0o755 });

      await new Promise<void>((resolve, reject) => {
        const command = `osascript -e 'tell application "Terminal" to do script "${scriptPath}"' -e 'tell application "Terminal" to activate'`;
        exec(command, error => {
          if (error) {
            console.error('❌ [TerminalService] AppleScript terminal launch failed:', error);
            reject(error);
            return;
          }
          resolve();
        });
      });

      setTimeout(() => {
        void fs.unlink(scriptPath).catch(() => {});
      }, 5000);

      console.log('✅ [TerminalService] Fallback terminal window opened via AppleScript');
      return;
    }

    if (process.platform === 'win32') {
      const cdCommand = `cd /d "${expandedWorkingDir}"`;
      await new Promise<void>((resolve, reject) => {
        exec(`start cmd /k "${cdCommand} && cmd"`, error => {
          if (error) {
            console.error('❌ [TerminalService] Windows terminal fallback failed:', error);
            reject(error);
            return;
          }
          resolve();
        });
      });
      console.log('✅ [TerminalService] Fallback terminal window opened on Windows');
      return;
    }

    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
    for (const terminal of terminals) {
      try {
        await execAsync(`which ${terminal}`);
        await new Promise<void>((resolve, reject) => {
          const command = `${terminal} --working-directory="${expandedWorkingDir}" -e "bash -c 'exec bash'"`;
          exec(command, error => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          });
        });
        console.log(`✅ [TerminalService] Fallback terminal launched via ${terminal}`);
        return;
      } catch (error) {
        // Try next terminal
      }
    }

    throw new Error('No terminal fallback succeeded');
  }

  /**
   * Send input to a terminal session (like typing)
   */
  async sendInput(
    sessionId: string,
    input: string,
    waitForOutput: boolean = false
  ): Promise<{ output?: string; duration: number }> {
    const startTime = Date.now();
    const session = this.getSession(sessionId);

    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (!session.isActive) {
      throw new Error(`Session ${sessionId} is not active`);
    }

    console.log(
      `⌨️ [TerminalService] Sending input to session ${sessionId}: ${JSON.stringify(input)}`
    );

    try {
      const pty = this.ensurePty(session);
      if (pty) {
        const previousLength = session.ptyBacklog.length;

        // Write the input directly to the PTY
        // The PTY handles buffering and the shell will process it correctly
        pty.write(input);

        // Wait for output if requested
        if (waitForOutput) {
          // For input with carriage returns (command execution), wait longer
          const hasCarriageReturn = input.includes('\r');
          await new Promise(resolve => setTimeout(resolve, hasCarriageReturn ? 1000 : 400));
        }

        let output = '';
        if (waitForOutput) {
          output = session.ptyBacklog.slice(previousLength).trimEnd();
        }

        await this.addToTerminalBuffer(sessionId, input, output);

        return {
          output,
          duration: Date.now() - startTime,
        };
      }
    } catch (ptyError) {
      console.warn(
        `⚠️ [TerminalService] PTY handling unavailable for session ${sessionId}, falling back:`,
        ptyError instanceof Error ? ptyError.message : ptyError
      );
    }

    if (session.headless) {
      // For headless sessions, handle stdin input
      if (session.process && session.process.stdin && !session.process.stdin.destroyed) {
        console.log(`📥 [TerminalService] Sending to existing process: ${JSON.stringify(input)}`);

        // Set up temporary output capture for this input
        let outputBuffer = '';
        let errorBuffer = '';

        const stdoutHandler = (data: Buffer) => {
          const output = data.toString();
          outputBuffer += output;
          console.log(`📤 [TerminalService] existing stdout: ${JSON.stringify(output)}`);
        };

        const stderrHandler = (data: Buffer) => {
          const error = data.toString();
          errorBuffer += error;
          console.log(`📤 [TerminalService] existing stderr: ${JSON.stringify(error)}`);
        };

        // Add temporary listeners
        session.process.stdout?.on('data', stdoutHandler);
        session.process.stderr?.on('data', stderrHandler);

        // Send to existing process
        session.process.stdin.write(input);

        let output = '';
        if (waitForOutput) {
          console.log(`⏳ [TerminalService] Waiting for output from existing process...`);

          // Wait for output with longer timeout
          await new Promise(resolve => setTimeout(resolve, 1500));

          // Combine outputs
          const combinedOutput = outputBuffer + (errorBuffer ? '\n' + errorBuffer : '');
          output = combinedOutput.trim();

          console.log(
            `📊 [TerminalService] Captured from existing process (${output.length} chars): ${JSON.stringify(output)}`
          );
        }

        // Remove temporary listeners
        session.process.stdout?.removeListener('data', stdoutHandler);
        session.process.stderr?.removeListener('data', stderrHandler);

        // Add to history as a terminal buffer entry
        await this.addToTerminalBuffer(sessionId, input, output);

        return {
          output,
          duration: Date.now() - startTime,
        };
      } else {
        // No active process - start a new shell process to handle the input
        console.log(
          `🔄 [TerminalService] Starting shell process for input in headless session ${sessionId}`
        );

        const { spawn } = require('child_process');

        const spawnCommand = session.shell || '/bin/bash';
        const spawnArgs = ['-l'];

        // Use non-interactive shell for better output capture
        const shellProcess = spawn(spawnCommand, spawnArgs, {
          cwd: session.workingDirectory,
          env: {
            ...process.env,
            ...session.environmentVariables,
            PS1: '$ ', // Simple prompt
            TERM: 'xterm-256color',
            AGLIT_SANDBOX_ALLOWED_READ_DIRECTORIES:
              session.allowedReadDirectories?.join(path.delimiter) || '',
            AGLIT_SANDBOX_ALLOWED_WRITE_DIRECTORIES:
              session.allowedWriteDirectories?.join(path.delimiter) || '',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        // Store the process in the session
        session.process = shellProcess;

        // Set up output capture with better buffering
        let outputBuffer = '';
        let errorBuffer = '';

        shellProcess.stdout.on('data', (data: Buffer) => {
          const output = data.toString();
          outputBuffer += output;
          console.log(`📤 [TerminalService] stdout: ${JSON.stringify(output)}`);
        });

        shellProcess.stderr.on('data', (data: Buffer) => {
          const error = data.toString();
          errorBuffer += error;
          console.log(`📤 [TerminalService] stderr: ${JSON.stringify(error)}`);
        });

        // Set up event handlers
        shellProcess.on('exit', (code: number | null) => {
          console.log(
            `🏁 [TerminalService] Shell process for session ${sessionId} exited with code ${code}`
          );
          session.process = undefined;
        });

        shellProcess.on('error', (error: Error) => {
          console.error(
            `❌ [TerminalService] Shell process error for session ${sessionId}:`,
            error
          );
        });

        // Send the input immediately
        console.log(`📥 [TerminalService] Sending input: ${JSON.stringify(input)}`);
        shellProcess.stdin.write(input);

        // Wait for output if requested
        let output = '';
        if (waitForOutput) {
          console.log(`⏳ [TerminalService] Waiting for output...`);

          // Wait longer for command to execute and produce output
          await new Promise(resolve => setTimeout(resolve, 1500));

          // Combine stdout and stderr
          const combinedOutput = outputBuffer + (errorBuffer ? '\n' + errorBuffer : '');
          output = combinedOutput.trim();

          console.log(
            `📊 [TerminalService] Captured output (${output.length} chars): ${JSON.stringify(output)}`
          );
        }

        // Add to history
        await this.addToTerminalBuffer(sessionId, input, output);

        return {
          output,
          duration: Date.now() - startTime,
        };
      }
    } else {
      // For visible sessions, send to tmux
      const tmuxSessionName = `aglit-terminal-${sessionId}`;

      return new Promise((resolve, reject) => {
        // For tmux, we need to handle newlines specially
        // Split input by newlines and send text + Enter separately
        const hasNewline = input.includes('\n');
        let tmuxCommand: string;

        if (hasNewline) {
          // Remove trailing newline if present and send it as separate Enter key
          const textWithoutNewline = input.replace(/\n$/, '');
          const escapedText = textWithoutNewline.replace(/"/g, '\\"');

          // Send text with -l (literal), then send Enter key separately
          tmuxCommand = `tmux send-keys -t "${tmuxSessionName}" -l "${escapedText}" && tmux send-keys -t "${tmuxSessionName}" Enter`;
        } else {
          // No newline, just send the text literally
          tmuxCommand = `tmux send-keys -t "${tmuxSessionName}" -l "${input.replace(/"/g, '\\"')}"`;
        }

        console.log(`🔍 [TerminalService] Sending to tmux: ${tmuxCommand}`);

        exec(tmuxCommand, async (error: any) => {
          if (error) {
            console.error(`❌ [TerminalService] Failed to send input to tmux:`, error.message);
            reject(new Error(`Failed to send input to terminal: ${error.message}`));
            return;
          }

          let output = '';
          if (waitForOutput) {
            // Wait a bit then capture the terminal buffer
            await new Promise(resolve => setTimeout(resolve, 100));
            try {
              const captureResult = await new Promise<string>(captureResolve => {
                exec(
                  `tmux capture-pane -t "${tmuxSessionName}" -p`,
                  (captureError: any, stdout: string) => {
                    captureResolve(captureError ? '' : stdout);
                  }
                );
              });
              output = captureResult;
            } catch (captureError) {
              console.warn(
                `⚠️ [TerminalService] Could not capture output after input:`,
                captureError
              );
            }
          }

          resolve({
            output,
            duration: Date.now() - startTime,
          });
        });
      });
    }
  }

  /**
   * Wait for output from a headless process
   */
  private async waitForProcessOutput(session: TerminalSession, timeoutMs: number): Promise<string> {
    return new Promise(resolve => {
      let output = '';
      let resolved = false;

      // Set up timeout
      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          resolve(output);
        }
      }, timeoutMs);

      // Listen for output
      if (session.process && session.process.stdout) {
        const dataHandler = (data: any) => {
          output += data.toString();
        };

        session.process.stdout.on('data', dataHandler);

        // Clean up after timeout
        setTimeout(() => {
          if (session.process && session.process.stdout) {
            session.process.stdout.removeListener('data', dataHandler);
          }
          if (!resolved) {
            resolved = true;
            clearTimeout(timeout);
            resolve(output);
          }
        }, timeoutMs);
      } else {
        clearTimeout(timeout);
        resolve('');
      }
    });
  }

  /**
   * Add input/output to terminal buffer and save to files
   */
  private async addToTerminalBuffer(sessionId: string, input: string, output: string) {
    const session = this.getSession(sessionId);
    if (!session) return;

    const entry: CommandHistoryEntry = {
      id: `input-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
      command: input, // Store the input
      output: output, // Store any output
      workingDirectory: session.workingDirectory,
      duration: 0,
    };

    session.commandHistory.push(entry);
    session.lastActivity = new Date();

    // Persist entry asynchronously
    try {
      await this.saveTerminalBufferEntry(session, entry);
      await this.updateTerminalLog(session, input, output);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to persist terminal buffer entry:`, error);
    }

    // Keep only last 100 entries in memory to avoid memory issues
    if (session.commandHistory.length > 100) {
      session.commandHistory = session.commandHistory.slice(-100);
    }
  }

  /**
   * Save terminal buffer entry to individual file
   */
  private async saveTerminalBufferEntry(
    session: TerminalSession,
    entry: CommandHistoryEntry
  ): Promise<void> {
    try {
      const baseKey = this.getSessionStorageBase(session.agentId, session.sessionId);
      await this.storageManager.put(`${baseKey}/terminalBuffer`, entry.id, {
        ...entry,
        savedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error(`❌ [TerminalService] Failed to save terminal buffer entry:`, error);
    }
  }

  /**
   * Update continuous terminal log file (like a real terminal session)
   */
  private async updateTerminalLog(
    session: TerminalSession,
    input: string,
    output: string
  ): Promise<void> {
    try {
      const timestamp = new Date().toISOString();
      const logEntry = {
        id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        timestamp,
        input,
        output,
      };

      const baseKey = this.getSessionStorageBase(session.agentId, session.sessionId);
      await this.storageManager.put(`${baseKey}/logs`, logEntry.id, logEntry);
    } catch (error) {
      console.error(`❌ [TerminalService] Failed to update terminal log:`, error);
    }
  }

  private ensurePty(
    session: TerminalSession,
    options?: TerminalSecurityOptions
  ): PtyProcess | undefined {
    if (session.executionMode !== 'unrestricted') {
      return undefined;
    }

    if (session.pty) {
      return session.pty;
    }

    let ptyModule: NodePtyModule;
    try {
      ptyModule = loadNodePty();
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] PTY unavailable for session ${session.sessionId}:`,
        error instanceof Error ? error.message : error
      );
      return undefined;
    }

    const shellBinary =
      (options?.autoRunCommand && session.shell) ||
      session.shell ||
      process.env.SHELL ||
      '/bin/bash';

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...session.environmentVariables,
      TERM: 'xterm-256color',
    };

    if (session.allowedReadDirectories?.length) {
      env.AGLIT_ALLOWED_READ_DIRECTORIES = session.allowedReadDirectories.join(path.delimiter);
    }
    if (session.allowedWriteDirectories?.length) {
      env.AGLIT_ALLOWED_WRITE_DIRECTORIES = session.allowedWriteDirectories.join(path.delimiter);
    }
    if (session.allowedCommands?.length) {
      env.AGLIT_ALLOWED_COMMANDS = session.allowedCommands.join(',');
    }

    const initialArgs: string[] = ['-l'];
    if (options?.autoRunCommand) {
      initialArgs.push('-c', options.autoRunCommand);
    }

    const pty = ptyModule.spawn(shellBinary, initialArgs, {
      name: 'xterm-256color',
      cols: 120,
      rows: 32,
      cwd: session.workingDirectory,
      env,
    });

    session.pty = pty;
    session.ptyBacklog = session.ptyBacklog || '';
    session.streamSubscribers = session.streamSubscribers || new Map();

    pty.onData(data => {
      this.appendToBacklog(session, data);
      session.lastActivity = new Date();
      this.broadcastToSubscribers(session, data);
    });

    pty.onExit(event => {
      session.isActive = false;
      this.broadcastToSubscribers(
        session,
        `\r\n[process exited with code ${event?.exitCode ?? 0}]\r\n`
      );
      session.pty = undefined;
    });

    return pty;
  }

  private emitVirtualTerminalChunk(session: TerminalSession, chunk: string) {
    if (!chunk) {
      return;
    }

    if (!session.streamSubscribers) {
      session.streamSubscribers = new Map();
    }

    this.appendToBacklog(session, chunk);
    this.broadcastToSubscribers(session, chunk);
  }

  private appendToBacklog(session: TerminalSession, chunk: string) {
    session.ptyBacklog = (session.ptyBacklog + chunk).slice(-TerminalService.MAX_PTY_BACKLOG_CHARS);
  }

  private broadcastToSubscribers(session: TerminalSession, chunk: string) {
    if (!session.streamSubscribers) {
      return;
    }
    for (const [, handler] of session.streamSubscribers) {
      try {
        handler(chunk);
      } catch (error) {
        console.warn('⚠️ [TerminalService] Stream subscriber error:', error);
      }
    }
  }

  getTerminalBacklog(sessionId: string): string {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return '';
    }
    return session.ptyBacklog || '';
  }

  hasLiveSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || !session.isActive) {
      return false;
    }

    // For PTY sessions, verify the PTY is actually alive
    if (session.pty) {
      // PTY exists, session is live
      return true;
    }

    // For container sessions, check if container is running
    if (session.containerSession) {
      return true;
    }

    // For headless sessions with a process, check if process is running
    if (session.headless && session.process && !session.process.killed) {
      return true;
    }

    // Session is marked active but has no live backend - mark it inactive
    console.warn(
      `⚠️ [TerminalService] Session ${sessionId} marked active but has no live PTY/process/container`
    );
    session.isActive = false;
    return false;
  }

  private async resolveAgentIdForSession(
    sessionId: string,
    providedAgentId?: string
  ): Promise<string | undefined> {
    if (providedAgentId && providedAgentId.trim().length > 0) {
      return providedAgentId.trim();
    }

    const activeSession = this.sessions.get(sessionId);
    if (activeSession?.agentId) {
      return activeSession.agentId;
    }

    try {
      const agentsRoot = path.join(this.storageManager.userDataPath, 'agents');
      const agentDirs = await fs.readdir(agentsRoot);

      for (const agentId of agentDirs) {
        if (!agentId || agentId.startsWith('.')) {
          continue;
        }

        const storageNamespace = `agents/${agentId}/sessions/${sessionId}/terminal`;
        const metadata = await this.storageManager.get(storageNamespace, 'metadata');
        if (metadata) {
          return agentId;
        }

        // Legacy fallback: direct file check when StorageManager wasn't used
        const legacyMetadataPath = path.join(
          agentsRoot,
          agentId,
          'sessions',
          sessionId,
          'terminal',
          'metadata.json'
        );
        try {
          const stat = await fs.stat(legacyMetadataPath);
          if (stat.isFile()) {
            return agentId;
          }
        } catch {
          // ignore missing legacy metadata for this agent
        }
      }
    } catch (error) {
      console.warn(
        '⚠️ [TerminalService] Failed to resolve agent id for session:',
        sessionId,
        error
      );
    }

    return undefined;
  }

  async getTerminalBacklogSnapshot(sessionId: string, agentId?: string): Promise<string> {
    const activeSession = this.sessions.get(sessionId);
    if (activeSession?.ptyBacklog) {
      return activeSession.ptyBacklog;
    }

    const resolvedAgentId = await this.resolveAgentIdForSession(sessionId, agentId);
    if (!resolvedAgentId) {
      throw new Error(`Unable to locate agent for terminal session ${sessionId}`);
    }

    const baseKey = this.getSessionStorageBase(resolvedAgentId, sessionId);
    const entries = await this.storageManager.list(`${baseKey}/terminalBuffer`);
    if (!entries.length) {
      const commandHistory =
        (await this.storageManager.get<CommandHistoryEntry[]>(baseKey, 'commandHistory')) ?? [];
      if (!commandHistory.length) {
        return '';
      }
      const sortedHistory = [...commandHistory].sort((a, b) => {
        const timeA = typeof a.timestamp === 'number' ? a.timestamp : 0;
        const timeB = typeof b.timestamp === 'number' ? b.timestamp : 0;
        return timeA - timeB;
      });
      return sortedHistory
        .map(entry => {
          const command = entry.command ?? '';
          const normalizedCommand =
            command.endsWith('\n') || command.length === 0 ? command : `${command}\n`;
          const output = entry.output ?? '';
          return `${normalizedCommand}${output}`;
        })
        .join('');
    }

    const records: CommandHistoryEntry[] = [];
    for (const entryId of entries) {
      const record = await this.storageManager.get<CommandHistoryEntry>(
        `${baseKey}/terminalBuffer`,
        entryId
      );
      if (record) {
        records.push(record);
      }
    }

    records.sort((a, b) => {
      const timeA = typeof a.timestamp === 'number' ? a.timestamp : 0;
      const timeB = typeof b.timestamp === 'number' ? b.timestamp : 0;
      return timeA - timeB;
    });

    const combined = records
      .map(entry => {
        const command = entry.command ?? '';
        const normalizedCommand =
          command.endsWith('\n') || command.length === 0 ? command : `${command}\n`;
        const output = entry.output ?? '';
        return `${normalizedCommand}${output}`;
      })
      .join('');

    return combined;
  }

  addStreamSubscriber(sessionId: string, handler: (chunk: string) => void): () => void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const pty = this.ensurePty(session);
    if (!pty) {
      throw new Error('Interactive terminal not available for this session');
    }

    if (!session.streamSubscribers) {
      session.streamSubscribers = new Map();
    }

    const subscriberId = `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    session.streamSubscribers.set(subscriberId, handler);

    return () => {
      session.streamSubscribers?.delete(subscriberId);
    };
  }

  writeToTerminal(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    const pty = this.ensurePty(session);
    if (!pty) {
      throw new Error(`Interactive terminal not available for session ${sessionId}`);
    }
    pty.write(data);
  }

  resizeTerminal(sessionId: string, cols: number, rows: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    const pty = session.pty;
    if (!pty) {
      return;
    }
    try {
      pty.resize(cols, rows);
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to resize PTY for ${sessionId} to ${cols}x${rows}:`,
        error
      );
    }
  }

  async saveTerminalSnapshot(
    session: TerminalSession,
    snapshotId: string,
    snapshot: Record<string, any>
  ): Promise<void> {
    const baseKey = this.getSessionStorageBase(session.agentId, session.sessionId);
    await this.storageManager.put(`${baseKey}/snapshots`, snapshotId, snapshot);
  }
}
