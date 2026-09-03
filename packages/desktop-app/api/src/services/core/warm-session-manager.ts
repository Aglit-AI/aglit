import { Provider } from '@aglit-ai/types';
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
import { ChatOrchestratorService } from '../chat/chat-orchestrator-service';
import { persistSessionAgentSnapshot } from '../chat/session-agent-snapshot';
import { writeSessionConfigFile } from '../chat/session-config-utils';
import { clearSessionTimeline, hasSessionTimelineEntries } from '../chat/session-timeline-log';
import { SessionManager } from './session-manager';
type FsDirent = import('fs').Dirent;
import { AgentManagementService } from '../agent/agent-management-service';

interface WarmSessionRecord {
  sessionId: string;
  agentId: string;
  agentVersion: string | number | null;
  agentVersionKey: string;
  lastProvider: Provider | null;
  lastModel: string | null;
  lastProviderSource: 'session' | 'agent' | 'system' | null;
  container: ContainerSession;
  workingDirectory: string;
  createdAt: number;
  expiresAt: number;
  runtime: ContainerRuntime;
  reserved: boolean;
  providerReady: boolean;
}

@singleton()
export class WarmSessionManager {
  private readonly pools = new Map<string, WarmSessionRecord[]>();
  private readonly reservations = new Map<string, WarmSessionRecord>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly ensuring = new Map<string, Promise<void>>();
  private readonly lastCleanup = new Map<string, number>();
  private readonly activeSessions = new Map<string, WarmSessionRecord>();
  private totalWarmSessions = 0;
  private readonly enabled: boolean;
  private readonly initializePromise: Promise<void>;
  private initializeStarted = false;
  private initializeResolver: () => void = () => {};
  private readonly cleanupIntervalMs = 60_000;
  private sessionOrchestratorService: ChatOrchestratorService | null = null;
  private readonly providerPrewarmTasks = new Map<string, Promise<void>>();
  private agentManagementService: AgentManagementService | null = null;
  private readonly agentVersionCache = new Map<string, string | number | null>();
  private readonly hydratedAgentKeys = new Set<string>();
  private readonly hydratingAgentKeys = new Map<string, Promise<void>>();

  constructor(
    @inject('SessionManager') private readonly sessionManager: SessionManager,
    @inject('ContainerBackendManager') private readonly containerManager: ContainerBackendManager
  ) {
    this.enabled = isContainerPrewarmEnabled();
    const backgroundMode = process.env.AGLIT_CONTAINER_WARM_BACKGROUND === '1';
    const delayEnv = process.env.AGLIT_CONTAINER_WARM_DELAY_MS;
    const delayMs =
      typeof delayEnv === 'string' && delayEnv.trim().length > 0
        ? Math.max(0, Number.parseInt(delayEnv, 10) || 0)
        : 0;

    this.initializePromise = new Promise<void>(resolve => {
      this.initializeResolver = resolve;
    });

    if (!this.enabled) {
      this.initializeStarted = true;
      this.initializeResolver();
      return;
    }

    if (backgroundMode) {
      setTimeout(() => this.triggerInitialization(), delayMs);
    } else {
      this.triggerInitialization();
    }
  }

  private triggerInitialization(): void {
    if (!this.enabled) {
      return;
    }
    if (this.initializeStarted) {
      return;
    }
    this.initializeStarted = true;
    void this.initialize()
      .catch(error => {
        console.warn('⚠️ [WarmSessionManager] Failed to initialize warm sessions:', error);
      })
      .finally(() => {
        this.initializeResolver();
      });
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.enabled) {
      return;
    }
    this.triggerInitialization();
    await this.initializePromise;
  }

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

  private resolveAgentManagementService(): AgentManagementService | null {
    if (this.agentManagementService) {
      return this.agentManagementService;
    }
    try {
      this.agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
    } catch {
      this.agentManagementService = null;
    }
    return this.agentManagementService;
  }

  private async resolveAgentVersion(agentId: string): Promise<string | number | null> {
    const service = this.resolveAgentManagementService();
    if (!service) {
      return null;
    }

    try {
      const agent = await service.getAgent(agentId);
      const version =
        agent?.version ?? service.getAgentVersionHistory(agentId)?.currentVersion ?? null;
      return version ?? null;
    } catch {
      return null;
    }
  }

  private markCleanup(agentId: string, agentVersion?: string | number | null): void {
    const normalizedVersion = this.normalizeAgentVersion(agentVersion);
    const agentKey = this.buildAgentKey(agentId, normalizedVersion);
    this.lastCleanup.set(agentKey, Date.now());
  }

  async prewarmAgents(agentIds: string[]): Promise<void> {
    if (!this.enabled) {
      return;
    }

    await this.ensureInitialized();

    await Promise.all(
      agentIds.map(async agentId => {
        try {
          const agentVersion = await this.resolveAgentVersion(agentId);
          await this.ensureWarmSessions(agentId, agentVersion);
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
        const agentVersion = await this.resolveAgentVersion(agentId);
        await this.ensureWarmSessions(agentId, agentVersion);
        this.markCleanup(agentId, agentVersion);
        void this.cleanupUnusedWarmSessions(agentId).catch(error => {
          console.warn(`⚠️ [WarmSessionManager] Deferred cleanup failed for ${agentId}:`, error);
        });
      })
    );
  }

  async reserveWarmSession(
    agentId: string,
    provider: Provider,
    model: string | null,
    providerSource: 'session' | 'agent' | 'system',
    agentVersion?: string | number | null,
    context?: string | null
  ): Promise<WarmSessionRecord | null> {
    if (!this.enabled) {
      return null;
    }

    await this.ensureInitialized();
    const resolvedAgentVersion =
      agentVersion !== undefined ? agentVersion : await this.resolveAgentVersion(agentId);
    const agentKey = this.buildAgentKey(agentId, resolvedAgentVersion);
    await this.ensureWarmSessions(agentId, resolvedAgentVersion);

    const pool = this.pools.get(agentKey);
    if (!pool || pool.length === 0) {
      console.log(
        `🥶 [WarmSessionManager] No warm sessions available for ${agentId} (version ${this.normalizeAgentVersion(resolvedAgentVersion)}). Pool size: ${pool?.length ?? 0}`
      );
      return null;
    }

    const record = pool.shift()!;
    record.agentVersion = resolvedAgentVersion ?? record.agentVersion ?? null;
    record.agentVersionKey = this.normalizeAgentVersion(record.agentVersion);
    const normalizedModel =
      typeof model === 'string' && model.trim().length > 0 ? model.trim() : null;

    record.lastProvider = provider;
    record.lastModel = normalizedModel;
    record.lastProviderSource = providerSource;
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
      await this.writeWarmSessionConfig(record, {
        provider,
        model: normalizedModel,
        providerSource,
        createdAt: createdAtIso,
        updatedAt: updatedAtIso,
        agentVersion: record.agentVersion ?? null,
        prewarmed: false,
        context: context ?? null,
      });
    } catch (configWriteError) {
      // A reserved session is not usable until its durable owner/config is readable by the
      // history route. Returning the id after this write fails makes init report success while
      // the first scoped GET correctly returns "Conversation not found". Reject this reservation
      // so initializeAgentSession takes its existing cold-session fallback instead.
      console.warn(
        '⚠️ [WarmSessionManager] Failed to persist reserved warm session config; rejecting reservation:',
        configWriteError
      );
      throw configWriteError;
    }

    this.clearTimer(record.sessionId);

    this.reservations.set(record.sessionId, record);
    await this.ensureProviderResources(record);
    void this.ensureWarmSessions(agentId, resolvedAgentVersion);
    console.log(
      `🔥 [WarmSessionManager] Reserved warm session ${record.sessionId} for agent ${agentId} (version ${record.agentVersionKey}). Remaining pool: ${pool.length}`
    );
    return record;
  }

  async claimSession(
    sessionId: string,
    agentId?: string,
    agentVersion?: string | number | null
  ): Promise<ContainerSession | null> {
    if (!this.enabled) {
      return null;
    }

    await this.ensureInitialized();
    const record = this.reservations.get(sessionId);
    if (!record) {
      return null;
    }

    if (agentId && record.agentId !== agentId) {
      return null;
    }

    if (agentVersion !== undefined && agentVersion !== null) {
      const normalized = this.normalizeAgentVersion(agentVersion);
      if (normalized !== record.agentVersionKey) {
        return null;
      }
    }

    this.reservations.delete(sessionId);
    this.totalWarmSessions = Math.max(0, this.totalWarmSessions - 1);

    record.reserved = false;
    await this.finalizeWarmSession(record).catch(error => {
      console.warn(`⚠️ [WarmSessionManager] Failed to finalize warm session ${sessionId}:`, error);
    });
    console.log(
      `✅ [WarmSessionManager] Claimed warm container ${record.container.containerId} for session ${sessionId} (agent ${record.agentId} version ${record.agentVersionKey}). Total warm sessions: ${this.totalWarmSessions}`
    );
    record.container.agentVersion = record.agentVersion ?? null;
    this.activeSessions.set(sessionId, record);
    void this.ensureWarmSessions(record.agentId, record.agentVersion);
    return record.container;
  }

  releaseReservation(sessionId: string): void {
    const record = this.reservations.get(sessionId);
    if (!record) {
      return;
    }

    this.reservations.delete(sessionId);
    record.reserved = false;
    this.enqueueRecord(record, false);
  }

  async notifySessionDestroyed(
    agentId: string | undefined,
    agentVersion?: string | number | null
  ): Promise<void> {
    if (!this.enabled) {
      return;
    }
    await this.ensureInitialized();
    const targetAgent = agentId || 'default';
    const normalizedVersion = agentVersion ?? (await this.resolveAgentVersion(targetAgent));
    await this.ensureWarmSessions(targetAgent, normalizedVersion);
  }

  /**
   * Forcefully release all warm sessions (across pools, reservations, and active sessions)
   * and clear internal caches. This prevents prewarmed sessions from recreating filesystem
   * folders that were just deleted via user-facing cleanup flows.
   */
  async resetAllWarmSessions(): Promise<void> {
    if (!this.enabled) {
      return;
    }

    await this.ensureInitialized();

    const pendingEnsures = Array.from(this.ensuring.values());
    this.ensuring.clear();
    if (pendingEnsures.length > 0) {
      await Promise.allSettled(pendingEnsures);
    }

    const pendingHydrations = Array.from(this.hydratingAgentKeys.values());
    this.hydratingAgentKeys.clear();
    if (pendingHydrations.length > 0) {
      await Promise.allSettled(pendingHydrations);
    }

    const allRecords: WarmSessionRecord[] = [];

    for (const record of this.activeSessions.values()) {
      allRecords.push(record);
    }
    for (const record of this.reservations.values()) {
      allRecords.push(record);
    }
    for (const pool of this.pools.values()) {
      allRecords.push(...pool);
    }

    this.activeSessions.clear();
    this.reservations.clear();
    this.pools.clear();

    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();

    const destroyTasks = allRecords.map(record =>
      this.destroyContainer(record).catch(error => {
        console.warn(
          `⚠️ [WarmSessionManager] Failed to destroy warm session ${record.sessionId} during reset:`,
          error
        );
      })
    );

    if (destroyTasks.length > 0) {
      await Promise.allSettled(destroyTasks);
    }

    const pendingPrewarm = Array.from(this.providerPrewarmTasks.values());
    this.providerPrewarmTasks.clear();
    if (pendingPrewarm.length > 0) {
      await Promise.allSettled(pendingPrewarm);
    }

    this.totalWarmSessions = 0;
    this.lastCleanup.clear();
    this.hydratedAgentKeys.clear();
    this.agentVersionCache.clear();
  }

  private async ensureWarmSessions(
    agentId: string,
    agentVersion?: string | number | null
  ): Promise<void> {
    if (!this.enabled) {
      return;
    }

    const normalizedVersion = this.normalizeAgentVersion(agentVersion);
    await this.hydrateExistingWarmSessions(agentId, normalizedVersion).catch(error => {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to hydrate existing warm sessions for ${agentId}:`,
        error
      );
    });

    const agentKey = this.buildAgentKey(agentId, normalizedVersion);
    let ensurePromise = this.ensuring.get(agentKey);
    if (ensurePromise) {
      await ensurePromise;
      return;
    }

    ensurePromise = this.doEnsure(agentId, agentVersion).finally(() => {
      this.ensuring.delete(agentKey);
    });
    this.ensuring.set(agentKey, ensurePromise);
    await ensurePromise;
  }

  private async doEnsure(agentId: string, agentVersion?: string | number | null): Promise<void> {
    const normalizedVersion = this.normalizeAgentVersion(agentVersion);
    const now = Date.now();
    const agentKey = this.buildAgentKey(agentId, normalizedVersion);
    const last = this.lastCleanup.get(agentKey) ?? 0;
    if (now - last >= this.cleanupIntervalMs) {
      this.lastCleanup.set(agentKey, now);
      void this.cleanupUnusedWarmSessions(agentId).catch(error => {
        console.warn(`⚠️ [WarmSessionManager] Deferred cleanup failed for ${agentId}:`, error);
      });
    }

    const targetCount = getWarmCountForAgent(agentId);
    if (targetCount <= 0) {
      return;
    }

    while (
      this.availableCount(agentId, normalizedVersion) < targetCount &&
      this.totalWarmSessions < containerPrewarmConfig.maxGlobalWarmContainers
    ) {
      const remainingForAgent = targetCount - this.availableCount(agentId, normalizedVersion);
      const remainingGlobal =
        containerPrewarmConfig.maxGlobalWarmContainers - this.totalWarmSessions;
      const batchSize = Math.min(remainingForAgent, remainingGlobal);
      if (batchSize <= 0) {
        break;
      }

      const creationTasks = Array.from({ length: batchSize }, () =>
        this.createWarmSession(agentId, normalizedVersion)
      );

      const results = await Promise.allSettled(creationTasks);
      let successfulCreates = 0;

      for (const result of results) {
        if (result.status !== 'fulfilled') {
          console.warn(
            `⚠️ [WarmSessionManager] Failed to create warm session for ${agentId}:`,
            result.reason
          );
          continue;
        }

        const record = result.value;
        const agentKeyCurrent = this.buildAgentKey(agentId, normalizedVersion);
        const pool = this.pools.get(agentKeyCurrent) ?? [];
        const duplicate = pool.find(existing => existing.sessionId === record.sessionId);
        if (duplicate) {
          console.warn(
            `⚠️ [WarmSessionManager] Skipping duplicate warm session ${record.sessionId} for ${agentId}`
          );
          continue;
        }

        this.enqueueRecord(record);
        successfulCreates += 1;
        console.log(
          `🔥 [WarmSessionManager] Created warm session ${record.sessionId} for ${agentId} (version ${record.agentVersionKey}). Available: ${this.availableCount(agentId, normalizedVersion)} Total: ${this.totalWarmSessions}`
        );
      }

      if (successfulCreates === 0) {
        // Avoid tight loop if all creations failed
        break;
      }
    }
  }

  private async hydrateExistingWarmSessions(
    agentId: string,
    agentVersion?: string | number | null
  ): Promise<void> {
    if (!this.enabled) {
      return;
    }

    const normalizedVersion = this.normalizeAgentVersion(agentVersion);
    const agentKey = this.buildAgentKey(agentId, normalizedVersion);
    if (this.hydratedAgentKeys.has(agentKey)) {
      return;
    }

    const inFlight = this.hydratingAgentKeys.get(agentKey);
    if (inFlight) {
      await inFlight;
      return;
    }

    const hydrationPromise = this.performWarmSessionHydration(agentId, normalizedVersion, agentKey);
    this.hydratingAgentKeys.set(agentKey, hydrationPromise);
    try {
      await hydrationPromise;
    } finally {
      this.hydratingAgentKeys.delete(agentKey);
    }
  }

  private async performWarmSessionHydration(
    agentId: string,
    normalizedVersion: string,
    agentKey: string
  ): Promise<void> {
    const { userDataDir } = resolveSharedCliPaths();
    const sessionsRoot = path.join(userDataDir, 'sessions');
    let entries: FsDirent[];

    try {
      entries = await fs.readdir(sessionsRoot, { withFileTypes: true });
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        console.warn(`⚠️ [WarmSessionManager] Failed to read warm sessions for ${agentId}:`, error);
      }
      this.hydratedAgentKeys.add(agentKey);
      return;
    }

    if (entries.length === 0) {
      this.hydratedAgentKeys.add(agentKey);
      return;
    }

    const backend = await this.containerManager.getBackend();
    let hitGlobalLimit = false;

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const sessionId = entry.name;
      const sessionPath = path.join(sessionsRoot, sessionId);
      const configPath = path.join(sessionPath, 'session-config.json');

      let config: {
        prewarmed?: boolean;
        model?: string | null;
        provider?: string | null;
        updatedAt?: string | null;
        createdAt?: string | null;
        agentVersion?: string | number | null;
        agentId?: string | null;
      } | null = null;

      try {
        const raw = await fs.readFile(configPath, 'utf-8');
        config = JSON.parse(raw);
      } catch (error) {
        continue;
      }

      if (typeof config?.agentId === 'string' && config.agentId !== agentId) {
        continue;
      }

      if (!config?.prewarmed) {
        continue;
      }

      const hasClaimMetadata =
        (typeof config.model === 'string' && config.model.trim().length > 0) ||
        (typeof config.provider === 'string' && config.provider.trim().length > 0);
      if (hasClaimMetadata) {
        continue;
      }

      // Skip sessions that have existing conversation data (stale sessions)
      if (hasSessionTimelineEntries(sessionPath)) {
        continue;
      }

      const configVersion = this.normalizeAgentVersion(config.agentVersion ?? normalizedVersion);
      const keyForSession = this.buildAgentKey(agentId, configVersion);
      if (configVersion !== normalizedVersion) {
        continue;
      }
      if (this.availableCount(agentId, configVersion) >= getWarmCountForAgent(agentId)) {
        continue;
      }
      const existingPool = this.pools.get(keyForSession) ?? [];

      if (
        existingPool.some(record => record.sessionId === sessionId) ||
        this.reservations.has(sessionId) ||
        this.activeSessions.has(sessionId)
      ) {
        continue;
      }

      if (this.totalWarmSessions >= containerPrewarmConfig.maxGlobalWarmContainers) {
        hitGlobalLimit = true;
        break;
      }

      const agentVersionValueRaw =
        config.agentVersion ?? (configVersion === 'latest' ? null : configVersion);
      const agentVersionValue =
        typeof agentVersionValueRaw === 'string' && agentVersionValueRaw.trim() === 'latest'
          ? null
          : agentVersionValueRaw;

      let containerSession: ContainerSession;
      try {
        containerSession = await backend.createSession(
          agentId,
          sessionId,
          sessionPath,
          {
            executionMode: 'container',
            workingDirectory: sessionPath,
          },
          undefined,
          undefined,
          agentVersionValue ?? null
        );
      } catch (error) {
        console.warn(
          `⚠️ [WarmSessionManager] Failed to rehydrate warm session ${sessionId} for ${agentId}:`,
          error
        );
        continue;
      }

      containerSession.isActive = false;
      containerSession.workingDirectory = sessionPath;
      containerSession.hostWorkingDirectory = sessionPath;

      const createdAtMs = config.createdAt ? Date.parse(config.createdAt) : Date.now();

      const record: WarmSessionRecord = {
        sessionId,
        agentId,
        agentVersion: agentVersionValue ?? null,
        agentVersionKey: this.normalizeAgentVersion(agentVersionValue),
        lastProvider: null,
        lastModel: null,
        lastProviderSource: null,
        container: containerSession,
        workingDirectory: sessionPath,
        createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        expiresAt: Date.now() + containerPrewarmConfig.idleTtlMs,
        runtime: containerSession.runtime,
        reserved: false,
        providerReady: false,
      };

      this.enqueueRecord(record);
      await this.writeWarmSessionConfig(record, {
        provider: null,
        model: null,
        prewarmed: true,
        agentVersion: agentVersionValue ?? null,
        context: null,
      });
      record.providerReady = true;
    }

    if (hitGlobalLimit) {
      console.warn(
        `⚠️ [WarmSessionManager] Rehydration for ${agentId} reached global warm container limit`
      );
    }
    this.hydratedAgentKeys.add(agentKey);
  }

  async releaseSession(_agentId: string | undefined, sessionId: string): Promise<boolean> {
    if (!this.enabled) {
      return false;
    }

    const record = this.activeSessions.get(sessionId);
    if (!record) {
      return false;
    }

    this.activeSessions.delete(sessionId);

    try {
      const backend = await this.containerManager.getBackend(record.runtime);
      backend.retainAgentContainer?.(record.agentId, record.agentVersion ?? undefined);
      await backend.destroySession(record.agentId, sessionId, record.agentVersion ?? undefined);
    } catch (error) {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to release active warm session ${sessionId}:`,
        error
      );
      await this.destroyContainer(record);
      return false;
    }

    record.container.isActive = false;
    record.container.workingDirectory = record.container.user.sessionRoot;
    record.container.hostWorkingDirectory = undefined;

    try {
      await this.releaseProviderResources(record.sessionId);
    } catch (releaseError) {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to release provider resources for ${sessionId}:`,
        releaseError
      );
    }

    record.lastProvider = null;
    record.lastModel = null;
    record.expiresAt = Date.now() + containerPrewarmConfig.idleTtlMs;

    try {
      await this.writeWarmSessionConfig(record, {
        provider: null,
        model: null,
        prewarmed: true,
        updatedAt: new Date().toISOString(),
        agentVersion: record.agentVersion ?? null,
        context: null,
      });
    } catch (configError) {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to reset warm session config for ${sessionId}:`,
        configError
      );
    }

    // Clear conversation data so recycled sessions start fresh
    try {
      clearSessionTimeline(record.workingDirectory);
    } catch (clearError) {
      console.warn(
        `⚠️ [WarmSessionManager] Failed to clear conversation for ${sessionId}:`,
        clearError
      );
    }

    record.providerReady = true;
    this.enqueueRecord(record);
    void this.ensureWarmSessions(record.agentId, record.agentVersion);
    return true;
  }

  private async cleanupUnusedWarmSessions(agentId: string): Promise<void> {
    const ttlMs = Math.max(containerPrewarmConfig.idleTtlMs, 5 * 60 * 1000);
    const expiryThreshold = Date.now() - ttlMs;
    const warmArtifacts = new Set(['claude.md', 'session-config.json', 'agents.md', 'project']);

    try {
      const { userDataDir } = resolveSharedCliPaths();
      const sessionsRoot = path.join(userDataDir, 'sessions');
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
              let config: {
                model?: string | null;
                updatedAt?: string | null;
                agentId?: string | null;
              } | null = null;
              try {
                const raw = await fs.readFile(configPath, 'utf-8');
                config = JSON.parse(raw);
              } catch (configError) {
                // Missing or malformed config implies the folder isn't an active session
                config = null;
              }

              if (typeof config?.agentId === 'string' && config.agentId !== agentId) {
                return;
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

  private availableCount(agentId: string, agentVersion?: string | number | null): number {
    const agentKey = this.buildAgentKey(agentId, agentVersion);
    return this.pools.get(agentKey)?.length ?? 0;
  }

  private enqueueRecord(record: WarmSessionRecord, adjustTotal: boolean = true): void {
    const agentKey = this.buildAgentKey(record.agentId, record.agentVersion);
    const pool = this.pools.get(agentKey) ?? [];
    pool.push(record);
    this.pools.set(agentKey, pool);
    if (adjustTotal) {
      this.totalWarmSessions += 1;
    }
    this.scheduleExpiry(record);
  }

  private async createWarmSession(
    agentId: string,
    agentVersion?: string | number | null
  ): Promise<WarmSessionRecord> {
    const sessionId = crypto.randomUUID();
    const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);

    const backend = await this.containerManager.getBackend();
    const containerSession = await backend.createSession(
      agentId,
      sessionId,
      sessionPath,
      {
        executionMode: 'container',
        workingDirectory: sessionPath,
      },
      undefined,
      undefined,
      agentVersion ?? null
    );

    containerSession.isActive = false;
    containerSession.agentVersion = agentVersion ?? null;
    const agentVersionKey = this.normalizeAgentVersion(agentVersion);

    const record: WarmSessionRecord = {
      sessionId,
      agentId,
      agentVersion: agentVersion ?? null,
      agentVersionKey,
      lastProvider: null,
      lastModel: null,
      lastProviderSource: null,
      container: containerSession,
      workingDirectory: sessionPath,
      createdAt: Date.now(),
      expiresAt: Date.now() + containerPrewarmConfig.idleTtlMs,
      runtime: containerSession.runtime,
      reserved: false,
      providerReady: false,
    };

    await this.writeWarmSessionConfig(record, {
      provider: null,
      model: null,
      prewarmed: true,
      agentVersion: record.agentVersion ?? null,
      createdAt: new Date(record.createdAt).toISOString(),
      context: null,
    });

    console.log(
      `🧊 [WarmSessionManager] Prewarmed container ${containerSession.containerId} (runtime: ${containerSession.runtime}) for agent ${agentId} (version ${agentVersionKey})`
    );

    await this.ensureProviderResources(record);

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

  private resolveChatOrchestratorService(): ChatOrchestratorService {
    if (!this.sessionOrchestratorService) {
      try {
        if (container.isRegistered('ChatOrchestratorService')) {
          this.sessionOrchestratorService =
            container.resolve<ChatOrchestratorService>('ChatOrchestratorService');
        } else {
          this.sessionOrchestratorService = container.resolve(ChatOrchestratorService);
        }
      } catch (error) {
        console.warn('⚠️ [WarmSessionManager] Failed to resolve ChatOrchestratorService:', error);
        throw error;
      }
    }
    return this.sessionOrchestratorService;
  }

  private async destroyContainer(record: WarmSessionRecord): Promise<void> {
    this.activeSessions.delete(record.sessionId);
    try {
      const backend = await this.containerManager.getBackend(record.runtime);
      await backend.destroySession(
        record.agentId,
        record.sessionId,
        record.agentVersion ?? undefined
      );
    } catch (error) {
      console.warn('⚠️ [WarmSessionManager] Failed to destroy warm container:', error);
    } finally {
      await this.releaseProviderResources(record.sessionId);
      this.clearTimer(record.sessionId);
      this.totalWarmSessions = Math.max(0, this.totalWarmSessions - 1);
      void this.cleanupSessionDirectory(record.agentId, record.sessionId);
    }
  }

  private async prewarmProviderResources(record: WarmSessionRecord): Promise<void> {
    const containerSession = record.container;
    const containerKey = `${containerSession.runtime}:${containerSession.containerId}`;

    const existingTask = this.providerPrewarmTasks.get(containerKey);
    if (existingTask) {
      await existingTask;
      return;
    }

    const task = (async () => {
      try {
        const sessionService = this.resolveChatOrchestratorService();
        const hostWorkingDirectory =
          containerSession.hostWorkingDirectory ?? record.workingDirectory;

        await sessionService.prewarmContainerResources({
          agentId: record.agentId,
          sessionId: record.sessionId,
          sessionPath: record.workingDirectory,
          containerId: containerSession.containerId,
          containerRuntime: containerSession.runtime,
          containerWorkingDirectory: containerSession.workingDirectory,
          hostWorkingDirectory,
        });
      } catch (error) {
        console.warn(
          `⚠️ [WarmSessionManager] Failed to prewarm provider resources for ${record.sessionId}:`,
          error
        );
      } finally {
        this.providerPrewarmTasks.delete(containerKey);
      }
    })();

    this.providerPrewarmTasks.set(containerKey, task);
    await task;
  }

  private async ensureProviderResources(record: WarmSessionRecord): Promise<void> {
    if (record.providerReady) {
      const containerKey = `${record.container.runtime}:${record.container.containerId}`;
      const existingTask = this.providerPrewarmTasks.get(containerKey);
      if (existingTask) {
        await existingTask;
      }
      return;
    }

    await this.prewarmProviderResources(record);
    record.providerReady = true;
  }

  private async releaseProviderResources(sessionId: string): Promise<void> {
    const sessionService = this.resolveChatOrchestratorService();
    await sessionService.cleanupPrewarmedResources(sessionId);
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
    const { agentId, sessionId, workingDirectory, lastProvider, lastModel, createdAt } = record;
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
    let existingConfig: Record<string, any> = {};
    let createdAtIso = new Date(createdAt).toISOString();

    try {
      const raw = await fs.readFile(sessionConfigPath, 'utf-8');
      existingConfig = JSON.parse(raw) as Record<string, any>;
      const parsedCreatedAt = existingConfig.createdAt;
      if (typeof parsedCreatedAt === 'string' && parsedCreatedAt.trim().length > 0) {
        createdAtIso = parsedCreatedAt;
      }
    } catch {
      existingConfig = {};
    }

    const updatedAtIso = new Date().toISOString();
    const normalizedModel =
      typeof lastModel === 'string' && lastModel.trim().length > 0 ? lastModel.trim() : null;
    const existingAgentFilePath =
      typeof existingConfig.agentFilePath === 'string' &&
      existingConfig.agentFilePath.trim().length > 0
        ? existingConfig.agentFilePath.trim()
        : null;
    let agentFilePath = existingAgentFilePath;
    if (!agentFilePath) {
      const agentManagementService = this.resolveAgentManagementService();
      const agentConfig = agentManagementService
        ? await agentManagementService.getAgent(agentId)
        : null;
      if (agentConfig) {
        agentFilePath = await persistSessionAgentSnapshot(workingDirectory, agentConfig);
      }
    }

    const finalizedConfig: Record<string, unknown> = {
      ...existingConfig,
      providerSettings: {
        chatProvider: lastProvider ?? null,
        chatModel: normalizedModel,
        visionProvider: lastProvider ?? null,
        visionModel: normalizedModel,
      },
      providerSource:
        typeof existingConfig.providerSource === 'string'
          ? existingConfig.providerSource
          : (record.lastProviderSource ?? null),
      visionProviderSource:
        typeof existingConfig.visionProviderSource === 'string'
          ? existingConfig.visionProviderSource
          : (record.lastProviderSource ?? null),
      createdAt: createdAtIso,
      updatedAt: updatedAtIso,
      prewarmed: false,
      ...(agentFilePath ? { agentFilePath } : {}),
    };

    if (record.agentVersion !== undefined) {
      finalizedConfig.agentVersion = record.agentVersion ?? null;
    }

    await writeSessionConfigFile(sessionConfigPath, finalizedConfig);
  }

  private async writeWarmSessionConfig(
    record: WarmSessionRecord,
    overrides: {
      provider?: string | null;
      model?: string | null;
      providerSource?: 'session' | 'agent' | 'system' | null;
      prewarmed?: boolean;
      createdAt?: string;
      updatedAt?: string;
      agentVersion?: string | number | null;
      context?: string | null;
    }
  ): Promise<void> {
    const sessionConfigPath = path.join(record.workingDirectory, 'session-config.json');
    let existing: {
      provider?: string | null;
      model?: string | null;
      providerSource?: 'session' | 'agent' | 'system' | null;
      visionProviderSource?: 'session' | 'agent' | 'system' | null;
      prewarmed?: boolean;
      createdAt?: string;
      updatedAt?: string;
      agentVersion?: string | number | null;
      context?: string | null;
      agentFilePath?: string | null;
    } = {};

    try {
      const raw = await fs.readFile(sessionConfigPath, 'utf-8');
      existing = JSON.parse(raw);
    } catch {
      // ignore read errors; we'll create a new config
    }

    const nowIso = overrides.updatedAt ?? new Date().toISOString();
    const createdAtIso =
      overrides.createdAt ?? existing.createdAt ?? new Date(record.createdAt).toISOString();

    const config: Record<string, unknown> = {
      ...existing,
      createdAt: createdAtIso,
      updatedAt: nowIso,
    };
    if (typeof existing.agentFilePath === 'string' && existing.agentFilePath.trim().length > 0) {
      config.agentFilePath = existing.agentFilePath.trim();
    } else {
      const agentManagementService = this.resolveAgentManagementService();
      const agentConfig = agentManagementService
        ? await agentManagementService.getAgent(record.agentId)
        : null;
      if (agentConfig) {
        config.agentFilePath = await persistSessionAgentSnapshot(
          record.workingDirectory,
          agentConfig
        );
      }
    }

    // Build providerSettings object
    let chatProvider: string | null | undefined;
    let chatModel: string | null | undefined;

    if (overrides.provider !== undefined) {
      chatProvider = overrides.provider;
    } else {
      chatProvider = record.lastProvider ?? existing.provider ?? null;
    }

    if (overrides.model !== undefined) {
      chatModel = overrides.model;
    } else {
      chatModel = record.lastModel ?? existing.model ?? null;
    }

    config.providerSettings = {
      chatProvider,
      chatModel,
      visionProvider: chatProvider,
      visionModel: chatModel,
    };
    if (overrides.providerSource !== undefined) {
      config.providerSource = overrides.providerSource;
      config.visionProviderSource = overrides.providerSource;
    } else if (!('providerSource' in config)) {
      config.providerSource = existing.providerSource ?? null;
      config.visionProviderSource = existing.visionProviderSource ?? null;
    }

    if (overrides.prewarmed !== undefined) {
      config.prewarmed = overrides.prewarmed;
    } else if (!('prewarmed' in config)) {
      config.prewarmed = existing.prewarmed ?? false;
    }

    if (overrides.agentVersion !== undefined) {
      config.agentVersion = overrides.agentVersion;
    } else if (!('agentVersion' in config)) {
      config.agentVersion = record.agentVersion ?? null;
    }

    if (overrides.context !== undefined) {
      config.context = overrides.context;
    } else if (!('context' in config)) {
      config.context = existing.context ?? null;
    }

    await writeSessionConfigFile(sessionConfigPath, config);
  }
}
