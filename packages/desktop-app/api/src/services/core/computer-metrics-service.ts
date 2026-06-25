import type { ComputerMetricsSnapshot } from '@aglit-ai/types';
import { execFileSync } from 'child_process';
import { app } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';

type CpuSnapshot = {
  idleMs: number;
  totalMs: number;
  cores: Array<{
    idleMs: number;
    totalMs: number;
  }>;
  capturedAtMs: number;
};

type ProcessCpuSnapshot = {
  userMicros: number;
  systemMicros: number;
  capturedAtMs: number;
};

const roundToTenth = (value: number): number => Math.round(value * 10) / 10;

export const parseMacVmStatAvailableBytes = (output: string): number | null => {
  const pageSizeMatch = output.match(/page size of (\d+) bytes/i);
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16_384;
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    return null;
  }

  const readPages = (label: string): number => {
    const pattern = new RegExp(`${label}:\\s+([0-9]+)\\.`, 'i');
    const match = output.match(pattern);
    const value = match ? Number(match[1]) : 0;
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  const availablePages =
    readPages('Pages free') +
    readPages('Pages inactive') +
    readPages('Pages speculative') +
    readPages('Pages purgeable');

  if (availablePages <= 0) {
    return null;
  }

  return Math.round(availablePages * pageSize);
};

const readAvailableMemoryBytes = (): number => {
  const fallbackFreeMemoryBytes = os.freemem();
  if (process.platform !== 'darwin') {
    return fallbackFreeMemoryBytes;
  }

  try {
    const output = execFileSync('/usr/bin/vm_stat', { encoding: 'utf8', timeout: 1500 });
    const availableBytes = parseMacVmStatAvailableBytes(output);
    if (availableBytes !== null) {
      return Math.min(os.totalmem(), Math.max(fallbackFreeMemoryBytes, availableBytes));
    }
  } catch {
    // Fall back to Node's freemem when vm_stat is unavailable or slow.
  }

  return fallbackFreeMemoryBytes;
};

const sampleSystemCpu = (): CpuSnapshot => {
  const cpus = os.cpus();
  let idleMs = 0;
  let totalMs = 0;
  const cores: CpuSnapshot['cores'] = [];

  for (const cpu of cpus) {
    const coreIdleMs = cpu.times.idle;
    const coreTotalMs =
      cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
    idleMs += coreIdleMs;
    totalMs += coreTotalMs;
    cores.push({
      idleMs: coreIdleMs,
      totalMs: coreTotalMs,
    });
  }

  return {
    idleMs,
    totalMs,
    cores,
    capturedAtMs: Date.now(),
  };
};

const computeSystemCpuPercent = (
  previous: CpuSnapshot | null,
  current: CpuSnapshot
): number | null => {
  if (!previous) {
    return null;
  }

  const totalDelta = current.totalMs - previous.totalMs;
  const idleDelta = current.idleMs - previous.idleMs;
  if (totalDelta <= 0) {
    return null;
  }

  const activeRatio = Math.max(0, Math.min(1, (totalDelta - idleDelta) / totalDelta));
  return roundToTenth(activeRatio * 100);
};

const computeSystemCpuCorePercents = (
  previous: CpuSnapshot | null,
  current: CpuSnapshot
): number[] | null => {
  if (!previous || previous.cores.length !== current.cores.length) {
    return null;
  }

  const corePercents: number[] = [];
  for (let index = 0; index < current.cores.length; index += 1) {
    const previousCore = previous.cores[index];
    const currentCore = current.cores[index];
    const totalDelta = currentCore.totalMs - previousCore.totalMs;
    const idleDelta = currentCore.idleMs - previousCore.idleMs;
    if (totalDelta <= 0) {
      return null;
    }
    const activeRatio = Math.max(0, Math.min(1, (totalDelta - idleDelta) / totalDelta));
    corePercents.push(roundToTenth(activeRatio * 100));
  }
  return corePercents;
};

const computeProcessCpuPercent = (
  previous: ProcessCpuSnapshot | null,
  current: ProcessCpuSnapshot,
  cpuCoreCount: number
): number | null => {
  if (!previous) {
    return null;
  }

  const elapsedMicros = Math.max(0, (current.capturedAtMs - previous.capturedAtMs) * 1000);
  if (elapsedMicros <= 0) {
    return null;
  }

  const usedMicros =
    current.userMicros - previous.userMicros + (current.systemMicros - previous.systemMicros);

  const normalizedPercent = (usedMicros / (elapsedMicros * Math.max(1, cpuCoreCount))) * 100;
  return roundToTenth(Math.max(0, Math.min(100, normalizedPercent)));
};

const readDiskUsage = (
  targetPath: string
): { usedBytes: number; totalBytes: number; percentUsed: number } | null => {
  try {
    const stats = fs.statfsSync(targetPath);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const usedBytes = (Number(stats.blocks) - Number(stats.bfree)) * Number(stats.bsize);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
      return null;
    }

    return {
      usedBytes: Math.max(0, Math.round(usedBytes)),
      totalBytes: Math.max(0, Math.round(totalBytes)),
      percentUsed: roundToTenth((usedBytes / totalBytes) * 100),
    };
  } catch {
    return null;
  }
};

const computeDirectorySizeBytes = (directoryPath: string, maxEntries = 20_000): number | null => {
  try {
    if (!fs.existsSync(directoryPath)) {
      return null;
    }

    let totalBytes = 0;
    let visitedEntries = 0;
    const queue = [directoryPath];

    while (queue.length > 0) {
      if (visitedEntries >= maxEntries) {
        break;
      }

      const currentPath = queue.pop();
      if (!currentPath) {
        continue;
      }

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(currentPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        visitedEntries += 1;
        const entryPath = path.join(currentPath, entry.name);

        if (entry.isDirectory()) {
          queue.push(entryPath);
          continue;
        }

        if (!entry.isFile()) {
          continue;
        }

        try {
          totalBytes += fs.statSync(entryPath).size;
        } catch {
          // Ignore unreadable files.
        }
      }
    }

    return Math.max(0, totalBytes);
  } catch {
    return null;
  }
};

@singleton()
export class ComputerMetricsService {
  private previousSystemCpuSnapshot: CpuSnapshot | null = null;
  private previousProcessCpuSnapshot: ProcessCpuSnapshot | null = null;
  private cachedMetrics: ComputerMetricsSnapshot | null = null;
  private cachedMetricsAtMs = 0;
  private cachedAglitDiskUsageBytes: number | null = null;
  private cachedAglitDiskUsageAtMs = 0;
  private readonly metricsCacheMs = 5_000;
  private readonly aglitDiskUsageCacheMs = 60 * 1000;

  getMetrics(): ComputerMetricsSnapshot {
    const now = Date.now();
    if (this.cachedMetrics && now - this.cachedMetricsAtMs < this.metricsCacheMs) {
      return this.cachedMetrics;
    }

    const cpuCoreCount = Math.max(1, os.cpus().length);

    const systemCpuSnapshot = sampleSystemCpu();
    const systemCpuPercent = computeSystemCpuPercent(
      this.previousSystemCpuSnapshot,
      systemCpuSnapshot
    );
    const systemCpuCorePercents = computeSystemCpuCorePercents(
      this.previousSystemCpuSnapshot,
      systemCpuSnapshot
    );
    const saturatedCpuCoreCount = Array.isArray(systemCpuCorePercents)
      ? systemCpuCorePercents.filter(percent => percent >= 90).length
      : null;
    this.previousSystemCpuSnapshot = systemCpuSnapshot;

    const totalMemoryBytes = os.totalmem();
    const availableMemoryBytes = readAvailableMemoryBytes();
    const usedMemoryBytes = Math.max(0, totalMemoryBytes - availableMemoryBytes);
    const memoryPercent =
      totalMemoryBytes > 0 ? roundToTenth((usedMemoryBytes / totalMemoryBytes) * 100) : null;

    const diskUsage = readDiskUsage(os.homedir());

    const processCpuUsage = process.cpuUsage();
    const processCpuSnapshot: ProcessCpuSnapshot = {
      userMicros: processCpuUsage.user,
      systemMicros: processCpuUsage.system,
      capturedAtMs: now,
    };
    const processCpuPercent = computeProcessCpuPercent(
      this.previousProcessCpuSnapshot,
      processCpuSnapshot,
      cpuCoreCount
    );
    this.previousProcessCpuSnapshot = processCpuSnapshot;

    const processMemory = process.memoryUsage();
    let aglitCpuPercent = processCpuPercent;
    let aglitMemoryUsedBytes = processMemory.rss;
    let processCount: number | null = null;
    let source: 'electron-app' | 'node-process' = 'node-process';

    if (process.versions?.electron) {
      try {
        const metrics = app.getAppMetrics();
        if (metrics.length > 0) {
          const totalAppCpuPercent = metrics.reduce(
            (sum, metric) =>
              sum +
              (typeof metric.cpu?.percentCPUUsage === 'number' ? metric.cpu.percentCPUUsage : 0),
            0
          );
          const totalWorkingSetKb = metrics.reduce(
            (sum, metric) =>
              sum +
              (typeof metric.memory?.workingSetSize === 'number'
                ? metric.memory.workingSetSize
                : 0),
            0
          );

          aglitCpuPercent = roundToTenth(
            Math.max(0, Math.min(100, totalAppCpuPercent / Math.max(1, cpuCoreCount)))
          );
          aglitMemoryUsedBytes = Math.max(0, Math.round(totalWorkingSetKb * 1024));
          processCount = metrics.length;
          source = 'electron-app';
        }
      } catch (error) {
        console.warn('⚠️ [ComputerMetrics] Failed to read Electron app metrics:', error);
      }
    }

    if (
      this.cachedAglitDiskUsageBytes === null ||
      now - this.cachedAglitDiskUsageAtMs >= this.aglitDiskUsageCacheMs
    ) {
      this.cachedAglitDiskUsageBytes = computeDirectorySizeBytes(PathManager.getUserDataPath());
      this.cachedAglitDiskUsageAtMs = now;
    }

    const metrics = {
      capturedAt: new Date(now).toISOString(),
      system: {
        cpuPercent: systemCpuPercent,
        cpuCoreCount,
        saturatedCpuCoreCount,
        cpuCorePercents: systemCpuCorePercents,
        memoryUsedBytes: usedMemoryBytes,
        memoryTotalBytes: totalMemoryBytes,
        memoryPercent,
        diskUsedBytes: diskUsage?.usedBytes ?? null,
        diskTotalBytes: diskUsage?.totalBytes ?? null,
        diskPercent: diskUsage?.percentUsed ?? null,
      },
      aglit: {
        cpuPercent: aglitCpuPercent,
        memoryUsedBytes: aglitMemoryUsedBytes,
        memoryHeapUsedBytes: processMemory.heapUsed,
        memoryHeapTotalBytes: processMemory.heapTotal,
        diskUsedBytes: this.cachedAglitDiskUsageBytes,
        processCount,
        source,
      },
    };
    this.cachedMetrics = metrics;
    this.cachedMetricsAtMs = now;
    return metrics;
  }
}
