import os from 'node:os';
import type { ComputerMetricsSnapshot } from '@aglit-ai/types';

export type ProviderDispatchResourceGuardMode = 'off' | 'warn' | 'block';

export interface ProviderDispatchResourceGuardThresholds {
  systemCpuPercent: number;
  cpuCorePercent: number;
  cpuCoreRatio: number;
  memoryPercent: number;
  swapPercent: number;
}

export interface ProviderDispatchResourceGuardDecision {
  mode: ProviderDispatchResourceGuardMode;
  pressured: boolean;
  swapWarningOnly?: boolean;
  shouldAlert: boolean;
  shouldBlock: boolean;
  message: string | null;
  capturedAt: string;
  systemCpuPercent: number | null;
  cpuCoreCount: number | null;
  saturatedCpuCoreCount: number | null;
  memoryPercent: number | null;
  memoryPressureLevel: 'normal' | 'warn' | 'critical' | null;
  swapPercent: number | null;
  thresholds: ProviderDispatchResourceGuardThresholds;
}

const readFiniteNumber = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const resolveProviderDispatchResourceGuardMode = (
  value = process.env.AGLIT_PROVIDER_DISPATCH_RESOURCE_GUARD_MODE
): ProviderDispatchResourceGuardMode => {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'off' || normalized === 'block') {
    return normalized;
  }
  return 'warn';
};

export const resolveProviderDispatchResourceGuardThresholds = (
  env: NodeJS.ProcessEnv = process.env
): ProviderDispatchResourceGuardThresholds => ({
  systemCpuPercent: readFiniteNumber(env.AGLIT_PROVIDER_DISPATCH_SYSTEM_CPU_PERCENT, 95),
  cpuCorePercent: readFiniteNumber(env.AGLIT_PROVIDER_DISPATCH_CPU_CORE_PERCENT, 90),
  cpuCoreRatio: readFiniteNumber(env.AGLIT_PROVIDER_DISPATCH_CPU_CORE_RATIO, 0.9),
  memoryPercent: readFiniteNumber(env.AGLIT_PROVIDER_DISPATCH_MEMORY_PERCENT, 95),
  swapPercent: readFiniteNumber(env.AGLIT_PROVIDER_DISPATCH_SWAP_PERCENT, 85),
});

export const evaluateProviderDispatchResourcePressure = (
  metrics: ComputerMetricsSnapshot,
  mode: ProviderDispatchResourceGuardMode = resolveProviderDispatchResourceGuardMode(),
  thresholds: ProviderDispatchResourceGuardThresholds = resolveProviderDispatchResourceGuardThresholds()
): ProviderDispatchResourceGuardDecision => {
  const systemCpuPercent = metrics.system.cpuPercent ?? null;
  const cpuCoreCount = metrics.system.cpuCoreCount ?? null;
  const memoryPercent = metrics.system.memoryPercent ?? null;
  const memoryPressureLevel = metrics.system.memoryPressureLevel ?? null;
  const swapUsedBytes = metrics.system.swapUsedBytes ?? null;
  const swapTotalBytes = metrics.system.swapTotalBytes ?? null;
  // Same sysctl sample as the kernel level; no swap configured means unknown, not zero.
  const swapPercent =
    typeof swapUsedBytes === 'number' && typeof swapTotalBytes === 'number' &&
    Number.isFinite(swapUsedBytes) && Number.isFinite(swapTotalBytes) && swapTotalBytes > 0
      ? Math.round((swapUsedBytes / swapTotalBytes) * 1000) / 10
      : null;
  const saturatedCpuCoreCount = Array.isArray(metrics.system.cpuCorePercents)
    ? metrics.system.cpuCorePercents.filter(percent => percent >= thresholds.cpuCorePercent).length
    : (metrics.system.saturatedCpuCoreCount ?? null);

  const highSystemCpu =
    typeof systemCpuPercent === 'number' &&
    Number.isFinite(systemCpuPercent) &&
    systemCpuPercent >= thresholds.systemCpuPercent;
  const highCpuCoreSaturation =
    typeof cpuCoreCount === 'number' &&
    cpuCoreCount > 0 &&
    typeof saturatedCpuCoreCount === 'number' &&
    saturatedCpuCoreCount / cpuCoreCount >= thresholds.cpuCoreRatio;
  const highMemory =
    typeof memoryPercent === 'number' &&
    Number.isFinite(memoryPercent) &&
    memoryPercent >= thresholds.memoryPercent;
  // memoryPercent counts inactive/speculative pages as available and ignores the
  // compressor and swap: a 16 GB Mac with 18 GB swapped out reads ~83%. The kernel's
  // own pressure level is the authoritative memory overload signal when it is known.
  const kernelMemoryPressure =
    memoryPressureLevel === 'warn' || memoryPressureLevel === 'critical';
  // The kernel level drops back to normal between bursts while the working set is
  // still swapped out (Agle: 19 of 20 GB swap at load 48-83 read "normal"), so a
  // nearly full swap file is pressure on its own.
  const highSwap = typeof swapPercent === 'number' && swapPercent >= thresholds.swapPercent;
  // CPU percentages miss a machine that is thrashing on many short-lived processes:
  // Agle ran eleven chats at load average 59 on 10 cores while reading 74% CPU and
  // "nominal", so no chat handed work off. A sustained run queue of two runnable
  // tasks per core is overload by itself. Windows reports no load average.
  const loadPerCore = process.platform === 'win32' ? null
    : os.loadavg()[0] / Math.max(1, typeof cpuCoreCount === 'number' && cpuCoreCount > 0 ? cpuCoreCount : os.cpus().length);
  const highRunQueue = typeof loadPerCore === 'number' &&
    loadPerCore >= readFiniteNumber(process.env.AGLIT_PROVIDER_DISPATCH_LOAD_PER_CORE, 2);
  const pressured = (highSystemCpu && highCpuCoreSaturation) || highRunQueue || highMemory || kernelMemoryPressure || highSwap;
  const shouldAlert = mode !== 'off' && pressured;
  const shouldBlock = mode === 'block' && pressured;
  const cpuText =
    typeof systemCpuPercent === 'number' ? `system CPU ${systemCpuPercent}%` : 'system CPU unknown';
  const coreText =
    typeof saturatedCpuCoreCount === 'number' && typeof cpuCoreCount === 'number'
      ? `${saturatedCpuCoreCount}/${cpuCoreCount} CPU cores >= ${thresholds.cpuCorePercent}%`
      : 'CPU core saturation unknown';
  const memoryText =
    (typeof memoryPercent === 'number' ? `memory ${memoryPercent}%` : 'memory unknown') +
    (memoryPressureLevel ? ` (kernel pressure ${memoryPressureLevel})` : '') +
    (typeof swapPercent === 'number' ? `, swap ${swapPercent}%` : '');

  return {
    mode,
    pressured,
    swapWarningOnly: mode === 'warn' && highSwap && memoryPressureLevel === 'normal' &&
      !highSystemCpu && !highCpuCoreSaturation && !highRunQueue && !highMemory,
    shouldAlert,
    shouldBlock,
    message: shouldAlert
      ? `Host resource pressure before provider dispatch: ${cpuText}, ${coreText}, ${memoryText}.`
      : null,
    capturedAt: metrics.capturedAt,
    systemCpuPercent,
    cpuCoreCount,
    saturatedCpuCoreCount,
    memoryPercent,
    memoryPressureLevel,
    swapPercent,
    thresholds,
  };
};
