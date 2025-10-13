import crypto from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { inject, singleton, container } from 'tsyringe';

import {
  containerPrewarmConfig,
  getWarmCountForAgent,
  isContainerPrewarmEnabled,
} from '../../config/container-prewarm-config';
import { resolveSharedCliPaths } from './container-paths';
import { ContainerBackendManager, ContainerRuntime, ContainerSession } from './container-service';
import { ProviderInvocationService } from '../provider/provider-invocation-service';
import { SessionManager } from './session-manager';

interface WarmSessionRecord {
  sessionId: string;
  agentId: string;
  provider: 'claude' | 'codex';
  model: string | null;
  container: ContainerSession;
  workingDirectory: string;
  createdAt: number;
  expiresAt: number;
  runtime: ContainerRuntime;
  reserved: boolean;
}

@singleton()
export class WarmSessionManager {
  private readonly pools = new Map<string, WarmSessionRecord[]>();
  private readonly reservations = new Map<string, WarmSessionRecord>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly ensuring = new Map<string, Promise<void>>();
  private readonly lastCleanup = new Map<string, number>();
  private totalWarmSessions = 0;
  private readonly enabled: boolean;
  private readonly initializePromise: Promise<void>;
  private readonly cleanupIntervalMs = 60_000;
  private providerInvocationService: ProviderInvocationService | null = null;

  constructor(
    @inject('SessionManager') private readonly sessionManager: SessionManager,
    @inject('ContainerBackendManager') private readonly containerManager: ContainerBackendManager
  ) {
    this.enabled = isContainerPrewarmEnabled();
    this.initializePromise = this.initialize();
  }

  async prewarmAgents(agentIds: string[]): Promise<void> {
    if (!this.enabled) {
      return;
    }

    await this.initializePromise;

    await Promise.all(
      agentIds.map(async agentId => {
        try {
          await this.ensureWarmSessions(agentId);
        } catch (error) {
          console.warn(`⚠️ [WarmSessionManager] Failed to prewarm agent ${agentId}:`, error);
        }
      })
    );
  }

  private async initialize(): Promise<void> {
    if (!this.enabled) {
      return;
    }

    await Promise.all(
      containerPrewarmConfig.defaultAgents.map(async agentId => {
        await this.ensureWarmSessions(agentId);
        this.lastCleanup.set(agentId, Date.now());
        void this.cleanupUnusedWarmSessions(agentId).catch(error => {
          console.warn(`⚠️ [WarmSessionManager] Deferred cleanup failed for ${agentId}:`, error);
        });
      })
    );
  }

  async reserveWarmSession(
    agentId: string,
    provider: 'claude' | 'codex',
    model: string | null
  ): Promise<WarmSessionRecord | null> {
    if (!this.enabled) {
      return null;
    }

    await this.initializePromise;
    await this.ensureWarmSessions(agentId);

    const pool = this.pools.get(agentId);
    if (!pool || pool.length === 0) {
      console.log(
        `🥶 [WarmSessionManager] No warm sessions available for ${agentId}. Pool size: ${pool?.length ?? 0}`
      );
      return null;
    }

    const record = pool.shift()!;
    const normalizedModel =
      typeof model === 'string' && model.trim().length > 0 ? model.trim() : null;

    record.provider = provider;
    record.model = normalizedModel;
    record.reserved = true;

    const sessionConfigPath = path.join(record.workingDirectory, 'session-config.json');
    const updatedAtIso = new Date().toISOString();
    let createdAtIso = new Date(record.createdAt).toISOString();

    try {
      const rawConfig = await fs.readFile(sessionConfigPath, 'utf-8');
      const parsed = JSON.parse(rawConfig) as { createdAt?: string };
      if (typeof parsed.createdAt === 'string' && parsed.createdAt.trim().length > 0) {
        createdAtIso = parsed.createdAt;
      }
    } catch (configReadError) {
      const error = configReadError as NodeJS.ErrnoException;
      if (error?.code !== 'ENOENT') {
        console.warn(
          '⚠️ [WarmSessionManager] Failed to read reserved warm session config, regenerating:',
          error
        );
      }
    }

    try {
      await fs.writeFile(
        sessionConfigPath,
        JSON.stringify(
          {
            provider,
            model: normalizedModel,
            createdAt: createdAtIso,
            updatedAt: updatedAtIso,
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch (configWriteError) {
      console.warn(
        '⚠️ [WarmSessionManager] Failed to persist reserved warm session config:',
        configWriteError
      );
    }

    this.clearTimer(record.sessionId);

    this.reservations.set(record.sessionId, record);
    void this.ensureWarmSessions(agentId);
    console.log(
      `🔥 [WarmSessionManager] Reserved warm session ${record.sessionId} for agent ${agentId}. Remaining pool: ${pool.length}`
    );
    return record;
  }

  async claimSession(sessionId: string, agentId?: string): Promise<ContainerSession | null> {
    if (!this.enabled) {
      return null;
    }

    await this.initializePromise;
    const record = this.reservations.get(sessionId);
    if (!record) {
      return null;
    }

    if (agentId && record.agentId !== agentId) {
      return null;
    }

    this.reservations.delete(sessionId);
    this.totalWarmSessions = Math.max(0, this.totalWarmSessions - 1);

    record.reserved = false;
    await this.finalizeWarmSession(record).catch(error => {
      console.warn(`⚠️ [WarmSessionManager] Failed to finalize warm session ${sessionId}:`, error);
    });
    console.log(
      `✅ [WarmSessionManager] Claimed warm container ${record.container.containerId} for session ${sessionId}. Total warm sessions: ${this.totalWarmSessions}`
    );
    void this.ensureWarmSessions(record.agentId);
    return record.container;
  }

  releaseReservation(sessionId: string): void {
    const record = this.reservations.get(sessionId);
    if (!record) {
      return;
    }

    this.reservations.delete(sessionId);
    record.reserved = false;
    this.enqueueRecord(record.agentId, record, false);
  }

  async notifySessionDestroyed(agentId: string | undefined): Promise<void> {
    if (!this.enabled) {
      return;
    }
    const targetAgent = agentId || 'default';
    await this.ensureWarmSessions(targetAgent);
  }

  private async ensureWarmSessions(agentId: string): Promise<void> {
    if (!this.enabled) {
      return;
    }

    let ensurePromise = this.ensuring.get(agentId);
    if (ensurePromise) {
      await ensurePromise;
      return;
    }

    ensurePromise = this.doEnsure(agentId).finally(() => {
      this.ensuring.delete(agentId);
    });
    this.ensuring.set(agentId, ensurePromise);
    await ensurePromise;
  }

  private async doEnsure(agentId: string): Promise<void> {
    const now = Date.now();
    const last = this.lastCleanup.get(agentId) ?? 0;
    if (now - last >= this.cleanupIntervalMs) {
      this.lastCleanup.set(agentId, now);
      void this.cleanupUnusedWarmSessions(agentId).catch(error => {
        console.warn(`⚠️ [WarmSessionManager] Deferred cleanup failed for ${agentId}:`, error);
      });
    }

    const targetCount = getWarmCountForAgent(agentId);
    if (targetCount <= 0) {
      return;
    }

    while (
      this.availableCount(agentId) < targetCount &&
      this.totalWarmSessions < containerPrewarmConfig.maxGlobalWarmContainers
    ) {
      const record = await this.createWarmSession(agentId);
      const pool = this.pools.get(agentId) ?? [];
      const duplicate = pool.find(existing => existing.sessionId === record.sessionId);
      if (duplicate) {
        console.warn(
          `⚠️ [WarmSessionManager] Skipping duplicate warm session ${record.sessionId} for ${agentId}`
        );
        continue;
      }

      this.enqueueRecord(agentId, record);
      console.log(
        `🔥 [WarmSessionManager] Created warm session ${record.sessionId} for ${agentId}. Available: ${this.availableCount(agentId)} Total: ${this.totalWarmSessions}`
      );
    }
  }

  private async cleanupUnusedWarmSessions(agentId: string): Promise<void> {
    const ttlMs = Math.max(containerPrewarmConfig.idleTtlMs, 5 * 60 * 1000);
    const expiryThreshold = Date.now() - ttlMs;
    const warmArtifacts = new Set(['claude.md', 'session-config.json', 'agents.md', 'project']);

    try {
      const { userDataDir } = resolveSharedCliPaths();
      const sessionsRoot = path.join(userDataDir, 'agents', agentId, 'sessions');
      const entries = await fs.readdir(sessionsRoot, { withFileTypes: true });

      await Promise.all(
        entries
          .filter(entry => entry.isDirectory())
          .map(async entry => {
            const sessionId = entry.name;
            const sessionPath = path.join(sessionsRoot, sessionId);

            try {
              const contents = await fs.readdir(sessionPath);
              const hasNonWarmArtifacts = contents.some(item => !warmArtifacts.has(item));
              if (hasNonWarmArtifacts) {
                return;
              }

              const configPath = path.join(sessionPath, 'session-config.json');
              let config: { model?: string | null; updatedAt?: string | null } | null = null;
              try {
                const raw = await fs.readFile(configPath, 'utf-8');
                config = JSON.parse(raw);
              } catch (configError) {
                // Missing or malformed config implies the folder isn't an active session
                config = null;
              }

              const model = config?.model ?? null;
              if (model !== null && model !== undefined) {
                return;
              }

              let updatedAtMs = Number.NaN;
              if (config?.updatedAt) {
                updatedAtMs = Date.parse(config.updatedAt);
              }

              if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
                try {
                  const stats = await fs.stat(sessionPath);
                  updatedAtMs = stats.mtimeMs;
                } catch {
                  updatedAtMs = Date.now();
                }
              }

              if (updatedAtMs > expiryThreshold) {
                return;
              }

              await fs.rm(sessionPath, { recursive: true, force: true });
              console.log(
                `🧹 [WarmSessionManager] Removed unused warm session ${sessionId} for agent ${agentId}`
              );
            } catch (sessionError) {
              console.warn(
                `⚠️ [WarmSessionManager] Failed to evaluate warm session ${sessionId} for cleanup:`,
                sessionError
              );
            }
          })
      );
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return;
      }
      console.warn(
        `⚠️ [WarmSessionManager] Failed to cleanup warm session directories for ${agentId}:`,
        error
      );
    }
  }

  private availableCount(agentId: string): number {
    return this.pools.get(agentId)?.length ?? 0;
  }

  private enqueueRecord(
    agentId: string,
    record: WarmSessionRecord,
    adjustTotal: boolean = true
  ): void {
    const pool = this.pools.get(agentId) ?? [];
    pool.push(record);
    this.pools.set(agentId, pool);
    if (adjustTotal) {
      this.totalWarmSessions += 1;
    }
    this.scheduleExpiry(record);
  }

  private async createWarmSession(agentId: string): Promise<WarmSessionRecord> {
    const sessionId = crypto.randomUUID();
    const provider: 'claude' | 'codex' = 'claude';
    const model: string | null = null;

    const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);

    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    const now = new Date().toISOString();
    const sessionConfig = {
      provider: null as string | null,
      model,
      createdAt: now,
      updatedAt: now,
      prewarmed: true,
    };

    await fs.writeFile(sessionConfigPath, JSON.stringify(sessionConfig, null, 2), 'utf-8');

    const backend = await this.containerManager.getBackend();
    const containerSession = await backend.createSession(agentId, sessionId, sessionPath, {
      executionMode: 'container',
      workingDirectory: sessionPath,
    });

    containerSession.isActive = false;

    const record: WarmSessionRecord = {
      sessionId,
      agentId,
      provider,
      model,
      container: containerSession,
      workingDirectory: sessionPath,
      createdAt: Date.now(),
      expiresAt: Date.now() + containerPrewarmConfig.idleTtlMs,
      runtime: containerSession.runtime,
      reserved: false,
    };

    await this.prewarmProviderResources(record).catch(error => {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to prewarm provider resources for ${sessionId}:`,
        error
      );
    });

    console.log(
      `🧊 [WarmSessionManager] Prewarmed container ${containerSession.containerId} (runtime: ${containerSession.runtime}) for agent ${agentId}`
    );

    return record;
  }

  private scheduleExpiry(record: WarmSessionRecord): void {
    const ttl = Math.max(30_000, containerPrewarmConfig.idleTtlMs);
    this.clearTimer(record.sessionId);
    const timer = setTimeout(() => {
      this.expireWarmSession(record.sessionId).catch(error => {
        console.warn('⚠️ [WarmSessionManager] Failed to expire warm session:', error);
      });
    }, ttl);
    timer.unref?.();
    this.timers.set(record.sessionId, timer);
  }

  private async expireWarmSession(sessionId: string): Promise<void> {
    const reserved = this.reservations.get(sessionId);
    if (reserved) {
      this.reservations.delete(sessionId);
      await this.destroyContainer(reserved);
      return;
    }

    for (const pool of this.pools.values()) {
      const idx = pool.findIndex(record => record.sessionId === sessionId);
      if (idx !== -1) {
        const [record] = pool.splice(idx, 1);
        await this.destroyContainer(record);
        break;
      }
    }
  }

  private async destroyContainer(record: WarmSessionRecord): Promise<void> {
    try {
      const backend = await this.containerManager.getBackend(record.runtime);
      await backend.destroySession(record.agentId, record.sessionId);
    } catch (error) {
      console.warn('⚠️ [WarmSessionManager] Failed to destroy warm container:', error);
    } finally {
      await this.releaseProviderResources(record.sessionId);
      this.clearTimer(record.sessionId);
      this.totalWarmSessions = Math.max(0, this.totalWarmSessions - 1);
      void this.cleanupSessionDirectory(record.agentId, record.sessionId);
    }
  }

  private resolveProviderInvocationService(): ProviderInvocationService {
    if (!this.providerInvocationService) {
      this.providerInvocationService = container.resolve(ProviderInvocationService);
    }
    return this.providerInvocationService;
  }

  private async prewarmProviderResources(record: WarmSessionRecord): Promise<void> {
    const providerService = this.resolveProviderInvocationService();
    const containerSession = record.container;
    const hostWorkingDirectory = containerSession.hostWorkingDirectory ?? record.workingDirectory;

    await providerService.prewarmContainerResources({
      agentId: record.agentId,
      sessionId: record.sessionId,
      sessionPath: record.workingDirectory,
      containerId: containerSession.containerId,
      containerRuntime: containerSession.runtime,
      containerWorkingDirectory: containerSession.workingDirectory,
      hostWorkingDirectory,
    });
  }

  private async releaseProviderResources(sessionId: string): Promise<void> {
    const providerService = this.resolveProviderInvocationService();
    await providerService.cleanupPrewarmedResources(sessionId);
  }

  private clearTimer(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(sessionId);
    }
  }

  private async cleanupSessionDirectory(agentId: string, sessionId: string): Promise<void> {
    try {
      const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);
      await fs.rm(sessionPath, { recursive: true, force: true });
    } catch {
      // ignore failures
    }
  }

  private async finalizeWarmSession(record: WarmSessionRecord): Promise<void> {
    const { agentId, sessionId, workingDirectory, provider, model, createdAt } = record;
    try {
      await this.sessionManager.initializeSession({
        agentId,
        sessionId,
      });
    } catch (initError) {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to generate session scaffold for ${sessionId}:`,
        initError
      );
    }

    const sessionConfigPath = path.join(workingDirectory, 'session-config.json');
    let createdAtIso = new Date(createdAt).toISOString();

    try {
      const raw = await fs.readFile(sessionConfigPath, 'utf-8');
      const parsed = JSON.parse(raw) as { createdAt?: string };
      if (parsed.createdAt) {
        createdAtIso = parsed.createdAt;
      }
    } catch {
      // ignore parse errors; we'll overwrite below
    }

    const updatedAtIso = new Date().toISOString();
    const normalizedModel =
      typeof model === 'string' && model.trim().length > 0 ? model.trim() : null;

    const finalizedConfig = {
      provider,
      model: normalizedModel,
      createdAt: createdAtIso,
      updatedAt: updatedAtIso,
    };

    await fs.writeFile(sessionConfigPath, JSON.stringify(finalizedConfig, null, 2), 'utf-8');
  }
}
