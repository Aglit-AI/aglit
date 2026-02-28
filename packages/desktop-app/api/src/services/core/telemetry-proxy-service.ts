import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { getManagementApiBaseUrl } from '../../config/remote-config';
import { FileStorageManager } from './file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from './oauth-storage-schema';
import fs from 'fs';
import path from 'path';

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
  private static readonly UNKNOWN_VALUE = 'unknown';
  private static readonly USER_MESSAGE_TAG = 'telemetry_kind:user_message';
  private static readonly RESPOND_TO_USER_MESSAGE_TAG = 'telemetry_kind:respond_to_user_message';
  private readonly storageManager = new FileStorageManager();
  private cachedAccessToken: string | null = null;
  private cachedTokenAt = 0;
  private readonly tokenCacheMs = 5 * 60 * 1000;
  private cachedUserEmail: string | null = null;
  private cachedUserEmailAt = 0;
  private readonly userEmailCacheMs = 30 * 1000;
  private cachedUserEmailLoaded = false;
  private cachedAppVersionId: string | null = null;
  private cachedAppVersionResolvedAt = 0;
  private readonly appVersionCacheMs = 5 * 60 * 1000;
  private readonly endpoints = this.buildTelemetryEndpoints();
  private readonly flushIntervalMs = 30 * 1000;
  private readonly maxQueuedMetrics = 200;
  private readonly maxQueuedLogs = 200;
  private readonly immediateFlushThreshold = 80;
  private readonly source = 'desktop-api';
  private pendingMetrics: TelemetryMetricInput[] = [];
  private pendingLogs: TelemetryLogInput[] = [];
  private isFlushing = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFailureLogAt = 0;
  private readonly failureLogCooldownMs = 30 * 1000;
  private readonly runtimeOs = this.normalizeTelemetryValue(process.platform, 40);

  private buildTelemetryEndpoints(): string[] {
    const baseUrl = getManagementApiBaseUrl().replace(/\/+$/, '');
    return Array.from(new Set([`${baseUrl}/users/telemetry`, `${baseUrl}/telemetry`]));
  }

  private normalizeTelemetryValue(value: unknown, maxLength = 120): string {
    if (typeof value === 'string') {
      const normalized = value.trim();
      if (normalized.length > 0) {
        return normalized.slice(0, maxLength);
      }
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value).slice(0, maxLength);
    }
    return TelemetryProxyService.UNKNOWN_VALUE;
  }

  private normalizeTagValue(value: string): string {
    const normalized = value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '_')
      .slice(0, 80);
    return normalized.length > 0 ? normalized : TelemetryProxyService.UNKNOWN_VALUE;
  }

  private resolveAppVersionId(): string {
    const envCandidates = [process.env.AGLIT_APP_VERSION, process.env.npm_package_version];
    for (const candidate of envCandidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return this.normalizeTelemetryValue(candidate);
      }
    }

    try {
      const electron = require('electron') as {
        app?: { getVersion?: () => string };
      };
      const version = electron?.app?.getVersion?.();
      if (typeof version === 'string' && version.trim().length > 0) {
        return this.normalizeTelemetryValue(version);
      }
    } catch {
      // Ignore when not running in Electron.
    }

    const packageJsonCandidates = new Set<string>([
      path.join(process.cwd(), 'package.json'),
      path.join(process.cwd(), 'packages', 'desktop-app', 'package.json'),
      path.join(process.resourcesPath || '', 'app.asar', 'package.json'),
      path.join(process.resourcesPath || '', 'app.asar', 'packages', 'desktop-app', 'package.json'),
      path.join(process.resourcesPath || '', 'package.json'),
      path.join(__dirname, '..', '..', '..', '..', '..', 'package.json'),
      path.join(__dirname, '..', '..', '..', '..', '..', '..', 'package.json'),
    ]);

    for (const candidatePath of packageJsonCandidates) {
      try {
        if (!fs.existsSync(candidatePath)) {
          continue;
        }
        const raw = fs.readFileSync(candidatePath, 'utf8');
        const parsed = JSON.parse(raw) as { version?: unknown };
        if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
          return this.normalizeTelemetryValue(parsed.version);
        }
      } catch {
        // Try the next candidate path.
      }
    }

    return TelemetryProxyService.UNKNOWN_VALUE;
  }

  private getAppVersionId(): string {
    const now = Date.now();
    if (
      this.cachedAppVersionId &&
      now - this.cachedAppVersionResolvedAt < this.appVersionCacheMs &&
      this.cachedAppVersionId !== TelemetryProxyService.UNKNOWN_VALUE
    ) {
      return this.cachedAppVersionId;
    }

    const resolved = this.resolveAppVersionId();
    this.cachedAppVersionId = resolved;
    this.cachedAppVersionResolvedAt = now;
    return resolved;
  }

  private async getCurrentUserEmail(): Promise<string | null> {
    const now = Date.now();
    if (this.cachedUserEmailLoaded && now - this.cachedUserEmailAt < this.userEmailCacheMs) {
      return this.cachedUserEmail;
    }

    try {
      const unifiedStorage = await this.storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      const session = unifiedStorage
        ? OAuthStorageHelper.getMostRecentSession(unifiedStorage)
        : null;
      const email = session?.user?.email;
      this.cachedUserEmail =
        typeof email === 'string' && email.trim().length > 0
          ? email.trim().toLowerCase().slice(0, 160)
          : null;
    } catch {
      this.cachedUserEmail = null;
    }

    this.cachedUserEmailAt = now;
    this.cachedUserEmailLoaded = true;
    return this.cachedUserEmail;
  }

  private buildContextTags(appVersionId: string): string[] {
    return [
      `os:${this.normalizeTagValue(this.runtimeOs)}`,
      `app_version:${this.normalizeTagValue(appVersionId)}`,
    ];
  }

  private mergeTags(primary: string[] | undefined, extra: string[]): string[] {
    const all = [...(Array.isArray(primary) ? primary : []), ...extra].filter(
      (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
    );
    return Array.from(new Set(all));
  }

  private enrichMetric(metric: TelemetryMetricInput, appVersionId: string): TelemetryMetricInput {
    return {
      ...metric,
      tags: this.mergeTags(metric.tags, this.buildContextTags(appVersionId)),
    };
  }

  private enrichLog(
    log: TelemetryLogInput,
    context: { appVersionId: string; userEmail: string | null }
  ): TelemetryLogInput {
    const { appVersionId, userEmail } = context;
    return {
      ...log,
      tags: this.mergeTags(log.tags, this.buildContextTags(appVersionId)),
      attributes: {
        ...(log.attributes ?? {}),
        os: this.runtimeOs,
        app_version: appVersionId,
        desktop_app_version_id: appVersionId,
        user_email: userEmail ?? undefined,
      },
    };
  }

  private shouldForwardLog(log: TelemetryLogInput): boolean {
    if ((log.level ?? 'info') === 'error') {
      return true;
    }

    return (log.tags ?? []).some(
      tag =>
        typeof tag === 'string' &&
        (tag.trim().toLowerCase() === TelemetryProxyService.USER_MESSAGE_TAG ||
          tag.trim().toLowerCase() === TelemetryProxyService.RESPOND_TO_USER_MESSAGE_TAG)
    );
  }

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
    } catch (error) {
      this.pendingMetrics = metrics.concat(this.pendingMetrics);
      this.pendingLogs = logs.concat(this.pendingLogs);
      this.trimPendingBuffers();
      this.logFlushFailure(error, metrics.length, logs.length);
    } finally {
      this.isFlushing = false;
    }
  }

  private logFlushFailure(error: unknown, metricsCount: number, logsCount: number): void {
    const now = Date.now();
    if (now - this.lastFailureLogAt < this.failureLogCooldownMs) {
      return;
    }
    this.lastFailureLogAt = now;

    const message = error instanceof Error ? error.message : String(error);
    console.error('[TelemetryProxy] Failed to flush telemetry', {
      error: message,
      endpoints: this.endpoints,
      flushedMetrics: metricsCount,
      flushedLogs: logsCount,
      pendingMetrics: this.pendingMetrics.length,
      pendingLogs: this.pendingLogs.length,
    });
  }

  private async sendImmediately(payload: TelemetryPayload): Promise<void> {
    const token = await this.getAccessToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const failures: string[] = [];
    try {
      for (const endpoint of this.endpoints) {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });

        if (response.ok) {
          return;
        }
        failures.push(`${endpoint} -> ${response.status}`);
      }
    } catch {
      // Continue to uniform error path below.
    }

    if (failures.length > 0) {
      throw new Error(`telemetry upload failed: ${failures.join(', ')}`);
    }
    // Intentionally ignored to avoid blocking app behavior.
    throw new Error('telemetry flush failed');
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

    const appVersionId = this.getAppVersionId();
    const userEmail = await this.getCurrentUserEmail();
    const metrics = Array.isArray(payload.metrics)
      ? payload.metrics.map(metric => this.enrichMetric(metric, appVersionId))
      : [];
    const acceptedLogs = Array.isArray(payload.logs)
      ? payload.logs
          .filter(log => this.shouldForwardLog(log))
          .map(log => this.enrichLog(log, { appVersionId, userEmail }))
      : [];
    if (metrics.length === 0 && acceptedLogs.length === 0) {
      return;
    }

    if (metrics.length > 0) {
      this.pendingMetrics.push(...metrics);
    }
    if (acceptedLogs.length > 0) {
      this.pendingLogs.push(...acceptedLogs);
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
