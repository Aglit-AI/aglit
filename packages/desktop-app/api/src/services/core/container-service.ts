import { exec, type ExecOptions } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { container } from 'tsyringe';
import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import type { AgentManagementService } from '../agent/agent-management-service';
import type { TerminalProfileService } from '../profile/terminal-profile-service';
import { getCodexNativeIoService, type NativeExecOptions } from '../provider/codex-native-io-service';

import {
  CONTAINER_ANTHROPIC_DIR,
  CONTAINER_CLAUDE_CONFIG_DIR,
  CONTAINER_CLAUDE_CONFIG_PATH,
  CONTAINER_CLAUDE_HOME_DIR,
  CONTAINER_CLAUDE_USER,
  CONTAINER_CLAUDE_USER_HOME_DIR,
  CONTAINER_CODEX_CONFIG_DIR,
  CONTAINER_CODEX_HOME_DIR,
  CONTAINER_CODEX_USER,
  CONTAINER_CODEX_USER_HOME_DIR,
  CONTAINER_CONFIG_ROOT_DIR,
  CONTAINER_HOME_DIR,
  CONTAINER_SANDBOX_BIN_DIR,
  CONTAINER_SESSION_ROOT,
  CONTAINER_USERNAME,
  resolveSharedCliPaths,
} from './container-paths';
import type { TerminalSecurityOptions, TerminalService, NativeContainerAdmission } from './terminal/terminal-automation-service';
import { withWindowsHideExec } from '../../utils/subprocess';
import { resolvePodmanExecutable } from './podman-executable';

const execAsync = promisify(exec);
const execAsyncHidden = (command: string, options: ExecOptions = {}) => {
  const merged: ExecOptions = { ...options };
  if (merged.encoding === undefined) {
    merged.encoding = 'utf8';
  }
  return execAsync(command, withWindowsHideExec(merged)) as Promise<{
    stdout: string;
    stderr: string;
  }>;
};
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
const hostShellQuote = (value: string): string => {
  if (process.platform === 'win32') {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return shellQuote(value);
};

/**
 * Check if a port is available on the host
 */
const isPortAvailable = async (port: number): Promise<boolean> => {
  return await new Promise<boolean>(resolve => {
    const probe = net.createServer();
    probe.unref();

    probe.once('error', () => {
      resolve(false);
    });

    probe.once('listening', () => {
      probe.close(() => resolve(true));
    });

    probe.listen(port, '127.0.0.1');
  });
};
const buildVolumeFlag = (
  hostPath: string,
  containerPath: string,
  mode: 'ro' | 'rw' = 'rw'
): string => `${hostShellQuote(`${hostPath}:${containerPath}:${mode}`)}`;

type ContainerSecurityOptions = Partial<TerminalSecurityOptions>;

export type ContainerRuntime = 'podman' | 'docker';

// Bump this version whenever the container mount/config layout changes so pooled
// containers are recycled automatically.
const TERMINAL_CONTAINER_CONFIG_VERSION = '2025-02-01-terminal-networking';

const CONTAINER_LABEL_PREFIX = 'aglit.container';
const CONTAINER_LABEL_AGENT = `${CONTAINER_LABEL_PREFIX}.agent_b64`;
const CONTAINER_LABEL_CONFIG_VERSION = `${CONTAINER_LABEL_PREFIX}.config_version`;
const CONTAINER_LABEL_WORKSPACE = `${CONTAINER_LABEL_PREFIX}.workspace_b64`;
const CONTAINER_LABEL_SESSIONS_ROOT = `${CONTAINER_LABEL_PREFIX}.sessions_root_b64`;
const CONTAINER_LABEL_AGENT_VERSION = `${CONTAINER_LABEL_PREFIX}.agent_version_b64`;
const CONTAINER_LABEL_SECURITY_SIGNATURE = `${CONTAINER_LABEL_PREFIX}.security_signature_b64`;

export interface ContainerUserContext {
  username: string;
  homeDir: string;
  sessionRoot: string;
  sandboxBinDir: string;
  userSpec: string;
  uid?: number;
  gid?: number;
}

export interface ContainerSession {
  agentId: string;
  sessionId: string;
  containerId: string;
  workingDirectory: string;
  hostWorkingDirectory?: string;
  isActive: boolean;
  createdAt: Date;
  runtime: ContainerRuntime;
  user: ContainerUserContext;
  agentVersion?: string | number | null;
}

interface AgentContainerRecord {
  agentId: string;
  agentVersion?: string | number | null;
  agentVersionKey: string;
  containerId: string;
  runtime: ContainerRuntime;
  createdAt: Date;
  configVersion?: string;
  hostSessionsRoot: string;
  hostWorkspaceRoot: string;
  containerWorkspaceRoot: string;
  containerSessionRoot: string;
  sessionUsers: Map<string, ContainerUserContext>;
  referenceCount: number;
  securitySignature: string;
}

export type ContainerCommandOptions = Pick<NativeExecOptions, 'timeoutMs' | 'abortSignal' | 'onOutput' | 'outputBytesCap'>;

export interface ContainerExecutionResult {
  output: string;
  error?: string;
  exitCode: number;
  duration: number;
  outputTruncated?: boolean;
  outputDeliveryFailed?: boolean;
}

export interface ContainerBackend {
  name: ContainerRuntime;
  isAvailable(): Promise<boolean>;
  createSession(
    agentId: string,
    sessionId: string,
    workingDirectory: string,
    securityOptions?: ContainerSecurityOptions,
    profileId?: string,
    profileVersion?: number,
    agentVersion?: string | number | null,
    nativeAdmission?: NativeContainerAdmission
  ): Promise<ContainerSession>;
  executeCommand(session: ContainerSession, command: string, options?: ContainerCommandOptions): Promise<ContainerExecutionResult>;
  destroySession(
    agentId: string,
    sessionId: string,
    agentVersion?: string | number | null
  ): Promise<void>;
  destroyContainerById?(containerId: string): Promise<void>;
  destroyAgentContainer(agentId: string, agentVersion?: string | number | null): Promise<void>;
  cleanupAllSessions(): Promise<void>;
  start?(): Promise<void>;
  retainAgentContainer?(agentId: string, agentVersion?: string | number | null): void;
  releaseAgentContainer?(agentId: string, agentVersion?: string | number | null): Promise<void>;
}

/**
 * Podman backend implementation
 * Provides container isolation using Podman
 */
export class PodmanContainerBackend implements ContainerBackend {
  public readonly name: ContainerRuntime = 'podman';
  private agentContainers: Map<string, AgentContainerRecord> = new Map();
  private readonly commandSessions = new WeakMap<ContainerSession, {
    record: AgentContainerRecord; profileId: string; policy: string; snapshot: string;
    admission: NativeContainerAdmission; effectivePolicy: string;
  }>();
  private restrictedSessions: Set<string> = new Set();

  private async resolveCommandPolicy(agentId: string, selectedProfileId?: string) {
    const agents = container.resolve<AgentManagementService>('AgentManagementService');
    const agent = await agents.getAgent(agentId, { skipProviderHydration: true });
    if (!agent) throw new Error('Container agent record is missing');
    const profileId = agent.securityConfig?.terminalProfileId || agent.security?.terminalProfileId || DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;
    if (selectedProfileId && selectedProfileId !== profileId) throw new Error('Container profile assignment mismatch');
    const profiles = container.resolve<TerminalProfileService>('TerminalProfileService');
    const profile = await profiles.getProfile(profileId);
    const settings = profile?.settings?.securitySettings;
    if (!settings || !['container', 'unrestricted'].includes(settings.executionMode || '') ||
        ['allowedReadDirectories', 'allowedWriteDirectories', 'allowedCommands'].some(key =>
          !Array.isArray(settings[key]) || settings[key].some((value: unknown) => typeof value !== 'string' || !value.trim()))) throw new Error('Current terminal profile is unavailable or malformed');
    return { profileId, policy: JSON.stringify(settings) };
  }

  private async verifyCommandAdmission(
    admission: NativeContainerAdmission | undefined,
    agentId: string,
    sessionId: string,
    selectedProfileId: string | undefined,
    workingDirectory: string,
    agentVersion?: string | number | null
  ) {
    if (!admission) throw new Error('Container requires canonical native session admission');
    const terminals = container.resolve<TerminalService>('TerminalService');
    const verified = await terminals.verifyNativeContainerAdmission(admission, agentId, sessionId);
    if (selectedProfileId && selectedProfileId !== verified.profileId) throw new Error('Container profile admission mismatch');
    if (fs.realpathSync(workingDirectory) !== verified.workingDirectory ||
        this.normalizeAgentVersion(agentVersion) !== this.normalizeAgentVersion(verified.agentVersion)) {
      throw new Error('Container working directory or agent version does not match native admission');
    }
    const current = await this.resolveCommandPolicy(agentId, verified.profileId);
    if (JSON.stringify(verified.canonicalSettings) !== current.policy ||
        verified.effectiveSettings.executionMode !== 'container') {
      throw new Error('Container effective policy does not match current canonical admission');
    }
    return { ...current, effectiveSettings: verified.effectiveSettings,
      effectivePolicy: JSON.stringify(verified.effectiveSettings) };
  }

  private containerExecCleanupScript(token: string): string {
    const dir = `/tmp/aglit-exec-${token}`;
    return `d=${shellQuote(dir)}; [ ! -d "$d" ] || /bin/busybox touch "$d/cancel"; if [ -f "$d/group" ]; then
      p=$(/bin/busybox cat "$d/group"); case "$p" in ''|*[!0-9]*) exit 1;; esac
      if [ -r "/proc/$p/environ" ] && /bin/busybox tr '\\000' '\\n' < "/proc/$p/environ" | /bin/busybox grep -Fx ${shellQuote(`AGLIT_CONTAINER_EXEC_TOKEN=${token}`)} >/dev/null; then
        group=$(/bin/busybox sed 's/.*) //' "/proc/$p/stat" | /bin/busybox awk '{print $3}')
        [ "$group" = "$p" ] || exit 1
        /bin/busybox kill -KILL -- "-$p" || exit 1
      elif [ -d "/proc/$p" ]; then exit 1; fi
    fi`;
  }

  private containerExecSupervisor(token: string, shellSteps: string, timeoutMs: number): string {
    const dir = `/tmp/aglit-exec-${token}`;
    const cleanup = this.containerExecCleanupScript(token);
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
    const worker = `printf '%s' "$$" > ${shellQuote(`${dir}/group`)}; [ ! -f ${shellQuote(`${dir}/cancel`)} ] || exit 125; /bin/sh -lc ${shellQuote(shellSteps)} & child=$!; wait "$child"; status=$?; printf '%s' "$status" > ${shellQuote(`${dir}/status`)}; /bin/busybox kill -KILL -- "-$$"`;
    return `umask 077; d=${shellQuote(dir)}; [ -d "$d" ] || exit 125
      if [ -f "$d/cancel" ]; then /bin/busybox rm -rf "$d"; exit 125; fi
      export AGLIT_CONTAINER_EXEC_TOKEN=${shellQuote(token)}
      /bin/busybox setsid /bin/sh -c ${shellQuote(worker)} & runner=$!
      deadline=$(( $(/bin/busybox date +%s) + ${seconds} ))
      while /bin/busybox kill -0 "$runner" 2>/dev/null; do
        [ ! -s "$d/status" ] || break
        now=$(/bin/busybox date +%s)
        if [ "$now" -ge "$deadline" ]; then printf '%s' 124 > "$d/status"; ${cleanup}; break; fi
        /bin/busybox sleep 0.05
      done
      wait "$runner" 2>/dev/null
      status=$(/bin/busybox cat "$d/status" 2>/dev/null); ${cleanup}
      /bin/busybox rm -rf "$d"
      case "$status" in ''|*[!0-9]*) exit 125;; esac; exit "$status"`;
  }

  private containerExecCleanupProbeScript(token: string): string {
    const dir = `/tmp/aglit-exec-${token}`;
    const worker = `printf '%s' "$$" > ${shellQuote(`${dir}/group`)}; /bin/busybox sleep 2 & child=$!; printf '%s' "$child" > ${shellQuote(`${dir}/child`)}; wait "$child"`;
    const cleanup = this.containerExecCleanupScript(token);
    // Failure cleanup only signals exact processes bearing this probe's nonce.
    // The harmless child also expires after two seconds if utilities are broken.
    return `umask 077; d=${shellQuote(dir)}; /bin/busybox mkdir "$d" || exit 125
      export AGLIT_CONTAINER_EXEC_TOKEN=${shellQuote(token)}
      stop_owned_pid() {
        q=$1; case "$q" in ''|*[!0-9]*) return;; esac
        if [ -r "/proc/$q/environ" ] && /bin/busybox tr '\\000' '\\n' < "/proc/$q/environ" | /bin/busybox grep -Fx ${shellQuote(`AGLIT_CONTAINER_EXEC_TOKEN=${token}`)} >/dev/null; then
          /bin/busybox kill -KILL "$q" 2>/dev/null || :
        fi
      }
      fail_probe() {
        stop_owned_pid "$child"; stop_owned_pid "$runner"
        /bin/busybox sleep 2; /bin/busybox rm -rf "$d"; exit 125
      }
      /bin/busybox setsid /bin/sh -c ${shellQuote(worker)} & runner=$!
      n=0; while [ ! -s "$d/child" ] && [ "$n" -lt 20 ]; do /bin/busybox sleep 0.05; n=$((n+1)); done
      p=$(/bin/busybox cat "$d/group" 2>/dev/null); child=$(/bin/busybox cat "$d/child" 2>/dev/null)
      case "$p" in ''|*[!0-9]*) fail_probe;; esac
      case "$child" in ''|*[!0-9]*) fail_probe;; esac
      [ "$p" -gt 1 ] && [ "$child" -gt 1 ] || fail_probe
      [ -r "/proc/$child/environ" ] || fail_probe
      /bin/busybox tr '\\000' '\\n' < "/proc/$child/environ" | /bin/busybox grep -Fx ${shellQuote(`AGLIT_CONTAINER_EXEC_TOKEN=${token}`)} >/dev/null || fail_probe
      child_group=$(/bin/busybox sed 's/.*) //' "/proc/$child/stat" | /bin/busybox awk '{print $3}')
      [ "$child_group" = "$p" ] || fail_probe
      (${cleanup}) || fail_probe
      wait "$runner" 2>/dev/null; n=0
      while [ -d "/proc/$child" ] && ! /bin/busybox grep -q '^State:.*Z' "/proc/$child/status" && [ "$n" -lt 20 ]; do /bin/busybox sleep 0.05; n=$((n+1)); done
      [ ! -d "/proc/$child" ] || /bin/busybox grep -q '^State:.*Z' "/proc/$child/status"; status=$?
      [ "$status" -eq 0 ] || fail_probe
      /bin/busybox rm -rf "$d"; exit 0`;
  }

  /** Prove group cleanup in this runtime before any user command can run. */
  private async verifyContainerExecCleanup(executable: string, session: ContainerSession): Promise<void> {
    const result = await getCodexNativeIoService().exec(
      [executable, 'exec', '--user', session.user.userSpec, session.containerId, '/bin/sh', '-c', this.containerExecCleanupProbeScript(randomUUID())],
      { cwd: process.cwd(), externalSandbox: true, networkAccess: true, timeoutMs: 10000, outputBytesCap: 4096 }
    );
    if (result.exitCode !== 0) throw new Error('Container process-group cleanup capability unavailable; user command was not executed');
  }

  private commandSessionSnapshot(session: ContainerSession): string {
    return JSON.stringify([session.agentId, session.sessionId, session.containerId,
      session.workingDirectory, session.hostWorkingDirectory, session.runtime, session.agentVersion, session.user]);
  }
  private destroyingContainers: Set<string> = new Set();
  private idleDestroyTimers: Map<string, NodeJS.Timeout> = new Map();
  // Sandbox directory inside container (mounted from ~/.aglit-ai/container-sandboxes)
  private readonly sandboxBinDir = CONTAINER_SANDBOX_BIN_DIR;
  private startPromise: Promise<void> | null = null;
  private readonly codexHomeDir = path.join(os.homedir(), '.codex');
  private readonly customImage = 'aglit-alpine:latest';
  private containerMemoryLimitMb = 1024;
  private containerCpuLimit = 0.5;
  private readonly hostUid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  private readonly hostGid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  private readonly containerHomeDir = CONTAINER_HOME_DIR;
  private readonly containerSessionRoot = CONTAINER_SESSION_ROOT;
  private readonly cleanupThreshold = 100;
  private readonly defaultIdleContainerTimeoutMs = 30 * 60 * 1000;
  private readonly idleContainerTimeoutMs = this.resolveIdleContainerTimeoutMs();
  private idleReconcileInterval: NodeJS.Timeout | null = null;

  private normalizeAgentVersion(agentVersion?: string | number | null): string {
    if (agentVersion === null || agentVersion === undefined) {
      return 'latest';
    }
    if (typeof agentVersion === 'number') {
      return Number.isFinite(agentVersion) ? String(agentVersion) : 'latest';
    }
    const trimmed = agentVersion.trim();
    return trimmed.length > 0 ? trimmed : 'latest';
  }

  private buildAgentKey(agentId: string, agentVersion?: string | number | null): string {
    return `${agentId}::${this.normalizeAgentVersion(agentVersion)}`;
  }

  private resolveIdleContainerTimeoutMs(): number {
    const raw = (process.env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS || '').trim();
    if (!raw) {
      return this.defaultIdleContainerTimeoutMs;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      console.warn(
        `⚠️ [PodmanBackend] Invalid AGLIT_CONTAINER_IDLE_TIMEOUT_MS="${raw}". Falling back to ${this.defaultIdleContainerTimeoutMs}ms`
      );
      return this.defaultIdleContainerTimeoutMs;
    }

    return Math.floor(parsed);
  }

  private parseAgentKey(agentKey: string): { agentId: string; agentVersionKey: string } {
    const separator = agentKey.lastIndexOf('::');
    if (separator === -1) {
      return { agentId: agentKey, agentVersionKey: 'latest' };
    }
    const agentId = agentKey.slice(0, separator);
    const versionKey = agentKey.slice(separator + 2) || 'latest';
    return { agentId, agentVersionKey: versionKey };
  }

  private buildSecuritySignature(securityOptions?: ContainerSecurityOptions): string {
    const networkAccess = securityOptions?.networkAccess ?? 'proxy';
    const portMappings = Array.isArray(securityOptions?.portMappings)
      ? securityOptions!.portMappings
          .map(mapping => ({
            hostPort: Number(mapping.hostPort),
            containerPort: Number(mapping.containerPort),
            protocol: (mapping.protocol ?? 'tcp').toLowerCase(),
          }))
          .filter(
            mapping => Number.isFinite(mapping.hostPort) && Number.isFinite(mapping.containerPort)
          )
          .sort((a, b) => {
            if (a.hostPort !== b.hostPort) {
              return a.hostPort - b.hostPort;
            }
            if (a.containerPort !== b.containerPort) {
              return a.containerPort - b.containerPort;
            }
            return a.protocol.localeCompare(b.protocol);
          })
      : [];

    return JSON.stringify({ networkAccess, portMappings });
  }

  private clearIdleDestroyTimer(agentKey: string): void {
    const timer = this.idleDestroyTimers.get(agentKey);
    if (!timer) {
      return;
    }
    clearTimeout(timer);
    this.idleDestroyTimers.delete(agentKey);
  }

  private getAgentKeyForRecord(record: AgentContainerRecord): string {
    return this.buildAgentKey(record.agentId, record.agentVersion);
  }

  private cancelIdleDestroyForRecord(record: AgentContainerRecord): void {
    this.clearIdleDestroyTimer(this.getAgentKeyForRecord(record));
  }

  private scheduleIdleDestroy(record: AgentContainerRecord): void {
    if (this.idleContainerTimeoutMs <= 0) {
      return;
    }

    const agentKey = this.getAgentKeyForRecord(record);
    const containerId = record.containerId;
    this.clearIdleDestroyTimer(agentKey);

    const timer = setTimeout(() => {
      this.idleDestroyTimers.delete(agentKey);
      let current = this.agentContainers.get(agentKey) ?? null;
      if (!current || current.containerId !== containerId) {
        current =
          Array.from(this.agentContainers.values()).find(
            candidate => candidate.containerId === containerId
          ) ?? null;
      }
      if (current && current.referenceCount > 0) {
        return;
      }

      console.log(
        `🗑️ [PodmanBackend] Idle timeout reached for ${containerId}; destroying container`
      );
      if (current) {
        void this.destroyAgentContainer(current.agentId, current.agentVersion);
        return;
      }
      // Fallback for orphaned containers that lost in-memory bookkeeping.
      void this.immediateCleanup(containerId);
    }, this.idleContainerTimeoutMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    this.idleDestroyTimers.set(agentKey, timer);
    console.log(
      `🫙 [PodmanBackend] Scheduled idle destroy for ${containerId} in ${this.idleContainerTimeoutMs}ms`
    );
  }

  private determineWorkspaceMount(
    agentSessionsRoot: string,
    workingDirectory: string
  ): {
    hostWorkspaceRoot: string;
    containerWorkspaceRoot: string;
    mountWorkspace: boolean;
  } {
    const resolvedWorkingDirectory = this.resolveHostWorkspaceRoot(workingDirectory);
    const normalizedSessionsRoot = path.resolve(agentSessionsRoot);

    if (
      resolvedWorkingDirectory === normalizedSessionsRoot ||
      resolvedWorkingDirectory.startsWith(`${normalizedSessionsRoot}${path.sep}`)
    ) {
      return {
        hostWorkspaceRoot: normalizedSessionsRoot,
        containerWorkspaceRoot: this.containerSessionRoot,
        mountWorkspace: false,
      };
    }

    return {
      hostWorkspaceRoot: resolvedWorkingDirectory,
      containerWorkspaceRoot: '/workspace/code',
      mountWorkspace: true,
    };
  }

  private encodeLabelValue(value: string): string {
    return Buffer.from(value, 'utf-8').toString('base64');
  }

  private decodeLabelValue(value?: string | null): string | null {
    if (!value) {
      return null;
    }
    try {
      return Buffer.from(value, 'base64').toString('utf-8');
    } catch {
      return null;
    }
  }

  private resolveHostWorkspaceRoot(workingDirectory: string): string {
    return workingDirectory ? path.resolve(workingDirectory) : process.cwd();
  }

  private async pruneWarmSessionStubs(
    agentSessionsRoot: string,
    keepLatest: number = 1
  ): Promise<void> {
    const warmArtifacts = new Set(['claude.md', 'session-config.json', 'agents.md', 'project']);

    try {
      const entries = await fs.promises.readdir(agentSessionsRoot, { withFileTypes: true });
      const candidates: Array<{ path: string; mtime: number }> = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const sessionPath = path.join(agentSessionsRoot, entry.name);
        try {
          const contents = await fs.promises.readdir(sessionPath);
          const hasExtra = contents.some(item => !warmArtifacts.has(item));
          if (hasExtra) {
            continue;
          }

          const configPath = path.join(sessionPath, 'session-config.json');
          let isStub = true;
          if (fs.existsSync(configPath)) {
            try {
              const raw = await fs.promises.readFile(configPath, 'utf-8');
              const parsed = JSON.parse(raw) as { model?: unknown };
              const model = parsed?.model;
              if (typeof model === 'string' && model.trim().length > 0) {
                isStub = false;
              }
            } catch {
              // keep as stub
            }
          }

          if (!isStub) {
            continue;
          }

          const stat = await fs.promises.stat(sessionPath);
          candidates.push({ path: sessionPath, mtime: stat.mtimeMs });
        } catch (error) {
          console.warn(
            `⚠️ [PodmanBackend] Failed to inspect warm session stub at ${sessionPath}:`,
            error
          );
        }
      }

      if (candidates.length <= keepLatest) {
        return;
      }

      candidates.sort((a, b) => b.mtime - a.mtime);

      const toRemove = candidates.slice(keepLatest);
      await Promise.all(
        toRemove.map(async candidate => {
          try {
            await fs.promises.rm(candidate.path, { recursive: true, force: true });
            console.log(`🧹 [PodmanBackend] Pruned stale warm session stub ${candidate.path}`);
          } catch (error) {
            console.warn(
              `⚠️ [PodmanBackend] Failed to prune warm session stub ${candidate.path}:`,
              error
            );
          }
        })
      );
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return;
      }
      console.warn(
        `⚠️ [PodmanBackend] Failed to prune warm session stubs under ${agentSessionsRoot}:`,
        error
      );
    }
  }

  private ensureCodexHome(): void {
    try {
      fs.mkdirSync(this.codexHomeDir, { recursive: true });
    } catch {
      // ignore errors ensuring codex dir
    }
  }

  private buildContainerUserContext(): ContainerUserContext {
    const uid = this.hostUid;
    const gid = this.hostGid;
    return {
      username: CONTAINER_USERNAME,
      uid,
      gid,
      homeDir: this.containerHomeDir,
      sessionRoot: this.containerSessionRoot,
      sandboxBinDir: this.sandboxBinDir,
      userSpec: `${uid}:${gid}`,
    };
  }

  private async ensureContainerUserEnvironment(
    containerId: string,
    extraPaths: string[] = []
  ): Promise<ContainerUserContext> {
    const context = this.buildContainerUserContext();
    const baseDirectories = [
      CONTAINER_HOME_DIR,
      CONTAINER_SESSION_ROOT,
      CONTAINER_SANDBOX_BIN_DIR,
      CONTAINER_CONFIG_ROOT_DIR,
      ...extraPaths,
    ]
      .map(dir => path.posix.normalize(dir))
      .filter(dir => dir.startsWith(CONTAINER_HOME_DIR));

    const providerDirectories: Array<{ dir: string; owner: string; mode: string }> = [
      { dir: CONTAINER_CLAUDE_USER_HOME_DIR, owner: CONTAINER_CLAUDE_USER, mode: '700' },
      {
        dir: path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.aglit-sandbox'),
        owner: CONTAINER_CLAUDE_USER,
        mode: '700',
      },
      {
        dir: path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.aglit-sandbox', 'bin'),
        owner: CONTAINER_CLAUDE_USER,
        mode: '700',
      },
      { dir: CONTAINER_CLAUDE_HOME_DIR, owner: CONTAINER_CLAUDE_USER, mode: '700' },
      {
        dir: path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.config'),
        owner: CONTAINER_CLAUDE_USER,
        mode: '700',
      },
      { dir: CONTAINER_CLAUDE_CONFIG_DIR, owner: CONTAINER_CLAUDE_USER, mode: '700' },
      { dir: CONTAINER_ANTHROPIC_DIR, owner: CONTAINER_CLAUDE_USER, mode: '700' },
      { dir: CONTAINER_CODEX_USER_HOME_DIR, owner: CONTAINER_CODEX_USER, mode: '700' },
      {
        dir: path.posix.join(CONTAINER_CODEX_USER_HOME_DIR, '.aglit-sandbox'),
        owner: CONTAINER_CODEX_USER,
        mode: '700',
      },
      {
        dir: path.posix.join(CONTAINER_CODEX_USER_HOME_DIR, '.aglit-sandbox', 'bin'),
        owner: CONTAINER_CODEX_USER,
        mode: '700',
      },
      { dir: CONTAINER_CODEX_HOME_DIR, owner: CONTAINER_CODEX_USER, mode: '700' },
      {
        dir: path.posix.join(CONTAINER_CODEX_USER_HOME_DIR, '.config'),
        owner: CONTAINER_CODEX_USER,
        mode: '700',
      },
      { dir: CONTAINER_CODEX_CONFIG_DIR, owner: CONTAINER_CODEX_USER, mode: '700' },
    ];

    const scriptParts: string[] = [
      'set -e',
      'umask 077',
      'if ! command -v setfacl >/dev/null 2>&1; then apk add --no-cache acl >/dev/null 2>&1 || true; fi',
      `if ! id -u ${CONTAINER_CLAUDE_USER} >/dev/null 2>&1; then adduser -D -h ${shellQuote(
        CONTAINER_CLAUDE_USER_HOME_DIR
      )} -s /bin/bash ${shellQuote(CONTAINER_CLAUDE_USER)}; fi`,
      `if ! id -u ${CONTAINER_CODEX_USER} >/dev/null 2>&1; then adduser -D -h ${shellQuote(
        CONTAINER_CODEX_USER_HOME_DIR
      )} -s /bin/bash ${shellQuote(CONTAINER_CODEX_USER)}; fi`,
    ];

    if (baseDirectories.length > 0) {
      scriptParts.push(baseDirectories.map(dir => `mkdir -p ${shellQuote(dir)}`).join(' && '));
      scriptParts.push(
        baseDirectories
          .map(dir => `chown ${context.userSpec} ${shellQuote(dir)} || true`)
          .join(' && ')
      );
    }

    for (const { dir, owner, mode } of providerDirectories) {
      scriptParts.push(
        [
          `mkdir -p ${shellQuote(dir)}`,
          `chown ${shellQuote(owner)}:${shellQuote(owner)} ${shellQuote(dir)} || true`,
          `chmod ${mode} ${shellQuote(dir)} || true`,
        ].join(' && ')
      );
    }

    scriptParts.push(
      `chown ${CONTAINER_CLAUDE_USER}:${CONTAINER_CLAUDE_USER} ${shellQuote(
        path.posix.dirname(CONTAINER_CLAUDE_CONFIG_PATH)
      )} || true`
    );
    scriptParts.push(`chmod 755 ${shellQuote(CONTAINER_HOME_DIR)} || true`);

    try {
      await execAsyncHidden(
        `podman exec --user 0:0 ${containerId} /bin/sh -lc ${JSON.stringify(
          scriptParts.join(' && ')
        )}`
      );
    } catch (error) {
      console.warn(
        `⚠️ [PodmanBackend] Failed to prepare non-root environment for container ${containerId}:`,
        error
      );
    }

    return context;
  }

  private async ensureCustomImage(): Promise<void> {
    try {
      // Check if image already exists
      await execAsyncHidden(`podman image exists ${hostShellQuote(this.customImage)}`);
      return; // Image exists, nothing to do
    } catch {
      // Image doesn't exist, build it
      console.log(`🏗️  [PodmanBackend] Building custom image ${this.customImage}...`);
      const buildStart = Date.now();

      // Build image from a temporary Dockerfile (portable across Windows/macOS/Linux shells).
      const dockerfileContent = [
        'FROM alpine:latest',
        'RUN apk add --no-cache bash coreutils findutils grep util-linux file nodejs npm',
        'CMD ["tail", "-f", "/dev/null"]',
      ].join('\n');
      const dockerfilePath = path.join(
        os.tmpdir(),
        `aglit-podman-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.Dockerfile`
      );
      await fs.promises.writeFile(dockerfilePath, dockerfileContent, 'utf8');

      try {
        const buildCmd = `podman build -t ${hostShellQuote(this.customImage)} -f ${hostShellQuote(dockerfilePath)} ${hostShellQuote(path.dirname(dockerfilePath))}`;
        await execAsyncHidden(buildCmd);
      } finally {
        await fs.promises.unlink(dockerfilePath).catch(() => {});
      }
      console.log(`✅ [PodmanBackend] Built custom image in ${Date.now() - buildStart}ms`);
    }
  }

  private async waitForBinaries(containerId: string, binaries: string[]): Promise<void> {
    const maxAttempts = 60;
    const delayMs = 1000;
    const missing = new Set(binaries);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      for (const bin of Array.from(missing)) {
        try {
          await execAsyncHidden(
            `podman exec ${containerId} /bin/sh -lc ${JSON.stringify(`command -v ${bin} >/dev/null 2>&1`)}`
          );
          missing.delete(bin);
        } catch {
          // Keep in missing set and retry.
        }
      }

      if (missing.size === 0) {
        return;
      }

      await sleep(delayMs);
    }

    console.warn(
      `⚠️ [PodmanBackend] Timed out waiting for binaries in ${containerId}: ${Array.from(missing).join(', ')}`
    );
  }

  private async ensureSandboxSymlink(
    containerId: string,
    bin: string,
    sandboxPath: string,
    user: ContainerUserContext
  ): Promise<void> {
    const attempts = 20;
    const delayMs = 500;
    const fallbackPaths = ['/usr/local/bin', '/usr/bin', '/bin'].map(dir => `${dir}/${bin}`);

    let lastError: unknown = null;
    let lastCandidates: string[] = [];

    for (let attempt = 1; attempt <= attempts; attempt++) {
      const candidatePaths = new Set<string>();

      try {
        const { stdout } = await execAsyncHidden(
          `podman exec --user ${user.userSpec} ${containerId} /bin/sh -lc ${JSON.stringify(`command -v ${bin} 2>/dev/null || true`)}`
        );
        const resolved = stdout.trim();
        if (resolved) {
          candidatePaths.add(resolved);
        }
      } catch {
        // ignore lookup errors, will fall back to default paths
      }

      fallbackPaths.forEach(pathCandidate => candidatePaths.add(pathCandidate));
      lastCandidates = Array.from(candidatePaths);

      for (const candidate of candidatePaths) {
        // Use a single-line script to avoid newline escaping issues when passing through JSON.stringify.
        const script =
          `if [ -x "${candidate}" ]; then ` +
          `mkdir -p "${sandboxPath}" && ` +
          `ln -sf "${candidate}" "${sandboxPath}/${bin}" && ` +
          `exit 0; ` +
          `fi; ` +
          `exit 1`;

        try {
          await execAsyncHidden(
            `podman exec --user ${user.userSpec} ${containerId} /bin/sh -lc ${JSON.stringify(script)}`
          );
          await execAsyncHidden(
            `podman exec --user ${user.userSpec} ${containerId} /bin/sh -lc ${JSON.stringify(`test -x "${sandboxPath}/${bin}"`)}`
          );
          return;
        } catch (error) {
          lastError = error;
          // Try next candidate path
        }
      }

      await sleep(delayMs);
    }

    if (lastError) {
      console.warn(
        `⚠️ [PodmanBackend] Failed to create ${bin} symlink in ${containerId} after ${attempts * delayMs}ms. ` +
          `Candidates: ${lastCandidates.join(', ') || 'none'}. ` +
          `Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
      );
    }

    throw new Error(`Timed out creating ${bin} symlink inside container sandbox`);
  }

  /**
   * Remove an existing container if it is already present.
   * This prevents podman name conflicts when retrying failed starts.
   */
  private async removeExistingContainer(containerId: string): Promise<void> {
    try {
      await execAsyncHidden(`podman rm -f ${containerId}`);
      console.log(`♻️ [PodmanBackend] Removed stale container ${containerId} before recreation`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        !message.includes('no such container') &&
        !message.includes('No such container') &&
        !message.includes('exist')
      ) {
        console.warn(
          `⚠️ [PodmanBackend] Failed to remove existing container ${containerId}:`,
          error
        );
      }
    }
  }

  async isAvailable(): Promise<boolean> {
    try {
      await execAsyncHidden('podman info --format "{{json .}}"');
      return true;
    } catch {
      return false;
    }
  }

  private async performStart(): Promise<void> {
    const platform = process.platform;
    try {
      const tryCommands = async (commands: string[]): Promise<boolean> => {
        for (const command of commands) {
          try {
            await execAsyncHidden(command);
            return true;
          } catch {
            // Try next fallback command
          }
        }
        return false;
      };

      if (platform === 'darwin' || platform === 'win32') {
        console.log('🫙 [PodmanBackend] Ensuring Podman machine is running…');
        let started = await tryCommands(['podman machine start']);

        if (!started) {
          console.log('🫙 [PodmanBackend] Podman machine start failed; attempting machine init…');
          const initialized = await tryCommands(['podman machine init']);
          if (initialized) {
            started = await tryCommands(['podman machine start']);
          }
        }

        if (!started) {
          console.warn(
            '⚠️ [PodmanBackend] Unable to auto-start Podman machine—run `podman machine start` manually.'
          );
        }
      } else {
        console.log('🫙 [PodmanBackend] Ensuring Podman socket is active…');
        const started = await tryCommands([
          'systemctl --user start podman.socket',
          'systemctl start podman',
          'service podman start',
        ]);

        if (!started) {
          console.warn(
            '⚠️ [PodmanBackend] Unable to auto-start Podman service—manual start may be required.'
          );
        }
      }

      // Ensure custom image exists only when backend is reachable.
      // On Windows/macOS this avoids noisy build failures when the machine is not running.
      if (!(await this.isAvailable())) {
        return;
      }
      await this.ensureCustomImage();
    } catch (error) {
      console.warn('⚠️ [PodmanBackend] Failed to initiate Podman startup:', error);
    }
  }

  async start(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise;
      return;
    }

    this.startPromise = this.performStart();
    try {
      await this.startPromise;
      this.startIdleReconcileLoop();
    } finally {
      this.startPromise = null;
    }
  }

  private startIdleReconcileLoop(): void {
    if (this.idleReconcileInterval) {
      return;
    }
    const interval = setInterval(() => {
      void this.reconcileIdleContainers();
    }, 15_000);
    if (typeof interval.unref === 'function') {
      interval.unref();
    }
    this.idleReconcileInterval = interval;
  }

  private stopIdleReconcileLoop(): void {
    if (!this.idleReconcileInterval) {
      return;
    }
    clearInterval(this.idleReconcileInterval);
    this.idleReconcileInterval = null;
  }

  private hasAnyActiveTerminalArtifacts(record: AgentContainerRecord): boolean {
    try {
      if (!fs.existsSync(record.hostSessionsRoot)) {
        return false;
      }
      const sessionEntries = fs.readdirSync(record.hostSessionsRoot, { withFileTypes: true });
      for (const sessionEntry of sessionEntries) {
        if (!sessionEntry.isDirectory()) {
          continue;
        }
        const terminalsDir = path.join(record.hostSessionsRoot, sessionEntry.name, 'terminals');
        if (!fs.existsSync(terminalsDir)) {
          continue;
        }
        const terminalEntries = fs.readdirSync(terminalsDir, { withFileTypes: true });
        for (const terminalEntry of terminalEntries) {
          if (!terminalEntry.isDirectory()) {
            continue;
          }
          const terminalJsonPath = path.join(terminalsDir, terminalEntry.name, 'terminal.json');
          if (!fs.existsSync(terminalJsonPath)) {
            continue;
          }
          try {
            // This reconcile loop runs on the Electron main thread. Terminal
            // backlogs can grow to many megabytes; synchronously reading and
            // parsing them every 15 seconds stalls health checks and WebRTC
            // signaling. A large artifact is sufficient evidence that the
            // terminal is in use, and conservatively retaining its container is
            // safer than blocking the runtime to inspect metadata.
            if (fs.statSync(terminalJsonPath).size > 1024 * 1024) {
              return true;
            }
            const parsed = JSON.parse(fs.readFileSync(terminalJsonPath, 'utf8'));
            if (parsed?.metadata?.isActive === true) {
              return true;
            }
          } catch {
            // Ignore malformed terminal metadata and continue scanning.
          }
        }
      }
    } catch {
      // Best effort; treat scan failures as active to avoid over-eager cleanup.
      return true;
    }
    return false;
  }

  private async reconcileIdleContainers(): Promise<void> {
    for (const record of this.agentContainers.values()) {
      if (record.referenceCount <= 0) {
        continue;
      }
      if (this.hasAnyActiveTerminalArtifacts(record)) {
        continue;
      }
      record.sessionUsers.clear();
      record.referenceCount = 0;
      this.scheduleIdleDestroy(record);
    }
  }

  /**
   * Ensure an agent-scoped container exists (create if missing)
   */
  private async ensureAgentContainer(
    agentId: string,
    workingDirectory: string,
    securityOptions: ContainerSecurityOptions | undefined,
    agentVersion?: string | number | null
  ): Promise<AgentContainerRecord> {
    const securitySignature = this.buildSecuritySignature(securityOptions);
    const agentKey = this.buildAgentKey(agentId, agentVersion);
    const existing = this.agentContainers.get(agentKey);

    if (existing) {
      const matchesVersion = existing.configVersion === TERMINAL_CONTAINER_CONFIG_VERSION;
      const matchesSignature = existing.securitySignature === securitySignature;
      const running = await this.isContainerRunning(existing.containerId);
      if (matchesVersion && matchesSignature && running) {
        this.cancelIdleDestroyForRecord(existing);
        return existing;
      }

      await this.destroyAgentContainer(agentId, agentVersion);
      this.agentContainers.delete(agentKey);
    }

    const adopted = await this.adoptExistingAgentContainer(
      agentId,
      workingDirectory,
      agentVersion,
      securitySignature
    );
    if (adopted) {
      this.registerAgentContainer(agentKey, adopted);
      return adopted;
    }

    const created = await this.createAgentContainer(
      agentId,
      workingDirectory,
      securityOptions,
      agentVersion ?? null,
      securitySignature
    );
    this.registerAgentContainer(agentKey, created);
    return created;
  }

  private registerAgentContainer(agentKey: string, record: AgentContainerRecord): void {
    this.clearIdleDestroyTimer(agentKey);
    this.agentContainers.set(agentKey, record);
    for (const [existingKey, existingRecord] of this.agentContainers.entries()) {
      if (existingKey === agentKey) {
        continue;
      }
      if (
        existingRecord.agentId === record.agentId &&
        existingRecord.containerId === record.containerId
      ) {
        this.clearIdleDestroyTimer(existingKey);
        this.agentContainers.delete(existingKey);
      }
    }
  }

  private sanitizeForName(value: string): string {
    return (
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'agent'
    );
  }

  private async isContainerRunning(containerId: string): Promise<boolean> {
    try {
      const { stdout } = await execAsyncHidden(
        `podman ps --filter "name=${containerId}" --format "{{.Names}}"`
      );
      return stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .some(name => name === containerId);
    } catch {
      return false;
    }
  }

  private getAgentSessionsRoot(agentId: string, userDataDir: string): string {
    const sessionsRoot = path.join(userDataDir, 'sessions');
    try {
      fs.mkdirSync(sessionsRoot, { recursive: true });
    } catch {
      // ignore mkdir errors
    }
    return sessionsRoot;
  }

  private async adoptExistingAgentContainer(
    agentId: string,
    workingDirectory: string,
    agentVersion: string | number | null | undefined,
    desiredSecuritySignature: string
  ): Promise<AgentContainerRecord | null> {
    const shared = resolveSharedCliPaths();
    const { userDataDir } = shared;
    const agentSessionsRoot = this.getAgentSessionsRoot(agentId, userDataDir);
    const { hostWorkspaceRoot: expectedWorkspaceRoot, containerWorkspaceRoot } =
      this.determineWorkspaceMount(agentSessionsRoot, workingDirectory);

    const agentLabelValue = this.encodeLabelValue(agentId);
    const versionLabelValue = TERMINAL_CONTAINER_CONFIG_VERSION;
    const expectedWorkspaceLabel = this.encodeLabelValue(expectedWorkspaceRoot);
    const expectedSessionsLabel = this.encodeLabelValue(agentSessionsRoot);
    const expectedAgentVersionKey = this.normalizeAgentVersion(agentVersion);
    const containerSessionRoot = this.containerSessionRoot;

    try {
      const listCommand = [
        'podman ps -a',
        `--filter label=${CONTAINER_LABEL_AGENT}=${agentLabelValue}`,
        `--filter label=${CONTAINER_LABEL_CONFIG_VERSION}=${versionLabelValue}`,
        '--format "{{.Names}}"',
      ].join(' ');
      const { stdout } = await execAsyncHidden(listCommand);
      const containerNames = stdout
        .trim()
        .split('\n')
        .map(name => name.trim())
        .filter(Boolean);

      if (containerNames.length === 0) {
        return null;
      }

      const extras: string[] = [];

      for (const name of containerNames) {
        try {
          const inspectResult = await execAsyncHidden(`podman inspect ${hostShellQuote(name)}`);
          const parsed = JSON.parse(inspectResult.stdout);
          const info = Array.isArray(parsed) ? parsed[0] : parsed;
          if (!info || typeof info !== 'object') {
            extras.push(name);
            continue;
          }

          const labels = (info.Config?.Labels ?? {}) as Record<string, string | undefined>;
          if (labels[CONTAINER_LABEL_CONFIG_VERSION] !== versionLabelValue) {
            extras.push(name);
            continue;
          }

          if (
            labels[CONTAINER_LABEL_WORKSPACE] &&
            labels[CONTAINER_LABEL_WORKSPACE] !== expectedWorkspaceLabel
          ) {
            extras.push(name);
            continue;
          }

          if (
            labels[CONTAINER_LABEL_SESSIONS_ROOT] &&
            labels[CONTAINER_LABEL_SESSIONS_ROOT] !== expectedSessionsLabel
          ) {
            extras.push(name);
            continue;
          }

          const securityLabelEncoded = labels[CONTAINER_LABEL_SECURITY_SIGNATURE] ?? null;
          const decodedSecuritySignature = securityLabelEncoded
            ? this.decodeLabelValue(securityLabelEncoded)
            : null;
          if (!decodedSecuritySignature || decodedSecuritySignature !== desiredSecuritySignature) {
            extras.push(name);
            continue;
          }

          const labelVersionValue = labels[CONTAINER_LABEL_AGENT_VERSION];
          let normalizedDecoded = 'latest';
          if (labelVersionValue) {
            const decodedVersion = this.decodeLabelValue(labelVersionValue);
            normalizedDecoded = decodedVersion ? decodedVersion : 'latest';
          }
          if (
            agentVersion !== undefined &&
            agentVersion !== null &&
            normalizedDecoded !== expectedAgentVersionKey
          ) {
            console.warn(
              `⚠️ [PodmanBackend] Existing container ${name} reports version ${normalizedDecoded}, expected ${expectedAgentVersionKey}; continuing with reported label.`
            );
          }

          const running = info.State?.Running === true;
          if (!running) {
            try {
              await execAsyncHidden(`podman start ${hostShellQuote(name)}`);
            } catch (startError) {
              console.warn(
                `⚠️ [PodmanBackend] Failed to start existing container ${name}:`,
                startError
              );
              extras.push(name);
              continue;
            }
          }

          const startedAt = info.State?.StartedAt;
          const agentVersionValue =
            agentVersion !== undefined && agentVersion !== null
              ? agentVersion
              : normalizedDecoded === 'latest'
                ? null
                : normalizedDecoded;
          const record: AgentContainerRecord = {
            agentId,
            agentVersion: agentVersionValue,
            agentVersionKey:
              agentVersion !== undefined && agentVersion !== null
                ? expectedAgentVersionKey
                : normalizedDecoded,
            containerId: name,
            runtime: this.name,
            createdAt: startedAt ? new Date(startedAt) : new Date(),
            configVersion: TERMINAL_CONTAINER_CONFIG_VERSION,
            hostSessionsRoot: agentSessionsRoot,
            hostWorkspaceRoot: expectedWorkspaceRoot,
            containerWorkspaceRoot,
            containerSessionRoot,
            sessionUsers: new Map(),
            referenceCount: 0,
            securitySignature: decodedSecuritySignature,
          };

          await this.ensureContainerUserEnvironment(record.containerId, [containerSessionRoot]);

          const duplicates = containerNames.filter(candidate => candidate !== name).concat(extras);
          if (duplicates.length > 0) {
            await Promise.all(
              duplicates.map(async duplicateName => {
                await this.immediateCleanup(duplicateName);
              })
            );
          }

          console.log(
            `🫙 [PodmanBackend] Adopted existing container ${name} for agent ${agentId} (version ${expectedAgentVersionKey})`
          );
          await this.pruneWarmSessionStubs(agentSessionsRoot, 1);
          return record;
        } catch (inspectError) {
          console.warn(
            `⚠️ [PodmanBackend] Unable to inspect existing container ${name}, scheduling cleanup:`,
            inspectError
          );
          extras.push(name);
        }
      }

      if (extras.length > 0) {
        await Promise.all(
          extras.map(async staleName => {
            await this.immediateCleanup(staleName);
          })
        );
      }
    } catch (error) {
      console.warn(
        `⚠️ [PodmanBackend] Failed to adopt existing container for agent ${agentId}:`,
        error
      );
    }

    return null;
  }

  private async createAgentContainer(
    agentId: string,
    workingDirectory: string,
    securityOptions: ContainerSecurityOptions | undefined,
    agentVersion: string | number | null | undefined,
    securitySignature: string
  ): Promise<AgentContainerRecord> {
    const containerId = `agent-${this.sanitizeForName(agentId)}-${randomUUID().slice(0, 8)}`;

    // Backend availability does not guarantee the custom base image exists.
    // Ensure it lazily here so first launch works even when Podman was already running.
    await this.ensureCustomImage();

    await this.removeExistingContainer(containerId);

    const shared = resolveSharedCliPaths();
    const {
      codexCliDir,
      codexVendorDir,
      claudeCliDir,
      claudeCliPath,
      codexCliPath,
      anthropicDir,
      userDataDir,
    } = shared;

    this.ensureCodexHome();

    const claudeCliBasename = path.basename(claudeCliPath);
    const codexCliBasename = path.basename(codexCliPath);
    const agentSessionsRoot = this.getAgentSessionsRoot(agentId, userDataDir);
    const containerSessionRoot = this.containerSessionRoot;
    const {
      hostWorkspaceRoot: workspaceRoot,
      containerWorkspaceRoot,
      mountWorkspace,
    } = this.determineWorkspaceMount(agentSessionsRoot, workingDirectory);

    try {
      fs.mkdirSync(agentSessionsRoot, { recursive: true });
    } catch (error) {
      console.warn(
        `⚠️ [PodmanBackend] Failed to ensure agent sessions root ${agentSessionsRoot}:`,
        error
      );
    }

    if (anthropicDir) {
      try {
        fs.mkdirSync(anthropicDir, { recursive: true });
      } catch (error) {
        console.warn(
          `⚠️ [PodmanBackend] Failed to ensure Anthropic config directory ${anthropicDir}:`,
          error
        );
      }
    }

    if (mountWorkspace) {
      try {
        fs.mkdirSync(workspaceRoot, { recursive: true });
      } catch (error) {
        console.warn(`⚠️ [PodmanBackend] Failed to ensure workspace root ${workspaceRoot}:`, error);
      }
    }

    const agentLabelValue = this.encodeLabelValue(agentId);
    const workspaceLabelValue = this.encodeLabelValue(workspaceRoot);
    const sessionsLabelValue = this.encodeLabelValue(agentSessionsRoot);
    const agentVersionKey = this.normalizeAgentVersion(agentVersion);
    const agentVersionLabelValue = this.encodeLabelValue(agentVersionKey);

    const resolveApiUrlForContainer = () => {
      // Use AGLIT_API_URL if set, otherwise construct from SERVER_PORT
      const port = process.env.SERVER_PORT || '49117';
      const rawUrl = process.env.AGLIT_API_URL || `http://localhost:${port}`;
      try {
        const parsed = new URL(rawUrl);
        if (['localhost', '127.0.0.1', '0.0.0.0'].includes(parsed.hostname)) {
          parsed.hostname = 'host.containers.internal';
          return parsed.toString();
        }
        return rawUrl;
      } catch {
        return rawUrl;
      }
    };

    const resolvedApiUrl = resolveApiUrlForContainer();

    const podmanCommand: string[] = [
      'podman run -d',
      '--name',
      hostShellQuote(containerId),
      '--memory',
      `${this.containerMemoryLimitMb}m`,
      '--cpus',
      `${this.containerCpuLimit}`,
      '--add-host',
      'host.containers.internal:host-gateway',
      '-e',
      hostShellQuote(`AGLIT_API_URL=${resolvedApiUrl}`),
      '-v',
      buildVolumeFlag(agentSessionsRoot, containerSessionRoot),
      ...(mountWorkspace
        ? ['-v', buildVolumeFlag(workspaceRoot, containerWorkspaceRoot, 'ro')]
        : []),
      '--tmpfs',
      '/tmp:rw,size=50m',
      '-w',
      hostShellQuote(containerSessionRoot),
      '--label',
      hostShellQuote(`${CONTAINER_LABEL_AGENT}=${agentLabelValue}`),
      '--label',
      hostShellQuote(`${CONTAINER_LABEL_CONFIG_VERSION}=${TERMINAL_CONTAINER_CONFIG_VERSION}`),
      '--label',
      hostShellQuote(`${CONTAINER_LABEL_WORKSPACE}=${workspaceLabelValue}`),
      '--label',
      hostShellQuote(`${CONTAINER_LABEL_SESSIONS_ROOT}=${sessionsLabelValue}`),
      '--label',
      hostShellQuote(`${CONTAINER_LABEL_AGENT_VERSION}=${agentVersionLabelValue}`),
      '--label',
      hostShellQuote(
        `${CONTAINER_LABEL_SECURITY_SIGNATURE}=${this.encodeLabelValue(securitySignature)}`
      ),
    ];

    if (anthropicDir && fs.existsSync(anthropicDir)) {
      podmanCommand.push('-v', buildVolumeFlag(anthropicDir, CONTAINER_ANTHROPIC_DIR));
    } else {
      console.warn(
        `⚠️ [PodmanBackend] Skipping Anthropic config mount because host path is missing: ${anthropicDir}`
      );
    }

    const cliMounts: Array<{ hostPath: string; containerPath: string; label: string }> = [
      { hostPath: claudeCliDir, containerPath: '/usr/local/claude-cli', label: 'Claude CLI' },
      { hostPath: codexCliDir, containerPath: '/usr/local/codex-cli', label: 'Codex CLI' },
    ];
    for (const mount of cliMounts) {
      if (mount.hostPath && fs.existsSync(mount.hostPath)) {
        podmanCommand.push('-v', buildVolumeFlag(mount.hostPath, mount.containerPath));
      } else {
        console.warn(
          `⚠️ [PodmanBackend] Skipping ${mount.label} mount because host path is missing: ${mount.hostPath}`
        );
      }
    }

    const networkAccess = securityOptions?.networkAccess ?? 'proxy';
    if (networkAccess === 'host') {
      podmanCommand.push('--network', 'host');
    } else if (networkAccess === 'none') {
      podmanCommand.push('--network', 'none');
    }

    const portMappings = Array.isArray(securityOptions?.portMappings)
      ? securityOptions!.portMappings
      : [];

    // Expand port mappings (handle both specific ports and ranges)
    interface ExpandedPort {
      hostPort: number;
      containerPort: number;
      protocol: 'tcp' | 'udp';
    }

    const expandedPorts: ExpandedPort[] = [];

    for (const mapping of portMappings) {
      // Validate that mapping has either specific ports OR ranges, not both
      const hasSpecificPorts =
        mapping.hostPort !== undefined && mapping.containerPort !== undefined;
      const hasRanges =
        mapping.hostPortRange !== undefined && mapping.containerPortRange !== undefined;

      if (hasSpecificPorts && hasRanges) {
        console.warn(
          '⚠️ [PodmanBackend] Port mapping has both specific ports and ranges - using specific ports only'
        );
      }

      const protocol = (mapping.protocol ?? 'tcp').toLowerCase() === 'udp' ? 'udp' : 'tcp';

      if (hasSpecificPorts) {
        // Single specific port mapping
        const hostPort = Number(mapping.hostPort);
        const containerPort = Number(mapping.containerPort);

        if (Number.isFinite(hostPort) && Number.isFinite(containerPort)) {
          expandedPorts.push({ hostPort, containerPort, protocol });
        }
      } else if (hasRanges) {
        // Port range mapping
        const hostStart = mapping.hostPortRange!.start;
        const hostEnd = mapping.hostPortRange!.end;
        const containerStart = mapping.containerPortRange!.start;
        const containerEnd = mapping.containerPortRange!.end;

        // Validate ranges
        if (hostStart > hostEnd) {
          console.warn(`⚠️ [PodmanBackend] Invalid host port range: ${hostStart}-${hostEnd}`);
          continue;
        }
        if (containerStart > containerEnd) {
          console.warn(
            `⚠️ [PodmanBackend] Invalid container port range: ${containerStart}-${containerEnd}`
          );
          continue;
        }

        const hostCount = hostEnd - hostStart + 1;
        const containerCount = containerEnd - containerStart + 1;

        if (hostCount !== containerCount) {
          console.warn(
            `⚠️ [PodmanBackend] Port range size mismatch: host has ${hostCount} ports, container has ${containerCount} ports`
          );
          continue;
        }

        if (hostCount > 1000) {
          console.warn(
            `⚠️ [PodmanBackend] Large port range detected (${hostCount} ports) - this may impact performance`
          );
        }

        // Expand range into individual port mappings
        for (let i = 0; i < hostCount; i++) {
          expandedPorts.push({
            hostPort: hostStart + i,
            containerPort: containerStart + i,
            protocol,
          });
        }
      }
    }

    // Check port availability and filter out ports that are already in use
    const availablePorts: ExpandedPort[] = [];
    const skippedPorts: Array<{ hostPort: number; containerPort: number; reason: string }> = [];

    for (const port of expandedPorts) {
      const available = await isPortAvailable(port.hostPort);
      if (available) {
        availablePorts.push(port);
      } else {
        skippedPorts.push({
          hostPort: port.hostPort,
          containerPort: port.containerPort,
          reason: 'Port already in use',
        });
      }
    }

    if (expandedPorts.length > 0) {
      console.log(
        `ℹ️ [PodmanBackend] Port allocation: ${availablePorts.length}/${expandedPorts.length} ports available`
      );

      if (skippedPorts.length > 0) {
        const skippedList = skippedPorts
          .slice(0, 5)
          .map(p => p.hostPort)
          .join(', ');
        const remaining = skippedPorts.length > 5 ? ` and ${skippedPorts.length - 5} more` : '';
        console.warn(`⚠️ [PodmanBackend] Skipped ports already in use: ${skippedList}${remaining}`);
      }
    }

    const rangeMapping = portMappings.find(m => m.hostPortRange !== undefined);
    const vendorMount =
      codexVendorDir && fs.existsSync(codexVendorDir)
        ? buildVolumeFlag(codexVendorDir, '/usr/local/vendor', 'ro')
        : null;

    const appendPortFlags = (
      command: string[],
      ports: ExpandedPort[],
      includeRangeEnv: boolean
    ): void => {
      for (const port of ports) {
        const protocolSuffix = port.protocol === 'udp' ? '/udp' : '';
        command.push(
          '-p',
          hostShellQuote(`${port.hostPort}:${port.containerPort}${protocolSuffix}`)
        );
      }

      if (ports.length === 0) {
        return;
      }

      const allocatedPortsStr = ports.map(p => `${p.hostPort}:${p.containerPort}`).join(',');
      command.push('-e', hostShellQuote(`AGLIT_ALLOCATED_PORTS=${allocatedPortsStr}`));

      if (includeRangeEnv && rangeMapping?.hostPortRange) {
        command.push(
          '-e',
          hostShellQuote(`AGLIT_PORT_RANGE_START=${rangeMapping.hostPortRange.start}`)
        );
        command.push(
          '-e',
          hostShellQuote(`AGLIT_PORT_RANGE_END=${rangeMapping.hostPortRange.end}`)
        );
      }
    };

    const buildPodmanRunCommand = (ports: ExpandedPort[], includeRangeEnv: boolean): string[] => {
      const command = [...podmanCommand];
      appendPortFlags(command, ports, includeRangeEnv);

      if (vendorMount) {
        command.push('-v', vendorMount);
      }

      command.push(this.customImage);
      return command;
    };

    const remapHostPorts = async (ports: ExpandedPort[]): Promise<ExpandedPort[] | null> => {
      const takenHostPorts = new Set<number>();
      const remapped: ExpandedPort[] = [];

      for (const port of ports) {
        let assignedHostPort: number | null = null;
        for (let attempt = 0; attempt < 200; attempt += 1) {
          const candidate = 20000 + Math.floor(Math.random() * 40000);
          if (takenHostPorts.has(candidate)) {
            continue;
          }
          if (!(await isPortAvailable(candidate))) {
            continue;
          }

          assignedHostPort = candidate;
          takenHostPorts.add(candidate);
          break;
        }

        if (!assignedHostPort) {
          return null;
        }

        remapped.push({
          hostPort: assignedHostPort,
          containerPort: port.containerPort,
          protocol: port.protocol,
        });
      }

      return remapped;
    };

    let attempts = 0;
    const maxAttempts = 3;
    let selectedPorts = [...availablePorts];
    let includeRangeEnv = true;
    while (true) {
      try {
        const runCommand = buildPodmanRunCommand(selectedPorts, includeRangeEnv);
        await execAsyncHidden(runCommand.join(' '));
        break;
      } catch (error) {
        attempts += 1;
        const message = error instanceof Error ? error.message : String(error);
        const isPortBindFailure = /address already in use|failed to bind port|pasta failed/i.test(
          message
        );

        if (isPortBindFailure && selectedPorts.length > 0 && attempts < maxAttempts) {
          const remappedPorts = await remapHostPorts(selectedPorts);
          if (remappedPorts && remappedPorts.length === selectedPorts.length) {
            selectedPorts = remappedPorts;
            includeRangeEnv = false;
            const preview = remappedPorts
              .slice(0, 5)
              .map(port => `${port.hostPort}:${port.containerPort}`)
              .join(', ');
            const remaining =
              remappedPorts.length > 5 ? ` and ${remappedPorts.length - 5} more` : '';
            console.warn(
              `⚠️ [PodmanBackend] Podman bind conflict detected; retrying with remapped host ports (${preview}${remaining})`
            );
            continue;
          }
          console.warn(
            '⚠️ [PodmanBackend] Podman bind conflict detected but failed to allocate remapped host ports'
          );
        }

        if (!/quota|disk/i.test(message) || attempts >= maxAttempts) {
          throw new Error(`Failed to create Podman container: ${message}`);
        }

        console.warn(
          `⚠️ [PodmanBackend] Container creation failed due to quota limits: ${message}`
        );
        const reclaimed = await this.reclaimContainerDiskSpace();

        if (!reclaimed) {
          console.warn(
            '⚠️ [PodmanBackend] No leftover containers reclaimed, running podman system prune'
          );
          try {
            await execAsyncHidden('podman system prune -f --volumes');
          } catch (pruneError) {
            console.warn('⚠️ [PodmanBackend] podman system prune failed:', pruneError);
          }
        }

        if (!reclaimed && attempts >= maxAttempts) {
          throw new Error(`Failed to create Podman container after cleanup attempts: ${message}`);
        }

        console.log('🧹 [PodmanBackend] Retrying container creation after reclaiming disk space');
      }
    }

    const symlinkCommands = [
      `[ -f /usr/local/claude-cli/${claudeCliBasename} ] && ln -sf /usr/local/claude-cli/${claudeCliBasename} /usr/local/bin/claude`,
      `[ -f /usr/local/codex-cli/${codexCliBasename} ] && ln -sf /usr/local/codex-cli/${codexCliBasename} /usr/local/bin/codex`,
    ].join(' && ');

    try {
      await execAsyncHidden(
        `podman exec ${containerId} /bin/sh -lc ${JSON.stringify(symlinkCommands)}`
      );
      console.log(`🔗 [PodmanBackend] Created CLI symlinks inside container ${containerId}`);
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to create CLI symlinks for ${containerId}:`, error);
    }

    await this.ensureContainerUserEnvironment(containerId, [containerSessionRoot]);

    const record: AgentContainerRecord = {
      agentId,
      agentVersion,
      agentVersionKey,
      containerId,
      runtime: this.name,
      createdAt: new Date(),
      configVersion: TERMINAL_CONTAINER_CONFIG_VERSION,
      hostSessionsRoot: agentSessionsRoot,
      hostWorkspaceRoot: workspaceRoot,
      containerWorkspaceRoot,
      containerSessionRoot,
      sessionUsers: new Map(),
      referenceCount: 0,
      securitySignature,
    };

    record.securitySignature = securitySignature;
    console.log(
      `🫙 [PodmanBackend] Created agent container ${containerId} for ${agentId} (version ${agentVersionKey})`
    );
    await this.pruneWarmSessionStubs(agentSessionsRoot, 1);
    return record;
  }

  private buildSessionUsername(sessionId: string): string {
    const normalized = sessionId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const suffix =
      normalized.slice(-12) || normalized || randomUUID().replace(/-/g, '').slice(0, 12);
    return `session_${suffix}`;
  }

  private async ensureSessionUser(
    container: AgentContainerRecord,
    username: string,
    sessionHome: string
  ): Promise<void> {
    const sandboxRoot = path.posix.join(sessionHome, '.aglit-sandbox');
    const sandboxBin = path.posix.join(sandboxRoot, 'bin');
    const projectSymlink = path.posix.join(sessionHome, 'project');

    const script = [
      'umask 077',
      `mkdir -p ${shellQuote(sessionHome)}`,
      `chmod 700 ${shellQuote(sessionHome)}`,
      `if ! id -u ${username} >/dev/null 2>&1; then adduser -D -g '' -h ${shellQuote(sessionHome)} -s /bin/bash ${shellQuote(username)}; fi`,
      `chown ${shellQuote(username)}:${shellQuote(username)} ${shellQuote(sessionHome)}`,
      `mkdir -p ${shellQuote(sandboxBin)}`,
      `chown -R ${shellQuote(username)}:${shellQuote(username)} ${shellQuote(sandboxRoot)}`,
      `chmod -R 700 ${shellQuote(sandboxRoot)}`,
      `ln -sfn ${shellQuote(sessionHome)} ${shellQuote(projectSymlink)}`,
      `chown -h ${shellQuote(username)}:${shellQuote(username)} ${shellQuote(projectSymlink)} || true`,
      `if command -v setfacl >/dev/null 2>&1; then setfacl -m u:${shellQuote(username)}:rwx ${shellQuote(sessionHome)} && setfacl -m u:${CONTAINER_CLAUDE_USER}:rwx ${shellQuote(sessionHome)} && setfacl -m u:${CONTAINER_CODEX_USER}:rwx ${shellQuote(sessionHome)} && setfacl -m d:u:${shellQuote(username)}:rwx ${shellQuote(sessionHome)} && setfacl -m d:u:${CONTAINER_CLAUDE_USER}:rwx ${shellQuote(sessionHome)} && setfacl -m d:u:${CONTAINER_CODEX_USER}:rwx ${shellQuote(sessionHome)}; fi || true`,
      `if command -v setfacl >/dev/null 2>&1; then setfacl -R -m u:${shellQuote(username)}:rwx ${shellQuote(sandboxRoot)} && setfacl -R -m u:${CONTAINER_CLAUDE_USER}:rwx ${shellQuote(sandboxRoot)} && setfacl -R -m u:${CONTAINER_CODEX_USER}:rwx ${shellQuote(sandboxRoot)} && setfacl -R -m d:u:${shellQuote(username)}:rwx ${shellQuote(sandboxRoot)} && setfacl -R -m d:u:${CONTAINER_CLAUDE_USER}:rwx ${shellQuote(sandboxRoot)} && setfacl -R -m d:u:${CONTAINER_CODEX_USER}:rwx ${shellQuote(sandboxRoot)}; fi || true`,
    ].join(' && ');

    try {
      await execAsyncHidden(
        `podman exec --user 0:0 ${container.containerId} /bin/sh -lc ${JSON.stringify(script)}`
      );
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to prepare session user ${username}:`, error);
      throw error;
    }
  }

  private async prepareSessionContext(
    container: AgentContainerRecord,
    agentId: string,
    sessionId: string,
    workingDirectory: string
  ): Promise<ContainerSession> {
    const hostSessionPath = path.join(container.hostSessionsRoot, sessionId);
    try {
      await fs.promises.mkdir(hostSessionPath, { recursive: true });
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to ensure host session directory: ${error}`);
    }

    const containerSessionPath = path.posix.join(container.containerSessionRoot, sessionId);
    const username = this.buildSessionUsername(sessionId);
    await this.ensureSessionUser(container, username, containerSessionPath);

    const sandboxBinDir = path.posix.join(containerSessionPath, '.aglit-sandbox', 'bin');
    const userContext: ContainerUserContext = {
      username,
      homeDir: containerSessionPath,
      sessionRoot: containerSessionPath,
      sandboxBinDir,
      userSpec: username,
    };

    const sessionContext: ContainerSession = {
      agentId,
      sessionId,
      containerId: container.containerId,
      workingDirectory: containerSessionPath,
      hostWorkingDirectory: workingDirectory,
      isActive: true,
      createdAt: new Date(),
      runtime: container.runtime,
      user: userContext,
      agentVersion: container.agentVersion ?? null,
    };

    container.sessionUsers.set(sessionId, userContext);
    container.referenceCount += 1;
    this.cancelIdleDestroyForRecord(container);

    return sessionContext;
  }

  private isRestricted(securityOptions?: ContainerSecurityOptions): boolean {
    if (!securityOptions?.allowedCommands || securityOptions.allowedCommands.length === 0) {
      return false;
    }
    return !securityOptions.allowedCommands.includes('*');
  }

  private async configureCommandAllowlist(
    containerId: string,
    securityOptions: ContainerSecurityOptions | undefined,
    user: ContainerUserContext
  ): Promise<void> {
    const restricted = this.isRestricted(securityOptions);
    const execWithUser = (userSpec: string, script: string) =>
      execAsyncHidden(
        `podman exec --user ${userSpec} ${containerId} /bin/sh -c ${JSON.stringify(script)}`
      );
    const sandboxPath = user.sandboxBinDir.replace(/'/g, "'\\''");
    const restrictionKey = `${containerId}:${user.username}`;

    if (!restricted) {
      try {
        await execWithUser('0:0', `rm -rf '${sandboxPath}'`);
      } catch (error) {
        console.warn(
          `⚠️ [PodmanBackend] Failed to reset sandbox PATH for ${containerId}: ${error}`
        );
      }
      this.restrictedSessions.delete(restrictionKey);
      return;
    }

    const criticalBins = ['node', 'npm', 'bash'];
    await this.waitForBinaries(containerId, criticalBins);

    const commands = Array.from(
      new Set(
        (securityOptions?.allowedCommands || [])
          .map(cmd => cmd.trim())
          .filter(Boolean)
          .concat('bash', 'node', 'npm') // Only include system binaries, CLIs are in /usr/local/bin
      )
    );

    const commandList = commands.join(' ');
    const populateScript =
      `for cmd in ${commandList}; do ` +
      `path=$(command -v "$cmd" 2>/dev/null); ` +
      `if [ -z "$path" ]; then continue; fi; ` +
      `ln -sf "$path" '${sandboxPath}'/"$cmd"; ` +
      `done; ` +
      `chmod -R 755 '${sandboxPath}' >/dev/null 2>&1 || true`;

    try {
      await execWithUser(
        '0:0',
        `rm -rf '${sandboxPath}' && mkdir -p '${sandboxPath}' && chown ${user.userSpec} '${sandboxPath}'`
      );
      await execWithUser(user.userSpec, populateScript);
      this.restrictedSessions.add(restrictionKey);
      console.log(
        `🛡️ [PodmanBackend] Applied command allowlist to ${containerId}:${user.username}: ${commands.join(', ')}`
      );

      for (const bin of criticalBins) {
        try {
          await this.ensureSandboxSymlink(containerId, bin, user.sandboxBinDir, user);
        } catch (binError) {
          console.error(
            `❌ [PodmanBackend] Failed to ensure ${bin} symlink for ${containerId}:`,
            binError
          );
          throw new Error(`Failed to prepare ${bin} command inside container sandbox`);
        }
      }
    } catch (error) {
      console.error(
        `❌ [PodmanBackend] Failed to configure command allowlist for ${containerId}: ${error}`
      );
      throw new Error('Failed to configure container command allowlist');
    }
  }

  private async reclaimContainerDiskSpace(limit: number = 100): Promise<boolean> {
    try {
      const assigned = new Set(
        Array.from(this.agentContainers.values(), record => record.containerId)
      );
      const { stdout } = await execAsyncHidden(
        'podman ps -a --filter "name=agent-" --format "{{.Names}}|{{.Created}}"'
      );
      const lines = stdout
        ? stdout
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean)
        : [];

      const seen = new Set<string>();
      const parsed = lines
        .map(line => {
          const [name, createdRaw] = line.split('|');
          const trimmedName = (name || '').trim();
          if (!trimmedName || seen.has(trimmedName)) {
            return null;
          }
          seen.add(trimmedName);
          return {
            name: trimmedName,
            createdTs: createdRaw ? Date.parse(createdRaw) : Date.now(),
          };
        })
        .filter(Boolean) as Array<{ name: string; createdTs: number }>;

      if (parsed.length === 0) {
        return false;
      }

      parsed.sort((a, b) => a.createdTs - b.createdTs);

      let removed = 0;
      for (const { name } of parsed) {
        if (assigned.has(name)) {
          continue;
        }
        try {
          await execAsyncHidden(`podman rm -f ${name}`);
          removed += 1;
          console.log(`🧹 [PodmanBackend] Removed leftover container ${name} to reclaim space`);
        } catch (cleanupError) {
          console.warn(`⚠️ [PodmanBackend] Failed to remove container ${name}:`, cleanupError);
        }
        if (removed >= limit) {
          break;
        }
      }

      if (removed < limit && this.agentContainers.size > 0) {
        for (const [agentKey, record] of Array.from(this.agentContainers.entries())) {
          if (removed >= limit) {
            break;
          }
          const { agentId: parsedAgentId, agentVersionKey } = this.parseAgentKey(agentKey);
          try {
            console.warn(
              `⚠️ [PodmanBackend] Reclaiming active container ${record.containerId} (agent ${parsedAgentId} version ${agentVersionKey}) to free space`
            );
            await this.destroyAgentContainer(parsedAgentId, record.agentVersion);
            removed += 1;
          } catch (destroyError) {
            console.warn(
              `⚠️ [PodmanBackend] Failed to destroy active container ${record.containerId}:`,
              destroyError
            );
          }
        }
      }

      if (removed > 0) {
        console.log(`🧹 [PodmanBackend] Reclaimed ${removed} container(s) to free disk space`);
        return true;
      }
    } catch (error) {
      console.warn('⚠️ [PodmanBackend] Failed to reclaim container disk space:', error);
    }

    return false;
  }

  async createSession(
    agentId: string,
    sessionId: string,
    workingDirectory: string,
    securityOptions?: ContainerSecurityOptions,
    _profileId?: string,
    _profileVersion?: number,
    agentVersion?: string | number | null,
    nativeAdmission?: NativeContainerAdmission
  ): Promise<ContainerSession> {
    const startTime = Date.now();
    const verified = await this.verifyCommandAdmission(nativeAdmission, agentId, sessionId, _profileId, workingDirectory, agentVersion);
    securityOptions = { ...securityOptions, ...verified.effectiveSettings };

    try {
      const agentContainer = await this.ensureAgentContainer(
        agentId,
        workingDirectory,
        securityOptions,
        agentVersion
      );
      const containerSession = await this.prepareSessionContext(
        agentContainer,
        agentId,
        sessionId,
        workingDirectory
      );
      if (agentVersion !== undefined) {
        containerSession.agentVersion = agentVersion;
      }

      await this.configureCommandAllowlist(
        agentContainer.containerId,
        securityOptions,
        containerSession.user
      );

      const duration = Date.now() - startTime;
      console.log(
        `⚡ [PodmanBackend] Session ${sessionId} ready in ${duration}ms using container ${containerSession.containerId} (agent ${agentId} version ${this.normalizeAgentVersion(agentVersion)})`
      );
      this.commandSessions.set(containerSession, {
        record: agentContainer, profileId: verified.profileId, policy: verified.policy,
        admission: nativeAdmission!, effectivePolicy: verified.effectivePolicy,
        snapshot: this.commandSessionSnapshot(containerSession),
      });
      this.enforceContainerRetentionLimit().catch(() => {});
      return containerSession;
    } catch (error) {
      console.error(`❌ [PodmanBackend] Failed to create session: ${error}`);
      throw new Error(
        `Failed to create Podman container: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async executeCommand(
    session: ContainerSession,
    command: string,
    options: ContainerCommandOptions = {}
  ): Promise<ContainerExecutionResult> {
    const startTime = Date.now();

    try {
      if (typeof command !== 'string' || !command.trim()) throw new Error('Container command is required');
      const receipt = this.commandSessions.get(session);
      if (!receipt || !session.isActive || session.runtime !== 'podman' ||
          receipt.snapshot !== this.commandSessionSnapshot(session) ||
          !Array.from(this.agentContainers.values()).includes(receipt.record) ||
          receipt.record.containerId !== session.containerId ||
          receipt.record.sessionUsers.get(session.sessionId) !== session.user ||
          this.destroyingContainers.has(session.containerId)) {
        throw new Error('Container command requires a live backend-owned session');
      }
      const current = await this.verifyCommandAdmission(receipt.admission, session.agentId, session.sessionId, receipt.profileId, session.hostWorkingDirectory!, session.agentVersion);
      if (current.policy !== receipt.policy || current.effectivePolicy !== receipt.effectivePolicy) throw new Error('Container terminal profile changed; create a new session');
      const { containerId, user, workingDirectory } = session;
      const restrictionKey = `${containerId}:${user.username}`;
      const restricted = this.restrictedSessions.has(restrictionKey);
      const safeSandboxPath = user.sandboxBinDir.replace(/'/g, "'\\''");
      const pathExport = restricted ? `export PATH='${safeSandboxPath}'` : '';
      const changeDir = workingDirectory ? `cd ${shellQuote(workingDirectory)}` : '';
      const shellSteps = [pathExport, changeDir, command].filter(Boolean).join(' && ');
      // The host receives fixed argv; user shell syntax is interpreted only inside
      // the already managed container. Never use this capability for host commands.
      const executable = resolvePodmanExecutable();
      if (options.abortSignal?.aborted) throw new Error('Container execution was cancelled before startup');
      const timeoutMs = options.timeoutMs ?? 120000;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Container timeout must be positive and finite');
      await this.verifyContainerExecCleanup(executable, session);
      if (options.abortSignal?.aborted) throw new Error('Container execution was cancelled before user command');
      const token = randomUUID();
      const prepared = await getCodexNativeIoService().exec(
        [executable, 'exec', '--user', user.userSpec, containerId, '/bin/sh', '-c',
          `umask 077; /bin/busybox mkdir ${shellQuote(`/tmp/aglit-exec-${token}`)}`],
        { cwd: process.cwd(), externalSandbox: true, networkAccess: true, timeoutMs: 10000, outputBytesCap: 4096 }
      );
      if (prepared.exitCode !== 0) throw new Error('Container execution control directory unavailable');
      let result;
      let commandDispatched = false;
      try {
        if (options.abortSignal?.aborted) throw new Error('Container execution was cancelled before user command');
        const refreshed = await this.verifyCommandAdmission(receipt.admission, session.agentId, session.sessionId, receipt.profileId, session.hostWorkingDirectory!, session.agentVersion);
        if (refreshed.policy !== receipt.policy || refreshed.effectivePolicy !== receipt.effectivePolicy) throw new Error('Container terminal profile changed during startup');
        commandDispatched = true;
        result = await getCodexNativeIoService().exec(
          [executable, 'exec', '--user', user.userSpec, containerId, '/bin/sh', '-c', this.containerExecSupervisor(token, shellSteps, timeoutMs)],
          { timeoutMs: timeoutMs + 10000, abortSignal: options.abortSignal,
            onOutput: options.onOutput, outputBytesCap: options.outputBytesCap,
            cwd: process.cwd(), externalSandbox: true, networkAccess: true }
        );
      } finally {
        // A killed Podman client does not stop container children. Cleanup uses
        // the per-call group token, never a shared container/session kill.
        // A cancellation marker must survive an indeterminate native startup:
        // deleting it here could permit a late worker. The supervisor removes
        // its own directory after observing cancellation or completing cleanup.
        const cleanup = await getCodexNativeIoService().exec(
          [executable, 'exec', '--user', user.userSpec, containerId, '/bin/sh', '-c', this.containerExecCleanupScript(token)],
          { cwd: process.cwd(), externalSandbox: true, networkAccess: true, timeoutMs: 10000, outputBytesCap: 4096 }
        );
        if (cleanup.exitCode !== 0) throw new Error('Owned container execution cleanup failed');
        if (!commandDispatched) {
          // No worker was submitted, so there is no late startup to protect.
          const removed = await getCodexNativeIoService().exec(
            [executable, 'exec', '--user', user.userSpec, containerId, '/bin/sh', '-c',
              `/bin/busybox rm -rf ${shellQuote(`/tmp/aglit-exec-${token}`)}`],
            { cwd: process.cwd(), externalSandbox: true, networkAccess: true, timeoutMs: 10000, outputBytesCap: 4096 }
          );
          if (removed.exitCode !== 0) throw new Error('Unused container execution directory cleanup failed');
        }
      }
      const duration = Date.now() - startTime;

      return {
        output: result.stdout || '',
        error: result.stderr,
        exitCode: result.exitCode,
        outputTruncated: result.outputTruncated,
        outputDeliveryFailed: result.outputDeliveryFailed,
        duration,
      };
    } catch (error: any) {
      const duration = Date.now() - startTime;
      const stderr = error?.stderr || error?.message || String(error);
      const code = typeof error?.code === 'number' ? error.code : 1;

      return {
        output: error?.stdout || '',
        error: stderr,
        exitCode: code,
        duration,
      };
    }
  }

  async destroySession(
    agentId: string,
    sessionId: string,
    agentVersion?: string | number | null
  ): Promise<void> {
    const primaryKey = this.buildAgentKey(agentId, agentVersion);
    let record = this.agentContainers.get(primaryKey);
    let resolvedKey = primaryKey;
    if (!record && agentVersion !== undefined && agentVersion !== null) {
      const fallbackKey = this.buildAgentKey(agentId, null);
      record = this.agentContainers.get(fallbackKey);
      resolvedKey = fallbackKey;
    }
    // Defensive fallback: if version-based lookup misses (for example stale/missing
    // version metadata on a terminal session), locate the owning record by session id.
    if (!record) {
      for (const [key, candidate] of this.agentContainers.entries()) {
        if (candidate.agentId !== agentId) {
          continue;
        }
        if (!candidate.sessionUsers.has(sessionId)) {
          continue;
        }
        record = candidate;
        resolvedKey = key;
        break;
      }
    }
    if (!record) {
      return;
    }

    const user = record.sessionUsers.get(sessionId);
    if (user) {
      const restrictionKey = `${record.containerId}:${user.username}`;
      this.restrictedSessions.delete(restrictionKey);
      record.sessionUsers.delete(sessionId);
    }

    // Keep the counter derived from authoritative session ownership to avoid
    // stale/inflated reference counts preventing idle teardown.
    record.referenceCount = record.sessionUsers.size;

    if (record.referenceCount === 0) {
      console.log(
        `🫙 [PodmanBackend] Session ${sessionId} released; destroying idle container ${record.containerId} for agent ${record.agentId} (version ${record.agentVersionKey})`
      );
      this.clearIdleDestroyTimer(resolvedKey);
      await this.immediateCleanup(record.containerId);
      for (const [key, candidate] of this.agentContainers.entries()) {
        if (candidate.containerId === record.containerId) {
          this.clearIdleDestroyTimer(key);
          this.agentContainers.delete(key);
        }
      }
    } else {
      this.cancelIdleDestroyForRecord(record);
    }
  }

  async destroyAgentContainer(
    agentId: string,
    agentVersion?: string | number | null
  ): Promise<void> {
    const primaryKey = this.buildAgentKey(agentId, agentVersion);
    let record = this.agentContainers.get(primaryKey);
    let keyToDelete = primaryKey;
    if (!record && agentVersion !== undefined && agentVersion !== null) {
      const fallbackKey = this.buildAgentKey(agentId, null);
      record = this.agentContainers.get(fallbackKey);
      keyToDelete = fallbackKey;
    }
    if (!record) {
      return;
    }

    this.clearIdleDestroyTimer(keyToDelete);
    console.log(
      `🗑️ [PodmanBackend] Cleaning up container ${record.containerId} for agent ${agentId} (version ${record.agentVersionKey})`
    );
    await this.immediateCleanup(record.containerId);
    for (const user of record.sessionUsers.values()) {
      const restrictionKey = `${record.containerId}:${user.username}`;
      this.restrictedSessions.delete(restrictionKey);
    }
    this.agentContainers.delete(keyToDelete);
  }

  async destroyContainerById(containerId: string): Promise<void> {
    await this.immediateCleanup(containerId);
    for (const [key, record] of this.agentContainers.entries()) {
      if (record.containerId !== containerId) {
        continue;
      }
      this.clearIdleDestroyTimer(key);
      this.agentContainers.delete(key);
    }
  }

  retainAgentContainer(agentId: string, agentVersion?: string | number | null): void {
    const key = this.buildAgentKey(agentId, agentVersion);
    const record = this.agentContainers.get(key);
    if (!record) {
      return;
    }
    this.cancelIdleDestroyForRecord(record);
    record.referenceCount += 1;
  }

  async releaseAgentContainer(
    agentId: string,
    agentVersion?: string | number | null
  ): Promise<void> {
    const key = this.buildAgentKey(agentId, agentVersion);
    const record = this.agentContainers.get(key);
    if (!record) {
      return;
    }

    record.referenceCount = Math.max(0, record.referenceCount - 1);
    if (record.referenceCount === 0) {
      console.log(
        `🫙 [PodmanBackend] Agent container ${record.containerId} retained idle for ${agentId} (version ${record.agentVersionKey})`
      );
      this.scheduleIdleDestroy(record);
    } else {
      this.cancelIdleDestroyForRecord(record);
    }
  }

  /**
   * Immediately cleanup a container
   */
  private async immediateCleanup(containerId: string): Promise<boolean> {
    if (this.destroyingContainers.has(containerId)) {
      return false;
    }
    this.destroyingContainers.add(containerId);
    let cleaned = false;
    try {
      await this.execIgnoringMissing(`podman stop ${containerId}`);
      await this.execIgnoringMissing(`podman rm ${containerId}`);
      console.log(`🗑️ [PodmanBackend] Destroyed container: ${containerId}`);
      cleaned = true;
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to cleanup container ${containerId}:`, error);
    } finally {
      this.destroyingContainers.delete(containerId);
    }
    return cleaned;
  }

  private async execIgnoringMissing(command: string): Promise<void> {
    try {
      await execAsyncHidden(command);
    } catch (error) {
      if (!this.isMissingContainerError(error)) {
        throw error;
      }
    }
  }

  private isMissingContainerError(error: unknown): boolean {
    if (!error) {
      return false;
    }
    const message =
      (error instanceof Error ? error.message : String(error)) +
      ((error as any)?.stderr ? ` ${(error as any).stderr}` : '');
    return (
      message.includes('no such container') || message.includes('no container with ID or name')
    );
  }

  private async enforceContainerRetentionLimit(): Promise<void> {
    // Retention enforcement temporarily disabled to avoid thrashing warm containers.
    return;
  }

  async cleanupAllSessions(): Promise<void> {
    this.stopIdleReconcileLoop();
    try {
      const { stdout } = await execAsyncHidden(
        'podman ps -a --filter "name=agent-" --format "{{.Names}}"'
      );
      const containerNames = stdout.trim().split('\n').filter(Boolean);

      if (containerNames.length > 0 && containerNames.length <= this.cleanupThreshold) {
        console.log(
          `🫙 [PodmanBackend] Skipping cleanup; ${containerNames.length} container(s) active (threshold ${this.cleanupThreshold})`
        );
        return;
      }

      await Promise.all(
        containerNames.map(async name => {
          await this.immediateCleanup(name);
        })
      );

      for (const timer of this.idleDestroyTimers.values()) {
        clearTimeout(timer);
      }
      this.idleDestroyTimers.clear();
      this.agentContainers.clear();
      this.restrictedSessions.clear();

      console.log(
        `🫙 [PodmanBackend] Cleaned up ${containerNames.length} containers and cleared pool`
      );
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to cleanup all sessions:`, error);
    }
  }
}

/**
 * Docker backend implementation
 * Provides container isolation using Docker Desktop / Docker Engine
 */
// DockerContainerBackend moved to docker-container-backend.ts (disabled)

export class ContainerBackendManager {
  private readonly disabled =
    String(process.env.AGLIT_DISABLE_CONTAINER_BACKEND || '').trim() === '1';

  private readonly backends: Record<ContainerRuntime, ContainerBackend | undefined> = {
    podman: new PodmanContainerBackend(),
    docker: undefined,
  };

  private readonly readyBackends = new Map<ContainerRuntime, ContainerBackend>();
  private readonly availabilityPromises = new Map<ContainerRuntime, Promise<ContainerBackend>>();
  private emojiFor(_runtime: ContainerRuntime): string {
    return '🫙';
  }

  private buildPreferenceOrder(preferred?: ContainerRuntime): ContainerRuntime[] {
    if (this.disabled) {
      return [];
    }

    const order: ContainerRuntime[] = [];
    const pushUnique = (runtime: ContainerRuntime | undefined) => {
      if (!runtime) {
        return;
      }
      if (!this.backends[runtime]) {
        return;
      }
      if (!order.includes(runtime)) {
        order.push(runtime);
      }
    };

    pushUnique(preferred);

    const envPreference = (process.env.AGLIT_CONTAINER_RUNTIME || '').toLowerCase();
    if (envPreference === 'podman') {
      pushUnique(envPreference as ContainerRuntime);
    }

    pushUnique('podman');

    return order;
  }

  private async tryEnsureBackend(runtime: ContainerRuntime): Promise<ContainerBackend> {
    const backend = this.backends[runtime];
    if (!backend) {
      throw new Error(`Container runtime "${runtime}" is disabled.`);
    }
    const emoji = this.emojiFor(runtime);

    if (await backend.isAvailable()) {
      this.readyBackends.set(runtime, backend);
      console.log(`${emoji} [ContainerBackendManager] ${runtime} backend is available.`);
      return backend;
    }

    if (backend.start) {
      await backend.start();
    }

    const timeoutMs = 60000;
    const pollInterval = 3000;
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      if (await backend.isAvailable()) {
        this.readyBackends.set(runtime, backend);
        console.log(`${emoji} [ContainerBackendManager] ${runtime} backend became available.`);
        return backend;
      }
      console.log(`${emoji} [ContainerBackendManager] Waiting for ${runtime} service to start…`);
      await sleep(pollInterval);
    }

    const runtimeName = runtime === 'podman' ? 'Podman service' : 'Docker daemon';
    throw new Error(`${runtimeName} is not running. Please start it and try again.`);
  }

  private async ensureBackend(runtime: ContainerRuntime): Promise<ContainerBackend> {
    const existing = this.readyBackends.get(runtime);
    if (existing && (await existing.isAvailable())) {
      return existing;
    }

    if (!this.availabilityPromises.has(runtime)) {
      const promise = this.tryEnsureBackend(runtime).finally(() => {
        this.availabilityPromises.delete(runtime);
      });
      this.availabilityPromises.set(runtime, promise);
    }

    return this.availabilityPromises.get(runtime)!;
  }

  async getBackend(preferred?: ContainerRuntime): Promise<ContainerBackend> {
    let lastError: unknown = null;
    for (const runtime of this.buildPreferenceOrder(preferred)) {
      try {
        return await this.ensureBackend(runtime);
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError ?? new Error('No container runtime is available.');
  }

  getBackendSync(runtime: ContainerRuntime): ContainerBackend | null {
    if (this.disabled) {
      return null;
    }

    const backend = this.readyBackends.get(runtime);
    if (backend) {
      return backend;
    }
    return null;
  }

  async cleanup(): Promise<void> {
    if (this.disabled) {
      return;
    }

    await Promise.all(
      Object.values(this.backends).map(async backend => {
        try {
          await backend?.cleanupAllSessions();
        } catch (error) {
          console.warn(
            `${backend?.name ? this.emojiFor(backend?.name) : ''} [ContainerBackendManager] Cleanup failed for ${backend?.name}:`,
            error
          );
        }
      })
    );
  }
}
