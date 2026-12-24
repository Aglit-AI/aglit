import { chatResourceRegistry, type ChatResourceKind, type ChatResourceOwner, type ChatResourceRecord } from './chat-resource-registry';
import type { TaskSessionLifecycle } from '../task/task-session-lifecycle';

type Binding = { owner: ChatResourceOwner; closeUnused: () => Promise<boolean> };
export type ResourceCleanupMode = 'manual' | 'lifecycle' | 'pressure';
const bindings = new Map<string, Binding>();
const key = (kind: ChatResourceKind, id: string) => JSON.stringify([kind, id]);
let timer: NodeJS.Timeout | undefined;
let running = false;
// When a retained resource was last examined. A pass examines a bounded number, so take the
// ones examined longest ago first; always starting from the oldest let a full set of
// protected resources keep every newer one from ever being examined.
const examinedAt = new Map<string, number>();

/** Persisted IDs never authorize closure. The owning service must revalidate its
 * live object, pending work, human viewers and handoffs immediately before release. */
export function bindChatResourceCleanup(kind: ChatResourceKind, id: string,
  owner: ChatResourceOwner, closeUnused: Binding['closeUnused']): void {
  bindings.set(key(kind, id), { owner: { ...owner }, closeUnused });
  if (!timer) {
    timer = setInterval(() => { void automaticCleanup(); }, 60_000);
    timer.unref();
  }
}
export function unbindChatResourceCleanup(kind: ChatResourceKind, id: string, owner: ChatResourceOwner): void {
  const identity = key(kind, id), binding = bindings.get(identity);
  if (binding?.owner.employeeId === owner.employeeId && binding.owner.sessionId === owner.sessionId) {
    bindings.delete(identity);
    examinedAt.delete(identity);
  }
  if (!bindings.size && timer) { clearInterval(timer); timer = undefined; }
}

async function eligible(record: ChatResourceRecord, mode: ResourceCleanupMode): Promise<boolean> {
  const { getActiveProviderInvocations } = await import('../chat/chat-orchestrator-service');
  const isActive = () => getActiveProviderInvocations(true).some(invocation =>
    invocation.employeeId === record.employeeId && invocation.sessionId === record.sessionId &&
    (invocation.status !== 'ended' || invocation.hasPendingApproval ||
      invocation.pausedByUser || invocation.awaitingUserMessage));
  if (isActive()) return false;
  const { taskSessionLifecycle } = await import('../task/task-session-lifecycle');
  const lifecycle = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', {
    employeeId: record.employeeId, sessionId: record.sessionId,
  });
  if (isActive() || !lifecycle || !['completed', 'cancelled', 'stopped', 'failed'].includes(lifecycle.state)) return false;
  if (mode === 'pressure') return ['completed', 'cancelled'].includes(lifecycle.state);
  return mode === 'manual' || Date.now() - Math.max(record.lastUsedAt, lifecycle.updated_at) >= 60_000;
}

/** Bounded, serialized cleanup. Missing live bindings are retained as unavailable;
 * deleting stale inventory is never counted as closing an actual resource. */
export async function cleanupChatResources(options: {
  mode?: ResourceCleanupMode; employeeId?: string; sessionId?: string; maxResources?: number;
} = {}) {
  if (running) throw new Error('Resource cleanup is already running');
  running = true;
  const mode = options.mode ?? 'manual', memoryBeforeBytes = process.memoryUsage().rss;
  try {
    const inScope = (record: ChatResourceRecord) =>
      (!options.employeeId || record.employeeId === options.employeeId) &&
      (!options.sessionId || record.sessionId === options.sessionId);
    const records = chatResourceRegistry.list().filter(inScope);
    const report = { mode, before: records.length, after: records.length,
      closed: [] as Array<{kind: ChatResourceKind; resourceId: string; sessionId: string}>,
      protected: 0, unavailable: 0, failed: 0, memoryBeforeBytes,
      memoryAfterBytes: memoryBeforeBytes, observedMemoryFreedBytes: 0,
      memoryMeasurement: 'Observed main-process RSS decrease only; child-process memory is not measured. Concurrent work may affect this value.' };
    const limit = Math.max(1, Math.min(50, options.maxResources ?? 20));
    let attempted = 0;
    const examined = (record: ChatResourceRecord) => examinedAt.get(key(record.kind, record.resourceId)) ?? 0;
    for (const record of records.sort((a, b) => examined(a) - examined(b) || a.lastUsedAt - b.lastUsedAt)) {
      const identity = key(record.kind, record.resourceId), binding = bindings.get(identity);
      if (!binding || binding.owner.employeeId !== record.employeeId || binding.owner.sessionId !== record.sessionId) {
        report.unavailable++; continue;
      }
      if (attempted++ >= limit) break;
      examinedAt.set(identity, Date.now());
      try {
        if (!await eligible(record, mode) || bindings.get(identity) !== binding) { report.protected++; continue; }
        if (!await binding.closeUnused()) { report.protected++; continue; }
        report.closed.push({kind: record.kind, resourceId: record.resourceId, sessionId: record.sessionId});
        unbindChatResourceCleanup(record.kind, record.resourceId, binding.owner);
      } catch (error) { report.failed++; console.warn('[ChatResourceCleanup] Resource retained after cleanup failure:', error); }
    }
    const remaining = chatResourceRegistry.list().filter(inScope);
    report.after = remaining.length;
    report.unavailable = remaining.filter(record => !bindings.has(key(record.kind, record.resourceId))).length;
    report.memoryAfterBytes = process.memoryUsage().rss;
    report.observedMemoryFreedBytes = Math.max(0, memoryBeforeBytes - report.memoryAfterBytes);
    if (report.closed.length) console.info('[ChatResourceCleanup] Released unused chat resources', JSON.stringify(report));
    return report;
  } finally { running = false; }
}

async function automaticCleanup(): Promise<void> {
  if (running) return;
  try {
    const { container } = await import('tsyringe');
    const { ComputerMetricsService } = await import('./computer-metrics-service');
    const metrics = await container.resolve(ComputerMetricsService).getFreshMetrics();
    const pressure = metrics.system.memoryPressureLevel;
    const report = await cleanupChatResources({mode: pressure === 'warn' || pressure === 'critical' ? 'pressure' : 'lifecycle'});
    if (report.closed.length && report.mode === 'pressure') {
      const { Notification } = await import('electron');
      if (Notification.isSupported()) new Notification({title: 'Unused chat resources closed',
        body: `Closed ${report.closed.length} unused resources from finished chats to reduce memory pressure. Active work and handoffs were preserved.`, silent: true}).show();
    }
  } catch (error) { console.warn('[ChatResourceCleanup] Automatic cleanup deferred:', error); }
}
