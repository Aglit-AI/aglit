import crypto from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import {
  containerPrewarmConfig,
  getWarmCountForAgent,
  isContainerPrewarmEnabled,
} from '../../config/container-prewarm-config';
import { ContainerBackendManager, ContainerRuntime, ContainerSession } from './container-service';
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
  private totalWarmSessions = 0;
  private readonly enabled: boolean;
  private readonly initializePromise: Promise<void>;

  constructor(
    @inject('SessionManager') private readonly sessionManager: SessionManager,
    @inject('ContainerBackendManager') private readonly containerManager: ContainerBackendManager
  ) {
    this.enabled = isContainerPrewarmEnabled();
    this.initializePromise = this.initialize();
  }

  private async initialize(): Promise<void> {
    if (!this.enabled) {
      return;
    }

    await Promise.all(
      containerPrewarmConfig.defaultAgents.map(agentId => this.ensureWarmSessions(agentId))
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
    record.provider = provider;
    record.model = model ?? null;
    record.reserved = true;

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

    const sessionPath = await this.sessionManager.initializeSession({
      agentId,
      sessionId,
    });

    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    const now = new Date().toISOString();
    const sessionConfig = {
      provider,
      model,
      createdAt: now,
      updatedAt: now,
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
      this.clearTimer(record.sessionId);
      this.totalWarmSessions = Math.max(0, this.totalWarmSessions - 1);
      void this.cleanupSessionDirectory(record.agentId, record.sessionId);
    }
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
}
