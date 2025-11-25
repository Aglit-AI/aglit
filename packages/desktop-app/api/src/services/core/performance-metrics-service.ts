import { singleton } from 'tsyringe';
import { EventEmitter } from 'events';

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

@singleton()
export class PerformanceMetricsService extends EventEmitter {
  private metrics: Map<string, PerformanceMetric[]> = new Map();
  private memorySnapshots: MemoryMetric[] = [];
  private maxMetricsPerName = 1000; // Keep last 1000 metrics per name
  private maxMemorySnapshots = 100;
  private isEnabled = PERF_ENABLED;

  constructor() {
    super();
    if (PERF_ENABLED) {
      this.startMemoryMonitoring();
    }
  }

  /**
   * Start monitoring memory usage at regular intervals
   */
  private startMemoryMonitoring() {
    // Take memory snapshot every 30 seconds
    setInterval(() => {
      this.recordMemorySnapshot();
    }, 30000);
  }

  /**
   * Record a single memory snapshot
   */
  private recordMemorySnapshot() {
    if (!this.isEnabled) return;

    const memUsage = process.memoryUsage();
    const snapshot: MemoryMetric = {
      heapUsed: memUsage.heapUsed,
      heapTotal: memUsage.heapTotal,
      external: memUsage.external,
      rss: memUsage.rss,
      timestamp: Date.now(),
    };

    this.memorySnapshots.push(snapshot);
    if (this.memorySnapshots.length > this.maxMemorySnapshots) {
      this.memorySnapshots.shift();
    }

    this.emit('memory', snapshot);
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

    this.metrics.set(name, existing);
    this.emit('metric', metric);

    // Warn on slow operations (> 100ms) only when AGLIT_PERF_LOGGING=1
    if (duration > 100 && process.env.AGLIT_PERF_LOGGING === '1') {
      console.warn(`[Performance] Slow operation: ${name} took ${duration.toFixed(2)}ms`, metadata);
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
