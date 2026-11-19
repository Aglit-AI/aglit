import { useQuery } from '@tanstack/react-query';

import { runtimeAPI } from '../api/runtime-api';
import { oversightKey, type OversightItem } from '../components/approvalOversightModel';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { deriveSessionActivityState } from '../stores/sessionActivityState';
import { useWebChatDockStore } from '../stores/webChatDockStore';

/** Use the authorized action inventory for the badge and the Notifications dialog. */
export function useNotificationActionCount(deviceId?: string | null, employeeId?: string | null) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const targetsKey = useSessionStreamingStore(state => JSON.stringify(
    Object.entries(state.activeSessions)
      .filter(([, row]) => (!employeeId || row.employeeId === employeeId) &&
        (!row.deviceId || row.deviceId === deviceId) &&
        !deriveSessionActivityState(row).isEnded &&
        !deriveSessionActivityState(row).isStopped &&
        (row.hasPendingApproval || row.awaitingUserMessage ||
          row.pausedAction?.status === 'pending'))
      .map(([sessionId, row]) => ({ sessionId, employeeId: row.employeeId,
        requestId: row.pausedAction?.id, awaitingReply: row.awaitingUserMessage === true }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  ));
  const targets: Array<{ sessionId: string; employeeId?: string; awaitingReply: boolean }> = JSON.parse(targetsKey);
  const query = useQuery({
    queryKey: ['notification-action-count', account, deviceId, employeeId, targetsKey],
    enabled: Boolean(account && deviceId && targets.length),
    retry: false,
    queryFn: async () => {
      const keys = new Set<string>();
      const items = new Map<string, OversightItem>();
      let incomplete = false;
      if (!deviceId) return { count: keys.size, items: [], incomplete };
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
          for (const row of response.items) {
            const key = oversightKey(row);
            keys.add(key);
            items.set(key, row);
          }
          // An ordinary reply can lack a structured question, but only the
          // authorized inventory can supply the row used to open it.
          if (target.awaitingReply && !response.items.some(row => row.kind === 'clarification' || row.kind === 'reply')) {
            keys.add(JSON.stringify([deviceId, target.employeeId, target.sessionId, 'reply']));
          }
        } catch {
          incomplete = true;
        }
      }
      return { count: keys.size, items: [...items.values()], incomplete };
    },
  });
  return {
    count: targets.length ? (query.data?.incomplete ? undefined : query.data?.count) : 0,
    items: query.data?.items ?? [],
    incomplete: query.data?.incomplete === true || query.isError,
    loading: query.isFetching,
    refresh: query.refetch,
  };
}
