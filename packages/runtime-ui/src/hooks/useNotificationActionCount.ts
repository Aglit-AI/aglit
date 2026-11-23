import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { runtimeAPI } from '../api/runtime-api';
import { requestScopedRemoteRaw } from '../api/scoped-remote-request';
import type { ActiveSession } from './internal/sseSubscriptionManager';
import { oversightKey, type OpenTodoChat, type ReviewChat, type OversightItem } from '../components/approvalOversightModel';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { readActiveChatSnapshot } from '../utils/activeChatSnapshot';

export type NotificationDevice = { deviceId: string; employeeId?: string | null };
/** A task paused by a durable wait. Informational: it never adds to the action count. */
export type WaitingChat = {
  deviceId: string; sessionId: string; employeeId: string; taskId: string; taskName: string;
  ticketId?: string; waitingOn: string; since?: string; deadlineAt?: string;
};

const needsAttention = (session: ActiveSession) =>
  Boolean(session.hasPendingApproval || session.awaitingUserMessage || session.pausedAction?.status === 'pending');
const todoKey = (row: Pick<OpenTodoChat, 'deviceId' | 'employeeId' | 'sessionId'>) =>
  JSON.stringify(['todo', row.deviceId, row.employeeId, row.sessionId]);
// A pending-state change re-reads the approval items soon; other chat lifecycle
// changes coalesce. While Notifications is open each computer pushes its to-do
// inventory; only legacy peers without that feed need periodic reconciliation.
const PENDING_REFRESH_MS = 500;
const LIFECYCLE_REFRESH_MS = 5_000;
const LEGACY_ATTENTION_RECONCILE_MS = 60_000;

type AttentionFrame = {
  sessions?: unknown; follow?: unknown; todoAttentionIncomplete?: unknown;
  reviewChats?: unknown; openTodoChats?: unknown; waitingChats?: unknown;
};
type DeviceAttention = {
  openTodoChats: OpenTodoChat[]; reviewChats: ReviewChat[]; waitingChats: WaitingChat[]; incomplete: boolean;
};
const rowsOf = (value: unknown): Array<Record<string, any>> =>
  Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];
/** One computer's to-do inventory from a snapshot or a pushed frame, tagged with its device. */
function parseAttention(frame: AttentionFrame, deviceId: string): DeviceAttention {
  return {
    waitingChats: rowsOf(frame.waitingChats).filter(row => row.sessionId && row.employeeId && row.taskId &&
      typeof row.waitingOn === 'string').map(row => ({ ...row, deviceId }) as WaitingChat),
    reviewChats: rowsOf(frame.reviewChats).filter(row => row.sessionId && row.employeeId && row.taskId)
      .map(row => ({ ...row, deviceId }) as ReviewChat),
    openTodoChats: rowsOf(frame.openTodoChats).filter(row => row.sessionId && row.employeeId &&
      Number.isSafeInteger(row.openTodoCount) && row.openTodoCount >= 1).map(row => ({ ...row, deviceId }) as OpenTodoChat),
    incomplete: frame.todoAttentionIncomplete === true,
  };
}

/** Follow a computer's active-chat stream and report each full sessions frame. */
async function followActiveSessions(
  response: Response, signal: AbortSignal, onFrame: (sessions: ActiveSession[], frame: AttentionFrame) => void,
): Promise<void> {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
    throw new Error(`Active chat stream unavailable (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 2 * 1024 * 1024) throw new Error('Active chat frame too large');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        let event: AttentionFrame & { type?: string };
        try { event = JSON.parse(data); } catch { continue; }
        if (event?.type === 'sessions' && Array.isArray(event.sessions)) onFrame(event.sessions as ActiveSession[], event);
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

/** Use the authorized action inventory for the badge and the Notifications dialog.
 * While `live`, each computer pushes its to-do inventory and active chats on one
 * stream: a request someone else answers leaves the list at once, and only a
 * pending-request change re-reads approval items. */
export function useNotificationActionCount(devices: readonly NotificationDevice[] | string, { live = false }: { live?: boolean } = {}) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const inventory: readonly NotificationDevice[] = typeof devices === 'string' ? [{ deviceId: devices }] : devices;
  const deviceOwners = new Map<string, string | null>();
  for (const { deviceId, employeeId } of inventory) {
    // Every accessible computer is read on its own e2e connection; one failing never hides the others.
    if (deviceId) deviceOwners.set(deviceId, employeeId || deviceOwners.get(deviceId) || null);
  }
  const deviceIds = [...deviceOwners.keys()].sort();
  const deviceScopes = deviceIds.map(deviceId => ({ deviceId, employeeId: deviceOwners.get(deviceId) }));
  const enabled = Boolean(account && deviceIds.length);
  const scope = JSON.stringify([account, deviceScopes]);
  const lifecycleKey = useSessionStreamingStore(state => JSON.stringify(
    Object.entries(state.activeSessions)
      .filter(([, row]) => row.deviceId ? deviceIds.includes(row.deviceId) : deviceIds.length === 1)
      .map(([sessionId, row]) => [sessionId, row.deviceId, row.status, row.executionStatus])
      .sort(([left], [right]) => (left ?? '').localeCompare(right ?? ''))
  ));
  const targetsKey = useSessionStreamingStore(state => JSON.stringify(
    Object.entries(state.activeSessions)
      .filter(([, row]) => (row.deviceId ? deviceIds.includes(row.deviceId) : deviceIds.length === 1) &&
        (row.hasPendingApproval || row.awaitingUserMessage ||
          row.pausedAction?.status === 'pending'))
      .map(([sessionId, row]) => ({ sessionId, employeeId: row.employeeId,
        deviceId: row.deviceId || deviceIds[0],
        requestId: row.pausedAction?.id,
        hasPendingApproval: row.hasPendingApproval === true,
        awaitingUserMessage: row.awaitingUserMessage === true }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  ));
  const targets: Array<{ sessionId: string; employeeId?: string; deviceId: string }> = JSON.parse(targetsKey);
  const query = useQuery({
    queryKey: ['notification-action-count', account, deviceScopes],
    // Discover requests even when the local stream missed the first pending flag.
    enabled,
    retry: false,
    // A second request in a pending session changes its pausedAction id, which is
    // part of targetsKey, so the stream drives that reconciliation too.
    refetchInterval: false,
    queryFn: async ({ signal }) => {
      const items = new Map<string, OversightItem>();
      const openTodoChats = new Map<string, OpenTodoChat>();
      const reviewChats: ReviewChat[] = [];
      const waitingChats: WaitingChat[] = [];
      let incomplete = false;
      await Promise.all(deviceScopes.map(async ({ deviceId }) => {
        let discovered: Array<{ sessionId: string; employeeId?: string }> = targets.filter(target => target.deviceId === deviceId);
        try {
          const url = new URL(runtimeAPI.getActiveSessionsStreamUrl(null, { deviceId }), window.location.origin);
          url.searchParams.set('todoAttention', 'true');
          const response = await requestScopedRemoteRaw({ deviceId }, url.pathname + url.search, {
            method: 'GET',
            signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
            headers: { Accept: 'text/event-stream' },
          });
          // Read one authorized snapshot and release the stream. Provider liveness
          // must not decide whether a pending approval or clarification is counted.
          const sessions = await readActiveChatSnapshot(response, async event => {
            const attention = parseAttention(event as AttentionFrame, deviceId);
            waitingChats.push(...attention.waitingChats);
            reviewChats.push(...attention.reviewChats);
            if (attention.incomplete) incomplete = true;
            for (const row of attention.openTodoChats)
              openTodoChats.set(JSON.stringify([deviceId, row.employeeId, row.sessionId]), row);
            return event;
          }, session =>
            Boolean(session.hasPendingApproval || session.awaitingUserMessage ||
              session.pausedAction?.status === 'pending'));
          // A fresh snapshot owns absence too. Old client-only/native-thread rows
          // must not keep querying chats that are no longer pending.
          discovered = sessions.flatMap(({ sessionId, employeeId }) =>
            sessionId && employeeId ? [{ sessionId, employeeId }] : []);
        } catch {
          incomplete = true;
        }
        if (signal.aborted) return;
        await Promise.all(discovered.map(async target => {
          if (!target.employeeId) {
            incomplete = true;
            return;
          }
          try {
            const response = await runtimeAPI.listApprovalOversight(target.sessionId, target.employeeId, {
              deviceId, signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
            });
            if (!Array.isArray(response.items) || response.items.some(row =>
              row.deviceId !== deviceId || row.employeeId !== target.employeeId || row.sessionId !== target.sessionId)) {
              incomplete = true;
              return;
            }
            for (const row of response.items) items.set(oversightKey(row), row);
          } catch {
            incomplete = true;
          }
        }));
      }));
      const chatsWithInput = new Set([...items.values()].filter(row => row.kind !== 'approval')
        .map(row => JSON.stringify([row.deviceId, row.employeeId, row.sessionId])));
      const todoChats = [...openTodoChats.entries()].filter(([key]) => !chatsWithInput.has(key)).map(([, row]) => row);
      return { count: items.size + todoChats.length, items: [...items.values()], todoChats, reviewChats, waitingChats, incomplete };
    },
  });
  const refresh = query.refetch;
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshDue = useRef(0);
  const scheduleRefresh = useCallback((delayMs: number, restart = false) => {
    const due = Date.now() + delayMs;
    if (refreshTimer.current !== null) {
      if (refreshDue.current <= due) return;
      clearTimeout(refreshTimer.current);
    }
    refreshDue.current = due;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      // A live change restarts an older read, which may predate it. Lifecycle
      // reconciliation joins one, so a busy computer cannot starve its scan.
      void refresh({ cancelRefetch: restart });
    }, delayMs);
  }, [refresh]);
  const lastTargetsKey = useRef(targetsKey);
  useEffect(() => {
    if (!enabled) return;
    // Coalesce bursts of pending-state changes into one reconciliation.
    const pendingChanged = lastTargetsKey.current !== targetsKey;
    lastTargetsKey.current = targetsKey;
    // While live, computers push lifecycle changes themselves.
    if (live && !pendingChanged) return;
    scheduleRefresh(pendingChanged ? PENDING_REFRESH_MS : LIFECYCLE_REFRESH_MS);
  }, [enabled, live, scope, targetsKey, lifecycleKey, scheduleRefresh]);
  useEffect(() => () => {
    if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
  }, [scope]);

  // Rows a live frame shows are no longer pending. A newer inventory replaces them.
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => setCleared(new Set()), [query.dataUpdatedAt, scope]);
  // Pushed per-computer inventories; each replaces that computer's snapshot rows.
  const [liveAttention, setLiveAttention] = useState<Readonly<Record<string, DeviceAttention>>>({});
  const dataRef = useRef(query.data);
  dataRef.current = query.data;
  useEffect(() => {
    if (!live || !enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Only old peers without the projection need periodic inventory reconciliation.
    const legacyDevices = new Set<string>();
    const reconcile = setInterval(() => {
      if (legacyDevices.size) scheduleRefresh(0);
    }, LEGACY_ATTENTION_RECONCILE_MS);
    for (const { deviceId } of deviceScopes) void (async () => {
      // A computer without the follow stream answers once and closes; use its plain
      // active-chat stream from then on instead of reconnecting for snapshots.
      let follows = true;
      for (let failures = 0; !signal.aborted;) {
        let lastPending: string | undefined;
        let sawFrame = false;
        try {
          const url = new URL(runtimeAPI.getActiveSessionsStreamUrl(null, { deviceId }), window.location.origin);
          if (follows) {
            url.searchParams.set('todoAttention', 'true');
            url.searchParams.set('follow', 'true');
          }
          const response = await requestScopedRemoteRaw({ deviceId }, url.pathname + url.search, {
            method: 'GET', signal, headers: { Accept: 'text/event-stream' },
          });
          await followActiveSessions(response, signal, (sessions, frame) => {
            failures = 0;
            if (follows && !sawFrame && frame.follow !== true) {
              follows = false;
              legacyDevices.add(deviceId);
            }
            sawFrame = true;
            if (follows) {
              const attention = parseAttention(frame, deviceId);
              setLiveAttention(previous => ({ ...previous, [deviceId]: attention }));
              // A pushed inventory is current; no earlier local clearing applies to its to-dos.
              const prefix = JSON.stringify(['todo', deviceId]).slice(0, -1) + ',';
              setCleared(previous => [...previous].some(key => key.startsWith(prefix))
                ? new Set([...previous].filter(key => !key.startsWith(prefix))) : previous);
            }
            const pending = new Set(sessions.filter(needsAttention).map(session => session.sessionId));
            const resumed = new Set(sessions.filter(session =>
              session.status !== 'stopped' && session.status !== 'ended').map(session => session.sessionId));
            const data = dataRef.current;
            const gone = [
              ...(data?.items ?? []).filter(row => row.deviceId === deviceId && !pending.has(row.sessionId)).map(oversightKey),
              // The device lists a stuck chat only while it is stopped; a running one is being handled.
              ...(follows ? [] : data?.todoChats ?? []).filter(row => row.deviceId === deviceId && resumed.has(row.sessionId)).map(todoKey),
            ];
            if (gone.length) setCleared(previous => gone.every(key => previous.has(key))
              ? previous : new Set([...previous, ...gone]));
            const pendingKey = JSON.stringify(sessions.filter(needsAttention)
              .map(session => [session.sessionId, session.pausedAction?.id ?? null]).sort());
            // On connect, re-read only if this computer's pending chats differ from the items held.
            const held = JSON.stringify([...new Set((data?.items ?? []).filter(row => row.deviceId === deviceId)
              .map(row => row.sessionId))].sort());
            const pendingNow = JSON.stringify([...pending].sort());
            if (lastPending === undefined ? held !== pendingNow : pendingKey !== lastPending)
              scheduleRefresh(PENDING_REFRESH_MS, true);
            lastPending = pendingKey;
          });
        } catch {
          failures++;
        }
        if (signal.aborted) return;
        // Reconnect promptly after a normal close; back off while a computer is unreachable.
        const delayMs = failures ? Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5)) : 1_000;
        await new Promise(resolve => {
          const timer = setTimeout(resolve, delayMs);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined); }, { once: true });
        });
      }
    })();
    return () => {
      controller.abort();
      clearInterval(reconcile);
      setLiveAttention({});
    };
    // deviceScopes is derived from scope.
  }, [live, enabled, scope, scheduleRefresh]);

  const items = (query.data?.items ?? []).filter(row => !cleared.has(oversightKey(row)));
  const pushed = Object.values(liveAttention);
  const isPushed = (row: { deviceId: string }) => Object.prototype.hasOwnProperty.call(liveAttention, row.deviceId);
  const chatsWithInput = new Set(items.filter(row => row.kind !== 'approval')
    .map(row => JSON.stringify([row.deviceId, row.employeeId, row.sessionId])));
  const todoChats = [
    ...(query.data?.todoChats ?? []).filter(row => !isPushed(row)),
    ...pushed.flatMap(rows => rows.openTodoChats)
      .filter(row => !chatsWithInput.has(JSON.stringify([row.deviceId, row.employeeId, row.sessionId]))),
  ].filter(row => !cleared.has(todoKey(row)));
  const reviewChats = [...(query.data?.reviewChats ?? []).filter(row => !isPushed(row)), ...pushed.flatMap(rows => rows.reviewChats)];
  const waitingChats = [...(query.data?.waitingChats ?? []).filter(row => !isPushed(row)), ...pushed.flatMap(rows => rows.waitingChats)];
  return {
    // A failed chat read must not hide requests verified in the other chats.
    count: query.data ? items.length + todoChats.length : undefined,
    items,
    reviewChats,
    waitingChats,
    todoChats,
    incomplete: query.data?.incomplete === true || query.isError || pushed.some(rows => rows.incomplete),
    loading: query.isFetching,
    hasDevices: deviceIds.length > 0,
    refresh: query.refetch,
    scope,
  };
}
