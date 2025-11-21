import { useEffect, useRef } from 'react';

/**
 * Performance monitoring utilities for React components
 * Can be enabled in development or production via environment variable
 */

// Allow enabling in production via env var
const isEnabled =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_PERFORMANCE_MONITORING === 'true';
const VERBOSE_STORAGE_KEY = 'AGLIT_VERBOSE_PERF';

const getStoredVerbosePreference = (): boolean => {
  if (typeof window === 'undefined' || !window?.localStorage) {
    return false;
  }
  try {
    return window.localStorage.getItem(VERBOSE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
};

const envWarnLimit = Number.parseInt(
  import.meta.env.VITE_PERFORMANCE_MONITOR_WARNINGS_PER_COMPONENT ?? '1',
  10
);
const defaultWarningsPerComponent = Number.isFinite(envWarnLimit) ? Math.max(0, envWarnLimit) : 1;
const forceVerboseLogging =
  import.meta.env.VITE_PERFORMANCE_VERBOSE_LOGGING === 'true' || getStoredVerbosePreference();
const warningsPerComponentLimit = forceVerboseLogging
  ? Number.POSITIVE_INFINITY
  : defaultWarningsPerComponent;
const isRealtimeLoggingEnabled = isEnabled && warningsPerComponentLimit > 0;
const componentWarningUsage = new Map<string, number>();

const logPerformanceWarning = (componentName: string, messageFactory: () => void) => {
  if (!isRealtimeLoggingEnabled) {
    return;
  }

  const currentUsage = componentWarningUsage.get(componentName) ?? 0;
  if (currentUsage >= warningsPerComponentLimit) {
    return;
  }

  componentWarningUsage.set(componentName, currentUsage + 1);
  messageFactory();

  if (
    Number.isFinite(warningsPerComponentLimit) &&
    componentWarningUsage.get(componentName) === warningsPerComponentLimit
  ) {
    console.warn(
      `⚠️ [Performance] Suppressing additional "${componentName}" warnings. Run __debug.enableVerboseLogging() for full output.`
    );
  }
};

// Track component render counts
const renderCounts = new Map<string, number>();
const renderTimes = new Map<string, number[]>();

// Track state updates
const stateUpdates = new Map<string, number>();
const stateUpdateTimes = new Map<string, number[]>();

// Track memory snapshots (if available)
interface MemorySnapshot {
  timestamp: number;
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

const memorySnapshots: MemorySnapshot[] = [];

export function useRenderCount(componentName: string) {
  if (!isEnabled) return;

  const count = renderCounts.get(componentName) || 0;
  renderCounts.set(componentName, count + 1);

  useEffect(() => {
    const newCount = renderCounts.get(componentName) || 0;
    if (newCount > 10 && newCount % 10 === 0) {
      logPerformanceWarning(componentName, () =>
        console.warn(`⚠️ [Performance] ${componentName} has rendered ${newCount} times`)
      );
    }
  });
}

export function useRenderTime(componentName: string) {
  if (!isEnabled) return;

  const startTime = useRef(performance.now());

  useEffect(() => {
    const endTime = performance.now();
    const renderTime = endTime - startTime.current;

    // Track render times
    const times = renderTimes.get(componentName) || [];
    times.push(renderTime);
    if (times.length > 100) times.shift(); // Keep last 100
    renderTimes.set(componentName, times);

    // Warn on slow renders (configurable threshold)
    const threshold = import.meta.env.VITE_PERFORMANCE_WARN_MS || 16;
    if (renderTime > threshold) {
      logPerformanceWarning(componentName, () =>
        console.warn(`🐌 [Performance] ${componentName} took ${renderTime.toFixed(2)}ms to render`)
      );
    }

    startTime.current = performance.now();
  });
}

export function usePerformanceMonitor(componentName: string) {
  if (!isEnabled) return;
  useRenderCount(componentName);
  useRenderTime(componentName);
}

/**
 * Track state updates for a component
 */
export function useStateUpdateMonitor(componentName: string, stateName: string) {
  if (!isEnabled) return;

  const key = `${componentName}.${stateName}`;
  const startTime = useRef(performance.now());

  useEffect(() => {
    const endTime = performance.now();
    const updateTime = endTime - startTime.current;

    const count = stateUpdates.get(key) || 0;
    stateUpdates.set(key, count + 1);

    const times = stateUpdateTimes.get(key) || [];
    times.push(updateTime);
    if (times.length > 100) times.shift();
    stateUpdateTimes.set(key, times);

    startTime.current = performance.now();
  });
}

/**
 * Take a memory snapshot (if performance.memory is available)
 */
export function takeMemorySnapshot() {
  if (!isEnabled) return;

  const memory = (performance as any).memory;
  if (memory) {
    const snapshot: MemorySnapshot = {
      timestamp: Date.now(),
      usedJSHeapSize: memory.usedJSHeapSize,
      totalJSHeapSize: memory.totalJSHeapSize,
      jsHeapSizeLimit: memory.jsHeapSizeLimit,
    };
    memorySnapshots.push(snapshot);
    if (memorySnapshots.length > 100) memorySnapshots.shift();
  }
}

export function getPerformanceStats() {
  const stats: Record<
    string,
    { count: number; avgTime: number; maxTime: number; minTime: number }
  > = {};

  for (const [component, times] of renderTimes.entries()) {
    if (times.length === 0) continue;

    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const max = Math.max(...times);
    const min = Math.min(...times);
    const count = renderCounts.get(component) || 0;

    stats[component] = {
      count,
      avgTime: parseFloat(avg.toFixed(2)),
      maxTime: parseFloat(max.toFixed(2)),
      minTime: parseFloat(min.toFixed(2)),
    };
  }

  return stats;
}

export function logPerformanceStats() {
  const stats = getPerformanceStats();
  console.table(stats);
}

export function resetPerformanceStats() {
  renderCounts.clear();
  renderTimes.clear();
  stateUpdates.clear();
  stateUpdateTimes.clear();
  memorySnapshots.length = 0;
  componentWarningUsage.clear();
  console.log('🧹 [Performance] Stats reset');
}

/**
 * Get memory statistics
 */
export function getMemoryStats() {
  if (memorySnapshots.length === 0) return null;

  const latest = memorySnapshots[memorySnapshots.length - 1];
  const first = memorySnapshots[0];

  return {
    current: {
      usedMB: (latest.usedJSHeapSize / 1024 / 1024).toFixed(2),
      totalMB: (latest.totalJSHeapSize / 1024 / 1024).toFixed(2),
      limitMB: (latest.jsHeapSizeLimit / 1024 / 1024).toFixed(2),
      utilization: ((latest.usedJSHeapSize / latest.totalJSHeapSize) * 100).toFixed(2) + '%',
    },
    growth: {
      usedMB: ((latest.usedJSHeapSize - first.usedJSHeapSize) / 1024 / 1024).toFixed(2),
      timespan: ((latest.timestamp - first.timestamp) / 1000 / 60).toFixed(2) + ' minutes',
    },
    snapshots: memorySnapshots,
  };
}

/**
 * Export all performance data for analysis
 */
export function exportPerformanceData() {
  return {
    timestamp: Date.now(),
    renderStats: getPerformanceStats(),
    memory: getMemoryStats(),
    stateUpdates: Object.fromEntries(stateUpdates),
    isEnabled,
  };
}

// Start memory monitoring if enabled
if (isEnabled && typeof window !== 'undefined') {
  // Take memory snapshot every 30 seconds
  setInterval(takeMemorySnapshot, 30000);
  takeMemorySnapshot(); // Take initial snapshot
}

// Expose to window for manual debugging
if (typeof window !== 'undefined') {
  (window as any).__performanceMonitor = {
    getStats: getPerformanceStats,
    logStats: logPerformanceStats,
    reset: resetPerformanceStats,
    getMemory: getMemoryStats,
    takeMemorySnapshot,
    export: exportPerformanceData,
    enabled: isEnabled,
  };
}
