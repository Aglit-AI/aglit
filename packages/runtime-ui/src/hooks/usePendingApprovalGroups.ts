import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';
import { tools } from '../generated/tool-client';
import {
  pendingApprovalItems,
  type ApprovalChatTarget,
  type PendingApprovalItem,
} from '../utils/pendingApprovalGroups';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { ticketLabelFromSession } from '../utils/sessionParticipants';
import { reportLoadFailure } from '../utils/failureLog';

export function usePendingApprovalGroups(
  targets: ApprovalChatTarget[],
  identity: string,
  matchesUser?: (conversation: SessionConversation) => boolean
) {
  const [isOpen, setOpen] = useState(false);
  const [state, setState] = useState<{
    identity: string;
    items: PendingApprovalItem[];
    loading: boolean;
    error: string;
  }>({ identity, items: [], loading: false, error: '' });
  const current = useRef({ targets, identity, matchesUser });
  current.current = { targets, identity, matchesUser };
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    []
  );
  const close = useCallback(() => {
    generation.current++;
    setOpen(false);
  }, []);
  const open = useCallback(async () => {
    const request = ++generation.current;
    const snapshot = current.current;
    const active = () =>
      generation.current === request && current.current.identity === snapshot.identity;
    setOpen(true);
    setState({ identity: snapshot.identity, items: [], loading: true, error: '' });
    const items: PendingApprovalItem[] = [];
    let failures = 0;
    const uniqueTargets = [
      ...new Map(
        snapshot.targets.map(target => [
          JSON.stringify([target.deviceId, target.employeeId, target.sessionId]),
          target,
        ])
      ).values(),
    ];
    const devices = new Map<string, ApprovalChatTarget[]>();
    for (const target of uniqueTargets) {
      const key = target.deviceId ?? '';
      devices.set(key, [...(devices.get(key) ?? []), target]);
    }
    // One indexed read per device/page, including when scrolling accumulates more chats.
    await Promise.all([...devices].map(async ([deviceId, targets]) => {
      try {
        for (let offset = 0; offset < targets.length; offset += 500) {
          if (!active()) return;
          const page = targets.slice(offset, offset + 500);
          const response = await tools.p1_chat({
            action: 'list_pending_requests',
            targets: page.map(target => ({ employee_id: target.employeeId, session_id: target.sessionId })),
          }, 'Read pending requests for the current filtered chats', {
            employeeId: page[0].employeeId, deviceId: deviceId || undefined,
            persistExecution: false,
          });
          if (!active()) return;
          const data = response.data;
          if (!response.success || !data || data.action !== 'list_pending_requests' ||
              !data.success || !Array.isArray(data.conversations)) throw new Error('Requests unavailable');
          const rows: PendingApprovalItem[] = [];
          for (const conversation of data.conversations as unknown as SessionConversation[]) {
            const target = page.find(target => target.sessionId === conversation.id && target.employeeId === conversation.employeeId);
            if (!target) throw new Error('Unexpected approval chat scope');
            if (snapshot.matchesUser && !snapshot.matchesUser(conversation)) continue;
            rows.push(...pendingApprovalItems(conversation, {
              ...target,
              deviceId: target.deviceId || conversation.sessionContext?.deviceId || undefined,
              title: target.title || conversation.title,
              ticketId: target.ticketId || ticketLabelFromSession(conversation.sessionContext) || undefined,
              taskId: target.taskId || resolveSessionTaskId(conversation) || undefined,
            }));
          }
          if (!active()) return;
          items.push(...rows);
          setState({ identity: snapshot.identity, items: [...items], loading: true, error: '' });
        }
      } catch (failure) {
        failures++;
        if (active()) reportLoadFailure({ what: 'pending-requests', deviceId, employeeId: targets[0]?.employeeId,
          reason: failure instanceof Error ? failure.message : String(failure) });
      }
    }));
    if (active())
      setState({
        identity: snapshot.identity,
        items,
        loading: false,
        error: failures
          ? `${failures} device${failures === 1 ? '' : 's'} could not be checked. Retry to refresh the list.`
          : '',
      });
  }, []);
  return {
    isOpen: isOpen && state.identity === identity,
    items: state.identity === identity ? state.items : [],
    loading: state.identity === identity && state.loading,
    error: state.identity === identity ? state.error : '',
    open,
    close,
  };
}
