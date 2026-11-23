import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';

import { runtimeAPI } from '../api/runtime-api';
import { requestScopedRemoteRaw } from '../api/scoped-remote-request';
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

/** Use the authorized action inventory for the badge and the Notifications dialog. */
export function useNotificationActionCount(devices: readonly NotificationDevice[] | string) {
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
            const frame = event as { reviewChats?: Array<Omit<ReviewChat, 'deviceId'>>; openTodoChats?: Array<Omit<OpenTodoChat, 'deviceId'>>;
              waitingChats?: Array<Omit<WaitingChat, 'deviceId'>>; todoAttentionIncomplete?: boolean };
            for (const row of Array.isArray(frame.waitingChats) ? frame.waitingChats : []) {
              if (row?.sessionId && row.employeeId && row.taskId && typeof row.waitingOn === 'string')
                waitingChats.push({ ...row, deviceId });
            }
            for (const row of frame.reviewChats ?? []) {
              if (row.sessionId && row.employeeId && row.taskId) reviewChats.push({ ...row, deviceId });
            }
            if (frame.todoAttentionIncomplete) incomplete = true;
            if (Array.isArray(frame.openTodoChats)) {
              for (const row of frame.openTodoChats) {
                if (!row.sessionId || !row.employeeId || !Number.isSafeInteger(row.openTodoCount) || row.openTodoCount < 1) continue;
                openTodoChats.set(JSON.stringify([deviceId, row.employeeId, row.sessionId]), { ...row, deviceId });
              }
            }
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
  useEffect(() => {
    if (!enabled || refreshTimer.current !== null) return;
    // Coalesce bursts of pending-state changes into one reconciliation.
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      void refresh({ cancelRefetch: false });
    }, 500);
  }, [enabled, scope, targetsKey, lifecycleKey, refresh]);
  useEffect(() => () => {
    if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
  }, [scope]);
  return {
    // A failed chat read must not hide requests verified in the other chats.
    count: query.data?.count,
    items: query.data?.items ?? [],
    reviewChats: query.data?.reviewChats ?? [],
    waitingChats: query.data?.waitingChats ?? [],
    todoChats: query.data?.todoChats ?? [],
    incomplete: query.data?.incomplete === true || query.isError,
    loading: query.isFetching,
    hasDevices: deviceIds.length > 0,
    refresh: query.refetch,
    scope,
  };
}
