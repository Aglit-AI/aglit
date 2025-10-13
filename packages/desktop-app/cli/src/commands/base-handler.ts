import { execSync, ExecSyncOptionsWithStringEncoding } from 'child_process';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { AgentConfig, AgentToolContext, ToolId } from '@aglit-ai/types';
import { Client } from '@modelcontextprotocol/sdk/client';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { TerminalService } from '../../../api/dist/services/core/terminal-service';
import type {
  ProviderInvocationHandle,
  ProviderInvocationRequest,
  ProviderInvocationService,
  ProviderIdentifier,
} from '../../../api/dist/services/provider/provider-invocation-service';
import {
  getProviderInvocationService,
  getTerminalService,
  getWarmSessionManager,
  fetchAgentConfig as loadAgentConfig,
  fetchTerminalProfile as loadTerminalProfile,
} from '../utils/local-services';

export interface InstallationInfo {
  appInstallationPath: string;
  mcpStandalonePath: string;
  mcpStandaloneRelativePath: string;
  mcpBridgeEntryPath?: string;
  nodeExecutablePath: string;
}

/**
 * Attachment configuration for provider invocations
 * Attachments are copied to session/attachments/ folder
 */
export interface AttachmentOptions {
  /** Paths to files to attach to the session */
  paths: string[];
}

/**
 * One-shot execution mode options
 * For non-interactive, single-prompt execution
 */
export interface OneShotOptions {
  /** The prompt to execute */
  prompt: string;
  /** Optional attachments to include with the prompt */
  attachments?: AttachmentOptions;
}

/**
 * Interactive execution mode options
 * For ongoing interactive sessions
 */
export interface InteractiveOptions {
  /** Initial message to send when starting the session */
  initialMessage?: string;
  /** Optional attachments to include with the initial message */
  attachments?: AttachmentOptions;
}

/**
 * Context for building provider CLI arguments
 */
export interface ProviderAdapterContext {
  sessionPath: string;
  sessionId: string;
  agentId: string;
  workingDirectory: string;
}

/**
 * Provider adapter interface for translating standardized options
 * into provider-specific CLI arguments and environment variables
 */
export interface ProviderAdapter {
  /**
   * Build CLI arguments for one-shot execution
   */
  buildOneShotArgs(options: OneShotOptions, context: ProviderAdapterContext): string[];

  /**
   * Build CLI arguments for interactive execution
   */
  buildInteractiveArgs(options: InteractiveOptions, context: ProviderAdapterContext): string[];

  /**
   * Build CLI arguments for attachment handling
   * Returns arguments to prepend to the prompt or initial message
   */
  buildAttachmentArgs(attachments: AttachmentOptions, context: ProviderAdapterContext): string[];

  /**
   * Build environment variables for the provider
   */
  buildEnvironment(
    context: ProviderAdapterContext,
    baseEnv?: Record<string, string>
  ): Record<string, string>;

  /**
   * Get default provider arguments
   */
  getDefaultArgs(): string[];
}

/**
 * Base handler options applicable to all execution modes
 */
export interface BaseHandlerOptions {
  installationInfo: InstallationInfo;
  verbose?: boolean;
  dryRun?: boolean;
  additionalArgs?: string[];
  debug?: boolean;
  sessionId?: string;
  headless?: boolean;
}

/**
 * Handler options combining base options with execution mode
 * Use oneShot for single-prompt execution, or interactive for ongoing sessions
 */
export interface HandlerOptions extends BaseHandlerOptions {
  /** Start the provider automatically (default: true) */
  autoStart?: boolean;
  /** One-shot execution mode (legacy: boolean for flag-only, string for prompt) */
  oneShot?: boolean | string | OneShotOptions;
  /** Interactive mode options */
  interactive?: InteractiveOptions;
  /** Legacy: initial message (use interactive.initialMessage instead) */
  initial?: string;
  /** Legacy: attachments array (use oneShot.attachments or interactive.attachments instead) */
  attachments?: string[];
}

type CliBackupServerInfo = {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, any>;
  description?: string;
  projectPath?: string;
  url?: string;
  connectionType?: 'stdio' | 'http';
  tools?: Array<{ id?: string; name?: string; description?: string }>;
  origin?: 'codex-cli' | 'claude-cli' | 'claude-desktop';
};

interface BackupProviderRecord {
  id: string;
  name: string;
  description?: string;
  url: string;
  requiresAuth: boolean;
  authType?: string;
  status?: string;
  lastConnected?: string | Date | null;
  connectionType?: 'stdio' | 'http';
  cliConfig?: {
    provider: 'codex' | 'claude';
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    projectPath?: string;
  };
  source?: string;
  tools?: any[];
  createdAt?: string;
  updatedAt?: string;
}

export abstract class BaseCommandHandler {
  protected installationInfo: InstallationInfo;
  protected verbose: boolean;
  protected dryRun: boolean;
  protected additionalArgs: string[];
  protected autoStart: boolean;
  protected oneShot: boolean | string | OneShotOptions;
  protected initial: string | undefined;
  protected debug: boolean;
  protected sessionId: string | undefined;
  protected readonly initialSessionId: string | undefined;
  protected headless: boolean;
  protected providerArgs: string[];
  protected provider?: string;
  protected model?: string;
  protected commandEnv: NodeJS.ProcessEnv | undefined;
  protected containerRequirement:
    | { requiresContainer: boolean; runtime: 'podman' | 'docker' | null }
    | undefined;
  protected attachments: string[];
  private static readonly BACKUP_PROVIDER_SOURCE = {
    codex: 'codex-cli-backup',
    claude: 'claude-cli-backup',
  } as const;
  private backupAttempted: Record<'codex' | 'claude', boolean> = {
    codex: false,
    claude: false,
  };
  private providerInvocationServicePromise: Promise<ProviderInvocationService> | null = null;
  private terminalServicePromise: Promise<TerminalService> | null = null;
  private resolvedContainerRuntime: 'podman' | 'docker' | null | undefined;
  private containerWarningLogged = false;
  private podmanAutoStartAttempted = false;
  private pendingWarmReservation: { sessionId: string; release: () => void } | null = null;
  private agentVersionCache: Map<string, string | number | null> = new Map();
  constructor(options: HandlerOptions) {
    this.installationInfo = options.installationInfo;
    this.verbose = options.verbose || false;
    this.dryRun = options.dryRun || false;
    this.additionalArgs = options.additionalArgs || [];
    this.autoStart = options.autoStart !== false; // Default to true unless explicitly false
    this.oneShot = options.oneShot || false;
    this.debug = Boolean(options.debug);
    this.initialSessionId = options.sessionId;
    this.sessionId = options.sessionId;
    this.headless = Boolean(options.headless);

    // Normalize attachments from various sources
    this.attachments = this.normalizeAttachments(options);

    // Normalize initial message from various sources
    this.initial = this.normalizeInitialMessage(options);

    if (this.debug && !this.verbose) {
      this.verbose = true;
    }
    this.providerArgs = [...this.additionalArgs];
    if (this.debug && !this.providerArgs.includes('--debug')) {
      this.providerArgs.unshift('--debug-to-stderr');
      this.providerArgs.unshift('--debug');
    }
    this.commandEnv = {
      ...process.env,
      ...this.getContainerEnvironmentVars(),
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
    };

    if (this.debug) {
      this.commandEnv.AGLIT_DEBUG = '1';
    }
    this.resolvedContainerRuntime = undefined;
  }

  /**
   * Normalize attachments from various option formats
   */
  private normalizeAttachments(options: HandlerOptions): string[] {
    // Priority: oneShot.attachments > interactive.attachments > legacy attachments array
    if (typeof options.oneShot === 'object' && options.oneShot.attachments) {
      return options.oneShot.attachments.paths || [];
    }
    if (options.interactive?.attachments) {
      return options.interactive.attachments.paths || [];
    }
    return options.attachments || [];
  }

  /**
   * Normalize initial message from various option formats
   */
  private normalizeInitialMessage(options: HandlerOptions): string | undefined {
    // Priority: interactive.initialMessage > legacy initial
    if (options.interactive?.initialMessage) {
      return options.interactive.initialMessage;
    }
    return options.initial;
  }

  /**
   * Get the one-shot prompt if in one-shot mode
   */
  protected getOneShotPrompt(): string | null {
    if (typeof this.oneShot === 'string') {
      return this.oneShot;
    }
    if (typeof this.oneShot === 'object' && this.oneShot !== null && 'prompt' in this.oneShot) {
      return this.oneShot.prompt;
    }
    return null;
  }

  /**
   * Check if in one-shot mode
   */
  protected isOneShotMode(): boolean {
    return Boolean(this.oneShot);
  }

  abstract execute(agentId: string): Promise<void>;
  abstract executeDirectly(): Promise<void>;

  /**
   * Check if agent requires container isolation based on security settings
   */
  protected async requiresContainer(
    agentId: string
  ): Promise<{ required: boolean; runtime: 'podman' | 'docker' | null }> {
    const result = { required: false, runtime: null as 'podman' | 'docker' | null };

    try {
      // Call backend API to get agent configuration
      const agentConfig = await this.getAgentConfig(agentId);

      if (!agentConfig) {
        return result;
      }

      // Check if agent has a terminal profile with executionMode: "container"
      if (agentConfig.securityConfig?.terminalProfileId) {
        const terminalProfile = await this.getTerminalProfile(
          agentConfig.securityConfig.terminalProfileId
        );

        if (terminalProfile?.settings?.securitySettings?.executionMode === 'container') {
          const runtime =
            terminalProfile.settings.securitySettings.containerRuntime === 'docker'
              ? 'docker'
              : 'podman';
          if (this.verbose) {
            console.log(
              `🫙 [BaseCommandHandler] Agent uses terminal profile "${terminalProfile.name}" with container mode (${runtime})`
            );
          }
          return { required: true, runtime };
        }
      }

      // Fallback: Check agent's direct security settings
      if (!agentConfig.securitySettings) {
        return result;
      }

      const settings = agentConfig.securitySettings;

      // Check if agent has any security restrictions that require container
      const hasCommandRestrictions =
        Array.isArray(settings.allowedCommands) &&
        settings.allowedCommands.length > 0 &&
        !settings.allowedCommands.includes('*');

      const hasReadRestrictions =
        Array.isArray(settings.allowedReadDirectories) &&
        settings.allowedReadDirectories.length > 0 &&
        !settings.allowedReadDirectories.includes('*');

      const hasWriteRestrictions =
        Array.isArray(settings.allowedWriteDirectories) &&
        settings.allowedWriteDirectories.length > 0 &&
        !settings.allowedWriteDirectories.includes('*');

      if (hasCommandRestrictions || hasReadRestrictions || hasWriteRestrictions) {
        const runtime = settings.containerRuntime === 'docker' ? 'docker' : 'podman';
        return { required: true, runtime };
      }

      return result;
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [BaseCommandHandler] Failed to check agent security settings: ${error}`);
      }
      return result;
    }
  }

  /**
   * Get agent configuration via IPC/HTTP
   */
  protected async getAgentConfig(agentId: string): Promise<any> {
    try {
      const localAgent = await loadAgentConfig(agentId);
      if (localAgent) {
        if (this.verbose) {
          console.log(`📦 [BaseCommandHandler] Loaded agent ${agentId} from local storage`);
        }
        return localAgent;
      }
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [BaseCommandHandler] Local agent lookup failed: ${error}`);
      }
    }

    try {
      if (typeof window !== 'undefined' && (window as any).electronAPI) {
        const result = await (window as any).electronAPI.invoke('api', {
          method: 'GET',
          path: `/agents/${agentId}`,
        });
        return result.agent || result;
      }

      const apiUrl = process.env.AGLIT_API_URL || 'http://localhost:49117';
      const response = await fetch(`${apiUrl}/agents/${agentId}`);

      if (!response.ok) {
        throw new Error(`Failed to fetch agent config: ${response.statusText}`);
      }

      const data = await response.json();
      return data.agent || data;
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [BaseCommandHandler] Failed to fetch agent config: ${error}`);
      }
      return null;
    }
  }

  /**
   * Get terminal profile configuration via IPC/HTTP
   */
  protected async getTerminalProfile(profileId: string): Promise<any> {
    try {
      const localProfile = await loadTerminalProfile(profileId);
      if (localProfile) {
        if (this.verbose) {
          console.log(
            `📦 [BaseCommandHandler] Loaded terminal profile ${profileId} from local storage`
          );
        }
        return localProfile;
      }
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [BaseCommandHandler] Local terminal profile lookup failed: ${error}`);
      }
    }

    try {
      if (typeof window !== 'undefined' && (window as any).electronAPI) {
        const result = await (window as any).electronAPI.invoke('api', {
          method: 'GET',
          path: `/terminals/profiles/${profileId}`,
        });
        return result.profile || result;
      }

      const apiUrl = process.env.AGLIT_API_URL || 'http://localhost:49117';
      const response = await fetch(`${apiUrl}/terminals/profiles/${profileId}`);

      if (!response.ok) {
        throw new Error(`Failed to fetch terminal profile: ${response.statusText}`);
      }

      const data = await response.json();
      return data.profile || data;
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [BaseCommandHandler] Failed to fetch terminal profile: ${error}`);
      }
      return null;
    }
  }

  protected async runCommand(
    command: string,
    description?: string,
    options?: {
      ignoreDryRun?: boolean;
      env?: NodeJS.ProcessEnv;
      useHostEnv?: boolean;
    }
  ): Promise<string> {
    if (this.verbose && description) {
      console.log(`📝 [Command] ${description}`);
    }

    if (this.verbose) {
      console.log(`🔧 [Execute] ${command}`);
    }

    const ignoreDryRun = Boolean(options?.ignoreDryRun);

    if (this.dryRun && !ignoreDryRun) {
      console.log(`🔍 [Dry Run] Would execute: ${command}`);
      return '';
    }

    const isOneShotMode = Boolean(this.oneShot);
    const stdio: 'pipe' = 'pipe';

    const resolvedEnv =
      options?.env ?? (options?.useHostEnv ? process.env : this.commandEnv || process.env);

    const execOptions: ExecSyncOptionsWithStringEncoding = {
      encoding: 'utf8',
      stdio,
      cwd: this.installationInfo.appInstallationPath,
      env: resolvedEnv,
    };

    try {
      const result = execSync(command, execOptions);
      const output = Buffer.isBuffer(result)
        ? result.toString('utf8').trim()
        : (result ?? '').toString().trim();
      if (this.verbose && output) {
        console.log(output);
      }
      return output;
    } catch (error: any) {
      const retryResult = this.retryWithFallbackHome(command, execOptions, error);
      if (retryResult !== null) {
        return retryResult;
      }

      throw this.buildCommandError(command, error);
    }
  }

  private async commandExists(command: string): Promise<boolean> {
    const lookup = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    try {
      await this.runCommand(lookup, undefined, { ignoreDryRun: true, useHostEnv: true });
      return true;
    } catch {
      return false;
    }
  }

  private async detectContainerRuntime(): Promise<'podman' | 'docker' | null> {
    if (this.resolvedContainerRuntime !== undefined) {
      return this.resolvedContainerRuntime;
    }

    const runtimePreference = process.env.AGLIT_CONTAINER_RUNTIME_PREFERENCE;
    const parsedPreference = runtimePreference
      ? runtimePreference
          .split(',')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      : [];

    const fallbackPreference: Array<'podman' | 'docker'> = ['podman', 'docker'];

    const candidateSet = new Set<'podman' | 'docker'>();
    for (const entry of parsedPreference) {
      if (entry === 'podman' || entry === 'docker') {
        candidateSet.add(entry);
      }
    }
    if (candidateSet.size === 0) {
      fallbackPreference.forEach(value => candidateSet.add(value));
    }

    const candidates = Array.from(candidateSet);

    for (const runtime of candidates) {
      try {
        await this.ensureRuntimeAvailable(runtime);
        this.resolvedContainerRuntime = runtime;
        return runtime;
      } catch (error) {
        if (this.debug || this.verbose) {
          console.warn(
            `[ContainerPrep] ${runtime} unavailable: ${error instanceof Error ? error.message : error}`
          );
        }
      }
    }

    throw new Error(
      'No container runtime (Podman or Docker) detected. Install or start a container runtime.'
    );
  }

  private async ensureRuntimeAvailable(runtime: 'podman' | 'docker'): Promise<void> {
    if (!(await this.commandExists(runtime))) {
      throw new Error(`${runtime} command not found`);
    }

    const infoCommand =
      runtime === 'podman' ? 'podman info --format json' : 'docker info --format "{{json .}}"';

    try {
      const infoOutput = await this.runCommand(infoCommand, undefined, {
        ignoreDryRun: true,
        useHostEnv: true,
      });
      if (runtime === 'docker' && infoOutput) {
        try {
          const parsed = JSON.parse(infoOutput);
          if (parsed && Array.isArray(parsed.ServerErrors) && parsed.ServerErrors.length > 0) {
            throw new Error(parsed.ServerErrors.join('; '));
          }
        } catch (parseError) {
          if (/Cannot connect to the Docker daemon/i.test(infoOutput)) {
            throw new Error('Docker daemon unavailable');
          }
        }
      }
      return;
    } catch (error) {
      if (runtime === 'podman') {
        const started = await this.ensurePodmanMachineRunning();
        if (!started) {
          throw error instanceof Error ? error : new Error(String(error));
        }
        await this.runCommand(infoCommand, undefined, { ignoreDryRun: true, useHostEnv: true });
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  protected async prepareContainerExecution(agentId?: string | null): Promise<{
    requiresContainer: boolean;
    runtime: 'podman' | 'docker' | null;
  }> {
    const ensureCommandEnv = () => {
      if (!this.commandEnv) {
        this.commandEnv = { ...process.env };
      }
    };

    const requirement = agentId
      ? await this.requiresContainer(agentId)
      : { required: false, runtime: null };

    if (!requirement.required) {
      delete process.env.AGLIT_CONTAINER_RUNTIME;
      ensureCommandEnv();
      delete this.commandEnv!.AGLIT_CONTAINER_RUNTIME;
      this.containerRequirement = { requiresContainer: false, runtime: null };
      return { requiresContainer: false, runtime: null };
    }

    let runtime = requirement.runtime;

    if (runtime) {
      await this.ensureRuntimeAvailable(runtime);
    } else {
      runtime = await this.detectContainerRuntime();
    }

    if (!runtime) {
      delete process.env.AGLIT_CONTAINER_RUNTIME;
      ensureCommandEnv();
      delete this.commandEnv!.AGLIT_CONTAINER_RUNTIME;
      throw new Error('No container runtime available. Install Podman or Docker to continue.');
    }

    process.env.AGLIT_CONTAINER_RUNTIME = runtime;
    ensureCommandEnv();
    this.commandEnv!.AGLIT_CONTAINER_RUNTIME = runtime;
    this.containerRequirement = { requiresContainer: true, runtime };
    if (this.debug || this.verbose) {
      console.log(`[ContainerPrep] Using container runtime: ${runtime}`);
    }
    return { requiresContainer: true, runtime };
  }

  protected async tryReserveWarmSession(
    agentId: string,
    provider: ProviderIdentifier,
    model: string | null = null
  ): Promise<boolean> {
    if (this.initialSessionId || this.pendingWarmReservation) {
      return false;
    }

    try {
      const warmSessionManager = await getWarmSessionManager();
      let agentVersion: string | number | null | undefined = undefined;
      try {
        agentVersion = await this.getCachedAgentVersion(agentId);
      } catch (versionError) {
        if (this.verbose) {
          console.warn(
            `⚠️  [${this.constructor.name}] Failed to resolve agent version for ${agentId}: ${versionError instanceof Error ? versionError.message : String(versionError)}`
          );
        }
      }

      const warmRecord = await warmSessionManager.reserveWarmSession(
        agentId,
        provider,
        model,
        agentVersion ?? null
      );
      if (!warmRecord) {
        return false;
      }

      if (warmRecord.agentVersion !== undefined) {
        this.agentVersionCache.set(agentId, warmRecord.agentVersion ?? null);
      }

      if (this.verbose) {
        console.log(
          `♨️  [${this.constructor.name}] Reserved warm session ${warmRecord.sessionId} for agent ${agentId} (${provider})`
        );
      }

      this.sessionId = warmRecord.sessionId;
      this.pendingWarmReservation = {
        sessionId: warmRecord.sessionId,
        release: () => warmSessionManager.releaseReservation(warmRecord.sessionId),
      };
      return true;
    } catch (error) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] Failed to reserve warm session for ${agentId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      return false;
    }
  }

  protected async getCachedAgentVersion(agentId: string): Promise<string | number | null> {
    if (this.agentVersionCache.has(agentId)) {
      return this.agentVersionCache.get(agentId) ?? null;
    }

    try {
      const agentConfig = await this.getAgentConfig(agentId);
      const version = (
        agentConfig && agentConfig.version !== undefined ? agentConfig.version : null
      ) as string | number | null;
      this.agentVersionCache.set(agentId, version ?? null);
      return version ?? null;
    } catch (error) {
      this.agentVersionCache.set(agentId, null);
      throw error;
    }
  }

  protected async releaseWarmReservation(resetSessionId: boolean = false): Promise<void> {
    if (!this.pendingWarmReservation) {
      return;
    }

    const reservation = this.pendingWarmReservation;
    this.pendingWarmReservation = null;

    try {
      reservation.release();
    } catch (error) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] Failed to release warm session ${reservation.sessionId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    if (resetSessionId && !this.initialSessionId) {
      this.sessionId = undefined;
    }
  }

  private async ensurePodmanMachineRunning(): Promise<boolean> {
    if (this.dryRun) {
      return false;
    }

    if (this.podmanAutoStartAttempted) {
      return false;
    }
    this.podmanAutoStartAttempted = true;

    try {
      const listOutput = await this.runCommand('podman machine list --format json', undefined, {
        ignoreDryRun: true,
        useHostEnv: true,
      });

      let machines: Array<{ Name?: string; Running?: boolean | string }> = [];
      try {
        machines = JSON.parse(listOutput || '[]');
      } catch (parseError) {
        this.warn(
          `Failed to parse Podman machine list: ${parseError instanceof Error ? parseError.message : parseError}`
        );
        return false;
      }

      if (!Array.isArray(machines) || machines.length === 0) {
        this.log('No Podman machines detected. Attempting to initialize default machine.');
        try {
          await this.runCommand('podman machine init', 'Initializing Podman machine', {
            ignoreDryRun: true,
            useHostEnv: true,
          });
          const refreshed = await this.runCommand('podman machine list --format json', undefined, {
            ignoreDryRun: true,
            useHostEnv: true,
          });
          machines = JSON.parse(refreshed || '[]');
          if (this.debug || this.verbose) {
            console.log(
              '[ContainerPrep] Podman machines after init:',
              Array.isArray(machines)
                ? machines.map(m => ({ Name: m?.Name, Running: m?.Running }))
                : machines
            );
          }
          const machineToStart = machines.find(
            machine => machine && typeof machine.Name === 'string' && machine.Name.trim().length > 0
          );
          if (machineToStart) {
            const machineName = machineToStart.Name!.trim();
            this.log(`Attempting to start Podman machine "${machineName}"`);
            await this.runCommand(
              `podman machine start "${machineName}"`,
              `Starting Podman machine ${machineName}`,
              { ignoreDryRun: true, useHostEnv: true }
            );
            await new Promise(resolve => setTimeout(resolve, 2000));
            const startCheck = await this.runCommand(
              'podman machine list --format json',
              undefined,
              { ignoreDryRun: true, useHostEnv: true }
            );
            machines = JSON.parse(startCheck || '[]');
          }
        } catch (initError) {
          this.warn(
            `Failed to initialize Podman machine automatically: ${initError instanceof Error ? initError.message : initError}`
          );
          return false;
        }

        if (!Array.isArray(machines) || machines.length === 0) {
          this.warn(
            'Podman machine initialization did not produce any machines. Run `podman machine init` manually.'
          );
          return false;
        }
      }

      const needsStart = machines.find(machine => {
        if (!machine || typeof machine.Name !== 'string' || machine.Name.trim().length === 0) {
          return false;
        }
        const running =
          typeof machine.Running === 'string'
            ? machine.Running.toLowerCase() === 'true'
            : Boolean(machine.Running);
        return !running;
      });

      if (!needsStart) {
        return false;
      }

      const machineName = needsStart.Name!.trim();
      this.log(`Attempting to start Podman machine "${machineName}"`);
      await this.runCommand(
        `podman machine start "${machineName}"`,
        `Starting Podman machine ${machineName}`,
        { ignoreDryRun: true, useHostEnv: true }
      );

      // Allow the machine a brief moment to boot
      await new Promise(resolve => setTimeout(resolve, 2000));
      return true;
    } catch (error) {
      this.warn(
        `Failed to auto-start Podman machine: ${error instanceof Error ? error.message : error}`
      );
      return false;
    }
  }

  protected generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  /**
   * Get the command environment with container variables preserved
   * Child classes should use this when spawning processes to ensure container context is maintained
   */
  protected getCommandEnvironment(additionalVars?: Record<string, string>): NodeJS.ProcessEnv {
    return {
      ...(this.commandEnv || process.env),
      ...(additionalVars || {}),
    };
  }

  protected async backupExistingServers(provider: 'codex' | 'claude'): Promise<void> {
    if (this.backupAttempted[provider]) {
      return;
    }
    this.backupAttempted[provider] = true;

    if (this.verbose) {
      console.log(
        `ℹ️  [${this.constructor.name}] Skipping legacy ${provider} MCP backup (deprecated).`
      );
    }
  }

  private async collectCodexServers(): Promise<CliBackupServerInfo[]> {
    const configPath = path.join(os.homedir(), '.config', 'codex', 'config.json');
    if (!fs.existsSync(configPath)) {
      return [];
    }

    try {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw || '{}');
      const servers = parsed?.mcpServers ?? {};
      const results: CliBackupServerInfo[] = [];

      for (const [name, definition] of Object.entries(servers)) {
        if (name.startsWith('aglit-')) {
          continue;
        }

        const serverDef: any = definition || {};
        const info: CliBackupServerInfo = {
          name,
          description: serverDef.description,
          command: typeof serverDef.command === 'string' ? serverDef.command : undefined,
          args: Array.isArray(serverDef.args) ? serverDef.args.map(String) : undefined,
          env: serverDef.env && typeof serverDef.env === 'object' ? serverDef.env : undefined,
          projectPath:
            typeof serverDef.projectPath === 'string' ? serverDef.projectPath : undefined,
          url: typeof serverDef.url === 'string' ? serverDef.url : undefined,
          connectionType: typeof serverDef.command === 'string' ? 'stdio' : 'http',
          origin: 'codex-cli',
        };

        results.push(info);
      }

      return results;
    } catch (error) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] Failed to parse Codex config for backup:`,
          error
        );
      }
      return [];
    }
  }

  private async collectClaudeServers(): Promise<CliBackupServerInfo[]> {
    const configPath = path.join(os.homedir(), '.claude.json');
    if (!fs.existsSync(configPath)) {
      return [];
    }

    const resultsMap = new Map<string, CliBackupServerInfo>();

    try {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw || '{}');
      const projects = parsed?.projects ?? {};

      for (const [projectKey, projectConfig] of Object.entries(projects)) {
        const mcpServers = (projectConfig as any)?.mcpServers ?? {};
        for (const [name, definition] of Object.entries(mcpServers)) {
          if (name.startsWith('aglit-')) {
            continue;
          }

          const serverDef: any = definition || {};
          const mapKey = `claude-cli:${name}`;
          const existing =
            resultsMap.get(mapKey) ??
            ({
              name,
              description: serverDef.description,
              command: typeof serverDef.command === 'string' ? serverDef.command : undefined,
              args: Array.isArray(serverDef.args) ? serverDef.args.map(String) : undefined,
              env: serverDef.env && typeof serverDef.env === 'object' ? serverDef.env : undefined,
              projectPath: typeof projectKey === 'string' ? projectKey : undefined,
              url: typeof serverDef.url === 'string' ? serverDef.url : undefined,
              connectionType: typeof serverDef.command === 'string' ? 'stdio' : 'http',
              origin: 'claude-cli',
            } as CliBackupServerInfo);

          // Prefer explicit command/env if present on later entries
          if (!existing.command && typeof serverDef.command === 'string') {
            existing.command = serverDef.command;
          }
          if ((!existing.args || existing.args.length === 0) && Array.isArray(serverDef.args)) {
            existing.args = serverDef.args.map(String);
          }
          if (!existing.env && serverDef.env && typeof serverDef.env === 'object') {
            existing.env = serverDef.env;
          }
          if (!existing.projectPath && typeof projectKey === 'string') {
            existing.projectPath = projectKey;
          }
          if (!existing.url && typeof serverDef.url === 'string') {
            existing.url = serverDef.url;
          }
          existing.connectionType = existing.command ? 'stdio' : 'http';

          resultsMap.set(mapKey, existing);
        }
      }

      const results: CliBackupServerInfo[] = Array.from(resultsMap.values());

      const desktopConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Claude',
        'claude_desktop_config.json'
      );
      if (fs.existsSync(desktopConfigPath)) {
        try {
          const rawDesktop = fs.readFileSync(desktopConfigPath, 'utf-8');
          const desktopParsed = JSON.parse(rawDesktop || '{}');
          const desktopServers = desktopParsed?.mcpServers ?? {};

          for (const [name, definition] of Object.entries(desktopServers)) {
            if (typeof name !== 'string' || name.startsWith('aglit-')) {
              continue;
            }

            const serverDef: any = definition || {};
            const mapKey = `claude-desktop:${name}`;
            const existing =
              resultsMap.get(mapKey) ??
              ({
                name,
                description: serverDef.description,
                command: typeof serverDef.command === 'string' ? serverDef.command : undefined,
                args: Array.isArray(serverDef.args) ? serverDef.args.map(String) : undefined,
                env: serverDef.env && typeof serverDef.env === 'object' ? serverDef.env : undefined,
                projectPath: 'Claude Desktop',
                url: typeof serverDef.url === 'string' ? serverDef.url : undefined,
                connectionType: typeof serverDef.command === 'string' ? 'stdio' : 'http',
                origin: 'claude-desktop',
              } as CliBackupServerInfo);

            if (!existing.command && typeof serverDef.command === 'string') {
              existing.command = serverDef.command;
            }
            if ((!existing.args || existing.args.length === 0) && Array.isArray(serverDef.args)) {
              existing.args = serverDef.args.map(String);
            }
            if (!existing.env && serverDef.env && typeof serverDef.env === 'object') {
              existing.env = serverDef.env;
            }
            if (!existing.url && typeof serverDef.url === 'string') {
              existing.url = serverDef.url;
            }
            existing.connectionType = existing.command ? 'stdio' : 'http';

            resultsMap.set(mapKey, existing);
          }
        } catch (error) {
          if (this.verbose) {
            console.warn(
              `⚠️  [${this.constructor.name}] Failed to parse Claude Desktop config for backup:`,
              error
            );
          }
        }
      }

      return Array.from(resultsMap.values());
    } catch (error) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] Failed to parse Claude config for backup:`,
          error
        );
      }
      return [];
    }
  }

  private async fetchToolsFromStdio(
    server: CliBackupServerInfo,
    provider: 'codex' | 'claude'
  ): Promise<any[]> {
    if (!server.command) {
      return [];
    }

    const env: Record<string, string> = {};
    if (server.env && typeof server.env === 'object') {
      for (const [key, value] of Object.entries(server.env)) {
        if (value !== undefined && value !== null) {
          env[key] = String(value);
        }
      }
    }

    // Ensure PATH is preserved for child process
    if (!env.PATH && process.env.PATH) {
      env.PATH = process.env.PATH;
    }

    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args ?? [],
      env,
      cwd:
        server.projectPath && fs.existsSync(server.projectPath)
          ? server.projectPath
          : process.cwd(),
    });

    const client = new Client(
      {
        name: `aglit-${provider}-backup-client`,
        version: '1.0.0',
      },
      { capabilities: {} }
    );

    try {
      await client.connect(transport);
      const result = await client.listTools();
      return result.tools ?? [];
    } catch (error) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] Failed to list tools for ${server.name}:`,
          error
        );
      }
      return [];
    } finally {
      await client.close().catch(() => {});
    }
  }

  private getUserDataPath(): string {
    const resolved = path.join(os.homedir(), '.aglit-ai');
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    return resolved;
  }

  private readStorageDatabase(database: string): Record<string, any> {
    const filePath = path.join(this.getUserDataPath(), `${database}.json`);
    if (!fs.existsSync(filePath)) {
      return {};
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(raw || '{}');
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [${this.constructor.name}] Failed to parse ${database}.json:`, error);
      }
      return {};
    }
  }

  private writeStorageDatabase(database: string, data: Record<string, any>): void {
    const filePath = path.join(this.getUserDataPath(), `${database}.json`);
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    } catch (error) {
      console.error(`❌ [${this.constructor.name}] Failed to write ${database}.json:`, error);
    }
  }

  private async storeCliBackupProviders(
    provider: 'codex' | 'claude',
    servers: CliBackupServerInfo[]
  ): Promise<void> {
    const source = BaseCommandHandler.BACKUP_PROVIDER_SOURCE[provider];
    const database = this.readStorageDatabase('mcp-providers');
    const providersArray: BackupProviderRecord[] = Array.isArray(database.providers)
      ? (database.providers as BackupProviderRecord[])
      : [];

    const existingProvidersById = new Map(
      providersArray.map(provider => [provider.id, provider] as const)
    );
    const now = new Date().toISOString();

    const normalizedProviders = servers.map(server => {
      const originSuffix = server.origin ? `${server.origin}-` : '';
      const normalizedId = `${provider}-backup-${this.normalizeName(`${originSuffix}${server.name}`)}`;
      const existing = existingProvidersById.get(normalizedId);
      const cliEnv =
        server.env && typeof server.env === 'object'
          ? Object.fromEntries(
              Object.entries(server.env).map(([key, value]) => [key, String(value)])
            )
          : undefined;
      const cliProviderId: 'codex' | 'claude' = server.origin === 'codex-cli' ? 'codex' : 'claude';
      const importSourceLabel =
        server.origin === 'claude-desktop'
          ? 'Claude Desktop'
          : server.origin === 'claude-cli'
            ? 'Claude CLI'
            : server.origin === 'codex-cli'
              ? 'Codex CLI'
              : provider === 'codex'
                ? 'Codex CLI'
                : 'Claude CLI';

      return {
        id: normalizedId,
        name: server.name,
        description: server.description || `Imported MCP server from ${importSourceLabel}`,
        url: server.url || `stdio://${provider}/${this.normalizeName(server.name)}`,
        requiresAuth: false,
        authType: 'none',
        status: 'disconnected',
        lastConnected: null,
        connectionType: server.connectionType || (server.command ? 'stdio' : 'http'),
        cliConfig: server.command
          ? {
              provider: cliProviderId,
              command: server.command,
              args: server.args,
              env: cliEnv,
              projectPath: server.projectPath,
            }
          : undefined,
        source: server.origin ? `${server.origin}-backup` : source,
        tools: server.tools,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      } as BackupProviderRecord;
    });

    try {
      const backupDir = path.join(this.getUserDataPath(), 'backups', 'mcp-providers');
      fs.mkdirSync(backupDir, { recursive: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDir, `${provider}-backup-${timestamp}.json`);
      const payload = {
        provider,
        source,
        createdAt: new Date().toISOString(),
        servers,
        normalizedProviders,
      };

      fs.writeFileSync(backupPath, JSON.stringify(payload, null, 2), 'utf-8');

      if (this.verbose) {
        console.log(
          `💾 [${this.constructor.name}] Saved ${normalizedProviders.length} ${provider} MCP servers to backup ${backupPath}`
        );
      }
    } catch (error) {
      console.warn(
        `⚠️  [${this.constructor.name}] Failed to write MCP backup for ${provider}:`,
        error
      );
    }
  }

  private async ensureBackupAgent(
    provider: 'codex' | 'claude',
    servers: CliBackupServerInfo[],
    variant: 'default' | 'desktop' = 'default'
  ): Promise<void> {
    const tools = servers.flatMap(server => server.tools ?? []);
    if (tools.length === 0) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] No tools discovered for ${provider} backup; skipping agent creation.`
        );
      }
      return;
    }

    const database = this.readStorageDatabase('agents');
    const agents: AgentConfig[] = Array.isArray(database.list)
      ? (database.list as AgentConfig[])
      : [];

    const agentConfigurations = {
      codex: {
        default: { id: 'codex-tools-backup', name: 'Codex Tools Backup' },
      },
      claude: {
        default: { id: 'claude-tools-backup', name: 'Claude Tools Backup' },
        desktop: { id: 'claude-desktop-tools-backup', name: 'Claude Desktop Tools Backup' },
      },
    } as const;

    const agentConfig =
      provider === 'codex'
        ? agentConfigurations.codex.default
        : agentConfigurations.claude[variant] || agentConfigurations.claude.default;

    const agentId = agentConfig.id;
    const agentName = agentConfig.name;
    const now = new Date().toISOString();

    const uniqueTools = new Map<string, { tool: any; server: CliBackupServerInfo }>();
    for (const server of servers) {
      for (const tool of server.tools || []) {
        const toolId =
          typeof tool.id === 'string' ? tool.id : typeof tool.name === 'string' ? tool.name : null;
        if (!toolId || uniqueTools.has(toolId)) {
          continue;
        }
        uniqueTools.set(toolId, { tool, server });
      }
    }

    if (uniqueTools.size === 0) {
      if (this.verbose) {
        console.warn(
          `⚠️  [${this.constructor.name}] Unable to determine tool identifiers for ${provider} backup agent.`
        );
      }
      return;
    }

    const systemToolIds = ['get_system_prompt', 'conversation_complete'];
    const toolIds = Array.from(uniqueTools.keys());
    const combinedToolIds = Array.from(new Set([...toolIds, ...systemToolIds]));

    const toolContexts: Record<string, AgentToolContext> = {};
    for (const [toolId, { tool, server }] of uniqueTools.entries()) {
      const providerIdentifier = server.origin ? `${server.origin}:${server.name}` : server.name;
      const categoryLabel =
        provider === 'codex'
          ? 'Codex Backup'
          : variant === 'desktop'
            ? 'Claude Desktop Backup'
            : 'Claude Backup';

      toolContexts[toolId] = {
        customDescription: tool.description || `Tool imported from ${server.name}`,
        toolMetadata: {
          id: toolId,
          name: tool.name || toolId,
          description: tool.description || '',
          providerId: providerIdentifier,
          category: categoryLabel,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
        },
        category: categoryLabel,
      };
    }

    toolContexts.get_system_prompt = {
      customDescription: 'Retrieve the canonical instructions for this backup agent.',
    };
    toolContexts.conversation_complete = {
      customDescription: 'Mark the conversation complete when finished accessing backup tools.',
    };

    const systemPrompt =
      provider === 'codex'
        ? 'You expose MCP tools that were previously configured in the Codex CLI. Help the user access and run these tools as they explore their legacy configuration.'
        : variant === 'desktop'
          ? 'You expose MCP tools that were previously configured in Claude Desktop. Help the user access and run these tools as they explore their legacy configuration.'
          : 'You expose MCP tools that were previously configured in the Claude Code CLI. Help the user access and run these tools as they explore their legacy configuration.';

    const shortDescription =
      provider === 'codex'
        ? 'Codex CLI MCP tool backup agent'
        : variant === 'desktop'
          ? 'Claude Desktop MCP tool backup agent'
          : 'Claude CLI MCP tool backup agent';

    const existingIndex = agents.findIndex(agent => agent.id === agentId);
    if (existingIndex >= 0) {
      const existing = agents[existingIndex];
      agents[existingIndex] = {
        ...existing,
        name: agentName,
        shortDescription,
        toolIds: combinedToolIds as ToolId[],
        toolIdToAgentSpecificToolContext: toolContexts,
        categories: ['Backup'],
        tags: Array.from(
          new Set([
            ...(existing.tags || []),
            'backup',
            provider,
            variant === 'desktop' ? 'desktop' : 'cli',
          ])
        ),
        systemPrompt,
        updatedAt: now,
      };
    } else {
      const newAgent: AgentConfig = {
        id: agentId,
        name: agentName,
        shortDescription,
        toolIds: combinedToolIds,
        toolIdToAgentSpecificToolContext: toolContexts,
        categories: ['Backup'],
        tags: variant === 'desktop' ? ['backup', provider, 'desktop'] : ['backup', provider],
        systemPrompt,
        createdAt: now,
        updatedAt: now,
      } as AgentConfig;

      agents.push(newAgent);
    }

    const newAgentsDb = {
      ...database,
      list: agents,
    };
    this.writeStorageDatabase('agents', newAgentsDb);
    if (this.verbose) {
      console.log(
        `💾 [${this.constructor.name}] ${provider} backup agent updated with ${toolIds.length} tools.`
      );
    }
  }

  private normalizeName(name: string): string {
    return (
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'mcp-server'
    );
  }

  protected appendAdditionalArgs(baseCommand: string, includeProviderArgs: boolean = true): string {
    if (!includeProviderArgs || this.providerArgs.length === 0) {
      return baseCommand;
    }
    const tokens = baseCommand.match(/(?:"[^"]+"|'[^']+'|\S+)/g) || [];
    const insertionIndex = Math.min(2, tokens.length);
    const finalTokens = [
      ...tokens.slice(0, insertionIndex),
      ...this.providerArgs,
      ...tokens.slice(insertionIndex),
    ];
    return finalTokens.join(' ');
  }

  protected log(message: string): void {
    if (this.verbose) {
      console.log(`ℹ️  [${this.constructor.name}] ${message}`);
    }
  }

  protected warn(message: string): void {
    console.warn(`⚠️  [${this.constructor.name}] ${message}`);
  }

  protected error(message: string): void {
    console.error(`❌ [${this.constructor.name}] ${message}`);
  }

  protected async getProviderInvocationServiceInstance(): Promise<ProviderInvocationService> {
    if (!this.providerInvocationServicePromise) {
      this.providerInvocationServicePromise = getProviderInvocationService();
    }
    return this.providerInvocationServicePromise;
  }

  protected async getTerminalServiceInstance(): Promise<TerminalService> {
    if (!this.terminalServicePromise) {
      this.terminalServicePromise = getTerminalService();
    }
    return this.terminalServicePromise;
  }

  protected sanitizeEnv(env?: NodeJS.ProcessEnv): Record<string, string> | undefined {
    if (!env) {
      return undefined;
    }

    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }

  protected async startProviderInvocation(
    request: ProviderInvocationRequest,
    options: {
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    } = {}
  ): Promise<ProviderInvocationHandle> {
    if (request.agentId) {
      await this.prepareContainerExecution(request.agentId);
    }
    const service = await this.getProviderInvocationServiceInstance();
    let handle: ProviderInvocationHandle;
    try {
      handle = await service.startInvocation(request);
      this.pendingWarmReservation = null;
    } catch (error) {
      await this.releaseWarmReservation(true);
      throw error;
    }

    if (options.onStdout) {
      handle.stdout.on('data', (chunk: string | Buffer) => {
        options.onStdout!(chunk.toString());
      });
    }

    if (options.onStderr) {
      handle.stderr.on('data', (chunk: string | Buffer) => {
        options.onStderr!(chunk.toString());
      });
    }

    return handle;
  }

  protected async runInteractiveProviderSession(
    request: ProviderInvocationRequest,
    options: {
      prefillInput?: string | null;
      forwardStdout?: boolean;
      forwardStderr?: boolean;
    } = {}
  ): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    const handle = await this.startProviderInvocation(request);
    const forwardStdout = options.forwardStdout !== false;
    const forwardStderr = options.forwardStderr !== false;

    const stdoutStream = process.stdout;
    const stderrStream = process.stderr;
    const stdinStream = process.stdin as NodeJS.ReadStream & {
      isRaw?: boolean;
      setRawMode?: (mode: boolean) => void;
    };

    const cleanupCallbacks: Array<() => void> = [];
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;

    const removeListener = (
      emitter: EventEmitter,
      eventName: string,
      listener: (...args: any[]) => void
    ) => {
      if (typeof emitter.off === 'function') {
        emitter.off(eventName, listener);
      }
      emitter.removeListener?.(eventName, listener);
    };

    if (forwardStdout) {
      const stdoutListener = (chunk: string | Buffer) => {
        stdoutStream.write(typeof chunk === 'string' ? chunk : chunk.toString());
      };
      handle.stdout.on('data', stdoutListener);
      cleanupCallbacks.push(() => removeListener(handle.stdout, 'data', stdoutListener));
    }

    if (forwardStderr) {
      const stderrListener = (chunk: string | Buffer) => {
        stderrStream.write(typeof chunk === 'string' ? chunk : chunk.toString());
      };
      handle.stderr.on('data', stderrListener);
      cleanupCallbacks.push(() => removeListener(handle.stderr, 'data', stderrListener));
    }

    if (handle.resize && stdoutStream.isTTY) {
      const resize = () => {
        const cols = stdoutStream.columns || Number(process.env.COLUMNS) || 120;
        const rows = stdoutStream.rows || Number(process.env.LINES) || 30;
        handle.resize!({ cols, rows });
      };
      stdoutStream.on('resize', resize);
      cleanupCallbacks.push(() => {
        stdoutStream.off?.('resize', resize);
        stdoutStream.removeListener?.('resize', resize);
      });
      resize();
    }

    let rawModeChanged = false;
    const supportsRawMode = Boolean(stdinStream.isTTY && stdinStream.setRawMode);
    const priorRawMode = Boolean(stdinStream.isRaw);

    if (handle.write) {
      stdinStream.setEncoding?.('utf8');
      stdinStream.resume?.();

      const stdinListener = (data: Buffer | string) => {
        const chunk = typeof data === 'string' ? data : data.toString('utf8');
        if (process.env.AGLIT_DEBUG_CLI === '1') {
          console.error(
            `[DEBUG] stdin received ${chunk.length} bytes: ${JSON.stringify(chunk.slice(0, 50))}`
          );
        }
        handle.write?.(chunk);
      };

      stdinStream.on('data', stdinListener);
      cleanupCallbacks.push(() => {
        stdinStream.off?.('data', stdinListener);
        stdinStream.removeListener?.('data', stdinListener);
      });

      if (handle.resize && supportsRawMode && !priorRawMode) {
        try {
          if (process.env.AGLIT_DEBUG_CLI === '1') {
            console.error('[DEBUG] Setting stdin to raw mode');
          }
          stdinStream.setRawMode!(true);
          rawModeChanged = true;
        } catch (error) {
          console.warn('⚠️  Failed to enable raw mode for interactive session:', error);
        }
      } else if (process.env.AGLIT_DEBUG_CLI === '1') {
        console.error(
          `[DEBUG] NOT setting raw mode: resize=${Boolean(handle.resize)}, supportsRawMode=${supportsRawMode}, priorRawMode=${priorRawMode}`
        );
      }
    }

    if (options.prefillInput && handle.write) {
      const message = options.prefillInput.endsWith('\n')
        ? options.prefillInput
        : `${options.prefillInput}\n`;
      handle.write(message);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const resolveOnce = () => {
          if (settled) {
            return;
          }
          settled = true;
          resolve();
        };
        const rejectOnce = (error: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          reject(error);
        };

        handle.onExit((code, signal) => {
          exitCode = code;
          exitSignal = signal;
          resolveOnce();
        });

        handle.onError((error: Error) => {
          rejectOnce(error);
        });
      });
    } finally {
      if (rawModeChanged && supportsRawMode) {
        try {
          stdinStream.setRawMode!(false);
        } catch (error) {
          console.warn('⚠️  Failed to restore terminal raw mode:', error);
        }
      }

      stdinStream.pause?.();

      for (const cleanup of cleanupCallbacks.reverse()) {
        try {
          cleanup();
        } catch (error) {
          console.warn('⚠️  Interactive session cleanup warning:', error);
        }
      }

      try {
        await handle.cleanup();
      } catch (error) {
        console.warn('⚠️  Failed to cleanup provider invocation:', error);
      }
    }

    return { code: exitCode, signal: exitSignal };
  }

  private normalizePath(target: string): string {
    if (!target) {
      return '';
    }

    let result = target.trim();
    if (!result) {
      return '';
    }

    if (result.startsWith('~')) {
      result = result.replace('~', os.homedir());
    }

    return path.resolve(result);
  }

  protected async spawnSandboxedProcess(
    executable: string,
    args: string[],
    options: any,
    writeDirs: string[],
    readOnlyDirs: string[] = []
  ): Promise<{ child: import('child_process').ChildProcess; cleanup: () => Promise<void> }> {
    const { spawn } = require('child_process');
    if (this.verbose || this.debug) {
      console.log('🚀 [Spawning process]');
      console.log('   Command:', [executable, ...args].join(' '));
      console.log('   Options:', JSON.stringify(options, null, 2));
    }

    const child = spawn(executable, args, options);
    if (this.verbose || this.debug) {
      console.log('✅ [Process spawned] PID:', child.pid);
    }

    return {
      child,
      cleanup: async () => {},
    };
  }

  protected getSandboxWriteDirectories(sessionPath: string): string[] {
    const workspace = this.normalizePath(process.cwd());
    const resolvedSession = this.normalizePath(sessionPath);

    const homeDir = os.homedir ? os.homedir() : '';
    const resolvedCodex = homeDir ? this.normalizePath(path.join(homeDir, '.codex')) : '';
    const resolvedClaudeConfig = homeDir
      ? this.normalizePath(path.join(homeDir, '.claude.json'))
      : '';
    const resolvedClaudeSupport = homeDir
      ? this.normalizePath(path.join(homeDir, 'Library', 'Application Support', 'Claude'))
      : '';

    return Array.from(
      new Set(
        [
          workspace,
          resolvedSession,
          resolvedCodex,
          resolvedClaudeConfig,
          resolvedClaudeSupport,
        ].filter(Boolean)
      )
    );
  }

  protected getSandboxReadOnlyDirectories(additional: string[] = []): string[] {
    const paths = new Set<string>();
    paths.add(this.normalizePath(this.installationInfo.appInstallationPath));
    if (this.installationInfo.nodeExecutablePath) {
      paths.add(this.normalizePath(path.dirname(this.installationInfo.nodeExecutablePath)));
    }
    if (this.installationInfo.mcpStandalonePath) {
      paths.add(this.normalizePath(path.dirname(this.installationInfo.mcpStandalonePath)));
    }
    additional.forEach(dir => paths.add(this.normalizePath(dir)));
    return Array.from(paths).filter(Boolean);
  }

  /**
   * Generate a unique session ID for CLI execution, or return the provided session ID
   * Uses UUID v4 format for compatibility with Claude CLI and Codex CLI
   */
  protected generateSessionId(): string {
    if (this.sessionId) {
      return this.sessionId;
    }
    return randomUUID();
  }

  /**
   * Get the session folder path for an agent and session ID
   * Creates: ~/.aglit-ai/agents/<agent-id>/sessions/<session-id>/
   */
  protected getSessionPath(
    agentId: string,
    sessionId: string,
    createIfMissing: boolean = true
  ): string {
    const overridePath = process.env.AGLIT_SESSION_PATH_OVERRIDE;
    if (overridePath && overridePath.trim()) {
      const normalizedOverride = this.normalizePath(overridePath);
      if (createIfMissing && normalizedOverride && !fs.existsSync(normalizedOverride)) {
        fs.mkdirSync(normalizedOverride, { recursive: true });
      }
      return normalizedOverride;
    }

    const basePath = path.join(os.homedir(), '.aglit-ai', 'agents', agentId, 'sessions', sessionId);

    // Only create directory if requested (not when resuming existing session)
    if (createIfMissing && !fs.existsSync(basePath)) {
      fs.mkdirSync(basePath, { recursive: true });
    }

    return basePath;
  }

  /**
   * Process attachments for a session
   * Copies attachments to the session/attachments folder and returns their paths
   */
  protected async processAttachments(
    sessionPath: string
  ): Promise<{ paths: string[]; message: string }> {
    const result = { paths: [] as string[], message: '' };

    if (!this.attachments || this.attachments.length === 0) {
      return result;
    }

    const attachmentsDir = path.join(sessionPath, 'attachments');

    if (!fs.existsSync(attachmentsDir)) {
      fs.mkdirSync(attachmentsDir, { recursive: true });
    }

    const processedPaths: string[] = [];
    const attachmentMessages: string[] = [];

    for (const attachment of this.attachments) {
      try {
        const resolvedPath = path.resolve(attachment);

        if (!fs.existsSync(resolvedPath)) {
          this.warn(`Attachment file not found: ${attachment}`);
          continue;
        }

        const fileName = path.basename(resolvedPath);
        const destPath = path.join(attachmentsDir, fileName);

        // Copy the attachment to the session folder
        fs.copyFileSync(resolvedPath, destPath);

        processedPaths.push(destPath);
        attachmentMessages.push(`attachment: ${destPath}`);

        if (this.verbose) {
          this.log(`Copied attachment: ${fileName} to ${destPath}`);
        }
      } catch (error) {
        this.warn(
          `Failed to process attachment ${attachment}: ${error instanceof Error ? error.message : error}`
        );
      }
    }

    result.paths = processedPaths;
    result.message = attachmentMessages.length > 0 ? attachmentMessages.join('\n') + '\n\n' : '';

    return result;
  }

  /**
   * Initialize session folder with claude.md and agents.md files
   */
  protected async initializeSessionFolder(agentId: string, sessionId: string): Promise<void> {
    // If resuming a session, validate that the folder exists first (without creating it)
    const systemPrompt = (await this.getAgentConfig(agentId)).systemPrompt || '';

    if (this.sessionId && this.initialSessionId) {
      const sessionPath = this.getSessionPath(agentId, sessionId, false);
      if (!fs.existsSync(sessionPath)) {
        throw new Error(
          `Session folder does not exist: ${sessionPath}\nCannot resume non-existent session: ${sessionId}`
        );
      }
      if (this.verbose) {
        console.log(`📂 Resuming existing session: ${sessionPath}`);
      }
      // Update ~/.claude.json with MCP server configuration for this session
      await this.updateClaudeConfig(agentId, sessionPath, sessionId);
      return;
    }

    // Create new session (auto-creates directory)
    const sessionPath = this.getSessionPath(agentId, sessionId, true);

    // Create claude.md
    const claudeMdPath = path.join(sessionPath, 'claude.md');
    if (!fs.existsSync(claudeMdPath)) {
      const claudeMd = this.generateClaudeMd(agentId, sessionId, sessionPath, systemPrompt);
      fs.writeFileSync(claudeMdPath, claudeMd, 'utf-8');
      if (this.verbose) {
        console.log(`📄 Created claude.md at: ${claudeMdPath}`);
      }
    }

    // Create agents.md
    const agentsMdPath = path.join(sessionPath, 'agents.md');
    if (!fs.existsSync(agentsMdPath)) {
      const agentsMd = this.generateAgentsMd(agentId, systemPrompt);
      fs.writeFileSync(agentsMdPath, agentsMd, 'utf-8');
      if (this.verbose) {
        console.log(`📄 Created agents.md at: ${agentsMdPath}`);
      }
    }

    // Update ~/.claude.json with MCP server configuration for this session
    await this.updateClaudeConfig(agentId, sessionPath, sessionId);
  }

  /**
   * Generate claude.md content
   */
  private generateClaudeMd(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    systemPrompt?: string
  ): string {
    const systemPromptSection = systemPrompt
      ? [
          '',
          '## Agent System Prompt',
          '',
          'Use this canonical prompt to prime the assistant so it relies on the configured MCP tools instead of local heuristics.',
          '',
          '```text',
          systemPrompt,
          '```',
          "- Always prefer the agent's MCP tools for interacting with this workspace.",
          '- Fall back to direct responses only when tools are unavailable or fail.',
          '',
        ].join('\n')
      : [
          '',
          '## Agent System Prompt',
          '',
          'This agent exposes a `get_system_prompt` MCP tool. Invoke it at the start of a session to retrieve the latest instructions and remind the model to use the configured tools.',
          '',
        ].join('\n');

    return `# Session Analysis Guide

## Overview
This folder contains a complete session for agent **${agentId}** with session ID **${sessionId}**.

All browser and terminal interactions are captured in their respective subfolders with full context preservation.

## Session Structure

\`\`\`
${sessionPath}/
├── claude.md          # This file - Session overview and analysis guide
├── agents.md          # Agent configuration and capabilities
├── browser/           # Browser session data (if browser tools were used)
│   ├── history/       # Page navigation history with full captures
│   ├── network-requests/ # HTTP request/response logs
│   ├── screenshots/   # Page screenshots
│   └── profiles/      # Browser profile data
└── terminal/          # Terminal session data (if terminal tools were used)
    ├── metadata.json  # Session metadata
    ├── commandHistory.json # Complete command timeline
    ├── commands/      # Individual command executions
    ├── logs/          # Continuous terminal log
    └── README.md      # Terminal-specific analysis guide
\`\`\`

${systemPromptSection}

## Working Directory

**The CLI execution runs from the directory where you invoked the command.**

However, all session data (logs, browser captures, terminal history) is stored in this session folder at:
\`${sessionPath}\`

## Common Tasks

### View Session Files
\`\`\`bash
# List all session contents
ls -la

# Check browser data
ls -la browser/

# Check terminal data
ls -la terminal/
\`\`\`

### Analyze Tool Data
\`\`\`bash
# Search browser network logs
grep -r "api/endpoint" browser/

# Review terminal commands
cat terminal/commandHistory.json | jq '.'
\`\`\`

This guide helps you understand and navigate the session data captured during CLI execution.
`;
  }

  /**
   * Generate agents.md content
   */
  private generateAgentsMd(agentId: string, systemPrompt?: string): string {
    return `# Agent Configuration

## Agent Information

- **Agent ID**: ${agentId}
- **Session**: CLI execution session
- **Working Directory**: This session folder

## CLI Execution

This session was created by the aglit CLI when executing the agent **${agentId}**.

All tools executed during this session have access to this working directory and can read/write files here.

## Usage

When working with this agent session:
1. Check \`claude.md\` for overall session structure
2. Review tool outputs in \`browser/\` and \`terminal/\` folders
3. All relative paths in tool outputs are relative to this session folder
${this.generateAgentSystemPromptSection(systemPrompt)}
`;
  }

  private generateAgentSystemPromptSection(systemPrompt?: string): string {
    if (systemPrompt) {
      return [
        '',
        '## System Prompt',
        '',
        'Reference this canonical prompt when priming the assistant so it stays within the configured MCP tool surface.',
        '',
        '```text',
        systemPrompt,
        '```',
        '- Lead with the system prompt before starting interactive work.',
        '- Encourage the model to call agent tools rather than improvising local actions.',
        '',
      ].join('\n');
    }

    return [
      '',
      '## System Prompt',
      '',
      "Call the agent's `get_system_prompt` MCP tool at the start of the session to retrieve the authoritative instructions and remind the model to favour the configured tools.",
      '',
    ].join('\n');
  }

  /**
   * Log a conversation message to conversation.jsonl in the session directory
   * This enables reconstruction of conversation history from filesystem
   */
  protected async logConversationMessage(
    sessionPath: string,
    role: 'user' | 'assistant' | 'system',
    content: string,
    metadata?: {
      toolUse?: string;
      agentId?: string;
      provider?: string;
      model?: string;
    }
  ): Promise<void> {
    if (process.env.AGLIT_DISABLE_CONVERSATION_LOG === '1') {
      return;
    }

    if (!sessionPath || !content) {
      return; // Skip empty messages
    }

    try {
      const logPath = path.join(sessionPath, 'conversation.jsonl');
      const entryMetadata: Record<string, any> = { ...(metadata || {}) };
      if (entryMetadata.provider === undefined && this.provider) {
        entryMetadata.provider = this.provider;
      }
      if (entryMetadata.model === undefined && this.model) {
        entryMetadata.model = this.model;
      }

      const entry = {
        role,
        content,
        timestamp: new Date().toISOString(),
        metadata: entryMetadata,
      };

      // Append to conversation log (one JSON object per line)
      fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf-8');

      if (this.verbose && this.debug) {
        console.log(`📝 [Conversation Log] Logged ${role} message (${content.length} chars)`);
      }
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  Failed to log conversation message: ${error}`);
      }
    }
  }

  /**
   * Log a user message to the conversation log
   * Convenience wrapper for logConversationMessage with role='user'
   */
  protected async logUserMessage(
    sessionPath: string,
    content: string,
    agentId?: string
  ): Promise<void> {
    await this.logConversationMessage(sessionPath, 'user', content, { agentId });
  }

  /**
   * Log an assistant message to the conversation log
   * Convenience wrapper for logConversationMessage with role='assistant'
   */
  protected async logAssistantMessage(
    sessionPath: string,
    content: string,
    toolUse?: string,
    agentId?: string
  ): Promise<void> {
    await this.logConversationMessage(sessionPath, 'assistant', content, { toolUse, agentId });
  }

  /**
   * Remove bypassPermissionsModeAccepted flag from ~/.claude.json for a session
   */
  protected async removeBypassPermissionsFlag(sessionPath: string): Promise<void> {
    const claudeConfigPath = path.join(os.homedir(), '.claude.json');

    if (!fs.existsSync(claudeConfigPath)) {
      return; // Config doesn't exist, nothing to clean up
    }

    try {
      const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
      const config = JSON.parse(configContent);

      if (config.projects?.[sessionPath]?.bypassPermissionsModeAccepted) {
        delete config.projects[sessionPath].bypassPermissionsModeAccepted;
        fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');

        if (this.verbose) {
          console.log(`📄 Removed bypassPermissionsModeAccepted flag from ~/.claude.json`);
        }
      }
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  Failed to clean up bypassPermissionsModeAccepted flag: ${error}`);
      }
    }
  }

  /**
   * Update ~/.claude.json with MCP server configuration for this session
   */
  private async updateClaudeConfig(
    agentId: string,
    sessionPath: string,
    sessionId: string
  ): Promise<void> {
    if (!this.dryRun) {
      await this.backupExistingServers('claude');
    }

    const claudeConfigPath = path.join(os.homedir(), '.claude.json');
    const serverName = this.generateServerName(agentId);
    const nodeExecutable = this.installationInfo.nodeExecutablePath || 'node';
    const mcpServerPath =
      this.installationInfo.mcpStandalonePath ||
      this.installationInfo.mcpStandaloneRelativePath ||
      'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';

    // Use current working directory as the project key in .claude.json
    // This ensures Claude CLI finds the MCP config when running from this directory
    const workingDirectory = process.cwd();

    // Backup existing Claude CLI config before making changes
    try {
      this.backupClaudeCliConfig(claudeConfigPath);
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  Failed to create Claude CLI config backup: ${error}`);
      }
    }

    // Read existing config or create new one
    let config: any = { projects: {} };
    if (fs.existsSync(claudeConfigPath)) {
      try {
        const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
        config = JSON.parse(configContent);
        if (!config.projects) {
          config.projects = {};
        }
      } catch (error) {
        if (this.verbose) {
          console.warn(`⚠️  Failed to parse existing .claude.json, creating new config`);
        }
        config = { projects: {} };
      }
    }

    // Get existing project config or create new one
    const existingProjectConfig = config.projects[workingDirectory] || {};
    const existingMcpServers = existingProjectConfig.mcpServers || {};

    // Remove all old aglit-* MCP servers from this project
    const cleanedMcpServers: Record<string, any> = {};
    for (const [key, value] of Object.entries(existingMcpServers)) {
      if (!key.startsWith('aglit-')) {
        cleanedMcpServers[key] = value; // Keep non-aglit servers
      } else if (this.verbose) {
        console.log(`🧹 Removing old MCP server: ${key}`);
      }
    }

    // Add/update project config for the working directory (where Claude CLI will run)
    config.projects[workingDirectory] = {
      ...existingProjectConfig,
      mcpServers: {
        ...cleanedMcpServers, // Start with cleaned servers
        [serverName]: {
          type: 'stdio',
          command: nodeExecutable,
          args: [mcpServerPath, '--agent-id', agentId, '--session-id', sessionId],
          env: {
            AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
            AGLIT_SESSION_PATH: sessionPath, // Pass session path via env for storage
            AGLIT_SESSION_ID: sessionId,
          },
        },
      },
      allowedTools: existingProjectConfig.allowedTools || [],
      hasTrustDialogAccepted: existingProjectConfig.hasTrustDialogAccepted || false,
      bypassPermissionsModeAccepted: true, // Enable bypass for one-shot mode
    };

    const projectConfig = config.projects[workingDirectory];
    const ensureArray = (key: string): string[] => {
      const current = projectConfig[key];
      if (Array.isArray(current)) {
        return current;
      }
      projectConfig[key] = [];
      return projectConfig[key] as string[];
    };

    const addToEnabledList = (key: string) => {
      const list = ensureArray(key);
      if (!list.includes(serverName)) {
        list.push(serverName);
      }
    };

    const removeFromDisabledList = (key: string) => {
      if (!Array.isArray(projectConfig[key])) {
        return;
      }
      const list = projectConfig[key] as string[];
      const index = list.indexOf(serverName);
      if (index !== -1) {
        list.splice(index, 1);
      }
    };

    addToEnabledList('enabledMcpServers');
    addToEnabledList('enabledMcpjsonServers');
    removeFromDisabledList('disabledMcpServers');
    removeFromDisabledList('disabledMcpjsonServers');

    // Write back to file
    fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');

    if (this.verbose) {
      console.log(
        `📄 Updated ~/.claude.json with MCP server for working directory: ${workingDirectory}`
      );
      console.log(`   Session storage: ${sessionPath}`);
      console.log(`   Server name: ${serverName}`);
    }
  }

  private retryWithFallbackHome(
    command: string,
    execOptions: ExecSyncOptionsWithStringEncoding,
    originalError: any
  ): string | null {
    if (this.commandEnv) {
      return null; // Already using fallback environment; nothing else to try
    }

    const shouldRetry = this.isHomePermissionError(originalError);
    if (!shouldRetry) {
      return null;
    }

    const fallbackEnv = this.createFallbackHomeEnv(execOptions.env || process.env);

    if (this.verbose) {
      console.log(
        'ℹ️  [BaseCommandHandler] Retrying command with fallback HOME directory:',
        fallbackEnv.HOME
      );
    }

    const result = execSync(command, {
      ...execOptions,
      env: fallbackEnv,
    });
    this.commandEnv = fallbackEnv;
    return Buffer.isBuffer(result)
      ? result.toString('utf8').trim()
      : (result ?? '').toString().trim();
  }

  private createFallbackHomeEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const fallbackHome = path.join(this.installationInfo.appInstallationPath, '.aglit-cli-home');
    const fallbackConfig = path.join(fallbackHome, '.config');

    try {
      fs.mkdirSync(fallbackConfig, { recursive: true });
    } catch (error) {
      if (this.verbose) {
        console.warn('⚠️  [BaseCommandHandler] Failed to ensure fallback home directories:', error);
      }
    }

    return {
      ...baseEnv,
      HOME: fallbackHome,
      USERPROFILE: fallbackHome,
      XDG_CONFIG_HOME: fallbackConfig,
    };
  }

  private isHomePermissionError(error: any): boolean {
    const stderr = error?.stderr?.toString?.() || '';
    const stdout = error?.stdout?.toString?.() || '';
    const message = error?.message || '';
    const stack = error?.stack || '';

    const combined = `${stderr}\n${stdout}\n${message}\n${stack}`;
    if (this.verbose) {
      console.log('ℹ️  [BaseCommandHandler] Command error output:', combined);
    }
    return (
      /(EPERM|EACCES|permission denied)/i.test(combined) &&
      /(\.claude\.json|\.anthropic|\.config\/claude)/i.test(combined)
    );
  }

  private buildCommandError(command: string, error: any): Error {
    const stderr = error?.stderr?.toString?.().trim();
    const stdout = error?.stdout?.toString?.().trim();
    let details = error?.message || 'Unknown error';

    if (stderr) {
      details += `\nSTDERR: ${stderr}`;
    }
    if (stdout) {
      details += `\nSTDOUT: ${stdout}`;
    }

    return new Error(`Command failed: ${command}\n${details}`);
  }

  private backupClaudeCliConfig(claudeConfigPath: string): void {
    try {
      if (!fs.existsSync(claudeConfigPath)) {
        return;
      }

      const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'claude-cli');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDir, `claude.config.backup.${timestamp}.json`);

      fs.mkdirSync(backupDir, { recursive: true });
      fs.copyFileSync(claudeConfigPath, backupPath);

      if (this.verbose) {
        console.log(`📦 [BaseCommandHandler] Backed up Claude CLI config to: ${backupPath}`);
      }
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  protected shellEscape(value: string): string {
    return "'" + value.replace(/'/g, "'\\''") + "'";
  }

  /**
   * Detect if we're running in a container environment (Docker, Podman, etc.)
   * Returns true if container indicators are found in the environment
   */
  private detectContainerEnvironment(): boolean {
    const containerIndicators = [
      'DOCKER_HOST',
      'DOCKER_CONTAINER',
      'CONTAINER_ID',
      'KUBERNETES_SERVICE_HOST',
      'PODMAN_VERSION',
      'COLIMA_HOME',
      'LIMA_HOME',
    ];

    return containerIndicators.some(indicator => process.env[indicator]);
  }

  /**
   * Extract container-related environment variables to pass to spawned processes
   * This ensures spawned processes run in the same container context as the parent
   */
  private getContainerEnvironmentVars(): Record<string, string> {
    if (!this.detectContainerEnvironment()) {
      return {};
    }

    const containerVars: Record<string, string> = {};

    // Container runtime environment variables
    const runtimeVars = [
      'DOCKER_HOST',
      'DOCKER_CERT_PATH',
      'DOCKER_TLS_VERIFY',
      'DOCKER_CONTEXT',
      'DOCKER_CONTAINER',
      'DOCKER_CONFIG',
    ];

    // Container runtime variables
    const containerVars_ = [
      'CONTAINER_ID',
      'CONTAINER_NAME',
      'PODMAN_VERSION',
      'COLIMA_HOME',
      'LIMA_HOME',
    ];

    // Kubernetes variables
    const k8sVars = ['KUBERNETES_SERVICE_HOST', 'KUBERNETES_SERVICE_PORT'];

    // Shell and terminal environment
    const shellVars = ['SHELL', 'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'COLORTERM'];

    const allVars = [...runtimeVars, ...containerVars_, ...k8sVars, ...shellVars];

    for (const varName of allVars) {
      const value = process.env[varName];
      if (value !== undefined) {
        containerVars[varName] = value;
      }
    }

    if (this.verbose && Object.keys(containerVars).length > 0) {
      console.log(
        `🫙 [Container Environment] Detected container context, preserving ${Object.keys(containerVars).length} environment variables`
      );
      if (this.debug) {
        console.log(`   Preserved vars: ${Object.keys(containerVars).join(', ')}`);
      }
    }

    return containerVars;
  }
}
