/**
 * Debug helpers for performance profiling
 * Access via window.__debug in browser console
 */

import {
  getPerformanceStats,
  logPerformanceStats,
  resetPerformanceStats,
} from './performanceMonitor';

// Enable React DevTools Profiler
if (typeof window !== 'undefined') {
  (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__?.on?.('renderer-attached', () => {
    console.log('🔍 [Debug] React DevTools attached - Profiler available');
  });
}

export const debugHelpers = {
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

Examples:

  // Find what's rendering too much
  __debug.findHottestComponents()

  // Find what's slow
  __debug.findSlowestComponents()

  // Watch a specific component
  __debug.watchComponent('SessionDialog', 5000)

  // View raw performance data
  __performanceMonitor.getStats()
    `);
  },
};

// Expose to window for console access (development only)
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as any).__debug = debugHelpers;
  console.log(
    '🔍 [Debug] Performance debugging tools available. Type __debug.help() for commands.'
  );
}
