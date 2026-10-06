import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';
import { runtimeAPI } from '../api/runtime-api';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import {
  approvalOwnerScope,
  pendingApprovalItems,
  type ApprovalChatTarget,
  type PendingApprovalItem,
} from '../utils/pendingApprovalGroups';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { ticketLabelFromSession } from '../utils/sessionParticipants';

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
          JSON.stringify([target.deviceId, target.workspaceId, target.agentId, target.sessionId]),
          target,
        ])
      ).values(),
    ];
    for (const target of uniqueTargets) {
      if (!active()) break;
      try {
        const response = await runtimeAPI.instance.getChat(
          target.sessionId,
          target.agentId,
          { includeMessages: false, includeToolExecutions: false },
          target.workspaceId,
          target.deviceId,
          { revalidateAuthorization: true }
        );
        if (!active()) break;
        const conversation = (response.conversation ?? response.chat) as
          | SessionConversation
          | undefined;
        if (response.success === false || !conversation) throw new Error('Chat unavailable');
        const rows = pendingApprovalItems(conversation, {
          ...target,
          deviceId: target.deviceId || conversation.sessionContext?.deviceId || undefined,
          workspaceId: target.workspaceId || conversation.sessionContext?.workspaceId || undefined,
          title: target.title || conversation.title,
          ticketId:
            target.ticketId || ticketLabelFromSession(conversation.sessionContext) || undefined,
          taskId: target.taskId || resolveSessionTaskId(conversation) || undefined,
        });
        if (snapshot.matchesUser && !snapshot.matchesUser(conversation)) continue;
        const store = useSessionConversationStore.getState();
        const existing = store.getConversation(target.sessionId, approvalOwnerScope(target));
        store.updateConversation(target.sessionId, {
          ...conversation,
          messages: existing?.messages ?? conversation.messages,
          toolExecutions: existing?.toolExecutions ?? conversation.toolExecutions,
        });
        items.push(...rows);
      } catch {
        failures++;
      }
    }
    if (active())
      setState({
        identity: snapshot.identity,
        items,
        loading: false,
        error: failures
          ? `${failures} chat${failures === 1 ? '' : 's'} could not be checked. Retry to refresh the list.`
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
