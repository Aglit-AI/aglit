import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import { AgentConfig, PathManager, TerminalSecuritySettings } from '@aglit-ai/types';

import { TerminalService } from '../core/terminal-service';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { TerminalProfileService } from '../profile/terminal-profile-service';
import type {
  ProviderAdapter,
  StreamEventContext,
  StreamEventResult,
} from './adapters/base-adapter';
import { ClaudeAdapter } from './adapters/claude-adapter';
import { CodexAdapter } from './adapters/codex-adapter';

export type ProviderIdentifier = 'claude' | 'codex';

export interface ProviderInvocationRequest {
  provider: ProviderIdentifier;
  agentId: string;
  sessionId: string;
  sessionPath: string;
  prompt?: string;
  launchInteractiveTerminal?: boolean;
  agentConfig?: AgentConfig | null;
  providerArgs?: string[];
  additionalEnv?: Record<string, string>;
  workingDirectory?: string;
}

export interface ProviderInvocationHandle {
  provider: ProviderIdentifier;
  stdout: EventEmitter;
  stderr: EventEmitter;
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  onError: (listener: (error: Error) => void) => void;
  kill: (signal?: NodeJS.Signals) => void;
  cleanup: () => Promise<void>;
  pid?: number;
  displayCommand: string;
  requiresContainer: boolean;
  write?: (chunk: string) => void;
  resize?: (dimensions: { cols: number; rows: number }) => void;
}

interface ContainerPlan {
  runtime: 'podman' | 'docker';
  containerName: string;
  exec: string;
  args: string[];
  displayCommand: string;
  cleanup: () => Promise<void>;
  terminate: (signal?: NodeJS.Signals) => Promise<void>;
}

interface SanitizedArgs {
  cliArgs: string[];
  isInteractive: boolean;
  interactivePreferred: boolean;
}

interface CommandSpec {
  commandExecutable: string;
  commandArgs: string[];
}

// Helper function for writing config files
function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

interface ProviderInvocationRegistryEntry {
  process?: { kill: (signal?: NodeJS.Signals) => void };
  agentId: string;
  startTime: number;
  sessionId?: string;
  writeEvent?: (event: Record<string, unknown>) => void;
  terminate?: (signal?: NodeJS.Signals) => void;
}

const activeProviderInvocations = new Map<string, ProviderInvocationRegistryEntry>();

export function registerProviderInvocation(
  streamId: string,
  entry: ProviderInvocationRegistryEntry
): void {
  if (!streamId) {
    return;
  }
  activeProviderInvocations.set(streamId, entry);
}

export function unregisterProviderInvocation(streamId: string): void {
  if (!streamId) {
    return;
  }
  activeProviderInvocations.delete(streamId);
}

export function killProviderInvocation(
  streamId: string,
  signal: NodeJS.Signals = 'SIGTERM'
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    console.log(
      `⚠️ [ProviderInvocationRegistry] No active process found for streamId: ${streamId}`
    );
    return false;
  }

  const { process, agentId, terminate } = entry;

  try {
    console.log(
      `🛑 [ProviderInvocationRegistry] Killing CLI process for agent ${agentId}, streamId: ${streamId}`
    );

    if (typeof terminate === 'function') {
      terminate(signal);
    }

    if (process && typeof process.kill === 'function') {
      process.kill(signal);
      setTimeout(() => {
        if (activeProviderInvocations.has(streamId)) {
          console.log(
            `⚠️ [ProviderInvocationRegistry] Force killing process for streamId: ${streamId}`
          );
          try {
            process.kill('SIGKILL');
          } catch (killError) {
            console.warn(
              '⚠️ [ProviderInvocationRegistry] Failed to force kill process:',
              killError
            );
          }
        }
      }, 2000);
    }

    return true;
  } catch (error) {
    console.error(
      `❌ [ProviderInvocationRegistry] Failed to kill process for streamId ${streamId}:`,
      error
    );
    return false;
  }
}

export function findInvocationBySessionId(
  sessionId: string | undefined
): { streamId: string; entry: ProviderInvocationRegistryEntry } | undefined {
  if (!sessionId) {
    return undefined;
  }

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      return { streamId, entry };
    }
  }
  return undefined;
}

export function emitEventToProcess(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry || typeof entry.writeEvent !== 'function') {
    return false;
  }

  try {
    entry.writeEvent(event);
    return true;
  } catch (error) {
    console.warn('⚠️ [ProviderInvocationRegistry] Failed to emit event to process:', error);
    return false;
  }
}

export function emitEventToSession(
  sessionId: string | undefined,
  event: Record<string, unknown>
): boolean {
  const result = findInvocationBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return emitEventToProcess(result.streamId, event);
}

export function killProcessBySessionId(
  sessionId: string | undefined,
  signal: NodeJS.Signals = 'SIGTERM'
): boolean {
  const result = findInvocationBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return killProviderInvocation(result.streamId, signal);
}

@injectable()
export class ProviderInvocationService {
  private readonly codexAdapter: CodexAdapter;
  private readonly claudeAdapter: ClaudeAdapter;

  constructor(
    @inject('AgentManagementService')
    private readonly agentManagementService: AgentManagementService,
    @inject('TerminalProfileService')
    private readonly terminalProfileService: TerminalProfileService,
    @inject('TerminalService') private readonly terminalService: TerminalService
  ) {
    this.codexAdapter = new CodexAdapter();
    this.claudeAdapter = new ClaudeAdapter();
  }

  private getProviderAdapter(provider: ProviderIdentifier): ProviderAdapter {
    switch (provider) {
      case 'claude':
        return this.claudeAdapter;
      case 'codex':
        return this.codexAdapter;
      default:
        throw new Error(`Unsupported provider: ${provider}`);
    }
  }

  handleStreamEvent(
    provider: ProviderIdentifier,
    event: any,
    context: StreamEventContext
  ): StreamEventResult | null {
    const adapter = this.getProviderAdapter(provider);
    if (typeof adapter.handleStreamEvent !== 'function') {
      return null;
    }

    try {
      return adapter.handleStreamEvent(event, context) ?? null;
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationService] handleStreamEvent error for provider ${provider}:`,
        error
      );
      return null;
    }
  }

  async prewarmContainerResources(_params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    containerId: string;
    containerRuntime: 'podman' | 'docker';
    containerWorkingDirectory: string;
    hostWorkingDirectory?: string;
  }): Promise<void> {
    // No-op: host-executed providers no longer require bridge prewarming
    return;
  }

  async cleanupPrewarmedResources(_sessionId: string): Promise<void> {
    // No-op: bridge resources are no longer created
    return;
  }

  async startInvocation(request: ProviderInvocationRequest): Promise<ProviderInvocationHandle> {
    const { agentId, sessionId, sessionPath, workingDirectory, prompt, additionalEnv } = request;

    const agentConfig = request.agentConfig ?? (await this.safeFetchAgent(agentId));

    // Provider Precedence:
    // CLI/API request provider takes precedence over agent config.
    // This allows users to override agent defaults when testing or using different providers.
    // Agent config serves as fallback only.
    const agentProvider = agentConfig?.provider as 'claude' | 'codex' | undefined;
    const effectiveProvider = request.provider || agentProvider || 'claude';

    if (agentProvider && agentProvider !== request.provider) {
      console.log(
        `🔄 [ProviderInvocationService] Agent ${agentId} configured to use provider: ${agentProvider}, but using requested provider: ${request.provider} (CLI/API takes precedence)`
      );
    }

    const provider = effectiveProvider;
    const cwd = workingDirectory ? path.resolve(workingDirectory) : path.resolve(sessionPath);

    if (!fsExistsSync(sessionPath)) {
      throw new Error(`Session path does not exist: ${sessionPath}`);
    }

    // Create symlink to agent's assets folder in session directory
    await this.ensureAgentAssetsSymlink(sessionPath, agentId);

    const baseEnv = this.buildBaseEnv(sessionPath, sessionId, additionalEnv);
    if (process.env.AGLIT_DEBUG_CLI === '1') {
      baseEnv.RUST_BACKTRACE = baseEnv.RUST_BACKTRACE || '1';
    }
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const appPath = PathManager.getAppInstallationPath();
    const mcpStandalonePath = PathManager.getMCPStandalonePath();

    return await this.startInvocationViaTerminal({
      request,
      agentConfig,
      cwd,
      baseEnv,
      nodeExecutable,
      appPath,
      mcpStandalonePath,
    });
  }

  private async startInvocationViaTerminal(params: {
    request: ProviderInvocationRequest;
    agentConfig: AgentConfig | null | undefined;
    cwd: string;
    baseEnv: NodeJS.ProcessEnv;
    nodeExecutable: string;
    appPath: string;
    mcpStandalonePath: string;
  }): Promise<ProviderInvocationHandle> {
    const {
      request,
      cwd,
      baseEnv,
      nodeExecutable,
      appPath,
      mcpStandalonePath,
      agentConfig,
    } = params;

    const { provider, agentId, sessionId, sessionPath, prompt, launchInteractiveTerminal } =
      request;

    console.log(
      `🚀 [ProviderInvocationService] Starting provider invocation for ${sessionId} using ${provider} (host execution)`
    );

    const terminalProfileSummary = await this.buildTerminalProfileSummary(agentConfig, sessionPath);
    const effectivePrompt = this.mergePromptWithTerminalSummary(prompt, terminalProfileSummary);

    const providerArgs = this.computeProviderArgs(provider, request.providerArgs ?? []);

    const adapter = this.getProviderAdapter(provider);
    const sanitized = adapter.sanitizeArgs(providerArgs, effectivePrompt);
    const commandSpec = adapter.getCommandSpec(nodeExecutable, sanitized);
    const { commandExecutable, commandArgs } = commandSpec;
    const isInteractive = sanitized.isInteractive;

    const shouldLaunchTerminal =
      Boolean(launchInteractiveTerminal) && process.env.AGLIT_INTERACTIVE_TERMINAL_LAUNCHED !== '1';

    const invocationEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      AGLIT_MCP_USE_LOCAL_SERVICES: '1',
    };

    const appNodeModules = path.join(appPath, 'node_modules');
    if (!invocationEnv.NODE_PATH && fsExistsSync(appNodeModules)) {
      invocationEnv.NODE_PATH = appNodeModules;
    }

    if (terminalProfileSummary) {
      invocationEnv.AGLIT_TERMINAL_PROFILE_SUMMARY = terminalProfileSummary;
    }

    const displayCommand = `${commandExecutable} ${this.stringifyArgs(commandArgs)}`;
    const hostEnv: NodeJS.ProcessEnv = {
      ...invocationEnv,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_PATH_HOST: sessionPath,
      PWD: cwd,
    };

    const providerEnv = adapter.buildEnvironment({
      sessionPath,
      sessionId,
      agentId,
      workingDirectory: cwd,
      terminalProfileSummary,
    });
    Object.assign(hostEnv, providerEnv);

    hostEnv.CI = hostEnv.CI || '1';
    hostEnv.CLAUDE_DISABLE_TUI = '1';

    adapter.prepareSession(agentId, sessionId, sessionPath, cwd);

    const configEnv: Record<string, string> = {
      AGLIT_MCP_USE_LOCAL_SERVICES: '1',
    };
    for (const [key, value] of Object.entries(providerEnv)) {
      if (typeof value === 'string') {
        configEnv[key] = value;
      }
    }
    if (terminalProfileSummary) {
      configEnv.AGLIT_TERMINAL_PROFILE_SUMMARY = terminalProfileSummary;
    }

    adapter.writeConfigToHost({
      agentId,
      sessionId,
      sessionPath,
      mcpStandalonePath,
      appPath,
      hostHomeDir: os.homedir(),
      env: configEnv,
    });

    if (isInteractive && shouldLaunchTerminal) {
      return this.startHostInteractiveSession({
        provider,
        commandExecutable,
        commandArgs,
        cwd,
        env: hostEnv,
        launchTerminal: shouldLaunchTerminal,
      });
    }

    console.log(
      `🚀 [ProviderInvocationService] Spawning host invocation for ${sessionId} (${displayCommand})`
    );

    return this.spawnInvocation({
      provider,
      command: commandExecutable,
      args: commandArgs,
      env: hostEnv,
      cwd,
      displayCommand,
      cleanupFn: async () => {},
      terminateFn: async () => {},
      requiresContainer: false,
    });
  }

  private computeProviderArgs(provider: ProviderIdentifier, baseArgs: string[]): string[] {
    const args = [...baseArgs];
    const enforceMcpOnly = true;

    const hasFlag = (candidates: string[]): boolean =>
      args.some(arg => candidates.some(flag => arg === flag || arg.startsWith(`${flag}=`)));

    if (provider === 'claude') {
      if (enforceMcpOnly && !hasFlag(['--allowed-tools', '--allowedTools'])) {
        args.push('--allowed-tools=MCP');
      }

      if (enforceMcpOnly) {
        const claudeDisallowed = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "Task", "TodoWrite"].join(',');
        args.push(`--disallowed-tools=${claudeDisallowed}`);
      }

      return args;
    }

    if (provider === 'codex') {
      if (!hasFlag(['--sandbox'])) {
        args.push('--sandbox=workspace-write');
      }

      const ensureConfigOverride = (key: string, value: string) => {
        const directMatch = args.some(arg => arg.startsWith('--config=') || arg.startsWith('-c='));
        if (directMatch) {
          for (const arg of args) {
            if ((arg.startsWith('--config=') || arg.startsWith('-c=')) && arg.includes(`${key}=`)) {
              return;
            }
          }
        }

        for (let i = 0; i < args.length; i++) {
          const current = args[i];
          if (current === '--config' || current === '-c') {
            const next = args[i + 1];
            if (typeof next === 'string' && next.startsWith(`${key}=`)) {
              return;
            }
            i += 1;
          }
        }

        args.push('--config', `${key}=${value}`);
      };

      if (enforceMcpOnly) {
        ensureConfigOverride('experimental_use_exec_command_tool', 'false');
        ensureConfigOverride('experimental_use_unified_exec_tool', 'false');
      }

      return args;
    }

    return args;
  }

  private async safeFetchAgent(agentId: string): Promise<AgentConfig | null> {
    try {
      return await this.agentManagementService.getAgent(agentId);
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to fetch agent config:', error);
      return null;
    }
  }

  private mergePromptWithTerminalSummary(
    prompt: string | undefined,
    summary: string | null
  ): string | undefined {
    if (!summary || summary.trim().length === 0) {
      return prompt;
    }

    const trimmedSummary = summary.trim();
    if (typeof prompt === 'string' && this.promptAlreadyContainsSummary(prompt, trimmedSummary)) {
      return prompt;
    }

    if (typeof prompt === 'string' && prompt.length > 0) {
      return `${trimmedSummary}\n\n${prompt}`;
    }

    return trimmedSummary;
  }

  private promptAlreadyContainsSummary(prompt: string, summary: string): boolean {
    const normalizedPrompt = prompt.trimStart();
    if (normalizedPrompt.startsWith(summary)) {
      return true;
    }

    const normalizedSummary = summary.replace(/\r\n/g, '\n');
    const normalizedPromptSummary = normalizedPrompt.replace(/\r\n/g, '\n');
    return normalizedPromptSummary.startsWith(normalizedSummary);
  }

  private async resolveTerminalSecuritySettings(
    agentConfig?: AgentConfig | null
  ): Promise<TerminalSecuritySettings | null> {
    if (!agentConfig) {
      return null;
    }

    const terminalProfileId = agentConfig.securityConfig?.terminalProfileId;
    if (terminalProfileId) {
      try {
        const profile = await this.terminalProfileService.getProfile(terminalProfileId);
        const profileSettings = profile?.settings?.securitySettings;
        if (profileSettings) {
          return profileSettings;
        }
      } catch (error) {
        console.warn(
          `⚠️ [ProviderInvocationService] Failed to load terminal profile ${terminalProfileId}:`,
          error
        );
      }
    }

    const configWithSettings = agentConfig as AgentConfig & {
      securitySettings?: TerminalSecuritySettings | null;
    };
    if (configWithSettings.securitySettings) {
      return configWithSettings.securitySettings;
    }

    return null;
  }

  private formatList(values: string[] | undefined, fallbackLabel: string): string {
    if (!values || values.length === 0) {
      return fallbackLabel;
    }
    if (values.includes('*')) {
      return 'All locations';
    }
    return values.join(', ');
  }

  private formatCommands(values: string[] | undefined): string {
    if (!values || values.length === 0) {
      return 'Default safe commands';
    }
    if (values.includes('*')) {
      return 'All commands allowed';
    }
    if (values.length <= 12) {
      return values.join(', ');
    }
    const head = values.slice(0, 12).join(', ');
    return `${head}, … (+${values.length - 12} more)`;
  }

  private formatPortMappings(
    mappings: Array<{ hostPort: number; containerPort: number; protocol?: string }> | undefined
  ): string {
    if (!mappings || mappings.length === 0) {
      return 'No forwarded ports';
    }
    const rendered = mappings.map(mapping => {
      const protocol = mapping.protocol?.toLowerCase() === 'udp' ? '/udp' : '';
      return `${mapping.hostPort}:${mapping.containerPort}${protocol}`;
    });
    if (rendered.length <= 8) {
      return rendered.join(', ');
    }
    return `${rendered.slice(0, 8).join(', ')}, … (+${rendered.length - 8} more)`;
  }

  private describeNetworkAccess(value: string | undefined): string {
    switch (value) {
      case 'host':
        return 'Host network (full access to host interfaces)';
      case 'none':
        return 'Isolated network (no external connectivity)';
      case 'proxy':
      default:
        return 'Proxy via host networking (uses same VPN/proxy as host)';
    }
  }

  private async buildTerminalProfileSummary(
    agentConfig: AgentConfig | null | undefined,
    sessionPath: string
  ): Promise<string | null> {
    const securitySettings = await this.resolveTerminalSecuritySettings(agentConfig);
    if (!securitySettings) {
      const defaultSummary = [
        'Environment policies:',
        `- Working directory: ${sessionPath} (session workspace)`,
        '- Read access: session workspace only',
        '- Write access: session workspace only',
        '- Allowed commands: default safe commands',
        '- Network: Proxy via host networking (default)',
        '- Forwarded ports: No forwarded ports',
      ].join('\n');
      return defaultSummary;
    }

    const workingDirectory =
      securitySettings.workingDirectory?.trim() || `${sessionPath} (session workspace)`;
    const readLabel = this.formatList(
      securitySettings.allowedReadDirectories,
      'Default session directories'
    );
    const writeLabel = this.formatList(
      securitySettings.allowedWriteDirectories,
      'Default session directories'
    );
    const commandLabel = this.formatCommands(securitySettings.allowedCommands);
    const networkLabel = this.describeNetworkAccess(securitySettings.networkAccess);
    const portsLabel = this.formatPortMappings(securitySettings.portMappings);

    return [
      'Environment policies:',
      `- Working directory: ${workingDirectory}`,
      `- Read access: ${readLabel}`,
      `- Write access: ${writeLabel}`,
      `- Allowed commands: ${commandLabel}`,
      `- Network: ${networkLabel}`,
      `- Forwarded ports: ${portsLabel}`,
    ].join('\n');
  }

  private spawnInvocation(options: {
    provider: ProviderIdentifier;
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    cwd: string;
    displayCommand: string;
    cleanupFn: () => Promise<void>;
    terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
    requiresContainer: boolean;
  }): ProviderInvocationHandle {
    const {
      provider,
      command,
      args,
      env,
      cwd,
      displayCommand,
      cleanupFn,
      terminateFn,
      requiresContainer,
    } = options;

    const effectiveEnv: NodeJS.ProcessEnv = { ...env };

    if (process.env.AGLIT_DEBUG_CLI === '1') {
      console.log(
        `[ProviderInvocationService] spawnInvocation -> provider=${provider}, requiresContainer=${requiresContainer}, command=${displayCommand}`
      );
    }

    const createCursorResponder = (writer: ((payload: string) => void) | null, context: string) => {
      if (!writer) {
        return (_chunk: string | Buffer) => {};
      }

      let pending = false;
      const probe = '\u001b[6n';

      return (chunk: string | Buffer) => {
        const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        if (!data.includes(probe) || pending) {
          return;
        }

        pending = true;
        setImmediate(() => {
          try {
            writer('\u001b[1;1R');
          } catch (error) {
            if (process.env.AGLIT_DEBUG_CLI === '1') {
              console.warn(
                `[ProviderInvocationService] Failed to respond to cursor probe (${context}):`,
                error
              );
            }
          } finally {
            pending = false;
          }
        });
      };
    };

    const stdoutEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();
    const exitEmitter = new EventEmitter();

    (stdoutEmitter as any).setEncoding = () => {};
    (stderrEmitter as any).setEncoding = () => {};

    let cleanedUp = false;
    const cleanup = async () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      try {
        await cleanupFn();
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationService] Cleanup error:', error);
      }
    };

    const handleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      exitEmitter.emit('exit', code, signal);
      stdoutEmitter.emit('close');
      stderrEmitter.emit('close');
      void cleanup();
    };

    let write: ((chunk: string) => void) | undefined;
    let resize: ((dimensions: { cols: number; rows: number }) => void) | undefined;

    const child = spawn(command, args, {
      cwd,
      env: effectiveEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const pid = child.pid ?? undefined;

    const respondToCursor = child.stdin
      ? createCursorResponder((payload: string) => {
          try {
            child.stdin!.write(payload);
          } catch (error) {
            if (process.env.AGLIT_DEBUG_CLI === '1') {
              console.warn(
                '⚠️ [ProviderInvocationService] Failed to write stdio cursor reply:',
                error
              );
            }
          }
        }, 'stdio')
      : (_chunk: string | Buffer) => {};

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      let paused = false;

      // Track backpressure from consumers
      const pauseStdout = () => {
        if (!paused && child.stdout) {
          child.stdout.pause();
          paused = true;
        }
      };

      const resumeStdout = () => {
        if (paused && child.stdout) {
          child.stdout.resume();
          paused = false;
        }
      };

      child.stdout.on('data', (chunk: string | Buffer) => {
        respondToCursor(chunk);

        // Emit data, check if consumers need us to slow down
        const shouldPause = !stdoutEmitter.emit(
          'data',
          typeof chunk === 'string' ? chunk : chunk.toString()
        );
        if (shouldPause) {
          pauseStdout();
        }
      });

      // Allow consumers to signal when they're ready for more data
      (stdoutEmitter as any).pause = pauseStdout;
      (stdoutEmitter as any).resume = resumeStdout;
    }

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string | Buffer) => {
        stderrEmitter.emit('data', chunk.toString());
      });
    }

    child.on('error', (error: Error) => {
      stderrEmitter.emit('data', error.message);
      handleExit(null, null);
      exitEmitter.emit('error', error);
    });

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      handleExit(code, signal);
    });

    const kill = (signal?: NodeJS.Signals) => {
      try {
        child.kill(signal);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationService] Failed to kill process:', error);
      }
      void terminateFn(signal);
    };

    if (child.stdin) {
      child.stdin.setDefaultEncoding?.('utf8');
      write = (chunk: string) => {
        if (!child.stdin || child.stdin.destroyed) {
          return;
        }
        try {
          child.stdin.write(chunk);
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationService] Failed to write to process stdin:', error);
        }
      };
    }

    return {
      provider,
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => {
        exitEmitter.on('exit', listener);
      },
      kill,
      cleanup,
      pid,
      displayCommand,
      onError: (listener: (error: Error) => void) => {
        exitEmitter.on('error', listener);
      },
      requiresContainer,
      write,
      resize,
    };
  }

  private buildBaseEnv(
    sessionPath: string,
    sessionId: string,
    additionalEnv?: Record<string, string>
  ): NodeJS.ProcessEnv {
    const base: Record<string, string> = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_AI_PATH: PathManager.getAppInstallationPath(),
      AGLIT_CLI_EMBEDDED: '1',
      IS_AGLIT_DESKTOP_APP_SESSION: 'true',
      PYTHONUNBUFFERED: '1',
      NODE_NO_READLINE: '1',
    };

    if (!base.TERM) {
      base.TERM = 'dumb';
    }
    if (!base.AGLIT_SUPPRESS_STORAGE_LOGS) {
      base.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    }

    if (additionalEnv) {
      for (const [key, value] of Object.entries(additionalEnv)) {
        if (typeof value === 'string') {
          base[key] = value;
        }
      }
    }

    return base;
  }

  private filterStringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }
    return result;
  }

  private startHostInteractiveSession(params: {
    provider: ProviderIdentifier;
    commandExecutable: string;
    commandArgs: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    launchTerminal: boolean;
  }): ProviderInvocationHandle {
    const { provider, commandExecutable, commandArgs, cwd, env, launchTerminal } = params;
    const { spawn } = require('child_process');
    const filteredEnv = this.filterStringEnv(env);

    const child = spawn(commandExecutable, commandArgs, {
      cwd,
      env: filteredEnv,
      stdio: 'inherit',
    });

    const stdoutEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();
    const exitEmitter = new EventEmitter();
    let cleaned = false;

    const cleanup = async () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
    };

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      exitEmitter.emit('exit', code, signal);
    });

    child.on('error', (error: Error) => {
      exitEmitter.emit('error', error);
    });

    if (launchTerminal) {
      process.env.AGLIT_INTERACTIVE_TERMINAL_LAUNCHED = '1';
    }

    return {
      provider,
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      onExit: listener => {
        exitEmitter.on('exit', listener);
      },
      onError: listener => {
        exitEmitter.on('error', listener);
      },
      kill: (signal?: NodeJS.Signals) => {
        try {
          child.kill(signal);
        } catch {
          /* ignore */
        }
      },
      cleanup,
      pid: child.pid ?? undefined,
      displayCommand: `${commandExecutable} ${this.stringifyArgs(commandArgs)}`,
      requiresContainer: false,
      write: undefined,
      resize: undefined,
    };
  }

  private stringifyArgs(args: string[]): string {
    return args.map(arg => (arg.includes(' ') ? this.escapeShellArg(arg) : arg)).join(' ');
  }

  private escapeShellArg(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  /**
   * Create a symlink from the session directory to the agent's assets folder
   * This allows tools to access agent assets via a relative path
   */
  private async ensureAgentAssetsSymlink(sessionPath: string, agentId: string): Promise<void> {
    try {
      const aglitHome = path.join(os.homedir(), '.aglit-ai');
      const agentAssetsDir = path.join(aglitHome, 'agents', agentId, 'assets');
      const symlinkPath = path.join(sessionPath, 'agent_assets');

      // Create agent assets directory if it doesn't exist
      if (!fsExistsSync(agentAssetsDir)) {
        fs.mkdirSync(agentAssetsDir, { recursive: true });
      }

      // Check if symlink already exists
      if (fsExistsSync(symlinkPath)) {
        // Check if it's a valid symlink pointing to the correct location
        try {
          const linkTarget = fs.readlinkSync(symlinkPath);
          if (path.resolve(linkTarget) === path.resolve(agentAssetsDir)) {
            // Symlink is already correct
            return;
          }
          // Remove incorrect symlink
          fs.unlinkSync(symlinkPath);
        } catch (readlinkError) {
          // Not a symlink or broken symlink, remove it
          try {
            fs.unlinkSync(symlinkPath);
          } catch {
            // Ignore
          }
        }
      }

      // Create the symlink
      fs.symlinkSync(agentAssetsDir, symlinkPath, 'dir');
      console.log(
        `🔗 [ProviderInvocationService] Created symlink: ${symlinkPath} -> ${agentAssetsDir}`
      );
    } catch (error) {
      console.warn(`⚠️ [ProviderInvocationService] Failed to create agent assets symlink:`, error);
    }
  }
}

function fsExistsSync(target: string): boolean {
  try {
    return require('fs').existsSync(target);
  } catch {
    return false;
  }
}
