import type { ComputerMetricsSnapshot } from '@aglit-ai/types';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { app } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import { singleton } from 'tsyringe';

import {
  GENERATION_PROXY_MAX_SOCKETS,
  DEFAULT_SUPERVISOR_MAX_CONNECTIONS,
} from '../deploy/supervisor-socket-limits';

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

const execFileAsync = promisify(execFile);

const readAvailableMemoryBytes = async (): Promise<number | null> => {
  const fallbackFreeMemoryBytes = os.freemem();
  if (process.platform !== 'darwin') {
    return fallbackFreeMemoryBytes;
  }

  try {
    const { stdout: output } = await execFileAsync('/usr/bin/vm_stat', {
      encoding: 'utf8',
      timeout: 1500,
      killSignal: 'SIGKILL',
    });
    const availableBytes = parseMacVmStatAvailableBytes(output);
    if (availableBytes !== null) {
      return Math.min(os.totalmem(), Math.max(fallbackFreeMemoryBytes, availableBytes));
    }
  } catch {
    // A failed probe is unknown, not exhaustion. macOS freemem excludes reclaimable pages.
  }

  return null;
};

type MemoryPressureProbe = {
  level: 'normal' | 'warn' | 'critical' | null;
  swapUsedBytes: number | null;
  swapTotalBytes: number | null;
};

const SWAP_UNIT_BYTES: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };

export const parseMacSwapUsage = (
  output: string
): { usedBytes: number; totalBytes: number } | null => {
  const read = (label: string): number | null => {
    const match = new RegExp(`${label} = ([0-9.]+)([KMG])`).exec(output);
    if (!match) return null;
    const value = Number(match[1]) * (SWAP_UNIT_BYTES[match[2]] ?? 1);
    return Number.isFinite(value) ? Math.round(value) : null;
  };
  const usedBytes = read('used');
  const totalBytes = read('total');
  return usedBytes === null || totalBytes === null ? null : { usedBytes, totalBytes };
};

/** One bounded sysctl for the kernel's own pressure verdict and swap occupancy. */
const readMemoryPressure = async (): Promise<MemoryPressureProbe> => {
  const unknown: MemoryPressureProbe = { level: null, swapUsedBytes: null, swapTotalBytes: null };
  if (process.platform !== 'darwin') return unknown;
  try {
    const { stdout } = await execFileAsync(
      '/usr/sbin/sysctl',
      ['kern.memorystatus_vm_pressure_level', 'vm.swapusage'],
      { encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL' }
    );
    const levelMatch = /kern\.memorystatus_vm_pressure_level:\s*(\d+)/.exec(stdout);
    const raw = levelMatch ? Number(levelMatch[1]) : NaN;
    // Darwin reports 1 (normal), 2 (warn) and 4 (critical).
    const level = raw === 1 ? 'normal' : raw === 2 ? 'warn' : raw === 4 ? 'critical' : null;
    const swap = parseMacSwapUsage(stdout);
    return {
      level,
      swapUsedBytes: swap?.usedBytes ?? null,
      swapTotalBytes: swap?.totalBytes ?? null,
    };
  } catch {
    return unknown;
  }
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

const SUPERVISOR_LISTEN_PORT = Number.parseInt(
  process.env.AGLIT_LOCAL_REMOTE_ACCESS_PORT || '49118',
  10
);
const GENERATION_LISTEN_PORTS = [49217, 49218, 49237, 49238, 49239, 49240, 49241];

const countPortOccupancy = (lsofOutput: string, port: number): number => {
  const inbound = `:${port}->`;
  let count = 0;
  for (const line of lsofOutput.split('\n')) {
    if (!line.includes(inbound) || line.includes('(LISTEN)')) {
      continue;
    }
    count += 1;
  }
  return count;
};

export const parseSupervisorSocketOccupancy = (
  lsofOutput: string,
  listenPort = SUPERVISOR_LISTEN_PORT
): { socketsOpen: number; proxySocketsOpen: number } => {
  let proxySocketsOpen = 0;
  for (const port of GENERATION_LISTEN_PORTS) {
    proxySocketsOpen += countPortOccupancy(lsofOutput, port);
  }
  return {
    socketsOpen: countPortOccupancy(lsofOutput, listenPort),
    proxySocketsOpen,
  };
};

export const socketProbeOutputFromError = (error: unknown): string | null => {
  const probe = error as {
    code?: unknown;
    signal?: unknown;
    killed?: boolean;
    stdout?: unknown;
    stderr?: unknown;
  } | null;
  return probe?.code === 1 &&
    !probe.signal &&
    !probe.killed &&
    typeof probe.stdout === 'string' &&
    typeof probe.stderr === 'string' &&
    probe.stderr.trim() === ''
    ? probe.stdout
    : null;
};

const readSocketProbe = async (executable: string, args: string[]): Promise<string> => {
  try {
    const { stdout } = await execFileAsync(executable, args, {
      encoding: 'utf8',
      timeout: 1500,
      killSignal: 'SIGKILL',
    });
    return stdout;
  } catch (error) {
    const output = socketProbeOutputFromError(error);
    if (output !== null) return output;
    throw error;
  }
};

const readSupervisorSocketOccupancy = async (): Promise<{
  socketsOpen: number | null;
  proxySocketsOpen: number | null;
}> => {
  if (process.platform === 'win32') {
    return { socketsOpen: null, proxySocketsOpen: null };
  }
  const ports = [SUPERVISOR_LISTEN_PORT, ...GENERATION_LISTEN_PORTS];
  const args = ['-nP', ...ports.map(port => `-iTCP:${port}`)];
  try {
    const output = await readSocketProbe('/usr/sbin/lsof', args);
    return parseSupervisorSocketOccupancy(output);
  } catch {
    try {
      const output = await readSocketProbe('/usr/bin/lsof', args);
      return parseSupervisorSocketOccupancy(output);
    } catch {
      return { socketsOpen: null, proxySocketsOpen: null };
    }
  }
};

const readDiskUsage = async (
  targetPath: string
): Promise<{ usedBytes: number; totalBytes: number; percentUsed: number } | null> => {
  try {
    const stats = await fs.promises.statfs(targetPath);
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

const readSocketLimit = async (): Promise<number> => {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('/usr/sbin/sysctl', ['-n', 'kern.ipc.somaxconn'], {
        encoding: 'utf8',
        timeout: 500,
        killSignal: 'SIGKILL',
      });
      const value = Number.parseInt(stdout.trim(), 10);
      if (Number.isFinite(value) && value >= 128) return value;
    } catch {
      /* Keep the established supervisor fallback. */
    }
  }
  return DEFAULT_SUPERVISOR_MAX_CONNECTIONS;
};

@singleton()
export class ComputerMetricsService {
  private previousSystemCpuSnapshot: CpuSnapshot | null = null;
  private previousProcessCpuSnapshot: ProcessCpuSnapshot | null = null;
  private cachedMetrics: ComputerMetricsSnapshot | null = null;
  private cachedMetricsAtMs = 0;
  private readonly metricsCacheMs = 5_000;
  // Probes spawn vm_stat/memory_pressure and read disk/socket state; once a minute is enough.
  private readonly probeRefreshMs = 60_000;

  private probeRefresh: Promise<void> | null = null;
  private probesAtMs = 0;
  private probes: {
    memory: number | null;
    pressure: MemoryPressureProbe;
    disk: Awaited<ReturnType<typeof readDiskUsage>>;
    sockets: Awaited<ReturnType<typeof readSupervisorSocketOccupancy>>;
    socketLimit: number;
  } | null = null;

  private refreshProbes(): void {
    if (this.probeRefresh || (this.probes && Date.now() - this.probesAtMs < this.probeRefreshMs))
      return;
    // Share one refresh across tool hints, task admission and UI polling. Never wait for
    // OS processes or filesystem work on the API thread, even on the first request.
    this.probeRefresh = Promise.all([
      readAvailableMemoryBytes(),
      readMemoryPressure(),
      readDiskUsage(os.homedir()),
      readSupervisorSocketOccupancy(),
      readSocketLimit(),
    ])
      .then(([memory, pressure, disk, sockets, socketLimit]) => {
        this.probes = { memory, pressure, disk, sockets, socketLimit };
        this.probesAtMs = Date.now();
        this.cachedMetrics = null;
      })
      .catch(() => {
        // Preserve the last sample until its freshness bound expires.
      })
      .finally(() => {
        this.probeRefresh = null;
      });
  }

  /** Admission waits only for the very first sample; afterwards a send never waits on probes. */
  async getFreshMetrics(): Promise<ComputerMetricsSnapshot> {
    this.refreshProbes();
    if (!this.probes) await this.probeRefresh;
    return this.getMetrics();
  }

  getMetrics(): ComputerMetricsSnapshot {
    const now = Date.now();
    this.refreshProbes();
    const probes = now - this.probesAtMs <= 3 * this.probeRefreshMs ? this.probes : null;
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
    const availableMemoryBytes =
      probes?.memory ?? (process.platform === 'darwin' ? null : os.freemem());
    const usedMemoryBytes =
      availableMemoryBytes === null ? null : Math.max(0, totalMemoryBytes - availableMemoryBytes);
    const memoryPercent =
      totalMemoryBytes > 0 && usedMemoryBytes !== null
        ? roundToTenth((usedMemoryBytes / totalMemoryBytes) * 100)
        : null;

    const diskUsage = probes?.disk ?? null;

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

    const socketOccupancy = probes?.sockets ?? { socketsOpen: null, proxySocketsOpen: null };
    const socketsOpen = socketOccupancy.socketsOpen;
    const proxySocketsOpen = socketOccupancy.proxySocketsOpen;
    const socketsMax = probes?.socketLimit ?? DEFAULT_SUPERVISOR_MAX_CONNECTIONS;
    const socketsPercent =
      typeof socketsOpen === 'number' ? roundToTenth((socketsOpen / socketsMax) * 100) : null;
    const proxySocketsPercent =
      typeof proxySocketsOpen === 'number'
        ? roundToTenth((proxySocketsOpen / GENERATION_PROXY_MAX_SOCKETS) * 100)
        : null;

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
        memoryPressureLevel: probes?.pressure.level ?? null,
        swapUsedBytes: probes?.pressure.swapUsedBytes ?? null,
        swapTotalBytes: probes?.pressure.swapTotalBytes ?? null,
        diskUsedBytes: diskUsage?.usedBytes ?? null,
        diskTotalBytes: diskUsage?.totalBytes ?? null,
        diskPercent: diskUsage?.percentUsed ?? null,
      },
      aglit: {
        cpuPercent: aglitCpuPercent,
        memoryUsedBytes: aglitMemoryUsedBytes,
        memoryHeapUsedBytes: processMemory.heapUsed,
        memoryHeapTotalBytes: processMemory.heapTotal,
        // Directory-size scans used to synchronously walk up to 20,000 user-data entries from
        // this hot path. Under concurrent tool execution that blocked the Electron main thread
        // for seconds and reported only a truncated, misleading subtotal. Keep filesystem-wide
        // capacity in `system` and leave app-owned usage unavailable until storage can provide a
        // durable aggregate without walking session files.
        diskUsedBytes: null,
        processCount,
        source,
        socketsOpen,
        socketsMax,
        socketsPercent,
        proxySocketsOpen,
        proxySocketsMax: GENERATION_PROXY_MAX_SOCKETS,
        proxySocketsPercent,
      },
    };
    this.cachedMetrics = metrics;
    this.cachedMetricsAtMs = now;
    return metrics;
  }
}
