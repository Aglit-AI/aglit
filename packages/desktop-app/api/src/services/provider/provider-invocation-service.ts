import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';

import {
  AgentConfig,
  PathManager,
  TerminalSecuritySettings
} from '@aglit-ai/types';

import { AgentManagementService } from '../agent/agent-management-service';
import { TerminalProfile, TerminalProfileService } from '../profile/terminal-profile-service';

export type ProviderIdentifier = 'claude' | 'codex';

export interface ProviderInvocationRequest {
  provider: ProviderIdentifier;
  agentId: string;
  sessionId: string;
  sessionPath: string;
  prompt: string;
  agentConfig?: AgentConfig | null;
  providerArgs?: string[];
  additionalEnv?: Record<string, string>;
  workingDirectory?: string;
}

export interface ProviderInvocationSpec {
  provider: ProviderIdentifier;
  exec: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  usePty: boolean;
  displayCommand: string;
  cleanup?: () => Promise<void>;
  terminate?: (signal?: NodeJS.Signals) => Promise<void>;
  requiresContainer: boolean;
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

@injectable()
export class ProviderInvocationService {
  constructor(
    @inject('AgentManagementService') private readonly agentManagementService: AgentManagementService,
    @inject('TerminalProfileService') private readonly terminalProfileService: TerminalProfileService
  ) {}

  async createInvocationSpec(request: ProviderInvocationRequest): Promise<ProviderInvocationSpec> {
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
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const appPath = PathManager.getAppInstallationPath();

    if (provider === 'claude') {
      const claudeCliPath = PathManager.getClaudeCliPath();
      const args = [claudeCliPath, '--dangerously-skip-permissions', ...providerArgs, prompt];

      if (requirement.useContainer) {
        const plan = this.buildContainerPlan({
          runtime: requirement.runtime,
          sessionId,
          sessionPath,
          workingDirectory: cwd,
          commandExecutable: nodeExecutable,
          commandArgs: args,
          envInside: baseEnv,
          provider,
          extraReadOnly: [claudeCliPath, path.dirname(claudeCliPath), appPath]
        });

        return {
          provider,
          exec: plan.exec,
          args: plan.args,
          env: process.env,
          cwd,
          usePty: false,
          displayCommand: plan.displayCommand,
          cleanup: plan.cleanup,
          terminate: plan.terminate,
          requiresContainer: true
        };
      }

      const displayCommand = `${nodeExecutable} ${this.stringifyArgs(args)}`;
      return {
        provider,
        exec: nodeExecutable,
        args,
        env: baseEnv,
        cwd,
        usePty: true,
        displayCommand,
        requiresContainer: false
      };
    }

    if (provider === 'codex') {
      const codexCliPath = PathManager.getCodexCliPath();
      const args = [
        codexCliPath,
        'exec',
        '--skip-git-repo-check',
        '--dangerously-bypass-approvals-and-sandbox',
        ...providerArgs,
        prompt
      ];

      if (requirement.useContainer) {
        const plan = this.buildContainerPlan({
          runtime: requirement.runtime,
          sessionId,
          sessionPath,
          workingDirectory: cwd,
          commandExecutable: nodeExecutable,
          commandArgs: args,
          envInside: baseEnv,
          provider,
          extraReadOnly: [codexCliPath, path.dirname(codexCliPath), appPath]
        });

        return {
          provider,
          exec: plan.exec,
          args: plan.args,
          env: process.env,
          cwd,
          usePty: false,
          displayCommand: plan.displayCommand,
          cleanup: plan.cleanup,
          terminate: plan.terminate,
          requiresContainer: true
        };
      }

      const displayCommand = `${nodeExecutable} ${this.stringifyArgs(args)}`;
      return {
        provider,
        exec: nodeExecutable,
        args,
        env: baseEnv,
        cwd,
        usePty: false,
        displayCommand,
        requiresContainer: false
      };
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
    const fallback: ContainerRequirement = {
      useContainer: false,
      runtime: 'podman'
    };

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
        const runtime = this.normalizeRuntime(profile.settings.securitySettings.containerRuntime);
        return {
          useContainer: true,
          runtime,
          profileId: profile.id,
          settings: profile.settings.securitySettings
        };
      }
    }

    if (settings?.executionMode === 'container') {
      const runtime = this.normalizeRuntime(settings.containerRuntime);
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
        runtime: this.normalizeRuntime(settings?.containerRuntime),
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

  private buildContainerPlan(params: {
    runtime: 'podman' | 'docker';
    sessionId: string;
    sessionPath: string;
    workingDirectory: string;
    commandExecutable: string;
    commandArgs: string[];
    envInside: NodeJS.ProcessEnv;
    provider: ProviderIdentifier;
    extraReadOnly?: string[];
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
      extraReadOnly = []
    } = params;

    const containerImage = process.env.AGLIT_CLI_CONTAINER_IMAGE || 'docker.io/library/node:20-bullseye';
    const containerName = `${provider}-${sessionId.replace(/[^a-zA-Z0-9_.-]/g, '-')}-${randomUUID().slice(0, 8)}`;

    const cwd = fsExistsSync(workingDirectory) ? path.resolve(workingDirectory) : path.resolve(sessionPath);
    const normalizedSessionPath = path.resolve(sessionPath);
    const homeDir = os.homedir();

    const volumeArgs: string[] = [];
    const volumeSet = new Set<string>();

    const addVolume = (source: string | null | undefined, target: string, mode: 'ro' | 'rw') => {
      if (!source) {
        return;
      }
      const resolvedSource = path.resolve(source);
      if (!fsExistsSync(resolvedSource)) {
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

    const nodeDir = path.dirname(commandExecutable);
    addVolume(nodeDir, nodeDir, 'ro');

    for (const entry of extraReadOnly) {
      if (!entry) {
        continue;
      }
      const resolved = path.resolve(entry);
      addVolume(resolved, resolved, 'ro');
    }

    addVolume(path.join(homeDir, '.config', 'codex'), path.join(homeDir, '.config', 'codex'), 'rw');
    addVolume(path.join(homeDir, '.claude.json'), path.join(homeDir, '.claude.json'), 'rw');
    addVolume(path.join(homeDir, '.anthropic'), path.join(homeDir, '.anthropic'), 'rw');
    addVolume(path.join(homeDir, '.aglit-ai'), path.join(homeDir, '.aglit-ai'), 'rw');

    const hostEnv = { ...process.env };
    const envArgs: string[] = [];
    for (const [key, value] of Object.entries(envInside)) {
      if (typeof value === 'string' && value.length > 0) {
        envArgs.push('-e', `${key}=${value}`);
      }
    }

    const runtimeArgs: string[] = runtime === 'docker' ? ['run', '--rm', '--name', containerName] : ['run', '--rm', '--name', containerName, '-i'];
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

    if (runtime === 'docker') {
      runtimeArgs.push('/bin/sh', '-lc', shellCommands.join(' && '));
    } else {
      runtimeArgs.push('/bin/sh', '-lc', shellCommands.join(' && '));
    }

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
