import { useQuery } from '@tanstack/react-query';

import { runtimeAPI } from '../api/runtime-api';
import { oversightKey } from '../components/approvalOversightModel';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { deriveSessionActivityState } from '../stores/sessionActivityState';
import { useWebChatDockStore } from '../stores/webChatDockStore';

/** Read requests only for live chats needing input, never scan the entire history. */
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
    staleTime: 15_000,
    retry: false,
    queryFn: async () => {
      const keys = new Set<string>();
      const remaining = [...targets];
      await Promise.all(Array.from({ length: Math.min(3, remaining.length) }, async () => {
        while (remaining.length) {
          const target = remaining.shift()!;
          if (!target.employeeId || !deviceId) throw new Error('Request scope unavailable');
          const response = await runtimeAPI.listApprovalOversight(target.sessionId, target.employeeId, { deviceId });
          if (!Array.isArray(response.items) || response.items.some(row =>
            row.deviceId !== deviceId || row.employeeId !== target.employeeId || row.sessionId !== target.sessionId))
            throw new Error('Request scope changed');
          response.items.forEach(row => keys.add(oversightKey(row)));
          // A chat can await an ordinary reply without a structured question.
          if (target.awaitingReply && !response.items.some(row => row.kind === 'clarification' || row.kind === 'reply'))
            keys.add(JSON.stringify([deviceId, target.employeeId, target.sessionId, 'reply']));
        }
      }));
      return keys.size;
    },
  });
  return { count: targets.length ? (query.isError ? undefined : query.data) : 0, refresh: query.refetch };
}
