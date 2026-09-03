import { singleton } from 'tsyringe';
import { EventEmitter } from 'events';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { Session } from 'node:inspector';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { PathManager } from '../../utils/path-manager';

export interface PerformanceMetric {
  name: string;
  duration: number;
  timestamp: number;
  metadata?: Record<string, any>;
}

export interface PerformanceStats {
  count: number;
  totalDuration: number;
  avgDuration: number;
  minDuration: number;
  maxDuration: number;
  p50: number;
  p95: number;
  p99: number;
  lastCalled: number;
}

export interface MemoryMetric {
  heapUsed: number;
  heapTotal: number;
  external: number;
  rss: number;
  timestamp: number;
}

/**
 * Performance metrics service for backend instrumentation
 * Tracks method execution times, memory usage, and service health
 */
// Only enable performance metrics when AGLIT_PERF_LOGGING=1
const PERF_ENABLED = process.env.AGLIT_PERF_LOGGING === '1';
const ABNORMAL_RUNTIME_LOG_MAX_BYTES = 1024 * 1024;
const HEAP_SAMPLING_INTERVAL_BYTES = 1024 * 1024;
const HEAP_PROFILE_MAX_BYTES = 25 * 1024 * 1024;
const autoHeapProfileThresholdValue = process.env.AGLIT_AUTO_HEAP_PROFILE_RSS_MB;
const parsedAutoHeapProfileThreshold =
  autoHeapProfileThresholdValue === undefined ? 1024 : Number(autoHeapProfileThresholdValue);
const AUTO_HEAP_PROFILE_RSS_MB = Number.isFinite(parsedAutoHeapProfileThreshold)
  ? Math.max(0, parsedAutoHeapProfileThreshold)
  : 1024;
const autoHeapUsedProfileThresholdValue = process.env.AGLIT_AUTO_HEAP_PROFILE_HEAP_MB;
const parsedAutoHeapUsedProfileThreshold =
  autoHeapUsedProfileThresholdValue === undefined ? 768 : Number(autoHeapUsedProfileThresholdValue);
const AUTO_HEAP_PROFILE_HEAP_MB = Number.isFinite(parsedAutoHeapUsedProfileThreshold)
  ? Math.max(0, parsedAutoHeapUsedProfileThreshold)
  : 768;

type DisposablePerformanceMetricsService = {
  dispose: () => void;
};

const performanceMetricsRegistry = globalThis as typeof globalThis & {
  __AGLIT_PERFORMANCE_METRICS_SERVICES__?: Set<DisposablePerformanceMetricsService>;
};
const performanceMetricsServiceInstances =
  performanceMetricsRegistry.__AGLIT_PERFORMANCE_METRICS_SERVICES__ ??
  new Set<DisposablePerformanceMetricsService>();
performanceMetricsRegistry.__AGLIT_PERFORMANCE_METRICS_SERVICES__ =
  performanceMetricsServiceInstances;

/** Dispose every live instance, including instances orphaned by an HMR cache reset. */
export function disposeAllPerformanceMetricsServices(): void {
  for (const service of Array.from(performanceMetricsServiceInstances)) {
    service.dispose();
  }
}

@singleton()
export class PerformanceMetricsService extends EventEmitter {
  private metrics: Map<string, PerformanceMetric[]> = new Map();
  private memorySnapshots: MemoryMetric[] = [];
  private maxMetricsPerName = 256;
  private maxMetricNames = 250;
  private maxMemorySnapshots = 100;
  private isEnabled = PERF_ENABLED;
  private readonly eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
  private previousEventLoopUtilization = performance.eventLoopUtilization();
  private abnormalLogWrite: Promise<void> = Promise.resolve();
  private heapSamplingSession: Session | null = null;
  private heapSamplingReady: Promise<void> | null = null;
  private heapProfileCaptured = false;
  private memoryMonitoringTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor() {
    super();
    performanceMetricsServiceInstances.add(this);
    this.eventLoopDelay.enable();
    this.startMemoryMonitoring();
    if (AUTO_HEAP_PROFILE_RSS_MB > 0 || AUTO_HEAP_PROFILE_HEAP_MB > 0) {
      this.heapSamplingReady = this.startHeapSampling();
    }
    if (process.env.AGLIT_AUTO_PROFILE === '1') {
      void this.captureStartupCpuProfile();
    }
  }

  /**
   * Start monitoring memory usage at regular intervals
   */
  private startMemoryMonitoring() {
    if (this.memoryMonitoringTimer) {
      clearInterval(this.memoryMonitoringTimer);
    }
    // Take memory snapshot every 30 seconds
    this.memoryMonitoringTimer = setInterval(() => {
      this.recordMemorySnapshot();
    }, 30000);
    this.memoryMonitoringTimer.unref();
  }

  /**
   * Record a single memory snapshot
   */
  private recordMemorySnapshot() {
    if (this.disposed) return;

    const memUsage = process.memoryUsage();
    const snapshot: MemoryMetric = {
      heapUsed: memUsage.heapUsed,
      heapTotal: memUsage.heapTotal,
      external: memUsage.external,
      rss: memUsage.rss,
      timestamp: Date.now(),
    };

    if (this.isEnabled) {
      this.memorySnapshots.push(snapshot);
      if (this.memorySnapshots.length > this.maxMemorySnapshots) {
        this.memorySnapshots.shift();
      }
      this.emit('memory', snapshot);
    }
    const elu = performance.eventLoopUtilization(this.previousEventLoopUtilization);
    this.previousEventLoopUtilization = performance.eventLoopUtilization();
    const p99DelayMs = this.eventLoopDelay.percentile(99) / 1_000_000;
    const maxDelayMs = this.eventLoopDelay.max / 1_000_000;
    this.eventLoopDelay.reset();
    const rssMb = memUsage.rss / 1024 / 1024;
    const heapUsedMb = memUsage.heapUsed / 1024 / 1024;
    const isAbnormal =
      rssMb >= 1024 || heapUsedMb >= 768 || p99DelayMs >= 100 || elu.utilization >= 0.9;
    if (this.isEnabled || isAbnormal) {
      const diagnostic = {
        timestamp: new Date(snapshot.timestamp).toISOString(),
        pid: process.pid,
        generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
        rssMb: Number(rssMb.toFixed(1)),
        heapUsedMb: Number((memUsage.heapUsed / 1024 / 1024).toFixed(1)),
        heapTotalMb: Number((memUsage.heapTotal / 1024 / 1024).toFixed(1)),
        externalMb: Number((memUsage.external / 1024 / 1024).toFixed(1)),
        arrayBuffersMb: Number((memUsage.arrayBuffers / 1024 / 1024).toFixed(1)),
        eventLoopUtilization: Number(elu.utilization.toFixed(3)),
        eventLoopDelayP99Ms: Number(p99DelayMs.toFixed(1)),
        eventLoopDelayMaxMs: Number(maxDelayMs.toFixed(1)),
      };
      console.warn('[RuntimePerformance]', JSON.stringify(diagnostic));
      if (isAbnormal) this.enqueueAbnormalRuntimeLog(diagnostic);
    }
    const rssThresholdReached = AUTO_HEAP_PROFILE_RSS_MB > 0 && rssMb >= AUTO_HEAP_PROFILE_RSS_MB;
    const heapThresholdReached =
      AUTO_HEAP_PROFILE_HEAP_MB > 0 && heapUsedMb >= AUTO_HEAP_PROFILE_HEAP_MB;
    if (rssThresholdReached || heapThresholdReached) void this.captureHeapSamplingProfile();
  }

  private enqueueAbnormalRuntimeLog(diagnostic: Record<string, unknown>): void {
    this.abnormalLogWrite = this.abnormalLogWrite
      .catch(() => undefined)
      .then(async () => {
        const logsDirectory = PathManager.getHelperLogDirectory();
        const logPath = path.join(logsDirectory, 'runtime-performance.jsonl');
        await fs.mkdir(logsDirectory, { recursive: true });
        const size = await fs
          .stat(logPath)
          .then(stat => stat.size)
          .catch(() => 0);
        if (size >= ABNORMAL_RUNTIME_LOG_MAX_BYTES) {
          await fs.rename(logPath, `${logPath}.1`).catch(() => undefined);
        }
        await fs.appendFile(logPath, `${JSON.stringify(diagnostic)}\n`, 'utf8');
      })
      .catch(error => {
        console.warn('[RuntimePerformance] Failed to persist bounded diagnostics:', error);
      });
  }

  private async startHeapSampling(): Promise<void> {
    const inspector = new Session();
    try {
      inspector.connect();
      await new Promise<void>((resolve, reject) => {
        inspector.post(
          'HeapProfiler.startSampling',
          { samplingInterval: HEAP_SAMPLING_INTERVAL_BYTES },
          error => (error ? reject(error) : resolve())
        );
      });
      if (this.disposed) {
        inspector.disconnect();
        return;
      }
      this.heapSamplingSession = inspector;
    } catch (error) {
      try {
        inspector.disconnect();
      } catch {}
      console.warn('[RuntimePerformance] Heap sampling unavailable:', error);
    }
  }

  private async captureHeapSamplingProfile(): Promise<void> {
    if (this.disposed || this.heapProfileCaptured) return;
    this.heapProfileCaptured = true;
    await this.heapSamplingReady;
    const inspector = this.heapSamplingSession;
    if (!inspector) return;
    try {
      const result = await new Promise<{ profile: unknown }>((resolve, reject) => {
        inspector.post('HeapProfiler.stopSampling', (error, value) =>
          error ? reject(error) : resolve(value as { profile: unknown })
        );
      });
      const serialized = JSON.stringify(result.profile);
      const size = Buffer.byteLength(serialized);
      if (size > HEAP_PROFILE_MAX_BYTES) {
        throw new Error(`sampled heap profile exceeded ${HEAP_PROFILE_MAX_BYTES} bytes`);
      }
      const logsDirectory = PathManager.getHelperLogDirectory();
      await fs.mkdir(logsDirectory, { recursive: true });
      const profilePath = path.join(
        logsDirectory,
        `heap-sampling-${process.pid}-${Date.now()}.heapprofile`
      );
      await fs.writeFile(profilePath, serialized);
      console.warn(`[RuntimePerformance] Sampled heap profile written to ${profilePath}`);
    } catch (error) {
      console.warn('[RuntimePerformance] Sampled heap profile capture failed:', error);
    } finally {
      inspector.disconnect();
      this.heapSamplingSession = null;
    }
  }

  /** Release timers and inspector state before the DI container drops this singleton. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.memoryMonitoringTimer) {
      clearInterval(this.memoryMonitoringTimer);
      this.memoryMonitoringTimer = null;
    }
    this.eventLoopDelay.disable();

    const inspector = this.heapSamplingSession;
    this.heapSamplingSession = null;
    if (inspector) {
      try {
        inspector.disconnect();
      } catch {}
    }

    this.removeAllListeners();
    performanceMetricsServiceInstances.delete(this);
  }

  /**
   * Record a performance metric
   */
  recordMetric(name: string, duration: number, metadata?: Record<string, any>) {
    if (!this.isEnabled) return;

    const metric: PerformanceMetric = {
      name,
      duration,
      timestamp: Date.now(),
      metadata,
    };

    const existing = this.metrics.get(name) || [];
    existing.push(metric);

    // Trim to max size
    if (existing.length > this.maxMetricsPerName) {
      existing.shift();
    }

    if (!this.metrics.has(name) && this.metrics.size >= this.maxMetricNames) {
      const oldestName = this.metrics.keys().next().value as string | undefined;
      if (oldestName) this.metrics.delete(oldestName);
    }
    this.metrics.set(name, existing);
    this.emit('metric', metric);

    // Warn on slow operations (> 100ms) only when AGLIT_PERF_LOGGING=1
    if (duration > 100 && process.env.AGLIT_PERF_LOGGING === '1') {
      console.warn(`[Performance] Slow operation: ${name} took ${duration.toFixed(2)}ms`, metadata);
    }
  }

  private async captureStartupCpuProfile(): Promise<void> {
    const durationMs = Math.min(
      120_000,
      Math.max(5_000, Number(process.env.AGLIT_AUTO_PROFILE_DURATION_MS) || 30_000)
    );
    const inspector = new Session();
    const post = <T>(method: string): Promise<T> =>
      new Promise((resolve, reject) => {
        inspector.post(method, (error, result) => {
          if (error) reject(error);
          else resolve(result as T);
        });
      });
    try {
      inspector.connect();
      await post('Profiler.enable');
      await post('Profiler.start');
      await new Promise(resolve => {
        const timer = setTimeout(resolve, durationMs);
        timer.unref();
      });
      const result = await post<{ profile: unknown }>('Profiler.stop');
      const logsDirectory = PathManager.getHelperLogDirectory();
      await fs.mkdir(logsDirectory, { recursive: true });
      const profilePath = path.join(
        logsDirectory,
        `cpu-profile-${process.pid}-${Date.now()}.cpuprofile`
      );
      await fs.writeFile(profilePath, JSON.stringify(result.profile));
      console.warn(`[RuntimePerformance] CPU profile written to ${profilePath}`);
    } catch (error) {
      console.warn('[RuntimePerformance] CPU profile capture failed:', error);
    } finally {
      inspector.disconnect();
    }
  }

  /**
   * Time a function execution
   */
  async time<T>(name: string, fn: () => Promise<T>, metadata?: Record<string, any>): Promise<T> {
    const start = performance.now();
    try {
      const result = await fn();
      const duration = performance.now() - start;
      this.recordMetric(name, duration, metadata);
      return result;
    } catch (error) {
      const duration = performance.now() - start;
      this.recordMetric(name, duration, { ...metadata, error: true });
      throw error;
    }
  }

  /**
   * Time a synchronous function execution
   */
  timeSync<T>(name: string, fn: () => T, metadata?: Record<string, any>): T {
    const start = performance.now();
    try {
      const result = fn();
      const duration = performance.now() - start;
      this.recordMetric(name, duration, metadata);
      return result;
    } catch (error) {
      const duration = performance.now() - start;
      this.recordMetric(name, duration, { ...metadata, error: true });
      throw error;
    }
  }

  /**
   * Get statistics for a specific metric name
   */
  getStats(name: string): PerformanceStats | null {
    const metrics = this.metrics.get(name);
    if (!metrics || metrics.length === 0) return null;

    const durations = metrics.map(m => m.duration).sort((a, b) => a - b);
    const count = durations.length;
    const totalDuration = durations.reduce((sum, d) => sum + d, 0);

    return {
      count,
      totalDuration,
      avgDuration: totalDuration / count,
      minDuration: durations[0],
      maxDuration: durations[count - 1],
      p50: durations[Math.floor(count * 0.5)],
      p95: durations[Math.floor(count * 0.95)],
      p99: durations[Math.floor(count * 0.99)],
      lastCalled: metrics[metrics.length - 1].timestamp,
    };
  }

  /**
   * Get all statistics grouped by service/method
   */
  getAllStats(): Record<string, PerformanceStats> {
    const allStats: Record<string, PerformanceStats> = {};

    for (const name of this.metrics.keys()) {
      const stats = this.getStats(name);
      if (stats) {
        allStats[name] = stats;
      }
    }

    return allStats;
  }

  /**
   * Get memory usage statistics
   */
  getMemoryStats() {
    if (this.memorySnapshots.length === 0) {
      return null;
    }

    const latest = this.memorySnapshots[this.memorySnapshots.length - 1];
    const heapUsedMB = latest.heapUsed / 1024 / 1024;
    const heapTotalMB = latest.heapTotal / 1024 / 1024;
    const rssMB = latest.rss / 1024 / 1024;

    // Calculate growth over time
    const first = this.memorySnapshots[0];
    const heapGrowthMB = (latest.heapUsed - first.heapUsed) / 1024 / 1024;
    const timespanMinutes = (latest.timestamp - first.timestamp) / 1000 / 60;

    return {
      current: {
        heapUsedMB: parseFloat(heapUsedMB.toFixed(2)),
        heapTotalMB: parseFloat(heapTotalMB.toFixed(2)),
        heapUtilization: parseFloat(((heapUsedMB / heapTotalMB) * 100).toFixed(2)),
        rssMB: parseFloat(rssMB.toFixed(2)),
      },
      growth: {
        heapGrowthMB: parseFloat(heapGrowthMB.toFixed(2)),
        timespanMinutes: parseFloat(timespanMinutes.toFixed(2)),
        growthRateMBPerHour: parseFloat(((heapGrowthMB / timespanMinutes) * 60).toFixed(2)),
      },
      snapshots: this.memorySnapshots,
    };
  }

  /**
   * Get top N slowest operations
   */
  getSlowestOperations(limit = 20): Array<{ name: string; metric: PerformanceMetric }> {
    const allMetrics: Array<{ name: string; metric: PerformanceMetric }> = [];

    for (const [name, metrics] of this.metrics.entries()) {
      for (const metric of metrics) {
        allMetrics.push({ name, metric });
      }
    }

    return allMetrics.sort((a, b) => b.metric.duration - a.metric.duration).slice(0, limit);
  }

  /**
   * Get operations exceeding a duration threshold
   */
  getSlowOperations(thresholdMs = 100): Array<{ name: string; metric: PerformanceMetric }> {
    const slowOps: Array<{ name: string; metric: PerformanceMetric }> = [];

    for (const [name, metrics] of this.metrics.entries()) {
      for (const metric of metrics) {
        if (metric.duration > thresholdMs) {
          slowOps.push({ name, metric });
        }
      }
    }

    return slowOps.sort((a, b) => b.metric.duration - a.metric.duration);
  }

  /**
   * Clear all metrics
   */
  clear() {
    this.metrics.clear();
    this.memorySnapshots = [];
  }

  /**
   * Enable/disable metrics collection
   */
  setEnabled(enabled: boolean) {
    this.isEnabled = enabled;
    if (!enabled) {
      this.clear();
    }
  }

  /**
   * Export metrics for analysis
   */
  exportMetrics() {
    return {
      timestamp: Date.now(),
      stats: this.getAllStats(),
      memory: this.getMemoryStats(),
      slowestOps: this.getSlowestOperations(),
      slowOps: this.getSlowOperations(),
    };
  }
}

/**
 * Decorator for timing method execution
 * Usage: @TimedMethod('ServiceName.methodName')
 */
export function TimedMethod(metricName?: string) {
  return function (target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value;
    const name = metricName || `${target.constructor.name}.${propertyKey}`;

    descriptor.value = async function (...args: any[]) {
      const service = this as any;

      // Try to get PerformanceMetricsService from the instance or container
      let metricsService: PerformanceMetricsService | undefined;
      if (service.performanceMetrics) {
        metricsService = service.performanceMetrics;
      }

      if (metricsService) {
        return metricsService.time(name, () => originalMethod.apply(this, args));
      } else {
        // Fallback: just execute without timing
        return originalMethod.apply(this, args);
      }
    };

    return descriptor;
  };
}

/**
 * Decorator for timing synchronous method execution
 */
export function TimedMethodSync(metricName?: string) {
  return function (target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value;
    const name = metricName || `${target.constructor.name}.${propertyKey}`;

    descriptor.value = function (...args: any[]) {
      const service = this as any;

      let metricsService: PerformanceMetricsService | undefined;
      if (service.performanceMetrics) {
        metricsService = service.performanceMetrics;
      }

      if (metricsService) {
        return metricsService.timeSync(name, () => originalMethod.apply(this, args));
      } else {
        return originalMethod.apply(this, args);
      }
    };

    return descriptor;
  };
}
