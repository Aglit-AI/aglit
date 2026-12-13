import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { SessionConversation, TaskReassignmentActivity } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { captureWarmChatRead, hasWarmChatRead, nativeChatReadScope, subscribeWarmChatReads, warmChatReadRevision } from '../../../utils/warmChatRead';
import { customerHostChatReadAvailable } from '../../../api/customer-host-transport';
import { resolveRuntimeChatConversation } from './runtimeChatResponse';
import { readHistoryWithRecovery } from './historyRecovery';

type Owner = TaskReassignmentActivity['source'];
type Page = {
  conversation: SessionConversation;
  protectedRead: boolean;
};
type Boundary = {
  messageOffset: number;
  toolOffset: number;
  cursor?: string;
  messages: boolean;
  tools: boolean;
};
type State = {
  chain: TaskReassignmentActivity[];
  index: number;
  boundary?: Boundary;
  pages: Page[];
  skippedHandoffIds: string[];
  loading: boolean;
  reconnecting?: boolean;
  failed: boolean;
  version: number;
};
const empty: State = { chain: [], index: 0, pages: [], skippedHandoffIds: [], loading: false, failed: false, version: 0 };

function sameOwner(a: Owner, b: Owner) {
  return a.sessionId === b.sessionId && a.employeeId === b.employeeId && a.deviceId === b.deviceId;
}

function ancestorChain(session: SessionConversation): TaskReassignmentActivity[] {
  const history = session.sessionContext?.taskReassignmentHistory ?? [];
  let target = { sessionId: session.id, employeeId: session.employeeId, deviceId: session.sessionContext?.deviceId ?? '' };
  const chain: TaskReassignmentActivity[] = [];
  const visited = new Set([target.sessionId]);
  for (let index = history.length - 1; index >= 0; index--) {
    const move = history[index];
    if (!sameOwner(move.destination, target)) continue;
    if (visited.has(move.source.sessionId)) break;
    visited.add(move.source.sessionId);
    chain.push(move);
    target = move.source;
  }
  return chain;
}

export function useHandoffHistory(session: SessionConversation, pageSize: number, ownHistoryRemaining = false) {
  const history = session.sessionContext?.taskReassignmentHistory;
  const deviceId = session.sessionContext?.deviceId;
  const chain = useMemo(() => ancestorChain(session), [session.id, session.employeeId, deviceId, history]);
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const identity = JSON.stringify([account, epoch, deviceId, session.employeeId, session.id, chain.map(move => move.id)]);
  const [saved, setSaved] = useState<{ identity: string; state: State }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [identity]);
  const receiptRevision = useSyncExternalStore(subscribeWarmChatReads, warmChatReadRevision, warmChatReadRevision);
  const current = saved?.identity === identity ? saved.state : { ...empty, chain };
  const move = current.chain[current.index];

  const write = (state: State) => setSaved({ identity, state });
  const retry = async () => {
    if (!move || (request.current && !request.current.signal.aborted)) return;
    const controller = new AbortController();
    request.current = controller;
    const source = move.source;
    const boundary = current.boundary;
    write({ ...current, loading: true, failed: false });
    const scopeIsCurrent = () => !controller.signal.aborted &&
      account === useWebChatDockStore.getState().accountScopeKey &&
      epoch === useRemoteScopeStore.getState().cacheEpoch;
    try {
      const runtime = getRuntimeAPI();
      const protectedRead = runtime.getContext() === 'remote' || Boolean(nativeChatReadScope()) || customerHostChatReadAvailable();
      const result = await readHistoryWithRecovery(() => runtime.getChat(source.sessionId, source.employeeId, {
        compactHistory: true,
        historyHandoffId: move.id,
        includeMessages: boundary?.messages ?? true,
        includeToolExecutions: boundary?.tools ?? true,
        messageLimit: pageSize,
        toolExecutionLimit: pageSize,
        messageOffset: boundary?.messageOffset,
        toolExecutionOffset: boundary?.toolOffset,
        messageCursor: boundary?.cursor,
      }, source.deviceId, { signal: controller.signal, timeoutMs: 30_000, revalidateAuthorization: protectedRead }), {
        deviceId: source.deviceId, signal: controller.signal, isCurrent: scopeIsCurrent,
        onReconnect: () => write({ ...current, loading: true, failed: false, reconnecting: true }),
      });
      if (!scopeIsCurrent()) return;
      const page = result.success === false ? undefined : resolveRuntimeChatConversation(result);
      if (!page || page.id !== source.sessionId || page.employeeId !== source.employeeId ||
          page.sessionContext?.deviceId !== source.deviceId || page.sessionContext?.historyHandoffId !== move.id) {
        throw new Error('Historical chat receipt changed');
      }
      const isCurrent = protectedRead ? captureWarmChatRead(account, source.deviceId, page) : null;
      if (protectedRead && !isCurrent?.()) throw new Error('Historical chat authorization changed');
      const context = page.sessionContext;
      const next = {
        messageOffset: context.nextMessageOffset ?? context.loadedMessageCount ?? page.messages.length,
        toolOffset: context.nextToolExecutionOffset ?? context.loadedToolExecutionCount ?? page.toolExecutions.length,
        cursor: context.nextMessageCursor ?? undefined,
        messages: context.hasOlderMessages === true,
        tools: context.hasOlderToolExecutions === true,
      };
      if (boundary && (next.messages || next.tools) &&
          next.cursor === boundary.cursor && next.messageOffset === boundary.messageOffset &&
          next.toolOffset === boundary.toolOffset) throw new Error('Historical page did not advance');
      const hasNext = next.messages || next.tools;
      write({ ...current, pages: [{ conversation: page, protectedRead }, ...current.pages],
        index: hasNext ? current.index : current.index + 1, boundary: hasNext ? next : undefined,
        loading: false, failed: false, version: current.version + 1 });
    } catch (error) {
      if (!scopeIsCurrent()) return;
      // console.error reaches the desktop main.log; the reason was invisible before.
      console.error('[HandoffHistory] Earlier history read failed', {
        handoffId: move.id, sourceDeviceId: source.deviceId, sourceSessionId: source.sessionId,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
      write({ ...current, loading: false, failed: true });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  const skip = () => {
    if (!move || !current.failed) return;
    write({ ...current, index: current.index + 1, boundary: undefined, failed: false,
      skippedHandoffIds: [...current.skippedHandoffIds, move.id], version: current.version + 1 });
  };

  useEffect(() => {
    if (move && !ownHistoryRemaining && current.version === 0 && !current.loading && !current.failed) void retry();
  }, [move, ownHistoryRemaining, current.version, current.loading, current.failed, retry]);
  const pages = useMemo(() => {
    const messages = new Map<string, SessionConversation['messages'][number]>();
    const tools = new Map<string, SessionConversation['toolExecutions'][number]>();
    for (const page of current.pages) {
      const { conversation } = page;
      if (page.protectedRead && !hasWarmChatRead(account, conversation.sessionContext?.deviceId, conversation)) continue;
      for (const message of conversation.messages) {
        const key = JSON.stringify([conversation.id, message.id]);
        messages.set(key, { ...message, sessionId: conversation.id });
      }
      for (const tool of conversation.toolExecutions) {
        const key = JSON.stringify([conversation.id, tool.id]);
        tools.set(key, { ...tool, sessionId: conversation.id });
      }
    }
    return { messages: [...messages.values()], tools: [...tools.values()] };
  }, [current.pages, account, receiptRevision]);
  return {
    ...pages, skippedHandoffIds: current.skippedHandoffIds, hasOlder: Boolean(move), loading: current.loading,
    reconnectingTo: current.reconnecting ? move?.source.name || 'Previous employee' : null,
    unavailable: current.failed ? move?.source.name || 'Previous employee' : null,
    canSkip: current.index + 1 < chain.length, version: current.version, retry, skip,
  };
}
