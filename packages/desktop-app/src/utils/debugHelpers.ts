/**
 * Debug helpers for performance profiling
 * Access via window.__debug in browser console
 */

import {
  getPerformanceStats,
  logPerformanceStats,
  resetPerformanceStats,
} from './performanceMonitor';

type RuntimeProcessSample = {
  pid: number;
  type: string;
  cpuPercentRaw: number;
  cpuPercentNormalized: number;
  workingSetMB: number;
  privateMB: number;
};

type RuntimeProfileSnapshot = {
  timestamp: string;
  cpuCoreCount: number;
  totalCpuPercentRaw: number;
  totalCpuPercentNormalized: number;
  processMetrics: RuntimeProcessSample[];
  topProcesses: RuntimeProcessSample[];
  windows: Array<{
    id: number;
    visible: boolean;
    focused: boolean;
    minimized: boolean;
    title: string;
    url: string;
  }>;
  systemIdleSeconds: number | null;
};

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    window.setTimeout(resolve, ms);
  });

const fetchRuntimeProfile = async (): Promise<RuntimeProfileSnapshot | null> => {
  const api = (window as any).electronAPI;
  if (!api) {
    console.warn('⚠️ [Debug] electronAPI unavailable');
    return null;
  }

  try {
    const response =
      (typeof api.getRuntimeProfile === 'function' ? await api.getRuntimeProfile() : null) ??
      (typeof api.invoke === 'function' ? await api.invoke('app:get-runtime-profile') : null);
    if (!response?.success || !response?.data) {
      console.warn('⚠️ [Debug] Runtime profile request failed:', response?.error ?? response);
      return null;
    }
    return response.data as RuntimeProfileSnapshot;
  } catch (error) {
    console.warn('⚠️ [Debug] Runtime profile request threw:', error);
    return null;
  }
};

// Enable React DevTools Profiler
if (typeof window !== 'undefined') {
  (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__?.on?.('renderer-attached', () => {
    console.log('🔍 [Debug] React DevTools attached - Profiler available');
  });
}

const debugHelpers = {
  /**
   * Log performance stats for all monitored components
   */
  logPerf() {
    console.log('📊 [Performance] Component Statistics:');
    logPerformanceStats();
  },

  /**
   * Get raw performance data
   */
  getPerf() {
    return getPerformanceStats();
  },

  /**
   * Reset all performance counters
   */
  resetPerf() {
    resetPerformanceStats();
  },

  /**
   * Find components that render most frequently
   */
  findHottestComponents(limit = 10) {
    const stats = getPerformanceStats();
    const sorted = Object.entries(stats)
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, limit);

    console.log(`🔥 [Performance] Top ${limit} most frequently rendered components:`);
    console.table(
      sorted.map(([name, data]) => ({
        Component: name,
        'Render Count': data.count,
        'Avg Time (ms)': data.avgTime,
        'Max Time (ms)': data.maxTime,
      }))
    );
    return sorted;
  },

  /**
   * Find slowest components
   */
  findSlowestComponents(limit = 10) {
    const stats = getPerformanceStats();
    const sorted = Object.entries(stats)
      .sort((a, b) => b[1].avgTime - a[1].avgTime)
      .slice(0, limit);

    console.log(`🐌 [Performance] Top ${limit} slowest components:`);
    console.table(
      sorted.map(([name, data]) => ({
        Component: name,
        'Render Count': data.count,
        'Avg Time (ms)': data.avgTime,
        'Max Time (ms)': data.maxTime,
      }))
    );
    return sorted;
  },

  /**
   * Monitor a specific component
   */
  watchComponent(name: string, duration = 10000) {
    console.log(`👀 [Debug] Watching ${name} for ${duration}ms...`);
    const initialStats = getPerformanceStats()[name];
    const initialCount = initialStats?.count || 0;

    setTimeout(() => {
      const finalStats = getPerformanceStats()[name];
      const finalCount = finalStats?.count || 0;
      const renderCount = finalCount - initialCount;

      console.log(`📊 [Debug] ${name} rendered ${renderCount} times in ${duration}ms`);
      if (finalStats) {
        console.table({
          Component: name,
          'Renders in Window': renderCount,
          'Total Renders': finalCount,
          'Avg Time (ms)': finalStats.avgTime,
          'Max Time (ms)': finalStats.maxTime,
        });
      }
    }, duration);
  },

  /**
   * Enable verbose logging for all performance events
   */
  enableVerboseLogging() {
    localStorage.setItem('AGLIT_VERBOSE_PERF', 'true');
    console.log('✅ [Debug] Verbose performance logging enabled. Reload to apply.');
  },

  /**
   * Disable verbose logging
   */
  disableVerboseLogging() {
    localStorage.removeItem('AGLIT_VERBOSE_PERF');
    console.log('✅ [Debug] Verbose performance logging disabled. Reload to apply.');
  },

  /**
   * Capture one runtime profile snapshot from Electron main process
   */
  async runtimeProfile() {
    const snapshot = await fetchRuntimeProfile();
    if (!snapshot) {
      return null;
    }

    console.log(
      `📈 [Runtime] ${snapshot.timestamp} | totalCPU(raw): ${snapshot.totalCpuPercentRaw}% | totalCPU(norm): ${snapshot.totalCpuPercentNormalized}% | idle: ${snapshot.systemIdleSeconds ?? 'n/a'}s`
    );
    console.table(
      snapshot.topProcesses.map(process => ({
        pid: process.pid,
        type: process.type,
        cpuRaw: process.cpuPercentRaw,
        cpuNorm: process.cpuPercentNormalized,
        workingSetMB: process.workingSetMB,
        privateMB: process.privateMB,
      }))
    );
    return snapshot;
  },

  /**
   * Sample runtime profile over time and aggregate top offenders.
   */
  async sampleRuntimeProfile(durationMs = 30000, intervalMs = 2000) {
    const safeDuration = Math.max(1000, durationMs);
    const safeInterval = Math.max(250, intervalMs);
    const iterations = Math.max(1, Math.floor(safeDuration / safeInterval));
    const snapshots: RuntimeProfileSnapshot[] = [];

    for (let index = 0; index < iterations; index += 1) {
      const snapshot = await fetchRuntimeProfile();
      if (snapshot) {
        snapshots.push(snapshot);
      }
      if (index < iterations - 1) {
        await sleep(safeInterval);
      }
    }

    if (snapshots.length === 0) {
      console.warn('⚠️ [Debug] No runtime profile samples collected');
      return null;
    }

    const aggregate = new Map<
      string,
      {
        pid: number;
        type: string;
        cpuRawTotal: number;
        cpuRawMax: number;
        cpuNormTotal: number;
        workingSetMaxMB: number;
        samples: number;
      }
    >();

    for (const snapshot of snapshots) {
      for (const process of snapshot.processMetrics) {
        const key = `${process.pid}:${process.type}`;
        const current = aggregate.get(key);
        if (!current) {
          aggregate.set(key, {
            pid: process.pid,
            type: process.type,
            cpuRawTotal: process.cpuPercentRaw,
            cpuRawMax: process.cpuPercentRaw,
            cpuNormTotal: process.cpuPercentNormalized,
            workingSetMaxMB: process.workingSetMB,
            samples: 1,
          });
          continue;
        }
        current.cpuRawTotal += process.cpuPercentRaw;
        current.cpuNormTotal += process.cpuPercentNormalized;
        current.cpuRawMax = Math.max(current.cpuRawMax, process.cpuPercentRaw);
        current.workingSetMaxMB = Math.max(current.workingSetMaxMB, process.workingSetMB);
        current.samples += 1;
      }
    }

    const sorted = Array.from(aggregate.values())
      .map(entry => ({
        pid: entry.pid,
        type: entry.type,
        avgCpuRaw: Number((entry.cpuRawTotal / entry.samples).toFixed(1)),
        peakCpuRaw: Number(entry.cpuRawMax.toFixed(1)),
        avgCpuNorm: Number((entry.cpuNormTotal / entry.samples).toFixed(1)),
        peakWorkingSetMB: entry.workingSetMaxMB,
        samples: entry.samples,
      }))
      .sort((a, b) => b.avgCpuRaw - a.avgCpuRaw);

    const totalCpuAvgRaw =
      snapshots.reduce((sum, snapshot) => sum + snapshot.totalCpuPercentRaw, 0) / snapshots.length;
    const totalCpuAvgNorm =
      snapshots.reduce((sum, snapshot) => sum + snapshot.totalCpuPercentNormalized, 0) /
      snapshots.length;
    const windowsLatest = snapshots[snapshots.length - 1]?.windows ?? [];

    console.log(
      `📈 [Runtime] sampled ${snapshots.length} snapshot(s) over ${safeDuration}ms | avg totalCPU(raw): ${totalCpuAvgRaw.toFixed(1)}% | avg totalCPU(norm): ${totalCpuAvgNorm.toFixed(1)}%`
    );
    console.table(sorted.slice(0, 12));
    console.table(
      windowsLatest.map(windowState => ({
        id: windowState.id,
        focused: windowState.focused,
        visible: windowState.visible,
        minimized: windowState.minimized,
        title: windowState.title,
      }))
    );

    return {
      summary: {
        samples: snapshots.length,
        avgTotalCpuRaw: Number(totalCpuAvgRaw.toFixed(1)),
        avgTotalCpuNorm: Number(totalCpuAvgNorm.toFixed(1)),
      },
      topProcesses: sorted,
      windows: windowsLatest,
      snapshots,
    };
  },

  /**
   * Help menu
   */
  help() {
    console.log(`
🔍 Aglit AI Debug Helpers
=========================

Available commands:

  __debug.logPerf()                    - Show performance stats for all components
  __debug.findHottestComponents(10)    - Find components that render most frequently
  __debug.findSlowestComponents(10)    - Find slowest rendering components
  __debug.watchComponent('Name', 10000) - Monitor a component for 10 seconds
  __debug.resetPerf()                  - Reset all performance counters
  __debug.enableVerboseLogging()       - Enable detailed performance logs
  __debug.disableVerboseLogging()      - Disable detailed performance logs
  __debug.runtimeProfile()             - Capture one Electron runtime profile snapshot
  __debug.sampleRuntimeProfile(30000, 2000) - Sample process CPU/memory for 30s

Examples:

  // Find what's rendering too much
  __debug.findHottestComponents()

  // Find what's slow
  __debug.findSlowestComponents()

  // Watch a specific component
  __debug.watchComponent('ChatDialog', 5000)

  // Sample process-level runtime profile for heat debugging
  __debug.sampleRuntimeProfile(30000, 2000)

  // View raw performance data
  __performanceMonitor.getStats()
    `);
  },
};

// Expose to window for console access (development only)
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as any).__debug = debugHelpers;
}
