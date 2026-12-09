import { useCallback, useMemo, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { OLDER_SESSION_HISTORY_PAGE_SIZE } from '../../constants/sessionHistoryPagination';
import { peekRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { TextChatTimeline } from '../chat/text/TextChatTimeline';
import { useHandoffHistory } from '../chat/dialog/useHandoffHistory';
import { resolveRuntimeChatConversation } from '../chat/dialog/runtimeChatResponse';

const deviceName = (deviceId: string | null | undefined) => deviceId
  ? (peekRemoteDeviceInventory() as { devices?: Array<{ deviceId: string; deviceName: string }> } | null | undefined)
    ?.devices?.find(device => device.deviceId === deviceId)?.deviceName ?? null
  : null;

type Boundary = { cursor?: string; messageOffset: number; toolOffset: number; messages: boolean; tools: boolean };
const boundaryOf = (page: SessionConversation): Boundary => {
  const context = page.sessionContext ?? {};
  return {
    cursor: context.nextMessageCursor ?? undefined,
    messageOffset: context.nextMessageOffset ?? context.loadedMessageCount ?? page.messages.length,
    toolOffset: context.nextToolExecutionOffset ?? context.loadedToolExecutionCount ?? page.toolExecutions.length,
    messages: context.hasOlderMessages === true,
    tools: context.hasOlderToolExecutions === true,
  };
};

/**
 * A handed-off task's chat on a computer this browser is not paired with, read through
 * a team computer it is verified with. One conversation: the holder's chat at the
 * bottom, its own older pages and then each earlier hop's chat as you scroll up.
 * Read-only: replies and approvals need a direct, paired connection to the holder.
 */
export function HandoffRelayedChatView({ conversation }: { conversation: SessionConversation }) {
  const holderId = conversation.sessionContext?.deviceId ?? null;
  const viaId = conversation.sessionContext?.handoffRelayDeviceId ?? null;
  const holder = deviceName(holderId) || conversation.agentName || 'the computer holding this task';
  const via = deviceName(viaId) || 'a computer you are verified with';
  const [older, setOlder] = useState<{ pages: SessionConversation[]; boundary: Boundary; loading: boolean; failed: boolean }>(
    () => ({ pages: [], boundary: boundaryOf(conversation), loading: false, failed: false }));
  const request = useRef<AbortController | null>(null);
  const ownHistoryRemaining = older.boundary.messages || older.boundary.tools;
  const loadOwnOlder = useCallback(async () => {
    if (!ownHistoryRemaining || request.current || !holderId) return;
    const controller = new AbortController();
    request.current = controller;
    setOlder(state => ({ ...state, loading: true, failed: false }));
    try {
      const { boundary } = older;
      const result = await getRuntimeAPI().getChat(conversation.id, conversation.employeeId, {
        compactHistory: true,
        includeMessages: boundary.messages,
        includeToolExecutions: boundary.tools,
        messageLimit: OLDER_SESSION_HISTORY_PAGE_SIZE,
        toolExecutionLimit: OLDER_SESSION_HISTORY_PAGE_SIZE,
        messageOffset: boundary.messageOffset,
        toolExecutionOffset: boundary.toolOffset,
        messageCursor: boundary.cursor,
      }, holderId, { signal: controller.signal, timeoutMs: 30_000, revalidateAuthorization: true });
      const page = result.success === false ? undefined : resolveRuntimeChatConversation(result);
      if (!page || page.id !== conversation.id || page.employeeId !== conversation.employeeId ||
          page.sessionContext?.deviceId !== holderId) throw new Error('Older hand-off page changed');
      const next = boundaryOf(page);
      if ((next.messages || next.tools) && next.cursor === boundary.cursor &&
          next.messageOffset === boundary.messageOffset && next.toolOffset === boundary.toolOffset)
        throw new Error('Older hand-off page did not advance');
      setOlder(state => ({ pages: [page, ...state.pages], boundary: next, loading: false, failed: false }));
    } catch (error) {
      console.error('[HandoffRelayedChat] Older page read failed', error instanceof Error ? error.message : String(error));
      if (!controller.signal.aborted) setOlder(state => ({ ...state, loading: false, failed: true }));
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [ownHistoryRemaining, holderId, older, conversation.id, conversation.employeeId]);
  const own = useMemo(() => {
    if (!older.pages.length) return conversation;
    const messages = new Map<string, SessionConversation['messages'][number]>();
    const tools = new Map<string, SessionConversation['toolExecutions'][number]>();
    for (const page of [...older.pages, conversation]) {
      page.messages.forEach((message, index) => messages.set(message.id ?? `${page.id}:${index}`, message));
      page.toolExecutions.forEach((tool, index) => tools.set(tool.id ?? `${page.id}:tool:${index}`, tool));
    }
    return { ...conversation, messages: [...messages.values()], toolExecutions: [...tools.values()] };
  }, [conversation, older.pages]);
  const handoff = useHandoffHistory(own, OLDER_SESSION_HISTORY_PAGE_SIZE, ownHistoryRemaining);
  const displayed = useMemo(() => handoff.messages.length || handoff.tools.length
    ? { ...own, messages: [...handoff.messages, ...own.messages], toolExecutions: [...handoff.tools, ...own.toolExecutions] }
    : own, [handoff.messages, handoff.tools, own]);
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-white" data-testid="handoff-relayed-chat">
      <div role="status" className="border-b border-gray-200 bg-gray-50 px-4 py-2 text-center text-xs text-gray-600">
        This task is on {holder}. You are viewing it through {via}; pair this browser with {holder} to reply.
      </div>
      <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        <TextChatTimeline
          deviceId={holderId}
          sessionId={conversation.id}
          employeeId={conversation.employeeId}
          sessionProp={displayed}
          pendingToolApproval={null}
          approvingToolId={null}
          onReviewPendingApproval={() => undefined}
          hasOlderHistory={ownHistoryRemaining || handoff.hasOlder}
          loadingOlderHistory={ownHistoryRemaining ? older.loading : handoff.loading}
          olderHistoryLoadFailed={ownHistoryRemaining ? older.failed : Boolean(handoff.unavailable)}
          olderHistoryUnavailable={ownHistoryRemaining ? null : handoff.unavailable}
          olderHistoryReconnectingTo={ownHistoryRemaining ? null : handoff.reconnectingTo}
          skippedHistoryHandoffIds={handoff.skippedHandoffIds}
          olderHistoryVersion={handoff.version + older.pages.length}
          onSkipOlderHistory={!ownHistoryRemaining && handoff.canSkip ? handoff.skip : undefined}
          onLoadOlderHistory={ownHistoryRemaining ? loadOwnOlder : handoff.retry}
        />
      </div>
    </div>
  );
}
