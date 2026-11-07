import type { P1EmployeeCapacityAvailable } from '@aglit-ai/types/generated/tool-schemas';
import { container } from 'tsyringe';
import type {
  EmployeeCapacityScope,
} from '@aglit-ai/types/employee-task-delegation';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { TaskService } from '../task/task-service';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { getAutomaticProviderCapacity } from '../chat/chat-orchestrator-service';
import { evaluateProviderDispatchResourcePressure } from '../chat/resource-pressure';

/** Called only with a request-object principal installed by consolidated authentication. */
export async function readEmployeeCapacity(
  scope: EmployeeCapacityScope
): Promise<P1EmployeeCapacityAvailable> {
  return readLocalEmployeeCapacity(scope.employeeId);
}

/** Internal snapshot only after the caller validates its installed team/device actor. */
export async function readLocalEmployeeCapacity(employeeId: string): Promise<P1EmployeeCapacityAvailable> {
  const runs = await container.resolve(DurableTaskRuntimeStore).listCapacityRuns(500);
  const service = container.resolve(TaskService);
  const tasks = [];
  // Resolve only current task definitions, never the UI's stale-while-revalidate list.
  for (const id of new Set(runs.map(run => run.taskId))) {
    const task = await service.getTaskForExecution(id);
    if (
      !task ||
      getTaskDefinitionEmployeeId(task) !== employeeId
    )
      continue;
    tasks.push({
      task_id: task.id,
      name: task.name,
      priority: task.priority,
      runs: runs
        .filter(run => run.taskId === id)
        .map(run => ({
          run_id: run.id,
          session_id: run.sessionId,
          state: run.state,
          updated_at: new Date(run.updatedAt).toISOString(),
          resource_key: run.resourceKey,
          queued_at: new Date(run.enqueuedAt).toISOString(),
          ...(run.waitReason ? { wait_reason: run.waitReason } : {}),
        })),
    });
  }
  const employeeRuns = tasks.flatMap(task => task.runs);
  const capacity = getAutomaticProviderCapacity('task-scheduler');
  const metrics = await container.resolve(ComputerMetricsService).getFreshMetrics();
  const pressure = evaluateProviderDispatchResourcePressure(metrics);
  const measurementsKnown = [
    metrics.system.cpuPercent,
    metrics.system.memoryPercent,
    metrics.system.cpuCoreCount,
    pressure.saturatedCpuCoreCount,
  ].every(value => typeof value === 'number' && Number.isFinite(value));
  // Admission needs current workload, not hundreds of historical paused runs.
  // Keep aggregate counts complete while bounding the descriptive task inventory.
  const isActive = (run: { state: string }) =>
    run.state === 'starting' || run.state === 'running' || run.state === 'waiting';
  const activeTasks = tasks.filter(task => task.runs.some(isActive));
  const pausedTasks = tasks.filter(task => !task.runs.some(isActive));
  const taskSummary = [...activeTasks.slice(0, 20), ...pausedTasks.slice(0, 3)].map(task => ({
    ...task,
    runs:
      task.runs.filter(isActive).length > 0
        ? task.runs.filter(isActive).slice(0, 3)
        : task.runs.slice(-1),
  }));
  return {
    status: 'available',
    observed_at: new Date().toISOString(),
    incomplete: runs.length >= 500,
    active_count: employeeRuns.filter(run => run.state === 'starting' || run.state === 'running')
      .length,
    queued_count: employeeRuns.filter(run => run.state === 'waiting').length,
    paused_count: employeeRuns.filter(run => run.state === 'paused').length,
    device: {
      metrics_captured_at: metrics.capturedAt,
      cpu_percent: metrics.system.cpuPercent ?? null,
      cpu_core_count: metrics.system.cpuCoreCount ?? null,
      saturated_cpu_core_count: pressure.saturatedCpuCoreCount,
      load_status: pressure.pressured ? 'pressured' : measurementsKnown ? 'nominal' : 'unknown',
      resource_pressure: pressure,
      sockets_open: metrics.aglit.socketsOpen ?? null,
      sockets_max: metrics.aglit.socketsMax ?? null,
      proxy_sockets_open: metrics.aglit.proxySocketsOpen ?? null,
      proxy_sockets_max: metrics.aglit.proxySocketsMax ?? null,
      memory_percent: metrics.system.memoryPercent ?? null,
      disk_percent: metrics.system.diskPercent ?? null,
      disk_free_bytes:
        metrics.system.diskTotalBytes !== null && metrics.system.diskUsedBytes !== null
          ? metrics.system.diskTotalBytes - metrics.system.diskUsedBytes
          : null,
      active_provider_count: capacity.activeCount,
      max_concurrent_providers: Number.isFinite(capacity.maxConcurrent)
        ? capacity.maxConcurrent
        : null,
      available_provider_slots: Number.isFinite(capacity.availableSlots)
        ? capacity.availableSlots
        : null,
    },
    tasks: taskSummary,
    advisory:
      'Read-only snapshot; no capacity is reserved. Task details are a bounded summary; counts include all observed runs. Null or stale measurements and incomplete counts mean unknown, not idle. No provider ceiling is configured when slots are null. Nominal measured load is not a health guarantee. Use exact task/run IDs to inspect conflicts and verify a pause before starting replacement work.',
  };
}

