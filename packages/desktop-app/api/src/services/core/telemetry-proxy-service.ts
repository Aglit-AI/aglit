import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { getManagementApiBaseUrl } from '../../config/remote-config';
import { FileStorageManager } from './file-storage-manager';

export type TelemetryMetricType = 'count' | 'gauge' | 'rate' | 'distribution';

export interface TelemetryMetricInput {
  metric: string;
  type: TelemetryMetricType;
  value: number;
  tags?: string[];
}

export interface TelemetryLogInput {
  message: string;
  level?: 'info' | 'warn' | 'error';
  tags?: string[];
  attributes?: Record<string, unknown>;
}

interface TelemetryPayload {
  source: string;
  metrics?: TelemetryMetricInput[];
  logs?: TelemetryLogInput[];
}

class TelemetryProxyService {
  private readonly storageManager = new FileStorageManager();
  private cachedAccessToken: string | null = null;
  private cachedTokenAt = 0;
  private readonly tokenCacheMs = 5 * 60 * 1000;
  private readonly endpoint = `${getManagementApiBaseUrl()}/telemetry`;
  private readonly flushIntervalMs = 30 * 1000;
  private readonly maxQueuedMetrics = 200;
  private readonly maxQueuedLogs = 200;
  private readonly immediateFlushThreshold = 80;
  private readonly source = 'desktop-api';
  private pendingMetrics: TelemetryMetricInput[] = [];
  private pendingLogs: TelemetryLogInput[] = [];
  private isFlushing = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private startFlushLoop(): void {
    if (this.flushTimer) {
      return;
    }
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.flushIntervalMs);
    if (typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref();
    }
  }

  private trimPendingBuffers(): void {
    if (this.pendingMetrics.length > this.maxQueuedMetrics) {
      this.pendingMetrics = this.pendingMetrics.slice(-this.maxQueuedMetrics);
    }
    if (this.pendingLogs.length > this.maxQueuedLogs) {
      this.pendingLogs = this.pendingLogs.slice(-this.maxQueuedLogs);
    }
  }

  private async flush(): Promise<void> {
    if (this.isFlushing) {
      return;
    }

    const payload: TelemetryPayload = {
      source: this.source,
      metrics: [],
      logs: [],
    };

    if (this.pendingMetrics.length === 0 && this.pendingLogs.length === 0) {
      return;
    }

    this.isFlushing = true;
    const metrics = this.pendingMetrics;
    const logs = this.pendingLogs;
    this.pendingMetrics = [];
    this.pendingLogs = [];

    payload.metrics = metrics;
    payload.logs = logs;

    try {
      await this.sendImmediately(payload);
      return;
    } catch {
      this.pendingMetrics = metrics.concat(this.pendingMetrics);
      this.pendingLogs = logs.concat(this.pendingLogs);
      this.trimPendingBuffers();
    } finally {
      this.isFlushing = false;
    }
  }

  private async sendImmediately(payload: TelemetryPayload): Promise<void> {
    const token = await this.getAccessToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`telemetry upload failed: ${response.status}`);
      }
    } catch {
      // Intentionally ignored to avoid blocking app behavior.
      throw new Error('telemetry flush failed');
    }
  }

  private async getAccessToken(): Promise<string | null> {
    const now = Date.now();
    if (this.cachedAccessToken && now - this.cachedTokenAt < this.tokenCacheMs) {
      return this.cachedAccessToken;
    }

    const token = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(this.storageManager);
    if (!token) {
      return null;
    }
    this.cachedAccessToken = token;
    this.cachedTokenAt = now;
    return token;
  }

  async send(payload: TelemetryPayload): Promise<void> {
    this.startFlushLoop();

    const metrics = Array.isArray(payload.metrics) ? payload.metrics : [];
    const errorLogs = Array.isArray(payload.logs)
      ? payload.logs.filter(log => (log.level ?? 'info') === 'error')
      : [];
    if (metrics.length === 0 && errorLogs.length === 0) {
      return;
    }

    if (metrics.length > 0) {
      this.pendingMetrics.push(...metrics);
    }
    if (errorLogs.length > 0) {
      this.pendingLogs.push(...errorLogs);
    }
    this.trimPendingBuffers();

    if (
      this.pendingMetrics.length >= this.immediateFlushThreshold ||
      this.pendingLogs.length >= this.immediateFlushThreshold
    ) {
      void this.flush().catch(() => undefined);
      return;
    }
  }
}

let singleton: TelemetryProxyService | null = null;

export const getTelemetryProxyService = (): TelemetryProxyService => {
  if (!singleton) {
    singleton = new TelemetryProxyService();
  }
  return singleton;
};
