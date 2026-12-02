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

function scheduleFlush() {
  if (sending || flushTimer || !queue.length) return;
  flushTimer = setTimeout(async () => {
    flushTimer = undefined;
    sending = true;
    const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
    const now = performance.now();
    const batch = queue.splice(0, 32).filter(item =>
      item.deviceId === deviceId && item.epoch === cacheEpoch && now - item.completed <= maxAgeMs);
    try {
      if (!deviceId || !batch.length) return;
      const { executeTool } = await import('../hooks/useToolsAPI');
      const reply = await executeTool({
        toolName: 'p1_employee',
        deviceId,
        args: { action: 'record_operations', events: batch.map(item => ({
          ...item.event, age_ms: Math.floor(now - item.completed),
        })) },
        persistExecution: false,
        signal: AbortSignal.timeout(10_000),
        x_aglit_ai_tool_reason: 'Record anonymous performance timings',
      });
      if (!reply.success) throw new Error('OpEx reporting unavailable');
      retryDelayMs = 8000;
    } catch {
      // Recover observations captured during an outage. The batch IDs make a retry idempotent.
      queue.unshift(...batch);
      if (queue.length > 128) queue.splice(128);
      retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
    } finally {
      sending = false;
      scheduleFlush();
    }
  }, retryDelayMs);
}

const relaySampleTime = new Map<string, number>();
export function recordRelayTiming(path: string, elapsedMs: number, result?: Response, operationFamily?: 'tasks') {
  if (!active()) return;
  const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
  if (!deviceId || queue.length >= 125 || document.visibilityState !== 'visible') return;
  const family = operationFamily ?? (path.includes('/remote-desktop/') ? 'stream'
    : /\/(?:active-sessions|approval-oversight)/.test(path) ? 'notifications'
    : path.includes('/chats') ? 'chat'
    : 'device');
  const now = performance.now(), ok = result?.ok === true;
  // Bound background polling traffic while retaining terminal errors.
  if (ok && now - (relaySampleTime.get(family) ?? -Infinity) < 5000) return;
  if (ok) relaySampleTime.set(family, now);
  const add = (operation: Operation, ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) return;
    queue.push({ deviceId, epoch: cacheEpoch, completed: now, event: {
      id: crypto.randomUUID(), operation, variant: family, outcome: ok ? 'healthy' :
        result?.status === 504 || result?.status === 524 ? 'timeout' : 'unhealthy',
      duration_ms: Math.min(600_000, Math.round(ms)),
    } });
  };
  add('relay_roundtrip', elapsedMs);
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
