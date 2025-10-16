import type { ChildProcess } from 'child_process';
import { execSync, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import { AgentConfig, PathManager, TerminalSecuritySettings } from '@aglit-ai/types';

import {
  CONTAINER_CLAUDE_USER,
  CONTAINER_CLAUDE_USER_HOME_DIR,
  CONTAINER_CODEX_USER,
  CONTAINER_CODEX_USER_HOME_DIR,
  CONTAINER_SESSION_ROOT,
} from '../core/container-paths';
import type { ContainerUserContext } from '../core/container-service';
import {
  TerminalService,
  type TerminalSecurityOptions,
  type TerminalSession,
} from '../core/terminal-service';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { TerminalProfile, TerminalProfileService } from '../profile/terminal-profile-service';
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

interface ContainerRequirement {
  useContainer: boolean;
  runtime: 'podman' | 'docker';
  profileId?: string;
  settings?: TerminalSecuritySettings | null;
}

interface McpBridgeHandle {
  port: number;
  token: string;
  cleanup: () => Promise<void>;
}

interface McpBridgePaths {
  hostBridgeEntryPath: string;
  hostStandalonePath: string;
  containerBridgeEntryPath: string;
  containerStandalonePath: string;
  containerNodePath?: string;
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
  private containerOverrideLogged = false;
  private readonly codexAdapter: CodexAdapter;
  // Registry to keep bridge handles alive for the session lifetime
  private readonly activeBridges = new Map<string, McpBridgeHandle>();
  private readonly bridgeLocks = new Map<string, Promise<void>>();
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

  private async withBridgeLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.bridgeLocks.get(sessionId);
    let release: () => void = () => {};
    const current = new Promise<void>(resolve => {
      release = resolve;
    });
    this.bridgeLocks.set(sessionId, current);
    if (previous) {
      let envFilePath: string | undefined;
      try {
        await previous;
      } catch {
        // ignore errors from previous holders
      }
    }
    try {
      return await fn();
    } finally {
      release();
      if (this.bridgeLocks.get(sessionId) === current) {
        this.bridgeLocks.delete(sessionId);
      }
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

  /**
   * Ensure MCP bridge exists for a session/agent
   * Called when opening interactive terminals or starting provider invocations
   */
  async ensureMcpBridgeForSession(params: {
    provider: ProviderIdentifier;
    agentId: string;
    sessionId: string;
    sessionPath: string;
    additionalEnv?: Record<string, string>;
  }): Promise<McpBridgeHandle> {
    const { provider, agentId, sessionId, sessionPath, additionalEnv } = params;

    // Check if bridge already exists
    const existing = this.activeBridges.get(sessionId);
    if (existing) {
      console.log(
        `♻️  [DEBUG] Reusing existing MCP bridge for session ${sessionId} on port ${existing.port}`
      );
      return existing;
    }

    // Build environment
    const baseEnv = this.buildBaseEnv(sessionPath, sessionId, additionalEnv);
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const mcpStandalonePath = PathManager.getMCPStandalonePath();
    const bridgeHostList =
      process.env.AGLIT_MCP_BRIDGE_HOSTS ||
      'host.containers.internal,host.docker.internal,docker.for.mac.host.internal,gateway.containers.internal,127.0.0.1';

    console.log(
      `🔍 [DEBUG] Creating MCP bridge for ${provider} session ${sessionId}, agent ${agentId}...`
    );
    const bridgeHandle = await this.startMcpBridge({
      agentId,
      sessionId,
      sessionPath,
      baseEnv,
      nodeExecutable,
      mcpServerPath: mcpStandalonePath,
    });
    console.log(`✅ [DEBUG] MCP bridge started successfully on port ${bridgeHandle.port}`);

    // Store in registry
    this.activeBridges.set(sessionId, bridgeHandle);
    console.log(`📝 [DEBUG] Stored bridge handle for session ${sessionId} in registry`);

    return bridgeHandle;
  }

  async prewarmContainerResources(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    containerId: string;
    containerRuntime: 'podman' | 'docker';
    containerWorkingDirectory: string;
    hostWorkingDirectory?: string;
  }): Promise<void> {
    const { sessionId, sessionPath, hostWorkingDirectory } = params;

    try {
      const mcpStandalonePath = PathManager.getMCPStandalonePath();
      const mcpBridgeEntryPath = PathManager.getMCPBridgeEntryPath();

      this.ensureMcpBridgeAssets({
        hostHomeDir: os.homedir(),
        mcpStandalonePath,
        mcpBridgeEntryPath,
        cwd: hostWorkingDirectory ?? sessionPath,
      });
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationService] Failed to stage MCP assets for session ${sessionId}:`,
        error
      );
    }
  }

  async cleanupPrewarmedResources(sessionId: string): Promise<void> {
    const bridgeHandle = this.activeBridges.get(sessionId);
    if (!bridgeHandle) {
      return;
    }

    try {
      console.log(`🧹 [DEBUG] Cleaning up prewarmed MCP bridge for session ${sessionId}`);
      await bridgeHandle.cleanup();
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationService] Failed to cleanup MCP bridge for session ${sessionId}:`,
        error
      );
    } finally {
      this.activeBridges.delete(sessionId);
    }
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
    const requirement = await this.resolveContainerRequirement(agentConfig);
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
    const mcpBridgeEntryPath = PathManager.getMCPBridgeEntryPath();
    const bridgeHostList =
      process.env.AGLIT_MCP_BRIDGE_HOSTS ||
      'host.containers.internal,host.docker.internal,docker.for.mac.host.internal,gateway.containers.internal,127.0.0.1';

    return await this.startInvocationViaTerminal({
      request,
      agentConfig,
      requirement,
      cwd,
      baseEnv,
      nodeExecutable,
      appPath,
      mcpStandalonePath,
      mcpBridgeEntryPath,
      bridgeHostList,
    });
  }

  private async startInvocationViaTerminal(params: {
    request: ProviderInvocationRequest;
    agentConfig: AgentConfig | null | undefined;
    requirement: ContainerRequirement;
    cwd: string;
    baseEnv: NodeJS.ProcessEnv;
    nodeExecutable: string;
    appPath: string;
    mcpStandalonePath: string;
    mcpBridgeEntryPath: string;
    bridgeHostList: string;
  }): Promise<ProviderInvocationHandle> {
    const {
      request,
      requirement,
      cwd,
      baseEnv,
      nodeExecutable,
      appPath,
      mcpStandalonePath,
      mcpBridgeEntryPath,
      bridgeHostList,
      agentConfig,
    } = params;

    const { provider, agentId, sessionId, sessionPath, prompt, launchInteractiveTerminal } =
      request;

    return await this.withBridgeLock(sessionId, async () => {
      console.log(`🚀 [ProviderInvocationService] Starting container invocation for ${sessionId} (provider ${provider})`);

      const providerArgs = this.computeProviderArgs(
        provider,
        request.providerArgs ?? [],
        agentConfig ?? null
      );

      const adapter = this.getProviderAdapter(provider);
      const sanitized = adapter.sanitizeArgs(providerArgs, prompt);
      const commandSpec = adapter.getCommandSpec(requirement.useContainer, nodeExecutable, sanitized);
      const { commandExecutable, commandArgs } = commandSpec;
      const isInteractive = sanitized.isInteractive;
      const terminalCommand = [commandExecutable, ...commandArgs]
        .map(arg => (arg.includes(' ') ? `"${arg}"` : arg))
        .join(' ');
      const hostHomeDir = os.homedir();

      const requiresBridge = provider === 'claude' || provider === 'codex';
      let stagedBridgePaths: McpBridgePaths | null = null;

      if (requiresBridge) {
        console.log(`🔄 [ProviderInvocationService] Preparing MCP bridge assets for ${sessionId}`);
        stagedBridgePaths = this.ensureMcpBridgeAssets({
          hostHomeDir,
          mcpStandalonePath,
          mcpBridgeEntryPath,
          cwd,
        });
        if (process.env.AGLIT_DEBUG_CLI === '1') {
          console.log('[ProviderInvocationService] Staged MCP assets:', stagedBridgePaths);
        }
      }

      const containerSessionPath = requirement.useContainer ? '/workspace' : sessionPath;

      const invocationEnv: NodeJS.ProcessEnv = { ...baseEnv };
      if (requiresBridge) {
        delete invocationEnv.AGLIT_MCP_USE_LOCAL_SERVICES;
      } else {
        invocationEnv.AGLIT_MCP_USE_LOCAL_SERVICES = '1';
      }
      let bridgeHandle: McpBridgeHandle | null = null;

      if (requiresBridge) {
        invocationEnv.AGLIT_NODE_PATH = 'node';
        invocationEnv.AGLIT_MCP_BRIDGE_HOSTS = bridgeHostList;

        const hostStandalonePath = mcpStandalonePath;
        const hostBridgeEntryPath = mcpBridgeEntryPath;
        const containerStandalonePath = requirement.useContainer
          ? (stagedBridgePaths?.containerStandalonePath ?? hostStandalonePath)
          : hostStandalonePath;
        const containerBridgeEntryPath = requirement.useContainer
          ? (stagedBridgePaths?.containerBridgeEntryPath ?? hostBridgeEntryPath)
          : hostBridgeEntryPath;

        invocationEnv.AGLIT_MCP_ORIGINAL_PATH = hostStandalonePath;
        invocationEnv.AGLIT_MCP_ORIGINAL_CONTAINER_PATH = containerStandalonePath;
        invocationEnv.AGLIT_MCP_ORIGINAL_NODE = nodeExecutable;
        invocationEnv.AGLIT_MCP_BRIDGE_ENTRY_PATH = hostBridgeEntryPath;
        invocationEnv.AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH = containerBridgeEntryPath;

        const hostNodePath = path.join(cwd, 'node_modules');
        if (fsExistsSync(hostNodePath)) {
          invocationEnv.NODE_PATH = hostNodePath;
        }

        invocationEnv.SERVER_HOST = 'localhost';

        const existingBridge = this.activeBridges.get(sessionId) ?? null;
        if (existingBridge) {
          console.log(`♻️ [ProviderInvocationService] Reusing MCP bridge for ${sessionId} on port ${existingBridge.port}`);
          bridgeHandle = existingBridge;
        }

        // Note: Bridge creation moved to ensureTerminalContainerSession()
        // It will be created there if requiresBridge is true
      }

      const shouldLaunchTerminal =
        Boolean(launchInteractiveTerminal) && process.env.AGLIT_INTERACTIVE_TERMINAL_LAUNCHED !== '1';

      if (isInteractive && !requirement.useContainer) {
        const hostHandle = this.startHostInteractiveSession({
          provider,
          commandExecutable,
          commandArgs,
          cwd,
          env: invocationEnv,
          bridgeHandle,
          launchTerminal: shouldLaunchTerminal,
        });
        return hostHandle;
      }

      if (requirement.useContainer) {
        const containerEnvBase: NodeJS.ProcessEnv = {
          ...invocationEnv,
        };

        let envFilePath: string | undefined;
        try {
          // Create terminal session with MCP bridge if needed
          console.log(`🛠️ [ProviderInvocationService] Requesting container session for ${sessionId} (bridge=${requiresBridge})`);
          const sessionProvision = await this.ensureTerminalContainerSession(
            {
              sessionId,
              agentId,
              cwd,
              requirement,
            },
            undefined,
            true,
            undefined,
            requiresBridge,
            requiresBridge
              ? {
                  provider,
                  sessionPath,
                  baseEnv: { ...invocationEnv },
                  nodeExecutable,
                  mcpServerPath: mcpStandalonePath,
                  bridgeHostList,
                }
              : undefined
          );

          const terminalSession = sessionProvision.session;
          console.log(`✅ [ProviderInvocationService] Container session ready for ${sessionId} (container ${terminalSession.containerSession?.containerId ?? "unknown"})`);
          bridgeHandle = sessionProvision.bridgeHandle;

          const containerRuntime = terminalSession.containerSession?.runtime ?? requirement.runtime;
          const containerId = terminalSession.containerSession!.containerId;
          const containerSessionRoot = path.posix.join(CONTAINER_SESSION_ROOT, sessionId);
          const hostWorkingDir =
            terminalSession.containerSession?.hostWorkingDirectory ?? sessionPath;
          const hasCustomHostDir = !this.pathsEqual(hostWorkingDir, sessionPath);
          const containerWorkingDir = hasCustomHostDir
            ? path.posix.join(containerSessionRoot, 'external', 'host-workspace')
            : containerSessionRoot;
          if (terminalSession.containerSession) {
            terminalSession.containerSession.workingDirectory = containerWorkingDir;
            terminalSession.containerSession.hostWorkingDirectory = hostWorkingDir;
          }
          const containerUser = terminalSession.containerSession?.user;
          const executionUser = this.resolveExecutionUser(
            provider,
            containerWorkingDir,
            containerUser
          );
          const executionUserSpec = executionUser?.userSpec;
          console.log(`📂 [DEBUG] Container working directory: ${containerWorkingDir}`);

          if (hasCustomHostDir) {
            const externalDir = path.posix.join(containerSessionRoot, 'external');
            const ensureWorkspaceScript = [
              'set -e',
              `mkdir -p ${externalDir}`,
              `rm -rf ${containerWorkingDir}`,
              `ln -sfn /workspace/code ${containerWorkingDir}`,
            ].join(' && ');
            try {
              execSync(
                `${containerRuntime} exec --user 0:0 ${containerId} /bin/sh -lc ${JSON.stringify(ensureWorkspaceScript)}`
              );
            } catch (error) {
              console.warn(
                `⚠️ [ProviderInvocationService] Failed to prepare container workspace symlink for ${containerId}:`,
                error
              );
            }
          }

          // Write provider config inside the container (after container is created)
          console.log(`🔍 [DEBUG] Writing ${provider} config to container ${containerId}`);
          const adapter = this.getProviderAdapter(provider);

          // Prepare bridge env if needed (for Codex)
          const bridgeEnv =
            requiresBridge && bridgeHandle
              ? {
                  AGLIT_MCP_BRIDGE_PORT: String(bridgeHandle.port),
                  AGLIT_MCP_BRIDGE_TOKEN: bridgeHandle.token,
                  AGLIT_MCP_BRIDGE_ENABLED: '1',
                  AGLIT_MCP_BRIDGE_HOSTS: bridgeHostList,
                  SERVER_HOST: 'host.containers.internal',
                  AGLIT_NODE_PATH: 'node',
                  AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER:
                    invocationEnv.AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER,
                  AGLIT_MCP_BRIDGE_TIMEOUT_MS: invocationEnv.AGLIT_MCP_BRIDGE_TIMEOUT_MS,
                }
              : {};

          console.log(`📝 [ProviderInvocationService] Writing adapter config for ${sessionId} using ${provider}`);
          await adapter.writeConfigToContainer(containerRuntime, containerId, {
            agentId,
            sessionId,
            containerSessionPath: containerWorkingDir,
            bridgeEntryPath: stagedBridgePaths?.containerBridgeEntryPath ?? mcpBridgeEntryPath,
            bridgeEnv,
            hostBridgePaths: stagedBridgePaths
              ? {
                  hostBridgeEntryPath: stagedBridgePaths.hostBridgeEntryPath,
                  hostStandalonePath: stagedBridgePaths.hostStandalonePath,
                }
              : undefined,
          });

          if (bridgeHandle) {
            this.activeBridges.set(sessionId, bridgeHandle);
          }

          const envForContainerBase: NodeJS.ProcessEnv = {
            ...terminalSession.environmentVariables,
            ...containerEnvBase,
            AGLIT_SESSION_PATH: containerWorkingDir,
            AGLIT_SESSION_PATH_OVERRIDE: containerWorkingDir,
            AGLIT_SESSION_PATH_HOST: sessionPath,
            PWD: containerWorkingDir,
          };

          // Add provider-specific environment variables
          const providerEnv = adapter.buildEnvironment({
            sessionPath,
            sessionId,
            agentId,
            workingDirectory: cwd,
            useContainer: true,
            containerSessionPath: containerWorkingDir,
          });
          Object.assign(envForContainerBase, providerEnv);

          envForContainerBase.CI = envForContainerBase.CI || '1';
          envForContainerBase.CLAUDE_DISABLE_TUI = '1';

          if (requiresBridge) {
            if (envForContainerBase.AGLIT_MCP_BRIDGE_DEBUG_LOG) {
              delete envForContainerBase.AGLIT_MCP_BRIDGE_DEBUG_LOG;
            }
            if (invocationEnv.AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH) {
              envForContainerBase.AGLIT_MCP_BRIDGE_ENTRY_PATH =
                invocationEnv.AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH;
            }
            if (invocationEnv.AGLIT_MCP_ORIGINAL_CONTAINER_PATH) {
              envForContainerBase.AGLIT_MCP_ORIGINAL_PATH =
                invocationEnv.AGLIT_MCP_ORIGINAL_CONTAINER_PATH;
            }
            envForContainerBase.NODE_PATH =
              stagedBridgePaths?.containerNodePath ?? '/workspace/node_modules';
            envForContainerBase.SERVER_HOST = 'host.containers.internal';
            if (process.env.AGLIT_DEBUG_CLI === '1') {
              console.log('[ProviderInvocationService] Container bridge env:', {
                entry: envForContainerBase.AGLIT_MCP_BRIDGE_ENTRY_PATH,
                original: envForContainerBase.AGLIT_MCP_ORIGINAL_PATH,
              });
            }
          }

          const envForContainer = this.prepareContainerEnvironment(
            envForContainerBase,
            executionUser ?? containerUser
          );

          if (isInteractive && shouldLaunchTerminal) {
            const interactiveEnv = this.filterStringEnv(envForContainer);

            // Always run inline when launched from CLI (AGLIT_CLI_SOURCE indicates CLI invocation)
            const isCliInvocation = baseEnv.AGLIT_CLI_SOURCE === 'aglit-cli';

            if (isCliInvocation) {
              // Run the container exec command directly in the current terminal
              const displayCommand = `${containerRuntime} exec -it${executionUserSpec ? ` --user ${executionUserSpec}` : ''} ${containerId} ${terminalCommand}`;
              console.log(`🌐 Terminal Profile: ${agentId} (Container)`);
              console.log(`⚡ Session: ${sessionId}`);
              console.log(`🫙 Container: ${containerId}`);

              console.log(`📂 Working directory: ${containerWorkingDir}`);

              const { args: envArgs } = this.buildEnvArgs(envForContainer, {
                allowEnvFile: false,
              });

              // Wrap provider command in shell so user stays in container after Ctrl+C
              const providerCommand = [commandExecutable, ...commandArgs]
                .map(arg => `'${arg.replace(/'/g, "'\\''")}'`)
                .join(' ');
              const escapedWorkingDir = containerWorkingDir.replace(/'/g, "'\\''");
              const shellScript = `cd '${escapedWorkingDir}' && ${providerCommand}; exec /bin/sh`;

              const execArgs: string[] = ['exec'];
              execArgs.push('-it');
              if (executionUserSpec) {
                execArgs.push('--user', executionUserSpec);
              }
              execArgs.push(...envArgs);
              execArgs.push('-w', containerWorkingDir);
              execArgs.push(containerId, '/bin/sh', '-c', shellScript);

              const interactiveHandle = this.startHostInteractiveSession({
                provider,
                commandExecutable: containerRuntime,
                commandArgs: execArgs,
                cwd,
                env: process.env,
                bridgeHandle,
                launchTerminal: false,
              });
              return interactiveHandle;
            } else {
              // Non-CLI invocation: Open terminal window in the existing container
              const backend = await this.terminalService
                .getContainerManager()
                .getBackend(containerRuntime);
              await backend.openTerminalWindow(
                terminalSession.containerSession!,
                agentId,
                sessionId,
                undefined,
                terminalCommand
              );

              process.env.AGLIT_INTERACTIVE_TERMINAL_LAUNCHED = '1';

              const interactiveHandle = this.createInteractiveTerminalHandle({
                provider,
                displayCommand: `${containerRuntime} exec -it${executionUserSpec ? ` --user ${executionUserSpec}` : ''} ${containerId} ${terminalCommand}`,
                bridgeHandle,
              });
              return interactiveHandle;
            }
          }

          const envBuild = this.buildEnvArgs(envForContainer, {
            sessionPath,
            allowEnvFile: true,
            useEnvFile: true,
          });
          const envArgs = envBuild.args;
          envFilePath = envBuild.envFilePath;

          const execArgs = ['exec'];
          if (isInteractive && shouldLaunchTerminal) {
            execArgs.push('-i');
          }
          // Codex and Claude CLIs both buffer stdout aggressively when not attached to a TTY.
          // Always allocate -it when running inside containers so streaming output flushes promptly.
          const needsTty = provider === 'claude' || provider === 'codex';
          if (needsTty) {
            if (!execArgs.includes('-i')) {
              execArgs.push('-i');
            }
            execArgs.push('-t');
          }
          if (executionUserSpec) {
            execArgs.push('--user', executionUserSpec);
          }
          execArgs.push(...envArgs);
          execArgs.push('-w', containerWorkingDir);
          execArgs.push(containerId);
          execArgs.push(commandExecutable, ...commandArgs);

          const displayCommand = `${containerRuntime} ${this.stringifyArgs(execArgs)}`;

          const cleanup = async () => {
            // Keep terminal session and bridge alive for all container invocations
            // This allows the container to be reused across multiple messages
            // Session cleanup will be handled when the session is explicitly closed or times out
            console.log(`📌 [DEBUG] Keeping terminal session ${sessionId} alive for potential reuse`);
            if (envFilePath) {
              try {
                await fs.promises.unlink(envFilePath);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                  console.warn(
                    `⚠️ [ProviderInvocationService] Failed to remove env file ${envFilePath}:`,
                    error
                  );
                }
              }
            }
          };

          if (process.env.AGLIT_DEBUG_CLI === '1') {
            console.log(`[ProviderInvocationService] Launching container exec: ${displayCommand}`);
          }

          // Verify bridge is still alive before starting Codex
          if (bridgeHandle) {
            console.log(
              `🔍 [DEBUG] About to execute Codex in container. Bridge should be listening on port ${bridgeHandle.port}`
            );
            console.log(
              `🔍 [DEBUG] Codex will try to connect to host.containers.internal:${bridgeHandle.port}`
            );
          }

          const terminate = async (_signal?: NodeJS.Signals) => {};

          console.log(`🚀 [ProviderInvocationService] Spawning container invocation for ${sessionId}`);
          const handle = this.spawnInvocation({
            provider,
            command: containerRuntime,
            args: execArgs,
            env: process.env,
            cwd,
            displayCommand,
            cleanupFn: cleanup,
            terminateFn: terminate,
            requiresContainer: true,
          });
          return handle;
        } catch (error) {
          if (envFilePath) {
            try {
              await fs.promises.unlink(envFilePath);
            } catch (unlinkError) {
              if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') {
                console.warn(
                  `⚠️ [ProviderInvocationService] Failed to remove env file ${envFilePath} after spawn error:`,
                  unlinkError
                );
              }
            }
          }
          // Keep container/bridge alive even on error - it may be reusable
          // Only log the error and let the session remain for potential reuse
          console.error(
            `❌ [ProviderInvocationService] Error in container invocation (session ${sessionId} kept alive):`,
            error
          );
          throw error;
        }
      }

      const displayCommand = `${commandExecutable} ${this.stringifyArgs(commandArgs)}`;
      const hostEnv: NodeJS.ProcessEnv = {
        ...invocationEnv,
        AGLIT_SESSION_PATH: sessionPath,
        AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
        AGLIT_SESSION_PATH_HOST: sessionPath,
        PWD: cwd,
      };

      // Add provider-specific environment variables
      const providerEnv = adapter.buildEnvironment({
        sessionPath,
        sessionId,
        agentId,
        workingDirectory: cwd,
        useContainer: false,
      });
      Object.assign(hostEnv, providerEnv);

      // Write provider config to host filesystem
      // Note: For non-container cases, bridgeHandle is null since bridge creation only happens for container cases
      const hostBridgeEnv = undefined;

      adapter.writeConfigToHost({
        agentId,
        sessionId,
        sessionPath,
        containerSessionPath: sessionPath,
        mcpStandalonePath,
        mcpBridgeEntryPath,
        appPath,
        hostHomeDir: os.homedir(),
        bridgePaths: stagedBridgePaths
          ? {
              hostBridgeEntryPath: stagedBridgePaths.hostBridgeEntryPath,
              containerBridgeEntryPath: stagedBridgePaths.containerBridgeEntryPath,
              hostStandalonePath: stagedBridgePaths.hostStandalonePath,
              containerStandalonePath: stagedBridgePaths.containerStandalonePath,
              containerNodePath: stagedBridgePaths.containerNodePath,
            }
          : undefined,
        bridgeEnv: hostBridgeEnv,
      });

      console.log(`🚀 [ProviderInvocationService] Spawning host invocation for ${sessionId}`);
      return this.spawnInvocation({
        provider,
        command: commandExecutable,
        args: commandArgs,
        env: hostEnv,
        cwd,
        displayCommand,
        cleanupFn: async () => {
          // Don't cleanup bridge for host sessions - it may be needed by container sessions
          // Bridge cleanup is handled by container lifecycle
        },
        terminateFn: async () => {},
        requiresContainer: false,
      });
    });
  }

  private pickBridgeEnvironment(sourceEnv: NodeJS.ProcessEnv): Record<string, string> {
    const keys = [
      'AGLIT_MCP_BRIDGE_ENABLED',
      'AGLIT_MCP_BRIDGE_PORT',
      'AGLIT_MCP_BRIDGE_TOKEN',
      'AGLIT_MCP_BRIDGE_HOSTS',
      'AGLIT_MCP_BRIDGE_EXTRA_HOSTS',
      'AGLIT_MCP_BRIDGE_ENTRY_PATH',
      'AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH',
      'AGLIT_MCP_ORIGINAL_PATH',
      'AGLIT_MCP_ORIGINAL_CONTAINER_PATH',
      'AGLIT_MCP_ORIGINAL_NODE',
      'AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER',
      'SERVER_HOST',
      'AGLIT_NODE_PATH',
    ];

    const result: Record<string, string> = {};
    for (const key of keys) {
      const value = sourceEnv[key];
      if (typeof value === 'string' && value.length > 0) {
        result[key] = value;
      }
    }
    return result;
  }

  private buildTerminalSecurityOptions(
    requirement: ContainerRequirement,
    cwd: string,
    sessionId: string,
    extraEnv?: Record<string, string>,
    headless: boolean = true
  ): TerminalSecurityOptions {
    const settings = requirement.settings ?? null;

    const clone = (values?: string[] | null): string[] | undefined => {
      if (!Array.isArray(values) || values.length === 0) {
        return undefined;
      }
      return [...values];
    };

    const options: TerminalSecurityOptions = {
      executionMode: 'container',
      containerRuntime: requirement.runtime,
      workingDirectory: settings?.workingDirectory || cwd,
      allowedCommands: clone(settings?.allowedCommands),
      allowedReadDirectories: clone(settings?.allowedReadDirectories),
      allowedWriteDirectories: clone(settings?.allowedWriteDirectories),
      environmentVariables: undefined,
      headless,
    };

    const userDataDir = PathManager.getUserDataPath();
    const codexHomeDir = path.join(os.homedir(), '.codex');
    const ensureAllowedPath = (
      key: 'allowedReadDirectories' | 'allowedWriteDirectories',
      targetPath: string
    ) => {
      if (!targetPath) {
        return;
      }
      const list = options[key] ?? [];
      if (!list.includes(targetPath)) {
        list.push(targetPath);
        options[key] = list;
      }
    };

    ensureAllowedPath('allowedReadDirectories', userDataDir);
    ensureAllowedPath('allowedWriteDirectories', userDataDir);
    ensureAllowedPath('allowedReadDirectories', codexHomeDir);
    ensureAllowedPath('allowedWriteDirectories', codexHomeDir);
    ensureAllowedPath('allowedReadDirectories', cwd);
    ensureAllowedPath('allowedWriteDirectories', cwd);

    const envVars: Record<string, string> = settings?.environmentVariables
      ? { ...settings.environmentVariables }
      : {};
    if (extraEnv) {
      for (const [key, value] of Object.entries(extraEnv)) {
        if (typeof value === 'string' && value.length > 0) {
          envVars[key] = value;
        }
      }
    }

    if (Object.keys(envVars).length > 0) {
      options.environmentVariables = envVars;
    }

    const ensureCommands = new Set([
      ...(options.allowedCommands || []),
      'node',
      '/usr/bin/node',
      '/usr/local/bin/node',
      'npm',
      'env',
      'claude',
      'codex',
      'bash',
    ]);
    options.allowedCommands = Array.from(ensureCommands);

    if (!options.workingDirectory) {
      options.workingDirectory = cwd;
    }

    return options;
  }

  private computeProviderArgs(
    provider: ProviderIdentifier,
    baseArgs: string[],
    agentConfig: AgentConfig | null
  ): string[] {
    const args = [...baseArgs];
    const disableProviderDefaultTools = true; // Boolean(agentConfig?.disableProviderDefaultTools);
    const enforceMcpOnly = disableProviderDefaultTools;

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
        args.push(`--sandbox=workspace-write'}`);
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

  private agentHasTerminalTypeTool(agentConfig?: AgentConfig | null): boolean {
    return Boolean(agentConfig?.toolIds?.includes('1p_terminal_terminal_type'));
  }

  private async ensureTerminalContainerSession(
    params: {
      sessionId: string;
      agentId: string;
      cwd: string;
      requirement: ContainerRequirement;
    },
    extraEnv?: Record<string, string>,
    headless = true,
    overrides?: Partial<TerminalSecurityOptions>,
    createBridge: boolean = false,
    bridgeParams?: {
      provider: ProviderIdentifier;
      sessionPath: string;
      baseEnv: NodeJS.ProcessEnv;
      nodeExecutable: string;
      mcpServerPath: string;
      bridgeHostList: string;
    }
  ): Promise<{ session: TerminalSession; bridgeHandle: McpBridgeHandle | null }> {
    const { sessionId, agentId, cwd, requirement } = params;

    // Create MCP bridge if requested and not already exists
    let bridgeHandle: McpBridgeHandle | null = null;
    let bridgeEnv: Record<string, string> = {};

    if (createBridge && bridgeParams) {
      // Check if bridge already exists for this session
      bridgeHandle = this.activeBridges.get(sessionId) ?? null;

      if (!bridgeHandle) {
        console.log(`🔍 [DEBUG] Creating MCP bridge for session ${sessionId}, agent ${agentId}...`);
        bridgeHandle = await this.startMcpBridge({
          agentId,
          sessionId,
          sessionPath: bridgeParams.sessionPath,
          baseEnv: bridgeParams.baseEnv,
          nodeExecutable: bridgeParams.nodeExecutable,
          mcpServerPath: bridgeParams.mcpServerPath,
        });
        console.log(`✅ [DEBUG] MCP bridge started successfully on port ${bridgeHandle.port}`);

        // Store bridge handle in registry to keep it alive
        this.activeBridges.set(sessionId, bridgeHandle);
        console.log(`📝 [DEBUG] Stored bridge handle for session ${sessionId} in registry`);
      } else {
        console.log(
          `♻️  [DEBUG] Reusing existing MCP bridge for session ${sessionId} on port ${bridgeHandle.port}`
        );
      }

      // Build bridge environment variables
      bridgeEnv = {
        AGLIT_MCP_BRIDGE_PORT: String(bridgeHandle.port),
        AGLIT_MCP_BRIDGE_TOKEN: bridgeHandle.token,
        AGLIT_MCP_BRIDGE_ENABLED: '1',
        AGLIT_MCP_BRIDGE_HOSTS: bridgeParams.bridgeHostList,
        SERVER_HOST: 'host.containers.internal',
        AGLIT_NODE_PATH: 'node',
      };

      console.log(
        `🔍 [DEBUG] Bridge environment configured: PORT=${bridgeHandle.port}, HOSTS=${bridgeParams.bridgeHostList}`
      );
    }

    // Merge bridge env with extra env
    const mergedEnv = { ...extraEnv, ...bridgeEnv };

    const terminalOptions = this.buildTerminalSecurityOptions(
      requirement,
      cwd,
      sessionId,
      mergedEnv,
      headless
    );
    if (overrides) {
      Object.assign(terminalOptions, overrides);
    }
    const session = await this.terminalService.getOrCreateSession(
      sessionId,
      terminalOptions,
      agentId
    );
    if (!session.containerSession) {
      throw new Error('Failed to acquire container session from TerminalService.');
    }
    return { session, bridgeHandle };
  }

  private resolveExecutionUser(
    provider: ProviderIdentifier,
    containerWorkingDir: string,
    sessionUser?: ContainerUserContext
  ): ContainerUserContext | undefined {
    if (!sessionUser) {
      return undefined;
    }

    if (provider === 'claude') {
      const homeDir = CONTAINER_CLAUDE_USER_HOME_DIR;
      return {
        username: CONTAINER_CLAUDE_USER,
        homeDir,
        sessionRoot: containerWorkingDir,
        sandboxBinDir: path.posix.join(homeDir, '.aglit-sandbox', 'bin'),
        userSpec: CONTAINER_CLAUDE_USER,
      };
    }

    if (provider === 'codex') {
      const homeDir = CONTAINER_CODEX_USER_HOME_DIR;
      return {
        username: CONTAINER_CODEX_USER,
        homeDir,
        sessionRoot: containerWorkingDir,
        sandboxBinDir: path.posix.join(homeDir, '.aglit-sandbox', 'bin'),
        userSpec: CONTAINER_CODEX_USER,
      };
    }

    return sessionUser;
  }

  private prepareContainerEnvironment(
    baseEnv: NodeJS.ProcessEnv,
    user?: ContainerUserContext
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...baseEnv };

    env.TMPDIR = '/tmp';
    env.TMP = '/tmp';
    env.TEMP = '/tmp';
    const homeDir = user?.homeDir ?? '/root';
    const username = user?.username ?? 'root';
    env.HOME = homeDir;
    env.USER = username;
    env.LOGNAME = username;
    env.XDG_CONFIG_HOME = path.posix.join(homeDir, '.config');
    env.XDG_CACHE_HOME = path.posix.join(homeDir, '.cache');

    const defaultPathEntries = [
      '/usr/local/sbin',
      '/usr/local/bin',
      '/usr/local/claude-cli',
      '/usr/local/codex-cli',
      '/usr/sbin',
      '/usr/bin',
      '/sbin',
      '/bin',
    ];

    const existingEntries = (env.PATH || '')
      .split(':')
      .map(entry => entry.trim())
      .filter(Boolean);

    const combined = new Set<string>([...defaultPathEntries, ...existingEntries]);
    env.PATH = Array.from(combined).join(':');

    return env;
  }

  private pathsEqual(a: string, b: string): boolean {
    try {
      return path.resolve(a) === path.resolve(b);
    } catch {
      return a === b;
    }
  }

  private buildEnvArgs(
    env: NodeJS.ProcessEnv,
    options?: { sessionPath?: string; allowEnvFile?: boolean; extraEnv?: Record<string, string>; useEnvFile?: boolean }
  ): { args: string[]; envFilePath?: string } {
    const allowEnvFile = options?.allowEnvFile !== false;
    const sessionPath = options?.sessionPath;

    const mergedEnv: NodeJS.ProcessEnv = {
      ...env,
      ...(options?.extraEnv ?? {}),
    };

    const entries = Object.entries(mergedEnv).filter(
      ([, value]) => typeof value === 'string' && value.length > 0
    ) as Array<[string, string]>;

    const inlineArgs: string[] = [];
    let inlineLength = 0;
    for (const [key, value] of entries) {
      const pair = `${key}=${value}`;
      inlineArgs.push('-e', pair);
      inlineLength += pair.length + 4; // rough estimate including '-e '
    }

    const inlineArgCount = inlineArgs.length / 2;
    const exceedsThreshold = inlineLength > 16_000 || inlineArgCount > 100;

    if (!allowEnvFile || !sessionPath || (!exceedsThreshold && !options?.useEnvFile)) {
      return { args: inlineArgs };
    }

    try {
      const envDir = path.join(sessionPath, '.aglit', 'env');
      fs.mkdirSync(envDir, { recursive: true });
      const envFilePath = path.join(
        envDir,
        `env-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}.list`
      );

      const fileContents = entries.map(([key, value]) => `${key}=${value}`).join('\n');
      fs.writeFileSync(envFilePath, fileContents, 'utf8');

      return { args: ['--env-file', envFilePath], envFilePath };
    } catch (error) {
      console.warn(
        '⚠️ [ProviderInvocationService] Failed to create env file, falling back to inline env vars:',
        error
      );
      return { args: inlineArgs };
    }
  }

  private async closeTerminalSession(sessionId: string): Promise<void> {
    try {
      // Cleanup bridge for this session if it exists
      const bridgeHandle = this.activeBridges.get(sessionId);
      if (bridgeHandle) {
        console.log(`🧹 [DEBUG] Cleaning up MCP bridge for session ${sessionId}`);
        await bridgeHandle.cleanup();
        this.activeBridges.delete(sessionId);
        console.log(`✅ [DEBUG] MCP bridge cleaned up for session ${sessionId}`);
      }

      await this.terminalService.closeSession(sessionId);
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationService] Failed to close terminal session ${sessionId}:`,
        error
      );
    }
  }

  private async safeFetchAgent(agentId: string): Promise<AgentConfig | null> {
    try {
      return await this.agentManagementService.getAgent(agentId);
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to fetch agent config:', error);
      return null;
    }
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

  private async resolveContainerRequirement(
    agentConfig?: AgentConfig | null
  ): Promise<ContainerRequirement> {
    const runtimeOverride = this.normalizeRuntime(
      process.env.AGLIT_CONTAINER_RUNTIME as string | undefined
    );

    const defaultRuntime = runtimeOverride ?? 'podman';
    const containerDefault: ContainerRequirement = {
      useContainer: true,
      runtime: defaultRuntime,
    };
    const hostFallback: ContainerRequirement = {
      useContainer: false,
      runtime: defaultRuntime,
    };

    if (process.env.AGLIT_FORCE_NO_CONTAINER === '1') {
      if (!this.containerOverrideLogged) {
        console.warn(
          '⚠️ [ProviderInvocationService] Container enforcement disabled via AGLIT_FORCE_NO_CONTAINER environment variable.'
        );
        this.containerOverrideLogged = true;
      }
      return hostFallback;
    }

    if (!agentConfig) {
      return containerDefault;
    }

    const security = agentConfig.securityConfig;
    const configWithSettings = agentConfig as AgentConfig & {
      securitySettings?: TerminalSecuritySettings | null;
    };
    const settings = configWithSettings.securitySettings ?? null;

    if (security?.terminalProfileId) {
      const profile = await this.safeGetTerminalProfile(security.terminalProfileId);
      if (profile?.settings?.securitySettings?.executionMode === 'container') {
        const runtime =
          runtimeOverride ??
          this.normalizeRuntime(profile.settings.securitySettings.containerRuntime);
        return {
          useContainer: true,
          runtime,
          profileId: profile.id,
          settings: profile.settings.securitySettings,
        };
      }
    }

    if (settings?.executionMode === 'container') {
      const runtime = runtimeOverride ?? this.normalizeRuntime(settings.containerRuntime);
      return {
        useContainer: true,
        runtime,
        settings,
      };
    }

    return containerDefault;
  }

  private async safeGetTerminalProfile(profileId: string): Promise<TerminalProfile | null> {
    try {
      return await this.terminalProfileService.getProfile(profileId);
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationService] Failed to load terminal profile ${profileId}:`,
        error
      );
      return null;
    }
  }

  private normalizeRuntime(runtime?: string | null): 'podman' | 'docker' {
    return runtime === 'docker' ? 'docker' : 'podman';
  }

  private ensureCodexConfigFile(configDir: string): void {
    try {
      const configPath = path.join(configDir, 'config.toml');
      if (!fsExistsSync(configPath)) {
        const defaultConfig = '# Auto-generated Codex CLI configuration\n';
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(configPath, defaultConfig, 'utf8');
      }
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to ensure Codex config:', error);
    }
  }

  private ensureFileCopied(source: string, target: string): void {
    if (path.resolve(source) === path.resolve(target)) {
      return;
    }

    const sourceExists = fsExistsSync(source);
    if (!sourceExists) {
      throw new Error(`Source file not found: ${source}`);
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }

  private ensureMcpBridgeAssets(params: {
    hostHomeDir: string;
    mcpStandalonePath: string;
    mcpBridgeEntryPath: string;
    cwd: string;
  }): McpBridgePaths | null {
    const { hostHomeDir, mcpStandalonePath, mcpBridgeEntryPath, cwd } = params;

    try {
      const hostBridgeEntryPath = path.resolve(mcpBridgeEntryPath);
      const hostStandalonePath = path.resolve(mcpStandalonePath);

      const mappedBridgeEntry = this.mapHostPathToWorkspace(hostBridgeEntryPath, cwd);
      const mappedStandalone = this.mapHostPathToWorkspace(hostStandalonePath, cwd);

      if (mappedBridgeEntry && mappedStandalone) {
        if (process.env.AGLIT_DEBUG_CLI === '1') {
          console.log('[ProviderInvocationService] Using workspace paths for MCP bridge');
        }
        return {
          hostBridgeEntryPath,
          hostStandalonePath,
          containerBridgeEntryPath: mappedBridgeEntry,
          containerStandalonePath: mappedStandalone,
          containerNodePath: '/workspace/node_modules',
        };
      }

      const codexHome = path.join(hostHomeDir, '.codex');
      const stageRoot = path.join(codexHome, 'aglit-mcp');
      const runtimeDir = path.join(stageRoot, 'runtime');
      const standaloneDir = path.join(stageRoot, 'standalone');
      fs.mkdirSync(runtimeDir, { recursive: true });
      fs.mkdirSync(standaloneDir, { recursive: true });

      const stagedBridgeEntryPath = path.join(runtimeDir, path.basename(hostBridgeEntryPath));
      const stagedStandalonePath = path.join(standaloneDir, path.basename(hostStandalonePath));

      this.ensureFileCopied(hostBridgeEntryPath, stagedBridgeEntryPath);
      this.ensureFileCopied(hostStandalonePath, stagedStandalonePath);

      const toPosix = (value: string) => value.split(path.sep).join(path.posix.sep);
      const relativeBridge = toPosix(path.relative(codexHome, stagedBridgeEntryPath));
      const relativeStandalone = toPosix(path.relative(codexHome, stagedStandalonePath));

      const containerBridgeEntryPath = path.posix.join('/root/.codex', relativeBridge);
      const containerStandalonePath = path.posix.join('/root/.codex', relativeStandalone);
      const containerNodePath = '/workspace/node_modules';

      if (process.env.AGLIT_DEBUG_CLI === '1') {
        console.log('[ProviderInvocationService] Using staged paths for MCP bridge');
      }

      return {
        hostBridgeEntryPath,
        hostStandalonePath,
        containerBridgeEntryPath,
        containerStandalonePath,
        containerNodePath,
      };
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to prepare MCP bridge assets:', error);
      return null;
    }
  }

  private mapHostPathToWorkspace(hostPath: string, cwd: string): string | null {
    try {
      const resolvedHost = path.resolve(hostPath);
      const workspaceRoot = PathManager.findWorkspaceRoot?.() ?? null;
      const installationRoot =
        typeof PathManager.getAppInstallationPath === 'function'
          ? path.resolve(PathManager.getAppInstallationPath())
          : null;

      const toWorkspacePath = (basePath: string | null): string | null => {
        if (!basePath) {
          return null;
        }

        const normalizedBase = path.resolve(basePath);
        if (!resolvedHost.startsWith(normalizedBase)) {
          return null;
        }

        const relative = path.relative(normalizedBase, resolvedHost);
        const segments = relative.split(path.sep).filter(segment => segment.length > 0);
        if (segments.some(segment => segment === '..')) {
          return null;
        }

        return segments.length > 0 ? path.posix.join('/workspace', ...segments) : '/workspace';
      };

      // Prioritize cwd (actual mounted directory) over workspaceRoot
      return (
        toWorkspacePath(path.resolve(cwd)) ??
        toWorkspacePath(workspaceRoot) ??
        toWorkspacePath(installationRoot) ??
        null
      );
    } catch {
      return null;
    }
  }

  private locateModelContextSdkDir(): string | null {
    const candidates = new Set<string>();

    const workspaceRoot = PathManager.findWorkspaceRoot?.();
    if (workspaceRoot) {
      candidates.add(path.join(workspaceRoot, 'node_modules', '@modelcontextprotocol'));
    }

    const appPath = PathManager.getAppInstallationPath();
    candidates.add(path.join(appPath, 'node_modules', '@modelcontextprotocol'));

    candidates.add(path.join(process.cwd(), 'node_modules', '@modelcontextprotocol'));

    for (const candidate of candidates) {
      if (fsExistsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  private async startMcpBridge(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    baseEnv: NodeJS.ProcessEnv;
    nodeExecutable: string;
    mcpServerPath: string;
  }): Promise<McpBridgeHandle> {
    const { agentId, sessionId, baseEnv, nodeExecutable, mcpServerPath } = params;
    const hostBridgeLogPath = process.env.AGLIT_MCP_BRIDGE_DEBUG_LOG ?? null;
    let appendHostBridgeLog: ((args: unknown[]) => void) | null = null;
    if (hostBridgeLogPath) {
      appendHostBridgeLog = (args: unknown[]) => {
        try {
          const serialized = args
            .map(arg => {
              if (typeof arg === 'string') {
                return arg;
              }
              try {
                return JSON.stringify(arg);
              } catch {
                return String(arg);
              }
            })
            .join(' ');
          fs.mkdirSync(path.dirname(hostBridgeLogPath), { recursive: true });
          fs.appendFileSync(hostBridgeLogPath, `${new Date().toISOString()} ${serialized}\n`, {
            encoding: 'utf8',
          });
        } catch {
          /* ignore logging errors */
        }
      };
    }
    const logHostBridge = (...args: unknown[]): void => {
      appendHostBridgeLog?.(args);
    };
    logHostBridge('🔰 [MCP Bridge] Host bridge start', {
      pid: process.pid,
      agentId,
      sessionId,
      nodeExecutable,
      mcpServerPath,
    });

    const bridgeToken = randomUUID();
    const server = net.createServer();

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening);
        reject(error);
      };

      const onListening = () => {
        server.off('error', onError);
        resolve();
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '0.0.0.0');
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
      await new Promise<void>(resolve => server.close(() => resolve()));
      throw new Error('Failed to determine MCP bridge listening port');
    }

    const port = address.port;
    console.log(
      `🔌 [MCP Bridge] Listening on host ${address.address}:${port} for agent ${agentId} (session ${sessionId})`
    );
    console.log(
      `🔍 [MCP Bridge DEBUG] Server is listening on ALL interfaces (0.0.0.0) at port ${port}`
    );
    console.log(
      `🔍 [MCP Bridge DEBUG] Container should connect to host.containers.internal:${port}`
    );
    console.log(`🔍 [MCP Bridge DEBUG] Bridge token: ${bridgeToken}`);
    logHostBridge('🔌 [MCP Bridge] Host listening', {
      address: address.address,
      port,
      agentId,
      sessionId,
    });
    let child: ChildProcess | null = null;
    let activeSocket: net.Socket | null = null;
    let connectionActive = false;

    server.on('connection', socket => {
      if (connectionActive) {
        if (!activeSocket || activeSocket.destroyed) {
          connectionActive = false;
        } else {
          socket.destroy();
          return;
        }
      }
      connectionActive = true;
      const remoteAddress = `${socket.remoteAddress ?? 'unknown'}:${socket.remotePort ?? '??'}`;
      console.log(
        `🔗 [MCP Bridge] Connection established from ${remoteAddress} for agent ${agentId}`
      );
      logHostBridge('🔗 [MCP Bridge] Host connection established', {
        remoteAddress,
        agentId,
        sessionId,
      });
      activeSocket = socket;
      socket.setNoDelay(true);
      const markConnectionIdle = () => {
        if (activeSocket === socket) {
          activeSocket = null;
        }
        connectionActive = false;
      };

      console.log(
        `🔌 [MCP Bridge] Connection received for agent ${agentId} (session ${sessionId})`
      );
      logHostBridge('🔌 [MCP Bridge] Host connection received', {
        agentId,
        sessionId,
      });

      const cleanupChild = () => {
        if (child && !child.killed) {
          try {
            child.kill('SIGTERM');
          } catch (error) {
            console.warn(
              '⚠️ [MCP Bridge] Failed to terminate MCP server process gracefully:',
              error
            );
          }
        }
        child = null;
      };

      const cleanupSocket = (destroy = true) => {
        if (destroy && !socket.destroyed) {
          socket.destroy();
        }
        markConnectionIdle();
      };

      socket.on('close', () => {
        cleanupChild();
        markConnectionIdle();
      });

      socket.on('error', error => {
        console.warn('⚠️ [MCP Bridge] Socket error:', error);
        cleanupSocket();
      });

      const buffers: Buffer[] = [];
      const handleHandshake = (chunk: Buffer) => {
        buffers.push(chunk);
        const combined = Buffer.concat(buffers);
        const newlineIndex = combined.indexOf(0x0a);
        if (newlineIndex === -1) {
          return;
        }

        socket.off('data', handleHandshake);

        const headerBuffer = combined.slice(0, newlineIndex);
        const remainder = combined.slice(newlineIndex + 1);

        let metadata: { token?: string; argv?: unknown } | null = null;
        try {
          metadata = JSON.parse(headerBuffer.toString('utf8') || '{}');
        } catch (error) {
          console.error('❌ [MCP Bridge] Failed to parse bridge handshake payload:', error);
          cleanupSocket();
          return;
        }

        if (!metadata || metadata.token !== bridgeToken) {
          console.error('❌ [MCP Bridge] Received bridge handshake with invalid token');
          logHostBridge('❌ [MCP Bridge] Received bridge handshake with invalid token', {
            agentId,
            sessionId,
            receivedToken: metadata?.token ?? null,
          });
          cleanupSocket();
          return;
        }

        const argv = Array.isArray(metadata.argv) ? metadata.argv.map(value => String(value)) : [];

        console.log(
          `[MCP Bridge] Handshake accepted for agent ${agentId} with argv: ${JSON.stringify(argv)}`
        );
        logHostBridge('[MCP Bridge] Handshake accepted', {
          agentId,
          sessionId,
          argv,
        });

        try {
          child = spawn(nodeExecutable, [mcpServerPath, ...argv], {
            env: { ...process.env, ...baseEnv },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          console.log(
            `🔄 [MCP Bridge] Spawned MCP server process (pid ${child.pid ?? 'unknown'}) for agent ${agentId}`
          );
          logHostBridge('🔄 [MCP Bridge] Spawned MCP server process', {
            pid: child.pid ?? 'unknown',
            agentId,
            sessionId,
            argv,
          });
        } catch (error) {
          console.error('❌ [MCP Bridge] Failed to start MCP server process:', error);
          logHostBridge('❌ [MCP Bridge] Failed to start MCP server process', {
            agentId,
            sessionId,
            error: (error as Error)?.message ?? String(error),
          });
          cleanupSocket();
          return;
        }

        child.on('exit', (code, signal) => {
          if (signal) {
            console.log(`ℹ️ [MCP Bridge] MCP server exited due to signal ${signal}`);
          } else {
            console.log(`ℹ️ [MCP Bridge] MCP server exited with code ${code}`);
          }
          cleanupSocket();
        });

        child.on('error', error => {
          console.error('❌ [MCP Bridge] MCP server process error:', error);
          logHostBridge('❌ [MCP Bridge] MCP server process error', {
            agentId,
            sessionId,
            error: (error as Error)?.message ?? String(error),
          });
          cleanupSocket();
        });

        child.stderr?.on('data', data => {
          const message = data.toString().trim();
          if (message.length > 0) {
            console.warn(`⚠️ [MCP Bridge] MCP server stderr: ${message}`);
            logHostBridge('⚠️ [MCP Bridge] MCP server stderr', {
              agentId,
              sessionId,
              message,
            });
          }
        });

        child.stdin?.on('error', error => {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== 'EPIPE' && code !== 'ERR_STREAM_CANNOT_PIPE') {
            console.warn('⚠️ [MCP Bridge] MCP server stdin error:', error);
            logHostBridge('⚠️ [MCP Bridge] MCP server stdin error', {
              agentId,
              sessionId,
              error: (error as Error)?.message ?? String(error),
            });
          }
        });

        if (remainder.length > 0 && child.stdin && !child.stdin.destroyed) {
          try {
            child.stdin.write(remainder);
          } catch (error) {
            console.warn(
              '⚠️ [MCP Bridge] Failed to forward buffered payload to MCP server:',
              error
            );
            logHostBridge('⚠️ [MCP Bridge] Failed to forward buffered payload to MCP server', {
              agentId,
              sessionId,
              error: (error as Error)?.message ?? String(error),
            });
          }
        }

        socket.on('data', data => {
          if (child?.stdin && !child.stdin.destroyed) {
            child.stdin.write(data);
          }
        });

        child.stdout?.on('data', data => {
          socket.write(data);
        });
      };

      socket.on('data', handleHandshake);
    });

    const cleanup = async () => {
      console.log(`🧹 [MCP Bridge DEBUG] Cleanup called for agent ${agentId}`);
      await new Promise<void>(resolve => {
        try {
          server.close(() => {
            console.log(`🧹 [MCP Bridge DEBUG] Server closed for agent ${agentId}`);
            resolve();
          });
        } catch {
          resolve();
        }
      });

      if (activeSocket && !activeSocket.destroyed) {
        activeSocket.destroy();
      }
      activeSocket = null;
      connectionActive = false;

      if (child && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
      }
      logHostBridge('🧹 [MCP Bridge] Host bridge cleanup complete', {
        agentId,
        sessionId,
      });
    };

    // Verify server is listening before returning
    console.log(
      `🔍 [MCP Bridge DEBUG] Returning bridge handle with port ${port}, server is ${server.listening ? 'LISTENING' : 'NOT LISTENING'}`
    );

    return {
      port,
      token: bridgeToken,
      cleanup,
    };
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

  private createInteractiveTerminalHandle(params: {
    provider: ProviderIdentifier;
    displayCommand: string;
    bridgeHandle: McpBridgeHandle | null;
  }): ProviderInvocationHandle {
    const { provider, displayCommand, bridgeHandle } = params;
    const stdoutEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();
    const exitEmitter = new EventEmitter();
    let cleaned = false;

    const cleanup = async () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      // Don't cleanup bridge - it needs to stay alive for the container
      // Bridge will be cleaned up when terminal service closes the session
    };

    // DON'T emit exit for interactive sessions - keep the process alive
    // so the MCP bridge TCP server stays running
    console.log(
      `📌 [DEBUG] Interactive terminal launched. CLI process will stay alive to keep MCP bridge running.`
    );
    console.log(
      `📌 [DEBUG] Press Ctrl+C to exit the CLI process (terminal window will remain open).`
    );

    // Listen for process termination to cleanup bridge
    const handleSignal = async (signal: NodeJS.Signals) => {
      console.log(`\n🛑 [DEBUG] Received ${signal}, cleaning up bridge...`);
      if (bridgeHandle) {
        await bridgeHandle.cleanup();
      }
      process.exit(0);
    };

    process.on('SIGINT', handleSignal);
    process.on('SIGTERM', handleSignal);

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
      kill: () => {
        void cleanup();
      },
      cleanup,
      pid: undefined,
      displayCommand,
      requiresContainer: true,
      write: undefined,
      resize: undefined,
    };
  }

  private startHostInteractiveSession(params: {
    provider: ProviderIdentifier;
    commandExecutable: string;
    commandArgs: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    bridgeHandle: McpBridgeHandle | null;
    launchTerminal: boolean;
  }): ProviderInvocationHandle {
    const { provider, commandExecutable, commandArgs, cwd, env, bridgeHandle, launchTerminal } =
      params;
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
      // Don't cleanup bridge for one-shot commands - it may be needed by interactive container sessions
      // Bridge cleanup is handled by container lifecycle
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
