import type { ChildProcess } from 'child_process';
import { spawn, execSync } from 'child_process';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import {
  AgentConfig,
  PathManager,
  TerminalSecuritySettings
} from '@aglit-ai/types';

import {
  TerminalService,
  type TerminalSecurityOptions,
  type TerminalSession
} from '../core/terminal-service';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { TerminalProfile, TerminalProfileService } from '../profile/terminal-profile-service';

export type ProviderIdentifier = 'claude' | 'codex';

export interface ProviderInvocationRequest {
  provider: ProviderIdentifier;
  agentId: string;
  sessionId: string;
  sessionPath: string;
  prompt?: string;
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
  usePty: boolean;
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

interface CodexStateSnapshot {
  codexHome?: string | null;
  codexConfig?: string | null;
}

interface ClaudeStateSnapshot {
  claudeDir?: string | null;
  claudeJson?: string | null;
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

interface AdapterContainerConfig {
  sessionPath: string;
  containerSessionPath: string;
  agentId: string;
  sessionId: string;
  mcpStandalonePath: string;
  mcpBridgeEntryPath: string;
  bridgePaths?: McpBridgePaths | null;
  appPath: string;
  hostHomeDir: string;
}

abstract class ProviderAdapter {
  abstract readonly provider: ProviderIdentifier;

  constructor(protected readonly service: ProviderInvocationService) {}

  abstract sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs;

  abstract getCommandSpec(useContainer: boolean, nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec;

  configureContainerConfig(_params: AdapterContainerConfig): void {
    // default no-op
  }
}

class ClaudeProviderAdapter extends ProviderAdapter {
  readonly provider: ProviderIdentifier = 'claude';
  private readonly cliPath = PathManager.getClaudeCliPath();

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      const matchedPrefix = sessionArgumentPrefixes.find(prefix =>
        current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const strippedArgs = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (strippedArgs.length > 0) {
      console.warn('[ProviderInvocationService] Stripping session arguments from Claude provider args:', strippedArgs);
    }

    const cliArgs = ['--dangerously-skip-permissions', ...sanitizedProviderArgs];
    if (prompt !== undefined) {
      cliArgs.push(prompt);
    }

    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true
    };
  }

  getCommandSpec(useContainer: boolean, nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec {
    if (useContainer) {
      return {
        commandExecutable: 'claude',
        commandArgs: sanitized.cliArgs
      };
    }

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs]
    };
  }

  configureContainerConfig(params: AdapterContainerConfig): void {
    const hostState: ClaudeStateSnapshot = {
      claudeDir: path.join(params.hostHomeDir, '.claude'),
      claudeJson: path.join(params.hostHomeDir, '.claude.json')
    };

    this.service.populateClaudeConfig(
      hostState,
      params.agentId,
      params.sessionId,
      params.containerSessionPath,
      params.mcpStandalonePath,
      params.appPath
    );
  }
}

class CodexProviderAdapter extends ProviderAdapter {
  readonly provider: ProviderIdentifier = 'codex';
  private readonly cliPath = PathManager.getCodexCliPath();

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    const sessionArgMatches = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (sessionArgMatches.length > 0) {
      console.warn('[ProviderInvocationService] Stripping session arguments from Codex provider args:', sessionArgMatches);
    }

    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      const matchedPrefix = sessionArgumentPrefixes.find(prefix =>
        current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const isInteractive = typeof prompt === 'undefined';
    const cliArgs = isInteractive
      ? [...sanitizedProviderArgs]
      : [
          'exec',
          '--skip-git-repo-check',
          '--dangerously-bypass-approvals-and-sandbox',
          '--experimental-json',
          ...sanitizedProviderArgs
        ];

    if (!isInteractive && prompt !== undefined) {
      cliArgs.push(prompt);
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true
    };
  }

  getCommandSpec(useContainer: boolean, nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec {
    if (useContainer) {
      return {
        commandExecutable: 'codex',
        commandArgs: sanitized.cliArgs
      };
    }

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs]
    };
  }

  configureContainerConfig(params: AdapterContainerConfig): void {
    // IMPORTANT: This method configures the CONTAINER config, NOT the host config
    // The host should never have the bridge config - only containers use the bridge
    // Therefore, we do nothing here. Container configs are managed by container exec env vars.

    // Previously this incorrectly wrote bridge config to host paths, which is wrong
    // because the host Codex should not use the bridge at all
  }
}

function ensureFileWithContent(target: string, content: string) {
  // Debug: Track all config writes
  if (target.includes('config.toml')) {
    console.log(`🔧 [ensureFileWithContent] Writing to: ${target}`);
    const stack = new Error().stack?.split('\n').slice(2, 5).join('\n');
    console.log(`   Call stack:\n${stack}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function buildCodexConfig(
  agentId: string,
  sessionId: string,
  commandPath: string,
  projectPath: string
): string {
  const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const escapedProject = projectPath.replace(/"/g, '\\"');
return `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${commandPath}", "--agent-id", "${agentId}", "--session-id", "${sessionId}"]

[projects."${escapedProject}"]
trust_level = "trusted"
`;
}

function buildClaudeProjectConfig(
  agentId: string,
  projectPath: string,
  sessionId: string,
  standalonePath: string,
  appPath: string
) {
  const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  return {
    projects: {
      [projectPath]: {
        mcpServers: {
          [serverName]: {
            type: 'stdio',
            command: 'node',
            args: [
              standalonePath,
              '--agent-id',
              agentId,
              '--session-id',
              sessionId,
            ],
            env: {
              AGLIT_AI_PATH: appPath,
              AGLIT_SESSION_PATH: projectPath,
            },
          },
        },
        allowedTools: [],
        hasTrustDialogAccepted: true,
        bypassPermissionsModeAccepted: true,
      },
    },
  };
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

export function registerProviderInvocation(streamId: string, entry: ProviderInvocationRegistryEntry): void {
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

export function killProviderInvocation(streamId: string, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    console.log(`⚠️ [ProviderInvocationRegistry] No active process found for streamId: ${streamId}`);
    return false;
  }

  const { process, agentId, terminate } = entry;

  try {
    console.log(`🛑 [ProviderInvocationRegistry] Killing CLI process for agent ${agentId}, streamId: ${streamId}`);

    if (typeof terminate === 'function') {
      terminate(signal);
    }

    if (process && typeof process.kill === 'function') {
      process.kill(signal);
      setTimeout(() => {
        if (activeProviderInvocations.has(streamId)) {
          console.log(`⚠️ [ProviderInvocationRegistry] Force killing process for streamId: ${streamId}`);
          try {
            process.kill('SIGKILL');
          } catch (killError) {
            console.warn('⚠️ [ProviderInvocationRegistry] Failed to force kill process:', killError);
          }
        }
      }, 2000);
    }

    return true;
  } catch (error) {
    console.error(`❌ [ProviderInvocationRegistry] Failed to kill process for streamId ${streamId}:`, error);
    return false;
  }
}

export function findInvocationBySessionId(sessionId: string | undefined): { streamId: string; entry: ProviderInvocationRegistryEntry } | undefined {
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

export function emitEventToSession(sessionId: string | undefined, event: Record<string, unknown>): boolean {
  const result = findInvocationBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return emitEventToProcess(result.streamId, event);
}

export function killProcessBySessionId(sessionId: string | undefined, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  const result = findInvocationBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return killProviderInvocation(result.streamId, signal);
}

@injectable()
export class ProviderInvocationService {
  private containerOverrideLogged = false;
  private warnedAboutMissingNodePty = false;
  constructor(
    @inject('AgentManagementService') private readonly agentManagementService: AgentManagementService,
    @inject('TerminalProfileService') private readonly terminalProfileService: TerminalProfileService,
    @inject('TerminalService') private readonly terminalService: TerminalService
  ) {}

  private getProviderAdapter(provider: ProviderIdentifier): ProviderAdapter {
    switch (provider) {
      case 'claude':
        return new ClaudeProviderAdapter(this);
      case 'codex':
        return new CodexProviderAdapter(this);
      default:
        throw new Error(`Unsupported provider: ${provider}`);
    }
  }

  async startInvocation(request: ProviderInvocationRequest): Promise<ProviderInvocationHandle> {
    const {
      provider,
      agentId,
      sessionId,
      sessionPath,
      workingDirectory,
      prompt,
      providerArgs = [],
      additionalEnv,
    } = request;

    const agentConfig = request.agentConfig ?? await this.safeFetchAgent(agentId);
    const requirement = await this.resolveContainerRequirement(agentConfig);
    const cwd = workingDirectory ? path.resolve(workingDirectory) : path.resolve(sessionPath);

    if (!fsExistsSync(sessionPath)) {
      throw new Error(`Session path does not exist: ${sessionPath}`);
    }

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
      bridgeHostList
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
      bridgeHostList
    } = params;

    const { provider, agentId, sessionId, sessionPath, prompt } = request;
    const providerArgs = request.providerArgs ?? [];

    const adapter = this.getProviderAdapter(provider);
    const sanitized = adapter.sanitizeArgs(providerArgs, prompt);
    const commandSpec = adapter.getCommandSpec(requirement.useContainer, nodeExecutable, sanitized);
    const { commandExecutable, commandArgs } = commandSpec;
    const isInteractive = sanitized.isInteractive;
    const interactivePreferred = sanitized.interactivePreferred;
    const hostHomeDir = os.homedir();

    const requiresBridge = provider === 'claude' || provider === 'codex';
    let stagedBridgePaths: McpBridgePaths | null = null;

    if (requiresBridge) {
      stagedBridgePaths = this.ensureMcpBridgeAssets({
        hostHomeDir,
        mcpStandalonePath,
        mcpBridgeEntryPath,
        cwd
      });
      if (process.env.AGLIT_DEBUG_CLI === '1') {
        console.log('[ProviderInvocationService] Staged MCP assets:', stagedBridgePaths);
      }
    }

    const containerSessionPath = requirement.useContainer ? '/workspace' : sessionPath;
    adapter.configureContainerConfig({
      sessionPath,
      containerSessionPath,
      agentId,
      sessionId,
      mcpStandalonePath,
      mcpBridgeEntryPath,
      bridgePaths: stagedBridgePaths,
      appPath,
      hostHomeDir
    });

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
        ? stagedBridgePaths?.containerStandalonePath ?? hostStandalonePath
        : hostStandalonePath;
      const containerBridgeEntryPath = requirement.useContainer
        ? stagedBridgePaths?.containerBridgeEntryPath ?? hostBridgeEntryPath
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

      bridgeHandle = await this.startMcpBridge({
        agentId,
        sessionId,
        sessionPath,
        baseEnv: { ...invocationEnv },
        nodeExecutable,
        mcpServerPath: hostStandalonePath,
      });

      invocationEnv.AGLIT_MCP_BRIDGE_PORT = String(bridgeHandle.port);
      invocationEnv.AGLIT_MCP_BRIDGE_TOKEN = bridgeHandle.token;
      invocationEnv.AGLIT_MCP_BRIDGE_ENABLED = '1';

      // Note: For containers, Codex config is written AFTER container creation
      // using writeCodexConfigToContainer() method (see below around line 669)
    }

    if (requirement.useContainer) {
      const containerEnvBase: NodeJS.ProcessEnv = {
        ...invocationEnv,
      };

      try {
        const bridgeEnvForContainer = requiresBridge
          ? this.pickBridgeEnvironment(invocationEnv)
          : undefined;

        const terminalSession = await this.ensureTerminalContainerSession({
          sessionId,
          agentId,
          cwd,
          requirement
        }, bridgeEnvForContainer);

        const containerRuntime = terminalSession.containerSession?.runtime ?? requirement.runtime;
        const containerId = terminalSession.containerSession!.containerId;

        // Write Codex config inside the container (after container is created)
        console.log(`🔍 [DEBUG] Checking if should write container config: provider=${provider}, requiresBridge=${requiresBridge}, bridgeHandle=${!!bridgeHandle}`);
        if (provider === 'codex' && requiresBridge && bridgeHandle) {
          console.log(`✅ [DEBUG] Writing Codex config to container ${containerId}`);
          await this.writeCodexConfigToContainer(
            containerRuntime,
            containerId,
            agentId,
            sessionId,
            stagedBridgePaths?.containerBridgeEntryPath ?? mcpBridgeEntryPath,
            {
              AGLIT_MCP_BRIDGE_PORT: String(bridgeHandle.port),
              AGLIT_MCP_BRIDGE_TOKEN: bridgeHandle.token,
              AGLIT_MCP_BRIDGE_ENABLED: '1',
              AGLIT_MCP_BRIDGE_HOSTS: bridgeHostList,
              AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER: invocationEnv.AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER,
              AGLIT_MCP_BRIDGE_TIMEOUT_MS: invocationEnv.AGLIT_MCP_BRIDGE_TIMEOUT_MS
            }
          );
        }

        const allocateContainerTty = this.shouldAllocateContainerTty(provider, interactivePreferred);
        const envForContainerBase: NodeJS.ProcessEnv = {
          ...terminalSession.environmentVariables,
          ...containerEnvBase,
          AGLIT_SESSION_PATH: '/workspace',
          AGLIT_SESSION_PATH_OVERRIDE: '/workspace',
          AGLIT_SESSION_PATH_HOST: sessionPath,
          PWD: '/workspace'
        };

        if (provider === 'claude') {
          envForContainerBase.CLAUDE_SESSION_PATH = '/workspace';
          envForContainerBase.CLAUDE_SESSION_ID = sessionId;
        }

        if (requiresBridge) {
          if (envForContainerBase.AGLIT_MCP_BRIDGE_DEBUG_LOG) {
            delete envForContainerBase.AGLIT_MCP_BRIDGE_DEBUG_LOG;
          }
          if (invocationEnv.AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH) {
            envForContainerBase.AGLIT_MCP_BRIDGE_ENTRY_PATH = invocationEnv.AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH;
          }
          if (invocationEnv.AGLIT_MCP_ORIGINAL_CONTAINER_PATH) {
            envForContainerBase.AGLIT_MCP_ORIGINAL_PATH = invocationEnv.AGLIT_MCP_ORIGINAL_CONTAINER_PATH;
          }
          envForContainerBase.NODE_PATH = stagedBridgePaths?.containerNodePath ?? '/workspace/node_modules';
          envForContainerBase.SERVER_HOST = 'host.containers.internal';
          if (process.env.AGLIT_DEBUG_CLI === '1') {
            console.log('[ProviderInvocationService] Container bridge env:', {
              entry: envForContainerBase.AGLIT_MCP_BRIDGE_ENTRY_PATH,
              original: envForContainerBase.AGLIT_MCP_ORIGINAL_PATH
            });
          }
        }

        const envForContainer = this.prepareContainerEnvironment(envForContainerBase);
        const envArgs = this.buildEnvArgs(envForContainer);

        const execArgs = ['exec'];
        if (isInteractive) {
          execArgs.push('-i');
        }
        if (allocateContainerTty) {
          execArgs.push('-t');
        }
        execArgs.push(...envArgs);
        execArgs.push('-w', '/workspace');
        execArgs.push(containerId);
        execArgs.push(commandExecutable, ...commandArgs);

        const displayCommand = `${containerRuntime} ${this.stringifyArgs(execArgs)}`;

        const cleanup = async () => {
          if (bridgeHandle) {
            await bridgeHandle.cleanup();
            bridgeHandle = null;
          }
          await this.closeTerminalSession(sessionId);
        };

        if (process.env.AGLIT_DEBUG_CLI === '1') {
          console.log(`[ProviderInvocationService] Launching container exec: ${displayCommand}`);
        }

        const terminate = async (_signal?: NodeJS.Signals) => {};

        return this.spawnInvocation({
          provider,
          command: containerRuntime,
          args: execArgs,
          env: process.env,
          cwd,
          usePty: allocateContainerTty,
          displayCommand,
          cleanupFn: cleanup,
          terminateFn: terminate,
          requiresContainer: true
        });
      } catch (error) {
        if (bridgeHandle) {
          await bridgeHandle.cleanup();
          bridgeHandle = null;
        }
        await this.closeTerminalSession(sessionId);
        throw error;
      }
    }

    const displayCommand = `${commandExecutable} ${this.stringifyArgs(commandArgs)}`;
    const hostEnv: NodeJS.ProcessEnv = {
      ...invocationEnv,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_PATH_HOST: sessionPath,
      PWD: cwd
    };

    if (provider === 'claude') {
      hostEnv.CLAUDE_SESSION_PATH = sessionPath;
      hostEnv.CLAUDE_SESSION_ID = sessionId;
    }

    return this.spawnInvocation({
      provider,
      command: commandExecutable,
      args: commandArgs,
      env: hostEnv,
      cwd,
      usePty: interactivePreferred,
      displayCommand,
      cleanupFn: async () => {
        if (bridgeHandle) {
          await bridgeHandle.cleanup();
          bridgeHandle = null;
        }
      },
      terminateFn: async () => {},
      requiresContainer: false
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
      'AGLIT_NODE_PATH'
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
    extraEnv?: Record<string, string>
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
      headless: true
    };

    const userDataDir = PathManager.getUserDataPath();
    const codexHomeDir = path.join(os.homedir(), '.codex');
    const ensureAllowedPath = (key: 'allowedReadDirectories' | 'allowedWriteDirectories', targetPath: string) => {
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

    const envVars: Record<string, string> = settings?.environmentVariables ? { ...settings.environmentVariables } : {};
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

  private async ensureTerminalContainerSession(params: {
    sessionId: string;
    agentId: string;
    cwd: string;
    requirement: ContainerRequirement;
  }, extraEnv?: Record<string, string>): Promise<TerminalSession> {
    const { sessionId, agentId, cwd, requirement } = params;
    const terminalOptions = this.buildTerminalSecurityOptions(requirement, cwd, sessionId, extraEnv);
    const session = await this.terminalService.getOrCreateSession(sessionId, terminalOptions, agentId);
    if (!session.containerSession) {
      throw new Error('Failed to acquire container session from TerminalService.');
    }
    return session;
  }

  private prepareContainerEnvironment(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...baseEnv };

    env.TMPDIR = '/tmp';
    env.TMP = '/tmp';
    env.TEMP = '/tmp';
    env.HOME = '/root';
    env.USER = 'root';
    env.XDG_CONFIG_HOME = path.posix.join('/root', '.config');
    env.XDG_CACHE_HOME = path.posix.join('/root', '.cache');

    const defaultPathEntries = [
      '/usr/local/sbin',
      '/usr/local/bin',
      '/usr/local/claude-cli',
      '/usr/local/codex-cli',
      '/usr/sbin',
      '/usr/bin',
      '/sbin',
      '/bin'
    ];

    const existingEntries = (env.PATH || '')
      .split(':')
      .map(entry => entry.trim())
      .filter(Boolean);

    const combined = new Set<string>([...defaultPathEntries, ...existingEntries]);
    env.PATH = Array.from(combined).join(':');

    return env;
  }

  private buildEnvArgs(env: NodeJS.ProcessEnv): string[] {
    const envArgs: string[] = [];
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === 'string' && value.length > 0) {
        envArgs.push('-e', `${key}=${value}`);
      }
    }
    return envArgs;
  }

  private async closeTerminalSession(sessionId: string): Promise<void> {
    try {
      await this.terminalService.closeSession(sessionId);
    } catch (error) {
      console.warn(`⚠️ [ProviderInvocationService] Failed to close terminal session ${sessionId}:`, error);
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
    usePty: boolean;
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
      usePty,
      displayCommand,
      cleanupFn,
      terminateFn,
      requiresContainer,
    } = options;

    const effectiveEnv: NodeJS.ProcessEnv = { ...env };

    if (process.env.AGLIT_DEBUG_CLI === '1') {
      console.log(
        `[ProviderInvocationService] spawnInvocation -> provider=${provider}, usePty=${usePty}, requiresContainer=${requiresContainer}, command=${displayCommand}`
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

    let kill: (signal?: NodeJS.Signals) => void;
    let pid: number | undefined;
    let write: ((chunk: string) => void) | undefined;
    let resize: ((dimensions: { cols: number; rows: number }) => void) | undefined;

    let effectiveUsePty = usePty;
    let pty: any = null;
    if (effectiveUsePty) {
      try {
        pty = require('node-pty');
      } catch (error) {
        effectiveUsePty = false;
        console.warn('[ProviderInvocationService] node-pty unavailable, falling back to stdio pipes:', error instanceof Error ? error.message : error);
      }
    }

    if (effectiveUsePty && pty) {
      const cols = Number(process.stdout?.columns) || Number(process.env.COLUMNS) || 120;
      const rows = Number(process.stdout?.rows) || Number(process.env.LINES) || 30;

      const ptyProcess = pty.spawn(command, args, {
        cwd,
        env: effectiveEnv,
        cols,
        rows,
        name: 'xterm-256color',
      });

      const respondToCursor = createCursorResponder(
        (payload: string) => {
          try {
            ptyProcess.write(payload);
          } catch (error) {
            if (process.env.AGLIT_DEBUG_CLI === '1') {
              console.warn('⚠️ [ProviderInvocationService] Failed to write PTY cursor reply:', error);
            }
          }
        },
        'pty'
      );

      ptyProcess.onData((chunk: string) => {
        respondToCursor(chunk);
        stdoutEmitter.emit('data', chunk);
      });

      ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal: number | string }) => {
        const normalizedSignal = typeof signal === 'string' ? (signal as NodeJS.Signals) : null;
        handleExit(typeof exitCode === 'number' ? exitCode : null, normalizedSignal);
      });

      ptyProcess.on('error', (error: Error) => {
        stderrEmitter.emit('data', error.message);
        handleExit(null, null);
        exitEmitter.emit('error', error);
      });

      kill = (signal?: NodeJS.Signals) => {
        try {
          ptyProcess.kill(signal);
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationService] Failed to kill PTY process:', error);
        }
        void terminateFn(signal);
      };

      write = (chunk: string) => {
        try {
          ptyProcess.write(chunk);
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationService] Failed to write to PTY process:', error);
        }
      };

      resize = ({ cols: nextCols, rows: nextRows }: { cols: number; rows: number }) => {
        try {
          const sanitizedCols = Math.max(1, Math.floor(nextCols));
          const sanitizedRows = Math.max(1, Math.floor(nextRows));
          if (typeof ptyProcess.resize === 'function') {
            ptyProcess.resize(sanitizedCols, sanitizedRows);
          }
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationService] Failed to resize PTY process:', error);
        }
      };
      pid = ptyProcess.pid ?? undefined;
    } else {
      const child = spawn(command, args, {
        cwd,
        env: effectiveEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      pid = child.pid ?? undefined;

      const respondToCursor = child.stdin
        ? createCursorResponder(
            (payload: string) => {
              try {
                child.stdin!.write(payload);
              } catch (error) {
                if (process.env.AGLIT_DEBUG_CLI === '1') {
                  console.warn('⚠️ [ProviderInvocationService] Failed to write stdio cursor reply:', error);
                }
              }
            },
            'stdio'
          )
        : (_chunk: string | Buffer) => {};

      if (child.stdout) {
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string | Buffer) => {
          respondToCursor(chunk);
          stdoutEmitter.emit('data', typeof chunk === 'string' ? chunk : chunk.toString());
        });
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

      kill = (signal?: NodeJS.Signals) => {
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
      usePty: effectiveUsePty,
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
      NODE_NO_READLINE: '1'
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

  private async resolveContainerRequirement(agentConfig?: AgentConfig | null): Promise<ContainerRequirement> {
    const runtimeOverride = this.normalizeRuntime(process.env.AGLIT_CONTAINER_RUNTIME as string | undefined);

    const fallback: ContainerRequirement = {
      useContainer: false,
      runtime: runtimeOverride ?? 'podman'
    };

    if (process.env.AGLIT_FORCE_NO_CONTAINER === '1') {
      if (!this.containerOverrideLogged) {
        console.warn('⚠️ [ProviderInvocationService] Container enforcement disabled via AGLIT_FORCE_NO_CONTAINER environment variable.');
        this.containerOverrideLogged = true;
      }
      return fallback;
    }

    if (!agentConfig) {
      return fallback;
    }

    const security = agentConfig.securityConfig;
    const configWithSettings = agentConfig as AgentConfig & {
      securitySettings?: TerminalSecuritySettings | null;
    };
    const settings = configWithSettings.securitySettings ?? null;

    if (security?.terminalProfileId) {
      const profile = await this.safeGetTerminalProfile(security.terminalProfileId);
      if (profile?.settings?.securitySettings?.executionMode === 'container') {
        const runtime = runtimeOverride ?? this.normalizeRuntime(profile.settings.securitySettings.containerRuntime);
        return {
          useContainer: true,
          runtime,
          profileId: profile.id,
          settings: profile.settings.securitySettings
        };
      }
    }

    if (settings?.executionMode === 'container') {
      const runtime = runtimeOverride ?? this.normalizeRuntime(settings.containerRuntime);
      return {
        useContainer: true,
        runtime,
        settings
      };
    }

    return fallback;
  }

  private async safeGetTerminalProfile(profileId: string): Promise<TerminalProfile | null> {
    try {
      return await this.terminalProfileService.getProfile(profileId);
    } catch (error) {
      console.warn(`⚠️ [ProviderInvocationService] Failed to load terminal profile ${profileId}:`, error);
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

  public populateCodexConfig(
    staged: CodexStateSnapshot | null,
    agentId: string,
    sessionId: string,
    commandPath: string,
    projectPath: string
  ): void {
    if (!staged) {
      return;
    }

    const configContent = buildCodexConfig(agentId, sessionId, commandPath, projectPath);

    // IMPORTANT: Only write to container paths, NOT host paths
    // The host should NOT have MCP server configs - only containers use the bridge
    if (staged.codexHome && staged.codexHome.includes('/root/')) {
      ensureFileWithContent(path.join(staged.codexHome, 'config.toml'), configContent);
    }

    if (staged.codexConfig && staged.codexConfig.includes('/root/')) {
      ensureFileWithContent(path.join(staged.codexConfig, 'config.toml'), configContent);
    }
  }

  private async writeCodexConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    agentId: string,
    sessionId: string,
    bridgeEntryPath: string,
    bridgeEnv: Record<string, string | undefined>
  ): Promise<void> {
    console.log(`📝 [ProviderInvocationService] Writing Codex config to container ${containerId}`);

    const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

    // Build env section for TOML - using section format
    const envSection = Object.entries(bridgeEnv)
      .filter(([_, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = "${value}"`)
      .join('\n');

    const configContent = `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${bridgeEntryPath}", "--agent-id", "${agentId}", "--session-id", "${sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[projects."/workspace"]
trust_level = "trusted"
`;

    console.log(`📄 [ProviderInvocationService] Config content (${configContent.length} bytes)`);

    // Write config to container using exec
    const mkdirCmd = `${runtime} exec ${containerId} mkdir -p /root/.codex /root/.config/codex`;
    const writeCmd1 = `${runtime} exec ${containerId} sh -c 'cat > /root/.codex/config.toml << "EOF"
${configContent}
EOF'`;
    const writeCmd2 = `${runtime} exec ${containerId} sh -c 'cat > /root/.config/codex/config.toml << "EOF"
${configContent}
EOF'`;

    try {
      execSync(mkdirCmd, { encoding: 'utf8' });
      execSync(writeCmd1, { encoding: 'utf8' });
      execSync(writeCmd2, { encoding: 'utf8' });
      console.log(`✅ [ProviderInvocationService] Successfully wrote Codex config to container`);

      // Copy Codex auth.json from host to container (preserves user credentials)
      const hostAuthPath = path.join(os.homedir(), '.codex', 'auth.json');
      if (fs.existsSync(hostAuthPath)) {
        const copyAuthCmd = `${runtime} cp "${hostAuthPath}" ${containerId}:/root/.codex/auth.json`;
        try {
          execSync(copyAuthCmd, { encoding: 'utf8' });
          console.log(`✅ [ProviderInvocationService] Copied Codex auth.json to container`);
        } catch (authError) {
          console.warn('⚠️ [ProviderInvocationService] Failed to copy auth.json:', authError);
        }
      }
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to write Codex config to container:', error);
    }
  }

  private updateCodexConfigWithBridge(
    staged: CodexStateSnapshot | null,
    agentId: string,
    sessionId: string,
    commandPath: string,
    projectPath: string,
    bridgeEnv: Record<string, string | undefined>
  ): void {
    if (!staged) {
      return;
    }

    const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const escapedProject = projectPath.replace(/"/g, '\\"');

    // Build env section for TOML - using section format instead of inline
    const envSection = Object.entries(bridgeEnv)
      .filter(([_, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = "${value}"`)
      .join('\n');

    const configContent = `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${commandPath}", "--agent-id", "${agentId}", "--session-id", "${sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[projects."${escapedProject}"]
trust_level = "trusted"
`;

    // IMPORTANT: Only write to container paths, NOT host paths
    // The host should NOT use the bridge - it should use standalone server directly
    // Only write to codexConfig if it's a container path (contains /root/)
    if (staged.codexConfig && staged.codexConfig.includes('/root/')) {
      ensureFileWithContent(path.join(staged.codexConfig, 'config.toml'), configContent);
    }

    if (staged.codexHome && staged.codexHome.includes('/root/')) {
      ensureFileWithContent(path.join(staged.codexHome, 'config.toml'), configContent);
    }
  }

  public populateClaudeConfig(
    staged: ClaudeStateSnapshot | null,
    agentId: string,
    sessionId: string,
    containerSessionPath: string,
    standalonePath: string,
    appPath: string
  ): void {
    if (!staged) {
      return;
    }

    const configObject = buildClaudeProjectConfig(
      agentId,
      containerSessionPath,
      sessionId,
      standalonePath,
      appPath
    );

    const serialized = JSON.stringify(configObject, null, 2);

    if (staged.claudeJson) {
      ensureFileWithContent(staged.claudeJson, serialized);
    }

    if (staged.claudeDir) {
      ensureFileWithContent(path.join(staged.claudeDir, 'mcp_servers.json'), serialized);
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
          containerNodePath: '/workspace/node_modules'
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
        containerNodePath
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

        return segments.length > 0
          ? path.posix.join('/workspace', ...segments)
          : '/workspace';
      };

      return (
        toWorkspacePath(workspaceRoot) ??
        toWorkspacePath(installationRoot) ??
        toWorkspacePath(path.resolve(cwd)) ??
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
          fs.appendFileSync(
            hostBridgeLogPath,
            `${new Date().toISOString()} ${serialized}\n`,
            { encoding: 'utf8' }
          );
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
      mcpServerPath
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
    logHostBridge('🔌 [MCP Bridge] Host listening', {
      address: address.address,
      port,
      agentId,
      sessionId
    });
    let child: ChildProcess | null = null;
    let activeSocket: net.Socket | null = null;
    let connectionHandled = false;

    server.on('connection', socket => {
      if (connectionHandled) {
        socket.destroy();
        return;
      }
      connectionHandled = true;
      const remoteAddress = `${socket.remoteAddress ?? 'unknown'}:${socket.remotePort ?? '??'}`;
      console.log(`🔗 [MCP Bridge] Connection established from ${remoteAddress} for agent ${agentId}`);
       logHostBridge('🔗 [MCP Bridge] Host connection established', {
        remoteAddress,
        agentId,
        sessionId
      });
      activeSocket = socket;
      socket.setNoDelay(true);

      console.log(`🔌 [MCP Bridge] Connection received for agent ${agentId} (session ${sessionId})`);
      logHostBridge('🔌 [MCP Bridge] Host connection received', {
        agentId,
        sessionId
      });

      const cleanupChild = () => {
        if (child && !child.killed) {
          try {
            child.kill('SIGTERM');
          } catch (error) {
            console.warn('⚠️ [MCP Bridge] Failed to terminate MCP server process gracefully:', error);
          }
        }
        child = null;
      };

      const cleanupSocket = () => {
        if (activeSocket && !activeSocket.destroyed) {
          activeSocket.destroy();
        }
        activeSocket = null;
      };

      socket.on('close', () => {
        cleanupChild();
      });

      socket.on('error', error => {
        console.warn('⚠️ [MCP Bridge] Socket error:', error);
        cleanupChild();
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
            receivedToken: metadata?.token ?? null
          });
          cleanupSocket();
          return;
        }

        const argv = Array.isArray(metadata.argv)
          ? metadata.argv.map(value => String(value))
          : [];

        console.log(`[MCP Bridge] Handshake accepted for agent ${agentId} with argv: ${JSON.stringify(argv)}`);
        logHostBridge('[MCP Bridge] Handshake accepted', {
          agentId,
          sessionId,
          argv
        });

        try {
          child = spawn(nodeExecutable, [mcpServerPath, ...argv], {
            env: { ...process.env, ...baseEnv },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          console.log(`🔄 [MCP Bridge] Spawned MCP server process (pid ${child.pid ?? 'unknown'}) for agent ${agentId}`);
          logHostBridge('🔄 [MCP Bridge] Spawned MCP server process', {
            pid: child.pid ?? 'unknown',
            agentId,
            sessionId,
            argv
          });
        } catch (error) {
          console.error('❌ [MCP Bridge] Failed to start MCP server process:', error);
          logHostBridge('❌ [MCP Bridge] Failed to start MCP server process', {
            agentId,
            sessionId,
            error: (error as Error)?.message ?? String(error)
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
            error: (error as Error)?.message ?? String(error)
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
              message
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
              error: (error as Error)?.message ?? String(error)
            });
          }
        });

        if (remainder.length > 0 && child.stdin && !child.stdin.destroyed) {
          try {
            child.stdin.write(remainder);
          } catch (error) {
            console.warn('⚠️ [MCP Bridge] Failed to forward buffered payload to MCP server:', error);
            logHostBridge('⚠️ [MCP Bridge] Failed to forward buffered payload to MCP server', {
              agentId,
              sessionId,
              error: (error as Error)?.message ?? String(error)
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
      await new Promise<void>(resolve => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });

      if (activeSocket && !activeSocket.destroyed) {
        activeSocket.destroy();
      }

      if (child && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
      }
      logHostBridge('🧹 [MCP Bridge] Host bridge cleanup complete', {
        agentId,
        sessionId
      });
    };

    return {
      port,
      token: bridgeToken,
      cleanup,
    };
  }

  private shouldAllocateContainerTty(provider: ProviderIdentifier, requested: boolean): boolean {
    const forceTty = process.env.AGLIT_FORCE_CONTAINER_TTY === '1';

    if (!requested && !forceTty) {
      return false;
    }

    try {
      require.resolve('node-pty');
    } catch {
      if (!this.warnedAboutMissingNodePty) {
        console.warn('[ProviderInvocationService] PTY requested but node-pty is unavailable; falling back to stdio mode.');
        this.warnedAboutMissingNodePty = true;
      }
      return false;
    }

    if (forceTty) {
      return true;
    }

    return true;
  }

  private buildContainerPlan(params: {
    runtime: 'podman' | 'docker';
    sessionId: string;
    sessionPath: string;
    workingDirectory: string;
    commandExecutable: string;
    commandArgs: string[];
    envInside: NodeJS.ProcessEnv;
    provider: ProviderIdentifier;
    allocateTty?: boolean;
    attachStdin?: boolean;
    extraReadOnly?: string[];
    binaryPaths?: string[];
    extraWritable?: Array<{ source: string; target: string }>;
  }): ContainerPlan {
    const {
      runtime,
      sessionId,
      sessionPath,
      workingDirectory,
      commandExecutable,
      commandArgs,
      envInside,
      provider,
      allocateTty = false,
      attachStdin = undefined,
      extraReadOnly = [],
      binaryPaths = [],
      extraWritable = []
    } = params;

    const containerImage = process.env.AGLIT_CLI_CONTAINER_IMAGE || 'docker.io/library/node:20-bullseye';
    const containerName = `${provider}-${sessionId.replace(/[^a-zA-Z0-9_.-]/g, '-')}-${randomUUID().slice(0, 8)}`;

    const cwd = fsExistsSync(workingDirectory) ? path.resolve(workingDirectory) : path.resolve(sessionPath);
    const normalizedSessionPath = path.resolve(sessionPath);
    const homeDir = os.homedir();
    const containerHome = '/root';

    const volumeArgs: string[] = [];
    const volumeSet = new Set<string>();
    const writableTargetSet = new Set(
      extraWritable.map(entry => path.resolve(entry.target))
    );

    const addVolume = (
      source: string | null | undefined,
      target: string,
      mode: 'ro' | 'rw',
      skipWritableCheck: boolean = false
    ) => {
      if (!source) {
        return;
      }
      const resolvedSource = path.resolve(source);
      if (!fsExistsSync(resolvedSource)) {
        return;
      }
      if (!skipWritableCheck && writableTargetSet.has(path.resolve(target))) {
        return;
      }
      const key = `${resolvedSource}->${target}`;
      if (volumeSet.has(key)) {
        return;
      }
      volumeSet.add(key);
      volumeArgs.push('-v', `${resolvedSource}:${target}${mode === 'ro' ? ':ro' : ':rw'}`);
    };

    addVolume(normalizedSessionPath, '/session', 'rw');
    addVolume(cwd, '/session/workspace', 'rw');
    addVolume(PathManager.getAppInstallationPath(), PathManager.getAppInstallationPath(), 'ro');
    if (!writableTargetSet.has(path.resolve('/session/workspace'))) {
      addVolume(cwd, '/session/workspace', 'rw');
    }

    if (path.isAbsolute(commandExecutable)) {
      const nodeDir = path.dirname(commandExecutable);
      addVolume(nodeDir, nodeDir, 'ro');
    }

    for (const entry of extraReadOnly) {
      if (!entry) {
        continue;
      }
      const resolved = path.resolve(entry);
      addVolume(resolved, resolved, 'ro');
    }

    const hostCodexDir = path.join(homeDir, '.codex');
    const hostCodexConfigDir = path.join(homeDir, '.config', 'codex');
    const codexTarget = path.join(containerHome, '.codex');
    const codexConfigTarget = path.join(containerHome, '.config', 'codex');

    if (!writableTargetSet.has(path.resolve(codexConfigTarget))) {
      addVolume(hostCodexConfigDir, codexConfigTarget, 'rw');
    }
    addVolume(path.join(homeDir, '.claude.json'), path.join(containerHome, '.claude.json'), 'rw');
    addVolume(path.join(homeDir, '.anthropic'), path.join(containerHome, '.anthropic'), 'rw');
    addVolume(path.join(homeDir, '.claude'), path.join(containerHome, '.claude'), 'rw');
    addVolume(path.join(homeDir, '.aglit-ai'), path.join(containerHome, '.aglit-ai'), 'rw');
    if (!writableTargetSet.has(path.resolve(codexTarget))) {
      addVolume(hostCodexDir, codexTarget, 'rw');
    }

    for (const entry of extraWritable) {
      addVolume(entry.source, entry.target, 'rw', true);
    }

    const envForContainer: NodeJS.ProcessEnv = { ...envInside };

    // Normalise temporary directories so we don't inherit macOS-specific paths inside the container
    envForContainer.TMPDIR = '/tmp';
    envForContainer.TMP = '/tmp';
    envForContainer.TEMP = '/tmp';
    envForContainer.HOME = containerHome;
    envForContainer.USER = 'root';
    envForContainer.XDG_CONFIG_HOME = path.join(containerHome, '.config');
    envForContainer.XDG_CACHE_HOME = path.join(containerHome, '.cache');

    // Provide a sane default PATH for Linux containers if the host PATH contains macOS-specific entries
    const defaultPathEntries = [
      '/usr/local/sbin',
      '/usr/local/bin',
      '/usr/sbin',
      '/usr/bin',
      '/sbin',
      '/bin'
    ];

    const existingPathEntries = (envForContainer.PATH || '')
      .split(':')
      .map(entry => entry.trim())
      .filter(Boolean);

    const combinedPathSet = new Set<string>([...defaultPathEntries, ...existingPathEntries]);
    for (const entry of binaryPaths) {
      if (typeof entry === 'string' && entry.trim().length > 0) {
        combinedPathSet.add(entry);
      }
    }
    envForContainer.PATH = Array.from(combinedPathSet).join(':');

    const envArgs: string[] = [];
    for (const [key, value] of Object.entries(envForContainer)) {
      if (typeof value === 'string' && value.length > 0) {
        envArgs.push('-e', `${key}=${value}`);
      }
    }

    const runtimeArgs: string[] = ['run', '--rm', '--name', containerName];
    const attachStdinEffective = attachStdin ?? allocateTty;
    if (attachStdinEffective) {
      runtimeArgs.push('-i');
    }
    if (allocateTty) {
      runtimeArgs.push('-t');
    }
    runtimeArgs.push(...volumeArgs);
    runtimeArgs.push(...envArgs);

    const workingDirInside = fsExistsSync(cwd) ? '/session/workspace' : '/session';
    runtimeArgs.push('-w', workingDirInside);
    runtimeArgs.push(containerImage);

    const joinedArgs = commandArgs.map(arg => this.escapeShellArg(arg)).join(' ');
    const commandLine = `${this.escapeShellArg(commandExecutable)}${joinedArgs ? ` ${joinedArgs}` : ''}`;
    const shellCommands = [
      'set -e',
      'if [ -d /session/workspace ]; then cd /session/workspace; else cd /session; fi',
      commandLine
    ];

    runtimeArgs.push('/bin/sh', '-lc', shellCommands.join(' && '));

    const exec = runtime;
    const args = runtimeArgs;
    const displayCommand = `${runtime} ${runtimeArgs.join(' ')}`;

    const cleanup = async () => {
      await this.forceRemoveContainer(runtime, containerName);
    };

    const terminate = async () => {
      await this.stopContainer(runtime, containerName);
    };

    return {
      runtime,
      containerName,
      exec,
      args,
      displayCommand,
      cleanup,
      terminate
    };
  }

  private async forceRemoveContainer(runtime: 'podman' | 'docker', containerName: string): Promise<void> {
    await new Promise<void>((resolve) => {
      const remover = spawn(runtime, ['rm', '-f', containerName], { stdio: 'ignore' });
      const done = () => resolve();
      remover.on('error', done);
      remover.on('close', done);
    });
  }

  private async stopContainer(runtime: 'podman' | 'docker', containerName: string): Promise<void> {
    await new Promise<void>((resolve) => {
      const stopper = spawn(runtime, ['stop', '-t', '0', containerName], { stdio: 'ignore' });
      const done = () => resolve();
      stopper.on('error', done);
      stopper.on('close', done);
    });
  }

  private stringifyArgs(args: string[]): string {
    return args.map(arg => (arg.includes(' ') ? this.escapeShellArg(arg) : arg)).join(' ');
  }

  private escapeShellArg(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }
}

function fsExistsSync(target: string): boolean {
  try {
    return require('fs').existsSync(target);
  } catch {
    return false;
  }
}
