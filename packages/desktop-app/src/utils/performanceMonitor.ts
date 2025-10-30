import { useEffect, useRef } from 'react';

/**
 * Performance monitoring utilities for React components
 * Only active in development mode
 */

const isDevelopment = import.meta.env.DEV;

// Track component render counts
const renderCounts = new Map<string, number>();
const renderTimes = new Map<string, number[]>();

export function useRenderCount(componentName: string) {
  if (!isDevelopment) return;

  const count = renderCounts.get(componentName) || 0;
  renderCounts.set(componentName, count + 1);

  useEffect(() => {
    const newCount = renderCounts.get(componentName) || 0;
    if (newCount > 10 && newCount % 10 === 0) {
      console.warn(`⚠️ [Performance] ${componentName} has rendered ${newCount} times`);
    }
  });
}

export function useRenderTime(componentName: string) {
  if (!isDevelopment) return;

  const startTime = useRef(performance.now());

  useEffect(() => {
    const endTime = performance.now();
    const renderTime = endTime - startTime.current;

    // Track render times
    const times = renderTimes.get(componentName) || [];
    times.push(renderTime);
    if (times.length > 100) times.shift(); // Keep last 100
    renderTimes.set(componentName, times);

    // Warn on slow renders
    if (renderTime > 16) {
      // 16ms = 60fps threshold
      console.warn(`🐌 [Performance] ${componentName} took ${renderTime.toFixed(2)}ms to render`);
    }

    startTime.current = performance.now();
  });
}

export function usePerformanceMonitor(componentName: string) {
  if (!isDevelopment) return;
  useRenderCount(componentName);
  useRenderTime(componentName);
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
  console.log('🧹 [Performance] Stats reset');
}

// Expose to window for manual debugging
if (typeof window !== 'undefined') {
  (window as any).__performanceMonitor = {
    getStats: getPerformanceStats,
    logStats: logPerformanceStats,
    reset: resetPerformanceStats,
  };
}
