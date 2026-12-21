import type { OperationsFeatureEvent } from '@aglit-ai/types';
import analyticsService from '../analytics';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

type Outcome = OperationsFeatureEvent['outcome'];
type Operation = OperationsFeatureEvent['operation'];
type Timing = {
  finish(outcome: Outcome, variant?: OperationsFeatureEvent['variant'], errorText?: string): void;
  cancel(): void;
};

const active = () => typeof window !== 'undefined' &&
  ['dev.aglit.ai', 'console.dev.aglit.ai', 'staging.aglit.ai', 'console.staging.aglit.ai'].includes(window.location.hostname);
const maxAgeMs = 600_000;
const visible = () => typeof document !== 'undefined' && document.visibilityState === 'visible';

// GA carries the same timings from every Console (Dev, Staging and Production), so slowness can be
// compared across environments. The device store below stays Dev/Staging only.
function aglitEnvironment() {
  const host = window.location.hostname;
  if (host === 'dev.aglit.ai' || host.endsWith('.dev.aglit.ai')) return 'dev';
  if (host === 'staging.aglit.ai' || host.endsWith('.staging.aglit.ai')) return 'staging';
  if (host === 'aglit.ai' || host.endsWith('.aglit.ai')) return 'production';
  return 'app';
}
// latency_feature names what the person was doing (chat_list, chat_send, p1_chat.search...);
// latency_operation says how it was measured (one request, one tool call, or a whole flow).
function reportLatency(operation: Operation | 'tool_call', feature: string, variant: string | undefined,
  outcome: string, durationMs: number, extra?: Record<string, number>, errorText?: string) {
  analyticsService.trackEvent('app_latency', {
    aglit_environment: aglitEnvironment(), latency_operation: operation, latency_feature: feature,
    latency_variant: variant ?? 'none', latency_outcome: outcome, duration_ms: durationMs, ...extra,
    ...(errorText ? { error_message: errorText } : {}),
  });
}
// Healthy samples are bounded per feature; failures keep a short floor so bursts stay small.
const gaSampleTime = new Map<string, number>();
function gaDue(feature: string, ok: boolean, now: number) {
  const key = ok ? feature : feature + ':failure';
  if (now - (gaSampleTime.get(key) ?? -Infinity) < (ok ? 15_000 : 2000)) return false;
  if (gaSampleTime.size > 500) gaSampleTime.clear();
  gaSampleTime.set(key, now);
  return true;
}

/** Names the Console feature behind a device request from its method and path (never its query or ids). */
export function relayFeature(method: string, path: string): string {
  const route = path.replace(/^\/remote-access\/api(?=\/)/, '');
  if (/^\/auth\/session\/?$/.test(route)) return 'connect_device';
  if (/\/remote-desktop\//.test(route)) {
    if (/\/offer\/?$/.test(route)) return 'desktop_stream_offer';
    if (/\/ice(?:\/|$)/.test(route)) return 'desktop_stream_ice';
    if (method === 'POST' && /\/(?:connect|sessions)\/?$/.test(route)) return 'desktop_stream_connect';
    return 'desktop_stream';
  }
  if (route === '/chats/stream') return 'chat_send';
  if (route === '/chats/init') return 'chat_create';
  if (route === '/chats/active') return 'live_updates';
  if (/^\/chats\/?$/.test(route)) return method === 'GET' ? 'chat_list' : 'chat_create';
  if (/^\/chats\/[^/]+\/events(?:\/|$)/.test(route)) return 'chat_events';
  if (/^\/chats\/[^/]+\/?$/.test(route)) return method === 'GET' ? 'chat_open' : 'chat_update';
  if (route.startsWith('/chats/')) return 'chat_other';
  if (route.startsWith('/assets/')) return 'assets';
  const segment = route.split('/')[1]?.replace(/[^a-z0-9_-]/gi, '').slice(0, 30);
  return segment ? 'other_' + segment : 'other';
}

// One Console tool call (p1_chat search, p1_employee list...), announced by useToolsAPI's executeTool.
// Kept as an event so Host builds that include executeTool do not pull in the GA reporter.
if (typeof window !== 'undefined') {
  window.addEventListener('aglit-tool-timing', event => {
    const detail = (event as CustomEvent<{ toolName?: unknown; action?: unknown; durationMs?: unknown; outcome?: unknown }>).detail;
    const { toolName, action, durationMs, outcome } = detail ?? {};
    if (typeof toolName !== 'string' || typeof durationMs !== 'number' || !Number.isFinite(durationMs) ||
        durationMs < 0 || typeof outcome !== 'string' || !visible()) return;
    const feature = [toolName, typeof action === 'string' ? action : '']
      .filter(Boolean).join('.').replace(/[^a-z0-9_.-]/gi, '').slice(0, 60);
    if (!gaDue('tool:' + feature, outcome === 'healthy', performance.now())) return;
    reportLatency('tool_call', feature, undefined, outcome, Math.min(600_000, Math.round(durationMs)));
  });
}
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
  path, method = 'GET', elapsedMs, result, operationFamily, failure, targetDeviceId,
}: {
  path: string;
  method?: string;
  elapsedMs: number;
  result?: Response;
  operationFamily?: 'tasks' | 'device_auth' | 'stream_connect' | 'stream_offer';
  failure?: 'timeout';
  targetDeviceId?: string;
}) {
  if (!visible()) return;
  const family = operationFamily ?? (path.includes('/remote-desktop/') ? 'stream'
    : /\/(?:active-sessions|approval-oversight)/.test(path) ? 'notifications'
    : path.includes('/chats') ? 'chat'
    : 'device');
  const now = performance.now(), ok = result?.ok === true;
  const outcome = failure ?? (ok ? 'healthy' : !result || result.status === 0 ? 'network_error' :
    result.status === 504 || result.status === 524 ? 'timeout' : 'unhealthy');
  const status = result?.status;
  const phases = new Map<string, number>();
  for (const match of (result?.headers.get('server-timing') ?? '').matchAll(/(worker_scope|worker_route|worker_device_headers|worker_response)\s*;\s*dur=([\d.]+)/g)) {
    phases.set(match[1], Number(match[2]));
  }
  const gatewayMs = phases.size === 4
    ? phases.get('worker_scope')! + phases.get('worker_route')! + phases.get('worker_response')! : undefined;
  const upstreamMs = phases.size === 4 ? phases.get('worker_device_headers')! : undefined;
  // Channel requests also report the server's whole share: time waiting for the socket's handler
  // and the full dispatch, so the rest of the round trip is transport alone.
  const channel = new Map<string, number>();
  for (const match of (result?.headers.get('server-timing') ?? '').matchAll(/(channel_queue|channel_dispatch)\s*;\s*dur=([\d.]+)/g)) {
    channel.set(match[1], Number(match[2]));
  }
  const serverMs = channel.size === 2 ? channel.get('channel_queue')! + channel.get('channel_dispatch')! : undefined;
  const feature = relayFeature(method, path);
  if (Number.isFinite(elapsedMs) && elapsedMs >= 0 && gaDue('relay:' + feature, ok, now)) {
    const roundtripMs = Math.min(600_000, Math.round(elapsedMs));
    reportLatency('relay_roundtrip', feature, family, outcome, roundtripMs, {
      ...(status ? { http_status: status } : {}),
      ...(gatewayMs !== undefined && upstreamMs !== undefined ? {
        gateway_ms: Math.round(gatewayMs), upstream_ms: Math.round(upstreamMs),
      } : {}),
      ...(serverMs !== undefined ? {
        channel_queue_ms: Math.round(channel.get('channel_queue')!),
        // Server time the inner phases miss: middleware before the scope timer, and work after it.
        ...(gatewayMs !== undefined && upstreamMs !== undefined ? {
          server_untimed_ms: Math.max(0, Math.round(channel.get('channel_dispatch')! - gatewayMs - upstreamMs)),
        } : {}),
        client_network_ms: Math.max(0, Math.round(roundtripMs - serverMs)),
      } : gatewayMs !== undefined && upstreamMs !== undefined ? {
        // Without channel timing (HTTP), this also holds any server time the phases miss.
        client_network_ms: Math.max(0, Math.round(roundtripMs - gatewayMs - upstreamMs)),
      } : {}),
    });
  }
  if (!active()) return;
  const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
  if (!deviceId || (targetDeviceId && targetDeviceId !== deviceId) || queue.length >= 125) return;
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
  add('relay_roundtrip', elapsedMs, status != null && status >= 400 && status <= 599 ? status : undefined);
  if (gatewayMs !== undefined && upstreamMs !== undefined) {
    add('relay_gateway', gatewayMs);
    add('relay_upstream', upstreamMs);
  }
  scheduleFlush();
}

export function startOperationsTiming(operation: Operation, timeoutMs: number, targetDeviceId?: string): Timing | undefined {
  if (!visible()) return;
  const { deviceId, cacheEpoch } = useRemoteScopeStore.getState();
  const recordOnDevice = active() && Boolean(deviceId) && (!targetDeviceId || targetDeviceId === deviceId);
  const started = performance.now();
  let pending = true;
  const timer = setTimeout(() => finish('timeout', undefined, `no result within ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
  function cancel() {
    pending = false;
    clearTimeout(timer);
  }
  function finish(outcome: Outcome, variant?: OperationsFeatureEvent['variant'], errorText?: string) {
    if (!pending) return;
    cancel();
    if (!visible()) return;
    const durationMs = Math.min(600_000, Math.round(performance.now() - started));
    reportLatency(operation, operation, variant, outcome, durationMs, undefined, errorText);
    if (!recordOnDevice || queue.length >= 128) return;
    queue.push({ deviceId: deviceId!, epoch: cacheEpoch, completed: performance.now(), event: {
      id: crypto.randomUUID(), operation, outcome, variant, duration_ms: durationMs,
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
/** A failed first reply carries its error text to Analytics, so a drop-off can be traced to its cause. */
export function finishChatTiming(sessionId: string, outcome: Outcome, error?: unknown) {
  const errorText = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
  chat.get(sessionId)?.finish(outcome, undefined, errorText);
  chat.delete(sessionId);
}
