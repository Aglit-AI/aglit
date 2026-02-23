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
  private readonly endpoint = `${getManagementApiBaseUrl()}/users/me/telemetry`;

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
    const errorLogs = Array.isArray(payload.logs)
      ? payload.logs.filter(log => (log.level ?? 'info') === 'error')
      : [];
    const hasMetrics = Array.isArray(payload.metrics) && payload.metrics.length > 0;
    const hasLogs = errorLogs.length > 0;
    if (!hasMetrics && !hasLogs) {
      return;
    }

    const token = await this.getAccessToken();
    if (!token) {
      return;
    }

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...payload,
          logs: errorLogs,
        }),
      });

      if (response.status === 401) {
        this.cachedAccessToken = null;
      }
    } catch {
      // Never throw from telemetry.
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
