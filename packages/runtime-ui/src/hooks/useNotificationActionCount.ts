import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';

import { runtimeAPI } from '../api/runtime-api';
import { oversightKey, type OversightItem } from '../components/approvalOversightModel';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

/** Use the authorized action inventory for the badge and the Notifications dialog. */
export function useNotificationActionCount(deviceId?: string | null, employeeId?: string | null) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const eventRevision = useSessionStreamingStore(state => state.eventRevision);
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
    queryKey: ['notification-action-count', account, deviceId, employeeId, targetsKey],
    enabled: Boolean(account && deviceId && targets.length),
    retry: false,
    // More than one request can arrive while the session's pending flag stays true.
    // Reconcile with the original inventory without requiring the dialog to open.
    refetchInterval: 15_000,
    queryFn: async () => {
      const items = new Map<string, OversightItem>();
      let incomplete = false;
      if (!deviceId) return { count: 0, items: [], incomplete };
      for (const target of targets) {
        if (!target.employeeId) {
          incomplete = true;
          continue;
        }
        try {
          const response = await runtimeAPI.listApprovalOversight(target.sessionId, target.employeeId, { deviceId });
          if (!Array.isArray(response.items) || response.items.some(row =>
            row.deviceId !== deviceId || row.employeeId !== target.employeeId || row.sessionId !== target.sessionId)) {
            incomplete = true;
            continue;
          }
          for (const row of response.items) items.set(oversightKey(row), row);
        } catch {
          incomplete = true;
        }
      }
      return { count: items.size, items: [...items.values()], incomplete };
    },
  });
  const refresh = query.refetch;
  useEffect(() => {
    if (!account || !deviceId || !targets.length) return;
    // Session snapshots can add requests without changing the first pending action.
    const timer = setTimeout(() => { void refresh(); }, 500);
    return () => clearTimeout(timer);
  }, [account, deviceId, targetsKey, eventRevision, refresh]);
  return {
    // A failed chat read must not hide requests verified in the other chats.
    count: targets.length ? query.data?.count : 0,
    items: query.data?.items ?? [],
    incomplete: query.data?.incomplete === true || query.isError,
    loading: query.isFetching,
    refresh: query.refetch,
  };
}
