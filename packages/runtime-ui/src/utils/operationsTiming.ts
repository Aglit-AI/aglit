import type { OperationsFeatureEvent } from '@aglit-ai/types';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

type Outcome = OperationsFeatureEvent['outcome'];
type Operation = OperationsFeatureEvent['operation'];
type Timing = {
  finish(outcome: Outcome, variant?: OperationsFeatureEvent['variant']): void;
  cancel(): void;
};

const active = () => typeof window !== 'undefined' &&
  ['dev.aglit.ai', 'console.dev.aglit.ai', 'staging.aglit.ai', 'console.staging.aglit.ai'].includes(window.location.hostname);
const maxAgeMs = 600_000;
const queue: Array<{ deviceId: string; epoch: number; completed: number; event: OperationsFeatureEvent }> = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let sending = false;
let retryDelayMs = 8000;
let relayCapabilities: { deviceId: string; epoch: number; errors: boolean; routes: boolean } | undefined;
const legacyRelayVariants: Partial<Record<NonNullable<OperationsFeatureEvent['variant']>, OperationsFeatureEvent['variant']>> = {
  device_auth: 'device', stream_connect: 'stream', stream_offer: 'stream',
};

function scheduleFlush() {
  if (sending || flushTimer || !queue.length) return;
  flushTimer = setTimeout(async () => {
    flushTimer = undefined;
    sending = true;
    const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
    const now = performance.now();
    const scopedEvents = queue.splice(0, 32).filter(item =>
      item.deviceId === deviceId && item.epoch === cacheEpoch && now - item.completed <= maxAgeMs);
    const capabilities = relayCapabilities?.deviceId === deviceId && relayCapabilities?.epoch === cacheEpoch
      ? relayCapabilities : undefined;
    // Use a legacy-safe batch to learn the host's schema. Keep cold-start
    // route samples queued while the acknowledgement is in flight.
    const legacyBatch = capabilities ? scopedEvents : scopedEvents.filter(({ event }) =>
      !event.variant || !legacyRelayVariants[event.variant]);
    const batch = legacyBatch.length ? legacyBatch : scopedEvents.slice(-1);
    const deferred = scopedEvents.filter(item => !batch.includes(item));
    try {
      if (!deviceId || !batch.length) return;
      const { executeTool } = await import('../hooks/useToolsAPI');
      const reply = await executeTool({
        toolName: 'p1_employee',
        deviceId,
        args: { action: 'record_operations', events: batch.map(({ event: { status, variant, ...event }, completed }) => ({
          ...event, ...(capabilities?.errors && status != null ? { status } : {}),
          variant: variant && !capabilities?.routes ? legacyRelayVariants[variant] ?? variant : variant,
          outcome: !capabilities?.errors && event.outcome === 'network_error' ? 'unhealthy' : event.outcome,
          age_ms: Math.floor(now - completed),
        })) },
        persistExecution: false,
        signal: AbortSignal.timeout(10_000),
        x_aglit_ai_tool_reason: 'Record anonymous performance timings',
      });
      if (!reply.success) throw new Error('System reporting unavailable');
      // Acknowledge support before sending fields older device runtimes reject.
      relayCapabilities = {
        deviceId, epoch: cacheEpoch,
        errors: reply.data?.supports_relay_errors === true,
        routes: reply.data?.supports_relay_routes === true,
      };
      queue.unshift(...deferred);
      retryDelayMs = 8000;
    } catch {
      relayCapabilities = undefined;
      // Recover observations captured during an outage. The batch IDs make a retry idempotent.
      queue.unshift(...scopedEvents);
      retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
    } finally {
      if (queue.length > 128) queue.splice(128);
      sending = false;
      scheduleFlush();
    }
  }, retryDelayMs);
}

const relaySampleTime = new Map<string, number>();
let relaySampleScope: string | undefined;
export function recordRelayTiming({
  path, elapsedMs, result, operationFamily, failure, targetDeviceId,
}: {
  path: string;
  elapsedMs: number;
  result?: Response;
  operationFamily?: 'tasks' | 'device_auth' | 'stream_connect' | 'stream_offer';
  failure?: 'timeout';
  targetDeviceId?: string;
}) {
  if (!active()) return;
  const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
  if (!deviceId || (targetDeviceId && targetDeviceId !== deviceId) ||
      queue.length >= 125 || document.visibilityState !== 'visible') return;
  const family = operationFamily ?? (path.includes('/remote-desktop/') ? 'stream'
    : /\/(?:active-sessions|approval-oversight)/.test(path) ? 'notifications'
    : path.includes('/chats') ? 'chat'
    : 'device');
  const now = performance.now(), ok = result?.ok === true;
  const outcome = failure ?? (ok ? 'healthy' : !result || result.status === 0 ? 'network_error' :
    result.status === 504 || result.status === 524 ? 'timeout' : 'unhealthy');
  // Bound background polling traffic while retaining terminal errors.
  const scope = JSON.stringify([deviceId, cacheEpoch]);
  if (relaySampleScope !== scope) {
    relaySampleScope = scope;
    relaySampleTime.clear();
  }
  if (ok && now - (relaySampleTime.get(family) ?? -Infinity) < 5000) return;
  if (ok) relaySampleTime.set(family, now);
  const add = (operation: Operation, ms: number, status?: number) => {
    if (!Number.isFinite(ms) || ms < 0) return;
    queue.push({ deviceId, epoch: cacheEpoch, completed: now, event: {
      id: crypto.randomUUID(), operation, variant: family, outcome,
      duration_ms: Math.min(600_000, Math.round(ms)), status,
    } });
  };
  const status = result?.status;
  add('relay_roundtrip', elapsedMs, status != null && status >= 400 && status <= 599 ? status : undefined);
  const phases = new Map<string, number>();
  for (const match of (result?.headers.get('server-timing') ?? '').matchAll(/(worker_scope|worker_route|worker_device_headers|worker_response)\s*;\s*dur=([\d.]+)/g)) {
    phases.set(match[1], Number(match[2]));
  }
  if (phases.size === 4) {
    add('relay_gateway', phases.get('worker_scope')! + phases.get('worker_route')! + phases.get('worker_response')!);
    add('relay_upstream', phases.get('worker_device_headers')!);
  }
  scheduleFlush();
}

export function startOperationsTiming(operation: Operation, timeoutMs: number, targetDeviceId?: string): Timing | undefined {
  if (!active() || document.visibilityState !== 'visible') return;
  const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
  if (!deviceId || (targetDeviceId && targetDeviceId !== deviceId)) return;
  const started = performance.now();
  let pending = true;
  const timer = setTimeout(() => finish('timeout'), timeoutMs);
  function cancel() {
    pending = false;
    clearTimeout(timer);
  }
  function finish(outcome: Outcome, variant?: OperationsFeatureEvent['variant']) {
    if (!pending) return;
    cancel();
    if (document.visibilityState !== 'visible' || queue.length >= 128) return;
    queue.push({ deviceId: deviceId!, epoch: cacheEpoch, completed: performance.now(), event: {
      id: crypto.randomUUID(), operation, outcome, variant,
      duration_ms: Math.min(600_000, Math.round(performance.now() - started)),
    } });
    scheduleFlush();
  }
  return { finish, cancel };
}

let tasks: Timing | undefined;
let tasksOpenedAt = 0;
export function startTasksPageTiming() {
  tasks?.cancel();
  tasksOpenedAt = Date.now();
  tasks = startOperationsTiming('tasks_load', 30_000);
  return () => {
    tasks?.cancel();
    tasks = undefined;
  };
}
export function finishTasksPageTiming(outcome: Outcome, updatedAt?: number) {
  tasks?.finish(outcome, updatedAt != null && updatedAt < tasksOpenedAt ? 'cached' : 'fresh');
  tasks = undefined;
}

const chat = new Map<string, Timing>();
export const startChatTiming = () => startOperationsTiming('chat_first_text', 120_000);
export function bindChatTiming(sessionId: string, timing?: Timing) {
  if (!timing) return;
  chat.get(sessionId)?.cancel();
  if (chat.size >= 32) {
    const oldest = chat.keys().next().value;
    if (oldest) {
      chat.get(oldest)?.cancel();
      chat.delete(oldest);
    }
  }
  chat.set(sessionId, timing);
}
export function finishChatTiming(sessionId: string, outcome: Outcome) {
  chat.get(sessionId)?.finish(outcome);
  chat.delete(sessionId);
}
