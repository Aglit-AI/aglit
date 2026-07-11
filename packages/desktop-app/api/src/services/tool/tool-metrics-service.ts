import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';

const STORAGE_DB = 'tool-metrics';
const STORAGE_KEY = 'records';
const MAX_RECENT_SAMPLES = 200;

export interface ToolExecutionMetricEvent {
  toolId: string;
  toolName?: string;
  displayName?: string;
  providerId?: string;
  providerName?: string;
  providerType?: string;
  durationMs: number;
  explicitWaitDurationMs?: number;
  isError: boolean;
}

export interface ToolMetricsSummary {
  toolId: string;
  toolName?: string;
  displayName?: string;
  providerId?: string;
  providerName?: string;
  providerType?: string;
  volume: number;
  errorCount: number;
  p99LatencyMs: number;
  avgLatencyMs: number;
  lastInvocation: number | null;
  explicitWaitCount?: number;
  explicitWaitDurationMs?: number;
}

interface ToolMetricsRecord extends ToolMetricsSummary {
  recentDurations: number[];
  totalDurationMs: number;
  totalExplicitWaitDurationMs: number;
}

interface ToolMetricsStoragePayload {
  version: 1;
  records: Record<string, ToolMetricsRecord>;
}

@singleton()
export class ToolMetricsService {
  private records = new Map<string, ToolMetricsRecord>();
  private isLoaded = false;
  private loadPromise: Promise<void> | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private pendingPersist = false;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    this.loadPromise = this.loadFromStorage();
  }

  async recordExecution(event: ToolExecutionMetricEvent): Promise<void> {
    await this.ensureLoaded();
    const existing = this.records.get(event.toolId);
    const record = existing ?? this.createRecord(event);

    record.toolName = event.toolName || record.toolName;
    record.displayName = event.displayName || record.displayName;
    record.providerId = event.providerId || record.providerId;
    record.providerName = event.providerName || record.providerName;
    record.providerType = event.providerType || record.providerType;

    record.volume += 1;
    record.lastInvocation = Date.now();
    if (event.isError) {
      record.errorCount += 1;
    }

    const explicitWaitDurationMs = Math.max(0, event.explicitWaitDurationMs ?? 0);
    const actualDurationMs = Math.max(0, event.durationMs - explicitWaitDurationMs);
    if (explicitWaitDurationMs > 0) {
      record.explicitWaitCount = (record.explicitWaitCount ?? 0) + 1;
      record.totalExplicitWaitDurationMs += explicitWaitDurationMs;
      record.explicitWaitDurationMs = record.totalExplicitWaitDurationMs;
    }

    record.totalDurationMs += actualDurationMs;
    record.avgLatencyMs = record.totalDurationMs / record.volume;

    record.recentDurations.push(actualDurationMs);
    if (record.recentDurations.length > MAX_RECENT_SAMPLES) {
      record.recentDurations.shift();
    }
    record.p99LatencyMs = this.calculatePercentile(record.recentDurations, 0.99);

    this.records.set(event.toolId, record);
    this.schedulePersist();
  }

  async getAllMetrics(): Promise<ToolMetricsSummary[]> {
    await this.ensureLoaded();
    return Array.from(this.records.values()).map(record => ({
      toolId: record.toolId,
      toolName: record.toolName,
      displayName: record.displayName,
      providerId: record.providerId,
      providerName: record.providerName,
      providerType: record.providerType,
      volume: record.volume,
      errorCount: record.errorCount,
      p99LatencyMs: record.p99LatencyMs,
      avgLatencyMs: record.avgLatencyMs,
      lastInvocation: record.lastInvocation,
      explicitWaitCount: record.explicitWaitCount,
      explicitWaitDurationMs: record.explicitWaitDurationMs,
    }));
  }

  private createRecord(event: ToolExecutionMetricEvent): ToolMetricsRecord {
    return {
      toolId: event.toolId,
      toolName: event.toolName,
      displayName: event.displayName,
      providerId: event.providerId,
      providerName: event.providerName,
      providerType: event.providerType,
      volume: 0,
      errorCount: 0,
      p99LatencyMs: 0,
      avgLatencyMs: 0,
      lastInvocation: null,
      totalDurationMs: 0,
      totalExplicitWaitDurationMs: 0,
      recentDurations: [],
    };
  }

  private calculatePercentile(samples: number[], percentile: number): number {
    if (!samples.length) {
      return 0;
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const index = Math.min(
      sorted.length - 1,
      Math.floor((sorted.length - 1) * percentile)
    );
    return sorted[index];
  }

  private async ensureLoaded(): Promise<void> {
    if (this.isLoaded) {
      return;
    }
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromStorage();
    }
    await this.loadPromise;
  }

  private async loadFromStorage(): Promise<void> {
    try {
      const payload = await this.storageManager.get<ToolMetricsStoragePayload>(
        STORAGE_DB,
        STORAGE_KEY
      );
      if (payload?.records) {
        for (const [toolId, record] of Object.entries(payload.records)) {
          // Ensure derived fields exist when loading older payloads
          record.avgLatencyMs =
            record.avgLatencyMs ||
            (record.volume > 0 ? record.totalDurationMs / record.volume : 0);
          record.p99LatencyMs = record.p99LatencyMs || 0;
          record.recentDurations = Array.isArray(record.recentDurations)
            ? record.recentDurations.slice(-MAX_RECENT_SAMPLES)
            : [];
          record.totalExplicitWaitDurationMs = record.totalExplicitWaitDurationMs ?? 0;
          record.explicitWaitDurationMs = record.explicitWaitDurationMs ?? 0;
          record.explicitWaitCount = record.explicitWaitCount ?? 0;
          this.records.set(toolId, record);
        }
      }
    } catch (error) {
      console.warn('⚠️ [ToolMetricsService] Failed to load cached tool metrics:', error);
    } finally {
      this.isLoaded = true;
      this.loadPromise = null;
    }
  }

  private schedulePersist(): void {
    this.pendingPersist = true;
    if (this.persistTimer) {
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      if (!this.pendingPersist) {
        return;
      }
      this.pendingPersist = false;
      void this.persistRecords();
    }, 1000);
  }

  private async persistRecords(): Promise<void> {
    await this.ensureLoaded();
    const payload: ToolMetricsStoragePayload = {
      version: 1,
      records: {},
    };

    for (const [toolId, record] of this.records.entries()) {
      payload.records[toolId] = {
        ...record,
        recentDurations: record.recentDurations.slice(-MAX_RECENT_SAMPLES),
      };
    }

    try {
      await this.storageManager.put(STORAGE_DB, STORAGE_KEY, payload);
    } catch (error) {
      console.warn('⚠️ [ToolMetricsService] Failed to persist tool metrics:', error);
    }
  }
}
