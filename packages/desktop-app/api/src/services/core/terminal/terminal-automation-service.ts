import type { LiveStream, LiveStreamController } from '@aglit-ai/types';
import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import { ChildProcess, exec, execFile, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import {
  existsSync,
  mkdirSync,
  promises as fs,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { PathManager } from '../../../utils/path-manager';
import { buildPathEnv, withWindowsHideExec, withWindowsHideSpawn } from '../../../utils/subprocess';
import { openNativeTerminalWindow } from '../../../utils/open-native-terminal';
import { AgentManagementService } from '../../agent/agent-management-service';
import {
  TerminalEvent,
  TerminalStreamParser,
} from '../../tool/first-party-providers/terminal/terminal-events';
import {
  sanitizeTerminalOutput,
  stripBackspaces,
  stripControlSequences,
} from '../../tool/first-party-providers/terminal/terminal-output-service';
import { ContainerBackendManager, ContainerRuntime, ContainerSession } from '../container-service';
import { FileStorageManager } from '../file-storage-manager';
import { SessionManager } from '../session-manager';
import { WarmSessionManager } from '../warm-session-manager';
import { TerminalSecurityService } from './terminal-security-service';
import { TerminalBacklogService } from './terminal-backlog-service';
import {
  buildShellBootstrapFiles,
  detectTerminalShellKind,
  getBootstrapShellArgs,
  getTerminalClearLineSequence,
} from './terminal-shell-bootstrap';
import { assessTerminalCommandResourceRisk } from './terminal-resource-guard';
import { resolveTerminalSdkModulePath } from './terminal-sdk-module-path';
import type { DesktopAutomationTerminalProvider } from './desktop-automation-terminal-provider';
import type {
  ExternalTerminalWindow,
  TerminalReadResult,
  TerminalTypeResult,
  TerminalSessionInfo,
} from './terminal-provider-interface';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};
const DEFAULT_CONTAINER_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

type PtyProcess = {
  pid?: number;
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
  rawChunk?: string;
}

let cachedNodePty: NodePtyModule | null = null;

const loadNodePty = (): NodePtyModule => {
  if (!cachedNodePty) {
    const runtimeRoot = process.env.AGLIT_RUNTIME_ROOT?.trim();
    const candidates = [
      runtimeRoot ? path.join(runtimeRoot, 'node_modules', 'node-pty') : null,
      process.resourcesPath
        ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'node-pty')
        : null,
      process.resourcesPath
        ? path.join(
            process.resourcesPath,
            'app.asar.unpacked',
            'node_modules',
            'node-pty',
            'lib',
            'index.js'
          )
        : null,
      'node-pty',
    ].filter((candidate): candidate is string => Boolean(candidate));
    const errors: string[] = [];

    for (const candidate of candidates) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        cachedNodePty = require(candidate);
        break;
      } catch (error) {
        errors.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (!cachedNodePty) {
      console.error(
        '❌ [TerminalService] node-pty module not available; interactive terminal startup cannot continue.',
        { errors }
      );
      throw new Error(`node-pty module not available: ${errors.join(' | ')}`);
    }
  }
  return cachedNodePty!;
};

export interface TerminalSecurityOptions {
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedCommands?: string[]; // Use ["*"] for all commands
  workingDirectory?: string;
  windowId?: string;
  /** Stable user-facing label for terminal stream cards and persisted snapshots. */
  displayName?: string;
  sessionId?: string;
  enableNetworking?: boolean;
  environmentVariables?: Record<string, string>;
  executionMode?: 'container' | 'unrestricted';
  containerRuntime?: ContainerRuntime;
  deferPty?: boolean; // File operations need security/path context, not a live shell.
  headless?: boolean; // Legacy flag (ignored; terminals are always headless)
  autoRunCommand?: string; // Command to run automatically when terminal opens
  profileId?: string; // Terminal profile identifier for security enforcement
  portMappings?: PortMapping[];
  networkAccess?: 'proxy' | 'host' | 'none';
  privacyMode?: 'standard' | 'private';
  shell?: string;
  /** When provided with shellArgs, launch directly from this binary without shell fallback. */
  directShellBinary?: string;
  /** Max execution time in ms for executeCommand/executeBasic */
  timeoutMs?: number;
  /** Optional abort signal for cooperative cancellation */
  abortSignal?: AbortSignal;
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
  windowId: string;
  /** Stable user-facing label. Legacy restored sessions may not have one. */
  displayName?: string;
  sessionId: string;
  process?: ChildProcess;
  pty?: PtyProcess;
  /** True after the currently attached PTY has emitted its first non-empty chunk. */
  initialPtyOutputSeen?: boolean;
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
  activeCommandStarted?: boolean;
  activeCommandCreatedAt?: number;
  streamParser: TerminalStreamParser;
  backlogPersistTimer?: NodeJS.Timeout | null;
  backlogDirty?: boolean;
  privacyMode: 'standard' | 'private';
  lastDeliveredEventIndex?: number;
  lastDeliveredCommandIndex?: number;
  /** Whether the terminal is in alternate screen mode (vim, emacs, less, htop, etc.) */
  alternateScreenActive?: boolean;
  /** Terminal title set via OSC escape sequences (e.g., "vim - file.txt", "htop", "man bash") */
  terminalTitle?: string;
  lastViewTimestamp?: Date;
  /** Bounded text from the latest read, reused by unchanged-read previews. */
  lastViewOutput?: string;
  terminalSequence?: number;
  streamContextCache?: {
    streamId: string;
    terminalKey: string;
  };
  lastExitCode?: number;
  lastExitSignal?: number;
}

export interface TerminalHistoryRecord {
  windowId: string;
  sessionId: string;
  agentId?: string;
  content: string;
  totalContentLength?: number;
  contentStartOffset?: number;
  hasOlderContent?: boolean;
  sequence: number;
  updatedAt?: string;
  rawContent?: string;
  rawContentEncoding?: 'base64';
}

interface TerminalHistoryReadOptions {
  tailBytes?: number;
  maxLines?: number;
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
  windowId?: string;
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

  /**
   * Wait until the exact PTY command submitted to a terminal reaches its next prompt.
   * The terminal tool uses this to keep the owning tool execution alive after its
   * initial output snapshot, so deferred completion can resume the agent reliably.
   */
  async waitForCommandCompletion(
    windowId: string,
    commandEntryId: string,
    options?: { abortSignal?: AbortSignal; pollIntervalMs?: number }
  ): Promise<CommandHistoryEntry | undefined> {
    const pollIntervalMs = Math.max(25, options?.pollIntervalMs ?? 100);

    while (true) {
      if (options?.abortSignal?.aborted) {
        const reason = options.abortSignal.reason;
        throw reason instanceof Error ? reason : new Error('Terminal command wait aborted');
      }

      const session = this.sessions.get(windowId);
      const commandEntry = session?.commandHistory.find(entry => entry.id === commandEntryId);
      if (!session || session.activeCommandEntryId !== commandEntryId) {
        return commandEntry;
      }

      await new Promise<void>((resolve, reject) => {
        const abortSignal = options?.abortSignal;
        if (!abortSignal) {
          setTimeout(resolve, pollIntervalMs);
          return;
        }

        const abortHandler = () => {
          clearTimeout(timeout);
          abortSignal.removeEventListener('abort', abortHandler);
          const reason = abortSignal.reason;
          reject(reason instanceof Error ? reason : new Error('Terminal command wait aborted'));
        };
        const timeout = setTimeout(() => {
          abortSignal.removeEventListener('abort', abortHandler);
          resolve();
        }, pollIntervalMs);
        abortSignal.addEventListener('abort', abortHandler, { once: true });
      });
    }
  }
  private storageManager: FileStorageManager;
  private defaultSessionId = 'default';
  private sessionSandboxes: Map<string, string> = new Map(); // sessionId -> sandbox path
  private terminalsBySession: Map<string, Set<string>> = new Map();
  private latestTerminalBySession: Map<string, string> = new Map();
  private sessionIdByTerminal: Map<string, string> = new Map();
  private terminalDisplayNames: Map<string, string> = new Map();
  // Command history constants
  // Backlog/assets remain the auditable terminal surface. Keep these indexes compact:
  // they are rewritten as one JSON document and restored during session hydration.
  private static readonly MAX_COMMAND_HISTORY = 50;
  private static readonly MAX_COMMAND_HISTORY_OUTPUT_CHARS = 64 * 1024;
  private static readonly MAX_EVENT_HISTORY = 800;
  private static readonly MAX_EVENT_FIELD_CHARS = 16_384;
  private static readonly MAX_RAW_PTY_BACKLOG_CHARS = 200000;

  private static readonly SYSTEM_TMP_PATHS: string[] = ['/tmp', '/private/tmp'];
  private static readonly MAX_PTY_BACKLOG_CHARS = 200000;
  private static readonly STREAM_FLUSH_INTERVAL_MS = 50; // Batch chunks for 50ms before flushing
  private static readonly TERMINAL_BACKLOG_SWEEP_INTERVAL_MS = 60 * 1000;
  private static readonly MAX_TIMESTAMPED_BACKLOG_FILES = 20;
  private static readonly MAX_TIMESTAMPED_BACKLOG_AGE_MS = 2 * 24 * 60 * 60 * 1000;
  private static readonly AGLIT_QUERY_MARKER_LINE_PATTERN =
    /^__AGLIT_QUERY_[A-Za-z0-9_]+_(?:START|END)__(?::\d+)?$/;
  private activeTerminalStreams = new Set<string>();
  private streamChunkBuffers = new Map<string, string>(); // windowId -> accumulated chunks
  private streamFlushTimers = new Map<string, NodeJS.Timeout>(); // windowId -> flush timer
  private terminalBacklogSweepByDirectory = new Map<string, number>();
  private rawStreamBuffers = new Map<string, string>();
  private rawStreamSubscribers = new Map<string, Set<(chunk: string) => void>>();
  private nodePtyPrewarmStarted = false;
  private resolvedPodmanExecutable: string | null = null;
  private osaTerminalProvider: DesktopAutomationTerminalProvider | null = null;
  private osaProviderInitialized = false;
  private static readonly DEFAULT_EXEC_TIMEOUT_MS = 60000;

  private compactCommandHistoryEntry(entry: CommandHistoryEntry): CommandHistoryEntry {
    const compactText = (value: string | undefined): string | undefined => {
      if (!value || value.length <= TerminalService.MAX_COMMAND_HISTORY_OUTPUT_CHARS) return value;
      const omitted = value.length - TerminalService.MAX_COMMAND_HISTORY_OUTPUT_CHARS;
      return `[${omitted} earlier characters omitted; full output is stored in the per-command record]\n${value.slice(-TerminalService.MAX_COMMAND_HISTORY_OUTPUT_CHARS)}`;
    };
    entry.output = compactText(entry.output);
    // rawOutput duplicates the sanitized output and is retained only in the
    // per-command audit record written before this compaction step.
    delete entry.rawOutput;
    return entry;
  }

  private compactCommandHistory(session: TerminalSession): void {
    session.commandHistory = session.commandHistory
      .slice(-TerminalService.MAX_COMMAND_HISTORY)
      .map(entry => this.compactCommandHistoryEntry(entry));
  }

  private resolveTimeoutMs(value?: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return TerminalService.DEFAULT_EXEC_TIMEOUT_MS;
    }
    return Math.floor(value);
  }

  private getSessionStorageBase(
    agentId: string | undefined,
    sessionId: string | undefined,
    windowId: string
  ): string {
    const resolvedTerminalId =
      windowId && windowId.trim().length > 0 ? windowId.trim() : this.defaultSessionId;
    const resolvedSessionId =
      sessionId && sessionId.trim().length > 0 ? sessionId.trim() : resolvedTerminalId;
    return `sessions/${resolvedSessionId}/terminals/${resolvedTerminalId}/terminal`;
  }

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('ContainerBackendManager') private containerManager: ContainerBackendManager,
    @inject('WarmSessionManager') private warmSessionManager: WarmSessionManager,
    @inject('LiveStreamControllerService')
    private readonly liveStreamControllerService: LiveStreamController,
    @inject('TerminalSecurityService') private securityService: TerminalSecurityService,
    @inject('TerminalBacklogService') private backlogService: TerminalBacklogService
  ) {
    this.storageManager = storageManager;
    console.log(
      '🔧 [TerminalService] Initialized with StorageManager integration and session support'
    );

    // Historical terminal state is intentionally lazy. A previous implementation scanned every
    // session and parsed every terminal backlog/history at startup, even though process-local PTYs
    // cannot survive a runtime generation restart. On long-lived devices that meant hundreds of
    // multi-megabyte JSON reads and gigabytes of transient heap before any task ran. Targeted
    // getOrCreateSession calls restore the requested terminal on demand, while
    // getTerminalIdsFromStorage provides metadata-only discovery for history views.

    this.prewarmNodePtyModule();
    this.idleTerminalTimer = setInterval(() => {
      void this.releaseIdleTerminals().catch(error => {
        console.warn('[TerminalService] Idle terminal cleanup failed:', error);
      });
    }, 60_000);
    this.idleTerminalTimer.unref();
  }

  private idleTerminalTimer?: NodeJS.Timeout;
  private idleTerminalCleanupRunning = false;

  private async readProcessParents(): Promise<Set<number>> {
    return new Promise((resolve, reject) => {
      execFile(
        '/bin/ps',
        ['-axo', 'ppid='],
        { timeout: 2000, maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          if (error) return reject(error);
          resolve(new Set(stdout.trim().split(/\s+/).map(Number)));
        }
      );
    });
  }

  /** Release only owned, unobserved idle shells; never a shell with background/foreground jobs. */
  private async releaseIdleTerminals(): Promise<void> {
    if (process.platform === 'win32' || this.idleTerminalCleanupRunning) return;
    const cutoff = Date.now() - 30 * 60_000;
    const idle = (session: TerminalSession): boolean =>
      session.executionMode === 'unrestricted' &&
      Boolean(session.pty?.pid) &&
      session.pendingOperations === 0 &&
      !session.alternateScreenActive &&
      !session.streamSubscribers?.size &&
      session.lastActivity.getTime() < cutoff &&
      (!session.lastViewTimestamp || session.lastViewTimestamp.getTime() < cutoff);
    const candidates = [...this.sessions.values()].filter(idle);
    if (!candidates.length) return;
    this.idleTerminalCleanupRunning = true;
    try {
      const parents = await this.readProcessParents();
      for (const session of candidates) {
        // Recheck after the asynchronous process snapshot: a tool may have reused this shell.
        if (
          this.sessions.get(session.windowId) !== session ||
          !idle(session) ||
          parents.has(session.pty!.pid!)
        )
          continue;
        await this.closeTerminal(session.windowId);
      }
    } finally {
      this.idleTerminalCleanupRunning = false;
    }
  }

  /**
   * Write terminal backlog content to an asset file and return the session-assets path.
   * Returns undefined if the content is empty or write fails.
   */
  private writeTerminalBacklogAsset(
    agentId: string,
    sessionId: string,
    streamId: string,
    content: string
  ): string | undefined {
    if (!content || content.length === 0) {
      return undefined;
    }

    try {
      const backlogFilename = `${streamId}.ansi`;
      const backlogPath = this.storageManager.getFullFilePath(
        ['sessions', sessionId, 'terminal-assets', backlogFilename],
        { ensureParent: true }
      );
      const terminalAssetsDir = path.dirname(backlogPath);

      // Write content to file synchronously
      const fsSync = require('fs');
      fsSync.writeFileSync(backlogPath, content, 'utf-8');
      this.maybePruneLegacyTimestampedBacklogFiles(terminalAssetsDir, streamId);

      // Return the session-assets URI path
      return `/session-assets/sessions/${sessionId}/terminal-assets/${backlogFilename}`;
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to write terminal backlog asset for ${streamId}:`,
        error
      );
      return undefined;
    }
  }

  private maybePruneLegacyTimestampedBacklogFiles(directory: string, streamId: string): void {
    const now = Date.now();
    const key = `${directory}:${streamId}`;
    const lastSweep = this.terminalBacklogSweepByDirectory.get(key) ?? 0;
    if (now - lastSweep < TerminalService.TERMINAL_BACKLOG_SWEEP_INTERVAL_MS) {
      return;
    }
    this.terminalBacklogSweepByDirectory.set(key, now);
    this.pruneLegacyTimestampedBacklogFiles(directory, streamId, now);
  }

  private pruneLegacyTimestampedBacklogFiles(
    directory: string,
    streamId: string,
    now: number
  ): void {
    try {
      const entries = readdirSync(directory, { withFileTypes: true });
      const prefix = `${streamId}-`;
      const candidates: Array<{ filePath: string; mtimeMs: number }> = [];

      for (const entry of entries) {
        if (!entry.isFile()) {
          continue;
        }
        if (!entry.name.startsWith(prefix) || !entry.name.endsWith('.ansi')) {
          continue;
        }

        const filePath = path.join(directory, entry.name);
        try {
          const stats = statSync(filePath);
          if (now - stats.mtimeMs > TerminalService.MAX_TIMESTAMPED_BACKLOG_AGE_MS) {
            const fsSync = require('fs');
            fsSync.unlinkSync(filePath);
            continue;
          }
          candidates.push({ filePath, mtimeMs: stats.mtimeMs });
        } catch {
          // Ignore races with concurrent cleanup.
        }
      }

      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const toDelete = candidates.slice(TerminalService.MAX_TIMESTAMPED_BACKLOG_FILES);
      for (const candidate of toDelete) {
        try {
          const fsSync = require('fs');
          fsSync.unlinkSync(candidate.filePath);
        } catch {
          // Ignore races with concurrent cleanup.
        }
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        console.warn(
          `⚠️ [TerminalService] Failed to prune legacy terminal backlog files in ${directory}:`,
          error
        );
      }
    }
  }

  private runtimeEmoji(runtime: ContainerRuntime | undefined): string {
    if (runtime === 'docker') {
      return '🐋';
    }
    return '🫙';
  }

  private normalizePath(target: string, base?: string): string {
    return this.securityService.normalizePath(target, base);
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
      path.join(PathManager.getUserDataPath(), 'tools', sessionId)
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

    const hasExplicitReadRestrictions =
      Array.isArray(requestedRead) && requestedRead.length > 0 && !requestedRead.includes('*');
    const hasExplicitWriteRestrictions =
      Array.isArray(requestedWrite) && requestedWrite.length > 0 && !requestedWrite.includes('*');
    const hasExplicitRestrictions = hasExplicitReadRestrictions || hasExplicitWriteRestrictions;

    // Baseline access is only auto-added when no explicit directory restrictions are provided.
    // Explicit profile allowlists should remain authoritative.
    if (!hasExplicitRestrictions) {
      pushToSet(readSet, workingDirectory);
      pushToSet(writeSet, workingDirectory);
      pushToSet(readSet, agentSessionPath);
      pushToSet(writeSet, agentSessionPath);
    }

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

    const disablePrewarm = ['1', 'true', 'yes'].includes(
      String(process.env.AGLIT_DISABLE_NODE_PTY_PREWARM || '')
        .trim()
        .toLowerCase()
    );
    if (disablePrewarm) {
      console.log('🧊 [TerminalService] node-pty prewarm disabled via env');
      return;
    }

    const rawDelay = String(process.env.AGLIT_NODE_PTY_PREWARM_DELAY_MS || '').trim();
    const parsedDelay = rawDelay ? Number(rawDelay) : 0;
    const delayMs = Number.isFinite(parsedDelay) ? Math.max(0, parsedDelay) : 0;

    setTimeout(() => {
      try {
        loadNodePty();
        console.log('🔥 [TerminalService] Preloaded node-pty module for faster terminal startup');
      } catch (error) {
        console.warn('⚠️ [TerminalService] Failed to preload node-pty module:', error);
      }
    }, delayMs);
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
    return this.securityService.isPathWithinAllowed(target, allowedDirectories);
  }

  private extractCandidatePaths(command: string): string[] {
    return this.securityService.extractCandidatePaths(command);
  }

  private looksLikePath(value: string): boolean {
    return this.securityService.looksLikePath(value);
  }

  private validateCommandPaths(command: string, session: TerminalSession): void {
    const allowedDirectories = this.getCombinedDirectories(session);
    this.securityService.validateCommandPaths(
      command,
      session.workingDirectory,
      allowedDirectories
    );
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

  private assertCommandResourceSafe(command: string): void {
    const risk = assessTerminalCommandResourceRisk(command);
    if (risk.blocked) {
      throw new Error(risk.reason || 'Command blocked by terminal resource guard.');
    }
  }

  private async wrapCommandInSandbox(command: string, _session: TerminalSession): Promise<string> {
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

    return this.executeWithStreaming(commandToRun, session, timeoutMs, env, options.abortSignal);
  }

  /**
   * Generate a unique session ID
   */
  generateSessionId(): string {
    return `terminal-session-${randomUUID()}`;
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
    windowId: string,
    options: TerminalSecurityOptions
  ): Promise<TerminalExecutionResult> {
    const startTime = Date.now();
    let session: TerminalSession | undefined;

    try {
      session = this.sessions.get(windowId);
      if (!session) {
        throw new Error(`Session not found: ${windowId}`);
      }

      const runtimePreference = options.containerRuntime;

      if (!session.containerSession) {
        const backend = await this.containerManager.getBackend(runtimePreference);
        // Get profile version for container compatibility
        let profileVersion: number | undefined;
        if (options.profileId) {
          try {
            require('@aglit-ai/types');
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

      console.log(`🔐 [TerminalService] Executing containerized command: ${command}`);
      console.log(`🔐 [TerminalService] Container: ${session.containerSession.containerId}`);
      console.log(`🔐 [TerminalService] Runtime: ${containerRuntime}`);
      console.log(`🔐 [TerminalService] Working directory: /workspace`);

      const backend = await this.containerManager.getBackend(containerRuntime);
      options.containerRuntime = containerRuntime;
      const result = await backend.executeCommand(session.containerSession, command);
      this.streamContainerCommandOutput(session, result.output, result.error);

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
      if (session) {
        const message = error instanceof Error ? error.message : String(error);
        this.streamContainerCommandOutput(session, undefined, message);
      }

      return {
        sessionId: session?.sessionId ?? windowId,
        command,
        output: '',
        error: error instanceof Error ? error.message : String(error),
        exitCode: 1,
        duration,
        workingDirectory: session?.workingDirectory || options.workingDirectory || process.cwd(),
      };
    }
  }

  private streamContainerCommandOutput(
    session: TerminalSession,
    stdout?: string,
    stderr?: string
  ): void {
    const hasStdout = typeof stdout === 'string' && stdout.length > 0;
    const hasStderr = typeof stderr === 'string' && stderr.length > 0;

    if (hasStdout) {
      this.emitVirtualTerminalChunk(session, stdout);
    }
    if (hasStderr) {
      this.emitVirtualTerminalChunk(session, hasStdout ? `\n${stderr}` : stderr);
    }
    if (!hasStdout && !hasStderr) {
      this.emitVirtualTerminalChunk(session, '\n');
    }
  }

  /**
   * Get default shell for the platform
   */
  private getDefaultShell(): string {
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
      const pwshPath = path.join(
        systemRoot,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      );
      if (existsSync(pwshPath)) {
        return pwshPath;
      }
      return (
        process.env.ComSpec || process.env.COMSPEC || path.join(systemRoot, 'System32', 'cmd.exe')
      );
    }
    return process.env.SHELL || '/bin/bash';
  }

  private getWindowsPathAugments(): string[] {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR;
    const runtimeHome = os.homedir();
    const toolsRoot = path.join(runtimeHome, 'Tools', 'AglitDevelopment');
    const appData = process.env.APPDATA || path.join(runtimeHome, 'AppData', 'Roaming');
    const developmentTools = [
      path.join(toolsRoot, 'git', 'cmd', 'git.exe'),
      path.join(appData, 'Aglit AI (Dev)', 'runtime', 'node.exe'),
      path.join(toolsRoot, 'bin', 'pnpm.cmd'),
    ];
    return [
      ...(systemRoot
        ? [
            path.join(systemRoot, 'System32'),
            path.join(systemRoot, 'System32', 'Wbem'),
            path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
          ]
        : []),
      ...developmentTools
        .filter(executable => existsSync(executable))
        .map(executable => path.dirname(executable)),
    ];
  }

  private applyWindowsShellEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    if (process.platform !== 'win32') {
      return env;
    }
    const basePath = env.PATH || env.Path || process.env.PATH || process.env.Path || '';
    const nextPath = buildPathEnv(this.getWindowsPathAugments(), basePath);
    env.PATH = nextPath;
    env.Path = nextPath;

    const systemRoot = process.env.SystemRoot || process.env.WINDIR;
    if (systemRoot) {
      env.SystemRoot = env.SystemRoot || systemRoot;
      env.WINDIR = env.WINDIR || systemRoot;
      env.ComSpec = env.ComSpec || path.join(systemRoot, 'System32', 'cmd.exe');
    }
    return env;
  }

  /**
   * Get the appropriate login-shell argument for the current platform.
   * Unix shells accept `-l` for login mode; cmd.exe has no equivalent.
   */
  private getShellLoginArgs(): string[] {
    if (process.platform === 'win32') {
      return []; // cmd.exe and powershell don't have a login-shell flag
    }
    return ['-l'];
  }

  /**
   * Get shell args to execute a single command and exit.
   * Unix: ['-c', command], cmd.exe: ['/d', '/s', '/c', command],
   * PowerShell: ['-Command', command]
   */
  private getShellExecArgs(command: string, shellBinary?: string): string[] {
    if (process.platform === 'win32') {
      const shell = (shellBinary || this.getDefaultShell()).toLowerCase();
      if (shell.includes('powershell') || shell.includes('pwsh')) {
        return ['-Command', command];
      }
      return ['/d', '/s', '/c', command];
    }
    return ['-c', command];
  }

  private getShellCandidates(preferredShell?: string): string[] {
    const candidates = new Set<string>();
    const add = (value?: string | null) => {
      if (!value) {
        return;
      }
      const trimmed = value.trim();
      if (!trimmed) {
        return;
      }
      candidates.add(trimmed);
    };

    add(preferredShell);
    add(process.env.SHELL);
    add(this.getDefaultShell());

    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
      add(process.env.ComSpec);
      add(process.env.COMSPEC);
      add(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
      add('powershell.exe');
      add('pwsh.exe');
      add('cmd.exe');
      add(path.join(systemRoot, 'System32', 'cmd.exe'));
    } else {
      add('/bin/zsh');
      add('/bin/bash');
      add('/bin/sh');
    }

    return Array.from(candidates);
  }

  private prepareShellBootstrap(
    session: TerminalSession,
    shellBinary: string
  ): { envOverrides: NodeJS.ProcessEnv; shellArgs: string[] } | null {
    const shellKind = detectTerminalShellKind(shellBinary, process.platform);
    const shellArgs = getBootstrapShellArgs(shellKind);
    if (!shellArgs) {
      return null;
    }

    const bootstrapFiles = buildShellBootstrapFiles(shellKind);
    if (bootstrapFiles.length === 0) {
      return null;
    }

    const bootstrapRoot = path.join(
      os.tmpdir(),
      'aglit-terminal-shell-bootstrap',
      session.windowId,
      shellKind
    );
    mkdirSync(bootstrapRoot, { recursive: true });

    for (const file of bootstrapFiles) {
      const destination = path.join(bootstrapRoot, file.relativePath);
      mkdirSync(path.dirname(destination), { recursive: true });
      writeFileSync(destination, file.content, 'utf8');
    }

    if (shellKind === 'zsh') {
      return {
        shellArgs,
        envOverrides: {
          ZDOTDIR: bootstrapRoot,
        },
      };
    }

    if (shellKind === 'fish') {
      return {
        shellArgs,
        envOverrides: {
          XDG_CONFIG_HOME: bootstrapRoot,
        },
      };
    }

    return {
      shellArgs: shellArgs.map(arg =>
        arg === 'bashrc' || arg === 'bootstrap.ps1' ? path.join(bootstrapRoot, arg) : arg
      ),
      envOverrides: {},
    };
  }

  /**
   * Check if command is allowed based on security options
   */
  private isCommandAllowed(command: string, securityOptions?: TerminalSecurityOptions): boolean {
    return this.securityService.isCommandAllowed(command, securityOptions);
  }

  private hasCommandRestrictions(allowedCommands?: string[]): boolean {
    if (!allowedCommands || allowedCommands.length === 0) {
      return false;
    }
    return !allowedCommands.includes('*');
  }

  private hasDirectoryRestrictions(directories?: string[]): boolean {
    if (!directories || directories.length === 0) {
      return false;
    }
    return !directories.includes('*');
  }

  /**
   * Create or get existing terminal session
   */
  async getOrCreateSession(
    sessionId: string = this.defaultSessionId,
    options: TerminalSecurityOptions,
    agentId?: string
  ): Promise<TerminalSession> {
    const getOrCreateStartMs = Date.now();
    const normalizedAgentId = agentId?.trim();
    if (!normalizedAgentId) {
      throw new Error('agentId is required when creating or retrieving a terminal session.');
    }
    const { executionMode: requestedExecutionMode, profileId } = options;
    const sdkModulePath = resolveTerminalSdkModulePath(require.resolve('@aglit-ai/sdk'));
    const environmentVariables = {
      ...options.environmentVariables,
      AGLIT_AGENT_ID: normalizedAgentId,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_SDK_MODULE_PATH: sdkModulePath,
    };
    const hasCommandRestrictions = this.hasCommandRestrictions(options.allowedCommands);
    const hasReadRestrictions = this.hasDirectoryRestrictions(options.allowedReadDirectories);
    const hasWriteRestrictions = this.hasDirectoryRestrictions(options.allowedWriteDirectories);

    let executionMode: 'container' | 'unrestricted' = requestedExecutionMode ?? 'unrestricted';
    if (hasCommandRestrictions || hasReadRestrictions || hasWriteRestrictions) {
      if (executionMode !== 'container') {
        console.log(
          '🔒 [TerminalService] Forcing container execution mode due to restricted commands or directories'
        );
        executionMode = 'container';
        options.executionMode = 'container';
      }
    }
    const windowId =
      typeof options.windowId === 'string' && options.windowId.trim().length > 0
        ? options.windowId.trim()
        : this.generateTerminalId();
    if ('windowId' in options) {
      delete (options as Record<string, unknown>).windowId;
    }

    const existingSession = this.sessions.get(windowId);
    if (existingSession && existingSession.isActive) {
      console.log(`🔗 [TerminalService] Reusing existing terminal: ${windowId}`);
      existingSession.lastActivity = new Date();
      if (typeof options.displayName === 'string' && options.displayName.trim().length > 0) {
        existingSession.displayName = options.displayName.trim();
      }
      if (existingSession.sessionId !== sessionId) {
        throw new Error('This terminal belongs to another chat session. Open a new terminal.');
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

      existingSession.environmentVariables = {
        ...existingSession.environmentVariables,
        ...environmentVariables,
      };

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
    //   `🚀 [TerminalService] Creating new terminal: ${windowId} (session: ${sessionId}, agent: ${normalizedAgentId})`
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
      const shell =
        typeof options.shell === 'string' && options.shell.trim().length > 0
          ? options.shell.trim()
          : this.getDefaultShell();
      const mergedEnv: Record<string, string> = {};

      // Merge with provided environment variables only
      Object.assign(mergedEnv, environmentVariables);

      // Keep HOME stable so CLIs can resolve user-scoped config (e.g., ~/.config/gh).
      if (!mergedEnv.HOME) {
        if (typeof process.env.HOME === 'string' && process.env.HOME.trim()) {
          mergedEnv.HOME = process.env.HOME;
        } else {
          mergedEnv.HOME = os.homedir();
        }
      }
      mergedEnv.PWD = resolvedWorkingDirectory;
      if (!mergedEnv.PATH && typeof process.env.PATH === 'string') {
        mergedEnv.PATH = process.env.PATH;
      }
      this.applyWindowsShellEnvironment(mergedEnv);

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
        windowId,
        displayName: options.displayName?.trim() || windowId,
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
        activeCommandStarted: false,
        activeCommandCreatedAt: undefined,
        streamParser: new TerminalStreamParser(),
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
      session.environmentVariables.AGLIT_TERMINAL_ID = windowId;
      options.allowedReadDirectories = session.allowedReadDirectories;
      options.allowedWriteDirectories = session.allowedWriteDirectories;
      options.allowedCommands = session.allowedCommands;

      // Store session
      this.sessions.set(windowId, session);
      this.registerTerminalForSession(session, sessionId);

      const restoreBacklogStartMs = Date.now();
      await this.restorePersistedBacklog(session);
      const restoreBacklogDurationMs = Date.now() - restoreBacklogStartMs;
      const restoreCommandHistoryStartMs = Date.now();
      await this.restoreCommandHistory(session);
      const restoreCommandHistoryDurationMs = Date.now() - restoreCommandHistoryStartMs;
      const restoreEventHistoryStartMs = Date.now();
      await this.restoreEventHistory(session);
      const restoreEventHistoryDurationMs = Date.now() - restoreEventHistoryStartMs;

      // Initialize PTY for unrestricted sessions (headless streaming backend)
      if (session.executionMode === 'unrestricted' && !options.deferPty) {
        try {
          const ensurePtyStartMs = Date.now();
          const pty = this.ensurePty(session, options);
          if (!pty) {
            throw new Error('PTY initialization returned no live PTY');
          }
          console.log('⏱️ [TerminalService] ensurePty complete', {
            sessionId,
            windowId,
            durationMs: Date.now() - ensurePtyStartMs,
            executionMode: session.executionMode,
            shell: session.shell,
          });
        } catch (ptyError) {
          this.sessions.delete(windowId);
          this.unregisterTerminalForSession(session);
          console.error(`❌ [TerminalService] Failed to initialize PTY for session ${sessionId}:`, {
            windowId,
            shell: session.shell,
            workingDirectory: session.workingDirectory,
            error: ptyError instanceof Error ? ptyError.message : String(ptyError),
          });
          throw ptyError;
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
            try {
              this.ensurePty(session, options);
            } catch (ptyError) {
              console.warn(
                `⚠️ [TerminalService] Failed to initialize container PTY for session ${sessionId}:`,
                ptyError instanceof Error ? ptyError.message : ptyError
              );
            }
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
              require('@aglit-ai/types');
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
          try {
            this.ensurePty(session, options);
          } catch (ptyError) {
            console.warn(
              `⚠️ [TerminalService] Failed to initialize container PTY for session ${sessionId}:`,
              ptyError instanceof Error ? ptyError.message : ptyError
            );
          }
        } catch (containerError) {
          this.sessions.delete(sessionId);
          const message =
            containerError instanceof Error ? containerError.message : String(containerError);
          console.error(`❌ [TerminalService] Failed to create container for session: ${message}`);
          throw new Error(`Failed to create container session: ${message}`);
        }
      }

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

      // Publish ownership before returning the terminal ID. A follow-up request may
      // reach a newer runtime while this generation still owns the PTY.
      await this.saveSessionMetadata(session);
      if (session.privacyMode !== 'private') {
        try {
          const metadata = await this.storageManager.get<{
            ownerProcessPid?: number;
            agentId?: string;
            sessionId?: string;
            isActive?: boolean;
          }>(this.getSessionStorageBase(session.agentId, session.sessionId, windowId), 'metadata');
          if (
            metadata?.ownerProcessPid !== process.pid ||
            metadata.agentId !== session.agentId ||
            metadata.sessionId !== session.sessionId ||
            !metadata.isActive
          ) {
            throw new Error('Terminal ownership could not be persisted');
          }
        } catch (error) {
          // This terminal has not been handed to a caller yet; release only its
          // newly created resources if ownership publication failed.
          await this.closeTerminal(windowId);
          throw error;
        }
      }

      console.log('⏱️ [TerminalService] getOrCreateSession complete', {
        sessionId,
        windowId,
        totalDurationMs: Date.now() - getOrCreateStartMs,
        restoreBacklogDurationMs,
        restoreCommandHistoryDurationMs,
        restoreEventHistoryDurationMs,
        executionMode: session.executionMode,
        shell: session.shell,
        workingDirectory: session.workingDirectory,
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
    windowId: string,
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
            : windowId;
      if ('sessionId' in options) {
        delete (options as Record<string, unknown>).sessionId;
      }

      let session = this.getSession(windowId);
      if (!session) {
        // Only create if it doesn't exist
        const creationOptions: TerminalSecurityOptions = {
          ...options,
          windowId,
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
        `⚡ [TerminalService] Executing command in terminal ${windowId} (session: ${session.sessionId}, pending ops: ${session.pendingOperations}): ${command}`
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
      this.assertCommandResourceSafe(command);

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
          execResult = await this.executeWithContainer(command, windowId, {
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
      session.activeCommandStarted = false;
      session.activeCommandCreatedAt = undefined;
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
        session.windowId
      );

      return {
        sessionId: session.sessionId,
        windowId: session.windowId,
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
      const session = this.sessions.get(windowId);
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
          session.activeCommandStarted = false;
          session.activeCommandCreatedAt = undefined;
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
        session?.sessionId ?? sessionId ?? windowId,
        session?.windowId ?? windowId
      );

      return {
        sessionId: session?.sessionId ?? sessionId ?? windowId,
        windowId,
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
    windowId: string,
    command: string,
    options: TerminalSecurityOptions = {},
    sessionId?: string
  ): Promise<TerminalExecutionResult> {
    return this.executeCommandInTerminal(windowId, command, options, sessionId);
  }

  /**
   * Validate a command against an existing session's directory and command allowlists.
   * Query-style tools can call this before writing to the PTY so security checks are not bypassed.
   */
  assertSessionCommandAllowed(windowId: string, command: string): void {
    const session = this.getSession(windowId);
    if (!session) {
      throw new Error(`Session not found: ${windowId}`);
    }

    this.ensureWorkingDirectoryAllowed(session);
    this.validateCommandPaths(command, session);
    this.assertCommandResourceSafe(command);

    const commandSecurityOptions: TerminalSecurityOptions = {
      allowedCommands: session.allowedCommands,
    };
    if (!this.isCommandAllowed(command, commandSecurityOptions)) {
      throw new Error(`Command not allowed: ${command}`);
    }
  }

  /**
   * Compatibility execute command method (maintains backward compatibility)
   */
  async executeCommand(
    command: string,
    options: TerminalSecurityOptions = {}
  ): Promise<TerminalExecutionResult> {
    const timeoutMs = this.resolveTimeoutMs(options.timeoutMs);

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
      windowId: pseudoSessionId,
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
      activeCommandStarted: false,
      activeCommandCreatedAt: undefined,
      streamParser: new TerminalStreamParser(),
      lastDeliveredEventIndex: 0,
      lastDeliveredCommandIndex: 0,
      lastViewTimestamp: undefined,
      terminalSequence: 0,
    };

    this.ensureWorkingDirectoryAllowed(pseudoSession);
    this.validateCommandPaths(command, pseudoSession);
    this.assertCommandResourceSafe(command);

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

        return await this.executeBasic(command, {
          ...basicExecutionOptions,
          timeoutMs,
        });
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
    const timeoutMs = this.resolveTimeoutMs(options.timeoutMs);

    console.log(`⚠️ [TerminalService] Executing basic command (no sandboxing): ${command}`);
    console.log(`🔍 [TerminalService] Working directory: ${workingDirectory}`);
    console.log(`⏱️ [TerminalService] Timeout: ${timeoutMs}ms`);

    let execOptions: any = {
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
    this.applyWindowsShellEnvironment(env);
    execOptions.env = env;
    execOptions = withWindowsHideExec(execOptions);

    return new Promise(resolve => {
      const startTime = Date.now();
      let settled = false;
      let aborted = false;
      const child = exec(command, execOptions, (error, stdout, stderr) => {
        if (settled) {
          return;
        }
        settled = true;
        if (abortListener && options.abortSignal) {
          options.abortSignal.removeEventListener('abort', abortListener);
        }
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

        if (aborted) {
          resolve({
            output: String(stdout || ''),
            error: 'Command aborted',
            exitCode: 130,
            duration,
          });
          return;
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

      const abortListener = () => {
        if (settled) {
          return;
        }
        aborted = true;
        try {
          child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
        } catch {
          // Best-effort.
        }
      };

      if (options.abortSignal) {
        if (options.abortSignal.aborted) {
          abortListener();
        } else {
          options.abortSignal.addEventListener('abort', abortListener, { once: true });
        }
      }
    });
  }

  private async executeWithStreaming(
    command: string,
    session: TerminalSession,
    timeoutMs: number,
    env: NodeJS.ProcessEnv,
    abortSignal?: AbortSignal
  ): Promise<TerminalExecutionResult> {
    if (!session.streamSubscribers) {
      session.streamSubscribers = new Map();
    }

    const cwd = session.workingDirectory;
    const shellBinary = session.shell || this.getDefaultShell();
    const spawnArgs = this.getShellExecArgs(command, shellBinary);
    const spawnEnv = this.applyWindowsShellEnvironment({ ...env });

    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let aborted = false;

      const child = spawn(
        shellBinary,
        spawnArgs,
        withWindowsHideSpawn({
          cwd,
          env: spawnEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsVerbatimArguments: process.platform === 'win32',
        })
      );

      const cleanup = () => {
        child.stdout?.removeListener('data', handleStdout);
        child.stderr?.removeListener('data', handleStderr);
        child.removeListener('error', handleError);
        child.removeListener('close', handleClose);
        clearTimeout(timeoutHandle);
        if (abortListener && abortSignal) {
          abortSignal.removeEventListener('abort', abortListener);
        }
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

        const exitCode = aborted
          ? 130
          : typeof code === 'number'
            ? code
            : timedOut
              ? 124
              : signal
                ? 1
                : 0;

        if (!stdout && !stderr) {
          this.emitVirtualTerminalChunk(session, '\n');
        }

        resolve({
          output: stdout,
          error: aborted ? 'Command aborted' : stderr ? stderr : undefined,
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

      const abortListener = () => {
        if (child.killed) {
          return;
        }
        aborted = true;
        try {
          child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
        } catch {
          // Best-effort.
        }
      };

      if (abortSignal) {
        if (abortSignal.aborted) {
          abortListener();
        } else {
          abortSignal.addEventListener('abort', abortListener, { once: true });
        }
      }

      child.stdout?.on('data', handleStdout);
      child.stderr?.on('data', handleStderr);
      child.on('error', handleError);
      child.on('close', handleClose);
    });
  }

  /**
   * Get session command history
   */
  getSessionHistory(windowId: string): CommandHistoryEntry[] {
    const session = this.sessions.get(windowId);
    if (!session) {
      throw new Error(`Session not found: ${windowId}`);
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
        ownerProcessPid: process.pid,
        displayName: session.displayName,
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
        session.windowId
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
        session.windowId
      );

      const fullCommandEntry = { ...commandEntry };
      await this.storageManager.put(`${baseKey}/commands`, commandEntry.id, {
        ...fullCommandEntry,
        savedAt: new Date().toISOString(),
      });

      this.compactCommandHistory(session);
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
          `Cannot generate analysis guide for terminal ${session.windowId} without a registered agent.`
        );
      }

      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.windowId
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
# Compare timestamps (Playwright sessions only)
jq '."command-history"[].timestamp' terminal.json
jq '.timestamp' ../browsers/<browser-id>/history/*/page-metadata.json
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
  getSession(windowId: string): TerminalSession | undefined {
    return this.sessions.get(windowId);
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
  async closeTerminal(windowId: string): Promise<void> {
    const session = this.sessions.get(windowId);
    if (!session) {
      console.warn(`⚠️ [TerminalService] Session not found: ${windowId}`);
      return;
    }

    // Check for pending operations
    if (session.pendingOperations > 0) {
      const errorMsg = `Cannot close session ${windowId}: ${session.pendingOperations} operation(s) still in progress. Wait for operations to complete before closing.`;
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
            `⚠️ [TerminalService] Failed to kill PTY for session ${windowId}:`,
            ptyError instanceof Error ? ptyError.message : ptyError
          );
        }
        session.pty = undefined;
      }

      // Clean up container session
      let releasedToPool = false;
      if (session.containerSession) {
        const containerId = session.containerSession.containerId;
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
            session.containerSession.sessionId,
            session.agentVersion ?? null
          );
          const hasPeerSessionsUsingContainer = Array.from(this.sessions.values()).some(
            candidate =>
              candidate.windowId !== windowId &&
              candidate.isActive &&
              candidate.containerSession?.containerId === containerId
          );
          if (!hasPeerSessionsUsingContainer && backend.destroyContainerById) {
            await backend.destroyContainerById(containerId);
          }
          console.log(
            `${this.runtimeEmoji(containerRuntime)} [TerminalService] Destroyed container: ${session.containerSession.containerId}`
          );
          await this.warmSessionManager.notifySessionDestroyed(
            session.agentId,
            session.agentVersion ?? null
          );
        }
      }
      // Native terminals do not consume a warm container. Replenishing the pool
      // here would block their close on unrelated container-runtime startup.

      // Clean up session sandbox created for compatibility fallback
      await this.cleanupSessionSandbox(windowId);

      if (session.sandboxProfilePath) {
        try {
          await fs.unlink(session.sandboxProfilePath);
        } catch (profileError) {
          console.warn(
            `⚠️ [TerminalService] Failed to remove sandbox profile for ${windowId}:`,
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
      if (streamContext && session.privacyMode !== 'private') {
        const now = Date.now();
        const windowName = session.displayName?.trim() || session.windowId;

        // Write backlog to asset file and get path
        const backlogPath = this.writeTerminalBacklogAsset(
          streamContext.agentId,
          streamContext.sessionId,
          streamContext.streamId,
          session.ptyBacklog || ''
        );

        const snapshot: LiveStream = {
          streamId: streamContext.streamId,
          sessionId: streamContext.sessionId,
          agentId: streamContext.agentId,
          appId: 'terminal',
          appName: 'Terminal',
          windowId: session.windowId,
          windowName,
          timestamp: now,
          updatedAt: now,
          status: 'ended',
          // Include terminal frame pointing to asset file
          frames: backlogPath
            ? [
                {
                  type: 'terminal' as const,
                  path: backlogPath,
                  format: 'ansi' as const,
                  timestamp: now,
                },
              ]
            : undefined,
        };
        await this.liveStreamControllerService.persistStreamSnapshot({
          agentId: streamContext.agentId,
          sessionId: streamContext.sessionId,
          streamId: streamContext.streamId,
          streamType: 'terminal',
          snapshot,
        });
      }

      this.sessions.delete(windowId);
      this.unregisterTerminalForSession(session);

      console.log(`🔄 [TerminalService] Closed session: ${windowId}`);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Error closing session ${windowId}: ${error}`);
      // Best-effort fallback: if close flow failed mid-way, still attempt to release
      // container resources and unregister terminal state so idle teardown can proceed.
      try {
        if (session.containerSession) {
          const containerId = session.containerSession.containerId;
          const containerRuntime = session.containerSession.runtime ?? 'podman';
          const backend = await this.containerManager.getBackend(containerRuntime);
          await backend.destroySession(
            session.agentId || 'default',
            session.containerSession.sessionId,
            session.agentVersion ?? null
          );
          const hasPeerSessionsUsingContainer = Array.from(this.sessions.values()).some(
            candidate =>
              candidate.windowId !== windowId &&
              candidate.isActive &&
              candidate.containerSession?.containerId === containerId
          );
          if (!hasPeerSessionsUsingContainer && backend.destroyContainerById) {
            await backend.destroyContainerById(containerId);
          }
        }
      } catch (fallbackError) {
        console.warn(
          `⚠️ [TerminalService] Fallback container destroy failed for ${windowId}:`,
          fallbackError
        );
      } finally {
        this.sessions.delete(windowId);
        this.unregisterTerminalForSession(session);
      }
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

  /**
   * Close all sessions
   */
  async closeAllSessions(): Promise<void> {
    if (this.idleTerminalTimer) clearInterval(this.idleTerminalTimer);
    const terminalIds = Array.from(this.sessions.keys());
    await Promise.all(terminalIds.map(id => this.closeTerminal(id)));

    // Clean up any remaining containers
    await this.containerManager.cleanup();

    console.log(`🔄 [TerminalService] All sessions closed`);
  }

  /**
   * Get session statistics
   */
  getSessionStats(windowId: string): any {
    const session = this.sessions.get(windowId);
    if (!session) {
      return null;
    }

    return {
      sessionId: session.sessionId,
      windowId: session.windowId,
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
  normalizeTerminalId(windowId: string): string {
    // If the ID contains underscores, it's sanitized - convert to raw format
    if (windowId.includes('_') && !windowId.includes('-')) {
      return windowId.replace(/_/g, '-');
    }
    // Already in raw format
    return windowId;
  }

  /**
   * Create a standalone terminal session without agent/session tracking
   * Used for simple terminal use cases like provider login
   */
  createStandaloneTerminal(options?: {
    command?: string;
    workingDirectory?: string;
    environment?: Record<string, string>;
    shellBinary?: string;
    shellArgs?: string[];
  }): { windowId: string; streamId: string } {
    const windowId = this.generateTerminalId();
    const sessionId = windowId; // Use same ID for simplicity
    const streamId = windowId; // Terminal IDs are already safe (alphanumeric + hyphens)

    const workingDirectory = options?.workingDirectory || os.homedir();
    const environmentVariables = options?.environment || {};
    const shouldUnsetBrowser = environmentVariables.AGLIT_UNSET_BROWSER === '1';

    // Filter out undefined values from process.env
    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') {
        cleanEnv[key] = value;
      }
    }
    if (shouldUnsetBrowser) {
      delete cleanEnv.BROWSER;
    }

    const mergedEnvironmentVariables: Record<string, string> = {
      ...cleanEnv,
      ...environmentVariables,
    };
    if (shouldUnsetBrowser) {
      delete mergedEnvironmentVariables.BROWSER;
      delete mergedEnvironmentVariables.AGLIT_UNSET_BROWSER;
    }

    // Create minimal terminal session
    const session: TerminalSession = {
      windowId,
      sessionId,
      workingDirectory,
      executionMode: 'unrestricted',
      commandHistory: [],
      eventHistory: [],
      environmentVariables: mergedEnvironmentVariables,
      createdAt: new Date(),
      lastActivity: new Date(),
      isActive: true,
      shell: options?.shellBinary || this.getDefaultShell(),
      headless: true,
      allowedReadDirectories: [workingDirectory, os.homedir()],
      allowedWriteDirectories: [workingDirectory, os.homedir()],
      allowedCommands: ['*'], // Allow all commands for standalone terminals
      ptyBacklog: '',
      rawPtyBacklog: '',
      streamSubscribers: new Map(),
      pendingOperations: 0,
      activeCommandEntryId: undefined,
      activeCommandStarted: false,
      activeCommandCreatedAt: undefined,
      streamParser: new TerminalStreamParser(),
      privacyMode: 'private', // Don't persist standalone terminal sessions
      terminalSequence: 0,
    };

    // Store session
    this.sessions.set(windowId, session);
    this.sessionIdByTerminal.set(windowId, sessionId);

    // Initialize PTY
    const autoRunCommand = options?.command;
    try {
      const ensureOptions: TerminalSecurityOptions & { shellArgs?: string[] } = {};
      if (autoRunCommand) {
        ensureOptions.autoRunCommand = autoRunCommand;
      }
      if (Array.isArray(options?.shellArgs) && options.shellArgs.length > 0) {
        ensureOptions.shellArgs = options.shellArgs;
        if (options?.shellBinary) {
          ensureOptions.directShellBinary = options.shellBinary;
        }
      }
      this.ensurePty(session, Object.keys(ensureOptions).length > 0 ? ensureOptions : undefined);
    } catch (error) {
      this.sessions.delete(windowId);
      this.sessionIdByTerminal.delete(windowId);
      throw error;
    }

    console.log(`🚀 [TerminalService] Created standalone terminal: ${windowId}`);

    return { windowId, streamId };
  }

  async openVisibleTerminal(
    windowId: string,
    options?: { displayName?: string; autoRunCommand?: string }
  ): Promise<void> {
    const session = this.getSession(windowId);
    if (!session) {
      throw new Error(`Session ${windowId} not found`);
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
        throw new Error(`Container session not available for terminal ${windowId}`);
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
    windowId: string,
    input: string,
    waitForOutput: boolean = false,
    sessionId?: string,
    options?: { clearPendingLine?: boolean }
  ): Promise<{ output?: string; duration: number }> {
    const startTime = Date.now();
    const session = this.getSession(windowId);

    if (!session) {
      throw new Error(`Session ${windowId} not found`);
    }

    if (!session.isActive || !session.pty) {
      this.ensureInteractivePty(windowId);
    }

    if (!session.isActive) {
      throw new Error(`Session ${windowId} is not active`);
    }

    // console.log(
    //   `⌨️ [TerminalService] Sending input to terminal ${windowId} (session: ${session.sessionId}): ${JSON.stringify(input)}`
    // );

    try {
      const pty = this.ensurePty(session);
      if (pty) {
        const previousLength = session.ptyBacklog.length;
        const shouldRecordCommand = waitForOutput || input.includes('\n') || input.includes('\r');
        if (shouldRecordCommand) {
          this.assertCommandResourceSafe(input);
        }
        const entry = shouldRecordCommand
          ? await this.addToTerminalBuffer(windowId, input, '')
          : undefined;

        // Keep the clear-line prelude and logical input in one synchronous dispatch section, but
        // use separate PTY writes. Real zsh PTYs can duplicate the first printable byte when
        // Ctrl+U and text share one node-pty write (`echo` -> `eecho`, `for` -> `ffor`). There is no
        // await between these writes, so scheduler/livestream work still cannot interleave. History
        // and resource checks intentionally continue to use `input`, not the control prelude.
        if (options?.clearPendingLine) {
          pty.write(getTerminalClearLineSequence(session.shell || '', process.platform));
        }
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

        if (shouldRecordCommand && entry) {
          try {
            await this.updateTerminalLog(session, input, output);
          } catch (error) {
            console.warn(`⚠️ [TerminalService] Failed to update terminal log:`, error);
          }
          if (session.privacyMode !== 'private') {
            const baseKey = this.getSessionStorageBase(
              session.agentId,
              session.sessionId,
              session.windowId
            );
            await this.storageManager.put(baseKey, 'command-history', session.commandHistory);
          }
        }

        // PTY path: onData handler already captures all output and broadcasts to frontend.
        // Flush the backlog for persistence after tool execution.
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
        if (options?.clearPendingLine && process.platform !== 'win32') {
          session.process.stdin.write('\u0015');
        }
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
        const entry = await this.addToTerminalBuffer(windowId, input, output);
        if (entry) {
          await this.processTerminalChunk(session, output, entry.id);
          const flushEvents = session.streamParser.flush(entry.id);
          if (flushEvents.length) {
            await this.recordTerminalEvents(session, flushEvents);
          }
          session.activeCommandEntryId = undefined;
          session.activeCommandStarted = false;
          session.activeCommandCreatedAt = undefined;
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

        const spawnCommand = session.shell || this.getDefaultShell();
        const spawnArgs = this.getShellLoginArgs();

        // Use non-interactive shell for better output capture
        const shellProcess = spawn(
          spawnCommand,
          spawnArgs,
          withWindowsHideSpawn({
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
          })
        );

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
            `🏁 [TerminalService] Shell process for terminal ${windowId} (session ${session.sessionId}) exited with code ${code}`
          );
          session.process = undefined;
        });

        shellProcess.on('error', (error: Error) => {
          console.error(
            `❌ [TerminalService] Shell process error for terminal ${windowId} (session ${session.sessionId}):`,
            error
          );
        });

        // Send the input immediately
        console.log(`📥 [TerminalService] Sending input: ${JSON.stringify(input)}`);
        shellProcess.stdin.write(
          options?.clearPendingLine && process.platform !== 'win32' ? `\u0015${input}` : input
        );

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
        const entry = await this.addToTerminalBuffer(windowId, input, output);
        if (entry) {
          await this.processTerminalChunk(session, output, entry.id);
          const flushEvents = session.streamParser.flush(entry.id);
          if (flushEvents.length) {
            await this.recordTerminalEvents(session, flushEvents);
          }
          session.activeCommandEntryId = undefined;
          session.activeCommandStarted = false;
          session.activeCommandCreatedAt = undefined;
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
      const tmuxSessionName = `aglit-terminal-${windowId}`;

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

        if (options?.clearPendingLine) {
          tmuxCommand = `tmux send-keys -t "${tmuxSessionName}" C-u && ${tmuxCommand}`;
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

          const entry = await this.addToTerminalBuffer(windowId, input, output);
          if (entry && session) {
            await this.processTerminalChunk(session, output, entry.id);
            const flushEvents = session.streamParser.flush(entry.id);
            if (flushEvents.length) {
              await this.recordTerminalEvents(session, flushEvents);
            }
            session.activeCommandEntryId = undefined;
            session.activeCommandStarted = false;
            session.activeCommandCreatedAt = undefined;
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
   * Resize an interactive terminal session.
   */
  resizeTerminal(windowId: string, cols: number, rows: number): void {
    const session = this.getSession(windowId);
    if (!session) {
      throw new Error(`Session ${windowId} not found`);
    }
    if (!session.isActive || !session.pty) {
      this.ensureInteractivePty(windowId);
    }
    if (!session.isActive) {
      throw new Error(`Session ${windowId} is not active`);
    }

    const normalizedCols = Math.max(1, Math.floor(cols));
    const normalizedRows = Math.max(1, Math.floor(rows));
    const pty = this.ensurePty(session);
    if (!pty) {
      throw new Error(`Session ${windowId} does not have an interactive PTY`);
    }

    pty.resize(normalizedCols, normalizedRows);
    session.lastActivity = new Date();
  }

  /**
   * Add input/output to terminal buffer and save to files
   */
  private async addToTerminalBuffer(
    windowId: string,
    input: string,
    output: string
  ): Promise<CommandHistoryEntry | undefined> {
    const session = this.getSession(windowId);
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
    session.activeCommandStarted = false;
    session.activeCommandCreatedAt = Date.now();

    await this.recordCommandInputEvent(session, entry, input);

    // Persist entry asynchronously
    try {
      await this.saveTerminalBufferEntry(session, entry);
      await this.updateTerminalLog(session, input, output);

      // Save command history to disk so view_terminal can access it
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.windowId
      );
      this.compactCommandHistory(session);
      await this.storageManager.put(baseKey, 'command-history', session.commandHistory);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] Failed to persist terminal buffer entry:`, error);
    }

    this.compactCommandHistory(session);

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
        session.windowId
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
        session.windowId
      );
      await this.storageManager.put(`${baseKey}/logs`, logEntry.id, logEntry);
    } catch (error) {
      console.error(`❌ [TerminalService] Failed to update terminal log:`, error);
    }
  }

  private ensurePty(
    session: TerminalSession,
    options?: TerminalSecurityOptions & { shellArgs?: string[] }
  ): PtyProcess | undefined {
    if (session.executionMode === 'container') {
      return this.ensureContainerPty(session, options);
    }

    if (session.executionMode !== 'unrestricted') {
      return undefined;
    }

    if (session.pty) {
      return session.pty;
    }

    let ptyModule: NodePtyModule;
    try {
      const loadNodePtyStartMs = Date.now();
      ptyModule = loadNodePty();
      console.log('⏱️ [TerminalService] loadNodePty complete', {
        sessionId: session.sessionId,
        windowId: session.windowId,
        durationMs: Date.now() - loadNodePtyStartMs,
      });
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] PTY unavailable for session ${session.sessionId}:`,
        error instanceof Error ? error.message : error
      );
      return undefined;
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...session.environmentVariables,
      TERM: 'xterm-256color',
      PROMPT_EOL_MARK: '', // Disable zsh's % marker for incomplete lines
    };
    this.applyWindowsShellEnvironment(env);

    if (session.allowedReadDirectories?.length) {
      env.AGLIT_ALLOWED_READ_DIRECTORIES = session.allowedReadDirectories.join(path.delimiter);
    }
    if (session.allowedWriteDirectories?.length) {
      env.AGLIT_ALLOWED_WRITE_DIRECTORIES = session.allowedWriteDirectories.join(path.delimiter);
    }
    if (session.allowedCommands?.length) {
      env.AGLIT_ALLOWED_COMMANDS = session.allowedCommands.join(',');
    }

    const hasShellArgs = Array.isArray(options?.shellArgs) && options.shellArgs.length > 0;
    const explicitShellBinary =
      typeof options?.directShellBinary === 'string' && options.directShellBinary.trim().length > 0
        ? options.directShellBinary
        : '';
    const shouldForceDirectShell = hasShellArgs && explicitShellBinary.length > 0;
    const preferredShell =
      (options?.autoRunCommand && session.shell) || session.shell || this.getDefaultShell();
    const shellCandidates = shouldForceDirectShell
      ? [explicitShellBinary]
      : this.getShellCandidates(preferredShell);
    const spawnErrors: string[] = [];

    for (const shellBinary of shellCandidates) {
      const bootstrap =
        !hasShellArgs && !options?.autoRunCommand
          ? this.prepareShellBootstrap(session, shellBinary)
          : null;
      const initialArgs: string[] = hasShellArgs
        ? [...(options?.shellArgs || [])]
        : bootstrap?.shellArgs
          ? [...bootstrap.shellArgs]
          : [...this.getShellLoginArgs()];
      if (!hasShellArgs && options?.autoRunCommand) {
        initialArgs.push(...this.getShellExecArgs(options.autoRunCommand, shellBinary));
      }

      try {
        const spawnStartMs = Date.now();
        const pty = ptyModule.spawn(shellBinary, initialArgs, {
          name: 'xterm-256color',
          cols: 120,
          rows: 32,
          cwd: session.workingDirectory,
          env: bootstrap ? { ...env, ...bootstrap.envOverrides } : env,
        });
        console.log('⏱️ [TerminalService] pty spawn complete', {
          sessionId: session.sessionId,
          windowId: session.windowId,
          shellBinary,
          durationMs: Date.now() - spawnStartMs,
          usedBootstrap: Boolean(bootstrap),
          hasShellArgs,
          hasAutoRunCommand: Boolean(options?.autoRunCommand),
        });
        session.shell = shellBinary;
        return this.attachPtyToSession(session, pty);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        spawnErrors.push(`${shellBinary}: ${message}`);
        verboseLog(
          `⚠️ [TerminalService] Failed to spawn shell candidate ${shellBinary}: ${message}`
        );
      }
    }

    throw new Error(
      `Unable to spawn terminal shell. Tried: ${spawnErrors.join(' | ') || shellCandidates.join(', ')}`
    );
  }

  private ensureContainerPty(
    session: TerminalSession,
    options?: TerminalSecurityOptions
  ): PtyProcess | undefined {
    if (session.pty) {
      return session.pty;
    }

    const containerSession = session.containerSession;
    if (!containerSession) {
      console.warn(
        `⚠️ [TerminalService] Cannot initialize container PTY without active container session (${session.sessionId})`
      );
      return undefined;
    }

    let ptyModule: NodePtyModule;
    try {
      ptyModule = loadNodePty();
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Container PTY unavailable for session ${session.sessionId}:`,
        error instanceof Error ? error.message : error
      );
      return undefined;
    }

    const sandboxPath = containerSession.user?.sandboxBinDir;
    const hasRestrictions = this.hasCommandRestrictions(session.allowedCommands);
    const shouldRestrictPath = Boolean(sandboxPath && hasRestrictions);

    const shellSteps: string[] = [];
    if (shouldRestrictPath && sandboxPath) {
      shellSteps.push(`export PATH=${shellQuote(`${sandboxPath}:${DEFAULT_CONTAINER_PATH}`)}`);
    }
    const containerWorkingDir =
      containerSession.workingDirectory && containerSession.workingDirectory.trim().length > 0
        ? containerSession.workingDirectory.trim()
        : '/workspace';

    shellSteps.push(`cd ${shellQuote(containerWorkingDir)}`);
    if (options?.autoRunCommand) {
      shellSteps.push(`eval ${shellQuote(options.autoRunCommand)}`);
    }
    const containerBashBootstrap = buildShellBootstrapFiles('bash').find(
      file => file.relativePath === 'bashrc'
    )?.content;
    const scriptPrefix = shellSteps.join(' && ');
    const script = containerBashBootstrap
      ? `${scriptPrefix}
cat <<'AGLIT_BASHRC' >/tmp/aglit-terminal-bashrc
${containerBashBootstrap.trimEnd()}
AGLIT_BASHRC
exec bash --rcfile /tmp/aglit-terminal-bashrc -i`
      : `${scriptPrefix} && exec bash -l`;
    const podmanArgs = [
      'exec',
      '--interactive',
      '--tty',
      '--user',
      containerSession.user?.userSpec || '0:0',
      '--workdir',
      containerWorkingDir,
      containerSession.containerId,
      '/bin/sh',
      '-lc',
      script,
    ];

    const podmanExecutable = this.resolvePodmanExecutable();
    const extraPathEntries: string[] = [];
    if (process.platform === 'win32' && path.isAbsolute(podmanExecutable)) {
      extraPathEntries.push(path.dirname(podmanExecutable));
    }
    const basePath = process.env.Path ?? process.env.PATH ?? '';
    const resolvedPath = buildPathEnv(extraPathEntries, basePath);
    const spawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      AGLIT_TERMINAL_ID: session.windowId,
      PATH: resolvedPath,
    };
    if (process.platform === 'win32') {
      spawnEnv.Path = resolvedPath;
    }

    const pty = ptyModule.spawn(podmanExecutable, podmanArgs, {
      name: 'xterm-256color',
      cols: 120,
      rows: 32,
      cwd: process.cwd(),
      env: spawnEnv,
    });

    return this.attachPtyToSession(session, pty);
  }

  private resolvePodmanExecutable(): string {
    if (process.platform !== 'win32') {
      return 'podman';
    }

    if (this.resolvedPodmanExecutable) {
      return this.resolvedPodmanExecutable;
    }

    const explicitCandidates = [process.env.AGLIT_PODMAN_PATH, process.env.PODMAN_PATH];
    const programFilesBases = [
      process.env.ProgramFiles,
      process.env.ProgramW6432,
      'C:\\Program Files',
    ];
    const pathEntries = (process.env.Path ?? process.env.PATH ?? '')
      .split(path.delimiter)
      .map(entry => entry.trim())
      .filter(Boolean);

    const candidates = new Set<string>();

    for (const candidate of explicitCandidates) {
      if (!candidate || !candidate.trim()) continue;
      const trimmed = candidate.trim().replace(/^"+|"+$/g, '');
      if (trimmed.toLowerCase().endsWith('.exe')) {
        candidates.add(trimmed);
      } else {
        candidates.add(path.join(trimmed, 'podman.exe'));
      }
    }

    for (const base of programFilesBases) {
      if (!base || !base.trim()) continue;
      const normalizedBase = base.trim();
      candidates.add(path.join(normalizedBase, 'RedHat', 'Podman', 'podman.exe'));
      candidates.add(path.join(normalizedBase, 'Podman', 'podman.exe'));
    }

    for (const entry of pathEntries) {
      candidates.add(path.join(entry, 'podman.exe'));
    }

    for (const candidate of candidates) {
      try {
        if (existsSync(candidate)) {
          this.resolvedPodmanExecutable = candidate;
          return candidate;
        }
      } catch {
        // Ignore invalid candidate path entries and continue probing.
      }
    }

    this.resolvedPodmanExecutable = 'podman.exe';
    console.warn(
      '⚠️ [TerminalService] Falling back to podman.exe from PATH; explicit Podman executable was not resolved.'
    );
    return this.resolvedPodmanExecutable;
  }

  private attachPtyToSession(session: TerminalSession, pty: PtyProcess): PtyProcess {
    session.isActive = true;
    session.pty = pty;
    session.initialPtyOutputSeen = false;
    session.ptyBacklog = session.ptyBacklog || '';
    pty.onData(data => {
      // BUGFIX: Add validation to prevent processing empty or invalid data
      // that can cause terminal corruption like "eecho" instead of "echo"
      if (!data || data.length === 0) {
        return;
      }

      session.initialPtyOutputSeen = true;

      // Detect alternate screen mode (vim, emacs, less, htop, nano, etc.)
      // Enter: \x1b[?1049h or \x1b[?47h  Exit: \x1b[?1049l or \x1b[?47l
      if (data.includes('\x1b[?1049h') || data.includes('\x1b[?47h')) {
        session.alternateScreenActive = true;
        verboseLog(
          `📺 [TerminalService] Alternate screen activated, title: ${session.terminalTitle || 'unknown'}`
        );
      } else if (data.includes('\x1b[?1049l') || data.includes('\x1b[?47l')) {
        session.alternateScreenActive = false;
        verboseLog('📺 [TerminalService] Alternate screen deactivated');
      }

      // Parse OSC title sequences: \x1b]0;TITLE\x07 or \x1b]2;TITLE\x07
      // Also handles BEL (\x07) or ST (\x1b\\) as terminators
      const titleMatch = data.match(/\x1b\](?:0|1|2);([^\x07\x1b]*?)(?:\x07|\x1b\\)/);
      if (titleMatch && titleMatch[1]) {
        session.terminalTitle = titleMatch[1].trim();
        verboseLog(`📺 [TerminalService] Terminal title: "${session.terminalTitle}"`);
      }

      // PTY chunk boundaries have no semantic meaning. Preserve every byte for the
      // native terminal renderer; filtering "duplicate" echo bytes deletes legitimate
      // output when a wrapped command never arrives as one complete chunk.
      const normalized = this.normalizeTerminalChunk(data);
      if (!normalized) {
        return;
      }
      this.notifyRawStreamSubscribers(session.windowId, data);
      const sequence = this.appendToBacklog(session, normalized, true);
      session.lastActivity = new Date();
      this.broadcastToSubscribers(session, normalized, true, sequence, data);
      void this.processPtyDataForCommandState(session, normalized, data);
    });

    pty.onExit(({ exitCode, signal }) => {
      session.lastExitCode = exitCode ?? 0;
      session.lastExitSignal = signal ?? 0;
      const exitMessage =
        signal != null
          ? `Process terminated by signal ${signal}`
          : `Process exited with code ${exitCode ?? 0}`;
      console.warn(`⚠️ [TerminalService] PTY exited for ${session.windowId}`, {
        sessionId: session.sessionId,
        exitCode: exitCode ?? null,
        signal: signal ?? null,
        workingDirectory: session.workingDirectory,
        executionMode: session.executionMode,
      });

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

  ensureInteractivePty(windowId: string): boolean {
    const session = this.getSession(windowId);
    if (!session) {
      return false;
    }

    if (session.isActive && session.pty) {
      return true;
    }
    if (!session.isActive && session.pty) {
      session.isActive = true;
      session.lastActivity = new Date();
      return true;
    }

    if (session.executionMode !== 'unrestricted' && session.executionMode !== 'container') {
      return false;
    }

    try {
      const pty = this.ensurePty(session);
      return Boolean(pty && session.isActive);
    } catch (error) {
      console.warn(
        `⚠️ [TerminalService] Failed to restore interactive PTY for ${session.windowId}:`,
        error
      );
      return false;
    }
  }

  hasInitialPtyOutput(windowId: string): boolean {
    return this.getSession(windowId)?.initialPtyOutputSeen === true;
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
        session.windowId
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
        session.windowId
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

  private async restoreCommandHistory(session: TerminalSession): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }
    try {
      const baseKey = this.getSessionStorageBase(
        session.agentId,
        session.sessionId,
        session.windowId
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
        const needsCompaction =
          commandHistory.length > TerminalService.MAX_COMMAND_HISTORY ||
          commandHistory.some(
            entry =>
              typeof entry.rawOutput === 'string' ||
              (typeof entry.output === 'string' &&
                entry.output.length > TerminalService.MAX_COMMAND_HISTORY_OUTPUT_CHARS)
          );
        session.commandHistory = commandHistory;
        this.compactCommandHistory(session);
        if (needsCompaction) {
          await this.storageManager.put(baseKey, 'command-history', session.commandHistory);
        }
        verboseLog(
          `✅ [TerminalService] Restored ${session.commandHistory.length} compact command history entries for ${session.windowId}`
        );
        session.activeCommandEntryId = undefined;
        session.activeCommandStarted = false;
        session.activeCommandCreatedAt = undefined;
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
        session.windowId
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
    // BUGFIX: Enhanced validation to prevent empty or malformed chunks
    // from causing terminal corruption
    if (!chunk || chunk.length === 0) {
      return session.terminalSequence ?? 0;
    }

    const normalized = alreadyNormalized ? chunk : this.normalizeTerminalChunk(chunk);
    if (!normalized) {
      return null;
    }
    const existingBacklog = session.ptyBacklog ?? '';
    let combined =
      existingBacklog && existingBacklog.length > 0 ? existingBacklog + normalized : normalized;
    if (normalized.includes('\b')) {
      const rendered = Array.from(existingBacklog);
      for (const char of normalized) {
        if (char === '\b') {
          const renderedText = rendered.join('');
          if (!/\x1b\[[0-9;?]*[ -/]*[@-~]$/.test(renderedText)) {
            rendered.pop();
          }
        } else {
          rendered.push(char);
        }
      }
      combined = rendered.join('');
    }

    // BUGFIX: Actually assign the combined backlog back to the session!
    // Without this, ptyBacklog stays empty and terminal streams are blank.
    session.ptyBacklog =
      combined.length > TerminalService.MAX_PTY_BACKLOG_CHARS
        ? combined.slice(-TerminalService.MAX_PTY_BACKLOG_CHARS)
        : combined;

    // Increment sequence number for each chunk
    session.terminalSequence = (session.terminalSequence ?? 0) + 1;

    // Schedule backlog persistence
    this.scheduleBacklogPersist(session);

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
      rawChunk: rawChunk ?? normalized,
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

  private notifyRawStreamSubscribers(windowId: string, chunk: string): void {
    if (!chunk) {
      return;
    }
    const session = this.sessions.get(windowId);
    if (session) {
      this.appendRawBacklog(session, chunk);
    }

    const subscribers = this.rawStreamSubscribers.get(windowId);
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

  private async processPtyDataForCommandState(
    session: TerminalSession,
    normalizedChunk: string,
    rawChunk: string
  ): Promise<void> {
    const activeCommandId = session.activeCommandEntryId;

    if (normalizedChunk) {
      await this.processTerminalChunk(session, normalizedChunk, activeCommandId);
    }

    const hasPromptMarker = rawChunk.includes('\x1b]133;A');
    const hasCommandStartMarker = rawChunk.includes('\x1b]133;C');
    const hasCommandEndMarker = rawChunk.includes('\x1b]133;D;');

    if (hasCommandStartMarker && activeCommandId) {
      session.activeCommandStarted = true;
    }

    if (!hasPromptMarker && !hasCommandEndMarker) {
      return;
    }

    const flushEvents = session.streamParser.flush(activeCommandId);
    if (flushEvents.length) {
      await this.recordTerminalEvents(session, flushEvents);
    }

    if (session.activeCommandEntryId && !hasCommandEndMarker) {
      return;
    }

    await this.recordTerminalEvents(session, [
      {
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        timestamp: Date.now(),
        type: 'prompt',
        text: '',
        raw: rawChunk,
        commandId: activeCommandId,
      },
    ]);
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

  /**
   * V8 may represent String#slice results as views over the original backing string. Copy the
   * bounded tail so a small terminal history entry cannot retain a multi-hundred-megabyte PTY
   * chunk after a noisy command or generation handoff.
   */
  private copyBoundedTerminalTail(value: string, maxChars: number): string {
    if (maxChars <= 0 || value.length === 0) {
      return '';
    }
    const tail = value.length > maxChars ? value.slice(-maxChars) : value;
    return Buffer.from(tail, 'utf8').toString('utf8');
  }

  private compactTerminalEvent(event: TerminalEvent): TerminalEvent {
    return {
      ...event,
      text: this.copyBoundedTerminalTail(event.text, TerminalService.MAX_EVENT_FIELD_CHARS),
      ...(typeof event.raw === 'string'
        ? {
            raw: this.copyBoundedTerminalTail(event.raw, TerminalService.MAX_EVENT_FIELD_CHARS),
          }
        : {}),
    };
  }

  private async recordTerminalEvents(
    session: TerminalSession,
    events: TerminalEvent[]
  ): Promise<void> {
    if (!events.length) {
      return;
    }

    for (const event of events) {
      session.eventHistory.push(this.compactTerminalEvent(event));

      switch (event.type) {
        case 'command_output':
          if (event.commandId && event.commandId === session.activeCommandEntryId) {
            session.activeCommandStarted = true;
          }
          if (event.commandId && event.text.trim().length > 0) {
            await this.appendOutputToCommandEntry(session, event.commandId, event.text, event.raw);
          }
          break;
        case 'job_status':
          if (event.commandId && event.commandId === session.activeCommandEntryId) {
            session.activeCommandStarted = true;
          }
          break;
        case 'prompt':
          const isExplicitCommandEnd = event.raw?.includes('\x1b]133;D;') === true;
          const completedCommandId = session.activeCommandEntryId;
          if (
            !completedCommandId ||
            (session.activeCommandStarted &&
              (isExplicitCommandEnd || (event.raw?.trim().length ?? 0) > 0))
          ) {
            if (completedCommandId) {
              const completedEntry = session.commandHistory.find(
                historyEntry => historyEntry.id === completedCommandId
              );
              if (completedEntry) {
                const exitCodeMatch = event.raw?.match(/\x1b\]133;D;(-?\d+)/);
                if (exitCodeMatch) {
                  completedEntry.exitCode = Number.parseInt(exitCodeMatch[1]!, 10);
                }
                if (session.activeCommandCreatedAt) {
                  completedEntry.duration = Date.now() - session.activeCommandCreatedAt;
                }
              }
            }
            session.activeCommandEntryId = undefined;
            session.activeCommandStarted = false;
            session.activeCommandCreatedAt = undefined;
            session.streamParser.setLastCommand(undefined);
          }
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
        session.windowId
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

    const normalized = this.copyBoundedTerminalTail(
      text.replace(/\r/g, ''),
      TerminalService.MAX_PTY_BACKLOG_CHARS
    );
    const existing = this.copyBoundedTerminalTail(
      entry.output ?? '',
      TerminalService.MAX_PTY_BACKLOG_CHARS
    );
    const needsSeparator =
      existing.length > 0 && !existing.endsWith('\n') && !normalized.startsWith('\n');
    const separator = needsSeparator ? '\n' : '';
    const outputPrefixBudget = Math.max(
      0,
      TerminalService.MAX_PTY_BACKLOG_CHARS - normalized.length - separator.length
    );
    const outputPrefix = this.copyBoundedTerminalTail(existing, outputPrefixBudget);
    entry.output = this.copyBoundedTerminalTail(
      `${outputPrefix}${separator}${normalized}`,
      TerminalService.MAX_PTY_BACKLOG_CHARS
    );

    const rawTail = this.copyBoundedTerminalTail(
      raw ?? text,
      TerminalService.MAX_PTY_BACKLOG_CHARS
    );
    const existingRaw = this.copyBoundedTerminalTail(
      entry.rawOutput ?? '',
      Math.max(0, TerminalService.MAX_PTY_BACKLOG_CHARS - rawTail.length)
    );
    entry.rawOutput = this.copyBoundedTerminalTail(
      `${existingRaw}${rawTail}`,
      TerminalService.MAX_PTY_BACKLOG_CHARS
    );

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
  ): { agentId: string; sessionId: string; streamId: string } | null {
    const agentId = session.agentId?.trim();
    const sessionId = session.sessionId?.trim();
    if (!agentId || !sessionId) {
      // Log detailed session state to help debug why context is missing
      console.warn(
        `⚠️ [TerminalService] getTerminalStreamContext returning null - missing context:`,
        {
          agentId: agentId || 'MISSING',
          sessionId: sessionId || 'MISSING',
          windowId: session.windowId,
          isActive: session.isActive,
          hasPty: !!session.pty,
          executionMode: session.executionMode,
          profileId: session.profileId,
          createdAt: session.createdAt?.toISOString(),
          shell: session.shell,
        }
      );
      return null;
    }

    const terminalKey =
      (session.windowId && session.windowId.trim().length > 0
        ? session.windowId.trim()
        : sessionId) ?? sessionId;
    const streamId = this.resolveCachedStreamId(session, terminalKey);

    return { agentId, sessionId, streamId };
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

    // Terminal IDs are already safe (alphanumeric + hyphens)
    session.streamContextCache = {
      streamId: normalizedKey,
      terminalKey: normalizedKey,
    };
    return normalizedKey;
  }

  private buildTerminalBacklogPath(agentId: string, sessionId: string, streamId: string): string {
    return `/session-assets/sessions/${sessionId}/terminal-assets/${streamId}.ansi`;
  }

  private async publishTerminalEvent(
    session: TerminalSession,
    event: Pick<LiveStream, 'frame' | 'timestamp'>
  ): Promise<void> {
    if (session.privacyMode === 'private') {
      return;
    }

    const context = this.getTerminalStreamContext(session);
    if (!context) {
      return;
    }

    const windowName = session.displayName?.trim() || session.windowId;
    const timestamp = event.timestamp ?? Date.now();

    // Write backlog to asset file and get path
    const backlogPath = session.ptyBacklog
      ? this.writeTerminalBacklogAsset(
          context.agentId,
          context.sessionId,
          context.streamId,
          session.ptyBacklog
        )
      : null;

    // Build terminal frame pointing to asset file
    const terminalFrame = backlogPath
      ? {
          type: 'terminal' as const,
          path: backlogPath,
          format: 'ansi' as const,
          timestamp,
        }
      : null;

    const payload: LiveStream = {
      streamId: context.streamId,
      sessionId: context.sessionId,
      agentId: context.agentId,
      appId: 'terminal',
      appName: 'Terminal',
      windowId: session.windowId || context.streamId,
      windowName,
      frame: event.frame,
      timestamp,
      // Include terminal frame with full backlog
      frames: terminalFrame ? [terminalFrame] : undefined,
    };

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

    if (session.privacyMode === 'private') {
      return;
    }

    if (VERBOSE_PROVIDER_LOGS) {
      const chunkPreview = chunk.length > 80 ? `${chunk.substring(0, 80)}…` : chunk;
      verboseLog(
        `[TerminalService] Broadcasting chunk for ${session.windowId}: ${JSON.stringify(chunkPreview)}`
      );
    }

    const context = this.getTerminalStreamContext(session);
    if (!context) {
      return;
    }

    const isFirstChunk = !this.activeTerminalStreams.has(context.streamId);
    if (isFirstChunk) {
      this.activeTerminalStreams.add(context.streamId);

      // Persist terminal stream to state.json so it survives app restarts
      if (context.agentId && context.sessionId) {
        const now = Date.now();
        const windowName = session.displayName?.trim() || session.windowId;

        // Write initial chunk to asset file and get path
        const chunkPath = this.writeTerminalBacklogAsset(
          context.agentId,
          context.sessionId,
          context.streamId,
          chunk
        );

        const snapshot: LiveStream = {
          streamId: context.streamId,
          sessionId: context.sessionId,
          agentId: context.agentId,
          appId: 'terminal',
          appName: 'Terminal',
          windowId: session.windowId,
          windowName,
          timestamp: now,
          updatedAt: now,
          status: 'running',
          // Include terminal frame pointing to asset file
          frames: chunkPath
            ? [
                {
                  type: 'terminal' as const,
                  path: chunkPath,
                  format: 'ansi' as const,
                  timestamp: now,
                },
              ]
            : undefined,
        };
        await this.liveStreamControllerService.persistStreamSnapshot({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId: context.streamId,
          streamType: 'terminal',
          snapshot,
        });
      }
    }

    const windowId = session.windowId;

    // Accumulate chunks in buffer instead of immediately publishing
    const currentBuffer = this.streamChunkBuffers.get(windowId) || '';
    this.streamChunkBuffers.set(windowId, currentBuffer + chunk);

    const currentRawBuffer = this.rawStreamBuffers.get(windowId) || '';
    this.rawStreamBuffers.set(windowId, currentRawBuffer + (rawChunk ?? chunk));

    // Set up flush timer if not already scheduled
    if (!this.streamFlushTimers.has(windowId)) {
      const flushTimer = setTimeout(() => {
        void this.flushStreamBuffer(session);
      }, TerminalService.STREAM_FLUSH_INTERVAL_MS);
      this.streamFlushTimers.set(windowId, flushTimer);
    }
  }

  private async flushStreamBuffer(session: TerminalSession): Promise<void> {
    const windowId = session.windowId;
    const context = this.getTerminalStreamContext(session);
    if (!context) {
      this.streamChunkBuffers.delete(windowId);
      this.streamFlushTimers.delete(windowId);
      return;
    }

    const bufferedChunk = this.streamChunkBuffers.get(windowId);
    if (!bufferedChunk || bufferedChunk.length === 0) {
      this.streamFlushTimers.delete(windowId);
      return;
    }

    // Clear buffer and timer
    this.streamChunkBuffers.delete(windowId);
    this.streamFlushTimers.delete(windowId);
    const rawBuffer = this.rawStreamBuffers.get(windowId) || '';
    this.rawStreamBuffers.delete(windowId);

    // Publish batched chunk
    await this.publishTerminalEvent(session, {
      frame: bufferedChunk,
      timestamp: Date.now(),
    });
  }

  private static stripAglitQueryMarkerLines(chunk: string): string {
    if (!chunk || !chunk.includes('__AGLIT_QUERY_')) {
      return chunk;
    }

    return chunk
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter(
        line =>
          !TerminalService.AGLIT_QUERY_MARKER_LINE_PATTERN.test(line.replace(/\r/g, '').trim())
      )
      .join('\n');
  }

  private normalizeTerminalChunk(chunk: string): string {
    if (!chunk) {
      return '';
    }

    const visibleChunk = TerminalService.stripAglitQueryMarkerLines(chunk);
    if (!visibleChunk) {
      return '';
    }

    // Replace CRLF with LF, otherwise leave the chunk untouched so TUIs can manage
    // their own escape sequences without interference.
    return visibleChunk.replace(/\r\n/g, '\n');
  }

  private async handleTerminalStop(session: TerminalSession, frame: string): Promise<void> {
    const context = this.getTerminalStreamContext(session);
    if (!context) {
      return;
    }

    const windowId = session.windowId;

    // Clear the flush timer FIRST to prevent race condition where timer fires
    // during the await below and causes duplicate/lost events
    const timer = this.streamFlushTimers.get(windowId);
    if (timer) {
      clearTimeout(timer);
      this.streamFlushTimers.delete(windowId);
    }

    // Flush any remaining buffered chunks before stopping
    const bufferedChunk = this.streamChunkBuffers.get(windowId);
    if (bufferedChunk && bufferedChunk.length > 0) {
      await this.publishTerminalEvent(session, {
        frame: bufferedChunk,
        timestamp: Date.now(),
      });
    }

    // Clean up buffers (timer already cleared above)
    this.streamChunkBuffers.delete(windowId);
    this.rawStreamBuffers.delete(windowId);
    this.activeTerminalStreams.delete(context.streamId);

    // Persist the final state as "ended"
    if (context.agentId && context.sessionId) {
      const now = Date.now();
      const windowName = session.displayName?.trim() || session.windowId;

      // Write backlog to asset file and get path
      const backlogPath = session.ptyBacklog
        ? this.writeTerminalBacklogAsset(
            context.agentId,
            context.sessionId,
            context.streamId,
            session.ptyBacklog
          )
        : null;

      const snapshot: LiveStream = {
        streamId: context.streamId,
        sessionId: context.sessionId,
        agentId: context.agentId,
        appId: 'terminal',
        appName: 'Terminal',
        windowId: session.windowId,
        windowName,
        timestamp: now,
        updatedAt: now,
        status: 'ended',
        // Include terminal frame pointing to asset file
        frames: backlogPath
          ? [
              {
                type: 'terminal' as const,
                path: backlogPath,
                format: 'ansi' as const,
                timestamp: now,
              },
            ]
          : undefined,
      };
      void this.liveStreamControllerService.persistStreamSnapshot({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId: context.streamId,
        streamType: 'terminal',
        snapshot,
      });
    }

    await this.publishTerminalEvent(session, {
      frame,
      timestamp: Date.now(),
    });
  }

  getTerminalBacklog(windowId: string): string {
    const session = this.sessions.get(windowId);
    if (!session) {
      return '';
    }
    return this.stripExitMarkers(session.ptyBacklog || '');
  }

  /**
   * Returns the latest in-memory backlog for persistence workflows.
   * Skips private terminals so we don't leak their output to disk.
   */
  getLiveTerminalBacklogForPersistence(windowId: string): string | null {
    if (!windowId) {
      return null;
    }
    const normalizedId = this.normalizeTerminalId(windowId);
    const session =
      this.sessions.get(normalizedId) ??
      (normalizedId !== windowId ? this.sessions.get(windowId) : undefined);
    if (!session || session.privacyMode === 'private') {
      return null;
    }
    const backlog = this.stripExitMarkers(session.rawPtyBacklog ?? session.ptyBacklog ?? '');
    return backlog && backlog.length > 0 ? backlog : null;
  }

  hasLiveSession(windowId: string): boolean {
    const session = this.sessions.get(windowId);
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
      `⚠️ [TerminalService] Session ${windowId} marked active but has no live PTY/process/container`
    );
    session.isActive = false;
    return false;
  }

  private async resolveAgentIdForTerminal(
    windowId: string,
    sessionId: string,
    providedAgentId?: string
  ): Promise<string | undefined> {
    if (providedAgentId && providedAgentId.trim().length > 0) {
      return providedAgentId.trim();
    }

    const activeSession = this.sessions.get(windowId);
    if (activeSession?.agentId) {
      return activeSession.agentId;
    }

    try {
      const storageNamespace = `sessions/${sessionId}/terminals/${windowId}/terminal`;
      const metadata = await this.storageManager.get(storageNamespace, 'metadata');
      if (metadata && typeof (metadata as { agentId?: unknown }).agentId === 'string') {
        return (metadata as { agentId: string }).agentId;
      }
    } catch (error) {
      console.warn(
        '⚠️ [TerminalService] Failed to resolve agent id for terminal:',
        windowId,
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
    windowId: string
  ): Promise<{ content: string; sequence: number; updatedAt?: string; rawContentBase64?: string }> {
    const baseKey = this.getSessionStorageBase(agentId, sessionId, windowId);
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
      console.warn(`⚠️ [TerminalService] Failed to load persisted backlog for ${windowId}:`, error);
      const fallbackContent = await this.buildCommandHistoryBacklog(baseKey);
      return {
        content: this.stripExitMarkers(fallbackContent),
        sequence: 0,
        rawContentBase64: undefined,
      };
    }
  }

  async getTerminalHistoryRecord(
    windowId: string,
    sessionId?: string,
    agentId?: string,
    options?: TerminalHistoryReadOptions
  ): Promise<TerminalHistoryRecord> {
    const projectContent = (
      content: string
    ): Pick<
      TerminalHistoryRecord,
      'content' | 'totalContentLength' | 'contentStartOffset' | 'hasOlderContent'
    > => {
      let projected = content;
      const totalContentLength = content.length;
      const tailBytes =
        typeof options?.tailBytes === 'number' && Number.isFinite(options.tailBytes)
          ? Math.max(0, Math.trunc(options.tailBytes))
          : 0;
      if (tailBytes > 0 && projected.length > tailBytes) {
        projected = projected.slice(-tailBytes);
      }
      const maxLines =
        typeof options?.maxLines === 'number' && Number.isFinite(options.maxLines)
          ? Math.max(0, Math.trunc(options.maxLines))
          : 0;
      if (maxLines > 0) {
        const lines = projected.split('\n');
        if (lines.length > maxLines) {
          projected = lines.slice(-maxLines).join('\n');
        }
      }
      const contentStartOffset = Math.max(0, totalContentLength - projected.length);
      return {
        content: projected,
        totalContentLength,
        contentStartOffset,
        hasOlderContent: contentStartOffset > 0,
      };
    };

    const activeSession = this.sessions.get(windowId);
    if (activeSession) {
      const rawValue = activeSession.rawPtyBacklog ?? activeSession.ptyBacklog ?? '';
      const visibleContent = this.stripExitMarkers(activeSession.ptyBacklog ?? '');
      const projected = projectContent(visibleContent);
      const rawContentBase64 =
        rawValue && rawValue.length > 0 && !projected.hasOlderContent
          ? Buffer.from(rawValue, 'utf8').toString('base64')
          : undefined;
      return {
        windowId,
        sessionId: activeSession.sessionId,
        agentId: activeSession.agentId,
        ...projected,
        sequence: activeSession.terminalSequence ?? 0,
        updatedAt: activeSession.lastActivity?.toISOString(),
        rawContent: rawContentBase64,
        rawContentEncoding: rawContentBase64 ? 'base64' : undefined,
      };
    }

    const resolvedSessionId = sessionId || this.sessionIdByTerminal.get(windowId) || windowId;
    const resolvedAgentId = await this.resolveAgentIdForTerminal(
      windowId,
      resolvedSessionId,
      agentId
    );

    if (!resolvedAgentId) {
      return {
        windowId,
        sessionId: resolvedSessionId,
        content: '',
        sequence: 0,
      };
    }

    const persisted = await this.loadPersistedTerminalHistory(
      resolvedAgentId,
      resolvedSessionId,
      windowId
    );

    return {
      windowId,
      sessionId: resolvedSessionId,
      agentId: resolvedAgentId,
      ...projectContent(persisted.content),
      sequence: persisted.sequence,
      updatedAt: persisted.updatedAt,
      rawContent: options?.tailBytes || options?.maxLines ? undefined : persisted.rawContentBase64,
      rawContentEncoding:
        options?.tailBytes || options?.maxLines || !persisted.rawContentBase64
          ? undefined
          : 'base64',
    };
  }

  async getTerminalBacklogSnapshot(
    windowId: string,
    sessionId: string,
    agentId?: string
  ): Promise<string> {
    // Normalize to raw format (terminal-uuid) in case sanitized format (terminal_uuid) was passed
    const normalizedTerminalId = this.normalizeTerminalId(windowId);

    if (normalizedTerminalId !== windowId) {
      verboseLog(
        `🔄 [TerminalService] Normalized terminal ID: ${windowId} → ${normalizedTerminalId}`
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
    windowId: string,
    sessionId: string | undefined,
    handler: (payload: TerminalStreamChunkPayload) => void,
    options: { replayBacklog?: boolean } = {}
  ): () => void {
    const session = this.sessions.get(windowId);
    const shouldReplayBacklog = options.replayBacklog !== false;

    if (!session) {
      // Session is no longer active – replay saved backlog to the subscriber.
      if (shouldReplayBacklog) {
        this.getTerminalHistoryRecord(windowId, sessionId ?? windowId)
          .then(record => {
            let replayContent = record.content;
            if (
              record.rawContent &&
              record.rawContentEncoding === 'base64' &&
              typeof record.rawContent === 'string'
            ) {
              try {
                replayContent = Buffer.from(record.rawContent, 'base64').toString('utf8');
              } catch (error) {
                console.warn(
                  `⚠️ [TerminalService] Failed to decode raw replay backlog for ${windowId}:`,
                  error
                );
              }
            }
            if (replayContent && replayContent.length > 0) {
              handler({
                chunk: replayContent,
                sequence: record.sequence ?? 0,
                rawChunk: replayContent,
              });
            }
          })
          .catch(error => {
            console.warn(`⚠️ [TerminalService] Failed to load backlog for ${windowId}:`, error);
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
      const backlog = this.stripExitMarkers(session.rawPtyBacklog ?? session.ptyBacklog ?? '');
      if (backlog.length > 0) {
        handler({
          chunk: backlog,
          sequence: session.terminalSequence ?? 0,
          rawChunk: backlog,
        });
      }
    }

    // Ensure PTY is initialized for live updates, but don't throw if unavailable.
    try {
      this.ensurePty(session);
    } catch (error) {
      console.warn(`⚠️ [TerminalService] PTY unavailable for session ${windowId}:`, error);
    }

    return () => {
      session.streamSubscribers?.delete(subscriberId);
    };
  }

  addRawStreamSubscriber(
    windowId: string,
    handler: (chunk: string) => void,
    options: { replayBacklog?: boolean } = {}
  ): () => void {
    const shouldReplayBacklog = options.replayBacklog !== false;
    const session = this.sessions.get(windowId);

    if (!session) {
      return () => {};
    }

    let subscribers = this.rawStreamSubscribers.get(windowId);
    if (!subscribers) {
      subscribers = new Set();
      this.rawStreamSubscribers.set(windowId, subscribers);
    }
    subscribers.add(handler);

    if (shouldReplayBacklog) {
      const backlog = session.rawPtyBacklog ?? session.ptyBacklog ?? '';
      if (backlog.length > 0) {
        handler(backlog);
      }
    }

    return () => {
      const existingSet = this.rawStreamSubscribers.get(windowId);
      if (!existingSet) {
        return;
      }
      existingSet.delete(handler);
      if (existingSet.size === 0) {
        this.rawStreamSubscribers.delete(windowId);
      }
    };
  }

  private resolveActiveTerminalSession(terminalOrSessionId: string): {
    session: TerminalSession | undefined;
    windowId: string;
  } {
    let windowId = terminalOrSessionId;
    let session = this.sessions.get(windowId);

    if (!session) {
      const latestForSession = this.latestTerminalBySession.get(terminalOrSessionId);
      if (latestForSession) {
        windowId = latestForSession;
        session = this.sessions.get(windowId);
      }
    }

    if (!session) {
      const owningSessionId = this.sessionIdByTerminal.get(terminalOrSessionId);
      if (owningSessionId) {
        const fallbackTerminalId = this.latestTerminalBySession.get(owningSessionId);
        if (fallbackTerminalId) {
          windowId = fallbackTerminalId;
          session = this.sessions.get(windowId);
        }
      }
    }

    if (!session && terminalOrSessionId.includes(':')) {
      const [baseId] = terminalOrSessionId.split(':');
      if (baseId && baseId.length > 0) {
        const latestForSession = this.latestTerminalBySession.get(baseId);
        if (latestForSession) {
          windowId = latestForSession;
          session = this.sessions.get(windowId);
        }
        if (!session) {
          const owningSessionId = this.sessionIdByTerminal.get(baseId);
          if (owningSessionId) {
            const fallbackTerminalId = this.latestTerminalBySession.get(owningSessionId);
            if (fallbackTerminalId) {
              windowId = fallbackTerminalId;
              session = this.sessions.get(windowId);
            }
          }
        }
      }
    }

    return { session, windowId };
  }

  writeToTerminal(windowId: string, data: string): void {
    const { session, windowId: resolvedId } = this.resolveActiveTerminalSession(windowId);
    if (!session) {
      throw new Error(`Session ${windowId} not found`);
    }
    const pty = this.ensurePty(session);
    if (!pty) {
      throw new Error(`Interactive terminal not available for session ${windowId}`);
    }
    if (data.includes('\n') || data.includes('\r')) {
      this.assertCommandResourceSafe(data);
    }
    pty.write(data);
    if (resolvedId !== windowId) {
      this.sessionIdByTerminal.set(windowId, session.sessionId);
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
      session.windowId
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
    terminals.add(session.windowId);
    this.latestTerminalBySession.set(resolvedSessionId, session.windowId);
    this.sessionIdByTerminal.set(session.windowId, resolvedSessionId);
    this.refreshTerminalDisplayNames(resolvedSessionId);
  }

  private ensureTerminalDisplayName(session: TerminalSession): string {
    const sessionId = session.sessionId?.trim();
    if (!sessionId) {
      return 'Terminal';
    }

    const cached = this.terminalDisplayNames.get(session.windowId);
    if (cached) {
      return cached;
    }

    let terminals = this.terminalsBySession.get(sessionId);
    if (!terminals) {
      terminals = new Set();
      this.terminalsBySession.set(sessionId, terminals);
    }

    if (!terminals.has(session.windowId)) {
      terminals.add(session.windowId);
    }

    this.refreshTerminalDisplayNames(sessionId);
    return this.terminalDisplayNames.get(session.windowId) ?? 'Terminal';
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

    terminals.delete(session.windowId);
    this.terminalDisplayNames.delete(session.windowId);
    this.sessionIdByTerminal.delete(session.windowId);

    if (this.latestTerminalBySession.get(sessionId) === session.windowId) {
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
    for (const windowId of terminals.values()) {
      this.terminalDisplayNames.set(windowId, `Terminal #${index++}`);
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
        ['sessions', sessionId, 'terminals'],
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

      const storagePath = this.storageManager.getFullFilePath([], { ensureParent: false });
      const sessionsPath = path.join(storagePath, 'sessions');

      if (!existsSync(sessionsPath)) {
        verboseLog(
          'ℹ️ [TerminalService] No sessions directory found, skipping session restoration'
        );
        return;
      }

      let restoredCount = 0;
      let reconnectedCount = 0;

      const sessionDirs = readdirSync(sessionsPath);

      for (const sessionId of sessionDirs) {
        const sessionPath = path.join(sessionsPath, sessionId);
        const terminalsPath = path.join(sessionPath, 'terminals');
        if (!existsSync(terminalsPath)) continue;

        let agentId = 'root-agent';
        try {
          const sessionConfigPath = path.join(sessionPath, 'session-config.json');
          if (existsSync(sessionConfigPath)) {
            const sessionConfig = JSON.parse(readFileSync(sessionConfigPath, 'utf-8')) as {
              agentId?: unknown;
            };
            if (typeof sessionConfig.agentId === 'string' && sessionConfig.agentId.trim()) {
              agentId = sessionConfig.agentId.trim();
            }
          }
        } catch {
          // Keep the root-agent fallback for older terminal-only records.
        }

        const terminalDirs = readdirSync(terminalsPath);

        for (const windowId of terminalDirs) {
          try {
            // Skip if session already exists in memory
            if (this.sessions.has(windowId)) {
              continue;
            }

            const baseKey = this.getSessionStorageBase(agentId, sessionId, windowId);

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
              windowId,
              displayName:
                typeof metadata?.displayName === 'string' && metadata.displayName.trim().length > 0
                  ? metadata.displayName.trim()
                  : windowId,
              sessionId,
              agentId,
              commandHistory: [],
              eventHistory: [],
              workingDirectory:
                typeof metadata?.workingDirectory === 'string'
                  ? metadata.workingDirectory
                  : os.homedir(),
              executionMode: metadata?.executionMode === 'container' ? 'container' : 'unrestricted',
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
              activeCommandStarted: false,
              activeCommandCreatedAt: undefined,
              streamParser: new TerminalStreamParser(),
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
            const isLive = this.hasLiveSession(windowId);

            if (isLive) {
              // Reconnect to live PTY
              session.isActive = true;
              reconnectedCount++;
              verboseLog(`✅ [TerminalService] Reconnected to live PTY session: ${windowId}`);
            } else {
              // Mark as inactive - history only
              session.isActive = false;
              verboseLog(`📜 [TerminalService] Restored history-only session: ${windowId}`);
            }

            this.sessions.set(windowId, session);
            restoredCount++;
          } catch (err) {
            console.warn(`⚠️ [TerminalService] Failed to restore terminal ${windowId}:`, err);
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

  // ============================================================================
  // OSA (External) Terminal Support
  // These methods provide access to external terminal windows (Terminal.app, iTerm2, etc.)
  // on macOS through AppleScript automation.
  // ============================================================================

  /**
   * Lazily initialize the desktop automation terminal provider (macOS only)
   */
  private getOsaProvider(): DesktopAutomationTerminalProvider | null {
    if (this.osaProviderInitialized) {
      return this.osaTerminalProvider;
    }

    this.osaProviderInitialized = true;

    if (process.platform !== 'darwin') {
      return null;
    }

    try {
      const {
        DesktopAutomationTerminalProvider,
      } = require('./desktop-automation-terminal-provider');
      this.osaTerminalProvider = container.resolve(DesktopAutomationTerminalProvider);
      console.log('🍎 [TerminalService] Desktop automation terminal provider initialized');
    } catch (error) {
      console.warn(
        '⚠️ [TerminalService] Desktop automation terminal provider not available:',
        error
      );
    }

    return this.osaTerminalProvider;
  }

  /**
   * Check if a terminal ID refers to an OSA (external) terminal session
   */
  isOsaTerminal(windowId: string | undefined): boolean {
    if (!windowId) return false;
    return windowId.startsWith('osa-terminal-') || windowId.startsWith('external-');
  }

  /**
   * Check if OSA terminal support is available
   */
  isOsaAvailable(): boolean {
    return process.platform === 'darwin' && this.getOsaProvider() !== null;
  }

  /**
   * List all open terminal windows on the system
   */
  async listOpenTerminals(): Promise<ExternalTerminalWindow[]> {
    const provider = this.getOsaProvider();
    if (!provider) {
      return [];
    }
    return provider.listOpenTerminals();
  }

  /**
   * Attach to an existing external terminal window
   */
  async attachToExternalTerminal(
    windowId: string,
    options?: { agentId?: string; sessionId?: string }
  ): Promise<TerminalSessionInfo | null> {
    const provider = this.getOsaProvider();
    if (!provider) {
      throw new Error('OSA terminal is only available on macOS');
    }
    return provider.attachToWindow(windowId, options);
  }

  /**
   * Create a new external terminal window
   */
  async createExternalTerminal(options?: {
    terminalApp?: 'terminal' | 'iterm2';
    workingDirectory?: string;
    agentId?: string;
    sessionId?: string;
  }): Promise<TerminalSessionInfo | null> {
    const provider = this.getOsaProvider();
    if (!provider) {
      throw new Error('OSA terminal is only available on macOS');
    }
    return provider.createSession(options);
  }

  /**
   * Read content from an external terminal session
   */
  async readExternalTerminalContent(
    sessionIdOrTerminalId: string,
    options?: { maxLines?: number }
  ): Promise<TerminalReadResult> {
    const provider = this.getOsaProvider();
    if (!provider) {
      return { success: false, error: 'OSA terminal is only available on macOS' };
    }

    // Find by session ID or terminal ID
    let sessionInfo = provider.getSessionInfo(sessionIdOrTerminalId);
    if (!sessionInfo) {
      const sessions = provider.listSessions();
      sessionInfo = sessions.find(s => s.windowId === sessionIdOrTerminalId) || null;
    }

    if (!sessionInfo) {
      return {
        success: false,
        error: `External terminal session ${sessionIdOrTerminalId} not found`,
      };
    }

    return provider.readContent(sessionInfo.sessionId, options);
  }

  /**
   * Type text into an external terminal session
   */
  async typeInExternalTerminal(
    sessionIdOrTerminalId: string,
    text: string,
    options?: { pressEnter?: boolean; delay?: number }
  ): Promise<TerminalTypeResult> {
    const provider = this.getOsaProvider();
    if (!provider) {
      return { success: false, error: 'OSA terminal is only available on macOS' };
    }

    // Find by session ID or terminal ID
    let sessionInfo = provider.getSessionInfo(sessionIdOrTerminalId);
    if (!sessionInfo) {
      const sessions = provider.listSessions();
      sessionInfo = sessions.find(s => s.windowId === sessionIdOrTerminalId) || null;
    }

    if (!sessionInfo) {
      return {
        success: false,
        error: `External terminal session ${sessionIdOrTerminalId} not found`,
      };
    }

    return provider.type(sessionInfo.sessionId, text, options);
  }

  /**
   * Get information about an external terminal session
   */
  getExternalTerminalSession(sessionIdOrTerminalId: string): TerminalSessionInfo | null {
    const provider = this.getOsaProvider();
    if (!provider) {
      return null;
    }

    // Find by session ID or terminal ID
    let sessionInfo = provider.getSessionInfo(sessionIdOrTerminalId);
    if (!sessionInfo) {
      const sessions = provider.listSessions();
      sessionInfo = sessions.find(s => s.windowId === sessionIdOrTerminalId) || null;
    }

    return sessionInfo;
  }

  /**
   * List all attached external terminal sessions
   */
  listExternalTerminalSessions(): TerminalSessionInfo[] {
    const provider = this.getOsaProvider();
    if (!provider) {
      return [];
    }
    return provider.listSessions();
  }

  /**
   * Close an external terminal session (detaches, doesn't close the window)
   */
  async closeExternalTerminalSession(sessionIdOrTerminalId: string): Promise<void> {
    const provider = this.getOsaProvider();
    if (!provider) {
      return;
    }

    // Find by session ID or terminal ID
    let sessionInfo = provider.getSessionInfo(sessionIdOrTerminalId);
    if (!sessionInfo) {
      const sessions = provider.listSessions();
      sessionInfo = sessions.find(s => s.windowId === sessionIdOrTerminalId) || null;
    }

    if (sessionInfo) {
      await provider.closeSession(sessionInfo.sessionId);
    }
  }

  /**
   * Get the desktop automation terminal provider for direct access (use sparingly)
   * Prefer using the TerminalService methods instead.
   * @internal
   */
  getOsaTerminalProvider(): DesktopAutomationTerminalProvider | null {
    return this.getOsaProvider();
  }
}
