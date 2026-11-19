import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';

import { runtimeAPI } from '../api/runtime-api';
import { requestScopedRemoteRaw } from '../api/scoped-remote-request';
import { oversightKey, type OversightItem } from '../components/approvalOversightModel';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { readActiveChatSnapshot } from '../utils/activeChatSnapshot';

/** Use the authorized action inventory for the badge and the Notifications dialog. */
export function useNotificationActionCount(deviceId?: string | null, employeeId?: string | null) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  // The active-sessions stream owns pending state. Reconcile only when the pending
  // set (or a session's pending request id) changes — never per stream event and
  // never on a timer: per-event refreshes re-read every pending chat while any
  // session was streaming tokens.
  const targetsKey = useSessionStreamingStore(state => JSON.stringify(
    Object.entries(state.activeSessions)
      .filter(([, row]) => (!employeeId || row.employeeId === employeeId) &&
        (!row.deviceId || row.deviceId === deviceId) &&
        (row.hasPendingApproval || row.awaitingUserMessage ||
          row.pausedAction?.status === 'pending'))
      .map(([sessionId, row]) => ({ sessionId, employeeId: row.employeeId,
        requestId: row.pausedAction?.id,
        hasPendingApproval: row.hasPendingApproval === true,
        awaitingUserMessage: row.awaitingUserMessage === true }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  ));
  const targets: Array<{ sessionId: string; employeeId?: string }> = JSON.parse(targetsKey);
  const query = useQuery({
    queryKey: ['notification-action-count', account, deviceId, employeeId],
    // Discover requests even when the local stream missed the first pending flag.
    enabled: Boolean(account && deviceId),
    retry: false,
    // A second request in a pending session changes its pausedAction id, which is
    // part of targetsKey, so the stream drives that reconciliation too.
    refetchInterval: false,
    queryFn: async ({ signal }) => {
      const items = new Map<string, OversightItem>();
      let incomplete = false;
      if (!deviceId) return { count: 0, items: [], incomplete };
      const discovered = new Map(targets.map(target => [target.sessionId, target]));
      try {
        const url = new URL(runtimeAPI.getActiveSessionsStreamUrl(null, { deviceId }), window.location.origin);
        const response = await requestScopedRemoteRaw({ deviceId }, url.pathname + url.search, {
          method: 'GET',
          signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
          headers: { Accept: 'text/event-stream' },
        });
        // Read one authorized snapshot and release the stream. Provider liveness
        // must not decide whether a pending approval or clarification is counted.
        const sessions = await readActiveChatSnapshot(response, async event => event, session =>
          Boolean(session.hasPendingApproval || session.awaitingUserMessage ||
            session.pausedAction?.status === 'pending'));
        // A fresh snapshot owns absence too. Old client-only/native-thread rows
        // must not keep querying chats that are no longer pending.
        discovered.clear();
        for (const session of sessions) {
          if (session.sessionId && session.employeeId &&
              (!employeeId || session.employeeId === employeeId)) {
            discovered.set(session.sessionId, { sessionId: session.sessionId, employeeId: session.employeeId });
          }
        }
      } catch {
        incomplete = true;
      }
      await Promise.all([...discovered.values()].map(async target => {
        if (!target.employeeId) {
          incomplete = true;
          return;
        }
        try {
          const response = await runtimeAPI.listApprovalOversight(target.sessionId, target.employeeId, { deviceId });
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
      return { count: items.size, items: [...items.values()], incomplete };
    },
  });
  const refresh = query.refetch;
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!account || !deviceId || refreshTimer.current !== null) return;
    // Coalesce bursts of pending-state changes into one reconciliation.
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      void refresh({ cancelRefetch: false });
    }, 500);
  }, [account, deviceId, employeeId, targetsKey, refresh]);
  useEffect(() => () => {
    if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
  }, [account, deviceId, employeeId]);
  return {
    // A failed chat read must not hide requests verified in the other chats.
    count: query.data?.count,
    items: query.data?.items ?? [],
    incomplete: query.data?.incomplete === true || query.isError,
    loading: query.isFetching,
    refresh: query.refetch,
  };
}
