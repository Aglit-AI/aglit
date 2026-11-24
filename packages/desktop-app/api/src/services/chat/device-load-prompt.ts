import { container } from 'tsyringe';
import type { DeviceLoadPromptSnapshot } from '@aglit-ai/runtime-api/provider/prompt';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import { evaluateProviderDispatchResourcePressure } from './resource-pressure';

export async function readDeviceLoadForPrompt(
  employeeId: string,
  sessionId: string,
  runningStreamsInThisChat: DeviceLoadPromptSnapshot['runningStreamsInThisChat'],
): Promise<DeviceLoadPromptSnapshot> {
  const activeRunLimit = 100;
  const [metrics, activeRuns, tabCount] = await Promise.allSettled([
    Promise.resolve().then(() => container.resolve(ComputerMetricsService).getMetrics()),
    Promise.resolve().then(() => container.resolve(DurableTaskRuntimeStore).listActive(activeRunLimit)),
    import('../tool/first-party-providers/open-automation/open-automation-provider')
      .then(({ recentNativeBrowserTabCount }) => recentNativeBrowserTabCount(employeeId, sessionId)),
  ]);
  const sample = metrics.status === 'fulfilled' ? metrics.value : null;
  const diskTotal = sample?.system.diskTotalBytes;
  const diskUsed = sample?.system.diskUsedBytes;
  const runs = activeRuns.status === 'fulfilled' ? activeRuns.value : null;
  // Give agents the same verdict admission uses, so "overloaded" is not each agent's
  // own reading of raw CPU and memory percentages.
  const pressure = sample ? evaluateProviderDispatchResourcePressure(sample) : null;
  return {
    capturedAt: new Date().toISOString(),
    sampleCapturedAt: sample?.capturedAt ?? null,
    cpuPercent: sample?.system.cpuPercent ?? 'unknown',
    memoryPercent: sample?.system.memoryPercent ?? 'unknown',
    memoryPressure: sample?.system.memoryPressureLevel ?? 'unknown',
    swapUsedBytes: sample?.system.swapUsedBytes ?? 'unknown',
    loadStatus: !pressure ? 'unknown' : pressure.pressured ? 'pressured'
      : typeof pressure.systemCpuPercent === 'number' && typeof pressure.memoryPercent === 'number'
        ? 'nominal' : 'unknown',
    freeDiskBytes: diskTotal != null && diskUsed != null ? Math.max(0, diskTotal - diskUsed) : 'unknown',
    startingOrRunningLocalTaskRuns: runs && runs.length < activeRunLimit
      ? runs.filter(run => run.state === 'starting' || run.state === 'running').length
      : 'unknown',
    runningStreamsInThisChat,
    connectedChromeTabsInThisChat: tabCount.status === 'fulfilled' ? tabCount.value ?? 'unknown' : 'unknown',
  };
}
