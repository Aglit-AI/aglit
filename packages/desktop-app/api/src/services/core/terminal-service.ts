import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';
import { randomUUID } from 'crypto';
import { ChildProcess, exec, spawn } from 'child_process';
import { promises as fs, existsSync, readdirSync, statSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { promisify } from 'util';
import { openNativeTerminalWindow } from '../../utils/open-native-terminal';
import { StreamSnapshotService } from '../live-stream/stream-snapshot-service';
import { PathManager } from '../../utils/path-manager';
import { AgentManagementService } from '../agent/agent-management-service';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { ContainerBackendManager, ContainerRuntime, ContainerSession } from './container-service';
import { FileStorageManager } from './file-storage-manager';
import { SessionManager } from './session-manager';
import { WarmSessionManager } from './warm-session-manager';
import {
  sanitizeTerminalOutput,
  stripBackspaces,
  stripControlSequences,
} from '../tool/first-party-providers/terminal/terminal-output-service';
import {
  TerminalEvent,
  TerminalStreamParser,
} from '../tool/first-party-providers/terminal/terminal-events';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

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

interface TerminalStreamChunkPayload {
  chunk: string;
  sequence: number;
}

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
  terminalId?: string;
  sessionId?: string;
  enableNetworking?: boolean;
  environmentVariables?: Record<string, string>;
  executionMode?: 'container' | 'unrestricted';
  containerRuntime?: ContainerRuntime;
  headless?: boolean; // Legacy flag (ignored; terminals are always headless)
  autoRunCommand?: string; // Command to run automatically when terminal opens
  profileId?: string; // Terminal profile identifier for security enforcement
  portMappings?: PortMapping[];
  networkAccess?: 'proxy' | 'host' | 'none';
  privacyMode?: 'standard' | 'private';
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
  terminalId: string;
  sessionId: string;
  process?: ChildProcess;
  pty?: PtyProcess;
  containerSession?: ContainerSession;
  workingDirectory: string;
  executionMode: 'container' | 'unrestricted';
  commandHistory: CommandHistoryEntry[];
  eventHistory: TerminalEvent[];
  environmentVariables: Record<string, string>;
  agentId?: string;
  agentVersion?: string | number | null;
  profileId?: string;
  createdAt: Date;
  lastActivity: Date;
  isActive: boolean;
  shell: string;
  headless: boolean; // Always true; visible terminals are no longer supported
  allowedReadDirectories: string[];
  allowedWriteDirectories: string[];
  allowedCommands?: string[];
  sandboxProfilePath?: string;
  ptyBacklog: string;
  rawPtyBacklog?: string;
  streamSubscribers?: Map<string, (data: TerminalStreamChunkPayload) => void>;
  pendingOperations: number; // Number of operations currently in progress
  activeCommandEntryId?: string;
  streamParser: TerminalStreamParser;
  backlogPersistTimer?: NodeJS.Timeout | null;
  backlogDirty?: boolean;
  privacyMode: 'standard' | 'private';
  lastDeliveredEventIndex?: number;
  lastDeliveredCommandIndex?: number;
  lastViewTimestamp?: Date;
  terminalSequence?: number;
  streamContextCache?: {
    streamId: string;
    terminalKey: string;
  };
}

export interface TerminalHistoryRecord {
  terminalId: string;
  sessionId: string;
  agentId?: string;
  content: string;
  sequence: number;
  updatedAt?: string;
  rawContent?: string;
  rawContentEncoding?: 'base64';
}

export interface CommandHistoryEntry {
  id: string;
  timestamp: number;
  command: string;
  workingDirectory: string;
  exitCode?: number;
  output?: string;
  rawOutput?: string;
  error?: string;
  duration?: number;
}

export interface TerminalExecutionResult {
  sessionId?: string;
  terminalId?: string;
  command?: string;
  output: string;
  error?: string;
  exitCode: number;
  duration: number;
  workingDirectory?: string;
  sessionPath?: string;
  success?: boolean;
  timedOut?: boolean;
}

@singleton()
export class TerminalService {
  private sessions: Map<string, TerminalSession> = new Map();
  private storageManager: FileStorageManager;
  private defaultSessionId = 'default';
  private sessionSandboxes: Map<string, string> = new Map(); // sessionId -> sandbox path
  private terminalsBySession: Map<string, Set<string>> = new Map();
  private latestTerminalBySession: Map<string, string> = new Map();
  private sessionIdByTerminal: Map<string, string> = new Map();
  private terminalDisplayNames: Map<string, string> = new Map();
  // Command history constants
  private static readonly MAX_COMMAND_HISTORY = 1000;
  private static readonly MAX_EVENT_HISTORY = 4000;
  private static readonly MAX_RAW_PTY_BACKLOG_CHARS = 200000;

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
  private static readonly STREAM_FLUSH_INTERVAL_MS = 50; // Batch chunks for 50ms before flushing
  private activeTerminalStreams = new Set<string>();
  private streamChunkBuffers = new Map<string, string>(); // terminalId -> accumulated chunks
  private streamFlushTimers = new Map<string, NodeJS.Timeout>(); // terminalId -> flush timer
  private rawStreamBuffers = new Map<string, string>();
  private rawStreamSubscribers = new Map<string, Set<(chunk: string) => void>>();
  private nodePtyPrewarmStarted = false;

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

  private getSessionStorageBase(
    agentId: string | undefined,
    sessionId: string | undefined,
    terminalId: string
  ): string {
    if (!agentId || agentId.trim().length === 0) {
      throw new Error(`Agent id is required to resolve storage path for terminal ${terminalId}.`);
    }
    const resolvedAgentId = agentId.trim();
    const resolvedTerminalId =
      terminalId && terminalId.trim().length > 0 ? terminalId.trim() : this.defaultSessionId;
    const resolvedSessionId =
      sessionId && sessionId.trim().length > 0 ? sessionId.trim() : resolvedTerminalId;
    return `agents/${resolvedAgentId}/sessions/${resolvedSessionId}/terminals/${resolvedTerminalId}/terminal`;
  }

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('ContainerBackendManager') private containerManager: ContainerBackendManager,
    @inject('WarmSessionManager') private warmSessionManager: WarmSessionManager,
    @inject(LiveStreamControllerService)
    private readonly liveStreamControllerService: LiveStreamControllerService
  ) {
    this.storageManager = storageManager;
    console.log(
      '🔧 [TerminalService] Initialized with StorageManager integration and session support'
    );

    // Restore persisted terminal sessions from disk
    this.restorePersistedSessions().catch(err => {
      console.error(
        '❌ [TerminalService] Failed to restore persisted sessions during initialization:',
        err
      );
    });

    this.prewarmNodePtyModule();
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

  private prewarmNodePtyModule(): void {
    if (this.nodePtyPrewarmStarted) {
      return;
    }
    this.nodePtyPrewarmStarted = true;

    setTimeout(() => {
      try {
        loadNodePty();
        console.log('🔥 [TerminalService] Preloaded node-pty module for faster terminal startup');
      } catch (error) {
        console.warn('⚠️ [TerminalService] Failed to preload node-pty module:', error);
      }
    }, 0);
  }

  private async applyAgentStartDirectoryIfNeeded(
    session: TerminalSession,
    agentId: string,
    options?: TerminalSecurityOptions
  ): Promise<void> {
    try {
      const agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
      const agentConfig = await agentManagementService.getAgent(agentId);
      const rawStartDirectory =
        typeof agentConfig?.startDirectory === 'string' ? agentConfig.startDirectory.trim() : '';
      if (!rawStartDirectory) {
        return;
      }

      const normalizedStartDir = this.normalizePath(rawStartDirectory, process.cwd());
      const agentSessionDir = this.normalizePath(
        this.sessionManager.getSessionPath(agentId, session.sessionId)
      );

      const currentDir = session.workingDirectory;
      const shouldApplyStartDir =
        !currentDir ||
        currentDir === agentSessionDir ||
        currentDir === this.normalizePath(agentSessionDir);

      if (!shouldApplyStartDir && currentDir === normalizedStartDir) {
        return;
      }

      if (!shouldApplyStartDir) {
        return;
      }

      try {
        await fs.mkdir(normalizedStartDir, { recursive: true });
      } catch (mkdirError) {
        console.warn(
          `⚠️ [TerminalService] Failed to ensure start directory ${normalizedStartDir}:`,
          mkdirError
        );
      }

      session.workingDirectory = normalizedStartDir;
      session.environmentVariables = session.environmentVariables || {};
      session.environmentVariables.PWD = normalizedStartDir;
      if (options) {
        options.workingDirectory = normalizedStartDir;
      }

      await this.saveSessionMetadata(session);
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Unable to apply start directory for agent ${agentId}:`,
        error instanceof Error ? error.message : error
      );
    }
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
    return `terminal-session-${randomUUID()}`;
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
    terminalId: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();
    let session: TerminalSession | undefined;

    try {
      session = this.sessions.get(terminalId);
      if (!session) {
        throw new Error(`Session not found: ${terminalId}`);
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
          session.sessionId,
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
        sessionId: session.sessionId,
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
        sessionId: session?.sessionId ?? terminalId,
        command,
        output: '',
        error: error instanceof Error ? error.message : String(error),
        exitCode: 1,
        duration,
        workingDirectory: session?.workingDirectory || options.workingDirectory || process.cwd(),
      };
    }
  }

  /**
   * Execute command using rbash with session-isolated sandbox (compatibility fallback)
   */
  private async executeWithRbash(
    command: string,
    sessionId: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();
    const activeEntry: CommandHistoryEntry | null = null;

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
    options: TerminalSecurityOptions,
    agentId?: string
  ): Promise<TerminalSession> {
    const normalizedAgentId = agentId?.trim();
    if (!normalizedAgentId) {
      throw new Error('agentId is required when creating or retrieving a terminal session.');
    }
    const { environmentVariables = {}, executionMode: requestedExecutionMode, profileId } = options;
    const executionMode = requestedExecutionMode ?? 'unrestricted';
    const terminalId =
      typeof options.terminalId === 'string' && options.terminalId.trim().length > 0
        ? options.terminalId.trim()
        : this.generateTerminalId();
    if ('terminalId' in options) {
      delete (options as Record<string, unknown>).terminalId;
    }

    const existingSession = this.sessions.get(terminalId);
    if (existingSession && existingSession.isActive) {
      console.log(`🔗 [TerminalService] Reusing existing terminal: ${terminalId}`);
      existingSession.lastActivity = new Date();
      if (existingSession.sessionId !== sessionId) {
        existingSession.sessionId = sessionId;
      }

      const incomingPrivacy = options.privacyMode;
      if (!existingSession.privacyMode) {
        existingSession.privacyMode = incomingPrivacy ?? 'standard';
      } else if (incomingPrivacy && existingSession.privacyMode !== incomingPrivacy) {
        existingSession.privacyMode = incomingPrivacy;
      }

      if (profileId && !existingSession.profileId) {
        existingSession.profileId = profileId;
      }

      if (options.environmentVariables) {
        existingSession.environmentVariables = {
          ...existingSession.environmentVariables,
          ...options.environmentVariables,
        };
      }

      if (!existingSession.agentId) {
        existingSession.agentId = normalizedAgentId;
      }

      if (normalizedAgentId) {
        await this.applyAgentStartDirectoryIfNeeded(existingSession, normalizedAgentId, options);
      }

      this.registerTerminalForSession(existingSession, sessionId);
      return existingSession;
    }

    // console.log(
    //   `🚀 [TerminalService] Creating new terminal: ${terminalId} (session: ${sessionId}, agent: ${normalizedAgentId})`
    // );
    // console.log(
    //   `🔍 [TerminalService] Session options - profileId: ${profileId}, executionMode: ${executionMode}`
    // );
    // console.log(
    //   `🔍 [TerminalService] Expected Session Sandbox ID: ${DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX}`
    // );

    // Security override: Force isolation for Session Sandbox profile only
    let resolvedWorkingDirectory: string | undefined;
    let agentSessionDir: string | undefined;
    let resolvedAgentVersion: string | number | null | undefined;

    // Check if this session should bypass sandbox restrictions
    const isNoSandboxProfile = profileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;
    const shouldDisableSandbox =
      isNoSandboxProfile || (!profileId && executionMode !== 'container');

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

      if (normalizedAgentId) {
        const rawAgentSessionDir = this.sessionManager.getSessionPath(normalizedAgentId, sessionId);
        const normalizedAgentSessionDir = this.normalizePath(rawAgentSessionDir);
        agentSessionDir = normalizedAgentSessionDir;

        const shouldApplyAgentStartDir =
          !resolvedWorkingDirectory || resolvedWorkingDirectory === normalizedAgentSessionDir;

        if (shouldApplyAgentStartDir) {
          try {
            const agentManagementService =
              container.resolve<AgentManagementService>('AgentManagementService');
            const agentConfig = await agentManagementService.getAgent(normalizedAgentId);
            resolvedAgentVersion = agentConfig?.version ?? null;
            const startDirectory = agentConfig?.startDirectory;
            if (startDirectory) {
              const normalizedStartDir = this.normalizePath(startDirectory, process.cwd());
              resolvedWorkingDirectory = normalizedStartDir;
              verboseLog(
                `📁 [TerminalService] Using agent start directory for ${normalizedAgentId}: ${normalizedStartDir}`
              );
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(
              `⚠️ [TerminalService] Unable to resolve start directory for ${normalizedAgentId}: ${message}`
            );
          }
        }
      }

      // Always use agent session directory if not already resolved
      if (!resolvedWorkingDirectory) {
        if (!agentSessionDir) {
          throw new Error(
            `Cannot determine working directory: no agent session directory available for agent=${normalizedAgentId}, session=${sessionId}`
          );
        }
        resolvedWorkingDirectory = agentSessionDir;
        verboseLog(
          `📁 [TerminalService] Using agent session directory: ${resolvedWorkingDirectory}`
        );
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
      const headless = true;
      const shell = this.getDefaultShell();
      const mergedEnv: Record<string, string> = {};

      // Merge with provided environment variables only
      Object.assign(mergedEnv, environmentVariables);

      // Ensure basic directory-related environment variables match the resolved working directory
      if (!shouldDisableSandbox) {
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

      if (shouldDisableSandbox) {
        const ensureWildcard = (value?: string[]): string[] => {
          if (!value || value.length === 0) {
            return ['*'];
          }
          return value.includes('*') ? value : ['*', ...value];
        };
        options.allowedReadDirectories = ensureWildcard(options.allowedReadDirectories);
        options.allowedWriteDirectories = ensureWildcard(options.allowedWriteDirectories);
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
        terminalId,
        sessionId,
        workingDirectory: resolvedWorkingDirectory,
        executionMode,
        privacyMode: options.privacyMode ?? 'standard',
        commandHistory: [],
        eventHistory: [],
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
        rawPtyBacklog: '',
        pendingOperations: 0,
        backlogPersistTimer: null,
        backlogDirty: false,
        activeCommandEntryId: undefined,
        streamParser: new TerminalStreamParser(sessionId, terminalId),
        lastDeliveredEventIndex: 0,
        lastDeliveredCommandIndex: 0,
        lastViewTimestamp: undefined,
        terminalSequence: 0,
      };

      session.environmentVariables.AGLIT_ALLOWED_READ_DIRECTORIES =
        session.allowedReadDirectories.join(path.delimiter);
      session.environmentVariables.AGLIT_ALLOWED_WRITE_DIRECTORIES =
        session.allowedWriteDirectories.join(path.delimiter);
      if (session.allowedCommands?.length) {
        session.environmentVariables.AGLIT_ALLOWED_COMMANDS = session.allowedCommands.join(',');
      }
      session.environmentVariables.AGLIT_TERMINAL_ID = terminalId;
      options.allowedReadDirectories = session.allowedReadDirectories;
      options.allowedWriteDirectories = session.allowedWriteDirectories;
      options.allowedCommands = session.allowedCommands;

      // Store session
      this.sessions.set(terminalId, session);
      this.registerTerminalForSession(session, sessionId);

      await this.restorePersistedBacklog(session);
      await this.restoreCommandHistory(session);
      await this.restoreEventHistory(session);

      // Initialize PTY for unrestricted sessions (headless streaming backend)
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
            normalizedAgentId,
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
              `🥶 [TerminalService] No warm container available for session ${sessionId} (agent: ${normalizedAgentId})`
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
            session.agentId ?? normalizedAgentId,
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
      if (normalizedAgentId && agentSessionDir) {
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

      // Fire and forget any outstanding async operations (metadata writes, etc.)
      Promise.allSettled(asyncOperations).then(() => {
        // console.log(
        //   `✅ [TerminalService] All async session operations completed for: ${sessionId}`
        // );
      });

      // console.log(`✅ [TerminalService] Terminal session ready: ${sessionId}`);
      return session;
    } catch (error) {
      console.error(`❌ [TerminalService] Failed to create session: ${error}`);
      throw error;
    }
  }

  /**
   * Execute command in terminal session with rbash sandboxing
   */
  async executeCommandInTerminal(
    terminalId: string,
    command: string,
    options: TerminalSecurityOptions = {},
    sessionId?: string
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();
    let activeEntry: CommandHistoryEntry | null = null;

    try {
      // Get existing session first, don't create a new one
      const linkedSessionId =
        sessionId && sessionId.trim().length > 0
          ? sessionId.trim()
          : options.sessionId && options.sessionId.trim().length > 0
            ? options.sessionId.trim()
            : terminalId;
      if ('sessionId' in options) {
        delete (options as Record<string, unknown>).sessionId;
      }

      let session = this.getSession(terminalId);
      if (!session) {
        // Only create if it doesn't exist
        const creationOptions: TerminalSecurityOptions = {
          ...options,
          terminalId,
        };
        session = await this.getOrCreateSession(linkedSessionId, creationOptions);
      }

      if (session?.agentId) {
        await this.applyAgentStartDirectoryIfNeeded(session, session.agentId, options);
      }

      options.workingDirectory = session.workingDirectory;

      // Increment pending operations
      session.pendingOperations++;
      console.log(
        `⚡ [TerminalService] Executing command in terminal ${terminalId} (session: ${session.sessionId}, pending ops: ${session.pendingOperations}): ${command}`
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

      activeEntry = commandEntry;
      session.commandHistory.push(commandEntry);
      session.lastActivity = new Date();
      session.activeCommandEntryId = commandEntry.id;

      if (session.commandHistory.length > TerminalService.MAX_COMMAND_HISTORY) {
        session.commandHistory.shift();
      }

      await this.recordCommandInputEvent(session, commandEntry, command);

      // Execute command based on execution mode
      let execResult: TerminalExecutionResult;

      if (session.executionMode === 'container') {
        // Container mode - fail if container backend is not available
        try {
          execResult = await this.executeWithContainer(command, terminalId, {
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
        // Use raw execution for headless mode
        // Timeout after 5s but don't kill the process - let it continue running
        execResult = await this.executeSandboxedCommand(command, session, options, 5000);
      }

      const duration = Date.now() - startTime;

      // Update command entry with results
      commandEntry.rawOutput = execResult.output;
      commandEntry.output = sanitizeTerminalOutput(execResult.output, commandEntry.command);
      commandEntry.error = execResult.error;
      commandEntry.exitCode = execResult.exitCode;
      commandEntry.duration = duration;

      await this.processTerminalChunk(session, execResult.output, commandEntry.id);

      const flushEvents = session.streamParser.flush(commandEntry.id);
      if (flushEvents.length) {
        await this.recordTerminalEvents(session, flushEvents);
      }
      session.activeCommandEntryId = undefined;
      session.streamParser.setLastCommand(undefined);

      // Save command to session folder
      await this.saveCommandExecution(session, commandEntry);

      // Decrement pending operations
      session.pendingOperations--;
      console.log(
        `✅ [TerminalService] Command completed successfully in ${duration}ms (pending ops: ${session.pendingOperations})`
      );

      const storageNamespace = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );

      return {
        sessionId: session.sessionId,
        terminalId: session.terminalId,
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
      const session = this.sessions.get(terminalId);
      if (session) {
        // Decrement pending operations on error
        session.pendingOperations--;
        const errorMessage = error instanceof Error ? error.message : String(error);

        if (activeEntry) {
          activeEntry.error = errorMessage;
          activeEntry.exitCode = (error as any).code || 1;
          activeEntry.duration = duration;

          await this.recordTerminalEvents(session, [
            {
              id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              timestamp: Date.now(),
              type: 'command_output',
              text: stripControlSequences(stripBackspaces(errorMessage)),
              raw: errorMessage,
              commandId: activeEntry.id,
            },
          ]);

          session.activeCommandEntryId = undefined;
          session.streamParser.setLastCommand(undefined);

          await this.saveCommandExecution(session, activeEntry);
        } else {
          const fallbackEntry: CommandHistoryEntry = {
            id: `cmd_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            timestamp: Date.now(),
            command,
            workingDirectory: session.workingDirectory,
            error: errorMessage,
            exitCode: (error as any).code || 1,
            duration,
          };

          session.commandHistory.push(fallbackEntry);
          session.lastActivity = new Date();
          await this.saveCommandExecution(session, fallbackEntry);
        }
      }

      const fallbackNamespace = this.getSessionStorageBase(
        session?.agentId,
        session?.sessionId ?? sessionId ?? terminalId,
        session?.terminalId ?? terminalId
      );

      return {
        sessionId: session?.sessionId ?? sessionId ?? terminalId,
        terminalId,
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

  async executeCommandInSession(
    terminalId: string,
    command: string,
    options: TerminalSecurityOptions = {},
    sessionId?: string
  ): Promise<TerminalExecutionResult> {
    return this.executeCommandInTerminal(terminalId, command, options, sessionId);
  }

  /**
   * Compatibility execute command method (maintains backward compatibility)
   */
  async executeCommand(
    command: string,
    options: TerminalSecurityOptions = {}
  ): Promise<TerminalExecutionResult> {
    const timeoutMs = 20000; // Universal 20-second timeout

    const resolvedWorkingDirectory = options.workingDirectory
      ? this.normalizePath(options.workingDirectory)
      : process.cwd();

    const pseudoSessionId = this.generateTerminalId();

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
      terminalId: pseudoSessionId,
      workingDirectory: resolvedWorkingDirectory,
      executionMode: 'unrestricted',
      privacyMode: options.privacyMode ?? 'standard',
      commandHistory: [],
      eventHistory: [],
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
      rawPtyBacklog: '',
      pendingOperations: 0,
      backlogPersistTimer: null,
      backlogDirty: false,
      activeCommandEntryId: undefined,
      streamParser: new TerminalStreamParser(pseudoSessionId, pseudoSessionId),
      lastDeliveredEventIndex: 0,
      lastDeliveredCommandIndex: 0,
      lastViewTimestamp: undefined,
      terminalSequence: 0,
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
    const spawnArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];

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
        child.stdout?.removeListener('data', handleStdout);
        child.stderr?.removeListener('data', handleStderr);
        child.removeListener('error', handleError);
        child.removeListener('close', handleClose);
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
        reject(new Error(`Failed to start terminal command: ${message}`));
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

        const exitCode = typeof code === 'number' ? code : timedOut ? 124 : signal ? 1 : 0;

        if (!stdout && !stderr) {
          this.emitVirtualTerminalChunk(session, '\n');
        }

        resolve({
          output: stdout,
          error: stderr ? stderr : undefined,
          exitCode,
          duration,
          timedOut,
        });
      };

      const timeoutHandle = setTimeout(() => {
        if (!child.killed) {
          timedOut = true;
          // Don't kill the process - let it continue running in background
          // Just resolve with what we have so far
          cleanup();
          const duration = Date.now() - startTime;

          resolve({
            output: stdout,
            error: stderr ? stderr : undefined,
            exitCode: -1, // Special code indicating process is still running
            duration,
            timedOut: true,
          });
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
  async changeDirectory(terminalId: string, directory: string): Promise<void> {
    const session = this.sessions.get(terminalId);
    if (!session) {
      throw new Error(`Session not found: ${terminalId}`);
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
  getSessionHistory(terminalId: string): CommandHistoryEntry[] {
    const session = this.sessions.get(terminalId);
    if (!session) {
      throw new Error(`Session not found: ${terminalId}`);
    }

    return [...session.commandHistory];
  }

  /**
   * Save session metadata
   */
  private async saveSessionMetadata(session: TerminalSession): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }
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
        lastDeliveredEventIndex: session.lastDeliveredEventIndex ?? 0,
        lastDeliveredCommandIndex: session.lastDeliveredCommandIndex ?? 0,
        lastViewTimestamp: session.lastViewTimestamp?.toISOString() ?? null,
        terminalSequence: session.terminalSequence ?? 0,
      };

      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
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
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );

      await this.storageManager.put(`${baseKey}/commands`, commandEntry.id, {
        ...commandEntry,
        savedAt: new Date().toISOString(),
      });

      await this.storageManager.put(baseKey, 'command-history', session.commandHistory);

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
    if (session.privacyMode === 'private') {
      return;
    }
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

      if (!session.agentId) {
        throw new Error(
          `Cannot generate analysis guide for terminal ${session.terminalId} without a registered agent.`
        );
      }

      const namespace = `agents/${session.agentId}/sessions/${session.sessionId}/terminals/${session.terminalId}/terminal`;
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );

      const guide = `# Terminal Session Analysis Guide

## Overview
This folder contains complete terminal session data for session **${session.sessionId}**.

All terminal commands, outputs, and interactions are preserved here with full context.

## Data Collections

### Session Metadata
- **File**: \`metadata.json\`
- **StorageManager**: \`storageManager.get('${baseKey}', 'metadata')\`
- **Contains**: Session configuration, working directory, shell, creation time

### Terminal Data
- **File**: \`terminal.json\` (multi-key file containing command-history, metadata, and terminalBacklog)
- **StorageManager**: \`storageManager.get('${baseKey}', 'command-history')\` for command history
- **Contains**: Complete chronological list of all commands executed, full terminal output, and backlog

### Individual Commands
- **Folder**: \`commands/\`
- **StorageManager**: \`storageManager.list('${baseKey}/commands')\`
- **Contains**: Detailed execution data for each command (output, error, duration, exit code)

### Terminal Buffer
- **Folder**: \`terminalBuffer/\`
- **StorageManager**: \`storageManager.list('${baseKey}/terminalBuffer')\`
- **Contains**: Interactive terminal input/output captured from the headless stream

### Continuous Logs
- **Folder**: \`logs/\`
- **StorageManager**: \`storageManager.list('${baseKey}/logs')\`
- **Contains**: Real-time log entries of terminal activity

### Snapshots
- **Folder**: \`snapshots/\`
- **StorageManager**: \`storageManager.list('${baseKey}/snapshots')\`
- **Contains**: Saved terminal state snapshots

## Recommended Analysis Workflow

### 1. Start with Terminal Data
\`\`\`bash
# View full terminal output (untruncated)
jq '.terminalBacklog.content' terminal.json

# View all commands in chronological order
jq '."command-history"' terminal.json

# Find commands that failed
jq '."command-history"[] | select(.exitCode != 0)' terminal.json

# Find long-running commands
jq '."command-history"[] | select(.duration > 5000)' terminal.json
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
# Terminal stream data is sourced from the headless PTY buffer
ls -t terminalBuffer/ | head -10

# View continuous log stream
ls -t logs/ | head -20
\`\`\`

### 4. Cross-Reference with Browser Data
If browser tools were also used:
\`\`\`bash
# Compare timestamps
jq '."command-history"[].timestamp' terminal.json
jq '.timestamp' ../browser/history/*/page-metadata.json
\`\`\`

## Common Analysis Tasks

### Find Specific Commands
\`\`\`bash
# Search for git commands
jq '."command-history"[] | select(.command | contains("git"))' terminal.json

# Find npm install commands
jq '."command-history"[] | select(.command | contains("npm install"))' terminal.json
\`\`\`

### Analyze Command Patterns
\`\`\`bash
# Count commands by exit code
jq '."command-history" | group_by(.exitCode) | .[] | {exitCode: .[0].exitCode, count: length}' terminal.json

# Calculate average command duration
jq '[."command-history"[] | .duration] | add / length' terminal.json
\`\`\`

### Debug Failed Operations
\`\`\`bash
# Show all errors from failed commands
jq '."command-history"[] | select(.exitCode != 0) | {command, error, exitCode}' terminal.json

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
const history = await storageManager.get('${baseKey}', 'command-history');
\`\`\`

## Session Context

- **Session ID**: ${session.sessionId}
- **Agent ID**: ${session.agentId || 'default'}
- **Working Directory**: ${session.workingDirectory}
- **Shell**: ${session.shell}
- **Execution Mode**: ${session.executionMode}
- **Headless**: Yes (visible terminals are deprecated)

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
  getSession(terminalId: string): TerminalSession | undefined {
    return this.sessions.get(terminalId);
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
  async closeTerminal(terminalId: string): Promise<void> {
    const session = this.sessions.get(terminalId);
    if (!session) {
      console.warn(`⚠️ [TerminalService] Session not found: ${terminalId}`);
      return;
    }

    // Check for pending operations
    if (session.pendingOperations > 0) {
      const errorMsg = `Cannot close session ${terminalId}: ${session.pendingOperations} operation(s) still in progress. Wait for operations to complete before closing.`;
      console.warn(`⚠️ [TerminalService] ${errorMsg}`);
      throw new Error(errorMsg);
    }

    try {
      // Kill process if it exists
      if (session.process && !session.process.killed) {
        session.process.kill();
      }
      if (session.streamSubscribers && session.streamSubscribers.size > 0) {
        const finalMessage = '\n[terminal session closed]\n';
        session.terminalSequence = (session.terminalSequence ?? 0) + 1;
        const payload: TerminalStreamChunkPayload = {
          chunk: finalMessage,
          sequence: session.terminalSequence,
        };
        session.streamSubscribers.forEach(handler => {
          try {
            handler(payload);
          } catch (notifyError) {
            console.warn(
              `⚠️ [TerminalService] Failed to notify subscriber about session close:`,
              notifyError
            );
          }
        });
      }

      if (session.pty) {
        try {
          session.pty.kill();
        } catch (ptyError) {
          console.warn(
            `⚠️ [TerminalService] Failed to kill PTY for session ${terminalId}:`,
            ptyError instanceof Error ? ptyError.message : ptyError
          );
        }
        session.pty = undefined;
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

      // Clean up session sandbox created for compatibility fallback
      await this.cleanupSessionSandbox(terminalId);

      if (session.sandboxProfilePath) {
        try {
          await fs.unlink(session.sandboxProfilePath);
        } catch (profileError) {
          console.warn(
            `⚠️ [TerminalService] Failed to remove sandbox profile for ${terminalId}:`,
            profileError
          );
        }
      }

      // Mark session as inactive
      session.isActive = false;
      session.lastActivity = new Date();

      await this.flushSessionBacklog(session);

      // Save final session state
      await this.saveSessionMetadata(session);

      // Persist final stream snapshot with terminated message
      const streamContext = this.getTerminalStreamContext(session);
      if (streamContext) {
        await this.liveStreamControllerService.persistStreamSnapshot({
          agentId: streamContext.agentId,
          sessionId: streamContext.sessionId,
          streamId: streamContext.streamId,
          streamType: 'terminal',
          snapshot: {
            status: 'ended',
            updatedAt: Date.now(),
            media: {
              kind: 'text',
              text: session.ptyBacklog || '',
              format: 'ansi',
              metadata: {
                statusMessage: 'Terminal terminated',
              },
            },
          },
        });
      }

      this.sessions.delete(terminalId);
      this.unregisterTerminalForSession(session);

      console.log(`🔄 [TerminalService] Closed session: ${terminalId}`);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Error closing session ${terminalId}: ${error}`);
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const terminals = this.getTerminalIds(sessionId);
    if (terminals.length === 0) {
      console.warn(`⚠️ [TerminalService] No terminals found for session ${sessionId}`);
      return;
    }
    await Promise.all(terminals.map(id => this.closeTerminal(id)));
  }

  appendVirtualTerminalChunk(terminalId: string, chunk: string): void {
    const session = this.sessions.get(terminalId);
    if (!session) {
      console.warn(`⚠️ [TerminalService] Cannot append to unknown session: ${terminalId}`);
      return;
    }
    this.emitVirtualTerminalChunk(session, chunk);
  }

  /**
   * Close all sessions
   */
  async closeAllSessions(): Promise<void> {
    const terminalIds = Array.from(this.sessions.keys());
    await Promise.all(terminalIds.map(id => this.closeTerminal(id)));

    // Clean up any remaining containers
    await this.containerManager.cleanup();

    console.log(`🔄 [TerminalService] All sessions closed`);
  }

  /**
   * Get session statistics
   */
  getSessionStats(terminalId: string): any {
    const session = this.sessions.get(terminalId);
    if (!session) {
      return null;
    }

    return {
      sessionId: session.sessionId,
      terminalId: session.terminalId,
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
  generateTerminalId(): string {
    return `terminal-${randomUUID()}`;
  }

  /**
   * Normalize terminal ID to raw format (with hyphens)
   * Converts sanitized format (terminal_uuid) to raw format (terminal-uuid)
   * Raw format is used for storage directories and session lookups
   */
  normalizeTerminalId(terminalId: string): string {
    // If the ID contains underscores, it's sanitized - convert to raw format
    if (terminalId.includes('_') && !terminalId.includes('-')) {
      return terminalId.replace(/_/g, '-');
    }
    // Already in raw format
    return terminalId;
  }

  /**
   * Create a standalone terminal session without agent/session tracking
   * Used for simple terminal use cases like provider login
   */
  createStandaloneTerminal(options?: {
    command?: string;
    workingDirectory?: string;
    environment?: Record<string, string>;
  }): { terminalId: string; streamId: string } {
    const terminalId = this.generateTerminalId();
    const sessionId = terminalId; // Use same ID for simplicity
    const streamId = StreamSnapshotService.sanitizeStreamId(terminalId);

    const workingDirectory = options?.workingDirectory || os.homedir();
    const environmentVariables = options?.environment || {};

    // Filter out undefined values from process.env
    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') {
        cleanEnv[key] = value;
      }
    }

    // Create minimal terminal session
    const session: TerminalSession = {
      terminalId,
      sessionId,
      workingDirectory,
      executionMode: 'unrestricted',
      commandHistory: [],
      eventHistory: [],
      environmentVariables: {
        ...cleanEnv,
        ...environmentVariables,
      },
      createdAt: new Date(),
      lastActivity: new Date(),
      isActive: true,
      shell: process.env.SHELL || '/bin/bash',
      headless: true,
      allowedReadDirectories: [workingDirectory, os.homedir()],
      allowedWriteDirectories: [workingDirectory, os.homedir()],
      allowedCommands: ['*'], // Allow all commands for standalone terminals
      ptyBacklog: '',
      rawPtyBacklog: '',
      streamSubscribers: new Map(),
      pendingOperations: 0,
      streamParser: new TerminalStreamParser(sessionId, terminalId),
      privacyMode: 'private', // Don't persist standalone terminal sessions
      terminalSequence: 0,
    };

    // Store session
    this.sessions.set(terminalId, session);
    this.sessionIdByTerminal.set(terminalId, sessionId);

    // Initialize PTY
    const autoRunCommand = options?.command;
    this.ensurePty(session, autoRunCommand ? { autoRunCommand } : undefined);

    console.log(`🚀 [TerminalService] Created standalone terminal: ${terminalId}`);

    return { terminalId, streamId };
  }

  async openVisibleTerminal(
    terminalId: string,
    options?: { displayName?: string; autoRunCommand?: string }
  ): Promise<void> {
    const session = this.getSession(terminalId);
    if (!session) {
      throw new Error(`Session ${terminalId} not found`);
    }

    const normalizedCommand =
      typeof options?.autoRunCommand === 'string' && options.autoRunCommand.trim().length > 0
        ? options.autoRunCommand.trim()
        : undefined;

    const displayName =
      typeof options?.displayName === 'string' && options.displayName.trim().length > 0
        ? options.displayName.trim()
        : session.executionMode === 'container'
          ? 'Container Terminal'
          : 'Terminal Session';

    if (session.executionMode === 'container') {
      const containerSession = session.containerSession;
      if (!containerSession) {
        throw new Error(`Container session not available for terminal ${terminalId}`);
      }

      const runtime = containerSession.runtime ?? 'podman';
      const backend = await this.containerManager.getBackend(runtime);

      const securityOptions: TerminalSecurityOptions = {
        allowedCommands: session.allowedCommands,
        allowedReadDirectories: session.allowedReadDirectories,
        allowedWriteDirectories: session.allowedWriteDirectories,
        workingDirectory: session.workingDirectory,
        environmentVariables: session.environmentVariables,
        executionMode: 'container',
        containerRuntime: runtime,
        profileId: session.profileId,
      };

      await backend.openTerminalWindow(
        containerSession,
        displayName,
        session.sessionId,
        securityOptions,
        normalizedCommand
      );
      return;
    }

    await openNativeTerminalWindow(session.workingDirectory, normalizedCommand);
  }

  /**
   * Send input to a terminal session (like typing)
   */
  async sendInput(
    terminalId: string,
    input: string,
    waitForOutput: boolean = false,
    sessionId?: string
  ): Promise<{ output?: string; duration: number }> {
    const startTime = Date.now();
    const session = this.getSession(terminalId);

    if (!session) {
      throw new Error(`Session ${terminalId} not found`);
    }

    if (!session.isActive) {
      throw new Error(`Session ${terminalId} is not active`);
    }

    // console.log(
    //   `⌨️ [TerminalService] Sending input to terminal ${terminalId} (session: ${session.sessionId}): ${JSON.stringify(input)}`
    // );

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

        // PTY path: onData handler already captures all output and broadcasts to frontend
        // No need to call addToTerminalBuffer here as PTY automatically handles everything
        // Just flush the backlog for persistence after tool execution
        await this.flushSessionBacklog(session);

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
        const entry = await this.addToTerminalBuffer(terminalId, input, output);
        if (entry) {
          await this.processTerminalChunk(session, output, entry.id);
          const flushEvents = session.streamParser.flush(entry.id);
          if (flushEvents.length) {
            await this.recordTerminalEvents(session, flushEvents);
          }
          session.activeCommandEntryId = undefined;
          session.streamParser.setLastCommand(undefined);
        }

        // Flush backlog to ensure persistence after tool execution
        await this.flushSessionBacklog(session);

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
            `🏁 [TerminalService] Shell process for terminal ${terminalId} (session ${session.sessionId}) exited with code ${code}`
          );
          session.process = undefined;
        });

        shellProcess.on('error', (error: Error) => {
          console.error(
            `❌ [TerminalService] Shell process error for terminal ${terminalId} (session ${session.sessionId}):`,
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
        const entry = await this.addToTerminalBuffer(terminalId, input, output);
        if (entry) {
          await this.processTerminalChunk(session, output, entry.id);
          const flushEvents = session.streamParser.flush(entry.id);
          if (flushEvents.length) {
            await this.recordTerminalEvents(session, flushEvents);
          }
          session.activeCommandEntryId = undefined;
          session.streamParser.setLastCommand(undefined);
        }

        // Flush backlog to ensure persistence after tool execution
        await this.flushSessionBacklog(session);

        return {
          output,
          duration: Date.now() - startTime,
        };
      }
    } else {
      // For visible sessions, send to tmux
      const tmuxSessionName = `aglit-terminal-${terminalId}`;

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

        console.log(`🔍 [TerminalService] Sending to tmux (${tmuxSessionName}): ${tmuxCommand}`);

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

          const entry = await this.addToTerminalBuffer(terminalId, input, output);
          if (entry && session) {
            await this.processTerminalChunk(session, output, entry.id);
            const flushEvents = session.streamParser.flush(entry.id);
            if (flushEvents.length) {
              await this.recordTerminalEvents(session, flushEvents);
            }
            session.activeCommandEntryId = undefined;
            session.streamParser.setLastCommand(undefined);
          }

          // Flush backlog to ensure persistence after tool execution
          if (session) {
            await this.flushSessionBacklog(session);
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
  private async addToTerminalBuffer(
    terminalId: string,
    input: string,
    output: string
  ): Promise<CommandHistoryEntry | undefined> {
    const session = this.getSession(terminalId);
    if (!session) return undefined;

    const sanitizedOutput = sanitizeTerminalOutput(output, input);

    const entry: CommandHistoryEntry = {
      id: `input-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
      command: input, // Store the input
      output: sanitizedOutput, // Store sanitized output for readability
      rawOutput: output, // Preserve raw output (with escape sequences) for debugging
      workingDirectory: session.workingDirectory,
      duration: 0,
    };

    session.commandHistory.push(entry);
    session.lastActivity = new Date();
    session.activeCommandEntryId = entry.id;

    await this.recordCommandInputEvent(session, entry, input);

    // Persist entry asynchronously
    try {
      await this.saveTerminalBufferEntry(session, entry);
      await this.updateTerminalLog(session, input, output);

      // Save command history to disk so view_terminal can access it
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
      await this.storageManager.put(baseKey, 'command-history', session.commandHistory);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to persist terminal buffer entry:`, error);
    }

    // Keep only last 100 entries in memory to avoid memory issues
    if (session.commandHistory.length > TerminalService.MAX_COMMAND_HISTORY) {
      session.commandHistory = session.commandHistory.slice(-TerminalService.MAX_COMMAND_HISTORY);
    }

    return entry;
  }

  /**
   * Save terminal buffer entry to individual file
   */
  private async saveTerminalBufferEntry(
    session: TerminalSession,
    entry: CommandHistoryEntry
  ): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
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
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const timestamp = new Date().toISOString();
      const logEntry = {
        id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        timestamp,
        input,
        output,
      };

      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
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
      PROMPT_EOL_MARK: '', // Disable zsh's % marker for incomplete lines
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
      this.notifyRawStreamSubscribers(session.terminalId, data);
      // Normalize once and pass to both methods to avoid duplicate processing
      const normalized = this.normalizeTerminalChunk(data);
      if (!normalized) {
        return;
      }
      const sequence = this.appendToBacklog(session, normalized, true);
      session.lastActivity = new Date();
      this.broadcastToSubscribers(session, normalized, true, sequence, data);
    });

    pty.onExit(event => {
      session.isActive = false;
      const exitMessage = `[process exited with code ${event?.exitCode ?? 0}]`;
      console.log(
        `[TerminalService] PTY exited for ${session.terminalId} (sessionId: ${session.sessionId}, headless: ${session.headless}, exitCode: ${event?.exitCode ?? 0})`
      );

      // Don't broadcast the exit message to subscribers - keeps the terminal output clean
      // The exit status is still logged internally for diagnostics

      void this.handleTerminalStop(session, exitMessage || 'Terminal session exited.');
      session.pty = undefined;
      this.flushSessionBacklog(session).catch(error => {
        console.warn(
          `⚠️ [TerminalService] Failed to flush backlog on PTY exit for ${session.sessionId}:`,
          error
        );
      });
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

    // Normalize once to avoid duplicate processing
    const normalized = this.normalizeTerminalChunk(chunk);
    if (!normalized) {
      return;
    }
    this.appendRawBacklog(session, chunk);
    const sequence = this.appendToBacklog(session, normalized, true);
    this.broadcastToSubscribers(session, normalized, true, sequence);
  }

  private scheduleBacklogPersist(session: TerminalSession): void {
    if (session.privacyMode === 'private') {
      return;
    }
    session.backlogDirty = true;
    if (session.backlogPersistTimer) {
      return;
    }

    session.backlogPersistTimer = setTimeout(() => {
      session.backlogPersistTimer = null;
      const shouldPersist = session.backlogDirty === true;
      session.backlogDirty = false;
      if (!shouldPersist) {
        return;
      }
      this.persistSessionBacklog(session).catch(error => {
        console.warn(
          `⚠️ [TerminalService] Failed to persist backlog for ${session.sessionId}:`,
          error
        );
      });
    }, 500);
  }

  private async persistSessionBacklog(session: TerminalSession): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
      await this.storageManager.put(baseKey, 'terminalBacklog', {
        updatedAt: new Date().toISOString(),
        length: session.ptyBacklog?.length ?? 0,
        content: session.ptyBacklog ?? '',
        sequence: session.terminalSequence ?? 0,
        rawContentBase64:
          session.rawPtyBacklog && session.rawPtyBacklog.length > 0
            ? Buffer.from(session.rawPtyBacklog, 'utf8').toString('base64')
            : undefined,
      });
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to save terminal backlog for ${session.sessionId}:`,
        error
      );
    }
  }

  private clearBacklogTimer(session: TerminalSession): void {
    if (session.backlogPersistTimer) {
      clearTimeout(session.backlogPersistTimer);
      session.backlogPersistTimer = null;
    }
  }

  /**
   * Flush the session backlog to disk immediately.
   * This is called after terminal tool executions to ensure persistence even if the app crashes.
   */
  async flushSessionBacklog(session: TerminalSession): Promise<void> {
    this.clearBacklogTimer(session);
    const shouldPersist =
      (session.backlogDirty ?? false) || (session.ptyBacklog && session.ptyBacklog.length > 0);
    if (!shouldPersist) {
      return;
    }
    session.backlogDirty = false;
    await this.persistSessionBacklog(session);
  }

  private async restorePersistedBacklog(session: TerminalSession): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
      const stored = await this.storageManager.get<unknown>(baseKey, 'terminalBacklog');
      if (!stored) {
        return;
      }

      let backlog: string | undefined;
      let rawBacklog: string | undefined;
      if (typeof stored === 'string') {
        backlog = stored;
      } else if (typeof stored === 'object') {
        const record = stored as {
          content?: unknown;
          backlog?: unknown;
          rawContentBase64?: unknown;
        };
        if (typeof record.content === 'string') {
          backlog = record.content;
        } else if (typeof record.backlog === 'string') {
          backlog = record.backlog;
        }
        if (
          typeof (record as { sequence?: unknown }).sequence === 'number' &&
          Number.isFinite((record as { sequence?: number }).sequence)
        ) {
          session.terminalSequence = (record as { sequence?: number }).sequence ?? 0;
        }
        if (typeof record.rawContentBase64 === 'string' && record.rawContentBase64.length > 0) {
          try {
            rawBacklog = Buffer.from(record.rawContentBase64, 'base64').toString('utf8');
          } catch (error) {
            console.warn(
              `⚠️ [TerminalService] Failed to decode raw backlog for ${session.sessionId}:`,
              error
            );
          }
        }
      }

      if (backlog && backlog.length > 0) {
        session.ptyBacklog = backlog.slice(-TerminalService.MAX_PTY_BACKLOG_CHARS);
        if (session.terminalSequence === undefined) {
          session.terminalSequence = 0;
        }
      }
      if (rawBacklog && rawBacklog.length > 0) {
        session.rawPtyBacklog = rawBacklog.slice(-TerminalService.MAX_RAW_PTY_BACKLOG_CHARS);
      } else if (!session.rawPtyBacklog || session.rawPtyBacklog.length === 0) {
        session.rawPtyBacklog = session.ptyBacklog;
      }
      if (session.terminalSequence === undefined) {
        session.terminalSequence = 0;
      }
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to restore terminal backlog for ${session.sessionId}:`,
        error
      );
    }
  }

  /**
   * Clear backlog from memory when not being viewed (lazy loading architecture).
   * Flushes to disk first, then clears from memory to reduce memory usage for background terminals.
   */
  private async clearUnwatchedBacklogs(): Promise<void> {
    for (const session of this.sessions.values()) {
      const hasSubscribers = session.streamSubscribers && session.streamSubscribers.size > 0;

      // Only clear if not being watched and has significant backlog
      if (!hasSubscribers && session.ptyBacklog && session.ptyBacklog.length > 10000) {
        try {
          // Flush to disk first
          await this.flushSessionBacklog(session);

          // Clear from memory
          session.ptyBacklog = '';

          console.log(
            `🧹 [TerminalService] Cleared unwatched backlog for terminal ${session.terminalId} (session ${session.sessionId})`
          );
        } catch (error) {
          console.warn(
            `⚠️ [TerminalService] Failed to clear unwatched backlog for ${session.terminalId}:`,
            error
          );
        }
      }
    }
  }

  private async restoreCommandHistory(session: TerminalSession): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );

      // Try to restore from command-history (new key name)
      let commandHistory = await this.storageManager.get<CommandHistoryEntry[]>(
        baseKey,
        'command-history'
      );

      // If not found, try old key name for backwards compatibility
      if (!commandHistory) {
        commandHistory = await this.storageManager.get<CommandHistoryEntry[]>(
          baseKey,
          'commandHistory'
        );
      }

      if (commandHistory && Array.isArray(commandHistory)) {
        session.commandHistory = commandHistory;
        verboseLog(
          `✅ [TerminalService] Restored ${commandHistory.length} command history entries for ${session.terminalId}`
        );
        session.activeCommandEntryId = undefined;
        session.streamParser.setLastCommand(undefined);
      }
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to restore command history for ${session.sessionId}:`,
        error
      );
    }
  }

  private async restoreEventHistory(session: TerminalSession): Promise<void> {
    if (session.privacyMode === 'private') {
      session.eventHistory = [];
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
      const storedEvents = await this.storageManager.get<TerminalEvent[]>(baseKey, 'event-history');
      if (Array.isArray(storedEvents)) {
        session.eventHistory = storedEvents;
      } else {
        session.eventHistory = [];
      }
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to restore terminal event history for ${session.sessionId}:`,
        error
      );
      session.eventHistory = [];
    }
  }

  private appendToBacklog(
    session: TerminalSession,
    chunk: string,
    alreadyNormalized = false
  ): number | null {
    const normalized = alreadyNormalized ? chunk : this.normalizeTerminalChunk(chunk);
    if (!normalized) {
      return null;
    }
    const existingBacklog = session.ptyBacklog ?? '';
    const combined =
      existingBacklog && existingBacklog.length > 0 ? existingBacklog + normalized : normalized;
    session.ptyBacklog =
      combined.length > TerminalService.MAX_PTY_BACKLOG_CHARS
        ? combined.slice(-TerminalService.MAX_PTY_BACKLOG_CHARS)
        : combined;
    this.scheduleBacklogPersist(session);
    session.terminalSequence = (session.terminalSequence ?? 0) + 1;
    return session.terminalSequence;
  }

  private appendRawBacklog(session: TerminalSession, chunk: string): void {
    if (!chunk) {
      return;
    }
    const existingRawBacklog = session.rawPtyBacklog ?? '';
    const combined =
      existingRawBacklog && existingRawBacklog.length > 0 ? existingRawBacklog + chunk : chunk;
    session.rawPtyBacklog =
      combined.length > TerminalService.MAX_RAW_PTY_BACKLOG_CHARS
        ? combined.slice(-TerminalService.MAX_RAW_PTY_BACKLOG_CHARS)
        : combined;
  }

  private broadcastToSubscribers(
    session: TerminalSession,
    chunk: string,
    alreadyNormalized = false,
    sequenceOverride?: number | null,
    rawChunk?: string
  ) {
    const normalized = alreadyNormalized ? chunk : this.normalizeTerminalChunk(chunk);
    if (!normalized) {
      return;
    }
    if (!session.streamSubscribers) {
      void this.handleLiveStreamChunk(session, normalized, rawChunk);
      return;
    }

    const payloadSequence =
      typeof sequenceOverride === 'number' ? sequenceOverride : (session.terminalSequence ?? 0);

    const payload: TerminalStreamChunkPayload = {
      chunk: normalized,
      sequence: payloadSequence,
    };

    for (const [, handler] of session.streamSubscribers) {
      try {
        handler(payload);
      } catch (error) {
        console.warn('⚠️ [TerminalService] Stream subscriber error:', error);
      }
    }
    void this.handleLiveStreamChunk(session, normalized, rawChunk);
  }

  private notifyRawStreamSubscribers(terminalId: string, chunk: string): void {
    if (!chunk) {
      return;
    }
    const session = this.sessions.get(terminalId);
    if (session) {
      this.appendRawBacklog(session, chunk);
    }

    const subscribers = this.rawStreamSubscribers.get(terminalId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }
    for (const handler of subscribers) {
      try {
        handler(chunk);
      } catch (error) {
        console.warn('⚠️ [TerminalService] Raw stream subscriber error:', error);
      }
    }
  }

  private async processTerminalChunk(
    session: TerminalSession,
    chunk: string,
    commandId?: string
  ): Promise<void> {
    if (!chunk) {
      return;
    }
    const events = session.streamParser.processChunk(
      chunk,
      commandId ?? session.activeCommandEntryId
    );
    if (!events.length) {
      return;
    }
    await this.recordTerminalEvents(session, events);
  }

  private async recordTerminalEvents(
    session: TerminalSession,
    events: TerminalEvent[]
  ): Promise<void> {
    if (!events.length) {
      return;
    }

    for (const event of events) {
      session.eventHistory.push(event);

      switch (event.type) {
        case 'command_output':
          if (event.commandId && event.text.trim().length > 0) {
            await this.appendOutputToCommandEntry(session, event.commandId, event.text, event.raw);
          }
          break;
        case 'prompt':
          session.activeCommandEntryId = undefined;
          session.streamParser.setLastCommand(undefined);
          break;
        default:
          break;
      }
    }

    const excess = session.eventHistory.length - TerminalService.MAX_EVENT_HISTORY;
    if (excess > 0) {
      session.eventHistory.splice(0, excess);
    }

    if (session.privacyMode === 'private') {
      return;
    }

    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.terminalId
      );
      await this.storageManager.put(baseKey, 'event-history', session.eventHistory);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to persist terminal events:`, error);
    }
  }

  private async appendOutputToCommandEntry(
    session: TerminalSession,
    commandId: string,
    text: string,
    raw?: string
  ): Promise<void> {
    if (!session.commandHistory.length) {
      return;
    }

    const entry = session.commandHistory.find(historyEntry => historyEntry.id === commandId);
    if (!entry) {
      return;
    }

    const normalized = text.replace(/\r/g, '');
    const existing = entry.output ?? '';
    const needsSeparator =
      existing.length > 0 && !existing.endsWith('\n') && !normalized.startsWith('\n');

    entry.output = needsSeparator ? `${existing}\n${normalized}` : `${existing}${normalized}`;
    entry.rawOutput = (entry.rawOutput || '') + (raw ?? text);

    if (entry.output.length > TerminalService.MAX_PTY_BACKLOG_CHARS) {
      entry.output = entry.output.slice(-TerminalService.MAX_PTY_BACKLOG_CHARS);
    }
    if (entry.rawOutput.length > TerminalService.MAX_PTY_BACKLOG_CHARS) {
      entry.rawOutput = entry.rawOutput.slice(-TerminalService.MAX_PTY_BACKLOG_CHARS);
    }

    if (session.privacyMode === 'private') {
      return;
    }

    await this.saveTerminalBufferEntry(session, entry);
  }

  private async recordCommandInputEvent(
    session: TerminalSession,
    entry: CommandHistoryEntry,
    rawInput: string
  ): Promise<void> {
    const normalized = stripControlSequences(stripBackspaces(rawInput.replace(/\r/g, '\n'))).trim();

    if (!normalized) {
      return;
    }

    const primaryCommand = normalized.split('\n')[0] ?? normalized;
    session.streamParser.setLastCommand(primaryCommand);

    const event: TerminalEvent = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      type: 'command_input',
      text: normalized,
      raw: rawInput,
      commandId: entry.id,
    };

    await this.recordTerminalEvents(session, [event]);
  }

  private getTerminalStreamContext(
    session: TerminalSession
  ): { agentId: string; sessionId: string; streamId: string; streamName: string } | null {
    const agentId = session.agentId?.trim();
    const sessionId = session.sessionId?.trim();
    if (!agentId || !sessionId) {
      return null;
    }

    const terminalKey =
      (session.terminalId && session.terminalId.trim().length > 0
        ? session.terminalId.trim()
        : sessionId) ?? sessionId;
    const streamId = this.resolveCachedStreamId(session, terminalKey);
    const streamName = this.ensureTerminalDisplayName(session);

    return { agentId, sessionId, streamId, streamName };
  }

  private resolveCachedStreamId(session: TerminalSession, terminalKey: string): string {
    const normalizedKey = terminalKey.trim();
    if (
      session.streamContextCache &&
      session.streamContextCache.terminalKey === normalizedKey &&
      session.streamContextCache.streamId
    ) {
      return session.streamContextCache.streamId;
    }

    const streamId = StreamSnapshotService.sanitizeStreamId(normalizedKey);
    session.streamContextCache = {
      streamId,
      terminalKey: normalizedKey,
    };
    return streamId;
  }

  private buildTerminalBacklogPath(agentId: string, sessionId: string, streamId: string): string {
    return `/session-assets/${agentId}/${sessionId}/terminal-assets/${streamId}.ansi`;
  }

  private async publishTerminalEvent(
    session: TerminalSession,
    event: Pick<LiveStreamEvent, 'type' | 'frame' | 'timestamp' | 'metadata'> & {
      streamName?: string;
    }
  ): Promise<void> {
    const context = this.getTerminalStreamContext(session);
    if (!context) {
      return;
    }

    const metadata: Record<string, unknown> = {
      ...(event.metadata ?? {}),
    };

    if (session.terminalSequence !== undefined) {
      metadata.terminalSequence = session.terminalSequence;
    }
    if (context.agentId && context.sessionId) {
      metadata.terminalBacklogPath = this.buildTerminalBacklogPath(
        context.agentId,
        context.sessionId,
        context.streamId
      );
    }

    const payload: LiveStreamEvent = {
      type: event.type,
      streamId: context.streamId,
      streamName: event.streamName ?? context.streamName,
      frame: event.frame,
      timestamp: event.timestamp ?? Date.now(),
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    };

    // Debug logging to detect duplicate publications
    if (event.type === 'terminal' && event.frame) {
      // const framePreview =
      //   event.frame.length > 50 ? event.frame.substring(0, 50) + '...' : event.frame;
      // console.log(
      //   `[TerminalService] Publishing terminal for ${context.streamId}: ${JSON.stringify(framePreview)}`
      // );
    }

    await this.liveStreamControllerService.publishEvent(
      context.agentId,
      context.sessionId,
      payload
    );
  }

  private async handleLiveStreamChunk(
    session: TerminalSession,
    chunk: string,
    rawChunk?: string
  ): Promise<void> {
    if (!chunk || chunk.length === 0) {
      return;
    }

    if (VERBOSE_PROVIDER_LOGS) {
      const chunkPreview = chunk.length > 80 ? `${chunk.substring(0, 80)}…` : chunk;
      verboseLog(
        `[TerminalService] Broadcasting chunk for ${session.terminalId}: ${JSON.stringify(chunkPreview)}`
      );
    }

    const context = this.getTerminalStreamContext(session);
    if (!context) {
      return;
    }

    const isFirstChunk = !this.activeTerminalStreams.has(context.streamId);
    if (isFirstChunk) {
      this.activeTerminalStreams.add(context.streamId);

      // Persist the numbered terminal title to state.json so it survives app restarts
      if (context.agentId && context.sessionId) {
        await this.liveStreamControllerService.persistStreamSnapshot({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId: context.streamId,
          streamType: 'terminal',
          snapshot: {
            title: context.streamName, // This is the numbered title like "Terminal #1"
            status: 'running',
            updatedAt: Date.now(),
            media: {
              kind: 'text',
              text: chunk,
              label: context.streamName,
              format: 'ansi',
              metadata: {
                isTerminalStream: true,
                streamSubtype: 'terminal_log',
                terminalSessionId: session.terminalId,
                terminalStreamId: context.streamId,
              },
            },
          },
        });
      }
    }

    const terminalId = session.terminalId;

    // Accumulate chunks in buffer instead of immediately publishing
    const currentBuffer = this.streamChunkBuffers.get(terminalId) || '';
    this.streamChunkBuffers.set(terminalId, currentBuffer + chunk);

    const currentRawBuffer = this.rawStreamBuffers.get(terminalId) || '';
    this.rawStreamBuffers.set(terminalId, currentRawBuffer + (rawChunk ?? chunk));

    // Set up flush timer if not already scheduled
    if (!this.streamFlushTimers.has(terminalId)) {
      const flushTimer = setTimeout(() => {
        void this.flushStreamBuffer(session);
      }, TerminalService.STREAM_FLUSH_INTERVAL_MS);
      this.streamFlushTimers.set(terminalId, flushTimer);
    }
  }

  private async flushStreamBuffer(session: TerminalSession): Promise<void> {
    const terminalId = session.terminalId;
    const context = this.getTerminalStreamContext(session);
    if (!context) {
      this.streamChunkBuffers.delete(terminalId);
      this.streamFlushTimers.delete(terminalId);
      return;
    }

    const bufferedChunk = this.streamChunkBuffers.get(terminalId);
    if (!bufferedChunk || bufferedChunk.length === 0) {
      this.streamFlushTimers.delete(terminalId);
      return;
    }

    // Clear buffer and timer
    this.streamChunkBuffers.delete(terminalId);
    this.streamFlushTimers.delete(terminalId);
    const rawBuffer = this.rawStreamBuffers.get(terminalId) || '';
    this.rawStreamBuffers.delete(terminalId);

    // Publish batched chunk
    await this.publishTerminalEvent(session, {
      type: 'terminal',
      frame: bufferedChunk,
      streamName: context.streamName,
      timestamp: Date.now(),
      metadata:
        rawBuffer && rawBuffer.length > 0
          ? {
              rawFrameEncoding: 'base64',
              rawFrame: Buffer.from(rawBuffer, 'utf8').toString('base64'),
            }
          : undefined,
    });
  }

  private normalizeTerminalChunk(chunk: string): string {
    if (!chunk) {
      return '';
    }

    // Replace CRLF with LF, otherwise leave the chunk untouched so TUIs can manage
    // their own escape sequences without interference.
    return chunk.replace(/\r\n/g, '\n');
  }

  private async handleTerminalStop(session: TerminalSession, frame: string): Promise<void> {
    const context = this.getTerminalStreamContext(session);
    if (!context) {
      return;
    }

    const terminalId = session.terminalId;

    // Flush any remaining buffered chunks before stopping
    const bufferedChunk = this.streamChunkBuffers.get(terminalId);
    if (bufferedChunk && bufferedChunk.length > 0) {
      const rawBuffer = this.rawStreamBuffers.get(terminalId) || '';
      await this.publishTerminalEvent(session, {
        type: 'terminal',
        frame: bufferedChunk,
        streamName: context.streamName,
        timestamp: Date.now(),
        metadata:
          rawBuffer && rawBuffer.length > 0
            ? {
                rawFrameEncoding: 'base64',
                rawFrame: Buffer.from(rawBuffer, 'utf8').toString('base64'),
              }
            : undefined,
      });
    }

    // Clean up buffers and timers
    const timer = this.streamFlushTimers.get(terminalId);
    if (timer) {
      clearTimeout(timer);
    }
    this.streamChunkBuffers.delete(terminalId);
    this.rawStreamBuffers.delete(terminalId);
    this.streamFlushTimers.delete(terminalId);
    this.activeTerminalStreams.delete(context.streamId);

    // Persist the final state as "ended" while keeping the numbered title
    if (context.agentId && context.sessionId) {
      void this.liveStreamControllerService.persistStreamSnapshot({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId: context.streamId,
        streamType: 'terminal',
        snapshot: {
          title: context.streamName,
          status: 'ended',
          updatedAt: Date.now(),
        },
      });
    }

    await this.publishTerminalEvent(session, {
      type: 'terminal',
      frame,
      streamName: context.streamName,
      timestamp: Date.now(),
    });
  }

  getTerminalBacklog(terminalId: string): string {
    const session = this.sessions.get(terminalId);
    if (!session) {
      return '';
    }
    return this.stripExitMarkers(session.ptyBacklog || '');
  }

  /**
   * Returns the latest in-memory backlog for persistence workflows.
   * Skips private terminals so we don't leak their output to disk.
   */
  getLiveTerminalBacklogForPersistence(terminalId: string): string | null {
    if (!terminalId) {
      return null;
    }
    const normalizedId = this.normalizeTerminalId(terminalId);
    const session =
      this.sessions.get(normalizedId) ??
      (normalizedId !== terminalId ? this.sessions.get(terminalId) : undefined);
    if (!session || session.privacyMode === 'private') {
      return null;
    }
    const backlog = this.stripExitMarkers(session.rawPtyBacklog ?? session.ptyBacklog ?? '');
    return backlog && backlog.length > 0 ? backlog : null;
  }

  hasLiveSession(terminalId: string): boolean {
    const session = this.sessions.get(terminalId);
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
      `⚠️ [TerminalService] Session ${terminalId} marked active but has no live PTY/process/container`
    );
    session.isActive = false;
    return false;
  }

  private async resolveAgentIdForTerminal(
    terminalId: string,
    sessionId: string,
    providedAgentId?: string
  ): Promise<string | undefined> {
    if (providedAgentId && providedAgentId.trim().length > 0) {
      return providedAgentId.trim();
    }

    const activeSession = this.sessions.get(terminalId);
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

        const storageNamespace = `agents/${agentId}/sessions/${sessionId}/terminals/${terminalId}/terminal`;
        const metadata = await this.storageManager.get(storageNamespace, 'metadata');
        if (metadata) {
          return agentId;
        }
      }
    } catch (error) {
      console.warn(
        '⚠️ [TerminalService] Failed to resolve agent id for terminal:',
        terminalId,
        error
      );
    }

    return undefined;
  }

  private async buildCommandHistoryBacklog(baseKey: string): Promise<string> {
    try {
      const entries = await this.storageManager.list(`${baseKey}/terminalBuffer`);
      if (!entries.length) {
        const commandHistory =
          (await this.storageManager.get<CommandHistoryEntry[]>(baseKey, 'command-history')) ?? [];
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

      return records
        .map(entry => {
          const command = entry.command ?? '';
          const normalizedCommand =
            command.endsWith('\n') || command.length === 0 ? command : `${command}\n`;
          const output = entry.output ?? '';
          return `${normalizedCommand}${output}`;
        })
        .join('');
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to rebuild backlog for ${baseKey}:`, error);
      return '';
    }
  }

  private async loadPersistedTerminalHistory(
    agentId: string,
    sessionId: string,
    terminalId: string
  ): Promise<{ content: string; sequence: number; updatedAt?: string; rawContentBase64?: string }> {
    const baseKey = this.getSessionStorageBase(agentId, sessionId, terminalId);
    try {
      const storedBacklog = await this.storageManager.get<unknown>(baseKey, 'terminalBacklog');
      let content = '';
      let sequence = 0;
      let updatedAt: string | undefined;
      let rawContentBase64: string | undefined;

      if (typeof storedBacklog === 'string' && storedBacklog.length > 0) {
        content = storedBacklog;
      } else if (storedBacklog && typeof storedBacklog === 'object') {
        const backlogRecord = storedBacklog as {
          content?: unknown;
          backlog?: unknown;
          sequence?: unknown;
          updatedAt?: unknown;
          rawContentBase64?: unknown;
        };
        if (typeof backlogRecord.content === 'string' && backlogRecord.content.length > 0) {
          content = backlogRecord.content;
        } else if (typeof backlogRecord.backlog === 'string' && backlogRecord.backlog.length > 0) {
          content = backlogRecord.backlog;
        }
        if (typeof backlogRecord.sequence === 'number' && Number.isFinite(backlogRecord.sequence)) {
          sequence = backlogRecord.sequence;
        }
        if (typeof backlogRecord.updatedAt === 'string') {
          updatedAt = backlogRecord.updatedAt;
        }
        if (
          typeof backlogRecord.rawContentBase64 === 'string' &&
          backlogRecord.rawContentBase64.length > 0
        ) {
          rawContentBase64 = backlogRecord.rawContentBase64;
        }
      }

      if (!content) {
        content = await this.buildCommandHistoryBacklog(baseKey);
      }

      return {
        content: this.stripExitMarkers(content),
        sequence,
        updatedAt,
        rawContentBase64,
      };
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to load persisted backlog for ${terminalId}:`,
        error
      );
      const fallbackContent = await this.buildCommandHistoryBacklog(baseKey);
      return {
        content: this.stripExitMarkers(fallbackContent),
        sequence: 0,
        rawContentBase64: undefined,
      };
    }
  }

  async getTerminalHistoryRecord(
    terminalId: string,
    sessionId?: string,
    agentId?: string
  ): Promise<TerminalHistoryRecord> {
    const activeSession = this.sessions.get(terminalId);
    if (activeSession) {
      const rawValue = activeSession.rawPtyBacklog ?? activeSession.ptyBacklog ?? '';
      const rawContentBase64 =
        rawValue && rawValue.length > 0
          ? Buffer.from(rawValue, 'utf8').toString('base64')
          : undefined;
      return {
        terminalId,
        sessionId: activeSession.sessionId,
        agentId: activeSession.agentId,
        content: this.stripExitMarkers(activeSession.ptyBacklog ?? ''),
        sequence: activeSession.terminalSequence ?? 0,
        updatedAt: activeSession.lastActivity?.toISOString(),
        rawContent: rawContentBase64,
        rawContentEncoding: rawContentBase64 ? 'base64' : undefined,
      };
    }

    const resolvedSessionId = sessionId || this.sessionIdByTerminal.get(terminalId) || terminalId;
    const resolvedAgentId = await this.resolveAgentIdForTerminal(
      terminalId,
      resolvedSessionId,
      agentId
    );

    if (!resolvedAgentId) {
      return {
        terminalId,
        sessionId: resolvedSessionId,
        content: '',
        sequence: 0,
      };
    }

    const persisted = await this.loadPersistedTerminalHistory(
      resolvedAgentId,
      resolvedSessionId,
      terminalId
    );

    return {
      terminalId,
      sessionId: resolvedSessionId,
      agentId: resolvedAgentId,
      content: persisted.content,
      sequence: persisted.sequence,
      updatedAt: persisted.updatedAt,
      rawContent: persisted.rawContentBase64,
      rawContentEncoding: persisted.rawContentBase64 ? 'base64' : undefined,
    };
  }

  async getTerminalBacklogSnapshot(
    terminalId: string,
    sessionId: string,
    agentId?: string
  ): Promise<string> {
    // Normalize to raw format (terminal-uuid) in case sanitized format (terminal_uuid) was passed
    const normalizedTerminalId = this.normalizeTerminalId(terminalId);

    if (normalizedTerminalId !== terminalId) {
      verboseLog(
        `🔄 [TerminalService] Normalized terminal ID: ${terminalId} → ${normalizedTerminalId}`
      );
    }

    const record = await this.getTerminalHistoryRecord(normalizedTerminalId, sessionId, agentId);
    let resolvedContent = record.content;
    if (
      record.rawContent &&
      record.rawContentEncoding === 'base64' &&
      typeof record.rawContent === 'string'
    ) {
      try {
        resolvedContent = Buffer.from(record.rawContent, 'base64').toString('utf8');
      } catch (error) {
        console.warn(
          `⚠️ [TerminalService] Failed to decode raw backlog snapshot for ${normalizedTerminalId}:`,
          error
        );
      }
    }
    verboseLog(`🔍 [TerminalService] getTerminalBacklogSnapshot for ${normalizedTerminalId}:`, {
      contentLength: resolvedContent?.length ?? 0,
      hasContent: Boolean(resolvedContent && resolvedContent.trim().length > 0),
      sequence: record.sequence,
    });
    return resolvedContent;
  }

  addStreamSubscriber(
    terminalId: string,
    sessionId: string | undefined,
    handler: (payload: TerminalStreamChunkPayload) => void,
    options: { replayBacklog?: boolean } = {}
  ): () => void {
    const session = this.sessions.get(terminalId);
    const shouldReplayBacklog = options.replayBacklog !== false;

    if (!session) {
      // Session is no longer active – replay saved backlog to the subscriber.
      if (shouldReplayBacklog) {
        this.getTerminalHistoryRecord(terminalId, sessionId ?? terminalId)
          .then(record => {
            if (record.content && record.content.length > 0) {
              handler({
                chunk: record.content,
                sequence: record.sequence ?? 0,
              });
            }
          })
          .catch(error => {
            console.warn(`⚠️ [TerminalService] Failed to load backlog for ${terminalId}:`, error);
          });
      }
      return () => {};
    }

    if (!session.streamSubscribers) {
      session.streamSubscribers = new Map();
    }

    const subscriberId = `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    session.streamSubscribers.set(subscriberId, handler);

    // Immediately replay backlog to new subscribers so history is restored on reopen.
    if (shouldReplayBacklog) {
      const backlog = this.stripExitMarkers(session.ptyBacklog ?? '');
      if (backlog.length > 0) {
        handler({
          chunk: backlog,
          sequence: session.terminalSequence ?? 0,
        });
      }
    }

    // Ensure PTY is initialized for live updates, but don't throw if unavailable.
    try {
      this.ensurePty(session);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] PTY unavailable for session ${terminalId}:`, error);
    }

    return () => {
      session.streamSubscribers?.delete(subscriberId);
    };
  }

  addRawStreamSubscriber(
    terminalId: string,
    handler: (chunk: string) => void,
    options: { replayBacklog?: boolean } = {}
  ): () => void {
    const shouldReplayBacklog = options.replayBacklog !== false;
    const session = this.sessions.get(terminalId);

    if (!session) {
      return () => {};
    }

    let subscribers = this.rawStreamSubscribers.get(terminalId);
    if (!subscribers) {
      subscribers = new Set();
      this.rawStreamSubscribers.set(terminalId, subscribers);
    }
    subscribers.add(handler);

    if (shouldReplayBacklog) {
      const backlog = session.rawPtyBacklog ?? session.ptyBacklog ?? '';
      if (backlog.length > 0) {
        handler(backlog);
      }
    }

    return () => {
      const existingSet = this.rawStreamSubscribers.get(terminalId);
      if (!existingSet) {
        return;
      }
      existingSet.delete(handler);
      if (existingSet.size === 0) {
        this.rawStreamSubscribers.delete(terminalId);
      }
    };
  }

  private resolveActiveTerminalSession(terminalOrSessionId: string): {
    session: TerminalSession | undefined;
    terminalId: string;
  } {
    let terminalId = terminalOrSessionId;
    let session = this.sessions.get(terminalId);

    if (!session) {
      const latestForSession = this.latestTerminalBySession.get(terminalOrSessionId);
      if (latestForSession) {
        terminalId = latestForSession;
        session = this.sessions.get(terminalId);
      }
    }

    if (!session) {
      const owningSessionId = this.sessionIdByTerminal.get(terminalOrSessionId);
      if (owningSessionId) {
        const fallbackTerminalId = this.latestTerminalBySession.get(owningSessionId);
        if (fallbackTerminalId) {
          terminalId = fallbackTerminalId;
          session = this.sessions.get(terminalId);
        }
      }
    }

    if (!session && terminalOrSessionId.includes(':')) {
      const [baseId] = terminalOrSessionId.split(':');
      if (baseId && baseId.length > 0) {
        const latestForSession = this.latestTerminalBySession.get(baseId);
        if (latestForSession) {
          terminalId = latestForSession;
          session = this.sessions.get(terminalId);
        }
        if (!session) {
          const owningSessionId = this.sessionIdByTerminal.get(baseId);
          if (owningSessionId) {
            const fallbackTerminalId = this.latestTerminalBySession.get(owningSessionId);
            if (fallbackTerminalId) {
              terminalId = fallbackTerminalId;
              session = this.sessions.get(terminalId);
            }
          }
        }
      }
    }

    return { session, terminalId };
  }

  writeToTerminal(terminalId: string, data: string): void {
    const { session, terminalId: resolvedId } = this.resolveActiveTerminalSession(terminalId);
    if (!session) {
      throw new Error(`Session ${terminalId} not found`);
    }
    const pty = this.ensurePty(session);
    if (!pty) {
      throw new Error(`Interactive terminal not available for session ${terminalId}`);
    }
    pty.write(data);
    if (resolvedId !== terminalId) {
      this.sessionIdByTerminal.set(terminalId, session.sessionId);
    }
  }

  resizeTerminal(terminalId: string, cols: number, rows: number): void {
    const { session, terminalId: resolvedId } = this.resolveActiveTerminalSession(terminalId);
    if (!session) {
      throw new Error(`Session ${terminalId} not found`);
    }
    const pty = session.pty;
    if (!pty) {
      return;
    }
    try {
      pty.resize(cols, rows);
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to resize PTY for ${resolvedId} to ${cols}x${rows}:`,
        error
      );
    }
    if (resolvedId !== terminalId) {
      this.sessionIdByTerminal.set(terminalId, session.sessionId);
    }
  }

  async saveTerminalSnapshot(
    session: TerminalSession,
    snapshotId: string,
    snapshot: Record<string, any>
  ): Promise<void> {
    const baseKey = this.getSessionStorageBase(
      session.agentId,
      session.sessionId,
      session.terminalId
    );
    await this.storageManager.put(`${baseKey}/snapshots`, snapshotId, snapshot);
  }
  private registerTerminalForSession(session: TerminalSession, sessionId: string): void {
    const resolvedSessionId = sessionId.trim();
    if (session.sessionId !== resolvedSessionId) {
      this.unregisterTerminalForSession(session);
      session.sessionId = resolvedSessionId;
    }

    let terminals = this.terminalsBySession.get(resolvedSessionId);
    if (!terminals) {
      terminals = new Set();
      this.terminalsBySession.set(resolvedSessionId, terminals);
    }
    terminals.add(session.terminalId);
    this.latestTerminalBySession.set(resolvedSessionId, session.terminalId);
    this.sessionIdByTerminal.set(session.terminalId, resolvedSessionId);
    this.refreshTerminalDisplayNames(resolvedSessionId);
  }

  private ensureTerminalDisplayName(session: TerminalSession): string {
    const sessionId = session.sessionId?.trim();
    if (!sessionId) {
      return 'Terminal';
    }

    const cached = this.terminalDisplayNames.get(session.terminalId);
    if (cached) {
      return cached;
    }

    let terminals = this.terminalsBySession.get(sessionId);
    if (!terminals) {
      terminals = new Set();
      this.terminalsBySession.set(sessionId, terminals);
    }

    if (!terminals.has(session.terminalId)) {
      terminals.add(session.terminalId);
    }

    this.refreshTerminalDisplayNames(sessionId);
    return this.terminalDisplayNames.get(session.terminalId) ?? 'Terminal';
  }

  private unregisterTerminalForSession(session: TerminalSession): void {
    const sessionId = session.sessionId;
    if (!sessionId) {
      return;
    }

    const terminals = this.terminalsBySession.get(sessionId);
    if (!terminals) {
      return;
    }

    terminals.delete(session.terminalId);
    this.terminalDisplayNames.delete(session.terminalId);
    this.sessionIdByTerminal.delete(session.terminalId);

    if (this.latestTerminalBySession.get(sessionId) === session.terminalId) {
      const nextTerminalId = Array.from(terminals.values()).pop();
      if (nextTerminalId) {
        this.latestTerminalBySession.set(sessionId, nextTerminalId);
      } else {
        this.latestTerminalBySession.delete(sessionId);
      }
    }

    if (terminals.size === 0) {
      this.terminalsBySession.delete(sessionId);
      return;
    }

    this.refreshTerminalDisplayNames(sessionId);
  }

  private refreshTerminalDisplayNames(sessionId: string): void {
    const terminals = this.terminalsBySession.get(sessionId);
    if (!terminals) {
      return;
    }

    let index = 1;
    for (const terminalId of terminals.values()) {
      this.terminalDisplayNames.set(terminalId, `Terminal #${index++}`);
    }
  }

  getLatestTerminalId(sessionId: string): string | undefined {
    return this.latestTerminalBySession.get(sessionId);
  }

  getTerminalIds(sessionId: string): string[] {
    return Array.from(this.terminalsBySession.get(sessionId) ?? []);
  }

  /**
   * Gets terminal IDs from persisted storage on disk.
   * This is used during session finalization to find terminals even after they've been
   * unregistered from the in-memory registry.
   */
  getTerminalIdsFromStorage(agentId: string, sessionId: string): string[] {
    try {
      const terminalsPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'terminals'],
        { ensureParent: false }
      );

      if (!existsSync(terminalsPath)) {
        return [];
      }

      return readdirSync(terminalsPath).filter(name => {
        try {
          const terminalPath = path.join(terminalsPath, name);
          return statSync(terminalPath).isDirectory();
        } catch {
          return false;
        }
      });
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to read terminal IDs from storage for session ${sessionId}:`,
        error
      );
      return [];
    }
  }

  getRegisteredSessionIdForTerminal(terminalId: string): string | undefined {
    return this.sessionIdByTerminal.get(terminalId);
  }

  private stripExitMarkers(content: string): string {
    if (!content) {
      return '';
    }

    let cleaned = content;
    const exitPattern = /(?:\r?\n)?\[process exited[^\]]*\](?:\r?\n)?$/i;

    while (exitPattern.test(cleaned)) {
      cleaned = cleaned.replace(exitPattern, '');
    }

    return cleaned;
  }

  /**
   * Restores all persisted terminal sessions from disk on service initialization.
   * Scans storage for terminal metadata files and reconstructs sessions.
   * If PTY is alive, reconnects. Otherwise, marks as inactive for history viewing.
   */
  private async restorePersistedSessions(): Promise<void> {
    try {
      verboseLog('🔄 [TerminalService] Restoring persisted terminal sessions...');

      // Get all agent directories from storage
      const storagePath = this.storageManager.getFullFilePath([], { ensureParent: false });
      const agentsPath = path.join(storagePath, 'agents');

      if (!existsSync(agentsPath)) {
        verboseLog('ℹ️ [TerminalService] No agents directory found, skipping session restoration');
        return;
      }

      let restoredCount = 0;
      let reconnectedCount = 0;

      // Scan all agents/{agentId}/sessions/{sessionId}/terminals/{terminalId}
      const agentDirs = readdirSync(agentsPath);

      for (const agentId of agentDirs) {
        const sessionsPath = path.join(agentsPath, agentId, 'sessions');
        if (!existsSync(sessionsPath)) continue;

        const sessionDirs = readdirSync(sessionsPath);

        for (const sessionId of sessionDirs) {
          const terminalsPath = path.join(sessionsPath, sessionId, 'terminals');
          if (!existsSync(terminalsPath)) continue;

          const terminalDirs = readdirSync(terminalsPath);

          for (const terminalId of terminalDirs) {
            try {
              // Skip if session already exists in memory
              if (this.sessions.has(terminalId)) {
                continue;
              }

              const baseKey = this.getSessionStorageBase(agentId, sessionId, terminalId);

              // Try to load metadata
              const metadata = await this.storageManager.get<any>(baseKey, 'metadata');

              // Reconstruct terminal session
              const createdAt =
                typeof metadata?.createdAt === 'string' ? new Date(metadata.createdAt) : new Date();
              const lastActivity =
                typeof metadata?.lastActivity === 'string'
                  ? new Date(metadata.lastActivity)
                  : new Date();

              const session: TerminalSession = {
                terminalId,
                sessionId,
                agentId,
                commandHistory: [],
                eventHistory: [],
                workingDirectory:
                  typeof metadata?.workingDirectory === 'string'
                    ? metadata.workingDirectory
                    : os.homedir(),
                executionMode:
                  metadata?.executionMode === 'container' ? 'container' : 'unrestricted',
                environmentVariables: {} as Record<string, string>,
                profileId: typeof metadata?.profileId === 'string' ? metadata.profileId : undefined,
                createdAt,
                lastActivity,
                isActive: false, // Will check if PTY is alive
                shell:
                  typeof metadata?.shell === 'string' && metadata.shell.length > 0
                    ? metadata.shell
                    : this.getDefaultShell(),
                headless: metadata?.headless ?? true,
                allowedReadDirectories: Array.isArray(metadata?.allowedReadDirectories)
                  ? metadata.allowedReadDirectories
                  : [],
                allowedWriteDirectories: Array.isArray(metadata?.allowedWriteDirectories)
                  ? metadata.allowedWriteDirectories
                  : [],
                allowedCommands: Array.isArray(metadata?.allowedCommands)
                  ? metadata.allowedCommands
                  : undefined,
                ptyBacklog: '',
                rawPtyBacklog: '',
                pendingOperations: 0,
                backlogPersistTimer: null,
                backlogDirty: false,
                privacyMode:
                  metadata?.privacyMode === 'private'
                    ? 'private'
                    : (metadata?.privacyMode ?? 'standard'),
                activeCommandEntryId: undefined,
                streamParser: new TerminalStreamParser(sessionId, terminalId),
                lastDeliveredEventIndex:
                  typeof metadata?.lastDeliveredEventIndex === 'number'
                    ? metadata.lastDeliveredEventIndex
                    : 0,
                lastDeliveredCommandIndex:
                  typeof metadata?.lastDeliveredCommandIndex === 'number'
                    ? metadata.lastDeliveredCommandIndex
                    : 0,
                lastViewTimestamp:
                  typeof metadata?.lastViewTimestamp === 'string'
                    ? new Date(metadata.lastViewTimestamp)
                    : undefined,
                terminalSequence:
                  typeof metadata?.terminalSequence === 'number' ? metadata.terminalSequence : 0,
              };

              // Restore backlog and command history
              await this.restorePersistedBacklog(session);
              await this.restoreCommandHistory(session);
              await this.restoreEventHistory(session);

              // Check if PTY is still alive
              const isLive = this.hasLiveSession(terminalId);

              if (isLive) {
                // Reconnect to live PTY
                session.isActive = true;
                reconnectedCount++;
                verboseLog(`✅ [TerminalService] Reconnected to live PTY session: ${terminalId}`);
              } else {
                // Mark as inactive - history only
                session.isActive = false;
                verboseLog(`📜 [TerminalService] Restored history-only session: ${terminalId}`);
              }

              this.sessions.set(terminalId, session);
              restoredCount++;
            } catch (err) {
              console.warn(`⚠️ [TerminalService] Failed to restore terminal ${terminalId}:`, err);
            }
          }
        }
      }

      verboseLog(
        `✅ [TerminalService] Restored ${restoredCount} terminal sessions (${reconnectedCount} reconnected, ${restoredCount - reconnectedCount} history-only)`
      );
    } catch (error) {
      console.error('❌ [TerminalService] Failed to restore persisted sessions:', error);
    }
  }
}
