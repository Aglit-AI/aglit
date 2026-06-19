import { spawn } from 'child_process';
import os from 'os';
import path from 'path';
import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';
import { enumerateWindows, listRunningApplications } from '../core/window';
import { listPackageReferences } from './workspace-service';

type RuntimeStartScript = {
  id?: string;
  displayName?: string;
  command?: string;
  macCommand?: string;
  windowsCommand?: string;
  linuxCommand?: string;
  cwd?: string;
  macCwd?: string;
  windowsCwd?: string;
  linuxCwd?: string;
  runPolicy?: string;
  ptyId?: string;
  processId?: string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  macHealthCheckCommand?: string;
  windowsHealthCheckCommand?: string;
  linuxHealthCheckCommand?: string;
};

type HeartbeatTarget = {
  workspaceId: string;
  workspaceName: string;
  streamId: string;
  streamName: string;
  ptyId?: string;
  processId?: string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  url?: string;
  appId?: string;
  command: string;
  cwd?: string;
  runPolicy?: string;
  intervalMs: number;
};

const getPlatformCommand = (script: RuntimeStartScript | null): string | undefined => {
  if (!script) {
    return undefined;
  }
  if (process.platform === 'darwin') {
    return script.macCommand ?? script.command;
  }
  if (process.platform === 'win32') {
    return script.windowsCommand ?? script.command;
  }
  return script.linuxCommand ?? script.command;
};

const getPlatformHealthCheckCommand = (
  scriptOrStream: RuntimeStartScript | Record<string, unknown> | null
): string | undefined => {
  if (!scriptOrStream) {
    return undefined;
  }
  const getString = (key: string): string | undefined => {
    const value = (scriptOrStream as Record<string, unknown>)[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  };
  if (process.platform === 'darwin') {
    return getString('macHealthCheckCommand') ?? getString('healthCheckCommand');
  }
  if (process.platform === 'win32') {
    return getString('windowsHealthCheckCommand') ?? getString('healthCheckCommand');
  }
  return getString('linuxHealthCheckCommand') ?? getString('healthCheckCommand');
};

const getPlatformCwd = (script: RuntimeStartScript | null): string | undefined => {
  if (!script) {
    return undefined;
  }
  if (process.platform === 'darwin') {
    return script.macCwd ?? script.cwd;
  }
  if (process.platform === 'win32') {
    return script.windowsCwd ?? script.cwd;
  }
  return script.linuxCwd ?? script.cwd;
};

const DEFAULT_INTERVAL_MS = 120000;
const MIN_INTERVAL_MS = 30000;
const START_COOLDOWN_MS = 120000;
const HEALTH_TIMEOUT_MS = 5000;
const HEALTH_COMMAND_TIMEOUT_MS = 10000;

const isPublicApiDevTarget = (
  target: Pick<HeartbeatTarget, 'processId' | 'ptyId' | 'command'>
): boolean => {
  const fields = [target.processId, target.ptyId, target.command].filter(
    (value): value is string => typeof value === 'string'
  );
  return fields.some(value => {
    const normalized = value.toLowerCase();
    return (
      normalized.includes('aglit-public-api-dev') ||
      normalized.includes('@aglit-ai/public-api') ||
      normalized.includes('packages/public-api')
    );
  });
};

const isMobileDevTarget = (
  target: Pick<HeartbeatTarget, 'processId' | 'ptyId' | 'command' | 'appId'>
): boolean => {
  const fields = [target.processId, target.ptyId, target.command, target.appId].filter(
    (value): value is string => typeof value === 'string'
  );
  return fields.some(value => {
    const normalized = value.toLowerCase();
    return (
      normalized.includes('aglit-mobile-dev') ||
      normalized.includes('@aglit-ai/mobile-app') ||
      normalized.includes('com.apple.iphonesimulator') ||
      normalized.includes('ios-simulator')
    );
  });
};

const shouldAutoStartTarget = (target: HeartbeatTarget): boolean => {
  const explicitlyEnsureRunning = target.runPolicy === 'ensure-running';
  if (
    !explicitlyEnsureRunning &&
    isPublicApiDevTarget(target) &&
    process.env.AGLIT_DEV_WITH_PUBLIC_API !== '1'
  ) {
    return false;
  }
  if (
    !explicitlyEnsureRunning &&
    isMobileDevTarget(target) &&
    process.env.AGLIT_DEV_WITH_MOBILE !== '1'
  ) {
    return false;
  }
  return true;
};

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toStringValue = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toPositiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

const expandCwd = (cwd: string | undefined): string | undefined => {
  if (!cwd) {
    return undefined;
  }
  if (process.platform === 'win32') {
    return cwd.replace(/%USERPROFILE%/gi, os.homedir());
  }
  if (cwd === '~') {
    return os.homedir();
  }
  if (cwd.startsWith('~/')) {
    return path.join(os.homedir(), cwd.slice(2));
  }
  return cwd;
};

@singleton()
export class WorkspaceStartStreamHeartbeatService {
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly lastStartedAtByKey = new Map<string, number>();
  private readonly lastCheckedAtByKey = new Map<string, number>();

  constructor(
    @inject('StorageManager')
    private readonly storageManager: FileStorageManager
  ) {}

  start(): void {
    if (this.intervalHandle) {
      return;
    }
    void this.tick();
    this.intervalHandle = setInterval(() => {
      void this.tick();
    }, MIN_INTERVAL_MS);
    this.intervalHandle.unref?.();
  }

  stop(): void {
    if (!this.intervalHandle) {
      return;
    }
    clearInterval(this.intervalHandle);
    this.intervalHandle = null;
  }

  private async tick(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const targets = await this.loadTargets();
      const now = Date.now();
      for (const target of targets) {
        const key = `${target.workspaceId}:${target.processId ?? target.streamId}`;
        const lastCheckedAt = this.lastCheckedAtByKey.get(key) ?? 0;
        if (now - lastCheckedAt < target.intervalMs) {
          continue;
        }
        this.lastCheckedAtByKey.set(key, now);
        if (await this.checkTargetHealth(target)) {
          continue;
        }
        const lastStartedAt = this.lastStartedAtByKey.get(key) ?? 0;
        if (now - lastStartedAt < START_COOLDOWN_MS) {
          continue;
        }
        this.lastStartedAtByKey.set(key, now);
        this.runStartScript(target);
      }
    } catch (error) {
      console.warn('[WorkspaceStartStreamHeartbeat] Heartbeat failed:', error);
    } finally {
      this.running = false;
    }
  }

  private async loadTargets(): Promise<HeartbeatTarget[]> {
    const references = await listPackageReferences(this.storageManager);
    const targets: HeartbeatTarget[] = [];
    const targetsByProcessKey = new Map<string, HeartbeatTarget>();
    for (const reference of references) {
      const runtimeConfig = toRecord(reference.runtimeConfig);
      const startStreams = Array.isArray(runtimeConfig?.startStreams)
        ? runtimeConfig.startStreams
        : [];
      if (startStreams.length === 0) {
        continue;
      }

      const startScripts = new Map<string, RuntimeStartScript>();
      for (const rawScript of Array.isArray(runtimeConfig?.startScripts)
        ? runtimeConfig.startScripts
        : []) {
        const scriptRecord = toRecord(rawScript);
        const id = toStringValue(scriptRecord?.id);
        if (!id) {
          continue;
        }
        startScripts.set(id, {
          id,
          displayName: toStringValue(scriptRecord?.displayName),
          command: toStringValue(scriptRecord?.command),
          macCommand: toStringValue(scriptRecord?.macCommand),
          windowsCommand: toStringValue(scriptRecord?.windowsCommand),
          linuxCommand: toStringValue(scriptRecord?.linuxCommand),
          cwd: toStringValue(scriptRecord?.cwd),
          macCwd: toStringValue(scriptRecord?.macCwd),
          windowsCwd: toStringValue(scriptRecord?.windowsCwd),
          linuxCwd: toStringValue(scriptRecord?.linuxCwd),
          runPolicy: toStringValue(scriptRecord?.runPolicy),
          ptyId: toStringValue(scriptRecord?.ptyId),
          processId: toStringValue(scriptRecord?.processId),
          healthCheckUrl: toStringValue(scriptRecord?.healthCheckUrl),
          healthCheckCommand: toStringValue(scriptRecord?.healthCheckCommand),
          macHealthCheckCommand: toStringValue(scriptRecord?.macHealthCheckCommand),
          windowsHealthCheckCommand: toStringValue(scriptRecord?.windowsHealthCheckCommand),
          linuxHealthCheckCommand: toStringValue(scriptRecord?.linuxHealthCheckCommand),
        });
      }

      for (const rawStream of startStreams) {
        const streamRecord = toRecord(rawStream);
        const streamId = toStringValue(streamRecord?.id);
        if (!streamId) {
          continue;
        }
        const startScript = this.resolveStartScript(streamRecord, startScripts);
        const runPolicy =
          toStringValue(streamRecord?.runPolicy) ?? toStringValue(startScript?.runPolicy);
        if (runPolicy === 'manual') {
          continue;
        }
        const command = getPlatformCommand(startScript);
        const healthCheckUrl =
          toStringValue(streamRecord?.healthCheckUrl) ?? toStringValue(startScript?.healthCheckUrl);
        const healthCheckCommand =
          getPlatformHealthCheckCommand(streamRecord) ?? getPlatformHealthCheckCommand(startScript);
        const url = toStringValue(streamRecord?.url);
        const appId = toStringValue(streamRecord?.appId);
        if (!command || (!healthCheckUrl && !healthCheckCommand && !url && !appId)) {
          continue;
        }
        const cwd = expandCwd(toStringValue(streamRecord?.cwd) ?? getPlatformCwd(startScript));
        const ptyId = toStringValue(streamRecord?.ptyId) ?? toStringValue(startScript?.ptyId);
        const processId =
          toStringValue(streamRecord?.processId) ??
          toStringValue(streamRecord?.sourceProcessId) ??
          toStringValue(startScript?.processId) ??
          toStringValue(startScript?.id);
        const target: HeartbeatTarget = {
          workspaceId: reference.id,
          workspaceName: reference.displayName ?? reference.slug ?? reference.id,
          streamId,
          streamName: toStringValue(streamRecord?.displayName) ?? streamId,
          command,
          ...(cwd ? { cwd } : {}),
          ...(runPolicy ? { runPolicy } : {}),
          ...(ptyId ? { ptyId } : {}),
          ...(processId ? { processId } : {}),
          ...(healthCheckUrl ? { healthCheckUrl } : {}),
          ...(healthCheckCommand ? { healthCheckCommand } : {}),
          ...(url ? { url } : {}),
          ...(appId ? { appId } : {}),
          intervalMs: Math.max(
            MIN_INTERVAL_MS,
            toPositiveNumber(streamRecord?.heartbeatIntervalMs) ?? DEFAULT_INTERVAL_MS
          ),
        };
        if (!shouldAutoStartTarget(target)) {
          continue;
        }
        const processKey = [
          target.workspaceId,
          target.processId ?? target.ptyId ?? target.streamId,
          target.command,
          target.cwd ?? '',
        ].join(':');
        const existingTarget = targetsByProcessKey.get(processKey);
        if (!existingTarget) {
          targetsByProcessKey.set(processKey, target);
          continue;
        }
        targetsByProcessKey.set(processKey, {
          ...existingTarget,
          healthCheckUrl: existingTarget.healthCheckUrl ?? target.healthCheckUrl,
          healthCheckCommand: existingTarget.healthCheckCommand ?? target.healthCheckCommand,
          url: existingTarget.url ?? target.url,
          appId: existingTarget.appId ?? target.appId,
          intervalMs: Math.min(existingTarget.intervalMs, target.intervalMs),
        });
      }
    }
    targets.push(...targetsByProcessKey.values());
    return targets;
  }

  private resolveStartScript(
    streamRecord: Record<string, unknown> | null,
    startScripts: Map<string, RuntimeStartScript>
  ): RuntimeStartScript | null {
    const inline = streamRecord?.startScript;
    if (typeof inline === 'string') {
      return { command: inline };
    }
    const inlineRecord = toRecord(inline);
    if (inlineRecord) {
      return {
        id: toStringValue(inlineRecord.id),
        displayName: toStringValue(inlineRecord.displayName),
        command: toStringValue(inlineRecord.command),
        macCommand: toStringValue(inlineRecord.macCommand),
        windowsCommand: toStringValue(inlineRecord.windowsCommand),
        linuxCommand: toStringValue(inlineRecord.linuxCommand),
        cwd: toStringValue(inlineRecord.cwd),
        macCwd: toStringValue(inlineRecord.macCwd),
        windowsCwd: toStringValue(inlineRecord.windowsCwd),
        linuxCwd: toStringValue(inlineRecord.linuxCwd),
        runPolicy: toStringValue(inlineRecord.runPolicy),
        ptyId: toStringValue(inlineRecord.ptyId),
        processId: toStringValue(inlineRecord.processId),
        healthCheckUrl: toStringValue(inlineRecord.healthCheckUrl),
        healthCheckCommand: toStringValue(inlineRecord.healthCheckCommand),
        macHealthCheckCommand: toStringValue(inlineRecord.macHealthCheckCommand),
        windowsHealthCheckCommand: toStringValue(inlineRecord.windowsHealthCheckCommand),
        linuxHealthCheckCommand: toStringValue(inlineRecord.linuxHealthCheckCommand),
      };
    }
    const startScriptId = toStringValue(streamRecord?.startScriptId);
    return startScriptId ? (startScripts.get(startScriptId) ?? null) : null;
  }

  private async checkTargetHealth(target: HeartbeatTarget): Promise<boolean> {
    if (target.healthCheckUrl && (await this.checkHttpHealth(target.healthCheckUrl, 'strict'))) {
      return true;
    }
    if (target.healthCheckCommand && (await this.checkCommandHealth(target))) {
      return true;
    }
    if (target.url && (await this.checkHttpHealth(target.url, 'reachable'))) {
      return true;
    }
    if (target.appId && (await this.checkAppHealth(target.appId))) {
      return true;
    }
    return false;
  }

  private async checkHttpHealth(url: string, mode: 'strict' | 'reachable'): Promise<boolean> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
      });
      return mode === 'strict' ? response.ok : response.status >= 200 && response.status < 500;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async checkCommandHealth(target: HeartbeatTarget): Promise<boolean> {
    if (!target.healthCheckCommand) {
      return false;
    }
    return new Promise(resolve => {
      const child = spawn(target.healthCheckCommand as string, {
        cwd: target.cwd,
        shell: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      const timeout = setTimeout(() => {
        child.kill();
        resolve(false);
      }, HEALTH_COMMAND_TIMEOUT_MS);
      child.on('error', () => {
        clearTimeout(timeout);
        resolve(false);
      });
      child.on('exit', code => {
        clearTimeout(timeout);
        resolve(code === 0);
      });
    });
  }

  private async checkAppHealth(appId: string): Promise<boolean> {
    const normalizedAppId = appId.trim().toLowerCase();
    if (!normalizedAppId) {
      return false;
    }

    try {
      const applications = await listRunningApplications();
      if (
        applications.some(app => {
          const candidateId = app.appId?.trim().toLowerCase();
          const candidateName = app.name?.trim().toLowerCase();
          return candidateId === normalizedAppId || candidateName === normalizedAppId;
        })
      ) {
        return true;
      }
    } catch (error) {
      console.warn('[WorkspaceStartStreamHeartbeat] Running app check failed:', {
        appId,
        error,
      });
    }

    try {
      const windows = await enumerateWindows({ appId, includeOffScreen: true });
      return windows.length > 0;
    } catch (error) {
      console.warn('[WorkspaceStartStreamHeartbeat] Window app check failed:', {
        appId,
        error,
      });
      return false;
    }
  }

  private runStartScript(target: HeartbeatTarget): void {
    console.warn('[WorkspaceStartStreamHeartbeat] Starting stream dependency', {
      workspaceId: target.workspaceId,
      workspaceName: target.workspaceName,
      streamId: target.streamId,
      streamName: target.streamName,
      ptyId: target.ptyId,
      processId: target.processId,
      healthCheckUrl: target.healthCheckUrl,
      healthCheckCommand: target.healthCheckCommand,
      url: target.url,
      appId: target.appId,
      command: target.command,
      cwd: target.cwd,
      runPolicy: target.runPolicy,
    });
    const child = spawn(target.command, {
      cwd: target.cwd,
      detached: true,
      shell: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  }
}
