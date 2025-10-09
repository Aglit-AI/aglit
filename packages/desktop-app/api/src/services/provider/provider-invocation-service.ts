import type { ChildProcess } from 'child_process';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { resolveSharedCliPaths } from '../core/container-paths';

import {
  AgentConfig,
  PathManager,
  TerminalSecuritySettings
} from '@aglit-ai/types';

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

interface CodexStateSnapshot {
  codexHome?: string | null;
  codexConfig?: string | null;
}

interface ClaudeStateSnapshot {
  claudeDir?: string | null;
  claudeJson?: string | null;
}

function fsCopyDir(source: string, destination: string) {
  try {
    fs.rmSync(destination, { recursive: true, force: true });
  } catch {
    // ignore
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

function copyDirectoryContents(source: string, destination: string) {
  if (!fsExistsSync(source)) {
    return;
  }

  const entries = fs.readdirSync(source, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);

    try {
      if (entry.isDirectory()) {
        fs.mkdirSync(destinationPath, { recursive: true });
        copyDirectoryContents(sourcePath, destinationPath);
      } else if (entry.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(sourcePath);
        try {
          fs.symlinkSync(linkTarget, destinationPath);
        } catch {
          const resolvedTarget = fs.realpathSync(sourcePath);
          fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
          fs.copyFileSync(resolvedTarget, destinationPath);
        }
      } else {
        fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
        fs.copyFileSync(sourcePath, destinationPath);
      }
    } catch (error) {
      console.warn(`⚠️ Failed to copy Codex configuration entry ${sourcePath}:`, error);
    }
  }
}

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function buildCodexConfig(
  agentId: string,
  sessionId: string,
  standalonePath: string,
  projectPath: string
): string {
  const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const escapedProject = projectPath.replace(/"/g, '\\"');
return `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${standalonePath}", "--agent-id", "${agentId}", "--session-id", "${sessionId}"]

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
    @inject('TerminalProfileService') private readonly terminalProfileService: TerminalProfileService
  ) {}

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


    if (provider === 'claude') {
      const sanitizedProviderArgs: string[] = [];
      const sessionArgumentPrefixes = ['--session', '--session-id'];
      for (let i = 0; i < providerArgs.length; i++) {
        const current = providerArgs[i];
        const matchedPrefix = sessionArgumentPrefixes.find(prefix =>
          current === prefix || current.startsWith(`${prefix}=`)
        );
        if (matchedPrefix) {
          if (!current.includes('=')) {
            i += 1; // skip value token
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

      const sharedPaths = resolveSharedCliPaths();
      const claudeCliHostPath = sharedPaths.claudeCliPath;
      const codexVendorDirShared = sharedPaths.codexVendorDir;
      const claudeConfigPathShared = sharedPaths.claudeConfigPath;
      const anthropicDirShared = sharedPaths.anthropicDir;
      const isInteractive = typeof prompt === 'undefined';
      const interactivePreferred = true;
      const args = [claudeCliHostPath, '--dangerously-skip-permissions'];
      args.push(...sanitizedProviderArgs);
      if (prompt !== undefined) {
        args.push(prompt);
      }

      const commandExecutable = requirement.useContainer ? 'node' : nodeExecutable;
      let bridgeHandle: McpBridgeHandle | null = null;
      const hostHomeDir = os.homedir();
      let stagedClaudeState: ClaudeStateSnapshot | null = null;
      const extraWritableVolumes: Array<{ source: string; target: string }> = [];

      if (requirement.useContainer) {
        baseEnv.AGLIT_NODE_PATH = 'node';
        baseEnv.AGLIT_MCP_BRIDGE_HOSTS = bridgeHostList;
        baseEnv.AGLIT_MCP_ORIGINAL_PATH = mcpStandalonePath;
        baseEnv.AGLIT_MCP_ORIGINAL_NODE = nodeExecutable;
        baseEnv.AGLIT_MCP_BRIDGE_ENTRY_PATH = mcpBridgeEntryPath;

        stagedClaudeState = this.prepareClaudeState(sessionPath, hostHomeDir);
        this.populateClaudeConfig(
          stagedClaudeState,
          agentId,
          sessionId,
          '/session',
          mcpStandalonePath,
          appPath
        );
        if (stagedClaudeState?.claudeDir) {
          extraWritableVolumes.push({ source: stagedClaudeState.claudeDir, target: '/root/.claude' });
        }
        if (stagedClaudeState?.claudeJson) {
          extraWritableVolumes.push({ source: stagedClaudeState.claudeJson, target: '/root/.claude.json' });
        }

        bridgeHandle = await this.startMcpBridge({
          agentId,
          sessionId,
          sessionPath,
          baseEnv: { ...baseEnv },
          nodeExecutable,
          mcpServerPath: mcpStandalonePath,
        });

        baseEnv.AGLIT_MCP_BRIDGE_PORT = String(bridgeHandle.port);
        baseEnv.AGLIT_MCP_BRIDGE_TOKEN = bridgeHandle.token;
        baseEnv.AGLIT_MCP_BRIDGE_ENABLED = '1';

        try {
          const allocateContainerTty = this.shouldAllocateContainerTty(provider, interactivePreferred);
          const plan = this.buildContainerPlan({
            runtime: requirement.runtime,
            sessionId,
            sessionPath,
            workingDirectory: cwd,
            commandExecutable,
            commandArgs: args,
            envInside: baseEnv,
            provider,
            allocateTty: allocateContainerTty,
            attachStdin: isInteractive,
            extraReadOnly: [
              claudeCliHostPath,
              path.dirname(claudeCliHostPath),
              claudeConfigPathShared,
              anthropicDirShared,
              ...(codexVendorDirShared ? [codexVendorDirShared] : []),
              appPath,
              mcpBridgeEntryPath,
              path.dirname(mcpBridgeEntryPath)
            ],
            binaryPaths: [
              path.dirname(claudeCliHostPath)
            ],
            extraWritable: extraWritableVolumes
          });
          if (process.env.AGLIT_DEBUG_CLI === '1') {
            console.log(`[ProviderInvocationService] Claimed container command: ${plan.displayCommand}`);
          }

        const cleanup = async () => {
          await plan.cleanup();
          if (bridgeHandle) {
            await bridgeHandle.cleanup();
            bridgeHandle = null;
          }
          this.persistClaudeState(stagedClaudeState, hostHomeDir);
        };

        const terminate = async (signal?: NodeJS.Signals) => {
          await plan.terminate(signal);
          if (bridgeHandle) {
            await bridgeHandle.cleanup();
            bridgeHandle = null;
          }
          this.persistClaudeState(stagedClaudeState, hostHomeDir);
        };

          return this.spawnInvocation({
            provider,
            command: plan.exec,
            args: plan.args,
            env: process.env,
            cwd,
            usePty: allocateContainerTty,
            displayCommand: plan.displayCommand,
            cleanupFn: cleanup,
            terminateFn: terminate,
            requiresContainer: true
          });
        } catch (error) {
          if (bridgeHandle) {
            await bridgeHandle.cleanup();
            bridgeHandle = null;
          }
          throw error;
        }
      }

      delete baseEnv.AGLIT_MCP_BRIDGE_PORT;
      delete baseEnv.AGLIT_MCP_BRIDGE_TOKEN;
      delete baseEnv.AGLIT_MCP_BRIDGE_HOSTS;
      delete baseEnv.AGLIT_MCP_BRIDGE_ENTRY_PATH;
      delete baseEnv.AGLIT_MCP_ORIGINAL_PATH;
      delete baseEnv.AGLIT_MCP_ORIGINAL_NODE;

      const displayCommand = `${commandExecutable} ${this.stringifyArgs(args)}`;
      return this.spawnInvocation({
        provider,
        command: commandExecutable,
        args,
        env: baseEnv,
        cwd,
        usePty: interactivePreferred,
        displayCommand,
        cleanupFn: async () => {},
        terminateFn: async () => {},
        requiresContainer: false
      });
    }

    if (provider === 'codex') {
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
      const sharedPaths = resolveSharedCliPaths();
      const codexCliHostPath = sharedPaths.codexCliPath;
      const codexConfigDirShared = sharedPaths.codexConfigDir;
      const codexHomeDirShared = sharedPaths.codexHomeDir;
      const codexVendorDirShared = sharedPaths.codexVendorDir;
      const claudeConfigPathShared = sharedPaths.claudeConfigPath;
      const anthropicDirShared = sharedPaths.anthropicDir;
      const claudeCliDirShared = sharedPaths.claudeCliDir;
      const isInteractive = typeof prompt === 'undefined';
      const args = isInteractive
        ? [codexCliHostPath]
        : [
            codexCliHostPath,
            'exec',
            '--skip-git-repo-check',
            '--dangerously-bypass-approvals-and-sandbox',
            '--experimental-json'
          ];
      args.push(...sanitizedProviderArgs);
      if (!isInteractive && prompt !== undefined) {
        args.push(prompt);
      }

      const commandExecutable = requirement.useContainer ? 'node' : nodeExecutable;
      let bridgeHandle: McpBridgeHandle | null = null;
      const hostHomeDir = os.homedir();
      let stagedCodexState: CodexStateSnapshot | null = null;
      const extraWritableVolumes: Array<{ source: string; target: string }> = [];

      const interactivePreferred = true;
      if (requirement.useContainer) {
        baseEnv.AGLIT_NODE_PATH = 'node';
        baseEnv.AGLIT_MCP_BRIDGE_HOSTS = bridgeHostList;
        baseEnv.AGLIT_MCP_ORIGINAL_PATH = mcpStandalonePath;
        baseEnv.AGLIT_MCP_ORIGINAL_NODE = nodeExecutable;
        baseEnv.AGLIT_MCP_BRIDGE_ENTRY_PATH = mcpBridgeEntryPath;

        stagedCodexState = this.prepareCodexState(sessionPath, hostHomeDir);
        if (process.env.AGLIT_DEBUG_CLI === '1' && stagedCodexState?.codexHome) {
          console.log(
            `[ProviderInvocationService] stagedCodexState.codexHome exists: ${fsExistsSync(stagedCodexState.codexHome)} (${stagedCodexState.codexHome})`
          );
        }
        this.populateCodexConfig(
          stagedCodexState,
          agentId,
          sessionId,
          mcpStandalonePath,
          '/session'
        );
        if (stagedCodexState?.codexHome) {
          extraWritableVolumes.push({ source: stagedCodexState.codexHome, target: '/root/.codex' });
        }
        if (stagedCodexState?.codexConfig) {
          extraWritableVolumes.push({ source: stagedCodexState.codexConfig, target: '/root/.config/codex' });
        }

        bridgeHandle = await this.startMcpBridge({
          agentId,
          sessionId,
          sessionPath,
          baseEnv: { ...baseEnv },
          nodeExecutable,
          mcpServerPath: mcpStandalonePath,
        });

        baseEnv.AGLIT_MCP_BRIDGE_PORT = String(bridgeHandle.port);
        baseEnv.AGLIT_MCP_BRIDGE_TOKEN = bridgeHandle.token;
        baseEnv.AGLIT_MCP_BRIDGE_ENABLED = '1';

        try {
          const allocateContainerTty = this.shouldAllocateContainerTty(provider, interactivePreferred);
          const plan = this.buildContainerPlan({
            runtime: requirement.runtime,
            sessionId,
            sessionPath,
            workingDirectory: cwd,
            commandExecutable,
            commandArgs: args,
            envInside: baseEnv,
            provider,
            allocateTty: allocateContainerTty,
            attachStdin: isInteractive,
            extraReadOnly: [
              codexCliHostPath,
              path.dirname(codexCliHostPath),
              codexConfigDirShared,
              codexHomeDirShared,
              claudeConfigPathShared,
              anthropicDirShared,
              claudeCliDirShared,
              ...(codexVendorDirShared ? [codexVendorDirShared] : []),
              appPath,
              mcpBridgeEntryPath,
              path.dirname(mcpBridgeEntryPath)
            ],
            binaryPaths: [
              path.dirname(codexCliHostPath)
            ],
            extraWritable: extraWritableVolumes
          });
          if (process.env.AGLIT_DEBUG_CLI === '1') {
            console.log(`[ProviderInvocationService] Claimed container command: ${plan.displayCommand}`);
          }

          const cleanup = async () => {
            await plan.cleanup();
            if (bridgeHandle) {
              await bridgeHandle.cleanup();
              bridgeHandle = null;
            }
            this.persistCodexState(stagedCodexState, hostHomeDir);
          };

          const terminate = async (signal?: NodeJS.Signals) => {
            await plan.terminate(signal);
            if (bridgeHandle) {
              await bridgeHandle.cleanup();
              bridgeHandle = null;
            }
            this.persistCodexState(stagedCodexState, hostHomeDir);
          };

          return this.spawnInvocation({
            provider,
            command: plan.exec,
            args: plan.args,
            env: process.env,
            cwd,
            usePty: allocateContainerTty,
            displayCommand: plan.displayCommand,
            cleanupFn: cleanup,
            terminateFn: terminate,
            requiresContainer: true
          });
        } catch (error) {
          if (bridgeHandle) {
            await bridgeHandle.cleanup();
            bridgeHandle = null;
          }
          throw error;
        }
      }

      delete baseEnv.AGLIT_MCP_BRIDGE_PORT;
      delete baseEnv.AGLIT_MCP_BRIDGE_TOKEN;
      delete baseEnv.AGLIT_MCP_BRIDGE_HOSTS;
      delete baseEnv.AGLIT_MCP_BRIDGE_ENTRY_PATH;
      delete baseEnv.AGLIT_MCP_ORIGINAL_PATH;
      delete baseEnv.AGLIT_MCP_ORIGINAL_NODE;

      const displayCommand = `${commandExecutable} ${this.stringifyArgs(args)}`;
      return this.spawnInvocation({
        provider,
        command: commandExecutable,
        args,
        env: baseEnv,
        cwd,
        usePty: interactivePreferred,
        displayCommand,
        cleanupFn: async () => {},
        terminateFn: async () => {},
        requiresContainer: false
      });
    }

    throw new Error(`Unsupported provider: ${provider}`);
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

    if (usePty) {
      delete effectiveEnv.AGLIT_DISABLE_PTY;
      delete effectiveEnv.CODEX_TUI_MODE;
      if (effectiveEnv.TERM === 'dumb') {
        delete effectiveEnv.TERM;
      }
      effectiveEnv.TERM ??= process.env.TERM ?? 'xterm-256color';
    }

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
      AGLIT_MCP_USE_LOCAL_SERVICES: '1',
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

    if (!base.TERM || base.TERM === 'dumb') {
      base.TERM = process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color';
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

    const hasRestrictions = this.hasSandboxRestrictions(settings);
    if (hasRestrictions) {
      return {
        useContainer: true,
        runtime: runtimeOverride ?? this.normalizeRuntime(settings?.containerRuntime),
        settings
      };
    }

    return fallback;
  }

  private hasSandboxRestrictions(settings?: TerminalSecuritySettings | null): boolean {
    if (!settings) {
      return false;
    }

    const hasRestrictedCommands = Array.isArray(settings.allowedCommands)
      && settings.allowedCommands.length > 0
      && !settings.allowedCommands.includes('*');

    const hasReadRestrictions = Array.isArray(settings.allowedReadDirectories)
      && settings.allowedReadDirectories.length > 0
      && !settings.allowedReadDirectories.includes('*');

    const hasWriteRestrictions = Array.isArray(settings.allowedWriteDirectories)
      && settings.allowedWriteDirectories.length > 0
      && !settings.allowedWriteDirectories.includes('*');

    return Boolean(settings.executionMode === 'container' || hasRestrictedCommands || hasReadRestrictions || hasWriteRestrictions);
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

  private prepareCodexState(sessionPath: string, homeDir: string): CodexStateSnapshot | null {
    const hostCodexDir = path.join(homeDir, '.codex');
    const hostCodexConfigDir = path.join(homeDir, '.config', 'codex');
    const hostCodexAppSupportDir = path.join(homeDir, 'Library', 'Application Support', 'codex');
    const hostCodexAppDataDir = path.join(homeDir, 'AppData', 'Roaming', 'codex');
    const hostCodexLocalShareDir = path.join(homeDir, '.local', 'share', 'codex');

    const stateRoot = path.join(sessionPath, '.codex-state');

    try {
      fs.mkdirSync(hostCodexDir, { recursive: true });
      fs.mkdirSync(hostCodexConfigDir, { recursive: true });
      this.ensureCodexConfigFile(hostCodexConfigDir);

      fs.rmSync(stateRoot, { recursive: true, force: true });
      fs.mkdirSync(stateRoot, { recursive: true });

      const codexHome = path.join(stateRoot, '.codex');
      const codexConfig = path.join(stateRoot, '.config', 'codex');

      fs.mkdirSync(codexHome, { recursive: true });
      fs.mkdirSync(codexConfig, { recursive: true });

      copyDirectoryContents(hostCodexDir, codexHome);
      copyDirectoryContents(hostCodexConfigDir, codexConfig);
      this.ensureCodexConfigFile(codexConfig);

      if (process.platform === 'darwin') {
        copyDirectoryContents(hostCodexAppSupportDir, codexConfig);
      }

      if (process.platform === 'win32') {
        copyDirectoryContents(hostCodexAppDataDir, codexConfig);
      }

      if (process.platform === 'linux') {
        copyDirectoryContents(hostCodexLocalShareDir, codexConfig);
      }

      console.log(
        '[ProviderInvocationService] Prepared Codex state',
        JSON.stringify(
          {
            codexHome,
            codexConfig,
            hostCodexDir,
            hostCodexConfigDir,
            hostCodexAppSupportDir,
            hostCodexAppDataDir,
            hostCodexLocalShareDir
          },
          null,
          2
        )
      );

      return { codexHome, codexConfig };
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to prepare Codex CLI state for container:', error);
      return null;
    }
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

  private persistCodexState(staged: CodexStateSnapshot | null, homeDir: string): void {
    if (!staged) {
      return;
    }

    try {
      if (staged.codexHome && fsExistsSync(staged.codexHome)) {
        const hostCodexDir = path.join(homeDir, '.codex');
        fs.mkdirSync(hostCodexDir, { recursive: true });

        const authPath = path.join(staged.codexHome, 'auth.json');
        if (fsExistsSync(authPath)) {
          fs.copyFileSync(authPath, path.join(hostCodexDir, 'auth.json'));
        }

        const historyPath = path.join(staged.codexHome, 'history.jsonl');
        if (fsExistsSync(historyPath)) {
          fs.copyFileSync(historyPath, path.join(hostCodexDir, 'history.jsonl'));
        }

        const sessionsDir = path.join(staged.codexHome, 'sessions');
        if (fsExistsSync(sessionsDir)) {
          fsCopyDir(sessionsDir, path.join(hostCodexDir, 'sessions'));
        }
      }

      if (staged.codexConfig && fsExistsSync(staged.codexConfig)) {
        const targets: string[] = [];
        targets.push(path.join(homeDir, '.config', 'codex'));

        if (process.platform === 'darwin') {
          targets.push(path.join(homeDir, 'Library', 'Application Support', 'codex'));
        }

        if (process.platform === 'win32') {
          targets.push(path.join(homeDir, 'AppData', 'Roaming', 'codex'));
        }

        if (process.platform === 'linux') {
          targets.push(path.join(homeDir, '.local', 'share', 'codex'));
        }

        const persistedTargets: string[] = [];

        for (const targetDir of targets) {
          try {
            fs.mkdirSync(targetDir, { recursive: true });
            copyDirectoryContents(staged.codexConfig, targetDir);
            persistedTargets.push(targetDir);
          } catch (error) {
            console.warn(`⚠️ [ProviderInvocationService] Failed to persist Codex config into ${targetDir}:`, error);
          }
        }

        console.log(
          '[ProviderInvocationService] Persisted Codex config back to host',
          JSON.stringify(
            {
              stagedCodexConfig: staged.codexConfig,
              persistedTargets
            },
            null,
            2
          )
        );
      }
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to persist Codex CLI state back to host:', error);
    }
  }

  private populateCodexConfig(
    staged: CodexStateSnapshot | null,
    agentId: string,
    sessionId: string,
    standalonePath: string,
    projectPath: string
  ): void {
    if (!staged) {
      return;
    }

    const configContent = buildCodexConfig(agentId, sessionId, standalonePath, projectPath);

    if (staged.codexHome) {
      ensureFileWithContent(path.join(staged.codexHome, 'config.toml'), configContent);
    }

    if (staged.codexConfig) {
      ensureFileWithContent(path.join(staged.codexConfig, 'config.toml'), configContent);
    }
  }

  private prepareClaudeState(sessionPath: string, homeDir: string): ClaudeStateSnapshot | null {
    const hostClaudeDir = path.join(homeDir, '.claude');
    const hostClaudeJson = path.join(homeDir, '.claude.json');
    const stateRoot = path.join(sessionPath, '.claude-state');

    try {
      fs.rmSync(stateRoot, { recursive: true, force: true });
      fs.mkdirSync(stateRoot, { recursive: true });

      const claudeDir = path.join(stateRoot, '.claude');
      const claudeJson = path.join(stateRoot, '.claude.json');

      fs.mkdirSync(claudeDir, { recursive: true });

      if (fsExistsSync(hostClaudeDir)) {
        fsCopyDir(hostClaudeDir, claudeDir);
      }

      if (fsExistsSync(hostClaudeJson)) {
        fs.copyFileSync(hostClaudeJson, claudeJson);
      }

      return { claudeDir, claudeJson };
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to prepare Claude CLI state for container:', error);
      return null;
    }
  }

  private persistClaudeState(staged: ClaudeStateSnapshot | null, homeDir: string): void {
    if (!staged) {
      return;
    }

    try {
      if (staged.claudeDir && fsExistsSync(staged.claudeDir)) {
        const apiKeysPath = path.join(staged.claudeDir, 'api_keys.json');
        if (fsExistsSync(apiKeysPath)) {
          const hostClaudeDir = path.join(homeDir, '.claude');
          fs.mkdirSync(hostClaudeDir, { recursive: true });
          fs.copyFileSync(apiKeysPath, path.join(hostClaudeDir, 'api_keys.json'));
        }
      }

      if (staged.claudeJson && fsExistsSync(staged.claudeJson)) {
        const hostClaudeJson = path.join(homeDir, '.claude.json');
        const parsed = JSON.parse(fs.readFileSync(staged.claudeJson, 'utf8') || '{}');
        if (parsed?.apiKeys || parsed?.api_keys) {
          fs.copyFileSync(staged.claudeJson, hostClaudeJson);
        }
      }
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationService] Failed to persist Claude CLI state back to host:', error);
    }
  }

  private populateClaudeConfig(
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

  private async startMcpBridge(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    baseEnv: NodeJS.ProcessEnv;
    nodeExecutable: string;
    mcpServerPath: string;
  }): Promise<McpBridgeHandle> {
    const { agentId, sessionId, baseEnv, nodeExecutable, mcpServerPath } = params;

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
      activeSocket = socket;
      socket.setNoDelay(true);

      console.log(`🔌 [MCP Bridge] Connection received for agent ${agentId} (session ${sessionId})`);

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
          cleanupSocket();
          return;
        }

        const argv = Array.isArray(metadata.argv)
          ? metadata.argv.map(value => String(value))
          : [];

        try {
          child = spawn(nodeExecutable, [mcpServerPath, ...argv], {
            env: { ...process.env, ...baseEnv },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
        } catch (error) {
          console.error('❌ [MCP Bridge] Failed to start MCP server process:', error);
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
          cleanupSocket();
        });

        child.stderr?.on('data', data => {
          const message = data.toString().trim();
          if (message.length > 0) {
            console.warn(`⚠️ [MCP Bridge] MCP server stderr: ${message}`);
          }
        });

        child.stdin?.on('error', error => {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== 'EPIPE' && code !== 'ERR_STREAM_CANNOT_PIPE') {
            console.warn('⚠️ [MCP Bridge] MCP server stdin error:', error);
          }
        });

        if (remainder.length > 0 && child.stdin && !child.stdin.destroyed) {
          try {
            child.stdin.write(remainder);
          } catch (error) {
            console.warn('⚠️ [MCP Bridge] Failed to forward buffered payload to MCP server:', error);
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
